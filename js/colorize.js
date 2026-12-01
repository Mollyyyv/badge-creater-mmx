/*!
 * colorize.js — 自动配色（一键填色）纯函数模块
 *
 * 契约（见 plan/2026-12-01_20套配色体系与智能填色方案/）：
 *  · 纯函数：不读 window.Badge.state / DOM / 时间 / 随机数；同输入必然同输出
 *  · 颜色来自 js/palettes.js 的 20 套 × 8 色
 *  · v3 起：按「相邻不同色」分配（图着色 / DSATUR）——
 *    用区域 bbox 建邻接图，尽量让相邻区域颜色不同；8 色全部参与，
 *    不再按图案形状/类别选色，也不做对称填色
 *  · sig 前缀 c3 为算法版本号：旧 c1/c2 签名自动失效（显示「需重新套用」）
 *
 * 依赖：window.Badge.palettes（必须在 colorize.js 之前加载）
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  const ALGO_VERSION = 'c3';
  /** 邻接判定：两区域 bbox 中心距离 ≤ ADJ_RATIO × dmax 即为"视觉相邻"（assignSequential 用） */
  const ADJ_RATIO = 0.14;
  /** 候选替换阈值：V1/V2 的分数领先 V0 至少这么多才采纳 */
  const REPLACE_MARGIN = 0.15;
  /** 同距离组内 id 错开位数 = floor(7/2)，保证相邻 id 不取相邻色 */
  const SPACING = 3;
  /** 「看得出区别」的色差下限（ΔE00）：优先挑与邻居差值 ≥ 它的颜色 */
  const DISTINCT_DE = 20;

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
   * 自动配色签名：覆盖「图案内容 + 区域数 + 方案 + 种子」。
   * v3：不再有对称开关，签名回到 5 段（前缀 c3 已足以让旧结果失效）。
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
    const id = (typeof P.normalizeId === 'function') ? P.normalizeId(schemeId) : schemeId;
    const list = P.colorList(id);
    if (list && list.length) return list;
    return P.colorList(P.SCHEMES && P.SCHEMES[0] ? P.SCHEMES[0].id : 'dunhuang');
  }

  function bboxCenter(b, fallback) {
    if (!b || b.length < 4) return fallback.slice();
    return [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
  }

  /**
   * v1 的顺序轮转算法（保留作为回退与对照测试）。
   * 默认路径是 assignAdjacent（相邻不同色）。
   * @param colors  方案色列表
   * @param regions 区域数组（可缺项）
   * @param opts    { seed, variant, res, centerUv, count }
   */
  function assignSequential(colors, regions, opts) {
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

  /* ---------------- 相邻不同色分配（唯一分配入口） ----------------
   * 需求（2026-12-01 第三轮）：取消对称填色；不再按图案形状/类别选色；
   * 改为「尽量保证相邻的区域颜色不一样」。
   *
   * 做法 = 图着色（graph coloring）：
   *   1. 建邻接图：两区域 bbox **接触带**足够长才算相邻（见 adjacent）
   *   2. DSATUR 顺序着色：优先处理"可选色最少"的区域
   *   3. 候选色按「与已着色邻居的最小色差」挑，取第一个不冲突的
   *   4. 无可用色时（色数 < 邻居数）退回色差最大者，保证不崩
   */

  /* 相邻判定：两 bbox 的**重叠矩形**在两个方向上都够厚，才算真的挨着。
   *
   * 不能用"bbox 有重叠即相邻"：外框/大背景的 bbox 覆盖整张图，
   * 会和所有区域都重叠 —— 那样所有填充区都被迫用同一个颜色（实测就是全图同色）。
   * 也不能只看重叠矩形的短边：外框 vs 某个填色块，重叠矩形就是该块本身，
   * 短边等于块的短边 → 照样全连通。
   *
   * 所以要求"两个方向的重叠**都**达到较小区域的 MIN_TOUCH"：
   *   - 外框 vs 内部块：块本身两个方向都够厚 → 相邻（正确，块确实贴外框内侧）
   *   - 九宫格上下两块：只在 x 方向重叠，y 方向重叠为 0 → 不相邻……但它们是相邻的！
   * 因此分两类判：
   *   ①「接触」：沿某一轴几乎不重叠（|gap| ≤ pad），另一轴重叠够长 → 上下/左右贴边
   *   ②「包含」：两轴重叠都厚，且较小块有 ≥ COVER 的比例落在较大块里，
   *      并且**较小块不是中心嵌块**（不碰到较大块的中心）→ 小块贴在大块内壁上，相邻
   *
   * 「中心嵌块」是关键：星形/放射图案的中心圆、徽章里层层包裹的核心，
   * bbox 完全落在外圈里，但视觉上它们是"最里面那一层"，
   * 只要它没和外圈贴住（中间还隔着一圈），就不该判相邻 ——
   * 否则所有辐条都经中心连成一团，被迫共用一个颜色（实测全图 2 色）。
   */
  const MIN_TOUCH = 0.25;   // 接触带 / 包含区 至少占较小区域短边的比例
  const COVER = 0.35;       // 小块被大块 bbox 覆盖的比例下限
  const INNER_MARGIN = 0.15; // 小块离大块中心小于 该比例×大块短边 → 视为中心嵌块，不判相邻

  function _shortEdge(b) { return Math.min(b[2] - b[0], b[3] - b[1]); }
  function _area(b) { return Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]); }
  function _center(b) { return [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]; }

  /* 中心嵌块判定：小块的 bbox 中心和 big 的 bbox 中心几乎重合 →
   * 它是"被包在正中间的那一层"，和外壁之间还隔着别的东西，
   * 视觉上不是贴边，不该判相邻。
   * 贴着外壁的块中心离 big 中心很远（差出半个 big 尺寸），正常判相邻。
   * 容差 = big 短边 × INNER_MARGIN —— 只跟 big 有关：
   * 用小块尺寸算容差会让"任何小块都包含自己的中心"，把所有小块全判成嵌块。 */
  function _isEmbedded(small, big) {
    const sw = small[2] - small[0], sh = small[3] - small[1];
    const [bcx, bcy] = _center(big);
    const scx = small[0] + sw / 2, scy = small[1] + sh / 2;
    const tol = _shortEdge(big) * INNER_MARGIN;
    return Math.abs(bcx - scx) <= tol && Math.abs(bcy - scy) <= tol;
  }

  function adjacent(a, b, pad) {
    const A = a.bbox, B = b.bbox;
    if (!A || !B) return false;
    const areaA = _area(A), areaB = _area(B);
    const smaller = Math.min(_shortEdge(A), _shortEdge(B));
    if (!(smaller > 0) || !(areaA > 0) || !(areaB > 0)) return false;
    const touchMin = smaller * MIN_TOUCH;

    /* 两轴的真实间距（>0 表示分离，≤0 表示重叠） */
    const gapX = Math.max(A[0] - B[2], B[0] - A[2]);
    const gapY = Math.max(A[1] - B[3], B[1] - A[3]);
    if (gapX > pad || gapY > pad) return false;      // 有一轴离得太远，根本不挨着

    const ow = Math.min(A[2], B[2]) - Math.max(A[0], B[0]);
    const oh = Math.min(A[3], B[3]) - Math.max(A[1], B[1]);

    /* ① 接触：一轴几乎不重叠（gap ≈ 0），另一轴重叠够长 → 上下 / 左右贴边 */
    if (oh < touchMin && ow >= touchMin) return true;
    if (ow < touchMin && oh >= touchMin) return true;

    /* ② 包含：较小块有相当比例落在较大块里。只有"明显更小"的一方会走这条 */
    if (ow <= 0 || oh <= 0) return false;
    const bigIsB = areaB > areaA;
    const smallBox = bigIsB ? A : B;
    const bigBox = bigIsB ? B : A;
    if ((ow * oh) / Math.min(areaA, areaB) < COVER) return false;
    if (_isEmbedded(smallBox, bigBox)) return false;
    return true;
  }

  /* 邻接表。
   *
   * 一个区域若 bbox 圈住了**几乎所有**别的区域的中心，它就是包住整张图的底板/外框背景
   * （实测 1362 区域的图上出现过单点 1286 个邻居）。这种底板靠 bbox 判相邻必然过连通，
   * 它本来就该用背景色、不该参与"相邻不同色"约束 —— 否则整张图被迫挤成一个色。
   *
   * 判据用"圈住了多少别的区域的中心"，而不是"度数多大"：
   * 度数大也可能只是密集图案里的普通一块（星形的辐条就度数很高），不能一刀砍。 */
  const HUB_COVER = 0.6;
  /** 底板面积下限（占全图 bbox 面积的比例）：太小的一定不是底板 */
  const HUB_AREA = 0.5;

  function _containsPoint(bb, x, y) {
    return x > bb[0] && x < bb[2] && y > bb[1] && y < bb[3];
  }

  function buildAdjacency(regions, res) {
    const n = regions.length;
    const pad = Math.max(2, Math.round((res || 1024) * 0.008));
    const adj = [];
    for (let i = 0; i < n; i++) adj.push([]);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        if (adjacent(regions[i], regions[j], pad)) { adj[i].push(j); adj[j].push(i); }
      }
    }
    /* 断开"包住全图的底板"节点：必须同时满足
     *   ① 圈住了 ≥ HUB_COVER 比例的区域中心
     *   ② 自己的 bbox 面积 ≥ HUB_AREA 比例的全图面积（底板一定很大）
     * 只满足 ① 的不算 —— 星形图案的正中那块也会圈住周围一切，
     * 但它是需要参与配色的普通区域。 */
    if (n > 3) {
      const centers = regions.map(r => _center(r.bbox));
      const need = Math.max(3, Math.ceil((n - 1) * HUB_COVER));
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const r of regions) {
        const b = r.bbox;
        if (b[0] < x0) x0 = b[0]; if (b[1] < y0) y0 = b[1];
        if (b[2] > x1) x1 = b[2]; if (b[3] > y1) y1 = b[3];
      }
      const canvasArea = Math.max(1, (x1 - x0) * (y1 - y0));
      const hub = [];
      for (let i = 0; i < n; i++) {
        const bb = regions[i].bbox;
        if (_area(bb) / canvasArea < HUB_AREA) { hub.push(false); continue; }
        let inside = 0;
        for (let j = 0; j < n; j++) {
          if (j === i) continue;
          if (_containsPoint(bb, centers[j][0], centers[j][1])) inside++;
        }
        hub.push(inside >= need);
      }
      if (hub.some(Boolean)) {
        /* 逐个尝试断开；只有断开后其余区域仍然**连通**才真的断，
         * 否则保留 —— 星形图案就是"所有辐条只挨着外框"的星形树，
         * 断掉外框会让整张图散架（实测变成 0 条边、全部同色）。
         * 反过来，大底板底下那些区域彼此本来就挨着，断开底板才叫去掉过连通。 */
        for (let i = 0; i < n; i++) {
          if (!hub[i]) continue;
          const kept = adj.map((a, k) => (k === i || hub[k] ? [] : a.filter(j => !hub[j])));
          if (_connected(kept, hub)) adj.splice(0, n, ...kept);
        }
      }
    }
    return adj;
  }

  /* 去掉所有 hub 之后，非 hub 区域是否还连在一起（按边数 ≥ 需要的最少边判断连通分量） */
  function _connected(adj, hub) {
    let first = -1;
    const total = adj.length;
    for (let i = 0; i < total; i++) if (!hub[i]) { first = i; break; }
    if (first < 0) return true;
    const seen = new Set([first]);
    const stack = [first];
    while (stack.length) {
      const cur = stack.pop();
      for (const j of adj[cur]) if (!seen.has(j)) { seen.add(j); stack.push(j); }
    }
    for (let i = 0; i < total; i++) if (!hub[i] && !seen.has(i)) return false;
    return true;
  }

  /**
   * 相邻不同色分配（唯一分配入口）。
   * @param input { schemeId, regions, count, seed, variant, res, colors? }
   * @returns { fills, conflicts, pairs }
   */
  function assignAdjacent(input) {
    const o = input || {};
    const res = o.res > 0 ? o.res : 1024;
    const seed = (Number(o.seed) >>> 0) || 0;
    const variant = o.variant === 1 || o.variant === 2 ? o.variant : 0;
    const regions = (Array.isArray(o.regions) ? o.regions : [])
      .filter(r => r && Number.isFinite(r.id) && r.id >= 1 && Array.isArray(r.bbox) && r.bbox.length >= 4);
    const count = Number.isFinite(o.count) && o.count > 0 ? Math.floor(o.count) : 0;

    /* 调色盘：整块色板的 8 色全部参与（不再区分角色池）；V1/V2 只改起点顺序 */
    let palette = Array.isArray(o.colors) && o.colors.length
      ? o.colors.slice()
      : ((NS.palettes && typeof NS.palettes.colorList === 'function')
        ? (NS.palettes.colorList((NS.palettes.normalizeId ? NS.palettes.normalizeId(o.schemeId) : o.schemeId)) || [])
        : []);
    if (!palette.length) return { fills: {}, conflicts: 0, pairs: 0 };
    if (variant === 1 || variant === 2) {
      palette.sort((a, b) => {
        const la = srgbToLab(hexToRgb(a))[0], lb = srgbToLab(hexToRgb(b))[0];
        return variant === 1 ? lb - la : la - lb;
      });
    }
    const m = palette.length;
    const rot = seed % m;                 // seed 决定从色板哪一位开始
    const lab = palette.map(h => srgbToLab(hexToRgb(h)));

    const adj = buildAdjacency(regions, res);
    const n = regions.length;
    const color = new Array(n).fill(-1);
    const used = new Array(n).fill(null).map(() => new Set());
    let pairs = 0;
    for (let i = 0; i < n; i++) pairs += adj[i].length;
    pairs = pairs / 2;

    for (let step = 0; step < n; step++) {
      /* DSATUR：饱和度最高优先；并列比邻居数；再并列按 id（稳定） */
      let pick = -1, bestSat = -1, bestDeg = -1;
      for (let i = 0; i < n; i++) {
        if (color[i] >= 0) continue;
        const sat = used[i].size, deg = adj[i].length;
        let better = false;
        if (pick < 0) better = true;
        else if (sat > bestSat) better = true;
        else if (sat === bestSat && deg > bestDeg) better = true;
        else if (sat === bestSat && deg === bestDeg && regions[i].id < regions[pick].id) better = true;
        if (better) { pick = i; bestSat = sat; bestDeg = deg; }
      }
      if (pick < 0) break;

      /* 候选色：先排除已被邻居用过的色（保证相邻不同色），
       * 再在剩下的里挑「与已着色邻居色差最大」的一个。
       * 同分时优先挑**全局还没用过的**色 —— 这样配色更丰富，
       * 不会因为贪心总挑同两个色把徽章涂成双色。
       * 全部不冲突色都用过时，退而取色差最大的（8 色全被邻居占满的极端情况）。 */
      const usedHere = new Set();
      const usedAll = new Set(color.filter(c => c >= 0));
      for (const j of adj[pick]) if (color[j] >= 0) usedHere.add(color[j]);
      const cands = [];
      for (let k = 0; k < m; k++) {
        const ci = (rot + k) % m;
        let minD = Infinity;
        for (const j of adj[pick]) {
          if (color[j] < 0) continue;
          const d = deltaE00(lab[ci], lab[color[j]]);
          if (d < minD) minD = d;
        }
        cands.push({ ci, minD: minD === Infinity ? 1e9 : minD, fresh: !usedAll.has(ci) });
      }
      cands.sort((a, b) => {
        if (a.fresh !== b.fresh) return a.fresh ? -1 : 1;   // 没用过的色优先
        return b.minD - a.minD || a.ci - b.ci;
      });
      let chosen = null;
      for (const c of cands) {
        if (usedHere.has(c.ci)) continue;
        chosen = c;
        break;
      }
      if (!chosen) chosen = cands[0];          // 8 色全被邻居占用 → 只能重复
      color[pick] = chosen.ci;
      for (const j of adj[pick]) used[j].add(chosen.ci);
    }

    let conflicts = 0;
    for (let i = 0; i < n; i++) {
      for (const j of adj[i]) if (j > i && color[i] === color[j]) conflicts++;
    }

    const fills = {};
    for (let i = 0; i < n; i++) {
      if (color[i] >= 0) fills[String(regions[i].id)] = palette[color[i]];
    }
    for (let id = 1; id <= count; id++) {
      if (fills[String(id)]) continue;
      fills[String(id)] = palette[(rot + id) % m];
    }
    return { fills, conflicts, pairs };
  }

  /**
   * 生成一套配色（相邻区域尽量不同色）。
   * @param p {
   *   regions, count, schemeId, seed,
   *   variant?: 0|1|2,     // 亮度走向（只改色板顺序起点）
   *   res?, centerUv?, svgSig?, colors?
   * }
   * @returns { fills, variant, seed, sig, scores, conflicts, pairs, schemeId } | null
   */
  function colorize(p) {
    const q = p || {};
    const count = Number.isFinite(q.count) ? Math.floor(q.count) : 0;
    if (!(count > 0)) return null;
    const seed = (Number(q.seed) >>> 0) || 0;
    const regions = Array.isArray(q.regions) ? q.regions : [];
    const schemeId = (NS.palettes && typeof NS.palettes.normalizeId === 'function')
      ? NS.palettes.normalizeId(q.schemeId) : q.schemeId;

    let variant;
    let fills;
    let conflicts = 0;
    let pairs = 0;
    if (q.variant === 0 || q.variant === 1 || q.variant === 2) {
      variant = q.variant;
      const r = assignAdjacent({ schemeId, regions, count, seed, variant, res: q.res, colors: q.colors });
      fills = r.fills; conflicts = r.conflicts; pairs = r.pairs;
    } else {
      /* 三档里挑冲突最少者（并列取均衡 V0） */
      const results = [0, 1, 2].map(v => assignAdjacent({ schemeId, regions, count, seed, variant: v, res: q.res, colors: q.colors }));
      let best = 0;
      for (let i = 1; i < 3; i++) if (results[i].conflicts < results[best].conflicts) best = i;
      variant = best;
      fills = results[best].fills;
      conflicts = results[best].conflicts;
      pairs = results[best].pairs;
    }
    if (!fills || !Object.keys(fills).length) return null;

    const sig = colorizeSignature({ svgSig: q.svgSig || '', count, schemeId, seed });
    return { fills, variant, seed, sig, scores: null, conflicts, pairs, schemeId };
  }

  NS.colorize = {
    colorize, colorizeSignature, assignAdjacent, adjacent, buildAdjacency, assignSequential,
    applyScheme: assignSequential,
    pickVariant, hashSeed,
    hexToRgb, srgbToLab, deltaE00,
    ALGO_VERSION, ADJ_RATIO, REPLACE_MARGIN, SPACING, DISTINCT_DE,
    _test: { scoreVariants, bboxCenter, schemeColors },
  };
})();
