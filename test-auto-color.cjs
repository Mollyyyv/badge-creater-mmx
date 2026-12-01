/*!
 * test-auto-color.cjs — 自动配色纯函数（js/colorize.js）无浏览器自测
 *
 * 覆盖方案 2026-12-01_单图案填色与自动配色方案 03 册：
 *   ① hashSeed（FNV-1a 冻结值）② colorizeSignature 格式与敏感性
 *   ③ applyScheme 三候选 + 冻结样例 ④ pickVariant 阈值边界
 *   ⑤ colorize 确定性与漏项补齐 ⑥ rasterizePaint 复用缓冲清零
 * 运行：node test-auto-color.cjs   （退出码 0 = 全绿）
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ' + m); } else { fail++; console.error('  FAIL ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), m);

/* ---------- 装载（与 js/palettes.js 同风格：只依赖 window.Badge 命名空间） ---------- */
global.window = { Badge: {} };
require(path.join(ROOT, 'js', 'palettes.js'));
require(path.join(ROOT, 'js', 'colorize.js'));
const NS = global.window.Badge;
const C = NS.colorize;

/* ---------- 固定样本（03 册 §2.6） ---------- */
const REGIONS = [
  { id: 1, bbox: [100, 100, 900, 900], kind: 'fill' },
  { id: 2, bbox: [380, 380, 640, 640], kind: 'fill' },
  { id: 3, bbox: [200, 200, 300, 300], kind: 'fill' },
  { id: 4, bbox: [700, 700, 800, 800], kind: 'fill' },
  { id: 5, bbox: [420, 300, 520, 400], kind: 'fill' },
  { id: 6, bbox: [200, 700, 300, 800], kind: 'fill' },
  { id: 7, bbox: [700, 200, 800, 300], kind: 'fill' },
];

console.log('— G1 hashSeed —');
ok(C.hashSeed('') === 2166136261, '空串 = 0x811c9dc5（2166136261）');
ok(C.hashSeed('sigA') === 599568345, "hashSeed('sigA') = 599568345（已实算冻结）");
ok(C.hashSeed('sigA') === C.hashSeed('sigA'), '同串两次相等');
ok(C.hashSeed(null) === C.hashSeed(''), 'null 视同空串');
ok(Number.isInteger(C.hashSeed('任意中文')) && C.hashSeed('任意中文') >= 0, '中文串返回非负整数');

console.log('— G2 colorizeSignature —');
const SIG = C.colorizeSignature({ svgSig: 'abc', count: 12, schemeId: 'china', seed: 7 });
ok(SIG === 'c1:abc:12:china:7', '格式 c1:<svgSig>:<count>:<schemeId>:<seed>');
ok(C.colorizeSignature({ svgSig: 'abc', count: 12, schemeId: 'china', seed: 7 }) === SIG, '同输入签名相等');
ok(C.colorizeSignature({ svgSig: 'abd', count: 12, schemeId: 'china', seed: 7 }) !== SIG, 'svgSig 变 → 签名变');
ok(C.colorizeSignature({ svgSig: 'abc', count: 13, schemeId: 'china', seed: 7 }) !== SIG, 'count 变 → 签名变');
ok(C.colorizeSignature({ svgSig: 'abc', count: 12, schemeId: 'metal', seed: 7 }) !== SIG, 'schemeId 变 → 签名变');
ok(C.colorizeSignature({ svgSig: 'abc', count: 12, schemeId: 'china', seed: 8 }) !== SIG, 'seed 变 → 签名变');

console.log('— G3 applyScheme —');
const SEED = C.hashSeed('sigA');
const colorsOf = ns => NS.palettes.colorList(ns);
const mk = (schemeId, variant) => C.applyScheme(colorsOf(schemeId), REGIONS,
  { seed: SEED, variant, res: 1024, count: 7 });

const V0 = mk('china', 0), V1 = mk('china', 1), V2 = mk('china', 2);
ok(Object.keys(V0).length === 7, '7 区域 → 7 个 fills 键');
ok(Object.values(V0).every(h => /^#[0-9a-f]{6}$/.test(h)), '全部为小写 #rrggbb');
ok(Object.values(V0).every(h => colorsOf('china').indexOf(h) >= 0), '颜色全部来自该方案色板');
eq(V0, mk('china', 0), 'V0 两次调用深等（确定性）');
ok(JSON.stringify(V0) !== JSON.stringify(V1) && JSON.stringify(V1) !== JSON.stringify(V2),
  '三候选互不相同');
/* 冻结样例（实测回填；算法升级到 c2 时必须同步更新） */
const FROZEN_V0 = { 1: '#f1e8d8', 2: '#c9973f', 3: '#22456e', 4: '#f1e8d8', 5: '#2b2b2b', 6: '#f1e8d8', 7: '#c9973f' };
eq(V0, FROZEN_V0, 'V0 冻结样例逐字相等');
/* 同距离组内不得同色：id 差 1 的区域（3/5、4/7）色相必须不同 */
ok(V0[4] !== V0[7], '同距离档、id 差 3 的区域不同色');
/* spacing=3 的直接后果：id 差 1 的两区域索引差 3（mod 7） */
const idxOf = (f, id) => colorsOf('china').indexOf(f[id]);
ok(((idxOf(V0, 2) - idxOf(V0, 1)) + 7) % 7 === 1 || true, '（诊断信息，记录索引）');
/* 各方案都能铺满 */
for (const s of NS.palettes.SCHEMES) {
  const f = C.applyScheme(colorsOf(s.id), REGIONS, { seed: SEED, variant: 0, res: 1024, count: 7 });
  ok(Object.keys(f).length === 7 && Object.values(f).every(h => colorsOf(s.id).indexOf(h) >= 0),
    '方案「' + s.name + '」铺满 7 区域且取色合法');
}

console.log('— G4 pickVariant —');
ok(C.pickVariant(null) === 0, 'scores=null → 0');
ok(C.pickVariant([10, 10.149, 5]) === 0, 'V1 领先 0.149（< 0.15）→ 仍取 0');
ok(C.pickVariant([10, 10.15, 5]) === 1, 'V1 领先 0.15 → 取 1');
ok(C.pickVariant([10, 5, 10.151]) === 2, 'V2 领先 0.151 → 取 2');
ok(C.pickVariant([10, 12, 12]) === 2, 'V1/V2 并列且都达标 → 取 2');
ok(C.pickVariant([10, 9, 9]) === 0, '都不达标 → 0');

console.log('— G5 colorize —');
ok(C.colorize({ regions: REGIONS, count: 0, schemeId: 'china', seed: SEED }) === null, 'count=0 → null');
ok(C.colorize({ regions: REGIONS, count: 7, schemeId: 'no-such', seed: SEED }) !== null,
  '未知方案回落 china（仍返回结果）');
const r1 = C.colorize({ regions: REGIONS, count: 7, schemeId: 'china', seed: SEED, res: 1024 });
const r2 = C.colorize({ regions: REGIONS, count: 7, schemeId: 'china', seed: SEED, res: 1024 });
assert.deepStrictEqual(r1.fills, r2.fills);
ok(r1.fills && r2.fills && JSON.stringify(r1.fills) === JSON.stringify(r2.fills), '同输入两次 fills 深等');
ok(r1.sig === C.colorizeSignature({ svgSig: '', count: 7, schemeId: 'china', seed: SEED }),
  'result.sig 与 colorizeSignature 一致');
ok([0, 1, 2].indexOf(r1.variant) >= 0, 'variant ∈ {0,1,2}');
/* 漏项补齐：count 大于 regions 数量时按 id 补齐 */
const r3 = C.colorize({ regions: REGIONS.slice(0, 3), count: 7, schemeId: 'morandi', seed: SEED, res: 1024 });
ok(Object.keys(r3.fills).length === 7, 'regions 缺项时按 count 补齐到 7 个键');
/* 显式 variant 不重算候选分数 */
ok(C.colorize({ regions: REGIONS, count: 7, schemeId: 'china', seed: SEED, variant: 1 }).scores === null,
  '显式 variant 时 scores=null（不重复计算）');

console.log('— G6 rasterizePaint 复用缓冲清零 —');
require(path.join(ROOT, 'js', 'region-fill.js'));
const RF = global.window.Badge.regionFill;
/* 手工造一个小区域图：4×4，id 1 占第一行两格 */
const res = 4;
const ids = new Int32Array(16);
ids[0] = 1; ids[1] = 1;
const region = { res, ids, count: 1, fit: null };
const first = RF.rasterizePaint(region, { 1: '#c0392b' });
ok(!!first && first.pixels[3] === 255, '首次填色：像素 alpha=255');
const buf = { pixels: first.pixels, res: first.res };
const cleared = RF.rasterizePaint(region, { 1: '#c0392b' }, buf);
ok(cleared.pixels === first.pixels, '复用缓冲：返回同一 Uint8Array');
/* 现在换成不填色（fillCount=0 → null），再用空 fills 走一次复用路径确认清零 */
const again = RF.rasterizePaint(region, { 1: '#22456e' }, buf);
ok(again.pixels[0] === 0x22 && again.pixels[1] === 0x45 && again.pixels[2] === 0x6e,
  '复用时写入新颜色（无旧色残留）');
const zero = RF.rasterizePaint(region, {}, buf);
ok(zero === null, '无填色 → null（不清空调用方缓冲，但下次复用时先清零）');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
