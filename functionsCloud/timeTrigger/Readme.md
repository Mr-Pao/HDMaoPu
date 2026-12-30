# timeTrigger 云函数（支付宝云）

定时触发的统一入口，并行跑 5 个子 handler：

| handler | 作用 |
|---|---|
| `countPhoto.js` | 统计每只猫的精选/总照片数 |
| ~~`getBadgeRank.js`~~ | 旧猫猫徽章排行榜（已随猫猫徽章功能移除） |
| `getPhotoRank.js` | 照片排行榜（每日 0 点更新，北京时间） |
| `getTempCOS.js` | 临时 COS 缓存 |
| `hubReport.js` | 友链中心状态上报 |
| `photoProcess.js` | **照片自动处理**（纯 JS 压缩 + 上传 + 回写压缩图，不生成水印） |

入口是 `exports.main(event)`，db / functions / httpclient 统一由 `_adapter.js` 包装成 `ctx.cloud`。

## 部署要求

控制台必须配置：

| 配置项 | 值 | 原因 |
|---|---|---|
| 内存 | **1024 MB** | jimp + 双字体（opentype.js + svg2png-wasm）+ cos-sdk 同时加载，512MB 会 OOM |
| 超时 | **60 s** | photoProcess 内部 `TOTAL_BUDGET_MS=45000`，留 15s 给收尾和其他 4 个 handler |
| 环境变量 | `OSS_SECRET_ID` / `OSS_SECRET_KEY` | COS 签名与上传；配全局环境变量即可 |
| 定时触发器 | `0 */5 8-23 * * ?` | 北京时间 8:00–23:55 每 5 分钟一轮，与 60s 超时 + 100 张批量上限配套，避免扎堆 |

**触发器只能在控制台「函数服务 → 触发器」里配，CLI 和 `cloudbaserc.json` 都声明不了。**
控制台要的是 6 段 Quartz 表达式（秒 分 时 日 月 周），按 UTC+8 解释。参数填 `{"__serverKey":"<OSS_SECRET_KEY 的值>"}`。
配了密钥就走「授权直通」；没配（或填错）会退化为限频模式：`setting.triggerRateGate` 保证 4 分钟内最多跑一次，
与 5 分钟的调度节奏等价，不会被外部调用放大算力。**上线后请尽快把参数补上**，否则日志里每轮都会出现
`skipped: throttled` 的痕迹。不要把密钥写入仓库或客户端。

选 8–23 点：`photoProcess` 夜里没有待处理数据，跳过 0:00–8:00 了 96 次冷启动（本函数依赖重，
冷启动开销大）；代价是夜间审核通过的照片要等 8:00 那轮才压缩，榜单也随之在 8:00 更新
（算榜走「当天首次触发」门控，不会漏）。

**不要在客户端 invoke 触发**——客户端走的是"试运行"按钮（前端 jimp），与本函数无关。

## 部署方式

1. 在支付宝云控制台「函数服务」新建函数 `timeTrigger`（或在已有函数上更新代码）
2. 上传本目录代码；`node_modules` 建议用控制台的"远程安装依赖"，`package.json` 已含 `@alipay/faas-server-sdk`
3. 配内存 1024MB、超时 60s，触发器填 `0 */5 8-23 * * ?`，参数填入服务端密钥
4. 试运行参数 `{"deploy_test": true}`，应返回 `v1.24`
5. 等下一次定时触发（最长 5 分钟）看日志里的 `processed` / `ok` 字段

## 关键设计

- **photoProcess 自动批量**：find `{photo_compressed:空, verified:true}` 最多 100 张，单张 ~1-2s
- **60s time budget + 10s 阈值**：剩余 < 10s 不再启动新照片，写 `stop_reason: "time_budget_exceeded"`
- **COS 私有桶签名**：`cos-nodejs-sdk-v5` getObjectUrl 拿 2h 临时签名（COS 保持不变，仍在腾讯云）
- **写库走 `_adapter.js` 的 `db.updateOne`**：跳过 unionOp.managePhoto 的 isManager 鉴权（定时器无 openid）
- **内部调用 unionOp**：`getURL` 必须携带 `__serverKey`，仅匹配 `OSS_SECRET_KEY` 时进入内部通道（客户端只允许登录用户调用）。`getTempCOS` 仅为旧版前端保留，返回的凭证已限定为「只读 + 公开图片目录」。
- **自动失踪（autoMissing）**：每天最多跑一次（`setting.autoMissingGate` 守门）。**有照片的猫只按照片库判**（`photo.shooting_date` 拍摄时间优先，缺了退回 `photo.create_date`），超过阈值（默认 180 天）就标 `missing: true` + `missing_auto: true`；**一张照片都查不到的猫**才退回 `mphoto` / `update_time` / `create_time` 三者取最大。
  - 为什么有照片时不掺 `update_time` / `create_date`：这批猫是批量导入的，导入那一下把全库这两个字段统一刷成 `2026-11-01`。一掺进去，照片其实是 1 月的猫就算成「42 天前刚活跃」，6 个月规则永远不触发（线上 22 只全中）。
  - 已领养、已返回喵星、软删除的猫不参与；人工标的失踪（没有 `missing_auto`）永远不会被自动改回；有新照片过审或人工把「失踪」改回「否」会清掉 `missing_auto`。
  - 阈值可配 `setting.autoMissingConfig`（`{ enabled, days }`）或环境变量 `AUTO_MISSING_DAYS`。
  - 试运行（只看名单不写库）：控制台传 `{"only":"auto_missing","dry_run":true}`，可加 `"days":90` 换阈值
  - 立即执行（忽略当日守门）：`{"only":"auto_missing","force":true}`

## 目录结构

```
timeTrigger/
├── index.js              # 5 个 handler 并行入口（exports.main）
├── _adapter.js           # 平台 SDK → ctx.cloud 适配层
├── countPhoto.js         # 历史
├── autoMissing.js        # 自动失踪（每日一次）
├── getBadgeRank.js       # 历史
├── getPhotoRank.js       # 历史
├── getTempCOS.js         # 历史
├── photoProcess.js       # 照片处理
├── package.json          # 含 faas-server-sdk + cos/opentype/svg2png-wasm
├── fonts/
│   ├── font.ttf          # Alimama FangYuanTi VF（7.4MB，主字体）
│   └── NotoEmoji-VariableFont_wght.ttf  # NotoEmoji VF（1.9MB，emoji 字体）
└── Readme.md             # 本文件
```

## 验证

- 后端适配层单测：`node wb_code/verifyBackendAdapter.mjs`（find/count/aggregate/updateOne/findOneAndUpdate 翻译 + upsert 兜底）
- 云函数入口单测：`node wb_code/verifyUnionOpEntry.mjs`（登录、鉴权闸门、身份覆盖）

## 升级日志

| 版本 | 变更 |
|---|---|
| v1.0-v1.1 | 历史：countPhoto 等 4 个 handler |
| v1.2 | 加 time_budget 防超时 |
| v1.3 | photoProcess 引入 opentype.js + svg2png-wasm 双字体 + cos 签名 |
| v1.4 | 加 runPhotoProcess 守门（手动测试模式） |
| v1.5 | **移除守门，正式上线：photoProcess 始终跑** |
| v1.6 | 徽章榜/拍照榜改为每日 0 点（北京时间）更新 |
| v1.7 | **适配 jimp 1.6.1**：require('jimp') 改取命名导出 `.Jimp`/`.JimpMime`、resize 传对象、quality 走 getBuffer 选项、crop 传对象；原图改用 axios 下载 Buffer；字体族改按名字匹配 |
| v1.8 | **迁移到支付宝云**：入口改 `exports.main(event)`，db/functions/httpclient 统一走 `_adapter.js` |
| v1.9 | photoProcess 时间预算 60s → 45s |
| v1.10 | 配置改读环境变量（`OSS_SECRET_ID` / `OSS_SECRET_KEY`） |
| v1.28 | 新增 **自动失踪**（`autoMissing.js`）：超过 N 天（默认 180）没有新照片/档案修改的猫自动标 `missing`，每日一次守门；自动标的带 `missing_auto` 标记，人工标的不会被改回 |
| v1.29 | 自动失踪改以**照片库真实日期**为主依据：实测 22/25 只猫的 `cat.mphoto` 与真实照片日期不符（导入写的是假值），只看 `mphoto` 会永久漏判 |
| v1.30 | 自动失踪改按 **`photo.shooting_date`（拍摄时间）** 判，且**有照片时不再掺 `update_time` / `create_date`**：导入那一下把全库这两个字段刷成 `2026-11-01`，一掺进去「照片是 1 月」的猫全算 42 天前刚活跃，规则永不触发（金被银床即为此）。聚合改为 `shooting_date` / `create_date` 各取一次 max，JS 侧优先取拍摄时间 |
