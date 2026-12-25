import { formatDate } from "./utils";
import { getGlobalSettings } from "./page";
import api from "./cloudApi";

// 说明：以前这里还有 sendNotifyVertifyNotice / sendNotifyChkFeeedback /
// sendNotifyVertifyCommentNotice 三个「提醒管理员」的函数，它们客户端直调 sendMsgV2
// 发给别的 openid，而云函数要求 manager>=2 —— 普通用户提交后必然被拒，等于一直没生效。
// 现在统一走 api.notifyManagers(kind)，收件人由服务端查（见 functionsCloud/unionOp/notifyManagers.js）。

const app = getApp();
async function _getMsgConfig() {
  let subscribe = await getGlobalSettings("subscribe");
  let res = {};
  if (!subscribe) return res;
  for (const key in subscribe) {
    const value = subscribe[key];
    let [name, field] = key.split("#");
    if (res[name] === undefined) {
      res[name] = {};
    }
    res[name][field] = value;
  }
  return res;
}

let msgConfig = null;
let msgConfigLoading = null;

// 懒加载 + 失败重试：失败时 msgConfig 保持 null，下次调用会重新拉取
function loadMsgConfig() {
  if (msgConfig) {
    return msgConfig;
  }
  if (msgConfigLoading) {
    return msgConfigLoading;
  }
  msgConfigLoading = _getMsgConfig()
    .then(x => {
      msgConfig = x || null;
      return msgConfig;
    })
    .catch(err => {
      console.warn('[msg] 订阅消息配置加载失败，下次调用时重试', err);
      msgConfig = null;
      return null;
    })
    .then(res => {
      msgConfigLoading = null;
      return res;
    });
  return msgConfigLoading;
}
loadMsgConfig();

// 订阅请求进行中标记：微信不允许上一次弹窗未关闭时再次调用 requestSubscribeMessage，
// 快速连点会触发第二次调用报错，用锁拦下重复调用
let noticePending = false;

function getMsgTplId(template) {
  const cfg = msgConfig && msgConfig[template];
  if (!cfg || !cfg.ID || cfg.ID === 'your_template_id') {
    return '';
  }
  return cfg.ID;
}

// 订阅请求
async function requestNotice(template) {
  if (!msgConfig) {
    await loadMsgConfig();
  }
  const cfg = msgConfig && msgConfig[template];
  console.log(template, cfg);

  // 模板 ID 未配置（占位符或空）时静默跳过，避免弹出「订阅消息出错」
  if (!cfg || !cfg.ID || cfg.ID === 'your_template_id') {
    console.warn(`[requestNotice] 订阅消息模板「${template}」未配置，跳过订阅请求`);
    return false;
  }

  // 上一次订阅弹窗未结束时跳过本次，避免快速连点连续调用报错
  if (noticePending) {
    console.warn('[requestNotice] 订阅请求进行中，跳过重复调用');
    return false;
  }
  noticePending = true;

  try {
    let res = await wx.requestSubscribeMessage({
      tmplIds: [cfg.ID],
    });
    console.log("requestSubMsgRes:", res);

    // 用户点了「取消/不允许」，属于正常操作，静默返回
    const errMsg = (res && res.errMsg) || '';
    if (errMsg && errMsg.indexOf('cancel') !== -1) {
      return false;
    }

    if (!res || res.errMsg != 'requestSubscribeMessage:ok') {
      console.log('调用消息订阅请求接口失败', errMsg, res && res.errCode);
      await wx.showToast({
        title: '消息订阅好像出了点问题',
        icon: 'none',
        duration: 500,
      })
      return false;
    }

    if (res[cfg.ID] == 'accept') {
      await wx.showToast({
        title: '有结果会通知你',
        icon: 'success',
        duration: 800,
      })
      return true;
    } else {
      // 拒收不是错误，只是收不到微信通知，小程序里照样能看到结果。
      // 这句提示是全站通用的（照片/便利贴审核、反馈回复、新猫审核、管理员提醒都走这里），
      // 所以别写具体业务，也别用「QAQ」这种语气，容易让人觉得是操作失败了。
      await wx.showToast({
        title: '没授权也能看结果',
        icon: 'none',
        duration: 800,
      })
      return false;
    }

  } catch (error) { // 订阅消息错误处理
    console.log("request SubMsg error:", error)
    await wx.showModal({
      title: '提示',
      content: '订阅消息出错（错误代码：' + error.errCode + '）\n请尝试通过 “关于页”-“信息反馈”内的邮箱 或 “深中校猫墙”小红书号私信联系我们，感谢反馈！',
      showCancel: false,
    });
    return false;
  } finally {
    noticePending = false;
  }
}

// 发送审核消息
function sendVerifyNotice(notice_list) {
  const cfg = msgConfig && msgConfig.verify;
  if (!cfg) {
    console.warn('[sendVerifyNotice] 订阅消息模板未配置，跳过');
    return false;
  }
  const openids = Object.keys(notice_list);
  if (!openids.length) {
    return false;
  }
  // 获取需要发送的list
  for (const openid of openids) {
    const content = '本次共收录' + notice_list[openid].accepted + '张照片' + (notice_list[openid].deleted ? ('，有' + notice_list[openid].deleted + '张未被收录。') : '。');
    const note = notice_list[openid].deleted ? '未被收录可能因为重复、模糊或与猫猫无关。' : '感谢你的支持！';

    const data = {
      [cfg.title]: {
        value: '你上传的猫片审核完成！'
      },
      [cfg.content]: {
        value: content
      },
      [cfg.note]: {
        value: note
      },
    }

    api.sendMsgV2({
      touser: openid,
      data: data,
      templateId: cfg.ID,
      page: 'pages/genealogy/genealogy',
    });
  }
}

// 发送回复消息
async function sendReplyNotice(openid, fb_id) {
  const cfg = msgConfig && msgConfig.feedback;
  if (!cfg) {
    console.warn('[sendReplyNotice] 订阅消息模板未配置，跳过');
    return false;
  }
  const { result: feedback } = await app.cloud.db.collection('feedback').findOne({ _id: fb_id });
  if (!feedback) {
    return false;
  }
  const content = feedback.feedbackInfo.length > 20 ? (feedback.feedbackInfo.substr(0, 18) + '..') : feedback.feedbackInfo;

  const data = {
    [cfg.title]: {
      value: '你的反馈已被回复，点击进入小程序查看'
    },
    [cfg.content]: {
      value: content
    },
    [cfg.time]: {
      value: formatDate(feedback.openDate, "yyyy年MM月dd日 hh:mm:ss")
    },
  }

  let res = await api.sendMsgV2({
    touser: openid,
    data: data,
    templateId: cfg.ID,
    page: 'pages/info/feedback/myFeedback/myFeedback',
  });

  return res;
}


// 发送审核便利贴留言消息
function sendVerifyCommentNotice(notice_list) {
  const cfg = msgConfig && msgConfig.verify;  // 和照片审核通用
  if (!cfg) {
    console.warn('[sendVerifyCommentNotice] 订阅消息模板未配置，跳过');
    return false;
  }
  const openids = Object.keys(notice_list);
  if (!openids.length) {
    return false;
  }
  // 获取需要发送的list
  for (const openid of openids) {
    const content = '本次共收录' + notice_list[openid].accepted + '张便利贴' + (notice_list[openid].deleted ? ('，有' + notice_list[openid].deleted + '张未被收录。') : '。');
    const note = notice_list[openid].deleted ? '未被收录可能因为与猫猫无关。' : '感谢你的支持！';

    const data = {
      [cfg.title]: {
        value: '你的便利贴审核完成！'
      },
      [cfg.content]: {
        value: content
      },
      [cfg.note]: {
        value: note
      },
    }

    api.sendMsgV2({
      touser: openid,
      data: data,
      templateId: cfg.ID,
      page: 'pages/genealogy/genealogy',
    });
  }
}



// thing 类字段有 20 字上限，超了微信会整条退回，所有 thing 值统一裁一刀
const THING_MAX = 20;
function clipThing(s) {
  const t = String(s === undefined || s === null ? '' : s).trim();
  return t.length > THING_MAX ? (t.slice(0, THING_MAX - 1) + '…') : t;
}

// 新猫申请结果通知：直接借用照片审核的 verify 模板（title / content / note），
// 后台不用再申请新模板、也不用改配置——填过照片审核那三项就够用。
// 由审核人（manager>=2）在小程序端调用，sendMsgV2 允许管理员发给其他人。
async function sendNewCatNotice({ openid, name, passed, reason }) {
  if (!openid) {
    return false;
  }
  if (!msgConfig) {
    await loadMsgConfig();
  }
  const cfg = msgConfig && msgConfig.verify;
  if (!cfg || !cfg.ID || cfg.ID === 'your_template_id') {
    // 模板没填就静默跳过：审核本身已经成功了，不值得因为通知失败去打扰管理员
    console.warn('[sendNewCatNotice] 审核结果模板未配置，跳过');
    return false;
  }

  const catName = String(name || '').trim() || '这只猫';
  const data = {
    [cfg.title]: {
      value: passed ? '你提交的新猫入谱啦' : '你提交的新猫没通过',
    },
    // 名字本身可能很长，拼接后整体再裁一次，保证不超过 thing 的 20 字
    [cfg.content]: {
      value: clipThing(passed ? (catName + ' 已经有档案了') : (catName + ' 暂时没能收录')),
    },
    [cfg.note]: {
      value: passed ? '点开看看它的专属档案' : clipThing(reason ? ('原因：' + reason) : '补张清楚的照片再来试试'),
    },
  };

  try {
    return await api.sendMsgV2({
      touser: openid,
      data,
      templateId: cfg.ID,
      page: 'pages/info/myNewCats/myNewCats',
    });
  } catch (err) {
    // 用户没授权 / 一次性订阅额度用完，微信会直接报错，这属于正常情况
    console.log('[sendNewCatNotice] 发送失败，跳过', err && err.message);
    return false;
  }
}


module.exports = {
  requestNotice,
  sendVerifyNotice,
  sendReplyNotice,
  getMsgTplId,
  sendVerifyCommentNotice,
  sendNewCatNotice,
}