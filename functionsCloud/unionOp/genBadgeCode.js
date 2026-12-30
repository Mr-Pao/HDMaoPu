const { createInternalCtx } = require('./_helper.js')
const isManagerHandler = require('./isManager.js')

// 单个兑换码可兑换的徽章数上限：与 getBadge 的兑换校验共用同一口径（MAX_BADGE_COUNT=10），
// 超过这个数的码在前端永远兑不了，所以生成时就拦住
const MAX_BADGE_COUNT = 10
// 单次最多生成 20 个兑换码，避免被批量刷码
const MAX_GEN_COUNT = 20

module.exports = async (ctx) => {
  // 兑换码可换徽章，属于高权限操作：只有 manager>=2 能生成
  const isManager = await isManagerHandler(createInternalCtx(ctx, {
    openid: ctx.args.openid,
    req: 2
  }))
  if (!isManager) {
    return { ok: false, msg: 'not a manager' };
  }

  const {
    badgeLevel,
    badgeCount,
    validDays,
    genReason,
    genCount
  } = ctx.args;
  if (!isStringValid(badgeLevel)) {
    return {
      ok: false,
      msg: "无效的徽章等级" + badgeLevel
    };
  }
  // 每个码最多 10 枚徽章（与 getBadge 的兑换上限一致）
  if (!Number.isInteger(badgeCount) || badgeCount < 1 || badgeCount > MAX_BADGE_COUNT) {
    return {
      ok: false,
      msg: `兑换数量必须在 1 到 ${MAX_BADGE_COUNT} 之间`
    };
  }
  if (!isNumGE0(validDays)) {
    return {
      ok: false,
      msg: "无效的有效天数" + validDays
    };
  }
  if (!Number.isInteger(genCount) || genCount < 1 || genCount > MAX_GEN_COUNT) {
    return {
      ok: false,
      msg: "无效的生成个数" + genCount
    };
  }

  const genOpenid = ctx.args.openid;
  let genTime = new Date();
  const genTaskId = generateCode(6, 1, genTime);
  let validTime = getNthDayLastSecond(genTime, validDays > 0 ? validDays : 99999);

  let genCodes = [];
  for (let i = 0; i < genCount; i++) {
    genCodes.push({
      code: generateCode(4, 2, validTime),
      genTaskId,
      genCount,
      genTime,
      genReason,
      genOpenid,
      badgeLevel,
      badgeCount,
      validTime,
      isValid: true,
      useTime: null,
      useOpenid: null,
    });
  }
  if (genOpenid) {
    await ctx.cloud.db.collection('badge_code').insertMany(genCodes);
  }
  return {
    ok: true,
    genCodes: genCodes
  }


  // 判断只包含SABC四个字符，且只出现一次
  function isStringValid(str) {
    if (!str) {
      return false;
    }

    const validChars = new Set(['S', 'A', 'B', 'C']);
    const charCount = new Map();
    for (const char of str) {
      if (!validChars.has(char)) {
        return false;
      }
      charCount.set(char, (charCount.get(char) || 0) + 1);
      if (charCount.get(char) > 1) {
        return false;
      }
    }
    return true;
  }

  function isNumGE0(value) {
    if (typeof value !== 'number') {
      return false;
    }
    return value >= 0
  }

  function generateCode(segmentLength, segmentCount, validTime) {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 不包含 I 和 O 的字符集
    const codeLength = segmentLength * segmentCount;
    let code = '';
    const segments = [];
    for (let i = 0; i < codeLength; i++) {
      const char = chars.charAt(Math.floor(Math.random() * chars.length));
      code += char;
      if ((i + 1) % segmentLength === 0) {
        segments.push(code);
        code = '';
      }
    }
    const date = formatDate(validTime);
    return `${date}-${segments.join('-')}`;
  }

  function formatDate(date) {
    // 云端 TZ 是 UTC，直接取分量会让北京时间 0-8 点生成的码取到前一天
    const bj = new Date(new Date(date).getTime() + 8 * 3600 * 1000);
    const year = bj.getUTCFullYear();
    const month = (bj.getUTCMonth() + 1).toString().padStart(2, '0');
    const day = bj.getUTCDate().toString().padStart(2, '0');
    return `${year}${month}${day}`;
  }

  function getNthDayLastSecond(currentDate, n) {
    // 用 Date.UTC 显式构造，避免依赖容器本地时区（原来 new Date(y,m,d) 只在 TZ=UTC 时才对）
    // 目标：北京时间第 n 天 23:59:59.999
    return new Date(Date.UTC(currentDate.getUTCFullYear(), currentDate.getUTCMonth(), currentDate.getUTCDate() + n + 1) - 1 - 8 * 3600 * 1000);
  }
}
