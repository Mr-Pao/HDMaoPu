// 二级页 / tab 页自定义导航栏（页面 json 需设 "navigationStyle": "custom"），样式与猫谱首页导航栏一致。
// scrolled 由页面在滚动时传入（跨阈值才 setData，避免滚动中频繁派发）。
Component({
  // 用 app.wxss 里的 .bar-material 材质层
  options: { addGlobalClass: true, multipleSlots: true },
  properties: {
    title: { type: String, value: '' },
    scrolled: { type: Boolean, value: false },
    // true：不占位，页面自己用 headerH 在滚动内容顶部留白
    overlay: { type: Boolean, value: false },
    // 附加栏高度（rpx），配合 accessory 插槽
    accessoryHeight: { type: Number, value: 0 },
    // 非 tab 二级页（如猫乐园）要自己给返回按钮：左侧胶囊同款圆钮
    showBack: { type: Boolean, value: false },
  },
  data: {
    navH: 64,
    capTop: 24,
    capH: 32,
    sideW: 96,
    sideGap: 7,
    titleLeft: 47,
    accPx: 0,
  },
  lifetimes: {
    attached() {
      const win = wx.getWindowInfo();
      const capsule = wx.getMenuButtonBoundingClientRect();
      const statusBar = win.statusBarHeight || 20;
      const platform = (wx.getDeviceInfo ? wx.getDeviceInfo() : wx.getSystemInfoSync()).platform;
      // 和系统导航栏同高：状态栏 + iOS 44 / 安卓 48，且不矮于胶囊
      const rowHeight = platform === 'android' ? 48 : 44;
      const navH = Math.max(statusBar + rowHeight, capsule.bottom + (capsule.top - statusBar));
      // 标题右侧让出胶囊
      const sideW = Math.max(0, win.windowWidth - capsule.left) + 8;
      // 返回钮与胶囊左右对称；有返回钮时标题让到钮右边（钮宽 capH + 8px 间距）
      const sideGap = Math.max(0, win.windowWidth - capsule.right);
      const titleLeft = sideGap + capsule.height + 8;
      const accPx = Math.round(this.data.accessoryHeight * win.windowWidth / 750);
      this.setData({ navH, capTop: capsule.top, capH: capsule.height, sideW, sideGap, titleLeft, accPx });
      // overlay 页面在滚动内容顶部留出 headerH
      this.triggerEvent('metrics', { navH, headerH: navH + accPx });
    },
  },
  pageLifetimes: {
    // 状态栏文字固定为深色：别的页面（如猫猫详情）会临时改成白色，部分真机会带到后面的页面
    show() {
      wx.setNavigationBarColor({
        frontColor: '#000000',
        backgroundColor: '#f7f6f4',
        animation: { duration: 0 },
      });
    },
  },
  methods: {
    back() {
      // 从分享卡片直接进来时没有上一页，回首页
      if (getCurrentPages().length > 1) wx.navigateBack();
      else wx.switchTab({ url: '/pages/genealogy/genealogy' });
    },
  },
});
