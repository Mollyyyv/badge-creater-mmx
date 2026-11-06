/*!
 * contours.js — 路径轮廓提取与分类模块
 * 流程：parse-svg-path 解析 d → svg-path-contours 提取折线轮廓 →
 *       按 fill-rule 语义区分外轮廓 / 镂空轮廓（同一 path 内嵌套深度为奇数 → 镂空）
 * 输出：外轮廓集合、镂空集合、包围盒、徽章中心与半径（供纹路与倒角使用）
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};
  const M = NS.matrix;

  /* ---------- 几何工具 ---------- */

  // 射线法点包含测试（even-odd），pts 为 [x0,y0,x1,y1,...]
  function pointInPolygon(px, py, pts) {
    let inside = false;
    for (let i = 0, j = pts.length - 2; i < pts.length; j = i, i += 2) {
      const xi = pts[i], yi = pts[i + 1], xj = pts[j], yj = pts[j + 1];
      if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
    return inside;
  }

  function bboxOf(pts) {
    let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
    for (let i = 0; i < pts.length; i += 2) {
      if (pts[i] < minx) minx = pts[i];
      if (pts[i] > maxx) maxx = pts[i];
      if (pts[i + 1] < miny) miny = pts[i + 1];
      if (pts[i + 1] > maxy) maxy = pts[i + 1];
    }
    return minx === Infinity ? null : [minx, miny, maxx, maxy];
  }

  function unionBBox(a, b) {
    if (!a) return b ? b.slice() : null;
    if (!b) return a.slice();
    return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
  }

  /* ---------- 主流程 ---------- */

  /**
   * @param entries svg-parser 输出的图形条目（仅填充的 path 参与轮廓分类）
   * @param tol 曲线扁平化容差（用户单位），建议 = maxDim/2048 * 0.4
   */
  function extract(entries, tol) {
    const outers = [];
    const holes = [];
    let allBBox = null;
    let outerBBox = null;

    for (const entry of entries) {
      if (entry.kind !== 'path' || !entry.fill) continue; // 描边不参与外轮廓倒角

      const cmds = NS.parseSvgPath(entry.d);
      const polys = NS.svgPathContours.contoursFromCommands(cmds, tol);

      // 变换到最终坐标，并按 path 分组
      const group = [];
      for (const poly of polys) {
        if (poly.points.length < 6) continue;
        const pts = [];
        for (let i = 0; i < poly.points.length; i += 2) {
          const p = M.apply(entry.m, poly.points[i], poly.points[i + 1]);
          pts.push(p[0], p[1]);
        }
        group.push(pts);
      }

      // 同一 path 内：被其他子轮廓包含奇数次 → 镂空（evenodd / nonzero 常规情形）
      for (const pts of group) {
        const bb = bboxOf(pts);
        if (!bb) continue;
        allBBox = unionBBox(allBBox, bb);
        let depth = 0;
        for (const other of group) {
          if (other === pts) continue;
          if (pointInPolygon(pts[0], pts[1], other)) depth++;
        }
        if (depth % 2 === 1) {
          holes.push(pts);
        } else {
          outers.push(pts);
          outerBBox = unionBBox(outerBBox, bb);
        }
      }
    }

    if (!allBBox) {
      return { outers: [], holes: [], outerBBox: null, allBBox: null, center: null, radius: 0, hasOuter: false };
    }

    const bb = outerBBox || allBBox;
    const center = [(bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2];
    const radius = Math.hypot((bb[2] - bb[0]) / 2, (bb[3] - bb[1]) / 2);
    return { outers, holes, outerBBox, allBBox, center, radius, hasOuter: outers.length > 0 };
  }

  NS.contours = { extract, pointInPolygon, bboxOf, unionBBox };
})();
