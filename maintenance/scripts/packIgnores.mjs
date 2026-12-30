// miniprogram-ci 打包忽略清单：upload.mjs / preview.mjs 共用，避免两份手抄走样。
// 只把小程序本体送上去：云函数、脚本、维护文档、密钥都不进包。
export const PACK_IGNORES = [
  'node_modules/**/*',
  'functionsCloud/**/*',
  'functionsEMAS/**/*',
  'wb_code/**/*',
  'data-migration/**/*',
  'readme/**/*',
  'maintenance/**/*',
  'badgeAssets/**/*',
  '.git/**/*',
  'preview-qrcode.png',
  'cpt.exe',
  'cloudbaserc*.json',
  '.env',
  'project.private.config.json',
  'release-notes-*.md',
  'private.*',
  '*.key',
  // 依赖锁文件/源码 map 不进小程序包
  'miniprogram/miniprogram_npm/**/*.map',
  'miniprogram/package-lock.json',
];

// preview 特有：本地 data 目录不参与预览编译
export const PREVIEW_ONLY_IGNORES = [
  'data/**/*',
];
