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
  /* 每像素材质索引图 + 特征色表（256×1）：文本片元的两个必绑纹理，缺任一个字面就退化成纯色 */
  let exportTextMatIdTexture = null;
  let exportColorLutTexture = null;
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
    /* 三 Pass：底板（uPass 0）+ 图案池（uPass 1）+ 文本（独立文本片元） */
    const patternUniforms = NS.shader.createUniforms();
    const baseUniforms = NS.shader.createUniforms();
    /* 文本 Pass 的 uniform **必须**用 createTextUniforms()：它声明的是文本片元的全部 uniform
     * （uTextColorTex/uTextMatIdTex/uColorLut/uTextDistUv/…）。旧版错误地复用 createUniforms()，
     * 那套是图案片元的声明，文本片元需要的键全部缺失 → 导出文本层参数一律为默认值。 */
    const textUniforms = NS.shader.createTextUniforms();
    patternUniforms.uPass = 1;
    baseUniforms.uPass = 0;
    [patternUniforms, baseUniforms].forEach(u => {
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
    /* 文本片元的纹理占位（与 renderer.init 同款） */
    textUniforms.uTextTex = PIXI.Texture.WHITE;
    textUniforms.uTextColorTex = PIXI.Texture.WHITE;
    textUniforms.uTextMatIdTex = PIXI.Texture.WHITE;
    textUniforms.uColorLut = PIXI.Texture.WHITE;
    const frag = NS.shader.stripPrecisionLine(NS.shader.readFragmentSrc());
    /* 文本 Pass 必须用**独立文本片元**（与预览 renderer 一致）。
     * 历史 bug：这里曾错用图案片元 `frag`（uPass=2 在图案片元里没有分支），
     * 导出结果是「用图案 SDF 的整套光照去画文本层」——画出一层带浮雕与边缘高光的实心形状，
     * 并且因为采样 uSdfTex（图案场）而在文本框范围内输出不透明像素，整张导出图看起来像被方形裁掉。
     * 预览之所以正常，是因为 preview/renderer 用的是 readTextFragmentSrc()。 */
    let textFrag = null;
    try {
      textFrag = NS.shader.stripPrecisionLine(NS.shader.readTextFragmentSrc());
    } catch (e) {
      console.warn('[导出] 文本片元缺失，文本层将不参与导出：', e);
    }
    exportBaseFilter = new PIXI.Filter(NS.shader.VERTEX_SRC, frag, baseUniforms);
    exportBaseFilter.resolution = 0;
    if (textFrag) {
      exportTextFilter = new PIXI.Filter(NS.shader.VERTEX_SRC, textFrag, textUniforms);
      exportTextFilter.resolution = 0;
    }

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

  /* range='crop' 的像素层处理：把 alpha 包围盒**只平移**到图心，不做任何缩放。
   * 为什么只平移：取景已经在相机层（NS.viewModel.forExport）与画布统一；
   * 像素层再缩放会把「相机给出的构图」二次改变，并让半透明边缘（阴影/抗锯齿）随缩放膨胀
   * —— 旧 normalizeExport 的裁边+缩放正是导出图出现方形边界、内容外扩的根因。 */
  function centerByAlpha(pixels, res) {
    let minX = res, minY = res, maxX = -1, maxY = -1;
    for (let y = 0; y < res; y++) {
      const row = y * res;
      for (let x = 0; x < res; x++) {
        if (pixels[(row + x) * 4 + 3] > 8) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return pixels;   /* 全透明：保持原样 */
    const shift = NS.viewModel.centeringShift([minX, minY, maxX, maxY], res);
    if (shift.dx === 0 && shift.dy === 0) return pixels;
    const out = new pixels.constructor(pixels.length);
    for (let y = 0; y < res; y++) {
      const ty = y + shift.dy;
      if (ty < 0 || ty >= res) continue;
      for (let x = 0; x < res; x++) {
        const tx = x + shift.dx;
        if (tx < 0 || tx >= res) continue;
        const s = (y * res + x) * 4, d = (ty * res + tx) * 4;
        out[d] = pixels[s]; out[d + 1] = pixels[s + 1];
        out[d + 2] = pixels[s + 2]; out[d + 3] = pixels[s + 3];
      }
    }
    return out;
  }

  /* 文本图集档位钳制：只允许 1024/2048/4096，且不超过显卡上限（超限时向下取最近合法档） */
  function clampTextRes(res, maxTex) {
    const cap = Math.max(256, Math.min(4096, Number(maxTex) || 4096));
    const cascades = [4096, 2048, 1024];
    const want = Number(res) || 2048;
    for (const c of cascades) { if (c <= cap && c <= want + 1e-6) return c; }
    return cascades[cascades.length - 1];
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

  /**
   * 导出入口。
   * @param {object} state 全局状态（只读；唯一真源仍是 main）
   * @param {object} input 导出配置（格式/尺寸/质量/背景/输出范围/文件名）
   * @param {object} job   导出配方（main.exportJob() 抓取）：相机、光向、时间、文本 Pass 参数、
   *                       图层显隐与调试视图。**exporter 不再自行从 state 推导这些量。**
   */
  async function exportPng(state, input, job) {
    if (state.exporting) return;
    const config = NS.exportConfig
      ? NS.exportConfig.normalizeExportConfig(input)
      : { format: 'png', size: state.exportRes || 2048, quality: 1, background: 'transparent', range: 'crop', filename: `徽章-${state.exportRes || 2048}px.png` };
    const plan = job || {};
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

      /* 无图案且底座关闭：无可导出内容（图案栈：任一可见图案即可导出）
       * 「有文本内容」的统一判据是 NS.textExtent.boxHasContent（空格不算内容） */
      const hasVisiblePattern = (state.patternItems || []).some(p => p && p.visible !== false);
      const hasText = (state.textLayers || []).some(l => l && l.visible !== false
        && (l.boxes || []).some(b => b && b.visible !== false && NS.textExtent.boxHasContent(b)));
      if (!hasVisiblePattern && !state.base.enabled && !hasText) {
        NS.ui.toast('无图案可导出（请上传图案或启用底座）', true);
        NS.ui.setStatus('导出取消：无图案可导出');
        return;
      }

      /* 导出跟随图层显隐：明确提示用户（所见即所得） */
      NS.ui.setStatus('导出：按当前图层显隐输出（所见即所得），请检查图层状态…');

      /* SDF 档位（方案 §4.3）：4096 导出仍以 2048 生成 SDF 再上采样 ——
       * 4096 的 SDF 全链路（rgb+albedo+id+color+paint+lut）在多数机器上会 OOM/掉帧；
       * 导出的「像素尺寸」不受影响，只影响浮雕细节的采样密度。 */
      const sdfRes = res > 2048 ? 2048 : res;
      /* 相机与 AA 依赖 SDF 档位：在拿到 baseOut 之前先用预览取景算一次，
       * 保证 exportJob 与这里的 sdfRes 口径一致。 */
      if (job && typeof job.refresh === 'function') {
        job.refresh({ res, sdfRes });
      }

      /* 1. 高分辨率 SDF（描边模式走中心线距离场，输出契约与 solid 完全同构） */
      NS.ui.setStatus(`导出：生成 ${sdfRes}² 距离场…`);
      NS.ui.setProgress(0.02, 'SDF');
      /* 1. 逐项生成 SDF（可见图案） */
      const items = (state.patternItems || []).filter(p => p.visible !== false);
      const sdfs = [];
      const fitOpts = state.base.enabled ? { baseRadiusScale: 1 } : null;
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        const sdf = it.effectiveMode === 'stroke'
          ? await NS.strokeSdf.generate(it.parsed, sdfRes,
            p => NS.ui.setProgress(0.05 + ((i + p) / Math.max(1, items.length)) * 0.70, 'SDF'), fitOpts)
          : await NS.sdf.generate(it.parsed, it.geom, sdfRes,
            p => NS.ui.setProgress(0.05 + ((i + p) / Math.max(1, items.length)) * 0.70, 'SDF'), fitOpts);
        sdfs.push(sdf);
      }
      const out = sdfs[0] || NS.baseSdf.blankShape(sdfRes);

      /* 1.5 底座 SDF（固定规范半径，图层大小由 baseTransform.scale 的 UV 变换实现） */
      let baseOut = null;
      if (state.base.enabled) {
        NS.ui.setStatus('导出：生成底座距离场…');
        baseOut = await NS.baseSdf.generate(out, sdfRes, { ...state.base, radiusScale: 1, clampToTexture: true },
          p => NS.ui.setProgress(0.75 + p * 0.10, '底座'));
      }
      /* 拿到 baseOut 后重算一次取景（底板真实半径参与包围盒），再覆盖相机与 AA */
      if (job && typeof job.refresh === 'function') {
        job.refresh({ res, sdfRes, baseOut });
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
      /* 作用域解析：job.resolveItem(item) 由 main 注入（返回 {mat, tex, matPriority}）。
       * 缺省时回落 state 全局，兼容旧调用与未被预览覆盖的路径。 */
      const resolve = (it) => (typeof job.resolveItem === 'function')
        ? (job.resolveItem(it) || {})
        : { mat: state.mat, tex: state.tex, matPriority: state.matPriority };
      const colorizeOf = (it) => (typeof job.colorizeMatOf === 'function')
        ? job.colorizeMatOf(it) : null;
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

      /* 文本层：沿用预览的图集档位（job.textAtlasRes）。预览的 resolveTextAtlasRes 已按视口密度选档，
       * 导出自算一套 viewDensity = res/2048 会让同一文字在两边用不同栅格化密度；
       * 且旧的缓存键（只建可见框）与 compositeAtlas 的读取口径（全部框）不一致，某些层会直接丢掉。 */
      if (exportTextTexture) { exportTextTexture.destroy(true); exportTextTexture = null; }
      if (exportTextColorTexture) { exportTextColorTexture.destroy(true); exportTextColorTexture = null; }
      const maxTex = (() => {
        try {
          const gl = exportRenderer.renderer ? exportRenderer.renderer.gl : exportRenderer.gl;
          return (gl && gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 4096;
        } catch (e) { return 4096; }
      })();
      const textRes = clampTextRes(job.textAtlasRes || res, maxTex);
      /* 预热缓存：预览已经烘过且尺寸一致的框直接复用（键与 compositeAtlas 同口径：layerId:boxId） */
      const boxBaked = {};
      if (job.previewBaked) {
        for (const k of Object.keys(job.previewBaked)) {
          const bm = job.previewBaked[k];
          if (bm && bm.pixels) boxBaked[k] = bm;
        }
      }
      const textLayers = (state.textLayers || []).filter(l => l && l.visible !== false);
      for (const l of textLayers) {
        NS.ui.setStatus(`导出：烘焙文本层「${l.name || l.id}」…`);
        for (const b of (l.boxes || [])) {
          if (!b || b.visible === false) continue;
          const key = l.id + ':' + b.id;
          const bm = boxBaked[key];
          try {
            /* 命中判据：位图边长与目标档位一致。档位不同说明预览/导出清晰度不同，必须按导出档重烘 */
            const want = NS.textBake.boxSize(b, textRes, textRes);
            if (bm && bm.w === want.w && bm.h === want.h) continue;
            const baked = NS.textBake.bakeBox(b, textRes, textRes);
            boxBaked[key] = (textRes === res) ? baked : NS.textBake.downsampleBitmap(baked, want.w, want.h);
          } catch (err) {
            console.warn('[导出] 文本框烘焙失败：', err);
          }
        }
      }
      /* 文本图集合成（2026-12-07 修复）：必须把 job.textAtlasOpts 传进去。
       * 历史缺陷：这里只传了 3 个实参，compositeAtlas 的 opts 为 undefined，
       * 颜色子图（描边/轮廓色）与材质索引图按"缺省"口径生成，与预览侧
       * （main.rebuildAtlas 显式传 opts）不一致 → 「预览有色、导出无色」。
       * test-code-health.cjs C3 会断言本调用的实参个数 = 4。 */
      const atlas = NS.textBake.compositeAtlas(
        state.textLayers, boxBaked, res, job.textAtlasOpts || {});      const textSlots = exportTextFilter ? NS.shader.syncTextLayers(exportTextFilter.uniforms, state.textLayers) : [];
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
        /* 材质索引图（每像素材质槽）：文本片元按它查特征色表，缺它则字面按纯色绘制 */
        if (atlas.matId && atlas.matId.pixels) {
          if (exportTextMatIdTexture) { exportTextMatIdTexture.destroy(true); exportTextMatIdTexture = null; }
          exportTextMatIdTexture = PIXI.Texture.fromBuffer(atlas.matId.pixels, atlas.matId.res, atlas.matId.res, {
            scaleMode: PIXI.SCALE_MODES.NEAREST, mipmap: PIXI.MIPMAP_MODES.OFF, alphaMode: PIXI.ALPHA_MODES.NPM,
          });
        }
      }
      if (exportTextFilter) {
        const tu = exportTextFilter.uniforms;
        tu.uTextTex = exportTextTexture || PIXI.Texture.WHITE;
        /* 文本片元的纹理名是 uTextColorTex（图案片元才叫 uAlbedoTex），两者都要绑：
         * 文本片元读前者，遗留路径读后者，绑错任一个都会「有种颜色但不对」。 */
        tu.uTextColorTex = exportTextColorTexture || PIXI.Texture.WHITE;
        tu.uAlbedoTex = exportTextColorTexture || PIXI.Texture.WHITE;
        tu.uTextColorOn = exportTextColorTexture ? 1 : 0;
        tu.uTextMatIdTex = exportTextMatIdTexture || PIXI.Texture.WHITE;
        tu.uTextTexSize = atlas.res || textRes;
        tu.uTextDistUv = 0.05;
        /* atlas 域映射（2026-12-07）：导出必须与画布用同一份域，否则越界文字两边不一致。
         * 缺省 (1,0) 与改动前等价。 */
        const dmap = job.textAtlasUvMap || { scale: [1, 1], offset: [0, 0] };
        tu.uTextUvScale = dmap.scale;
        tu.uTextUvOffset = dmap.offset;
        /* 特征色表（256×1）：静态材质表，与预览同源；缺它字面无法解出候选色 */
        if (NS.textMaterials && NS.textMaterials.colorLutPixels) {
          if (exportColorLutTexture) { exportColorLutTexture.destroy(true); exportColorLutTexture = null; }
          const lut = NS.textMaterials.colorLutPixels();
          exportColorLutTexture = PIXI.Texture.fromBuffer(lut.pixels, lut.res, 1, {
            scaleMode: PIXI.SCALE_MODES.NEAREST, mipmap: PIXI.MIPMAP_MODES.OFF, alphaMode: PIXI.ALPHA_MODES.NPM,
          });
          tu.uColorLut = exportColorLutTexture;
        }
      }
      exportTextFilter.uniforms.uBaseInnerTex = baseOut && baseOut.inner
        ? PIXI.Texture.fromBuffer(baseOut.inner.pixels, baseOut.res, baseOut.res, {
          scaleMode: PIXI.SCALE_MODES.LINEAR, alphaMode: PIXI.ALPHA_MODES.NPM,
        })
        : PIXI.Texture.WHITE;
      const baseInnerTex = exportTextFilter.uniforms.uBaseInnerTex;
      for (const s of exportPatternSlots) s.filter.uniforms.uBaseInnerTex = baseInnerTex;

      [exportBaseSprite, exportTextSprite].forEach(s => { s.width = res; s.height = res; });
      for (const s of exportPatternSlots) { s.sprite.width = res; s.sprite.height = res; }
      /* 图层显隐 + 调试视图（与画布 renderStateSnapshot 同一口径）：
       * 只底色 / 只边框时藏图案，只图案时藏底板，文本顶层开关生效 */
      const flags = job.flags || {};
      const patternVisible = flags.patternVisible !== false;
      const baseShown = flags.baseShown !== false;
      for (let i = 0; i < exportPatternSlots.length; i++) {
        exportPatternSlots[i].sprite.visible = patternVisible && items[i].visible !== false;
      }
      exportBaseSprite.visible = baseShown && !!state.base.enabled;
      exportTextSprite.visible = flags.textVisible !== false && textSlots.length > 0;
      exportRenderer.resize(res, res);

      /* 帧级 uniform（相机 + 光照 + 时间 + 抗锯齿）全部来自 main 的导出配方。
       * 这里不得出现任何「导出自己算」的取值 —— 那正是与画布漂移的来源。 */
      const view = job.view;
      if (!view || !Array.isArray(view.viewScale) || !Array.isArray(view.viewOffset)) {
        throw new Error('导出配方缺少相机（main.exportJob 未注入 view）');
      }
      const aaPx = Number.isFinite(view.aaPx) ? view.aaPx : 1.3;
      const frameCtx = {
        lightDir: job.frame && job.frame.lightDir,
        fillDir: job.frame && job.frame.fillDir,
        time: job.frame ? job.frame.time : 0,
        aaPx,
        viewScale: view.viewScale,
        viewOffset: view.viewOffset,
      };
      for (let i = 0; i < items.length; i++) {
        /* 与预览同一口径：图案层整体变换 × 单项变换 合成后下发 */
        const wt = (typeof job.worldTransform === 'function')
          ? job.worldTransform(items[i])
          : items[i].transform;
        const world = Object.assign({}, items[i], { transform: wt || items[i].transform });
        /* 材质 / 纹路 / 材质优先：与预览 syncPatterns 传完全相同的三元组 */
        const rr = resolve(items[i]);
        NS.shader.syncUniforms(exportPatternSlots[i].filter.uniforms, state, sdfs[i], {
          aaPx, time: frameCtx.time, base: baseOut, item: world,
          mat: rr.mat || state.mat, tex: rr.tex || state.tex, matPriority: rr.matPriority,
        });
        /* 导出一致性（Task 9）：强制清除选中/悬浮描边（编辑态辅助，不属于作品） */
        exportPatternSlots[i].filter.uniforms.uSelectedId = 0;
        exportPatternSlots[i].filter.uniforms.uHoverId = 0;
      }
      NS.shader.syncUniforms(exportBaseFilter.uniforms, state, out, { aaPx, time: frameCtx.time, base: baseOut });
      NS.shader.syncUniforms(exportTextFilter.uniforms, state, out, { aaPx, time: frameCtx.time, base: baseOut });
      NS.shader.syncTextLayers(exportTextFilter.uniforms, state.textLayers);
      /* 文本 Pass 的渐变 + 阴影：与预览 syncTextPass 同一份参数（main.textPassUniforms）。
       * 不能用旧版 textMatUniforms —— 它写的是 v1 的 uTextMatOn/uTextNormalKernel，文本片元不读，
       * 导出字面渐变会静默退回默认值。 */
      const tp = job.textPass || null;
      if (tp && tp.grad) NS.shader.syncTextGradientUniforms(exportTextFilter.uniforms, tp.grad);
      if (tp && tp.shadow) {
        const sp = tp.shadow;
        exportTextFilter.uniforms.uTextShadowOn = sp.on ? 1 : 0;
        exportTextFilter.uniforms.uTextShadowMaxDist = sp.maxDistPx;
        exportTextFilter.uniforms.uTextShadowAlpha = sp.alpha;
        exportTextFilter.uniforms.uTextShadowColor = sp.color;
        exportTextFilter.uniforms.uTextShadowOffset = sp.offsetUv;
      }
      exportTextFilter.uniforms.uSelectedId = 0;
      exportTextFilter.uniforms.uHoverId = 0;

      const allUniforms = [exportBaseFilter.uniforms, exportTextFilter.uniforms];
      for (const s of exportPatternSlots) allUniforms.push(s.filter.uniforms);
      allUniforms.forEach(u => {
        NS.shader.frameUniforms(u, frameCtx);
        /* 文本片元阴影方向用 uLightDir2（与 renderer.tick 同式），必须与图案层光向同源 */
        if (u.uLightDir2 && Array.isArray(frameCtx.lightDir)) {
          u.uLightDir2 = [frameCtx.lightDir[0], frameCtx.lightDir[1]];
        }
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

      /* 4. 输出范围：
       *   canvas = 原样输出（相机已由 viewModel 同式给出，与画布视口 1:1）
       *   crop   = 透明裁切：把内容包围盒**只平移**到居中，不缩放。
       *           旧 normalizeExport 在像素层既裁边又缩放，是图 1 方形边界与内容外扩的根因。 */
      const output = (job.range === 'crop') ? centerByAlpha(pixels, res) : pixels;

      /* 5. 编码（PNG/JPEG/WebP）+ 下载 */
      NS.ui.setProgress(0.94, '编码');
      const canvas = document.createElement('canvas');
      canvas.width = res;
      canvas.height = res;
      const ctx = canvas.getContext('2d');
      const imgData = ctx.createImageData(res, res);
      imgData.data.set(output);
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
