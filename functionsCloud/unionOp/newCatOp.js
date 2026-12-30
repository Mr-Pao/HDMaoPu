// 添加新猫：普通用户提交申请（走 curdOp 写 newCatApply），管理员在这里审核。
//
// 审核通过不是简单标个状态 —— 要在同一次调用里把「一只完整的猫」建出来：
//   cat 文档（字段与种子猫同构，缺 rating / photo_count 之类会让详情页和排序读到 undefined）
//   + 把申请里的照片转成正式 photo 记录（归属保留申请人的 _openid，不能变成操作的管理员）
//   + 申请状态置 approved 并回写 cat_id
// 放服务端做是因为客户端只能分三次写（建猫、建照片、标状态），中途失败会留下半只猫。
const crypto = require('crypto')
const isManager = require('./isManager.js')
const { createInternalCtx, maskOpenid } = require('./_helper.js')
const { toPyInitials } = require('./_pinyin.js')
// 申请字段的规范化规则必须和提交端（curdOp）是同一份，否则审核页看到的
// 和最终落库的会对不上
const { cleanRelations, cleanRating, cleanMedical, cleanPersonality, cleanFeatures } = require('./_applyClean.js')
const { MEDICAL_TYPE_NAMES } = require('./_medicalTypes.js')
const { recomputeCatRating } = require('./updateCatRating.js')
// 医疗记录落库后要按记录日期重算绝育状态，复用 medicalOp 的那套逻辑
const { syncSterilization } = require('./medicalOp.js')
// 猫名查重：与提交端（curdOp）、管理端建档（updateCat）共用一套判定
const { checkCatName } = require('./_catName.js')
const { getOss } = require('./config.js')
const { isPublicImageKey } = require('./_objectPaths.js')
// V2 成就：上报新猫获采纳 / 新猫收录（审核通过后给申请人触发）
const { awardMetrics } = require('./achievementV2.js')

// 审核新猫至少 Level-2（与照片审核、猫猫管理同一档）
const REVIEW_REQ = 2
// 每次通过最多带这么几张照片，和前端 chooseMedia 的上限一致
const MAX_PHOTOS = 6

function str(value, max) {
    const s = typeof value === 'string' ? value.trim() : ''
    return max && s.length > max ? s.slice(0, max) : s
}

function strList(value) {
    if (!Array.isArray(value)) return []
    return value.filter(v => typeof v === 'string' && v.trim()).map(v => v.trim())
}

// 领养状态：只认 0/1/2（= config.cat_status_adopt 的下标），其余按「未领养」
function adoptOf(value) {
    const n = Number(value)
    return n === 1 || n === 2 ? n : 0
}

// 绝育状态：库里统一存布尔，兼容历史上可能出现的字符串 "true" 与 1
function boolOf(value) {
    return value === true || value === 1 || value === 'true'
}

// 只认 COS 地址与文件 id，挡住把任意对象塞进 photo 集合
function cleanPhotos(value) {
    if (!Array.isArray(value)) return []
    return value
        .filter(p => p && typeof p.photo_id === 'string' && p.photo_id)
        .slice(0, MAX_PHOTOS)
        .map(p => ({
            photo_id: p.photo_id,
            photo_file_id: typeof p.photo_file_id === 'string' ? p.photo_file_id : '',
        }))
}

// photo_id 来源校验：必须是本站 COS 桶内公开目录下的对象（与 curdOp 的 isOurCosImageUrl 同规则，
// 域名判定对齐 getSignedCOSURL / deleteCosFiles，目录白名单复用 _objectPaths.js）。
// 建档写进 photo 集合的地址会被 photoProcess 定时下载，外链/内网地址不能放行（SSRF）。
async function isOurCosImageUrl(ctx, value) {
    if (typeof value !== 'string' || !value || value.length > 2048) return false
    let url
    try { url = new URL(value) } catch (e) { return false }
    let endpoint, bucket, region
    try { ({ endpoint, bucket, region } = getOss()) } catch (e) { return false }
    const host = String(endpoint || '').replace(/^https?:\/\//, '').split('/')[0]
    const allowedHosts = new Set([
        `${bucket}.cos.${region}.myqcloud.com`,
        `cos.${region}.myqcloud.com`,
        host,
        `${bucket}.${host}`,
    ].filter(Boolean))
    if (url.protocol !== 'https:' || !allowedHosts.has(url.hostname)) return false
    let key
    try { key = decodeURIComponent(url.pathname.replace(/^\//, '')) } catch (e) { return false }
    if (url.hostname === `cos.${region}.myqcloud.com`) key = key.slice(bucket.length + 1)
    return isPublicImageKey(ctx, key)
}

function emptyRating() {
    const zero = { r1: 0, r2: 0, r3: 0, r4: 0, r5: 0 }
    return {
        count: 0,
        scores: Object.assign({}, zero),
        avgScore: 0,
        avgScoreDisp: '0.0',
        dimSums: Object.assign({}, zero),
        dimCounts: Object.assign({}, zero),
        dimAvg: Object.assign({}, zero),
    }
}

// 关系以管理员在审核页确认过的为准，没传就沿用申请人填的。
// 形状固定为 relationTab 保存的 {cat_id, type, alias}，不带申请里的猫名快照
// —— 猫名是给审核页看的，详情页会按 cat_id 自己回查。
function buildRelations(input, apply) {
    const fromInput = cleanRelations(input && input.relations)
    return fromInput.length ? fromInput : cleanRelations(apply.relations)
}

// 把日期值转成北京时间 YYYY-MM-DD；无效值返回空串
function ymdCst(value) {
    const t = value instanceof Date ? value.getTime() : new Date(value).getTime()
    if (!Number.isFinite(t)) return ''
    const d = new Date(t + 8 * 3600 * 1000)
    const pad = n => String(n).padStart(2, '0')
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate())
}

// 建档字段以管理员在审核页确认过的为准，没填的退回用申请人提交的值。
// 满意度、审核状态这类字段一律不接受客户端传值。
function buildCat(apply, input, photoCount) {
    const now = new Date()
    const haunts = strList(input.haunts).length ? strList(input.haunts) : strList(apply.haunts)
    // 这三项在审核页不可编辑，直接沿用申请人填的；管理员显式传了才算覆盖。
    // adopt === 1 时要把 adopt_time 落上，否则数据看板的「本月领养」按时间统计会漏。
    const adopt = adoptOf(input.adopt !== undefined ? input.adopt : apply.adopt)
    const sterilized = input.sterilized !== undefined ? boolOf(input.sterilized) : boolOf(apply.sterilized)
    const missing = input.missing !== undefined ? boolOf(input.missing) : boolOf(apply.missing)
    const to_star = input.to_star !== undefined ? boolOf(input.to_star) : boolOf(apply.to_star)
    return {
        _no: 'c' + crypto.randomUUID().replace(/-/g, '').slice(0, 16),
        no: '',
        name: str(input.name, 30) || str(apply.name, 30),
        nickname: str(input.nickname, 20) || str(apply.nickname, 20),
        campus: str(input.campus, 20) || str(apply.campus, 20),
        area: str(input.area, 20) || str(apply.area, 20),
        birthday: str(input.birthday, 10) || str(apply.birthday, 10),
        colour: str(input.colour, 20) || str(apply.colour, 20),
        gender: str(input.gender, 4) || str(apply.gender, 4) || '未知',
        characteristics: str(input.characteristics, 300) || str(apply.characteristics, 300),
        tutorial: str(input.tutorial, 300) || str(apply.tutorial, 300),
        // 性格与行为：审核页不编辑这两项，默认沿用申请人勾的标签（管理员显式传了才覆盖）
        personality: cleanPersonality(input.personality !== undefined ? input.personality : apply.personality),
        features: cleanFeatures(input.features !== undefined ? input.features : apply.features),
        // 最初发现者昵称：只有申请人同意公开（apply.show_finder）时 approve 才会填，默认空串不展示
        finder: '',
        popularity: 0,
        sterilized,
        sterilized_time: sterilized ? now : null,
        adopt,
        adopt_time: adopt === 1 ? now : '',
        missing,
        missing_time: missing ? now : null,
        to_star,
        deceased_time: to_star ? now : null,
        relations: buildRelations(input, apply),
        haunts,
        rating: emptyRating(),
        photo_count_best: photoCount > 0 ? 1 : 0,
        photo_count_total: photoCount,
        comment_count: 0,
        follow_count: 0,
        like_count: 0,
        latitude: null,
        longitude: null,
        deleted: 0,
        create_time: now,
        update_time: now,
        name_py: toPyInitials(str(input.name, 30) || str(apply.name, 30)),
    }
}

// 把申请里带的医疗记录批量落库，返回实际写入条数。
// 单条失败不影响建档（猫已经建出来了，记录是管理端随时能补的东西），
// 所以这里不抛异常、只记日志。
//
// created_by 记申请人 —— 和照片归属同一条原则：内容是谁提供的就记谁，
// 不能因为"是管理员点的通过"就把功劳算到审核人头上。
async function insertMedical(db, catId, records, apply) {
    const applicant = typeof apply._openid === 'string' ? apply._openid : ''
    let inserted = 0
    let hasSterilize = false
    for (const record of records) {
        // 时间线上直接展示 title：有备注就拿备注当前半段当标题，长出来的放 description，
        // 和医疗记录编辑弹窗「没填标题就用类型名」的兜底一致
        const note = record.note || ''
        try {
            await db.collection('medical').insertOne({
                cat_id: catId,
                type: record.type,
                title: note ? note.slice(0, 20) : (MEDICAL_TYPE_NAMES[record.type] || '记录'),
                record_date: record.record_date,
                hospital: '',
                description: note.length > 20 ? note : '',
                expire_date: '',
                next_vaccine_date: '',
                photos: [],
                owner: '',
                owner_openid: '',
                created_by: applicant,
                created_at: new Date(),
                updated_at: new Date(),
            })
            inserted += 1
            if (record.type === 'sterilize') hasSterilize = true
        } catch (error) {
            console.error('[newCatOp] medical insert fail', maskOpenid(applicant), record.type, error && error.message)
        }
    }
    // 有绝育记录就按记录日期重算 cat.sterilized / sterilized_time：
    // 记录才是唯一可信来源（申请人可能在绝育那一栏选了"待绝育"却又补了绝育记录）
    if (hasSterilize) {
        try {
            await syncSterilization(db, catId)
        } catch (error) {
            console.error('[newCatOp] sterilize sync fail', error && error.message)
        }
    }
    return inserted
}

async function approve(ctx, db, openid) {
    const applyId = ctx.args.apply_id
    if (typeof applyId !== 'string' || !applyId) return { ok: false, errMsg: 'no apply_id' }

    const { result: apply } = await db.collection('newCatApply').findOne({ _id: applyId })
    if (!apply) return { ok: false, errMsg: 'apply not found' }
    if (apply.state === 'approved') return { ok: false, errMsg: '申请已经通过过了' }
    if (apply.state === 'rejected') return { ok: false, errMsg: '申请已被驳回，不能通过' }
    if (apply.state === 'approving') return { ok: false, errMsg: '申请正在审核中，请稍后刷新' }

    // 原子抢占：只有「此刻仍是 pending」的申请才能置为 approving。
    // 支付宝云的 update 是多文档语义，这里条件带 _id + state，命中数就是是否抢到：
    // 两个管理员同时点「通过」只有一个 matchedCount=1，另一个直接返回，不会建出第二只猫；
    // rejected / approved / approving 的申请 state 对不上，同样抢不到。
    const { result: claim } = await db.collection('newCatApply').updateOne(
        { _id: applyId, state: 'pending' },
        { $set: { state: 'approving' } }
    )
    if (!claim || !claim.matchedCount) {
        const { result: latest } = await db.collection('newCatApply').findOne({ _id: applyId })
        const st = latest && latest.state
        if (st === 'approved') return { ok: false, errMsg: '申请已经通过过了' }
        if (st === 'rejected') return { ok: false, errMsg: '申请已被驳回，不能通过' }
        return { ok: false, errMsg: '申请已被其他管理员处理，请刷新后重试' }
    }

    // 抢占成功后中途放弃/异常都要把状态退回 pending，否则申请会永远卡在 approving
    const releaseToPending = async () => {
        try {
            await db.collection('newCatApply').updateOne(
                { _id: applyId, state: 'approving' },
                { $set: { state: 'pending' } }
            )
        } catch (error) {
            console.error('[newCatOp] release approving fail', applyId, error && error.message)
        }
    }

    let catId = ''
    try {
        // 照片只留本站 COS 公开目录里的对象：提交时 curdOp 已校验过一遍，这里再兜底一次，
        // 历史申请或绕过提交端写进来的脏 photo_id 不能流进 photo 集合
        const photos = []
        for (const p of cleanPhotos(apply.photos)) {
            if (await isOurCosImageUrl(ctx, p.photo_id)) photos.push(p)
            else console.warn('[newCatOp] skip photo with disallowed photo_id', applyId, maskOpenid(apply._openid))
        }

        const cat = buildCat(apply, ctx.args.cat || {}, photos.length)
        if (!cat.name) {
            await releaseToPending()
            return { ok: false, errMsg: 'need cat name' }
        }

        // 申请人同意公开「最初发现者」昵称时，建档时把申请人当前昵称写进 cat.finder；
        // 没同意（或查不到昵称）就保持空串，详情页不显示这一行
        if (apply.show_finder === true && typeof apply._openid === 'string' && apply._openid) {
            try {
                const { result: u } = await db.collection('user').findOne(
                    { openid: apply._openid },
                    { projection: { userInfo: 1 } }
                )
                const nick = u && u.userInfo && typeof u.userInfo.nickName === 'string'
                    ? u.userInfo.nickName.trim().slice(0, 20)
                    : ''
                if (nick) cat.finder = nick
            } catch (error) {
                console.error('[newCatOp] finder lookup fail', maskOpenid(apply._openid), error && error.message)
            }
        }

        // 最后一道闸：从提交到审批之间，可能管理员已经手动建了同名猫，
        // 也可能另一条同名申请先过了审。过了这里就是真落库，必须再查一次。
        // skipApplyId 排除自己——这条申请本身就是同名申请，不排除必然自撞。
        const nameDup = await checkCatName(db, cat.name, { skipApplyId: applyId })
        if (nameDup) {
            await releaseToPending()
            return { ok: false, errMsg: nameDup.msg }
        }

        catId = 'cat-' + crypto.randomUUID()
        cat._id = catId
        await db.collection('cat').insertOne(cat)

        // 照片转正式记录：_openid 必须是申请人，否则「我上传的照片」会算到审核人头上；
        // 已经过审，所以 verified 直接给 true，走一遍待审反而会让新猫看着没照片。
        // photos 已在上面完成来源校验与清洗。
        // 拍摄日期由申请带入（YYYY-MM-DD 校验）；申请里没有时退回用申请提交日期。
        // 之前直接留空会让这批照片在相册默认「按拍摄日期」分组里被丢掉，看着像没传上去。
        const sameAsShoot = /^\d{4}-\d{2}-\d{2}$/.test(String(apply.shoot_date || ''))
            ? String(apply.shoot_date).slice(0, 10)
            : ''
        const shootDate = sameAsShoot || ymdCst(apply.create_date) || ymdCst(new Date())
        let inserted = 0
        for (let i = 0; i < photos.length; ++i) {
            try {
                await db.collection('photo').insertOne({
                    cat_id: catId,
                    photo_id: photos[i].photo_id,
                    photo_file_id: photos[i].photo_file_id,
                    user_id: typeof apply.user_id === 'string' ? apply.user_id : '',
                    _openid: typeof apply._openid === 'string' ? apply._openid : '',
                    verified: true,
                    best: i === 0,
                    shooting_date: shootDate,
                    photographer: '',
                    create_date: new Date(),
                    mdate: new Date(),
                })
                inserted += 1
            } catch (error) {
                // 单张失败不影响建档，计数按实际插入的张数回写
                console.error('[newCatOp] photo insert fail', maskOpenid(apply._openid), error && error.message)
            }
        }

        if (inserted !== photos.length) {
            await db.collection('cat').updateOne({ _id: catId }, {
                $set: { photo_count_total: inserted, photo_count_best: inserted > 0 ? 1 : 0 },
            })
        }

        // 申请人自评：他本来就是在给这只猫打分，所以直接落 rating 集合（_openid 用申请人），
        // 再重算 cat.rating 汇总。这样他在详情页看到的「我的评分」就是申请时填的那一份，
        // 而不是另开一套只给审核看的影子数据。
        const applyRating = cleanRating(apply.rating)
        if (applyRating) {
            try {
                await db.collection('rating').insertOne(Object.assign({ cat_id: catId }, applyRating, {
                    _openid: typeof apply._openid === 'string' ? apply._openid : '',
                    create_date: new Date(),
                    mdate: new Date(),
                }))
                await recomputeCatRating(createInternalCtx(ctx, { openid }), catId)
            } catch (error) {
                console.error('[newCatOp] rating insert fail', maskOpenid(apply._openid), error && error.message)
            }
        }

        // 医疗记录：申请阶段只能填类型/日期/备注（医疗照片要 cat_id，建档前传不了）
        const medicalCount = await insertMedical(db, catId, cleanMedical(apply.medical), apply)

        // 收尾：approving -> approved 并回写 cat_id。条件带 state:approving，只从自己抢到的
        // 中间态流转，不会覆盖别的终态；万一没写进去只记日志，建好的猫不回滚。
        const { result: finalized } = await db.collection('newCatApply').updateOne(
            { _id: applyId, state: 'approving' },
            { $set: { state: 'approved', cat_id: catId, review_date: new Date(), review_openid: openid } }
        )
        if (!finalized || !finalized.matchedCount) {
            console.error('[newCatOp] finalize apply state missed', applyId, catId)
        }

        // V2 成就「猫谱档案员 / 新猫发现者」：申请通过后给申请人触发（失败只记日志，不影响建档结果）
        try {
            const applicant = typeof apply._openid === 'string' ? apply._openid : ''
            if (applicant) await awardMetrics(db, applicant, ['adoptions_of_edits', 'new_resident'])
        } catch (error) {
            console.error('[newCatOp] achievement fail', maskOpenid(apply._openid), error && error.message)
        }

        return { ok: true, cat_id: catId, photo_count: inserted, medical_count: medicalCount, rated: !!applyRating }
    } catch (error) {
        // 中途异常：把本次已建出的半成品按刚生成的随机 catId 清掉（失败只记日志），
        // 避免 state 退回 pending 后重试又建出第二只猫 / 重复照片
        if (catId) {
            try { await db.collection('photo').deleteMany({ cat_id: catId }) } catch (e) { /* 清理失败不影响回滚 */ }
            try { await db.collection('rating').deleteMany({ cat_id: catId }) } catch (e) { /* 同上 */ }
            try { await db.collection('medical').deleteMany({ cat_id: catId }) } catch (e) { /* 同上 */ }
            try { await db.collection('cat').deleteOne({ _id: catId }) } catch (e) { /* 同上 */ }
        }
        await releaseToPending()
        throw error
    }
}

async function reject(ctx, db, openid) {
    const applyId = ctx.args.apply_id
    if (typeof applyId !== 'string' || !applyId) return { ok: false, errMsg: 'no apply_id' }
    const { result: apply } = await db.collection('newCatApply').findOne({ _id: applyId })
    if (!apply) return { ok: false, errMsg: 'apply not found' }
    if (apply.state === 'approved') return { ok: false, errMsg: '申请已经通过，不能改判' }

    // 条件原子改判：只允许从 pending 改成 rejected。正在审核（approving）或已通过（approved）
    // 的申请抢不到，避免把「通过到一半 / 已通过」的申请改成驳回；已驳回的按幂等成功返回。
    const { result: changed } = await db.collection('newCatApply').updateOne(
        { _id: applyId, state: 'pending' },
        {
            $set: {
                state: 'rejected',
                reject_reason: str(ctx.args.reason, 200),
                review_date: new Date(),
                review_openid: openid,
            },
        }
    )
    if (!changed || !changed.matchedCount) {
        const { result: latest } = await db.collection('newCatApply').findOne({ _id: applyId })
        const st = latest && latest.state
        if (st === 'approved') return { ok: false, errMsg: '申请已经通过，不能改判' }
        if (st === 'approving') return { ok: false, errMsg: '申请正在审核中，请稍后刷新' }
        if (st === 'rejected') return { ok: true }
        return { ok: false, errMsg: '申请状态已变化，请刷新后重试' }
    }
    return { ok: true }
}

module.exports = async (ctx) => {
    const openid = ctx.args && ctx.args.openid
    if (!openid) return { ok: false, errMsg: 'not logged in' }

    const isManagerReq = await isManager(createInternalCtx(ctx, { openid, req: REVIEW_REQ }))
    if (!isManagerReq) return { ok: false, errMsg: 'not a manager' }

    const op = ctx.args.op
    if (op === 'approve') return approve(ctx, ctx.cloud.db, openid)
    if (op === 'reject') return reject(ctx, ctx.cloud.db, openid)
    return { ok: false, errMsg: `unk op ${op}` }
}
