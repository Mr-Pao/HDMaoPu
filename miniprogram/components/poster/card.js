// 喵ID 卡的排版和绘制：600×900 的设计坐标，整幅照片 + 底部信息卡，单页卡片。
// 纯绘制，不取数据、不下载；图片由 poster.js 加载好传进来。
import color from "./palette";

const WIDTH = 600;
const HEIGHT = 900;
const FONT = '"PingFang SC", "Hiragino Sans GB", sans-serif';
const MONO = 'Menlo, monospace';

// 底部信息卡的位置和圆角
const PLATE = { x: 24, y: 624, w: 552, h: 248, r: 28 };

// canvas 用不了图标字体，这里是 Tabler 同名图标的路径（24×24），只含 M / L / C
const ICONS = {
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

// 信息卡：盖在照片下沿的暖白圆角板，带一层柔和投影
function plate(g, scale, look) {
  g.save();
  g.shadowColor = color.shadow;
  g.shadowBlur = 30 * scale;
  g.shadowOffsetY = 8 * scale;
  g.fillStyle = look.plate;
  roundRect(g, PLATE.x, PLATE.y, PLATE.w, PLATE.h, [PLATE.r, PLATE.r, PLATE.r, PLATE.r]);
  g.fill();
  g.restore();
}

// 编号签：圆角小标签，基线对齐同一行文字
function noTag(g, no, look, x, baseline) {
  const value = `NO.${no}`;
  setFont(g, 19, 700, MONO);
  const width = g.measureText(value).width + 28;
  g.fillStyle = look.noBg;
  roundRect(g, x, baseline - 23, width, 34, [17, 17, 17, 17]);
  g.fill();
  text(g, value, x + 14, baseline + 1, 19, { weight: 700, color: look.noText, family: MONO });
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
  // 照片 cover 铺满整张卡，居中裁切；下沿压在信息卡下面
  const k = Math.max(WIDTH / photo.width, HEIGHT / photo.height);
  const w = photo.width * k;
  const h = photo.height * k;
  g.drawImage(photo, (WIDTH - w) / 2, (HEIGHT - h) / 2, w, h);

  // 下半截渐深，给信息卡垫一点层次；没有这一层照片会从卡片两侧亮出来抢眼
  const scrim = g.createLinearGradient(0, 440, 0, HEIGHT);
  scrim.addColorStop(0, 'rgba(20, 16, 12, 0)');
  scrim.addColorStop(1, 'rgba(20, 16, 12, 0.46)');
  g.fillStyle = scrim;
  g.fillRect(0, 440, WIDTH, HEIGHT - 440);

  // 署名：顶栏轻压一层暗，白字才压得住亮背景
  if (info.credit) {
    const top = g.createLinearGradient(0, 0, 0, 96);
    top.addColorStop(0, 'rgba(0, 0, 0, 0.34)');
    top.addColorStop(1, 'rgba(0, 0, 0, 0)');
    g.fillStyle = top;
    g.fillRect(0, 0, WIDTH, 96);
    clippedText(g, info.credit, WIDTH - 28, 40, 15, 420, { weight: 500, color: 'rgba(255, 255, 255, 0.94)', align: 'right' });
  }

  plate(g, scale, look);

  const left = 60;
  noTag(g, info.no, look, left, PLATE.y + 64);
  const nameBaseline = PLATE.y + 138;
  const nameW = nameText(g, info.name, left, nameBaseline, 60, 34, 296, look.text);
  genderIcon(g, info, look, left + nameW + 14, nameBaseline - 44, 38);

  // 花色和地点一行，满足条件时后面接状态标签
  const factsBaseline = PLATE.y + 180;
  const tagW = info.tag ? statusTagWidth(g, info.tag) + 14 : 0;
  const factsW = clippedText(g, info.facts, left, factsBaseline, 22, 344 - tagW, { weight: 500, color: look.sub });
  if (info.tag) statusTag(g, info.tag, look, left + factsW + 14, factsBaseline);
  clippedText(g, info.trait, left, PLATE.y + 218, 20, 344, { color: look.sub });

  const codeX = 488;
  const codeY = PLATE.y + 102;
  if (code) codeImage(g, code, codeX, codeY, 50);
  else codePlaceholder(g, codeX, codeY, 50);
  text(g, info.appName, codeX, PLATE.y + 192, 15, { weight: 500, color: look.sub, align: 'center' });
}

// 在已设好像素尺寸的 canvas 上画整张卡。info 见 poster.js 的 buildInfo；images 为 { photo, code }
function drawCard(canvas, info, images = {}) {
  const g = canvas.getContext('2d');
  const scale = canvas.width / WIDTH;
  const look = info.star
    ? {
      plate: color.starPlate,
      text: color.starText,
      sub: color.starSub,
      noBg: 'rgba(255, 255, 255, 0.14)',
      noText: color.starAccent,
      tagBg: color.starTagBg,
      tagText: color.starText,
    }
    : {
      plate: color.plate,
      text: color.text,
      sub: color.sub,
      noBg: color.accentLight,
      noText: color.accent,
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
