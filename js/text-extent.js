/*!
 * text-extent.js — 文本画布域包围盒（纯函数，无 DOM / 无 Pixi，可 Node 自测）
 *
 * 用途：
 *   ① 相机适配（fit）时把可见文本并入取景，避免「放大后文字被推出视口」被误判为裁切；
 *   ② 判断文字是否落在当前视口外，驱动「定位到文字」提示；
 *   ③ 导出取景并入文本，避免导出时文字被 res² 画布提前切掉。
 *
 * 坐标系：一律「画布 UV」= 徽章 0..1（与片元 badgeUv 同域）。框 rect 为未旋转矩形左上角，
 * rotation 为度（顺时针为正，与 selection-overlay 的 rotate() 一致）。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  const DEFAULTS = { pad: 0, maxAreaRatio: 4 };

  const isNum = v => typeof v === 'number' && isFinite(v);

  /* 单框是否有可见内容：content 去掉空白后非空。
   * 唯一判据（取景 / 导出内容判定都调它），禁止各处再写 `(l.content || '').trim()`。 */
  function boxHasContent(b) {
    if (!b) return false;
    return String(b.content == null ? '' : b.content).replace(/\s+/g, '').length > 0;
  }

  /* 单框旋转后的 AABB：与 renderer.extentOf 同式
   * （半宽 = (|cos|·w + |sin|·h)/2，半高 = (|sin|·w + |cos|·h)/2） */
  function boxRect(b) {
    const r = b && b.rect;
    if (!r) return null;
    const w = Number(r.w), h = Number(r.h);
    if (!(w > 0) || !(h > 0)) return null;
    const rad = (Number(b.rotation) || 0) * Math.PI / 180;
    const c = Math.abs(Math.cos(rad)), s = Math.abs(Math.sin(rad));
    const cx = (Number(r.x) || 0) + w / 2;
    const cy = (Number(r.y) || 0) + h / 2;
    const hx = (c * w + s * h) / 2;
    const hy = (s * w + c * h) / 2;
    return { x0: cx - hx, y0: cy - hy, x1: cx + hx, y1: cy + hy };
  }

  /**
   * 所有可见文本的包围盒。
   *
   * **空框不算内容**：新建/清空后的文本框 content 为空，只有一个默认小 rect；
   * 若把它算进取景，画布会为一团看不见的东西缩小（导出更是会把主体压小）。
   * 「有无内容」唯一判据 = content 去掉空白后非空。
   *
   * @param layers TextLayer[]
   * @param opts   { includeHidden?: boolean, pad?: number }
   * @returns { x0, y0, x1, y1 } | null
   */
  function contentExtent(layers, opts) {
    const o = opts || {};
    const pad = isNum(o.pad) ? o.pad : DEFAULTS.pad;
    const rects = [];
    for (const l of (layers || [])) {
      if (!l) continue;
      if (!o.includeHidden && l.visible === false) continue;
      for (const b of (l.boxes || [])) {
        if (!b) continue;
        if (!o.includeHidden && b.visible === false) continue;
        if (!boxHasContent(b)) continue;
        const r = boxRect(b);
        if (r) rects.push(r);
      }
    }
    const u = unionAll(rects);
    if (!u) return null;
    return { x0: u.x0 - pad, y0: u.y0 - pad, x1: u.x1 + pad, y1: u.y1 + pad };
  }

  /** 并集；丢弃 null/非法项；无有效项返回 null */
  function unionAll(rects) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    let any = false;
    for (const r of (rects || [])) {
      if (!r) continue;
      const a = Number(r.x0), b = Number(r.y0), c = Number(r.x1), d = Number(r.y1);
      if (![a, b, c, d].every(Number.isFinite)) continue;
      if (c < a || d < b) continue;
      any = true;
      if (a < x0) x0 = a;
      if (b < y0) y0 = b;
      if (c > x1) x1 = c;
      if (d > y1) y1 = d;
    }
    return any ? { x0, y0, x1, y1 } : null;
  }

  /** 两矩形是否相交（含 eps 容差；eps>0 时把 b 外扩 eps 再判） */
  function overlaps(a, b, eps) {
    if (!a || !b) return false;
    const e = isNum(eps) ? eps : 0;
    return a.x0 <= b.x1 + e && b.x0 <= a.x1 + e && a.y0 <= b.y1 + e && b.y0 <= a.y1 + e;
  }

  /**
   * 当前视口在画布 UV 中的矩形：片元 badgeUv = (uv − offset) / scale，
   * 视口 uv ∈ [0,1]² ⇒ badgeUv ∈ [−ox/sx, (1−ox)/sx] × [−oy/sy, (1−oy)/sy]。
   * @param scale  [sx, sy]
   * @param offset [ox, oy]
   */
  function viewRect(scale, offset) {
    const sx = Math.max(1e-6, Number(scale && scale[0]) || 1e-6);
    const sy = Math.max(1e-6, Number(scale && scale[1]) || 1e-6);
    const ox = Number(offset && offset[0]) || 0;
    const oy = Number(offset && offset[1]) || 0;
    return { x0: -ox / sx, y0: -oy / sy, x1: (1 - ox) / sx, y1: (1 - oy) / sy };
  }

  /**
   * 把框的旋转 AABB 钳到画布 0..1（±pad）。越界量回写到未旋转 rect 的 x/y（原地改并返回）。
   * 框 AABB 大于画布时对齐左/上边（不强制收缩，避免破坏大框语义）。
   * @deprecated 2026-12-03 起文本可移动范围改为「与图案层一致」，请用 clampToDragBounds。
   *   本函数保留只是为了兼容既有测试与历史快照；新代码禁止调用。
   * @param {object} rect {x,y,w,h}
   * @param {number} rotation 度
   * @param {number} pad 容差（默认 0）
   */
  function clampToCanvas(rect, rotation, pad) {
    if (!rect) return rect;
    const r = boxRect({ rect, rotation });
    if (!r) return rect;
    const p = isNum(pad) ? pad : 0;
    let dx = 0, dy = 0;
    if (r.x1 - r.x0 <= 1 + 2 * p) {
      if (r.x0 < -p) dx = -p - r.x0;
      else if (r.x1 > 1 + p) dx = 1 + p - r.x1;
    } else dx = -p - r.x0;
    if (r.y1 - r.y0 <= 1 + 2 * p) {
      if (r.y0 < -p) dy = -p - r.y0;
      else if (r.y1 > 1 + p) dy = 1 + p - r.y1;
    } else dy = -p - r.y0;
    rect.x += dx; rect.y += dy;
    return rect;
  }

  /* 图案层的可移动半幅（main.dragLayers 用它钳 transform）。 */
  const DRAG_LIMIT_PX2048 = 2048;
  const DRAG_LIMIT_UV = DRAG_LIMIT_PX2048 / 2048;   /* = 1.0 */

  /* 文本框的可移动半幅（2026-12-07 v2 收敛）：0.62 → 框中心可在画布 12%~88% 间移动。
   *
   * 为什么比图案层更紧：文本像素来自 atlas，而 atlas 域恒为画布 0..1
   * （扩域会破坏烘焙密度，见 text-bake.compositeAtlas 顶部注释）。若沿用 1.0，
   * 框中心可跑到 -0.5~1.5，文字会整体落在 0..1 之外 → 片元丢弃 →
   * 看起来「被底座切断」甚至「完全看不见」。
   * 收敛到 0.62 后，配合「取景纳入文本包围盒」，文字在任何可取位置都完整可见。
   *
   * 取舍：这是「文字始终可见」与「能拖多远」的平衡。若要支持文字远离画布，
   * 正确做法是按方案 B 让 bakeBox 的密度与 atlas 域同步，而不是放开本常量。 */
  const TEXT_DRAG_LIMIT_UV = 0.62;

  /**
   * 把文本框可移动位置钳到可移动范围（2026-12-03，G4；2026-12-07 改为文本专用半幅）。
   *
   * 判据是框中心落在 [0.5 ± limitUv] 内，而不是 AABB 的四条边：
   * 图案层的钳制对象是 transform.x/y（即图案中心）；若文本按 AABB 边钳制，
   * 大框会比小框更早被拦住，手感就不一致了。
   *
   * 旋转不影响位置边界：boxRect 的中心来自未旋转 rect（cx = x + w/2），
   * 旋转只改变 AABB 的半宽半高。因此这里不需要三角函数。
   *
   * @param {{x:number,y:number,w:number,h:number}} rect 未旋转的框矩形（UV）
   * @param {number} rotation 旋转角（度）—— 保留形参以对齐既有调用点签名，不影响结果
   * @param {number} [limitUv] 可移动半幅（UV），默认 TEXT_DRAG_LIMIT_UV
   * @returns {object} 原地修改后的 rect
   */
  function clampToDragBounds(rect, rotation, limitUv) {
    if (!rect) return rect;
    const L = isNum(limitUv) && limitUv >= 0 ? limitUv : TEXT_DRAG_LIMIT_UV;
    const w = Number(rect.w) || 0, h = Number(rect.h) || 0;
    const cx = (Number(rect.x) || 0) + w / 2;
    const cy = (Number(rect.y) || 0) + h / 2;
    const nx = Math.min(0.5 + L, Math.max(0.5 - L, cx));
    const ny = Math.min(0.5 + L, Math.max(0.5 - L, cy));
    rect.x += nx - cx;
    rect.y += ny - cy;
    return rect;
  }

  /**
   * 组拖拽：把一组框**按组统一平移**钳到可移动范围内（2026-12-03）。
   * 逐框独立钳制会把组挤变形，故取组内所有框的最大越界量，统一施加同一位移。
   * @param {{rect:object}[]} boxes 框数组（每个元素需有 .rect）
   * @param {number} [limitUv]
   * @returns {number} 实际施加的统一位移量 {dx, dy}
   */
  function clampGroupToDragBounds(boxes, limitUv) {
    const L = isNum(limitUv) && limitUv >= 0 ? limitUv : TEXT_DRAG_LIMIT_UV;
    const list = (boxes || []).filter(b => b && b.rect);
    if (!list.length) return { dx: 0, dy: 0 };
    let dx = 0, dy = 0;
    for (const b of list) {
      const r = b.rect;
      const w = Number(r.w) || 0, h = Number(r.h) || 0;
      const cx = (Number(r.x) || 0) + w / 2;
      const cy = (Number(r.y) || 0) + h / 2;
      if (cx > 0.5 + L) dx = Math.min(dx, 0.5 + L - cx);
      else if (cx < 0.5 - L) dx = Math.max(dx, 0.5 - L - cx);
      if (cy > 0.5 + L) dy = Math.min(dy, 0.5 + L - cy);
      else if (cy < 0.5 - L) dy = Math.max(dy, 0.5 - L - cy);
    }
    if (dx || dy) for (const b of list) { b.rect.x += dx; b.rect.y += dy; }
    return { dx, dy };
  }

  NS.textExtent = {
    contentExtent, unionAll, overlaps, viewRect, boxRect, clampToCanvas, boxHasContent,
    DRAG_LIMIT_PX2048, DRAG_LIMIT_UV, TEXT_DRAG_LIMIT_UV,
    clampToDragBounds, clampGroupToDragBounds,
    DEFAULTS,
  };
})();
