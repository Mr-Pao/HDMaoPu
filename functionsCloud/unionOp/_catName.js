// 猫名查重：三个入口共用同一份判定，标准不一致等于白拦
//   curdOp            用户提交 newCatApply
//   updateCat         管理员建档 / 改名
//   newCatOp.approve  审批通过时的最后一道闸
//
// 归一化只做「去掉所有空白 + 转小写」：
//   「咪 咪」「咪咪 」「MIMI」「mimi」视为同一个名字。
// 故意不做繁简转换和拼音模糊：「大黄」与「大黃」在不同猫谱里可能真是两只猫，
// 再模糊下去会误拦得让人没法取名（同名猫本身也不是绝对禁止，是让人确认一下）。
//
// 撞名检查要扫全表，因为数据库里存的是原值、没法按归一化结果等值查询。
// cat 文档很大（简介、关系、评分汇总），所以只投影 name 一个字段；
// 1000 条是适配层单次查询上限（见 _adapter.js 的 MAX_LIMIT），
// 这个规模够任何校园猫谱用，真超了也只是漏掉最老的那批猫。
const MAX_SCAN = 1000

function normName(name) {
    return String(name === undefined || name === null ? '' : name)
        .replace(/[\s\u3000]/g, '')
        .toLowerCase()
}

// 在「未软删的正式猫」里找同名
async function findInCats(db, key, excludeCatId) {
    const { result: cats } = await db.collection('cat').find(
        { deleted: { $ne: 1 } },
        { projection: { name: 1 }, limit: MAX_SCAN }
    )
    for (const cat of cats || []) {
        if (excludeCatId && cat._id === excludeCatId) continue
        if (normName(cat.name) === key) {
            return { where: 'cat', _id: cat._id, name: cat.name }
        }
    }
    return null
}

// 在「还有人在等审核的申请」里找同名：两条同名申请同时过审就会得到两只同名猫，
// 所以在提交端就要拦住。集合没建过（老库第一次用）时按「没有」处理。
async function findInApplies(db, key, skipApplyId) {
    let rows = []
    try {
        const { result } = await db.collection('newCatApply').find(
            { state: 'pending' },
            { projection: { name: 1 }, limit: MAX_SCAN }
        )
        rows = result || []
    } catch (e) {
        return null
    }
    for (const row of rows) {
        if (skipApplyId && row._id === skipApplyId) continue
        if (normName(row.name) === key) {
            return { where: 'apply', _id: row._id, name: row.name }
        }
    }
    return null
}

/**
 * 查重。没撞返回 null，撞了返回 { where, _id, name, msg }。
 *
 * options.excludeCatId  改名时把自己排除，否则改个错别字都会被自己拦住
 * options.skipApplyId   审批时排除正在通过的那条申请，它本身就是同名申请
 */
async function checkCatName(db, name, options) {
    const opt = options || {}
    const key = normName(name)
    if (!key) return null

    const dup = await findInCats(db, key, opt.excludeCatId)
        || await findInApplies(db, key, opt.skipApplyId)
    if (!dup) return null

    const shown = String(dup.name || name)
    dup.msg = dup.where === 'cat'
        ? `已经有叫「${shown}」的猫了，换一个名字吧`
        : `已经有人提交了叫「${shown}」的新猫申请、还在等审核，换个名字吧`
    return dup
}

module.exports = { checkCatName, normName }
