// 喵ID 卡的颜色。canvas 读不到 CSS 变量，只能写值；换主题时和 theme.wxss 一起改（注释里标了是哪个 token）。
export default {
  // 信息卡：暖白底、墨色字、次要字
  plate: '#fffdf8',
  text: '#2b211c',
  sub: '#6f6259',
  shadow: 'rgba(43, 33, 28, 0.22)',
  // 本地深绿主题（= --color-primary / --color-primary-dark / --color-primary-light / --color-primary-ink）
  accent: '#0C5F03',
  accentDark: '#084602',
  accentLight: '#e8f3e6',
  accentInk: '#073c02',
  // 回喵星的猫：深蓝卡、浅字
  starPlate: '#1f2942',
  starText: '#fffaf0',
  starSub: '#b9c2d8',
  // 深蓝卡上的编号字，暖金一档
  starAccent: '#f0cf8e',
  // 状态标签：寻找领养中（= --color-status-pending-*）；回喵星用深蓝卡上的半透明白
  seekBg: '#fff1e5',
  seekText: '#c55300',
  starTagBg: 'rgba(255, 255, 255, 0.16)',
  // 公母图标（= --color-tag-blue / --color-tag-pink；深色底上用浅一档的）
  male: '#3b82f6',
  female: '#ec4899',
  maleOnDark: '#93c5fd',
  femaleOnDark: '#f9a8d4',
  // 评分雷达图的底和网格线（浅绿主题底）
  radarBg: '#e8f3e6',
  radarLine: '#c5dfc1',
  // 弹窗确认按钮（= --color-primary-text）
  confirm: '#0C5F03',
};
