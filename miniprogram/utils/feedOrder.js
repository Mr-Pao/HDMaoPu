// 喵友圈动态流的合并与排序（纯函数，便于单独自检）
//
// 背景：feed 是「照片组 / 便利贴组 / 公告」混排的时间线，数据来自三条互不相干的队列。
// 以前每次只是把新项 append 到 feed 尾部，一旦来源不再严格单调（缓存只存前 30 条、
// 恢复后翻页会把已展示的条目重新拉回来；或 waitingList 剩余项落后于 feed 尾部），
// 就会把较新的项排到旧项后面。这里统一做两件事：
//   1. 按 _id 去重（照片 / 便利贴按组内 item 的 _id，公告按项自身的 _id）
//   2. 把新项按时间插到正确位置（整体稳定降序），不依赖调用方的顺序假设

// 库里的 date 读出来是 ISO 字符串，缺失或非法给 0（与 utils/dateQuery.toTime 保持一致）
function toTime(d) {
  const t = d ? new Date(d).getTime() : 0;
  return Number.isFinite(t) ? t : 0;
}

// feed 项的时间：公告取自身 create_date；照片 / 便利贴组取组内首项时间
export function feedItemTime(item) {
  if (!item) return 0;
  if (item.dtype === 'news') {
    return toTime(item.create_date || (item.news && item.news.date));
  }
  const items = Array.isArray(item.items) ? item.items : [];
  if (items.length) return toTime(items[0].create_date);
  return toTime(item.create_date);
}

function isDescending(list) {
  for (let i = 1; i < list.length; i++) {
    if (feedItemTime(list[i - 1]) < feedItemTime(list[i])) return false;
  }
  return true;
}

/**
 * 把 incoming 并入 curFeed：去掉已展示过的条目，并按时间降序归位。
 * 返回 { added, feed, appendedOnly }
 *   added       通过去重的、按时间降序的新项
 *   feed        合并后的完整列表（appendedOnly 为 false 时才是重排后的结果）
 *   appendedOnly true 表示直接把 added 追加在 curFeed 尾部即为有序，可走路径更新的快路径
 */
export function mergeFeedItems(curFeed, incoming) {
  const cur = Array.isArray(curFeed) ? curFeed : [];
  const incomingArr = Array.isArray(incoming) ? incoming : [];

  // 已展示的 _id：照片 / 便利贴看组内 item；组 _id 与公告 _id 也记一份
  const shownItem = new Set();
  const shownFeed = new Set();
  for (const f of cur) {
    if (!f) continue;
    if (f._id) shownFeed.add(f._id);
    if (Array.isArray(f.items)) {
      for (const it of f.items) {
        if (it && it._id) shownItem.add(it._id);
      }
    }
  }

  const added = [];
  for (const n of incomingArr) {
    if (!n) continue;
    if (n.dtype === 'news' || !Array.isArray(n.items)) {
      if (n._id && shownFeed.has(n._id)) continue;
      if (n._id) shownFeed.add(n._id);
      added.push(n);
      continue;
    }
    if (n._id && shownFeed.has(n._id)) continue;
    const kept = n.items.filter(it => it && (!it._id || !shownItem.has(it._id)));
    if (!kept.length) continue;
    for (const it of kept) {
      if (it._id) shownItem.add(it._id);
    }
    added.push(kept.length === n.items.length ? n : Object.assign({}, n, { items: kept }));
  }

  // 稳定降序（同一时间保持传入顺序）
  added.sort((a, b) => feedItemTime(b) - feedItemTime(a));
  if (!added.length) {
    return { added: [], feed: cur, appendedOnly: true };
  }

  // 快路径：现有 feed 本身有序，且新项都不晚于尾部 → 直接追加
  if (isDescending(cur)) {
    const tail = cur.length ? feedItemTime(cur[cur.length - 1]) : Infinity;
    if (feedItemTime(added[0]) <= tail) {
      return { added, feed: cur, appendedOnly: true };
    }
  }

  // 慢路径：整体重排（同时间保持 cur 在前的原有相对顺序）
  const merged = cur.concat(added).map((v, i) => ({ v, i }));
  merged.sort((a, b) => (feedItemTime(b.v) - feedItemTime(a.v)) || (a.i - b.i));
  return { added, feed: merged.map(x => x.v), appendedOnly: false };
}
