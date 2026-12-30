// 「我的拾光册」：68 枚成就徽章展示（新体系，走 achievement 的 v2 分支）。
// 普通成就：已解锁显示彩色，未解锁显示灰度图 + 名称 + 条件 + 进度。
// 特殊成就（奇遇/星光）：未解锁只显示神秘占位，不泄露真实名称/条件。
import { getCatalog, sync, markRead } from "../../../utils/achievementV2";
import { queueAchievementUnlocks } from "../../../utils/achievementUnlock";

// 系列展示顺序由服务端下发（seriesOrder），此处仅兜底
const FALLBACK_ORDER = [
  '初来乍到', '猫谱观察家', '拾光摄影师', '猫猫收藏家', '猫谱播报员',
  '人气猫友', '识猫侦探', '四季陪伴', '猫谱守望者', '猫谱档案员',
  '猫谱信使', '猫谱探险家', '猫谱常驻民', '奇遇收藏家', '星光纪念馆',
];

const LEVEL_ORDER = ['初识', '熟悉', '资深', '卓越'];

Page({
  data: {
    loaded: false,
    series: [],
    unlockedCount: 0,
    totalCount: 0,
    normalCount: 0,
    specialCount: 0,
    percent: 0,
    showDetail: false,
    selected: null,
  },

  // 点击徽章：已解锁或普通未解锁都可查看详情；特殊未解锁不响应
  onBadgeTap(e) {
    const { index, sub } = e.currentTarget.dataset;
    const badge = this.data.series[index]?.badges?.[sub];
    if (!badge) return;
    if (badge.hidden && !badge.unlocked) return;
    // 已获得徽章：附加「我的记录」等展示信息（来自 sync 的 earned）
    const earned = (this._earnedMap || {})[badge.id];
    // 普通未获得：计算当前完成数据与剩余任务量（标量型 minimum 才有意义）
    const pending = (!badge.unlocked && !badge.hidden) ? this.pendingInfo(badge) : null;
    this.setData({
      showDetail: true,
      selected: {
        ...badge,
        seriesName: this.data.series[index].name,
        displayImage: this.resolveImage(badge, badge.unlocked),
        intro: badge.intro || '',
        condition: badge.condition || '',
        recordText: earned?.record || (pending ? pending.currentText : ''),
        recordHasValue: (earned?.recordHasValue) || (pending ? pending.hasValue : false),
        snapshotText: earned?.snapshot || '',
        decaying: earned?.decaying || false,
        earnedAt: badge.earnedAt || '',
        remainText: pending ? pending.remainText : '',
      },
    });
  },

  closeDetail() {
    this.setData({ showDetail: false, selected: null });
  },

  async onLoad() {
    await this.load();
  },

  async onShow() {
    // 从详情或其它页面返回时，静默刷新进度（不重新拉目录，避免闪烁）
    if (this.data.loaded) this.refresh();
  },

  async onPullDownRefresh() {
    await this.load(true);
    wx.stopPullDownRefresh();
  },

  async load(force = false) {
    wx.showLoading({ title: '加载中...' });
    try {
      const [catalog, syncResult] = await Promise.all([getCatalog(), sync()]);
      this.applyCatalog(catalog, syncResult);
      // 新解锁入队弹动效（按数量分单枚/多枚/集合/历史补发四类弹窗）
      if (syncResult.newlyUnlocked?.length) {
        const unlockedDefs = syncResult.newlyUnlocked.map(id => {
          const d = catalog.defs.find(x => x.id === id);
          if (!d) return null;
          return {
            key: id,
            name: d.name,
            series: d.series,
            level: d.level,
            description: d.condition,
            image: d.image,          // 彩色原图
            placeholderUrl: d.placeholderUrl || '',
            hidden: d.hidden,
          };
        }).filter(Boolean);
        const isMigrated = syncResult.migrated?.length > 0 &&
          syncResult.newlyUnlocked.every(id => (syncResult.migrated || []).includes(id));
        queueAchievementUnlocks(unlockedDefs, syncResult.newlyUnlocked, { migrated: isMigrated });
      }
    } catch (e) {
      console.error('加载拾光册失败', e);
      wx.showToast({ title: '拾光册加载失败，请稍后重试', icon: 'none' });
    } finally {
      wx.hideLoading();
      this.setData({ loaded: true });
    }
    // 展示后标记通知已读，清除「我的」页角标
    markRead().catch(() => {});
  },

  async refresh() {
    try {
      const syncResult = await sync();
      // 更新获得记录映射（记录值会随时间继续累计）
      if (syncResult.earned?.length) {
        const earnedMap = {};
        (syncResult.earned || []).forEach(e => { earnedMap[e.key || e.id] = e; });
        this._earnedMap = earnedMap;
      }
      // 只更新解锁状态与计数，不动目录结构
      const owned = new Set(syncResult.owned || []);
      const series = this.data.series.map(s => {
        const badges = s.badges.map(b => {
          const unlocked = owned.has(b.id);
          return { ...b, unlocked, displayImage: this.resolveImage(b, unlocked) };
        });
        const unlockedInSeries = badges.filter(b => b.unlocked).length;
        return {
          ...s,
          badges,
          unlockedInSeries,
          collected: badges.length > 0 && unlockedInSeries === badges.length,
        };
      });
      const unlockedCount = [...owned].filter(id => this._allIds?.has(id)).length;
      const totalCount = this.data.totalCount;
      this.setData({
        series,
        unlockedCount,
        percent: totalCount ? Math.round(unlockedCount * 100 / totalCount) : 0,
      });
    } catch (e) {
      console.warn('刷新拾光册进度失败', e);
    }
  },

  applyCatalog(catalog, syncResult) {
    const owned = new Set(syncResult.owned || []);
    // 获得记录映射（id -> 记录），含获得日期、我的记录、快照等
    const earnedAt = {};
    const earnedMap = {};
    (syncResult.earned || []).forEach(e => {
      earnedAt[e.key || e.id] = this.fmtDate(e.create_date || e.earnedAt);
      earnedMap[e.key || e.id] = e;
    });
    this._earnedMap = earnedMap;

    const allIds = new Set(catalog.defs.map(d => d.id));
    this._allIds = allIds;

    // 进度：metric -> 当前值；单位：metric -> 单位
    const progress = syncResult.progress || {};
    this._progress = progress;
    this._unitMap = catalog.units || {};

    // 按系列分组
    const order = catalog.seriesOrder || FALLBACK_ORDER;
    const bySeries = {};
    catalog.defs.forEach(def => {
      (bySeries[def.series] = bySeries[def.series] || []).push(def);
    });

    const series = order
      .filter(name => bySeries[name])
      .map(name => {
        const badges = (bySeries[name] || [])
          .slice()
          .sort((a, b) => LEVEL_ORDER.indexOf(a.level) - LEVEL_ORDER.indexOf(b.level))
          .map(def => {
            const unlocked = owned.has(def.id);
            return {
              ...def,
              unlocked,
              earnedAt: earnedAt[def.id] || '',
              // 明确图片选择：已解锁→彩色原图；未解锁普通→灰度图；未解锁特殊→专属占位图
              displayImage: this.resolveImage(def, unlocked),
              progressText: this.progressText(def, progress),
            };
          });
        const unlockedInSeries = badges.filter(b => b.unlocked).length;
        return {
          name,
          hidden: badges.every(b => b.hidden),
          badges,
          unlockedInSeries,
          totalInSeries: badges.length,
          // 系列是否全部集齐
          collected: badges.length > 0 && unlockedInSeries === badges.length,
        };
      });

    const unlockedCount = [...owned].filter(id => allIds.has(id)).length;
    const totalCount = catalog.defs.length;

    this.setData({
      series,
      unlockedCount,
      totalCount,
      normalCount: catalog.normalCount,
      specialCount: catalog.specialCount,
      percent: totalCount ? Math.round(unlockedCount * 100 / totalCount) : 0,
    });
  },

  // 图片选择：严格按状态映射
  //   已解锁（普通/特殊）→ 彩色原图 image
  //   未解锁普通        → 灰度图 imageGray
  //   未解锁特殊        → 专属神秘占位图 placeholderUrl（服务端下发完整 URL）
  resolveImage(def, unlocked) {
    if (unlocked) return def.image || '';
    if (def.hidden) return def.placeholderUrl || def.placeholder || '';
    return def.imageGray || def.image || '';
  },

  // 普通成就的进度文案（有 minimum 时展示）
  progressText(def, progress) {
    if (def.hidden) return '';
    const value = progress?.[def.metric];
    if (value === undefined || value === null) return def.condition || '';
    return def.condition || '';
  },

  // 普通未获得徽章的当前完成数据与剩余任务量（标量型 minimum）
  // 返回 { currentText, remainText, hasValue }；对象型多条件或值缺失时 hasValue=false
  pendingInfo(def) {
    const progress = this._progress || {};
    const value = progress[def.metric];
    const min = def.minimum;
    if (value === undefined || value === null || min === undefined || min === null) {
      return { currentText: '', remainText: '', hasValue: false };
    }
    // 对象型多条件不显示单一进度
    if (typeof min === 'object' || typeof value === 'object') {
      return { currentText: '', remainText: '', hasValue: false };
    }
    const cur = Math.floor(Number(value));
    const thr = Math.floor(Number(min));
    if (!Number.isFinite(cur) || !Number.isFinite(thr)) {
      return { currentText: '', remainText: '', hasValue: false };
    }
    const unit = (this._unitMap || {})[def.metric] || '';
    const remain = Math.max(0, thr - cur);
    const currentText = `已完成 ${cur}${unit ? ' ' + unit : ''}`;
    const remainText = `还差 ${remain}${unit ? ' ' + unit : ''}点亮`;
    return { currentText, remainText, hasValue: true };
  },

  // 格式化获得日期
  fmtDate(t) {
    if (!t) return '';
    const d = new Date(t);
    if (Number.isNaN(d.getTime())) return '';
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  },

  // 图片加载失败兜底：避免空白
  onImgError(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    // 尝试回退：若彩色加载失败，普通徽章回退灰度；特殊回退占位
    const series = this.data.series;
    for (const s of series) {
      for (const b of s.badges) {
        if (b.id !== id || b._imgFallback) continue;
        const fallback = b.unlocked ? (b.imageGray || '') : '';
        if (!fallback) return;
        b._imgFallback = true;
        this.setData({ series });
        return;
      }
    }
  },

  onShareAppMessage() {
    return {
      title: '快来看看我的拾光册~',
      path: '/pages/info/myAchievement/myAchievement',
    };
  },

  onShareTimeline() {
    return { title: '快来看看我的拾光册~' };
  },
});
