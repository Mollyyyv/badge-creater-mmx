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
    };
  }

  let state = defaultState();

  /* ================= uniform 同步 ================= */

  function sync() {
    NS.shader.syncUniforms(NS.renderer.uniforms, state, state.sdf);
  }

  /* ================= 参数路由 ================= */

  const TEX_KEYMAP = { texDensity: 'density', texDepth: 'depth', texBlur: 'blur', texAngle: 'angle', texFalloff: 'falloff' };
  const LIGHT_KEYMAP = { lightIntensity: 'intensity', ambientLight: 'ambient', fillIntensity: 'fill' };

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
  // 防抖重建（300ms，文档 3.2.2）：模式切换等高频触发路径复用
  function scheduleRebuild() {
    clearTimeout(rebuildTimer);
    rebuildTimer = setTimeout(() => rebuildSdf(), 300);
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
        NS.ui.setStatus(`渲染自检通过：可见像素 ${stats.visible} · ${state.svgName} · ${geomDesc()}`);
      }
    } catch (err) {
      NS.ui.toast('渲染自检出错：' + err.message, true);
    }
  }

  /* 几何概要（模式相关：solid 报外轮廓/镂空数，stroke 报描边曲线段数） */
  function geomDesc() {
    return state.effectiveMode === 'stroke'
      ? `描边曲线 ${state.geom.strokeInfo.segCount} 段`
      : `外轮廓 ${state.geom.outers.length} · 镂空 ${state.geom.holes.length}`;
  }

  async function rebuildSdf() {
    if (!state.parsed || !state.geom) return;
    const res = state.previewRes;
    const token = ++sdfJob;
    const strokeMode = state.effectiveMode === 'stroke';
    try {
      NS.ui.setStatus(`生成 ${res}² ${strokeMode ? '描边' : ''}距离场…`);
      const out = strokeMode
        ? await NS.strokeSdf.generate(state.parsed, res,
          p => { if (token === sdfJob && (p * 10 | 0) % 3 === 0) NS.ui.setStatus(`生成 ${res}² 描边距离场… ${Math.round(p * 100)}%`); })
        : await NS.sdf.generate(state.parsed, state.geom, res,
          p => { if (token === sdfJob && (p * 10 | 0) % 3 === 0) NS.ui.setStatus(`生成 ${res}² 距离场… ${Math.round(p * 100)}%`); });
      if (token !== sdfJob) { // 已被更新的构建取代（像素数组随 GC 释放）
        return;
      }
      state.sdf = out;
      NS.renderer.setSdf(out);
      sync();
      NS.ui.setStatus(`距离场 ${res}² · 徽章就绪 · ${geomDesc()}`);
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
      state = defaultState();
      state.parsed = parsed;
      state.geom = geom;
      state.svgName = svgName;
      state.svgText = svgText;
      state.renderMode = renderMode;
      state.effectiveMode = effectiveMode;
      NS.ui.resetAll();
      if (state.previewRes !== prevRes || !state.sdf) rebuildSdf();
      else sync();
      NS.ui.toast('参数已重置为默认值');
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
    // 视图缩放变化时重算边缘抗锯齿宽度
    NS.renderer.onViewChange = () => {
      NS.shader.syncUniforms(NS.renderer.uniforms, state, state.sdf);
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
