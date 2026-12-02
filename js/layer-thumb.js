/*!
 * layer-thumb.js — 图层栈缩略图的唯一出口
 *
 * 语义（本文件的唯一目标）：**缩略图 = 画布在该层坐标系里「整个画框」的等比缩小副本**。
 *   · 取景盒由 NS.layerFrame.frameRect 计算（与画布适配/可操作范围同式），这里不自己算；
 *   · 图案 / 底板 / 整体 / 图案项：走 renderer.renderLayerToCanvas（离屏渲染 + 等比铺满）；
 *   · 文本层：画布 UV 就是该层坐标系 → 取景恒定 [0,0,1,1]，CPU 逐框合成；
 *   · 内容为空 / 渲染失败 → 返回 null，由 layer-stack 画统一的占位（绝不返回旧图）。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  function fillColor(box) {
    const f = (box && box.fill) || {};
    return f.type === 'gradient' ? (f.from || '#ffcc66') : (f.color || '#ffcc66');
  }

  const HEX2 = v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');

  /**
   * 缩略图主色（F6）：材质槽 1..6 → 预设基色；0 → 跟随全局（ctx.matKey）；7 → 填充色。
   * 与画布着色器的 textMatFor(slot) 同义：缩略图里这层字是什么颜色，画布上就是什么颜色。
   * @param box 文本框；ctx { matKey }
   */
  function materialColor(box, ctx) {
    const c = ctx || {};
    const m = box && typeof box.material === 'number' ? box.material : 0;
    const PRESETS = NS.materials && NS.materials.PRESETS;
    const KEYS = NS.materials && NS.materials.KEYS;
    const keyOf = k => (k && PRESETS && PRESETS[k]) ? k : 'gold';
    let preset = null;
    if (m >= 1 && m <= 6 && KEYS) preset = PRESETS[KEYS[m - 1]];
    else if (m !== 7 && PRESETS) preset = PRESETS[keyOf(c.matKey)];
    if (preset && Array.isArray(preset.baseColor)) {
      return '#' + preset.baseColor.map(HEX2).join('');
    }
    return fillColor(box);
  }

  /* ---------------- 画框：该层坐标系 0..1 的边界 ---------------- */

  /* 把取景盒的边界画进缩略图。ext 已经覆盖整块画布时，画框就是缩略图四边。 */
  function drawFrame(ctx2d, ext, size) {
    const e = (Array.isArray(ext) && ext.length === 4 &&
      ext.every(v => typeof v === 'number' && isFinite(v))) ? ext : [0, 0, 1, 1];
    const bw = e[2] - e[0], bh = e[3] - e[1];
    if (!(bw > 0) || !(bh > 0)) return;
    const mapX = uv => (uv - e[0]) / bw * size;
    const mapY = uv => (uv - e[1]) / bh * size;
    const x0 = mapX(0), y0 = mapY(0), x1 = mapX(1), y1 = mapY(1);
    /* 画框完全落在缩略图外（取景盒比画布还大）→ 不画，语义正确：用户看不到边界 */
    if (x1 < 0 || y1 < 0 || x0 > size || y0 > size) return;
    ctx2d.save();
    ctx2d.strokeStyle = 'rgba(32, 41, 56, 0.16)';
    ctx2d.lineWidth = 1;
    ctx2d.setLineDash([]);
    /* 半像素对齐，避免 1px 线在两像素上各糊一半 */
    ctx2d.strokeRect(Math.round(x0) + 0.5, Math.round(y0) + 0.5,
      Math.max(1, Math.round(x1 - x0) - 1), Math.max(1, Math.round(y1 - y0) - 1));
    ctx2d.restore();
  }

  /* ---------------- 图案 / 底板 / 整体 / 图案项 ---------------- */

  function renderViaGl(item, st, size, ext) {
    const R = NS.renderer;
    if (!R || !R.renderLayerToCanvas) return null;
    const kind = item.kind === 'pattern-item' ? 'pattern-item' : item.kind;
    return R.renderLayerToCanvas(kind, ext, size, { patternIndex: item.index }) || null;
  }

  /* 全透明判定：离屏那段渲染可能因为索引越界 / 无纹理而一片空白 */
  function isBlankCanvas(c) {
    if (!c) return true;
    try {
      const ctx2d = c.getContext('2d', { willReadFrequently: true });
      const d = ctx2d.getImageData(0, 0, c.width, c.height).data;
      let hit = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 8) { hit++; if (hit > 3) return false; }
      return true;
    } catch (e) {
      return false;   // 读不到就当有内容，交给画框兜底
    }
  }

  /* 诊断原因：缩略图退化成占位时必须能一眼看出卡在哪一步 */
  const lastFail = { kind: '', reason: '', at: 0 };
  function noteFail(kind, reason) {
    lastFail.kind = kind; lastFail.reason = reason; lastFail.at = Date.now();
    if (window.console && console.warn) console.warn('[缩略图] ' + kind + ' 退化为占位：' + reason);
  }

  /* ---------------- 文本层：CPU 逐框合成 ---------------- */

  /* 已烘焙位图 → 带材质色的贴图（按 bm.version + 颜色缓存，避免每次重绘都新建 canvas） */
  const tintCache = new Map();   // key → canvas
  function tintedBitmap(bm, color) {
    const key = (bm.version || bm.coverage || 0) + '|' + (bm.w || 0) + 'x' + (bm.h || 0) + '|' + color;
    const hit = tintCache.get(key);
    if (hit) return hit;
    const tmp = document.createElement('canvas');
    tmp.width = bm.w; tmp.height = bm.h;
    const tctx = tmp.getContext('2d');
    const img = tctx.createImageData(bm.w, bm.h);
    img.data.set(bm.pixels);
    tctx.putImageData(img, 0, 0);
    tctx.globalCompositeOperation = 'source-in';
    tctx.fillStyle = color;
    tctx.fillRect(0, 0, bm.w, bm.h);
    if (tintCache.size > 64) tintCache.clear();
    tintCache.set(key, tmp);
    return tmp;
  }

  /* 框内容是否真的为空（内容空 + 已烘焙 → 画布上也是空的，缩略图同样不画） */
  function boxHasInk(b, bm) {
    if (!bm) return true;                       // 未烘焙：框存在，画轮廓
    if ((bm.coverage || 0) > 0) return true;
    return String(b.content == null ? '' : b.content).trim() !== '';
  }

  /* 把一层的全部可见框按 z 叠到 size×size 画布上（取景 = 画布 0..1） */
  function composeTextLayer(layer, size, baked, matKey) {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const ctx2d = c.getContext('2d', { willReadFrequently: true });
    const boxes = ((layer && layer.boxes) || [])
      .filter(b => NS.layerFrame.boxVisible(b))
      .slice()
      .sort((a, b) => (a.z || 0) - (b.z || 0));
    const opacity = layer && layer.opacity != null ? Math.max(0, Math.min(1, layer.opacity)) : 1;
    let drawn = 0;
    const unit = size;   // 1 UV = size px（徽章坐标系就是画布坐标系）
    for (const b of boxes) {
      const r = b.rect || { x: 0, y: 0, w: 0.2, h: 0.12 };
      if (!(r.w > 0) || !(r.h > 0)) continue;
      const bm = baked && (baked[layer.id + ':' + b.id] || null);
      if (bm && !boxHasInk(b, bm)) continue;   // 与画布一致：空内容不画
      ctx2d.save();
      ctx2d.globalAlpha = opacity;
      ctx2d.translate((r.x + r.w / 2) * unit, (r.y + r.h / 2) * unit);
      if (b.rotation) ctx2d.rotate(b.rotation * Math.PI / 180);
      if (bm && bm.pixels) {
        let tex = null;
        try { tex = tintedBitmap(bm, materialColor(b, { matKey })); } catch (e) { tex = null; }
        if (tex) ctx2d.drawImage(tex, -r.w * unit / 2, -r.h * unit / 2, r.w * unit, r.h * unit);
      } else {
        /* 未烘焙：画带旋转的虚线轮廓（不再画蓝灰实心块 —— 那是画布上看不到的东西） */
        ctx2d.globalAlpha = opacity * 0.6;
        ctx2d.strokeStyle = 'rgba(47, 111, 237, 0.6)';
        ctx2d.lineWidth = 1;
        ctx2d.setLineDash([2, 2]);
        ctx2d.strokeRect(-r.w * unit / 2, -r.h * unit / 2, r.w * unit, r.h * unit);
      }
      ctx2d.restore();
      drawn++;
    }
    return { canvas: c, drawn };
  }

  /* ---------------- 对外入口 ---------------- */

  /**
   * 生成某张图层卡的缩略图。
   * @param item { kind: 'group'|'pattern'|'base'|'text'|'pattern-item', id, layer?, item?, index? }
   * @param st   当前 state
   * @param layer 文本层（item.kind === 'text' 时）
   * @param opts { size?: number }
   * @returns data URL | null（null = 由调用方画占位，绝不返回旧图）
   */
  function frameDataUrl(item, st, layer, opts) {
    if (!item || !st) return null;
    const o = opts || {};
    const size = Math.max(48, Math.min(256, Math.round(Number(o.size) || 128)));
    const LF = NS.layerFrame;
    let ext = [0, 0, 1, 1];
    try {
      if (LF && NS.debug && NS.debug.renderState) {
        const fr = LF.frameRect(st, NS.debug.renderState, NS.layerFrameCtx || {});
        if (Array.isArray(fr) && fr.length === 4 && fr.every(v => isFinite(v)) &&
          fr[2] > fr[0] && fr[3] > fr[1]) ext = fr;
      }
    } catch (e) { ext = [0, 0, 1, 1]; }

    if (item.kind === 'text') {
      const l = layer || ((st.textLayers || []).find(x => x && x.id === item.id) || null);
      if (!l) { noteFail('text', '找不到该文本层'); return null; }
      /* 补烘：位图落后于 rect 时必须先同步重烘，否则旧位图会被按新 rect 拉变形。
       * 每张卡每次渲染最多补烘 1 次（boxSettled 恒 false 时不至于无限重烘）。 */
      if (LF && NS.handlers && NS.handlers.onSyncBoxBake) {
        const res = st.textAtlasRes || 1024;
        for (const b of (l.boxes || [])) {
          if (!LF.boxVisible(b)) continue;
          const bm = st.boxBaked && st.boxBaked[l.id + ':' + b.id];
          if (LF.boxSettled(b, bm, { res })) continue;
          try { NS.handlers.onSyncBoxBake(l.id, b.id); } catch (e) { /* 重烘失败沿用旧位图 */ }
        }
      }
      const out = composeTextLayer(l, size, st.boxBaked, (st.mat && st.mat.key) || 'gold');
      if (!out.drawn) { noteFail('text', '该层没有可画的可见框'); return null; }
      drawFrame(out.canvas.getContext('2d'), ext, size);
      return out.canvas.toDataURL('image/png');
    }

    const c = renderViaGl(item, st, size, ext);
    if (!c) { noteFail(item.kind, '离屏渲染返回空（renderer 未就绪 / 上下文丢失）'); return null; }
    if (isBlankCanvas(c)) { noteFail(item.kind, '渲染结果全透明（该层无内容或槽位越界）'); return null; }
    drawFrame(c.getContext('2d'), ext, size);
    return c.toDataURL('image/png');
  }

  /* 兼容旧入口：文本层 data URL（内部改走 frameDataUrl，取景从「联合 AABB」改为「整块画框」） */
  function textLayerDataUrl(layer, size, getBitmap, ctx) {
    const st = {
      textLayers: layer ? [layer] : [],
      boxBaked: {},
      textAtlasRes: 1024,
      mat: { key: (ctx && ctx.matKey) || 'gold' },
    };
    if (layer) {
      for (const b of (layer.boxes || [])) {
        const bm = getBitmap ? getBitmap(b.id) : null;
        if (bm) st.boxBaked[layer.id + ':' + b.id] = bm;
      }
    }
    return frameDataUrl({ kind: 'text', id: layer && layer.id, layer }, st, layer, { size: size || 112 });
  }

  NS.layerThumb = {
    frameDataUrl, textLayerDataUrl, fillColor, materialColor, drawFrame,
    /* 诊断：最近一次退化为占位的原因（控制台 Badge.layerThumb.lastFail 可查） */
    get lastFail() { return Object.assign({}, lastFail); },
  };
})();
