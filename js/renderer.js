/*!
 * renderer.js — 实时预览画布（PixiJS v7 + Pixi Filter）
 * - 透明背景 + CSS 棋盘格观察透明区域
 * - 滚轮缩放（光标锚定）、拖拽平移、双击适配
 * - 抗锯齿宽度按屏幕像素换算（uAaPx），保证各缩放下轮廓清晰
 * - uTime 由 ticker 驱动（全息色相滚动）
 * - Filter 只初始化一次，所有参数通过 uniform 动态更新（uViewScale/uViewOffset 实现缩放平移）
 * - 仅正视图：不做侧向几何、不做 3D 旋转预览
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  let wrapEl = null;
  let app = null;
  let sprite = null;
  let filter = null;
  let sdfInfo = null;
  let sdfTexture = null;
  let baseTexture = null;
  let albedoTexture = null;
  let baseFit = 1;
  let zoom = 1;
  let aaPx = 1.3;
  let viewPos = { x: 0, y: 0 };
  let onViewChange = null;
  let t0 = 0;
  let initialized = false;

  /* 全部自定义 uniform 预声明，保证 UniformGroup 同步签名稳定 */
  const uniforms = NS.shader.createUniforms();

  function init(wrap) {
    wrapEl = wrap;
    NS.shader.configurePixi();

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
    uniforms.uSdfTex = PIXI.Texture.WHITE;
    uniforms.uBaseSdfTex = PIXI.Texture.WHITE;
    uniforms.uAlbedoTex = PIXI.Texture.WHITE;
    filter = new PIXI.Filter(
      NS.shader.VERTEX_SRC,
      NS.shader.stripPrecisionLine(NS.shader.readFragmentSrc()),
      uniforms
    );
    filter.resolution = 0; /* 使用当前渲染目标分辨率（预览 dpr / 导出 1） */

    sprite = new PIXI.Sprite(PIXI.Texture.WHITE);
    sprite.position.set(0, 0);
    sprite.filters = [filter];
    sprite.visible = false; /* 首帧 SDF 就绪前不显示，避免白屏闪烁 */
    app.stage.addChild(sprite);

    sizeSprite();
    centre();

    const view = app.view;
    view.style.cursor = 'grab';
    let drag = null;
    view.addEventListener('wheel', onWheel, { passive: false });
    view.addEventListener('pointerdown', e => {
      drag = { x: e.clientX, y: e.clientY };
      try { view.setPointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
      view.style.cursor = 'grabbing';
    });
    view.addEventListener('pointermove', e => {
      if (!drag) return;
      viewPos.x += e.clientX - drag.x;
      viewPos.y += e.clientY - drag.y;
      drag.x = e.clientX; drag.y = e.clientY;
    });
    const endDrag = () => { drag = null; view.style.cursor = 'grab'; };
    view.addEventListener('pointerup', endDrag);
    view.addEventListener('pointercancel', endDrag);
    view.addEventListener('dblclick', () => fit());
    window.addEventListener('resize', onResize);

    t0 = performance.now();
    app.ticker.add(tick);
    initialized = true;
  }

  function onResize() {
    if (!app || !wrapEl) return;
    app.renderer.resize(Math.max(1, wrapEl.clientWidth), Math.max(1, wrapEl.clientHeight));
    sizeSprite();
    centre();
    updateAa();
  }

  function sizeSprite() {
    if (!sprite || !wrapEl) return;
    sprite.width = Math.max(1, wrapEl.clientWidth);
    sprite.height = Math.max(1, wrapEl.clientHeight);
  }

  function tick() {
    if (!app || !filter) return;
    const view = computeView();
    uniforms.uTime = (performance.now() - t0) / 1000;
    uniforms.uAaPx = aaPx;
    uniforms.uViewScale = view.scale;
    uniforms.uViewOffset = view.offset;
  }

  /* 视图变换：SDF 纹理（边长 displaySize）在屏幕上的缩放与居中偏移（CSS 像素 / 屏幕归一化） */
  function computeView() {
    const w = wrapEl ? wrapEl.clientWidth : 1;
    const h = wrapEl ? wrapEl.clientHeight : 1;
    const displaySize = sdfInfo ? sdfInfo.res * baseFit * zoom : 1;
    return {
      scale: [displaySize / w, displaySize / h],
      offset: [(viewPos.x - displaySize / 2) / w, (viewPos.y - displaySize / 2) / h],
    };
  }

  function onWheel(e) {
    e.preventDefault();
    zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0015));
  }

  function viewToLocal(x, y) {
    const scale = (sdfInfo ? sdfInfo.res * baseFit * zoom : 1);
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
    const scale = sdfInfo.res * baseFit * zoom;
    viewPos.x += (after.x - before.x) * scale;
    viewPos.y += (after.y - before.y) * scale;
    if (NS.ui) NS.ui.setZoomLabel(zoom);
  }

  function centre() {
    if (wrapEl) viewPos = { x: wrapEl.clientWidth / 2, y: wrapEl.clientHeight / 2 };
  }

  function setSdf(out, baseOut) {
    sdfInfo = out;
    if (sdfTexture) { sdfTexture.destroy(true); sdfTexture = null; }
    sdfTexture = PIXI.Texture.fromBuffer(out.pixels, out.res, out.res, {
      scaleMode: PIXI.SCALE_MODES.LINEAR,
      mipmap: PIXI.MIPMAP_MODES.ON,   /* 缩小采样时消除细线锯齿（分辨率均为 2 的幂） */
      alphaMode: PIXI.ALPHA_MODES.NPM,
    });
    /* SDF 以独立 sampler 传给滤镜（精灵本身保持纯白贴图），避免预乘 alpha 破坏数据通道 */
    filter.uniforms.uSdfTex = sdfTexture;
    /* 导入图案彩色基色（P0-1）：同样独立 sampler，避免预乘 alpha 破坏边缘颜色 */
    if (albedoTexture) { albedoTexture.destroy(true); albedoTexture = null; }
    if (out.albedo) {
      albedoTexture = PIXI.Texture.fromBuffer(out.albedo, out.res, out.res, {
        scaleMode: PIXI.SCALE_MODES.LINEAR,
        mipmap: PIXI.MIPMAP_MODES.ON,
        alphaMode: PIXI.ALPHA_MODES.NPM,
      });
    }
    filter.uniforms.uAlbedoTex = albedoTexture || PIXI.Texture.WHITE;
    setBaseTexture(baseOut);
    sprite.visible = true;
    zoom = 1;
    fit();
  }

  /* 仅更换底座纹理（底座参数变更 / 仅底座重建）：不重置缩放与取景 */
  function setBaseSdf(baseOut) {
    setBaseTexture(baseOut);
  }

  function setBaseTexture(baseOut) {
    if (baseTexture) { baseTexture.destroy(true); baseTexture = null; }
    if (baseOut) {
      baseTexture = PIXI.Texture.fromBuffer(baseOut.pixels, baseOut.res, baseOut.res, {
        scaleMode: PIXI.SCALE_MODES.LINEAR,
        mipmap: PIXI.MIPMAP_MODES.ON,
        alphaMode: PIXI.ALPHA_MODES.NPM,
      });
    }
    filter.uniforms.uBaseSdfTex = baseTexture || PIXI.Texture.WHITE;
  }

  /* 清空画布（移除图案且底座关闭时隐藏，避免旧纹理残留） */
  function clearSdf() {
    sprite.visible = false;
  }

  function fit() {
    if (!sdfInfo || !wrapEl) return;
    zoom = 1;
    baseFit = Math.min(wrapEl.clientWidth, wrapEl.clientHeight) * 0.86 / sdfInfo.res;
    centre();
    updateAa();
    if (NS.ui) NS.ui.setZoomLabel(zoom);
  }

  function zoomBy(f) {
    if (!sdfInfo || !app) return;
    const rect = app.view.getBoundingClientRect();
    zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, f);
  }

  /* 渲染自检：渲染一帧后读回像素，统计可见像素数（alpha > 8） */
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
    return { shaderLog: NS.shader.selfCheck() };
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

  /* 捕获当前渲染结果作为快照缩略图（透明背景 PNG data URL，最长边 maxSize） */
  function captureThumbnail(maxSize) {
    if (!app || !sprite || !sprite.visible) return null;
    try {
      const src = app.renderer.extract.canvas(sprite);
      const cropped = cropToContent(src);
      const scale = Math.min(1, maxSize / Math.max(cropped.width, cropped.height, 1));
      const tw = Math.max(1, Math.round(cropped.width * scale));
      const th = Math.max(1, Math.round(cropped.height * scale));
      const c = document.createElement('canvas');
      c.width = tw; c.height = th;
      c.getContext('2d').drawImage(cropped, 0, 0, tw, th);
      return c.toDataURL('image/png');
    } catch (e) {
      return null;
    }
  }

  /* 边缘抗锯齿宽度（SDF 像素）：1.3 屏幕像素折算，限制在 [0.2, 4] 防止极端缩放闪烁 */
  function updateAa() {
    if (!sdfInfo || !wrapEl || !app) { aaPx = 1.3; return; }
    const dpr = app.renderer.view.width / Math.max(1, wrapEl.clientWidth);
    const screenTexels = sdfInfo.res * baseFit * zoom * dpr;
    aaPx = Math.min(4, Math.max(0.2, (1.3 * sdfInfo.res) / Math.max(1, screenTexels)));
    if (onViewChange) onViewChange();
  }

  NS.renderer = {
    init, setSdf, setBaseSdf, clearSdf, fit, zoomBy, updateAa, readStats, diagnose, captureThumbnail,
    get aaPx() { return aaPx; },
    get sdfVisible() { return !!(sprite && sprite.visible); },
    get uniforms() { return filter ? filter.uniforms : uniforms; },
    get gl() { return app ? app.renderer.gl : null; },
    get zoom() { return zoom; },
    set onViewChange(fn) { onViewChange = fn; },
  };
})();
