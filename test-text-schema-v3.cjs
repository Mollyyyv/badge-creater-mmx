/*!
 * test-text-schema-v3.cjs — 文本层 v3 契约（js/text-layers.js）无浏览器自测
 * 覆盖：默认层/框、v2→v3 迁移（直排/弧排/贝塞尔）、框夹紧、多框保留、
 *       未知字段、1:1 序列化、presets、boxShapeSig 脏判定。
 * 运行：node test-text-schema-v3.cjs    （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs'), path = require('path');
global.window = { Badge: {} };
(0, eval)(fs.readFileSync(path.join(__dirname, 'js', 'text-layers.js'), 'utf8'));
const L = global.window.Badge.textLayers;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };
if (!L) { console.error('FAIL: NS.textLayers 未导出'); process.exit(1); }

/* ---------- 1. 默认层 / 默认框 ---------- */
const d = L.defaultLayer('t1');
ok(d._v === 3, '默认层为契约 v3');
ok(Array.isArray(d.boxes) && d.boxes.length === 1, '默认层含 1 个框');
ok(d.type === 'text' && d.z >= 0 && d.opacity === 1, '默认层 type/z/opacity');
const b0 = d.boxes[0];
ok(b0.id && b0.rect && Math.abs(b0.rect.w - 0.2) < 1e-9 && Math.abs(b0.rect.h - 0.12) < 1e-9,
  '默认框 rect = 0.4,0.44,0.2,0.12');
ok(b0.layout && b0.layout.kind === 'straight' && b0.layout.orientation === 'out' && b0.layout.curvature === 50,
  '默认框 layout 直排 + 朝外 + 弧度 50');
ok(b0.align === 'center' && b0.valign === 'middle', '默认框 align/valign');
ok(b0.overflow === 'wrap', '默认框 overflow=wrap');
ok(d.content === b0.content && d.fontSize === b0.fontSize && d.material === b0.material,
  '层字段是首框的镜像');
const ident = L.defaultLayer('id1'); const idBox = ident.boxes[0];
L.clampLayer(ident);
ok(ident.boxes[0] === idBox, 'clampLayer 原地保留框对象（引用不失效）');

/* ---------- 2. 框夹紧 ---------- */
const bad = L.defaultBox('b1');
bad.rect = { x: -9, y: 9, w: 0, h: -3 };
bad.rotation = 540;
bad.scale = 99;
bad.fontSize = 999;
bad.letterSpacing = -999;
bad.lineHeight = 9;
bad.material = 42;
bad.heightOffset = 9;
bad.content = '字'.repeat(260);
bad.layout.kind = 'nope';
bad.layout.curvature = 999;
bad.layout.flowAngle = 999;
bad.layout.glyphSkew = 999;
L.clampBox(bad);
ok(bad.rect.x >= -1 && bad.rect.y <= 2, 'rect.x/y 夹到 -1..2');
ok(Math.abs(bad.rect.w - 8 / 2048) < 1e-9 && Math.abs(bad.rect.h - 3) < 1e-9,
  'rect.w 最小 8px@2048；负高取绝对值 3');
ok(Math.abs(bad.rotation - 180) < 1e-9, 'rotation 归一化到 (-180,180]');
ok(bad.scale === 10 && bad.fontSize === 400, 'scale/fontSize clamp');
ok(bad.letterSpacing === -20 && Math.abs(bad.lineHeight - 2.4) < 1e-9, '字距/行高 clamp');
/* 2026-12-03：材质槽上限由 7 提升到 15（图集 A 通道 4 位；新增木制槽 9） */
ok(bad.material === 15 && bad.heightOffset === 1, '材质槽钳 0..15 / 高度 clamp');
{
  const woodBox = L.defaultBox('b9');
  woodBox.material = 9;
  L.clampBox(woodBox);
  ok(woodBox.material === 9, '木制槽 9 不被钳成 7（平涂）');
}
ok(Array.from(bad.content).length === 200, '内容截断到 200 码点');
ok(bad.layout.kind === 'straight', '非法 kind 回退 straight');
ok(bad.layout.curvature === 100 && bad.layout.flowAngle === 60 && bad.layout.glyphSkew === 45,
  '弧度/走势/倾斜 clamp');
bad.stretchX = 99; bad.stretchY = 0.01;
L.clampBox(bad);
ok(bad.stretchX === 4 && bad.stretchY === 0.25, 'stretch clamp 0.25..4');

/* ---------- 3. v2 → v3 迁移：直排 ---------- */
const v2straight = {
  _v: 2, id: 'old', content: 'ABC', font: 'serif', weight: 'bold', fontSize: 64,
  layoutMode: 'straight', anchor: { mode: 'percent', x: 0.3, y: 0.7 },
  lineHeight: 1.2, fill: { type: 'solid', color: '#ffcc66' },
  startAngle: -60, endAngle: 60, orientation: 'faceCenter', __keep: { a: 1 },
};
const [mig] = L.deserialize([v2straight]);
ok(mig._v === 3 && mig.boxes.length === 1, 'v2 直排迁移为 1 框');
ok(mig.boxes[0].content === 'ABC' && mig.boxes[0].font === 'serif', '内容/字体搬入首框');
ok(Math.abs(mig.boxes[0].rect.x + mig.boxes[0].rect.w / 2 - 0.3) < 1e-6 &&
   Math.abs(mig.boxes[0].rect.y + mig.boxes[0].rect.h / 2 - 0.7) < 1e-6,
  'rect 中心 = 旧 anchor percent');
ok(mig.boxes[0].rect.w > 0 && mig.boxes[0].rect.h > 0, 'rect 宽高为正');
ok(mig.boxes[0].legacy.anchor.x === 0.3 && mig.boxes[0].legacy.startAngle === -60,
  'legacy 保留 anchor/角度');
ok(mig.__keep && mig.__keep.a === 1, '层级未知字段保留');
ok(mig.content === 'ABC' && mig.fontSize === 64, '层镜像字段仍可用（旧版兼容）');

/* 幂等 */
const twice = L.migrateV2toV3(L.migrateV2toV3(JSON.parse(JSON.stringify(v2straight))));
ok(twice._v === 3 && twice.boxes.length === 1, '迁移幂等（不重复加框）');

/* ---------- 4. 迁移：弧排 / 贝塞尔 ---------- */
const [arcL] = L.deserialize([{ _v: 2, id: 'a', content: 'ARC', layoutMode: 'arc', arcRadius: 0.33, anchor: { mode: 'center' } }]);
ok(Math.abs(arcL.boxes[0].rect.w - 0.66) < 1e-6 && Math.abs(arcL.boxes[0].rect.h - 0.66) < 1e-6,
  '弧排迁移 w=h=2*arcRadius');
ok(arcL.boxes[0].legacy.arcRadius === 0.33, 'legacy.arcRadius 保留');

const [bezL] = L.deserialize([{ _v: 2, id: 'z', content: 'CURVE', layoutMode: 'bezier',
  path: { points: [[0.16, 0.62], [0.34, 0.30], [0.66, 0.92], [0.84, 0.56]] } }]);
ok(Math.abs(bezL.boxes[0].rect.w - 0.8) < 1e-6 && Math.abs(bezL.boxes[0].rect.h - 0.4) < 1e-6,
  '贝塞尔迁移 0.8×0.4');
ok(bezL.boxes[0].legacy.path.points.length === 4, 'legacy.path 保留');

/* ---------- 5. 多框保留 / 上层字段 ---------- */
const b1 = L.defaultBox('b1'); b1.content = 'A';
const b2 = L.defaultBox('b2'); b2.content = 'B'; b2.rect.x = 0.1;
const [multi] = L.deserialize([{ _v: 3, id: 'm', boxes: [b1, b2] }]);
ok(multi.boxes.length === 2 && multi.boxes[1].content === 'B', 'v3 多框不被折叠为首框');
ok(multi.boxes[1].rect.x === 0.1, '第二框坐标保留');

/* ---------- 6. 框数上限 / 序列化 1:1 ---------- */
const many = L.defaultLayer('many');
many.boxes = Array.from({ length: 13 }, (_, i) => L.defaultBox('x' + i));
L.clampLayer(many);
ok(many.boxes.length === 12, '单层框数夹到 12');

const round = L.deserialize(JSON.stringify(L.serialize([mig])))[0];
ok(JSON.stringify(round.boxes) === JSON.stringify(mig.boxes), 'boxes 1:1 往返');
ok(JSON.stringify(round) === JSON.stringify(mig), '整层 1:1 往返');

/* ---------- 7. boxShapeSig 脏判定 ---------- */
const s0 = L.defaultBox('sig');
s0.content = 'hello';
const s1 = JSON.parse(JSON.stringify(s0)); s1.rect.x = 0.9;
const s2 = JSON.parse(JSON.stringify(s0)); s2.rotation = 45;
const s3 = JSON.parse(JSON.stringify(s0)); s3.fontSize = 96;
const s4 = JSON.parse(JSON.stringify(s0)); s4.rect.w = 0.3;
ok(!L.isDirtyBoxShape(s0, s1), 'rect.x 变化 = 变换级，不重烘');
ok(!L.isDirtyBoxShape(s0, s2), 'rotation 变化 = 变换级，不重烘');
ok(L.isDirtyBoxShape(s0, s3), 'fontSize 变化 = 形状级');
ok(L.isDirtyBoxShape(s0, s4), 'rect.w 变化 = 形状级（影响换行）');
const s5 = JSON.parse(JSON.stringify(s0)); s5.fit = s0.fit === 'text' ? 'fixed' : 'text';
ok(L.isDirtyBoxShape(s0, s5), 'fit 变化 = 形状级');

/* ---------- 8. 预设 ---------- */
const ringOld = L.defaultBox('r1');
ringOld.layout = { kind: 'arc' };
ringOld.legacy = { startAngle: 0, endAngle: 360, arcRadius: 0.42, orientation: 'faceCenter' };
L.clampBox(ringOld);
ok(ringOld.layout.kind === 'ring' && ringOld.layout.orientation === 'in' && Math.abs(ringOld.layout.radius - 0.42) < 1e-9,
  '旧 arc 360° 迁移为整圈环字');
const bezOld = L.defaultBox('z1');
bezOld.layout = { kind: 'bezier' };
bezOld.legacy = { path: { points: [[0, 0], [1, 1]] } };
L.clampBox(bezOld);
ok(bezOld.layout.kind === 'straight' && bezOld.legacy.layoutKind === 'bezier' && bezOld.legacy.path,
  '旧贝塞尔迁移为直排且保留 legacy');
const archOld = L.defaultBox('a1');
archOld.layout = { kind: 'archUp', strength: 73 };
L.clampBox(archOld);
ok(archOld.layout.kind === 'archUp' && archOld.layout.curvature === 73, '旧上弯 strength 迁移为 curvature');

const presets = L.createPresets();
ok(presets.length >= 5, '至少 5 个预设');
ok(presets.every(p => p._v === 3 && p.boxes.length === 1), '每个预设都是 v3 且含 1 框');
ok(presets.every(p => p.content === p.boxes[0].content), '预设层/框内容一致');
ok(presets.some(p => p.layoutMode === 'archUp'), '上弧预设保留');
ok(presets.some(p => p.layoutMode === 'ring'), '整圈预设存在');
ok(presets.some(p => p.layoutMode === 'archDown'), '下弧预设存在');
ok(new Set(presets.map(p => p.id)).size === presets.length, '预设 id 唯一');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
