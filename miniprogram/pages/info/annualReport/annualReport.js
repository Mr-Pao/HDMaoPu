// 年度吸猫报告：把一年的浏览、拍照、留言、点赞与成就，汇总成一条可以往下滑的长页
// 数据口径（与云函数 unionOp/annualReport 对齐）：
//   · catsViewed / followCats / colours 是用户文档上的累计快照，文案必须带「累计」「已经」等字样
//   · photos / comments / likes / achievements / activeDays / campuses / months / topCat / badges 均按当年过滤
import { signCosUrl } from "../../../utils/common";
import api from "../../../utils/cloudApi";
import { text as text_cfg } from "../../../config";

const TOPCAT_THUMB_PX = 600;
// 口味条的颜色：暖橘打头，灰绿垫底，与年度报告的暖金强调色一致
const COLOUR_PALETTE = ["#ffa040", "#f2c6a0", "#8b7b6b", "#3b343a", "#e8a07a", "#a8c3a0", "#d9b382", "#cfd6c8"];
const EMPTY_SUMMARY = {
  catsViewed: 0,
  followCats: 0,
  photos: 0,
  comments: 0,
  likes: 0,
  achievements: 0,
  activeDays: 0,
  photosLiked: 0,
  catsPhotographed: 0,
};

function toCount(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function firstChar(text) {
  const chars = Array.from(String(text || "").trim());
  return chars.length ? chars[0] : "";
}

function pad2(n) {
  return n < 10 ? "0" + n : "" + n;
}

function normalizeSummary(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const out = {};
  Object.keys(EMPTY_SUMMARY).forEach((key) => {
    out[key] = toCount(src[key]);
  });
  return out;
}

// 成就日期 "2026-09-21" → "9 月 21 日解锁"；其他格式原样显示
function badgeDateLabel(date) {
  const text = date == null ? "" : String(date).trim();
  if (!text) return "";
  const matched = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (matched) return `${Number(matched[2])} 月 ${Number(matched[3])} 日解锁`;
  return text;
}

// 封面主句：累计的 catsViewed 只配「已经遇见」，不冒充当年数据
function buildCover(year, summary) {
  const { catsViewed, followCats, photos, comments, likes, achievements, activeDays } = summary;
  if (catsViewed > 0) {
    let sub = "";
    if (photos > 0) sub = `${year} 年，你拍下了 ${photos} 张照片`;
    else if (comments > 0) sub = `${year} 年，你留下了 ${comments} 条留言`;
    else if (likes > 0) sub = `${year} 年，你给小猫点了 ${likes} 次赞`;
    else if (achievements > 0) sub = `${year} 年，你解锁了 ${achievements} 枚成就`;
    return { lead: "在猫谱里，你已经遇见了", num: catsViewed, hasNum: true, unit: "只小猫", sub };
  }
  if (photos > 0) {
    return {
      lead: "这一年，你在猫谱里拍下了",
      num: photos,
      hasNum: true,
      unit: "张照片",
      sub: comments > 0 ? `还留下了 ${comments} 条留言` : "",
    };
  }
  if (comments > 0) return { lead: "这一年，你在猫谱里留下了", num: comments, hasNum: true, unit: "条留言", sub: "" };
  if (likes > 0) return { lead: "这一年，你给小猫们点了", num: likes, hasNum: true, unit: "次赞", sub: "" };
  if (achievements > 0) return { lead: "这一年，你解锁了", num: achievements, hasNum: true, unit: "枚成就", sub: "" };
  if (followCats > 0) return { lead: "在猫谱里，你关注了", num: followCats, hasNum: true, unit: "只小猫", sub: "" };
  if (activeDays > 0) return { lead: "这一年，你在猫谱活跃了", num: activeDays, hasNum: true, unit: "天", sub: "" };
  return { lead: "这一年，你在猫谱里留下了自己的足迹", num: 0, hasNum: false, unit: "", sub: "" };
}

// 校区：count 是当年在这些校区上传的照片数；条长以最大值为 100%
function buildCampusList(raw) {
  const items = (Array.isArray(raw) ? raw : [])
    .map((item) => ({
      name: item && item.name != null && String(item.name).trim() ? String(item.name).trim() : "其他",
      count: toCount(item && item.count),
    }))
    .filter((item) => item.count > 0);
  if (!items.length) return [];
  const max = items.reduce((m, item) => Math.max(m, item.count), 0);
  return items.map((item, index) => ({
    name: item.name,
    count: item.count,
    pct: index === 0 ? 100 : Math.max(6, Math.round((item.count / max) * 100)),
    top: index === 0,
  }));
}

// 口味：colours 是累计数据，按总数算百分比
function buildColourList(raw) {
  const items = (Array.isArray(raw) ? raw : [])
    .map((item) => ({
      name: item && item.name != null && String(item.name).trim() ? String(item.name).trim() : "未知",
      count: toCount(item && item.count),
    }))
    .filter((item) => item.count > 0);
  const total = items.reduce((sum, item) => sum + item.count, 0);
  if (!total) return { list: [], total: 0 };
  const list = items.map((item, index) => {
    const muted = item.name === "未知" || item.name === "其他";
    return {
      name: item.name,
      count: item.count,
      pct: Math.max(1, Math.round((item.count / total) * 100)),
      color: muted ? "#cfd6c8" : COLOUR_PALETTE[index % COLOUR_PALETTE.length],
    };
  });
  return { list, total };
}

// 月度节奏：全 0 就不渲染这屏；最高柱 100%，峰值月由云函数给出、与柱数据对不上时按最大值兜底
function buildMonthBars(rawMonths, peakMonth) {
  const source = Array.isArray(rawMonths) ? rawMonths : [];
  const months = [];
  for (let i = 0; i < 12; i++) months.push(toCount(source[i]));
  const max = months.reduce((m, v) => Math.max(m, v), 0);
  if (max <= 0) return { monthBars: [], peakText: "" };
  let peakIdx = -1;
  if (peakMonth && peakMonth.month !== undefined) {
    const idx = Number(peakMonth.month) - 1;
    if (Number.isInteger(idx) && idx >= 0 && idx < 12 && months[idx] > 0) peakIdx = idx;
  }
  if (peakIdx < 0) peakIdx = months.indexOf(max);
  const monthBars = months.map((count, i) => ({
    month: i + 1,
    count,
    height: count > 0 ? Math.max(6, Math.round((count / max) * 100)) : 4,
    isPeak: i === peakIdx,
  }));
  return { monthBars, peakText: `${peakIdx + 1} 月最活跃，共 ${months[peakIdx]} 次` };
}

function buildBadges(raw) {
  return (Array.isArray(raw) ? raw : [])
    .map((item, index) => {
      const name = item && (item.name || item.key) ? String(item.name || item.key).trim() : "";
      if (!name) return null;
      const key = item && item.key ? String(item.key) : name;
      return {
        id: `${index}-${key}`,
        name,
        initial: firstChar(name),
        image: (item && item.image) || "",
        dateLabel: badgeDateLabel(item && item.date),
      };
    })
    .filter(Boolean);
}

Page({
  data: {
    // 品牌名取 config.text.app_name 唯一致源，改名自动同步（不要在页面写死）
    appName: text_cfg.app_name,
    // 沉浸式导航：pageNav 回传的导航栏高度（px）、是否已滚过封面（决定导航栏材质）
    navH: 64,
    navScrolled: false,
    // loading | error | ready
    status: "loading",
    empty: false,
    emptyMode: "",
    emptyTitle: "",
    emptyDesc: "",
    year: new Date().getFullYear(),
    sectionNo: { stats: "", topCat: "", campus: "", colour: "", month: "", badge: "" },
    // 封面
    coverLead: "",
    coverNum: 0,
    coverHasNum: false,
    coverUnit: "",
    coverSub: "",
    // 数据总览
    stats: [],
    // 年度之猫
    topCat: null,
    topCatPic: "",
    topCatPicFailed: false,
    // 足迹校区
    campusList: [],
    campusNote: "",
    // 吸猫口味
    colourList: [],
    colourTotal: 0,
    insightText: "",
    // 月度活跃
    monthBars: [],
    peakText: "",
    // 高光成就
    badges: [],
  },

  onLoad() {
    this.loadReport();
  },

  onShow() {
    // 别的页面（如二级页 pageNav）会把状态栏改成黑字并带走，回到本页按当前位置重设
    const loadingOrEmpty = this.data.status !== "ready" || this.data.empty;
    this.syncStatusBar(loadingOrEmpty ? 999 : (this._lastScrollTop || 0), true);
  },

  onPageScroll(e) {
    const top = (e && e.scrollTop) || 0;
    this._lastScrollTop = top;
    // 只在跨阈值时 setData，滚动过程零开销
    const scrolled = top > 48;
    if (scrolled !== this.data.navScrolled) this.setData({ navScrolled: scrolled });
    this.syncStatusBar(top);
  },

  // pageNav 算好导航栏高度后回传，封面顶部据此让位
  onNavMetrics(e) {
    const h = e && e.detail && e.detail.navH;
    if (h && h !== this.data.navH) this.setData({ navH: h });
  },

  // 导航栏还没淡入材质时（封面顶部）状态栏压在深绿上 → 白字；
  // 一旦滚过阈值、浅色材质盖上来（此后包括结尾屏）→ 黑字，始终和导航栏底色一致
  syncStatusBar(scrollTop, force) {
    const dark = scrollTop <= 48;
    if (!force && dark === this._statusDark) return;
    this._statusDark = dark;
    wx.setNavigationBarColor({
      frontColor: dark ? "#ffffff" : "#000000",
      backgroundColor: dark ? "#0C5F03" : "#f7f6f4",
      animation: { duration: 150 },
    });
  },

  async loadReport() {
    this.setData({ status: "loading", empty: false });
    try {
      const res = await api.getAnnualReport();
      await this.applyReport(res);
    } catch (err) {
      console.error("[annualReport] 加载年度报告失败:", err);
      this.setData({ status: "error" });
      this.syncStatusBar(999, true);
    }
  },

  async applyReport(res) {
    if (!res || res.ok === false) {
      if (res && res.needLogin) {
        this.showEmptyState("needLogin", new Date().getFullYear(), EMPTY_SUMMARY);
        return;
      }
      this.setData({ status: "error" });
      this.syncStatusBar(999, true);
      return;
    }

    const year = Number.isInteger(res.year) ? res.year : new Date().getFullYear();
    const summary = normalizeSummary(res.summary);
    if (res.empty === true) {
      this.showEmptyState("noRecord", year, summary);
      return;
    }

    // ── 封面 ──
    const cover = buildCover(year, summary);

    // ── 数据总览：遇见的猫是累计，其余五项是当年 ──
    const yearTag = `${year} 年`;
    const stats = [
      { key: "catsViewed", label: "遇见的猫", value: summary.catsViewed, unit: "只", hint: "累计遇见", accent: "" },
      {
        key: "photos",
        label: "上传照片",
        value: summary.photos,
        unit: "张",
        hint: summary.photosLiked > 0 ? `被赞 ${summary.photosLiked} 次` : yearTag,
        accent: "",
      },
      { key: "comments", label: "留言", value: summary.comments, unit: "条", hint: yearTag, accent: "" },
      { key: "likes", label: "点赞", value: summary.likes, unit: "次", hint: yearTag, accent: "" },
      { key: "achievements", label: "解锁成就", value: summary.achievements, unit: "枚", hint: yearTag, accent: "gold" },
      { key: "activeDays", label: "活跃天数", value: summary.activeDays, unit: "天", hint: yearTag, accent: "" },
    ];

    // ── 年度之猫：pic 是原始 COS key，这里现签 ──
    let topCat = null;
    let topCatPic = "";
    const tc = res.topCat && res.topCat._id && toCount(res.topCat.count) > 0 ? res.topCat : null;
    if (tc) {
      const rawName = tc.name == null ? "" : String(tc.name).trim();
      if (tc.pic) {
        try {
          topCatPic = (await signCosUrl(tc.pic, { thumb: TOPCAT_THUMB_PX })) || "";
        } catch (err) {
          console.warn("[annualReport] 年度之猫配图签名失败:", err);
          topCatPic = "";
        }
      }
      topCat = {
        _id: String(tc._id),
        name: rawName || "无名猫",
        initial: rawName ? firstChar(rawName) : "猫",
        no: tc._no == null ? "" : String(tc._no).trim(),
        count: toCount(tc.count),
        share: res.topCatShare ? String(res.topCatShare).trim() : "",
      };
    }

    // ── 足迹校区 ──
    const campusList = buildCampusList(res.campuses);
    const topCampus = campusList.length ? campusList[0] : null;
    const campusNote = topCampus && topCampus.name !== "其他"
      ? `今年你在${topCampus.name}拍了 ${topCampus.count} 张照片，是去得最多的校区。`
      : "";

    // ── 吸猫口味（累计）──
    const colour = buildColourList(res.colours);
    let insightText = "";
    if (colour.list.length) {
      const top = colour.list[0];
      if (top.name === "未知" || top.name === "其他") {
        insightText = `你遇见的 ${colour.total} 只小猫里，有 ${top.pct}% 的花色记录为「${top.name}」。`;
      } else {
        insightText = `你遇见的 ${colour.total} 只小猫里，${top.name}最多，占了 ${top.pct}%。`;
      }
    }

    // ── 月度活跃 / 高光成就 ──
    const month = buildMonthBars(res.months, res.peakMonth);
    const badges = buildBadges(res.badges);

    // 屏号按实际出现的屏顺排，避免缺屏时编号跳号
    const sectionNo = { stats: "", topCat: "", campus: "", colour: "", month: "", badge: "" };
    let seq = 0;
    const nextNo = () => pad2(++seq);
    sectionNo.stats = nextNo();
    if (topCat) sectionNo.topCat = nextNo();
    if (campusList.length) sectionNo.campus = nextNo();
    if (colour.list.length) sectionNo.colour = nextNo();
    if (month.monthBars.length) sectionNo.month = nextNo();
    if (badges.length) sectionNo.badge = nextNo();

    this.setData({
      status: "ready",
      empty: false,
      emptyMode: "",
      year,
      sectionNo,
      coverLead: cover.lead,
      coverNum: cover.num,
      coverHasNum: cover.hasNum,
      coverUnit: cover.unit,
      coverSub: cover.sub,
      stats,
      topCat,
      topCatPic,
      topCatPicFailed: false,
      campusList,
      campusNote,
      colourList: colour.list,
      colourTotal: colour.total,
      insightText,
      monthBars: month.monthBars,
      peakText: month.peakText,
      badges,
    }, () => this.syncStatusBar(this._lastScrollTop || 0, true));
  },

  // 空态：未登录 / 今年没有任何记录
  showEmptyState(mode, year, summary) {
    let title = "今年还没在猫谱留下足迹";
    let desc = "去猫谱翻翻小猫，明年这里就有你的年度报告";
    if (mode === "needLogin") {
      title = "登录后查看你的年度报告";
      desc = "登录后，这里会记录你和小猫们的这一年";
    } else if (summary && summary.catsViewed > 0) {
      // 以前遇见过小猫、只是今年没留下记录，别把话说成「从没来过」
      title = "今年还没留下记录";
    }
    this.setData({
      status: "ready",
      empty: true,
      emptyMode: mode,
      emptyTitle: title,
      emptyDesc: desc,
      year,
      topCat: null,
      topCatPic: "",
      topCatPicFailed: false,
    });
    this.syncStatusBar(999, true);
  },

  goGenealogy() {
    wx.switchTab({ url: "/pages/genealogy/genealogy" });
  },

  toTopCat() {
    const topCat = this.data.topCat;
    if (!topCat || !topCat._id) return;
    wx.navigateTo({ url: "/pages/genealogy/detailCat/detailCat?cat_id=" + topCat._id });
  },

  // 签名地址失效 / 图片 404 时退回名称首字占位
  onTopCatPicError() {
    this.setData({ topCatPicFailed: true });
  },

  onShareAppMessage() {
    return {
      title: `我的 ${this.data.year} 年度吸猫报告`,
      path: "/pages/info/annualReport/annualReport",
    };
  },

  onShareTimeline() {
    return { title: `我的 ${this.data.year} 年度吸猫报告` };
  },
});
