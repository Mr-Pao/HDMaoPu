// 存放所有需要调用云函数的接口
import config from "../config";
import { signCosUrl } from "./common";

function getDate(date) {
  return date ? new Date(date) : new Date();
}


// 获取当前用户的openid
async function getCurrentUserOpenid() {
  try {
    const app = getApp();
    const res = await app.cloud.user.getInfo({
      authProvider: 'wechat_openapi'
    });
    if (res.success) {
      return res.result.user.oAuthUserId;
    }
    return null;
  } catch (error) {
    console.log("getCurrentUserOpenid error:", error);
    return null;
  }
}

async function curdOp(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "curdOp",
  })).result;
}

async function userOp(options) {
  const app = getApp();
  var openid = await getCurrentUserOpenid();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    op: options.op,
    unionAction: "userOp",
  })).result;
}
// 发送消息

async function sendMsgV2(options) {
  const app = getApp();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    unionAction: "sendMsgV2",
  })).result;
}

// 生成小程序码
async function getMpCode(options) {
  const app = getApp();
  const params = {
    _id: options._id,
    scene: options.scene,
    page: options.page,
    width: 500,
    use_private_tencent_cos: config.use_private_tencent_cos
  }
  return (await app.cloud.function.invoke('unionOp', {
    ...params,
    unionAction: "getMpCode",
  })).result;
}

async function managePhoto(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "managePhoto",
  })).result
}

async function getAllSci(options) {
  const app = getApp();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    unionAction: "getAllSci",
  })).result;
}

async function updateCat(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "updateCat",
  })).result
}

// 内容安全检查
async function contentSafeCheck(content, nickname) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  const label_type = {
    100: "正常",
    10001: "广告",
    20001: "时政",
    20002: "色情",
    20003: "辱骂",
    20006: "违法犯罪",
    20008: "欺诈",
    20012: "低俗",
    20013: "版权",
    21000: "其他",
  }
  // 违规检测并提交
  var res = (await app.cloud.function.invoke('unionOp', { openid: openid, content: content, nickname: nickname, unionAction: "commentCheck" })).result;
  // 检测接口的返回
  console.log("contentSafeCheck", res);
  if (!res) {
    return {
      title: "内容检测未通过",
      content: "内容检测接口无响应，请稍后重试",
      showCancel: false,
    };
  }

  // 微信 msg_sec_check 返回 errcode（旧接口为 errCode），统一取 errcode
  const errcode = res.errcode !== undefined ? res.errcode : res.errCode;
  if (errcode !== undefined && Number(errcode) !== 0) {
    return {
      title: "内容检测未通过",
      content: `接口访问错误，错误码${errcode}`,
      showCancel: false,
    };
  }

  if (!res.result) {
    return {
      title: "内容检测未通过",
      content: "内容检测返回异常，请稍后重试",
      showCancel: false,
    };
  }

  const label_code = res.result.label;
  const label = label_type[label_code];
  if (label_code != 100) {
    return {
      title: "内容检测未通过",
      content: `涉及[${label_code}]${label}内容，请修改嗷~~`,
      showCancel: false,
    };
  }
  return;
}
// 获取用户的徽章
async function getBadge(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "getBadge",
  })).result
}
// 获取徽章抽取概率（按实际存在的等级折算，公开只读）
async function getBadgeProbs() {
  const app = getApp();
  return (await app.cloud.function.invoke('unionOp', {
    unionAction: "getBadgeProbs",
  })).result
}
// 保存各等级抽取概率（管理员）
async function setBadgeWeights(weights) {
  const app = getApp();
  return (await app.cloud.function.invoke('unionOp', {
    weights,
    unionAction: "setBadgeWeights",
  })).result
}
// 添加app实例获取
async function giveBadge(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "giveBadge",
  })).result
}
// 生成徽章二维码
async function genBadgeCode(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "genBadgeCode",
  })).result
}
// 加载徽章码
async function loadBadgeCode(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "curdOp",
    operation: "read",
    collection: "badge_code",
    where: options.where,
    skip: options.skip,
    limit: options.limit
  })).result
}

// 添加app实例获取
// 查询用户个人数据接口
async function getUserStats(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  console.log("openid", openid);
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "getUserStats",
  })).result
}

// 更新一只猫的评分
async function updateCatRating(options) {
  const app = getApp();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    unionAction: "updateCatRating",
  })).result
}

// 添加app实例获取
async function getCatStats(options) {
  const app = getApp();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    unionAction: "getCatStats",
  })).result
}

// 更新关注列表
// 添加app实例获取
async function updateFollowCats(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "updateFollowCats",
  })).result
}

// 更新一只猫的疫苗接种记录
async function vaccineOp(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "vaccineOp",
  })).result
}

// 领养流程相关操作
async function adoptionOp(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "adoptionOp",
  })).result
}

// 医疗记录相关操作
async function medicalOp(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "medicalOp",
  })).result
}

// 成就数量排行榜
async function getAchievementRank(options) {
  const app = getApp();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    unionAction: "getAchievementRank",
  })).result
}

// 更新猫的关系
async function catRelationOp(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "catRelationOp",
  })).result;
}

// 友链中心（op: state / list / report），私钥在云函数侧，前端只拿结果
async function friendLinkOp(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "friendLinkOp",
  })).result;
}

// 管理关系规则
async function manageRelationRules(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "manageRelationRules",
  })).result;
}

// 初始化疫苗类型
async function initVaccineTypes(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "initVaccineTypes",
  })).result;
}

// 获取URL
async function getURL(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "getURL",
  })).result;
}

// 新猫审核：approve 会在服务端一次建出 cat + 转正照片，reject 只标状态
async function newCatOp(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "newCatOp",
  })).result
}

// 猫名查重预检：填名字的时候就问一次，别等提交被拒、更别等管理员审批时才发现撞名。
// 服务端判定在 unionOp/_catName.js，与提交、建档、审批共用同一份规则。
// 不需要登录态（服务端把它列在 PUBLIC_ACTIONS 里），所以不传 openid。
async function checkCatName(name) {
  const app = getApp();
  return (await app.cloud.function.invoke('unionOp', {
    unionAction: "checkCatName",
    name: String(name || ""),
  })).result
}

// 提醒管理员：待审内容堆到阈值时给管理员发订阅消息。
// 收件人由服务端自己查（只查 manager>=2），客户端只说哪一类 ——
// 普通用户没有给别人发订阅消息的权限，所以这一步必须走服务端。
async function notifyManagers(kind) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  return (await app.cloud.function.invoke('unionOp', {
    kind,
    openid,
    unionAction: "notifyManagers",
  })).result
}

// 识别猫脸
// 图片识别是耗时操作，SDK transport 默认 timeout 仅 5s 不够用，
// 这里临时调大到 30s，调用结束恢复原值，避免影响其他云函数调用。
async function catFace(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  const transport = app.cloud.transport;
  const oldTimeout = transport.timeoutOption;
  transport.setTimeout(30000);
  try {
    return (await app.cloud.function.invoke('catFace', {
      ...options,
      openid: openid,
    })).result;
  } finally {
    transport.setTimeout(oldTimeout);
  }
}


// 小游戏成绩榜：提交成绩 / 读取榜单（写成绩需登录）
// 榜单里的头像是私有 COS 对象的签名地址，写库时那份签名两小时就过期，
// 所以每次出榜都重新签一次，否则榜单上只剩占位图。
async function signRankList(list) {
  return Promise.all((list || []).map(async (item) => (
    item && item.avatarUrl ? { ...item, avatarUrl: await signCosUrl(item.avatarUrl) } : item
  )));
}

async function gameOp(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  const result = (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "gameOp",
  })).result;
  if (!result || result.ok === false) return result;
  // ranks 的 best/total 是榜单数组要补签名头像；submit 的 best 是单个对象，直接返回
  const patch = {};
  if (Array.isArray(result.best)) patch.best = await signRankList(result.best);
  if (Array.isArray(result.total)) patch.total = await signRankList(result.total);
  return Object.keys(patch).length ? { ...result, ...patch } : result;
}

// 猫谱侦探：每日委托 / 提交猜测 / 今日榜与统计
// 榜单头像与 gameOp 一致，出榜时按 COS 规则现签；题目与候选照片由页面用 signPhoto 签
async function detectiveOp(options) {
  const app = getApp();
  const openid = await getCurrentUserOpenid();
  const result = (await app.cloud.function.invoke('unionOp', {
    ...options,
    openid: openid,
    unionAction: "detectiveOp",
  })).result;
  if (!result || result.ok === false) return result;
  if (Array.isArray(result.list)) {
    return { ...result, list: await signRankList(result.list) };
  }
  return result;
}

// 年度吸猫报告：云函数按登录态解析 openid，只返回本人的聚合数据（需登录）
async function getAnnualReport(options = {}) {
  const app = getApp();
  return (await app.cloud.function.invoke('unionOp', {
    ...options,
    unionAction: "annualReport",
  })).result
}

module.exports = {
  curdOp,
  userOp,
  sendMsgV2,
  getMpCode,
  managePhoto,
  getAllSci,
  contentSafeCheck,
  updateCat,
  getDate,
  getBadge,
  getBadgeProbs,
  setBadgeWeights,
  giveBadge,
  genBadgeCode,
  loadBadgeCode,
  getUserStats,
  updateCatRating,
  getCatStats,
  updateFollowCats,
  vaccineOp,
  adoptionOp,
  medicalOp,
  getAchievementRank,
  catRelationOp,
  friendLinkOp,
  manageRelationRules,
  initVaccineTypes,
  getURL,
  catFace,
  newCatOp,
  checkCatName,
  notifyManagers,
  getCurrentUserOpenid,
  signRankList,
  gameOp,
  detectiveOp,
  getAnnualReport
};
