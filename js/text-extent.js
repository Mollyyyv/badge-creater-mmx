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

  NS.textExtent = { contentExtent, unionAll, overlaps, viewRect, boxRect, clampToCanvas, DEFAULTS };
})();
