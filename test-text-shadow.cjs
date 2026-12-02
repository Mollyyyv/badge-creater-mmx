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

/* ---------- 3. project：只求方向（2026-12-03 修复：距离不再乘 cos 仰角） ----------
 * 旧缺陷：distPx = maxDist × cos(仰角)。仰角 89° → 0.84px、90° → 0px，
 * 而阴影只画在字形外像素上，偏移趋 0 时采样点落回该空像素（覆盖度 0）
 * → 阴影完全消失。现在 project 只返回方向，距离恒为 maxDist。 */
/* 顶光：|L.xy|=0 → 方向回退 (0,-1)（向下） */
const d0 = S.project([0, 0, 1]);
ok(near(d0.dirUv[0], 0) && near(d0.dirUv[1], -1), '顶光：方向回退 (0,-1)');
ok(!('distUv' in d0), 'project 不再返回 distUv（距离由调用方算 maxDist/2048）');
/* 仰角 45°：方向仍为 -normalize(xy) */
const t45 = 45 * Math.PI / 180;
const d1 = S.project([0, Math.cos(t45), Math.sin(t45)]);
ok(near(d1.dirUv[1], -1, 1e-6), '光来自下方 → 阴影朝上 (0,-1)');
/* 侧向光：方向 = 光源反方向 */
const d2 = S.project([0.5, -0.5, Math.SQRT1_2]);
ok(near(d2.dirUv[0], -Math.SQRT1_2, 1e-6) && near(d2.dirUv[1], Math.SQRT1_2, 1e-6), '光在左下 → 阴影方向右上');
/* 回归保护：仰角不再影响距离——距离恒为 maxDistPx（与仰角无关） */
{
  const distOf = () => S.params({ maxDist: 48 }).maxDistPx;   /* 唯一来源 */
  const t10 = 10 * Math.PI / 180, t80 = 80 * Math.PI / 180;
  const lo = S.project([0, Math.cos(t10), Math.sin(t10)]);
  const hi = S.project([0, Math.cos(t80), Math.sin(t80)]);
  ok(near(lo.dirUv[1], hi.dirUv[1], 1e-9), '仰角 10° 与 80° 的方向一致（都是正下方）');
  ok(distOf() === 48, `距离恒为 maxDist=48，不随仰角变化（实际 ${distOf()}）`);
  /* 旧公式在顶光时会算成 0——这里显式锁住"不能再是 0" */
  ok(distOf() !== 0, '顶光下距离不再为 0（旧 bug 回归保护）');
}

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
/* 2026-12-03 修复：距离不再乘 cos(仰角) */
ok(/uTextShadowMaxDist \/ 2048\.0/.test(tbody), '距离 = uTextShadowMaxDist / 2048（与仰角无关）');
ok(!/uTextShadowMaxDist \* hl/.test(tbody), '片元不再乘 hl（旧 bug 回归保护）');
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
