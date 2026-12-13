/*!
 * test-text-material-uptake.cjs — 文本材质「取色链路」端到端（2026-12-03 第三轮）
 *
 * 真实故障：除平涂外所有文本材质都渲染成白色。
 * 根因：textFilter 的 uRegionLut 初始值是 PIXI.Texture.WHITE 占位纹理；
 *       切换文本材质时只重建图集、从未调用 applyRegionTextures() 重传 LUT，
 *       于是 flatLutFetch 从白纹理取到的色带全是白色。
 *
 * 本测试把整条链路在 Node 里跑一遍（不依赖 GPU）：
 *   LUT 打包 → 图集 A 通道写槽位 → 片元公式解槽位 → flatShade 取槽 → 色带非白
 *
 * 运行：node test-text-material-uptake.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = __dirname;

const sandbox = { window: { Badge: {} }, console };
sandbox.window.window = sandbox.window;
sandbox.document = { createElement() { const c = {}; c.getContext = () => null; return c; } };
const ctx = vm.createContext(sandbox);
for (const f of ['js/materials.js', 'js/regionize.js', 'js/sdf.js', 'js/text-layout.js',
  'js/text-layout-v4.js', 'js/text-warp.js', 'js/text-layers.js', 'js/text-bake.js']) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
}
const B = sandbox.window.Badge;
const M = B.materials, RZ = B.regionize, T = B.textBake;

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };

const liveMat = M.sanitize(Object.assign({}, M.PRESETS.gold, { key: 'gold' }));
const lut = RZ.regionLutPixels(null, liveMat);
const P = lut.pixels;

/* 片元公式：flatLutFetch(s, i) —— 第 2 行、stride 6 */
const flatLutFetch = (s, i) => {
  const b = ((2 * 256) + Math.round(s) * 6 + Math.round(i)) * 4;
  return [P[b] / 255, P[b + 1] / 255, P[b + 2] / 255, P[b + 3] / 255];
};

/* 走一遍图集：返回解出的槽位 */
function atlasSlot(materialSlot) {
  const src = new Uint8ClampedArray(16 * 16 * 4);
  for (let i = 0; i < src.length; i += 4) { src[i] = 200; src[i + 3] = 255; }
  const at = T.compositeAtlas(
    [{ id: 't1', type: 'text', visible: true, z: 10, opacity: 1, boxes: [{
      id: 'b1', z: 0, visible: true, rotation: 0, material: materialSlot,
      rect: { x: 0.1, y: 0.1, w: 0.4, h: 0.4 },
    }] }],
    { 't1:b1': { pixels: src, w: 16, h: 16 } }, 64);
  for (let p = 0; p < 64 * 64; p++) {
    const a = at.pixels[p * 4 + 3];
    if (a) return Math.min(15, Math.max(0, Math.floor((a - 128) / 8)));
  }
  return -1;
}

/* ---------- 1. 每个槽位都能取到自己的色带，且不是白色 ---------- */
const SEVEN = M.KEYS;
for (const k of SEVEN) {
  const slot = M.SLOT_OF[k];
  const decoded = atlasSlot(slot);
  ok(decoded === slot, `${k}: 图集解出的槽位 = ${slot}（实际 ${decoded}）`);
  const s = decoded < 0.5 ? 7 : decoded;
  const c0 = flatLutFetch(s, 0).slice(0, 3);
  const c2 = flatLutFetch(s, 2).slice(0, 3);
  const white = c0.every(v => v > 0.97) && c2.every(v => v > 0.97);
  ok(!white, `${k}(${slot}) 取到的色带不是白色（C0=${c0.map(v => v.toFixed(2))}, C2=${c2.map(v => v.toFixed(2))}）`);
  /* 必须与自己的预设一致（证明取到的是本材质，不是别的槽） */
  const want = M.PRESETS[k].flatStops[0].rgb;
  ok(c0.every((v, i) => Math.abs(v - want[i]) <= 1 / 255 + 1e-9),
    `${k} C0 与预设一致（实际 ${c0.map(v => v.toFixed(3))}，期望 ${want.map(v => v.toFixed(3))}）`);
}

/* ---------- 2. 槽 0（跟随）走 INHERIT 槽 7 = 当前图案材质 ---------- */
{
  const decoded = atlasSlot(0);
  ok(decoded === 0, `槽 0 图集解出 0（实际 ${decoded}）`);
  const s = decoded < 0.5 ? 7 : decoded;
  const c0 = flatLutFetch(s, 0).slice(0, 3);
  const want = liveMat.flatStops[0].rgb;   /* liveMat = gold */
  ok(c0.every((v, i) => Math.abs(v - want[i]) <= 1 / 255 + 1e-9),
    `槽 0（跟随）取到 current 图案材质的色带（实际 ${c0.map(v => v.toFixed(3))}）`);
}

/* ---------- 3. 槽 7（平涂）不进入 flatShade，但 LUT 必须有合法数据（不被当材质） ---------- */
{
  const f0 = flatLutFetch(7, 0);
  ok(f0.every(v => Number.isFinite(v)), '槽 7 的 LUT 数据可读（平涂走独立分支，不读色带）');
}

/* ---------- 4. 静态契约：材质切换与启动都必须重传 LUT ---------- */
{
  const main = fs.readFileSync(path.join(ROOT, 'js', 'main.js'), 'utf8');
  ok(/rendererReady = true;[\s\S]{0,600}?applyRegionTextures\(\);/.test(main),
    '渲染器就绪后立刻上传一次文本 LUT（否则初始即为 WHITE 占位）');
  const bootIdx = main.indexOf('function boot(');
  ok(bootIdx > 0 && /addPattern\(NS\.sampleSvg[\s\S]{0,400}?applyRegionTextures\(\);/.test(main.slice(bootIdx)),
    '内置示例载入后再对齐一次 LUT（INHERIT 槽跟随当前图案材质）');
}

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
