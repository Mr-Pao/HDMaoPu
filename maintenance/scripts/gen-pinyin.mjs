// 生成拼音首字母表，写入两端：
//   miniprogram/utils/pinyin.js      （小程序端，搜索时把中文转首字母）
//   functionsCloud/unionOp/_pinyin.js（改名时生成 cat.name_py）
//   functionsCloud/timeTrigger/_pinyin.js（回填历史 name_py）
//
// 为什么生成静态表而不是运行时引库：两端要同时用，装依赖会各多几百 KB，
// 而 pinyin-pro 只需要在生成期用一次。表覆盖 GB2312 全部 6763 个汉字。
//
// 用法（pinyin-pro 只在这一步需要，不要写进 package.json）：
//   npm i --no-save pinyin-pro && node maintenance/scripts/gen-pinyin.mjs
//
// 需要重跑的情况：发现猫名里的生僻字查不到拼音首字母（表外字符会原样返回）。

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

let pinyin;
try {
  ({ pinyin } = require('pinyin-pro'));
} catch (e) {
  console.error('缺少 pinyin-pro：先执行 npm i --no-save pinyin-pro');
  process.exit(1);
}

// 只枚举 GB2312 汉字区：一级 0xB0A1–0xD7F9、二级 0xD8A1–0xF7FE，合计 6763 字。
// 不要放宽到 GBK 扩展区（0x81–0xA0）：那里的生僻字会把表撑到 2 万多字、
// 包体积多出 80KB 以上，而猫名与日常用语几乎用不到。
const decoder = new TextDecoder('gbk');
const chars = [];
const seen = new Set();
for (let hi = 0xb0; hi <= 0xf7; hi++) {
  for (let lo = 0xa1; lo <= 0xfe; lo++) {
    const ch = decoder.decode(Uint8Array.from([hi, lo]));
    if (ch.length !== 1) continue;
    const code = ch.codePointAt(0);
    if (code < 0x4e00 || code > 0x9fff || seen.has(ch)) continue;
    seen.add(ch);
    chars.push(ch);
  }
}

const letters = pinyin(chars.join(''), { pattern: 'first', toneType: 'none', type: 'array' })
  .map(l => (/^[a-z]$/i.test(l || '') ? l.toLowerCase() : '?'));

const unknown = letters.filter(l => l === '?').length;
if (unknown > 0) {
  console.warn(`警告：${unknown} 个汉字没取到首字母，会以 '?' 落表（搜索时匹配不到）`);
}

const body = `// 中文姓名/猫名转拼音首字母，供搜索使用。
//
// 为什么自带一张表而不是引第三方库：小程序包和云函数都要用，装依赖会让
// 两端各多一份几百 KB 的库；这张表由脚本从 pinyin-pro 一次性生成，覆盖
// GB2312 全部 ${chars.length} 个汉字（日常用字基本都在里面），运行时零依赖。
// 表外字符（生僻字、数字、英文）原样返回，所以 nini / 黑豆2 这种混排不会坏。
//
// 重新生成：maintenance/scripts/gen-pinyin.mjs

const PY_CHARS = ${JSON.stringify(chars.join(''))};
const PY_INITIALS = ${JSON.stringify(letters.join(''))};

const PY_INDEX = new Map();
for (let i = 0; i < PY_CHARS.length; i++) PY_INDEX.set(PY_CHARS.charAt(i), PY_INITIALS.charAt(i));

// 取单字拼音首字母；表外字符原样返回
function pyInitialOf(ch) {
  return PY_INDEX.get(ch) || ch;
}

// 整串转拼音首字母（小写），非中文字符原样保留
function toPyInitials(text) {
  let out = '';
  for (const ch of String(text == null ? '' : text)) out += pyInitialOf(ch);
  return out.toLowerCase();
}

// 输入里是否含有汉字，用于决定要不要额外比对拼音
function hasChinese(text) {
  for (const ch of String(text == null ? '' : text)) {
    if (PY_INDEX.has(ch)) return true;
  }
  return false;
}

module.exports = { toPyInitials, pyInitialOf, hasChinese };
`;

const targets = [
  'miniprogram/utils/pinyin.js',
  'functionsCloud/unionOp/_pinyin.js',
  'functionsCloud/timeTrigger/_pinyin.js',
];
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '../..');
for (const rel of targets) {
  fs.writeFileSync(path.join(root, rel), body, 'utf8');
  console.log(`written ${rel}`);
}
console.log(`汉字 ${chars.length} 个，未识别首字母 ${unknown} 个`);
