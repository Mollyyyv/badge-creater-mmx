/*!
 * view-model.js — 相机取景模型（纯函数：无 DOM / 无 Pixi / 无 state，可 Node 自测）
 *
 * 唯一目标：让「预览画布怎么取景」与「导出怎么取景」用同一套公式和同一组数值。
 * 本文件是取景几何的唯一实现；renderer.fit/computeView/updateAa 与 exporter 都必须从
 * 这里取数，禁止再各自写 `min(w*0.86/bw, ...)` 或 `max(w,h)*1.04`。
 *
 * 口径（徽章 UV 域，0..1 = 整块画布；与片元 badgeUv 同域）：
 *   badgeUv = (screenUv - viewOffset) / viewScale      （index.html 片元同式）
 * 因此 viewScale 越大 = 徽章在视口里越小。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  const DEFAULTS = {
    /* 内容包围盒在视口里最多占 86%（预览与导出共用，改动即同时改变两边） */
    inset: 0.86,
    /* 抗锯齿目标宽度：屏幕像素（预览） — 折算成 SDF 素后不随分辨率漂移 */
    aaScreenPx: 1.3,
    aaMin: 0.2,
    aaMax: 4,
  };

  const isNum = v => typeof v === 'number' && isFinite(v);
  const num = (v, d) => (isNum(v) ? v : d);

  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

  /** 取景盒合法化：缺失 / 退化 / 非有限 → 全画布 [0,0,1,1]（与 renderer.fit 的兜底同义） */
  function normalizeExtent(rect) {
    if (!rect || rect.length !== 4) return [0, 0, 1, 1];
    for (const v of rect) if (!isNum(v)) return [0, 0, 1, 1];
    if (!(rect[2] > rect[0]) || !(rect[3] > rect[1])) return [0, 0, 1, 1];
    return [rect[0], rect[1], rect[2], rect[3]];
  }

  /**
   * 「适配视图」的核心几何：给定视口尺寸 w×h 与内容包围盒 rect，
   * 返回 display（内容占比换算到像素后的边长）与内容中心的放置点。
   *
   * 与 renderer.fit() 逐式一致：
   *   display = min(w*inset/bw, h*inset/bh)
   *   pos     = 视口中心 − (内容中心 − 0.5) * display
   *
   * @param {{w:number,h:number}} viewport 视口尺寸（CSS 像素；导出时两维都 = 导出分辨率）
   * @param {number[]} rect [x0,y0,x1,y1] 徽章 UV 的内容包围盒
   * @param {number} [inset] 内容最多占视口的比例，缺省 0.86
   * @returns {{display:number, cx:number, cy:number, posX:number, posY:number}}
   */
  function fitDisplay(viewport, rect, inset) {
    const w = Math.max(1, num(viewport && viewport.w, 1));
    const h = Math.max(1, num(viewport && viewport.h, 1));
    const r = normalizeExtent(rect);
    const k = num(inset, DEFAULTS.inset);
    const bw = r[2] - r[0], bh = r[3] - r[1];
    const display = Math.min(w * k / bw, h * k / bh);
    const cx = (r[0] + r[2]) / 2, cy = (r[1] + r[3]) / 2;
    return {
      display, cx, cy,
      posX: w / 2 - (cx - 0.5) * display,
      posY: h / 2 - (cy - 0.5) * display,
    };
  }

  /**
   * 像素几何 → 相机 uniform（与 renderer.computeView 逐式一致）。
   * @param {{display:number, posX:number, posY:number}} g  fitDisplay 的输出
   * @param {{w:number,h:number}} viewport
   */
  function uniformFromGeometry(g, viewport) {
    const w = Math.max(1, num(viewport && viewport.w, 1));
    const h = Math.max(1, num(viewport && viewport.h, 1));
    const display = num(g && g.display, w);
    const posX = num(g && g.posX, 0), posY = num(g && g.posY, 0);
    return {
      viewScale: [display / w, display / h],
      viewOffset: [(posX - display / 2) / w, (posY - display / 2) / h],
    };
  }

  /**
   * 抗锯齿宽度（SDF 素）：把「1.3 屏幕像素」折算成 SDF 素后夹到 [0.2, 4]。
   * 与 renderer.updateAa() 逐式一致：
   *   aaPx = clamp(aaScreenPx * sdfRes / screenTexels, 0.2, 4)
   * 导出口径：screenTexels = 导出分辨率（导出图 1 像素 = 1 屏幕像素），
   * 因此 2048 SDF 导出 4096 时 aaPx = 0.65（边缘按 2 倍采样后仍然只占 1.3 屏幕像素宽）。
   *
   * @param {number} sdfRes     SDF 边长（1024/2048/4096）
   * @param {number} screenTexels 屏幕上 SDF 边长对应的像素数
   */
  function aaFromDensity(sdfRes, screenTexels) {
    const res = Math.max(1, num(sdfRes, 1));
    const texels = Math.max(1, num(screenTexels, res));
    return clamp(DEFAULTS.aaScreenPx * res / texels, DEFAULTS.aaMin, DEFAULTS.aaMax);
  }

  /**
   * 一次算齐相机 + 抗锯齿（预览与导出共用）。
   *
   * @param {object} o
   * @param {{w:number,h:number}} o.viewport   视口尺寸（像素）
   * @param {number[]} o.rect                  内容包围盒（徽章 UV）
   * @param {number}  [o.inset]                内容占比，缺省 0.86
   * @param {number}  [o.sdfRes]               本次渲染用的 SDF 边长
   * @param {number}  [o.screenTexels]         屏幕上 SDF 边长对应的像素数；
   *                                           预览 = sdfRes × baseFit × zoom × dpr；
   *                                           导出 = 导出分辨率（导出图即「屏幕」）
   * @param {number}  [o.zoom]                 相机缩放倍数（预览用户态），缺省 1
   * @param {{x:number,y:number}} [o.pos]      相机平移（预览用户态，覆盖 fit 位置），缺省 null
   * @returns {ViewModel} { viewScale, viewOffset, aaPx, display, posX, posY }
   */
  function compute(o) {
    const opt = o || {};
    const viewport = {
      w: Math.max(1, num(opt.viewport && opt.viewport.w, 1)),
      h: Math.max(1, num(opt.viewport && opt.viewport.h, 1)),
    };
    const g = fitDisplay(viewport, opt.rect, opt.inset);
    const u = uniformFromGeometry(g, viewport);
    const sdfRes = Math.max(1, num(opt.sdfRes, 1));
    const screenTexels = num(opt.screenTexels, sdfRes);
    return {
      viewScale: u.viewScale,
      viewOffset: u.viewOffset,
      aaPx: aaFromDensity(sdfRes, screenTexels),
      display: g.display,
      posX: g.posX,
      posY: g.posY,
    };
  }

  /**
   * 导出取景：视口是正方形 res×res，其余与预览同式。
   * 这是「所见即所得」的落点 —— 导出不得再有自己的留白系数。
   *
   * @param {number[]} rect   内容包围盒（徽章 UV）
   * @param {number}   res    导出边长
   * @param {number}   sdfRes 本次导出用的 SDF 边长
   */
  function forExport(rect, res, sdfRes) {
    const r = Math.max(1, Math.floor(num(res, 2048)));
    return compute({
      viewport: { w: r, h: r },
      rect,
      sdfRes: num(sdfRes, r),
      screenTexels: r,
    });
  }

  /**
   * 像素级居中止盈（仅用于 range='crop' 的可选收紧）：把内容包围盒平移居中，**不缩放**。
   * 返回整数平移量，调用方据此搬移像素。
   * @param {number[]} bbox [minX,minY,maxX,maxY] 像素
   * @param {number}   res  目标边长
   */
  function centeringShift(bbox, res) {
    const n = Math.max(1, Math.floor(num(res, 1)));
    if (!bbox || bbox.length !== 4) return { dx: 0, dy: 0 };
    const cx = (bbox[0] + bbox[2]) / 2, cy = (bbox[1] + bbox[3]) / 2;
    return { dx: Math.round(n / 2 - cx), dy: Math.round(n / 2 - cy) };
  }

  NS.viewModel = {
    DEFAULTS, normalizeExtent, fitDisplay, uniformFromGeometry, aaFromDensity, compute, forExport, centeringShift,
  };
})();
