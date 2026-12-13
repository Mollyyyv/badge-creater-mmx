#!/usr/bin/env node
'use strict';
/*
 * test-text-atlas-domain.cjs — 文字可见性契约（v2：atlas 域恒为画布 0..1）
 *
 * 本文件替代 v1 的 test-text-clip-independence.cjs，因为 v1 的「扩 atlas 域」方案
 * 已被证明会破坏位图密度、导致**文字完全不可见**，现已回退。
 *
 * 背景（重要教训）：
 *   boxSize() 的烘焙密度是 R = maxSize / maxSide，只与框自身尺寸有关，与 atlas 的 res 无绑定。
 *   compositeAtlas 按「框内 UV → 画布 UV → atlas 像素（bx*res）」的 1:1 映射写位图，
 *   成立前提正是 atlas 域 ≡ 画布 0..1。v1 扩域后 dw ≠ 1 → 位图按错误密度写入 → 字形塌缩。
 *
 * v2 契约：
 *   D1 atlas 域恒为 [0,0,1,1]；compositeAtlas 的像素坐标必须是 bx*res（不含域偏移）
 *   D2 非单位域被忽略并告警一次（防旧调用方把 atlas 写歪）
 *   D3 位图密度自检存在（偏差 > 2% 时告警一次）
 *   D4 文字在画布内任意位置都能写出像素（可见性）
 *   D5 文本片元不读底座裁切，且按画布 0..1 丢弃
 *   D6 拖拽半幅收敛到 0.62（文字不越出 atlas 域）
 *   D7 取景跨度钳制（防导出主体被缩成一点）
 *
 * 用法：node test-text-atlas-domain.cjs
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = __dirname;

let pass = 0;
const fails = [];
function ok(cond, name) {
  if (cond) { pass++; return; }
  fails.push(name);
  console.log('  X ' + name);
}
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');

/* ---------------- D1/D2/D3 文本图集契约（静态） ---------------- */
const tb = read('js/text-bake.js');
ok(/const px = \(bx \* res\) \| 0;/.test(tb), 'D1a 像素坐标 = bx*res（无域偏移）');
ok(/const py = \(by \* res\) \| 0;/.test(tb), 'D1b 像素坐标 = by*res');
ok(!/\(bx - dom\.x0\)/.test(tb), 'D1c 不再有域偏移表达式');
ok(/cx \+ hx < 0 \|\| cx - hx > 1/.test(tb), 'D1d 提前剔除用画布边界');
ok(/domains\.isUnit/.test(tb), 'D2a 存在单位域判定');
ok(/已忽略非单位域/.test(tb), 'D2b 非单位域给出告警');
ok(/checkDensity/.test(tb), 'D3 存在位图密度自检');

/* ---------------- D4/D5 片元 ---------------- */
const html = read('index.html');
const tm = html.match(/<script type="x-shader\/x-fragment" id="text-fragment-shader">([\s\S]*?)<\/script>/);
ok(!!tm, 'D5a 找到文本片元');
const tbody = (tm ? tm[1] : '').replace(/\/\*[\s\S]*?\*\//g, ' ');
ok(!/uBaseSdfTex|uBaseInnerTex|sharedClipDist|uClipMode|uBaseClip/.test(tbody),
  'D5b 文本片元不读任何底座裁切量');
ok(/badgeUv\.x < 0\.0 \|\| badgeUv\.x > 1\.0/.test(tbody), 'D5c 按画布 0..1 丢弃');
ok(/vec2 textUv = badgeUv \* uTextUvScale \+ uTextUvOffset/.test(tbody), 'D5d 保留映射入口（恒等）');

/* ---------------- D6 拖拽半幅 ---------------- */
const te = read('js/text-extent.js');
ok(/const TEXT_DRAG_LIMIT_UV = 0\.62;/.test(te), 'D6a 文本拖拽半幅 = 0.62');
ok(/function clampToDragBounds\(rect, rotation, limitUv\) \{[\s\S]*?TEXT_DRAG_LIMIT_UV/.test(te),
  'D6b clampToDragBounds 默认用文本半幅');
ok(/DRAG_LIMIT_UV, TEXT_DRAG_LIMIT_UV,/.test(te), 'D6c 图案半幅仍导出（未误伤图案层）');

/* ---------------- D7 取景钳制 ---------------- */
const mn = read('js/main.js').replace(/\r\n/g, '\n');
ok(/const EXTENT_MAX_SPAN_UV = 1\.2;/.test(mn), 'D7a 取景跨度上限 1.2（由 0.6 倍 display 要求反推）');
ok(/function clampExtentSpan\(e\)/.test(mn), 'D7b 存在 clampExtentSpan');
ok(/return clampExtentSpan\(e \|\| \[0, 0, 1, 1\]\)/.test(mn), 'D7c layerExtentFrom 出口钳制（预览）');
ok(/return clampExtentSpan\(ext\);/.test(mn), 'D7d exportExtent 出口钳制（导出）');
ok(/function textAtlasDomain\(\) \{\n    return ATLAS_DOMAIN_UNIT;\n  \}/.test(mn),
  'D7e textAtlasDomain 恒返回单位域');

/* ---------------- 动态：atlas 写入与密度 ---------------- */
function mkCanvas(w, h) {
  const cv = { width: w || 0, height: h || 0 };
  cv.getContext = () => ({
    save() {}, restore() {}, translate() {}, rotate() {}, scale() {}, transform() {},
    clearRect() {}, fillRect() {}, strokeRect() {}, setLineDash() {}, drawImage() {},
    measureText: () => ({ width: 10 }),
    createImageData: (a, b) => ({ data: new Uint8ClampedArray(a * b * 4), width: a, height: b }),
    putImageData() {},
    set font(v) {}, get font() { return ''; },
    textAlign: '', textBaseline: '', fillStyle: '', strokeStyle: '', lineWidth: 1,
    globalAlpha: 1, globalCompositeOperation: '', shadowBlur: 0, shadowColor: '', shadowOffsetX: 0, shadowOffsetY: 0,
    fillText() {}, strokeText() {},
  });
  cv.toDataURL = () => 'data:,';
  return cv;
}

{
  const warnings = [];
  const sandbox = {
    window: null,
    console: { log() {}, warn: (...a) => warnings.push(a.join(' ')), error() {} },
    document: { createElement: t => mkCanvas(64, 64), addEventListener() {}, readyState: 'complete' },
    performance: { now: () => Date.now() },
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  const files = ['js/text-warp.js', 'js/text-layout.js', 'js/text-layout-v4.js', 'js/text-materials.js',
    'js/text-layers.js', 'js/text-extent.js', 'js/text-bake.js'];
  for (const f of files) {
    try { vm.runInContext(read(f), sandbox, { filename: f }); } catch (e) { /* 桩不足的模块忽略 */ }
  }
  const NS = sandbox.Badge;
  const T = NS && NS.textBake;
  ok(!!(T && T.compositeAtlas), 'E0 text-bake 已加载');

  if (T && T.compositeAtlas) {
    const mk = (rect, px) => ({
      id: 'b1', z: 0, visible: true, rotation: 0, material: 0, heightOffset: 0,
      rect, layout: { kind: 'straight' }, content: 'A',
      fill: { type: 'solid', color: '#fff' }, stroke: {}, shadow: {}, outline: {},
      font: 'sans-serif', weight: 'normal', fontSize: 48,
    });
    const solid = (w, h) => {
      const d = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < d.length; i += 4) { d[i + 3] = 255; }
      return { w, h, pixels: d, coverage: 1, version: 1 };
    };

    /* 框在画布中央（rect ∈ 0..1）→ 必须写出像素 */
    const bMid = mk({ x: 0.4, y: 0.4, w: 0.2, h: 0.2 });
    const r1 = T.compositeAtlas([{ id: 'L', visible: true, z: 0, opacity: 1, boxes: [bMid] }],
      { 'L:b1': solid(51, 51) }, 256);
    ok(r1.alphaCount > 0, 'D4a 画布中央的框写出像素（alphaCount=' + r1.alphaCount + '）');

    /* 框偏到画布右下角但仍然在 0..1 内 → 仍应写出像素 */
    const bEdge = mk({ x: 0.75, y: 0.75, w: 0.2, h: 0.2 });
    const r2 = T.compositeAtlas([{ id: 'L', visible: true, z: 0, opacity: 1, boxes: [bEdge] }],
      { 'L:b1': solid(51, 51) }, 256);
    ok(r2.alphaCount > 0, 'D4b 画布边角的框写出像素（alphaCount=' + r2.alphaCount + '）');

    /* 像素坐标 = bx*res：rect 中心 0.5 → atlas 中心 128 */
    const bCenter = mk({ x: 0.4, y: 0.4, w: 0.2, h: 0.2 });
    const r3 = T.compositeAtlas([{ id: 'L', visible: true, z: 0, opacity: 1, boxes: [bCenter] }],
      { 'L:b1': solid(51, 51) }, 256);
    const at = (n) => r3.pixels[(n * 256 + n) * 4 + 1]; // G 通道 = 覆盖度槽
    const idxC = (128 * 256 + 128) * 4;
    ok(r3.pixels[idxC + 3] > 0, 'D4c atlas 中心 (0.5,0.5) 有内容（坐标基为 bx*res）');

    /* 非单位域被忽略：结果应与单位域完全一致 */
    const r4 = T.compositeAtlas([{ id: 'L', visible: true, z: 0, opacity: 1, boxes: [bCenter] }],
      { 'L:b1': solid(51, 51) }, 256, { domain: { x0: 0, y0: 0, x1: 1.4, y1: 1 } });
    let same = r4.pixels.length === r3.pixels.length;
    if (same) for (let i = 0; i < r4.pixels.length; i++) if (r4.pixels[i] !== r3.pixels[i]) { same = false; break; }
    ok(same, 'D2c 非单位域被忽略，结果与单位域逐字节相同');
    ok(warnings.some(w => w.includes('已忽略非单位域')), 'D2d 忽略时给出告警');
  }
}

/* ---------------- 输出 ---------------- */
if (fails.length) {
  console.log('[text-atlas-domain] FAIL ' + fails.length + ' 项');
  process.exit(1);
}
console.log('[text-atlas-domain] PASS ' + pass + ' 项');
