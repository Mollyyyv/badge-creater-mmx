/*!
 * ui.js — 工作台界面交互（砺安浅色主题 · 三栏变体 B）
 * 面板控件：SVG 上传（拖拽）、滑块+数值输入双向联动、材质/纹路选择与细调、
 *           立体参数、光源方向拖拽圆盘与仰角/方位角输入、预览分辨率、SDF 调试、
 *           导出、缩放、快照面板、折叠持久化
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  let state = null;
  let handlers = null;
  /* 当前选中图案项（多图案栈：ui 只读视图，写操作走 handlers） */
  function activePattern() {
    if (!state || !Array.isArray(state.patternItems)) return null;
    return state.patternItems.find(p => p.id === state.activePatternId)
      || state.patternItems[state.patternItems.length - 1] || null;
  }
  let diskCtx = null;
  let thumbUrl = null;
  let toastTimer = null;
  let texSliderEls = {};
  let layerSliderEls = {};
  let lightSliderEls = {};
  let shapeSliderEls = {};
  let baseSliderEls = {};
  let matSliderEls = {};
  let lineSliderEls = {};
  let baseFillColorInput = null;
  let baseFillHexInput = null;
  let lightColorInput = null;
  let lightColorHexInput = null;
  let fillColorInput = null;
  let fillColorHexInput = null;
  let regionColorInput = null;
  let regionColorHexInput = null;
  let regionBatchColorInput = null;
  let regionBatchColorHexInput = null;
  let regionHeightSlider = null;
  let lightElevInput = null;
  let lightAzimInput = null;
  let selectedSnapshotId = null;
  let pendingSnapshotConfirm = null;
  let sideTabSetter = null;

  const $ = id => document.getElementById(id);
  const el = (tag, cls) => { const e = document.createElement(tag); if (cls) e.className = cls; return e; };

  const TEX_OPTIONS = [
    { v: 0, label: '无纹路' },
    { v: 1, label: '同心圆螺纹' },
    { v: 2, label: '竖向拉丝纹' },
    { v: 3, label: '斜向拉丝纹' },
  ];

  const SLIDERS = {
    tex: {
      density: { label: '密度', min: 2, max: 48, step: 1, show: [1, 2, 3] },
      depth: { label: '凹凸深度', min: 0, max: 8, step: 0.1, show: [1, 2, 3] },
      blur: { label: '模糊度', min: 0, max: 1, step: 0.01, show: [2, 3] },
      angle: { label: '角度 °', min: -90, max: 90, step: 1, show: [3] },
      falloff: { label: '衰减', min: 0, max: 2, step: 0.05, show: [1] },
    },
    layer: {
      chamferWidth: { label: '倒角宽度', min: 2, max: 80, step: 1 },
      chamferHeight: { label: '倒角高度', min: 0, max: 40, step: 0.5 },
      chamferFalloff: { label: '倒角峰值', min: 0.1, max: 0.7, step: 0.01 },
      reliefHeight: { label: '浮雕高度', min: 0, max: 30, step: 0.5 },
      reliefSoft: { label: '浮雕软边', min: 4, max: 120, step: 1 },
      baseHeight: { label: '底板高度', min: 0, max: 20, step: 0.5 },
      depthScale: { label: '立体深度', min: 0.2, max: 2.5, step: 0.05 },
    },
    light: {
      intensity: { label: '主光强度', min: 0, max: 3, step: 0.05 },
      ambient: { label: '环境光', min: 0, max: 1.5, step: 0.05 },
      fill: { label: '补光强度', min: 0, max: 1.5, step: 0.05 },
    },
    /* 图案层独立变换（px@2048 基准，纯 UV 变换零 SDF 重算） */
    shape: {
      offsetX: { label: '图案位置 X', min: -1024, max: 1024, step: 1 },
      offsetY: { label: '图案位置 Y', min: -1024, max: 1024, step: 1 },
      scale: { label: '图案缩放', min: 0.2, max: 4, step: 0.05 },
      rotation: { label: '图案旋转 °', min: -180, max: 180, step: 1 },
    },
    /* 底板层：大小/位置/旋转为图层变换（零重建）；边框宽度为几何参数（重建底座 SDF） */
    base: {
      scale: { label: '底板大小', min: 0.2, max: 4, step: 0.02 },
      rotation: { label: '底板旋转 °', min: -180, max: 180, step: 1 },
      offsetX: { label: '底板位置 X', min: -1024, max: 1024, step: 1 },
      offsetY: { label: '底板位置 Y', min: -1024, max: 1024, step: 1 },
      borderWidth: { label: '边框宽度', min: 0, max: 120, step: 1 },
    },
    /* 材质精细参数（覆盖当前预设的四个可调通道） */
    mat: {
      specular: { label: '高光', min: 0, max: 1, step: 0.01 },
      metallic: { label: '金属度', min: 0, max: 1, step: 0.01 },
      roughness: { label: '粗糙', min: 0, max: 1, step: 0.01 },
      shininess: { label: '光泽', min: 1, max: 200, step: 1 },
    },
    /* 线稿材质增强（细线专用；粗实心图案自动不生效） */
    line: {
      boost: { label: '增强强度', min: 0, max: 1, step: 0.05 },
      relief: { label: '线条立体感', min: 0, max: 1, step: 0.05 },
    },
    /* 区域检查器：区域高度偏移（px@2048 基准，R9） */
    region: {
      height: { label: '区域高度 px', min: 0, max: 40, step: 0.5 },
    },
  };

  const TEX_KEYMAP = { density: 'texDensity', depth: 'texDepth', blur: 'texBlur', angle: 'texAngle', falloff: 'texFalloff' };
  const LIGHT_KEYMAP = { intensity: 'lightIntensity', ambient: 'ambientLight', fill: 'fillIntensity' };
  const SHAPE_KEYMAP = { offsetX: 'patternOffsetX', offsetY: 'patternOffsetY', scale: 'patternScale', rotation: 'patternRotation' };
  const BASE_KEYMAP = { scale: 'baseScale', rotation: 'baseRotation', offsetX: 'baseOffsetX', offsetY: 'baseOffsetY', borderWidth: 'baseBorderWidth' };
  const MAT_KEYMAP = { specular: 'matSpecular', metallic: 'matMetallic', roughness: 'matRoughness', shininess: 'matShininess' };
  const LINE_KEYMAP = { boost: 'lineBoost', relief: 'lineRelief' };

  /* 底座底色快捷取色（预设常用徽章底色） */
  const FILL_SWATCH_COLORS = ['#8060D6', '#5B3FA8', '#1F6FB2', '#B23B3B', '#2E8B57', '#C9872E', '#E8E2D0', '#22262E'];

  /* 折叠状态持久化 */
  const COLLAPSE_KEY = 'badge.panelCollapse';
  const SNAP_PANEL_KEY = 'badge.snapshotPanelOpen';

  /* ---------- 工具 ---------- */

  function fmtVal(v, step) {
    if (step >= 1) return String(Math.round(v));
    if (step >= 0.1) return v.toFixed(1);
    return v.toFixed(2);
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function rgbToHex(rgb) {
    const h = v => Math.round(v * 255).toString(16).padStart(2, '0');
    return '#' + h(rgb[0]) + h(rgb[1]) + h(rgb[2]);
  }

  function hexToRgb01(hex) {
    const n = parseInt(hex.replace('#', ''), 16);
    return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255];
  }

  function clampRange(v, min, max) {
    return Math.min(max, Math.max(min, v));
  }

  /* ---------- 滑块 + 数值输入双向联动 ---------- */

  function makeSlider(parent, cfg, paramKey, onChange) {
    const row = el('div', 'slider-ctrl');
    const lbl = el('span', 'lbl');
    lbl.textContent = cfg.label;
    const slider = el('input');
    slider.type = 'range';
    slider.min = cfg.min; slider.max = cfg.max; slider.step = cfg.step;
    slider.value = cfg.value;
    const num = el('input', 'num');
    num.type = 'number';
    num.min = cfg.min; num.max = cfg.max; num.step = cfg.step;
    num.value = fmtVal(cfg.value, cfg.step);

    const snap = v => {
      const c = clampRange(v, cfg.min, cfg.max);
      const inv = 1 / cfg.step;
      return Math.round(c * inv) / inv;
    };
    let lastValid = snap(cfg.value);
    const emit = onChange || (v => handlers.onParam(paramKey, v));

    slider.addEventListener('input', () => {
      const v = snap(+slider.value);
      num.value = fmtVal(v, cfg.step);
      lastValid = v;
      emit(v);
    });

    const commit = () => {
      const raw = num.value.trim();
      const v = Number(raw);
      if (raw === '' || !Number.isFinite(v)) {
        num.value = fmtVal(lastValid, cfg.step);
        toast('请输入有效数值', 'warn');
        return;
      }
      const c = snap(v);
      const outOfRange = Math.abs(c - v) > cfg.step * 1e-3;
      num.value = fmtVal(c, cfg.step);
      slider.value = c;
      lastValid = c;
      if (outOfRange) toast('参数超出取值范围，已自动钳制', 'warn');
      emit(c);
    };
    num.addEventListener('change', commit);
    num.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); commit(); } });

    row.append(lbl, slider, num);
    parent.appendChild(row);
    return {
      row, slider, num, cfg,
      set(v) { const c = snap(v); slider.value = c; num.value = fmtVal(c, cfg.step); lastValid = c; },
    };
  }

  /* ---------- 颜色 + 色值输入 ---------- */

  function makeColorControl(container, label, initialHex, onChange) {
    const row = el('div', 'ctrl-row');
    const lbl = el('span', 'lbl');
    lbl.textContent = label;
    const colorInput = el('input');
    colorInput.type = 'color';
    colorInput.value = initialHex;
    const hexInput = el('input', 'hex-input');
    hexInput.type = 'text';
    hexInput.maxLength = 7;
    hexInput.spellcheck = false;
    hexInput.value = initialHex.toUpperCase();
    colorInput.addEventListener('input', () => {
      hexInput.value = colorInput.value.toUpperCase();
      onChange(colorInput.value);
    });
    hexInput.addEventListener('change', () => {
      let v = hexInput.value.trim();
      if (!/^#?[0-9a-fA-F]{6}$/.test(v)) {
        hexInput.value = colorInput.value.toUpperCase();
        toast('请输入合法的 6 位十六进制色值', 'warn');
        return;
      }
      if (v[0] !== '#') v = '#' + v;
      v = v.toLowerCase();
      colorInput.value = v;
      hexInput.value = v.toUpperCase();
      onChange(v);
    });
    row.append(lbl, colorInput, hexInput);
    container.appendChild(row);
    return {
      colorInput, hexInput,
      set(hex) { colorInput.value = hex.toLowerCase(); hexInput.value = hex.toUpperCase(); },
    };
  }

  /* ---------- 材质 / 纹路 ---------- */

  function refreshMatSliders(m) {
    if (!matSliderEls.specular) return;
    const mat = m || (state && state.mat) || {};
    for (const k of Object.keys(SLIDERS.mat)) {
      if (mat[k] != null) matSliderEls[k].set(mat[k]);
    }
  }

  /* 材质面板回填：读「编辑目标」（整体 = state.mat，图案态 = 该图案 effective 材质） */
  function updateMat() {
    const info = editTargetMaterialInfo();
    const m = info.material || (state && state.mat);
    if (!m || !$('mat-dot')) return;
    const dot = $('mat-dot');
    dot.style.background = m.hologram
      ? 'conic-gradient(#f55, #fa5, #ff5, #5f5, #5ff, #55f, #f5f, #f55)'
      : `rgb(${m.baseColor.join(',')})`;
    $('mat-name').textContent = m.name;
    $('mat-desc').textContent = m.hologram
      ? `全息 · 色散 ${m.hologramStrength} · 滚动 ${m.hueShiftSpeed}`
      : `高光 ${m.specular} · 金属 ${m.metallic} · 粗糙 ${m.roughness} · 光泽 ${m.shininess}`;
    /* 下拉：图案独立时显示该图案的 key；跟随整体时显示整体 key */
    const selMat = $('sel-mat');
    if (selMat && state) {
      const key = m.key || (state.mat && state.mat.key) || 'gold';
      if (selMat.value !== key) selMat.value = key;
    }
    refreshMatSliders(m);
    updatePatternScopeBadges();
  }

  function updateTexVisibility() {
    const info = editTargetTexInfo();
    const t = (info.tex || (state && state.tex) || { type: 1 });
    for (const k of Object.keys(texSliderEls)) {
      texSliderEls[k].row.style.display = SLIDERS.tex[k].show.includes(t.type) ? '' : 'none';
      if (t[k] != null) texSliderEls[k].set(t[k]);
    }
    const selTex = $('sel-tex');
    if (selTex && t.type != null && String(selTex.value) !== String(t.type)) selTex.value = String(t.type);
    const selScope = $('sel-tex-scope');
    if (selScope && t.scope != null && String(selScope.value) !== String(t.scope)) selScope.value = String(t.scope);
    updatePatternScopeBadges();
  }

  /* ---------- 线稿材质增强 ---------- */

  function updateLineArt() {
    if (!lineSliderEls.boost || !state.lineArt) return;
    $('chk-line-art').checked = state.lineArt.enabled;
    setSlider(lineSliderEls.boost, state.lineArt.boost);
    setSlider(lineSliderEls.relief, state.lineArt.relief);
    const ap = activePattern();
    const stats = ap && ap.sdf && ap.sdf.inkStats;
    if (!stats || !(stats.typicalHalfWidth > 0)) {
      $('line-art-status').textContent = '墨线厚度：—（等待距离场生成）';
      return;
    }
    /* 归一化到 2048 基准，与着色器判定同口径 */
    const hw = stats.typicalHalfWidth * (2048 / ap.sdf.res);
    const isLine = hw < 30;
    $('line-art-status').textContent =
      `墨线典型半宽 ${hw.toFixed(1)}px@2048 · ${isLine ? '已识别为线稿，自动增强' : '粗实心图案，保持原有立体参数'}`;
  }

  /* ---------- 底座面板 ---------- */

  function updateBaseMat() {
    const m = NS.materials.PRESETS[state.base.borderMaterial] || NS.materials.PRESETS.gold;
    const dot = $('base-mat-dot');
    dot.style.background = m.hologram
      ? 'conic-gradient(#f55, #fa5, #ff5, #5f5, #5ff, #55f, #f5f, #f55)'
      : `rgb(${m.baseColor.join(',')})`;
    $('base-mat-name').textContent = m.name;
    $('base-mat-desc').textContent = m.hologram
      ? `全息 · 色散 ${m.hologramStrength} · 滚动 ${m.hueShiftSpeed}`
      : `高光 ${m.specular} · 金属 ${m.metallic} · 粗糙 ${m.roughness} · 光泽 ${m.shininess}`;
  }

  function updateBaseFill() {
    if (!baseFillColorInput) return;
    const hex = rgbToHex(state.base.fillColor);
    baseFillColorInput.value = hex;
    baseFillHexInput.value = hex.toUpperCase();
  }

  function updateBase() {
    if (!baseSliderEls.scale) return; // 尚未初始化
    $('chk-base').checked = state.base.enabled;
    $('sel-base-shape').value = state.base.shape;
    $('sel-base-material').value = state.base.borderMaterial;
    $('sel-base-debug').value = String(state.baseDebug || 0);
    const selBaseClip = $('sel-base-clip');
    if (selBaseClip) selBaseClip.value = state.clipMode || 'solid';
    setSlider(baseSliderEls.scale, state.baseTransform.scale);
    setSlider(baseSliderEls.rotation, state.baseTransform.rotation);
    setSlider(baseSliderEls.offsetX, state.baseTransform.x);
    setSlider(baseSliderEls.offsetY, state.baseTransform.y);
    setSlider(baseSliderEls.borderWidth, state.base.borderWidth);
    updateBaseMat();
    updateBaseFill();
  }

  /* 图层变换滑块刷新（滚轮缩放 / 拖拽移动后同步 UI） */
  /* 当前编辑目标的变换对象（整体 / 单项由 main 的 editTargetTransform 判定）。
   * UI 侧一律经此读取，不再自行判断 patternEditTarget —— 否则读侧与写侧会漂移：
   * applyParam 按 target 写、这里却永远读单项，导致「整体缩放后面板显示单项值」。 */
  function editTargetPt() {
    const fn = handlers && handlers.getEditTargetTransform;
    return (typeof fn === 'function' ? fn() : null)
      || { x: 0, y: 0, scale: 1, rotation: 0 };
  }

  function updateTransforms() {
    if (!shapeSliderEls.offsetX) return;
    const pt = editTargetPt();
    setSlider(shapeSliderEls.offsetX, pt.x);
    setSlider(shapeSliderEls.offsetY, pt.y);
    setSlider(shapeSliderEls.scale, pt.scale);
    setSlider(shapeSliderEls.rotation, pt.rotation);
    /* 「作用于」提示：让用户随时知道当前滑块调的是整体还是某个图案 */
    const hint = document.getElementById('edit-target-hint');
    if (hint) {
      const st = state || {};
      const ap = activePattern();
      const isItem = st.patternEditTarget === 'item' && ap;
      hint.textContent = isItem
        ? '作用于：图案 · ' + ((st.patternItems || []).indexOf(ap) + 1)
        : '作用于：图案层整体';
    }
    updatePatternScopeBadges();
    if (baseSliderEls.scale) {
      setSlider(baseSliderEls.scale, state.baseTransform.scale);
      setSlider(baseSliderEls.rotation, state.baseTransform.rotation);
      setSlider(baseSliderEls.offsetX, state.baseTransform.x);
      setSlider(baseSliderEls.offsetY, state.baseTransform.y);
    }
  }

  /* ---------- 材质 / 纹路 作用域徽标（跟随整体 ↔ 独立） ---------- */

  function editTargetMaterialInfo() {
    const fn = handlers && handlers.getEditTargetMaterialInfo;
    if (typeof fn === 'function') { try { return fn(); } catch (e) { /* 回落 */ } }
    return { scope: 'group', item: null, material: state ? state.mat : null, isFollowing: true, isIndependent: false, label: '图案层整体' };
  }

  function editTargetTexInfo() {
    const fn = handlers && handlers.getEditTargetTexInfo;
    if (typeof fn === 'function') { try { return fn(); } catch (e) { /* 回落 */ } }
    return { scope: 'group', item: null, tex: state ? state.tex : null, isFollowing: true, isIndependent: false, label: '图案层整体' };
  }

  const TEX_TYPE_LABELS = { 0: '无', 1: '同心圆', 2: '竖向拉丝', 3: '斜向拉丝' };

  function updatePatternScopeBadges() {
    const m = editTargetMaterialInfo();
    const t = editTargetTexInfo();
    const matBadge = $('mat-scope-badge');
    const texBadge = $('tex-scope-badge');
    const matReset = $('btn-mat-scope-reset');
    const texReset = $('btn-tex-scope-reset');
    const isItem = m.scope === 'item';
    if (matBadge) {
      const name = (m.material && m.material.name) || '—';
      matBadge.textContent = !isItem
        ? '材质：对全部图案生效'
        : (m.isIndependent ? '材质：独立（' + name + '）' : '材质：跟随整体（' + name + '）');
      matBadge.classList.toggle('independent', isItem && !!m.isIndependent);
      matBadge.title = isItem
        ? (m.isIndependent ? '该图案使用独立材质，其他图案不受影响' : '该图案使用图案层整体的材质')
        : '整体材质：所有「跟随整体」的图案一起变化';
    }
    if (texBadge) {
      const tv = t.tex || {};
      const typeLabel = TEX_TYPE_LABELS[tv.type] || '—';
      texBadge.textContent = !isItem
        ? '纹路：对全部图案生效'
        : (t.isIndependent ? '纹路：独立（' + typeLabel + '）' : '纹路：跟随整体（' + typeLabel + '）');
      texBadge.classList.toggle('independent', isItem && !!t.isIndependent);
    }
    if (matReset) matReset.disabled = !(isItem && m.isIndependent);
    if (texReset) texReset.disabled = !(isItem && t.isIndependent);
  }

  /* ---------- 文本图层面板 ---------- */

  let textSliders = {};        // 通用参数滑块（旋转 / 字号 / 字距 / 行高 / 角度 / 半径 / x / y …）
  let textAnchorSliders = {};  // 锚点滑块（按 mode 显隐）
  let textDraft = null;        // 内容草稿（状态机在 js/text-commit.js）；换层/换内容时重置

  const TEXT_SLIDERS = {
    fontSize: { label: '字号', min: 8, max: 400, step: 1 },
    letterSpacing: { label: '字距', min: -20, max: 60, step: 1 },
    rotation: { label: '整体旋转 °', min: -180, max: 180, step: 1 },
    lineHeight: { label: '行高', min: 0.8, max: 2.4, step: 0.05 },
    /* 角度约定：0° = 正上方，角度增大 = 顺时针 */
    startAngle: { label: '起始角 °（0=正上）', min: -360, max: 360, step: 1 },
    endAngle: { label: '结束角 °（0=正上）', min: -360, max: 360, step: 1 },
    arcRadius: { label: '弧半径', min: 0.15, max: 0.48, step: 0.005 },
    heightOffset: { label: '字面高度', min: 0, max: 1, step: 0.01 },
    minFontSize: { label: '最小字号', min: 6, max: 120, step: 1 },
  };
  const TEXT_ANCHOR_SLIDERS = {
    radius: { label: '半径', min: 0.1, max: 0.55, step: 0.005 },
    angleDeg: { label: '角度 °', min: -180, max: 180, step: 1 },
    x: { label: '锚点 X', min: 0, max: 1, step: 0.005 },
    y: { label: '锚点 Y', min: 0, max: 1, step: 0.005 },
  };

  function currentTextLayer() {
    if (!state || !state.textLayers) return null;
    return state.textLayers.find(l => l.id === state.textSelection) || null;
  }

  function currentTextBox() {
    const l = currentTextLayer();
    if (!l || !l.boxes || !l.boxes.length) return null;
    const ids = state.selectedBoxIds || [];
    return l.boxes.find(b => ids.includes(b.id)) || l.boxes[0];
  }

  /* 文本阴影控件（单层灰色复制偏移）：对所有槽位显示；值来自全局 state.textShadow
   *（maxDist / alpha / color / offset；旧快照的 maxLenRatio/len 由 NS.textShadow.params 换算） */
  function updateTextShadowRow(material) {
    const row = $('text-shadow-row');
    if (!row) return;
    row.style.display = '';
    const ts = (state && state.textShadow) || {};
    const p = NS.textShadow ? NS.textShadow.params(ts) : null;
    const set = (id, v) => { const n = $(id); if (n && document.activeElement !== n) n.value = v; };
    const chk = $('chk-text-shadow');
    if (chk) chk.checked = ts.on !== false;
    const maxDist = (typeof ts.maxDist === 'number') ? ts.maxDist
      : (typeof ts.maxLenRatio === 'number' ? ts.maxLenRatio * 80
        : (typeof ts.len === 'number' ? ts.len : 48));
    const alpha = Number.isFinite(ts.alpha) ? ts.alpha : 0.55;
    set('text-shadow-len', maxDist); set('text-shadow-len-num', maxDist);
    set('text-shadow-alpha', alpha); set('text-shadow-alpha-num', alpha);
    set('text-shadow-off-x', Number.isFinite(ts.offsetX) ? ts.offsetX : 0);
    set('text-shadow-off-y', Number.isFinite(ts.offsetY) ? ts.offsetY : 0);
    const c = (p && p.color) || ts.color || [0.45, 0.45, 0.45];
    const hex = '#' + c.map(v => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0')).join('');
    set('text-shadow-color', hex);
  }

  /* 文本面板全量刷新：层列表 / 控件值 / 按 mode 与 layoutMode 显隐 */
  function updateTextPanel() {
    if (!state || !state.textLayers) return;
    /* 层列表由侧栏 layer-stack 渲染（旧 #sel-text-layer 下拉已随 2026-12-03 侧栏重构移除，
     * 2026-12-07 清掉这里对它的死分支：`$('sel-text-layer')` 恒为 null） */
    const layers = state.textLayers;
    const l = currentTextLayer();
    const disabled = !l;
    /* 已移除的旧面板控件（text-name / text-visible / btn-text-* / sel-text-layer）不再列入 */
    const ids = ['text-content', 'sel-text-anchor', 'sel-text-layout',
      'sel-text-orient', 'sel-text-overflow', 'sel-text-material',
      'sel-text-font', 'sel-text-weight', 'sel-text-filltype', 'text-fill-color', 'text-fill-val',
      'text-grad-to', 'text-grad-val', 'text-stroke-w', 'text-stroke-color', 'text-autoshrink',
      'btn-text-add-box', 'btn-layer-del', 'btn-layer-dup', 'btn-text-fit', 'btn-text-stretch-reset',
      'btn-box-dup', 'btn-box-del', 'btn-box-center-h', 'btn-box-center-v',
      'text-warp-strength', 'text-warp-strength-num', 'text-ring-radius', 'text-ring-radius-num',
      'text-ring-start', 'text-ring-start-num', 'sel-text-ring-dir', 'sel-text-ring-spread',
      'text-flow-angle', 'text-flow-angle-num', 'text-glyph-skew', 'text-glyph-skew-num'];
    ids.forEach(id => { const e = $(id); if (e) e.disabled = disabled; });
    Object.values(textSliders).forEach(s => { s.slider.disabled = disabled; s.num.disabled = disabled; });
    Object.values(textAnchorSliders).forEach(s => { s.slider.disabled = disabled; s.num.disabled = disabled; });

    if (!l) {
      $('text-status').textContent = '尚无文本图层：点「＋ 文本层」开始';
      $('text-anchor-sliders').style.display = 'none';
      updateLayerStack();
      if (NS.selectionOverlay) NS.selectionOverlay.render();
      return;
    }

    const ab = currentTextBox();
    if (document.activeElement !== $('text-content')) $('text-content').value = ab ? ab.content || '' : (l.content || '');
    /* 草稿必须与当前层/当前框对齐：换层/换框后残留的旧草稿会被提交到错误的框 */
    if (!textDraft || textDraft.id !== l.id || textDraft.boxId !== (ab && ab.id)) {
      textDraft = NS.textCommit.create(l.id, ab ? ab.content || '' : '');
      textDraft.boxId = ab && ab.id;
    }
    const setNum = (id, v, digits) => {
      const e = $(id);
      if (!e || document.activeElement === e) return;
      e.value = digits == null ? Math.round(v) : Number(v).toFixed(digits);
    };
    if (ab) {
      setNum('text-rect-x', ab.rect.x * 2048);
      setNum('text-rect-y', ab.rect.y * 2048);
      setNum('text-rect-w', ab.rect.w * 2048);
      setNum('text-rect-h', ab.rect.h * 2048);
      setNum('text-rotation', ab.rotation || 0);
      setNum('text-font-size', ab.fontSize || 64);
    }
    const opa = l.opacity == null ? 1 : l.opacity;
    const opaEl = $('text-opacity'), opaNum = $('text-opacity-num');
    if (opaEl && document.activeElement !== opaEl) opaEl.value = opa;
    if (opaNum && document.activeElement !== opaNum) opaNum.value = opa;
    /* 层名与显隐的编辑入口在侧栏 layer-stack 卡片（双击改名 / 眼睛按钮），本面板不再回显 */
    const mode = (l.anchor && l.anchor.mode) || 'polar';
    const bx = ab || l;
    const lay = (bx && bx.layout) || {};
    const kind = lay.kind || 'straight';
    /* 2026-12-03 二期：这些「框级」控件已搬进画布浮窗（#text-float-panel），
     * 仍是静态 DOM（脚本在其后解析），但统一判空，避免日后搬动时炸掉整块回显。 */
    const setVal = (id, v) => { const e = $(id); if (e) e.value = v; };
    const setChk = (id, v) => { const e = $(id); if (e) e.checked = !!v; };
    setVal('sel-text-anchor', mode);
    /* 布局下拉回显当前框布局（带 layout: 前缀，与预设项区分） */
    setVal('sel-text-layout', 'layout:' + kind);
    document.querySelectorAll('#text-orient-chips [data-orient]').forEach(btn => {
      const on = btn.dataset.orient === (lay.orientation || 'out');
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-checked', on ? 'true' : 'false');
    });
    const isArch = kind === 'archUp' || kind === 'archDown';
    const isRing = kind === 'ring';
    const isLine = kind === 'straight' || kind === 'diagonal';
    const warpRow = $('text-warp-row');
    if (warpRow) warpRow.hidden = !isArch;
    const orientRow = $('text-orient-row');
    if (orientRow) orientRow.hidden = !(isArch || isRing);
    const ringRow = $('text-ring-row');
    if (ringRow) ringRow.hidden = !isRing;
    const ringStartRow = $('text-ring-start-row');
    if (ringStartRow) ringStartRow.hidden = !isRing;
    const ringDirRow = $('text-ring-dir-row');
    if (ringDirRow) ringDirRow.hidden = !isRing;
    const flowRow = $('text-flow-row');
    if (flowRow) flowRow.hidden = !isLine;
    const skewRow = $('text-skew-row');
    if (skewRow) skewRow.hidden = !isLine;

    const setPair = (rangeId, numId, v) => {
      const r = $(rangeId), n = $(numId);
      if (r && document.activeElement !== r) r.value = v;
      if (n && document.activeElement !== n) n.value = v;
    };
    setPair('text-warp-strength', 'text-warp-strength-num', lay.curvature == null ? 50 : lay.curvature);
    setPair('text-ring-radius', 'text-ring-radius-num', Math.round((lay.radius == null ? 0.35 : lay.radius) * 100));
    setPair('text-ring-start', 'text-ring-start-num', lay.startAngle || 0);
    setPair('text-flow-angle', 'text-flow-angle-num', lay.flowAngle || 0);
    setPair('text-glyph-skew', 'text-glyph-skew-num', lay.glyphSkew || 0);
    const dirSel = $('sel-text-ring-dir');
    if (dirSel && document.activeElement !== dirSel) dirSel.value = lay.direction || 'cw';
    const spreadSel = $('sel-text-ring-spread');
    if (spreadSel && document.activeElement !== spreadSel) spreadSel.value = lay.spread || 'full';
    const orientSel = $('sel-text-orient');
    if (orientSel && document.activeElement !== orientSel) orientSel.value = lay.orientation || 'out';
    setVal('sel-text-overflow', bx.overflow || 'shrink');
    /* v2：文字材质回显 matId（无材质 = ''）。旧数据没有 matId 时退回槽位→matId 的迁移映射，
     * 保证打开旧工程时下拉显示的是真正在渲染的那个材质。 */
    if ($('sel-text-material')) {
      let id = bx.matId || null;
      if (!id && NS.textLayers && NS.textLayers.migrateMaterialSlot) {
        id = NS.textLayers.migrateMaterialSlot(bx.material);
      }
      setVal('sel-text-material', id || '');
    }
    if ($('chk-text-mat-on')) $('chk-text-mat-on').checked = state.textMatOn !== false;
    updateTextShadowRow(bx.matId ? 1 : (bx.material || 0));
    const fontSel = $('sel-text-font');
    if (fontSel) {
      const want = bx.font || 'sans-serif';
      if (!Array.from(fontSel.options).some(o => o.value === want)) {
        const o = el('option');
        o.value = want;
        o.textContent = '自定义：' + want;
        fontSel.appendChild(o);
      }
      fontSel.value = want;
    }
    setVal('sel-text-weight', bx.weight || 'bold');
    const fill = bx.fill || { type: 'solid', color: '#ffcc66' };
    setVal('sel-text-filltype', fill.type || 'solid');
    $('text-grad-row').style.display = fill.type === 'gradient' ? '' : 'none';
    if (document.activeElement !== $('text-fill-val')) $('text-fill-val').value = (fill.color || fill.from || '#ffcc66').toUpperCase();
    setVal('text-fill-color', (fill.color || fill.from || '#ffcc66').toLowerCase());
    const to = fill.to || '#b8860b';
    if (document.activeElement !== $('text-grad-val')) $('text-grad-val').value = to.toUpperCase();
    $('text-grad-to').value = to.toLowerCase();
    setVal('text-stroke-w', (bx.stroke && bx.stroke.width) || 0);
    setVal('text-stroke-color', ((bx.stroke && bx.stroke.color) || '#000000').toLowerCase());
    const ol = bx.outline || { on: false, width: 6, color: '#000000' };
    if ($('chk-text-outline')) $('chk-text-outline').checked = ol.on === true;
    if ($('text-outline-w')) $('text-outline-w').value = ol.width == null ? 6 : ol.width;
    if ($('text-outline-color')) $('text-outline-color').value = String(ol.color || '#000000').toLowerCase();
    setChk('text-autoshrink', bx.autoShrink && bx.autoShrink.on);

    /* 滑块回填 */
    if (textSliders.fontSize) textSliders.fontSize.set(bx.fontSize);
    if (textSliders.letterSpacing) textSliders.letterSpacing.set(bx.letterSpacing || 0);
    if (textSliders.rotation) textSliders.rotation.set(bx.rotation || 0);
    if (textSliders.lineHeight) textSliders.lineHeight.set(bx.lineHeight || 1.2);
    if (textSliders.heightOffset) textSliders.heightOffset.set(bx.heightOffset == null ? 0.2 : bx.heightOffset);
    if (textSliders.minFontSize) textSliders.minFontSize.set((bx.autoShrink && bx.autoShrink.minFontSize) || 20);

    /* 锚点滑块：按 mode 显示对应两项；center 模式无参数 */
    const anchorShow = mode === 'percent' ? ['x', 'y'] : mode === 'polar' ? ['radius', 'angleDeg'] : [];
    $('text-anchor-sliders').style.display = anchorShow.length ? '' : 'none';
    for (const k of Object.keys(textAnchorSliders)) {
      const row = textAnchorSliders[k].row;
      row.style.display = anchorShow.includes(k) ? '' : 'none';
      if (!anchorShow.includes(k)) continue;
      const v = k === 'radius' ? (l.anchor.radius != null ? l.anchor.radius : 0.42)
        : k === 'angleDeg' ? (l.anchor.angleDeg || 0)
          : k === 'x' ? (l.anchor.x != null ? l.anchor.x : 0.5) : (l.anchor.y != null ? l.anchor.y : 0.5);
      textAnchorSliders[k].set(v);
    }

    const b0 = ab || (l.boxes && l.boxes[0]);
    const baked = b0 && state.boxBaked && state.boxBaked[l.id + ':' + b0.id];
    /* handlers 为 null 说明面板还没 init（或单测里只注入了 state）。
     * 这里判空而不是直接读：否则整块回显会崩在一个"统计信息"上，
     * 表现为点了「＋文本层」什么也没发生（2026-12-07 同类故障的放大因素）。 */
    const stats = (handlers && handlers.onTextStats) ? handlers.onTextStats() : null;
    const overflow = baked && baked.overflowed ? ' · ⚠ 文本溢出' : '';
    const counts = stats && stats.bake[l.id] != null ? ` · 重烘 ${stats.bake[l.id]} 次` : '';
    /* 最近一次提交的可读提示常驻在状态行首行（toast 会消失） */
    const last = state.textCommitMessage ? state.textCommitMessage + '\n' : '';
    /* shrunkFontSize 现在是 UV 单位（布局全程 UV），换算回 px@2048 供展示 */
    const fsPx = (baked && baked.shrunkFontSize) ? Math.round(baked.shrunkFontSize * 2048) : l.fontSize;
    /* 合成图状态：层数 + 覆盖像素（0 说明"文字没画出来"，可直接区分数据问题与渲染问题） */
    const at = state.textAtlas;
    const atlasInfo = at ? ` · 合成 ${at.count} 层/${at.alphaCount} 像素` : ' · 合成图未生成';
    $('text-status').textContent = last
      + `${l.name || l.id} · ${NS.textCommit.layoutName(kind)}`
      + ` · 字号 ${fsPx}px@2048`
      + overflow + atlasInfo + counts + (layers.length >= 8 ? ' · 已达 8 层上限' : '');
    updateLayerStack();
    if (NS.selectionOverlay) NS.selectionOverlay.render();
  }

  /* 内容提交结果的常驻提示（main 提交后调用；toast 之外的持久反馈） */
  function setTextStatus(msg) {
    if (!state) return;
    state.textCommitMessage = msg || '';
    updateTextPanel();
  }

  /* 「定位到文字」胶囊的显隐（main 在 sync 中按文本包围盒 × 当前视口计算） */
  function setTextLocateHint(on) {
    const btn = $('text-locate');
    if (!btn) return;
    const next = !!on;
    if (btn.hidden === !next) return;
    btn.hidden = !next;
  }

  function initTextPanel() {
    /* 字体注册表：4 组 optgroup；value 写 CSS 栈，与 box.font 直接一致 */
    const fontSel = $('sel-text-font');
    if (fontSel && NS.fonts) {
      fontSel.innerHTML = '';
      for (const g of NS.fonts.groups()) {
        const og = el('optgroup');
        og.label = g.label;
        for (const f of g.items) {
          const o = el('option');
          o.value = f.stack;
          o.textContent = f.label;
          og.appendChild(o);
        }
        fontSel.appendChild(og);
      }
    }
    /* 2026-12-03：模板按钮已移除 —— 6 个版式预设与 5 种布局统一收进「布局」下拉
     * （#sel-text-layout，共 11 项，见下方 change 监听）。
     * 2026-12-07：旧 #sel-text-layer 下拉与 #btn-text-new/del/up/down 已随侧栏重构移除，
     * 对应绑定一并删除（新建/删除/排序现在走 layer-stack 的卡片按钮与拖拽）。 */
    const addBoxBtn = $('btn-text-add-box');
    if (addBoxBtn) {
      /* 点击 = 原来的默认行为（在当前层加一个空白框） */
      addBoxBtn.addEventListener('click', () => {
        if (state.textSelection) handlers.onAddTextBox(state.textSelection);
      });
      /* 悬停 = 弹出 11 项版式菜单，点项即按该预设新建框（2026-12-03） */
      if (NS.addMenu && handlers.onAddTextBoxWithPreset) {
        NS.addMenu.attach(addBoxBtn,
          () => (handlers.getTextPresetMenu ? handlers.getTextPresetMenu() : []),
          id => handlers.onAddTextBoxWithPreset(id));
      }
    }
    /* 旧面板的删除/上移/下移按钮已移除（layer-stack 卡片提供删除与拖拽排序） */

    const setP = (key, val) => { if (state.textSelection) handlers.onSetTextParam(state.textSelection, key, val); };
    /* ---- 内容：草稿 → 提交（Enter / 「应用」/ 失焦；IME 组合期不提交） ----
     * 状态机在 js/text-commit.js（纯函数，已单测），这里只做 DOM 事件与光标保持。 */
    const contentEl = $('text-content');
    const C = NS.textCommit;
    const ensureDraft = () => {
      const l = currentTextLayer();
      const b = currentTextBox();
      if (!textDraft || textDraft.id !== (l ? l.id : null) || textDraft.boxId !== (b && b.id)) {
        textDraft = C.create(l ? l.id : null, b ? b.content : (l ? l.content : ''));
        textDraft.boxId = b && b.id;
      }
      return textDraft;
    };
    const doCommit = (trigger) => {
      const l = currentTextLayer();
      if (!l) return;
      const d = ensureDraft();
      if (!C.canCommit(d, trigger)) return;
      const b = currentTextBox() || (l.boxes && l.boxes[0]);
      if (!b) return;
      const res = handlers.onCommitTextEdit ? handlers.onCommitTextEdit(l.id, b.id, d.content)
        : handlers.onCommitTextContent(d.id, d.content);
      const nl = currentTextLayer();
      const nb = currentTextBox();
      textDraft = C.create(nl ? nl.id : null, nb ? nb.content : (nl ? nl.content : ''));
      textDraft.boxId = nb && nb.id;
      if (res && res.ok && nb && contentEl.value !== nb.content) contentEl.value = nb.content;
    };

    /* 实时预览：80ms 防抖，不写历史；IME 组合期不排程 */
    let previewTimer = null;
    const clearPreview = () => { if (previewTimer) { clearTimeout(previewTimer); previewTimer = null; } };
    const previewNow = () => {
      const l = currentTextLayer();
      const b = currentTextBox();
      if (!l || !b) return;
      handlers.onPreviewTextContent(l.id, textDraft ? textDraft.content : contentEl.value);
    };
    const schedulePreview = () => {
      clearPreview();
      previewTimer = setTimeout(() => { previewTimer = null; previewNow(); }, 80);
    };

    contentEl.addEventListener('focus', () => {
      const l = currentTextLayer();
      const b = currentTextBox();
      if (l && b && handlers.onBeginTextEdit) handlers.onBeginTextEdit(l.id, b.id);
    });
    contentEl.addEventListener('input', e => {
      const bid = currentTextBox();
      textDraft = C.input(ensureDraft(), e.target.value);
      textDraft.boxId = bid && bid.id;
      if (!textDraft.composing) schedulePreview();
    });
    contentEl.addEventListener('compositionstart', () => {
      clearPreview();
      textDraft = C.compositionStart(ensureDraft());
    });
    contentEl.addEventListener('compositionend', e => {
      textDraft = C.compositionEnd(ensureDraft(), e.target.value);
      schedulePreview();
    });
    contentEl.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        e.preventDefault();
        clearPreview();
        const l = currentTextLayer();
        const b = currentTextBox();
        if (l && b && handlers.onCancelTextEdit) handlers.onCancelTextEdit(l.id, b.id);
        textDraft = C.create(l ? l.id : null, b ? b.content || '' : '');
        if (b) textDraft.boxId = b.id;
        contentEl.blur();
        return;
      }
      if (e.key !== 'Enter') return;
      if (e.shiftKey) return;   // Shift+Enter 在 textarea 内换行
      if (e.isComposing || (textDraft && textDraft.composing)) return;   // 选词确认键不当作提交
      e.preventDefault();
      clearPreview();
      doCommit('enter');
    });
    contentEl.addEventListener('blur', () => { clearPreview(); doCommit('blur'); });
    $('btn-text-apply').addEventListener('click', () => doCommit('button'));

    /* 框 / 层属性分段已删除（2026-12-03 三期）：
     * 「框」页的参数全部搬进了画布浮窗，「层」页只剩图层不透明度一行 —— 分页已无意义。
     * 侧栏现在只剩：不透明度 + 全局项（材质渐变开关 / 平涂阴影）。 */
    const bindBoxNum = (id, key, scale) => {
      const el = $(id);
      if (!el) return;
      el.addEventListener('change', () => {
        if (!state.textSelection) return;
        const v = Number(el.value);
        if (!isFinite(v)) return;
        handlers.onSetTextParam(state.textSelection, key, v / (scale || 1));
      });
    };
    bindBoxNum('text-rect-x', 'rectX', 2048);
    bindBoxNum('text-rect-y', 'rectY', 2048);
    bindBoxNum('text-rect-w', 'rectW', 2048);
    bindBoxNum('text-rect-h', 'rectH', 2048);
    bindBoxNum('text-rotation', 'rotation', 1);
    bindBoxNum('text-font-size', 'fontSize', 1);

    const opacity = $('text-opacity'), opacityNum = $('text-opacity-num');
    const applyOpacity = v => {
      const n = Math.max(0, Math.min(1, Number(v)));
      if (!isFinite(n) || !state.textSelection) return;
      if (opacity) opacity.value = n;
      if (opacityNum) opacityNum.value = n;
      handlers.onSetTextParam(state.textSelection, 'opacity', n);
    };
    if (opacity) opacity.addEventListener('input', () => applyOpacity(opacity.value));
    if (opacityNum) opacityNum.addEventListener('change', () => applyOpacity(opacityNum.value));

    const warpRange = $('text-warp-strength'), warpNum = $('text-warp-strength-num');
    const applyWarp = v => {
      const n = Math.max(0, Math.min(100, Number(v)));
      if (!isFinite(n) || !state.textSelection) return;
      if (warpRange) warpRange.value = n;
      if (warpNum) warpNum.value = n;
      handlers.onSetTextParam(state.textSelection, 'layout', { strength: n });
    };
    if (warpRange) warpRange.addEventListener('input', () => applyWarp(warpRange.value));
    if (warpNum) warpNum.addEventListener('change', () => applyWarp(warpNum.value));

    const boxDup = $('btn-box-dup');
    if (boxDup) boxDup.addEventListener('click', () => {
      const b = currentTextBox();
      if (state.textSelection && b) handlers.onDuplicateBox(state.textSelection, b.id);
    });
    const boxDel = $('btn-box-del');
    if (boxDel) boxDel.addEventListener('click', () => handlers.onDeleteSelected());
    const centerH = $('btn-box-center-h');
    if (centerH) centerH.addEventListener('click', () => handlers.onCenterSelectedBox('h'));
    const centerV = $('btn-box-center-v');
    if (centerV) centerV.addEventListener('click', () => handlers.onCenterSelectedBox('v'));
    const fitBtn = $('btn-text-fit');
    if (fitBtn) fitBtn.addEventListener('click', () => setP('fit', 'text'));
    const stretchReset = $('btn-text-stretch-reset');
    if (stretchReset) stretchReset.addEventListener('click', () => {
      setP('stretchX', 1);
      setP('stretchY', 1);
    });

    $('sel-text-anchor').addEventListener('change', e => {
      const mode = e.target.value;
      const cur = currentTextLayer();
      const base = { mode };
      if (mode === 'percent') {
        const c = NS.textLayers.resolveAnchor(cur ? cur.anchor : null);
        base.x = c.cx; base.y = c.cy;
      } else if (mode === 'polar') {
        base.radius = 0.42; base.angleDeg = 0;
      }
      setP('anchor', base);
    });
    const setLay = patch => setP('layout', patch);
    const bindPair = (rangeId, numId, makePatch) => {
      const r = $(rangeId), n = $(numId);
      const fire = e => {
        const v = Number(e.target.value);
        if (!isFinite(v)) return;
        if (r && e.target !== r) r.value = v;
        if (n && e.target !== n) n.value = v;
        setLay(makePatch(v));
      };
      if (r) r.addEventListener('input', fire);
      if (n) n.addEventListener('change', fire);
    };
    /* 布局下拉（11 项）：**全部套用到当前选中的文本框**，不新建任何东西。
     * 2026-12-03 三期：上一版里 6 个版式预设走"新建图层"，与用户要求冲突；
     * 现统一为单一路径 —— 6 个预设用裸 id、5 种布局用 layout: 前缀，
     * 由 main.applyPresetToBox 统一解析（它两张表都查）。 */
    $('sel-text-layout').addEventListener('change', e => {
      const presetId = String(e.target.value || '');
      const l = currentTextLayer();
      const b = currentTextBox();
      if (!l || !b) {
        if (NS.ui && NS.ui.toast) NS.ui.toast('请先选中一个文本框', 'warn');
        updateTextPanel();     /* 复位到当前实际布局 */
        return;
      }
      if (handlers.onApplyPresetToBox) handlers.onApplyPresetToBox(l.id, b.id, presetId);
    });
    const orientChips = $('text-orient-chips');
    if (orientChips) orientChips.addEventListener('click', e => {
      const btn = e.target.closest('[data-orient]');
      if (btn) setLay({ orientation: btn.dataset.orient });
    });
    $('sel-text-orient').addEventListener('change', e => setLay({ orientation: e.target.value }));
    $('sel-text-overflow').addEventListener('change', e => setP('overflow', e.target.value));
    bindPair('text-warp-strength', 'text-warp-strength-num', v => ({ curvature: v }));
    bindPair('text-ring-radius', 'text-ring-radius-num', v => ({ radius: Math.max(5, Math.min(49, v)) / 100 }));
    bindPair('text-ring-start', 'text-ring-start-num', v => ({ startAngle: v }));
    bindPair('text-flow-angle', 'text-flow-angle-num', v => ({ flowAngle: v }));
    bindPair('text-glyph-skew', 'text-glyph-skew-num', v => ({ glyphSkew: v }));
    $('sel-text-ring-dir').addEventListener('change', e => setLay({ direction: e.target.value }));
    $('sel-text-ring-spread').addEventListener('change', e => setLay({ spread: e.target.value }));
    $('sel-text-material').addEventListener('change', e => {
      /* v2：值是 matId 字符串（'' = 无材质）。改 matId 不重烘字形，
       * 只影响片元的特征色查表 ⇒ 走轻量 uniform 路径，由 main 负责下发。 */
      if (handlers.onTextMaterialId) { handlers.onTextMaterialId(e.target.value || null); return; }
      /* 旧路径兜底：没有新回调时退回槽位写法（保持面板可用，不至于点了没反应） */
      setP('material', +e.target.value);
      updateTextShadowRow(+e.target.value);
    });
    /* 光照动画（F5）：预览开关 + 时长 + 导出 */
    const animChk = $('chk-light-anim');
    if (animChk) animChk.addEventListener('change', e => {
      if (!handlers.onLightAnim) return;
      const sec = $('light-anim-seconds');
      handlers.onLightAnim({ play: e.target.checked, seconds: sec ? Number(sec.value) : undefined });
    });
    const animSec = $('light-anim-seconds');
    if (animSec) animSec.addEventListener('change', e => {
      if (handlers.onLightAnim) handlers.onLightAnim({ seconds: Number(e.target.value) });
    });
    const animExport = $('btn-light-anim-export');
    if (animExport) animExport.addEventListener('click', () => {
      if (handlers.onExportLightAnim) handlers.onExportLightAnim();
    });

    /* 文本材质总开关（S2-5 逃生阀） */
    const matOn = $('chk-text-mat-on');
    if (matOn) matOn.addEventListener('change', e => {
      if (handlers.onParam) handlers.onParam('textMatOn', e.target.checked);
    });

    /* 平涂阴影（全局一套，Q5）：仅材质槽 7 显示。切槽不重烘文本，纯 uniform。 */
    function onShadow(key, val) {
      if (handlers.onParam) handlers.onParam(key, val);
    }
    const shLen = $('text-shadow-len'), shLenN = $('text-shadow-len-num');
    const shAlpha = $('text-shadow-alpha'), shAlphaN = $('text-shadow-alpha-num');
    const bindShadowPair = (el, num, key) => {
      /* 数字框可能缺失（不同版本面板结构）；缺失时退回滑杆自身 min/max，
       * 绝不能让 addEventListener 抛错——那会中断整段 init，后面的
       * sel-text-material / 字体 / 材质同步 等监听器全部挂不上（「点了没反应」）。 */
      if (!el) return;
      const min = Number(el.min), max = Number(el.max);
      const apply = raw => {
        const v = Math.max(isFinite(min) ? min : 0, Math.min(isFinite(max) ? max : 1, Number(raw) || 0));
        if (document.activeElement !== el) el.value = v;
        if (num && document.activeElement !== num) num.value = v;
        onShadow(key, v);
      };
      el.addEventListener('input', e => apply(e.target.value));
      if (num) num.addEventListener('change', e => apply(e.target.value));
    };
    if (shLen) bindShadowPair(shLen, shLenN, 'textShadowLen');
    if (shAlpha) bindShadowPair(shAlpha, shAlphaN, 'textShadowAlpha');
    /* 附加偏移 X/Y（±1 表示 ±半个拖影长度） */
    const bindOffset = (id, axis) => {
      const el2 = $(id);
      if (!el2) return;
      el2.addEventListener('input', e => {
        const v = Math.max(-1, Math.min(1, Number(e.target.value) || 0));
        const cur = state.textShadow || {};
        onShadow('textShadowOffset', [axis === 0 ? v : (cur.offsetX || 0), axis === 1 ? v : (cur.offsetY || 0)]);
      });
    };
    bindOffset('text-shadow-off-x', 0);
    bindOffset('text-shadow-off-y', 1);
    const shChk = $('chk-text-shadow');
    if (shChk) shChk.addEventListener('change', e => onShadow('textShadowOn', e.target.checked));
    const shColor = $('text-shadow-color');
    if (shColor) shColor.addEventListener('input', e => {
      const h = e.target.value.replace('#', '');
      onShadow('textShadowColor', [
        parseInt(h.slice(0, 2), 16) / 255,
        parseInt(h.slice(2, 4), 16) / 255,
        parseInt(h.slice(4, 6), 16) / 255,
      ]);
    });
    $('sel-text-weight').addEventListener('change', e => setP('weight', e.target.value));
    $('sel-text-font').addEventListener('change', e => {
      if (handlers.onSetTextFont) handlers.onSetTextFont(state.textSelection, e.target.value);
      else setP('font', e.target.value);
    });
    $('sel-text-filltype').addEventListener('change', e => {
      const type = e.target.value;
      const cur = currentTextLayer();
      if (type === 'gradient') setP('fill', { type, from: (cur.fill && cur.fill.color) || '#ffcc66', to: '#b8860b' });
      else setP('fill', { type: 'solid', color: (cur.fill && cur.fill.from) || '#ffcc66' });
    });
    $('text-fill-color').addEventListener('input', e => {
      $('text-fill-val').value = e.target.value.toUpperCase();
      setP('fill', { color: e.target.value, from: e.target.value });
    });
    $('text-grad-to').addEventListener('input', e => {
      $('text-grad-val').value = e.target.value.toUpperCase();
      setP('fill', { type: 'gradient', to: e.target.value });
    });
    $('text-stroke-w').addEventListener('change', e => setP('stroke', { width: Math.max(0, +e.target.value || 0) }));
    $('text-stroke-color').addEventListener('input', e => setP('stroke', { color: e.target.value }));
    /* 轮廓（F3）：纯向外扩的底色圈 */
    if ($('chk-text-outline')) $('chk-text-outline').addEventListener('change', e => setP('outline', { on: e.target.checked }));
    if ($('text-outline-w')) $('text-outline-w').addEventListener('change', e =>
      setP('outline', { on: true, width: Math.max(0, Math.min(24, +e.target.value || 0)) }));
    if ($('text-outline-color')) $('text-outline-color').addEventListener('input', e => setP('outline', { color: e.target.value }));
    $('text-autoshrink').addEventListener('change', e => setP('autoShrink', { on: e.target.checked }));

    /* 模板按钮未初始化前，层列表为空。
     *
     * 文字材质（2026-12-03 v2）：选项来自 NS.textMaterials（材质图片提取的特征色），
     * 值为 matId 字符串，与图案层 / 底板的 NS.materials.SLOT_OF 是**两套独立**的表
     * —— 文字不再借道材质 LUT，所以这里不出现「跟随全局」，也不出现槽位数字。 */
    const matSel = $('sel-text-material');
    const mats = (NS.textMaterials && NS.textMaterials.TEXT_MATERIALS) || [];
    const noneOpt = el('option');
    noneOpt.value = '';
    noneOpt.textContent = '无材质（纯色）';
    matSel.appendChild(noneOpt);
    mats.forEach(m => {
      const o = el('option');
      o.value = m.id;
      o.textContent = m.name;
      matSel.appendChild(o);
    });

    /* 参数滑块 */
    const pWrap = $('text-param-sliders');
    for (const k of ['fontSize', 'letterSpacing', 'rotation', 'lineHeight', 'heightOffset']) {
      const v = 0;
      textSliders[k] = makeSlider(pWrap, { ...TEXT_SLIDERS[k], value: v }, null, val => setP(k, val));
    }
    const aWrap = $('text-anchor-sliders');
    for (const k of ['radius', 'angleDeg', 'x', 'y']) {
      textAnchorSliders[k] = makeSlider(aWrap, { ...TEXT_ANCHOR_SLIDERS[k], value: k === 'radius' ? 0.42 : 0 }, null, val => setP('anchor', { [k]: val }));
    }
    /* 最小字号（autoShrink）单独挂在参数区 */
    textSliders.minFontSize = makeSlider(pWrap, { ...TEXT_SLIDERS.minFontSize, value: 20 }, null,
      val => setP('autoShrink', { on: true, minFontSize: val }));
  }

  /* 图层快捷工具栏：模式单选 + 显隐 + 提示文案 */
  /* 图层栈（侧栏第一页） */
  function updateLayerStack() {
    if (NS.layerStack) NS.layerStack.render();
  }

  function updateLayerBar() {
    const unlit = $('chk-unlit-side');
    if (unlit) unlit.checked = !!state.unlit;
    const hints = {
      pattern: '图案层①：滚轮 / Z·Shift+Z 缩放，拖拽移动；区域填色可用（先选层再缩放）',
      base: '底板层②：滚轮 / Z·Shift+Z 缩放，拖拽移动；图案锁定',
      group: '整体③：滚轮 / Z·Shift+Z 围绕「图案 + 底板」联合中心同步缩放（真组锚点，各自偏移后也不漂移）',
      text: '文本④：滚轮 / Z·Shift+Z 缩放选中文本框字号，拖拽移动选中框（先选层）',
    };
    const hint = $('layer-hint');
    if (hint) hint.textContent = hints[state.layerMode] || hints.pattern;
    updateLayerStack();
  }

  function setSlider(sl, v) {
    sl.set(v);
  }

  /* 填色面板：目标 = 图案项（整体态没有填色，面板不可达）
   * 回填：工具激活态 / 当前颜色 / 可填区域统计 + 自动配色状态 */
  function updateFill() {
    if (!fillColorInput || !state) return;
    const t = editFillTargetInfo();
    const item = t.item;
    const region = item ? item.region : null;
    const fill = (item && item.fill) || { tool: 'off', color: '#C0392B', fills: {}, auto: null };
    const total = region ? region.count : 0;
    const noRegion = total <= 0;
    /* 目标无效（整体态 / 无图案 / 图案被删）→ 填色不可用 */
    const disabled = !item || noRegion;
    if (disabled && fill.tool !== 'off') {
      fill.tool = 'off';
      if (NS.renderer && NS.renderer.setFillMode) NS.renderer.setFillMode(false);
    }
    const btnTool = $('btn-fill-tool');
    if (btnTool) btnTool.classList.toggle('primary', fill.tool === 'fill');
    const btnDrop = $('btn-fill-eyedropper');
    if (btnDrop) {
      btnDrop.classList.toggle('primary', fill.tool === 'eyedropper');
      btnDrop.disabled = disabled;
    }
    ['btn-fill-tool', 'btn-fill-undo', 'btn-fill-clear'].forEach(id => {
      const n = $(id); if (n) n.disabled = disabled;
    });

    /* 「无颜色」= 面域填充透明（替代原「清除颜色」工具） */
    const noColor = (state.patternPanel && item && state.patternPanel.itemColor[item.id] === 'none') || fill.color === 'none';
    const btnNone = $('btn-fill-none');
    if (btnNone) {
      btnNone.classList.toggle('primary', noColor);
      btnNone.setAttribute('aria-checked', noColor ? 'true' : 'false');
      btnNone.disabled = disabled;
    }
    fillColorInput.disabled = noColor || disabled;
    fillColorHexInput.disabled = noColor || disabled;
    if (!noColor && item) {
      const hex = (state.patternPanel && state.patternPanel.itemColor[item.id]) || fill.color || '#C0392B';
      if (fillColorInput.value.toLowerCase() !== hex.toLowerCase()) fillColorInput.value = hex;
      if (document.activeElement !== fillColorHexInput) fillColorHexInput.value = hex.toUpperCase();
    }

    /* 状态行：统计 + 自动配色 + 手工改动。
     * 「手工改 N 处」做成可点的 span —— 就地还原，不必去找按钮（点击走返祖色）。 */
    const st = $('fill-status');
    if (st) {
      if (!item) {
        st.textContent = '整体层没有填色：请点「图案 · N」卡的「参数」';
      } else if (noRegion) {
        st.textContent = '当前图案没有可填的封闭区域';
      } else {
        const used = NS.regionFill.fillCount(fill.fills);
        st.textContent = `可填区域 ${total} 个 · 已填 ${used} 个${noColor ? ' · 当前：无颜色' : ''}`;
        if (fill.auto) {
          if (!sigMatches(item)) {
            st.appendChild(document.createTextNode(' · 自动配色需重新套用'));
          } else {
            const sch = NS.palettes && NS.palettes.byId(fill.auto.schemeId);
            const vLabel = fill.auto.variant === 1 ? '更浅' : fill.auto.variant === 2 ? '更深' : '均衡';
            st.appendChild(document.createTextNode(' · 自动配色：' + ((sch && sch.name) || fill.auto.schemeId) + '（' + vLabel + '）'));
            const edited = editedIds(item);
            if (edited.length) {
              st.appendChild(document.createTextNode(' · '));
              const sp = el('span', 'fill-status-link');
              sp.textContent = '手工改 ' + edited.length + ' 处';
              sp.setAttribute('role', 'button');
              sp.setAttribute('tabindex', '0');
              sp.title = '点击退回自动配色的颜色（也可逐块 Ctrl+Z 撤回）';
              st.appendChild(sp);
            }
          }
        }
      }
    }
    const hint = $('fill-hint');
    if (hint) {
      hint.textContent = !item
        ? '填色只对单个图案生效。'
        : noRegion
          ? '图案中没有被线条完全围合的空白区域（或区域过小被忽略）。'
          : fill.tool === 'eyedropper'
            ? '吸管：左键点任意区域吸取它的颜色（不修改填色），可连续取色；取完点「填色」再点区域即可填入。再点「吸管」或按 Esc 退出。'
            : fill.tool === 'fill'
              ? (noColor
                ? '无颜色模式：点击已填面域可清除填充（透出底层），线条材质不受影响。'
                : '左键点封闭区域填入当前颜色；右键点任意区域可取色（不修改填色，只换当前色）。')
              : '点击「填色」进入填色模式，或点「吸管」吸取颜色；自动配色之后也可以直接点某块改色（每次改动都能 Ctrl+Z 撤回）。';
    }
    updateAutoColor();
  }

  /* 被手工改过的区域 id（模型层派生，UI 只读） */
  function editedIds(item) {
    const fn = handlers && handlers.fillAutoEditedIds;
    if (!item || typeof fn !== 'function') return [];
    try { return fn(item) || []; } catch (e) { return []; }
  }

  /* ---------- 自动配色面板（方案 03 册） ---------- */

  function editFillTargetInfo() {
    const fn = handlers && handlers.getEditFillTarget;
    if (typeof fn === 'function') { try { return { item: fn() }; } catch (e) { /* 回落 */ } }
    return { item: null };
  }

  /* 自动配色签名是否仍对应当前派生参数（svgSig + count + schemeId + seed） */
  function sigMatches(item) {
    if (!item || !item.fill || !item.fill.auto || !NS.colorize) return false;
    try {
      const expect = NS.colorize.colorizeSignature({
        svgSig: item.svgSig || '',
        count: (item.region && item.region.count) || 0,
        schemeId: item.fill.auto.schemeId,
        seed: item.fill.auto.seed,
      });
      return expect === item.fill.auto.sig;
    } catch (e) { return false; }
  }

  function updateAutoColor() {
    const wrap = $('auto-color-schemes');
    if (!wrap) return;
    const t = editFillTargetInfo();
    const item = t.item;
    const auto = (item && item.fill && item.fill.auto) || null;
    const ok = sigMatches(item);
    const noRegion = !item || !item.region || !(item.region.count > 0);
    for (const card of wrap.querySelectorAll('.auto-color-card')) {
      const id = card.dataset.scheme;
      card.classList.toggle('active', !!(auto && ok && auto.schemeId === id));
      card.disabled = noRegion || !NS.colorize;
      card.setAttribute('aria-pressed', (auto && ok && auto.schemeId === id) ? 'true' : 'false');
    }
    const vWrap = $('auto-color-variants');
    const variant = auto ? auto.variant : 0;
    if (vWrap) {
      for (const b of vWrap.querySelectorAll('button')) {
        b.classList.toggle('active', !!auto && Number(b.dataset.variant) === variant);
        /* sig 失配时不置灰：那是"自动配色需重算"的提示，不是"填色不能用"的判决；
         * 点了会经「重新套用」重算（2026-12-02 修复：失配态下按钮全灰会让人以为整块坏了） */
        b.disabled = !auto || !NS.colorize;
      }
    }
    const chk = $('chk-auto-color-sync-mat');
    if (chk) {
      chk.checked = !auto || auto.syncMat !== false;
      chk.disabled = !auto;
    }
    const cancel = $('btn-auto-color-cancel');
    if (cancel) cancel.disabled = !auto;

    /* 重新套用：有自动配色即可（不要求 sig 匹配 —— 正是用来修复失配态的） */
    const reapply = $('btn-auto-color-reapply');
    if (reapply) {
      reapply.disabled = !auto || !NS.colorize || noRegion;
      reapply.classList.toggle('primary', !!auto && !ok);
    }
    /* 全部还原：仅有手改、且基准可还原时可用 */
    const edited = item ? editedIds(item) : [];
    const base = item && handlers && typeof handlers.fillAutoBase === 'function'
      ? (() => { try { return handlers.fillAutoBase(item); } catch (e) { return null; } })()
      : null;
    const reset = $('btn-fill-reset-to-auto');
    if (reset) {
      reset.disabled = !auto || !edited.length || !base || !Object.keys(base).length;
    }

    const status = $('auto-color-status');
    if (status) {
      if (!NS.colorize) status.textContent = '自动配色模块未加载（其余填色功能可用）。';
      else if (!item) status.textContent = '自动配色只对单个图案生效。';
      else if (noRegion) status.textContent = '该图案没有可填的封闭区域，无法自动配色。';
      else if (auto && ok) {
        const sch = NS.palettes && NS.palettes.byId(auto.schemeId);
        const vLabel = auto.variant === 1 ? '更浅' : auto.variant === 2 ? '更深' : '均衡';
        status.textContent = '已应用：' + ((sch && sch.name) || auto.schemeId) + '（' + vLabel + '）；'
          + (edited.length
            ? '可继续点画布逐块改色（每次改动都能 Ctrl+Z 撤回），点上方「全部还原为配色」可一次退回。'
            : '相邻区域已尽量不同色。点其他方案可换色，也可直接点画布逐块改色。');
      } else if (auto && !ok) {
        status.textContent = '自动配色需重新套用：图案或方案已变化，点任一方案或「重新套用」重算；也可以直接手工改色。';
      } else {
        status.textContent = '选择方案即一键填满该图案的全部可填区域，相邻区域尽量不同色（可撤销）。';
      }
    }
  }

  /* 手工取色的方案页签（真源 = state.patternPanel.schemeId，UI 不自持状态） */
  function currentSchemeId() {
    return (state && state.patternPanel && state.patternPanel.schemeId) || 'dunhuang';
  }

  /* 8 色色块：普通点击 = 换当前填色；Shift+点击 = 用该色铺满全部可填区域。
   * 色块 title 带中文色名 + 配色角色（20 套每色都有 name/role）。 */
  function renderSchemeSwatches(schemeId) {
    const wrap = $('fill-swatches');
    const s = NS.palettes && NS.palettes.byId(schemeId);
    if (!s || !wrap) return;
    wrap.innerHTML = '';
    const roleLabels = (NS.palettes && NS.palettes.ROLE_LABELS) || {};
    for (const c of s.colors) {
      const b = el('button', 'swatch');
      b.style.background = c.hex;
      b.title = c.name + ' ' + c.hex.toUpperCase()
        + (c.role ? '（' + (roleLabels[c.role] || c.role) + '）' : '')
        + ' · Shift+点击 = 用该色铺满全部可填区域';
      b.addEventListener('click', e => {
        if (e.shiftKey) { handlers.onFillAllWithColor(c.hex); return; }
        if (fillColorInput) fillColorInput.value = c.hex;
        if (fillColorHexInput) fillColorHexInput.value = c.hex.toUpperCase();
        handlers.onFillColor(c.hex);
      });
      wrap.appendChild(b);
    }
  }

  /* ---------- 区域检查器面板 ---------- */

  /* 当前单选区域 id（多选或无选中返回 0） */
  function singleRegionId() {
    const ap = activePattern();
    const sel = ap ? ap.selection : { ids: new Set() };
    if (!sel || sel.ids.size !== 1) return 0;
    return [...sel.ids][0];
  }

  const REGION_KIND_LABELS = { fill: '填充', stroke: '描边', text: '文字', frame: '外框' };

  /* 区域检查器：切换单选/多选显隐、回填状态行与各控件（颜色回填 colorOverride 或 color） */
  function updateRegionInspector() {
    if (!regionColorInput) return; // 尚未初始化
    const ap = activePattern();
    const rg = ap ? ap.regionGraph : null;
    const ids = (ap && ap.selection) ? ap.selection.ids : new Set();
    const count = ids.size;
    const single = $('region-single');
    const multi = $('region-multi');

    if (!rg || count === 0) {
      single.style.display = 'none';
      multi.style.display = 'none';
      $('region-status').textContent = !rg ? '当前图案没有可编辑区域' : '点击画布选中区域';
      return;
    }

    if (count === 1) {
      const id = [...ids][0];
      const r = rg.regions[id - 1];
      if (!r) { single.style.display = 'none'; multi.style.display = 'none'; return; }
      single.style.display = '';
      multi.style.display = 'none';
      $('region-status').textContent = `区域 #${id} · ${REGION_KIND_LABELS[r.kind] || r.kind}`;
      $('region-name').value = r.name;
      const hex = (r.colorOverride || r.color || '#000000').toLowerCase();
      regionColorInput.value = hex;
      if (document.activeElement !== regionColorHexInput) regionColorHexInput.value = hex.toUpperCase();
      $('sel-region-material').value = String(r.material);
      regionHeightSlider.set(r.heightOffset || 0);
      $('chk-region-visible').checked = r.visible !== false;
      $('chk-region-locked').checked = !!r.locked;
      /* 锁定禁止编辑：禁用 名称/颜色/材质/高度/可见，保留锁定复选框可解锁 */
      const locked = !!r.locked;
      $('region-name').disabled = locked;
      regionColorInput.disabled = locked;
      regionColorHexInput.disabled = locked;
      $('region-swatches').querySelectorAll('button').forEach(b => { b.disabled = locked; });
      $('sel-region-material').disabled = locked;
      if (regionHeightSlider) { regionHeightSlider.slider.disabled = locked; regionHeightSlider.num.disabled = locked; }
      $('chk-region-visible').disabled = locked;
    } else {
      single.style.display = 'none';
      multi.style.display = '';
      $('region-status').textContent = `已选 ${count} 个区域`;
    }
  }

  /* ---------- 光源圆盘 + 仰角/方位角 ---------- */

  function elAzFromPointer(px, py) {
    const r = Math.min(1, Math.hypot(px, py));
    let az = Math.atan2(py, px) * 180 / Math.PI;
    if (az < 0) az += 360;
    return { el: Math.round((1 - r) * 90), az: Math.round(az) };
  }

  function pointerFromElAz(elv, az) {
    const r = 1 - clampRange(elv, 0, 90) / 90;
    const a = az * Math.PI / 180;
    return [r * Math.cos(a), r * Math.sin(a)];
  }

  function syncLightAngleInputs() {
    if (!lightElevInput || !lightAzimInput) return;
    const { el: elv, az } = elAzFromPointer(state.light.px, state.light.py);
    if (document.activeElement !== lightElevInput) lightElevInput.value = elv;
    if (document.activeElement !== lightAzimInput) lightAzimInput.value = az;
  }

  function applyLightAngleFromInputs() {
    const elv = Number(lightElevInput.value);
    const az = Number(lightAzimInput.value);
    if (!Number.isFinite(elv) || !Number.isFinite(az)) return;
    const p = pointerFromElAz(elv, az);
    state.light.px = p[0];
    state.light.py = p[1];
    drawLightDisk();
    setLightReadout();
    handlers.onParam('lightPointer', null);
  }

  function initLightDisk() {
    const cv = $('light-disk');
    diskCtx = cv.getContext('2d');
    const R = cv.width / 2;
    let dragging = false;
    const posFromEvent = e => {
      const rect = cv.getBoundingClientRect();
      const dx = (e.clientX - rect.left - R) / (R - 6);
      const dy = (e.clientY - rect.top - R) / (R - 6);
      const r = Math.hypot(dx, dy);
      return r <= 1 ? [dx, dy] : [dx / r, dy / r];
    };
    const apply = e => {
      const p = posFromEvent(e);
      state.light.px = p[0];
      state.light.py = p[1];
      drawLightDisk();
      setLightReadout();
      handlers.onParam('lightPointer', null);
    };
    cv.addEventListener('pointerdown', e => {
      dragging = true;
      try { cv.setPointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
      apply(e);
    });
    cv.addEventListener('pointermove', e => { if (dragging) apply(e); });
    cv.addEventListener('pointerup', () => { dragging = false; });
    cv.addEventListener('pointercancel', () => { dragging = false; });
  }

  function drawLightDisk() {
    const cv = $('light-disk');
    if (!cv || !diskCtx) return;
    const R = cv.width / 2;
    const ctx = diskCtx;
    ctx.clearRect(0, 0, cv.width, cv.height);
    const g = ctx.createRadialGradient(R, R, 4, R, R, R);
    g.addColorStop(0, '#f2f5f9');
    g.addColorStop(1, '#dbe2ea');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(R, R, R - 1, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#c4ccd6'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(R, R, R - 1, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = 'rgba(0,0,0,0.06)';
    ctx.beginPath(); ctx.moveTo(R, 3); ctx.lineTo(R, cv.width - 3); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(3, R); ctx.lineTo(cv.width - 3, R); ctx.stroke();
    ctx.beginPath(); ctx.arc(R, R, (R - 2) / 2, 0, Math.PI * 2); ctx.stroke();
    // 指针
    const px = state.light.px * (R - 10), py = state.light.py * (R - 10);
    ctx.strokeStyle = 'rgba(230,33,42,0.45)';
    ctx.beginPath(); ctx.moveTo(R, R); ctx.lineTo(R + px, R + py); ctx.stroke();
    const dg = ctx.createRadialGradient(R + px, R + py, 0, R + px, R + py, 12);
    dg.addColorStop(0, '#ff7a80');
    dg.addColorStop(1, '#e6212a');
    ctx.fillStyle = dg;
    ctx.beginPath(); ctx.arc(R + px, R + py, 6, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#b3181f';
    ctx.beginPath(); ctx.arc(R + px, R + py, 6, 0, Math.PI * 2); ctx.stroke();
    /* 罗盘：N（上）/E（右）/S（下）/W（左）+ 阴影方向短矢线（虚线，长度随仰角） */
    ctx.fillStyle = 'rgba(15,23,42,0.55)';
    ctx.font = '9px system-ui, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ['N', 'E', 'S', 'W'].forEach((lab, i) => {
      const a = i * Math.PI / 2;
      ctx.fillText(lab, R + (R - 7) * Math.sin(a), R - (R - 7) * Math.cos(a));
    });
    const azEl = NS.lighting && NS.lighting.azElFromPointer
      ? NS.lighting.azElFromPointer(state.light.px, state.light.py) : null;
    if (azEl && NS.textShadow) {
      const p = NS.textShadow.params(state.textShadow);
      /* 2026-12-03：距离不再来自 project（去仰角耦合），直接用 maxDistPx */
      const proj = NS.textShadow.project(
        NS.lighting.lightDirFromPointer(state.light.px, state.light.py));
      const len = Math.min(R - 12, p.maxDistPx / 120 * (R - 12));
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = 'rgba(230,33,42,0.85)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(R, R);
      ctx.lineTo(R + proj.dirUv[0] * len, R + proj.dirUv[1] * len);
      ctx.stroke();
      ctx.restore();
    }
  }

  function setLightReadout() {
    const r = Math.min(1, Math.hypot(state.light.px, state.light.py));
    let az = Math.atan2(state.light.py, state.light.px) * 180 / Math.PI;
    if (az < 0) az += 360;
    const frame = '方位 ' + Math.round(az) + '° · 仰角 ' + Math.round((1 - r) * 90) + '°';
    let shadowLen = null;
    if (NS.textShadow && NS.lighting) {
      const dir = NS.lighting.lightDirFromPointer(state.light.px, state.light.py);
      const p = NS.textShadow.params(state.textShadow);
      const proj = NS.textShadow.project(dir);
      /* 偏移距离 = maxDistPx（与仰角无关，2026-12-03 修复） */
      shadowLen = Math.round(p.maxDistPx);
      const arrow = Math.abs(proj.dirUv[1]) >= Math.abs(proj.dirUv[0])
        ? (proj.dirUv[1] < 0 ? '↑' : '↓')
        : (proj.dirUv[0] < 0 ? '←' : '→');
      $('light-readout').textContent = frame + ' · 阴影 ' + shadowLen + 'px ' + arrow;
    } else {
      $('light-readout').textContent = frame;
    }
    /* 文本阴影读数（单层）：当前偏移距离（px@2048） */
    const sr = $('text-shadow-readout');
    if (sr && shadowLen != null && NS.textShadow) {
      const p = NS.textShadow.params(state.textShadow);
      sr.textContent = '阴影偏移 ' + shadowLen + 'px（px@2048）· 最大 ' +
        Math.round(p.maxDistPx) + 'px · 方向与主光相反';
    }
    syncLightAngleInputs();
  }

  /* ---------- 文件 ---------- */

  const RASTER_MIME = { 'image/png': 1, 'image/jpeg': 1, 'image/jpg': 1 };
  function isRaster(f) {
    if (RASTER_MIME[f.type]) return true;
    return /\.(png|jpe?g)$/i.test(f.name || '');
  }
  /* 前端魔数预筛（与服务端 sniff 对齐，仅降低错误请求量） */
  function sniffLocal(bytes) {
    if (!bytes || bytes.length < 3) return false;
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return true; // PNG
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return true; // JPEG
    return false;
  }
  function mimeFromName(name) {
    return /\.jpe?g$/i.test(name || '') ? 'image/jpeg' : 'image/png';
  }

  function readImageFile(f) {
    const reader = new FileReader();
    reader.onload = () => {
      const bytes = new Uint8Array(reader.result);
      if (bytes.length > 18 * 1024 * 1024) { toast('图片超过 18MB，请压缩后再导入', 'warn'); return; }
      if (!sniffLocal(bytes)) { toast('不支持的格式（仅 PNG/JPG）', 'warn'); return; }
      if (NS.ai && NS.ai.importRasterImage) {
        NS.ai.importRasterImage(bytes, f.type || mimeFromName(f.name), f.name);
      } else {
        toast('矢量化模块未就绪', 'err');
      }
    };
    reader.onerror = () => toast('读取文件失败', 'err');
    reader.readAsArrayBuffer(f);
  }

  function readFile(f) {
    if (isRaster(f)) { readImageFile(f); return; }
    const reader = new FileReader();
    reader.onload = () => handlers.onFile(String(reader.result), f.name);
    reader.onerror = () => toast('读取文件失败', 'err');
    reader.readAsText(f);
  }

  function setFileInfo(name, parsed, geom) {
    const vb = parsed.viewBox;
    const vbText = vb
      ? `viewBox ${vb.x} ${vb.y} ${vb.w}×${vb.h}`
      : '（无 viewBox，按轮廓包围盒适配）';
    const geoText = geom.strokeInfo
      ? `描边曲线 ${geom.strokeInfo.segCount} 段`
      : `外轮廓 ${geom.outers.length} · 镂空 ${geom.holes.length}`;
    $('file-info').innerHTML = `<b>${escapeHtml(name)}</b><br>${vbText}<br>` +
      `路径图形 ${parsed.entries.filter(e => e.kind === 'path').length} · ${geoText}`;
  }

  function setFileInfoCleared() {
    $('file-info').innerHTML = '（未加载图案：底座可独立渲染，或拖入 SVG 重新开始）';
  }

  function setThumb(svgText) {
    if (thumbUrl) { URL.revokeObjectURL(thumbUrl); thumbUrl = null; }
    const img = $('svg-thumb');
    if (!svgText) {
      img.removeAttribute('src');
      img.style.display = 'none'; // 移除图案后隐藏缩略图
      return;
    }
    img.style.display = '';
    thumbUrl = URL.createObjectURL(new Blob([svgText], { type: 'image/svg+xml' }));
    img.src = thumbUrl;
  }

  /* ---------- 快照面板 ---------- */

  let snapshotFilter = '';
  let snapshotTagFilter = '';
  let autosaveCollapsed = true;
  let snapshotsOffline = false;
  let snapVirtualScrollTop = 0;
  let lastSnapshotItems = [];
  let lastSnapshotSelected = null;
  const SNAP_ITEM_H = 92;       // 虚拟滚动行高（含快照 id 行；spec-04 §4.2）
  const SNAP_GROUP_H = 28;
  const SNAP_VIRTUAL_MIN = 50;  // > 50 条才启用（spec-02 §7.2 兜底）

  function snapThumbSrc(s) {
    return (s && (s.thumbUri || s.thumb)) || null;
  }
  function fmtSnapTime(s) {
    if (s && s.time) return s.time;
    const v = s && s.createdAt;
    if (!v) return '—';
    const d = new Date(v);
    return isNaN(d.getTime()) ? String(v) : d.toLocaleString('zh-CN', { hour12: false });
  }
  function snapSummaryText(sum) {
    if (!sum || typeof sum !== 'object') return '';
    const parts = [];
    if (sum.patternCount != null) parts.push('图案 ' + sum.patternCount);
    if (sum.textCount != null) parts.push('文本 ' + sum.textCount);
    if (sum.boxCount != null) parts.push('框 ' + sum.boxCount);
    if (sum.sizeBytes != null) parts.push((Math.round(Number(sum.sizeBytes) / 102.4) / 10) + 'KB');
    return parts.join(' · ');
  }
  function snapTagsOf(s) {
    return s && Array.isArray(s.tags) ? s.tags : [];
  }

  /* 离线：面板顶部条（spec-04 §4.5 逐字）；main 在 refreshSnapshotUi 里设置 */
  function setSnapshotsOffline(flag) { snapshotsOffline = !!flag; }
  function isSnapshotsOffline() { return snapshotsOffline; }

  /* 置顶 / 手动 / 自动存稿 三组（spec-04 §4.2） */
  function groupSnapshots(items) {
    const pinned = [];
    const manual = [];
    const autosave = [];
    for (const s of (Array.isArray(items) ? items : [])) {
      if (!s) continue;
      if (s.pinned) pinned.push(s);
      else if (s.kind === 'autosave') autosave.push(s);
      else manual.push(s);
    }
    return [
      { key: 'pinned', title: '📌 置顶', items: pinned },
      { key: 'manual', title: '手动（' + manual.length + '）', items: manual },
      { key: 'autosave', title: '自动存稿（' + autosave.length + '，默认折叠）', items: autosave, collapsible: true },
    ].filter(g => g.items.length || g.key !== 'pinned');
  }

  /* 虚拟滚动窗口计算（纯函数，UI 测试可直接调用） */
  function snapVirtualWindow(rows, scrollTop, viewH) {
    const list = Array.isArray(rows) ? rows : [];
    const heights = list.map(r => (r && r.h) || SNAP_ITEM_H);
    let total = 0;
    for (const h of heights) total += h;
    const top = Math.max(0, Number(scrollTop) || 0);
    const view = Math.max(1, Number(viewH) || 420);
    const overscan = 3;
    let start = 0;
    let y = 0;
    while (start < list.length && y + heights[start] <= top) { y += heights[start]; start++; }
    start = Math.max(0, start - overscan);
    let offset = 0;
    for (let i = 0; i < start; i++) offset += heights[i];
    let end = start;
    let used = 0;
    while (end < list.length && (used < view + SNAP_ITEM_H * 12)) { used += heights[end]; end++; }
    return { start, end, top: offset, bottom: Math.max(0, total - offset - used), total, height: used };
  }

  function closeSnapMenu() {
    const old = document.querySelector ? document.querySelector('.snap-menu') : null;
    if (old && old.parentNode) old.parentNode.removeChild(old);
  }

  function openSnapMenu(ev, s) {
    closeSnapMenu();
    const menu = el('div', 'snap-menu');
    const opts = [
      ['rename', '改名'], ['note', '备注'], ['tags', '标签'],
      ['pin', s.pinned ? '取消置顶' : '置顶'], ['export', '导出包'], ['delete', '删除'],
    ];
    for (const [action, label] of opts) {
      const b = el('button', 'snap-menu-item');
      b.type = 'button';
      b.textContent = label;
      b.addEventListener('click', e => {
        e.stopPropagation();
        closeSnapMenu();
        if (handlers.onSnapshotMenu) handlers.onSnapshotMenu(s.id, action);
      });
      menu.appendChild(b);
    }
    document.body.appendChild(menu);
    try {
      const x = Math.max(8, Math.min((ev && ev.clientX ? ev.clientX : 200), window.innerWidth - 130));
      const y = Math.max(8, Math.min((ev && ev.clientY ? ev.clientY : 200), window.innerHeight - 220));
      menu.style.left = x + 'px';
      menu.style.top = y + 'px';
    } catch (e) { /* 无事件坐标：默认定位 */ }
  }

  /* 复制快照 id 到剪贴板：优先 Clipboard API，失败回退到临时 textarea + execCommand。
   * 徽章接入需要把 snp_xxx 填到管理端「徽章设计」页，这里一键复制省手打。 */
  function copySnapshotId(id) {
    const text = String(id || '');
    if (!text) { toast('快照 id 为空', 'warn'); return; }
    const done = () => toast('已复制快照 id：' + text, 'ok');
    const fail = () => toast('复制失败：请手动选中 id 复制', 'warn');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, fail);
      return;
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      if (ok) done(); else fail();
    } catch (e) { fail(); }
  }

  function snapCardNode(s, selectedId) {
    const card = el('div', 'snap-card');
    /* dataset 是只读的 DOMStringMap：只能逐属性写（card.dataset.snapId = …），
     * 整体赋值 `card.dataset = {}` 在浏览器里会抛 TypeError，把「保存快照成功后的列表刷新」
     * 整段打断，外层 catch 还会误报成「保存快照失败」。 */
    card.dataset.snapId = s.id;   // data-snap-id 契约
    if (s.id === selectedId) card.classList.add('selected');
    const thumbSrc = snapThumbSrc(s);
    let thumbEl;
    if (thumbSrc) {
      thumbEl = el('img', 'snap-thumb');
      thumbEl.alt = s.name;
      thumbEl.setAttribute('src', thumbSrc);
    } else {
      thumbEl = el('div', 'snap-thumb');
    }
    const info = el('div', 'snap-info');
    const name = el('div', 'snap-name'); name.textContent = s.name || '未命名快照';
    const time = el('div', 'snap-time'); time.textContent = fmtSnapTime(s);
    info.append(name, time);
    /* 快照 id：可见 + 一键复制（绑定成就时要填到管理端「徽章设计」页） */
    const idRow = el('div', 'snap-id-row');
    const idCode = el('code', 'snap-id');
    idCode.textContent = s.id;
    idCode.title = s.id;
    const idCopy = el('button', 'snap-id-copy');
    idCopy.type = 'button';
    idCopy.textContent = '复制';
    idCopy.title = '复制快照 id（用于绑定成就）';
    idCopy.addEventListener('click', e => { e.stopPropagation(); copySnapshotId(s.id); });
    idRow.append(idCode, idCopy);
    info.appendChild(idRow);
    const summary = snapSummaryText(s.summary);
    if (summary) {
      const sum = el('div', 'snap-summary');
      sum.textContent = summary;
      info.appendChild(sum);
    }
    if (snapTagsOf(s).length) {
      const tagRow = el('div', 'snap-tags');
      for (const t of snapTagsOf(s)) {
        const chip = el('span', 'snap-tag'); chip.textContent = t; tagRow.appendChild(chip);
      }
      info.appendChild(tagRow);
    }
    if (s.pending) {
      const badge = el('span', 'snap-pending'); badge.textContent = '待同步';
      info.appendChild(badge);
    }
    const ops = el('div', 'snap-ops');
    const apply = el('button', 'btn primary'); apply.textContent = '应用';
    const more = el('button', 'btn'); more.textContent = '⋮';
    more.title = '更多操作';
    apply.addEventListener('click', e => { e.stopPropagation(); handlers.onApplySnapshot(s.id); });
    more.addEventListener('click', e => { e.stopPropagation(); openSnapMenu(e, s); });
    ops.append(apply, more);
    card.append(thumbEl, info, ops);
    card.addEventListener('click', () => handlers.onSelectSnapshot(s.id));
    return card;
  }

  function renderSnapshots(snapshots, selectedId, opts) {
    const o = opts || {};
    if (o.offline != null) snapshotsOffline = !!o.offline;
    selectedSnapshotId = selectedId;
    lastSnapshotItems = Array.isArray(snapshots) ? snapshots : [];
    lastSnapshotSelected = selectedId;
    refreshSnapshotTagOptions();
    const list = $('snap-list');
    if (!list) return;   // 启动诊断 / 无页面骨架时静默
    list.innerHTML = '';
    /* 面板离线条：逐字「服务端不可用 · 只读缓存」 */
    if (snapshotsOffline) {
      const bar = el('div', 'snap-offline');
      bar.textContent = (NS.historyStore && NS.historyStore.MESSAGES && NS.historyStore.MESSAGES.offlinePanel)
        || '服务端不可用 · 只读缓存';
      list.appendChild(bar);
    }
    if (!lastSnapshotItems.length) {
      const empty = el('div', 'snap-empty');
      empty.textContent = snapshotsOffline ? '离线：暂无可显示的本地快照' : '暂无快照，点击「保存当前快照」开始';
      list.appendChild(empty);
      return;
    }
    const q = String(snapshotFilter || '').trim().toLowerCase();
    const tag = String(snapshotTagFilter || '');
    const shown = lastSnapshotItems.filter(s => {
      if (q && String(s.name || '').toLowerCase().indexOf(q) < 0) return false;
      if (tag && snapTagsOf(s).indexOf(tag) < 0) return false;
      return true;
    });
    if (!shown.length) {
      const empty = el('div', 'snap-empty');
      empty.textContent = '没有匹配当前筛选的快照';
      list.appendChild(empty);
      return;
    }
    const groups = groupSnapshots(shown);
    const rows = [];
    for (const g of groups) {
      rows.push({ kind: 'head', key: g.key, title: g.title, group: g, h: SNAP_GROUP_H });
      if (g.key === 'autosave' && autosaveCollapsed) continue;
      for (const s of g.items) rows.push({ kind: 'card', snap: s, h: SNAP_ITEM_H });
    }
    const cardCount = rows.filter(r => r.kind === 'card').length;
    const virtual = cardCount > SNAP_VIRTUAL_MIN;
    if (list.classList) list.classList.toggle('virtual', virtual);
    if (!virtual) {
      for (const row of rows) {
        if (row.kind === 'head') {
          const head = el('div', 'snap-group-head');
          head.textContent = row.title;
          head.addEventListener('click', () => {
            if (row.group.key === 'autosave') { autosaveCollapsed = !autosaveCollapsed; renderSnapshots(lastSnapshotItems, lastSnapshotSelected); }
          });
          if (row.group.key === 'autosave') head.classList.add('collapsible');
          list.appendChild(head);
        } else {
          list.appendChild(snapCardNode(row.snap, selectedId));
        }
      }
      return;
    }
    /* 虚拟滚动：容器固定高，只渲染窗口区间 + 上下占位（spec-04 §4.2） */
    let viewH = 420;
    try { viewH = list.clientHeight || viewH; } catch (e) { /* 桩环境 */ }
    /* 切换项目/筛选后列表可能变短：把滚动位置夹回有效区间，避免窗口落到列表外显示空白 */
    let totalH = 0;
    for (const row of rows) totalH += row.h;
    snapVirtualScrollTop = Math.max(0, Math.min(snapVirtualScrollTop, Math.max(0, totalH - viewH)));
    const win = snapVirtualWindow(rows, snapVirtualScrollTop, viewH);
    const top = el('div', 'snap-vspacer'); top.style.height = win.top + 'px';
    list.appendChild(top);
    for (let i = win.start; i < win.end; i++) {
      const row = rows[i];
      if (row.kind === 'head') {
        const head = el('div', 'snap-group-head');
        head.textContent = row.title;
        list.appendChild(head);
      } else {
        list.appendChild(snapCardNode(row.snap, selectedId));
      }
    }
    const bottom = el('div', 'snap-vspacer'); bottom.style.height = win.bottom + 'px';
    list.appendChild(bottom);
    try {
      list.scrollTop = snapVirtualScrollTop;
      if (!list._snapScrollBound) {
        list._snapScrollBound = true;
        list.addEventListener('scroll', () => {
          snapVirtualScrollTop = list.scrollTop || 0;
          renderSnapshots(lastSnapshotItems, lastSnapshotSelected);
        });
      }
    } catch (e) { /* 桩环境无 scroll */ }
  }

  /* 标签筛选（#snap-tag-filter）：选项来自当前项目的快照标签 */
  function initSnapshotTagFilter() {
    const sel = $('snap-tag-filter');
    if (!sel) return;
    sel.addEventListener('change', () => {
      snapshotTagFilter = sel.value || '';
      renderSnapshots(lastSnapshotItems, lastSnapshotSelected);
    });
  }
  function refreshSnapshotTagOptions() {
    const sel = $('snap-tag-filter');
    if (!sel) return;
    const tags = [];
    for (const s of lastSnapshotItems) for (const t of snapTagsOf(s)) if (tags.indexOf(t) < 0) tags.push(t);
    tags.sort();
    try {
      sel.innerHTML = '';
      const all = el('option'); all.value = ''; all.textContent = '全部标签'; sel.appendChild(all);
      for (const t of tags) { const o = el('option'); o.value = t; o.textContent = t; sel.appendChild(o); }
      sel.value = tags.indexOf(snapshotTagFilter) >= 0 ? snapshotTagFilter : '';
    } catch (e) { /* 桩环境 */ }
  }

  /* 快照列表筛选（#snap-filter）：纯客户端筛名称，输入即重渲染 */
  function initSnapshotFilter() {
    const input = $('snap-filter');
    if (!input) return;
    snapshotFilter = input.value || '';
    input.addEventListener('input', () => {
      snapshotFilter = input.value || '';
      renderSnapshots(lastSnapshotItems, lastSnapshotSelected);
    });
    initSnapshotTagFilter();
  }

  function texName(t) {
    const o = TEX_OPTIONS.find(x => x.v === t);
    return o ? o.label : String(t);
  }
  function matName(k) {
    return NS.materials.PRESETS[k] ? NS.materials.PRESETS[k].name : String(k);
  }
  function shapeName(k) {
    return NS.baseSdf.SHAPES[k] ? NS.baseSdf.SHAPES[k].label : String(k);
  }
  const CLIP_NAMES = { solid: '底座外侧', inner: '边框里侧', none: '不裁切' };
  function clipName(k) { return CLIP_NAMES[k] || CLIP_NAMES.solid; }
  function fmtNum(v) {
    if (typeof v !== 'number') return String(v == null ? '—' : v);
    return String(Math.round(v * 100) / 100);
  }

  function sourceName(s) {
    return s === 'ai-generate' ? 'AI 文生图'
      : (s === 'raster-import' ? '本地位图导入'
        : (s === 'builtin-material' ? '素材库' : '本地/内置'));
  }

  /* 旧快照（shapeOffset/shapeScale、base.radiusScale/offset）→ 新图层变换字段 */
  function snapPattern(p) {
    if (p.patternTransform) return p.patternTransform;
    return {
      x: p.shapeOffset ? -p.shapeOffset[0] : 0,
      y: p.shapeOffset ? -p.shapeOffset[1] : 0,
      scale: p.shapeScale != null ? p.shapeScale : 1,
      rotation: 0,
    };
  }
  function snapBase(p) {
    if (p.baseTransform) return p.baseTransform;
    return {
      x: p.base && p.base.offset ? -p.base.offset[0] : 0,
      y: p.base && p.base.offset ? -p.base.offset[1] : 0,
      scale: p.base && p.base.radiusScale != null ? p.base.radiusScale : 1.2,
      rotation: 0,
    };
  }

  const AI_LABELS = ['生成提示词', '生成模型', '生成尺寸', '矢量化', '生成时间'];

  /**
   * 快照文档（SnapshotDocV2）vs 当前状态的参数对比行。
   * ★ 这里的历史缺陷（spec-02 S8）：AI 元数据在 **doc.patterns[i].aiMeta**，
   *   不是 doc.aiMeta —— 旧实现读后者，所以 5 条 AI 行从未渲染过。
   * @param {object} p  SnapshotDocV2
   * @param {object} st 当前 state
   * @returns {Array<{label:string, snapVal:string, curVal:string, href?:string, curHref?:string}>}
   */
  function buildSnapshotRows(p, st) {
    const doc = p || {};
    const curState = st || {};
    const add = (label, snapVal, curVal, extra) => Object.assign({ label, snapVal, curVal }, extra || {});
    const rows = [];
    const docPatterns = Array.isArray(doc.patterns) ? doc.patterns
      : (Array.isArray(doc.patternItems) ? doc.patternItems : []);
    const curPatterns = Array.isArray(curState.patternItems) ? curState.patternItems
      : (Array.isArray(curState.patterns) ? curState.patterns : []);
    const curById = new Map();
    for (const x of curPatterns) if (x && x.id != null) curById.set(String(x.id), x);

    const docMat = doc.mat || {};
    const curMat = curState.mat || {};
    const docLayers = doc.layers || {};
    const curLayers = curState.layers || {};
    const docLight = doc.light || {};
    const curLight = curState.light || {};
    const docTex = doc.tex || {};
    const curTex = curState.tex || {};
    const docBase = doc.base || {};
    const curBase = curState.base || {};
    const docGroupT = doc.patternGroupTransform || snapPattern(doc);
    const curGroupT = curState.patternGroupTransform || snapPattern(curState);
    const docBaseT = doc.baseTransform || snapBase(doc);
    const curBaseT = curState.baseTransform || snapBase(curState);

    const fmtTime = v => (v ? (function () {
      const d = new Date(v);
      return isNaN(d.getTime()) ? String(v) : d.toLocaleString('zh-CN', { hour12: false });
    })() : '—');
    const fmtVec = m => {
      if (!m || !m.vectorize) return '—';
      const v = m.vectorize;
      return `${v.auto ? '自动' : '手动'} · 阈值 ${v.threshold} · ${v.preset || 'line'}${v.invert ? ' · 反相' : ''}`;
    };
    const aiPatterns = docPatterns.filter(sp => sp && sp.aiMeta);
    aiPatterns.forEach((sp, idx) => {
      const ai = sp.aiMeta;
      const cur = (curById.get(String(sp.id)) || {}).aiMeta || null;
      /* 多个 AI 图案时加前缀，避免 5 行重名分不清；单个时保持 labels 精确 */
      const prefix = aiPatterns.length > 1 ? ((sp.name || ('图案 ' + (idx + 1))) + ' · ') : '';
      rows.push(add(prefix + '生成提示词', ai.prompt || '—', (cur && cur.prompt) || '—'));
      rows.push(add(prefix + '生成模型',
        (ai.provider || '—') + ' / ' + (ai.model || '—'),
        cur ? ((cur.provider || '—') + ' / ' + (cur.model || '—')) : '—'));
      rows.push(add(prefix + '生成尺寸', ai.size || '—', (cur && cur.size) || '—'));
      rows.push(add(prefix + '矢量化', fmtVec(ai), fmtVec(cur)));
      rows.push(add(prefix + '生成时间', fmtTime(ai.generatedAt), cur ? fmtTime(cur.generatedAt) : '—'));
      if (ai.assetId) {
        rows.push(add(prefix + '原图', '查看原图', cur && cur.assetId ? '查看当前原图' : '—', {
          href: '/api/assets/' + String(ai.assetId),
          curHref: cur && cur.assetId ? '/api/assets/' + String(cur.assetId) : null,
        }));
      } else {
        rows.push(add(prefix + '原图', '—', cur && cur.assetId ? '查看当前原图' : '—'));
      }
    });

    /* 全局参数对比（doc 与 state 字段口径见 spec-02 §2.2） */
    rows.push(add('材质', matName(docMat.key), matName(curMat.key)));
    rows.push(add('高光', fmtNum(docMat.specular), fmtNum(curMat.specular)));
    rows.push(add('金属度', fmtNum(docMat.metallic), fmtNum(curMat.metallic)));
    rows.push(add('粗糙', fmtNum(docMat.roughness), fmtNum(curMat.roughness)));
    rows.push(add('光泽', fmtNum(docMat.shininess), fmtNum(curMat.shininess)));
    rows.push(add('图案数', String(docPatterns.length), String(curPatterns.length)));
    rows.push(add('图案 X', fmtNum(docGroupT.x), fmtNum(curGroupT.x)));
    rows.push(add('图案 Y', fmtNum(docGroupT.y), fmtNum(curGroupT.y)));
    rows.push(add('图案缩放', fmtNum(docGroupT.scale), fmtNum(curGroupT.scale)));
    rows.push(add('图案旋转', fmtNum(docGroupT.rotation), fmtNum(curGroupT.rotation)));
    rows.push(add('启用底座', docBase.enabled ? '开' : '关', curBase.enabled ? '开' : '关'));
    rows.push(add('底座形状', shapeName(docBase.shape), shapeName(curBase.shape)));
    rows.push(add('底板大小', fmtNum(docBaseT.scale), fmtNum(curBaseT.scale)));
    rows.push(add('底板旋转', fmtNum(docBaseT.rotation), fmtNum(curBaseT.rotation)));
    rows.push(add('边框宽度', fmtNum(docBase.borderWidth), fmtNum(curBase.borderWidth)));
    rows.push(add('边框材质', matName(docBase.borderMaterial), matName(curBase.borderMaterial)));
    rows.push(add('裁切基准', clipName(doc.clipMode), clipName(curState.clipMode)));
    rows.push(add('倒角宽度', fmtNum(docLayers.chamferWidth), fmtNum(curLayers.chamferWidth)));
    rows.push(add('倒角高度', fmtNum(docLayers.chamferHeight), fmtNum(curLayers.chamferHeight)));
    rows.push(add('倒角峰值', fmtNum(docLayers.chamferFalloff), fmtNum(curLayers.chamferFalloff)));
    rows.push(add('浮雕高度', fmtNum(docLayers.reliefHeight), fmtNum(curLayers.reliefHeight)));
    rows.push(add('浮雕软边', fmtNum(docLayers.reliefSoft), fmtNum(curLayers.reliefSoft)));
    rows.push(add('底板高度', fmtNum(docLayers.baseHeight), fmtNum(curLayers.baseHeight)));
    rows.push(add('立体深度', fmtNum(docLayers.depthScale), fmtNum(curLayers.depthScale)));
    rows.push(add('纹路', texName(docTex.type), texName(curTex.type)));
    rows.push(add('纹路密度', fmtNum(docTex.density), fmtNum(curTex.density)));
    rows.push(add('纹路深度', fmtNum(docTex.depth), fmtNum(curTex.depth)));
    rows.push(add('主光强度', fmtNum(docLight.intensity), fmtNum(curLight.intensity)));
    rows.push(add('环境光', fmtNum(docLight.ambient), fmtNum(curLight.ambient)));
    rows.push(add('补光强度', fmtNum(docLight.fill), fmtNum(curLight.fill)));

    /* 逐图案摘要（名称 + 来源 + 填色）：doc.patterns 是唯一真源 */
    const p0 = docPatterns[0];
    if (p0) {
      const c0 = curById.get(String(p0.id));
      rows.push(add('首个图案来源', sourceName(p0.source), sourceName(c0 && c0.source)));
      rows.push(add('图案填色',
        p0.fill && p0.fill.color ? String(p0.fill.color) : '自动',
        c0 && c0.fill && c0.fill.color ? String(c0.fill.color) : '自动'));
    }
    /* 文本层统计 */
    const docText = Array.isArray(doc.textLayers) ? doc.textLayers : [];
    const curText = Array.isArray(curState.textLayers) ? curState.textLayers : [];
    let docBoxes = 0; let curBoxes = 0;
    for (const l of docText) docBoxes += (l && Array.isArray(l.boxes) ? l.boxes.length : 0);
    for (const l of curText) curBoxes += (l && Array.isArray(l.boxes) ? l.boxes.length : 0);
    rows.push(add('文本层数', String(docText.length), String(curText.length)));
    rows.push(add('文本框数', String(docBoxes), String(curBoxes)));
    return rows;
  }

  function renderSnapshotDetail(snapshot, st) {
    const wrap = $('snap-detail');
    if (!wrap) return;
    wrap.innerHTML = '';
    if (!snapshot) {
      const empty = el('div', 'snap-detail-empty');
      empty.textContent = '选中快照后查看参数详情与对比';
      wrap.appendChild(empty);
      return;
    }
    const title = el('div', 'snap-detail-title');
    title.textContent = (snapshot.name || '未命名快照') + ' · 参数对比';
    wrap.appendChild(title);

    const metaLine = el('div', 'snap-detail-meta');
    const metaParts = [fmtSnapTime(snapshot)];
    if (snapshot.kind) metaParts.push(snapshot.kind === 'autosave' ? '自动存稿' : (snapshot.kind === 'checkpoint' ? '检查点' : '手动'));
    const sumText = snapSummaryText(snapshot.summary);
    if (sumText) metaParts.push(sumText);
    metaLine.textContent = metaParts.join(' · ');
    wrap.appendChild(metaLine);

    /* 快照 id：完整可见 + 一键复制，便于填到管理端「徽章设计」页绑定成就 */
    const idRow = el('div', 'snap-detail-id');
    const idLbl = el('span', 'snap-detail-id-lbl'); idLbl.textContent = '快照 id';
    const idCode = el('code', 'snap-id'); idCode.textContent = snapshot.id || '?';
    const idCopy = el('button', 'snap-id-copy');
    idCopy.type = 'button';
    idCopy.textContent = '复制 id';
    idCopy.title = '复制快照 id（用于绑定成就）';
    idCopy.addEventListener('click', () => copySnapshotId(snapshot.id));
    idRow.append(idLbl, idCode, idCopy);
    wrap.appendChild(idRow);

    const doc = snapshot.doc || snapshot.params;
    if (!doc) {
      const empty = el('div', 'snap-detail-empty');
      empty.textContent = '快照详情尚未加载（id：' + (snapshot.id || '?') + '）';
      wrap.appendChild(empty);
      return;
    }
    const head = el('div', 'snap-param');
    head.innerHTML = '<span class="p-lbl">参数</span><span class="p-val" style="font-weight:600">快照</span><span class="p-cur" style="font-weight:600">当前</span>';
    wrap.appendChild(head);
    for (const r of buildSnapshotRows(doc, st)) {
      const row = el('div', 'snap-param');
      if (String(r.snapVal) !== String(r.curVal)) row.classList.add('diff');
      const lbl = el('span', 'p-lbl'); lbl.textContent = r.label;
      const val = el('span', 'p-val');
      if (r.href) {
        const a = el('a', 'snap-link');
        a.textContent = r.snapVal;
        a.setAttribute('href', r.href);
        a.setAttribute('target', '_blank');
        a.setAttribute('rel', 'noopener noreferrer');
        val.appendChild(a);
      } else {
        val.textContent = r.snapVal;
      }
      const cur = el('span', 'p-cur');
      if (r.curHref) {
        const a2 = el('a', 'snap-link');
        a2.textContent = r.curVal;
        a2.setAttribute('href', r.curHref);
        a2.setAttribute('target', '_blank');
        a2.setAttribute('rel', 'noopener noreferrer');
        cur.appendChild(a2);
      } else {
        cur.textContent = r.curVal;
      }
      row.append(lbl, val, cur);
      wrap.appendChild(row);
    }
  }

  function openSnapshotNameModal(defaultName, onConfirm) {
    pendingSnapshotConfirm = onConfirm;
    $('snap-name-input').value = defaultName || '';
    $('snap-name-mask').classList.add('show');
    const inp = $('snap-name-input');
    inp.focus();
    inp.select();
  }

  function closeSnapshotNameModal() {
    $('snap-name-mask').classList.remove('show');
    pendingSnapshotConfirm = null;
  }

  /* ---------- 顶栏：项目选择器 + 连接角标（spec-04 §4.1） ---------- */

  function renderProjectSelect(projects, currentId, opts) {
    const sel = $('project-select');
    if (!sel) return;
    const o = opts || {};
    const items = Array.isArray(projects) ? projects.filter(Boolean) : [];
    try {
      sel.innerHTML = '';
      const active = items.filter(p => p.status !== 'archived');
      const archived = items.filter(p => p.status === 'archived');
      const addOption = (p, parent) => {
        const opt = el('option');
        opt.value = p.id;
        opt.textContent = p.title || p.id;
        (parent || sel).appendChild(opt);
      };
      for (const p of active) addOption(p);
      if (archived.length) {
        const group = document.createElement('optgroup');
        group.label = '（已归档）';
        for (const p of archived) addOption(p, group);
        sel.appendChild(group);
      }
      sel.value = currentId || '';
      sel.disabled = !!o.offline;
    } catch (e) { /* DOM 桩环境 */ }
  }

  function setConnState(st) {
    const badge = $('conn-badge');
    if (!badge) return;
    const s = st || {};
    let text = '已连接';
    let cls = 'ok';
    if (s.lowSpace) { text = '空间不足'; cls = 'warn'; }
    else if (!s.available) {
      text = ((NS.historyStore && NS.historyStore.MESSAGES && NS.historyStore.MESSAGES.offlineBadge)
        || '离线·本地暂存') + (s.pending ? ' ' + s.pending : '');
      cls = 'offline';
    } else if (s.pending) {
      text = '已连接 · ' + s.pending + ' 项待同步';
      cls = 'sync';
    }
    badge.textContent = text;
    badge.className = 'conn-badge ' + cls;
    badge.title = s.available ? '数据库已连接' : '服务端不可用（本地暂存，恢复后自动补传）';
  }

  function initProjectBar() {
    const sel = $('project-select');
    if (sel) {
      sel.addEventListener('change', () => {
        if (handlers.onSwitchProject) handlers.onSwitchProject(sel.value);
      });
    }
    const btnNew = $('btn-new-project');
    if (btnNew) btnNew.addEventListener('click', () => handlers.onCreateProject && handlers.onCreateProject());
    const btnExport = $('btn-export-project');
    if (btnExport) btnExport.addEventListener('click', () => handlers.onExportProjectPackage && handlers.onExportProjectPackage());
  }

  /* ---------- 状态显示 ---------- */

  function toast(msg, type) {
    const t = $('toast');
    t.textContent = msg;
    const cls = type === true ? 'err' : (type || '');
    t.className = 'toast show' + (cls ? ' ' + cls : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), cls === 'err' ? 10000 : 3400);
  }

  function setStatus(txt) { $('status-line').textContent = txt; }

  function appendLog(msg) {
    const log = $('render-log');
    if (!log) return;
    if (log.textContent === '—') log.textContent = '';
    const ts = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    log.textContent = `[${ts}] ${msg}\n` + log.textContent;
    const lines = log.textContent.split('\n');
    if (lines.length > 40) log.textContent = lines.slice(0, 40).join('\n');
  }

  function setProgress(pct, label) {
    if (pct == null) {
      $('export-progress').classList.remove('on');
      $('export-progress-bar').style.width = '0%';
      $('export-progress-label').textContent = '';
      return;
    }
    $('export-progress').classList.add('on');
    $('export-progress-bar').style.width = Math.round(pct * 100) + '%';
    if (label) $('export-progress-label').textContent = `${label} ${Math.round(pct * 100)}%`;
  }

  function setExporting(on) {
    const btn = $('btn-export');
    const cfm = $('btn-export-confirm');
    if (btn) { btn.disabled = on; btn.textContent = on ? '导出中…' : '导出图片'; }
    if (cfm) cfm.disabled = on;
  }

  /* ---------- 导出设置弹层（body 级 fixed） ---------- */
  const EXPORT_PREF_KEY = 'badge.export.v1';
  let exportPopInit = false;

  function currentExportConfig() {
    const fmt = $('sel-export-format');
    const res = $('sel-export-res');
    const bg = $('sel-export-bg');
    const q = $('sel-export-quality');
    const rg = $('sel-export-range');
    return {
      format: fmt ? fmt.value : 'png',
      size: res ? Number(res.value) : 2048,
      background: bg ? bg.value : 'transparent',
      quality: q ? Number(q.value) : 0.92,
      range: rg ? rg.value : 'crop',
    };
  }

  function readExportPrefs() {
    try {
      const p = JSON.parse(localStorage.getItem(EXPORT_PREF_KEY) || 'null');
      if (p && typeof p === 'object') return p;
    } catch (e) { /* 忽略 */ }
    return null;
  }

  function syncExportUI() {
    const fmt = $('sel-export-format');
    const bg = $('sel-export-bg');
    const q = $('sel-export-quality');
    const rg = $('sel-export-range');
    if (!fmt) return;
    const format = fmt.value;
    const isJpeg = format === 'jpeg';
    if (bg) {
      bg.disabled = isJpeg;
      if (isJpeg) bg.value = 'white';
    }
    if (q) q.disabled = format === 'png';
    const cfg = NS.exportConfig.normalizeExportConfig(currentExportConfig());
    if (rg) rg.value = cfg.range;
    const preview = $('export-name-preview');
    if (preview) preview.textContent = cfg.filename;
    /* 范围说明：画布档会带上当前缩放/平移与画布空白，裁切档只保证主体居中 */
    const hint = $('export-range-hint');
    if (hint) {
      hint.textContent = cfg.range === 'canvas'
        ? '画布：与画布视口 1:1（含当前缩放/平移与空白区域）'
        : '透明裁切：主体居中、四周裁紧（构图与画布同比例，主体略放大）';
    }
    const confirm = $('btn-export-confirm');
    if (confirm) confirm.textContent = '导出 ' + String(cfg.format).toUpperCase() + ' · ' + cfg.size + 'px';
    try {
      localStorage.setItem(EXPORT_PREF_KEY, JSON.stringify({
        format: cfg.format, size: cfg.size,
        background: cfg.background, quality: cfg.quality, range: cfg.range,
      }));
    } catch (e) { /* 忽略 */ }
  }

  function placeExportPop() {
    const pop = $('export-pop');
    const btn = $('btn-export');
    if (!pop || !btn || pop.hidden) return;
    const r = btn.getBoundingClientRect();
    const w = pop.offsetWidth || 300;
    const h = pop.offsetHeight || 320;
    let left = Math.min(window.innerWidth - w - 12, Math.max(12, r.right - w));
    let top = r.bottom + 8;
    if (top + h > window.innerHeight - 12) top = Math.max(12, r.top - h - 8);
    pop.style.left = Math.round(left) + 'px';
    pop.style.top = Math.round(top) + 'px';
  }

  function openExportPop() {
    const pop = $('export-pop');
    const btn = $('btn-export');
    if (!pop) return;
    pop.hidden = false;
    syncExportUI();
    placeExportPop();
    if (btn) btn.setAttribute('aria-expanded', 'true');
    const first = pop.querySelector('select');
    if (first) { try { first.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ } }
  }

  function closeExportPop(restoreFocus) {
    const pop = $('export-pop');
    const btn = $('btn-export');
    if (pop) pop.hidden = true;
    if (btn) {
      btn.setAttribute('aria-expanded', 'false');
      if (restoreFocus) { try { btn.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ } }
    }
  }

  function initExportPopover() {
    if (exportPopInit) return;
    const pop = $('export-pop');
    const btn = $('btn-export');
    if (!pop || !btn) return;
    exportPopInit = true;

    const pref = readExportPrefs();
    if (pref) {
      const fmt = $('sel-export-format');
      const res = $('sel-export-res');
      const bg = $('sel-export-bg');
      const q = $('sel-export-quality');
      const rg = $('sel-export-range');
      if (fmt && ['png', 'jpeg', 'webp'].includes(pref.format)) fmt.value = pref.format;
      if (res && [1024, 2048, 4096].includes(Number(pref.size))) res.value = String(pref.size);
      if (bg && ['transparent', 'white'].includes(pref.background)) bg.value = pref.background;
      if (q && Number.isFinite(Number(pref.quality))) q.value = String(pref.quality);
      /* 旧偏好没有 range 字段 → 保持 DOM 默认 'crop'（与历史透明 PNG 行为最接近） */
      if (rg && NS.exportConfig.RANGES.includes(pref.range)) rg.value = pref.range;
    }
    syncExportUI();

    btn.addEventListener('click', () => {
      if (pop.hidden) openExportPop(); else closeExportPop(false);
    });
    const closeBtn = $('export-pop-close');
    if (closeBtn) closeBtn.addEventListener('click', () => closeExportPop(true));
    const cancel = $('export-pop-cancel');
    if (cancel) cancel.addEventListener('click', () => closeExportPop(true));
    const confirm = $('btn-export-confirm');
    if (confirm) confirm.addEventListener('click', () => {
      closeExportPop(false);
      handlers.onExport();
    });

    for (const id of ['sel-export-format', 'sel-export-res', 'sel-export-bg', 'sel-export-quality', 'sel-export-range']) {
      const elx = $(id);
      if (!elx) continue;
      elx.addEventListener('change', () => {
        if (id === 'sel-export-res') handlers.onExportRes(Number(elx.value));
        syncExportUI();
      });
      elx.addEventListener('input', syncExportUI);
    }

    document.addEventListener('pointerdown', e => {
      if (pop.hidden) return;
      if (pop.contains(e.target) || btn.contains(e.target)) return;
      closeExportPop(false);
    }, true);
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !pop.hidden) {
        e.preventDefault(); e.stopPropagation();
        closeExportPop(true);
      }
    }, true);
    window.addEventListener('resize', placeExportPop);
    btn.setAttribute('aria-expanded', 'false');
  }

  function setZoomLabel(z) {
    $('zoom-label').textContent = Math.round(z * 100) + '%';
  }

  /* ---------- 折叠持久化 ---------- */

  function loadCollapse() {
    try { return JSON.parse(localStorage.getItem(COLLAPSE_KEY)) || {}; } catch (e) { return {}; }
  }
  function saveCollapse(map) {
    try { localStorage.setItem(COLLAPSE_KEY, JSON.stringify(map)); } catch (e) { /* 忽略 */ }
  }

  function initCollapse() {
    const saved = loadCollapse();
    const secs = document.querySelectorAll('.sec[data-panel]');
    secs.forEach(sec => {
      const id = sec.dataset.panel;
      if (id in saved) sec.open = !!saved[id];
      sec.addEventListener('toggle', () => {
        saved[id] = sec.open;
        saveCollapse(saved);
      });
    });
  }

  function initSnapshotPanel() {
    const panel = $('snapshot-panel');
    const btn = $('btn-toggle-snapshot');
    let open = localStorage.getItem(SNAP_PANEL_KEY) !== '0'; // 默认展开
    const apply = () => {
      panel.classList.toggle('collapsed', !open);
      btn.textContent = open ? '关闭快照' : '打开快照';
    };
    const setOpen = v => {
      open = v;
      try { localStorage.setItem(SNAP_PANEL_KEY, v ? '1' : '0'); } catch (e) { /* 忽略 */ }
      apply();
    };
    apply();
    btn.addEventListener('click', () => setOpen(!open));
    $('btn-close-snapshot').addEventListener('click', () => setOpen(false));
  }

  function initLeftPanel() {
    const panel = $('panel');
    if (!panel) return;
    const btn = $('btn-toggle-panel');
    const expand = $('btn-expand-side');
    const KEY = 'badge.sidePanel.v1';
    const ui = { tab: 'layers', collapsed: false, width: 340 };
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (saved && (saved.tab === 'layers' || saved.tab === 'params')) ui.tab = saved.tab;
      if (saved) ui.collapsed = !!saved.collapsed;
    } catch (e) { /* 忽略 */ }

    const apply = () => {
      panel.dataset.tab = ui.tab;
      panel.classList.toggle('collapsed', ui.collapsed);
      const tl = $('tab-layers'), tp = $('tab-params');
      if (tl) { tl.classList.toggle('active', ui.tab === 'layers'); tl.setAttribute('aria-selected', ui.tab === 'layers' ? 'true' : 'false'); }
      if (tp) { tp.classList.toggle('active', ui.tab === 'params'); tp.setAttribute('aria-selected', ui.tab === 'params' ? 'true' : 'false'); }
      const pl = $('pane-layers'), pp = $('pane-params');
      if (pl) pl.hidden = ui.tab !== 'layers';
      if (pp) pp.hidden = ui.tab !== 'params';
      if (btn) btn.textContent = ui.collapsed ? '展开侧栏' : '收起侧栏';
      if (expand) expand.hidden = !ui.collapsed;
    };
    const save = () => {
      try { localStorage.setItem(KEY, JSON.stringify({ tab: ui.tab, collapsed: ui.collapsed, width: 340 })); } catch (e) { /* 忽略 */ }
    };
    const setTab = t => {
      if (t !== 'layers' && t !== 'params') return;
      ui.tab = t; apply(); save();
      if (NS.layerStack) NS.layerStack.render();
    };
    const setCollapsed = v => {
      ui.collapsed = !!v; apply(); save();
      setTimeout(() => { if (NS.renderer && NS.renderer.fit) NS.renderer.fit(); }, 200);
    };
    sideTabSetter = setTab;
    if ($('tab-layers')) $('tab-layers').addEventListener('click', () => setTab('layers'));
    if ($('tab-params')) $('tab-params').addEventListener('click', () => setTab('params'));
    if ($('btn-collapse-side')) $('btn-collapse-side').addEventListener('click', () => setCollapsed(true));
    if (expand) expand.addEventListener('click', () => setCollapsed(false));
    if (btn) btn.addEventListener('click', () => setCollapsed(!ui.collapsed));

    /* 属性页把「文本框属性」置顶的逻辑已废弃：文本参数改由图层页「参数调试」承载 */

    window.addEventListener('keydown', e => {
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if ((e.ctrlKey || e.metaKey) && e.altKey && !e.shiftKey) {
        const k = String(e.key || '').toLowerCase();
        if (k === 'n') { e.preventDefault(); handlers.onAddTextLayer(null); return; }
        if (k === 'd' && state.textSelection) { e.preventDefault(); handlers.onDuplicateTextLayer(state.textSelection); return; }
      }
      if (!e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === '1') { e.preventDefault(); setTab('layers'); }
      else if (e.key === '2') { e.preventDefault(); setTab('params'); }
      else if (e.key === '0') { e.preventDefault(); setCollapsed(!ui.collapsed); }
    });
    panel.addEventListener('transitionend', e => {
      if (e.propertyName === 'width' && NS.renderer && NS.renderer.fit) NS.renderer.fit();
    });
    apply();
  }

  /* ---------- 图层参数调试抽屉 ----------
   * 把「素材与参数」里的图层卡迁到图层页抽屉：只移动 DOM 节点，不改控件 id，
   * 因此 js/ui.js 里既有的初始化与事件绑定全部继续有效。
   *
   * 四张图案卡的归属（方案 02 册 §3.3）：
   *   图案层整体浮窗  → shape（构图）+ mat（材质预设）+ tex（程序化纹路）—— 对全部图案生效
   *   图案 · N 浮窗   → shape（构图）+ fill（填色）—— 只对该图案生效
   * 每张卡全页只有一份实例，靠 moveParamsToSlot 搬动（不 clone、不 innerHTML）。 */

  const LAYER_PARAM_PANELS = { base: ['base'], pattern: ['shape', 'mat', 'tex'] };
  const PATTERN_ITEM_PANELS = ['shape', 'fill'];

  function paramPanelNode(kind) {
    return document.querySelector('details[data-panel="' + kind + '"]');
  }

  /* 图案项浮窗的 layerId 形如 'pattern:<itemId>' */
  function isPatternItemLayer(layerId) {
    return typeof layerId === 'string' && layerId.indexOf('pattern:') === 0;
  }

  function ensurePatternGroup() {
    let g = $('pattern-param-group');
    if (!g) { g = el('div', 'param-group'); g.id = 'pattern-param-group'; }
    for (const key of LAYER_PARAM_PANELS.pattern) {
      const node = paramPanelNode(key);
      if (node && node.parentNode !== g) g.appendChild(node);
    }
    return g;
  }

  function ensurePatternItemGroup() {
    let g = $('pattern-item-param-group');
    if (!g) { g = el('div', 'param-group'); g.id = 'pattern-item-param-group'; }
    for (const key of PATTERN_ITEM_PANELS) {
      const node = paramPanelNode(key);
      if (node && node.parentNode !== g) g.appendChild(node);
    }
    return g;
  }

  function stashNode(node) {
    const stash = $('param-stash');
    if (stash && node && node.parentNode !== stash) stash.appendChild(node);
  }

  /* 初始迁移：页面加载即把图层卡搬离「素材与参数」 */
  function initLayerParams() {
    const stash = $('param-stash');
    if (!stash) return;
    for (const key of ['base', 'shape', 'fill', 'region', 'mat', 'tex', 'text']) stashNode(paramPanelNode(key));
    stashNode(ensurePatternGroup());
    stashNode(ensurePatternItemGroup());
    initParamFloat();
    window.addEventListener('keydown', e => {
      if (!state || !state.paramsLayerId) return;
      if (e.key !== 'Escape') return;
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      e.preventDefault();
      handlers.onCloseLayerParams && handlers.onCloseLayerParams();
    });
  }

  function moveParamsToSlot(layerId) {
    const slot = $('layer-param-slot');
    if (!slot) return null;
    /* 先把 slot 内节点全部退回 stash，保证任一时刻每张卡只出现在一处 */
    while (slot.firstChild) stashNode(slot.firstChild);
    let node = null;
    if (layerId === 'base') node = paramPanelNode('base');
    else if (isPatternItemLayer(layerId)) node = ensurePatternItemGroup();
    else if (layerId === 'pattern') node = ensurePatternGroup();
    else node = paramPanelNode('text');
    if (node) slot.appendChild(node);
    if (state) state.patternPanel.slot = node && layerId !== 'base' && !layerId ? 'stash' : (node ? 'drawer' : 'stash');
    return node;
  }

  function showLayerParams(layerId) {
    const drawer = $('layer-params-drawer');
    if (!drawer) return;
    const node = moveParamsToSlot(layerId);
    if (!node) { closeLayerParams(); return; }
    drawer.hidden = false;
    placeFloat(false);
    /* 值回填：沿用各面板现有的刷新入口 */
    if (layerId === 'base') updateBase();
    else if (isPatternItemLayer(layerId)) {
      applyPatternPanelTab((state && state.patternPanel && state.patternPanel.tab) || 'compose');
      updateTransforms(); updateFill(); updatePatternScopeBadges(); updateAutoColor();
    } else if (layerId === 'pattern') {
      applyPatternPanelTab('compose');
      updateTransforms(); updateMat(); updateTexVisibility(); updatePatternScopeBadges();
    } else updateTextPanel();
    updateLayerStack();
    setDrawerTitle(layerId);
  }

  /* 浮窗标题：图案项时写明「图案 · N · 名称」 */
  function setDrawerTitle(layerId) {
    const draw = $('layer-params-drawer');
    if (!draw) return;
    let text = '图层参数';
    if (isPatternItemLayer(layerId) && state) {
      const id = layerId.slice('pattern:'.length);
      const idx = (state.patternItems || []).findIndex(p => p.id === id);
      const p = idx >= 0 ? state.patternItems[idx] : null;
      text = p ? ('图案 · ' + (idx + 1) + ' · ' + (p.name || p.id)) : '图案';
    } else if (layerId === 'pattern') text = '图案层（整体）';
    else if (layerId === 'base') text = '底板层';
    let titleEl = draw.querySelector('.lpd-title');
    if (!titleEl) {
      titleEl = el('div', 'lpd-title');
      draw.insertBefore(titleEl, draw.firstChild);
    }
    titleEl.textContent = text;
  }

  function closeLayerParams() {
    const drawer = $('layer-params-drawer');
    if (drawer) drawer.hidden = true;
    resetPatternPanelDom();
    updateLayerStack();
  }

  /* ---------- 填色 / 构图 子页签（唯一 DOM 显隐写入口） ---------- */
  function applyPatternPanelTab(tab) {
    const which = tab === 'fill' ? 'fill' : 'compose';
    const tabs = $('shape-tabs');
    const composeBody = $('shape-compose-body');
    const fillBody = $('fill');
    const fillPanel = $('fill-panel');
    const fillBtn = $('shape-tab-fill');
    const composeBtn = $('shape-tab-compose');
    const itemTarget = !!(state && state.patternEditTarget === 'item' && state.editPatternId);
    /* 整体态没有填色：页签禁用 + 隐藏，构图强制显示 */
    const allowed = itemTarget;
    if (fillBtn) {
      fillBtn.disabled = !allowed;
      fillBtn.hidden = !allowed;
      fillBtn.title = allowed ? '给当前图案填色' : '填色只对单个图案生效（点「图案 · N」卡的「参数」）';
    }
    if (tabs) tabs.hidden = !allowed;
    if (composeBtn) composeBtn.classList.toggle('active', !allowed || which === 'compose');
    if (fillBtn) fillBtn.classList.toggle('active', allowed && which === 'fill');
    const showFill = allowed && which === 'fill';
    if (composeBody) composeBody.hidden = showFill;
    if (fillBody) fillBody.hidden = !showFill;
    if (fillPanel) fillPanel.hidden = !showFill;
    return which;
  }

  /* 关闭浮窗时把四张卡退回「整体组」形态，避免下次打开残留填色页 */
  function resetPatternPanelDom() {
    const fillPanel = $('fill-panel');
    const fillBody = $('fill');
    const composeBody = $('shape-compose-body');
    if (fillBody) fillBody.hidden = true;
    if (fillPanel) fillPanel.hidden = true;
    if (composeBody) composeBody.hidden = false;
    const fillBtn = $('shape-tab-fill');
    const composeBtn = $('shape-tab-compose');
    if (fillBtn) { fillBtn.classList.remove('active'); fillBtn.disabled = true; fillBtn.hidden = true; }
    if (composeBtn) composeBtn.classList.add('active');
    const tabs = $('shape-tabs');
    if (tabs) tabs.hidden = true;
  }

  /* ---------- 参数浮窗：portal 到 body + 拖拽 + 位置记忆 ---------- */
  const PARAM_POS_KEY = 'badge.paramFloat.v1';
  let floatSaveTimer = null;
  let suppressSummaryClick = false;

  function defaultFloatPos() {
    const draw = $('layer-params-drawer');
    const w = (draw && draw.offsetWidth) || 340;
    const snap = $('snapshot-panel');
    const snapW = snap && !snap.classList.contains('collapsed')
      ? Math.round(snap.getBoundingClientRect().width) : 0;
    return { x: Math.max(8, window.innerWidth - w - 20 - snapW), y: 76 };
  }

  function clampFloatPos(x, y) {
    const draw = $('layer-params-drawer');
    const w = (draw && draw.offsetWidth) || 340;
    return {
      x: Math.min(window.innerWidth - 56, Math.max(8 + 56 - w, x)),
      y: Math.min(window.innerHeight - 56, Math.max(8, y)),
    };
  }

  function applyFloatPos(p) {
    const draw = $('layer-params-drawer');
    if (!draw) return;
    draw.style.left = Math.round(p.x) + 'px';
    draw.style.top = Math.round(p.y) + 'px';
  }

  function loadFloatPos() {
    try {
      const p = JSON.parse(localStorage.getItem(PARAM_POS_KEY) || 'null');
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) return p;
    } catch (e) { /* 忽略 */ }
    return null;
  }

  function saveFloatPos() {
    const draw = $('layer-params-drawer');
    if (!draw) return;
    const x = parseFloat(draw.style.left);
    const y = parseFloat(draw.style.top);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    try {
      localStorage.setItem(PARAM_POS_KEY, JSON.stringify({ x: Math.round(x), y: Math.round(y) }));
    } catch (e) { /* 忽略 */ }
  }

  function saveFloatPosDebounced() {
    if (floatSaveTimer) clearTimeout(floatSaveTimer);
    floatSaveTimer = setTimeout(() => { floatSaveTimer = null; saveFloatPos(); }, 300);
  }

  function placeFloat(force) {
    const draw = $('layer-params-drawer');
    if (!draw) return;
    const curX = parseFloat(draw.style.left);
    const curY = parseFloat(draw.style.top);
    let p;
    if (!force && Number.isFinite(curX) && Number.isFinite(curY)) {
      p = clampFloatPos(curX, curY);
    } else {
      const stored = loadFloatPos();
      const base = stored || defaultFloatPos();
      p = clampFloatPos(base.x, base.y);
    }
    applyFloatPos(p);
  }

  function startFloatDrag(e, fromSummary) {
    const draw = $('layer-params-drawer');
    if (!draw) return;
    const rect = draw.getBoundingClientRect();
    const start = { px: e.clientX, py: e.clientY, x: rect.left, y: rect.top };
    /* summary 拖拽不捕获指针：否则 click 会被重定向到 drawer，details 无法折叠 */
    const target = fromSummary ? window : draw;
    let moved = false;
    const onMove = ev => {
      const dx = ev.clientX - start.px;
      const dy = ev.clientY - start.py;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      moved = true;
      if (fromSummary && ev.cancelable) ev.preventDefault();
      applyFloatPos(clampFloatPos(start.x + dx, start.y + dy));
    };
    const onUp = () => {
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
      target.removeEventListener('pointercancel', onUp);
      if (!fromSummary) {
        try { draw.releasePointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
      }
      if (!moved) return;
      saveFloatPosDebounced();
      if (fromSummary) {
        suppressSummaryClick = true;
        setTimeout(() => { suppressSummaryClick = false; }, 400);
      }
    };
    if (!fromSummary) {
      try { draw.setPointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
    }
    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
    target.addEventListener('pointercancel', onUp);
  }

  function initParamFloat() {
    const draw = $('layer-params-drawer');
    if (!draw || draw.dataset.floatInit === '1') return;
    draw.dataset.floatInit = '1';
    /* portal：脱离 .side-tabs 的 overflow 裁剪 */
    document.body.appendChild(draw);
    placeFloat(true);

    const close = $('lpd-close');
    if (close) {
      close.addEventListener('click', e => {
        e.preventDefault(); e.stopPropagation();
        handlers.onCloseLayerParams && handlers.onCloseLayerParams();
      });
    }
    const grip = $('lpf-grip');
    if (grip) {
      grip.addEventListener('pointerdown', e => {
        if (e.button !== 0) return;
        e.preventDefault(); e.stopPropagation();
        startFloatDrag(e, false);
      });
    }
    /* 按住 summary 拖动（未超过 4px 阈值时仍是折叠/展开） */
    draw.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      const sum = e.target.closest('summary');
      if (!sum || e.target.closest('.help-btn')) return;
      startFloatDrag(e, true);
    });
    draw.addEventListener('click', e => {
      if (suppressSummaryClick && e.target.closest('summary')) {
        e.preventDefault(); e.stopPropagation();
        suppressSummaryClick = false;
      }
    }, true);
    window.addEventListener('resize', () => placeFloat(false));
  }

  /* ---------- 通用确认框（body 级 alertdialog） ---------- */
  function confirmDialog(opts) {
    const o = opts || {};
    return new Promise(resolve => {
      const mask = document.createElement('div');
      mask.className = 'modal-mask show';
      mask.id = 'confirm-mask';
      const modal = document.createElement('div');
      modal.className = 'modal';
      modal.setAttribute('role', 'alertdialog');
      modal.setAttribute('aria-modal', 'true');

      const title = document.createElement('div');
      title.className = 'modal-title';
      title.textContent = o.title || '确认';
      modal.appendChild(title);

      if (o.message) {
        const msg = document.createElement('p');
        msg.className = 'confirm-msg';
        msg.textContent = o.message;
        modal.appendChild(msg);
      }

      const ops = document.createElement('div');
      ops.className = 'modal-ops';
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.className = 'btn';
      cancel.textContent = o.cancelText || '取消';
      const ok = document.createElement('button');
      ok.type = 'button';
      ok.className = 'btn primary';
      ok.textContent = o.okText || '确定';
      if (o.danger) { ok.style.background = '#C0392B'; ok.style.borderColor = '#C0392B'; }
      ops.appendChild(cancel); ops.appendChild(ok);
      modal.appendChild(ops);
      mask.appendChild(modal);
      document.body.appendChild(mask);

      const done = v => {
        document.removeEventListener('keydown', onKey, true);
        mask.remove();
        resolve(v);
      };
      const onKey = e => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(false); }
      };
      document.addEventListener('keydown', onKey, true);
      mask.addEventListener('pointerdown', e => { if (e.target === mask) done(false); });
      cancel.addEventListener('click', () => done(false));
      ok.addEventListener('click', () => done(true));
      setTimeout(() => { try { ok.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ } }, 0);
    });
  }

  /* 新建文本框后唤醒输入光标：聚焦内容框并全选（空内容即直接输入）。
   * 2026-12-03 三期：内容框已搬进画布浮窗（#text-float-panel）。
   * 在浮窗里时不能走"展开 details + scrollIntoView"——那会滚动整个页面/侧栏，
   * 而浮窗是画布内的绝对定位元素，滚动只会让视野乱跳。 */
  function focusTextEditor() {
    const run = () => {
      const el = $('text-content');
      if (!el) return false;
      const inFloat = el.closest && el.closest('#text-float-panel');
      if (!inFloat) {
        const sec = el.closest('details');
        if (sec) sec.open = true;
        if (el.scrollIntoView) { try { el.scrollIntoView({ block: 'center' }); } catch (e) { /* 忽略 */ } }
      }
      el.focus();
      try { el.select(); } catch (e) { /* 忽略 */ }
      return document.activeElement === el;
    };
    requestAnimationFrame(() => {
      if (!run()) requestAnimationFrame(run);
    });
  }

  /* ---------- 初始化 / 重置 ---------- */

  function setState(st) { state = st; }
  function setSideTab(t) { if (sideTabSetter) sideTabSetter(t); }

  function init(st, h) {
    state = st;
    handlers = h;

    // 折叠持久化 + 面板开关
    initCollapse();
    initSnapshotPanel();
    initSnapshotFilter();
    initProjectBar();
    initLeftPanel();
    initLayerParams();
    initExportPopover();

    // 材质
    const selMat = $('sel-mat');
    for (const k of NS.materials.KEYS) {
      const o = el('option');
      o.value = k;
      o.textContent = NS.materials.PRESETS[k].name;
      selMat.appendChild(o);
    }
    selMat.addEventListener('change', () => handlers.onParam('mat', selMat.value));

    // 材质精细参数
    const matWrap = $('mat-fine-sliders');
    for (const k of Object.keys(SLIDERS.mat)) {
      matSliderEls[k] = makeSlider(matWrap, { ...SLIDERS.mat[k], value: state.mat[k] }, MAT_KEYMAP[k]);
    }

    // 材质优先（导入素材）：开启后图案填充色不再覆盖材质基色
    $('chk-mat-priority').addEventListener('change', e => handlers.onParam('matPriority', e.target.checked));

    // 线稿材质增强（细线自动判定，粗实心图案不生效）
    $('chk-line-art').addEventListener('change', e => handlers.onParam('lineArtEnabled', e.target.checked));
    const lineWrap = $('line-art-sliders');
    for (const k of Object.keys(SLIDERS.line)) {
      lineSliderEls[k] = makeSlider(lineWrap, { ...SLIDERS.line[k], value: state.lineArt[k] }, LINE_KEYMAP[k]);
    }
    updateLineArt();

    // 纹路
    const selTex = $('sel-tex');
    for (const t of TEX_OPTIONS) {
      const o = el('option');
      o.value = t.v;
      o.textContent = t.label;
      selTex.appendChild(o);
    }
    selTex.addEventListener('change', () => handlers.onParam('texType', +selTex.value));

    const selScope = $('sel-tex-scope');
    [['0', '纹路作用域：仅底板'], ['1', '纹路作用域：整个徽章表面']].forEach(([v, label]) => {
      const o = el('option');
      o.value = v;
      o.textContent = label;
      selScope.appendChild(o);
    });
    selScope.addEventListener('change', () => handlers.onParam('texScope', +selScope.value));

    const texWrap = $('tex-sliders');
    for (const k of Object.keys(SLIDERS.tex)) {
      texSliderEls[k] = makeSlider(texWrap, { ...SLIDERS.tex[k], value: state.tex[k] }, TEX_KEYMAP[k]);
    }

    // 立体参数
    const layerWrap = $('layer-sliders');
    for (const k of Object.keys(SLIDERS.layer)) {
      layerSliderEls[k] = makeSlider(layerWrap, { ...SLIDERS.layer[k], value: state.layers[k] }, k);
    }

    // 光源
    const lightWrap = $('light-sliders');
    for (const k of Object.keys(SLIDERS.light)) {
      lightSliderEls[k] = makeSlider(lightWrap, { ...SLIDERS.light[k], value: state.light[k] }, LIGHT_KEYMAP[k]);
    }
    const lightColorControl = makeColorControl(lightWrap, '主光颜色', rgbToHex(state.light.color),
      hex => handlers.onParam('lightColor', hexToRgb01(hex)));
    lightColorInput = lightColorControl.colorInput;
    lightColorHexInput = lightColorControl.hexInput;
    initLightDisk();
    lightElevInput = $('light-elev-input');
    lightAzimInput = $('light-azim-input');
    lightElevInput.addEventListener('change', applyLightAngleFromInputs);
    lightAzimInput.addEventListener('change', applyLightAngleFromInputs);

    // 图案层独立变换（位置 / 缩放 / 旋转）：初值取自「当前编辑目标」
    // （整体 = patternGroupTransform，单项 = activePattern().transform）
    const shapeWrap = $('shape-layer-sliders');
    for (const k of Object.keys(SLIDERS.shape)) {
      const pt = editTargetPt();
      const v = k === 'offsetX' ? pt.x : k === 'offsetY' ? pt.y
        : k === 'rotation' ? pt.rotation : pt.scale;
      shapeSliderEls[k] = makeSlider(shapeWrap, { ...SLIDERS.shape[k], value: v }, SHAPE_KEYMAP[k]);
    }
    $('btn-reset-shape-layer').addEventListener('click', () => {
      handlers.onParam('patternOffsetX', 0);
      handlers.onParam('patternOffsetY', 0);
      handlers.onParam('patternScale', 1);
      handlers.onParam('patternRotation', 0);
      updateTransforms();
    });
    $('btn-clear-svg').addEventListener('click', () => handlers.onClearSvg());
    $('btn-load-sample').addEventListener('click', () => handlers.onLoadSample());

    // 构图 / 填色 子页签（页签状态唯一真源 = state.patternPanel.tab；DOM 显隐走 applyPatternPanelTab）
    const shapeTabs = $('shape-tabs');
    if (shapeTabs) {
      shapeTabs.addEventListener('click', e => {
        const b = e.target.closest('button[data-shape-tab]');
        if (!b || b.disabled) return;
        handlers.onPatternPanelTab(b.dataset.shapeTab);
      });
    }

    // 填色（目标恒为「图案 · N」浮窗里的那个图案）
    fillColorInput = $('fill-color');
    fillColorHexInput = $('fill-color-val');
    fillColorInput.value = '#c0392b';
    fillColorHexInput.value = '#C0392B';
    fillColorInput.addEventListener('input', () => {
      fillColorHexInput.value = fillColorInput.value.toUpperCase();
      handlers.onFillColor(fillColorInput.value);
    });
    fillColorHexInput.addEventListener('change', () => {
      let v = fillColorHexInput.value.trim();
      if (!/^#?[0-9a-fA-F]{6}$/.test(v)) {
        fillColorHexInput.value = fillColorInput.value.toUpperCase();
        toast('请输入合法的 6 位十六进制色值', 'warn');
        return;
      }
      if (v[0] !== '#') v = '#' + v;
      v = v.toLowerCase();
      fillColorInput.value = v;
      fillColorHexInput.value = v.toUpperCase();
      handlers.onFillColor(v);
    });

    // —— 手工取色：20 套方案下拉 + 8 色色块（真源 = state.patternPanel.schemeId）——
    const schemeSel = $('sel-fill-scheme');
    if (schemeSel && NS.palettes) {
      schemeSel.innerHTML = '';
      for (const s of NS.palettes.SCHEMES) {
        const o = el('option');
        o.value = s.id;
        o.textContent = s.name + (s.tag ? ' · ' + s.tag : '');
        schemeSel.appendChild(o);
      }
      schemeSel.value = currentSchemeId();
      schemeSel.addEventListener('change', () => handlers.onPatternSchemeTab(schemeSel.value));
    }
    /* 兼容容器：#fill-schemes 保留 id（旧脚本/测试引用），内容改为空 */
    const schemeTabs = $('fill-schemes');
    if (schemeTabs) schemeTabs.innerHTML = '';
    renderSchemeSwatches(currentSchemeId());

    // —— 一键自动配色：20 个方案卡 + 3 档亮度 + 对称/材质开关 ——
    const autoWrap = $('auto-color-schemes');
    if (autoWrap && NS.palettes) {
      autoWrap.innerHTML = '';
      for (const s of NS.palettes.SCHEMES) {
        const card = el('button', 'auto-color-card');
        card.type = 'button';
        card.dataset.scheme = s.id;
        card.title = s.name + (s.tag ? ' · ' + s.tag : '') + '：一键把该图案所有可填区域按此方案上色';
        const dots = el('span', 'auto-color-dots');
        for (const c of s.colors) {
          const i = el('i');
          i.style.background = c.hex;
          dots.appendChild(i);
        }
        const label = el('span', 'auto-color-name');
        label.textContent = s.name;
        card.append(dots, label);
        card.addEventListener('click', () => handlers.onAutoColor(null, s.id));
        autoWrap.appendChild(card);
      }
    }
    const variantWrap = $('auto-color-variants');
    if (variantWrap) {
      variantWrap.addEventListener('click', e => {
        const b = e.target.closest('button[data-variant]');
        if (!b || b.disabled) return;
        handlers.onAutoColorVariant(null, Number(b.dataset.variant));
      });
    }
    const chkAutoMat = $('chk-auto-color-sync-mat');
    if (chkAutoMat) chkAutoMat.addEventListener('change', e => handlers.onAutoColorMat(null, e.target.checked));
    const btnAutoCancel = $('btn-auto-color-cancel');
    if (btnAutoCancel) btnAutoCancel.addEventListener('click', () => handlers.onCancelAutoColor(null));
    /* 自动配色之后的可逆操作 */
    const btnReapply = $('btn-auto-color-reapply');
    if (btnReapply) btnReapply.addEventListener('click', () => handlers.onAutoColorReapply(null));
    const btnResetAuto = $('btn-fill-reset-to-auto');
    if (btnResetAuto) btnResetAuto.addEventListener('click', () => handlers.onFillRevertToAuto(null));
    /* 状态行里的「手工改 N 处」：就地还原（事件委托，span 每次回填重建） */
    const fillStatus = $('fill-status');
    if (fillStatus) {
      const revert = e => {
        const sp = e.target && e.target.closest && e.target.closest('.fill-status-link');
        if (!sp) return;
        e.preventDefault();
        handlers.onFillRevertToAuto(null);
      };
      fillStatus.addEventListener('click', revert);
      fillStatus.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') revert(e);
      });
    }

    $('btn-fill-tool').addEventListener('click', () => handlers.onFillTool('fill'));
    const btnEyedropper = $('btn-fill-eyedropper');
    if (btnEyedropper) btnEyedropper.addEventListener('click', () => handlers.onFillTool('eyedropper'));
    $('btn-fill-none').addEventListener('click', () => handlers.onFillColor('none'));
    $('btn-fill-undo').addEventListener('click', () => handlers.onFillUndo());
    $('btn-fill-clear').addEventListener('click', () => handlers.onFillClear());

    // 作用域复位（材质 / 纹路 → 跟随整体）
    const matReset = $('btn-mat-scope-reset');
    if (matReset) matReset.addEventListener('click', () => {
      handlers.onResetPatternMaterialScope(state && state.editPatternId);
    });
    const texReset = $('btn-tex-scope-reset');
    if (texReset) texReset.addEventListener('click', () => {
      handlers.onResetPatternTexScope(state && state.editPatternId);
    });

    resetPatternPanelDom();
    updateFill();

    // 图层工具栏已收进侧栏：线稿预览在图层页底部
    const unlitSide = $('chk-unlit-side');
    if (unlitSide) unlitSide.addEventListener('change', e => handlers.onParam('unlit', e.target.checked));
    updateLayerBar();

    // 文本图层面板（模板 / 层列表 / 全参数）
    initTextPanel();
    if (NS.layerStack) NS.layerStack.init({ getState: () => state, handlers });
    if (NS.selectionOverlay) NS.selectionOverlay.init({ getState: () => state, handlers });
    updateTextPanel();

    // 底座
    $('chk-base').addEventListener('change', e => handlers.onParam('baseEnabled', e.target.checked));
    const selBaseShape = $('sel-base-shape');
    for (const k of Object.keys(NS.baseSdf.SHAPES)) {
      const o = el('option');
      o.value = k;
      o.textContent = NS.baseSdf.SHAPES[k].label;
      selBaseShape.appendChild(o);
    }
    selBaseShape.addEventListener('change', () => handlers.onParam('baseShape', selBaseShape.value));

    const selBaseMat = $('sel-base-material');
    for (const k of NS.materials.KEYS) {
      const o = el('option');
      o.value = k;
      o.textContent = NS.materials.PRESETS[k].name;
      selBaseMat.appendChild(o);
    }
    selBaseMat.addEventListener('change', () => handlers.onParam('baseBorderMaterial', selBaseMat.value));

    const selBaseDebug = $('sel-base-debug');
    selBaseDebug.addEventListener('change', () => handlers.onParam('baseDebug', Number(selBaseDebug.value)));

    const selBaseClip = $('sel-base-clip');
    selBaseClip.addEventListener('change', () => handlers.onParam('clipMode', selBaseClip.value));

    const baseWrap = $('base-sliders');
    for (const k of Object.keys(SLIDERS.base)) {
      const bt = state.baseTransform;
      const v = k === 'scale' ? bt.scale
        : k === 'rotation' ? bt.rotation
          : k === 'borderWidth' ? state.base.borderWidth
            : k === 'offsetX' ? bt.x : bt.y;
      baseSliderEls[k] = makeSlider(baseWrap, { ...SLIDERS.base[k], value: v }, BASE_KEYMAP[k]);
    }

    baseFillColorInput = $('base-fill-color');
    baseFillHexInput = $('base-fill-val');
    baseFillColorInput.addEventListener('input', () => {
      handlers.onParam('baseFillColor', hexToRgb01(baseFillColorInput.value));
      baseFillHexInput.value = baseFillColorInput.value.toUpperCase();
    });
    baseFillHexInput.addEventListener('change', () => {
      let v = baseFillHexInput.value.trim();
      if (!/^#?[0-9a-fA-F]{6}$/.test(v)) {
        baseFillHexInput.value = baseFillColorInput.value.toUpperCase();
        toast('请输入合法的 6 位十六进制色值', 'warn');
        return;
      }
      if (v[0] !== '#') v = '#' + v;
      v = v.toLowerCase();
      baseFillColorInput.value = v;
      baseFillHexInput.value = v.toUpperCase();
      handlers.onParam('baseFillColor', hexToRgb01(v));
    });
    const swatchWrap = $('base-fill-swatches');
    for (const c of FILL_SWATCH_COLORS) {
      const b = el('button', 'swatch');
      b.style.background = c;
      b.title = c.toUpperCase();
      b.addEventListener('click', () => {
        baseFillColorInput.value = c;
        baseFillHexInput.value = c.toUpperCase();
        handlers.onParam('baseFillColor', hexToRgb01(c));
      });
      swatchWrap.appendChild(b);
    }
    $('btn-reset-base-layer').addEventListener('click', () => {
      handlers.onParam('baseOffsetX', 0);
      handlers.onParam('baseOffsetY', 0);
      handlers.onParam('baseRotation', 0);
      updateTransforms();
    });
    updateBase();

    // 区域检查器（单选：名称/颜色/材质/高度/可见/锁定/层级；多选：批量颜色/材质）
    regionColorInput = $('region-color');
    regionColorHexInput = $('region-color-val');
    regionColorInput.addEventListener('input', () => {
      regionColorHexInput.value = regionColorInput.value.toUpperCase();
      const id = singleRegionId();
      if (id) handlers.onRegionColor(id, regionColorInput.value);
    });
    regionColorHexInput.addEventListener('change', () => {
      let v = regionColorHexInput.value.trim();
      if (!/^#?[0-9a-fA-F]{6}$/.test(v)) {
        regionColorHexInput.value = regionColorInput.value.toUpperCase();
        toast('请输入合法的 6 位十六进制色值', 'warn');
        return;
      }
      if (v[0] !== '#') v = '#' + v;
      v = v.toLowerCase();
      regionColorInput.value = v;
      regionColorHexInput.value = v.toUpperCase();
      const id = singleRegionId();
      if (id) handlers.onRegionColor(id, v);
    });
    const regionSwatchWrap = $('region-swatches');
    for (const c of FILL_SWATCH_COLORS) {
      const b = el('button', 'swatch');
      b.style.background = c;
      b.title = c.toUpperCase();
      b.addEventListener('click', () => {
        regionColorInput.value = c;
        regionColorHexInput.value = c.toUpperCase();
        const id = singleRegionId();
        if (id) handlers.onRegionColor(id, c);
      });
      regionSwatchWrap.appendChild(b);
    }
    $('region-name').addEventListener('change', () => {
      const id = singleRegionId();
      if (id) handlers.onRegionName(id, $('region-name').value);
    });
    const selRegionMat = $('sel-region-material');
    const regionInheritOpt = el('option');
    regionInheritOpt.value = '0';
    regionInheritOpt.textContent = '跟随全局（inherit）';
    selRegionMat.appendChild(regionInheritOpt);
    NS.materials.KEYS.forEach(k => {
      const o = el('option');
      o.value = String(NS.materials.SLOT_OF[k]);
      o.textContent = NS.materials.PRESETS[k].name;
      selRegionMat.appendChild(o);
    });
    selRegionMat.addEventListener('change', () => {
      const id = singleRegionId();
      if (id) handlers.onRegionMaterial(id, +selRegionMat.value);
    });
    regionHeightSlider = makeSlider($('region-height-slider'), { ...SLIDERS.region.height, value: 0 }, null, v => {
      const id = singleRegionId();
      if (id) handlers.onRegionHeight(id, v);
    });
    $('chk-region-visible').addEventListener('change', e => {
      const id = singleRegionId();
      if (id) handlers.onRegionVisible(id, e.target.checked);
    });
    $('chk-region-locked').addEventListener('change', e => {
      const id = singleRegionId();
      if (id) handlers.onRegionLocked(id, e.target.checked);
    });
    $('btn-region-reset').addEventListener('click', () => {
      const id = singleRegionId();
      if (!id) return;
      handlers.onRegionColor(id, null);
      handlers.onRegionMaterial(id, 0);
      handlers.onRegionHeight(id, 0);
      handlers.onRegionVisible(id, true);
      updateRegionInspector();
    });
    $('btn-region-undo').addEventListener('click', () => handlers.onRegionUndo());
    $('btn-region-redo').addEventListener('click', () => handlers.onRegionRedo());
    // 多选批量：颜色 + 材质
    regionBatchColorInput = $('region-batch-color');
    regionBatchColorHexInput = $('region-batch-color-val');
    regionBatchColorInput.addEventListener('input', () => {
      regionBatchColorHexInput.value = regionBatchColorInput.value.toUpperCase();
      for (const id of (activePattern() ? activePattern().selection.ids : new Set())) handlers.onRegionColor(id, regionBatchColorInput.value);
    });
    regionBatchColorHexInput.addEventListener('change', () => {
      let v = regionBatchColorHexInput.value.trim();
      if (!/^#?[0-9a-fA-F]{6}$/.test(v)) {
        regionBatchColorHexInput.value = regionBatchColorInput.value.toUpperCase();
        toast('请输入合法的 6 位十六进制色值', 'warn');
        return;
      }
      if (v[0] !== '#') v = '#' + v;
      v = v.toLowerCase();
      regionBatchColorInput.value = v;
      regionBatchColorHexInput.value = v.toUpperCase();
      for (const id of (activePattern() ? activePattern().selection.ids : new Set())) handlers.onRegionColor(id, v);
    });
    const selRegionBatchMat = $('sel-region-batch-material');
    const batchInheritOpt = el('option');
    batchInheritOpt.value = '0';
    batchInheritOpt.textContent = '跟随全局（inherit）';
    selRegionBatchMat.appendChild(batchInheritOpt);
    NS.materials.KEYS.forEach(k => {
      const o = el('option');
      o.value = String(NS.materials.SLOT_OF[k]);
      o.textContent = NS.materials.PRESETS[k].name;
      selRegionBatchMat.appendChild(o);
    });
    selRegionBatchMat.addEventListener('change', () => {
      const slot = +selRegionBatchMat.value;
      for (const id of (activePattern() ? activePattern().selection.ids : new Set())) handlers.onRegionMaterial(id, slot);
    });
    updateRegionInspector();

    // 上传
    const dz = $('dropzone');
    dz.addEventListener('click', () => $('file-input').click());
    $('file-input').addEventListener('change', e => {
      const f = e.target.files[0];
      if (f) readFile(f);
      e.target.value = '';
    });
    dz.addEventListener('dragover', e => { e.preventDefault(); dz.classList.add('over'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('over'));
    dz.addEventListener('drop', e => {
      e.preventDefault();
      dz.classList.remove('over');
      const f = e.dataTransfer.files[0];
      if (f) readFile(f);
    });

    // 整窗拖拽
    const overlay = $('drop-overlay');
    let dragCount = 0;
    window.addEventListener('dragenter', e => { e.preventDefault(); dragCount++; overlay.classList.add('show'); });
    window.addEventListener('dragover', e => e.preventDefault());
    window.addEventListener('dragleave', () => {
      dragCount = Math.max(0, dragCount - 1);
      if (!dragCount) overlay.classList.remove('show');
    });
    window.addEventListener('drop', e => {
      e.preventDefault();
      dragCount = 0;
      overlay.classList.remove('show');
      const f = e.dataTransfer.files[0];
      if (f) readFile(f);
    });

    // 头部 / 渲染区 / 视图 / 调试
    $('sel-preview-res').addEventListener('change', e => handlers.onPreviewRes(+e.target.value));
    $('chk-debug').addEventListener('change', e => handlers.onDebug(e.target.checked));
    $('sel-render-mode').addEventListener('change', e => handlers.onRenderMode(e.target.value));
    $('btn-reset').addEventListener('click', () => handlers.onReset());
    $('btn-zoom-in').addEventListener('click', () => handlers.onZoom.in());
    $('btn-zoom-out').addEventListener('click', () => handlers.onZoom.out());
    $('btn-fit').addEventListener('click', () => handlers.onZoom.fit());
    $('btn-fit-view').addEventListener('click', () => handlers.onZoom.fit());
    /* 「定位到文字」：文字被推出视口时出现，点击等同「适配」（取景已含文本包围盒） */
    const locateBtn = $('text-locate');
    if (locateBtn) locateBtn.addEventListener('click', () => {
      handlers.onZoom.fit();
      setTextLocateHint(false);
    });
    $('btn-reset-view').addEventListener('click', () => handlers.onZoom.fit());
    $('btn-run-selfcheck').addEventListener('click', () => handlers.onRunSelfCheck());
    $('btn-back').addEventListener('click', () => toast('砺安平台入口（独立子系统演示环境）', 'ok'));

    // 快照面板
    $('btn-save-snapshot').addEventListener('click', () => handlers.onSaveSnapshot());
    $('btn-import-snapshot').addEventListener('click', () => $('snap-import-input').click());
    $('btn-export-snapshots').addEventListener('click', () => handlers.onExportSnapshots());
    $('btn-clear-snapshots').addEventListener('click', () => handlers.onClearSnapshots());
    $('snap-import-input').addEventListener('change', e => {
      const f = e.target.files[0];
      if (f) handlers.onImportSnapshots(f);
      e.target.value = '';
    });
    $('snap-name-ok').addEventListener('click', () => {
      const name = $('snap-name-input').value.trim();
      if (!name) { toast('请输入快照名称', 'warn'); return; }
      const confirm = pendingSnapshotConfirm;
      closeSnapshotNameModal();
      if (confirm) confirm(name);
    });
    $('snap-name-cancel').addEventListener('click', closeSnapshotNameModal);
    $('snap-name-mask').addEventListener('click', e => { if (e.target === e.currentTarget) closeSnapshotNameModal(); });
  }

  /* 从 state 全量刷新所有控件（快照应用 / 重置后调用） */
  function resetAll() {
    updateMat();
    $('chk-mat-priority').checked = !!state.matPriority;
    for (const k of Object.keys(layerSliderEls)) setSlider(layerSliderEls[k], state.layers[k]);
    for (const k of Object.keys(lightSliderEls)) setSlider(lightSliderEls[k], state.light[k]);
    lightColorInput.value = rgbToHex(state.light.color);
    lightColorHexInput.value = rgbToHex(state.light.color).toUpperCase();
    updateTransforms();
    updateBase();
    $('chk-debug').checked = state.debug;
    $('sel-render-mode').value = state.renderMode;
    drawLightDisk();
    setLightReadout();
    updateTexVisibility();
    updateFill();
    updateLineArt();
    updateLayerBar();
    updateRegionInspector();
    updateTextPanel();
  }

  NS.ui = {
    init, setState, resetAll, toast, setStatus, setProgress, setExporting, setZoomLabel,
    confirm: confirmDialog,
    setFileInfo, setFileInfoCleared, setThumb, updateMat, updateTexVisibility,
    updateBase, updateBaseMat, updateBaseFill, updateFill, updateRegionInspector, updateLineArt,
    updateTransforms, updateLayerBar, updateLayerStack, updateTextPanel, setTextStatus, setSideTab,
    setTextLocateHint,
    updatePatternScopeBadges, updateAutoColor, applyPatternPanelTab, renderSchemeSwatches,
    showLayerParams, closeLayerParams, focusTextEditor,
    renderSnapshots, renderSnapshotDetail, openSnapshotNameModal, appendLog,
    buildSnapshotRows, initSnapshotFilter, initSnapshotTagFilter,
    /* P3：项目台账 / 离线角标 / 快照分组虚拟滚动 */
    renderProjectSelect, setConnState, setSnapshotsOffline, isSnapshotsOffline,
    groupSnapshots, snapVirtualWindow, refreshSnapshotTagOptions, closeSnapMenu,
  };
})();
