// 医疗记录审核：普通用户提交的医疗记录（medical.verified=false），先审后发
// 通过：medicalOp approve（置 verified:true；绝育记录通过后才同步猫的绝育状态）
// 驳回：medicalOp reject（删除待审记录并清理其照片）
import { checkAuth, fillUserInfo } from "../../../utils/user";
import { getCatItem } from "../../../utils/cat";
import { formatDate } from "../../../utils/utils";
import { signCosUrl } from "../../../utils/common";
import { formatMedicalRecord } from "../../../utils/medical";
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
      const res = await api.medicalOp({ operation: 'pendingList' });
      if (!res || !res.result) throw new Error((res && res.msg) || '加载失败');
      const list = (res.data || []).map(record => formatMedicalRecord(record));
      for (const item of list) {
        item.createdText = item.submitted_at ? formatDate(new Date(item.submitted_at), 'yyyy-MM-dd hh:mm') : '';
        try {
          const cat = await getCatItem(item.cat_id);
          item.catName = cat ? cat.name : '未知猫猫';
        } catch (e) {
          item.catName = '未知猫猫';
        }
        item.signedPhotos = await Promise.all(
          (item.photos || []).map(url => signCosUrl(url).catch(() => url))
        );
      }
      await fillUserInfo(list, 'submitted_by', 'submitterInfo');
      this.setData({ list });
    } catch (e) {
      console.error('[checkMedical] 加载失败:', e);
      wx.showToast({ title: e.message || '加载失败', icon: 'none' });
    } finally {
      this.setData({ loading: false });
    }
  },

  previewPhoto(e) {
    const { url, index } = e.currentTarget.dataset;
    const item = this.data.list[index];
    if (!item || !url) return;
    wx.previewImage({ urls: item.signedPhotos || [], current: url });
  },

  async approve(e) {
    if (this.data.submitting) return;
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    const ok = await new Promise(resolve => wx.showModal({
      title: '通过医疗记录',
      content: '通过后将展示在猫猫详情页的医疗记录里。',
      confirmText: '通过',
      success: res => resolve(res.confirm),
      fail: () => resolve(false),
    }));
    if (!ok) return;
    this.setData({ submitting: true });
    wx.showLoading({ title: '处理中...', mask: true });
    try {
      const res = await api.medicalOp({ operation: 'approve', record_id: id });
      if (!res || !res.result) throw new Error((res && res.msg) || '操作失败');
      this.setData({ list: this.data.list.filter(item => item._id !== id) });
      wx.showToast({ title: '已通过', icon: 'success' });
    } catch (err) {
      console.error('[checkMedical] 通过失败:', err);
      wx.showToast({ title: err.message || '操作失败', icon: 'none' });
    } finally {
      wx.hideLoading();
      this.setData({ submitting: false });
    }
  },

  async reject(e) {
    if (this.data.submitting) return;
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    const ok = await new Promise(resolve => wx.showModal({
      title: '驳回医疗记录',
      content: '驳回后该记录及其照片将被删除且不展示，确定吗？',
      confirmText: '驳回',
      confirmColor: '#d84a43',
      success: res => resolve(res.confirm),
      fail: () => resolve(false),
    }));
    if (!ok) return;
    this.setData({ submitting: true });
    wx.showLoading({ title: '处理中...', mask: true });
    try {
      const res = await api.medicalOp({ operation: 'reject', record_id: id });
      if (!res || !res.result) throw new Error((res && res.msg) || '操作失败');
      this.setData({ list: this.data.list.filter(item => item._id !== id) });
      wx.showToast({ title: '已驳回', icon: 'success' });
    } catch (err) {
      console.error('[checkMedical] 驳回失败:', err);
      wx.showToast({ title: err.message || '操作失败', icon: 'none' });
    } finally {
      wx.hideLoading();
      this.setData({ submitting: false });
    }
  },
});
