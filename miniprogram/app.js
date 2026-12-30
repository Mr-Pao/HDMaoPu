import { checkUpdateVersion, getDateWithDiffHours } from './utils/utils';
import { app_version, alipay_cloud } from './config';
import eventBus from './utils/eventBus';
import { createMockCloud } from './utils/demo';
import { createCloud } from './utils/cloud/index';
import { applyPageAccess } from './utils/pageAccess';
import { visit as visitAchievementV2 } from './utils/achievementV2';

// 生产环境（release）关闭调试日志：console.log 静默，保留 console.error / console.warn
// 便于线上排查异常，同时避免调试日志泄漏信息、拖慢真机。
// 开发版 / 体验版（develop / trial）仍保留全部日志。
if (typeof __wxConfig !== 'undefined' && __wxConfig.envVersion === 'release') {
  console.log = function () {};
}

let cloud;
let demoMode = false;

// 微信小程序只能走 Web SDK（AK/SK 签名）访问云函数与文件存储，
// 身份靠 wx.login 换 session token，数据访问全部经云函数中转。
try {
  cloud = createCloud(alipay_cloud);
  console.log('云服务初始化成功');
} catch (e) {
  console.warn('云服务初始化失败，进入离线 Demo 模式:', e.message);
  cloud = createMockCloud();
  demoMode = true;
}

// Demo 模式：全局拦截 wx.downloadFile / wx.saveFile / wx.getFileSystemManager 等
// 避免任何代码路径产生 "downloadFile:fail url not in domain list" 错误
if (demoMode) {
  const _downloadFile = wx.downloadFile;
  wx.downloadFile = function (options) {
    const url = options.url || '';
    if (url.startsWith('/') || !url.startsWith('http')) {
      console.log('[Demo] skip downloadFile for local path:', url);
      options.success && options.success({ tempFilePath: url, statusCode: 200 });
      return;
    }
    console.log('[Demo] skip downloadFile for:', url);
    options.success && options.success({ tempFilePath: url, statusCode: 200 });
  };
}

App({
  async onLaunch() {
    // 必须最先赋值：页面 onLoad 可能早于 await 之后的代码执行，
    // globalData 缺失会导致 getApp().globalData.eventBus 读取报错
    this.globalData = {
      version: app_version,
      eventBus: eventBus,
      demoMode: demoMode,
    };

    if (demoMode) {
      // 云配置缺失降级到演示数据：明确提示用户当前看到的是假数据，避免被当成真实内容
      console.error('云服务配置缺失，当前运行在演示数据模式，页面展示的是假数据');
      wx.showToast({
        title: '当前为演示数据',
        icon: 'none',
        duration: 3000,
      });
    }

    checkUpdateVersion();
    this.clearCache();
    this.touchAchievementV2();
  },

  // 拾光册（V2）：每日一次上报活跃（记录活跃日 / 夜间日），不等结果、失败忽略
  touchAchievementV2() {
    try {
      const today = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
      if (wx.getStorageSync('v2_touch_day') === today) return;
      wx.setStorageSync('v2_touch_day', today);
      visitAchievementV2().catch(() => {});
    } catch (error) {
      console.warn('拾光册每日活跃记录失败', error);
    }
  },

  clearCache() {
    let clearDay = wx.getStorageSync('clear-all-cache');
    if (!clearDay || (new Date(clearDay)) < (new Date())) {
      console.log("清理过期展示缓存");
      const preserve = new Set(['clear-all-cache', 'session', 'token', 'user', 'cosTemp', 'alipay-cloud-session']);
      const keys = (wx.getStorageInfoSync().keys || []).filter(key => !preserve.has(key));
      for (const key of keys) {
        if (/^(cat-|photo-|comment-|setting-|cache-|cos-sign-|catAvatar-|like-item-)/.test(key)) wx.removeStorageSync(key);
      }
      wx.setStorageSync('clear-all-cache', getDateWithDiffHours(48));
    } else {
      console.log("缓存仍然有效，过期时间", new Date(clearDay));
    }
  },
  cloud: cloud,
});

// 在页面注册时统一挂上整页访问守卫（审核模式/功能关闭时跳转到可见底栏页）。
// 页面代码里不写「没权限就跳首页」，统一由 utils/pageAccess.js 的路由表判定。
const nativePage = Page;
Page = function (options) {
  applyPageAccess(options);
  return nativePage(options);
};
