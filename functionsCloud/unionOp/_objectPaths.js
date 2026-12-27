const PUBLIC_PREFIXES = [
  'photo/',
  'catimg/',
  'news/',
  'achievement/',
  'badgeDef/',
  'campus/',
  'mpcode/',
  'friendlink/logo/',
  'user/avatar/',
  'compressed/',
  'newcat/',
  'sticker/',
  '系统/',
]

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

async function getCampuses(ctx) {
  try {
    const { result } = await ctx.cloud.db.collection('setting').findOne({ _id: 'filter' })
    return Array.isArray(result && result.campuses) ? result.campuses.filter(item => typeof item === 'string' && item && !item.includes('/')) : []
  } catch (e) {
    return []
  }
}

// 上传必须用 UUID 文件名；读取则放宽到「校区目录下的任意安全文件名」，
// 因为历史照片里存在非 UUID 命名，收紧后会整批 403。
function isCampusPhotoKey(key, campuses) {
  const parts = String(key || '').split('/')
  if (parts.length !== 2 || !campuses.includes(parts[0])) return false
  return UUID_RE.test(parts[1].replace(/\.[^.]+$/, ''))
}

function isCampusImageKey(key, campuses) {
  const parts = String(key || '').split('/')
  if (parts.length !== 2 || !campuses.includes(parts[0])) return false
  const name = parts[1]
  return !!name && name !== '.' && name !== '..' && !name.includes('..') && /\.[A-Za-z0-9]+$/.test(name)
}

async function isPublicImageKey(ctx, key) {
  if (typeof key !== 'string' || !key || key.startsWith('/') || key.includes('..') || key.includes('//')) return false
  if (PUBLIC_PREFIXES.some(prefix => key.startsWith(prefix))) return true
  const campuses = await getCampuses(ctx)
  return isCampusImageKey(key, campuses)
}

module.exports = { PUBLIC_PREFIXES, UUID_RE, getCampuses, isCampusPhotoKey, isCampusImageKey, isPublicImageKey }
