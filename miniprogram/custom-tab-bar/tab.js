module.exports = {
  genealogy: {
    "pagePath": "pages/genealogy/genealogy",
    "iconPath": "/pages/public/images/tabs/default/home.png",
    "selectedIconPath": "/pages/public/images/tabs/active/home.png",
    "text": "猫谱"
  },
  followFeed: {
    "pagePath": "pages/followFeed/followFeed",
    "iconPath": "/pages/public/images/tabs/default/friends.png",
    "selectedIconPath": "/pages/public/images/tabs/active/friends.png",
    "text": "喵友圈"
  },
  leaderboard: {
    "pagePath": "pages/leaderboard/leaderboard",
    "iconPath": "/pages/public/images/tabs/default/ranking.png",
    "selectedIconPath": "/pages/public/images/tabs/active/ranking.png",
    "text": "榜单"
  },
  info: {
    "pagePath": "pages/info/info",
    "iconPath": "/pages/public/images/tabs/default/about.png",
    "selectedIconPath": "/pages/public/images/tabs/active/about.png",
    "text": "关于"
  }
  // 猫片不再是底部 tab：入口已挪到「关于」页，走 navigateTo 打开展示墙
}
