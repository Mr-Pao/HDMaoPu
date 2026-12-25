// 随机猫咪名：给「添加新猫」名字框后面的骰子用。
//
// 设计原则：
// 1. 名字写死在词库里、不靠「前缀 + 后缀」拼接 —— 拼出来容易出现「橘芝麻」这种不通的组合，
//    骰子的意义是「随手一按就有个像样的名字」，宁可少一点可能性，也别给出怪名字。
// 2. 先按已选花色挑（橘猫给「橘子」，黑猫给「煤球」），花色没选或认不出来才退到通用词库。
// 3. 命中重名就换一个：本地先用 taken 挡一道，服务端 checkCatName 再兜底（见 addCat.rollName）。

// 花色关键词 → 备选名。按 `/橘|橙|黄/` 这类关键词匹配服务端配的花色文案，
// 命中不了就走通用库，不会因为花色叫法变了就报错。
//
// 顺序有讲究：**越具体的放越前面**。花色文案是「黑白」「狸花」这种复合词，
// 先让「奶牛|黑白」抢在「黑」前面、「狸|虎斑」抢在「花」前面，
// 否则狸花猫会被分到三花那套名字（花姐、百衲），一看就不对。
const COLOUR_POOLS = [
  {
    key: "tuxedo",
    test: /奶牛|黑白|燕尾|奶白/,
    names: ["奶牛", "奥利奥", "芝麻糊", "棋盘", "奶牛糖", "小燕", "汤圆", "杏仁", "黑白配", "豆浆", "奶糖", "围裙", "墨点", "云片"],
  },
  {
    key: "black",
    test: /黑|墨|玄|乌/,
    names: ["黑豆", "芝麻", "乌梅", "玄米", "墨墨", "炭头", "小夜", "砚台", "黑糖", "夜色", "墨点青", "乌冬", "夜宵", "小墨"],
  },
  {
    key: "white",
    test: /白|雪|霜|银/,
    names: ["雪团", "豆腐", "棉花", "奶昔", "云朵", "霜降", "白露", "米糕", "年糕", "小满", "奶油", "糯米糍", "汽水", "初雪"],
  },
  {
    key: "orange",
    test: /橘|橙|黄|姜/,
    // 橘猫自带「能吃」人设，名字往食物上靠最不容易出错
    names: ["橘子", "橘座", "蜜橘", "南瓜", "蛋黄", "小橘", "橘团", "蜂蜜", "蜜柑", "橙子", "红薯", "橘子酱", "蜜糖", "小橘灯"],
  },
  {
    key: "tabby",
    test: /狸|虎斑|斑|条纹/,
    names: ["狸狸", "小虎", "斑比", "麦穗", "虎子", "狸花", "条纹", "板栗", "花生", "小狸", "虎皮", "栗子糕", "山竹", "小豹"],
  },
  {
    key: "calico",
    test: /三花|玳瑁|花|杂色|拼/,
    names: ["三花", "花卷", "花糕", "拼布", "碎花", "花姐", "小花", "锦缎", "百衲", "花团", "花茶", "拼图", "绣球", "花间"],
  },
];

// 通用库：食物、叠字、器物意象、拟声四类混在一起，
// 对应各家猫谱现有的起名习惯（可乐 / 奶盖 / 灰灰 / 咕噜 / 霁月 都在这几种路数里）
const GENERIC_POOL = [
  // 食物饮品
  "汤圆", "布丁", "麻薯", "桃酥", "豆花", "蛋挞", "芝士", "焦糖", "栗子", "山楂",
  "薄荷", "陈皮", "可可", "苏打", "桂花", "青团", "蛋卷", "藕粉", "米酒", "芋圆",
  // 叠字
  "团团", "圆圆", "豆豆", "点点", "毛毛", "跳跳", "胖胖", "呆呆", "兜兜", "墩墩",
  "糯糯", "啾啾", "碰碰", "晃晃",
  // 器物与节令意象
  "灯盏", "青苔", "竹青", "谷雨", "银杏", "月光", "惊蛰", "砚青", "白露", "小满",
  // 拟声、状态
  "呼噜", "沙沙", "扑扑", "打盹", "溜达", "打滚",
];

function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}

// 花色文案 → 对应词库；认不出来返回 null
function poolForColour(colour) {
  const text = String(colour || "").trim();
  if (!text) return null;
  for (const pool of COLOUR_POOLS) {
    if (pool.test.test(text)) return pool.names;
  }
  return null;
}

/**
 * 摇一个名字。
 * @param {Object} opts
 * @param {string} [opts.colour] 已选花色文案，用于挑更贴切的词库
 * @param {string[]} [opts.taken] 已知被占用的名字（本地先挡一道，减少服务端请求）
 * @param {string[]} [opts.exclude] 不想再出现的名字（比如上一次摇出来的、输入框里现有的）
 * @returns {string} 名字；词库被占满时返回空串，由调用方提示「再来一次」
 */
function randomCatName(opts) {
  const { colour, taken, exclude } = opts || {};
  const blocked = new Set();
  (taken || []).concat(exclude || []).forEach((name) => {
    const key = String(name || "").trim();
    if (key) blocked.add(key);
  });

  const matched = poolForColour(colour);
  // 先只从花色词库里挑，挑干净了再混入通用库，保证前几次基本都是贴合花色的名字
  const rounds = matched ? [matched, matched, GENERIC_POOL, GENERIC_POOL.concat(matched)] : [GENERIC_POOL];
  for (const pool of rounds) {
    const free = pool.filter((name) => !blocked.has(name));
    if (free.length) return pick(free);
  }
  return "";
}

export { randomCatName, poolForColour };
