/*!
 * text-layers.js — 文本图层模型（独立第三类图层，与图案层/底板层平级）
 * 职责：v3 默认值（层 + 框）、5+ 预设模板、JSON 1:1 往返（未知字段保留）、
 *       锚点三 mode 统一解析、v1→v2→v3 迁移、层/框约束夹紧、两级缓存的脏标记。
 * 纯函数，无 DOM / Pixi 依赖（可进 Node 自测）。
 * 字段单位约定：fontSize / letterSpacing / heightOffset / shadow.* 均为 px@2048；
 *               rect/anchor.radius/percent 为画布 UV（0..1）；角度为度，0° = 正上方、顺时针为正。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  const BASE = 2048;
  const CONTENT_MAX = 200;
  const BOX_MIN_UV = 8 / BASE;      // 最小框 8px@2048
  const BOX_MAX_UV = 4;             // 最大框 4×画布（允许越界，Q7）
  const BOX_MAX = 12;               // 单层框数上限
  const LAYER_MAX = 8;              // 文本层上限（Q2）
  const LAYOUT_KINDS = ['straight', 'archUp', 'archDown', 'ring', 'diagonal'];
  const ALIGNS = ['left', 'center', 'right', 'justify'];
  const VALIGNS = ['top', 'middle', 'bottom'];
  const OVERFLOWS = ['shrink', 'wrap', 'clip', 'allow'];

  /* 层级形状级参数（v2 兼容；v3 渲染改用 boxShapeSig） */
  const SHAPE_KEYS = [
    'content', 'fontSize', 'font', 'weight', 'fill', 'stroke', 'shadow',
    'path', 'layoutMode', 'lineHeight',
  ];

  /* 框级形状级参数：变化 → 只重烘该框 */
  const BOX_SHAPE_KEYS = [
    'content', 'fontSize', 'font', 'weight', 'letterSpacing', 'lineHeight',
    'align', 'valign', 'autoShrink', 'overflow', 'fill', 'stroke', 'shadow', 'layout', 'fit',
  ];

  const num = (v, d) => (typeof v === 'number' && isFinite(v)) ? v : d;
  function clamp(v, lo, hi, d) {
    const n = num(v, d);
    return n < lo ? lo : (n > hi ? hi : n);
  }

  /* 旧布局 → v4 五布局。保留 legacy 原始 kind，迁移不丢数据。 */
  function normalizeLayout(lay, leg) {
    lay = lay || {};
    leg = leg || {};
    const out = {
      kind: 'straight', orientation: 'out', curvature: 50,
      radius: 0.35, startAngle: 0, direction: 'cw', spread: 'full',
      flowAngle: 0, glyphSkew: 0,
    };
    const old = lay.kind;
    const a0 = Number(leg.startAngle), a1 = Number(leg.endAngle);
    const span = (isFinite(a0) && isFinite(a1)) ? Math.abs(a1 - a0) : 60;
    const face = String(leg.orientation || '').toLowerCase();

    if (old === 'arc') {
      if (span >= 330) {
        out.kind = 'ring';
        out.radius = clamp(Number(leg.arcRadius), 0.05, 0.49, 0.35);
        out.startAngle = clamp(isFinite(a0) ? a0 : 0, -180, 180, 0);
        out.direction = (isFinite(a0) && isFinite(a1) && a1 < a0) ? 'ccw' : 'cw';
        out.orientation = face === 'facecenter' ? 'in' : 'out';
      } else {
        out.kind = (isFinite(a0) && isFinite(a1) && a1 > a0 && a0 > -90) ? 'archDown' : 'archUp';
        out.orientation = face === 'facecenter' ? 'in' : 'out';
      }
    } else if (old === 'archUp' || old === 'archDown') {
      out.kind = old;
      out.curvature = clamp(Number(lay.strength), 0, 100, 50);
      out.orientation = face ? (face === 'facecenter' ? 'in' : 'out') : (lay.orientation === 'in' ? 'in' : 'out');
    } else if (old === 'ring' || old === 'diagonal' || old === 'straight') {
      out.kind = old;
      if (old === 'ring') out.orientation = face ? (face === 'facecenter' ? 'in' : 'out') : (lay.orientation === 'in' ? 'in' : 'out');
      if (old === 'diagonal' && lay.flowAngle == null) out.flowAngle = 30;
    } else if (old) {
      /* bezier / wave / trapezoid / chevron / path → 直排；旧 kind 留在 legacy */
      out.kind = 'straight';
      if (leg.layoutKind == null) leg.layoutKind = old;
    }

    if (LAYOUT_KINDS.includes(lay.kind)) out.kind = lay.kind;
    if (lay.orientation === 'in' || lay.orientation === 'out') out.orientation = lay.orientation;
    out.curvature = clamp(Number(lay.curvature), 0, 100, out.curvature);
    out.radius = clamp(Number(lay.radius), 0.05, 0.49, out.radius);
    out.startAngle = clamp(Number(lay.startAngle), -180, 180, out.startAngle);
    if (lay.direction === 'cw' || lay.direction === 'ccw') out.direction = lay.direction;
    if (lay.spread === 'full' || lay.spread === 'natural') out.spread = lay.spread;
    out.flowAngle = clamp(Number(lay.flowAngle), -60, 60, out.flowAngle);
    out.glyphSkew = clamp(Number(lay.glyphSkew), -45, 45, out.glyphSkew);
    /* 旧数据显式朝向优先于默认 out；新数据没有 legacy.orientation */
    if (face && (out.kind === 'archUp' || out.kind === 'archDown' || out.kind === 'ring')) {
      out.orientation = face === 'facecenter' ? 'in' : 'out';
    }
    return out;
  }

  /* 角度归一化到 (-180, 180] */
  function normDeg(v) {
    let r = num(v, 0) % 360;
    r = ((r + 180) % 360 + 360) % 360 - 180;
    return r === -180 ? 180 : r;
  }
  const HEX = /^#[0-9a-fA-F]{6}$/;
  const hex = (v, d) => (typeof v === 'string' && HEX.test(v)) ? v.toLowerCase() : d;
  const clone = o => JSON.parse(JSON.stringify(o));
  const charsOf = s => Array.from(String(s == null ? '' : s));
  function clampContent(s) {
    const a = charsOf(s);
    return a.length > CONTENT_MAX ? a.slice(0, CONTENT_MAX).join('') : a.join('');
  }

  /* ==================== 框 ==================== */

  function defaultBox(id) {
    return {
      id: id || ('b' + Date.now().toString(36)),
      name: '',
      z: 0,
      visible: true,
      locked: false,
      /* 几何：画布 UV；x/y 为未旋转矩形左上角 */
      rect: { x: 0.4, y: 0.44, w: 0.2, h: 0.12 },
      fit: 'text',          // 'text' = 框随文字；'fixed' = 固定框
      rotation: 0,
      scale: 1,
      /* 字形伸缩：1=原样；0.25..4；由 8 手柄的非等比缩放写入 */
      stretchX: 1,
      stretchY: 1,
      /* 排版 */
      content: '',
      font: 'sans-serif',
      fontId: 'sans-system',
      weight: 'bold',
      fontSize: 64,
      letterSpacing: 0,
      lineHeight: 1.2,
      align: 'center',
      valign: 'middle',
      autoShrink: { on: true, minFontSize: 20 },
      overflow: 'wrap',
      /* 外观 */
      fill: { type: 'solid', color: '#ffcc66' },
      stroke: { width: 0, color: '#000000' },
      /* 轮廓（F3）：纯向外扩的底色圈，不占字面宽度；默认关闭 */
      outline: { on: false, width: 6, color: '#000000' },
      shadow: { blur: 0, dx: 0, dy: 0, color: '#000000', alpha: 0.35 },
      material: 0,
      heightOffset: 0.2,
      /* 材质（2026-12-03 v2）：特征色径向渐变的材质 id。
       * null = 纯色填充（用 fill.color）。写入必须走 setTextMaterialId()。 */
      matId: null,
      /* 立体强度覆盖（0.25..4）；null = 用材质自带默认值 */
      gradBoost: null,
      /* 布局（v4）：5 种 + 朝向/弧度/起点/走势/倾斜 */
      layout: {
        kind: 'straight', orientation: 'out', curvature: 50,
        radius: 0.35, startAngle: 0, direction: 'cw', spread: 'full',
        flowAngle: 0, glyphSkew: 0,
      },
      /* 旧字段镜像（只读，v3 渲染不读取；旧版可读） */
      legacy: {},
    };
  }

  /* 码点宽度估算（纯函数，不依赖 Canvas）：CJK 1.0em、大写 0.68、小写/数字 0.55、其它 0.5 */
  function estimateWidthPx(content, fontSize) {
    let maxEm = 0;
    for (const line of String(content == null ? '' : content).split('\n')) {
      let em = 0;
      for (const ch of Array.from(line)) {
        const code = ch.codePointAt(0);
        if (ch === ' ') em += 0.3;
        else if (code >= 0x2E80) em += 1.0;
        else if (/[A-Z]/.test(ch)) em += 0.68;
        else if (/[a-z0-9]/.test(ch)) em += 0.55;
        else em += 0.5;
      }
      if (em > maxEm) maxEm = em;
    }
    return maxEm * (fontSize || 0);
  }

  function estimateRect(l) {
    const c = resolveAnchor(l.anchor);
    const kind = l.layoutMode || 'straight';
    let w, h;
    if (kind === 'arc') {
      const side = clamp(2 * (l.arcRadius == null ? 0.33 : l.arcRadius), 0.1, 0.98);
      w = side; h = side;
    } else if (kind === 'bezier') {
      w = 0.8; h = 0.4;
    } else {
      const lines = Math.max(1, String(l.content == null ? '' : l.content).split('\n').length);
      const px = estimateWidthPx(l.content, l.fontSize || 64);
      w = clamp(px / BASE + 0.04, 0.05, 0.9);
      h = clamp((l.fontSize || 64) * (l.lineHeight || 1.2) * lines / BASE + 0.02, 0.02, 0.9);
    }
    return { x: c.cx - w / 2, y: c.cy - h / 2, w, h };
  }

  /* 用层字段生成首框（迁移/预设用）；不修改入参 */
  function boxFromLayer(l) {
    const b = defaultBox('b1');
    b.content = clampContent(l.content);
    b.font = l.font || 'sans-serif';
    b.weight = l.weight || 'bold';
    b.fontSize = l.fontSize;
    b.letterSpacing = l.letterSpacing;
    b.lineHeight = l.lineHeight;
    b.autoShrink = Object.assign({}, l.autoShrink || {});
    b.overflow = OVERFLOWS.includes(l.overflow) ? l.overflow : 'shrink';
    b.fill = clone(l.fill || b.fill);
    b.stroke = clone(l.stroke || b.stroke);
    b.shadow = clone(l.shadow || b.shadow);
    b.material = l.material;
    b.heightOffset = l.heightOffset;
    b.rect = estimateRect(l);
    b.rotation = l.rotation || 0;
    b.scale = 1;
    b.visible = l.visible !== false;
    b.z = 0;
    b.layout = Object.assign({}, b.layout, {
      kind: l.layoutMode || 'straight',
      strength: 50,
      arcAngle: 60,
      waveCount: 1,
      skew: 25,
      followCurve: true,
    });
    b.legacy = {
      anchor: clone(l.anchor || { mode: 'center' }),
      arcRadius: l.arcRadius,
      startAngle: l.startAngle,
      endAngle: l.endAngle,
      distribution: l.distribution,
      orientation: l.orientation,
      autoFlip: l.autoFlip,
      path: l.path ? clone(l.path) : null,
      layoutMode: l.layoutMode,
      rotation: l.rotation,
    };
    return clampBox(b);
  }

  /* ==================== 层 ==================== */

  function defaultLayer(id) {
    const box = defaultBox('b1');
    return {
      _v: 3,
      type: 'text',
      id: id || ('t' + Date.now().toString(36)),
      name: '文本图层',
      visible: true,
      locked: false,
      z: 10,
      opacity: 1,
      boxes: [box],
      /* 旧版镜像（只读；写入时由 applyTextOp 同步首框） */
      content: box.content,
      fontSize: box.fontSize,
      font: box.font,
      weight: box.weight,
      letterSpacing: box.letterSpacing,
      lineHeight: box.lineHeight,
      align: box.align,
      valign: box.valign,
      autoShrink: clone(box.autoShrink),
      overflow: box.overflow,
      fill: clone(box.fill),
      stroke: clone(box.stroke),
      shadow: clone(box.shadow),
      material: box.material,
      heightOffset: box.heightOffset,
      layoutMode: box.layout.kind,
      /* 旧弧排/贝塞尔字段（v3 渲染不读，保留 1:1 往返） */
      anchor: { mode: 'center' },
      arcRadius: 0.33,
      startAngle: -60, endAngle: 60,
      distribution: 'evenAngle',
      orientation: 'faceCenter',
      autoFlip: true,
      path: null,
      rotation: 0,
    };
  }

  /* 5+ 预设模板（v3）；层字段与首框保持一致 */
  function syncPresetBox(l) {
    const b = boxFromLayer(l);
    b.id = 'b1';
    l.boxes = [b];
    return l;
  }

  function createPresets() {
    function make(id, name, kind, content, layoutPatch, fontSize) {
      const l = defaultLayer(id);
      l.name = name;
      l.layoutMode = kind;
      l.content = content;
      l.fontSize = fontSize || 96;
      syncPresetBox(l);
      const b = l.boxes[0];
      b.layout = Object.assign({}, b.layout || {}, { kind }, layoutPatch || {});
      b.fit = 'text';
      b.fontSize = l.fontSize;
      b.content = l.content;
      clampBox(b);
      l.layoutMode = b.layout.kind;
      l.fontSize = b.fontSize;
      l.content = b.content;
      return l;
    }

    return [
      make('preset-straight', '直排', 'straight', '徽章', { flowAngle: 0, glyphSkew: 0 }, 96),
      make('preset-arch-up', '上弧线', 'archUp', '上弧线', { curvature: 50, orientation: 'out' }, 88),
      make('preset-arch-down', '下弧线', 'archDown', '下弧线', { curvature: 50, orientation: 'out' }, 88),
      make('preset-ring', '整圈环字', 'ring', '整圈环字', {
        radius: 0.35, startAngle: 0, direction: 'cw', spread: 'full', orientation: 'out',
      }, 72),
      make('preset-diagonal', '斜排', 'diagonal', '斜排', { flowAngle: 30, glyphSkew: 0 }, 96),
    ];
  }

  /* ==================== 五种分布的「新建文本框」初始几何 ====================
   * 唯一真源：UI（图层卡右键 / 画布右键 / 框菜单）只允许调用本函数，
   * 不得各自硬编码 rect / 字号 / 布局参数。数值与方案 03 分册表 3-2 一致。 */
  const BOX_PRESET = {
    straight: {
      rect: { x: 0.36, y: 0.44, w: 0.28, h: 0.12 }, fontSize: 96,
      layout: { kind: 'straight', flowAngle: 0, glyphSkew: 0 },
    },
    archUp: {
      rect: { x: 0.28, y: 0.28, w: 0.44, h: 0.20 }, fontSize: 88,
      layout: { kind: 'archUp', curvature: 50, orientation: 'out' },
    },
    archDown: {
      rect: { x: 0.28, y: 0.50, w: 0.44, h: 0.20 }, fontSize: 88,
      layout: { kind: 'archDown', curvature: 50, orientation: 'out' },
    },
    ring: {
      rect: { x: 0.25, y: 0.25, w: 0.50, h: 0.50 }, fontSize: 72,
      layout: {
        kind: 'ring', radius: 0.35, startAngle: 0, direction: 'cw',
        spread: 'full', orientation: 'out',
      },
    },
    diagonal: {
      rect: { x: 0.32, y: 0.40, w: 0.36, h: 0.16 }, fontSize: 96,
      layout: { kind: 'diagonal', flowAngle: 30, glyphSkew: 0 },
    },
  };

  /* 按布局分布生成一个「新建文本框」初始框（已 clamp；id 仅占位，由 addTextBox 重编号） */
  function boxPresetForLayout(kind, opts) {
    const k = LAYOUT_KINDS.includes(kind) ? kind : 'straight';
    const o = opts || {};
    const p = BOX_PRESET[k];
    const b = defaultBox('b1');
    b.content = '';
    b.fit = 'text';
    if (o.font) b.font = o.font;
    b.fontSize = num(o.fontSize, p.fontSize);
    b.fill = o.fill ? clone(o.fill) : { type: 'solid', color: '#ffcc66' };
    b.material = o.material != null ? o.material : 0;
    b.rect = Object.assign({}, p.rect, o.rect || {});
    b.layout = Object.assign({}, b.layout, p.layout);
    return clampBox(b);
  }

  /* 在有序 id 列表中移动某项到目标项之前/之后；纯函数，不修改入参。
   * placeAfter = true：放到目标之后（数组更靠后 = 更高层）。 */
  function moveIdTo(ids, dragId, targetId, placeAfter) {
    const src = Array.isArray(ids) ? ids.slice() : [];
    const from = src.indexOf(dragId);
    const ti = src.indexOf(targetId);
    if (from < 0 || ti < 0 || dragId === targetId) return src;
    src.splice(from, 1);
    const anchor = src.indexOf(targetId);
    if (anchor < 0) return Array.isArray(ids) ? ids.slice() : [];
    src.splice(placeAfter ? anchor + 1 : anchor, 0, dragId);
    return src;
  }

  /* ==================== 契约 v2：约束夹紧 + v1 → v2 迁移 ==================== */

  /* 按总册 §3.3 约束表逐字段夹紧；未知字段不受影响（仍在对象上） */
  function clampLayer(l) {
    l.type = 'text';
    l.fontSize = clamp(l.fontSize, 8, 400, 64);
    l.letterSpacing = clamp(l.letterSpacing, -20, 60, 0);
    l.rotation = normDeg(l.rotation);
    l.arcRadius = clamp(l.arcRadius, 0.15, 0.48, 0.33);
    l.heightOffset = clamp(l.heightOffset, 0, 1, 0.2);
    l.lineHeight = clamp(l.lineHeight, 0.8, 2.4, 1.2);
    l.z = num(l.z, 10);
    l.opacity = clamp(l.opacity, 0, 1, 1);
    l.locked = l.locked === true;
    l.visible = l.visible !== false;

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
    l.content = clampContent(l.content);

    if (typeof l.font !== 'string' || !l.font) l.font = 'sans-serif';
    if (typeof l.weight !== 'string' || !l.weight) l.weight = 'normal';
    if (typeof l.name !== 'string') l.name = '文本图层';
    if (!['straight', 'archUp', 'archDown', 'ring', 'diagonal'].includes(l.layoutMode)) l.layoutMode = 'straight';
    /* 材质槽 0..TOTAL_SLOTS-1（2026-12-03：新增木制槽 9） */
    l.material = Math.round(clamp(l.material, 0,
      (NS.materials && NS.materials.TOTAL_SLOTS ? NS.materials.TOTAL_SLOTS : 16) - 1, 0));

    /* v3 框：最多 12 个，逐个夹紧；id 去重 */
    if (!Array.isArray(l.boxes)) l.boxes = [];
    const seen = new Set();
    l.boxes = l.boxes.slice(0, BOX_MAX).map((raw, i) => {
      /* 关键：原地 clamp（raw 存在时返回同一对象），否则外层持有的 box 引用会失效，
       * 导致 bakeBox 更新到副本、选中框/合成仍用旧 rect。 */
      const box = clampBox(raw || defaultBox('b' + (i + 1)));
      if (!box.id || seen.has(box.id)) box.id = 'b' + (i + 1);
      let id = box.id, k = 1;
      while (seen.has(id)) id = box.id + '_' + (k++);
      box.id = id; seen.add(id);
      return box;
    });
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
        o.anchor = { mode: 'center' };
      } else {
        o.arcRadius = 0.33;
      }
    }
    const h = o.heightOffset;
    o.heightOffset = (typeof h === 'number' && h <= 0.3) ? clamp(h / 0.3, 0, 1, 0.2) : clamp(h, 0, 1, 0.2);
    o._v = 2;
    return o;
  }

  /* v2 → v3：一层一条 content → boxes[0]；幂等；旧字段保留在层与 box.legacy */
  function migrateV2toV3(o) {
    if (o._v >= 3) {
      if (!Array.isArray(o.boxes)) o.boxes = [boxFromLayer(o)];
      o.boxes = o.boxes.map((b, i) =>
        clampBox(Object.assign(defaultBox('b' + (i + 1)), b || {})));
      return o;
    }
    o.boxes = [boxFromLayer(o)];
    o._v = 3;
    return o;
  }

  function clampBox(b) {
    b = b || defaultBox();
    b.id = typeof b.id === 'string' && b.id ? b.id : 'b1';
    b.name = typeof b.name === 'string' ? b.name : '';
    b.z = num(b.z, 0);
    b.visible = b.visible !== false;
    b.locked = b.locked === true;

    const r = b.rect = Object.assign({ x: 0.4, y: 0.44, w: 0.2, h: 0.12 }, b.rect || {});
    r.x = clamp(r.x, -1, 2, 0.4);
    r.y = clamp(r.y, -1, 2, 0.44);
    r.w = clamp(Math.abs(num(r.w, 0.2)), BOX_MIN_UV, BOX_MAX_UV, 0.2);
    r.h = clamp(Math.abs(num(r.h, 0.12)), BOX_MIN_UV, BOX_MAX_UV, 0.12);

    b.rotation = normDeg(b.rotation);
    b.scale = clamp(b.scale, 0.1, 10, 1);
    b.stretchX = clamp(b.stretchX, 0.25, 4, 1);
    b.stretchY = clamp(b.stretchY, 0.25, 4, 1);

    b.content = clampContent(b.content);
    b.fontSize = clamp(b.fontSize, 8, 400, 64);
    b.letterSpacing = clamp(b.letterSpacing, -20, 60, 0);
    b.lineHeight = clamp(b.lineHeight, 0.8, 2.4, 1.2);
    b.align = ALIGNS.includes(b.align) ? b.align : 'center';
    b.valign = VALIGNS.includes(b.valign) ? b.valign : 'middle';
    b.overflow = OVERFLOWS.includes(b.overflow) ? b.overflow : 'wrap';
    if (typeof b.font !== 'string' || !b.font) b.font = 'sans-serif';
    if (typeof b.weight !== 'string' || !b.weight) b.weight = 'bold';

    const as = b.autoShrink = Object.assign({ on: true, minFontSize: 20 }, b.autoShrink || {});
    as.on = as.on !== false;
    as.minFontSize = clamp(as.minFontSize, 6, Math.min(b.fontSize, 120), 20);

    const st = b.stroke = Object.assign({ width: 0, color: '#000000' }, b.stroke || {});
    st.width = clamp(st.width, 0, 24, 0);
    st.color = hex(st.color, '#000000');
    const ol = b.outline = Object.assign({ on: false, width: 6, color: '#000000' }, b.outline || {});
    ol.on = ol.on === true;
    ol.width = clamp(ol.width, 0, 24, 6);
    ol.color = hex(ol.color, '#000000');
    const sh = b.shadow = Object.assign({ blur: 0, dx: 0, dy: 0, color: '#000000', alpha: 0.35 }, b.shadow || {});
    sh.blur = clamp(sh.blur, 0, 40, 0);
    sh.dx = clamp(sh.dx, -40, 40, 0);
    sh.dy = clamp(sh.dy, -40, 40, 0);
    sh.color = hex(sh.color, '#000000');
    sh.alpha = clamp(sh.alpha, 0, 1, 0.35);
    const f = b.fill = Object.assign({ type: 'solid', color: '#ffcc66' }, b.fill || {});
    if (f.type === 'gradient') {
      f.type = 'gradient';
      f.from = hex(f.from, '#ffcc66');
      f.to = hex(f.to, '#b8860b');
      f.angle = clamp(f.angle, -180, 180, 0);
    } else {
      b.fill = { type: 'solid', color: hex(f.color, '#ffcc66') };
    }

    /* 材质槽 0..TOTAL_SLOTS-1（2026-12-03：新增木制槽 9）。
     * 上限 15 由图集 A 通道的 4 位决定；materials 尚未加载时退回 16，不能让 clampBox 抛错。 */
    const maxSlot = (NS.materials && NS.materials.TOTAL_SLOTS ? NS.materials.TOTAL_SLOTS : 16) - 1;
    /* 平涂别名与槽位双向同步（方案 3.3）：
     *   materialFx='flat' ⇒ material=7；material=7 ⇒ materialFx='flat'。
     * 注意：**写入材质时必须走 setMaterialSlot()**，它会在换成非 7 的槽时清掉别名；
     * 若直接 `b.material = n` 而别名还在，这里会把人改回 7 —— 表现为「选了材质没反应」。 */
    if (b.materialFx === 'flat') b.material = 7;
    else b.material = Math.round(clamp(b.material, 0, maxSlot, 0));
    /* v2：有 matId（渐变材质）时，material/materialFx 已不参与渲染，不再回写别名，
     * 否则 setTextMaterialId 清掉的 materialFx 会在下一次 clampBox 时被重新设回。 */
    if (b.matId != null) {
      delete b.materialFx;
    } else if (b.material === 7) b.materialFx = 'flat';
    else delete b.materialFx;

    /* 材质（v2 径向渐变）：matId 必须是字符串或 null；gradBoost 0.25..4 或 null。
     * 未知 id 由 setTextMaterialId 负责回退，这里只做类型规整，避免旧快照带入脏数据。 */
    if (typeof b.matId !== 'string' || !b.matId) b.matId = null;
    if (b.gradBoost == null) b.gradBoost = null;
    else {
      const gb = Number(b.gradBoost);
      b.gradBoost = Number.isFinite(gb) ? clamp(gb, 0.25, 4, 1) : null;
    }
    b.heightOffset = clamp(b.heightOffset, 0, 1, 0.2);
    b.fit = b.fit === 'fixed' ? 'fixed' : (b.fit === 'text' ? 'text' : (b.content ? 'fixed' : 'text'));
    b.legacy = b.legacy && typeof b.legacy === 'object' ? b.legacy : {};

    const lay = b.layout = normalizeLayout(b.layout, b.legacy);
    lay.kind = LAYOUT_KINDS.includes(lay.kind) ? lay.kind : 'straight';

    if (!b.legacy || typeof b.legacy !== 'object' || Array.isArray(b.legacy)) b.legacy = {};
    return b;
  }

  /* 序列化：深拷贝（不做字段裁剪，未知字段原样带上 → 1:1 往返） */
  function serialize(layers) {
    return (layers || []).map(l => clone(l));
  }

  /* 反序列化：v1→v2→v3 + 缺省字段补齐 + 约束夹紧；未知字段保留；非法输入返回空数组 */
  function deserialize(json) {
    let arr;
    try { arr = typeof json === 'string' ? JSON.parse(json) : json; } catch (err) { return []; }
    if (!Array.isArray(arr)) return [];
    return arr.map(o => {
      const raw = Object.assign({}, o || {});
      migrateV1toV2(raw);
      migrateV2toV3(raw);
      const merged = Object.assign(defaultLayer(raw.id), raw);
      return clampLayer(merged);
    });
  }

  /* 锚点统一解析：三种 mode 收敛为画布中心 {cx, cy}（UV 0..1） */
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

  /* 层级形状级脏标记（v2 兼容） */
  function isDirtyShape(prev, next) {
    return SHAPE_KEYS.some(k => JSON.stringify(prev && prev[k]) !== JSON.stringify(next && next[k]));
  }

  /* 框级形状签名：只含「改了就需重烘」的字段；x/y/rotation/material/heightOffset 不在内 */
  function boxShapeSig(b) {
    if (!b) return '';
    return JSON.stringify([
      b.content, b.font, b.weight, b.fontSize, b.letterSpacing, b.lineHeight,
      b.align, b.valign, b.autoShrink, b.overflow, b.fill, b.stroke, b.shadow,
      b.outline,
      b.layout, b.fit, b.stretchX, b.stretchY, b.rect && b.rect.w, b.rect && b.rect.h,
    ]);
  }
  function isDirtyBoxShape(prev, next) {
    return boxShapeSig(prev) !== boxShapeSig(next);
  }
  function layerShapeSig(l) {
    return (l && l.boxes ? l.boxes : []).map(boxShapeSig).join('|');
  }

  /**
   * 写入材质槽（**唯一入口**，2026-12-03）。
   *
   * 为什么不能直接 `box.material = n`：clampBox 里 materialFx 与 material 是双向同步的，
   * 若此前选过「无材质（平涂）」留下 materialFx='flat'，那么直接赋任意槽位都会被
   * clampBox 改回 7 —— 用户看到的就是「选了材质没反应」。本函数先清别名再写槽，杜绝该情况。
   *
   * @param {object} box 文本框
   * @param {number} slot 目标材质槽（0 = 跟随，1..6/9 = 预设，7 = 平涂）
   * @returns {number} 实际写入并 clamp 后的槽位
   */
  function setMaterialSlot(box, slot) {
    if (!box) return 0;
    const maxSlot = (NS.materials && NS.materials.TOTAL_SLOTS ? NS.materials.TOTAL_SLOTS : 16) - 1;
    const n = Math.round(Math.min(maxSlot, Math.max(0, Number(slot) || 0)));
    /* 先清别名，再写槽：顺序不能反，否则 clampBox 会以别名为准 */
    delete box.materialFx;
    box.material = n;
    clampBox(box);
    return box.material;
  }

  /* ==================== 文本材质（v2：特征色径向渐变） ==================== */

  /**
   * 旧材质槽位（0..15，LUT 时代）→ 新 matId。
   * 用途：旧快照迁移。0/7（跟随/平涂）→ null（纯色）。未知槽位 → null。
   * @param {number} slot 旧槽位
   * @returns {string|null}
   */
  function migrateMaterialSlot(slot) {
    const n = Number(slot);
    if (!Number.isFinite(n)) return null;
    const MAP = {
      1: 'brushed-copper',
      2: 'brushed-silver',
      3: 'gold-foil',
      4: 'platinum',
      5: 'diamond-facet',
      6: 'lazer-holo',
      9: 'wood-grain',
    };
    return Object.prototype.hasOwnProperty.call(MAP, n) ? MAP[n] : null;
  }

  /**
   * 把「旧 material 槽位」迁移成新 matId（幂等，可反复调用）。
   * 已有 matId 的框不动（新数据）。
   * @param {object} box
   * @returns {object} 同一个 box
   */
  function migrateBoxMaterial(box) {
    if (!box) return box;
    if (box.matId == null) {
      /* materialFx='flat' 或 material=7 都是「纯色」 */
      box.matId = (box.materialFx === 'flat') ? null : migrateMaterialSlot(box.material);
      if (box.matId == null) box.matId = null;
    }
    return box;
  }

  /**
   * 写入文本材质（**唯一入口**，2026-12-03 v2）。
   *
   * 为什么必须走它：clampBox 里 materialFx='flat' 会强制把 material 改回 7，
   * 若直接赋新材质而别名还在，会被静默改回平涂（历史故障）。本函数先清别名再写。
   *
   * @param {object} box 文本框
   * @param {string|null} id 材质 id；null = 纯色填充
   * @returns {string|null} 实际生效的 matId（未知 id 回退 null）
   */
  function setTextMaterialId(box, id) {
    if (!box) return null;
    let next = null;
    if (typeof id === 'string' && id) {
      /* 有材质表时校验 id 合法；表未加载时先接受（后续 clamp 兜底） */
      const idx = (NS.textMaterials && NS.textMaterials.indexOf)
        ? NS.textMaterials.indexOf(id) : -1;
      next = (idx >= 0 || !NS.textMaterials) ? id : null;
    }
    delete box.materialFx;
    box.matId = next;
    clampBox(box);
    return box.matId;
  }

  NS.textLayers = {
    defaultLayer, defaultBox, createPresets, serialize, deserialize, resolveAnchor,
    isDirtyShape, isDirtyBoxShape, boxShapeSig, layerShapeSig,
    clampLayer, clampBox, setMaterialSlot,
    setTextMaterialId, migrateMaterialSlot, migrateBoxMaterial,
    migrateV1toV2, migrateV2toV3, boxFromLayer,
    boxPresetForLayout, moveIdTo,
    SHAPE_KEYS, BOX_SHAPE_KEYS, CONTENT_MAX, LAYOUT_KINDS, BOX_MAX, LAYER_MAX, BASE,
  };
})();
