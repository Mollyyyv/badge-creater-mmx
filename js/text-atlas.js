/*!
 * text-atlas.js — 文本合成图分辨率选择（纯函数，无 DOM/Canvas 依赖）
 *
 * v3（2026-12-03 抗栅格化）：分辨率不再只看字号，而是按「设备像素密度」反推。
 *
 * 为什么要按密度反推：
 *   图集是「每 UV 多少像素」的采样源；屏幕是「每 UV 多少设备像素」的显示面。
 *   图集密度 < 屏幕密度时，放大就是在放大像素 —— 这就是用户看到的栅格化。
 *   旧公式 need = (fontSize + stroke) × 2 与 DPR / 缩放完全无关，是常量，
 *   所以屏幕密度随放大线性增长时必然欠采样（1024/800 视口下约 9 倍放大即不足 1:1）。
 *
 * 密度 = viewDensity × dpr，其中 viewDensity = baseFit × zoom（由渲染器给出）。
 * 连续变化会导致连续重烘，故量化到 DISCRETE_STEPS 的 5 档（1/2/4/8/16 倍）。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  function nextPow2(n) {
    let p = 1024;
    while (p < n && p < 8192) p *= 2;
    return p;
  }

  /* 档位边界（左闭右开）：密度 ≥ 边界 → 取下一个倍率 */
  const DISCRETE_STEPS = [0.5, 1, 2, 4];
  const FACTORS = [1, 2, 4, 8, 16];

  /**
   * 密度 → 分辨率倍率（离散档，避免连续重烘）。
   * @param {number} density viewDensity × dpr
   * @returns {number} 1 | 2 | 4 | 8 | 16
   */
  function densityFactor(density) {
    const d = Number(density);
    if (!isFinite(d) || d < DISCRETE_STEPS[0]) return FACTORS[0];
    let i = 0;
    while (i < DISCRETE_STEPS.length && d >= DISCRETE_STEPS[i]) i++;
    return FACTORS[i];
  }

  /* 硬件上限：锁 4096（主控裁决 Q5：8192 会在低端机吃满显存） */
  const HARD_CAP = 4096;

  /**
   * boxes: [{rect:{w,h}, fontSize, stroke:{width}}]；maxTextureSize: gl MAX_TEXTURE_SIZE
   * opts: { viewDensity?: number, dpr?: number }
   *
   * v2（画布全域）：atlas 覆盖画布 0..1，分辨率需求只取决于字号与描边，与框宽无关。
   * v3（抗栅格化）：再叠加密度档位 —— `res = max(2048 × factor, (fontSize + stroke) × 2)`。
   *
   * 兼容红线：opts 缺省时 viewDensity 取 0.5 → factor = 1 → 与 v2 行为逐输入相同。
   * @returns {number} 2 的幂，1024..min(HARD_CAP, maxTextureSize)
   */
  function resolveTextAtlasRes(boxes, maxTextureSize, opts) {
    const o = opts || {};
    /* 兼容红线：opts 完全缺省（旧调用）时不做密度抬升，与 v2 逐输入相同。
     * 只有显式传入 opts 的新调用方（main.js / exporter.js）才按密度档位抬分辨率。 */
    const hasOpts = !!opts && (typeof o.viewDensity === 'number' || typeof o.dpr === 'number');
    const viewDensity = (typeof o.viewDensity === 'number' && isFinite(o.viewDensity)) ? o.viewDensity : 0.5;
    const dpr = (typeof o.dpr === 'number' && isFinite(o.dpr) && o.dpr > 0) ? o.dpr : 1;

    const list = (boxes || []).filter(Boolean);
    let need = 2048;
    if (list.length) {
      for (const b of list) {
        const fs = Number(b.fontSize) || 64;
        const st = Number(b.stroke && b.stroke.width) || 0;
        need = Math.max(need, Math.ceil((fs + st) * 2));
      }
    }
    /* 密度档位：高密度把图集密度抬到不低于屏幕密度 */
    if (hasOpts) need = Math.max(need, 2048 * densityFactor(viewDensity * dpr));

    const cap = Math.max(1024, Math.min(HARD_CAP, Number(maxTextureSize) || HARD_CAP));
    return Math.min(nextPow2(need), cap);
  }

  NS.textAtlas = { resolveTextAtlasRes, nextPow2, densityFactor, DISCRETE_STEPS, HARD_CAP };
})();
