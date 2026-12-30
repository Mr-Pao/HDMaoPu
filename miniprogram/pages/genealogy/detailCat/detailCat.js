import config from "../../../config";
import { formatMedicalRecord, sortMedicalRecords } from "../../../utils/medical";
import {
  shareTo,
  getCurrentPath,
  checkMultiClick,
  formatDate,
  deepcopy
} from "../../../utils/utils";
import {
  checkCanUpload,
  checkCanComment,
  checkCanFeedback,
  checkCanRating,
  checkCanAdopt,
  isManagerAsync,
  isAuditModeOn,
  getUser
} from "../../../utils/user";
import {
  getCatCommentCount
} from "../../../utils/comment";
import {
  setVisitedDate,
  getAvatar,
  getCatItemMulti
} from "../../../utils/cat";
import {
  getGlobalSettings
} from "../../../utils/page";
import { convertRatingList } from "../../../utils/rating";
import { signCosUrl } from "../../../utils/common";
import api from "../../../utils/cloudApi";
import { isDemoMode, getDemoCat } from "../../../utils/demo";
import { trackViewCat, refreshAchievements } from "../../../utils/achievement";

const app = getApp();

// 精选照片区基础高度（rpx），实际高度另加 --nav-bottom（与 detailCat.wxss 的 .hero 一致）
const HERO_HEIGHT_RPX = 600;

import { loadUserBadge, loadBadgeDefMap, loadCatBadge, mergeAndSortBadges, } from "../../../utils/badge";
import { toTime } from "../../../utils/dateQuery";
import hotScore from "../../../utils/hotScore";

const max_follow_cats = 30; // 最大的猫猫关注数量

// 档案里的 nickname 可能是数组、顿号/逗号串或空，统一拼成展示用字符串（上游 v2.5.2 修复）
function formatNickname(raw) {
  if (!raw) return '';
  const list = Array.isArray(raw) ? raw : String(raw).split(/[、,，/|]+/);
  return list.map(x => String(x || '').trim()).filter(Boolean).join('、');
}

// 追加照片时按 _id 去重：分页在 mdate 相同的照片上仍可能返回同一张，兜底防止重复渲染
function appendUnique(list, res) {
  if (!res || !res.length) return list;
  const seen = {};
  list.forEach((p) => { seen[p._id] = true; });
  const add = res.filter((p) => {
    if (seen[p._id]) return false;
    seen[p._id] = true;
    return true;
  });
  return add.length ? list.concat(add) : list;
}

// 获取照片的排序功能
const photoOrder = [{
  key: 'shooting_date',
  order: 'desc',
  name: '最近拍摄'
},
{
  key: 'shooting_date',
  order: 'asc',
  name: '最早拍摄'
},
{
  key: 'mdate',
  order: 'desc',
  name: '最近收录'
},
{
  key: 'mdate',
  order: 'asc',
  name: '最早收录'
},
]

Page({

  /**
   * 页面的初始数据
   */
  data: {
    cat: {},
    // 照片是否按显示尺寸取 COS 缩略图（wxs 用，值来自 config，桶关了公开读就自动失效）
    thumbOn: config.cos_thumb_public_read,
    album: [], // 所有照片
    bottomText: config.text.detail_cat.bottom_text_loading,
    showHoverHeader: false, // 显示浮动的相册标题
    // 自绘导航：navStyle 把尺寸变量挂到 page 上；navSolid = 已滚过照片区，导航栏实底化
    navStyle: '',
    navSolid: false,
    canvas: {}, // 画布的宽高
    canUpload: false, // 是否可以上传照片
    canFeedback: false, // 是否可以反馈
    canRating: false, // 是否可以评分
    canAdopt: false, // 是否可以提交领养申请
    showGallery: false,
    galleryPhotos: [],
    currentImg: 0, // 预览组件当前预览的图片
    photoOrderSelectorRange: photoOrder,
    photoOrderSelectorKey: "name",
    photoOrderSelected: 0,

    // 领养状态
    adopt_desc: config.cat_status_adopt,
    text_cfg: config.text,

    activeUserBadge: -1,

    // 相似猫推荐：同校区 + 同花色的其他猫，翻完相册后的顺延浏览入口
    similarCats: [],

    // 是否展开评分详情
    showDetailRating: false,

    // 医疗记录相关
    showMedicalHistory: false,
    medicalTimeline: [],
    medicalTypeName: {
      vaccine: '疫苗',
      sterilize: '绝育',
      clinic: '就诊',
      deworm: '驱虫',
      injury: '伤病',
      other: '其他',
    },

    // 热力值：由 utils/hotScore.js 统一计算（人气值 + 内容分 × 时间衰减）。
    // wxml 里算不了 exp，所以必须在 JS 里算好挂上来；和首页卡片、热力值排序同源。
    hot: 0,

    // 简便审核模式：隐藏医疗记录、表情包、关系等区块。
    // 初值先按审核模式处理（不闪敏感区块），onLoad 里确认非审核再放开
    auditMode: true,

  },

  jsData: {
    // 页面设置，从global读取
    page_settings: {},
    photoMax: 0,
    albumMax: 0,
    loadingAlbum: false,
    whichGallery: "", // 预览时记录展示的gallery是精选还是相册
    infoHeight: 0, // 单位是px
    heights: {}, // 系统的各种heights
    cat_id: "",
    album_raw: [],
    badgeDefMap: null
  },

  /**
   * 生命周期函数--监听页面加载
   */
  onLoad: async function (options) {
    this.initNavMetrics();
    this.jsData.cat_id = options.cat_id;

    // 首屏加速：同步读取列表页塞进 globalData 的猫数据，立即渲染基础信息，
    // 之后 loadCat 从数据库拉全量数据覆盖刷新
    const init = app.globalData.pendingCatDetail;
    app.globalData.pendingCatDetail = null;
    if (init && init.cat && init.cat._id === this.jsData.cat_id
      && Date.now() - (init.ts || 0) < 30000) {
      this.setData({ cat: this.buildInitCat(init.cat) });
    }

    // 判断是否为管理员：不阻塞加载，结果回来再刷新视图
    isManagerAsync(3).then(is_manager => {
      this.setData({ is_manager });
    }).catch(e => console.warn('isManagerAsync failed:', e));
    // 表情包审核/删除与审核页同门槛（manager>=1），与医疗/关系管理（>=3）分开判
    isManagerAsync(1).then(is_sticker_manager => {
      this.setData({ is_sticker_manager });
    }).catch(e => console.warn('isManagerAsync failed:', e));

    // 简便审核模式：隐藏医疗记录、表情包、关系区块（不阻塞加载）
    // auditMode 初值为 true，确认非审核（false）时再放开；判定失败按非审核放开，避免区块一直隐藏
    isAuditModeOn().then(v => {
      const on = !!v;
      if (on !== this.data.auditMode) this.setData({ auditMode: on });
    }).catch(e => {
      console.warn('isAuditModeOn failed:', e);
      if (this.data.auditMode) this.setData({ auditMode: false });
    });

    // 本地 2 小时去重，减少无效请求；真正是否加分以服务端限频为准。
    // 缓存只在服务端确认加分后才写，失败时 2 小时内仍可重试。
    if (!checkMultiClick(this.jsData.cat_id)) {
      console.log("[onLoad] - Add click for cat", this.jsData.cat_id);
      // 增加click数：写操作，不阻塞页面加载
      api.curdOp({
        operation: "inc",
        type: "pop",
        collection: "cat",
        item_id: this.jsData.cat_id
      }).then(res => {
        if (!res || res.ok === false) {
          console.warn('inc pop failed:', res && res.errMsg);
          return;
        }
        // 服务端 2 小时内已加过（limited）：刷新本地去重窗口，避免限频期内重复打云函数；不乐观 +1
        wx.setStorage({
          key: this.jsData.cat_id,
          data: new Date(),
        });
        if (res.limited) return;
        // loadCat 读的是加分前的旧值，且和 inc 并行，谁后返回不确定。
        // 等它落定后再 +1，避免被旧值覆盖，也覆盖 popularity 还没读到的情况。
        const applyBump = () => {
          const cat = this.data.cat;
          if (cat && typeof cat.popularity === 'number') {
            this.setData({ 'cat.popularity': cat.popularity + 1 });
            // 人气是热度的加项，+1 之后热度要跟着动，否则数字和实际差一格
            this.recalcHot();
          }
        };
        Promise.resolve(this.jsData.catLoaded).then(applyBump, applyBump);
      }).catch(e => console.warn('inc pop failed:', e));
    }

    // 记录访问时间，消除"有新相片"
    setVisitedDate(this.jsData.cat_id);

    // 成就：浏览猫猫
    trackViewCat(this.jsData.cat_id);

    // 页面设置（带缓存），与猫数据加载并行
    this.jsData.settingsPromise = getGlobalSettings('detailCat').then(s => {
      this.jsData.page_settings = s || {};
      // 权重到位后重算一次：设置和 loadCat 并行，谁先到不确定
      this.jsData.hotRules = hotScore.resolveRules(this.jsData.page_settings);
      this.recalcHot();
    }).catch(() => {
      this.jsData.page_settings = this.jsData.page_settings || {};
    });

    // 加载猫猫、是否开启上传、便利贴留言功能：全部并行，不再串行等待
    // catLoaded 单独保留，供热度乐观 +1 等 loadCat 落定后再补，避免被旧值覆盖
    this.jsData.catLoaded = this.loadCat();
    // 相似猫推荐是附加内容，等主数据回来再查；失败静默，不影响详情页
    this.jsData.catLoaded.then(() => this.loadSimilarCats()).catch(() => {});
    Promise.all([
      this.jsData.catLoaded,
      checkCanUpload(),
      checkCanComment(),
      checkCanFeedback(),
      checkCanRating(),
      checkCanAdopt(),
      this.reloadUserBadge(),
    ]).then(([_, canUpload, canComment, canFeedback, canRating, canAdopt]) => {
      this.setData({
        canUpload: !!canUpload,
        canComment: !!canComment,
        canFeedback: !!canFeedback,
        canRating: !!canRating,
        canAdopt: !!canAdopt
      });
    });
  },

  // 用列表页传入的猫对象构造详情页首屏数据（结构与 loadCat 的处理保持一致）
  buildInitCat(cat) {
    const avatar = cat.photo || { photo_compressed: "/pages/public/images/info/default_avatar.png" };
    const c = { ...cat };
    c.nickname = formatNickname(c.nickname);
    c.photo = [];
    c.avatar = avatar;
    let chars = c.characteristics;
    if (Array.isArray(chars)) chars = chars.join('，');
    c.characteristics_string = chars ? (chars + '\n') : '';
    if (c.habit) c.characteristics_string += c.habit;
    if (c.rating) {
      // 浅拷贝 rating，避免写 catRatings 污染列表页的数据
      // 「各项评分」读 dimAvg（每维平均分），scores.rN 是「综合分=N 的得票数」不能当分数用
      c.rating = { ...c.rating, catRatings: convertRatingList(c.rating.dimAvg || {}) };
    }
    return c;
  },

  /**
   * 生命周期函数--监听页面初次渲染完成
   */
  onReady: async function () {
    // 获取一下屏幕高度
    wx.getSystemInfo({
      success: res => {
        console.log("[onReady] -", res);
        this.jsData.heights = {
          "screenHeight": res.screenHeight,
          "windowHeight": res.windowHeight,
          "rpx2px": res.windowWidth / 750,
          "pixelRatio": res.pixelRatio
        }
      }
    });
  },

  /**
   * 生命周期函数--监听页面显示
   */
  onShow: function () {
    // 别的页面（如二级页的 pageNav）会把状态栏改成黑字并带走，这里按当前是否已滚过照片区重设一次
    wx.setNavigationBarColor({
      frontColor: this.data.navSolid ? '#000000' : '#ffffff',
      backgroundColor: this.data.navSolid ? '#f7f6f4' : '#0C5F03',
      animation: { duration: 0 },
    });
    // 从评分页返回后雷达图要重绘（canvas 2d 在页面隐藏时会清空）
    if (this.data.showDetailRating) {
      this.drawRatingRadar();
    }
    if (!this.jsData.medicalTabOpened) return;
    this.jsData.medicalTabOpened = false;
    // 不先清空列表：新数据回来前继续显示旧的，否则会闪一下「暂无医疗记录」
    app.cloud.db.collection('cat').findOne({ _id: this.jsData.cat_id }).then(({ result: cat }) => {
      if (cat) this.setData({
        'cat.sterilized': cat.sterilized,
        'cat.sterilized_time': cat.sterilized_time || null
      });
    }).catch(error => console.error('刷新绝育状态失败:', error));
    this.getMedicalTimeline(this.jsData.cat_id);
  },

  /**
   * 生命周期函数--监听页面隐藏
   */
  onHide: function () {

  },

  /**
   * 生命周期函数--监听页面卸载
   */
  onUnload: function () { },

  /**
   * 页面相关事件处理函数--监听用户下拉动作
   */
  onPullDownRefresh: function () {

  },

  /**
   * 页面上拉触底事件的处理函数
   */
  onReachBottom: function () { },

  /**
   * 用户点击右上角分享
   */
  onShareAppMessage: function () {
    const pagesStack = getCurrentPages();
    const path = getCurrentPath(pagesStack);
    const cat = this.data.cat || {};
    const share_text = `${cat.name || '猫猫'} - ${config.text.app_name}`;
    return shareTo(share_text, path, this.shareCover());
  },
  onShareTimeline: function () {
    const cat = this.data.cat || {};
    const cover = this.shareCover();
    const share = {
      title: `${cat.name || '猫猫'} - ${config.text.app_name}`,
      query: cat._id ? `cat_id=${encodeURIComponent(cat._id)}` : '',
    };
    if (cover) share.imageUrl = cover;
    return share;
  },
  shareCover() {
    const cat = this.data.cat || {};
    const avatar = cat.avatar || {};
    return avatar.photo_compressed || avatar.photo_id || '';
  },

  swiperLast(e) {
    const current = e.detail.current;
    if (current === this.data.cat.photo.length - 1) {
      this.loadMorePhotos(this.data.cat._id);
    }
  },

  // 相似猫推荐：同校区 + 同花色，按人气取前 4 只。
  // 纯读、不写库；没命中或请求失败就保持空数组，整个区块不渲染。
  async loadSimilarCats() {
    const cat = this.data.cat;
    if (!cat || !cat._id) return;
    const query = { _id: { $ne: cat._id }, deleted: { $ne: 1 } };
    // 花色比校区更能代表「长得像」；只有校区、没有花色时退化成同校区推荐，
    // 总比整块空着好。两个条件都缺失就不推荐（全库随机推荐没有意义）。
    if (cat.colour) query.colour = cat.colour;
    if (cat.campus) query.campus = cat.campus;
    if (!query.colour && !query.campus) return;
    try {
      const { result } = await app.cloud.db.collection('cat').find(query, {
        limit: 8,
        sort: { popularity: -1 },
        projection: { name: 1, area: 1, campus: 1 }
      });
      const list = (result || []).slice(0, 4);
      const photos = list.length ? await getAvatar(list.map(c => c._id), { bestOnly: true }) : [];
      const similarCats = list.map((c, i) => {
        const p = photos[i];
        return {
          _id: c._id,
          name: c.name,
          area: c.area || '',
          campus: c.campus || '',
          photo: p ? (p.photo_compressed || p.photo_id) : ''
        };
      }).filter(c => c.photo);
      this.setData({ similarCats });
    } catch (err) {
      console.warn('[loadSimilarCats] 跳过推荐:', err && err.message);
    }
  },

  clickSimilarCat(e) {
    const cat_id = e.currentTarget.dataset.id;
    if (!cat_id || cat_id === this.data.cat._id) return;
    // 用 navigateTo 保留返回栈，用户可以退回原来那只猫
    wx.navigateTo({ url: `/pages/genealogy/detailCat/detailCat?cat_id=${cat_id}` });
  },

  // 重算页面显示的热度：人气值 + 内容分 × 时间衰减（公式见 utils/hotScore.js）。
  // 单独抽出来是因为 cat 和页面设置是两条并行异步，谁先到都要能补算一次。
  recalcHot() {
    const cat = this.data.cat;
    if (!cat) return;
    const rules = this.jsData.hotRules || hotScore.DEFAULTS;
    const hot = hotScore.computeHot(cat, rules);
    if (hot !== this.data.hot) this.setData({ hot });
  },

  async loadCat() {
    let { result: cat } = await app.cloud.db.collection('cat').findOne({
      _id: this.jsData.cat_id,
      deleted: { $ne: 1 }
    });    if (!cat && isDemoMode()) {
      cat = getDemoCat(this.jsData.cat_id);
      cat.photo = [];
      cat.characteristics = '';
      cat.habit = '';
      cat.rating = null;
    } else if (cat) {
      cat.photo = [];
    }
    if (!cat) {
      wx.showToast({ title: '猫咪不存在或已被移除', icon: 'none' });
      return;
    }
    cat.nickname = formatNickname(cat.nickname);
    if (!cat.characteristics) cat.characteristics = '';
    if (cat.characteristics.length) {
      cat.characteristics_string = cat.characteristics + '\n';
    } else {
      cat.characteristics_string = '';
    }
    if (cat.habit) {
      cat.characteristics_string += cat.habit;
    }
    
    const avatar = await getAvatar(cat._id);
    cat.avatar = avatar || { photo_compressed: "/pages/public/images/info/default_avatar.png" };

    if (cat.rating) {
      cat.rating.catRatings = convertRatingList(cat.rating.dimAvg || {});
    }
    this.setData({
      cat: cat
    });
    // 猫数据到手才算得出热度；设置还没到时用默认权重，设置到了会再算一次
    this.recalcHot();

    // allSettled：任一子请求失败不影响其余区块，也不阻断 onLoad 里 canUpload/canComment 等权限写入
    await Promise.allSettled([
      this.reloadPhotos(),
      this.loadCommentCount(),
      this.loadRelations(),
      this.reloadCatBadge(),
      this.getMedicalTimeline(cat._id),
    ]);

    var query = wx.createSelectorQuery();
    query.select('#info-box').boundingClientRect();
    query.exec((res) => {
      console.log("[loadCat] - ", res[0]);
      if (!res[0]) {
        return;
      }
      this.jsData.infoHeight = res[0].height;
    })
  },

  // 更新关系列表
  async loadRelations() {
    var cat = this.data.cat;
    var relations = this.data.cat.relations;
    console.log("[loadRelations] - ", cat);
    if (!cat._id || !relations) {
      return false;
    }

    const ids = relations.map(r => r.cat_id);
    const [cats, avatars] = await Promise.all([
      getCatItemMulti(ids),
      getAvatar(ids)
    ]);
    for (let i = 0; i < relations.length; i++) {
      relations[i].cat = cats[i];
      if (relations[i].cat) {
        relations[i].cat.avatar = avatars[i];
      }
    }

    console.log("[loadRelations] - ", relations);

    this.setData({
      "cat.relations": relations,
    });
  },

  async reloadPhotos() {
    // photoStep/albumStep 依赖页面设置，先等设置（与 loadCat 并行加载，通常命中缓存）
    if (this.jsData.settingsPromise) await this.jsData.settingsPromise;
    // 这些是精选照片
    const qf = {
      cat_id: this.jsData.cat_id,
      verified: true,
      best: true
    };
    this.jsData.photoMax = (await app.cloud.db.collection('photo').count(qf)).result;
    await Promise.all([
      this.loadMorePhotos(),
      this.reloadAlbum(),
    ]);
  },

  async loadCommentCount() {
    this.setData({
      "cat.comment_count": await getCatCommentCount(this.jsData.cat_id)
    });
  },

  async reloadAlbum() {
    // 下面是相册的
    const qf_album = {
      cat_id: this.jsData.cat_id,
      verified: true
    };
    this.jsData.albumMax = (await app.cloud.db.collection('photo').count(qf_album)).result;
    this.jsData.album_raw = [];
    await this.loadMoreAlbum();
    this.setData({
      albumMax: this.jsData.albumMax
    });
  },

  async loadMorePhotos() {
    // 防止滑动轮播与相册预览预载同时触底时重复拉取（上游 v2.5.2 修复）
    if (this.jsData.loadingPhotos) return false;
    var cat = this.data.cat;
    // 给这个参数是防止异步
    if (this.data.cat.photo.length >= this.jsData.photoMax) {
      return false;
    }
    this.jsData.loadingPhotos = true;
    try {
      const qf = {
        cat_id: this.jsData.cat_id,
        verified: true,
        best: true
      };
      const step = this.jsData.page_settings.photoStep;
      const now = cat.photo.length;

      // wx.showLoading({
      //   title: '加载中...',
      //   mask: true
      // })

      let { result: res } = await app.cloud.db.collection('photo').find(
        qf,
        // _id 作次级排序键，避免 mdate 相同时分页顺序漂移导致重复
        { sort: { mdate: -1, _id: 1 }, skip: now, limit: step } // 按时间倒序，先展示最新的
      )
      console.log("[loadMorePhotos] -", res);
      const offset = cat.photo.length;
      res.forEach((p, i) => {
        p.index = offset + i; // 把index加上，gallery预览要用到
      });
      // 签名处理：并行签名，避免逐张 await 串行拖慢首屏
      await Promise.all(res.map(async p => {
        if (p.photo_id) {
          p.photo_id = await signCosUrl(p.photo_id);
        }
        if (p.photo_compressed) {
          p.photo_compressed = await signCosUrl(p.photo_compressed);
        }
      }));
      cat.photo = appendUnique(cat.photo, res);
      // 只回传变化的照片列表，不再整对象重发 cat
      this.setData({
        'cat.photo': cat.photo
      });
    } finally {
      this.jsData.loadingPhotos = false;
    }
  },

  bindTapFeedback() {
    wx.navigateTo({
      url: '/pages/genealogy/feedbackDetail/feedbackDetail?cat_id=' + this.data.cat._id,
    });
  },

  bindAddPhoto() {
    wx.navigateTo({
      url: '/pages/genealogy/addPhoto/addPhoto?cat_id=' + this.data.cat._id,
    });
  },

  // 查看关系图谱
  toRelationGraph() {
    const cat_id = this.data.cat && this.data.cat._id;
    if (!cat_id) {
      wx.showToast({ title: '猫猫信息未加载', icon: 'none' });
      return;
    }
    wx.navigateTo({
      url: '/pages/genealogy/detailCat/relationGraph/relationGraph?cat_id=' + cat_id,
    });
  },

  bindRating() {
    wx.navigateTo({
      url: '/pages/genealogy/detailCat/ratingDetail/ratingDetail?cat_id=' + this.data.cat._id,
    });
  },

  async bindTapPhoto(e) {
    wx.showLoading({
      title: '正在加载...',
      mask: true,
    })
    this.currentImg = e.currentTarget.dataset.index;
    // 预览到最后preload张照片时预加载
    const preload = this.jsData.page_settings.galleryPreload;
    this.jsData.whichGallery = e.currentTarget.dataset.kind;
    if (this.jsData.whichGallery == 'best') {
      if (this.data.cat.photo.length - this.currentImg <= preload) await this.loadMorePhotos(); //preload
      var photos = this.data.cat.photo;
    } else if (this.jsData.whichGallery == 'album') {
      if (this.jsData.album_raw.length - this.currentImg <= preload) await this.loadMoreAlbum(); // preload
      var photos = this.jsData.album_raw;
    }

    this.setData({
      showGallery: true,
      galleryPhotos: photos,
      currentImg: this.currentImg,
    });
    wx.hideLoading();
  },

  async bindGalleryChange(e) {
    const index = e.detail.current;
    this.currentImg = index; // 这里得记一下，保存的时候需要
    // preload逻辑
    const preload = this.jsData.page_settings.galleryPreload;
    const photo_count = this.data.galleryPhotos.length;
    if (this.jsData.whichGallery == 'best' && photo_count - index <= preload && photo_count < this.jsData.photoMax) {
      console.log("[bindGalleryChange] - 加载更多精选图");
      await this.loadMorePhotos(); //preload

      var photos = this.data.cat.photo;
    } else if (this.jsData.whichGallery == 'album' && photo_count - index <= preload && photo_count < this.jsData.albumMax) { //album
      await this.loadMoreAlbum(); // preload
      var photos = this.jsData.album_raw;
    } else {
      return;
    }

    this.setData({
      galleryPhotos: photos,
    });
  },

  bindImageLoaded(e) {
    // wx.hideLoading();
  },

  // 下面开始加载相册咯
  // 相册和上面的photo不同的地方在于，有没有best=true这个条件
  // 而且相册的东西还要再处理一下，分开拍摄年月
  async loadMoreAlbum() {
    if (this.jsData.loadingAlbum) {
      return false;
    }

    if (this.jsData.album_raw.length >= this.jsData.albumMax) {
      this.setData({
        bottomText: config.text.detail_cat.bottom_text_end
      })
      return false;
    }
    const qf = {
      cat_id: this.jsData.cat_id,
      verified: true
    };
    const step = this.jsData.page_settings.albumStep;
    const now = this.jsData.album_raw.length;


    this.jsData.loadingAlbum = true;
    try {
    const orderItem = photoOrder[this.data.photoOrderSelected];

    let res;
    // 使用聚合查询来排序(同一月份内按收录时间倒序)
    if (orderItem.key === 'shooting_date') {
      const sortOrder = orderItem.order === 'asc' ? 1 : -1;
      res = (await app.cloud.db.collection('photo').aggregate([
        { $match: qf },
        // 提取月份 (YYYY-MM)
        { $addFields: { month: { $substr: ["$shooting_date", 0, 7] } } },
        // 先按月份排序，同月份内按收录时间倒序（最近收录在前）
        { $sort: { month: sortOrder, mdate: -1, _id: 1 } },
        { $skip: now },
        { $limit: step }
      ])).result;
    } else {
      // 按收录时间排序
      const sortOrder = orderItem.order === 'asc' ? 1 : -1;
      res = (await app.cloud.db.collection('photo').find(
        qf, 
        { 
          // _id 作为次级排序键：批量导入的照片 mdate 完全相同，
          // 只按 mdate 排序时顺序不稳定，分页会取到重复/漏掉照片
          sort: { mdate: sortOrder, _id: 1 }, 
          skip: now, 
          limit: step 
        }
      )).result;
    }

    const offset = this.jsData.album_raw.length;
    res.forEach((p, i) => {
      p.index = offset + i; // 把index加上，gallery预览要用到
    });
    // 签名处理：并行签名，避免逐张 await 串行拖慢相册展示
    await Promise.all(res.map(async p => {
      if (p.photo_id) {
        p.photo_id = await signCosUrl(p.photo_id);
      }
      if (p.photo_compressed) {
        p.photo_compressed = await signCosUrl(p.photo_compressed);
      }
    }));
    this.jsData.album_raw = appendUnique(this.jsData.album_raw, res);
    this.updateAlbum();
    } finally {
      this.jsData.loadingAlbum = false;
    }
  },

  async updateAlbum() {
    // 为了页面显示，要把这个结构处理一下
    // 先按日期分类，分为拍摄日期、上传日期
    var orderIdx = this.data.photoOrderSelected;
    var orderKey = photoOrder[orderIdx].key;
    var group = {};
    for (const pic of this.jsData.album_raw) {
      var date;
      if (orderKey == 'shooting_date') {
        // 按年月分组（取前7字符），保持相册展示整洁，排序依赖完整年月日
        date = pic.shooting_date ? pic.shooting_date.substring(0, 7) : null;
        // 没有拍摄日期的照片（早期新猫上报没带拍摄日期）不能丢：退回按收录时间归组
        if (!date && pic.mdate) date = formatDate(pic.mdate, 'yyyy-MM');
      } else if (orderKey == 'mdate') {
        date = formatDate(pic.mdate, 'yyyy-MM');
      }
      if (!date) {
        continue;
      }
      if (!(date in group)) {
        group[date] = [];
      }
      group[date].push(pic);
    }
    // 下面整理一下，变成页面能展示的
    var result = [];
    var keys = Object.keys(group);
    var order = photoOrder[orderIdx].order == 'asc' ? 1 : -1;
    keys.sort((a, b) => order * a.localeCompare(b));
    for (const key of keys) {
      const shooting_date = key.split('-');
      var birth = this.data.cat.birthday;
      var age = [-1, -1];
      if (birth && orderKey == 'shooting_date') {
        birth = birth.split('-');
        var month = parseInt(shooting_date[1]) - parseInt(birth[1]);
        var year = parseInt(shooting_date[0]) - parseInt(birth[0]);
        if (month < 0) {
          month += 12;
          year -= 1;
        }
        age[0] = year;
        age[1] = month;
      }
      result.push({
        date: shooting_date,
        photos: group[key],
        age: age
      });
    }
    this.jsData.loadingAlbum = false;
    this.setData({
      album: result
    });
  },

  bindphotoOrderChange(e) {
    var selected = e.detail.value;
    this.setData({
      photoOrderSelected: selected
    }, function () {
      this.reloadAlbum();
    })
  },

  // 处理主容器滑动时的行为
  // 胶囊位置因机型而异，只能 JS 读；算好后挂到 page 上，导航栏与滚动容器让位都用它
  initNavMetrics() {
    const win = wx.getWindowInfo();
    const capsule = wx.getMenuButtonBoundingClientRect();
    const statusBar = win.statusBarHeight || 20;
    const platform = (wx.getDeviceInfo ? wx.getDeviceInfo() : wx.getSystemInfoSync()).platform;
    const rowHeight = platform === 'android' ? 48 : 44;
    const navH = Math.max(statusBar + rowHeight, capsule.bottom + (capsule.top - statusBar));
    this.jsData.navH = navH;
    this.setData({
      navStyle: `--nav-h: ${navH}px; --nav-bottom: ${navH}px; --cap-top: ${capsule.top}px; --cap-h: ${capsule.height}px;`,
    });
  },

  // 返回：从分享卡片直接进来时没有上一页，回首页
  navBack() {
    if (getCurrentPages().length > 1) wx.navigateBack();
    else wx.switchTab({ url: '/pages/genealogy/genealogy' });
  },

  bindContainerScroll(e) {
    // 照片（600rpx + navH，铺到状态栏下）完全滚出导航栏后实底化：状态栏文字转黑才不会看不见
    const heroPx = HERO_HEIGHT_RPX * (this.jsData.heights.rpx2px || 0.5);
    const solid = (e.detail.scrollTop || 0) > heroPx + (this.jsData.navH || 0);
    if (solid !== this.data.navSolid) {
      this.setData({ navSolid: solid });
      wx.setNavigationBarColor({
        frontColor: solid ? '#000000' : '#ffffff',
        backgroundColor: solid ? '#f7f6f4' : '#0C5F03',
        animation: { duration: 200 },
      });
    }

    const rpx2px = this.jsData.heights.rpx2px;
    // 先保证这两个数字拿到了，再开始逻辑
    if (rpx2px && this.jsData.infoHeight) {
      const showHoverHeader = this.data.showHoverHeader;
      // 这个是rpx为单位的
      const to_top = e.detail.scrollTop / rpx2px;
      // 判断是否要显示/隐藏悬浮标题（精选图的高度+信息栏的高度）
      const hover_thred = 470 + (this.jsData.infoHeight / rpx2px);
      if ((to_top > hover_thred && showHoverHeader == false) || (to_top < hover_thred && showHoverHeader == true)) {
        this.setData({
          showHoverHeader: !showHoverHeader
        });
      }
    }
  },

  // 喵 ID 卡：打开 poster 组件（单页卡片、换照片、保存与分享）
  bingMpTap() {
    const poster = this.selectComponent("#poster");
    if (poster) poster.startDrawing();
  },

  showPopTip(e) {
    let { tip } = e.currentTarget.dataset;
    wx.showToast({
      title: tip,
      icon: "none"
    });
  },

  toComment() {
    const url = `/pages/genealogy/commentBoard/commentBoard?cat_id=${this.jsData.cat_id}`
    wx.navigateTo({
      url: url,
    })
  },

  likeCountChanged(e) {
    console.log("[likeCountChanged] -", e);
    const current = e.detail.current;
    const like_count = e.detail.like_count;
    if (this.jsData.whichGallery == "best") {
      console.log("[likeCountChanged] - update best photo", e.detail);
      this.setData({
        [`cat.photo[${current}].like_count`]: like_count,
      });
    } else if (this.jsData.whichGallery == "album") {
      this.jsData.album_raw[current].like_count = like_count;
      this.updateAlbum();
    }
  },

  toRelationCat(e) {
    var cat_id = e.currentTarget.dataset.cat_id;
    const url = `/pages/genealogy/detailCat/detailCat?cat_id=${cat_id}`;
    wx.navigateTo({
      url: url,
    });
  },

  toAddRelation() {
    var cat_id = this.data.cat._id;
    const url = `/pages/manage/catManage/catManage?cat_id=${cat_id}&activeTab=relation`;
    wx.navigateTo({
      url: url,
    });
  },

  async loadUser() {
    var user = await getUser({
      nocache: true,
    });
    user = deepcopy(user);
    if (!user.userInfo) {
      user.userInfo = {};
    }
    // 处理关注
    let followedCat;
    if (!user.followCats || !user.followCats.includes(this.data.cat._id)) {
      followedCat = false;
    } else {
      followedCat = true;
    }
    this.setData({
      user,
      followedCat
    });
  },

  // 检查是否配置了徽章
  async checkBadgeDefEmpty() {
    const m = this.jsData.badgeDefMap;
    if (!Object.keys(m).length) {
      return;
    }

    this.setData({ showBadge: true });
  },

  // 更新用户的徽章库存（不需要onload）
  async reloadUserBadge() {
    if (!this.jsData.badgeDefMap) {
      this.jsData.badgeDefMap = await loadBadgeDefMap();
      await this.checkBadgeDefEmpty();
    }
    if (!this.data.user) {
      await this.loadUser();
    }
    this.setData({
      userBadges: await loadUserBadge(this.data.user.openid, this.jsData.badgeDefMap, { keepZero: true }),
    });
  },

  // 赠予徽章
  async doGiveBadge() {
    if (this.jsData.badgeGiving) {
      return;
    }
    this.jsData.badgeGiving = true;
    try {
      const index = this.data.activeUserBadge;
      // 徽章列表未加载完或索引越界时不提交，直接复位选中态
      const badge = (this.data.userBadges || [])[index];
      if (!badge || !badge._id) {
        this.setData({ activeUserBadge: -1 });
        return;
      }
      const badgeDef = badge._id;
      const res = await api.giveBadge({
        catId: this.data.cat._id,
        badgeDef: badgeDef
      });
      if (res.ok) {
        wx.showToast({
          title: '赠予成功',
          icon: "success"
        });
      } else {
        wx.showToast({
          title: '赠予失败',
          icon: "error"
        });
      }

      this.setData({
        activeUserBadge: -1,
      });

      await Promise.all([
        this.reloadUserBadge(),
        this.reloadCatBadge()
      ]);
    } catch (err) {
      console.error('赠予徽章失败:', err);
      wx.showToast({
        title: '赠予失败',
        icon: "error"
      });
    } finally {
      this.jsData.badgeGiving = false;
    }
  },

  // 点击赠予徽章
  async toGiveBadge(e) {
    if (this.data.activeUserBadge === -1) {
      return;
    }
    await this.doGiveBadge();
  },

  // 点击获取徽章
  async toGetBadge(e) {
    wx.navigateTo({
      url: '/pages/packageA/pages/info/badge/badge',
    });
  },

  // 更新猫的徽章，TODO(zing): 减少调用次数，考虑做个中间表
  async reloadCatBadge() {
    const catId = this.data.cat._id;
    if (!this.jsData.badgeDefMap) {
      this.jsData.badgeDefMap = await loadBadgeDefMap();
      await this.checkBadgeDefEmpty();
    }
    let badges = await loadCatBadge(catId);
    badges.sort((a, b) => toTime(b.givenTime) - toTime(a.givenTime));
    let mergedBadges = await mergeAndSortBadges(badges, this.jsData.badgeDefMap);
    this.setData({
      catBadges: mergedBadges,
      detailBadges: badges,
    });
  },

  async bindTapUserBadge(e) {
    let { index } = e.currentTarget.dataset;
    if (this.data.userBadges[index].count === 0) {
      wx.showToast({
        title: '请先获取该徽章~',
        icon: "none"
      });
      return;
    }
    if (this.data.activeUserBadge === index) {
      index = -1;
    }
    this.setData({
      activeUserBadge: index,
    });
  },

  async showGiveBadge() {
    this.setData({
      showGiveBadge: true,
    })
  },

  async hideGiveBadge() {
    this.setData({
      showGiveBadge: false,
    })
  },

  async toBadgeDetail() {
    if (this.data.detailBadges.length === 0) {
      wx.showToast({
        title: '暂无徽章~',
        icon: 'none'
      });
      return;
    }
    // user 是异步加载的：未回来时先补拉一次，避免读 this.data.user.openid 抛错
    if (!this.data.user || !this.data.user.openid) {
      try {
        await this.loadUser();
      } catch (e) {
        console.warn('[toBadgeDetail] 加载用户信息失败:', e);
      }
    }
    // 新开一个页面，用缓存来传值
    wx.setStorageSync('cat-badge-info', {
      catName: this.data.cat.name,
      userOpenid: (this.data.user && this.data.user.openid) || ''
    });
    wx.setStorageSync('cat-badge-detail', this.data.detailBadges);
    // 跳转
    wx.navigateTo({
      url: '/pages/genealogy/detailCat/badgeDetail/badgeDetail',
    });
  },

  // 展示弹窗
  showBadgeModal(e) {
    const { index } = e.currentTarget.dataset;
    const badge = this.data.catBadges[index];
    const modal = {
      show: true,
      title: "徽章详情",
      name: badge.name,
      img: badge.img,
      desc: badge.desc,
      level: badge.level,
      tip: `共拥有${badge.count}枚`,
    };
    this.setData({ modal });
  },
  hideBadgeModal() {
    // Page 没有 triggerEvent；按 badgeModal 的 show 字段复位弹层
    this.setData({
      'modal.show': false,
    });
  },
  bindDetailRating(e) {
    let { showDetailRating } = this.data;

    this.setData({
      showDetailRating: !showDetailRating,
    });
    if (!showDetailRating) {
      this.drawRatingRadar();
    }
  },

  // 五维评分雷达图（canvas 2d）：把 cat.rating.catRatings 画成五边形，空评时画空圈
  drawRatingRadar() {
    try {
      const cats = (this.data.cat && this.data.cat.rating && this.data.cat.rating.catRatings) || [];
      if (!cats.length) return;
      const query = wx.createSelectorQuery();
      query.select('#rating-radar').fields({ node: true, size: true }).exec((res) => {
        if (!res || !res[0] || !res[0].node) return;
        const canvas = res[0].node;
        const ctx = canvas.getContext('2d');
        let dpr = 2;
        try {
          dpr = (wx.getWindowInfo && wx.getWindowInfo().pixelRatio) || wx.getSystemInfoSync().pixelRatio || 2;
        } catch (e) {}
        const w = res[0].width;
        const h = res[0].height;
        canvas.width = w * dpr;
        canvas.height = h * dpr;
        ctx.scale(dpr, dpr);
        ctx.clearRect(0, 0, w, h);

        const cx = w / 2;
        const cy = h / 2 + 6;
        const radius = Math.min(w, h) / 2 - 30;
        const n = cats.length;
        const angle = (i) => -Math.PI / 2 + i * 2 * Math.PI / n;
        const max = 5;

        // 同心网格
        ctx.lineWidth = 1;
        ctx.strokeStyle = 'rgba(12,95,3,0.12)';
        for (let ring = 1; ring <= 4; ring++) {
          const r = radius * ring / 4;
          ctx.beginPath();
          for (let i = 0; i <= n; i++) {
            const a = angle(i % n);
            const x = cx + r * Math.cos(a);
            const y = cy + r * Math.sin(a);
            if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
          }
          ctx.stroke();
        }

        // 轴线 + 维度标签
        ctx.font = '10px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (let i = 0; i < n; i++) {
          const a = angle(i);
          const x = cx + radius * Math.cos(a);
          const y = cy + radius * Math.sin(a);
          ctx.strokeStyle = 'rgba(12,95,3,0.12)';
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(x, y);
          ctx.stroke();
          const lx = cx + (radius + 16) * Math.cos(a);
          const ly = cy + (radius + 16) * Math.sin(a);
          ctx.fillStyle = '#55605A';
          ctx.fillText(cats[i].name, lx, ly);
        }

        // 数据多边形
        ctx.beginPath();
        for (let i = 0; i <= n; i++) {
          const idx = i % n;
          const a = angle(idx);
          const val = Math.max(0, Math.min(max, cats[idx].score || 0));
          const r = radius * val / max;
          const x = cx + r * Math.cos(a);
          const y = cy + r * Math.sin(a);
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.fillStyle = 'rgba(20,128,31,0.18)';
        ctx.fill();
        ctx.strokeStyle = '#14801F';
        ctx.lineWidth = 2;
        ctx.stroke();

        // 数据点
        for (let i = 0; i < n; i++) {
          const a = angle(i);
          const val = Math.max(0, Math.min(max, cats[i].score || 0));
          const r = radius * val / max;
          const x = cx + r * Math.cos(a);
          const y = cy + r * Math.sin(a);
          ctx.beginPath();
          ctx.arc(x, y, 3, 0, 2 * Math.PI);
          ctx.fillStyle = '#0C5F03';
          ctx.fill();
        }
      });
    } catch (e) {
      console.warn('[detailCat] 雷达图绘制失败', e);
    }
  },

  async followCat() {
    if (this.jsData.updatingFollowCats) {
      return;
    }

    // 如果关注过多，禁止再继续新增关注（达到上限就不能再加）
    // user 要等 loadUser 回来才有值：关注按钮现在是常驻入口，加载中点一下不能崩
    let { followCats } = this.data.user || {};
    if (followCats && followCats.length >= max_follow_cats) {
      wx.showModal({
        title: '关注已满',
        content: `最多关注${max_follow_cats}只猫猫，请到关于页-个人中心管理已关注的猫猫。`,
      });
      return false;
    }

    this.jsData.updatingFollowCats = true;
    try {
      let { followedCat } = this.data;
      let res = await api.updateFollowCats({
        updateCmd: followedCat ? "del" : "add",
        catId: this.data.cat._id,
      })

      // 关注数不再展示（详情页去掉那一格），这里只刷自己的关注列表
      await this.loadUser();

      wx.showToast({
        title: `${followedCat ? "取关" : "关注"}${res ? "成功" : "失败"}`,
        icon: res ? "success" : "error"
      });

      // 成就：关注猫猫
      if (res && !followedCat) {
        refreshAchievements();
      }
    } catch (err) {
      console.error('关注/取关失败:', err);
      wx.showToast({ title: '操作失败，稍后再试', icon: 'none' });
    } finally {
      this.jsData.updatingFollowCats = false;
    }
  },

  // 获取统一的医疗记录时间线（包含疫苗）
  async getMedicalTimeline(cat_id) {
    try {
      const result = await api.medicalOp({
        operation: 'list',
        cat_id: cat_id
      });

      if (result?.result === true && Array.isArray(result.data)) {
        // 按日期倒序；类型名、日期、到期状态（疫苗过期 / 下次驱虫）统一由 utils/medical 算
        const medicalTimeline = sortMedicalRecords(result.data).map(formatMedicalRecord);
        this.setData({ medicalTimeline });
      }
    } catch (error) {
      console.error('获取医疗记录失败:', error);
    }
  },

  // 显示医疗记录时间线
  toMedicalDetail() {
    this.setData({
      showMedicalHistory: true
    });
  },

  // 隐藏医疗记录时间线
  hideMedicalHistory() {
    this.setData({
      showMedicalHistory: false
    });
  },

  // 打开单条医疗记录详情页（疫苗照片在这里查看，列表不默认展开图片）
  openMedicalRecord(e) {
    const recordId = e.currentTarget.dataset.id;
    if (!recordId) return;
    wx.navigateTo({
      url: '/pages/genealogy/detailCat/medicalDetail/medicalDetail?record_id=' + recordId + '&cat_id=' + this.jsData.cat_id,
    });
  },

  // 医疗记录详情页里编辑或删除后回调：回到本页时刷新时间线
  onMedicalRecordsChanged() {
    this.jsData.medicalTabOpened = true;
  },

  // 跳转猫猫管理的医疗选项卡（管理员）
  toMedicalManage() {
    this.jsData.medicalTabOpened = true;
    wx.navigateTo({
      url: '/pages/manage/catManage/catManage?cat_id=' + this.jsData.cat_id + '&activeTab=medical',
    });
  },

  // 跳转领养申请页
  toApplyAdoption() {
    wx.navigateTo({
      url: '/pages/adoption/applyAdoption/applyAdoption?cat_id=' + this.jsData.cat_id,
    });
  },
})
