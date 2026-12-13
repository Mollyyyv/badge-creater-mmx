/*!
 * test-text-atlas.cjs — 文本合成图分辨率选择（纯函数）
 * 运行：node test-text-atlas.cjs
 */
'use strict';
const fs = require('fs'), path = require('path');
global.window = { Badge: {} };
(0, eval)(fs.readFileSync(path.join(__dirname, 'js', 'text-atlas.js'), 'utf8'));
const A = global.window.Badge.textAtlas;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };

ok(!!A && typeof A.resolveTextAtlasRes === 'function', '导出 resolveTextAtlasRes');
ok(A.nextPow2(1025) === 2048 && A.nextPow2(4096) === 4096, 'nextPow2 边界');
ok(A.resolveTextAtlasRes([], 4096) === 2048, '无框默认 2048');
ok(A.resolveTextAtlasRes([{ rect: { w: 0.2, h: 0.1 }, fontSize: 64 }], 4096) === 2048, '小框/小字号 → 2048 下限');
/* v2：分辨率只取决于字号与描边，与框宽无关（框宽不再抬分辨率，字号超过 1024 才升档） */
ok(A.resolveTextAtlasRes([{ rect: { w: 2, h: 2 }, fontSize: 64 }], 4096) === 2048, '框 2×2 + 字号 64 → 2048（框宽不再抬分辨率）');
ok(A.resolveTextAtlasRes([{ rect: { w: 0.2, h: 0.1 }, fontSize: 300 }], 4096) === 2048, '框 0.2 + 字号 300 → 2048');
ok(A.resolveTextAtlasRes([{ rect: { w: 1.24, h: 0.85 }, fontSize: 400 }], 4096) === 2048, '旧用例「大框大字号」→ 2048（改为字号驱动）');
ok(A.resolveTextAtlasRes([{ rect: { w: 0.2, h: 0.1 }, fontSize: 400, stroke: { width: 24 } }], 4096) === 2048, '字号+描边 424×2=848 → 2048');
ok(A.resolveTextAtlasRes([{ rect: { w: 0.2, h: 0.1 }, fontSize: 400, stroke: { width: 400 } }], 4096) === 2048, '描边 400 → 需求 1600 → 2048');
ok(A.resolveTextAtlasRes([{ rect: { w: 0.2, h: 0.1 }, fontSize: 64 }], 1024) === 1024, '低配 GPU 上限 1024');
ok(A.resolveTextAtlasRes([{ rect: { w: 2, h: 2 }, fontSize: 400 }], 1024) === 1024, '需求超上限时按 maxTexture 降级');
ok(A.resolveTextAtlasRes([{ rect: { w: 0.5, h: 0.2 }, fontSize: 300 }], 4096) === 2048, '中等字号 → 2048');

/* ---------- 2026-12-03：按设备像素密度自适应（G2 抗栅格化） ---------- */
ok(typeof A.densityFactor === 'function', '导出 densityFactor');
ok(JSON.stringify(A.DISCRETE_STEPS) === JSON.stringify([0.5, 1, 2, 4]), 'DISCRETE_STEPS 档位边界 = [0.5,1,2,4]');
/* 分档：左闭右开；低于 0.5 → 1 倍（保持旧行为），依次翻倍 */
const df = A.densityFactor;
ok(df(0) === 1 && df(0.49) === 1, 'density < 0.5 → factor 1');
ok(df(0.5) === 2 && df(0.99) === 2, 'density [0.5,1) → factor 2');
ok(df(1) === 4 && df(1.99) === 4, 'density [1,2) → factor 4');
ok(df(2) === 8 && df(3.9) === 8, 'density [2,4) → factor 8');
ok(df(4) === 16 && df(24) === 16, 'density ≥ 4 → factor 16（封顶）');

/* 回归保护：opts 缺省时必须与改造前逐输入相同（缺省 viewDensity 取 0.5 → factor 1） */
const CASES = [
  [[], 4096], [[{ rect: { w: 0.2, h: 0.1 }, fontSize: 64 }], 4096],
  [[{ rect: { w: 0.2, h: 0.1 }, fontSize: 300 }], 4096],
  [[{ rect: { w: 0.2, h: 0.1 }, fontSize: 400, stroke: { width: 400 } }], 4096],
  [[{ rect: { w: 2, h: 2 }, fontSize: 400 }], 1024],
  [[{ rect: { w: 0.5, h: 0.2 }, fontSize: 300 }], 4096],
];
let regressOk = true;
for (const [boxes, cap] of CASES) {
  if (A.resolveTextAtlasRes(boxes, cap) !== A.resolveTextAtlasRes(boxes, cap, {})) regressOk = false;
}
ok(regressOk, '缺省调用与显式 {} 结果一致（兼容保护）');

/* 高密度要抬分辨率；上限受 MAX_TEXTURE_SIZE 与 4096 双重约束 */
const one = [{ rect: { w: 0.2, h: 0.1 }, fontSize: 64 }];
ok(A.resolveTextAtlasRes(one, 4096, { viewDensity: 1, dpr: 1 }) === 4096, 'density=1 → 4096（2048×4 需求，封顶 4096）');
ok(A.resolveTextAtlasRes(one, 4096, { viewDensity: 2, dpr: 1 }) === 4096, 'density=2 → 仍 4096（封顶）');
ok(A.resolveTextAtlasRes(one, 4096, { viewDensity: 0.5, dpr: 1 }) === 4096, 'density=0.5 → 4096');
ok(A.resolveTextAtlasRes(one, 4096, { viewDensity: 0.25, dpr: 1 }) === 2048, 'density=0.25 → 2048（factor 1）');
ok(A.resolveTextAtlasRes(one, 2048, { viewDensity: 4, dpr: 2 }) === 2048, 'cap=2048 时高密度不越界');
ok(A.resolveTextAtlasRes(one, 8192, { viewDensity: 8, dpr: 2 }) === 4096, 'MAX_TEXTURE_SIZE=8192 也只到 4096（Q5 裁决）');

/* 单调性 + 2 的幂 */
let mono = true, pow2 = true;
let prev = 0;
for (const d of [0.1, 0.25, 0.5, 1, 2, 4, 8, 16]) {
  const v = A.resolveTextAtlasRes(one, 4096, { viewDensity: d, dpr: 1 });
  if (v < prev) mono = false;
  if ((v & (v - 1)) !== 0) pow2 = false;
  prev = v;
}
ok(mono, '分辨率随密度单调不减');
ok(pow2, '分辨率恒为 2 的幂');

/* ---------- 2026-12-03：main.js 必须把密度传给分辨率函数（否则抗栅格化不生效） ---------- */
{
  const fs2 = require('fs'), path2 = require('path');
  const mainSrc = fs2.readFileSync(path2.join(__dirname, 'js', 'main.js'), 'utf8');
  ok(/textAtlas\.resolveTextAtlasRes[\s\S]{0,120}?viewDensity/.test(mainSrc) || /fn\(boxes,[\s\S]{0,120}?viewDensity/.test(mainSrc),
    'main.currentAtlasRes 传入 viewDensity');
  ok(/function currentViewDensity/.test(mainSrc), 'main.js 计算 viewDensity（baseFit × zoom × dpr）');
  ok(/devicePixelRatio/.test(mainSrc), 'main.js 取设备像素比');
  const expSrc = fs2.readFileSync(path2.join(__dirname, 'js', 'exporter.js'), 'utf8');
  ok(/resolveTextAtlasRes|textAtlas\.resolve/.test(expSrc) || /textRes/.test(expSrc), '导出链路有分辨率决策');
}

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
