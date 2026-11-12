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
  let exportSprite = null;
  let exportFilter = null;
  let exportTexture = null;
  let exportBaseTexture = null;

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
    const exportUniforms = NS.shader.createUniforms();
    exportUniforms.uSdfTex = PIXI.Texture.WHITE;
    exportUniforms.uBaseSdfTex = PIXI.Texture.WHITE;
    exportFilter = new PIXI.Filter(
      NS.shader.VERTEX_SRC,
      NS.shader.stripPrecisionLine(NS.shader.readFragmentSrc()),
      exportUniforms
    );
    exportFilter.resolution = 0;
    exportSprite = new PIXI.Sprite(PIXI.Texture.WHITE);
    exportSprite.position.set(0, 0);
    exportSprite.filters = [exportFilter];
  }

  async function exportPng(state) {
    if (state.exporting) return;
    state.exporting = true;
    const res = state.exportRes;
    NS.ui.setExporting(true);
    try {
      ensureExportRenderer();

      /* 无图案且底座关闭：无可导出内容 */
      if (!state.parsed && !state.base.enabled) {
        NS.ui.toast('无图案可导出（请上传图案或启用底座）', true);
        NS.ui.setStatus('导出取消：无图案可导出');
        return;
      }

      /* 1. 高分辨率 SDF（描边模式走中心线距离场，输出契约与 solid 完全同构） */
      NS.ui.setStatus(`导出：生成 ${res}² 距离场…`);
      NS.ui.setProgress(0.02, 'SDF');
      let out = null;
      if (state.parsed) {
        /* 底座开启：与预览同取景（底座圆盘并入取景盒），导出与预览外观一致 */
        const fitOpts = state.base.enabled ? { baseRadiusScale: state.base.radiusScale } : null;
        out = state.effectiveMode === 'stroke'
          ? await NS.strokeSdf.generate(state.parsed, res,
            p => NS.ui.setProgress(0.05 + p * 0.70, 'SDF'), fitOpts)
          : await NS.sdf.generate(state.parsed, state.geom, res,
            p => NS.ui.setProgress(0.05 + p * 0.70, 'SDF'), fitOpts);
      } else {
        out = NS.baseSdf.blankShape(res); // 仅底座导出：空白图案场（图案层不出现）
      }

      /* 1.5 底座 SDF（闭式生成，与预览同算法同契约） */
      let baseOut = null;
      if (state.base.enabled) {
        NS.ui.setStatus('导出：生成底座距离场…');
        baseOut = await NS.baseSdf.generate(out, res, state.base,
          p => NS.ui.setProgress(0.75 + p * 0.10, '底座'));
      }

      /* 2. 上传 SDF 纹理（图案 + 底座双 sampler）+ 同步 uniform */
      NS.ui.setStatus(`导出：渲染着色（${res}²）…`);
      NS.ui.setProgress(0.85, '渲染');
      await new Promise(r => setTimeout(r, 30));

      if (exportTexture) { exportTexture.destroy(true); exportTexture = null; }
      exportTexture = PIXI.Texture.fromBuffer(out.pixels, out.res, out.res, {
        scaleMode: PIXI.SCALE_MODES.LINEAR,
        mipmap: PIXI.MIPMAP_MODES.ON,
        alphaMode: PIXI.ALPHA_MODES.NPM,
      });
      /* SDF 以独立 sampler 传入滤镜（精灵保持纯白贴图），避免预乘 alpha 破坏数据通道 */
      exportFilter.uniforms.uSdfTex = exportTexture;
      if (exportBaseTexture) { exportBaseTexture.destroy(true); exportBaseTexture = null; }
      if (baseOut) {
        exportBaseTexture = PIXI.Texture.fromBuffer(baseOut.pixels, baseOut.res, baseOut.res, {
          scaleMode: PIXI.SCALE_MODES.LINEAR,
          mipmap: PIXI.MIPMAP_MODES.ON,
          alphaMode: PIXI.ALPHA_MODES.NPM,
        });
      }
      exportFilter.uniforms.uBaseSdfTex = exportBaseTexture || PIXI.Texture.WHITE;
      exportSprite.width = res;
      exportSprite.height = res;
      exportRenderer.resize(res, res);

      const u = exportFilter.uniforms;
      NS.shader.syncUniforms(u, state, out, { aaPx: 1.3, time: 1.0, base: baseOut });
      u.uViewScale = [1, 1];   /* 导出正视图：SDF 铺满画布，无缩放平移 */
      u.uViewOffset = [0, 0];

      /* 3. 渲染到离屏纹理并提取像素（渲染目标按 NPM 直通，输出直通 alpha） */
      const rt = PIXI.RenderTexture.create({ width: res, height: res, resolution: 1 });
      exportRenderer.render(exportSprite, { renderTexture: rt, clear: true });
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

      /* 4. PNG 编码 + 下载 */
      NS.ui.setProgress(0.94, '编码');
      const canvas = document.createElement('canvas');
      canvas.width = res;
      canvas.height = res;
      const ctx = canvas.getContext('2d');
      const imgData = ctx.createImageData(res, res);
      imgData.data.set(pixels);
      ctx.putImageData(imgData, 0, 0);

      const blob = await new Promise((resolve, reject) => {
        canvas.toBlob(b => (b ? resolve(b) : reject(new Error('PNG 编码失败'))), 'image/png');
      });
      const name = `徽章-${res}px.png`;
      downloadBlob(blob, name);

      NS.ui.setProgress(1, '完成');
      NS.ui.setStatus(`已导出 ${name}（透明背景）`);
      NS.ui.toast(`已导出 ${res}×${res} 透明 PNG`);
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
