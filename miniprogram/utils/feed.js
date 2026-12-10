import { formatShortDate } from "./utils";
import { signCosUrl } from "./common";
import { likeCheck } from "./inter";

// 喵友圈「照片」动态条目加工的统一入口。
// followFeed 首载（loadFeedData coll==='photo'）与轮询增量（refreshFeed 的 newPhotos）两处
// 各自复制了同一段「找已关注猫 → 丢取消关注 → 签缩略图/水印图 → 格式化时间 → dtype」，
// 改一处忘另一处就出 bug，这里收敛成单点。
//
// 输入：photos —— 照片文档数组；followCatsList —— 已关注猫列表（直接引用 cat，避免再查库）
// 输出：加工后的照片数组（已过滤取消关注的猫、已签 COS URL、已填点赞状态、dtype='photo'）
export async function hydratePhotoItems(photos, followCatsList) {
  if (!photos || !photos.length) return [];

  const processed = await Promise.all(photos.map(async p => {
    const cat = followCatsList.find(c => c._id === p.cat_id);
    if (!cat) return null; // 取消关注的猫直接丢弃，避免后续读 cat._id 报错
    p.cat = cat;
    p.datetime = formatShortDate(p.create_date);
    p.pic = await signCosUrl(p.photo_compressed || p.photo_id);
    p.pic_prev = await signCosUrl(p.photo_watermark || p.photo_id);
    p.dtype = 'photo';
    return p;
  }));

  const res = processed.filter(Boolean);
  if (!res.length) return res;

  // 批量查询点赞状态
  try {
    const likedArr = await likeCheck(res.map(x => x._id));
    res.forEach((p, i) => { p.liked = likedArr[i]; });
  } catch (e) {
    console.log('查询点赞状态失败', e);
  }

  return res;
}
