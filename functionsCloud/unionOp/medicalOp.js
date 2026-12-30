// 医疗记录：疫苗、绝育、就诊、驱虫、伤病等
const { createInternalCtx } = require('./_helper.js')
const isManagerHandler = require('./isManager.js')
const deleteCosFilesHandler = require('./deleteCosFiles.js')

// 记录类型：vaccine 疫苗 / sterilize 绝育 / clinic 就诊 / deworm 驱虫 / injury 伤病 / other 其他
// 清单放在 _medicalTypes.js，新猫申请建档时也读同一份，避免两边漂移
const { MEDICAL_TYPES } = require('./_medicalTypes.js')

// 医疗记录照片上限（所有类型通用）
const MAX_PHOTOS = 3

// 只清理这只猫医疗照片目录（/medical/{catId}/文件名）下的文件，其他地址一律不删
function isCatMedicalPhoto(url, catId) {
  if (typeof url !== 'string' || !catId) return false
  try {
    const path = decodeURIComponent(new URL(url).pathname)
    const prefix = `/medical/${catId}/`
    if (!path.startsWith(prefix)) return false
    const name = path.slice(prefix.length)
    return !!name && !name.includes('/') && !name.includes('..')
  } catch (error) {
    return false
  }
}

// 只接受 http(s) 字符串 URL、去空去重、最多 3 张（防止老客户端或异常数据写入超大数组）
function normalizePhotos(input) {
  if (!Array.isArray(input)) return []
  const out = []
  for (const item of input) {
    if (typeof item !== 'string') continue
    const url = item.trim()
    if (!/^https?:\/\//i.test(url) || out.includes(url)) continue
    if (out.length >= MAX_PHOTOS) break
    out.push(url)
  }
  return out
}

// 尽力删除被移除/随记录删除的照片文件，失败不影响主流程
async function cleanupPhotos(ctx, urls, catId) {
  const targets = (Array.isArray(urls) ? urls : []).filter(url => isCatMedicalPhoto(url, catId))
  if (!targets.length) return
  try {
    await deleteCosFilesHandler(createInternalCtx(ctx, { photoUrls: targets }))
  } catch (error) {
    console.warn('[medicalOp] 照片清理失败（忽略）:', error && error.message)
  }
}

// 客户端可写字段白名单：按字段显式构造写入对象，不再整包落库
const WRITABLE_FIELDS = ['cat_id', 'type', 'title', 'record_date', 'hospital', 'description', 'expire_date', 'next_vaccine_date', 'owner', 'owner_openid', 'photos']
const TEXT_LIMITS = {
  cat_id: 64,
  type: 20,
  title: 50,
  hospital: 60,
  description: 1000,
  expire_date: 32,
  next_vaccine_date: 32,
  owner: 30,
  owner_openid: 128
}
const DATE_FIELDS = new Set(['record_date', 'expire_date', 'next_vaccine_date'])

// 从客户端数据里按白名单挑字段并清洗：_id / created_by / created_at / updated_at 只能由服务端写。
// 只返回传了的字段（update 走部分更新）；add 分支再给缺省字段补空串。
function pickRecordData(input) {
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {}
  const out = {}
  for (const field of WRITABLE_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(src, field)) continue
    const value = src[field]
    if (field === 'photos') {
      out.photos = normalizePhotos(value)
    } else if (DATE_FIELDS.has(field)) {
      out[field] = value instanceof Date ? value : (typeof value === 'string' ? value.trim().slice(0, 32) : '')
    } else {
      out[field] = typeof value === 'string' ? value.trim().slice(0, TEXT_LIMITS[field]) : ''
    }
  }
  return out
}

// 读接口只回展示所需字段：剔除服务端管理字段 created_by；
// owner_openid 是主导人的 openid，只给有编辑权限的管理员（>=2，编辑弹窗要回填主导人）看，其余人抹掉。
function publicRecord(record, canSeeOwnerOpenid) {
  if (!record || typeof record !== 'object') return record
  const out = Object.assign({}, record)
  delete out.created_by
  if (!canSeeOwnerOpenid) delete out.owner_openid
  return out
}

async function syncSterilization(db, catId) {
  const { result: records } = await db.collection('medical').find({
    cat_id: catId,
    type: 'sterilize',
    // 未审核的绝育记录（普通用户提交待审）不能影响猫的绝育状态
    verified: { $ne: false }
  }, {
    sort: { record_date: 1 },
    limit: 1
  })
  const firstRecord = records && records[0]
  const recordDate = firstRecord ? new Date(firstRecord.record_date) : null
  // 写 Date 对象而不是 toISOString()：cat.sterilized_time 在库里是 date 类型，
  // 混进字符串会让范围查询（统计页「本月绝育」）漏掉这条猫
  const sterilizedTime = recordDate && !Number.isNaN(recordDate.getTime())
    ? recordDate
    : null
  await db.collection('cat').updateOne({ _id: catId }, {
    $set: { sterilized: !!firstRecord, sterilized_time: sterilizedTime }
  })
}

module.exports = async (ctx) => {
  const openid = ctx.args.openid
  const operation = ctx.args.operation
  const db = ctx.cloud.db

  // 管理员判定（req 2：可写医疗记录）。读接口也用它决定是否回传 owner_openid（编辑弹窗回填用）
  let is_manager = false
  if (openid) {
    try {
      is_manager = await isManagerHandler(createInternalCtx(ctx, {
        openid: openid,
        req: 2
      }))
    } catch (error) {
      is_manager = false
    }
  }

  // 查询操作：所有用户可看（猫咪详情页展示时间线）
  if (operation === 'list') {
    const cat_id = ctx.args.cat_id
    if (!cat_id) {
      return { msg: '缺少猫咪ID', result: false }
    }
    const query = { cat_id: cat_id }
    if (ctx.args.type && MEDICAL_TYPES.includes(ctx.args.type)) {
      query.type = ctx.args.type
    }
    // 先审后发：普通用户只看已通过（历史记录无 verified 字段，视为已通过）；
    // 管理员管理页可带 include_unverified 看全部
    if (!(is_manager && ctx.args.include_unverified)) {
      query.verified = { $ne: false }
    }
    try {
      const { result: records } = await db.collection('medical').find(query, {
        sort: { record_date: -1 },
        limit: 200
      })
      return { msg: '获取成功', result: true, data: (records || []).map(record => publicRecord(record, is_manager)) }
    } catch (error) {
      return { msg: '获取失败', error, result: false }
    }
  }

  // 单条记录详情：所有用户可看（医疗记录详情页）
  if (operation === 'get') {
    const record_id = ctx.args.record_id
    if (!record_id) {
      return { msg: '缺少记录ID', result: false }
    }
    try {
      const { result: record } = await db.collection('medical').findOne({ _id: record_id })
      if (!record || (record.verified === false && !is_manager)) {
        return { msg: '记录不存在', result: false }
      }
      return { msg: '获取成功', result: true, data: publicRecord(record, is_manager) }
    } catch (error) {
      return { msg: '获取失败', error, result: false }
    }
  }

  // 添加医疗记录：登录用户都可提交（普通用户先审后发，管理员提交直接通过）
  if (operation === 'add') {
    if (!openid) {
      return { msg: '请先登录', result: false }
    }
    const recordData = pickRecordData(ctx.args.data)
    if (!recordData.cat_id || !recordData.type || !recordData.record_date) {
      return { msg: '缺少必要字段（猫咪、类型、日期）', result: false }
    }
    if (!MEDICAL_TYPES.includes(recordData.type)) {
      return { msg: '未知的记录类型', result: false }
    }

    const now = new Date()
    const verified = !!is_manager
    for (const field of ['title', 'hospital', 'description', 'expire_date', 'next_vaccine_date', 'owner', 'owner_openid']) {
      if (recordData[field] === undefined) recordData[field] = ''
    }
    if (recordData.photos === undefined) recordData.photos = []
    recordData.verified = verified
    recordData.created_by = openid
    recordData.created_at = now
    recordData.updated_at = now
    if (verified) {
      recordData.checked_by = openid
      recordData.check_time = now
    }

    try {
      const { result } = await db.collection('medical').insertOne(recordData)

      // 只有已通过（管理员直写）的绝育记录才同步猫的绝育状态，待审记录等审核通过后再算
      if (recordData.type === 'sterilize' && verified) {
        await syncSterilization(db, recordData.cat_id)
      }

      return {
        msg: verified ? '添加成功' : '已提交，等待审核',
        result: true,
        data: result,
        pending: !verified
      }
    } catch (error) {
      return { msg: '添加失败', error, result: false }
    }
  }

  // 以下操作需要管理员权限（与疫苗管理同级：>=2）
  if (!is_manager) {
    return { msg: 'not a manager', result: false }
  }

  // 待审核列表（管理员）：普通用户提交的医疗记录，先审后发
  if (operation === 'pendingList') {
    try {
      const { result: records } = await db.collection('medical').find(
        { verified: false },
        { sort: { created_at: -1 }, limit: 100 }
      )
      const list = (records || []).map(record => {
        const out = publicRecord(record, true)
        out.submitted_by = record.created_by || ''
        out.submitted_at = record.created_at || null
        return out
      })
      return { msg: '获取成功', result: true, data: list }
    } catch (error) {
      return { msg: '获取失败', error, result: false }
    }
  }

  // 待审核数量（管理员，供关于页红点）
  if (operation === 'pendingCount') {
    try {
      const { result: total } = await db.collection('medical').count({ verified: false })
      return { msg: '获取成功', result: true, count: total || 0 }
    } catch (error) {
      return { msg: '获取失败', error, result: false }
    }
  }

  // 审核通过（管理员）：置为已通过；绝育记录通过后才同步猫的绝育状态
  if (operation === 'approve') {
    const record_id = ctx.args.record_id
    if (!record_id) {
      return { msg: '缺少记录ID', result: false }
    }
    try {
      const { result: record } = await db.collection('medical').findOne({ _id: record_id })
      if (!record) return { msg: '记录不存在', result: false }
      const now = new Date()
      await db.collection('medical').updateOne({ _id: record_id }, {
        $set: { verified: true, checked_by: openid, check_time: now, updated_at: now }
      })
      if (record.type === 'sterilize') {
        await syncSterilization(db, record.cat_id)
      }
      return { msg: '已通过', result: true }
    } catch (error) {
      return { msg: '操作失败', error, result: false }
    }
  }

  // 审核驳回（管理员）：删除待审记录并清理其照片
  if (operation === 'reject') {
    const record_id = ctx.args.record_id
    if (!record_id) {
      return { msg: '缺少记录ID', result: false }
    }
    try {
      const { result: record } = await db.collection('medical').findOne({ _id: record_id })
      if (!record) return { msg: '记录不存在', result: false }
      await db.collection('medical').deleteOne({ _id: record_id })
      await cleanupPhotos(ctx, record.photos, record.cat_id)
      if (record.type === 'sterilize') {
        await syncSterilization(db, record.cat_id)
      }
      return { msg: '已驳回', result: true }
    } catch (error) {
      return { msg: '操作失败', error, result: false }
    }
  }

  // 更新医疗记录
  if (operation === 'update') {
    const record_id = ctx.args.record_id
    const input = ctx.args.data
    if (!record_id || !input || typeof input !== 'object' || Array.isArray(input)) {
      return { msg: '缺少记录ID或数据', result: false }
    }
    if (input.cat_id !== undefined) {
      return { msg: '不能修改记录所属猫咪', result: false }
    }
    const recordData = pickRecordData(input)
    if (recordData.type !== undefined && !MEDICAL_TYPES.includes(recordData.type)) {
      return { msg: '未知的记录类型', result: false }
    }
    recordData.updated_at = new Date()

    try {
      const { result: oldRecord } = await db.collection('medical').findOne({ _id: record_id })
      if (!oldRecord) return { msg: '记录不存在', result: false }
      const wasSterilization = oldRecord.type === 'sterilize'
      const nextType = recordData.type !== undefined ? recordData.type : oldRecord.type
      const catId = oldRecord.cat_id

      // 照片：不传则保持原样（兼容旧版前端，避免老客户端保存时冲掉照片）；
      // 传了 pickRecordData 里已按 normalizePhotos 规范化。所有类型都支持，改类型时照片原样保留（旧记录可随时补图）

      const { result } = await db.collection('medical').updateOne({
        _id: record_id
      }, {
        $set: recordData
      })

      // 被移除的照片同步从 COS 删掉，避免留下孤儿文件
      const oldPhotos = Array.isArray(oldRecord.photos) ? oldRecord.photos : []
      const keptPhotos = Array.isArray(recordData.photos) ? recordData.photos : oldPhotos
      const removedPhotos = oldPhotos.filter(url => !keptPhotos.includes(url))
      await cleanupPhotos(ctx, removedPhotos, catId)
      if (wasSterilization || nextType === 'sterilize') {
        await syncSterilization(db, catId)
      }
      return { msg: '更新成功', result: true, data: result }
    } catch (error) {
      return { msg: '更新失败', error, result: false }
    }
  }

  // 删除医疗记录
  if (operation === 'remove') {
    const record_id = ctx.args.record_id
    if (!record_id) {
      return { msg: '缺少记录ID', result: false }
    }
    try {
      const { result: oldRecord } = await db.collection('medical').findOne({ _id: record_id })
      if (!oldRecord) return { msg: '记录不存在', result: false }
      const { result } = await db.collection('medical').deleteOne({
        _id: record_id
      })
      // 记录删掉后，照片文件一并清理
      await cleanupPhotos(ctx, oldRecord.photos, oldRecord.cat_id)
      if (oldRecord.type === 'sterilize') {
        await syncSterilization(db, oldRecord.cat_id)
      }
      return { msg: '删除成功', result: true, data: result }
    } catch (error) {
      return { msg: '删除失败', error, result: false }
    }
  }

  return { msg: '未知操作', result: false }
}

// 新猫审核通过时会把申请里带的医疗记录批量落库，落完得按同一套规则重算绝育状态
// （cat.sterilized / sterilized_time 的唯一可信来源就是 sterilize 记录的最早日期）。
module.exports.syncSterilization = syncSterilization
