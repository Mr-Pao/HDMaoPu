// 喵ID 卡的排版和绘制：600×900 的设计坐标，照片 + 后脑勺 + 名字卡，单页卡片。
// 纯绘制，不取数据、不下载；图片由 poster.js 加载好传进来。
import color from "./palette";
import { paintCoat } from "./coat";

const WIDTH = 600;
const HEIGHT = 900;
const FONT = '"PingFang SC", "Hiragino Sans GB", sans-serif';
const MONO = 'Menlo, monospace';

// canvas 用不了图标字体，这里是 Tabler 同名图标的路径（24×24），只含 M / L / C
const ICONS = {
  'photo': 'M15 8L15.01 8M3 6C3 4.34 4.34 3 6 3L18 3C19.66 3 21 4.34 21 6L21 18C21 19.66 19.66 21 18 21L6 21C4.34 21 3 19.66 3 18L3 6M3 16L8 11C8.93 10.11 10.07 10.11 11 11L16 16M14 14L15 13C15.93 12.11 17.07 12.11 18 13L21 16',
  'gender-male': 'M5 14C5 16.76 7.24 19 10 19C12.76 19 15 16.76 15 14C15 11.24 12.76 9 10 9C7.24 9 5 11.24 5 14M19 5L13.6 10.4M19 5L14 5M19 5L19 10',
  'gender-female': 'M7 9C7 11.76 9.24 14 12 14C14.76 14 17 11.76 17 9C17 6.24 14.76 4 12 4C9.24 4 7 6.24 7 9M12 14L12 21M9 18L15 18',
};

function icon(g, name, x, y, size, stroke, width = 2) {
  g.save();
  g.translate(x, y);
  g.scale(size / 24, size / 24);
  g.strokeStyle = stroke;
  g.lineWidth = width;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.beginPath();
  for (const part of ICONS[name].match(/[MLC][^MLC]+/g)) {
    const n = part.slice(1).split(' ').map(Number);
    if (part[0] === 'M') g.moveTo(n[0], n[1]);
    else if (part[0] === 'L') g.lineTo(n[0], n[1]);
    else g.bezierCurveTo(...n);
  }
  g.stroke();
  g.restore();
}

function setFont(g, size, weight = 400, family = FONT) {
  g.font = `${weight} ${size}px ${family}`;
}

function text(g, value, x, y, size, options = {}) {
  setFont(g, size, options.weight, options.family);
  g.fillStyle = options.color;
  g.textAlign = options.align || 'left';
  g.textBaseline = 'alphabetic';
  g.fillText(value, x, y);
  return g.measureText(value).width;
}

// 按当前字体截断到 max 宽
function clip(g, value, max) {
  if (g.measureText(value).width <= max) return value;
  const chars = Array.from(value);
  while (chars.length && g.measureText(chars.join('') + '…').width > max) chars.pop();
  return chars.join('') + '…';
}

function clippedText(g, value, x, y, size, max, options) {
  setFont(g, size, options.weight);
  return text(g, clip(g, value, max), x, y, size, options);
}

// 名字太长时先缩小字号，缩到底还放不下再省略
function nameText(g, value, x, y, size, minSize, max, fill) {
  let s = size;
  setFont(g, s, 600);
  while (s > minSize && g.measureText(value).width > max) {
    s -= 2;
    setFont(g, s, 600);
  }
  return clippedText(g, value, x, y, s, max, { weight: 600, color: fill });
}

function paragraph(g, value, x, y, size, max, lineHeight, maxLines, fill) {
  setFont(g, size);
  const lines = [];
  let current = '';
  for (const char of Array.from(value)) {
    if (current && g.measureText(current + char).width > max && !'，。、！？；：'.includes(char)) {
      lines.push(current);
      current = '';
    }
    current += char;
  }
  if (current) lines.push(current);
  if (lines.length > maxLines) {
    lines.length = maxLines;
    lines[maxLines - 1] = clip(g, lines[maxLines - 1].replace(/[，。、！？；：]$/, '') + '…', max).replace(/…+$/, '…');
  }
  lines.forEach((row, i) => text(g, row, x, y + i * lineHeight, size, { color: fill }));
}

// 四角分别给半径：左上、右上、右下、左下
function roundRect(g, x, y, w, h, [tl, tr, br, bl]) {
  g.beginPath();
  g.moveTo(x + tl, y);
  g.arcTo(x + w, y, x + w, y + h, tr);
  g.arcTo(x + w, y + h, x, y + h, br);
  g.arcTo(x, y + h, x, y, bl);
  g.arcTo(x, y, x + w, y, tl);
  g.closePath();
}

// 头以外的区域：沿头顶轮廓从左到右，再从卡片上沿绕回来。
// 绝育的猫剪平一侧耳尖（公左母右，按猫自己的左右），正面看到的是后脑勺，左右和背面相反
function outsideHead(g, y, info, face) {
  const cut = info.sterilized && (info.gender === '公' || info.gender === '母');
  const cutLeft = cut && (info.gender === '公') !== face;
  const cutRight = cut && !cutLeft;
  const tip = y - 122;
  const ear = (mirror, flat) => {
    const X = x => (mirror ? WIDTH - x : x);
    const points = flat
      ? [[40, y + 6], [57, tip + 30, 16], [104, tip + 36, 16], [196, y - 24]]
      : [[40, y + 6], [68, tip - 8, 30], [196, y - 24]];
    if (mirror) points.reverse();
    points.forEach(([x, py, r], i) => {
      const next = points[i + 1];
      if (r) g.arcTo(X(x), py, X(next[0]), next[1], r);
      else g.lineTo(X(x), py);
    });
  };
  g.beginPath();
  g.moveTo(-2, y + 70);
  g.bezierCurveTo(2, y + 42, 18, y + 22, 40, y + 6);
  ear(false, cutLeft);
  g.bezierCurveTo(250, y - 40, 350, y - 40, 404, y - 24);
  ear(true, cutRight);
  g.bezierCurveTo(582, y + 22, 598, y + 42, 602, y + 70);
  g.lineTo(602, -2);
  g.lineTo(-2, -2);
  g.closePath();
}

// darkAt(x, y)：卡片后面这一点的毛是不是黑的
function infoCard(g, scale, y, h, look, no, darkAt) {
  g.save();
  g.shadowColor = color.shadow;
  g.shadowBlur = 26 * scale;
  g.shadowOffsetY = 6 * scale;
  g.fillStyle = look.plate;
  roundRect(g, 32, y, 536, h, [no ? 0 : 16, 16, 16, 16]);
  g.fill();
  g.restore();
  if (!no) return;
  // 编号签，和猫详情页名字上方那块同形
  setFont(g, 24, 700, MONO);
  const width = g.measureText(no).width + 64;
  // 签的边沿多半压在黑毛上用浅色，其余用深色，免得和毛糊在一起
  const right = 32 + width;
  const edge = [0.1, 0.3, 0.5, 0.7, 0.9].map(t => [32 + width * t, y - 42]).concat([[28, y - 28], [28, y - 8], [right + 4, y - 28], [right + 4, y - 8]]);
  const light = edge.filter(([x, py]) => darkAt(x, py)).length > edge.length / 2;
  // 编号签跟本地深绿主题：浅毛上深绿底白字，深毛上浅绿底深绿字，都保住对比度
  const tab = look.tab || (light ? color.accentLight : color.accent);
  const tabText = look.tabText || (light ? color.accentInk : '#fff');
  g.fillStyle = tab;
  roundRect(g, 32, y - 40, width, 41, [12, 12, 0, 0]);
  g.fill();
  text(g, 'No.', 48, y - 11, 15, { weight: 600, color: tabText, family: MONO });
  text(g, no, 78, y - 11, 24, { weight: 700, color: tabText, family: MONO });
}

function genderIcon(g, info, look, x, y, size) {
  if (info.gender !== '公' && info.gender !== '母') return 0;
  const male = info.gender === '公';
  const stroke = info.star ? (male ? color.maleOnDark : color.femaleOnDark) : (male ? color.male : color.female);
  icon(g, male ? 'gender-male' : 'gender-female', x, y, size, stroke, 2.4);
  return size;
}

function statusTagWidth(g, value) {
  setFont(g, 18, 500);
  return g.measureText(value).width + 24;
}

// 状态标签，baseline 和同一行文字对齐
function statusTag(g, value, look, x, baseline) {
  g.fillStyle = look.tagBg;
  roundRect(g, x, baseline - 22, statusTagWidth(g, value), 30, [15, 15, 15, 15]);
  g.fill();
  text(g, value, x + 12, baseline - 1, 18, { weight: 500, color: look.tagText });
}

// 小程序码拿不到时的占位：浅绿圆底 + 深绿爪印，和深绿主题配套
function codePlaceholder(g, x, y, r) {
  g.save();
  g.beginPath();
  g.arc(x, y, r, 0, Math.PI * 2);
  g.closePath();
  g.fillStyle = color.accentLight;
  g.fill();
  g.fillStyle = color.accent;
  [[-0.40, -0.22], [-0.14, -0.40], [0.14, -0.40], [0.40, -0.22]].forEach(([dx, dy]) => {
    g.beginPath();
    g.ellipse(x + dx * r, y + dy * r, r * 0.135, r * 0.17, 0, 0, Math.PI * 2);
    g.fill();
  });
  g.beginPath();
  g.ellipse(x, y + r * 0.16, r * 0.34, r * 0.26, 0, 0, Math.PI * 2);
  g.fill();
  g.restore();
}

// 裁成正圆的小程序码，深色卡上也有白底
function codeImage(g, image, x, y, r) {
  g.save();
  g.beginPath();
  g.arc(x, y, r, 0, Math.PI * 2);
  g.closePath();
  g.fillStyle = '#fff';
  g.fill();
  g.clip();
  const size = r * 2 * 0.96;
  g.drawImage(image, x - size / 2, y - size / 2, size, size);
  g.restore();
}

function drawFront(g, scale, info, look, photo, code) {
  const headY = 596;
  const cardY = 676;
  g.save();
  // 后脑勺：花纹和背面那张脸左右互换
  g.translate(WIDTH, 0);
  g.scale(-1, 1);
  const darkAt = paintCoat(g, info, info.seed, headY, [32, cardY - headY, 568, 868 - headY]);
  g.restore();

  g.save();
  outsideHead(g, headY, info, false);
  g.clip();
  const areaH = 668;
  const k = Math.max(WIDTH / photo.width, areaH / photo.height);
  const w = photo.width * k;
  const h = photo.height * k;
  g.drawImage(photo, (WIDTH - w) / 2, (areaH - h) / 2, w, h);
  g.restore();

  if (info.credit) {
    g.save();
    g.shadowColor = 'rgba(0, 0, 0, 0.55)';
    g.shadowBlur = 8 * scale;
    clippedText(g, info.credit, WIDTH - 26, 40, 16, 400, { weight: 500, color: '#fff', align: 'right' });
    g.restore();
  }

  infoCard(g, scale, cardY, 192, look, info.no, (x, y) => darkAt(WIDTH - x, y));
  const nameW = nameText(g, info.name, 58, cardY + 78, 62, 36, 312, look.text);
  genderIcon(g, info, look, 58 + nameW + 14, cardY + 34, 40);
  // 状态标签接在花色、地点后面，先给它留出宽度
  const tagW = info.tag ? statusTagWidth(g, info.tag) + 14 : 0;
  const factsW = clippedText(g, info.facts, 60, cardY + 118, 21, 360 - tagW, { weight: 500, color: look.text });
  if (info.tag) statusTag(g, info.tag, look, 60 + factsW + 14, cardY + 118);
  clippedText(g, info.trait, 60, cardY + 152, 20, 360, { color: look.sub });
  if (code) codeImage(g, code, 500, cardY + 82, 54);
  else codePlaceholder(g, 500, cardY + 82, 54);
  text(g, info.appName, 500, cardY + 162, 15, { weight: 500, color: look.sub, align: 'center' });
}

// 在已设好像素尺寸的 canvas 上画整张卡。info 见 poster.js 的 buildInfo；images 为 { photo, code }
function drawCard(canvas, info, images = {}) {
  const g = canvas.getContext('2d');
  const scale = canvas.width / WIDTH;
  const look = info.star
    ? { plate: color.starPlate, text: color.starText, sub: color.starSub, tab: color.starPlate, tabText: color.starText, tagBg: color.starTagBg, tagText: color.starText }
    : {
      plate: color.plate,
      text: color.text,
      sub: color.sub,
      tagBg: color.seekBg,
      tagText: color.seekText,
    };
  g.setTransform(scale, 0, 0, scale, 0, 0);
  g.clearRect(0, 0, WIDTH, HEIGHT);
  g.save();
  roundRect(g, 0, 0, WIDTH, HEIGHT, [28, 28, 28, 28]);
  g.clip();
  drawFront(g, scale, info, look, images.photo, images.code);
  g.restore();
}

export { drawCard, WIDTH, HEIGHT };
