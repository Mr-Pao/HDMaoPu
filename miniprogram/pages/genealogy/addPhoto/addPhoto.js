import {
  generateUUID,
  getCurrentPath,
  shareTo,
  compressImage
} from "../../../utils/utils";
import {
  getPageUserInfo,
  checkCanUpload,
  isManagerAsync,
} from "../../../utils/user";
import {
  requestNotice
} from "../../../utils/msg";
import config from "../../../config";
import api from "../../../utils/cloudApi";
import { uploadFile } from "../../../utils/common"
import { isDemoMode, getDemoCat } from "../../../utils/demo";
import { formatMedicalRecord, sortMedicalRecords } from "../../../utils/medical";

const app = getApp();

// 表情包：先审后发，静态图、单张 5MB 以内、一次最多 9 张（与 stickerBoard 旧逻辑一致）
const STICKER_MAX_SIZE = 5 * 1024 * 1024;
const STICKER_MAX_COUNT = 9;
const STATIC_EXTS = ['jpg', 'jpeg', 'png', 'webp'];

// ── 上传失败得说清楚是哪一段 ──────────────────────────────
// 这条链路分三段：向云函数要上传凭证 → 传到 COS → 写 photo 记录。
// 以前三段失败都只弹一句「上传过程中出现错误」，真机上完全没法定位。
// 现在给错误打上阶段标记，弹窗里把云函数返回的 errMsg / HTTP 状态码一起摊开。
const UPLOAD_EXTS = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'mp4'];

// 部分机型 wx.chooseMedia / wx.compressImage 返回的临时路径没有扩展名，
// 以前 lastIndexOf('.') 拿到 -1、substr(0) 把整条路径当后缀，
// fileName 就成了 /校外/uuid.wxfile://tmp_xxx，云函数按「非法文件名」拒掉。
function pickExt(filePath) {
  const m = /\.([A-Za-z0-9]{2,5})$/.exec(String(filePath || ''));
  const ext = m ? m[1].toLowerCase() : '';
  return UPLOAD_EXTS.indexOf(ext) >= 0 ? ext : 'jpg';
}

function tagStage(stage, err) {
  if (err && typeof err === 'object') {
    err.stage = stage;
    return err;
  }
  return { stage, errMsg: String(err == null ? '未知错误' : err) };
}

function describeUploadError(err) {
  const stage = (err && err.stage) ? '【' + err.stage + '】' : '';
  const bits = [];
  if (err && err.errMsg) bits.push(String(err.errMsg));
  if (err && err.statusCode) bits.push('HTTP ' + err.statusCode);
  if (err && err.data) bits.push(typeof err.data === 'string' ? err.data : JSON.stringify(err.data));
  if (!bits.length) bits.push(String((err && (err.errMsg || err.message)) || err || '未知错误'));
  const text = (stage + bits.join(' · ')).slice(0, 260);
  return /unauthenticated|needLogin|登录/i.test(text)
    ? text + '\n\n登录态可能过期：退出这一页再进来试一次。'
    : text;
}

// 云端拒了上传路径时，把它和客户端的校区、云端白名单摆在一起 ——
// 这三行就能判断是「校区名对不上」还是「路径拼错」。
async function describePathError(err, cloudPath, campus) {
  let text = describeUploadError(err);
  if (!/forbidden: upload path/i.test(text)) return text;
  let list = '';
  try {
    const r = await app.cloud.db.collection('setting').findOne({ _id: 'filter' });
    const cs = r && r.result && r.result.campuses;
    if (Array.isArray(cs)) list = cs.join('、');
  } catch (e) { /* 读不到白名单就只显示路径 */ }
  text += '\n本次路径：' + cloudPath;
  text += '\n校区：' + (campus || '(空)') + (list ? '｜云端白名单：' + list : '');
  return text;
}

Page({
  data: {
    isAuth: false,
    user: {},
    // 猫信息异步加载，先给空对象：模板与分享回调在猫不存在/未返回时都不至于取到 undefined
    cat: {},
    uploading: false,
    birth_date: '2008-01-01',
    photos: [],
    set_all: {},
    canUpload: false,
    // 上传类型：照片 / 表情包（有上传权限）；医疗记录 / 猫际关系（登录用户都可提交，普通用户提交后需管理员审核）
    isManager: false,
    tabs: [],
    activeTab: 'photo',
    // 表情包待上传列表：{ path, size, ext }
    stickerPhotos: [],
    stickerUploading: false,
    // 医疗记录摘要：已有条数 + 最近一条
    medicalCount: 0,
    latestMedical: null,
    text_cfg: config.text,
    showEdit: false,
    demoMode: false,
  },

  onLoad: async function (options) {
    const cat_id = options.cat_id;
    const demoMode = isDemoMode();
    this.setData({ demoMode });

    if (demoMode) {
      // Demo 模式：使用本地数据
      const catRes = getDemoCat(cat_id);
      this.setData({
        cat: catRes,
        birth_date: catRes.birthday || '',
        canUpload: true,
      });
    } else {
      var catRes = (await app.cloud.db.collection('cat').findOne({ _id: cat_id }, { projection: { birthday: 1, name: 1, campus: 1 } })).result;
      if (!catRes || catRes.deleted) {
        // 猫不存在/已删除：canUpload 保持 false，页面停在上传不可用的空态
        this.setData({ cat: {} });
        wx.showToast({ title: '猫咪不存在或已被移除', icon: 'none' });
        return;
      }
      this.setData({ cat: catRes, birth_date: catRes.birthday || '' });

      this.setData({
        canUpload: await checkCanUpload()
      });
    }

    // 管理员（level>=2）提交的医疗记录与猫际关系直接生效；普通用户也可提交，但需管理员审核
    const isManager = demoMode ? false : await isManagerAsync(2).catch(() => false);
    this.setData({ isManager });
    this.buildTabs(true);

    const today = new Date();
    var now_date = today.getFullYear() + '-' +
      String(today.getMonth() + 1).padStart(2, '0') + '-' +
      String(today.getDate()).padStart(2, '0');
    this.setData({ now_date });

    const device = await wx.getSystemInfoSync();
    this.setData({
      isIOS: device.platform == 'ios'
    });

    this.boundOnUserInfoUpdated = this.onUserInfoUpdated.bind(this);
    app.globalData.eventBus.$on('userInfoUpdated', this.boundOnUserInfoUpdated);
  },

  async onShow() {
    if (isDemoMode()) {
      // Demo 模式：提供 mock 用户信息
      this.setData({
        isAuth: true,
        user: {
          _id: 'demo-user',
          userInfo: {
            avatarUrl: '/pages/public/images/system/user.png',
            nickName: 'Demo猫友'
          }
        }
      });
    } else {
      await getPageUserInfo(this);
    }
    // 登录态（isAuth）在 onShow 才拿到：重新算一次页签，医疗记录/猫际关系对所有登录用户开放
    // （在医疗页签时 buildTabs 内会顺带刷新医疗摘要）
    this.buildTabs();
  },

  // 页签：照片/表情包受上传权限控制；医疗记录/猫际关系登录用户都可提交（普通用户提交后需审核）
  buildTabs(resetActive) {
    if (this.data.demoMode) {
      const tabs = [];
      if (this.data.canUpload) {
        tabs.push({ key: 'photo', label: '照片', icon: 'icon-photo' });
        tabs.push({ key: 'sticker', label: '表情包', icon: 'icon-photo-plus' });
      }
      this.setData({ tabs, activeTab: tabs.length ? tabs[0].key : 'photo' });
      return;
    }
    const tabs = [];
    if (this.data.canUpload) {
      tabs.push({ key: 'photo', label: '照片', icon: 'icon-photo' });
      tabs.push({ key: 'sticker', label: '表情包', icon: 'icon-photo-plus' });
    }
    if (this.data.isAuth || this.data.isManager) {
      tabs.push({ key: 'medical', label: '医疗记录', icon: 'icon-report-medical' });
      tabs.push({ key: 'relation', label: '猫际关系', icon: 'icon-relation' });
    }
    const current = this.data.activeTab;
    const keep = !resetActive && tabs.some(t => t.key === current);
    const activeTab = keep ? current : (tabs.length ? tabs[0].key : 'photo');
    this.setData({ tabs, activeTab });
    if (activeTab === 'medical') this.loadMedicalSummary();
  },

  onUnload: async function (options) {
    if (!isDemoMode()) {
      await this.ifSendNotifyVeriftMsg();
    }
    app.globalData.eventBus.$off('userInfoUpdated', this.boundOnUserInfoUpdated);
  },

  async onUserInfoUpdated() {
    if (!isDemoMode()) {
      await getPageUserInfo(this);
    }
  },

  onShareAppMessage: function () {
    const pagesStack = getCurrentPages();
    const path = getCurrentPath(pagesStack);
    const catName = (this.data.cat && this.data.cat.name) || '猫咪';
    const share_text = `来给${catName}添加照片 - ${config.text.app_name}`;
    return shareTo(share_text, path);
  },

  onShareTimeline: function () {
    const cat = this.data.cat || {};
    const catName = cat.name || '猫咪';
    return {
      title: `来给${catName}添加照片 - ${config.text.app_name}`,
      query: cat._id ? `cat_id=${encodeURIComponent(cat._id)}` : '',
    };
  },

  switchTab(e) {
    const key = e.currentTarget.dataset.key;
    if (!key || key === this.data.activeTab) return;
    this.setData({ activeTab: key });
    // 医疗记录每次切进来都刷新摘要，管理员刚在别处改过也能看到最新状态（普通用户只看已通过记录）
    if (key === 'medical') this.loadMedicalSummary();
  },

  // ── 表情包：选图 → 本地预览 → 统一上传（先审后发） ──
  fileSizeOf(path) {
    return new Promise(resolve => {
      wx.getFileSystemManager().getFileInfo({
        filePath: path,
        success: res => resolve(res.size || 0),
        fail: () => resolve(0),
      });
    });
  },

  async chooseStickers() {
    if (this.data.stickerUploading) return;
    const remain = STICKER_MAX_COUNT - this.data.stickerPhotos.length;
    if (remain <= 0) {
      wx.showToast({ title: '一次最多上传 ' + STICKER_MAX_COUNT + ' 张', icon: 'none' });
      return;
    }
    let res;
    try {
      res = await wx.chooseMedia({
        count: remain,
        mediaType: ['image'],
        sizeType: ['compressed'],
        sourceType: ['album', 'camera'],
      });
    } catch (e) {
      return; // 用户取消选图
    }
    const added = [];
    for (const file of (res && res.tempFiles) || []) {
      const tempPath = file.tempFilePath;
      if (!tempPath) continue;
      // 显式带了非静态图后缀（gif/heic 等）直接跳过
      const rawExt = (String(tempPath).split('.').pop() || '').toLowerCase();
      if (/^[a-z0-9]{2,5}$/.test(rawExt) && STATIC_EXTS.indexOf(rawExt) === -1) {
        wx.showToast({ title: '仅支持 jpg / png / webp 静态图', icon: 'none' });
        continue;
      }
      let path = tempPath;
      let size = file.size || 0;
      if (size > STICKER_MAX_SIZE) {
        try {
          const compressed = await compressImage(path, 80);
          if (compressed) {
            path = compressed;
            size = await this.fileSizeOf(path);
          }
        } catch (e) { /* 压缩失败按原图大小判断 */ }
      }
      if (size > STICKER_MAX_SIZE) {
        wx.showToast({ title: '有图片超过 5MB，已跳过', icon: 'none' });
        continue;
      }
      const m = /\.([A-Za-z0-9]{2,5})$/.exec(path);
      const ext = m && STATIC_EXTS.indexOf(m[1].toLowerCase()) >= 0 ? m[1].toLowerCase() : 'jpg';
      added.push({ path, size, ext });
    }
    if (added.length) {
      this.setData({
        stickerPhotos: this.data.stickerPhotos.concat(added).slice(0, STICKER_MAX_COUNT),
      });
    }
  },

  removeSticker(e) {
    if (this.data.stickerUploading) return;
    const index = Number(e.currentTarget.dataset.index);
    const stickerPhotos = this.data.stickerPhotos.filter((_, i) => i !== index);
    this.setData({ stickerPhotos });
  },

  async uploadStickers() {
    if (this.data.stickerUploading) return;
    const list = this.data.stickerPhotos.slice();
    const catId = this.data.cat && this.data.cat._id;
    if (!list.length || !catId) return;
    this.setData({ stickerUploading: true });
    wx.showLoading({ title: '上传中...', mask: true });
    let ok = 0;
    let firstError = '';
    const failed = [];
    for (const item of list) {
      try {
        if (this.data.demoMode) {
          await new Promise(resolve => setTimeout(resolve, 300));
          ok++;
          continue;
        }
        const upRes = await uploadFile({
          filePath: item.path,
          cloudPath: '/sticker/' + catId + '/' + generateUUID() + '.' + item.ext,
        });
        if (!upRes || !upRes.fileUrl) throw new Error('上传失败，请重试');
        const addRes = await api.curdOp({
          operation: 'add',
          collection: 'sticker',
          data: { cat_id: catId, url: upRes.fileUrl, verified: false },
        });
        if (!addRes || addRes.ok === false || !addRes.insertedId) {
          throw new Error((addRes && addRes.errMsg) || '保存失败');
        }
        ok++;
      } catch (e) {
        console.error('[addPhoto] 表情包上传失败:', e);
        failed.push(item);
        if (!firstError) firstError = (e && (e.errMsg || e.message)) || '';
      }
    }
    wx.hideLoading();
    this.setData({ stickerUploading: false, stickerPhotos: failed });
    if (ok && !failed.length) {
      wx.showToast({ title: '已提交，审核通过后展示', icon: 'none' });
    } else if (ok) {
      wx.showModal({
        title: '部分上传失败',
        content: '成功 ' + ok + ' 张，失败 ' + failed.length + ' 张，可再点一次重传。',
        showCancel: false,
      });
    } else {
      wx.showModal({ title: '上传失败', content: firstError || '请稍后重试', showCancel: false });
    }
  },

  // ── 医疗记录：复用 medicalEditor 弹窗，保存后刷新摘要 ──
  loadMedicalSummary() {
    const catId = this.data.cat && this.data.cat._id;
    if (!catId || this.data.demoMode) return;
    api.medicalOp({ operation: 'list', cat_id: catId }).then(res => {
      if (res && res.result && Array.isArray(res.data)) {
        const list = sortMedicalRecords(res.data).map(formatMedicalRecord);
        this.setData({ medicalCount: list.length, latestMedical: list[0] || null });
      }
    }).catch(e => console.warn('[addPhoto] 医疗记录摘要加载失败', e));
  },

  openMedicalEditor() {
    const editor = this.selectComponent('#medicalEditor');
    if (editor) editor.open();
  },

  onMedicalSaved() {
    this.loadMedicalSummary();
  },

  // ── 猫际关系：复用 relationTab 组件（完整增删改），按钮触发它的新增流程 ──
  openAddRelation() {
    const tab = this.selectComponent('#relationTab');
    if (tab) tab.addRelation();
  },

  async chooseImg(e) {
    if (this.data.uploading) {
      wx.showToast({
        title: '正在上传中，请稍后',
        icon: 'none'
      });
      return;
    }

    var res = await wx.chooseMedia({
      count: config.chooseMediaCount,
      mediaType: ['image'],
      sizeType: ["compressed"],
      sourceType: ['album', 'camera'],
    })
    var photos = [];
    for (var file of res.tempFiles) {
      if (file.size > 512 * 1024) {
        file.path = await compressImage(file.tempFilePath, 30);
        console.log("compressed path:", file.path);
      } else {
        file.path = file.tempFilePath;
      }

      photos.push({
        file: file,
        shooting_date: this.data.set_all.shooting_date,
        pher: this.data.set_all.pher,
      });
    }
    this.setData({
      photos: this.data.photos.concat(photos),
    });
  },

  // 点击单个上传
  async uploadSingleClick(e) {
    if (this.data.uploading) {
      wx.showToast({
        title: '正在上传中，请稍后',
        icon: 'none'
      });
      return;
    }

    this.setData({ uploading: true });

    try {
      if (!isDemoMode()) {
        await requestNotice('verify');
      }
      wx.showLoading({
        title: config.text.add_photo.success_tip_title,
        mask: true,
      });

      const currentIndex = e.currentTarget.dataset.index;
      const photo = this.data.photos[currentIndex];

      if (photo.uploaded) {
        console.log("照片已上传，跳过");
        return;
      }

      const uploaded = await this.uploadImg(photo);
      if (!uploaded || uploaded.ok === false) throw new Error((uploaded && uploaded.errMsg) || '照片记录保存失败');

      photo.uploaded = true;

      this.data.photos = this.data.photos.filter((ph) => {
        return !ph.uploaded;
      });

      this.setData({ photos: this.data.photos });

      wx.hideLoading();
      wx.showModal({
        title: config.text.add_photo.success_tip_title,
        content: config.text.add_photo.success_tip_content,
        showCancel: false
      });
    } catch (error) {
      console.error('上传失败:', error);
      const last = this.jsData && this.jsData.lastUpload;
      wx.showModal({
        title: config.text.add_photo.upload_fail_title || '上传失败',
        content: await describePathError(error, last && last.cloudPath, last && last.campus),
        showCancel: false
      });
    } finally {
      wx.hideLoading();
      this.setData({ uploading: false });
    }
  },

  // 点击多个上传
  async uploadAllClick(e) {
    if (this.data.uploading) {
      wx.showToast({
        title: '正在上传中，请稍后',
        icon: 'none'
      });
      return;
    }

    const photos = [];
    for (const item of this.data.photos) {
      if (item.shooting_date && item.file.path && !item.uploaded) {
        photos.push(item);
      }
    }

    if (photos.length == 0) {
      wx.showModal({
        title: config.text.add_photo.unfinished_tip_title,
        content: config.text.add_photo.unfinished_tip_content,
        showCancel: false
      });
      return;
    }

    this.setData({ uploading: true });

    try {
      if (!isDemoMode()) {
        await requestNotice('verify');
      }

      for (let i = 0; i < photos.length; ++i) {
        if (photos[i].uploaded) continue;

        wx.showLoading({
          title: '正在上传(' + (i + 1) + '/' + photos.length + ')',
          mask: true,
        });

        const uploaded = await this.uploadImg(photos[i]);
        if (!uploaded || uploaded.ok === false) throw new Error((uploaded && uploaded.errMsg) || '照片记录保存失败');

        photos[i].uploaded = true;
      }

      this.data.photos = this.data.photos.filter((ph) => {
        return !ph.uploaded;
      });

      this.setData({ photos: this.data.photos });

      wx.hideLoading();
      wx.showModal({
        title: config.text.add_photo.success_tip_title,
        content: `成功上传 ${photos.length} 张照片`,
        showCancel: false
      });
    } catch (error) {
      console.error('批量上传失败:', error);
      // 已经成功的先摘掉，剩下的才是要重试的；不摘的话失败后列表原样还在，
      // 用户再点一次「全部上传」会看不出哪些传过了
      this.data.photos = this.data.photos.filter((ph) => !ph.uploaded);
      this.setData({ photos: this.data.photos });
      const last = this.jsData && this.jsData.lastUpload;
      wx.showModal({
        title: '上传失败',
        content: await describePathError(error, last && last.cloudPath, last && last.campus),
        showCancel: false
      });
    } finally {
      // 以前失败路径不关 loading，遮罩会一直挂在页面上
      wx.hideLoading();
      this.setData({ uploading: false });
    }
  },

  // 待审照片堆积到阈值就提醒管理员。阈值、收件人、节流全在云函数里判断：
  // 订阅消息不允许普通用户发给别人，客户端自己发必然被拒（这条以前就是这样，静默失败）
  async ifSendNotifyVeriftMsg() {
    try {
      await api.notifyManagers('photo');
    } catch (e) {
      console.log('通知检查跳过:', e.message);
    }
  },

  // 把校区名对齐到云端白名单：同名校区直接用，对不上就退回「其它」（没有就用第一项）。
  // 白名单整个模块只查一次，缓存在 jsData 里。
  async ensureCampus(rawCampus) {
    this.jsData = this.jsData || {};
    const name = String(rawCampus || '').replace(/[\\/\s]+/g, '');
    if (!name) return '其它';
    if (!this.jsData.campusList) {
      try {
        const r = await app.cloud.db.collection('setting').findOne({ _id: 'filter' });
        const cs = r && r.result && r.result.campuses;
        this.jsData.campusList = Array.isArray(cs) ? cs : [];
      } catch (e) {
        this.jsData.campusList = [];
      }
    }
    const list = this.jsData.campusList;
    if (!list.length || list.indexOf(name) >= 0) return name;
    const fallback = list.indexOf('其它') >= 0 ? '其它' : list[0];
    console.warn('[addPhoto] 校区「' + name + '」不在白名单 [' + list.join(',') + '] 里，本次改用「' + fallback + '」');
    return fallback;
  },

  async uploadImg(photo) {
    if (photo.uploaded) {
      console.log("照片已上传，跳过");
      return { ok: true };
    }

    const cat = this.data.cat || {};
    const tempFilePath = photo.file.path;
    const ext = pickExt(tempFilePath);
    // 校区目录必须是云端白名单（setting.filter.campuses）里的名字，否则 getURL 直接拒：
    // 「forbidden: upload path」。猫身上的 campus 可能是历史值或白名单改过名，
    // 这里拉一次白名单核对，对不上就退回「其它」—— 目录只是归类，记录的地址才是真的。
    const campus = await this.ensureCampus(cat.campus);

    // user_id 为 undefined 时记录会变成无主，宁可在这里拦住
    const userId = this.data.user && this.data.user._id;
    if (!isDemoMode() && !userId) {
      throw tagStage('检查登录态', { errMsg: '没拿到用户信息，请退出这一页重新进入' });
    }

    let upRes;
    if (isDemoMode()) {
      // Demo 模式：模拟上传延迟
      await new Promise(resolve => setTimeout(resolve, 800));
      upRes = {
        fileUrl: tempFilePath,
        fileId: 'demo-file-' + Date.now(),
      };
      console.log("Demo 上传模拟:", upRes);
    } else {
      const opts = {
        filePath: tempFilePath,
        cloudPath: '/' + campus + '/' + generateUUID() + '.' + ext,
      };
      // 路径拼错是这类失败里最常见的一种，把原始临时路径一起打出来，devtools 一眼能看见
      console.log('[addPhoto] 上传', opts.cloudPath, '| size', photo.file && photo.file.size, '| tmp', tempFilePath);
      // 失败时弹窗要用，不进 data（没必要为一行字符串触发渲染）
      this.jsData = this.jsData || {};
      this.jsData.lastUpload = { cloudPath: opts.cloudPath, campus };
      try {
        upRes = await uploadFile(opts);
      } catch (e) {
        // 移动端上传失败最常见的原因是网络抖动；预签名 30 分钟内都有效，
        // 同一个 key 重传是幂等的。403 是政策/密钥问题，重试没有意义。
        if (!e || e.statusCode !== 403) {
          await new Promise(r => setTimeout(r, 600));
          try {
            upRes = await uploadFile(opts);
          } catch (e2) {
            throw tagStage('上传到图床', e2);
          }
        } else {
          throw tagStage('上传到图床', e);
        }
      }
      console.log("上传图片:", upRes);
    }

    if (!upRes || !upRes.fileUrl) {
      throw tagStage('上传到图床', { errMsg: '上传成功但没有拿到文件地址' });
    }

    const params = {
      cat_id: cat._id,
      photo_id: upRes.fileUrl,
      photo_file_id: upRes.fileId,
      user_id: userId,
      verified: false,
      shooting_date: photo.shooting_date,
      photographer: photo.pher
    };

    if (isDemoMode()) {
      console.log("Demo 模式 - 模拟保存记录:", params);
      return { ok: true, id: 'demo-record-' + Date.now() };
    }

    let dbAddRes;
    try {
      dbAddRes = await api.curdOp({
        operation: "add",
        collection: "photo",
        data: params
      });
    } catch (e) {
      throw tagStage('写入照片记录', e);
    }
    console.log("curdOp(add-photo) result:", dbAddRes);

    // 云函数约定「不 throw，错误统一返回 {ok:false, errMsg}」，这里翻成带阶段的异常
    if (dbAddRes && dbAddRes.ok === false) {
      throw tagStage('写入照片记录', { errMsg: dbAddRes.errMsg || '记录保存失败' });
    }

    return dbAddRes;
  },

  pickDate(e) {
    console.log(e);
    const index = e.currentTarget.dataset.index;
    this.setData({
      ["photos[" + index + "].shooting_date"]: e.detail.value
    });
  },

  inputPher(e) {
    const index = e.currentTarget.dataset.index;
    this.setData({
      ["photos[" + index + "].pher"]: e.detail.value
    })
  },

  setAllDate(e) {
    const value = e.detail.value;
    var photos = this.data.photos;
    for (var ph of photos) {
      ph.shooting_date = value;
    }
    this.setData({
      "set_all.shooting_date": value,
      photos: photos,
    });
  },

  setAllPher(e) {
    const photographer = e.detail.value;
    var photos = this.data.photos;
    for (var ph of photos) {
      ph.pher = photographer;
    }
    this.setData({
      "set_all.pher": photographer,
      photos: photos,
    });
  },

  removeOne(e) {
    if (this.data.uploading) {
      wx.showToast({
        title: '正在上传中，不能移除',
        icon: 'none'
      });
      return;
    }

    const index = e.currentTarget.dataset.index;
    const photos = this.data.photos;
    const new_photos = photos.filter((ph, ind, arr) => {
      return index != ind;
    });
    this.setData({
      photos: new_photos
    });
  },

  goBackIndex(e) {
    wx.switchTab({
      url: '/pages/genealogy/genealogy',
    });
  },

  getUInfo: function () {
    this.setData({
      showEdit: true
    });
  },

  closeEdit: function () {
    this.setData({
      showEdit: false
    });
  },
})
