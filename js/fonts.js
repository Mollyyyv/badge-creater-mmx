/*!
 * fonts.js — 字体注册表（唯一字体元数据源）
 * 设计：系统字体栈优先（零体积、离线可用）；内置 OFL 字体以 available:false 预留，
 *       字体文件放入 vendor/fonts 后把 available 置 true 即可出现在下拉中。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  const CATS = ['中文书法与艺术', '中文印刷', '西文展示', '西文正文'];

  const defs = [
    /* ---------- 中文书法与艺术（系统栈） ---------- */
    { id: 'kai-system', label: '楷体（系统）', category: CATS[0], source: 'system', license: '系统字体', weights: ['normal', 'bold'],
      stack: '"KaiTi","STKaiti","Kaiti SC","楷体",serif' },
    { id: 'li-system', label: '隶书（系统）', category: CATS[0], source: 'system', license: '系统字体', weights: ['normal'],
      stack: '"LiSu","STLiti","Baoli SC","隶书",serif' },
    { id: 'xing-system', label: '行楷（系统）', category: CATS[0], source: 'system', license: '系统字体', weights: ['normal'],
      stack: '"STXingkai","Xingkai SC","Hannotate SC","华文行楷",cursive' },
    { id: 'weibei-system', label: '魏碑（系统）', category: CATS[0], source: 'system', license: '系统字体', weights: ['normal'],
      stack: '"STWeibei","Weibei SC","魏碑",serif' },
    { id: 'youyuan-system', label: '幼圆 / 圆体', category: CATS[0], source: 'system', license: '系统字体', weights: ['normal', 'bold'],
      stack: '"YouYuan","Yuanti SC","幼圆",sans-serif' },

    /* ---------- 中文印刷（系统栈） ---------- */
    { id: 'song-system', label: '宋体', category: CATS[1], source: 'system', license: '系统字体', weights: ['normal', 'bold'],
      stack: '"SimSun","Songti SC","宋体",serif' },
    { id: 'hei-system', label: '黑体', category: CATS[1], source: 'system', license: '系统字体', weights: ['normal', 'bold'],
      stack: '"SimHei","Heiti SC","黑体",sans-serif' },
    { id: 'yahei-system', label: '微软雅黑 / 苹方', category: CATS[1], source: 'system', license: '系统字体', weights: ['normal', 'bold'],
      stack: '"Microsoft YaHei","PingFang SC","微软雅黑","苹方",sans-serif' },
    { id: 'sans-system', label: '系统无衬线（默认）', category: CATS[1], source: 'system', license: '系统字体', weights: ['normal', 'bold'],
      stack: 'sans-serif' },
    { id: 'mono-system', label: '等宽', category: CATS[1], source: 'system', license: '系统字体', weights: ['normal', 'bold'],
      stack: '"Consolas","SF Mono","Menlo",monospace' },

    /* ---------- 西文展示（系统栈） ---------- */
    { id: 'georgia', label: 'Georgia', category: CATS[2], source: 'system', license: '系统字体', weights: ['normal', 'bold'],
      stack: '"Georgia","Times New Roman",serif' },
    { id: 'times', label: 'Times New Roman', category: CATS[2], source: 'system', license: '系统字体', weights: ['normal', 'bold'],
      stack: '"Times New Roman","Times",serif' },
    { id: 'garamond', label: 'Garamond', category: CATS[2], source: 'system', license: '系统字体', weights: ['normal', 'bold'],
      stack: '"Garamond","EB Garamond","Adobe Garamond Pro",serif' },
    { id: 'palatino', label: 'Palatino', category: CATS[2], source: 'system', license: '系统字体', weights: ['normal', 'bold'],
      stack: '"Palatino Linotype","Book Antiqua","Palatino",serif' },
    { id: 'copperplate', label: 'Copperplate / 碑文', category: CATS[2], source: 'system', license: '系统字体', weights: ['normal'],
      stack: '"Copperplate","Copperplate Gothic Light","Trajan Pro",serif' },
    { id: 'impact', label: 'Impact / 冲击黑', category: CATS[2], source: 'system', license: '系统字体', weights: ['normal'],
      stack: '"Impact","Haettenschweiler","Arial Narrow Bold",sans-serif' },
    { id: 'brush', label: 'Brush Script / 手写', category: CATS[2], source: 'system', license: '系统字体', weights: ['normal'],
      stack: '"Brush Script MT","Segoe Script","Lucida Handwriting",cursive' },
    { id: 'snell', label: 'Snell / Zapfino 花体', category: CATS[2], source: 'system', license: '系统字体', weights: ['normal'],
      stack: '"Snell Roundhand","Zapfino","Segoe Script",cursive' },

    /* ---------- 西文正文（系统栈） ---------- */
    { id: 'arial', label: 'Arial / Helvetica', category: CATS[3], source: 'system', license: '系统字体', weights: ['normal', 'bold'],
      stack: '"Arial","Helvetica",sans-serif' },
    { id: 'verdana', label: 'Verdana', category: CATS[3], source: 'system', license: '系统字体', weights: ['normal', 'bold'],
      stack: '"Verdana","Geneva",sans-serif' },
    { id: 'trebuchet', label: 'Trebuchet MS', category: CATS[3], source: 'system', license: '系统字体', weights: ['normal', 'bold'],
      stack: '"Trebuchet MS","Lucida Sans Unicode",sans-serif' },
    { id: 'courier', label: 'Courier New', category: CATS[3], source: 'system', license: '系统字体', weights: ['normal', 'bold'],
      stack: '"Courier New","Courier",monospace' },

    /* ---------- 预留：OFL 内置字体（文件放入 vendor/fonts 后置 available:true） ---------- */
    { id: 'xing-mashan', label: '马善政毛笔楷书', category: CATS[0], source: 'bundled', available: false, license: 'OFL-1.1', weights: ['normal'],
      file: 'vendor/fonts/ma-shan-zheng.woff2', stack: '"Ma Shan Zheng","马善政楷书",cursive' },
    { id: 'xing-zhimang', label: '智芒行书', category: CATS[0], source: 'bundled', available: false, license: 'OFL-1.1', weights: ['normal'],
      file: 'vendor/fonts/zhi-mang-xing.woff2', stack: '"Zhi Mang Xing","智芒行书",cursive' },
    { id: 'art-xiaowei', label: '站酷小薇', category: CATS[0], source: 'bundled', available: false, license: 'OFL-1.1', weights: ['normal'],
      file: 'vendor/fonts/zcool-xiaowei.woff2', stack: '"ZCOOL XiaoWei","站酷小薇",serif' },
    { id: 'cinzel', label: 'Cinzel', category: CATS[2], source: 'bundled', available: false, license: 'OFL-1.1', weights: ['normal', 'bold'],
      file: 'vendor/fonts/cinzel.woff2', stack: '"Cinzel",serif' },
    { id: 'greatvibes', label: 'Great Vibes', category: CATS[2], source: 'bundled', available: false, license: 'OFL-1.1', weights: ['normal'],
      file: 'vendor/fonts/great-vibes.woff2', stack: '"Great Vibes",cursive' },
  ];

  const byIdMap = new Map(defs.map(d => [d.id, d]));
  const byStackMap = new Map(defs.map(d => [d.stack, d]));
  const loaded = new Set();
  const epochs = new Map();

  function byId(id) { return byIdMap.get(id) || null; }
  function byStack(stack) { return byStackMap.get(stack) || null; }

  function visible(def) { return def && (def.source === 'system' || def.available === true); }

  function groups() {
    return CATS.map(label => ({
      label,
      items: defs.filter(d => d.category === label && visible(d)),
    })).filter(g => g.items.length);
  }

  function primaryFamily(stack) {
    const m = /^\s*"([^"]+)"/.exec(stack) || /^\s*'([^']+)'/.exec(stack) || /^\s*([^,]+)/.exec(stack);
    return m ? m[1].trim() : stack;
  }

  /* 返回 ready / unavailable / timeout；系统字体不做探测（check 对回退族也会为 true） */
  function ensure(idOrFamily) {
    const def = byId(idOrFamily) || byStack(idOrFamily);
    if (!def || def.source === 'system') return Promise.resolve('ready');
    if (!visible(def)) return Promise.resolve('unavailable');
    const family = primaryFamily(def.stack);
    if (loaded.has(family)) return Promise.resolve('ready');
    if (typeof document === 'undefined' || !document.fonts) return Promise.resolve('unavailable');
    const timeout = new Promise(resolve => setTimeout(() => resolve('timeout'), 3000));
    const load = document.fonts.load(`64px "${family}"`, '中Aa').then(list => {
      if (!list || !list.length || !document.fonts.check(`64px "${family}"`)) return 'unavailable';
      loaded.add(family);
      markEpoch(family);
      return 'ready';
    }).catch(() => 'unavailable');
    return Promise.race([load, timeout]);
  }

  function markEpoch(family) { epochs.set(family, (epochs.get(family) || 0) + 1); }
  function epochOf(family) { return epochs.get(family) || 0; }
  function stackOf(id) {
    const def = byId(id);
    return def ? def.stack : (byStack(id) ? id : 'sans-serif');
  }

  NS.fonts = { defs, groups, byId, byStack, ensure, markEpoch, epochOf, stackOf, primaryFamily, CATS };
})();
