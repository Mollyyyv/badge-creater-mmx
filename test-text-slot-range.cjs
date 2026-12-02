/*!
 * test-text-slot-range.cjs — 文本框材质槽取值范围（0..15，含平涂 7 与木制 9）
 *
 * 背景：2026-12-03 新增「木制」用槽 9。若模型层仍把槽钳到 0..7，
 * 选了木制的文本框在 clampBox / 序列化往返时会被静默改写成 7（平涂）——
 * 用户看到的是「选了木制，文字变成单色」。
 *
 * 运行：node test-text-slot-range.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');

global.window = { Badge: {} };
for (const f of ['materials.js', 'text-extent.js', 'text-layout.js', 'text-layout-v4.js', 'text-warp.js', 'text-layers.js']) {
  const p = path.join(__dirname, 'js', f);
  if (!fs.existsSync(p)) continue;
  (0, eval)(fs.readFileSync(p, 'utf8'));
}
const M = global.window.Badge.materials;
const TL = global.window.Badge.textLayers;

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };

ok(!!M && !!TL, 'materials / textLayers 均已加载');
const TOTAL = M.TOTAL_SLOTS;   /* 16 */

/* clampBox 必须保留 0..15 的全部槽位 */
for (const slot of [0, 1, 6, 7, 8, 9, 15]) {
  const b = TL.clampBox({ id: 'b1', material: slot, rect: { x: 0.4, y: 0.4, w: 0.2, h: 0.2 } });
  ok(b.material === slot, `clampBox 保留材质槽 ${slot}（实际 ${b.material}）`);
}
/* 越界仍要收敛到合法范围 */
const hi = TL.clampBox({ id: 'b1', material: 99, rect: { x: 0.4, y: 0.4, w: 0.2, h: 0.2 } });
ok(hi.material === TOTAL - 1, `clampBox 上越界收敛到 ${TOTAL - 1}（实际 ${hi.material}）`);
const lo = TL.clampBox({ id: 'b1', material: -3, rect: { x: 0.4, y: 0.4, w: 0.2, h: 0.2 } });
ok(lo.material === 0, `clampBox 下越界收敛到 0（实际 ${lo.material}）`);

/* 木制（9）必须能存活 */
const woodBox = TL.clampBox({ id: 'b1', material: M.SLOT_OF.wood, rect: { x: 0.4, y: 0.4, w: 0.2, h: 0.2 } });
ok(woodBox.material === M.SLOT_OF.wood, `木制槽 ${M.SLOT_OF.wood} 经 clampBox 后仍是木制（实际 ${woodBox.material}）`);

/* 平涂别名 materialFx='flat' 仍应把 material 置 7 并保持双向一致 */
const fl = TL.clampBox({ id: 'b1', material: 3, materialFx: 'flat', rect: { x: 0.4, y: 0.4, w: 0.2, h: 0.2 } });
ok(fl.material === 7 && fl.materialFx === 'flat', 'materialFx=flat 仍把 material 置 7');
/* 木制不能被 materialFx 规则误伤（它 != 7，应删掉 flat 别名） */
const woodFl = TL.clampBox({ id: 'b1', material: 9, materialFx: 'flat', rect: { x: 0.4, y: 0.4, w: 0.2, h: 0.2 } });
ok(woodFl.material === 7, 'materialFx=flat 优先于 material=9（保持既有语义：显式平涂优先）');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
