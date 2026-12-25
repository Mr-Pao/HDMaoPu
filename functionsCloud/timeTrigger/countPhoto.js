// 统计猫的照片数：photo_count_best（精选）/ photo_count_total（审核通过总数）
// 以及 photo_like 汇总到 cat.like_count（卡片/详情页显示的「点赞」）
//
// 原实现逐只猫 2 次 count + 1 次 update，猫多时随数量线性放大；且定时器 5 分钟一轮、
// 筛选窗口是「mphoto 近 1 小时」，导致同一次照片变更在一小时内被重复重算约 12 次。
//
// 现改为：
//   1. 一次捞出候选猫（只取判定字段），用 photo_count_at 水位判断哪些真的需要重算；
//   2. 按批 $group 聚合，一次拿到整批猫的计数（与原两次 count 条件严格一致）；
//   3. 并发回写，回写时记录 photo_count_at，避免同一变更被反复重算。
// photo_count_at 是计数水位（不可由其他字段推导），不是业务数据。
const { gte } = require('./dateQuery.js');

const LOOKBACK_MS = 60 * 60 * 1000;
const MAX_CATS = 200;          // 单轮最多处理多少只，剩余留给下一轮
const IDS_PER_AGG = 200;       // 单次聚合的 cat_id 数量
const WRITE_CONCURRENCY = 10;  // 并发回写数
// 热力值的默认照片权重：与首页/详情页的 photoPopWeight 默认值、seedData 保持一致。
// 管理端把它改掉后前端会退回本地算序，所以这里固定按 10 预计算不会排错。
// 注意：新版小程序的「热度」已改在 miniprogram/utils/hotScore.js 里本地计算
// （人气 + 内容分 × 时间衰减，数据库排不了表达式）。这里的 hot_score 只为
// 兼容仍在线上的旧版客户端排序，口径保持旧公式不变。
const HOT_WEIGHT = 10;

// force = 忽略 photo_count_at 水位，把所有未删除的猫都重算一遍。
// 用途：新字段上线回填（如 like_count 口径从「猫被点赞」改成「照片点赞总和」），
// 以及定时器停摆过、水位已推进但数字仍然是错的时候强制纠偏。
module.exports = async (ctx, options) => {
  const force = !!(options && options.force);
  const db = ctx.cloud.db;
  const since = new Date(Date.now() - LOOKBACK_MS);
  const query = force ? { deleted: { $ne: 1 } } : {
    $or: [
      { photo_count_best: { $exists: false } },
      // 水位缺失 = 从来没被统计过（首次部署、或定时器停摆过一段时间的存量猫）。
      // 原来只靠 mphoto 近 1 小时把它捞进来，一旦这只猫的 mphoto 是几小时前，
      // 就永远进不了候选，photo_count_total / hot_score 会一直停在导入时的旧值。
      { photo_count_at: { $exists: false } },
      { mphoto: gte(since) },
    ],
    deleted: { $ne: 1 },
  };

  // 分批捞候选，期间不写库，避免 skip 分页因文档被更新而漏读
  const candidates = [];
  while (candidates.length < MAX_CATS) {
    const limit = Math.min(100, MAX_CATS - candidates.length);
    const { result } = await db.collection('cat').find(query, {
      projection: { _id: 1, mphoto: 1, photo_count_at: 1, photo_count_best: 1, popularity: 1 },
      skip: candidates.length,
      limit,
    });
    if (!result || !result.length) break;
    candidates.push(...result);
    if (result.length < limit) break;
  }
  if (!candidates.length) return { checked: 0, updated: 0 };

  // 字段缺失的补一次；有 mphoto 变更的，只有水位落后于 mphoto 才重算
  const dirty = force ? candidates : candidates.filter(cat => {
    if (cat.photo_count_best === undefined) return true;
    if (!cat.mphoto) return false;
    return !cat.photo_count_at || new Date(cat.photo_count_at) < new Date(cat.mphoto);
  });
  if (!dirty.length) return { checked: candidates.length, updated: 0 };

  const bestCounts = new Map(), totalCounts = new Map(), likeSums = new Map();
  for (let i = 0; i < dirty.length; i += IDS_PER_AGG) {
    const ids = dirty.slice(i, i + IDS_PER_AGG).map(cat => cat._id);
    const [bestRes, totalRes] = await Promise.all([
      db.collection('photo').aggregate([
        { $match: { cat_id: { $in: ids }, best: true, verified: true } },
        { $group: { _id: '$cat_id', n: { $sum: 1 } } },
      ]),
      // 一次聚合同时拿「审核通过照片数」和「这些照片收到的赞」：
      // 卡片/详情页的「点赞」= 这只猫所有已过审照片的 like_count 之和。
      // 覆盖式回写，能纠正照片被删、归属被改造成的漂移（addLike 的 $inc 只保证实时）。
      db.collection('photo').aggregate([
        { $match: { cat_id: { $in: ids }, verified: true } },
        { $group: {
          _id: '$cat_id',
          n: { $sum: 1 },
          likes: { $sum: { $ifNull: ['$like_count', 0] } },
        } },
      ]),
    ]);
    for (const row of bestRes.result || []) bestCounts.set(row._id, row.n);
    for (const row of totalRes.result || []) {
      totalCounts.set(row._id, row.n);
      likeSums.set(row._id, Number(row.likes) || 0);
    }
  }

  const now = new Date();
  let updated = 0;
  for (let i = 0; i < dirty.length; i += WRITE_CONCURRENCY) {
    const slice = dirty.slice(i, i + WRITE_CONCURRENCY);
    const results = await Promise.all(slice.map(cat => {
      const total = totalCounts.get(cat._id) || 0;
      return db.collection('cat').updateOne(
      { _id: cat._id },
      { $set: {
        photo_count_best: bestCounts.get(cat._id) || 0,
        photo_count_total: total,
        // 照片全被删掉时聚合里没有这行，取 0 而不是保留旧值
        like_count: likeSums.get(cat._id) || 0,
        // 排序用的复合分，与卡片上显示的热力值同源。
        // popularity 可能在读取候选与这次回写之间被 +1，最坏情况少算一次，
        // 下一轮 mphoto 变更会重算纠正；前端排序不受影响。
        hot_score: (Number(cat.popularity) || 0) + total * HOT_WEIGHT,
        photo_count_at: now,
      } }
    ).catch(error => {
      console.error('[countPhoto] update fail', cat._id, error);
      return null;
    })}));
    updated += results.filter(Boolean).length;
  }

  return { checked: candidates.length, updated };
};
