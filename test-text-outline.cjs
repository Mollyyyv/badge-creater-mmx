/*!
 * test-text-outline.cjs — 轮廓（F3）：烘焙期外扩 + 颜色图 A 三态
 *   字面 = 255 / 轮廓 = 128 / 空 = 0；框尺寸 = 内容 + outline；boxShapeSig 含 outline。
 * 运行：node test-text-outline.cjs   （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs'), path = require('path');
let lastOps = [];

/* 极简 Canvas2D 桩：fillText 在 (x,y) 画 5×5 实心块 */
function makeCtx(canvas) {
  const st = {
    font: '', fillStyle: '', strokeStyle: '', lineWidth: 0, lineJoin: '',
    shadowBlur: 0, shadowColor: '', shadowOffsetX: 0, shadowOffsetY: 0,
    x: 0, y: 0, rot: 0, sx: 1, sy: 1, ops: [],
  };
  st.save = () => {}; st.restore = () => {};
  st.translate = (x, y) => { st.x = x; st.y = y; };
  st.rotate = r => { st.rot = r; };
  st.scale = (x, y) => { st.sx = x; st.sy = y; };
  st.transform = () => {};
  st.clearRect = () => { st.ops = []; };
  st.measureText = s => {
    const m = /([\d.]+)\s*px/.exec(st.font || '');
    const px = m ? parseFloat(m[1]) : 1;
    return { width: Array.from(String(s)).length * px * 0.6 };
  };
  st.strokeText = () => {};
  st.fillText = (ch) => { st.ops.push({ x: st.x, y: st.y }); };
  st.createLinearGradient = () => ({ addColorStop() {} });
  st.getImageData = (sx, sy, w, h) => {
    w = w || canvas.width; h = h || canvas.height;
    const data = new Uint8ClampedArray(w * h * 4);
    for (const o of (st.ops || [])) {
      const cx = Math.round(o.x), cy = Math.round(o.y);
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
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
global.document = { createElement() { const c = { width: 0, height: 0 }; c.getContext = () => makeCtx(c); return c; } };
for (const f of ['sdf', 'text-layout', 'text-layout-v4', 'text-warp', 'text-layers', 'text-bake']) {
  (0, eval)(fs.readFileSync(path.join(__dirname, 'js', f + '.js'), 'utf8'));
}
const NS = global.window.Badge;
const T = NS.textBake, L = NS.textLayers;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };

/* ---------- 1. 模型：outline 默认/夹紧/签名 ---------- */
const d = L.defaultBox('b1');
ok(d.outline && d.outline.on === false && d.outline.width === 6 && d.outline.color === '#000000', 'defaultBox 带 outline 默认值');
const b = L.clampBox(Object.assign(L.defaultBox('b2'), { outline: { on: true, width: 99, color: 'red' } }));
ok(b.outline.width === 24 && b.outline.color === '#000000' && b.outline.on === true, 'clampBox 夹紧 outline（99→24，非法色→黑）');
const s0 = L.boxShapeSig(Object.assign(L.defaultBox('s0'), { outline: { on: false, width: 6, color: '#000000' } }));
const s1 = L.boxShapeSig(Object.assign(L.defaultBox('s1'), { outline: { on: true, width: 6, color: '#000000' } }));
ok(s0 !== s1, 'boxShapeSig 包含 outline（改轮廓需要重烘）');

/* ---------- 2. 烘焙：外扩 + A 三态 ---------- */
const plain = L.clampBox(Object.assign(L.defaultBox('p1'), {
  fit: 'fixed', rect: { x: 0.4, y: 0.4, w: 0.2, h: 0.1 }, content: 'A', fontSize: 64,
}));
const withOutline = JSON.parse(JSON.stringify(plain));
withOutline.id = 'p2';
withOutline.outline = { on: true, width: 12, color: '#112233' };
const bm0 = T.bakeBox(plain, 512, 512);
const bm1 = T.bakeBox(withOutline, 512, 512);
ok(bm1 && bm1.color && bm1.color.pixels, 'bakeBox 返回颜色图');
let faceCnt = 0, outlineCnt = 0, odd = 0;
const px = bm1.color.pixels;
for (let i = 3; i < px.length; i += 4) {
  const a = px[i];
  if (a === 0) continue;
  if (a === 255) faceCnt++;
  else if (a === 128) outlineCnt++;
  else odd++;
}
ok(faceCnt > 0, `颜色图含字面像素（A=255，${faceCnt}）`);
ok(outlineCnt > 0, `颜色图含轮廓像素（A=128，${outlineCnt}）`);
ok(odd === 0, `颜色图 A 只有 0/255/128 三态（异常 ${odd}）`);
/* 轮廓色写进 RGB */
let colorOk = false;
for (let i = 0; i < px.length; i += 4) if (px[i + 3] === 128 && px[i] === 0x11 && px[i + 1] === 0x22 && px[i + 2] === 0x33) colorOk = true;
ok(colorOk, '轮廓像素 RGB = outline.color');
/* 外扩量：轮廓外接框应比字面外接框大 dil = round(width·R/2048) 像素（四方向都应 ≈ dil） */
function bbox(pred) {
  let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
  for (let y = 0; y < bm1.h; y++) for (let x = 0; x < bm1.w; x++) {
    const a = bm1.color.pixels[(y * bm1.w + x) * 4 + 3];
    if (!pred(a)) continue;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return { x0, y0, x1, y1 };
}
const all = bbox(a => a > 0);
const face = bbox(a => a === 255);
const dil = Math.round(12 * bm1.R / 2048);
ok(Math.abs((face.x0 - all.x0) - dil) <= 1 && Math.abs((all.x1 - face.x1) - dil) <= 1,
  `轮廓水平外扩 ≈ round(width·R/2048)=${dil}（左 ${face.x0 - all.x0} / 右 ${all.x1 - face.x1}）`);
ok(Math.abs((face.y0 - all.y0) - dil) <= 1 && Math.abs((all.y1 - face.y1) - dil) <= 1,
  `轮廓垂直外扩 ≈ ${dil}（上 ${face.y0 - all.y0} / 下 ${all.y1 - face.y1}）`);
ok(bm1.pixels.length === bm0.pixels.length, '加轮廓不改变几何图尺寸');
/* 关掉 outline 时不应出现 A=128 像素 */
let stray = 0;
for (let i = 3; i < bm0.color.pixels.length; i += 4) if (bm0.color.pixels[i] === 128) stray++;
ok(stray === 0, '未开轮廓时没有 A=128 像素');

/* ---------- 3. 合成：先轮廓后字面 ---------- */
const cfgs = { 'p2': bm1 };
const atlas = T.compositeAtlas([{ id: 't1', visible: true, boxes: [withOutline] }], cfgs, 512);
ok(atlas && atlas.pixels && atlas.alphaCount > 0, 'compositeAtlas 接受带轮廓的框');
ok(atlas.color && atlas.color.pixels, '合成输出颜色图（含 A 三态）');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
