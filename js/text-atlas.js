/*!
 * text-atlas.js — 文本合成图分辨率选择（纯函数，无 DOM/Canvas 依赖）
 * 目标：大字号/大框不再固定 1024；默认 2048，按需 4096；受 GPU 上限约束。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  function nextPow2(n) {
    let p = 1024;
    while (p < n && p < 8192) p *= 2;
    return p;
  }

  /* boxes: [{rect:{w,h}, fontSize, stroke:{width}}]；maxTextureSize: gl MAX_TEXTURE_SIZE
   * v2（画布全域方案 D2）：atlas 覆盖画布 0..1，分辨率需求**只取决于字号与描边**，
   * 与框宽无关（框再宽也不会让字更清晰，只会把 1/2048 的网格拉伸）。
   * 至少有 2048 的下限（10 位距离精度，保证法线/描边不出现台阶）；上限 4096 或 GPU 上限。 */
  function resolveTextAtlasRes(boxes, maxTextureSize) {
    const list = (boxes || []).filter(Boolean);
    let need = 2048;
    if (list.length) {
      for (const b of list) {
        const fs = Number(b.fontSize) || 64;
        const st = Number(b.stroke && b.stroke.width) || 0;
        need = Math.max(need, Math.ceil((fs + st) * 2));
      }
    }
    const cap = Math.max(1024, Math.min(4096, Number(maxTextureSize) || 4096));
    return Math.min(nextPow2(need), cap);
  }

  NS.textAtlas = { resolveTextAtlasRes, nextPow2 };
})();
