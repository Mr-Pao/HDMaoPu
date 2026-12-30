const crypto = require('crypto')
const { DEFS, loadDefs } = require('./achievementDefs')

// 成就数量排行榜：按解锁成就数排出前 200 名
// 注：$limit 直接截断，末尾同分的人会按 openid 字典序被砍掉一部分（并列名次不完整），当前用户量下不处理
// RANK_LIMIT 与前端 components/achievementRank/achievementRank.wxml 的「200名外」文案保持一致
const RANK_LIMIT = 200;
// 只统计当前生效的 V2 成就（key 形如 badge_XX_YY，含后台新增/下架后的定义）；旧 V1 3D 成就已冻结，
// 仍留在 achievement 集合里但不再计入榜单，避免 V1+V2 混算与前端「已获得数」口径不一致。
const BASE_KEYS = DEFS.map(def => def.id)

module.exports = async (ctx) => {
  let keys = BASE_KEYS;
  try {
    const loaded = await loadDefs(ctx.cloud.db);
    if (loaded && loaded.DEFS && loaded.DEFS.length) keys = loaded.DEFS.map(def => def.id);
  } catch (e) {
    console.error('[getAchievementRank] loadDefs failed, fallback to base defs:', e && e.message);
  }

  // 1. 按获得记录统计数量，同分按 openid 稳定排序。
  const { result: grouped } = await ctx.cloud.db.collection('achievement')
    .aggregate([
      { $match: { key: { $in: keys } } },
      { $group: { _id: '$openid', count: { $sum: 1 } } },
      { $sort: { count: -1, _id: 1 } },
      { $limit: RANK_LIMIT },
    ]);

  if (!grouped || grouped.length === 0) {
    return { success: true, data: [] };
  }

  // 2. 查用户信息
  const openids = grouped.map(g => g._id);
  const { result: users } = await ctx.cloud.db.collection('user').find(
    { openid: { $in: openids } },
    { projection: { openid: 1, userInfo: 1, showcase_achievements: 1 } }
  );
  const userMap = {};
  const showcaseMap = {};
  const SHOWCASE_KEY_RE = /^badge_\d{2}_\d{2}$/;
  const score = info => Number(Boolean(info?.nickName)) * 2 + Number(Boolean(info?.avatarUrl));
  (users || []).forEach(u => {
    const info = u.userInfo || {};
    if (!userMap[u.openid] || score(info) > score(userMap[u.openid])) userMap[u.openid] = info;
    // 主页展示位（用户自选的 V2 成就 id，最多 3 个）。排行榜不对外暴露原始 openid，
    // 因此把展示位 key 随行下发，前端用公共目录渲染图片与名称。
    const keys = Array.isArray(u.showcase_achievements)
      ? u.showcase_achievements.filter(k => typeof k === 'string' && SHOWCASE_KEY_RE.test(k)).slice(0, 3)
      : [];
    if (!showcaseMap[u.openid] || keys.length) showcaseMap[u.openid] = keys;
  });

  // 3. 同数量并列，后续名次按人数跳位（例如 1、1、3、4）。
  // 行里的 openid 是短哈希，前端无法与自己的原始 openid 比对，所以由服务端标出 isMe。
  const myOpenid = ctx.openid || '';
  let rank = 0;
  const data = grouped.map((g, i) => {
    if (i === 0 || g.count !== grouped[i - 1].count) {
      rank = i + 1;
    }
    return {
      // 排行榜对外不暴露原始 openid：用不可逆短哈希作为稳定的展示标识
      openid: crypto.createHash('sha256').update(String(g._id)).digest('hex').slice(0, 12),
      count: g.count,
      rank,
      isMe: Boolean(myOpenid) && g._id === myOpenid,
      nickName: userMap[g._id]?.nickName || '神秘猫友',
      avatarUrl: userMap[g._id]?.avatarUrl || '',
      showcase: showcaseMap[g._id] || [],
    };
  });

  return { success: true, data };
};
