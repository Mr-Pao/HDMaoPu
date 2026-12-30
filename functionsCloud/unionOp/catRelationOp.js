// 猫际关系：管理员直接增删改（双向写入）；普通用户走 submit 提交申请（先审后发，存 relation_apply）
// 管理员审核通过时才真正写入双方 cat.relations；驳回只改申请状态、保留记录。
const APPLY_COLLECTION = 'relation_apply'
const APPLY_PENDING = 'pending'
const APPLY_APPROVED = 'approved'
const APPLY_REJECTED = 'rejected'

// 需要管理员（>=2）的操作；其余（submit / myApplies）登录即可
const MANAGER_OPS = new Set(['add', 'remove', 'update', 'pendingList', 'pendingCount', 'review'])
// 需要 source_id / target_id 且不能是同一只猫的操作
const RELATION_OPS = new Set(['add', 'remove', 'update', 'submit'])

// relation_apply 是新集合：老库首次调用前自动创建（已存在会报错，忽略）
async function ensureApplyCollection(ctx) {
  try {
    await ctx.cloud.db.createCollection(APPLY_COLLECTION)
  } catch (e) {
    // 已存在
  }
}

module.exports = async (ctx) => {
  const db = ctx.cloud.db;
  const openid = ctx.args?.openid;
  const op = ctx.args?.op; // add | remove | update | submit | myApplies | pendingList | pendingCount | review
  const sourceIdArg = ctx.args?.source_id; // 重命名，避免混淆
  const targetIdArg = ctx.args?.target_id;
  const relationName = ctx.args?.relation_name;

  console.log('Function Start:', { op, sourceIdArg, targetIdArg, relationName });

  if (!openid) return { result: false, msg: '缺少 openid' };

  // 权限检查：管理员操作要求 manager>=2；普通用户提交/查看自己的申请不要求
  let mgrLevel = 0;
  try {
    const { result: user } = await db.collection('user').findOne({ openid });
    mgrLevel = (user && user.manager) || 0;
  } catch (err) {
    console.error('权限检查异常:', err);
    return { result: false, msg: '权限检查失败', error: String(err) };
  }
  if (MANAGER_OPS.has(op) && mgrLevel < 2) {
    return { result: false, msg: '权限不足：需要管理员等级≥2' };
  }

  if (RELATION_OPS.has(op) && (!sourceIdArg || !targetIdArg)) {
    return { result: false, msg: '缺少必要参数' };
  }
  if (RELATION_OPS.has(op) && String(sourceIdArg) === String(targetIdArg)) {
    return { result: false, msg: '不能添加与自己的关系' };
  }

  // 加载规则
  async function loadRules() {
    try {
      const { result: setting } = await db.collection('setting').findOne({ _id: 'relation' });
      if (setting && Array.isArray(setting.rules)) return setting.rules;
      return []; // 如果没配置，返回空，后面会校验失败
    } catch (e) {
      console.warn('加载配置失败，使用默认:', e);
      return []; 
    }
  }

  function computeInverse(rules, forwardName, sourceGender) {
    const rule = (rules || []).find(r => r.name === forwardName);
    // 若未找到规则，返回空（不写入对向关系）
    if (!rule) return null;
    const strategy = rule.strategy;
    // 对称：始终写入反向称呼（无则使用前向名）
    if (strategy === 'mirror') {
      return rule.inverse || forwardName;
    }
    // 映射：仅在对应性别定义存在时写入，不再回退到 rule.inverse
    const gender = sourceGender || '未知';
    if (strategy === 'mapped') {
      if (gender === '公') return rule.inverse_male || null;
      if (gender === '母') return rule.inverse_female || null;
      return rule.inverse_any || null;
    }
    return null;
  }

  // 强制 String 比较，防止 ObjectId != String
  function upsert(relations, otherId, type) {
    const list = Array.isArray(relations) ? relations.slice() : [];
    // String() 转换确保类型一致
    const idx = list.findIndex(r => r && String(r.cat_id) === String(otherId));
    
    if (idx >= 0) {
      list[idx].type = type; // 更新现有关系
    } else {
      list.push({ type, cat_id: otherId, create_time: new Date() });
    }
    return list;
  }

  function removeRel(relations, otherId) {
    const list = Array.isArray(relations) ? relations.slice() : [];
    return list.filter(r => r && String(r.cat_id) !== String(otherId));
  }

  // 双向写入一对关系（add / update / 审核通过共用），带乐观锁与回滚。
  // targetId 直接用入参（与历史写法一致），避免与 targetCat._id 类型差异。
  async function applyPair(sourceCat, targetCat, sourceId, targetId, relationName, rules) {
    const sourceRelOrig = Array.isArray(sourceCat.relations) ? sourceCat.relations : [];
    const targetRelOrig = Array.isArray(targetCat.relations) ? targetCat.relations : [];
    const inverseName = computeInverse(rules, relationName, sourceCat.gender);
    const sourceRelNew = upsert(sourceRelOrig, targetId, relationName);
    const targetRelNew = inverseName ? upsert(targetRelOrig, sourceId, inverseName) : targetRelOrig;

    // 乐观锁：关系数组整体写回前必须确认版本未变化，避免并发编辑互相覆盖。
    // 老数据没有 relationVersion 字段，须按「字段不存在」匹配，否则用 0 比较永远不命中，误报冲突。
    const sourceVersion = typeof sourceCat.relationVersion === 'number' ? sourceCat.relationVersion : null;
    const targetVersion = typeof targetCat.relationVersion === 'number' ? targetCat.relationVersion : null;
    const versionCond = (v) => (v === null ? { $exists: false } : v);
    const { result: sourceClaim } = await db.collection('cat').updateMany(
      { _id: sourceCat._id, relationVersion: versionCond(sourceVersion) },
      { $set: { relations: sourceRelNew }, $inc: { relationVersion: 1 } }
    );
    if (!sourceClaim || !sourceClaim.matchedCount) {
      return { ok: false, msg: '关系已被其他编辑修改，请刷新重试' };
    }
    try {
      const { result: targetClaim } = await db.collection('cat').updateMany(
        { _id: targetCat._id, relationVersion: versionCond(targetVersion) },
        { $set: { relations: targetRelNew }, $inc: { relationVersion: 1 } }
      );
      if (!targetClaim || !targetClaim.matchedCount) throw new Error('target relation version changed');
    } catch (err2) {
      await db.collection('cat').updateOne(
        { _id: sourceCat._id, relationVersion: (sourceVersion || 0) + 1 },
        { $set: { relations: sourceRelOrig }, $inc: { relationVersion: 1 } }
      );
      return { ok: false, msg: '关系冲突，已回滚，请刷新重试' };
    }
    return { ok: true };
  }

  try {
    // ── 普通用户提交关系申请（先审后发）──
    if (op === 'submit') {
      await ensureApplyCollection(ctx);
      if (!relationName) return { result: false, msg: '缺少 relation_name' };
      const rules = await loadRules();
      if (!rules.some(r => r.name === relationName)) {
        return { result: false, msg: `关系类型[${relationName}]未定义，请先在后台添加` };
      }
      const { result: sourceCat } = await db.collection('cat').findOne({ _id: sourceIdArg, deleted: { $ne: 1 } });
      const { result: targetCat } = await db.collection('cat').findOne({ _id: targetIdArg, deleted: { $ne: 1 } });
      if (!sourceCat || !targetCat) {
        return { result: false, msg: '猫咪ID无效，未找到对应记录' };
      }
      // 已有关系（已通过）就不能再提交同一条
      const existing = Array.isArray(sourceCat.relations) ? sourceCat.relations : [];
      if (existing.some(r => r && String(r.cat_id) === String(targetIdArg))) {
        return { result: false, msg: '该猫猫已在关系列表中' };
      }
      const { result: dup } = await db.collection(APPLY_COLLECTION).find(
        { source_id: String(sourceIdArg), target_id: String(targetIdArg), relation_name: relationName, status: APPLY_PENDING },
        { limit: 1 }
      );
      if (dup && dup.length) return { result: false, msg: '该关系已提交过，等待管理员审核' };
      await db.collection(APPLY_COLLECTION).insertOne({
        source_id: String(sourceIdArg),
        target_id: String(targetIdArg),
        relation_name: relationName,
        status: APPLY_PENDING,
        created_by: openid,
        created_at: new Date(),
      });
      return { result: true, pending: true, msg: '已提交，审核通过后展示' };
    }

    // ── 我的待审核申请（提交页展示）──
    if (op === 'myApplies') {
      await ensureApplyCollection(ctx);
      const query = { created_by: openid, status: APPLY_PENDING };
      if (sourceIdArg) query.source_id = String(sourceIdArg);
      const { result: rows } = await db.collection(APPLY_COLLECTION).find(query, {
        sort: { created_at: -1 },
        limit: 50
      });
      return { result: true, data: rows || [] };
    }

    // ── 待审核列表 / 数量（管理员）──
    if (op === 'pendingList') {
      await ensureApplyCollection(ctx);
      const { result: rows } = await db.collection(APPLY_COLLECTION).find(
        { status: APPLY_PENDING },
        { sort: { created_at: -1 }, limit: 100 }
      );
      return { result: true, data: rows || [] };
    }
    if (op === 'pendingCount') {
      await ensureApplyCollection(ctx);
      const { result: total } = await db.collection(APPLY_COLLECTION).count({ status: APPLY_PENDING });
      return { result: true, count: total || 0 };
    }

    // ── 审核（管理员）：通过才双向写入关系；驳回只改状态保留记录 ──
    if (op === 'review') {
      await ensureApplyCollection(ctx);
      const applyId = ctx.args?.apply_id;
      const action = ctx.args?.action; // approve | reject
      if (!applyId || !['approve', 'reject'].includes(action)) {
        return { result: false, msg: '参数错误' };
      }
      const { result: apply } = await db.collection(APPLY_COLLECTION).findOne({ _id: applyId });
      if (!apply) return { result: false, msg: '申请不存在或已处理' };
      if (apply.status !== APPLY_PENDING) return { result: false, msg: '该申请已处理过' };
      const now = new Date();
      if (action === 'reject') {
        await db.collection(APPLY_COLLECTION).updateOne({ _id: applyId }, {
          $set: { status: APPLY_REJECTED, reviewed_by: openid, reviewed_at: now }
        });
        return { result: true, msg: '已驳回' };
      }
      const rules = await loadRules();
      if (!rules.some(r => r.name === apply.relation_name)) {
        return { result: false, msg: `关系类型[${apply.relation_name}]已不在规则中，无法通过（可驳回）` };
      }
      const { result: sourceCat } = await db.collection('cat').findOne({ _id: apply.source_id, deleted: { $ne: 1 } });
      const { result: targetCat } = await db.collection('cat').findOne({ _id: apply.target_id, deleted: { $ne: 1 } });
      if (!sourceCat || !targetCat) {
        return { result: false, msg: '猫咪已不存在，无法通过（可驳回）' };
      }
      // 审核前已有关系（例如管理员手动加过）则直接视为通过，不再重复写
      const existing = Array.isArray(sourceCat.relations) ? sourceCat.relations : [];
      if (!existing.some(r => r && String(r.cat_id) === String(apply.target_id))) {
        const pair = await applyPair(sourceCat, targetCat, apply.source_id, apply.target_id, apply.relation_name, rules);
        if (!pair.ok) return { result: false, msg: pair.msg || '写入关系失败' };
      }
      await db.collection(APPLY_COLLECTION).updateOne({ _id: applyId }, {
        $set: { status: APPLY_APPROVED, reviewed_by: openid, reviewed_at: now }
      });
      return { result: true, msg: '已通过' };
    }

    if (!['add', 'remove', 'update'].includes(op)) {
      return { result: false, msg: `未知操作: ${op}` };
    }

    // ── 管理员直接操作：add / remove / update（保持原行为）──
    const { result: sourceCat } = await db.collection('cat').findOne({ _id: sourceIdArg, deleted: { $ne: 1 } });
    const { result: targetCat } = await db.collection('cat').findOne({ _id: targetIdArg, deleted: { $ne: 1 } });

    if (!sourceCat || !targetCat) {
      return { result: false, msg: '猫咪ID无效，未找到对应记录' };
    }

    if (op === 'add' || op === 'update') {
      if (!relationName) return { result: false, msg: '缺少 relation_name' };
      const rules = await loadRules();
      // 严格检查规则是否存在 (防止配置没加载导致逻辑崩坏)
      const exists = rules.some(r => r.name === relationName);
      if (!exists) {
        console.error(`关系名[${relationName}]不在规则中。当前规则:`, rules.map(r=>r.name));
        return { result: false, msg: `关系类型[${relationName}]未定义，请先在后台添加` };
      }
      const pair = await applyPair(sourceCat, targetCat, sourceIdArg, targetIdArg, relationName, rules);
      if (!pair.ok) return { result: false, msg: pair.msg || '关系操作失败' };
      return {
        result: true,
        msg: op === 'add' ? '添加成功' : '编辑成功',
        data: { source_id: sourceIdArg, target_id: targetIdArg }
      };
    }

    if (op === 'remove') {
      const sourceRelOrig = Array.isArray(sourceCat.relations) ? sourceCat.relations : [];
      const targetRelOrig = Array.isArray(targetCat.relations) ? targetCat.relations : [];
      const sourceRelNew = removeRel(sourceRelOrig, targetIdArg);
      const targetRelNew = removeRel(targetRelOrig, sourceIdArg);

      // 乐观锁：同 applyPair
      const sourceVersion = typeof sourceCat.relationVersion === 'number' ? sourceCat.relationVersion : null
      const targetVersion = typeof targetCat.relationVersion === 'number' ? targetCat.relationVersion : null
      const versionCond = (v) => (v === null ? { $exists: false } : v)
      const { result: sourceClaim } = await db.collection('cat').updateMany(
        { _id: sourceCat._id, relationVersion: versionCond(sourceVersion) },
        { $set: { relations: sourceRelNew }, $inc: { relationVersion: 1 } }
      )
      if (!sourceClaim || !sourceClaim.matchedCount) return { result: false, msg: '关系已被其他编辑修改，请刷新重试' };
      try {
        const { result: targetClaim } = await db.collection('cat').updateMany(
          { _id: targetCat._id, relationVersion: versionCond(targetVersion) },
          { $set: { relations: targetRelNew }, $inc: { relationVersion: 1 } }
        )
        if (!targetClaim || !targetClaim.matchedCount) throw new Error('target relation version changed')
      } catch (err2) {
        await db.collection('cat').updateOne(
          { _id: sourceCat._id, relationVersion: (sourceVersion || 0) + 1 },
          { $set: { relations: sourceRelOrig }, $inc: { relationVersion: 1 } }
        )
        return { result: false, msg: '关系冲突，已回滚，请刷新重试' }
      }
      return {
        result: true,
        msg: '删除成功',
        data: { source_id: sourceIdArg, target_id: targetIdArg }
      };
    }

    return { result: false, msg: `未知操作: ${op}` };

  } catch (error) {
    // 日志
    console.error('关系编辑失败', error);
    return { result: false, msg: '关系操作失败', error: error.message || String(error) };
  }
};
