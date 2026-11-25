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

  /* boxes: [{rect:{w,h}, fontSize}]；maxTextureSize: gl MAX_TEXTURE_SIZE */
  function resolveTextAtlasRes(boxes, maxTextureSize) {
    let need = 2048;
    for (const b of (boxes || [])) {
      if (!b) continue;
      const r = b.rect || {};
      const fs = Number(b.fontSize) || 64;
      need = Math.max(
        need,
        Math.ceil((Number(r.w) || 0) * 2048),
        Math.ceil((Number(r.h) || 0) * 2048),
        Math.ceil(fs * 2)
      );
    }
    const cap = Math.max(1024, Math.min(4096, Number(maxTextureSize) || 4096));
    return Math.min(nextPow2(need), cap);
  }

  NS.textAtlas = { resolveTextAtlasRes, nextPow2 };
})();
