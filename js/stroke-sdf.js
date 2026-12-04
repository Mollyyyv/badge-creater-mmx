/*!
 * stroke-sdf.js — 描边中心线距离场生成模块（Stroke SDF）
 * 支持 fill="none" 的描边型 SVG（Lucide 线性图标、开放路径 stroke 图标）：
 *  1. 提取描边几何（circle 闭式快路径 / 路径 → 直线 + 三次贝塞尔基元，控制点烘焙条目矩阵）
 *  2. 逐像素求到曲线中心线最短距离 → 有符号距离场 field = halfStrokeW − dist
 *     （内部 +，零交叉于描边真实边界，外部 − 并钳制为 −maxHw 常数）
 *  3. 经 16bit 双通道打包（R+G，与 solid SDF 完全同构），B+A 写同一场（倒角作用于线条边缘）
 * 坐标约束：几何与像素网格共用同一仿射空间（内容包围盒 fitTransform + 线宽随 √|det m| 缩放），
 * 距离单位统一为纹理像素；渲染器按 vTextureCoord 直接采样、无二次 uv 映射，故无需 Y 翻转。
 * 性能：三次曲线按「控制点偏离弦 ≤ hw/2」细分 → 展开包围盒逐行裁剪 + 弦距离预过滤
 *       （细分保证曲线偏离弦 ≤ dev，判据保守安全）+ 线段/圆闭式距离 + 异步分块让出主线程。
 * 配置（文档固定值）：投影容差 0.25px ∈ [0.1, 0.5]、迭代上限 20 轮、分段总数 ≤ 128。
 * 限制：不做端点/转角圆角扩展（忽略 linecap/linejoin）；不支持差集/交集布尔。
 * 无 PixiJS 依赖，纯函数可进 test.html / Node 自测。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};
  const M = NS.matrix;

  /* ---------- 配置（文档固定值） ---------- */
  const PROJ_TOL = 0.25;      // 投影收敛容差（纹理像素；文档 §2.2：0.1..0.5）
  const PROJ_MAX_ITER = 20;   // 牛顿迭代上限（文档 §2.2）
  const MAX_SEGMENTS = 128;   // 贝塞尔分段总数上限（文档 §3.2.3）
  const AA_PAD = 5;           // 精确距离外扩带（渲染器 aaPx ≤ 4px，加 1px 安全余量）
  const MAX_SUBDIV_DEPTH = 12;

  /* ---------- 几何工具 ---------- */

  function segDist(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 > 1e-12 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  }

  function unionBox(bb, x0, y0, x1, y1) {
    if (!bb) return [x0, y0, x1, y1];
    return [Math.min(bb[0], x0), Math.min(bb[1], y0), Math.max(bb[2], x1), Math.max(bb[3], y1)];
  }

  /* 相似变换（旋转/平移/均匀缩放/镜像）→ 圆仍为圆，可走闭式快路径 */
  function isSimilarity(m) {
    return Math.abs(m[0] - m[3]) < 1e-9 && Math.abs(m[1] + m[2]) < 1e-9;
  }

  /* 三次贝塞尔投影：幂基 + 4 种子钳制牛顿（容差/迭代按文档固定配置）。
   * 求 B(t) 上距 (px,py) 最近点的距离；对细分后的短曲线可靠收敛到全局最小。
   * 参数为幂基系数：B(t) = A·t³ + B·t² + C·t + O */
  function cubicProject(px, py, ax, ay, bx, by, cx, cy, ox, oy) {
    let best = Infinity;
    for (let s = 0; s < 4; s++) {
      let t = s / 3, prev = Infinity;
      for (let i = 0; i < PROJ_MAX_ITER; i++) {
        const t2 = t * t, t3 = t2 * t;
        const qx = ax * t3 + bx * t2 + cx * t + ox;
        const qy = ay * t3 + by * t2 + cy * t + oy;
        const dx = qx - px, dy = qy - py;
        const d = Math.hypot(dx, dy);
        if (d < best) best = d;
        if (Math.abs(prev - d) < PROJ_TOL) break;
        prev = d;
        const vx = 3 * ax * t2 + 2 * bx * t + cx, vy = 3 * ay * t2 + 2 * by * t + cy;
        const wx = 6 * ax * t + 2 * bx, wy = 6 * ay * t + 2 * by;
        const f1 = dx * vx + dy * vy;
        const f2 = vx * vx + vy * vy + dx * wx + dy * wy;
        if (Math.abs(f2) < 1e-12) break;
        const nt = t - f1 / f2;
        if (nt < 0 || nt > 1) break;
        t = nt;
      }
    }
    return best;
  }

  function cubicBasis(x0, y0, x1, y1, x2, y2, x3, y3) {
    return [
      -x0 + 3 * x1 - 3 * x2 + x3, -y0 + 3 * y1 - 3 * y2 + y3,
      3 * x0 - 6 * x1 + 3 * x2, 3 * y0 - 6 * y1 + 3 * y2,
      -3 * x0 + 3 * x1, -3 * y0 + 3 * y1,
      x0, y0,
    ];
  }

  /* 子曲线：[x0..y3, dev, depth]；dev = 控制点距弦最大偏离（弦预过滤的精确界） */
  function mkSub(c8, depth) {
    const dev = Math.max(
      segDist(c8[2], c8[3], c8[0], c8[1], c8[6], c8[7]),
      segDist(c8[4], c8[5], c8[0], c8[1], c8[6], c8[7]));
    return [c8[0], c8[1], c8[2], c8[3], c8[4], c8[5], c8[6], c8[7], dev, depth];
  }

  /* 三次曲线按「控制点偏离弦 ≤ flat」细分（同 svg-path-contours.cubicFlat 判据），
   * 使子曲线弦长 ~O(线宽)：包围盒裁剪紧凑、牛顿快速收敛、弦预过滤界精确 */
  function subdivideCubic(c0, flat) {
    const out = [];
    const stack = [c0];
    while (stack.length) {
      const s = stack.pop();
      if (s[8] <= flat || s[9] >= MAX_SUBDIV_DEPTH) { out.push(s); continue; }
      const l2 = (s[6] - s[0]) * (s[6] - s[0]) + (s[7] - s[1]) * (s[7] - s[1]);
      if (l2 < 1e-6) { out.push(s); continue; }
      const m01x = (s[0] + s[2]) / 2, m01y = (s[1] + s[3]) / 2;
      const m12x = (s[2] + s[4]) / 2, m12y = (s[3] + s[5]) / 2;
      const m23x = (s[4] + s[6]) / 2, m23y = (s[5] + s[7]) / 2;
      const m012x = (m01x + m12x) / 2, m012y = (m01y + m12y) / 2;
      const m123x = (m12x + m23x) / 2, m123y = (m12y + m23y) / 2;
      const mx = (m012x + m123x) / 2, my = (m012y + m123y) / 2;
      stack.push(mkSub([mx, my, m123x, m123y, m23x, m23y, s[6], s[7]], s[9] + 1));
      stack.push(mkSub([s[0], s[1], m01x, m01y, m012x, m012y, mx, my], s[9] + 1));
    }
    return out;
  }

  /* ---------- 描边几何提取 ---------- */

  /**
   * 从 parsed.entries 提取描边基元（用户单位）。
   * 只取 fill="none" 的 stroke 条目（文档 §3.3.3）；开放路径不闭合（§3.3.1），
   * Z 仅补一条回到子路径起点的线段；控制点烘焙条目矩阵，线宽随 √|det m| 缩放。
   * @returns { prims: [{kind:'line'|'circle'|'cubic', ...}], segCount, bbox, maxHw }
   */
  function extractGeometry(entries) {
    const prims = [];
    let segCount = 0;
    let bbox = null;
    let maxHw = 0;

    const addLine = (x0, y0, x1, y1, hw) => {
      if (Math.abs(x1 - x0) < 1e-9 && Math.abs(y1 - y0) < 1e-9) return;
      prims.push({ kind: 'line', x0, y0, x1, y1, hw });
      bbox = unionBox(bbox, Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1));
    };
    const addCubic = (x0, y0, x1, y1, x2, y2, x3, y3, hw) => {
      prims.push({ kind: 'cubic', x0, y0, x1, y1, x2, y2, x3, y3, hw });
      bbox = unionBox(bbox,
        Math.min(x0, x1, x2, x3), Math.min(y0, y1, y2, y3),
        Math.max(x0, x1, x2, x3), Math.max(y0, y1, y2, y3));
      segCount++;
    };
    const addCircle = (cx, cy, r, hw) => {
      prims.push({ kind: 'circle', cx, cy, r, hw });
      bbox = unionBox(bbox, cx - r, cy - r, cx + r, cy + r);
    };

    for (const e of entries) {
      if (e.kind !== 'path' || e.fill || !e.stroke) continue;
      const det = e.m[0] * e.m[3] - e.m[1] * e.m[2];
      const scale = Math.sqrt(Math.abs(det)) || 1;
      const hw = (e.strokeWidth / 2) * scale;
      if (!(hw > 0)) continue;
      maxHw = Math.max(maxHw, hw);

      /* <circle> 闭式快路径（文档 §2.2：无迭代 O(1)）；非均匀变换回退弧→贝塞尔 */
      if (e.shape === 'circle' && e.shapeParams && isSimilarity(e.m)) {
        const s = Math.hypot(e.m[0], e.m[1]) || 1;
        const p = M.apply(e.m, e.shapeParams.cx, e.shapeParams.cy);
        const r = e.shapeParams.r * s;
        if (r > 0) { addCircle(p[0], p[1], r, hw); continue; }
      }

      const cmds = NS.parseSvgPath(e.d);
      let cx = 0, cy = 0, sx = 0, sy = 0, hasCur = false;
      let prevCubic = null, prevQuad = null;
      for (const cmd of cmds) {
        const op = cmd[0];
        switch (op) {
          case 'M': case 'm': {
            cx = op === 'm' ? cx + cmd[1] : cmd[1];
            cy = op === 'm' ? cy + cmd[2] : cmd[2];
            sx = cx; sy = cy; hasCur = true;
            prevCubic = null; prevQuad = null;
            break;
          }
          case 'L': case 'l': case 'H': case 'h': case 'V': case 'v': {
            let x, y;
            if (op === 'L') { x = cmd[1]; y = cmd[2]; }
            else if (op === 'l') { x = cx + cmd[1]; y = cy + cmd[2]; }
            else if (op === 'H') { x = cmd[1]; y = cy; }
            else if (op === 'h') { x = cx + cmd[1]; y = cy; }
            else if (op === 'V') { x = cx; y = cmd[1]; }
            else { x = cx; y = cy + cmd[1]; }
            if (hasCur) {
              const a = M.apply(e.m, cx, cy), b = M.apply(e.m, x, y);
              addLine(a[0], a[1], b[0], b[1], hw);
            }
            cx = x; cy = y;
            prevCubic = null; prevQuad = null;
            break;
          }
          case 'C': case 'c': case 'S': case 's': {
            let x1, y1, x2, y2, x3, y3;
            if (op === 'C') { x1 = cmd[1]; y1 = cmd[2]; x2 = cmd[3]; y2 = cmd[4]; x3 = cmd[5]; y3 = cmd[6]; }
            else if (op === 'c') { x1 = cx + cmd[1]; y1 = cy + cmd[2]; x2 = cx + cmd[3]; y2 = cy + cmd[4]; x3 = cx + cmd[5]; y3 = cy + cmd[6]; }
            else if (op === 'S') {
              x2 = cmd[3]; y2 = cmd[4]; x3 = cmd[5]; y3 = cmd[6];
              x1 = prevCubic ? 2 * cx - prevCubic[4] : cx;
              y1 = prevCubic ? 2 * cy - prevCubic[5] : cy;
            } else {
              x2 = cx + cmd[3]; y2 = cy + cmd[4]; x3 = cx + cmd[5]; y3 = cy + cmd[6];
              x1 = prevCubic ? 2 * cx - prevCubic[4] : cx;
              y1 = prevCubic ? 2 * cy - prevCubic[5] : cy;
            }
            if (hasCur) {
              const a = M.apply(e.m, cx, cy), b = M.apply(e.m, x1, y1);
              const c2 = M.apply(e.m, x2, y2), d2 = M.apply(e.m, x3, y3);
              addCubic(a[0], a[1], b[0], b[1], c2[0], c2[1], d2[0], d2[1], hw);
            }
            cx = x3; cy = y3;
            prevCubic = [cx, cy, x1, y1, x2, y2, x3, y3];
            prevQuad = null;
            break;
          }
          case 'Q': case 'q': case 'T': case 't': {
            let qx, qy, x1, y1;
            if (op === 'Q') { qx = cmd[1]; qy = cmd[2]; x1 = cmd[3]; y1 = cmd[4]; }
            else if (op === 'q') { qx = cx + cmd[1]; qy = cy + cmd[2]; x1 = cx + cmd[3]; y1 = cy + cmd[4]; }
            else if (op === 'T') {
              x1 = cmd[1]; y1 = cmd[2];
              qx = prevQuad ? 2 * cx - prevQuad[2] : cx;
              qy = prevQuad ? 2 * cy - prevQuad[3] : cy;
            } else {
              x1 = cx + cmd[1]; y1 = cy + cmd[2];
              qx = prevQuad ? 2 * cx - prevQuad[2] : cx;
              qy = prevQuad ? 2 * cy - prevQuad[3] : cy;
            }
            /* 二次贝塞尔升阶为三次（与 svg-path-contours.quadToCubic 同式） */
            const x1c = cx + (2 / 3) * (qx - cx), y1c = cy + (2 / 3) * (qy - cy);
            const x2c = x1 + (2 / 3) * (qx - x1), y2c = y1 + (2 / 3) * (qy - y1);
            if (hasCur) {
              const a = M.apply(e.m, cx, cy), b = M.apply(e.m, x1c, y1c);
              const c2 = M.apply(e.m, x2c, y2c), d2 = M.apply(e.m, x1, y1);
              addCubic(a[0], a[1], b[0], b[1], c2[0], c2[1], d2[0], d2[1], hw);
            }
            cx = x1; cy = y1;
            prevQuad = [cx, cy, qx, qy, x1, y1];
            prevCubic = null;
            break;
          }
          case 'A': case 'a': {
            let rx = cmd[1], ry = cmd[2], phi = cmd[3], laf = cmd[4], sf = cmd[5], x2 = cmd[6], y2 = cmd[7];
            if (op === 'a') { x2 += cx; y2 += cy; }
            for (const cb of NS.svgPathContours.arcToCubics(cx, cy, rx, ry, phi, laf, sf, x2, y2)) {
              if (hasCur) {
                const a = M.apply(e.m, cb[0], cb[1]), b = M.apply(e.m, cb[2], cb[3]);
                const c2 = M.apply(e.m, cb[4], cb[5]), d2 = M.apply(e.m, cb[6], cb[7]);
                addCubic(a[0], a[1], b[0], b[1], c2[0], c2[1], d2[0], d2[1], hw);
              }
              prevCubic = cb;
            }
            cx = x2; cy = y2;
            prevQuad = null;
            break;
          }
          case 'Z': case 'z': {
            /* 开放路径语义：描边回到子路径起点（补一条直线段，不闭合区域） */
            if (hasCur) {
              const a = M.apply(e.m, cx, cy), b = M.apply(e.m, sx, sy);
              addLine(a[0], a[1], b[0], b[1], hw);
            }
            cx = sx; cy = sy;
            prevCubic = null; prevQuad = null;
            break;
          }
        }
      }
    }

    if (segCount > MAX_SEGMENTS) {
      throw new Error(`描边路径分段 ${segCount} 超过上限 ${MAX_SEGMENTS}，请简化路径`);
    }
    return { prims, segCount, bbox, maxHw };
  }

  /* ---------- 像素空间记录与字段生成 ---------- */

  /* 记录布局（像素空间）：
   *   [0] 类型：0=线段 1=三次贝塞尔 2=圆
   *   [1..8] 几何：线段 x0,y0,x1,y1 / 圆 cx,cy,r / 贝塞尔幂基 ax,ay,bx,by,cx,cy,ox,oy
   *   [9] hw（线半宽，像素）
   *   [10..13] 展开 bbox（外扩 hw + AA_PAD，逐像素粗剪）
   *   [14,15] 贝塞尔终点（弦预过滤）
   *   [16] dev：控制点距弦最大偏离（弦预过滤精确界） */
  const T_LINE = 0, T_CUBIC = 1, T_CIRCLE = 2;

  function recordLine(x0, y0, x1, y1, hw) {
    const pad = hw + AA_PAD;
    return [T_LINE, x0, y0, x1, y1, 0, 0, 0, 0, hw,
      Math.min(x0, x1) - pad, Math.min(y0, y1) - pad,
      Math.max(x0, x1) + pad, Math.max(y0, y1) + pad,
      0, 0, 0];
  }

  function recordCircle(cx, cy, r, hw) {
    const pad = hw + AA_PAD;
    return [T_CIRCLE, cx, cy, r, 0, 0, 0, 0, 0, hw,
      cx - r - pad, cy - r - pad, cx + r + pad, cy + r + pad,
      0, 0, 0];
  }

  function recordCubic(s, hw) {
    const b = cubicBasis(s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7]);
    const pad = hw + AA_PAD;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < 8; i += 2) {
      if (s[i] < minX) minX = s[i];
      if (s[i] > maxX) maxX = s[i];
      if (s[i + 1] < minY) minY = s[i + 1];
      if (s[i + 1] > maxY) maxY = s[i + 1];
    }
    return [T_CUBIC, b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], hw,
      minX - pad, minY - pad, maxX + pad, maxY + pad,
      s[6], s[7], s[8]];
  }

  /* 逐行候选表（展开 bbox 的 y 范围 ∩ [0,N) 内的行） */
  function buildRows(records, N) {
    const rows = new Array(N);
    for (let i = 0; i < N; i++) rows[i] = [];
    for (const r of records) {
      const y0 = Math.max(0, Math.floor(r[11]));
      const y1 = Math.min(N - 1, Math.ceil(r[13]));
      for (let y = y0; y <= y1; y++) rows[y].push(r);
    }
    return rows;
  }

  /**
   * 逐像素采样：field = max_k(hw_k − d_k)，下限钳制 −maxHw（SDF 布尔并）。
   * 像素中心采样；外部仅 AA 带（hw + AA_PAD 内）需要精确距离，更远不可见、置 −maxHw。
   * 异步分块（每 64 行让出主线程），onProgress(0..1)。
   * @returns { field: Float32Array, inside: 内部像素数 }
   */
  async function buildField(rows, N, maxHw, onProgress) {
    const field = new Float32Array(N * N);
    let inside = 0;
    /* 让出策略与 sdf.js#edt2dAsync 同款：累计满 25ms 时间片才 yield 一次。
     * 旧写法每 64 行 new 一个 setTimeout(0)，被浏览器 4ms 下限 + 后台节流放大到数百 ms，
     * 1024²/2048² 的描边 SDF 会因此从几百毫秒变成十几秒。 */
    const SLICE_MS = 25;
    const now = () => ((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now());
    let sliceStart = now();
    const maybeYield = async () => {
      if (now() - sliceStart < SLICE_MS) return;
      await new Promise(r => setTimeout(r, 0));
      sliceStart = now();
    };
    for (let y = 0; y < N; y++) {
      const cands = rows[y];
      const off = y * N;
      const py = y + 0.5;
      for (let x = 0; x < N; x++) {
        const px = x + 0.5;
        let f = -maxHw;
        for (let k = 0; k < cands.length; k++) {
          const r = cands[k];
          if (px < r[10] || px > r[12] || py < r[11] || py > r[13]) continue;
          let d;
          const t = r[0];
          if (t === T_LINE) {
            d = segDist(px, py, r[1], r[2], r[3], r[4]);
          } else if (t === T_CIRCLE) {
            d = Math.abs(Math.hypot(px - r[1], py - r[2]) - r[3]);
          } else {
            /* 弦预过滤：cd − dev ≥ hw + AA_PAD ⟹ d ≥ hw + AA_PAD ⟹ 不可见，跳过牛顿 */
            const cd = segDist(px, py, r[6], r[7], r[14], r[15]);
            if (cd - r[16] >= r[9] + AA_PAD) continue;
            d = cubicProject(px, py, r[1], r[2], r[3], r[4], r[5], r[6], r[7], r[8]);
          }
          const v = r[9] - d;
          if (v > f) {
            f = v;
            if (f >= maxHw - 1e-9) break;   /* 已达全场最大值，无需继续 */
          }
        }
        if (f > 0) inside++;
        field[off + x] = f;
      }
      if ((y & 15) === 15) {
        await maybeYield();
        if (onProgress) onProgress((y + 1) / N);
      }
    }
    return { field, inside };
  }

  /* ---------- 主入口 ---------- */

  /**
   * 生成描边 SDF 纹理与元数据（输出契约与 NS.sdf.generate 完全同构，
   * 渲染器 / 着色器 / 导出器零修改接入）。
   * @param parsed svg-parser.parse 输出
   * @param N      输出分辨率（正方形）
   * @param onProgress 进度回调 0..1
   * @param opts   可选 { baseRadiusScale }：底座开启时取景盒并入底座圆盘
   * @returns { res, pixels, maskRange, outerRange, centerUv, badgeRadiusPx, maskFill, outerFill, segCount }
   */
  async function generate(parsed, N, onProgress, opts) {
    const geo = extractGeometry(parsed.entries);
    if (!geo.prims.length) {
      throw new Error('未找到描边路径（需要 fill="none" 的描边图形，可切换渲染模式）');
    }

    /* 取景：控制点包围盒外扩最大线半宽 → 与 solid 一致的 fitTransform（含 3% 边距） */
    const bb = geo.bbox;
    let vb = {
      x: bb[0] - geo.maxHw, y: bb[1] - geo.maxHw,
      w: bb[2] - bb[0] + 2 * geo.maxHw, h: bb[3] - bb[1] + 2 * geo.maxHw,
    };
    /* 退化包围盒（纯水平/垂直线条，宽或高为 0）→ 回退 viewBox / 默认盒，防除零 */
    if (vb.w < 1e-9 || vb.h < 1e-9) {
      vb = parsed.viewBox || { x: 0, y: 0, w: 240, h: 240 };
    }

    /* 内容中心与真实包围半径（用户单位，以控制点包围盒中心为圆心）：
     * 底座 centerUv / badgeRadiusPx 与实心管线同语义——内容包围圆。
     * 旧实现取 viewBox 对角半长作半径：圆形描边内容虚增 √2 倍，底座边界
     * 整环落到画布外（选圆/五边形时整屏纯色），且退化包围盒回退 viewBox 时
     * 底座中心偏离内容中心。线/圆用端点/外缘，贝塞尔用 4 个控制点
     * （控制点凸包包含曲线本体 → 保守上界），均加法向半宽。 */
    const ccx = (bb[0] + bb[2]) / 2, ccy = (bb[1] + bb[3]) / 2;
    let contentR = 0;
    for (const p of geo.prims) {
      let d;
      if (p.kind === 'circle') {
        d = Math.hypot(p.cx - ccx, p.cy - ccy) + p.r;
      } else if (p.kind === 'line') {
        d = Math.max(Math.hypot(p.x0 - ccx, p.y0 - ccy), Math.hypot(p.x1 - ccx, p.y1 - ccy));
      } else {
        d = Math.max(
          Math.hypot(p.x0 - ccx, p.y0 - ccy), Math.hypot(p.x1 - ccx, p.y1 - ccy),
          Math.hypot(p.x2 - ccx, p.y2 - ccy), Math.hypot(p.x3 - ccx, p.y3 - ccy));
      }
      d += p.hw;
      if (d > contentR) contentR = d;
    }
    if (!(contentR > 0)) contentR = Math.hypot(vb.w, vb.h) / 2; // 理论不可达，保底

    /* 底座开启：取景盒并入底座圆盘（与实心管线同语义，见 NS.sdf.baseAwareViewBox），
     * 保证 badgeRadiusPx × radiusScale ≤ 纹理可用半宽，任意倍率底座完整可见 */
    if (opts && opts.baseRadiusScale > 0) {
      vb = NS.sdf.baseAwareViewBox(vb, ccx, ccy, contentR * opts.baseRadiusScale);
    }

    const pad = Math.max(8, Math.round(N * 0.03));
    const fit = NS.sdf.fitTransform(vb, N, N, pad);

    /* 基元 → 像素空间记录（贝塞尔在像素空间细分，flat = hw/2） */
    const records = [];
    for (const p of geo.prims) {
      const hw = p.hw * fit.scale;
      if (p.kind === 'circle') {
        records.push(recordCircle(
          p.cx * fit.scale + fit.tx, p.cy * fit.scale + fit.ty, p.r * fit.scale, hw));
      } else if (p.kind === 'line') {
        records.push(recordLine(
          p.x0 * fit.scale + fit.tx, p.y0 * fit.scale + fit.ty,
          p.x1 * fit.scale + fit.tx, p.y1 * fit.scale + fit.ty, hw));
      } else {
        for (const c of subdivideCubic(mkSub([
          p.x0 * fit.scale + fit.tx, p.y0 * fit.scale + fit.ty,
          p.x1 * fit.scale + fit.tx, p.y1 * fit.scale + fit.ty,
          p.x2 * fit.scale + fit.tx, p.y2 * fit.scale + fit.ty,
          p.x3 * fit.scale + fit.tx, p.y3 * fit.scale + fit.ty,
        ], 0), hw / 2)) {
          records.push(recordCubic(c, hw));
        }
      }
    }

    const maxHwPx = geo.maxHw * fit.scale;
    const rows = buildRows(records, N);
    const { field, inside } = await buildField(rows, N, maxHwPx, onProgress);
    if (!inside) {
      throw new Error('描边线宽映射后过小，无法采样（请检查 stroke-width 或改用实心模式）');
    }

    /* 打包：R+G = 描边有符号距离（16bit），B+A = 同一场（倒角作用于线条边缘） */
    const maskRange = Math.max(1, maxHwPx);
    const px = new Uint8Array(N * N * 4);
    for (let i = 0; i < N * N; i++) {
      const o = i * 4;
      const p = NS.sdf.pack(field[i] / maskRange * 0.5 + 0.5);
      px[o] = p[0]; px[o + 1] = p[1]; px[o + 2] = p[0]; px[o + 3] = p[1];
    }

    return {
      res: N,
      pixels: px,   // 原始 RGBA 字节，由 PixiJS Texture.fromBuffer 直传 GPU
      maskRange,
      outerRange: maskRange,
      centerUv: [
        (ccx * fit.scale + fit.tx) / N,
        (ccy * fit.scale + fit.ty) / N,
      ],
      badgeRadiusPx: contentR * fit.scale,
      maskFill: inside / (N * N),
      outerFill: inside / (N * N),
      segCount: geo.segCount,
      /* 与实心管线同契约：区域填色的 UV 仿射需要本次实际取景 */
      fit,
      viewBox: vb,
      /* 线稿厚度特征（描边管线按 field > 0 判定墨线） */
      inkStats: NS.sdf.inkStats(field, null),
    };
  }

  NS.strokeSdf = {
    generate,
    extractGeometry,
    _test: {
      segDist, cubicProject, cubicBasis, subdivideCubic, mkSub, buildRows, buildField,
      recordLine, recordCircle, recordCubic,
      MAX_SEGMENTS, AA_PAD,
    },
  };
})();
