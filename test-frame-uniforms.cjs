/*!
 * test-frame-uniforms.cjs — 帧级 uniform 单点（S2-3）
 * 目标：预览 4 套过滤器 + 导出 3 套过滤器都必须经 NS.shader.frameUniforms 写
 *       光照方向 / 补光 / 时间 / AA / 相机；不得各 Pass 自行赋值。
 * 运行：node test-frame-uniforms.cjs   （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };

/* ---------- 1. frameUniforms 纯行为 ---------- */
global.window = { Badge: {} };
const shaderSrc = read('js/shader.js');
new Function('window', shaderSrc + '\n')(global.window);
const S = global.window.Badge.shader;
ok(!!S && typeof S.frameUniforms === 'function', 'shader.js 导出 frameUniforms');

const u = {};
const ctx = {
  lightDir: [0.5, -0.5, 0.7071], fillDir: [-0.5, 0.5, 0.4226],
  time: 1.25, aaPx: 0.8, viewScale: [2, 2], viewOffset: [0.25, 0.5],
};
const written = S.frameUniforms(u, ctx);
/* frameUniforms 现在会把光照方向归一化（阴影长度公式假设 |L| = 1），
 * 所以这里断言「方向相同且模长为 1」，而不是对象引用相等。 */
const sameDir = (a, b) => {
  const la = Math.hypot(a[0], a[1], a[2]), lb = Math.hypot(b[0], b[1], b[2]);
  return Math.abs(la - 1) < 1e-9 && Math.abs(lb - 1) < 1e-9
    && Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9 && Math.abs(a[2] - b[2]) < 1e-9;
};
ok(Array.isArray(u.uLightDir) && sameDir(u.uLightDir, [0.5, -0.5, 0.7071].map(v => v / Math.hypot(0.5, -0.5, 0.7071))),
  'frameUniforms 写 uLightDir（已归一化）');
ok(Array.isArray(u.uFillDir) && Math.abs(Math.hypot(u.uFillDir[0], u.uFillDir[1], u.uFillDir[2]) - 1) < 1e-9,
  'frameUniforms 写 uFillDir（已归一化）');
/* 零向量不应产生 NaN，而是回落到正上方光 */
const u0 = {};
S.frameUniforms(u0, { lightDir: [0, 0, 0] });
ok(u0.uLightDir[0] === 0 && u0.uLightDir[1] === 0 && u0.uLightDir[2] === 1, '零向量光照回落 (0,0,1)，不产生 NaN');
ok(u.uTime === 1.25 && u.uAaPx === 0.8, 'frameUniforms 写 uTime/uAaPx');
ok(u.uViewScale === ctx.viewScale && u.uViewOffset === ctx.viewOffset, 'frameUniforms 写相机');
ok(written && Object.keys(written).length === 6, 'frameUniforms 返回 6 个写入键');

/* 只写这 6 个键：不得触碰光照强度/材质/阴影等别的 uniform */
const u2 = { uLightIntensity: 7, uTextShadowOn: 1, uMatPriority: 0 };
S.frameUniforms(u2, ctx);
ok(u2.uLightIntensity === 7 && u2.uTextShadowOn === 1 && u2.uMatPriority === 0, 'frameUniforms 不越界写其它 uniform');

/* 非法输入：不做任何写入、不抛错 */
const u3 = {};
const r3 = S.frameUniforms(u3, { lightDir: [1, 2], time: NaN });
ok(r3 && u3.uLightDir === undefined && u3.uTime === undefined, '非法 ctx 被忽略（长度/NaN 校验）');
ok(S.frameUniforms(null, ctx) === null, 'null 目标返回 null');

/* ---------- 2. createUniforms 预声明 uTextMatOn ---------- */
const keys = Object.keys(S.createUniforms());
ok(keys.includes('uTextMatOn'), 'createUniforms 预声明 uTextMatOn');
ok(keys.includes('uLightDir') && keys.includes('uFillDir'), 'createUniforms 预声明光照 uniform');

/* ---------- 3. 接线：renderer 走 frameUniforms，main 注入 lightProvider ---------- */
const rendererSrc = read('js/renderer.js');
const mainSrc = read('js/main.js');
const exporterSrc = read('js/exporter.js');
ok(/NS\.shader\.frameUniforms\(u, ctx\)/.test(rendererSrc), 'renderer.tick 经 frameUniforms 写帧级 uniform');
ok(/function buildFrameCtx/.test(rendererSrc) && /lightProvider/.test(rendererSrc), 'renderer 有 lightProvider 注入点');
ok(/NS\.renderer\.setLightProvider\(lightProviderCtx\)/.test(mainSrc), 'main 注入 lightProvider');
ok(/NS\.renderer\.syncFrameUniforms\(\)/.test(mainSrc), 'main.sync 末尾立即同步一次帧级 uniform');
ok(/NS\.lighting\.lightDirFromPointer\(src\.px, src\.py\)/.test(mainSrc) && /const src = animLight \|\| state\.light;/.test(mainSrc),
  'lightProvider 与 syncUniforms 同源（lightDirFromPointer；F5 预览优先用 animLight）');
ok(/NS\.shader\.frameUniforms\(exportFilter\.uniforms, [\s\S]{0,80}?\)/.test(exporterSrc) ||
  /shader\.frameUniforms\(/.test(exporterSrc), 'exporter 也经 frameUniforms（导出一致）');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
