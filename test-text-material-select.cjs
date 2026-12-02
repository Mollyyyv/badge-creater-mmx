/*!
 * test-text-material-select.cjs — 文本材质下拉「选择后必须真的生效」
 *
 * 复现的真实故障：文本框先选过「无材质（平涂）」后，materialFx 被置为 'flat'；
 * 此后无论再选哪种材质，clampBox 都会把 material 强制改回 7（平涂）——
 * 用户看到的就是「选择后无反应」。
 *
 * 守护：
 *   1. 选任意非平涂槽位时，materialFx 必须被清除；
 *   2. 选「跟随 (0)」也必须清除 materialFx；
 *   3. 选平涂 (7) 时仍正确写入 materialFx='flat'（既有语义保留）；
 *   4. 三处赋值点（单框 / 多选批量 / 材质同步）都清别名；
 *   5. 材质变化后 UI 必须弹提示（toast）。
 *
 * 运行：node test-text-material-select.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;

global.window = { Badge: {} };
for (const f of ['materials.js', 'text-extent.js', 'text-layout.js', 'text-layout-v4.js', 'text-warp.js', 'text-layers.js']) {
  const p = path.join(ROOT, 'js', f);
  if (fs.existsSync(p)) (0, eval)(fs.readFileSync(p, 'utf8'));
}
const TL = global.window.Badge.textLayers;
const M = global.window.Badge.materials;

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };

/* ---------- 1. 模型层：setMaterialSlot 语义（新增纯函数） ---------- */
ok(typeof TL.setMaterialSlot === 'function', 'textLayers 导出 setMaterialSlot（材质写入唯一入口）');
if (typeof TL.setMaterialSlot === 'function') {
  for (const slot of [0, 1, 2, 3, 4, 5, 6, 7, 9]) {
    const b = TL.clampBox(TL.defaultBox('b1'));
    b.materialFx = 'flat';      /* 模拟「先选过平涂」的残留 */
    b.material = 7;
    TL.setMaterialSlot(b, slot);
    ok(b.material === slot, `materialFx 残留下选槽 ${slot} → material = ${slot}（实际 ${b.material}）`);
    if (slot === 7) ok(b.materialFx === 'flat', '选平涂 7 时 materialFx 置 flat');
    else ok(b.materialFx === undefined, `选槽 ${slot} 时清掉 materialFx（实际 ${b.materialFx}）`);
  }
  /* 越界仍收敛 */
  const hi = TL.clampBox(TL.defaultBox('b2'));
  TL.setMaterialSlot(hi, 99);
  ok(hi.material === (M.TOTAL_SLOTS - 1), `setMaterialSlot(99) 收敛到 ${M.TOTAL_SLOTS - 1}（实际 ${hi.material}）`);
}

/* ---------- 2. 绕过唯一入口的后果（记录契约，防止有人再直接赋值） ---------- */
/* 直接 b.material = n 而不清 materialFx 时，clampBox 会以别名为准改回 7。
 * 这正是线上「选择后无反应」的根因 —— 这里把它固化成可读的契约说明。 */
{
  const b = TL.clampBox(TL.defaultBox('b3'));
  b.materialFx = 'flat';
  b.material = 3;
  TL.clampBox(b);
  ok(b.material === 7, '反例：materialFx 残留在时直接赋值会被 clampBox 改回 7（说明必须走 setMaterialSlot）');
}
/* 而走唯一入口则必然生效 */
for (const slot of [1, 3, 6, 9]) {
  const b = TL.clampBox(TL.defaultBox('b4'));
  b.materialFx = 'flat';
  TL.setMaterialSlot(b, slot);
  ok(b.material === slot, `setMaterialSlot 后保留槽 ${slot}（实际 ${b.material}）`);
}

/* ---------- 3. main.js：材质赋值点都清别名 ----------
 * 2026-12-03 二期：删除了「同层/全部」同步功能，其中一处 setMaterialSlot 调用随之移除，
 * 故阈值从 3 降为 2（剩余：setTextParam 的单框分支 + 多选批量分支）。
 * v2 的文字材质主体走 setTextMaterialId（见 test-text-material-sync-removed.cjs）。 */
const main = fs.readFileSync(path.join(ROOT, 'js', 'main.js'), 'utf8');
const usesHelper = (main.match(/setMaterialSlot\(/g) || []).length;
ok(usesHelper >= 2, `main.js 至少 2 处材质赋值走 setMaterialSlot（实际 ${usesHelper}）`);
ok(!/b\.material = Number\(val\) \|\| 0;/.test(main), '单框赋值不再直接写 b.material');
ok(!/box\.material = Number\(val\) \|\| 0;/.test(main), '批量赋值不再直接写 box.material');

/* ---------- 4. 提示：材质切换后必须弹文字提示 ---------- */
ok(/function toastMaterialSlot/.test(main), 'main.js 有唯一的材质提示入口 toastMaterialSlot');
const singleBranch = main.slice(main.indexOf("else if (key === 'material') {"));
const singleBody = singleBranch.slice(0, singleBranch.indexOf('}') + 1);
ok(/toastMaterialSlot\(/.test(singleBody), '单框材质切换后调用 toastMaterialSlot');
ok(/toastMaterialSlot\(want, same, applied\)/.test(main), '多选批量材质切换后带框数提示');
ok(/文本材质已切换为/.test(main), '提示文案包含「文本材质已切换为」');
ok(/材质切换失败/.test(main), '未生效时给出失败提示（而不是静默）');
/* 提示依据实际结果而非用户选项 */
ok(/got === want/.test(main), '提示依据「实际写入槽位 === 用户所选」判定成功');

/* ---------- 5. 切换文本材质必须上传文本 LUT ---------- */
/* 真实故障（2026-12-03 第三轮）：textFilter 的 uRegionLut 在构造时是 PIXI.Texture.WHITE 占位。
 * 若切材质时只重建图集、不调用 applyRegionTextures() 重传 LUT，
 * flatLutFetch 从白纹理取到的色带全是白色 → 除平涂外所有材质都渲染成白色。 */
ok(/applyRegionTextures/.test(main), 'main.js 有 applyRegionTextures（文本 LUT 上传入口）');
const matBranch = main.slice(main.indexOf('function setTextParam'));
const matBranchBody = matBranch.slice(0, matBranch.indexOf('\n  function ', 10));
ok(/applyRegionTextures\(\)/.test(matBranchBody), 'setTextParam 的材质切换路径会重传文本 LUT');
/* 多选批量分支也要重传 */
const batchStart = matBranch.indexOf("if (key === 'material' && selIds.length > 1)");
const batchBody = matBranch.slice(batchStart, batchStart + 900);
ok(/applyRegionTextures\(\)/.test(batchBody), '多选批量材质切换也重传文本 LUT');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
