/*!
 * test-text-shadow.cjs — 文本阴影（单层灰色复制偏移）：参数换算 / 偏移 / 常量表 / 片元契约
 *
 * 模型（见 plan/2026-11-28_.../02-text-shadow-simple.md）：
 *   阴影 = 文本副本沿「光源对面」偏移一次采样得到的覆盖度。
 *   方位角定方向 dir = −normalize(L.xy)；仰角定距离 dist = maxDist × cos(仰角)。
 *
 * 运行：node test-text-shadow.cjs   （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;

global.window = { Badge: {} };
(0, eval)(fs.readFileSync(path.join(ROOT, 'js', 'lighting.js'), 'utf8'));
(0, eval)(fs.readFileSync(path.join(ROOT, 'js', 'text-shadow.js'), 'utf8'));
const NS = global.window.Badge;
const S = NS.textShadow;
const L = NS.lighting;

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };
const near = (a, b, eps) => Math.abs(a - b) <= (eps == null ? 1e-6 : eps);

if (!S) { console.error('FAIL: NS.textShadow 未导出'); process.exit(1); }

/* ---------- 1. 常量表 ---------- */
const C = S.CONST;
ok(C.maxDistPx === 48, 'CONST.maxDistPx = 48');
ok(C.maxDistCap === 120, 'CONST.maxDistCap = 120');
ok(C.alphaDefault === 0.55, 'CONST.alphaDefault = 0.55');
ok(C.alphaCap === 0.8, 'CONST.alphaCap = 0.8');
ok(Array.isArray(C.grayDefault) && C.grayDefault.join(',') === '0.45,0.45,0.45', 'CONST.grayDefault 灰色');
ok(C.ratioToPx === 80, 'CONST.ratioToPx = 80（旧 maxLenRatio 迁移）');

/* ---------- 2. params：旧 key 换算 + 范围 clamp ---------- */
const p0 = S.params({});
ok(p0.on === true && near(p0.maxDistPx, 48) && near(p0.alpha, 0.55) && p0.color.join(',') === '0.45,0.45,0.45', '默认参数 48/0.55/灰');
ok(near(p0.offsetUv[0], 0) && near(p0.offsetUv[1], 0), '默认 offset 0');
const p1 = S.params({ maxDist: 100 });
ok(near(p1.maxDistPx, 100), '新 key maxDist=100 → 100px');
const p2 = S.params({ maxLenRatio: 0.6 });
ok(near(p2.maxDistPx, 48), '旧 maxLenRatio=0.6 → 48px');
const p3 = S.params({ len: 96 });
ok(near(p3.maxDistPx, 96), '旧 len=96 → 96px');
const p4 = S.params({ maxDist: 999, alpha: 5 });
ok(near(p4.maxDistPx, 120) && near(p4.alpha, 0.8), '越界 clamp（maxDist 120、alpha 0.8）');
const p5 = S.params({ maxDist: -5 });
ok(near(p5.maxDistPx, 0), 'maxDist 下限 clamp 0');
const p6 = S.params({ color: [128, 128, 128] });
ok(near(p6.color[0], 128 / 255), 'color 128 → 归一化 0..1');
const p7 = S.params({ offsetX: 9, offsetY: -9 });
ok(near(p7.offsetUv[0], 1) && near(p7.offsetUv[1], -1), 'offset clamp ±1');

/* ---------- 3. project：单层偏移（方向 + 距离） ---------- */
/* 顶光：|L.xy|=0 → 距离 0、方向 (0,-1) */
const d0 = S.project([0, 0, 1], 48);
ok(near(d0.distUv, 0) && near(d0.dirUv[0], 0) && near(d0.dirUv[1], -1), '顶光：距离 0、方向 (0,-1)');
/* 仰角 45°：|L.xy|=cos45≈0.7071 → distPx = 48×0.7071 */
const t45 = 45 * Math.PI / 180;
const d1 = S.project([0, Math.cos(t45), Math.sin(t45)], 48);
ok(near(d1.distUv, 48 * Math.cos(t45) / 2048, 1e-6), `仰角45°：distPx = 48×cos45（实际 ${(d1.distUv * 2048).toFixed(3)}）`);
ok(near(d1.dirUv[1], -1, 1e-6), '光来自下方 → 阴影朝上 (0,-1)');
/* 侧向光：方向 = 光源反方向 */
const d2 = S.project([0.5, -0.5, Math.SQRT1_2], 48);
ok(near(d2.dirUv[0], -Math.SQRT1_2, 1e-6) && near(d2.dirUv[1], Math.SQRT1_2, 1e-6), '光在左下 → 阴影方向右上');
/* 仰角越斜（越小）偏移越大：仰角 10° vs 80° */
const t10 = 10 * Math.PI / 180, t80 = 80 * Math.PI / 180;
const dLow = S.project([0, Math.cos(t10), Math.sin(t10)], 48);
const dHigh = S.project([0, Math.cos(t80), Math.sin(t80)], 48);
ok(dLow.distUv > dHigh.distUv, '仰角 10° 的偏移 > 80°（越斜越大）');

/* ---------- 4. azElFromPointer（光照读数，未改） ---------- */
const a1 = L.azElFromPointer(0, 0);
ok(near(a1.azimuth, 0) && near(a1.elevation, 90), '指针在圆心 → 仰角 90°');
const a2 = L.azElFromPointer(1, 0);
ok(near(a2.azimuth, 90) && near(a2.elevation, 0), '指针在右侧 → 方位 90°、仰角 0°');

/* ---------- 5. 片元契约 ---------- */
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const frag = html.match(/<script type="x-shader\/x-fragment" id="badge-fragment-shader">([\s\S]*?)<\/script>/)[1];
const body = frag.replace(/\/\*[\s\S]*?\*\//g, ' ');
/* 2026-12-03 v2：阴影实现随文本 Pass 迁到独立片元（shadowMask / uLightDir2） */
const tFrag = html.match(/<script type="x-shader\/x-fragment" id="text-fragment-shader">([\s\S]*?)<\/script>/)[1];
const tbody = tFrag.replace(/\/\*[\s\S]*?\*\//g, ' ');
ok(/float shadowMask\(vec2 uv\)/.test(tbody), 'shadowMask 单参函数存在（文本片元内）');
ok(/uTextShadowMaxDist \* hl/.test(tbody), '距离 = uTextShadowMaxDist × hl（cos 仰角）');
ok(/-h \/ max\(hl, 1e-4\)/.test(tbody) || /-h \/ hl/.test(tbody), '方向 = −normalize(uLightDir2)');
ok(/uv - dir \* distUv/.test(tbody), '单次采样 uv − dir·distUv');
ok(/\.g \* uTextShadowAlpha/.test(tbody), '覆盖度读 G 通道 × alpha');
ok(!/textShadowTrace/.test(tbody) && !/textShadowProj/.test(tbody), 'ray-march/textShadowProj 已移除');
ok(!/uTextShadowLenMax/.test(tFrag) && !/uTextShadowBlur/.test(tFrag) && !/uTextShadowLightOn/.test(tFrag), '旧 uniform 已移除');
void body;

/* ---------- 6. shader.js：uniform 默认值 ---------- */
const shaderSrc = fs.readFileSync(path.join(ROOT, 'js', 'shader.js'), 'utf8');
ok(/uTextShadowMaxDist: 48/.test(shaderSrc) && /uTextShadowColor: \[0\.45, 0\.45, 0\.45\]/.test(shaderSrc),
  'createUniforms 写入 maxDist + 灰色默认');
ok(!/uTextShadowLenMax/.test(shaderSrc) && !/uTextShadowBlur/.test(shaderSrc), '旧默认值已移除');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
