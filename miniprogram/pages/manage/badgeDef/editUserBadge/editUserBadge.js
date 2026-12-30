import { checkAuth } from '../../../../utils/user';
import { uploadFile, signCosUrl } from '../../../../utils/common';

const app = getApp();
const LEVEL_NONE = '无';

function emptyMin() {
  return { number: '', months: '', activeDays: '', photos: '', likes: '', likers: '', cats: '', colours: '', years: '', tasks: '' };
}

function numStr(value) {
  return value === undefined || value === null || value === '' ? '' : String(value);
}

function parseMinimum(kind, minimum) {
  const m = emptyMin();
  if (!minimum && minimum !== 0) return m;
  if (kind === 'number' || kind === 'auto') {
    if (typeof minimum !== 'object') m.number = String(minimum);
    return m;
  }
  if (kind === 'season') {
    m.months = Array.isArray(minimum?.months) ? minimum.months.join(',') : '';
    m.activeDays = numStr(minimum?.active_days);
    m.photos = numStr(minimum?.photos);
    return m;
  }
  if (kind === 'likes') {
    m.likes = numStr(minimum?.likes);
    m.likers = numStr(minimum?.unique_likers);
    return m;
  }
  if (kind === 'colours') {
    m.cats = numStr(minimum?.cats);
    m.colours = numStr(minimum?.colours);
    return m;
  }
  if (kind === 'guardian') {
    m.years = numStr(minimum?.years);
    m.tasks = numStr(minimum?.tasks);
    return m;
  }
  return m;
}

async function previewOf(url) {
  if (!url) return '';
  try {
    return (await signCosUrl(url)) || url;
  } catch (e) {
    return url;
  }
}

Page({
  data: {
    isNew: true,
    badgeId: '',
    loading: true,
    loadError: '',
    saving: false,
    deleting: false,
    choosing: false,
    formError: '',
    seriesOptions: [],
    seriesIndex: 0,
    levelOptions: [LEVEL_NONE, '初识', '熟悉', '资深', '卓越'],
    levelIndex: 0,
    metricOptions: [],
    metricLabels: [],
    metricIndex: -1,
    metricKind: '',
    metricUnit: '',
    metricHint: '',
    form: { name: '', hidden: false, condition: '', intro: '', image: '', imageGray: '' },
    min: emptyMin(),
    imagePreview: '',
    grayPreview: '',
  },

  async onLoad(options) {
    this.badgeId = (options && options.id) || '';
    this.setData({ loading: true, loadError: '', isNew: !this.badgeId, badgeId: this.badgeId });
    if (!await checkAuth(this, 2)) return;
    wx.setNavigationBarTitle({ title: this.badgeId ? '编辑用户成就' : '添加用户成就' });
    await this.loadCatalog();
  },

  retryLoad() {
    this.loadCatalog();
  },

  async loadCatalog() {
    this.setData({ loading: true, loadError: '' });
    try {
      const { result } = await app.cloud.function.invoke('unionOp', { unionAction: 'achievement', op: 'v2AdminCatalog' });
      if (!result?.ok) throw new Error(result?.error || '读取失败');
      const seriesOptions = result.seriesOrder || [];
      const levelOptions = [LEVEL_NONE, ...(result.levelOrder || ['初识', '熟悉', '资深', '卓越'])];
      const metricOptions = result.metrics || [];
      const metricLabels = metricOptions.map(m => `${m.label}（${m.key}）`);
      const base = { seriesOptions, levelOptions, metricOptions, metricLabels };

      if (!this.badgeId) {
        this.setData({
          ...base,
          seriesIndex: 0,
          levelIndex: 0,
          metricIndex: -1,
          metricKind: '',
          metricUnit: '',
          metricHint: '',
          form: { name: '', hidden: false, condition: '', intro: '', image: '', imageGray: '' },
          min: emptyMin(),
          imagePreview: '',
          grayPreview: '',
        });
        return;
      }

      const def = (result.defs || []).find(d => d.id === this.badgeId);
      if (!def) throw new Error('未找到这个成就');
      const metricIndex = metricOptions.findIndex(m => m.key === def.metric);
      const metric = metricOptions[metricIndex] || {};
      const kind = metric.kind || 'number';
      const [imagePreview, grayPreview] = await Promise.all([previewOf(def.image), previewOf(def.imageGray)]);
      this.setData({
        ...base,
        seriesIndex: Math.max(0, seriesOptions.indexOf(def.series)),
        levelIndex: Math.max(0, levelOptions.indexOf(def.level || LEVEL_NONE)),
        metricIndex,
        metricKind: kind,
        metricUnit: metric.unit || '',
        metricHint: this.hintOf(kind, metric),
        form: {
          name: def.name || '',
          hidden: !!def.hidden,
          condition: def.condition || '',
          intro: def.intro || '',
          image: def.image || '',
          imageGray: def.imageGray || '',
        },
        min: parseMinimum(kind, def.minimum),
        imagePreview,
        grayPreview,
      });
    } catch (error) {
      this.setData({ loadError: error.message || '读取失败，请重试' });
    } finally {
      this.setData({ loading: false });
    }
  },

  hintOf(kind, metric) {
    if (kind === 'auto') return '该指标无需阈值：满足时间/集齐条件即点亮。';
    if (kind === 'season') return '需同时满足：指定月份内拍过至少 N 张过审照片，且在指定月份内活跃至少 M 天。';
    if (kind === 'likes') return '需同时满足：收到的点赞数 ≥ N，且点赞人数（去重）≥ M。';
    if (kind === 'colours') return '需同时满足：关注猫数 ≥ N，且关注猫涵盖的花色种类数 ≥ M。';
    if (kind === 'guardian') return '需同时满足：陪伴年数 ≥ N、新猫上报次数 ≥ M，且已通过「猫谱守护者」官方认证。';
    if (kind === 'number') return `达标阈值：当前值 ≥ 该数值（单位：${metric?.unit || '次'}）。`;
    return '';
  },

  onNameInput(e) {
    this.setData({ 'form.name': e.detail.value, formError: '' });
  },

  onConditionInput(e) {
    this.setData({ 'form.condition': e.detail.value, formError: '' });
  },

  onIntroInput(e) {
    this.setData({ 'form.intro': e.detail.value, formError: '' });
  },

  onHiddenChange(e) {
    this.setData({ 'form.hidden': !!e.detail.value, formError: '' });
  },

  onSeriesChange(e) {
    this.setData({ seriesIndex: Number(e.detail.value), formError: '' });
  },

  onLevelChange(e) {
    this.setData({ levelIndex: Number(e.detail.value), formError: '' });
  },

  onMetricChange(e) {
    const index = Number(e.detail.value);
    const metric = this.data.metricOptions[index];
    if (!metric) return;
    const kind = metric.kind || 'number';
    this.setData({
      metricIndex: index,
      metricKind: kind,
      metricUnit: metric.unit || '',
      metricHint: this.hintOf(kind, metric),
      min: emptyMin(),
      formError: '',
    });
  },

  onMinInput(e) {
    this.setData({ [`min.${e.currentTarget.dataset.field}`]: e.detail.value, formError: '' });
  },

  async chooseImage(e) {
    const kind = e.currentTarget.dataset.kind === 'gray' ? 'gray' : 'color';
    if (this.data.choosing || this.data.saving || this.data.deleting) return;
    this.setData({ choosing: true });
    try {
      const res = await wx.chooseMedia({ count: 1, mediaType: ['image'], sourceType: ['album'] });
      const file = res.tempFiles?.[0];
      if (!file?.tempFilePath) return;
      let ext = 'png';
      try {
        const info = await wx.getImageInfo({ src: file.tempFilePath });
        if (/^[a-z0-9]+$/i.test(info.type || '')) ext = info.type;
      } catch (e) { /* 取不到类型按 png 处理 */ }
      const key = `/achievement/def/${this.badgeId || 'new'}_${kind}_${Date.now()}.${ext}`;
      const uploaded = await uploadFile({ cloudPath: key, filePath: file.tempFilePath });
      if (!uploaded?.fileUrl) throw new Error('图片上传失败，请重试');
      const url = uploaded.fileUrl.split('?')[0];
      if (kind === 'gray') this.setData({ 'form.imageGray': url, grayPreview: url, formError: '' });
      else this.setData({ 'form.image': url, imagePreview: url, formError: '' });
    } catch (error) {
      if (!String(error?.errMsg || '').includes('cancel')) {
        wx.showToast({ title: error.message || '图片上传失败，请重试', icon: 'none' });
      }
    } finally {
      this.setData({ choosing: false });
    }
  },

  clearImage(e) {
    const kind = e.currentTarget.dataset.kind === 'gray' ? 'gray' : 'color';
    if (kind === 'gray') this.setData({ 'form.imageGray': '', grayPreview: '' });
    else this.setData({ 'form.image': '', imagePreview: '' });
  },

  buildMinimum() {
    const kind = this.data.metricKind;
    const m = this.data.min;
    const intOf = (value, label) => {
      const n = Number(value);
      if (!Number.isInteger(n) || n <= 0) throw new Error(`请填写有效的${label}（正整数）`);
      return n;
    };
    if (kind === 'auto') return 1;
    if (kind === 'number') return intOf(m.number, '阈值');
    if (kind === 'season') {
      const months = [...new Set(String(m.months || '').split(/[,，\s]+/).map(Number).filter(n => Number.isInteger(n) && n >= 1 && n <= 12))].sort((a, b) => a - b);
      if (!months.length) throw new Error('请填写月份（1-12，逗号分隔，如 3,4,5）');
      return { months, active_days: intOf(m.activeDays, '活跃天数'), photos: intOf(m.photos, '照片数') };
    }
    if (kind === 'likes') return { likes: intOf(m.likes, '收到赞数'), unique_likers: intOf(m.likers, '点赞人数') };
    if (kind === 'colours') return { cats: intOf(m.cats, '关注猫数'), colours: intOf(m.colours, '花色种类数') };
    if (kind === 'guardian') return { years: intOf(m.years, '陪伴年数'), tasks: intOf(m.tasks, '新猫上报次数') };
    throw new Error('请选择统计指标');
  },

  async save() {
    if (!this.data.auth || this.data.loading || this.data.loadError || this.data.saving || this.data.deleting) return;
    const form = this.data.form;
    try {
      const name = (form.name || '').trim();
      if (!name) throw new Error('请填写成就名称');
      const series = this.data.seriesOptions[this.data.seriesIndex];
      if (!series) throw new Error('请选择系列');
      const metric = this.data.metricOptions[this.data.metricIndex]?.key || '';
      if (!metric) throw new Error('请选择统计指标');
      const condition = (form.condition || '').trim();
      if (!condition) throw new Error('请填写获得条件');
      if (!form.image) throw new Error('请上传成就图片');
      const levelRaw = this.data.levelOptions[this.data.levelIndex];
      const level = levelRaw && levelRaw !== LEVEL_NONE ? levelRaw : '';
      const def = {
        name,
        series,
        level,
        hidden: !!form.hidden,
        metric,
        minimum: this.buildMinimum(),
        condition,
        intro: (form.intro || '').trim(),
        image: form.image,
        imageGray: form.imageGray || '',
      };
      if (this.badgeId) def.id = this.badgeId;
      this.setData({ saving: true, formError: '' });
      const { result } = await app.cloud.function.invoke('unionOp', { unionAction: 'achievement', op: 'v2SaveDef', def });
      if (!result?.ok) throw new Error(result?.error || '保存失败');
      wx.showToast({ title: '已保存', icon: 'success' });
      setTimeout(() => wx.navigateBack(), 500);
    } catch (error) {
      this.setData({ formError: error.message || '保存失败' });
      wx.showToast({ title: error.message || '保存失败', icon: 'none' });
    } finally {
      this.setData({ saving: false });
    }
  },

  async removeBadge() {
    if (this.data.isNew || !this.badgeId || this.data.deleting || this.data.saving) return;
    const confirmed = await new Promise(resolve => wx.showModal({
      title: '下架成就',
      content: '下架后该成就不再展示、不再判定发放；已发放的获得记录保留。确定下架？',
      success: r => resolve(r.confirm),
      fail: () => resolve(false),
    }));
    if (!confirmed) return;
    this.setData({ deleting: true });
    try {
      const { result } = await app.cloud.function.invoke('unionOp', { unionAction: 'achievement', op: 'v2DeleteDef', id: this.badgeId });
      if (!result?.ok) throw new Error(result?.error || '下架失败');
      wx.showToast({ title: '已下架', icon: 'success' });
      setTimeout(() => wx.navigateBack(), 500);
    } catch (error) {
      this.setData({ deleting: false });
      wx.showToast({ title: error.message || '下架失败', icon: 'none' });
    }
  },
});
