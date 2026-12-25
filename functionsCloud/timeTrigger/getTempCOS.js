module.exports = async (ctx) => {
  return await ctx.cloud.function.invoke('unionOp', {
    unionAction: 'getTempCOS',
    __serverKey: process.env.OSS_SECRET_KEY,
  });
};
