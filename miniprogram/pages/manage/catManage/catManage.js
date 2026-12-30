import { checkAuth } from "../../../utils/user";
import { getAvatar, getCatItem } from "../../../utils/cat";
import { regReplace } from "../../../utils/utils";
import config from "../../../config";
const app = getApp();
Page({
  /**
   * 页面的初始数据
   */
  data: {
    auth: false,
    selectedCat: null, // 当前选中的猫咪
    showSearchResults: false, // 是否显示搜索结果
    searchKeyword: '', // 搜索关键词
    searchResults: [], // 搜索结果列表
    catInfoTab: null, // 信息编辑组件实例
    isNewMode: false, // 新增模式标志
    hasShownInfoModal: false, // 是否已显示过添加猫咪的提示框

    text_cfg: config.text, // 文本配置
  },

  /**
   * 生命周期函数--监听页面加载
   */
  async onLoad(options) {
    // 检查用户权限
    if (await checkAuth(this, 2)) {
      this.setData({
        auth: true,
        catInfoTab: this.selectComponent('#catInfoTab')
      });

      // 加载对应猫
      if (options.cat_id) {
        this.getCatById(options.cat_id);
      }
    }
  },

  /**
   * 触底加载
   */
  async onReachBottom() {
    if (!this.data.auth) return;
    const infoTab = this.selectComponent('#catInfoTab');
    if (infoTab) await infoTab.loadMorePhotos();
  },

  /**
   * 搜索输入事件
   */
  onSearchInput(e) {
    this.setData({
      searchKeyword: e.detail.value
    });
    // 清除输入框时隐藏搜索结果
    if (!e.detail.value.trim()) {
      this.setData({
        showSearchResults: false
      });
    }
  },

  /**
   * 搜索猫咪
   */
  async searchCat() {
    const raw = this.data.searchKeyword.trim();
    if (!raw) {
      return;
    }
    // 用户输入直接当正则会报「无效的正则表达式」；转义元字符并限长，避免长串拖慢查询
    const keyword = regReplace(raw.slice(0, 30));

    try {
      wx.showLoading({ title: '搜索中...' });
      // 搜索名称或昵称，排除已删除的猫咪
      const { result } = await app.cloud.db.collection('cat').find({
        $or: [
          { name: { $regex: keyword} },
          { nickname: { $regex: keyword} },
        ],
        deleted: { $ne: 1 }
      }, { limit: 10 });

      // 头像并行获取，避免逐张 await 串行等待
      const cats = await Promise.all((result || []).map(async cat => ({
        ...cat,
        avatar: await getAvatar(cat._id)
      })));

      this.setData({
        searchResults: cats,
        showSearchResults: true
      });

      wx.hideLoading();
    } catch (error) {
      console.error("搜索猫咪失败:", error);
      wx.hideLoading();
      wx.showToast({
        title: '搜索失败',
        icon: 'none'
      });
    }
  },

  /**
   * 选择搜索结果
   */
  selectCat(e) {
    const catId = e.currentTarget.dataset.id;
    console.log('选中猫咪ID:', catId);
    this.getCatById(catId);
    this.setData({
      showSearchResults: false,
      searchKeyword: '',
      hasShownInfoModal: false // 重置弹窗标志，以便下次未选猫时能够再次弹出
    });
  },

  /**
   * 生命周期函数--监听页面显示
   */
  onShow() {
    // 如果有选中的猫咪，刷新数据
    if (this.data.selectedCat) {
      this.getCatById(this.data.selectedCat._id);
    }
  },

  /**
   * 通过ID获取猫咪信息
   */
  async getCatById(catId, options) {
    if (!catId) return;

    try {
      wx.showLoading({ title: '加载中...' });
      console.log('正在获取猫咪信息, ID:', catId);

      // 获取猫咪基本信息和头像
      const cat = await getCatItem(catId, options);
      cat.avatar = await getAvatar(cat._id);

      console.log('获取到猫咪信息:', cat);

      this.setData({
        selectedCat: cat,
        isNewMode: false // 重置新建模式
      });

      console.log('selectedCat已更新:', this.data.selectedCat);

      // 确保catInfoTab加载最新的猫咪信息（渲染完成后再取组件，不靠固定延时）
      wx.nextTick(() => {
        const catInfoTab = this.selectComponent('#catInfoTab');
        if (catInfoTab) {
          console.log('调用catInfoTab.loadCat，catId:', catId);
          try {
            // 先初始化必要属性
            catInfoTab.setData({
              selectedCat: cat
            });
            // 调用loadCat
            catInfoTab.loadCat(catId);
          } catch (error) {
            console.error('调用catInfoTab.loadCat出错:', error);
          }
        }
      });
      wx.hideLoading();
    } catch (error) {
      console.error("加载猫咪信息失败:", error);
      wx.hideLoading();
      wx.showToast({
        title: '加载猫咪信息失败',
        icon: 'none'
      });
    }
  },

  // 跳转到猫猫主页
  navigateToCat(e) {
    const cat = e.currentTarget.dataset.cat;
    wx.navigateTo({
      url: `/pages/genealogy/detailCat/detailCat?cat_id=${cat._id}`
    });
  },

  // 添加关系
  handleAddRelation() {
    if (!this.data.selectedCat) return;
    const relationTab = this.selectComponent('#relationTab');
    if (relationTab) relationTab.addRelation();
  },

  // 添加医疗记录
  handleAddMedical() {
    if (!this.data.selectedCat) return;
    const medicalRecords = this.selectComponent('#medicalRecords');
    if (medicalRecords) medicalRecords.addRecord();
  },

  // 新建猫咪
  handleCreateNewCat() {
    // 先设置新建模式状态
    this.setData({
      isNewMode: true
    });
    const infoTab = this.selectComponent('#catInfoTab');
    if (infoTab) {
      infoTab.createNewCat();
      this.setData({
        catInfoTab: infoTab
      });
    } else {
      console.log('未找到catInfoTab组件');
    }
  },

  // 保存猫咪信息
  handleSaveCat() {
    const infoTab = this.selectComponent('#catInfoTab');
    if (infoTab) {
      infoTab.saveCat();
    }
  },

  // 创建新猫成功
  onCatCreated(e) {
    const catId = e.detail.catId;
    if (catId) {
      this.getCatById(catId);
      wx.showToast({
        title: '创建成功',
        icon: 'success'
      });
    }
  },

  // 更新信息
  onCatUpdated(e) {
    const catId = e.detail.catId;
    if (catId && this.data.selectedCat) {
      this.getCatById(catId);
      wx.showToast({
        title: '更新成功',
        icon: 'success'
      });
    }
  },

  onMedicalRecordsChanged() {
    if (this.data.selectedCat) {
      this.getCatById(this.data.selectedCat._id, { nocache: true });
    }
  },

  // 信息选项卡模式变化
  onInfoTabModeChange(e) {
    const isNewCat = e.detail.isNewCat;
    this.setData({
      isNewMode: isNewCat
    });
  },

  // 浮动按钮：已选猫或新建中 → 保存；否则 → 新建猫
  handleActionButtonClick() {
    if (this.data.selectedCat || this.data.isNewMode) {
      this.handleSaveCat();
    } else {
      this.handleCreateNewCat();
    }
  },

})
