const { getOss, hasOss } = require('./config.js')
const cache = require('./cache.js')
const { PUBLIC_PREFIXES, getCampuses } = require('./_objectPaths.js')

// 旧版前端（v1.34 及更早）启动时会申请临时凭证，用 COS SDK 在本地签图片 URL。
// 新版前端已改走 getSignedCOSURL，但老版本还会在用户手机上跑一段时间，
// 直接拒绝会让旧版本所有图片 403。这里保留该动作，但把凭证收紧为：
//   - 只读（name/cos:GetObject），不能上传、删除、改 ACL
//   - 只覆盖公开图片目录，排除 medical/ 等隐私对象
// 等旧版本下线后可以直接删掉本文件并移除 PUBLIC_ACTIONS 中的 getTempCOS。
const CACHE_KEY = 'tempCOSTokenPublicRead'

module.exports = async (ctx) => {
  if (!hasOss()) return null
  const { triggerName } = (ctx && ctx.args) || {}

  const record = await cache.read(ctx, CACHE_KEY)
  if (!triggerName && record && Math.floor(Date.now() / 1000) < record.expiredAt) {
    return record.tempCOSToken
  }

  const { region, bucket, secretId, secretKey } = getOss()
  const prefixes = PUBLIC_PREFIXES.concat((await getCampuses(ctx)).map(name => name + '/'))
  const tempCOSToken = await getFederationToken(secretId, secretKey, region, bucket, prefixes)

  await cache.write(ctx, CACHE_KEY, {
    tempCOSToken,
    expiredAt: Math.floor(Date.now() / 1000) + 3600,
  }, 3600)

  return tempCOSToken
}

function buildPolicy(region, uid, bucket, prefixes) {
  const statement = {
    effect: 'allow',
    action: ['name/cos:GetObject'],
    resource: prefixes.map(prefix => `qcs::cos:${region}:uid/${uid}:${bucket}/${prefix}*`),
  }
  return JSON.stringify({ version: '2.0', statement: [statement] })
}

async function getFederationToken(secretId, secretKey, region, bucket, prefixes) {
  const tencentcloud = require('tencentcloud-sdk-nodejs')
  const { Client: StsClient } = tencentcloud.sts.v20180813
  const bucketSegments = bucket.split('-')
  const uid = bucketSegments[bucketSegments.length - 1]

  const client = new StsClient({
    credential: { secretId, secretKey },
    region,
    profile: { httpProfile: { endpoint: 'sts.tencentcloudapi.com' } },
  })

  return client.GetFederationToken({
    Name: 'GetFederationToken',
    Policy: buildPolicy(region, uid, bucket, Array.from(new Set(prefixes))),
    DurationSeconds: 7200,
  })
}
