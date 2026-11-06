/*!
 * matrix.js — SVG 2D 仿射变换
 * 矩阵为行主序 6 元组 [a, b, c, d, e, f]，对应：
 *   | a c e |
 *   | b d f |
 *   | 0 0 1 |
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  function identity() { return [1, 0, 0, 1, 0, 0]; }

  // m1 · m2（先施加 m2 再施加 m1）
  function multiply(m1, m2) {
    const a1 = m1[0], b1 = m1[1], c1 = m1[2], d1 = m1[3], e1 = m1[4], f1 = m1[5];
    const a2 = m2[0], b2 = m2[1], c2 = m2[2], d2 = m2[3], e2 = m2[4], f2 = m2[5];
    return [
      a1 * a2 + c1 * b2,
      b1 * a2 + d1 * b2,
      a1 * c2 + c1 * d2,
      b1 * c2 + d1 * d2,
      a1 * e2 + c1 * f2 + e1,
      b1 * e2 + d1 * f2 + f1,
    ];
  }

  function apply(m, x, y) {
    return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  }

  // 解析 SVG transform 属性字符串
  function parseTransform(str) {
    let m = identity();
    if (!str) return m;
    const re = /(\w+)\s*\(([^)]*)\)/g;
    let match;
    while ((match = re.exec(str))) {
      const name = match[1];
      const args = match[2].trim().split(/[\s,]+/).filter(Boolean).map(Number);
      let t = null;
      switch (name) {
        case 'translate':
          t = args.length > 1 ? [1, 0, 0, 1, args[0], args[1]] : [1, 0, 0, 1, args[0], 0];
          break;
        case 'scale':
          t = args.length > 1 ? [args[0], 0, 0, args[1], 0, 0] : [args[0], 0, 0, args[0], 0, 0];
          break;
        case 'rotate': {
          const rad = (args[0] || 0) * Math.PI / 180;
          const cos = Math.cos(rad), sin = Math.sin(rad);
          if (args.length > 2) {
            const cx = args[1], cy = args[2];
            t = [cos, sin, -sin, cos, cx - cos * cx + sin * cy, cy - sin * cx - cos * cy];
          } else {
            t = [cos, sin, -sin, cos, 0, 0];
          }
          break;
        }
        case 'skewX':
          t = [1, 0, Math.tan((args[0] || 0) * Math.PI / 180), 1, 0, 0];
          break;
        case 'skewY':
          t = [1, Math.tan((args[0] || 0) * Math.PI / 180), 0, 1, 0, 0];
          break;
        case 'matrix':
          if (args.length >= 6) t = args.slice(0, 6);
          break;
      }
      if (t) m = multiply(m, t);
    }
    return m;
  }

  NS.matrix = { identity, multiply, apply, parseTransform };
})();
