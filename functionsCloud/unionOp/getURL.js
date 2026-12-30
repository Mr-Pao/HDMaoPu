const { getOss } = require('./config.js')
const isManagerHandler = require('./isManager.js')
const { createInternalCtx } = require('./_helper.js')
const { getCampuses, isCampusPhotoKey } = require('./_objectPaths.js')

// 上传路径白名单规则：
//   /{campus}/{uuid}.{ext}
//   /achievement/{folder}/{uuid}.png
//   /badgeDef/{uuid}.{ext}
//   /friendlink/logo/{stamp}{ext}
//   /news/{uuid}.{ext}
//   /user/avatar/{openid}.{ext}
//   /medical/{catId}/{uuid}.{ext}（普通用户提交医疗记录也可上传）
//   /sticker/{catId}/{uuid}.{ext}（表情包，5MB 上限）
//   /mpcode/{cat_id}.jpg（云函数内部调用）
const VALID_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'mp4'])
const SEG_RE = /^[A-Za-z0-9_.\-\u4e00-\u9fa5]+$/

// 每日上传签名配额（openid + 北京时间自然日）：只约束 level 0 的上传目录，
// 即 /sticker/、/newcat/、校区根目录 /{campus}/{uuid}.{ext} 等「登录即可拿凭证」的路径。
// 每次调用都会签出一张可写 COS 的预签名表单，不限量等于把存储桶写权限敞开给任何登录用户。
const UPLOAD_DAILY_QUOTA = 20
// 管理员（manager>=1）的每日上传签名额度：批量补猫照/表情包时可能一次传几十张
const UPLOAD_DAILY_QUOTA_MANAGER = 300

function validFileName(name) {
  if (typeof name !== 'string' || !name.startsWith('/')) return false
  if (name.indexOf('..') !== -1 || name.indexOf('//') !== -1) return false
  const segments = name.slice(1).split('/')
  if (segments.length < 2 || segments.length > 4) return false
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || !SEG_RE.test(seg)) return false
  }
  const dot = name.lastIndexOf('.')
  if (dot < 0) return false
  const ext = name.slice(dot + 1).toLowerCase()
  return VALID_EXTS.has(ext)
}

// rateLimit 集合：_id = `${scope}_${openid}_${YYYYMMDD}`（北京日期），count 为当日已用次数。
// 读一次再原子 $inc（接受极小竞态：并发首建/并发读到同一 count 时可能多放行一两次）。
let _rateLimitReady = false

async function consumeDailyQuota(ctx, scope, openid, limit) {
  const day = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10).replace(/-/g, '')
  const _id = `${scope}_${openid}_${day}`
  const db = ctx.cloud.db
  try {
    // 新集合在老库还不存在：首次使用前建一次（已存在会报错，吞掉）
    if (!_rateLimitReady) {
      try { await db.createCollection('rateLimit') } catch (e) { /* 已存在 */ }
      _rateLimitReady = true
    }
    const col = db.collection('rateLimit')
    const { result: doc } = await col.findOne({ _id })
    const used = (doc && Number(doc.count)) || 0
    if (used >= limit) return { allowed: false, used, limit }
    if (doc) {
      await col.updateOne({ _id }, { $inc: { count: 1 }, $set: { mdate: new Date() } })
    } else {
      try {
        await col.insertOne({
          _id, scope, openid, day, count: 1,
          create_date: new Date(), mdate: new Date(),
        })
      } catch (e) {
        // 并发首建撞 _id：回查确认已有人建好就按 update 累加，查不到说明是别的错，交给外层兜底
        const { result: again } = await col.findOne({ _id })
        if (!again) throw e
        if ((Number(again.count) || 0) >= limit) return { allowed: false, used: Number(again.count) || limit, limit }
        await col.updateOne({ _id }, { $inc: { count: 1 }, $set: { mdate: new Date() } })
      }
    }
    return { allowed: true }
  } catch (e) {
    // 配额表本身读写失败不拦正常业务（放行并记日志），否则集合异常会导致全站传不了图
    console.error('[rateLimit] ' + scope + ' quota check fail', e && e.message)
    return { allowed: true, degraded: true }
  }
}

// 生成 COS 直传用的 presigned POST 表单（前端上传照片走这个）
module.exports = async (ctx) => {
  // 上传凭证只能发给已登录用户；未登录调用（含客户端伪造路径）一律拒绝。
  // 服务端内部调用由 createInternalCtx 透传 ctx.openid，同样满足此条件。
  const internal = ctx && ctx.isInternal === true
  const openid = ctx && (ctx.openid || (ctx.args && ctx.args.openid))
  if (!openid) {
    return { errMsg: 'unauthenticated', ok: false, needLogin: true }
  }

  const { fileName } = ctx.args
  // 缺参数直接回业务错误：不加这道判断，setKey(undefined) 会抛同步异常，
  // 客户端只会看到一个看不懂的「函数执行失败」，排查成本很高
  if (!validFileName(fileName)) {
    return { errMsg: 'invalid fileName', ok: false }
  }
  // /user/avatar/{openid}.{ext} 强制归属：openid 段必须等于调用者身份，
  // 防止登录用户伪造他人路径覆盖别人的头像。内部通道不用该前缀，不受影响。
  if (fileName.startsWith('/user/avatar/') && !internal) {
    const seg = fileName.slice('/user/avatar/'.length).split('/')[0]
    const dot = seg.lastIndexOf('.')
    const claimed = dot >= 0 ? seg.slice(0, dot) : seg
    if (claimed !== openid) {
      return { errMsg: 'forbidden: avatar path mismatch', ok: false }
    }
  }
  let level = 0
  if (!internal) {
    const knownPrefix = ['news/', 'mpcode/', 'friendlink/', 'achievement/', 'badgeDef/', 'campus/', 'medical/', 'user/', 'compressed/', 'newcat/', 'sticker/'].some(prefix => fileName.startsWith('/' + prefix))
    if (!knownPrefix && !isCampusPhotoKey(fileName.slice(1), await getCampuses(ctx))) {
      // 把真实收到的路径带回客户端：这类拒绝以前只回一句「forbidden」，排查时看不到到底传了什么
      console.log('[getURL] forbidden path: ' + fileName)
      return { errMsg: 'forbidden: upload path', fileName, ok: false }
    }
    // 普通用户也可提交医疗记录（先审后发）：/medical/ 不再要求管理员，按 level 0 每日配额限制
    level = fileName.startsWith('/news/') ? 3
      : fileName.startsWith('/mpcode/') ? 99
        : fileName.startsWith('/friendlink/') ? 99
          : ['/achievement/', '/badgeDef/', '/campus/'].some(prefix => fileName.startsWith(prefix)) ? 2
            : fileName.startsWith('/compressed/') ? 1 : 0
    if (level && !(await isManagerHandler(createInternalCtx(ctx, { openid, req: level })))) {
      return { errMsg: 'forbidden: upload path requires manager', ok: false }
    }
    // level 0（/sticker/、/newcat/、校区根目录、/user/avatar/ 等）按 openid 每日限额。
    // 放在路径/权限校验之后：被拒的非法路径不占配额；服务端内部通道（internal）不占。
    // 管理员（manager>=1）批量补猫照时一次几十张，额度单独放大，不按普通用户 20 次卡死。
    if (level === 0) {
      let limit = UPLOAD_DAILY_QUOTA
      try {
        if (await isManagerHandler(createInternalCtx(ctx, { openid, req: 1 }))) limit = UPLOAD_DAILY_QUOTA_MANAGER
      } catch (e) { /* 判定失败按普通用户额度 */ }
      const quota = await consumeDailyQuota(ctx, 'getURL', openid, limit)
      if (!quota.allowed) {
        return { errMsg: '今日上传次数已达上限（' + limit + ' 次/天），请明天再试', fileName, ok: false }
      }
    }
  }
  const { endpoint, port, bucket, secretId, secretKey } = getOss()

  const Minio = require('minio')
  const client = new Minio.Client({
    endPoint: endpoint,
    port,
    useSSL: true,
    accessKey: secretId,
    secretKey,
    pathStyle: false,
  })

  const policy = client.newPostPolicy()
  policy.setBucket(bucket)
  policy.setKey(fileName)
  // 表情包限 5MB（与 stickerBoard 前端一致），其他上传维持 10MB
  policy.setContentLengthRange(1, fileName.startsWith('/sticker/') ? 5 * 1024 * 1024 : 10 * 1024 * 1024)
  // 凭证有效期从 10 天收紧到 30 分钟，缩小泄露后的可利用窗口
  policy.setExpires(new Date(Date.now() + 30 * 60 * 1000))

  return new Promise((resolve) => {
    client.presignedPostPolicy(policy, (err, data) => {
      // err 直接 reject 会得到不可序列化的错误对象，客户端拿到的是「函数执行失败」
      if (err) resolve({ ok: false, errMsg: String((err && err.message) || err || 'presign failed') })
      else resolve(data)
    })
  })
}
