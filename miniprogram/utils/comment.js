import { getCacheItem, setCacheItem, cacheTime } from "./cache";

function _commentCountKey(cat_id) {
  return `cat-comment-count-${cat_id}`;
}

// 获取猫的便利贴数量
async function getCatCommentCount(cat_id, options) {
  var cacheKey = _commentCountKey(cat_id);
  var cacheItem = getCacheItem(cacheKey, options);
  if (cacheItem) {
    return cacheItem;
  }

  cacheItem = await _doGetCatCommentCount(cat_id);
  setCacheItem(cacheKey, cacheItem, cacheTime.commentCount);
  return cacheItem;
}

async function _doGetCatCommentCount(cat_id) {
  if (cat_id === undefined) {
    return 0;
  }
  const counts = await getCatCommentCounts([cat_id]);
  return counts.get(cat_id) || 0;
}

// 便利贴口径：未删除、非待审核、不带图（与留言板展示一致）
// 一批 100 只猫：批大小只影响 $in 的分片数，与单批 1000 条上限无关。
// 之前 20 一只批，1000 只猫要发 50 个并发请求；100 只需 10 个。
const COUNT_BATCH = 100;

// 批量统计便利贴数，返回 Map<cat_id, 数量>，没有便利贴的猫不在 Map 里
async function getCatCommentCounts(catIds) {
  const app = getApp();
  const ids = Array.from(new Set((catIds || []).filter(Boolean)));
  const tally = new Map();
  if (!ids.length) return tally;

  const batches = [];
  for (let i = 0; i < ids.length; i += COUNT_BATCH) {
    batches.push(ids.slice(i, i + COUNT_BATCH));
  }
  const results = await Promise.all(batches.map(batch =>
    app.cloud.db.collection('comment').find(
      { cat_id: { $in: batch }, deleted: { $ne: true }, needVerify: { $ne: true } },
      { projection: { cat_id: 1, photo_id: 1 }, limit: 1000 }
    )
  ));
  results.forEach(res => {
    // $exists 语义不可靠，带图评论在客户端排除
    ((res && res.result) || []).forEach(c => {
      if (!c || c.photo_id) return;
      tally.set(c.cat_id, (tally.get(c.cat_id) || 0) + 1);
    });
  });
  return tally;
}

module.exports = {
  getCatCommentCount,
  getCatCommentCounts,
}