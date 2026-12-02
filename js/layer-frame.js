/*!
 * layer-frame.js — 图层缩略图取景几何（纯函数：无 DOM / 无 Pixi / 无 state，可 Node 自测）
 *
 * 唯一目标：把「图层缩略图显示的范围」和「画布上选中该图层后能操作的范围」收成同一套几何。
 * 口径（与画布逐式一致，改动其一时必须同步改对照实现）：
 *   · circleAabb  ↔ renderer.extentOf          （js/renderer.js，单位圆按 t.scale 放大后的旋转 AABB）
 *   · boxAabb     ↔ textExtent.boxRect          （js/text-extent.js，未旋转矩形按 rotation 求 AABB）
 *   · frameRect   ↔ main.layerExtent            （画布适配取景用的图层联合包围盒）
 *
 * 取景盒 FrameExtent = [x0, y0, x1, y1]，坐标是「画布 UV」（与片元 badgeUv 同域，0..1 = 整块画布）。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  const DEFAULTS = {
    radiusUv: 0.5,          // 图案内容半径（SDF 归一化后内容落在半径 0.5 的圆内）
    settleTolerancePx: 2,   // boxSettled 的 rect 尺寸容差（bake 像素）
    minRadiusUv: 0.05,
    maxRadiusUv: 0.5,
  };

  const isNum = v => typeof v === 'number' && isFinite(v);
  const num = (v, d) => (isNum(v) ? v : d);

  /* 全画布取景：任何「没有可算内容」的情况都回退到它（不是 null，调用方不必再判） */
  const FULL = () => [0, 0, 1, 1];

  function finiteExtent(e) {
    if (!e || e.length !== 4) return null;
    for (const v of e) if (!isNum(v)) return null;
    return e;
  }

  /**
   * 单框旋转后的 AABB —— 与 textExtent.boxRect 逐式一致。
   * 半宽 = (|cos|·w + |sin|·h)/2，半高 = (|sin|·w + |cos|·h)/2。
   * @param box { rect:{x,y,w,h}, rotation? }
   * @returns [x0,y0,x1,y1] | null（rect 缺失或零尺寸）
   */
  function boxAabb(box) {
    const r = box && box.rect;
    if (!r) return null;
    const w = Number(r.w), h = Number(r.h);
    if (!(w > 0) || !(h > 0)) return null;
    const rad = num(Number(box.rotation), 0) * Math.PI / 180;
    const c = Math.abs(Math.cos(rad)), s = Math.abs(Math.sin(rad));
    const cx = num(Number(r.x), 0) + w / 2;
    const cy = num(Number(r.y), 0) + h / 2;
    const hx = (c * w + s * h) / 2;
    const hy = (s * w + c * h) / 2;
    return [cx - hx, cy - hy, cx + hx, cy + hy];
  }

  /**
   * 单位内容圆按世界变换放大后的旋转 AABB —— 与 renderer.extentOf 逐式一致。
   * 注意：radiusUv 用 `!= null` 判空（0 是合法值）；t.scale 为 0 时原样使用，不回落到 1。
   * @param t { x, y, scale, rotation }  x/y 为 px@2048，rotation 为度
   * @param radiusUv 内容半径（UV），缺省 0.5
   */
  function circleAabb(t, radiusUv) {
    const tt = t || {};
    const rad = num(Number(tt.rotation), 0) * Math.PI / 180;
    const c = Math.abs(Math.cos(rad)), s = Math.abs(Math.sin(rad));
    const offX = num(Number(tt.x), 0) / 2048;
    const offY = num(Number(tt.y), 0) / 2048;
    const rv = radiusUv != null ? Number(radiusUv) : DEFAULTS.radiusUv;
    const r = (isNum(rv) ? rv : DEFAULTS.radiusUv) * num(Number(tt.scale), 1);
    const hx = r * c + r * s;
    const hy = r * s + r * c;
    return [0.5 + offX - hx, 0.5 + offY - hy, 0.5 + offX + hx, 0.5 + offY + hy];
  }

  /**
   * 矩形并集。丢弃 null / 非有限项；退化（0 宽/0 高）项仍参与。
   * @returns [x0,y0,x1,y1] | null
   */
  function unionExtent(list) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, any = false;
    for (const e of (list || [])) {
      const f = finiteExtent(e);
      if (!f) continue;
      any = true;
      if (f[0] < x0) x0 = f[0];
      if (f[1] < y0) y0 = f[1];
      if (f[2] > x1) x1 = f[2];
      if (f[3] > y1) y1 = f[3];
    }
    return any ? [x0, y0, x1, y1] : null;
  }

  /* 取景盒是否已经覆盖整块画布（此时「画框」就是缩略图四边） */
  function isFullCanvas(ext) {
    const e = finiteExtent(ext);
    if (!e) return true;
    const eps = 1e-6;
    return Math.abs(e[0]) <= eps && Math.abs(e[1]) <= eps &&
      Math.abs(e[2] - 1) <= eps && Math.abs(e[3] - 1) <= eps;
  }

  /* 框在画布上是否可见 —— 唯一口径，等价于 selection-overlay.render 的 `b.visible !== false`。
   * locked 的框在画布上仍然可见、仍可点选（只是不能拖），**不得**在这里排除。 */
  function boxVisible(box) {
    return !!box && box.visible !== false;
  }

  /* 图案项的 SDF 内容半径（无 SDF 时回落 0.5） */
  function sdfRadius(sdf) {
    if (!sdf || !(sdf.res > 0)) return DEFAULTS.radiusUv;
    const r = Number(sdf.badgeRadiusPx) / Number(sdf.res);
    if (!isFinite(r) || !(r > 0)) return DEFAULTS.radiusUv;
    return Math.min(DEFAULTS.maxRadiusUv, Math.max(DEFAULTS.minRadiusUv, r));
  }

  /* 图案项是否「画在画布上」（可见 + 已生成 SDF） */
  function patternShown(rs, i) {
    const slot = rs && rs.patternSlots && rs.patternSlots[i];
    return !!(slot && slot.visible && slot.sdf);
  }

  function patternsExtent(st, rs, ctx) {
    const list = [];
    const items = (st && Array.isArray(st.patternItems)) ? st.patternItems : [];
    for (let i = 0; i < items.length; i++) {
      if (!patternShown(rs, i)) continue;
      const item = items[i];
      const wt = ctx.worldTransform ? ctx.worldTransform(item) : item.transform;
      list.push(circleAabb(wt, DEFAULTS.radiusUv));
    }
    return unionExtent(list);
  }

  function baseExtent(st, rs) {
    if (!rs || !rs.baseVisible || !rs.baseSdf) return null;
    return circleAabb(st.baseTransform, sdfRadius(rs.baseSdf));
  }

  function textExtentOf(st) {
    const layers = (st && Array.isArray(st.textLayers)) ? st.textLayers : [];
    const list = [];
    for (const l of layers) {
      if (!l || l.visible === false) continue;
      for (const b of (l.boxes || [])) {
        if (!boxVisible(b)) continue;
        const e = boxAabb(b);
        if (e) list.push(e);
      }
    }
    return unionExtent(list);
  }

  /**
   * 取景盒的唯一计算入口。
   * @param st  { layerMode, patternEditTarget, activePatternId, patternItems, textLayers, baseTransform }
   * @param rs  RenderState（main.NS.debug.renderState）
   * @param ctx { worldTransform(item) => Transform }
   * @returns FrameExtent（永远返回合法数组；无内容 → [0,0,1,1]）
   */
  function frameRect(st, rs, ctx) {
    const c = ctx || {};
    if (!st) return FULL();
    const mode = st.layerMode;
    if (mode === 'base') {
      return finiteExtent(baseExtent(st, rs)) || FULL();
    }
    if (mode === 'pattern') {
      if (st.patternEditTarget !== 'item') {
        /* 图案层整体态：可操作的是「全部可见图案项」的整体缩放平移，
         * 取景必须与 main.patternStackExtent() 同式，否则边界对不上 */
        return finiteExtent(patternsExtent(st, rs, c)) || FULL();
      }
      const items = st.patternItems || [];
      const ap = items.find(p => p && p.id === st.activePatternId) || items[items.length - 1] || null;
      if (!ap) return FULL();
      /* SDF 内容半径 = badgeRadiusPx/res（与 pattern-overlay 画虚线框、main.zoomLayersAt 缩放同一口径） */
      const wt = c.worldTransform ? c.worldTransform(ap) : ap.transform;
      return finiteExtent(circleAabb(wt, sdfRadius(ap.sdf))) || FULL();
    }
    /* 整体层：图案 ∪ 底板 ∪ 文本（与 main.layerExtent 同式） */
    if (mode === 'group') {
      const e = unionExtent([patternsExtent(st, rs, c), baseExtent(st, rs), textExtentOf(st)]);
      return finiteExtent(e) || FULL();
    }
    /* 文本层：框 rect 就是画布 UV，文字没有独立的平移/缩放容器 →
     * 「该层的可操作范围」天然是整块画布，取景恒定 [0,0,1,1] */
    return FULL();
  }

  /* ---------------- boxSettled：烘焙位图是否已覆盖当前内容范围 ---------------- */

  /* 保守字宽估算（px@2048）：中文全角 ≈ 1.0×字号，拉丁 ≈ 0.5–0.6×字号。
   * 取 0.62 会让 W 偏小 → 更容易判「未 settled」→ 宁可多烘一次，也不画旧图。 */
  const DEFAULT_ADVANCE = 0.62;

  /* 调色器：把 UTF-16 码元数换成「宽度 > 0」的字符数，避免代理对重复计数 */
  function charCount(s) {
    return Array.from(String(s == null ? '' : s)).length;
  }

  /**
   * 已缓存的烘焙位图是否覆盖「当前 box 内容在画布上会占的范围」。
   * 返回 false 时调用方必须同步重烘（main.handlers.onSyncBoxBake）。
   *
   * 规则（命中即返回）：
   *   1. 无位图                          → false
   *   2. fit === 'fixed'                 → true（固定框不改 rect，内容变化由签名负责）
   *   3. 内容包围盒与 rect 相符           → true
   *   4. 其它                            → false
   * @param box TextBox
   * @param bm  已烘焙位图（{pixels, w, h}）
   * @param opts { res }
   */
  function boxSettled(box, bm, opts) {
    if (!box || !bm || !bm.pixels) return false;
    if (box.fit === 'fixed') return true;
    const r = box.rect;
    if (!r || !(r.w > 0) || !(r.h > 0)) return true;
    const o = opts || {};
    const res = isNum(o.res) && o.res > 0 ? o.res : 1024;
    const tol = (DEFAULTS.settleTolerancePx / res);

    const fontSize = num(Number(box.fontSize), 64);
    const letterSpacing = num(Number(box.letterSpacing), 0);
    const lines = String(box.content || '').split('\n');
    let maxLineW = 0;
    for (const ln of lines) {
      const n = charCount(ln);
      const w = n > 0 ? n * fontSize * DEFAULT_ADVANCE + Math.max(0, n - 1) * letterSpacing : 0;
      if (w > maxLineW) maxLineW = w;
    }
    const lineHeight = num(Number(box.lineHeight), 1.2);
    const textW = maxLineW / 2048;
    const textH = Math.max(1, lines.length) * lineHeight * fontSize / 2048;

    const st = box.stroke || {};
    const sh = box.shadow || {};
    const extra = (Math.max(0, Number(st.width) || 0) / 2 +
      Math.max(0, Number(sh.blur) || 0) / 2 +
      Math.max(Math.abs(Number(sh.dx) || 0), Math.abs(Number(sh.dy) || 0))) / 2048;

    /* rect 必须已经把内容包住（含描边/阴影外扩） */
    if (textW + 2 * extra > r.w + tol) return false;
    if (textH + 2 * extra > r.h + tol) return false;
    /* rect 也不能比内容大一圈 —— 大一圈说明 rect 是旧内容留下的，位图与 rect 不同步 */
    if (Math.abs(r.w - textW) > tol * 4 + extra) return false;
    if (Math.abs(r.h - textH) > tol * 4 + extra) return false;
    return true;
  }

  NS.layerFrame = {
    boxAabb, circleAabb, unionExtent, frameRect, boxVisible, boxSettled,
    isFullCanvas, sdfRadius, textExtentOf, patternsExtent, baseExtent,
    FULL, DEFAULTS,
  };
})();
