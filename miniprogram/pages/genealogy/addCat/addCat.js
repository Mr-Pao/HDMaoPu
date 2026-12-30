// 添加新猫：用户自己填一只还没进猫谱的猫，提交后进入管理员审核。
// 数据落 newCatApply（普通用户可写、字段白名单在云函数里），审核通过由 newCatOp
// 一次性建成 cat 文档并转正照片，前端这里只负责收集和上传。
import { getPageUserInfo, checkCanUpload } from "../../../utils/user";
import { uploadFile, signCosUrl } from "../../../utils/common";
import { compressImage, generateUUID } from "../../../utils/utils";
import { isDemoMode } from "../../../utils/demo";
// 订阅消息：新猫审核结果复用「审核结果通知」模板（与照片审核同一套配置）
import { requestNotice } from "../../../utils/msg";
import api from "../../../utils/cloudApi";
// 状态标签的文案直接写在 addCat.wxml（只有 3 个正向标签）；
// 领养三档的完整文案仍在 config.cat_status_adopt，供管理页/详情页/筛选使用
// 医疗记录的类型选项（疫苗/绝育/就诊/驱虫/伤病/其他），与猫猫管理同一套
import { MEDICAL_TYPES } from "../../../utils/medical";
// 评分维度（猫德/颜值/社交/干饭/活力 → r1..r5）：用公共定义，别在这里再抄一份
import { genDefaultRating } from "../../../utils/rating";
// 基本信息与特征性格表单由共用组件 catProfileForm 提供（与「修改猫咪信息」同一套）

const app = getApp();

// 关系最多几条：新猫一次报太多关系，审核时也没法逐条核对
const MAX_RELATIONS = 3;
// 医疗记录最多几条，同上
const MAX_MEDICAL = 3;
// 猫友评分维度，顺序即 r1..r5（ratingScores 与它一一对应）
const RATING_DIMS = genDefaultRating();

// 医疗记录默认今天（picker 的 value 要 "YYYY-MM-DD"）
function todayYmd() {
  const d = new Date();
  const pad = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const MAX_PHOTOS = 6;
// 照片单张压到 512KB 以下再传，和加照片页同一口径
const COMPRESS_OVER = 512 * 1024;
// getURL 云函数的上传白名单只收这几种扩展名，其余一律 403
const UPLOADABLE_EXT = ["jpg", "jpeg", "png", "webp", "gif"];
// 识猫是长耗时调用（MeowID 冷启动很慢），和识猫页同口径放宽超时
const RECOGNIZE_TIMEOUT = 60000;
// 传给云函数的 base64 上限 4MB，这里留点余量；超了就不认，别让提交被拖住
const MAX_RECOGNIZE_BASE64 = 3.5 * 1024 * 1024;
// 建议最多列两只，列表一长用户反而不点了
const MAX_SUGGEST = 2;
// 提交时识别还没回来，最多等这么久。MeowID 冷启动可能很慢，
// 不能为了「给个建议」把提交无限期卡住——等不到就照常走。
const WAIT_RECOGNIZE = 10000;

function extOf(path) {
  const dot = String(path || "").lastIndexOf(".");
  return dot > 0 ? String(path).substring(dot + 1).toLowerCase() : "";
}

function errText(err) {
  if (!err) return "网络不太好，稍后再试试";
  if (typeof err === "string") return err;
  const msg = err.message || err.errMsg || err.msg;
  if (msg) return msg;
  if (err.data) return String(err.data).slice(0, 120);
  return "网络不太好，稍后再试试";
}

Page({
  data: {
    // 后台「上传照片」被关掉时，这条入口也不该能用
    canUpload: true,
    isAuth: false,
    user: {},
    photos: [],
    maxPhotos: MAX_PHOTOS,
    // 拍摄日期：默认今天，picker 选完随申请一起提交（写入 photo.shooting_date）
    shootDate: todayYmd(),
    today: todayYmd(),

    // 01 基本信息 + 02 特征与性格：由共用组件 cat-profile-form 编辑，change 事件回写
    profile: {
      name: "", nickname: "", campus: "", area: "", birthday: "", colour: "",
      gender: "未知", characteristics: "", tutorial: "", personality: [], features: [],
      haunts: [], adopt: 0, missing: false, to_star: false,
    },

    // 猫际关系（最多 MAX_RELATIONS 条）。只存 cat_id / type / alias，
    // 详情页 loadRelations 会用 cat_id 重新查猫和头像补快照，这里不用存冗余字段。
    relationList: [],
    relationPickShow: false,

    // 猫友评分：五个维度，0 表示没评。顺序与 utils/rating.js 的 ratingMap 一致。
    ratingDims: RATING_DIMS,
    ratingScores: [0, 0, 0, 0, 0],

    // 医疗记录（最多 MAX_MEDICAL 条，**不含照片**）：
    // 医疗照片的上传路径是 /medical/{cat_id}/xxx，而新猫建档前还没有 cat_id，
    // 所以申请阶段只能记「类型 + 日期 + 备注」，照片等入谱后在猫猫管理里补。
    medicalList: [],
    medicalTypes: MEDICAL_TYPES.map(t => t.name),

    submitting: false,
    showEdit: false,

    // 识猫建议：上传第一张照片后自动比对一次猫谱，避免重复建档
    recognizing: false,
    // '' 不展示 / 'hit' 有疑似同一只 / 'none' 确认没对上号
    suggestState: "",
    suggestList: [],
  },

  jsData: {
    // 每次识猫递增：中途换图/删图后，旧请求回来的结果直接丢掉
    recognizeGen: 0,
    // 正在进行的那次识别。提交时要等它一下，否则用户填完就点，建议永远看不到
    recognizePromise: null,
    // 用户在「猫谱里已经有类似的猫」弹窗里选过一次「仍然新建」，之后不再重复拦
    confirmedNew: false,
    // 用户在识别没完时点了「跳过比对」，submit 就别再等了
    skipRecognize: false,
    // 提交防重入：等识别、等订阅弹窗、等确认弹窗期间 submitting 还是 false，
    // 光靠 submitting 挡不住连点，会重复上传
    submitLock: false,
    // 医疗记录行的自增 key（wx:for 的 key 不能拿 index 凑）
    medicalSeq: 1,
  },

  async onLoad(options) {
    // 从识猫页「上报新喵」带过来的照片：直接占住第一个照片位，别让用户再选一次。
    // 这里不触发识猫——刚才在识猫页已经比对过了（也可能就是没认出来才过来的）。
    const fromPhoto = (options && options.photo) ? decodeURIComponent(options.photo) : "";
    if (fromPhoto) {
      let path = fromPhoto;
      try {
        // 识猫页传过来的是原图，可能好几 MB：按上传口径先压一遍，
        // 和 chooseImg 里同一套判断（太大 / 扩展名不在白名单都压）。
        // statSync 在不同基础库下有的直接返回 Stats，有的包一层 stats，两种都认。
        const stat = wx.getFileSystemManager().statSync(fromPhoto);
        const size = (stat && stat.size) || (stat && stat.stats && stat.stats.size) || 0;
        const tooBig = size > COMPRESS_OVER;
        const badExt = !UPLOADABLE_EXT.includes(extOf(fromPhoto));
        if (tooBig || badExt) path = await compressImage(fromPhoto, 30);
      } catch (err) {
        // 压不动就用原图，上传时还能再试
        console.warn("[addCat] 压缩带过来的照片失败，用原图", err);
      }
      this.setData({ photos: [{ path }] });
    }

    if (isDemoMode()) {
      this.setData({ canUpload: true });
      return;
    }
    this.setData({ canUpload: await checkCanUpload() });
  },

  async onShow() {
    if (isDemoMode()) {
      this.setData({
        isAuth: true,
        user: {
          _id: "demo-user",
          userInfo: { avatarUrl: "/pages/public/images/system/user.png", nickName: "Demo猫友" },
        },
      });
      return;
    }
    await getPageUserInfo(this);
  },

  // 用户中途返回时作废还在路上的识猫请求，免得回来看到过期的建议
  onUnload() {
    this.jsData.recognizeGen += 1;
  },

  // ── 照片 ──
  async chooseImg() {
    const rest = MAX_PHOTOS - this.data.photos.length;
    if (rest <= 0) {
      wx.showToast({ title: `最多 ${MAX_PHOTOS} 张`, icon: "none" });
      return;
    }
    let res;
    try {
      res = await wx.chooseMedia({
        count: rest,
        mediaType: ["image"],
        sizeType: ["compressed"],
        sourceType: ["album", "camera"],
      });
    } catch (err) {
      // 用户取消不算错误
      return;
    }
    const photos = this.data.photos.slice();
    const emptyBefore = photos.length === 0;
    for (const file of res.tempFiles || []) {
      let path = file.tempFilePath;
      try {
        // 太大、或者格式不在上传白名单里（HEIC 常见）都得压一遍，
        // compressImage 出来的就是普通图片，扩展名也就合法了
        if (file.size > COMPRESS_OVER || !UPLOADABLE_EXT.includes(extOf(file.tempFilePath))) {
          path = await compressImage(file.tempFilePath, 30);
        }
      } catch (err) {
        console.warn("[addCat] 压缩失败，用原图", err);
      }
      photos.push({ path });
    }
    this.setData({ photos });
    // 第一张照片进来时比对一次猫谱：这是用户最需要「这猫是不是已经建档了」的时刻
    if (emptyBefore && photos.length) this.recognizeFirstPhoto();
  },

  previewImg(e) {
    const index = Number(e.currentTarget.dataset.index) || 0;
    wx.previewImage({
      urls: this.data.photos.map(p => p.path),
      current: this.data.photos[index] && this.data.photos[index].path,
    });
  },

  removeImg(e) {
    if (this.data.submitting) return;
    const index = Number(e.currentTarget.dataset.index);
    const photos = this.data.photos.filter((p, i) => i !== index);
    this.setData({ photos });
    // 删掉的正是拿来比对的那张：之前的结果不再对应当前照片，作废重来
    if (index === 0) {
      this.jsData.recognizeGen += 1;
      this.setData({ recognizing: false, suggestState: "", suggestList: [] });
      if (photos.length) this.recognizeFirstPhoto();
    }
  },

  // 调整照片顺序：第 1 张会作为封面（入谱后 best=true），所以首张变化要重新比对猫谱
  moveImg(e) {
    if (this.data.submitting) return;
    const index = Number(e.currentTarget.dataset.index);
    const dir = Number(e.currentTarget.dataset.dir);
    const target = index + dir;
    const photos = this.data.photos.slice();
    if (target < 0 || target >= photos.length) return;
    const tmp = photos[index];
    photos[index] = photos[target];
    photos[target] = tmp;
    const firstChanged = index === 0 || target === 0;
    this.setData({ photos });
    if (firstChanged) {
      this.jsData.recognizeGen += 1;
      this.setData({ recognizing: false, suggestState: "", suggestList: [] });
      if (photos.length) this.recognizeFirstPhoto();
    }
  },

  pickShootDate(e) {
    this.setData({ shootDate: e.detail.value });
  },

  // ── 识猫建议 ──
  // 用户传了照片，先问一下「这是不是已经建档的猫」：命中就引导他去那只猫的页面，
  // 别重复建一只。失败 / 未配置一律静默——这是锦上添花，不能挡着提交。
  //
  // 外面这层只负责把 promise 记下来：用户填完表单点提交时（可能识别还没回来），
  // submit 会 await 它，最多等 WAIT_RECOGNIZE 毫秒。
  recognizeFirstPhoto() {
    const task = this.runRecognizeFirstPhoto();
    this.jsData.recognizePromise = task;
    return task;
  },

  async runRecognizeFirstPhoto() {
    const first = this.data.photos[0];
    if (!first || isDemoMode()) return;
    // 换图重新识别时，之前那次「跳过」的判断不再成立
    this.jsData.skipRecognize = false;
    const gen = ++this.jsData.recognizeGen;
    this.setData({ recognizing: true, suggestState: "", suggestList: [] });

    let base64 = "";
    try {
      base64 = wx.getFileSystemManager().readFileSync(first.path, "base64");
    } catch (err) {
      console.warn("[addCat] 读图失败，跳过识猫", err);
    }
    // 图太大就跳过：宁可没有建议，也不能让一次识别拖住整个页面
    if (!base64 || base64.length > MAX_RECOGNIZE_BASE64) {
      this.setData({ recognizing: false });
      return;
    }

    const transport = app.cloud.transport;
    const oldTimeout = transport.timeoutOption;
    transport.setTimeout(RECOGNIZE_TIMEOUT);
    let resp = null;
    try {
      resp = (await app.cloud.function.invoke("unionOp", {
        unionAction: "recognizeCat",
        imageBase64: base64,
      })).result;
    } catch (err) {
      console.warn("[addCat] 识猫请求失败", err);
    } finally {
      transport.setTimeout(oldTimeout);
    }
    // 期间换图 / 删图了，这次结果作废
    if (gen !== this.jsData.recognizeGen) return;

    // 只有真的拿到 200 结果才下结论。未配置、网络失败、4xx 都当「没查过」，
    // 否则会对用户说「猫谱里没有它」，而我们其实一次都没查成。
    const ok = resp && resp.ok !== false && resp.statusCode === 200 && resp.body;
    if (!ok) {
      this.setData({ recognizing: false });
      return;
    }

    const matches = this.pickMatches(resp.body);
    const list = matches.length ? await this.buildSuggests(matches) : [];
    // 走到这儿时用户可能已经提交走人了，别再往已离开的页面写建议
    if (gen !== this.jsData.recognizeGen || this.data.submitting) return;

    this.setData({
      recognizing: false,
      suggestState: list.length ? "hit" : "none",
      suggestList: list,
    });
  },

  // MeowID 的响应：单猫时直接是扁平对象，多猫时包在 candidates 里（识猫页同一套兼容）
  pickMatches(body) {
    const candidates = Array.isArray(body && body.candidates) ? body.candidates : (body ? [body] : []);
    let matches = [];
    for (const candidate of candidates) {
      if (candidate && Array.isArray(candidate.matches)) matches = matches.concat(candidate.matches);
    }
    matches = matches.filter(m => m && (m.cat_id || m.cat_name));
    matches.sort((a, b) => (b.score || 0) - (a.score || 0));
    // 同一只猫只留最高分那条
    const seen = {};
    return matches.filter(m => {
      const key = m.cat_id || m.cat_name;
      if (seen[key]) return false;
      seen[key] = true;
      return true;
    });
  },

  async buildSuggests(matches) {
    const list = await Promise.all(matches.slice(0, MAX_SUGGEST).map(async (match) => {
      const cat = await this.findCat(match);
      if (!cat) return null;
      return {
        _id: cat._id,
        name: cat.name || "这只猫",
        campus: cat.campus || "",
        photo: await this.findCatPhoto(cat._id),
        probText: Math.round((match.score || 0) * 100) + "%",
      };
    }));
    return list.filter(item => !!item);
  },

  // MeowID 的 cat_id 和本地 cat 主键不是一回事：先按 meowid_id 对，
  // 再兼容「直接把 _id 注册上去」，最后按名字兜底（和识猫页一致）
  async findCat(match) {
    try {
      if (match.cat_id) {
        const { result } = await app.cloud.db.collection("cat").findOne({ meowid_id: match.cat_id });
        if (result) return result;
        const { result: byId } = await app.cloud.db.collection("cat").findOne({ _id: match.cat_id });
        if (byId) return byId;
      }
      if (match.cat_name) {
        const { result } = await app.cloud.db.collection("cat").findOne({ name: match.cat_name });
        if (result) return result;
      }
    } catch (err) {
      console.warn("[addCat] 查猫失败", err);
    }
    return null;
  },

  // 建议里配一张精选照更好认；拿不到就退化成纯文字，不影响建议本身
  async findCatPhoto(catId) {
    try {
      const { result } = await app.cloud.db.collection("photo").findOne({
        cat_id: catId,
        verified: true,
        best: true,
      });
      if (result && result.photo_id) return await signCosUrl(result.photo_id);
    } catch (err) {
      // 签名失败就不用图
    }
    return "";
  },

  tapSuggest(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.navigateTo({ url: "/pages/genealogy/detailCat/detailCat?cat_id=" + id });
  },

  // 用户不想等了：作废这次识别，直接走提交。
  // 这里是 tap 回调，同步调 submit 能保住订阅授权需要的手势上下文。
  skipRecognize() {
    this.jsData.skipRecognize = true;
    this.jsData.recognizeGen += 1;
    this.setData({ recognizing: false, suggestState: "", suggestList: [] });
    this.submit();
  },

  // 提交前等识别一下：用户往往选完图就开始填表，填完直接点提交，
  // 识别要是没回来，建议就白做了。最多等 WAIT_RECOGNIZE，等不到照常提交。
  async waitRecognize() {
    const task = this.jsData.recognizePromise;
    // 用户已经明确跳过，或者压根没发起过识别，都不用等
    if (!task || this.jsData.skipRecognize) return;
    // 已经出结果的就不再闪一下 loading
    const stillRunning = this.data.recognizing;
    if (stillRunning) {
      wx.showLoading({ title: "正在比对猫谱…", mask: true });
    }
    try {
      await Promise.race([
        task,
        new Promise((resolve) => setTimeout(resolve, WAIT_RECOGNIZE)),
      ]);
    } catch (err) {
      // runRecognizeFirstPhoto 自己吞了错误，这里只是兜底
    } finally {
      if (stillRunning) wx.hideLoading();
    }
  },

  // 共用表单（01 基本信息 + 02 特征与性格）变更：保存最新 profile 供提交
  onProfileChange(e) {
    const p = e.detail && e.detail.profile;
    if (p) this.setData({ profile: p });
  },

  // ── 猫际关系 ──
  openRelationPicker() {
    if (this.data.relationList.length >= MAX_RELATIONS) {
      wx.showToast({ title: `最多填 ${MAX_RELATIONS} 条关系`, icon: "none" });
      return;
    }
    this.setData({ relationPickShow: true });
  },

  closeRelationPicker() {
    this.setData({ relationPickShow: false });
  },

  // searchCat 组件选中一只猫：先暂存，等用户填完关系名和称呼再入列表
  onRelationCatSelected(e) {
    const cat = e.detail || {};
    if (!cat._id) return;
    const exists = this.data.relationList.some(r => r.cat_id === cat._id);
    if (exists) {
      wx.showToast({ title: "这条关系已经加过了", icon: "none" });
      return;
    }
    this.setData({ relationPickShow: false });
    // 关系名用 input 让用户自己写（「妈妈」「室友」这种站内不一定配过），
    // 称呼（alias）是详情页上显示的那个短名，选填
    wx.showModal({
      title: `和「${cat.name}」是什么关系`,
      editable: true,
      placeholderText: "比如：妈妈、好朋友、室友",
      success: (res) => {
        if (!res.confirm) return;
        const type = (res.content || "").trim();
        if (!type) {
          wx.showToast({ title: "关系名不能空着", icon: "none" });
          return;
        }
        this.setData({
          relationList: this.data.relationList.concat([{
            cat_id: cat._id,
            name: cat.name || "",
            type: type.slice(0, 20),
          }]),
        });
      },
    });
  },

  removeRelation(e) {
    const index = Number(e.currentTarget.dataset.index);
    const list = this.data.relationList.slice();
    list.splice(index, 1);
    this.setData({ relationList: list });
  },

  // ── 猫友评分 ──
  // 点第 j 颗星就是 j+1 分；再点同一颗星回到未评（0）。
  // 五个维度全 0 时提交不带评分，建档时也不会往 rating 集合写记录。
  pickRating(e) {
    const i = Number(e.currentTarget.dataset.i);
    const j = Number(e.currentTarget.dataset.j);
    if (!Number.isInteger(i) || i < 0 || i >= this.data.ratingScores.length) return;
    if (!Number.isInteger(j) || j < 0 || j > 4) return;
    const next = this.data.ratingScores[i] === j + 1 ? 0 : j + 1;
    this.setData({ [`ratingScores[${i}]`]: next });
  },

  // ── 医疗记录 ──
  addMedical() {
    if (this.data.medicalList.length >= MAX_MEDICAL) {
      wx.showToast({ title: `最多填 ${MAX_MEDICAL} 条`, icon: "none" });
      return;
    }
    const list = this.data.medicalList.concat([{
      // 列表 key：给每行一个稳定 id，删中间一条时后面的行不会串内容
      key: this.jsData.medicalSeq++,
      typeIndex: 0,
      type: MEDICAL_TYPES[0].key,
      record_date: todayYmd(),
      note: "",
    }]);
    this.setData({ medicalList: list });
  },

  removeMedical(e) {
    const index = Number(e.currentTarget.dataset.index);
    const list = this.data.medicalList.slice();
    list.splice(index, 1);
    this.setData({ medicalList: list });
  },

  pickMedicalType(e) {
    const index = Number(e.currentTarget.dataset.index);
    const typeIndex = Number(e.detail.value);
    const item = MEDICAL_TYPES[typeIndex];
    if (!item) return;
    this.setData({
      [`medicalList[${index}].typeIndex`]: typeIndex,
      [`medicalList[${index}].type`]: item.key,
    });
  },

  pickMedicalDate(e) {
    const index = Number(e.currentTarget.dataset.index);
    this.setData({ [`medicalList[${index}].record_date`]: e.detail.value || "" });
  },

  inputMedicalNote(e) {
    const index = Number(e.currentTarget.dataset.index);
    this.setData({ [`medicalList[${index}].note`]: e.detail.value });
  },

  // 补充信息：其他情况说明 / 联系方式 / 两个开关
  inputApplyNote(e) {
    this.setData({ applyNote: e.detail.value });
  },

  inputContact(e) {
    this.setData({ contact: e.detail.value });
  },

  toggleHelper(e) {
    this.setData({ helper: !!e.detail.value });
  },

  toggleShowFinder(e) {
    this.setData({ showFinder: !!e.detail.value });
  },

  getUInfo() {
    this.setData({ showEdit: true });
  },

  // 改完昵称头像要让页头的提交人信息跟着变
  async onUserInfoUpdated() {
    if (!isDemoMode()) await getPageUserInfo(this);
  },

  closeEdit() {
    this.setData({ showEdit: false });
  },

  // ── 提交 ──
  async submit() {
    // submitLock 也要看：等识别 / 等弹窗的这段时间里 submitting 还是 false，
    // 只靠它挡不住连点，会重复上传照片
    if (this.data.submitting || this.jsData.submitLock) return;

    const p = this.data.profile || {};
    const name = String(p.name || "").trim();
    const campus = p.campus || "";
    if (!this.data.photos.length) {
      wx.showToast({ title: "至少传一张照片", icon: "none" });
      return;
    }
    if (!name) {
      wx.showToast({ title: "给它起个名字吧", icon: "none" });
      return;
    }
    if (!campus) {
      wx.showToast({ title: "先选一下校区", icon: "none" });
      return;
    }
    // 名字再确认一次：上面那条即时提示可能是几百毫秒前的旧结果，
    // 也可能用户打完字就直接点了提交、防抖还没触发
    wx.showLoading({ title: "检查名字...", mask: true });
    const profileForm = this.selectComponent("#profileForm");
    const dupMsg = profileForm ? await profileForm.checkNameNow() : "";
    if (dupMsg) {
      wx.hideLoading();
      wx.showModal({ title: "重名了", content: dupMsg, showCancel: false });
      return;
    }
    wx.hideLoading();
    // 评分要么五个维度都打，要么一个都不打：rating 集合是按维度求平均的，
    // 半份评分里的 0 分会把综合分直接拉低，服务端也会整份作废（见 _applyClean.cleanRating）
    const ratedCount = (this.data.ratingScores || []).filter(s => Number(s) > 0).length;
    if (ratedCount && ratedCount < RATING_DIMS.length) {
      wx.showToast({ title: "评分要么都打，要么都不打", icon: "none" });
      return;
    }

    // 从这里开始会连续 await（订阅弹窗、识猫、确认弹窗），先上锁
    this.jsData.submitLock = true;

    // 订阅授权只能在点击里弹，审核是之后才发生的，那时候再想弹就没机会了。
    // 放在最前面：下面还有识猫的确认弹窗，隔着弹窗再请求容易被判「非手势调用」。
    // 复用照片审核的 verify 模板（后台已经配过就不再需要动配置）。
    try {
      await requestNotice("verify");
    } catch (err) {
      console.warn("[addCat] 订阅请求失败，继续提交", err);
    }

    // 识别可能还没跑完。等它一下再判断要不要提醒「可能已经有档案」，
    // 否则用户填完就点提交，建议等于白做（最多等 WAIT_RECOGNIZE，等不到就照常提交）
    await this.waitRecognize();

    // 识猫命中了还坚持提交，先确认一次：重复建档是审核环节最常驳回的一类
    if (!this.jsData.confirmedNew && this.data.suggestState === "hit" && this.data.suggestList.length) {
      const names = this.data.suggestList.map(c => "「" + c.name + "」").join("、");
      const goon = await new Promise((resolve) => {
        wx.showModal({
          title: "猫谱里已经有类似的猫",
          content: "识猫说可能是" + names + "。如果是同一只，点上面的卡片去它页面加照片就好，不用建新档。",
          confirmText: "仍然新建",
          cancelText: "我去看看",
          success: (res) => resolve(!!res.confirm),
          fail: () => resolve(false),
        });
      });
      if (!goon) {
        this.jsData.submitLock = false;
        return;
      }
      this.jsData.confirmedNew = true;
    }

    this.setData({ submitting: true });
    try {
      const photos = [];
      for (let i = 0; i < this.data.photos.length; ++i) {
        wx.showLoading({ title: `上传照片(${i + 1}/${this.data.photos.length})`, mask: true });
        photos.push(await this.uploadOne(this.data.photos[i].path));
      }

      wx.showLoading({ title: "提交中...", mask: true });
      const data = {
        name,
        campus,
        area: p.area || "",
        colour: p.colour || "",
        gender: p.gender || "未知",
        characteristics: String(p.characteristics || "").trim(),
        haunts: Array.isArray(p.haunts) ? p.haunts : [],
        // 详情页「撸猫指南」那一栏（组件里叫「性格特点」），和 characteristics 是两个独立字段
        tutorial: String(p.tutorial || "").trim(),
        // 状态与去向：与「修改猫咪信息」同一组（未领养 0 / 已领养 1 / 寻找领养中 2）
        // 绝育不在这里勾，由医疗记录里的绝育记录自动同步
        adopt: Number(p.adopt) || 0,
        missing: !!p.missing,
        to_star: !!p.to_star,
        // 性格与特征（选填）：组件产出的标签（含自定义），顺序与界面一致
        personality: Array.isArray(p.personality) ? p.personality : [],
        features: Array.isArray(p.features) ? p.features : [],
        // 补充信息：说明/联系方式只存申请里给管理员看，不落公开的 cat；show_finder 决定是否公开发现者昵称
        note: (this.data.applyNote || "").trim(),
        contact: (this.data.contact || "").trim(),
        helper: !!this.data.helper,
        show_finder: !!this.data.showFinder,
        nickname: String(p.nickname || "").trim(),
        birthday: String(p.birthday || "").trim(),
        // 关系只传 cat_id / type，详情页会用 cat_id 重新查猫和头像
        relations: (this.data.relationList || []).map(r => ({
          cat_id: r.cat_id,
          type: (r.type || "").trim(),
          alias: (r.alias || "").trim(),
        })),
        // 五个维度全是 0 就不带评分：建档时也不会创建 rating 记录
        rating: (() => {
          const scores = this.data.ratingScores || [];
          if (!scores.some(s => Number(s) > 0)) return null;
          const out = {};
          RATING_DIMS.forEach((d, i) => { out[d.key] = Number(scores[i]) || 0; });
          return out;
        })(),
        // 医疗记录只带类型/日期/备注，照片要等建档拿到 cat_id 之后再补
        medical: (this.data.medicalList || [])
          .filter(m => m && m.type && m.record_date)
          .map(m => ({ type: m.type, record_date: m.record_date, note: (m.note || "").trim() })),
        photos,
        shoot_date: this.data.shootDate || "",
        user_id: (this.data.user && this.data.user._id) || "",
      };

      if (isDemoMode()) {
        wx.hideLoading();
        wx.showModal({ title: "已提交（演示）", content: "演示模式下不会真的写入数据库。", showCancel: false });
        return;
      }

      const res = await api.curdOp({ operation: "add", collection: "newCatApply", data });
      if (!res || res.ok === false) throw new Error((res && (res.errMsg || res.msg)) || "提交失败");

      // 提醒管理员有新申请待审。收件人由服务端查（普通用户发不了别人的订阅消息），
      // 这里不等结果：别为了通知把「已提交」的提示卡住
      api.notifyManagers("newcat").catch(err => console.warn("[addCat] 提醒管理员失败", err));

      wx.hideLoading();
      wx.showModal({
        title: "已提交",
        content: "管理员审核通过后，它就会出现在猫谱里啦。",
        showCancel: false,
        success: () => wx.navigateBack(),
      });
    } catch (err) {
      wx.hideLoading();
      console.error("[addCat] 提交失败", err);
      wx.showModal({
        title: "没能提交",
        content: errText(err),
        showCancel: false,
      });
    } finally {
      this.jsData.submitLock = false;
      this.setData({ submitting: false });
    }
  },

  // 上传一张到 COS，返回写进 photo 记录用的两个地址。
  // 走 /newcat/ 而不是 /{校区}/：校区目录要求首段严格等于 setting.filter.campuses 里的名字，
  // 一旦客户端读到的是缓存的旧校区名就会被判 forbidden: upload path。专用目录只看前缀，
  // 普通用户可写（level 0），不会因为校区改名或缓存不同步而传不上去。
  async uploadOne(filePath) {
    const ext = UPLOADABLE_EXT.includes(extOf(filePath)) ? extOf(filePath) : "jpg";
    const upRes = await uploadFile({
      filePath,
      cloudPath: `/newcat/${generateUUID()}.${ext}`,
    });
    if (!upRes || !upRes.fileUrl) throw new Error("照片上传失败，请重试");
    return { photo_id: upRes.fileUrl, photo_file_id: upRes.fileId || "" };
  },
});
