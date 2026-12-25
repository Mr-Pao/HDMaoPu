// 一次性回填：给 cat 补上排序用的两个加速字段。
//
//   comment_count = 该猫的便利贴数（口径与留言板一致：未删除、非待审核、不带图）
//   hot_score     = popularity + photo_count_total × HOT_WEIGHT
//   name_py       = 猫名的拼音首字母（搜索用，mm 也能搜到「咪咪」）
//
// 历史数据没有这几个字段，前端把排序改成数据库 sort、搜索加上拼音之后，
// 缺失的猫会整体沉底 / 搜不到，所以必须在发布前端之前先跑一次。
// 重复执行是幂等的（按当前真实数据重算）。
//
// 触发：控制台试运行 timeTrigger，参数 {"only":"backfill_counters"}
// （走限频闸门，4 分钟内只会真正跑一次；正常定时流程不会走这条分支）

const { toPyInitials } = require('./_pinyin.js');

const HOT_WEIGHT = 10;       // 与 photoPopWeight 默认值、countPhoto 保持一致
const CAT_PAGE = 200;
const COMMENT_PAGE = 500;
const WRITE_CONCURRENCY = 50;
const MAX_CATS = 5000;       // 防御上限，正常猫量远小于此
const MAX_COMMENTS = 50000;  // 同上

module.exports = async (ctx) => {
  const db = ctx.cloud.db;

  // 1) 先按稳定排序把候选猫全部读出来，读期间不写库，避免 skip 分页因文档更新而漏读
  const cats = [];
  let skip = 0;
  while (cats.length < MAX_CATS) {
    const { result } = await db.collection('cat').find(
      { deleted: { $ne: 1 } },
      {
        projection: { _id: 1, name: 1, popularity: 1, photo_count_total: 1 },
        sort: { _id: 1 },
        skip,
        limit: CAT_PAGE,
      }
    );
    if (!result || !result.length) break;
    cats.push(...result);
    skip += result.length;
    if (result.length < CAT_PAGE) break;
  }
  if (!cats.length) return { ok: true, cats: 0, updated: 0, note: 'no cats' };

  // 2) 统计便利贴数。不带图这条只能靠 photo_id 判断：$exists 在兼容层语义不可靠，
  //    所以按文档取回后在内存里过滤，而不是交给聚合。
  const tally = new Map();
  let commentsRead = 0;
  let cskip = 0;
  while (commentsRead < MAX_COMMENTS) {
    const { result } = await db.collection('comment').find(
      { deleted: { $ne: true }, needVerify: { $ne: true } },
      { projection: { cat_id: 1, photo_id: 1 }, sort: { _id: 1 }, skip: cskip, limit: COMMENT_PAGE }
    );
    if (!result || !result.length) break;
    for (const c of result) {
      if (!c || c.photo_id || !c.cat_id) continue;
      tally.set(c.cat_id, (tally.get(c.cat_id) || 0) + 1);
    }
    commentsRead += result.length;
    cskip += result.length;
    if (result.length < COMMENT_PAGE) break;
  }

  // 3) 批量回写。失败只记日志，不中断整轮回填
  let updated = 0;
  for (let i = 0; i < cats.length; i += WRITE_CONCURRENCY) {
    const slice = cats.slice(i, i + WRITE_CONCURRENCY);
    const results = await Promise.all(slice.map(cat => db.collection('cat').updateOne(
      { _id: cat._id },
      {
        $set: {
          comment_count: tally.get(cat._id) || 0,
          hot_score: (Number(cat.popularity) || 0)
            + (Number(cat.photo_count_total) || 0) * HOT_WEIGHT,
          name_py: toPyInitials(cat.name || ''),
        },
      }
    ).then(res => res).catch(error => {
      console.error('[backfillCounters] update fail', cat._id, error && error.message);
      return null;
    })));
    updated += results.filter(Boolean).length;
  }

  return {
    ok: true,
    cats: cats.length,
    commentsRead,
    commentsCounted: [...tally.values()].reduce((a, b) => a + b, 0),
    updated,
  };
};
