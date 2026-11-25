/*!
 * test-text-serialize.cjs — 文本图层模型（js/text-layers.js）无浏览器自测
 * 覆盖：默认层字段、JSON 1:1 往返（含渐变 fill / 未知字段保留）、5 个预设模板、
 *       resolveAnchor 三种 mode（center / percent / polar）、isDirtyShape 两级缓存判定。
 * 运行：node test-text-serialize.cjs    （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs'), path = require('path');
global.window = { Badge: {} };
(0, eval)(fs.readFileSync(path.join(__dirname, 'js', 'text-layers.js'), 'utf8'));
const L = global.window.Badge.textLayers;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };
if (!L) { console.error('FAIL: NS.textLayers 未导出'); process.exit(1); }

/* ---------- 1. 默认层 ---------- */
const d = L.defaultLayer('t1');
ok(d.id === 't1' && d.visible === true, '默认层 id / 可见性');
ok(typeof d.content === 'string' && d.anchor && d.anchor.mode === 'center', '默认层含 content / center 锚点');
ok(d._v === 3 && d.arcRadius === 0.33 && d.boxes.length === 1, '默认层为契约 v3（带 arcRadius=0.33 / 1 框）');
ok(d.layoutMode === 'straight' && d.orientation === 'faceCenter' && d.autoFlip === true, '默认层直排 + 朝内 + 自动翻转');
ok(d.autoShrink && d.autoShrink.on === true && d.overflow === 'wrap', '默认层 autoShrink / overflow 默认值');

/* ---------- 2. JSON 1:1 往返 ---------- */
const a = L.defaultLayer('t1');
a.content = '徽章文字';
a.startAngle = -150; a.endAngle = 30;
a.fill = { type: 'gradient', from: '#ffcc66', to: '#b8860b', angle: 90 };
a.__unknownField = { keep: [1, 2, 3] };   // 未知字段必须原样保留
const back = L.deserialize(JSON.stringify(L.serialize([a])));
ok(back[0].content === a.content, 'content 往返一致');
ok(back[0].fill.type === 'gradient' && back[0].fill.to === '#b8860b', 'fill 渐变往返一致');
ok(Math.abs(back[0].startAngle - a.startAngle) < 1e-6, '角度往返一致');
ok(JSON.stringify(back[0].__unknownField) === JSON.stringify(a.__unknownField), '未知字段往返保留');
ok(JSON.stringify(back[0]) === JSON.stringify(a), '整层字段 1:1（JSON 序列化后完全相等）');

/* 缺字段的旧数据（如只有 id/content）→ 用默认值补齐，不丢 content */
const partial = L.deserialize([{ id: 'old', content: '旧层' }]);
ok(partial[0].content === '旧层' && partial[0].fontSize === d.fontSize, '旧数据按默认值补齐');

/* 脏 JSON 不抛异常 */
ok(Array.isArray(L.deserialize('{不是 JSON')) && L.deserialize('{}').length === 0, '非法 JSON 返回空数组');
ok(L.serialize(null).length === 0 && L.serialize(undefined).length === 0, 'serialize 空输入返回空数组');

/* ---------- 3. 预设模板（≥5，含整圈环字） ---------- */
const presets = L.createPresets();
ok(presets.length >= 5, '至少 5 个模板');
ok(presets.some(p => p.layoutMode === 'ring'), '含整圈环字模板');
ok(presets.some(p => p.boxes[0].layout.kind === 'ring'), '整圈模板框级 layout=ring');
const kinds = presets.map(p => p.boxes[0].layout.kind);
ok(['straight', 'archUp', 'archDown', 'ring', 'diagonal'].every(k => kinds.includes(k)), '5 个模板覆盖 5 种布局');
ok(presets.filter(p => p.boxes[0].layout.kind === 'diagonal').length === 1, '斜排模板存在');
ok(new Set(presets.map(p => p.id)).size === presets.length, '模板 id 互不相同');
ok(presets.every(p => p.name && typeof p.content === 'string'), '每个模板都有名称与内容');

/* ---------- 4. resolveAnchor 三 mode ---------- */
const pc = L.resolveAnchor({ mode: 'center' });
ok(pc.cx === 0.5 && pc.cy === 0.5, 'center → (0.5,0.5)');
const pp = L.resolveAnchor({ mode: 'percent', x: 0.2, y: 0.8 });
ok(pp.cx === 0.2 && pp.cy === 0.8, 'percent → (x,y)');
const pol = L.resolveAnchor({ mode: 'polar', radius: 0.4, angleDeg: 0 });
ok(Math.abs(pol.cx - 0.5) < 1e-9 && Math.abs(pol.cy - 0.1) < 1e-9, 'polar 0° → 正上方');
const pol90 = L.resolveAnchor({ mode: 'polar', radius: 0.4, angleDeg: 90 });
ok(Math.abs(pol90.cx - 0.9) < 1e-9 && Math.abs(pol90.cy - 0.5) < 1e-9, 'polar 90° → 正右（顺时针）');
ok(L.resolveAnchor(null).cx === 0.5, '空 anchor 回落中心');

/* ---------- 5. 两级缓存判定 ---------- */
const prevS = L.defaultLayer('x');
const nextShape = { ...JSON.parse(JSON.stringify(prevS)), fontSize: 96 };
const nextLayout = { ...JSON.parse(JSON.stringify(prevS)), startAngle: 0, endAngle: 360 };
ok(L.isDirtyShape(prevS, nextShape) === true, 'fontSize 变化 = 形状级（需重烘）');
ok(L.isDirtyShape(prevS, nextLayout) === false, 'startAngle 变化 = 布局级（只重算几何）');
ok(L.SHAPE_KEYS.includes('content') && L.SHAPE_KEYS.includes('fill') && !L.SHAPE_KEYS.includes('letterSpacing'),
  'SHAPE_KEYS 覆盖形状级参数、不含布局级参数');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
