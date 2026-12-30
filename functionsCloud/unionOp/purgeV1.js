// 清理旧 V1「3D 徽章」成就体系遗留数据（一次性 + 管理后台可重复执行）
//
// 清理范围（V2 拾光册数据一律不动）：
// - 集合 achievement_def / achievement_material：整集合清空（V1 徽章定义与材质库）
// - 集合 achievement：删除 key 不以 badge_ 开头的旧 V1 获得记录（V2 记录 key = badge_XX_YY）
// - 集合 setting：删除 achievement_display / achievement_serial / achievement_job 及 achievement_serial:* 编号文档
//   （achievement_launch 属 V2 初代猫友截止时间配置，保留）
// - 集合 user：showcase_achievements 里非 badge_XX_YY 的旧 V1 key 剔除（全空则清空字段）

const V1_COLLECTIONS = ['achievement_def', 'achievement_material'];
const V1_SETTING_IDS = ['achievement_display', 'achievement_serial', 'achievement_job'];
const V2_KEY_RE = /^badge_\d{2}_\d{2}$/;

async function clearCollection(db, name) {
  let removed = 0;
  for (let round = 0; round < 2000; round++) {
    let rows = [];
    try {
      const { result } = await db.collection(name).find({}, { limit: 100, projection: { _id: 1 } });
      rows = result || [];
    } catch (e) {
      console.warn('[purgeV1] find failed', name, e && e.message);
      break;
    }
    if (!rows.length) break;
    let ok = 0;
    for (const row of rows) {
      try {
        await db.collection(name).deleteOne({ _id: row._id });
        removed += 1;
        ok += 1;
      } catch (e) {
        console.warn('[purgeV1] delete failed', name, row._id, e && e.message);
      }
    }
    if (!ok) break;
  }
  return removed;
}

async function fetchAll(db, name, projection, pageSize) {
  const rows = [];
  const size = pageSize || 200;
  for (let round = 0; round < 5000; round++) {
    let batch = [];
    try {
      const { result } = await db.collection(name).find({}, { skip: rows.length, limit: size, sort: { _id: 1 }, projection });
      batch = result || [];
    } catch (e) {
      console.warn('[purgeV1] fetch failed', name, e && e.message);
      break;
    }
    if (!batch.length) break;
    rows.push(...batch);
  }
  return rows;
}

async function deleteByIds(db, name, ids) {
  let removed = 0;
  for (const id of ids) {
    try {
      await db.collection(name).deleteOne({ _id: id });
      removed += 1;
    } catch (e) {
      console.warn('[purgeV1] delete failed', name, id, e && e.message);
    }
  }
  return removed;
}

module.exports = async (ctx) => {
  const db = ctx.cloud.db;
  const removed = {};

  // 1) V1 定义与材质集合清空
  for (const name of V1_COLLECTIONS) {
    removed[name] = await clearCollection(db, name);
  }

  // 2) achievement 中的 V1 获得记录（key 非 badge_XX_YY）
  const records = await fetchAll(db, 'achievement', { _id: 1, key: 1 });
  const v1Ids = records
    .filter(r => r && !(typeof r.key === 'string' && V2_KEY_RE.test(r.key)))
    .map(r => r._id);
  removed.achievementV1Records = await deleteByIds(db, 'achievement', v1Ids);

  // 3) setting 旧配置键
  let settingRemoved = 0;
  for (const id of V1_SETTING_IDS) {
    try {
      const res = await db.collection('setting').deleteOne({ _id: id });
      if ((res?.result?.deleted ?? res?.deleted ?? 0) > 0) settingRemoved += 1;
    } catch (e) {
      console.warn('[purgeV1] setting delete failed', id, e && e.message);
    }
  }
  // 旧编号文档 achievement_serial:*
  try {
    const { result } = await db.collection('setting').find({ _id: { $regex: '^achievement_serial:' } }, { limit: 1000, projection: { _id: 1 } });
    const serialIds = (result || []).map(r => r._id);
    settingRemoved += await deleteByIds(db, 'setting', serialIds);
  } catch (e) {
    console.warn('[purgeV1] serial settings failed', e && e.message);
  }
  removed.setting = settingRemoved;

  // 4) user.showcase_achievements 中的旧 V1 key
  let usersCleaned = 0;
  const users = await fetchAll(db, 'user', { _id: 1, showcase_achievements: 1 }, 300);
  for (const u of users) {
    const list = Array.isArray(u?.showcase_achievements) ? u.showcase_achievements : null;
    if (!list) continue;
    const kept = list.filter(k => typeof k === 'string' && V2_KEY_RE.test(k)).slice(0, 3);
    if (kept.length === list.length) continue;
    try {
      await db.collection('user').updateOne({ _id: u._id }, { $set: { showcase_achievements: kept } });
      usersCleaned += 1;
    } catch (e) {
      console.warn('[purgeV1] user showcase clean failed', e && e.message);
    }
  }
  removed.userShowcaseCleaned = usersCleaned;

  return { ok: true, removed };
};
