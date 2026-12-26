import { text as text_cfg } from "../../../config";
import { checkUpdate, markSeen, formatMoment } from "../../../utils/version";

const share_text = text_cfg.app_name + ' - ' + text_cfg.version_log.share_tip;

Page({
  data: {
    text_cfg: text_cfg,
    github_link: "https://sysucats.com",
    // 线上最新版本，拿不到就留空（整行不显示）
    online_version: "",
    online_time: "",
    update_log: [
      {
        version: "v5.2.35",
        content: [
          "喵友圈去掉「可能也想关注」横滑推荐条"
        ],
        time: "2026/12/26"
      }, {
        version: "v5.2.34",
        content: [
          "喵友圈去掉「动态 / 公告」切换条，只保留动态流",
          "猫咪公告入口改为独立公告页（猫抓板，带返回按钮）；旧链接自动跳转"
        ],
        time: "2026/12/26"
      }, {
        version: "v5.2.33",
        content: [
          "喵友圈顶部四个入口块修正为两列两行（此前被纵向容器收缩成一列）"
        ],
        time: "2026/12/26"
      }, {
        version: "v5.2.32",
        content: [
          "喵友圈顶部新增四个入口块：猫咪公告（猫抓板）、猫咪课堂（猫猫科普）、猫咪乐园/猫友招募（即将上线）"
        ],
        time: "2026/12/26"
      }, {
        version: "v5.2.31",
        content: [
          "关于页「更多服务」：开发团队副标题改为显示当前版本号（自动跟随 app_version 更新）"
        ],
        time: "2026/12/26"
      }, {
        version: "v5.2.30",
        content: [
          "关于页「更多服务」：信息反馈副标题改为「联系作者」，开发团队副标题改为「版本号」"
        ],
        time: "2026/12/26"
      }, {
        version: "v5.2.29",
        content: [
          "关于页：上报新猫从「更多服务」移到个人信息卡片下方，与新的「猫咪乐园」按钮占一排（猫咪乐园即将上线）"
        ],
        time: "2026/12/25"
      }, {
        version: "v5.2.28",
        content: [
          "开发团队页：去掉上游版本状态签（上游有新版/最新）与红色提示文字，只保留上游版本号与发布时间"
        ],
        time: "2026/12/25"
      }, {
        version: "v5.2.27",
        content: [
          "修复首页加载卡在加载中或只显示一只猫：修正设置与用户模块过早获取小程序实例的时机"
        ],
        time: "2026/12/25"
      }, {
        version: "v5.2.26",
        content: [
          "审核模式覆盖整页入口：功能关闭时整页对所有人隐藏，从分享或路径直达会回到首页",
          "底栏展示与页面访问守卫共用同一份可见性判定，关于页始终保留",
          "登录请求放宽首次超时，改善冷启动偶发登录失败"
        ],
        time: "2026/12/25"
      }, {
        version: "v5.2.25",
        content: [
          "修复新猫上报的照片不显示在相册：缺拍摄日期时按收录时间归组，建档时补兜底日期"
        ],
        time: "2026/12/25"
      }, {
        version: "v5.2.24",
        content: [
          "首页卡片：修正计数行与照片底部的对齐（去掉文字行盒留白）"
        ],
        time: "2026/12/25"
      }, {
        version: "v5.2.23",
        content: [
          "首页卡片：除名字外文字整体放大一号，计数行贴底与照片底部对齐"
        ],
        time: "2026/12/25"
      }, {
        version: "v5.2.22",
        content: [
          "首页卡片：性格描述改为最多显示两行"
        ],
        time: "2026/12/25"
      }, {
        version: "v5.2.21",
        content: [
          "首页卡片：状态标签移到花色后面，与名字同一行"
        ],
        time: "2026/12/25"
      }, {
        version: "v5.2.20",
        content: [
          "首页卡片：去掉上传照片/便利贴墙按钮，换回照片/点赞/便利贴计数；花色标签移到性别后面"
        ],
        time: "2026/12/25"
      }, {
        version: "v5.2.19",
        content: [
          "友邻校园独立成页：关于页「更多服务 → 友邻校园」点击进入新页面，展示其他高校猫谱卡片（下拉可刷新）"
        ],
        time: "2026/12/25"
      }, {
        version: "v5.2.18",
        content: [
          "居民簿卡片改版：状态/花色/常驻地/性格/热度分层展示，底部「上传照片」「便利贴墙」直达（功能关闭时自动隐藏）"
        ],
        time: "2026/12/25"
      }, {
        version: "v5.2.17",
        content: [
          "关于页：友情链接区块更名「友邻校园」；开发团队改为打开团队与版本记录页"
        ],
        time: "2026/12/25"
      }, {
        version: "v5.2.16",
        content: [
          "关于页：去掉 slogan 下的数据统计与「我的拾光」；「更多服务」改为 上报新猫 / 数据看板 / 友邻校园 / 信息反馈（客服会话）/ 开发团队"
        ],
        time: "2026/12/25"
      }, {
        version: "v5.2.15",
        content: [
          "关于页：「更多服务」补回「建议作者」微信客服入口，原关于页功能入口全部保留"
        ],
        time: "2026/12/25"
      }, {
        version: "v5.2.14",
        content: [
          "关于页：新增「我的拾光」六宫格入口与「更多服务」列表，原入口卡片并入其中"
        ],
        time: "2026/12/25"
      }, {
        version: "v5.2.13",
        content: [
          "关于页：数据看板下方新增「我的」卡片——头像昵称、个人主页入口、我的关注/上传照片/我的留言"
        ],
        time: "2026/12/25"
      }, {
        version: "v5.2.12",
        content: [
          "底部导航：整组改为靠左，拍照识猫圆钮移到最左侧",
          "底部导航：滚动收起时胶囊向左侧收缩"
        ],
        time: "2026/12/25"
      }, {
        version: "v5.2.11",
        content: [
          "新猫上报页：「给管理员的话」移到页面最后，猫友评分顺延为 06"
        ],
        time: "2026/12/25"
      }, {
        version: "v5.2.10",
        content: [
          "新猫上报页：重排信息结构，统一 01～07 编号与必填/选填标注",
          "原「还有什么特征」改为「特征补充」，避免与性格表现、明显特征标签重复"
        ],
        time: "2026/12/25"
      }, {
        version: "v5.2.9",
        content: [
          "新猫上报页：新增「05 补充信息」——给管理员的话、联系方式、协助补充意愿",
          "同意公开发现者昵称时，猫猫详情页展示「最初发现者」"
        ],
        time: "2026/12/25"
      }, {
        version: "v5.2.8",
        content: [
          "新猫上报页：新增「04 性格与行为」多选标签（性格表现 / 明显特征）",
          "猫猫详情页：展示性格与行为标签"
        ],
        time: "2026/12/25"
      }, {
        version: "v5.2.7",
        content: [
          "新猫上报页：状态标签只保留「已绝育 / 寻找领养中 / 已领养」，不选即默认普通在校猫"
        ],
        time: "2026/12/25"
      }, {
        version: "v5.2.6",
        content: [
          "新猫上报页：领养/绝育状态合并到同一「状态」区块，标签点选"
        ],
        time: "2026/12/25"
      }, {
        version: "v5.2.5",
        content: [
          "新猫上报页：领养状态、绝育状态改为标签点选"
        ],
        time: "2026/12/25"
      }, {
        version: "v5.2.4",
        content: [
          "新猫上报页：新增顶部引导卡与居民照片区样式",
          "新猫上报：最多 6 张照片，支持调整顺序，可填写拍摄日期"
        ],
        time: "2026/12/25"
      }, {
        version: "v5.2.3",
        content: [
          "猫猫列表：热度去掉底色并放大字号"
        ],
        time: "2026/12/25"
      }, {
        version: "v5.2.2",
        content: [
          "猫猫列表：热度角标移至卡片右上角，与名字同行对齐"
        ],
        time: "2026/12/25"
      }, {
        version: "v5.2.1",
        content: [
          "猫猫列表：仅去喵星的猫置灰，失踪猫恢复正常显示"
        ],
        time: "2026/12/25"
      }, {
        version: "v5.2.0",
        content: [
          "完善审核模式功能",
          "徽章概率支持灵活配置",
          "优化家谱加载容错，统一列表点击态",
          "首页新增「已失踪」角标",
          "加强徽章领取与权限校验"
        ],
        time: "2026/12/25"
      }, {
        version: "v5.0.0",
        content: [
          "后端迁移到支付宝云，云函数与数据库访问层重写",
          "猫谱宇宙启动，友链功能升级"
        ],
        time: "2026/12/09"
      }, {
        version: "v4.0.0",
        content: [
          "数据层改为JSON+COS静态分发，去掉云开发依赖",
          "新增拍照识猫"
        ],
        time: "2026/11/04"
      }, {
        version: "v3.1.0",
        content: [
          "整合EMAS函数，节省部署费用",
          "提升性能"
        ],
        time: "2026/6/27"
      }, {
        version: "v3.0.0",
        content: [
          "迁移到EMAS",
          "新增喵ID海报生成功能",
          "新增关注猫猫功能",
          "新增管理员数据看板",
          "更新个人主页",
          "修复部分BUG"
        ],
        time: "2025/10/6"
      }, {
        version: "v2.2.2",
        content: [
          "修复评分bug"
        ],
        time: "2024/5/23"
      }, {
        version: "v2.2.1",
        content: [
          "修复猫猫部分UI问题",
          "修复重复评分bug"
        ],
        time: "2024/5/22"
      }, {
        version: "v2.2.0",
        content: [
          "新增猫猫评分",
          "修改关于页统计数和文档链接",
          "优化首页白屏提示",
          "优化徽章榜单的统计效率",
          "优化图像处理功能"
        ],
        time: "2024/5/22"
      }, {
        version: "v2.1.1",
        content: [
          "修复点赞榜单"
        ],
        time: "2023/7/25"
      }, {
        version: "v2.1.0",
        content: [
          "徽章系统上线啦~",
          "新增徽章兑换码系统&徽章赠送记录",
          "修改精选Tab为榜单",
          "修改留言板为便利贴墙",
          "修复科普页图片等问题",
          "修复关于页数字不显示的问题",
          "修复首页空白问题"
        ],
        time: "2023/7/24"
      }, {
        version: "v2.0.2",
        content: [
          "首页添加Tips"
        ],
        time: "2023/7/20"
      }, {
        version: "v2.0.1",
        content: [
          "主题色调改为绿色"
        ],
        time: "2023/7/14"
      }, {
        version: "v2.0.0",
        content: [
          "小程序重新部署上线啦"
        ],
        time: "2023/7/13"
      }
    ]
  },

  onLoad: async function (options) {
    let res = null;
    try {
      res = await checkUpdate();
    } catch (e) {
      // 拿不到版本信息就只显示更新日志，不影响别的
    }
    if (!res) return;

    this.setData({
      online_version: (res.online && res.online.version) || "",
      online_time: formatMoment(res.onlineAt),
    });
    // 提示已经摆在眼前了，关于页那个红点收掉；再发新版会重新点起来
    if (res.hasUpdate && res.online) markSeen(res.online.version);
  },

  onShareAppMessage: function () {
    return {
      title: share_text
    }
  },

  copyWechat: function () {
    wx.setClipboardData({
      data: "Pao_Leo",
    });
  },

  copyOpenSourceLink: function () {
    wx.setClipboardData({
      data: this.data.github_link,
    });
  }
})
