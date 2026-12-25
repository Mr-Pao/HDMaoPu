module.exports = async (ctx) => {
  const {
    catId,
    badgeDef,
    openid
  } = ctx.args
  const {
    result: badge
  } = await ctx.cloud.db.collection('badge').findOne({
    badgeDef: badgeDef,
    _openid: openid,
    catId: null
  });
  if (!badge || typeof catId !== 'string' || !catId) return { ok: false, msg: '徽章或猫咪无效' }
  const { result: cat } = await ctx.cloud.db.collection('cat').findOne({ _id: catId })
  if (!cat || cat.deleted) return { ok: false, msg: '猫咪不存在' }
  const { result: equipped } = await ctx.cloud.db.collection('badge').findOne({ _openid: openid, badgeDef, catId })
  if (equipped) return { ok: true, alreadyEquipped: true }
  await ctx.cloud.db.collection('badge').updateOne({
    _id: badge._id
  }, {
    $set: {
      catId: catId,
      givenTime: new Date()
    }
  });
  return {
    ok: true
  };
}
