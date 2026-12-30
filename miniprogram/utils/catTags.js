// 新猫上报「性格与行为」多选标签池
//
// 值直接存中文文案（cat.personality / cat.features 都是字符串数组）。
// 下面是预置选项，管理端/添加新猫也允许自定义标签（界面由 catProfileForm 统一维护）；
// 后端 functionsCloud/unionOp/_applyClean.js 做同样的清洗（限长 12、去重、最多 20 个）。
// 性格里的「不确定」与其它选项互斥：选了它，其它性格标签都要清掉。
export const CAT_PERSONALITY = [
  "亲人",
  "怕人",
  "胆小",
  "活泼",
  "安静",
  "喜欢跟人",
  "主动靠近",
  "警惕性高",
  "不确定",
];
export const CAT_FEATURES = [
  "佩戴项圈",
  "疑似剪耳",
  "尾巴较短",
  "耳朵缺损",
  "明显伤疤",
  "长毛",
  "异瞳",
];
export const PERSONALITY_UNSURE = "不确定";

// 给 wxml 渲染用的 [{ name, on }] 结构（wx:for 里直接读 item.on 判断选中）
export function toTagItems(list) {
  return (list || []).map(name => ({ name, on: false }));
}
