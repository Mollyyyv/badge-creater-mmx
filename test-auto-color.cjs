'use strict';
/*!
 * test-auto-color.cjs — 自动配色纯函数（js/colorize.js）无浏览器自测
 *
 * v3 覆盖（2026-12-01 第三轮：取消对称、不按图案形状选色，改为相邻不同色）：
 *   ① hashSeed（FNV-1a 冻结值）② colorizeSignature 格式 c3 + 敏感性
 *   ③ assignSequential（v1 顺序算法，保留作对照）④ pickVariant 阈值边界
 *   ⑤ colorize 主入口（相邻不同色/确定性/漏项补齐）⑥ rasterizePaint 复用缓冲
 *   ⑦ adjacent / buildAdjacency（相邻判定与底板断开）
 * 运行：node test-auto-color.cjs   （退出码 0 = 全绿）
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ' + m); } else { fail++; console.error('  FAIL ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), m);

/* ---------- 装载 ---------- */
global.window = { Badge: {} };
require(path.join(ROOT, 'js', 'palettes.js'));
require(path.join(ROOT, 'js', 'colorize.js'));
const NS = global.window.Badge;
const C = NS.colorize;
const P = NS.palettes;

/* ---------- 固定样本 ---------- */
const RES = 1024;
const R = (id, bbox, kind = 'fill') => ({ id, bbox, kind });
const REGIONS = [
  R(1, [100, 100, 900, 900], 'frame'),
  R(2, [380, 380, 640, 640]),
  R(3, [200, 200, 300, 300]),
  R(4, [700, 700, 800, 800]),
  R(5, [420, 300, 520, 400]),
  R(6, [200, 700, 300, 800]),
  R(7, [700, 200, 800, 300]),
];

console.log('— G1 hashSeed —');
ok(C.hashSeed('') === 2166136261, '空串 = 0x811c9dc5（2166136261）');
ok(C.hashSeed('sigA') === 599568345, "hashSeed('sigA') = 599568345（已实算冻结）");
ok(C.hashSeed('sigA') === C.hashSeed('sigA'), '同串两次相等');
ok(C.hashSeed(null) === C.hashSeed(''), 'null 视同空串');

console.log('— G2 colorizeSignature（c3） —');
const SIG = C.colorizeSignature({ svgSig: 'abc', count: 12, schemeId: 'dunhuang', seed: 7 });
ok(SIG === 'c3:abc:12:dunhuang:7', '格式 c3:<svgSig>:<count>:<schemeId>:<seed>（已无 sym 段）');
ok(SIG.split(':').length === 5, '签名 5 段');
ok(C.colorizeSignature({ svgSig: 'abc', count: 12, schemeId: 'dunhuang', seed: 7 }) === SIG, '同输入签名相等');
ok(C.colorizeSignature({ svgSig: 'abd', count: 12, schemeId: 'dunhuang', seed: 7 }) !== SIG, 'svgSig 变 → 签名变');
ok(C.colorizeSignature({ svgSig: 'abc', count: 13, schemeId: 'dunhuang', seed: 7 }) !== SIG, 'count 变 → 签名变');
ok(C.colorizeSignature({ svgSig: 'abc', count: 12, schemeId: 'morandi', seed: 7 }) !== SIG, 'schemeId 变 → 签名变');
ok(C.colorizeSignature({ svgSig: 'abc', count: 12, schemeId: 'dunhuang', seed: 8 }) !== SIG, 'seed 变 → 签名变');
ok(!/^c1:/.test(SIG) && !/^c2:/.test(SIG), '不再输出 c1/c2 前缀（旧 sig 自动失效）');
ok(C.ALGO_VERSION === 'c3', 'ALGO_VERSION = c3');

console.log('— G3 assignSequential（v1 顺序算法，对照用） —');
const SEQ = C.assignSequential(P.colorList('dunhuang'), REGIONS, { seed: 599568345, variant: 0, res: RES, count: 7 });
ok(Object.keys(SEQ).length === 7, '7 区域 → 7 个 fills 键');
ok(Object.values(SEQ).every(h => /^#[0-9a-f]{6}$/.test(h)), '全部为小写 #rrggbb');
ok(Object.values(SEQ).every(h => P.colorList('dunhuang').indexOf(h) >= 0), '颜色全部来自该方案色板');
eq(SEQ, C.assignSequential(P.colorList('dunhuang'), REGIONS, { seed: 599568345, variant: 0, res: RES, count: 7 }), '同参数两次深等');
/* V1/V2 通过"基偏移 + 方向"改变取值；用一组区域逐对比较，至少有一个不同即可 */
const seqV0 = C.assignSequential(P.colorList('dunhuang'), REGIONS, { seed: 599568345, variant: 0, res: RES, count: 7 });
const seqV1 = C.assignSequential(P.colorList('dunhuang'), REGIONS, { seed: 599568345, variant: 1, res: RES, count: 7 });
const seqV2 = C.assignSequential(P.colorList('dunhuang'), REGIONS, { seed: 599568345, variant: 2, res: RES, count: 7 });
ok(JSON.stringify(seqV0) !== JSON.stringify(seqV1) || JSON.stringify(seqV0) !== JSON.stringify(seqV2),
  '亮度走向 V1/V2 至少有一个与 V0 不同');
ok(typeof C.applyScheme === 'function' && C.applyScheme === C.assignSequential, 'applyScheme 保留为别名（一期兼容）');

console.log('— G4 pickVariant —');
ok(C.pickVariant(null) === 0, 'scores=null → 0');
ok(C.pickVariant([10, 10.149, 5]) === 0, 'V1 领先 0.149（< 0.15）→ 0');
ok(C.pickVariant([10, 10.15, 5]) === 1, 'V1 领先 0.15 → 1');
ok(C.pickVariant([10, 5, 10.151]) === 2, 'V2 领先 0.151 → 2');
ok(C.pickVariant([10, 12, 12]) === 2, 'V1/V2 并列且都达标 → 2');
ok(C.pickVariant([10, 9, 9]) === 0, '都不达标 → 0');

console.log('— G5 colorize 主入口 —');
ok(C.colorize({ regions: REGIONS, count: 0, schemeId: 'dunhuang', seed: 1 }) === null, 'count=0 → null');
const r1 = C.colorize({ regions: REGIONS, count: 7, schemeId: 'dunhuang', seed: 599568345, res: RES });
const r2 = C.colorize({ regions: REGIONS, count: 7, schemeId: 'dunhuang', seed: 599568345, res: RES });
assert.deepStrictEqual(r1.fills, r2.fills);
ok(JSON.stringify(r1.fills) === JSON.stringify(r2.fills), '同输入两次 fills 深等（确定性）');
ok(r1.sig.indexOf('c3:') === 0, 'sig 前缀 c3');
ok(r1.cls === undefined, '不再返回 cls（已取消按图案形状选色）');
ok(r1.symmetry === undefined, '不再返回 symmetry（已取消对称填色）');
ok(r1.applied === undefined, '不再返回 applied');
ok(typeof r1.conflicts === 'number' && typeof r1.pairs === 'number', '返回 conflicts / pairs 计数');
ok(Object.values(r1.fills).every(h => P.colorList('dunhuang').indexOf(h) >= 0), '取色全部来自该方案');
/* 相邻不同色：同一张图上相邻的区域不能同色（8 色够用时不冲突） */
const adj1 = C.buildAdjacency(REGIONS, RES);
let sameAdj = 0;
for (let i = 0; i < REGIONS.length; i++) {
  for (const j of adj1[i]) {
    if (j > i && r1.fills[String(REGIONS[i].id)] === r1.fills[String(REGIONS[j].id)]) sameAdj++;
  }
}
ok(sameAdj === 0 && adj1.some(a => a.length > 0), '相邻区域全部不同色（有 ' + adj1.reduce((s, a) => s + a.length, 0) / 2 + ' 对相邻、0 同色）');
/* 漏项补齐：count 大于 regions 数量 */
const r3 = C.colorize({ regions: REGIONS.slice(0, 3), count: 7, schemeId: 'morandi', seed: 599568345, res: RES });
ok(Object.keys(r3.fills).length === 7, 'regions 缺项时按 count 补齐到 7');
/* 未知方案回落首套 */
const r4 = C.colorize({ regions: REGIONS, count: 7, schemeId: 'no-such-scheme', seed: 1, res: RES });
ok(!!r4 && r4.schemeId === 'dunhuang', '未知方案 → 回落 dunhuang');
/* 旧 id 迁移 */
const r5 = C.colorize({ regions: REGIONS, count: 7, schemeId: 'china', seed: 1, res: RES });
ok(!!r5 && r5.schemeId === 'dunhuang', "旧 id 'china' → dunhuang（迁移表）");
/* 传进来的 cls / symMode 一律被忽略（接口已取消，但旧调用不带报错） */
const r6 = C.colorize({ regions: REGIONS, count: 7, schemeId: 'dunhuang', seed: 1, res: RES, cls: 'text', symMode: 'lr' });
ok(!!r6 && r6.cls === undefined && r6.symmetry === undefined, '传入 cls/symMode 被忽略，不影响结果');

console.log('— G6 adjacent / buildAdjacency —');
/* 贴边：上下两块共享一条边 → 相邻 */
ok(C.adjacent(R(1, [100, 100, 500, 500]), R(2, [100, 500, 500, 900]), 8), '上下贴边 → 相邻');
ok(C.adjacent(R(1, [100, 100, 500, 900]), R(2, [500, 100, 900, 900]), 8), '左右贴边 → 相邻');
ok(!C.adjacent(R(1, [100, 100, 200, 200]), R(2, [900, 900, 990, 990]), 8), '离得很远 → 不相邻');
/* 对角擦过：只在角上碰一下 → 不算相邻 */
ok(!C.adjacent(R(1, [100, 100, 500, 500]), R(2, [500, 500, 900, 900]), 8), '对角擦过（重叠为 0）→ 不相邻');
/* 中心嵌块：正中间的小块被大块包住，视觉上不贴边 → 不相邻 */
ok(!C.adjacent(R(1, [100, 100, 900, 900], 'frame'), R(2, [450, 450, 550, 550]), 8), '中心嵌块 → 不相邻');
/* 贴内壁的小块：靠边 → 相邻 */
ok(C.adjacent(R(1, [100, 100, 900, 900], 'frame'), R(2, [100, 400, 300, 600]), 8), '贴内壁的小块 → 相邻');
/* 九宫格：中心块与四个邻块相邻，与对角块不相邻 */
const GRID9 = [
  R(1, [100, 100, 300, 300]), R(2, [300, 100, 500, 300]), R(3, [500, 100, 700, 300]),
  R(4, [100, 300, 300, 500]), R(5, [300, 300, 500, 500]), R(6, [500, 300, 700, 500]),
  R(7, [100, 500, 300, 700]), R(8, [300, 500, 500, 700]), R(9, [500, 500, 700, 700]),
];
const g9adj = C.buildAdjacency(GRID9, 1024);
ok(g9adj[4].length === 4, '九宫格中心块邻居数 = 4（上下左右，不含对角）');
/* 包住全图的底板：即使 bbox 覆盖一切，也不能把配色压成"全部同色" */
const WITHHUB = [R(1, [0, 0, 1000, 1000], 'frame'), ...GRID9.map((r, i) => R(i + 2, r.bbox))];
const hubOut = C.colorize({ regions: WITHHUB, count: WITHHUB.length, schemeId: 'dunhuang', seed: 7, res: 1024 });
const hubColors = new Set(Object.values(hubOut.fills)).size;
ok(hubColors >= 3, '带底板的全图仍能用 ≥3 色（实际 ' + hubColors + '）');
ok(hubOut.conflicts === 0, '带底板时 0 同色相邻');

console.log('— G7 rasterizePaint 复用缓冲 —');
require(path.join(ROOT, 'js', 'region-fill.js'));
const RF = global.window.Badge.regionFill;
const res = 4;
const ids = new Int32Array(16);
ids[0] = 1; ids[1] = 1;
const region = { res, ids, count: 1, fit: null };
const first = RF.rasterizePaint(region, { 1: '#c0392b' });
ok(!!first && first.pixels[3] === 255, '首次填色：像素 alpha=255');
const buf = { pixels: first.pixels, res: first.res };
const cleared = RF.rasterizePaint(region, { 1: '#c0392b' }, buf);
ok(cleared.pixels === first.pixels, '复用缓冲：返回同一 Uint8Array');
const again = RF.rasterizePaint(region, { 1: '#22456e' }, buf);
ok(again.pixels[0] === 0x22 && again.pixels[1] === 0x45 && again.pixels[2] === 0x6e, '复用时写入新颜色（无旧色残留）');
ok(RF.rasterizePaint(region, {}, buf) === null, '无填色 → null');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
