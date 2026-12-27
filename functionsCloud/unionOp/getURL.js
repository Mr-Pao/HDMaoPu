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
//   /medical/{catId}/{uuid}.{ext}
//   /sticker/{catId}/{uuid}.{ext}（表情包，5MB 上限）
//   /mpcode/{cat_id}.jpg（云函数内部调用）
const VALID_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'mp4'])
const SEG_RE = /^[A-Za-z0-9_.\-\u4e00-\u9fa5]+$/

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
  if (!internal) {
    const knownPrefix = ['news/', 'mpcode/', 'friendlink/', 'achievement/', 'badgeDef/', 'campus/', 'medical/', 'user/', 'compressed/', 'newcat/', 'sticker/'].some(prefix => fileName.startsWith('/' + prefix))
    if (!knownPrefix && !isCampusPhotoKey(fileName.slice(1), await getCampuses(ctx))) {
      // 把真实收到的路径带回客户端：这类拒绝以前只回一句「forbidden」，排查时看不到到底传了什么
      console.log('[getURL] forbidden path: ' + fileName)
      return { errMsg: 'forbidden: upload path', fileName, ok: false }
    }
    const level = fileName.startsWith('/news/') ? 3
      : fileName.startsWith('/mpcode/') ? 99
        : fileName.startsWith('/friendlink/') ? 99
          : ['/achievement/', '/badgeDef/', '/campus/'].some(prefix => fileName.startsWith(prefix)) ? 2
            : fileName.startsWith('/medical/') ? 2
              : fileName.startsWith('/compressed/') ? 1 : 0
    if (level && !(await isManagerHandler(createInternalCtx(ctx, { openid, req: level })))) {
      return { errMsg: 'forbidden: upload path requires manager', ok: false }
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
