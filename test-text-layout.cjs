/*!
 * test-text-layout.cjs — 文本布字引擎（js/text-layout.js）无浏览器自测
 * 覆盖：路径采样与弧长参数化（arc / line / bezier / sampleAt）、
 *       layoutOnPath 的 distribution / orientation / overflow / autoShrink。
 * 运行：node test-text-layout.cjs    （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs'), path = require('path');
global.window = { Badge: {} };
(0, eval)(fs.readFileSync(path.join(__dirname, 'js', 'text-layout.js'), 'utf8'));
const T = global.window.Badge.textLayout;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };

/* ---------- 1. 路径采样 ---------- */
const arc = T.arcPath(0.4, 90, 270, 64);
ok(arc.length === 64, 'arc 采样数 = 64');
ok(Math.abs(arc[arc.length - 1].s - Math.PI * 0.4) < 1e-3, '半圆弧长 = π·R');
/* 角度约定：0° = 正上方，增大 = 顺时针（屏幕 y 向下） */
ok(Math.abs(arc[0].x - 0.9) < 1e-9 && Math.abs(arc[0].y - 0.5) < 1e-9, '90° 在正右');
const full = T.arcPath(0.4, 0, 360, 65);
ok(Math.abs(full[0].x - 0.5) < 1e-9 && Math.abs(full[0].y - 0.1) < 1e-9, '0° 在正上');
ok(Math.abs(full[16].x - 0.9) < 1e-9 && Math.abs(full[16].y - 0.5) < 1e-9, '顺时针：90° 在正右');
ok(Math.abs(full[32].y - 0.9) < 1e-9, '顺时针：180° 在正下');
ok(Math.abs(full[64].s - 2 * Math.PI * 0.4) < 1e-9, '整圈弧长 = 2π·R');
ok(Math.abs(T.arcPath(0.4, -90, 90, 2)[0].x - 0.1) < 1e-9, '-90° 在正左');

const line = T.linePath(0, 0, 0.2, 0, 10);
ok(Math.abs(line[line.length - 1].s - 0.2) < 1e-6, '直线弧长 = 0.2');

const bez = T.bezierPath([[0, 0], [0, 0.3], [0.3, 0.3], [0.3, 0]], 128);
ok(bez.length === 128, 'curves 采样数 = 128');
ok(Math.abs(bez[0].x) < 1e-9 && Math.abs(bez[0].y) < 1e-9, 'bezier 起点 = P0');
ok(Math.abs(bez[bez.length - 1].x - 0.3) < 1e-9, 'bezier 终点 = P3');

const mid = T.sampleAt(line, 0.1);
ok(mid && Math.abs(mid.x - 0.1) < 1e-6, 'sampleAt 取中点');

/* ---------- 2. 布字（验收 3/4） ---------- */
const measure = (str) => str.length * 0.06;
const base = {
  font: 'sans-serif', fontSize: 0.06, letterSpacing: 0, autoFlip: true, measure,
  autoShrink: { on: false, minFontSize: 0.02 }, lineHeight: 1.2,
};
const p = T.arcPath(0.4, -90, 90, 128);

const ea = T.layoutOnPath(p, 'ABCD', { ...base, distribution: 'evenAngle', orientation: 'faceCenter' });
const ar = T.layoutOnPath(p, 'ABCD', { ...base, distribution: 'evenArc', orientation: 'faceCenter' });
const jf = T.layoutOnPath(p, 'ABCD', { ...base, distribution: 'justify', orientation: 'faceCenter' });
ok(ea.glyphs.length === 4 && ar.glyphs.length === 4 && jf.glyphs.length === 4, '三种 distribution 都产出 4 字');
ok(Math.abs(ea.glyphs[0].s - ar.glyphs[0].s) > 1e-4 || Math.abs(ea.glyphs[0].x - ar.glyphs[0].x) > 1e-4,
  'evenAngle 与 evenArc 首字位置不同');
ok(Math.abs(jf.glyphs[0].s - 0) < 1e-3 && Math.abs(jf.glyphs[3].s - p[p.length - 1].s) < 1e-3,
  'justify 首尾贴合区间两端');

const fc = T.layoutOnPath(p, 'AB', { ...base, distribution: 'evenArc', orientation: 'faceCenter' });
const fo = T.layoutOnPath(p, 'AB', { ...base, distribution: 'evenArc', orientation: 'faceOut' });
const tg = T.layoutOnPath(p, 'AB', { ...base, distribution: 'evenArc', orientation: 'tangent' });
const diff = ((fo.glyphs[0].angle - fc.glyphs[0].angle) % (2 * Math.PI) + 3 * Math.PI) % (2 * Math.PI) - Math.PI;
ok(Math.abs(diff) < 1e-6, 'faceOut 与 faceCenter 差 180°');
ok(Math.abs(tg.glyphs[0].angle - fc.glyphs[0].angle) > 1e-3, 'tangent 与 faceCenter 角度不同');

/* ---------- 3. overflow / autoShrink / 边界 ---------- */
const long = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const shr = T.layoutOnPath(p, long, { ...base, distribution: 'evenArc', overflow: 'shrink' });
ok(shr.shrunkFontSize < base.fontSize, 'shrink 缩小字号');
ok(shr.glyphs.length === long.length, 'shrink 保留全部字');
const allow = T.layoutOnPath(p, long, { ...base, distribution: 'evenArc', overflow: 'allow' });
ok(allow.shrunkFontSize === base.fontSize && allow.overflowed === false, 'allow 不缩放、不报溢出');
const minFs = 0.02;
const clipped = T.layoutOnPath(T.linePath(0, 0.5, 0.2, 0.5, 16), long, {
  ...base, fontSize: 0.1, measure: () => 0.1, distribution: 'evenArc', overflow: 'shrink',
  autoShrink: { on: true, minFontSize: minFs },
});
ok(clipped.shrunkFontSize >= minFs - 1e-9, 'autoShrink 不小于最小字号');
ok(clipped.glyphs.length > 0 && clipped.glyphs.length < long.length, '受最小字号限制时部分字被裁掉');
const empty = T.layoutOnPath(p, '', { ...base });
ok(empty.glyphs.length === 0 && empty.overflowed === false, '空文本返回空 glyphs');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
