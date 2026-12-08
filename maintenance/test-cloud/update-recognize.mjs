// 一次性脚本：把 MeowID 识猫配置写进线上 setting 集合（_id = "pages"）
// 用法：node maintenance/test-cloud/update-recognize.mjs
// 前置：testRunner 云函数已部署（否则先 node maintenance/test-cloud/run.mjs --deploy）

import { createClient } from './lib/cloud.mjs'

const RECOGNIZE = {
  showRecognizeBtn: true,
  apiBase: 'https://platform.meowid.net',
  projectId: '0627e727-c9c1-4194-a896-545c5106b676',
  apiKey: 'mk_live_7f530ff5217c0123_LiHDRBN8vZb3IhP7IGEiYQZkJLsrRQyTkQYCh2geOng',
  topK: 3,
}

const client = createClient()

async function main() {
  // 1. 确认 testRunner 可用
  try {
    await client.runner({ action: 'ping' })
  } catch (err) {
    console.error('无法连接 testRunner：', err && err.message)
    console.error('请先部署：node maintenance/test-cloud/run.mjs --deploy')
    process.exit(1)
  }

  // 2. 读当前 setting
  const row = await client.db.findOne('setting', { _id: 'pages' })
  console.log('当前 setting.recognize =', JSON.stringify(row && row.recognize, null, 2))

  // 3. 更新 recognize 字段
  const count = await client.db.update('setting', { _id: 'pages' }, { recognize: RECOGNIZE })
  console.log('更新影响记录数 =', count)

  // 4. 复核
  const after = await client.db.findOne('setting', { _id: 'pages' })
  console.log('更新后 setting.recognize =', JSON.stringify(after && after.recognize, null, 2))
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err)
  process.exit(1)
})
