/*!
 * sdf.js — 距离场生成模块
 * 管线：
 *  1. Canvas 2D 栅格化（mask：全部图形 fill+stroke；outer：仅外轮廓填充的剪影）
 *  2. 边界像素提取 → Felzenszwalb 精确欧氏距离变换（O(n)，异步分块，带进度）
 *  3. 有符号距离：内部 +，外部 −（镂空区域为 −）
 *  4. 归一化后以 16bit×2 通道打包进 RGBA 纹理（R+G=mask 距离，B+A=外轮廓距离）
 * 说明：功能等价于 svg-path-sdf 的栅格化+距离场，但采用 O(n) 精确 EDT，
 *      在 2048² 下性能与精度均远优于其 BFS 式近似。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  /* ================= 纯函数（可独立测试，不依赖 PIXI） ================= */

  // 提取边界像素（4 邻域值不同即边界）
  function boundarySites(mask, w, h, out) {
    const n = w * h;
    const sites = out || new Uint8Array(n);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      const rowU = y > 0 ? row - w : -1;
      const rowD = y < h - 1 ? row + w : -1;
      for (let x = 0; x < w; x++) {
        const i = row + x;
        const b = mask[i];
        let s = 0;
        if (x > 0 && mask[i - 1] !== b) s = 1;
        else if (x < w - 1 && mask[i + 1] !== b) s = 1;
        else if (rowU >= 0 && mask[rowU + x] !== b) s = 1;
        else if (rowD >= 0 && mask[rowD + x] !== b) s = 1;
        sites[i] = s;
      }
    }
    return sites;
  }

  // Felzenszwalb-Huttenlocher 一维平方距离变换
  // f: 源值（0=站点，Infinity=非站点）；d: 输出 d[q] = min_k (q-k)² + f[k]
  function edt1d(f, n, d, v, z) {
    let k = 0;
    v[0] = 0; z[0] = -1e30; z[1] = 1e30;
    for (let q = 1; q < n; q++) {
      const fq = f[q];
      if (fq === Infinity) continue;
      let s = ((fq + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) {
        k--;
        s = ((fq + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      }
      k++;
      v[k] = q; z[k] = s; z[k + 1] = 1e30;
    }
    k = 0;
    for (let q = 0; q < n; q++) {
      while (z[k + 1] < q) k++;
      d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
    }
  }

  // 二维 EDT：先逐列后逐行（可分离性保证精确欧氏距离）
  function edt2dSync(sites, w, h, out) {
    const g = new Float32Array(w * h);
    const m = Math.max(w, h);
    const colF = new Float32Array(m), colD = new Float32Array(m);
    const v = new Int32Array(m), z = new Float32Array(m + 1);
    for (let x = 0; x < w; x++) {
      for (let y = 0; y < h; y++) colF[y] = sites[y * w + x] ? 0 : Infinity;
      edt1d(colF, h, colD, v, z);
      for (let y = 0; y < h; y++) g[y * w + x] = colD[y];
    }
    const rowF = new Float32Array(w), rowD = new Float32Array(w);
    for (let y = 0; y < h; y++) {
      const off = y * w;
      for (let x = 0; x < w; x++) rowF[x] = g[off + x];
      edt1d(rowF, w, rowD, v, z);
      for (let x = 0; x < w; x++) out[off + x] = rowD[x];
    }
    return out;
  }

  // 异步版本（分块让出主线程，报告进度 0..1）
  async function edt2dAsync(sites, w, h, out, onProgress) {
    const g = new Float32Array(w * h);
    const m = Math.max(w, h);
    const colF = new Float32Array(m), colD = new Float32Array(m);
    const rowF = new Float32Array(w), rowD = new Float32Array(w);
    const v = new Int32Array(m), z = new Float32Array(m + 1);
    /* 让出主线程的策略：**累计满一个时间片才让一次**，而不是每 64 列就 yield。
     * 旧写法每次 yield 都 new 一个 setTimeout(0)，浏览器对嵌套定时器有 4ms 下限，
     * 无头/后台标签页还会被节流到数百 ms —— 1024² 要 yield 32 次，实测 22s（Node 同步只要 0.3s）。
     * 现在按 25ms 时间片让出：总让出次数 ≈ 计算耗时/25ms，既保持界面可响应，又不被节流放大。 */
    const SLICE_MS = 25;
    let sliceStart = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    const now = () => ((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now());
    const maybeYield = async () => {
      if (now() - sliceStart < SLICE_MS) return;
      await new Promise(r => setTimeout(r, 0));
      sliceStart = now();
    };

    for (let x = 0; x < w; x++) {
      for (let y = 0; y < h; y++) colF[y] = sites[y * w + x] ? 0 : Infinity;
      edt1d(colF, h, colD, v, z);
      for (let y = 0; y < h; y++) g[y * w + x] = colD[y];
      if ((x & 15) === 15) {
        await maybeYield();
        if (onProgress) onProgress((x + 1) / (w + h));
      }
    }
    for (let y = 0; y < h; y++) {
      const off = y * w;
      for (let x = 0; x < w; x++) rowF[x] = g[off + x];
      edt1d(rowF, w, rowD, v, z);
      for (let x = 0; x < w; x++) out[off + x] = rowD[x];
      if ((y & 15) === 15) {
        await maybeYield();
        if (onProgress) onProgress((w + y + 1) / (w + h));
      }
    }
    return out;
  }

  // 由二值 mask 计算有符号距离场（内部 +，外部 −）
  async function signedField(mask, w, h, onProgress) {
    const n = w * h;
    const sites = boundarySites(mask, w, h);
    let total = 0;
    for (let i = 0; i < n; i++) total += sites[i];
    const field = new Float32Array(n);
    if (total === 0) return { field, empty: true };
    const d = new Float32Array(n);
    await edt2dAsync(sites, w, h, d, onProgress);
    for (let i = 0; i < n; i++) {
      const v = Math.sqrt(d[i]);
      field[i] = mask[i] ? v : -v;
    }
    return { field, empty: false };
  }

  /* ================= 栅格化 ================= */

  function fitTransform(vb, W, H, pad) {
    const scale = Math.min((W - 2 * pad) / vb.w, (H - 2 * pad) / vb.h);
    const tx = (W - vb.w * scale) / 2 - vb.x * scale;
    const ty = (H - vb.h * scale) / 2 - vb.y * scale;
    return { a: scale, b: 0, c: 0, d: scale, e: tx, f: ty, scale, tx, ty };
  }

  function readMask(ctx, N) {
    const img = ctx.getImageData(0, 0, N, N).data;
    const mask = new Uint8Array(N * N);
    for (let i = 0, j = 3; i < N * N; i++, j += 4) mask[i] = img[j] > 127 ? 1 : 0;
    return mask;
  }

  // 全部图形（填充 + 描边 + 文字）→ 徽章掩膜
  function rasterMask(entries, base, N) {
    const c = document.createElement('canvas');
    c.width = N; c.height = N;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#000';
    ctx.strokeStyle = '#000';
    for (const e of entries) {
      ctx.save();
      ctx.setTransform(base.a, base.b, base.c, base.d, base.e, base.f);
      ctx.transform(e.m[0], e.m[1], e.m[2], e.m[3], e.m[4], e.m[5]);
      if (e.kind === 'text') {
        ctx.font = `${e.weight !== 'normal' ? e.weight + ' ' : ''}${e.size}px ${e.family}`;
        ctx.textAlign = e.anchor === 'middle' ? 'center' : e.anchor === 'end' ? 'right' : 'left';
        ctx.fillText(e.text, e.x, e.y);
      } else {
        if (e.fill) ctx.fill(e.path2d, e.fillRule === 'evenodd' ? 'evenodd' : 'nonzero');
        if (e.stroke) {
          ctx.lineWidth = e.strokeWidth;
          ctx.lineCap = e.strokeCap;
          ctx.lineJoin = e.strokeJoin;
          ctx.stroke(e.path2d);
        }
      }
      ctx.restore();
    }
    return readMask(ctx, N);
  }

  // 仅外轮廓（镂空不参与）→ 剪影掩膜，供外边界倒角使用
  function rasterOuter(outers, base, N) {
    const c = document.createElement('canvas');
    c.width = N; c.height = N;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    let d = '';
    for (const poly of outers) {
      d += 'M' + (poly[0] * base.scale + base.tx).toFixed(2) + ',' + (poly[1] * base.scale + base.ty).toFixed(2);
      for (let i = 2; i < poly.length; i += 2) {
        d += 'L' + (poly[i] * base.scale + base.tx).toFixed(2) + ',' + (poly[i + 1] * base.scale + base.ty).toFixed(2);
      }
      d += 'Z';
    }
    ctx.fillStyle = '#000';
    ctx.fill(new Path2D(d), 'nonzero');
    return readMask(ctx, N);
  }

  /* ================= 打包与纹理 ================= */

  // 0..1 → 16bit 拆分为两个 8bit 通道（线性滤波下精确可还原）
  function pack(v01) {
    const x = Math.round(Math.min(Math.max(v01, 0), 1) * 65535);
    return [(x >> 8) & 255, x & 255];
  }

  function maxAbs(f) {
    let m = 0;
    for (let i = 0; i < f.length; i++) {
      const v = Math.abs(f[i]);
      if (v > m) m = v;
    }
    return m;
  }

  function bboxToViewBox(bb) {
    const padX = (bb[2] - bb[0]) * 0.04 || 10;
    const padY = (bb[3] - bb[1]) * 0.04 || 10;
    return { x: bb[0] - padX, y: bb[1] - padY, w: bb[2] - bb[0] + 2 * padX, h: bb[3] - bb[1] + 2 * padY };
  }

  /* 内容中心 → 纹理 UV。fitTransform 的仿射为 X = x·scale + tx（tx 已含 −vb.x·scale），
   * 不能再减一次 vb.x——旧实现写成 (center − vb.x)·scale + tx，等于重复平移：
   * 内置示例偏移 3.8px，内容远离坐标原点（如 0..1024 viewBox 的居中徽章）可偏移
   * 近半张画布 → 底座中心与图案中心不重合。 */
  function contentCenterUv(geom, base, N) {
    return [
      (geom.center[0] * base.scale + base.tx) / N,
      (geom.center[1] * base.scale + base.ty) / N,
    ];
  }

  /* 内容真实包围圆半径（用户单位）。
   * 旧实现用 bbox 对角半长 hypot(w,h)/2 充当 badgeRadiusPx：圆形内容虚增 √2 倍
   * （内置示例 112 → 158.4），底座 R 随 fit 放大后远超画布半宽 → 圆形底座整屏纯色、
   * 五边形只剩角落（底座形状边界根本进不了画布）。
   * 正确语义：外轮廓顶点到中心（= geom.center，与 centerUv 同源）的最大距离，
   * 即内容的最小包围圆半径；包围盒半长边兜底（顶点极值保证不低估），
   * 无外轮廓时回退 geom.radius。 */
  function contentRadius(geom) {
    let r = 0;
    if (geom.center && geom.outers) {
      const cx = geom.center[0], cy = geom.center[1];
      for (const pts of geom.outers) {
        for (let i = 0; i < pts.length; i += 2) {
          const d = Math.hypot(pts[i] - cx, pts[i + 1] - cy);
          if (d > r) r = d;
        }
      }
    }
    if (geom.outerBBox) {
      r = Math.max(r,
        (geom.outerBBox[2] - geom.outerBBox[0]) / 2,
        (geom.outerBBox[3] - geom.outerBBox[1]) / 2);
    }
    return r > 0 ? r : (geom.radius || 0);
  }

  /* 墨线厚度统计（线稿判定用）：
   * maxHalfWidth     = 墨线内部距离场最大值（最粗元素的半宽）
   * typicalHalfWidth = 墨线内部距离的 P90（典型半宽：线稿很小、实心底板很大）
   * fill             = 墨线像素占比
   * mask 为空时按 field > 0 判定墨线（描边管线复用） */
  function inkStats(field, mask) {
    const n = field.length;
    let maxD = 0, count = 0;
    for (let i = 0; i < n; i++) {
      if (mask ? !mask[i] : !(field[i] > 0)) continue;
      count++;
      if (field[i] > maxD) maxD = field[i];
    }
    if (!count || !(maxD > 0)) {
      return { maxHalfWidth: 0, typicalHalfWidth: 0, fill: 0 };
    }
    const bins = 64;
    const hist = new Uint32Array(bins + 1);
    for (let i = 0; i < n; i++) {
      if (mask ? !mask[i] : !(field[i] > 0)) continue;
      const b = Math.min(bins, Math.max(0, Math.round(field[i] / maxD * bins)));
      hist[b]++;
    }
    const target = count * 0.9;
    let acc = 0, p90 = maxD;
    for (let b = 0; b <= bins; b++) {
      acc += hist[b];
      if (acc >= target) { p90 = (b / bins) * maxD; break; }
    }
    return { maxHalfWidth: maxD, typicalHalfWidth: p90, fill: count / n };
  }

  /* 底座感知取景（实心/描边管线共用）：把底座圆盘（圆心 (cx,cy)、半径 R 用户单位）
   * 并入取景盒。底座与图案共用同一 SDF 域，而 fit 只按内容盒取景——radiusScale
   * 使 R×scale 超过纹理半宽时，底座边界整环落在纹理外，画布上只剩被纹理边缘
   * 裁平的色块（圆＝四边裁平、菱形＝四顶点被裁、三角/五边＝顶部顶点被裁）。
   * 并集保证取景盒宽高 ≥ 2R → fit 后 R×scale ≤ (N−2pad)/2，任意倍率完整可见。 */
  function baseAwareViewBox(vb, cx, cy, R) {
    if (!(R > 0)) return vb;
    const x = Math.min(vb.x, cx - R);
    const y = Math.min(vb.y, cy - R);
    const x2 = Math.max(vb.x + vb.w, cx + R);
    const y2 = Math.max(vb.y + vb.h, cy + R);
    return { x, y, w: x2 - x, h: y2 - y };
  }

  /* ================= 主入口 ================= */

  /**
   * 生成徽章 SDF 纹理与元数据
   * @param parsed svg-parser.parse 输出
   * @param geom   contours.extract 输出
   * @param N      输出分辨率（正方形）
   * @param onProgress 进度回调 0..1
   * @param opts   可选 { baseRadiusScale }：底座开启时传入当前倍率，
   *               取景盒并入底座圆盘（contentRadius × baseRadiusScale），
   *               保证底座任意倍率下完整落在纹理域内
   * @returns { res, texture, maskRange, outerRange, centerUv,
   *            badgeRadiusPx（内容真实包围圆半径 × fit 缩放，底座取尺寸用） }
   */
  async function generate(parsed, geom, N, onProgress, opts) {
    /* 优先按内容包围盒取景（viewBox 常带大量留白，内容会缩得很小） */
    let vb = (geom.allBBox && bboxToViewBox(geom.allBBox))
      || parsed.viewBox
      || bboxToViewBox([0, 0, 240, 240]);
    /* 底座开启：取景盒并入底座圆盘（见 baseAwareViewBox）。
     * badgeRadiusPx 随后 = contentRadius × 缩小后的 base.scale，自动 ≤ 可用半宽。 */
    if (opts && opts.baseRadiusScale > 0) {
      vb = baseAwareViewBox(vb, geom.center[0], geom.center[1],
        contentRadius(geom) * opts.baseRadiusScale);
    }
    const pad = Math.max(8, Math.round(N * 0.03));
    const base = fitTransform(vb, N, N, pad);

    // 1. 栅格化（掩膜黑底 + 彩色 albedo 同仿射）
    const mask = rasterMask(parsed.entries, base, N);
    const albedo = NS.albedo ? NS.albedo.rasterize(parsed.entries, base, N) : null;
    const outerMask = (geom.outers && geom.outers.length)
      ? rasterOuter(geom.outers, base, N)
      : mask; // 回退：无填充轮廓（纯描边徽章）时用整体掩膜做倒角

    // 栅格化自检统计：填充率（0~1），供诊断「栅格化为空」问题
    let maskOnes = 0;
    let outerOnes = 0;
    for (let i = 0; i < mask.length; i++) {
      maskOnes += mask[i];
      outerOnes += outerMask[i];
    }
    const maskFill = maskOnes / mask.length;
    const outerFill = outerOnes / outerMask.length;

    // 2. 距离变换
    const m1 = await signedField(mask, N, N, p => onProgress && onProgress(p * 0.45));
    const m2 = outerMask === mask
      ? m1
      : await signedField(outerMask, N, N, p => onProgress && onProgress(0.45 + p * 0.45));

    // 3. 归一化 + 打包（R+G = mask 距离，B+A = 外轮廓距离）
    const maskRange = m1.empty ? 1 : Math.max(1, maxAbs(m1.field));
    const outerRange = m2.empty ? 1 : Math.max(1, maxAbs(m2.field));
    const px = new Uint8Array(N * N * 4);
    for (let i = 0; i < N * N; i++) {
      const o = i * 4;
      const rg = pack(m1.field[i] / maskRange * 0.5 + 0.5);
      const ba = pack(m2.field[i] / outerRange * 0.5 + 0.5);
      px[o] = rg[0]; px[o + 1] = rg[1]; px[o + 2] = ba[0]; px[o + 3] = ba[1];
    }
    if (onProgress) onProgress(0.96);
    if (onProgress) onProgress(1);

    return {
      res: N,
      pixels: px, // 原始 RGBA 字节，由 PixiJS Texture.fromBuffer 直传 GPU（不经 Canvas 二次编码）
      albedo,
      maskRange,
      outerRange,
      centerUv: contentCenterUv(geom, base, N),
      badgeRadiusPx: contentRadius(geom) * base.scale,
      maskFill,
      outerFill,
      /* 本次生成实际使用的取景（区域填色用它把 SDF UV 映射回用户坐标：
       * 底座开关/倍率会改变这个 fit，区域图固定内容取景，二者需换算） */
      fit: base,
      viewBox: vb,
      /* 墨线厚度特征：着色器据此自动判定「线稿」并收敛浮雕/调整材质响应 */
      inkStats: inkStats(m1.field, mask),
    };
  }

  /* 公开的精确欧氏距离（非平方）：文本材质用；原地开方，避免额外分配 */
  function edt2d(sites, w, h, out) {
    edt2dSync(sites, w, h, out);
    for (let i = 0, n = w * h; i < n; i++) out[i] = Math.sqrt(out[i]);
    return out;
  }

  NS.sdf = {
    generate,
    edt2d,
    fitTransform,   // SVG 内容盒 → 纹理适配仿射（描边 SDF 取景复用）
    baseAwareViewBox, // 取景盒并入底座圆盘（描边 SDF 复用）
    bboxToViewBox,  // 内容包围盒 → 取景盒（区域填色固定取景复用）
    rasterMask,     // 全部图元 → 墨线掩膜（区域填色连通域识别复用，保证与 SDF 同源）
    inkStats,       // 墨线厚度统计（线稿判定，描边管线复用）
    pack,           // 0..1 → 16bit 双通道字节（描边 SDF 打包复用）
    _test: { boundarySites, edt1d, edt2dSync, signedField, pack, fitTransform, contentCenterUv, contentRadius, baseAwareViewBox, rasterMask },
  };
})();
