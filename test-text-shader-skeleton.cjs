/*!
 * test-text-shader-skeleton.cjs — 文本独立片元骨架契约（P0-3）
 *
 * 守护：
 *   1. #text-fragment-shader 存在且可被 shader.js 读取；
 *   2. 片元**不含**禁用标识符（图案层 SDF/高度/光照 + v1 贴图遗留）；
 *   3. shader.js 导出 readTextFragmentSrc / createTextUniforms；
 *   4. uniform 清单齐全（4 采样器 + 渐变参数）。
 *
 * 运行：node test-text-shader-skeleton.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };

const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const m = html.match(/<script type="x-shader\/x-fragment" id="text-fragment-shader">([\s\S]*?)<\/script>/);
ok(!!m, '#text-fragment-shader 存在');
if (!m) { console.log(`\n通过 ${pass} 项，失败 ${fail} 项`); process.exit(1); }
const frag = m[1];
const body = frag.replace(/\/\*[\s\S]*?\*\//g, ' ');

/* ---------- 1. precision ---------- */
ok(/^\s*precision\s+mediump\s+float\s*;/.test(frag), '首行 precision mediump float;');

/* ---------- 2. 禁用标识符（解耦的核心断言） ---------- */
const FORBIDDEN = [
  /* 图案层 SDF / 高度 */
  'uSdfTex', 'uBaseSdfTex', 'uBaseInnerTex', 'uPaintTex', 'uIdTex', 'uRegionColorTex', 'uRegionLut',
  'uChamferWidth', 'uChamferHeight', 'uChamferFalloff', 'uReliefHeight', 'uReliefSoft',
  'uBaseHeight', 'uDepthScale', 'uMaskRange', 'uOuterRange', 'uSdfSize', 'uEps', 'uSlopeCap', 'uLineMode',
  /* 光照 / 材质物理参数 */
  'uLightDir', 'uFillDir', 'uLightColor', 'uLightIntensity', 'uAmbientLight', 'uFillIntensity',
  'uEnvStr', 'uFacetScale', 'uFacetTilt', 'uSparkle', 'uDispersion', 'uTransmission',
  'uHoloOn', 'uHueSpeed', 'uHoloStrength', 'uBaseColor', 'uAmbient', 'uDiffuse', 'uSpecular',
  'uShininess', 'uMetallic', 'uRoughness', 'uIor', 'uPass', 'uBaseEnabled', 'uBaseClip', 'uClipMode',
  /* v1 贴图方案遗留（v2 不得引入）。注意：uTextMatIdTex 是 v2 **新增**的
   * 「每像素材质索引」采样器（分册 01 §2.3 M3），不属于 v1 遗留，故不在此列。 */
  'uTextMatTex', 'uMatCell', 'uMatTile', 'uMatRot', 'uMatContrast',
];
for (const id of FORBIDDEN) {
  ok(!new RegExp('\\b' + id + '\\b').test(body), `不含禁用标识符 ${id}`);
}

/* ---------- 3. 必须存在的 uniform ---------- */
const REQUIRED = ['uTextTex', 'uTextColorTex', 'uTextMatIdTex', 'uColorLut',
  'uTextOn', 'uMatOn', 'uStrokeHalfPx', 'uGradStrength', 'uGradContrast', 'uGradBias',
  'uTextDistUv', 'uViewScale', 'uViewOffset', 'uAaPx'];
for (const u of REQUIRED) {
  ok(new RegExp('uniform\\s+\\w+\\s+' + u + '\\s*;').test(body), `声明 uniform ${u}`);
}

/* ---------- 4. 采样器数量 ≤ 4 ---------- */
const samplers = (body.match(/uniform\s+sampler2D\s+\w+\s*;/g) || []).length;
ok(samplers <= 4, `采样器 ≤ 4（实际 ${samplers}）`);

/* ---------- 5. 不含光照/法线计算 ---------- */
ok(!/\bnormalize\s*\(/.test(body), '不做 normalize（无法线计算）');
ok(!/\bdot\s*\(/.test(body), '不做 dot 光照项');
ok(!/\bpow\s*\(.*shin/i.test(body), '无高光项');

/* ---------- 6. shader.js 导出 ---------- */
const shaderSrc = fs.readFileSync(path.join(ROOT, 'js', 'shader.js'), 'utf8');
ok(/function\s+readTextFragmentSrc/.test(shaderSrc), 'shader.js 有 readTextFragmentSrc');
ok(/function\s+createTextUniforms/.test(shaderSrc), 'shader.js 有 createTextUniforms');
ok(/readTextFragmentSrc/.test(shaderSrc.split('NS.shader =')[1] || ''), 'readTextFragmentSrc 已导出');
ok(/createTextUniforms/.test(shaderSrc.split('NS.shader =')[1] || ''), 'createTextUniforms 已导出');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
