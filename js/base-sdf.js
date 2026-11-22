/*!
 * base-sdf.js — 底座图层距离场生成模块（Base SDF）
 * 底座为图案下方的底板层（内置形状：圆 / 正方形 / 菱形 / 三角形 / 五边形）：
 *  1. 底座固体场（R+G 打包）：驱动全局裁切（边界外 discard）与底色填充
 *  2. 底座边框场（B+A 打包）：环带 strokeField = min(s_outer, −s_inner)，
 *     内接多边形半径 R−bw，环完全落在固体区内（边框不溢出裁切边界）
 *  3. 内接形场（独立 RGBA 纹理，R+G 打包）：正值 = 在边框里侧之内（图案净空区），
 *     供「按边框里侧裁切」（uClipMode=1）作为裁切基准；与固体场同钳制带、同语义
 *  3. 与图案共用坐标空间：圆心 = 图案 centerUv × N、半径 = badgeRadiusPx × radiusScale
 *     （两者均已含 fit 缩放，无需反变换），闭式正多边形距离（≤5 条边 min 线段距离
 *      + 凸包符号），无栅格化 / EDT
 * 性能：距离按渲染消费上限钳制（倒角 ≤ 80、浮雕带 ≤ 0.6×80+120、alpha/法线差分 ≤ 8，
 * 均为 px@2048 基准的滑杆最大值），远外部为常量、深内部按**内切圆半径**（正 n 边形
 * apothem = R·cos(π/n)，圆 = R）取常量 → 仅中间环带逐像素解析求值；
 * 钳制对渲染严格精确（超出带的值在着色器中已饱和），且 16bit 量程更细。
 * 输出契约与 NS.sdf.generate 同构（另附 radiusPx / borderWpx），打包复用 NS.sdf.pack。
 * 无 PixiJS / DOM 依赖，纯函数可进 test.html / Node 自测。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  /* 内置底座形状：n = 边数（0 = 圆），rot = 首顶点相位（度，y 轴向下） */
  const SHAPES = {
    circle: { n: 0, rot: 0, label: '圆形' },
    square: { n: 4, rot: 45, label: '正方形' },
    diamond: { n: 4, rot: 0, label: '菱形' },
    triangle: { n: 3, rot: -90, label: '三角形' },
    pentagon: { n: 5, rot: -90, label: '五边形' },
  };

  function segDist(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 > 1e-12 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  }

  /* 正 n 边形有符号距离（内部 +，外部 −）。n ≤ 0 视为圆：R − |p| */
  function polySdf(px, py, R, n, rotDeg) {
    if (n <= 0) return R - Math.hypot(px, py);
    const rot = rotDeg * Math.PI / 180;
    let inside = true;
    let d = Infinity;
    for (let k = 0; k < n; k++) {
      const a = rot + k * 2 * Math.PI / n;
      const a2 = rot + (k + 1) * 2 * Math.PI / n;
      const ax = Math.cos(a) * R, ay = Math.sin(a) * R;
      const bx = Math.cos(a2) * R, by = Math.sin(a2) * R;
      /* 凸多边形一致绕向：内部在每条边同一侧（cross ≥ 0） */
      const ex = bx - ax, ey = by - ay;
      if (ex * (py - ay) - ey * (px - ax) < 0) inside = false;
      const dd = segDist(px, py, ax, ay, bx, by);
      if (dd < d) d = dd;
    }
    return inside ? d : -d;
  }

  /* 空白图案 SDF：全零像素解码为 −range（图案层处处不可见），
   * 供「移除图案」后底座单独渲染；badgeRadiusPx = res×0.4 让底座自动取景 */
  function blankShape(res) {
    return {
      res,
      pixels: new Uint8Array(res * res * 4),
      maskRange: 1,
      outerRange: 1,
      centerUv: [0.5, 0.5],
      badgeRadiusPx: res * 0.4,
      maskFill: 0,
      outerFill: 0,
      blank: true, // generate 据此把底座半径钳制在纹理可用半宽内（见 generate）
    };
  }

  /**
   * 生成底座 SDF 纹理与元数据。
   * @param shapeOut 图案 SDF 输出（其 centerUv / badgeRadiusPx 定义共用坐标空间）
   * @param N        输出分辨率（正方形）
   * @param cfg      { shape, radiusScale, borderWidth(px@2048) }
   * @param onProgress 进度回调 0..1
   * @returns { res, pixels, maskRange, outerRange, centerUv, badgeRadiusPx,
   *            maskFill, outerFill, radiusPx, borderWpx, inner: { pixels, range, fill } }
   */
  async function generate(shapeOut, N, cfg, onProgress) {
    const shape = SHAPES[cfg.shape] || SHAPES.circle;
    /* 底座圆心 / 半径直接在纹理像素空间构造（与图案 centerUv/badgeRadiusPx 同源） */
    const cx = shapeOut.centerUv[0] * N;
    const cy = shapeOut.centerUv[1] * N;
    let Rpx = shapeOut.badgeRadiusPx * cfg.radiusScale;
    /* 安全网：底座圆盘必须完整落在纹理域内——渲染端 buv ∉ [0,1] 会硬裁切，
     * 圆会被切成「圆∩方」八边形：
     *  - blankShape：badgeRadiusPx = res×0.4 是固定值，倍率 ≥~1.17× 时必然越界；
     *  - 有图案：取景扩框（sdf/stroke-sdf 的 baseAwareViewBox）已把圆盘并入，
     *    正常情况下本钳制不生效；调用方传 clampToTexture: true 时再兜一层，
     *    防止取景漏传 / 未来回归。
     * 默认不对任意 shapeOut 钳制（保持本模块尺寸契约与分辨率无关，见自测用例）。
     * 上限按实际圆心到纹理边界的距离（pad 与取景同式）。 */
    if (shapeOut.blank || cfg.clampToTexture === true) {
      const pad = Math.max(8, Math.round(N * 0.03));
      const maxRpx = Math.max(1, Math.min(cx - pad, N - cx - pad, cy - pad, N - cy - pad));
      if (Rpx > maxRpx) Rpx = maxRpx;
    }
    let bwpx = Math.max(0, cfg.borderWidth * N / 2048);
    /* 文档 4.4.2：边框宽度必须小于底座半径（越界静默钳制，避免环坍缩） */
    if (bwpx >= Rpx) bwpx = Rpx * 0.9;
    const Rin = Rpx - bwpx;
    const n = shape.n, rot = shape.rot;

    /* 距离钳制带（像素）：按所有相关滑杆的最大取值确定（chamferWidth ≤ 80、
     * relief 带 = 0.6×chamferWidth + reliefSoft ≤ 168，均 px@2048 基准），
     * 带外为常量，渲染结果严格一致 */
    const s = N / 2048;
    const maxH_solid = 80 * s + 8;
    const maxH_stroke = 168 * s + 8;

    const solid = new Float32Array(N * N);
    const stroke = new Float32Array(N * N);
    /* 内接形场（「按边框里侧裁切」基准）：只新增，不影响 solid/stroke 的任何像素 */
    const inner = new Float32Array(N * N);
    let solidInside = 0, strokeInside = 0, innerInside = 0;
    const yieldFrame = () => new Promise(r => setTimeout(r, 0));
    const far2 = (Rpx + maxH_stroke) * (Rpx + maxH_stroke);
    /* 深内部带（形状感知）：只有内切圆半径之内才能保证必在形内/必在环外——
     * 正 n 边形内切半径 = R·cos(π/n)（圆 = 1）。旧实现按 Rin 画圆作深带，
     * 多边形边中点方向的内切圆与外接圆之间的月牙区会被错误钳成实心填充
     * （形状错乱），且边框环在边中点段被常量抹除（边框只剩顶点附近小弧）。
     * 固体场深带：内切圆之内必有 s_outer ≥ maxH_solid（钳制精确）；
     * 边框场深带：内接形内切圆之内必在内接形内（st < 0，常量精确） */
    const cosIn = n > 0 ? Math.cos(Math.PI / n) : 1;
    const deepS = Math.max(0, Rpx * cosIn - maxH_solid);
    const deep2s = deepS * deepS;
    const deepT = Math.max(0, Rin * cosIn - maxH_stroke);
    const deep2t = deepT * deepT;
    /* 内接形场深带：与固体场同式（内接形内切圆之内必有 s ≥ maxH_solid，钳制精确），
     * 独立重算，不与边框深带（maxH_stroke）耦合 */
    const deepI = Math.max(0, Rin * cosIn - maxH_solid);
    const deep2i = deepI * deepI;
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
        const d2 = dx * dx + dy * dy;
        let sv, st, iv;
        if (d2 >= far2) {
          sv = -maxH_solid; st = -maxH_stroke;          /* 远外部常量 */
          iv = -maxH_solid;
        } else {
          if (deep2s > 0 && d2 <= deep2s) {
            sv = maxH_solid;                             /* 深内部（内切圆内） */
          } else {
            sv = polySdf(dx, dy, Rpx, n, rot);
            if (sv > maxH_solid) sv = maxH_solid;
            else if (sv < -maxH_solid) sv = -maxH_solid;
          }
          if (bwpx > 0 && !(deep2t > 0 && d2 <= deep2t)) {
            st = Math.min(sv, -polySdf(dx, dy, Rin, n, rot));
            if (st > maxH_stroke) st = maxH_stroke;
            else if (st < -maxH_stroke) st = -maxH_stroke;
          } else {
            st = -maxH_stroke;                            /* 无边框 / 深内部常量 */
          }
          /* 内接形（正值 = 在边框里侧之内，即图案净空区） */
          if (deep2i > 0 && d2 <= deep2i) {
            iv = maxH_solid;
          } else {
            iv = polySdf(dx, dy, Rin, n, rot);
            if (iv > maxH_solid) iv = maxH_solid;
            else if (iv < -maxH_solid) iv = -maxH_solid;
          }
        }
        const i = y * N + x;
        solid[i] = sv;
        stroke[i] = st;
        inner[i] = iv;
        if (sv > 0) solidInside++;
        if (st > 0) strokeInside++;
        if (iv > 0) innerInside++;
      }
      if ((y & 63) === 63) {
        await yieldFrame();
        if (onProgress) onProgress((y + 1) / N);
      }
    }

    /* 打包：R+G = 固体距离（16bit），B+A = 边框距离（16bit），与图案 SDF 同构 */
    const maskRange = maxH_solid;
    const outerRange = maxH_stroke;
    const px = new Uint8Array(N * N * 4);
    for (let i = 0; i < N * N; i++) {
      const o = i * 4;
      const rg = NS.sdf.pack(solid[i] / maskRange * 0.5 + 0.5);
      const ba = NS.sdf.pack(stroke[i] / outerRange * 0.5 + 0.5);
      px[o] = rg[0]; px[o + 1] = rg[1]; px[o + 2] = ba[0]; px[o + 3] = ba[1];
    }
    if (onProgress) onProgress(1);

    /* 内接形场独立打包（R+G 16bit，B/A 保留 0）。与 solid/stroke 的 px 完全分离 */
    const innerRange = maxH_solid;
    const innerPx = new Uint8Array(N * N * 4);
    for (let i = 0; i < N * N; i++) {
      const o = i * 4;
      const rg = NS.sdf.pack(inner[i] / innerRange * 0.5 + 0.5);
      innerPx[o] = rg[0]; innerPx[o + 1] = rg[1];
    }

    return {
      res: N,
      pixels: px,   // 原始 RGBA 字节，由 PixiJS Texture.fromBuffer 直传 GPU
      maskRange,
      outerRange,
      centerUv: shapeOut.centerUv,
      badgeRadiusPx: Rpx,
      maskFill: solidInside / (N * N),
      outerFill: strokeInside / (N * N),
      radiusPx: Rpx,
      borderWpx: bwpx,
      /* 新增：内接形场（r.g 16bit）+ 量程 + 填充率，供「按边框里侧裁切」使用 */
      inner: { pixels: innerPx, range: innerRange, fill: innerInside / (N * N) },
    };
  }

  NS.baseSdf = {
    generate,
    blankShape,
    polySdf,
    SHAPES,
    _test: { polySdf, segDist, SHAPES },
  };
})();
