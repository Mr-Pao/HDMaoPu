const { getCallerOpenid } = require('./_helper.js')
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
const getAccessTokenHandler = require('./getAccessToken.js')
const deleteFilesHandler = require('./deleteFiles.js')
const deleteCosFilesHandler = require('./deleteCosFiles.js')
const isManagerHandler = require('./isManager.js')
const adoptionOpHandler = require('./adoptionOp.js')
const medicalOpHandler = require('./medicalOp.js')
const getAchievementRankHandler = require('./getAchievementRank.js')
const manageAchievementCatalogHandler = require('./manageAchievementCatalog.js')
const achievementHandler = require('./achievement.js')
const friendLinkOpHandler = require('./friendLinkOp.js')
const recognizeCatHandler = require('./recognizeCat.js')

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
const FUNCTION_VERSION = 'v1.34'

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
    getAccessToken: getAccessTokenHandler,
    deleteFiles: deleteFilesHandler,
    deleteCosFiles: deleteCosFilesHandler,
    isManager: isManagerHandler,
    adoptionOp: adoptionOpHandler,
    medicalOp: medicalOpHandler,
    getAchievementRank: getAchievementRankHandler,
    manageAchievementCatalog: manageAchievementCatalogHandler,
    achievement: achievementHandler,
    friendLinkOp: friendLinkOpHandler,
    recognizeCat: recognizeCatHandler,
    // 前端 db 直调的只读代理（见 dbOp.js 的安全约束）
    dbOp: dbOpHandler,
}

// 仅服务端内部使用、不允许客户端直接调用的动作：
//   getAccessToken → 会把小程序 access_token 直接返回给调用方
//   deleteFiles / deleteCosFiles → 删除存储文件
// 这些只被其它云函数通过 require() 内部调用，客户端从不直接调用 → 在路由层封死。
const SERVER_ONLY_ACTIONS = { getAccessToken: true, deleteFiles: true, deleteCosFiles: true }

// 允许未登录调用的纯读动作（公开页面用，不涉及任何用户数据写入）。
// getTempCOS 是例外：timeTrigger 定时器会不带登录态调它（取 COS 凭证），所以放行。
// getURL 会签发上传凭证，已移出 PUBLIC_ACTIONS：只允许登录用户调用，
// 定时任务内部通过 createInternalCtx 透传身份调用，不受此限制。
const PUBLIC_ACTIONS = {
    getAllSci: true,
    getAchievementRank: true,
    getTempCOS: true,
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

    // 控制台试运行传 JSON 布尔，CLI 的 -p deploy_test=true 传的是字符串，两种都认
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
    if (action === 'getURL') {
        const serverKey = process.env.OSS_SECRET_KEY
        if (serverKey && String(args.__serverKey || '') === String(serverKey)) {
            ctx.openid = ctx.openid || 'system-internal'
            ctx.isLoggedIn = true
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
