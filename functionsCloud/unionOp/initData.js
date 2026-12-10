// 首次部署时灌入业务初始数据（science 科普问答、setting 后台配置、cat 猫、photo 照片、comment 评论、news 新闻）。
//
// 只在集合为空时写入，重复调用不会产生重复记录；
// 集合里已有数据就跳过，所以这个动作即使被人误调也改不了现有内容。
// 数据由 maintenance/scripts/deploy.mjs 从 maintenance/initDatabase 生成到 seedData.js。

const SEEDS = [
    { collection: 'science', key: 'science' },
    { collection: 'setting', key: 'setting' },
    { collection: 'cat', key: 'cat' },
    { collection: 'photo', key: 'photo' },
    { collection: 'comment', key: 'comment' },
    { collection: 'news', key: 'news' },
]

// 库中明确是 date 类型的字段（dateQuery.js 注释：photo.create_date / comment.create_date / cat.create_time 等），
// 需在 insertOne 前把 ISO 字符串转成 Date 对象，否则后续按 date 范围查询会静默返回 0 条。
// 注意：birthday / shooting_date 是 picker 用的纯日期字符串，不在其列。
const DATE_FIELDS = ['create_time', 'update_time', 'mphoto', 'missing_time', 'deceased_time', 'create_date', 'mdate', 'adopt_time']

function convertDates(doc) {
    for (const key of DATE_FIELDS) {
        const v = doc[key]
        if (v && typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) {
            const d = new Date(v)
            if (!Number.isNaN(d.getTime())) doc[key] = d
        }
    }
    return doc
}

// 插入一条文档。优先保留业务自定义的 _id（猫 cat-huihui、照片 photo-xxx-001 等，
// 前端靠 _id 关联照片与猫），平台若不接受自定义 _id 再退化自动生成。
async function insertWithId(col, doc) {
    const hasId = doc._id !== undefined && doc._id !== null
    try {
        await col.insertOne(doc)
        return { keptId: hasId }
    } catch (e) {
        if (!hasId) throw e
        const clone = Object.assign({}, doc)
        delete clone._id
        await col.insertOne(clone)
        return { keptId: false }
    }
}

module.exports = async (ctx) => {
    // 灌数据只允许部署时由命令行调用：必须配置 MP_SECRET，且调用方带的 secret 要一致
    const envSecret = process.env.MP_SECRET
    if (!envSecret) {
        return { ok: false, errMsg: 'MP_SECRET not configured' }
    }
    if (ctx.args && ctx.args.secret && String(ctx.args.secret) !== String(envSecret)) {
        return { ok: false, errMsg: 'bad secret' }
    }

    let seed
    try {
        seed = require('./seedData.js')
    } catch (e) {
        return { ok: false, errMsg: '缺少 seedData.js，请用 npm run deploy 部署（脚本会生成）' }
    }

    const result = []
    for (const { collection, key } of SEEDS) {
        const docs = seed[key] || []
        if (!docs.length) {
            result.push({ collection, skipped: '种子数据为空' })
            continue
        }
        const { result: total } = await ctx.cloud.db.collection(collection).count()
        if (total > 0) {
            result.push({ collection, skipped: `已有 ${total} 条` })
            continue
        }
        const col = ctx.cloud.db.collection(collection)
        let keptIdCount = 0
        for (const doc of docs) {
            const { keptId } = await insertWithId(col, convertDates(doc))
            if (keptId) keptIdCount++
        }
        result.push({ collection, inserted: docs.length, keptCustomId: keptIdCount })
    }
    return { ok: true, result }
}
