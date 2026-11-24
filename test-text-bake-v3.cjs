/*!
 * test-text-bake-v3.cjs — 框级烘焙/合成（js/text-bake.js）无浏览器自测
 * 用 Canvas2D 桩验证：非方形框位图尺寸、bakeBox 通道（R=A=遮罩，G/B=0）、
 * compositeAtlas 的材质槽/高度/over/exclude/ghost。
 * 运行：node test-text-bake-v3.cjs    （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs'), path = require('path');
let lastOps = [];

function makeCtx(canvas) {
  const st = {
    font: '', fillStyle: '', strokeStyle: '', lineWidth: 0, lineJoin: '',
    shadowBlur: 0, shadowColor: '', shadowOffsetX: 0, shadowOffsetY: 0,
    x: 0, y: 0, rot: 0, sx: 1, sy: 1,
  };
  st.save = () => { st.stack = (st.stack || []).concat([{ x: st.x, y: st.y, rot: st.rot, sx: st.sx, sy: st.sy }]); };
  st.restore = () => { const s = (st.stack || []).pop(); if (s) { st.x = s.x; st.y = s.y; st.rot = s.rot; st.sx = s.sx; st.sy = s.sy; } };
  st.translate = (x, y) => { st.x = x; st.y = y; };
  st.rotate = r => { st.rot = r; };
  st.scale = (x, y) => { st.sx = x; st.sy = y; };
  st.clearRect = () => { st.ops = []; };
  st.measureText = s => {
    const m = /([\d.]+)\s*px/.exec(st.font || '');
    const px = m ? parseFloat(m[1]) : 1;
    return { width: Array.from(String(s)).length * px * 0.6 };
  };
  st.beginPath = () => {};
  st.closePath = () => {};
  st.stroke = () => {};
  st.fill = () => {};
  st.strokeText = (ch) => { st.ops.push({ ch, x: st.x, y: st.y }); };
  st.fillText = (ch) => { st.ops.push({ ch, x: st.x, y: st.y }); };
  st.createLinearGradient = () => ({ addColorStop() {} });
  st.getImageData = (sx, sy, w, h) => {
    w = w || canvas.width; h = h || canvas.height;
    const data = new Uint8ClampedArray(w * h * 4);
    for (const o of (st.ops || [])) {
      const cx = Math.round(o.x), cy = Math.round(o.y);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const px = cx + dx, py = cy + dy;
        if (px < 0 || py < 0 || px >= w || py >= h) continue;
        const i = (py * w + px) * 4;
        data[i] = 255; data[i + 1] = 200; data[i + 2] = 100; data[i + 3] = 255;
      }
    }
    lastOps = st.ops || [];
    return { data, width: w, height: h };
  };
  return st;
}

global.window = { Badge: {} };
global.document = {
  createElement() {
    const c = { width: 0, height: 0 };
    c.getContext = () => makeCtx(c);
    return c;
  },
};
for (const f of ['text-layout', 'text-warp', 'text-layers', 'text-bake']) {
  (0, eval)(fs.readFileSync(path.join(__dirname, 'js', f + '.js'), 'utf8'));
}
const NS = global.window.Badge;
const T = NS.textBake;
const L = NS.textLayers;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };
if (!T || !T.bakeBox || !T.compositeAtlas) {
  console.error('FAIL: bakeBox/compositeAtlas 未导出');
  process.exit(1);
}

/* 纯色假位图（只填 alpha/R，模拟框位图） */
function fake(w, h, alpha) {
  const p = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < p.length; i += 4) { p[i] = alpha; p[i + 3] = alpha; }
  return { pixels: p, w, h };
}
const layer = (over) => Object.assign({
  id: 't1', type: 'text', visible: true, locked: false, z: 10, opacity: 1,
  boxes: [],
}, over || {});

/* ---------- 1. 非方形位图尺寸（宽高比 = rect） ---------- */
const sz = T.boxSize({ rect: { w: 0.2, h: 0.1 } }, 512);
ok(Math.abs(sz.w / sz.h - 2) < 0.06, `位图宽高比 ≈ rect（${sz.w}×${sz.h}）`);
ok(Math.max(sz.w, sz.h) <= 512, '长边不超过 maxSize');
ok(sz.w >= 2 && sz.h >= 2, '尺寸至少 2px');

/* 超采样降采样：全白 4×4 → 2×2 仍为 255 */
const ds = T.downsampleBitmap(fake(4, 4, 255), 2, 2);
ok(ds.w === 2 && ds.h === 2, 'downsampleBitmap 输出目标尺寸');
ok(ds.pixels[3] === 255 && ds.pixels[7] === 255, 'downsampleBitmap 全白保持 255');
const dsHalf = T.downsampleBitmap(fake(4, 4, 128), 2, 2);
ok(Math.abs(dsHalf.pixels[3] - 128) <= 1, 'downsampleBitmap 平均 alpha');

/* ---------- 2. bakeBox：非方形像素、R=A、G/B=0 ---------- */
const box = L.defaultBox('b1');
box.rect = { x: 0.4, y: 0.4, w: 0.2, h: 0.1 };
box.content = 'AB';
box.fontSize = 64;
const out = T.bakeBox(box, 512);
ok(out.w > out.h && Math.abs(out.w / out.h - 2) < 0.15, 'bakeBox 输出非方形位图');
ok(out.pixels.length === out.w * out.h * 4, '像素数组长度 = w*h*4');
ok(out.coverage > 0 && out.alphaMax > 0, '有覆盖率/最大 alpha');
let channelOk = true;
for (let i = 0; i < out.pixels.length; i += 4) {
  if (out.pixels[i + 1] !== 0 || out.pixels[i + 2] !== 0) { channelOk = false; break; }
}
ok(channelOk, 'bakeBox 的 G/B 通道为 0（合成时再写槽/高度）');
ok(out.glyphs && out.glyphs.length === 2, 'bakeBox 返回 2 个字');

/* ---------- 3. compositeAtlas：材质槽 / 高度 / over ---------- */
const b1 = {
  id: 'b1', z: 0, visible: true, rotation: 0, material: 1, heightOffset: 0.5,
  rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
};
const l1 = layer({ boxes: [b1] });
const atlas = T.compositeAtlas([l1], { b1: fake(64, 64, 255) }, 256);
ok(atlas.res === 256 && atlas.alphaCount > 0, 'compositeAtlas 产出覆盖率');
const cx = Math.round((0.1 + 0.1) * 256), cy = Math.round((0.1 + 0.1) * 256);
const idx = (cy * 256 + cx) * 4;
ok(atlas.pixels[idx] > 250, '中心 R = 255');
ok(atlas.pixels[idx + 1] === 1, `中心 G = 材质槽 1（实际 ${atlas.pixels[idx + 1]}）`);
ok(Math.abs(atlas.pixels[idx + 2] - 128) <= 1, '中心 B = 高度 0.5 → 128');
ok(atlas.pixels[idx + 3] === 255, '中心 A = 255（有无文本）');

/* 两个框重叠：上层材质槽覆盖下层 */
const b2 = { ...b1, id: 'b2', z: 1, material: 2, heightOffset: 0.2 };
const l2 = layer({ boxes: [b1, b2] });
const atlas2 = T.compositeAtlas([l2], { b1: fake(64, 64, 255), b2: fake(64, 64, 255) }, 256);
ok(atlas2.pixels[idx + 1] === 2, '重叠时取上层材质槽 2');
ok(Math.abs(atlas2.pixels[idx + 2] - 51) <= 1, '重叠时取上层高度 0.2 → 51');

/* excludeBoxId：该框不参与合成 */
const excl = T.compositeAtlas([l1], { b1: fake(64, 64, 255) }, 256, { excludeBoxId: 'b1' });
ok(excl.alphaCount === 0, 'excludeBoxId 后该区域全透明');

/* ghost：非活动层 35% */
const ghost = T.compositeAtlas([l1], { b1: fake(64, 64, 255) }, 256,
  { ghost: true, editScope: 'layer', activeLayerId: 't-other' });
ok(Math.abs(ghost.pixels[idx] - 89) <= 1, `ghost 后 R≈89（实际 ${ghost.pixels[idx]}）`);

/* onlyLayerId：只画指定层 */
const only = T.compositeAtlas([l1], { b1: fake(64, 64, 255) }, 256, { onlyLayerId: 't-other' });
ok(only.alphaCount === 0, 'onlyLayerId 不匹配 → 全透明');

/* 隐藏框/层不参与 */
const hiddenBox = { ...b1, visible: false };
ok(T.compositeAtlas([layer({ boxes: [hiddenBox] })], { b1: fake(64, 64, 255) }, 256).alphaCount === 0,
  '隐藏框不参与合成');
ok(T.compositeAtlas([layer({ boxes: [b1], visible: false })], { b1: fake(64, 64, 255) }, 256).alphaCount === 0,
  '隐藏层不参与合成');

/* 旋转框：中心仍在，角点外不越界 */
const rot = { ...b1, rotation: 45 };
const atlasR = T.compositeAtlas([layer({ boxes: [rot] })], { b1: fake(64, 64, 255) }, 256);
ok(atlasR.alphaCount > 0, '旋转框仍参与合成');

/* 上弯：字形 y 随 x 变化，角度非 0（text-warp 已接入 bakeBox） */
const wb = { ...box, content: 'ABCDEFGH', layout: { kind: 'archUp', strength: 100, arcAngle: 60 } };
const warp = T.bakeBox(wb, 512);
ok(warp.glyphs.length === 8, '上弯仍返回 8 个字');
const ys = warp.glyphs.map(g => g.y), angs = warp.glyphs.map(g => g.angle);
ok(Math.max(...ys) - Math.min(...ys) > 0.005, '上弯字形 y 有弧高差');
ok(angs.some(a => Math.abs(a) > 0.01), '上弯字形角度非 0');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
