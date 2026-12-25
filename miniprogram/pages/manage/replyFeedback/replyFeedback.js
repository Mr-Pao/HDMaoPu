// 处理反馈
import { formatDate } from "../../../utils/utils";
import { sendReplyNotice } from "../../../utils/msg";
import { checkAuth, getUserInfo } from "../../../utils/user";
import api from "../../../utils/cloudApi";

const app = getApp();
Page({

  /**
   * 页面的初始数据
   */
  data: {
    feedback: undefined,
    maxlength: 300,
    length: 0,
  },

  /**
   * 生命周期函数--监听页面加载
   */
  onLoad: async function (options) {
    if (await checkAuth(this, 1)) {
      await this.reload(options);
    }
  },

  async reload(options) {
    wx.showLoading({
      title: '加载中...',
    });
    try {
    var { result } = await app.cloud.db.collection('feedback').findOne({
      _id: options.fb_id
    })
    if (!result) { wx.hideLoading(); return; }
    if (!result.userInfo) {
      result.userInfo = (await getUserInfo(result.openid)).userInfo;
    }

    result.openDateStr = formatDate(result.openDate, "yyyy-MM-dd hh:mm:ss");
    this.setData({
      feedback: result
    });
    wx.hideLoading();
    } catch (e) {
      wx.hideLoading();
      wx.showToast({ title: '反馈加载失败', icon: 'none' });
    }
  },

  bindInput(e) {
    var inputData = e.detail.value;
    this.setData({
      length: inputData.length
    })
  },

  async bindReply(e) {
    if (this.jsData && this.jsData.replying) return;
    var submitData = e.detail.value;
    if (!submitData.replyInfo) {
      wx.showToast({
        title: '请填写回复后再提交哦',
        icon: 'none'
      })
      return;
    }
    const res = await wx.showModal({
      title: '提示',
      content: '由于微信限制，每条反馈最多只能回复1次，确定回复吗？',
    });

    if (res.confirm) {
      console.log('确认提交回复');
      this.jsData = this.jsData || {};
      this.jsData.replying = true;
      wx.showLoading({
        title: '正在提交...',
        mask: true
      });
      try {
      const res = await sendReplyNotice(this.data.feedback._openid, this.data.feedback._id);
      const errCode = res && res.apiResponse && res.apiResponse.errCode;
      const that = this;
      if (errCode === 0) {
        // 记录一下回复的内容和时间
        const saved = await api.curdOp({
          operation: 'update', collection: 'feedback', item_id: that.data.feedback._id,
          data: { replyDate: api.getDate(), replyInfo: submitData.replyInfo },
        });
        if (!saved || saved.ok === false) throw new Error('回复内容保存失败');

        // 直接调用标记为已处理函数，避免网络延迟导致的重回复bug   
        // dataTime : 2025/09/05 20:53 
        // author: Light_House
        await this.bindCheck();

        // 发送刷新事件
        app.globalData.eventBus.$emit('feedbackUpdated', {
          id: this.data.feedback._id,
          action: 'reply',
          replyInfo: submitData.replyInfo
        });

        wx.hideLoading();
        wx.showToast({
          title: '回复成功',
          icon: 'success',
          duration: 1000,
          success: () => {
            setTimeout(wx.navigateBack, 1000)
          }
        })
      } else if (errCode === 43101) {
        wx.hideLoading();
        wx.showToast({
          title: '回复失败，这可能是因为对方没有订阅或次数耗尽',
          icon: 'none',
          duration: 1500,
          success: () => {
            setTimeout(wx.navigateBack, 1500)
          }
        });
      } else {
        wx.hideLoading();
        wx.showToast({
          title: '回复失败，errCode：' + String(errCode || 'unknown'),
          icon: 'none',
          duration: 1500,
          success: () => {
            setTimeout(wx.navigateBack, 1500)
          }
        });
      }
      } catch (e) {
        wx.showToast({ title: e.message || '回复失败', icon: 'none' });
      } finally {
        this.jsData.replying = false;
        wx.hideLoading();
      }
    }
  },

  async bindCheck() {
    const feedback = this.data.feedback;
    
    console.log('[bindCheck] - 确认反馈处理');
    
    // 更新反馈状态为已处理
    await api.curdOp({
      operation: 'update',
      collection: "feedback",
      item_id: feedback._id,
      data: {
        dealed: true,
        dealDate: api.getDate()
      }
    });

  }
})

