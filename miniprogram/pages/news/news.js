// miniprogram/pages/news/news.js
import { formatShortDate } from "../../utils/utils";
import { text as text_cfg, science_imgs } from "../../config";
import { checkAuth } from "../../utils/user";
import { showTab, tabBarOnScroll } from "../../utils/page";
import { signCosUrl } from "../../utils/common";
import { getCatBrief, catIdsOf } from "../../utils/cat";
const share_text = text_cfg.app_name + ' - ' + text_cfg.science.share_tip;

const app = getApp();

Page({
  data: {
    text_cfg: text_cfg,
    // 自绘导航栏的尺寸变量（胶囊位置只能 JS 读）
    navVars: '',
    // 页面滚动过阈值后，导航栏淡入磨砂材质（.bar-material 见 app.wxss）
    navScrolled: false,
    newsList: [],
    newsList_show: [],
    updateRequest: false,
    showClassTag: true,
    auth: false,
    buttons: [{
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
  onLoad: async function (options) {
    this.initNavMetrics();
    await this.getData();
    await checkAuth(this, 2);

    // 科普部分
    this.setSciImgs();
  },

  // 从喵友圈「猫咪公告」push 进来时可退栈；无栈直达则回喵友圈
  goBack() {
    wx.navigateBack({
      fail: () => wx.switchTab({ url: '/pages/followFeed/followFeed' }),
    });
  },
  // 胶囊位置因机型而异，只能在 JS 里读；算好后以 CSS 变量挂到根节点，供自绘导航栏使用
  // --nav-bar-h = 胶囊行高 + 大标题额外占的 24rpx：栏底边要让过大标题，标题才不会贴到内容上
  initNavMetrics: function () {
    const win = wx.getWindowInfo();
    const capsule = wx.getMenuButtonBoundingClientRect();
    const statusBar = win.statusBarHeight || 20;
    const platform = (wx.getDeviceInfo ? wx.getDeviceInfo() : wx.getSystemInfoSync()).platform;
    const rowHeight = platform === 'android' ? 48 : 44;
    const navBottom = Math.max(statusBar + rowHeight, capsule.bottom + (capsule.top - statusBar));
    const navBarH = navBottom + 12;
    this.setData({
      navVars: `--cap-top: ${capsule.top}px; --cap-h: ${capsule.height}px; --nav-bottom: ${navBottom}px; --nav-bar-h: ${navBarH}px;`,
    });
  },

  // 只在跨阈值时 setData，不跟手更新
  onPageScroll(e) {
    const scrolled = (e.scrollTop || 0) > 2;
    if (scrolled !== this.data.navScrolled) this.setData({ navScrolled: scrolled });
    tabBarOnScroll(this, e.scrollTop || 0);
  },

  onShow: function () {
    // 切换自定义tab
    showTab(this);
    // 新建或编辑公告后回来，重新拉取列表
    if (this._newsDirty) {
      this._newsDirty = false;
      this.getData();
    }
  },

  /**
   * 用户点击右上角分享
   */
  onShareAppMessage: function () {
    return {
      title: share_text
    }
  },

  onShareTimeline: function () {
    return {
      title: share_text,
      // query: 'cat_id=' + this.data.cat._id
    }
  },

  /**
   * 页面相关事件处理函数--监听用户下拉动作
   */
  onPullDownRefresh: function () {
    this.onRefresh();
  },

  // 下拉刷新
  onRefresh() {
    this.getData();
    this.setData({
      updateRequest: true,
    })
  },

  // 重新载入数据库
  async getData() {
    this.setData({ updateRequest: true });
    try {
      const { result } = await app.cloud.db.collection('news').find({}, { sort: { date: -1 }, limit: 200 });
      const list = Array.isArray(result) ? result : [];
      await Promise.all(list.map(async item => {
        if (!item) return;
        if (item.coverPath) item.coverPath = await signCosUrl(item.coverPath).catch(() => '');
        item.sdate = formatShortDate(item.date);
      }));
      await this.attachCatInfo(list);
      this.setData({ newsList: list });
      this.filterNews();
    } catch (err) {
      wx.showToast({ title: '公告加载失败，请重试', icon: 'none' });
    } finally {
      wx.stopPullDownRefresh();
      this.setData({ updateRequest: false });
    }
  },

  clickNews(e) {
    const news_id = e.currentTarget.dataset.news_id;
    const detail_url = '/pages/news/detailNews/detailNews';
    wx.navigateTo({
      url: detail_url + '?news_id=' + news_id,
    });
  },

  // 关联猫猫：批量补全名字和头像；读取失败时 getCatBrief 返回空，公告列表照常显示
  async attachCatInfo(list) {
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

  // 旧科普入口指向已下线的 /pages/science/science；轮播图已走 gotoSciDetail，故删除该入口

  clickCreateBtn(e) {
    wx.navigateTo({
      url: '/pages/news/createNews/createNews',
    });
  },

  filterNews() {
    var button_chosen = "全部";
    for (let i = 0; i < this.data.buttons.length; i++) {
      if (this.data.buttons[i].checked) {
        button_chosen = this.data.buttons[i].name;
      }
    }

    // 选了具体分类时卡片上不再重复显示分类
    this.setData({ showClassTag: button_chosen == "全部" });

    if (button_chosen == "全部") {
      this.setData({
        newsList_show: this.data.newsList,
      })
    } else {
      var newsList = this.data.newsList;
      var newsList_show = [];
      for (let i = 0; i < newsList.length; i++) {
        if (newsList[i].class == button_chosen) {
          newsList_show.push(newsList[i]);
        }
      }
      this.setData({
        newsList_show: newsList_show,
      })
      console.log("[filterNews] -", newsList_show);
    }
  },

  radioButtonTap: function (e) {
    console.log("[radioButtonTap] -", e);
    let id = e.currentTarget.dataset.id;
    for (let i = 0; i < this.data.buttons.length; i++) {
      if (this.data.buttons[i].id == id) {
        this.data.buttons[i].checked = true;
      } else {
        this.data.buttons[i].checked = false;
      }
    }
    this.setData({
      buttons: this.data.buttons
    });
    this.filterNews();
  },

  // 科普轮播图相关代码

  async setSciImgs() {
    const sciImgList = await Promise.all(science_imgs.map(val => signCosUrl(val)));;
    const cacheKey = 'sciImgStorage_v2';  // v2: 旧缓存为占位图，弃用
    const dataKey = 'images';

    const fileSystem = wx.getFileSystemManager();
    var cachePathList = wx.getStorageSync(cacheKey);
    try {
      fileSystem.accessSync(cachePathList[0]);
      this.useCacheImg(cacheKey, dataKey);
    } catch (e) {
      this.useCloudImg(sciImgList, dataKey);
      this.cacheCloudImg(cacheKey, sciImgList);
    }
  },

  useCacheImg(cacheKey, dataKey) {
    var coverImgList = wx.getStorageSync(cacheKey);
    this.setData({
      [dataKey]: coverImgList
    })
  },
  useCloudImg(onlineImgs, dataKey) {
    this.setData({
      [dataKey]: onlineImgs
    })
  },

  async downloadFile(fileID) {
    // Demo 模式或本地路径直接返回
    if (!fileID || fileID.startsWith('/')) {
      return { tempFilePath: fileID, statusCode: 200 };
    }
    return new Promise(function (resolve, reject) {
      wx.downloadFile({
        url: fileID,
        success(res) {
          resolve(res);
        },
        fail: res => reject(res)
      });
    });
  },

  async cacheCloudImg(cacheKey, imgUrlList) { // 下载并缓存封面
    const fileSystem = wx.getFileSystemManager();
    var cachePathList = [];

    for (let i = 0; i < imgUrlList.length; i++) {
      const url = imgUrlList[i];
      // 本地包路径或空值：直接使用
      if (!url || url.startsWith('/')) {
        cachePathList.push(url);
        continue;
      }
      // 远程地址：尝试下载转存本地缓存；任何异常都回退为直接用远程地址
      // （<image> 可直接加载 https，缓存只是加速优化，没有也能正常显示）
      try {
        const res = await this.downloadFile(url);
        const tempPath = res.tempFilePath;
        // 只有真正的本地临时文件才能转存；http(s) 开头说明下载异常，直接用原地址
        if (tempPath && !tempPath.startsWith('http')) {
          cachePathList.push(fileSystem.saveFileSync(tempPath));
        } else {
          cachePathList.push(url);
        }
      } catch (e) {
        console.warn('[cacheCloudImg] 缓存失败，改用远程地址:', url, e);
        cachePathList.push(url);
      }
    }
    wx.setStorage({
      key: cacheKey,
      data: cachePathList
    });
  },

  gotoSciDetail(e) {
    const cate = e.currentTarget.dataset.cate;
    wx.navigateTo({
      url: '/pages/news/sciDetail/sciDetail?cate=' + cate,
    });
  },

})