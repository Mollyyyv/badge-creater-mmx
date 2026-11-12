/*!
 * ui.js — 工作台界面交互
 * 面板控件：SVG 上传（拖拽）、材质/纹路选择、纹路参数、立体参数、
 *           光源方向拖拽圆盘与强度、预览分辨率、SDF 调试、导出、缩放
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  let state = null;
  let handlers = null;
  let diskCtx = null;
  let thumbUrl = null;
  let toastTimer = null;
  let texSliderEls = {};
  let layerSliderEls = {};
  let lightSliderEls = {};
  let lightColorInput = null;
  let lightColorVal = null;
  let shapeSliderEls = {};
  let baseSliderEls = {};
  let baseFillInput = null;
  let baseFillVal = null;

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
    /* 图案层独立位置 / 缩放（px@2048 基准，纯 UV 变换零 SDF 重算） */
    shape: {
      offsetX: { label: '图案位置 X', min: -400, max: 400, step: 1 },
      offsetY: { label: '图案位置 Y', min: -400, max: 400, step: 1 },
      scale: { label: '图案缩放', min: 0.5, max: 2, step: 0.05 },
    },
    /* 底座：大小倍率 / 边框宽度（触发底座重建）与独立位置（纯 uniform） */
    base: {
      radiusScale: { label: '底座大小', min: 0.6, max: 2, step: 0.02 },
      borderWidth: { label: '边框宽度', min: 0, max: 120, step: 1 },
      offsetX: { label: '底座位置 X', min: -400, max: 400, step: 1 },
      offsetY: { label: '底座位置 Y', min: -400, max: 400, step: 1 },
    },
  };

  const TEX_KEYMAP = { density: 'texDensity', depth: 'texDepth', blur: 'texBlur', angle: 'texAngle', falloff: 'texFalloff' };
  const LIGHT_KEYMAP = { intensity: 'lightIntensity', ambient: 'ambientLight', fill: 'fillIntensity' };
  const SHAPE_KEYMAP = { offsetX: 'shapeOffsetX', offsetY: 'shapeOffsetY', scale: 'shapeScale' };
  const BASE_KEYMAP = { radiusScale: 'baseRadiusScale', borderWidth: 'baseBorderWidth', offsetX: 'baseOffsetX', offsetY: 'baseOffsetY' };

  /* 底座底色快捷取色（预设常用徽章底色） */
  const FILL_SWATCH_COLORS = ['#8060D6', '#5B3FA8', '#1F6FB2', '#B23B3B', '#2E8B57', '#C9872E', '#E8E2D0', '#22262E'];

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
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255];
  }

  /* ---------- 滑块 ---------- */

  function makeSlider(parent, cfg, paramKey) {
    const row = el('label', 'row');
    const lbl = el('span', 'lbl');
    lbl.textContent = cfg.label;
    const input = el('input');
    input.type = 'range';
    input.min = cfg.min; input.max = cfg.max; input.step = cfg.step;
    input.value = cfg.value;
    const val = el('span', 'val');
    val.textContent = fmtVal(cfg.value, cfg.step);
    input.addEventListener('input', () => {
      val.textContent = fmtVal(+input.value, cfg.step);
      handlers.onParam(paramKey, +input.value);
    });
    row.append(lbl, input, val);
    parent.appendChild(row);
    return { row, input, val, cfg };
  }

  function setSlider(sl, v) {
    sl.input.value = v;
    sl.val.textContent = fmtVal(v, sl.cfg.step);
  }

  /* ---------- 材质 / 纹路 ---------- */

  function updateMat() {
    const m = state.mat;
    const dot = $('mat-dot');
    dot.style.background = m.hologram
      ? 'conic-gradient(#f55, #fa5, #ff5, #5f5, #5ff, #55f, #f5f, #f55)'
      : `rgb(${m.baseColor.join(',')})`;
    $('mat-name').textContent = m.name;
    $('mat-desc').textContent = m.hologram
      ? `全息 · 色散 ${m.hologramStrength} · 滚动 ${m.hueShiftSpeed}`
      : `高光 ${m.specular} · 金属 ${m.metallic} · 粗糙 ${m.roughness} · 光泽 ${m.shininess}`;
  }

  function updateTexVisibility() {
    const t = state.tex.type;
    for (const k of Object.keys(texSliderEls)) {
      texSliderEls[k].row.style.display = SLIDERS.tex[k].show.includes(t) ? '' : 'none';
    }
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
    if (!baseFillInput) return;
    baseFillInput.value = rgbToHex(state.base.fillColor);
    baseFillVal.textContent = rgbToHex(state.base.fillColor).toUpperCase();
  }

  function updateBase() {
    if (!baseSliderEls.radiusScale) return; // 尚未初始化
    $('chk-base').checked = state.base.enabled;
    $('sel-base-shape').value = state.base.shape;
    $('sel-base-material').value = state.base.borderMaterial;
    $('sel-base-debug').value = String(state.baseDebug || 0);
    setSlider(baseSliderEls.borderWidth, state.base.borderWidth);
    setSlider(baseSliderEls.offsetX, state.base.offset[0]);
    setSlider(baseSliderEls.offsetY, state.base.offset[1]);
    updateBaseMat();
    updateBaseFill();
  }

  /* ---------- 光源圆盘 ---------- */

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
    g.addColorStop(0, '#2a3040');
    g.addColorStop(1, '#161a23');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(R, R, R - 1, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#3a4152'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(R, R, R - 1, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,0.07)';
    ctx.beginPath(); ctx.moveTo(R, 3); ctx.lineTo(R, cv.width - 3); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(3, R); ctx.lineTo(cv.width - 3, R); ctx.stroke();
    ctx.beginPath(); ctx.arc(R, R, (R - 2) / 2, 0, Math.PI * 2); ctx.stroke();
    // 指针
    const px = state.light.px * (R - 10), py = state.light.py * (R - 10);
    ctx.strokeStyle = 'rgba(230,180,85,0.5)';
    ctx.beginPath(); ctx.moveTo(R, R); ctx.lineTo(R + px, R + py); ctx.stroke();
    const dg = ctx.createRadialGradient(R + px, R + py, 0, R + px, R + py, 12);
    dg.addColorStop(0, '#ffe9bd');
    dg.addColorStop(1, '#e6b455');
    ctx.fillStyle = dg;
    ctx.beginPath(); ctx.arc(R + px, R + py, 6, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#8a6a2a';
    ctx.beginPath(); ctx.arc(R + px, R + py, 6, 0, Math.PI * 2); ctx.stroke();
  }

  function setLightReadout() {
    const r = Math.min(1, Math.hypot(state.light.px, state.light.py));
    let az = Math.atan2(state.light.py, state.light.px) * 180 / Math.PI;
    if (az < 0) az += 360;
    $('light-readout').textContent = `方位 ${Math.round(az)}° · 仰角 ${Math.round((1 - r) * 90)}°`;
  }

  /* ---------- 文件 ---------- */

  function readFile(f) {
    const reader = new FileReader();
    reader.onload = () => handlers.onFile(String(reader.result), f.name);
    reader.onerror = () => toast('读取文件失败', true);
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

  /* ---------- 状态显示 ---------- */

  function toast(msg, isError) {
    const t = $('toast');
    t.textContent = msg;
    t.style.borderColor = isError ? '#c05656' : '';
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), isError ? 10000 : 3400);
  }

  function setStatus(txt) { $('status-line').textContent = txt; }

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
    $('btn-export').disabled = on;
    $('btn-export').textContent = on ? '导出中…' : '导出透明 PNG';
  }

  function setZoomLabel(z) {
    $('zoom-label').textContent = Math.round(z * 100) + '%';
  }

  /* ---------- 初始化 / 重置 ---------- */

  function init(st, h) {
    state = st;
    handlers = h;

    // 材质
    const selMat = $('sel-mat');
    for (const k of NS.materials.KEYS) {
      const o = el('option');
      o.value = k;
      o.textContent = NS.materials.PRESETS[k].name;
      selMat.appendChild(o);
    }
    selMat.addEventListener('change', () => handlers.onParam('mat', selMat.value));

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
    const colorRow = el('label', 'row');
    const colorLbl = el('span', 'lbl');
    colorLbl.textContent = '主光颜色';
    lightColorInput = el('input');
    lightColorInput.type = 'color';
    lightColorInput.value = rgbToHex(state.light.color);
    lightColorVal = el('span', 'val');
    lightColorVal.style.cssText = 'width:74px;border:none;background:none;color:var(--muted)';
    lightColorVal.textContent = rgbToHex(state.light.color).toUpperCase();
    lightColorInput.addEventListener('input', () => {
      handlers.onParam('lightColor', hexToRgb01(lightColorInput.value));
      lightColorVal.textContent = lightColorInput.value.toUpperCase();
    });
    colorRow.append(colorLbl, lightColorInput, lightColorVal);
    lightWrap.appendChild(colorRow);
    initLightDisk();

    // 图案层独立位置 / 缩放（左侧面板）
    const shapeWrap = $('shape-layer-sliders');
    for (const k of Object.keys(SLIDERS.shape)) {
      const v = k === 'offsetX' ? state.shapeOffset[0]
        : k === 'offsetY' ? state.shapeOffset[1] : state.shapeScale;
      shapeSliderEls[k] = makeSlider(shapeWrap, { ...SLIDERS.shape[k], value: v }, SHAPE_KEYMAP[k]);
    }
    $('btn-reset-shape-layer').addEventListener('click', () => {
      handlers.onParam('shapeOffsetX', 0);
      handlers.onParam('shapeOffsetY', 0);
      handlers.onParam('shapeScale', 1);
      setSlider(shapeSliderEls.offsetX, 0);
      setSlider(shapeSliderEls.offsetY, 0);
      setSlider(shapeSliderEls.scale, 1);
    });
    $('btn-clear-svg').addEventListener('click', () => handlers.onClearSvg());

    // 底座面板（右侧）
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

    /* 图层调试视图（只底色 / 只底座边框 / 只图案）：纯 uniform，即时切换 */
    const selBaseDebug = $('sel-base-debug');
    selBaseDebug.addEventListener('change', () => handlers.onParam('baseDebug', Number(selBaseDebug.value)));

    const baseWrap = $('base-sliders');
    for (const k of Object.keys(SLIDERS.base)) {
      const v = k === 'radiusScale' ? state.base.radiusScale
        : k === 'borderWidth' ? state.base.borderWidth
        : k === 'offsetX' ? state.base.offset[0] : state.base.offset[1];
      baseSliderEls[k] = makeSlider(baseWrap, { ...SLIDERS.base[k], value: v }, BASE_KEYMAP[k]);
    }

    baseFillInput = $('base-fill-color');
    baseFillVal = $('base-fill-val');
    baseFillInput.addEventListener('input', () => {
      handlers.onParam('baseFillColor', hexToRgb01(baseFillInput.value));
      baseFillVal.textContent = baseFillInput.value.toUpperCase();
    });
    const swatchWrap = $('base-fill-swatches');
    for (const c of FILL_SWATCH_COLORS) {
      const b = el('button', 'swatch');
      b.style.background = c;
      b.title = c.toUpperCase();
      b.addEventListener('click', () => {
        baseFillInput.value = c;
        handlers.onParam('baseFillColor', hexToRgb01(c));
        baseFillVal.textContent = c.toUpperCase();
      });
      swatchWrap.appendChild(b);
    }
    $('btn-reset-base-layer').addEventListener('click', () => {
      handlers.onParam('baseOffsetX', 0);
      handlers.onParam('baseOffsetY', 0);
      setSlider(baseSliderEls.offsetX, 0);
      setSlider(baseSliderEls.offsetY, 0);
    });
    updateBase();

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

    // 头部 / 渲染区
    $('sel-export-res').addEventListener('change', e => handlers.onExportRes(+e.target.value));
    $('btn-export').addEventListener('click', () => handlers.onExport());
    $('sel-preview-res').addEventListener('change', e => handlers.onPreviewRes(+e.target.value));
    $('chk-debug').addEventListener('change', e => handlers.onDebug(e.target.checked));
    $('sel-render-mode').addEventListener('change', e => handlers.onRenderMode(e.target.value));
    $('btn-reset').addEventListener('click', () => handlers.onReset());
    $('btn-zoom-in').addEventListener('click', () => handlers.onZoom.in());
    $('btn-zoom-out').addEventListener('click', () => handlers.onZoom.out());
    $('btn-fit').addEventListener('click', () => handlers.onZoom.fit());
  }

  function resetAll() {
    $('sel-mat').value = state.mat.key;
    updateMat();
    $('sel-tex').value = state.tex.type;
    $('sel-tex-scope').value = state.tex.scope;
    for (const k of Object.keys(texSliderEls)) setSlider(texSliderEls[k], state.tex[k]);
    for (const k of Object.keys(layerSliderEls)) setSlider(layerSliderEls[k], state.layers[k]);
    for (const k of Object.keys(lightSliderEls)) setSlider(lightSliderEls[k], state.light[k]);
    lightColorInput.value = rgbToHex(state.light.color);
    lightColorVal.textContent = rgbToHex(state.light.color).toUpperCase();
    for (const k of Object.keys(shapeSliderEls)) {
      const v = k === 'offsetX' ? state.shapeOffset[0]
        : k === 'offsetY' ? state.shapeOffset[1] : state.shapeScale;
      setSlider(shapeSliderEls[k], v);
    }
    updateBase();
    $('chk-debug').checked = state.debug;
    $('sel-render-mode').value = state.renderMode;
    drawLightDisk();
    setLightReadout();
    updateTexVisibility();
  }

  NS.ui = {
    init, resetAll, toast, setStatus, setProgress, setExporting, setZoomLabel,
    setFileInfo, setFileInfoCleared, setThumb, updateMat, updateTexVisibility,
    updateBase, updateBaseMat, updateBaseFill,
  };
})();
