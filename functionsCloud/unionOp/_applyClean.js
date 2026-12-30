// 新猫申请里「昵称 / 生日 / 猫际关系 / 猫友自评 / 医疗记录」的规范化。
//
// 提交（curdOp 写 newCatApply）和建档（newCatOp 读申请）两边都用这一套规则：
// 客户端传什么都不可信，而且审核页看到的值必须和最终落库的值完全一致，
// 所以不能各写一份。
const { MEDICAL_TYPES } = require('./_medicalTypes.js')

// 关系和医疗记录各最多 3 条：再多审核时也没法逐条核对，
// 与前端 addCat 的 MAX_RELATIONS / MAX_MEDICAL 保持一致
const MAX_RELATIONS = 3
const MAX_MEDICAL = 3

const YMD = /^\d{4}-\d{2}-\d{2}$/

function text(value, max) {
    const s = typeof value === 'string' ? value.trim() : ''
    return max && s.length > max ? s.slice(0, max) : s
}

// 猫际关系：存的是「这只新猫 和 已建档的某只猫 是什么关系」。
// 形状必须和 relationTab 保存的完全一致（{cat_id, type, alias}），
// 否则详情页的关系页签读不出来（它按 cat_id 回查猫和头像）。
// type 是详情页上显示的那个关系词，不能空；alias 是称呼，选填。
function cleanRelations(input) {
    if (!Array.isArray(input)) return []
    const out = []
    const seen = new Set()
    for (const item of input) {
        if (!item || typeof item !== 'object') continue
        const catId = text(item.cat_id, 128)
        if (!catId || seen.has(catId)) continue
        const type = text(item.type, 20)
        if (!type) continue
        seen.add(catId)
        out.push({ cat_id: catId, type, alias: text(item.alias, 20) })
        if (out.length >= MAX_RELATIONS) break
    }
    return out
}

// 申请人自评。五个维度必须全在 1~5（和详情页「评分不能为 0」同口径），
// 缺一档就整份作废 —— rating 集合算的是平均值，混进 0 会把综合分直接拉低。
// 返回 null 表示「没评」，建档时就不往 rating 集合写记录。
function cleanRating(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null
    const out = {}
    for (const key of ['r1', 'r2', 'r3', 'r4', 'r5']) {
        const score = Math.round(Number(input[key]))
        if (!(score >= 1 && score <= 5)) return null
        out[key] = score
    }
    return out
}

// 医疗记录：申请阶段只有「类型 + 日期 + 备注」。
// 照片传不了 —— 医疗照片的 COS 路径是 /medical/{cat_id}/xxx，
// 新猫这时候还没有 cat_id，得等入谱后在猫猫管理里补。
// 日期沿用库里既有的纯日期字符串格式（'YYYY-MM-DD'），不要转 Date。
function cleanMedical(input) {
    if (!Array.isArray(input)) return []
    const out = []
    for (const item of input) {
        if (!item || typeof item !== 'object') continue
        const type = text(item.type, 20)
        if (!MEDICAL_TYPES.includes(type)) continue
        const recordDate = text(item.record_date, 10)
        if (!YMD.test(recordDate)) continue
        out.push({ type, record_date: recordDate, note: text(item.note, 200) })
        if (out.length >= MAX_MEDICAL) break
    }
    return out
}

// 性格与行为标签：预置词池与前端 miniprogram/utils/catTags.js 同一份中文文案，
// 但管理端/添加新猫现在支持自定义标签，所以这里不再只认白名单：
// 只做清洗（字符串、去空白、限长、去重、最多 20 个），词池仅保留给「不确定」互斥判断。
// 任何脏数据（非字符串、超长、控制字符）一律丢弃。
const CAT_PERSONALITY = ['亲人', '怕人', '胆小', '活泼', '安静', '喜欢跟人', '主动靠近', '警惕性高', '不确定']
const CAT_FEATURES = ['佩戴项圈', '疑似剪耳', '尾巴较短', '耳朵缺损', '明显伤疤', '长毛', '异瞳']
const PERSONALITY_UNSURE = '不确定'
const MAX_TAGS = 20
const MAX_TAG_LEN = 12

function cleanTagList(input) {
    if (!Array.isArray(input)) return []
    const out = []
    for (const raw of input) {
        if (typeof raw !== 'string') continue
        const v = raw.trim()
        if (!v || v.length > MAX_TAG_LEN) continue
        if (/[\r\n\t]/.test(v)) continue
        if (out.includes(v)) continue
        out.push(v)
        if (out.length >= MAX_TAGS) break
    }
    return out
}

// 性格表现：「不确定」与其它选项互斥，传了它就只留它
function cleanPersonality(input) {
    const out = cleanTagList(input)
    if (out.includes(PERSONALITY_UNSURE)) return [PERSONALITY_UNSURE]
    return out
}

function cleanFeatures(input) {
    return cleanTagList(input)
}

module.exports = {
    cleanRelations, cleanRating, cleanMedical, cleanPersonality, cleanFeatures,
    text, MAX_RELATIONS, MAX_MEDICAL,
}
