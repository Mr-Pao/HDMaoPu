import {
  activateUnlockPresenter,
  deactivateUnlockPresenter,
  dismissAchievementUnlocks,
} from '../../utils/achievementUnlock';

const COLORS = ['#e74e49', '#ffc043', '#55bfa1', '#6699ed', '#ae84da', '#f594b2'];

function makeConfetti() {
  return Array.from({ length: 40 }, (_, index) => {
    const left = index % 2 === 0;
    const dx = (left ? 1 : -1) * (15 + Math.random() * 70);
    const spin = Math.round(180 + Math.random() * 540);
    return {
      id: index,
      style: [
        `left:${left ? 0 : 100}%`,
        `--dx:${dx}vw`,
        `--peak:-${30 + Math.random() * 45}vh`,
        `--end-x:${dx + (Math.random() - 0.5) * 20}vw`,
        `--spin:${spin}deg`,
        `--spin-end:${spin * 2}deg`,
        `background:${COLORS[index % COLORS.length]}`,
        `width:${8 + Math.random() * 8}rpx`,
        `height:${10 + Math.random() * 12}rpx`,
        `border-radius:${index % 3 === 0 ? '50%' : '2rpx'}`,
        `animation-delay:${Math.round(Math.random() * 200)}ms`,
        `animation-duration:${2200 + Math.round(Math.random() * 800)}ms`,
      ].join(';'),
    };
  });
}

Component({
  data: {
    visible: false,
    // 布局模式：single(1枚) / few(2-4枚) / many(5枚+) / migrated(历史补发汇总)
    mode: 'single',
    unlocks: [],
    // 集合式弹窗的可见成就（前8枚）+ 剩余数
    preview: [],
    restCount: 0,
    showAll: false,
    confetti: [],
  },

  lifetimes: {
    attached() {
      this.activate();
    },
    detached() {
      this.suspend();
    },
  },

  pageLifetimes: {
    show() { this.activate(); },
    hide() { this.suspend(); },
  },

  methods: {
    activate() {
      activateUnlockPresenter(this, unlocks => this.present(unlocks));
    },

    suspend() {
      deactivateUnlockPresenter(this);
      clearTimeout(this._confettiTimer);
      this.setData({ visible: false, confetti: [], showAll: false });
    },

    present(unlocks) {
      if (!unlocks.length) {
        clearTimeout(this._confettiTimer);
        this.setData({ visible: false, unlocks: [], confetti: [], showAll: false });
        return;
      }
      const count = unlocks.length;
      const migrated = unlocks.some(u => u.migrated);
      let mode = 'single';
      if (migrated) mode = 'migrated';
      else if (count >= 5) mode = 'many';
      else if (count >= 2) mode = 'few';
      else mode = 'single';

      this.setData({
        visible: true,
        mode,
        unlocks,
        preview: unlocks.slice(0, 8),
        restCount: Math.max(0, count - 8),
        showAll: false,
        confetti: makeConfetti(),
      });
      clearTimeout(this._confettiTimer);
      this._confettiTimer = setTimeout(() => this.setData({ confetti: [] }), 3400);
    },

    toggleShowAll() {
      this.setData({ showAll: !this.data.showAll });
    },

    close() {
      dismissAchievementUnlocks(this);
      // 通知父页面（如首页）成就动效已关闭，便于在其后展示其它弹窗
      this.triggerEvent("close");
    },

    noop() {},
  },
});
