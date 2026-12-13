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
  /* 框有内容才参与取景（2026-12-03：空框不再撑大包围盒，见 text-extent.boxHasContent） */
  content: '连续学习',
  rect: { x: 0.4, y: 0.44, w: 0.2, h: 0.12 },
}, over || {});
const layer = (boxes, over) => Object.assign({ id: 't1', type: 'text', visible: true, boxes }, over || {});

/* ---------- 1. contentExtent ---------- */
ok(E.contentExtent([]) === null, '空层 → null');
ok(E.contentExtent(null) === null, 'null 入参 → null');
ok(E.contentExtent([layer([])]) === null, '层无框 → null');

const r1 = E.contentExtent([layer([box()])]);
ok(nearRect(r1, { x0: 0.4, y0: 0.44, x1: 0.6, y1: 0.56 }), '单框（无旋转）→ AABB = rect（实际 ' + JSON.stringify(r1) + '）');

/* ---------- 1b. 空框不算内容（2026-12-03：空文本层不得撑大取景/导出相机） ---------- */
ok(E.boxHasContent({ content: '连续学习' }) === true, 'boxHasContent：有字 → true');
ok(E.boxHasContent({ content: '   ' }) === false, 'boxHasContent：纯空白 → false');
ok(E.boxHasContent({ content: '' }) === false, 'boxHasContent：空串 → false');
ok(E.boxHasContent({}) === false, 'boxHasContent：无 content 字段 → false');
ok(E.contentExtent([layer([box({ content: '' })])]) === null, '只有空框 → null（不参与取景）');
ok(E.contentExtent([layer([box({ content: '' }), box({ id: 'b2', content: '副标题' })])]) !== null,
  '空框 + 有字框 → 只按有字框取景');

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

/* ---------- 6. clampToDragBounds（2026-12-03：与图案层统一） ---------- */
ok(E.DRAG_LIMIT_PX2048 === 2048, 'DRAG_LIMIT_PX2048 = 2048（与 main.dragLayers 同源）');
ok(E.DRAG_LIMIT_UV === 1, 'DRAG_LIMIT_UV = 1（= 2048 / 2048）');
ok(typeof E.clampToDragBounds === 'function', 'clampToDragBounds 已导出');

const ctr = r => r.x + r.w / 2;
function cd(rect, rot, lim) {
  const r = { ...rect };
  E.clampToDragBounds(r, rot, lim);
  return r;
}
/* 中心在 (0.5, 0.5)：不动 */
const c1 = cd({ x: 0.4, y: 0.44, w: 0.2, h: 0.12 }, 0);
ok(near(c1.x, 0.4, 1e-12) && near(c1.y, 0.44, 1e-12), '中心 0.5 → 不动');
/* 中心 2.0 → 钳到 1.12（0.5 + TEXT_DRAG_LIMIT_UV 0.62）
 * 2026-12-07 v2：文本半幅从 1.0 收敛到 0.62，使文字始终落在 atlas 域（画布 0..1）内 */
const c2 = cd({ x: 1.9, y: 0.5, w: 0.2, h: 0.2 }, 0);
ok(near(ctr(c2), 1.12, 1e-9), `中心 2.0 → 1.12（实际 ${ctr(c2).toFixed(6)}）`);
/* 中心 -1.0 → 钳到 -0.12 */
const c3 = cd({ x: -1.1, y: 0.5, w: 0.2, h: 0.2 }, 0);
ok(near(ctr(c3), -0.12, 1e-9), `中心 -1.0 → -0.12（实际 ${ctr(c3).toFixed(6)}）`);
/* 旋转不影响位置边界：任意角度结果严格相等 */
const base = { x: 1.9, y: -0.9, w: 0.2, h: 0.3 };
const d0 = cd(base, 0), d17 = cd(base, 17), d45 = cd(base, 45), d90 = cd(base, 90), d133 = cd(base, 133);
ok(d0.x === d17.x && d0.x === d45.x && d0.x === d90.x && d0.x === d133.x &&
   d0.y === d17.y && d0.y === d45.y && d0.y === d90.y && d0.y === d133.y,
  '位移量与旋转角无关（0/17/45/90/133 严格相等）');
/* 超大框：中心仍在界内即可，不强制收缩 */
const big = cd({ x: -1.8, y: -1.8, w: 4, h: 4 }, 0);
ok(big.w === 4 && big.h === 4, '超大框宽高不被改动');
ok(near(ctr(big), 0.2, 1e-9), `超大框中心钳到 0.2（实际 ${ctr(big).toFixed(6)}）`);
/* 自定义 limitUv */
const c6 = cd({ x: 2.9, y: 0.5, w: 0.2, h: 0.2 }, 0, 0.5);
ok(near(ctr(c6), 1.0, 1e-9), 'limitUv = 0.5 时中心钳到 1.0');
/* 与图案层口径一致：main.dragLayers 是 ±2048px = ±1.0 UV */
ok(near(E.DRAG_LIMIT_PX2048 / 2048, E.DRAG_LIMIT_UV, 1e-12), 'DRAG_LIMIT_UV === DRAG_LIMIT_PX2048 / 2048');
/* 返回值就是入参对象（原地修改契约） */
const inPlace = { x: 5, y: 5, w: 0.2, h: 0.2 };
ok(E.clampToDragBounds(inPlace, 0) === inPlace, 'clampToDragBounds 原地修改并返回同一对象');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
