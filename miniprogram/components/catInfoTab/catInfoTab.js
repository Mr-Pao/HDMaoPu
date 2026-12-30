// 猫咪信息编辑（管理端「猫猫管理 → 信息」）
// —— 01 基本信息（含状态与去向）→ 02 特征与性格 → 03 其他操作 → 04 照片（小图）。
import { text as text_cfg, cat_status_adopt } from "../../config";
import { fillUserInfo, isManagerAsync } from "../../utils/user";
import { loadFilter } from "../../utils/page";
import { getCatItemMulti } from "../../utils/cat";
import { signCosUrl } from "../../utils/common";
import api from "../../utils/cloudApi";
import { COLOUR_OPTIONS } from "../../utils/colourOptions";
import { CAT_PERSONALITY, CAT_FEATURES, PERSONALITY_UNSURE, toTagItems } from "../../utils/catTags";
import { randomCatName } from "../../utils/catName";

const app = getApp();

const photoStep = 5; // 每次加载的图片数量
const GENDER_LIST = ["未知", "公", "母"];

// 老数据里的花色写法 → 新版选项 val（如「白色」→「白」）；匹配不上的保留原值不动
const COLOUR_ALIAS = { 白色: "白", 黑色: "黑", 橘色: "橘", 黄色: "橘" };

function matchColourVal(colour) {
  const raw = typeof colour === "string" ? colour : "";
  if (!raw) return "";
  if (COLOUR_OPTIONS.some(o => o.val === raw)) return raw;
  const alias = COLOUR_ALIAS[raw];
  return alias && COLOUR_OPTIONS.some(o => o.val === alias) ? alias : "";
}

function buildTagItems(pool, selected) {
  const on = Array.isArray(selected) ? selected : [];
  return toTagItems(pool).map(t => ({ name: t.name, on: on.includes(t.name) }));
}

Component({
  /**
   * 组件的属性列表
   */
  properties: {
    cat_id: {
      type: String,
      value: '',
      observer: function (newVal, oldVal) {
        if (newVal && newVal !== oldVal) {
          if (!this.jsData) {
            this.jsData = { cat_id: newVal, phers: {} };
          } else {
            this.jsData.cat_id = newVal;
          }
          this.loadCat();
        }
      }
    },
    auth: {
      type: Boolean,
      value: false
    },
    isNewCat: {
      type: Boolean,
      value: false
    },
    selectedCat: {
      type: Object,
      value: null,
      observer: function (newVal) {
        if (newVal) {
          // 当外部传入 selectedCat 时自动加载
          this.loadCatData(newVal);
        }
      }
    }
  },

  /**
   * 组件的初始数据
   */
  data: {
    tipText: '正在鉴权...',
    tipBtn: false,
    pickers: {
      gender: GENDER_LIST,
      missing: ['否', '是'],
      to_star: ['否', '是'],
      adopt: []
    },
    adopts: [], // 将存储adopt选项的映射
    pickerValueMaps: {
      missing: [false, true],
      to_star: [false, true]
    },
    picker_selected: {},
    // 与 addCat 对齐的编辑态数据
    genderList: GENDER_LIST,
    genderIndex: 0,
    campusAreaUseMulti: false,
    colourOptions: COLOUR_OPTIONS,
    colourVal: '',
    colourUnknown: '',
    personalityTags: toTagItems(CAT_PERSONALITY),
    featureTags: toTagItems(CAT_FEATURES),
    location: '',
    nameDupMsg: '',
    nameRolling: false,

    // 修改照片信息弹窗
    photoInfoShow: false,
    photoInfoIndex: -1,
    photoInfoPhotographer: '',
    photoInfoDate: '',
    photoInfoSaving: false,

    bottomShow: false,
    loadingPhotos: false,
    text_cfg: text_cfg,
    only_best_photo: false,
    isNewMode: false,
    // 原名：传给共用表单做查重时排除自己
    origName: ''
  },

  jsData: null,

  lifetimes: {
    attached: async function () {
      this.jsData = {
        cat_id: this.properties.cat_id || null,
        phers: {}
      };

      // 初始化adopts数据
      this.setData({
        adopts: cat_status_adopt.map((x) => { return { desc: x } })
      });

      // 设置pickers.adopt
      this.setData({
        'pickers.adopt': cat_status_adopt
      });
      await this.loadPickers();
      if (this.properties.cat_id) {
        this.jsData.cat_id = this.properties.cat_id;
        await this.loadCat();
      } else if (this.properties.isNewCat) {
        // 如果是新建猫咪模式，初始化数据，避免出现空值
        this.createNewCat();
      }
    }
  },

  /**
   * 组件的方法列表
   */
  methods: {
    // 返回上一页
    goBack() {
      this.triggerEvent('back');
    },

    // 初始化新猫状态（字段与 addCat 对齐）
    _initNewCatState() {
      const defaultPickerSelected = {
        gender: 0, // '未知'
        missing: 0, // '否' (false)
        to_star: 0, // '否' (false)
        adopt: 0 // 第一个状态 (index 0)
      };
      const defaultCatState = {
        name: '',
        nickname: '',
        campus: '',
        area: '',
        birthday: '',
        colour: '',
        gender: '未知',
        characteristics: '',
        tutorial: '',
        personality: [],
        features: [],
        haunts: [],
        missing: false,
        to_star: false,
        adopt: 0,
        popularity: 0
      };
      return { defaultCatState, defaultPickerSelected };
    },

    // 新猫模式的界面状态（标签、花色、性别、地点全部重置）
    _resetUiState() {
      this.setData({
        colourVal: '',
        colourUnknown: '',
        genderIndex: 0,
        personalityTags: toTagItems(CAT_PERSONALITY),
        featureTags: toTagItems(CAT_FEATURES),
        location: '',
        nameDupMsg: '',
        nameRolling: false,
        picker_selected: { gender: 0, missing: 0, to_star: 0, adopt: 0 }
      });
    },

    // 加载外部传入的猫咪数据
    loadCatData(cat) {
      if (!cat || !cat._id) return;

      // 确保 jsData 已初始化
      if (!this.jsData) {
        this.jsData = {
          cat_id: cat._id,
          phers: {}
        };
      } else {
        this.jsData.cat_id = cat._id;
      }
      console.log('[loadCatData] - 加载外部传入的猫咪数据:', cat);
      this.loadCat();
    },

    // 创建新猫
    createNewCat() {
      // 确保 jsData 已初始化
      if (!this.jsData) {
        this.jsData = { cat_id: undefined, phers: {} };
      }

      const { defaultCatState } = this._initNewCatState();
      this.jsData.cat_id = undefined;
      this.jsData.origName = '';
      this.setData({
        cat: defaultCatState,
        photo: [],
        isNewMode: true,
        origName: '',
        'pickers.campus_index': [0, 0]
      });
      this._resetUiState();
      // 触发模式变化事件
      this.triggerEvent('modeChange', { isNewCat: true });
    },

    async loadCat(catId) {
      // 如果传入了 catId 参数，优先使用它
      if (catId) {
        if (!this.jsData) {
          this.jsData = { cat_id: catId, phers: {} };
        } else {
          this.jsData.cat_id = catId;
        }
      }
      // 确保 jsData 已初始化
      if (!this.jsData) {
        this.jsData = { cat_id: null, phers: {} };
        console.log('[loadCat] - 初始化 jsData');
      }
      if (this.jsData.cat_id === undefined) {
        this.setData({
          cat: {
            name: '',
            nickname: '',
            campus: '',
            area: '',
            birthday: '',
            colour: '',
            gender: '未知',
            characteristics: '',
            tutorial: '',
            personality: [],
            features: [],
            haunts: [],
            adopt: 0,
            missing: false,
            to_star: false,
            popularity: 0
          }
        });
        return false;
      }

      var cat = (await getCatItemMulti([this.jsData.cat_id], { nocache: true }))[0];
      console.log("[loadCat] -", cat);
      cat.mphoto = String(new Date(cat.mphoto));
      // 数组字段兜底：老数据可能缺省成 undefined
      cat.personality = Array.isArray(cat.personality) ? cat.personality : [];
      cat.features = Array.isArray(cat.features) ? cat.features : [];
      cat.haunts = Array.isArray(cat.haunts) ? cat.haunts : [];
      if (cat.adopt === undefined) cat.adopt = 0;

      // 处理一下picker
      var picker_selected = {};
      const pickers = this.data.pickers;
      const pickerValueMaps = this.data.pickerValueMaps;
      for (const key in pickers) {
        const items = pickers[key];
        const value = cat[key];
        if (value == undefined) {
          continue;
        }
        // 处理使用映射表的情况
        if (pickerValueMaps && pickerValueMaps[key]) {
          // 在映射表中找到对应的索引
          const idx = pickerValueMaps[key].indexOf(value);
          if (idx !== -1) {
            picker_selected[key] = idx;
            continue;
          }
        }
        // 对于普通选项或者没找到映射值
        const idx = items.findIndex((v) => {
          if (typeof v === 'object' && v.desc !== undefined) {
            return v.desc === value;
          }
          return v === value;
        });
        if (idx === -1 && typeof value === "number") {
          // 既不是undefined，也找不到，说明存的就是下标
          picker_selected[key] = value;
        } else {
          picker_selected[key] = idx !== -1 ? idx : 0;
        }
      }

      const patch = {
        cat: cat,
        picker_selected: picker_selected,
        genderIndex: Math.max(0, GENDER_LIST.indexOf(cat.gender || '未知')),
        personalityTags: buildTagItems(CAT_PERSONALITY, cat.personality),
        featureTags: buildTagItems(CAT_FEATURES, cat.features),
        location: cat.haunts[0] || '',
        colourVal: matchColourVal(cat.colour),
        colourUnknown: (cat.colour && !matchColourVal(cat.colour)) ? String(cat.colour) : '',
        nameDupMsg: '',
        isNewMode: false,
        origName: cat.name || ''
      };
      // 校区/区域 picker 回显到当前猫的值
      const ca = this.data.pickers.campus_area;
      if (ca && ca[0] && cat.campus) {
        const ci = ca[0].indexOf(cat.campus);
        if (ci >= 0) {
          const areas = (this.data.pickers.area_category && this.data.pickers.area_category[cat.campus]) || [];
          const ai = cat.area ? areas.indexOf(cat.area) : 0;
          patch['pickers.campus_area[1]'] = areas;
          patch['pickers.campus_index'] = [ci, ai >= 0 ? ai : 0];
        }
      }
      this.jsData.origName = cat.name || '';
      await this.setData(patch);

      await this.reloadPhotos();
    },

    getPhotoFilter() {
      const qf = { cat_id: this.jsData.cat_id, verified: true };
      // 关闭精选筛选时保留全部过审照片，包括未设置 best 的历史照片。
      if (this.data.only_best_photo) {
        qf.best = true;
      }
      return qf;
    },

    isPhotoRequestCurrent(generation, filter) {
      return generation === this.jsData.photoGeneration &&
        filter.cat_id === this.jsData.cat_id &&
        !!filter.best === this.data.only_best_photo;
    },

    async reloadPhotos() {
      // 确保 jsData 已初始化
      if (!this.jsData) {
        this.jsData = { cat_id: null, phers: {} };
        return; // 如果没有 cat_id，无法加载照片
      }

      // 刷新开启新一代请求，旧请求不能覆盖列表或释放新请求的加载锁。
      const generation = this.jsData.photoGeneration = (this.jsData.photoGeneration || 0) + 1;
      const filter = this.getPhotoFilter();
      this.jsData.loadingPhotos = true;
      this.setData({ photo: [], photoMax: 0, loadingPhotos: true });
      try {
        const { result: photoRes } = await app.cloud.db.collection('photo').count(filter);
        if (!this.isPhotoRequestCurrent(generation, filter)) return;
        this.setData({ photoMax: photoRes });
      } catch (error) {
        if (this.isPhotoRequestCurrent(generation, filter)) {
          console.error('加载猫图数量失败:', error);
          this.setData({ bottomText: '加载失败，退出重试喵～' });
        }
        return;
      } finally {
        if (this.isPhotoRequestCurrent(generation, filter)) {
          this.jsData.loadingPhotos = false;
          this.setData({ loadingPhotos: false });
        }
      }
      if (!this.isPhotoRequestCurrent(generation, filter)) return;
      await this.loadMorePhotos();
    },

    checkNeedLoad() {
      if (this.data.photoMax == 0 || this.data.photo.length >= this.data.photoMax) {
        this.setData({
          bottomShow: true,
          bottomText: text_cfg.detail_cat.bottom_text_end,
          noMorePhoto: true,
        });
        console.log("[checkNeedLoad] - Check no more");
        return false;
      } else {
        this.setData({
          bottomShow: true,
          bottomText: '上拉加载更多猫图',
          noMorePhoto: false,
        });
        return true;
      }
    },
    async loadMorePhotos() {
      // 确保 jsData 已初始化
      if (!this.jsData) {
        this.jsData = { cat_id: null, phers: {} };
      }
      if (!this.jsData.cat_id || this.jsData.loadingPhotos) {
        // 新猫，没有照片
        return false;
      }
      var cat = this.data.cat;
      var photo = this.data.photo || [];
      // 给这个参数是防止异步
      if (!this.checkNeedLoad(cat)) {
        return false;
      }

      const generation = this.jsData.photoGeneration;
      const qf = this.getPhotoFilter();
      this.jsData.loadingPhotos = true;
      this.setData({ loadingPhotos: true });
      try {
        const now = photo.length;
        var { result: newPhotos } = await app.cloud.db.collection('photo').find(qf, { sort: { mdate: -1, _id: 1 }, skip: now, limit: photoStep })
        await fillUserInfo(newPhotos, "_openid", "userInfo");

        console.log("[loadMorePhotos] -", newPhotos);
        // 并行签名：一批最多 photoStep 张，逐张 await 会按张数串行叠加网络往返
        await Promise.all(newPhotos.map(async (photos) => {
          if (photos.photo_id) {
            photos.photo_id = await signCosUrl(photos.photo_id);
          }
          if (photos.photo_compressed) {
            photos.photo_compressed = await signCosUrl(photos.photo_compressed);
          }
        }));
        if (!this.isPhotoRequestCurrent(generation, qf)) return;
        // 按 _id 去重：mdate 相同的照片在分页时会漂移，兜底防止重复渲染
        const seen = {};
        photo.forEach((p) => { seen[p._id] = true; });
        photo = photo.concat(newPhotos.filter((p) => {
          if (seen[p._id]) return false;
          seen[p._id] = true;
          return true;
        }));
        this.setData({
          photo: photo
        });
        this.checkNeedLoad();
      } catch (error) {
        if (this.isPhotoRequestCurrent(generation, qf)) {
          console.error('加载猫图失败:', error);
          this.setData({ bottomText: '加载失败，退出重试喵～' });
        }
      } finally {
        if (this.isPhotoRequestCurrent(generation, qf)) {
          this.jsData.loadingPhotos = false;
          this.setData({ loadingPhotos: false });
        }
      }
    },

    // ── 基本信息 ──
    // 输入了东西
    inputText(e) {
      const key = e.currentTarget.dataset.key;
      const value = e.detail.value;
      if (key === 'name') {
        this.setData({ 'cat.name': value });
        this.checkNameLater(value);
        return;
      }
      this.setData({
        ['cat.' + key]: value
      });
    },

    // 花色选项（文字胶囊，不显示图片）；点「不确定」存空串
    pickColour(e) {
      const val = e.currentTarget.dataset.val;
      const next = val === undefined ? '' : val;
      if (next === this.data.colourVal) return;
      this.setData({
        colourVal: next,
        colourUnknown: '',
        'cat.colour': next
      });
    },

    pickGender(e) {
      const index = Number(e.detail.value) || 0;
      this.setData({
        genderIndex: index,
        'cat.gender': GENDER_LIST[index] || '未知',
        'picker_selected.gender': index
      });
    },

    pickBirthday(e) {
      this.setData({ 'cat.birthday': e.detail.value || '' });
    },

    clearBirthday() {
      this.setData({ 'cat.birthday': '' });
    },

    // 常在哪儿出没：与 addCat 一致单行输入，保存时写回 haunts 数组
    inputLocation(e) {
      this.setData({ location: e.detail.value });
    },

    // ── 状态 ──
    // 领养状态标签（寻找领养中 / 已领养）：下标即 cat.adopt 的值，再点一次取消回「未领养」
    pickAdopt(e) {
      const idx = Number(e.currentTarget.dataset.index);
      const next = Number(this.data.cat.adopt) === idx ? 0 : idx;
      this.setData({ 'cat.adopt': next, 'picker_selected.adopt': next });
    },

    toggleMissing() {
      this.setData({ 'cat.missing': !this.data.cat.missing });
    },

    toggleToStar() {
      this.setData({ 'cat.to_star': !this.data.cat.to_star });
    },

    // ── 特征 / 性格标签（与 addCat 同一套词池与互斥规则） ──
    toggleFeature(e) {
      const idx = Number(e.currentTarget.dataset.index);
      const tags = (this.data.featureTags || []).map(t => ({ ...t }));
      if (!tags[idx]) return;
      tags[idx].on = !tags[idx].on;
      this.setData({
        featureTags: tags,
        'cat.features': tags.filter(t => t.on).map(t => t.name)
      });
    },

    togglePersonality(e) {
      const idx = Number(e.currentTarget.dataset.index);
      const tags = (this.data.personalityTags || []).map(t => ({ ...t }));
      const target = tags[idx];
      if (!target) return;
      const turnOn = !target.on;
      if (target.name === PERSONALITY_UNSURE) {
        tags.forEach(t => { t.on = t.name === PERSONALITY_UNSURE ? turnOn : false; });
      } else {
        target.on = turnOn;
        if (turnOn) {
          const unsure = tags.find(t => t.name === PERSONALITY_UNSURE);
          if (unsure) unsure.on = false;
        }
      }
      this.setData({
        personalityTags: tags,
        'cat.personality': tags.filter(t => t.on).map(t => t.name)
      });
    },

    // ── 名字查重（编辑时与原名相同不算重名） ──
    checkNameLater(name) {
      if (this._nameTimer) clearTimeout(this._nameTimer);
      const key = String(name || '').trim();
      if (!key || key === (this.jsData && this.jsData.origName)) {
        this.setData({ nameDupMsg: '' });
        return;
      }
      this._nameTimer = setTimeout(() => { this.checkNameNow(key); }, 400);
    },

    async checkNameNow(name) {
      const key = String(name || '').trim();
      if (!key || key === (this.jsData && this.jsData.origName)) {
        this.setData({ nameDupMsg: '' });
        return '';
      }
      this._nameChecking = key;
      try {
        const res = await api.checkCatName(key);
        if (this._nameChecking !== key) return '';
        const msg = (res && res.ok && res.dup && res.msg) || '';
        this.setData({ nameDupMsg: msg });
        return msg;
      } catch (err) {
        if (this._nameChecking === key) this.setData({ nameDupMsg: '' });
        return '';
      }
    },

    // 骰子摇名（与 addCat 同一套词库与避重逻辑）
    async rollName() {
      if (this._rolling) return;
      this._rolling = true;
      this.setData({ nameRolling: true });
      try {
        const colour = this.data.colourVal || this.data.cat.colour || '';
        this._rolledNames = this._rolledNames || [];
        const tried = this._rolledNames.concat(this.data.cat.name || '');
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
          this.setData({ 'cat.name': candidate, nameDupMsg: '' });
          return;
        }
        wx.showToast({ title: '没摇到不重名的，再来一次', icon: 'none' });
      } finally {
        this._rolling = false;
        if (this.data.nameRolling) this.setData({ nameRolling: false });
      }
    },

    pickerAreaColumnChange(e) {
      var pickers = this.data.pickers;

      const column = e.detail.column;
      const index = e.detail.value;

      if (column == 0) {  // 修改了校区列内容，区域列变为对应校区的区域
        var now_campus = pickers.campus_area[0][index];
        const areas = pickers.area_category[now_campus] || [];
        this.setData({
          "pickers.campus_area[1]": areas,
          "pickers.campus_index": [index, 0]
        });
      }
    },

    bindAreaChange(e) {    // 这个和columnChange的区别是要确认才触发
      var pickers = this.data.pickers;
      const indices = e.detail.value;
      const campus = pickers.campus_area[0][indices[0]] || "";
      const areas = pickers.campus_area[1] || [];
      const area = areas[indices[1]] || "";
      this.setData({
        'cat.campus': campus,
        'cat.area': area
      });
    },

    // 未配置区域列时只选校区（与 addCat 一致）
    bindCampusChange(e) {
      const index = Number(e.detail.value) || 0;
      const campus = (this.data.pickers.campus_area[0] || [])[index] || "";
      this.setData({
        'cat.campus': campus,
        'cat.area': '',
        'pickers.campus_index': [index, 0]
      });
    },

    async loadPickers() {
      var filterRes = await loadFilter();
      console.log(filterRes);
      // 把area按campus分类
      var area_category = {};
      for (const campus of (filterRes.campuses || [])) {
        area_category[campus] = [];
      }
      for (const area of (filterRes.area || [])) {
        if (!area_category[area.campus]) area_category[area.campus] = [];
        area_category[area.campus].push(area.name);
      }
      var first_campus = (filterRes.campuses || [])[0];
      this.setData({
        "pickers.area_category": area_category, // wxml实际上不用到这个值，但是更改area picker时的逻辑需要这些数据
        "pickers.campus_area": [filterRes.campuses || [], area_category[first_campus] || []],
        "pickers.campus_index": [0, 0],
        "pickers.colour": filterRes.colour || [],
        campusAreaUseMulti: (filterRes.area || []).length > 0
      });
    },

    // 提交表单
    async saveCat() {
      if (!this.jsData) {
        this.jsData = { cat_id: null, phers: {} };
      }
      // 提交锁：防止连点重复提交
      if (this.saving) return false;
      var cat = this.data.cat || {};
      // 检查必要字段
      if (!cat.name || !String(cat.name).trim()) {
        wx.showToast({
          title: '缺少名字',
          icon: 'error'
        });
        return false;
      }
      if (!cat.campus) {
        wx.showToast({
          title: '缺少校区',
          icon: 'error'
        });
        return false;
      }
      // 名字再确认一次（防抖可能还没触发）
      if (this._nameTimer) clearTimeout(this._nameTimer);
      wx.showLoading({ title: '检查名字...', mask: true });
      const profileForm = this.selectComponent('#profileForm');
      const dupMsg = profileForm ? await profileForm.checkNameNow() : await this.checkNameNow(cat.name);
      wx.hideLoading();
      if (dupMsg) {
        wx.showModal({ title: '重名了', content: dupMsg, showCancel: false });
        return false;
      }

      this.saving = true;
      wx.showLoading({
        title: '更新中...',
      });
      try {
        const { sterilized: _sterilized, sterilized_time: _sterilizedTime, ...editableCat } = cat;
        // 列表式字段（haunts / personality / features）由共用表单通过 change 事件同步进 cat，这里不再覆盖
        editableCat.birthday = editableCat.birthday || '';
        editableCat.gender = editableCat.gender || '未知';
        var res = await api.updateCat({
          cat: editableCat,
          cat_id: this.jsData.cat_id
        });
        if (!res) throw new Error('updateCat 返回空');
        // 服务端明确拒绝了（比如猫名重复）：必须在这里抛出，
        // 否则下面会跳过 insertedId、照常提示「操作成功」，用户以为存上了
        if (res.result === false) throw new Error(res.msg || '保存失败');
        console.log("updateCat res:", res);
        if (res.insertedId) {
          this.jsData.cat_id = res.insertedId;
        }
        this.jsData.origName = String(cat.name || '').trim();
        this.setData({ origName: this.jsData.origName });
        if (profileForm) profileForm.markSaved();
        wx.showToast({
          title: '操作成功',
        });
        // 刷新缓存
        await getCatItemMulti([this.jsData.cat_id], { nocache: true });

        // 触发事件，根据是新建还是更新触发不同事件
        if (this.data.isNewMode) {
          this.triggerEvent('catCreated', { catId: this.jsData.cat_id, cat: this.data.cat });
          this.setData({ isNewMode: false });
        } else {
          this.triggerEvent('catUpdated', { catId: this.jsData.cat_id, cat: this.data.cat });
        }
        return true;
      } catch (err) {
        console.error('保存猫信息失败:', err);
        // 用 modal 而不是 toast：猫名重复这类原因的提示有十几个字，toast 会被截断
        wx.showModal({
          title: '保存失败',
          content: (err && err.message) || '稍后再试一次',
          showCancel: false,
        });
        return false;
      } finally {
        this.saving = false;
        wx.hideLoading();
      }
    },
    // 共用档案表单（01 基本信息 + 02 特征与性格）变更：合并进 cat
    onProfileChange(e) {
      const p = e.detail && e.detail.profile;
      if (!p) return;
      this.setData({ cat: Object.assign({}, this.data.cat, p) });
    },

    // 03 猫际关系 / 04 医疗记录：组件已内置在本组件内
    handleAddRelation() {
      const relationTab = this.selectComponent('#relationTab');
      if (relationTab) relationTab.addRelation();
    },

    handleAddMedical() {
      const medicalRecords = this.selectComponent('#medicalRecords');
      if (medicalRecords) medicalRecords.addRecord();
    },

    onMedicalRecordsChanged() {
      this.loadCat();
    },

    // 小图网格：点图片弹出操作菜单
    onPhotoTap(e) {
      const index = Number(e.currentTarget.dataset.index);
      const photo = (this.data.photo || [])[index];
      if (!photo) return;
      wx.showActionSheet({
        itemList: ['查看大图', photo.best ? '取消精选' : '设为精选', '修改信息', '转移给别的猫', '删除'],
        success: (res) => {
          if (res.tapIndex === 0) this.previewPhoto(index);
          else if (res.tapIndex === 1) this.reverseBest({ currentTarget: { dataset: { photo, index } } });
          else if (res.tapIndex === 2) this.openPhotoInfo(index);
          else if (res.tapIndex === 3) this.transferPhoto({ currentTarget: { dataset: { photo } } });
          else if (res.tapIndex === 4) this.deletePhoto({ currentTarget: { dataset: { photo } } });
        }
      });
    },

    // 修改照片信息：摄影师 + 拍摄日期
    openPhotoInfo(index) {
      const photo = (this.data.photo || [])[index];
      if (!photo) return;
      this.setData({
        photoInfoShow: true,
        photoInfoIndex: index,
        photoInfoPhotographer: photo.photographer || '',
        photoInfoDate: photo.shooting_date || '',
        photoInfoSaving: false
      });
    },

    closePhotoInfo() {
      if (this.data.photoInfoSaving) return;
      this.setData({ photoInfoShow: false, photoInfoIndex: -1 });
    },

    noop() {},

    inputPhotoPher(e) {
      this.setData({ photoInfoPhotographer: e.detail.value });
    },

    pickPhotoDate(e) {
      this.setData({ photoInfoDate: e.detail.value || '' });
    },

    async savePhotoInfo() {
      if (this.data.photoInfoSaving) return;
      const index = this.data.photoInfoIndex;
      const photo = (this.data.photo || [])[index];
      if (!photo) {
        this.closePhotoInfo();
        return;
      }
      const photographer = String(this.data.photoInfoPhotographer || '').trim();
      const shooting_date = this.data.photoInfoDate || '';
      if (photographer === String(photo.photographer || '').trim() && shooting_date === String(photo.shooting_date || '')) {
        wx.showToast({ title: '没有改动', icon: 'none' });
        return;
      }
      this.setData({ photoInfoSaving: true });
      try {
        const res = await api.managePhoto({ type: 'setPher', photo, photographer, shooting_date });
        if (res === 'same') {
          this.setData({ photoInfoSaving: false });
          wx.showToast({ title: '没有改动', icon: 'none' });
          return;
        }
        if (!res || res.result === false || typeof res === 'string') {
          wx.showToast({ title: typeof res === 'string' ? res : '保存失败', icon: 'none' });
          this.setData({ photoInfoSaving: false });
          return;
        }
        const patch = {
          photoInfoSaving: false,
          photoInfoShow: false,
          photoInfoIndex: -1,
          ['photo[' + index + '].photographer']: photographer,
          ['photo[' + index + '].shooting_date']: shooting_date
        };
        // 换摄影师后服务端会清掉压缩图，本地同步清空（缩略图回退到原图）
        if (photographer !== String(photo.photographer || '').trim()) {
          patch['photo[' + index + '].photo_compressed'] = '';
        }
        this.setData(patch);
        wx.showToast({ title: '保存成功', icon: 'success' });
      } catch (err) {
        console.error('保存照片信息失败:', err);
        this.setData({ photoInfoSaving: false });
        wx.showToast({ title: '保存失败，请重试', icon: 'none' });
      }
    },

    previewPhoto(index) {
      const list = this.data.photo || [];
      const photo = list[index];
      if (!photo) return;
      const urls = list.map(p => p.photo_compressed || p.photo_id).filter(Boolean);
      const current = photo.photo_compressed || photo.photo_id;
      if (!current) return;
      wx.previewImage({ current, urls });
    },

    async deletePhoto(e) {
      const photo = e.currentTarget.dataset.photo;
      await this.doDelectPhoto(photo);
    },

    async transferPhoto(e) {
      await this.showMovePhoto(e.currentTarget.dataset.photo);
    },

    async doDelectPhoto(photo) {
      const modalRes = await wx.showModal({
        title: '提示',
        content: '确定删除？',
      });

      if (!modalRes.confirm) {
        return;
      }

      console.log('开始删除');
      const res = await api.managePhoto({ type: 'delete', photo });
      if (!res || res.result === false || typeof res === 'string') {
        wx.showToast({ title: typeof res === 'string' ? res : '删除失败', icon: 'none' });
        return;
      }

      console.log("删除照片记录：" + photo._id);
      wx.showToast({
        title: '删除成功',
      });
      await this.reloadPhotos();
    },

    // 设置 / 取消 照片精选
    async reverseBest(e) {
      const photo = e.currentTarget.dataset.photo;
      const index = e.currentTarget.dataset.index;
      const set_best = !photo.best;
      const res = await api.managePhoto({ type: 'setBest', photo, best: set_best });
      if (!res || res.result === false || typeof res === 'string') {
        wx.showToast({ title: typeof res === 'string' ? res : '设置失败', icon: 'none' });
        return;
      }

      await wx.showModal({
        title: '完成',
        content: '设置成功',
        showCancel: false,
      });

      this.setData({
        ['photo[' + index + '].best']: set_best
      });
    },
    inputPher(e) {
      if (!this.jsData) {
        this.jsData = { cat_id: null, phers: {} };
      }
      const input = e.detail.value;
      const pid = e.currentTarget.dataset.pid;
      this.jsData.phers[pid] = input;
    },
    async updatePher(e) {
      if (!this.jsData) {
        this.jsData = { cat_id: null, phers: {} };
      }
      const photo = e.currentTarget.dataset.photo;
      const index = e.currentTarget.dataset.index;
      const pid = photo._id;
      const photographer = this.jsData.phers[pid];
      const res = await api.managePhoto({ type: 'setPher', photo, photographer });
      if (!res || res.result === false || typeof res === 'string') {
        wx.showToast({ title: typeof res === 'string' ? res : '设置失败', icon: 'none' });
        return;
      }
      await wx.showModal({
        title: '完成',
        content: '设置成功',
        showCancel: false,
      });

      this.setData({
        ['photo[' + index + '].photographer']: photographer
      });
    },
    async switchOnlyBest() {
      const only_best_photo = this.data.only_best_photo;
      this.setData({
        only_best_photo: !only_best_photo
      });
      await this.reloadPhotos();
    },

    // 移动照片时的猫猫搜索
    async showMovePhoto(photo) {
      this.setData({
        showSelectCat: true,
        movePhoto: photo,
      });
    },

    // 选择移动到的猫
    async selectMoveCat(e) {
      const cat = e.detail,
        photo = this.data.movePhoto;
      if (!cat || !photo) {
        return;
      }

      const res = await api.managePhoto({ type: 'transfer', photo, target_cat_id: cat._id });
      if (!res || res.result === false || typeof res === 'string') {
        wx.showToast({ title: typeof res === 'string' ? res : '移动失败', icon: 'none' });
        return;
      }

      wx.showToast({
        title: '移动完成',
      });

      this.setData({
        showSelectCat: false
      });
      await this.reloadPhotos();
    },

    async upload() {
      await this.saveCat();
    },

    // 删除猫猫
    async deleteCat() {
      try {
        // 1. 权限检查
        const authResult = await isManagerAsync(99);
        if (!authResult) {
          wx.showToast({
            title: '权限不足，只有最高管理员可删除',
            icon: 'none',
            duration: 2000
          });
          return;
        }

        // 2. 二次确认对话框
        const modalRes = await wx.showModal({
          title: '删除确认',
          content: '确定要删除这只猫猫吗？此操作不可逆，删除后猫猫数据将不再显示！',
          confirmText: '确定删除',
          confirmColor: '#ff383c',
          cancelText: '取消',
          cancelColor: '#333333'
        });

        if (!modalRes.confirm) {
          return;
        }

        // 3. 显示加载状态
        wx.showLoading({
          title: '删除中...',
          mask: true
        });

        // 4. 调用云函数执行删除操作
        const deleteRes = await api.updateCat({
          action: 'delete',
          cat_id: this.jsData.cat_id
        });

        // 5. 处理删除结果
        if (deleteRes.result) {
          wx.hideLoading();
          wx.showToast({
            title: '删除成功',
            icon: 'success',
            duration: 2000
          });

          // 6. 触发删除成功事件，通知父组件
          this.triggerEvent('catDeleted', {
            catId: this.jsData.cat_id
          });

          // 7. 根据页面栈情况执行导航
          setTimeout(() => {
            const pages = getCurrentPages();
            if (pages.length > 1) {
              // 存在上一级页面，返回上一页
              wx.navigateBack();
            } else {
              // 不存在上一级页面，导航到首页
              wx.switchTab({
                url: '/pages/genealogy/genealogy'
              });
            }
          }, 1500);
        } else {
          wx.hideLoading();
          wx.showToast({
            title: deleteRes.msg || '删除失败',
            icon: 'none',
            duration: 2000
          });
        }
      } catch (error) {
        wx.hideLoading();
        console.error('删除猫猫失败:', error);
        wx.showToast({
          title: '删除失败，请重试',
          icon: 'none',
          duration: 2000
        });
      }
    }
  }
})
