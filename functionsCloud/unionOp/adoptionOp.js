// 领养流程：申请、审核、状态跟踪
const crypto = require('crypto')
const { createInternalCtx } = require('./_helper.js')
const isManagerHandler = require('./isManager.js')
// V2 成就：提交领养申请（foster）/ 领养通过（adoption）
const { awardMetrics } = require('./achievementV2.js')

// 申请文本长度上限（先 trim 再截断）
const MAX_APPLICANT_NAME = 30
const MAX_CONTACT = 60
const MAX_REASON = 500

function cleanText(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

// 状态说明：
// pending   待审核（申请领养）
// reviewing 审核中（管理员已受理，猫咪仍可接受其他人申请）
// approved  已通过（猫咪标记为已领养）
// rejected  已拒绝
// cancelled 已撤销（申请人主动撤销）

module.exports = async (ctx) => {
  const openid = ctx.args.openid
  if (!openid) {
    return { msg: '未登录', result: false }
  }
  const operation = ctx.args.operation
  const db = ctx.cloud.db

  // 提交领养申请（普通用户）
  if (operation === 'apply') {
    const input = ctx.args.data || {}
    const cat_id = typeof input.cat_id === 'string' ? input.cat_id.trim().slice(0, 64) : ''
    const applicant_name = cleanText(input.applicant_name, MAX_APPLICANT_NAME)
    const contact = cleanText(input.contact, MAX_CONTACT)
    const reason = cleanText(input.reason, MAX_REASON)
    if (!cat_id || !applicant_name || !contact || !reason) {
      return { msg: '缺少必要字段（猫咪、姓名、联系方式、申请理由）', result: false }
    }

    // 校验猫咪存在且处于"寻找领养中"
    const { result: cat } = await db.collection('cat').findOne({ _id: cat_id })
    if (!cat || cat.deleted === 1) {
      return { msg: '猫咪不存在', result: false }
    }
    if (cat.adopt !== 2) {
      return { msg: '这只猫猫目前不在寻找领养中', result: false }
    }

    // 防止重复提交进行中的申请（待审核或审核中）
    const { result: existCount } = await db.collection('adoption').count({
      cat_id: cat_id,
      applicant_openid: openid,
      status: { $in: ['pending', 'reviewing'] }
    })
    if (existCount > 0) {
      return { msg: '你已提交过申请，请耐心等待审核', result: false }
    }

    // 同一人同一只猫固定 _id：并发提交时由 _id 唯一约束保证只落一条（同点赞的幂等写法），
    // 不再依赖「先 count 再 insert」的竞态。
    const _id = 'adopt_' + crypto.createHash('sha256').update(`${openid}\0${cat_id}`).digest('hex').slice(0, 40)
    const now = new Date()
    const adoptionData = {
      cat_id: cat_id,
      cat_name: cat.name || '',
      applicant_openid: openid,
      applicant_name: applicant_name,
      contact: contact,
      reason: reason,
      status: 'pending',
      apply_time: now,
      review_time: null,
      reviewer_openid: null,
      review_note: '',
      timeline: [{
        status: 'pending',
        time: now,
        note: '提交领养申请',
        operator: openid
      }],
      created_at: now,
      updated_at: now
    }

    try {
      const { result } = await db.collection('adoption').insertOne(Object.assign({ _id }, adoptionData))
      // V2 成就「临时家长」：提交过领养申请（任意状态）
      try { await awardMetrics(db, openid, ['foster']) } catch (e) { /* 成就失败不影响申请 */ }
      return { msg: '申请已提交，请等待管理员审核', result: true, data: result }
    } catch (error) {
      // _id 冲突：要么并发重复申请还在进行中，要么这条申请此前已被拒绝/撤销
      let existing = null
      try {
        existing = (await db.collection('adoption').findOne({ _id })).result
      } catch (e) {
        existing = null
      }
      if (!existing) {
        return { msg: '提交失败', error, result: false }
      }
      if (existing.status !== 'rejected' && existing.status !== 'cancelled') {
        return { msg: '你已提交过申请，请耐心等待审核', result: false }
      }
      // 之前被拒绝/撤销过：按条件原子重开同一条申请，保留历史时间线
      const reopenAt = new Date()
      const timeline = Array.isArray(existing.timeline) ? existing.timeline.slice() : []
      timeline.push({
        status: 'pending',
        time: reopenAt,
        note: '重新提交领养申请',
        operator: openid
      })
      try {
        const { result: claim } = await db.collection('adoption').updateOne(
          { _id, status: existing.status },
          {
            $set: {
              cat_name: cat.name || '',
              applicant_name: applicant_name,
              contact: contact,
              reason: reason,
              status: 'pending',
              apply_time: reopenAt,
              review_time: null,
              reviewer_openid: null,
              review_note: '',
              timeline: timeline,
              updated_at: reopenAt
            }
          }
        )
        if (!claim || !claim.matchedCount) {
          return { msg: '你已提交过申请，请耐心等待审核', result: false }
        }
        try { await awardMetrics(db, openid, ['foster']) } catch (e) { /* 成就失败不影响申请 */ }
        return { msg: '申请已提交，请等待管理员审核', result: true, data: { _id } }
      } catch (updateError) {
        return { msg: '提交失败', error: updateError, result: false }
      }
    }
  }

  // 我的申请列表（普通用户）
  if (operation === 'listMine') {
    try {
      const { result: list } = await db.collection('adoption').find({
        applicant_openid: openid
      }, {
        sort: { apply_time: -1 },
        limit: 100
      })
      return { msg: '获取成功', result: true, data: list }
    } catch (error) {
      return { msg: '获取失败', error, result: false }
    }
  }

  // 撤销申请（申请人本人，仅待审核状态可撤销）
  if (operation === 'cancel') {
    const adoption_id = ctx.args.adoption_id
    if (!adoption_id) {
      return { msg: '缺少申请ID', result: false }
    }
    const { result: adoption } = await db.collection('adoption').findOne({ _id: adoption_id })
    if (!adoption) {
      return { msg: '申请不存在', result: false }
    }
    if (adoption.applicant_openid !== openid) {
      return { msg: '只能撤销自己的申请', result: false }
    }
    if (adoption.status !== 'pending' && adoption.status !== 'reviewing') {
      return { msg: '当前状态不可撤销', result: false }
    }

    const now = new Date()
    const timeline = adoption.timeline || []
    timeline.push({
      status: 'cancelled',
      time: now,
      note: '申请人撤销申请',
      operator: openid
    })

    try {
      await db.collection('adoption').updateOne({ _id: adoption_id }, {
        $set: { status: 'cancelled', timeline: timeline, updated_at: now }
      })
      return { msg: '已撤销', result: true }
    } catch (error) {
      return { msg: '撤销失败', error, result: false }
    }
  }

  // 领养申请列表（管理员，可按状态/猫咪筛选）
  if (operation === 'list') {
    const is_manager = await isManagerHandler(createInternalCtx(ctx, {
      openid: openid,
      req: 1
    }))
    if (!is_manager) {
      return { msg: 'not a manager', result: false }
    }

    const query = {}
    if (ctx.args.status) {
      query.status = ctx.args.status
    }
    if (ctx.args.cat_id) {
      query.cat_id = ctx.args.cat_id
    }

    try {
      const { result: list } = await db.collection('adoption').find(query, {
        sort: { apply_time: -1 },
        limit: 200
      })
      return { msg: '获取成功', result: true, data: list }
    } catch (error) {
      return { msg: '获取失败', error, result: false }
    }
  }

  // 待审核申请数量（管理员）
  if (operation === 'countPending') {
    const is_manager = await isManagerHandler(createInternalCtx(ctx, {
      openid: openid,
      req: 1
    }))
    if (!is_manager) {
      return { msg: 'not a manager', result: false }
    }
    try {
      const { result: count } = await db.collection('adoption').count({ status: 'pending' })
      return { msg: '获取成功', result: true, data: count }
    } catch (error) {
      return { msg: '获取失败', error, result: false }
    }
  }

  // 补充审核过程记录（管理员，仅审核中状态，不改变申请状态）
  if (operation === 'addNote') {
    const is_manager = await isManagerHandler(createInternalCtx(ctx, {
      openid: openid,
      req: 2
    }))
    if (!is_manager) {
      return { msg: 'not a manager', result: false }
    }

    const { adoption_id, note } = ctx.args
    if (!adoption_id || !note || !note.trim()) {
      return { msg: '缺少申请ID或记录内容', result: false }
    }

    const { result: adoption } = await db.collection('adoption').findOne({ _id: adoption_id })
    if (!adoption) {
      return { msg: '申请不存在', result: false }
    }
    if (adoption.status !== 'reviewing') {
      return { msg: '只有审核中的申请可以补充记录', result: false }
    }

    const now = new Date()
    const timeline = adoption.timeline || []
    timeline.push({
      status: 'reviewing',
      time: now,
      note: note.trim(),
      operator: openid
    })

    try {
      await db.collection('adoption').updateOne({ _id: adoption_id }, {
        $set: { timeline: timeline, updated_at: now }
      })
      return { msg: '记录已补充', result: true }
    } catch (error) {
      return { msg: '补充记录失败', error, result: false }
    }
  }

  // 审核申请（管理员）
  if (operation === 'review') {
    const is_manager = await isManagerHandler(createInternalCtx(ctx, {
      openid: openid,
      req: 2
    }))
    if (!is_manager) {
      return { msg: 'not a manager', result: false }
    }

    const { adoption_id, action, note } = ctx.args
    if (!adoption_id || !['approve', 'reject', 'processing'].includes(action)) {
      return { msg: '参数错误', result: false }
    }

    const { result: adoption } = await db.collection('adoption').findOne({ _id: adoption_id })
    if (!adoption) {
      return { msg: '申请不存在', result: false }
    }
    if (adoption.status !== 'pending' && adoption.status !== 'reviewing') {
      return { msg: '该申请已被处理', result: false }
    }
    // 开始审核只能从待审核发起
    if (action === 'processing' && adoption.status !== 'pending') {
      return { msg: '该申请已在审核中', result: false }
    }

    const now = new Date()
    const newStatus = action === 'approve' ? 'approved' : (action === 'processing' ? 'reviewing' : 'rejected')
    const defaultNote = action === 'approve' ? '审核通过' : (action === 'processing' ? '申请已受理，审核中' : '审核未通过')
    const timeline = adoption.timeline || []
    timeline.push({
      status: newStatus,
      time: now,
      note: note || defaultNote,
      operator: openid
    })

    // 猫的领养状态是跨文档条件更新，adoption 写失败时要按领养前快照回滚；
    // 回滚条件带上 adopt_time 时间戳，避免误改掉别人刚写入的状态。
    const rollbackCat = async () => {
      try {
        // 条件带 Date 类型的 adopt_time，_adapter.updateOne 只收等值标量条件，这里走 updateMany（条件含 _id，只命中一条）
        await db.collection('cat').updateMany(
          { _id: adoption.cat_id, adopt_time: now },
          { $set: { adopt: previousCat && previousCat.adopt != null ? previousCat.adopt : 0, adopt_time: previousCat ? (previousCat.adopt_time || null) : null } }
        )
      } catch (err) {
        console.error('[adoptionOp] 回滚猫领养状态失败:', adoption.cat_id, err)
      }
    }

    let previousCat = null
    let catClaimed = false
    let adoptionClaimed = false
    try {
      if (action === 'approve') {
        const { result: beforeCat } = await db.collection('cat').findOne({ _id: adoption.cat_id })
        previousCat = beforeCat
        // 条件含 $or，走 updateMany（带 _id，只命中这一只猫），保留「未领养才认领」的原子性
        const { result: catClaim } = await db.collection('cat').updateMany(
          { _id: adoption.cat_id, $or: [{ adopt: { $ne: 1 } }, { adopt: null }] },
          { $set: { adopt: 1, adopt_time: now } }
        )
        if (!catClaim || !catClaim.matchedCount) return { msg: '该猫已被其他申请领养', result: false }
        catClaimed = true
      }
      // 条件含 status $in，走 updateMany（带 _id，只命中这一条），保状态机原子抢占
      const { result: claim } = await db.collection('adoption').updateMany(
        { _id: adoption_id, ...(action === 'processing' ? { status: 'pending' } : { status: { $in: ['pending', 'reviewing'] } }) },
        {
        $set: {
          status: newStatus,
          review_time: now,
          reviewer_openid: openid,
          review_note: note || '',
          timeline: timeline,
          updated_at: now
        }
      })
      if (!claim || !claim.matchedCount) {
        if (catClaimed) await rollbackCat()
        return { msg: '申请状态已变化，请刷新后重试', result: false }
      }
      adoptionClaimed = true

      // V2 成就「从此有家」：领养申请审核通过，给申请人触发（失败只记日志，不影响审核结果）
      if (action === 'approve' && adoption.applicant_openid) {
        try { await awardMetrics(db, adoption.applicant_openid, ['adoption']) } catch (e) { /* 同上 */ }
      }

      // 审核通过：猫咪已原子认领，同猫其他待审核申请自动拒绝
      if (action === 'approve') {
        const { result: others } = await db.collection('adoption').find({
          cat_id: adoption.cat_id,
          status: { $in: ['pending', 'reviewing'] },
          _id: { $ne: adoption_id }
        })
        for (const other of (others || [])) {
          const otherTimeline = other.timeline || []
          otherTimeline.push({
            status: 'rejected',
            time: now,
            note: '该猫猫已被其他申请人领养',
            operator: openid
          })
          await db.collection('adoption').updateOne({ _id: other._id }, {
            $set: {
              status: 'rejected',
              review_time: now,
              reviewer_openid: openid,
              review_note: '该猫猫已被其他申请人领养',
              timeline: otherTimeline,
              updated_at: now
            }
          })
        }
      }

      return { msg: action === 'approve' ? '已通过，猫咪标记为已领养' : (action === 'processing' ? '已标记为审核中' : '已拒绝'), result: true }
    } catch (error) {
      // 只回滚「猫已认领但申请单没写成功」的半成品状态；
      // 申请单已落库后再异常（例如同猫其他申请批量拒绝失败）不回滚，避免把通过的审核又撤销掉。
      if (catClaimed && !adoptionClaimed) await rollbackCat()
      console.error('[adoptionOp] 审核操作异常:', adoption_id, error)
      return { msg: '审核操作失败', result: false }
    }
  }

  return { msg: '未知操作', result: false }
}
