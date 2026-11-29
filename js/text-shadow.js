/*!
 * text-shadow.js — 文本阴影（单层灰色复制偏移）的模型：参数换算 + 偏移 + 光照读数
 *
 * 纯函数，无 DOM / Pixi（可 Node 单测）。片元 textShadowMask() 与本文件 project() 同式，
 * 常量表 CONST 是两侧唯一真源（test-text-shadow.cjs 守护）。
 *
 * 模型（单层，2026-11-28 简化）：
 *   阴影 = 文本副本沿「光源对面」偏移一次采样得到的覆盖度。
 *   方位角定方向 dir = −normalize(L.xy)；仰角定距离 dist = maxDist × cos(仰角)。
 *   cos(仰角) = |L.xy|；顶光(仰角90°)距离 0、贴地(仰角0°)距离 = maxDist。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  const CONST = {
    maxDistPx: 48,        /* 默认「最大偏移距离」px@2048（= 旧 lenMaxPx） */
    maxDistCap: 120,      /* 硬上限（与历史滑块一致） */
    alphaDefault: 0.55,
    alphaCap: 0.8,
    grayDefault: [0.45, 0.45, 0.45],  /* 中性灰（用户要灰色） */
    ratioToPx: 80,        /* 旧 maxLenRatio × 80 = px@2048（迁移用） */
  };

  const num = (v, d) => (typeof v === 'number' && isFinite(v)) ? v : d;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  /**
   * 阴影参数换算（旧 key → 新 key 一次完成；越界一律 clamp）。
   * @param {object} shadowState state.textShadow
   * @returns {{on:boolean, maxDistPx:number, alpha:number, color:number[], offsetUv:number[]}}
   */
  function params(shadowState) {
    const s = shadowState || {};
    let maxDist;
    if (typeof s.maxDist === 'number' && isFinite(s.maxDist)) maxDist = s.maxDist;
    else if (typeof s.maxLenRatio === 'number' && isFinite(s.maxLenRatio)) maxDist = s.maxLenRatio * CONST.ratioToPx;
    else if (typeof s.len === 'number' && isFinite(s.len)) maxDist = s.len;
    else maxDist = CONST.maxDistPx;
    maxDist = clamp(num(maxDist, CONST.maxDistPx), 0, CONST.maxDistCap);

    const alpha = clamp(num(s.alpha, CONST.alphaDefault), 0, CONST.alphaCap);
    const c = Array.isArray(s.color) ? s.color : CONST.grayDefault;
    const norm = v => clamp(num(v, 0) > 1 ? num(v, 0) / 255 : num(v, 0), 0, 1);
    const color = [norm(c[0]), norm(c[1]), norm(c[2])];
    const offsetUv = [clamp(num(s.offsetX, 0), -1, 1), clamp(num(s.offsetY, 0), -1, 1)];
    return { on: s.on !== false, maxDistPx: maxDist, alpha, color, offsetUv };
  }

  /**
   * 单层偏移：由光向与最大偏移求「屏幕阴影方向 + 偏移距离」。
   * @param {number[]} lightDir 单位向量 [x, y, z]（y 屏幕向下、z 朝观察者）
   * @param {number} maxDistPx 最大偏移距离 px@2048（仰角=0° 时的偏移）
   * @returns {{dirUv:[number,number], distUv:number}}
   */
  function project(lightDir, maxDistPx) {
    const d = Array.isArray(lightDir) ? lightDir : [0, 0, 1];
    const hx = num(d[0], 0), hy = num(d[1], 0);
    const hl = Math.hypot(hx, hy);               /* = cos(仰角) */
    /* 正上方光（hl≈0）：距离 0、方向取 (0,-1)（避免 0/0） */
    if (hl <= 1e-4) return { dirUv: [0, -1], distUv: 0 };
    const dirUv = [-hx / hl, -hy / hl];          /* 光源对面 */
    const distPx = Math.max(0, num(maxDistPx, CONST.maxDistPx)) * hl;   /* maxDist × cos(仰角) */
    return { dirUv, distUv: distPx / 2048 };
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
