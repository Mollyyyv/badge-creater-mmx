/*!
 * test-base-sdf.cjs — 底座 SDF 管线（js/base-sdf.js）无浏览器自测
 * 覆盖：正多边形有符号距离闭式（圆/正方形/菱形/三角形/五边形，符号 + 已知点距离）、
 *       generate 64²/128² 端到端（固体场零交叉 R、边框环零交叉 R−bw 与 R、
 *       环中心线 = bw/2、深内部/远外部常量钳制、16bit 双通道打包还原、
 *       centerUv 透传、radiusScale 生效、borderWidth=0 无边框、
 *       borderWidth ≥ R 钳制 R×0.9、未知形状回退圆、与 stroke-sdf 输出契约联用、
 *       blankShape 全负场、clampToTexture 兜底钳制、进度单调终止 1）、形状感知深内部带回归
 *       （三角形/菱形/正方形/五边形边中点月牙区 + 边框环边中点段保留 +
 *        边框 ⊆ 固体约束，旧圆形深带在生产比例下全部失守）。
 * 运行：node test-base-sdf.cjs   （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs');
const path = require('path');
require('./test-shims.cjs');   // window / Path2D / DOMParser 垫片

for (const f of ['matrix', 'parse-svg-path', 'svg-path-contours', 'svg-parser', 'sdf', 'stroke-sdf', 'base-sdf']) {
  const code = fs.readFileSync(path.join(__dirname, 'js', f + '.js'), 'utf8');
  require('vm').runInThisContext(code, { filename: f + '.js' });
}
const B = globalThis.Badge;
const T = B.baseSdf._test;

/* ---------- 断言 ---------- */
let passed = 0, failed = 0;
const failures = [];
function assert(cond, msg) {
  if (cond) { passed++; } else { failed++; failures.push(msg); console.log('    ✘ ' + msg); }
}
function assertNear(a, b, tol, msg) {
  assert(Math.abs(a - b) <= tol, `${msg}（期望 ${b}±${tol}，实际 ${a}）`);
}
async function test(name, fn) {
  process.stdout.write('  · ' + name + ' ... ');
  const before = failures.length;
  try { await fn(); }
  catch (e) { failed++; failures.push(name + ' 抛异常: ' + e.message); console.log('\n    ✘ 抛异常: ' + e.message); return; }
  if (failures.length === before) console.log('✔');
}

/* 与着色器同式的 16bit 双通道解码：R+G = 固体场（maskRange），B+A = 边框场（outerRange） */
function solidDecoder(out) {
  return (x, y) => {
    const o = (y * out.res + x) * 4;
    const v = (out.pixels[o] * 256 + out.pixels[o + 1]) / 65535;
    return (v - 0.5) * 2 * out.maskRange;
  };
}
function strokeDecoder(out) {
  return (x, y) => {
    const o = (y * out.res + x) * 4;
    const v = (out.pixels[o + 2] * 256 + out.pixels[o + 3]) / 65535;
    return (v - 0.5) * 2 * out.outerRange;
  };
}

/* 伪造图案 SDF 输出契约（与 NS.sdf.generate 同构的最小子集） */
function fakeShape(res, cu, cv, r) {
  return { res, centerUv: [cu, cv], badgeRadiusPx: r, maskRange: 1, outerRange: 1 };
}

(async () => {
  /* ---------- 正多边形距离闭式 ---------- */

  await test('polySdf 圆：R − |p| 闭式', () => {
    assertNear(T.polySdf(0, 0, 10, 0, 0), 10, 1e-9, '圆心 = R');
    assertNear(T.polySdf(10, 0, 10, 0, 0), 0, 1e-9, '圆周 = 0');
    assertNear(T.polySdf(15, 0, 10, 0, 0), -5, 1e-9, '圆外 = −d');
    assertNear(T.polySdf(3, 4, 10, 0, 0), 5, 1e-9, '勾股点');
  });

  await test('polySdf 正方形（rot=45 轴对齐）：中心 = 内切半径 R/√2，边外符号负', () => {
    assertNear(T.polySdf(0, 0, 10, 4, 45), 10 / Math.SQRT2, 1e-9, '中心 = R/√2');
    assertNear(T.polySdf(10, 0, 10, 4, 45), -(10 - 10 / Math.SQRT2), 1e-9, '右边外距离');
    assertNear(T.polySdf(10 / Math.SQRT2, 10 / Math.SQRT2, 10, 4, 45), 0, 1e-6, '顶点 = 0');
    assert(T.polySdf(0, -20, 10, 4, 45) < 0, '远处为负');
  });

  await test('polySdf 菱形（rot=0 顶点在轴上）：中心 R/√2，轴顶点 0，轴外 −R', () => {
    assertNear(T.polySdf(0, 0, 10, 4, 0), 10 / Math.SQRT2, 1e-9, '中心 = R/√2');
    assertNear(T.polySdf(10, 0, 10, 4, 0), 0, 1e-9, 'x 轴顶点');
    assertNear(T.polySdf(20, 0, 10, 4, 0), -10, 1e-9, '轴外点距最近顶点');
    assertNear(T.polySdf(0, -10, 10, 4, 0), 0, 1e-9, 'y 轴顶点');
  });

  await test('polySdf 三角形（rot=-90 顶点朝上）：中心 = R/2，顶点 0，上外 −15', () => {
    assertNear(T.polySdf(0, 0, 10, 3, -90), 5, 1e-9, '中心 = R·cos60° = R/2');
    assertNear(T.polySdf(0, -10, 10, 3, -90), 0, 1e-9, '上顶点 = 0');
    assertNear(T.polySdf(0, 20, 10, 3, -90), -15, 1e-9, '顶边上方 −15');
  });

  await test('polySdf 五边形（rot=-90）：中心 = R·cos36°，顶点 0，外负', () => {
    assertNear(T.polySdf(0, 0, 10, 5, -90), 10 * Math.cos(Math.PI / 5), 1e-9, '中心 = R·cos36°');
    assertNear(T.polySdf(0, -10, 10, 5, -90), 0, 1e-9, '首顶点 = 0');
    assert(T.polySdf(20, 0, 10, 5, -90) < 0, '右侧外为负');
  });

  await test('polySdf 符号一致性：各形状内部正 / 外部负', () => {
    for (const [n, rot] of [[4, 45], [4, 0], [3, -90], [5, -90]]) {
      assert(T.polySdf(0, 0, 10, n, rot) > 0, `${n} 边形(${rot}°) 中心为正`);
      assert(T.polySdf(0, 30, 10, n, rot) < 0, `${n} 边形(${rot}°) 30px 外为负`);
      assert(T.polySdf(0, 50, 10, n, rot) < 0, `${n} 边形(${rot}°) 50px 外为负`);
    }
  });

  /* ---------- 端到端字段生成（64² 圆底座） ---------- */

  await test('generate 64² 圆：固体场零交叉 R、深内部/外部常量钳制、量程精确', async () => {
    /* s = 64/2048 = 1/32 → maxH_solid = 80/32+8 = 10.5，maxH_stroke = 168/32+8 = 13.25 */
    const out = await B.baseSdf.generate(fakeShape(64, 0.5, 0.5, 20), 64,
      { shape: 'circle', radiusScale: 1, borderWidth: 64 });
    assert(out.res === 64 && out.pixels.length === 64 * 64 * 4, '输出契约');
    assertNear(out.maskRange, 10.5, 1e-9, 'maskRange = 80×s+8');
    assertNear(out.outerRange, 13.25, 1e-9, 'outerRange = 168×s+8');
    assertNear(out.radiusPx, 20, 1e-9, 'radiusPx = badgeRadiusPx×1');
    assertNear(out.borderWpx, 2, 1e-9, 'borderWpx = 64×64/2048');
    const fS = solidDecoder(out);
    assertNear(fS(32, 32), 10.5, 1e-9, '深内部 = +maskRange（钳制常量）');
    assert(fS(51, 32) > 0 && fS(52, 32) < 0, '固体场零交叉在 R=20（±1px）');
    assertNear(fS(63, 32), -10.5, 0.01, '远处钳制 −maskRange');
    assert(out.maskFill > 0.25 && out.maskFill < 0.35, `固体填充率 ${out.maskFill.toFixed(3)} ≈ π/64·20²`);
  });

  await test('generate 64² 圆边框环：零交叉 R−bw 与 R、环中心线 bw/2、深内部全负', async () => {
    const out = await B.baseSdf.generate(fakeShape(64, 0.5, 0.5, 20), 64,
      { shape: 'circle', radiusScale: 1, borderWidth: 64 });
    const fSt = strokeDecoder(out);
    assert(fSt(49, 32) < 0 && fSt(50, 32) > 0, '内零交叉在 Rin=18（±1px）');
    assert(fSt(51, 32) > 0 && fSt(52, 32) < 0, '外零交叉在 R=20（±1px）');
    /* 环带像素（d = hypot(18.5, 0.5) ≈ 18.507）→ 连续中心线 bw/2=1 附近 */
    assertNear(fSt(50, 32), 0.5, 0.02, '环内侧像素 ≈ +bw/2');
    assertNear(fSt(51, 32), 0.5, 0.02, '环外侧像素 ≈ +bw/2');
    assertNear(fSt(32, 32), -13.25, 1e-9, '深内部 = −outerRange（钳制常量）');
    assert(out.outerFill > 0.03 && out.outerFill < 0.09, `环带填充率 ${out.outerFill.toFixed(4)} ≈ π(20²−18²)/64²`);
  });

  await test('generate centerUv 透传：偏移圆心零交叉跟随', async () => {
    const out = await B.baseSdf.generate(fakeShape(64, 0.6, 0.4, 20), 64,
      { shape: 'circle', radiusScale: 1, borderWidth: 0 });
    assert(out.centerUv[0] === 0.6 && out.centerUv[1] === 0.4, 'centerUv 透传');
    const fS = solidDecoder(out);
    assert(fS(57, 25) > 0 && fS(58, 25) < 0, '圆心 (38.4,25.6)：零交叉在 38.4±20（±1px）');
    assert(fS(0, 25) < 0, '左侧远处为负');
  });

  await test('generate radiusScale 生效：1.5× 零交叉在 30', async () => {
    const out = await B.baseSdf.generate(fakeShape(64, 0.5, 0.5, 20), 64,
      { shape: 'circle', radiusScale: 1.5, borderWidth: 0 });
    assertNear(out.badgeRadiusPx, 30, 1e-9, 'badgeRadiusPx = 20×1.5');
    const fS = solidDecoder(out);
    assert(fS(61, 32) > 0 && fS(62, 32) < 0, '零交叉在 R=30（±1px）');
  });

  await test('generate borderWidth=0：边框场全负、outerFill=0', async () => {
    const out = await B.baseSdf.generate(fakeShape(64, 0.5, 0.5, 20), 64,
      { shape: 'circle', radiusScale: 1, borderWidth: 0 });
    const fSt = strokeDecoder(out);
    let maxSt = -Infinity;
    for (let y = 0; y < 64; y += 7) {
      for (let x = 0; x < 64; x += 7) maxSt = Math.max(maxSt, fSt(x, y));
    }
    assert(maxSt <= 0, `无边框：抽样最大边框场 ${maxSt} ≤ 0`);
    assertNear(fSt(32, 32), -13.25, 1e-9, '内部 = −outerRange');
    assert(out.outerFill === 0, 'outerFill = 0');
  });

  await test('generate borderWidth ≥ R：钳制为 R×0.9', async () => {
    const out = await B.baseSdf.generate(fakeShape(64, 0.5, 0.5, 20), 64,
      { shape: 'circle', radiusScale: 1, borderWidth: 4096 });
    assertNear(out.borderWpx, 18, 1e-9, 'borderWpx = 20×0.9');
    const fSt = strokeDecoder(out);
    assert(fSt(33, 32) < 0 && fSt(34, 32) > 0, '内零交叉在 Rin=2（±1px）');
  });

  await test('generate 未知形状回退圆', async () => {
    const out = await B.baseSdf.generate(fakeShape(64, 0.5, 0.5, 20), 64,
      { shape: 'hexagon', radiusScale: 1, borderWidth: 0 });
    const fS = solidDecoder(out);
    assert(fS(51, 32) > 0 && fS(52, 32) < 0, '回退圆零交叉在 R=20');
  });

  await test('generate 内置形状零交叉（正方形 / 菱形 / 三角形 / 五边形）', async () => {
    const cases = [
      /* [形状, n, rot, x 轴零交叉带, 解析带探针像素, 中心是否深带常量]
       * 深带常量需内切半径 > maskRange；三角形内切半径 10 ≤ 10.5 → 深带为空，
       * 中心走解析求值（精确值 9.5，旧圆形带在此处反而钳成 +10.5 虚高） */
      ['square', 4, 45, [45, 46], 45, true],    /* 轴对齐方：x 轴截距 R/√2 ≈ 14.14 */
      ['diamond', 4, 0, [51, 52], 48, true],    /* 顶点在轴：x 轴截距 R = 20 */
      ['triangle', 3, -90, [43, 44], 42, false],/* 顶点朝上：x 轴截距 ≈ 11.55 */
      ['pentagon', 5, -90, [48, 49], 46, true], /* x 轴截距 R·cos36° ≈ 16.18 */
    ];
    for (const [shape, n, rot, band, px, deepCenter] of cases) {
      const out = await B.baseSdf.generate(fakeShape(64, 0.5, 0.5, 20), 64,
        { shape, radiusScale: 1, borderWidth: 0 });
      const fS = solidDecoder(out);
      if (deepCenter) assertNear(fS(32, 32), out.maskRange, 0.01, `${shape} 中心 = 深内部钳制常量`);
      else assertNear(fS(32, 32), T.polySdf(0.5, 0.5, 20, n, rot), 0.01, `${shape} 中心 = 闭式解析值`);
      assert(fS(band[0], 32) > 0 && fS(band[1], 32) < 0, `${shape} x 轴零交叉（±1px）`);
      /* 解析带内像素与闭式一致（验证像素中心采样 + 解码还原，dy=0.5） */
      assertNear(fS(px, 32), T.polySdf(px + 0.5 - 32, 0.5, 20, n, rot), 0.01,
        `${shape} 解析带像素 (${px},32) 与闭式一致`);
      assert(fS(62, 32) < 0, `${shape} 远处为负`);
    }
  });

  /* ---------- 形状感知深内部带回归（旧圆形带在生产分辨率下多边形错乱） ---------- */
  /* 旧实现深带 = 以 Rin−maxH_stroke 为半径的圆；多边形内切半径 a = R·cos(π/n) 更小，
   * 边中点方向月牙区 (a, Rin−maxH_stroke] 内的外部像素被错钳成实心填充，
   * 边框环边中点段被常量抹除。新实现按内切圆半径分固体/边框两条深带。
   * 以下探针均在旧带内、新解析带内，且真值为负（或环带正）：旧代码全部失守。 */

  await test('回归 三角形 128²：边中点月牙区外部像素不再错钳为实心', async () => {
    /* s=1/16：maxH_solid=13、maxH_stroke=18.5；旧深带半径 60−18.5=41.5 > 内切半径 30 */
    const out = await B.baseSdf.generate(fakeShape(128, 0.5, 0.5, 60), 128,
      { shape: 'triangle', radiusScale: 1, borderWidth: 0 });
    const fS = solidDecoder(out);
    /* 探针 (94,46)：dx=30.5, dy=−17.5，d≈35.2 ∈ (30, 41.5]，方向 −30° = 边中点方向 */
    const truth = T.polySdf(30.5, -17.5, 60, 3, -90);
    assert(truth < -4, `探针真值应为负（形外 ${truth.toFixed(2)} < −4）`);
    assertNear(fS(94, 46), truth, 0.01, '解码与闭式一致（旧代码此处为 +13 实心常量）');
    assert(fS(94, 46) < 0, '月牙区像素为负（不参与填充）');
  });

  await test('回归 菱形 128²：边中点月牙区外部像素不再错钳为实心', async () => {
    /* 旧深带半径 70−18.5=51.5 > 内切半径 70/√2≈49.5 */
    const out = await B.baseSdf.generate(fakeShape(128, 0.5, 0.5, 70), 128,
      { shape: 'diamond', radiusScale: 1, borderWidth: 0 });
    const fS = solidDecoder(out);
    /* 探针 (99,99)：dx=dy=35.5，d≈50.2 ∈ (49.5, 51.5]，方向 45° = 边中点方向 */
    const truth = T.polySdf(35.5, 35.5, 70, 4, 0);
    assert(truth < -0.5, `探针真值应为负（形外 ${truth.toFixed(3)} < −0.5）`);
    assertNear(fS(99, 99), truth, 0.005, '解码与闭式一致（旧代码此处为 +13 实心常量）');
    assert(fS(99, 99) < 0, '月牙区像素为负（不参与填充）');
  });

  await test('回归 正方形 512²（生产比例）：边中点月牙区不溢出实心填充', async () => {
    /* s=1/4：maxH_solid=28、maxH_stroke=50；R=280，bw=7 → 旧深带 273−50=223 > 内切半径 198 */
    const out = await B.baseSdf.generate(fakeShape(512, 0.5, 0.5, 280), 512,
      { shape: 'square', radiusScale: 1, borderWidth: 28 });
    const fS = solidDecoder(out);
    /* 探针 (466,256)：dx=210.5, dy=0.5，d≈210.5 ∈ (198, 223]，方向 0° = 右边中点方向 */
    const truth = T.polySdf(210.5, 0.5, 280, 4, 45);
    assert(truth < -10, `探针真值应为负（形外 ${truth.toFixed(2)} < −10）`);
    assertNear(fS(466, 256), truth, 0.01, '解码与闭式一致（旧代码此处为 +28 实心常量）');
  });

  await test('回归 五边形 512²（生产比例）：边框环边中点段保留（不整段抹除）', async () => {
    /* R=280，bw=7 → 环带边中点段 (a_in, a) = (220.9, 226.5)；旧深带半径 223 抹除其内段 */
    const out = await B.baseSdf.generate(fakeShape(512, 0.5, 0.5, 280), 512,
      { shape: 'pentagon', radiusScale: 1, borderWidth: 28 });
    const fS = solidDecoder(out);
    const fSt = strokeDecoder(out);
    /* 探针 (467,325)：dx=211.5, dy=69.5，方向 ≈18° = 边中点方向，d≈222.6 ∈ (220.9, 223)（旧深带内、环带内） */
    const truth = Math.min(
      T.polySdf(211.5, 69.5, 280, 5, -90),
      -T.polySdf(211.5, 69.5, 273, 5, -90));
    assert(truth > 1, `探针真值应在边框环内（${truth.toFixed(2)} > 1）`);
    assertNear(fSt(467, 325), truth, 0.02, '边框场解码与闭式一致（旧代码此处为 −50 常量）');
    assert(fSt(467, 325) > 0 && fS(467, 325) > 0, '边中点段边框可见（边框 ⊆ 固体区）');
  });

  await test('约束：边框有效区 ⊆ 固体区（fSt>0 ⟹ fS>0，128² 五边形全像素）', async () => {
    const out = await B.baseSdf.generate(fakeShape(128, 0.5, 0.5, 60), 128,
      { shape: 'pentagon', radiusScale: 1, borderWidth: 28 });
    const fS = solidDecoder(out);
    const fSt = strokeDecoder(out);
    let viol = 0;
    for (let y = 0; y < 128; y++) {
      for (let x = 0; x < 128; x++) {
        if (fSt(x, y) > 0 && fS(x, y) <= 0) viol++;
      }
    }
    assert(viol === 0, `边框正像素越出固体区 ${viol} 处`);
  });

  await test('generate 与 stroke-sdf 输出契约联用（真实图案取景参数）', async () => {
    const p = B.svgParser.parse('<svg viewBox="0 0 64 64"><circle cx="32" cy="32" r="20" fill="none" stroke="#000" stroke-width="4"/></svg>');
    const shapeOut = await B.strokeSdf.generate(p, 64, null);
    const out = await B.baseSdf.generate(shapeOut, 64,
      { shape: 'circle', radiusScale: 1.2, borderWidth: 0 });
    assert(out.centerUv[0] === shapeOut.centerUv[0] && out.centerUv[1] === shapeOut.centerUv[1], 'centerUv 与图案一致');
    assertNear(out.radiusPx, shapeOut.badgeRadiusPx * 1.2, 1e-9, 'radiusPx = badgeRadiusPx×1.2');
    const fS = solidDecoder(out);
    const R = out.radiusPx;
    assertNear(fS(32, 32), out.maskRange, 0.01, '中心 = 深内部钳制常量');
    /* 解析带内像素与闭式一致：边界内侧 5px 处（远离深内部钳制带 R−maxH_stroke，
     * 恒定在解析带内；R 超过画布一半时跳过） */
    if (R < 62) {
      const xm = Math.min(63, 32 + Math.round(R) - 5);
      const dx = xm + 0.5 - 32;
      assertNear(fS(xm, 32), R - Math.hypot(dx, 0.5), 0.02, '边界内侧 5px 像素与闭式一致');
    }
  });

  await test('generate 128² 进度：单调递增且终止为 1', async () => {
    const progs = [];
    const out = await B.baseSdf.generate(fakeShape(128, 0.5, 0.5, 40), 128,
      { shape: 'circle', radiusScale: 1, borderWidth: 64 }, p => progs.push(p));
    assert(progs.length >= 2, `进度回调次数 ${progs.length} ≥ 2`);
    assert(progs[progs.length - 1] === 1, '最终进度 = 1');
    for (let i = 1; i < progs.length; i++) {
      assert(progs[i] >= progs[i - 1], `进度单调（${progs[i - 1]} → ${progs[i]}）`);
    }
    assertNear(out.borderWpx, 4, 1e-9, 'borderWpx = 64×128/2048');
  });

  await test('16bit 双通道打包：全像素解码在量程内 + pack 往返', async () => {
    const out = await B.baseSdf.generate(fakeShape(64, 0.5, 0.5, 20), 64,
      { shape: 'circle', radiusScale: 1, borderWidth: 64 });
    const fS = solidDecoder(out);
    const fSt = strokeDecoder(out);
    let ok = true, minS = Infinity, maxSt = -Infinity;
    for (let y = 0; y < 64 && ok; y++) {
      for (let x = 0; x < 64 && ok; x++) {
        const sv = fS(x, y), stv = fSt(x, y);
        if (sv < -out.maskRange - 1e-6 || sv > out.maskRange + 1e-6) ok = false;
        if (stv < -out.outerRange - 1e-6 || stv > out.outerRange + 1e-6) ok = false;
        minS = Math.min(minS, sv);
        maxSt = Math.max(maxSt, stv);
      }
    }
    assert(ok, `全像素固体 ∈ [−maskRange, +maskRange]、边框 ∈ [−outerRange, +outerRange]（固体最小值 ${minS.toFixed(3)}，边框最大值 ${maxSt.toFixed(3)}）`);
    const v = B.sdf.pack(0.37);
    assertNear((v[0] * 256 + v[1]) / 65535, 0.37, 1.5 / 65535, 'pack 往返');
  });

  await test('blankShape：全零像素解码 −1 ≤ 0、元数据契约', () => {
    const out = B.baseSdf.blankShape(64);
    assert(out.res === 64 && out.pixels.length === 64 * 64 * 4, '输出契约');
    assert(out.pixels.every(b => b === 0), '像素全零');
    assert(out.maskFill === 0 && out.outerFill === 0, '填充率为 0');
    assert(out.centerUv[0] === 0.5 && out.centerUv[1] === 0.5, '中心居中');
    assertNear(out.badgeRadiusPx, 25.6, 1e-9, 'badgeRadiusPx = res×0.4');
    const fS = solidDecoder(out);
    assertNear(fS(0, 0), -1, 1e-9, '解码 = (0−0.5)×2×maskRange = −1');
    assert(fS(32, 32) <= 0, '图案层处处不可见');
  });

  await test('blankShape 独立渲染：半径钳制在纹理可用半宽内（不被边界裁平）', async () => {
    const N = 256, pad = Math.max(8, Math.round(N * 0.03)); // = 8
    const maxR = (N - 2 * pad) / 2; // = 120
    const shape = B.baseSdf.blankShape(N); // badgeRadiusPx = 102.4
    assert(shape.blank === true, 'blankShape 标记 blank（钳制仅对无图案路径生效）');
    const o1 = await B.baseSdf.generate(shape, N, { shape: 'circle', radiusScale: 1, borderWidth: 0 }, null);
    assertNear(o1.radiusPx, 102.4, 1e-9, '1× 未触发钳制');
    const o2 = await B.baseSdf.generate(shape, N, { shape: 'circle', radiusScale: 2, borderWidth: 0 }, null);
    assertNear(o2.radiusPx, maxR, 1e-9, '2× 钳制到可用半宽 120');
    /* 有图案的 shapeOut 不受钳制（尺寸契约与分辨率无关） */
    const o3 = await B.baseSdf.generate(fakeShape(N, 0.5, 0.5, 102.4), N, { shape: 'circle', radiusScale: 2, borderWidth: 0 }, null);
    assertNear(o3.radiusPx, 204.8, 1e-9, '非 blank 的 shapeOut 不做钳制');
  });

  await test('clampToTexture：调用方申请时按实际圆心钳制（默认契约不变）', async () => {
    const N = 256, pad = Math.max(8, Math.round(N * 0.03)); // = 8
    const maxR = (N - 2 * pad) / 2; // = 120
    /* 图案底座路径（main/exporter）：显式申请兜底钳制，防止取景漏传 */
    const o1 = await B.baseSdf.generate(fakeShape(N, 0.5, 0.5, 102.4), N,
      { shape: 'circle', radiusScale: 2, borderWidth: 0, clampToTexture: true }, null);
    assertNear(o1.radiusPx, maxR, 1e-9, '居中圆心：2× 钳制到可用半宽 120');
    /* 偏心圆心：上限按最近边计算（cx = 0.6N → 右侧只剩 0.4N−pad） */
    const o2 = await B.baseSdf.generate(fakeShape(N, 0.6, 0.5, 102.4), N,
      { shape: 'circle', radiusScale: 2, borderWidth: 0, clampToTexture: true }, null);
    assertNear(o2.radiusPx, 0.4 * N - pad, 1e-9, '偏心圆心按最近边钳制');
    /* 未申请钳制：保持既有尺寸契约 */
    const o3 = await B.baseSdf.generate(fakeShape(N, 0.5, 0.5, 102.4), N,
      { shape: 'circle', radiusScale: 2, borderWidth: 0 }, null);
    assertNear(o3.radiusPx, 204.8, 1e-9, '默认仍不钳制');
  });

  /* ---------- 汇总 ---------- */
  console.log('');
  if (failed) {
    console.log(`✘ ${passed} 通过，${failed} 失败`);
    process.exitCode = 1;
  } else {
    console.log(`✔ 全部 ${passed} 项通过`);
  }
})();
