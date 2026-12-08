/*!
 * adjust.js — 图案调整：边缘形态（柔化 / 锐化）纯几何重构建
 * 机制：扁平化 → 烘焙变换 → 角点簇检测 → 形态处理（柔化 = 相切圆弧替换 / 锐化 = 向切向交点收缩；
 *       平滑弧段簇的切向交点经三点拟合圆取接头处精确切线，圆弧锐化命中真实角顶，弦线会有 ≈√(2r·tol) 偏差）
 *       → 序列化回 d + Path2D → 派生 parsed/geom（取景字段钉住原始值，画布/底板不变）
 * 线条粗细不走本模块：由着色器 uniform uLineWidth 对 SDF 距离场均匀偏移即时实现（正值 = 加粗）。
 * 恒等捷径：cornerRadius=0 且 sharpenStrength=0 → 返回 null，调用方直接用原始 parsed/geom（基线位级不变）。
 * 无 PixiJS 依赖，纯函数可进 test.html 自测。
 * 现状（2026-12-08 收尾核对）：index.html 当前**不加载**本模块，属预留能力，保留供排障脚本与 test.html 使用。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};
  const M = NS.matrix;

  /* 顶点转角低于此视为共线（排除数值噪声，同时保留扁平化弧段的微小同号转角） */
  const EPS_TURN = 1e-4;           // rad ≈ 0.006°
  const MIN_TURN = 0.35;           // rad ≈ 20°：簇累计转角达标阈值
  const BREAK_GAP = 0.005;         // rad ≈ 0.3°：转角局部差异低于此视为平顶噪声，不断段
  const ARC_STEP = Math.PI / 16;   // 圆弧采样步长 ≈ 11.25°
  const MAX_ARC_SAMPLES = 48;

  /* ---------- 几何工具（纯函数） ---------- */

  function cross(ax, ay, bx, by) { return ax * by - ay * bx; }
  function dot(ax, ay, bx, by) { return ax * bx + ay * by; }
  function sub(a, b) { return [a[0] - b[0], a[1] - b[1]]; }
  function add(a, b) { return [a[0] + b[0], a[1] + b[1]]; }
  function mul(a, k) { return [a[0] * k, a[1] * k]; }
  function norm(a) {
    const l = Math.hypot(a[0], a[1]);
    return l > 1e-12 ? [a[0] / l, a[1] / l] : null;
  }
  function dist(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1]); }

  /* 两条直线（A-B / C-D 各自所在直线）交点；近平行 / 退化 → null */
  function lineIntersection(ax, ay, bx, by, cx, cy, dx, dy) {
    const ux = bx - ax, uy = by - ay, vx = dx - cx, vy = dy - cy;
    const den = ux * vy - uy * vx;
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    if (len < 1e-24 || Math.abs(den) < 1e-12 * len) return null;
    const t = ((cx - ax) * vy - (cy - ay) * vx) / den;
    return [ax + ux * t, ay + uy * t];
  }

  /* 连续重合点去重（eps = bbox 对角线 × 1e-9）；闭合环首尾重合时去掉末点 */
  function dedupePolyline(pts) {
    if (pts.length < 4) return pts.slice();
    let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
    for (let i = 0; i < pts.length; i += 2) {
      if (pts[i] < minx) minx = pts[i];
      if (pts[i] > maxx) maxx = pts[i];
      if (pts[i + 1] < miny) miny = pts[i + 1];
      if (pts[i + 1] > maxy) maxy = pts[i + 1];
    }
    const eps = Math.hypot(maxx - minx, maxy - miny) * 1e-9;
    const out = [pts[0], pts[1]];
    for (let i = 2; i < pts.length; i += 2) {
      const lx = out[out.length - 2], ly = out[out.length - 1];
      if (Math.abs(pts[i] - lx) > eps || Math.abs(pts[i + 1] - ly) > eps) {
        out.push(pts[i], pts[i + 1]);
      }
    }
    if (out.length >= 6 &&
        Math.abs(out[0] - out[out.length - 2]) <= eps &&
        Math.abs(out[1] - out[out.length - 1]) <= eps) {
      out.length -= 2;
    }
    return out;
  }

  /* 顶点转角（带符号 −π..π，正 = 逆时针），下标模 n */
  function turnAngle(pts, i, n) {
    const px = pts[2 * ((i + n - 1) % n)], py = pts[2 * ((i + n - 1) % n) + 1];
    const x = pts[2 * i], y = pts[2 * i + 1];
    const nx = pts[2 * ((i + 1) % n)], ny = pts[2 * ((i + 1) % n) + 1];
    const ux = x - px, uy = y - py, vx = nx - x, vy = ny - y;
    return Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  }

  /* 折线旋转（顶点数偏移 k），用于把回绕簇移到不跨 0 边界的位置 */
  function rotatePolyline(pts, k) {
    const n = pts.length / 2;
    const out = new Array(pts.length);
    for (let i = 0; i < n; i++) {
      const src = (i + k) % n;
      out[2 * i] = pts[2 * src];
      out[2 * i + 1] = pts[2 * src + 1];
    }
    return out;
  }

  /* 三点外接圆心；共线/退化 → null */
  function circumcenter(p, q, r) {
    const d = 2 * (p[0] * (q[1] - r[1]) + q[0] * (r[1] - p[1]) + r[0] * (p[1] - q[1]));
    if (Math.abs(d) < 1e-12) return null;
    const a2 = p[0] * p[0] + p[1] * p[1], b2 = q[0] * q[0] + q[1] * q[1], c2 = r[0] * r[0] + r[1] * r[1];
    return [
      (a2 * (q[1] - r[1]) + b2 * (r[1] - p[1]) + c2 * (p[1] - q[1])) / d,
      (a2 * (r[0] - q[0]) + b2 * (p[0] - r[0]) + c2 * (q[0] - p[0])) / d,
    ];
  }

  /* 簇两侧侧线（u1/u2 = 单位方向）：单点簇用真实相邻边（精确）。
   * 多点平滑簇：簇首/尾/中三点拟合圆后取接头处精确切线 —— 圆弧的切向交点即真实角顶
   * （弦线交点会偏差 ≈√(2r·tol)，锐化后角顶错位可见）。
   * 拟合失败（近共线 / 半径异常 / 接头不在拟合圆上 ≈ 非圆弧）退回弦线。 */
  function clusterFlanks(pts, c) {
    const n = pts.length / 2;
    const A = [pts[2 * ((c.start + n - 1) % n)], pts[2 * ((c.start + n - 1) % n) + 1]];
    const B = [pts[2 * c.start], pts[2 * c.start + 1]];
    const C = [pts[2 * c.end], pts[2 * c.end + 1]];
    const D = [pts[2 * ((c.end + 1) % n)], pts[2 * ((c.end + 1) % n) + 1]];
    const clen = c.end - c.start + 1;
    let u1 = norm(sub(B, A)), u2 = norm(sub(D, C));
    if (clen >= 3) {
      const M = [pts[2 * ((c.start + (clen >> 1)) % n)], pts[2 * ((c.start + (clen >> 1)) % n) + 1]];
      const O = circumcenter(B, M, C);
      if (O) {
        const rFit = Math.hypot(O[0] - B[0], O[1] - B[1]);
        const rA = Math.hypot(O[0] - A[0], O[1] - A[1]);
        const rD = Math.hypot(O[0] - D[0], O[1] - D[1]);
        if (rFit > 0 && rFit < 1000 * Math.max(dist(B, C), 1e-9) &&
            Math.abs(rA - rFit) <= rFit * 0.05 && Math.abs(rD - rFit) <= rFit * 0.05) {
          /* 切向 = 半径垂线；符号取与行进方向（弦向）一致的一侧 */
          let t1 = [-(O[1] - A[1]), O[0] - A[0]];
          if (dot(t1[0], t1[1], B[0] - A[0], B[1] - A[1]) < 0) t1 = [-t1[0], -t1[1]];
          let t2 = [-(O[1] - D[1]), O[0] - D[0]];
          if (dot(t2[0], t2[1], D[0] - C[0], D[1] - C[1]) < 0) t2 = [-t2[0], -t2[1]];
          t1 = norm(t1); t2 = norm(t2);
          if (t1 && t2) {
            u1 = t1; u2 = t2;
          }
        }
      }
    }
    return { A, B, C, D, u1, u2 };
  }

  /* ---------- 角点簇检测 ---------- */
  /* 输出 [{ start, end, sum }]（0..n−1 顶点下标，sum 为带符号累计转角）：
   *   第一遍：显著转角顶点（|turn| ≥ 20°）各自成簇（直角 / 星形尖角 / 阶梯角）。
   *           粗扁平化下圆弧内部顶点也可能 ≥ 20°，但单顶点柔化受半径钳制≈无操作、
   *           锐化交点≈顶点自身，均无害 —— 故不做「两侧同号弧」排除。
   *   第二遍：平滑弧段簇 —— 微小同号转角（< 20°）连续累积 ≥ 20° 且 ≤ 180°；
   *           圆/环（Σ=±2π）不产生簇。接头/切点顶点转角约为弧内转角的一半（局部极小，
   *           下凹 ≥ BREAK_GAP）→ 断段，使相邻弧段不跨越直边合并。consumed 标记防重复发射；
   *           弧段跨 0 边界时会同时产生「回绕簇 + 其尾部局部簇」，由后置覆盖过滤消除。
   *   锐角顶点把弧段切断，弧段绝不包含锐角顶点 → 两遍结果互不重叠。 */
  function detectCorners(pts) {
    const n = pts.length / 2;
    if (n < 3) return [];
    const turns = new Float64Array(n);
    for (let i = 0; i < n; i++) turns[i] = turnAngle(pts, i, n);

    const clusters = [];
    for (let i = 0; i < n; i++) {
      if (Math.abs(turns[i]) >= MIN_TURN) clusters.push({ start: i, end: i, sum: turns[i] });
    }

    const consumed = new Uint8Array(n);
    let i = 0, scanned = 0;
    while (scanned < n) {
      const t = turns[i];
      if (Math.abs(t) >= MIN_TURN || Math.abs(t) < EPS_TURN || consumed[i]) {
        scanned++; i = (i + 1) % n; continue;
      }
      const sign = t > 0 ? 1 : -1;
      const start = i;
      let sum = 0, len = 0, j = i;
      while (len < n) {
        const tj = turns[j];
        if (Math.abs(tj) >= MIN_TURN) break;               /* 锐角顶点：弧段到此为止 */
        const sj = tj > EPS_TURN ? 1 : tj < -EPS_TURN ? -1 : 0;
        if (sj !== sign) break;                             /* 变向 / 共线 */
        /* 局部极小（下凹）断段：接头顶点转角约为弧内的一半；平顶弧（圆/环、等曲率弧）不断 */
        if (tj < Math.max(turns[(j + n - 1) % n], turns[(j + 1) % n]) - BREAK_GAP) break;
        sum += tj; len++; j = (j + 1) % n;
      }
      if (len === 0) { scanned++; i = (i + 1) % n; continue; }  /* 起点即接头/局部极小 → 弃 */
      for (let k = 0; k < len; k++) consumed[(start + k) % n] = 1;
      if (Math.abs(sum) >= MIN_TURN && Math.abs(sum) <= Math.PI) {
        clusters.push({ start, end: (j + n - 1) % n, sum });
      }
      scanned += len;
      i = j;
    }

    /* 后置过滤：被另一簇严格覆盖的簇剔除（回绕簇 vs 其尾部局部簇）；重复簇去重 */
    const inRange = (c, idx) => c.end < c.start
      ? (idx >= c.start || idx <= c.end)
      : (idx >= c.start && idx <= c.end);
    const covers = (c, d) => inRange(c, d.start) && inRange(c, d.end);
    const seen = new Set();
    return clusters
      .filter(c => !clusters.some(o => o !== c && covers(o, c) && !covers(c, o)))
      .filter(c => { const key = c.start + ',' + c.end; if (seen.has(key)) return false; seen.add(key); return true; })
      .sort((a, b) => a.start - b.start);
  }

  /* ---------- 柔化：簇 → 相切圆弧 ---------- */
  /* 取簇两侧相邻段所在直线交点 Q 与转向 θ；切点距 t = r·cot(|θ|/2)，
   * 钳制 t ≤ 相邻段中点（防相邻角重叠、切点越段）；簇顶点替换为 [T1, 弧内点…, T2]。 */
  function roundCorners(pts, r, clusters) {
    if (!(r > 0) || !clusters.length) return pts.slice();
    const out = pts.slice();
    for (let ci = clusters.length - 1; ci >= 0; ci--) {   /* 倒序处理，下标稳定 */
      const c = clusters[ci];
      const n = out.length / 2;
      const clen = c.end - c.start + 1;
      if (clen >= n - 1) continue;                        /* 防御：簇近全环 */
      const f = clusterFlanks(out, c);
      const { A, B, C, D, u1, u2 } = f;
      if (!u1 || !u2) continue;
      /* 侧线：过接头点、沿各自方向（锐点=真实边，平滑弧=拟合圆切线）的无限直线 */
      const Q = lineIntersection(A[0], A[1], A[0] + u1[0], A[1] + u1[1], D[0], D[1], D[0] + u2[0], D[1] + u2[1]);
      if (!Q) continue;
      const theta = Math.atan2(cross(u1[0], u1[1], u2[0], u2[1]), dot(u1[0], u1[1], u2[0], u2[1]));
      if (Math.abs(theta) < 0.05 || Math.abs(theta) > Math.PI - 0.05) continue; /* 近共线/近反折 */
      let t = r / Math.tan(Math.abs(theta) / 2);
      t = Math.min(t, 0.5 * Math.min(dist(Q, A), dist(Q, D)));
      if (t <= 1e-9) continue;                            /* 相邻段过短 → 保持原顶点 */
      const rEff = t * Math.tan(Math.abs(theta) / 2);
      const T1 = sub(Q, mul(u1, t));
      const T2 = add(Q, mul(u2, t));
      /* 圆心在形内侧：以「D 在入边的哪一侧」判定（对凸角/凹角、顺/逆时针环均成立） */
      const dside = cross(u1[0], u1[1], D[0] - A[0], D[1] - A[1]);
      const nrm = dside >= 0 ? [-u1[1], u1[0]] : [u1[1], -u1[0]];
      const Cc = add(T1, mul(nrm, rEff));
      const v1 = sub(T1, Cc), v2 = sub(T2, Cc);
      const sweep = Math.atan2(cross(v1[0], v1[1], v2[0], v2[1]), dot(v1[0], v1[1], v2[0], v2[1]));
      const steps = Math.max(2, Math.min(MAX_ARC_SAMPLES, Math.ceil(Math.abs(sweep) / ARC_STEP)));
      const arc = [];
      for (let k = 1; k < steps; k++) {                   /* 不含两端切点 */
        const a = sweep * k / steps, ca = Math.cos(a), sa = Math.sin(a);
        arc.push(Cc[0] + v1[0] * ca - v1[1] * sa, Cc[1] + v1[0] * sa + v1[1] * ca);
      }
      const repl = [T1[0], T1[1], ...arc, T2[0], T2[1]];
      out.splice(2 * c.start, 2 * clen, ...repl);
    }
    return out;
  }

  /* ---------- 锐化：簇顶点向切向交点收缩 ---------- */
  /* strength ∈ (0,1]；strength=1 时簇坍缩为单点（去重后保留一个顶点）。
   * 单顶点锐角的 Q 就是该顶点本身 → 恒等（已尖的角不受影响）。
   * 防护：Q 距簇中点超过 4× 簇跨度视为近平行发散（近 180° 圆弧），放弃。 */
  function sharpenCorners(pts, strength, clusters) {
    if (!(strength > 0) || !clusters.length) return pts.slice();
    const out = pts.slice();
    for (let ci = clusters.length - 1; ci >= 0; ci--) {
      const c = clusters[ci];
      const n = out.length / 2;
      const clen = c.end - c.start + 1;
      if (clen >= n - 1) continue;
      const f = clusterFlanks(out, c);
      const { A, B, C, D, u1, u2 } = f;
      if (!u1 || !u2) continue;
      const Q = lineIntersection(A[0], A[1], A[0] + u1[0], A[1] + u1[1], D[0], D[1], D[0] + u2[0], D[1] + u2[1]);
      if (!Q) continue;
      const span = Math.max(dist(A, C), dist(B, D), dist(A, B), dist(C, D));
      const mid = [(A[0] + D[0]) / 2, (A[1] + D[1]) / 2];
      if (dist(Q, mid) > 4 * span) continue;
      for (let k = c.start; k !== (c.end + 1) % n; k = (k + 1) % n) {
        out[2 * k] += (Q[0] - out[2 * k]) * strength;
        out[2 * k + 1] += (Q[1] - out[2 * k + 1]) * strength;
      }
    }
    return dedupePolyline(out);
  }

  /* ---------- 序列化 ---------- */
  /* 多条子路径 → 单条 d（"M x,y L … Z M … Z"），保留 per-path 子路径与闭合语义；
   * fill-rule 由条目字段携带 → evenodd 语义不变。 */
  function serializePolys(polys) {
    let d = '';
    for (const pts of polys) {
      if (pts.length < 6) continue;
      d += 'M' + pts[0].toFixed(2) + ',' + pts[1].toFixed(2);
      for (let i = 2; i < pts.length; i += 2) {
        d += 'L' + pts[i].toFixed(2) + ',' + pts[i + 1].toFixed(2);
      }
      d += 'Z';
    }
    return d;
  }

  /* ---------- 主入口 ---------- */

  /**
   * 派生「图案调整」后的 parsed/geom。纯函数、无副作用。
   * @param parsed  svgParser.parse 输出（原始）
   * @param geom    contours.extract 输出（原始；提供取景钉住字段）
   * @param params  { edgeMode:'soften'|'sharpen', cornerRadius(px@2048), sharpenStrength(0..100) }
   * @param dim     loadSvg 的基准尺寸 dim = max(viewBox.w, viewBox.h)
   * @param fineTol 扁平化容差（用户单位）
   * @returns { parsed, geom } | null   （null = 无调整，调用方直接用原始）
   */
  function buildAdjusted(parsed, geom, params, dim, fineTol) {
    if (!parsed || !geom || !geom.hasOuter || !parsed.entries || !dim) return null;
    const rUnits = (params.cornerRadius || 0) * dim / 2048;
    const strength = (params.sharpenStrength || 0) / 100;
    const active = params.edgeMode === 'soften'
      ? rUnits > 0
      : params.edgeMode === 'sharpen' ? strength > 0 : false;
    if (!active) return null;                            /* 恒等捷径 */

    const entries = [];
    for (const e of parsed.entries) {
      /* 文字 / 纯描边（无填充）条目：原样保留。
       * 注意：svg-parser 对无 stroke 属性的填充路径也置 stroke=true（宽 1，栅格化时
       * 与填充同色叠画 ≈ 填充微膨胀），因此不能用 e.stroke 判「描边条目」——
       * 派生条目保留同款 stroke 字段，调整后几何的栅格化语义与基线一致。 */
      if (e.kind !== 'path' || !e.fill) {
        entries.push(e);
        continue;
      }
      const polys = NS.svgPathContours.contoursFromCommands(NS.parseSvgPath(e.d), fineTol);
      const processed = [];
      for (const poly of polys) {
        let pts = [];
        for (let i = 0; i < poly.points.length; i += 2) {
          const p = M.apply(e.m, poly.points[i], poly.points[i + 1]);
          pts.push(p[0], p[1]);
        }
        if (pts.length < 6) { processed.push(pts); continue; }
        pts = dedupePolyline(pts);
        if (pts.length < 6) { processed.push(pts); continue; }
        /* 回绕簇处理：存在跨 0 边界的簇时旋转折线使其不跨边界，再重新检测 */
        let cs = detectCorners(pts);
        const wrap = cs.find(c => c.end < c.start);
        if (wrap) {
          pts = rotatePolyline(pts, (wrap.end + 1) % (pts.length / 2));
          cs = detectCorners(pts);
        }
        processed.push(params.edgeMode === 'soften'
          ? roundCorners(pts, rUnits, cs)
          : sharpenCorners(pts, strength, cs));
      }
      const d2 = serializePolys(processed);
      if (!d2) { entries.push(e); continue; }            /* 退化 → 保留原条目 */
      entries.push({
        kind: 'path',
        d: d2,
        fill: true,
        fillColor: e.fillColor,
        fillRule: e.fillRule,
        stroke: e.stroke,                                 /* 与基线同款：描边随调整后几何重画 */
        strokeWidth: e.strokeWidth,
        strokeCap: e.strokeCap,
        strokeJoin: e.strokeJoin,
        m: [1, 0, 0, 1, 0, 0],                            /* 变换已烘焙进坐标 */
        path2d: new Path2D(d2),
      });
    }

    const derivedParsed = {
      viewBox: parsed.viewBox,
      width: parsed.width,
      height: parsed.height,
      entries,
    };
    const derivedGeom = NS.contours.extract(entries, fineTol);
    if (!derivedGeom.hasOuter) return null;              /* 失败回退 → 原始几何 */
    /* 钉住取景字段：画布/底板大小、纹路中心与半径均不随图案形态调整变化 */
    derivedGeom.allBBox = geom.allBBox;
    derivedGeom.outerBBox = geom.outerBBox;
    derivedGeom.center = geom.center;
    derivedGeom.radius = geom.radius;
    return { parsed: derivedParsed, geom: derivedGeom };
  }

  NS.adjust = {
    buildAdjusted,
    _test: {
      detectCorners, roundCorners, sharpenCorners, serializePolys,
      lineIntersection, dedupePolyline, rotatePolyline, turnAngle,
    },
  };
})();
