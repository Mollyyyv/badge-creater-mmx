/*!
 * test-text-layout-rect.cjs — 框内排版（js/text-layout.js layoutInRect）无浏览器自测
 * 覆盖：多行换行、显式换行、水平/垂直对齐、字距、autoShrink、overflow、空内容。
 * 运行：node test-text-layout-rect.cjs    （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs'), path = require('path');
global.window = { Badge: {} };
(0, eval)(fs.readFileSync(path.join(__dirname, 'js', 'text-layout.js'), 'utf8'));
const T = global.window.Badge.textLayout;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };

/* 桩：中文 1em、ASCII 0.6em（与 text-layers 的估算同量级） */
const measure = (ch, px) => (ch.codePointAt(0) >= 0x2E80 ? 1 : 0.6) * px;
const B = 2048;
const box = (o) => Object.assign({
  rect: { x: 0.4, y: 0.44, w: 0.2, h: 0.12 },
  content: '', font: 'sans-serif', weight: 'bold', fontSize: 32,
  letterSpacing: 0, lineHeight: 1.2, align: 'left', valign: 'top',
  autoShrink: { on: true, minFontSize: 8 }, overflow: 'wrap',
}, o || {});

/* ---------- 1. 空内容 ---------- */
const empty = T.layoutInRect(box({ content: '' }), measure);
ok(empty.glyphs.length === 0 && empty.lines === 0, '空内容 → 0 字 / 0 行');
ok(empty.overflowed === false, '空内容不报溢出');

/* ---------- 2. 换行：0.2 UV = 409.6px，32px 中文每行 12 字 ---------- */
const r1 = T.layoutInRect(box({ content: '中'.repeat(30) }), measure);
ok(r1.lines === 3, `30 个 32px 中文 → 3 行（实际 ${r1.lines}）`);
ok(r1.glyphs.length === 30, '30 字全部保留');
ok(r1.glyphs.every(g => g.x >= 0 && g.x <= 1 && g.y >= 0 && g.y <= 1), '字形全部落在框内');
ok(r1.contentW <= box().rect.w * B + 1e-6, '行宽不超过框宽');

/* ---------- 3. 显式换行 ---------- */
const r2 = T.layoutInRect(box({ content: 'AB\nCD' }), measure);
ok(r2.lines === 2 && r2.glyphs.length === 4, '显式 \\n 产生 2 行 4 字');
ok(r2.glyphs[0].y < r2.glyphs[2].y, '第二行 y 更大');

/* ---------- 4. 水平对齐 ---------- */
const short = 'AB';
const l = T.layoutInRect(box({ content: short, align: 'left' }), measure);
const c = T.layoutInRect(box({ content: short, align: 'center' }), measure);
const rr = T.layoutInRect(box({ content: short, align: 'right' }), measure);
const firstX = r => r.glyphs[0].x;
ok(firstX(l) < firstX(c) && firstX(c) < firstX(rr), 'left < center < right 的首字 x');
ok(Math.abs(firstX(c) - 0.5) < 0.08, 'center 时首字靠近框中心');

/* ---------- 5. 垂直对齐 ---------- */
const vt = T.layoutInRect(box({ content: 'AB', valign: 'top' }), measure);
const vm = T.layoutInRect(box({ content: 'AB', valign: 'middle' }), measure);
const vb = T.layoutInRect(box({ content: 'AB', valign: 'bottom' }), measure);
ok(vt.glyphs[0].y < vm.glyphs[0].y && vm.glyphs[0].y < vb.glyphs[0].y,
  'top < middle < bottom 的首字 y');

/* ---------- 6. 字距 ---------- */
const s0 = T.layoutInRect(box({ content: 'ABC', letterSpacing: 0 }), measure);
const s1 = T.layoutInRect(box({ content: 'ABC', letterSpacing: 20 }), measure);
ok(s1.glyphs[1].x - s1.glyphs[0].x > s0.glyphs[1].x - s0.glyphs[0].x, '正字距拉开字距');

/* ---------- 7. autoShrink ---------- */
const tiny = box({
  rect: { x: 0.4, y: 0.4, w: 0.1, h: 0.03 },
  content: '中'.repeat(20), fontSize: 64,
  autoShrink: { on: true, minFontSize: 8 }, overflow: 'wrap',
});
const shr = T.layoutInRect(tiny, measure);
ok(shr.shrunkFontSize < 64, `autoShrink 缩小字号（实际 ${shr.shrunkFontSize}）`);
ok(shr.glyphs.every(g => g.y >= 0 && g.y <= 1), '缩小后字形仍在框内');
ok(shr.overflowed === true, 'autoShrink 触发 overflowed 标记');

/* ---------- 8. overflow=shrink：退化为单行 ---------- */
const one = box({ content: '中'.repeat(30), fontSize: 40, overflow: 'shrink' });
const os = T.layoutInRect(one, measure);
ok(os.lines === 1, `shrink 退化为单行（实际 ${os.lines}）`);
ok(os.shrunkFontSize < 40, 'shrink 缩字号');
ok(os.glyphs.every(g => g.x >= 0 && g.x <= 1), '单行字不越框');

/* ---------- 9. overflow=clip：只保留框内字 ---------- */
const many = box({ content: '中'.repeat(60), fontSize: 40, overflow: 'clip', autoShrink: { on: false } });
const cl = T.layoutInRect(many, measure);
ok(cl.glyphs.length < 60, 'clip 丢弃越界字');
ok(cl.glyphs.every(g => g.y >= 0 && g.y <= 1), 'clip 后全部在框内');

/* ---------- 10. fontSize 输出为「框宽比例」 ---------- */
const fs32 = T.layoutInRect(box({ content: 'A', fontSize: 32 }), measure);
ok(Math.abs(fs32.glyphs[0].fontSize - 32 / (B * 0.2)) < 1e-9,
  'fontSize = px@2048 / (2048*rect.w)，供框位图直接乘宽');

/* ---------- 11. 非法输入 ---------- */
const bad = T.layoutInRect({ rect: { w: 0, h: 0 }, content: null }, measure);
ok(bad && bad.glyphs.length === 0, '非法/空输入不崩');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
