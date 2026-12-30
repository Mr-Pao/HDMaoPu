const { createInternalCtx } = require('./_helper.js')
const { hasOss } = require('./config.js')
const getAccessTokenHandler = require('./getAccessToken.js')
const getURLHandler = require('./getURL.js')

// 是否走私有 COS 由服务端环境决定（OSS_* 是否配齐），不再采信客户端传来的
// use_private_tencent_cos：入参可控等于让调用方挑存储后端，也能在未配 COS 的环境里触发异常。
// 线上 OSS 已配齐，这里恒为 true，与原前端 config.use_private_tencent_cos=true 行为等价。
const USE_PRIVATE_TENCENT_COS = hasOss()

module.exports = async (ctx) => {
  // 详情页喵 ID 卡对所有登录用户开放，所以这里不再限定管理员；
  // 成本可控：每只猫只在第一次请求时调微信接口生成，之后直接返回猫记录里的 mpcode
  const openid = ctx.openid || ctx.args.openid
  if (!openid) {
    return { ok: false, errMsg: 'not logged in' }
  }
  // 只接受 _id；scene / page / width 一律由服务端生成（见下）
  const cat_id = ctx.args._id
  if (typeof cat_id !== 'string' || !cat_id) {
    return { ok: false, errMsg: 'missing cat id' }
  }
  let cat = null
  try {
    const { result } = await ctx.cloud.db.collection('cat').findOne({ _id: cat_id })
    cat = result
  } catch (e) {
    console.warn('[getMpCode] load cat fail', e && e.message)
  }
  if (cat && cat.mpcode) return cat.mpcode
  // scene 必须由猫的真实编号拼：读不到猫或没有 _no 就不生成，
  // 否则会发出一张扫码后落到「toC=undefined」的废码
  if (!cat || typeof cat._no !== 'string' || !cat._no) {
    return { ok: false, errMsg: 'cat not found' }
  }

  // scene / page 与前端 utils/mpcode.js 原传值等价：scene = 'toC=' + cat._no，
  // page 固定为族谱首页 pages/genealogy/genealogy。客户端传的 scene/page 直接忽略——
  // scene 决定扫码后定位到哪只猫，客户端可控就能借这张码把用户引到任意猫/任意页面。
  const scene = 'toC=' + cat._no
  const page = 'pages/genealogy/genealogy'
  // width 限制到 280–1280（微信 getwxacodeunlimit 的合法区间），越界夹紧；缺省沿用前端原来的 500
  const rawWidth = Number(ctx.args.width)
  const width = Number.isFinite(rawWidth) && rawWidth > 0
    ? Math.min(1280, Math.max(280, Math.round(rawWidth)))
    : 500

  const axios = require('axios');
  const FormData = require('form-data');
  const access_token = await getAccessTokenHandler(createInternalCtx(ctx, {}))

  var requestData = {
    scene: scene,
    page: page,
    check_path: false,
    width: width
  }


  // 获取小程序码
  const rsp = await ctx.httpclient.request(`https://api.weixin.qq.com/wxa/getwxacodeunlimit?access_token=${access_token}`, {
    method: 'POST',
    data: requestData,
    contentType: 'json',
    dataType: 'arraybuffer'
  });

  // 检查响应状态
  if (rsp.status !== 200) {
    throw new Error(`获取小程序码失败: ${rsp.status}`);
  }

  // 判断返回内容类型
  const contentType = rsp.headers['content-type'];
  if (contentType && contentType.indexOf('application/json') !== -1) {
    // 解析错误信息
    const errJson = JSON.parse(Buffer.from(rsp.data).toString());
    throw new Error(`微信接口错误: ${errJson.errmsg || '未知错误'} (errcode: ${errJson.errcode})`);
  }

  // 将二进制数据写入临时文件
  const fs = require('fs');
  const tmp = require('tmp');
  const tmpFile = tmp.fileSync();
  fs.writeFileSync(tmpFile.name, Buffer.from(rsp.data));

  try {
    // 使用临时文件路径上传
    if (USE_PRIVATE_TENCENT_COS) {
      const data = await getURLHandler(createInternalCtx(ctx, {
        fileName: `/mpcode/${cat_id}.jpg`
      }));
      const formData = new FormData();
      for (const key in data.formData) {
        formData.append(key, data.formData[key]);
      }
      formData.append('file', fs.createReadStream(tmpFile.name));
      const uploadRsp = await axios.post(data.postURL, formData, {
        headers: formData.getHeaders()
      });
      const cleanKey = data.formData.key.startsWith("/") ? data.formData.key.slice(1) : data.formData.key;
      const fileUrl = data.postURL + cleanKey;
      fs.unlinkSync(tmpFile.name);
      await ctx.cloud.db.collection('cat').updateOne({
        _id: cat_id
      }, {
        $set: {
          mpcode: fileUrl
        }
      });
      return fileUrl;
    } else {
      const uploadResult = await ctx.cloud.file.uploadFile({
        filePath: tmpFile.name,
        cloudPath: `/mpcode/${cat_id}.jpg`,
      });
      fs.unlinkSync(tmpFile.name);
      await ctx.cloud.db.collection('cat').updateOne({
        _id: cat_id
      }, {
        $set: {
          mpcode: uploadResult.fileUrl
        }
      });
      return uploadResult.fileUrl;
    }

  } catch (error) {
    // 删除临时文件
    if (fs.existsSync(tmpFile.name)) {
      fs.unlinkSync(tmpFile.name);
    }
    throw error;
  }
};
