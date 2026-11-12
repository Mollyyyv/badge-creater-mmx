/*!
 * main.js — 应用主控
 * 职责：全局状态、控件事件路由（applyParam）、SVG 装载（parse + contours）、
 *       SDF 重建（带竞态令牌的异步任务）、uniform 同步、导出调度、启动引导
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  /* ================= 默认状态 ================= */

  function defaultState() {
    return {
      mat: { ...NS.materials.PRESETS.gold, key: 'gold' },
      tex: { type: 1, scope: 0, density: 10, depth: 2.2, blur: 0.35, angle: 30, falloff: 0.7 },
      layers: {
        chamferWidth: 24, chamferHeight: 22, chamferFalloff: 0.35,
        reliefHeight: 14, reliefSoft: 55, baseHeight: 8, depthScale: 1.2,
      },
      light: { px: -0.35, py: -0.35, intensity: 1.4, color: [1, 1, 1], ambient: 0.4, fill: 0.5 },
      previewRes: 1024,
      exportRes: 2048,
      debug: false,
      /* 渲染模式：auto 按内容检测（含填充→solid，纯描边→stroke），
       * 切换触发几何重建 + 防抖全量重算（文档 3.2.2 / 3.3.3） */
      renderMode: 'auto',
      effectiveMode: null,
      parsed: null,
      geom: null,
      sdf: null,
      svgName: '',
      svgText: '',
      exporting: false,
      /* 底座图层（默认关闭，右侧面板操作）：形状/尺寸/边框材质/底色/独立位置；
       * fillColor 为 0..1（与 light.color 同约定，ui 的 rgbToHex/hexToRgb01 直接复用） */
      base: {
        enabled: false,
        shape: 'circle',
        radiusScale: 1.2,
        borderWidth: 28,
        borderMaterial: 'gold',
        fillColor: [0.5, 0.38, 0.84],
        offset: [0, 0],
      },
      baseSdf: null,
      /* 图案层独立位置 / 缩放（左侧面板操作，px@2048 基准） */
      shapeOffset: [0, 0],
      shapeScale: 1,
      /* 图层调试视图（底座面板）：0 = 正常合成，1 = 只底色，2 = 只底座边框，3 = 只图案 */
      baseDebug: 0,
    };
  }

  let state = defaultState();

  /* ================= uniform 同步 ================= */

  function sync() {
    NS.shader.syncUniforms(NS.renderer.uniforms, state, state.sdf, { base: state.baseSdf });
  }

  /* ================= 参数路由 ================= */

  const TEX_KEYMAP = { texDensity: 'density', texDepth: 'depth', texBlur: 'blur', texAngle: 'angle', texFalloff: 'falloff' };
  const LIGHT_KEYMAP = { lightIntensity: 'intensity', ambientLight: 'ambient', fillIntensity: 'fill' };
  /* 底座几何参数：变更需重算底座 SDF。形状 / 边框宽度不改变取景盒
   * （底座足迹 = 半径 R 的圆盘，形状无关；边框环完全在 R 内）→ 图案 SDF 复用
   * （skipShape 快路径）。半径倍率改变取景盒（底座并入取景），单独全量重建。 */
  const BASE_GEOM_KEYMAP = { baseShape: 'shape', baseBorderWidth: 'borderWidth' };

  function applyParam(key, value) {
    switch (key) {
      case 'mat':
        state.mat = { ...NS.materials.PRESETS[value], key: value };
        NS.ui.updateMat();
        break;
      case 'texType':
        state.tex.type = value;
        NS.ui.updateTexVisibility();
        break;
      case 'texScope':
        state.tex.scope = value;
        break;
      case 'lightPointer':
        break; // 圆盘已写入 state.light.px/py，仅需重同步 uniform
      case 'lightColor':
        state.light.color = value;
        break;
      /* ---- 底座图层 ---- */
      case 'baseEnabled':
        state.base.enabled = !!value;
        NS.ui.updateBase();
        /* 取景随开关变化（开 = 并入底座圆盘扩框；关 = 恢复内容取景）→ 全量重建 */
        scheduleRebuild();
        break;
      case 'baseShape':
        state.base.shape = value;
        /* 形状切换走底座几何生成分支（文档步骤 1.1：打印分支信息便于定位） */
        console.info(`[底座] 形状切换 → ${NS.baseSdf.SHAPES[value] ? NS.baseSdf.SHAPES[value].label : value}` +
          `（n=${NS.baseSdf.SHAPES[value] ? NS.baseSdf.SHAPES[value].n : '?'}，` +
          `badgeRadiusPx=${state.baseSdf ? state.baseSdf.badgeRadiusPx : '未生成'}，` +
          `radiusScale=${state.base.radiusScale}，borderWidth=${state.base.borderWidth}px@2048）`);
        NS.ui.updateBase();
        if (state.base.enabled) scheduleRebuild({ skipShape: true });
        break;
      case 'baseRadiusScale':
        state.base.radiusScale = value;
        NS.ui.updateBase();
        /* 取景盒随倍率变化 → 图案 SDF 必须全量重建（skipShape 快路径失效） */
        if (state.base.enabled) scheduleRebuild();
        break;
      case 'baseBorderWidth':
        state.base[BASE_GEOM_KEYMAP[key]] = value;
        NS.ui.updateBase();
        if (state.base.enabled) scheduleRebuild({ skipShape: true });
        break;
      case 'baseBorderMaterial':
        state.base.borderMaterial = value;
        NS.ui.updateBase();
        break;
      case 'baseFillColor':
        state.base.fillColor = value;
        NS.ui.updateBaseFill();
        break;
      case 'baseOffsetX':
        state.base.offset[0] = value;
        break;
      case 'baseOffsetY':
        state.base.offset[1] = value;
        break;
      /* ---- 图案层独立位置 / 缩放（纯 uniform，零 SDF 重算） ---- */
      case 'shapeOffsetX':
        state.shapeOffset[0] = value;
        break;
      case 'shapeOffsetY':
        state.shapeOffset[1] = value;
        break;
      case 'shapeScale':
        state.shapeScale = value;
        break;
      case 'baseDebug':
        state.baseDebug = value; /* 纯 uniform：图层调试视图即时切换 */
        break;
      default:
        if (key in TEX_KEYMAP) state.tex[TEX_KEYMAP[key]] = value;
        else if (key in LIGHT_KEYMAP) state.light[LIGHT_KEYMAP[key]] = value;
        else if (key in state.layers) state.layers[key] = value;
        else return;
    }
    sync();
  }

  /* ================= SVG 装载与 SDF ================= */

  function svgDim(parsed) {
    const vb = parsed.viewBox;
    return vb
      ? Math.max(vb.w, vb.h)
      : Math.max(parsed.width || 0, parsed.height || 0) || 240;
  }

  /* 渲染模式判定：手动 solid/stroke 优先；auto 按内容路由（文档 3.3.3：
   * 含填充 → 实心 SDF，纯描边 → 描边 SDF） */
  function detectMode(parsed, renderMode) {
    if (renderMode === 'solid' || renderMode === 'stroke') return renderMode;
    return parsed.entries.some(e => e.fill) ? 'solid' : 'stroke';
  }

  /* 按模式提取几何并写入 state.effectiveMode，失败返回 null（已弹错）。
   * stroke 分支跳过闭合轮廓提取，用中心线几何合成 geom（outers/holes 空数组，
   * allBBox/center/radius 由描边基元包围盒给出，供取景与 UI 复用） */
  function buildGeom(parsed, dim) {
    if (detectMode(parsed, state.renderMode) === 'stroke') {
      let geo;
      try {
        geo = NS.strokeSdf.extractGeometry(parsed.entries);
      } catch (err) {
        NS.ui.toast('描边路径提取失败：' + err.message, true);
        return null;
      }
      if (!geo.bbox) {
        NS.ui.toast('未找到可渲染的描边路径（描边模式需要 fill="none" 的描边图形）', true);
        NS.ui.setStatus('导入失败：无描边路径');
        return null;
      }
      const bb = geo.bbox;
      state.effectiveMode = 'stroke';
      return {
        outers: [], holes: [], hasOuter: true,
        allBBox: bb,
        outerBBox: bb,
        center: [(bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2],
        radius: Math.hypot(bb[2] - bb[0], bb[3] - bb[1]) / 2,
        strokeInfo: { segCount: geo.segCount, maxHw: geo.maxHw },
      };
    }
    let geom;
    try {
      geom = NS.contours.extract(parsed.entries, dim / 2048 * 0.4);
    } catch (err) {
      NS.ui.toast('轮廓提取失败：' + err.message, true);
      return null;
    }
    if (!geom.hasOuter) {
      NS.ui.toast('未找到可渲染的填充图形（徽章需要至少一个闭合填充轮廓）', true);
      NS.ui.setStatus('导入失败：无填充轮廓');
      return null;
    }
    state.effectiveMode = 'solid';
    return geom;
  }

  async function loadSvg(text, name) {
    if (!rendererReady) {
      NS.ui.toast('渲染引擎未就绪，无法预览（请先解决渲染引擎加载问题）', true);
      return;
    }
    let parsed;
    try {
      parsed = NS.svgParser.parse(text);
    } catch (err) {
      NS.ui.toast('SVG 解析失败：' + err.message, true);
      return;
    }

    /* 蒙版只取深色填充/描边路径（排除白底、纸色等浅色填充），
     * 使线稿类 SVG 渲染为「黑色线条被材质填充」而不是整块实心方块 */
    parsed.entries = parsed.entries.filter(NS.svgParser.isMaskEntry);
    if (!parsed.entries.length) {
      NS.ui.toast('未找到深色填充路径（当前画稿可能只有浅色填充）', true);
      NS.ui.setStatus('导入失败：无深色填充路径');
      return;
    }

    const geom = buildGeom(parsed, svgDim(parsed));
    if (!geom) return;

    state.parsed = parsed;
    state.geom = geom;
    state.svgName = name;
    state.svgText = text;
    NS.ui.setFileInfo(name, parsed, geom);
    NS.ui.setThumb(text);
    await rebuildSdf();
  }

  let sdfJob = 0; // 竞态令牌：仅最后一次构建生效

  let rebuildTimer = 0;
  /* 防抖重建（300ms，文档 3.2.2 / 4.5.3）：skipShape 请求只重算底座 SDF（图案复用）。
   * 挂起合并策略：任何全量请求把待执行请求升级为全量（高频拖底座滑块时图案零重算） */
  let pendingRebuild = { skipShape: false };
  function scheduleRebuild(opts = {}) {
    if (!opts.skipShape) pendingRebuild.skipShape = false;
    clearTimeout(rebuildTimer);
    rebuildTimer = setTimeout(() => {
      const o = pendingRebuild;
      pendingRebuild = { skipShape: false };
      rebuildSdf(o);
    }, 300);
  }

  // 渲染输出自检：渲染一帧后读回画布像素，若无可见图元则明确报告（防静默失败）
  async function verifyRenderOutput(token) {
    await new Promise(r => setTimeout(r, 150)); // 等 1-2 帧渲染
    if (token !== sdfJob) return;
    try {
      const stats = NS.renderer.readStats();
      if (!stats || stats.visible === 0) {
        const glErr = NS.shader.selfCheck();
        NS.ui.toast('渲染自检失败：画布无可见图元。' + (glErr || '着色器编译/链接正常'), true);
        NS.ui.setStatus('渲染自检失败：' + (glErr || '画布无可见图元'));
      } else {
        NS.ui.setStatus(`渲染自检通过：可见像素 ${stats.visible} · ${state.svgName || '仅底座'} · ${geomDesc()}${baseDesc()}`);
      }
    } catch (err) {
      NS.ui.toast('渲染自检出错：' + err.message, true);
    }
  }

  /* 几何概要（模式相关：solid 报外轮廓/镂空数，stroke 报描边曲线段数；无图案返回占位） */
  function geomDesc() {
    if (!state.geom) return '无图案';
    return state.effectiveMode === 'stroke'
      ? `描边曲线 ${state.geom.strokeInfo.segCount} 段`
      : `外轮廓 ${state.geom.outers.length} · 镂空 ${state.geom.holes.length}`;
  }

  /* 底座概要（仅底座就绪时附加到状态栏） */
  function baseDesc() {
    if (!state.baseSdf) return '';
    const label = NS.baseSdf.SHAPES[state.base.shape].label;
    return ` · 底座${label} ${state.base.radiusScale}× 边框${state.base.borderWidth}px`;
  }

  async function rebuildSdf(opts = {}) {
    const res = state.previewRes;
    const token = ++sdfJob;
    const baseOn = state.base.enabled;
    const hasPattern = !!state.parsed;

    /* 无图案且底座关闭：空画布（隐藏旧纹理残留） */
    if (!hasPattern && !baseOn) {
      state.sdf = null;
      state.baseSdf = null;
      NS.renderer.clearSdf();
      NS.ui.toast('画布为空：请上传图案或启用底座');
      NS.ui.setStatus('画布为空：请上传图案或启用底座');
      return;
    }

    const strokeMode = state.effectiveMode === 'stroke';
    /* 底座开启：图案取景并入底座圆盘（预览重建 / 导出两处必须同一 opts，外观一致） */
    const fitOpts = baseOn ? { baseRadiusScale: state.base.radiusScale } : null;
    try {
      /* 图案 SDF：skipShape 快路径直接复用现有输出（底座形状/边框宽度调整时图案零重算） */
      let out = opts.skipShape ? state.sdf : null;
      if (!out && hasPattern) {
        NS.ui.setStatus(`生成 ${res}² ${strokeMode ? '描边' : ''}距离场…`);
        out = strokeMode
          ? await NS.strokeSdf.generate(state.parsed, res,
            p => { if (token === sdfJob && (p * 10 | 0) % 3 === 0) NS.ui.setStatus(`生成 ${res}² 描边距离场… ${Math.round(p * 100)}%`); }, fitOpts)
          : await NS.sdf.generate(state.parsed, state.geom, res,
            p => { if (token === sdfJob && (p * 10 | 0) % 3 === 0) NS.ui.setStatus(`生成 ${res}² 距离场… ${Math.round(p * 100)}%`); }, fitOpts);
        if (token !== sdfJob) return; // 已被更新的构建取代（像素数组随 GC 释放）
      }
      if (!out) out = NS.baseSdf.blankShape(res); // 无图案 → 空白图案场（图案层不出现，底座独立渲染）
      state.sdf = out;

      /* 底座 SDF：闭式生成（与图案同坐标空间，圆/正多边形 + 边框环打包双通道） */
      let baseOut = null;
      if (baseOn) {
        NS.ui.setStatus(`生成底座${NS.baseSdf.SHAPES[state.base.shape].label}距离场…`);
        baseOut = await NS.baseSdf.generate(out, res, state.base,
          p => { if (token === sdfJob && (p * 10 | 0) % 3 === 0) NS.ui.setStatus(`生成底座距离场… ${Math.round(p * 100)}%`); });
        if (token !== sdfJob) return;
      }
      state.baseSdf = baseOut;

      /* 仅底座重建：不重置缩放与取景；但首帧（如首次装载失败后直接启用底座）仍需完整 setSdf 显示画布 */
      if (opts.skipShape && NS.renderer.sdfVisible) NS.renderer.setBaseSdf(baseOut);
      else NS.renderer.setSdf(out, baseOut);
      sync();
      NS.ui.setStatus(`距离场 ${res}² · ${geomDesc()}${baseDesc()}`);
      verifyRenderOutput(token);
    } catch (err) {
      if (token !== sdfJob) return;
      NS.ui.toast('距离场生成失败：' + err.message, true);
      NS.ui.setStatus('距离场生成失败');
    }
  }

  /* ================= 事件处理器 ================= */

  const handlers = {
    onParam: applyParam,

    onFile(text, name) {
      loadSvg(text, name);
    },

    onExportRes(v) { state.exportRes = v; },
    onPreviewRes(v) {
      if (state.previewRes === v) return;
      state.previewRes = v;
      rebuildSdf();
    },
    onDebug(v) {
      state.debug = v;
      // 调试视图现在在着色器内部实现（红=内部距离+，蓝=外部距离−），
      // 不再切换 sprite.filters，避免绕过自定义着色器
      sync();
    },
    onExport() { NS.exporter.exportPng(state); },

    /* 模式切换：重建几何 + 300ms 防抖全量重算（文档 3.2.2）。
     * 目标模式与当前有效模式一致时仅记录选择、不重算；
     * 几何重建失败（如对实心 SVG 强选描边）回滚选择并提示 */
    onRenderMode(v) {
      if (state.renderMode === v) return;
      const prev = state.renderMode;
      state.renderMode = v;
      if (!state.parsed) return;
      if (detectMode(state.parsed, v) === state.effectiveMode) return;
      const geom = buildGeom(state.parsed, svgDim(state.parsed));
      if (!geom) {
        state.renderMode = prev;
        NS.ui.resetAll();
        return;
      }
      state.geom = geom;
      NS.ui.setFileInfo(state.svgName, state.parsed, geom);
      scheduleRebuild();
    },

    onReset() {
      const prevRes = state.previewRes;
      const parsed = state.parsed, geom = state.geom, svgName = state.svgName, svgText = state.svgText;
      /* 渲染模式是用户选择而非材质参数，重置时保留（文档 D5） */
      const renderMode = state.renderMode, effectiveMode = state.effectiveMode;
      /* 底座与图案层位置是用户设计选择（非材质参数），重置时保留（计划 D8） */
      const base = state.base, baseSdf = state.baseSdf;
      const shapeOffset = state.shapeOffset, shapeScale = state.shapeScale;
      state = defaultState();
      state.parsed = parsed;
      state.geom = geom;
      state.svgName = svgName;
      state.svgText = svgText;
      state.renderMode = renderMode;
      state.effectiveMode = effectiveMode;
      state.base = base;
      state.baseSdf = baseSdf;
      state.shapeOffset = shapeOffset;
      state.shapeScale = shapeScale;
      NS.ui.resetAll();
      if (state.previewRes !== prevRes || !state.sdf) rebuildSdf();
      else if (state.base.enabled && !state.baseSdf) scheduleRebuild();
      else sync();
      NS.ui.toast('参数已重置为默认值');
    },

    /* 移除图案：底座（若开启）独立渲染；无图案且底座关闭 → 空画布 */
    onClearSvg() {
      state.parsed = null;
      state.geom = null;
      state.effectiveMode = null;
      state.svgName = '';
      state.svgText = '';
      NS.ui.setFileInfoCleared();
      NS.ui.setThumb(null);
      rebuildSdf();
    },

    onZoom: {
      in() { NS.renderer.zoomBy(1.25); },
      out() { NS.renderer.zoomBy(1 / 1.25); },
      fit() { NS.renderer.fit(); },
    },
  };

  /* ================= 启动 ================= */

  let rendererReady = false;

  function boot() {
    NS.ui.init(state, handlers);
    NS.ui.setStatus('正在初始化 PixiJS 渲染器…');
    try {
      NS.renderer.init(document.getElementById('canvas-wrap'));
    } catch (err) {
      NS.ui.toast('PixiJS 初始化失败：' + err.message + '（请检查浏览器 WebGL 支持）', true);
      NS.ui.setStatus('渲染器不可用：' + err.message);
      return;
    }
    rendererReady = true;
    // 视图缩放变化时重算边缘抗锯齿宽度（sync 含底座 uniform）
    NS.renderer.onViewChange = () => {
      sync();
    };
    NS.ui.resetAll();
    loadSvg(NS.sampleSvg, '内置示例.svg');
  }

  // 全局脚本错误报告（帮助诊断，避免静默失败）
  let errorReported = false;
  window.addEventListener('error', e => {
    if (!e.message || e.target !== window) return; // 过滤资源加载事件
    if (errorReported) return;
    errorReported = true;
    setTimeout(() => {
      NS.ui.toast('脚本错误：' + e.message + '（请按 F12 查看控制台详情）', true);
      NS.ui.setStatus('脚本错误：' + e.message);
    }, 120);
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
