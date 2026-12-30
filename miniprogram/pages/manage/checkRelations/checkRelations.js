// 猫际关系审核：普通用户提交的关系申请（relation_apply.status=pending），先审后发
// 通过：catRelationOp review approve（双向写入双方猫的关系）
// 驳回：catRelationOp review reject（只改申请状态，不写入关系）
import { checkAuth, fillUserInfo } from "../../../utils/user";
import { getCatItem } from "../../../utils/cat";
import { removeCacheItem } from "../../../utils/cache";
import { formatDate } from "../../../utils/utils";
import api from "../../../utils/cloudApi";

Page({
  data: {
    auth: false,
    loading: false,
    list: [],
    submitting: false,
  },

  async onLoad() {
    if (await checkAuth(this, 2)) {
      await this.loadList();
    }
  },

  async onShow() {
    if (this.data.auth) await this.loadList();
  },

  async loadList() {
    if (this.data.loading) return;
    this.setData({ loading: true });
    try {
      const res = await api.catRelationOp({ op: 'pendingList' });
      if (!res || !res.result) throw new Error((res && res.msg) || '加载失败');
      const list = [];
      for (const row of (res.data || [])) {
        let sourceName = '未知猫猫';
        let targetName = '未知猫猫';
        try {
          const cat = await getCatItem(row.source_id);
          if (cat && cat.name) sourceName = cat.name;
        } catch (e) { /* 读不到就用占位 */ }
        try {
          const cat = await getCatItem(row.target_id);
          if (cat && cat.name) targetName = cat.name;
        } catch (e) { /* 读不到就用占位 */ }
        list.push({
          ...row,
          source_name: sourceName,
          target_name: targetName,
          createdText: row.created_at ? formatDate(new Date(row.created_at), 'yyyy-MM-dd hh:mm') : '',
        });
      }
      await fillUserInfo(list, 'created_by', 'submitterInfo');
      this.setData({ list });
    } catch (e) {
      console.error('[checkRelations] 加载失败:', e);
      wx.showToast({ title: e.message || '加载失败', icon: 'none' });
    } finally {
      this.setData({ loading: false });
    }
  },

  async review(e) {
    if (this.data.submitting) return;
    const { id, action } = e.currentTarget.dataset;
    if (!id || !action) return;
    const item = this.data.list.find(row => row._id === id);
    const ok = await new Promise(resolve => {
      const opts = {
        title: action === 'approve' ? '通过关系申请' : '驳回关系申请',
        content: action === 'approve'
          ? `通过后将写入关系：${item ? item.source_name : ''} 是 ${item ? item.target_name : ''} 的「${item ? item.relation_name : ''}」（双向生效）。`
          : '驳回后不会写入猫猫关系，申请记录保留。确定驳回？',
        confirmText: action === 'approve' ? '通过' : '驳回',
        success: res => resolve(res.confirm),
        fail: () => resolve(false),
      };
      if (action !== 'approve') opts.confirmColor = '#d84a43';
      wx.showModal(opts);
    });
    if (!ok) return;
    this.setData({ submitting: true });
    wx.showLoading({ title: '处理中...', mask: true });
    try {
      const res = await api.catRelationOp({ op: 'review', apply_id: id, action });
      if (!res || !res.result) throw new Error((res && res.msg) || '操作失败');
      if (action === 'approve' && item) {
        // 清缓存：双方猫详情/图谱下次重新拉取最新 relations
        removeCacheItem(`cat-item-${item.source_id}`);
        removeCacheItem(`cat-item-${item.target_id}`);
      }
      this.setData({ list: this.data.list.filter(row => row._id !== id) });
      wx.showToast({ title: action === 'approve' ? '已通过' : '已驳回', icon: 'success' });
    } catch (err) {
      console.error('[checkRelations] 审核失败:', err);
      wx.showToast({ title: err.message || '操作失败', icon: 'none' });
    } finally {
      wx.hideLoading();
      this.setData({ submitting: false });
    }
  },
});
