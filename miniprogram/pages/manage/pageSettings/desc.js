import {
  UserTypes,
  FuncTypes
} from "../../../utils/user";
import tabsDef from "../../../custom-tab-bar/tab";
import config from "../../../config";

const userTypes = [{
  val: UserTypes.guest,
  name: "游客"
}, {
  val: UserTypes.invited,
  name: "特邀用户"
}, {
  val: UserTypes.manager,
  name: "管理员"
}];

const funcTypes = [{
  val: FuncTypes.uploadPhoto,
  name: "上传照片"
}, {
  val: FuncTypes.comment,
  name: "便利贴墙"
}, {
  val: FuncTypes.rating,
  name: "评分"
}, {
  val: FuncTypes.reward,
  name: "打赏投喂"
}, {
  val: FuncTypes.feedback,
  name: "反馈"
}, {
  val: FuncTypes.adopt,
  name: "领养申请"
}, {
  val: FuncTypes.ads,
  name: "广告位"
}, {
  val: FuncTypes.achievement,
  name: "我的成就"
}, {
  val: FuncTypes.fullTab,
  name: "完整TabBar"
}];

function getTabBarTypes() {
  let res = [];
  for (const key in tabsDef) {
    res.push({
      val: key,
      name: tabsDef[key].text
    })
  }
  return res;
}
const tabBarTypes = getTabBarTypes();

// 「受限版本」的可选项。以前是手填文本框，而 utils/user.js 里是拿它跟 config.app_version
// 严格字符串比对（带 v 的 "v5.2.0"），少写一个 v、写成 "5.2" 都不会报错，只会命中
// 「版本对不上 → 不限制」这一支，表现为填了开关却人人都还能用，所以改成下拉。
// 需要针对历史版本（逼老用户升级）时，在下面数组里补一项即可；库里已存的其它值
// 也会被 pageSettings 自动补进选项，不会丢。
const versionChoices = [{
  val: "*",
  name: "全部版本（不限版本）"
}, {
  val: config.app_version,
  name: `当前版本（${config.app_version}）`
}];

module.exports = {
  accessCtrl: {
    tip: "对不同人群进行访问控制",
    autoVersion: {
      type: "bool",
      label: "自动版本匹配",
      tip: "打开后按运行环境自动匹配非正式版（审核/体验/开发/预览）进行内容限制，与下方「受限版本」互斥",
      default: false
    },
    ctrlVersion: {
      type: "select",
      tip: "受限版本：选「全部版本」表示不限版本；选具体版本则只对正在跑该版本的客户端生效",
      default: "*",
      choices: versionChoices
    },
    whiteList: {
      type: "whitelist",
      label: "受限白名单",
      tip: "白名单用户不受内容管理限制（存用户 openid），留空表示不设白名单",
      default: ""
    },
    auditMode: {
      type: "bool",
      tip: "简便审核模式：打开后上面列出的受限功能对所有人隐藏（管理员也不例外）；关掉才按版本、人群、功能清单逐项判定",
      default: false
    },
    ctrlUser: {
      type: "multi-select",
      tip: "受限人群",
      default: "guest",
      choices: userTypes
    },
    limitedFunc: {
      type: "multi-select",
      tip: "受限功能（受限人群+版本时，无法使用）",
      default: "uploadPhoto,comment,reward,feedback,fullTab",
      choices: funcTypes
    },
    disabledFunc: {
      type: "multi-select",
      tip: "完全禁用功能（任何版本、任何人都无法使用）",
      default: "",
      choices: funcTypes
    },
  },
  tabBarCtrl: {
    tip: "底部TabBar控制",
    ctrlTab: {
      type: "multi-select",
      tip: "受限TabBar（对受限人群隐藏哪些tab）",
      default: "",
      choices: tabBarTypes
    },
    fullTab: {
      type: "multi-select",
      tip: "完整的底部TabBar，勾选顺序将影响展示顺序。",
      default: "genealogy,followFeed,leaderboard,info",
      choices: tabBarTypes,
      order: true,
    },
  },
  detailCat: {
    tip: "猫猫详情页设置",
    albumStep: {
      type: "number",
      tip: "每次相册加载的照片数"
    },
    galleryCompressed: {
      type: "number",
      tip: "1表示展开相册时展示的是压缩图；0表示展示原图"
    },
    galleryPreload: {
      type: "number",
      tip: "相册预加载的照片数"
    },
    photoStep: {
      type: "number",
      tip: "每次精选照片加载的照片数"
    },
  },
  genealogy: {
    tip: "首页设置",
    adStep: {
      type: "number",
      tip: "每几个猫猫展示一个广告"
    },
    catsStep: {
      type: "number",
      tip: "每次加载几只猫猫"
    },
    main_lower_threshold: {
      type: "number",
      tip: "触底加载的像素值"
    },
    photoPopWeight: {
      type: "number",
      tip: "【已废弃】旧版的照片权重。现由「热度算法 → 照片权重」取代，这两个都存在时以新的为准，改这里不再生效"
    },
  },
  // 热度算法的可调参数。每一项都要写 default —— setDefaultValues 只补「有 default」的项，
  // 而管理端的表单是按 setting 里真实存在的 key 渲染的（见 pageSettings.js 的 settingGroups），
  // 所以没有 default 的项在老库里永远不会出现，等于调不了。
  // default 必须与 utils/hotScore.js 的 DEFAULTS 完全一致。
  hotRank: {
    tip: "热度算法：热度 = 人气值 + (照片数×照片权重 + 精选数×精选权重 + 便利贴数×便利贴权重 + 点赞分) × 新鲜度；点赞分 = log₂(1+点赞数) × 点赞权重",
    hotPopularityWeight: {
      type: "number",
      default: 1,
      tip: "人气值权重（每次有人打开详情页 +1 人气）"
    },
    hotPhotoWeight: {
      type: "number",
      default: 10,
      tip: "照片权重：每张审核通过的照片加多少分"
    },
    hotBestWeight: {
      type: "number",
      default: 15,
      tip: "精选权重：每张精选照片额外加多少分"
    },
    hotNoteWeight: {
      type: "number",
      default: 5,
      tip: "便利贴权重：每条留言加多少分"
    },
    hotLikeWeight: {
      type: "number",
      default: 15,
      tip: "点赞权重：按 log₂(1+点赞数) 折算，边际递减。填 0 = 点赞不参与热度。默认 15，约等于「1 个赞 = 15 次详情页浏览」"
    },
    hotFloor: {
      type: "number",
      default: 0.55,
      tip: "新鲜度保底（0~1）：长期没新照片的猫最多打几折，1 表示不衰减"
    },
    hotTauDays: {
      type: "number",
      default: 30,
      tip: "衰减时间常数（天）：数字越大，内容分掉得越慢"
    },
  },
  subscribe: {
    tip: "订阅消息模板",
    "verify#ID": {
      type: "text",
      tip: "审核结果通知-模板ID",
      default: "your_template_id"
    },
    "verify#title": {
      type: "text",
      tip: "审核结果通知-标题字段",
      default: "thing2"
    },
    "verify#content": {
      type: "text",
      tip: "审核结果通知-内容字段",
      default: "thing7"
    },
    "verify#note": {
      type: "text",
      tip: "审核结果通知-备注字段",
      default: "thing5"
    },
    "notifyVerify#ID": {
      type: "text",
      tip: "提醒管理审核-模版ID",
      default: "your_template_id"
    },
    "notifyVerify#title": {
      type: "text",
      tip: "提醒管理审核-标题字段",
      default: "thing2"
    },
    "notifyVerify#number": {
      type: "text",
      tip: "提醒管理审核-数量字段",
      default: "number5"
    },
    "notifyVerify#time": {
      type: "text",
      tip: "提醒管理审核-时间字段",
      default: "time6"
    },
    "notifyChkFeedback#ID": {
      type: "text",
      tip: "提醒管理查看反馈-模板ID",
      default: "your_template_id"
    },
    "notifyChkFeedback#title": {
      type: "text",
      tip: "提醒管理查看反馈-标题字段",
      default: "thing2"
    },
    "notifyChkFeedback#number": {
      type: "text",
      tip: "提醒管理查看反馈-数量字段",
      default: "number5"
    },
    "notifyChkFeedback#time": {
      type: "text",
      tip: "提醒管理查看反馈-时间字段",
      default: "time3"
    },
    "feedback#ID": {
      type: "text",
      tip: "反馈结果通知-模板ID",
      default: "your_template_id"
    },
    "feedback#title": {
      type: "text",
      tip: "反馈结果通知-标题字段",
      default: "thing3"
    },
    "feedback#content": {
      type: "text",
      tip: "反馈结果通知-内容字段",
      default: "thing5"
    },
    "feedback#time": {
      type: "text",
      tip: "反馈结果通知-时间字段",
      default: "date4"
    }
  },
  ads: {
    tip: "广告设置",
    "genealogy_banner": {
      type: "text",
      tip: "首页广告ID（原生模板广告）",
      default: "your_ad_id"
    },
    "recognize_banner": {
      type: "text",
      tip: "识猫页banner广告ID",
      default: "your_ad_id"
    },
    "reward_video": {
      type: "text",
      tip: "打赏投喂页激励广告ID",
      default: "your_ad_id"
    },
    "badge_video": {
      type: "text",
      tip: "获取代币页激励广告ID",
      default: "your_ad_id"
    },
    "badge_interstitial": {
      type: "text",
      tip: "获取代币页插屏广告ID",
      default: "your_ad_id"
    },
  },
  recognize: {
    tip: "识猫页设置（MeowID 平台）",
    showRecognizeBtn: {
      type: "bool",
      tip: "是否显示识猫按钮",
      default: true
    },
    apiBase: {
      type: "text",
      tip: "MeowID 接口地址",
      default: "https://platform.meowid.net"
    },
    projectId: {
      type: "text",
      tip: "MeowID 项目 ID（必须与下面 Key 同属一个项目）",
      default: ""
    },
    apiKey: {
      type: "text",
      tip: "MeowID API Key（已配置过就留空，留空不会覆盖原值）",
      default: ""
    },
    topK: {
      type: "number",
      tip: "一次最多返回几只候选（建议 3）",
      default: 3
    },
    threshold: {
      type: "number",
      tip: "拒识阈值 0~1，填 0 = 不传、走平台默认（建议先填 0；误认太多再试 0.35）",
      default: 0
    },
  }
}