const { createInternalCtx, maskOpenid } = require('./_helper.js')
const { toPyInitials } = require('./_pinyin.js')
const isManagerHandler = require('./isManager.js')
// 猫名查重：与用户申请（curdOp）、审批建档（newCatOp）共用一套判定
const { checkCatName, normName } = require('./_catName.js')
// 性格/特征标签清洗：与提交端（curdOp）、建档端（newCatOp）同一份白名单
const { cleanPersonality, cleanFeatures } = require('./_applyClean.js')

module.exports = async (ctx) => {


  // 检查是否为管理员，删除操作需要最高权限(99)
  const is_manager = await isManagerHandler(createInternalCtx(ctx, {
    openid: ctx.args.openid,
    req: ctx.args.action === 'delete' ? 99 : 2
  }))
  if (!is_manager) {
    return {
      msg: 'not a manager',
      result: false
    };
  }

  var cat = ctx.args.cat;
  const cat_id = ctx.args.cat_id;
  // 必须写 Date 对象：库里 create_time / update_time / adopt_time 等
  // 全是 date 类型（迁移时转换过），写成 ISO 字符串会让 {$date} 范围查询漏掉这条记录
  const currentTime = new Date();
  const db = ctx.cloud.db;
  
  // 新建猫时必须传 name，更新时 name 可选
  const isNewCat = !cat_id;
  if (isNewCat) {
    if (cat === null || cat === undefined || cat.name === null || cat.name === undefined) {
      return {
        msg: '新建猫时name字段不能为空',
        result: false
      };
    }
    const trimmedName = cat.name.replace(/[\s\u3000]/g, '');
    if (trimmedName === '') {
      return {
        msg: 'name字段不能仅包含空格字符（包括全角空格和半角空格）',
        result: false
      };
    }
  }

  // 性格 / 特征 / 活动地点：管理端表单与「添加新猫」是同一套字段，写入前用同一份规则清洗
  if (cat && typeof cat === 'object') {
    if (cat.personality !== undefined) cat.personality = cleanPersonality(cat.personality);
    if (cat.features !== undefined) cat.features = cleanFeatures(cat.features);
    if (cat.haunts !== undefined) {
      cat.haunts = Array.isArray(cat.haunts)
        ? cat.haunts.filter(v => typeof v === 'string' && v.trim()).slice(0, 3).map(v => v.trim().slice(0, 40))
        : [];
    }
  }

  if (cat_id) {
    // 是更新或删除操作
    
    // 处理删除操作
    if (ctx.args.action === 'delete') {
      try {
        // 检查猫是否存在
        const catRes = await db.collection('cat').find({
          _id: cat_id
        });
        if (catRes.result && catRes.result.length > 0) {
          // 执行软删除，将deleted字段设为1
          await db.collection('cat').updateOne({
            _id: cat_id
          }, {
            $set: {
              deleted: 1,
              update_time: currentTime
            }
          });
          
          // 记录删除日志
          console.log(`[删除操作] 用户 ${maskOpenid(ctx.args.openid)} 于 ${currentTime.toISOString()} 删除了猫 ${cat_id}`);
          
          return {
            msg: 'delete success',
            result: true,
            deletedCatId: cat_id
          };
        } else {
          return {
            msg: 'cat not found',
            result: false
          };
        }
      } catch (error) {
        console.error(`[删除操作失败] 猫ID: ${cat_id}, 错误: ${error.message}`);
        return {
          msg: 'delete failed',
          result: false,
          error: error.message
        };
      }
    }
    
    // 正常更新操作
    // update_time 与三个状态时间字段要落库，但只能由服务端写：先清掉客户端在 cat 里传的值，
    // 下面再按「新旧状态是否变化」由服务端重新赋值并写入。
    // deleted / create_time / popularity 已从白名单移除，客户端传了也不会落库。
    if (cat && typeof cat === 'object') {
      delete cat.update_time;
      delete cat.adopt_time;
      delete cat.missing_time;
      delete cat.deceased_time;
    }
    // oldData 提到外面：下面查重要看旧名字判断「是否真的改名」，
    // 末尾算拼音索引也要用它兜底（原来在 if 块里 const，块外引用到就是 undefined）
    let oldData = null;
    try {
      const oldCatRes = await db.collection('cat').find({
        _id: cat_id
      });
      if (oldCatRes.result && oldCatRes.result.length > 0) {
        oldData = oldCatRes.result[0];

        // 记录状态变更时间
        // 领养状态变更
        if (cat.adopt !== undefined && oldData.adopt !== cat.adopt) {
          cat.adopt_time = cat.adopt === 1 ? currentTime : null;
        }

        // 失踪状态变更
        if (cat.missing !== undefined && oldData.missing !== cat.missing) {
          cat.missing_time = cat.missing === true ? currentTime : null;
          // 人工改回「否」= 这只猫找到了：顺手清掉自动失踪的来源标记，
          // 否则下次定时任务还会按「超过半年没数据」把它重新标回去
          if (cat.missing !== true) cat.missing_auto = false;
        }

        // 返回喵星状态变更
        if (cat.to_star !== undefined && oldData.to_star !== cat.to_star) {
          cat.deceased_time = cat.to_star === true ? currentTime : null;
        }
      }
      // 记录最后更新时间
      cat.update_time = currentTime;
    } catch (error) {
      console.log("获取猫猫旧数据失败:", error);
      // 即使获取失败，也记录更新时间
      cat.update_time = currentTime;
    }

    // 改名查重：只有名字真的变了才查——只改简介/区域也扫一遍全表太亏。
    // excludeCatId 把自己排除掉，否则「不改名」时名字当然和自己相同
    if (cat.name !== undefined && cat.name !== null) {
      const oldName = oldData ? oldData.name : '';
      if (normName(cat.name) !== normName(oldName)) {
        const nameDup = await checkCatName(db, cat.name, { excludeCatId: cat_id });
        if (nameDup) return { result: false, msg: nameDup.msg };
      }
    }

    var cat_data = deepcopy(cat);
    // 拼音索引：搜索时同时匹配猫名中文与首字母（mm → 咪咪）。
    // 更新时可能只改别的字段、不带 name，所以要从旧数据兜底，否则会把已有索引清空。
    cat_data.name_py = toPyInitials(cat_data.name || (oldData && oldData.name) || '');
    return await db.collection('cat').updateOne({
      _id: cat_id
    }, {
      $set: cat_data
    });
  } else {
    // 是新猫
    // 建档查重：库里已经有同名猫就拦下，否则列表里会出现两只看起来一样的猫。
    // 用户申请那条链路在提交时已经查过（curdOp），但管理员可以直接建档，这一侧也得拦
    const nameDup = await checkCatName(db, cat.name);
    if (nameDup) return { result: false, msg: nameDup.msg };
    // 使用随机唯一编号，避免 count+查重+insert 的并发撞号与删除后复用。
    // 生产环境还应给 cat._no 建唯一索引作为最终兜底。
    cat._no = 'c' + require('crypto').randomUUID().replace(/-/g, '').slice(0, 16);
    // 添加创建时间和更新时间
    cat.create_time = currentTime;
    cat.update_time = currentTime;

    // 如果新猫就已经设置了某些状态，也记录对应时间
    cat.sterilized = false;
    cat.sterilized_time = null;
    if (cat.adopt === 1) {
      cat.adopt_time = currentTime;
    }
    if (cat.missing === true) {
      cat.missing_time = currentTime;
    }
    if (cat.to_star === true) {
      cat.deceased_time = currentTime;
    }
    // 拼音索引，与更新分支保持一致；历史猫由 backfillCounters 统一回填
    cat.name_py = toPyInitials(cat.name || '');
    // 新猫的计数从 0 开始，避免三条排序读到 undefined
    if (cat.comment_count === undefined) cat.comment_count = 0;
    if (cat.hot_score === undefined) cat.hot_score = 0;

    return await db.collection('cat').insertOne(cat);
  }

  function deepcopy(origin) {
    // not for modifying.
    // 只放业务内容字段 + 服务端维护的时间字段。
    // deleted / create_time / popularity 属于服务端维护字段：软删除只走 action==='delete' 的
    // 99 级分支，创建时间只在新建时写入，热度只由点赞/加热接口增减，不能经这里改。
    // update_time / adopt_time / missing_time / deceased_time 会先清掉客户端传值，
    // 再由上面更新分支按状态变化赋值（见 "正常更新操作" 处）。
    const copyKeys = ['area', 'campus', 'characteristics',
      'colour', 'father', 'gender', 'mother', 'name', 'nickname', 'adopt',
      'personality', 'features', 'haunts',
      'missing', 'birthday', 'habit', 'tutorial', 'relation', 'to_star',
      // 地理位置字段
      'mapMarker',
      // 时间相关字段（服务端赋值，客户端传值已在上面丢弃）
      'update_time', 'adopt_time', 'missing_time', 'deceased_time'
    ]
    var res = {};
    for (const key of copyKeys) {
      if (origin[key] !== undefined) {
        res[key] = origin[key];
      }
    }
    return res;
  }
}
