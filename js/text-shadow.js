/*!
 * text-shadow.js — 平涂阴影（slot 7）的模型：参数换算 + 斜投影 + 光照读数
 *
 * 纯函数，无 DOM / Pixi（可 Node 单测）。片元 textShadowProj() 与本文件 project() 同式，
 * 常量表 CONST 是两侧唯一真源（test-text-shadow.cjs 守护）。
 *
 * 物理（正视图、平行光、字悬浮在底板平面上方 H）：
 *   设光仰角 θ（与水平面夹角），则 L.z = sinθ、|L.xy| = cosθ，斜投影长度 = H / tanθ；
 *   屏幕位移 Δ = −normalize(L.xy) · H / tanθ = −normalize(L.xy) · H · cosθ / sinθ。
 *   仰角越低（越斜）拖影越长；正上方光（L.xy≈0）拖影归零；近水平光（L.z→0）拖影最长并被上限截断。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  const CONST = {
    lenMaxPx: 48,        /* 默认「最大投影长度」（px@2048）= 0.6 × 80 */
    lenMaxRatioCap: 2,   /* maxLenRatio 上限（0..2 → 0..160px） */
    maxPx: 120,          /* 硬上限（与历史滑块一致） */
    blurDefault: 0.5,
    alphaDefault: 0.55,
    alphaCap: 0.8,
    sinTMin: 0.06,       /* |L.xy| 下限，防除零；≈3.44° 仰角 */
    slope: 1.6,          /* 阴影色视觉斜率 */
    wrapThreshold: 0.25, /* blur 超过它才做 ±15° 角度环绕 */
    wrapHalfAngle: 0.26, /* ≈15° */
    stepsMin: 4,
    stepsMax: 8,
    ratioToPx: 80,       /* maxLenRatio × 80 = px@2048 */
    fontScaleRef: 96,    /* lenScale = clamp(fontSize / 96, 0.5, 2) */
    /* F4 材质轻投影：与平涂阴影同方向，但更短更淡（只在 lightOn 时叠加到材质字上） */
    lightScaleRatio: 0.35,
    lightAlphaRatio: 0.5,
  };

  const num = (v, d) => (typeof v === 'number' && isFinite(v)) ? v : d;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  /**
   * 阴影参数换算（旧 key → 新 key 一次完成；越界一律 clamp）。
   * @param {object} shadowState state.textShadow
   * @param {number} maxFontSizePx 可见框最大字号（px@2048），用于 lenScale
   * @returns {{on:boolean, lenMaxPx:number, lenScale:number, blur:number, alpha:number, color:number[], offsetUv:number[], steps:number}}
   */
  function params(shadowState, maxFontSizePx) {
    const s = shadowState || {};
    let ratio;
    if (typeof s.maxLenRatio === 'number' && isFinite(s.maxLenRatio)) ratio = s.maxLenRatio;
    else if (typeof s.len === 'number' && isFinite(s.len)) ratio = s.len / CONST.ratioToPx;
    else ratio = CONST.lenMaxPx / CONST.ratioToPx;
    ratio = clamp(num(ratio, 0.6), 0, CONST.lenMaxRatioCap);

    let blur;
    if (typeof s.blur === 'number' && isFinite(s.blur)) blur = s.blur;
    else if (typeof s.soft === 'number' && isFinite(s.soft)) blur = s.soft / 40;
    else blur = CONST.blurDefault;
    blur = clamp(num(blur, CONST.blurDefault), 0, 1);

    const alpha = clamp(num(s.alpha, CONST.alphaDefault), 0, CONST.alphaCap);
    // eslint-disable-next-line no-nested-ternary
    const fs = num(maxFontSizePx, CONST.fontScaleRef);
    const lenScale = clamp(fs / CONST.fontScaleRef, 0.5, 2);
    const c = Array.isArray(s.color) ? s.color : [0, 0, 0];
    const norm = v => clamp(num(v, 0) > 1 ? num(v, 0) / 255 : num(v, 0), 0, 1);
    const color = [norm(c[0]), norm(c[1]), norm(c[2])];
    const offsetUv = [clamp(num(s.offsetX, 0), -1, 1), clamp(num(s.offsetY, 0), -1, 1)];
    return {
      on: s.on !== false,
      lenMaxPx: ratio * CONST.ratioToPx,
      lenScale,
      blur,
      alpha,
      color,
      offsetUv,
      steps: Math.round(CONST.stepsMin + (CONST.stepsMax - CONST.stepsMin) * blur),
      /* F4：材质字轻投影（默认关闭，避免干扰「文本材质与图案层一致」的判据） */
      lightOn: s.lightOn === true,
      lightScaleRatio: CONST.lightScaleRatio,
      lightAlphaRatio: CONST.lightAlphaRatio,
    };
  }

  /**
   * 斜投影：由光向与长度求「屏幕阴影方向 + 长度」。
   * @param {number[]} lightDir 单位向量 [x, y, z]（y 屏幕向下、z 朝观察者）
   * @param {number} lenMaxPx uTextShadowLenMax
   * @param {number} lenScale uTextShadowLenScale
   * @returns {{dirUv:[number,number], lenPx:number, sinT:number}}
   */
  function project(lightDir, lenMaxPx, lenScale) {
    const d = Array.isArray(lightDir) ? lightDir : [0, 0, 1];
    const lz = clamp(num(d[2], 1), 0, 1);
    const hx = num(d[0], 0), hy = num(d[1], 0);
    const hlen = Math.hypot(hx, hy);
    /* 正上方光（hlen≈0）：几何上无投影 → 长度 0、方向取 (0,-1)（避免 0/0） */
    if (hlen <= 1e-4) return { dirUv: [0, -1], lenPx: 0, sinT: CONST.sinTMin };
    /* 方向 = 光源反方向 */
    const dirUv = [-hx / hlen, -hy / hlen];
    const sinT = Math.max(hlen, CONST.sinTMin);
    const L = Math.max(0, num(lenMaxPx, CONST.lenMaxPx)) * clamp(num(lenScale, 1), 0.5, 2);
    /* 斜投影：L/tanθ = L·cosθ / sinθ；|L.xy| = cosθ，L.z = sinθ */
    const lenPx = clamp(L * sinT / Math.max(lz, 1e-4), 0, CONST.maxPx);
    return { dirUv, lenPx, sinT };
  }

  /* 方位角/仰角读数：方位 = atan2(x, −y)（0 = 正上，顺时针为正），仰角 = asin(z) */
  function azElOf(lightDir) {
    const d = Array.isArray(lightDir) ? lightDir : [0, 0, 1];
    const az = Math.atan2(num(d[0], 0), -num(d[1], 0)) * 180 / Math.PI;
    const el = Math.asin(clamp(num(d[2], 1), -1, 1)) * 180 / Math.PI;
    return { azimuth: az, elevation: el };
  }

  NS.textShadow = { CONST, params, project, azElOf };
})();
