const { sendSubscribeMsg } = require('./_sendSubscribeMsg.js')
const isManagerHandler = require('./isManager.js')
const { createInternalCtx } = require('./_helper.js')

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

  // 真正发消息那步抽在 _sendSubscribeMsg：这里做权限，那里只管发
  return sendSubscribeMsg(ctx, {
    touser,
    templateId: ctx.args.templateId,
    page: ctx.args.page,
    data: ctx.args.data
  })
}
