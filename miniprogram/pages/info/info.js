// miniprogram/pages/info/info.js
import { isManagerAsync, checkCanAchievement, getUser } from "../../utils/user";
import { loadFootprintComments } from "../../utils/footprint";
import { text as text_cfg, mpcode_img, app_version } from "../../config";
import { showTab, tabBarOnScroll } from "../../utils/page";
import { signCosUrl, formatCount } from "../../utils/common";
import { fallbackLogo, appLogo } from "../../utils/assets";
import api from "../../utils/cloudApi";

const share_text = text_cfg.app_name + ' - ' + text_cfg.info.share_tip;

const logo_img = appLogo;

// 把代码包里的图片读出来写到临时目录，返回可给 previewImage 用的本地路径。
// 包内路径带不带前导 / 因基础库而异，两种都试（同 manage/friendLinks 的 readPackBase64）。
function packImageToTemp(packPath) {
  return new Promise((resolve, reject) => {
    const fs = wx.getFileSystemManager();
    let buffer = null;
    let lastError = null;
    for (const candidate of [packPath, String(packPath).replace(/^\//, "")]) {
      try {
        buffer = fs.readFileSync(candidate);
        break;
      } catch (e) {
        lastError = e;
      }
    }
    if (!buffer) return reject(lastError || new Error("读不到小程序码"));
    const ext = (String(packPath).match(/\.(\w+)$/) || [])[1] || "jpg";
    fs.writeFile({
      filePath: `${wx.env.USER_DATA_PATH}/mpcode.${ext}`,
      data: buffer,
      success: () => resolve(`${wx.env.USER_DATA_PATH}/mpcode.${ext}`),
      fail: reject,
    });
  });
}

const app = getApp();

// 友链展示策略的默认值，与 manage/friendLinks 页保持一致
const FRIEND_DISPLAY_VERSION = 2;
const FRIEND_DISPLAY_DEFAULT = {
  maxCount: 8,
  sortBy: "manual",
  hideSilent: true,
  showSelf: false,
  // 默认不限制个数；「隐藏整块」只是不显示这一块，不改这个偏好，
  // 两个都关着才按 maxCount 截断
  unlimited: true,
  hideAll: false,
};

// 超过这个时间没上报的算「沉默」，可被 hideSilent 过滤掉
const FRIEND_SILENT_MS = 14 * 24 * 3600 * 1000;

function friendTime(value) {
  if (!value) return 0;
  const t = new Date(value).getTime();
  return isNaN(t) ? 0 : t;
}

// 单个集合计数失败（如 adoption 集合尚未创建）不应拖垮整页，按 0 处理
async function safeCount(collection, query) {
  try {
    const { result } = await app.cloud.db.collection(collection).count(query);
    return result || 0;
  } catch (err) {
    console.warn('[info] count failed:', collection, err);
    return 0;
  }
}

// 「最近上报」说人话：今天 / N 天前 / 具体日期
function fmtDay(value) {
  const t = friendTime(value);
  if (!t) return "";
  const days = Math.floor((Date.now() - t) / 86400000);
  if (days <= 0) return "今天";
  if (days === 1) return "昨天";
  if (days < 14) return days + " 天前";
  const d = new Date(t);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

// 按展示策略过滤/排序/截断，再拼一行统计文案
function buildFriendApps(friendLink, selfAppid) {
  const raw = (friendLink && friendLink.display) || {};
  const display = Object.assign({}, FRIEND_DISPLAY_DEFAULT, raw);
  // 老记录里的 unlimited=false 是旧默认值，不是站长的选择（displayV 2 起才存真实选择）
  if (Number(raw.displayV) !== FRIEND_DISPLAY_VERSION) display.unlimited = true;
  // 老数据用 maxCount=0 表示隐藏整块
  const hideAll = display.hideAll === true || (raw.hideAll === undefined && Number(raw.maxCount) === 0);
  const now = Date.now();
  let apps = (friendLink && Array.isArray(friendLink.apps) ? friendLink.apps : []).slice();

  apps = apps.filter((item) => {
    if (!item || !item.appid) return false;
    if (!display.showSelf && selfAppid && item.appid === selfAppid) return false;
    if (display.hideSilent && item.source !== "manual" && item.lastReportAt) {
      if (now - friendTime(item.lastReportAt) > FRIEND_SILENT_MS) return false;
    }
    return true;
  });

  const byManual = (a, b) => 0;
  const sorters = {
    manual: byManual,
    cats: (a, b) => ((b.stats && b.stats.cats) || 0) - ((a.stats && a.stats.cats) || 0),
    lastReportAt: (a, b) => friendTime(b.lastReportAt) - friendTime(a.lastReportAt),
    name: (a, b) => String(a.name || "").localeCompare(String(b.name || ""), "zh"),
  };
  apps.sort(sorters[display.sortBy] || byManual);

  // 隐藏整块优先；勾了「不限制个数」就跳过截断
  if (hideAll) return { apps: [] };
  if (!display.unlimited) {
    const maxCount = Math.max(1, Number(display.maxCount) || FRIEND_DISPLAY_DEFAULT.maxCount);
    apps = apps.slice(0, maxCount);
  }

  apps = apps.map((item) => {
    const stats = item.stats || {};
    // 不再让站长挑显示哪些：有值就显示，为 0 的自然不出现。
    // 单位只留一个字，数量过千给概数，一行放得下就够
    const parts = [
      stats.cats ? formatCount(stats.cats) + "猫" : "",
      stats.photos ? formatCount(stats.photos) + "照" : "",
      stats.notes ? formatCount(stats.notes) + "贴" : "",
    ].filter(Boolean);
    return Object.assign({}, item, {
      // 中心列表给的字段是 logoUrl；老快照里存的是 logo，两个都认
      logo: item.logo || item.logoUrl || fallbackLogo,
      statsText: parts.join(" "),
      // 详情弹窗用：分隔符换成点，读起来更清楚
      allStatsText: parts.join(" · "),
      campusText: item.campus || item.city || "",
      lastReportText: item.lastReportAt ? fmtDay(item.lastReportAt) : "",
    });
  });

  return { apps };
}

// 跑马灯：一行放得下（≤ FL_SINGLE_ROW_MAX 个）就单行走，放不下才对半切两行，
// 上行左移、下行右移。位移交给 CSS transform + transition（合成层动画，不再逐帧 setData），
// 每 FL_STEP_MS 前进一格（＝一张卡片），走完停住，一格一格地移。
const FL_STEP_MS = 2200; // 一格的总周期：动画 + 停顿
const FL_ANIM_MS = 460; // 单格过渡时长
const FL_COPIES_MAX = 6;
const FL_SINGLE_ROW_MAX = 8; // 一行的容量：超过这个数才拆成两行

function buildFriendRows(apps) {
  let rows;
  if (apps.length <= FL_SINGLE_ROW_MAX) {
    rows = [apps.slice()];
  } else {
    const half = Math.ceil(apps.length / 2);
    rows = [apps.slice(0, half), apps.slice(half)];
  }
  // dir：+1 内容右移、-1 内容左移；两行时上下反着走，单行就只是左移
  // hasStats：这一行里只要有一个实例有动态摘要（猫/照片/帖子），整行就按有摘要的高度排，
  // 否则这一行不必给摘要留空位
  return rows
    .filter((r) => r.length)
    .map((r, i) => ({
      key: "r" + i,
      apps: r,
      copies: 2,
      offset: 0,
      dur: 0,
      dir: i % 2 === 0 ? -1 : 1,
      hasStats: r.some((a) => !!(a && a.statsText)),
    }));
}

function selfAppid() {
  try {
    return (wx.getAccountInfoSync().miniProgram || {}).appId || "";
  } catch (e) {
    return "";
  }
}

Page({
  data: {
    logo_img,
    statusBarHeight: 20,
    friendApps: [],
    // 其他作品：作者自己另外两个小程序，固定展示在友情链接上方
    otherWorks: [
      {
        appid: "wxb1a4cbb5fa337016",
        name: "SpaceLaunch",
        logo: "/pages/public/images/info/works/space.png",
      },
      {
        appid: "wx6f2cf8d324868b78",
        name: "MyTools",
        logo: "/pages/public/images/info/works/mytools.png",
      },
    ],
    // 跑马灯：每行一个 transform 位移的轨道，offset/dur 由页面按格推进
    flRows: [],
    friendDetail: null,
    // 弹窗开关单独一个字段：关闭动画期间 friendDetail 还要留着，内容不能先没了
    friendDetailShow: false,
    friendLinkImgLoaded: false,
    text_cfg: text_cfg,
    // 版本号只有 config.js 的 app_version 一个真源：这里、上传版本号、设置页的
    // 「受限版本」下拉都读它，改一处就全同步，不用挨个改
    app_version: app_version,
    canAchievement: false, // 审核期「我的成就」入口按权限显示

    // 数据看板下方的「我的」卡片：用户资料 + 我的关注/上传照片/我的留言。
    // 未登录或取不到用户资料时 myInfo 为 null，整卡不渲染
    defaultAvatarUrl: "/pages/public/images/info/default_avatar.png",
    myInfo: null,
    myStats: { follows: 0, photos: 0, comments: 0 },

    // 「我的拾光」六宫格：照设计稿改名重排，入口全部复用项目里已有的页面。
    // tint 只决定图标底色（六种柔和色，和设计稿的彩色插画图标对应），图标本身走 iconfont。
    // needAchievement 的项在审核模式下不出现（与原来「我的成就」同一套权限口径）。
    lightItems: [
      {
        key: "badge",
        icon: "icon-diamond",
        label: "徽章口袋",
        path: "/pages/packageA/pages/info/badge/badge",
        tint: "green",
      }, {
        key: "achievement",
        icon: "icon-license",
        label: "成就手册",
        path: "/pages/info/myAchievement/myAchievement",
        tint: "yellow",
        needAchievement: true,
      }, {
        key: "footprint",
        icon: "icon-photo-search",
        label: "我的发现",
        path: "/pages/info/myFootprint/myFootprint",
        tint: "blue",
      }, {
        key: "addcat",
        icon: "icon-circle-plus",
        label: "上报新猫",
        path: "/pages/genealogy/addCat/addCat",
        tint: "pink",
      }, {
        key: "adoption",
        icon: "icon-user-share",
        label: "我的领养",
        path: "/pages/info/myAdoption/myAdoption",
        tint: "purple",
      }, {
        key: "feedback",
        icon: "icon-mail",
        label: "我的反馈",
        path: "/pages/info/feedback/feedback",
        tint: "sand",
      },
    ],

    // 「更多服务」列表：有 path 的直接跳页；友邻校园 / 开发团队滚到本页对应区块
    services: [
      {
        key: "dashboard",
        icon: "icon-home",
        label: "数据看板",
        desc: "校园居民统计",
        path: "/pages/info/dashboard/dashboard",
      }, {
        key: "friends",
        icon: "icon-map-pin",
        label: "友邻校园",
        desc: "探访其他校园",
        action: "scrollFriends",
      }, {
        key: "feedback",
        icon: "icon-mail",
        label: "信息反馈",
        desc: "问题与建议",
        path: "/pages/info/feedback/feedback",
      }, {
        // 原关于页「建议作者」：微信客服会话，wxml 里走 button open-type=contact
        key: "author",
        icon: "icon-message",
        label: "建议作者",
        desc: "直接给作者留言",
        contact: true,
      }, {
        key: "devteam",
        icon: "icon-users-plus",
        label: "开发团队",
        desc: "",
        action: "scrollWorks",
      }, {
        key: "about",
        icon: "icon-description",
        label: "关于我们",
        desc: "版本记录 · 当前 " + app_version,
        path: "/pages/info/versionLog/versionLog",
      },
    ],

    nums: {},  // 菜单栏的各个数量
    // 菜单栏是否显示的条件
    showCond: {
      tools: true,
      manager: false,
    },
    // 菜单列表
    menuList: [
      {
        title: "管理审核",
        type: "管理后台",
        show: "manager",
        items: [
          {
            name: "照片审核",
            path: "/pages/manage/checkPhotos/checkPhotos",
            num: "numChkPhotos",
            icon: "icon-photo-search"
          },
          {
            name: "新猫审核",
            path: "/pages/manage/checkNewCats/checkNewCats",
            num: "numNewCats",
            icon: "icon-users-plus"
          },
          {
            name: "领养审核",
            path: "/pages/manage/checkAdoption/checkAdoption",
            num: "numChkAdoptions",
            icon: "icon-user-share"
          },
          {
            name: "便利贴审核",
            path: "/pages/manage/checkComment/checkComment",
            num: "numChkComments",
            icon: "icon-checklist"
          },
          {
            name: "反馈处理",
            path: "/pages/manage/checkFeedbacks/checkFeedbacks",
            num: "numFeedbacks",
            icon: "icon-mail"
          },
          {
            name: "人员管理",
            path: "/pages/manage/managers/managers",
            icon: "icon-user-check"
          },
        ]
      }, {
        title: "小程序配置",
        type: "管理后台",
        show: "manager",
        items: [
          {
            name: "操作手册",
            path: "guide",
            icon: "icon-description",
            dot: "true"
          },
          {
            name: "猫抓板公告",
            path: "/pages/news/createNews/createNews",
            icon: "icon-license"
          },
          {
            name: "校区/区域/花色",
            path: "/pages/manage/filters/filters",
            icon: "icon-current-location"
          },
          {
            name: "猫猫管理",
            path: "/pages/manage/catManage/catManage",
            icon: "icon-sitemap"
          },
          {
            name: "徽章管理",
            path: "/pages/manage/badgeDef/badgeDef",
            icon: "icon-diamond"
          },
          {
            name: "页面配置",
            path: "/pages/manage/pageSettings/pageSettings",
            icon: "icon-adjust-horizontal"
          },
          {
            name: "友链管理",
            path: "/pages/manage/friendLinks/friendLinks",
            icon: "icon-relation"
          },
          {
            name: "投喂记录",
            path: "/pages/manage/rewards/rewards",
            icon: "icon-redpacket"
          },
          {
            name: "照片处理",
            path: "/pages/manage/imProcess/imProcess",
            num: "numImProcess",
            icon: "icon-file-zip"
          }
        ]
      }

    ],

  },

  /**
   * 生命周期函数--监听页面加载
   */
  onHide() {
    this.stopFriendMarquee();
    clearTimeout(this._flResume);
  },

  onUnload() {
    app.globalData.eventBus.$off('friendLinksUpdated', this.onFriendLinksUpdated);
    this.stopFriendMarquee();
    clearTimeout(this._flResume);
    this._flOffs = null;
    this._flPeriods = null;
  },

  onLoad: async function (options) {
    // 沉浸式导航栏：顶部无系统标题栏，用状态栏高度给品牌区兜底
    try {
      const win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
      this.setData({ statusBarHeight: win.statusBarHeight || 20 });
    } catch (e) {}

    // 友链管理页保存后会发 friendLinksUpdated：这里只记一笔，回到本页 onShow 时再重载
    this.onFriendLinksUpdated = () => { this._friendLinksDirty = true; };
    app.globalData.eventBus.$on('friendLinksUpdated', this.onFriendLinksUpdated);
    await this.loadFriendLinks();

    // 设置为特邀用户
    const { query } = wx.getLaunchOptionsSync();
    console.log("query", query);
    if (query.inviteRole) {
      wx.navigateTo({ url: '/pages/tools/inviteUser/inviteUser?inviteRole=' + encodeURIComponent(String(query.inviteRole)) });
    }
  },

  // 用 onShow 不用 onLoad，为了在返回这个页面时也能重新加载
  onShow: async function () {
    // 切换自定义tab
    showTab(this);
    // 友链管理页保存过：重新读友链，跑马灯从头开始
    if (this._friendLinksDirty) {
      this._friendLinksDirty = false;
      this.loadFriendLinks();
    } else if (this._flOffs && this._flOffs.length) {
      // 从别的页返回：跑马灯接着滚，位置沿用上次
      this._flPaused = false;
      this.startFriendTimer();
    }

    // 获取version
    this.setData({
      version: getApp().globalData.version
    });

    // 获取普通用户也能看的数据
    // 所有猫猫数量
    const allCatQf = { deleted: { $ne: 1 } };
    // 所有照片数量
    const allPhotoQf = { verified: true };
    // 所有便利贴数量
    const allCommentQf = { deleted: { $ne: true }, needVerify: { $ne: true } };
    // 所有领养
    const adoptQf = { adopt: 1, deleted: { $ne: 1 } };
    // 所有绝育量
    const sterilizedQf = { sterilized: true, deleted: { $ne: 1 } };
    // 「现存猫猫」= 还在世的猫，只排除去喵星、失踪、已删除。
    // **不排除已领养**：被领养走的猫并没有「不存在」，档案、照片、热度都还在猫谱里，
    // 领养人照样能继续上传照片。把它算作「不存在」会让这个数比「只猫猫」凭空少一截
    // （2026-12 实测：23 只有效猫里有 5 只打了 adopt=1，于是显示 17，看着像统计坏了）。
    // 注意：这只是「关于」页的展示口径。数据看板（getCatStats）的「现存」是 TNR 模型里
    // 「校园内还剩多少只」，必须继续排除已领养，两处不要混为一谈。
    const currentCatsQf = {
      to_star: { $ne: true },
      missing: { $ne: true },
      deleted: { $ne: 1 }
    };

    const [numAllCats, numAllPhotos, numAllComments, numSterilized, numAdoptQf, numCurrentCats] = await Promise.all([
      safeCount('cat', allCatQf),
      safeCount('photo', allPhotoQf),
      safeCount('comment', allCommentQf),
      safeCount('cat', sterilizedQf),
      safeCount('cat', adoptQf),
      safeCount('cat', currentCatsQf),
    ]);

    // 计算绝育率：猫猫数为 0 时不能除，否则会显示 NaN%
    const adoptRate = numAllCats ? (numAdoptQf / numAllCats * 100).toFixed(1) : '0.0';
    const sterilizationRate = numAllCats ? (numSterilized / numAllCats * 100).toFixed(1) : '0.0';

    this.setData({
      numAllCats: numAllCats,
      numAllPhotos: numAllPhotos,
      numAllComments: numAllComments,
      sterilizationRate: sterilizationRate + '%',
      adoptRate: adoptRate + '%',
      currentCatsCount: numCurrentCats,
    });

    // 「我的」卡片单独拉，不阻塞上面的全站统计先出数字
    this.loadMyCard();

    // 「我的成就」入口是否出现：受限功能判定，不可用就不请求它的红点计数
    const canAchievement = await checkCanAchievement();
    if (canAchievement !== this.data.canAchievement) {
      this.setData({ canAchievement });
    }

    if (!await isManagerAsync()) {
      return;
    }
    // 待处理照片（集合可能尚未创建，safeCount 已逐条容错）
    const imProcessQf = { photo_compressed: { $in: [undefined, ''] }, verified: true };
    const [numChkPhotos, numChkComments, numFeedbacks, numImProcess, numChkAdoptions, numNewCats] = await Promise.all([
      safeCount('photo', { verified: false }),
      safeCount('comment', { needVerify: true }),
      safeCount('feedback', { dealed: false }),
      safeCount('photo', imProcessQf),
      safeCount('adoption', { status: 'pending' }),
      // 新猫申请：集合可能还没建过（老库没有），safeCount 已经逐条容错
      safeCount('newCatApply', { state: 'pending' }),
    ]);
    this.setData({
      "nums.numChkPhotos": numChkPhotos,
      "nums.numChkComments": numChkComments,
      "nums.numFeedbacks": numFeedbacks,
      "nums.numImProcess": numImProcess,
      "nums.numChkAdoptions": numChkAdoptions,
      "nums.numNewCats": numNewCats,
      "showCond.manager": true,
    });
  },

  // 「我的」卡片：头像/昵称/身份 + 我的关注/上传照片/我的留言。
  // 统计口径与个人主页保持一致：关注 = user.followCats，上传照片 = 自己上传的 photo 总数，
  // 留言 = 足迹页同一套 loadFootprintComments（过滤规则不另写一份）
  async loadMyCard() {
    try {
      const user = await getUser({ nocache: true });
      if (!user || !user.openid) {
        if (this.data.myInfo) this.setData({ myInfo: null });
        return;
      }
      const info = user.userInfo || {};
      const roleName = user.manager > 0 ? "管理员" : (user.role === 1 ? "特邀用户" : "普通用户");
      const openid = user.openid;
      const [photoRes, comments] = await Promise.all([
        app.cloud.db.collection('photo').count({ _openid: openid }).catch(() => ({ result: 0 })),
        loadFootprintComments(openid).catch(() => []),
      ]);
      this.setData({
        myInfo: {
          avatarUrl: info.avatarUrl || "",
          nickName: info.nickName || "猫友",
          roleName,
        },
        myStats: {
          follows: (user.followCats || []).length,
          photos: (photoRes && photoRes.result) || 0,
          comments: (comments || []).length,
        },
      });
    } catch (err) {
      // 取不到就不显示卡片，不影响关于页其他内容
      console.error("[info] 加载我的卡片失败", err);
      if (this.data.myInfo) this.setData({ myInfo: null });
    }
  },

  toUserInfo() {
    wx.navigateTo({ url: "/pages/info/userInfo/userInfo" });
  },

  // 三项个人统计各自跳到对应列表页（与个人主页的 openStat 同一套落地页）
  goStat(e) {
    const type = e.currentTarget.dataset.type;
    const url = type === "follows"
      ? "/pages/info/myFollowCats/myFollowCats"
      : `/pages/info/myFootprint/myFootprint?type=${type}${type === "photos" ? "&sort=likes" : ""}`;
    wx.navigateTo({ url });
  },

  // 「更多服务」：有 path 的走 clickbtn 的通用跳转；友邻校园 / 开发团队滚到本页对应区块
  tapService(e) {
    const key = e.currentTarget.dataset.key;
    const item = (this.data.services || []).find(s => s.key === key);
    if (!item) return;
    if (item.path) {
      this.clickbtn({ currentTarget: { dataset: { to: item.path } } });
      return;
    }
    if (item.action === "scrollFriends") this.scrollToBlock("#friend-links", "还没有友邻校园~");
    if (item.action === "scrollWorks") this.scrollToBlock("#other-works");
  },

  // 整页滚动到指定区块（关于页是 page 自己滚，不用 scroll-view）
  scrollToBlock(selector, emptyMsg) {
    const q = wx.createSelectorQuery();
    q.select(selector).boundingClientRect();
    q.selectViewport().scrollOffset();
    q.exec((res) => {
      const rect = res && res[0];
      if (!rect) {
        if (emptyMsg) wx.showToast({ title: emptyMsg, icon: "none" });
        return;
      }
      const scrollTop = (res[1] && res[1].scrollTop) || 0;
      wx.pageScrollTo({ scrollTop: Math.max(0, rect.top + scrollTop - 24), duration: 300 });
    });
  },

  /**
   * 用户点击右上角分享
   */
  onShareAppMessage: function () {
    return {
      title: share_text
    }
  },

  // 关于页是整页滚动（page 自己滚，没有 scroll-view），只能靠 onPageScroll 收 tabBar。
  // 之前漏了这一个回调，所以这一页往上滑胶囊一直不收。
  onPageScroll(e) {
    tabBarOnScroll(this, (e && e.scrollTop) || 0);
  },

  onShareTimeline: function () {
    return {
      title: share_text,
    }
  },

  clickbtn(e) {
    const to = e.currentTarget.dataset.to;
    if (!to) {
      return false;
    }
    const actionMap = {
      clearCache: () => this.clearCache(),
      guide: () => this.guide(e),
      // 可扩展
    };
    const action = actionMap[to];
    if (action) {
      return action();
    }
    wx.navigateTo({
      url: to,
    });
  },

  // 友链跑马灯：一条轨道按格推进，两行时下行反向

  /**
   * 先按默认份数渲染，量出一份内容宽度与视口宽度；
   * 份数不够铺满（短列表会露白）就加份后重量一次。
   */
  // 读友链设置 → 签 logo → 排行 → 启动跑马灯。onLoad 调一次，友链管理页保存后返回时再调
  async loadFriendLinks() {
    const { result: friendLinkRes } = await app.cloud.db.collection('setting').findOne({ _id: 'friendLink' });

    const { apps } = buildFriendApps(friendLinkRes, selfAppid());
    // 并行签名，友链数量直接决定串行时的等待时长
    await Promise.all(apps.map(async (item) => {
      item.logo = await signCosUrl(item.logo);
    }));
    // 重载时旧行的滚动状态作废；隐藏整块后 friendApps 为空，startFriendMarquee 不会重建这些
    this.stopFriendMarquee();
    this._flOffs = null;
    this._flPeriods = null;
    this.setData({
      friendApps: apps,
      flRows: buildFriendRows(apps),
    }, () => this.startFriendMarquee());

    // 中心托管的 logo 只有 10 分钟有效的临时链接，库里存的那张早过期了，
    // 这里现取一批新的；取不到就保留旧值（binderror 会兜成默认图）。
    this.refreshFriendLogos();
  },

  startFriendMarquee() {
    this.stopFriendMarquee();
    if (!this.data.friendApps.length) return;

    const q = wx.createSelectorQuery().in(this);
    q.selectAll(".fl-group").boundingClientRect();
    q.selectAll(".fl-box").boundingClientRect();
    q.exec((res) => {
      const groups = (res && res[0]) || [];
      const boxes = (res && res[1]) || [];
      const current = this.data.flRows || [];
      const rows = current.map((r) => Object.assign({}, r, { apps: r.apps }));
      let base = 0;
      let needMore = false;
      const periods = [];
      rows.forEach((row, i) => {
        const n = row.apps.length;
        const w = groups[base] ? groups[base].width : 0;
        const vw = boxes[i] ? boxes[i].width : 0;
        periods[i] = w;
        // groups 是按「本次渲染用的 copies」排的，累加也必须用这一份，
        // 不能用下面可能被改大的 row.copies，否则第二行会取到第一行的第二份宽度
        base += (current[i] && current[i].copies) || row.copies;
        if (n < 4) {
          // 一屏是 4 个位置，同行不足 4 个就只排一份并静止，
          // 否则第二份会贴在右边，看起来像凭空多出一张
          if (row.copies !== 1) {
            row.copies = 1;
            needMore = true;
          }
          return;
        }
        if (w > 0 && vw > 0) {
          // 多备一份，回绕时右侧不能露白
          const need = Math.ceil(vw / w) + 1;
          if (need > row.copies) {
            row.copies = Math.min(need, FL_COPIES_MAX);
            needMore = true;
          }
        }
      });

      if (needMore) {
        this.setData({ flRows: rows }, () => this.startFriendMarquee());
        return;
      }

      // 复制到上限仍铺不满一屏（极端少的友链），这一行就静止，免得空转
      rows.forEach((row, i) => {
        const vw = boxes[i] ? boxes[i].width : 0;
        if (periods[i] && vw && periods[i] * row.copies <= vw) periods[i] = 0;
      });
      // 一屏 4 格：一行不超过 4 个就放得下，不启动滚动（正好 4 个时上面按宽度的判断会因浮点误差漏掉）
      rows.forEach((row, i) => { if (row.apps.length <= 4) periods[i] = 0; });

      // 位移区间固定为 (-一份内容宽, 0]：右移的行从 -p 走到 0，左移的行从 0 走到 -p。
      // 走到边界时等价瞬跳回另一端，画面相同看不出。
      const dirs = rows.map((row) => (row.dir === -1 ? -1 : 1));
      const offs = periods.map((p, i) => (dirs[i] > 0 && p ? -p : 0));
      // 每格步长＝一张卡片（含间距）：一份内容宽 / 这一行的条目数
      const grids = periods.map((p, i) => {
        const n = rows[i] && rows[i].apps ? rows[i].apps.length : 0;
        return n ? p / n : p;
      });
      this._flPeriods = periods;
      this._flGrids = grids;
      this._flDirs = dirs;
      this._flOffs = offs;

      const patch = {};
      rows.forEach((row, i) => {
        patch[`flRows[${i}].offset`] = Math.round(offs[i]);
        patch[`flRows[${i}].dur`] = 0;
      });
      this.setData(patch, () => {
        this._flPaused = false;
        this.startFriendTimer();
      });
    });
  },

  startFriendTimer() {
    this.stopFriendTimer();
    if (this._flPaused) return;
    this._flTimer = setInterval(() => this.tickFriendMarquee(), FL_STEP_MS);
  },

  stopFriendTimer() {
    if (this._flTimer) clearInterval(this._flTimer);
    this._flTimer = null;
  },

  // 兼容旧调用点（切页/卸载时统一停）：
  stopFriendMarquee() {
    this.stopFriendTimer();
    clearTimeout(this._flResume);
    // 回绕的瞬跳也是 setTimeout：页面隐藏/卸载时要一起清，
    // 否则会对已经不可见的页面继续 setData
    const wraps = this._flWraps || {};
    Object.keys(wraps).forEach((row) => clearTimeout(wraps[row]));
    this._flWraps = {};
  },

  /**
   * 每次前进一格。位移用 CSS transition 做动画，所以这里一次 setData 就够，
   * 不再逐帧刷 scroll-left（那是之前卡顿的来源）。
   */
  tickFriendMarquee() {
    const periods = this._flPeriods || [];
    const grids = this._flGrids || [];
    const dirs = this._flDirs || [];
    const offs = this._flOffs || [];
    if (!periods.length) return;

    const patch = {};
    periods.forEach((p, i) => {
      if (!p) return;
      const g = grids[i] || p;
      const dir = dirs[i] === -1 ? -1 : 1;
      let off = offs[i] + dir * g;

      // 走到区间边界：先把这一格滑到边界，动画结束后再瞬跳到另一端。
      // 两端画面完全相同（差一整份内容），所以看不出跳变，而且每格都有滑动。
      if (dir > 0 ? off >= 0 : off <= -p) {
        off = dir > 0 ? 0 : -p;
        const wrapTo = dir > 0 ? -p : 0;
        offs[i] = off;
        patch[`flRows[${i}].offset`] = Math.round(off);
        patch[`flRows[${i}].dur`] = FL_ANIM_MS;
        this._flWraps = this._flWraps || {};
        this._flWraps[i] = setTimeout(() => this.resetFriendOffset(i, wrapTo), FL_ANIM_MS + 20);
        return;
      }

      offs[i] = off;
      patch[`flRows[${i}].offset`] = Math.round(off);
      patch[`flRows[${i}].dur`] = FL_ANIM_MS;
    });
    this.setData(patch);
  },

  // 回绕用的瞬跳，必须带 dur=0，否则会看到内容整份滑回去
  resetFriendOffset(row, value) {
    if (!this._flOffs || this._flOffs[row] === undefined) return;
    this._flOffs[row] = value;
    this.setData({
      [`flRows[${row}].offset`]: Math.round(value),
      [`flRows[${row}].dur`]: 0,
    });
  },

  onFlTouchStart(e) {
    const row = Number((e.currentTarget.dataset || {}).row) || 0;
    const touch = (e.touches && e.touches[0]) || {};
    this._flPaused = true;
    this.stopFriendTimer();
    // 上一次性拖动留下的「恢复滚动」定时器要先取消，否则按住期间会被它偷偷恢复
    clearTimeout(this._flResume);
    this._flTouch = { row, startX: touch.clientX || 0, startOff: (this._flOffs || [])[row] || 0 };
  },

  // 拖动期间跟手：直接把位移写进 transform，不做过渡
  onFlTouchMove(e) {
    const t = this._flTouch;
    if (!t) return;
    const p = (this._flPeriods || [])[t.row];
    if (!p) return;
    const touch = (e.touches && e.touches[0]) || {};
    const dx = (touch.clientX || 0) - t.startX;
    // 拖过就不该算点击：挡住松手后可能补发的 tap，免得误开详情
    if (Math.abs(dx) > 8) this._flTapBlock = Date.now() + 400;
    let off = t.startOff + dx;
    off = ((off % p) + p) % p; // 归一化到 [0, p)
    if (off > 0) off -= p; // 再挪到 (-p, 0]
    this._flOffs[t.row] = off;
    this.setData({
      [`flRows[${t.row}].offset`]: Math.round(off),
      [`flRows[${t.row}].dur`]: 0,
    });
  },

  // 手指离开后等一下再恢复，让用户有时间看清当前这一屏
  onFlTouchEnd() {
    this._flTouch = null;
    clearTimeout(this._flResume);
    this._flResume = setTimeout(() => {
      if (!this._flOffs || !this._flPeriods) return;
      const patch = {};
      this._flOffs.forEach((v, i) => {
        const p = this._flPeriods[i];
        if (!p) return;
        this._flOffs[i] = ((v % p) + p) % p - p; // 归到 (-p, 0]
        patch[`flRows[${i}].offset`] = Math.round(this._flOffs[i]);
        patch[`flRows[${i}].dur`] = FL_ANIM_MS;
      });
      this._flPaused = false;
      this.setData(patch);
      this.startFriendTimer();
    }, 1200);
  },

  /**
   * 现取中心好友链的 logo 链接。
   * 宇宙来的条目链接会过期，必须换新；手动添加的本来用本机 COS，
   * 但库里只剩默认图（本地路径）的那些也顺手问一次中心，有图就用上。
   */
  async refreshFriendLogos() {
    const ids = (this.data.friendApps || [])
      .filter((a) => a.appid && (a.source !== "manual" || !a.logo || a.logo.startsWith("/")))
      .map((a) => a.appid);
    if (!ids.length) return;
    try {
      const res = await api.friendLinkOp({ op: "logos", ids });
      const map = (res && res.ok && res.logos) || {};
      if (!Object.keys(map).length) return;
      // 跑马灯里的卡片是同一批对象的副本，按 appid 逐处改
      const patch = {};
      (this.data.friendApps || []).forEach((a, i) => {
        if (map[a.appid]) patch[`friendApps[${i}].logo`] = map[a.appid];
      });
      (this.data.flRows || []).forEach((row, ri) => {
        (row.apps || []).forEach((a, j) => {
          if (map[a.appid]) patch[`flRows[${ri}].apps[${j}].logo`] = map[a.appid];
        });
      });
      // 弹窗如果正开着，同步换成新链接，免得预览报错
      const detail = this.data.friendDetail;
      if (detail && map[detail.appid]) {
        patch.friendDetail = Object.assign({}, detail, { logo: map[detail.appid] });
      }
      this.setData(patch);
    } catch (e) {
      // 中心暂时取不到就沿用库里的地址
    }
  },

  // 点卡片任意位置（图、文字、空白）都只开详情卡；跳转只从详情卡里的按钮走
  showFriendDetail(e) {
    if (this._flTapBlock && Date.now() < this._flTapBlock) return;
    const appid = e.currentTarget.dataset.appid;
    const hit = (this.data.friendApps || []).filter((a) => a.appid === appid)[0];
    if (!hit) return;
    this.setData({ friendDetail: hit, friendDetailShow: true });
  },

  closeFriendDetail() {
    this.setData({ friendDetailShow: false });
  },

  // 弹窗内点图片：全屏预览
  previewFriendLogo() {
    const d = this.data.friendDetail;
    if (!d || !d.logo) return;
    wx.previewImage({ urls: [d.logo], current: d.logo });
  },

  openFriendApp() {
    const d = this.data.friendDetail;
    if (!d) return;
    this.setData({ friendDetailShow: false });
    wx.navigateToMiniProgram({
      appId: d.appid,
      fail: (err) => {
        // 用户在确认框里点取消也会走 fail，这不是错误，别弹窗
        const msg = String((err && err.errMsg) || "");
        if (msg.indexOf("cancel") >= 0) return;
        wx.showModal({
          title: "打不开这个小程序",
          content: "可能对方还没发布，或者已经下线了。",
          showCancel: false,
          confirmText: "知道了",
        });
      },
    });
  },

  // 「其他作品」：作者自己的另外两个小程序，点一下直接跳过去
  openOtherWork(e) {
    const appid = e.currentTarget.dataset.appid;
    if (!appid) return;
    wx.navigateToMiniProgram({
      appId: appid,
      fail: (err) => {
        // 用户在确认框里点取消也会走 fail，这不是错误，别弹窗
        const msg = String((err && err.errMsg) || "");
        if (msg.indexOf("cancel") >= 0) return;
        wx.showModal({
          title: "打不开这个小程序",
          content: "可能对方还没发布，或者已经下线了。",
          showCancel: false,
          confirmText: "知道了",
        });
      },
    });
  },

  // 阻止点弹窗本体时冒泡到遮罩（会直接把弹窗关掉）
  noop() {},
  /**
   * 图裂了先别认输：快照里的链接可能已过期，现取一张新的再试一次；还是不行才换默认图。
   *
   * 必须按 appid 记「已重试」：同一张图在两行、还各有复制份里出现，一次裂图会并发触发
   * 多个 binderror；中心每次签发的链接又都不同，不设上限就会「换图 → 又裂 → 再换」，
   * 变成无限请求云函数。所以每个 appid 只给一次机会。
   */
  async onFriendLogoError(e) {
    const appid = e.currentTarget.dataset.appid;
    const i = (this.data.friendApps || []).findIndex((a) => a.appid === appid);
    if (i < 0) return;
    const app = this.data.friendApps[i];

    this._flRetried = this._flRetried || {};
    if (this._flRetried[appid] || app.logo === fallbackLogo) {
      // 已经试过一轮：直接定死兜底图，不再请求中心
      if (app.logo !== fallbackLogo) this.setFriendLogo(appid, fallbackLogo);
      return;
    }
    this._flRetried[appid] = true;

    if (app.source !== "manual" && app.logo) {
      try {
        const res = await api.friendLinkOp({ op: "logos", ids: [appid] });
        const fresh = (res && res.ok && res.logos && res.logos[appid]) || "";
        if (fresh && fresh !== app.logo) {
          this.setFriendLogo(appid, fresh);
          return;
        }
      } catch (err) {
        // 取不到就按失败处理
      }
    }
    this.setFriendLogo(appid, fallbackLogo);
  },

  // 同一张图在两行里各出现一次（还各有复制份），必须一起换
  setFriendLogo(appid, url) {
    const patch = {};
    (this.data.friendApps || []).forEach((a, i) => {
      if (a.appid === appid) patch[`friendApps[${i}].logo`] = url;
    });
    (this.data.flRows || []).forEach((row, ri) => {
      (row.apps || []).forEach((a, j) => {
        if (a.appid === appid) patch[`flRows[${ri}].apps[${j}].logo`] = url;
      });
    });
    // 详情卡正开着的话一起换，免得预览的是失效链接
    const d = this.data.friendDetail;
    if (d && d.appid === appid) patch.friendDetail = Object.assign({}, d, { logo: url });
    if (Object.keys(patch).length) this.setData(patch);
  },

  async showMpCode(e) {
    try {
      const url = await signCosUrl(mpcode_img);
      // 代码包内的图片不能直接交给 previewImage（它只认 http(s) 和本地临时文件），
      // 先落到临时目录再预览；换成 COS 链接后这里自动走原路
      const target = /^https?:\/\//.test(url) ? url : await packImageToTemp(url);
      wx.previewImage({
        urls: [target],
        fail: function (e) {
          console.error(e)
        }
      })
    } catch (err) {
      console.error(err);
      wx.showToast({ title: "小程序码加载失败", icon: "none" });
    }
  },

  async showLogo(e) {
    wx.previewImage({
      urls: [await signCosUrl(logo_img)],
      fail: function (e) {
        console.error(e)
      }
    })
  },

  // 打开管理员手册tx文档
  guide(e) {
    wx.showModal({
      title: '操作文档请查看github仓库文档链接',
      content: '见仓库 maintenance/DEPLOY-ALIPAY-CLOUD.md',
      showCancel: true,
    })
    // wx.openEmbeddedMiniProgram({
    //   appId: 'wxd45c635d754dbf59',
    //   path: 'pages/detail/detail?url=https%3A%2F%2Fdocs.qq.com%2Fdoc%2FDSEl0aENOSEx5cmtE',// 此处链接需删除tx文档所复制路径中的.html
    //   envVersion: 'release',
    //   success(res) {
    //     // 打开成功
    //   },
    //   fail: function (e) {
    //     console.log(e)
    //   }
    // })
  },
})