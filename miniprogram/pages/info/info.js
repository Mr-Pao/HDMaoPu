// miniprogram/pages/info/info.js
import { isManagerAsync, isAuditModeOn, getUser } from "../../utils/user";
import { loadFootprintComments } from "../../utils/footprint";
import { getMyAchievementCount } from "../../utils/achievement";
import { text as text_cfg, mpcode_img, app_version } from "../../config";
import { showTab, tabBarOnScroll, getNavBottom } from "../../utils/page";
import { signCosUrl } from "../../utils/common";
import api from "../../utils/cloudApi";
import { appLogo } from "../../utils/assets";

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

// 当前北京年份：年度吸猫报告的年份胶囊、「已看过」本地标记都按它算
function beijingYear() {
  return new Date(Date.now() + 8 * 3600 * 1000).getUTCFullYear();
}
const ANNUAL_SEEN_KEY = "annualReportSeen:";
function isAnnualSeen(year) {
  try {
    return Number(wx.getStorageSync(ANNUAL_SEEN_KEY + year)) > 0;
  } catch (e) {
    return false;
  }
}

// 全站统计的短时缓存（5 分钟）：关于页每次 onShow 都重跑 6+ 个 count，数据没必要这么勤
// 只缓「全站统计」与「管理员待办数」，审核模式、我的卡片、版本号仍每次实时取
const STATS_TTL = 5 * 60 * 1000;
let publicStatsCache = null;   // { data, expireAt }
let managerStatsCache = null;  // { payload, expireAt }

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

Page({
  data: {
    logo_img,
    statusBarHeight: 20,
    navBottom: 0,
    // 其他作品：作者自己另外两个小程序，固定展示在页面下方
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
    text_cfg: text_cfg,
    // 版本号只有 config.js 的 app_version 一个真源：这里、上传版本号、设置页的
    // 「受限版本」下拉都读它，改一处就全同步，不用挨个改
    app_version: app_version,

    // 数据看板下方的「我的」卡片：用户资料 + 关注猫猫/上传照片/便利贴/我的成就。
    // 未登录或取不到用户资料时 myInfo 为 null，整卡不渲染
    defaultAvatarUrl: "/pages/public/images/info/default_avatar.png",
    myInfo: null,
    myStats: { follows: 0, photos: 0, comments: 0, achievements: 0 },
    // 简便审核模式：隐藏「我的」卡片与上报新猫
    auditMode: false,

    // 年度吸猫报告入口：年份胶囊 + 未看过红点（看过一次后本机不再提示）
    annualYear: beijingYear(),
    annualDot: !isAnnualSeen(beijingYear()),

    // 「更多服务」列表：有 path 的直接跳页；
    // contact 走 button open-type=contact（微信客服会话）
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
        path: "/pages/info/friendLinks/friendLinks",
      }, {
        key: "feedback",
        icon: "icon-message",
        label: "信息反馈",
        desc: "联系作者",
        contact: true,
      }, {
        key: "devteam",
        icon: "icon-users-plus",
        label: "开发团队",
        desc: app_version,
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
            name: "表情包审核",
            path: "/pages/manage/stickerManage/stickerManage",
            num: "numChkStickers",
            icon: "icon-photo-plus"
          },
          {
            name: "医疗记录审核",
            path: "/pages/manage/checkMedical/checkMedical",
            num: "numChkMedical",
            icon: "icon-report-medical"
          },
          {
            name: "猫际关系审核",
            path: "/pages/manage/checkRelations/checkRelations",
            num: "numChkRelations",
            icon: "icon-relation"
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
            name: "成就管理",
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

  onLoad: async function (options) {
    // 沉浸式导航栏：顶部无系统标题栏，用状态栏高度给品牌区兜底
    try {
      const win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
      this.setData({ statusBarHeight: win.statusBarHeight || 20 });
    } catch (e) {}
    // 与上游统一：用胶囊行下沿给品牌区让位（statusBarHeight 保留兼容其他引用）
    try {
      this.setData({ navBottom: getNavBottom() });
    } catch (e) {}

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
    // 简便审核模式：隐藏「我的」卡片与上报新猫
    isAuditModeOn().then(v => {
      if (v !== this.data.auditMode) this.setData({ auditMode: v });
    }).catch(e => console.warn('[info] isAuditModeOn failed:', e));
    // 获取version
    this.setData({
      version: getApp().globalData.version
    });

    // 普通用户也能看的数据：5 分钟内直接用上次的统计结果，过期再查
    const now = Date.now();
    if (publicStatsCache && publicStatsCache.expireAt > now) {
      this.setData(publicStatsCache.data);
    } else {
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

      const stats = {
        numAllCats: numAllCats,
        numAllPhotos: numAllPhotos,
        numAllComments: numAllComments,
        sterilizationRate: sterilizationRate + '%',
        adoptRate: adoptRate + '%',
        currentCatsCount: numCurrentCats,
      };
      publicStatsCache = { data: stats, expireAt: Date.now() + STATS_TTL };
      this.setData(stats);
    }

    // 「我的」卡片单独拉，不阻塞上面的全站统计先出数字
    this.loadMyCard();

    if (!await isManagerAsync()) {
      return;
    }
    // 管理员待办数同样 5 分钟内复用（管理员身份本身每次都实时校验）
    if (managerStatsCache && managerStatsCache.expireAt > Date.now()) {
      this.setData(managerStatsCache.payload);
      return;
    }
    // 待处理照片（集合可能尚未创建，safeCount 已逐条容错）
    const imProcessQf = { photo_compressed: { $in: [undefined, ''] }, verified: true };
    const [numChkPhotos, numChkComments, numImProcess, numChkAdoptions, numNewCats, numChkStickers, numChkMedical, numChkRelations] = await Promise.all([
      safeCount('photo', { verified: false }),
      safeCount('comment', { needVerify: true }),
      safeCount('photo', imProcessQf),
      safeCount('adoption', { status: 'pending' }),
      // 新猫申请：集合可能还没建过（老库没有），safeCount 已经逐条容错
      safeCount('newCatApply', { state: 'pending' }),
      // 表情包待审：新集合尚未创建时 safeCount 已容错
      safeCount('sticker', { verified: false }),
      // 医疗记录 / 猫际关系待审：集合不在 dbOp 只读白名单（含提交人 openid 与待审内容），走云函数计数
      api.medicalOp({ operation: 'pendingCount' }).then(r => (r && r.result && Number(r.count)) || 0).catch(() => 0),
      api.catRelationOp({ op: 'pendingCount' }).then(r => (r && r.result && Number(r.count)) || 0).catch(() => 0),
    ]);
    const managerPayload = {
      "nums.numChkPhotos": numChkPhotos,
      "nums.numChkComments": numChkComments,
      "nums.numImProcess": numImProcess,
      "nums.numChkAdoptions": numChkAdoptions,
      "nums.numNewCats": numNewCats,
      "nums.numChkStickers": numChkStickers,
      "nums.numChkMedical": numChkMedical,
      "nums.numChkRelations": numChkRelations,
      "showCond.manager": true,
    };
    managerStatsCache = { payload: managerPayload, expireAt: Date.now() + STATS_TTL };
    this.setData(managerPayload);
  },

  // 「我的」卡片：头像/昵称/身份 + 关注猫猫/上传照片/便利贴/我的成就。
  // 统计口径与个人主页保持一致：关注 = user.followCats，上传照片 = 自己上传的 photo 总数，
  // 便利贴 = 足迹页同一套 loadFootprintComments（过滤规则不另写一份），成就 = V2 已解锁成就数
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
      const [photoRes, comments, achievements] = await Promise.all([
        app.cloud.db.collection('photo').count({ _openid: openid }).catch(() => ({ result: 0 })),
        loadFootprintComments(openid).catch(() => []),
        getMyAchievementCount().catch(() => 0),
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
          achievements: achievements || 0,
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

  // 四项个人统计各自跳到对应页面：关注猫猫 → 我的关注，上传照片/便利贴 → 足迹列表，
  // 我的成就 → 我的成就（成就页）
  goStat(e) {
    const type = e.currentTarget.dataset.type;
    let url = "/pages/info/myFollowCats/myFollowCats";
    if (type === "achievements") {
      url = "/pages/info/myAchievement/myAchievement";
    } else if (type === "photos") {
      url = "/pages/info/myFootprint/myFootprint?type=photos";
    } else if (type === "comments") {
      url = "/pages/info/myFootprint/myFootprint?type=comments";
    }
    wx.navigateTo({ url });
  },

  // 个人信息卡片下方的快捷按钮：上报新猫跳建档页；年度吸猫报告跳年度报告分包页
  tapQuick(e) {
    const key = e.currentTarget.dataset.key;
    if (key === "addcat") {
      this.clickbtn({ currentTarget: { dataset: { to: "/pages/genealogy/addCat/addCat" } } });
      return;
    }
    if (key === "annual") {
      const year = beijingYear();
      if (this.data.annualDot) {
        try { wx.setStorageSync(ANNUAL_SEEN_KEY + year, 1); } catch (err) {}
        this.setData({ annualDot: false });
      }
      wx.navigateTo({ url: "/pages/info/annualReport/annualReport" });
    }
  },

  // 「更多服务」：有 path 的走 clickbtn 的通用跳转
  tapService(e) {
    const key = e.currentTarget.dataset.key;
    const item = (this.data.services || []).find(s => s.key === key);
    if (!item) return;
    if (item.path) {
      this.clickbtn({ currentTarget: { dataset: { to: item.path } } });
      return;
    }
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