// 68 枚「我的成就」成就的服务端权威定义（猫谱口径）。
// 数据来源：achievements_68.json（规则表），本文件是其程序化投影，
// 便于云函数直接 require 使用，并统一系列顺序、素材映射与 hidden 语义。
//
// 关键约定：
// - id 与 metric 为逻辑标识；minimum 为「至少」阈值，对象形式表示各子条件均须满足。
// - sheet + position 用于四宫格素材拆分与云端文件绑定，文件名按稳定英文 id 生成。
// - hidden: true 的特殊成就（奇遇收藏家 / 星光纪念馆）在未解锁时不向客户端返回真实名称/条件/进度/资源地址。
// - condition / intro 优先取 achievementConditions / achievementIntros 的猫谱文案，缺失时回退到规则表原文。

const RAW = require('./achievements_68.json');
const { INTROS } = require('./achievementIntros');
const { CONDITIONS } = require('./achievementConditions');

// 15 个系列的展示顺序（规格 §4.1）
const SERIES_ORDER = [
  '初来乍到', '猫谱观察家', '拾光摄影师', '猫猫收藏家', '猫谱播报员',
  '人气猫友', '识猫侦探', '四季陪伴', '猫谱守望者', '猫谱档案员',
  '猫谱信使', '猫谱探险家', '猫谱常驻民', '奇遇收藏家', '星光纪念馆',
];

const SERIES_NO = Object.fromEntries(SERIES_ORDER.map((name, i) => [name, i + 1]));

// 特殊成就：hidden，未解锁时不下发真实信息
const HIDDEN_SERIES = new Set(['奇遇收藏家', '星光纪念馆']);

// 普通系列四阶段等级顺序
const LEVEL_ORDER = ['初识', '熟悉', '资深', '卓越'];

// 素材占位图（奇遇收藏家用神秘占位，星光纪念馆用星形占位）
const PLACEHOLDER_SECRET = 'achievement_placeholder_secret';
const PLACEHOLDER_STAR = 'achievement_placeholder_star';

// —— 成就素材云端地址（猫谱 COS：maopu-1258113633 / ap-guangzhou / static/achievements/）——
// 文件名规则：彩色 badge_{id}.png；灰度 badge_{id}_gray.png（仅普通成就 52 枚）。
// 特殊成就未解锁时用占位图 achievement_placeholder_secret / achievement_placeholder_star。
// 注意必须用虚拟主机域名（bucket.cos.region）：路径式 cos.ap-guangzhou.myqcloud.com/bucket/... 会 403
const ASSET_BASE_URL = 'https://maopu-1258113633.cos.ap-guangzhou.myqcloud.com/static/achievements/';

// 把 assetId（或成就 id）解析为完整云端 URL。
function assetUrl(id, { gray = false, placeholder = '' } = {}) {
  if (placeholder) return `${ASSET_BASE_URL}${placeholder}.png`;
  return `${ASSET_BASE_URL}${id}${gray ? '_gray' : ''}.png`;
}

function positionKey(position) {
  const map = { '左上': 'tl', '右上': 'tr', '左下': 'bl', '右下': 'br' };
  return map[position] || position || '';
}

function levelRank(level) {
  const i = LEVEL_ORDER.indexOf(level);
  return i < 0 ? 0 : i + 1;
}

function buildDefs() {
  const badges = RAW.badges || [];
  return badges.map((b) => {
    const hidden = b.hidden === true || HIDDEN_SERIES.has(b.series);
    const seriesNo = SERIES_NO[b.series] || 99;
    const id = b.id;
    const sheetKey = (b.sheet || '').replace(/\.png$/i, '');
    const posKey = positionKey(b.position);
    const assetId = `${sheetKey}_${posKey}`;
    return {
      id,
      series: b.series,
      seriesNo,
      name: b.name,
      level: b.level || null,
      hidden,
      metric: b.metric,
      minimum: b.minimum,
      // 获得条件：优先使用生活化文案，缺失时回退到规则表描述，保证展示与判定同源
      condition: CONDITIONS[b.id] || b.condition,
      intro: INTROS[b.id] || '',
      sheet: b.sheet || '',
      position: b.position || '',
      assetId,
      image: assetUrl(id),
      imageGray: hidden ? '' : assetUrl(id, { gray: true }),
      placeholder: hidden ? (b.series === '星光纪念馆' ? PLACEHOLDER_STAR : PLACEHOLDER_SECRET) : '',
    };
  }).sort((a, b) => (a.seriesNo - b.seriesNo) || levelRank(a.level) - levelRank(b.level));
}

const DEFS = buildDefs();

// 按 metric 归组的索引：事件驱动判定时只检查相关成就
const BY_METRIC = {};
DEFS.forEach(def => {
  (BY_METRIC[def.metric] = BY_METRIC[def.metric] || []).push(def);
});

// 特殊成就的 metric 集合
const SPECIAL_METRICS = new Set(DEFS.filter(d => d.hidden).map(d => d.metric));

// ===== 后台可编辑：数据库覆盖层（集合 achievement_def_v2）=====
// 默认 68 枚仍以本文件为基线；管理员在后台修改/新增的成就以文档形式存在该集合：
//   _id = 成就 id（badge_XX_YY）
//   覆盖字段：name / series / level / hidden / metric / minimum / condition / intro / image / imageGray
//   deleted: true 表示下架（不再下发、不再判定；已发放记录保留）
//   新增成就（id 不在基线内）整条来自该集合
const OVERRIDE_COLLECTION = 'achievement_def_v2';
const BASE_BY_ID = Object.fromEntries(DEFS.map(d => [d.id, d]));

function isBaseId(id) {
  return Object.prototype.hasOwnProperty.call(BASE_BY_ID, id);
}

function placeholderFor(series, hidden) {
  if (!hidden) return '';
  return series === '星光纪念馆' ? PLACEHOLDER_STAR : PLACEHOLDER_SECRET;
}

function normalizeSeries(series, fallback) {
  return SERIES_ORDER.includes(series) ? series : fallback;
}

function normalizeLevel(level) {
  return LEVEL_ORDER.includes(level) ? level : null;
}

// 统一叫法：后台早期保存的覆盖文案可能还写着「徽章」，下发前统一改为「成就」
function unifyWording(text) {
  return typeof text === 'string' ? text.replace(/成就徽章/g, '成就').replace(/徽章/g, '成就') : text;
}

function applyOverride(base, o) {
  const series = normalizeSeries(o.series, base.series);
  const hidden = o.hidden !== undefined ? !!o.hidden : base.hidden;
  const image = typeof o.image === 'string' && o.image ? o.image : base.image;
  let imageGray = base.imageGray;
  if (hidden) imageGray = '';
  else if (typeof o.imageGray === 'string' && o.imageGray) imageGray = o.imageGray;
  else if (!imageGray && image) imageGray = image;
  return {
    ...base,
    series,
    seriesNo: SERIES_NO[series] || 99,
    name: typeof o.name === 'string' && o.name.trim() ? unifyWording(o.name.trim()) : base.name,
    level: o.level !== undefined ? normalizeLevel(o.level) : base.level,
    hidden,
    metric: typeof o.metric === 'string' && o.metric ? o.metric : base.metric,
    minimum: o.minimum !== undefined && o.minimum !== null ? o.minimum : base.minimum,
    condition: typeof o.condition === 'string' ? unifyWording(o.condition) : base.condition,
    intro: typeof o.intro === 'string' ? unifyWording(o.intro) : base.intro,
    image,
    imageGray,
    placeholder: placeholderFor(series, hidden),
    overridden: true,
  };
}

function buildCustom(o) {
  const series = normalizeSeries(o.series, SERIES_ORDER[0]);
  const hidden = !!o.hidden;
  const image = typeof o.image === 'string' ? o.image : '';
  const imageGray = hidden ? '' : (typeof o.imageGray === 'string' && o.imageGray ? o.imageGray : image);
  return {
    id: o._id,
    series,
    seriesNo: SERIES_NO[series] || 99,
    name: typeof o.name === 'string' && o.name.trim() ? unifyWording(o.name.trim()) : o._id,
    level: normalizeLevel(o.level),
    hidden,
    metric: o.metric,
    minimum: o.minimum,
    condition: typeof o.condition === 'string' ? unifyWording(o.condition) : '',
    intro: typeof o.intro === 'string' ? unifyWording(o.intro) : '',
    sheet: '',
    position: '',
    assetId: o._id,
    image,
    imageGray,
    placeholder: placeholderFor(series, hidden),
    custom: true,
  };
}

// 读取全部后台覆盖/新增记录；集合不存在或读取失败时回退为空（只用基线 68 枚）
async function loadOverrides(db) {
  try {
    const col = db.collection(OVERRIDE_COLLECTION);
    const { result: total } = await col.count({});
    const rows = [];
    while (rows.length < total) {
      const { result } = await col.find({}, { skip: rows.length, limit: 100, sort: { _id: 1 } });
      if (!result || !result.length) break;
      rows.push(...result);
    }
    return rows;
  } catch (e) {
    console.warn('[achievementDefs] load overrides failed', e && e.message);
    return [];
  }
}

function sortDefs(list) {
  return list.sort((a, b) => (a.seriesNo - b.seriesNo)
    || levelRank(a.level) - levelRank(b.level)
    || String(a.id).localeCompare(String(b.id)));
}

function pack(list) {
  const byMetric = {};
  list.forEach(def => {
    (byMetric[def.metric] = byMetric[def.metric] || []).push(def);
  });
  return {
    DEFS: list,
    BY_METRIC: byMetric,
    seriesOrder: SERIES_ORDER,
    totalCount: list.length,
    normalCount: list.filter(d => !d.hidden).length,
    specialCount: list.filter(d => d.hidden).length,
  };
}

// 当前生效的全部成就定义：基线 68 枚 + 数据库覆盖/新增（剔除已下架）
async function loadDefs(db) {
  const overrides = await loadOverrides(db);
  const overrideById = {};
  overrides.forEach(o => { if (o && o._id) overrideById[o._id] = o; });

  const list = [];
  const seen = new Set();
  DEFS.forEach(base => {
    seen.add(base.id);
    const o = overrideById[base.id];
    if (o && o.deleted) return;
    list.push(o ? applyOverride(base, o) : base);
  });
  overrides.forEach(o => {
    if (!o || !o._id || seen.has(o._id) || o.deleted) return;
    list.push(buildCustom(o));
  });
  return pack(sortDefs(list));
}

// 为某系列生成下一个可用成就 id：badge_{系列两位}_{序号两位}
function nextBadgeId(loaded, series) {
  const seriesNo = SERIES_NO[series] || 99;
  const prefix = `badge_${String(seriesNo).padStart(2, '0')}_`;
  let max = 0;
  const allIds = new Set([
    ...DEFS.map(d => d.id),
    ...((loaded && loaded.DEFS) || []).map(d => d.id),
  ]);
  allIds.forEach(id => {
    if (typeof id !== 'string' || !id.startsWith(prefix)) return;
    const n = parseInt(id.slice(prefix.length), 10);
    if (Number.isFinite(n) && n > max) max = n;
  });
  let next = max + 1;
  while (allIds.has(prefix + String(next).padStart(2, '0'))) next += 1;
  return prefix + String(next).padStart(2, '0');
}

module.exports = {
  DEFS,
  BY_METRIC,
  SERIES_ORDER,
  SERIES_NO,
  HIDDEN_SERIES,
  SPECIAL_METRICS,
  LEVEL_ORDER,
  PLACEHOLDER_SECRET,
  PLACEHOLDER_STAR,
  ASSET_BASE_URL,
  OVERRIDE_COLLECTION,
  BASE_BY_ID,
  assetUrl,
  isBaseId,
  loadDefs,
  loadOverrides,
  nextBadgeId,
  totalCount: DEFS.length,
  specialCount: DEFS.filter(d => d.hidden).length,
  normalCount: DEFS.filter(d => !d.hidden).length,
};
