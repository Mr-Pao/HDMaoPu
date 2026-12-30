// 用户成就（旧 V1 3D 徽章体系已冻结，只读）+ 新 V2「我的拾光册」68 枚成就入口
//
// V1（冻结，只读）：
// - achievement_def：徽章定义；achievement：获得记录 { openid, key, create_date, serialNo, _openid }
// - 浏览记录存在 user.viewedCats（猫的 _id 数组）
// - catalog / sync / view 仍可读：下发定义、已获记录、各统计项计数；**不再发放新徽章、不再弹旧解锁窗**
//   （旧 award / takeUnnotified 已移除，发放入口只剩 V2）
//
// V2（当前生效）：见文件末尾「v2：68 枚我的拾光册成就」与 achievementV2.js / achievementDefs.js / achievementMetrics.js
// - 业务事件统一走 awardMetric(db, openid, legacyMetric) 桥接到 V2 的 awardMetrics（规格 §6 映射表）
const rules = require('./achievementRules');
const { METRICS, findAll, metricsMeta, windowStatus, createCounter, describeRule } = rules;
const { maskOpenid } = require('./_helper.js');

const MAX_MIGRATE_CATS = 500;

function describe(def) {
  return def.description || describeRule(def.rule);
}

// 下发给前端的规则：只带已设置的可选条件
function publicRule(rule) {
  return {
    metric: rule.metric,
    count: rule.count,
    ...(rule.window && { window: { start: rule.window.start, end: rule.window.end } }),
    ...(rule.agg && { agg: rule.agg }),
    ...(rule.filter?.catId && { filter: { catId: rule.filter.catId } }),
  };
}

function publicDef(def) {
  return {
    key: def.key,
    series: def.series,
    sort: def.sort || 0,
    name: def.name,
    description: describe(def),
    materialKey: def.materialKey,
    materialColor: def.materialColor || '',
    frontImage: def.frontImage,
    backImage: def.backImage,
    model3dUrl: def.model3dUrl || '',
    rule: publicRule(def.rule),
    timeStatus: windowStatus(def.rule),
    ...(def.status === 'test' && { testing: true }),
  };
}

function bySeriesAndSort(a, b) {
  return String(a.series).localeCompare(String(b.series)) || (a.sort || 0) - (b.sort || 0) || a.key.localeCompare(b.key);
}

// 测试状态的徽章只对超级管理员（99）展示，用于在正式环境验收
const TEST_VIEWER_LEVEL = 99;
const visibleStatuses = user => Number(user?.manager) >= TEST_VIEWER_LEVEL ? ['active', 'test'] : ['active'];

async function loadActiveDefs(db, user) {
  const [defs, materials] = await Promise.all([
    findAll(db.collection('achievement_def'), { status: { $in: visibleStatuses(user) } }),
    findAll(db.collection('achievement_material')),
  ]);
  // 成就名称按材质着色：带上材质的文字色（旧材质未取色时为空，前端用默认色）
  const colors = Object.fromEntries(materials.map(item => [item.key, item.color || '']));
  return defs
    .filter(def => METRICS[def.rule?.metric] && def.frontImage && def.backImage)
    .map(def => ({ ...def, materialColor: colors[def.materialKey] || '' }))
    .sort(bySeriesAndSort);
}

async function loadDisplaySettings(db) {
  const { result } = await db.collection('setting').findOne({ _id: 'achievement_display' });
  return { thicknessMm: result?.thicknessMm ?? .6 };
}

// ===== V1 发放已冻结 =====
// 旧 award()（达标即发放 + serials.allocate 分配编号）与 takeUnnotified() 已按规格 §2/§6 移除：
// V1 不再发放新徽章、不再取出待通知记录（前端不再弹旧解锁窗）。旧记录与旧 op 保持只读可查。

// 互动写入成功后调用：桥接到 V2 成就（规格 §6 映射表）。失败只记日志，不影响主操作。
// 旧 V1 metric 名 → V2 metric 列表：
const LEGACY_METRIC_MAP = {
  photo: ['photos', 'photographed_cats', 'interaction_days', 'cover_photos'],
  comment: ['posts', 'interaction_days'],
  like: ['comments', 'interaction_days'],
  follow: ['favorites', 'orange', 'black', 'calico', 'colours'],
};

async function awardMetric(db, openid, metric) {
  if (!openid) return [];
  const mapped = LEGACY_METRIC_MAP[metric];
  if (!mapped) return [];
  try {
    return await achievementV2.awardMetrics(db, openid, mapped);
  } catch (error) {
    console.error('[achievement] event award failed', metric, maskOpenid(openid), error);
    return [];
  }
}

// 兜底同步（V1 只读）：只回显定义、已获记录与各统计项计数；不发放、不通知
async function sync(db, openid, user) {
  const [defs, records, displaySettings] = await Promise.all([
    loadActiveDefs(db, user),
    findAll(db.collection('achievement'), { openid }),
    loadDisplaySettings(db),
  ]);
  const count = createCounter(db, openid, user);
  const metricKeys = Object.keys(METRICS);
  const totals = await Promise.all(metricKeys.map(metric => count({ metric })));
  // counts：各统计项的累计总数（旧阶梯进度用）
  const counts = Object.fromEntries(metricKeys.map((metric, index) => [metric, totals[index]]));
  return {
    ok: true,
    metrics: metricsMeta(),
    displaySettings,
    defs: defs.map(publicDef),
    unlocked: records.map(record => ({ key: record.key, create_date: record.create_date, serialNo: record.serialNo || null })),
    counts,
    progress: {},
    newlyUnlocked: [],
    failedKeys: [],
  };
}

async function existingCatIds(db, ids) {
  const found = [];
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const { result } = await db.collection('cat').find({ _id: { $in: chunk } }, { projection: { _id: 1 }, limit: 100 });
    found.push(...(result || []).map(cat => cat._id));
  }
  return found;
}

function cleanIds(value, max) {
  const list = Array.isArray(value) ? value : [value];
  return [...new Set(list.filter(id => typeof id === 'string' && id && id.length <= 64))].slice(0, max);
}

async function recordView(db, openid, user, args) {
  if (!user) throw new Error('用户尚未初始化');
  const single = cleanIds(args.catId, 1);
  const batch = args.catIds !== undefined && !user.viewedCatsMigrated ? cleanIds(args.catIds, MAX_MIGRATE_CATS) : [];
  const known = new Set(user.viewedCats || []);
  const candidates = [...new Set([...single, ...batch])].filter(id => !known.has(id));
  const valid = candidates.length ? await existingCatIds(db, candidates) : [];
  const update = {};
  if (valid.length) update.$addToSet = { viewedCats: { $each: valid } };
  if (args.catIds !== undefined && !user.viewedCatsMigrated) update.$set = { viewedCatsMigrated: true };
  if (Object.keys(update).length) {
    await db.collection('user').updateOne({ openid }, update);
    user = { ...user, viewedCats: [...known, ...valid] };
  }
  return { user, migrated: args.catIds !== undefined };
}

// ===== v2：68 枚「我的拾光册」成就体系 =====
const achievementV2 = require('./achievementV2');
const achievementDefs = require('./achievementDefs');
const achievementMetrics = require('./achievementMetrics');

// 下发目录：普通成就全量下发；特殊成就未解锁时不下发真实信息
async function v2Catalog(db, openid, user) {
  const owned = await achievementV2.findOwnedIds(db, openid);
  const loaded = await achievementDefs.loadDefs(db);
  const defs = loaded.DEFS.map(def => {
    const unlocked = owned.has(def.id);
    // 特殊成就未解锁：不下发真实名称/条件/进度/资源，仅下发专属神秘占位图完整 URL
    if (def.hidden && !unlocked) {
      return {
        id: def.id, series: def.series, seriesNo: def.seriesNo, hidden: true, unlocked: false,
        placeholder: def.placeholder,
        placeholderUrl: achievementDefs.assetUrl(def.id, { placeholder: def.placeholder }),
      };
    }
    return {
      id: def.id, series: def.series, seriesNo: def.seriesNo, name: def.name,
      level: def.level, hidden: def.hidden, unlocked,
      metric: def.metric, minimum: def.minimum, condition: def.condition, intro: def.intro,
      assetId: def.assetId, image: def.image, imageGray: def.imageGray,
      placeholder: def.placeholder,
    };
  });
  return {
    ok: true,
    totalCount: loaded.totalCount,
    normalCount: loaded.normalCount,
    specialCount: loaded.specialCount,
    seriesOrder: achievementDefs.SERIES_ORDER,
    units: Object.fromEntries(loaded.DEFS.map(d => [d.metric, achievementMetrics.unitOf(d.metric)])),
    defs,
  };
}

// 管理后台目录：仅管理员（>=2 级）可读；隐藏成就也下发真实名称/条件/资源，并附每枚持有人数
async function v2AdminCatalog(db, openid, user) {
  if (Number(user?.manager) < 2) return { ok: false, error: '无权限' };
  const loaded = await achievementDefs.loadDefs(db);
  const ids = loaded.DEFS.map(d => d.id);
  const holders = {};
  try {
    const { result } = await db.collection('achievement').aggregate([
      { $match: { key: { $in: ids } } },
      { $group: { _id: '$key', count: { $sum: 1 } } },
    ]);
    (result || []).forEach(row => { holders[row._id] = Number(row.count) || 0; });
  } catch (e) {
    console.warn('[achievement] admin catalog holders failed', e?.message);
  }
  return {
    ok: true,
    totalCount: loaded.totalCount,
    normalCount: loaded.normalCount,
    specialCount: loaded.specialCount,
    seriesOrder: achievementDefs.SERIES_ORDER,
    levelOrder: achievementDefs.LEVEL_ORDER,
    metrics: achievementMetrics.metricOptions(),
    holders,
    defs: loaded.DEFS.map(def => ({
      id: def.id, series: def.series, seriesNo: def.seriesNo, name: def.name,
      level: def.level, hidden: def.hidden, metric: def.metric, minimum: def.minimum,
      condition: def.condition, intro: def.intro, image: def.image, imageGray: def.imageGray,
      placeholder: def.placeholder,
      custom: def.custom === true,
      overridden: def.overridden === true,
      base: achievementDefs.isBaseId(def.id),
    })),
  };
}

// 后台保存徽章（编辑覆盖 / 新增）：仅管理员（>=2 级）
// 入参 def: { id?, name, series, level, hidden, metric, minimum, condition, intro, image, imageGray }
async function v2SaveDef(db, openid, user, args) {
  if (Number(user?.manager) < 2) return { ok: false, error: '无权限' };
  const raw = (args && typeof args.def === 'object' && args.def) ? args.def : (args || {});
  const loaded = await achievementDefs.loadDefs(db);
  const existingById = Object.fromEntries(loaded.DEFS.map(d => [d.id, d]));

  let id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (id && !/^badge_\d{2}_\d{2}$/.test(id)) return { ok: false, error: '徽章 ID 格式应为 badge_XX_YY' };
  const isEdit = !!id && Object.prototype.hasOwnProperty.call(existingById, id);
  const base = id ? achievementDefs.BASE_BY_ID[id] : null;

  const series = String(raw.series || '');
  if (!achievementDefs.SERIES_ORDER.includes(series)) return { ok: false, error: '请选择有效的系列' };
  if (!isEdit) {
    // 新增：未指定 id 时按系列自动编号（该系列最大序号 + 1）
    if (!id) id = achievementDefs.nextBadgeId(loaded, series);
    if (!/^badge_\d{2}_\d{2}$/.test(id)) return { ok: false, error: '徽章 ID 格式应为 badge_XX_YY' };
  }

  const name = String(raw.name || '').trim();
  if (!name) return { ok: false, error: '请填写徽章名称' };
  if (name.length > 20) return { ok: false, error: '名称最多 20 个字' };

  const levelRaw = raw.level ? String(raw.level) : '';
  if (levelRaw && !achievementDefs.LEVEL_ORDER.includes(levelRaw)) return { ok: false, error: '无效的等级' };
  const level = levelRaw || null;

  const metric = String(raw.metric || '');
  if (!achievementMetrics.hasMetric(metric)) return { ok: false, error: '请选择有效的统计指标' };
  const minResult = achievementMetrics.validateMinimum(metric, raw.minimum);
  if (!minResult.ok) return { ok: false, error: minResult.error };

  const condition = String(raw.condition || '').trim();
  if (!condition) return { ok: false, error: '请填写获得条件' };
  if (condition.length > 200) return { ok: false, error: '获得条件最多 200 个字' };
  const intro = String(raw.intro || '').trim();
  if (intro.length > 300) return { ok: false, error: '简介最多 300 个字' };

  const hidden = !!raw.hidden;
  const imageRaw = typeof raw.image === 'string' ? raw.image.trim() : '';
  const grayRaw = typeof raw.imageGray === 'string' ? raw.imageGray.trim() : '';
  if (imageRaw && !/^https:\/\//.test(imageRaw)) return { ok: false, error: '徽章图片地址无效' };
  if (grayRaw && !/^https:\/\//.test(grayRaw)) return { ok: false, error: '灰度图地址无效' };
  const image = imageRaw || (base ? base.image : '');
  if (!image) return { ok: false, error: '请上传徽章图片' };
  const imageGray = hidden ? '' : (grayRaw || (base ? base.imageGray : '') || image);

  const doc = {
    name,
    series,
    level,
    hidden,
    metric,
    minimum: minResult.minimum,
    condition,
    intro,
    image,
    imageGray,
    updatedAt: new Date(),
    updatedBy: openid,
  };
  await db.collection(achievementDefs.OVERRIDE_COLLECTION)
    .updateOne({ _id: id }, { $set: doc, $unset: { deleted: '' } }, { upsert: true });
  return { ok: true, id, created: !isEdit };
}

// 后台下架徽章：仅管理员（>=2 级）。基线徽章写 deleted 覆盖；新增徽章直接删除覆盖记录
async function v2DeleteDef(db, openid, user, args) {
  if (Number(user?.manager) < 2) return { ok: false, error: '无权限' };
  const id = typeof args?.id === 'string' ? args.id.trim() : '';
  if (!id) return { ok: false, error: '缺少徽章 ID' };
  const loaded = await achievementDefs.loadDefs(db);
  if (!loaded.DEFS.some(d => d.id === id)) return { ok: false, error: '徽章不存在' };
  if (achievementDefs.isBaseId(id)) {
    await db.collection(achievementDefs.OVERRIDE_COLLECTION)
      .updateOne({ _id: id }, { $set: { deleted: true, updatedAt: new Date(), updatedBy: openid } }, { upsert: true });
  } else {
    await db.collection(achievementDefs.OVERRIDE_COLLECTION).deleteOne({ _id: id });
  }
  return { ok: true, id };
}

// 兜底同步：补发全部指标，返回进度、已获得与待提示解锁
async function v2Sync(db, openid, user) {
  const result = await achievementV2.sync(db, openid, user);
  if (!result.ok) return result;
  const loaded = await achievementDefs.loadDefs(db);
  const defById = Object.fromEntries(loaded.DEFS.map(d => [d.id, d]));
  // 为每枚已获得徽章附带「我的记录」展示数据（当前值 + 获得时快照），供详情弹窗展示实际完成情况。
  const earned = (result.earned || []).map(e => {
    const def = defById[e.key];
    const metric = def?.metric;
    const current = result.progress?.[metric];
    const record = metric ? achievementMetrics.describeRecord(metric, current) : { text: '', hasValue: false };
    const snapshot = e.snapshot !== undefined && e.snapshot !== null
      ? achievementMetrics.describeRecord(metric, e.snapshot)
      : null;
    return {
      ...e,
      metric,
      record: record.text || '',
      recordHasValue: !!record.hasValue,
      recordUnit: achievementMetrics.unitOf(metric),
      decaying: achievementMetrics.isDecaying(metric),
      snapshot: snapshot && snapshot.hasValue ? snapshot.text : '',
    };
  });
  return {
    ok: true,
    owned: result.owned,
    newlyUnlocked: result.newlyUnlocked,
    migrated: result.migrated || [],
    earned,
    awarded: result.awarded || [],
    progress: result.progress,
  };
}

// 事件驱动：某业务事件成功后调用，先 touch 再按 metric 只检查相关成就
async function v2Event(db, openid, user, args) {
  const metric = args?.metric;
  if (!metric || typeof metric !== 'string' || !achievementMetrics.hasMetric(metric)) {
    return { ok: false, error: '无效的 metric' };
  }
  const state = await achievementV2.touch(db, openid);
  const awarded = await achievementV2.awardMetrics(db, openid, [metric], { state });
  return { ok: true, awarded };
}

// 访问上报：记录活跃日 / 夜间日 / 某只猫被查看的日期，再判定浏览与活跃相关成就
async function v2Visit(db, openid, user, args) {
  const catId = typeof args?.catId === 'string' ? args.catId : '';
  const state = await achievementV2.touch(db, openid, catId);
  const awarded = await achievementV2.awardMetrics(db, openid,
    ['unique_residents', 'same_resident_days', 'active_days', 'night_days', 'season'], { state });
  return { ok: true, awarded };
}

// 未读解锁通知数：achievement_notifications 中 viewed:false 的数量（角标用）
async function v2Unread(db, openid, user) {
  try {
    const { result } = await db.collection('achievement_notifications').count({ openid, viewed: false });
    return { ok: true, count: Number(result) || 0 };
  } catch (e) {
    return { ok: false, count: 0 };
  }
}

// 标记通知已读（拾光册展示后调用），viewed:false → true
async function v2MarkRead(db, openid, user) {
  try {
    const res = await db.collection('achievement_notifications')
      .updateMany({ openid, viewed: false }, { $set: { viewed: true } });
    return { ok: true, updated: res?.result?.updated ?? res?.updated ?? 0 };
  } catch (e) {
    return { ok: false, updated: 0 };
  }
}

const isSuperManager = user => Number(user?.manager) >= 99;

// 管理员授予：{ target, type } 写认证后 sync；{ target, badgeId } 直接发放。仅 manager>=99
async function v2Grant(db, openid, user, args) {
  if (!isSuperManager(user)) return { ok: false, error: '无权限' };
  const target = args?.target;
  if (typeof target !== 'string' || !target) return { ok: false, error: '无效目标用户' };
  const badgeId = typeof args?.badgeId === 'string' ? args.badgeId : '';
  const type = typeof args?.type === 'string' ? args.type : '';
  if (!badgeId && !type) return { ok: false, error: '缺少 badgeId 或 type' };
  return await achievementV2.awardBadgeManually(db, target, { badgeId, type }, openid);
}

// 重新判定目标用户全部 V2 成就（删除 b68_ 记录后 sync；不动 V1 记录）。仅 manager>=99
async function v2Rejudge(db, openid, user, args) {
  if (!isSuperManager(user)) return { ok: false, error: '无权限' };
  const target = args?.target;
  if (typeof target !== 'string' || !target) return { ok: false, error: '无效目标用户' };
  const { result: targetUser } = await db.collection('user').findOne({ openid: target });
  if (!targetUser) return { ok: false, error: '目标用户不存在' };
  const result = await achievementV2.recomputeAll(db, target, targetUser);
  return { ok: true, ...result };
}

// 清理旧 V1 3D 徽章体系遗留数据（仅 manager>=99）：achievement_def / achievement_material 全清、
// achievement 中非 badge_ 记录删除、setting 旧键删除、user.showcase_achievements 旧 key 清理
async function v2PurgeV1(db, openid, user) {
  if (!isSuperManager(user)) return { ok: false, error: '无权限' };
  const purgeV1 = require('./purgeV1.js');
  return await purgeV1({ cloud: { db } });
}

const V2_OPS = {
  v2Catalog, v2AdminCatalog, v2SaveDef, v2DeleteDef, v2Sync, v2Event, v2Visit,
  v2Unread, v2MarkRead, v2Grant, v2Rejudge, v2PurgeV1,
};

async function handler(ctx) {
  const db = ctx.cloud.db;
  const op = ctx.args?.op;
  try {
    const openid = ctx.args?.openid;
    const user = openid ? (await db.collection('user').findOne({ openid })).result : null;
    if (op === 'catalog') {
      return { ok: true, metrics: metricsMeta(), displaySettings: await loadDisplaySettings(db), defs: (await loadActiveDefs(db, user)).map(publicDef) };
    }
    if (!openid) return { ok: false, error: '未登录' };
    if (op === 'view') {
      const viewed = await recordView(db, openid, user, ctx.args);
      return { ...(await sync(db, openid, viewed.user)), migrated: viewed.migrated };
    }
    if (op === 'sync') return await sync(db, openid, user);

    // —— v2：68 枚「我的拾光册」成就（当前生效体系）——
    if (Object.prototype.hasOwnProperty.call(V2_OPS, op)) return await V2_OPS[op](db, openid, user, ctx.args);

    return { ok: false, error: '未知操作' };
  } catch (error) {
    console.error('[achievement]', op, error);
    return { ok: false, error: '成就读取失败' };
  }
}

module.exports = handler;
module.exports.METRICS = METRICS;
module.exports.findAll = findAll;
module.exports.describe = describe;
module.exports.awardMetric = awardMetric;

module.exports.loadDisplaySettings = loadDisplaySettings;
