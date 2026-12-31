import {
  shuffle,
  regReplace,
  getDeltaHours,
  sleep,
  formatShortDate
} from "../../utils/utils";
import {
  getAvatar,
  getCatBrief,
  catIdsOf,
  getVisitedDate
} from "../../utils/cat";
import cache from "../../utils/cache";
import config from "../../config";
import { loadFilter, getGlobalSettings, showTab, tabBarOnScroll, setTabBarCollapsed } from "../../utils/page";
import { isManagerAsync, checkCanShowNews, isAuditModeOn } from "../../utils/user";
import { signCosUrl } from "../../utils/common";
import { gte } from "../../utils/dateQuery";
import hotScore from "../../utils/hotScore";

const tipInterval = 24; // 提示间隔时间 hours
const share_text = config.text.app_name + ' - ' + config.text.genealogy.share_tip;
const SHARE_IMAGE = "/pages/public/images/share/share-cover.jpg";
const app = getApp();

// 首页默认排序：还是「随机推荐」（随机起点环绕分页，保证曝光公平），
// 只是把「有新照片」的猫置顶 —— 具体见 findDefaultPage。
const DEFAULT_SORT = { mphoto: -1, popularity: -1, _id: 1 };
// 能直接交给数据库排的几档。热力值含时间衰减，数据库排不了表达式，走本地算序
// （见 getPopOrder）；便利贴数有 comment_count，照片数有 photo_count_total。
const SORT_SPECS = {
  newphoto: DEFAULT_SORT,
  photos: { photo_count_total: -1 },
  create_time: { create_time: -1 },
};

// 「新照片」窗口 7 天。卡片上的「新照片」标签和置顶共用 isNewPhotoCat 一个判定，
// 避免出现「有标签却没置顶」或「置顶了却没标签」。
const NEW_PHOTO_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
// 置顶上限：新照片攒到几十只时全置顶就失去意义了，只取最近的这些
const PINNED_MAX = 30;
// 首页 count / 置顶表的短时内存缓存（5 分钟）：下拉刷新、照片变动或条件变化时失效
const STATS_CACHE_TTL = 5 * 60 * 1000;
// 首屏缓存的指针键：指向最近一次落盘的默认列表，冷启动 onLoad 时无需等筛选配置就能同步恢复
const HOME_CACHE_POINTER = 'catlist:home';

// 是不是「用户还没看过的新照片」：mphoto 在窗口内，且本地记录的访问时间早于它。
// 看过（进过详情页，detailCat 的 onLoad 会 setVisitedDate）就不再算新，
// 所以这个判定是「每台设备各自算各的」，不能交给数据库。
function isNewPhotoCat(cat) {
  if (!cat || !cat.mphoto) return false;
  const modified = new Date(cat.mphoto).getTime();
  if (!Number.isFinite(modified)) return false;
  if (Date.now() - modified > NEW_PHOTO_DAYS * DAY_MS) return false;
  const visited = getVisitedDate(cat._id);
  if (!visited) return true;
  const visitedMs = new Date(visited).getTime();
  return !Number.isFinite(visitedMs) || visitedMs < modified;
}

// 卡片图角标「新照片 · 刚刚 / N分钟前」：一天内给相对时间，更久退回短日期
function newPhotoRel(ts, fallback) {
  const ms = ts instanceof Date ? ts.getTime() : new Date(ts).getTime();
  if (!Number.isFinite(ms)) return fallback || "";
  const diff = Date.now() - ms;
  if (diff < 0) return "刚刚";
  if (diff < 60 * 1000) return "刚刚";
  if (diff < 60 * 60 * 1000) return Math.floor(diff / 60000) + "分钟前";
  if (diff < 24 * 60 * 60 * 1000) return Math.floor(diff / 3600000) + "小时前";
  return fallback || "";
}

Page({
  data: {
    cats: [],
    // 列表图是否按 COS 缩略图渲染（wxs 用，值来自 config，桶关了公开读就自动失效）
    thumbOn: config.cos_thumb_public_read,
    filters: [],
    filters_sub: 0,
    filters_show: false,
    filters_tab_counts: [],
    filterBodyH: 0,
    // 内容放得下就关掉滚动，见 fitFilterBody；先按「可能放不下」起步，避免首帧被截
    filterBodyScroll: true,
    campus_on: [],
    // 自定义导航栏：尺寸变量（挂在根节点）、折叠参数（给 collapseNav.wxs）、筛选卡片起点
    navVars: '',
    navM: {},
    filterTop: 0,
    // 搜索：filters_input 是输入框里的文字，filters_search 是已生效的搜索词（查询、翻页只看它）。
    // 按键盘搜索键才生效；没按就收起键盘，输入框恢复成已生效的搜索词
    filters_input: '',
    filters_search: '',
    // 搜索框提示词：搜索栏收进胶囊那行时只说「搜索」（见 onNavState）
    searchTip: config.text.genealogy.search_tip,
    // 每次重新加载列表时加 1，交给 collapseNav.wxs：列表回到顶部，搜索栏随之展开
    navReset: 0,
    filters_empty: true,
    filters_count: 0,
    // 排序：sort_key 是生效项（'default' 即「随机推荐」= 随机 + 新照片置顶），
    // sort_pick 是面板里的待确认项
    sort_key: 'default',
    sort_pick: 'default',
    newsCatSheet: false, // 公告关联多只猫时的底部列表
    sort_tab: false,
    sort_name: '随机推荐',
    // 「随机推荐」（默认）= 有新照片的猫置顶，其余按随机起点环绕分页；
    // 「最新照片」= 严格按最后一次照片过审时间倒序；其余几档按明确规则排
    sorts: [
      { key: 'default', name: '随机推荐', icon: 'icon-star' },
      { key: 'newphoto', name: '最新照片', icon: 'icon-photo-up' },
      { key: 'popularity', name: '热力值', icon: 'icon-fire' },
      { key: 'notes', name: '留言数', icon: 'icon-message' },
      { key: 'photos', name: '照片数', icon: 'icon-photo' },
      { key: 'create_time', name: '入驻时间', icon: 'icon-clock' },
    ],
    catsMax: 0,
    loading: false,
    loadnomore: false,
    loadError: '',
    adopt_desc: config.cat_status_adopt,
    adopt_count: 0,
    total_count: 0,
    new_count: 0,
    hero_mode: '',
    ad_show: {},
    ad: {},
    tipsList: [],
    newsList: [],
    newsImage: "",
    text_cfg: config.text,
    // 卡片展开：当前展开的卡片索引，-1 表示无；展开后加 wide 样式、滚动到顶部、显示动作按钮
    expandedCatIndex: -1,
    // scroll-view 的 scroll-top，展开时计算带余量的目标值平滑滚动，避免顶部被遮挡
    targetScrollTop: 0,
    // 是否管理员（控制展开卡片右上角"管理"按钮显示）
    isManager: false,
    // 热力值的权重不放在 data 里：它不参与渲染，只在算 hot 时用，存在 jsData.hotRules
    // scroll-view 下拉刷新动画开关：触发时置 true，刷新完成置 false 复位
    refreshing: false
  },

  jsData: {
    catsStep: 1,
    loadingLock: 0,
    loadingGen: null,
    pageLoadingLock: false,
    // 兜底算序缓存（仅非默认照片权重时用到）与随机推荐的起点，筛选或排序一变就由 clearOrderCache 作废
    popOrder: null,
    randomStart: undefined,
    // 短时内存缓存：count 与置顶表（按查询条件 key 命中，过期或 clearOrderCache(true) 时作废）
    countCache: null,
    pinnedCache: null,
    // 置顶表当前对应的查询条件
    pinnedKey: null,
    // loadRecognize 读到的识猫入口设置，onShow 重算 showRecognize 时复用
    recognizeSettings: undefined,
    // 新增：待处理的scene参数
    pendingScene: null
  },

  /**
   * 生命周期函数--监听页面加载
   */
  onLoad: async function (options) {
    if (!this.jsData) {
      this.jsData = {
        catsStep: 1,
        loadingLock: 0,
        pageLoadingLock: false,
        pendingScene: null
      };
    }

    this.initNavMetrics();
    
    // 保存scene参数，但不立即处理
    if (options.scene) {
      const scene = decodeURIComponent(options.scene);
      console.log("scene:", scene);
      if (scene.startsWith('toC=')) {
        this.jsData.pendingScene = scene;
      }
    }

    // 分享链接可带 fcampus 指定校区；默认全部校区（不读本地缓存）
    var fcampus = options.fcampus;
    
    // 从分享点进来，到跳转到其他页面
    if (options.toPath) {
      wx.navigateTo({
        url: decodeURIComponent(options.toPath),
      });
    }

    // 首屏先吃本地缓存：有上次落盘的默认列表就同步渲染，不等设置/筛选/云函数回来
    this.applyHomeCatCache(fcampus);

    // 读取首页设置：本地已有缓存（30min），缓存优先；读取失败用默认设置继续，不弹窗阻断
    this.jsData.initDiag = [];
    let settings = null;
    try {
      settings = await getGlobalSettings('genealogy');
    } catch (e) {
      console.warn('读取首页设置失败，使用默认设置:', e);
      this.recordInitDiag('settings', e);
    }
    settings = settings || {};


    // 先把设置拿到
    this.jsData.catsStep = settings['catsStep'] || 1;
    // 热度权重必须在 loadFilters 之前就位：它内部会 reloadCats，
    // 晚一步设置的话首屏会按默认权重算 hot，和后面的排序对不上
    this.jsData.hotRules = hotScore.resolveRules(settings);
    
    // 启动加载
    await Promise.all([
      this.loadRecognize(),
      this.loadFilters(fcampus),
    ]);

    this.setData({
      main_lower_threshold: settings['main_lower_threshold'],
      adStep: settings['adStep']
    });

    // tips 提示条：与广告交替穿插，纯本地洗牌，无需等待
    this.loadTips();

    // 载入公告信息（公告是锦上添花，失败不阻断首屏）
    this.newsModal = this.selectComponent("#newsModal");
    try {
      await this.loadNews();
    } catch (e) {
      console.warn('加载公告失败:', e);
    }

    // 设置广告ID
    let ads = {};
    try {
      ads = (await getGlobalSettings('ads')) || {};
    } catch (e) {
      console.warn('读取广告位设置失败:', e);
    }
    this.setData({
      ad: {
        banner: ads.genealogy_banner
      },
    })

    // 添加事件监听
    app.globalData.eventBus.$on('photoProcessed', this.handlePhotoProcessed);

    // 检查管理员身份（控制长按进入管理页）
    try {
      const isManager = await isManagerAsync();
      this.setData({ isManager: !!isManager });
    } catch (e) {
      console.warn('检查用户权限失败:', e.message);
    }

    // 处理待处理的scene参数
    if (this.jsData.pendingScene) {
      this.handlePendingScene();
    }
  },
  
  // 新增：处理待处理的scene参数
  async handlePendingScene() {
    const scene = this.jsData.pendingScene;
    if (scene.startsWith('toC=')) {
      const cat_No = scene.substr(4);
      const { result: cat_res } = await app.cloud.db.collection('cat').find({ _no: cat_No, deleted: { $ne: 1 } }, { projection: { _id: 1 } });
      
      if (!cat_res.length) {
        wx.showToast({
          title: '未找到对应猫咪',
          icon: 'none'
        });
        return;
      }
      const _id = cat_res[0]._id;
      this.clickCatCard(_id, true);
    }
    this.jsData.pendingScene = null;
  },

  onUnload: function () {
    app.globalData.eventBus.$off('photoProcessed', this.handlePhotoProcessed);
  },

  handlePhotoProcessed: function (data) {
    // 猫数据已变更，统计缓存失效，下次 reloadCats 会重新统计
    cache.removeCacheItem('home-stats');
    if (data.catId) {
      this.refreshCatData(data.catId);
    } else {
      this.reloadCats(true);
    }
  },

  refreshCatData: async function (catId) {
    const index = this.data.cats.findIndex(cat => cat._id === catId);
    if (index === -1) return;
    
    const { result: [updatedCat] } = await app.cloud.db.collection('cat').find({ 
      _id: catId, 
      deleted: { $ne: 1 } 
    });
    
    if (updatedCat) {
      // 清除该猫的图片尺寸缓存，使 bindImageLoaded 重新计算 panDistance
      if (this.jsData.imageSizeMap) delete this.jsData.imageSizeMap[catId];
      this.setData({ [`cats[${index}]`]: updatedCat });
      this.loadCatPhoto(updatedCat, index);
    }
  },

  loadCatPhoto: async function (cat, index) {
    const photo = await getAvatar(cat._id, { bestOnly: true });
    if (!photo) return;

    // 便利贴数已持久化在 cat.comment_count（服务端审核/删除时维护），
    // 不必为单只猫再发一次统计查询
    this.setData({
      [`cats[${index}].photo`]: photo,
      [`cats[${index}].comment_count`]: Number(cat.comment_count) || 0
    });
  },

  onShow: function () {
    showTab(this);
    this.refreshNewPhotoFlags();
    // 切到别处开关了审核模式再回首页：重查一次，变化时同步 auditMode 与识猫入口
    this.refreshAuditMode();
  },

  // 审核模式变化后同步 auditMode 与识猫入口显隐（首页与底栏口径一致）
  _applyRecognizeState(settings, auditMode) {
    // 简便审核模式同时隐藏拍照识猫入口与卡片上的猫咪状态标签
    const showRecognize = settings && settings.showRecognizeBtn === true && !auditMode;
    this.setData({ showRecognize: !!showRecognize, auditMode: !!auditMode });
  },

  // onShow 重查审核模式：只在结果与当前 data.auditMode 不同时才更新，避免每次返回都重算
  refreshAuditMode: async function () {
    let auditMode = false;
    try {
      auditMode = await isAuditModeOn();
    } catch (e) {
      console.warn('读取审核模式失败:', e);
      return;
    }
    if (!!auditMode === !!this.data.auditMode) return;
    this._applyRecognizeState(this.jsData.recognizeSettings, auditMode);
  },

  // 从详情页返回后，刚看过的那只猫不该再顶着「新照片」标签。
  // 只刷新标签、不动顺序：重排（或重算置顶表）会让列表在用户眼皮底下跳一格。
  refreshNewPhotoFlags() {
    const cats = this.data.cats;
    if (!cats || !cats.length) return;
    const updates = {};
    let changed = false;
    cats.forEach((c, i) => {
      if (!c || !c.mphoto_new) return;
      if (isNewPhotoCat(c)) return;
      updates[`cats[${i}].mphoto_new`] = false;
      changed = true;
    });
    if (changed) this.setData(updates);
  },

  loadRecognize: async function () {
    let settings;
    try {
      settings = await getGlobalSettings('recognize');
    } catch (e) {
      console.warn('读取识别入口设置失败:', e);
      this.recordInitDiag('recognize', e);
    }
    // 简便审核模式隐藏拍照识猫入口
    let auditMode = false;
    try {
      auditMode = await isAuditModeOn();
    } catch (e) {
      console.warn('读取审核模式失败:', e);
    }
    // 记下设置：onShow 里审核模式变化时要用同一个开关重算 showRecognize
    this.jsData.recognizeSettings = settings;
    this._applyRecognizeState(settings, auditMode);
  },

  // 首页入口：科普（五类内容已在同一页，不再带分类参数）
  toScience() {
    wx.navigateTo({ url: '/pages/news/sciDetail/sciDetail' });
  },

  toGallery() {
    wx.navigateTo({ url: '/pages/gallery/gallery' });
  },

  toDashboard() {
    wx.navigateTo({ url: '/pages/info/dashboard/dashboard' });
  },

  loadFilters: async function (fcampus) {
    let res;
    try {
      res = await loadFilter();
    } catch (e) {
      console.warn('读取筛选配置失败:', e);
      this.recordInitDiag('filter', e);
    }
    if (!res) {
      // 首次打开没缓存又碰上网络抖动：用空筛选器继续加载首屏，不弹窗阻断
      console.warn('筛选配置不可用，先按空筛选器加载');
      this.recordInitDiag('filter', 'empty');
      res = {};
    }
    const campuses = res.campuses || [];
    const areas = res.area || [];
    const colours = res.colour || [];

    const filters = [];
    
    // 校区过滤器
    const area_item = {
      key: 'area',
      cateKey: 'campus',
      name: '校区',
      category: [{
        name: '全部校区',
        items: [],
        all_active: true
      }]
    };
    
    const classifier = {};
    campuses.forEach(campus => {
      classifier[campus] = {
        name: campus,
        items: [],
        all_active: false
      };
    });
    
    areas.forEach(area => {
      if (classifier[area.campus]) {
        classifier[area.campus].items.push(area);
      }
    });
    
    Object.values(classifier).forEach(category => {
      area_item.category.push(category);
    });
    
    if (fcampus && fcampus.length === area_item.category.length) {
      fcampus.split('').forEach((activeFlag, i) => {
        if (area_item.category[i]) {
          area_item.category[i].all_active = activeFlag === "1";
        }
      });
    }
    
    filters.push(area_item);
    
    // 花色过滤器
    const colour_item = {
      key: 'colour',
      name: '花色',
      category: [{
        name: '全部花色',
        items: colours.map(name => ({ name })),
        all_active: true
      }]
    };
    filters.push(colour_item);
    
    // advance版状态过滤器
    const status_item = {
      key: 'status',
      name: '状态',
      category: [
        { name: '全部状态', items: [], all_active: true },
        {
          name: '领养状态',
          items: [
            { name: "未知", value: null },
            ...config.cat_status_adopt.map((name, i) => ({ name: name, value: i }))
          ],
          all_active: false
        },
        {
          name: '绝育状态',
          items: [
            { name: '待绝育', value: false },
            { name: '已绝育', value: true }
          ],
          all_active: false
        },
        {
          name: '其他',
          items: [
            { name: '未失踪', value: { field: 'missing', condition: false } },
            { name: '已失踪', value: { field: 'missing', condition: true } },
            { name: '去往喵星', value: { field: 'to_star', condition: true } }
          ],
          all_active: false
        }
      ],
      active: false
    };
    filters.push(status_item);
    
    // 设置默认激活的过滤器
    filters[0].active = true;
    
    this.newUserTip();
    this.setData({ filters });
    
    // 确保加载猫咪数据（失败不阻断页面其余初始化，页面给出错误态和重试）
    try {
      await this.reloadCats();
    } catch (e) {
      this.showLoadError(e);
    }
  },

  recordInitDiag(stage, err) {
    if (!this.jsData.initDiag) this.jsData.initDiag = [];
    const msg = (err && (err.errMsg || err.message)) || String(err || 'empty');
    this.jsData.initDiag.push(`${stage}:${msg}`);
  },

  showLoadError(err) {
    const msg = (err && (err.errMsg || err.message)) || (typeof err === 'string' ? err : '查询失败');
    console.warn('首页加载猫猫列表失败:', err);
    const diag = (this.jsData.initDiag || []).join('；');
    this.setData({
      loading: false,
      loadnomore: true,
      loadError: diag ? `${msg}（${diag}）` : msg,
    });
    // 轻量提示，不再弹窗强制用户点确认
    wx.showToast({ title: '加载失败，请下拉重试', icon: 'none' });
  },

  async retryLoadCats() {
    this.jsData.initDiag = [];
    this.setData({ loadError: '', loadnomore: false });
    try {
      // 手动重试/下拉刷新：绕过 count、置顶表的短时内存缓存，拿最新数据
      await this.reloadCats(true);
    } catch (e) {
      this.showLoadError(e);
    }
  },

  onReachBottom: async function () {
    await this.loadMoreCats();
  },

  // scroll-view 下拉刷新：清空列表重新加载（走 reloadCats 全量刷新）
  async onPullDownRefresh() {
    this.setData({ refreshing: true });
    try {
      await this.retryLoadCats();
    } finally {
      this.setData({ refreshing: false });
    }
  },

  onShareAppMessage: function () {
    return {
      title: share_text,
      path: `/pages/genealogy/genealogy?fcampus=${this.getFCampusStr()}`,
      imageUrl: SHARE_IMAGE,
    };
  },

  getFCampusStr: function () {
    // filters 还没加载出来（首屏失败/空缓存）时不能直接取 filters[0].category，
    // 分享与列表缓存 key 都要用到这里
    const campusFilter = this.data.filters && this.data.filters[0];
    if (!campusFilter || !Array.isArray(campusFilter.category)) return "";
    return campusFilter.category
      .map(item => item.all_active ? "1" : "0")
      .join("");
  },

  onShareTimeline: function () {
    return { title: share_text, query: `fcampus=${this.getFCampusStr()}`, imageUrl: SHARE_IMAGE };
  },

  checkNeedLoad() {
    // 用分页偏移判断，而不是渲染条数：缓存恢复的首屏条数不代表已经取到第几页
    if ((Number(this.jsData.listOffset) || 0) >= this.data.catsMax) {
      this.setData({ loadnomore: true });
      this.jsData.pageLoadingLock = false;
      return false;
    }
    return true;
  },

  // 首屏列表缓存：只缓存「无筛选条件、无搜索词」的默认列表，
  // 条件一变就换 key，绝不会把 A 条件下的列表显示到 B 条件下。
  // 只存第一页，二次进入先秒开，随后网络结果整体覆盖。
  _catListKey() {
    return `catlist:${this.getFCampusStr()}:${this.data.sort_key || 'default'}`;
  },

  // 首屏秒开：同步读上次落盘的默认列表（全部校区、无筛选、无搜索、随机推荐）先渲染，
  // 随后 loadFilters → reloadCats 会用网络结果整页覆盖。任何条件不符（分享带 fcampus）都直接跳过。
  applyHomeCatCache(fcampus) {
    if (fcampus) return;
    const pointer = cache.getCacheItem(HOME_CACHE_POINTER);
    if (!pointer || !pointer.key || pointer.sort !== 'default') return;
    const cached = cache.getCacheItem(pointer.key);
    if (!cached || !Array.isArray(cached.cats) || !cached.cats.length) return;
    this.setData({
      cats: cached.cats,
      catsMax: Number(cached.max) || 0,
    });
  },

  async reloadCats(force) {
    this.jsData.loadingLock++;
    const nowLoadingLock = this.jsData.loadingLock;
    // 筛选或排序变了，本地算序得到的 id 列表随之作废（留言数、热力值各自缓存了一份）
    this.clearOrderCache(force);
    try {
      const query = await this.fGet();
      const queryKey = JSON.stringify(query);
      const countCache = this.jsData.countCache;
      let countPromise;
      if (countCache && countCache.key === queryKey && countCache.expireAt > Date.now()) {
        // 5 分钟内同条件的总数直接用内存缓存，省一次云函数往返
        countPromise = Promise.resolve(countCache.value);
      } else {
        countPromise = app.cloud.db.collection('cat').count(query).then(res => {
          const value = res.result || 0;
          this.jsData.countCache = { key: queryKey, value, expireAt: Date.now() + STATS_CACHE_TTL };
          return value;
        });
      }
      // 默认排序的置顶表与总数互不依赖：这里不 await 先发起，同一微任务内 db.js 会把
      // count + 置顶 find 合并成一次云函数调用（loadMoreCats 里再取时直接复用这个 Promise）
      if ((this.data.sort_key || 'default') === 'default') {
        this.ensurePinned(query);
      }
      // countPromise 统一 resolve 为数字（缓存值或 res.result）
      const cat_count = (await countPromise) || 0;
      
      if (this.jsData.loadingLock !== nowLoadingLock) return false;
      
      // 重置图片尺寸缓存，避免同尺寸图片被防重入跳过导致 panDistance 不重新计算
      this.jsData.imageSizeMap = {};

      // 分页偏移独立于渲染条数：缓存恢复的首屏会被第一页结果整页覆盖，
      // 若拿 cats.length 当偏移就会重复取到缓存那几条
      this.jsData.listOffset = 0;
      const canCache = !this.data.filters_search && Number(this.data.filters_count) === 0;
      this.jsData.listCacheKey = canCache ? this._catListKey() : null;
      const cached = this.jsData.listCacheKey ? cache.getCacheItem(this.jsData.listCacheKey) : null;

      this.setData({
        cats: (cached && Array.isArray(cached.cats)) ? cached.cats : [],
        loading: false,
        expandedCatIndex: -1,
        // 列表清空后自然回到顶部（scroll-top 可能本来就是 0、不会触发滚动事件），通知搜索栏展开
        targetScrollTop: 0,
        navReset: this.data.navReset + 1,
        catsMax: cat_count,
        loadnomore: false,
        // filters_empty 由 fGet() 依据用户筛选条件算好并 setData，这里不要用 query 判断
        // （query 恒含 deleted 软删条件，Object.keys 永不为空，会恒判为非空）
      });
      
      await Promise.all([
        this.loadMoreCats(),
        this.loadStats(force)
      ]);
    } finally {
      // 任一环节抛错（总数查询、统计等）也要释放按钮锁，否则刷新/筛选按钮一直锁着；
      // 只有本次仍是最新一次加载时才解锁，避免被已作废的旧请求提前放锁
      if (this.jsData.loadingLock === nowLoadingLock) this.unlockBtn();
    }
  },

  async loadMoreCats() {
    const nowLoadingLock = this.jsData.loadingLock;
    if (!this.checkNeedLoad() || this.data.loading) return false;
    
    this.setData({ loading: true });
    this.jsData.loadingGen = nowLoadingLock;
    try {
      const cats = this.data.cats;
      const step = this.jsData.catsStep;
      const query = await this.fGet();
      const sortKey = this.data.sort_key || 'default';
      // 分页偏移用独立的 listOffset，而不是当前渲染的条数：
      // 从缓存恢复的首屏会被第一页结果整页覆盖，用 cats.length 会整页重复。
      const offset = Number(this.jsData.listOffset) || 0;
      
      let new_cats;
      if (sortKey === 'notes') {
        // 便利贴数已持久化在 cat.comment_count（服务端审核/删除时维护），直接交给数据库排序。
        // 同分按最近照片时间兜底，否则同分猫的先后每次刷新都在变。
        new_cats = await this.findCatPage(query, { comment_count: -1, mphoto: -1 }, offset, step);
      } else if (sortKey === 'popularity') {
        // 热力值含时间衰减（exp），数据库排不了表达式，一律按公式本地算序。
        // 好处是权重改了立刻生效、也不依赖服务端预计算的 hot_score（定时任务停摆也不会排错）。
        const order = await this.getPopOrder(query);
        new_cats = await this.fetchCatsByIds(order.slice(offset, offset + step));
      } else if (sortKey === 'default') {
        // 新照片置顶 + 其余随机环绕分页
        new_cats = await this.findDefaultPage(query, offset, step);
      } else {
        // 'newphoto' / 'photos' / 'create_time' 都能直接交给数据库
        new_cats = await this.findCatPage(query, SORT_SPECS[sortKey] || DEFAULT_SORT, offset, step);
      }
      
      if (this.jsData.loadingLock !== nowLoadingLock) {
        // 期间发生了重新筛选/刷新，本次结果作废。只有仍由本请求占着 loading 时才复位，
        // 并按最新 generation 补一次加载；若更新请求已接管 loading，说明列表正在补载。
        if (this.jsData.loadingGen === nowLoadingLock) {
          this.jsData.loadingGen = null;
          this.setData({ loading: false });
          // 列表已清空时才补载，避免在 reloadCats 尚未清空前抢跑
          if (!this.data.cats.length) {
            this.loadMoreCats();
          }
        }
        return false;
      }
      
      const today = new Date();
      const nowMs = today.getTime();
      const rules = this.jsData.hotRules || hotScore.DEFAULTS;
      new_cats.forEach(d => {
        d.photo = undefined; // 首图稍后由 loadCatPhoto 按需拉取
        // 卡片上的热力值，和「热力值」排序用的是同一个函数，保证数字与顺序一致
        d.hot = hotScore.computeHot(d, rules, nowMs);
        // 卡片上花色单独成胶囊，特征行只放其余描述
        d.traits_string = [].concat(d.characteristics || []).filter(Boolean).join('，'); // 可能是数组也可能是字符串
        d.trait_text = d.traits_string;
        // 卡片描述行：优先显示识别特征文字（characteristics），与详情页档案一致；
        // 没写识别特征时退回性格标签（personality），再没有就留空提示
        const traitWords = d.traits_string || '';
        const personalityWords = (Array.isArray(d.personality) && d.personality.length)
          ? d.personality.join('、')
          : '';
        d.trait_line = traitWords || personalityWords;
        
        if (d.mphoto) {
          const modified_date = new Date(d.mphoto);
          d.mphoto_ago = formatShortDate(modified_date, today);
          d.mphoto_rel = newPhotoRel(d.mphoto, d.mphoto_ago);
          // 与「新照片置顶」共用同一个判定：7 天内 + 没在照片更新后点进去看过
          d.mphoto_new = isNewPhotoCat(d);
        } else {
          d.mphoto_new = false;
          d.mphoto_rel = "";
        }
      });
      
      // 首屏覆盖时把缓存里已有的头像签回新对象：否则缓存刚显示出来，
      // 又因为 photo 被置空重新拉一遍，图片会闪一下
      if (offset === 0 && cats && cats.length) {
        const prevPhoto = new Map();
        cats.forEach(c => { if (c && c.photo) prevPhoto.set(c._id, c.photo); });
        if (prevPhoto.size) new_cats.forEach(c => { if (prevPhoto.has(c._id)) c.photo = prevPhoto.get(c._id); });
      }

      this.jsData.listOffset = offset + new_cats.length;
      const loadnomore = this.jsData.listOffset >= this.data.catsMax;
      if (offset === 0) {
        // 首屏整页覆盖（可能带着缓存里的 cats 被替换）
        this.setData({
          cats: new_cats,
          loading: false,
          loadnomore,
        });
        // 首屏落盘：下次进入同一条件下先渲染这一屏，再被网络结果覆盖
        if (this.jsData.listCacheKey && new_cats.length) {
          cache.setCacheItem(this.jsData.listCacheKey, { cats: new_cats, max: this.data.catsMax }, 5 / 60);
          // 指针只记 key 与排序：冷启动 onLoad 不用等筛选配置就能找回这份默认列表
          cache.setCacheItem(HOME_CACHE_POINTER, { key: this.jsData.listCacheKey, sort: this.data.sort_key || 'default' }, 5 / 60);
        }
      } else if (offset === cats.length) {
        // 翻页只下发新增项（路径式 setData），不把前 N 页整数组重发
        const updates = { loading: false, loadnomore };
        new_cats.forEach((c, i) => { updates[`cats[${offset + i}]`] = c; });
        this.setData(updates);
      } else {
        // 偏移与已渲染条数对不上（理论上不该发生）时退回整数组追加，保证数据完整
        this.setData({ cats: [...cats, ...new_cats], loading: false, loadnomore });
      }

      await this.loadCatsPhoto();
    } finally {
      // 任何 await 抛错都要复位 loading，否则列表永久锁死；成功/竞态路径已复位则跳过。
      // 仅当仍由本请求占着 loading 时才复位，避免误清更新请求的加载锁
      if (this.data.loading && this.jsData.loadingGen === nowLoadingLock) {
        this.jsData.loadingGen = null;
        this.setData({ loading: false });
      }
    }
  },

  // 按给定的 id 顺序取回猫文档：$in 的返回顺序不保证，要按列表重排
  async fetchCatsByIds(ids) {
    if (!ids || !ids.length) return [];
    const { result } = await app.cloud.db.collection('cat').find(
      { _id: { $in: ids } },
      { limit: ids.length }
    );
    const map = new Map();
    (result || []).forEach(c => map.set(c._id, c));
    return ids.map(id => map.get(id)).filter(Boolean);
  },

  // 本地算序得到的 id 列表是「某一次筛选 + 某一个排序」的快照，条件一变就必须重算。
  // 随机推荐用的不是 id 列表而是随机起点，条件一变同样要重抽，
  // 否则换了筛选还在沿用上一批结果的起点，翻页顺序会看起来很奇怪。
  clearOrderCache(force) {
    this.jsData.popOrder = null;
    this.jsData.randomStart = undefined;
    // 置顶表也跟着条件重算：换了筛选/排序，新照片的集合就不是同一批了
    this.jsData.pinnedPromise = null;
    this.jsData.pinnedNewCats = [];
    this.jsData.pinnedKey = null;
    if (force) {
      // 手动刷新 / 照片变动：连同 5 分钟内存缓存一起丢弃，保证拿到最新数据；
      // 条件变化不用管这里，两个缓存都按 query key 命中，条件一变自然不命中
      this.jsData.countCache = null;
      this.jsData.pinnedCache = null;
    }
  },

  // 单页查询：几种排序都走这里，避免每处重复拼一遍 find 选项
  async findCatPage(query, sort, skip, limit) {
    const { result } = await app.cloud.db.collection('cat').find(query, { sort, skip, limit });
    return result || [];
  },

  // 随机推荐：按 _id 稳定排序，从随机起点开始按页取，到底后回绕到头部继续。
  // 起点在 reloadCats 时重抽，所以每次进入列表第一只都不同；同一次浏览内起点不变，
  // 翻页不会重复。相比全量取回再洗牌，这里只取当前页。
  // 权衡：顺序不再是「全局打乱」，而是从随机位置开始的一段顺排。首页一次只看 1 只，
  // 「每次打开第一只不同」这个目的已经达到，却省掉了整表读取和内存洗牌。
  // total 由调用方传：默认档要扣掉置顶的猫，否则置顶猫会在随机段里再出现一次。
  async findRandomPage(query, offset, limit, totalArg) {
    const total = Number(totalArg) || 0;
    if (!total) return [];
    if (this.jsData.randomStart === undefined) {
      this.jsData.randomStart = Math.floor(Math.random() * total);
    }
    const start = (this.jsData.randomStart + offset) % total;
    const want = Math.min(limit, total);
    const first = await this.findCatPage(query, { _id: 1 }, start, want);
    const missing = want - first.length;
    if (missing <= 0) return first;
    // 回绕补齐：first 取到末尾、head 从头部开始，两段不会重叠
    const head = await this.findCatPage(query, { _id: 1 }, 0, missing);
    return first.concat(head);
  },

  // 默认档：有新照片的猫置顶，其余保持随机环绕分页。
  // 置顶表是「每台设备各自算」的（依赖本地访问记录），只能在客户端筛，
  // 所以先用数据库粗筛出窗口内有照片的猫，再用 isNewPhotoCat 精筛。
  async loadPinnedNewCats(query) {
    if (!query || typeof query !== 'object') return [];
    // 日期条件只能写 {$date: ISO}（见 utils/dateQuery）：直接传 Date / ISO 字符串 /
    // 毫秒数都会被当成类型不匹配，静默返回 0 条 —— 置顶会「看起来永远没有新照片」。
    const sinceCond = { mphoto: gte(new Date(Date.now() - NEW_PHOTO_DAYS * DAY_MS)) };
    try {
      const { result } = await app.cloud.db.collection('cat').find(
        { $and: [query, sinceCond] },
        { projection: { _id: 1, mphoto: 1 }, limit: PINNED_MAX }
      );
      const list = (result || []).filter(isNewPhotoCat);
      list.sort((a, b) => {
        const ta = new Date(a.mphoto).getTime() || 0;
        const tb = new Date(b.mphoto).getTime() || 0;
        return tb - ta;
      });
      return list.map(c => c._id);
    } catch (e) {
      // 置顶失败不该把首页搞挂，退化成纯随机
      console.warn('[loadPinnedNewCats] 置顶列表获取失败，退化为纯随机:', e);
      return [];
    }
  },

  // 置顶表在一次浏览内是快照：滚动/翻页期间不重算，否则用户看过一只猫、
  // 下次进页面它就掉出置顶表，已渲染的列表会塌一格、分页偏移跟着错位。
  // 同一条件下 5 分钟内重新加载（如返回首页触发刷新）直接复用上次结果，force 刷新时由 clearOrderCache 清掉。
  async ensurePinned(query) {
    const queryKey = JSON.stringify(query);
    if (this.jsData.pinnedPromise && this.jsData.pinnedKey === queryKey) {
      return this.jsData.pinnedPromise;
    }
    const cached = this.jsData.pinnedCache;
    if (cached && cached.key === queryKey && cached.expireAt > Date.now()) {
      this.jsData.pinnedKey = queryKey;
      this.jsData.pinnedNewCats = cached.ids;
      this.jsData.pinnedPromise = Promise.resolve(cached.ids);
      return this.jsData.pinnedPromise;
    }
    this.jsData.pinnedKey = queryKey;
    this.jsData.pinnedPromise = this.loadPinnedNewCats(query)
      .then(list => {
        this.jsData.pinnedNewCats = list;
        this.jsData.pinnedCache = { key: queryKey, ids: list, expireAt: Date.now() + STATS_CACHE_TTL };
        return list;
      })
      .catch(() => { this.jsData.pinnedNewCats = []; return []; });
    return this.jsData.pinnedPromise;
  },

  async findDefaultPage(query, offset, limit) {
    const pinned = await this.ensurePinned(query);
    const head = pinned.slice(offset, offset + limit);
    const restNeed = limit - head.length;
    if (restNeed <= 0) return this.fetchCatsByIds(head);

    // 随机段要跳过已经置顶过的那些猫：偏移扣掉置顶数量，池子也扣掉
    const restOffset = Math.max(0, offset + head.length - pinned.length);
    const poolTotal = Math.max(0, (Number(this.data.catsMax) || 0) - pinned.length);
    const restQuery = pinned.length
      ? { $and: [query, { _id: { $nin: pinned } }] }
      : query;
    const rest = await this.findRandomPage(restQuery, restOffset, restNeed, poolTotal);
    if (!head.length) return rest;
    const headCats = await this.fetchCatsByIds(head);
    return headCats.concat(rest);
  },

  // 取回筛选命中的全部猫（只取排序列）。「热力值」排序需要全量算序才用得上，
  // 默认档与其余几档都不会走到这里。
  // 按实际返回条数推进 skip：不能按「不足 PAGE 就停」，服务端对 limit 的上限
  // 可能比 PAGE 更小，那样会跳着漏数据
  async fetchAllCatsForOrder(query, projection) {
    const PAGE = 1000;
    const cats = [];
    let skip = 0;
    // 上限 2000 是防御：猫量级远小于它，万一将来暴涨也不会把首页拖死
    while (skip <= 2000) {
      const { result } = await app.cloud.db.collection('cat').find(query, {
        projection,
        skip,
        limit: PAGE
      });
      const batch = result || [];
      cats.push(...batch);
      if (!batch.length) break;
      skip += batch.length;
    }
    return cats;
  },

  // 热力值本地算序：公式见 utils/hotScore.js（含时间衰减，数据库排不了，只能本地算）。
  // 卡片上显示的数字也是这个函数算的，两者必须同源 —— 否则会出现
  // 「排在前面但卡片数字更小」的错乱。
  async getPopOrder(query) {
    if (this.jsData.popOrder) return this.jsData.popOrder;
    const rules = this.jsData.hotRules || hotScore.DEFAULTS;

    const cats = await this.fetchAllCatsForOrder(query, {
      _id: 1, mphoto: 1, create_time: 1, popularity: 1,
      photo_count_total: 1, photo_count_best: 1, comment_count: 1, like_count: 1
    });

    const now = Date.now();
    const scored = cats.map(c => ({
      id: c._id,
      s: hotScore.computeHot(c, rules, now),
      t: c.mphoto || ''
    }));
    // 同分按最近照片时间兜底，否则同分猫的先后每次刷新都在变
    scored.sort((a, b) => b.s - a.s || (a.t < b.t ? 1 : a.t > b.t ? -1 : 0));

    this.jsData.popOrder = scored.map(s => s.id);
    return this.jsData.popOrder;
  },

  async loadCatsPhoto() {
    const nowLoadingLock = this.jsData.loadingLock;
    const cats = this.data.cats;
    
    const cat2photos = {};

    // 只对还没有照片的猫批量拿头像（getAvatar 多猫返回数组，按 needPhotoIds 顺序）。
    // 便利贴数已随 cat 文档返回，不再为整页猫额外查一遍 comment。
    const needPhotoIds = cats.filter(c => c.photo === undefined).map(c => c._id);
    const avatars = needPhotoIds.length ? await getAvatar(needPhotoIds, { bestOnly: true }) : [];
    needPhotoIds.forEach((id, idx) => {
      if (avatars[idx]) cat2photos[id] = avatars[idx];
    });
    
    if (this.jsData.loadingLock !== nowLoadingLock) return false;
    
    // 路径式更新：只更新有新照片的猫项，避免全量 setData 触发整个 wx:for 重 diff，
    // 否则现有猫 image 的 class/style 会被重新应用，CSS animation 重启导致照片闪动
    const updates = {};
    let hasUpdate = false;
    cats.forEach((c, i) => {
      if (cat2photos[c._id]) {
        updates[`cats[${i}].photo`] = cat2photos[c._id];
        hasUpdate = true;
      }
    });
    if (hasUpdate) {
      this.setData(updates);
    }
  },

  bindImageLoaded(e) {
    const idx = e.currentTarget.dataset.index;
    const detail = e && e.detail;
    const cat = this.data.cats[idx];

    // 防重入：同一只猫、同一尺寸的图片已处理过则跳过，
    // 避免下拉加载时 image 重新触发 bindload 导致重复 setData，CSS animation 重启闪动
    if (cat && detail && detail.width && detail.height) {
      if (!this.jsData.imageSizeMap) this.jsData.imageSizeMap = {};
      const last = this.jsData.imageSizeMap[cat._id];
      if (last && last.w === detail.width && last.h === detail.height) {
        return;
      }
      this.jsData.imageSizeMap[cat._id] = { w: detail.width, h: detail.height };
    }

    const update = { [`cats[${idx}].imageLoaded`]: true };
    if (detail && detail.width && detail.height) {
      try {
        const sysInfo = wx.getWindowInfo();
        const rpxToPx = sysInfo.windowWidth / 750;
        // 滚动仅作用于展开（wide）卡片：宽 700rpx、图高 525rpx（4:3）；
        // widthFix 模式下图片按 700rpx 宽等比缩放，超出 525rpx 的部分即需移动距离
        const containerWidthPx = 700 * rpxToPx;
        const containerHeightPx = 525 * rpxToPx;
        const scaledHeight = detail.height * (containerWidthPx / detail.width);
        const distance = Math.max(0, scaledHeight - containerHeightPx);
        update[`cats[${idx}].panDistance`] = Math.round(distance);
        if (distance > 0) {
          update[`cats[${idx}].panDuration`] = Math.min(12, Math.max(3, Math.round(distance / 30)));
        }
      } catch (err) {
        console.warn('计算卡片照片移动距离失败:', err.message);
      }
    }
    this.setData(update);
  },

  // 卡片图加载失败（COS 签名过期 / 网络异常）时兜底到本地占位图，
  // 避免首页出现空白或裂图。只在图片 src 仍是 COS 链接时才替换，防止二次触发死循环。
  bindImageError(e) {
    const idx = e.currentTarget.dataset.index;
    const cat = this.data.cats && this.data.cats[idx];
    if (!cat || !cat.photo) return;
    const cur = cat.photo.photo_compressed || cat.photo.photo_id || '';
    if (!cur || !cur.includes('myqcloud.com')) return;
    this.setData({ [`cats[${idx}].photo.photo_compressed`]: '/pages/public/images/info/btn/cat_head.png' });
  },

  clickRecognize(e) {
    wx.navigateTo({ url: '/pages/packageA/pages/recognize/recognize' });
  },

  clickCatCard(e, isCatId) {
    const cat_id = isCatId ? e : e.currentTarget.dataset.cat_id;
    const index = this.data.cats.findIndex(cat => cat._id == cat_id);
    if (isCatId) { this.toDetailPage(cat_id); return; }
    if (index === -1) return;
    this.toDetailPage(cat_id, this.data.cats[index]);
  },

  // 展开/收起卡片：展开时加 wide 样式 + 平滑滚动到顶部 + 显示动作按钮；再次点击进入详情相册
  toggleExpand(index) {
    if (this.data.expandedCatIndex === index) {
      // 再次点击同一张展开卡片 → 进入详情相册（带列表数据做首屏秒开）
      const cat = this.data.cats[index];
      if (cat) {
        this.toDetailPage(cat._id, cat);
      }
      return;
    }
    // 展开新卡片（自动收起旧的）
    this.setData({ expandedCatIndex: index });

    // 计算带余量的 scrollTop：用 selectorQuery 获取 card 相对 scroll-view 的位置，
    // 减去顶部余量（40rpx），避免 card 顶部贴 scroll-view 顶部过近被上方 #search 阴影遮挡
    wx.nextTick(() => {
      const query = wx.createSelectorQuery();
      query.select('#card-' + index).boundingClientRect();
      query.select('.cards').scrollOffset();
      query.select('.cards').boundingClientRect();
      query.exec(res => {
        if (!res || !res[0] || !res[1] || !res[2]) return;
        const cardRect = res[0];        // card 相对视口的位置
        const scrollInfo = res[1];      // scroll-view 当前 scrollTop
        const svRect = res[2];          // scroll-view 相对视口的位置
        // card 在 scroll-view 内容流中的偏移
        const cardOffsetTop = cardRect.top - svRect.top + scrollInfo.scrollTop;
        // 卡片停在「滚到位后」顶部遮挡的下沿往下 24rpx：滚到位后搜索栏收起则遮到导航栏下沿，展开则到搜索栏下沿
        const rpxToPx = wx.getWindowInfo().windowWidth / 750;
        const { navOn, navOff, navBottom, searchBottom, navCollapsed } = this.jsData;
        let targetScrollTop = Math.max(0, cardOffsetTop - 24 * rpxToPx - searchBottom);
        if (targetScrollTop > navOn || (navCollapsed && targetScrollTop >= navOff)) {
          targetScrollTop = Math.max(0, cardOffsetTop - 24 * rpxToPx - navBottom);
        }
        this.setData({ targetScrollTop });
      });
    });
  },

  // 跳转详情页：cat 存在时先写入 globalData，详情页 onLoad 同步读取、立即渲染首屏，
  // 再由 loadCat 从数据库拉全量数据刷新；写操作很小，不影响跳转动画
  toDetailPage(cat_id, cat) {
    app.globalData.pendingCatDetail = cat ? { cat, ts: Date.now() } : null;
    wx.navigateTo({ url: `/pages/genealogy/detailCat/detailCat?cat_id=${cat_id}` });
  },

  // 展开卡片"猫猫详情"按钮
  clickDetailBtn(e) {
    const cat_id = e.currentTarget.dataset.cat_id;
    if (!cat_id) return;
    // 点击"猫猫详情"后才消除"新图"标签；卡片保持展开，返回时无需重新点开
    const index = this.data.cats.findIndex(cat => cat._id == cat_id);
    if (index !== -1) {
      this.setData({ [`cats[${index}].mphoto_new`]: false });
    }
    this.toDetailPage(cat_id, this.data.cats[index]);
  },

  // 展开卡片"上传喵照"按钮（卡片保持展开）
  clickUploadBtn(e) {
    const cat_id = e.currentTarget.dataset.cat_id;
    if (!cat_id) return;
    wx.navigateTo({ url: `/pages/genealogy/addPhoto/addPhoto?cat_id=${cat_id}` });
  },

  // 展开卡片"便利贴墙"按钮（卡片保持展开）
  clickCommentBtn(e) {
    const cat_id = e.currentTarget.dataset.cat_id;
    if (!cat_id) return;
    wx.navigateTo({ url: `/pages/genealogy/commentBoard/commentBoard?cat_id=${cat_id}` });
  },

  // 展开卡片"管理"按钮（右上角，仅管理员可见；卡片保持展开）
  async clickManageBtn(e) {
    const cat_id = e.currentTarget.dataset.cat_id;
    if (!cat_id) return;
    if (!(await isManagerAsync())) return;
    wx.navigateTo({ url: `/pages/manage/catManage/catManage?cat_id=${cat_id}&activeTab=info` });
  },

  async bindManageCat(e) {
    if (await isManagerAsync()) {
      const cat_id = e.currentTarget.dataset.cat_id;
      wx.navigateTo({
        url: `/pages/manage/catManage/catManage?cat_id=${cat_id}&activeTab=info`,
      });
    }
  },

  // 过滤器相关函数
  // 打开时记下当前筛选，点蒙层或再点筛选按钮收起时还原，只有「完成」才应用
  fToggle: function () {
    if (this.data.filters_show) this.fCancel();
    else this.fShow();
  },

  // 卡片与按钮、蒙层同一次更新出现，过渡同时开始。位置按搜索栏最终状态直接算：收起时导航栏下沿、展开时搜索栏下沿，再往下 16rpx
  fShow: function () {
    this.jsData.filtersSnapshot = JSON.parse(JSON.stringify(this.data.filters));
    const { navCollapsed, navBottom, searchBottom } = this.jsData;
    const rpx = wx.getWindowInfo().windowWidth / 750;
    const filterTop = Math.round((navCollapsed ? navBottom : searchBottom) + 16 * rpx);
    // 排序每次从「当前生效项」起步，上次没点完成的选择不带进来
    this.setFilters(this.data.filters, { filters_show: true, filterTop, sort_pick: this.data.sort_key });
  },

  // collapseNav.wxs 滚动时同步底栏方向（阈值与 utils/page.js 的 tabBarOnScroll 一致）
  onTabBarScroll: function (scrollTop) {
    tabBarOnScroll(this, scrollTop);
  },

  // collapseNav.wxs 到顶 / 列表重置时恢复底栏
  onTabBarTop: function () {
    setTabBarCollapsed(this, false);
  },

  // collapseNav.wxs 回报搜索栏最终是否收起。收进胶囊那行后提示词收成「搜索」
  onNavState: function ({ collapsed }) {
    this.jsData.navCollapsed = collapsed;
    const searchTip = collapsed ? '搜索' : this.data.text_cfg.genealogy.search_tip;
    if (searchTip !== this.data.searchTip) this.setData({ searchTip });
  },

  // collapseNav.wxs 在滚动停稳且搜索栏收起时调用：滚动事件可能漏掉或晚到，这里量一次真实位置，
  // 停在收起阈值内（即本该展开）就通过 navReset 让 WXS 展开
  checkNavTop: function () {
    wx.createSelectorQuery().select('.cards').scrollOffset().exec(res => {
      const info = res && res[0];
      if (!info || !this.jsData.navCollapsed) return;
      if (info.scrollTop <= this.jsData.navOn) {
        this.setData({ navReset: this.data.navReset + 1 });
      }
    });
  },

  // 胶囊位置因机型而异，只能在 JS 里读；算好后以 CSS 变量挂到根节点，折叠参数交给 WXS
  initNavMetrics: function () {
    const win = wx.getWindowInfo();
    const capsule = wx.getMenuButtonBoundingClientRect();
    const rpx = win.windowWidth / 750;
    const statusBar = win.statusBarHeight || 20;
    // 和系统导航栏同高：状态栏 + iOS 44 / 安卓 48；胶囊在这一行里偏上，不能按胶囊上下对称算
    const platform = (wx.getDeviceInfo ? wx.getDeviceInfo() : wx.getSystemInfoSync()).platform;
    const rowHeight = platform === 'android' ? 48 : 44;
    const navBottom = Math.max(statusBar + rowHeight, capsule.bottom + (capsule.top - statusBar));
    this.jsData.navBottom = navBottom;
    const searchTop = navBottom + 24 * rpx;            // 展开：导航栏下方 24rpx
    const searchArea = searchTop + 80 * rpx + 16 * rpx; // 搜索栏 80rpx + 底部 16rpx 留白

    // 收起轨迹（进度 p 由 collapseNav.wxs 按时间推进）：先收窄变矮，再升进胶囊那一行，全程不碰胶囊。
    // 纵向 qy = 4p³ − 3p⁴，横向 qx = smoothstep(p / ps)，两端速度都为 0。
    // 顶边到胶囊下沿时（纵向进度 pc）横向必须已收完，ps 取满足 qy(ps) = pc 的值，即横向能用的最长区间
    const rise = searchTop - capsule.top; // 纵向行程：搜索框顶边升到胶囊顶边
    const pc = Math.min(Math.max((searchTop - capsule.bottom) / rise, 0.02), 0.98);
    let lo = 0, hi = 1;
    for (let i = 0; i < 30; i++) {
      const mid = (lo + hi) / 2;
      if (4 * mid ** 3 - 3 * mid ** 4 < pc) lo = mid; else hi = mid;
    }
    // 阈值：展开的搜索栏离下方内容约 22rpx，所以滚过 20rpx（内容碰到它之前）就收起；
    // 回到 12rpx 以内展开（中间留缓冲防抖）。快速甩回顶部可能没有滚动事件落在 off 内，由到顶事件兜底
    const on = 20 * rpx;
    const off = 12 * rpx;
    Object.assign(this.jsData, { navOn: on, navOff: off, searchBottom: searchTop + 80 * rpx });
    this.setData({
      navVars: `--cap-top: ${capsule.top}px; --cap-h: ${capsule.height}px; --nav-bottom: ${navBottom}px; --search-top: ${searchTop}px; --search-area: ${searchArea}px;`,
      navM: {
        on,                                               // scrollTop 超过它收起
        off,                                              // scrollTop 低于它展开
        rise,                                             // 纵向行程
        ps: lo,                                           // 横向（宽、高、左右边距）在进度 ps 时收完
        eh: 80 * rpx,
        ch: capsule.height,
        epl: 32 * rpx,                                     // 展开：左右边距同页面边距
        epr: 32 * rpx,
        cpl: win.windowWidth - capsule.right,              // 收起：左边距与胶囊右侧留白相同，左右对称
        cpr: win.windowWidth - capsule.left + 16 * rpx,    // 收起：筛选按钮离胶囊 16rpx
      },
    });
  },

  fHide: function () {
    this.jsData.filtersSnapshot = null;
    this.setData({ filters_show: false });
  },

  fCancel: function () {
    const snapshot = this.jsData.filtersSnapshot;
    this.jsData.filtersSnapshot = null;
    this.setData({ filters_show: false });
    if (snapshot) this.setFilters(snapshot);
  },

  fClickMain: function (e) {
    this.setData({ filters_sub: e.currentTarget.dataset.index, sort_tab: false }, () => this.fitFilterBody());
  },

  // 写回筛选，并算出面板要用的派生数据：各组已选项数、各校区是否选中
  setFilters: function (filters, extra = {}) {
    const isOn = c => c.all_active || c.items.some(item => item.active);
    const filters_tab_counts = filters.map(mainF => {
      const cats = mainF.category;
      if (cats[0].all_active) return 0;
      if (mainF.cateKey) return cats.filter((c, i) => i > 0 && isOn(c)).length;
      return cats.reduce((n, c, i) => n + c.items.filter(item => item.active).length + (i > 0 && c.all_active ? 1 : 0), 0);
    });
    const campusF = filters.find(mainF => mainF.cateKey);
    const campus_on = campusF ? campusF.category.map((c, i) => i > 0 && isOn(c)) : [];
    this.setData({ ...extra, filters, filters_tab_counts, campus_on }, () => this.fitFilterBody());
  },

  // 内容区高度跟着当前页签的内容走，配合 CSS 的 height 过渡平滑伸缩；超过 max-height 时由 CSS 截住、内部滚动。
  // 同时量一下容器的 max-height：内容放得下就关掉 scroll-y，否则 iOS 上「本来不用滚」的面板
  // 也会吃掉一次滑动，想关面板得先空滑一下，手感像卡住。
  fitFilterBody: function () {
    if (!this.data.filters_show) return;
    const query = this.createSelectorQuery();
    query.select('.filter-body-inner').boundingClientRect();
    query.select('.filter-body-wrap').fields({ computedStyle: ["max-height"] });
    query.exec(([rect, wrap]) => {
      if (!rect || !rect.height) return;
      const maxH = wrap ? parseFloat(wrap["max-height"]) : NaN;
      // max-height 为 none / 取不到时无法判断，按「可能需要滚」处理
      const filterBodyScroll = !(maxH > 0) || rect.height > maxH + 1;
      if (rect.height !== this.data.filterBodyH || filterBodyScroll !== this.data.filterBodyScroll) {
        this.setData({ filterBodyH: rect.height, filterBodyScroll });
      }
    });
  },

  // 面板里点选项：data-cat 为分类下标，data-item 为分类内选项下标（缺省表示点分类本身）
  fPick: function (e) {
    const { cat, item } = e.currentTarget.dataset;
    const filters = this.data.filters;
    const mainF = filters[this.data.filters_sub];
    const cats = mainF.category;
    const resetAll = () => cats.forEach((c, i) => {
      c.all_active = i === 0;
      c.items.forEach(it => { it.active = false; });
    });

    if (cat === 0 && item === undefined) {
      // 「全部 X」
      resetAll();
    } else if (item === undefined) {
      // 校区：整校区开关，区域清空
      const c = cats[cat];
      const on = c.all_active || c.items.some(it => it.active);
      c.items.forEach(it => { it.active = false; });
      c.all_active = !on;
      if (!on) cats[0].all_active = false;
    } else {
      const c = cats[cat];
      c.items[item].active = !c.items[item].active;
      if (mainF.cateKey) {
        // 校区下的区域一个都不选时，回到整个校区
        c.all_active = !c.items.some(it => it.active);
      } else {
        c.all_active = false;
        cats[0].all_active = false;
      }
    }

    // 一项都没选时回到「全部」，保证面板始终是合法状态
    const any = cats.some((c, i) => (i > 0 && c.all_active) || c.items.some(it => it.active));
    if (!any) resetAll();
    this.setFilters(filters);
  },

  // 面板里的「重置」只清空选择，点「完成」才应用
  fResetPanel: function () {
    const filters = this.data.filters;
    filters.forEach(mainF => mainF.category.forEach(c => {
      c.all_active = c.name.includes('全部');
      c.items.forEach(it => { it.active = false; });
    }));
    this.setFilters(filters, { sort_pick: 'default' });
  },

  // advance版状态过滤器，临时添加，期待完全重构。（TODO）
  // 获取某个状态子分类被选择的值
  selectStatusValues: function (subCategory) {
    if (!subCategory || !Array.isArray(subCategory.items)) return [];
    if (subCategory.all_active) return subCategory.items.map(it => it.value);
    const values = [];
    for (const it of subCategory.items) {
      if (it.active) values.push(it.value);
    }
    return values;
  },

  // 状态处理条件构建
  buildStatusConditions: function (mainF) {
    const conditions = [];
    if (!mainF || !Array.isArray(mainF.category)) return conditions;
    // 全部状态被激活则无需添加条件
    if (mainF.category[0] && mainF.category[0].all_active) return conditions;

    const adoptCategory = mainF.category.find(c => c.name === '领养状态');
    const sterilCategory = mainF.category.find(c => c.name === '绝育状态');
    const otherCategory  = mainF.category.find(c => c.name === '其他');

    // 领养状态支持数值 in 与 null不存在，null算是脏数据了
    const adoptVals = this.selectStatusValues(adoptCategory);
    if (adoptVals.length) {
      const or = [];
      const numeric = adoptVals.filter(v => v !== null);
      if (numeric.length) or.push({ adopt: { $in: numeric } });
      if (adoptVals.includes(null)) or.push({ adopt: { $exists: false } });
      if (or.length === 1) conditions.push(or[0]);
      else if (or.length > 0) conditions.push({ $or: or });
    }

    // 绝育状态同时选中true/false忽略该条件
    const sterilVals = this.selectStatusValues(sterilCategory);
    if (sterilVals.length) {
      const hasT = sterilVals.includes(true);
      const hasF = sterilVals.includes(false);
      if (!(hasT && hasF)) {
        if (hasF) {
          conditions.push({ $or: [ { sterilized: false }, { sterilized: { $exists: false } } ] });
        } else if (hasT) {
          conditions.push({ sterilized: true });
        }
      }
    }

    // 其他，missing 与 to_star……
    const otherVals = this.selectStatusValues(otherCategory);
    if (otherVals.length) {
      const otherConds = [];
      for (const val of otherVals) {
        if (!val || !val.field) continue;
        if (val.field === 'missing') {
          if (val.condition === true) {
            otherConds.push({ missing: true });
          } else {
            otherConds.push({ $or: [ { missing: false }, { missing: { $exists: false } } ] });
          }
        } else if (val.field === 'to_star' && val.condition === true) {
          otherConds.push({ to_star: true });
        }
      }
      if (otherConds.length) conditions.push({ $or: otherConds });
    }

    return conditions;
  },
  
  fGet: async function() {
    const filters = this.data.filters;
    const conditions = [];
    
    // 处理选择的过滤器
    filters.forEach(mainF => {
      const key = mainF.key;
      // 状态过滤
      if (key === 'status') {
        const statusConds = this.buildStatusConditions(mainF);
        if (statusConds.length) conditions.push(...statusConds);
        return;
      }
      
      // 处理其他过滤器 (area, colour)
      if (mainF.category[0].all_active) return;

      // 校区：整校区选中按 campus 过滤（没有二级地址的校区也能筛），只选了部分区域时按「校区+区域」过滤
      if (mainF.cateKey) {
        const campusConds = [];
        mainF.category.slice(1).forEach(category => {
          if (category.all_active) {
            campusConds.push({ [mainF.cateKey]: category.name });
            return;
          }
          const areas = category.items.filter(item => item.active).map(item => item.name);
          if (areas.length) campusConds.push({ [mainF.cateKey]: category.name, [key]: { $in: areas } });
        });
        if (campusConds.length) conditions.push(campusConds.length > 1 ? { $or: campusConds } : campusConds[0]);
        return;
      }

      const selected = [];
      mainF.category.forEach(category => {
        category.items.forEach(item => {
          if (category.all_active || item.active) {
            let choice = item.name;
            if (item.value !== undefined) {
              choice = item.value;
            }
            if (item.value === null) {
              choice = { $exists: false };
            }
            
            selected.push(choice);
          }
        });
      });
      
      if (selected.length > 0) {
        let hasNull = selected.some(val => typeof val === 'object' && val !== null && val.$exists === false);
        let nonNullSelected = selected.filter(val => !(typeof val === 'object' && val !== null && val.$exists === false));
        
        let fieldCondition = [];
        if (nonNullSelected.length > 0) {
          fieldCondition.push({ [key]: { $in: nonNullSelected } });
        }
        if (hasNull) {
          fieldCondition.push({ [key]: { $exists: false } });
        }
        
        if (fieldCondition.length > 1) {
          conditions.push({ $or: fieldCondition });
        } else if (fieldCondition.length === 1) {
          conditions.push(fieldCondition[0]);
        }
      }
    });
    
    // 处理搜索词：只用已生效的，输入框里未确认的文字不参与查询（否则翻页会混进新关键词的结果）
    const search = regReplace(this.data.filters_search);
    if (search) {
      const searchTerms = search.trim().split(' ');
      const regexPattern = searchTerms.map(term => `.*${term}.*`).join('|');
      const nameMatch = [
        { name: { $regex: regexPattern } },
        { nickname: { $regex: regexPattern } }
      ];
      // 含字母的词额外比对拼音首字母（cat.name_py 由服务端在改名时重建）：
      // 输入 mm 能找到「咪咪」。纯中文输入不加这条，否则「咪」的首字母 m
      // 会把所有 m 开头的猫一起拉进来，结果反而更差。
      const pyTerms = searchTerms
        .filter(term => /[a-zA-Z]/.test(term))
        .map(term => `.*${term.toLowerCase()}.*`);
      if (pyTerms.length) {
        nameMatch.push({ name_py: { $regex: pyTerms.join('|') } });
      }

      conditions.push({ $or: nameMatch });
    }
    
    // 检查是否有用户定义的过滤条件
    const hasUserFilters = conditions.length > 0;
    // 筛选按钮角标：生效的筛选维度数（校区、花色、状态各算一个）。
    // 校区也计入：上滑后校区行会滚出屏幕，且筛选卡片的「校区」标签同样显示数量
    const filters_count = filters.filter(mainF => (
      mainF.key === 'status' ? this.buildStatusConditions(mainF).length > 0 : !mainF.category?.[0]?.all_active
    )).length;
    this.setData({ 
      filters_active: hasUserFilters,
      filters_empty: !hasUserFilters,
      filters_count,
    });
    
    // 数据看板卡三格筛选：待领养 / 本月新增
    if (this.data.hero_mode === 'adopt') {
      const value = config.cat_status_adopt.indexOf(config.cat_status_adopt_target);
      conditions.push({ adopt: value });
    } else if (this.data.hero_mode === 'new') {
      conditions.push({ create_time: { $gte: this.getMonthStartCond() } });
    }

    // 添加软删除过滤条件
    conditions.push({ deleted: { $ne: 1 } });
    // 单键条件直接拍平合并，尽量不产生 $and
    const merged = {};
    const rest = [];
    for (const cond of conditions) {
      const keys = Object.keys(cond);
      if (keys.length === 1 && !keys[0].startsWith('$') && !(keys[0] in merged)) {
        merged[keys[0]] = cond[keys[0]];
      } else {
        rest.push(cond);
      }
    }
    if (rest.length === 0) return merged;
    if (Object.keys(merged).length === 0 && rest.length === 1) return rest[0];
    return { $and: rest.concat([merged]) };
  },
  
  // 筛选面板的各种点选都保证至少有一项（「全部」也算），这里直接应用
  fConfirm: async function() {
    const key = this.data.sort_pick || 'default';
    if (key !== this.data.sort_key) {
      const picked = this.data.sorts.find(s => s.key === key);
      this.setData({ sort_key: key, sort_name: picked ? picked.name : '随机推荐' });
    }
    this.lockBtn();
    this.fHide();
    try {
      // 必须等 reloadCats 完成再解锁，否则列表还在加载时按钮就已恢复可点
      await this.reloadCats();
    } finally {
      this.unlockBtn();
    }
  },

  // ---------- 排序页签（在筛选卡片里，跟筛选一起点「完成」生效） ----------
  sPick: function (e) {
    this.setData({ sort_pick: e.currentTarget.dataset.key });
  },

  // 排序页签；打开卡片时停在上次用的页签
  sClickTab: function () {
    this.setData({ sort_tab: true }, () => this.fitFilterBody());
  },

  fReset: async function() {
    const filters = this.data.filters.map(mainF => ({
      ...mainF,
      category: mainF.category.map(category => ({
        ...category,
        all_active: category.name.includes('全部'),
        items: category.items.map(item => ({ ...item, active: false }))
      }))
    }));
    
    this.setData({ filters });
    await this.fConfirm();
  },
  
  // 搜索：输入框里的文字只有按键盘搜索键才生效。聚焦就在原地输入，没有单独的搜索模式
  fSearchFocus: function() {
    clearTimeout(this.jsData.searchBlurTimer); // 点叉号会短暂失焦再聚焦，不算结束输入
    this.jsData.searchEditing = true;
    if (this.data.filters_show) this.fCancel(); // 筛选卡片开着时去搜索，放弃筛选修改
  },

  // 收起键盘但没按搜索：输入框恢复成已生效的搜索词，避免「框里是一个词、列表是另一个结果」。
  // 稍等一下再判断：按搜索键时失焦可能先于 confirm 到达，点叉号也会短暂失焦
  fSearchBlur: function() {
    clearTimeout(this.jsData.searchBlurTimer);
    this.jsData.searchBlurTimer = setTimeout(() => {
      if (!this.jsData.searchEditing) return;
      this.jsData.searchEditing = false;
      this.setData({ filters_input: this.data.filters_search });
    }, 150);
  },

  fSearchInput: function(e) {
    this.setData({ filters_input: e.detail.value });
  },
  
  fSearch: function() {
    clearTimeout(this.jsData.searchBlurTimer);
    this.jsData.searchEditing = false;
    const value = (this.data.filters_input || '').trim();
    const changed = value !== this.data.filters_search;
    this.setData({ filters_input: value, filters_search: value });
    if (changed) this.reloadCats();
  },
  
  // 叉号：输入框已由 input 事件清空。正在输入时只是改输入，不加载；
  // 没在输入时叉号只会出现在已生效的搜索词上，这时清掉才重新加载
  fSearchClear: function() {
    if (this.jsData.searchEditing || !this.data.filters_search) return;
    this.setData({ filters_search: '' });
    this.reloadCats();
  },
  
  // tips 提示条：首页列表与广告交替穿插的猫咪冷知识
  loadTips() {
    const tipsList = [
      "猫咪的鼻纹像人类指纹一样独一无二，是识别身份的自然密码。",
      "猫的呼噜声频率约 25–150Hz，这种低频振动被认为有助于骨骼与肌肉修复。",
      "猫咪用尾巴表达情绪：竖起是开心，炸毛是受惊，缓慢摆动代表专注或烦躁。",
      "猫的听觉可捕捉 45–64kHz 高频声音，远超人类的 20kHz，能听见我们听不到的细微响动。",
      "猫咪每天平均睡眠 12–16 小时，幼猫和老年猫睡得更多，这是它们保存能量的天性。",
      "猫的胡须根部布满神经，能感知空间宽度；胡须掉落或断裂往往说明它最近压力较大。",
    ];
    this.setData({ tipsList: shuffle(tipsList) });
  },

  // 广告相关
  changeState(ad_id, show) {
    const ad_show = { ...this.data.ad_show, [ad_id]: show };
    this.setData({ ad_show });
  },

  adLoad(e) {
    this.changeState(e.currentTarget.dataset.ad_id, true);
  },
  
  adError(e) {
    this.changeState(e.currentTarget.dataset.ad_id, false);
  },
  
  async countWaitingAdopt() {
    const target = config.cat_status_adopt_target;
    const value = config.cat_status_adopt.indexOf(target);
    const { result: adopt_count } = await app.cloud.db.collection('cat').count({ adopt: value, deleted: { $ne: 1 } });
    this.setData({ adopt_count });
  },

  // 日期条件必须写成 Extended JSON 的 {$date: ISO}：直接传 ISO 字符串或毫秒数字，
  // 服务端按类型不匹配处理，静默返回 0 条（2026-12-12 实测：两种写法命中都是 0）。
  getMonthStartCond() {
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    return { $date: start.toISOString() };
  },

  async loadStats(force) {
    if (!force) {
      const cached = cache.getCacheItem('home-stats');
      if (cached) {
        this.setData(cached);
        return;
      }
    }
    const target = config.cat_status_adopt_target;
    const value = config.cat_status_adopt.indexOf(target);
    try {
      const [adoptRes, totalRes, newRes] = await Promise.all([
        app.cloud.db.collection('cat').count({ adopt: value, deleted: { $ne: 1 } }),
        app.cloud.db.collection('cat').count({ deleted: { $ne: 1 } }),
        app.cloud.db.collection('cat').count({ create_time: { $gte: this.getMonthStartCond() }, deleted: { $ne: 1 } })
      ]);
      const stats = {
        adopt_count: adoptRes.result || 0,
        total_count: totalRes.result || 0,
        new_count: newRes.result || 0
      };
      // 第 3、4 个参数分别是小时、分钟，这里缓存 5 分钟
      cache.setCacheItem('home-stats', stats, 0, 5);
      this.setData(stats);
    } catch (e) {
      // 统计失败只影响看板卡数字，不能把列表加载结果一起带崩（也不能让按钮锁释放不掉）
      console.warn('首页统计加载失败:', e);
    }
  },

  async heroFilter(e) {
    const type = e.currentTarget.dataset.type;
    const hero_mode = type === 'all' ? '' : type;
    this.setData({ hero_mode });
    await this.reloadCats();
  },

  toDashboard() {
    wx.navigateTo({ url: '/pages/info/dashboard/dashboard' });
  },

  async showFilterTip() {
    this.setData({ show_filter_tip: true });
    await sleep(6000);
    this.setData({ show_filter_tip: false });
  },

  newUserTip() {
    const key = "newUserTip";
    const lastTime = wx.getStorageSync(key);
    if (lastTime && getDeltaHours(lastTime) < tipInterval) return;
    
    this.showFilterTip();
    wx.setStorageSync(key, new Date());
  },

  async clickBackFirstPageBtn() {
    if (this.jsData.pageLoadingLock) return false;
    this.lockBtn();
    // 先清搜索词再重置筛选，只由 fReset 加载一次
    this.setData({ filters_input: '', filters_search: '' });
    await this.fReset();
    this.unlockBtn();
  },

  async loadNews() {
    if (!await checkCanShowNews()) return;

    // 公告是锦上添花：任何一步失败都只是「这次不弹」，不能把首页首屏带崩
    let newsList = [];
    try {
      const { result } = await app.cloud.db.collection('news').find({
        setNewsModal: true
      }, { sort: { date: -1 } });
      newsList = result || [];
    } catch (err) {
      console.warn('[loadNews] 读取公告失败', err);
      return;
    }

    if (newsList.length) newsList[0].sdate = formatShortDate(newsList[0].date);
    this.setData({ newsList });
    if (!newsList.length) return;

    // 封面签名失败只影响那张图，卡片本身照常弹
    let newsImage = "";
    try {
      if (newsList[0].coverPath) {
        newsImage = await signCosUrl(newsList[0].coverPath);
      } else if (newsList[0].photosPath?.length) {
        newsImage = await signCosUrl(newsList[0].photosPath[0]);
      }
    } catch (err) {
      console.warn('[loadNews] 封面签名失败，公告不带图', err);
    }

    this.setData({ newsImage });

    // 关联猫猫（选填）
    try {
      await this.loadNewsCat(newsList[0]);
    } catch (err) {
      console.warn('[loadNews] 关联猫猫加载失败', err);
    }

    if (!this.checkNewsVisited()) {
      this.newsModal.showNewsModal();
    }
  },

  // 弹窗里的关联猫猫：名字和头像
  async loadNewsCat(news) {
    const ids = catIdsOf(news);
    if (!ids.length) {
      return;
    }
    const briefs = await getCatBrief(ids);
    this.setData({ 'newsList[0].cats': ids.map(id => briefs[id]).filter(Boolean) });
  },

  // 点击弹窗内的关联猫：先关弹窗、记为已读；一只直接进主页，多只弹底部列表再选
  _catTapEvent() {
    const cats = (this.data.newsList[0] && this.data.newsList[0].cats) || [];
    this.newsModal.hideNewsModal();
    this.setNewsVisited();
    if (cats.length > 1) {
      this.setData({ newsCatSheet: true });
    } else if (cats.length === 1) {
      wx.navigateTo({
        url: `/pages/genealogy/detailCat/detailCat?cat_id=${cats[0]._id}`,
      });
    }
  },

  // 选了猫就去主页；没选就关掉列表时把公告弹窗放回来，免得这条公告就此看不到（它已记为已读）
  closeNewsCatSheet(e) {
    this.setData({ newsCatSheet: false });
    if (!(e && e.detail && e.detail.picked)) {
      this.newsModal.showNewsModal();
    }
  },

  _cancelEvent() {
    this.newsModal.hideNewsModal();
    this.setNewsVisited();
  },
  
  _confirmEvent() {
    this.newsModal.hideNewsModal();
    this.setNewsVisited();
    wx.navigateTo({
      url: `/pages/news/detailNews/detailNews?news_id=${this.data.newsList[0]._id}`,
    });
  },
  
  // 「这篇公告看过没」按公告 id 记在本地，**不走 cache**：
  // 已读是设备级状态，看过就该一直算看过，换了新公告（id 变了）才重新弹。
  // 原来用 cache.setCacheItem(..., cacheTime.genealogyNews) 而那个值是 0，
  // setMinutes(+0) 把 expire_date 定成写入那一刻 → 下一次读立刻判过期，
  // 等于没写，于是每次进首页都弹。
  checkNewsVisited() {
    const news_id = this.data.newsList[0]?._id;
    if (!news_id) return false;
    // 老版本可能留下过 {item, expire_date} 的结构，读到也当作已读
    return !!wx.getStorageSync(`visit-news-${news_id}`);
  },

  setNewsVisited() {
    const news_id = this.data.newsList[0]?._id;
    if (news_id) {
      wx.setStorageSync(`visit-news-${news_id}`, true);
    }
  },

  lockBtn() {
    this.jsData.pageLoadingLock = true;
  },
  
  unlockBtn() {
    this.jsData.pageLoadingLock = false;
  }
})