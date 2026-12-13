/*!
 * test-materials-library.cjs — 系统内置素材库一致性测试（P0-5）
 *
 * 守护三件事：
 *   1. materials/manifest.json 契约合法（version=1、stats 自洽）；
 *   2. manifest 条目 ↔ 磁盘 SVG 一一对应、ID 唯一且 ASCII、SVG 合法（<svg> + viewBox + paths>0）；
 *   3. 类别 order 连续 1..10、count 与材料数一致。
 *
 * 运行：node test-materials-library.cjs   （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname);
const MANIFEST = path.join(ROOT, 'materials', 'manifest.json');
const MAT_DIR = path.join(ROOT, 'materials');

let pass = 0, fail = 0;
const ok = (c, msg) => { if (c) pass++; else { fail++; console.error('  ✗', msg); } };

/* ---------- 读清单 ---------- */
let manifest = null;
try {
  manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
} catch (e) {
  console.error('FAIL: 无法读取/解析 materials/manifest.json：' + e.message);
  process.exit(1);
}

/* ---------- 1. 契约 ---------- */
ok(manifest.version === 1, `version === 1（实际 ${manifest.version}）`);
ok(Array.isArray(manifest.categories) && manifest.categories.length === 10, `categories 为 10 项（实际 ${manifest.categories && manifest.categories.length}）`);
ok(manifest.stats && typeof manifest.stats.total === 'number', 'stats.total 存在');

/* ---------- 2. 磁盘 SVG 清单 ---------- */
function walkSvg(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walkSvg(full));
    else if (e.name.toLowerCase().endsWith('.svg')) out.push(path.relative(ROOT, full).split(path.sep).join('/'));
  }
  return out;
}
const diskSvgs = walkSvg(MAT_DIR);
ok(diskSvgs.length === manifest.stats.total, `磁盘 SVG 数 === stats.total（${diskSvgs.length} vs ${manifest.stats.total}）`);

/* ---------- 3. 逐条目校验 ---------- */
const seenIds = new Set();
const seenSvgs = new Set();
const seenNames = new Set();
let total = 0, totalBytes = 0;
let allViewBox = true, allPaths = true, allAsciiId = true, allUnique = true;

for (const cat of manifest.categories) {
  total += cat.materials.length;
  ok(cat.materials.length === cat.count, `类别 ${cat.id} count 与实际材料数一致（${cat.count}）`);
  for (const m of cat.materials) {
    totalBytes += m.bytes;
    if (seenIds.has(m.id)) allUnique = false;
    seenIds.add(m.id);
    if (seenSvgs.has(m.svg)) allUnique = false;
    seenSvgs.add(m.svg);
    if (seenNames.has(cat.id + '|' + m.name)) allUnique = false;
    seenNames.add(cat.id + '|' + m.name);
    if (!/^[a-z0-9-]+$/.test(m.id)) allAsciiId = false;
    if (m.paths <= 0) allPaths = false;

    const file = path.join(ROOT, m.svg);
    if (!fs.existsSync(file)) { fail++; console.error('  ✗ 文件缺失：', m.svg); continue; }
    const text = fs.readFileSync(file, 'utf8');
    if (!text.includes('<svg')) { fail++; console.error('  ✗ 非 SVG：', m.svg); continue; }
    if (!/viewBox\s*=/.test(text)) allViewBox = false;
    if (m.category !== cat.id) { fail++; console.error('  ✗ category 不匹配：', m.id); }
  }
}
ok(allUnique, 'id / svg / name（类内）全部唯一');
ok(allAsciiId, '所有 id 为 ASCII [a-z0-9-]');
ok(allPaths, '所有材料 paths > 0');
ok(allViewBox, '所有 SVG 含 viewBox');
ok(total === manifest.stats.total, `材料总数 === stats.total（${total}）`);
ok(Math.abs(totalBytes - manifest.stats.totalBytes) < manifest.stats.total * 2, `totalBytes 与逐条求和一致（差 ${Math.abs(totalBytes - manifest.stats.totalBytes)}B）`);

/* ---------- 4. 类别 order 连续 ---------- */
const orders = manifest.categories.map(c => c.order).sort((a, b) => a - b);
ok(JSON.stringify(orders) === JSON.stringify([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), `类别 order 连续 1..10（实际 ${orders.join(',')}）`);

/* ---------- 汇总 ---------- */
console.log(`[test-materials-library] pass=${pass} fail=${fail} total=${total} svg=${diskSvgs.length}`);
if (fail > 0) { console.error('FAIL: ' + fail + ' 项未通过'); process.exit(1); }
console.log('OK: 素材库一致性全部通过');
process.exit(0);
