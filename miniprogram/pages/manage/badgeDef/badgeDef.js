import { checkAuth, isManagerAsync } from "../../../utils/user";
import { signCosUrl } from "../../../utils/common";
import { levelOrderMap, roundRate } from "../../../utils/badge";
import api from "../../../utils/cloudApi";
const app = getApp();

// 超管授予认证类型（对应 achievementV2.awardBadgeManually 的 type）
const CERT_OPTIONS = [
  { type: 'builder', label: '猫谱建设者' },
  { type: 'graduation', label: '青春留影' },
  { type: 'guardian', label: '猫谱守护者' },
];

// 把云函数返回的实际概率取到一位小数，并保证合计正好 100（最大余数法）
function roundRates(probs, levels) {
  // 先换成整数（单位 0.01%），避免浮点误差
  const tenths = probs.map(p => {
    const hundredths = Math.round(p.rate * 100);
    return { level: p.level, remainder: hundredths % 10, value: Math.floor(hundredths / 10) };
  });
  let rest = 1000 - tenths.reduce((acc, item) => acc + item.value, 0);
  [...tenths].sort((a, b) => b.remainder - a.remainder).forEach(item => {
    if (rest > 0) { item.value++; rest--; }
  });
  const rates = Object.fromEntries(levels.map(level => [level, 0]));
  for (const item of tenths) rates[item.level] = item.value / 10;
  return rates;
}

Page({

  /**
   * 页面的初始数据
   */
  data: {
    activeTab: 'cat',
    // 猫猫徽章（badge_def / 抽取概率 / 兑换码）——独立于成就体系，保持原样
    badgeDefs: [],
    catGroups: [],
    catLoading: false,
    catError: '',
    weightRows: [],
    weightHint: '',
    weightError: '',
    weightsDirty: false,
    savingWeights: false,
    // 用户徽章 → V2 拾光册（68 枚默认定义 + 数据库覆盖层，支持后台编辑/新增/下架 + 超管工具）
    superManager: false,
    v2Loading: false,
    v2Loaded: false,
    v2Error: '',
    v2Series: [],
    v2Total: 0,
    v2Normal: 0,
    v2Special: 0,
    certOptions: CERT_OPTIONS,
    userKeyword: '',
    searchingUsers: false,
    userResults: [],
    targetUser: null,
    badgeOptions: [],
    badgeIndex: -1,
    acting: false,
    actLog: '',
  },

  jsData: {
    weightLevels: [],   // 全部等级，顺序同云函数
    presentLevels: [],  // 已有徽章的等级
    rateInputs: {},     // 输入框里的百分比（字符串）
    rateValues: {},     // 按当前输入算出的各等级百分比（含自动补齐）
    savedRates: {},     // 当前生效的百分比
  },

  /**
   * 生命周期函数--监听页面加载
   */
  async onLoad() {
    await checkAuth(this, 2);
    if (this.data.auth) {
      this.setData({ canEdit: true, superManager: !!(await isManagerAsync(99)) });
      await this.loadBadgeDefs();
    }
  },

  async onShow() {
    if (!this.data.auth) return;
    if (this.data.activeTab === 'cat') await this.loadBadgeDefs();
    else await this.loadV2Catalog(true);
  },

  switchTab(e) {
    const activeTab = e.currentTarget.dataset.tab;
    if (activeTab === this.data.activeTab) return;
    this.setData({ activeTab });
    if (activeTab === 'cat') this.loadBadgeDefs();
    else this.loadV2Catalog();
  },

  // ===== 用户徽章 V2 目录（可编辑） =====
  async loadV2Catalog(force) {
    if (this.data.v2Loading) return;
    if (this.data.v2Loaded && !force) return;
    this.setData({ v2Loading: true, v2Error: '' });
    try {
      const { result } = await app.cloud.function.invoke('unionOp', {
        unionAction: 'achievement', op: 'v2AdminCatalog',
      });
      if (!result?.ok) throw new Error(result?.error || '读取失败');
      const holders = result.holders || {};
      const defs = (result.defs || []).map(def => ({ ...def, holders: holders[def.id] || 0 }));
      const seriesNames = [...new Set([...(result.seriesOrder || []), ...defs.map(def => def.series)])];
      const v2Series = seriesNames.map(name => {
        const items = defs.filter(def => def.series === name).sort((a, b) => String(a.id).localeCompare(String(b.id)));
        return { name, count: items.length, hidden: items.length > 0 && items.every(def => def.hidden), items };
      }).filter(group => group.items.length);
      const badgeOptions = defs.map(def => ({
        id: def.id,
        label: `${def.series} · ${def.name}${def.level ? `（${def.level}）` : ''}`,
      }));
      this.setData({
        v2Series,
        v2Total: result.totalCount || defs.length,
        v2Normal: result.normalCount || 0,
        v2Special: result.specialCount || 0,
        badgeOptions,
        v2Loaded: true,
      });
    } catch (error) {
      this.setData({ v2Error: error.message || '用户徽章读取失败' });
    } finally {
      this.setData({ v2Loading: false });
    }
  },

  onReloadV2() {
    this.loadV2Catalog(true);
  },

  onAddUserBadge() {
    wx.navigateTo({ url: '/pages/manage/badgeDef/editUserBadge/editUserBadge' });
  },

  onEditUserBadge(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.navigateTo({ url: '/pages/manage/badgeDef/editUserBadge/editUserBadge?id=' + id });
  },

  // ===== 超管工具：按昵称搜用户 → 重算 / 授予认证 / 直接发徽章 =====
  onUserKeyword(e) {
    this.setData({ userKeyword: e.detail.value });
  },

  async searchUsers() {
    if (this.data.searchingUsers) return;
    const keyword = (this.data.userKeyword || '').trim();
    if (!keyword) {
      wx.showToast({ title: '请输入昵称关键词', icon: 'none' });
      return;
    }
    this.setData({ searchingUsers: true, userResults: [], targetUser: null, actLog: '' });
    try {
      const { result } = await app.cloud.db.collection('user').find(
        { 'userInfo.nickName': { $regex: keyword } }, { limit: 10 },
      );
      const users = await Promise.all((result || []).map(async u => ({
        openid: u.openid || u._openid || '',
        nickName: u.userInfo?.nickName || '匿名用户',
        avatarUrl: u.userInfo?.avatarUrl ? await signCosUrl(u.userInfo.avatarUrl) : '',
      })));
      const userResults = users.filter(u => u.openid);
      this.setData({ userResults });
      if (!userResults.length) wx.showToast({ title: '没找到用户', icon: 'none' });
    } catch (error) {
      wx.showToast({ title: '用户搜索失败', icon: 'none' });
    } finally {
      this.setData({ searchingUsers: false });
    }
  },

  selectTarget(e) {
    const user = this.data.userResults[Number(e.currentTarget.dataset.index)];
    if (!user) return;
    this.setData({ targetUser: user, badgeIndex: -1, actLog: '' });
  },

  async rejudgeTarget() {
    const target = this.data.targetUser;
    if (!target || this.data.acting) return;
    const confirmed = await new Promise(resolve => wx.showModal({
      title: '重算该用户成就',
      content: `将删除 ${target.nickName} 的用户徽章获得记录，并按当前数据重新判定全部徽章。`,
      success: res => resolve(res.confirm),
      fail: () => resolve(false),
    }));
    if (!confirmed) return;
    this.setData({ acting: true });
    try {
      const { result } = await app.cloud.function.invoke('unionOp', {
        unionAction: 'achievement', op: 'v2Rejudge', target: target.openid,
      });
      if (!result?.ok) throw new Error(result?.error || '重算失败');
      const removed = (result.removed || []).length;
      const owned = (result.owned || []).length;
      const awarded = (result.awarded || []).length;
      const msg = `移除 ${removed} 枚，重新判定后拥有 ${owned} 枚（补发 ${awarded} 枚）`;
      this.setData({ actLog: `${target.nickName}：${msg}` });
      wx.showModal({ title: '重算完成', content: msg, showCancel: false });
      await this.loadV2Catalog(true);
    } catch (error) {
      wx.showToast({ title: error.message || '重算失败', icon: 'none' });
    } finally {
      this.setData({ acting: false });
    }
  },

  async grantCert(e) {
    const type = e.currentTarget.dataset.type;
    const target = this.data.targetUser;
    const option = CERT_OPTIONS.find(item => item.type === type);
    if (!target || !option || this.data.acting) return;
    const confirmed = await new Promise(resolve => wx.showModal({
      title: `授予「${option.label}」`,
      content: `为 ${target.nickName} 写入「${option.label}」官方认证，并立即重算相关成就（认证类徽章仍需满足其它条件）。`,
      success: res => resolve(res.confirm),
      fail: () => resolve(false),
    }));
    if (!confirmed) return;
    this.setData({ acting: true });
    try {
      const { result } = await app.cloud.function.invoke('unionOp', {
        unionAction: 'achievement', op: 'v2Grant', target: target.openid, type,
      });
      if (!result?.ok) throw new Error(result?.error || '授予失败');
      const awarded = (result.awarded || []).length;
      const msg = result.existed
        ? `此前已有「${option.label}」认证${awarded ? `，本次新点亮 ${awarded} 枚` : ''}`
        : `已授予「${option.label}」认证${awarded ? `，新点亮 ${awarded} 枚徽章` : ''}`;
      this.setData({ actLog: `${target.nickName}：${msg}` });
      wx.showToast({ title: result.existed ? '已有该认证' : '已授予', icon: 'success' });
      await this.loadV2Catalog(true);
    } catch (error) {
      wx.showToast({ title: error.message || '授予失败', icon: 'none' });
    } finally {
      this.setData({ acting: false });
    }
  },

  onBadgePick(e) {
    this.setData({ badgeIndex: Number(e.detail.value) });
  },

  async grantBadge() {
    const target = this.data.targetUser;
    const option = this.data.badgeOptions[this.data.badgeIndex];
    if (!target || !option || this.data.acting) return;
    const confirmed = await new Promise(resolve => wx.showModal({
      title: '直接发放徽章',
      content: `为 ${target.nickName} 发放「${option.label}」（不校验条件，已有则跳过）。`,
      success: res => resolve(res.confirm),
      fail: () => resolve(false),
    }));
    if (!confirmed) return;
    this.setData({ acting: true });
    try {
      const { result } = await app.cloud.function.invoke('unionOp', {
        unionAction: 'achievement', op: 'v2Grant', target: target.openid, badgeId: option.id,
      });
      if (!result?.ok) throw new Error(result?.error || '发放失败');
      const awarded = (result.awarded || []).length;
      const msg = result.exists ? '该用户已拥有这枚徽章' : (awarded ? `已发放「${option.label}」` : '未发放');
      this.setData({ actLog: `${target.nickName}：${msg}` });
      wx.showToast({ title: result.exists ? '已拥有' : '已发放', icon: result.exists ? 'none' : 'success' });
      await this.loadV2Catalog(true);
    } catch (error) {
      wx.showToast({ title: error.message || '发放失败', icon: 'none' });
    } finally {
      this.setData({ acting: false });
    }
  },

  // ===== 猫猫徽章（独立体系：badge_def / 抽取概率 / 兑换码） =====
  async loadBadgeDefs() {
    if (this.data.catLoading) return;
    this.setData({ catLoading: true, catError: '' });
    try {
      const { result: total } = await app.cloud.db.collection('badge_def').count({});
      const rows = [];
      while (rows.length < total) {
        const { result: batch } = await app.cloud.db.collection('badge_def').find({}, { skip: rows.length, limit: 100 });
        if (!batch?.length) break;
        rows.push(...batch);
      }
      const badgeDefs = await Promise.all(rows.map(async badge => ({
        ...badge,
        img: badge.img ? await signCosUrl(badge.img) : '',
        count: (await app.cloud.db.collection('badge').count({ badgeDef: badge._id })).result || 0,
      })));
      const levels = [...new Set([...Object.keys(levelOrderMap), ...badgeDefs.map(badge => badge.level)])];
      this.setData({
        badgeDefs,
        catGroups: levels.map(level => ({ level, items: badgeDefs.filter(badge => badge.level === level) })).filter(group => group.items.length),
      });
      await this.loadWeights();
    } catch (error) {
      this.setData({ catError: '猫猫徽章读取失败，请重试' });
    } finally {
      this.setData({ catLoading: false });
    }
  },

  // 读取当前生效的抽取概率；未保存的修改不覆盖
  async loadWeights() {
    if (this.data.weightsDirty) return;
    let res = null;
    try {
      res = await api.getBadgeProbs();
    } catch (error) {
      console.warn('读取抽取概率失败', error);
    }
    if (!res?.ok || !res.weights) return;
    const weightLevels = Object.keys(res.weights);
    this.jsData.weightLevels = weightLevels;
    // 只保留云函数认识且确实有徽章的等级，避免未知等级打乱自动补齐
    this.jsData.presentLevels = (res.levels || []).filter(level => weightLevels.includes(level));
    this.jsData.savedRates = roundRates(res.probs || [], weightLevels);
    this.jsData.rateInputs = Object.fromEntries(weightLevels.map(level => [level, String(this.jsData.savedRates[level])]));
    this.refreshWeightRows();
  },

  onWeightInput(e) {
    this.jsData.rateInputs[e.currentTarget.dataset.level] = e.detail.value;
    this.refreshWeightRows();
  },

  // 管理员直接填各等级概率（%）。还没有徽章的等级锁定为 0；最低一个有徽章的等级不用填，自动补齐到 100
  refreshWeightRows() {
    const { presentLevels, weightLevels, rateInputs, savedRates } = this.jsData;
    const autoLevel = [...presentLevels].pop();
    if (!autoLevel) {
      this.jsData.rateValues = {};
      this.setData({ weightRows: [], weightHint: '', weightError: '', weightsDirty: false });
      return;
    }
    const editable = presentLevels.filter(level => level !== autoLevel);
    const values = Object.fromEntries(weightLevels.map(level => [level, 0]));
    editable.forEach(level => { values[level] = rateInputs[level] === '' ? NaN : Number(rateInputs[level]); });
    const filled = roundRate(editable.reduce((acc, level) => acc + (values[level] || 0), 0));
    values[autoLevel] = roundRate(100 - filled);
    const invalid = editable.find(level => !Number.isFinite(values[level]) || values[level] < 0);
    let weightError = '';
    if (invalid) weightError = `请填写 ${invalid} 级的概率`;
    else if (filled > 100) weightError = `${editable.join('、')} 级合计 ${filled}%，超过了 100%`;
    this.jsData.rateValues = values;
    this.setData({
      weightRows: weightLevels.map(level => ({
        level,
        hasBadge: presentLevels.includes(level),
        auto: level === autoLevel,
        value: editable.includes(level) ? rateInputs[level] : String(Math.max(0, values[level])),
        width: weightError ? 0 : Math.max(0, values[level]),
      })),
      weightHint: '合计 100%',
      weightError,
      weightsDirty: weightLevels.some(level => values[level] !== savedRates[level]),
    });
  },

  async saveWeights() {
    if (this.data.savingWeights || !this.data.weightsDirty || this.data.weightError) return;
    this.setData({ savingWeights: true });
    try {
      const weights = { ...this.jsData.rateValues };
      const res = await api.setBadgeWeights(weights);
      if (!res?.ok) throw new Error(res?.msg || '保存失败');
      this.jsData.savedRates = weights;
      wx.showToast({ title: '已保存', icon: 'success' });
    } catch (error) {
      wx.showToast({ title: error.message || '保存失败', icon: 'none' });
    } finally {
      this.setData({ savingWeights: false });
      this.refreshWeightRows();
    }
  },

  // 修改猫猫徽章定义
  onEdit(e) {
    if (!this.data.canEdit) return;
    const id = e.currentTarget.dataset.id || '';
    wx.navigateTo({
      url: `/pages/manage/badgeDef/addBadgeDef/addBadgeDef${id ? `?id=${encodeURIComponent(id)}` : ''}`,
    });
  },

  // 徽章兑换码
  onBadgeCode() {
    wx.navigateTo({
      url: '/pages/manage/badgeCode/badgeCode',
    });
  },
})
