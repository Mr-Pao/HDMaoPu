# 猫谱部署进度

- 开始时间：2026-12-07 21:05
- 当前步骤：猫数据已恢复，待真机验证首页显示
- 工作目录：C:/Users/yzx49/OneDrive/Pao/04Designing/MiniProgram/MaoPu

## 背景（非从零部署）

- 原为「火大猫谱」（fork 自 sysucats/zhongdamaopu），曾用 EMAS 后端，EMAS 已停用导致线上挂。
- 已将 master 重置到上游 v2.1.1（支付宝云原生），并重新应用火大猫谱品牌。
- 旧 EMAS 版存档 tag：legacy-emas-v3.1.0、legacy-emas-cos。

## 已完成

- [x] 04 开通支付宝云环境（env-00jy7709k73n）
- [x] 07 品牌改造（主题色 #0C5F03、标题火大猫谱、appid、appSecret.js、COS 桶名）
- [x] 09 后端部署（unionOp + timeTrigger 发布成功，initData 灌入 science 11 条 + setting 5 条）
- [x] 10 环境变量（6 项已配到全局，重新部署后验证 OSS 生效）
- [x] 系统图片上传 COS（10 张，成功 10 失败 0）
- [x] 域名白名单（微信后台三个框填网关地址）
- [x] 代码上传密钥（private.wx5d52c6c8f098ed5e.key 已就位）
- [x] 预览码生成（已临时去掉定位隐私声明）
- [x] 猫数据恢复（从 cos 分支 data/*.json 提取，21 只猫 + 279 张照片 + 2 评论 + 1 新闻导入新库，自定义 _id 全保留）

## 已收集的值

| 值 | 状态 | 备注 |
|---|---|---|
| 小程序 AppID | 已获取 | wx5d52c6c8f098ed5e |
| 小程序 AppSecret | 已获取 | 已列入环境变量对照表 |
| 环境 ID | 已获取 | env-00jy7709k73n |
| 网关地址 | 已获取 | https://env-00jy7709k73n.api-hz.cloudbasefunction.cn |
| AK | 已获取 | 已写入 appSecret.js |
| SK | 已获取 | 已写入 appSecret.js |
| COS 桶名 | 已获取 | maopu-1258113633（已写入 config.js） |
| COS 地域域名 | 已获取 | cos.ap-guangzhou.myqcloud.com |
| 腾讯云 SecretId | 已获取 | AKID...（仅进环境变量） |
| 腾讯云 SecretKey | 已获取 | 仅进环境变量 |
| CPT APPID | 已获取 | 已用于 cpt.key 登录 |
| CPT 私钥 | 已获取 | cpt.key 文件，已 gitignore |
| 代码上传密钥 | 已获取 | private.wx5d52c6c8f098ed5e.key |

## 待办与备注

- ⚠️ 安全：CPT 私钥曾贴在对话中，部署完成后建议去支付宝云重新生成一对作废。
- 猫数据已恢复：21 只猫 + 279 张照片（照片 URL 已指向新桶 maopu-1258113633，无需迁移照片）。
- 下一步：用户在开发者工具/真机刷新，验证首页显示 21 只猫、点进详情能看到照片。
- 待处理：定位权限（getFuzzyLocation/chooseLocation）被临时移除，需去微信后台申请后加回。
