/*!
 * svg-path-contours.js — 从 path 命令提取闭合轮廓（自包含实现，接口兼容 mattdesl/svg-path-contours，MIT）
 * 功能：
 *  1. contoursFromCommands(cmds, tolerance) → [{ points: [x0,y0,x1,y1,...], closed: bool }]
 *     - 曲线（C/S/Q/T）自适应 de Casteljau 细分，扁平化容差 tolerance（用户单位）
 *     - 圆弧（A/a）先转换为三次贝塞尔再细分
 *     - 未显式 Z 的填充子路径在填充语义下视为闭合（closed 标记保留原始信息）
 *  2. arcToCubics(...) — SVG 端点参数化圆弧 → 三次贝塞尔（每段 ≤90°）
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  /* ---------- 几何工具 ---------- */

  // 点到线段距离
  function pointSegDist(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 > 1e-12 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  }

  // 三次贝塞尔：控制点是否足够贴近弦
  function cubicFlat(c, tol) {
    return Math.max(
      pointSegDist(c[2], c[3], c[0], c[1], c[6], c[7]),
      pointSegDist(c[4], c[5], c[0], c[1], c[6], c[7])
    ) <= tol;
  }

  // 迭代细分三次贝塞尔，输出折线点（不含起点，含终点）
  function flattenCubic(x0, y0, x1, y1, x2, y2, x3, y3, tol, out) {
    const stack = [[x0, y0, x1, y1, x2, y2, x3, y3, 0]];
    while (stack.length) {
      const c = stack.pop();
      if (c[8] >= 24 || cubicFlat(c, tol)) { // 最大深度防退化
        out.push(c[6], c[7]);
        continue;
      }
      const m01x = (c[0] + c[2]) / 2, m01y = (c[1] + c[3]) / 2;
      const m12x = (c[2] + c[4]) / 2, m12y = (c[3] + c[5]) / 2;
      const m23x = (c[4] + c[6]) / 2, m23y = (c[5] + c[7]) / 2;
      const m012x = (m01x + m12x) / 2, m012y = (m01y + m12y) / 2;
      const m123x = (m12x + m23x) / 2, m123y = (m12y + m23y) / 2;
      const mx = (m012x + m123x) / 2, my = (m012y + m123y) / 2;
      stack.push([mx, my, m123x, m123y, m23x, m23y, c[6], c[7], c[8] + 1]);
      stack.push([c[0], c[1], m01x, m01y, m012x, m012y, mx, my, c[8] + 1]);
    }
  }

  // 二次贝塞尔 → 三次贝塞尔
  function quadToCubic(x0, y0, qx, qy, x1, y1) {
    return [
      x0, y0,
      x0 + (2 / 3) * (qx - x0), y0 + (2 / 3) * (qy - y0),
      x1 + (2 / 3) * (qx - x1), y1 + (2 / 3) * (qy - y1),
      x1, y1,
    ];
  }

  /* ---------- 圆弧 → 三次贝塞尔 ---------- */

  function angle2(ux, uy, vx, vy) {
    return Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  }

  function ellipsePoint(cx, cy, rx, ry, cp, sp, t) {
    const ct = Math.cos(t), st = Math.sin(t);
    return [cx + rx * ct * cp - ry * st * sp, cy + rx * ct * sp + ry * st * cp];
  }

  function ellipseDeriv(rx, ry, cp, sp, t) {
    const ct = Math.cos(t), st = Math.sin(t);
    return [-rx * st * cp - ry * ct * sp, -rx * st * sp + ry * ct * cp];
  }

  // SVG 端点参数化圆弧（F.6.5）→ 三次贝塞尔数组（每段圆心角 ≤ 90°）
  function arcToCubics(x1, y1, rx, ry, phiDeg, largeArcFlag, sweepFlag, x2, y2) {
    rx = Math.abs(rx); ry = Math.abs(ry);
    if (rx < 1e-6 || ry < 1e-6 || (x1 === x2 && y1 === y2)) {
      return [[x1, y1, x1, y1, x2, y2, x2, y2]];
    }
    const phi = phiDeg * Math.PI / 180;
    const cp = Math.cos(phi), sp = Math.sin(phi);
    const dx2 = (x1 - x2) / 2, dy2 = (y1 - y2) / 2;
    const x1p = cp * dx2 + sp * dy2;
    const y1p = -sp * dx2 + cp * dy2;

    // 半径过小时放大
    let lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
    if (lambda > 1) { const s = Math.sqrt(lambda); rx *= s; ry *= s; }

    const rx2 = rx * rx, ry2 = ry * ry;
    const num = rx2 * ry2 - rx2 * y1p * y1p - ry2 * x1p * x1p;
    const den = rx2 * y1p * y1p + ry2 * x1p * x1p;
    const co = (largeArcFlag === sweepFlag ? -1 : 1) * Math.sqrt(Math.max(0, num / den));
    const cxp = (co * rx * y1p) / ry;
    const cyp = (-co * ry * x1p) / rx;
    const cx = cp * cxp - sp * cyp + (x1 + x2) / 2;
    const cy = sp * cxp + cp * cyp + (y1 + y2) / 2;

    const ux = (x1p - cxp) / rx, uy = (y1p - cyp) / ry;
    const vx = (-x1p - cxp) / rx, vy = (-y1p - cyp) / ry;
    const theta = angle2(1, 0, ux, uy);
    let dtheta = angle2(ux, uy, vx, vy);
    if (!sweepFlag && dtheta > 0) dtheta -= 2 * Math.PI;
    if (sweepFlag && dtheta < 0) dtheta += 2 * Math.PI;

    const segs = Math.max(1, Math.ceil(Math.abs(dtheta) / (Math.PI / 2)));
    const delta = dtheta / segs;
    const k = (4 / 3) * Math.tan(delta / 4);

    const cubics = [];
    let t = theta, px = x1, py = y1;
    for (let i = 0; i < segs; i++) {
      const t1 = t + delta;
      const p3 = ellipsePoint(cx, cy, rx, ry, cp, sp, t1);
      const d0 = ellipseDeriv(rx, ry, cp, sp, t);
      const d1 = ellipseDeriv(rx, ry, cp, sp, t1);
      cubics.push([px, py, px + k * d0[0], py + k * d0[1], p3[0] - k * d1[0], p3[1] - k * d1[1], p3[0], p3[1]]);
      px = p3[0]; py = p3[1]; t = t1;
    }
    return cubics;
  }

  /* ---------- 轮廓提取 ---------- */

  function contoursFromCommands(cmds, tolerance) {
    const contours = [];
    let cur = null;
    let cx = 0, cy = 0;      // 当前点
    let sx = 0, sy = 0;      // 子路径起点
    let prevCubic = null;    // S 命令反射参考（上次三次曲线的控制点）
    let prevQuad = null;     // T 命令反射参考

    const pushCur = () => { if (cur) contours.push(cur); cur = null; };
    const ensure = () => { if (!cur) { cur = { points: [cx, cy], closed: false }; } };
    const addPt = (x, y) => { cur.points.push(x, y); cx = x; cy = y; };
    const lineTo = (x, y) => { ensure(); addPt(x, y); };
    const appendFlatten = (cubic) => {
      ensure();
      const pts = [];
      flattenCubic(cubic[0], cubic[1], cubic[2], cubic[3], cubic[4], cubic[5], cubic[6], cubic[7], tolerance, pts);
      for (let i = 0; i < pts.length; i += 2) addPt(pts[i], pts[i + 1]);
    };

    for (const cmd of cmds) {
      const op = cmd[0];
      switch (op) {
        case 'M': case 'm': {
          let x = cmd[1], y = cmd[2];
          if (op === 'm') { x += cx; y += cy; }
          pushCur();
          cur = { points: [x, y], closed: false };
          cx = x; cy = y; sx = x; sy = y;
          prevCubic = null; prevQuad = null;
          break;
        }
        case 'L': lineTo(cmd[1], cmd[2]); break;
        case 'l': lineTo(cx + cmd[1], cy + cmd[2]); break;
        case 'H': lineTo(cmd[1], cy); break;
        case 'h': lineTo(cx + cmd[1], cy); break;
        case 'V': lineTo(cx, cmd[1]); break;
        case 'v': lineTo(cx, cy + cmd[1]); break;

        case 'C': case 'c': case 'S': case 's': {
          let x1, y1, x2, y2, x3, y3;
          if (op === 'C') {
            x1 = cmd[1]; y1 = cmd[2]; x2 = cmd[3]; y2 = cmd[4]; x3 = cmd[5]; y3 = cmd[6];
          } else if (op === 'c') {
            x1 = cx + cmd[1]; y1 = cy + cmd[2]; x2 = cx + cmd[3]; y2 = cy + cmd[4]; x3 = cx + cmd[5]; y3 = cy + cmd[6];
          } else if (op === 'S') {
            x2 = cmd[3]; y2 = cmd[4]; x3 = cmd[5]; y3 = cmd[6];
            x1 = prevCubic ? 2 * cx - prevCubic[4] : cx;
            y1 = prevCubic ? 2 * cy - prevCubic[5] : cy;
          } else {
            x2 = cx + cmd[3]; y2 = cy + cmd[4]; x3 = cx + cmd[5]; y3 = cy + cmd[6];
            x1 = prevCubic ? 2 * cx - prevCubic[4] : cx;
            y1 = prevCubic ? 2 * cy - prevCubic[5] : cy;
          }
          appendFlatten([cx, cy, x1, y1, x2, y2, x3, y3]);
          prevCubic = [cx, cy, x1, y1, x2, y2, x3, y3];
          prevQuad = null;
          break;
        }

        case 'Q': case 'q': case 'T': case 't': {
          let qx, qy, x1, y1;
          if (op === 'Q') {
            qx = cmd[1]; qy = cmd[2]; x1 = cmd[3]; y1 = cmd[4];
          } else if (op === 'q') {
            qx = cx + cmd[1]; qy = cy + cmd[2]; x1 = cx + cmd[3]; y1 = cy + cmd[4];
          } else if (op === 'T') {
            x1 = cmd[1]; y1 = cmd[2];
            qx = prevQuad ? 2 * cx - prevQuad[2] : cx;
            qy = prevQuad ? 2 * cy - prevQuad[3] : cy;
          } else {
            x1 = cx + cmd[1]; y1 = cy + cmd[2];
            qx = prevQuad ? 2 * cx - prevQuad[2] : cx;
            qy = prevQuad ? 2 * cy - prevQuad[3] : cy;
          }
          appendFlatten(quadToCubic(cx, cy, qx, qy, x1, y1));
          prevQuad = [cx, cy, qx, qy, x1, y1];
          prevCubic = null;
          break;
        }

        case 'A': case 'a': {
          let rx = cmd[1], ry = cmd[2], phi = cmd[3], laf = cmd[4], sf = cmd[5], x2 = cmd[6], y2 = cmd[7];
          if (op === 'a') { x2 += cx; y2 += cy; }
          for (const cb of arcToCubics(cx, cy, rx, ry, phi, laf, sf, x2, y2)) {
            appendFlatten(cb);
            prevCubic = cb;
          }
          prevQuad = null;
          break;
        }

        case 'Z': case 'z': {
          if (cur) { cur.closed = true; pushCur(); }
          cx = sx; cy = sy;
          prevCubic = null; prevQuad = null;
          break;
        }
      }
    }
    pushCur();
    return contours.filter(c => c.points.length >= 6);
  }

  NS.svgPathContours = { contoursFromCommands, arcToCubics };
})();
