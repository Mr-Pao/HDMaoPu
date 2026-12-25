const { getOss } = require('./config.js')
const isManagerHandler = require('./isManager.js')
const { createInternalCtx } = require('./_helper.js')
const { isPublicImageKey } = require('./_objectPaths.js')

// 图片签名：只签公开图片目录（见 _objectPaths.js），medical/ 需 manager>=2。
// 关键点是「按对象」签发短期链接，客户端不再持有任何桶级凭证。
module.exports = async (ctx) => {
  const input = String((ctx.args && ctx.args.url) || '')
  if (!input || input.length > 2048) return { ok: false, errMsg: 'invalid url' }
  let url
  try { url = new URL(input) } catch (e) { return { ok: false, errMsg: 'invalid url' } }
  const { endpoint, bucket, region, secretId, secretKey } = getOss()
  const host = String(endpoint || '').replace(/^https?:\/\//, '').split('/')[0]
  const allowedHosts = new Set([
    `${bucket}.cos.${region}.myqcloud.com`,
    `cos.${region}.myqcloud.com`,
    host,
    `${bucket}.${host}`,
  ].filter(Boolean))
  if (url.protocol !== 'https:' || !allowedHosts.has(url.hostname)) {
    return { ok: false, errMsg: 'forbidden: url host' }
  }
  let key
  try { key = decodeURIComponent(url.pathname.replace(/^\//, '')) } catch (e) { return { ok: false, errMsg: 'invalid url' } }
  if (url.hostname === `cos.${region}.myqcloud.com`) key = key.slice(bucket.length + 1)
  let allowed = await isPublicImageKey(ctx, key)
  if (key.startsWith('medical/') && ctx.openid) {
    allowed = !!(await isManagerHandler(createInternalCtx(ctx, { openid: ctx.openid, req: 2 })))
  }
  if (!allowed) {
    return { ok: false, errMsg: 'forbidden: object key' }
  }
  const COS = require('cos-nodejs-sdk-v5')
  const cos = new COS({ SecretId: secretId, SecretKey: secretKey })
  try {
    const signed = await new Promise((resolve, reject) => {
      cos.getObjectUrl({ Bucket: bucket, Region: region, Key: key, Protocol: 'https:', Expires: 7200 }, (err, data) => {
        if (err) reject(err); else resolve(data.Url)
      })
    })
    return { ok: true, url: signed }
  } catch (e) {
    return { ok: false, errMsg: 'sign failed' }
  }
}
