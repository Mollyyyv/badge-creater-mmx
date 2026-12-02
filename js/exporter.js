/*!
 * exporter.js — 透明 PNG 导出模块（PixiJS v7）
 * 流程：按导出分辨率重新生成高分辨率 SDF（带进度）→
 *       离屏 PixiJS Renderer + 复用的 Filter（只初始化一次）单帧渲染着色 →
 *       提取像素 → 2048×2048 透明 PNG 下载（仅正视图）
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  let exportRenderer = null;
  let exportRoot = null;
  let exportPatternSlots = [];  // 图案导出 sprite 池
  let exportBaseSprite = null;   // 底板层
  let exportBaseFilter = null;
  let exportTextFilter = null;   // 文本层 Pass（uPass = 2）
  let exportTextSprite = null;
  let exportTextTexture = null;
  let exportTextColorTexture = null;
  let exportBaseTexture = null;
  /* 文本 Pass 共享的材质 LUT（材质预设行全局，区域高度行取首图案） */
  let exportRegionLutTexture = null;

  function downloadBlob(blob, name) {
    const a = document.createElement('a');
    const url = URL.createObjectURL(blob);
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  }

  /* file:// 下 Chrome 会拦截 a.download；给用户一个可操作的兜底面板。 */
  function showExportFallback(blob, name) {
    const old = document.getElementById('export-fallback');
    if (old) old.remove();
    const url = URL.createObjectURL(blob);
    const wrap = document.createElement('div');
    wrap.id = 'export-fallback';
    wrap.className = 'export-fallback-backdrop';
    wrap.innerHTML = '<div class="export-fallback-card" role="dialog" aria-modal="true" aria-label="导出保存">' +
      '<h3>浏览器阻止了自动下载</h3>' +
      '<p>当前是 <code>file://</code> 本地打开，Chrome 会拦截自动下载。请用下面任一方式保存图片：</p>' +
      '<img class="export-fallback-img" alt="导出预览">' +
      '<div class="export-fallback-actions">' +
      '<button type="button" data-act="tab">在新标签页打开</button>' +
      '<button type="button" data-act="copy">复制图片</button>' +
      '<button type="button" data-act="share">系统分享</button>' +
      '<button type="button" data-act="download">仍尝试下载</button>' +
      '<button type="button" data-act="close">关闭</button>' +
      '</div>' +
      '<small>也可用本地静态服务器打开（例如在项目目录运行 <code>python -m http.server</code>）。</small>' +
      '</div>';
    wrap.querySelector('img').src = url;
    document.body.appendChild(wrap);
    const close = () => { try { URL.revokeObjectURL(url); } catch (e) {} wrap.remove(); };
    wrap.addEventListener('click', e => {
      if (e.target === wrap) close();
      const act = e.target.closest('[data-act]');
      if (!act) return;
      const a = act.dataset.act;
      if (a === 'close') close();
      else if (a === 'tab') window.open(url, '_blank', 'noopener');
      else if (a === 'download') downloadBlob(blob, name);
      else if (a === 'share') {
        const file = new File([blob], name, { type: blob.type || 'image/png' });
        if (navigator.share && (!navigator.canShare || navigator.canShare({ files: [file] }))) {
          navigator.share({ files: [file], title: name }).catch(err => {
            if (err && err.name !== 'AbortError') NS.ui.toast('分享失败：' + err.message, true);
          });
        } else {
          NS.ui.toast('当前浏览器不支持系统分享，请用新标签/下载', true);
        }
      }
      else if (a === 'copy') {
        if (navigator.clipboard && window.ClipboardItem) {
          navigator.clipboard.write([new ClipboardItem({ [blob.type || 'image/png']: blob })])
            .then(() => NS.ui.toast('PNG 已复制到剪贴板'))
            .catch(err => NS.ui.toast('复制失败：' + err.message, true));
        } else {
          NS.ui.toast('当前浏览器不支持复制图片，请用新标签页保存', true);
        }
      }
    });
  }

  async function saveBlob(blob, name, handle) {
    if (handle) {
      try {
        const w = await handle.createWritable();
        await w.write(blob);
        await w.close();
        return { ok: true, method: 'picker' };
      } catch (e) {
        /* 写入失败继续走兜底 */
      }
    }
    if (location.protocol === 'file:') {
      showExportFallback(blob, name);
      return { ok: true, method: 'tab' };
    }
    downloadBlob(blob, name);
    return { ok: true, method: 'download' };
  }

  /* 离屏渲染器 / Filter / Sprite 只创建一次（约束：禁止频繁新建 Filter 实例） */
  function ensureExportRenderer() {
    if (exportRenderer) return;
    NS.shader.configurePixi();
    exportRenderer = new PIXI.Renderer({
      width: 64,
      height: 64,
      backgroundAlpha: 0,
      premultipliedAlpha: false,
      antialias: true,
      resolution: 1,
    });
    /* 三 Pass：底板 + 图案（池）+ 文本，与预览同一份着色器（uPass 分流） */
    const patternUniforms = NS.shader.createUniforms();
    const baseUniforms = NS.shader.createUniforms();
    const textUniforms = NS.shader.createUniforms();
    patternUniforms.uPass = 1;
    baseUniforms.uPass = 0;
    textUniforms.uPass = 2;
    [patternUniforms, baseUniforms, textUniforms].forEach(u => {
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
    exportBaseFilter = new PIXI.Filter(NS.shader.VERTEX_SRC, frag, baseUniforms);
    exportBaseFilter.resolution = 0;
    exportTextFilter = new PIXI.Filter(NS.shader.VERTEX_SRC, frag, textUniforms);
    exportTextFilter.resolution = 0;

    exportBaseSprite = new PIXI.Sprite(PIXI.Texture.WHITE);
    exportBaseSprite.position.set(0, 0);
    exportBaseSprite.filters = [exportBaseFilter];

    exportTextSprite = new PIXI.Sprite(PIXI.Texture.WHITE);
    exportTextSprite.position.set(0, 0);
    exportTextSprite.filters = [exportTextFilter];
    exportTextSprite.visible = false;

    exportRoot = new PIXI.Container();
    exportRoot.addChild(exportBaseSprite);
    exportRoot.addChild(exportTextSprite);
  }

  /* ---------- 图案导出 sprite 池（多图案合成） ---------- */
  function createExportPatternSlot() {
    const u = NS.shader.createUniforms();
    u.uPass = 1;
    [u.uSdfTex, u.uBaseSdfTex, u.uBaseInnerTex, u.uAlbedoTex, u.uPaintTex, u.uIdTex, u.uRegionColorTex, u.uRegionLut, u.uTextTex].forEach(k => { u[k] = PIXI.Texture.WHITE; });
    const f = new PIXI.Filter(NS.shader.VERTEX_SRC, NS.shader.stripPrecisionLine(NS.shader.readFragmentSrc()), u);
    f.resolution = 0;
    const s = new PIXI.Sprite(PIXI.Texture.WHITE);
    s.position.set(0, 0);
    s.filters = [f];
    return { sprite: s, filter: f, uniforms: u };
  }
  function alignExportPatterns(n) {
    n = Math.max(0, Math.floor(Number(n) || 0));
    while (exportPatternSlots.length < n) {
      const slot = createExportPatternSlot();
      exportPatternSlots.push(slot);
      exportRoot.addChild(slot.sprite); // 先加到底部，随后重排
    }
    while (exportPatternSlots.length > n) {
      const slot = exportPatternSlots.pop();
      exportRoot.removeChild(slot.sprite);
      try { slot.sprite.destroy(true); } catch (e) { /* 忽略 */ }
    }
    // 排序：base → pattern[0..n-1] → text
    if (typeof exportRoot.setChildIndex === 'function') {
      if (exportRoot.getChildIndex(exportBaseSprite) !== 0) exportRoot.setChildIndex(exportBaseSprite, 0);
      for (let i = 0; i < exportPatternSlots.length; i++) exportRoot.setChildIndex(exportPatternSlots[i].sprite, 1 + i);
      const ti = exportRoot.getChildIndex(exportTextSprite);
      if (ti !== 1 + exportPatternSlots.length) exportRoot.setChildIndex(exportTextSprite, 1 + exportPatternSlots.length);
    }
  }
  function setExportPatternItem(i, tex) {
    const slot = exportPatternSlots[i]; if (!slot) return;
    const sdf = (tex && tex.sdf) || null;
    const f = slot.filter.uniforms;
    f.uSdfTex = sdf && sdf.pixels ? PIXI.Texture.fromBuffer(sdf.pixels, sdf.res, sdf.res, { scaleMode: PIXI.SCALE_MODES.LINEAR, mipmap: PIXI.MIPMAP_MODES.ON, alphaMode: PIXI.ALPHA_MODES.NPM }) : PIXI.Texture.WHITE;
    f.uAlbedoTex = (sdf && sdf.albedo) ? PIXI.Texture.fromBuffer(sdf.albedo, sdf.res, sdf.res, { scaleMode: PIXI.SCALE_MODES.LINEAR, mipmap: PIXI.MIPMAP_MODES.ON, alphaMode: PIXI.ALPHA_MODES.NPM }) : PIXI.Texture.WHITE;
    f.uPaintTex = (tex && tex.paint && tex.paint.pixels) ? PIXI.Texture.fromBuffer(tex.paint.pixels, tex.paint.res, tex.paint.res, { scaleMode: PIXI.SCALE_MODES.LINEAR, mipmap: PIXI.MIPMAP_MODES.ON, alphaMode: PIXI.ALPHA_MODES.NPM }) : PIXI.Texture.WHITE;
    f.uIdTex = (tex && tex.idOut && tex.idOut.pixels) ? PIXI.Texture.fromBuffer(tex.idOut.pixels, tex.idOut.res, tex.idOut.res, { scaleMode: PIXI.SCALE_MODES.NEAREST, mipmap: PIXI.MIPMAP_MODES.OFF, alphaMode: PIXI.ALPHA_MODES.NPM }) : PIXI.Texture.WHITE;
    f.uRegionColorTex = (tex && tex.colorOut && tex.colorOut.pixels) ? PIXI.Texture.fromBuffer(tex.colorOut.pixels, tex.colorOut.res, tex.colorOut.res, { scaleMode: PIXI.SCALE_MODES.NEAREST, mipmap: PIXI.MIPMAP_MODES.OFF, alphaMode: PIXI.ALPHA_MODES.NPM }) : PIXI.Texture.WHITE;
    f.uRegionLut = (tex && tex.lutOut && tex.lutOut.pixels) ? PIXI.Texture.fromBuffer(tex.lutOut.pixels, tex.lutOut.res, tex.lutOut.height, { scaleMode: PIXI.SCALE_MODES.NEAREST, mipmap: PIXI.MIPMAP_MODES.OFF, alphaMode: PIXI.ALPHA_MODES.NPM }) : PIXI.Texture.WHITE;
    if (sdf) f.uSdfSize = sdf.res;
  }

  /* P0-7 导出归一：按 alpha 包围盒裁切 → 6% 对称留白重排；alpha<8 像素清理。
   * 返回新的 RGBA 数组（res×res×4），保证四边留白一致、无黑边/贴边。 */
  function normalizeExport(pixels, res) {
    let minX = res, minY = res, maxX = -1, maxY = -1;
    for (let y = 0; y < res; y++) {
      for (let x = 0; x < res; x++) {
        if (pixels[(y * res + x) * 4 + 3] > 8) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return pixels; // 全透明：保持原样

    const cw = maxX - minX + 1;
    const ch = maxY - minY + 1;
    const pad = 0.06;
    const scale = Math.min((res * (1 - 2 * pad)) / cw, (res * (1 - 2 * pad)) / ch);
    const dw = Math.max(1, Math.round(cw * scale));
    const dh = Math.max(1, Math.round(ch * scale));
    const ox = Math.round((res - dw) / 2);
    const oy = Math.round((res - dh) / 2);

    const src = document.createElement('canvas');
    src.width = cw; src.height = ch;
    const sctx = src.getContext('2d');
    const simg = sctx.createImageData(cw, ch);
    for (let y = 0; y < ch; y++) {
      const sy = minY + y;
      for (let x = 0; x < cw; x++) {
        const si = (sy * res + (minX + x)) * 4;
        const di = (y * cw + x) * 4;
        simg.data[di] = pixels[si];
        simg.data[di + 1] = pixels[si + 1];
        simg.data[di + 2] = pixels[si + 2];
        simg.data[di + 3] = pixels[si + 3];
      }
    }
    sctx.putImageData(simg, 0, 0);

    const outCanvas = document.createElement('canvas');
    outCanvas.width = res; outCanvas.height = res;
    const octx = outCanvas.getContext('2d');
    octx.clearRect(0, 0, res, res);
    octx.imageSmoothingEnabled = true;
    octx.imageSmoothingQuality = 'high';
    octx.drawImage(src, 0, 0, cw, ch, ox, oy, dw, dh);
    return octx.getImageData(0, 0, res, res).data;
  }

  async function renderCanvasBlob(canvas, config) {
    let src = canvas;
    if (config.background === 'white') {
      const bg = document.createElement('canvas');
      bg.width = canvas.width; bg.height = canvas.height;
      const c = bg.getContext('2d');
      c.fillStyle = '#ffffff';
      c.fillRect(0, 0, bg.width, bg.height);
      c.drawImage(canvas, 0, 0);
      src = bg;
    }
    const mime = 'image/' + (config.format === 'jpeg' ? 'jpeg' : config.format);
    const blob = await new Promise((resolve, reject) => {
      src.toBlob(b => (b ? resolve(b) : reject(new Error('图片编码失败'))), mime, config.quality);
    });
    return { blob, name: config.filename };
  }

  async function exportPng(state, input, opts) {
    if (state.exporting) return;
    const config = NS.exportConfig
      ? NS.exportConfig.normalizeExportConfig(input)
      : { format: 'png', size: state.exportRes || 2048, quality: 1, background: 'transparent', filename: `徽章-${state.exportRes || 2048}px.png` };
    state.exporting = true;
    const res = config.size;
    state.exportRes = res;
    const name = config.filename;
    let saveHandle = null;
    /* Picker 必须在用户点击的同一手势里打开，否则会被浏览器拒绝 */
    if (window.showSaveFilePicker && location.protocol !== 'file:') {
      try {
        const mime = 'image/' + (config.format === 'jpeg' ? 'jpeg' : config.format);
        saveHandle = await window.showSaveFilePicker({
          suggestedName: name,
          types: [{ description: '图片', accept: { [mime]: ['.' + (config.format === 'jpeg' ? 'jpg' : config.format)] } }],
        });
      } catch (e) {
        if (e && e.name === 'AbortError') {
          state.exporting = false;
          NS.ui.setExporting(false);
          NS.ui.setStatus('导出已取消');
          return;
        }
        saveHandle = null;
      }
    }
    NS.ui.setExporting(true);
    try {
      ensureExportRenderer();

      /* 无图案且底座关闭：无可导出内容（图案栈：任一可见图案即可导出） */
      const hasVisiblePattern = (state.patternItems || []).some(p => p && p.visible !== false);
      if (!hasVisiblePattern && !state.base.enabled && !(state.textLayers && state.textLayers.some(l => l.visible !== false && (l.content || '').trim()))) {
        NS.ui.toast('无图案可导出（请上传图案或启用底座）', true);
        NS.ui.setStatus('导出取消：无图案可导出');
        return;
      }

      /* 导出跟随图层显隐：明确提示用户（所见即所得） */
      NS.ui.setStatus('导出：按当前图层显隐输出（所见即所得），请检查图层状态…');

      /* 1. 高分辨率 SDF（描边模式走中心线距离场，输出契约与 solid 完全同构） */
      NS.ui.setStatus(`导出：生成 ${res}² 距离场…`);
      NS.ui.setProgress(0.02, 'SDF');
      /* 1. 逐项生成高分辨率 SDF（可见图案） */
      const items = (state.patternItems || []).filter(p => p.visible !== false);
      const sdfs = [];
      const fitOpts = state.base.enabled ? { baseRadiusScale: 1 } : null;
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        const sdf = it.effectiveMode === 'stroke'
          ? await NS.strokeSdf.generate(it.parsed, res,
            p => NS.ui.setProgress(0.05 + ((i + p) / Math.max(1, items.length)) * 0.70, 'SDF'), fitOpts)
          : await NS.sdf.generate(it.parsed, it.geom, res,
            p => NS.ui.setProgress(0.05 + ((i + p) / Math.max(1, items.length)) * 0.70, 'SDF'), fitOpts);
        sdfs.push(sdf);
      }
      const out = sdfs[0] || NS.baseSdf.blankShape(res);

      /* 1.5 底座 SDF（固定规范半径，图层大小由 baseTransform.scale 的 UV 变换实现） */
      let baseOut = null;
      if (state.base.enabled) {
        NS.ui.setStatus('导出：生成底座距离场…');
        baseOut = await NS.baseSdf.generate(out, res, { ...state.base, radiusScale: 1, clampToTexture: true },
          p => NS.ui.setProgress(0.75 + p * 0.10, '底座'));
      }

      /* 2. 上传各图案纹理 + 底座双 sampler */
      NS.ui.setStatus(`导出：渲染着色（${res}²）…`);
      NS.ui.setProgress(0.85, '渲染');
      await new Promise(r => setTimeout(r, 30));

      if (exportBaseTexture) { exportBaseTexture.destroy(true); exportBaseTexture = null; }
      if (baseOut) {
        exportBaseTexture = PIXI.Texture.fromBuffer(baseOut.pixels, baseOut.res, baseOut.res, {
          scaleMode: PIXI.SCALE_MODES.LINEAR, mipmap: PIXI.MIPMAP_MODES.ON, alphaMode: PIXI.ALPHA_MODES.NPM,
        });
      }
      const baseTex = exportBaseTexture || PIXI.Texture.WHITE;
      exportBaseFilter.uniforms.uBaseSdfTex = baseTex;

      alignExportPatterns(items.length);
      /* 作用域解析：opts.resolveItem(item) 由 main 注入（返回 {mat, tex, matPriority}）。
       * 缺省时回落 state 全局，兼容旧调用与未被预览覆盖的路径。 */
      const resolve = (it) => (opts && typeof opts.resolveItem === 'function')
        ? (opts.resolveItem(it) || {})
        : { mat: state.mat, tex: state.tex, matPriority: state.matPriority };
      const colorizeOf = (it) => (opts && typeof opts.colorizeMatOf === 'function')
        ? opts.colorizeMatOf(it) : null;
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        const rr = resolve(it);
        setExportPatternItem(i, {
          sdf: sdfs[i],
          paint: (it.fill && it.fill.on) ? NS.regionFill.rasterizePaint(it.region, it.fill.fills) : null,
          idOut: it.regionGraph ? NS.regionize.idPixels(it.regionGraph) : null,
          colorOut: it.regionGraph ? NS.regionize.colorOverridePixels(it.regionGraph) : null,
          /* 槽 7 = 该图案 effective 材质；槽 8 = 自动配色跟随材质 */
          lutOut: NS.regionize.regionLutPixels(it.regionGraph, rr.mat || state.mat, colorizeOf(it)),
        });
        exportPatternSlots[i].filter.uniforms.uBaseSdfTex = baseTex;
      }
      /* 文本 Pass 的材质 LUT（材质预设行全局，区域高度行取首图案） */
      if (exportRegionLutTexture) { exportRegionLutTexture.destroy(true); exportRegionLutTexture = null; }
      const lutOut = NS.regionize.regionLutPixels(items[0] && items[0].regionGraph, state.mat);
      exportRegionLutTexture = PIXI.Texture.fromBuffer(lutOut.pixels, lutOut.res, lutOut.height, { scaleMode: PIXI.SCALE_MODES.NEAREST, mipmap: PIXI.MIPMAP_MODES.OFF, alphaMode: PIXI.ALPHA_MODES.NPM });
      if (exportTextFilter) exportTextFilter.uniforms.uRegionLut = exportRegionLutTexture;

      /* 文本层：导出侧独立重烘（与预览同一套 text-layers / text-bake 代码，保证所见即所得），
       * 再合成成**一张** RGBA（R=遮罩/G=材质槽/B=高度/A=有无），与预览的 atlas 同构。
       * S5-1：高分辨率导出时按 4096 重烘再降采样到导出密度，避免文字边缘/法线发虚（R6 兜底见下）。 */
      if (exportTextTexture) { exportTextTexture.destroy(true); exportTextTexture = null; }
      if (exportTextColorTexture) { exportTextColorTexture.destroy(true); exportTextColorTexture = null; }
      const maxTex = (() => {
        try {
          const gl = exportRenderer.renderer ? exportRenderer.renderer.gl : exportRenderer.gl;
          return (gl && gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 4096;
        } catch (e) { return 4096; }
      })();
      /* 文本图集分辨率与预览走同一套策略（2026-12-03 抗栅格化）：
       * 导出 res 就是「每 UV 多少像素」的目标密度，故 viewDensity = res / 2048。
       * 结果仍受 MAX_TEXTURE_SIZE 与 4096 硬上限约束。 */
      const boxes = (state.textLayers || []).flatMap(l => (l && l.boxes) || []);
      const resolveRes = NS.textAtlas && NS.textAtlas.resolveTextAtlasRes;
      const textRes = resolveRes
        ? resolveRes(boxes, maxTex, { viewDensity: res / 2048, dpr: 1 })
        : ((res >= 2048 && maxTex >= 4096) ? 4096 : res);
      const boxBaked = {};
      const textLayers = (state.textLayers || []).filter(l => l && l.visible !== false);
      for (const l of textLayers) {
        NS.ui.setStatus(`导出：烘焙文本层「${l.name || l.id}」…`);
        for (const b of (l.boxes || [])) {
          if (!b || b.visible === false) continue;
          try {
            const hi = NS.textBake.bakeBox(b, textRes, textRes);
            const target = NS.textBake.boxSize(b, textRes, textRes);
            boxBaked[l.id + ':' + b.id] = (textRes === res)
              ? hi
              : NS.textBake.downsampleBitmap(hi, target.w, target.h);
          } catch (err) { console.warn('[导出] 文本框烘焙失败：', err); }
        }
      }
      const atlas = NS.textBake.compositeAtlas(state.textLayers, boxBaked, res);
      const textSlots = NS.shader.syncTextLayers(exportTextFilter.uniforms, state.textLayers);
      if (atlas.count > 0) {
        exportTextTexture = PIXI.Texture.fromBuffer(atlas.pixels, atlas.res, atlas.res, {
          scaleMode: PIXI.SCALE_MODES.LINEAR,
          mipmap: PIXI.MIPMAP_MODES.OFF,
          alphaMode: PIXI.ALPHA_MODES.NPM,
        });
        if (atlas.color && atlas.color.pixels) {
          exportTextColorTexture = PIXI.Texture.fromBuffer(atlas.color.pixels, atlas.color.res, atlas.color.res, {
            scaleMode: PIXI.SCALE_MODES.LINEAR,
            mipmap: PIXI.MIPMAP_MODES.OFF,
            alphaMode: PIXI.ALPHA_MODES.NPM,
          });
        }
      }
      exportTextFilter.uniforms.uTextTex = exportTextTexture || PIXI.Texture.WHITE;
      exportTextFilter.uniforms.uTextTexSize = atlas.res || textRes;
      exportTextFilter.uniforms.uAlbedoTex = exportTextColorTexture || PIXI.Texture.WHITE;
      exportTextFilter.uniforms.uTextColorOn = exportTextColorTexture ? 1 : 0;
      exportTextFilter.uniforms.uBaseInnerTex = baseOut && baseOut.inner
        ? PIXI.Texture.fromBuffer(baseOut.inner.pixels, baseOut.res, baseOut.res, {
          scaleMode: PIXI.SCALE_MODES.LINEAR, alphaMode: PIXI.ALPHA_MODES.NPM,
        })
        : PIXI.Texture.WHITE;
      const baseInnerTex = exportTextFilter.uniforms.uBaseInnerTex;
      for (const s of exportPatternSlots) s.filter.uniforms.uBaseInnerTex = baseInnerTex;

      [exportBaseSprite, exportTextSprite].forEach(s => { s.width = res; s.height = res; });
      for (const s of exportPatternSlots) { s.sprite.width = res; s.sprite.height = res; }
      /* 图层显隐跟随（所见即所得） */
      for (let i = 0; i < exportPatternSlots.length; i++) exportPatternSlots[i].sprite.visible = items[i].visible !== false;
      exportBaseSprite.visible = !!state.base.enabled && state.baseVisible !== false;
      exportTextSprite.visible = state.textVisible !== false && textSlots.length > 0;
      exportRenderer.resize(res, res);

      for (let i = 0; i < items.length; i++) {
        /* 与预览同一口径：图案层整体变换 × 单项变换 合成后下发
         * （main 注入 worldTransform；缺省时退回单项 transform，兼容旧调用） */
        const wt = (opts && typeof opts.worldTransform === 'function')
          ? opts.worldTransform(items[i])
          : items[i].transform;
        const world = Object.assign({}, items[i], { transform: wt || items[i].transform });
        /* 材质 / 纹路 / 材质优先：与预览 syncPatterns 传完全相同的三元组 */
        const rr = resolve(items[i]);
        NS.shader.syncUniforms(exportPatternSlots[i].filter.uniforms, state, sdfs[i], {
          aaPx: 1.3, time: 1.0, base: baseOut, item: world,
          mat: rr.mat || state.mat, tex: rr.tex || state.tex, matPriority: rr.matPriority,
        });
        /* 导出一致性（Task 9）：强制清除选中/悬浮描边 */
        exportPatternSlots[i].filter.uniforms.uSelectedId = 0;
        exportPatternSlots[i].filter.uniforms.uHoverId = 0;
      }
      NS.shader.syncUniforms(exportBaseFilter.uniforms, state, out, { aaPx: 1.3, time: 1.0, base: baseOut });
      NS.shader.syncUniforms(exportTextFilter.uniforms, state, out, { aaPx: 1.3, time: 1.0, base: baseOut });
      NS.shader.syncTextLayers(exportTextFilter.uniforms, state.textLayers);
      /* 文本 Pass 的材质标量 + 文本阴影（单层灰色复制偏移）：镜像 js/main.js#syncTextPass，
       * 否则导出文本 Pass 只吃 createUniforms 默认值，阴影/材质与预览不一致。 */
      NS.shader.textMatUniforms(exportTextFilter.uniforms, {
        res: textRes,
        matOn: state.textMatOn !== false,
      });
      {
        const sp = NS.textShadow.params(state.textShadow);
        exportTextFilter.uniforms.uTextShadowOn = sp.on ? 1 : 0;
        exportTextFilter.uniforms.uTextShadowMaxDist = sp.maxDistPx;
        exportTextFilter.uniforms.uTextShadowAlpha = sp.alpha;
        exportTextFilter.uniforms.uTextShadowColor = sp.color;
        exportTextFilter.uniforms.uTextShadowOffset = sp.offsetUv;
      }
      exportTextFilter.uniforms.uSelectedId = 0;
      exportTextFilter.uniforms.uHoverId = 0;

      /* 导出相机：覆盖图案 + 底板 + 文本的联合包围盒（S1-4：文字不再被 res² 画布提前切掉；
       * 图层缩放后不被裁切；normalize 再裁边留白）。extentOf 由 main 注入，缺省回退旧口径。 */
      const extFn = (opts && typeof opts.extentOf === 'function') ? opts.extentOf : null;
      let ext;
      if (extFn) {
        ext = extFn(baseOut);
      } else {
        const wt0 = (items[0] && opts && typeof opts.worldTransform === 'function')
          ? opts.worldTransform(items[0]) : (items[0] && items[0].transform);
        ext = NS.renderer.extentOf(wt0 || { x: 0, y: 0, scale: 1, rotation: 0 }, 0.5);
        if (baseOut) {
          const r = Math.max(0.05, baseOut.badgeRadiusPx / baseOut.res);
          const e2 = NS.renderer.extentOf(state.baseTransform, r);
          ext = [
            Math.min(ext[0], e2[0]), Math.min(ext[1], e2[1]),
            Math.max(ext[2], e2[2]), Math.max(ext[3], e2[3]),
          ];
        }
      }
      const span = Math.max(ext[2] - ext[0], ext[3] - ext[1]) * 1.04;
      const ccx = (ext[0] + ext[2]) / 2, ccy = (ext[1] + ext[3]) / 2;
      /* 帧级 uniform 走同一单点（S2-3）：导出相机 + 光照 + 时间，与预览同一函数 */
      const rawDir = NS.lighting.lightDirFromPointer(state.light.px, state.light.py);
      const dlen = Math.hypot(rawDir[0], rawDir[1], rawDir[2]) || 1;
      const dir = [rawDir[0] / dlen, rawDir[1] / dlen, rawDir[2] / dlen];
      const frameCtx = {
        lightDir: dir,
        fillDir: NS.lighting.fillDirFrom(dir),
        time: 1.0,
        aaPx: 1.3,
        viewScale: [1 / span, 1 / span],
        viewOffset: [0.5 - ccx / span, 0.5 - ccy / span],
      };
      const allUniforms = [exportBaseFilter.uniforms, exportTextFilter.uniforms];
      for (const s of exportPatternSlots) allUniforms.push(s.filter.uniforms);
      allUniforms.forEach(u => {
        NS.shader.frameUniforms(u, frameCtx);
      });

      /* 3. 渲染到离屏纹理并提取像素（渲染目标按 NPM 直通，输出直通 alpha） */
      const rt = PIXI.RenderTexture.create({ width: res, height: res, resolution: 1 });
      exportRenderer.render(exportRoot, { renderTexture: rt, clear: true });
      rt.baseTexture.alphaMode = PIXI.ALPHA_MODES.NPM;
      const pixels = exportRenderer.extract.pixels(rt);
      rt.destroy(true);

      /* 滤镜输出为预乘 alpha；PNG/ImageData 使用直通 alpha → 反预乘，避免边缘发暗 */
      for (let i = 0; i < pixels.length; i += 4) {
        const a = pixels[i + 3];
        if (a > 0 && a < 255) {
          const k = 255 / a;
          pixels[i] = Math.min(255, Math.round(pixels[i] * k));
          pixels[i + 1] = Math.min(255, Math.round(pixels[i + 1] * k));
          pixels[i + 2] = Math.min(255, Math.round(pixels[i + 2] * k));
        }
      }
      /* alpha<8 残留清理（去噪/去黑边） */
      for (let i = 3; i < pixels.length; i += 4) {
        if (pixels[i] < 8) { pixels[i - 3] = pixels[i - 2] = pixels[i - 1] = 0; pixels[i] = 0; }
      }

      /* 4. 归一：alpha 包围盒裁切 + 6% 对称留白（P0-7） */
      const normalized = normalizeExport(pixels, res);

      /* 5. 编码（PNG/JPEG/WebP）+ 下载 */
      NS.ui.setProgress(0.94, '编码');
      const canvas = document.createElement('canvas');
      canvas.width = res;
      canvas.height = res;
      const ctx = canvas.getContext('2d');
      const imgData = ctx.createImageData(res, res);
      imgData.data.set(normalized);
      ctx.putImageData(imgData, 0, 0);

      const encoded = await renderCanvasBlob(canvas, config);
      const saved = await saveBlob(encoded.blob, encoded.name, saveHandle);
      NS.ui.setProgress(1, '完成');
      const fmtLabel = config.format.toUpperCase();
      if (saved.method === 'tab') {
        NS.ui.setStatus(`已生成 ${fmtLabel}：浏览器拦截自动下载，请在新标签/复制中保存`);
        NS.ui.toast(`已生成 ${fmtLabel}：请用弹窗中的“新标签页打开”保存`);
      } else {
        NS.ui.setStatus(`已导出 ${encoded.name}（${saved.method === 'picker' ? '已保存' : fmtLabel}）`);
        NS.ui.toast(`已导出 ${res}×${res} ${fmtLabel}`);
      }
    } catch (err) {
      NS.ui.toast('导出失败：' + err.message, true);
      NS.ui.setStatus('导出失败');
    } finally {
      NS.ui.setExporting(false);
      state.exporting = false;
      NS.ui.setProgress(null);
    }
  }

  NS.exporter = { exportPng };
})();
