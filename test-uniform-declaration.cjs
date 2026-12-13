#!/usr/bin/env node
'use strict';
/*
 * test-uniform-declaration.cjs — 片元引用的每个 uniform 都必须在对应的 uniforms 工厂里声明
 *
 * 背景（2026-12-07 真实故障，本文件就是为它写的）：
 *   为了让文本「不被底座切断」，片元加了
 *       vec2 textUv = badgeUv * uTextUvScale + uTextUvOffset;
 *   但 `createTextUniforms()` 里**没有**这两个字段。
 *   WebGL 中从未赋值过的 uniform 默认为 **0**，于是：
 *       textUv = badgeUv * 0 + 0 = (0,0)
 *   → 所有像素都采样图集左上角的一个点 → 文字整段不可见。
 *   而导出侧显式赋了值，所以「画布没字、导出有字」。
 *
 * 这类缺陷的可怕之处：语法正确、测试全绿、atlas 有内容、sprite 可见，
 * 只有真正渲染时才暴露。所以必须用静态规则把「引用即声明」锁死。
 *
 * 断言：
 *   U1 两个片元（#badge-fragment-shader / #text-fragment-shader）里出现的所有 uniform 名，
 *      都必须在 shader.js 的 createUniforms / createTextUniforms 返回值里出现
 *   U2 shader.js 里每个 uniform 工厂的返回对象都不为空
 *   U3 uTextUvScale / uTextUvOffset 的初值必须是恒等映射 (1,1)/(0,0)
 *   U4 main.js 不得用 `if (u.uTextUvScale)` 这类真值判断来"可选地"赋值
 *
 * 用法：node test-uniform-declaration.cjs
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

const html = read('index.html');
const shaderSrc = read('js/shader.js');
const mainSrc = read('js/main.js');

/* ---------- 抽取两个片元里声明的 uniform ---------- */
function shaderUniforms(id) {
  const re = new RegExp('<script type="x-shader/x-fragment" id="' + id + '">([\\s\\S]*?)</script>');
  const m = html.match(re);
  if (!m) return null;
  const body = m[1].replace(/\/\*[\s\S]*?\*\//g, ' ');
  const out = new Set();
  const ure = /^\s*uniform\s+\w+\s+([A-Za-z_][\w]*)\s*;/gm;
  let x;
  while ((x = ure.exec(body))) out.add(x[1]);
  return out;
}

const badgeU = shaderUniforms('badge-fragment-shader');
const textU = shaderUniforms('text-fragment-shader');
ok(!!badgeU && badgeU.size > 10, 'U0a 解析出图案片元 uniform（' + (badgeU ? badgeU.size : 0) + ' 个）');
ok(!!textU && textU.size > 5, 'U0b 解析出文本片元 uniform（' + (textU ? textU.size : 0) + ' 个）');

/* ---------- 真正执行 shader.js，拿到两个工厂的实际返回键 ---------- */
let createdBadge = null, createdText = null;
{
  const sandbox = {
    window: null,
    console: { log() {}, warn() {}, error() {} },
    document: {
      addEventListener() {}, readyState: 'complete',
      getElementById: (id) => {
        /* shader.js 会 getElementById 读片元源码；这里直接给一个含 id 的假元素 */
        return { textContent: '', getAttribute: () => null };
      },
    },
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  try {
    vm.runInContext(shaderSrc, sandbox, { filename: 'shader.js' });
    const S = sandbox.Badge && sandbox.Badge.shader;
    if (S && S.createUniforms) createdBadge = S.createUniforms();
    if (S && S.createTextUniforms) createdText = S.createTextUniforms();
  } catch (e) {
    console.log('  · 加载 shader.js 抛错（可能是 DOM 桩不足）：' + e.message);
  }
}
ok(!!createdBadge, 'U2a createUniforms() 可调用并返回对象');
ok(!!createdText, 'U2b createTextUniforms() 可调用并返回对象');

/* ---------- U1 引用即声明（核心断言） ---------- */
function checkDeclared(uniforms, factoryName) {
  if (!uniforms || !createdBadge) return;
  /* 文本片元用文本工厂；图案片元用图案工厂。
   * 注意：图案片元与文本片元共用一部分名字（uViewScale 等），但各自有独立 uniform 组。 */
  const missing = [...uniforms].filter(n => !(n in createdText) && !(n in createdBadge));
  ok(missing.length === 0,
    'U1 ' + factoryName + ' 引用的 uniform 都已在工厂里声明：' +
    (missing.length ? '缺少 ' + missing.join(', ') : 'OK'));
}

/* 逐个片元检查：必须能在**它自己那一组** uniform 里找到 */
/* 纹理类 uniform 由 renderer / exporter 在运行时注入（Texture.fromBuffer），
 * 不在工厂返回值里 —— 这是既有设计，登记为白名单（带理由）。 */
const TEXTURE_UNIFORMS = new Set([
  'uSdfTex', 'uBaseSdfTex', 'uAlbedoTex', 'uPaintTex', 'uIdTex',
  'uRegionColorTex', 'uRegionLut', 'uBaseInnerTex',
  'uTextTex', 'uTextColorTex', 'uTextMatIdTex', 'uColorLut',
]);

function checkOwnSet(uniforms, own, ownerName) {
  if (!uniforms || !own) return;
  const missing = [...uniforms].filter(n => !(n in own) && !TEXTURE_UNIFORMS.has(n));
  ok(missing.length === 0,
    'U1 ' + ownerName + ' 的 uniform 全部在自己的工厂里声明：' +
    (missing.length ? '缺少 ' + missing.join(', ') : 'OK'));
}
checkOwnSet(badgeU, createdBadge, '图案片元');
checkOwnSet(textU, createdText, '文本片元');

/* ---------- U3 恒等初值 ---------- */
ok(createdText && Array.isArray(createdText.uTextUvScale) &&
  createdText.uTextUvScale[0] === 1 && createdText.uTextUvScale[1] === 1,
  'U3a uTextUvScale 初值为 [1,1]（实际 ' + JSON.stringify(createdText && createdText.uTextUvScale) + '）');
ok(createdText && Array.isArray(createdText.uTextUvOffset) &&
  createdText.uTextUvOffset[0] === 0 && createdText.uTextUvOffset[1] === 0,
  'U3b uTextUvOffset 初值为 [0,0]（实际 ' + JSON.stringify(createdText && createdText.uTextUvOffset) + '）');

/* ---------- U4 main.js 不得用真值判断"可选赋值" ---------- */
/* 先剥注释：修复说明里会引用 `if (u.uTextUvScale)` 作为反例 */
const mainCode = mainSrc
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
ok(!/if \(u\.uTextUvScale\)\s*u\.uTextUvScale\s*=/.test(mainCode),
  'U4a main.js 不再用 `if (u.uTextUvScale)` 判空赋值');
ok(!/if \(u\.uTextUvOffset\)\s*u\.uTextUvOffset\s*=/.test(mainCode),
  'U4a2 main.js 不再用 `if (u.uTextUvOffset)` 判空赋值');
ok(/u\.uTextUvScale = du\.scale;/.test(mainCode), 'U4b 直接赋值 uTextUvScale');
ok(/u\.uTextUvOffset = du\.offset;/.test(mainCode), 'U4c 直接赋值 uTextUvOffset');

/* ---------- U5 回归哨兵：片元确实用到了这两个 uniform ---------- */
ok(/badgeUv \* uTextUvScale \+ uTextUvOffset/.test(html),
  'U5 片元确实用 uTextUvScale/uTextUvOffset（这条与 U1 配合才有意义）');

/* ---------- 输出 ---------- */
if (fails.length) {
  console.log('[uniform-declaration] FAIL ' + fails.length + ' 项');
  process.exit(1);
}
console.log('[uniform-declaration] PASS ' + pass + ' 项 · 图案 ' + (badgeU ? badgeU.size : 0) +
  ' 个 / 文本 ' + (textU ? textU.size : 0) + ' 个 uniform');
