// *** 修改指引 *** //
// 只修改双引号内部的文字，不要修改没有双引号包裹的文字，否则会导致程序出错！
// 不要删除设置项，例如识猫页，删除会导致编译出错！
// 修改时频繁保存、频繁编译，发现改错了立马撤销


module.exports = {
  // 版本号
  app_version: "v5.2.48",
  // 小程序appid
  app_id: "wx5d52c6c8f098ed5e",

  // 云环境参数，实际值放在 gitignore 掉的 appSecret.js 里
  alipay_cloud: (() => { try { return require('./appSecret').alipay_cloud || {}; } catch(e) { return {}; } })(),
  use_private_tencent_cos: true,
  // 缩略图走「公开读 + 图片处理参数」的快捷路径，不逐张调云函数签名。
  // 实测该桶 catimg/ 前缀匿名 GET 返回 200，且 imageMogr2 可用（同一张 506KB → 71KB）。
  // 只影响显式传了 { thumb } 的调用，其余地方仍走原来的签名链路。
  // 哪天桶关了公开读、缩略图全变灰，把这里改成 false 就退回原样。
  cos_thumb_public_read: true,
  // 图片选择数量限制
  chooseMediaCount: 20,

  // 科普页图片
  science_imgs: [
    `https://cos.ap-guangzhou.myqcloud.com/maopu-1258113633/系统/科普1.png`,
    `https://cos.ap-guangzhou.myqcloud.com/maopu-1258113633/系统/科普2.png`,
    `https://cos.ap-guangzhou.myqcloud.com/maopu-1258113633/系统/科普3.png`,
    `https://cos.ap-guangzhou.myqcloud.com/maopu-1258113633/系统/科普4.png`,
    `https://cos.ap-guangzhou.myqcloud.com/maopu-1258113633/系统/科普5.png`
  ],

  // 赞赏码图片
  reward_img: `https://cos.ap-guangzhou.myqcloud.com/maopu-1258113633/系统/赞赏码.jpg`,
  // 新猫问卷图片
  feedback_wj_img: `https://cos.ap-guangzhou.myqcloud.com/maopu-1258113633/系统/新猫问卷.png`,
  // 小程序菊花码图片
  // 小程序菊花码（关于页点 logo 弹出）。原来是 COS 上的「笃行猫谱」那张，换成火大猫谱自己的：
  // 图在 readme/maopu_huoda.png，已复制进代码包。改成 URL 也能用（signCosUrl 会放过非 COS 链接）
  mpcode_img: "/pages/public/images/info/mpcode.jpg",

  // 徽章排行榜的数量榜logo
  badge_rank_count_img: `https://cos.ap-guangzhou.myqcloud.com/maopu-1258113633/系统/badge_rank_count.png`,
  // 徽章排行榜的价值榜logo
  badge_rank_score_img: `https://cos.ap-guangzhou.myqcloud.com/maopu-1258113633/系统/badge_rank_score.png`,

  // 猫猫领养状态字符串，对应数据库cat.adopt中的数字下标
  cat_status_adopt: ["未领养", "已领养", "寻找领养中"],
  // 首页漂浮的领养Logo对应的状态
  cat_status_adopt_target: "寻找领养中",

  // 各种文字内容
  text: {
    // 小程序名
    app_name: "火大猫谱",
    // 首页，pages/genealogy/genealogy
    genealogy: {
      share_tip: "发现身边校园猫咪",
      search_tip: "搜索猫猫名字或昵称",
      filter_tip: "点此可以排序及筛选",
      new_photo_tip: "新照片",
      no_photo_tip: "暂无封面照片...",
      photo_by_tip: "Photo by ",
      photo_by_unknow_tip: "匿名猫友",
      photo_loading_tip: "加载照片ing",
      to_star_tip: "返回喵星",
      traits_empty_tip: "暂未记录性格特点",
      missing_tip:"已失踪",
      adopt_btn: "只小猫",
    },
    // 关于页，pages/info/info
    info: {
      share_tip: "关于",
      slogan: "猫咪不提供服务，它只提供它本身。",
    },
    // 猫猫详情页，pages/genealogy/detailCat/detailCat
    detail_cat: {
      bottom_text_loading: "LOADING...",
      bottom_text_end: "- THE END -",
      popularity_tip: "热力值 = 人气值 + 照片/精选/留言/点赞得分，越久没新照片得分越少",
      comment_tip: "猫猫便利贴数",
      button_feedback: "反馈猫猫信息",
      label_nickname: "昵称",
      label_location: "常驻地",
      label_birthday: "生日",
      // 最初发现者昵称：只有新猫上报时同意公开（cat.finder 非空）才显示
      label_finder: "最初发现者",
      label_father: "爸爸",
      label_mother: "妈妈",
      label_friend: "好友",
      label_character: "性格及特点",
      label_tutorial: "撸猫指南",
      label_rating: "猫友评分",
      label_tutorial_empty: "暂时还没有",
      label_characteristics_empty: "暂时还没有",
      label_comment_board: "便利贴墙",
      sterilized_true: "已绝育",
      sterilized_false: "待绝育",
      slogan1: "它们的点点滴滴，由你来记录",
      slogan2: "扫右方小程序码了解更多~",
    },
    // 提交反馈页，pages/genealogy/feedbackDetail/feedbackDetail
    feedback_detail: {
      feedback_title: "反馈",
      feedback_tip: "猫猫信息纠错、照片归属权、功能改进等~",
      input_length_tip: "字数",
      contract_title: "其他信息",
      contract_tip: "（选填）",
      submit_button: "提交反馈",
      submit_tip: "*反馈仅后台工作人员可见",
    },
    // 提交便利贴页，pages/genealogy/commentBoard/commentBoard
    comment_board: {
      ban_tip: "如有误封请在\"关于-信息反馈\"中反馈~",
      auth_tip: "请先设置头像昵称~",
      comment_tip: "给猫咪留张便利贴吧~"
    },
    // 添加照片，pages/genealogy/addPhoto/addPhoto
    add_photo: {
      auth_tip: "设置头像昵称后上传~",
      uploading_tip: "正在上传...",
      success_tip_title: "上传成功！",
      success_tip_content: "审核后就会展示出来啦",
      unfinished_tip_title: "提示",
      unfinished_tip_content: "填写信息后再上传哦！",
    },
    // 赞赏文案（原赞赏页已移除，保留文案备用）
    reward: {
      share_tip: "投喂罐头",
      ad_success_tip: "多谢喵(ฅ'ω'ฅ)!",
      ad_fail_tip: "没播完喵...",
      reward_tip_title: "投喂罐头",
      reward_tip: "您的投喂及广告收入将用作猫猫救助，每月的收支都会在“笃行志愿服务队”公众号进行公开，感谢您对中大流浪猫的帮助与支持！\n喵(^･ｪ･^)",
      reward_count_tip: "* 每月统计一次，在公众号公示，多谢晒（鞠躬）",
      reward_title: "爱心捐款",
    },
    // 排行页，pages/info/photoRank/photoRank
    photo_rank: {
      share_tip: "拍照月榜",
      auth_tip_title: "请授权查看自己的排名",
      auth_tip: "点击授权",
      count_tip: "* 定期自动更新"
    },
    // 反馈页，pages/info/feedback/feedback
    feedback: {
      share_tip: "信息反馈",
      feedback_tip_title: "留下反馈",
      feedback_tip: "每一条反馈我们都会认真看滴",
      new_cat_tip_title: "新的猫猫",
      new_cat_tip: "提交猫谱中没有的猫猫信息，给猫猫上户口~",
      contract_tip_title: "更多联系",
      contract_tip: "有关猫猫信息添加、小程序的建议、照片维权、猫猫领养咨询等事项，请关注笃行志愿服务队公众号后留言，或邮件：dxzyfwd@163.com",
    },
    // 开发团队文案（合并进版本记录页 pages/info/versionLog/versionLog）
    dev_team: {
      share_tip: "开发团队",
      team: "非常欢迎新朋友加入设计开发哇~！",
    },
    // 版本记录页，pages/info/versionLog/versionLog
    version_log: {
      share_tip: "版本记录",
    },
    // 识猫页，pages/recognize/recognize
    recognize: {
      share_tip: "拍照识猫",
      // 自绘导航栏：英文小标题 + 大标题，和喵友圈/猫抓板同一套
      nav_kicker: "CAT SCANNER",
      page_title: "拍照识猫",
      select_tip: "你可以从相册选择猫猫照片\n或点击下方启用相机权限后直接拍照\n",
      select_btn: "启用相机权限",
      reselect_btn: "重新选图",
      no_cat_tip: "照片里好像没有猫猫",
      multi_cat_tip: "点击对应方框可以更改想识别的猫猫",
      no_cat_rec_tip: "看起来，整张照片更像...",
      single_cat_rec_tip: "看起来，这张照片里的猫猫更像...",
      multi_cat_rec_tip: "看起来，黄色框框中的猫猫更像...",
      bottom_tip: "*目前仅拥有十张以上靓照（清晰正面、仅含一只）的猫猫才能被认到哦！多多上传帮忙改进识别效果吧~",
      ad_tip: "识别累了，帮忙点下广告喵（揉眼睛 ( '-ωก̀ )",
      // 以下为 MeowID 识猫接入新增文案
      no_config_tip: "识猫功能还没配置好，去管理后台→识猫页设置填 MeowID 的 ID 和 Key",
      camera_auth_tip: "还没拿到相机权限，先开启一下试试",
      photo_fail_tip: "拍照没成功，换「从相册选择」试试",
      compress_fail_tip: "这张照片处理失败了，换一张再试",
      unrecognized_tip: "这张照片里的猫猫还没录入猫谱，或者角度太刁钻啦",
      // 结果下方的兜底出口：识别不对就带着这张照片去填新猫表
      report_new_tip: "都不是？上报新喵 🐱",
      report_card_tip: "都不像？可能还没进谱，上报后管理员会建档",
      reshoot_btn: "重新拍一张",
      // 识别中的分阶段提示：按真实阶段换文案，不编「比对到第几只」百分比
      scan_compress_tip: "正在处理照片…",
      scan_compare_tip: "正在比对猫猫…",
      scan_check_tip: "正在猫谱里核对…",
      project_mismatch_tip: "项目 ID 和 API Key 对不上，请检查后台设置",
      key_invalid_tip: "API Key 无效，请检查后台设置",
      key_expired_tip: "API Key 已失效或权限不足",
      too_large_tip: "照片太大啦，换一张试试",
      rate_limit_tip: "识别太频繁啦，歇一会儿再试",
      network_tip: "网络不太好，稍后再试试",
    },
    // 科普文案（科普页实际在 pages/news/sciDetail）
    science: {
      share_tip: "科普",
    },
    // 精选，pages/leaderboard/leaderboard
    leaderboard: {
      share_tip: "榜单",
    },
    // 猫乐园小游戏，pages/game/*（猫乐园入口 pages/joy/joy）
    game: {
      guess_sub: "看照片，认出这是哪只校园猫",
      guess_tip: "这是哪只校园猫咪？",
      share_cat_default: "校园猫猫",
      // 猫乐园首页的小游戏卡片说明
      desc_guess: "看照片认出校园猫",
      desc_puzzle: "交换碎片拼回原样",
      desc_memory: "翻牌找出同一只猫",
      desc_merge: "同级相遇合成更高",
      desc_detective: "每日一题推理找猫",
      desc_eagleEye: "换个角度，还认得它吗？",
    },
    // 特邀用户，pages/inviteUser/inviteUser
    inviteUser: {
      share_tip: "该分享无法激活特邀哦",
      share_title: "[6小时内] 点击成为特邀用户~",
      default_tip: "哦吼，这里空空如也，去首页看看猫猫吧~",
      invite_tip: "猫猫正在检查邀请函...",
      manager_tip: "分享至聊天，普通用户点击后将成为特邀，邀请有效期6小时~",
      expired_title: "出问题",
      success_title: "完成",
      expired_tip: "邀请链接已过期...请联系管理员~",
      already_tip: "你已经是特邀用户啦~",
      success_tip: "`已成为特邀用户~",
    },
  }
}