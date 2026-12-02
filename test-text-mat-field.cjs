/*!
 * test-text-mat-field.cjs — 文本框材质字段 matId / gradBoost 与旧槽位迁移（P0-4）
 *
 * 守护：
 *   1. matId 字段合法存在、clampBox 不被改写；
 *   2. gradBoost 范围 0.25..4；
 *   3. setTextMaterialId 是唯一写入入口，会清 materialFx；
 *   4. 旧 material(0..15) → matId 迁移映射正确。
 *
 * 运行：node test-text-mat-field.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;

global.window = { Badge: {} };
for (const f of ['js/text-materials.js', 'js/materials.js', 'js/text-extent.js',
  'js/text-layout.js', 'js/text-layout-v4.js', 'js/text-warp.js', 'js/text-layers.js']) {
  const p = path.join(ROOT, f);
  if (fs.existsSync(p)) (0, eval)(fs.readFileSync(p, 'utf8'));
}
const NS = global.window.Badge;
const TL = NS.textLayers;
const TM = NS.textMaterials;

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };

ok(!!TL, 'textLayers 已加载');
ok(!!TM, 'textMaterials 已加载');

/* ---------- 1. 默认字段 ---------- */
const b0 = TL.defaultBox('b1');
ok(b0.matId === null, `defaultBox 的 matId 默认 null（实际 ${b0.matId}）`);
ok(b0.gradBoost === null, `defaultBox 的 gradBoost 默认 null（实际 ${b0.gradBoost}）`);

/* ---------- 2. setTextMaterialId 唯一入口 ---------- */
ok(typeof TL.setTextMaterialId === 'function', '导出 setTextMaterialId');
if (typeof TL.setTextMaterialId === 'function') {
  for (const m of TM.TEXT_MATERIALS) {
    const b = TL.clampBox(TL.defaultBox('b1'));
    TL.setTextMaterialId(b, m.id);
    ok(b.matId === m.id, `setTextMaterialId(${m.id}) 写入成功（实际 ${b.matId}）`);
    ok(b.materialFx === undefined, `setTextMaterialId(${m.id}) 清掉 materialFx`);
  }
  /* 设置材质必须清掉「平涂」别名，否则会被 clampBox 改回 */
  const bf = TL.clampBox(TL.defaultBox('b1'));
  bf.materialFx = 'flat';
  bf.material = 7;
  TL.setTextMaterialId(bf, 'gold-foil');
  ok(bf.matId === 'gold-foil', '平涂残留下设置材质仍然生效');
  ok(bf.materialFx === undefined, '设置材质后 materialFx 被清除');

  /* null = 纯色 */
  const bn = TL.clampBox(TL.defaultBox('b1'));
  TL.setTextMaterialId(bn, 'gold-foil');
  TL.setTextMaterialId(bn, null);
  ok(bn.matId === null, 'setTextMaterialId(null) 回到纯色');

  /* 未知 id 回退 null */
  const bu = TL.clampBox(TL.defaultBox('b1'));
  TL.setTextMaterialId(bu, '不存在的材质');
  ok(bu.matId === null, `未知 matId 回退 null（实际 ${bu.matId}）`);
}

/* ---------- 3. clampBox 保留字段 ---------- */
{
  const b = TL.clampBox(TL.defaultBox('b1'));
  b.matId = 'lazer-holo';
  b.gradBoost = 2.5;
  TL.clampBox(b);
  ok(b.matId === 'lazer-holo', 'clampBox 保留合法 matId');
  ok(b.gradBoost === 2.5, 'clampBox 保留合法 gradBoost');

  b.gradBoost = 99;
  TL.clampBox(b);
  ok(b.gradBoost === 4, `gradBoost 上越界钳到 4（实际 ${b.gradBoost}）`);
  b.gradBoost = 0.01;
  TL.clampBox(b);
  ok(b.gradBoost === 0.25, `gradBoost 下越界钳到 0.25（实际 ${b.gradBoost}）`);
  b.gradBoost = null;
  TL.clampBox(b);
  ok(b.gradBoost === null, 'gradBoost = null 表示用材质默认值');

  b.matId = 12345;
  TL.clampBox(b);
  ok(b.matId === null, `非字符串 matId 被规整为 null（实际 ${b.matId}）`);
}

/* ---------- 4. 旧槽位迁移 ---------- */
ok(typeof TL.migrateMaterialSlot === 'function' || typeof TL.boxFromLayer === 'function', '有迁移入口');
if (typeof TL.migrateMaterialSlot === 'function') {
  const MAP = {
    0: null, 1: 'brushed-copper', 2: 'brushed-silver', 3: 'gold-foil',
    4: 'platinum', 5: 'diamond-facet', 6: 'lazer-holo', 7: null, 9: 'wood-grain',
  };
  for (const [slot, want] of Object.entries(MAP)) {
    const got = TL.migrateMaterialSlot(Number(slot));
    ok(got === want, `旧槽位 ${slot} → ${JSON.stringify(want)}（实际 ${JSON.stringify(got)}）`);
  }
  ok(TL.migrateMaterialSlot(99) === null, '未知槽位 → null');
  ok(TL.migrateMaterialSlot(undefined) === null, 'undefined → null');
}

/* ---------- 5. 迁移函数把旧框转成新字段 ---------- */
if (typeof TL.migrateBoxMaterial === 'function') {
  const b = TL.clampBox(TL.defaultBox('b1'));
  b.material = 3;
  b.materialFx = undefined;
  TL.migrateBoxMaterial(b);
  ok(b.matId === 'gold-foil', `旧 material=3 迁移为 gold-foil（实际 ${b.matId}）`);

  const b2 = TL.clampBox(TL.defaultBox('b2'));
  b2.material = 7;
  b2.materialFx = 'flat';
  TL.migrateBoxMaterial(b2);
  ok(b2.matId === null, '旧 material=7 + flat → null');
}

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
