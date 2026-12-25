// 二级页自定义导航栏（页面 json 需设 "navigationStyle": "custom"）。
// 页面整页滚动时组件自己感知（占位顶部的小哨兵离开屏幕即视为已滚动），不用传 scrolled；
// scrolled：内容在页内 scroll-view 里滚动、或 overlay 页面时，由页面传入；
// titleMode：'always' 一直显示标题；'scrolled' 只在滚动后显示（页面内容里已有大标题时用，避免重复）；
// overlay：不占位，内容从屏幕顶部开始铺，导航栏浮在上面；bind:metrics 拿到导航栏高度 navH 自己留白。
Component({
  options: { addGlobalClass: true },
  properties: {
    title: { type: String, value: '' },
    scrolled: { type: Boolean, value: false },
    titleMode: { type: String, value: 'always' },
    overlay: { type: Boolean, value: false },
  },
  data: {
    navH: 64,
    capTop: 24,
    capH: 32,
    sideGap: 7,
    sideW: 96,
    autoScrolled: false,
  },
  lifetimes: {
    attached() {
      const win = wx.getWindowInfo();
      const capsule = wx.getMenuButtonBoundingClientRect();
      const statusBar = win.statusBarHeight || 20;
      const platform = (wx.getDeviceInfo ? wx.getDeviceInfo() : wx.getSystemInfoSync()).platform;
      const rowHeight = platform === 'android' ? 48 : 44;
      const navH = Math.max(statusBar + rowHeight, capsule.bottom + (capsule.top - statusBar));
      // 返回按钮离左边的距离 = 胶囊离右边的距离，左右对称
      const sideGap = win.windowWidth - capsule.right;
      // 标题两侧对称让出胶囊宽度
      const sideW = win.windowWidth - capsule.left + 8;
      this.setData({ navH, capTop: capsule.top, capH: capsule.height, sideGap, sideW });
      // overlay 页面需要自己在滚动内容顶部让出导航栏高度
      this.triggerEvent('metrics', { navH });
    },
    ready() {
      if (this.data.overlay) return;
      this._observer = this.createIntersectionObserver();
      this._observer.relativeToViewport().observe('.pn-sentinel', (res) => {
        const autoScrolled = res.intersectionRatio === 0;
        if (autoScrolled !== this.data.autoScrolled) this.setData({ autoScrolled });
      });
    },
    detached() {
      if (this._observer) this._observer.disconnect();
    },
  },
  pageLifetimes: {
    // 状态栏文字固定为深色：有的页面（如猫猫详情）会临时改成白色，部分真机会带到后面的页面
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
