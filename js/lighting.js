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

    /* 光照盘读数（纯函数）：方位角（0° = 正上，顺时针为正）/ 仰角（0..90°） */
    azElFromPointer(px, py) {
      const x = px, y = py;                  /* 光照盘：y 向下 */
      let az;
      /* 屏幕 y 向下：正上方指针 (0,-1) → 0°，右侧 (1,0) → 90°，正下方 (0,1) → 180°，左侧 → -90° */
      if (Math.abs(x) < 1e-9 && Math.abs(y) < 1e-9) az = 0;
      else az = Math.atan2(x, -y) * 180 / Math.PI;
      if (Math.abs(az) > 180) az = az - Math.sign(az) * 360;
      const r = Math.min(1, Math.hypot(px, py));
      return { azimuth: az, elevation: 90 - r * 90 };
    },
  };
})();
