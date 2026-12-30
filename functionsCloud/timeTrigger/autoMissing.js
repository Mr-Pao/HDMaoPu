// 自动失踪：连续 N 天没有任何新数据的猫，自动标成「失踪」
//
// 为什么要有：猫跑丢了没人报、或者早已不在校园但档案还在，靠人工一处处改不现实，
// 结果「现存猫」统计虚高、首页还在推早就见不到的猫。
//
// 「有新数据」怎么算：分两种情况，**判定权都交给照片库**。
//
// A. 有照片记录的猫：只按照片判
//    photo.shooting_date 照片的拍摄时间（聚合一次拿到每只猫最新一张，**以此为准**）
//    photo.create_date   照片上传/收录时间（老照片可能没有拍摄时间，退回它兜底）
// B. 一张照片都查不到的猫：才退回档案上的时间
//    mphoto      照片审核通过时间（managePhoto 每次过审都刷）
//    update_time 档案最后一次保存（updateCat 每次保存都写）
//    create_time 建档时间（老档案兜底）
//
// 为什么 A 里连 update_time 都不掺：
// 这个库的猫是**批量导入**的，导入那一下会把全库 update_time / create_date 统一刷成
// 「导入那一刻」（实测 22 只全是 2026-11-01）。只要 update_time 参与取 max，
// 这批照片其实是 1 月的猫就全都算成「导入后 42 天前刚活跃」→ 6 个月规则永远不触发。
// 同理 photo.create_date 也不能用：金被银床 shooting_date=2026-01-01、create_date=2026-11-01，
// 按上传时间算 42 天（不触发），按拍摄时间才是 11 个月前（该标）。
//
// 为什么不能只信 mphoto：它是「过审时写进去的缓存」，本身可能不准 ——
// 实测这个库里 22/25 只猫的 mphoto 与真实照片日期对不上（种子/导入数据写的是假值），
// 只按 mphoto 判断会把「照片明明很旧、mphoto 却很新」的猫永远判成活跃。
//
// 代价（写在这里免得以后被当成 bug）：
//   管理员改一遍档案（改名字、补绝育）不会让猫「重新活跃」，判定只看照片。
//   这是刻意的：改档案不等于在校园里见到猫。真有新照片才是。
//
// 不参与的三类：
//   to_star  返回喵星（已去世）—— 本来就该停在原地
//   adopt=1  已领养 —— 主人带回家了，没有新照片是正常的，标失踪会误导
//   deleted=1 软删除
//
// 幂等与回退：
//   - 只在 missing !== true 时标，自动标的额外打 missing_auto: true
//   - 人工标的猫（missing_auto 不为 true）本任务永远不自动改回
//   - 之后有新数据（照片过审 / 表单里把失踪改回否）由对应写入点清掉 missing_auto，
//     本任务的回退分支再兜一层
//
// 手动入口（控制台试运行，参数写在 event 里）：
//   {"only":"auto_missing","dry_run":true}          只看会标哪些，不写库
//   {"only":"auto_missing","dry_run":true,"days":90} 临时换个阈值试算
//   {"only":"auto_missing","force":true}             忽略「今天已跑过」的守门
//
// 阈值优先级：event.days > setting.autoMissingConfig.days > 环境变量 AUTO_MISSING_DAYS > 180 天
// 关闭开关：setting 里 autoMissingConfig.enabled = false

const GATE_ID = 'autoMissingGate'
const CONFIG_ID = 'autoMissingConfig'
const DEFAULT_DAYS = 180
const PAGE_SIZE = 200
const DAY_MS = 24 * 3600 * 1000
// 一次最多改多少只：首跑存量多时避免一条 60s 超时砍掉整个任务，剩下的明天接着标
const MAX_WRITE_PER_RUN = 300

function beijingToday() {
    return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10)
}

// 库里的日期有 Date、毫秒数、{$date:ISO} 三种形态（见 dateQuery.js 的坑），统一解析
function toDate(value) {
    if (!value) return null
    if (value instanceof Date) return isNaN(value.getTime()) ? null : value
    if (typeof value === 'number') return new Date(value)
    if (typeof value === 'object' && value.$date) return toDate(value.$date)
    const d = new Date(value)
    return isNaN(d.getTime()) ? null : d
}

function lastActiveAt(cat, photoLast) {
    // A. 有照片：只按照片判。照片日期已经是「拍摄时间优先、上传时间兜底」的结果，
    //    这里不再掺 update_time / create_time / mphoto（理由见文件头：批量导入会把它们刷成同一天）。
    if (photoLast) return photoLast
    // B. 一张照片都查不到：退回档案上的三个时间，兜底判活跃
    const valid = [cat.mphoto, cat.update_time, cat.create_time].map(toDate).filter(Boolean)
    if (!valid.length) return null
    return new Date(Math.max.apply(null, valid.map(d => d.getTime())))
}

// 每只猫最新一张照片的日期：一次聚合拿全表（group by cat_id）。
// 两个字段各取一次 max —— 不用「取完 max 再比」的单字段写法，因为库里
// shooting_date 是字符串 "2026-01-01"、create_date 是 Date，混在一起比大小不可靠。
// 不筛 verified —— 刚传上来还没过审的照片同样是「有人在拍这只猫」的证据，
// 漏掉反而会把正在被关注的猫标成失踪。
async function loadLastPhotoMap(db) {
    const map = {}
    try {
        const { result: rows } = await db.collection('photo').aggregate([
            {
                $group: {
                    _id: '$cat_id',
                    shoot: { $max: '$shooting_date' },
                    up: { $max: '$create_date' },
                },
            },
        ])
        for (const row of rows || []) {
            if (!row || !row._id) continue
            // 拍摄时间优先；老照片没有这个字段才退回上传时间
            const d = toDate(row.shoot) || toDate(row.up)
            if (d) map[row._id] = d
        }
    } catch (e) {
        // 聚合失败（字段缺失/平台限制）不致命：退回只用 cat 上的时间字段，
        // 结果会偏保守（可能晚几天才标），但不会把有照片的猫误标失踪
        console.error('[autoMissing] 取照片时间失败，退回只用 cat 字段', e && e.message)
    }
    return map
}

async function resolveConfig(db, args) {
    const out = { days: 0, enabled: true }
    const override = Number(args && args.days)
    if (override > 0) out.days = override

    try {
        const { result: conf } = await db.collection('setting').findOne({ _id: CONFIG_ID })
        if (conf) {
            if (conf.enabled === false) out.enabled = false
            const n = Number(conf.days)
            if (!out.days && n > 0) out.days = n
        }
    } catch (e) {
        console.error('[autoMissing] 读配置失败', e && e.message)
    }
    if (!out.days) out.days = Number(process.env.AUTO_MISSING_DAYS) || DEFAULT_DAYS
    return out
}

// 每日一次守门：和 rankDailyGate 同一个套路，只有真实写入成功才算抢到
async function claimGate(ctx, today) {
    const db = ctx.cloud.db.collection('setting')
    try {
        // 条件里有 $or/$ne 操作符，按约定走 updateMany（_id 已限定单文档）
        const { result: updated } = await db.updateMany(
            { _id: GATE_ID, $or: [{ lastRunDate: { $ne: today } }, { lastRunDate: null }] },
            { $set: { lastRunDate: today, lastRunAt: new Date() } }
        )
        if (updated && updated.matchedCount) return true
    } catch (e) {
        // 没有记录时走下面的 insert
    }
    try {
        await db.insertOne({ _id: GATE_ID, lastRunDate: today, lastRunAt: new Date() })
        return true
    } catch (e) {
        return false
    }
}

module.exports = async (ctx, options) => {
    const opts = options || {}
    const args = ctx.args || {}
    const db = ctx.cloud.db
    const dryRun = opts.dry_run !== undefined ? !!opts.dry_run : (args.dry_run === true || args.dry_run === 'true')
    const force = opts.force !== undefined ? !!opts.force : (args.force === true || args.force === 'true')
    const { days, enabled } = await resolveConfig(db, args)

    if (!enabled) return { ok: true, skipped: 'disabled by setting.autoMissingConfig' }

    const today = beijingToday()
    if (!dryRun && !force && !(await claimGate(ctx, today))) {
        return { ok: true, skipped: 'already ran today' }
    }

    const cutoff = Date.now() - days * DAY_MS
    const photoLast = await loadLastPhotoMap(db)
    const toMark = []
    const toRestore = []
    const noDate = []
    let scanned = 0

    // 游标分页（_id 单调）：skip 翻页在数据变动时会漏行/重复，用 _id > last 更稳
    let lastId = ''
    for (;;) {
        const condition = { deleted: { $ne: 1 } }
        if (lastId) condition._id = { $gt: lastId }
        const { result: cats } = await db.collection('cat').find(condition, {
            projection: {
                _id: 1, name: 1, missing: 1, missing_auto: 1,
                mphoto: 1, update_time: 1, create_time: 1,
                to_star: 1, adopt: 1,
            },
            sort: { _id: 1 },
            limit: PAGE_SIZE,
        })
        const rows = cats || []
        if (!rows.length) break
        for (const cat of rows) {
            lastId = cat._id
            scanned++
            if (cat.to_star === true || cat.adopt === 1) continue
            const last = lastActiveAt(cat, photoLast[cat._id])
            if (!last) {
                // 四条时间全缺：判断不了，别乱标，留给人工
                noDate.push(cat._id)
                continue
            }
            const stale = last.getTime() < cutoff
            if (stale && cat.missing !== true) {
                toMark.push({ _id: cat._id, name: cat.name, lastActive: last })
            } else if (!stale && cat.missing === true && cat.missing_auto === true) {
                toRestore.push({ _id: cat._id, name: cat.name, lastActive: last })
            }
        }
        if (rows.length < PAGE_SIZE) break
    }

    const markList = toMark.slice(0, MAX_WRITE_PER_RUN)
    let marked = 0
    let restored = 0
    if (!dryRun) {
        for (const cat of markList) {
            try {
                // 条件带 $ne 操作符，走 updateMany（_id 已限定单文档）；
                // 仍保留 missing: {$ne:true} 的条件更新，防并发重复标记
                const { result: res } = await db.collection('cat').updateMany(
                    { _id: cat._id, missing: { $ne: true } },
                    {
                        $set: {
                            missing: true,
                            missing_time: new Date(),
                            // 打上来源标记：人工标的猫永远不会被这条任务自动改回去
                            missing_auto: true,
                        },
                    }
                )
                if (res && res.matchedCount) marked++
            } catch (e) {
                console.error('[autoMissing] 标记失败', cat._id, e && e.message)
            }
        }
        for (const cat of toRestore) {
            try {
                const { result: res } = await db.collection('cat').updateOne(
                    { _id: cat._id, missing_auto: true },
                    { $set: { missing: false, missing_time: null, missing_auto: false } }
                )
                if (res && res.matchedCount) restored++
            } catch (e) {
                console.error('[autoMissing] 回退失败', cat._id, e && e.message)
            }
        }
    }

    const summary = {
        ok: true,
        days,
        dryRun,
        scanned,
        // 有多少只猫能查到真实照片日期（判断基于照片库）
        photoIndexed: Object.keys(photoLast).length,
        matched: toMark.length,
        restoredMatched: toRestore.length,
        marked,
        restored,
        truncated: toMark.length > markList.length,
        // 试运行/排查时直接看名单，不用去翻库
        samples: toMark.slice(0, 20).map(c => ({
            _id: c._id,
            name: c.name,
            lastActive: c.lastActive.toISOString().slice(0, 10),
        })),
        noDate: noDate.slice(0, 20),
    }
    console.log('[autoMissing]', JSON.stringify(summary))
    return summary
}
