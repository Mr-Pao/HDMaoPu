import api from "../../utils/cloudApi";
import { signCosUrl } from "../../utils/common";

const app = getApp();

// 猫猫表情包（个性化功能）：详情页模块组件
// - 存储：sticker 集合 + COS /sticker/{catId}/ 前缀（与猫照片、医疗照片隔离）
// - 先审后发：上传入口在「添加照片」页，审核页 pages/manage/stickerManage
// - 没有内容时整块不显示（visible=false），详情页不留空卡片
const STICKER_PREVIEW = 3;

Component({
  properties: {
    catId: {
      type: String,
      value: ''
    },
    isManager: {
      type: Boolean,
      value: false
    }
  },

  data: {
    visible: false, // 整卡是否显示：有已通过内容，或管理员/上传者有待审内容
    stickers: [], // 已通过的表情包（签名后 url）
    displayStickers: [], // 实际渲染的列表（JS 里算好；WXML 不能调 .slice()）
    totalCount: 0, // 已通过总数（count 查得，首屏只加载前 3 张也能显示真实数量）
    allLoaded: false, // 首屏 3 张已是全量时，无需展开按钮
    pending: [], // 待审的表情包（仅管理员与上传者本人可见）
    showAll: false, // 超过 9 张时先折叠，点「查看全部」展开
  },

  lifetimes: {
    attached() {
      // 唯一首次初始化入口；catId 后续变化由 observer 触发
      this._attached = true;
      this.loadStickers();
    },
    detached() {
      // 组件卸载：作废在途请求（序号自增），回包不再 setData
      this._attached = false;
      this._seq = (this._seq || 0) + 1;
    }
  },

  observers: {
    catId(v) {
      // attached 前的属性初始化也会触发 observer；首次初始化统一交给 attached，避免重复加载
      if (v && this._attached) this.loadStickers();
    }
  },

  methods: {
    async loadStickers(seq) {
      const catId = this.properties.catId;
      if (!catId) return;
      // 独立调用（如展开后刷新）时领一个新序号，并发中的旧请求自动作废
      if (seq === undefined) seq = this._seq = (this._seq || 0) + 1;
      try {
        const db = app.cloud.db.collection('sticker');
        const isManager = this.properties.isManager;

        // 自己的 openid，用于「待审仅本人与管理员可见」
        let myOpenid = '';
        try {
          myOpenid = await api.getCurrentUserOpenid();
        } catch (e) { }

        // 首屏性能：只拉前 3 张已通过的（逐张签名是主要开销，全量拉会拖慢详情页），
        // 总数用 count 单独取；待审数量少单独拉。三个请求 + 签名全部并发。
        const [first, totalRes, pendingRes] = await Promise.all([
          db.find({ cat_id: catId, verified: true }, { sort: { create_date: -1 }, limit: STICKER_PREVIEW }),
          db.count({ cat_id: catId, verified: true }),
          db.find({ cat_id: catId, verified: { $ne: true } }, { sort: { create_date: -1 }, limit: 50 }),
        ]);
        // 查询期间已有新一轮加载/卸载：丢弃本轮，避免旧数据覆盖新数据
        if (seq !== this._seq || !this._attached) return;
        const approved = await Promise.all(
          ((first && first.result) || []).map(item => this.decorateSticker(item)));

        const pending = [];
        for (const item of (pendingRes && pendingRes.result) || []) {
          if (!isManager && (!myOpenid || item._openid !== myOpenid)) continue;
          await this.decorateSticker(item);
          item.isMine = !isManager && myOpenid && item._openid === myOpenid;
          pending.push(item);
        }
        // 签名期间可能已有更新的一轮（如 catId 变化）：过期回包丢弃
        if (seq !== this._seq || !this._attached) return;

        // 没有任何可展示的内容（已通过或待审）就整块隐藏，不给普通用户/管理员留空卡片
        const visible = approved.length > 0 || pending.length > 0;
        const total = (totalRes && totalRes.result) || approved.length;
        this.setData({
          visible,
          stickers: approved,
          displayStickers: approved,
          totalCount: total,
          // 首屏 3 张就是全量时，无需展开按钮
          allLoaded: approved.length >= total,
          pending,
          showAll: false,
        });
      } catch (e) {
        console.error('[stickerBoard] 加载表情包失败:', e);
        // 过期/已卸载的回包不再回写
        if (seq !== this._seq || !this._attached) return;
        // 读取失败时也不显示空卡片；下次进入页面重新加载
        this.setData({ visible: false });
      }
    },

    // 签名展示地址（库里存裸地址，私有桶展示前必须签名）
    async decorateSticker(item) {
      item.signedUrl = await signCosUrl(item.url);
      return item;
    },

    // 展开/收起：展开才拉全量已通过（签名有缓存，前 3 张秒回；其余现场签）
    async toggleStickers() {
      if (this.data.showAll) {
        this.setData({ showAll: false, displayStickers: this.data.stickers.slice(0, STICKER_PREVIEW) });
        return;
      }
      if (this.data.allLoaded) {
        this.setData({ showAll: true, displayStickers: this.data.stickers });
        return;
      }
      const seq = this._seq = (this._seq || 0) + 1;
      try {
        const { result } = await app.cloud.db.collection('sticker').find(
          { cat_id: this.properties.catId, verified: true },
          { sort: { create_date: -1 } }
        );
        const approved = await Promise.all(
          (result || []).map(item => this.decorateSticker(item)));
        // 过期回包（已有新一轮加载 / 组件已卸载）不回写
        if (seq !== this._seq || !this._attached) return;
        this.setData({ stickers: approved, displayStickers: approved, showAll: true });
      } catch (e) {
        console.error('[stickerBoard] 展开全部失败:', e);
      }
    },

    // 点击：官方「发送给朋友 / 保存图片」面板；不支持时退化到全屏预览（长按可保存）
    async tapSticker(e) {
      const url = e.currentTarget.dataset.url;
      if (!url) return;
      if (wx.showShareImageMenu) {
        try {
          // 面板需要本地文件：先下载临时文件
          const dl = await wx.downloadFile({ url });
          if (dl.statusCode !== 200) throw new Error('download fail');
          await wx.showShareImageMenu({ path: dl.tempFilePath });
          return;
        } catch (err) {
          console.warn('[stickerBoard] 分享面板不可用，退回预览:', err);
        }
      }
      const urls = this.data.stickers.map(s => s.signedUrl);
      wx.previewImage({ urls, current: url });
    },

    // 管理员长按：快捷删除（兜底，不用跑去审核页）
    async longPressSticker(e) {
      if (!this.properties.isManager) return;
      const id = e.currentTarget.dataset.id;
      if (!id) return;
      const { confirm } = await wx.showModal({
        title: '删除表情包',
        content: '删除后将不再展示，确定删除吗？',
        confirmText: '删除',
        confirmColor: '#d84a43',
      });
      if (!confirm) return;
      wx.showLoading({ title: '删除中...' });
      try {
        await api.curdOp({ operation: 'remove', collection: 'sticker', item_id: id });
        wx.showToast({ title: '已删除', icon: 'success' });
        await this.loadStickers();
      } catch (err) {
        wx.showToast({ title: '删除失败', icon: 'none' });
      } finally {
        wx.hideLoading();
      }
    },
  }
});
