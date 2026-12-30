import { getCurrentPath, shareTo } from "../../../utils/utils";
import { getPageUserInfo, checkCanFeedback } from "../../../utils/user";
import { requestNotice } from "../../../utils/msg";
import { text as text_cfg } from "../../../config";
import api from "../../../utils/cloudApi";
const app = getApp();
Page({
  /**
   * 页面的初始数据
   */
  data: {
    showEdit: false,
    isAuth: false,
    user: {},
    feedbackLength: 0,
    maxlength: 300,
    cat: undefined,
    text_cfg: text_cfg
  },

  /**
   * 生命周期函数--监听页面加载
   */
  onLoad: async function (options) {
    if (options.cat_id != undefined) {
      const { result: catRes } = await app.cloud.db.collection('cat').findOne({ _id: options.cat_id }, { projection: { name: 1, _id: 1 } })
      this.setData({
        cat: catRes
      });
    }

    // 检查是否可以上传
    this.setData({
      canFeedback: await checkCanFeedback()
    });
  },

  async onShow() {
    await getPageUserInfo(this);
  },

  /**
   * 用户点击右上角分享
   */
  onShareAppMessage: function () {
    const pagesStack = getCurrentPages();
    const path = getCurrentPath(pagesStack);
    const catName = (this.data.cat && this.data.cat.name) || '猫咪';
    const share_text = `来给${catName}反馈信息 - ${text_cfg.app_name}`;
    return shareTo(share_text, path);
  },

  onShareTimeline: function () {
    const cat = this.data.cat || {};
    const catName = cat.name || '猫咪';
    return {
      title: `来给${catName}反馈信息 - ${text_cfg.app_name}`,
      query: cat._id ? `cat_id=${encodeURIComponent(cat._id)}` : '',
    };
  },

  getUInfo: function () {
    this.setData({
      showEdit: true
    });
  },
  async onUserInfoUpdated() {
    await getPageUserInfo(this);
  },

  closeEdit: function () {
    this.setData({
      showEdit: false
    });
  },

  bindInput(e) {
    var inputData = e.detail.value;
    var name = e.currentTarget.dataset.name;
    if (name == 'feedbackInfo') {
      this.setData({
        feedbackLength: inputData.length
      })
      return;
    }

    if (name == 'contactInfo') {
      this.setData({
        contactLength: inputData.length
      })
      return;
    }
  },

  async safeCheck(submitData) {
  },

  async bindSubmit(e) {
    if (this.jsData && this.jsData.submitting) return;
    var submitData = e.detail.value;
    if (!submitData.feedbackInfo) {
      wx.showToast({
        title: '请填写信息后再提交哦',
        icon: 'none'
      })
      return;
    }
    // 安全检查
    console.log(submitData);
    const checkRes = await api.contentSafeCheck(submitData.feedbackInfo + submitData.contactInfo, "");
    console.log(checkRes);
    if (checkRes) {
      // 检测出问题
      wx.showModal(checkRes);
      return false;
    }

    this.jsData = this.jsData || {};
    this.jsData.submitting = true;
    wx.showLoading({ title: '正在提交...', mask: true })
    try {
    var data = {
      openid: this.data.user.openid,
      openDate: api.getDate(),
      feedbackInfo: submitData.feedbackInfo,
      contactInfo: submitData.contactInfo,
      dealed: false,
    };
    if (this.data.cat != undefined) {
      data.cat_id = this.data.cat._id;
      data.cat_name = this.data.cat.name;
    }
    const res = await api.curdOp({
      operation: "add",
      collection: "feedback",
      data: data
    });

    console.log("curdOp(add-feedback) result:", res);
    if (!res || res.ok === false) throw new Error((res && res.errMsg) || '反馈提交失败');
    this.setData({ feedbackId: res.insertedId });
    try { await this.askNotice(); } catch (e) { console.warn('订阅消息更新失败', e); }
    // 提醒管理员有新反馈：收件人在服务端算，客户端发不了别人的订阅消息
    try { await api.notifyManagers('feedback'); } catch (e) { console.warn('通知发送失败', e); }
    wx.showToast({ title: '收到你的反馈啦', icon: 'success', duration: 1000 });
    } catch (e) {
      wx.showToast({ title: e.message || '反馈提交失败', icon: 'none' });
    } finally {
      this.jsData.submitting = false;
      wx.hideLoading();
    }
  },

  async askNotice() {
    let repliable = await requestNotice('feedback'); // 请求订阅消息推送

    const res = await api.curdOp({
      operation: "update",
      collection: "feedback",
      item_id: this.data.feedbackId,
      data: { repliable: repliable },
    });

    console.log("curdOp(feedback-update) result:", res);
    if (res.ok) {
      wx.navigateBack();
    } else {
      console.log('repliable record fail:\n', res);
    }

  },

  async changeAgreement(e) {
    console.log(e);
    const checked = e.detail.value.length > 0;
    this.setData({
      agreementChecked: checked,
    })
  }
})

