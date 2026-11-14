/*!
 * albedo.js — 导入图案的彩色基色贴图（Albedo）栅格化
 * P0-1 导入保色：Canvas2D 按每个图元的 fillColor / strokeColor 绘制彩色贴图，
 * 与 SDF 距离场共用同一 fit 仿射（base），因此 albedo 与掩膜逐像素对齐。
 * 输出 RGBA8（透明背景），供 2D/3D 着色器的 uAlbedoTex 采样。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  /**
   * @param entries svg-parser 输出的图元（含 fill/fillColor/stroke/strokeColor/text）
   * @param base    与 sdf.generate 相同的 fitTransform 结果 {a,b,c,d,e,f}
   * @param N       输出分辨率（正方形）
   * @returns Uint8Array RGBA8（N×N×4，透明背景）
   */
  function rasterize(entries, base, N) {
    const c = document.createElement('canvas');
    c.width = N; c.height = N;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, N, N);

    for (const e of entries) {
      ctx.save();
      ctx.setTransform(base.a, base.b, base.c, base.d, base.e, base.f);
      if (e.m) ctx.transform(e.m[0], e.m[1], e.m[2], e.m[3], e.m[4], e.m[5]);

      if (e.kind === 'text') {
        if (e.fillColor === 'none') { ctx.restore(); continue; }
        ctx.fillStyle = e.fillColor || '#000';
        ctx.font = `${e.weight !== 'normal' ? e.weight + ' ' : ''}${e.size}px ${e.family}`;
        ctx.textAlign = e.anchor === 'middle' ? 'center' : e.anchor === 'end' ? 'right' : 'left';
        ctx.fillText(e.text, e.x, e.y);
      } else {
        if (e.fill) {
          ctx.fillStyle = e.fillColor || '#000';
          ctx.fill(e.path2d, e.fillRule === 'evenodd' ? 'evenodd' : 'nonzero');
        }
        if (e.stroke) {
          ctx.strokeStyle = e.strokeColor || '#000';
          ctx.lineWidth = e.strokeWidth;
          ctx.lineCap = e.strokeCap;
          ctx.lineJoin = e.strokeJoin;
          ctx.stroke(e.path2d);
        }
      }
      ctx.restore();
    }

    return new Uint8Array(ctx.getImageData(0, 0, N, N).data);
  }

  NS.albedo = { rasterize };
})();
