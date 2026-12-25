// 新猫审核：用户提交的 newCatApply → 管理员核对后建成正式猫档案。
//
// 「通过」不是只改状态：调 newCatOp 时服务端会一次建出 cat 文档、把申请里的照片
// 转成正式 photo 记录、回写 cat_id。前端这边只负责把管理员确认过的字段传上去。
import { checkAuth, fillUserInfo } from "../../../utils/user";
import { loadFilter } from "../../../utils/page";
import { signCosUrl } from "../../../utils/common";
import { formatDate } from "../../../utils/utils";
// 审核结果通知：复用「审核结果通知」模板，没有新模板要配
import { sendNewCatNotice } from "../../../utils/msg";
import api from "../../../utils/cloudApi";
// 领养状态文案（申请人填的下标 → 中文），与猫猫管理、详情页同一套
import { cat_status_adopt } from "../../../config";
// 医疗记录类型的中文名，和录入端同一套
import { MEDICAL_TYPE_NAMES } from "../../../utils/medical";
// 评分维度（猫德/颜值/… → r1..r5）：公共定义，别在这里再抄一份
import { genDefaultRating } from "../../../utils/rating";

const app = getApp();
const STEP = 10;
const GENDERS = ["未知", "公", "母"];
// 五个维度的展示顺序与 key 对应关系
const RATING_DIMS = genDefaultRating();

Page({
  data: {
    auth: false,
    tipText: "",
    tipBtn: false,

    checkHistory: false,
    list: [],
    loading: false,
    loadError: "",
    pendingCount: 0,
    processing: false,

    // 建档弹层：管理员可在这里改掉用户填错的字段
    draftShow: false,
    draft: null,
    draftName: "",
    campusList: [],
    campusIndex: 0,
    areaList: ["不填"],
    areaIndex: 0,
    campusAreas: {},
    colourList: ["不确定"],
    colourIndex: 0,
    genderList: GENDERS,
    genderIndex: 0,
    draftDesc: "",
    // 建档时会一并写进去的选填项（昵称/生日/关系/评分/医疗），拼好给弹层提示用
    draftExtrasText: "",
  },

  jsData: {
    loaded: 0,
    noMore: false,
  },

  async onLoad() {
    this.jsData.loaded = 0;
    this.jsData.noMore = false;
    if (!(await checkAuth(this, 2))) return;
    await this.loadFilters();
    this.reload();
  },

  async loadFilters() {
    try {
      const res = await loadFilter();
      if (!res) return;
      const campusList = res.campuses || [];
      const campusAreas = {};
      for (const campus of campusList) campusAreas[campus] = [];
      for (const area of res.area || []) {
        if (!campusAreas[area.campus]) campusAreas[area.campus] = [];
        campusAreas[area.campus].push(area.name);
      }
      this.setData({
        campusList,
        campusAreas,
        colourList: ["不确定"].concat(res.colour || []),
      });
    } catch (err) {
      console.warn("[checkNewCats] 读筛选项失败", err);
    }
  },

  reload() {
    this.jsData.loaded = 0;
    this.jsData.noMore = false;
    this.setData({ list: [], loadError: "" }, () => {
      this.load();
      this.loadPendingCount();
    });
  },

  switchHistory(e) {
    const history = e.currentTarget.dataset.history === true || e.currentTarget.dataset.history === "true";
    if (history === this.data.checkHistory) return;
    this.setData({ checkHistory: history }, () => this.reload());
  },

  async loadPendingCount() {
    try {
      const { result } = await app.cloud.db.collection("newCatApply").count({ state: "pending" });
      this.setData({ pendingCount: result || 0 });
    } catch (err) {
      console.warn("[checkNewCats] 统计待审数失败", err);
    }
  },

  async load() {
    if (this.data.loading || this.jsData.noMore) return;
    this.setData({ loading: true });
    try {
      // 待审按提交时间正序（先来先审），已处理按提交时间倒序（最近的在上面）
      const query = this.data.checkHistory ? { state: { $ne: "pending" } } : { state: "pending" };
      const { result } = await app.cloud.db.collection("newCatApply").find(query, {
        sort: { create_date: this.data.checkHistory ? -1 : 1 },
        skip: this.jsData.loaded,
        limit: STEP,
      });
      const list = result || [];
      this.jsData.loaded += list.length;
      if (list.length < STEP) this.jsData.noMore = true;

      await fillUserInfo(list, "_openid", "userInfo");
      // 缩略图只要第一张，其余等点开预览再签，避免一次签一堆没人看的链接
      await Promise.all(list.map(async (item) => {
        const first = (item.photos || [])[0];
        item.thumb = first ? await signCosUrl(first.photo_id) : "/pages/public/images/info/default_avatar.png";
        item.dateStr = formatDate(item.create_date, "yyyy-MM-dd hh:mm");
        item.locationText = (item.haunts || [])[0] || "";
        item.stateText = item.state === "approved" ? "已建档" : item.state === "rejected" ? "已驳回" : "待审核";
        item.stateClass = item.state === "approved" ? "status-approved" : item.state === "rejected" ? "status-rejected" : "status-pending";
        // 申请人填的领养状态：下标即 cat.adopt，建档时由 newCatOp 原样带过去。
        // 只显示正向状态（已领养 / 寻找领养中）；未领养是默认值，不显示
        const adoptIdx = Number(item.adopt) || 0;
        item.adoptText = adoptIdx ? (cat_status_adopt[adoptIdx] || "") : "";
        // 性格与行为（选填多选标签）：建档时原样带进 cat.personality / cat.features，审核页只读展示
        const personality = Array.isArray(item.personality) ? item.personality : [];
        const features = Array.isArray(item.features) ? item.features : [];
        item.behaviourText = [
          personality.length ? "性格 " + personality.join("、") : "",
          features.length ? "特征 " + features.join("、") : "",
        ].filter(Boolean).join(" · ");
        // 补充信息：说明/联系方式只留在申请里给管理员看（不落公开的 cat）；
        // 两个开关决定申请人是否愿意协助后续补充、以及建档后是否公开「最初发现者」昵称
        item.applyNoteText = item.note || "";
        item.contactText = item.contact || "";
        item.helperText = item.helper === true ? "愿意协助后续补充信息" : "";
        item.showFinderText = item.show_finder === true ? "同意公开显示发现者昵称" : "";
        // 昵称、生日（选填）：建档时原样带进 cat 文档
        item.nicknameText = item.nickname || "";
        item.birthdayText = item.birthday || "";
        // 猫际关系：提交时服务端已按 cat_id 查过猫名并写成快照，这里直接用
        item.relationText = (item.relations || [])
          .filter(r => r && r.cat_id && r.type)
          .map(r => `和「${r.name || r.cat_id}」是${r.type}${r.alias ? `（${r.alias}）` : ""}`);
        // 猫友自评：五个维度要么全填要么全不填（服务端规则），缺一个就当没评
        const rating = item.rating;
        item.ratingText = rating && RATING_DIMS.every(d => Number(rating[d.key]) >= 1)
          ? RATING_DIMS.map(d => `${d.name} ${rating[d.key]}★`).join("  ")
          : "";
        // 医疗记录：申请阶段只有类型/日期/备注，照片要等建档拿到 cat_id 之后补
        item.medicalText = (item.medical || [])
          .filter(m => m && m.type && m.record_date)
          .map(m => `${MEDICAL_TYPE_NAMES[m.type] || m.type} · ${m.record_date}${m.note ? " · " + m.note : ""}`);
      }));

      this.setData({ list: this.data.list.concat(list) });
    } catch (err) {
      // 新集合在还没人提交过时可以说不存在，这不是错误，按空列表处理
      const msg = String((err && (err.errMsg || err.message)) || "");
      if (/not exist|not found|不存在/i.test(msg)) {
        this.jsData.noMore = true;
        this.setData({ list: this.data.list });
        return;
      }
      this.setData({ loadError: "加载失败，下拉或重试一下" });
      console.error("[checkNewCats] 加载失败", err);
    } finally {
      this.setData({ loading: false });
    }
  },

  onReachBottom() {
    if (!this.data.loadError) this.load();
  },

  async onPullDownRefresh() {
    this.reload();
    wx.stopPullDownRefresh();
  },

  // 预览：点开时才把这一条的所有照片签出来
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

  // ── 通过：先确认/修正字段，再建档 ──
  tapPass(e) {
    const index = Number(e.currentTarget.dataset.index);
    const item = this.data.list[index];
    if (!item) return;

    const campusIndex = Math.max(0, this.data.campusList.indexOf(item.campus));
    const areas = ["不填"].concat(this.data.campusAreas[item.campus] || []);
    const areaIndex = Math.max(0, areas.indexOf(item.area));
    const colourIndex = Math.max(0, this.data.colourList.indexOf(item.colour));
    const genderIndex = Math.max(0, GENDERS.indexOf(item.gender));

    this.setData({
      draftShow: true,
      draft: item,
      draftName: item.name || "",
      campusIndex,
      areaList: areas,
      areaIndex,
      colourIndex,
      genderIndex,
      draftDesc: item.characteristics || "",
      // 这五项弹层里不可编辑（改起来太细碎，入谱后到猫猫管理里改），
      // 但要让管理员知道它们会跟着一起写进库
      draftExtrasText: [
        item.nicknameText ? "昵称" : "",
        item.birthdayText ? "生日" : "",
        item.relationText && item.relationText.length ? "猫际关系" : "",
        item.ratingText ? "猫友评分" : "",
        item.medicalText && item.medicalText.length ? "医疗记录" : "",
      ].filter(Boolean).join("、"),
    });
  },

  closeDraft() {
    if (this.data.processing) return;
    this.setData({ draftShow: false });
  },

  inputDraftName(e) {
    this.setData({ draftName: e.detail.value });
  },

  inputDraftDesc(e) {
    this.setData({ draftDesc: e.detail.value });
  },

  pickCampus(e) {
    const index = Number(e.detail.value);
    const campus = this.data.campusList[index] || "";
    this.setData({
      campusIndex: index,
      areaList: ["不填"].concat(this.data.campusAreas[campus] || []),
      areaIndex: 0,
    });
  },

  pickArea(e) {
    this.setData({ areaIndex: Number(e.detail.value) });
  },

  pickColour(e) {
    this.setData({ colourIndex: Number(e.detail.value) });
  },

  pickGender(e) {
    this.setData({ genderIndex: Number(e.detail.value) });
  },

  async confirmApprove() {
    if (this.data.processing || !this.data.draft) return;
    const name = (this.data.draftName || "").trim();
    const campus = this.data.campusList[this.data.campusIndex] || "";
    if (!name) {
      wx.showToast({ title: "名字不能空着", icon: "none" });
      return;
    }
    if (!campus) {
      wx.showToast({ title: "先选校区", icon: "none" });
      return;
    }

    this.setData({ processing: true });
    wx.showLoading({ title: "建档中...", mask: true });
    const draft = this.data.draft;
    try {
      const res = await api.newCatOp({
        op: "approve",
        apply_id: draft._id,
        cat: {
          name,
          campus,
          area: this.data.areaIndex > 0 ? this.data.areaList[this.data.areaIndex] : "",
          colour: this.data.colourIndex > 0 ? this.data.colourList[this.data.colourIndex] : "",
          gender: GENDERS[this.data.genderIndex] || "未知",
          characteristics: (this.data.draftDesc || "").trim(),
        },
      });
      wx.hideLoading();
      if (!res || res.ok !== true) throw new Error((res && res.errMsg) || "建档失败");
      this.setData({ draftShow: false });
      // 结果已经落库了，通知发不出去也不影响建档，失败只记日志
      sendNewCatNotice({ openid: draft._openid, name, passed: true });
      // 带过去的东西回执里都有，说清楚管理员不用再手动补一遍
      const extras = [];
      if (res.medical_count) extras.push(`医疗记录 ${res.medical_count} 条`);
      if (res.rated) extras.push("申请人的评分");
      wx.showModal({
        title: "已入谱",
        content: `「${name}」已经建好档案，照片也一起转正了。${extras.length ? extras.join("、") + "也一并写进去了。" : ""}`,
        showCancel: false,
        success: () => this.reload(),
      });
    } catch (err) {
      wx.hideLoading();
      wx.showModal({
        title: "没能建档",
        content: (err && err.message) || "稍后再试一次",
        showCancel: false,
      });
    } finally {
      this.setData({ processing: false });
    }
  },

  // ── 驳回 ──
  tapReject(e) {
    const index = Number(e.currentTarget.dataset.index);
    const item = this.data.list[index];
    if (!item || this.data.processing) return;

    wx.showModal({
      title: "驳回这条申请",
      editable: true,
      placeholderText: "写个理由（选填），比如「这只已经有档案了」",
      confirmText: "驳回",
      confirmColor: "#c0392b",
      success: async (res) => {
        if (!res.confirm) return;
        const reason = (res.content || "").trim();
        this.setData({ processing: true });
        wx.showLoading({ title: "处理中...", mask: true });
        try {
          const out = await api.newCatOp({
            op: "reject",
            apply_id: item._id,
            reason,
          });
          wx.hideLoading();
          if (!out || out.ok !== true) throw new Error((out && out.errMsg) || "操作失败");
          // 驳回也要让申请人知道，理由一起带过去（没填就用默认文案）
          sendNewCatNotice({ openid: item._openid, name: item.name, passed: false, reason });
          this.reload();
        } catch (err) {
          wx.hideLoading();
          wx.showToast({ title: (err && err.message) || "操作失败", icon: "none" });
        } finally {
          this.setData({ processing: false });
        }
      },
    });
  },
});
