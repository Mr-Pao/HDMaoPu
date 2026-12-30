const { createInternalCtx, getCallerOpenid } = require('./_helper.js')
const curdOpHandler = require('./curdOp.js')
const getAllSciHandler = require('./getAllSci.js')
const catRelationOpHandler = require('./catRelationOp.js')
const commentCheckHandler = require('./commentCheck.js')
const genBadgeCodeHandler = require('./genBadgeCode.js')
const userOpHandler = require('./userOp.js')
const sendMsgV2Handler = require('./sendMsgV2.js')
const getMpCodeHandler = require('./getMpCode.js')
const managePhotoHandler = require('./managePhoto.js')
const updateCatHandler = require('./updateCat.js')
const getBadgeHandler = require('./getBadge.js')
const getBadgeProbsHandler = require('./getBadgeProbs.js')
const setBadgeWeightsHandler = require('./setBadgeWeights.js')
const giveBadgeHandler = require('./giveBadge.js')
const getUserStatsHandler = require('./getUserStats.js')
const updateCatRatingHandler = require('./updateCatRating.js')
const getCatStatsHandler = require('./getCatStats.js')
const updateFollowCatsHandler = require('./updateFollowCats.js')
const vaccineOpHandler = require('./vaccineOp.js')
const manageRelationRulesHandler = require('./manageRelationRules.js')
const initVaccineTypesHandler = require('./initVaccineTypes.js')
const getURLHandler = require('./getURL.js')
const getTempCOSHandler = require('./getTempCOS.js')
const getSignedCOSURLHandler = require('./getSignedCOSURL.js')
const getAccessTokenHandler = require('./getAccessToken.js')
const deleteFilesHandler = require('./deleteFiles.js')
const deleteCosFilesHandler = require('./deleteCosFiles.js')
const isManagerHandler = require('./isManager.js')
const adoptionOpHandler = require('./adoptionOp.js')
const medicalOpHandler = require('./medicalOp.js')
const getAchievementRankHandler = require('./getAchievementRank.js')
const achievementHandler = require('./achievement.js')
const friendLinkOpHandler = require('./friendLinkOp.js')
const recognizeCatHandler = require('./recognizeCat.js')
const newCatOpHandler = require('./newCatOp.js')
// 猫名查重预检（只读）：前端填名字时就提示，判定与提交/建档/审批共用 _catName.js
const checkCatNameHandler = require('./checkCatName.js')
const notifyManagersHandler = require('./notifyManagers.js')
// 猫乐园小游戏成绩榜（gameOp）与猫谱侦探（detectiveOp，纯逻辑在 detectiveCore.js）
const gameOpHandler = require('./gameOp.js')
const detectiveOpHandler = require('./detectiveOp.js')
const annualReportHandler = require('./annualReport.js')

// ===== 支付宝云迁移新增 =====
const authHandler = require('./auth.js')
const dbOpHandler = require('./dbOp.js')
const initDataHandler = require('./initData.js')
const {
    createDb,
    createFileAdapter,
    createFunctionAdapter,
    createHttpClient,
} = require('./_adapter.js')

// v1.18 updateCat / medicalOp 写日期改用 Date 对象（原写 ISO 字符串，与历史数据混类型）
// v1.19 新增 friendLinkOp：友链中心代理（state / list / save / report）
// v1.20 friendLinkOp 新增 enable / disable，密钥由云函数生成并存库
// v1.21 friendLinkOp 新增账号通道（register / login / submit / upload）
// v1.22 中心实例带回 desc / campus / city / adminNote，小程序登录后自动回填资料并显示审核状态
// v1.23 friendLinkOp 新增 op=logos：展示时现取中心 logo 临时链接（10 分钟就过期，不能存库里）
// v1.24–v1.28 账号通道与友链展示的同批本地迭代，未逐条记录
// v1.29 修 review 问题：中心 token 加密落库、logo 现取加 5 分钟进程内缓存、
//       隐藏整块时 maxCount 落 0 以兼容老客户端
// v1.30 friendLinkOp 密钥改为只能从中心领取：新增 op=keygen / setkey，
//       enable 不再生成密钥；登录只登记 appid，不自动配钥
// v1.31 display 增加 autoFill / autoFillSkip（每日上报后自动补充活跃友链）
// v1.32 display 增加 displayV=2：「不限制个数」「自动补充」默认开，隐藏整块不再清掉不限制
// v1.33 medicalOp 删除照片只清理本猫目录下的文件
// v1.34 friendLinkOp 新增 op=version（关于页读线上最新版本，公开不写库）；注册页改邮箱作废验证码
// v1.36 cat 增加排序加速字段：comment_count（便利贴数，审核/删除时维护）、
//       hot_score（热度复合分，加热度时 +1）、name_py（拼音首字母，改名时重建）
// v1.37 recognizeCat 支持读数据库 setting.recognize（此前只认环境变量，
//       管理后台填了也不生效，识猫永远提示「未配置」）
// v1.38 recognizeCat 加 search 的 threshold 拒识阈值；新增 deploy_test=recognize 配置自检
// v1.39 新增 newCatOp + newCatApply 集合：用户提交新猫申请，管理员审核后一次建成
//       cat 文档并把申请照片转成正式 photo（归属保留申请人）；curdOp 给 newCatApply 开
//       add=0（字段白名单 + 强制 pending）/ update=2 / remove=2
// v1.40 新增 notifyManagers：「待审堆积提醒管理员」搬到服务端。此前由客户端调
//       sendMsgV2 发给管理员，而 sendMsgV2 要求 manager>=2，普通用户必然被拒 ——
//       照片/便利贴/反馈三个提醒其实一直静默失败。现由服务端自己查收件人，
//       客户端只传 kind；发送逻辑抽到 _sendSubscribeMsg 供 sendMsgV2 共用
// v1.41 managePhoto 六个成功分支此前都不 return，调用方拿到的是 undefined，
//       任何「拿返回值判成功」的写法都会把成功当失败 —— 这是「批量审核没反应」
//       （照片已写库却留在待审列表）的根因。现统一显式返回 {ok:true,result:true}
// v1.42 addLike 给照片点赞时同步 $inc 宿主猫的 like_count：卡片/详情页的「点赞」
//       是「这只猫收到的赞」，只加在照片上会让猫上永远是 0（历史数据由
//       timeTrigger.countPhoto 的 $sum(photo.like_count) 覆盖式回填纠正）
// v1.43 新猫上报补齐详情页那几栏：newCatApply 白名单加 tutorial（撸猫指南）/
//       adopt（领养状态 0-2）/ sterilized（绝育），newCatOp 建档时原样带进 cat 文档
// v1.44 新猫上报再补五项选填：nickname / birthday（字段级）、relations（猫际关系）、
//       rating（申请人自评，落 rating 集合并重算汇总）、medical（医疗记录，建档后批量落库）。
//       规则集中在 _applyClean.js，提交端和建档端共用；医疗类型清单抽到 _medicalTypes.js
// v1.45 猫名查重：_catName.js 统一「去空白 + 转小写」的归一化判定，三个入口都接上——
//       curdOp（提交申请）、updateCat（管理端建档/改名）、newCatOp.approve（审批最后一道闸）。
//       申请还要和「待审的同名申请」比，避免两条同名申请都过审；改名时用 excludeCatId 排除自己
// v1.46 新增只读预检 action checkCatName：前端在填名字阶段就能提示重名，
//       判定复用 _catName.js；查询异常时降级为「没重」，真正的闸门仍在提交端/审批端
// v1.47 配合 timeTrigger 的自动失踪（autoMissing.js）：照片过审时清掉 missing_auto
//       （有新照片说明猫还在），人工把失踪改回否时也清掉，免得次日又被自动标回去
// v1.48 / v1.49 曾加过「猜猜我是谁」游戏榜（game_record + getGameRank + submitGameScore）
// v1.50 游戏功能整体下线，上面两个 action 一并删除（老客户端调用会落到「未知 action」）
// v1.51 曾试过用 deploy_test=mpcode 生成关于页小程序码，微信回 85412（个人主体未认证）
//       生成不了，已撤回；关于页改用包内图片，见 miniprogram/config.js 的 mpcode_img
// v1.53 新增 deploy_test=colourAudit / colourMigrate：把历史 cat.colour 与筛选项
//       filter.colour 对齐到新版「添加新猫」的 11 个花色口径
// v1.54 徽章抽取概率改存 setting.badge_weights（默认 S1/A9/B30/C60）：新增 getBadgeProbs（公开只读，
//       返回实际生效概率）和 setBadgeWeights（管理员 ≥2 保存，合计 100、无徽章等级须为 0），getBadge 读同一份配置
// v1.55 移植上游猫乐园：新增 gameOp / detectiveOp（小游戏成绩榜与猫谱侦探），
//       两者进 PUBLIC_ACTIONS 公开可读，写成绩/提交猜测由 handler 校验 ctx.openid
//       gameOp：猫乐园小游戏成绩榜（猜猫 / 拼图 / 记忆翻牌 / 合成咪），表 game_record 一局一条，
//               两个榜都在读取时聚合；detectiveOp：猫谱侦探（detective 集合，一人一天一条）。
//       两者均列入 PUBLIC_ACTIONS（未登录可看榜 / 预览），写操作在 handler 内校验 ctx.openid
// v1.65 新增 annualReport：按年聚合用户年度吸猫报告（只读本人数据）
// v1.66 移植「我的拾光册」68 枚 V2 成就：achievement 新增 v2Catalog/v2Sync/v2Event/v2Visit/v2Unread/
//       v2MarkRead/v2Grant/v2Rejudge；旧 awardMetric 桥接到 V2；旧 V1 徽章体系冻结（只读，不再发放）
// v1.67 新增 v2AdminCatalog：管理后台「用户徽章」只读目录（管理员 >=2 可读，含隐藏章真实信息与每枚持有人数）
// v1.68 用户徽章支持后台编辑/新增/下架：新增 v2SaveDef / v2DeleteDef（定义存 achievement_def_v2 覆盖层，判定即时生效）；
//       v2AdminCatalog 附带指标元信息；新增 v2PurgeV1（超管清理旧 V1 数据）
const FUNCTION_VERSION = 'v1.69'

const actionMap = {
    curdOp: curdOpHandler,
    getAllSci: getAllSciHandler,
    catRelationOp: catRelationOpHandler,
    commentCheck: commentCheckHandler,
    genBadgeCode: genBadgeCodeHandler,
    userOp: userOpHandler,
    sendMsgV2: sendMsgV2Handler,
    getMpCode: getMpCodeHandler,
    managePhoto: managePhotoHandler,
    updateCat: updateCatHandler,
    getBadge: getBadgeHandler,
    getBadgeProbs: getBadgeProbsHandler,
    setBadgeWeights: setBadgeWeightsHandler,
    giveBadge: giveBadgeHandler,
    getUserStats: getUserStatsHandler,
    updateCatRating: updateCatRatingHandler,
    getCatStats: getCatStatsHandler,
    updateFollowCats: updateFollowCatsHandler,
    vaccineOp: vaccineOpHandler,
    manageRelationRules: manageRelationRulesHandler,
    initVaccineTypes: initVaccineTypesHandler,
    getURL: getURLHandler,
    getTempCOS: getTempCOSHandler,
    getSignedCOSURL: getSignedCOSURLHandler,
    getAccessToken: getAccessTokenHandler,
    deleteFiles: deleteFilesHandler,
    deleteCosFiles: deleteCosFilesHandler,
    isManager: isManagerHandler,
    adoptionOp: adoptionOpHandler,
    medicalOp: medicalOpHandler,
    getAchievementRank: getAchievementRankHandler,
    achievement: achievementHandler,
    friendLinkOp: friendLinkOpHandler,
    recognizeCat: recognizeCatHandler,
    newCatOp: newCatOpHandler,
    checkCatName: checkCatNameHandler,
    notifyManagers: notifyManagersHandler,
    // 猫乐园：小游戏成绩榜（submit / ranks / myBest）与猫谱侦探（today / generate / guess / ranks / stats / search）
    gameOp: gameOpHandler,
    detectiveOp: detectiveOpHandler,
    // 年度吸猫报告：只读本人数据，需登录（不在 PUBLIC_ACTIONS）
    annualReport: annualReportHandler,
    // 前端 db 直调的只读代理（见 dbOp.js 的安全约束）
    dbOp: dbOpHandler,
}

// 仅服务端内部使用、不允许客户端直接调用的动作：
//   getAccessToken → 会把小程序 access_token 直接返回给调用方
//   deleteFiles / deleteCosFiles → 删除存储文件
// 这些只被其它云函数通过 require() 内部调用，客户端从不直接调用 → 在路由层封死。
const SERVER_ONLY_ACTIONS = { getAccessToken: true, deleteFiles: true, deleteCosFiles: true }

// 允许未登录调用的纯读动作（公开页面用，不涉及任何用户数据写入）。
// getURL 会签发上传凭证，已移出 PUBLIC_ACTIONS：只允许登录用户调用，
// 定时任务内部通过 createInternalCtx 透传身份调用，不受此限制。
// getTempCOS 为旧版前端兼容保留：返回的凭证已被限定为「只读 + 公开图片目录」，
// 覆盖不到 medical/ 等隐私对象，也不再具备任何写权限。旧版本下线后删除。
const PUBLIC_ACTIONS = {
    getAllSci: true,
    getAchievementRank: true,
    getBadgeProbs: true,
    getSignedCOSURL: true,
    getTempCOS: true,
    // 猫名查重预检：纯读、只回「这个名字是否已被占用」。
    // 未登录也能调，是因为它返回的信息本来就等于翻一遍首页列表能看到的东西
    checkCatName: true,
    // 猫乐园榜单只读公开（未登录可看榜）；gameOp 写成绩仍要求已登录，handler 内校验 ctx.openid
    gameOp: true,
    // 猫谱侦探可未登录预览与看榜；guess 在 handler 内强制校验 ctx.openid。
    // today / search 未登录不写玩家进度（首次访问会生成当日题目快照，幂等）；
    // op=generate 供 timeTrigger 定时预生成，幂等（已存在直接返回、不覆盖）
    detectiveOp: true,
}

// friendLinkOp 里不需要登录的 op：都是纯读、不碰用户数据，关于页未登录也要看
const PUBLIC_FRIENDLINK_OPS = { logos: true, version: true }

// 日志/审计里打印 openid 一律脱敏（前 4 后 4），避免明文落到日志系统
function maskOpenid(value) {
    const s = String(value || '')
    if (!s) return ''
    if (s.length <= 8) return s.slice(0, 2) + '***'
    return s.slice(0, 4) + '***' + s.slice(-4)
}

// 云函数入口：把 event 组装成 handler 统一使用的 ctx
// （ctx.args / ctx.cloud / ctx.httpclient / ctx.openid）。

exports.main = async (event, context) => {
    const args = (event && typeof event === 'object') ? event : {}

    // 控制台试运行传 JSON 布尔，CLI 的 -p deploy_test=true 传的是字符串，两种都认。
    // 这个分支只回版本号字符串，不读库不写库，smoke 测试也靠它探活，保持公开。
    if (args.deploy_test === true || args.deploy_test === 'true') {
        return FUNCTION_VERSION
    }

    const ctx = {
        args,
        cloud: {
            db: createDb(),
            function: createFunctionAdapter(),
            file: createFileAdapter(),
            // 注意：支付宝云不存在平台侧微信身份，这个方法只在内部兜底时用；
            //       真实身份走下面的 token 解析。
            user: {
                async getInfo() {
                    return { success: false, result: { user: { oAuthUserId: ctx.openid || null } } }
                },
            },
        },
        httpclient: createHttpClient(),
        openid: null,
        // 平台上下文里的 appId（友链上报拿不到 env 时用它兜底）
        appId: String((context && context.appId) || ''),
    }

    // deploy_test 自检/运维分支统一鉴权，且都在身份解析之前把关：
    //   - 写库或调外部接口（recognize_probe / newcat / colourMigrate）：只认服务端密钥 __serverKey
    //     （值＝环境变量 OSS_SECRET_KEY，且必须非空），客户端拿不到。
    //   - 只读自检（recognize / notify / colourAudit）：认服务端密钥，或 manager>=99 的登录态。
    // 绝不打印密钥值。
    const deployServerKey = process.env.OSS_SECRET_KEY
    const hasDeployServerKey = !!deployServerKey && String(args.__serverKey || '') === String(deployServerKey)
    async function deployTestAuthorized(write) {
        if (hasDeployServerKey) return true
        if (!write) {
            const openid = await authHandler.resolveOpenid(ctx, args.__token)
            if (openid && await isManagerHandler(createInternalCtx(ctx, { openid, req: 99 }))) return true
        }
        return false
    }

    // 识猫配置自检（脱敏）：只回脱敏信息（key 长度 + 前后 4 位），需要 db 才能读到 setting.recognize
    if (args.deploy_test === 'recognize') {
        if (!await deployTestAuthorized(false)) return { ok: false, msg: 'forbidden' }
        return await recognizeCatHandler.diagnose(ctx)
    }

    // 识猫真实探测：用当前配置真打一次 MeowID，回状态码和判定
    if (args.deploy_test === 'recognize_probe') {
        if (!await deployTestAuthorized(true)) return { ok: false, msg: 'forbidden' }
        return await recognizeCatHandler.probe(ctx)
    }

    // 新猫申请自检：集合建不建得起来、count 能不能跑、写一条探针再删掉。
    // 命令行：cpt cloudbase fn invoke unionOp -e <env> -p "deploy_test=newcat&__serverKey=<OSS_SECRET_KEY>"
    if (args.deploy_test === 'newcat') {
        if (!await deployTestAuthorized(true)) return { ok: false, msg: 'forbidden' }
        return await diagNewCatApply(ctx)
    }

    // 管理员提醒自检：cpt cloudbase fn invoke unionOp -e <env> -p "deploy_test=notify"
    // 只读配置和待审数，不发消息
    if (args.deploy_test === 'notify') {
        if (!await deployTestAuthorized(false)) return { ok: false, msg: 'forbidden' }
        return await diagNotify(ctx)
    }

    // 花色口径自查（只读）
    if (args.deploy_test === 'colourAudit') {
        if (!await deployTestAuthorized(false)) return { ok: false, msg: 'forbidden' }
        return await diagColourAudit(ctx)
    }

    // 花色口径迁移：默认只算不写，apply=1 才真改
    if (args.deploy_test === 'colourMigrate') {
        if (!await deployTestAuthorized(true)) return { ok: false, msg: 'forbidden' }
        return await runColourMigrate(ctx)
    }

    // ===== 登录：唯一不需要 token 的动作 =====
    if (args.unionAction === 'login') {
        return await authHandler.login(ctx)
    }


    // ===== 初始化数据：部署时由命令行调用，口令是 MP_SECRET =====
    if (args.unionAction === 'initData') {
        return await initDataHandler(ctx)
    }

    // ===== 身份解析：token → openid =====
    const claimedOpenid = args.openid
    ctx.openid = await authHandler.resolveOpenid(ctx, args.__token)

    if (claimedOpenid && ctx.openid && String(claimedOpenid) !== String(ctx.openid)) {
        // 正常客户端不会出现这种情况；一旦出现即代表有人在冒充，留痕便于排查（openid 脱敏）
        console.log('[SECURITY] identity mismatch: claimed=' + maskOpenid(claimedOpenid) + ' real=' + maskOpenid(ctx.openid) +
            ' action=' + String(args.unionAction))
    }

    // 客户端传来的 openid 一律不可信，统一覆盖成服务端解析出来的身份
    ctx.args.openid = ctx.openid

    const callerOpenid = await getCallerOpenid(ctx)
    // 把服务端解析出的登录标志透传给 handler（dbOp 据此做匿名/登录集合分档）。
    // 唯一可信来源是 ctx.openid；客户端自报的 args.openid 上面已覆盖。
    ctx.isLoggedIn = !!callerOpenid

    const action = args.unionAction
    if (!action) {
        return { errMsg: 'no action specified', ok: false }
    }

    // 服务端内部通道：仅 getURL 放行，供定时器 timeTrigger/photoProcess 取预签名凭证。
    // __serverKey 来自云函数环境变量 OSS_SECRET_KEY，客户端拿不到；绝不打印其值。
    // 严格限定 action === 'getURL'，绝不对所有动作放开。
    if (action === 'getURL' || action === 'getTempCOS') {
        const serverKey = process.env.OSS_SECRET_KEY
        if (serverKey && String(args.__serverKey || '') === String(serverKey)) {
            ctx.openid = ctx.openid || 'system-internal'
            ctx.isLoggedIn = true
            ctx.isInternal = true
        }
    }

    if (SERVER_ONLY_ACTIONS[action]) {
        console.log('[SECURITY] blocked server-only action from client: ' + action)
        return { errMsg: 'forbidden: server-only action', ok: false }
    }

    const handler = actionMap[action]
    if (!handler) {
        return { errMsg: `unknown action: ${action}`, ok: false }
    }

    // 需要身份的动作：没有登录态直接拒绝，避免出现「匿名调用以 null 身份写库」这种半吊子状态。
    // dbOp 只读且走白名单，公开页面首屏可能先于登录完成，故放行。
    // friendLinkOp 的 logos / version 同理：关于页对未登录用户也展示友链和版本号，
    // 它们只读中心、不写库。
    const publicFriendLink = action === 'friendLinkOp' &&
        PUBLIC_FRIENDLINK_OPS[String(args.op || '')] === true
    // 用 ctx.isLoggedIn 而非 callerOpenid：服务端内部通道（当前仅 getURL）会把它置真，
    // 其余情况 ctx.isLoggedIn === !!callerOpenid，行为不变。
    if (!ctx.isLoggedIn && action !== 'dbOp' && !PUBLIC_ACTIONS[action] && !publicFriendLink) {
        return { errMsg: 'unauthenticated', ok: false, needLogin: true }
    }

    // 兜底：业务 handler 约定「不 throw，错误统一返回 {ok:false,errMsg}」，
    // 这里再包一层 catch，把漏网的异常也转成一致结构，避免未捕获 rejection 冒到平台。
    try {
        return await handler(ctx)
    } catch (e) {
        console.error('[unionOp] unhandled error in action ' + action + ':', e && e.message, e && e.stack)
        return { ok: false, errMsg: (e && e.message) || ('action ' + action + ' failed') }
    }
}

// ── 新猫申请集合自检（deploy_test=newcat）────────────────────────────────
// 排查「提交新猫报错」时用：能建库、能 count、能写能删一条探针，说明云函数侧没问题，
// 问题就在前端或网络。所有异常都转成字符串返回，不让自检本身炸掉。
function errText(e) {
    if (!e) return 'unknown'
    return String(e.message || e.errMsg || e.code || e)
}

async function diagNewCatApply(ctx) {
    const out = { version: FUNCTION_VERSION, steps: [] }
    const db = ctx.cloud.db
    // 上传白名单要用 setting.filter.campuses 判定校区目录，这里先把真实值取出来
    try {
        const { result: filter } = await db.collection('setting').findOne({ _id: 'filter' })
        out.filter = { exists: !!filter, campuses: (filter && filter.campuses) || null }
    } catch (e) {
        out.filter = { error: errText(e) }
    }
    try {
        const { result: pages } = await db.collection('setting').findOne({ _id: 'pages' })
        out.pagesKeys = pages ? Object.keys(pages) : null
    } catch (e) {
        out.pagesKeys = errText(e)
    }
    // 用真实 campuses 跑一遍白名单判定，直接看哪种文件名会被拒
    try {
        const { getCampuses, isCampusPhotoKey } = require('./_objectPaths.js')
        const campuses = await getCampuses(ctx)
        out.uploadCheck = {
            campuses,
            sample: campuses.map(c => `/${c}/00000000-0000-4000-8000-000000000000.jpg`),
            pass: campuses.map(c => isCampusPhotoKey(`${c}/00000000-0000-4000-8000-000000000000.jpg`, campuses)),
        }
    } catch (e) {
        out.uploadCheck = { error: errText(e) }
    }
    try {
        const created = await db.createCollection('newCatApply')
        out.steps.push({ step: 'createCollection', ok: true, result: created && created.result ? created.result : created })
    } catch (e) {
        // 已存在也会抛，把这个信息也带回去，正好用来判断集合在不在
        out.steps.push({ step: 'createCollection', ok: false, error: errText(e) })
    }
    try {
        const r = await db.collection('newCatApply').count({ state: 'pending' })
        out.steps.push({ step: 'count', ok: true, count: r && r.result })
    } catch (e) {
        out.steps.push({ step: 'count', ok: false, error: errText(e) })
    }
    let probeId = null
    try {
        const ins = await db.collection('newCatApply').insertOne({
            probe: true,
            state: 'pending',
            photos: [{ photo_id: 'probe', photo_file_id: '' }],
            create_date: new Date(),
        })
        probeId = (ins && (ins.insertedId || ins._id)) || null
        out.steps.push({ step: 'insert', ok: true, id: probeId })
    } catch (e) {
        out.steps.push({ step: 'insert', ok: false, error: errText(e) })
    }
    if (probeId) {
        try {
            await db.collection('newCatApply').deleteOne({ _id: probeId })
            out.steps.push({ step: 'delete', ok: true })
        } catch (e) {
            out.steps.push({ step: 'delete', ok: false, error: errText(e) })
        }
    }
    out.ok = out.steps.every(s => s.ok)
    return out
}

// 管理员提醒自检：只看配置和待审数，**不发送任何消息**（免得排查时把管理员手机震一遍）。
// 命令行：cpt cloudbase fn invoke unionOp -e <env> -p "deploy_test=notify"
async function diagNotify(ctx) {
    const out = { version: FUNCTION_VERSION, kinds: {} }
    const db = ctx.cloud.db
    let subscribe = null
    let subMsg = null
    try {
        const { result: pages } = await db.collection('setting').findOne({ _id: 'pages' })
        subscribe = (pages && pages.subscribe) || null
    } catch (e) {
        out.subscribeError = String(e.message || e.errMsg || e)
    }
    try {
        const { result: msg } = await db.collection('setting').findOne({ _id: 'subscribeMsg' })
        subMsg = msg || null
    } catch (e) {
        out.subscribeMsgError = String(e.message || e.errMsg || e)
    }

    // 模板 ID 必须存在且不是占位符，否则发不出去；这里只回报「填没填」，不回吐 ID
    const tplOk = (name) => {
        const id = subscribe && subscribe[name + '#ID']
        return !!id && id !== 'your_template_id'
    }
    out.templates = {
        notifyVerify: tplOk('notifyVerify'),
        notifyChkFeedback: tplOk('notifyChkFeedback'),
        verify: tplOk('verify'),
    }
    out.throttleAt = (subMsg && subMsg.notifyAt) || null
    out.settings = {
        verifyPhoto: (subMsg && subMsg.verifyPhoto) || null,
        chkFeedback: (subMsg && subMsg.chkFeedback) || null,
        newCatApply: (subMsg && subMsg.newCatApply) || null,
    }

    const probes = {
        photo: { collection: 'photo', query: { verified: false } },
        comment: { collection: 'comment', query: { needVerify: true } },
        feedback: { collection: 'feedback', query: { dealed: false } },
        newcat: { collection: 'newCatApply', query: { state: 'pending' } },
    }
    for (const name of Object.keys(probes)) {
        const p = probes[name]
        try {
            const { result } = await db.collection(p.collection).count(p.query)
            out.kinds[name] = { pending: result || 0 }
        } catch (e) {
            out.kinds[name] = { error: String(e.message || e.errMsg || e) }
        }
    }
    try {
        const { result: managers } = await db.collection('user').find({ manager: { $gte: 2 } })
        out.managers = ((managers || []).filter(u => u && u.openid)).length
    } catch (e) {
        out.managers = String(e.message || e.errMsg || e)
    }
    return out
}

// ── 花色口径对齐（deploy_test=colourAudit / colourMigrate）────────────────
// 新版「添加新猫」的花色只有下面这 11 个值，而老库里存的是「橘白」「重点色」「玳瑁」
// 这类别的写法；首页筛选是按 setting.filter.colour 精确匹配的，两边口径不一致就会
// 出现「猫在谱里、却怎么筛都筛不出来」。这里把 cat.colour 和 filter.colour 统一成一套。
const COLOUR_CANON = ['黑', '白', '橘', '蓝', '狸花', '三花', '奶牛', '布偶', '暹罗', '无毛', '银渐层']

// 老写法 → 新值。没命中的落到「不确定」（空字符串）并单独报出来，不悄悄丢掉。
const COLOUR_ALIAS = {
    '黑': '黑', '黑猫': '黑', '纯黑': '黑', '全黑': '黑', '黑色': '黑',
    '白': '白', '白猫': '白', '纯白': '白', '全白': '白', '白色': '白',
    '橘': '橘', '橘猫': '橘', '大橘': '橘', '大橘猫': '橘', '橘白': '橘', '橘子': '橘',
    '橘黄': '橘', '橙': '橘', '橙猫': '橘', '黄': '橘',
    '蓝': '蓝', '蓝猫': '蓝', '英短蓝': '蓝', '蓝灰': '蓝', '灰': '蓝', '灰猫': '蓝',
    '狸花': '狸花', '狸花猫': '狸花', '虎斑': '狸花', '狸花加白': '狸花', '虎斑加白': '狸花',
    '棕虎斑': '狸花', '狸白': '狸花',
    '三花': '三花', '三花猫': '三花',
    // 玳瑁和「三花」只差白斑，新口径里没有单列，并到三花
    '玳瑁': '三花', '玳瑁猫': '三花', '玳瑁白': '三花',
    '奶牛': '奶牛', '奶牛猫': '奶牛', '黑白': '奶牛', '黑白花': '奶牛', '燕尾服': '奶牛',
    '布偶': '布偶', '布偶猫': '布偶',
    // 重点色是花色不是品种，但图标只有暹罗那张，先归到暹罗
    '暹罗': '暹罗', '暹罗猫': '暹罗', '重点色': '暹罗',
    '无毛': '无毛', '无毛猫': '无毛', '斯芬克斯': '无毛',
    '银渐层': '银渐层', '银虎斑': '银渐层', '渐层': '银渐层', '银渐层猫': '银渐层',
    '': '',
}

function colourTarget(raw) {
    const key = String(raw == null ? '' : raw).trim()
    if (Object.prototype.hasOwnProperty.call(COLOUR_ALIAS, key)) return COLOUR_ALIAS[key]
    return { unmapped: true, target: '' }
}

// 自查：只读。看现在库里有哪些写法、各多少条、筛选面板里是什么。
async function diagColourAudit(ctx) {
    const db = ctx.cloud.db
    const out = { version: FUNCTION_VERSION, canon: COLOUR_CANON }
    try {
        const { result: total } = await db.collection('cat').count({})
        out.catTotal = total
    } catch (e) {
        out.catTotal = errText(e)
    }
    try {
        const { result: rows } = await db.collection('cat').aggregate([
            { $group: { _id: '$colour', n: { $sum: 1 } } },
            { $sort: { n: -1 } },
        ])
        const plan = []
        for (const row of rows || []) {
            const raw = row._id == null ? '' : String(row._id)
            const t = colourTarget(raw)
            plan.push({
                from: raw === '' ? '(空)' : raw,
                n: row.n,
                to: t.unmapped ? '(未匹配→不确定)' : (t === '' ? '(空)' : t),
            })
        }
        out.cats = plan
    } catch (e) {
        out.cats = { error: errText(e) }
    }
    try {
        const { result: filter } = await db.collection('setting').findOne({ _id: 'filter' })
        out.filterColour = (filter && filter.colour) || null
    } catch (e) {
        out.filterColour = errText(e)
    }
    return out
}

// 迁移：默认只算不写，带 apply=1 才真改。
// cpt cloudbase fn invoke unionOp -e maopu -p "deploy_test=colourMigrate&__serverKey=<OSS_SECRET_KEY>"
// cpt cloudbase fn invoke unionOp -e maopu -p "deploy_test=colourMigrate&apply=1&__serverKey=<OSS_SECRET_KEY>"
async function runColourMigrate(ctx) {
    const db = ctx.cloud.db
    const apply = String(ctx.args.apply || '') === '1'
    const out = { version: FUNCTION_VERSION, applied: apply, changes: [], unmapped: [] }
    let rows = []
    try {
        const res = await db.collection('cat').aggregate([
            { $group: { _id: '$colour', n: { $sum: 1 } } },
            { $sort: { n: -1 } },
        ])
        rows = res.result || []
    } catch (e) {
        return Object.assign(out, { error: 'group failed: ' + errText(e) })
    }
    for (const row of rows) {
        const raw = row._id == null ? '' : String(row._id)
        const t = colourTarget(raw)
        if (t && t.unmapped) {
            out.unmapped.push({ from: raw, n: row.n })
            if (!apply) continue
            const { result } = await db.collection('cat').updateMany(
                { colour: raw }, { $set: { colour: '' } })
            out.changes.push({ from: raw, to: '(空)', n: result })
            continue
        }
        if (raw === t) continue
        out.changes.push({ from: raw === '' ? '(空)' : raw, to: t === '' ? '(空)' : t, n: row.n, dry: !apply })
        if (!apply) continue
        const { result } = await db.collection('cat').updateMany(
            { colour: raw }, { $set: { colour: t } })
        out.changes[out.changes.length - 1].done = result
    }
    if (apply) {
        try {
            const { result: filter } = await db.collection('setting').findOne({ _id: 'filter' })
            const before = (filter && filter.colour) || []
            await db.collection('setting').updateOne(
                { _id: 'filter' }, { $set: { colour: COLOUR_CANON } })
            out.filter = { before: before, after: COLOUR_CANON }
        } catch (e) {
            out.filter = { error: errText(e) }
        }
    }
    return out
}
