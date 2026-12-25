// 新猫上报「性格与行为」多选标签池
//
// 值直接存中文文案（cat.personality / cat.features 都是字符串数组）。
// 后端 functionsCloud/unionOp/_applyClean.js 里有同一份白名单，改动时两边必须同步。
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
