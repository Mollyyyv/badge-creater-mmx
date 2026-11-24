'use strict';
/* text-warp: 上弯/下弯字形级仿射变换 */
global.window = {};
require('./js/text-warp.js');
const W = global.window.Badge.textWarp;
let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra == null ? '' : ' — ' + JSON.stringify(extra))); }
}
function near(a, b, eps) { return Math.abs(a - b) <= (eps == null ? 1e-6 : eps); }
function glyphs() {
  return [0.1, 0.3, 0.5, 0.7, 0.9].map((x, i) => ({
    ch: String.fromCharCode(65 + i), x, y: 0.5, angle: 0, scaleY: 1, fontSize: 0.03, advance: 20,
  }));
}
const box = (kind, strength, arcAngle) => ({
  layout: { kind, strength: strength == null ? 100 : strength, arcAngle: arcAngle == null ? 60 : arcAngle },
});

console.log('text-warp');
ok('straight 原样返回', W.warpGlyphs(glyphs(), box('straight')).every((g, i) => g.x === glyphs()[i].x));
ok('archUp 中心字形不动', (() => { const g = W.warpGlyphs(glyphs(), box('archUp'))[2]; return near(g.x, 0.5, 1e-9) && near(g.y, 0.5, 1e-9) && near(g.angle, 0, 1e-9); })());
ok('archUp 右侧下沉、角度为正', (() => { const g = W.warpGlyphs(glyphs(), box('archUp'))[4]; return g.x > 0.5 && g.y > 0.5 && g.angle > 0; })());
ok('archUp 左侧下沉、角度为负', (() => { const g = W.warpGlyphs(glyphs(), box('archUp'))[0]; return g.x < 0.5 && g.y > 0.5 && g.angle < 0; })());
ok('archDown 右侧上抬、角度为负', (() => { const g = W.warpGlyphs(glyphs(), box('archDown'))[4]; return g.x > 0.5 && g.y < 0.5 && g.angle < 0; })());
ok('archUp 首尾不超 [0,1]', (() => { const gs = W.warpGlyphs(glyphs(), box('archUp', 100, 90)); return gs.every(g => g.x >= -1e-9 && g.x <= 1 + 1e-9); })());
ok('strength=0 等效直排', (() => { const gs = W.warpGlyphs(glyphs(), box('archUp', 0)); return gs.every((g, i) => near(g.x, glyphs()[i].x) && near(g.y, glyphs()[i].y)); })());
ok('保留字形内容与字号', (() => { const gs = W.warpGlyphs(glyphs(), box('archUp')); return gs.map(g => g.ch).join('') === 'ABCDE' && gs.every(g => g.fontSize === 0.03); })());
ok('空数组安全', W.warpGlyphs([], box('archUp')).length === 0);
ok('非 arch 类型不改 y', (() => { const gs = W.warpGlyphs(glyphs(), box('arc')); return gs.every((g, i) => g.y === glyphs()[i].y); })());

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
