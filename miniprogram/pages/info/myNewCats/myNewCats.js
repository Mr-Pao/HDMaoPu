// 我的新猫申请：提交过的「添加新猫」都在这里，能看状态和驳回理由。
// 读库走 dbOp 代理：普通用户只能读到自己的（服务端会强制叠加 _openid 条件），
// 这里显式带上 openid 是为了让管理员账号也只看到自己的申请，而不是全站队列。
import { getUser } from "../../../utils/user";
import { signCosUrl } from "../../../utils/common";
import { formatDate } from "../../../utils/utils";

const app = getApp();

const STATE_TEXT = {
  pending: "待审核",
  approved: "已入谱",
  rejected: "未通过",
};
const STATE_CLASS = {
  pending: "status-pending",
  approved: "status-approved",
  rejected: "status-rejected",
};

Page({
  data: {
    list: [],
    loading: true,
    loadError: "",
  },

  onShow() {
    this.load();
  },

  async onPullDownRefresh() {
    await this.load();
    wx.stopPullDownRefresh();
  },

  async load() {
    this.setData({ loading: true, loadError: "" });
    try {
      let openid = "";
      try {
        const user = await getUser();
        openid = (user && user.openid) || "";
      } catch (err) {
        console.warn("[myNewCats] 取当前用户失败", err);
      }

      const query = openid ? { _openid: openid } : {};
      const { result } = await app.cloud.db.collection("newCatApply").find(query, {
        sort: { create_date: -1 },
        limit: 40,
      });
      const list = result || [];

      await Promise.all(list.map(async (item) => {
        const first = (item.photos || [])[0];
        item.thumb = first ? await signCosUrl(first.photo_id) : "/pages/public/images/info/default_avatar.png";
        item.stateText = STATE_TEXT[item.state] || "待审核";
        item.stateClass = STATE_CLASS[item.state] || "status-pending";
        item.dateStr = formatDate(item.create_date, "yyyy-MM-dd hh:mm");
        item.locationText = (item.haunts || [])[0] || "";
        item.metaText = [item.campus, item.area, item.colour, item.gender].filter(Boolean).join(" · ");
        item.photoCount = (item.photos || []).length;
      }));

      this.setData({ list, loading: false });
    } catch (err) {
      const msg = String((err && (err.errMsg || err.message)) || "");
      // 还没人提交过时集合可能不存在，这不是错误
      if (/not exist|not found|不存在/i.test(msg)) {
        this.setData({ list: [], loading: false });
        return;
      }
      console.error("[myNewCats] 加载失败", err);
      this.setData({ loading: false, loadError: "加载失败，下拉重试一下" });
    }
  },

  async previewPhotos(e) {
    const index = Number(e.currentTarget.dataset.index);
    const item = this.data.list[index];
    if (!item) return;
    const urls = [];
    for (const photo of item.photos || []) {
      urls.push(await signCosUrl(photo.photo_id));
    }
    if (!urls.length) return;
    wx.previewImage({ urls, current: urls[0] });
  },

  // 已经建档的，直接跳去看这只猫
  toCatDetail(e) {
    const catId = e.currentTarget.dataset.catid;
    if (!catId) return;
    wx.navigateTo({ url: "/pages/genealogy/detailCat/detailCat?cat_id=" + catId });
  },

  toAddCat() {
    wx.navigateTo({ url: "/pages/genealogy/addCat/addCat" });
  },
});
