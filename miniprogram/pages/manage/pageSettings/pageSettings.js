// pages/manage/pageSettings/pageSettings.js
import { checkAuth, getUserInfoMulti } from "../../../utils/user";
import { getGlobalSettings } from "../../../utils/page";
import { removeCacheItem } from "../../../utils/cache";
import { signCosUrl } from "../../../utils/common";
import api from "../../../utils/cloudApi";
import desc from "./desc";

const PICKER_PAGE_SIZE = 20;

function isOn(value) {
  return value === true || value === "true";
}

function parseOpenids(value) {
  return String(value == null ? "" : value).split(",").map(s => s.trim()).filter(Boolean);
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// 昵称模糊搜索：大小写不敏感，单个词按字序匹配（中间可夹其它字符），空格分隔的词须同时命中
function buildPickerQuery(keyword) {
  const terms = String(keyword || "").trim().split(/\s+/).filter(Boolean);
  if (!terms.length) return {};
  const conditions = terms.map(term => ({
    "userInfo.nickName": {
      $regex: Array.from(term).map(escapeRegex).join(".*"),
      $options: "i",
    },
  }));
  return conditions.length === 1 ? conditions[0] : { $and: conditions };
}

Page({
  /**
   * 页面的初始数据
   */
  data: {
    settings: {},
    settingGroups: [],
    autoVersionOn: false,
    desc,
    whiteListUsers: [],
    showWhiteListPicker: false,
    pickerKeyword: "",
    pickerUsers: [],
    pickerSelected: {},
    pickerScrollTop: 0,
    pickerDirty: false,
    pickerHasMore: false,
    pickerLoading: false,
    pickerSaving: false,
  },

  /**
   * 生命周期函数--监听页面加载
   */
  async onLoad(options) {
    if (await checkAuth(this, 99)) {
      await this.reloadSettings();
      if (options.tip) {
        wx.showModal({
          title: "请修改设置",
          content: decodeURIComponent(options.tip),
          showCancel: false
        });
      }
    }
  },


  // 把 desc 里写了 default 的项补进 settings。
  // 返回是否需要写库 —— 调用方要在 setData 之后再用返回值决定上传：
  // 这里传进来的 settings 还是局部变量，此刻 this.data.settings 仍是上一轮的内容
  // （首屏甚至是空对象），在这里直接 uploadSetting() 会上传错的东西。
  //
  // 只有「整组缺失」才算需要写库。**字段级缺失不能算**：recognize.apiKey 被服务端
  // dbOp 的 stripSetting 递归剥掉，前端永远读不到它，补了默认值也存不进去，
  // 一旦按字段级缺失触发上传，就会「读不到 → 补默认 → 上传 → 再读不到」无限循环，
  // 表现为设置页在「上传中…／保存成功」之间疯狂闪烁。
  setDefaultValues(settings) {
    let shouldUpload = false;
    for (const i in desc) {
      for (const j in desc[i]) {
        var defaultValue = desc[i][j].default;
        if (defaultValue == undefined) {
          continue;
        }
        if (typeof defaultValue === "string" && defaultValue.startsWith("#copy")) {
          var [_, ci, cj] = defaultValue.split("-");
          defaultValue = settings[ci][cj];
        }
        if (settings[i] == undefined) {
          shouldUpload = true;
          settings[i] = {}
        }
        if (settings[i][j] == undefined) {
          settings[i][j] = defaultValue;
        }
      }
    }
    return shouldUpload;
  },

  // 排序一下Map，target为需要排序的东西，example是参考的标准
  sortMap(target, example) {
    if (typeof target !== "object") {
      return target;
    }
    var res = {};
    for (const key in example) {
      if (target[key] === undefined) {
        continue;
      }
      res[key] = this.sortMap(target[key], example[key]);
    }

    for (const key in target) {
      if (res[key] === undefined) {
        res[key] = target[key];
      }
    }

    return res;
  },

  // 加载数据库设置
  // skipUpload：uploadSetting 成功后回来刷新时传 true，避免「上传 → 刷新 → 再上传」互相递归
  async reloadSettings(opts) {
    const skipUpload = !!(opts && opts.skipUpload);
    let settings = await getGlobalSettings(null, { nocache: true });
    console.log(JSON.stringify(settings));
    delete settings._id;
    delete settings.openid;
    delete settings.mdate;
    // 注意顺序：先补默认值、排序、setData，最后才根据“是否补过”决定要不要写库。
    // 这里补的是新增配置项（desc 里带了 default 的），写回后管理端就能看到并编辑它们。
    const needUpload = this.setDefaultValues(settings);
    settings = this.sortMap(settings, desc);
    for (const i in settings) {
      if (desc[i] == undefined) {
        desc[i] = {
          tip: "未知配置，请在desc.js中添加描述",
        }
      }
      for (const j in settings[i]) {
        // console.log(desc[i][j], settings[i][j])
        if (desc[i][j] == undefined) {
          desc[i][j] = {
            tip: "未知字段，请在desc.js中添加描述，该值无法被修改",
            type: "origin",
            disabled: true,
          }
        }
      }
    }
    // 下拉框的选项要能容纳库里已有的值，否则 picker 会落到第 0 项，见 keepCurrentChoices
    this.keepCurrentChoices(settings);
    const accessCtrl = settings.accessCtrl || {};
    const autoVersionOn = isOn(accessCtrl.autoVersion);
    this.setData({
      settings,
      settingGroups: Object.keys(settings).map(key => ({ key, fields: Object.keys(settings[key]) })),
      autoVersionOn,
      desc
    });
    await this.loadWhiteListUsers(parseOpenids(accessCtrl.whiteList));
    if (needUpload && !skipUpload) {
      await this.uploadSetting();
    }
  },

  // 获取输入
  inputChange(e) {
    var { i, j } = e.currentTarget.dataset;
    var { value } = e.detail;
    this.setData({
      [`settings.${i}.${j}`]: value
    });
  },

  // 获取checkBox输入
  checkBoxChange(e) {
    var { i, j } = e.currentTarget.dataset;
    var { value } = e.detail;
    this.setData({
      [`settings.${i}.${j}`]: value.join(",")
    });
  },

  // 获取switch输入
  switchChange(e) {
    var { i, j } = e.currentTarget.dataset;
    var { value } = e.detail;
    const patch = {
      [`settings.${i}.${j}`]: value
    };
    // 自动版本匹配与版本号下拉互斥：打开后隐藏 ctrlVersion 表单
    if (i === "accessCtrl" && j === "autoVersion") {
      patch.autoVersionOn = isOn(value);
    }
    this.setData(patch);
  },

  // 下拉选择：存的是选项里的 val，不是下标
  pickerChange(e) {
    const { i, j } = e.currentTarget.dataset;
    const field = this.data.desc[i][j];
    const choice = field.choices[Number(e.detail.value)];
    if (!choice) return;
    // 打开下拉什么都没改就点「确定」也会触发 change，这里写回原值是空操作，
    // 不过一道判断更稳妥
    if (choice.val === this.data.settings[i][j]) return;
    this.setData({
      [`settings.${i}.${j}`]: choice.val
    });
  },

  // select 类型的选项里如果没有当前保存的值（手填过历史版本号、或者版本号升级后留下的旧值），
  // 把它补成第一项。picker 的 value 是下标，找不到会落到第 0 项，用户打开下拉直接点「确定」
  // 就会把值悄悄改成第 0 项 —— 这类静默改值比填错还难发现。
  // 用 _baseChoices 记住原始选项，每次重建，避免补进去的项越积越多。
  keepCurrentChoices(settings) {
    for (const i in settings) {
      for (const j in settings[i]) {
        const field = desc[i] && desc[i][j];
        if (!field || field.type !== "select" || !field.choices) continue;
        if (!field._baseChoices) field._baseChoices = field.choices;
        const base = field._baseChoices;
        const value = settings[i][j];
        const known = value == null || value === "" || base.some(choice => choice.val === value);
        field.choices = known ? base : [{ val: value, name: `${value}（当前保存值）` }].concat(base);
      }
    }
  },

  // 检查设置类型有效
  checkAvaliable() {
    var { settings, desc } = this.data;
    for (const i in settings) {
      for (const j in settings[i]) {
        const type = desc[i][j].type;
        var value = settings[i][j];
        // console.log(i, j, value, type);
        if (type == "number") {
          if (isNaN(value)) {
            wx.showModal({
              title: '提示',
              content: `字段${i}.${j}无效，值为"${value}"`,
              showCancel: false
            });
            return false;
          }
          settings[i][j] = parseFloat(value);
        }
        if (type == "bool") {
          // 规范化为布尔值，兼容历史数据中可能存的字符串 "true"/"false"
          settings[i][j] = (value === true || value === "true");
        }
        // 不允许关闭info Tabbar，以防不能再调回去
        if (i == "tabBarCtrl") {
          const tabValue = Array.isArray(value) ? value.join(',') : String(value == null ? '' : value);
          if ((j == "ctrlTab" && tabValue.includes("info")) || (j == "fullTab" && !tabValue.includes("info"))) {
            wx.showModal({
              title: '提示',
              content: `不可隐藏关于页`,
              showCancel: false
            });
            return false;
          }
        }
      }
    }

    return true;
  },

  // 上传设置
  async uploadSetting() {
    if (!await this.checkAvaliable()) {
      return false;
    }

    wx.showLoading({
      title: '上传中...',
    })

    try {
      const { settings } = this.data;
      const res = await api.curdOp({
        operation: "update",
        collection: "setting",
        item_id: "pages",
        data: settings
      })
      if (!res || res.ok === false) throw new Error((res && res.errMsg) || '保存失败');
      // 页面设置在本机有缓存（cacheTime.pageSetting）：不清掉的话，刚关掉审核模式
      // 还要等缓存过期才生效，看起来就是「管理员放开了却还是看不到入口」
      removeCacheItem("setting-pages-cache");
      // 先关 loading 再 toast：两者共用同一个浮层，不显式关掉的话
      // toast 淡出后「上传中…」会重新露出来，看起来像卡住了
      wx.hideLoading();
      wx.showToast({
        title: '保存成功',
        icon: "success"
      });
      // skipUpload 切断递归：上传成功后再读一次拿到服务端的规范化结果，
      // 但这一轮绝不能再触发上传（否则缺字段时会出现「上传中/保存成功」无限闪）
      await this.reloadSettings({ skipUpload: true });
    } catch (error) {
      // 失败时没人关 loading，用户会一直看到「上传中」
      wx.hideLoading();
      wx.showToast({
        title: '保存失败，请重试',
        icon: "none"
      });
    }
  },

  // ---------- 受限白名单（存 openid） ----------

  // 白名单里的 openid 解析成用户资料展示；解析不到的保留 openid 占位
  async loadWhiteListUsers(openids) {
    openids = openids || [];
    if (!openids.length) {
      this.setData({ whiteListUsers: [] });
      return;
    }
    let users = [];
    try {
      users = (await getUserInfoMulti(openids)) || [];
    } catch (e) {
      console.warn("[pageSettings] 解析白名单用户失败:", e);
    }
    const rows = [];
    for (let i = 0; i < openids.length; i++) {
      const openid = openids[i];
      const info = (users[i] && users[i].userInfo) || {};
      let avatarUrl = info.avatarUrl || "";
      if (avatarUrl) {
        try {
          avatarUrl = await signCosUrl(avatarUrl);
        } catch (e) {
          // 头像签不出来就退回占位图
        }
      }
      rows.push({ openid, nickName: info.nickName || "未知用户", avatarUrl });
    }
    this.setData({ whiteListUsers: rows });
  },

  // 只改 whiteList 字段，不把页面里其它尚未提交的编辑顺带写进云端
  async saveWhiteList(openids) {
    if (this.data.pickerSaving) return false;
    const value = (openids || []).join(",");
    this.setData({ pickerSaving: true });
    try {
      const { result: latest } = await getApp().cloud.db.collection("setting").findOne({ _id: "pages" });
      if (!latest) throw new Error("页面设置不存在");
      const accessCtrl = { ...(latest.accessCtrl || {}), whiteList: value };
      const res = await api.curdOp({
        operation: "update",
        collection: "setting",
        item_id: "pages",
        data: { accessCtrl }
      });
      if (!res || res.ok === false) throw new Error((res && res.errMsg) || "保存失败");
      removeCacheItem("setting-pages-cache");
      this.setData({ "settings.accessCtrl.whiteList": value });
      await this.loadWhiteListUsers(openids);
      wx.showToast({ title: "保存成功", icon: "success" });
      return true;
    } catch (e) {
      console.warn("[pageSettings] 保存白名单失败:", e);
      wx.showToast({ title: "保存失败，请重试", icon: "none" });
      return false;
    } finally {
      this.setData({ pickerSaving: false });
    }
  },

  async removeWhiteListUser(e) {
    const openid = e.currentTarget.dataset.openid;
    if (!openid || this.data.pickerSaving) return;
    const accessCtrl = this.data.settings.accessCtrl || {};
    const openids = parseOpenids(accessCtrl.whiteList).filter(id => id !== openid);
    await this.saveWhiteList(openids);
  },

  // ---------- 选择用户弹窗 ----------

  openWhiteListPicker() {
    const accessCtrl = this.data.settings.accessCtrl || {};
    const openids = parseOpenids(accessCtrl.whiteList);
    this._pickerInitial = openids.slice();
    this._pickerOffset = 0;
    this._pickerSeq = (this._pickerSeq || 0) + 1; // 作废可能还在路上的旧搜索
    const pickerSelected = {};
    openids.forEach(id => { pickerSelected[id] = true; });
    this.setData({
      showWhiteListPicker: true,
      pickerSelected,
      pickerDirty: false,
      pickerKeyword: "",
      pickerUsers: [],
      pickerHasMore: false,
      pickerLoading: false,
      pickerScrollTop: 0,
    });
    this.loadPickerUsers(true);
  },

  closeWhiteListPicker() {
    if (this.data.pickerSaving) return;
    clearTimeout(this._pickerSearchTimer);
    this._pickerSeq = (this._pickerSeq || 0) + 1;
    this.setData({ showWhiteListPicker: false, pickerLoading: false });
  },

  onPickerKeywordInput(e) {
    const value = (e.detail && e.detail.value) || "";
    this.setData({ pickerKeyword: value });
    clearTimeout(this._pickerSearchTimer);
    this._pickerSearchTimer = setTimeout(() => this.loadPickerUsers(true), 300);
  },

  searchPickerUsers() {
    clearTimeout(this._pickerSearchTimer);
    this.loadPickerUsers(true);
  },

  clearPickerKeyword() {
    clearTimeout(this._pickerSearchTimer);
    this.setData({ pickerKeyword: "" });
    this.loadPickerUsers(true);
  },

  loadMorePickerUsers() {
    if (this.data.pickerLoading || !this.data.pickerHasMore) return;
    this.loadPickerUsers(false);
  },

  async loadPickerUsers(reset) {
    if (!reset && this.data.pickerLoading) return;
    const keyword = (this.data.pickerKeyword || "").trim();
    if (reset) {
      this._pickerOffset = 0;
      // scroll-top 值不变不会触发滚动，用 0 / 0.01 交替强制回到顶部
      this.setData({ pickerScrollTop: this.data.pickerScrollTop === 0 ? 0.01 : 0 });
    }
    const offset = this._pickerOffset || 0;
    const seq = (this._pickerSeq = (this._pickerSeq || 0) + 1);
    this.setData({ pickerLoading: true });
    try {
      const query = buildPickerQuery(keyword);
      const { result } = await getApp().cloud.db.collection("user").find(query, {
        skip: offset,
        limit: PICKER_PAGE_SIZE,
        sort: { _id: 1 },
      });
      if (seq !== this._pickerSeq) return;
      const list = result || [];
      this._pickerOffset = offset + list.length;
      const existing = new Set(reset ? [] : this.data.pickerUsers.map(u => u.openid));
      const rows = [];
      for (const u of list) {
        const openid = (u && u.openid) || "";
        if (!openid || existing.has(openid)) continue;
        existing.add(openid);
        const info = (u && u.userInfo) || {};
        let avatarUrl = info.avatarUrl || "";
        if (avatarUrl) {
          try {
            avatarUrl = await signCosUrl(avatarUrl);
          } catch (e) {
            // 头像签不出来就退回占位图
          }
        }
        rows.push({ openid, nickName: info.nickName || "未知用户", avatarUrl });
      }
      if (seq !== this._pickerSeq) return;
      this.setData({
        pickerUsers: reset ? rows : this.data.pickerUsers.concat(rows),
        pickerHasMore: list.length >= PICKER_PAGE_SIZE,
        pickerLoading: false,
      });
    } catch (e) {
      if (seq !== this._pickerSeq) return;
      console.warn("[pageSettings] 加载用户失败:", e);
      this.setData({ pickerLoading: false, pickerHasMore: false });
      if (reset) this.setData({ pickerUsers: [] });
      wx.showToast({ title: "加载失败", icon: "none" });
    }
  },

  togglePickerUser(e) {
    if (this.data.pickerSaving) return;
    const openid = e.currentTarget.dataset.openid;
    if (!openid) return;
    const pickerSelected = { ...this.data.pickerSelected };
    if (pickerSelected[openid]) {
      delete pickerSelected[openid];
    } else {
      pickerSelected[openid] = true;
    }
    const current = Object.keys(pickerSelected).filter(id => pickerSelected[id]).sort();
    const initial = (this._pickerInitial || []).slice().sort();
    const pickerDirty = current.length !== initial.length || current.some((id, i) => id !== initial[i]);
    this.setData({ pickerSelected, pickerDirty });
  },

  async confirmWhiteListPicker() {
    if (this.data.pickerSaving) return;
    if (!this.data.pickerDirty) {
      this.closeWhiteListPicker();
      return;
    }
    const pickerSelected = this.data.pickerSelected;
    const openids = Object.keys(pickerSelected).filter(id => pickerSelected[id]);
    const ok = await this.saveWhiteList(openids);
    if (ok) this.setData({ showWhiteListPicker: false });
  },

  onUnload() {
    clearTimeout(this._pickerSearchTimer);
  },

})