/*!
 * test-material-lut.cjs — 材质 LUT 的跨语言契约（JS 编码 ↔ GLSL 解码）无浏览器自测
 *
 * 为什么必须有这条测试：
 *   材质 LUT 的**编码**在 JS（js/regionize.js#writeLutSlot），**解码**在 GLSL
 *   （index.html#texelToMat）。两种语言之间没有类型、没有共享常量、没有编译期检查。
 *   任何一侧改一位都不会报错，只会让颜色悄悄变错。
 *
 * 而真正发生过的故障比"位序漂移"更隐蔽：两侧编码完全一致，
 * 但 matInherit() 把 metalFill 实参写死成 0.0（图案层 / 文本层的默认材质都走它），
 * 金属材质 kd = diffuse×(1−metallic) = 0 时漫反射为零，再少掉斜面补光，
 * 就只剩环境色 —— 表现为「材质效果没了」。没有任何测试能发现它。
 * 因此本测试分两层：① 编码-解码往返一致；② 调用点实参契约（拦常数）。
 *
 * 运行：node test-material-lut.cjs   （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs'), path = require('path');

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };
const near = (a, b, tol) => Math.abs(a - b) <= tol;

/* ---------------- 1. 加载编码侧 ---------------- */
global.window = { Badge: {} };
(0, eval)(fs.readFileSync(path.join(__dirname, 'js', 'materials.js'), 'utf8'));
(0, eval)(fs.readFileSync(path.join(__dirname, 'js', 'regionize.js'), 'utf8'));
const NS = global.window.Badge;
if (!NS.materials || !NS.regionize) { console.error('FAIL: materials / regionize 未加载'); process.exit(1); }
const M = NS.materials, R = NS.regionize;

/* ---------------- 2. 解析解码侧（GLSL） ---------------- */
const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');

/* 按括号深度切分实参：内部有 step(0.001, c.w) 这类含逗号的调用，按逗号切会切错 */
function splitArgs(s) {
  const out = [];
  let depth = 0, cur = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/* 取形如 Mat fnName(...) { ... } 的函数体 */
function fnBody(src, name) {
  const i = src.indexOf('Mat ' + name + '(');
  if (i < 0) return null;
  const open = src.indexOf('{', i);
  let depth = 0;
  for (let j = open; j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}') { depth--; if (depth === 0) return src.slice(i, j + 1); }
  }
  return null;
}

/* 取某函数调用 texelToMat(...) 的实参列表 */
function texelArgsIn(body) {
  const i = body.indexOf('texelToMat(');
  if (i < 0) return null;
  let depth = 0, start = i + 'texelToMat'.length;
  for (let j = start; j < body.length; j++) {
    if (body[j] === '(') depth++;
    else if (body[j] === ')') { depth--; if (depth === 0) return splitArgs(body.slice(start + 1, j)); }
  }
  return null;
}

const fMatInherit = fnBody(html, 'matInherit');
const fMatRegion = fnBody(html, 'matRegion');
const fMatColorize = fnBody(html, 'matColorize');
const fMatShape = fnBody(html, 'matShape');

/* texelToMat 本体与 struct Mat */
const ttmIdx = html.indexOf('Mat texelToMat(');
const ttmBody = ttmIdx >= 0 ? html.slice(ttmIdx, html.indexOf('\n}', ttmIdx) + 2) : '';
const structIdx = html.indexOf('struct Mat');
const structBody = structIdx >= 0 ? html.slice(structIdx, html.indexOf('};', structIdx) + 2) : '';

ok(!!fMatInherit && !!fMatRegion && !!fMatColorize && !!fMatShape, '能从 index.html 解析出四个材质函数');
ok(ttmBody.length > 0, '能找到 texelToMat 定义');
ok(structBody.length > 0, '能找到 struct Mat 定义');

/* ---------------- 3. GLSL 的 JS 模拟：必须与源码逐式对应 ---------------- */
/* 对应 index.html: vec4 matLutFetch(float s, float row) {
 *   return texture2D(uRegionLut, vec2((s * 5.0 + row + 0.5) / 256.0, 0.75)); }
 * texel 索引 = floor(s*5 + row + 0.5)；y=0.75 → 第 1 行（H=2） */
const LUT_W = 256, LUT_H = 2;
function matLutFetch(px, s, row) {
  const stride = R.LUT_STRIDE;                 // 不写死 5：GO 侧改常量时这里自动跟随
  const texel = Math.floor(s * stride + row + 0.5);
  const rowIdx = Math.floor(0.75 * LUT_H);     // = 1
  const b = rowIdx * LUT_W * 4 + texel * 4;
  return [px[b] / 255, px[b + 1] / 255, px[b + 2] / 255, px[b + 3] / 255];
}

/* 对应 texelToMat 的 18 个构造位（字段顺序见分册 02 §3.2）。
 * 注意：matLutFetch 返回归一化值（0..1），解码侧必须按编码侧的同一系数还原。
 * facetScale 在 writeLutSlot 里存的是 round(v) 整数，所以这里要 ×255。 */
function texelToMatJs(a, b, c, d, e, metalFill) {
  return {
    'baseColor.r': a[0] * 255, 'baseColor.g': a[1] * 255, 'baseColor.b': a[2] * 255,
    ambient: a[3], diffuse: b[0], specular: b[1],
    shininess: c[0] * 255, metallic: b[2], roughness: b[3],
    ior: c[1] * 2.55,
    holoOn: c[3] > 0.001 ? 1 : 0,
    hueSpeed: c[2] * 2, holoStrength: c[3],
    metalFill: metalFill,
    envStrength: d[0] * 2, sparkle: d[1], dispersion: d[2] * 2, transmission: d[3],
    facetScale: e[0] * 255, facetTilt: e[1],
  };
}

/* 分册 02 §3.3 的往返容差（由 8-bit 量化决定）
 * facetScale 存的是 round(v)，而 v 在 PRESETS 里是 0..255 量级的整数（如 diamond=72），
 * 解码 ×255 之后误差会被放大 255 倍，因此它的容差随量级放宽到 0.5 × 255。 */
const TOL = {
  'baseColor.r': 1.0, 'baseColor.g': 1.0, 'baseColor.b': 1.0,
  ambient: 0.005, diffuse: 0.005, specular: 0.005,
  shininess: 0.5, metallic: 0.005, roughness: 0.005,
  ior: 0.011, holoOn: 0, hueSpeed: 0.008, holoStrength: 0.005,
  envStrength: 0.008, sparkle: 0.005, dispersion: 0.008, transmission: 0.005,
  facetScale: 0.5 * 255, facetTilt: 0.005,
};

/* 预设字段 → Mat 字段名的映射（hologram → holoOn，hueShiftSpeed → hueSpeed） */
function expectedOf(p) {
  return {
    'baseColor.r': p.baseColor[0], 'baseColor.g': p.baseColor[1], 'baseColor.b': p.baseColor[2],
    ambient: p.ambient, diffuse: p.diffuse, specular: p.specular,
    shininess: p.shininess, metallic: p.metallic, roughness: p.roughness,
    ior: p.ior,
    holoOn: p.hologram ? 1 : 0,
    hueSpeed: p.hueShiftSpeed, holoStrength: p.hologramStrength,
    envStrength: p.envStrength || 0, sparkle: p.sparkle || 0,
    dispersion: p.dispersion || 0, transmission: p.transmission || 0,
    facetScale: p.facetScale || 0, facetTilt: p.facetTilt || 0,
  };
}

/* ---------------- 4. 往返一致性：七预设 × 17 字段 ---------------- */
{
  const KEYS = M.KEYS;
  /* 2026-12-03：新增 wood，槽位来自 SLOT_OF（wood = 9，避开保留槽 7/8） */
  ok(Array.isArray(KEYS) && KEYS.length === 7, 'U-0 七种预设可枚举（实际 ' + (KEYS && KEYS.length) + '）');
  const px = new Uint8Array(LUT_W * LUT_H * 4);
  for (let i = 0; i < KEYS.length; i++) {
    const slot = M.SLOT_OF[KEYS[i]];
    const preset = M.PRESETS[KEYS[i]];
    R._test.writeLutSlot(px, slot, preset);
    const a = matLutFetch(px, slot, 0), b = matLutFetch(px, slot, 1), c = matLutFetch(px, slot, 2);
    const d = matLutFetch(px, slot, 3), e = matLutFetch(px, slot, 4);
    const got = texelToMatJs(a, b, c, d, e, 0);
    const want = expectedOf(preset);
    for (const k of Object.keys(want)) {
      ok(near(got[k], want[k], TOL[k]),
        'U-1 [' + KEYS[i] + '] ' + k + ' 往返一致（期望 ' + want[k] + '，实际 ' + got[k] +
        (near(got[k], want[k], TOL[k]) ? '）' : '，容差 ' + TOL[k] + '）'));
    }
  }
}

/* ---------------- 5. INHERIT 槽（7）与 COLORIZE 槽（8）可独立写入 ---------------- */
{
  const px = new Uint8Array(LUT_W * LUT_H * 4);
  const live = Object.assign({}, M.PRESETS.gold, { baseColor: [11, 22, 33] });
  R._test.writeLutSlot(px, R.LUT_INHERIT_SLOT, live);
  const a = matLutFetch(px, R.LUT_INHERIT_SLOT, 0);
  ok(near(a[0] * 255, 11, 1) && near(a[1] * 255, 22, 1) && near(a[2] * 255, 33, 1),
    'U-2 INHERIT 槽 7 写入的基色可被正确读回');
  ok(R.LUT_INHERIT_SLOT === 7, 'U-3 LUT_INHERIT_SLOT = 7');
  ok(R.LUT_COLORIZE_SLOT === 8, 'U-4 LUT_COLORIZE_SLOT = 8');
  ok(R.LUT_STRIDE === 5, 'U-5 LUT_STRIDE = 5（与 GLSL 的 s*5.0 同源）');
  const lut = R.regionLutPixels(null, M.PRESETS.gold);
  /* 2026-12-03：256×2 → 256×4（第 2 行 = 平面配色）；第 0/1 行字节布局不变 */
  ok(lut.res === 256 && lut.height === 4, 'U-6 regionLutPixels 输出 256×4');
  ok(lut.pixels.length === 256 * 4 * 4, 'U-6b LUT 字节数 = 4096');
}

/* ---------------- 6. 调用点契约（拦本次故障） ---------------- */
const inheritArgs = fMatInherit ? texelArgsIn(fMatInherit) : null;
const regionArgs = fMatRegion ? texelArgsIn(fMatRegion) : null;
const colorizeArgs = fMatColorize ? texelArgsIn(fMatColorize) : null;
const shapeMat = fMatShape ? (fMatShape.match(/return Mat\(([\s\S]*?)\);/) || [])[1] : '';

ok(inheritArgs && inheritArgs.length === 6, 'C-0a matInherit 的 texelToMat 有 6 个实参');
ok(regionArgs && regionArgs.length === 6, 'C-0b matRegion 的 texelToMat 有 6 个实参');
ok(colorizeArgs && colorizeArgs.length === 6, 'C-0c matColorize 的 texelToMat 有 6 个实参');

const isLiteral = s => typeof s === 'string' && /^-?\d+(\.\d+)?$/.test(s.trim());
const mfInherit = inheritArgs ? inheritArgs[5] : null;
const mfRegion = regionArgs ? regionArgs[5] : null;
const mfColorize = colorizeArgs ? colorizeArgs[5] : null;

ok(mfInherit && !isLiteral(mfInherit),
  'C-1 matInherit 的 metalFill 不是数字字面量（当前 "' + mfInherit + '"）');
ok(mfInherit && mfRegion && mfInherit === mfRegion,
  'C-2 matInherit 与 matRegion 的 metalFill 同源（' + mfInherit + ' vs ' + mfRegion + '）');
ok(/uLineMetalFill/.test(shapeMat), 'C-3 matShape 的 metalFill 位是 uLineMetalFill');
ok(mfInherit === 'uLineMetalFill',
  'C-4 matInherit 的 metalFill === uLineMetalFill（当前 "' + mfInherit + '"）');
ok(mfColorize === '0.0',
  'C-5 matColorize 的 metalFill 仍是 0.0（配色槽主动豁免斜面补光，当前 "' + mfColorize + '"）');
ok(html.indexOf('matLutFetch(7.0, 4.0), 0.0') < 0,
  'C-6 源码中不再存在硬编码写死 0.0 的 INHERIT 调用');

/* ---------------- 7. 结构完整性 ---------------- */
{
  /* struct Mat 的 float 字段数 + 1 个 vec3 */
  const fields = (structBody.match(/float\s+\w+\s*;/g) || []).length;
  ok(fields === 17, 'S-1 struct Mat 有 17 个 float 字段 + 1 个 vec3 = 18 位（实际 ' + fields + '）');
  ok(/vec3\s+baseColor\s*;/.test(structBody), 'S-2 struct Mat 首字段是 vec3 baseColor');
  const matCall = (ttmBody.match(/return Mat\(([\s\S]*?)\);/) || [])[1];
  ok(!!matCall, 'S-3 texelToMat 返回 Mat(...)');
  ok(matCall && splitArgs(matCall).length === 18,
    'S-4 texelToMat 构造 18 个参数（实际 ' + (matCall ? splitArgs(matCall).length : 0) + '）');
  ok(/s \* 5\.0 \+ row \+ 0\.5/.test(html), 'S-5 GLSL matLutFetch 使用 s*5.0（与 LUT_STRIDE 同源）');
  /* 2026-12-03：LUT 扩到 4 行后，行坐标改为 lutRowV(1.0) = (1+0.5)/4 = 0.375，不再是 0.75 */
  ok(/matLutFetch\(float s, float row\) \{\s*return texture2D\(uRegionLut, vec2\(\(s \* 5\.0 \+ row \+ 0\.5\) \/ 256\.0, lutRowV\(1\.0\)\)\)/.test(html),
    'S-6 GLSL matLutFetch 的 256 宽与第 1 行行坐标（lutRowV(1.0)）');
  ok(/float lutRowV\(float row\) \{ return \(row \+ 0\.5\) \/ LUT_ROWS; \}/.test(html), 'S-7 lutRowV = (row + 0.5) / LUT_ROWS');
  ok(/const float LUT_ROWS = 4\.0;/.test(html), 'S-8 GLSL LUT_ROWS = 4（与 JS height 同源）');
}

/* ---------------- 8. 单位还原契约（每个 ×N 都必须与 writeLutSlot 的 ÷N 成对） ---------------- */
{
  /* writeLutSlot 里各字段的编码方式 → 解码侧必须用同一系数还原。
   * 漏一个乘数不会报错，只会让该字段静默失效（facetScale 曾因此从 72 读成 0.28）。 */
  const units = [
    ['shininess', /c\.x \* 255\.0/, '存 round(v) 整数 → 解码 ×255'],
    ['ior', /c\.y \* 2\.55/, '存 v/2.55 → 解码 ×2.55'],
    ['hueSpeed', /c\.z \* 2\.0/, '存 v/2 → 解码 ×2'],
    ['envStrength', /d\.x \* 2\.0/, '存 v/2 → 解码 ×2'],
    ['dispersion', /d\.z \* 2\.0/, '存 v/2 → 解码 ×2'],
    ['facetScale', /e\.x \* 255\.0/, '存 round(v) 整数 → 解码 ×255'],
  ];
  for (const [name, re, why] of units) {
    ok(re.test(ttmBody), 'W-1 ' + name + ' 解码系数正确（' + why + '）');
  }
  /* 反向：这些字段编码侧确实是"原量"存整数，解码必须乘回来 */
  ok(/px\[b \+ 8\] = .*Math\.round\(m\.shininess\)/.test(fs.readFileSync(path.join(__dirname, 'js', 'regionize.js'), 'utf8')),
    'W-2 shininess 编码侧存 round(v) 整数（与解码 ×255 成对）');
  ok(/px\[b \+ 16\] = Math\.round\(m\.facetScale\)/.test(fs.readFileSync(path.join(__dirname, 'js', 'regionize.js'), 'utf8')),
    'W-3 facetScale 编码侧存 round(v) 整数（与解码 ×255 成对）');
  /* facetTilt 编码 ×255、解码不还原 —— 因为它的值域本就是 0..1，§3.3 容差覆盖 */
  ok(/px\[b \+ 17\] = Math\.round\(m\.facetTilt \* 255\)/.test(fs.readFileSync(path.join(__dirname, 'js', 'regionize.js'), 'utf8')),
    'W-4 facetTilt 编码 ×255、值域 0..1，解码不还原（容差 0.005）');
}

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
