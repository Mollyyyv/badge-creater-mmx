/*!
 * test-text-autofit.cjs — 文本图层契约 v2：默认值 / v1→v2 迁移 / 字段 clamp / 预设几何不越界
 * 覆盖总册 §3.2 约束表、§3.3 迁移表，以及分册 01 §2 的「预设路径必须落在画布内」。
 * 运行：node test-text-autofit.cjs    （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs'), path = require('path');

/* Canvas2D 桩：本测试只调 buildPath / 契约函数，不真正烘焙，但 text-bake 顶层不碰 canvas，
 * 这里仍提供最小 document 以免后续误用 */
global.window = { Badge: {} };
global.document = {
  createElement() {
    const c = { width: 0, height: 0 };
    c.getContext = () => ({
      save() {}, restore() {}, translate() {}, rotate() {}, clearRect() {},
      measureText: s => ({ width: s.length * 0.05 }),
      strokeText() {}, fillText() {}, createLinearGradient: () => ({ addColorStop() {} }),
      getImageData: () => ({ data: new Uint8ClampedArray(4) }),
    });
    return c;
  },
};
for (const f of ['text-layout', 'text-layers', 'text-bake']) {
  (0, eval)(fs.readFileSync(path.join(__dirname, 'js', f + '.js'), 'utf8'));
}
const NS = global.window.Badge;
const L = NS.textLayers;
const T = NS.textBake;

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };

/* ---------- 1. 默认层符合契约 v3 ---------- */
const d = L.defaultLayer('t1');
ok(d._v === 3, `默认层带 _v=3（实际 ${d._v}）`);
ok(d.arcRadius === 0.33, `默认 arcRadius=0.33（实际 ${d.arcRadius}）`);
ok(d.anchor && d.anchor.mode === 'center', `默认锚点为 center（实际 ${d.anchor && d.anchor.mode}）`);
ok(d.heightOffset === 0.2, `默认 heightOffset=0.2 归一化（实际 ${d.heightOffset}）`);

/* ---------- 2. v1 → v3 迁移 ---------- */
const v1 = JSON.parse(JSON.stringify(d));
delete v1._v;
delete v1.arcRadius;
v1.layoutMode = 'arc';
v1.anchor = { mode: 'polar', radius: 0.42, angleDeg: 0 };
v1.heightOffset = 0.06;
const mig = L.deserialize([v1])[0];
ok(mig._v === 3, '迁移后 _v=3（v1→v2→v3）');
ok(mig.anchor.mode === 'center', `弧排 v1 的锚点迁移为 center（实际 ${mig.anchor.mode}）`);
ok(Math.abs(mig.arcRadius - 0.42) < 1e-9, `arcRadius 继承旧 anchor.radius（实际 ${mig.arcRadius}）`);
ok(Math.abs(mig.heightOffset - 0.2) < 1e-9, `heightOffset 0.06 → 归一化 0.2（实际 ${mig.heightOffset}）`);

/* 非弧排的 v1 层不动锚点，只补默认弧半径 */
const v1Straight = JSON.parse(JSON.stringify(d));
delete v1Straight._v; delete v1Straight.arcRadius;
v1Straight.layoutMode = 'straight';
v1Straight.anchor = { mode: 'percent', x: 0.3, y: 0.7 };
const migS = L.deserialize([v1Straight])[0];
ok(migS.anchor.mode === 'percent' && migS.anchor.x === 0.3, '直排 v1 锚点保持原样');
ok(migS.arcRadius === 0.33, '直排 v1 补默认 arcRadius=0.33');

/* 幂等：迁移两次结果相同（用 v1 原始对象再走一次） */
const once = JSON.stringify(L.deserialize([v1]));
const twice = JSON.stringify(L.deserialize(L.deserialize([v1])));
ok(once === twice, '迁移幂等（二次迁移不改变结果）');

/* ---------- 3. 字段 clamp（总册 §3.2） ---------- */
const bad = JSON.parse(JSON.stringify(d));
bad.fontSize = 9999;
bad.letterSpacing = 999;
bad.rotation = 270;
bad.arcRadius = 9;
bad.heightOffset = 5;
bad.stroke = { width: 999, color: '#000000' };
bad.startAngle = -720;
bad.endAngle = 720;
bad.autoShrink = { on: true, minFontSize: 500 };
bad.content = 'x'.repeat(300);
const c2 = L.deserialize([bad])[0];
ok(c2.fontSize === 400, `fontSize clamp 到 400（实际 ${c2.fontSize}）`);
ok(c2.letterSpacing === 60, `letterSpacing clamp 到 60（实际 ${c2.letterSpacing}）`);
ok(c2.rotation === -90, `rotation 270 归一化到 -90（实际 ${c2.rotation}）`);
ok(Math.abs(c2.arcRadius - 0.48) < 1e-9, `arcRadius clamp 到 0.48（实际 ${c2.arcRadius}）`);
ok(c2.heightOffset === 1, `heightOffset clamp 到 1（实际 ${c2.heightOffset}）`);
ok(c2.stroke.width === 24, `stroke.width clamp 到 24（实际 ${c2.stroke.width}）`);
ok(c2.autoShrink.minFontSize <= c2.fontSize, 'autoShrink.minFontSize 不得大于 fontSize');
ok(Array.from(c2.content).length === 200, `content 截断到 200 码点（实际 ${Array.from(c2.content).length}）`);

/* 下界 */
const low = JSON.parse(JSON.stringify(d));
low.fontSize = 1;
low.letterSpacing = -999;
low.arcRadius = 0;
low.stroke = { width: -5, color: '#000000' };
const c3 = L.deserialize([low])[0];
ok(c3.fontSize === 8, `fontSize clamp 到 8（实际 ${c3.fontSize}）`);
ok(c3.letterSpacing === -20, `letterSpacing clamp 到 -20（实际 ${c3.letterSpacing}）`);
ok(Math.abs(c3.arcRadius - 0.15) < 1e-9, `arcRadius clamp 到 0.15（实际 ${c3.arcRadius}）`);
ok(c3.stroke.width === 0, `stroke.width clamp 到 0（实际 ${c3.stroke.width}）`);

/* ---------- 4. 预设几何：路径必须落在画布内 ---------- */
const presets = L.createPresets();
ok(presets.length >= 5, '至少 5 个预设');
let off = 0, checkedPts = 0;
for (const p of presets) {
  const pts = T.buildPath(p);
  ok(pts.length > 0, `预设「${p.name}」路径非空`);
  for (const pt of pts) {
    checkedPts++;
    if (pt.x < 0.02 || pt.x > 0.98 || pt.y < 0.02 || pt.y > 0.98) off++;
  }
}
ok(off === 0, `全部预设路径点都在 [0.02,0.98]（检查 ${checkedPts} 点，越界 ${off}）`);

/* ---------- 4b. 弧半径必须取自 arcRadius，而不是 anchor.radius ---------- */
const probe1 = L.defaultLayer('probe1');
probe1.layoutMode = 'arc';
probe1.arcRadius = 0.2;
probe1.startAngle = 0; probe1.endAngle = 0;   // 退化为单点：正上方
const p1 = T.buildPath(probe1)[0];
ok(Math.abs(p1.x - 0.5) < 1e-9 && Math.abs(p1.y - 0.3) < 1e-9,
  `弧半径取自 arcRadius=0.2 → 顶点 (0.5,0.3)（实际 ${p1.x.toFixed(3)},${p1.y.toFixed(3)}）`);

const probe2 = L.defaultLayer('probe2');
probe2.layoutMode = 'arc';
probe2.arcRadius = 0.45;
probe2.startAngle = 0; probe2.endAngle = 0;
const p2 = T.buildPath(probe2)[0];
ok(Math.abs(p2.y - 0.05) < 1e-9, `arcRadius=0.45 → 顶点 (0.5,0.05)（实际 ${p2.y.toFixed(3)}）`);

/* polar 锚点只移动排版中心，不再影响弧半径 */
const probe3 = L.defaultLayer('probe3');
probe3.layoutMode = 'arc';
probe3.arcRadius = 0.2;
probe3.startAngle = 0; probe3.endAngle = 0;
probe3.anchor = { mode: 'percent', x: 0.3, y: 0.6 };
const p3 = T.buildPath(probe3)[0];
ok(Math.abs(p3.x - 0.3) < 1e-9 && Math.abs(p3.y - 0.4) < 1e-9,
  `排版中心移到 (0.3,0.6) → 顶点 (0.3,0.4)（实际 ${p3.x.toFixed(3)},${p3.y.toFixed(3)}）`);

/* ---------- 5. 预设角度符合「0°=正上、顺时针」 ---------- */
const byName = n => presets.find(p => p.name.indexOf(n) >= 0);
const top = byName('上弧');
const topPts = T.buildPath(top);
ok(topPts[0].x < 0.5 && topPts[0].y < 0.5, `上弧预设首点应在左上（实际 ${topPts[0].x.toFixed(3)},${topPts[0].y.toFixed(3)}）`);
ok(topPts[topPts.length - 1].x > 0.5, '上弧预设末点应在右上');
const mid = topPts[Math.floor(topPts.length / 2)];
/* 256 采样点，中点索引未必正好落在 0°：给 1% UV 容差 */
ok(mid.y < 0.5 && Math.abs(mid.x - 0.5) < 0.01, `上弧中点在正上方（实际 ${mid.x.toFixed(3)},${mid.y.toFixed(3)}）`);

const lower = byName('下弧');
/* buildPath 是旧弧排路径的回归测试；v4 下弧走 text-layout-v4 */
lower.layoutMode = 'arc';
lower.startAngle = 120; lower.endAngle = 240;
const lowPts = T.buildPath(lower);
const lowMid = lowPts[Math.floor(lowPts.length / 2)];
ok(lowMid.y > 0.5 && Math.abs(lowMid.x - 0.5) < 0.01, `下弧中点在正下方（实际 ${lowMid.x.toFixed(3)},${lowMid.y.toFixed(3)}）`);

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
