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

/* ---------- ② textShadowProj → JS 对拍 ---------- */
(0, eval)(fs.readFileSync(path.join(ROOT, 'js', 'text-shadow.js'), 'utf8'));
const TS = global.window.Badge.textShadow;
const projBody = extractBody('textShadowProj');
const tsSrc = fs.readFileSync(path.join(ROOT, 'js', 'text-shadow.js'), 'utf8');
function jsFromGlslVec(src) {
  /* 把 textShadowProj 的 GLSL 语义等价转成 JS（数组表示 vec）。转译按真实写法逐句匹配，
   * 片元里改了写法而语义没变时，下面的断言会指出需要同步转译。 */
  return src
    /* GLSL 的 uLightDir.z 先统一换成 uLightDir[2]，再处理 .xy（顺序不能反） */
    .replace(/uLightDir\.z/g, 'uLightDir[2]')
    .replace(/uLightDir\.xy/g, 'uLightDir[0], uLightDir[1]')
    .replace(/vec2\s+h\s*=\s*uLightDir\[0\], uLightDir\[1\]\s*;/g, 'let h = [uLightDir[0], uLightDir[1]];')
    .replace(/float\s+hl\s*=\s*length\(\s*h\s*\)\s*;/g, 'let hl = Math.hypot(h[0], h[1]);')
    .replace(/float\s+sinT\s*=\s*max\(\s*hl\s*,\s*0\.06\s*\)\s*;/g, 'let sinT = MAX(hl, 0.06);')
    .replace(/float\s+lz\s*=\s*max\(\s*uLightDir\[2\]\s*,\s*1e-4\s*\)\s*;/g, 'let lz = MAX(uLightDir[2], 1e-4);')
    .replace(/float\s+lenPx\s*=\s*clamp\(([^;]*);/g, 'let lenPx = CLAMP($1;')
    .replace(/return\s+vec3\(\s*0\.0\s*,\s*-1\.0\s*,\s*0\.0\s*\)\s*;/g, 'return [0, -1, 0];')
    .replace(/return\s+vec3\(\s*-h\s*\/\s*hl\s*,\s*lenPx\s*\/\s*2048\.0\s*\)\s*;/g,
      'return [-h[0] / hl, -h[1] / hl, lenPx / 2048.0];');
}
/* 执行转译后的 textShadowProj（lightDir/lenMax/lenScale 作为自由变量注入） */
function makeProj(lightDir, lenMax, lenScale) {
  const src = jsFromGlslVec(projBody);
  const uLightDir = lightDir;
  const uTextShadowLenMax = lenMax;
  const uTextShadowLenScale = lenScale;
  const MAX = Math.max;
  const CLAMP = (v, a, b) => Math.min(b, Math.max(a, v));
  const fn = new Function('uLightDir', 'uTextShadowLenMax', 'uTextShadowLenScale', 'MAX', 'CLAMP',
    'return (function(){' + src + '})();');
  return fn(uLightDir, uTextShadowLenMax, uTextShadowLenScale, MAX, CLAMP);
}
const cases = [
  [0, 0, 1],
  [0, Math.sin(Math.PI / 4), Math.cos(Math.PI / 4)],
  [0.5, -0.5, Math.SQRT1_2],
  [0, Math.sin(0.06), Math.cos(0.06)],
  [0, Math.sin(Math.PI / 2 - 0.0017), Math.cos(Math.PI / 2 - 0.0017)],
];
let projOk = true, projErr = null;
for (const L of cases) {
  try {
    const g = makeProj(L, 48, 1);
    const j = TS.project(L, 48, 1);
    const okLen = near(g[2] * 2048, j.lenPx, 1e-3);
    const okDir = near(g[0], j.dirUv[0], 1e-6) && near(g[1], j.dirUv[1], 1e-6);
    if (!okLen || !okDir) {
      projOk = false;
      console.error(`  ✗ textShadowProj 与 project 不一致：gl=${JSON.stringify(g)} js=${JSON.stringify(j)}`);
    }
  } catch (e) { projErr = e.stack; projOk = false; }
}
ok(projOk, 'textShadowProj 与 js/text-shadow.js#project 多组光向对拍一致' + (projErr ? '（错误：' + projErr + '）' : ''));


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
ok(ctorArgs[16] === 'e.x' && ctorArgs[17] === 'e.y', '末两参 facetScale/facetTilt = e.x/e.y');

/* ---------- ④ 常量成对（文本级） ---------- */
ok(/c\.y \* 2\.55/.test(texelBody), 'texelToMat：ior 乘数 2.55 与打包 ior/2.55×255 成对');
ok(/c\.z \* 2\.0/.test(texelBody) && /d\.x \* 2\.0/.test(texelBody) && /d\.z \* 2\.0/.test(texelBody),
  'texelToMat：hueSpeed/envStrength/dispersion 乘数 2.0 与打包 /2×255 成对');
ok(/e\.x, e\.y\)/.test(texelBody) && !/e\.x \* 255\.0/.test(texelBody), 'texelToMat：facetScale 直接取（不再 ×255）');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
