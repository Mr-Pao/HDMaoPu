import {
  text as text_cfg,
  cat_status_adopt
} from "../../../../config";
import {
  randomInt
} from "../../../../utils/utils";
import {
  loadFilter,
  getGlobalSettings
} from "../../../../utils/page";
import {
  checkCanAds
} from "../../../../utils/user";

import drawUtils from "../../../../utils/draw";
import { signPhotoUrls } from "../../../../utils/cat";

const share_text = text_cfg.app_name + ' - ' + text_cfg.recognize.share_tip;
const app = getApp();

// 一次识别最多展示几只候选
const MAX_DISPLAY = 5;
// 云函数中转 MeowID 首次推理冷启动可能很慢，前端等待超时设到 125s
// （unionOp 云函数 timeout 已放宽到 120s，见 cloudbaserc.json）
const RECOGNIZE_TIMEOUT = 125 * 1000;
// 平台偶发连接重置，重试一次能把成功率拉回来不少
const MAX_UPLOAD_ATTEMPTS = 2;

Page({

  /**
   * 页面的初始数据
   */
  data: {
    cameraAuth: false,
    devicePosition: 'back', // 前置/后置摄像头
    // 用户选择的照片的本地临时路径，直接喂给 <image> 预览。
    // 早期版本把整张原图转 base64 塞进 data 当 background-image，
    // 真机拍照单张 2~4MB，base64 后 3~5MB，远超 setData 的 1MB 上限，
    // setData 失败会中断回调，后面的 recognizePhoto() 根本没执行——
    // 表现就是「点了拍照完全没反应」。这里不再存 base64。
    photoPath: null,
    campusList: ['所有校区'],
    campusIndex: 0,
    campusIndexOld: 0,
    lastFilterType: '',
    colourIndexOld: 0,
    colourList: ['所有花色'],
    colourIndex: 0,
    catList: [], // 展示的猫猫列表
    showResultBox: false, // 结果区的显隐
    // 识别中：卡内显示进度条 + 候选骨架，替代原来盖住整屏的 loading 遮罩。
    // 识别要等好几秒，遮罩下面既看不见在干什么，也没法重新取景。
    recognizing: false,
    scanStage: '', // 当前阶段的提示文案（处理照片 / 比对 / 猫谱核对）
    resultTitle: '', // 结果区标题（认出来 / 没认出来 / 没猫）
    showNoCatIcon: false, // 没检测到猫时显示提示图标
    showAdBox: true, // 展示banner广告
    canAds: false, // 广告位是否对当前用户开放（审核期整体收起）
    ad: {},
    text_cfg: text_cfg,
    // 自绘导航栏：胶囊尺寸机型各异，只能在 JS 里读，算好挂成 CSS 变量
    navVars: '',
    navScrolled: false, // 滚起来后给导航栏淡入磨砂材质

    // 领养状态
    adopt_desc: cat_status_adopt,
  },

  jsData: {
    canvasSideLen: 720,
    // 最后一次接口返回的原始信息（用于区分「没检测到猫」和「没认出来」）
    lastSearch: null,
    // 接口返回的候选猫猫（已查过本地 cat 集合），展示的结果为在此基础上筛选。
    recognizeResults: [],
    // 每次识别/重置递增，旧请求不得覆盖新照片或新筛选结果。
    requestGeneration: 0,
    // 当前是否有 loading 弹层（wx.showLoading/wx.showToast 共用同一层，
    // 必须自己记状态，否则 hideLoading 会把刚弹出的 toast 一起关掉）。
    loading: false,
  },

  async onLoad() {
    // 页面顶层的 jsData 是复杂对象，新版基础库实例化时可能把它丢掉，
    // 这里在 onLoad 时兜底补回，避免后续写 this.jsData 抛 TypeError。
    if (!this.jsData) {
      this.jsData = {
        canvasSideLen: 720,
        lastSearch: null,
        recognizeResults: [],
        requestGeneration: 0,
        loading: false
      };
    }
    // 老实例残留（onLoad 兜底走的旧对象）也补齐字段，避免 undefined 判断出错
    if (typeof this.jsData.loading !== 'boolean') this.jsData.loading = false;

    this.initNavMetrics();

    // 筛选配置读不到（首次无缓存又碰上网络抖动）也要继续：用空列表兜底，
    // 后面的 checkAuth 相机授权检查不能因为这里抛错被跳过
    let res = {};
    try {
      res = (await loadFilter()) || {};
    } catch (e) {
      console.warn('读取筛选配置失败，按空列表继续:', e);
    }
    this.setData({
      campusList: ['所有校区'].concat(res.campuses || []),
      colourList: ['所有花色'].concat(res.colour || [])
    })

    this.checkAuth();

    // 设置广告ID（审核期关掉广告位就整个不加载，banner 也不会出现）
    const canAds = await checkCanAds();
    const ads = canAds ? (await getGlobalSettings('ads') || {}) : {};
    this.setData({
      canAds,
      ad: {
        banner: ads.recognize_banner
      },
    })
  },

  onShow() {
    // 自绘导航栏：状态栏文字固定深色。别的页面（如猫猫详情）会临时改成白字，
    // 部分真机会带到后面的页面，这里每次显示都纠回来。
    wx.setNavigationBarColor({
      frontColor: '#000000',
      backgroundColor: '#f7f6f4',
      animation: { duration: 0 },
    });
    // 从聊天素材打开时自动识别（scene 1173）
    this.recognizeChatImage();
  },

  // 胶囊位置因机型而异，只能运行时读；算好后以 CSS 变量挂到根节点，供导航栏和占位使用。
  // --nav-bottom：胶囊那一行的底边（px），大标题从这儿往下排，不会压到返回键
  // --nav-h：整条导航栏高度 = 胶囊行 + 标题块（kicker 18rpx + 间距 6 + 标题 56rpx + 底留白 24rpx）
  initNavMetrics() {
    const win = wx.getWindowInfo();
    const capsule = wx.getMenuButtonBoundingClientRect();
    const statusBar = win.statusBarHeight || 20;
    const platform = (wx.getDeviceInfo ? wx.getDeviceInfo() : wx.getSystemInfoSync()).platform;
    const rowHeight = platform === 'android' ? 48 : 44;
    const navBottom = Math.max(statusBar + rowHeight, capsule.bottom + (capsule.top - statusBar));
    const titleBlock = Math.round(104 * win.windowWidth / 750); // rpx → px
    this.setData({
      navVars: `--cap-top: ${capsule.top}px; --cap-h: ${capsule.height}px; --nav-bottom: ${navBottom}px; --nav-h: ${navBottom + titleBlock}px;`,
    });
  },

  // 页面整页滚动：越过 2px 就算滚起来了，只在跨阈值时 setData
  onPageScroll(e) {
    const scrolled = (e.scrollTop || 0) > 2;
    if (scrolled !== this.data.navScrolled) this.setData({ navScrolled: scrolled });
  },

  navBack() {
    // 从分享卡片 / 聊天素材直接进来时没有上一页，回首页
    if (getCurrentPages().length > 1) wx.navigateBack();
    else wx.switchTab({ url: '/pages/genealogy/genealogy' });
  },

  recognizeChatImage() {
    var launchOptions = wx.getEnterOptionsSync();
    console.log("lanOpt:", launchOptions);
    if (launchOptions.scene !== 1173) {
      return;
    }
    var materials = launchOptions.forwardMaterials;
    if (!materials || !materials.length || !materials[0].path) {
      return;
    }
    var chatImage = materials[0].path;
    if (this.data.photoPath === chatImage) {
      // 已经识别了
      return;
    }
    try {
      // 只校验文件可读，不再整张转 base64 塞进 data（见 data.photoPath 注释）
      wx.getFileSystemManager().accessSync(chatImage);
    } catch (err) {
      this.toastTip(text_cfg.recognize.network_tip);
      return;
    }
    this.reset();
    //从聊天素材打开，识别素材图片
    this.setData({
      photoPath: chatImage,
    });
    this.recognizePhoto();
  },

  async checkAuth() {
    let setting = await wx.getSetting();
    console.log('auth setting:', setting.authSetting);
    this.setData({
      cameraAuth: setting.authSetting['scope.camera'] || false
    });
  },

  async reqCamAuth() {
    try {
      let setting = await wx.getSetting();
      if (setting.authSetting['scope.camera'] === false) {
        // 拒绝过授权，这时无法弹窗唤起授权，只能跳转到设置页面
        await wx.openSetting();
      } else {
        // 未申请过，唤起弹窗授权
        await wx.authorize({
          scope: 'scope.camera'
        });
      }
    } catch (err) {
      // 用户点了拒绝 / 关闭了设置页：保持在页面上，可以点「从相册选择」继续
      console.log('reqCamAuth:', err && err.errMsg);
    }
    this.checkAuth(); // 重新检查授权情况
  },

  takePhoto() {
    if (!this.data.cameraAuth) {
      // 快门按钮在未授权时不再 disabled（点了没任何反馈最容易被当成「功能坏了」），
      // 优先引导用户去开权限。
      this.toastTip(text_cfg.recognize.camera_auth_tip);
      this.reqCamAuth();
      return;
    }
    const that = this;
    const ctx = wx.createCameraContext();
    ctx.takePhoto({
      quality: 'high',
      success: (res) => {
        if (!res || !res.tempImagePath) {
          that.toastTip(text_cfg.recognize.photo_fail_tip);
          return;
        }
        that.setData({
          photoPath: res.tempImagePath,
        });
        that.recognizePhoto();
      },
      fail: (err) => {
        // 相机未 bindinitdone / 被其他页面占用 / 无摄像头权限，都可能失败。
        // 原来没有 fail 回调，失败时页面毫无动静。
        console.warn('takePhoto fail:', err);
        const errMsg = (err && err.errMsg) || '';
        if (errMsg.indexOf('auth') !== -1 || errMsg.indexOf('permission') !== -1) {
          that.toastTip(text_cfg.recognize.camera_auth_tip);
          that.checkAuth();
          return;
        }
        that.toastTip(text_cfg.recognize.photo_fail_tip);
      }
    });
  },

  // wx.showLoading 与 wx.showToast 是同一个弹层：
  // 弹 toast 后再 hideLoading 会把 toast 一起关掉，用户看到的就是「什么都没发生」。
  // 所有 loading 都走这两个方法，并在 toastTip 里先收 loading。
  showLoading(title) {
    if (!this.jsData) return;
    this.jsData.loading = true;
    wx.showLoading({ title: title || '加载中...', mask: true });
  },

  hideLoading() {
    if (!this.jsData || !this.jsData.loading) return;
    this.jsData.loading = false;
    wx.hideLoading();
  },

  toastTip(title, duration) {
    if (!title) title = text_cfg.recognize.network_tip;
    this.hideLoading();
    // 原生检查里 wx.showToast 的 icon 只允许 success/error/loading/none
    setTimeout(() => {
      wx.showToast({
        icon: 'none',
        title: title,
        duration: duration || 2500,
        mask: true
      });
    }, 30);
  },

  // 把 MeowID 的响应统一成候选数组。
  // 单猫时后端可能直接返回扁平对象（没有 candidates 包裹），这里一并兼容。
  extractCandidates(resp) {
    if (!resp) return [];
    if (Array.isArray(resp.candidates)) {
      return resp.candidates;
    }
    return [resp];
  },

  async recognizePhoto() {
    const generation = ++this.jsData.requestGeneration;
    const isCurrent = () => generation === this.jsData.requestGeneration;
    // 不走 wx.showLoading：那层遮罩会盖住整页，用户在等待中既看不到进度、
    // 也没法退回重拍。进度交给 #scanBox 的卡内状态（见 wxml）。
    this.setData({
      recognizing: true,
      scanStage: text_cfg.recognize.scan_compress_tip,
    });

    try {
      let compressPhotoPath;
      try {
        compressPhotoPath = await this.compressPhoto();
      } catch (err) {
        console.warn('compressPhoto fail:', err);
        if (isCurrent()) {
          const isDev = __wxConfig.envVersion !== 'release';
          const reason = err && (err.errMsg || err.message);
          this.toastTip(isDev && reason
            ? text_cfg.recognize.compress_fail_tip + '（' + reason + '）'
            : text_cfg.recognize.compress_fail_tip);
        }
        return;
      }
      if (!isCurrent()) return;
      // 照片处理完了，接下来是最大的一段时间：等 MeowID 推理
      this.setData({ scanStage: text_cfg.recognize.scan_compare_tip });

      // MeowID 平台冷启动较慢，网络/5xx 失败重试一次；4xx 不重试。
      let lastErr = null;
      for (let attempt = 1; attempt <= MAX_UPLOAD_ATTEMPTS && isCurrent(); attempt++) {
        let resp;
        try {
          resp = await this.callRecognizeCat(compressPhotoPath);
        } catch (err) {
          lastErr = err;
          continue;
        }
        if (!isCurrent()) return;

        if (!resp || resp.ok === false) {
          const errMsg = (resp && resp.errMsg) || '';
          if (errMsg.indexOf('未配置') !== -1) {
            this.toastTip(text_cfg.recognize.no_config_tip);
            return;
          }
          if (errMsg.indexOf('too large') !== -1) {
            this.toastTip(text_cfg.recognize.too_large_tip);
            return;
          }
          lastErr = { errMsg };
          continue;
        }

        const statusCode = resp.statusCode;
        const body = resp.body;
        if (statusCode == 200 && body) {
          // 推理结果拿到了，剩下的是在猫谱里按 cat_id 逐只核对、取照片
          if (isCurrent()) this.setData({ scanStage: text_cfg.recognize.scan_check_tip });
          await this.loadRecognizeResult(body, generation);
          return;
        }
        if (statusCode != 200 && statusCode < 500) {
          this.toastTip(this.describeError(statusCode, body), 3500);
          wx.reportMonitor('recognizeCatPhotoError', 1);
          return;
        }
        lastErr = { errMsg: 'HTTP ' + statusCode };
      }
      if (!isCurrent()) return;

      const errMsg = (lastErr && lastErr.errMsg) || '';
      const isDev = __wxConfig.envVersion !== 'release';
      const tip = isDev && errMsg
        ? text_cfg.recognize.network_tip + '（' + errMsg + '）'
        : text_cfg.recognize.network_tip;
      this.toastTip(tip, isDev ? 6000 : 2500);
      wx.reportMonitor('recognizeCatPhotoError', 1);
    } catch (err) {
      if (isCurrent()) this.toastTip(text_cfg.recognize.network_tip);
    } finally {
      if (isCurrent()) {
        this.hideLoading();
        // 正常出结果的情况已经由 applyFilterAndShow 一起收掉了（同一次 setData，
        // 免得先收进度条、半秒后才出结果，中间闪一下空白）。这里兜住报错分支。
        if (this.data.recognizing) this.setData({ recognizing: false });
      }
    }
  },

  // 把压缩后的照片转 base64，交给云函数 recognizeCat 中转调 MeowID。
  // apiKey 只存在于云函数环境变量，前端不再接触。
  async callRecognizeCat(filePath) {
    const imageBase64 = wx.getFileSystemManager().readFileSync(filePath, 'base64');
    const transport = app.cloud.transport;
    const oldTimeout = transport.timeoutOption;
    // 识猫是长耗时调用，临时调大 SDK 超时，结束后恢复
    transport.setTimeout(RECOGNIZE_TIMEOUT);
    try {
      return (await app.cloud.function.invoke('unionOp', {
        unionAction: 'recognizeCat',
        imageBase64,
      })).result;
    } finally {
      transport.setTimeout(oldTimeout);
    }
  },

  // 把接口错误翻译成人话
  describeError(statusCode, body) {
    const detail = body && body.detail;
    const code = (detail && detail.code) || (body && body.code) || '';
    if (code === 'project_mismatch') {
      return text_cfg.recognize.project_mismatch_tip;
    }
    if (code === 'invalid_api_key') {
      return text_cfg.recognize.key_invalid_tip;
    }
    if (code === 'AUTH_SESSION_EXPIRED') {
      return text_cfg.recognize.key_expired_tip;
    }
    if (detail && typeof detail === 'object' && detail.message) {
      return detail.message;
    }
    if (typeof detail === 'string' && detail) {
      return detail;
    }
    if (statusCode === 413) {
      return text_cfg.recognize.too_large_tip;
    }
    if (statusCode === 429) {
      return text_cfg.recognize.rate_limit_tip;
    }
    return text_cfg.recognize.network_tip;
  },

  async compressPhoto() {
    // 获取图像宽高信息
    const photoInfo = await wx.getImageInfo({
      src: this.data.photoPath,
    });
    console.log('photo info:', photoInfo);
    // 使用canvas方法压缩图片
    const { canvasSideLen } = this.jsData;
    const drawRate = Math.max(photoInfo.width, photoInfo.height) / canvasSideLen; // 计算缩放比
    const drawWidth = Math.round(photoInfo.width / drawRate);
    const drawHeight = Math.round(photoInfo.height / drawRate);
    if (!this.jsData.ctx) {
      const { ctx, canvas } = await drawUtils.initCanvas('#canvasForCompress');
      this.jsData.ctx = ctx;
      this.jsData.canvas = canvas;
    }
    const { ctx, canvas } = this.jsData;
    await drawUtils.drawImage(ctx, canvas, photoInfo.path, 0, 0, drawWidth, drawHeight);

    const compressPhotoPath = await drawUtils.getTempPath(ctx, canvas, {
      width: drawWidth,
      height: drawHeight,
      destWidth: drawWidth,
      destHeight: drawHeight,
      fileType: 'jpg'
    });

    return compressPhotoPath;
  },

  async loadRecognizeResult(resp, generation) {
    if (generation !== this.jsData.requestGeneration) return;
    const candidates = this.extractCandidates(resp);
    const faceDetected = candidates.some(c => c && c.face_detected);
    this.jsData.lastSearch = {
      faceDetected: faceDetected,
      unknown: candidates.some(c => c && c.unknown),
    };

    // 拍平所有候选的 matches，按相似度从高到低排
    let matches = [];
    for (const candidate of candidates) {
      if (candidate && Array.isArray(candidate.matches)) {
        matches = matches.concat(candidate.matches);
      }
    }
    matches.sort((a, b) => (b.score || 0) - (a.score || 0));
    // 同一只猫只保留最高分那一条
    const seen = {};
    matches = matches.filter(m => {
      if (!m || !m.cat_id || seen[m.cat_id]) return false;
      seen[m.cat_id] = true;
      return true;
    });

    // 并行查本地猫谱，查不到的（本地没注册这只猫）直接丢掉
    const cats = await Promise.all(matches.map(m => this.getCatInfo(m).catch(() => null)));
    if (generation !== this.jsData.requestGeneration) return;
    this.jsData.recognizeResults = cats.filter(c => !!c);

    // silent：识别流程里已经有卡内进度了，这里再弹一次「筛选中...」
    // 会在结果出现前闪一层全屏遮罩
    await this.applyFilterAndShow(generation, { silent: true });
  },

  catFilter(res) {
    //点击筛选picker
    var type = res.currentTarget.dataset.type;
    // picker 返回的是字符串，统一转成数字，避免筛选与回滚时索引类型不一致
    var value = parseInt(res.detail.value, 10);
    if (isNaN(value) || value < 0) {
      value = this.data[type + 'Index'];
    }
    this.jsData.requestGeneration++;
    this.setData({
      [type + 'IndexOld']: this.data[type + 'Index'],
      lastFilterType: type,
      [type + 'Index']: value
    })
    this.applyFilterAndShow();
  },

  // 按位置/花色筛选，生成展示列表（直接用接口给的相似度，不再做 softmax）
  filterCatList() {
    const choseCampus = this.data.campusList[this.data.campusIndex];
    const choseColour = this.data.colourList[this.data.colourIndex];
    return this.jsData.recognizeResults.filter(cat => {
      const campusOk = choseCampus === '所有校区' || cat.campus === choseCampus;
      const colourOk = choseColour === '所有花色' || cat.colour === choseColour;
      return campusOk && colourOk;
    });
  },

  async applyFilterAndShow(generation = this.jsData.requestGeneration, options = {}) {
    const isCurrent = () => generation === this.jsData.requestGeneration;
    // 用户手动换筛选条件时要给个「在筛」的反馈；识别流程内部调用则不用（卡内已有进度）
    if (!options.silent) this.showLoading('筛选中...');
    try {
      const filtered = this.filterCatList();
      const lastSearch = this.jsData.lastSearch || {};

      if (filtered.length === 0) {
        // 筛选没结果时回滚选项；识别本身没结果是正常情况，不回滚。
        if (this.jsData.recognizeResults.length > 0 && this.data.lastFilterType) {
          this.setData({
            [this.data.lastFilterType + 'Index']: this.data[this.data.lastFilterType + "IndexOld"]
          });
          this.toastTip('找不到这样的猫猫，试试换个选项吧', 2000);
          return false;
        }
        this.setData({
          catList: [],
          showNoCatIcon: !lastSearch.faceDetected,
          resultTitle: lastSearch.faceDetected ? text_cfg.recognize.unrecognized_tip : '',
          showResultBox: true,
          // 和 showResultBox 放在同一次 setData：分两次收会先闪一下空白
          recognizing: false,
        });
        return false;
      }

      const displayList = [];
      for (let index = 0; index < filtered.length && index < MAX_DISPLAY; index++) {
        const catInfo = filtered[index];
        try {
          catInfo.photo = await this.getCatPhoto(catInfo);
        } catch (err) {
          catInfo.photo = null;
        }
        if (!isCurrent()) return false;
        // 横滑卡太窄，放不下 catStatus 那排胶囊，压成一行「公 · 已绝育」提前算好
        catInfo.meta = this.cardMeta(catInfo);
        displayList.push(catInfo);
      }

      this.setData({
        catList: displayList,
        showNoCatIcon: false,
        resultTitle: displayList.length === 1
          ? text_cfg.recognize.single_cat_rec_tip
          : text_cfg.recognize.multi_cat_rec_tip,
        showResultBox: true,
        recognizing: false,
      });
      return true;
    } catch (err) {
      if (isCurrent()) this.toastTip(text_cfg.recognize.network_tip);
      return false;
    } finally {
      if (isCurrent()) this.hideLoading();
    }
  },

  // 候选卡的副标题：卡只有 300rpx 宽，塞不下 catStatus 那排胶囊标签，
  // 压成一行「公 · 已绝育」。措辞仍从 config 取，不在模板里硬编码。
  cardMeta(cat) {
    const parts = [];
    if (cat.adopt === 1 || cat.adopt === 2) {
      const adopt = this.data.adopt_desc && this.data.adopt_desc[cat.adopt];
      if (adopt) parts.push(adopt);
    }
    if (cat.gender) parts.push(cat.gender);
    if (cat.sterilized === true) parts.push(text_cfg.detail_cat.sterilized_true);
    else if (cat.sterilized === false) parts.push(text_cfg.detail_cat.sterilized_false);
    if (cat.missing) parts.push(text_cfg.genealogy.missing_tip);
    else if (cat.to_star) parts.push(text_cfg.genealogy.to_star_tip);
    return parts.join(' · ');
  },

  // MeowID 的 cat_id 是建档时服务端生成的，猫谱本地主键是 _id。
  // 优先用 cat 集合的 meowid_id 对上，其次兼容「直接把 _id 当 cat_id 注册」，
  // 最后按猫名兜底（手工在控制台建的同名猫）。
  async getCatInfo(match) {
    let catInfo = null;
    if (match.cat_id) {
      const { result: byMeowid } = await app.cloud.db.collection('cat').findOne({ meowid_id: match.cat_id });
      catInfo = byMeowid;
      if (!catInfo) {
        const { result: byId } = await app.cloud.db.collection('cat').findOne({ _id: match.cat_id });
        catInfo = byId;
      }
    }
    if (!catInfo && match.cat_name) {
      const { result: byName } = await app.cloud.db.collection('cat').findOne({ name: match.cat_name });
      catInfo = byName;
    }
    if (!catInfo) {
      return null;
    }
    // 直接用接口返回的相似度（0-1），页面上用 prob 展示
    catInfo.prob = match.score;
    catInfo.support = match.support;
    return catInfo;
  },

  async getCatPhoto(catInfo) {
    // 优先从精选照片里随机挑一张
    const best = await this.queryOnePhoto({
      cat_id: catInfo._id,
      verified: true,
      best: true
    }, catInfo.photo_count_best);
    if (best) return best;
    // 没有精选图就退而求其次，随便拿一张过审的
    return await this.queryOnePhoto({
      cat_id: catInfo._id,
      verified: true
    }, catInfo.photo_count_total);
  },

  async queryOnePhoto(query, count) {
    const total = Math.max(1, parseInt(count, 10) || 1);
    const index = randomInt(0, total);
    const { result: photo } = await app.cloud.db.collection('photo').findOne(query, { skip: index });
    if (photo) return await signPhotoUrls(photo);
    // skip 越界（计数不准）时退回第一条
    const { result: fallback } = await app.cloud.db.collection('photo').findOne(query);
    return fallback ? await signPhotoUrls(fallback) : null;
  },

  async choosePhoto() {
    let res;
    try {
      res = await wx.chooseMedia({
        count: 1,
        mediaType: ['image'],
        sizeType: ["compressed"],
        sourceType: ['album'],
      });
    } catch (err) {
      // 用户取消选择会 reject（errMsg 含 cancel），属于正常操作，不提示
      console.log('chooseMedia:', err && err.errMsg);
      return;
    }

    if (!res || !res.tempFiles || !res.tempFiles.length) return;
    const filePath = res.tempFiles[0].tempFilePath;
    this.setData({ photoPath: filePath });
    this.recognizePhoto();
  },

  onUnload() {
    this.jsData.requestGeneration++;
    this.hideLoading();
  },

  reset() {
    this.jsData.requestGeneration++;
    this.hideLoading();
    this.jsData.recognizeResults = [];
    this.jsData.lastSearch = null;
    this.setData({
      photoPath: null,
      catList: [],
      showResultBox: false,
      // 识别途中点重拍：进度块要一起收掉，否则会留在新取景框下面
      recognizing: false,
      scanStage: '',
      resultTitle: '',
      showNoCatIcon: false,
      campusIndex: 0,
      colourIndex: 0
    });
  },

  reverseCamera() {
    if (!this.data.cameraAuth) {
      return;
    }
    if (this.data.devicePosition === 'front') {
      this.setData({
        devicePosition: 'back'
      });
    } else {
      this.setData({
        devicePosition: 'front'
      });
    }
  },

  savePhoto() {
    wx.saveImageToPhotosAlbum({
      filePath: this.data.photoPath,
      success() {
        wx.showToast({
          title: '保存成功',
          icon: 'success',
        });
      }
    })
  },

  tapCatCard(e) {
    const catId = e.currentTarget.dataset.catId;
    wx.navigateTo({
      url: '/pages/genealogy/detailCat/detailCat?cat_id=' + catId,
    });
  },

  // 结果里都没有这只猫 → 带着这张照片去填新猫表，省得用户再选一次图。
  // addCat 收到 photo 只是塞进照片位，不会自动再跑一次识猫（刚在这儿比过了）。
  tapReportNewCat() {
    const photo = this.data.photoPath;
    const base = '/pages/genealogy/addCat/addCat';
    wx.navigateTo({
      url: photo ? base + '?photo=' + encodeURIComponent(photo) : base,
    });
  },

  tapPreview(e) {
    if (!this.data.photoPath) {
      return;
    }
    wx.previewImage({
      urls: [this.data.photoPath],
    });
  },

  onShareAppMessage() {
    return {
      title: share_text,
      imageUrl: '/pages/packageA/pages/images/recognize/share_cover.jpg'
    };
  },
  onShareTimeline: function () {
    return {
      title: share_text,
      imageUrl: '/pages/packageA/pages/images/recognize/share_cover.jpg'
    };
  },

  adLoad() {
    console.log('Banner 广告加载成功')
    this.setData({
      showAdBox: true
    });
  },
  adError(err) {
    console.log('Banner 广告加载失败', err)
    this.setData({
      showAdBox: false
    });
  },
  adClose() {
    console.log('Banner 广告关闭')
    this.setData({
      showAdBox: false
    });
  }

})
