/**
 * 生成首页 banner 的「猫片墙」背景图。
 *
 * 不是画出来的，是拿 photo.jsonl 里真实的猫照片、按喵影墙的几何拼出来的：
 *   3 条带（grow 200/108/150）、三档格宽、每条带起点错开 —— 相当于把漂移墙
 *   在某一帧截下来做成 351×138pt 的横幅。
 *
 * 用法：
 *   node maintenance/tools/makeWallBanner.mjs            # 默认 3x，输出到 gene-alogy 目录
 *   node maintenance/tools/makeWallBanner.mjs --out x.jpg
 *   node maintenance/tools/makeWallBanner.mjs --seed 7   # 换一批照片
 *
 * 换图只要重跑，不用动代码。
 */
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Jimp = require('jimp');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/* ---------- 参数 ---------- */
const args = process.argv.slice(2);
const argOf = (k, d) => {
  const i = args.indexOf(k);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};
const SEED = Number(argOf('--seed', 20261212));
const OUT = path.resolve(ROOT, argOf('--out', 'miniprogram/pages/public/images/genealogy/wall-bg.jpg'));
const SCALE = 3; // banner 351×138pt → 3 倍图
const QUALITY = 78;

// banner 尺寸（pt），和 .hero-swiper 的 351×138 对齐
const W_PT = 351;
const H_PT = 138;
const GAP_PT = 2;   // 格缝 / 带缝，对齐 .cell 的 6rpx
const R_PT = 8;     // 圆角，对齐 .cell 的 16rpx

// 三条带：高度按 gallery 的 LEVELS grow 分配，格宽按档位
// （gallery 整屏 8 行时是 215/168/119pt 宽、75pt 高，这里等比缩到 138pt 高）
const PRESETS = {
  // 3 带：和 gallery 的 hero/tall/wide 完全同比例，格子大、一眼看清猫，但只有 3 行像拼贴
  a: [
    { name: 'hero', grow: 200, cell: 150, offset: -22 },
    { name: 'tall', grow: 108, cell: 66,  offset: -58 },
    { name: 'wide', grow: 150, cell: 110, offset: -8  },
  ],
  // 4 带：多一行就成「面」，格宽仍三档错落
  b: [
    { name: 'hero', grow: 150, cell: 124, offset: -34 },
    { name: 'tall', grow: 100, cell: 62,  offset: -76 },
    { name: 'wide', grow: 130, cell: 104, offset: -12 },
    { name: 'tall', grow: 100, cell: 70,  offset: -48 },
  ],
  // 5 带：最密，接近「纹理」，猫变小但整块更像墙
  c: [
    { name: 'hero', grow: 130, cell: 110, offset: -30 },
    { name: 'tall', grow: 88,  cell: 58,  offset: -72 },
    { name: 'wide', grow: 118, cell: 96,  offset: -10 },
    { name: 'tall', grow: 88,  cell: 64,  offset: -50 },
    { name: 'wide', grow: 112, cell: 88,  offset: -26 },
  ],
};
const BANDS = PRESETS[argOf('--bands', 'b')] || PRESETS.b;

/* ---------- 工具 ---------- */
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function download(url) {
  return new Promise((resolve, reject) => {
    https.get(url, res => {
      if (res.statusCode !== 200) { reject(new Error(res.statusCode + ' ' + url)); return; }
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
    }).on('error', reject);
  });
}

// 圆角：直接把圆角外的像素 alpha 置 0，再合成时就透出底色
function roundCorners(img, radius) {
  const w = img.bitmap.width;
  const h = img.bitmap.height;
  const r = Math.max(0, Math.min(radius, Math.floor(Math.min(w, h) / 2)));
  if (!r) return img;
  img.scan(0, 0, w, h, function (x, y, idx) {
    const dx = x < r ? r - x : (x >= w - r ? x - (w - r - 1) : 0);
    const dy = y < r ? r - y : (y >= h - r ? y - (h - r - 1) : 0);
    if (dx > 0 && dy > 0 && Math.sqrt(dx * dx + dy * dy) > r) {
      this.bitmap.data[idx + 3] = 0;
    }
  });
  return img;
}

async function makeCell(buf, w, h, radius) {
  const img = await Jimp.read(buf);
  // 和 wxml 里的 mode="aspectFill" 同一套逻辑：铺满再居中裁
  img.cover(w, h, Jimp.HORIZONTAL_ALIGN_CENTER | Jimp.VERTICAL_ALIGN_MIDDLE);
  roundCorners(img, radius);
  return img;
}

/* ---------- 选照片 ---------- */
function loadPool() {
  const lines = fs.readFileSync(path.join(ROOT, 'maintenance/initDatabase/photo.jsonl'), 'utf8')
    .split('\n').filter(Boolean);
  const all = [];
  for (const line of lines) {
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    if (!o.photo_compressed || o.deleted) continue;
    all.push({ url: o.photo_compressed, cat: o.cat_id || o._id, best: !!o.best });
  }
  // best 是人工精选过的一张一只猫，先全部用完，不够再拿其余照片补
  return { best: all.filter(p => p.best), rest: all.filter(p => !p.best) };
}

function shuffleSeeded(arr, rnd) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function pickPhotos(n) {
  const { best, rest } = loadPool();
  const rnd = mulberry32(SEED);
  const picked = shuffleSeeded(best, rnd);
  if (picked.length < n) {
    // 补：同一只猫最多再拿一张，且不和已选的重复
    const used = new Set(picked.map(p => p.url));
    const extra = shuffleSeeded(rest, rnd).filter(p => !used.has(p.url));
    const perCat = new Map();
    for (const p of picked) perCat.set(p.cat, 1);
    for (const p of extra) {
      if (picked.length >= n) break;
      const c = perCat.get(p.cat) || 0;
      if (c >= 2) continue;
      perCat.set(p.cat, c + 1);
      picked.push(p);
    }
  }
  return picked.slice(0, n);
}

/* ---------- 拼 ---------- */
async function main() {
  const px = v => Math.round(v * SCALE);
  const W = px(W_PT);
  const H = px(H_PT);
  const gap = px(GAP_PT);
  const radius = px(R_PT);

  // 每条带要几张，先算出来才知道要下多少图
  const plan = [];
  const totalGrow = BANDS.reduce((s, b) => s + b.grow, 0);
  const usableH = H - gap * (BANDS.length - 1);
  for (const b of BANDS) {
    const bandH = Math.round(usableH * (b.grow / totalGrow));
    const cellW = px(b.cell);
    const need = Math.ceil((W - px(b.offset)) / (cellW + gap)) + 1;
    plan.push({ ...b, bandH, cellW, need, startX: px(b.offset) });
  }

  const totalNeeded = plan.reduce((s, b) => s + b.need, 0);
  // 每格一张、整张图不重样；多备几张，避免某张下载失败就断档
  const photos = pickPhotos(totalNeeded + 5);
  if (!photos.length) throw new Error('photo.jsonl 里没有可用照片');

  console.log(`下载 ${photos.length} 张，拼 ${W}×${H}…`);
  const buffers = [];
  for (const p of photos) {
    try {
      buffers.push(await download(p.url));
    } catch (e) {
      console.warn('  跳过', p.url.split('/').slice(-1)[0], e.message);
    }
  }
  if (!buffers.length) throw new Error('一张都没下载成功，检查 COS 是否可读');
  console.log(`  成功 ${buffers.length} 张`);

  // 底：卡片白（banner 底色是 --dk-card: #ffffff），格缝露出来的就是它
  const base = new Jimp(W, H, 0xffffffFF);

  let ci = 0;
  let y = 0;
  for (const band of plan) {
    let x = band.startX;
    let k = 0;
    while (x < W && k < band.need) {
      if (ci >= buffers.length) ci = 0;              // 兜底，正常不会触发
      const buf = buffers[ci++];
      const cell = await makeCell(buf, band.cellW, band.bandH, radius);
      // 允许左侧起点为负：等于漂移墙停在了某个中间位置，看起来更自然
      base.composite(cell, Math.max(x, 0) - (x < 0 ? -x : 0), y);
      x += band.cellW + gap;
      k++;
    }
    y += band.bandH + gap;
  }

  base.quality(QUALITY);
  const buf = await base.getBufferAsync(Jimp.MIME_JPEG);
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, buf);
  console.log(`写出 ${path.relative(ROOT, OUT)}  ${(buf.length / 1024).toFixed(1)}KB  ${W}×${H}`);
}

main().catch(e => {
  console.error('失败:', e.message);
  process.exit(1);
});
