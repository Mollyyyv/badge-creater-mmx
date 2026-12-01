/*!
 * region-fill.js — 封闭区域填色（Region Fill）
 * 职责：
 *  1. 按「与 SDF 同源的墨线掩膜」在固定分辨率上做连通域识别，得到每个封闭空白区的区域 id
 *     （接触画布边界的连通域判为外部，不可填；过小的碎屑丢弃）
 *  2. 把「区域 id → 颜色」重绘成一张 RGBA 填色贴图（平涂色，与底座底色同款，不进 PBR）
 *  3. 提供 UV 仿射：SDF 取景（随底座开关/倍率变化）→ 区域图固定内容取景
 * 设计约束：
 *  - 区域图固定 1024² + 内容包围盒取景，**与底座/预览分辨率无关** → 区域 id 稳定，
 *    底座开关、SDF 分辨率变化都不会让已填色错位或串色
 *  - 只在换图时构建一次；填色/擦除只重绘贴图，不触碰 SDF
 *  - 纯函数，无 PixiJS 依赖（可进 test.html / Node 自测）
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  const RES = 1024;      // 区域图固定分辨率（id 稳定性依赖此常量不被运行时改动）
  const MIN_AREA = 20;   // 最小可填面积（px² @1024），过滤描边碎屑
  const PAD_RATIO = 0.03;
  /* 外扩用的同尺寸快照缓存（rasterizePaint 私有；调用链全同步，可安全复用） */
  const buffer = { snapshot: null };

  /* 解析 #rrggbb → [r,g,b]（0..255）；失败返回 null */
  function hexToRgb(hex) {
    if (typeof hex !== 'string') return null;
    const m = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim());
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function getColor(fills, id) {
    if (!fills) return null;
    if (typeof fills.get === 'function') return fills.get(id) || fills.get(String(id)) || null;
    return fills[id] || fills[String(id)] || null;
  }

  function fillCount(fills) {
    if (!fills) return 0;
    let n = 0;
    if (typeof fills.forEach === 'function' && !Array.isArray(fills)) {
      fills.forEach((v, k) => { if (v) n++; });
      return n;
    }
    for (const k of Object.keys(fills)) if (fills[k]) n++;
    return n;
  }

  /**
   * 构建区域图（换图时调用一次）
   * @param parsed svg-parser.parse 输出（entries 已按可见图元过滤）
   * @param geom   contours / stroke 几何（只用 allBBox 取景）
   * @returns { res, ids:Int32Array, count, fit, bboxes:Int32Array }
   */
  function build(parsed, geom) {
    const vb = (geom && geom.allBBox && NS.sdf.bboxToViewBox(geom.allBBox))
      || parsed.viewBox || { x: 0, y: 0, w: 240, h: 240 };
    const pad = Math.max(8, Math.round(RES * PAD_RATIO));
    const fit = NS.sdf.fitTransform(vb, RES, RES, pad);
    /* 与 SDF 完全同源的墨线定义：1 = 墨线，0 = 可填空白 */
    const ink = NS.sdf.rasterMask(parsed.entries, fit, RES);

    const n = RES * RES;
    const ids = new Int32Array(n);   // 0 = 不可填（墨线/外部/碎屑），>0 = 区域 id
    const queue = new Int32Array(n);
    const comps = [{ area: 0, border: false }]; // 组件元数据，下标 = 临时 id
    let nextId = 0;

    /* 两遍法：先给全部连通域临时编号（含将被丢弃的），再统一重映射为 1..count，
     * 避免为每个连通域维护像素列表（最大连通域可达百万像素） */
    for (let start = 0; start < n; start++) {
      if (ink[start] || ids[start]) continue;
      const id = ++nextId;
      let head = 0, tail = 0, area = 0, border = false;
      queue[tail++] = start;
      ids[start] = id;
      while (head < tail) {
        const i = queue[head++];
        area++;
        const x = i % RES;
        const y = (i / RES) | 0;
        if (x === 0 || y === 0 || x === RES - 1 || y === RES - 1) border = true;
        if (x > 0) { const j = i - 1; if (!ink[j] && !ids[j]) { ids[j] = id; queue[tail++] = j; } }
        if (x < RES - 1) { const j = i + 1; if (!ink[j] && !ids[j]) { ids[j] = id; queue[tail++] = j; } }
        if (y > 0) { const j = i - RES; if (!ink[j] && !ids[j]) { ids[j] = id; queue[tail++] = j; } }
        if (y < RES - 1) { const j = i + RES; if (!ink[j] && !ids[j]) { ids[j] = id; queue[tail++] = j; } }
      }
      comps.push({ area, border });
    }

    /* 重映射：外部连通域（触边）与碎屑不分配 id */
    const remap = new Int32Array(nextId + 1);
    let count = 0;
    for (let id = 1; id <= nextId; id++) {
      const c = comps[id];
      if (!c.border && c.area >= MIN_AREA) remap[id] = ++count;
    }
    const bboxes = new Int32Array((count + 1) * 4); // 每区包围盒（填色时只在该范围做边缘外扩）
    for (let i = 0; i < count; i++) {
      bboxes[i * 4] = RES; bboxes[i * 4 + 1] = RES;
      bboxes[i * 4 + 2] = -1; bboxes[i * 4 + 3] = -1;
    }
    for (let y = 0; y < RES; y++) {
      const row = y * RES;
      for (let x = 0; x < RES; x++) {
        const i = row + x;
        const id = remap[ids[i]];
        ids[i] = id;
        if (id) {
          const o = id * 4;
          if (x < bboxes[o]) bboxes[o] = x;
          if (y < bboxes[o + 1]) bboxes[o + 1] = y;
          if (x > bboxes[o + 2]) bboxes[o + 2] = x;
          if (y > bboxes[o + 3]) bboxes[o + 3] = y;
        }
      }
    }

    return { res: RES, ids, count, fit, bboxes, viewBox: vb };
  }

  /**
   * SDF 采样坐标(suv) → 区域图 UV 的仿射（regionUv = suv * scale + offset）
   * 推导：SDF 的 X = x·sS + tS，u = X/resS；区域图 v = (x·sR + tR)/resR
   */
  function uvTransform(sdfOut, region) {
    if (!sdfOut || !sdfOut.fit || !region || !region.fit) {
      return { scale: [1, 1], offset: [0, 0] };
    }
    const sS = sdfOut.fit.scale;
    const sR = region.fit.scale;
    const k = (sdfOut.res * sR) / (sS * region.res);
    return {
      scale: [k, k],
      offset: [
        (region.fit.tx - sdfOut.fit.tx * (sR / sS)) / region.res,
        (region.fit.ty - sdfOut.fit.ty * (sR / sS)) / region.res,
      ],
    };
  }

  /* 区域图 UV → 区域 id（0 = 不可填） */
  function regionAt(region, u, v) {
    if (!region) return 0;
    const res = region.res;
    const x = Math.floor(u * res);
    const y = Math.floor(v * res);
    if (!(x >= 0 && y >= 0 && x < res && y < res)) return 0;
    return region.ids[y * res + x];
  }

  /**
   * 区域 id 着色结果 → RGBA 填色贴图（无填色返回 null）
   * 平涂色：rgb 直接写颜色、a = 255；未填区域全透明。
   * 每个已填区域按 1px 外扩（覆盖墨线边缘），避免 1024 区域图与高分辨率 SDF
   * 边界产生发丝缝；颜色在片元侧按 (1−墨线alpha) 门控，不会染到墨线上。
   *
   * @param reuse 可选：上一次返回的 { pixels, res }。尺寸一致时**复用并清零**该缓冲，
   *              避免批量重绘（N 个图案 / 自动配色）反复分配 4MB 临时数组造成 GC 抖动。
   *              调用方保证同一时刻只有一个 rasterizePaint 在跑（现有调用链全同步）。
   */
  function rasterizePaint(region, fills, reuse) {
    if (!region) return null;
    const total = fillCount(fills);
    if (!total) return null;
    const res = region.res;
    const n = res * res;
    const ids = region.ids;
    const need = n * 4;
    const out = (reuse && reuse.pixels && reuse.pixels.length === need) ? reuse.pixels : new Uint8Array(need);
    out.fill(0);   /* 复用时必须先清零：否则上一轮的填色会残留 */
    let minX = res, minY = res, maxX = -1, maxY = -1;

    for (let i = 0; i < n; i++) {
      const id = ids[i];
      if (!id) continue;
      const hex = getColor(fills, id);
      const rgb = hex && hexToRgb(hex);
      if (!rgb) continue;
      const o = i * 4;
      out[o] = rgb[0]; out[o + 1] = rgb[1]; out[o + 2] = rgb[2]; out[o + 3] = 255;
      const x = i % res, y = (i / res) | 0;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    if (maxX < 0) return null;

    /* 1px 外扩：只扫已填区域的并集包围盒，把颜色/alpha 写入紧邻的墨线像素 */
    const x0 = Math.max(0, minX - 1), y0 = Math.max(0, minY - 1);
    const x1 = Math.min(res - 1, maxX + 1), y1 = Math.min(res - 1, maxY + 1);
    /* 快照，避免外扩级联（只扩 1px）；同尺寸复用一份私有快照 */
    const src = (buffer.snapshot && buffer.snapshot.length === need) ? buffer.snapshot : new Uint8Array(need);
    buffer.snapshot = src;
    src.set(out);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const i = y * res + x;
        const o = i * 4;
        if (src[o + 3]) continue;
        let rr = 0, gg = 0, bb = 0, hit = 0;
        for (let dy = -1; dy <= 1 && !hit; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= res) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= res) continue;
            const so = (yy * res + xx) * 4;
            if (src[so + 3]) { rr = src[so]; gg = src[so + 1]; bb = src[so + 2]; hit = 1; break; }
          }
        }
        if (hit) { out[o] = rr; out[o + 1] = gg; out[o + 2] = bb; out[o + 3] = 255; }
      }
    }

    return { pixels: out, res, count: total };
  }

  NS.regionFill = {
    build, uvTransform, regionAt, rasterizePaint, hexToRgb, fillCount,
    RES, MIN_AREA,
    _test: { hexToRgb, getColor },
  };
})();
