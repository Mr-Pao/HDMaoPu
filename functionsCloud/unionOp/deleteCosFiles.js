const { getOss } = require('./config.js')

// 删除照片对应的 COS 对象（只处理当前桶的 URL）
module.exports = async (ctx) => {
  const COS = require('cos-nodejs-sdk-v5')
  const photoUrls = ctx.args.photoUrls || []
  const { endpoint, bucket, region, secretId, secretKey } = getOss()

  const cos = new COS({ SecretId: secretId, SecretKey: secretKey })
  const results = []

  for (const url of photoUrls) {
    const result = { url, fileName: '', success: false, error: null }
    try {
      if (typeof url !== 'string') throw new Error('invalid url')
      const parsed = new URL(url)
      const host = String(endpoint || '').replace(/^https?:\/\//, '').split('/')[0]
      const allowedHosts = new Set([host, `${bucket}.cos.${region}.myqcloud.com`, `cos.${region}.myqcloud.com`].filter(Boolean))
      if (parsed.protocol !== 'https:' || !allowedHosts.has(parsed.hostname)) continue
      let fileName = decodeURIComponent(parsed.pathname.slice(1))
      if (parsed.hostname === `cos.${region}.myqcloud.com`) fileName = fileName.slice(bucket.length + 1)
      if (!fileName || fileName.indexOf('..') !== -1 || fileName.startsWith('/')) throw new Error('invalid key')
      result.fileName = fileName
      result.response = await new Promise((resolve, reject) => {
        cos.deleteObject({ Bucket: bucket, Region: region, Key: fileName }, (err, data) => {
          if (err) reject(err)
          else resolve(data)
        })
      })
      result.success = true
    } catch (err) {
      result.error = err.message || 'Unknown error'
    }
    results.push(result)
  }

  return { success: true, results }
}
