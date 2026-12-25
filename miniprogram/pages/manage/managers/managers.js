// miniprogram/pages/manage/managers.js
import { checkAuth } from "../../../utils/user";
import api from "../../../utils/cloudApi";
import { signCosUrl } from "../../../utils/common";
import { confirmDiscard } from "../../../utils/popup";

// 是否正在加载
var loading = false;
const app = getApp();
Page({

  /**
   * 页面的初始数据
   */
  data: {
    tipText: '正在鉴权...',
    tipBtn: false,
    userSearch: '',
    managerOnly: false,
    role1Only: false,
    users: [],
    manager_types: ['0 非管理员', '1 审核管理', '2 内容管理', '3 公告管理', '99 超级管理'],
    manager_descriptions: ['无管理员权限', '审核照片、删除便利贴', '修改猫猫、校区、关系、徽章', '发布公告', '管理成员、页面设置、处理图片'],
    role_types: ['游客', '特邀用户'],
    showUserEditor: false,
    editingUser: null,
    userDraft: { level: 0, role: 0 },
    userDraftDirty: false,
    savingUser: false,
  },
  /**
   * 生命周期函数--监听页面加载
   */
  onLoad: async function (options) {
    if (await checkAuth(this, 99)) {
      await this.loadUsers(true);
    }
  },

  // ========== 用户列表 ==========

  // 读取用户列表
  loadUsers: async function (reload) {
    if (loading) {
      return false;
    }
    var users = this.data.users;
    loading = true;
    wx.showLoading({
      title: '加载中...',
    });
    try {
    var userSearch = this.data.userSearch;
    var query = {};
    if (userSearch) {
      query["userInfo.nickName"] = { $regex: userSearch }
    }
    if (this.data.managerOnly) {
      query["manager"] = { $gt: 0 }
    }
    if (this.data.role1Only) {
      query["role"] = { $gt: 0 }
    }
    console.log("query", query);
    var { result: userRes } = await app.cloud.db.collection('user').find(query, { skip: users.length, limit: 10 })
    await this.signUserAvatars(userRes);
    console.log(userRes);
    wx.hideLoading();
    if (reload) {
      users = userRes;
    } else {
      if (!userRes.length) {
        wx.showToast({
          title: '加载完啦',
          icon: 'none',
        })
        loading = false;
        return;
      }
      users = users.concat(userRes);
    }
    this.setData({
      users: users
    });
    loading = false;
    } catch (e) {
      wx.showToast({ title: '用户加载失败', icon: 'none' });
    } finally {
      loading = false;
      wx.hideLoading();
    }
  },

  async signUserAvatars(users) {
    for (let i = 0; i < users.length; i++) {
      if (users[i].userInfo?.avatarUrl) {
        users[i].userInfo.avatarUrl = await signCosUrl(users[i].userInfo.avatarUrl);
      }
    }
  },

  // 滑到底部来reload
  scrollToReload: async function (e) {
    await this.loadUsers();
  },

  fSearchInput: function (e) {
    const value = e.detail.value;
    this.setData({
      userSearch: value
    });
  },

  // 搜索
  fSearch: async function (e) {
    this.data.users = [];
    await this.loadUsers(true);
  },

  // 筛选条件复选框
  async filterChange(e) {
    let filters = e.detail.value;
    this.setData({
      managerOnly: filters.indexOf('manager-only') !== -1,
      role1Only: filters.indexOf('role1-only') !== -1,
      users: [],
    });
    await this.loadUsers(true);
  },

  // ========== 用户设置更新（管理员等级 + 角色，一次更新） ==========

  openUserEditor(e) {
    const user = this.data.users[e.currentTarget.dataset.index];
    const draft = {
      level: user.manager === 99 ? this.data.manager_types.length - 1 : (user.manager || 0),
      role: user.role || 0,
    };
    this._initialUserDraft = { ...draft };
    this.setData({
      editingUser: {
        _id: user._id,
        name: user.userInfo?.nickName || '匿名用户',
        avatar: user.userInfo?.avatarUrl || '/pages/public/images/info/default_avatar.png',
      },
      userDraft: draft,
      userDraftDirty: false,
      showUserEditor: true,
    });
  },

  changeUserDraft(patch) {
    const draft = { ...this.data.userDraft, ...patch };
    this.setData({
      userDraft: draft,
      userDraftDirty: draft.level !== this._initialUserDraft.level || draft.role !== this._initialUserDraft.role,
    });
  },

  onManagerChange(e) {
    this.changeUserDraft({ level: Number(e.detail.value) });
  },

  onRoleChange(e) {
    if (this.data.savingUser) return;
    this.changeUserDraft({ role: Number(e.currentTarget.dataset.role) });
  },

  async closeUserEditor() {
    if (this.data.savingUser) return;
    if (await confirmDiscard(this, this._initialUserDraft, this.data.userDraft)) {
      this.setData({ showUserEditor: false });
    }
  },

  async updateUserSettings() {
    if (this.data.savingUser || !this.data.userDraftDirty) return;
    const { editingUser, userDraft, manager_types } = this.data;
    const manager = userDraft.level === manager_types.length - 1 ? 99 : userDraft.level;
    const role = userDraft.role;
    this.setData({ savingUser: true });
    try {
      const res = await api.curdOp({
        operation: 'update',
        collection: 'user',
        item_id: editingUser._id,
        data: { manager, role },
      });
      if (res && res.ok !== false) {
        const index = this.data.users.findIndex(user => user._id === editingUser._id);
        if (index !== -1) {
          this.setData({
            [`users[${index}].manager`]: manager,
            [`users[${index}].role`]: role,
          });
        }
        this.setData({ showUserEditor: false });
        wx.showToast({ title: '更新成功' });
      } else {
        wx.showToast({ title: '更新失败', icon: 'none' });
      }
    } catch (err) {
      console.error('更新人员设置失败:', err);
      wx.showToast({ title: '更新失败', icon: 'none' });
    } finally {
      this.setData({ savingUser: false });
    }
  },

})
