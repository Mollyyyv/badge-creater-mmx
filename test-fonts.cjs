/*!
 * test-fonts.cjs — 字体注册表（js/fonts.js）无浏览器自测
 * 运行：node test-fonts.cjs
 */
'use strict';
const fs = require('fs'), path = require('path');
global.window = { Badge: {} };
(0, eval)(fs.readFileSync(path.join(__dirname, 'js', 'fonts.js'), 'utf8'));
const F = global.window.Badge.fonts;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };

ok(F && Array.isArray(F.defs), 'NS.fonts.defs 存在');
if (!F) { console.log(`\n通过 ${pass} 项，失败 ${fail} 项`); process.exit(1); }

const ids = F.defs.map(d => d.id);
ok(new Set(ids).size === ids.length, '字体 id 唯一');
ok(F.defs.every(d => d.label && d.stack && d.category && d.source), '每项有 label/stack/category/source');
ok(F.defs.every(d => ['中文书法与艺术', '中文印刷', '西文展示', '西文正文'].includes(d.category)), '分类合法');

const groups = F.groups();
ok(groups.length === 4, `4 个分组（实际 ${groups.length}）`);
ok(groups.every(g => g.items.length >= 3), '每组 ≥3 项');
const visible = groups.reduce((n, g) => n + g.items.length, 0);
ok(visible >= 20, `可见字体 ≥20 项（实际 ${visible}）`);

ok(F.byId('kai-system') && /KaiTi|STKaiti|楷体/.test(F.byId('kai-system').stack), '楷体系统栈');
ok(F.byId('li-system') && /LiSu|STLiti|隶书/.test(F.byId('li-system').stack), '隶书系统栈');
ok(F.byId('xing-system') && /Xingkai|行楷/.test(F.byId('xing-system').stack), '行楷系统栈');
ok(F.groups().every(g => g.items.every(d => d.source === 'system')), '未随包字体不进入下拉');

ok(F.stackOf('kai-system') === F.byId('kai-system').stack, 'stackOf 返回栈');
ok(F.stackOf('nope') === 'sans-serif', '未知 id 回退 sans-serif');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
