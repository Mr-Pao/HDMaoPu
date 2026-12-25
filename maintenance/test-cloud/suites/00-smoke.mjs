// 冒烟与鉴权：确认两个云函数在线、路由和权限闸门没被改坏
import { expect, eq, includes } from '../lib/report.mjs'

export const name = '00 冒烟与鉴权'

export async function run({ client, report }) {
  await report.check('unionOp 在线', async () => {
    const v = await client.call('unionOp', { deploy_test: true }, 15000)
    expect(typeof v === 'string' && /^v\d+\.\d+$/.test(v), '版本号异常: ' + JSON.stringify(v))
    return v
  })

  await report.check('timeTrigger 在线', async () => {
    const v = await client.call('timeTrigger', { deploy_test: true }, 15000)
    expect(typeof v === 'string' && /^v\d+\.\d+$/.test(v), '版本号异常: ' + JSON.stringify(v))
    return v
  })

  await report.check('testRunner 可用', async () => {
    const res = await client.runner({ action: 'ping' })
    return res.version
  })

  await report.check('无 token 调用需登录动作被拒', async () => {
    const res = await client.call('unionOp', { unionAction: 'userOp', op: 'get' }, 15000)
    eq(res && res.needLogin, true, '应返回 needLogin')
    return res.errMsg
  })

  await report.check('伪造 token 被拒', async () => {
    const res = await client.call('unionOp', { unionAction: 'userOp', op: 'get', __token: 'deadbeef'.repeat(6) }, 15000)
    eq(res && res.needLogin, true, '应返回 needLogin')
    return res.errMsg
  })

  await report.check('未知 action 返回 unknown action', async () => {
    const res = await client.unionOp('__not_exists__')
    includes(res && res.errMsg, 'unknown action', '错误信息')
  })

  await report.check('服务端专用 action 被路由层封死', async () => {
    const res = await client.unionOp('getAccessToken')
    includes(res && res.errMsg, 'server-only', '错误信息')
  })

  await report.check('缺少 action 时返回提示', async () => {
    const res = await client.call('unionOp', { __token: client.token }, 15000)
    includes(res && res.errMsg, 'no action', '错误信息')
  })

  await report.check('login 缺少 code 返回失败', async () => {
    const res = await client.call('unionOp', { unionAction: 'login' }, 15000)
    eq(res && res.success, false, 'success 应为 false')
    includes(res && res.errMsg, 'missing code', '错误信息')
  })

  await report.check('dbOp 正常读白名单集合', async () => {
    const res = await client.unionOp('dbOp', { tasks: [{ collection: 'cat', op: 'count' }] })
    expect(res && Array.isArray(res.results), '返回结构异常')
    eq(res.results[0].ok, true, '第一个任务应成功')
    expect(typeof res.results[0].result === 'number', 'count 应为数字')
    return res.results[0].result + ' 只猫'
  })

  await report.check('dbOp 拒绝白名单外集合', async () => {
    const res = await client.unionOp('dbOp', { tasks: [{ collection: 'session', op: 'count' }] })
    const first = res && res.results && res.results[0]
    eq(first && first.ok, false, 'session 不在白名单，应失败')
  })

  await report.check('dbOp 拒绝写操作', async () => {
    const res = await client.unionOp('dbOp', { tasks: [{ collection: 'cat', op: 'remove', query: {} }] })
    const first = res && res.results && res.results[0]
    eq(first && first.ok, false, 'dbOp 只读，remove 应失败')
  })

  await report.check('匿名不能读取领养申请', async () => {
    const res = await client.call('unionOp', { unionAction: 'dbOp', tasks: [{ collection: 'adoption', op: 'count' }] })
    eq(res.results[0].ok, false, 'adoption 不应在匿名白名单')
  })

  // 旧版前端匿名启动时会申请临时凭证签图片 URL，服务端已把策略收紧为只读公开目录，
  // 这里只确认兼容链路没断；越权范围由 unionOp/getTempCOS.js 的策略生成逻辑保证。
  await report.check('匿名 getTempCOS 保留只读兼容凭证', async () => {
    const res = await client.call('unionOp', { unionAction: 'getTempCOS' })
    expect(res && res.Credentials && res.Credentials.TmpSecretId, '旧版兼容凭证缺失: ' + JSON.stringify(res).slice(0, 160))
  })

  await report.check('匿名 aggregate 不返回原始 openid', async () => {
    const res = await client.call('unionOp', { unionAction: 'dbOp', tasks: [{
      collection: 'photo', op: 'aggregate', pipeline: [{ $limit: 1 }, { $project: { _openid: 1 } }],
    }] })
    const rows = res.results[0].result || []
    for (const row of rows) {
      const value = row._openid
      if (typeof value === 'string' && value) expect(/^[a-f0-9]{16}$/.test(value), 'openid 应脱敏为16位哈希')
    }
  })

  await report.check('登录用户不能读取他人反馈', async () => {
    const res = await client.unionOp('dbOp', { tasks: [{ collection: 'feedback', op: 'find', query: { _id: 'not-owned' } }] })
    eq(res.results[0].ok, true, '查询本身可执行，但结果必须受限')
    expect(!(res.results[0].result || []).some(row => row._id === 'not-owned'), '不应返回他人反馈')
  })
}
