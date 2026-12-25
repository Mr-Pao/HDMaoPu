const { gt, lt } = require('./dateQuery.js');

module.exports = async (ctx) => {
  const today = new Date();
  // 北京时间当月 1 号 0 点。云端 TZ 是 UTC，直接 new Date(y, m, 1) 得到的是 UTC 月初，
  // 会让每月 1 号 0-8 点（北京时间）拍的照片被算进上个月的榜。
  const bj = new Date(today.getTime() + 8 * 3600 * 1000);
  const firstDay = new Date(Date.UTC(bj.getUTCFullYear(), bj.getUTCMonth(), 1) - 8 * 3600 * 1000);

  // 数据库内聚合，只返回用户计数，避免把当月全部照片读进内存。
  const { result: grouped } = await ctx.cloud.db.collection('photo').aggregate([
    { $match: { mdate: gt(firstDay), verified: true } },
    { $group: { _id: '$_openid', count: { $sum: 1 } } },
  ])
  const stat = {}
  for (const row of grouped || []) {
    if (row && row._id) stat[row._id] = row.count
  }

  if (!Object.keys(stat).length) {
    // 本月还没有已审核照片：仍然写一条空榜。
    // 原先这里直接 return，一条记录都不写，前端读 photo_rank 拿到空数组，
    // 连「更新时间」都显示不出来，看起来就像定时任务没跑过。
    await ctx.cloud.db.collection('photo_rank').insertOne({
      stat: {},
      mdate: today
    });
    await removeOld();
    return {
      all_photos: [],
      stat: {}
    };
  }

  await ctx.cloud.db.collection('photo_rank').insertOne({
    stat,
    mdate: today
  });

  await removeOld();

  return;

  async function removeOld() {
    const weekAgo = new Date();
    weekAgo.setDate(weekAgo.getDate() - 7);

    await ctx.cloud.db.collection('photo_rank').deleteMany({
      mdate: lt(weekAgo)
    });
  }
}
