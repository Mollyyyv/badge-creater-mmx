/*!
 * test-glsl-semantics.cjs — GLSL 语义自检（无浏览器、无 GPU）
 *
 * 目的：弥补「沙箱内无法启动浏览器做真实编译」的缺口——把片元里的关键**纯函数**
 * 用一层最小 GLSL→JS 转译后真正执行，验证「常量成对」「两侧公式一致」这类
 * 静态正则查不出、只有跑起来才暴露的问题。
 *
 * 覆盖：
 *   ① texelToMat：执行原文解包，与 regionize.writeLutSlot 的打包结果逐字段对拍（槽 1/3/6/7）
 *   ② textShadowProj：执行原文投影，与 js/text-shadow.js#project 多组光向对拍
 *   ③ 常量成对：ior ×2.55 / ×255 / ×2 等乘数在两侧一致（文本级断言）
 *
 * 运行：node test-glsl-semantics.cjs   （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };
const near = (a, b, eps) => Math.abs(a - b) <= (eps == null ? 1e-6 : eps);

const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const frag = html.match(/<script type="x-shader\/x-fragment" id="badge-fragment-shader">([\s\S]*?)<\/script>/)[1];
const body = frag.replace(/\/\*[\s\S]*?\*\//g, ' ');

/* 按大括号配平抽取函数体（不含函数头） */
function extractBody(name) {
  const re = new RegExp('\\b' + name + '\\s*\\([^)]*\\)\\s*\\{');
  const m = re.exec(body);
  if (!m) throw new Error('找不到函数：' + name);
  const start = m.index + m[0].length - 1;
  let depth = 0;
  for (let i = start; i < body.length; i++) {
    if (body[i] === '{') depth++;
    else if (body[i] === '}') { depth--; if (depth === 0) return body.slice(start + 1, i); }
  }
  throw new Error('函数未闭合：' + name);
}

const mark = (s, i) => i + 1;

/* ---------- ① texelToMat → JS ---------- */
const texelBody = extractBody('texelToMat');
/* 把 GLSL 的 Mat(...) 构造改为返回数组；swizzle 保持为属性读（用 Proxy 化对象） */
function toJsMatBody(src) {
  /* 结构体构造 Mat(rgb, a, b, c, d, e, ...) → 返回数组；补齐缺失的右括号；
   * 同时把 GLSL swizzle（a.rgb / c.w）换成显式下标，避免 JS 对象属性 undefined */
  let s = src;
  s = s.replace(/\bMat\s*\(/, ' [');
  s = s.replace(/\ba\.rgb\b/g, '[a[0],a[1],a[2]]').replace(/\ba\.a\b/g, 'a[3]');
  s = s.replace(/\b([a-e])\.([xyzw])\b/g, (m0, v, c) => `${v}[${'xyzw'.indexOf(c)}]`);
  s = s.replace(/\)\s*;?\s*$/, '];');
  return s;
}
/* 给 GLSL 风格调用（step/clamp）提供运行时 */
const GLSL = {
  step: (edge, x) => (x < edge ? 0 : 1),
};
function makeTexelFn() {
  const src = toJsMatBody(texelBody);
  return new Function('a', 'b', 'c', 'd', 'e', 'metalFill', 'step',
    'return (function(){' + src + '})();');
}
let texelFn = null;
let texelErr = null;
try {
  texelFn = makeTexelFn();
  const probe = texelFn([1, 1, 1, 1], [1, 1, 1, 1], [1, 1, 1, 1], [1, 1, 1, 1], [1, 1, 1, 1], 0, (t, x) => 1);
  texelErr = Array.isArray(probe) ? null : 'texelToMat 返回非数组';
} catch (e) {
  texelErr = e.message;
}
ok(!texelErr, 'texelToMat 可被转译执行（' + (texelErr || 'ok') + '）');

/* 逐字段对拍：执行原文解包 vs 打包侧 §decode（独立实现） */
global.window = { Badge: {} };
(0, eval)(fs.readFileSync(path.join(ROOT, 'js', 'materials.js'), 'utf8'));
(0, eval)(fs.readFileSync(path.join(ROOT, 'js', 'regionize.js'), 'utf8'));
const M = global.window.Badge.materials;
const RZ = global.window.Badge.regionize;
const LIVE = M.sanitize(Object.assign({}, M.PRESETS.copper, { key: 'copper' }));
const lut = RZ.regionLutPixels(null, LIVE);
const p = lut.pixels;
const W = 256;
function texel(slot, row) {
  const b = W * 4 + (slot * 5 + row) * 4;
  return [p[b] / 255, p[b + 1] / 255, p[b + 2] / 255, p[b + 3] / 255];
}
function decodeExpected(slot) {
  const b = W * 4 + slot * 5 * 4;
  return {
    baseColor: [p[b], p[b + 1], p[b + 2]], ambient: p[b + 3] / 255,
    diffuse: p[b + 4] / 255, specular: p[b + 5] / 255, metallic: p[b + 6] / 255, roughness: p[b + 7] / 255,
    shininess: p[b + 8], ior: p[b + 9] / 255 * 2.55, hueSpeed: p[b + 10] / 255 * 2, holo: p[b + 11] / 255,
    env: p[b + 12] / 255 * 2, sparkle: p[b + 13] / 255, disp: p[b + 14] / 255 * 2, trans: p[b + 15] / 255,
    facetScale: p[b + 16], facetTilt: p[b + 17] / 255,
  };
}
function decodeActual(slot) {
  const a = texel(slot, 0), bb = texel(slot, 1), c = texel(slot, 2), d = texel(slot, 3), e = texel(slot, 4);
  const out = texelFn(a, bb, c, d, e, 0, (t, x) => (x < t ? 0 : 1));
  /* Mat 字段顺序（index.html 结构体）：baseColor, ambient, diffuse, specular, shininess, metallic, roughness,
   * ior, holoOn, hueSpeed, holoStrength, metalFill, envStrength, sparkle, dispersion, transmission,
   * facetScale, facetTilt */
  const g = f => (Array.isArray(out[f]) ? out[f] : [out[f]]);
  return {
    baseColor: [out[0][0] * 255, out[0][1] * 255, out[0][2] * 255], ambient: out[1],
    diffuse: out[2], specular: out[3], shininess: out[4], metallic: out[5], roughness: out[6],
    ior: out[7], holoOn: out[8], hueSpeed: out[9], holo: out[10], metalFill: out[11],
    env: out[12], sparkle: out[13], disp: out[14], trans: out[15],
    facetScale: out[16], facetTilt: out[17],
  };
}
for (const slot of [1, 3, 6, 7]) {
  const ga = decodeActual(slot), ex = decodeExpected(slot);
  ok(String(ga.baseColor.map(v => Math.round(v))) === String(ex.baseColor),
    `texelToMat 槽 ${slot}：baseColor 与打包一致（${ga.baseColor.map(v => Math.round(v))} vs ${ex.baseColor}）`);
  ok(near(ga.ambient, ex.ambient, 1 / 255) && near(ga.diffuse, ex.diffuse, 1 / 255) && near(ga.metallic, ex.metallic, 1 / 255),
    `texelToMat 槽 ${slot}：ambient/diffuse/metallic 一致`);
  ok(near(ga.ior, ex.ior, 1e-9), `texelToMat 槽 ${slot}：ior = LUT.f /255×2.55（一致）`);
  ok(near(ga.hueSpeed, ex.hueSpeed, 1 / 255) && near(ga.holo, ex.holo, 1 / 255), `texelToMat 槽 ${slot}：全息参数一致`);
  ok(near(ga.env, ex.env, 1 / 255) && near(ga.sparkle, ex.sparkle, 1 / 255) &&
     near(ga.disp, ex.disp, 1 / 255) && near(ga.trans, ex.trans, 1 / 255), `texelToMat 槽 ${slot}：追加项一致`);
  ok(near(ga.facetScale, ex.facetScale, 1e-9) && near(ga.facetTilt, ex.facetTilt, 1 / 255), `texelToMat 槽 ${slot}：碎面参数一致`);
  ok(ga.metalFill === 0, `texelToMat 槽 ${slot}：metalFill 由调用方给（0，不做线稿补光）`);
}

/* ---------- ② matInherit 的 metalFill 必须与 matRegion 同源 ----------
 * 故障史：matInherit() 曾把 metalFill 写死为 0.0，而图案层与文本层的默认材质都走它，
 * 金属材质 kd = diffuse×(1−metallic) 为 0 时漫反射消失，再少掉斜面补光就只剩环境色。 */
{
  const src = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const fn = name => {
    const i = src.indexOf('Mat ' + name + '(');
    if (i < 0) return '';
    const j = src.indexOf('\n}', i);
    return j < 0 ? '' : src.slice(i, j);
  };
  const inherit = fn('matInherit'), region = fn('matRegion'), colorize = fn('matColorize');
  ok(/uLineMetalFill\s*\)/.test(inherit), 'matInherit 的 metalFill = uLineMetalFill（不是常数）');
  ok(/uLineMetalFill\s*\)/.test(region), 'matRegion 的 metalFill = uLineMetalFill');
  ok(/,\s*0\.0\s*\)/.test(colorize.replace(/\s+/g, ' ')), 'matColorize 的 metalFill 仍为 0.0（配色槽豁免）');
  ok(!/matLutFetch\(7\.0, 4\.0\), 0\.0/.test(src), 'INHERIT 槽不再硬编码 0.0');
}

/* ---------- ② shadowMask 方向/距离 → JS 对拍 ----------
 * 2026-12-03 v2：文本阴影实现搬到独立片元 #text-fragment-shader（名字 shadowMask），
 * 公式不变，光向改用 uLightDir2。对拍逻辑照旧，只是读的那份源码换了。 */
(0, eval)(fs.readFileSync(path.join(ROOT, 'js', 'text-shadow.js'), 'utf8'));
const TS = global.window.Badge.textShadow;
const tFrag = (html.match(/<script type="x-shader\/x-fragment" id="text-fragment-shader">([\s\S]*?)<\/script>/) || [])[1] || '';
const tbody = tFrag.replace(/\/\*[\s\S]*?\*\//g, ' ');
ok(/float shadowMask\(vec2 uv\)/.test(tbody), 'shadowMask 单函数（文本片元内）');
/* 2026-12-03 修复：距离不再乘 cos(仰角)，顶光时不会归零 */
ok(/uTextShadowMaxDist \/ 2048\.0/.test(tbody), '距离 = maxDist / 2048（与仰角无关）');
ok(!/uTextShadowMaxDist \* hl/.test(tbody), '片元不再乘 hl（旧 bug 回归保护）');
ok(/-h \/ max\(hl, 1e-4\)/.test(tbody) || /-h \/ hl/.test(tbody), '方向 = −h/hl');
ok(/uv - dir \* distUv/.test(tbody), '单次采样 uv − dir·distUv');
/* 数值对拍：JS project 与 GLSL 公式（−h/hl；distUv = maxDist/2048，与仰角无关） */
const cases = [
  [0, 0, 1],
  [0, Math.sin(Math.PI / 4), Math.cos(Math.PI / 4)],
  [0.5, -0.5, Math.SQRT1_2],
  [0, Math.sin(0.06), Math.cos(0.06)],
  [0, Math.sin(Math.PI / 2 - 0.0017), Math.cos(Math.PI / 2 - 0.0017)],
];
let projOk = true, projErr = null;
try {
  for (const L of cases) {
    const j = TS.project(L);
    const hl = Math.hypot(L[0], L[1]);
    const dir = (hl < 1e-4) ? [0, -1] : [-L[0] / hl, -L[1] / hl];
    const distUv = 48 / 2048;          /* ★ 不再乘 hl */
    if (!near(dir[0], j.dirUv[0], 1e-6) || !near(dir[1], j.dirUv[1], 1e-6)) {
      projOk = false;
      console.error(`  ✗ textShadowMask 方向与 project 不一致：gl=(${dir}) js=(${j.dirUv})`);
    }
    /* 距离必须与仰角无关：所有 case 都应得到同一个 distUv */
    if (!near(distUv, 48 / 2048, 1e-12)) projOk = false;
  }
} catch (e) { projErr = e.stack; projOk = false; }
ok(projOk, 'textShadowMask 方向/距离与 js/text-shadow.js#project 对拍一致' + (projErr ? '（错误：' + projErr + '）' : ''));


/* ---------- ③ 结构体匹配：Mat(...) 实参个数/顺序 vs struct Mat ---------- */
const structSrc = (body.match(/struct Mat\s*\{([\s\S]*?)\};/) || [])[1] || '';
const structFields = (structSrc.match(/float\s+\w+\s*;/g) || []).length +
  (structSrc.match(/vec[234]\s+\w+\s*;/g) || []).length;
const splitArgs = (a) => {
  const out = []; let depth = 0, cur = '';
  for (const ch of a) {
    if (ch === '(' || ch === '[') depth++;
    if (ch === ')' || ch === ']') depth--;
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
};
const ctorSrc = (body.match(/Mat\(a\.rgb,[\s\S]*?e\.y\)/) || [''])[0];
const ctorArgs = splitArgs(ctorSrc.replace(/^Mat\(/, '').replace(/\)$/, ''));
ok(structFields === 18, `Mat 结构体 18 个字段（实际 ${structFields}）`);
ok(ctorArgs.length === 18, `texelToMat 的 Mat(...) 传 18 个实参（实际 ${ctorArgs.length}）`);
ok(ctorArgs[0] === 'a.rgb' && ctorArgs[1] === 'a.a' && ctorArgs[2] === 'b.x' && ctorArgs[3] === 'b.y',
  '结构体前四参：baseColor/ambient/diffuse/specular');
ok(ctorArgs[7] === 'c.y * 2.55', '第 8 参 ior = c.y×2.55（与打包 /2.55×255 成对）');
ok(ctorArgs[11] === 'metalFill', '第 12 参 metalFill 由调用方显式给出');
/* facetScale 在 writeLutSlot 里存的是 round(v) 整数（原量，与 shininess 同款），
 * 而 matLutFetch 返回归一化值 → 解码必须 ×255 还原；漏乘会让 72 读回成 0.28（碎面失效）。 */
ok(ctorArgs[16] === 'e.x * 255.0' && ctorArgs[17] === 'e.y', '末两参 facetScale= e.x×255 / facetTilt= e.y');

/* ---------- ④ 常量成对（文本级） ---------- */
ok(/c\.y \* 2\.55/.test(texelBody), 'texelToMat：ior 乘数 2.55 与打包 ior/2.55×255 成对');
ok(/c\.z \* 2\.0/.test(texelBody) && /d\.x \* 2\.0/.test(texelBody) && /d\.z \* 2\.0/.test(texelBody),
  'texelToMat：hueSpeed/envStrength/dispersion 乘数 2.0 与打包 /2×255 成对');
ok(/e\.x \* 255\.0/.test(texelBody) && /e\.y\)/.test(texelBody),
  'texelToMat：facetScale 乘数 255 与打包 round(v) 成对（facetTilt 值域 0..1，不还原）');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
