/*!
 * test-ai-vectorize.cjs — 矢量化 Otsu / 反相 / 预设 / 确定性（P1-4）
 * 运行：node test-ai-vectorize.cjs
 */
'use strict';

const { PNG } = require('./server/node_modules/pngjs');

let V;
try {
  V = require('./server/ai/vectorize.js');
} catch (e) {
  console.error('FAIL: server/ai/vectorize.js 未实现 — ' + e.code);
  process.exit(1);
}

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗ ' + m); } };
const eq = (a, b, m) => ok(a === b, `${m}（期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}）`);

function makePng(w, h, fn) {
  const png = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const c = fn(x, y);
      png.data[i] = c[0]; png.data[i + 1] = c[1]; png.data[i + 2] = c[2]; png.data[i + 3] = 255;
    }
  }
  return PNG.sync.write(png);
}

/* 双峰图：235 背景 + 20 黑线（宽 3px） */
const bimodal = makePng(64, 64, (x) => (x >= 30 && x < 33 ? [20, 20, 20] : [235, 235, 235]));
/* 单峰图：全 128 */
const uniform = makePng(32, 32, () => [128, 128, 128]);
/* 白线黑底，用于反相 */
const invertedSource = makePng(64, 64, (x) => (x >= 30 && x < 33 ? [245, 245, 245] : [10, 10, 10]));

/* 1. Otsu 双峰 */
const g = V.toGray(bimodal, 'image/png');
eq(g.width, 64, 'toGray width=64');
eq(g.gray.length, 64 * 64, 'toGray 灰度长度');
const t = V.otsuThreshold(g.gray);
ok(t >= 60 && t <= 200, `Otsu 双峰阈值在 [60,200]，实际 ${t}`);

/* 2. 单峰回退 */
const gu = V.toGray(uniform, 'image/png');
eq(V.otsuThreshold(gu.gray), 128, '单峰图 Otsu 回退 128');

/* 3. 自动阈值 run */
const r1 = V.run(bimodal, { autoThreshold: true });
eq(r1.auto, true, '自动阈值 auto=true');
ok(r1.threshold_used >= 32 && r1.threshold_used <= 224, 'threshold_used 在 clamp 区间');
ok(String(r1.svg).includes('<svg'), 'SVG 含 <svg 根节点');
ok(r1.paths > 0, 'paths > 0');
ok(typeof r1.ms === 'number' && r1.ms >= 0, 'ms 为数字');
eq(r1.preset, 'line', '默认预设 line');
eq(r1.invert, false, '默认不反相');

/* 4. 手动阈值与 clamp */
const r2 = V.run(bimodal, { threshold: 0, autoThreshold: false });
eq(r2.auto, false, '手动阈值 auto=false');
eq(r2.threshold_used, 1, '阈值 0 被 clamp 到 1');
const r3 = V.run(bimodal, { threshold: 999, autoThreshold: false });
eq(r3.threshold_used, 254, '阈值 999 被 clamp 到 254');

/* 5. 确定性 */
const d1 = V.run(bimodal, { autoThreshold: true, preset: 'line' });
const d2 = V.run(bimodal, { autoThreshold: true, preset: 'line' });
ok(d1.svg === d2.svg, '同一输入两次 SVG 全等');

/* 6. 反相 */
const inv = V.run(bimodal, { autoThreshold: true, invert: true });
eq(inv.invert, true, 'invert=true 回显');
ok(inv.svg !== d1.svg, '反相输出与普通输出不同');

/* 7. 预设差异 */
const clean = V.run(bimodal, { autoThreshold: true, preset: 'clean' });
eq(clean.preset, 'clean', 'clean 预设回显');
ok(clean.svg !== d1.svg, 'clean 与 line 输出不同');

/* 8. 未知格式与损坏图 */
const throws = (fn, msg) => {
  try { fn(); ok(false, msg + '（未抛错）'); }
  catch (e) { eq(e && e.code, 10004, msg); }
};
throws(() => V.run(Buffer.from([0x47, 0x49, 0x46, 0x38, 1, 2]), { autoThreshold: true }), 'GIF 抛 10004');
throws(() => V.run(bimodal.slice(0, 20), { autoThreshold: true }), '截断 PNG 抛 10004');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
