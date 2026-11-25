/*!
 * test-material-calib.cjs — 材质参数验收门禁（A1~A6）
 *
 * 用 `plan/2026-11-25_图案层材质预设优化方案/tools/material-math.cjs`（片元 shade() 的 JS 镜像）
 * 对当前 `js/materials.js` 的 PRESETS 求四个代表法线，断言方案里定下的验收阈值。
 * 本测试不需要浏览器：它守的是「参数没有被随手改坏」，像素级回归由 mat-regression 负责。
 *
 * 运行：node test-material-calib.cjs   （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs');
const path = require('path');

global.window = { Badge: {} };
(0, eval)(fs.readFileSync(path.join(__dirname, 'js', 'materials.js'), 'utf8'));

const M = global.window.Badge.materials;
if (!M) { console.error('FAIL: NS.materials 未导出'); process.exit(1); }

const math = require(path.join(__dirname, 'plan', '2026-11-25_图案层材质预设优化方案', 'tools', 'material-math.cjs'));
const { sample, stats, ciede2000, NORMS } = math;

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  PASS', m); } else { fail++; console.error('  FAIL', m); } };

const P = M.PRESETS;
const gold = sample(P.gold, 1);
const silver = sample(P.silver, 1);
const copper = sample(P.copper, 1);
const platinum = sample(P.platinum, 1);

console.log('— 取样（lineMode=1） —');
for (const [n, r] of [['gold', gold], ['silver', silver], ['copper', copper], ['platinum', platinum]]) {
  console.log(`  ${n.padEnd(9)} flat ${r.flat.l.toFixed(1).padStart(5)}  lit ${r.lit.l.toFixed(1).padStart(5)}  dark ${r.dark.l.toFixed(1).padStart(5)}  bevel ${r.bevel.l.toFixed(1).padStart(5)}`);
}

console.log('\n— A1~A5：铜 / 铂金 验收阈值 —');
ok(copper.flat.l >= 34, `A1 铜平坦区 L* ≥ 34（实测 ${copper.flat.l.toFixed(1)}，基线 21）`);
const cuGold = ciede2000(copper.flat.lab, gold.flat.lab);
ok(cuGold >= 10, `A2 铜 vs 金 ΔE00 ≥ 10（实测 ${cuGold.toFixed(1)}）`);
const ptFlat = ciede2000(platinum.flat.lab, silver.flat.lab);
ok(ptFlat >= 6, `A3 铂 vs 银 平坦区 ΔE00 ≥ 6（实测 ${ptFlat.toFixed(1)}，基线 1.98）`);
const ptLit = ciede2000(platinum.lit.lab, silver.lit.lab);
ok(ptLit >= 8, `A4 铂 vs 银 亮部 ΔE00 ≥ 8（实测 ${ptLit.toFixed(1)}，基线 0.73）`);
ok(platinum.lit.l <= 72, `A5 铂金亮部 L* ≤ 72（实测 ${platinum.lit.l.toFixed(1)}，基线 82）`);

console.log('\n— A6：粗糙度必须可见（同一材质 0.05 vs 0.60） —');
/* 口径：四法线归一化亮度（0..1）的标准差之差 ≥ 0.03 */
function lumaStd(rows) {
  const ys = NORMS.map(k => {
    const [r, g, b] = rows[k].rgb;
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  });
  const m = ys.reduce((a, b) => a + b, 0) / ys.length;
  return Math.sqrt(ys.reduce((a, b) => a + (b - m) ** 2, 0) / ys.length);
}
for (const key of ['copper', 'platinum']) {
  const lo = sample({ ...P[key], roughness: 0.05 }, 1);
  const hi = sample({ ...P[key], roughness: 0.60 }, 1);
  const d = Math.abs(lumaStd(lo) - lumaStd(hi));
  ok(d >= 0.03, `A6 ${key} 粗糙度 0.05/0.60 的亮度标准差之差 ≥ 0.03（实测 ${d.toFixed(3)}）`);
}

console.log('\n— 结构自检：镜像与常量 —');
ok(math.ENV.BASE === 0.03 && math.ENV.SKY === 0.16 && math.ENV.BOX === 0.55,
  '环境常量与 01 分册 3.1 一致（0.03 / 0.16 / 0.55）');
ok(Object.keys(P).every(k => typeof P[k].envStrength === 'number'),
  '六材质均有 envStrength 字段');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
