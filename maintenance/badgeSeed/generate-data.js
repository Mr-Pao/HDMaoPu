// 生成 importBadges 的 data.js：读取 assets 下缩放后的图片，转 base64 内嵌，输出 MATERIALS + BADGES
const fs = require('fs');
const path = require('path');

const ASSETS = path.join(__dirname, 'assets');

// 5 档材质：key 与 achievement_material 一致，file 指向缩放后的材质图
const MATERIALS = [
  { key: 'steel', name: '素钢', file: 'metals/metal-steel.png' },
  { key: 'bronze', name: '铜', file: 'metals/metal-bronze.png' },
  { key: 'silver', name: '银', file: 'metals/metal-silver.png' },
  { key: 'gold', name: '金', file: 'metals/metal-gold.png' },
  { key: 'gold-hammered', name: '典藏', file: 'metals/metal-gold-hammered.png' },
];

// 25 枚累计徽章：5 统计项 × 5 级
// metric：view 猫口普查 / follow 吸猫 / photo 留影 / comment 便利贴 / like 点赞
const BADGES = [
  // —— 便利贴 comment ——
  { key: 'ach_comment_lv1', series: '便利贴', name: '踩一踩', sort: 1, materialKey: 'steel', rule: { metric: 'comment', count: 1 }, file: 'fronts/01_便利贴_素钢_正面.png' },
  { key: 'ach_comment_lv2', series: '便利贴', name: '便利贴新秀', sort: 2, materialKey: 'bronze', rule: { metric: 'comment', count: 10 }, file: 'fronts/02_便利贴_铜_正面.png' },
  { key: 'ach_comment_lv3', series: '便利贴', name: '看见我了吗', sort: 3, materialKey: 'silver', rule: { metric: 'comment', count: 30 }, file: 'fronts/03_便利贴_银_正面.png' },
  { key: 'ach_comment_lv4', series: '便利贴', name: '猫谱广播站', sort: 4, materialKey: 'gold', rule: { metric: 'comment', count: 100 }, file: 'fronts/04_便利贴_金_正面.png' },
  { key: 'ach_comment_lv5', series: '便利贴', name: '留言文学奖', sort: 5, materialKey: 'gold-hammered', rule: { metric: 'comment', count: 500 }, file: 'fronts/05_便利贴_典藏_正面.png' },
  // —— 吸猫 follow ——
  { key: 'ach_follow_lv1', series: '吸猫', name: '一见钟情', sort: 1, materialKey: 'steel', rule: { metric: 'follow', count: 5 }, file: 'fronts/01_吸猫_素钢_正面.png' },
  { key: 'ach_follow_lv2', series: '吸猫', name: '撸猫上瘾', sort: 2, materialKey: 'bronze', rule: { metric: 'follow', count: 10 }, file: 'fronts/02_吸猫_铜_正面.png' },
  { key: 'ach_follow_lv3', series: '吸猫', name: '猫友成群', sort: 3, materialKey: 'silver', rule: { metric: 'follow', count: 20 }, file: 'fronts/03_吸猫_银_正面.png' },
  { key: 'ach_follow_lv4', series: '吸猫', name: '猫咪收藏家', sort: 4, materialKey: 'gold', rule: { metric: 'follow', count: 50 }, file: 'fronts/04_吸猫_金_正面.png' },
  { key: 'ach_follow_lv5', series: '吸猫', name: '全校猫主', sort: 5, materialKey: 'gold-hammered', rule: { metric: 'follow', count: 100 }, file: 'fronts/05_吸猫_典藏_正面.png' },
  // —— 猫口普查 view ——
  { key: 'ach_view_lv1', series: '猫口普查', name: '初次见面', sort: 1, materialKey: 'steel', rule: { metric: 'view', count: 10 }, file: 'fronts/01_猫口普查_素钢_正面.png' },
  { key: 'ach_view_lv2', series: '猫口普查', name: '走马观花', sort: 2, materialKey: 'bronze', rule: { metric: 'view', count: 20 }, file: 'fronts/02_猫口普查_铜_正面.png' },
  { key: 'ach_view_lv3', series: '猫口普查', name: '猫口调查员', sort: 3, materialKey: 'silver', rule: { metric: 'view', count: 40 }, file: 'fronts/03_猫口普查_银_正面.png' },
  { key: 'ach_view_lv4', series: '猫口普查', name: '猫百科', sort: 4, materialKey: 'gold', rule: { metric: 'view', count: 80 }, file: 'fronts/04_猫口普查_金_正面.png' },
  { key: 'ach_view_lv5', series: '猫口普查', name: '看遍火大', sort: 5, materialKey: 'gold-hammered', rule: { metric: 'view', count: 150 }, file: 'fronts/05_猫口普查_典藏_正面.png' },
  // —— 留影 photo ——
  { key: 'ach_photo_lv1', series: '留影', name: '咔嚓一下', sort: 1, materialKey: 'steel', rule: { metric: 'photo', count: 1 }, file: 'fronts/01_留影_素钢_正面.png' },
  { key: 'ach_photo_lv2', series: '留影', name: '小小摄影师', sort: 2, materialKey: 'bronze', rule: { metric: 'photo', count: 5 }, file: 'fronts/02_留影_铜_正面.png' },
  { key: 'ach_photo_lv3', series: '留影', name: '猫片收藏家', sort: 3, materialKey: 'silver', rule: { metric: 'photo', count: 10 }, file: 'fronts/03_留影_银_正面.png' },
  { key: 'ach_photo_lv4', series: '留影', name: '火大摄影师', sort: 4, materialKey: 'gold', rule: { metric: 'photo', count: 30 }, file: 'fronts/04_留影_金_正面.png' },
  { key: 'ach_photo_lv5', series: '留影', name: '猫片大导演', sort: 5, materialKey: 'gold-hammered', rule: { metric: 'photo', count: 100 }, file: 'fronts/05_留影_典藏_正面.png' },
  // —— 点赞 like ——
  { key: 'ach_like_lv1', series: '点赞', name: '点个赞', sort: 1, materialKey: 'steel', rule: { metric: 'like', count: 10 }, file: 'fronts/01_点赞_素钢_正面.png' },
  { key: 'ach_like_lv2', series: '点赞', name: '点赞达人', sort: 2, materialKey: 'bronze', rule: { metric: 'like', count: 30 }, file: 'fronts/02_点赞_铜_正面.png' },
  { key: 'ach_like_lv3', series: '点赞', name: '人气王', sort: 3, materialKey: 'silver', rule: { metric: 'like', count: 100 }, file: 'fronts/03_点赞_银_正面.png' },
  { key: 'ach_like_lv4', series: '点赞', name: '万人迷', sort: 4, materialKey: 'gold', rule: { metric: 'like', count: 300 }, file: 'fronts/04_点赞_金_正面.png' },
  { key: 'ach_like_lv5', series: '点赞', name: '火大团宠', sort: 5, materialKey: 'gold-hammered', rule: { metric: 'like', count: 1000 }, file: 'fronts/05_点赞_典藏_正面.png' },
];

function b64(file) {
  const p = path.join(ASSETS, file);
  return fs.readFileSync(p).toString('base64');
}

const out = {
  MATERIALS: MATERIALS.map(m => ({ key: m.key, name: m.name, b64: b64(m.file) })),
  BADGES: BADGES.map(b => {
    const { file, ...rest } = b;
    return { ...rest, b64: b64(file) };
  }),
};

const target = path.join(__dirname, 'data.js');
fs.writeFileSync(target, 'module.exports = ' + JSON.stringify(out) + ';\n');
console.log(`已生成 ${target}`);
console.log(`  材质 ${out.MATERIALS.length} 个，徽章 ${out.BADGES.length} 枚`);
console.log(`  data.js 大小 ${(fs.statSync(target).size / 1024 / 1024).toFixed(2)} MB`);
