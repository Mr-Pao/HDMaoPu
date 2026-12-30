const { createInternalCtx } = require('./_helper.js')
const isManagerHandler = require('./isManager.js')

async function recomputeCatRating(ctx, cat_id) {

  // 统计数量
  let {
    result: count
  } = await ctx.cloud.db.collection('rating').count({
    cat_id: cat_id
  })

  const {
    result: data
  } = await ctx.cloud.db.collection('rating')
    .aggregate([{
        $match: {
          cat_id: cat_id
        }
      },
      {
        $group: {
          _id: null, // 表示不按任何字段分组，即整个数据表作为一组 
          r1: {
            $avg: '$r1'
          }, // 计算字段'r1'的平均值 
          r2: {
            $avg: '$r2'
          }, // 计算字段'r2'的平均值 
          r3: {
            $avg: '$r3'
          }, // 计算字段'r3'的平均值 
          r4: {
            $avg: '$r4'
          }, // 计算字段'r4'的平均值 
          r5: {
            $avg: '$r5'
          } // 计算字段'r5'的平均值 
        }
      },
      {
        $project: {
          _id: 0
        }
      }
    ]);

  // 没有任何评分时 aggregate 返回空数组，直接取 data[0] 会抛异常导致整函数 500
  if (!Array.isArray(data) || !data[0]) {
    await ctx.cloud.db.collection('cat').updateOne({ _id: cat_id }, { $set: { rating: { count: 0, scores: {}, avgScore: 0, avgScoreDisp: '0.0' } } })
    return { ok: true }
  }

  let avgScore = calculateAverage([data[0].r1, data[0].r2, data[0].r3, data[0].r4, data[0].r5]);

  let rating = {
    count,
    scores: data[0],
    avgScore,
    avgScoreDisp: avgScore.toFixed(1),
  }

  await ctx.cloud.db.collection('cat').updateOne({
    _id: cat_id
  }, {
    $set: {
      rating
    }
  })
  return { ok: true }
}

module.exports = async (ctx) => {
  const isManager = await isManagerHandler(createInternalCtx(ctx, { openid: ctx.args.openid, req: 1 }))
  if (!isManager) return { ok: false, errMsg: 'not a manager' }
  // 只接受具体猫 id 字符串：对象形态会被当成查询操作符带进 count / aggregate 的 $match
  const catId = ctx.args.cat_id
  if (typeof catId !== 'string' || !catId) return { ok: false, errMsg: 'cat_id required' }
  return recomputeCatRating(ctx, catId)
}
module.exports.recomputeCatRating = recomputeCatRating

function calculateAverage(arr) {
  const sum = arr.reduce((acc, curr) => acc + curr, 0);
  return sum / arr.length;
}
