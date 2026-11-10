/*!
 * test-adjust.cjs — 图案调整（js/adjust.js）无浏览器自测
 * 与 test.html 中 adjust 系列用例同源（第 12 例端到端 SDF 需要 Canvas 2D，
 * 仅在 test.html 浏览器套件中运行；此处以取景钉住断言覆盖其 adjust 侧语义）。
 * 运行：node test-adjust.cjs   （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs');
const path = require('path');
require('./test-shims.cjs');   // window / Path2D / DOMParser 垫片

for (const f of ['matrix', 'parse-svg-path', 'svg-path-contours', 'contours', 'svg-parser', 'adjust']) {
  const code = fs.readFileSync(path.join(__dirname, 'js', f + '.js'), 'utf8');
  require('vm').runInThisContext(code, { filename: f + '.js' });
}
const B = globalThis.Badge;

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

(async () => {
  const DIM = 240, FINE_TOL = 0.02;

  await test('恒等捷径（无调整 → null）', () => {
    const p = B.svgParser.parse('<svg viewBox="0 0 240 240"><rect x="20" y="20" width="200" height="200" fill="#000"/></svg>');
    const g = B.contours.extract(p.entries, FINE_TOL);
    assert(B.adjust.buildAdjusted(p, g, { edgeMode: 'soften', cornerRadius: 0, sharpenStrength: 0 }, DIM, FINE_TOL) === null,
      'cornerRadius=0 且 strength=0 应返回 null');
  });

  await test('lineIntersection 相交 / 平行', () => {
    const q = B.adjust._test.lineIntersection(0, 0, 10, 0, 5, -5, 5, 5);
    assertNear(q[0], 5, 1e-9, '十字交点 x');
    assertNear(q[1], 0, 1e-9, '十字交点 y');
    assert(B.adjust._test.lineIntersection(0, 0, 10, 0, 0, 5, 10, 5) === null, '平行线 → null');
  });

  await test('角点簇检测：方形 4 簇 / 圆 0 簇', () => {
    const sq = [0, 0, 10, 0, 20, 0, 20, 10, 20, 20, 10, 20, 0, 20, 0, 10];
    const cs = B.adjust._test.detectCorners(sq);
    assert(cs.length === 4, `方形应 4 簇，实际 ${cs.length}`);
    for (const c of cs) assertNear(Math.abs(c.sum), Math.PI / 2, 1e-6, '每簇 ≈ 90°');
    const circ = B.svgPathContours.contoursFromCommands(
      B.parseSvgPath('M120,20 a100,100 0 1,0 200,0 a100,100 0 1,0 -200,0 z'), FINE_TOL)[0];
    assert(B.adjust._test.detectCorners(circ.points).length === 0, '圆（平滑闭合环）不应产生簇');
  });

  await test('柔化圆角：角点内收、取景钉住', () => {
    const p = B.svgParser.parse('<svg viewBox="0 0 240 240"><rect x="20" y="20" width="200" height="200" fill="#000"/></svg>');
    const g = B.contours.extract(p.entries, FINE_TOL);
    const adj = B.adjust.buildAdjusted(p, g, { edgeMode: 'soften', cornerRadius: 30, sharpenStrength: 0 }, DIM, FINE_TOL);
    assert(adj, '应返回派生几何');
    const d = adj.parsed.entries[0].d;
    assert((d.match(/L/g) || []).length > 4, '派生 d 应含更多折线段');
    assert(adj.geom.outers[0].length > g.outers[0].length, '圆弧替换后顶点数增加');
    const o = adj.geom.outers[0];
    for (let i = 0; i < o.length; i += 2) {
      assert(Math.hypot(o[i] - 220, o[i + 1] - 220) > 1, '圆角后不应保留原尖角点 (220,220)');
    }
    assert(adj.geom.allBBox.join() === g.allBBox.join(), 'allBBox 钉住');
    assert(adj.geom.center.join() === g.center.join(), 'center 钉住');
    assert(adj.geom.radius === g.radius, 'radius 钉住');
  });

  await test('半径钳制：微矩形 + 大半径', () => {
    const p = B.svgParser.parse('<svg viewBox="0 0 240 240"><rect x="117" y="117" width="6" height="6" fill="#000"/></svg>');
    const g = B.contours.extract(p.entries, FINE_TOL);
    const adj = B.adjust.buildAdjusted(p, g, { edgeMode: 'soften', cornerRadius: 60, sharpenStrength: 0 }, DIM, FINE_TOL);
    assert(adj && adj.geom.hasOuter, '微矩形柔化后仍有外轮廓');
    for (let i = 0; i < adj.geom.outers[0].length; i++) assert(Number.isFinite(adj.geom.outers[0][i]), '无 NaN');
  });

  await test('锐化尖角无变化（单点簇恒等）', () => {
    const p = B.svgParser.parse('<svg viewBox="0 0 240 240"><rect x="20" y="20" width="200" height="200" fill="#000"/></svg>');
    const g = B.contours.extract(p.entries, FINE_TOL);
    const adj = B.adjust.buildAdjusted(p, g, { edgeMode: 'sharpen', cornerRadius: 0, sharpenStrength: 100 }, DIM, FINE_TOL);
    assert(adj && adj.geom.outers[0].length === g.outers[0].length, '已尖的角在锐化模式下不变');
  });

  await test('锐化圆角收紧：圆弧 → 尖角顶点（切向精化命中真实角顶）', () => {
    const p = B.svgParser.parse('<svg viewBox="0 0 240 240"><rect x="20" y="20" width="200" height="200" rx="20" fill="#000"/></svg>');
    const g = B.contours.extract(p.entries, FINE_TOL);
    assert(g.outers[0].length > 12, '原始圆角矩形应被扁平化出较多顶点');
    const adj = B.adjust.buildAdjusted(p, g, { edgeMode: 'sharpen', cornerRadius: 0, sharpenStrength: 100 }, DIM, FINE_TOL);
    const o = adj.geom.outers[0];
    const apexes = [[20, 20], [220, 20], [220, 220], [20, 220]];
    for (const [ax, ay] of apexes) {
      let found = false;
      for (let i = 0; i < o.length; i += 2) {
        if (Math.hypot(o[i] - ax, o[i + 1] - ay) < 0.5) { found = true; break; }
      }
      assert(found, `应收紧出尖角顶点 (${ax},${ay})`);
    }
    const n = o.length / 2;
    for (let i = 0; i < n; i++) {
      if (Math.hypot(o[2 * i] - 20, o[2 * i + 1] - 20) < 0.5) {
        assertNear(Math.abs(B.adjust._test.turnAngle(o, i, n)), Math.PI / 2, 1e-3, '尖角顶点转角 ≈ 90°');
        break;
      }
    }
  });

  await test('平行段安全（发夹折线不抛异常）', () => {
    const p = B.svgParser.parse('<svg viewBox="0 0 240 240"><path d="M40,40 L200,40 L200,41 L200,200 L40,200 Z" fill="#000"/></svg>');
    const g = B.contours.extract(p.entries, FINE_TOL);
    const adj = B.adjust.buildAdjusted(p, g, { edgeMode: 'soften', cornerRadius: 30, sharpenStrength: 0 }, DIM, FINE_TOL);
    assert(adj && adj.geom.hasOuter, '发夹折线柔化不应崩溃');
    for (let i = 0; i < adj.geom.outers[0].length; i++) assert(Number.isFinite(adj.geom.outers[0][i]), '无 NaN');
  });

  await test('回绕弧簇（跨 0 边界柔化）', () => {
    const p0 = B.svgParser.parse('<svg viewBox="0 0 240 240"><rect x="20" y="20" width="200" height="200" rx="20" fill="#000"/></svg>');
    const g0 = B.contours.extract(p0.entries, FINE_TOL);
    const pts0 = g0.outers[0];
    const n0 = pts0.length / 2;
    let arcStart = -1;
    for (let i = 0; i < n0; i++) {
      const t = B.adjust._test.turnAngle(pts0, i, n0);
      if (Math.abs(t) > 1e-4 && Math.abs(t) < 0.35) { arcStart = i; break; }
    }
    assert(arcStart >= 0, '圆角矩形应有平滑弧段');
    const rotated = B.adjust._test.rotatePolyline(pts0, (arcStart + 2) % n0);
    const cs = B.adjust._test.detectCorners(rotated);
    assert(cs.some(c => c.end < c.start), '旋转后应产生回绕簇');
    const d = B.adjust._test.serializePolys([rotated]);
    const p = B.svgParser.parse(`<svg viewBox="0 0 240 240"><path d="${d}" fill="#000"/></svg>`);
    const g = B.contours.extract(p.entries, FINE_TOL);
    const adj = B.adjust.buildAdjusted(p, g, { edgeMode: 'soften', cornerRadius: 30, sharpenStrength: 0 }, DIM, FINE_TOL);
    assert(adj && adj.geom.hasOuter, '回绕弧簇柔化不应崩溃');
    for (let i = 0; i < adj.geom.outers[0].length; i++) assert(Number.isFinite(adj.geom.outers[0][i]), '无 NaN');
  });

  await test('多子路径 evenodd 保持（环形）', () => {
    const p = B.svgParser.parse('<svg viewBox="0 0 240 240"><path fill-rule="evenodd" d="M20,20 h200 v200 h-200 z M70,70 h100 v100 h-100 z" fill="#000"/></svg>');
    const g = B.contours.extract(p.entries, FINE_TOL);
    assert(g.outers.length === 1 && g.holes.length === 1, '原始应为 1 外轮廓 + 1 镂空');
    const adj = B.adjust.buildAdjusted(p, g, { edgeMode: 'soften', cornerRadius: 30, sharpenStrength: 0 }, DIM, FINE_TOL);
    assert(adj.geom.outers.length === 1 && adj.geom.holes.length === 1, '柔化后外轮廓/镂空结构不变');
  });

  await test('序列化 d 可解析', () => {
    const d = B.adjust._test.serializePolys([[0, 0, 10, 0, 10, 10, 0, 10], [20, 20, 30, 20, 30, 30, 20, 30]]);
    const cmds = B.parseSvgPath(d);
    assert(cmds.length >= 10, '命令可解析');
    assert(new globalThis.Path2D(d), 'Path2D 构建成功');
    const polys = B.svgPathContours.contoursFromCommands(cmds, FINE_TOL);
    assert(polys.length === 2, '两条子路径保留');
  });

  /* 第 12 例（端到端 SDF）需 Canvas 2D 栅格化，Node 环境跳过；浏览器 test.html 覆盖。
   * 其 adjust 侧语义（取景钉住 → centerUv 不变）已由「柔化圆角」用例的
   * allBBox/center/radius 严格相等断言覆盖。 */
  await test('端到端 SDF（Node 环境跳过：取景钉住已由用例 4 覆盖）', () => {});

  console.log('');
  if (failed) {
    console.log(`✘ ${failed} 处失败 / ${passed} 通过`);
    process.exitCode = 1;
  } else {
    console.log(`✔ 全部通过（${passed} 断言，端到端 SDF 用例需在 test.html 浏览器套件中运行）`);
  }
})();
