import { serializeCommentPaper } from "../../utils/commentPaper";
import {
  deepcopy,
  getDateWithDiffHours,
  formatShortDate
} from "../../utils/utils";
import { gt, toTime } from "../../utils/dateQuery";
import {
  fillUserInfo,
  getUser
} from "../../utils/user";
import {
  getCatItemMulti,
  getAvatar,
  getCatBrief,
  catIdsOf
} from "../../utils/cat";
import { showTab, tabBarOnScroll, getNavBottom } from "../../utils/page";
import { signCosUrl } from "../../utils/common";

import api from "../../utils/cloudApi";
import { likeCheck, likeAdd } from "../../utils/inter";
import { hydratePhotoItems } from "../../utils/feed";
import { refreshAchievements } from "../../utils/achievement";
import {
  getRecommendedCats,
  getMajorCampus,
  getRelationIds,
} from "../../utils/recommend";
import config from "../../config";

const app = getApp();

// 每次触底加载的数量
const loadCount = 13;
// 本地缓存只留首屏附近的这些条：整份 feed 越翻越长，setStorageSync 同步写会卡 JS 线程，
// 还逼近 1MB 单 key 上限。缓存只是秒开用的快照，翻页数据靠 loadedCount 续拉
const FEED_CACHE_LIMIT = 30;
// 最多加载几天前的照片
const maxNDaysAgo = 30;
// 与 detailCat.js 的 max_follow_cats 保持一致
const maxFollowCats = 30;
// 推荐关注：还没关注时在页面主体放整块两列；关注了 1 到 recommendThreshold-1 只时放在头像栏下面横滑；
// 达到阈值就不再推荐（下次进入或刷新时生效，当场不收起，免得页面跳动）
const recommendThreshold = 10;
// 一次推荐几只：横滑条一屏差不多正好放满 4 个（名字长时可以横滑），两列整块时就是两行
const recommendCount = 4;


// 头像渐变边框
const { gradientAvatarSvg } = require('./gradientAvatar.svg.js');

Page({
  jsData: {
    loadingLock: false,
    waitingList: {
      photo: [],
      comment: [],
      news: [],
    },
    loadedCount: {
      photo: 0,
      comment: 0,
    },
    updatingFollowCats: false,
    likingLock: false,
    // 长按头像动画的 350ms 定时器（onHide/onUnload 清理）
    avatarAnimTimer: null,
    recommendLock: false,
    followingFromRecommend: false,
    // 两段内容各自的滚动位置（切换分段时用来还原）
    segScroll: [0, 0],
    segFlip: false,
    newsLoaded: false,
    newsAt: 0,
    newsLock: false,
    // 公告混入动态流（仅「全部动态」展示）：全量公告缓存与加载标记
    feedNewsAll: [],
    feedNewsLoaded: false,
    feedNewsLoading: false,
  },
  data: {
    navVars: '',
    navBottom: 0,
    // scroll-view 滚过阈值后，导航栏淡入磨砂材质
    navScrolled: false,
    feed: [],
    loadnomore: false,
    currentCatId: null,
    recommendCats: [],
    recommendLoading: false,
    recommendCold: false,

    // ── 第二段：公告（原猫抓板页合并进来） ──
    activeSeg: 0,
    feedScrollTop: 0,
    newsScrollTop: 0,
    newsList: [],
    newsList_show: [],
    newsLoading: false,
    newsRefreshing: false,
    showNewsClassTag: true,
    newsButtons: [{
      id: -1,
      name: '全部',
      checked: true,
      logo: '/pages/public/images/news/all.png'
    }, {
      id: 0,
      name: '领养',
      checked: false,
      logo: '/pages/public/images/news/adopt.png'
    }, {
      id: 1,
      name: '救助',
      checked: false,
      logo: '/pages/public/images/news/help.png'
    }, {
      id: 2,
      name: '活动',
      checked: false,
      logo: '/pages/public/images/news/activity.png'
    }, {
      id: 3,
      name: '其他',
      checked: false,
      logo: '/pages/public/images/news/other.png'
    }],
  },

  /**
   * 生命周期函数--监听页面加载
   */
  async onLoad(options) {
    this.initNavMetrics();
    // 公告已拆回独立页：旧链接 / 旧入口带的 ?seg=1 直接转去公告页
    if (options && String(options.seg) === '1') {
      wx.navigateTo({ url: '/pages/news/news' });
    }
    // 标记是否需要重新加载Feed数据
    let needRefreshFeed = true;
    let needIncrementalUpdate = false;

    // 尝试从缓存加载数据
    const cachedData = wx.getStorageSync('followFeedCache');

    // 缓存有效期（30分钟，单位为毫秒）
    const CACHE_TTL = 30 * 60 * 1000;

    if (cachedData) {
      // 检查缓存是否过期
      const now = Date.now();
      const isCacheValid = cachedData.timestamp && (now - cachedData.timestamp < CACHE_TTL);
      if (isCacheValid) {
        // 恢复缓存数据
        this.setData({
          feed: cachedData.feed || [],
          followCatsList: cachedData.followCatsList || [],
          followCats: cachedData.followCats || [],
          loadnomore: cachedData.loadnomore,
          user: cachedData.user  // 也恢复用户数据
        });

        // 恢复缓存的jsData
        if (cachedData.jsData) {
          this.jsData.loadedCount = cachedData.jsData.loadedCount || { photo: 0, comment: 0 };
          const cachedWaiting = cachedData.jsData.waitingList || {};
          // 公告队列不进缓存：公告重新拉取时按 feed 里已展示的 _id 去重再排队
          this.jsData.waitingList = {
            photo: cachedWaiting.photo || [],
            comment: cachedWaiting.comment || [],
            news: [],
          };
        }

        console.log('从缓存加载Feed数据，缓存时间：', new Date(cachedData.timestamp).toLocaleString());

        // 如果缓存有效且有数据，则使用增量更新模式
        if (cachedData.feed && cachedData.feed.length > 0) {
          needRefreshFeed = false;
          needIncrementalUpdate = true;
        }
      } else {
        console.log('缓存已过期，将重新加载数据');
        // 清除过期的缓存数据，重置feed
        this.resetFeedData();
      }
    }

    // 1. 首先加载用户信息，因为其他函数依赖于此
    await this.loadUser();

    // 2. 然后加载关注的猫咪列表
    await this.loadFollowCats();

    // 3. 猫咪详情需要在获取关注列表后加载
    await this.loadFollowCatsDetail();

    // 3.5 关注较少时，补充「推荐关注」（不阻塞动态流加载）
    this.loadRecommend({ force: !!(options && options.forceRecommend) });

    // 4. 根据情况加载Feed数据
    if (needRefreshFeed) {
      // 完全重新加载Feed数据
      await this.loadMoreFeed();
    } else if (needIncrementalUpdate) {
      // 只加载新的数据
      await this.loadLatestFeed();
    }

    this.setData({
      refreshing: false
    });

    // 缓存当前数据
    this._saveDataToCache();
  },

  /**
   * 生命周期函数--监听页面初次渲染完成
   */
  // 顶部四入口：公告跳猫抓板、课堂跳猫猫科普、乐园进猫乐园；招募暂未上线先占位
  openHub(e) {
    const key = e.currentTarget.dataset.key;
    if (key === "notice") {
      wx.navigateTo({ url: "/pages/news/news" });
      return;
    }
    if (key === "class") {
      wx.navigateTo({ url: "/pages/news/sciDetail/sciDetail" });
      return;
    }
    if (key === "park") {
      wx.navigateTo({ url: "/pages/joy/joy" });
      return;
    }
    if (key === "recruit") {
      wx.showToast({ title: "猫友招募即将上线", icon: "none" });
    }
  },

  onReady() {

  },

  // 胶囊位置因机型而异，只能在 JS 里读；算好后以 CSS 变量挂到根节点，供自绘导航栏使用
  // --nav-bar-h = 胶囊行高 + 大标题额外占的 24rpx：栏底边要让过大标题，标题才不会贴到内容上
  initNavMetrics() {
    const capsule = wx.getMenuButtonBoundingClientRect();
    const navBottom = getNavBottom();
    const navBarH = navBottom + 12;
    this.setData({
      navBottom,
      navVars: `--cap-top: ${capsule.top}px; --cap-h: ${capsule.height}px; --nav-bottom: ${navBottom}px; --nav-bar-h: ${navBarH}px;`,
    });
  },

  /**
   * 生命周期函数--监听页面显示
   */
  // 只在跨阈值时 setData，避免滚动中频繁派发
  onNavScroll(e) {
    const top = e.detail.scrollTop || 0;
    const scrolled = top > 2;
    if (scrolled !== this.data.navScrolled) this.setData({ navScrolled: scrolled });
    tabBarOnScroll(this, top);
    // 记下当前分段滚到哪儿，切回来时还原（只在 jsData 里记，不 setData，免得打断滚动）
    const id = e.currentTarget.id;
    if (id === 'comment-list') this.jsData.segScroll[0] = top;
    else if (id === 'news-list') this.jsData.segScroll[1] = top;
  },

  // 切换分段：动态 / 公告
  switchSeg(e) {
    const index = Number(e.currentTarget.dataset.index);
    if (index === this.data.activeSeg) {
      return;
    }
    // 两个 scroll-view 同时存在，切走时不会自动滚回顶部。先切段让它显示出来，
    // 下一帧再把各自记住的位置还回去（隐藏状态下设 scroll-top 不生效）
    const key = index === 0 ? 'feedScrollTop' : 'newsScrollTop';
    const top = this.jsData.segScroll[index] || 0;
    this.setData({ activeSeg: index }, () => {
      if (top <= 0) {
        return;
      }
      // 交错半个像素：值必须和上次不同，scroll-top 才会被重新应用
      this.jsData.segFlip = !this.jsData.segFlip;
      this.setData({ [key]: top + (this.jsData.segFlip ? 0.5 : 0) });
    });
    // 公告段首次进入才拉数据；之后 1 分钟内不重复拉
    if (index === 1 && (!this.jsData.newsLoaded || Date.now() - this.jsData.newsAt > 60 * 1000)) {
      this.getNews();
    }
  },

  // 下拉刷新公告段
  async onNewsRefresh() {
    this.setData({ newsRefreshing: true });
    await this.getNews();
    this.setData({ newsRefreshing: false });
  },

  // 公告列表
  async getNews() {
    if (this.jsData.newsLock) {
      return;
    }
    this.jsData.newsLock = true;
    if (!this.data.newsList.length) {
      this.setData({ newsLoading: true });
    }
    try {
      const { result } = await app.cloud.db.collection('news').find({}, { sort: { date: -1 }, limit: 200 });
      const list = Array.isArray(result) ? result : [];
      await Promise.all(list.map(async item => {
        if (!item) return;
        if (item.coverPath) item.coverPath = await signCosUrl(item.coverPath).catch(() => '');
        item.sdate = formatShortDate(item.date);
      }));
      await this.attachNewsCatInfo(list);
      this.jsData.newsLoaded = true;
      this.jsData.newsAt = Date.now();
      this.setData({ newsList: list });
      this.filterNews();
    } catch (err) {
      console.error('公告加载失败', err);
      wx.showToast({ title: '公告加载失败，请重试', icon: 'none' });
    } finally {
      this.jsData.newsLock = false;
      this.setData({ newsLoading: false });
    }
  },

  // 关联猫猫：批量补全名字和头像；读取失败时 getCatBrief 返回空，公告列表照常显示
  async attachNewsCatInfo(list) {
    if (!Array.isArray(list) || !list.length) {
      return list;
    }
    const briefs = await getCatBrief([].concat(...list.map(catIdsOf)));
    for (const item of list) {
      if (item) {
        item.cats = catIdsOf(item).map(id => briefs[id]).filter(Boolean);
      }
    }
    return list;
  },

  // 按分类筛选（全部时卡片上才显示分类标签，避免重复）
  filterNews() {
    let button_chosen = '全部';
    const buttons = this.data.newsButtons;
    for (let i = 0; i < buttons.length; i++) {
      if (buttons[i].checked) {
        button_chosen = buttons[i].name;
      }
    }
    this.setData({ showNewsClassTag: button_chosen === '全部' });
    if (button_chosen === '全部') {
      this.setData({ newsList_show: this.data.newsList });
      return;
    }
    const newsList_show = this.data.newsList.filter(item => item.class === button_chosen);
    this.setData({ newsList_show });
  },

  radioButtonTap(e) {
    const id = e.currentTarget.dataset.id;
    const buttons = this.data.newsButtons.map(item => ({
      ...item,
      checked: item.id == id,
    }));
    this.setData({ newsButtons: buttons });
    this.filterNews();
  },

  clickNews(e) {
    const news_id = e.currentTarget.dataset.news_id;
    wx.navigateTo({
      url: '/pages/news/detailNews/detailNews?news_id=' + news_id,
    });
  },

  onShow() {
    // 切换自定义tab
    showTab(this);
  },

  /**
   * 生命周期函数--监听页面隐藏
   */
  onHide() {
    // 页面隐藏时保存数据到缓存
    clearTimeout(this.jsData.avatarAnimTimer);
    this._saveDataToCache();
  },

  /**
   * 生命周期函数--监听页面卸载
   */
  onUnload() {
    // 页面卸载时保存数据到缓存
    clearTimeout(this.jsData.avatarAnimTimer);
    this._saveDataToCache();
  },

  /**
   * 页面相关事件处理函数--监听用户下拉动作
   */
  async onPullDownRefresh() {
    // 清除缓存数据
    wx.removeStorageSync('followFeedCache');

    // scroll-view 原生下拉刷新：用 refresher-triggered 绑定的 refreshing 状态复位
    this.setData({ refreshing: true });

    // 重置队列与计数，统一交给 onLoad 走一次全新加载；
    // 不能在这里调 resetFeedData()——它会自己触发一次 loadMoreFeed 并抢占 loadingLock，
    // 与 onLoad 里的加载相撞，反而可能刷成空白
    this.jsData.waitingList = { photo: [], comment: [], news: [] };
    this.jsData.loadedCount = { photo: 0, comment: 0 };
    // 下拉刷新时公告一并重拉
    this.jsData.feedNewsAll = [];
    this.jsData.feedNewsLoaded = false;
    this.jsData.feedNewsLoading = false;
    this.setData({ feed: [], loadnomore: false });

    try {
      await this.onLoad({ forceRecommend: true });
    } finally {
      this.setData({ refreshing: false });
    }
  },

  /**
   * 页面上拉触底事件的处理函数
   */
  onReachBottom() {

  },

  /**
   * 用户点击右上角分享
   */
  onShareAppMessage() {
    return {
      title: config.text.app_name + ' · 喵友圈',
      path: '/pages/followFeed/followFeed',
    };
  },

  onShareTimeline() {
    return { title: config.text.app_name + ' · 喵友圈' };
  },

  async loadUser() {
    var user = await getUser({
      nocache: true,
    });
    user = deepcopy(user);
    if (!user.userInfo) {
      user.userInfo = {};
    }
    this.setData({
      user,
    });
  },

  async loadFollowCats() {
    let { openid } = this.data.user;
    // 获取用户的关注列表
    const userRecord = (await app.cloud.db.collection('user').findOne({
      openid: openid
    }, { projection: { followCats: 1 } })).result;
    const followCats = Array.isArray(userRecord && userRecord.followCats) ? userRecord.followCats : [];

    console.log(followCats);
    // 重置一下，便于下拉刷新用
    this.setData({ followCats, feed: [], loadnomore: false });
    this.jsData.waitingList = {
      photo: [],
      comment: [],
      news: [],
    };
    this.jsData.loadedCount = {
      photo: 0,
      comment: 0,
    };
  },

  // 加载关注猫列表的详细信息
  async loadFollowCatsDetail() {
    const { followCats } = this.data;

    if (!followCats || followCats.length === 0) {
      this.setData({ followCatsList: [] });
      return;
    }

    // 加载关注列表，用于顶部展示
    const followCatsList = (await getCatItemMulti(followCats)).filter(cat => cat && cat._id);

    // 获取当前时间和 maxNDaysAgo 天前的时间
    const maxCreateDate = getDateWithDiffHours(-1 * maxNDaysAgo * 24);

    // 批量获取所有关注猫的最新照片（一次查询）
    const latestPhotosQuery = await app.cloud.db.collection('photo').find({
      cat_id: { $in: followCats },
      verified: true,
      create_date: gt(maxCreateDate),
    }, {
      sort: { create_date: -1 },
    })

    // 批量获取所有关注猫的最新评论（一次查询）
    const latestCommentsQuery = await app.cloud.db.collection('comment').find({
      cat_id: { $in: followCats },
      deleted: { $ne: true },
      photo_id: { $exists: false },
      create_date: gt(maxCreateDate),
    }, {
      sort: { create_date: -1 },
    })

    // 并行执行两个批量查询
    const [latestPhotosResult, latestCommentsResult] = await Promise.all([
      latestPhotosQuery,
      latestCommentsQuery
    ]);

    const latestPhotos = latestPhotosResult.result;
    // 双保险：照片评论不作为便利贴动态展示（云端 $exists 过滤之外的客户端兜底）
    const latestComments = (latestCommentsResult.result || []).filter(c => !c.photo_id);

    // 并行获取所有猫咪的头像
    const avatars = await getAvatar(followCatsList.map(cat => cat._id));

    // 将头像信息添加到猫咪对象中
    followCatsList.forEach((cat, index) => {
      cat.avatar = avatars[index];
      cat.unfollowed = false; // 默认未取关
      // 找出该猫的最新照片
      const catLatestPhoto = latestPhotos.find(photo => photo.cat_id === cat._id);
      // 找出该猫的最新评论
      const catLatestComment = latestComments.find(comment => comment.cat_id === cat._id);
      // 记录最近照片，评论的创建时间
      cat.latestTime = Math.max(
        catLatestPhoto ? toTime(catLatestPhoto.create_date) : 0,
        catLatestComment ? toTime(catLatestComment.create_date) : 0
      );

      // 动态改变不同状态猫的svg颜色 => 旧动态：#ccc；新动态：#gradient
      const hasNewDynamic = (catLatestPhoto && new Date(catLatestPhoto.create_date) > maxCreateDate) ||
        (catLatestComment && new Date(catLatestComment.create_date) > maxCreateDate);

      cat.svgImg = hasNewDynamic
        ? (cat._id === this.data.currentCatId)
          ? gradientAvatarSvg('url(#gradient)', '5, 15') // 选中状态
          : gradientAvatarSvg('url(#gradient)', '0')     // 有新动态，未选中
        : gradientAvatarSvg('#ccc');                     // 无新动态

      cat.selected = hasNewDynamic && (cat._id === this.data.currentCatId);
    });

    // 按最新动态时间排序
    followCatsList.sort((a, b) => b.latestTime - a.latestTime);
    console.log('关注列表', followCatsList);
    this.setData({ followCatsList: followCatsList });
  },

  // 加载「推荐关注」：关注少于 recommendThreshold 只时才展示
  async loadRecommend(options = {}) {
    const { followCats } = this.data;
    if (followCats && followCats.length >= recommendThreshold) {
      this.setData({ recommendCats: [] });
      return [];
    }
    if (this.jsData.recommendLock) {
      return [];
    }

    this.jsData.recommendLock = true;
    if (!this.data.recommendCats.length) {
      this.setData({ recommendLoading: true });
    }

    try {
      const followCatsList = this.data.followCatsList || [];
      const cats = await getRecommendedCats({
        followedIds: followCats || [],
        campus: getMajorCampus(followCatsList),
        relationIds: getRelationIds(followCatsList),
        limit: recommendCount,
        rotate: !!options.rotate,
        force: !!options.force,
      });
      // 换一批时保留已点过「关注」的卡片状态没有意义，直接整批替换。
      // 版式（两列整块 / 横滑条）也在这里定下，之后在卡片上关注、取关都不切版式
      this.setData({ recommendCats: cats, recommendCold: !(followCats && followCats.length) });
      return cats;
    } catch (err) {
      console.error('加载推荐猫猫失败:', err);
      this.setData({ recommendCats: [] });
      return [];
    } finally {
      this.jsData.recommendLock = false;
      this.setData({ recommendLoading: false });
    }
  },

  // 换一批
  shuffleRecommend() {
    if (this.jsData.recommendLock) {
      return;
    }
    this.loadRecommend({ rotate: true });
  },

  // 推荐卡片上关注 / 再点一次取消关注。
  // 只在原地切换按钮状态、刷新顶部头像栏，不清空重拉动态流（清空会整页闪白、滚动位置跳回）；
  // 新关注猫的动态在下拉刷新或下次进入时并进来，和长按头像取关的处理一致。
  async followFromRecommend(e) {
    const { catid, index } = e.currentTarget.dataset;
    if (!catid || this.jsData.followingFromRecommend) {
      return;
    }

    const { followCats = [] } = this.data;
    const card = this.data.recommendCats[index];
    if (!card || card._id !== catid) {
      return;
    }
    const unfollow = !!card.followed;
    if (!unfollow && followCats.length >= maxFollowCats) {
      wx.showModal({
        title: '关注已满',
        content: `最多关注 ${maxFollowCats} 只猫猫，请到关于页-个人中心管理已关注的猫猫。`,
      });
      return;
    }

    this.jsData.followingFromRecommend = true;
    const key = `recommendCats[${index}].followed`;
    // 先切按钮，失败再切回来，点下去立刻有反馈
    this.setData({ [key]: !unfollow });

    try {
      const res = await api.updateFollowCats({
        updateCmd: unfollow ? "del" : "add",
        catId: catid,
      });
      if (!res) {
        throw new Error('updateFollowCats 返回空');
      }

      this.setData({
        followCats: unfollow
          ? followCats.filter(id => id !== catid)
          : followCats.concat(catid),
      });
      wx.showToast({ title: unfollow ? '已取消关注' : '关注成功', icon: 'success' });

      if (!unfollow) {
        // 成就：关注猫猫
        refreshAchievements();
      }

      // 顶部头像栏跟着增减
      await this.loadFollowCatsDetail();
      // 原本一只没关注时动态流是空的，重拉不会闪；已有动态时不动它
      if (this.data.recommendCold) {
        this.setData({ feed: [], loadnomore: false }, () => {
          this.resetFeedData();
        });
      }

      // 关注数到了阈值也先不收起推荐区：卡片留着「已关注」，下次进入或刷新时再隐藏，避免下面的动态整体跳动
    } catch (err) {
      console.error('推荐关注失败:', err);
      this.setData({ [key]: unfollow });
      wx.showToast({ title: unfollow ? '取消失败，稍后再试' : '关注失败，稍后再试', icon: 'none' });
    } finally {
      this.jsData.followingFromRecommend = false;
    }
  },

  async _loadData(coll, catId = null) {
    let { loadedCount } = this.jsData;
    let { followCats } = this.data;
    // 每次加载每种类型数据的数量
    const limit = loadCount + 1;

    // 构建查询条件
    let whereField = {};
    let maxCreateDate = getDateWithDiffHours(-1 * maxNDaysAgo * 24);
    if (coll === 'photo') {
      whereField = {
        verified: true,
        create_date: gt(maxCreateDate),
      }
    } else if (coll === 'comment') {
      whereField = {
        deleted: { $ne: true },
        needVerify: false,
        create_date: gt(maxCreateDate),
      };
    }

    if (catId) {
      // 加载指定猫猫的数据
      whereField.cat_id = catId;
    } else {
      // 加载全部数据
      whereField.cat_id = { $in: followCats };
    }

    // 查询数据
    let { result: res } = await app.cloud.db.collection(coll).find(whereField, {
      sort: { create_date: -1 },
      skip: loadedCount[coll],
      limit: limit,
    });

    // 如果没有数据直接返回
    if (!res || res.length === 0) {
      return [];
    }
    // 预处理数据
    // 填充用户信息（可并行执行）
    let openidField = coll === 'photo' ? '_openid' : 'user_openid';
    const fillUserPromise = fillUserInfo(res, openidField, "userInfo");

    // 照片走统一加工入口（找猫 → 签图 → 点赞状态）；评论保留原逻辑
    let processed;
    if (coll === 'photo') {
      processed = await hydratePhotoItems(res, this.data.followCatsList);
    } else {
      processed = await Promise.all(res.map(async p => {
        const cat = this.data.followCatsList.find(c => c._id === p.cat_id);
        if (!cat) return null;
        p.cat = cat;
        p.datetime = formatShortDate(p.create_date);
        p.create_date = serializeCommentPaper(p).create_date;
        return p;
      }));
    }

    // 等待用户信息填充完成
    await fillUserPromise;

    // 过滤掉 cat 缺失（已取关）的项
    res = processed.filter(Boolean);
    if (!res.length) return [];

    // 照片已在 hydratePhotoItems 里批量查询点赞；评论这里补上
    if (coll === 'comment') {
      try {
        const likedArr = await likeCheck(res.map(x => x._id));
        res.forEach((p, i) => { p.liked = likedArr[i]; });
      } catch (e) {
        console.log('查询点赞状态失败', e);
      }
    }

    return res;
  },

  // 加载更多的猫猫照片和留言
  async loadMoreFeed() {
    // 防止重复加载
    if (this.jsData.loadingLock) {
      return;
    }
    this.jsData.loadingLock = true;

    try {
      let { waitingList, loadedCount } = this.jsData;
      let loadnomore = true;
      const { currentCatId } = this.data;

      // 并行加载照片和评论数据
      let photoPromise, commentPromise;

      if (currentCatId) {
        // 加载指定猫猫的数据
        if (waitingList.photo.length <= loadCount) {
          photoPromise = this._loadData("photo", currentCatId);
        }
        if (waitingList.comment.length <= loadCount) {
          commentPromise = this._loadData("comment", currentCatId);
        }
      } else {
        // 加载全部关注猫的数据
        if (waitingList.photo.length <= loadCount) {
          photoPromise = this._loadData("photo");
        }
        if (waitingList.comment.length <= loadCount) {
          commentPromise = this._loadData("comment");
        }
      }

      // 公告（仅「全部动态」）与照片/评论并行；拉取失败不影响动态流
      const newsPromise = currentCatId ? Promise.resolve() : this._loadFeedNews();

      // 并行等待数据加载完成
      let photoRes = photoPromise ? await photoPromise : [];
      let commentRes = commentPromise ? await commentPromise : [];
      await newsPromise;

      // 检查是否还有更多数据可加载
      if (photoRes.length === loadCount + 1 || commentRes.length === loadCount + 1) {
        loadnomore = false;
      }
      // 更新waiting列表和加载计数
      if (photoRes.length > 0) {
        waitingList.photo.push(...photoRes);
        loadedCount.photo += photoRes.length;
      }
      if (commentRes.length > 0) {
        loadedCount.comment += commentRes.length;  // 分页计数按原始拉取数对齐
        // 照片评论不进动态流（客户端过滤，$exists 语义不可靠）
        waitingList.comment.push(...commentRes.filter(c => !c.photo_id));
      }

      console.log(waitingList, loadnomore);
      this.setData({ loadnomore });

      // 归并排序，合并数据
      await this._sortedMerge();
    } catch (error) {
      console.error('加载Feed数据失败:', error);
    } finally {
      this.jsData.loadingLock = false;
    }
  },

  async _sortedMerge() {
    let { waitingList } = this.jsData;
    let { loadnomore } = this.data;

    // 排序优化：只在必要时进行排序
    if (waitingList.photo.length > 1) {
      waitingList.photo.sort((a, b) => toTime(b.create_date) - toTime(a.create_date));
    }
    if (waitingList.comment.length > 1) {
      waitingList.comment.sort((a, b) => toTime(b.create_date) - toTime(a.create_date));
    }
    // 公告只混入「全部动态」；点某只猫筛选（currentCatId）时不展示
    const newsQueue = this.data.currentCatId ? [] : (waitingList.news || []);

    // 创建新的数组以存储要添加的feed项
    let newFeedItems = [];

    // 需要保留的元素数量
    const keepCount = loadnomore ? 0 : 1;

    // 时间间隔设置（5分钟）
    const TIME_INTERVAL = 5 * 60 * 1000;

    // 每组最大数量限制
    const MAX_PHOTOS_PER_GROUP = 6;
    const MAX_COMMENTS_PER_GROUP = 3;

    const hasPhoto = () => waitingList.photo.length > keepCount;
    const hasComment = () => waitingList.comment.length > keepCount;

    // 三条队列（照片 / 留言 / 公告）里挑时间最新的一条；公告单独成项，不合组
    const pickType = () => {
      const p = hasPhoto() ? toTime(waitingList.photo[0].create_date) : -1;
      const c = hasComment() ? toTime(waitingList.comment[0].create_date) : -1;
      const n = newsQueue.length ? toTime(newsQueue[0].create_date) : -1;
      if (p < 0 && c < 0 && n < 0) return null;
      if (n >= p && n >= c) return 'news';
      return p >= c ? 'photo' : 'comment';
    };

    // 按时间降序归并照片 / 留言 / 公告
    while ((newFeedItems.length < loadCount || loadnomore) &&
      (hasPhoto() || hasComment() || newsQueue.length > 0)) {
      const type = pickType();
      if (!type) break;
      const latestFeedItem = newFeedItems.length > 0 ? newFeedItems[newFeedItems.length - 1] : null;

      if (type === 'news') {
        newFeedItems.push(newsQueue.shift());
        continue;
      }

      if (type === 'photo') {
        const photo = waitingList.photo.shift();
        photo.dtype = 'photo';

        // 检查是否可以合并到现有组
        const canMerge = latestFeedItem &&
          latestFeedItem.dtype === 'photo' &&
          latestFeedItem.cat._id === photo.cat_id &&
          latestFeedItem.items[0]._openid === photo._openid &&
          latestFeedItem.items.length < MAX_PHOTOS_PER_GROUP &&
          Math.abs(new Date(latestFeedItem.items[0].create_date).getTime() -
            new Date(photo.create_date).getTime()) <= TIME_INTERVAL;

        if (canMerge) {
          latestFeedItem.items.push(photo);
        } else {
          newFeedItems.push({
            _id: `photo_${Date.now()}_${Math.random()}`,
            dtype: 'photo',
            cat: photo.cat,
            items: [photo]
          });
        }
        continue;
      }

      const comment = waitingList.comment.shift();
      if (comment.photo_id) { continue; }  // 兜底：照片评论不进动态流
      comment.dtype = 'comment';

      // 检查是否可以合并到现有组
      const canMerge = latestFeedItem &&
        latestFeedItem.dtype === 'comment' &&
        latestFeedItem.cat._id === comment.cat_id &&
        latestFeedItem.items.length < MAX_COMMENTS_PER_GROUP &&
        Math.abs(new Date(latestFeedItem.items[0].create_date).getTime() -
          new Date(comment.create_date).getTime()) <= TIME_INTERVAL;

      if (canMerge) {
        latestFeedItem.items.push(comment);
      } else {
        newFeedItems.push({
          _id: `comment_${Date.now()}_${Math.random()}`,
          dtype: 'comment',
          cat: comment.cat,
          items: [comment]
        });
      }
    }
    // 更新feed数据，添加新项到现有feed中
    if (newFeedItems.length > 0) {
      const curFeed = this.data.feed;
      if (Array.isArray(curFeed)) {
        // 追加在尾部：只下发新增项（路径式 setData），不把整份 feed 重发一遍
        const updates = {};
        newFeedItems.forEach((item, i) => { updates[`feed[${curFeed.length + i}]`] = item; });
        this.setData(updates);
      } else {
        this.setData({ feed: newFeedItems.slice() });
      }
    }
  },

  // 点公告卡片 → 公告详情
  clickFeedNews(e) {
    const newsId = e.currentTarget.dataset.news_id;
    if (!newsId) return;
    wx.navigateTo({
      url: '/pages/news/detailNews/detailNews?news_id=' + newsId,
    });
  },

  // 拉取公告并加工成 feed 项，排队等 _sortedMerge 按时间混入动态流（只拉一次，下拉刷新后重置）
  async _loadFeedNews() {
    if (this.jsData.feedNewsLoading || this.jsData.feedNewsLoaded) return;
    this.jsData.feedNewsLoading = true;
    try {
      const { result } = await app.cloud.db.collection('news').find({}, { sort: { date: -1 }, limit: 200 });
      const list = (Array.isArray(result) ? result : []).filter(n => n && n._id);
      const items = await Promise.all(list.map(async n => {
        const news = Object.assign({}, n);
        if (news.coverPath) news.coverPath = await signCosUrl(news.coverPath).catch(() => '');
        news.sdate = formatShortDate(news.date);
        const raw = String(news.mainContent || '').replace(/\s+/g, ' ').trim();
        news.summary = raw.length > 90 ? raw.slice(0, 90) + '…' : raw;
        delete news.mainContent;
        return {
          _id: 'news_' + n._id,
          dtype: 'news',
          news,
          create_date: n.date,
        };
      }));
      items.sort((a, b) => toTime(b.create_date) - toTime(a.create_date));
      this.jsData.feedNewsAll = items;
      this.jsData.feedNewsLoaded = true;
      // feed 里已有的（缓存恢复的）不重复排队
      const shown = {};
      (this.data.feed || []).forEach(f => { if (f) shown[f._id] = true; });
      this.jsData.waitingList.news = items.filter(it => !shown[it._id]);
    } catch (err) {
      console.error('喵友圈公告加载失败', err);
      this.jsData.feedNewsAll = [];
    } finally {
      this.jsData.feedNewsLoading = false;
    }
  },

  // 点击猫猫卡片
  toCat(e) {
    const cat_id = e.currentTarget.dataset.cat_id;
    const detail_url = '/pages/genealogy/detailCat/detailCat';


    wx.navigateTo({
      url: detail_url + '?cat_id=' + cat_id,
    });

    // 关掉弹窗
    this.closeMenu();
  },

  // 点赞动态（照片或便利贴）
  async likeFeedItem(e) {
    const { feedIndex, itemId, itemType } = e.currentTarget.dataset;
    const feedItem = this.data.feed[feedIndex];
    if (!feedItem || this.jsData.likingLock) {
      return;
    }
    this.jsData.likingLock = true;
    try {
      const ok = await likeAdd(itemId, itemType);
      if (!ok) {
        wx.showToast({ title: '已经赞过啦', icon: 'none' });
        return;
      }
      const items = feedItem.items;
      const idx = items.findIndex(x => x._id === itemId);
      if (idx >= 0) {
        const item = items[idx];
        this.setData({
          [`feed[${feedIndex}].items[${idx}].liked`]: true,
          [`feed[${feedIndex}].items[${idx}].like_count`]: (item.like_count || 0) + 1,
        });
      }
    } catch (err) {
      console.error('点赞失败', err);
      wx.showToast({ title: '点赞失败，稍后再试', icon: 'none' });
    } finally {
      this.jsData.likingLock = false;
    }
  },

  // 跳转到猫猫的便利贴墙
  toCommentBoard(e) {
    const catId = e.currentTarget.dataset.cat_id;
    if (!catId) {
      return;
    }
    wx.navigateTo({
      url: '/pages/genealogy/commentBoard/commentBoard?cat_id=' + catId,
    });
  },

  // 打开大图
  clickPhoto(e) {
    const { photoIndex, feedIndex } = e.currentTarget.dataset;
    console.log(photoIndex, feedIndex);
    const currentItems = this.data.feed[feedIndex].items;

    const urls = currentItems.map(item => item.pic_prev);

    wx.previewImage({
      urls: urls,
      current: urls[photoIndex],
    });
  },

  // 如何引导用户去长按猫猫头像
  // 点击猫猫头像
  onCatAvatarTap(e) {
    const selectedCat = e.currentTarget.dataset.cat;
    // 对于 #gradient 头像,触发点击事件
    if (selectedCat.svgImg.includes('url(%23gradient)')) {
      // 判断是展示某只猫猫的动态，还是全部动态
      const currentCatId = selectedCat._id === this.data.currentCatId ? null : selectedCat._id;
      // 更新当前猫猫名字
      const currentCatName = currentCatId ? selectedCat.name : '';

      // 更新猫猫头像状态
      const followCatsList = this.data.followCatsList.map(cat => {
        return this.updateCatAvatarStatus(cat, selectedCat);
      });

      this.setData({
        currentCatId,
        currentCatName,
        feed: [],
        loadnomore: false,
        followCatsList,
      }, () => {
        this.resetFeedData();
      });
    } else {
      // 对于 #ccc 头像,不触发点击事件
      wx.showToast({
        title: 'ta最近没有新动态哦',
        icon: 'none',
      });
    };
  },

  // 更新猫猫头像状态 TODO: 添加dasharray过渡动画
  updateCatAvatarStatus(cat, selectedCat) {
    const statusMap = {
      selected: {
        true: gradientAvatarSvg('url(#gradient)', '5, 15'), // 选中状态
        false: gradientAvatarSvg('url(#gradient)', '0'),    // 点击另一只猫复原当前状态
      },
      unselected: gradientAvatarSvg('url(#gradient)', '0'), // 未选中状态
    };

    if (cat._id === selectedCat._id) {
      cat.selected = !cat.selected;
      cat.svgImg = statusMap.selected[cat.selected];
    } else if (cat.selected) {
      cat.selected = false;
      cat.svgImg = statusMap.unselected;
    }

    return cat;
  },

  // 重置动态数据
  resetFeedData() {
    this.jsData.waitingList = {
      photo: [],
      comment: [],
      // 已拉过的公告重新排队；还没拉过时由 loadMoreFeed 里的 _loadFeedNews 拉取
      news: (this.jsData.feedNewsAll || []).slice(),
    };
    this.jsData.loadedCount = {
      photo: 0,
      comment: 0,
    };
    this.loadMoreFeed();
  },

  closeThisCatFeed() {
    const currentCatId = this.data.currentCatId;
    // 更新猫猫头像状态
    const followCatsList = this.data.followCatsList.map(cat => {
      if (cat._id === currentCatId) {
        return this.updateCatAvatarStatus(cat, cat);
      }
      return cat;
    });

    this.setData({
      currentCatId: null,
      currentCatName: '',
      feed: [],
      loadnomore: false,
      followCatsList,
    }, () => {
      this.resetFeedData();
    });
  },

  // 长按猫猫头像
  onCatAvatarLongPress(e) {
    const selectedCat = e.currentTarget.dataset.cat;
    // 触发动画
    const followCatsList = this.data.followCatsList.map(cat => {
      if (cat._id === selectedCat._id) {
        cat.showAnimation = true;
      }
      return cat;
    });
    this.setData({ followCatsList });

    wx.vibrateShort({ type: 'medium' });

    this.setData({
      showMenu: true,
      selectedCat: selectedCat,
    });

    // 一段时间后隐藏动画；定时器记下来，onHide/onUnload 时清掉，避免卸载后 setData 报「页面不存在」
    clearTimeout(this.jsData.avatarAnimTimer);
    this.jsData.avatarAnimTimer = setTimeout(() => {
      const followCatsList = this.data.followCatsList.map(cat => {
        if (cat._id === selectedCat._id) {
          cat.showAnimation = false;
        }
        return cat;
      });
      this.setData({ followCatsList });
    }, 350);  // 0.35s后隐藏动画
  },
  closeMenu() {
    this.setData({ showMenu: false });
  },

  async toggleFollowCat(e) {
    if (this.jsData.updatingFollowCats) {
      return;
    }

    this.jsData.updatingFollowCats = true;
    try {
      let { unfollowed, catid } = e.currentTarget.dataset;
      let res = await api.updateFollowCats({
        updateCmd: unfollowed ? "add" : "del",
        catId: catid,
      });

      wx.showToast({
        title: `${unfollowed ? "关注" : "取关"}${res ? "成功" : "失败"}`,
        icon: res ? "success" : "error"
      });

      // 请求失败时不要翻转按钮状态，等用户重试
      if (!res) return;

      // 更新取消关注/继续关注按钮的颜色，
      let newUnfollowedStatus = !this.data.selectedCat.unfollowed;
      this.setData({
        'selectedCat.unfollowed': newUnfollowedStatus
      });

      // 同步更新 followCatsList 中对应的猫的属性
      let updatedCatsList = this.data.followCatsList.map(catItem => {
        if (catItem._id === catid) {
          return { ...catItem, unfollowed: newUnfollowedStatus };
        }
        return catItem;
      });
      this.setData({
        followCatsList: updatedCatsList,
        // currentCatId: newUnfollowedStatus ? null : catid,
      });

      // 成就：关注猫猫（unfollowed=true 表示本次是重新关注）
      if (unfollowed) {
        refreshAchievements();
      }

      // 如果当前是该猫动态，取关后关闭
      if (this.data.currentCatId === catid && !unfollowed) {
        this.closeThisCatFeed();
      }
    } catch (err) {
      console.error('关注/取关失败:', err);
      wx.showToast({ title: '操作失败，稍后再试', icon: 'none' });
    } finally {
      this.jsData.updatingFollowCats = false;
    }
  },

  /**
   * 保存数据到本地缓存
   */
  _saveDataToCache() {
    const feed = Array.isArray(this.data.feed) ? this.data.feed : [];
    const cacheData = {
      // 只缓存首屏附近的一段，结构不变
      feed: feed.slice(0, FEED_CACHE_LIMIT),
      followCatsList: this.data.followCatsList,
      followCats: this.data.followCats,
      loadnomore: this.data.loadnomore,
      user: this.data.user,  // 添加用户数据到缓存
      jsData: {
        loadedCount: this.jsData.loadedCount,
        waitingList: {
          photo: this.jsData.waitingList.photo,
          comment: this.jsData.waitingList.comment,
        }
      },
      timestamp: Date.now()
    };
    try {
      wx.setStorageSync('followFeedCache', cacheData);
      console.log('已保存Feed数据到缓存');
    } catch (e) {
      console.error('缓存Feed数据失败:', e);
    }
  },

  /**
   * 增量加载最新的Feed数据
   */
  async loadLatestFeed() {
    // 获取当前Feed中最新一条数据的时间
    let latestTimestamp = 0;
    const { feed } = this.data;
    if (feed && feed.length > 0) {
      // 查找当前Feed中最新的一条数据
      for (const item of feed) {
        if (item.items && item.items.length > 0) {
          const itemTimestamp = new Date(item.items[0].create_date).getTime();
          if (itemTimestamp > latestTimestamp) {
            latestTimestamp = itemTimestamp;
          }
        }
      }
    }
    // 如果没有现有数据，直接加载所有数据
    if (latestTimestamp === 0) {
      return this.loadMoreFeed();
    }

    console.log('加载晚于以下时间的新动态:', new Date(latestTimestamp).toLocaleString());

    // 防止重复加载
    if (this.jsData.loadingLock) {
      return;
    }
    this.jsData.loadingLock = true;

    try {
      // 准备数据库查询
      const { followCats, currentCatId } = this.data;

      // 构建查询条件 - 只查询比现有数据更新的内容
      const latestDate = new Date(latestTimestamp);

      // 查询条件
      let photoQuery, commentQuery;

      if (currentCatId) {
        // 查询指定猫的最新照片
        photoQuery = app.cloud.db.collection('photo').find({ cat_id: currentCatId, verified: true, create_date: gt(latestDate) }, { sort: { create_date: -1 } });

        // 查询指定猫的最新评论
        commentQuery = app.cloud.db.collection('comment').find({ cat_id: currentCatId, deleted: { $ne: true }, photo_id: { $exists: false }, needVerify: false, create_date: gt(latestDate) }, { sort: { create_date: -1 } });
      } else {
        // 查询所有关注猫的最新照片
        photoQuery = app.cloud.db.collection('photo').find({ cat_id: { $in: followCats }, verified: true, create_date: gt(latestDate) }, { sort: { create_date: -1 } });

        // 查询所有关注猫的最新评论
        commentQuery = app.cloud.db.collection('comment').find({ cat_id: { $in: followCats }, deleted: { $ne: true }, photo_id: { $exists: false }, needVerify: false, create_date: gt(latestDate) }, { sort: { create_date: -1 } });
      }

      // 并行执行查询
      const [photoRes, commentRes] = await Promise.all([photoQuery, commentQuery]);

      // 处理新照片
      let newPhotos = photoRes.result || [];
      // 双保险：照片评论不作为便利贴动态展示
      let newComments = (commentRes.result || []).filter(c => !c.photo_id);

      console.log(`发现${newPhotos.length}张新照片，${newComments.length}条新评论`);

      // 如果没有新内容，直接返回
      if (newPhotos.length === 0 && newComments.length === 0) {
        this.jsData.loadingLock = false;
        return;
      }

      // 处理数据
      if (newPhotos.length > 0) {
        await fillUserInfo(newPhotos, '_openid', "userInfo");
        newPhotos = await hydratePhotoItems(newPhotos, this.data.followCatsList);
      }

      if (newComments.length > 0) {
        await fillUserInfo(newComments, 'user_openid', "userInfo");
        try {
          const likedArr = await likeCheck(newComments.map(x => x._id));
          newComments.forEach((p, i) => { p.liked = likedArr[i]; });
        } catch (e) {
          console.log('查询点赞状态失败', e);
        }
        newComments = newComments.filter(p => {
          const cat = this.data.followCatsList.find(c => c._id === p.cat_id);
          if (!cat) return false;
          p.cat = cat;
          p.create_date = serializeCommentPaper(p).create_date;
          p.dtype = 'comment';
          return true;
        });
      }

      // 合并所有新数据并按时间排序
      let allNewItems = [...newPhotos, ...newComments];
      allNewItems.sort((a, b) => new Date(b.create_date) - new Date(a.create_date));

      // 创建新的feed项
      let newFeedItems = [];
      let lastType = null;
      let lastCatId = null;
      let lastOpenId = null;
      let currentGroup = null;

      // 分组处理
      allNewItems.forEach(item => {
        // 如果是新的类型、猫咪或用户，则创建新组
        if (item.dtype !== lastType || item.cat._id !== lastCatId ||
          (item.dtype === 'photo' && item._openid !== lastOpenId)) {

          // 创建新组
          currentGroup = {
            _id: `${item.dtype}_${Date.now()}_${Math.random()}`,
            dtype: item.dtype,
            cat: item.cat,
            items: [item]
          };

          newFeedItems.push(currentGroup);

          // 更新lastType和lastCatId
          lastType = item.dtype;
          lastCatId = item.cat._id;
          lastOpenId = item.dtype === 'photo' ? item._openid : null;
        } else {
          // 添加到现有组
          currentGroup.items.push(item);
        }
      });
      // 将新items添加到feed的前面
      this.setData({
        feed: [...newFeedItems, ...feed]
      });
    } catch (error) {
      console.error('加载最新Feed数据失败:', error);
    } finally {
      this.jsData.loadingLock = false;
    }
  },
})