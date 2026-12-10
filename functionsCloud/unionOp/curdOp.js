const { createHash } = require('crypto')
const { lt } = require('./dateQuery.js')
const { updateUser } = require('./userOp.js')
const serials = require('./achievementSerial.js')
const { awardMetric } = require('./achievement.js')
const { createInternalCtx, reviveDates } = require('./_helper.js')
const isManagerHandler = require('./isManager.js')
const deleteFilesHandler = require('./deleteFiles.js')
const deleteCosFilesHandler = require('./deleteCosFiles.js')

// 写操作的 item_id 必须是非空字符串，且不能以 $ 开头。
// _adapter.js 的 update/remove 是多文档语义，字符串 id + 存在性回查是防批量改写的关键。
function validItemId(id) {
    return typeof id === 'string' && id.length > 0 && id[0] !== '$'
}

// setting 里绝不允许经通用 curdOp 写入的配置项：hubConfig 含私钥，
// 键名带 privateKey / password / url 的字段也只能由专用云函数维护。
function sanitizeSettingData(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return {}
    const out = {}
    for (const key of Object.keys(input)) {
        const lower = key.toLowerCase()
        if (lower === 'hubconfig' || lower.includes('privatekey') || lower.includes('password') || lower.includes('url')) continue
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
        "photo": 0,
        "photo_rank": 3,
        "badge_code": 99,
        "rating": 0,
        "reward": 3,
        "science": 3,
        "setting": 3,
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
        "photo": 1,
        "photo_rank": 1,
        "badge_code": 3,
        "rating": 1,
        "reward": 1,
        "science": 1,
        "setting": 99,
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
        "photo": 1,
        "photo_rank": 1,
        "badge_code": 99,
        "rating": 99,
        "reward": 99,
        "science": 99,
        "setting": 99,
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
        "comment": true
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

    // 写操作：item_id 必须是具体文档 id，且文档必须存在。
    // 没有这两道校验，对象/数组形式的 item_id 会被 _adapter 当成查询条件，
    // 配合多文档 update/remove 语义就能批量改写整张表。
    if (operation === 'update' || operation === 'remove' || operation === 'set' || operation === 'inc') {
        if (!validItemId(item_id)) {
            return { errMsg: 'invalid item_id', ok: false };
        }
        const { result: existing } = await ctx.cloud.db.collection(collection).findOne({ _id: item_id });
        if (!existing) {
            return { errMsg: 'item not found', ok: false };
        }
    }

    // setting 写入字段白名单：挡住 hubConfig 与含私钥/密码/url 的配置键
    if (collection === 'setting' && ['add', 'update', 'set', 'inc'].includes(operation)) {
        data = sanitizeSettingData(data);
    }

    // photo 的审核/统计字段只有 manager>=2 能改
    if (collection === 'photo' && operation === 'update' && hasPhotoManagerField(data)) {
        const isManager = await isManagerHandler(createInternalCtx(ctx, { openid, req: 2 }));
        if (!isManager) {
            return { errMsg: 'not a manager', ok: false };
        }
    }

    if (collection === 'user' && operation === 'update') {
        return updateUser(ctx, data || {}, item_id);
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
            data.verified = false;
            data.best = false;
        }
        if (collection === 'comment') {
            data = pick(data, ['cat_id', 'photo_id', 'content', 'paper_color']);
            data.user_openid = openid;
            data.needVerify = true;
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
        return await ctx.cloud.db.collection(collection).insertOne(data);
    }
    else if (operation == "update") {  // 更新记录
        let approvedComment = null;
        if (collection === 'comment') {
            const { result: current } = await ctx.cloud.db.collection('comment').findOne({ _id: item_id });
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
        if (approvedComment) await awardMetric(ctx.cloud.db, approvedComment._openid || approvedComment.user_openid, 'comment');
        return updated;
    }
    else if (operation == "remove") {  // 移除记录
        if (collection === 'comment') {
            const { result: current } = await ctx.cloud.db.collection('comment').findOne({ _id: item_id });
            return await ctx.cloud.db.collection('comment').updateOne(
                { _id: item_id }, { $set: { deleted: true, ...(wasApproved(current) ? { approvedOnce: true } : {}), mdate: new Date() } }
            );
        }
        if (collection == "news") {  // 删除公告关联的图片和封面
            await delete_photo_for_news(item_id);
        }
        return await ctx.cloud.db.collection(collection).deleteOne({ _id: item_id });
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
    let targetType;
    for (const type of types) {
        if (!['photo', 'comment', 'cat'].includes(type)) continue;
        const { result: item } = await db.collection(type).findOne({ _id: input.item_id });
        if (item && !item.deleted && (type !== 'photo' || item.verified === true)
            && (type !== 'comment' || !item.needVerify)) {
            targetType = type;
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
    await awardMetric(db, openid, 'like');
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
    const bump = () => ctx.cloud.db.collection(collection).updateOne({ _id: item_id }, { $inc: { popularity: 1 } });

    // 原子抢占窗口：条件更新只在「记录已存在且 last_at 在窗口外」时命中。
    // updateOne 的 condition 先 where 再 update，并发下只有一个请求能 matchedCount=1，
    // 另一个会落到下面的 findOne 分支被判限频，避免双加热度。
    const { result: claim } = await popLog.updateOne(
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
