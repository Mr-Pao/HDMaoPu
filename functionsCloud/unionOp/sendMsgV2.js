const { createInternalCtx } = require('./_helper.js')
const getAccessTokenHandler = require('./getAccessToken.js')
const isManagerHandler = require('./isManager.js')

module.exports = async (ctx) => {
  const openid = ctx.args.openid

  // touser 默认就是当前登录用户；要发给别人必须是 manager>=2
  // （否则任何人都能借订阅消息接口给任意 openid 发消息）
  const touser = ctx.args.touser || openid
  if (!touser) {
    return { ok: false, error: 'missing touser' }
  }
  if (String(touser) !== String(openid)) {
    const isManager = await isManagerHandler(createInternalCtx(ctx, { openid, req: 2 }))
    if (!isManager) {
      return { ok: false, error: 'not a manager' }
    }
  }

  // access_token 只留在服务端：既不回吐给客户端，也不写日志
  let access_token = null
  try {
    access_token = await getAccessTokenHandler(createInternalCtx(ctx, {}))

    // 构造请求参数
    const param = {
      touser,
      data: ctx.args.data,
      template_id: ctx.args.templateId,
      page: ctx.args.page,
      access_token
    };

    // 发送订阅消息请求
    const result = await ctx.httpclient.request(
      `https://api.weixin.qq.com/cgi-bin/message/subscribe/send?access_token=${encodeURIComponent(access_token)}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        data: param,
        dataType: 'json'
      }
    );

    // 不再返回 token（含部分 token）；只回业务结果
    return {
      ok: true,
      apiResponse: {
        errCode: result.data.errcode,
        errMsg: result.data.errmsg
      }
    };
  } catch (err) {
    // 错误对象可能不可序列化，统一转成字符串；且 access_token 声明在 try 外，
    // 避免 catch 里访问 try 内 const 变量导致 ReferenceError
    return {
      ok: false,
      error: String((err && err.message) || err || 'send failed')
    };
  }
}
