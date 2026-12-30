// 68 枚「我的拾光册」成就的服务端判定、发放、去重与通知（猫谱口径，规格 §5）。
// 针对新体系（achievementDefs + achievementMetrics）独立实现，不复用旧 V1 的发放逻辑。
//
// 数据集合：
// - achievement              已有集合，复用：获得记录 _id = 'b68_' + sha256(openid + '\0' + badgeId).slice(0,40)
//                            （旧 V1 记录 key 不含 badge_ 前缀，互不干扰，本模块只读写 V2 记录）
// - achievement_notifications 待展示/已展示通知 { openid, badgeId, shown, viewed, createdAt }
// - achievement_certifications 特殊贡献认证 { openid, type:'builder'|'graduation'|'guardian', createdAt, issuer? }
// - userBadgeState           轻量活跃状态 { _id: sha256(openid).slice(0,32), openid, days, nightDays, visits, firstSeen }
//
// 关键原则：
// - 服务端权威判定，客户端不可直接决定获得。
// - 事件驱动增量：按 metric 只检查相关成就，不全量扫描。
// - openid + badgeId 联合唯一（确定性 _id + 兜底回查），并发安全。
// - 特殊成就 hidden 未解锁时不下发真实名称/条件/进度/资源。

const { createHash } = require('crypto');
const defsModule = require('./achievementDefs');
const metrics = require('./achievementMetrics');
const { METRICS, beijingDay, beijingHour, badgeStateId, readState, toMs } = metrics;

const NOTIF_COLLECTION = 'achievement_notifications';
const CERT_COLLECTION = 'achievement_certifications';
const STATE_COLLECTION = 'userBadgeState';
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

// 初代猫友：最早互动时间不晚于 2027-01-22 23:59:59（北京时间）。
// 截止时间可通过 setting 集合 _id='achievement_launch' 的 deadlineAt 字段覆盖。
const LAUNCH_DEADLINE = '2027-01-22T23:59:59+08:00';

function isV2Key(key) {
  return typeof key === 'string' && key.startsWith('badge_');
}

// —— 用户状态 ——
async function stateFor(db, openid) {
  const c = db.collection(STATE_COLLECTION);
  const _id = badgeStateId(openid);
  let state = (await c.findOne({ _id })).result;
  if (!state) {
    state = { _id, openid, days: [], nightDays: [], visits: {}, firstSeen: new Date() };
    try {
      await c.insertOne(state);
    } catch (e) {
      state = (await c.findOne({ _id })).result;
      if (!state) throw e;
    }
  }
  return state;
}

// 记录一次访问：活跃日、夜间日（0-5 点）、以及某只猫被查看的日期（整体写 visits，单用户低并发可接受）
async function touch(db, openid, catId) {
  const state = await stateFor(db, openid);
  const now = new Date();
  const day = beijingDay(now);
  const hour = beijingHour(now.getTime());
  const days = Array.isArray(state.days) ? state.days : [];
  const nightDays = Array.isArray(state.nightDays) ? state.nightDays : [];
  const update = {};
  const addToSet = {};
  const nextDays = days.slice();
  const nextNightDays = nightDays.slice();

  if (day && !days.includes(day)) {
    addToSet.days = day;
    nextDays.push(day);
  }
  if (day && hour < 5 && !nightDays.includes(day)) {
    addToSet.nightDays = day;
    nextNightDays.push(day);
  }

  const visits = Object.assign({}, state.visits || {});
  let visitsChanged = false;
  if (typeof catId === 'string' && catId) {
    const prev = Array.isArray(visits[catId]) ? visits[catId] : [];
    if (day && !prev.includes(day)) {
      visits[catId] = prev.concat(day);
      visitsChanged = true;
    }
  }

  if (Object.keys(addToSet).length) update.$addToSet = addToSet;
  if (visitsChanged) update.$set = { visits };
  if (Object.keys(update).length) {
    try {
      await db.collection(STATE_COLLECTION).updateOne({ _id: state._id }, update);
    } catch (e) {
      console.warn('[b68] touch failed', e && e.message);
    }
  }
  return Object.assign({}, state, { days: nextDays, nightDays: nextNightDays, visits });
}

// —— 获得记录 ——
function badgeRecordId(openid, badgeId) {
  return 'b68_' + createHash('sha256').update(`${openid}\0${badgeId}`).digest('hex').slice(0, 40);
}

// 只取 V2 记录（key 以 badge_ 开头）；旧 V1 记录只读不参与判定与通知
async function findAllAchievements(db, openid) {
  const { result: total } = await db.collection('achievement').count({ openid });
  const rows = [];
  while (rows.length < total) {
    const { result } = await db.collection('achievement').find({ openid }, { skip: rows.length, limit: 100, sort: { _id: 1 } });
    if (!result || !result.length) break;
    rows.push(...result);
  }
  return rows.filter(r => r && isV2Key(r.key));
}

async function findOwnedIds(db, openid) {
  const records = await findAllAchievements(db, openid);
  return new Set(records.map(r => r.key));
}

// —— 判定 ——
// 当前生效定义：基线 68 枚 + 数据库覆盖/新增（achievementDefs.loadDefs）
async function defsFor(db, preloaded) {
  if (preloaded && Array.isArray(preloaded.DEFS) && preloaded.BY_METRIC) return preloaded;
  return await defsModule.loadDefs(db);
}

// 四季陪伴：同一季内（months）+ 活跃天数（state.days 中月份命中）+ 过审照片数
function meetSeason(def, value, state) {
  const min = def.minimum || {};
  const months = Array.isArray(min.months) ? min.months : [];
  const needActiveDays = Number(min.active_days) || 0;
  const needPhotos = Number(min.photos) || 0;
  const photoMonths = Array.isArray(value) ? value : [];
  const photosInSeason = photoMonths.filter(m => months.includes(m)).length;
  const days = state && Array.isArray(state.days) ? state.days : [];
  const activeDays = days.filter(d => months.includes(parseInt(String(d || '').slice(5, 7), 10))).length;
  return activeDays >= needActiveDays && photosInSeason >= needPhotos;
}

// 复杂 minimum（对象型多条件）判定；标量型走 value >= minimum。
// season / launch_registration / seasons 由 checkDef 单独处理，这里返回 false。
function meetMinimum(def, value) {
  const min = def.minimum;
  const metric = def.metric;

  if (metric === 'graduation') {
    const ms = Number(value);
    return Number.isFinite(ms) && ms > 0 && (Date.now() - ms) >= YEAR_MS;
  }

  if (min && typeof min === 'object' && !Array.isArray(min)) {
    if (metric === 'season') return false; // 由 meetSeason 处理
    if (metric === 'launch_registration') return false; // 由 launchRegistrationCheck 处理
    if (metric === 'guardian') {
      return !!value && Number(value.years || 0) >= (Number(min.years) || 0)
        && Number(value.tasks || 0) >= (Number(min.tasks) || 0) && value.certified === true;
    }
    if (metric === 'likes') {
      return !!value && typeof value === 'object'
        && Number(value.likes || 0) >= (Number(min.likes) || 0)
        && Number(value.unique_likers || 0) >= (Number(min.unique_likers) || 0);
    }
    if (metric === 'colours') {
      return !!value && typeof value === 'object'
        && Number(value.cats || 0) >= (Number(min.cats) || 0)
        && Number(value.colours || 0) >= (Number(min.colours) || 0);
    }
    return false;
  }

  // 标量型：value >= minimum（likes / colours 的 count 返回对象，取主数值比较）
  const threshold = Number(min);
  if (!Number.isFinite(threshold)) return false;
  if (value && typeof value === 'object') {
    if (metric === 'likes') return Number(value.likes || 0) >= threshold;
    if (metric === 'colours') return Number(value.cats || 0) >= threshold;
    return false;
  }
  return Number(value) >= threshold;
}

// 初代猫友截止时间配置：setting 集合 _id='achievement_launch' 的 deadlineAt 字段
async function loadLaunchDeadline(db) {
  try {
    const { result } = await db.collection('setting').findOne({ _id: 'achievement_launch' });
    return result?.deadlineAt || null;
  } catch (e) {
    return null;
  }
}

async function launchRegistrationCheck(value, db) {
  const regMs = Number(value);
  if (!Number.isFinite(regMs) || regMs <= 0) return false;
  let deadlineMs = new Date(LAUNCH_DEADLINE).getTime();
  const configured = await loadLaunchDeadline(db);
  if (configured) {
    const cMs = new Date(toMs(configured) || configured).getTime();
    if (Number.isFinite(cMs)) deadlineMs = cMs;
  }
  return regMs <= deadlineMs;
}

// 单个成就判定（含复杂 minimum 与特殊成就）
async function checkDef(def, value, ctx) {
  const { db, openid, state } = ctx || {};
  if (def.metric === 'launch_registration') {
    return launchRegistrationCheck(value, db);
  }
  if (def.metric === 'season') {
    return meetSeason(def, value, state);
  }
  if (def.metric === 'seasons') {
    // 集齐「四季陪伴」系列四枚（checkDef 需要读已获记录）
    const owned = await findOwnedIds(db, openid);
    const allDefs = (ctx && ctx.defs && Array.isArray(ctx.defs.DEFS)) ? ctx.defs.DEFS : defsModule.DEFS;
    const seasonIds = allDefs.filter(d => d.series === '四季陪伴').map(d => d.id);
    return seasonIds.length > 0 && seasonIds.every(id => owned.has(id));
  }
  return meetMinimum(def, value);
}

// —— 发放（确定性 _id 原子去重）——
// snapshot：记录获得时的 metric 当前值，供收藏类（可下降）徽章展示「获得时记录」。
async function grantBadge(db, openid, def, { reason = 'auto', snapshot } = {}) {
  const id = badgeRecordId(openid, def.id);
  const record = {
    _id: id, openid, _openid: openid, key: def.id,
    series: def.series, name: def.name,
    create_date: new Date(),
    reason, configVersion: defsModule.totalCount,
    notified: false,
  };
  if (snapshot !== undefined && snapshot !== null) record.snapshot = snapshot;
  try {
    const { result: inserted } = await db.collection('achievement').insertOne(record);
    if (!inserted?.insertedId) throw new Error('成就写入失败');
    await queueNotification(db, openid, def.id);
    return true;
  } catch (error) {
    // 并发重复：已存在则视为已发放，不重复通知
    const { result: existing } = await db.collection('achievement').findOne({ _id: id });
    if (existing) return false;
    throw error;
  }
}

// 通知入队（离线延迟获得）
async function queueNotification(db, openid, badgeId) {
  try {
    await db.collection(NOTIF_COLLECTION).insertOne({
      openid, badgeId, shown: false, viewed: false, createdAt: new Date(),
    });
  } catch (e) {
    console.warn('[b68] queue notification failed', badgeId, e?.message);
  }
}

// 取出未通知的获得记录并标记为已通知（弹解锁动画）
async function takeUnnotified(db, records) {
  const pending = records.filter(r => r.notified === false);
  await Promise.all(pending.map(r => db.collection('achievement')
    .updateOne({ _id: r._id, notified: false }, { $set: { notified: true } })
    .then(() => { r.notified = true; })
    .catch(error => console.warn('[b68] mark notified failed', r.key, error?.message || error))));
  return pending.map(r => r.key);
}

// —— 事件驱动发放 ——
// 一次拉 records 与 state，遍历 metrics 对应的候选成就逐个判定，返回全部 awarded。
async function awardMetrics(db, openid, list, ctx = {}) {
  if (!openid) return [];
  const wanted = [...new Set((Array.isArray(list) ? list : [list]).filter(m => typeof m === 'string' && METRICS[m]))];
  if (!wanted.length) return [];
  try {
    const user = (await db.collection('user').findOne({ openid })).result;
    if (!user) return [];
    const records = await findAllAchievements(db, openid);
    const owned = new Set(records.map(r => r.key));
    const state = ctx.state || await readState(db, openid);
    const defs = await defsFor(db, ctx.defs);
    const checkCtx = { db, openid, user, state, defs };

    const awarded = [];
    for (const metric of wanted) {
      for (const def of (defs.BY_METRIC[metric] || [])) {
        if (owned.has(def.id)) continue;
        let value;
        try {
          value = await METRICS[def.metric].count(db, openid, user);
        } catch (e) {
          console.warn('[b68] metric count failed', def.metric, e?.message);
          continue;
        }
        let met = false;
        try {
          met = await checkDef(def, value, checkCtx);
        } catch (e) {
          console.warn('[b68] check failed', def.id, e?.message);
          continue;
        }
        if (!met) continue;
        try {
          const ok = await grantBadge(db, openid, def, { reason: metric, snapshot: value });
          if (ok) { owned.add(def.id); awarded.push(def.id); }
        } catch (e) {
          console.warn('[b68] grant failed', def.id, e?.message);
        }
      }
    }
    return awarded;
  } catch (error) {
    console.error('[b68] awardMetrics failed', openid, error);
    return [];
  }
}

// 单 metric 事件入口（保留外部签名）
async function awardMetric(db, openid, metric, ctx = {}) {
  return awardMetrics(db, openid, [metric], ctx);
}

// —— 兜底同步：补发全部指标，返回进度与待提示解锁 ——
async function sync(db, openid, user) {
  // 先记录活跃日，使 active_days / night_days 生效
  const state = await touch(db, openid);
  const defs = await defsModule.loadDefs(db);
  const checkCtx = { db, openid, user, state, defs };

  // 各 metric 的当前值（用于进度与判定）
  const metricValues = {};
  for (const [metric, impl] of Object.entries(METRICS)) {
    try {
      metricValues[metric] = await impl.count(db, openid, user);
    } catch (e) {
      metricValues[metric] = 0;
    }
  }

  const owned = await findOwnedIds(db, openid);
  const awarded = [];
  for (const def of defs.DEFS) {
    if (owned.has(def.id)) continue;
    try {
      const met = await checkDef(def, metricValues[def.metric], checkCtx);
      if (!met) continue;
      const ok = await grantBadge(db, openid, def, { reason: 'sync', snapshot: metricValues[def.metric] });
      if (ok) { owned.add(def.id); awarded.push(def.id); }
    } catch (e) {
      console.warn('[b68] sync award failed', def.id, e?.message);
    }
  }

  const records = await findAllAchievements(db, openid);
  const newlyUnlocked = await takeUnnotified(db, records);

  return {
    ok: true,
    owned: records.map(r => r.key),
    earned: records.map(r => ({ key: r.key, create_date: r.create_date, reason: r.reason, snapshot: r.snapshot })),
    newlyUnlocked,
    awarded,
    migrated: [], // 猫谱没有旧 paperAlbum 历史数据，不做历史迁移
    progress: metricValues,
  };
}

// —— 重判：删除该用户全部 V2 记录后重新 sync（不删 V1 记录）——
async function recomputeAll(db, openid, user) {
  const rows = await findAllAchievements(db, openid);
  const removed = [];
  for (const r of rows) {
    try {
      await db.collection('achievement').deleteOne({ _id: r._id });
      removed.push(r.key);
    } catch (e) {
      console.warn('[b68] rejudge remove failed', r.key, e?.message);
    }
  }
  const result = await sync(db, openid, user);
  return { removed, awarded: result.awarded, owned: result.owned };
}

// —— 管理员授予 ——
// type ∈ builder / graduation / guardian：写 achievement_certifications 后对 target sync；
// badgeId：直接 grantBadge 指定徽章。
const CERT_TYPES = ['builder', 'graduation', 'guardian'];

async function awardBadgeManually(db, target, { badgeId, type } = {}, issuer = '') {
  const targetUser = (await db.collection('user').findOne({ openid: target })).result;
  if (!targetUser) return { ok: false, error: '目标用户不存在' };

  if (type) {
    if (!CERT_TYPES.includes(type)) return { ok: false, error: '无效认证类型' };
    const { result: existing } = await db.collection(CERT_COLLECTION).findOne({ openid: target, type });
    if (!existing) {
      await db.collection(CERT_COLLECTION).insertOne({
        openid: target, type, createdAt: new Date(), ...(issuer ? { issuer } : {}),
      });
    }
    const result = await sync(db, target, targetUser);
    return { ok: true, type, existed: !!existing, awarded: result.awarded, owned: result.owned };
  }

  if (badgeId) {
    const loaded = await defsModule.loadDefs(db);
    const def = loaded.DEFS.find(d => d.id === badgeId);
    if (!def) return { ok: false, error: '未知徽章' };
    const { result: already } = await db.collection('achievement').findOne({ _id: badgeRecordId(target, badgeId) });
    if (already) return { ok: true, exists: true, awarded: [] };
    let snapshot;
    try { snapshot = await METRICS[def.metric].count(db, target, targetUser); } catch (e) { snapshot = undefined; }
    const granted = await grantBadge(db, target, def, { reason: 'manual', snapshot });
    return { ok: true, awarded: granted ? [badgeId] : [] };
  }

  return { ok: false, error: '缺少 badgeId 或 type' };
}

module.exports = {
  awardMetric,
  awardMetrics,
  sync,
  recomputeAll,
  awardBadgeManually,
  grantBadge,
  badgeRecordId,
  findAllAchievements,
  findOwnedIds,
  queueNotification,
  checkDef,
  meetMinimum,
  meetSeason,
  launchRegistrationCheck,
  loadLaunchDeadline,
  stateFor,
  touch,
  LAUNCH_DEADLINE,
  NOTIF_COLLECTION,
  CERT_COLLECTION,
  STATE_COLLECTION,
};
