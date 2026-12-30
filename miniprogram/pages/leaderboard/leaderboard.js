import {
  getCatItemMulti
} from "../../utils/cat";
import { fillUserInfo } from "../../utils/user";
import {
  likeCheck,
  likeAdd
} from "../../utils/inter";
import { getDateWithDiffHours, formatDate } from "../../utils/utils";
import config from "../../config";
import { showTab, tabBarOnScroll, getNavBottom } from "../../utils/page";
import { signCosUrl } from "../../utils/common";
import { getUserShowcase } from "../../utils/achievement";
import { getCatalog as getV2Catalog } from "../../utils/achievementV2";

const app = getApp();

const share_text = config.text.app_name + ' - ' + config.text.genealogy.share_tip;

// Keep a clear space for each badge; random offsets only vary its presentation.
// 榜单行只带 openid 短哈希（隐私），展示位直接下发 V2 成就 key；用公共目录渲染图片与名称。
// 对方是隐藏章且当前查看者尚未解锁时，目录不下发真实名称，用神秘占位图。
function buildShowcaseFromKeys(keys, catalog) {
  const defs = (catalog && catalog.defs) || [];
  const defMap = new Map(defs.map(def => [def.id, def]));
  let assetPrefix = '';
  for (const def of defs) {
    if (typeof def?.image === 'string' && def.image) {
      const index = def.image.lastIndexOf('/');
      if (index >= 0) { assetPrefix = def.image.slice(0, index + 1); break; }
    }
  }
  return (keys || []).map(key => {
    const def = defMap.get(key);
    if (def && def.name) {
      return { key, name: def.name, frontImage: def.image || '', unlock_time: null, unlocked: true };
    }
    const placeholder = key.startsWith('badge_14_')
      ? 'achievement_placeholder_secret.png'
      : (key.startsWith('badge_15_') ? 'achievement_placeholder_star.png' : '');
    return {
      key,
      name: '隐藏成就',
      frontImage: placeholder && assetPrefix ? assetPrefix + placeholder : '',
      unlock_time: null,
      unlocked: true,
    };
  });
}

function arrangeShowcase(badges) {
  const layouts = {
    1: [[50, 47, 340]],
    2: [[29, 32, 280], [73, 69, 280]],
    3: [[28, 24, 250], [74, 47, 250], [31, 76, 250]],
  };
  const items = badges.slice(0, 3);
  return items.map((badge, index) => {
    const [left, top, size] = layouts[items.length][index];
    const angle = Math.round(Math.random() * 14 - 7);
    return {
      ...badge,
      displaySize: size,
      placementStyle: `left:${left}%;top:${top}%;width:${size}rpx`,
      entryStyle: `--badge-angle:${angle}deg;--badge-start-angle:${angle - 10}deg;--badge-x:${Math.round(Math.random() * 12 - 6)}rpx;--badge-y:${Math.round(Math.random() * 12 - 6)}rpx;animation-delay:${index * 85}ms`,
    };
  });
}

Page({
  //不需要渲染到wxml的数据存储在jsData中
  jsData: {
    columnsHeight: [0, 0],
    isLoading: false,
    like_mutex: false,
    canReverse: false,
    text_cfg: config.text
  },
  data: {
    // 导航栏（navTitle）滚动淡入磨砂；headerH 是它回传的顶部占位高度
    navScrolled: false,
    navBottom: 0,
    headerH: 96,
    columns: [
      [],
      []
    ],
    tempPics: [],
    loadnomore: false,
    showAchievementShowcase: false,
    achievementShowcaseLoading: false,
    achievementShowcaseError: false,
    achievementShowcaseName: '',
    achievementShowcase: [],
    threads: ["照片点赞", "拍照月榜", "成就榜"],
    // 默认停在「照片点赞」：它是页面自己的瀑布流，onLoad 里已经先加载了一批
    threadsActive: 0,
    filters: [{
      name: "周精选",
      hours: 24 * 7,
    }, {
      name: "月精选",
      hours: 24 * 31,
      active: true,
    }, {
      name: "年精选",
      hours: 24 * 365
    }, {
      name: "总精选",
      hours: 24 * 365 * 30
    },]
  },
  onShow: function () {
    // 切换自定义tab
    showTab(this);
  },
  async openAchievementShowcase(e) {
    const { openid, name, keys } = e.detail;
    const requestId = (this._achievementShowcaseRequestId || 0) + 1;
    this._achievementShowcaseRequestId = requestId;
    this.setData({
      showAchievementShowcase: true,
      achievementShowcaseLoading: true,
      achievementShowcaseError: false,
      achievementShowcaseName: name || '猫友',
      achievementShowcase: [],
    });
    try {
      let showcase;
      if (Array.isArray(keys) && keys.length) {
        const catalog = await getV2Catalog();
        showcase = buildShowcaseFromKeys(keys, catalog);
      } else {
        showcase = await getUserShowcase(openid);
      }
      if (this._achievementShowcaseRequestId !== requestId) return;
      this.setData({ achievementShowcase: arrangeShowcase(showcase), achievementShowcaseLoading: false });
    } catch (error) {
      if (this._achievementShowcaseRequestId !== requestId) return;
      console.error('加载展示成就失败', error);
      this.setData({ achievementShowcaseError: true, achievementShowcaseLoading: false });
    }
  },
  openProfileEditor() {
    this.setData({ showProfileEditor: true });
  },

  closeProfileEditor() {
    this.setData({ showProfileEditor: false });
  },

  closeAchievementShowcase() {
    this._achievementShowcaseRequestId = (this._achievementShowcaseRequestId || 0) + 1;
    this.setData({ showAchievementShowcase: false });
  },
  onShareAppMessage: function () {
    return {
      title: share_text,
      path: '/pages/leaderboard/leaderboard',
    };
  },
  onShareTimeline: function () {
    return { title: share_text };
  },
  //获取图片尺寸数据
  loadPic: function (e) {
    var that = this,
      data = that.data,
      tempPics = data.tempPics,
      index = e.currentTarget.dataset.index
    if (tempPics[index]) {
      //以750为宽度算出相对应的高度
      tempPics[index].height = e.detail.height * 750 / e.detail.width
      tempPics[index].isLoad = true
    }
    that.setData({
      tempPics: tempPics
    }, function () {
      that.finLoadPic()
    })
  },
  //图片加载错误处理
  loadPicError: function (e) {
    var that = this,
      data = that.data,
      tempPics = data.tempPics,
      index = e.currentTarget.dataset.index
    if (tempPics[index]) {
      //图片加载错误时高度固定750，展示为正方形
      tempPics[index].height = 750
      tempPics[index].isLoad = true
    }
    that.setData({
      tempPics: tempPics
    }, function () {
      that.finLoadPic()
    })
  },
  //判断图片是否加载完成
  finLoadPic: function () {
    var data = this.data,
      tempPics = data.tempPics,
      fin = true
    for (var i = 0; i < tempPics.length; i++) {
      if (!tempPics[i].isLoad) {
        fin = false
        break
      }
    }
    if (fin) {
      if (this.jsData.isLoading) {
        this.jsData.isLoading = false
        this.renderPage()
      }
    }
  },
  //渲染到瀑布流
  renderPage: function () {
    var data = this.data,
      columns = data.columns,
      columnsHeight = this.jsData.columnsHeight;
    for (const pic of data.tempPics) {
      var index = columnsHeight[0] <= columnsHeight[1] ? 0 : 1;
      columns[index].push(pic)
      columnsHeight[index] += pic.height
    }
    this.setData({
      columns: columns,
      tempPics: [],
      loadnomore: true
    })
    this.jsData.columnsHeight = columnsHeight
  },
  // 获取激活的时间范围
  getTimeRange: function () {
    for (const f of this.data.filters) {
      if (!f.active) {
        continue;
      }
      return f.hours;
    }
    // 兜底
    return 24 * 356;
  },
  // 加载数据
  loadData: async function () {
    if (this.jsData.isLoading) {
      return;
    }
    this.jsData.isLoading = true
    this.setData({
      loadnomore: false
    });

    try {
    const curCount = this.data.columns[0].length + this.data.columns[1].length;
    const timeRange = this.getTimeRange();
    const oneMonth = getDateWithDiffHours(-timeRange);
    var { result: photos } = await app.cloud.db.collection('photo').find({
      // photo.mdate 在库里是 date 类型，范围查询必须用 {$date: ISO} 形式。
      // 传 Date 对象或 ISO 字符串会被服务端按 string 比较，静默返回 0 条，
      // 结果就是「照片点赞」榜永远是空的。
      mdate: { $gte: { $date: oneMonth.toISOString() } },
      like_count: { $gte: 1 },
    }, { sort: { like_count: -1 }, skip: curCount, limit: 7 })

    await fillUserInfo(photos, "_openid", "userInfo");

    // 浏览过程中点赞，会导致序变化，但目前只会加点赞，因此只需要去重
    photos = this.removeDupPhoto(photos);

    if (!photos.length) {
      this.jsData.isLoading = false;
      this.setData({
        loadnomore: true
      });
      return;
    }

    // 网络请求
    var [cat_res, like_res] = await Promise.all([
      getCatItemMulti(photos.map(p => p.cat_id)),
      likeCheck(photos.map(p => p._id))
    ]);
    // 批量签名：每张图的卡片图（缩略图直出，400px 足够 2 列瀑布流）与预览原图并行签，不再逐张串行 await
    await Promise.all(photos.map(async p => {
      [p.pic, p.pic_prev] = await Promise.all([
        signCosUrl(p.photo_compressed || p.photo_id, { thumb: 400 }),
        signCosUrl(p.photo_id),
      ]);
    }));
    for (let i = 0; i < photos.length; i++) {
      var p = photos[i];
      p.cat = cat_res[i];
      p.liked = like_res[i];
      p.mdate_str = formatDate(p.mdate, "yyyy/MM/dd")
      p.simplify_date = formatDate(p.mdate, "MM/dd")
    }
    console.log(photos);
    this.setData({
      tempPics: photos
    });
    } catch (err) {
      console.error('排行榜加载失败:', err);
      // 异常路径单独复位；成功路径不在此复位：图片 bindload/binderror 晚于 setData 返回，
      // finLoadPic 靠 isLoading 判断才会触发 renderPage，这里同步复位会让 renderPage 永远不执行
      this.jsData.isLoading = false;
    }
  },
  removeDupPhoto: function (photos) {
    var m = {};
    for (const col of this.data.columns) {
      for (const p of col) {
        m[p._id] = true
      }
    }
    return photos.filter(p => !m[p._id]);
  },
  onLoad: function () {
    this.setData({ navBottom: getNavBottom() });
    this.loadData();
  },
  // navTitle 算好标题行 + 频道切换的总高后回传，各榜单列表用它做顶部占位
  onNavMetrics(e) {
    const h = e.detail && e.detail.headerH;
    if (h && h !== this.data.headerH) this.setData({ headerH: h });
  },
  // 只在跨阈值时 setData，避免滚动中频繁派发
  onListScroll(e) {
    const scrolled = (e.detail.scrollTop || 0) > 2;
    if (scrolled !== this.data.navScrolled) this.setData({ navScrolled: scrolled });
    tabBarOnScroll(this, e.detail.scrollTop || 0);
  },
  onReachBottom: function () {
    // 只有「照片点赞」是分页瀑布流，其它三页由各自组件一次性加载
    if (this.data.threadsActive != 0) {
      return;
    }
    this.loadData();
  },
  onReady() {
    // this.activateThread(0);
  },

  clickLike: async function clickLike(e) {
    if (this.jsData.like_mutex) {
      console.log("like lock");
      return false;
    }
    this.jsData.like_mutex = true;
    try {
      const {
        col,
        i
      } = e.currentTarget.dataset;
      var photo = this.data.columns[col][i];
      var liked = !photo.liked;
      // 不能取消赞
      if (!liked && !this.jsData.canReverse) {
        return;
      }

      var like_count = photo.like_count || 0;
      like_count = liked ? like_count + 1 : like_count - 1;
      this.setData({
        [`columns[${col}][${i}].liked`]: liked,
        [`columns[${col}][${i}].like_count`]: like_count,
      });

      // 执行数据库写入
      if (liked) {
        await likeAdd(photo._id, "photo");
      } else {
        // todo
      }
    } finally {
      // 写入抛错也要解锁，否则点赞会被永久锁死
      this.jsData.like_mutex = false;
    }
  },


  // 点击猫猫名称
  clickCatName(e) {
    const detail_url = '/pages/genealogy/detailCat/detailCat';
    const { cat_id } = e.currentTarget.dataset;
    wx.navigateTo({
      url: detail_url + '?cat_id=' + cat_id,
    });
  },
  // 点击照片
  async clickPhoto(e) {
    const { url } = e.currentTarget.dataset;
    wx.previewImage({
      urls: [url],
    });
  },
  // 点击时间筛选
  fClickTime(e) {
    var { index } = e.currentTarget.dataset;
    const filters = this.data.filters;
    if (this.jsData.isLoading || filters[index].active) {
      return;
    }

    for (let i = 0; i < filters.length; i++) {
      if (!filters[i].active) {
        continue;
      }

      this.setData({
        [`filters[${i}].active`]: false,
        [`filters[${index}].active`]: true,
      });
      break;
    }

    this.reloadData();
  },
  async reloadData() {
    await this.setData({
      columns: [[], []],
      loadnomore: false
    })
    this.jsData.columnsHeight = [0, 0];
    await this.loadData();
  },
  async fClickThread(e) {
    const { index } = e.currentTarget.dataset;
    this.activateThread(index);
  },
  async onSwiperChange(e) {
    const { current } = e.detail;
    this.activateThread(current);
  },
  async activateThread(index) {
    // 防止重复call
    if (this.data.threadsActive === index) {
      return;
    }

    this.setData({
      threadsActive: index,
    });

    // 切页时才拉数据：0 是照片点赞（页面自己维护的瀑布流，不归组件管）
    if (index == 1) {
      this.selectComponent('#photo-rank').reloadData();
    }
    if (index == 2) {
      this.selectComponent('#achievement-rank').reloadData();
    }
  },

})
