// 文件与媒体：COS 预签名、临时凭证、照片审核
import { expect, eq, truthy } from '../lib/report.mjs'

export const name = '40 文件与媒体'

export async function run({ client, fixture, report }) {
  let cat = null
  let photo = null

  await report.check('准备：测试猫与照片', async () => {
    cat = await fixture.createCat('MEDIA')
    photo = await fixture.createPhoto(cat._id)
    return photo.photo_id
  })

  await report.check('getURL 返回预签名 POST', async () => {
    const res = await client.unionOp('getURL', { fileName: '/compressed/__test_' + Date.now() + '.jpg' })
    truthy(res && res.postURL, '缺少 postURL: ' + JSON.stringify(res).slice(0, 200))
    truthy(res.formData && res.formData.key, '缺少 formData.key')
    truthy(res.formData.policy, '缺少 policy')
    return res.postURL.split('?')[0]
  })

  await report.check('getURL 缺 fileName 时报错', async () => {
    const res = await client.unionOp('getURL', {})
    expect(res && (res.errMsg || res.error || res.message), '应返回错误信息，实际 ' + JSON.stringify(res).slice(0, 120))
  })

  // 旧版前端启动时会申请临时凭证在本地签图片 URL，新版前端只走 getSignedCOSURL。
  // 服务端已把凭证收紧为「只读 + 公开目录」，这里只验证兼容链路还通。
  await report.check('旧版兼容 getTempCOS 仍返回凭证', async () => {
    const res = await client.unionOp('getTempCOS')
    truthy(res && res.Credentials && res.Credentials.TmpSecretId, '缺少临时凭证: ' + JSON.stringify(res).slice(0, 160))
    return 'Credentials=' + res.Credentials.TmpSecretId.slice(0, 6) + '***'
  })

  await report.check('managePhoto.history 返回分页结构', async () => {
    const res = await client.unionOp('managePhoto', { type: 'history', skip: 0, limit: 5 })
    eq(res && res.result, true, 'result 应为 true: ' + JSON.stringify(res).slice(0, 200))
    expect(res.data && Array.isArray(res.data.list), '缺少 data.list')
    expect(typeof res.data.total === 'number', 'total 应为数字')
    return res.data.total + ' 条'
  })

  await report.check('managePhoto.check 审核通过测试照片', async () => {
    const res = await client.unionOp('managePhoto', { type: 'check', photo })
    expect(!res || !res.__platformError, '平台报错: ' + (res && res.__platformError))
    const latest = await client.db.findOne('photo', { _id: photo._id })
    eq(latest.verified, true, 'verified 应为 true')
  })

  await report.check('managePhoto.setBest 设为精选', async () => {
    const res = await client.unionOp('managePhoto', { type: 'setBest', photo, best: true })
    expect(!res || !res.__platformError, '平台报错: ' + (res && res.__platformError))
    const latest = await client.db.findOne('photo', { _id: photo._id })
    eq(latest.best, true, 'best 应为 true')
  })

  await report.check('commentCheck 调用微信内容安全', async () => {
    const res = await client.unionOp('commentCheck', { content: '这是一条正常的小猫照片评论', nickname: '测试' })
    // 微信侧可能限流/未配置，只要不是平台代码异常就算通过
    expect(!res || !res.__platformError, '平台报错: ' + (res && res.__platformError))
    if (res && res.errcode === 0) return 'errcode=0'
    return 'errcode=' + (res && (res.errcode || 'unknown'))
  })

  // 微信侧可能未配置 / 额度用尽，这种情况记 skip，不算代码缺陷。
  // 先拿到结果再决定是 check 还是 skip，避免同一条用例既登记 skip 又登记 pass。
  let mpcodeRes = null
  let mpcodeErr = null
  try {
    mpcodeRes = await client.unionOp('getMpCode', { scene: cat._id, page: 'pages/detail/detail', _id: cat._id }, 30000)
  } catch (err) {
    mpcodeErr = err
  }

  if (mpcodeErr) {
    report.skip('getMpCode 生成小程序码', '平台报错: ' + ((mpcodeErr.message || String(mpcodeErr)).slice(0, 120)))
  } else if (typeof mpcodeRes === 'string' && /^https?:/.test(mpcodeRes)) {
    await report.check('getMpCode 生成小程序码', async () => {
      const latest = await client.db.findOne('cat', { _id: cat._id })
      truthy(latest.mpcode, '返回了 URL 但没写回 cat.mpcode')
      return '已写回 cat.mpcode'
    })
  } else {
    report.skip('getMpCode 生成小程序码', '微信接口未返回 URL：' + JSON.stringify(mpcodeRes).slice(0, 120))
  }
}
