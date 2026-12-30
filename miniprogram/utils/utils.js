import { hex_sha256 } from "../packages/sha256/sha256";

function randomInt(min, max) {
  return Math.floor(Math.random() * (max - min)) + min;
}

function generateUUID() {
  var d = new Date().getTime();
  var uuid = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
    var r = (d + Math.random() * 16) % 16 | 0;
    d = Math.floor(d / 16);
    // 变体位（第 17 个十六进制位）RFC 4122 只允许 8/9/a/b，必须用 & 0x3。
    // 这里原来是 & 0x7，会生成 c/d/e/f 开头的变体，占用约一半概率；
    // 而云函数的上传路径白名单用 UUID_RE 校验（只认 [89ab]），撞上就回
    // 「forbidden: upload path」——上传照片时坏时好的根因就是这个。
    return (c == 'x' ? r : (r & 0x3 | 0x8)).toString(16);
  });
  return uuid;
};

function isWifi(callback) {
  // 检查是不是Wifi网络正在访问
  // callback返回参数true/false
  wx.getNetworkType({
    success: res => {
      const networkType = res.networkType;
      if (networkType == 'wifi') {
        callback(true);
      } else {
        callback(false);
      }
    }
  })
}

/**
 * Shuffles array in place. ES6 version
 * @param {Array} a items An array containing the items.
 */
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// 获取分享连接：直接指向被分享的页面，分享卡片点开直达，不再绕首页跳转
// （朋友圈单页模式下只能打开被分享页，绕首页会跳转失败）
function shareTo(title, path, imageUrl) {
  const share = {
    title: title,
    path: String(path || '').replace(/[?&]+$/, '')
  };
  if (imageUrl) share.imageUrl = imageUrl;
  return share;
}

// 获取当前页面的path，包括参数（值做 URL 编码，避免中文/特殊字符把参数截断）
function getCurrentPath(pagesStack) {
  const currentPage = pagesStack[pagesStack.length - 1];
  const route = currentPage.route;
  const options = currentPage.options || {};
  var path = '/' + route + '?'
  for (const key in options) {
    path += key + '=' + encodeURIComponent(options[key]) + '&';
  }
  return path;
}

// 判断两个userInfo是否相同，初级版
function userInfoEq(a, b) {
  try {
    for (const k in a) {
      if (a[k] != b[k]) {
        console.log('找到不同了', k, a[k], b[k]);
        return false;
      }
    }
    return true;
  } catch (err) {
    console.error(err);
    return false;
  }
}


// 替换字符串中的正则特殊符号（全局替换，逐个字符转义）
function regReplace(raw) {
  if (raw === undefined || raw === null) {
    return raw;
  }
  raw = String(raw);
  const sp_char = "*.?+$^[](){}|\\/";
  for (const ch of sp_char) {
    raw = raw.split(ch).join('\\' + ch);
  }
  return raw;
}

function formatDate(date, fmt) {
  date = new Date(date);
  var o = {
    "M+": date.getMonth() + 1, //月份 
    "d+": date.getDate(), //日 
    "h+": date.getHours(), //小时 
    "m+": date.getMinutes(), //分 
    "s+": date.getSeconds(), //秒 
    "q+": Math.floor((date.getMonth() + 3) / 3), //季度 
    "S": date.getMilliseconds() //毫秒 
  };
  if (/(y+)/.test(fmt)) fmt = fmt.replace(RegExp.$1, (date.getFullYear() + "").substr(4 - RegExp.$1.length));
  for (var k in o)
    if (new RegExp("(" + k + ")").test(fmt)) fmt = fmt.replace(RegExp.$1, (RegExp.$1.length == 1) ? (o[k]) : (("00" + o[k]).substr(("" + o[k]).length)));
  return fmt;
}

// 相对时间（猫抓板、首页公告弹窗、关注动态、猫谱「新照片」共用）：刚刚 / N 分钟前 / N 小时前 / N 天前（一周内）/ M月d日（今年）/ yyyy年M月d日
function formatShortDate(date, now = new Date()) {
  const d = new Date(date);
  if (isNaN(d.getTime())) return "";
  const diff = now - d;
  const min = 60 * 1000, hour = 60 * min, day = 24 * hour;
  if (diff < min) return "刚刚";
  if (diff < hour) return `${Math.floor(diff / min)} 分钟前`;
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`;
  if (diff < 7 * day) return `${Math.floor(diff / day)} 天前`;
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}月${d.getDate()}日`;
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

/**
 * 检查版本更新
 */
function checkUpdateVersion() {
  const updateManager = wx.getUpdateManager();

  updateManager.onCheckForUpdate(function (res) {
    // 请求完新版本信息的回调
    console.log(res.hasUpdate)
  })

  updateManager.onUpdateReady(function () {
    wx.showModal({
      title: '更新提示',
      content: '新版本已就绪，是否重启应用？',
      success: function (res) {
        if (res.confirm) {
          // 新的版本已经下载好，调用 applyUpdate 应用新版本并重启
          updateManager.applyUpdate()
        }
      }
    })
  })

  updateManager.onUpdateFailed(function () {
    // 新版本下载失败
    console.log("新版本下载失败");
  })
}

// 切分org的filter
function splitFilterLine(line) {
  if (!line) {
    return [];
  }
  var line = line.split('\n');
  return line.filter((val) => val.length);
}


function checkMultiClick(cat_id) {
  const last_click = wx.getStorageSync(cat_id);
  if(!cat_id) {
    return false;
  }
  const deltaHours = getDeltaHours(last_click);
  console.log("last click: " + deltaHours);
  // 小于2小时就返回true，说明是一个multi-click
  return deltaHours < 2;
}

function getDeltaHours(lastTime) {
  const today = new Date();
  var deltaHours = today - (new Date(lastTime)); // milliseconds
  deltaHours = deltaHours / 1000 / 3600; // hours
  return deltaHours;
}

function getDateWithDiffHours(diff) {
  var res = new Date();
  res.setHours(res.getHours() + diff);
  return res;
}

async function arrayResort(oriArray) {
  var resortedArray = [];
  var len = oriArray.length;
  for (var i = 0; i < len; i++) {
    var index = Math.floor(Math.random() * oriArray.length);
    resortedArray.push(oriArray[index]);
    oriArray.splice(index, 1);
  }
  resortedArray = [...resortedArray, ...oriArray];
  return resortedArray;
}

// 等待时间（ms）
const sleep = m => new Promise(r => setTimeout(r, m))

// 字符串的字节长度
String.prototype.gblen = function() {  
  var len = 0;  
  for (var i=0; i<this.length; i++) {  
      if (this.charCodeAt(i)>127 || this.charCodeAt(i)==94) {  
           len += 2;  
       } else {  
           len ++;  
       }  
   }  
  return len;  
}

// 深拷贝：保留 Date / undefined 等 JSON 序列化会丢失的类型
function deepcopy(obj) {
  if (obj === null || typeof obj !== 'object') {
    return obj;
  }
  if (obj instanceof Date) {
    return new Date(obj.getTime());
  }
  if (Array.isArray(obj)) {
    return obj.map(deepcopy);
  }
  const res = {};
  for (const key in obj) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
      res[key] = deepcopy(obj[key]);
    }
  }
  return res;
}

// 强制压缩
async function compressImage(src, quality) {
  var res = await wx.compressImage({
    src, // 图片路径
    quality, // 压缩质量
  })
  return res.tempFilePath;
}

/**
 * 解析url参数
 */
function _analysisUrlParam(url) {
  var queryParts = url.slice(url.indexOf("?") + 1).split('&');
  var params = {};
  queryParts.map(function (item) {
    if (!item) {
      return;
    }
    var a = item.split('=')
    var value = a[1];
    if (value !== undefined) {
      try {
        value = decodeURIComponent(value);
      } catch (e) {
        // 非法转义序列直接保留原值
      }
    }
    params[a[0]] = value;
  })
  return params
}

// 解析URL参数
function parseQueryParams(url) {
  const searchParams = _analysisUrlParam(url);
  const params = {};

  for (let key in searchParams) {
    let value = searchParams[key];
    // 如果参数名已经存在，则将值转换为数组
    if (params.hasOwnProperty(key)) {
      if (Array.isArray(params[key])) {
        params[key].push(value);
      } else {
        params[key] = [params[key], value];
      }
    } else {
      params[key] = value;
    }
  }

  return params;
}

// 获取URL中除参数以外的部分
function removeQueryParams(url) {
  const indexOfQuestionMark = url.indexOf('?');
  if (indexOfQuestionMark !== -1) {
    return url.substring(0, indexOfQuestionMark);
  }
  return url;
}

module.exports = {
  hex_sha256,
  randomInt,
  generateUUID,
  isWifi,
  shuffle,
  shareTo,
  getCurrentPath,
  userInfoEq,
  regReplace,
  formatDate,
  formatShortDate,
  checkUpdateVersion,
  splitFilterLine,
  checkMultiClick,
  getDeltaHours,
  arrayResort,
  getDateWithDiffHours,
  sleep,
  deepcopy,
  compressImage,
  parseQueryParams,
  removeQueryParams
};