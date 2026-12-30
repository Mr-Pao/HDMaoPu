// 猫咪档案表单（01 基本信息 + 02 特征与性格）
// 管理端「修改猫咪信息」和用户端「添加新猫」共用同一个组件，字段、选项、
// 状态标签、标签词池与自定义标签都只维护这一份，避免两边各改各的。
//
// 数据形状对齐 cat 文档：{ name, nickname, campus, area, birthday, colour, gender,
// characteristics, tutorial, personality, features, haunts, adopt, missing, to_star }。
// 任何改动都会 triggerEvent('change', { profile })，由父页面写回自己的数据。
import { loadFilter } from "../../utils/page";
import api from "../../utils/cloudApi";
import { COLOUR_OPTIONS } from "../../utils/colourOptions";
import { CAT_PERSONALITY, CAT_FEATURES, PERSONALITY_UNSURE } from "../../utils/catTags";
import { randomCatName } from "../../utils/catName";

const GENDER_LIST = ["未知", "公", "母"];
// 自定义标签最长字数（后端 _applyClean.js 同样限制 12 字以内）
const MAX_TAG_LEN = 8;
// 单个维度最多多少个标签（含自定义）
const MAX_TAGS = 24;

const COLOUR_ALIAS = { 白色: "白", 黑色: "黑", 橘色: "橘", 黄色: "橘" };

function matchColourVal(colour) {
  const raw = typeof colour === "string" ? colour : "";
  if (!raw) return "";
  if (COLOUR_OPTIONS.some(o => o.val === raw)) return raw;
  const alias = COLOUR_ALIAS[raw];
  return alias && COLOUR_OPTIONS.some(o => o.val === alias) ? alias : "";
}

// 词池 + 已选中的自定义值（不在词池里的标 custom: true，界面上带个 × 可删）
function buildTagItems(pool, selected) {
  const on = Array.isArray(selected) ? selected : [];
  const items = (pool || []).map(name => ({ name, on: on.includes(name), custom: false }));
  on.forEach(name => {
    if (typeof name !== "string" || !name) return;
    if (!items.some(t => t.name === name)) {
      items.push({ name, on: true, custom: true });
    }
  });
  return items;
}

const EMPTY_PROFILE = {
  name: "", nickname: "", campus: "", area: "", birthday: "", colour: "",
  gender: "未知", characteristics: "", tutorial: "", personality: [], features: [],
  haunts: [], adopt: 0, missing: false, to_star: false
};

// 只取表单关心的字段做归一化（父页面传进来的 cat 可能还带 _id、popularity 等其它字段）
function pickProfile(val) {
  const out = {};
  Object.keys(EMPTY_PROFILE).forEach(k => {
    out[k] = val && val[k] !== undefined && val[k] !== null ? val[k] : EMPTY_PROFILE[k];
  });
  out.personality = Array.isArray(out.personality) ? out.personality : [];
  out.features = Array.isArray(out.features) ? out.features : [];
  out.haunts = Array.isArray(out.haunts) ? out.haunts : [];
  return out;
}

Component({
  properties: {
    profile: {
      type: Object,
      value: null,
      observer: function (val) {
        const norm = pickProfile(val);
        const key = JSON.stringify(norm);
        if (key === this._lastKey) return;
        this._lastKey = key;
        this.applyProfile(norm);
      }
    },
    // 编辑已有猫时传原名：与原名相同不算重名；新建/添加新猫传空串
    origName: {
      type: String,
      value: "",
      observer: function (val) {
        this._origName = val || "";
      }
    },
    // 分区编号起始值：默认 01/02；「添加新猫」页照片在最前，传 2 变成 02/03
    indexBase: {
      type: Number,
      value: 1,
      observer: function (val) {
        this.setIndexBase(val);
      }
    }
  },

  data: {
    indexA: "01",
    indexB: "02",
    colourOptions: COLOUR_OPTIONS,
    colourVal: "",
    colourUnknown: "",
    genderList: GENDER_LIST,
    genderIndex: 0,
    location: "",
    nameDupMsg: "",
    nameRolling: false,
    featureTags: buildTagItems(CAT_FEATURES, []),
    personalityTags: buildTagItems(CAT_PERSONALITY, []),

    // 内部字段（与 profile 同步）
    name: "",
    nickname: "",
    birthday: "",
    campus: "",
    area: "",
    characteristics: "",
    tutorial: "",
    adopt: 0,
    missing: false,
    to_star: false,

    // 校区 / 区域 picker
    campusList: [],
    areas: [],
    areaCategory: {},
    campusAreaUseMulti: false,
    campusIndex: 0,
    areaIndex: 0
  },

  lifetimes: {
    attached() {
      this._origName = this.properties.origName || "";
      this.setIndexBase(this.properties.indexBase);
      if (this.properties.profile) {
        const norm = pickProfile(this.properties.profile);
        this._lastKey = JSON.stringify(norm);
        this.applyProfile(norm);
      }
      this.loadFilters();
    },
    detached() {
      if (this._nameTimer) clearTimeout(this._nameTimer);
    }
  },

  methods: {
    setIndexBase(base) {
      const b = Number(base) >= 1 ? Math.floor(Number(base)) : 1;
      const pad = n => (n < 10 ? "0" + n : "" + n);
      this.setData({ indexA: pad(b), indexB: pad(b + 1) });
    },

    applyProfile(p) {
      const colourVal = matchColourVal(p.colour);
      const colour = typeof p.colour === "string" ? p.colour : "";
      const genderIndex = Math.max(0, GENDER_LIST.indexOf(p.gender || "未知"));
      const haunts = Array.isArray(p.haunts) ? p.haunts : [];
      const patch = {
        name: p.name || "",
        nickname: p.nickname || "",
        birthday: p.birthday || "",
        campus: p.campus || "",
        area: p.area || "",
        colourVal,
        colourUnknown: colour && !colourVal ? colour : "",
        genderIndex,
        location: haunts[0] || "",
        characteristics: p.characteristics || "",
        tutorial: p.tutorial || "",
        adopt: Number(p.adopt) || 0,
        missing: !!p.missing,
        to_star: !!p.to_star,
        featureTags: buildTagItems(CAT_FEATURES, p.features),
        personalityTags: buildTagItems(CAT_PERSONALITY, p.personality),
        nameDupMsg: ""
      };
      this.setData(patch);
      this.syncCampusIndex();
    },

    buildProfile() {
      return {
        name: String(this.data.name || "").trim(),
        nickname: String(this.data.nickname || "").trim(),
        campus: this.data.campus || "",
        area: this.data.area || "",
        birthday: this.data.birthday || "",
        colour: this.data.colourVal || "",
        gender: GENDER_LIST[this.data.genderIndex] || "未知",
        characteristics: String(this.data.characteristics || "").trim(),
        tutorial: String(this.data.tutorial || "").trim(),
        personality: (this.data.personalityTags || []).filter(t => t.on).map(t => t.name),
        features: (this.data.featureTags || []).filter(t => t.on).map(t => t.name),
        haunts: String(this.data.location || "").trim() ? [String(this.data.location || "").trim()] : [],
        adopt: Number(this.data.adopt) || 0,
        missing: !!this.data.missing,
        to_star: !!this.data.to_star
      };
    },

    emitProfile() {
      const profile = this.buildProfile();
      // 记下最近一次发出的值：父页面回写 profile 时不再重置界面态（避免输入框光标跳动）
      this._lastKey = JSON.stringify(pickProfile(profile));
      this.triggerEvent("change", { profile });
    },

    async loadFilters() {
      try {
        const res = await loadFilter();
        if (!res) return;
        const campusList = res.campuses || [];
        const areaCategory = {};
        for (const campus of campusList) areaCategory[campus] = [];
        for (const area of (res.area || [])) {
          if (!areaCategory[area.campus]) areaCategory[area.campus] = [];
          areaCategory[area.campus].push(area.name);
        }
        this.setData({
          campusList,
          areaCategory,
          campusAreaUseMulti: (res.area || []).length > 0
        });
        this.syncCampusIndex();
      } catch (err) {
        console.warn("[catProfileForm] 读筛选项失败", err);
      }
    },

    syncCampusIndex() {
      const list = this.data.campusList || [];
      if (!list.length) return;
      const ci = Math.max(0, list.indexOf(this.data.campus));
      const areas = (this.data.areaCategory && this.data.areaCategory[list[ci]]) || [];
      const ai = Math.max(0, areas.indexOf(this.data.area));
      this.setData({ campusIndex: ci, areaIndex: ai, areas });
    },

    // ── 基本信息 ──
    inputName(e) {
      const name = e.detail.value;
      this.setData({ name });
      this.checkNameLater(name);
      this.emitProfile();
    },

    inputNickname(e) {
      this.setData({ nickname: e.detail.value });
      this.emitProfile();
    },

    inputDesc(e) {
      this.setData({ characteristics: e.detail.value });
      this.emitProfile();
    },

    inputTutorial(e) {
      this.setData({ tutorial: e.detail.value });
      this.emitProfile();
    },

    inputLocation(e) {
      this.setData({ location: e.detail.value });
      this.emitProfile();
    },

    pickColour(e) {
      const val = e.currentTarget.dataset.val;
      const next = val === undefined ? "" : val;
      if (next === this.data.colourVal) return;
      this.setData({ colourVal: next, colourUnknown: "" });
      this.emitProfile();
    },

    pickGender(e) {
      this.setData({ genderIndex: Number(e.detail.value) || 0 });
      this.emitProfile();
    },

    pickBirthday(e) {
      this.setData({ birthday: e.detail.value || "" });
      this.emitProfile();
    },

    clearBirthday() {
      this.setData({ birthday: "" });
      this.emitProfile();
    },

    pickCampus(e) {
      const index = Number(e.detail.value) || 0;
      const campus = (this.data.campusList || [])[index] || "";
      this.setData({ campusIndex: index, campus, area: "", areaIndex: 0,
        areas: (this.data.areaCategory && this.data.areaCategory[campus]) || [] });
      this.emitProfile();
    },

    pickAreaColumnChange(e) {
      const column = Number(e.detail.column);
      const index = Number(e.detail.value) || 0;
      const campus = (this.data.campusList || [])[index] || "";
      if (column === 0) {
        this.setData({
          campus,
          campusIndex: index,
          area: "",
          areaIndex: 0,
          areas: (this.data.areaCategory && this.data.areaCategory[campus]) || []
        });
      } else {
        const areas = this.data.areas || [];
        this.setData({ areaIndex: index, area: areas[index] || "" });
      }
    },

    pickAreaChange(e) {
      const [ci, ai] = e.detail.value || [];
      const campus = (this.data.campusList || [])[Number(ci)] || "";
      const areas = (this.data.areaCategory && this.data.areaCategory[campus]) || [];
      this.setData({
        campusIndex: Number(ci) || 0,
        areaIndex: Number(ai) || 0,
        campus,
        area: areas[Number(ai)] || "",
        areas
      });
      this.emitProfile();
    },

    // ── 状态 ──
    pickAdopt(e) {
      const idx = Number(e.currentTarget.dataset.index);
      const next = Number(this.data.adopt) === idx ? 0 : idx;
      this.setData({ adopt: next });
      this.emitProfile();
    },

    toggleMissing() {
      this.setData({ missing: !this.data.missing });
      this.emitProfile();
    },

    toggleToStar() {
      this.setData({ to_star: !this.data.to_star });
      this.emitProfile();
    },

    // ── 特征 / 性格标签 ──
    toggleFeature(e) {
      const idx = Number(e.currentTarget.dataset.index);
      const tags = (this.data.featureTags || []).map(t => ({ ...t }));
      if (!tags[idx]) return;
      tags[idx].on = !tags[idx].on;
      this.setData({ featureTags: tags });
      this.emitProfile();
    },

    togglePersonality(e) {
      const idx = Number(e.currentTarget.dataset.index);
      const tags = (this.data.personalityTags || []).map(t => ({ ...t }));
      const target = tags[idx];
      if (!target) return;
      this.applyPersonalityRule(tags, target, !target.on);
      this.setData({ personalityTags: tags });
      this.emitProfile();
    },

    // 「不确定」与其它性格互斥
    applyPersonalityRule(tags, target, turnOn) {
      if (target.name === PERSONALITY_UNSURE) {
        tags.forEach(t => { t.on = t.name === PERSONALITY_UNSURE ? turnOn : false; });
        return;
      }
      target.on = turnOn;
      if (turnOn) {
        const unsure = tags.find(t => t.name === PERSONALITY_UNSURE);
        if (unsure) unsure.on = false;
      }
    },

    addCustomFeature() {
      this.promptCustomTag("feature");
    },

    addCustomPersonality() {
      this.promptCustomTag("personality");
    },

    promptCustomTag(kind) {
      wx.showModal({
        title: kind === "feature" ? "添加自定义识别特征" : "添加自定义性格特点",
        editable: true,
        placeholderText: `输入标签，最多 ${MAX_TAG_LEN} 个字`,
        success: (res) => {
          if (!res.confirm) return;
          this.applyCustomTag(kind, res.content);
        }
      });
    },

    applyCustomTag(kind, raw) {
      const name = String(raw || "").trim().slice(0, MAX_TAG_LEN);
      if (!name) {
        wx.showToast({ title: "标签不能为空", icon: "none" });
        return;
      }
      const key = kind === "feature" ? "featureTags" : "personalityTags";
      const tags = (this.data[key] || []).map(t => ({ ...t }));
      let target = tags.find(t => t.name === name);
      if (!target) {
        if (tags.length >= MAX_TAGS) {
          wx.showToast({ title: `最多 ${MAX_TAGS} 个标签`, icon: "none" });
          return;
        }
        target = { name, on: true, custom: true };
        tags.push(target);
      } else {
        if (kind === "personality") {
          this.applyPersonalityRule(tags, target, true);
        } else {
          target.on = true;
        }
      }
      this.setData({ [key]: tags });
      this.emitProfile();
    },

    removeCustomFeature(e) {
      this.removeCustomTag("feature", e);
    },

    removeCustomPersonality(e) {
      this.removeCustomTag("personality", e);
    },

    removeCustomTag(kind, e) {
      const idx = Number(e.currentTarget.dataset.index);
      const key = kind === "feature" ? "featureTags" : "personalityTags";
      const tags = (this.data[key] || []).filter((t, i) => !(i === idx && t.custom));
      if (tags.length === (this.data[key] || []).length) return;
      this.setData({ [key]: tags });
      this.emitProfile();
    },

    // ── 名字查重（编辑时与原名相同不算重名） ──
    checkNameLater(name) {
      if (this._nameTimer) clearTimeout(this._nameTimer);
      const key = String(name || "").trim();
      if (!key || key === (this._origName || "")) {
        this.setData({ nameDupMsg: "" });
        return;
      }
      this._nameTimer = setTimeout(() => { this.checkNameNow(); }, 400);
    },

    // 返回重名提示（不重名返回空串）；父页面提交前也调用它做最后确认
    async checkNameNow() {
      const key = String(this.data.name || "").trim();
      if (!key || key === (this._origName || "")) {
        this.setData({ nameDupMsg: "" });
        return "";
      }
      this._nameChecking = key;
      try {
        const res = await api.checkCatName(key);
        if (this._nameChecking !== key) return "";
        const msg = (res && res.ok && res.dup && res.msg) || "";
        this.setData({ nameDupMsg: msg });
        return msg;
      } catch (err) {
        if (this._nameChecking === key) this.setData({ nameDupMsg: "" });
        return "";
      }
    },

    // 保存成功后把原名更新为当前名字，后续改回编辑不算重名
    markSaved() {
      this._origName = String(this.data.name || "").trim();
      this.setData({ nameDupMsg: "" });
    },

    // 骰子摇名：按花色挑词库，本地避开摇过的，再问服务端是否重名
    async rollName() {
      if (this._rolling) return;
      this._rolling = true;
      this.setData({ nameRolling: true });
      try {
        const colour = this.data.colourVal || "";
        this._rolledNames = this._rolledNames || [];
        const tried = this._rolledNames.concat(this.data.name || "");
        for (let i = 0; i < 5; i++) {
          const candidate = randomCatName({ colour, exclude: tried });
          if (!candidate) break;
          tried.push(candidate);
          let dup = false;
          try {
            const res = await api.checkCatName(candidate);
            dup = !!(res && res.ok && res.dup);
          } catch (err) {
            dup = false;
          }
          if (dup) continue;
          if (this._nameTimer) clearTimeout(this._nameTimer);
          this._nameChecking = candidate;
          this._rolledNames.push(candidate);
          if (this._rolledNames.length > 40) this._rolledNames = this._rolledNames.slice(-40);
          this.setData({ name: candidate, nameDupMsg: "" });
          this.emitProfile();
          return;
        }
        wx.showToast({ title: "没摇到不重名的，再来一次", icon: "none" });
      } finally {
        this._rolling = false;
        if (this.data.nameRolling) this.setData({ nameRolling: false });
      }
    }
  }
});
