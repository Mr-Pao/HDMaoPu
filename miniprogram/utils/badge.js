import { signCosUrl } from './common'
const app = getApp();
// 等级序
const levelOrderMap = {
  'S': 0,
  'A': 1,
  'B': 2,
  'C': 3,
}

async function loadBadgeDefMap() {
  const PAGE_SIZE = 100;
  let { result: badgeDefMap } = await app.cloud.db.collection('badge_def').find({}, { limit: PAGE_SIZE });
  if (!badgeDefMap) {
    return;
  }

  // 超过100种徽章定义，需要分页获取（skip 递增，避免反复取同一批导致死循环）
  if (badgeDefMap.length === PAGE_SIZE) {
    let count = (await app.cloud.db.collection('badge_def').count({})).result || 0;
    while (badgeDefMap.length < count) {
      let { result: tmp } = await app.cloud.db.collection('badge_def').find({}, {
        skip: badgeDefMap.length,
        limit: PAGE_SIZE,
      });
      if (!tmp || !tmp.length) {
        break;
      }
      badgeDefMap = badgeDefMap.concat(tmp);
    }
  }

  // 对每个徽章定义的 img 字段进行签名处理
  for (let badgeDef of badgeDefMap) {
    if (badgeDef.img) {
      badgeDef.img = await signCosUrl(badgeDef.img);
    }
  }

  return badgeDefMap.reduce((badgeDefMap, badgeDef) => {
    badgeDefMap[badgeDef._id] = badgeDef;
    return badgeDefMap
  }, {});
}

async function loadUserBadge(openid, badgeDefMap, options) {
  const userBadges = (await app.cloud.db.collection("badge").find({
    _openid: openid,
    catId: null
  })).result;
  // 过滤掉已被赠送出去的勋章
  const filteredBadges = userBadges.filter(badge => !badge.givenTime);
  const res = await mergeAndSortBadges(filteredBadges, badgeDefMap, options);
  return res;
}

async function loadCatBadge(catId) {
  const count = (await app.cloud.db.collection('badge').count({ catId: catId })).result;
  let allBadges = [];
  while (allBadges.length < count) {
    const tmp = (await app.cloud.db.collection('badge').find({
      catId: catId,
    }, { skip: allBadges.length })).result;
    allBadges = allBadges.concat(tmp);
  }
  return allBadges;
}

// 按照等级排序，并统计Badge的个数
async function mergeAndSortBadges(badges, badgeDefMap, options) {
  if (!badges || !badgeDefMap) {
    return;
  }
  // 顺便统计0个的情况
  let userBadgesMap = {};
  for (const id in badgeDefMap) {
    const badgeDef = badgeDefMap[id];
    userBadgesMap[id] = {
      _id: badgeDef._id,
      img: badgeDef.img,
      name: badgeDef.name,
      desc: badgeDef.desc,
      level: badgeDef.level,
      count: 0,
    }
  }

  // 合并已有
  for (const badge of badges) {
    const item = userBadgesMap[badge.badgeDef];
    if (item) {
      item.count++;
    }
  }

  let mergedBadges = Object.values(userBadgesMap);
  mergedBadges.sort((a, b) => levelOrderMap[a.level] - levelOrderMap[b.level]);

  if (options && options.keepZero) {
    return mergedBadges;
  }

  const res = mergedBadges.filter((value) => value.count);
  return res;
}

// 按等级排序徽章定义
async function sortBadgeDef(badgeDefs) {
  badgeDefs.sort((a, b) => levelOrderMap[a.level] - levelOrderMap[b.level]);
  return badgeDefs;
}

// 概率取到一位小数：9.09 → 9.1，60 → 60（整数照写）
function roundRate(rate) {
  return Math.round(rate * 10) / 10;
}

export {
  levelOrderMap,
  roundRate,
  loadBadgeDefMap,
  loadUserBadge,
  loadCatBadge,
  mergeAndSortBadges,
  sortBadgeDef,
}