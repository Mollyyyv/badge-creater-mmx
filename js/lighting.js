/*!
 * lighting.js — 光照系统（JS 侧：主光方向 / 补光方向换算）
 * 光照 GLSL（Blinn-Phong + 菲涅尔 + 全息色散）已内联到 index.html 的
 * <script type="x-shader/x-fragment" id="badge-fragment-shader"> 中。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  NS.lighting = {
    /* 拖拽圆盘指针 → 主光方向（指针距圆心 = 仰角，角度 = 方位角） */
    lightDirFromPointer(px, py) {
      const r = Math.min(1, Math.hypot(px, py));
      const el = (1 - r) * Math.PI / 2;
      const inv = r > 1e-6 ? 1 / r : 0;
      const ce = Math.cos(el);
      return [px * inv * ce, py * inv * ce, Math.sin(el)];
    },

    /* 对角补光：与主光相对布置，低仰角 */
    fillDirFrom(mainDir) {
      const ce = Math.cos(25 * Math.PI / 180);
      const se = Math.sin(25 * Math.PI / 180);
      const len = Math.hypot(mainDir[0], mainDir[1]) || 1;
      return [-mainDir[0] / len * ce, -mainDir[1] / len * ce, se];
    },
  };
})();
