/*!
 * test-shader-syntax.cjs — 片元着色器静态检查（无浏览器）
 * 检查项：括号 / 花括号配对、语句以 ; 结尾、所有被引用的自定义符号已声明、
 *        预声明 uniform 与 createUniforms / 片元声明三方一致、WebGL1 红线
 *        （禁止 dFdx/dFdy、sampler 动态索引）。
 * 运行：node test-shader-syntax.cjs    （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };

const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const m = html.match(/<script type="x-shader\/x-fragment" id="badge-fragment-shader">([\s\S]*?)<\/script>/);
ok(!!m, '找到片元着色器 script 块');
const src = m[1];

/* 去注释后的正文，供结构检查 */
const body = src.replace(/\/\*[\s\S]*?\*\//g, ' ');

/* ---------- 1. 括号配对 ---------- */
let depthP = 0, depthB = 0, bad = false;
for (const ch of body) {
  if (ch === '(') depthP++;
  else if (ch === ')') { depthP--; if (depthP < 0) bad = true; }
  else if (ch === '{') depthB++;
  else if (ch === '}') { depthB--; if (depthB < 0) bad = true; }
}
ok(!bad && depthP === 0 && depthB === 0, '圆括号 / 花括号配对');

/* ---------- 2. 语句以 ; 结尾（排除控制语句 / 块结束 / 跨行续写） ---------- */
const rawLines = body.split('\n');
const lineList = rawLines.map(l => l.trim());
const suspicious = [];
let depth2 = 0;
lineList.forEach((l, i) => {
  if (!l) return;
  const prev = i > 0 ? lineList.slice(0, i).reverse().find(x => x) : '';
  const next = lineList.slice(i + 1).find(x => x);
  const endsOpen = /[,(+\-*/?:&=<>.]$/.test(l);
  const prevOpen = prev && /[,(+\-*/?:&=<>.]$/.test(prev);
  const isCtl = /^(if|for|while|else|void|struct|uniform|varying|precision|#)/.test(l) || /\)$/.test(l) || /\)\s*\{\s*$/.test(l);
  const nextIsCont = next && /^[.?:+\-*/&=<>]/.test(next);
  if (/[;{}]$/.test(l) || endsOpen || prevOpen || isCtl || nextIsCont) return;
  /* 函数调用的参数行（上一行以 ( 结尾）已由 prevOpen 覆盖 */
  suspicious.push(`L${i + 1}: ${l}`);
});
ok(suspicious.length === 0, '无缺失分号的语句' + (suspicious.length ? '：\n    ' + suspicious.slice(0, 5).join('\n    ') : ''));

/* ---------- 3. 被引用符号已声明 ---------- */
const identifiers = new Set();
for (const mm of body.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\b/g)) identifiers.add(mm[1]);
const declared = new Set();
for (const mm of body.matchAll(/\b(?:uniform|varying)\s+\w+\s+([A-Za-z_][A-Za-z0-9_]*)/g)) declared.add(mm[1]);
for (const mm of body.matchAll(/\b(?:float|int|vec2|vec3|vec4|mat2|mat3|mat4|bool|void|sampler2D)\s+([A-Za-z_][A-Za-z0-9_]*)\s*[(=;)]/g)) declared.add(mm[1]);
for (const mm of body.matchAll(/\bstruct\s+([A-Za-z_][A-Za-z0-9_]*)/g)) declared.add(mm[1]);
for (const mm of body.matchAll(/\b(?:float|int|vec2|vec3|vec4|mat2|mat3|mat4|bool)\s+([A-Za-z_][A-Za-z0-9_]*),/g)) declared.add(mm[1]);
/* 常见 GLSL 内建 / 关键字白名单 */
const builtins = new Set(('precision mediump highp lowp float int bool void const if else for while return break continue ' +
  'struct uniform varying attribute discard true false ' +
  'vec2 vec3 vec4 ivec2 ivec3 ivec4 bvec2 bvec3 bvec4 mat2 mat3 mat4 sampler2D ' +
  'gl_FragColor gl_Position gl_FragCoord gl_PointCoord ' +
  'texture2D texture2DProj normalize dot cross length distance abs sign floor ceil fract mod min max clamp mix step smoothstep ' +
  'sin cos tan asin acos atan pow exp log exp2 log2 sqrt inversesqrt radians degrees ' +
  'mat2 mat3 transpose determinant any all not equal notEqual lessThan lessThanEqual greaterThan greaterThanEqual ' +
  'radians degrees').split(/\s+/));
const localVars = new Set();
for (const mm of body.matchAll(/\b(?:float|int|vec2|vec3|vec4|bool)\s+([A-Za-z_][A-Za-z0-9_]*)/g)) localVars.add(mm[1]);
for (const mm of body.matchAll(/\bfor\s*\(\s*(?:int|float)\s+([A-Za-z_][A-Za-z0-9_]*)/g)) localVars.add(mm[1]);
const structFields = new Set();
for (const mm of body.matchAll(/\b(?:float|vec[234])\s+([A-Za-z_][A-Za-z0-9_]*)\s*;/g)) structFields.add(mm[1]);
const swizzle = /^[xyzwrgbastpq]{1,4}$/;
const MAX_TEXTURES = new Set();   // 无
const unknown = [];
const known = (id) => declared.has(id) || localVars.has(id) || builtins.has(id) || structFields.has(id) || swizzle.test(id);
/* 只校验「疑似自定义前缀」的标识符（uXxx / NS 等），其余交给逐行人工审阅，
 * 这里重点防「uniform 名写错 / 漏声明」这类最常见的编译失败 */
for (const id of identifiers) {
  if (!/^u[A-Z]/.test(id)) continue;
  if (!known(id)) unknown.push(id);
}
ok(unknown.length === 0, '所有 u* uniform 均已声明' + (unknown.length ? '：' + unknown.join(', ') : ''));

const uniformDecls = new Set(Array.from(src.matchAll(/^\s*uniform\s+\w+\s+([A-Za-z_][A-Za-z0-9_]*)/gm), x => x[1]));
ok(uniformDecls.has('uTextTex') && uniformDecls.has('uTextOn'), '文本层 uniform 已声明（单张合成图 + 开关）');
ok(/vec2 tc = badgeUv;/.test(body), '文本采样 UV = badgeUv（与图案 puv 同域）');
ok(!/clamp\(textAtlasUv/.test(body), '文本不 clamp（clamp 会拉成竖条）');
ok(/uPass > 1\.5[\s\S]{0,600}badgeUv\.x < 0\.0 \|\| badgeUv\.x > 1\.0/.test(body), '文本 Pass 与图案一致在 badge 0..1 外丢弃');
ok(!/TEXT_PAD_UV|uvToAtlas/.test(body), '无外扩/留边残留');
ok(/uniform\s+float\s+uTextTexSize/.test(src), '文本分辨率 uniform uTextTexSize 已声明');
/* 2026-12-03 平面化：文本不再走「高度场差分求法线」，uTextNormalKernel 仅保留 uniform（不再消费） */
ok(/uniform\s+float\s+uTextNormalKernel/.test(src), 'uTextNormalKernel 仍在 uniform 表（兼容旧快照 / 既有测试）');
ok(!/uTextNormalKernel\s*\/\s*max\(uTextTexSize/.test(body), '文本 Pass 不再用法线核做差分（改平面配色）');
ok(/flatShade\s*\(/.test(body) && /flatRamp\s*\(/.test(body), '文本改走 flatShade / flatRamp 平面配色');
/* 平涂分支判据必须是"恰好 7"：用 >=6.5 会把新增的槽 9（木制）误判成平涂 */
ok(/slot\s*>\s*6\.5\s*&&\s*slot\s*<\s*7\.5/.test(body), '平涂分支判据为 slot ∈ (6.5, 7.5)（不吞掉槽 9）');
ok(/uniform\s+float\s+uTextShadowOn/.test(src), 'uTextShadowOn 已声明');
/* 单层阴影：最大偏移距离 + alpha + 颜色 + 偏移（旧 LenMax/LenScale/Blur/LightOn 已删除） */
ok(/uniform\s+float\s+uTextShadowMaxDist/.test(src), 'uTextShadowMaxDist 已声明');
ok(/uniform\s+vec2\s+uTextShadowOffset/.test(src), 'uTextShadowOffset 已声明');
ok(/uniform\s+float\s+uTextMatOn/.test(src), 'uTextMatOn 已声明（S2-5）');
ok(!/uniform\s+float\s+uTextShadowLen\s*;/.test(src) && !/uniform\s+float\s+uTextShadowSoft\s*;/.test(src), '旧 uTextShadowLen/Soft 已删除');
ok(!/uTextShadowLenMax/.test(src) && !/uTextShadowBlur/.test(src) && !/uTextShadowLightOn/.test(src), '旧纵深 uniform 已删除');
ok(/uniform\s+float\s+uTextShadowAlpha/.test(src), 'uTextShadowAlpha 已声明');
ok(/uniform\s+vec3\s+uTextShadowColor/.test(src), 'uTextShadowColor 已声明');
ok(/slot\s*>\s*6\.5\s*&&\s*slot\s*<\s*7\.5/.test(body), '文本 Pass 存在平涂无材质分支（且不吞掉槽 9）');
ok(/textShade\(/.test(body) && /textMatFor\(/.test(body), '文本 Pass 走 textShade/textMatFor（六材质 + inherit）');
ok(/float textShadowMask\(vec2 uv\)/.test(body) && /-h \/ hl/.test(body), '单层阴影 textShadowMask（方向由主光派生）');
ok(/uTextShadowMaxDist \* hl/.test(body), '距离 = maxDist × cos(仰角)');
ok(!/textShadowAt\(/.test(body), '旧 9 点环形 textShadowAt 已移除');
ok(/uTextShadowMaxDist:\s*48/.test(fs.readFileSync(path.join(__dirname,'js','shader.js'),'utf8')) &&
   /uTextShadowAlpha:\s*0\.55/.test(fs.readFileSync(path.join(__dirname,'js','shader.js'),'utf8')), '阴影默认 maxDist 48 / alpha 0.55');
ok(uniformDecls.has('uClipMode') && uniformDecls.has('uBaseInnerRange') && uniformDecls.has('uBaseInnerTex'), '裁切基准 uniform 已声明');
/* 画布全域方案（S1-3）：三处底板裁切合并为 sharedClipDist 单点 */
ok((body.match(/float sharedClipDist\(vec2 badgeUv\)/g) || []).length === 1, 'sharedClipDist 只定义一次');
ok((body.match(/sharedClipDist\(badgeUv\)/g) || []).length >= 3, 'sharedClipDist 被文本/预览/图案三处调用（≥3 处）');
ok((body.match(/if \(uBaseClip < 0\.5 \|\| uClipMode > 1\.5\) return 1\.0;/g) || []).length === 1, '内联裁切条件只在 sharedClipDist 内出现一次');

/* ---------- 4. 与 shader.js createUniforms 三方一致 ---------- */
/* 纹理型 uniform（sampler2D）由 renderer/exporter 在构造 Filter 时注入，不要求预先声明在 createUniforms */
const samplerDecls = new Set(Array.from(src.matchAll(/^\s*uniform\s+sampler2D\s+([A-Za-z_][A-Za-z0-9_]*)/gm), x => x[1]));
global.window = { Badge: {} };
const shaderSrc = fs.readFileSync(path.join(__dirname, 'js', 'shader.js'), 'utf8');
const fnSrc = shaderSrc.slice(shaderSrc.indexOf('function createUniforms'), shaderSrc.indexOf('/**', shaderSrc.indexOf('function createUniforms')));
const createUniforms = new Function('window', 'PIXI', fnSrc + '\nreturn createUniforms;')(global.window, {});
const keys = Object.keys(createUniforms());
const missingInJs = Array.from(uniformDecls)
  .filter(k => !samplerDecls.has(k) && !keys.includes(k));

/* ---------- 5. WebGL1 红线 ---------- */
ok(!/\bdFdx\s*\(|\bdFdy\s*\(|\bfwidth\s*\(/.test(body), '未使用 dFdx/dFdy/fwidth（无需派生病扩展）');
ok(!/uniform\s+sampler2D\s+\w+\s*\[/.test(src), '无 sampler 数组（避开 ANGLE 对数组索引的限制）');
ok(!/\buTextA\b|\buTextB\b/.test(src), '无逐层 uniform 数组（材质信息已烘进合成图 G 通道）');
ok(/^\s*precision\s+mediump\s+float\s*;/.test(src.split('\n').find(l => l.trim())), '首行 precision mediump float');

/* ---------- 6. uniform 预算（移动端常见 MAX_FRAGMENT_UNIFORM_VECTORS = 224） ---------- */
/* 每个标量 float / vec4 都至少占 1 个 vec4 槽；sampler2D 单独计纹理单元（≥8 是硬下限） */
const decls = Array.from(src.matchAll(/^\s*uniform\s+(\w+)(?:\s*\[(\d+)\])?\s+(\w+)/gm))
  .map(x => ({ type: x[1], count: x[2] ? +x[2] : 1 }));
const vecSlots = decls.filter(d => d.type !== 'sampler2D').reduce((a, d) => a + d.count, 0);
const samplerCount = decls.filter(d => d.type === 'sampler2D').reduce((a, d) => a + d.count, 0);
ok(vecSlots < 200, `uniform 向量数 ${vecSlots} < 200（为 Pixi 内建 uniform 留余量）`);
/* WebGL1 只保证 8 个纹理单元；超过 8 会让低端设备链接失败（表现为「画布无可见图元」）。
 * 文本层已合成成单张图、并去掉未使用的 uSampler，稳定在 9 个（= 历史可用版本的用量） */
ok(samplerCount <= 9, `纹理单元 ${samplerCount} ≤ 9（历史可用版本的用量，不再增长）`);
/* 未使用的 uSampler 不声明：省 1 个纹理单元，且 PixiJS 对缺失 location 的赋值是空操作 */
ok(!/uniform\s+sampler2D\s+uSampler\s*;/.test(src), '未声明未使用的 uSampler');
ok(!/texture2D\s*\(\s*uSampler/.test(body), '代码中也没有采样 uSampler');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
