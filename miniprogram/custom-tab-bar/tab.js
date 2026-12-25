module.exports = {
  genealogy: {
    "pagePath": "pages/genealogy/genealogy",
    "iconPath": "/pages/public/images/tabs/default/cat.png",
    "selectedIconPath": "/pages/public/images/tabs/active/cat.png",
    "text": "猫谱"
  },
  followFeed: {
    "pagePath": "pages/followFeed/followFeed",
    "iconPath": "/pages/public/images/tabs/default/recog.png",
    "selectedIconPath": "/pages/public/images/tabs/active/recog.png",
    "text": "喵友圈"
  },
  leaderboard: {
    "pagePath": "pages/leaderboard/leaderboard",
    "iconPath": "/pages/public/images/tabs/default/org.png",
    "selectedIconPath": "/pages/public/images/tabs/active/org.png",
    "text": "榜单"
  },
  info: {
    "pagePath": "pages/info/info",
    "iconPath": "/pages/public/images/tabs/default/info.png",
    "selectedIconPath": "/pages/public/images/tabs/active/info.png",
    "text": "关于"
  }
  // 猫片不再是底部 tab：入口已挪到「关于」页，走 navigateTo 打开展示墙
}
