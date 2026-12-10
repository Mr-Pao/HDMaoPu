// ============================================================
// 识猫中转：前端不再接触 MeowID 的 apiKey。
//
// 前端把压缩后的照片转 base64 通过 callFunction 传进来，
// 这里解码后用 multipart 调 MeowID 的 search 接口，返回原始响应。
//
// MeowID 配置全部来自云函数环境变量（值不写进代码）：
//   MEOWID_API_KEY    必填，MeowID 的 api key
//   MEOWID_PROJECT_ID 必填，MeowID 项目 id
//   MEOWID_API_BASE   可选，默认 https://platform.meowid.net
//   MEOWID_TOP_K      可选，默认 3
// ============================================================

const DEFAULT_API_BASE = 'https://platform.meowid.net'
// MeowID 首次推理冷启动可能很慢，和前端一致放宽到 90s（云函数 timeout 需 >= 它）
const MEOWID_TIMEOUT = 90 * 1000
// base64 体积上限（压缩到 720px 的 jpg 远小于此，这里只是防滥用兜底）
const MAX_IMAGE_BASE64 = 4 * 1024 * 1024

module.exports = async function (ctx) {
  const apiKey = String(process.env.MEOWID_API_KEY || '').trim()
  const projectId = String(process.env.MEOWID_PROJECT_ID || '').trim()
  const apiBase = String(process.env.MEOWID_API_BASE || DEFAULT_API_BASE).trim().replace(/\/+$/, '')
  const topK = Math.max(1, Math.min(parseInt(process.env.MEOWID_TOP_K, 10) || 3, 20))

  if (!apiKey) return { ok: false, errMsg: 'MeowID apiKey 未配置（MEOWID_API_KEY）' }
  if (!projectId) return { ok: false, errMsg: 'MeowID projectId 未配置（MEOWID_PROJECT_ID）' }

  const imageBase64 = String(ctx.args.imageBase64 || '').replace(/^data:image\/[a-z+]+;base64,/, '')
  if (!imageBase64) return { ok: false, errMsg: 'missing imageBase64' }
  if (imageBase64.length > MAX_IMAGE_BASE64) return { ok: false, errMsg: 'image too large' }

  const imageBuffer = Buffer.from(imageBase64, 'base64')
  if (!imageBuffer.length) return { ok: false, errMsg: 'invalid imageBase64' }

  // 懒加载：axios + form-data 仅识猫请求时加载，避免冷启动解析
  const axios = require('axios')
  const FormData = require('form-data')

  const form = new FormData()
  // MeowID 的 multipart 字段名固定为 image
  form.append('image', imageBuffer, { filename: 'cat.jpg', contentType: 'image/jpeg' })

  const url = `${apiBase}/v1/projects/${encodeURIComponent(projectId)}/search?top_k=${topK}`
  const headers = form.getHeaders()
  // MeowID 只认 Authorization: Bearer <api key>
  headers['Authorization'] = 'Bearer ' + apiKey

  let res
  try {
    res = await axios.post(url, form, {
      headers,
      timeout: MEOWID_TIMEOUT,
      // 4xx 是确定性错误，拿状态码和错误体交给前端翻译成人话
      validateStatus: () => true,
      maxContentLength: 10 * 1024 * 1024,
      maxBodyLength: 10 * 1024 * 1024,
    })
  } catch (e) {
    return { ok: false, errMsg: (e && e.message) || 'meowid request failed' }
  }

  let body = res.data
  if (typeof body === 'string') {
    try { body = JSON.parse(body) } catch (e) { body = null }
  }

  return { ok: true, statusCode: res.status, body }
}
