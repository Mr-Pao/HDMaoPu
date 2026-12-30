// pages/manage/badgeDef/badgeDef.js
// 管理后台「用户徽章」：V2 成就定义目录（68 枚基线 + 数据库覆盖层，支持编辑/新增/下架）与超管工具。
import { checkAuth, isManagerAsync } from "../../../utils/user";
import { signCosUrl } from "../../../utils/common";

const app = getApp();

// 超管授予认证类型（对应 achievementV2.awardBadgeManually 的 type）
const CERT_OPTIONS = [
  { type: 'builder', label: '猫谱建设者' },
  { type: 'graduation', label: '青春留影' },
  { type: 'guardian', label: '猫谱守护者' },
];

Page({
  data: {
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

  async onLoad() {
    await checkAuth(this, 2);
    if (this.data.auth) {
      this.setData({ canEdit: true, superManager: !!(await isManagerAsync(99)) });
      await this.loadV2Catalog(true);
    }
  },

  async onShow() {
    if (!this.data.auth) return;
    await this.loadV2Catalog(true);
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
      content: `将删除 ${target.nickName} 的成就获得记录，并按当前数据重新判定全部徽章。`,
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
});
