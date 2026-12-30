// timeTrigger 云函数统一入口（支付宝云版）
// 5 个子 handler：
//   - countPhoto + getTempCOS + photoProcess：保持原频率（定时触发，约 5 分钟一次）
//   - getBadgeRank（徽章收集榜）+ getPhotoRank（拍照月榜）：每日 0 点更新（北京时间）
//     通过 setting 集合 rankDailyGate 记录上次运行日期，每天 0 点后第一次触发时执行
// 手动强制刷新榜单：控制台试运行，参数 {"force_rank": true}
//
// 历史版本：
//   v1.4 守门模式（runPhotoProcess 显式触发，前端测试用）— 已废弃
//   v1.5 移除守门，photoProcess 始终跑
//   v1.6 徽章榜/拍照榜改为每日 0 点（北京时间）更新
//   v1.8 迁移到支付宝云
//   v1.9 photoProcess 时间预算 60s → 45s（云函数硬超时就是 60s，原来贴着上限会被砍）
//   v1.10 配置改读环境变量
//   v1.11 函数间调用改走 _adapter（云函数间调用不带 openid）
//   v1.12 照片水印渲染改由 watermark 函数完成（opentype 与 jimp 同进程会卡死 60s）
//   v1.13 去掉 jimp，改 jpeg-js + pngjs 纯 JS 管线（jimp 在支付宝云里 Jimp.read 会同步卡死）
//   v1.14 水印渲染从独立的 watermark 函数并回本函数（wmRender.js）：真凶是 jimp 不是 opentype
//   v1.15 日期范围查询改用 {$date} 扩展 JSON（原写法静默返回 0 条，榜单一直算不出来）
//   v1.16 新增友链中心上报（hubReport.js，每日一次）
//   v1.17 友链配置改存数据库 setting.hubConfig，不再依赖云函数环境变量
//   v1.18 友链上报间隔可配（HUB_REPORT_INTERVAL_MIN，默认 1440 分钟＝每天一次，
//         原来是按「日期是否相同」守门，改后按「距上次上报的真实间隔」守门）
//   v1.19 回报同步不再把中心签发的临时 logo 链接写进 apps[].logo（只放 logoUrl），
//         历史脏数据顺手清掉；间隔常量注释与实现对齐
//   v1.20 友链密钥只能从中心领取：不再本机自动生成（和中心 keygen 的公钥冲突会 409），
//         没密钥时静默跳过并提示去「友链管理 → 上传密钥」配置
//   v1.21 上报后按 display.autoFill 自动补充中心里活跃的友链到列表末尾（按 appid 去重，
//         display.autoFillSkip 里的不补），只补不删
//   v1.22 自动补充改默认开：display.displayV<2 的老记录按开处理，站长明确关过的才不补
//   v1.23 移除照片水印：photoProcess 只出压缩图，wmRender.js/字体/opentype 依赖一并删除
//   v1.24 入口鉴权加服务端密钥；未配置触发器参数时退化为 4 分钟限频，避免照片处理停摆
//   v1.26 countPhoto 候选条件补 photo_count_at 缺失：定时器停摆过的存量猫原来永远
//         进不了候选，photo_count_total / hot_score 会一直停在导入时的旧值（表现为
//         「传了照片热度不涨」）；新增 only=count_photo 手动入口
//   v1.27 countPhoto 增加 like_count 汇总（= 该猫所有已过审照片的点赞之和，卡片/详情页
//         的「点赞」口径），并支持 force 忽略水位全量重算（回填历史数据）
//   v1.28 新增自动失踪（autoMissing.js）：超过 N 天无新数据的猫自动标 missing，
//         内部按天守门；人工标的猫不会被自动改回
//   v1.29 自动失踪改以照片库真实日期为主依据：实测 22/25 只猫的 cat.mphoto
//         与真实照片日期不符（导入数据写的是假值），只看 mphoto 会永久漏判
//   v1.30 自动失踪改按 photo.shooting_date（拍摄时间）判，且**有照片时不再掺
//         update_time / create_date**：这批猫是批量导入的，导入那一下把全库
//         update_time / create_date 统一刷成 2026-11-01，一掺进去照片其实是
//         1 月的猫就全算「42 天前刚活跃」，6 个月规则永远不触发（金被银床即为此）
//   v1.31 移植上游猫乐园：新增独立定时入口 only=detective，
//         每天预生成猫谱侦探当日题目（detectiveDaily.js → unionOp.detectiveOp op=generate）

const countPhotoHandler = require('./countPhoto.js')
// 自动失踪：超过 N 天没有任何新数据的猫标成「失踪」（内部按天守门）
const autoMissingHandler = require('./autoMissing.js')
const getBadgeRankHandler = require('./getBadgeRank.js')
const getPhotoRankHandler = require('./getPhotoRank.js')
const getTempCOSHandler = require('./getTempCOS.js')
// 一次性运维入口：回填 cat 的排序加速字段（comment_count / hot_score）
const backfillCountersHandler = require('./backfillCounters.js')
// 猫谱侦探每日预生成（独立触发器传 {"only": "detective"}）：内部调 unionOp.detectiveOp op=generate
const detectiveDailyHandler = require('./detectiveDaily.js')
const hubReportHandler = require('./hubReport.js')
const photoProcessHandler = require('./photoProcess.js')
const {
    createDb,
    createFileAdapter,
    createFunctionAdapter,
    createHttpClient,
} = require('./_adapter.js')

const FUNCTION_VERSION = 'v1.31'
const RANK_GATE_ID = 'rankDailyGate'

// 北京时间今日日期串（如 2026-09-18）
function beijingToday() {
    return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10)
}

async function claimRankRun(ctx, today) {
    try {
        await ctx.cloud.db.collection('setting').insertOne({ _id: RANK_GATE_ID, lastRunDate: today, lastRunAt: new Date(), rankRunning: true })
        return true
    } catch (e) {
        // 已存在守门记录时走条件更新；只有真实冲突才继续。
    }
    // 带操作符条件（$or）的条件更新只能走 updateMany：
    // updateOne 只接受等值条件（见 unionOp/_adapter.js），这边条件里含 $ne/$or
    const { result: claimed } = await ctx.cloud.db.collection('setting').updateMany(
        { _id: RANK_GATE_ID, $or: [{ lastRunDate: { $ne: today } }, { lastRunDate: null }] },
        { $set: { lastRunDate: today, lastRunAt: new Date(), rankRunning: true } }
    )
    if (claimed && claimed.matchedCount) return true
    const { result: gate } = await ctx.cloud.db.collection('setting').findOne({ _id: RANK_GATE_ID })
    return !gate || gate.lastRunDate !== today
}

async function markRankRan(ctx, today) {
    await ctx.cloud.db.collection('setting').findOneAndUpdate(
        { _id: RANK_GATE_ID },
        { $set: { lastRunDate: today, lastRunAt: new Date(), rankRunning: false } },
        { upsert: true }
    )
}

// 无密钥调用（多半是触发器参数还没配 __serverKey）的限频闸门。
// 只在 setting 里记一个毫秒时间戳，避免日期类型混写。
// 4 分钟一次 ≈ 原本 5 分钟一次的调度节奏，恶意调用拿不到额外算力。
const TRIGGER_GATE_ID = 'triggerRateGate'
const MIN_TRIGGER_INTERVAL_MS = 4 * 60 * 1000

async function claimTriggerSlot(ctx) {
    const nowMs = Date.now()
    const db = ctx.cloud.db.collection('setting')
    // 条件带 atMs 比较操作符，按约定走 updateMany（_id 已限定单文档）
    const { result: updated } = await db.updateMany(
        { _id: TRIGGER_GATE_ID, atMs: { $lt: nowMs - MIN_TRIGGER_INTERVAL_MS } },
        { $set: { atMs: nowMs } }
    )
    if (updated && updated.matchedCount) return true
    try {
        await db.insertOne({ _id: TRIGGER_GATE_ID, atMs: nowMs })
        return true
    } catch (e) {
        // 记录已存在且未到间隔：拒绝本次
        return false
    }
}

exports.main = async (event, context) => {
    const args = (event && typeof event === 'object') ? event : {}

    // 控制台试运行传 JSON 布尔，CLI 的 -p deploy_test=true 传的是字符串，两种都认
    if (args.deploy_test === true || args.deploy_test === 'true') {
        return FUNCTION_VERSION
    }

    // 首选服务端密钥：部署定时触发器时在触发器参数里配 __serverKey（值＝环境变量 OSS_SECRET_KEY）。
    // 只有 authorized === true 才认 args 里的分支开关与覆盖参数（only / days / force /
    // dry_run / force_rank …）；未授权调用（含任意登录用户直接 invoke 本函数）一律忽略入参，
    // 只跑默认批处理：不能靠传 {only:'auto_missing', force:true, days:1} 把大批猫标成 missing。
    // 触发器参数还没配好时不能直接拒绝，否则照片处理会整体停摆；
    // 这种无密钥调用退化为限频模式，4 分钟最多一次，与正常调度等价。
    const serverKey = process.env.OSS_SECRET_KEY
    const authorized = !!serverKey && String(args.__serverKey || '') === String(serverKey)
    const triggerArgs = authorized ? args : {}

    // 定时触发没有用户身份，openid 恒为 null，子 handler 依赖这一点（见 Readme）
    const ctx = {
        args: triggerArgs,
        openid: null,
        cloud: {
            db: createDb(),
            function: createFunctionAdapter(),
            file: createFileAdapter(),
            user: {
                async getInfo() {
                    return { success: false, result: { user: { oAuthUserId: null } } }
                },
            },
        },
        httpclient: createHttpClient(),
        // 平台上下文里的 appId（友链上报拿不到 env 时用它兜底）
        appId: String((context && context.appId) || ''),
    }

    if (!authorized) {
        const allowed = await claimTriggerSlot(ctx)
        if (!allowed) {
            return { ok: true, skipped: 'throttled: missing __serverKey' }
        }
    }

    // 管理页「立即上报」走这条路：只跑友链上报，不拖照片处理那 45s（仅授权调用可用）
    if (ctx.args.only === 'hub') {
        return { hub: await hubReportHandler(ctx, FUNCTION_VERSION) }
    }

    // 一次性运维入口：发布新排序前手动跑一次，给历史猫补 comment_count / hot_score。
    // 只有带 __serverKey 的授权调用才能选到；未授权调用的 args 已被置空，走默认批处理。
    if (ctx.args.only === 'backfill_counters') {
        return await backfillCountersHandler(ctx)
    }

    // 手动只跑照片计数（热度用的 photo_count_total / hot_score）。
    // 定时器停摆过、或改了照片归属之后，用它补一次即可；不会顺带跑照片压缩。
    // force=true 忽略 photo_count_at 水位，把全部猫重算一遍 —— 用于新字段回填
    // （like_count 改成「照片点赞总和」）和纠正水位已推进但数字仍错的猫。
    if (ctx.args.only === 'count_photo') {
        const force = ctx.args.force === true || ctx.args.force === 'true'
        return await countPhotoHandler(ctx, { force })
    }

    // 自动失踪：dry_run=true 只看名单不写库；days 可临时换阈值；force 忽略当日守门。
    // 上线前先用 dry_run 跑一次，确认名单没有误伤再放开。
    if (ctx.args.only === 'auto_missing') {
        return await autoMissingHandler(ctx)
    }

    // 每日 0 点后的独立触发器传 {"only": "detective"}：只预生成侦探题目（已生成则直接返回，不覆盖）
    if (ctx.args.only === 'detective') {
        try {
            return { detective: await detectiveDailyHandler(ctx) }
        } catch (e) {
            return { detective: { ok: false, errMsg: 'detective failed: ' + (e && e.message) } }
        }
    }

    const tasks = [
        countPhotoHandler(ctx),
        getTempCOSHandler(ctx),
        photoProcessHandler(ctx),
        // 友链上报内部自己按天 gate；失败不 throw，避免拖垮其他任务
        hubReportHandler(ctx, FUNCTION_VERSION).catch((e) => 'hub failed: ' + (e && e.message)),
        // 自动失踪同样自己按天 gate（每天最多一次）；失败不拖垮照片处理
        autoMissingHandler(ctx).catch((e) => 'autoMissing failed: ' + (e && e.message)),
    ]

    const today = beijingToday()
    // 未授权调用的 ctx.args 已被置空，force_rank 不会生效（只能靠带 __serverKey 的授权调用强制刷榜）
    const force = ctx.args && ctx.args.force_rank === true
    if (force || (await claimRankRun(ctx, today))) {
        // 原子占位后算榜；失败清除占位，下次触发可重试。
        tasks.push((async () => {
            try {
                const res = await Promise.allSettled([
                    getBadgeRankHandler(ctx),
                    getPhotoRankHandler(ctx),
                ])
                if (res.some(item => item.status === 'rejected')) {
                    throw new Error('rank task failed; retry on next trigger')
                }
                await markRankRan(ctx, today)
                return res
            } catch (e) {
                await ctx.cloud.db.collection('setting').updateOne(
                    { _id: RANK_GATE_ID, lastRunDate: today },
                    { $set: { rankRunning: false, lastRunDate: null, lastRankError: String(e.message || e) } }
                )
                throw e
            }
        })())
    } else {
        tasks.push(Promise.resolve('rank skipped: already updated today'))
    }

    return await Promise.allSettled(tasks)
}
