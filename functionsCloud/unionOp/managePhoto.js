const { createInternalCtx } = require('./_helper.js')
const isManagerHandler = require('./isManager.js')
const deleteFilesHandler = require('./deleteFiles.js')
const deleteCosFilesHandler = require('./deleteCosFiles.js')
const { awardMetrics } = require('./achievementV2.js')

module.exports = async (ctx) => {
  const is_manager = await isManagerHandler(createInternalCtx(ctx, {
    openid: ctx.args.openid,
    req: 1
  }))
  if (!is_manager) {
    return {
      msg: 'not a manager',
      result: false
    };
  }
  const photo = ctx.args.photo;
  const opType = ctx.args.type;
  if (opType === undefined) {
    return "empty type";
  }

  // 审核记录查询：直接读 photo 表，不再维护额外的日志集合
  //   verified=true    → 该照片已审核（通过/精选）
  //   manager          → 审核人 openid
  //   check_time       → 审核时间
  // 不区分校区；按 check_time 倒序分页（近期在前）
  if (opType === "history") {
    const skip = ctx.args.skip || 0;
    const limit = Math.min(ctx.args.limit || 20, 100);
    const filter = { verified: true };

    try {
      const { result: total } = await ctx.cloud.db.collection('photo').count(filter);
      const { result: rawList } = await ctx.cloud.db.collection('photo').find(filter, {
        sort: { check_time: -1 },
        skip: skip,
        limit: limit,
        projection: {
          cat_id: 1, photo_id: 1, photo_compressed: 1,
          _openid: 1, manager: 1, photographer: 1, best: 1, check_time: 1,
        },
      });

      // 统一成前端使用的字段名
      const list = (rawList || []).map(p => ({
        _id: p._id,
        cat_id: p.cat_id,
        thumb: p.photo_compressed || p.photo_id || '',
        uploader_openid: p._openid || '',
        manager_openid: p.manager || '',
        photographer: p.photographer || '',
        action: p.best ? 'best' : 'pass',
        check_time: p.check_time,
      }));

      return { msg: '获取成功', result: true, data: { list: list, total: total || 0 } };
    } catch (error) {
      console.error('[managePhoto] - history fail:', error);
      return { msg: '获取失败', result: false };
    }
  }

  if (photo === undefined) {
    return "empty photo";
  }

  // 重新计算精选照片数量的函数
  async function recountBestPhotos(cat_id) {
    try {
      // 计算该猫的精选照片数量
      const { result: count } = await ctx.cloud.db.collection('photo').count({
        cat_id: cat_id,
        verified: true,
        best: true
      });
      
      // 更新猫的数据
      await ctx.cloud.db.collection('cat').updateOne({
        _id: cat_id
      }, {
        $set: {
          photo_count_best: count
        }
      });
      return count;
    } catch (error) {
      console.error('重新计算精选照片数量失败:', error);
      throw error;
    }
  }
  
  // 更新猫的最新照片时间
  async function updateMphoto(cat_id) {
    const today = new Date();
    const { result } = await ctx.cloud.db.collection('cat').updateOne({
      _id: cat_id
    }, {
      $set: {
        mphoto: today
      }
    });
    // 有新照片过审 = 这只猫确实还在：如果是「自动失踪」标的，顺手恢复。
    // 条件带 missing_auto:true，人工标的猫（missing_auto 不为 true）不受影响。
    await ctx.cloud.db.collection('cat').updateOne({
      _id: cat_id, missing_auto: true
    }, {
      $set: {
        missing: false,
        missing_time: null,
        missing_auto: false
      }
    });
    return result;
  }

  // 仅刷新 mphoto 以触发 timeTrigger.countPhoto 重算该猫的 photo_count_total / like_count：
  // mphoto 写成当前 Date 后，photo_count_at < mphoto 这条 dirty 判定成立，下一轮定时任务会重算。
  // 注意不能直接调用 updateMphoto：它会把 missing_auto 的猫恢复为「在册」，删除照片不该有这效果。
  async function refreshMphotoForCount(cat_id) {
    if (!cat_id) return;
    try {
      await ctx.cloud.db.collection('cat').updateOne({
        _id: cat_id
      }, {
        $set: {
          mphoto: new Date()
        }
      });
    } catch (error) {
      // 计数兜底失败不影响删除/转移本身
      console.error('刷新 mphoto 触发计数重算失败:', error);
    }
  }

  // 只信服务端按 _id 回查到的照片：客户端传来的 cat_id / best / 文件字段
  // 可能是伪造的，直接拿来更新关联猫或删文件会误伤其他数据
  async function loadPhoto(photo) {
    const id = photo && photo._id
    if (typeof id !== 'string' || !id) return null
    const { result } = await ctx.cloud.db.collection('photo').findOne({ _id: id })
    return result || null
  }

  if (opType == "check") {
    const real = await loadPhoto(photo)
    if (!real) return 'photo not found'
    const best = ctx.args.best;
    await ctx.cloud.db.collection('photo').updateOne({
      _id: real._id
    }, {
      $set: {
        verified: true,
        best: best,
        manager: ctx.args.openid,
        check_time: new Date()
      }
    });

    // 更新猫的最新照片时间
    await updateMphoto(real.cat_id);

    // 重新计算精选照片数量
    await recountBestPhotos(real.cat_id);

    // 上传者的照片类成就随之检查（V2：过审照片 / 拍过的猫 / 主动互动日 / 封面照；best 由本次 check 一并写入）
    await awardMetrics(ctx.cloud.db, real._openid, ['photos', 'photographed_cats', 'interaction_days', 'cover_photos']);
  } else if (opType == "delete") {
    const real = await loadPhoto(photo)
    if (!real) return 'photo not found'
    // 记录照片是否是精选（以库中真实值为准）
    const wasBest = real.best;

    if (real.photo_file_id) {
      var photoIDs = [real.photo_file_id];
      if (real.photo_compressed_id) {
        photoIDs.push(real.photo_compressed_id);
      }
      await deleteFilesHandler(createInternalCtx(ctx, {
        photoIDs: photoIDs
      }));
    } else {
      var photoUrls = [real.photo_id].filter(Boolean);
      if (real.photo_compressed) {
        photoUrls.push(real.photo_compressed);
      }
      await deleteCosFilesHandler(createInternalCtx(ctx, {
        photoUrls: photoUrls
      }));
    }
    await ctx.cloud.db.collection('photo').deleteOne({
      _id: real._id
    });

    // 删除的是精选照片：按真实 cat_id 触发重算，避免猫的精选数残留
    if (wasBest) {
      await recountBestPhotos(real.cat_id);
    }
    // 删除已过审照片会让猫的 photo_count_total / like_count 漂移：
    // 刷新 mphoto，让 countPhoto 下一轮重算这只猫的计数
    await refreshMphotoForCount(real.cat_id);
  } else if (opType == "setBest") {
    const real = await loadPhoto(photo)
    if (!real) return 'photo not found'
    const best = ctx.args.best;

    // 只有状态发生变化时才更新
    if (real.best !== best) {
      await ctx.cloud.db.collection('photo').updateOne({
        _id: real._id
      }, {
        $set: {
          best: best
        }
      });

      // 重新计算精选照片数量（用库中真实 cat_id）
      await recountBestPhotos(real.cat_id);

      // V2 成就「封面摄影师」：被选为封面/精选的过审照片数
      if (best === true) {
        try {
          await awardMetrics(ctx.cloud.db, real._openid, ['cover_photos']);
        } catch (error) {
          console.error('[managePhoto] cover_photos achievement fail', error && error.message);
        }
      }
    }
  } else if (opType == 'setPher') {
    const real = await loadPhoto(photo)
    if (!real) return 'photo not found'
    // 修改照片信息：摄影师（photographer）与拍摄日期（shooting_date）可单独或同时改
    const hasPher = ctx.args.photographer !== undefined && ctx.args.photographer !== null;
    const hasDate = ctx.args.shooting_date !== undefined && ctx.args.shooting_date !== null;
    const photographer = hasPher
      ? String(ctx.args.photographer || '').trim().slice(0, 20)
      : (real.photographer || '');
    let shootingDate = real.shooting_date || '';
    if (hasDate) {
      const sd = String(ctx.args.shooting_date || '').trim();
      if (sd && !/^\d{4}-\d{2}-\d{2}$/.test(sd)) return 'invalid shooting_date';
      shootingDate = sd;
    }
    const pherChanged = hasPher && photographer !== (real.photographer || '');
    const dateChanged = hasDate && shootingDate !== (real.shooting_date || '');
    if (!pherChanged && !dateChanged) {
      return "same";
    }
    const photoUpdate = {};
    if (pherChanged) photoUpdate.photographer = photographer;
    if (dateChanged) photoUpdate.shooting_date = shootingDate;
    if (pherChanged && real.photo_compressed && real.photo_id != 'deleted') {
      // 换摄影师后原压缩图作废（压缩图可能带摄影师水印），清空等待重新生成
      var photoIDs = [real.photo_compressed];
      if (real.photo_compressed_id) {
        photoIDs.push(real.photo_compressed_id);
        await deleteFilesHandler(createInternalCtx(ctx, {
          photoIDs: photoIDs
        }));
      } else {
        await deleteCosFilesHandler(createInternalCtx(ctx, {
          photoUrls: photoIDs
        }));
      }
      photoUpdate.photo_compressed = '';
      photoUpdate.photo_compressed_id = '';
    }
    await ctx.cloud.db.collection('photo').updateOne({
      _id: real._id
    }, {
      $set: photoUpdate
    });
  } else if (opType == 'transfer') {
    // 转移照片到另一只猫
    const real = await loadPhoto(photo)
    if (!real) return 'photo not found'
    const target_cat_id = ctx.args.target_cat_id;
    if (!target_cat_id) {
      return "empty target_cat_id";
    }
    if (real.cat_id === target_cat_id) {
      return "same cat";
    }

    // 校验目标猫存在
    const { result: targetCat } = await ctx.cloud.db.collection('cat').findOne({
      _id: target_cat_id
    });
    if (!targetCat || targetCat.deleted === 1) {
      return "target cat not found";
    }

    const source_cat_id = real.cat_id;
    await ctx.cloud.db.collection('photo').updateOne({
      _id: real._id
    }, {
      $set: {
        cat_id: target_cat_id,
        manager: ctx.args.openid
      }
    });

    // 重新计算两只猫的精选照片数量
    await recountBestPhotos(source_cat_id);
    await recountBestPhotos(target_cat_id);

    // 更新目标猫的最新照片时间
    await updateMphoto(target_cat_id);
    // 照片换归属后原猫的 photo_count_total / like_count 也会漂移，刷新 mphoto 触发重算
    await refreshMphotoForCount(source_cat_id);
  } else if (opType == 'setProcess') {
    // 修改数据库中记录的压缩图 URL
    const real = await loadPhoto(photo)
    if (!real) return 'photo not found'
    const compressed = ctx.args.compressed;
    const compressedId = ctx.args.compressedId;
    await ctx.cloud.db.collection('photo').updateOne({
      _id: real._id
    }, {
      $set: {
        photo_compressed: compressed,
        photo_compressed_id: compressedId,
      }
    });
  } else {
    return "Unknown type";
  }

  // 成功：显式返回统一契约。
  // 历史上这里什么都不返回（undefined），而前端 checkPhotos 用 `res.result !== true`
  // 判定成功 → 成功全被判成失败，照片其实已写库却留在待审列表里，
  // 表现为「点了批量审核没反应、照片一张都不消失」。老前端对 undefined 宽容，不受影响。
  return { ok: true, result: true, msg: 'ok' };
}
