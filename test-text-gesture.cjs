/*!
 * test-text-gesture.cjs — 文本框手势纯函数（js/text-gesture.js）
 * 覆盖：旋转增量不跳角 / 15° 吸附 / 自由缩放与 Shift 等比例 / 反向手柄。
 * 运行：node test-text-gesture.cjs
 */
'use strict';
const fs = require('fs'), path = require('path');
global.window = { Badge: {} };
(0, eval)(fs.readFileSync(path.join(__dirname, 'js', 'text-gesture.js'), 'utf8'));
const G = global.window.Badge.textGesture;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };
if (!G) { console.error('FAIL: NS.textGesture 未导出'); process.exit(1); }
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

/* ---------- 1. 角度基准：0=正上，顺时针为正 ---------- */
ok(near(G.angleOf(0, -10), 0), '正上方 = 0°');
ok(near(G.angleOf(10, 0), 90), '正右方 = 90°');
ok(near(G.angleOf(-10, 0), -90), '正左方 = -90°');

/* ---------- 2. 增量旋转：抓任意点首帧不跳 ---------- */
ok(near(G.rotationFromDrag(10, 0, 30), 40), '起点 0°→30°，rotation 10→40');
ok(near(G.rotationFromDrag(10, 20, 20), 10), '指针未动，rotation 不变');
ok(near(G.rotationFromDrag(170, 0, 30), -160), '跨 ±180 归一化');
ok(near(G.rotationFromDrag(0, 350, 10), 20), '跨 0/360 归一化（350→10 = +20）');

/* ---------- 3. 15° 吸附 ---------- */
ok(near(G.snapAngle(37, 15), 30), '37° → 30°');
ok(near(G.snapAngle(38, 15), 45), '38° → 45°');
ok(near(G.snapAngle(-8, 15), -15), '-8° → -15°');

/* ---------- 4. 自由缩放 ---------- */
const rect = { x: 0.2, y: 0.2, w: 0.2, h: 0.1 };
let r = G.resizeRect(rect, 'e', 0.05, 0, 0, false, 0.004);
ok(near(r.rect.w, 0.25) && near(r.rect.h, 0.1), 'e 手柄只加宽');
ok(near(r.rect.x, 0.2) && near(r.rect.y, 0.2), 'e 手柄左边固定');

r = G.resizeRect(rect, 'se', 0.05, 0.05, 0, false, 0.004);
ok(near(r.rect.w, 0.25) && near(r.rect.h, 0.15), 'se 自由缩放宽高独立');
ok(near(r.rect.x, 0.2) && near(r.rect.y, 0.2), 'se 左上角固定');

/* ---------- 5. Shift 等比例 ---------- */
r = G.resizeRect(rect, 'se', 0.1, 0, 0, true, 0.004);
ok(near(r.rect.w / r.rect.h, 2), 'Shift 保持宽高比 2:1');

/* ---------- 6. 反向手柄（nw）右下角固定 ---------- */
r = G.resizeRect(rect, 'nw', 0.05, 0.05, 0, false, 0.004);
ok(near(r.rect.x + r.rect.w, 0.4) && near(r.rect.y + r.rect.h, 0.3), 'nw 右下角固定');

/* ---------- 7. 旋转后的局部轴 ---------- */
r = G.resizeRect(rect, 'e', 0, 0.05, 90, false, 0.004);
ok(near(r.rect.h, 0.1) && near(r.rect.w, 0.25), '旋转 90° 后 e 手柄由屏幕 y 位移改宽');
r = G.resizeRect(rect, 'e', 0.05, 0, 90, false, 0.004);
ok(near(r.rect.w, 0.2), '旋转 90° 后屏幕 x 位移不改变局部宽');

/* ---------- 8. 最小尺寸 ---------- */
r = G.resizeRect(rect, 'e', -10, 0, 0, false, 0.004);
ok(near(r.rect.w, 0.004), '宽度钳制到最小');

/* ---------- 9. 布局手柄映射 ---------- */
ok(near(G.archCurvatureFromDrag(50, -120, 240), 100), '弧顶向上拖 120px → 弧度 100');
ok(near(G.archCurvatureFromDrag(50, 120, 240), 0), '弧顶向下拖 120px → 弧度 0');
ok(near(G.ringRadiusFromDrag(0.35, 100, 400), 0.35 + 0.125), '环半径向右拖增大');
ok(G.ringRadiusFromDrag(0.35, 1000, 400) === 0.49, '环半径上限 0.49');
ok(near(G.skewFromDrag(0, 100, 400), 22.5), '倾斜手柄映射');

/* ---------- 10. 组选旋转 ---------- */
const gb = G.groupBounds([{ x: 0.2, y: 0.2, w: 0.1, h: 0.1 }, { x: 0.5, y: 0.4, w: 0.1, h: 0.2 }]);
ok(near(gb.cx, 0.4) && near(gb.cy, 0.4), '组包围盒中心 = (0.4,0.4)');
const rr = G.rotateRectAround({ x: 0.2, y: 0.3, w: 0.2, h: 0.1 }, gb, 90);
ok(near(rr.x + rr.w / 2, 0.45) && near(rr.y + rr.h / 2, 0.3), '90° 组旋转后中心绕到 (0.45,0.3)');
ok(near(rr.w, 0.2) && near(rr.h, 0.1), '组旋转不改变框尺寸');

/* ---------- 11. 缩放计划：字号/拉伸 ---------- */
const uniform = G.scalePlan(1.5, 1.5, 64, 1, 1);
ok(uniform.fontSize === 96 && near(uniform.stretchX, 1) && near(uniform.stretchY, 1), '角 1.5× → 字号 96、无拉伸');
const wide = G.scalePlan(1.5, 1, 64, 1, 1);
ok(near(wide.fontSize, 64 * Math.sqrt(1.5)) && near(wide.stretchX, 1.5 / Math.sqrt(1.5)) && near(wide.stretchY, 1 / Math.sqrt(1.5)), '边 1.5× → 字号几何平均、x 拉伸');
ok(near((wide.fontSize / 64) * wide.stretchX, 1.5), '净字形 x = 框宽 1.5×');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
