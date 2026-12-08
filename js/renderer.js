/*!
 * renderer.js — 实时预览画布（PixiJS v7 + Pixi Filter · 双图层 Pass）
 * - 底板层 / 图案层各自一张 sprite + filter，共用同一份片元着色器（uPass 分流）
 * - 图层独立位移/缩放/旋转：全部经 UV 变换，零 SDF 重算
 * - 相机（画布视图）缩放/平移：Space+拖拽、中键拖拽；Ctrl+滚轮缩放相机
 * - 左键拖拽移动当前图层；填色模式下点击取点
 * - 透明背景 + CSS 棋盘格观察透明区域；uTime 驱动全息色相滚动
 * - 仅正视图：不做侧向几何、不做 3D 旋转预览
 * 约束：Filter 只初始化一次，所有参数通过 uniform 动态更新
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  let wrapEl = null;
  let app = null;
  let layerRoot = null;
  let patternSlots = [];  // 图案层 sprite 池：每项 { sprite, filter, uniforms, sdfTexture, albedoTexture, paintTexture, idTexture, colorTexture, lutTexture }
  let baseSprite = null;
  let baseFilter = null;   // 底板层
  let textSprite = null;   // 文本层（uPass = 2）
  let textFilter = null;   // 文本层 Pass
  let previewSprite = null; // 单框拖拽预览（uPass = 3）
  let previewFilter = null;
  let previewTexture = null;
  let previewColorTexture = null;
  let textPassError = null; // 文本 Pass 初始化失败原因（null = 正常）
  let contextLost = false;  // WebGL 上下文是否已丢失（丢失时编译日志为空、画布无图元）
  let textTexture = null;  // 文本层合成图（单张 RGBA，uTextTex）
  let textColorTexture = null; // 文本层颜色图（uTextColorTex）
  let sdfInfo = null;
  let baseSdfInfo = null;
  let sdfTexture = null;
  let baseTexture = null;
  /* 底座内接形场纹理（「按边框里侧裁切」基准，R+G 16bit；无 inner 时为占位白纹理） */
  let baseInnerTexture = null;
  let albedoTexture = null;
  let paintTexture = null;
  let regionIdTexture = null;
  let regionColorTexture = null;
  /* 区域 LUT 纹理（256×2：高度行 + 材质预设行），替代 WebGL1 禁止的动态索引 uniform 数组 */
  let regionLutTexture = null;
  let baseFit = 1;
  let zoom = 1;
  let aaPx = 1.3;
  let viewPos = { x: 0, y: 0 };
  let onViewChange = null;
  let onPick = null;          /* 画布点击回调（干净点击时触发，含 shiftKey） */
  let onHover = null;         /* 画布悬浮回调（非拖拽时触发，clientX/clientY） */
  let onLayerDragEnd = null;  /* 拖拽结束回调（文本框预览合回 atlas） */
  let onOverlayPointerDown = null; /* 覆盖层优先接管 pointerdown（返回 true 则不启动图层/相机拖拽） */
  let onLayerZoom = null;     /* 滚轮缩放当前图层（f, clientX, clientY） */
  let onLayerDrag = null;     /* 拖拽移动当前图层（dx, dy CSS 像素） */
  let extentProvider = null;  /* 返回徽章 UV 的取景包围盒 [x0,y0,x1,y1] */
  let lightProvider = null;   /* () => { lightDir:[x,y,z], fillDir:[x,y,z] }（main 注入，与 syncUniforms 同源） */
  let timeNeedsProvider = null; /* () => boolean：uTime 是否对本帧渲染有影响（main 注入） */
  let fillMode = false;
  let fillCursorMode = null;  /* 工具光标：null | 'fill' | 'eyedropper'（与 fillMode 门控解耦） */
  let onContextMenu = null;   /* 画布右键回调（main 注入；只做填色态下的取色） */
  let lastWrapW = 0;          /* 上次已知的容器尺寸（resize 时按比例保持用户视角） */
  let wrapObserver = null;    /* ResizeObserver：监听画布容器自身尺寸变化（侧栏折叠等） */
  let lastWrapH = 0;
  let fitRetry = 0;           /* 容器未布局时的 fit 重试句柄 */
  let showPattern = true;
  let showBase = true;
  let spaceDown = false;
  let press = null;
  let drag = null;            /* { mode: 'camera'|'layer', x, y } */

  const CLICK_SLOP = 4;       /* 像素位移阈值：≤ 视为点击，> 视为拖拽 */
  let t0 = 0;
  let initialized = false;

  /* 两套 uniform 预声明，保证 UniformGroup 同步签名稳定 */
  const uniforms = NS.shader.createUniforms();
  const baseUniforms = NS.shader.createUniforms();
  /* 文本层用**独立 uniform 组**（2026-12-03 v2）：与图案层的 uniform 空间完全分开，
   * 改图案的浮雕/光照不会碰到文本；文本片元也无法引用图案层的字段。 */
  const textUniforms = NS.shader.createTextUniforms();
  const previewUniforms = NS.shader.createTextUniforms();

  /* ---------- 图案 sprite 池（多图案：每项独立 Filter + 独立纹理） ---------- */
  const SLOT_TEX_KEYS = ['sdfTexture', 'albedoTexture', 'paintTexture', 'idTexture', 'colorTexture', 'lutTexture'];
  function createPatternSlot() {
    const u = NS.shader.createUniforms();
    u.uPass = 1;
    [u.uSdfTex, u.uBaseSdfTex, u.uBaseInnerTex, u.uAlbedoTex, u.uPaintTex, u.uIdTex, u.uRegionColorTex, u.uRegionLut, u.uTextTex].forEach(k => { u[k] = PIXI.Texture.WHITE; });
    const f = new PIXI.Filter(NS.shader.VERTEX_SRC, NS.shader.stripPrecisionLine(NS.shader.readFragmentSrc()), u);
    f.resolution = 0;
    /* 底座纹理由所有图案 Pass 共享：新槽创建时底座可能已就绪，必须立即绑定，
     * 否则该槽采样 undefined/白纹理 → 图案被裁掉或全透明（「图案不显示」根因之一） */
    f.uniforms.uBaseSdfTex = baseTexture || PIXI.Texture.WHITE;
    f.uniforms.uBaseInnerTex = baseInnerTexture || PIXI.Texture.WHITE;
    const s = new PIXI.Sprite(PIXI.Texture.WHITE);
    s.position.set(0, 0);
    s.filters = [f];
    s.visible = false;
    /* ★ sprite 必须铺满画布：图案 Pass 的 vTextureCoord 由 sprite 的 outputFrame 决定，
     * 若留 1x1/TEXTURE.WHITE 默认尺寸，图案最多只画出十几像素（缩成小点贴左上角）。
     * sizeSprites() 只在 init 时跑过一次，那时池里还没有槽，所以必须在此按当前容器尺寸初始化。 */
    const cw = Math.max(1, wrapEl ? wrapEl.clientWidth : 1);
    const ch = Math.max(1, wrapEl ? wrapEl.clientHeight : 1);
    s.width = cw;
    s.height = ch;
    return { sprite: s, filter: f, uniforms: u, sdfTexture: null, albedoTexture: null, paintTexture: null, idTexture: null, colorTexture: null, lutTexture: null, visible: true };
  }
  function destroySlotTextures(slot) {
    for (const k of SLOT_TEX_KEYS) {
      const t = slot[k];
      if (t && t !== PIXI.Texture.WHITE) { try { t.destroy(true); } catch (e) { /* 忽略 */ } }
      slot[k] = null;
    }
  }
  /* 对齐图案 sprite 池到 n 个（惰性增删）；layerRoot 顺序 = base → pattern[0..n-1] → text → preview */
  function alignPatterns(n) {
    n = Math.max(0, Math.floor(Number(n) || 0));
    if (!layerRoot || !baseSprite) return; // 渲染器未初始化（测试/无 Pixi）
    while (patternSlots.length < n) {
      const slot = createPatternSlot();
      patternSlots.push(slot);
      layerRoot.addChild(slot.sprite);
    }
    while (patternSlots.length > n) {
      const slot = patternSlots.pop();
      destroySlotTextures(slot);
      layerRoot.removeChild(slot.sprite);
      try { slot.sprite.destroy(true); } catch (e) { /* 忽略 */ }
    }
    /* 兜底：所有槽（含刚扩容出来的）尺寸与画布对齐。
     * sprite 尺寸 = 滤镜采样框架，尺寸错会导致图案只画出几个像素。 */
    sizeSprites();
    // 排序：把 base 移到最前，pattern 依次，text/preview 保持最后（假 PIXI 无 setChildIndex 时跳过）
    if (typeof layerRoot.setChildIndex === 'function' && typeof layerRoot.getChildIndex === 'function') {
      if (layerRoot.getChildIndex(baseSprite) !== 0) layerRoot.setChildIndex(baseSprite, 0);
      for (let i = 0; i < patternSlots.length; i++) {
        layerRoot.setChildIndex(patternSlots[i].sprite, 1 + i);
      }
    }
  }
  /* 绑定第 i 个图案项的纹理（sdf/albedo/paint/region/lut 独立；null 回落白纹理） */
  function setPatternItem(i, tex) {
    const slot = patternSlots[i]; if (!slot) return;
    const sdf = (tex && tex.sdf) || null;
    if (slot.sdfTexture && slot.sdfTexture !== PIXI.Texture.WHITE) { slot.sdfTexture.destroy(true); slot.sdfTexture = null; }
    if (slot.albedoTexture && slot.albedoTexture !== PIXI.Texture.WHITE) { slot.albedoTexture.destroy(true); slot.albedoTexture = null; }
    if (slot.paintTexture && slot.paintTexture !== PIXI.Texture.WHITE) { slot.paintTexture.destroy(true); slot.paintTexture = null; }
    if (slot.idTexture && slot.idTexture !== PIXI.Texture.WHITE) { slot.idTexture.destroy(true); slot.idTexture = null; }
    if (slot.colorTexture && slot.colorTexture !== PIXI.Texture.WHITE) { slot.colorTexture.destroy(true); slot.colorTexture = null; }
    if (slot.lutTexture && slot.lutTexture !== PIXI.Texture.WHITE) { slot.lutTexture.destroy(true); slot.lutTexture = null; }
    if (sdf && sdf.pixels) {
      slot.sdfTexture = PIXI.Texture.fromBuffer(sdf.pixels, sdf.res, sdf.res, { scaleMode: PIXI.SCALE_MODES.LINEAR, mipmap: PIXI.MIPMAP_MODES.ON, alphaMode: PIXI.ALPHA_MODES.NPM });
      if (sdf.albedo) slot.albedoTexture = PIXI.Texture.fromBuffer(sdf.albedo, sdf.res, sdf.res, { scaleMode: PIXI.SCALE_MODES.LINEAR, mipmap: PIXI.MIPMAP_MODES.ON, alphaMode: PIXI.ALPHA_MODES.NPM });
    }
    if (tex && tex.paint && tex.paint.pixels) slot.paintTexture = PIXI.Texture.fromBuffer(tex.paint.pixels, tex.paint.res, tex.paint.res, { scaleMode: PIXI.SCALE_MODES.LINEAR, mipmap: PIXI.MIPMAP_MODES.ON, alphaMode: PIXI.ALPHA_MODES.NPM });
    if (tex && tex.idOut && tex.idOut.pixels) slot.idTexture = PIXI.Texture.fromBuffer(tex.idOut.pixels, tex.idOut.res, tex.idOut.res, { scaleMode: PIXI.SCALE_MODES.NEAREST, mipmap: PIXI.MIPMAP_MODES.OFF, alphaMode: PIXI.ALPHA_MODES.NPM });
    if (tex && tex.colorOut && tex.colorOut.pixels) slot.colorTexture = PIXI.Texture.fromBuffer(tex.colorOut.pixels, tex.colorOut.res, tex.colorOut.res, { scaleMode: PIXI.SCALE_MODES.NEAREST, mipmap: PIXI.MIPMAP_MODES.OFF, alphaMode: PIXI.ALPHA_MODES.NPM });
    if (tex && tex.lutOut && tex.lutOut.pixels) slot.lutTexture = PIXI.Texture.fromBuffer(tex.lutOut.pixels, tex.lutOut.res, tex.lutOut.height, { scaleMode: PIXI.SCALE_MODES.NEAREST, mipmap: PIXI.MIPMAP_MODES.OFF, alphaMode: PIXI.ALPHA_MODES.NPM });
    const f = slot.filter.uniforms;
    f.uSdfTex = slot.sdfTexture || PIXI.Texture.WHITE;
    f.uAlbedoTex = slot.albedoTexture || PIXI.Texture.WHITE;
    f.uPaintTex = slot.paintTexture || PIXI.Texture.WHITE;
    f.uIdTex = slot.idTexture || PIXI.Texture.WHITE;
    f.uRegionColorTex = slot.colorTexture || PIXI.Texture.WHITE;
    f.uRegionLut = slot.lutTexture || PIXI.Texture.WHITE;
    /* 底座纹理由所有图案 Pass 共享（图案 Pass 的 uBaseClip/uBaseEnabled 会采样）：
     * 单 pass 时代由 setBaseTexture 统一写；改 sprite 池后必须在这里补绑，
     * 否则 slot 的 uBaseSdfTex/uBaseInnerTex 停在 undefined → 片元采样失败 → 图案全透明 */
    f.uBaseSdfTex = baseTexture || PIXI.Texture.WHITE;
    f.uBaseInnerTex = baseInnerTexture || PIXI.Texture.WHITE;
    if (sdf) sdfInfo = sdf;
  }

  function init(wrap) {
    wrapEl = wrap;

    /* 前置检查：把「脚本没加载」与「WebGL 不可用」分开报错。
     * 否则 PIXI 缺失时会抛 `Cannot read properties of undefined (reading 'init')`，
     * 被 boot() 的 catch 误报成 WebGL 问题。 */
    const P = (typeof window !== 'undefined' && window.PIXI) ? window.PIXI : null;
    if (!P || !P.Application) {
      const e = new Error('PixiJS 未加载（vendor/pixi-7.4.2.min.js）：请确认文件存在，'
        + '且直接用浏览器打开 index.html（部分环境拦截 file:// 下的脚本）');
      e.code = 'NO_PIXI';
      throw e;
    }
    if (typeof NS.shader === 'undefined' || !NS.shader || typeof NS.shader.configurePixi !== 'function') {
      const e = new Error('js/shader.js 未加载或导出缺失（NS.shader）');
      e.code = 'NO_SHADER';
      throw e;
    }
    if (!wrap) {
      const e = new Error('缺少画布容器 #canvas-wrap');
      e.code = 'NO_WRAP';
      throw e;
    }

    NS.shader.configurePixi();

    /* WebGL 能力探测：手工建一个临时上下文，失败时给出明确原因 */
    try {
      const probe = document.createElement('canvas');
      const gl = probe.getContext('webgl') || probe.getContext('experimental-webgl');
      if (!gl) {
        const e = new Error('WebGL 不可用：浏览器未启用 WebGL 或显卡驱动被禁用'
          + '（chrome://gpu 可查看；远程桌面/精简虚拟机常见）');
        e.code = 'NO_WEBGL';
        throw e;
      }
      const lose = gl.getExtension('WEBGL_lose_context');
      if (lose) lose.loseContext();
    } catch (err) {
      if (err && err.code) throw err;
      const e = new Error('WebGL 不可用：' + (err && err.message ? err.message : String(err)));
      e.code = 'NO_WEBGL';
      throw e;
    }

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, wrap.clientWidth);
    const h = Math.max(1, wrap.clientHeight);

    app = new PIXI.Application({
      width: w,
      height: h,
      backgroundAlpha: 0,
      premultipliedAlpha: false,
      antialias: true,
      autoStart: true,
      resolution: dpr,
    });
    app.view.style.cssText = 'display:block;width:100%;height:100%;';
    wrap.appendChild(app.view);

    /* Filter 仅初始化一次（约束：禁止频繁新建 Filter 实例） */
    uniforms.uPass = 1;      /* 图案层 Pass */
    baseUniforms.uPass = 0;  /* 底板层 Pass */
    textUniforms.uPass = 2;  /* 文本层 Pass（按 z 合成最多 6 层） */
    previewUniforms.uPass = 3; /* 单框拖拽预览 Pass */
    [uniforms, baseUniforms, textUniforms, previewUniforms].forEach(u => {
      u.uSdfTex = PIXI.Texture.WHITE;
      u.uBaseSdfTex = PIXI.Texture.WHITE;
      u.uBaseInnerTex = PIXI.Texture.WHITE;
      u.uAlbedoTex = PIXI.Texture.WHITE;
      u.uPaintTex = PIXI.Texture.WHITE;
      u.uIdTex = PIXI.Texture.WHITE;
      u.uRegionColorTex = PIXI.Texture.WHITE;
      u.uRegionLut = PIXI.Texture.WHITE;
      u.uTextTex = PIXI.Texture.WHITE;
    });

    const frag = NS.shader.stripPrecisionLine(NS.shader.readFragmentSrc());
    baseFilter = new PIXI.Filter(NS.shader.VERTEX_SRC, frag, baseUniforms);
    baseFilter.resolution = 0;
    /* 文本层使用**独立片元**（2026-12-03 v2 解耦）：
     * 不采样 SDF、不算高度、不做光照，只做「特征色径向渐变 + 合成」。
     * 独立后两层各管各的纹理单元（合一时代码声明了 9 个 sampler，超过 WebGL1 的下限 8）。
     * 单独 try/catch：即使它编译/链接失败，图案 + 底板仍可用，
     * 不能因为第三类图层让整个工作台变成空画布 */
    let textFrag = null;
    try {
      textFrag = NS.shader.stripPrecisionLine(NS.shader.readTextFragmentSrc());
    } catch (e) {
      textFrag = null;
      textPassError = e;
      if (NS.ui && NS.ui.appendLog) NS.ui.appendLog('缺少文本片元（图案/底板不受影响）：' + e.message);
    }
    if (textFrag) {
      try {
        textFilter = new PIXI.Filter(NS.shader.VERTEX_SRC, textFrag, textUniforms);
        textFilter.resolution = 0;
      } catch (err) {
        textFilter = null;
        textPassError = err;
        console.error('[徽章工作台] 文本层 Pass 初始化失败：', err);
        if (NS.ui && NS.ui.appendLog) NS.ui.appendLog('文本层 Pass 初始化失败（图案/底板不受影响）：' + err.message);
      }
      try {
        previewFilter = new PIXI.Filter(NS.shader.VERTEX_SRC, textFrag, previewUniforms);
        previewFilter.resolution = 0;
      } catch (err) {
        previewFilter = null;
        console.warn('[徽章工作台] 单框预览 Pass 初始化失败（退回 CPU 合成）：', err);
      }
    }

    baseSprite = new PIXI.Sprite(PIXI.Texture.WHITE);
    baseSprite.position.set(0, 0);
    baseSprite.filters = [baseFilter];
    baseSprite.visible = false;

    layerRoot = new PIXI.Container();
    layerRoot.addChild(baseSprite);
    if (textFilter) {
      textSprite = new PIXI.Sprite(PIXI.Texture.WHITE);
      textSprite.position.set(0, 0);
      textSprite.filters = [textFilter];
      textSprite.visible = false;
      layerRoot.addChild(textSprite);
      if (previewFilter) {
        previewSprite = new PIXI.Sprite(PIXI.Texture.WHITE);
        previewSprite.position.set(0, 0);
        previewSprite.filters = [previewFilter];
        previewSprite.visible = false;
        layerRoot.addChild(previewSprite);
      }
    }
    app.stage.addChild(layerRoot);

    sizeSprites();
    centre();

    const view = app.view;
    view.style.cursor = 'grab';
    /* WebGL 上下文丢失：此时所有 compile/link 都会「失败」且日志为空，
     * 画布也会变成无可见图元。明确报出来，避免被误判成着色器语法错误。 */
    view.addEventListener('webglcontextlost', e => {
      e.preventDefault();
      contextLost = true;
      if (NS.ui && NS.ui.appendLog) NS.ui.appendLog('WebGL 上下文丢失（GPU 重置或资源超限）：请刷新页面重试');
      if (NS.ui) NS.ui.toast('WebGL 上下文丢失，画布已停止渲染。请刷新页面重试。', true);
    }, false);
    view.addEventListener('webglcontextrestored', () => {
      contextLost = false;
      if (NS.ui && NS.ui.appendLog) NS.ui.appendLog('WebGL 上下文已恢复');
      if (NS.ui) NS.ui.toast('WebGL 上下文已恢复', 'ok');
    }, false);
    const idleCursor = () => {
      if (spaceDown) return 'grab';
      /* fillMode（拾取门控）优先；否则看工具光标模式：吸管 = copy，填色 = crosshair */
      if (fillMode) return 'crosshair';
      if (fillCursorMode) return fillCursorMode === 'eyedropper' ? 'copy' : 'crosshair';
      return 'grab';
    };

    window.addEventListener('keydown', e => {
      if (e.code === 'Space') { spaceDown = true; if (app) app.view.style.cursor = idleCursor(); }
    });
    window.addEventListener('keyup', e => {
      if (e.code === 'Space') { spaceDown = false; if (app) app.view.style.cursor = idleCursor(); }
    });

    view.addEventListener('wheel', onWheel, { passive: false });
    /* 右键：交给 main 决定是否取色（main 未开启工具时不 preventDefault，保留浏览器菜单） */
    view.addEventListener('contextmenu', e => {
      if (onContextMenu) onContextMenu(e);
    });
    view.addEventListener('pointerdown', e => {
      const camera = e.button === 1 || (e.button === 0 && spaceDown);
      if (!camera && e.button !== 0) return; /* 右键不绑定任何动作 */
      if (!camera && onOverlayPointerDown && onOverlayPointerDown(e)) return;
      drag = { mode: camera ? 'camera' : 'layer', x: e.clientX, y: e.clientY };
      press = { x0: e.clientX, y0: e.clientY, moved: false };
      try { view.setPointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
      view.style.cursor = 'grabbing';
      if (e.button === 1) e.preventDefault();
    });
    view.addEventListener('pointermove', e => {
      if (!drag) {
        if (onHover) onHover(e.clientX, e.clientY);
        return;
      }
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      drag.x = e.clientX; drag.y = e.clientY;
      if (press && !press.moved &&
        Math.hypot(e.clientX - press.x0, e.clientY - press.y0) > CLICK_SLOP) {
        press.moved = true;
      }
      if (drag.mode === 'camera' || !onLayerDrag) {
        viewPos.x += dx;
        viewPos.y += dy;
        if (onViewChange) onViewChange();
      } else {
        onLayerDrag(dx, dy);
      }
    });
    const endDrag = () => {
      drag = null;
      view.style.cursor = idleCursor();
      if (onLayerDragEnd) onLayerDragEnd();
    };
    view.addEventListener('pointerup', e => {
      const p = press;
      press = null;
      endDrag();
      if (p && !p.moved && onPick && e.button === 0) {
        onPick({ clientX: e.clientX, clientY: e.clientY, shiftKey: e.shiftKey });
      }
    });
    view.addEventListener('pointercancel', () => { press = null; endDrag(); });
    view.style.cursor = idleCursor();
    view.addEventListener('dblclick', () => fit());
    window.addEventListener('resize', onResize);
    /* 容器尺寸监听（2026-12-08 修复「打开快照侧栏后操作画布，画面被挤压变形」）：
     * 侧栏折叠/展开改的是**画布容器**尺寸，窗口尺寸没变，所以 window.resize 不会触发；
     * 此时 canvas 像素尺寸仍是旧的，浏览器把旧画面拉伸到新容器上 —— 看起来就是挤压变形。
     * ResizeObserver 直接盯容器，任何布局引起的尺寸变化都能兜住。 */
    try {
      if (typeof ResizeObserver === 'function') {
        wrapObserver = new ResizeObserver(onWrapResize);
        wrapObserver.observe(wrapEl);
      }
    } catch (e) {
      console.warn('[renderer] 容器尺寸监听不可用（回退为仅监听 window.resize）：' + ((e && e.message) || e));
    }

    t0 = performance.now();
    app.ticker.add(tick);
    initialized = true;
    /* 记录初始容器尺寸（启动时可能尚未布局，后续 resize / fit 会纠正） */
    lastWrapW = wrapEl.clientWidth;
    lastWrapH = wrapEl.clientHeight;
  }

  /* 容器尺寸变化：重设画布 + 重新适配取景。
   * 必须在有 SDF 时走 fit()（重算 baseFit），否则启动瞬间容器未布局（clientWidth≈0）
   * 算出的极小 baseFit 会被永久保留 → 图案缩成几个像素贴在左上角。
   * 用户已手动缩放相机（zoom≠1）时保持其视角，只按尺寸变化比例平移。 */
  function onResize() {
    if (!app || !wrapEl) return;
    const prevW = Math.max(1, lastWrapW || wrapEl.clientWidth);
    const prevH = Math.max(1, lastWrapH || wrapEl.clientHeight);
    app.renderer.resize(Math.max(1, wrapEl.clientWidth), Math.max(1, wrapEl.clientHeight));
    sizeSprites();
    if (sdfInfo) {
      const prevZoom = zoom;
      const pos = { x: viewPos.x, y: viewPos.y };
      fit();                       // 重算 baseFit（含 updateAa / onViewChange）
      if (prevZoom !== 1) {
        /* 保留用户视角：缩放倍数还原，并按容器尺寸比例平移中心点 */
        zoom = prevZoom;
        viewPos = { x: pos.x * (wrapEl.clientWidth / prevW), y: pos.y * (wrapEl.clientHeight / prevH) };
      }
    } else {
      centre();
    }
    lastWrapW = wrapEl.clientWidth;
    lastWrapH = wrapEl.clientHeight;
    updateAa();
  }

  /* 容器自身尺寸变化（侧栏折叠/展开、面板拖动等布局变化，window 尺寸不变）。
   * 只在「尺寸真的变了」时才走 onResize：ResizeObserver 在首帧、滚动条出现等场景
   * 也会回调，无条件重设会导致反复 fit / 画面抖动。 */
  function onWrapResize(entries) {
    if (!app || !wrapEl) return;
    const w = Math.max(1, wrapEl.clientWidth);
    const h = Math.max(1, wrapEl.clientHeight);
    if (w === lastWrapW && h === lastWrapH) return;   // 尺寸未变：什么都不做
    onResize();
  }

  function sizeSprites() {
    if (!wrapEl) return;
    const w = Math.max(1, wrapEl.clientWidth);
    const h = Math.max(1, wrapEl.clientHeight);
    if (baseSprite) { baseSprite.width = w; baseSprite.height = h; }
    for (const s of patternSlots) { s.sprite.width = w; s.sprite.height = h; }
    if (textSprite) { textSprite.width = w; textSprite.height = h; }
    if (previewSprite) { previewSprite.width = w; previewSprite.height = h; }
  }

  /* 请求重绘（空闲跳帧的脏标；当前 ticker 恒跑，调用它是幂等且零成本的） */
  let renderDirty = true;
  function invalidateRender() { renderDirty = true; }

  function tick() {
    if (!app) return;
    renderDirty = false;
    const view = computeView();
    const t = (performance.now() - t0) / 1000;
    /* 帧级 uniform 统一经 frameUniforms 写入（S2-3）：所有 Pass（含每个图案槽）拿到的光照/相机
     * 由同一函数、同一时刻给出，杜绝「某槽的 uViewScale 从未被写」这类漂移。
     *
     * 流畅性优化：逐个比对新旧值，**值没变就不写**。
     * 否则 N 个图案 × 每帧 4 个标量 = 4N 次 uniform buffer 重建，
     * 旋转拖拽时与 rAF 写回叠加，表现为「不丝滑」。 */
    const ctx = buildFrameCtx(t, view);
    const vs = view.scale, vo = view.offset;
    /* uTime 只影响全息幻彩（片元 hue = uTime * hueSpeed …）。
     * 默认金属材质 hueSpeed = 0 时它对本帧输出毫无影响，
     * 却会因为「秒数每帧都变」而强制每个图案槽重建 uniform 缓冲 ——
     * 这是「只有一个图案也慢」的主要原因之一。改为按需写入。 */
    const needTime = timeNeedsProvider ? !!timeNeedsProvider() : true;
    frameTargets().forEach(u => {
      if (needTime && u.uTime !== t) u.uTime = t;
      if (u.uAaPx !== aaPx) u.uAaPx = aaPx;
      if (!sameVec2(u.uViewScale, vs)) u.uViewScale = vs;
      if (!sameVec2(u.uViewOffset, vo)) u.uViewOffset = vo;
      if (lightProvider) {
        NS.shader.frameUniforms(u, ctx);
        /* 文本片元用的是 uLightDir2（阴影方向），不是图案层的 uLightDir。
         * 两者必须同源，否则「拖光照文字阴影不跟着动」。 */
        if (u.uLightDir2) {
          const d = normalizeLight2(ctx.lightDir);
          if (u.uLightDir2[0] !== d[0] || u.uLightDir2[1] !== d[1]) u.uLightDir2 = d;
        }
      }
    });
    /* 相机变了 → 通知外部（参数浮窗要重新贴到框旁边）。
     * 节流 60ms：拖动/缩放时每帧都变，逐帧重排 DOM 会掉帧；60ms 肉眼是跟手的。
     * 只在**真的变了**时通知，静止画面不产生任何开销。 */
    if (!sameVec2(prevViewScale, vs)) {
      prevViewScale = vs.slice();
      notifyCameraChange();
    }
    /* 帧末快照（缩略图加速）：只在「不该有空档重活」的时候拍。
     * 拖拽中不拍（画面每帧都在变，拍了也用不上），隔离渲染中 takeSnapshot 会自行跳过。 */
    frameSeq++;
    if (!thumbBusy() && !isolating) takeSnapshot();
  }

  /* 缩略图批量生成窗口：期间不刷新快照（避免拍到 isolate 中途的画面） */
  let thumbBusyDepth = 0;
  function thumbBusy() { return thumbBusyDepth > 0; }
  function beginThumbBatch() { thumbBusyDepth++; }
  function endThumbBatch() { if (thumbBusyDepth > 0) thumbBusyDepth--; }

  /* 相机变化回调（供参数浮窗定位）。节流实现，失败不影响渲染。 */
  let prevViewScale = null;
  let cameraCb = null;
  let cameraTimer = null;
  function setCameraChangeCallback(fn) { cameraCb = typeof fn === 'function' ? fn : null; }
  function notifyCameraChange() {
    if (!cameraCb) return;
    if (cameraTimer) return;                 /* 已在节流窗口内 */
    cameraTimer = setTimeout(() => {
      cameraTimer = null;
      try { cameraCb(); } catch (e) { /* 浮窗失败不能影响渲染 */ }
    }, 60);
  }

  /* 取光向的 xy 分量（文本阴影只需要平面方向） */
  function normalizeLight2(v) {
    const x = Number(v && v[0]) || 0, y = Number(v && v[1]) || 0;
    return [x, y];
  }

  /* 二元组近似相等（相机/光照方向都是 2 或 3 分量，用严格相等即可：
   * computeView 每次返回新数组但数值稳定，用数值比较避免无谓写入） */
  function sameVec2(a, b) {
    if (!a || !b) return false;
    if (a === b) return true;
    const n = Math.min(a.length, b.length, 2);
    for (let i = 0; i < n; i++) if (a[i] !== b[i]) return false;
    return n === 2;
  }

  /* 组装帧级 uniform 上下文（供 tick 与 main.sync 复用） */
  function buildFrameCtx(time, view) {
    const light = lightProvider ? (lightProvider() || {}) : null;
    return {
      lightDir: light && light.lightDir ? light.lightDir : [0, 0, 1],
      fillDir: light && light.fillDir ? light.fillDir : [0, 0, 1],
      time: time == null ? 0 : time,
      aaPx: aaPx,
      viewScale: (view || computeView()).scale,
      viewOffset: (view || computeView()).offset,
    };
  }

  /* 立即对所有 Pass 写一次帧级 uniform（不依赖 ticker，pause 后首帧也正确）。
   * ★ 必须覆盖 patternSlots 里的每个 filter：图案 Pass 的 badgeUv 由 uViewScale/uViewOffset
   *   反算（片元 index.html: badgeUv = (vTextureCoord - uViewOffset)/uViewScale），
   *   漏写会让该槽沿用 createUniforms() 的默认 [1,1]/[0,0] →
   *   相机取景完全失效，图案被当成「整屏即徽章」渲染 → 缩成小块贴在左上角。 */
  function frameTargets() {
    const list = [uniforms, baseUniforms, textUniforms, previewUniforms];
    for (const s of patternSlots) {
      if (s.filter && s.filter.uniforms && list.indexOf(s.filter.uniforms) < 0) list.push(s.filter.uniforms);
    }
    return list;
  }

  /* 同上：tick 每帧写一次（相机/光照/时间），图案槽同样必须包含在内 */
  function syncFrameUniforms(time) {
    const view = computeView();
    const ctx = buildFrameCtx(time == null ? (performance.now() - t0) / 1000 : time, view);
    frameTargets().forEach(u => {
      /* 相机必须无条件写入（tick 同款）：lightProvider 未注入时也不能缺相机，
       * 否则图案 Pass 用默认 uViewScale=[1,1] → 取景失效 */
      u.uViewScale = view.scale;
      u.uViewOffset = view.offset;
      u.uAaPx = ctx.aaPx;
      if (lightProvider) {
        NS.shader.frameUniforms(u, ctx);
        /* 文本片元的阴影方向用 uLightDir2（tick 同款），必须与图案层光向同源 */
        if (u.uLightDir2) u.uLightDir2 = normalizeLight2(ctx.lightDir);
      }
    });
    return ctx;
  }

  /* 相机：徽章 UV（0..1）在屏幕上的缩放与偏移（CSS 像素 / 屏幕归一化）。
   * 像素几何 → uniform 的换算唯一实现在 NS.viewModel.uniformFromGeometry（导出同式）。 */
  function computeView() {
    const w = wrapEl ? wrapEl.clientWidth : 1;
    const h = wrapEl ? wrapEl.clientHeight : 1;
    const display = displaySize();
    const u = NS.viewModel.uniformFromGeometry({ display, posX: viewPos.x, posY: viewPos.y }, { w, h });
    return { scale: u.viewScale, offset: u.viewOffset };
  }

  function displaySize() {
    return sdfInfo ? sdfInfo.res * baseFit * zoom : 1;
  }

  /* 滚轮：默认缩放当前图层（由 main 按图层模式处理）；Ctrl/⌘ + 滚轮缩放相机 */
  function onWheel(e) {
    e.preventDefault();
    const f = Math.exp(-e.deltaY * 0.0015);
    if (e.ctrlKey || e.metaKey || !onLayerZoom) {
      zoomAt(e.clientX, e.clientY, f);
      return;
    }
    onLayerZoom(f, e.clientX, e.clientY);
  }

  function viewToLocal(x, y) {
    const scale = displaySize();
    return { x: (x - viewPos.x) / scale, y: (y - viewPos.y) / scale };
  }

  function zoomAt(clientX, clientY, f) {
    if (!sdfInfo || !app) return;
    const rect = app.view.getBoundingClientRect();
    const cx = clientX - rect.left;
    const cy = clientY - rect.top;
    const before = viewToLocal(cx, cy);
    zoom = Math.min(24, Math.max(0.15, zoom * f));
    updateAa();
    const after = viewToLocal(cx, cy);
    const scale = displaySize();
    viewPos.x += (after.x - before.x) * scale;
    viewPos.y += (after.y - before.y) * scale;
    if (NS.ui) NS.ui.setZoomLabel(zoom);
  }

  function centre() {
    if (wrapEl) viewPos = { x: wrapEl.clientWidth / 2, y: wrapEl.clientHeight / 2 };
  }

  function applyVisibility() {
    for (const s of patternSlots) s.sprite.visible = s.visible && showPattern && !!s.sdfTexture;
    if (baseSprite) baseSprite.visible = showBase && !!baseSdfInfo;
    /* 文本层：合成图就绪（uTextOn）且顶层开关打开才绘制；
     * 无文本层时该 Pass 完全不出现，渲染与改动前一致 */
    if (textSprite) {
      const u = textFilter ? textFilter.uniforms : textUniforms;
      textSprite.visible = showText !== false && !!(u.uTextOn > 0.5);
    }
  }

  /* 文本层显隐（顶层开关；层内可见性由合成图是否有该层像素决定） */
  let showText = true;
  function setTextVisible(v) {
    showText = !!v;
    applyVisibility();
  }

  /* 绑定文本层合成图与颜色图（2026-12-03 v2 独立片元）。
   * 几何图：G=覆盖度 / B=距离 / A=标志；颜色图：RGB=轮廓色或纯色；
   * 材质索引图：R=每像素材质槽；色表：特征色（由 setTextColorLut 单独绑定）。
   * 空则回落占位白纹理 + uTextOn=0。 */
  function setTextTexture(out) {
    if (!out || !out.pixels) {
      if (textTexture && textTexture !== PIXI.Texture.WHITE) { textTexture.destroy(true); }
      textTexture = null;
      if (textColorTexture && textColorTexture !== PIXI.Texture.WHITE) { textColorTexture.destroy(true); }
      textColorTexture = null;
      if (textFilter) {
        textFilter.uniforms.uTextTex = PIXI.Texture.WHITE;
        textFilter.uniforms.uTextColorTex = PIXI.Texture.WHITE;
        textFilter.uniforms.uTextOn = 0;
      }
      if (previewFilter) {
        previewFilter.uniforms.uTextColorTex = PIXI.Texture.WHITE;
      }
      applyVisibility();
      return;
    }
    if (textTexture === out) return;   /* 同一个对象（未变）直接复用 */
    if (textTexture && textTexture !== PIXI.Texture.WHITE) textTexture.destroy(true);
    textTexture = PIXI.Texture.fromBuffer(out.pixels, out.res, out.res, {
      scaleMode: PIXI.SCALE_MODES.LINEAR,
      /* 关 mipmap：G/B/A 都是数据通道，mip 平均会把它们混成无意义的值 */
      mipmap: PIXI.MIPMAP_MODES.OFF,
      alphaMode: PIXI.ALPHA_MODES.NPM,
    });
    if (textColorTexture && textColorTexture !== PIXI.Texture.WHITE) textColorTexture.destroy(true);
    textColorTexture = null;
    if (out.color && out.color.pixels) {
      textColorTexture = PIXI.Texture.fromBuffer(out.color.pixels, out.color.res, out.color.res, {
        scaleMode: PIXI.SCALE_MODES.LINEAR,
        mipmap: PIXI.MIPMAP_MODES.OFF,
        alphaMode: PIXI.ALPHA_MODES.NPM,
      });
    }
    if (textFilter) {
      textFilter.uniforms.uTextTex = textTexture;
      textFilter.uniforms.uTextColorTex = textColorTexture || PIXI.Texture.WHITE;
      textFilter.uniforms.uTextOn = 1;
    }
    /* 单框预览 Pass 也要颜色图：不同步的话，拖拽中的框会「丢颜色」 */
    if (previewFilter) {
      previewFilter.uniforms.uTextColorTex = textColorTexture || PIXI.Texture.WHITE;
    }
    /* 材质索引图随主图集一起产出的，同步绑定 */
    if (out.matId && out.matId.pixels) setTextMatIdTexture(out.matId);
    applyVisibility();
  }

  /* 绑定每像素材质索引图（与字形图集同尺寸；1 通道数据存在 R） */
  let textMatIdTexture = null;
  function setTextMatIdTexture(img) {
    if (!img || !img.pixels) return;
    if (textMatIdTexture && textMatIdTexture !== PIXI.Texture.WHITE) textMatIdTexture.destroy(true);
    textMatIdTexture = PIXI.Texture.fromBuffer(img.pixels, img.res, img.res, {
      scaleMode: PIXI.SCALE_MODES.NEAREST,   /* 索引必须精确，不能插值 */
      mipmap: PIXI.MIPMAP_MODES.OFF,
      alphaMode: PIXI.ALPHA_MODES.NPM,
    });
    [textFilter, previewFilter].filter(Boolean).forEach(f => { f.uniforms.uTextMatIdTex = textMatIdTexture; });
  }

  /* 绑定特征色表（256×1，每材质 5 个 texel）。只需在材质表变化时调用一次。 */
  let textColorLutTexture = null;
  function setTextColorLut(lut) {
    if (!lut || !lut.pixels) return;
    if (textColorLutTexture && textColorLutTexture !== PIXI.Texture.WHITE) textColorLutTexture.destroy(true);
    textColorLutTexture = PIXI.Texture.fromBuffer(lut.pixels, lut.res, 1, {
      scaleMode: PIXI.SCALE_MODES.NEAREST,
      mipmap: PIXI.MIPMAP_MODES.OFF,
      alphaMode: PIXI.ALPHA_MODES.NPM,
    });
    [textFilter, previewFilter].filter(Boolean).forEach(f => { f.uniforms.uColorLut = textColorLutTexture; });
  }

  /* ================= 单框拖拽预览（uPass = 3） ================= */

  function previewInv(box) {
    const r = box.rect || { x: 0, y: 0, w: 0.2, h: 0.12 };
    const w = Math.max(r.w, 1e-6), h = Math.max(r.h, 1e-6);
    const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
    const rad = (box.rotation || 0) * Math.PI / 180;
    const c = Math.cos(rad), s = Math.sin(rad);
    return [
      c / w, -s / h, 0,
      s / w, c / h, 0,
      0.5 - c * cx / w - s * cy / w,
      0.5 + s * cx / h - c * cy / h,
      1,
    ];
  }

  function setPreviewBox(box, bm) {
    if (!previewFilter || !previewSprite || !bm || !bm.pixels) return false;
    if (previewTexture && previewTexture !== PIXI.Texture.WHITE) previewTexture.destroy(true);
    previewTexture = PIXI.Texture.fromBuffer(bm.pixels, bm.w, bm.h, {
      scaleMode: PIXI.SCALE_MODES.LINEAR,
      mipmap: PIXI.MIPMAP_MODES.OFF,
      alphaMode: PIXI.ALPHA_MODES.NPM,
    });
    if (previewColorTexture && previewColorTexture !== PIXI.Texture.WHITE) previewColorTexture.destroy(true);
    previewColorTexture = null;
    if (bm.color && bm.color.pixels) {
      previewColorTexture = PIXI.Texture.fromBuffer(bm.color.pixels, bm.color.w, bm.color.h, {
        scaleMode: PIXI.SCALE_MODES.LINEAR,
        mipmap: PIXI.MIPMAP_MODES.OFF,
        alphaMode: PIXI.ALPHA_MODES.NPM,
      });
    }
    previewUniforms.uTextTex = previewTexture;
    previewUniforms.uTextTexSize = Math.max(bm.w, bm.h);
    previewUniforms.uAlbedoTex = previewColorTexture || PIXI.Texture.WHITE;
    previewUniforms.uTextColorOn = previewColorTexture ? 1 : 0;
    previewUniforms.uTextOn = 1;
    previewUniforms.uBoxMat = box.material || 0;
    previewUniforms.uBoxHeight = box.heightOffset == null ? 0.2 : box.heightOffset;
    previewUniforms.uBoxPx = Math.max(bm.w, bm.h);
    previewUniforms.uBoxInv = previewInv(box);
    previewSprite.visible = true;
    return true;
  }

  function updatePreviewBox(box) {
    if (!previewFilter || !previewSprite) return;
    previewUniforms.uBoxInv = previewInv(box);
  }

  function setPreviewAlpha(a) {
    if (previewSprite) previewSprite.alpha = Math.max(0, Math.min(1, Number(a) || 1));
  }

  function clearPreview() {
    if (previewSprite) { previewSprite.visible = false; previewSprite.alpha = 1; }
    if (previewFilter) previewUniforms.uTextOn = 0;
    if (previewTexture && previewTexture !== PIXI.Texture.WHITE) previewTexture.destroy(true);
    previewTexture = null;
    if (previewColorTexture && previewColorTexture !== PIXI.Texture.WHITE) previewColorTexture.destroy(true);
    previewColorTexture = null;
  }

  /* 图层显隐（预览用；导出由 main 决定是否跟随） */
  function setLayerVisibility(pattern, base) {
    if (pattern != null) showPattern = !!pattern;
    if (base != null) showBase = !!base;
    applyVisibility();
  }

  /* 进层幽灵化：底板/图案 sprite 透明度（文本层在 atlas 合成时压暗） */
  function setLayerAlpha(pattern, base) {
    if (pattern != null) for (const s of patternSlots) s.sprite.alpha = pattern;
    if (base != null && baseSprite) baseSprite.alpha = base;
  }

  /* ================= 图层缩略图：隔离渲染 ================= */

  /* 隔离渲染状态（模块级，仅缩略图串行使用） */
  let thumbCanvas = null;   // 提取结果的 2D 中转画布

  /**
   * 只把某一层置为可见（缩略图用）。返回 restore()，必须在 finally 里调用。
   *
   * 与旧的 captureLayerThumbnail 的关键差异：restore **不写回旧的 visible**，
   * 而是统一调 applyVisibility() —— 让可见性回到 showPattern/showBase/showText 的权威口径，
   * 杜绝「截图过程中的临时隐藏被 ticker 抢帧渲染出来」造成的闪烁。
   *
   * @param kind 'pattern' | 'base' | 'group' | 'pattern-item' | 'text'
   * @param opts { patternIndex }
   */
  function isolateLayer(kind, opts) {
    const o = opts || {};
    const noop = () => {};
    if (!app || !layerRoot) return noop;
    /* 隔离期间作废快照：快照语义是"所有图层可见的完整画面" */
    beginIsolate();
    for (const s of patternSlots) s.sprite.visible = false;
    if (baseSprite) baseSprite.visible = false;
    if (textSprite) textSprite.visible = false;
    if (previewSprite) previewSprite.visible = false;
    const showPatterns = () => {
      for (const s of patternSlots) s.sprite.visible = s.visible && !!s.sdfTexture;
    };
    /* 刻意用独立函数名：写成 `showBase` 会遮蔽模块级变量 showBase（第 64 行，
     * 表示"底板层是否参与合成"），导致隔离渲染与实际合成口径不一致。 */
    const showBaseSprite = () => {
      if (!baseSprite) return;
      /* showBase 是模块级门控（baseVisible && base.enabled，由 setLayerVisibility 下发）。
       * 底板未启用时隔离渲染结果本就该是空 —— 「没有内容」不等于「渲染失败」。 */
      baseSprite.visible = !!baseSdfInfo && showBase;
    };
    if (kind === 'pattern') {
      showPatterns();
    } else if (kind === 'base') {
      showBaseSprite();
    } else if (kind === 'group') {
      showPatterns();
      showBaseSprite();
    } else if (kind === 'pattern-item') {
      const i = Math.floor(Number(o.patternIndex));
      const s = Number.isFinite(i) ? patternSlots[i] : null;
      /* 索引越界 → 全部隐藏，渲染出空图，调用方据此画占位 */
      if (s) s.sprite.visible = !!s.sdfTexture;
    }
    /* 'text' 走 CPU 合成，这里保持全部隐藏 */
    return function restore() {
      try { applyVisibility(); } catch (e) { /* 可见性恢复失败不影响调度 */ }
      finally { endIsolate(); }
    };
  }

  /**
   * 把某一层按取景盒 ext 截出来，返回 size×size 的 2D canvas。
   *
   * ★ 为什么不用「渲染到独立 RenderTexture」再缩放：
   *   图案/底板/文字三个 Pass 的 badgeUv 是由**画布相机**反算的
   *   （片元 badgeUv = (vTextureCoord - uViewOffset) / uViewScale，uViewScale 在 tick() 里
   *   每帧按主画布写死）。换一个渲染目标时若不动这些 uniform，badgeUv 仍是「主画布视口坐标」，
   *   内容会被推到离屏纹理之外 —— 这正是缩略图一度全变占位的根因。
   *   所以这里改为「照常把整块画布渲染出来，再按取景盒裁」：完全复用已验证的渲染路径，
   *   只用 canvas 2D 做裁剪与缩放，不碰任何 uniform / Filter / 渲染目标。
   *
   * 取景换算：画布 UV → 屏幕坐标用 getViewMetrics()（与选框覆盖层同一口径），
   * 因此缩略图里看到的范围与画布上量到的范围天然一致。
   *
   * @param kind 'pattern'|'base'|'group'|'pattern-item'|'text'
   * @param ext  [x0,y0,x1,y1] 画布 UV
   * @param size 整数边长（48..256）
   * @param opts { patternIndex }
   * @returns HTMLCanvasElement | null（失败一律 null，由调用方画占位）
   */
  function renderLayerToCanvas(kind, ext, size, opts) {
    if (!app || !layerRoot) return null;
    let e = Array.isArray(ext) ? ext.map(Number) : null;
    if (!e || e.length !== 4 || !e.every(v => isFinite(v)) || !(e[2] > e[0]) || !(e[3] > e[1])) {
      e = [0, 0, 1, 1];
    }
    const out = Math.max(48, Math.min(256, Math.round(Number(size) || 128)));
    let restore = () => {};
    try {
      restore = isolateLayer(kind, opts);
      /* 整块画布先渲染出来（extract 内部会按当前 uniform 渲染一帧） */
      let src;
      try { src = extractToCanvas(); } catch (err) { src = null; }
      if (!src) return null;

      /* 画布 UV → 提取结果的像素坐标 */
      const m = getViewMetrics();
      const dpr = src.width / Math.max(1, (wrapEl ? wrapEl.clientWidth : src.width));
      const D = m.D * dpr;
      const px = m.left * dpr, py = m.top * dpr;
      const bw = e[2] - e[0], bh = e[3] - e[1];
      if (!(bw > 0) || !(bh > 0) || !(D > 0)) return null;
      const sx = px + e[0] * D;
      const sy = py + e[1] * D;
      const sw = bw * D;
      const sh = bh * D;

      const c = document.createElement('canvas');
      c.width = out; c.height = out;
      const cctx = c.getContext('2d', { willReadFrequently: true });
      /* 等比 + 居中：取景盒不是正方形时（例如主画布 900×800 上的 0..1 取景），
       * 必须按较长边换算，否则徽章会被拉成椭圆。留白落在两侧。 */
      const k = out / Math.max(bw, bh);          // 每 1 画布 UV 对应多少输出像素
      const padX = (out - bw * k) / 2;
      const padY = (out - bh * k) / 2;
      /* 只把「源图里真实存在的部分」画进去：取景盒超出视口时留白，
       * 不拉伸、不重复，保证缩略图与画布看到的一致。 */
      const cx0 = Math.max(0, sx), cy0 = Math.max(0, sy);
      const cx1 = Math.min(src.width, sx + sw), cy1 = Math.min(src.height, sy + sh);
      if (cx1 > cx0 && cy1 > cy0) {
        const dx = padX + (cx0 - sx) / D * k;
        const dy = padY + (cy0 - sy) / D * k;
        const dw = (cx1 - cx0) / D * k;
        const dh = (cy1 - cy0) / D * k;
        cctx.drawImage(src, cx0, cy0, cx1 - cx0, cy1 - cy0, dx, dy, dw, dh);
      }
      return c;
    } catch (err) {
      if (NS.ui && NS.ui.appendLog) NS.ui.appendLog('缩略图截取失败：' + err.message);
      return null;
    } finally {
      try { restore(); } catch (e2) { /* 已恢复过则忽略 */ }
      /* 恢复可见性后补一帧，避免 layerRoot 可见性切换的那一帧被用户看到 */
      try { app.renderer.render(app.stage); } catch (e2) { /* 忽略 */ }
    }
  }

  /* ================= 帧末快照（2026-12-07 缩略图加速） =================
   *
   * 问题：renderLayerToCanvas 每生成一张缩略图都要 app.renderer.extract.canvas(layerRoot)
   * （全画布 GPU→CPU 读回）+ isolateLayer 前后各一次完整渲染。卡片多时一次 sync 最坏十几次。
   *
   * 方案：在 tick 末尾把**正常可见性下的完整画面**拷一份离屏副本（1 次/帧，且只在有渲染时），
   * 缩略图优先按取景盒裁这一份。宽度超过 SNAPSHOT_MAX_W 时先降采样一次
   * （缩略图只有 96–128px，降采样不损可读性，却把拷贝量降到 1/4）。
   *
   * 正确性前提：
   *   1. 快照必须是「所有图层都可见」的画面 → isolateLayer 期间作废快照（isolating 计数）。
   *   2. 拖拽期间不刷新快照（避免把 isolate 中途的画面拍下来）。
   */
  const SNAPSHOT_MAX_W = 1024;
  let frameSeq = 0;
  let snapshot = null;          // { canvas, frame, w, h }
  let isolating = 0;

  function beginIsolate() { isolating++; snapshot = null; }
  function endIsolate() { if (isolating > 0) isolating--; }

  function takeSnapshot() {
    if (!app || !app.renderer) return;
    /* 双保险：隔离渲染中 / 缩略图批处理窗口内都不拍 —— 这时画面不是"全部图层可见"的稳态 */
    if (isolating > 0 || thumbBusy()) return;
    try {
      const view = app.renderer.view;
      const w = view.width, h = view.height;
      if (!(w > 0) || !(h > 0)) return;
      const scale = w > SNAPSHOT_MAX_W ? SNAPSHOT_MAX_W / w : 1;
      const tw = Math.max(1, Math.round(w * scale));
      const th = Math.max(1, Math.round(h * scale));
      if (!snapshot) snapshot = { canvas: document.createElement('canvas'), frame: -1, w: 0, h: 0 };
      const c = snapshot.canvas;
      if (c.width !== tw || c.height !== th) { c.width = tw; c.height = th; }
      const ctx2d = c.getContext('2d', { willReadFrequently: true });
      if (!ctx2d) return;
      ctx2d.clearRect(0, 0, tw, th);
      /* drawImage(WebGL canvas) 会在同一帧内同步完成读回 —— 这正是我们想要的"一次/帧" */
      ctx2d.drawImage(view, 0, 0, tw, th);
      snapshot.frame = frameSeq;
      snapshot.w = w;
      snapshot.h = h;
    } catch (err) {
      snapshot = null;
    }
  }

  /**
   * 取最近一帧的完整画面快照。
   * @returns {{canvas:HTMLCanvasElement, w:number, h:number} | null}
   *          null 表示不可用（隔离渲染中 / 尚未渲染 / 上下文丢失），调用方应回落到离屏渲染。
   */
  function lastFrameCanvas() {
    if (isolating > 0) return null;
    /* 缩略图批处理窗口内一律不提供快照：窗口里 extract.canvas() 会临时切换渲染目标，
     * 此时拍下来的"完整画面"可能是隔离态的中间帧（表现为缩略图全空 / 画面出现同心环）。 */
    if (thumbBusy()) return null;
    if (!snapshot || snapshot.frame < 0) return null;
    return { canvas: snapshot.canvas, w: snapshot.w, h: snapshot.h };
  }


  /* 提取当前渲染结果到一个 2D canvas（Extract 走 GPU→CPU，不经过我们的 uniform） */
  function extractToCanvas() {
    if (NS.perf) NS.perf.bump('glExtract');
    try {
      const src = app.renderer.extract.canvas(layerRoot);
      if (!src || !(src.width > 0) || !(src.height > 0)) return null;
      if (!thumbCanvas) thumbCanvas = document.createElement('canvas');
      if (thumbCanvas.width !== src.width || thumbCanvas.height !== src.height) {
        thumbCanvas.width = src.width;
        thumbCanvas.height = src.height;
      }
      const ctx2d = thumbCanvas.getContext('2d', { willReadFrequently: true });
      ctx2d.clearRect(0, 0, thumbCanvas.width, thumbCanvas.height);
      ctx2d.drawImage(src, 0, 0);
      return thumbCanvas;
    } catch (err) {
      return null;
    }
  }

  /* 按层捕获缩略图（保留导出名 1 个周期；新代码请用 renderLayerToCanvas + layerThumb.frameDataUrl） */
  function captureLayerThumbnail(layerId, maxSize) {
    if (!app || !layerRoot) return null;
    const pvs = patternSlots.map(s => s.sprite.visible);
    const bs = baseSprite ? baseSprite.visible : false;
    const ts = textSprite ? textSprite.visible : false;
    try {
      for (const s of patternSlots) s.sprite.visible = layerId === 'pattern' || layerId === 'group';
      if (baseSprite) baseSprite.visible = layerId === 'base' || layerId === 'group';
      if (textSprite) textSprite.visible = false;
      return captureThumbnail(maxSize || 128);
    } finally {
      patternSlots.forEach((s, i) => { s.sprite.visible = pvs[i]; });
      if (baseSprite) baseSprite.visible = bs;
      if (textSprite) textSprite.visible = ts;
    }
  }

  /* 只渲染第 index 个图案项抓缩略图（图案栈卡片用） */
  function capturePatternThumbnail(index, maxSize) {
    if (!app || !layerRoot) return null;
    const pvs = patternSlots.map(s => s.sprite.visible);
    const bs = baseSprite ? baseSprite.visible : false;
    const ts = textSprite ? textSprite.visible : false;
    try {
      patternSlots.forEach((s, i) => { s.sprite.visible = (i === index); });
      if (baseSprite) baseSprite.visible = false;
      if (textSprite) textSprite.visible = false;
      return captureThumbnail(maxSize || 96);
    } finally {
      patternSlots.forEach((s, i) => { s.sprite.visible = pvs[i]; });
      if (baseSprite) baseSprite.visible = bs;
      if (textSprite) textSprite.visible = ts;
    }
  }

  function setSdf(out, baseOut) {
    setPatternItem(0, { sdf: out });
    setBaseTexture(baseOut);
    applyVisibility();
    zoom = 1;
    fit();
  }

  /* 仅更换底座纹理（底座参数变更 / 仅底座重建）：不重置缩放与取景 */
  function setBaseSdf(baseOut) {
    setBaseTexture(baseOut);
    applyVisibility();
  }

  function setBaseTexture(baseOut) {
    baseSdfInfo = baseOut || null;
    if (baseTexture) { baseTexture.destroy(true); baseTexture = null; }
    if (baseOut) {
      baseTexture = PIXI.Texture.fromBuffer(baseOut.pixels, baseOut.res, baseOut.res, {
        scaleMode: PIXI.SCALE_MODES.LINEAR,
        mipmap: PIXI.MIPMAP_MODES.ON,
        alphaMode: PIXI.ALPHA_MODES.NPM,
      });
    }
    const tex = baseTexture || PIXI.Texture.WHITE;
    for (const s of patternSlots) s.filter.uniforms.uBaseSdfTex = tex;
    if (baseFilter) baseFilter.uniforms.uBaseSdfTex = tex;
    /* 内接形场：与底板纹理同分辨率、同来源；缺失时回落占位白纹理（配合 uClipMode 回退外侧） */
    setBaseInner(baseOut ? baseOut.inner : null, baseOut ? baseOut.res : 0);
  }

  /* 底座内接形场纹理（uBaseInnerTex）：独立 sampler + NPM 直通（R/G 为数据通道） */
  function setBaseInner(innerOut, res) {
    if (baseInnerTexture) { baseInnerTexture.destroy(true); baseInnerTexture = null; }
    if (innerOut && innerOut.pixels) {
      baseInnerTexture = PIXI.Texture.fromBuffer(innerOut.pixels, res, res, {
        scaleMode: PIXI.SCALE_MODES.LINEAR,
        mipmap: PIXI.MIPMAP_MODES.ON,
        alphaMode: PIXI.ALPHA_MODES.NPM,
      });
    }
    const itex = baseInnerTexture || PIXI.Texture.WHITE;
    for (const s of patternSlots) s.filter.uniforms.uBaseInnerTex = itex;
    if (baseFilter) baseFilter.uniforms.uBaseInnerTex = itex;
  }

  /* 文本/预览 Pass 共享的材质 LUT（含 6 材质预设 + INHERIT 槽）；图案 slot 各自持自己的 LUT */
  function setTextRegionLut(lutOut) {
    if (!lutOut || !lutOut.pixels) return;
    const t = PIXI.Texture.fromBuffer(lutOut.pixels, lutOut.res, lutOut.height, {
      scaleMode: PIXI.SCALE_MODES.NEAREST, mipmap: PIXI.MIPMAP_MODES.OFF, alphaMode: PIXI.ALPHA_MODES.NPM,
    });
    [textFilter, previewFilter].filter(Boolean).forEach(f => { f.uniforms.uRegionLut = t; });
  }

  /* 单图案槽显隐（item.visible） */
  function setPatternVisible(i, vis) {
    const s = patternSlots[i]; if (!s) return;
    s.visible = !!vis;
    s.sprite.visible = s.visible && showPattern && !!s.sdfTexture;
  }

  /* 屏幕坐标 → 徽章 UV（相机变换后的 0..1 空间；图层变换由 main 继续做逆变换） */
  function screenToSdfUv(clientX, clientY) {
    if (!app || !sdfInfo) return null;
    const rect = app.view.getBoundingClientRect();
    const l = viewToLocal(clientX - rect.left, clientY - rect.top);
    return [l.x + 0.5, l.y + 0.5];
  }

  /* 填色模式：画布光标改为十字；拖拽移动图层仍保留（点击 / 拖拽按位移阈值区分） */
  function setFillMode(on) {
    fillMode = !!on;
    if (!fillMode) press = null;
    if (app) app.view.style.cursor = fillMode ? 'crosshair' : 'grab';
  }

  /* 工具光标：'fill' → 十字、'eyedropper' → copy、null → 工具关闭（不再接管光标）。
   * 与 setFillMode 解耦：后者是"是否拾取填色"的门控，这里是"现在我拿的哪个工具"。
   * 由 main.js 在 uploadPatternTextures 末尾统一调用（收口点），任意写路径后都一致。 */
  function setFillCursor(mode) {
    fillCursorMode = (mode === 'fill' || mode === 'eyedropper') ? mode : null;
    if (app) app.view.style.cursor = drag ? 'grabbing' : idleCursorFor();
  }
  /* 外层的 idleCursor 是 init 内的闭包，这里用同一口径重算（避免把光标逻辑搬出 init） */
  function idleCursorFor() {
    if (spaceDown) return 'grab';
    if (fillMode) return 'crosshair';
    if (fillCursorMode) return fillCursorMode === 'eyedropper' ? 'copy' : 'crosshair';
    return 'grab';
  }

  /* 清空画布（移除图案且底座关闭时隐藏，避免旧纹理残留） */
  function clearSdf() {
    sdfInfo = null;
    baseSdfInfo = null;
    applyVisibility();
  }

  /* 计算图层变换后的包围盒（徽章 UV）：正向变换 b = R(rot)·((l−0.5)·scale) + 0.5 + off */
  function extentOf(t, radiusUv) {
    const rad = (t.rotation || 0) * Math.PI / 180;
    const c = Math.abs(Math.cos(rad)), s = Math.abs(Math.sin(rad));
    const offX = t.x / 2048, offY = t.y / 2048;
    const r = (radiusUv != null ? radiusUv : 0.5) * t.scale;
    /* 旋转矩形的 AABB 半边长 = |ex·cos| + |ey·sin|（正方内容 ex = ey = r） */
    const hx = r * c + r * s;
    const hy = r * s + r * c;
    return [0.5 + offX - hx, 0.5 + offY - hy, 0.5 + offX + hx, 0.5 + offY + hy];
  }

  /* 适配视图：取景盒来自 main（图层联合包围盒）；无 provider 时回到 0..1。
   * 容器尺寸无效（启动瞬间未布局）时不结算，改在下一帧重试，避免把极小 baseFit 固化下来。 */
  function fit() {
    if (!sdfInfo || !wrapEl) return;
    const cw = wrapEl.clientWidth, ch = wrapEl.clientHeight;
    if (!(cw > 8 && ch > 8)) {
      if (fitRetry) return;                 // 已有待执行的重试
      fitRetry = setTimeout(() => {
        fitRetry = 0;
        if (wrapEl && wrapEl.clientWidth > 8 && wrapEl.clientHeight > 8) { fit(); onResize(); }
      }, 60);
      return;
    }
    lastWrapW = cw; lastWrapH = ch;
    zoom = 1;
    const w = Math.max(1, wrapEl.clientWidth);
    const h = Math.max(1, wrapEl.clientHeight);
    let rect = extentProvider ? extentProvider() : null;
    /* 取景几何的唯一实现是 NS.viewModel（与导出同式）。
     * 这里不再自算 min(w*0.86/bw, …)：两边各写一套正是「导出与画布不一致」的根因之一。 */
    const g = NS.viewModel.fitDisplay({ w, h }, rect);
    baseFit = g.display / sdfInfo.res;
    viewPos = { x: g.posX, y: g.posY };
    updateAa();
    if (NS.ui) NS.ui.setZoomLabel(zoom);
  }

  function zoomBy(f) {
    if (!sdfInfo || !app) return;
    const rect = app.view.getBoundingClientRect();
    zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, f);
  }

  /* 画布容器中心（客户区坐标），供快捷键以画布中心为锚点缩放当前图层。
   * 纯几何求中心，不改变任何渲染 uniform 与状态（符合不改渲染内核约束）。 */
  function viewCenter() {
    if (!app || !app.view) return null;
    const r = app.view.getBoundingClientRect();
    return { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
  }

  /* 覆盖层坐标口径：D = 1 UV 对应 CSS 像素；left/top = badge UV(0,0) 在 canvas-wrap 内的 CSS 坐标 */
  function getViewMetrics() {
    const D = displaySize();
    return { D, left: viewPos.x - D / 2, top: viewPos.y - D / 2 };
  }

  /* 相机 uniform 快照（与片元 badgeUv = (uv − offset)/scale 同式），供文本域判断使用 */
  function getViewUniforms() {
    const v = computeView();
    return { scale: v.scale.slice(), offset: v.offset.slice() };
  }

  /* 渲染自检：渲染一帧后读回像素，统计可见像素数（alpha > 8） */
  /* ================= 文本 Pass 隔离探针（2026-12-07 排障） =================
   *
   * 用途：决定性地分离两种可能——
   *   A) 采样错了：单独渲染文本 Pass 也读不到像素；
   *   B) 合成/遮挡：单独渲染能读到，说明被图案/底板盖住或顺序不对。
   *
   * 做法：把所有非文本 sprite 临时隐藏，渲染一帧，读回可见像素数，再恢复。
   * 只读、不改任何 uniform；恢复走 applyVisibility()。
   * @returns {{textOnly:number, all:number, order:string[]} | null}
   */
  function probeTextPass() {
    if (!app || !layerRoot || !textSprite) return null;
    let order = [];
    try {
      order = (layerRoot.children || []).map(c => {
        if (c === baseSprite) return 'base';
        if (c === textSprite) return 'text';
        if (c === previewSprite) return 'preview';
        const si = patternSlots.findIndex(s => s.sprite === c);
        return si >= 0 ? ('pattern' + si) : 'other';
      });
    } catch (e) { order = []; }
    const readVisible = () => {
      const gl = app.renderer.gl;
      app.renderer.render(app.stage);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      const w = app.renderer.view.width, h = app.renderer.view.height;
      const buf = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      let n = 0;
      for (let i = 3; i < buf.length; i += 4) if (buf[i] > 8) n++;
      return n;
    };
    const savedText = textSprite.visible;
    const savedOthers = [];
    try {
      const all = readVisible();
      for (const s of patternSlots) { savedOthers.push([s.sprite, s.sprite.visible]); s.sprite.visible = false; }
      if (baseSprite) { savedOthers.push([baseSprite, baseSprite.visible]); baseSprite.visible = false; }
      if (previewSprite) { savedOthers.push([previewSprite, previewSprite.visible]); previewSprite.visible = false; }
      textSprite.visible = true;
      const textOnly = readVisible();
      return { textOnly, all, order, textVisible: savedText, textOn: (textFilter ? textFilter.uniforms.uTextOn : null) };
    } catch (err) {
      return { error: err.message };
    } finally {
      for (const [sp, v] of savedOthers) { try { sp.visible = v; } catch (e) { /* 忽略 */ } }
      try { applyVisibility(); } catch (e) { /* 忽略 */ }
    }
  }

  function readStats() {
    if (!app || !initialized) return null;
    try {
      app.renderer.render(app.stage);
      const gl = app.renderer.gl;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      const w = app.renderer.view.width;
      const h = app.renderer.view.height;
      const buf = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      let visible = 0;
      for (let i = 3; i < buf.length; i += 4) if (buf[i] > 8) visible++;
      return { visible };
    } catch (err) {
      return null;
    }
  }

  /* 自动诊断：返回着色器自检结果（裸 GL 编译日志）与基础状态 */
  function diagnose() {
    const gl = app ? app.renderer.gl : null;
    let caps = null;
    try {
      if (gl) {
        caps = {
          textureUnits: gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS),
          fragVecs: gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_VECTORS),
          vertVecs: gl.getParameter(gl.MAX_VERTEX_UNIFORM_VECTORS),
          webgl2: !!(window.WebGL2RenderingContext && gl instanceof window.WebGL2RenderingContext),
          contextLost: contextLost || !!(gl.isContextLost && gl.isContextLost()),
        };
      }
    } catch (e) { /* 忽略 */ }
    return {
      /* 上下文丢失时编译日志为空、所有 compile 都「失败」，先报真实原因再报日志 */
      shaderLog: (caps && caps.contextLost)
        ? 'WebGL 上下文已丢失（不是着色器语法问题）：请刷新页面'
        : NS.shader.selfCheck(),
      caps,
      textPass: textPassError ? ('失败：' + textPassError.message) : '正常',
      visible: readStats(),
    };
  }

  /* 裁剪画布到非透明内容包围盒，供快照缩略图更聚焦 */
  function cropToContent(canvas) {
    const ctx = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height;
    let data;
    try { data = ctx.getImageData(0, 0, w, h).data; } catch (e) { return canvas; }
    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (data[(y * w + x) * 4 + 3] > 8) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return canvas;
    const pad = 4;
    minX = Math.max(0, minX - pad); minY = Math.max(0, minY - pad);
    maxX = Math.min(w - 1, maxX + pad); maxY = Math.min(h - 1, maxY + pad);
    const cw = maxX - minX + 1, ch = maxY - minY + 1;
    const out = document.createElement('canvas');
    out.width = cw; out.height = ch;
    out.getContext('2d').drawImage(canvas, minX, minY, cw, ch, 0, 0, cw, ch);
    return out;
  }

  /* 捕获当前渲染结果作为快照缩略图（可按 mime 编码，最长边 maxSize）。
   * 快照保存默认走 JPEG 0.82 / 256px：PNG 的 base64 缩略图动辄 100–200KB，
   * 5MB 配额下几条就把 localStorage 写满（spec-02 S9）；JPEG 同尺寸约 1/10。
   * @param {'image/jpeg'|'image/png'|'image/webp'} [mime]
   * @param {number} [quality] 0..1，仅 JPEG/WebP 生效
   * @param {number} [maxSize] 最长边（px）
   * @returns {string|null} dataURL
   */
  function captureThumbnailAs(mime, quality, maxSize) {
    if (!app || !layerRoot) return null;
    const type = mime === 'image/png' || mime === 'image/webp' || mime === 'image/jpeg'
      ? mime : 'image/jpeg';
    const q = typeof quality === 'number' && quality > 0 && quality <= 1 ? quality : 0.82;
    const limit = typeof maxSize === 'number' && maxSize > 0 ? maxSize : 256;
    try {
      const src = app.renderer.extract.canvas(layerRoot);
      const cropped = cropToContent(src);
      const scale = Math.min(1, limit / Math.max(cropped.width, cropped.height, 1));
      const tw = Math.max(1, Math.round(cropped.width * scale));
      const th = Math.max(1, Math.round(cropped.height * scale));
      const c = document.createElement('canvas');
      c.width = tw; c.height = th;
      c.getContext('2d').drawImage(cropped, 0, 0, tw, th);
      /* PNG 忽略 quality 参数（传了也不影响），JPEG/WebP 用 0.82 压到很小 */
      return type === 'image/png' ? c.toDataURL(type) : c.toDataURL(type, q);
    } catch (e) {
      return null;
    }
  }

  /* 兼容旧入口（快照/图层缩略图历史调用方）：默认仍输出透明背景 PNG */
  function captureThumbnail(maxSize) {
    return captureThumbnailAs('image/png', undefined, maxSize || 256);
  }

  /* 光照动画单帧（F5）：把当前图层根渲染到目标 canvas（不编码、不改 state）。
   * target 为空时新建一张。供 anim-export 的 grabFrame 回调使用。 */
  function captureFrame(target) {
    if (!app || !layerRoot) return null;
    try {
      const src = app.renderer.extract.canvas(layerRoot);
      const c = target || document.createElement('canvas');
      if (c.width !== src.width) c.width = src.width;
      if (c.height !== src.height) c.height = src.height;
      const ctx = c.getContext('2d');
      ctx.clearRect(0, 0, c.width, c.height);
      ctx.drawImage(src, 0, 0);
      return c;
    } catch (e) {
      return null;
    }
  }

  /* 边缘抗锯齿宽度（SDF 素）：1.3 屏幕像素折算，限制在 [0.2, 4] 防止极端缩放闪烁。
   * 算式唯一实现在 NS.viewModel.aaFromDensity（导出用同一函数，只是 screenTexels = 导出分辨率）。 */
  function updateAa() {
    if (!sdfInfo || !wrapEl || !app) { aaPx = NS.viewModel.DEFAULTS.aaScreenPx; return; }
    const dpr = app.renderer.view.width / Math.max(1, wrapEl.clientWidth);
    const screenTexels = sdfInfo.res * baseFit * zoom * dpr;
    aaPx = NS.viewModel.aaFromDensity(sdfInfo.res, screenTexels);
    if (onViewChange) onViewChange();
  }

  /* 光照源注入：main 每帧提供 { lightDir, fillDir }，renderer 只读不写 state */
  function setLightProviderImpl(fn) {
    lightProvider = typeof fn === 'function' ? fn : null;
  }

  /**
   * 当前生效的主光方向（renderer 内部 tick 用的同一个来源）。
   * 供 main 在同步文本阴影方向时读取，保证「拖光照 → 文字阴影跟着动」。
   * @returns {number[]|null} [x,y,z]，未注入 provider 时 null
   */
  function currentLightDir() {
    if (!lightProvider) return null;
    try {
      const c = lightProvider();
      return (c && Array.isArray(c.lightDir) && c.lightDir.length === 3) ? c.lightDir.slice() : null;
    } catch (e) { return null; }
  }

  /* uTime 是否对本帧渲染有影响（全息幻彩 / 光照动画）。
   * 未注入时返回 true（保守：每帧写），注入后可按需跳过，显著降低 uniform 重建次数。 */
  function setTimeNeedsProviderImpl(fn) {
    timeNeedsProvider = typeof fn === 'function' ? fn : null;
  }

  /* 当前 uTime 时钟（秒，与 tick 的下发同源：performance.now() − t0）。
   * 导出取「导出瞬间」的同一秒数，全息材质的色相才能和画布一致。 */
  function currentTime() {
    return t0 ? (performance.now() - t0) / 1000 : 0;
  }

  NS.renderer = {
    init, setSdf, setBaseSdf, setBaseInner, clearSdf, fit, zoomBy, updateAa, viewCenter,
    alignPatterns, setPatternItem, setTextRegionLut, setPatternVisible,
    setTextTexture, setTextMatIdTexture, setTextColorLut, setTextVisible, setPreviewAlpha,    readStats, diagnose, captureThumbnail, captureThumbnailAs, captureFrame, screenToSdfUv, setFillMode, setFillCursor,
    setLayerVisibility, extentOf, setLightProvider: setLightProviderImpl, buildFrameCtx, syncFrameUniforms,
    setTimeNeedsProvider: setTimeNeedsProviderImpl,
    frameTargets,
    /* 2026-12-07：请求重绘。空闲跳帧（idle skip）上线后，任何"改 uniform / 换纹理 /
     * 改显隐"的写路径都必须调它，否则画面不会更新。当前 ticker 仍恒跑，
     * 这里主要给 hover 等轻量路径一个语义明确的入口，并在未来接空闲策略。 */
    invalidateRender,
    /* 缩略图加速：帧末快照 + 批量隔离窗口 */
    lastFrameCanvas,
    beginThumbBatch,
    endThumbBatch,
    setLayerAlpha, captureLayerThumbnail, capturePatternThumbnail, probeTextPass,
    isolateLayer, renderLayerToCanvas,
    setPreviewBox, updatePreviewBox, clearPreview, getViewMetrics, getViewUniforms,
    setCameraChangeCallback,
    get patternSlots() { return patternSlots; },
    get app() { return app; },
    get wrapEl() { return wrapEl; },
    get sdfInfo() { return sdfInfo; },
    get previewUniforms() { return previewFilter ? previewFilter.uniforms : previewUniforms; },
    get aaPx() { return aaPx; },
    get sdfVisible() { return !!(patternSlots.some(s => s.sprite.visible) || (baseSprite && baseSprite.visible)); },
    get uniforms() { return (patternSlots[0] && patternSlots[0].filter.uniforms) || uniforms; },
    get baseUniforms() { return baseFilter ? baseFilter.uniforms : baseUniforms; },
    get textUniforms() { return textFilter ? textFilter.uniforms : textUniforms; },
    /* 文本 sprite 的实际状态（诊断用：Badge.debug.textRenderReport 会读它） */
    textSpriteInfo() {
      if (!textSprite) return { exists: false, visible: false, w: 0, h: 0, hasFilter: false };
      return {
        exists: true,
        visible: !!textSprite.visible,
        w: Math.round(textSprite.width || 0),
        h: Math.round(textSprite.height || 0),
        hasFilter: !!(textSprite.filters && textSprite.filters.length),
      };
    },
    set textVisible(v) { setTextVisible(v); },
    get gl() { return app ? app.renderer.gl : null; },
    get previewAlpha() { return previewSprite ? previewSprite.alpha : 1; },
    get contextLost() { return contextLost; },
    get zoom() { return zoom; },
    get pixelSize() { return displaySize(); },
    get layerRoot() { return layerRoot; },
    set onViewChange(fn) { onViewChange = fn; },
    set onPick(fn) { onPick = fn; },
    set onHover(fn) { onHover = fn; },
    set onContextMenu(fn) { onContextMenu = fn; },
    set onLayerDragEnd(fn) { onLayerDragEnd = fn; },
    set onOverlayPointerDown(fn) { onOverlayPointerDown = fn; },
    set onLayerZoom(fn) { onLayerZoom = fn; },
    set onLayerDrag(fn) { onLayerDrag = fn; },
    set extentProvider(fn) { extentProvider = fn; },
    setLightProvider(fn) { lightProvider = typeof fn === 'function' ? fn : null; },
    currentLightDir,
    currentTime,
  };
})();
