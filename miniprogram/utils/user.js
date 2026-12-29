// 负责用户表的管理、使用接口
import { randomInt } from './utils';
import { getGlobalSettings } from "./page";
import { getCacheItem, setCacheItem } from "./cache";
import { signCosUrl } from "./common";
import config from "../config";
import api from "./cloudApi";

// 注意：不要在这里顶层写 const app = getApp()。页面守卫在 app.js 顶层 import 本模块时
// 会在 App() 注册前执行，getApp() 返回 undefined，用户查询会全部失败。
const UserTypes = {
  manager: "manager",
  invited: "invited",
  guest: "guest"
}

const FuncTypes = {
  uploadPhoto: "uploadPhoto",
  comment: "comment",
  rating: "rating",
  reward: "reward",
  feedback: "feedback",
  adopt: "adopt",
  ads: "ads",
  achievement: "achievement",
  fullTab: "fullTab",
}

// 获取当前用户
// 如果数据库中没有会后台自动新建并返回
async function getUser(options) {
  options = options || {};
  const key = "current-user";
  let userRes = await getCacheItem(key, options);
  if (userRes) {
    console.log(`cached ${key}`);
    return userRes;
  }

  // 直接调用云函数，不再通过 api 对象
  const openid = await api.getCurrentUserOpenid();
  console.log(openid);
  userRes = await api.userOp({
    op: 'get',
    openid: openid,
    unionAction: 'userOp'
  });
  if (userRes && userRes.userInfo) {
    userRes.userInfo.avatarUrl = await signCosUrl(userRes.userInfo.avatarUrl);
  }

  setCacheItem(key, userRes, 0, randomInt(25, 35))
  return userRes;
}

// 使用openid来读取用户信息
async function getUserInfo(openid, options) {
  const key = `uinfo-${openid}`;
  var value = getCacheItem(key, options);
  if (value != undefined) {
    return value;
  }

  // 重新获取
  const { result } = await getApp().cloud.db.collection('user').findOne({ openid: openid });
  if (!result) {
    console.log("user " + openid + " not existed.");
    return null;
  }

  // 写入缓存（25-35min过期）
  setCacheItem(key, result, 0, randomInt(25, 35));

  return result;
}


// 使用openid来读取用户信息
async function getUserInfoMulti(openids, cacheOptions, retMap) {
  if (!openids) {
    return undefined;
  }
  var res = {};
  var not_found = [];
  for (var openid of openids) {
    if (res[openid]) {
      continue;
    }
    const cacheKey = `uinfo-${openid}`;
    var cacheItem = getCacheItem(cacheKey, cacheOptions);
    if (cacheItem) {
      res[openid] = cacheItem;
      continue;
    }
    not_found.push(openid);
  }

  // 请求没有的
  if (not_found.length) {
    var { result: db_res } = await getApp().cloud.db.collection('user').find({ openid: { $in: not_found } });
    const score = record => Number(Boolean(record?.userInfo?.nickName)) * 2 + Number(Boolean(record?.userInfo?.avatarUrl));
    for (var user of db_res) {
      const previous = res[user.openid];
      if (!previous || score(user) > score(previous)) res[user.openid] = user;
    }
    // 选定完整资料后再写缓存，避免后到的空记录覆盖。
    for (const openid of not_found) {
      if (res[openid]) setCacheItem(`uinfo-${openid}`, res[openid], 0, randomInt(25, 35));
    }
  }

  if (retMap) {
    return res;
  }
  return openids.map(x => res[x]);
}

// 一个人只会有一个身份，按权限从高到低取第一个命中的：
// 管理员（manager 等级 ≥1）> 特邀用户（role=1）> 游客。
// 上游原来是把三种身份分别去比对受限人群，管理员同时带着 role=1 时会被「特邀用户」
// 那一支判成受限，看起来就是「管理员明明勾了也受限」。
function roleOf(user) {
  if (user && user.manager >= 1) return UserTypes.manager;
  if (user && user.role == 1) return UserTypes.invited;
  return UserTypes.guest;
}

// 逗号分隔的配置值转数组，兼容空值与历史数据
function toList(value) {
  return String(value == null ? "" : value).split(",").map(i => i.trim()).filter(Boolean);
}

// 简便审核模式：给提审期准备的总闸。
//
// 上游默认是「开」——他们提审时希望受限功能对所有人（含管理员）都消失。
// 本项目是线上在用的小程序，照抄默认开会让评分、领养、成就、广告位在下次打开时
// 集体消失（云端还没写过这条设置，等于全部按默认值算），所以这里默认「关」：
// 没配置过 = 维持原来的按版本/人群/功能清单判定，需要收紧时由管理员在页面设置里打开。
function isAuditMode(accessCtrl) {
  return accessCtrl.auditMode === true || accessCtrl.auditMode === "true";
}

// 自动版本匹配：打开后不再看 ctrlVersion，按运行环境判定受限版本是否生效。
// 历史数据里可能存的是字符串 "true"。
function isAutoVersionMatch(accessCtrl) {
  return accessCtrl.autoVersion === true || accessCtrl.autoVersion === "true";
}

// 当前是否非正式版：审核 / 体验 / 开发 / 预览都算非正式版。
// 开发者工具按正式版处理（方便本地开发）；读不到运行环境的旧基础库也按正式版处理（避免误伤线上）。
function isNonReleaseBuild() {
  try {
    if (typeof wx.getDeviceInfo === "function") {
      if (wx.getDeviceInfo().platform === "devtools") return false;
    } else if (wx.getSystemInfoSync().platform === "devtools") {
      return false;
    }
    const info = (wx.getAccountInfoSync && wx.getAccountInfoSync().miniProgram) || {};
    if (!info.envVersion) return false;
    return info.envVersion !== "release";
  } catch (e) {
    return false;
  }
}

// 受限版本是否作用于当前版本（ctrlVersion 为空或 "*" 表示不限版本）
function isVersionControlled(accessCtrl) {
  if (isAutoVersionMatch(accessCtrl)) {
    // 自动版本匹配与 ctrlVersion 互斥：只按运行环境判断
    return isNonReleaseBuild();
  }
  const ctrlVersion = accessCtrl.ctrlVersion == null || accessCtrl.ctrlVersion === ""
    ? "*"
    : accessCtrl.ctrlVersion;
  return ctrlVersion == "*" || ctrlVersion == config.app_version;
}

// 取当前用户，失败（未登录/弱网）按无用户处理，不阻断权限判定
async function currentUserSafe() {
  try {
    return await getUser();
  } catch (e) {
    return null;
  }
}

// 受限白名单：存的是用户 openid（逗号分隔），命中者不受内容管理限制。
// 第二个参数兼容用户对象与 openid 字符串两种传法。
function isInWhiteList(accessCtrl, userOrOpenid) {
  const list = toList(accessCtrl.whiteList);
  if (!list.length) return false;
  const openid = typeof userOrOpenid === "string"
    ? userOrOpenid
    : (userOrOpenid && userOrOpenid.openid);
  return !!openid && list.includes(openid);
}

async function _checkFuncEnable(funcName) {
  // 对特定人群、特地版本进行控制
  let accessCtrl = await getGlobalSettings("accessCtrl");
  if (!accessCtrl) return true; // Demo/离线模式：默认开启所有功能

  // 完全禁用，不需要判断人群/版本
  if (toList(accessCtrl.disabledFunc).includes(funcName)) {
    return false;
  }

  if (!isVersionControlled(accessCtrl)) {
    // 版本不匹配（自动版本匹配下即正式版），限制不生效
    return true;
  }

  // 简便审核模式（本项目默认关）：打开后所有受限功能对所有人隐藏，管理员也不例外；
  // 白名单用户例外。白名单为空时保持原来的短路，少查一次用户。
  const auditOn = isAuditMode(accessCtrl);
  const whiteList = toList(accessCtrl.whiteList);
  if (auditOn && !whiteList.length) {
    return false;
  }

  const ctrlUser = toList(accessCtrl.ctrlUser);
  // 非审核模式且没配受限人群：任何用户都放行，不必等当前用户加载
  // （页面守卫会在每次进出页面时调到这里，省掉这次网络/缓存等待）
  if (!auditOn && !ctrlUser.length) {
    return true;
  }

  const user = await currentUserSafe();
  if (isInWhiteList(accessCtrl, user)) {
    // 白名单用户不受内容管理限制
    return true;
  }
  if (auditOn) {
    return false;
  }

  if (!ctrlUser.includes(roleOf(user))) {
    // 不在受限人群里
    return true;
  }
  return !toList(accessCtrl.limitedFunc).includes(funcName);
}

// 功能是否对所有人关闭：审核模式（命中受限版本）或完全禁用。
// 页面级守卫用它决定「整页跳首页」：只有功能整体关闭才隐藏整页；
// 按人群受限的日常模式下页面仍可进（展示受限提示、隐藏局部按钮），由 checkCanXxx 控制。
async function isFuncClosed(funcName) {
  const accessCtrl = await getGlobalSettings("accessCtrl");
  if (!accessCtrl) return false;
  if (toList(accessCtrl.disabledFunc).includes(funcName)) return true;
  if (!isVersionControlled(accessCtrl)) return false;
  if (!isAuditMode(accessCtrl)) return false;
  // 白名单用户不受审核模式限制（口径与 _checkFuncEnable 一致）
  const whiteList = toList(accessCtrl.whiteList);
  if (!whiteList.length) return true;
  const user = await currentUserSafe();
  return !isInWhiteList(accessCtrl, user);
}

// 当前是否处于简便审核模式（口径同 isFuncClosed：版本受控 + auditMode + 非白名单）。
// 供页面隐藏固定区块（医疗记录/表情包/关系/个人卡片等），不依赖功能清单。
async function isAuditModeOn() {
  const accessCtrl = await getGlobalSettings("accessCtrl");
  if (!accessCtrl) return false;
  if (!isVersionControlled(accessCtrl)) return false;
  if (!isAuditMode(accessCtrl)) return false;
  const whiteList = toList(accessCtrl.whiteList);
  if (!whiteList.length) return true;
  const user = await currentUserSafe();
  return !isInWhiteList(accessCtrl, user);
}

// 能否上传照片
async function checkCanUpload() {
  return await _checkFuncEnable(FuncTypes.uploadPhoto);
}

// 能否评论
async function checkCanComment() {
  return await _checkFuncEnable(FuncTypes.comment);
}

// 能否打赏投喂
async function checkCanReward() {
  return await _checkFuncEnable(FuncTypes.reward);
}

// 能否评分
async function checkCanRating() {
  return await _checkFuncEnable(FuncTypes.rating);
}

// 能否提交领养申请
async function checkCanAdopt() {
  return await _checkFuncEnable(FuncTypes.adopt);
}

// 能否展示广告位（激励视频 / banner）
async function checkCanAds() {
  return await _checkFuncEnable(FuncTypes.ads);
}

// 能否进入成就页
async function checkCanAchievement() {
  return await _checkFuncEnable(FuncTypes.achievement);
}

// 能否反馈
async function checkCanFeedback() {
  return await _checkFuncEnable(FuncTypes.feedback);
}

// 是否展示完整底Tab
async function checkCanFullTabBar() {
  return await _checkFuncEnable(FuncTypes.fullTab);
}

// 是否展示弹出公告。
//
// 上游（中大猫谱/喵汪图鉴）的资讯是底部一个 tab，所以它拿「tabBarOrder 里有没有 news」
// 当开关。本项目把资讯入口从 tabBar 挪到了「关于」页，custom-tab-bar/tab.js 里根本没有
// news 这个 key，tabBarOrder 永远是 genealogy/followFeed/leaderboard/info 四项，
// 照抄那套判断的结果就是：公告开关开了也永远弹不出来。
//
// 现在改成只认「资讯功能对这个用户开不开」：想要停掉所有弹出公告，把 news 加进
// accessCtrl.disabledFunc 即可；单条公告弹不弹仍然由资讯的「公告弹窗」开关决定。
async function checkCanShowNews() {
  return await _checkFuncEnable("news");
}

// 设置页面上的userInfo
async function getPageUserInfo(page) {
  // 检查用户信息有没有拿到，如果有就更新this.data
  const userRes = await getUser();
  if (!userRes || !userRes.userInfo) {
    console.log('无用户信息');
    return false;
  }
  page.setData({
    isAuth: true,
    user: userRes,
  });
  return true;
}

async function isManagerAsync(req) {
  const user = await getUser();
  if (!req) {
    req = 1;
  }
  return user.manager && user.manager >= req;
}

// TODO，应该做成一个模块
async function checkAuth(page, level) {
  if (await isManagerAsync(level)) {
    page.setData({
      auth: true
    });
    return true;
  }
  page.setData({
    tipText: `只有管理员Level-${level}能进入嗷`,
    tipBtn: true,
  });
  return false;
}

// 去设置用户信息页，上传照片时点更新个人信息改为了跳出组件
// 不过貌似有些地方不能用组件，不太确定跳出组件或者跳转到页面哪种比较好
function toSetUserInfo() {
  const url = "/pages/info/userInfo/userInfo";
  wx.navigateTo({
    url: url,
  })
}

// 设置用户等级
async function setUserRole(openid, role) {
  // 直接调用云函数，不再通过 api 对象
  const currentOpenid = await api.getCurrentUserOpenid();
  return await api.userOp({
    "op": "updateRole",
    "user": {
      openid: openid,
      role: role
    },
    openid: currentOpenid,
    unionAction: "userOp"
  })
}

// 填充userInfo
// items: array类型，期待加上userInfo的内容
// openidKey：openid的字段名
// userInfoKey：userInfo的字段名
async function fillUserInfo(items, openidKey, userInfoKey, cacheOptions) {
  var openids = [];
  for (var item of items) {
    if (item[userInfoKey] != undefined) {
      continue;
    }
    const openid = item[openidKey];
    openids.push(openid);
  }
  var res = await getUserInfoMulti(openids, cacheOptions, true);
  await Promise.all(items.map(async item => {
    if (item[userInfoKey] != undefined) return;
    const openid = item[openidKey];
    item[userInfoKey] = res[openid]?.userInfo;
    if (item[userInfoKey]?.avatarUrl) {
      item[userInfoKey].avatarUrl = await signCosUrl(item[userInfoKey].avatarUrl);
    }
  }))
  return;
}

module.exports = {
  UserTypes,
  FuncTypes,
  checkFuncEnable: _checkFuncEnable,
  isFuncClosed,
  isAuditModeOn,
  isAutoVersionMatch,
  isInWhiteList,
  getUser,
  getUserInfo,
  getUserInfoMulti,
  getPageUserInfo,
  checkCanUpload,
  checkCanComment,
  checkCanReward,
  checkCanRating,
  checkCanAdopt,
  checkCanAds,
  checkCanAchievement,
  checkCanFeedback,
  checkCanFullTabBar,
  checkCanShowNews,
  isManagerAsync,
  checkAuth,
  toSetUserInfo,
  setUserRole,
  fillUserInfo,
}
