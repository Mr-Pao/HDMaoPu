import { getGlobalSettings, getCurrentPath } from "../utils/page";
import { sleep } from "../utils/utils";
import { checkCanFullTabBar } from "../utils/user";
import tab from "./tab";

function getTabBarList() {
  console.log(tab);
  var list = [];
  for (var key in tab) {
    list.push(tab[key]);
  }
  return list;
}

Component({
  data: {
    list: getTabBarList(),
    activePath: null,
    // 显示占位：首次进入时设置还没回来前先不显示，避免闪一下默认顺序
    showTabBar: false,
    // 往下滚时收成只剩当前项的小胶囊，由页面通过 utils/page.js 的 tabBarOnScroll 控制
    collapsed: false,
    // 右侧固定的「拍照识猫」圆钮，后台开关关掉时整个不显示，胶囊自动占满
    showCam: false,
  },
  async created() {
    // 识猫开关和 tab 配置互不依赖，并行去拉，别让圆钮晚一拍才出现
    this.loadCam();
    try {
      const currentPath = getCurrentPath();
      if (!currentPath) {
        await sleep(100);
      }
      const settings = await this.getSettings();
      if (!settings) {
        console.log("no settings (demo/offline mode), using default tabs");
        this.useDefaultTabBar();
        return;
      }

      // 设置项缺失/为空时用全量 tab 兜底，避免 split 报错导致整站 tab 栏消失
      const allKeys = Object.keys(tab);
      const fullTabRaw = settings.fullTab || allKeys.join(',');
      const ctrlTabRaw = settings.ctrlTab || '';
      const fullTab = String(fullTabRaw).split(',').map(i => i.trim()).filter(Boolean);
      const ctrlTab = new Map(
        String(ctrlTabRaw).split(',').map(i => i.trim()).filter(Boolean).map(i => [i, true])
      );
      var minTab = fullTab.filter(x => ctrlTab.get(x) === undefined);
      // console.log("tabBar", ctrlTab, minTab, fullTab);
      // 根据用户类型来确定底Tab
      var order = minTab;
      if (await checkCanFullTabBar() || !order.length) {
        order = fullTab;
      }

      if (!order.length) {
        console.log("no order, using default tabs");
        this.useDefaultTabBar();
        return;
      }

      // 存起来其他地方可以查看
      wx.setStorageSync('tabBarOrder', order)

      // 重新排序list
      var newList = [];
      for (const key of order) {
        const item = tab[key];
        if (!item) {
          continue;
        }
        newList.push(item);
      }
      if (!newList.length) {
        this.useDefaultTabBar();
        return;
      }
      this.setData({
        list: newList,
        showTabBar: true,
      });
    } catch (err) {
      // 任何异常都不能让 tab 栏消失，退化到全量 tab
      console.error("[custom-tab-bar] 初始化失败，使用默认 tab", err);
      this.useDefaultTabBar();
    }
  },
  methods: {
    // 全量 tab 兜底，并保证 tab 栏可见
    useDefaultTabBar() {
      const defaultList = getTabBarList();
      this.setData({
        list: defaultList,
        showTabBar: true,
      });
      wx.setStorageSync('tabBarOrder', Object.keys(tab));
    },

    async switchTab(e) {
      const {path} = e.currentTarget.dataset;
      if (path == this.data.activePath) {
        // 收起时只剩当前项，点它展开
        if (this.data.collapsed) {
          this.setData({ collapsed: false });
        }
        return;
      }

      const url = `/${path}`;
      wx.switchTab({url});
    },
    
    // 带有重试机制的读取设置
    async getSettings() {
      let maxTry = 3;
      let res = undefined;
      while (res === undefined && maxTry > 0) {
        res = await getGlobalSettings("tabBarCtrl");
        maxTry --;
        await sleep(300);
      }
      return res;
    },

    // 拍照识猫入口的开关，口径与首页一致：后台没开就不显示
    async loadCam() {
      try {
        const settings = await getGlobalSettings("recognize");
        this.setData({ showCam: !!(settings && settings.showRecognizeBtn === true) });
      } catch (err) {
        console.error("[custom-tab-bar] 读取识猫开关失败", err);
      }
    },

    toRecognize() {
      wx.navigateTo({ url: '/pages/packageA/pages/recognize/recognize' });
    },
  }
})