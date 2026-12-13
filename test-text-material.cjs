/*!
 * test-text-material.cjs — 文本材质闭环（G2）的契约自测
 *
 * 覆盖三层：
 *   ① LUT v2：regionLutPixels(rg, liveMat) 必填 liveMat、s=7 INHERIT 槽写入、1..7 往返误差；
 *   ② shader.js：#textMatUniforms 纯函数（uTextMatOn / uTextNormalKernel / uTextTexSize）；
 *   ③ 片元静态：texelToMat 单点、matInherit、textShade 两 Pass 共用、uRegionLut 不得用 WHITE。
 *
 * 运行：node test-text-material.cjs   （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };

/* ---------- 0. 载入 materials / regionize ---------- */
global.window = { Badge: {} };
for (const f of ['materials', 'regionize']) {
  (0, eval)(fs.readFileSync(path.join(ROOT, 'js', f + '.js'), 'utf8'));
}
const NS = global.window.Badge;
const M = NS.materials;
const RZ = NS.regionize;
if (!M || !RZ) { console.error('FAIL: materials/regionize 未导出'); process.exit(1); }

/* 图案层材质 LUT 的槽步长：每槽 5 个 texel（baseColor/diffuse/specular/metallic/roughness）。
 * ⚠ 与文本特征色表的 STRIDE(9) 是两套不同的表，不要混。 */
const W = 256, STRIDE = 5;

/* ---------- 1. liveMat 必填 ---------- */
let threw = false;
try { RZ.regionLutPixels(null); } catch (e) { threw = /liveMat/.test(String(e && e.message)); }
ok(threw, 'regionLutPixels(null) 缺 liveMat 抛 TypeError');

/* ---------- 2. s=7 INHERIT 槽写入 liveMat ---------- */
const live = M.sanitize(Object.assign({}, M.PRESETS.copper, { key: 'copper' }));
const out = RZ.regionLutPixels(null, live);
ok(out && out.res === 256 && out.height === 4, 'LUT 为 256×4（2026-12-03 扩行：第 2 行存平面配色）');
const base = W * 4 + (7 * STRIDE) * 4;
const g = (i) => out.pixels[base + i];
ok(Array.prototype.slice.call(out.pixels, base, base + 4).join(',') === [live.baseColor[0], live.baseColor[1], live.baseColor[2], Math.round(live.ambient * 255)].join(','),
  's=7 texel+0 = baseColor.rgb + ambient');
ok(g(4) === Math.round(live.diffuse * 255) && g(5) === Math.round(live.specular * 255) &&
  g(6) === Math.round(live.metallic * 255) && g(7) === Math.round(live.roughness * 255),
  's=7 texel+1 = diffuse/specular/metallic/roughness');
ok(Math.abs(g(9) - Math.floor(live.ior / 2.55 * 255)) <= 0, 's=7 texel+2.y = ior 量化值（Floor）');
ok(g(18) === 0 && g(19) === 0, 's=7 预留 texel 保持 0');

/* ---------- 3. 独立解码器往返（7 个槽） ---------- */
function decode(px, s) {
  const b = W * 4 + s * STRIDE * 4;
  const a = [px[b], px[b + 1], px[b + 2], px[b + 3]];
  const c = [px[b + 4], px[b + 5], px[b + 6], px[b + 7]];
  const d = [px[b + 8], px[b + 9], px[b + 10], px[b + 11]];
  const e = [px[b + 12], px[b + 13], px[b + 14], px[b + 15]];
  const f = [px[b + 16], px[b + 17]];
  return {
    baseColor: [a[0], a[1], a[2]], ambient: a[3] / 255,
    diffuse: c[0] / 255, specular: c[1] / 255, metallic: c[2] / 255, roughness: c[3] / 255,
    shininess: d[0], ior: d[1] / 255 * 2.55, hueShiftSpeed: d[2] / 255 * 2, hologramStrength: d[3] / 255,
    hologram: d[3] > 0.5, envStrength: e[0] / 255 * 2, sparkle: e[1] / 255,
    dispersion: e[2] / 255 * 2, transmission: e[3] / 255, facetScale: f[0], facetTilt: f[1] / 255,
  };
}
const quant = { ior: (2.55 / 255) * 1.5, shininess: 1, facetScale: 1, hueShiftSpeed: (2 / 255) * 1.5, dispersion: (2 / 255) * 1.5, envStrength: (2 / 255) * 1.5 };
const unit = { ambient: 1.5 / 255, diffuse: 1.5 / 255, specular: 1.5 / 255, metallic: 1.5 / 255, roughness: 1.5 / 255,
  hologramStrength: 1.5 / 255, sparkle: 1.5 / 255, transmission: 1.5 / 255, facetTilt: 1.5 / 255 };
let worst = 0;
for (let s = 1; s <= 7; s++) {
  const ref = s === 7 ? live : M.PRESETS[M.KEYS[s - 1]];
  const d = decode(out.pixels, s);
  for (const k of ['ambient', 'diffuse', 'specular', 'metallic', 'roughness', 'hologramStrength', 'sparkle', 'transmission', 'facetTilt']) {
    const diff = Math.abs(d[k] - ref[k]);
    worst = Math.max(worst, diff);
    if (diff > unit[k]) { fail++; console.error(`  ✗ 槽 ${s} 字段 ${k} 往返误差 ${diff} > ${unit[k]}`); }
  }
  for (const k of ['shininess', 'facetScale']) {
    const diff = Math.abs(d[k] - ref[k]);
    worst = Math.max(worst, diff);
    if (diff > quant[k]) { fail++; console.error(`  ✗ 槽 ${s} 字段 ${k} 往返误差 ${diff}`); }
  }
  const iorErr = Math.abs(d.ior - ref.ior) / ref.ior;
  if (iorErr > 0.012) { fail++; console.error(`  ✗ 槽 ${s} ior 相对误差 ${(iorErr * 100).toFixed(2)}% > 1.2%`); }
  if (String(d.baseColor) !== String(ref.baseColor)) { fail++; console.error(`  ✗ 槽 ${s} baseColor 往返不一致`); }
  if (d.hologram !== (ref.hologram === true)) { fail++; console.error(`  ✗ 槽 ${s} hologram 往返不一致`); }
}
ok(true, `7 个槽逐字段往返（最大绝对误差 ${worst.toExponential(2)}）`);

/* ---------- 4. shader.js：#textMatUniforms ---------- */
const shaderSrc = fs.readFileSync(path.join(ROOT, 'js', 'shader.js'), 'utf8');
let shader = null;
try {
  const mod = { exports: {} };
  new Function('module', 'exports', 'window', shaderSrc + '\nmodule.exports = window.Badge;')(mod, mod.exports, global.window);
  shader = mod.exports.shader;
} catch (e) {
  shader = NS.shader;
}
ok(!!shader, 'shader.js 可加载');
const u = {};
ok(typeof shader.textMatUniforms === 'function', 'shader.js 导出 textMatUniforms');
if (typeof shader.textMatUniforms === 'function') {
  const r1 = shader.textMatUniforms(u, { res: 2048, matOn: true });
  ok(u.uTextMatOn === 1 && u.uTextNormalKernel === 2 && u.uTextTexSize === 2048, 'res=2048 → kernel 2.0 / matOn 1');
  shader.textMatUniforms(u, { res: 4096, matOn: true });
  ok(u.uTextNormalKernel === 4, 'res=4096 → kernel 4.0');
  shader.textMatUniforms(u, { res: 1024, matOn: false });
  ok(u.uTextNormalKernel === 1.5 && u.uTextMatOn === 0, 'res=1024 → kernel 1.5；matOn=false → 0');
  ok(r1 && typeof r1 === 'object', 'textMatUniforms 返回写入键清单');
}

/* ---------- 5. 片元静态契约 ---------- */
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const frag = html.match(/<script type="x-shader\/x-fragment" id="badge-fragment-shader">([\s\S]*?)<\/script>/)[1];
const body = frag.replace(/\/\*[\s\S]*?\*\//g, ' ');
ok((body.match(/Mat texelToMat\(/g) || []).length === 1, 'texelToMat 只定义一次');
ok(/Mat matInherit\(\)/.test(body) && /matLutFetch\(7\.0/.test(body), 'matInherit 读 LUT 第 7 槽');
/* 2026-12-03 v2：文本不再借道图案层材质 LUT（textShade 已随统一片元删除），
 * 改用「材质索引 + 特征色表 + ramp9 渐变」。下面锁定新链路。 */
const tFrag = html.match(/<script type="x-shader\/x-fragment" id="text-fragment-shader">([\s\S]*?)<\/script>/)[1];
const tbody = tFrag.replace(/\/\*[\s\S]*?\*\//g, ' ');
ok((tbody.match(/vec3 ramp9\(/g) || []).length === 1, 'ramp9 在文本片元中只定义一次');
ok((tbody.match(/vec3 featureColor\(/g) || []).length === 1, 'featureColor 只定义一次（色表唯一入口）');
ok(/uMatOn/.test(tFrag), '文本片元使用 uMatOn（材质渐变总开关）');
ok(/uColorLut/.test(tFrag) && /uTextMatIdTex/.test(tFrag), '文本片元查特征色表 + 材质索引');
ok(!/Mat texelToMat\(/.test(tbody) && !/matLutFetch/.test(tbody), '文本片元不读图案层材质 LUT');
void body;
ok(/function setTextRegionLut\(lutOut\) \{[\s\S]*?if \(!lutOut \|\| !lutOut\.pixels\) return;/.test(fs.readFileSync(path.join(ROOT, 'js', 'renderer.js'), 'utf8')),
  'uRegionLut 只在有新纹理时赋值、绝不回落 WHITE');
ok(!/uRegionLut = exportRegionLutTexture \|\| PIXI\.Texture\.WHITE/.test(fs.readFileSync(path.join(ROOT, 'js', 'exporter.js'), 'utf8')),
  '导出 uRegionLut 不再回落 WHITE');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
