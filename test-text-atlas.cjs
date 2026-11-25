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
ok(A.resolveTextAtlasRes([], 4096) === 2048, '无文本默认 2048');
ok(A.resolveTextAtlasRes([{ rect: { w: 0.2, h: 0.1 }, fontSize: 64 }], 4096) === 2048, '小框默认 2048');
ok(A.resolveTextAtlasRes([{ rect: { w: 1.24, h: 0.85 }, fontSize: 400 }], 4096) === 4096, '大框/大字号升 4096');
ok(A.resolveTextAtlasRes([{ rect: { w: 0.2, h: 0.1 }, fontSize: 64 }], 1024) === 1024, '低配 GPU 降 1024');
ok(A.resolveTextAtlasRes([{ rect: { w: 2, h: 2 }, fontSize: 400 }], 1024) === 1024, '需求超上限时按 maxTexture 降级');
ok(A.resolveTextAtlasRes([{ rect: { w: 0.5, h: 0.2 }, fontSize: 300 }], 4096) === 2048, '中等字号 2048');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
