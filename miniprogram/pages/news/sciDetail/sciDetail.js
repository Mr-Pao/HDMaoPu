import { text as text_cfg } from "../../../config";
import api from "../../../utils/cloudApi";
const cates = ['猫咪救助', '撸猫指南', '猫咪领养', '猫咪喂养', '猫咪健康'];
const share_text = text_cfg.app_name + ' - ' + text_cfg.science.share_tip;

Page({

  /**
   * 页面的初始数据
   */
  data: {
    // 五个分类的问答，一次全渲染在同一页：每项 { name, items: [] }
    groups: [],
    loading: true,
  },

  onLoad: async function () {
    await this.getSci();
  },

  /**
   * 用户点击右上角分享
   */
  onShareAppMessage: function () {
    return {
      title: share_text
    }
  },

  onShareTimeline: function () {
    return { title: share_text };
  },

  // 拉全部问答，按固定分类顺序分组；后台新增的分类排到最后，不丢数据
  async getSci() {
    try {
      const res = await api.getAllSci({});
      if (!Array.isArray(res)) throw new Error('科普数据格式错误');

      const groups = cates.map(name => ({ name, items: [] }));
      const extra = new Map();
      for (const item of res) {
        if (!item) continue;
        item.active = false;
        const name = item.cate || '其他';
        let g = groups.find(x => x.name === name);
        if (!g) {
          if (!extra.has(name)) {
            g = { name, items: [] };
            extra.set(name, g);
            groups.push(g);
          } else {
            g = extra.get(name);
          }
        }
        g.items.push(item);
      }

      this.setData({ groups: groups.filter(g => g.items.length) });
    } catch (e) {
      console.error('科普加载失败', e);
      wx.showToast({ title: '科普加载失败，请重试', icon: 'none' });
    } finally {
      this.setData({ loading: false });
    }
  },

  // 展开 / 收起一条问答
  activateQna(e) {
    const { gi, ii } = e.currentTarget.dataset;
    const active = !this.data.groups[gi].items[ii].active;
    this.setData({ [`groups[${gi}].items[${ii}].active`]: active });
  }
})
