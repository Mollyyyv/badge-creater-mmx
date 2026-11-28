#!/usr/bin/env node
'use strict';
/*
 * test-text-atlas-contract.cjs — 文本 atlas 的通道契约（CPU 打包 ↔ GLSL 解包）
 *
 * 真机症状：①材质选不动 ②六种材质的文本没有金属感/立体感 ③平涂阴影完全不显示。
 * 根因链条（本轮定位）：
 *   uTextTex 用 LINEAR 过滤，PixiJS 的纹理上传会 **预乘 alpha**；旧 atlas 的 R=距离、G=槽位
 *   绝大多数像素是 0，PMA 之后 RGB 被打成 0 ⇒ 片元读到的距离恒 0、槽位恒 0
 *   ⇒ 槽位 0 = 跟随图案层（不是平涂）、距离 0 = 法线全平（没有金属感）、阴影长度为 0（不显示）。
 *
 * 本测试把「打包 → 按片元公式解包」整条链路在 Node 里跑一遍，
 * 并把脚本执行顺序（text-bake.js 必须早于 text-layers.js）一并锁死。
 */
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;

let pass = 0;
const fails = [];
function ok(cond, name) { if (cond) { pass++; return; } fails.push(name); console.error('  \u2717 ' + name); }

/* ---------- 1. 脚本顺序：text-bake 里的 BASE 依赖 text-layers 已定义的常量？ ---------- */
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const order = (html.match(/<script src="js\/([^"]+)"/g) || []).map(s => s.replace(/.*js\//, '').replace(/"/g, ''));
ok(order.indexOf('text-layers.js') >= 0 && order.indexOf('text-bake.js') >= 0, '两个文本脚本都在 index.html 里');
/* text-bake 在模块顶层求值 `const BASE = ...`。若它引用了 text-layers 的导出，
 * 必须先加载 text-layers（顺序写反会得到 ReferenceError，整个脚本失效）。 */
const bakeSrc = fs.readFileSync(path.join(ROOT, 'js/text-bake.js'), 'utf8');
const head = bakeSrc.slice(0, bakeSrc.indexOf('function '));
const usesLate = /NS\.textLayers/.test(head);
ok(!usesLate || order.indexOf('text-layers.js') < order.indexOf('text-bake.js'),
  '顶层求值若依赖 NS.textLayers，则 text-layers.js 必须先加载（' + (usesLate ? '有依赖' : '无依赖') + '）');

/* ---------- 2. 打包 → 解包往返 ---------- */
const sandbox = { window: { Badge: {} } };
sandbox.window.window = sandbox.window;
sandbox.document = { createElement() { const c = {}; c.getContext = () => null; return c; } };
sandbox.console = console;
const vm = require('vm');
const ctx = vm.createContext(sandbox);
for (const f of ['js/sdf.js', 'js/text-layout.js', 'js/text-layout-v4.js', 'js/text-warp.js', 'js/text-layers.js', 'js/text-bake.js']) {
  const p = path.join(ROOT, f);
  if (!fs.existsSync(p)) continue;
  vm.runInContext(fs.readFileSync(p, 'utf8'), ctx, { filename: f });
}
const T = sandbox.window.Badge.textBake;
ok(!!T && typeof T.compositeAtlas === 'function', 'text-bake.js 在正确顺序下可用（BASE/依赖都已就绪）');

function fakeMask(w, h, alpha) {
  const p = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < p.length; i += 4) { p[i] = alpha; p[i + 3] = alpha; }
  return { pixels: p, w, h };
}

/* 片元公式（index.html#textDistAt / textSlotAt），逐字转写 */
const textDistAt = (rgb, a, uTextDistUv) => ((rgb[2] / 255 * 255 + 0.5) / 127) * uTextDistUv;
const textSlotAt = a => Math.floor(a * 255 / 8) - Math.floor(a * 255 / 64) * 8;

[0, 1, 2, 3, 4, 5, 6, 7].forEach(slot => {
  const b = { id: 'b', z: 0, visible: true, rotation: 0, material: slot, rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } };
  const l = { id: 't', type: 'text', visible: true, z: 10, opacity: 1, boxes: [b] };
  const at = T.compositeAtlas([l], { b: fakeMask(32, 32, 255) }, 128);
  const c = Math.round(0.15 * 128);
  const i = (c * 128 + c) * 4;
  const px = at.pixels.slice(i, i + 4);
  ok(px[0] === 255 && px[1] === 255 && px[2] === 255,
    `槽位 ${slot}：R/G/B 全 255（PMA 恒等，实际 ${Array.from(px.slice(0, 3)).join(',')}）`);
  ok(textSlotAt(px[3] / 255) === slot, `槽位 ${slot}：A 解包回来的槽位一致（实际 ${textSlotAt(px[3] / 255)}）`);
  const d = textDistAt(px, px[3] / 255, 0.05);
  ok(d > 0, `槽位 ${slot}：距离 > 0（实际 ${d.toFixed(4)}，为 0 说明法线全平/阴影无长度）`);
});

/* 槽位 0（跟随图案层）与槽位 7（平涂）必须能区分 */
const mk = m => {
  const b = { id: 'b', z: 0, visible: true, rotation: 0, material: m, rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } };
  const at = T.compositeAtlas([{ id: 't', type: 'text', visible: true, z: 10, opacity: 1, boxes: [b] }], { b: fakeMask(32, 32, 255) }, 128);
  const c = Math.round(0.15 * 128);
  return at.pixels[(c * 128 + c) * 4 + 3] / 255;
};
ok(textSlotAt(mk(0)) === 0, '槽位 0（跟随图案层）解包为 0');
ok(textSlotAt(mk(7)) === 7, '槽位 7（平涂）解包为 7，不会被钳到 6');

/* ---------- 3. 颜色子图字节序：必须 R,G,B,A ---------- */
function fakeColor(w, h, r, g, b) {
  const p = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < p.length; i += 4) { p[i] = r; p[i + 1] = g; p[i + 2] = b; p[i + 3] = 255; }
  return { pixels: p, w, h };
}
const bmC = Object.assign(fakeMask(32, 32, 255), { color: fakeColor(32, 32, 200, 120, 40) });
const atC = T.compositeAtlas(
  [{ id: 't', type: 'text', visible: true, z: 10, opacity: 1, boxes: [{ id: 'b', z: 0, visible: true, rotation: 0, material: 7, rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } }] }],
  { b: bmC }, 128);
const cc = Math.round(0.15 * 128);
const ci = (cc * 128 + cc) * 4;
ok(atC.color.pixels[ci] === 200 && atC.color.pixels[ci + 1] === 120 && atC.color.pixels[ci + 2] === 40,
  `颜色子图字节序为 R,G,B（实际 ${Array.from(atC.color.pixels.slice(ci, ci + 3)).join(',')}；写反会让金变蓝）`);
ok(atC.color.pixels[ci + 3] === 255, '颜色子图 A = 255（字面）');

/* ---------- 4. GLSL 解包与上面的 JS 公式一致 ---------- */
const tag = html.match(/<script type="x-shader\/x-fragment"[^>]*>/)[0];
const frag = html.slice(html.indexOf(tag) + tag.length, html.indexOf('</script>', html.indexOf(tag)));
ok(/float textDistAt\(vec2 uv\)\s*\{[^}]*\.b\s*\*\s*255\.0/.test(frag), 'GLSL textDistAt 从 B 通道读距离');
ok(/float textSlotAt\(vec2 uv\)\s*\{[^}]*a\s*\*\s*255\.0\s*\/\s*8\.0/.test(frag), 'GLSL textSlotAt 从 A 通道按 >>3 & 7 取槽位');
ok(!/\.g\s*\*\s*255\.0\s*\+\s*0\.5\),\s*0\.0,\s*7\.0/.test(frag), '片元不再从旧 G 通道读槽位');

console.log('\n' + pass + ' 项通过，' + fails.length + ' 项失败');
if (fails.length) process.exit(1);
