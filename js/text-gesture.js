/*!
 * text-gesture.js — 文本框手势纯函数（旋转/缩放）
 * 只做几何，不碰 DOM / 状态，便于 Node 自测与 selection-overlay 复用。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  /* 指针相对框中心的角度：0° = 正上，顺时针为正 */
  function angleOf(dx, dy) {
    return Math.atan2(dx, -dy) * 180 / Math.PI;
  }

  /* 归一化到 (-180, 180] */
  function normalizeDeg(deg) {
    let d = Number(deg) || 0;
    d = ((d + 180) % 360 + 360) % 360 - 180;
    return d === -180 ? 180 : d;
  }

  function snapAngle(deg, step) {
    const s = step || 15;
    return Math.round(Number(deg) / s) * s;
  }

  /**
   * 增量旋转：按下时记录 startRotation 与 startPointer，之后只加角度差。
   * 这样抓在手柄任意位置都不会跳角。
   * @param startRotation 手势开始时的 rotation（度）
   * @param startPointer  按下点相对中心的 angleOf（度）
   * @param currentPointer 当前点相对中心的 angleOf（度）
   * @param snap 是否吸附到 15°（绝对角度吸附，与 PPT 一致）
   */
  function rotationFromDrag(startRotation, startPointer, currentPointer, snap) {
    let delta = normalizeDeg(currentPointer - startPointer);
    let a = normalizeDeg((Number(startRotation) || 0) + delta);
    if (snap) a = normalizeDeg(snapAngle(a, 15));
    return a;
  }

  /* 组选旋转：矩形中心绕组心旋转，返回新的 x/y（宽高不变） */
  function groupBounds(rects) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const r of (rects || [])) {
      if (!r) continue;
      minX = Math.min(minX, r.x); minY = Math.min(minY, r.y);
      maxX = Math.max(maxX, r.x + r.w); maxY = Math.max(maxY, r.y + r.h);
    }
    if (!isFinite(minX)) return { x: 0, y: 0, w: 0, h: 0, cx: 0, cy: 0 };
    return { x: minX, y: minY, w: maxX - minX, h: maxY - minY, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
  }

  function rotateRectAround(rect, center, deltaDeg) {
    const r = rect || { x: 0, y: 0, w: 0.2, h: 0.1 };
    const rad = (Number(deltaDeg) || 0) * Math.PI / 180;
    const c = Math.cos(rad), s = Math.sin(rad);
    const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
    const dx = cx - center.cx, dy = cy - center.cy;
    const nx = center.cx + c * dx - s * dy;
    const ny = center.cy + s * dx + c * dy;
    return { x: nx - r.w / 2, y: ny - r.h / 2, w: r.w, h: r.h };
  }

  /* 缩放 → 字号/字形伸缩（公式唯一真源，UI 只消费） */
  function scalePlan(kx, ky, baseFont, baseStretchX, baseStretchY) {
    const f = Math.sqrt(Math.max(0.02, kx) * Math.max(0.02, ky));
    return {
      fontScale: f,
      fontSize: Math.max(8, Math.min(400, (Number(baseFont) || 64) * f)),
      stretchX: Math.max(0.25, Math.min(4, (Number(baseStretchX) || 1) * kx / f)),
      stretchY: Math.max(0.25, Math.min(4, (Number(baseStretchY) || 1) * ky / f)),
    };
  }

  /* 弧顶手柄：上下拖动 → 拱高 0..100（向上拖增大） */
  function archCurvatureFromDrag(startCurvature, dyPx, frameHPx) {
    const h = Math.max(40, Number(frameHPx) || 200);
    return clamp((Number(startCurvature) || 0) - (Number(dyPx) || 0) / h * 120, 0, 100);
  }

  /* 环字半径手柄：径向拖动 → 半径 0.05..0.49 */
  function ringRadiusFromDrag(startRadius, dxPx, frameWPx) {
    const w = Math.max(40, Number(frameWPx) || 200);
    return clamp((Number(startRadius) || 0.35) + (Number(dxPx) || 0) / w * 0.5, 0.05, 0.49);
  }

  /* 字体倾斜手柄：横向拖动 → -45..45 */
  function skewFromDrag(startSkew, dxPx, frameWPx) {
    const w = Math.max(40, Number(frameWPx) || 200);
    return clamp((Number(startSkew) || 0) + (Number(dxPx) || 0) / w * 90, -45, 45);
  }

  /**
   * 缩放手柄几何。默认自由缩放；Shift + 角手柄保持宽高比。
   * 不修改 fontSize（PPT 缩放文本框不改字号）。
   * @param rect  {x,y,w,h}（UV，未旋转）
   * @param handle 'nw','n','ne','e','se','s','sw','w'
   * @param dx,dy  指针位移（UV）
   * @param rotation 当前旋转（度）
   * @param shift  是否等比例
   * @param min    最小尺寸（UV）
   */
  function resizeRect(rect, handle, dx, dy, rotation, shift, min) {
    const r = rect || { x: 0, y: 0, w: 0.2, h: 0.1 };
    const h = String(handle || '');
    const hx = h.includes('e') ? 1 : (h.includes('w') ? -1 : 0);
    const hy = h.includes('s') ? 1 : (h.includes('n') ? -1 : 0);
    const rad = (Number(rotation) || 0) * Math.PI / 180;
    const c = Math.cos(rad), s = Math.sin(rad);
    const lx = c * dx + s * dy;
    const ly = -s * dx + c * dy;
    const MIN = min == null ? 0.004 : min;

    let nw = r.w + hx * lx;
    let nh = r.h + hy * ly;
    nw = clamp(nw, MIN, 4);
    nh = clamp(nh, MIN, 4);

    /* Shift + 角手柄：保持原宽高比 */
    if (shift && hx !== 0 && hy !== 0) {
      const k = Math.max(0.05, Math.max(nw / r.w, nh / r.h));
      nw = clamp(r.w * k, MIN, 4);
      nh = clamp(r.h * k, MIN, 4);
    }

    const cx0 = r.x + r.w / 2, cy0 = r.y + r.h / 2;
    /* 固定点的世界坐标：对边/对角（局部） */
    const ax = cx0 + c * (-hx * r.w / 2) - s * (-hy * r.h / 2);
    const ay = cy0 + s * (-hx * r.w / 2) + c * (-hy * r.h / 2);
    /* 新中心：从固定点到新对边的中点 */
    const ncx = ax + c * (hx * nw / 2) - s * (hy * nh / 2);
    const ncy = ay + s * (hx * nw / 2) + c * (hy * nh / 2);

    return {
      rect: { x: ncx - nw / 2, y: ncy - nh / 2, w: nw, h: nh },
      scaleX: nw / r.w,
      scaleY: nh / r.h,
    };
  }

  NS.textGesture = {
    angleOf, normalizeDeg, snapAngle, rotationFromDrag, resizeRect,
    archCurvatureFromDrag, ringRadiusFromDrag, skewFromDrag,
    groupBounds, rotateRectAround, scalePlan,
  };
})();
