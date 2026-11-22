/*!
 * text-layout.js — 统一路径布字引擎（直排 / 弧排 / 贝塞尔收敛为「沿弧长布字」）
 * 纯函数，无 DOM / Pixi 依赖；字宽测量通过注入的 measure 回调（Node 用桩）。
 * 坐标一律为徽章 UV（0..1）；角度单位：度数入参（startDeg/endDeg），弧度内部。
 * 角度约定（全工程统一）：0° = 正上方，角度增大 = 顺时针。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  /* 弧排：极角顺时针，0° = 正上方（与 anchor 极坐标角度约定一致）；center 可选（默认 0.5,0.5）。
   * 屏幕坐标 y 向下：顺时针角度 d 的单位方向 = (sin d, −cos d) */
  function arcPath(r, startDeg, endDeg, n, center) {
    const out = [];
    if (n < 2) n = 2;
    const cx = center ? center[0] : 0.5;
    const cy = center ? center[1] : 0.5;
    const rad = d => d * Math.PI / 180;
    const a0 = rad(startDeg);
    const a1 = rad(endDeg);
    const L = Math.abs(r * (a1 - a0));
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      const a = a0 + (a1 - a0) * t;
      out.push({ x: cx + Math.sin(a) * r, y: cy - Math.cos(a) * r, s: L * t });
    }
    return out;
  }

  function linePath(x0, y0, x1, y1, n) {
    const out = [];
    if (n < 2) n = 2;
    const L = Math.hypot(x1 - x0, y1 - y0);
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      out.push({ x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t, s: L * t });
    }
    return out;
  }

  /* 三次贝塞尔：points = [[x,y]×4]；其他点数退化为折线 */
  function bezierPath(points, n) {
    const p = points || [];
    if (p.length < 2) return [];
    const seg = p.length - 1;
    const out = [];
    if (n < 2) n = 2;
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1) * seg;
      const k = Math.min(Math.floor(t), seg - 1);
      const u = t - k;
      let x, y;
      if (seg === 3) {
        const a = p[0], b = p[1], c = p[2], d = p[3];
        x = (1 - u) * (1 - u) * (1 - u) * a[0] + 3 * (1 - u) * (1 - u) * u * b[0] + 3 * (1 - u) * u * u * c[0] + u * u * u * d[0];
        y = (1 - u) * (1 - u) * (1 - u) * a[1] + 3 * (1 - u) * (1 - u) * u * b[1] + 3 * (1 - u) * u * u * c[1] + u * u * u * d[1];
      } else {
        x = p[k][0] + (p[k + 1][0] - p[k][0]) * u;
        y = p[k][1] + (p[k + 1][1] - p[k][1]) * u;
      }
      out.push({ x, y, s: 0 });
    }
    let s = 0;
    for (let i = 0; i < out.length; i++) {
      if (i > 0) s += Math.hypot(out[i].x - out[i - 1].x, out[i].y - out[i - 1].y);
      out[i].s = s;
    }
    return out;
  }

  function sampleAt(pathPts, s) {
    if (!pathPts || !pathPts.length) return null;
    if (s <= pathPts[0].s) return pathPts[0];
    const last = pathPts[pathPts.length - 1];
    if (s >= last.s) return last;
    for (let i = 1; i < pathPts.length; i++) {
      if (pathPts[i].s >= s) {
        const a = pathPts[i - 1], b = pathPts[i];
        const k = (b.s - a.s) < 1e-9 ? 0 : (s - a.s) / (b.s - a.s);
        return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, s };
      }
    }
    return last;
  }

  NS.textLayout = { arcPath, linePath, bezierPath, sampleAt, _test: { arcPath, linePath, bezierPath } };
})();
