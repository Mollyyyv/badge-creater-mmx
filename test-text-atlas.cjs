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

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
