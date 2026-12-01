'use strict';
/*!
 * test-role-assign.cjs — 相邻不同色的区域→颜色分配（取代旧的按角色/对称分配）
 *
 * 2026-12-01 第三轮需求：「取消对称填色效果，自动填色功能不再考虑图案形状，
 * 尽量保证相邻的区域颜色不一样」。所以本册验证的是图着色语义：
 *   ① 相邻判定 itself（贴边/对角/中心嵌块/远处）  ② 相邻不同色（多种图案）
 *   ③ 底板不把整图压成一个色                    ④ 色板用得够丰富
 *   ⑤ 确定性 / 20 套全可用 / 亮度走向
 * 运行：node test-role-assign.cjs   （退出码 0 = 全绿）
 */
const path = require('path');

global.window = { Badge: {} };
require(path.join(__dirname, 'js', 'palettes.js'));
require(path.join(__dirname, 'js', 'colorize.js'));
const NS = global.window.Badge;
const C = NS.colorize;
const P = NS.palettes;

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; } else { fail++; console.error('  ✗', m); } };

const RES = 1024;
const R = (id, bbox, kind = 'fill') => ({ id, bbox, kind });
const SEED = C.hashSeed('sigA');

/* ---------- 样本 ---------- */
function star(n, inner) {
  const o = [R(1, [100, 100, 924, 924], 'frame')];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 - Math.PI / 2;
    const cx = 512 + 300 * Math.cos(a), cy = 512 + 300 * Math.sin(a);
    o.push(R(2 + i, [cx - inner, cy - inner, cx + inner, cy + inner]));
  }
  o.push(R(2 + n, [452, 452, 572, 572]));
  return o;
}
function emblem(quad) {
  const o = [R(1, [150, 120, 874, 900], 'frame')];
  if (quad) o.push(R(2, [200, 200, 500, 480]), R(3, [524, 200, 824, 480]),
    R(4, [200, 520, 500, 800]), R(5, [524, 520, 824, 800]));
  else o.push(R(2, [200, 200, 500, 500]), R(3, [200, 500, 500, 800]));
  o.push(R(9, [430, 420, 594, 584]));
  return o;
}
function grid(n) {
  const o = [R(1, [50, 50, 974, 974], 'frame')];
  const cols = Math.ceil(Math.sqrt(n));
  const step = 800 / cols;
  for (let i = 0; i < n; i++) {
    const c = i % cols, r = Math.floor(i / cols);
    const x = 100 + c * step, y = 100 + r * step;
    o.push(R(2 + i, [x, y, x + step - 6, y + step - 6]));
  }
  return o;
}

/* ================= ① 相邻判定 ================= */
console.log('— ① 相邻判定 —');
ok(C.adjacent(R(1, [100, 100, 500, 500]), R(2, [100, 500, 500, 900]), 8), '上下贴边 → 相邻');
ok(C.adjacent(R(1, [100, 100, 500, 900]), R(2, [500, 100, 900, 900]), 8), '左右贴边 → 相邻');
ok(!C.adjacent(R(1, [100, 100, 200, 200]), R(2, [900, 900, 990, 990]), 8), '离得很远 → 不相邻');
ok(!C.adjacent(R(1, [100, 100, 500, 500]), R(2, [500, 500, 900, 900]), 8), '对角擦过 → 不相邻');
ok(!C.adjacent(R(1, [100, 100, 900, 900], 'frame'), R(2, [450, 450, 550, 550]), 8), '中心嵌块 → 不相邻');
ok(C.adjacent(R(1, [100, 100, 900, 900], 'frame'), R(2, [100, 400, 300, 600]), 8), '贴内壁小块 → 相邻');
{
  const g = grid(9);
  const adj = C.buildAdjacency(g, RES);
  const center = adj[5];   // grid9 的中间格
  ok(center.length === 4, '九宫格中心块邻居数 = 4（实际 ' + center.length + '）');
}

/* ================= ② 相邻不同色 ================= */
console.log('— ② 相邻不同色 —');
for (const [name, regions] of [
  ['star8', star(8, 60)], ['star12', star(12, 40)], ['emblem4', emblem(true)],
  ['emblem2', emblem(false)], ['grid9', grid(9)], ['grid16', grid(16)], ['grid25', grid(25)],
]) {
  const out = C.colorize({ regions, count: regions.length, schemeId: 'dunhuang', seed: SEED, res: RES });
  const adj = C.buildAdjacency(regions, RES);
  let same = 0, pairs = 0;
  for (let i = 0; i < regions.length; i++) {
    for (const j of adj[i]) {
      if (j <= i) continue;
      pairs++;
      if (out.fills[String(regions[i].id)] === out.fills[String(regions[j].id)]) same++;
    }
  }
  ok(same === 0, name + '：相邻区域全部不同色（' + pairs + ' 对相邻，同色 ' + same + ' 对）');
}

/* ================= ③ 底板不压成一个色 ================= */
console.log('— ③ 底板 / 过连通 —');
for (const [name, regions] of [['grid9', grid(9)], ['grid16', grid(16)], ['star8', star(8, 60)]]) {
  const out = C.colorize({ regions, count: regions.length, schemeId: 'dunhuang', seed: SEED, res: RES });
  const uniq = new Set(Object.values(out.fills)).size;
  ok(uniq >= 3, name + '：外框存在时仍用 ≥3 色（实际 ' + uniq + '）');
}

/* ================= ④ 色板用得够丰富 ================= */
console.log('— ④ 配色丰富度 —');
{
  const regions = grid(25);
  const out = C.colorize({ regions, count: regions.length, schemeId: 'dunhuang', seed: SEED, res: RES });
  const uniq = new Set(Object.values(out.fills)).size;
  ok(uniq >= 6, 'grid25 用 ≥6 种颜色（实际 ' + uniq + '）');

  /* 同一套方案在不同区域数下都不塌成双色 */
  let thin = 0;
  for (const s of P.SCHEMES) {
    const o = C.colorize({ regions: grid(25), count: 26, schemeId: s.id, seed: SEED, res: RES });
    if (new Set(Object.values(o.fills)).size < 4) thin++;
  }
  ok(thin === 0, '20 套在 grid25 上都用 ≥4 色（塌陷 ' + thin + ' 套）');
}

/* ================= ⑤ 确定性 / 20 套可用 / 亮度走向 ================= */
console.log('— ⑤ 确定性、20 套、亮度走向 —');
{
  const regions = star(8, 60);
  const a = C.colorize({ regions, count: regions.length, schemeId: 'vangogh', seed: SEED, res: RES });
  const b = C.colorize({ regions, count: regions.length, schemeId: 'vangogh', seed: SEED, res: RES });
  ok(JSON.stringify(a.fills) === JSON.stringify(b.fills), '同输入两次结果完全相同（确定性）');
  ok(a.sig.indexOf('c3:') === 0, 'sig 前缀为 c3（算法版本已升级，旧 sig 失效）');
  ok(a.cls === undefined && a.symmetry === undefined, '不再返回 cls / symmetry');
}
{
  let bad = 0;
  for (const s of P.SCHEMES) {
    const regions = star(8, 60);
    const out = C.colorize({ regions, count: regions.length, schemeId: s.id, seed: SEED, res: RES });
    const pool = P.colorList(s.id);
    const allFromScheme = Object.values(out.fills).every(h => pool.indexOf(h) >= 0);
    if (!out.fills || !allFromScheme || out.conflicts !== 0) bad++;
  }
  ok(bad === 0, '20 套方案都能产出合法且 0 冲突的配色（不合格 ' + bad + ' 套）');
}
{
  const regions = star(12, 40);
  const v0 = C.colorize({ regions, count: regions.length, schemeId: 'bauhaus', seed: SEED, res: RES, variant: 0 });
  const v1 = C.colorize({ regions, count: regions.length, schemeId: 'bauhaus', seed: SEED, res: RES, variant: 1 });
  const v2 = C.colorize({ regions, count: regions.length, schemeId: 'bauhaus', seed: SEED, res: RES, variant: 2 });
  ok(JSON.stringify(v0.fills) !== JSON.stringify(v1.fills) || JSON.stringify(v0.fills) !== JSON.stringify(v2.fills),
    '亮度走向 V1/V2 至少有一个与 V0 不同');
  ok(v1.variant === 1 && v2.variant === 2, '返回值 variant 与入参一致');
}

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
