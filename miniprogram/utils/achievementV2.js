// 「我的拾光册」68 枚成就的前端访问层。
// 与旧 achievement 体系（achievement.js）并存，走 unionOp 的 achievement action 的 v2 分支：
//   v2Catalog —— 下发目录（普通全量，特殊未解锁不下发真实信息）
//   v2Sync    —— 兜底同步：补发 + 返回进度/已获得/待提示解锁
//   v2Event   —— 事件驱动：某业务成功后按 metric 触发判定
//   v2Visit   —— 浏览一只猫：记录活跃日/夜间日 + 同猫陪伴天数，并判定相关 metric
// 资源地址已由服务端在 catalog 里直接下发（image / imageGray），无需前端拼接。
// app.js 启动期就会调用 visit()，那时模块顶部的 getApp() 可能还拿不到 App 实例，
// 这里取不到就留空，invoke 时再兜底取一次。
let app = null;
try {
  app = getApp();
} catch (e) {
  app = null;
}

async function invoke(op, args = {}) {
  const client = app || getApp();
  const response = await client.cloud.function.invoke('unionOp', {
    unionAction: 'achievement',
    op,
    ...args,
  });
  const result = response?.result;
  if (!result?.ok) throw new Error(result?.error || '拾光册读取失败');
  return result;
}

// 目录（含资源地址、条件、是否已解锁）
async function getCatalog() {
  return invoke('v2Catalog');
}

// 同步：补发已达条件成就，返回 owned / newlyUnlocked / progress
async function sync() {
  return invoke('v2Sync');
}

// 业务事件后触发判定（metric 见 achievementMetrics）
async function emitEvent(metric) {
  try {
    const res = await invoke('v2Event', { metric });
    return res?.awarded || [];
  } catch (e) {
    console.warn('[拾光册] 事件判定失败', metric, e);
    return [];
  }
}

// 浏览猫详情后触发判定：记录活跃日 / 夜间日 / 同猫陪伴天数，返回本次新发放的徽章 id
async function visit(catId) {
  try {
    const res = await invoke('v2Visit', catId ? { catId } : {});
    return res?.awarded || [];
  } catch (e) {
    console.warn('[拾光册] 浏览判定失败', catId, e);
    return [];
  }
}

// 未读解锁通知数（角标）
async function getUnreadCount() {
  try {
    const res = await invoke('v2Unread');
    return res?.count || 0;
  } catch (e) {
    return 0;
  }
}

// 标记通知已读（拾光册展示后调用）
async function markRead() {
  try {
    await invoke('v2MarkRead');
  } catch (e) {
    console.warn('[拾光册] 标记已读失败', e);
  }
}

export {
  getCatalog,
  sync,
  emitEvent,
  visit,
  getUnreadCount,
  markRead,
};
