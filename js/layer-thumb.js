/*!
 * layer-thumb.js — 图层栈缩略图（文本层：形状精确 / 材质近似）
 * 只依赖 Canvas2D；图案/底板的缩略图由 renderer.captureLayerThumbnail 提供。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  function fillColor(box) {
    const f = (box && box.fill) || {};
    return f.type === 'gradient' ? (f.from || '#ffcc66') : (f.color || '#ffcc66');
  }

  /* 文本层缩略图：逐框把 baked mask 用填充色平涂，按 z 叠到 size×size 画布 */
  function textLayerDataUrl(layer, size, getBitmap) {
    size = size || 112;
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, size, size);
    const boxes = ((layer && layer.boxes) || [])
      .filter(b => b && b.visible !== false)
      .slice()
      .sort((a, b) => (a.z || 0) - (b.z || 0));

    /* 以框的联合 AABB 为取景，把层内容放大到缩略图（否则小框文字只有几像素） */
    let minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
    for (const b of boxes) {
      const r = b.rect || { x: 0, y: 0, w: 0.2, h: 0.12 };
      if (!(r.w > 0) || !(r.h > 0)) continue;
      const rad = (b.rotation || 0) * Math.PI / 180;
      const c = Math.abs(Math.cos(rad)), s = Math.abs(Math.sin(rad));
      const hx = (c * r.w + s * r.h) / 2, hy = (s * r.w + c * r.h) / 2;
      const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
      minX = Math.min(minX, cx - hx); maxX = Math.max(maxX, cx + hx);
      minY = Math.min(minY, cy - hy); maxY = Math.max(maxY, cy + hy);
    }
    let scale = size, ox = 0, oy = 0;
    if (maxX > minX && maxY > minY) {
      const padX = (maxX - minX) * 0.08, padY = (maxY - minY) * 0.08;
      minX -= padX; maxX += padX; minY -= padY; maxY += padY;
      scale = Math.min(size / (maxX - minX), size / (maxY - minY));
      ox = (size - (maxX - minX) * scale) / 2 - minX * scale;
      oy = (size - (maxY - minY) * scale) / 2 - minY * scale;
    }
    ctx.save();
    ctx.translate(ox, oy);
    ctx.scale(scale, scale);

    for (const b of boxes) {
      const r = b.rect || { x: 0, y: 0, w: 0.2, h: 0.12 };
      if (!(r.w > 0) || !(r.h > 0)) continue;
      const bm = getBitmap ? getBitmap(b.id) : null;
      if (!bm || !bm.pixels) {
        ctx.fillStyle = 'rgba(47, 111, 237, 0.18)';
        ctx.fillRect(r.x, r.y, r.w, r.h);
        continue;
      }
      const tmp = document.createElement('canvas');
      tmp.width = bm.w; tmp.height = bm.h;
      const tctx = tmp.getContext('2d');
      try {
        const img = tctx.createImageData(bm.w, bm.h);
        img.data.set(bm.pixels);
        tctx.putImageData(img, 0, 0);
        tctx.globalCompositeOperation = 'source-in';
        tctx.fillStyle = fillColor(b);
        tctx.fillRect(0, 0, bm.w, bm.h);
      } catch (e) {
        continue;
      }
      ctx.save();
      ctx.globalAlpha = layer && layer.opacity != null ? layer.opacity : 1;
      const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
      ctx.translate(cx, cy);
      if (b.rotation) ctx.rotate(b.rotation * Math.PI / 180);
      ctx.drawImage(tmp, -r.w / 2, -r.h / 2, r.w, r.h);
      ctx.restore();
    }
    ctx.restore();
    return c.toDataURL('image/png');
  }

  NS.layerThumb = { textLayerDataUrl, fillColor };
})();
