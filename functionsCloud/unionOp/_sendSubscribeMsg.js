// 真正调微信 subscribe/send 的那一步。
// sendMsgV2（客户端指定收件人）和 notifyManagers（服务端自己算收件人）都要用，
// 抽出来避免两份实现各自漂移。
//
// 注意：这里**不做任何权限判断**，调用方必须自己保证 touser 是允许发的对象。
// access_token 只留在服务端，既不回吐给客户端，也不写日志。
const getAccessTokenHandler = require('./getAccessToken.js')
const { createInternalCtx } = require('./_helper.js')

async function sendSubscribeMsg(ctx, { touser, templateId, page, data }) {
    if (!touser || !templateId) {
        return { ok: false, error: 'missing touser or templateId' }
    }
    try {
        const access_token = await getAccessTokenHandler(createInternalCtx(ctx, {}))

        const result = await ctx.httpclient.request(
            `https://api.weixin.qq.com/cgi-bin/message/subscribe/send?access_token=${encodeURIComponent(access_token)}`,
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                data: {
                    touser,
                    data,
                    template_id: templateId,
                    page,
                    access_token
                },
                dataType: 'json'
            }
        )

        // 不再返回 token（含部分 token）；只回业务结果
        return {
            ok: true,
            apiResponse: {
                errCode: result.data.errcode,
                errMsg: result.data.errmsg
            }
        }
    } catch (err) {
        // 错误对象可能不可序列化，统一转成字符串；且 access_token 是 try 内 const，
        // 这里不能引用，否则未定义时 catch 会再抛一次
        return {
            ok: false,
            error: String((err && err.message) || err || 'send failed')
        }
    }
}

module.exports = { sendSubscribeMsg }
