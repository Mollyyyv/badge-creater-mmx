/*!
 * test-stroke-sdf.cjs — 描边 SDF 管线（js/stroke-sdf.js）无浏览器自测
 * 覆盖：线段/贝塞尔投影闭式与精度（对 400 点暴力采样）、细分判据、
 *       path→基元转换（circle 快路径、变换烘焙、线宽缩放、Z 开放路径、
 *       Q/T 升阶、非相似变换回退、fill≠none 排除）、128 段上限抛错、
 *       小尺寸（64²）端到端字段生成（圆环零交叉 r±hw、空心中心、外部钳制、
 *       斜线像素中心采样、16bit 打包还原）。
 * 运行：node test-stroke-sdf.cjs   （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs');
const path = require('path');
require('./test-shims.cjs');   // window / Path2D / DOMParser 垫片

for (const f of ['matrix', 'parse-svg-path', 'svg-path-contours', 'svg-parser', 'sdf', 'stroke-sdf']) {
  const code = fs.readFileSync(path.join(__dirname, 'js', f + '.js'), 'utf8');
  require('vm').runInThisContext(code, { filename: f + '.js' });
}
const B = globalThis.Badge;
const T = B.strokeSdf._test;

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

function parse(svg) { return B.svgParser.parse(svg); }

/* 从输出契约的 B+A 通道解码距离场值（与着色器同式：16bit 有符号） */
function decoder(out) {
  return (x, y) => {
    const o = (y * out.res + x) * 4;
    const v = (out.pixels[o + 2] * 256 + out.pixels[o + 3]) / 65535;
    return (v - 0.5) * 2 * out.maskRange;
  };
}

(async () => {
  /* ---------- 距离闭式 ---------- */

  await test('segDist 线段距离（内部投影/端点钳制/零长）', () => {
    assertNear(T.segDist(5, 5, 0, 0, 10, 0), 5, 1e-9, '垂足在段内');
    assertNear(T.segDist(-3, 4, 0, 0, 10, 0), 5, 1e-9, '钳制到端点');
    assertNear(T.segDist(5, 7, 3, 7, 3, 7), 2, 1e-9, '零长线段 → 点距');
  });

  await test('cubicProject 直线退化曲线 = 线段距离', () => {
    /* 三次贝塞尔退化为 (0,0)→(3,0) 直线：B(t) = (3t, 0)，幂基 (0,0, 0,0, 3,0, 0,0) */
    const d = T.cubicProject(1.5, 2, 0, 0, 0, 0, 3, 0, 0, 0);
    assertNear(d, 2, 0.02, '垂线距离');
    const d2 = T.cubicProject(4, 0, 0, 0, 0, 0, 3, 0, 0, 0);
    assertNear(d2, 1, 0.02, '端点外钳制');
  });

  await test('cubicProject 曲线上采样点投影 ≈ 0', () => {
    /* 90° 圆弧标准近似 (1,0)(1,0.5523)(0.5523,1)(0,1)，取 t=0.5 点 */
    const b = B.strokeSdf._test.cubicBasis(1, 0, 1, 0.5523, 0.5523, 1, 0, 1);
    const t = 0.5, t2 = t * t, t3 = t2 * t;
    const x = b[0] * t3 + b[2] * t2 + b[4] * t + b[6];
    const y = b[1] * t3 + b[3] * t2 + b[5] * t + b[7];
    const d = T.cubicProject(x, y, b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]);
    assertNear(d, 0, 0.02, 't=0.5 点投影距离');
  });

  await test('cubicProject 随机子曲线 vs 400 点暴力采样', () => {
    let maxErr = 0;
    for (let k = 0; k < 40; k++) {
      /* 子曲线尺度 ~10px、控制点偏离弦 ≤ 2px（细分后形态） */
      const x0 = k * 13 % 100, y0 = k * 7 % 100;
      const x3 = x0 + 10, y3 = y0 + 6;
      const x1 = x0 + 3 + (k % 5), y1 = y0 + 2 - (k % 3);
      const x2 = x0 + 7 - (k % 4), y2 = y0 + 4 + (k % 5);
      const b = B.strokeSdf._test.cubicBasis(x0, y0, x1, y1, x2, y2, x3, y3);
      const px = x0 - 8 + (k * 17 % 26), py = y0 - 8 + (k * 29 % 26);
      const d = T.cubicProject(px, py, b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]);
      let brute = Infinity;
      for (let i = 0; i <= 400; i++) {
        const tt = i / 400, tt2 = tt * tt, tt3 = tt2 * tt;
        const qx = b[0] * tt3 + b[2] * tt2 + b[4] * tt + b[6];
        const qy = b[1] * tt3 + b[3] * tt2 + b[5] * tt + b[7];
        const dd = Math.hypot(qx - px, qy - py);
        if (dd < brute) brute = dd;
      }
      const err = Math.abs(d - brute);
      if (err > maxErr) maxErr = err;
      assert(err <= 0.6, `样本 ${k} 误差 ${err.toFixed(3)} ≤ 0.6px`);
    }
    console.log(`（最大误差 ${maxErr.toFixed(3)}px）`);
  });

  await test('subdivideCubic 细分：大 flat 单段 / 小 flat 各段 dev ≤ flat 且首尾连续', () => {
    const c = T.mkSub([0, 0, 10, 40, 40, 40, 50, 0], 0);
    const one = T.subdivideCubic(c, 1000);
    assert(one.length === 1, 'flat 远超 dev → 不分');
    const many = T.subdivideCubic(c, 4);
    assert(many.length >= 2, 'flat=4 应细分');
    for (const s of many) assert(s[8] <= 4, `每段 dev ${s[8].toFixed(2)} ≤ 4`);
    for (let i = 1; i < many.length; i++) {
      assertNear(many[i][0], many[i - 1][6], 1e-6, 'x 连续');
      assertNear(many[i][1], many[i - 1][7], 1e-6, 'y 连续');
    }
  });

  /* ---------- 几何提取 ---------- */

  await test('extractGeometry circle 快路径（闭式基元）', () => {
    const p = parse('<svg viewBox="0 0 64 64"><circle cx="32" cy="32" r="20" fill="none" stroke="#000" stroke-width="4"/></svg>');
    const g = B.strokeSdf.extractGeometry(p.entries);
    assert(g.prims.length === 1 && g.prims[0].kind === 'circle', '应 1 个 circle 基元');
    assertNear(g.prims[0].cx, 32, 1e-9, '圆心 x');
    assertNear(g.prims[0].r, 20, 1e-9, '半径');
    assertNear(g.prims[0].hw, 2, 1e-9, '半宽 = strokeWidth/2');
    assertNear(g.maxHw, 2, 1e-9, 'maxHw');
    assert(g.segCount === 0, 'circle 快路径不计贝塞尔分段');
  });

  await test('extractGeometry 变换烘焙 + 线宽随矩阵缩放', () => {
    const p = parse('<svg viewBox="0 0 100 100"><g transform="translate(5,7) scale(2)"><circle cx="10" cy="10" r="10" fill="none" stroke="#000" stroke-width="3"/></g></svg>');
    const g = B.strokeSdf.extractGeometry(p.entries);
    assertNear(g.prims[0].cx, 25, 1e-9, '圆心 x = 10*2+5');
    assertNear(g.prims[0].cy, 27, 1e-9, '圆心 y = 10*2+7');
    assertNear(g.prims[0].r, 20, 1e-9, '半径 ×2');
    assertNear(g.prims[0].hw, 3, 1e-9, '半宽 = 1.5×√|det| = 3');
  });

  await test('extractGeometry 非相似变换 circle → 弧贝塞尔回退', () => {
    const p = parse('<svg viewBox="0 0 100 50"><circle cx="50" cy="25" r="20" fill="none" stroke="#000" stroke-width="2" transform="scale(2,1)"/></svg>');
    const g = B.strokeSdf.extractGeometry(p.entries);
    assert(g.prims.length > 0 && g.prims.every(pr => pr.kind === 'cubic'), '非均匀缩放 → cubic');
    assert(g.segCount >= 4, '整圆弧 ≥ 4 段');
  });

  await test('extractGeometry 开放路径 + Z 连回起点线段', () => {
    const p = parse('<svg viewBox="0 0 30 30"><path d="M0 0 L10 0 L10 10 Z" fill="none" stroke="#000" stroke-width="2"/></svg>');
    const g = B.strokeSdf.extractGeometry(p.entries);
    assert(g.prims.length === 3 && g.prims.every(pr => pr.kind === 'line'), 'M/L/L/Z → 3 线段');
    assertNear(g.prims[2].x1, 0, 1e-9, 'Z 回起点 x');
    assertNear(g.prims[2].y1, 0, 1e-9, 'Z 回起点 y');
  });

  await test('extractGeometry Q/T 升阶为三次贝塞尔', () => {
    const p = parse('<svg viewBox="0 0 50 20"><path d="M0 0 Q10 10 20 0 T40 0" fill="none" stroke="#000" stroke-width="2"/></svg>');
    const g = B.strokeSdf.extractGeometry(p.entries);
    assert(g.prims.length === 2 && g.prims.every(pr => pr.kind === 'cubic'), 'Q+T → 2 cubic');
    assert(g.segCount === 2, 'segCount = 2');
    assertNear(g.prims[0].x3, 20, 1e-9, 'Q 终点');
    assertNear(g.prims[1].x0, 20, 1e-9, 'T 起点连续');
  });

  await test('extractGeometry fill≠none 条目被排除', () => {
    const p = parse('<svg viewBox="0 0 30 30"><rect x="5" y="5" width="20" height="20" fill="#000" stroke="#000" stroke-width="2"/></svg>');
    const g = B.strokeSdf.extractGeometry(p.entries);
    assert(g.prims.length === 0 && g.bbox === null, '填充图形不产生描边基元');
  });

  await test('svg-parser 根元素 fill="none" / stroke-width 继承（Lucide 结构）', () => {
    const p = parse('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">' +
      '<path d="m15.477 12.89 1.515 8.526a.5.5 0 0 1-.81.47l-3.58-2.687a1 1 0 0 0-1.197 0l-3.586 2.686a.5.5 0 0 1-.81-.469l1.514-8.526"/>' +
      '<circle cx="12" cy="8" r="6"/></svg>');
    assert(p.entries.length === 2 && p.entries.every(e => !e.fill), '根 fill="none" 应继承：全部条目 fill=false');
    assert(p.entries.every(e => e.stroke && e.strokeWidth === 2), '根 stroke-width="2" 应继承');
    const g = B.strokeSdf.extractGeometry(p.entries);
    assert(g.prims.length > 0 && g.prims.some(pr => pr.kind === 'circle'), 'award 图标应提取到 circle 基元');
    assert(g.segCount > 0 && g.segCount <= 128, `贝塞尔分段 ${g.segCount} ∈ (0,128]`);
  });

  await test('extractGeometry 128 段上限：恰 128 通过 / 129 抛错', () => {
    const mk = n => {
      let d = 'M0 0';
      for (let i = 0; i < n; i++) d += `Q${i * 2 + 1},${(i % 2) * 10 - 5} ${i * 2 + 2},0`;
      return parse(`<svg viewBox="0 0 ${n * 2 + 4} 20"><path d="${d}" fill="none" stroke="#000" stroke-width="2"/></svg>`);
    };
    const ok = B.strokeSdf.extractGeometry(mk(128).entries);
    assert(ok.segCount === 128, '128 段通过');
    let threw = false;
    try { B.strokeSdf.extractGeometry(mk(129).entries); } catch (e) { threw = /超过上限/.test(e.message); }
    assert(threw, '129 段应抛「超过上限」');
  });

  /* ---------- 端到端字段生成（64²） ---------- */

  await test('generate 圆环描边：零交叉 r±hw、空心中心、外部钳制', async () => {
    const p = parse('<svg viewBox="0 0 64 64"><circle cx="32" cy="32" r="20" fill="none" stroke="#000" stroke-width="4"/></svg>');
    const out = await B.strokeSdf.generate(p, 64, null);
    assert(out.res === 64 && out.pixels.length === 64 * 64 * 4, '输出契约');
    const f = decoder(out);
    /* scale = (64−2×8)/44 = 48/44，hwPx = 2×48/44 ≈ 2.18，圆环像素半径 ≈ 21.8 */
    assertNear(out.maskRange, 2 * (48 / 44), 0.2, 'maskRange = maxHwPx');
    assert(f(32, 32) <= -out.maskRange + 0.1, '圆心空心（d=r → 钳制 −maxHw）');
    assert(f(53, 32) > 0.8, '中心线附近内部为正');
    assert(f(55, 32) > 0 && f(56, 32) < 0, '外边界零交叉在 r+hw（±1px）');
    assert(f(51, 32) < 0 && f(52, 32) > 0, '内边界零交叉在 r−hw（±1px）');
    assert(out.maskFill > 0.05 && out.maskFill < 0.3, `描边填充率 ${out.maskFill.toFixed(3)} ∈ (0.05, 0.3)`);
  });

  await test('generate 斜线描边：像素中心采样零交叉精确', async () => {
    const p = parse('<svg viewBox="0 0 64 64"><line x1="8" y1="8" x2="56" y2="56" fill="none" stroke="#000" stroke-width="2"/></svg>');
    const out = await B.strokeSdf.generate(p, 64, null);
    const f = decoder(out);
    /* 线为 y=x（像素空间过 (32,32) 像素中心），scale = 48/50 = 0.96，hwPx = 0.96 */
    assertNear(out.maskRange, 0.96, 0.05, 'maskRange = hw×scale');
    assertNear(f(32, 32), 0.96, 0.05, '对角线像素中心 = +hw');
    assert(f(33, 32) > 0 && f(34, 32) < 0, '零交叉在 |dx−dy| = hw·√2 处（±1px）');
    assert(f(32, 40) <= -out.maskRange + 0.1, '远处钳制 −maxHw');
  });

  await test('badgeRadiusPx 语义：描边内容真实包围圆（旧 viewBox 对角半长虚增 √2）', async () => {
    /* 圆环：内容外缘 = r + hw = 20 + 2 = 22（用户单位）；fit.scale = 48/44 */
    const p = parse('<svg viewBox="0 0 64 64"><circle cx="32" cy="32" r="20" fill="none" stroke="#000" stroke-width="4"/></svg>');
    const out = await B.strokeSdf.generate(p, 64, null);
    const scale = 48 / 44;
    assertNear(out.badgeRadiusPx, 22 * scale, 0.05, '圆环 badgeRadiusPx = (r+hw)×scale ≈ 24.0（旧 ≈ 33.9）');
    assertNear(out.centerUv[0], 0.5, 1e-6, 'centerUv x = 内容中心 0.5');
    assertNear(out.centerUv[1], 0.5, 1e-6, 'centerUv y = 内容中心 0.5');
    /* 斜线：内容半径 = 端点到中心最大距 + hw */
    const p2 = parse('<svg viewBox="0 0 64 64"><line x1="8" y1="8" x2="56" y2="56" fill="none" stroke="#000" stroke-width="2"/></svg>');
    const out2 = await B.strokeSdf.generate(p2, 64, null);
    /* bb=[8,8,56,56], maxHw=1, vb=50×50 → scale=0.96，内容半径 = 24√2 + 1 */
    assertNear(out2.badgeRadiusPx, (Math.hypot(24, 24) + 1) * 0.96, 0.05, '斜线 badgeRadiusPx = (24√2+hw)×0.96');
  });

  await test('底座感知取景：opts.baseRadiusScale 把底座圆盘并入取景盒', async () => {
    /* 圆环内容半径 22、1.2× 底座半径 26.4 > 取景盒 44/2 → 扩框到 52.8：
     * scale = 48/52.8 = 10/11，badgeRadiusPx = 22×10/11 = 20 → 底座 R = 24
     * = (64−2×8)/2，恰贴边距、不再被纹理边界裁平 */
    const p = parse('<svg viewBox="0 0 64 64"><circle cx="32" cy="32" r="20" fill="none" stroke="#000" stroke-width="4"/></svg>');
    const base = await B.strokeSdf.generate(p, 64, null, { baseRadiusScale: 1.2 });
    assertNear(base.badgeRadiusPx, 20, 1e-6, '取景收缩后 badgeRadiusPx = 20');
    assertNear(base.badgeRadiusPx * 1.2, 24, 1e-6, '底座半径 = 可用半宽 24');
    assertNear(base.centerUv[0], 0.5, 1e-9, 'centerUv 仍为内容中心 0.5');
    /* 无 opts → 旧取景保持不变（底座关闭逐位回归） */
    const plain = await B.strokeSdf.generate(p, 64, null);
    assertNear(plain.badgeRadiusPx, 22 * 48 / 44, 0.05, '无底座 opts 时取景不变');
  });

  await test('底座感知取景（radiusScale=1，预览/导出实际值）：斜线内容圆盘不越界', async () => {
    /* 斜线内容半径 = 24√2 + hw ≈ 34.94 > 可用半宽；baseRadiusScale=1 扩框后
     * 半径应恰好收到 (N−2pad)/2，底座 SDF 的圆完整落在纹理内 */
    const p = parse('<svg viewBox="0 0 64 64"><line x1="8" y1="8" x2="56" y2="56" fill="none" stroke="#000" stroke-width="2"/></svg>');
    const N = 64, pad = Math.max(8, Math.round(N * 0.03)); // 8
    const plain = await B.strokeSdf.generate(p, N, null);
    const fit = await B.strokeSdf.generate(p, N, null, { baseRadiusScale: 1 });
    assert(fit.badgeRadiusPx <= (N - 2 * pad) / 2 + 1e-6,
      `badgeRadiusPx ${fit.badgeRadiusPx.toFixed(3)} ≤ 可用半宽 24`);
    assert(fit.badgeRadiusPx < plain.badgeRadiusPx, '斜线内容：取景扩框后半径收缩');
    const cx = fit.centerUv[0] * N, cy = fit.centerUv[1] * N, R = fit.badgeRadiusPx;
    assert(cx - R >= pad - 1e-6 && N - cx - R >= pad - 1e-6, 'x 方向距纹理边 ≥ pad');
    assert(cy - R >= pad - 1e-6 && N - cy - R >= pad - 1e-6, 'y 方向距纹理边 ≥ pad');
  });

  await test('generate 16bit 打包还原（R+G 与 B+A 同场）', async () => {
    const p = parse('<svg viewBox="0 0 64 64"><circle cx="32" cy="32" r="20" fill="none" stroke="#000" stroke-width="4"/></svg>');
    const out = await B.strokeSdf.generate(p, 64, null);
    let maxDiff = 0;
    for (let i = 0; i < 64 * 64; i++) {
      const o = i * 4;
      const rg = (out.pixels[o] * 256 + out.pixels[o + 1]) / 65535;
      const ba = (out.pixels[o + 2] * 256 + out.pixels[o + 3]) / 65535;
      maxDiff = Math.max(maxDiff, Math.abs(rg - ba));
    }
    assert(maxDiff <= 1.5 / 65535, `R+G 与 B+A 应同场（最大差 ${maxDiff.toFixed(6)}）`);
    const v = B.sdf.pack(0.37);
    assertNear((v[0] * 256 + v[1]) / 65535, 0.37, 1.5 / 65535, 'pack 往返');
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
