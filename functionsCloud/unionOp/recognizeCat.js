// ============================================================
// 识猫中转：前端不再接触 MeowID 的 apiKey。
//
// 前端把压缩后的照片转 base64 通过 callFunction 传进来，
// 这里解码后用 multipart 调 MeowID 的 search 接口，返回原始响应。
//
// MeowID 配置来源（优先级从高到低）：
//   1. 云函数环境变量：MEOWID_API_KEY / MEOWID_PROJECT_ID / MEOWID_API_BASE / MEOWID_TOP_K
//   2. 数据库 setting._id='recognize'（管理后台「识猫页设置」直接可填）
// 环境变量适合只有运维能改的场景；数据库配置让管理员在小程序里自助配置。
// apiKey 落库是明文，dbOp 已对任何身份剥离该字段，不会随 setting 外泄。
// ============================================================

const DEFAULT_API_BASE = 'https://platform.meowid.net'
// MeowID 首次推理冷启动可能很慢，和前端一致放宽到 90s（云函数 timeout 需 >= 它）
const MEOWID_TIMEOUT = 90 * 1000
// base64 体积上限（压缩到 720px 的 jpg 远小于此，这里只是防滥用兜底）
const MAX_IMAGE_BASE64 = 4 * 1024 * 1024
// 每 openid 每日识猫配额（北京时间自然日）：每次调用都会把图片转发给 MeowID（按量计费），
// 登录即可调用不限量会被刷爆账单
const RECOGNIZE_DAILY_QUOTA = 10
// rateLimit 集合：_id = `recognizeCat_${openid}_${YYYYMMDD}`（北京日期），count 为当日已用次数。
// 读一次再 $inc（接受极小竞态）；配额表本身异常时放行，不阻断正常识猫。
let _rateLimitReady = false
async function consumeDailyQuota(ctx, scope, openid, limit) {
  const day = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10).replace(/-/g, '')
  const _id = `${scope}_${openid}_${day}`
  const db = ctx.cloud.db
  try {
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
        const { result: again } = await col.findOne({ _id })
        if (!again) throw e
        if ((Number(again.count) || 0) >= limit) return { allowed: false, used: Number(again.count) || limit, limit }
        await col.updateOne({ _id }, { $inc: { count: 1 }, $set: { mdate: new Date() } })
      }
    }
    return { allowed: true }
  } catch (e) {
    console.error('[rateLimit] ' + scope + ' quota check fail', e && e.message)
    return { allowed: true, degraded: true }
  }
}
// 管理后台「识猫页设置」实际写在 setting._id='pages' 的 recognize 字段下（不是独立文档）。
// 早期按 _id='recognize' 查，永远查不到 → 后台填了也一直「未配置」。
// 这里两种结构都兼容：先按独立文档找，再回落到 pages.recognize。
const CONFIG_ID = 'recognize'
const PAGE_CONFIG_ID = 'pages'

// 配置来源优先级：云函数环境变量 > 数据库 setting（管理后台可填）。
// 早期只读环境变量，导致管理后台填了 projectId/apiKey 也永远「未配置」，
// 前端还提示「去管理后台填一下」，用户填完依旧无效——典型死循环。
async function loadDbConfig(ctx) {
  try {
    const { result } = await ctx.cloud.db.collection('setting').findOne({ _id: CONFIG_ID })
    if (result && typeof result === 'object') return result
  } catch (e) {
    console.warn('[recognizeCat] read setting.' + CONFIG_ID + ' failed:', e && e.message)
  }
  try {
    const { result } = await ctx.cloud.db.collection('setting').findOne({ _id: PAGE_CONFIG_ID })
    const nested = result && result[CONFIG_ID]
    return (nested && typeof nested === 'object') ? nested : null
  } catch (e) {
    console.warn('[recognizeCat] read setting.' + PAGE_CONFIG_ID + ' failed:', e && e.message)
    return null
  }
}

// 统一解析生效配置：环境变量优先，其次数据库 setting（管理后台可填）。
// main / diagnose / probe 共用，避免三处各写一遍优先级。
async function resolveConfig(ctx) {
  const dbCfg = await loadDbConfig(ctx)
  const pick = (envValue, dbValue, fallback) => {
    const fromEnv = String(envValue || '').trim()
    if (fromEnv) return fromEnv
    const fromDb = String(dbValue == null ? '' : dbValue).trim()
    if (fromDb) return fromDb
    return fallback
  }

  const apiKey = pick(process.env.MEOWID_API_KEY, dbCfg && dbCfg.apiKey, '')
  const projectId = pick(process.env.MEOWID_PROJECT_ID, dbCfg && dbCfg.projectId, '')
  const apiBase = pick(process.env.MEOWID_API_BASE, dbCfg && dbCfg.apiBase, DEFAULT_API_BASE)
    .replace(/\/+$/, '')
  const topKRaw = pick(process.env.MEOWID_TOP_K, dbCfg && dbCfg.topK, '')
  const topK = Math.max(1, Math.min(parseInt(topKRaw, 10) || 3, 20))
  // 拒识阈值：不配置（空 / 0）时完全不传，走平台默认行为——
  // 传一个偏高的值会把本来能认出来的猫全过滤掉，所以默认不介入。
  const thresholdRaw = pick(process.env.MEOWID_THRESHOLD, dbCfg && dbCfg.threshold, '')
  const thresholdNum = parseFloat(thresholdRaw)
  const threshold = (isNaN(thresholdNum) || thresholdNum <= 0) ? null
    : Math.min(thresholdNum, 1)

  return { apiKey, projectId, apiBase, topK, threshold, dbCfg }
}

// 配置不可用时的错误文案（空 = 可用）
function configErrorOf(cfg) {
  if (!cfg.apiKey || !cfg.projectId) {
    return 'MeowID 未配置（管理后台「识猫页设置」填 projectId 和 apiKey，或配云函数环境变量 MEOWID_API_KEY / MEOWID_PROJECT_ID）'
  }
  // 占位符直接判为未配置，避免带着 your_api_key 去请求远端拿到难懂的 401
  if (/^(your_|xxx|todo|test$)/i.test(cfg.apiKey) || /^(your_|xxx|todo)/i.test(cfg.projectId)) {
    return 'MeowID 配置还是占位符，未配置真实 projectId / apiKey'
  }
  return ''
}

module.exports = async function (ctx) {
  const cfg = await resolveConfig(ctx)
  const cfgErr = configErrorOf(cfg)
  if (cfgErr) return { ok: false, errMsg: cfgErr }

  const { apiKey, projectId, apiBase, topK, threshold } = cfg

  const imageBase64 = String(ctx.args.imageBase64 || '').replace(/^data:image\/[a-z+]+;base64,/, '')
  if (!imageBase64) return { ok: false, errMsg: 'missing imageBase64' }
  if (imageBase64.length > MAX_IMAGE_BASE64) return { ok: false, errMsg: 'image too large' }

  const imageBuffer = Buffer.from(imageBase64, 'base64')
  if (!imageBuffer.length) return { ok: false, errMsg: 'invalid imageBase64' }

  // 每日识猫配额：放在参数校验之后、调 MeowID 之前，非法入参不占配额；
  // 超限直接返回错误（沿用本函数 { ok:false, errMsg } 结构，前端只读 errMsg 不会崩）。
  // 文案避开「未配置」「too large」：前端对这两个关键词有专门提示分支。
  const openid = ctx.openid || (ctx.args && ctx.args.openid)
  if (!openid) return { ok: false, errMsg: 'not logged in' }
  const quota = await consumeDailyQuota(ctx, 'recognizeCat', openid, RECOGNIZE_DAILY_QUOTA)
  if (!quota.allowed) {
    return { ok: false, errMsg: '今日识猫次数已达上限（' + RECOGNIZE_DAILY_QUOTA + ' 次/天），请明天再试' }
  }

  // 懒加载：axios + form-data 仅识猫请求时加载，避免冷启动解析
  const axios = require('axios')
  const FormData = require('form-data')

  const form = new FormData()
  // MeowID 的 multipart 字段名固定为 image
  form.append('image', imageBuffer, { filename: 'cat.jpg', contentType: 'image/jpeg' })

  const thresholdQuery = threshold == null ? '' : `&threshold=${threshold}`
  const url = `${apiBase}/v1/projects/${encodeURIComponent(projectId)}/search?top_k=${topK}${thresholdQuery}`
  const headers = form.getHeaders()
  // MeowID 只认 Authorization: Bearer <api key>
  headers['Authorization'] = 'Bearer ' + apiKey

  let res
  try {
    res = await axios.post(url, form, {
      headers,
      timeout: MEOWID_TIMEOUT,
      // 4xx 是确定性错误，拿状态码和错误体交给前端翻译成人话
      validateStatus: () => true,
      maxContentLength: 10 * 1024 * 1024,
      maxBodyLength: 10 * 1024 * 1024,
    })
  } catch (e) {
    return { ok: false, errMsg: (e && e.message) || 'meowid request failed' }
  }
  let body = res.data
  if (typeof body === 'string') {
    try { body = JSON.parse(body) } catch (e) { body = null }
  }

  return { ok: true, statusCode: res.status, body }
}

// ============================================================
// 配置自检（CLI 排查用，走 deploy_test=recognize 通道）
// 只回脱敏信息：key 只给长度和前后 4 位，绝不回明文。
// 用途：确认「后台填了没生效」到底是没落库、还是被环境变量覆盖。
// ============================================================
function maskValue(s) {
  const v = String(s || '')
  if (!v) return ''
  if (v.length <= 8) return '*'.repeat(v.length)
  return v.slice(0, 4) + '***' + v.slice(-4)
}

// 给诊断输出用的阈值展示：空/0 表示不传，走平台默认
function cfgThresholdLabel(dbCfg) {
  const raw = String((dbCfg && dbCfg.threshold) || process.env.MEOWID_THRESHOLD || '').trim()
  const n = parseFloat(raw)
  return (isNaN(n) || n <= 0) ? '未设置（不传，走平台默认）' : n
}

module.exports.diagnose = async function (ctx) {
  const dbCfg = await loadDbConfig(ctx)

  const envKey = String(process.env.MEOWID_API_KEY || '').trim()
  const envProject = String(process.env.MEOWID_PROJECT_ID || '').trim()
  const dbKey = String((dbCfg && dbCfg.apiKey) || '').trim()
  const dbProject = String((dbCfg && dbCfg.projectId) || '').trim()

  let source = 'none'
  if (envKey && envProject) source = 'env（环境变量优先，会覆盖后台配置）'
  else if (dbKey && dbProject) source = 'db（读的是数据库 setting.recognize）'

  return {
    ok: true,
    dbConfigFound: !!dbCfg,
    dbKeys: dbCfg ? Object.keys(dbCfg) : [],
    dbError: dbCfg ? '' : '未读到 setting.recognize（既没有独立文档，也没有 setting._id=pages 下的 recognize 字段）',
    env: {
      projectId: maskValue(envProject),
      apiKey: envKey ? { len: envKey.length, masked: maskValue(envKey) } : null,
    },
    db: {
      projectId: maskValue(dbProject),
      apiKey: dbKey ? { len: dbKey.length, masked: maskValue(dbKey) } : null,
    },
    effective: {
      source,
      projectId: maskValue(envProject || dbProject),
      apiBase: envProject || dbProject ? String((dbCfg && dbCfg.apiBase) || DEFAULT_API_BASE) : '',
      topK: (dbCfg && dbCfg.topK) || process.env.MEOWID_TOP_K || 3,
      threshold: cfgThresholdLabel(dbCfg),
      ready: !!(envKey && envProject) || !!(dbKey && dbProject),
    },
  }
}

// ============================================================
// 真实探测（CLI 排查用，走 deploy_test=recognize_probe 通道）
// 用当前生效配置真发一次 search，只回状态码 + 错误码摘要，绝不回 key。
// 用途：区分「apiKey 无效 / key 与 projectId 不匹配 / 鉴权通过但图片不合格」。
// 1x1 的 JPEG 只当探针用，平台大概率因为图片太小/没猫返回 4xx，
// 那个 4xx 恰恰证明鉴权是通的。
// ============================================================
const PROBE_IMAGE_BASE64 = '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q=='

module.exports.probe = async function (ctx) {
  const cfg = await resolveConfig(ctx)
  const cfgErr = configErrorOf(cfg)
  if (cfgErr) return { ok: false, stage: 'config', errMsg: cfgErr, effectiveSource: cfg.apiKey && cfg.projectId ? 'partial' : 'none' }

  const axios = require('axios')
  const FormData = require('form-data')
  const form = new FormData()
  form.append('image', Buffer.from(PROBE_IMAGE_BASE64, 'base64'), {
    filename: 'probe.jpg',
    contentType: 'image/jpeg',
  })

  const url = `${cfg.apiBase}/v1/projects/${encodeURIComponent(cfg.projectId)}/search?top_k=1${cfg.threshold == null ? '' : '&threshold=' + cfg.threshold}`
  const headers = form.getHeaders()
  headers['Authorization'] = 'Bearer ' + cfg.apiKey

  let res
  try {
    res = await axios.post(url, form, {
      headers,
      timeout: 30000,
      validateStatus: () => true,
      maxContentLength: 5 * 1024 * 1024,
      maxBodyLength: 5 * 1024 * 1024,
    })
  } catch (e) {
    return { ok: false, stage: 'network', errMsg: (e && e.message) || 'request failed', url }
  }

  let body = res.data
  if (typeof body === 'string') {
    try { body = JSON.parse(body) } catch (e) { body = body.slice(0, 400) }
  }
  const code = (body && body.code) || (body && body.error && body.error.code) || ''
  let verdict = 'unknown'
  if (res.status === 401) verdict = 'apiKey 无效（401）'
  else if (res.status === 403) verdict = 'apiKey 与 projectId 不匹配（403）'
  else if (res.status === 200) verdict = '鉴权通过，探测图被正常处理（200）'
  else if (res.status >= 400 && res.status < 500) verdict = '鉴权通过，请求因图片/参数被拒绝（' + res.status + '）'
  else if (res.status >= 500) verdict = 'MeowID 服务端错误（' + res.status + '）'

  return {
    ok: res.status === 200 || (res.status >= 400 && res.status < 500 && res.status !== 401 && res.status !== 403),
    stage: 'request',
    status: res.status,
    code,
    verdict,
    projectId: maskValue(cfg.projectId),
    apiKey: { len: cfg.apiKey.length, masked: maskValue(cfg.apiKey) },
    url,
    detail: JSON.stringify(body || {}).slice(0, 400),
  }
}
