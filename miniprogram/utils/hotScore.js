// ============================================================
// 热度（热力值）统一口径
//
// 首页卡片、猫猫详情页、推荐打分、服务端 hot_score 预计算都走这一套公式，
// 否则会出现「排序按一个数、卡片显示另一个数」的错乱。
//
// 为什么不再用「人气值 + 照片数 × 10」：
//   旧公式把照片当永久资产、线性累加，且没有任何时间维度。一只猫攒了 70 张照片
//   就是 700 分，永远压着新猫 —— 热度只涨不跌，榜单彻底固化，新猫再活跃也上不来。
//
// 新公式：
//   hot  = 人气值 × 1
//        + (照片数×W_PHOTO + 精选数×W_BEST + 便利贴数×W_NOTE + log₂(1+点赞)×W_LIKE) × 新鲜度
//   新鲜度 = FLOOR + (1 - FLOOR) × exp(-闲置天数 / TAU)
//
// 三条设计取舍：
//   1. 人气值不衰减。它是「有人点进来」的真实累积资产，衰减掉会让老猫无故掉分。
//   2. 内容分衰减但有保底。半年前那 70 张照片不该永远等于 700 分，但也不该归零，
//      所以 FLOOR 默认 0.55 —— 长期没人拍新照片的猫会长期缓慢下滑，而不是一夜清零。
//   3. 点赞走 log 压缩，不做线性加权。原因见下面 likeScore 的注释。
//
// 闲置天数按「最后一次照片审核通过时间 mphoto」算；一整只还没照片的猫退回建档时间。
// 想调权重直接改管理后台「页面设置 → 热度算法」，不用改代码。
// ============================================================

const DAY_MS = 86400000;

// 与 seedData、服务端 countPhoto 的 HOT_* 常量保持一致
const DEFAULTS = {
  popularityWeight: 1,   // 人气值权重
  photoWeight: 10,       // 每张审核通过的照片
  bestWeight: 15,        // 每张精选照片（在照片分之上额外再加）
  noteWeight: 5,         // 每条便利贴
  likeWeight: 15,        // 点赞基数（log₂ 压缩后再乘，见 likeScore）
  floor: 0.55,           // 新鲜度保底，0~1；1 = 不衰减
  tauDays: 30,           // 衰减时间常数（天）：30 天不活跃 → 新鲜度约 0.72
};

// 点赞得分：log₂(1+赞) × W_LIKE。
//
// 为什么不线性加权：
//   1. 共线性。照片已经 ×10 了，而赞多的猫本来就是照片多的猫（曝光机会更多），
//      再线性加一遍等于同一个事实算两次，头部更固化 —— 和这次改公式的初衷相反。
//   2. 边际递减符合真实心理：第 1 个赞比第 20 个赞更「值钱」。
//   3. 换成「每张照片平均获赞」做系数更糟：分母小的时候噪声爆炸（1 赞/1 张 = 系数顶格），
//      而且会把本来分最高的猫再乘一遍，实测奶盖会从 911 涨到 1730。
//
// 权重 15 时：1 个赞 = 15 分（≈15 次详情页浏览），奶盖 8 赞 = 47 分。
// 比「人气值」强（后者只有 1 分/次），但不至于压过照片数。
function likeScore(likes, rules) {
  const n = Math.max(0, Number(likes) || 0);
  if (!n) return 0;
  // rules 可能是外部传进来的旧结构（没有 likeWeight），退化成 0 而不是 NaN
  const w = Math.max(0, Number(rules && rules.likeWeight) || 0);
  if (!w) return 0;
  return Math.log2(1 + n) * w;
}

function num(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clamp01(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

// 从 setting.pages 解析权重。
// photoPopWeight 是旧版的单一权重，仍然认（作为 photoWeight 的别名），
// 站长只配过它的话行为不变。
function resolveRules(settings) {
  const s = settings || {};
  return {
    popularityWeight: Math.max(0, num(s.hotPopularityWeight, DEFAULTS.popularityWeight)),
    photoWeight: Math.max(0, num(s.hotPhotoWeight, num(s.photoPopWeight, DEFAULTS.photoWeight))),
    bestWeight: Math.max(0, num(s.hotBestWeight, DEFAULTS.bestWeight)),
    noteWeight: Math.max(0, num(s.hotNoteWeight, DEFAULTS.noteWeight)),
    // 0 = 点赞完全不参与热度（改公式之前的行为）
    likeWeight: Math.max(0, num(s.hotLikeWeight, DEFAULTS.likeWeight)),
    floor: clamp01(num(s.hotFloor, DEFAULTS.floor)),
    tauDays: Math.max(1, num(s.hotTauDays, DEFAULTS.tauDays)),
  };
}

// 最后活动时间：优先 mphoto（照片审核通过），退回 create_time
function lastActiveOf(cat) {
  if (!cat) return null;
  const raw = cat.mphoto || cat.create_time;
  if (!raw) return null;
  const d = raw instanceof Date ? raw : new Date(raw);
  return isNaN(d.getTime()) ? null : d;
}

// 新鲜度系数：0 天 → 1（不打折），越久越低，最低到 floor
function freshnessOf(cat, rules, now) {
  const r = rules || DEFAULTS;
  const last = lastActiveOf(cat);
  if (!last) return 1;
  const idleDays = Math.max(0, ((now || Date.now()) - last.getTime()) / DAY_MS);
  const decay = Math.exp(-idleDays / r.tauDays);
  return r.floor + (1 - r.floor) * decay;
}

// 算出整数热度；字段缺失（新猫/历史数据）一律按 0 处理，不产生 NaN
function computeHot(cat, rules, now) {
  const r = rules || DEFAULTS;
  const c = cat || {};
  const popularity = Math.max(0, num(c.popularity, 0));
  const photos = Math.max(0, num(c.photo_count_total, 0));
  const best = Math.max(0, num(c.photo_count_best, 0));
  const notes = Math.max(0, num(c.comment_count, 0));

  const content = photos * r.photoWeight
    + best * r.bestWeight
    + notes * r.noteWeight
    + likeScore(c.like_count, r);

  const hot = popularity * r.popularityWeight + content * freshnessOf(c, r, now);
  return Math.max(0, Math.round(hot));
}

module.exports = {
  DEFAULTS,
  DAY_MS,
  resolveRules,
  freshnessOf,
  lastActiveOf,
  likeScore,
  computeHot,
};
