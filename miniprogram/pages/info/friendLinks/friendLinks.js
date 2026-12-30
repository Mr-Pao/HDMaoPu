// miniprogram/pages/info/friendLinks/friendLinks.js
// 友邻校园：其他高校的猫谱小程序。只读 setting.friendLink，展示策略与「友链管理」页一致。
import { signCosUrl, formatCount } from "../../../utils/common";
import { fallbackLogo } from "../../../utils/assets";
import api from "../../../utils/cloudApi";
import { text as text_cfg } from "../../../config";

const app = getApp();

// 友链展示策略的默认值，与 manage/friendLinks 页保持一致
const FRIEND_DISPLAY_VERSION = 2;
const FRIEND_DISPLAY_DEFAULT = {
  maxCount: 8,
  sortBy: "manual",
  hideSilent: true,
  showSelf: false,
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

function selfAppid() {
  try {
    return (wx.getAccountInfoSync().miniProgram || {}).appId || "";
  } catch (e) {
    return "";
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

// 按展示策略过滤/排序/截断，再拼一行统计文案（与关于页原友链区块同一套规则）
function buildFriendApps(friendLink, self) {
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
    if (!display.showSelf && self && item.appid === self) return false;
    if (display.hideSilent && item.source !== "manual" && item.lastReportAt) {
      if (now - friendTime(item.lastReportAt) > FRIEND_SILENT_MS) return false;
    }
    return true;
  });

  const sorters = {
    manual: () => 0,
    cats: (a, b) => ((b.stats && b.stats.cats) || 0) - ((a.stats && a.stats.cats) || 0),
    lastReportAt: (a, b) => friendTime(b.lastReportAt) - friendTime(a.lastReportAt),
    name: (a, b) => String(a.name || "").localeCompare(String(b.name || ""), "zh"),
  };
  apps.sort(sorters[display.sortBy] || sorters.manual);

  if (hideAll) return [];
  if (!display.unlimited) {
    const maxCount = Math.max(1, Number(display.maxCount) || FRIEND_DISPLAY_DEFAULT.maxCount);
    apps = apps.slice(0, maxCount);
  }

  return apps.map((item) => {
    const stats = item.stats || {};
    const parts = [
      stats.cats ? formatCount(stats.cats) + "猫" : "",
      stats.photos ? formatCount(stats.photos) + "照" : "",
      stats.notes ? formatCount(stats.notes) + "贴" : "",
    ].filter(Boolean);
    return Object.assign({}, item, {
      // 中心列表给的字段是 logoUrl；老快照里存的是 logo，两个都认
      logo: item.logo || item.logoUrl || fallbackLogo,
      statsText: parts.join(" "),
      campusText: item.campus || item.city || "",
      lastReportText: item.lastReportAt ? fmtDay(item.lastReportAt) : "",
    });
  });
}

Page({
  data: {
    apps: [],
    loaded: false, // 首次结果回来前不显示空态，避免「还没有友邻」闪一下
  },

  onLoad() {
    // 友链管理页保存后会发 friendLinksUpdated：先记一笔，回来 onShow 再重载
    this.onFriendLinksUpdated = () => { this._dirty = true; };
    app.globalData.eventBus.$on("friendLinksUpdated", this.onFriendLinksUpdated);
    this.loadApps();
  },

  onShow() {
    if (this._dirty) {
      this._dirty = false;
      this.loadApps();
    }
  },

  onUnload() {
    app.globalData.eventBus.$off("friendLinksUpdated", this.onFriendLinksUpdated);
  },

  async onPullDownRefresh() {
    await this.loadApps();
    wx.stopPullDownRefresh();
  },

  async loadApps() {
    try {
      const { result } = await app.cloud.db.collection("setting").findOne({ _id: "friendLink" });
      const apps = buildFriendApps(result, selfAppid());
      // 并行签名 logo，友链数量直接决定串行时的等待时长
      await Promise.all(apps.map(async (item) => {
        item.logo = await signCosUrl(item.logo);
      }));
      this.setData({ apps, loaded: true });
      this.refreshLogos();
    } catch (e) {
      console.warn("[friendLinks] 读取友邻校园失败", e);
      this.setData({ loaded: true });
    }
  },

  // 中心托管的 logo 只有 10 分钟有效的临时链接，库里存的那张早过期了，这里现取一批新的；
  // 取不到就保留旧值（binderror 会兜成默认图）
  async refreshLogos() {
    const ids = (this.data.apps || []).map((a) => a.appid).filter(Boolean);
    if (!ids.length) return;
    try {
      const res = await api.friendLinkOp({ op: "logos", ids });
      const map = (res && res.ok && res.logos) || {};
      const patch = {};
      (this.data.apps || []).forEach((a, i) => {
        if (map[a.appid]) patch[`apps[${i}].logo`] = map[a.appid];
      });
      if (Object.keys(patch).length) this.setData(patch);
    } catch (e) {
      // 中心暂时取不到就沿用库里的地址
    }
  },

  // 图裂了先重取一次新链接，还不行才换默认图（每个 appid 只给一次机会，防止无限换图）
  async onLogoError(e) {
    const appid = e.currentTarget.dataset.appid;
    const i = (this.data.apps || []).findIndex((a) => a.appid === appid);
    if (i < 0) return;
    const item = this.data.apps[i];
    this._retried = this._retried || {};
    if (this._retried[appid] || item.logo === fallbackLogo) {
      if (item.logo !== fallbackLogo) this.setData({ [`apps[${i}].logo`]: fallbackLogo });
      return;
    }
    this._retried[appid] = true;
    if (item.source !== "manual" && item.logo) {
      try {
        const res = await api.friendLinkOp({ op: "logos", ids: [appid] });
        const fresh = (res && res.ok && res.logos && res.logos[appid]) || "";
        if (fresh && fresh !== item.logo) {
          this.setData({ [`apps[${i}].logo`]: fresh });
          return;
        }
      } catch (err) {
        // 取不到就按失败处理
      }
    }
    this.setData({ [`apps[${i}].logo`]: fallbackLogo });
  },

  // 点卡片直接跳对方小程序；用户点取消也算 fail，不弹窗
  openApp(e) {
    const appid = e.currentTarget.dataset.appid;
    if (!appid) return;
    wx.navigateToMiniProgram({
      appId: appid,
      fail: (err) => {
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

  onShareAppMessage() {
    return {
      title: text_cfg.app_name + " · 友邻校园",
      path: "/pages/info/friendLinks/friendLinks",
    };
  },

  onShareTimeline() {
    return { title: text_cfg.app_name + " · 友邻校园" };
  },
});
