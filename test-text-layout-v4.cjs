/*!
 * test-text-layout-v4.cjs — 五种文本布局引擎（js/text-layout-v4.js）
 * 运行：node test-text-layout-v4.cjs
 */
'use strict';
const fs = require('fs'), path = require('path');
global.window = { Badge: {} };
(0, eval)(fs.readFileSync(path.join(__dirname, 'js', 'text-layout-v4.js'), 'utf8'));
const L = global.window.Badge.textLayoutV4;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };
if (!L) { console.error('FAIL: NS.textLayoutV4 未导出'); process.exit(1); }

const measure = (ch, px) => (ch.codePointAt(0) >= 0x2E80 ? px : px * 0.6);
const base = (over) => Object.assign({
  content: 'ABCD', fontSize: 64, font: 'sans-serif', weight: 'normal',
  letterSpacing: 0, lineHeight: 1.2, align: 'center', valign: 'middle',
  autoShrink: { on: false, minFontSize: 8 }, overflow: 'allow',
  rect: { x: 0.4, y: 0.4, w: 0.2, h: 0.12 }, fit: 'fixed', rotation: 0,
  layout: { kind: 'straight', flowAngle: 0, glyphSkew: 0, curvature: 0,
    orientation: 'out', radius: 0.35, startAngle: 0, direction: 'cw', spread: 'full' },
}, over || {});

/* ---------- 1. 直排 fixed ---------- */
let r = L.layoutText(base(), measure);
ok(r && Array.isArray(r.glyphs) && r.glyphs.length === 4, '直排返回 4 个字形');
ok(r.frame.w > 0 && r.frame.h > 0, '返回 frame');
ok(r.glyphs.every(g => g.angle === 0), '直排字形角度 0');
ok(r.glyphs[0].x < r.glyphs[3].x, '直排从左到右');

/* ---------- 2. 直排 fit=text：frame 包住字形 ---------- */
r = L.layoutText(base({ fit: 'text' }), measure);
ok(r.frame.w / 2048 < 0.4, `fit=text frame 宽按内容收缩（${r.frame.w}px）`);
ok(r.bounds.x >= 0 && r.bounds.y >= 0, 'bounds 从 0 开始');

/* ---------- 3. 斜排：走势角 + 字体倾斜 ---------- */
r = L.layoutText(base({ layout: { kind: 'diagonal', flowAngle: 30, glyphSkew: 12 } }), measure);
ok(r.glyphs.every(g => Math.abs(g.angle - 30 * Math.PI / 180) < 1e-6), '斜排字形随走势角旋转');
ok(r.glyphs.every(g => g.skew === 12), '斜排字体倾斜角写入字形');

/* ---------- 4. 上弧：朝外/朝内差 180° ---------- */
const archOut = L.layoutText(base({ layout: { kind: 'archUp', curvature: 60, orientation: 'out' } }), measure);
const archIn = L.layoutText(base({ layout: { kind: 'archUp', curvature: 60, orientation: 'in' } }), measure);
const a0 = archOut.glyphs[0].angle, b0 = archIn.glyphs[0].angle;
ok(Math.abs(Math.abs(a0 - b0) - Math.PI) < 1e-6 || Math.abs(Math.abs(a0 - b0) - Math.PI * 3) < 1e-6,
  `朝外/朝内角度差 180°（${a0} vs ${b0}）`);
ok(archOut.glyphs[0].y < archOut.glyphs[1].y || archOut.glyphs[0].y > archOut.glyphs[1].y, '上弧有明显高度差');
ok(archOut.frame.h > 0 && archOut.frame.w > 0, '上弧有 frame');

/* curvature=0 退化为直排 */
const flat = L.layoutText(base({ layout: { kind: 'archUp', curvature: 0, orientation: 'out' } }), measure);
ok(flat.glyphs.every(g => Math.abs(g.angle) < 1e-6), 'curvature=0 退化为直排');

/* ---------- 5. 整圈环字 ---------- */
const ring = L.layoutText(base({
  content: 'ABCD', layout: { kind: 'ring', radius: 0.4, startAngle: 0, direction: 'cw', orientation: 'out', spread: 'full' },
}), measure);
ok(ring.glyphs.length === 4, '环字返回 4 个字');
ok(ring.glyphs.every(g => Math.abs(g.angle) <= Math.PI * 2 + 1e-6), '环字角度范围合法');
const ys = ring.glyphs.map(g => g.y);
ok(Math.min(...ys) < ring.frame.h / 2, '环字上半圈存在');
ok(Math.max(...ys) > ring.frame.h / 2, '环字下半圈存在');
const ringIn = L.layoutText(base({
  content: 'ABCD', layout: { kind: 'ring', radius: 0.4, startAngle: 0, direction: 'cw', orientation: 'in', spread: 'full' },
}), measure);
ok(Math.abs(Math.abs(ring.glyphs[0].angle - ringIn.glyphs[0].angle) - Math.PI) < 1e-6, '环字朝外/朝内差 180°');
const ringCcw = L.layoutText(base({
  content: 'ABCD', layout: { kind: 'ring', radius: 0.4, startAngle: 0, direction: 'ccw', orientation: 'out', spread: 'full' },
}), measure);
ok(ring.glyphs[1].x > ring.glyphs[0].x && ringCcw.glyphs[1].x < ringCcw.glyphs[0].x, 'cw/ccw 方向相反');

/* ---------- 6. 未知 kind 回退 ---------- */
r = L.layoutText(base({ layout: { kind: 'nope' } }), measure);
ok(r && r.glyphs.length === 4, '未知 kind 回退直排');

/* ---------- 7. 字形伸缩 ---------- */
const st = L.layoutText(base({ stretchX: 2, stretchY: 1, layout: { kind: 'straight' } }), measure);
ok(st.glyphs.every(g => g.scaleX === 2 && g.scaleY === 1), 'stretch 写入 glyph.scaleX/Y');
ok(st.bounds.w > r.bounds.w * 1.5, '横向拉伸后包围盒变宽');
const stFixed = L.layoutText(base({ fit: 'fixed', stretchX: 2, stretchY: 1, layout: { kind: 'straight' } }), measure);
ok(stFixed.frame.w === base().rect.w * 2048, 'fixed 拉伸不改 frame');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
