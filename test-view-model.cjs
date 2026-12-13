/*!
 * test-view-model.cjs — view-model.js 纯函数单测（相机取景 / 抗锯齿的唯一真源）
 *
 * 覆盖：
 *   T1 fitDisplay 与 renderer.fit() 逐式一致
 *   T2 uniformFromGeometry 与 renderer.computeView() 逐式一致
 *   T3 aaFromDensity 与 renderer.updateAa() 逐式一致 + 区间/单调性
 *   T4 forExport：导出视口为正方形，取景与预览同式（不再有 1.04 系数）
 *   T5 退化输入兜底（rect 缺失/零尺寸/NaN → 全画布）
 *   T6 centeringShift 只平移不缩放
 *   T7 renderer.js / exporter.js 必须从 view-model 取数（源码契约）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

let pass = 0, fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (detail ? '  → ' + detail : '')); }
}
const near = (a, b, eps) => Math.abs(a - b) <= (eps == null ? 1e-12 : eps);

/* 在干净上下文里加载纯函数模块（与 test-layer-frame.cjs 同法） */
const sandbox = { window: { Badge: {} }, console, Math };
sandbox.window.Badge = sandbox.window.Badge || {};
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(__dirname, 'js', 'view-model.js'), 'utf8'), sandbox);
const VM = sandbox.window.Badge.viewModel;
ok('view-model.js 导出 NS.viewModel', !!VM && typeof VM.compute === 'function');

/* ============ 对照实现：与 js/renderer.js fit/computeView/updateAa 逐式一致 ============ */
function fitRef(w, h, rect) {
  let r = rect;
  if (!r || !(r[2] > r[0]) || !(r[3] > r[1])) r = [0, 0, 1, 1];
  const bw = r[2] - r[0], bh = r[3] - r[1];
  const display = Math.min(w * 0.86 / bw, h * 0.86 / bh);
  const cx = (r[0] + r[2]) / 2, cy = (r[1] + r[3]) / 2;
  return { display, posX: w / 2 - (cx - 0.5) * display, posY: h / 2 - (cy - 0.5) * display };
}
function viewRef(g, w, h) {
  return {
    scale: [g.display / w, g.display / h],
    offset: [(g.posX - g.display / 2) / w, (g.posY - g.display / 2) / h],
  };
}
function aaRef(sdfRes, baseFit, zoom, dpr) {
  const screenTexels = sdfRes * baseFit * zoom * dpr;
  return Math.min(4, Math.max(0.2, (1.3 * sdfRes) / Math.max(1, screenTexels)));
}

/* ============ T1 fitDisplay ↔ renderer.fit ============ */
{
  let worst = 0;
  let seed = 12345;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  for (let i = 0; i < 200; i++) {
    const w = 40 + rnd() * 1800, h = 40 + rnd() * 1200;
    const x0 = -0.2 + rnd() * 0.8, y0 = -0.2 + rnd() * 0.8;
    const bw = 0.05 + rnd() * 1.2, bh = 0.05 + rnd() * 1.2;
    const rect = [x0, y0, x0 + bw, y0 + bh];
    const a = VM.fitDisplay({ w, h }, rect);
    const b = fitRef(w, h, rect);
    worst = Math.max(worst, Math.abs(a.display - b.display),
      Math.abs(a.posX - b.posX), Math.abs(a.posY - b.posY));
  }
  ok('T1 200 组随机参数 fitDisplay 与 renderer.fit 同式（最大误差 ' + worst.toExponential(2) + '）', worst <= 1e-9);
}

/* ============ T2 uniformFromGeometry ↔ renderer.computeView ============ */
{
  let worst = 0;
  let seed = 777;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  for (let i = 0; i < 200; i++) {
    const w = 40 + rnd() * 1800, h = 40 + rnd() * 1200;
    const rect = [rnd() * 0.4, rnd() * 0.4, 0.6 + rnd() * 0.6, 0.6 + rnd() * 0.6];
    const g = VM.fitDisplay({ w, h }, rect);
    const u = VM.uniformFromGeometry(g, { w, h });
    const v = viewRef(fitRef(w, h, rect), w, h);
    worst = Math.max(worst, Math.abs(u.viewScale[0] - v.scale[0]), Math.abs(u.viewScale[1] - v.scale[1]),
      Math.abs(u.viewOffset[0] - v.offset[0]), Math.abs(u.viewOffset[1] - v.offset[1]));
  }
  ok('T2 200 组随机参数 uniformFromGeometry 与 renderer.computeView 同式（最大误差 ' + worst.toExponential(2) + '）', worst <= 1e-9);
}

/* ============ T3 aaFromDensity ↔ renderer.updateAa ============ */
{
  let worst = 0;
  for (const sdfRes of [256, 1024, 2048]) {
    for (const dpr of [1, 2]) {
      for (const zoom of [0.15, 0.5, 1, 4, 24]) {
        for (const baseFit of [0.01, 0.1, 0.5, 2]) {
          const a = VM.aaFromDensity(sdfRes, sdfRes * baseFit * zoom * dpr);
          const b = aaRef(sdfRes, baseFit, zoom, dpr);
          worst = Math.max(worst, Math.abs(a - b));
        }
      }
    }
  }
  ok('T3 aaFromDensity 与 renderer.updateAa 同式（最大误差 ' + worst.toExponential(2) + '）', worst <= 1e-12);
  ok('T3 aaPx 恒在 [0.2, 4]', [0, 1, 10, 1e6].every(r => {
    const v = VM.aaFromDensity(2048, r); return v >= 0.2 && v <= 4;
  }));
  /* 屏幕密度越高 → SDF 素越密集 → AA 越窄（单调不减方向：screenTexels↑ 时 aaPx 不增） */
  const seq = [512, 1024, 2048, 4096, 8192].map(t => VM.aaFromDensity(2048, t));
  ok('T3 单调：屏幕像素密度↑ → aaPx 不增', seq.every((v, i) => i === 0 || v <= seq[i - 1] + 1e-12), JSON.stringify(seq));
  ok('T3 导出 2048 SDF → 2048 输出 aaPx = 1.3', near(VM.aaFromDensity(2048, 2048), 1.3));
  ok('T3 导出 2048 SDF → 4096 输出 aaPx = 0.65（不再是写死的 1.3）', near(VM.aaFromDensity(2048, 4096), 0.65));
}

/* ============ T4 forExport ============ */
{
  const rect = [0.12, 0.03, 0.86, 0.97];   // 窄高内容（图 2 的现实样例）
  const w = 2048, h = 2048;
  const m = VM.forExport(rect, 2048, 2048);
  const bw = rect[2] - rect[0], bh = rect[3] - rect[1];
  /* display = min(w·0.86/bw, h·0.86/bh) = 0.86h/bh（长边决定）；viewScale = display/视口 */
  const display = Math.min(w * 0.86 / bw, h * 0.86 / bh);
  ok('T4 viewScale[0] = display/w', near(m.viewScale[0], display / w), String(m.viewScale[0]));
  ok('T4 viewScale[1] = display/h（正方形视口）', near(m.viewScale[1], display / h), String(m.viewScale[1]));
  /* 内容中心在图上：徽章 UV 中心处映射到 0.5 → viewOffset + 0.5·viewScale = 0.5 */
  const c = [(rect[0] + rect[2]) / 2, (rect[1] + rect[3]) / 2];
  ok('T4 内容中心落在图心',
    near(m.viewOffset[0] + c[0] * m.viewScale[0], 0.5) && near(m.viewOffset[1] + c[1] * m.viewScale[1], 0.5),
    JSON.stringify([m.viewOffset[0] + c[0] * m.viewScale[0], m.viewOffset[1] + c[1] * m.viewScale[1]]));
  /* 旧导出：span = max(bw,bh)*1.04 —— 必须与新的不同（否则本方案没有改变任何东西） */
  const spanOld = Math.max(bw, bh) * 1.04;
  ok('T4 新取景 ≠ 旧 span×1.04 取景（证明偏差源已移除）',
    Math.abs(m.viewScale[1] - 1 / spanOld) > 1e-3, 'new=' + m.viewScale[1] + ' old=' + (1 / spanOld));
  /* 长轴在图上占 86%：长轴 UV 跨度 × (display/1 UV 对应的视口比例) = 0.86 */
  ok('T4 较长的轴恰好占 86%', near(Math.max(bw, bh) * m.viewScale[1], 0.86, 1e-9), String(Math.max(bw, bh) * m.viewScale[1]));
  ok('T4 视口非方形时取短边（与预览一致）', (() => {
    const a = VM.fitDisplay({ w: 1600, h: 900 }, rect);
    return near(a.display, Math.min(1600 * 0.86 / bw, 900 * 0.86 / bh));
  })());
}

/* ============ T5 退化输入 ============ */
{
  ok('T5 rect=null → 全画布', JSON.stringify(VM.normalizeExtent(null)) === '[0,0,1,1]');
  ok('T5 零尺寸 rect → 全画布', JSON.stringify(VM.normalizeExtent([0.5, 0.5, 0.5, 0.5])) === '[0,0,1,1]');
  ok('T5 NaN rect → 全画布', JSON.stringify(VM.normalizeExtent([0, 0, NaN, 1])) === '[0,0,1,1]');
  const m = VM.compute({ viewport: { w: 0, h: 0 }, rect: null, sdfRes: 0 });
  ok('T5 视口/分辨率非法时不产生 NaN',
    m.viewScale.every(Number.isFinite) && m.viewOffset.every(Number.isFinite) && Number.isFinite(m.aaPx));
}

/* ============ T6 centeringShift ============ */
{
  const s = VM.centeringShift([100, 200, 500, 900], 1024);
  ok('T6 平移量把包围盒中心移到图心', near(100 + s.dx + 500 + s.dx, 1024) || Math.abs((100 + 500) / 2 + s.dx - 512) <= 0.5,
    JSON.stringify(s));
  ok('T6 为整数（不做重采样）', Number.isInteger(s.dx) && Number.isInteger(s.dy));
  ok('T6 已居中时平移为 0', JSON.stringify(VM.centeringShift([312, 312, 712, 712], 1024)) === '{"dx":0,"dy":0}');
}

/* ============ T7 源码契约 ============ */
{
  const read = f => fs.readFileSync(path.join(__dirname, 'js', f), 'utf8');
  const renderer = read('renderer.js');
  const exporter = read('exporter.js');
  const mainSrc = read('main.js');
  const idx = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');

  ok('T7 view-model.js 已接入 index.html（且先于 renderer/exporter）',
    /js\/view-model\.js/.test(idx) &&
    idx.indexOf('js/view-model.js') < idx.indexOf('js/renderer.js') &&
    idx.indexOf('js/view-model.js') < idx.indexOf('js/exporter.js'));
  ok('T7 renderer.js 的取景从 NS.viewModel 取数', /NS\.viewModel\.(fitDisplay|compute)/.test(renderer));
  ok('T7 renderer.js 不再自算 0.86 留白', !/w \* 0\.86 \/ bw/.test(renderer));
  ok('T7 exporter.js 用 NS.viewModel.forExport 取景', /NS\.viewModel\.forExport/.test(exporter));
  ok('T7 exporter.js 不再自算 span×1.04', !/\* 1\.04/.test(exporter));
  ok('T7 exporter.js 不再写死 aaPx: 1.3', !/aaPx:\s*1\.3/.test(exporter));
  ok('T7 exporter.js 不再写死 time: 1.0', !/time:\s*1\.0\b/.test(exporter));
  ok('T7 exporter.js 已删除 normalizeExport', !/function normalizeExport/.test(exporter));
  ok('T7 exporter.js 不再调用 textMatUniforms（文本片元不读它）', !/NS\.shader\.textMatUniforms\s*\(/.test(exporter));
  ok('T7 exporter.js 调用 syncTextGradientUniforms（文本渐变与预览同源）', /syncTextGradientUniforms/.test(exporter));
  ok('T7 main.js 暴露 viewModel 只读出口', /viewModel/.test(mainSrc));

  /* ---------- 导出文本 Pass 必须与预览同构（2026-12-03 回归：曾用图案片元画文本） ---------- */
  ok('T8 exporter 文本 Pass 用独立文本片元 readTextFragmentSrc()',
    /readTextFragmentSrc\(\)/.test(exporter),
    '未找到 readTextFragmentSrc —— 导出文本会退回图案片元（导出图出现方形/浮雕文本）');
  ok('T8 exporter 文本 uniform 用 createTextUniforms()',
    /createTextUniforms\(\)/.test(exporter),
    '未找到 createTextUniforms —— 文本片元需要的 uniform 键会全部缺失');
  ok('T8 exporter 绑定文本颜色图 uTextColorTex',
    /exportTextFilter\.uniforms\.uTextColorTex|tu\.uTextColorTex/.test(exporter));
  ok('T8 exporter 绑定材质索引图 uTextMatIdTex',
    /uTextMatIdTex\s*=/.test(exporter));
  ok('T8 exporter 绑定特征色表 uColorLut',
    /uColorLut\s*=/.test(exporter));
  ok('T8 renderer 也走 readTextFragmentSrc（两边同源）',
    /readTextFragmentSrc\(\)/.test(renderer));

  /* ---------- 大图 SDF 不得被 setTimeout(0) 节流拖慢（2026-12-03：1024² 曾耗时 22s） ---------- */
  const sdfSrc = read('sdf.js');
  const strokeSrc = read('stroke-sdf.js');
  ok('T9 sdf.js 用时间片让出而非每次 setTimeout(0)', /SLICE_MS/.test(sdfSrc));
  ok('T9 stroke-sdf.js 用时间片让出而非每次 setTimeout(0)', /SLICE_MS/.test(strokeSrc));
  ok('T9 sdf.js 不再每 64 列硬编码 yield', !/& 63\) === 63/.test(sdfSrc));
}

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
