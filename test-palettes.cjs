'use strict';
/*!
 * test-palettes.cjs — 20 套配色方案 + 配色角色（2026-12-01 方案 01 册）
 *
 * 覆盖：数量/结构、角色完备、唯一色值、顺序与名称、byRole/colorList、迁移表、normalizeId
 * 运行：node test-palettes.cjs    （退出码 0 = 全绿）
 */
const fs = require('fs');
const path = require('path');

global.window = { Badge: {} };
const src = fs.readFileSync(path.join(__dirname, 'js', 'palettes.js'), 'utf8');
(0, eval)(src);

const P = global.window.Badge.palettes;
if (!P) { console.error('FAIL: NS.palettes 未导出'); process.exit(1); }

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; } else { fail++; console.error('  ✗', msg); } }

const HEX = /^#[0-9a-f]{6}$/;
const ROLES = ['ground', 'hint', 'accent', 'structure', 'decor', 'ink'];

/* ---------- 1. 数量与结构 ---------- */
ok(P.SCHEMES.length === 20, '方案数 = 20，实际 ' + P.SCHEMES.length);
for (const s of P.SCHEMES) {
  ok(Array.isArray(s.colors) && s.colors.length === 8, `${s.name} 有 8 色，实际 ${s.colors && s.colors.length}`);
  ok(typeof s.id === 'string' && s.id.length > 0, `${s.id} 有 id`);
  ok(typeof s.name === 'string' && s.name.length > 0, `${s.id} 有名称`);
  ok(typeof s.tag === 'string', `${s.id} 有 tag`);
  ok(s.colors.every(c => HEX.test(c.hex)), `${s.name} 色值全为小写 #rrggbb`);
  ok(s.colors.every(c => typeof c.name === 'string' && c.name.length > 0), `${s.name} 每色有中文名`);
  ok(s.colors.every(c => ROLES.indexOf(c.role) >= 0), `${s.name} 每色角色合法`);
}

/* ---------- 2. 角色完备：每套 ink=1 / ground=1 / accent>=2 ---------- */
for (const s of P.SCHEMES) {
  const cnt = {};
  for (const c of s.colors) cnt[c.role] = (cnt[c.role] || 0) + 1;
  ok(cnt.ink === 1, `${s.name} 恰有 1 个 ink（实际 ${cnt.ink || 0}）`);
  ok(cnt.ground === 1, `${s.name} 恰有 1 个 ground（实际 ${cnt.ground || 0}）`);
  ok((cnt.accent || 0) >= 2, `${s.name} 至少 2 个 accent（实际 ${cnt.accent || 0}）`);
}

/* ---------- 3. 唯一色值 = 159（#a3b899 同时出现在马格里布与北欧） ---------- */
const uniq = new Set(P.SCHEMES.flatMap(s => s.colors.map(c => c.hex)));
ok(uniq.size === 159, '唯一色值 = 159，实际 ' + uniq.size);
ok(P.SCHEMES.some(s => s.id === 'maghreb') && P.SCHEMES.some(s => s.id === 'nordic'), '马格里布与北欧均存在');

/* ---------- 4. 顺序与名称（逐字等于用户给定，以 01 分册 §3 为准） ---------- */
const NAMES = P.SCHEMES.map(s => s.name);
const EXPECT = ['敦煌壁画', '莫兰迪', '梵高后印象', '包豪斯/蒙德里安', '马卡龙',
  '哥特浪漫暮色', '浮世绘', '克莱因蓝', '新艺术', '北非马格里布土陶',
  '赛博朋克霓虹', '宋代青绿山水', '洛可可', '柯达金胶卷', '野兽派',
  '印象派塞纳河畔', '玛雅古文明壁画', '北欧极简', '巴洛克暗金油画', '新古典主义'];
ok(JSON.stringify(NAMES) === JSON.stringify(EXPECT), '20 套名称与顺序逐字正确');
ok(P.SCHEMES[0].id === 'dunhuang' && P.SCHEMES[19].id === 'neoclassic', '首套敦煌、末套新古典');

/* ---------- 5. 查询 API ---------- */
for (const s of P.SCHEMES) {
  ok(P.byId(s.id) === s, `byId(${s.id}) 返回自身`);
  ok(P.colorList(s.id).length === 8, `colorList(${s.id}) 返回 8 个 hex`);
  ok(P.colorList(s.id).every(h => HEX.test(h)), `colorList(${s.id}) 全是合法 hex`);
  const ink = P.byRole(s.id, 'ink');
  ok(ink.length === 1 && HEX.test(ink[0]), `byRole(${s.id},'ink') 返回 1 个`);
  ok(P.byRole(s.id, 'ground').length === 1, `byRole(${s.id},'ground') 返回 1 个`);
}
ok(P.byId('nope') == null, 'byId 未知 id 返回 null');
ok(P.colorList('nope') == null, 'colorList 未知 id 返回 null');
ok(JSON.stringify(P.byRole('nope', 'ink')) === '[]', 'byRole 未知 id 返回空数组');
ok(JSON.stringify(P.ALL_ROLES) === JSON.stringify(ROLES), 'ALL_ROLES 顺序正确');
ok(P.ROLE_LABELS && P.ROLE_LABELS.ground === '底色', 'ROLE_LABELS 有中文名');

/* ---------- 6. 旧 id 迁移 ---------- */
ok(P.SCHEME_ID_MIGRATION.china === 'dunhuang', 'china → dunhuang');
ok(P.SCHEME_ID_MIGRATION.metal === 'neoclassic', 'metal → neoclassic');
ok(P.normalizeId('china') === 'dunhuang', 'normalizeId(china) = dunhuang');
ok(P.normalizeId('metal') === 'neoclassic', 'normalizeId(metal) = neoclassic');
ok(P.normalizeId('dunhuang') === 'dunhuang', 'normalizeId 对已知 id 原样返回');
ok(P.normalizeId('cyberpunk') === 'cyberpunk', '三期保留的 id 不变（cyberpunk）');
ok(P.normalizeId('不存在') === 'dunhuang', '未知 id 回落首套');

/* ---------- 7. 色值不得在别处硬编码（防止两套真源） ---------- */
const paletteSrc = fs.readFileSync(path.join(__dirname, 'js', 'palettes.js'), 'utf8');
const colorizeSrc = fs.readFileSync(path.join(__dirname, 'js', 'colorize.js'), 'utf8');
const p2 = P.SCHEMES[2].colors[3].hex;
ok(paletteSrc.indexOf(p2) >= 0, '色值出现在 palettes.js');
ok(colorizeSrc.indexOf(p2) < 0, 'colorize.js 不含硬编码色值');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
