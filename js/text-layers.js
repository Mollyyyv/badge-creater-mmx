/*!
 * text-layers.js — 文本图层模型（独立第三类图层，与图案层/底板层平级）
 * 职责：默认值、5 个预设模板、JSON 1:1 往返（未知字段保留）、
 *       锚点三 mode 统一解析（center / percent / polar）、两级缓存的形状级脏标记。
 * 纯函数，无 DOM / Pixi 依赖（可进 Node 自测）。
 * 字段单位约定：fontSize / letterSpacing / heightOffset / shadow.* 均为 px@2048；
 *               anchor.radius / percent 为画布 UV（0..1）；角度为度，0° = 正上方、顺时针为正。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  /* 形状级参数（变化 → 只重烘该层位图）；其余为布局级（只重算几何，不重烘） */
  const SHAPE_KEYS = [
    'content', 'fontSize', 'font', 'weight', 'fill', 'stroke', 'shadow',
    'path', 'layoutMode', 'lineHeight',
  ];

  function defaultLayer(id) {
    return {
      id: id || ('t' + Date.now().toString(36)),
      name: '文本图层',
      visible: true,
      z: 10,
      /* 材质槽：0 = 跟随全局图案材质，1..6 = NS.materials.KEYS（复用 uRegionLut） */
      material: 0,
      heightOffset: 0.06,          // px@2048，参与 matRegion 高度体系
      content: '',                 // 不设字数上限
      /* 锚点：三种 mode，统一由 resolveAnchor 解析为画布中心 {cx, cy} */
      anchor: { mode: 'polar', radius: 0.42, angleDeg: 0 },
      layoutMode: 'arc',           // 'straight' | 'arc' | 'bezier'
      startAngle: -150, endAngle: -30,
      path: null,                  // layoutMode = bezier 时：{ points: [[x,y]×4] }（画布 UV）
      distribution: 'evenAngle',   // 'evenAngle' | 'evenArc' | 'justify'
      orientation: 'faceCenter',   // 'faceCenter' | 'faceOut' | 'tangent'
      autoFlip: true,
      letterSpacing: 0,            // px@2048
      rotation: 0,                 // 整体旋转（度），作用于整条路径
      fontSize: 64,                // px@2048
      autoShrink: { on: true, minFontSize: 20 },
      overflow: 'shrink',          // 'shrink' | 'wrap' | 'allow' | 'clip'
      lineHeight: 1.2,
      font: 'sans-serif',          // CSS font-family 字符串（系统字体栈，不引入字体文件）
      weight: 'bold',
      fill: { type: 'solid', color: '#ffcc66' },              // 或 { type:'gradient', from, to, angle }
      stroke: { width: 0, color: '#000000' },
      shadow: { blur: 0, dx: 0, dy: 0, color: '#000000', alpha: 0.35 },
    };
  }

  /* 5 个预设模板（≥3 即可，这里给足常用场景）；返回新对象，调用方可直接改 */
  function createPresets() {
    const arcTop = defaultLayer('preset-arc-top');
    arcTop.name = '上弧标题（朝内）';
    arcTop.startAngle = -150; arcTop.endAngle = -30;
    arcTop.orientation = 'faceCenter'; arcTop.autoFlip = true;
    arcTop.content = 'TOP ARC TEXT';

    const full = defaultLayer('preset-full');
    full.name = '整圈环字（上下自动翻转）';
    full.startAngle = 0; full.endAngle = 360;
    full.orientation = 'tangent'; full.autoFlip = true;
    full.content = 'FULL CIRCLE RING TEXT';

    const title = defaultLayer('preset-title');
    title.name = '居中直排标题';
    title.layoutMode = 'straight';
    title.anchor = { mode: 'center' };
    title.overflow = 'wrap';
    title.fontSize = 96;
    title.content = 'TITLE';

    const num = defaultLayer('preset-number');
    num.name = '居中大数字（金属）';
    num.layoutMode = 'straight';
    num.anchor = { mode: 'center' };
    num.fontSize = 220;
    num.material = 3;            // 金
    num.overflow = 'shrink';
    num.content = '26';

    const lower = defaultLayer('preset-arc-lower');
    lower.name = '下弧环字';
    lower.startAngle = 20; lower.endAngle = 160;
    lower.orientation = 'faceOut'; lower.autoFlip = true;
    lower.content = 'CLASSIC ARC';

    const bez = defaultLayer('preset-bezier');
    bez.name = '贝塞尔曲线文字';
    bez.layoutMode = 'bezier';
    bez.anchor = { mode: 'center' };
    bez.path = { points: [[0.16, 0.62], [0.34, 0.30], [0.66, 0.92], [0.84, 0.56]] };
    bez.orientation = 'tangent'; bez.autoFlip = true;
    bez.content = 'CURVED TEXT';

    return [arcTop, full, title, num, lower, bez];
  }

  function clone(l) { return JSON.parse(JSON.stringify(l)); }

  /* 序列化：深拷贝（不做字段裁剪，未知字段原样带上 → 1:1 往返） */
  function serialize(layers) {
    return (layers || []).map(l => clone(l));
  }

  /* 反序列化：缺省字段用默认层补齐（未知字段保留），非法输入返回空数组 */
  function deserialize(json) {
    let arr;
    try { arr = typeof json === 'string' ? JSON.parse(json) : json; } catch (err) { return []; }
    if (!Array.isArray(arr)) return [];
    return arr.map(o => Object.assign(defaultLayer(o && o.id), o || {}));
  }

  /* 锚点统一解析：三种 mode 收敛为画布中心 {cx, cy}（UV 0..1）
   *  center  → (0.5, 0.5)               大号数字 / 主标题
   *  percent → (x, y)                   画布百分比（贴边用 x/y 表达，不锁底板仿射）
   *  polar   → 极坐标，0° = 正上方、顺时针为正 */
  function resolveAnchor(anchor) {
    const a = anchor || {};
    if (a.mode === 'center') return { cx: 0.5, cy: 0.5 };
    if (a.mode === 'percent') {
      return {
        cx: a.x != null ? a.x : 0.5,
        cy: a.y != null ? a.y : 0.5,
      };
    }
    const r = a.radius != null ? a.radius : 0;
    const deg = ((a.angleDeg || 0)) * Math.PI / 180;
    return { cx: 0.5 + Math.sin(deg) * r, cy: 0.5 - Math.cos(deg) * r };
  }

  /* 形状级脏标记：任一形状参数变化 → 需要重烘该层位图 */
  function isDirtyShape(prev, next) {
    return SHAPE_KEYS.some(k => JSON.stringify(prev && prev[k]) !== JSON.stringify(next && next[k]));
  }

  NS.textLayers = {
    defaultLayer, createPresets, serialize, deserialize, resolveAnchor, isDirtyShape,
    SHAPE_KEYS,
  };
})();
