'use strict';
// test-palettes.cjs — p舌配色方案自检（Task 1，图层解耦与缩放优化计划）
// 本测试仅依赖 window.Badge 命名空间与 js/palettes.js 的导出，模拟 Node 环境。
const fs = require('fs');
const path = require('path');

// 极简 shim：palettes.js 仅 `window.Badge` 命名空间，无需 DOM。
global.window = { Badge: {} };

const src = fs.readFileSync(path.join(__dirname, 'js', 'palettes.js'), 'utf8');
(0, eval)(src);  // 同步执行 IIFE

const P = global.window.Badge.palettes;
if (!P) { console.error('FAIL: NS.palettes 未导出'); process.exit(1); }

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; } else { fail++; console.error('  ✗', msg); } }

ok(P.SCHEMES.length === 5, '方案数 = 5，实际 ' + P.SCHEMES.length);
const HEX = /^#[0-9a-fA-F]{6}$/;
for (const s of P.SCHEMES) {
  ok(Array.isArray(s.colors) && s.colors.length === 7, `${s.name} 有 7 色，实际 ${s.colors && s.colors.length}`);
  for (const c of (s.colors || [])) ok(HEX.test(c), `${s.name} 色值非法: ${c}`);
  ok(s.colors.every(c => c === c.toLowerCase()), `${s.name} 色值应为小写`);
  ok(P.byId(s.id) === s, `byId(${s.id}) 返回自身`);
  ok(P.colorList(s.id) === s.colors, `colorList(${s.id}) 返回 colors`);
}
ok(P.byId('nope') == null, 'byId 未知 id 返回 null');
ok(P.colorList('nope') == null, 'colorList 未知 id 返回 null');

// 5 套方案名顺序锁定（用户拍板）
const NAMES = P.SCHEMES.map(s => s.name);
ok(JSON.stringify(NAMES) === JSON.stringify(['中国风', '赛博朋克', '莫兰迪', '马卡龙', '金银金属']), '方案名顺序正确');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
