// 年度吸猫报告（只读，仅本人数据）
//
// 数据口径：
//   - viewedCats / followCats：直接取 user 文档上的累计快照（没有时间字段，无法按年切分）
//   - photos / comments / likes / achievements / activeDays / months：按 create_date 落在当年（北京时间）过滤
//   - 当年边界：北京时间 [year-01-01 00:00:00, (year+1)-01-01 00:00:00)，查询必须用 dateQuery.dateValue 包成 {$date: ISO}
// 限制：
//   - 各集合只取前 1000 条（adapter 单次查询上限），聚合在本地完成，不依赖 aggregate
//   - viewedCats 只处理前 500 个 id（按 100 一批 $in 查 cat），超出的不计入 catsViewed / colours
//   - 任一类子查询失败只记日志并按空结果继续，不让整页失败
const { dateValue } = require('./dateQuery.js')
const { loadDefs } = require('./achievementDefs.js')

const TZ_OFFSET_MS = 8 * 60 * 60 * 1000
const QUERY_LIMIT = 1000
const MAX_VIEWED_CATS = 500
const CAT_BATCH = 100
const MAX_BADGES = 6
const MIN_YEAR = 2020

// create_date 兼容 Date / ISO 字符串 / 时间戳 / {$date: ...}，无效返回 NaN
function toTime(value) {
  if (value == null) return NaN
  if (value instanceof Date) return value.getTime()
  if (typeof value === 'number') return value
  if (typeof value === 'object' && value.$date) return new Date(value.$date).getTime()
  return new Date(value).getTime()
}

// 北京时间自然日 YYYY-MM-DD；无效日期返回 ''
function beijingDay(value) {
  const t = toTime(value)
  if (!Number.isFinite(t)) return ''
  return new Date(t + TZ_OFFSET_MS).toISOString().slice(0, 10)
}

// 记录归属的北京月份下标 0-11；无效返回 -1
function beijingMonthIndex(day) {
  if (!day || day.length < 7) return -1
  const month = parseInt(day.slice(5, 7), 10)
  return month >= 1 && month <= 12 ? month - 1 : -1
}

// 单集合查询：失败只记日志返回空数组
async function safeFind(db, name, query) {
  try {
    const { result } = await db.collection(name).find(query, { limit: QUERY_LIMIT })
    return Array.isArray(result) ? result : []
  } catch (e) {
    console.error('[annualReport] query failed:', name, e && e.message)
    return []
  }
}

// 分批按 _id $in 查猫，返回 Map<_id, cat>；每批失败只影响该批
async function findCatsByIds(db, ids, extraCondition) {
  const map = new Map()
  const unique = [...new Set(ids)]
  for (let i = 0; i < unique.length; i += CAT_BATCH) {
    const chunk = unique.slice(i, i + CAT_BATCH)
    const query = Object.assign({ _id: { $in: chunk } }, extraCondition || {})
    try {
      const { result } = await db.collection('cat').find(query, { limit: QUERY_LIMIT })
      for (const cat of (Array.isArray(result) ? result : [])) {
        if (cat && cat._id != null) map.set(String(cat._id), cat)
      }
    } catch (e) {
      console.error('[annualReport] cat batch failed:', e && e.message)
    }
  }
  return map
}

// 照片配图 key：photo_compressed 优先，其次 photo_id；只取字符串，跳过 'deleted' 占位
function picOf(photo) {
  const compressed = photo && typeof photo.photo_compressed === 'string' ? photo.photo_compressed : ''
  const original = photo && typeof photo.photo_id === 'string' ? photo.photo_id : ''
  if (compressed && compressed !== 'deleted') return compressed
  if (original && original !== 'deleted') return original
  return ''
}

function countDesc(map) {
  return Object.keys(map)
    .map(name => ({ name, count: map[name] }))
    .sort((a, b) => b.count - a.count || String(a.name).localeCompare(String(b.name)))
}

module.exports = async (ctx) => {
  // 只信任服务端解析出的 ctx.openid
  const openid = ctx.openid
  if (!openid) {
    return { ok: false, errMsg: '未登录', needLogin: true }
  }

  try {
    const db = ctx.cloud.db
    const args = ctx.args || {}
    const nowYear = new Date(Date.now() + TZ_OFFSET_MS).getUTCFullYear()
    let year = Number(args.year)
    if (!Number.isInteger(year) || year < MIN_YEAR || year > nowYear) year = nowYear

    const start = new Date(`${year}-01-01T00:00:00+08:00`)
    const end = new Date(`${year + 1}-01-01T00:00:00+08:00`)
    // date 类型字段的范围查询必须用 {$date: ISO}，Date 对象 / 字符串会静默 0 条
    const range = { $gte: dateValue(start), $lt: dateValue(end) }

    // 1. 用户累计快照 + 当年四类行为记录并行取回
    const [userRes, photoRows, commentRows, interRows, achRows] = await Promise.all([
      db.collection('user').findOne({ openid }).catch(e => {
        console.error('[annualReport] user query failed:', e && e.message)
        return { result: null }
      }),
      safeFind(db, 'photo', { _openid: openid, create_date: range }),
      safeFind(db, 'comment', {
        _openid: openid,
        deleted: { $ne: true },
        needVerify: { $ne: true },
        create_date: range,
      }),
      safeFind(db, 'inter', { _openid: openid, type: 10000, create_date: range }),
      safeFind(db, 'achievement', { openid, create_date: range }),
    ])

    const user = (userRes && userRes.result) || null
    const viewedCats = user && Array.isArray(user.viewedCats) ? user.viewedCats : []
    const followCats = user && Array.isArray(user.followCats) ? user.followCats : []

    // 2. viewedCats 去重后取前 500 个（上限），查仍存在（deleted != 1）的猫
    const viewedIds = [...new Set(viewedCats.filter(id => typeof id === 'string' && id))]
      .slice(0, MAX_VIEWED_CATS)
    const viewedCatMap = await findCatsByIds(db, viewedIds, { deleted: { $ne: 1 } })
    // 本地再兜一层：平台里布尔 true 与 1 的 $ne 行为可能不同
    for (const [id, cat] of [...viewedCatMap.entries()]) {
      if (cat.deleted === 1 || cat.deleted === true) viewedCatMap.delete(id)
    }
    const catsViewed = viewedIds.filter(id => viewedCatMap.has(id)).length

    // 3. 照片聚合：数量、点赞、涉及猫数、各猫照片数 / 配图、北京月份、活跃日
    let photosLiked = 0
    const photographedCatIds = new Set()
    const photoCatStats = new Map() // catId -> { count, pic, picTime }
    for (const photo of photoRows) {
      const liked = Number(photo && photo.like_count)
      if (Number.isFinite(liked)) photosLiked += liked
      if (!photo || !photo.cat_id) continue
      const catId = String(photo.cat_id)
      photographedCatIds.add(catId)
      let stat = photoCatStats.get(catId)
      if (!stat) {
        stat = { count: 0, pic: '', picTime: -Infinity }
        photoCatStats.set(catId, stat)
      }
      stat.count += 1
      const pic = picOf(photo)
      const t = toTime(photo.create_date)
      const picTime = Number.isFinite(t) ? t : -Infinity
      if (pic && (!stat.pic || picTime > stat.picTime)) {
        stat.pic = pic
        stat.picTime = picTime
      }
    }

    // 4. 月份 / 活跃日：四类记录的 create_date 都换算成北京日
    const months = new Array(12).fill(0)
    const activeDays = new Set()
    for (const rows of [photoRows, commentRows, interRows, achRows]) {
      for (const row of rows) {
        const day = beijingDay(row && row.create_date)
        if (!day) continue
        activeDays.add(day)
        const idx = beijingMonthIndex(day)
        if (idx >= 0) months[idx] += 1
      }
    }
    let peakMonth = null
    for (let i = 0; i < 12; i++) {
      if (months[i] > 0 && (!peakMonth || months[i] > peakMonth.count)) {
        peakMonth = { month: i + 1, count: months[i] }
      }
    }

    // 5. 当年照片对应的猫（不按 deleted 过滤，已删猫的照片也要能回填名字 / 校区）
    const photoCatMap = photoCatStats.size
      ? await findCatsByIds(db, [...photoCatStats.keys()])
      : new Map()

    // 6. topCat：照片数最多的猫，并列取 cat_id 字典序小者
    let topCat = null
    let topCatId = ''
    for (const [catId, stat] of photoCatStats.entries()) {
      if (!topCat || stat.count > topCat.count || (stat.count === topCat.count && catId < topCatId)) {
        const cat = photoCatMap.get(catId)
        topCat = {
          _id: catId,
          name: cat && cat.name ? String(cat.name) : '',
          _no: cat && cat._no ? String(cat._no) : '',
          pic: stat.pic || '',
          count: stat.count,
        }
        topCatId = catId
      }
    }
    const topCatShare = topCat && photoRows.length
      ? Math.round(topCat.count / photoRows.length * 100) + '%'
      : ''

    // 7. 校区分布：照片数按猫归属累计，campus 为空 / 猫找不到记「其他」
    const campusCounts = {}
    for (const [catId, stat] of photoCatStats.entries()) {
      const cat = photoCatMap.get(catId)
      const raw = cat && cat.campus != null ? String(cat.campus).trim() : ''
      const name = raw || '其他'
      campusCounts[name] = (campusCounts[name] || 0) + stat.count
    }

    // 8. 花色分布：看过的猫按 colour 聚合（累计），空记「未知」
    const colourCounts = {}
    for (const cat of viewedCatMap.values()) {
      const raw = cat && cat.colour != null ? String(cat.colour).trim() : ''
      const name = raw || '未知'
      colourCounts[name] = (colourCounts[name] || 0) + 1
    }

    // 9. 成就：当年解锁的成就按时间升序取前 6 个，名称/图片查 V2 成就定义（基线 + 数据库覆盖层）
    const sortedAch = achRows
      .map(row => {
        const t = toTime(row && row.create_date)
        return { row, t: Number.isFinite(t) ? t : Infinity }
      })
      .sort((a, b) => a.t - b.t)
    const badgeKeys = [...new Set(sortedAch.map(item => item.row && item.row.key).filter(k => typeof k === 'string' && k))]
    let badgeMeta = new Map()
    if (badgeKeys.length) {
      try {
        const loaded = await loadDefs(db)
        badgeMeta = new Map((loaded.DEFS || [])
          .filter(def => def && def.id)
          .map(def => [def.id, { name: def.name || '', image: def.image || '' }]))
      } catch (e) {
        console.error('[annualReport] achievement defs load failed:', e && e.message)
      }
    }
    const badges = sortedAch.slice(0, MAX_BADGES).map(({ row }) => {
      const key = row && row.key ? String(row.key) : ''
      const meta = badgeMeta.get(key) || {}
      return {
        key,
        name: meta.name || key,
        image: meta.image || '',
        date: beijingDay(row && row.create_date),
      }
    })

    const summary = {
      catsViewed,
      followCats: followCats.length,
      photos: photoRows.length,
      comments: commentRows.length,
      likes: interRows.length,
      achievements: achRows.length,
      activeDays: activeDays.size,
      photosLiked,
      catsPhotographed: photographedCatIds.size,
    }
    const empty = badges.length === 0 && Object.keys(summary).every(k => !summary[k])

    return {
      ok: true,
      year,
      empty,
      summary,
      topCat,
      topCatShare,
      campuses: countDesc(campusCounts),
      colours: countDesc(colourCounts),
      months,
      peakMonth,
      badges,
    }
  } catch (e) {
    console.error('[annualReport] failed:', e && e.message, e && e.stack)
    return { ok: false, errMsg: '年度报告生成失败' }
  }
}
