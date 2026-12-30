// 通知管理员：待审内容堆积到阈值时，给管理员发一条订阅消息。
//
// 为什么必须放在云函数里：
//   sendMsgV2 对「touser 不是自己」的请求要求 manager>=2（否则任何人都能借订阅消息
//   接口给任意 openid 发消息）。而照片 / 便利贴 / 反馈 / 新猫申请的提交者都是普通
//   用户，客户端直接发一定被拒——迁到支付宝云之后，msg.js 里那三个
//   sendNotifyXxx 其实一直静默失败，只是没人看得见。
//   放到服务端后，收件人由服务端自己查（只查 manager>=2），客户端只说「哪一类需要
//   提醒」，既发得出去，也不会变成「任意人可用的骚扰通道」。
//
// 客户端传参：{ kind: 'photo' | 'comment' | 'feedback' | 'newcat' }
const { sendSubscribeMsg } = require('./_sendSubscribeMsg.js')

// 同一类提醒 30 分钟内不重复发：一次上传高峰可能几十个人同时触发，
// 没有节流就会把收件人轰炸一顿
const THROTTLE_MS = 30 * 60 * 1000
// 只发给这个等级以上的管理员
const MANAGER_LEVEL = 2

const KINDS = {
    photo: {
        collection: 'photo',
        query: { verified: false },
        timeField: 'mdate',
        // 阈值 / 收件人上限沿用 setting.subscribeMsg.verifyPhoto
        settingKey: 'verifyPhoto',
        template: 'notifyVerify',
        page: 'pages/manage/checkPhotos/checkPhotos',
        title: '又有几张新的照片啦，有空看看猫猫吧',
        fallbackTrigger: 6,
    },
    comment: {
        collection: 'comment',
        query: { needVerify: true },
        timeField: 'create_date',
        // 便利贴从上线起就借照片那一组阈值设置，保持一致免得两套配置打架
        settingKey: 'verifyPhoto',
        template: 'notifyVerify',
        page: 'pages/manage/checkComment/checkComment',
        title: '又有几张新便利贴啦，有空看看吧',
        fallbackTrigger: 6,
    },
    feedback: {
        collection: 'feedback',
        query: { dealed: false },
        timeField: 'openDate',
        settingKey: 'chkFeedback',
        template: 'notifyChkFeedback',
        page: 'pages/manage/checkFeedbacks/checkFeedbacks',
        title: '还有同学的反馈没被处理哦',
        // 反馈一条就该看，不设阈值
        needTrigger: false,
    },
    newcat: {
        collection: 'newCatApply',
        query: { state: 'pending' },
        timeField: 'create_date',
        // setting.subscribeMsg.newCatApply 是可选的，没配就用下面的默认值
        settingKey: 'newCatApply',
        template: 'notifyVerify',
        page: 'pages/manage/checkNewCats/checkNewCats',
        title: '有新猫申请待审核啦',
        // 新猫申请量小，但每一条都要建档，有一条就提醒
        fallbackTrigger: 1,
    },
}

// 云函数容器是 UTC，直接取 getHours() 会比北京时间少 8 小时，
// 管理员看到的「最早一条」就会莫名其妙差一截。统一按东八区格式化。
const CN_OFFSET = 8 * 3600 * 1000

function formatTime(value) {
    const stamp = value ? new Date(value).getTime() : Date.now()
    if (isNaN(stamp)) return ''
    const d = new Date(stamp + CN_OFFSET)
    const pad = n => (n < 10 ? '0' + n : String(n))
    // 微信 time 类型只认「15:01」或「2019年10月1日 15:01」这种写法
    return `${d.getUTCFullYear()}年${d.getUTCMonth() + 1}月${d.getUTCDate()}日 ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
}

function shuffle(list) {
    // Fisher-Yates：每次提醒换个顺序，避免总是前几位管理员被打扰
    const arr = list.slice()
    for (let i = arr.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1))
        const tmp = arr[i]
        arr[i] = arr[j]
        arr[j] = tmp
    }
    return arr
}

// setting.pages.subscribe 里存的是「模板名#字段名」→ 值，这里还原成一组的对象
function parseTemplate(rawSubscribe, name) {
    if (!rawSubscribe) return null
    const prefix = name + '#'
    const cfg = {}
    for (const key of Object.keys(rawSubscribe)) {
        if (key.indexOf(prefix) === 0) {
            cfg[key.slice(prefix.length)] = rawSubscribe[key]
        }
    }
    if (!cfg.ID || cfg.ID === 'your_template_id') return null
    return cfg
}

async function readSetting(ctx, id) {
    try {
        const res = await ctx.cloud.db.collection('setting').findOne({ _id: id })
        return (res && res.result) || null
    } catch (err) {
        console.warn('[notifyManagers] 读 setting 失败: ' + id, err && err.message)
        return null
    }
}

module.exports = async (ctx) => {
    const kindName = String(ctx.args.kind || '')
    const kind = KINDS[kindName]
    if (!kind) {
        return { ok: false, errMsg: 'unknown kind: ' + kindName }
    }

    const pagesSetting = await readSetting(ctx, 'pages')
    const tpl = parseTemplate(pagesSetting && pagesSetting.subscribe, kind.template)
    if (!tpl) {
        // 模板没配就别装作发出去了，把原因带回去，排查时不用猜
        return { ok: false, errMsg: '模板「' + kind.template + '」未配置' }
    }
    const subMsgSetting = (await readSetting(ctx, 'subscribeMsg')) || {}

    // ── 有多少条待审、最早一条是什么时候 ──
    let pending = 0
    let earliest = null
    try {
        const conf = await ctx.cloud.db.collection(kind.collection).count(kind.query)
        pending = (conf && conf.result) || 0
        // 新集合（newCatApply）在还没人提交过时可能报「不存在」，按 0 处理
    } catch (err) {
        const msg = String((err && (err.errMsg || err.message)) || '')
        if (!/not exist|not found|不存在/i.test(msg)) {
            return { ok: false, errMsg: '统计待审数失败：' + msg }
        }
        pending = 0
    }
    if (!pending) {
        return { ok: true, skipped: 'nothing pending' }
    }

    try {
        const res = await ctx.cloud.db.collection(kind.collection).find(kind.query, {
            sort: { [kind.timeField]: 1 },
            limit: 1,
        })
        const first = ((res && res.result) || [])[0]
        earliest = first ? first[kind.timeField] : null
    } catch (err) {
        // 时间取不到不影响提醒本身，用当前时间兜底（formatTime 会处理 null）
        earliest = null
    }

    // ── 阈值 ──
    const conf = subMsgSetting[kind.settingKey] || {}
    const trigger = kind.needTrigger === false ? 1 : (conf.triggerNum || kind.fallbackTrigger || 1)
    if (pending < trigger) {
        return { ok: true, skipped: 'below trigger', pending, trigger }
    }

    // ── 收件人：服务端自己查，客户端无从指定 ──
    // 排除调用者自己：管理员亲自传了张照片，再收到「又有新照片啦」很傻。
    // 站点只有一位管理员时这条尤其明显（自检里 managers 常常就是 1）。
    const caller = String(ctx.args.openid || '')
    let managers = []
    try {
        const res = await ctx.cloud.db.collection('user').find({ manager: { $gte: MANAGER_LEVEL } })
        managers = ((res && res.result) || [])
            .filter(u => u && u.openid && String(u.openid) !== caller)
    } catch (err) {
        return { ok: false, errMsg: '读管理员列表失败：' + String((err && err.message) || err) }
    }
    if (!managers.length) {
        return { ok: true, skipped: 'no other manager', pending }
    }

    // ── 节流：条件更新原子占位，两个人同时触发时只有一个能过 ──
    // 放在收件人之后，避免「没人可发」也把 30 分钟额度用掉。
    // 原来是「先读 notifyAt 判断、再无条件写回」，并发请求都读到旧值时会一起发出去；
    // 现在只有「该 kind 的 notifyAt 不存在 / 为空 / 早于节流窗口」时条件更新才会命中。
    // _adapter.updateOne 只允许等值定位单条，带 $or/$exists/$lte 的条件更新走 updateMany（服务端受控场景）；
    // 条件里的日期比较必须写成 {$date: ISO}（支付宝云只认这种扩展 JSON，见 dateQuery.js）。
    const now = new Date()
    const cutoff = new Date(now.getTime() - THROTTLE_MS)
    const notifyField = `notifyAt.${kindName}`
    let throttled = false
    try {
        const claim = await ctx.cloud.db.collection('setting').updateMany(
            {
                _id: 'subscribeMsg',
                $or: [
                    { [notifyField]: { $exists: false } },
                    { [notifyField]: null },
                    { [notifyField]: { $lte: { $date: cutoff.toISOString() } } },
                ],
            },
            { $set: { [notifyField]: now } }
        )
        if (!(claim && claim.matchedCount)) {
            // 没抢到占位：要么还在窗口内，要么 subscribeMsg 文档本身不存在（没处写节流位）/字段形态异常。
            // 回查一次区分：窗口内 → 节流跳过；否则退化成「可能多发一次」，不能把提醒整个吞掉
            const latest = await readSetting(ctx, 'subscribeMsg')
            const lastRaw = latest && latest.notifyAt ? latest.notifyAt[kindName] : null
            const last = lastRaw ? new Date(lastRaw).getTime() : 0
            if (last && now.getTime() - last < THROTTLE_MS) throttled = true
        }
    } catch (err) {
        // 节流写不进去就退化成「可能多发一次」，不能因为它把提醒整个吞掉
        console.warn('[notifyManagers] 写节流时间失败', err && err.message)
    }
    if (throttled) {
        return { ok: true, skipped: 'throttled', pending }
    }

    const receiverMax = conf.receiverNum || 3
    const data = {
        [tpl.title || 'thing2']: { value: kind.title },
        [tpl.number || 'number5']: { value: pending },
        [tpl.time || 'time6']: { value: formatTime(earliest) },
    }

    let sent = 0
    const failures = []
    for (const manager of shuffle(managers)) {
        if (sent >= receiverMax) break
        const out = await sendSubscribeMsg(ctx, {
            touser: manager.openid,
            templateId: tpl.ID,
            page: kind.page,
            data,
        })
        if (out && out.ok && out.apiResponse && out.apiResponse.errCode === 0) {
            sent += 1
        } else {
            // 43101 = 用户没订阅过 / 一次性额度用完，属正常情况，只留一条便于排查
            failures.push((out && (out.apiResponse && out.apiResponse.errMsg)) || (out && out.error) || 'unknown')
        }
    }

    return { ok: true, pending, sent, failed: failures.length, failures: failures.slice(0, 3) }
}
