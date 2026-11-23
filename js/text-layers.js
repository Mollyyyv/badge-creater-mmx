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
      _v: 2,                        // 契约版本（v1 → v2 迁移见 migrateV1toV2）
      id: id || ('t' + Date.now().toString(36)),
      name: '文本图层',
      visible: true,
      z: 10,
      /* 材质槽：0 = 跟随全局图案材质，1..6 = NS.materials.KEYS（复用 uRegionLut） */
      material: 0,
      heightOffset: 0.2,           // 归一化 0..1（字面斜面强度权重）
      content: '',                 // 不设字数上限，但 UI 硬限 200 码点
      /* 锚点：只管「排版中心位置」；弧线半径是独立字段 arcRadius（v2 拆分） */
      anchor: { mode: 'center' },
      arcRadius: 0.33,             // 弧排半径（UV），0.15..0.48
      layoutMode: 'arc',           // 'straight' | 'arc' | 'bezier'
      startAngle: -60, endAngle: 60,  // 0° = 正上，角度增大 = 顺时针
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
    arcTop.startAngle = -60; arcTop.endAngle = 60;   // 0°=正上、顺时针 → 顶部扇区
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
    lower.startAngle = 120; lower.endAngle = 240;   // 180°=正下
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

  /* ---------- 契约 v2：约束夹紧 + v1 → v2 迁移 ---------- */

  const num = (v, d) => (typeof v === 'number' && isFinite(v)) ? v : d;
  function clamp(v, lo, hi, d) {
    const n = num(v, d);
    return n < lo ? lo : (n > hi ? hi : n);
  }
  /* 角度归一化到 (-180, 180] */
  function normDeg(v) {
    let r = num(v, 0) % 360;
    r = ((r + 180) % 360 + 360) % 360 - 180;
    return r === -180 ? 180 : r;
  }
  const HEX = /^#[0-9a-fA-F]{6}$/;
  const hex = (v, d) => (typeof v === 'string' && HEX.test(v)) ? v.toLowerCase() : d;
  const CONTENT_MAX = 200;

  /* 按总册 §3.2 约束表逐字段夹紧；未知字段不受影响（仍在对象上） */
  function clampLayer(l) {
    l.fontSize = clamp(l.fontSize, 8, 400, 64);
    l.letterSpacing = clamp(l.letterSpacing, -20, 60, 0);
    l.rotation = normDeg(l.rotation);
    l.arcRadius = clamp(l.arcRadius, 0.15, 0.48, 0.33);
    l.heightOffset = clamp(l.heightOffset, 0, 1, 0.2);
    l.lineHeight = clamp(l.lineHeight, 0.8, 2.4, 1.2);
    l.z = num(l.z, 10);

    /* 角度区间：单段不超过整圈 */
    l.startAngle = clamp(l.startAngle, -360, 360, -60);
    l.endAngle = clamp(l.endAngle, -360, 360, 60);
    if (Math.abs(l.endAngle - l.startAngle) > 360) {
      l.endAngle = l.startAngle + (l.endAngle >= l.startAngle ? 360 : -360);
    }

    /* 锚点：按 mode 夹紧各自字段 */
    const a = l.anchor = Object.assign({ mode: 'center' }, l.anchor || {});
    if (a.mode === 'percent') {
      a.x = clamp(a.x, -0.5, 1.5, 0.5);
      a.y = clamp(a.y, -0.5, 1.5, 0.5);
      delete a.radius; delete a.angleDeg;
    } else if (a.mode === 'polar') {
      a.radius = clamp(a.radius, 0, 0.49, 0.42);
      a.angleDeg = normDeg(a.angleDeg);
      delete a.x; delete a.y;
    } else {
      a.mode = 'center';
      delete a.radius; delete a.angleDeg; delete a.x; delete a.y;
    }

    /* 描边 / 阴影 / 填充 */
    const st = l.stroke = Object.assign({}, l.stroke || {});
    st.width = clamp(st.width, 0, 24, 0);
    st.color = hex(st.color, '#000000');
    const sh = l.shadow = Object.assign({}, l.shadow || {});
    sh.blur = clamp(sh.blur, 0, 40, 0);
    sh.dx = clamp(sh.dx, -40, 40, 0);
    sh.dy = clamp(sh.dy, -40, 40, 0);
    sh.color = hex(sh.color, '#000000');
    sh.alpha = clamp(sh.alpha, 0, 1, 0.35);
    const f = l.fill = Object.assign({}, l.fill || {});
    if (f.type === 'gradient') {
      f.type = 'gradient';
      f.from = hex(f.from, '#ffcc66');
      f.to = hex(f.to, '#b8860b');
      f.angle = clamp(f.angle, -180, 180, 0);
    } else {
      l.fill = { type: 'solid', color: hex(f.color, '#ffffff') };
    }

    /* autoShrink：最低字号不得大于当前字号 */
    const as = l.autoShrink = Object.assign({}, l.autoShrink || {});
    as.on = as.on !== false;
    as.minFontSize = clamp(as.minFontSize, 6, Math.min(l.fontSize, 120), 20);

    /* 内容：200 码点上限（按码点，中文算 1） */
    const chars = Array.from(String(l.content == null ? '' : l.content));
    l.content = chars.length > CONTENT_MAX ? chars.slice(0, CONTENT_MAX).join('') : chars.join('');

    if (typeof l.font !== 'string' || !l.font) l.font = 'sans-serif';
    if (typeof l.weight !== 'string' || !l.weight) l.weight = 'normal';
    if (typeof l.name !== 'string') l.name = '文本图层';
    l.visible = l.visible !== false;
    l.material = Math.round(clamp(l.material, 0, 6, 0));
    return l;
  }

  /* v1 → v2：拆 arcRadius、锚点归位、heightOffset 归一化。仅在 _v < 2 时执行（幂等） */
  function migrateV1toV2(o) {
    if (o._v >= 2) return o;
    const isArc = (o.layoutMode || 'arc') === 'arc';
    if (o.arcRadius == null) {
      if (isArc) {
        const r = o.anchor && typeof o.anchor.radius === 'number' ? o.anchor.radius : 0.42;
        o.arcRadius = clamp(r, 0.15, 0.48, 0.33);
        /* v1 把锚点同时当弧心，位置语义错乱 → 归到画布中心（弧排的正常形态） */
        o.anchor = { mode: 'center' };
      } else {
        o.arcRadius = 0.33;
      }
    }
    /* v1 heightOffset 值域是 0..0.3（UI 滑块），v2 归一化到 0..1 */
    const h = o.heightOffset;
    o.heightOffset = (typeof h === 'number' && h <= 0.3) ? clamp(h / 0.3, 0, 1, 0.2) : clamp(h, 0, 1, 0.2);
    o._v = 2;
    return o;
  }

  /* 序列化：深拷贝（不做字段裁剪，未知字段原样带上 → 1:1 往返） */
  function serialize(layers) {
    return (layers || []).map(l => clone(l));
  }

  /* 反序列化：迁移（v1→v2）+ 缺省字段补齐 + 约束夹紧；未知字段保留；非法输入返回空数组 */
  function deserialize(json) {
    let arr;
    try { arr = typeof json === 'string' ? JSON.parse(json) : json; } catch (err) { return []; }
    if (!Array.isArray(arr)) return [];
    return arr.map(o => {
      const merged = Object.assign(defaultLayer(o && o.id), migrateV1toV2(Object.assign({}, o || {})));
      return clampLayer(merged);
    });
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
    clampLayer, migrateV1toV2,
    SHAPE_KEYS, CONTENT_MAX,
  };
})();
