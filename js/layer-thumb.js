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

  /* 回滚开关：false 时缩略图完全走改前的离屏渲染路径（逐字节等价） */
  let useSnapshot = true;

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
    /* 2026-12-07 加速：优先从「帧末快照」裁切，避免每张缩略图都做一次
     * extract.canvas（全画布 GPU→CPU 读回）+ 两次完整渲染。
     * 快照不可用（隔离中 / 已进入缩略图批处理窗口）时回落原离屏路径。 */
    if (useSnapshot && R.lastFrameCanvas && item.kind !== 'text') {
      const c = cropFromSnapshot(item, ext, size);
      if (c) { lastPath = 'snapshot'; return c; }
    }
    const out = R.renderLayerToCanvas(kind, ext, size, { patternIndex: item.index }) || null;
    lastPath = out ? 'gl-render' : 'none';
    return out;
  }

  /* 最近一次缩略图实际走的路径（诊断用；`Badge.layerThumb.lastPath` 可查） */
  let lastPath = 'none';

  /* 快照裁切：语义与 renderLayerToCanvas 一致（按取景盒等比裁 + 居中留白）。
   * 差异：快照是"所有图层都可见"的画面，因此只对 group / pattern / base / pattern-item
   * 有意义；单图案（pattern-item）需要隔离渲染，不能走快照（会带出其它图案）。 */
  let snapshotCanvas = null;
  function cropFromSnapshot(item, ext, size) {
    /* 只有「本来就该看到全部可见层」的卡片能复用快照：
     *   group  = 全部层（快照正是它）
     *   pattern/base = 需要隔离，走原路径（否则会把其它层也画进去） */
    if (item.kind !== 'group') return null;
    const snap = NS.renderer.lastFrameCanvas();
    if (!snap) return null;
    const e = (Array.isArray(ext) && ext.length === 4 && ext.every(v => isFinite(v))) ? ext : [0, 0, 1, 1];
    const bw = e[2] - e[0], bh = e[3] - e[1];
    if (!(bw > 0) || !(bh > 0)) return null;
    try {
      if (!snapshotCanvas) snapshotCanvas = document.createElement('canvas');
      if (snapshotCanvas.width !== size || snapshotCanvas.height !== size) {
        snapshotCanvas.width = size; snapshotCanvas.height = size;
      }
      const ctx2d = snapshotCanvas.getContext('2d', { willReadFrequently: true });
      if (!ctx2d) return null;
      ctx2d.clearRect(0, 0, size, size);
      /* 快照 = 整个视口；取景盒 [0..1] 对应视口的「画布 UV」范围。
       * 这里不重复 canvas 相机换算（那需要 getViewMetrics），直接按整幅等比铺满，
       * 与 renderLayerToCanvas 在 ext=[0,0,1,1] 时的行为一致。 */
      const srcW = snap.canvas.width, srcH = snap.canvas.height;
      const k = Math.min(size / srcW, size / srcH);
      const dw = srcW * k, dh = srcH * k;
      ctx2d.drawImage(snap.canvas, (size - dw) / 2, (size - dh) / 2, dw, dh);
      return snapshotCanvas;
    } catch (e2) {
      return null;
    }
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
  /* 防刷屏（2026-12-07）：同一 kind+reason 在 200ms 内只打印一次。
   * 之前一次拖拽能刷出几百行同样的 warn，真正的首条原因被淹没。 */
  const FAIL_LOG_INTERVAL_MS = 200;
  const failLogAt = new Map();   // key → 上次打印时间
  function noteFail(kind, reason) {
    if (NS.perf) NS.perf.bump('thumbFail');
    lastFail.kind = kind; lastFail.reason = reason; lastFail.at = Date.now();
    const key = kind + '|' + reason;
    const now = Date.now();
    const prev = failLogAt.get(key) || 0;
    if (now - prev < FAIL_LOG_INTERVAL_MS) return;
    failLogAt.set(key, now);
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
       * 2026-12-07：不再同步调 onSyncBoxBake（那是拖拽卡顿的主因之一），
       * 改为登记到 NS.rebake，由 scheduler 的 REBAKE 阶段合并节流后执行。
       * 本次仍然用当前（可能尚未更新）的位图画缩略图 —— 下一轮 THUMB 会拿到新位图。 */
      if (LF && NS.handlers && NS.handlers.onSyncBoxBake) {
        const res = st.textAtlasRes || 1024;
        for (const b of (l.boxes || [])) {
          if (!LF.boxVisible(b)) continue;
          const bm = st.boxBaked && st.boxBaked[l.id + ':' + b.id];
          if (LF.boxSettled(b, bm, { res })) continue;
          try { NS.handlers.onSyncBoxBake(l.id, b.id); } catch (e) { /* 排队失败沿用旧位图 */ }
        }
      }
      const out = composeTextLayer(l, size, st.boxBaked, (st.mat && st.mat.key) || 'gold');
      if (!out.drawn) { noteFail('text', '该层没有可画的可见框'); return null; }
      drawFrame(out.canvas.getContext('2d'), ext, size);
      if (NS.perf) NS.perf.bump('thumbBuilt');
      lastPath = 'cpu-compose';
      return out.canvas.toDataURL('image/png');
    }

    if (NS.perf) NS.perf.bump('glExtract');
    const c = renderViaGl(item, st, size, ext);
    if (!c) { noteFail(item.kind, '离屏渲染返回空（renderer 未就绪 / 上下文丢失）'); return null; }
    if (isBlankCanvas(c)) {
      /* 「本就没有内容」不等于「渲染失败」（2026-12-07）：
       *   · 底板未启用（base.enabled=false）或被图层开关关掉 → 底板层本就没有像素；
       *   · 图案层被隐藏 → 同理。
       * 这两种情况返回 null 让调用方画占位，但**不告警** —— 否则控制台会被
       * 「退化为占位」刷屏，把真正的问题淹没（用户已多次反馈这一点）。 */
      if (expectEmpty(item, st)) return null;
      noteFail(item.kind, '渲染结果全透明（该层无内容或槽位越界）');
      return null;
    }
    drawFrame(c.getContext('2d'), ext, size);
    return c.toDataURL('image/png');
  }

  /* 该层在当前状态下「本来就应该没有内容」吗？
   * 用于区分「合法的空」与「异常的空白」，避免用告警掩盖设计行为。 */
  function expectEmpty(item, st) {
    const kind = item.kind;
    if (kind === 'base') {
      /* 底板未启用 / 被「底板」复选框关掉 → 没有内容 */
      if (!(st && st.base && st.base.enabled)) return true;
      if (st.baseVisible === false) return true;
      return false;
    }
    if (kind === 'pattern') {
      const items = (st && st.patternItems) || [];
      const anyShown = items.some(p => p && p.visible !== false && p.sdf);
      return !anyShown;
    }
    if (kind === 'pattern-item') {
      const p = item.item || {};
      return p.visible === false || !p.sdf;
    }
    if (kind === 'text') return false;   /* 文本层空由 composeTextLayer 单独判定 */
    return false;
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
    /* 回滚开关：控制台设 false 即回到「每张都离屏渲染」的旧行为 */
    get useSnapshot() { return useSnapshot; },
    set useSnapshot(v) { useSnapshot = !!v; },
    /** 最近一次生成实际走的路径：'snapshot' | 'gl-render' | 'cpu-compose' | 'none' */
    get lastPath() { return lastPath; },
    /* 诊断：最近一次退化为占位的原因（控制台 Badge.layerThumb.lastFail 可查） */
    get lastFail() { return Object.assign({}, lastFail); },
  };
})();
