import { checkAuth } from "../../../../utils/user";
import { levelOrderMap } from "../../../../utils/badge";
import api from "../../../../utils/cloudApi";

Page({

  /**
   * 页面的初始数据
   */
  data: {
    input: {},
    submitting: false,
    allBadgeLevels: Object.keys(levelOrderMap),
  },

  /**
   * 生命周期函数--监听页面加载
   */
  async onLoad(event) {
    console.log(event);
    await checkAuth(this, 3);
  },

  _filterString(str) {
    const allowedChars = this.data.allBadgeLevels;
    const filteredChars = [];
  
    for (let i = 0; i < str.length; i++) {
      const char = str[i];
      if (allowedChars.includes(char)) {
        if (!filteredChars.includes(char)) {
          filteredChars.push(char);
        }
      }
    }
  
    return filteredChars.join("");
  },

  onChangeText(e) {
    const {field, dtype} = e.currentTarget.dataset;
    let value = e.detail.value;

    // 对徽章等级字段进行过滤
    if (field === 'badgeLevel') {
      value = this._filterString(value);
    }

    // 数字限制
    if (['badgeCount', 'genCount', 'validDays'].includes(field)) {
      value = value.replace(/[^\d\-+]/g, '');
    }

    if (dtype === "number") {
      value = value.length ? parseInt(value): "";
    }

    this.setData({
      [`input.${field}`]: value 
    });
    return value;
  },

  async clickSubmit() {
    if (this.data.submitting) return;
    this.setData({ submitting: true });
    try {
      const res = await api.genBadgeCode(this.data.input);
      if (res && res.ok) {
        wx.showModal({ title: '生成成功', content: '请返回兑换码管理，获取具体兑换码', showCancel: false });
      } else {
        wx.showModal({ title: '生成失败', content: (res && (res.errMsg || res.message)) || '请稍后重试', showCancel: false });
      }
    } catch (err) {
      wx.showModal({ title: '生成失败', content: err.errMsg || err.message || '请稍后重试', showCancel: false });
    } finally {
      this.setData({ submitting: false });
    }
  }
})
