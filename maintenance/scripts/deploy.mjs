// 一键部署：同步种子数据 → 部署两个云函数 → 灌入初始数据。
//
// 用法: npm run deploy
// 前置: 已装 cpt（CloudPiloT）并执行过 cpt login

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const CONFIG_PATH = path.join(ROOT, 'cloudbaserc.json')
if (!fs.existsSync(CONFIG_PATH)) {
  console.error('缺少 cloudbaserc.json。先复制模板再把 env 改成你的环境名称：')
  console.error('  cp cloudbaserc.example.json cloudbaserc.json')
  process.exit(1)
}
const ENV_NAME = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')).env
const ASK_CREATE = process.stdout.isTTY

function cptBin() {
  for (const name of ['cpt.exe', 'cpt']) {
    const local = path.join(ROOT, name)
    if (fs.existsSync(local)) return local
  }
  return process.platform === 'win32' ? 'cpt.exe' : 'cpt'
}

const CPT = cptBin()

function run(args, { capture = false } = {}) {
  const res = spawnSync(CPT, args, {
    cwd: ROOT,
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    encoding: 'utf8',
  })
  if (res.status !== 0) {
    console.error(`\n命令失败: cpt ${args.join(' ')}\n${((res.stdout || '') + (res.stderr || '')).slice(-2000)}`)
    process.exit(res.status || 1)
  }
  if (capture) return (res.stdout || '') + (res.stderr || '')
  if (res.status !== 0) {
    console.error(`\n命令失败: cpt ${args.join(' ')}`)
    process.exit(res.status || 1)
  }
  return ''
}

// 1. 种子数据：maintenance/initDatabase 是唯一数据源，转成 JS 模块（cpt 只打包 .js）
// 支持 .json（jsonl，每行一个文档）与 .jsonl（每行一个文档）两种扩展名。
function syncSeed() {
  const src = path.join(ROOT, 'maintenance/initDatabase')
  const read = (name) => {
    const file = [name, name.replace(/\.json$/, '.jsonl')].find((f) => fs.existsSync(path.join(src, f)))
    if (!file) return []
    return fs.readFileSync(path.join(src, file), 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => JSON.parse(line))
  }
  const data = {
    science: read('science.json'),
    setting: read('setting.json'),
    cat: read('cat.json'),
    photo: read('photo.json'),
    comment: read('comment.json'),
    news: read('news.json'),
  }
  const out = '// 由 maintenance/scripts/deploy.mjs 从 maintenance/initDatabase 生成，勿手改。\n'
    + `module.exports = ${JSON.stringify(data, null, 2)}\n`
  fs.writeFileSync(path.join(ROOT, 'functionsCloud/unionOp/seedData.js'), out)
  const parts = Object.entries(data).map(([k, v]) => `${k} ${v.length} 条`).join(' / ')
  console.log(`种子数据已生成 → functionsCloud/unionOp/seedData.js（${parts}）`)
}

// 2. 远端已有哪些函数（输出带 ANSI 颜色和进度帧，先洗掉）
function remoteFunctions() {
  const raw = run(['cloudbase', 'fn', 'list', '-e', ENV_NAME], { capture: true })
  const out = raw.replace(/\u001b\[[0-9;]*m/g, '').replace(/\r/g, '\n')
  if (/未登录|请先登录|login/i.test(out)) {
    console.error('还没登录，先执行: cpt login -a <APPID> -k <私钥>')
    process.exit(1)
  }
  const names = []
  for (const line of out.split('\n')) {
    const cell = line.split('|')[1]
    if (!cell) continue
    const name = cell.trim()
    if (/^[A-Za-z][A-Za-z0-9_-]*$/.test(name) && name !== '函数名称') names.push(name)
  }
  return names
}

const FUNCTIONS = ['unionOp', 'timeTrigger']

syncSeed()
const existing = remoteFunctions()

for (const name of FUNCTIONS) {
  const args = ['cloudbase', 'fn', 'deploy', name, '-e', ENV_NAME]
  if (!existing.includes(name)) {
    if (!ASK_CREATE) {
      console.error(`函数 ${name} 还不存在，首次创建需要在终端里运行（会让选运行环境）：`)
      console.error(`  cpt cloudbase fn deploy ${name} -e ${ENV_NAME} --create`)
      process.exit(1)
    }
    console.log(`\n首次创建 ${name}：下一步会问你运行环境，选 NODE JS 18 回车即可`)
    args.push('--create')
  } else {
    console.log(`\n更新 ${name}`)
  }
  run(args)
}

// 3. 灌初始数据（幂等：集合非空会跳过；initData 要求 MP_SECRET 口令，从环境变量取）
console.log('\n初始化数据库')
const initSecret = process.env.MP_SECRET || ''
if (!initSecret) {
  console.error('缺少 MP_SECRET 环境变量，跳过 initData（云函数 initData 已要求口令校验）。')
} else {
  const initOutput = run(['cloudbase', 'fn', 'invoke', 'unionOp', '-e', ENV_NAME, '-p', `unionAction=initData&secret=${initSecret}`], { capture: true })
  let initResult = null
  try { initResult = JSON.parse(initOutput) } catch (e) {
    const match = initOutput.match(/\{[\s\S]*\}/)
    if (match) { try { initResult = JSON.parse(match[0]) } catch (ignored) {} }
  }
  if (!initResult || initResult.ok !== true) {
    console.error('initData 未返回 ok:true，停止清理种子文件。输出：' + initOutput.slice(-2000))
    process.exit(1)
  }
}

// 4. 清理 seedData.js 并重部署一次，让线上运行时包不再常驻 300KB+ 科普数据（只在首次灌库时需要）
//    initData 是幂等的：集合已有数据就跳过，所以这里删掉后重打一个干净包是安全的。
const seedFile = path.join(ROOT, 'functionsCloud/unionOp/seedData.js')
if (initSecret && fs.existsSync(seedFile)) {
  fs.unlinkSync(seedFile)
  console.log('\n已删除 seedData.js，重新部署 unionOp（干净运行时包，不再携带初始化数据）')
  run(['cloudbase', 'fn', 'deploy', 'unionOp', '-e', ENV_NAME])
} else {
  console.log('\n未灌入初始数据，保留 seedData.js（下次部署仍会随包上传）')
}

console.log('\n完成。再配好定时触发器（控制台，见部署文档第四节），照片异步处理才会生效。')
