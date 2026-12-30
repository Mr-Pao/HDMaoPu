// 「添加新猫」的花色选项卡
//
// 图标来自 iconfont 集合「萌宠图标合集」（#51002，作者 qiqilili，原创、商用需打赏），
// 图标放在主包（pages/public/images/genealogy/colour），不能放 addCat 分包：
// addCat 自己也在分包里，但主包里的 catInfoTab 组件引用分包图片时不会显示。
// 已缩成 160px 透明 PNG，12 张合计约 50KB，放主包不占多少体积。
// 合集里猫只有 9 只，另两张是这里补的：
//   · tabby.png —— 用同套的橘猫改色派生（灰褐底 + 深褐虎斑）。合集里没有狸花，
//     而狸花是校园里最常见的一种，缺了这一栏就不好用了；
//   · silver.png —— 用同套的蓝猫提亮派生（浅银底 + 灰蓝渐层 + 绿眼）。合集里也没有银渐层；
//   · more.png  —— 合集自带的「更多猫宠」，拿来做「不确定」的图，比纯文字条目好认。
//
// val 是真正存进 cats.colour 的值，name 只是格子里显示的字。两者分开是有意的：
// 老数据里存的是「狸花」「三花」「橘」「黑」这种短名，val 沿用旧值，历史猫才不会
// 因为这次改版而筛选不到。
const ICON_BASE = "/pages/public/images/genealogy/colour/";

export const COLOUR_OPTIONS = [
  // 顺序按「一眼能不能认出来」排：黑、白、橘、蓝这四种没歧义，排前面；
  // 狸花、三花、奶牛要靠花纹分辨，跟在后面。
  { val: "黑", name: "黑猫", icon: "black.png" },
  { val: "白", name: "白猫", icon: "white.png" },
  { val: "橘", name: "橘猫", icon: "orange.png" },
  { val: "蓝", name: "蓝猫", icon: "blue.png" },
  { val: "狸花", name: "狸花", icon: "tabby.png" },
  { val: "三花", name: "三花", icon: "calico.png" },
  { val: "奶牛", name: "奶牛", icon: "cow.png" },

  // 剩下三种更偏品种，但猫谱里确实常见；银渐层夹在它们和「不确定」之间
  { val: "布偶", name: "布偶", icon: "ragdoll.png" },
  { val: "暹罗", name: "暹罗", icon: "siamese.png" },
  { val: "无毛", name: "无毛", icon: "sphynx.png" },
  { val: "银渐层", name: "银渐层", icon: "silver.png" },

  // 「不确定」排最后，靠右缩一格，正好和第一行错开，不会被当成前十个之一；
  // 它同时是默认选中项（val 为空），必填项也得给新手留个不用犹豫的出口
  { val: "", name: "不确定", icon: "more.png" },
].map(function (item) {
  return {
    val: item.val,
    name: item.name,
    icon: item.icon ? ICON_BASE + item.icon : "",
  };
});
