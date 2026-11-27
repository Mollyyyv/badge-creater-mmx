/*!
 * test-text-extent.cjs — 文本画布域包围盒（js/text-extent.js）无浏览器自测
 * 覆盖：contentExtent / unionAll / overlaps / viewRect
 * 运行：node test-text-extent.cjs   （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs'), path = require('path');
global.window = { Badge: {} };
(0, eval)(fs.readFileSync(path.join(__dirname, 'js', 'text-extent.js'), 'utf8'));
const NS = global.window.Badge;
const E = NS && NS.textExtent;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
const nearRect = (r, e) => r && near(r.x0, e.x0) && near(r.y0, e.y0) && near(r.x1, e.x1) && near(r.y1, e.y1);

if (!E) { console.error('FAIL: NS.textExtent 未导出'); process.exit(1); }

const box = (over) => Object.assign({
  id: 'b1', z: 0, visible: true, rotation: 0,
  rect: { x: 0.4, y: 0.44, w: 0.2, h: 0.12 },
}, over || {});
const layer = (boxes, over) => Object.assign({ id: 't1', type: 'text', visible: true, boxes }, over || {});

/* ---------- 1. contentExtent ---------- */
ok(E.contentExtent([]) === null, '空层 → null');
ok(E.contentExtent(null) === null, 'null 入参 → null');
ok(E.contentExtent([layer([])]) === null, '层无框 → null');

const r1 = E.contentExtent([layer([box()])]);
ok(nearRect(r1, { x0: 0.4, y0: 0.44, x1: 0.6, y1: 0.56 }), '单框（无旋转）→ AABB = rect（实际 ' + JSON.stringify(r1) + '）');

/* 方形框旋转 45°：半边长 = (w+h)/2 × cos45 */
const sq = box({ rect: { x: 0.4, y: 0.4, w: 0.2, h: 0.2 }, rotation: 45 });
const r2 = E.contentExtent([layer([sq])]);
const half = (0.2 + 0.2) / 2 * Math.SQRT1_2;
ok(near(r2.x0, 0.5 - half, 1e-9) && near(r2.x1, 0.5 + half, 1e-9), '旋转 45° 方形框半边长 = (w+h)/2·cos45（' + r2.x0.toFixed(4) + '）');
ok(near(r2.y0, 0.5 - half, 1e-9) && near(r2.y1, 0.5 + half, 1e-9), '旋转 45° 纵向同理');

/* 旋转 90° 的非方形框：AABB 宽高互换 */
const r90 = E.contentExtent([layer([box({ rotation: 90 })])]);
ok(near(r90.x1 - r90.x0, 0.12, 1e-9) && near(r90.y1 - r90.y0, 0.2, 1e-9), '旋转 90° 后宽高互换');

/* 隐藏层 / 隐藏框 默认不参与，includeHidden 参与 */
ok(E.contentExtent([layer([box()], { visible: false })]) === null, '隐藏层默认不参与');
ok(E.contentExtent([layer([box({ visible: false })])]) === null, '隐藏框默认不参与');
ok(E.contentExtent([layer([box()], { visible: false })], { includeHidden: true }) !== null, 'includeHidden 隐藏层参与');
ok(E.contentExtent([layer([box({ visible: false })])], { includeHidden: true }) !== null, 'includeHidden 隐藏框参与');

/* pad 外扩 */
const rp = E.contentExtent([layer([box()])], { pad: 0.01 });
ok(near(rp.x0, 0.39, 1e-9) && near(rp.x1, 0.61, 1e-9) && near(rp.y0, 0.43, 1e-9) && near(rp.y1, 0.57, 1e-9), 'pad 四边外扩');

/* 零尺寸 rect 忽略 */
ok(E.contentExtent([layer([box({ rect: { x: 0.4, y: 0.4, w: 0, h: 0.1 } })])]) === null, '零宽 rect 忽略');

/* 负坐标（画布外）仍参与 —— 画布 0..1 是内容域，不是合法域 */
const rneg = E.contentExtent([layer([box({ rect: { x: -0.2, y: 0.4, w: 0.1, h: 0.1 } })])]);
ok(rneg && near(rneg.x0, -0.2, 1e-9), '画布外（负坐标）仍参与包围盒');

/* 多层多框并集 */
const rmulti = E.contentExtent([
  layer([box()]),
  layer([box({ id: 'b9', rect: { x: 0.0, y: 0.0, w: 0.05, h: 0.05 } })], { id: 't2' }),
]);
ok(nearRect(rmulti, { x0: 0, y0: 0, x1: 0.6, y1: 0.56 }), '多层多框并集');

/* ---------- 2. unionAll ---------- */
ok(E.unionAll([]) === null, 'unionAll([]) → null');
ok(E.unionAll([null, undefined]) === null, 'unionAll 丢弃 null');
ok(nearRect(E.unionAll([{ x0: 0.1, y0: 0.1, x1: 0.2, y1: 0.2 }, null, { x0: 0.3, y0: 0, x1: 0.4, y1: 0.1 }]),
  { x0: 0.1, y0: 0, x1: 0.4, y1: 0.2 }), 'unionAll 并集');

/* ---------- 3. overlaps ---------- */
const A = { x0: 0, y0: 0, x1: 1, y1: 1 };
ok(E.overlaps(A, { x0: 2, y0: 2, x1: 3, y1: 3 }) === false, '相离 → false');
ok(E.overlaps(A, { x0: 1, y0: 0, x1: 2, y1: 1 }) === true, '相接（共边）→ true');
ok(E.overlaps(A, { x0: 0.5, y0: 0.5, x1: 1.5, y1: 1.5 }) === true, '相交 → true');
ok(E.overlaps(A, { x0: 1.05, y0: 0, x1: 2, y1: 1 }) === false, '间隔 0.05 → false');
ok(E.overlaps(A, { x0: 1.05, y0: 0, x1: 2, y1: 1 }, 0.1) === true, 'eps=0.1 时并入 → true');
ok(E.overlaps(A, null) === false && E.overlaps(null, A) === false, 'null 入参 → false');

/* ---------- 4. viewRect（与片元 badgeUv = (uv − off)/scale 同式） ---------- */
const v1 = E.viewRect([2, 2], [0.25, 0.25]);
ok(nearRect(v1, { x0: -0.125, y0: -0.125, x1: 0.375, y1: 0.375 }), 'viewRect scale=2/offset=0.25（实际 ' + JSON.stringify(v1) + '）');
const v2 = E.viewRect([1, 1], [0, 0]);
ok(nearRect(v2, { x0: 0, y0: 0, x1: 1, y1: 1 }), 'viewRect 默认 → 0..1');
const v3 = E.viewRect([0.5, 0.5], [-0.5, -0.25]);
ok(nearRect(v3, { x0: 1, y0: 0.5, x1: 3, y1: 2.5 }), 'viewRect 缩放 0.5、偏移负 → 视口覆盖更大画布域');
/* scale 为 0 时不得除零 */
const v4 = E.viewRect([0, 0], [0.5, 0.5]);
ok(Number.isFinite(v4.x0) && Number.isFinite(v4.x1), 'viewRect scale=0 不产生 NaN');

/* ---------- 5. 常量 ---------- */
ok(E.DEFAULTS && E.DEFAULTS.maxAreaRatio === 4, 'DEFAULTS.maxAreaRatio = 4（Q7）');
ok(E.DEFAULTS && E.DEFAULTS.pad === 0, 'DEFAULTS.pad = 0');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
