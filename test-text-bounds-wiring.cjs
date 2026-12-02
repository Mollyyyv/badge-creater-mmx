/*!
 * test-text-bounds-wiring.cjs — 文本移动边界接入（2026-12-03 G4）
 *
 * 守护：
 *   1. js/main.js 不再调用 clampToCanvas（旧边界 [0,1]），全部改用 clampToDragBounds；
 *   2. 图案层的钳制常量来自 NS.textExtent.DRAG_LIMIT_PX2048（单一真源，无内联 2048）；
 *   3. 组拖拽走 clampGroupToDragBounds（统一平移，不把组挤变形）。
 *
 * 运行：node test-text-bounds-wiring.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };

const main = fs.readFileSync(path.join(ROOT, 'js', 'main.js'), 'utf8');

/* ---------- 1. 旧边界调用清零 ---------- */
const oldCalls = (main.match(/NS\.textExtent\.clampToCanvas\s*\(/g) || []).length;
ok(oldCalls === 0, `main.js 不再调用 clampToCanvas（实际 ${oldCalls} 处）`);

/* ---------- 2. 新边界接入 ---------- */
const newCalls = (main.match(/NS\.textExtent\.clampToDragBounds\s*\(/g) || []).length;
ok(newCalls >= 4, `main.js 至少 4 处接入 clampToDragBounds（实际 ${newCalls}）`);

/* ---------- 3. 图案钳制常量同源 ---------- */
ok(/const LIM = \(NS\.textExtent && NS\.textExtent\.DRAG_LIMIT_PX2048\) \|\| 2048;/.test(main),
  'dragLayers 用 const LIM 取自 DRAG_LIMIT_PX2048（字面量仅作兜底）');
ok(!/t\.x = Math\.max\(-2048, Math\.min\(2048/.test(main), 'dragLayers 的钳制不再写死 ±2048');
ok(/DRAG_LIMIT_PX2048/.test(main), 'dragLayers 使用 NS.textExtent.DRAG_LIMIT_PX2048');

/* ---------- 4. 组拖拽统一平移 ---------- */
ok(/clampGroupToDragBounds/.test(main), '组拖拽使用 clampGroupToDragBounds（统一平移）');

/* ---------- 5. text-extent 导出齐备 ---------- */
const ext = fs.readFileSync(path.join(ROOT, 'js', 'text-extent.js'), 'utf8');
for (const name of ['DRAG_LIMIT_PX2048', 'DRAG_LIMIT_UV', 'clampToDragBounds', 'clampGroupToDragBounds']) {
  ok(new RegExp('\\b' + name + '\\b').test(ext), `text-extent.js 导出 ${name}`);
}
ok(/@deprecated/.test(ext), 'clampToCanvas 已标注 @deprecated');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
