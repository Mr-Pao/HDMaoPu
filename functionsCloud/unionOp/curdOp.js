const { createHash } = require('crypto')
const { lt } = require('./dateQuery.js')
const { updateUser } = require('./userOp.js')
const serials = require('./achievementSerial.js')
const { awardMetric } = require('./achievement.js')
const { awardMetrics } = require('./achievementV2.js')
const { createInternalCtx, reviveDates } = require('./_helper.js')
const isManagerHandler = require('./isManager.js')
const { recomputeCatRating } = require('./updateCatRating.js')
const deleteFilesHandler = require('./deleteFiles.js')
const deleteCosFilesHandler = require('./deleteCosFiles.js')
// 新猫申请的字段规范化：建档（newCatOp）读的也是这套函数，保证审核页看到的就是最终落库的
const { cleanRelations, cleanRating, cleanMedical, cleanPersonality, cleanFeatures } = require('./_applyClean.js')
// 猫名查重：和建档端（updateCat / newCatOp.approve）共用一套判定
const { checkCatName } = require('./_catName.js')
const { getOss } = require('./config.js')
const { isPublicImageKey } = require('./_objectPaths.js')

// 写操作的 item_id 必须是非空字符串，且不能以 $ 开头。
// _adapter.js 的 update/remove 是多文档语义，字符串 id + 存在性回查是防批量改写的关键。
function validItemId(id) {
    return typeof id === 'string' && id.length > 0 && id[0] !== '$'
}

// photo_id 入库前的来源校验：必须是本站 COS 桶内公开目录下的图片。
// 域名判定与 getSignedCOSURL / deleteCosFiles 保持一致，目录白名单复用 _objectPaths.js
// （含 setting.filter.campuses 里的校区根目录 /{campus}/{uuid}.{ext}）。
// photo_id 会被 photoProcess 定时任务下载、也会被前端直接加载，放进外链/内网地址
// 等于让云函数替攻击者发请求（SSRF），所以只收自家桶里的对象。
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

// setting 里绝不允许经通用 curdOp 写入的配置项：hubConfig 含私钥，
// 键名带 privateKey / password / url 的字段也只能由专用云函数维护。
function sanitizeSettingData(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return {}
    const out = {}
    for (const key of Object.keys(input)) {
        const lower = key.toLowerCase()
        if (lower === 'hubconfig' || lower.includes('privatekey') || lower.includes('password') || lower.includes('url')) continue
        // apiKey / secret 类字段一律不进 setting（识猫 apiKey 例外：它由后台写入后被服务端读取，
        // 但前端读取时会被 dbOp 剥离，见 stripSetting）
        if (lower.includes('secret')) continue
        out[key] = input[key]
    }
    return out
}

// photo 的审核/统计字段只有 manager>=2 才能改（普通用户最多 manager=1）
const PHOTO_MANAGER_FIELDS = ['verified', 'best', 'popularity', 'mdate', 'create_date']
function hasPhotoManagerField(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return false
    return Object.keys(data).some(k => PHOTO_MANAGER_FIELDS.includes(k) || k.startsWith('photo_count'))
}

// sticker 先审后发：普通用户上传时由服务端强制 verified=false，
// 审核态（verified / check_time / manager_openid）只允许 manager>=1（与 checkPhotos 的审核等级一致）改。
const STICKER_MANAGER_FIELDS = ['verified', 'check_time', 'manager_openid']
function hasStickerManagerField(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return false
    return Object.keys(data).some(k => STICKER_MANAGER_FIELDS.includes(k))
}

// 表情包地址必须位于本猫专属 COS 目录 /sticker/{catId}/ 下且为静态图，
// 防止借审核删除他人文件、或用外链冒充上传结果。
function isStickerUrlForCat(url, catId) {
    if (typeof url !== 'string' || typeof catId !== 'string' || !catId) return false
    try {
        const parsed = new URL(url)
        if (parsed.protocol !== 'https:') return false
        const path = decodeURIComponent(parsed.pathname)
        const prefix = `/sticker/${catId}/`
        if (!path.startsWith(prefix)) return false
        const name = path.slice(prefix.length)
        return !!name && !name.includes('/') && !name.includes('..')
            && /\.(jpg|jpeg|png|webp)$/i.test(name)
    } catch (error) {
        return false
    }
}

// 给申请里的猫际关系补一条「猫名快照」给审核页看。
// 名字只信库里的：申请里的文字直接影响审核判断，不能让申请人自己写一只猫叫什么。
// 查不到的关系（猫已删 / id 是编的）直接丢掉，免得审核页出现「和 ??? 是朋友」。
async function attachRelationNames(db, relations) {
    try {
        const ids = relations.map(r => r.cat_id)
        // 最多 3 条关系，不值得为它做投影，整文档取回来更稳（不依赖各平台 projection 对 _id 的默认行为）
        const { result: cats } = await db.collection('cat').find({ _id: { $in: ids } })
        const nameOf = new Map()
        for (const cat of cats || []) nameOf.set(cat._id, cat.name || '')
        return relations
            .filter(r => nameOf.get(r.cat_id))
            .map(r => ({ cat_id: r.cat_id, name: nameOf.get(r.cat_id), type: r.type, alias: r.alias }))
    } catch (error) {
        console.error('[newCatApply] relation name lookup fail', error && error.message)
        return []
    }
}

// 操作对应collection需要的等级
const permissionNeed = {
    "add": {
        "achievement": 99,
        "badge_def": 2,
        "cat": 2,
        "comment": 0,
        "feedback": 0,
        "inter": 0,
        "news": 3,
        "newCatApply": 0,
        "photo": 0,
        "photo_rank": 3,
        "badge_code": 99,
        "rating": 0,
        "reward": 3,
        "science": 3,
        "setting": 3,
        "sticker": 0,
        "user": 99,
        "vaccine": 2,
    },
    "update": {
        "achievement": 99,
        "badge_def": 2,
        "cat": 2,
        "comment": 1,
        "feedback": 1,
        "inter": 1,
        "news": 1,
        "newCatApply": 2,
        "photo": 1,
        "photo_rank": 1,
        "badge_code": 3,
        "rating": 1,
        "reward": 1,
        "science": 1,
        "setting": 99,
        "sticker": 1,
        "user": 1,
        "vaccine": 2,
    },
    "remove": {
        "achievement": 99,
        "badge_def": 2,
        "cat": 99,
        "comment": 1,
        "feedback": 1,
        "inter": 1,
        "news": 1,
        "newCatApply": 2,
        "photo": 1,
        "photo_rank": 1,
        "badge_code": 99,
        "rating": 99,
        "reward": 99,
        "science": 99,
        "setting": 99,
        "sticker": 1,
        "user": 99,
        "vaccine": 2,
    },
    "set": {
        "achievement": 99,
        "badge_def": 2,
        "cat": 2,
        "comment": 1,
        "feedback": 1,
        "inter": 1,
        "news": 1,
        "photo": 1,
        "photo_rank": 1,
        "badge_code": 99,
        "rating": 99,
        "reward": 1,
        "science": 1,
        "setting": 99,
        "user": 99,
        "vaccine": 2,
    },
    "inc": {
        "achievement": 99,
        "badge_def": 2,
        "cat": 0,
        "comment": 1,
        "feedback": 1,
        "inter": 1,
        "news": 1,
        "photo": 0,
        "photo_rank": 1,
        "badge_code": 99,
        "rating": 99,
        "reward": 1,
        "science": 1,
        "setting": 99,
        "user": 99,
        "vaccine": 99,
    },
    "read": {
        "badge_code": 3,
        "vaccine": 0,
    }
}

// 允许创建者操作（user.openid == doc._openid）
const permissionAuthor = {
    "add": {},
    "update": {
        "feedback": true,
        "rating": true,
        "user": true,
    },
    "remove": {
        "comment": true,
        "sticker": true
    },
    "set": {},
    "inc": {},
    "read": {},
}

module.exports = async (ctx) => {
    const openid = ctx.args?.openid
    if (!openid) {
        return { errMsg: 'not logged in', ok: false };
    }
    const collection = ctx.args?.collection
    if (!collection) {
        return { errMsg: 'no collection name', ok: false };
    }
    const operation = ctx.args?.operation;  // DB 操作 ["add", "update", "remove", "set", "inc", "read"]
    if (!permissionNeed[operation]) {
        return { errMsg: 'unk req.', ok: false };
    }
    const permissionLevel = permissionNeed[operation][collection];  // 操作要求的最低权限
    if (permissionLevel === undefined) {
        return { errMsg: 'unk req.', ok: false };
    }
    const item_id = ctx.args?.item_id;
    var data = reviveDates(ctx.args?.data);
    let existing = null;

    // 写操作：item_id 必须是具体文档 id，且文档必须存在。
    // 没有这两道校验，对象/数组形式的 item_id 会被 _adapter 当成查询条件，
    // 配合多文档 update/remove 语义就能批量改写整张表。
    if (operation === 'update' || operation === 'remove' || operation === 'set' || operation === 'inc') {
        if (!validItemId(item_id)) {
            return { errMsg: 'invalid item_id', ok: false };
        }
        const { result: found } = await ctx.cloud.db.collection(collection).findOne({ _id: item_id });
        existing = found;
        if (!existing) {
            return { errMsg: 'item not found', ok: false };
        }
    }

    // setting 写入字段白名单：挡住 hubConfig 与含私钥/密码/url 的配置键
    if (collection === 'setting' && ['add', 'update', 'set', 'inc'].includes(operation)) {
        data = sanitizeSettingData(data);
        // 识猫 apiKey 前端读不到（dbOp 会剥离），管理后台保存时它必然是空串。
        // 若原样写回会把已配置的 key 抹掉 —— 空值时不覆盖库里的旧值。
        if (data && data.recognize && typeof data.recognize === 'object'
            && !data.recognize.apiKey && existing && existing.recognize && existing.recognize.apiKey) {
            data.recognize = Object.assign({}, data.recognize, { apiKey: existing.recognize.apiKey });
        }
    }

    // photo 的审核/统计字段只有 manager>=2 能改
    if (collection === 'photo' && operation === 'update' && hasPhotoManagerField(data)) {
        const isManager = await isManagerHandler(createInternalCtx(ctx, { openid, req: 2 }));
        if (!isManager) {
            return { errMsg: 'not a manager', ok: false };
        }
    }

    // sticker 只允许改审核字段，且审核态必须 manager>=1（普通用户不能把 verified 改成 true）
    if (collection === 'sticker' && operation === 'update') {
        data = pick(data || {}, STICKER_MANAGER_FIELDS);
        if (hasStickerManagerField(data)
            && !(await isManagerHandler(createInternalCtx(ctx, { openid, req: 1 })))) {
            return { errMsg: 'not a manager', ok: false };
        }
    }

    if (collection === 'user' && operation === 'update') {
        return updateUser(ctx, data || {}, item_id);
    }

    // 作者只能改内容字段；归属、时间和审核状态由服务端维护。
    if ((collection === 'feedback' || collection === 'rating') && ['add', 'update'].includes(operation)) {
        const allowed = collection === 'feedback'
            ? ['feedbackInfo', 'contactInfo', 'cat_id', 'cat_name', 'dealed', 'repliable']
            : ['cat_id', 'r1', 'r2', 'r3', 'r4', 'r5']
        data = pick(data || {}, allowed)
        if (collection === 'rating') {
            if (typeof data.cat_id !== 'string' || !data.cat_id) return { ok: false, errMsg: 'cat_id required' }
            const { result: target } = await ctx.cloud.db.collection('cat').findOne({ _id: data.cat_id })
            if (!target || target.deleted) return { ok: false, errMsg: 'cat not found' }
            // 各维度分数：可以只评部分维度，但凡是传了的都必须是 1..5 的整数。
            // 先归一为数字再校验，挡住 NaN / 小数 / 越界 / 布尔 / 空串直接进评分聚合；
            // 校验通过后统一写数字，避免 '5' 之类的字符串混进库里。
            for (const key of ['r1', 'r2', 'r3', 'r4', 'r5']) {
                if (data[key] === undefined) continue
                const raw = data[key]
                if (raw === null || raw === '' || typeof raw === 'boolean') {
                    return { ok: false, errMsg: 'rating 分数必须是 1-5 的整数' }
                }
                const score = Number(raw)
                if (!Number.isInteger(score) || score < 1 || score > 5) {
                    return { ok: false, errMsg: 'rating 分数必须是 1-5 的整数' }
                }
                data[key] = score
            }
            if (operation === 'add') {
                // 同一用户对同一只猫只能有一份评分：重复 add 会刷高 count 并拉偏平均分，
                // 修改已有评分应走 update（带 item_id）。注意此时 data._openid 还没写入，用 openid 查。
                const { result: dupRating } = await ctx.cloud.db.collection('rating').findOne({ _openid: openid, cat_id: data.cat_id })
                if (dupRating) return { ok: false, errMsg: '您已评过分' }
            }
        }
    }

    // 检查权限
    if (permissionLevel) {
        const allowAuthor = permissionAuthor[operation][collection];
        const permission = await check_permission(collection, item_id, openid, permissionLevel, allowAuthor);
        if (!permission) {
            return { errMsg: 'not a manager', ok: false };
        }
    }

    if (operation == "add") {  // 添加记录
        if (collection === 'inter') return addLike(ctx, data);
        if (collection === 'photo') {
            data = pick(data, ['cat_id', 'photo_id', 'photo_file_id', 'user_id', 'shooting_date', 'photographer', 'latitude', 'longitude']);
            // photo_id 只能是本站 COS 公开目录里的地址（防外链/内网地址被 photoProcess 下载造成 SSRF）
            if (!(await isOurCosImageUrl(ctx, data.photo_id))) {
                return { ok: false, errMsg: 'invalid photo_id' };
            }
            data.verified = false;
            data.best = false;
        }
        if (collection === 'comment') {
            data = pick(data, ['cat_id', 'photo_id', 'content', 'paper_color']);
            data.user_openid = openid;
            data.needVerify = true;
        }
        if (collection === 'sticker') {
            data = pick(data, ['cat_id', 'url']);
            data.verified = false;
            if (!isStickerUrlForCat(data.url, data.cat_id)) {
                return { ok: false, errMsg: 'invalid sticker url' };
            }
            // 新集合在老库还不存在：写入前自动建一次（已存在会报错，吞掉）
            try { await ctx.cloud.db.createCollection('sticker'); } catch (e) { /* 已存在 */ }
            const { result: dupSticker } = await ctx.cloud.db.collection('sticker').findOne({ url: data.url });
            if (dupSticker) return { ok: false, errMsg: 'sticker already exists' };
            // 确定性 _id（与点赞 addLike 同款）：先查后插之间若被并发穿透，
            // 第二次 insert 会撞 _id 被平台拒绝，下面捕获后回查按「已存在」返回
            data._id = 'sticker_' + createHash('sha256').update(`${openid}|sticker|${data.url}`).digest('hex').slice(0, 40);
        }
        // 新猫申请：用户只能填内容字段，审核状态一律由服务端起始化为 pending，
        // 通过/驳回只走 newCatOp（那边会同时建 cat 和 photo）
        if (collection === 'newCatApply') {
            data = pick(data, ['name', 'campus', 'area', 'colour', 'gender', 'characteristics',
                'tutorial', 'adopt', 'sterilized', 'haunts', 'nickname', 'birthday',
                'relations', 'rating', 'medical', 'photos', 'shoot_date', 'user_id',
                'personality', 'features', 'note', 'contact', 'helper', 'show_finder']);
            data.name = typeof data.name === 'string' ? data.name.trim().slice(0, 30) : '';
            if (!data.name) return { ok: false, errMsg: 'need cat name' };
            // 查重放在字段清洗之前：名字都不合法就没必要浪费一次全表扫。
            // 正式猫里已经有同名、或者还有同名申请在排队，都直接打回。
            const nameDup = await checkCatName(ctx.cloud.db, data.name);
            if (nameDup) return { ok: false, errMsg: nameDup.msg };
            data.characteristics = typeof data.characteristics === 'string' ? data.characteristics.trim().slice(0, 300) : '';
            // 撸猫指南：详情页里独立成一栏，和 characteristics 不是同一个字段
            data.tutorial = typeof data.tutorial === 'string' ? data.tutorial.trim().slice(0, 300) : '';
            // 领养状态只认 0/1/2（= config.cat_status_adopt 的下标），其余一律按「未领养」
            const applyAdopt = Number(data.adopt);
            data.adopt = applyAdopt === 1 || applyAdopt === 2 ? applyAdopt : 0;
            // 绝育状态只有两档，只认布尔 true
            data.sterilized = data.sterilized === true;
            // 昵称、生日选填。生日是 date picker 给的纯日期字符串，
            // 和 cat.birthday 同格式（initData 里刻意不把它当 ISO 时间戳复活）
            data.nickname = typeof data.nickname === 'string' ? data.nickname.trim().slice(0, 20) : '';
            data.birthday = typeof data.birthday === 'string' ? data.birthday.trim().slice(0, 10) : '';
            // 拍摄日期：date picker 给的 YYYY-MM-DD，格式不对一律清空
            data.shoot_date = /^\d{4}-\d{2}-\d{2}$/.test(String(data.shoot_date || '')) ? String(data.shoot_date).slice(0, 10) : '';
            // 猫际关系 / 猫友自评 / 医疗记录也都是选填，规则见 _applyClean.js
            data.relations = cleanRelations(data.relations);
            data.rating = cleanRating(data.rating);
            data.medical = cleanMedical(data.medical);
            // 性格与行为（选填多选）：只认白名单文案，「不确定」与其它性格互斥
            data.personality = cleanPersonality(data.personality);
            data.features = cleanFeatures(data.features);
            // 补充信息：说明/联系方式只留在申请里给管理员看，不落公开的 cat 文档
            data.note = typeof data.note === 'string' ? data.note.trim().slice(0, 300) : '';
            data.contact = typeof data.contact === 'string' ? data.contact.trim().slice(0, 60) : '';
            data.helper = data.helper === true;
            data.show_finder = data.show_finder === true;
            if (data.relations.length) data.relations = await attachRelationNames(ctx.cloud.db, data.relations);
            data.haunts = Array.isArray(data.haunts)
                ? data.haunts.filter(v => typeof v === 'string' && v.trim()).slice(0, 3).map(v => v.trim().slice(0, 40))
                : [];
            // photos 只留本站 COS 公开目录的地址和文件 id，别让客户端把任意对象写进库；
            // photoProcess 会下载 photo_id，外链/内网地址还可能被用来打内网（SSRF）。
            // 最多检查 24 条候选（前端上限 6 张，留点余量），避免超长数组逐条异步校验
            const rawApplyPhotos = (Array.isArray(data.photos) ? data.photos : [])
                .filter(p => p && typeof p.photo_id === 'string' && p.photo_id)
                .slice(0, 24);
            const validApplyPhotos = [];
            for (const p of rawApplyPhotos) {
                if (!(await isOurCosImageUrl(ctx, p.photo_id))) continue;
                if (validApplyPhotos.length >= 6) break;
                validApplyPhotos.push({ photo_id: p.photo_id, photo_file_id: typeof p.photo_file_id === 'string' ? p.photo_file_id : '' });
            }
            data.photos = validApplyPhotos;
            if (!data.photos.length) return { ok: false, errMsg: rawApplyPhotos.length ? 'invalid photo url' : 'need at least one photo' };
            data.state = 'pending';
            data.reject_reason = '';
            data.cat_id = '';
            // 新集合在老库里还不存在：先建一次（已存在会报错，吞掉），
            // 否则第一次提交时连下面的 count 都会失败
            try { await ctx.cloud.db.createCollection('newCatApply'); } catch (e) { /* 已存在 */ }
            // 防刷：待审申请超过 5 条就不让提交了，避免一条链路刷满审核队列
            let pendingCount = 0;
            try {
                const res = await ctx.cloud.db.collection('newCatApply').count({ _openid: openid, state: 'pending' });
                pendingCount = (res && res.result) || 0;
            } catch (e) {
                pendingCount = 0;
            }
            if (pendingCount >= 5) return { ok: false, errMsg: '待审核的申请太多了，等管理员处理完再提交吧' };
        }
        // 前端可能需要跟据 _openid 字段进行数据库搜索，故手动保存
        if (openid) {
            data._openid = openid;
        }
        data.create_date = new Date();
        data.mdate = data.mdate || new Date();
        // 旧版解锁入口同步分配编号，保留 insertedId 返回格式。
        if (collection === 'achievement') {
            return await serials.allocate(ctx.cloud.db, data.key, serialNo =>
                ctx.cloud.db.collection('achievement').insertOne({ ...data, serialNo })
            );
        }
        let inserted;
        try {
            inserted = await ctx.cloud.db.collection(collection).insertOne(data);
        } catch (error) {
            // 表情包并发提交同一条：确定性 _id 冲突时回查确认，按「已存在」返回而不是抛 500
            if (collection === 'sticker' && data._id) {
                const { result: dup } = await ctx.cloud.db.collection('sticker').findOne({ _id: data._id });
                if (dup) return { ok: false, errMsg: 'sticker already exists' };
            }
            throw error;
        }
        if (collection === 'rating') await recomputeCatRating(ctx, data.cat_id);
        // V2 成就：给猫猫档案打分（rating_judge）
        if (collection === 'rating') await awardMetrics(ctx.cloud.db, openid, ['rating_judge']);
        // V2 成就：提交新猫上报（tasks / interaction_days）；审核通过后的采纳另在 newCatOp.approve 触发
        if (collection === 'newCatApply') await awardMetrics(ctx.cloud.db, openid, ['tasks', 'interaction_days']);
        return inserted;
    }
    else if (operation == "update") {  // 更新记录
        let approvedComment = null;
        if (collection === 'comment') {
            // existing 就是 item_id 对应的文档（见上面写操作前的统一校验），不必再查一次
            const current = existing;
            if (wasApproved(current) || data.review_action === 'pass'
                || (data.needVerify === false && data.deleted !== true && data.review_action !== 'delete')) {
                data.approvedOnce = true;
                // 首次通过审核：作者的便利贴类成就随之检查
                if (current && !wasApproved(current)) approvedComment = current;
            } else delete data.approvedOnce;
        }
        // photo.mdate 是上传时间：每只猫的最新照片和月度照片榜都按它算，
        // 管理员修正位置等改动不能让老照片变成「新照片」
        if (collection === 'photo') delete data.mdate;
        else data.mdate = new Date();
        const updated = await ctx.cloud.db.collection(collection).updateOne({ _id: item_id }, { $set: data });
        // 审核通过 / 驳回 / 软删除 / 补图都会让便利贴进出展示列表，猫上的便利贴数要跟着动
        if (collection === 'comment') await syncCatCommentCount(ctx, existing, data);
        if (collection === 'rating') {
            const ratingCatId = data.cat_id || existing.cat_id
            await recomputeCatRating(ctx, ratingCatId)
            if (existing.cat_id && existing.cat_id !== ratingCatId) await recomputeCatRating(ctx, existing.cat_id)
        }
        if (approvedComment) await awardMetric(ctx.cloud.db, approvedComment._openid || approvedComment.user_openid, 'comment');
        return updated;
    }
    else if (operation == "remove") {  // 移除记录
        if (collection === 'comment') {
            const current = existing;
            const removed = await ctx.cloud.db.collection('comment').updateOne(
                { _id: item_id }, { $set: { deleted: true, ...(wasApproved(current) ? { approvedOnce: true } : {}), mdate: new Date() } }
            );
            await syncCatCommentCount(ctx, current, { deleted: true });
            return removed;
        }
        if (collection == "news") {  // 删除公告关联的图片和封面
            await delete_photo_for_news(item_id);
        }
        if (collection === 'sticker') {  // 删除表情包时一并清理本猫 /sticker/{catId}/ 下的 COS 文件
            try {
                const { result: sticker } = await ctx.cloud.db.collection('sticker').findOne({ _id: item_id });
                if (sticker && isStickerUrlForCat(sticker.url, sticker.cat_id)) {
                    const cleanup = await deleteCosFilesHandler(createInternalCtx(ctx, { photoUrls: [sticker.url] }));
                    const failed = ((cleanup && cleanup.results) || []).find(r => !r.success);
                    if (failed) console.warn('[curdOp] sticker COS cleanup failed:', failed.error);
                }
            } catch (err) {
                console.warn('[curdOp] sticker COS cleanup error:', err && err.message);
            }
        }
        const removed = await ctx.cloud.db.collection(collection).deleteOne({ _id: item_id });
        // 删除评分后重算猫的评分汇总，否则 cat.rating 里会残留已删评分
        if (collection === 'rating' && existing && existing.cat_id) {
            try {
                await recomputeCatRating(ctx, existing.cat_id);
            } catch (error) {
                console.error('[curdOp] rating recompute fail', existing.cat_id, error && error.message);
            }
        }
        return removed;
    }
    else if (operation == "set") {  // 创建记录
        return await ctx.cloud.db.collection(collection).findOneAndUpdate({ _id: item_id }, { $set: data })
    }
    else if (operation == "inc") {  // +1 操作：无论哪个集合，只允许自增 popularity
        const type = ctx.args.type;
        if (type == "pop") {
            return await incPopularity(ctx, collection, item_id, openid);
        }
        else if (type == "like") {
            return { ok: false, errMsg: 'like count is maintained by add inter' };
        }
        else {
            return { errMsg: `unk type ${type}`, ok: false };
        }
    }
    else if (operation == "read") {
        const { skip, limit, projection } = ctx.args;
        const { result } = await ctx.cloud.db.collection(collection).find({}, { skip, sort: { genTime: -1 }, limit, projection })
        return result;
    }
    else {
        return { errMsg: `unk operation ${operation}`, ok: false };
    }

    // 权限检查
    async function check_permission(collection, item_id, openid, level, allowAuthor) {
        // 是否满足管理员等级
        if (await isManagerHandler(createInternalCtx(ctx, { openid: openid, req: level }))) {
            return true
        }

        // 是否允许创建者修改
        var res = false;
        if (allowAuthor) {
            const { result: item } = await ctx.cloud.db.collection(collection).findOne({ _id: item_id });
            // user 集合用 openid 字段，其他集合用 _openid 字段
            const ownerField = collection === 'user' ? item?.openid : item?._openid;
            return ownerField === openid;
        }
        return res;
    }

    // 删除图片
    async function delete_photo_for_news(item_id) {
        let { result: item } = await ctx.cloud.db.collection('news').findOne({ _id: item_id });
        if (!item) return;
        if (item.coverPathId) {
            var photoIDs = [item.coverPathId];
            // concat 返回新数组，必须重新赋值，否则关联图片根本没进删除列表；
            // 老公告可能没有 photosPathId 字段，判空后再取 length
            if (Array.isArray(item.photosPathId) && item.photosPathId.length > 0) {
                photoIDs = photoIDs.concat(item.photosPathId);
            }
            await deleteFilesHandler(createInternalCtx(ctx, { photoIDs: photoIDs }));
        } else {
            var photoUrls = [item.coverPath].filter(Boolean);
            if (Array.isArray(item.photosPath) && item.photosPath.length > 0) {
                photoUrls = photoUrls.concat(item.photosPath);
            }
            await deleteCosFilesHandler(createInternalCtx(ctx, { photoUrls: photoUrls }));
        }
    }
}

function pick(input, fields) {
    return Object.fromEntries(fields.filter(key => Object.hasOwn(input, key)).map(key => [key, input[key]]));
}

async function addLike(ctx, input) {
    const db = ctx.cloud.db, openid = ctx.args.openid;
    if (input.type !== 10000 || typeof input.item_id !== 'string' || !input.item_id) {
        return { ok: false, errMsg: 'invalid like' };
    }
    // 旧客户端未传 item_type，按现有三种内容查找目标。
    const types = input.item_type ? [input.item_type] : ['photo', 'comment', 'cat'];
    let targetType, targetItem;
    for (const type of types) {
        if (!['photo', 'comment', 'cat'].includes(type)) continue;
        const { result: item } = await db.collection(type).findOne({ _id: input.item_id });
        if (item && !item.deleted && (type !== 'photo' || item.verified === true)
            && (type !== 'comment' || !item.needVerify)) {
            targetType = type;
            targetItem = item;
            break;
        }
    }
    if (!targetType) return { ok: false, errMsg: 'like target unavailable' };
    const records = db.collection('inter');
    const query = { type: 10000, item_id: input.item_id, $or: [{ _openid: openid }, { uid: openid }] };
    if ((await records.findOne(query)).result) return { ok: true, alreadyLiked: true };
    const _id = 'like_' + createHash('sha256').update(`${openid}\0${input.item_id}`).digest('hex').slice(0, 40);
    let inserted;
    try {
        inserted = await records.insertOne({ _id, _openid: openid, uid: openid, type: 10000,
            item_id: input.item_id, item_type: targetType, count: 1, create_date: new Date(), mdate: new Date() });
    } catch (error) {
        if ((await records.findOne({ _id })).result) return { ok: true, alreadyLiked: true };
        throw error;
    }
    await db.collection(targetType).updateOne({ _id: input.item_id }, { $inc: { like_count: 1 } });
    // 照片的赞同时记到宿主猫上：卡片与详情页展示的「点赞」是「这只猫收到的赞」，
    // 只增减照片自己的 like_count 的话猫上永远是 0。
    // 这里只保证实时性，漂移（照片被删/换归属）由 timeTrigger.countPhoto 的
    // $sum(photo.like_count) 覆盖式重算兜底纠偏。
    if (targetType === 'photo' && targetItem && targetItem.cat_id) {
        try {
            await db.collection('cat').updateOne({ _id: targetItem.cat_id }, { $inc: { like_count: 1 } });
        } catch (error) {
            // 猫上少记一个赞不该让整次点赞失败，定时任务下一轮会纠正
            console.error('[addLike] cat like_count sync fail', targetItem.cat_id, error && error.message);
        }
    }
    await awardMetric(db, openid, 'like');
    // V2 成就「人气猫友」：本人内容收到的他人点赞，给内容主人触发（自己给自己点不算）
    try {
        const owner = targetItem && (targetItem._openid || targetItem.user_openid);
        if (owner && owner !== openid) await awardMetrics(db, owner, ['likes']);
    } catch (error) {
        console.error('[addLike] likes achievement fail', error && error.message);
    }
    return { ...inserted, ok: true };
}

// 同一 openid 对同一只猫 / 同一张照片，2 小时内只能加热度一次。
// 限频记录放 popLog，_id 由 openid + collection + item_id 哈希得出。
// 并发安全：既有记录用条件 update 原子抢占窗口（见下），首建记录用 insertOne
// 保留自定义 _id、重复 _id 抛错时回查判限频（与 addLike 同款模式），避免双加。
const POP_WINDOW_MS = 2 * 60 * 60 * 1000;

async function incPopularity(ctx, collection, item_id, openid) {
    if (collection !== 'cat' && collection !== 'photo') {
        return { ok: false, errMsg: 'pop not allowed' };
    }
    const actor = ctx.openid;
    if (!actor) {
        return { ok: false, errMsg: 'not logged in' };
    }
    const key = createHash('sha256').update(actor + '\0' + collection + '\0' + item_id).digest('hex');
    const _id = 'pop_' + key.slice(0, 40);
    const now = new Date();
    const windowStart = new Date(now.getTime() - POP_WINDOW_MS);
    const popLog = ctx.cloud.db.collection('popLog');
    // 猫的热度还要同步推进排序用的复合分（hot_score = popularity + photo_count_total × 默认权重）。
    // 增量与 popularity 相同，避免每加一次热度都去重算整只猫；权重被管理端改小/改大时
    // 前端会退回本地算序，不会读到错误的顺序。
    const bump = () => ctx.cloud.db.collection(collection).updateOne(
        { _id: item_id },
        { $inc: collection === 'cat' ? { popularity: 1, hot_score: 1 } : { popularity: 1 } }
    );

    // 原子抢占窗口：条件更新只在「记录已存在且 last_at 在窗口外」时命中。
    // 条件带 last_at: lt(...) 操作符对象，_adapter.updateOne 只接受等值条件（防操作符注入），
    // 这里改走 updateMany（底层同为多文档 update）；_id 已把范围钉死在单条记录上，
    // 并发下只有一个请求能 matchedCount=1，另一个会落到下面的 findOne 分支被判限频，避免双加热度。
    const { result: claim } = await popLog.updateMany(
        { _id, last_at: lt(windowStart) },
        { $set: { openid: actor, collection, item_id, last_at: now }, $inc: { count: 1 } }
    );
    if (claim && claim.matchedCount) {
        await bump();
        return { ok: true };
    }

    const { result: existing } = await popLog.findOne({ _id });
    if (existing) {
        const lastAt = existing.last_at ? new Date(existing.last_at) : null;
        if (!lastAt || now.getTime() - lastAt.getTime() >= POP_WINDOW_MS) {
            // last_at 缺失（历史脏数据）：补写时间并放行一次
            await popLog.updateOne({ _id }, { $set: { openid: actor, collection, item_id, last_at: now }, $inc: { count: 1 } });
            await bump();
            return { ok: true };
        }
        return { ok: true, limited: true };
    }

    // 首次加热：insertOne 保留自定义 _id（popLog 靠 _id 做限频键）。
    // 并发下重复 _id 会抛错，回查确认是并发抢占后按限频处理。
    try {
        await popLog.insertOne({ _id, openid: actor, collection, item_id, last_at: now, count: 1 });
    } catch (e) {
        const { result: dup } = await popLog.findOne({ _id });
        if (dup) return { ok: true, limited: true };
        throw e;
    }
    await bump();
    return { ok: true };
}

function wasApproved(comment) {
    return Boolean(comment && (comment.approvedOnce || comment.review_action === 'pass'
        || (comment.needVerify !== true && !comment.deleted && comment.review_action !== 'delete')));
}

// 便利贴是否计入「猫的便利贴数」：口径与留言板展示完全一致——未删除、非待审核、不带图。
// add 时服务端强制 needVerify=true，所以新帖一律不计入，只有审核通过后才会进来。
function countsAsComment(c) {
    return !!c && c.deleted !== true && c.needVerify !== true && !c.photo_id;
}

// 便利贴可见性变化时同步猫上的 comment_count。
// patch 是本次 $set 的字段，合并后重算一次「进/出列表」，只有跨越边界时才动计数。
async function syncCatCommentCount(ctx, before, patch) {
    if (!before || !before.cat_id) return;
    const after = { ...before, ...(patch || {}) };
    const oldCatId = before.cat_id;
    const newCatId = after.cat_id || oldCatId;
    const was = countsAsComment(before);
    const now = countsAsComment(after);
    if (oldCatId !== newCatId) {
        if (was) await adjustCatCommentCount(ctx, oldCatId, -1);
        if (now) await adjustCatCommentCount(ctx, newCatId, 1);
        return;
    }
    if (was !== now) await adjustCatCommentCount(ctx, oldCatId, now ? 1 : -1);
}

// 计数只走 $inc。减一必须带 comment_count > 0 条件：并发的审核/删除可能重复扣减，不能变负。
// 计数是给排序用的加速字段，写失败不能连累便利贴本身的主操作，所以吞掉异常。
async function adjustCatCommentCount(ctx, catId, delta) {
    if (!catId || !delta) return;
    const filter = delta > 0 ? { _id: catId } : { _id: catId, comment_count: { $gt: 0 } };
    try {
        // 减一条件带 $gt 操作符对象，_adapter.updateOne 只接受等值条件，这里走 updateMany；
        // filter 里已有 _id，命中范围仍然只有这一只猫
        await ctx.cloud.db.collection('cat').updateMany(filter, { $inc: { comment_count: delta } });
    } catch (error) {
        console.error('[curdOp] comment_count adjust fail', catId, delta, error && error.message);
    }
}
