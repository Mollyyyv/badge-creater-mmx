/*!
 * regionize.js — 彩色区域图（Region Graph）识别
 * 职责：
 *  1. 颜色量化：把导入 SVG 的彩色 albedo 聚成 ≤MAX_COLORS 个代表色（中位切分）
 *  2. 连通域：按色连通域（4 邻域、同代表色才连通）识别区域，碎屑并入最近同色大分量
 *  3. kind/层级推断：文字 / 描边 / 外框 / 填充 + 父子包含关系
 * 设计约束：
 *  - 区域 id 图固定 1024² + 内容包围盒取景（与 SDF 同源 fit），id 稳定
 *  - 纯函数，无 PixiJS 依赖；build() 依赖 albedo.rasterize 的 canvas，浏览器专属
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  const RES = 1024;          // 区域图固定分辨率（id 稳定性依赖此常量不被运行时改动）
  const PAD = 0.03;          // 取景留白比例
  const MAX_COLORS = 12;     // 量化代表色上限
  const MIN_AREA = 24;       // 最小区域面积（px² @1024），过滤描边/抗锯齿碎屑
  const ALPHA_MIN = 20;      // albedo alpha 覆盖阈值（与 build 的 coverage 同源）
  const STROKE_ASPECT = 0.12;// 描边判定：bbox 短边/长边 < 此值

  /* ================= 颜色量化（中位切分） ================= */

  // 从打包 24bit 色提取单通道（ch: 0=r,1=g,2=b）
  function channel(packed, ch) {
    return ch === 0 ? (packed >> 16) & 255 : ch === 1 ? (packed >> 8) & 255 : packed & 255;
  }

  // 桶内 RGB 最大跨度与对应通道
  function colorSpan(bucket) {
    let rmin = 255, rmax = 0, gmin = 255, gmax = 0, bmin = 255, bmax = 0;
    for (const p of bucket) {
      const r = (p[1] >> 16) & 255, g = (p[1] >> 8) & 255, b = p[1] & 255;
      if (r < rmin) rmin = r; if (r > rmax) rmax = r;
      if (g < gmin) gmin = g; if (g > gmax) gmax = g;
      if (b < bmin) bmin = b; if (b > bmax) bmax = b;
    }
    const rs = rmax - rmin, gs = gmax - gmin, bs = bmax - bmin;
    if (rs >= gs && rs >= bs) return { span: rs, ch: 0 };
    if (gs >= bs) return { span: gs, ch: 1 };
    return { span: bs, ch: 2 };
  }

  /**
   * 中位切分量化：把 albedo 的非透明像素聚成 ≤maxColors 个代表色
   * @param albedo Uint8Array RGBA8（长度 = 像素数 × 4）
   * @param maxColors 代表色上限
   * @returns { palette:[[r,g,b]...], index:Int8Array(n) }
   *          index[i] = 代表色号（1..palette.length），透明 = 0
   */
  function quantize(albedo, maxColors) {
    const n = albedo.length >> 2;
    const index = new Int8Array(n);
    const max = maxColors != null ? maxColors : MAX_COLORS;

    // 收集非透明像素 [albedoIndex, packedRgb]（打包 24bit 省内存）
    const px = [];
    for (let i = 0; i < n; i++) {
      const o = i << 2;
      if (albedo[o + 3] > ALPHA_MIN) {
        px.push([i, (albedo[o] << 16) | (albedo[o + 1] << 8) | albedo[o + 2]]);
      }
    }
    if (!px.length) return { palette: [], index };

    // 中位切分：沿最大跨度通道按中位数二分，直到桶数 = max
    const buckets = [px];
    while (buckets.length < max) {
      let bi = -1, bch = -1, bspan = 0;
      for (let b = 0; b < buckets.length; b++) {
        const s = colorSpan(buckets[b]);
        if (s.span > bspan) { bspan = s.span; bi = b; bch = s.ch; }
      }
      if (bi < 0 || bspan <= 0) break;   // 无可再分的桶（单色）
      const bucket = buckets[bi];
      bucket.sort((p, q) => channel(p[1], bch) - channel(q[1], bch));
      const mid = bucket.length >> 1;
      const left = bucket.slice(0, mid);
      const right = bucket.slice(mid);
      if (!left.length || !right.length) break;
      buckets.splice(bi, 1, left, right);
    }

    // 每桶均值作代表色
    const palette = buckets.map(bucket => {
      let r = 0, g = 0, bl = 0;
      for (const p of bucket) { r += (p[1] >> 16) & 255; g += (p[1] >> 8) & 255; bl += p[1] & 255; }
      const k = bucket.length;
      return [Math.round(r / k), Math.round(g / k), Math.round(bl / k)];
    });
    for (let b = 0; b < buckets.length; b++) {
      for (const p of buckets[b]) index[p[0]] = b + 1;
    }
    return { palette, index };
  }

  /* ================= 连通域 ================= */

  function centerDist2(b0, b1) {
    const cx0 = (b0[0] + b0[2]) / 2, cy0 = (b0[1] + b0[3]) / 2;
    const cx1 = (b1[0] + b1[2]) / 2, cy1 = (b1[1] + b1[3]) / 2;
    const dx = cx0 - cx1, dy = cy0 - cy1;
    return dx * dx + dy * dy;
  }

  /**
   * 4 邻域 BFS：相邻且同代表色才连通。
   * @param index    quantize 输出 index（0=透明，>0=代表色号）
   * @param coverage 每像素是否参与（coverage[i] 真值；build 中 = alpha>20）
   * @returns { ids:Int32Array, comps:[{cidx,area,bbox}] }
   *          ids[i] = 区域 id（1..count，0=无）；comps[i] 对应区域 id i+1
   *          area<minArea 的碎屑并入最近同色大分量（无则丢弃）
   */
  function components(index, coverage, w, h, minArea) {
    const n = w * h;
    const min = minArea != null ? minArea : MIN_AREA;
    const ids = new Int32Array(n);
    const queue = new Int32Array(n);
    const raw = [null];   // raw[tempId] = { cidx, area, bbox }（tempId 从 1 起）

    for (let s = 0; s < n; s++) {
      if (!coverage[s] || !index[s] || ids[s]) continue;
      const cidx = index[s];
      const id = raw.length;
      const comp = { cidx, area: 0, bbox: [w, h, -1, -1] };
      raw.push(comp);
      let head = 0, tail = 0;
      queue[tail++] = s; ids[s] = id;
      while (head < tail) {
        const i = queue[head++];
        comp.area++;
        const x = i % w, y = (i / w) | 0;
        if (x < comp.bbox[0]) comp.bbox[0] = x;
        if (y < comp.bbox[1]) comp.bbox[1] = y;
        if (x > comp.bbox[2]) comp.bbox[2] = x;
        if (y > comp.bbox[3]) comp.bbox[3] = y;
        if (x > 0)     { const j = i - 1;   if (coverage[j] && !ids[j] && index[j] === cidx) { ids[j] = id; queue[tail++] = j; } }
        if (x < w - 1) { const j = i + 1;   if (coverage[j] && !ids[j] && index[j] === cidx) { ids[j] = id; queue[tail++] = j; } }
        if (y > 0)     { const j = i - w;   if (coverage[j] && !ids[j] && index[j] === cidx) { ids[j] = id; queue[tail++] = j; } }
        if (y < h - 1) { const j = i + w;   if (coverage[j] && !ids[j] && index[j] === cidx) { ids[j] = id; queue[tail++] = j; } }
      }
    }

    const next = raw.length - 1;
    // 大分量保留；碎屑并入最近同色大分量（或丢弃）
    const large = [];
    const finalOf = new Int32Array(next + 1);
    let count = 0;
    for (let t = 1; t <= next; t++) {
      if (raw[t].area >= min) { finalOf[t] = ++count; large.push(t); }
    }
    const remap = new Int32Array(next + 1);
    for (let t = 1; t <= next; t++) {
      if (raw[t].area >= min) { remap[t] = finalOf[t]; continue; }
      let best = -1, bestD = Infinity;
      for (const L of large) {
        if (raw[L].cidx !== raw[t].cidx) continue;
        const d = centerDist2(raw[t].bbox, raw[L].bbox);
        if (d < bestD) { bestD = d; best = L; }
      }
      remap[t] = best >= 0 ? finalOf[best] : 0;
    }

    // 最终 comps（0-indexed，comps[i] 对应区域 id i+1），碎屑并入其目标大分量
    const comps = [];
    for (let f = 1; f <= count; f++) {
      const t = large[f - 1];   // large 按 tempId 升序，finalOf[t] == f
      comps.push({ cidx: raw[t].cidx, area: raw[t].area, bbox: raw[t].bbox.slice() });
    }
    for (let t = 1; t <= next; t++) {
      if (raw[t].area >= min) continue;
      const f = remap[t];
      if (!f) continue;
      const c = comps[f - 1];
      c.area += raw[t].area;
      const b = raw[t].bbox;
      if (b[0] < c.bbox[0]) c.bbox[0] = b[0];
      if (b[1] < c.bbox[1]) c.bbox[1] = b[1];
      if (b[2] > c.bbox[2]) c.bbox[2] = b[2];
      if (b[3] > c.bbox[3]) c.bbox[3] = b[3];
    }
    for (let i = 0; i < n; i++) {
      if (ids[i]) ids[i] = remap[ids[i]];
    }
    return { ids, comps };
  }

  /* ================= kind / 层级 ================= */

  /**
   * 推断区域 kind。
   * @param comp { area, bbox:[x0,y0,x1,y1] }
   * @param ctx  { textArea=0, maxArea=comp.area, center=[512,512] }
   * @returns 'text' | 'stroke' | 'frame' | 'fill'
   */
  function kindOf(comp, ctx) {
    ctx = ctx || {};
    const textArea = ctx.textArea || 0;
    const maxArea = ctx.maxArea != null ? ctx.maxArea : comp.area;
    const center = ctx.center || [RES >> 1, RES >> 1];
    const b = comp.bbox;
    // 1) 文字 entry 覆盖像素 → text
    if (textArea > 0) return 'text';
    // 2) 描边：bbox 极扁（短边/长边 < 0.12）且面积较小（非最大区域）
    const w = b[2] - b[0], h = b[3] - b[1];
    const long = Math.max(w, h), short = Math.min(w, h);
    if (long > 0 && short / long < STROKE_ASPECT && comp.area < maxArea) return 'stroke';
    // 3) 外框：面积占比最大且含中心
    if (comp.area === maxArea &&
        center[0] >= b[0] && center[0] <= b[2] &&
        center[1] >= b[1] && center[1] <= b[3]) return 'frame';
    // 4) 其余
    return 'fill';
  }

  /**
   * 最近父区：region B 的 bbox 被 region A 完全包含 → B.parentId = A.id。
   * @param idx  子区在 comps 中的下标（0-based）
   * @param comps 区域数组（0-based，comps[i].bbox）
   * @returns 最近（最小 bbox 面积）完全包含者的 id（1-based），无则 null
   */
  function parentOf(idx, comps) {
    const me = comps[idx];
    if (!me) return null;
    const x0 = me.bbox[0], y0 = me.bbox[1], x1 = me.bbox[2], y1 = me.bbox[3];
    let best = null, bestArea = Infinity;
    for (let i = 0; i < comps.length; i++) {
      if (i === idx) continue;
      const b = comps[i].bbox;
      const contains = b[0] <= x0 && b[1] <= y0 && b[2] >= x1 && b[3] >= y1;
      const strictlyLarger = b[0] < x0 || b[1] < y0 || b[2] > x1 || b[3] > y1;
      if (!contains || !strictlyLarger) continue;
      const a = (b[2] - b[0]) * (b[3] - b[1]);
      if (a < bestArea) { bestArea = a; best = i; }
    }
    return best === null ? null : best + 1;
  }

  // z 序：描边/文字在填充之上
  function zOf(kind) {
    return (kind === 'stroke' || kind === 'text') ? 1 : 0;
  }

  const KIND_LABELS = { fill: '填充', stroke: '描边', text: '文字', frame: '外框' };
  function defaultName(kind, id) {
    return (KIND_LABELS[kind] || '区域') + ' ' + id;
  }

  function toHex(rgb) {
    if (!rgb) return '#000000';
    const hex = v => (v < 0 ? 0 : v > 255 ? 255 : v).toString(16).padStart(2, '0');
    return '#' + hex(rgb[0]) + hex(rgb[1]) + hex(rgb[2]);
  }

  /* ================= 栅格化（仅 build 使用，浏览器专属） ================= */

  // 文字 entry 覆盖掩膜（与 albedo.rasterize 同仿射/同字体）
  function rasterTextCoverage(entries, base, N) {
    const c = document.createElement('canvas');
    c.width = N; c.height = N;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, N, N);
    ctx.fillStyle = '#000';
    for (const e of entries) {
      if (e.kind !== 'text') continue;
      ctx.save();
      ctx.setTransform(base.a, base.b, base.c, base.d, base.e, base.f);
      if (e.m) ctx.transform(e.m[0], e.m[1], e.m[2], e.m[3], e.m[4], e.m[5]);
      ctx.font = `${e.weight !== 'normal' ? e.weight + ' ' : ''}${e.size}px ${e.family}`;
      ctx.textAlign = e.anchor === 'middle' ? 'center' : e.anchor === 'end' ? 'right' : 'left';
      ctx.fillText(e.text, e.x, e.y);
      ctx.restore();
    }
    const img = ctx.getImageData(0, 0, N, N).data;
    const mask = new Uint8Array(N * N);
    for (let i = 0, j = 3; i < N * N; i++, j += 4) mask[i] = img[j] > ALPHA_MIN ? 1 : 0;
    return mask;
  }

  /* ================= 主入口 ================= */

  /**
   * 构建区域图（换图时调用一次，浏览器专属）
   * @param parsed svg-parser.parse 输出（entries）
   * @param geom   contours 几何（只用 allBBox 取景）
   * @returns { res, ids:Int32Array, regions, count, fit, viewBox }
   */
  function build(parsed, geom) {
    const vb = (geom && geom.allBBox && NS.sdf.bboxToViewBox(geom.allBBox))
      || (parsed && parsed.viewBox)
      || { x: 0, y: 0, w: 240, h: 240 };
    const pad = Math.max(8, Math.round(RES * PAD));
    const fit = NS.sdf.fitTransform(vb, RES, RES, pad);
    const albedo = NS.albedo.rasterize(parsed.entries, fit, RES);
    const n = RES * RES;

    const coverage = new Uint8Array(n);
    for (let i = 0, j = 3; i < n; i++, j += 4) coverage[i] = albedo[j] > ALPHA_MIN ? 1 : 0;

    const q = quantize(albedo, MAX_COLORS);
    const cc = components(q.index, coverage, RES, RES, MIN_AREA);
    const ids = cc.ids;
    const comps = cc.comps;
    const count = comps.length;

    // 文字覆盖 → 每区域 textArea
    const textMask = rasterTextCoverage(parsed.entries, fit, RES);
    const textArea = new Int32Array(count);
    for (let i = 0; i < n; i++) {
      const id = ids[i];
      if (id && textMask[i]) textArea[id - 1]++;
    }

    let maxArea = 0;
    for (const c of comps) if (c.area > maxArea) maxArea = c.area;
    const center = [RES >> 1, RES >> 1];

    const regions = comps.map((c, i) => {
      const kind = kindOf(c, { textArea: textArea[i], maxArea, center });
      return {
        id: i + 1,
        name: defaultName(kind, i + 1),
        kind,
        color: toHex(q.palette[c.cidx - 1]),
        colorOverride: null,
        material: 0,
        heightOffset: 0,
        visible: true,
        locked: false,
        z: zOf(kind),
        bbox: c.bbox,
        areaPx: c.area,
        parentId: parentOf(i, comps),
      };
    });

    return { res: RES, ids, regions, count, fit, viewBox: vb };
  }

  /* ================= 区域图 → 贴图 / 拾取 ================= */

  // 区域图 UV → 区域 id（越界返回 0）
  function regionAt(rg, u, v) {
    if (!rg || !rg.ids) return 0;
    const res = rg.res;
    const x = Math.floor(u * res);
    const y = Math.floor(v * res);
    if (!(x >= 0 && y >= 0 && x < res && y < res)) return 0;
    return rg.ids[y * res + x];
  }

  // id 贴图：R+G = id（16bit），B = 材质槽（0..6），A = (id && visible) ? 255 : 0
  function idPixels(rg) {
    const n = rg.res * rg.res;
    const px = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) {
      const id = rg.ids[i];
      const r = id ? rg.regions[id - 1] : null;
      const o = i * 4;
      px[o] = id & 255;
      px[o + 1] = (id >> 8) & 255;
      px[o + 2] = r ? r.material : 0;
      px[o + 3] = (id && r && r.visible) ? 255 : 0;
    }
    return { pixels: px, res: rg.res };
  }

  // 颜色覆盖贴图：A=255 表示该区域 colorOverride 已设（RGB=覆盖色），否则全 0
  function colorOverridePixels(rg) {
    const n = rg.res * rg.res;
    const px = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) {
      const id = rg.ids[i];
      const r = id ? rg.regions[id - 1] : null;
      const o = i * 4;
      if (r && r.colorOverride) {
        const c = NS.regionFill.hexToRgb(r.colorOverride);
        if (c) {
          px[o] = c[0]; px[o + 1] = c[1]; px[o + 2] = c[2]; px[o + 3] = 255;
        }
      }
    }
    return { pixels: px, res: rg.res };
  }

  /* 合并 LUT 纹理（WebGL1 禁止动态索引 uniform 数组，改用 texture2D 动态 UV）：
   * **256×4** RGBA8（2026-12-03 由 256×2 扩展，见方案 01 分册 §4 方案 A3）：
   *   第 0 行 = 区域 id → 高度偏移（px@2048，0..40 直接存字节）
   *   第 1 行 = 材质预设，槽 s=1..9 为各质感预设，**s=7 为 INHERIT（该图案的 effective 材质 liveMat）**，
   *            **s=8 为 COLORIZE（自动配色跟随材质，uColorizeOn 为 1 时使用）**
   *            每槽占 LUT_STRIDE(5) 个 texel [s*5 .. s*5+4]：
   *              +0 = (baseR, baseG, baseB, ambient*255)
   *              +1 = (diffuse*255, specular*255, metallic*255, roughness*255)
   *              +2 = (shininess, ior/2.55*255, hueShiftSpeed/2*255, hologramStrength*255)
   *              +3 = (envStrength/2*255, sparkle*255, dispersion/2*255, transmission*255)
   *              +4 = (facetScale, facetTilt*255, 预留 0, 预留 0)
   *   第 2 行 = **平面配色**（文本层用），每槽占 LUT_FLAT_STRIDE(6) 个 texel [s*6 .. s*6+5]：
   *              +0 = (C0.rgb, flatSheen*255)   +1 = (C1.rgb, flatAniso*255)
   *              +2 = (C2.rgb, flatEdgePx)      +3 = (C3.rgb, flatGrain*255)
   *              +4 = (C4.rgb, 预留 0)          +5 = 预留
   *   第 3 行 = 预留（保持 0）
   * 打包与片元 texelToMat / flatLutFetch 的乘数必须成对修改（test-material-lut / test-flat-material 守护）。
   *
   * 为什么加行而不是加纹理：纹理单元已用到 10 个（WebGL1 只保证 8），再加采样器会让低端设备链接失败；
   * 256×4 只多占 2 KB 显存，采样次数不变。 */
  const LUT_STRIDE = 5;
  const LUT_INHERIT_SLOT = 7;
  /* 槽 8 起点 texel = 40，末端 = 44 < 256（不越界）；槽 1..7 的写入值逐字节不变 */
  const LUT_COLORIZE_SLOT = 8;
  const LUT_ROWS = 4;
  const LUT_FLAT_STRIDE = 6;

  /* 把一份材质写进 LUT 第 1 行的某个槽（打包是唯一真源，解包在片元 texelToMat）。
   * 行偏移 = 第 1 行 × 行宽：LUT 扩到 4 行后这里仍必须指向第 1 行，不能跟着 H 变。 */
  function writeLutSlot(px, s, m) {
    const b = (256 * 1 + s * LUT_STRIDE) * 4;
    px[b] = m.baseColor[0]; px[b + 1] = m.baseColor[1]; px[b + 2] = m.baseColor[2]; px[b + 3] = Math.round(m.ambient * 255);
    px[b + 4] = Math.round(m.diffuse * 255); px[b + 5] = Math.round(m.specular * 255);
    px[b + 6] = Math.round(m.metallic * 255); px[b + 7] = Math.round(m.roughness * 255);
    px[b + 8] = Math.max(0, Math.min(255, Math.round(m.shininess)));
    px[b + 9] = Math.round(m.ior / 2.55 * 255);
    px[b + 10] = Math.round(m.hueShiftSpeed / 2 * 255);
    px[b + 11] = Math.round(m.hologramStrength * 255);
    px[b + 12] = Math.round(m.envStrength / 2 * 255);
    px[b + 13] = Math.round(m.sparkle * 255);
    px[b + 14] = Math.round(m.dispersion / 2 * 255);
    px[b + 15] = Math.round(m.transmission * 255);
    px[b + 16] = Math.round(m.facetScale);
    px[b + 17] = Math.round(m.facetTilt * 255);
    /* b+18 / b+19 预留：保持 0 */
  }

  const u8 = v => Math.max(0, Math.min(255, Math.round(v)));

  /* 把一份材质的**平面配色**写进 LUT 第 2 行的某个槽（解包在片元 flatLutFetch）。
   * 5 个色点固定打包，不足 5 个时末尾重复最后一点（片元 flatRamp 按 4 段读取，不会越界）。 */
  function writeFlatSlot(px, s, m) {
    const b = (256 * 2 + s * LUT_FLAT_STRIDE) * 4;
    const stops = (m && Array.isArray(m.flatStops) && m.flatStops.length) ? m.flatStops : [];
    const pick = i => (stops[Math.min(i, stops.length - 1)] || { rgb: [0, 0, 0] }).rgb;
    const scal = [u8((m.flatSheen || 0) * 255), u8((m.flatAniso || 0) * 255),
      u8(m.flatEdgePx || 24), u8((m.flatGrain || 0) * 255), 0];
    for (let i = 0; i < 5; i++) {
      const rgb = pick(i);
      const o = b + i * 4;
      px[o] = u8(rgb[0] * 255); px[o + 1] = u8(rgb[1] * 255); px[o + 2] = u8(rgb[2] * 255);
      px[o + 3] = scal[i];
    }
    /* +5 预留保持 0 */
  }

  /**
   * @param rg         区域图（可 null）
   * @param liveMat    INHERIT 槽 7 的材质：逐图案作用域后传入该图案的 effective 材质
   *                   （文本 Pass 仍传 state.mat）
   * @param colorizeMat 可选：COLORIZE 槽 8。自动配色且 syncMat 时为 gold 预设，
   *                   否则与槽 7 相同。槽 8 为追加，不重排既有 1..7（test-materials 冻结）。 */
  function regionLutPixels(rg, liveMat, colorizeMat) {
    if (!liveMat || !Array.isArray(liveMat.baseColor)) {
      throw new TypeError('regionLutPixels: liveMat 必填（文本材质槽 0 = 跟随图案层，需要实时材质）');
    }
    const W = 256, H = LUT_ROWS, px = new Uint8Array(W * H * 4);
    /* 默认全 0（含 alpha）：LUT 第 1/2 行是数据行，alpha=255 会被解包当成传输率/holo 等垃圾值。
     * 预留 texel 必须保持 0（test-materials / test-text-material 守护）。 */
    if (rg) for (const r of rg.regions) if (r.id >= 0 && r.id < W) {
      px[r.id * 4] = Math.max(0, Math.min(255, Math.round(r.heightOffset)));
      px[r.id * 4 + 3] = 255;   /* 第 0 行 alpha 无意义，保持不透明便于调试 */
    }
    const KEYS = NS.materials.KEYS;
    /* 槽位一律从 SLOT_OF 取（唯一真源）：新增材质只能追加，且不得占用保留槽 7/8。
     * 若新增材质按下标硬编码 i+1，第 7 个材质会写到槽 7（INHERIT），
     * 「文本跟随图案层」就会被木制覆盖 —— 这里显式断言拦住。 */
    const SLOT_OF = NS.materials.SLOT_OF || {};
    for (const k of KEYS) {
      const slot = SLOT_OF[k];
      if (!(slot >= 1 && slot < 256)) throw new TypeError('regionLutPixels: KEYS 中的 ' + k + ' 缺少合法 SLOT_OF 槽位');
      if (slot === LUT_INHERIT_SLOT || slot === LUT_COLORIZE_SLOT) {
        throw new RangeError('regionLutPixels: 材质 ' + k + ' 的槽位 ' + slot + ' 与保留槽（INHERIT/COLORIZE）冲突');
      }
      writeLutSlot(px, slot, NS.materials.PRESETS[k]);
      writeFlatSlot(px, slot, NS.materials.PRESETS[k]);
    }
    /* INHERIT：该图案的 effective 材质（整体态 = state.mat，与改动前一致） */
    writeLutSlot(px, LUT_INHERIT_SLOT, liveMat);
    writeFlatSlot(px, LUT_INHERIT_SLOT, liveMat);
    /* COLORIZE（槽 8）：自动配色跟随材质时用 */
    const cm = colorizeMat || liveMat;
    writeLutSlot(px, LUT_COLORIZE_SLOT, cm);
    writeFlatSlot(px, LUT_COLORIZE_SLOT, cm);
    return { pixels: px, res: W, height: H };
  }

  NS.regionize = {
    build, regionAt, idPixels, colorOverridePixels, regionLutPixels,
    RES, MIN_AREA, MAX_COLORS, LUT_STRIDE, LUT_INHERIT_SLOT, LUT_COLORIZE_SLOT,
    LUT_ROWS, LUT_FLAT_STRIDE,
    _test: { quantize, components, kindOf, parentOf, regionAt, idPixels, colorOverridePixels, regionLutPixels, writeLutSlot },
  };
})();
