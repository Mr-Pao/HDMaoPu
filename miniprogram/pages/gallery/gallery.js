import { signCosUrl } from "../../utils/common";
import { getCatItemMulti } from "../../utils/cat";
import { likeCheck, likeAdd } from "../../utils/inter";
import { isAuditModeOn } from "../../utils/user";
import config from "../../config";

const app = getApp();

// 8 行，按 4 行一个循环做三档行高：hero / tall / wide / tall
const ROWS = 8;
// 每行取多少张（复制一份后节点数翻倍）
// PER_ROW 直接决定常驻 <image> 节点数：8 行 × (PER_ROW×2) 张。
// 从 12 降到 8，墙的节点数从 192 降到 128（-33%），低端机掉帧明显缓解；
// 因为拼了一份副本做无缝循环，PER_ROW 只影响“循环前展示多少张不同照片”，
// 不影响铺满屏幕，观感几乎不变。
const PER_ROW = 8;
// 一次拉多少张：从全量的随机位置取一段。抽取量必须大于上墙张数，
// 洗牌后再丢掉一部分，观感上才真的像随手抽的，不是每次都是同一批
const FETCH_LIMIT = 100;
// 真正铺到墙上的张数：8 行 × 8 张，正好一屏不重样
const WALL_SIZE = 64;

// 行高与格宽三档：hero 行最高最宽，wide 次之，tall 最窄。
// 三档拉开才有节奏，四行等宽会像四根带子。格宽由 wxss 的 .cell--* 决定。
const LEVELS = [
  { level: 'hero', grow: 200 },
  { level: 'tall', grow: 108 },
  { level: 'wide', grow: 150 },
  { level: 'tall', grow: 108 },
];
// 每行漂流时长各不相同：同一速度会像一整块在平移，不像各自漂流
const DURS = [58, 42, 52, 46, 62, 40, 56, 44];

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = a[i];
    a[i] = a[j];
    a[j] = t;
  }
  return a;
}

// 从抽到的那批里挑上墙的照片：先洗牌，再把同一只猫的照片错开。
// 同一只猫的连拍本来就像，单靠随机顺序仍会两三张挨着，观感上像「一张图重复了」；
// 这里按「和上一张不是同一只猫」优先取，实在只剩同猫的才允许相邻
function pickWall(pool, size) {
  const rest = shuffle(pool);
  const out = [];
  while (out.length < size && rest.length) {
    const prev = out[out.length - 1];
    let pick = 0;
    if (prev && prev.cat_id) {
      const i = rest.findIndex((x) => x.cat_id !== prev.cat_id);
      if (i >= 0) pick = i;
    }
    out.push(rest.splice(pick, 1)[0]);
  }
  return out;
}

// 把猫档案压成浮层要展示的几行字；状态胶囊由 wxml 里的 catStatus.wxs 统一产出
function buildBrief(cat, cat_id) {
  if (!cat) {
    return { cat: null, cat_id: cat_id || '', name: '', where: '', colour: '', gender: '', score: '0.0', photos: 0 };
  }
  return {
    cat,
    cat_id: cat_id || cat._id || '',
    name: cat.name || '',
    where: cat.area ? cat.campus + ' ' + cat.area : (cat.campus || ''),
    colour: cat.colour || '',
    gender: cat.gender || '',
    score: (cat.rating && cat.rating.avgScoreDisp) || '0.0',
    photos: cat.photo_count_total || 0,
  };
}

Page({
  jsData: {
    // 抽到的那批里挑出来上墙的
    pool: [],
    // 抽到的整批，换一批时从这里重新挑，不是把同一批重排
    all: [],
    briefMap: {},
    liking: false,
  },
  data: {
    loading: true,
    rows: [],
    total: 0,
    statusBarHeight: 20,
    text_cfg: config.text,
    adopt_desc: config.cat_status_adopt,
    // 简便审核模式：隐藏状态胶囊、照片数与点赞数
    auditMode: false,
    viewer: { show: false, url: '', brief: null, credit: '', id: '', likes: 0, liked: false },
  },
  onShow: function () {
    // 从别页返回时把浮层收掉，别让上一张还停在屏幕上
    if (this.data.viewer.show) this.closeViewer();
    // 简便审核模式：隐藏状态胶囊、照片数与点赞数
    isAuditModeOn().then(v => {
      if (v !== this.data.auditMode) this.setData({ auditMode: v });
    }).catch(e => console.warn('[gallery] isAuditModeOn failed:', e));
  },
  // 现在是从「关于」navigateTo 进来的，没有 tabBar 也没有系统标题栏，得自己给返回口；
  // 万一是从旧分享卡片直接进来的（页面栈只有一层），退回关于页
  goBack: function () {
    if (getCurrentPages().length > 1) {
      wx.navigateBack();
    } else {
      wx.switchTab({ url: '/pages/info/info' });
    }
  },
  onShareAppMessage: function () {
    const first = (this.jsData.pool[0] || {});
    return {
      title: this.data.total ? config.text.app_name + ' · 猫图 ' + this.data.total + ' 张' : config.text.app_name + ' · 猫图',
      path: '/pages/gallery/gallery',
      ...(first.thumb ? { imageUrl: first.thumb } : {})
    };
  },
  onShareTimeline: function () {
    const shared = this.onShareAppMessage();
    return {
      title: shared.title,
      query: '',
      ...(shared.imageUrl ? { imageUrl: shared.imageUrl } : {})
    };
  },
  onLoad: function () {
    // 火大版无 utils/nav 的 applyNav，这里自己取状态栏高度（HUD 顶部定位用）
    let statusBarHeight = 20;
    try {
      const win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
      statusBarHeight = win.statusBarHeight || 20;
    } catch (e) { /* 兜底 20 */ }
    this.setData({ statusBarHeight });
    this.load();
  },
  onPullDownRefresh: function () {
    this.load().then(() => wx.stopPullDownRefresh());
  },

  load: async function () {
    // 请求序号：onLoad 与下拉刷新（或连续下拉）并发时只认最后一轮，旧回包丢弃
    const seq = this._loadSeq = (this._loadSeq || 0) + 1;
    this.setData({ loading: true });
    try {
      // 先数总数：随机起点要从全量里挑。只取最近的一段，不管怎么洗牌，
      // 每次进来看到的都是同一批照片，「换一批」也只是换个顺序
      let total = 0;
      try {
        const { result } = await app.cloud.db.collection('photo').count({ verified: true });
        if (typeof result === 'number') total = result;
      } catch (e) {
        console.warn('[gallery] 照片计数失败', e);
      }
      if (seq !== this._loadSeq) return;

      let photos = [];
      try {
        const skip = total > FETCH_LIMIT ? Math.floor(Math.random() * (total - FETCH_LIMIT)) : 0;
        const { result } = await app.cloud.db.collection('photo').find(
          { verified: true },
          { sort: { mdate: -1, _id: 1 }, skip, limit: FETCH_LIMIT }
        );
        photos = result || [];
      } catch (e) {
        console.warn('[gallery] 照片加载失败', e);
      }
      if (seq !== this._loadSeq) return;

      if (!photos.length) {
        this.setData({ loading: false, rows: [], total: 0 });
        return;
      }

      // 照片本身不带 cat 对象，按 cat_id 批量取一次猫档案（$in 分批 + 缓存）
      const catIds = [];
      for (const p of photos) {
        if (p.cat_id && catIds.indexOf(p.cat_id) < 0) catIds.push(p.cat_id);
      }
      const catMap = {};
      try {
        const cats = (await getCatItemMulti(catIds)) || [];
        catIds.forEach((id, i) => { if (cats[i]) catMap[id] = cats[i]; });
      } catch (e) {
        console.warn('[gallery] 猫档案加载失败', e);
      }
      if (seq !== this._loadSeq) return;

      if (!total) total = photos.length;

      // 首屏不签任何云函数：
      //   · 缩略图走「公开读 + imageMogr2」，一次往返都不用，顺手把图片压掉八成
      //     （原图 1280×1707 平均 280KB，墙上格子最大 190pt，360px 是清晰度和体积的折中：
      //      同一张 506KB → 98KB；再降到 300px 只省 27KB，放大到格子尺寸会明显发虚）
      //   · 大图地址只存原始 URL，点开哪张才签哪张 —— 以前是 100 张全签，
      //     并发 6 要 17 轮串行，光签名就好几秒
      const SIGN_CONCURRENCY = 12;
      const THUMB_PX = 360;
      const pool = [];
      const briefMap = {};
      for (let i = 0; i < photos.length; i += SIGN_CONCURRENCY) {
        const batch = photos.slice(i, i + SIGN_CONCURRENCY);
        const signed = await Promise.all(batch.map(async p => {
          const raw = p.photo_compressed || p.photo_id;
          const thumb = await signCosUrl(raw, { thumb: THUMB_PX });
          return {
            id: p._id,
            thumb,
            // 原始地址，签好在 preview 里按需做
            full: p.photo_id || raw,
            cat_id: p.cat_id || '',
            // 点赞数直接读记录上的计数字段，打开大图不必再查一次
            likes: Number(p.like_count) || 0,
            // 卡片上署名用；两个字段都可能为空，没有就不显示这一行
            credit: p.photographer || (p.userInfo && p.userInfo.nickName) || '',
          };
        }));
        // 签名期间已有新一轮加载：本轮作废，不再继续签名或回写
        if (seq !== this._loadSeq) return;
        signed.forEach(item => {
          if (!item.thumb) return;
          const cat = catMap[item.cat_id] || null;
          if (cat && !briefMap[item.cat_id]) {
            briefMap[item.cat_id] = buildBrief(cat, item.cat_id);
          }
          pool.push(item);
        });
      }

      // 一张图都签不出来时按空态处理，别让 HUD 显示「N 张」而墙上什么都没有
      if (!pool.length) {
        this.setData({ loading: false, rows: [], total: 0 });
        return;
      }

      // 抽到的那批里只挑一屏的量上墙，剩下的留给「换一批」；挑的时候把同一只猫错开
      const all = shuffle(pool);
      this.jsData.all = all;
      this.jsData.pool = pickWall(all, WALL_SIZE);
      this.jsData.briefMap = briefMap;
      this.buildRows(this.jsData.pool);
      this.setData({ loading: false, total });
    } catch (e) {
      console.warn('[gallery] 加载失败', e);
    } finally {
      // 兜底复位：异常/提前返回都不让骨架卡住；过期回包不得关掉新一轮的 loading
      if (seq === this._loadSeq && this.data.loading) {
        this.setData({ loading: false });
      }
    }
  },

  // 铺成 N 行：每行取几张再复制一份，靠 translateX(-50%) 无缝循环。
  // 大图地址留在 jsData，wxml 只拿 pool 下标，省掉几十条长 URL 的 setData 体积。
  // 行数 × 每行张数不超过池子大小：以前固定 8 × 8 = 64 槽，池子只有 60 张时最后几槽会绕回开头，
  // 同一屏里同一张照片出现两次。宁可每行少排几张，也不重样。
  buildRows: function (pool) {
    if (!pool || !pool.length) {
      this.setData({ rows: [] });
      return;
    }
    const rowCount = Math.min(ROWS, Math.max(1, Math.floor(pool.length / 4)));
    const perRow = Math.max(1, Math.min(PER_ROW, Math.floor(pool.length / rowCount)));
    const rows = [];
    for (let r = 0; r < rowCount; r++) {
      const L = LEVELS[r % LEVELS.length];
      const base = [];
      for (let i = 0; i < perRow; i++) {
        const idx = (r * perRow + i) % pool.length;
        base.push({ thumb: pool[idx].thumb, i: idx });
      }
      // 副本：x + x，动画走 -50% 正好回到起点，看不出接缝
      const items = base
        .map((x, i) => ({ thumb: x.thumb, i: x.i, key: 'a' + r + '-' + i }))
        .concat(base.map((x, i) => ({ thumb: x.thumb, i: x.i, key: 'b' + r + '-' + i })));
      rows.push({
        id: r,
        level: L.level,
        grow: L.grow,
        duration: DURS[r % DURS.length],
        // 负延迟让每一行开局就处在不同位置，看起来不是同时起步
        delay: Math.round(((r * 7.3) % DURS[r % DURS.length]) * 10) / 10,
        items,
      });
    }
    this.setData({ rows });
  },

  // 换一批：从抽到的那批里重新挑一屏，每次看到的墙都不一样
  reshuffle: function () {
    const all = this.jsData.all || [];
    if (all.length < 2) {
      wx.showToast({ title: '照片还不够，等等再来', icon: 'none' });
      return;
    }
    this.jsData.pool = pickWall(all, WALL_SIZE);
    this.buildRows(this.jsData.pool);
  },

  // 点开大图：先把弹层推开（用墙上的缩略图顶着），大图签好再换。
  // 大图地址不再在首屏批量签，所以这里要等一次云函数；但等 200ms 换来页面快几秒，
  // 这个交换是划算的 —— 而且缩略图在，不会出现空白弹层。
  preview: async function (e) {
    const item = (this.jsData.pool || [])[Number(e.currentTarget.dataset.i)];
    if (!item || !item.full) return;
    const brief = (this.jsData.briefMap || {})[item.cat_id] || buildBrief(null, item.cat_id);
    this.setData({
      viewer: {
        show: true,
        url: item.fullSigned || item.thumb,
        brief,
        credit: item.credit ? config.text.genealogy.photo_by_tip + item.credit : '',
        id: item.id,
        likes: item.likes || 0,
        liked: !!item.liked,
      },
    });
    this.checkLiked(item);

    if (item.fullSigned) return;
    try {
      const url = await signCosUrl(item.full);
      if (!url) return;
      item.fullSigned = url;
      // 签名期间可能已经关掉或换了另一张，别把别人的图换上去
      if (this.data.viewer.id === item.id) this.setData({ 'viewer.url': url });
    } catch (err) {
      // 签不出来就继续用缩略图，至少还能看
      console.warn('[gallery] 大图签名失败', err);
    }
  },

  // 是否已赞只在打开大图时查这一张。喵影墙是公开页，首屏一次批量查 64 个 id 会把
  // 没登录过的访客直接拉进登录流程，代价比多一次单条查询大
  checkLiked: async function (item) {
    if (!item.id || item.liked) return;
    try {
      const liked = (await likeCheck([item.id]))[0];
      // 查询期间可能已经关掉或换了另一张
      if (liked && this.data.viewer.id === item.id) this.setData({ 'viewer.liked': true });
    } catch (e) {
      // 查不到就按未赞显示，点的时候后端还会再判一次
    }
  },

  likePhoto: async function () {
    const v = this.data.viewer;
    if (!v.id || v.liked || this.jsData.liking) return;
    this.jsData.liking = true;
    try {
      const ok = await likeAdd(v.id, 'photo');
      if (!ok) {
        this.setData({ 'viewer.liked': true });
        wx.showToast({ title: '已经赞过啦', icon: 'none' });
        return;
      }
      const likes = (v.likes || 0) + 1;
      this.setData({ 'viewer.liked': true, 'viewer.likes': likes });
      // 墙里那张也记下，下次点开不必重查
      const item = (this.jsData.pool || []).find(x => x.id === v.id);
      if (item) {
        item.liked = true;
        item.likes = likes;
      }
    } catch (err) {
      console.error('[gallery] 点赞失败', err);
      wx.showToast({ title: '点赞失败，稍后再试', icon: 'none' });
    } finally {
      this.jsData.liking = false;
    }
  },

  closeViewer: function () {
    this.setData({ viewer: { show: false, url: '', brief: null, credit: '', id: '', likes: 0, liked: false } });
  },

  toCatDetail: function () {
    const cat_id = this.data.viewer.brief && this.data.viewer.brief.cat_id;
    if (!cat_id) return;
    this.closeViewer();
    wx.navigateTo({ url: '/pages/genealogy/detailCat/detailCat?cat_id=' + cat_id });
  },
});
