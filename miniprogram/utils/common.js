// 存放共享功能，避免循环引用
import { use_private_tencent_cos, cos_thumb_public_read } from "../config";
import { removeQueryParams, parseQueryParams } from './utils'
import { getCacheItem, setCacheItem } from "./cache";

// 获取当前用户的openid
async function getCurrentUserOpenid() {
  try {
    const app = getApp();
    const res = await app.cloud.user.getInfo({
      authProvider: 'wechat_openapi'
    });
    if (res.success) {
      return res.result.user.oAuthUserId;
    }
    return null;
  } catch (error) {
    console.log("getCurrentUserOpenid error:", error);
    return null;
  }
}

async function downloadFile(filePath) {
  // Demo 模式或本地/相对路径：跳过网络下载，直接返回
  if (!filePath || filePath.startsWith('/') || !filePath.startsWith('http')) {
    return { tempFilePath: filePath, statusCode: 200 };
  }
  const app = getApp();
  if (app && app.globalData && app.globalData.demoMode) {
    return { tempFilePath: filePath, statusCode: 200 };
  }
  return new Promise(function (resolve, reject) {
    wx.downloadFile({
      url: filePath,
      success(res) {
        console.log('cloud.downloadFile success', res);
        resolve(res);
      },
      fail: res => reject(res)
    });
  });
}

async function uploadFile(options) {
  const app = getApp();

  const fileName = options.cloudPath;
  const filePath = options.filePath;

  if (!use_private_tencent_cos) {
    return await app.cloud.file.uploadFile({
      filePath: filePath, // 小程序临时文件路径
      cloudPath: fileName, // 上传至云端的路径
    })
  }

  const data = (await app.cloud.function.invoke('unionOp', {
    fileName: fileName,
    unionAction: 'getURL'
  })).result

  // 云函数缺 fileName 时返回 { ok:false, errMsg } 而不是抛异常，
  // 不校验的话下面 data.formData 是 undefined，wx.uploadFile 只会报参数错误，排查无门
  const formData = data && data.formData;
  const postURL = data && data.postURL;
  return new Promise((resolve, reject) => {
    if (!postURL || !formData) {
      // getURL 拒绝时会把收到的 fileName 一起带回来，摊进报错里，
      // 否则「forbidden: upload path」看不出到底是哪条路径被拒
      reject({
        errMsg: 'getURL 失败: ' + ((data && data.errMsg) || '返回为空')
          + (data && data.fileName ? '（' + data.fileName + '）' : ''),
        fileName: data && data.fileName,
      });
      return;
    }
    wx.uploadFile({
      url: postURL,
      filePath: filePath,
      name: "file",
      formData: formData,
      success(res) {
        console.log('cloud.uploadFile success', res);
        // 4xx/5xx 也会走 success 回调（例如 STS 过期、policy 不匹配），必须校验状态码，
        // 否则会把一个根本不存在的对象当成上传成功、写入库后图片永远 403/404
        if (res.statusCode && (res.statusCode < 200 || res.statusCode >= 300)) {
          console.error('cloud.uploadFile 失败', res.statusCode, res.data);
          reject({ statusCode: res.statusCode, data: res.data, errMsg: 'uploadFile: http error' });
          return;
        }
        // wx.uploadFile 和 wx.cloud.uplaodFile 返回值不一样
        // TODO 生成 fileID 按wxcloud生成的是图片的地址
        const cleanKey = formData.key.startsWith("/") ? formData.key.slice(1) : formData.key;
        res.fileUrl = postURL + cleanKey;
        res.fileId = '';
        console.log("res.fileID", res.fileUrl);
        resolve(res);
      },
      fail(err) {
        reject(err);
      }
    })
  });
};

// 给 COS 地址拼图片处理参数，拿真正的缩略图。
// 照片原图平均 280KB，而墙上的格子只有 72~190pt，白下 80% 的字节没意义。
// 实测同一张 506KB → thumbnail/300x 后 71KB。
// 前提是地址不带签名：COS 的签名覆盖整个 query，签完再拼参数会 403，
// 所以这里先剥掉原有 query（可能带过期签名），再拼。
function cosImageProcess(url, px) {
  const w = Math.round(px);
  if (!url || !(w > 0) || !url.includes("myqcloud.com")) return url;
  return removeQueryParams(url) + "?imageMogr2/thumbnail/" + w + "x";
}

// COS加密
// opts.thumb：需要缩略图时传长边像素，例如 { thumb: 300 }
async function signCosUrl(inputUrl, opts) {
  let url = inputUrl;
  // console.log("[signCosUrl]", url);
  const app = getApp();
  // Demo 模式或无 COS SDK：返回本地占位图，避免 403 / downloadFile 报错
  if (!app || (app.globalData && app.globalData.demoMode) || !use_private_tencent_cos) {
    if (url && url.includes('myqcloud.com')) {
      return '/pages/public/images/system/user.png';
    }
    return url;
  }
  // 不是腾讯云COS的不加密
  if (!url || !url.includes("myqcloud.com")) {
    return url;
  }

  // 缩略图快捷路径：桶是公开读，不必为每张图调一次云函数。
  // 喵影墙首屏原本要签 100 张（并发 6，约 17 轮串行云函数往返），
  // 现在整条链路零往返，顺带还能用上 imageMogr2 把图片体积压掉八成。
  if (cos_thumb_public_read && opts && opts.thumb) {
    return cosImageProcess(url, opts.thumb);
  }

  // _needResign 是异步，await
  if (!(await _needResign(url))) {
    return url;
  }

  // 去除参数部分
  url = removeQueryParams(url);

  // 获取缓存
  // v2：旧版把百分号编码的路径当 Key，签出来的地址是 404，缓存里可能还留着这类坏链接
  let cacheKey = `cos-sign-v2-${url}`;
  let cacheItem = getCacheItem(cacheKey);
  if (cacheItem && !(await _needResign(cacheItem))) {
    return cacheItem;
  }

  // 实际签名
  let signedUrl = await _doCosSign(url);

  // URL 的签名时限可能长于 STS 凭证本身，缓存必须同时受两者约束。
  const remaining = _cosSignExpiresAt(signedUrl) - Math.floor(Date.now() / 1000) - 60;
  if (remaining > 0) setCacheItem(cacheKey, signedUrl, remaining / 3600);

  return signedUrl;
}

// 检查是否需要重新签名
async function _needResign(url) {
  return _cosSignExpiresAt(url) <= Math.floor(Date.now() / 1000) + 60;
}

function _cosSignExpiresAt(url) {
  if (!url || !url.includes('?')) return 0;
  const params = parseQueryParams(url);
  if (!params['q-signature'] || !params['q-ak']) return 0;
  const now = Math.floor(Date.now() / 1000);
  const ends = ['q-sign-time', 'q-key-time'].map(key => {
    const [start, end] = String(params[key] || '').split(';').map(Number);
    return Number.isFinite(start) && Number.isFinite(end) && start <= now + 60 && end > start ? end : 0;
  });
  return ends.length ? Math.min(...ends) : 0;
}


// 实际签名操作
async function _doCosSign(url) {
  const app = getApp();
  const response = await app.cloud.function.invoke('unionOp', {
    unionAction: 'getSignedCOSURL',
    url: removeQueryParams(url),
  });
  const result = response && response.result;
  if (!result || !result.ok || !result.url) throw new Error((result && result.errMsg) || '图片签名失败');
  return result.url;
}

// 统计数字的紧凑写法：1000 以下给实数，往上用 K/M，向下截断不四舍五入。
// 1028 → 1K，3862 → 3.8K，98701 → 98K（四舍五入会变成 99K，和直觉不符）
function formatCount(value) {
  const n = Math.max(0, Math.floor(Number(value) || 0));
  if (n < 1000) return String(n);
  if (n >= 1000000) return (Math.floor((n / 1000000) * 10) / 10) + "M";
  const k = n / 1000;
  return (k < 10 ? Math.floor(k * 10) / 10 : Math.floor(k)) + "K";
}

// 格式化时间为 "YYYY-MM-DD HH:mm:ss" 格式
function formatTime(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const h = String(date.getHours()).padStart(2, '0');
  const min = String(date.getMinutes()).padStart(2, '0');
  const s = String(date.getSeconds()).padStart(2, '0');
  return `${y}-${m}-${d} ${h}:${min}:${s}`;
}

module.exports = {
  getCurrentUserOpenid,
  downloadFile,
  uploadFile,
  signCosUrl,
  formatTime,
  formatCount,
}
