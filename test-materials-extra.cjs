/*!
 * test-materials-extra.cjs — 材质平面配色与槽位表契约（2026-12-03 方案 P0-1）
 *
 * 守护四件事：
 *   1. flat* 五个平面配色字段在 7 个质感材质上齐全且合法；
 *   2. SLOT_OF / KEYS / TOTAL_SLOTS 三方一致，且 7 个质感槽位不撞 INHERIT(7) / COLORIZE(8)；
 *   3. sanitize 对缺失 / 非法 flatStops 的规范化（排序 / clamp / 补默认）；
 *   4. LUT 打包把每个材质写进 SLOT_OF 指定的槽，且第 0/1 行既有字节不变。
 *
 * 运行：node test-materials-extra.cjs   （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs');
const path = require('path');

global.window = { Badge: {} };
for (const f of ['materials.js', 'regionize.js']) {
  (0, eval)(fs.readFileSync(path.join(__dirname, 'js', f), 'utf8'));
}
const M = global.window.Badge.materials;
const RZ = global.window.Badge.regionize;
if (!M) { console.error('FAIL: NS.materials 未导出'); process.exit(1); }
if (!RZ) { console.error('FAIL: NS.regionize 未导出'); process.exit(1); }

let pass = 0, fail = 0;
const ok = (c, msg) => { if (c) pass++; else { fail++; console.error('  ✗', msg); } };

/* ---------- 1. 七个质感材质 ---------- */
const SEVEN = ['copper', 'silver', 'gold', 'platinum', 'diamond', 'hologram', 'wood'];
ok(Array.isArray(M.KEYS), 'KEYS 是数组');
ok(M.KEYS.length === 7, `KEYS 有 7 项（实际 ${M.KEYS.length}: ${M.KEYS.join(',')}）`);
for (let i = 0; i < 6; i++) {
  ok(M.KEYS[i] === SEVEN[i], `KEYS[${i}] 保持既有顺序 = ${SEVEN[i]}（实际 ${M.KEYS[i]}）`);
}
ok(M.KEYS[6] === 'wood', `KEYS[6] 追加 wood（实际 ${M.KEYS[6]}）`);

/* ---------- 2. SLOT_OF / TOTAL_SLOTS ---------- */
ok(M.SLOT_OF && typeof M.SLOT_OF === 'object', 'SLOT_OF 已导出');
ok(M.TOTAL_SLOTS === 16, `TOTAL_SLOTS = 16（实际 ${M.TOTAL_SLOTS}）`);
const INHERIT = 7, COLORIZE = 8;
ok(RZ.LUT_INHERIT_SLOT === INHERIT, `INHERIT 槽仍为 ${INHERIT}`);
ok(RZ.LUT_COLORIZE_SLOT === COLORIZE, `COLORIZE 槽仍为 ${COLORIZE}`);
const SLOT_OF = M.SLOT_OF || {};
ok(SLOT_OF.wood === 9, `wood 槽 = 9（实际 ${SLOT_OF.wood}）`);
for (const k of SEVEN) {
  const s = SLOT_OF[k];
  ok(Number.isInteger(s) && s >= 1 && s <= 15, `SLOT_OF.${k} = ${s} 是 1..15 整数`);
  ok(s !== INHERIT, `SLOT_OF.${k} 不撞 INHERIT(${INHERIT})`);
  ok(s !== COLORIZE, `SLOT_OF.${k} 不撞 COLORIZE(${COLORIZE})`);
}
const slots = SEVEN.map(k => SLOT_OF[k]);
ok(new Set(slots).size === 7, `7 个材质槽位互不重复（实际 ${slots.join(',')}）`);

/* ---------- 3. flat* 字段 ---------- */
const FLAT = ['flatStops', 'flatSheen', 'flatAniso', 'flatEdgePx', 'flatGrain'];
for (const f of FLAT) ok(M.FIELDS.includes(f), `FIELDS 含 ${f}`);
for (const k of SEVEN) {
  const m = M.PRESETS[k];
  ok(!!m, `预设 ${k} 存在`);
  if (!m) continue;
  ok(Array.isArray(m.flatStops) && m.flatStops.length === 5, `${k}.flatStops 有 5 个色点（实际 ${m.flatStops && m.flatStops.length}）`);
  if (Array.isArray(m.flatStops)) {
    let sorted = true, inRange = true;
    for (let i = 0; i < m.flatStops.length; i++) {
      const st = m.flatStops[i];
      if (!st || typeof st.at !== 'number' || !(st.at >= 0 && st.at <= 1)) inRange = false;
      if (!st || !Array.isArray(st.rgb) || st.rgb.length !== 3) inRange = false;
      else if (!st.rgb.every(v => typeof v === 'number' && v >= 0 && v <= 1)) inRange = false;
      if (i > 0 && m.flatStops[i - 1].at >= st.at) sorted = false;
    }
    ok(sorted, `${k}.flatStops 的 at 严格升序`);
    ok(inRange, `${k}.flatStops 的 at 与 rgb 都在合法范围`);
  }
  const RG = M.RANGE;
  for (const f of FLAT) {
    if (f === 'flatStops') continue;
    const [lo, hi] = RG[f] || [NaN, NaN];
    ok(Number.isFinite(lo) && Number.isFinite(hi), `RANGE.${f} 已定义`);
    ok(typeof m[f] === 'number' && m[f] >= lo && m[f] <= hi, `${k}.${f} = ${m[f]} 在 [${lo}, ${hi}]`);
  }
}

/* ---------- 4. sanitize 规范化 ---------- */
const base = M.PRESETS.gold;
const s1 = M.sanitize({ baseColor: [10, 20, 30] });
ok(s1.flatStops.length === 2, `缺 flatStops 时补 2 个默认色点（实际 ${s1.flatStops.length}）`);
ok(s1.flatStops[0].at === 0 && s1.flatStops[1].at === 1, '默认色点 at = 0 / 1');
ok(JSON.stringify(s1.flatStops[0].rgb) === JSON.stringify(s1.flatStops[1].rgb), '默认色点由 baseColor 派生（两端同色）');
ok(Math.abs(s1.flatStops[0].rgb[0] - 10 / 255) < 1e-9, '默认色点 rgb 来自 baseColor/255');

const s2 = M.sanitize({ baseColor: [10, 20, 30], flatStops: [{ at: 0.8, rgb: [2, 0.5, -1] }, { at: 0.2, rgb: [0.1, 0.2, 0.3] }] });
ok(s2.flatStops[0].at === 0.2 && s2.flatStops[1].at === 0.8, '乱序的色点被排序');
ok(s2.flatStops[1].rgb[0] === 1 && s2.flatStops[1].rgb[1] === 0.5 && s2.flatStops[1].rgb[2] === 0, '越界 rgb 被 clamp 到 [0,1]');

const s3 = M.sanitize({ baseColor: [10, 20, 30], flatStops: [{ at: 5, rgb: [0.1, 0.1, 0.1] }] });
ok(s3.flatStops.length === 2, `单色点被补到 2 个（实际 ${s3.flatStops.length}）`);
ok(s3.flatStops.every(st => st.at >= 0 && st.at <= 1), 'at 越界被 clamp');

const s4 = M.sanitize({ baseColor: [10, 20, 30], flatSheen: 5, flatAniso: -1, flatGrain: 9, flatEdgePx: 1000 });
ok(s4.flatSheen === 1 && s4.flatAniso === 0 && s4.flatGrain === 1 && s4.flatEdgePx === 64, 'flat* 标量越界被 clamp');

const s5 = M.sanitize({ baseColor: [10, 20, 30], flatStops: 'garbage' });
ok(Array.isArray(s5.flatStops) && s5.flatStops.length === 2, '非数组 flatStops 回落默认');

/* ---------- 5. LUT 写入槽位 = SLOT_OF ---------- */
const live = M.sanitize(Object.assign({}, M.PRESETS.silver, { key: 'silver' }));
const out = RZ.regionLutPixels(null, live);
function slotBase(s) { return 256 * 4 + s * RZ.LUT_STRIDE * 4; }
for (const k of SEVEN) {
  const s = M.SLOT_OF[k], m = M.PRESETS[k], b = slotBase(s);
  ok(out.pixels[b] === m.baseColor[0] && out.pixels[b + 1] === m.baseColor[1] && out.pixels[b + 2] === m.baseColor[2],
    `槽 ${s}(${k}) baseColor 写入正确（实际 ${out.pixels[b]},${out.pixels[b + 1]},${out.pixels[b + 2]}）`);
}
/* 槽 0 与未被占用的槽保持 0 */
const used = new Set([...slots, INHERIT, COLORIZE]);
for (let s = 0; s <= 12; s++) {
  if (used.has(s)) continue;
  const b = slotBase(s);
  ok(out.pixels[b] === 0 && out.pixels[b + 3] === 0, `未占用槽 ${s} 保持 0（不被误写）`);
}

/* ---------- 6. UI 槽位来源（静态）：禁止按下标 +1 ---------- */
{
  const uiSrc = fs.readFileSync(path.join(__dirname, 'js', 'ui.js'), 'utf8');
  ok(!/o\.value\s*=\s*String\(\s*i\s*\+\s*1\s*\)/.test(uiSrc),
    'ui.js 不再用 i + 1 当作槽位（新增木制会错位到槽 7）');
  const slotOfUses = (uiSrc.match(/SLOT_OF/g) || []).length;
  ok(slotOfUses >= 3, `ui.js 至少 3 处改用 SLOT_OF（实际 ${slotOfUses}）`);
  /* 平涂槽号必须是常量 7，且与 INHERIT/COLORIZE 不同 */
  ok(INHERIT === 7 && COLORIZE === 8, '保留槽：平涂 7 / COLORIZE 8');
  ok(!SEVEN.some(k => SLOT_OF[k] === 7 || SLOT_OF[k] === 8), '没有质感材质占用平涂槽 7 或 COLORIZE 槽 8');
}

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
