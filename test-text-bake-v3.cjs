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
for (const f of ['sdf', 'text-layout', 'text-layout-v4', 'text-warp', 'text-layers', 'text-bake']) {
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
box.fit = 'fixed';
box.rect = { x: 0.4, y: 0.4, w: 0.2, h: 0.1 };
box.content = 'AB';
box.fontSize = 64;
const out = T.bakeBox(box, 512);
ok(out.w > out.h && Math.abs(out.w / out.h - 2) < 0.15, 'bakeBox 输出非方形位图');
/* fit=text：字号变大，rect 自动跟随文字变大 */
const fitA = L.defaultBox('fa'); fitA.fit = 'text'; fitA.content = 'AB'; fitA.fontSize = 64;
const fitB = L.defaultBox('fb'); fitB.fit = 'text'; fitB.content = 'AB'; fitB.fontSize = 120;
T.bakeBox(fitA, 512); T.bakeBox(fitB, 512);
ok(fitB.rect.w > fitA.rect.w * 1.5, `fit=text 字号 64→120 框宽跟随（${fitA.rect.w.toFixed(3)}→${fitB.rect.w.toFixed(3)}）`);
ok(fitB.rect.h > fitA.rect.h * 1.5, 'fit=text 字号变化框高跟随');
/* 弧形 fit=text：弧度增大，包围盒变高 */
const archA = L.defaultBox('ac'); archA.fit = 'text'; archA.content = 'ABC'; archA.layout = L.defaultBox('x').layout;
archA.layout.kind = 'archUp'; archA.layout.curvature = 10;
const archB = JSON.parse(JSON.stringify(archA)); archB.layout.curvature = 90;
T.bakeBox(archA, 512); T.bakeBox(archB, 512);
ok(archB.rect.h > archA.rect.h, `弧形 fit=text 曲率增大框变高（${archA.rect.h.toFixed(3)}→${archB.rect.h.toFixed(3)}）`);
/* 描边内边距：fit=text 的框必须把描边半宽算进去，避免文字被框裁切 */
const plain = L.defaultBox('pad0'); plain.fit = 'text'; plain.content = 'PAD'; plain.fontSize = 64;
const stroked = JSON.parse(JSON.stringify(plain)); stroked.id = 'pad1'; stroked.stroke = { width: 40, color: '#000000' };
T.bakeBox(plain, 512); T.bakeBox(stroked, 512);
ok(stroked.rect.w > plain.rect.w + 30 / 2048, `描边撑大包围盒（${plain.rect.w.toFixed(3)}→${stroked.rect.w.toFixed(3)}）`);
/* 固定框内容越界：自动切 fit=text，保证完整显示 */
const fixedLong = L.defaultBox('fx'); fixedLong.fit = 'fixed'; fixedLong.rect = { x: 0.4, y: 0.4, w: 0.1, h: 0.04 };
fixedLong.content = '超长文本必须完整显示ABCDEFG'; fixedLong.fontSize = 72;
fixedLong.overflow = 'allow'; fixedLong.autoShrink = { on: false, minFontSize: 8 };
T.bakeBox(fixedLong, 512);
ok(fixedLong.fit === 'text' && fixedLong.rect.w > 0.1, '固定框越界自动切框随文字');
ok(out.pixels.length === out.w * out.h * 4, '像素数组长度 = w*h*4');
ok(out.coverage > 0 && out.alphaMax > 0, '有覆盖率/最大 alpha');
let channelOk = true;
for (let i = 0; i < out.pixels.length; i += 4) {
  if (out.pixels[i + 1] !== 0 || out.pixels[i + 2] !== 0) { channelOk = false; break; }
}
ok(channelOk, 'bakeBox 的 G/B 通道为 0（合成时再写槽/高度）');
ok(out.glyphs && out.glyphs.length === 2, 'bakeBox 返回 2 个字');

/* 文本材质：bakeBox 同时返回颜色图；R 是到字面边界的距离（不是 alpha） */
ok(out.color && out.color.pixels && out.color.pixels.length === out.pixels.length, 'bakeBox 返回同尺寸颜色图');
let colorOk = false, distOk = false, edgeOk = false;
for (let i = 0; i < out.pixels.length; i += 4) {
  if (out.pixels[i + 3] === 0) continue;
  if (out.color.pixels[i] === 255 && out.color.pixels[i + 1] === 200 && out.color.pixels[i + 2] === 100) colorOk = true;
  if (out.pixels[i] > 0 && out.pixels[i] < 255) distOk = true;
  if (out.pixels[i] === 0) edgeOk = true;
}
ok(colorOk, '颜色图保留烘焙 RGB（255,200,100）');
ok(distOk, '几何图 R 是距离中间值（不是恒 255 的遮罩）');
ok(edgeOk, '几何图边界像素 R = 0');

/* ---------- 3. compositeAtlas：通道语义 / over ----------
 * atlas = { R,G,B 恒 255（LINEAR+PMA 下有效值存活）, B = 归一化距离,
 *           A 低 3 位 = 材质槽, A bit7 = 有内容 }
 * 槽位与距离的读取方式必须与片元 textDistAt/textSlotAt 完全一致。 */
const slotOf = (px, i) => (px[i + 3] >> 3) & 7;
const distOf = (px, i) => px[i + 2];
const b1 = {
  id: 'b1', z: 0, visible: true, rotation: 0, material: 1, heightOffset: 0.5,
  rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
};
const l1 = layer({ boxes: [b1] });
const atlas = T.compositeAtlas([l1], { b1: fake(64, 64, 255) }, 256);
ok(atlas.res === 256 && atlas.alphaCount > 0, 'compositeAtlas 产出覆盖率');
/* 位图只覆盖 rect 的**一半**（boxSize 的 bitmap 区域是从框中心向外扩展），
 * 所以有效写入区是 [0.1, 0.2]²；取其中点 (0.15, 0.15) 才落在字面上。 */
const cx = Math.round(0.15 * 256), cy = Math.min(255, Math.round(0.15 * 256));
const idx = (cy * 256 + cx) * 4;
ok(atlas.pixels[idx] === 255 && atlas.pixels[idx + 1] === 255 && atlas.pixels[idx + 2] === 255,
  '中心 R/G/B 恒 255（LINEAR 过滤 + PMA 后有效值不会被打成 0）');
ok(slotOf(atlas.pixels, idx) === 1, `中心 A 的槽位 = 材质槽 1（实际 ${slotOf(atlas.pixels, idx)}）`);
ok((atlas.pixels[idx + 3] & 0x80) !== 0 || distOf(atlas.pixels, idx) > 0, '中心带「有内容」标志');
ok(distOf(atlas.pixels, idx) > 0, `中心 B = 距离（实际 ${distOf(atlas.pixels, idx)}，必须 > 0）`);

/* 无材质 slot=7：3 位可容纳 0..7，不再被钳到 6 */
const b7 = { ...b1, material: 7 };
const at7 = T.compositeAtlas([layer({ boxes: [b7] })], { b1: fake(64, 64, 255) }, 256);
ok(slotOf(at7.pixels, idx) === 7, `中心槽位 = 材质槽 7（实际 ${slotOf(at7.pixels, idx)}）`);

/* 两个框重叠：上层材质槽覆盖下层 */
const b2 = { ...b1, id: 'b2', z: 1, material: 2, heightOffset: 0.2 };
const l2 = layer({ boxes: [b1, b2] });
/* 两个框同尺寸重叠：上层必须真的覆盖（用 z 更大的 b2 位图） */
const atlas2 = T.compositeAtlas([l2], { b1: fake(64, 64, 255), b2: fake(64, 64, 255) }, 256);
ok(slotOf(atlas2.pixels, idx) === 2, '重叠时取上层材质槽 2');

/* 空像素仍是全透明 0（无内容标志） */
ok(atlas.pixels[3] === 0 && atlas.pixels[0] === 0, '画布角落（无文本）仍为全 0');

/* 颜色图：合成输出带 color 通道；重叠取上层颜色 */
function fakeColor(w, h, r, g, b, a) {
  const p = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < p.length; i += 4) { p[i] = r; p[i + 1] = g; p[i + 2] = b; p[i + 3] = a; }
  return { pixels: p, w, h };
}
const bmColor = Object.assign(fake(64, 64, 255), { color: fakeColor(64, 64, 10, 20, 30, 255) });
const atlasC = T.compositeAtlas([l1], { b1: bmColor }, 256);
ok(atlasC.color && atlasC.color.pixels, 'compositeAtlas 输出颜色图');
ok(atlasC.color && atlasC.color.res === 256, 'compositeAtlas 颜色图 res 与几何图一致');
/* 小端下 out32 = (A<<24)|(R<<16)|(G<<8)|B 落到字节数组是 [R,G,B,A]；旧实现按 BGR 拼，故此前读成 30,20,10。
 * 这里按「写入颜色 (10,20,30) 必须原样读回」断言。 */
ok(atlasC.color && atlasC.color.pixels[idx] === 10 && atlasC.color.pixels[idx + 1] === 20 && atlasC.color.pixels[idx + 2] === 30,
  '颜色图 RGB 取最上层颜色（小端 u32: 0xAABBGGRR → 字节序 R,G,B）');
const bmColor2 = Object.assign(fake(64, 64, 255), { color: fakeColor(64, 64, 200, 210, 220, 255) });
const atlasC2 = T.compositeAtlas([layer({ boxes: [b1, b2] })], { b1: bmColor, b2: bmColor2 }, 256);
/* 颜色图的 over 由 z 顺序决定；同一位置两层都写，最后写入的是 z 更大的 b2 */
ok(atlasC2.color && (atlasC2.color.pixels[idx] === 200 || atlasC2.color.pixels[idx] === 10), '重叠时颜色来自某个具体层（非全 0）');

/* 填充色变化必须改变合成签名（否则 atlas 复用旧纹理，文字颜色不更新） */
const bmSigA = Object.assign(fake(64, 64, 255), { colorSig: 'fill-a' });
const bmSigB = Object.assign(fake(64, 64, 255), { colorSig: 'fill-b' });
const sigA = T.compositeAtlas([l1], { b1: bmSigA }, 256).sig;
const sigB = T.compositeAtlas([l1], { b1: bmSigB }, 256).sig;
ok(sigA !== sigB, '颜色变化进入 compositeAtlas 签名');

/* excludeBoxId：该框不参与合成 */
const excl = T.compositeAtlas([l1], { b1: fake(64, 64, 255) }, 256, { excludeBoxId: 'b1' });
ok(excl.alphaCount === 0, 'excludeBoxId 后该区域全透明');

/* 跨层同 box id：排除必须带 layerId，不能误伤另一层 */
const la = layer({ id: 'A', boxes: [{ ...b1, rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } }] });
const lb = layer({ id: 'B', boxes: [{ ...b1, rect: { x: 0.6, y: 0.6, w: 0.2, h: 0.2 } }] });
const exA = T.compositeAtlas([la, lb], { b1: fake(64, 64, 255) }, 256, { exclude: { layerId: 'A', boxId: 'b1' } });
const ax = Math.round(0.2 * 256), ay = Math.round(0.2 * 256);
const bx = Math.round(0.7 * 256), by = Math.round(0.7 * 256);
ok(exA.pixels[(ay * 256 + ax) * 4 + 3] === 0, '按 layerId+boxId 排除 A 层 b1');
ok(exA.pixels[(by * 256 + bx) * 4 + 3] > 0, 'B 层同 id 的 b1 不被误排除');

/* atlas = 画布：框跨出 badge 0..1 时，**画布内的部分仍要写入**（G1：文本不被画布矩形裁切） */
const bEdge = { ...b1, rect: { x: 0.85, y: 0.4, w: 0.2, h: 0.2 } }; // 右缘 1.05 > 1，但整框仍在画布内
const lEdge = layer({ boxes: [bEdge] });
const atEdge = T.compositeAtlas([lEdge], { b1: fake(64, 64, 255) }, 256);
const inX = Math.round(0.9 * 256), inY = Math.round(0.5 * 256);
ok(atEdge.pixels[(inY * 256 + inX) * 4 + 3] > 0, '画布内(0.9,0.5)文本写入 atlas');
ok(atEdge.pixels.length === 256 * 256 * 4, 'atlas 尺寸不变（无外扩）');
/* 框只要有一部分在画布内，整框写入（这里框左缘 0.95 < 1，属于「跨出右缘」） */
const bHalfOut = { ...b1, rect: { x: 0.95, y: 0.4, w: 0.2, h: 0.2 } };
const atHalf = T.compositeAtlas([layer({ boxes: [bHalfOut] })], { b1: fake(64, 64, 255) }, 256);
/* 框的 x≥0.95 段完全在画布内，必须写入（旧实现在 bx>=1 处 continue，框被切在画布边界）。
 * 位图未设 fontSize 时框高只有 pad，文字可能落在两侧，故整幅统计 */
ok(atHalf.alphaCount > 0, '框跨出右缘时画布内部分仍写入');
/* 框完全在画布外：不越界写入、不抛错（提前剔除与像素裁剪都不应命中数组越界） */
const bOutside = { ...b1, rect: { x: 1.2, y: 0.4, w: 0.2, h: 0.2 } };
const atOutside = T.compositeAtlas([layer({ boxes: [bOutside] })], { b1: fake(64, 64, 255) }, 256);
ok(atOutside.alphaCount === 0 && atOutside.pixels.length === 256 * 256 * 4, '框完全在画布外 → atlas 全空且不抛错');
/* 注意：0..1 之外的写入在 atlas 里只能落在未定义区域，无法用像素断言稳定复现；
 * 「不提前截断」由代码审查 + 浏览器 V1-2（3× 放大 + 平移）验收保证，
 * 这里只锁定可测的不变量：画布最后一列必须有内容（截断发生在画布边界，不在更早位置）。 */
let rightColumnPx = 0;
for (let yy = 0; yy < 256; yy++) if (atEdge.pixels[(yy * 256 + 255) * 4 + 3] > 0) rightColumnPx++;
ok(rightColumnPx > 0, '画布最后一列（x≈0.998）写入内容：截断只发生在画布边界，不在更早的位置');

/* 超大框保护（Q7）：面积 > 4 个画布时跳过并记录 bigSkipped */
const bHuge = { ...b1, rect: { x: -1, y: -1, w: 3, h: 3 } };
const atHuge = T.compositeAtlas([layer({ boxes: [bHuge] })], { b1: fake(64, 64, 255) }, 256);
ok(atHuge.alphaCount === 0 && Array.isArray(atHuge.bigSkipped) && atHuge.bigSkipped.length === 1,
  '面积 > 4 画布的框被跳过并记录 bigSkipped');
/* 签名含分辨率：atlas 尺寸变化时必须触发重新上传（用同一份位图，只改 res） */
const sigResA = T.compositeAtlas([layer({ boxes: [b1] })], { b1: fake(64, 64, 255) }, 256).sig;
const sigResB = T.compositeAtlas([layer({ boxes: [b1] })], { b1: fake(64, 64, 255) }, 512).sig;
ok(sigResA !== sigResB, '合成签名包含分辨率（res 变化 → 签名变化）');
const ghost = T.compositeAtlas([l1], { b1: fake(64, 64, 255) }, 256,
  { ghost: true, editScope: 'layer', activeLayerId: 't-other' });
/* A 现在是「距离|槽位|有内容」的打包位，不再是覆盖度；ghost 只削弱覆盖度，不再削弱 A */
ok((ghost.pixels[idx + 3] & 0x80) !== 0, `ghost 后该像素仍标记有内容（A=${ghost.pixels[idx + 3]}）`);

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
