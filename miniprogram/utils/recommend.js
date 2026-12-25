// 猫友圈的「推荐关注」
// 纯前端实现：数据全部来自 cat / comment 集合现成字段，不依赖云函数。
// 打分维度：新照片(mphoto) / 新猫(create_time) / 热度(hotScore 统一口径) / 便利贴(comment 计数) / 亲和(同校区、关系猫)
import { getAvatar } from "./cat";
import { gte } from "./dateQuery";
import { getCatCommentCounts } from "./comment";
import { getGlobalSettings } from "./page";
import hotScore from "./hotScore";

const app = getApp();

const DAY = 24 * 60 * 60 * 1000;
// 超过一年没有新过审照片的猫视为「长期没人打理的旧档案」，不再进入推荐
const DORMANT_DAYS = 365;
// 池子结构变过（整池补便利贴数）时换个 key，避免旧缓存里未计数的猫被复用
const POOL_KEY = "cat-recommend-pool-v3";
const POOL_TTL = 10 * 60 * 1000;
const SHOWN_KEY = "cat-recommend-shown";
// 曝光记录只当「最近看过哪些」用，不必留一整天：TTL 太长会让池子很快被占满
const SHOWN_TTL = 6 * 60 * 60 * 1000;
const SHOWN_MAX = 24;
const PICK_KEY = "cat-recommend-pick-v1";
// 「这一次选中的这几只」缓存 2 小时：期间进进出出都是同一批，只有刷新才换
const PICK_TTL = 2 * 60 * 60 * 1000;

// 只取打分需要的字段，减少一次查询的返回体积
const PROJECTION = {
  name: 1,
  campus: 1,
  area: 1,
  popularity: 1,
  photo_count_total: 1,
  // 热度公式还要这几项，少取会导致推荐理由里的数字和卡片上的对不上
  photo_count_best: 1,
  comment_count: 1,
  like_count: 1,
  mphoto: 1,
  create_time: 1,
  to_star: 1,
};

// 冷启动（还没关注任何猫）：没有任何亲和信息，权重全给公开信号
const WEIGHTS_COLD = { newCat: 0.35, fresh: 0.30, pop: 0.25, notes: 0.10, affinity: 0 };
// 已有关注：同校区 / 关系猫开始起作用
const WEIGHTS_WARM = { newCat: 0.20, fresh: 0.28, pop: 0.16, notes: 0.14, affinity: 0.22 };

function clamp01(v) {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

// 热度权重：一次进程内只解析一次，读设置失败就退回默认权重（推荐不该因此整个挂掉）
let hotRulesCache = null;
async function loadHotRules() {
  if (hotRulesCache) return hotRulesCache;
  try {
    hotRulesCache = hotScore.resolveRules(await getGlobalSettings(null));
  } catch (e) {
    hotRulesCache = hotScore.DEFAULTS;
  }
  return hotRulesCache;
}

// 距今天数，字段缺失返回 null
function daysSince(value) {
  if (!value) return null;
  const t = new Date(value).getTime();
  if (!Number.isFinite(t)) return null;
  return (Date.now() - t) / DAY;
}

function normalizeIds(ids) {
  if (!ids) return [];
  return Array.isArray(ids) ? ids : [ids];
}

// 是否属于「超一年没有新照片」的休眠档案
// - 已去喵星的猫不适用：它们不再会有新照片，但用户仍然惦记，按原方案留 1 个置底位
// - 没有 mphoto 时退回 create_time：老档案且从无过审照片 → 同样算休眠；
//   一年内新建的猫以「新来的猫」身份保留（这正是冷启动的主要信号）
function isDormant(cat) {
  if (!cat || cat.to_star) return false;
  const dPhoto = daysSince(cat.mphoto);
  if (dPhoto !== null) return dPhoto > DORMANT_DAYS;
  const dCreate = daysSince(cat.create_time);
  if (dCreate !== null) return dCreate > DORMANT_DAYS;
  return true;
}

// 四个入口各查一次，合并去重；同一只猫可能同时命中多个入口
// 人气榜单独加「一年内有新照片」的限制，否则前 24 名可能全是没人打理的旧档案；
// 喵星猫不参与该限制，单独取一小批，保证置底那 1 个位置一直有猫
async function fetchPool() {
  const db = app.cloud.db.collection("cat");
  const base = { deleted: { $ne: 1 } };
  const newSince = new Date(Date.now() - 60 * DAY);
  const freshSince = new Date(Date.now() - 21 * DAY);
  const activeSince = new Date(Date.now() - DORMANT_DAYS * DAY);

  const [created, photographed, popular, star] = await Promise.all([
    db.find({ ...base, create_time: gte(newSince) }, {
      sort: { create_time: -1 }, projection: PROJECTION, limit: 24,
    }),
    db.find({ ...base, mphoto: gte(freshSince) }, {
      sort: { mphoto: -1 }, projection: PROJECTION, limit: 24,
    }),
    db.find({ ...base, mphoto: gte(activeSince) }, {
      sort: { popularity: -1 }, projection: PROJECTION, limit: 24,
    }),
    // to_star 历史上存过 0/1，也可能有布尔值，两种都收
    db.find({ ...base, to_star: { $in: [1, true] } }, {
      sort: { popularity: -1 }, projection: PROJECTION, limit: 8,
    }),
  ]);

  const map = new Map();
  [created, photographed, popular, star].forEach(res => {
    const list = (res && res.result) || [];
    list.forEach(cat => {
      if (!cat || !cat._id || !cat.name) return;
      map.set(cat._id, cat);
    });
  });
  return Array.from(map.values());
}

// 便利贴计数：整池批量统计，口径见 utils/comment.js
async function fillNotes(cats) {
  if (!cats.length) return cats;
  let tally = new Map();
  try {
    tally = await getCatCommentCounts(cats.map(c => c._id));
  } catch (err) {
    console.warn("[recommend] 便利贴计数失败:", err);
  }
  cats.forEach(c => { c.notes = tally.get(c._id) || 0; });
  return cats;
}

function scoreOf(cat, ctx) {
  const w = ctx.weights;
  const dFresh = daysSince(cat.mphoto);
  const dNew = daysSince(cat.create_time);

  // 新照片：3 天内满分，21 天线性归零
  const fresh = dFresh === null ? 0 : clamp01(1 - Math.max(0, dFresh - 3) / 18);
  // 新来的猫：45 天归零
  const newCat = dNew === null ? 0 : clamp01(1 - dNew / 45);
  // 热度：与首页卡片 / 详情页同一个公式（人气 + 内容分 × 时间衰减），800 封顶做归一化
  const pop = clamp01(hotScore.computeHot(cat, ctx.hotRules) / 800);
  // 便利贴：15 张封顶
  const notes = clamp01((cat.notes || 0) / 15);
  // 亲和：同校区 > 已关注猫的关系猫 > 基础值
  const affinity = ctx.campus && cat.campus === ctx.campus
    ? 1
    : ctx.relationIds.has(cat._id) ? 0.9 : 0.3;

  const parts = { fresh, newCat, pop, notes, affinity };
  let score = 0;
  Object.keys(parts).forEach(key => { score += (w[key] || 0) * parts[key]; });
  // 轻微随机：同样好的一批猫每次刷新顺序略有不同
  score *= 1 + (Math.random() * 0.12 - 0.06);

  return { score, parts, dFresh, dNew };
}

const REASON_ORDER = ["fresh", "newCat", "notes", "pop", "affinity"];

// 取加权贡献最大的维度作为推荐理由，让用户知道「为什么推荐它」。
// 卡片很窄，理由写成「图标 + 短词」：相机=新照片，星=新来的，便签=便利贴数，火=人气，定位=所在校区。
function reasonOf(cat, scored, ctx) {
  if (cat.to_star) {
    return { text: "已去喵星 · 记得它" };
  }
  let best = null;
  REASON_ORDER.forEach(key => {
    const weighted = (ctx.weights[key] || 0) * (scored.parts[key] || 0);
    if (!best || weighted > best.weighted + 1e-6) best = { key, weighted };
  });
  if (!best || best.weighted <= 0.01) {
    return campusReason(cat);
  }
  switch (best.key) {
    case "fresh": {
      // 按整天向下取，与动态里的「x 天前」（formatShortDate）同一口径
      const d = Math.max(0, Math.floor(scored.dFresh || 0));
      return { icon: "icon-camera", text: d <= 0 ? "今天" : `${d} 天前` };
    }
    case "newCat": {
      const d = Math.max(0, Math.round(scored.dNew || 0));
      return { icon: "icon-star", text: d <= 7 ? "新来的" : `建档 ${d} 天` };
    }
    case "notes":
      return { icon: "icon-checklist", text: `${cat.notes || 0}` };
    case "pop":
      return { icon: "icon-fire", text: `${hotScore.computeHot(cat, ctx.hotRules)}` };
    default:
      return campusReason(cat);
  }
}

// 校区理由：定位图标 + 猫所在的校区名，只陈述猫在哪，不说「同校」（冷启动用户没有主校区）。
// 猫没填校区时不出图标，只写「推荐」
function campusReason(cat) {
  return cat.campus ? { icon: "icon-map-pin", text: cat.campus } : { icon: "", text: "推荐" };
}

// 多样性：同一校区先按 2 只上限选；凑不满再放宽到 3 只，仍不够才完全不限。
// 分档放宽是为了「既不被单一校区刷屏，也不至于一屏只有两三张卡」。
function pickWithDiversity(items, limit) {
  const picked = [];
  const campusCount = {};
  const capPasses = [2, 3, Infinity];

  for (const cap of capPasses) {
    if (picked.length >= limit) break;
    for (const item of items) {
      if (picked.length >= limit) break;
      if (picked.indexOf(item) >= 0) continue;
      const key = item.cat.campus || "未知校区";
      if ((campusCount[key] || 0) >= cap) continue;
      campusCount[key] = (campusCount[key] || 0) + 1;
      picked.push(item);
    }
  }
  return picked;
}

// ── 曝光记录：「换一批」要真的换 ─────────────────────────────────────
// 存成先进先出的数组（旧记录从头部挤出去），而不是打一个布尔标记：
// 前者能保证连续几次「换一批」出的都是这段时间没见过的；后者在池子里凑不满一屏时
// 只能整表清空重来，结果第 4 次就把第 1 次那批原样端回来——这正是之前「一直在重复」的手感来源。
function readShown() {
  const raw = wx.getStorageSync(SHOWN_KEY);
  if (!raw || !raw.t || Date.now() - raw.t > SHOWN_TTL) return [];
  return Array.isArray(raw.ids) ? raw.ids : [];
}

function rememberShown(ids) {
  const prev = readShown().filter(id => ids.indexOf(id) === -1);
  const next = prev.concat(ids).slice(-SHOWN_MAX);
  try {
    wx.setStorageSync(SHOWN_KEY, { t: Date.now(), ids: next });
  } catch (err) {
    console.warn("[recommend] 记录曝光失败:", err);
  }
}

// ── 同一批结果要稳得住 ───────────────────────────────────────────────
// 每次进页面都重新抽签，会让人觉得「没点刷新它自己就变了」。
// 所以把本次选中的猫连同签名（关注列表 + 校区 + 条数）缓存起来：
// 期间进出自如都是同一批，只有点「换一批」或下拉刷新才重新抽。
function pickSignature(followedIds, campus, limit) {
  return [limit, campus, Array.from(followedIds).sort().join(",")].join("|");
}

function readPick(sig) {
  const raw = wx.getStorageSync(PICK_KEY);
  if (!raw || !raw.t || Date.now() - raw.t > PICK_TTL || raw.sig !== sig) return null;
  return Array.isArray(raw.ids) && raw.ids.length ? raw.ids : null;
}

function savePick(sig, ids) {
  try {
    wx.setStorageSync(PICK_KEY, { t: Date.now(), sig, ids });
  } catch (err) {
    console.warn("[recommend] 缓存本批推荐失败:", err);
  }
}

// 排除最近展示过的猫；剩下的不够一屏时，只把「最早记住的那几条」放回候选，
// 而不是整表清空——清空会让下一次「换一批」又回到上一次那批
function excludeRecent(items, limit) {
  const shown = readShown();
  if (!shown.length) return items;
  const fresh = items.filter(item => shown.indexOf(item.cat._id) === -1);
  if (fresh.length >= limit) return fresh;
  const recent = shown.slice(-Math.max(limit * 2, 6));
  const loose = items.filter(item => recent.indexOf(item.cat._id) === -1);
  return loose.length >= limit ? loose : items;
}

// 从「够好的前一段」里按权重抽取，而不是永远取分数最高的那几只：
// 排名越靠前权重越高（第一名比第十名更常出现），但每一只都有机会上场。
// 只在前 limit*3 名里抽，避免为了新鲜感推出明显不合适的猫。
function pickWeighted(items, count) {
  const pool = items.slice();
  const picked = [];
  while (picked.length < count && pool.length) {
    const total = pool.reduce((sum, item, i) => sum + Math.pow(0.82, i), 0);
    let r = Math.random() * total;
    let hit = pool.length - 1;
    for (let i = 0; i < pool.length; i++) {
      r -= Math.pow(0.82, i);
      if (r <= 0) { hit = i; break; }
    }
    picked.push(pool[hit]);
    pool.splice(hit, 1);
  }
  return picked;
}

// 候选池缓存 10 分钟：进去一次查 4 次 cat + 若干批 comment，
// 「换一批」只是换选法，不再打库
async function loadPool(force) {
  if (!force) {
    const cached = wx.getStorageSync(POOL_KEY);
    if (cached && cached.t && Date.now() - cached.t < POOL_TTL && Array.isArray(cached.list)) {
      return cached.list;
    }
  }

  const pool = await fetchPool();
  // 整池都补便利贴数，缓存复用时「换一批」也不会出现该维度恒为 0 的猫
  await fillNotes(pool);

  try {
    wx.setStorageSync(POOL_KEY, { t: Date.now(), list: pool });
  } catch (err) {
    console.warn("[recommend] 缓存候选池失败:", err);
  }
  return pool;
}

/**
 * 取推荐关注的猫
 * @param {Object} options
 * @param {string[]} options.followedIds 已关注的猫，会被排除
 * @param {string} options.campus 用户主要活动校区（取自已关注猫）
 * @param {string[]} options.relationIds 已关注猫的关系猫 id
 * @param {number} options.limit 返回条数，默认 6
 * @param {boolean} options.rotate 「换一批」：排除最近展示过的，重新抽一批
 * @param {boolean} options.force 忽略候选池缓存重新拉取（下拉刷新）
 * @returns {Promise<Array>} [{_id,name,campus,area,to_star,avatar,reasonIcon,reasonText,followed}]
 */
async function getRecommendedCats(options = {}) {
  const limit = options.limit || 6;
  const followedIds = new Set(normalizeIds(options.followedIds));
  const relationIds = new Set(normalizeIds(options.relationIds));
  const ctx = {
    campus: options.campus || "",
    relationIds,
    weights: followedIds.size === 0 ? WEIGHTS_COLD : WEIGHTS_WARM,
    // 热度权重跟首页/详情页同源，管理端改过才需要单独读一次（getGlobalSettings 自带缓存）
    hotRules: await loadHotRules(),
  };

  const pool = await loadPool(!!options.force);
  const sig = pickSignature(followedIds, ctx.campus, limit);

  const ranked = pool
    // 兜底再过滤一次：旧缓存或边界数据里可能还留着超一年没新照片的猫
    .filter(cat => !followedIds.has(cat._id) && !isDormant(cat))
    .map(cat => ({ cat, ...scoreOf(cat, ctx) }))
    .sort((a, b) => b.score - a.score);

  if (!ranked.length) return [];

  // 被动进入页面：优先复用上一次抽到的这一批
  let picked = null;
  if (!options.force && !options.rotate) {
    const ids = readPick(sig);
    if (ids) {
      const byId = new Map(ranked.map(item => [item.cat._id, item]));
      const hit = ids.map(id => byId.get(id)).filter(Boolean);
      // 缓存的猫可能刚被关注、或已掉出候选池，凑不满就当作没有缓存
      if (hit.length === ids.length) picked = hit;
    }
  }

  if (!picked) {
    const candidates = (options.force || options.rotate) ? excludeRecent(ranked, limit) : ranked;
    // 已去喵星的猫固定 1 个位置、永远排在最后
    const normal = candidates.filter(item => !item.cat.to_star);
    const star = candidates.filter(item => item.cat.to_star);
    const starSlot = star.length ? 1 : 0;
    const wantNormal = Math.max(limit - starSlot, 0);
    // 只在前 wantNormal*3 名里抽签：池子小时按实际条数收窄
    const windowSize = Math.min(normal.length, Math.max(wantNormal, 1) * 3);
    const shuffled = pickWeighted(normal.slice(0, windowSize), windowSize);
    // 抽完再按校区分档收敛（每校区先最多 2 只），保持原先的多样性口径
    picked = pickWithDiversity(shuffled, wantNormal).concat(star.slice(0, starSlot));
    if (!picked.length) return [];
    savePick(sig, picked.map(item => item.cat._id));
  }

  rememberShown(picked.map(item => item.cat._id));

  const avatars = await getAvatar(picked.map(item => item.cat._id));
  return picked.map((item, index) => {
    const cat = item.cat;
    const reason = reasonOf(cat, item, ctx);
    return {
      _id: cat._id,
      name: cat.name || "未知猫猫",
      campus: cat.campus || "",
      area: cat.area || "",
      to_star: !!cat.to_star,
      avatar: avatars[index] || null,
      reasonIcon: reason.icon,
      reasonText: reason.text,
      followed: false,
    };
  });
}

// 从已关注的猫里取主要校区（同校区出现次数最多的那个）
function getMajorCampus(followCatsList) {
  const count = {};
  (followCatsList || []).forEach(cat => {
    if (!cat || !cat.campus) return;
    count[cat.campus] = (count[cat.campus] || 0) + 1;
  });
  let major = "";
  let max = 0;
  Object.keys(count).forEach(campus => {
    if (count[campus] > max) {
      max = count[campus];
      major = campus;
    }
  });
  return major;
}

// 已关注猫的关系猫 id（relations: [{cat_id, type, alias}]）
function getRelationIds(followCatsList) {
  const ids = [];
  (followCatsList || []).forEach(cat => {
    if (!cat || !Array.isArray(cat.relations)) return;
    cat.relations.forEach(rel => {
      if (rel && rel.cat_id) ids.push(rel.cat_id);
    });
  });
  return Array.from(new Set(ids));
}

export {
  getRecommendedCats,
  getMajorCampus,
  getRelationIds,
};
