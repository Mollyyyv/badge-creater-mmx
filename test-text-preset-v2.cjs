/*!
 * test-text-preset-v2.cjs — 文字预设 v2（F1）+ 材质同步（F2）的模型契约
 *
 * 方法：把 js/main.js 的纯函数区段（TEXT_PRESETS_V2 / presetToLayer / syncTextMaterialModel）
 * 抽出来在 Node 里执行——不加载 DOM/Pixi，也不需要渲染器。
 *
 * 运行：node test-text-preset-v2.cjs   （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;

global.window = { Badge: {} };
for (const f of ['text-layout', 'text-layout-v4', 'text-warp', 'text-layers']) {
  (0, eval)(fs.readFileSync(path.join(ROOT, 'js', f + '.js'), 'utf8'));
}
const NS = global.window.Badge;
const L = NS.textLayers;

/* 抽取 main.js 的纯函数区段 */
const mainSrc = fs.readFileSync(path.join(ROOT, 'js', 'main.js'), 'utf8');
function slice(src, startMarker, endMarker) {
  const i = src.indexOf(startMarker);
  if (i < 0) throw new Error('缺少锚点：' + startMarker);
  const j = src.indexOf(endMarker, i);
  if (j < 0) throw new Error('缺少结束锚点：' + endMarker);
  return src.slice(i, j);
}
const presetBlock = slice(mainSrc, 'const TEXT_PRESETS_V2 = [', 'function addTextLayer(');
const syncBlock = slice(mainSrc, 'function syncTextMaterialModel(', 'function syncTextMaterial(');
const factory = new Function('window', 'NS', 'TEXT_MAX', 'TEXT_ATLAS_FALLBACK',
  presetBlock + '\n' + syncBlock + '\nreturn { TEXT_PRESETS_V2, presetToLayer, syncTextMaterialModel };');
const F = factory(global.window, NS, 8, 2048);

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };

/* ---------- 1. 预设表 ---------- */
const P = F.TEXT_PRESETS_V2;
ok(Array.isArray(P) && P.length === 6, '6 套预设');
const ids = P.map(p => p.id);
ok(new Set(ids).size === 6 && ids.every(id => /^preset-v2-/.test(id)), '预设 id 唯一且带 preset-v2- 前缀');
ok(P.every(p => p.name && p.desc && p.boxes && p.boxes.length >= 1), '每套都有名称/说明/至少一个框');

const byId = id => P.find(p => p.id === id);

/* ---------- 2. 逐字段契约（与 04-design-features.md §1.3 一致） ---------- */
const a = byId('preset-v2-title-arch').boxes[0];
ok(a.fontSize === 132 && a.weight === 'bold' && a.material === 1 && a.heightOffset === 0.25, '主标题弧排：132/bold/铜/0.25');
ok(a.layout.kind === 'archUp' && a.layout.curvature === 55 && a.layout.orientation === 'out', '主标题弧排：archUp 曲率 55 正向');
const s1 = byId('preset-v2-sub-straight').boxes[0];
ok(s1.fontSize === 56 && s1.letterSpacing === 4 && s1.material === 7 && s1.stroke.width === 6, '副标题直排：56/字距 4/平涂/描边 6');
const r = byId('preset-v2-ring-brand').boxes[0];
ok(r.fontSize === 64 && r.layout.kind === 'ring' && r.layout.radius === 0.4 && r.layout.spread === 'full' && r.material === 0,
  '环字品牌名：64/ring/半径 0.4/铺满/跟随图案层');
const d = byId('preset-v2-year-diagonal').boxes[0];
ok(d.fontSize === 160 && d.layout.kind === 'diagonal' && d.layout.flowAngle === 30 && d.material === 6 && d.heightOffset === 0.3,
  '年份斜排：160/diagonal 30/全息/0.3');
const o = byId('preset-v2-outline-emphasis').boxes[0];
ok(o.fontSize === 120 && o.weight === '900' && o.material === 3 && o.stroke.width === 10, '描边强调：120/900/金/描边 10');
ok(o.outline && o.outline.on === true && o.outline.width === 10 && o.outline.color === '#1a1208', '描边强调：外扩轮廓 10 / #1a1208');
const m2 = byId('preset-v2-min-flat');
ok(m2.boxes.length === 2, '极简平涂：两个框');
ok(m2.boxes[0].fontSize === 110 && m2.boxes[0].material === 7, '极简平涂主行：110/平涂');
ok(m2.boxes[1].fontSize === 44 && m2.boxes[1].letterSpacing === 8 && m2.boxes[1].material === 7, '极简平涂副行：44/字距 8/平涂');

/* ---------- 3. presetToLayer：id / z / clamp ---------- */
const layer = F.presetToLayer(byId('preset-v2-min-flat'), 't7', 12);
ok(layer.id === 't7' && layer.z === 12, 'presetToLayer 使用传入 id/z');
ok(layer.type === 'text' && layer.boxes.length === 2, 'presetToLayer 生成文本层与 2 个框');
ok(layer.boxes[0].id === 'b1' && layer.boxes[1].id === 'b2', '框 id 依次 b1/b2');
ok(layer.boxes.every(b => b.rect && b.rect.w > 0 && b.rect.h > 0), '框 rect 合法');
ok(layer.content === '设计之选' && layer.material === 7, '层镜像字段取首框（content/material）');
/* 非法值被 clamp：材质 99 → 15（2026-12-03 上限由 7 提升到 15）；字号 999 → 400 */
const bad = JSON.parse(JSON.stringify(byId('preset-v2-title-arch')));
bad.boxes[0].material = 99; bad.boxes[0].fontSize = 999;
const badLayer = F.presetToLayer(bad, 't8', 10);
ok(badLayer.boxes[0].material === 15 && badLayer.boxes[0].fontSize === 400, '预设非法值经 clampBox 收敛');
/* 预设对象不被修改（纯函数） */
const before = JSON.stringify(byId('preset-v2-min-flat'));
F.presetToLayer(byId('preset-v2-min-flat'), 't9', 10);
ok(JSON.stringify(byId('preset-v2-min-flat')) === before, 'presetToLayer 不修改预设对象');

/* ---------- 4. syncTextMaterialModel ---------- */
function mkLayer(id, mats) {
  const l = L.defaultLayer(id);
  l.boxes = mats.map((m, i) => {
    const b = L.defaultBox('b' + (i + 1));
    b.material = m;
    if (m === 7) b.materialFx = 'flat';
    return b;
  });
  l.id = id;
  return l;
}
const layers = [mkLayer('t1', [3, 1, 1]), mkLayer('t2', [0, 0])];
const n1 = F.syncTextMaterialModel(layers, 't1', 'b1', 'layer');
ok(n1 === 2, `同层同步修改 2 个框（实际 ${n1}）`);
ok(layers[0].boxes.every(b => b.material === 3), '同层其它框材质变 3');
ok(layers[1].boxes.every(b => b.material === 0), '其它层不受影响');

const layers2 = [mkLayer('t1', [7, 1]), mkLayer('t2', [1, 1])];
const n2 = F.syncTextMaterialModel(layers2, 't1', 'b1', 'all');
ok(n2 === 3, `全部同步修改 3 个框（实际 ${n2}）`);
ok(layers2.every(l => l.boxes.every(b => b.material === 7 && b.materialFx === 'flat')), '全部同步后材质 7 且 materialFx=flat');

const layers3 = [mkLayer('t1', [3, 3, 3])];
ok(F.syncTextMaterialModel(layers3, 't1', 'b1', 'layer') === 0, '目标已一致 → 0 次修改');
ok(F.syncTextMaterialModel(layers3, 'nope', 'b1', 'layer') === 0, '未知层 → 0');
const layers4 = [mkLayer('t1', [7, 0])];
F.syncTextMaterialModel(layers4, 't1', 'b1', 'layer');
ok(layers4[0].boxes[1].materialFx === 'flat', '同步 7 时 materialFx 一起设置');
const layers5 = [mkLayer('t1', [0, 7])];
F.syncTextMaterialModel(layers5, 't1', 'b1', 'layer');
ok(layers5[0].boxes[1].material === 0 && layers5[0].boxes[1].materialFx === undefined, '同步 0 时清掉 materialFx');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
