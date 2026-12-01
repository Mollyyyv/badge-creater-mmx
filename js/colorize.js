/*!
 * colorize.js — 自动配色（一键填色）纯函数模块
 *
 * 契约（见 plan/2026-12-01_单图案填色与自动配色方案/03-auto-colorize.md §2）：
 *  · 纯函数：不读 window.Badge.state / DOM / 时间 / 随机数；同输入必然同输出
 *  · 颜色只来自 js/palettes.js 的 5 套 × 7 色（不新增色板）
 *  · 配色原则：到图案中心的归一化距离分组 + 同组内 id 跳 3 位错开 → 相邻区域不同色
 *  · 三个候选 V0 均衡 / V1 更浅（明度由远及近）/ V2 更深（色相轮转起点），
 *    用 CIEDE2000 邻接加权分挑选，只有明显更优（≥ 0.15）才替换 V0
 *  · sig 前缀 c1 为算法版本号：任何公式变更必须升到 c2，旧 sig 自动失效（显示「需重新套用」）
 *
 * 依赖：window.Badge.palettes（必须在 palettes.js 之后加载）
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  const ALGO_VERSION = 'c1';
  /** 邻接判定：两区域 bbox 中心距离 ≤ ADJ_RATIO × dmax 即为"视觉相邻" */
  const ADJ_RATIO = 0.14;
  /** 候选替换阈值：V1/V2 的分数领先 V0 至少这么多才采纳 */
  const REPLACE_MARGIN = 0.15;
  /** 同距离组内 id 错开位数 = floor(7/2)，保证相邻 id 不取相邻色 */
  const SPACING = 3;

  /* ---------------- 哈希 ---------------- */

  /** FNV-1a 32 位（与 main.js 的 svgSig 哈希不同名、不同用途） */
  function hashSeed(str) {
    const s = String(str == null ? '' : str);
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
  }

  /* ---------------- 签名 ---------------- */

  /**
   * 自动配色签名：覆盖「图案内容 + 区域数 + 方案 + 种子」四项。
   * 任一变化都意味着"这套配色不再是对应图案的答案"。
   */
  function colorizeSignature(p) {
    const q = p || {};
    return ALGO_VERSION + ':' + (q.svgSig || '') + ':' + (q.count | 0) + ':' + (q.schemeId || '') + ':' + (Number(q.seed) >>> 0);
  }

  /* ---------------- 色彩数学 ---------------- */

  function hexToRgb(hex) {
    if (typeof hex !== 'string') return null;
    const m = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim());
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  /** sRGB → CIELAB（D65）；与 plan/2026-11-25_图案层材质预设优化方案/tools/material-math.cjs 同式 */
  function srgbToLab(rgb) {
    const f = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    const r = f(rgb[0]), g = f(rgb[1]), b = f(rgb[2]);
    const X = (r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047;
    const Y = r * 0.2126 + g * 0.7152 + b * 0.0722;
    const Z = (r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883;
    const g2 = t => (t > 0.008856 ? Math.cbrt(t) : (7.787 * t + 16 / 116));
    const fx = g2(X), fy = g2(Y), fz = g2(Z);
    return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
  }

  /** CIEDE2000 色差 */
  function deltaE00(lab1, lab2) {
    const L1 = lab1[0], a1 = lab1[1], b1 = lab1[2];
    const L2 = lab2[0], a2 = lab2[1], b2 = lab2[2];
    const C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2);
    const Cb = (C1 + C2) / 2;
    const G = 0.5 * (1 - Math.sqrt(Math.pow(Cb, 7) / (Math.pow(Cb, 7) + Math.pow(25, 7))));
    const a1p = (1 + G) * a1, a2p = (1 + G) * a2;
    const C1p = Math.hypot(a1p, b1), C2p = Math.hypot(a2p, b2);
    const h1p = (Math.atan2(b1, a1p) * 180 / Math.PI + 360) % 360;
    const h2p = (Math.atan2(b2, a2p) * 180 / Math.PI + 360) % 360;
    const dLp = L2 - L1, dCp = C2p - C1p;
    let dhp = 0;
    if (C1p * C2p !== 0) { dhp = h2p - h1p; if (dhp > 180) dhp -= 360; else if (dhp < -180) dhp += 360; }
    const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin(dhp * Math.PI / 360);
    const Lbp = (L1 + L2) / 2, Cbp = (C1p + C2p) / 2;
    let hbp;
    if (C1p * C2p === 0) hbp = h1p + h2p;
    else if (Math.abs(h1p - h2p) > 180) hbp = (h1p + h2p + 360) / 2;
    else hbp = (h1p + h2p) / 2;
    const T = 1 - 0.17 * Math.cos((hbp - 30) * Math.PI / 180) + 0.24 * Math.cos(2 * hbp * Math.PI / 180)
      + 0.32 * Math.cos((3 * hbp + 6) * Math.PI / 180) - 0.20 * Math.cos((4 * hbp - 63) * Math.PI / 180);
    const dTheta = 30 * Math.exp(-Math.pow((hbp - 275) / 25, 2));
    const Rc = 2 * Math.sqrt(Math.pow(Cbp, 7) / (Math.pow(Cbp, 7) + Math.pow(25, 7)));
    const Sl = 1 + 0.015 * Math.pow(Lbp - 50, 2) / Math.sqrt(20 + Math.pow(Lbp - 50, 2));
    const Sc = 1 + 0.045 * Cbp, Sh = 1 + 0.015 * Cbp * T;
    const Rt = -Math.sin(2 * dTheta * Math.PI / 180) * Rc;
    const l = dLp / Sl, c = dCp / Sc, h = dHp / Sh;
    return Math.sqrt(l * l + c * c + h * h + Rt * c * h);
  }

  /* ---------------- 候选生成 ---------------- */

  function schemeColors(schemeId) {
    const P = NS.palettes;
    if (!P || typeof P.colorList !== 'function') return null;
    const list = P.colorList(schemeId);
    return list && list.length ? list : P.colorList('china');
  }

  function bboxCenter(b, fallback) {
    if (!b || b.length < 4) return fallback.slice();
    return [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
  }

  /**
   * 生成某一候选的 fills。
   * @param colors  方案色列表（长度 n，通常 7）
   * @param regions 区域数组（可缺项）
   * @param opts    { seed, variant, res, centerUv, count }
   */
  function applyScheme(colors, regions, opts) {
    const o = opts || {};
    const n = colors && colors.length ? colors.length : 0;
    if (!n) return {};
    const variant = o.variant === 1 || o.variant === 2 ? o.variant : 0;
    const res = o.res > 0 ? o.res : 1024;
    const cuv = Array.isArray(o.centerUv) ? o.centerUv : [0.5, 0.5];
    const center = [cuv[0] * res, cuv[1] * res];
    const list = Array.isArray(regions) ? regions : [];

    /* 预计算：每区域的归一化距离 dk */
    const infos = [];
    let dmax = 0;
    for (let i = 0; i < list.length; i++) {
      const r = list[i];
      if (!r || !Number.isFinite(r.id) || r.id < 1) continue;
      const c = bboxCenter(r.bbox, center);
      const d = Math.hypot(c[0] - center[0], c[1] - center[1]);
      if (d > dmax) dmax = d;
      infos.push({ id: r.id, d });
    }
    if (!(dmax > 0)) dmax = 1;

    const variantBase = variant === 1 ? 17 : variant === 2 ? 34 : 0;
    const baseIdx = ((Number(o.seed) >>> 0) + variantBase) % n;
    const rotIdx = variant === 2 ? 3 : 0;

    const idxOf = (id, dk) => {
      /* V1：明度由远及近 → 距离组反向 */
      const gRaw = Math.round(dk * (n - 1));
      const g = variant === 1 ? (n - 1) - gRaw : gRaw;
      return (baseIdx + g + ((id - 1) * SPACING) + rotIdx) % n;
    };

    const fills = {};
    const seen = new Set();
    for (const info of infos) {
      const dk = Math.max(0, Math.min(1, info.d / dmax));
      const hex = colors[idxOf(info.id, dk)];
      if (typeof hex === 'string' && /^#[0-9a-fA-F]{6}$/.test(hex)) fills[String(info.id)] = hex.toLowerCase();
      seen.add(info.id);
    }
    /* 漏项补齐：regionGraph 未登记但 region.count 里有的 id（只按 id 取色，dk=0） */
    const count = Number.isFinite(o.count) && o.count > 0 ? Math.floor(o.count) : 0;
    for (let id = 1; id <= count; id++) {
      if (seen.has(id)) continue;
      const hex = colors[idxOf(id, 0)];
      if (typeof hex === 'string' && /^#[0-9a-fA-F]{6}$/.test(hex)) fills[String(id)] = hex.toLowerCase();
    }
    return fills;
  }

  /* ---------------- 候选评分 ---------------- */

  /**
   * 邻接加权平均 ΔE00。返回 [S0, S1, S2]，无邻接对时返回 null。
   * 邻接对：两区域 bbox 中心距离 ≤ ADJ_RATIO × dmax。
   */
  function scoreVariants(regions, fillsList) {
    const list = Array.isArray(regions) ? regions.filter(r => r && Number.isFinite(r.id) && r.bbox) : [];
    if (list.length < 2) return null;
    const cs = list.map(r => bboxCenter(r.bbox, [0, 0]));
    let dmax = 0;
    for (const c of cs) {
      const d = Math.hypot(c[0] - 512, c[1] - 512);
      if (d > dmax) dmax = d;
    }
    if (!(dmax > 0)) dmax = 1;
    const limit = ADJ_RATIO * dmax;
    const pairs = [];
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const d = Math.hypot(cs[i][0] - cs[j][0], cs[i][1] - cs[j][1]);
        if (d <= limit) pairs.push([list[i].id, list[j].id]);
      }
    }
    if (!pairs.length) return null;
    const out = [0, 0, 0];
    for (let v = 0; v < 3; v++) {
      const f = fillsList[v] || {};
      let sum = 0, used = 0;
      for (const p of pairs) {
        const h1 = f[String(p[0])], h2 = f[String(p[1])];
        if (!h1 || !h2) continue;
        const lab1 = srgbToLab(hexToRgb(h1)), lab2 = srgbToLab(hexToRgb(h2));
        if (!lab1 || !lab2) continue;
        sum += deltaE00(lab1, lab2);
        used++;
      }
      out[v] = used ? sum / used : 0;
    }
    return out;
  }

  /** 候选选择：只有明显更优（≥ REPLACE_MARGIN）才替换 V0 */
  function pickVariant(scores) {
    if (!scores || !Array.isArray(scores)) return 0;
    const s0 = Number(scores[0]) || 0, s1 = Number(scores[1]) || 0, s2 = Number(scores[2]) || 0;
    if (s1 - s0 >= REPLACE_MARGIN && s1 > s2) return 1;
    if (s2 - s0 >= REPLACE_MARGIN && s2 >= s1) return 2;
    return 0;
  }

  /* ---------------- 主入口 ---------------- */

  /**
   * 生成一套配色。
   * @param p { regions, count, schemeId, seed, variant?, res?, centerUv? }
   * @returns { fills, variant, seed, sig, scores } | null
   */
  function colorize(p) {
    const q = p || {};
    const count = Number.isFinite(q.count) ? Math.floor(q.count) : 0;
    if (!(count > 0)) return null;
    const colors = schemeColors(q.schemeId);
    if (!colors) return null;
    const seed = (Number(q.seed) >>> 0) || 0;
    const regions = Array.isArray(q.regions) ? q.regions : [];
    const base = { seed, res: q.res, centerUv: q.centerUv, count };

    const cands = [0, 1, 2].map(v => applyScheme(colors, regions, Object.assign({ variant: v }, base)));
    let variant;
    if (q.variant === 0 || q.variant === 1 || q.variant === 2) {
      variant = q.variant;
    } else {
      variant = pickVariant(scoreVariants(regions, cands));
    }
    const fills = cands[variant];
    const sig = colorizeSignature({
      svgSig: q.svgSig || '', count, schemeId: q.schemeId, seed,
    });
    return {
      fills,
      variant,
      seed,
      sig,
      scores: q.variant == null ? scoreVariants(regions, cands) : null,
    };
  }

  NS.colorize = {
    colorize, colorizeSignature, applyScheme, pickVariant, hashSeed,
    hexToRgb, srgbToLab, deltaE00,
    ALGO_VERSION, ADJ_RATIO, REPLACE_MARGIN, SPACING,
    _test: { scoreVariants, bboxCenter, schemeColors },
  };
})();
