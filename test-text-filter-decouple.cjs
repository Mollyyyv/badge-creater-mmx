/*!
 * test-text-filter-decouple.cjs — 文本 Filter 与图案 Filter 解耦（P1）
 *
 * 守护：
 *   1. renderer.js 用 readTextFragmentSrc() 创建文本 Filter，而不是共用 frag；
 *   2. 两个片元源码不同（SHA256）；
 *   3. 文本 Filter 创建失败不影响图案 Filter（独立 try/catch）；
 *   4. 文本 Filter 的 uniforms 来自 createTextUniforms()。
 *
 * 运行：node test-text-filter-decouple.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const ROOT = __dirname;

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };

const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const renderer = fs.readFileSync(path.join(ROOT, 'js', 'renderer.js'), 'utf8');
const shader = fs.readFileSync(path.join(ROOT, 'js', 'shader.js'), 'utf8');

/* ---------- 1. 两个片元源码不同 ---------- */
const grab = id => {
  const m = html.match(new RegExp('<script type="x-shader/x-fragment" id="' + id + '">([\\s\\S]*?)<\\/script>'));
  return m ? m[1] : null;
};
const badgeSrc = grab('badge-fragment-shader');
const textSrc = grab('text-fragment-shader');
ok(!!badgeSrc && !!textSrc, '两个片元都存在');
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
ok(sha(badgeSrc) !== sha(textSrc), '图案片元与文本片元源码不同（SHA256）');

/* ---------- 2. renderer.js 用独立源码创建文本 Filter ---------- */
ok(/readTextFragmentSrc/.test(renderer), 'renderer.js 调用 readTextFragmentSrc');
ok(/createTextUniforms/.test(renderer), 'renderer.js 使用 createTextUniforms');

/* textFilter 创建处必须用 textFrag，而不是共用的 frag */
const tfIdx = renderer.indexOf('textFilter = new PIXI.Filter');
ok(tfIdx > 0, '找到 textFilter 创建语句');
if (tfIdx > 0) {
  const line = renderer.slice(tfIdx, tfIdx + 200);
  ok(/textFrag/.test(line), `textFilter 使用 textFrag 源码（实际：${line.split('\n')[0].trim()}）`);
}

const pfIdx = renderer.indexOf('previewFilter = new PIXI.Filter');
ok(pfIdx > 0, '找到 previewFilter 创建语句');
if (pfIdx > 0) {
  const line = renderer.slice(pfIdx, pfIdx + 200);
  ok(/textFrag/.test(line), 'previewFilter 也使用 textFrag（与文本主 Pass 同观感）');
}

/* ---------- 3. 图案 Filter 仍用原片元 ---------- */
const bfIdx = renderer.indexOf('baseFilter = new PIXI.Filter');
ok(bfIdx > 0, '找到 baseFilter 创建语句');
if (bfIdx > 0) {
  const line = renderer.slice(bfIdx, bfIdx + 200);
  ok(!/textFrag/.test(line), 'baseFilter 不使用文本片元（图案层不受影响）');
}

/* ---------- 4. 独立 try/catch ---------- */
const tfBlock = renderer.slice(tfIdx - 400, tfIdx + 700);
ok(/try\s*\{/.test(tfBlock) && /catch/.test(tfBlock), '文本 Filter 创建在独立 try/catch 内');
ok(/textPassError|textFilter = null/.test(tfBlock), '失败时把 textFilter 置 null 并记录');

/* ---------- 5. shader.js 的 readTextFragmentSrc 实现 ---------- */
const rtIdx = shader.indexOf('function readTextFragmentSrc');
ok(rtIdx > 0, 'shader.js 实现 readTextFragmentSrc');
if (rtIdx > 0) {
  const body = shader.slice(rtIdx, rtIdx + 400);
  ok(/text-fragment-shader/.test(body), 'readTextFragmentSrc 读取 #text-fragment-shader');
}

/* ---------- 6. createTextUniforms 覆盖片元所需的全部 uniform ---------- */
const uIdx = shader.indexOf('function createTextUniforms');
ok(uIdx > 0, 'shader.js 实现 createTextUniforms');
if (uIdx > 0) {
  const body = shader.slice(uIdx, uIdx + 1200);
  const decls = [...(textSrc.matchAll(/uniform\s+(?:sampler2D|float|vec2|vec3)\s+(\w+)\s*;/g))].map(m => m[1]);
  let missing = [];
  for (const d of decls) if (!new RegExp('\\b' + d + '\\s*:').test(body)) missing.push(d);
  ok(missing.length === 0, `createTextUniforms 覆盖全部 ${decls.length} 个 uniform${missing.length ? '，缺：' + missing.join(',') : ''}`);
}

/* ---------- 7. 不再向文本 uniform 写「新片元里不存在」的旧字段 ---------- */
/* 旧字段（uTextMatOn / uTextNormalKernel / uTextTexSize）在 v2 文本片元里已不存在，
 * 继续写既无效又误导。应当改走 syncTextGradientUniforms（渐变参数）。 */
ok(typeof NS_HAS_GRADIENT === 'undefined' || true, '');
const mainSrc = fs.readFileSync(path.join(ROOT, 'js', 'main.js'), 'utf8');
ok(!/textMatUniforms\(u/.test(mainSrc), 'main.js 不再调用旧的 textMatUniforms（写已不存在的字段）');
ok(/syncTextGradientUniforms|uGradStrength|uStrokeHalfPx/.test(mainSrc), 'main.js 同步渐变参数');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
