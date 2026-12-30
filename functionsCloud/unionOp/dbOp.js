// ============================================================
// 前端数据库只读代理
//
// 背景：支付宝云的 Web SDK 在小程序端只有 callFunction 和文件存储，
//       没有数据库能力，所以前端的 db 查询必须经云函数中转。
//
// 安全约束（重要）：这个入口等于把数据库读权限交给任何能调云函数的人，
//       必须白名单 + 只读 + 限制条数，绝不能变成任意查询通道。
//       刻意不提供任何写操作——前端调用全部是读。
//
// 权限分档：
//   匿名（未登录）：只能读公开集合；user 仅允许按 followCats 精确 count（猫详情页未登录要数关注数）；
//                   aggregate 仅限公开聚合集合（cat/photo/comment/rating/badge_def/achievement_def）；
//                   setting 仅可读 _id 白名单文档（pages/filter/relation/friendLink），并剥离 hubConfig / secret / apiKey，
//                   额外剥离 accessCtrl.whiteList / ctrlUser。
//   登录：公开集合 + 登录集合可读；user 只能 find/findOne/count 且非超管仅允许按 openid 精确查（$in 批量）/ 按 followCats count（禁止 aggregate）；
//         aggregate 同样仅限上述公开集合；setting 任何身份都禁 aggregate、仅白名单文档可读且剥离敏感字段；
//         accessCtrl.whiteList / ctrlUser 仅 manager>=99 或服务端内部通道可见。
//   session / cache 永不进白名单。
// ============================================================

const crypto = require('crypto')
const { DEFAULT_LIMIT, MAX_LIMIT } = require('./_adapter.js')
const isManagerHandler = require('./isManager.js')
const { createInternalCtx } = require('./_helper.js')

// 匿名可读的公开集合（比登录态更严格，但不含含用户 openid/uid 的 feedback / inter）
const ANON_READ_COLLECTIONS = new Set([
  'achievement',
  'achievement_def',
  'achievement_material',
  'badge',
  'badge_def',
  'badge_rank',
  'cat',
  'comment',
  'news',
  'photo',
  'photo_rank',
  'rating',
  'reward',
  'setting',
])

// 登录后可读取的集合：在原白名单上补齐成就相关集合
const AUTH_READ_COLLECTIONS = new Set([
  'achievement',
  'achievement_def',
  'achievement_material',
  'adoption',
  'badge',
  'badge_def',
  'badge_rank',
  'cat',
  'comment',
  'feedback',
  'inter',
  'news',
  'newCatApply',
  'photo',
  'photo_rank',
  'rating',
  'reward',
  'setting',
  'user',
])

// 永不放行的集合（即便误加进白名单也在这里挡住）
const NEVER_ALLOWED = new Set(['session', 'cache'])

const READ_OPS = new Set(['find', 'findOne', 'count', 'aggregate'])

// 允许 aggregate 的公开集合（匿名亦可；user / setting 另行禁止）
const AGGREGATE_COLLECTIONS = new Set(['cat', 'photo', 'comment', 'rating', 'badge_def', 'achievement_def'])

// 即使在聚合里也不允许出现的阶段，避免被当成写通道或者注入脚本。
// $lookup / $graphLookup / $unionWith / $facet 可跨集合关联或拼出大数据集，一律禁止
// （注意：_adapter.js 把 $lookup 映射成 lookup，必须在这一层就禁掉）。
const FORBIDDEN_PIPELINE_STAGES = new Set([
  '$lookup',
  '$graphLookup',
  '$unionWith',
  '$facet',
  '$merge',
  '$out',
  '$where',
  '$function',
  '$accumulator',
])

// setting 中任何身份都不得外泄的配置（等价于投影 { hubConfig: 0 }）。
// 在结果层剥离而不是依赖数据库 field({hubConfig:0})：支付宝云 field 对「排除投影」
// 的语义不透明，结果层删除是确定生效的。
// hubConfig 整块剥离；recognize 只剥离其中的 apiKey（apiBase/projectId/topK/showRecognizeBtn
// 等非敏感配置前端仍在用，不能整体删），以及任何名为 apiKey 的字段一起剥离。
const SETTING_HIDDEN_FIELDS = new Set(['hubconfig'])

// 非超管（含匿名）可读的 setting 文档白名单（按 _id）：
//   pages      全站页面配置（getGlobalSettings 都从这条读）
//   filter     校区 / 区域 / 花色筛选
//   relation   关系类型与规则（关系页展示）
//   friendLink 友链展示配置（友邻校园页展示）
// hubConfig / hubAccount / hubState / subscribeMsg / achievement_* / vaccine_type 等只在
// 云函数内部使用或含密钥、账号 token，匿名/非超管一律不返回；manager>=99 不受限。
const PUBLIC_SETTING_IDS = new Set(['pages', 'filter', 'relation', 'friendLink'])

// user 集合非超管（manager<99）只放行两类查询：
//   1) 按 openid 精确查（单个 openid 或 $in 一批）：渲染评论/照片/榜单时按 openid 补昵称头像；
//   2) count 按 followCats 精确计数：猫详情/海报的「关注数」（匿名也要用）。
// 不再允许任意条件：之前 count({})、count({openid, manager: {$gte: 2}}) 之类可直接枚举
// 用户总量或盲测 manager/role 等私有字段。
const MAX_OPENID_QUERY = 1000

// 把 openid 查询收敛成 { openid: string } 或 { openid: { $in: string[] } }：
// $in 里的 null / 空串等脏项直接过滤（如待审申请的 reviewer_openid 为 null），
// 不合法的查询形状返回 null（由调用方拒绝）。
function normalizeOpenidQuery(query) {
  const keys = Object.keys(query || {})
  if (keys.length !== 1 || keys[0] !== 'openid') return null
  const cond = query.openid
  if (typeof cond === 'string') {
    return cond.length > 0 && cond.length <= 128 ? { openid: cond } : null
  }
  if (!cond || typeof cond !== 'object' || Array.isArray(cond)) return null
  const opKeys = Object.keys(cond)
  if (opKeys.length !== 1 || opKeys[0] !== '$in' || !Array.isArray(cond.$in)) return null
  if (cond.$in.length > MAX_OPENID_QUERY) return null
  const list = cond.$in.filter(item => typeof item === 'string' && item.length > 0 && item.length <= 128)
  return { openid: { $in: list } }
}

function isFollowCountQuery(query) {
  const keys = Object.keys(query)
  return keys.length === 1 && keys[0] === 'followCats'
    && typeof query.followCats === 'string' && query.followCats.length > 0 && query.followCats.length <= 128
}

// 匿名读取时需要对 openid 类字段脱敏的字段名
const OPENID_FIELDS = new Set(['openid', '_openid', 'user_openid'])

function assertSafe(value, depth) {
  if (depth > 12 || value === null || typeof value !== 'object') return
  if (Array.isArray(value)) {
    value.forEach(v => assertSafe(v, depth + 1))
    return
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_PIPELINE_STAGES.has(key)) {
      throw new Error(`[dbOp] forbidden operator: ${key}`)
    }
    assertSafe(value[key], depth + 1)
  }
}

function normalizeLimit(options) {
  const opts = Object.assign({}, options)
  const limit = typeof opts.limit === 'number' ? opts.limit : DEFAULT_LIMIT
  opts.limit = Math.max(0, Math.min(limit, MAX_LIMIT))
  return opts
}

// setting 的隐藏字段剥离：递归删 hubConfig / recognize 整块与任何 apiKey 字段。
// 非超管（未命中 canSeeAccessCtrl）额外剥掉 accessCtrl.whiteList / accessCtrl.ctrlUser
// （管理员 openid 与人群配置）；manager>=99 或内部通道保留原值，保证管理端白名单选择器照常读写。
function stripSetting(doc, canSeeAccessCtrl) {
  if (doc === null || typeof doc !== 'object') return doc
  if (doc instanceof Date) return doc
  if (Array.isArray(doc)) return doc.map(item => stripSetting(item, canSeeAccessCtrl))
  const out = {}
  for (const key of Object.keys(doc)) {
    const lower = key.toLowerCase()
    if (SETTING_HIDDEN_FIELDS.has(lower) || lower.includes('apikey') || lower.includes('secret')) continue
    if (!canSeeAccessCtrl && lower === 'accessctrl' && doc[key] && typeof doc[key] === 'object' && !Array.isArray(doc[key])) {
      const accessCtrl = {}
      for (const field of Object.keys(doc[key])) {
        const fieldLower = field.toLowerCase()
        if (fieldLower === 'whitelist' || fieldLower === 'ctrluser') continue
        accessCtrl[field] = stripSetting(doc[key][field], canSeeAccessCtrl)
      }
      out[key] = accessCtrl
      continue
    }
    out[key] = stripSetting(doc[key], canSeeAccessCtrl)
  }
  return out
}

function stripHiddenFields(collection, result, loggedIn, canSeeAccessCtrl) {
  if (collection !== 'setting' || result === null || result === undefined) return result
  // 非超管只看白名单内的 setting 文档，其余整条不返回（find 里过滤掉，findOne 返回 null）
  if (!canSeeAccessCtrl) {
    if (Array.isArray(result)) {
      return result
        .filter(doc => doc && typeof doc === 'object' && typeof doc._id === 'string' && PUBLIC_SETTING_IDS.has(doc._id))
        .map(doc => stripSetting(doc, canSeeAccessCtrl))
    }
    if (typeof result === 'object' && !(typeof result._id === 'string' && PUBLIC_SETTING_IDS.has(result._id))) {
      return null
    }
  }
  return Array.isArray(result)
    ? result.map(item => stripSetting(item, canSeeAccessCtrl))
    : stripSetting(result, canSeeAccessCtrl)
}

function maskOpenid(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 16)
}

// 匿名读取时对 openid 类字段脱敏（哈希成稳定伪名）。登录态保留原值：
// 前端 followFeed / catInfoTab / photoRank 用这些字段回查 user 集合填充用户信息。
// photo_rank.stat 以 openid 为键，键也要一并哈希。
function maskOpenidFields(collection, result) {
  if (result === null || result === undefined) return result
  const walk = (node) => {
    if (node === null || typeof node !== 'object') return node
    if (node instanceof Date) return node
    if (Array.isArray(node)) return node.map(walk)
    const out = {}
    for (const key of Object.keys(node)) {
      const value = node[key]
      if (OPENID_FIELDS.has(key) && typeof value === 'string' && value) {
        out[key] = maskOpenid(value)
      } else if (collection === 'photo_rank' && key === 'stat' && value && typeof value === 'object' && !Array.isArray(value)) {
        const stat = {}
        for (const k of Object.keys(value)) stat[maskOpenid(k)] = walk(value[k])
        out[key] = stat
      } else {
        out[key] = walk(value)
      }
    }
    return out
  }
  return walk(result)
}

// 统一结果层脱敏：setting 隐藏字段所有身份都剥离；
// accessCtrl.whiteList/ctrlUser 仅 canSeeAccessCtrl（manager>=99 或内部通道）可见，
// openid 字段脱敏仍只按 loggedIn 判定。
function sanitizeResult(collection, result, loggedIn, canSeeAccessCtrl) {
  const stripped = stripHiddenFields(collection, result, loggedIn, canSeeAccessCtrl)
  return loggedIn ? stripped : maskOpenidFields(collection, stripped)
}

function withLimit(pipeline) {
  if (pipeline.some(stage => stage && Object.prototype.hasOwnProperty.call(stage, '$limit'))) return pipeline
  return [...pipeline, { $limit: MAX_LIMIT }]
}

async function authorizeQuery(ctx, collection, input) {
  const query = input && typeof input === 'object' && !Array.isArray(input) ? { ...input } : {}
  const openid = ctx.openid
  let requiredLevel = 0
  let owner
  if (collection === 'user') { requiredLevel = 99 }
  if (collection === 'feedback') { requiredLevel = 1; owner = { _openid: openid } }
  // 新猫申请：管理员能看全部（审核页），普通用户只能看自己提交的那些
  if (collection === 'newCatApply') { requiredLevel = 2; owner = { _openid: openid } }
  if (collection === 'inter') { requiredLevel = 0; owner = { $or: [{ _openid: openid }, { uid: openid }] } }
  if (collection === 'adoption') { requiredLevel = 2; owner = { $or: [{ applicant_openid: openid }, { reviewer_openid: openid }] } }
  if (collection === 'user') {
    if (await isManagerHandler(createInternalCtx(ctx, { openid, req: 99 }))) { ctx._dbUserManager = true; return query }
    // 非超管：只放行白名单查询形状（见 isAllowedUserQuery），结果统一压成公开投影，
    // 且 user 的 aggregate 在下面被禁止，看不到手机号等私有字段，也不能用聚合拼出全表画像。
    return query
  }
  if (!owner) return query
  if (requiredLevel > 0 && await isManagerHandler(createInternalCtx(ctx, { openid, req: requiredLevel }))) return query
  return { $and: [query, owner] }
}

function publicOptions(options, collection, ctx, query) {
  if (collection !== 'user' || ctx._dbUserManager) return options
  const opts = Object.assign({}, options)
  const asked = (options && options.projection) || {}
  const projection = { openid: 1, userInfo: 1 }
  // 关注流 / 我的关注只读自己那条 user 的 followCats；成就展示位本来就是对外展示数据
  const self = !!(ctx.openid && query && typeof query.openid === 'string' && query.openid === ctx.openid)
  if (self && asked.followCats) projection.followCats = 1
  if (asked.showcase_achievements) projection.showcase_achievements = 1
  opts.projection = projection
  return opts
}

async function runOne(ctx, task) {
  const collection = task && task.collection
  const op = task && task.op
  // 登录身份只认服务端解析结果：index.js 已写入 ctx.openid / ctx.isLoggedIn，
  // 客户端自报的 args.openid 在入口处已被覆盖，不可信。
  const loggedIn = !!(ctx && (ctx.isLoggedIn || ctx.openid))

  if (NEVER_ALLOWED.has(collection)) {
    return { ok: false, errMsg: `collection not allowed: ${collection}` }
  }
  const allowed = loggedIn ? AUTH_READ_COLLECTIONS : ANON_READ_COLLECTIONS
  if (!allowed.has(collection)) {
    return { ok: false, errMsg: `collection not allowed: ${collection}` }
  }
  if (!READ_OPS.has(op)) {
    return { ok: false, errMsg: `operation not allowed: ${op}` }
  }

  if (collection === 'user') {
    // 匿名对 user 只允许 count；登录后可 find/findOne/count，但 aggregate 一律禁
    if (!loggedIn && op !== 'count') {
      return { ok: false, errMsg: 'user read requires login (only count is public)' }
    }
    if (op === 'aggregate') {
      return { ok: false, errMsg: 'aggregate not allowed on user' }
    }
  }

  // setting 任何身份都禁 aggregate
  if (collection === 'setting' && op === 'aggregate') {
    return { ok: false, errMsg: 'aggregate not allowed on setting' }
  }

  // aggregate 仅限指定公开集合（匿名也可用）。
  // user / setting 的 aggregate 已在上面分别禁止；session / cache 永不放行；
  // 危险 stage 由 assertSafe 统一拦截，这一层只管集合白名单。
  if (op === 'aggregate') {
    if (!AGGREGATE_COLLECTIONS.has(collection)) {
      return { ok: false, errMsg: `aggregate not allowed on ${collection}` }
    }
  }

  // setting.accessCtrl.whiteList / ctrlUser 仅超管（manager>=99）或服务端内部通道可见；
  // 只在 setting 查询上做这次权限判定，避免其他集合每次多查一次 user 表。
  const canSeeAccessCtrl = collection === 'setting'
    ? !!(loggedIn && (ctx.isInternal || await isManagerHandler(createInternalCtx(ctx, { openid: ctx.openid, req: 99 }))))
    : false

  try {
    const col = ctx.cloud.db.collection(collection)
    let query = await authorizeQuery(ctx, collection, task.query || {})
    // user 集合非超管只放行 openid 精确查 / followCats 计数，其余条件直接拒绝（超管不受限）
    if (collection === 'user' && !ctx._dbUserManager) {
      if (!(op === 'count' && isFollowCountQuery(query))) {
        const normalized = loggedIn ? normalizeOpenidQuery(query) : null
        if (!normalized) return { ok: false, errMsg: 'user query not allowed' }
        query = normalized
        // $in 过滤后为空（如列表里全是 null 的 reviewer_openid）直接返回空结果，不发空 $in 查询
        if (Array.isArray(normalized.openid.$in) && normalized.openid.$in.length === 0) {
          return { ok: true, result: op === 'count' ? 0 : (op === 'find' ? [] : null) }
        }
      }
    }

    if (op === 'find') {
      assertSafe(query, 0)
      const result = (await col.find(query, publicOptions(normalizeLimit(task.options), collection, ctx, query))).result
      return { ok: true, result: sanitizeResult(collection, result, loggedIn, canSeeAccessCtrl) }
    }

    if (op === 'findOne') {
      assertSafe(query, 0)
      const result = (await col.findOne(query, publicOptions(task.options, collection, ctx, query))).result
      return { ok: true, result: sanitizeResult(collection, result, loggedIn, canSeeAccessCtrl) }
    }

    if (op === 'count') {
      assertSafe(query, 0)
      return { ok: true, result: (await col.count(query)).result }
    }

    // aggregate
    if (!Array.isArray(task.pipeline)) {
      return { ok: false, errMsg: 'pipeline must be an array' }
    }
    assertSafe(task.pipeline, 0)
    // 私有集合的 aggregate 仍须受对象级授权约束；公开集合强制结果上限并统一脱敏。
    if (['user', 'feedback', 'inter', 'adoption'].includes(collection)) {
      const authorized = await authorizeQuery(ctx, collection, {})
      const pipeline = [{ $match: authorized }, ...task.pipeline]
      return { ok: true, result: sanitizeResult(collection, (await col.aggregate(withLimit(pipeline))).result, loggedIn, canSeeAccessCtrl) }
    }
    return { ok: true, result: sanitizeResult(collection, (await col.aggregate(withLimit(task.pipeline))).result, loggedIn, canSeeAccessCtrl) }
  } catch (e) {
    console.log(`[dbOp] ${collection}.${op} failed:`, e && e.message)
    return { ok: false, errMsg: (e && e.message) || 'query failed' }
  }
}

/**
 * 批量执行。前端把同一时刻发出的多个只读查询合并成一次云函数调用，
 * 避免一屏十几个请求各走一次 HTTP。
 */
module.exports = async (ctx) => {
  const tasks = Array.isArray(ctx.args.tasks) ? ctx.args.tasks : []
  if (tasks.length === 0) {
    return { results: [] }
  }
  // 单次批量上限，防止被拿来刷
  const limited = tasks.slice(0, 20)
  const results = await Promise.all(limited.map(task => runOne(ctx, task)))
  return { results }
}
