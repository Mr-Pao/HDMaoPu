// 底栏可见 Tab 的统一计算：自定义 tabBar 的展示与页面级守卫共用这一份，
// 免得「tab 已经隐藏了，页面还能从分享/路径直达」两边判定不一致。
import tabDef from "../custom-tab-bar/tab";
import { getGlobalSettings } from "./page";
import { checkFuncEnable, FuncTypes } from "./user";

const ALL_TABS = Object.keys(tabDef);

function normalizeList(value) {
  return String(value == null ? "" : value).split(",").map(i => i.trim()).filter(Boolean);
}

// 返回当前用户可见的 tab key 数组；没有底栏配置（Demo/离线）返回 null，调用方按全部 tab 处理。
// settings 可传入已经读到的 tabBarCtrl，避免重复读配置。
async function getVisibleTabOrder(settings) {
  if (settings === undefined) {
    settings = await getGlobalSettings("tabBarCtrl");
  }
  if (!settings) return null;
  // 只保留 tab.js 里存在的 key（历史遗留的 key 忽略）
  let fullTab = normalizeList(settings.fullTab).filter(k => tabDef[k]);
  if (!fullTab.length) fullTab = ALL_TABS.slice();
  const ctrlTab = new Set(normalizeList(settings.ctrlTab));
  // 不能看完整底栏时走受限底栏（fullTab 去掉 ctrlTab）；受限底栏为空则退回完整底栏
  const canFullTab = await checkFuncEnable(FuncTypes.fullTab);
  let order = canFullTab ? fullTab : fullTab.filter(k => !ctrlTab.has(k));
  if (!order.length) order = fullTab;
  // 关于页是关闭审核模式的入口，页面设置里不允许隐藏；这里再兜底一次，
  // 防止历史或手工改坏的配置把底栏清空、管理员进不去
  if (!order.includes("info")) order.push("info");
  return order;
}

// 某个 tab 当前是否该展示；无配置时按全部可见
async function isTabVisible(key) {
  const order = await getVisibleTabOrder();
  return order ? order.includes(key) : ALL_TABS.includes(key);
}

export { getVisibleTabOrder, isTabVisible, ALL_TABS };
