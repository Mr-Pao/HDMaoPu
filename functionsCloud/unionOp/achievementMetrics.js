// 68 枚「我的拾光册」成就的统计项注册表（猫谱口径，规格 §4.2）。
// 每个 metric 实现 count(db, openid, user) 返回当前数值（服务端权威统计）。
//
// 设计原则：
// - 全部在服务端统计，不信任客户端。
// - 只复用猫谱真实存在的集合：photo / comment / inter / cat / user / newCatApply /
//   adoption / detective / rating / achievement_certifications / userBadgeState。
// - 按「至少」口径统计；对象型 minimum（likes / colours / guardian / season）由上层逐子条件判断。
// - 事件驱动增量：上层按 metric 只检查相关成就，避免全量扫描。
// - 任一子查询失败只记日志并按空结果继续，不让整次判定抛错。

const { createHash } = require('crypto');
const { findAll } = require('./achievementRules');

const TZ_OFFSET_MS = 8 * 60 * 60 * 1000;
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;
const CAT_BATCH = 100;
const ITEM_BATCH = 100;

// —— 日期兼容 ——
// create_date 可能是 Date / ISO 字符串 / 时间戳 / MongoDB Extended JSON 的 { $date: ISO }
function toMs(value) {
  if (value === undefined || value === null) return NaN;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  if (typeof value === 'object' && value.$date) return new Date(value.$date).getTime();
  return new Date(value).getTime();
}

// 兼容写法：返回 Date 或 null
function toDate(value) {
  const t = toMs(value);
  return Number.isFinite(t) ? new Date(t) : null;
}

// 北京时间日期 YYYY-MM-DD；无效返回 ''
function beijingDay(date) {
  const t = toMs(date);
  if (!Number.isFinite(t)) return '';
  return new Date(t + TZ_OFFSET_MS).toISOString().slice(0, 10);
}

// 北京时间小时 0-23（用于夜间判定）
function beijingHour(now = Date.now()) {
  return new Date(now + TZ_OFFSET_MS).getUTCHours();
}

// 北京时间月份 1-12；无效返回 0
function beijingMonth(date) {
  const t = toMs(date);
  if (!Number.isFinite(t)) return 0;
  return new Date(t + TZ_OFFSET_MS).getUTCMonth() + 1;
}

// —— 通用查询 ——
async function safeFind(db, name, query, options) {
  try {
    return await findAll(db.collection(name), query, options || {});
  } catch (e) {
    console.warn('[achievementMetrics] find failed', name, e && e.message);
    return [];
  }
}

async function safeCount(db, name, query) {
  try {
    const { result } = await db.collection(name).count(query);
    return Number(result) || 0;
  } catch (e) {
    console.warn('[achievementMetrics] count failed', name, e && e.message);
    return 0;
  }
}

// 通用：统计某集合满足 query 的记录数 / 去重字段数
async function countRecords(db, collection, query, { distinct } = {}) {
  const rows = await safeFind(db, collection, query, distinct ? { projection: { [distinct]: 1 } } : {});
  if (!distinct) return rows.length;
  return new Set(rows.map(r => r[distinct]).filter(Boolean)).size;
}

// 便利贴「曾过审」口径：与 achievementRules.METRICS.comment 的 $or 完全一致
const COMMENT_APPROVED_OR = [
  { approvedOnce: true },
  { review_action: 'pass' },
  { needVerify: { $ne: true }, deleted: { $ne: true }, review_action: { $ne: 'delete' } },
];

// 过审且未删除的照片：deleted 可能缺省 / true / 1
async function approvedPhotos(db, openid, projection) {
  const rows = await safeFind(db, 'photo', { _openid: openid, verified: true, deleted: { $ne: true } },
    { projection: Object.assign({ deleted: 1 }, projection || {}) });
  return rows.filter(r => r && r.deleted !== 1);
}

// 用户当前关注列表（followCats 存 cat._id）
function followList(user) {
  return Array.isArray(user?.followCats) ? [...new Set(user.followCats.filter(id => typeof id === 'string' && id))] : [];
}

// 猫是否「在校猫」（未领养、未去星星、未删除）
function isCampusCat(cat) {
  return cat && +cat.adopt !== 1 && +cat.to_star !== 1 && !cat.deleted;
}

// 花色归一：与 index.js 的 COLOUR_CANON / COLOUR_ALIAS 保持同一套口径
// （index.js 依赖本模块所在链路，不能在云函数里反向 require，故在此镜像一份；
//  新增花色写法时两处需同步，backend-selftest 会比对两边是否一致）
const COLOUR_CANON = ['黑', '白', '橘', '蓝', '狸花', '三花', '奶牛', '布偶', '暹罗', '无毛', '银渐层'];
const COLOUR_ALIAS = {
  '黑': '黑', '黑猫': '黑', '纯黑': '黑', '全黑': '黑', '黑色': '黑',
  '白': '白', '白猫': '白', '纯白': '白', '全白': '白', '白色': '白',
  '橘': '橘', '橘猫': '橘', '大橘': '橘', '大橘猫': '橘', '橘白': '橘', '橘子': '橘',
  '橘黄': '橘', '橙': '橘', '橙猫': '橘', '黄': '橘',
  '蓝': '蓝', '蓝猫': '蓝', '英短蓝': '蓝', '蓝灰': '蓝', '灰': '蓝', '灰猫': '蓝',
  '狸花': '狸花', '狸花猫': '狸花', '虎斑': '狸花', '狸花加白': '狸花', '虎斑加白': '狸花',
  '棕虎斑': '狸花', '狸白': '狸花',
  '三花': '三花', '三花猫': '三花',
  '玳瑁': '三花', '玳瑁猫': '三花', '玳瑁白': '三花',
  '奶牛': '奶牛', '奶牛猫': '奶牛', '黑白': '奶牛', '黑白花': '奶牛', '燕尾服': '奶牛',
  '布偶': '布偶', '布偶猫': '布偶',
  '暹罗': '暹罗', '暹罗猫': '暹罗', '重点色': '暹罗',
  '无毛': '无毛', '无毛猫': '无毛', '斯芬克斯': '无毛',
  '银渐层': '银渐层', '银虎斑': '银渐层', '渐层': '银渐层', '银渐层猫': '银渐层',
  '': '',
};

function canonColour(cat) {
  const raw = String(cat && cat.colour != null ? cat.colour : '').trim();
  if (Object.prototype.hasOwnProperty.call(COLOUR_ALIAS, raw)) return COLOUR_ALIAS[raw];
  return '';
}

// 分批按 _id $in 查猫（每批 100），返回存在的猫文档
async function loadCats(db, ids) {
  const cats = [];
  for (let i = 0; i < ids.length; i += CAT_BATCH) {
    const chunk = ids.slice(i, i + CAT_BATCH);
    const rows = await safeFind(db, 'cat', { _id: { $in: chunk } }, { projection: { colour: 1, colourDetail: 1 } });
    cats.push(...rows);
  }
  return cats;
}

// —— 活跃状态（userBadgeState）——
// _id = sha256(openid).slice(0, 32)，与 achievementV2.stateFor 同一份文档
function badgeStateId(openid) {
  return createHash('sha256').update(String(openid || '')).digest('hex').slice(0, 32);
}

async function readState(db, openid) {
  try {
    const { result } = await db.collection('userBadgeState').findOne({ _id: badgeStateId(openid) });
    return result || null;
  } catch (e) {
    return null;
  }
}

// 主动互动日期集合：过审照片 / 过审便利贴 / 本人发出的点赞 / 本人提交的新猫上报
async function interactionDaySet(db, openid) {
  const days = new Set();
  const add = rows => (rows || []).forEach(r => { const d = beijingDay(r && r.create_date); if (d) days.add(d); });
  const [photos, comments, likes, applies] = await Promise.all([
    approvedPhotos(db, openid, { create_date: 1 }),
    safeFind(db, 'comment', { _openid: openid, $or: COMMENT_APPROVED_OR }, { projection: { create_date: 1 } }),
    safeFind(db, 'inter', { type: 10000, $or: [{ _openid: openid }, { uid: openid }] }, { projection: { create_date: 1 } }),
    safeFind(db, 'newCatApply', { _openid: openid }, { projection: { create_date: 1 } }),
  ]);
  add(photos);
  add(comments);
  add(likes);
  add(applies);
  return days;
}

// 本人内容（photo / comment / cat）的 _id 列表，供「收到的点赞」统计
async function myItemIds(db, openid) {
  const [photos, comments, cats] = await Promise.all([
    safeFind(db, 'photo', { _openid: openid }, { projection: { _id: 1 } }),
    safeFind(db, 'comment', { _openid: openid }, { projection: { _id: 1 } }),
    safeFind(db, 'cat', { _openid: openid }, { projection: { _id: 1 } }),
  ]);
  return [...new Set([...photos, ...comments, ...cats].map(r => r && r._id).filter(Boolean))];
}

// 最早互动时间（ms）：photo / comment / inter / newCatApply / adoption 各自最早 create_date 取最小，
// 兜底 userBadgeState.firstSeen。无任何记录返回 null。
async function earliestInteractionMs(db, openid, state) {
  const queries = [
    ['photo', { _openid: openid }],
    ['comment', { _openid: openid }],
    ['inter', { $or: [{ _openid: openid }, { uid: openid }] }],
    ['newCatApply', { _openid: openid }],
    ['adoption', { applicant_openid: openid }],
  ];
  let min = Infinity;
  for (const [name, cond] of queries) {
    try {
      // 多取几条再挑有效值：create_date 缺省的历史脏数据在升序排序里可能排在最前，
      // 只取 1 条会把「没有日期的那条」当成最早记录而误判为无记录。
      const { result } = await db.collection(name).find(cond, { sort: { create_date: 1 }, limit: 5, projection: { create_date: 1 } });
      (result || []).forEach(row => {
        const t = toMs(row && row.create_date);
        if (Number.isFinite(t) && t < min) min = t;
      });
    } catch (e) {
      // 集合尚不存在等：跳过
    }
  }
  if (!Number.isFinite(min)) {
    const doc = state === undefined ? await readState(db, openid) : state;
    const t = toMs(doc && doc.firstSeen);
    if (Number.isFinite(t)) min = t;
  }
  return Number.isFinite(min) ? min : null;
}

const METRICS = {
  // 01 初来乍到：主动有效互动累计不同日期数（北京时间日去重）
  interaction_days: {
    label: '互动天数',
    async count(db, openid) {
      return (await interactionDaySet(db, openid)).size;
    },
  },

  // 02 猫谱观察家：浏览过的不同猫数（user.viewedCats）
  unique_residents: {
    label: '浏览猫猫',
    async count(db, openid, user) {
      return new Set((user?.viewedCats || []).filter(Boolean)).size;
    },
  },

  // 03 拾光摄影师：审核通过且未删除的照片数
  photos: {
    label: '过审照片',
    async count(db, openid) {
      return (await approvedPhotos(db, openid, { _id: 1 })).length;
    },
  },

  // 04 猫猫收藏家：当前关注（收藏）的不同猫数
  favorites: {
    label: '关注猫猫',
    async count(db, openid, user) {
      return followList(user).length;
    },
  },

  // 05 猫谱播报员：有效便利贴数（发出且曾过审，软删不扣）
  posts: {
    label: '过审便利贴',
    async count(db, openid) {
      return safeCount(db, 'comment', { _openid: openid, $or: COMMENT_APPROVED_OR });
    },
  },

  // 06 人气猫友：本人内容收到的他人点赞（按 点赞人×内容 去重）；另算去重 liker 数
  likes: {
    label: '收到点赞',
    async count(db, openid) {
      const ids = await myItemIds(db, openid);
      const pairs = new Set();
      const likers = new Set();
      for (let i = 0; i < ids.length; i += ITEM_BATCH) {
        const chunk = ids.slice(i, i + ITEM_BATCH);
        const votes = await safeFind(db, 'inter', { item_id: { $in: chunk }, type: 10000 }, { projection: { _openid: 1, uid: 1, item_id: 1 } });
        votes.forEach(v => {
          const liker = v.uid || v._openid;
          if (!liker || liker === openid) return; // 排除本人
          pairs.add(`${liker}|${v.item_id}`);
          likers.add(liker);
        });
      }
      return { likes: pairs.size, unique_likers: likers.size };
    },
  },

  // 07 识猫侦探：破案次数（detective 集合 kind:'run' + status:'solved'）
  identifications: {
    label: '侦探破案',
    async count(db, openid) {
      return safeCount(db, 'detective', { kind: 'run', openid, status: 'solved' });
    },
  },

  // 08 四季陪伴：返回每张过审照片的北京时间月份数组（1-12），活跃天数由上层用 state.days 判定
  season: {
    label: '四季陪伴',
    async count(db, openid) {
      const photos = await approvedPhotos(db, openid, { create_date: 1 });
      return photos.map(p => beijingMonth(p.create_date)).filter(m => m >= 1);
    },
  },

  // 09 猫谱守望者：提交新猫上报的总次数（任意 state）
  tasks: {
    label: '新猫上报',
    async count(db, openid) {
      return safeCount(db, 'newCatApply', { _openid: openid });
    },
  },

  // 10 猫谱档案员：上报新猫 / 补档获采纳的次数（state:'approved'）
  adoptions_of_edits: {
    label: '档案采纳',
    async count(db, openid) {
      return safeCount(db, 'newCatApply', { _openid: openid, state: 'approved' });
    },
  },

  // 11 猫谱信使：送出的点赞数（本人发出的 inter type=10000）
  comments: {
    label: '送出点赞',
    async count(db, openid) {
      return safeCount(db, 'inter', { type: 10000, $or: [{ _openid: openid }, { uid: openid }] });
    },
  },

  // 12 猫谱探险家：拍过过审照片的不同猫数（去重 cat_id）
  photographed_cats: {
    label: '拍过的猫',
    async count(db, openid) {
      const photos = await approvedPhotos(db, openid, { cat_id: 1 });
      return new Set(photos.map(p => p.cat_id).filter(Boolean)).size;
    },
  },

  // 13 猫谱常驻民：累计活跃不同日期数 = state.days ∪ 主动互动日期
  active_days: {
    label: '活跃天数',
    async count(db, openid) {
      const state = await readState(db, openid);
      const days = new Set((state?.days || []).filter(Boolean));
      (await interactionDaySet(db, openid)).forEach(d => days.add(d));
      return days.size;
    },
  },

  // 14 奇遇·夜猫子：深夜（北京时间 0-5 点）活跃的不同日期数
  night_days: {
    label: '夜行天数',
    async count(db, openid) {
      const state = await readState(db, openid);
      return new Set((state?.nightDays || []).filter(Boolean)).size;
    },
  },

  // 14 奇遇·橘子批发商：关注里花色为橘的猫数
  orange: {
    label: '橘猫关注',
    async count(db, openid, user) {
      const follows = followList(user);
      if (!follows.length) return 0;
      const cats = await loadCats(db, follows);
      return cats.filter(c => canonColour(c) === '橘' || /橘|桔/.test(String(c.colourDetail || ''))).length;
    },
  },

  // 14 奇遇·黑猫俱乐部：关注里花色为黑的猫数
  black: {
    label: '黑猫关注',
    async count(db, openid, user) {
      const follows = followList(user);
      if (!follows.length) return 0;
      const cats = await loadCats(db, follows);
      return cats.filter(c => canonColour(c) === '黑').length;
    },
  },

  // 14 奇遇·三花收藏家：关注里花色为三花的猫数
  calico: {
    label: '三花关注',
    async count(db, openid, user) {
      const follows = followList(user);
      if (!follows.length) return 0;
      const cats = await loadCats(db, follows);
      return cats.filter(c => canonColour(c) === '三花' || /^三花/.test(String(c.colourDetail || '').trim())).length;
    },
  },

  // 14 奇遇·花色双全：关注猫数 + 归一花色种类数（返回 { cats, colours }）
  colours: {
    label: '花色收集',
    async count(db, openid, user) {
      const follows = followList(user);
      if (!follows.length) return { cats: 0, colours: 0 };
      const cats = await loadCats(db, follows);
      const kinds = new Set();
      cats.forEach(c => { const k = canonColour(c); if (k) kinds.add(k); });
      return { cats: cats.length, colours: kinds.size };
    },
  },

  // 14 奇遇·念念不忘：同一只猫被查看的不同日期数最大值（state.visits）
  same_resident_days: {
    label: '常看同一只',
    async count(db, openid) {
      const state = await readState(db, openid);
      const visits = state?.visits || {};
      let max = 0;
      Object.values(visits).forEach(dates => {
        if (Array.isArray(dates)) max = Math.max(max, new Set(dates.filter(Boolean)).size);
      });
      return max;
    },
  },

  // 14 奇遇·封面摄影师：被设为封面/精选的过审照片数（best:true）
  cover_photos: {
    label: '封面照片',
    async count(db, openid) {
      const photos = await approvedPhotos(db, openid, { best: 1 });
      return photos.filter(p => p.best === true).length;
    },
  },

  // 14 奇遇·四季如约：集齐第 08 系列四枚（上层 checkDef 特殊判定，这里返回 0）
  seasons: {
    label: '四季如约',
    async count() {
      return 0;
    },
  },

  // 15 星光·初代猫友：最早互动时间 ms（上层按截止时间判定；无记录返回 null）
  launch_registration: {
    label: '最早足迹',
    async count(db, openid) {
      return earliestInteractionMs(db, openid);
    },
  },

  // 15 星光·猫谱建设者：管理员认证（achievement_certifications type:'builder'）
  builder: {
    label: '建设者认证',
    async count(db, openid) {
      return safeCount(db, 'achievement_certifications', { openid, type: 'builder' });
    },
  },

  // 15 星光·新猫发现者：首次上报新猫获收录（state:'approved' ≥1）
  new_resident: {
    label: '新猫收录',
    async count(db, openid) {
      return safeCount(db, 'newCatApply', { _openid: openid, state: 'approved' });
    },
  },

  // 15 星光·猫谱评鉴官：给不同猫打分的数量（去重 cat_id）
  rating_judge: {
    label: '打分猫数',
    async count(db, openid) {
      const rows = await safeFind(db, 'rating', { _openid: openid }, { projection: { cat_id: 1 } });
      return new Set(rows.map(r => r.cat_id).filter(Boolean)).size;
    },
  },

  // 15 星光·临时家长：提交过领养申请（任意状态）≥1
  foster: {
    label: '领养申请',
    async count(db, openid) {
      return safeCount(db, 'adoption', { applicant_openid: openid });
    },
  },

  // 15 星光·从此有家：领养申请通过（status:'approved'）≥1
  adoption: {
    label: '领养通过',
    async count(db, openid) {
      return safeCount(db, 'adoption', { applicant_openid: openid, status: 'approved' });
    },
  },

  // 15 星光·青春留影：陪伴满 1 年（最早互动时间 ms，上层按距今 ≥365 天判定）
  graduation: {
    label: '陪伴时长',
    async count(db, openid) {
      return earliestInteractionMs(db, openid);
    },
  },

  // 15 星光·猫谱守护者：{ years, tasks, certified }
  guardian: {
    label: '守护认证',
    async count(db, openid) {
      const [earliest, tasks, certs] = await Promise.all([
        earliestInteractionMs(db, openid),
        safeCount(db, 'newCatApply', { _openid: openid }),
        safeCount(db, 'achievement_certifications', { openid, type: 'guardian' }),
      ]);
      const years = Number.isFinite(earliest) ? Math.max(0, Math.floor((Date.now() - earliest) / YEAR_MS)) : 0;
      return { years, tasks, certified: certs > 0 };
    },
  },
};

function metricsMeta() {
  return Object.fromEntries(Object.entries(METRICS).map(([key, { count, ...meta }]) => [key, meta]));
}

// 校验 metric 是否注册
function hasMetric(metric) {
  return Boolean(METRICS[metric]);
}

// 各 metric 的数值单位（用于「我的记录」与「获得条件」阈值对照）
const UNITS = {
  interaction_days: '天',
  unique_residents: '只',
  photos: '张',
  favorites: '只',
  posts: '张',
  likes: '个',
  identifications: '次',
  season: '',
  tasks: '次',
  adoptions_of_edits: '次',
  comments: '个',
  photographed_cats: '只',
  active_days: '天',
  night_days: '天',
  orange: '只',
  black: '只',
  calico: '只',
  colours: '',
  same_resident_days: '天',
  cover_photos: '张',
  seasons: '',
  launch_registration: '',
  builder: '',
  new_resident: '只',
  rating_judge: '只',
  foster: '次',
  adoption: '次',
  graduation: '',
  guardian: '',
};

function unitOf(metric) {
  return UNITS[metric] || '';
}

// 收藏类（可下降）指标：获得后可能因取消关注而减少，详情展示「获得时记录」为主、当前值为辅。
const DECAYING_METRICS = new Set(['favorites', 'orange', 'black', 'calico', 'colours']);

function isDecaying(metric) {
  return DECAYING_METRICS.has(metric);
}

// 数值归一：对象型多条件返回 null（由上层按子条件描述），数字返回整数。
function numOf(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'object') return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.floor(n) : null;
}

// 生成「我的记录」文案（猫谱口径）。value 为当前 metric 值（数字 / 对象 / 数组 / 时间戳）。
// 返回 { text, value, unit, hasValue }；hasValue=false 表示无可靠数值（不虚构）。
function describeRecord(metric, value) {
  const unit = unitOf(metric);
  const n = numOf(value);
  const empty = { text: '', value: null, unit, hasValue: false };
  const scalar = text => (n === null ? empty : { text, value: n, unit, hasValue: true });

  switch (metric) {
    case 'interaction_days': return scalar(`已在 ${n} 个不同日期主动互动`);
    case 'unique_residents': return scalar(`已浏览过 ${n} 只不同的猫猫`);
    case 'photos': return scalar(`已上传 ${n} 张过审照片`);
    case 'favorites': return scalar(`当前关注 ${n} 只不同的猫猫`);
    case 'posts': return scalar(`已发出 ${n} 张过审便利贴`);
    case 'likes': {
      if (value && typeof value === 'object') {
        const likes = numOf(value.likes);
        const likers = numOf(value.unique_likers);
        if (likes === null) return empty;
        const tail = likers === null ? '' : `，来自 ${likers} 位猫友`;
        return { text: `已收到 ${likes} 个点赞${tail}`, value: likes, unit, hasValue: true };
      }
      return scalar(`已收到 ${n} 个点赞`);
    }
    case 'identifications': return scalar(`已在识猫侦探里破案 ${n} 次`);
    case 'tasks': return scalar(`已提交 ${n} 次新猫上报`);
    case 'adoptions_of_edits': return scalar(`新猫上报已获采纳 ${n} 次`);
    case 'comments': return scalar(`已送出 ${n} 个点赞`);
    case 'photographed_cats': return scalar(`已为 ${n} 只不同的猫猫拍下过审照片`);
    case 'active_days': return scalar(`已在 ${n} 个不同日期来过猫谱`);
    case 'night_days': return scalar(`已在深夜活跃 ${n} 个不同日期`);
    case 'orange': return scalar(`当前关注 ${n} 只橘猫`);
    case 'black': return scalar(`当前关注 ${n} 只黑猫`);
    case 'calico': return scalar(`当前关注 ${n} 只三花猫`);
    case 'colours': {
      if (!value || typeof value !== 'object') return empty;
      const cats = numOf(value.cats);
      const kinds = numOf(value.colours);
      if (cats === null || kinds === null) return empty;
      return { text: `当前关注 ${cats} 只猫猫，涵盖 ${kinds} 种花色`, value: null, unit: '', hasValue: true };
    }
    case 'same_resident_days': return scalar(`已在 ${n} 个不同日期去看望同一只猫猫`);
    case 'cover_photos': return scalar(`${n} 张照片被选为猫猫封面`);
    case 'seasons': return scalar(`已集齐「四季陪伴」系列 ${n} 枚徽章`);
    case 'season': {
      if (!Array.isArray(value)) return empty;
      const count = value.length;
      return { text: `已拍下 ${count} 张过审照片`, value: count, unit: '张', hasValue: true };
    }
    case 'launch_registration': {
      const day = n === null ? '' : beijingDay(n);
      if (!day) return empty;
      return { text: `最早互动足迹留在 ${day}`, value: n, unit: '', hasValue: true };
    }
    case 'builder':
      if (n === null) return empty;
      return { text: n > 0 ? '已完成猫谱建设者认证' : '尚未完成猫谱建设者认证', value: n, unit, hasValue: n > 0 };
    case 'new_resident': return scalar(`已上报并收录 ${n} 只新猫`);
    case 'rating_judge': return scalar(`已为 ${n} 只猫猫的档案打过分`);
    case 'foster': return scalar(`已提交 ${n} 次领养申请`);
    case 'adoption': return scalar(`已通过 ${n} 次领养申请`);
    case 'graduation': {
      if (n === null) return empty;
      const days = Math.max(0, Math.floor((Date.now() - n) / (24 * 60 * 60 * 1000)));
      return { text: `已陪伴猫谱 ${days} 天`, value: days, unit: '天', hasValue: true };
    }
    case 'guardian': {
      if (!value || typeof value !== 'object') return empty;
      const y = numOf(value.years);
      const t = numOf(value.tasks);
      const parts = [];
      if (y !== null) parts.push(`陪伴 ${y} 年`);
      if (t !== null) parts.push(`新猫上报 ${t} 次`);
      if (value.certified === true) parts.push('已通过守护认证');
      if (!parts.length) return empty;
      return { text: parts.join('，'), value: null, unit: '', hasValue: true };
    }
    default: return empty;
  }
}

// —— 后台编辑用：指标元信息与阈值校验 ——
// kind: number=标量阈值；season/likes/colours/guardian=对象型多条件；auto=无需阈值（按时间/集齐判定）
const METRIC_KINDS = {
  season: 'season',
  likes: 'likes',
  colours: 'colours',
  guardian: 'guardian',
  launch_registration: 'auto',
  graduation: 'auto',
};

function metricOptions() {
  return Object.keys(METRICS).map(key => ({
    key,
    label: METRICS[key].label || key,
    unit: UNITS[key] || '',
    kind: METRIC_KINDS[key] || 'number',
  }));
}

function positiveInt(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : NaN;
}

// 校验并规范化后台提交的 minimum；返回 { ok, minimum } 或 { ok:false, error }
function validateMinimum(metric, raw) {
  if (!METRICS[metric]) return { ok: false, error: '无效统计指标' };
  const kind = METRIC_KINDS[metric] || 'number';
  if (kind === 'auto') return { ok: true, minimum: 1 };
  if (kind === 'season') {
    const m = raw && typeof raw === 'object' ? raw : {};
    const months = [...new Set((Array.isArray(m.months) ? m.months : []).map(Number).filter(n => Number.isInteger(n) && n >= 1 && n <= 12))].sort((a, b) => a - b);
    const active_days = positiveInt(m.active_days);
    const photos = positiveInt(m.photos);
    if (!months.length || !Number.isFinite(active_days) || !Number.isFinite(photos)) {
      return { ok: false, error: '四季条件需填写月份（1-12）、活跃天数与照片数' };
    }
    return { ok: true, minimum: { months, active_days, photos } };
  }
  if (kind === 'likes') {
    const m = raw && typeof raw === 'object' ? raw : {};
    const likes = positiveInt(m.likes);
    const unique_likers = positiveInt(m.unique_likers);
    if (!Number.isFinite(likes) || !Number.isFinite(unique_likers)) {
      return { ok: false, error: '需填写收到赞数与点赞人数' };
    }
    return { ok: true, minimum: { likes, unique_likers } };
  }
  if (kind === 'colours') {
    const m = raw && typeof raw === 'object' ? raw : {};
    const cats = positiveInt(m.cats);
    const colours = positiveInt(m.colours);
    if (!Number.isFinite(cats) || !Number.isFinite(colours)) {
      return { ok: false, error: '需填写关注猫数与花色种类数' };
    }
    return { ok: true, minimum: { cats, colours } };
  }
  if (kind === 'guardian') {
    const m = raw && typeof raw === 'object' ? raw : {};
    const years = positiveInt(m.years);
    const tasks = positiveInt(m.tasks);
    if (!Number.isFinite(years) || !Number.isFinite(tasks)) {
      return { ok: false, error: '需填写陪伴年数与新猫上报次数' };
    }
    return { ok: true, minimum: { years, tasks } };
  }
  const n = positiveInt(raw);
  if (!Number.isFinite(n) || n > 1000000) return { ok: false, error: '阈值需为正整数' };
  return { ok: true, minimum: n };
}

module.exports = {
  METRICS,
  metricsMeta,
  hasMetric,
  metricOptions,
  validateMinimum,
  describeRecord,
  unitOf,
  numOf,
  isDecaying,
  DECAYING_METRICS,
  UNITS,
  beijingDay,
  beijingHour,
  beijingMonth,
  toMs,
  toDate,
  countRecords,
  isCampusCat,
  badgeStateId,
  readState,
  COLOUR_CANON,
  COLOUR_ALIAS,
  canonColour,
  earliestInteractionMs,
};
