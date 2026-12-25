const crypto = require('crypto')
const { LEVELS, loadLevelWeights, loadBadgeLevelDict, getLevelWeights } = require('./badgeProbs.js')

module.exports = async (ctx) => {
  // 抽取的个数
  let count = ctx.args.count;
  // 抽取的原因
  let reason = ctx.args.reason;
  // 使用的兑换码
  const badgeCode = ctx.args.badgeCode;
  // 兑换的范围
  let badgeLevel = LEVELS;
  // 当前用户
  const openid = ctx.args.openid;

  // 未使用兑换码时只允许页面声明的免费领取原因，并按用户/日期/次数原子限制次数。
  // 与前端 badge.js / badge.wxml 的口径一致：
  //   checkIn         每天 1 次 × 1 枚
  //   watchPictureAD  每天 3 次 × 1 枚（todayPicLimit=3）
  //   watchVideoAD    每天 3 次 × 2 枚（todayVideoLimit=6）
  if (badgeCode == undefined) {
    const rules = {
      checkIn: { expectedCount: 1, dailyTimes: 1 },
      watchPictureAD: { expectedCount: 1, dailyTimes: 3 },
      watchVideoAD: { expectedCount: 2, dailyTimes: 3 },
    }
    const rule = Object.prototype.hasOwnProperty.call(rules, reason) ? rules[reason] : null
    if (!rule) {
      return { ok: false, msg: '领取方式无效' }
    }
    if (count !== rule.expectedCount) {
      return { ok: false, msg: '领取数量无效' }
    }
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    let claimed = false
    for (let i = 0; i < rule.dailyTimes; i++) {
      const claimId = 'badge_' + crypto.createHash('sha256')
        .update(`${openid}\0${reason}\0${day}\0${i}`).digest('hex').slice(0, 40)
      try {
        await ctx.cloud.db.collection('badge_claim').insertOne({
          _id: claimId, _openid: openid, reason, acquireTime: now,
        })
        claimed = true
        break
      } catch (e) {
        // 该序号已被占用（_id 唯一约束保证并发原子性），继续试下一个
      }
    }
    if (!claimed) return { ok: false, msg: '今日该领取方式已达上限' }
  }

  // 如果有使用兑换码，那按照它指定的数量来获取
  if (badgeCode != undefined) {
    const now = new Date();
    const { result: preflight } = await ctx.cloud.db.collection('badge_code').findOne({ code: badgeCode })
    if (!preflight || !Number.isInteger(preflight.badgeCount) || preflight.badgeCount < 1 || preflight.badgeCount > 10) {
      return { ok: false, msg: '兑换数量必须在 1 到 10 之间' }
    }
    // 原子抢占：只有 isValid、未使用、未过期的码才能被更新成功。
    // 原来先 findOne 校验再在末尾 updateOne，并发下多人会同时通过校验、重复使用同一个码。
    const claimed = await ctx.cloud.db.collection('badge_code').updateOne({
      code: badgeCode,
      isValid: true,
      useTime: null,
      validTime: { $gt: { $date: now.toISOString() } }
    }, {
      $set: { useTime: now, useOpenid: openid }
    });
    if (!claimed || !claimed.n) {
      return {
        ok: false,
        msg: "兑换码无效"
      };
    }
    const {
      result: codeItem
    } = await ctx.cloud.db.collection('badge_code').findOne({
      code: badgeCode
    });
    if (!codeItem) {
      await ctx.cloud.db.collection('badge_code').updateOne({ code: badgeCode, useOpenid: openid }, { $set: { useTime: null, useOpenid: null } })
      return { ok: false, msg: '兑换码无效' }
    }
    count = codeItem.badgeCount;
    badgeLevel = String(codeItem.badgeLevel || '').split('');
    reason = `code-${badgeCode}`;
  }

  // 单次兑换上限 10 枚，兑换码指定的数量同样受限
  if (!Number.isInteger(count) || count < 1 || count > 10) {
    return {
      ok: false,
      msg: "兑换数量必须在 1 到 10 之间"
    };
  }
  // 获取徽章配置（按等级映射）和各等级权重（配置存 setting.badge_weights，未配置为默认值）
  const [badgeLevelDict, weights] = await Promise.all([
    loadBadgeLevelDict(ctx),
    loadLevelWeights(ctx),
  ]);

  // 等级随机选取的概率：没有徽章或权重为 0 的等级不参与
  const levelProbs = getLevelWeights(badgeLevel, badgeLevelDict, weights);

  if (!Object.keys(levelProbs).length) {
    if (badgeCode != undefined) await ctx.cloud.db.collection('badge_code').updateOne({ code: badgeCode, useOpenid: openid }, { $set: { useTime: null, useOpenid: null } })
    return { ok: false, msg: 'no badge or probs' }
  }

  // 开始随机；中途失败时删除本批次已写徽章并释放兑换码，避免部分发放。
  let badges = [];
  try {
    for (let round = 0; badges.length < count && round < count; round++) {
      const level = randomPickWithWeight(levelProbs);
      const badgeType = randomPick(badgeLevelDict[level]);
      const badge = { badgeDef: badgeType._id, _openid: openid, acquireTime: new Date(), catId: null, reason }
      if (!openid) throw new Error('unauthenticated')
      const inserted = await ctx.cloud.db.collection('badge').insertOne(badge);
      badges.push({ ...badge, _id: inserted.insertedId || inserted._id });
    }
  } catch (e) {
    for (const badge of badges) {
      if (badge._id) await ctx.cloud.db.collection('badge').deleteOne({ _id: badge._id, _openid: openid })
    }
    if (badgeCode != undefined) await ctx.cloud.db.collection('badge_code').updateOne({ code: badgeCode, useOpenid: openid }, { $set: { useTime: null, useOpenid: null } })
    throw e
  }

  // 兑换码已在开头原子抢占并标记使用，这里不再重复更新
  return {
    ok: true,
    badges
  };
}

function randomPickWithWeight(weightedDict) {
  const candidates = Object.keys(weightedDict); // 获取所有候选元素
  const weights = Object.values(weightedDict); // 获取所有权重
  const totalWeight = weights.reduce((acc, cur) => acc + cur, 0); // 计算所有权重的总和
  const randomWeight = Math.random() * totalWeight; // 生成一个0到总权重之间的随机数
  let weightSum = 0;

  for (let i = 0; i < candidates.length; i++) {
    weightSum += weights[i];
    if (randomWeight < weightSum) {
      return candidates[i]; // 返回随机选中的元素
    }
  }

  // 如果没有选中任何元素，则返回最后一个元素
  return candidates[candidates.length - 1];
}

function randomPick(arr) {
  const randomIndex = Math.floor(Math.random() * arr.length); // 生成一个0到数组长度之间的随机整数
  return arr[randomIndex]; // 返回随机选中的元素
}
