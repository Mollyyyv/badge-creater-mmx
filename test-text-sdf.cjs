/*!
 * test-text-sdf.cjs — 文本材质距离场（js/sdf.js 的 EDT 公开接口）无浏览器自测
 * 运行：node test-text-sdf.cjs
 */
'use strict';
const fs = require('fs'), path = require('path');
global.window = { Badge: {} };
(0, eval)(fs.readFileSync(path.join(__dirname, 'js', 'sdf.js'), 'utf8'));
const SDF = global.window.Badge.sdf;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };

ok(SDF && typeof SDF.edt2d === 'function', 'NS.sdf.edt2d 已公开');

/* 10×10 实心矩形：边界像素距离=0，中心距离≈4.5 */
const w = 10, h = 10;
const sites = new Uint8Array(w * h);
for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
  const edge = x === 0 || y === 0 || x === w - 1 || y === h - 1;
  sites[y * w + x] = edge ? 1 : 0;
}
const out = new Float32Array(w * h);
SDF.edt2d(sites, w, h, out);
ok(out[0] === 0, '边界像素距离 = 0');
ok(Math.abs(out[4 * w + 4] - 4) < 0.01 && Math.abs(out[5 * w + 5] - 4) < 0.01,
  `中心像素到边界距离 = 4（实际 ${out[5 * w + 5]}）`);
ok(out[2 * w + 5] > 0 && out[2 * w + 5] <= 2.01, '内部像素距离单调（≤2）');

/* 全实心（无边界点）：EDT 为 0 或 Infinity 不应崩溃 */
const empty = new Uint8Array(w * h);
const d2 = new Float32Array(w * h);
SDF.edt2d(empty, w, h, d2);
ok(d2.every(v => v === 0 || !isFinite(v)), '无边界点不崩溃');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
