// 猫名查重预检（只读）：前端在「填写新猫」阶段就能知道名字撞没撞，
// 不用等提交被拒、更不用等管理员审批时才发现。
//
// 判定本体在 _catName.js，和提交端（curdOp）、建档端（updateCat）、
// 审批端（newCatOp.approve）是同一份，避免出现「预检说没重、审批说有重」。
//
// 只读、不写库、不需要登录：返回的是「这个名字是否存在」，
// 本来就是任何用户在小程序里翻列表都能看到的信息，不构成隐私泄露。
const { checkCatName } = require('./_catName.js')

module.exports = async (ctx) => {
    const name = ctx.args && ctx.args.name
    if (typeof name !== 'string' || !name.trim()) {
        return { ok: false, errMsg: 'need name' }
    }
    try {
        const dup = await checkCatName(ctx.cloud.db, name)
        return dup
            ? { ok: true, dup: true, msg: dup.msg, where: dup.where, name: dup.name }
            : { ok: true, dup: false, msg: '' }
    } catch (error) {
        // 预检失败不能挡住用户提交：这里只回「没查到」，
        // 真正的闸门在提交端和审批端，那边失败是明确的拒绝
        console.error('[checkCatName] 查重失败', error && error.message)
        return { ok: true, dup: false, msg: '', degraded: true }
    }
}
