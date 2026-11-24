/*!
 * text-warp.js — 框内字形级仿射弯曲（P0：上弯 / 下弯）
 * 输入/输出均为 layoutInRect 的字形数组（x/y 框内 UV，angle 弧度）；
 * 不做位图重采样，导出与预览共用同一套字形坐标。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  function warpGlyphs(glyphs, box) {
    const st = (box && box.layout) || {};
    const kind = st.kind;
    if (kind !== 'archUp' && kind !== 'archDown') return glyphs;
    if (!glyphs || !glyphs.length) return glyphs;
    const strength = clamp((st.strength == null ? 50 : Number(st.strength)) / 100, 0, 1);
    if (strength <= 0.001) return glyphs;
    const arcDeg = clamp(Number(st.arcAngle == null ? 60 : st.arcAngle), 10, 180);
    const span = arcDeg * Math.PI / 180 * strength;
    if (span < 1e-4) return glyphs;
    const R = 1 / span;   // 弧长 = 1，保证首尾不出框
    const sign = kind === 'archUp' ? 1 : -1;
    return glyphs.map(g => {
      const dx = clamp(g.x - 0.5, -0.5, 0.5);
      const t = clamp(dx / R, -1, 1);
      const phi = Math.asin(t);
      const lift = R - Math.sqrt(Math.max(0, R * R - dx * dx));
      return {
        ...g,
        x: clamp(0.5 + R * phi, 0, 1),
        y: g.y + sign * lift,
        angle: (g.angle || 0) + sign * phi,
      };
    });
  }

  NS.textWarp = { warpGlyphs };
})();
