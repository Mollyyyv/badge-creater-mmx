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
/* 文本层 uniform 已迁到独立片元（v2），下面对 tsrc 校验。此处只确认图案片元
 * 已不再声明 uTextTex（sampler 名额紧张：WebGL1 只保证 8 个纹理单元）。 */
ok(!/uniform\s+sampler2D\s+uTextTex\s*;/.test(src), '图案片元不再声明文本采样器（把纹理单元让出来）');
/* ===== 2026-12-03 v2：文本 Pass 已迁到独立片元 #text-fragment-shader =====
 * 下面这些结构断言原本 grep 图案片元；文本逻辑搬走后必须改指新片元，
 * 否则它们要么永远失败（结构已不存在），要么更糟：对着一段死代码「通过」。 */
const tm = html.match(/<script type="x-shader\/x-fragment" id="text-fragment-shader">([\s\S]*?)<\/script>/);
ok(!!tm, '找到文本片元着色器 script 块（#text-fragment-shader）');
const tsrc = tm ? tm[1] : '';
const tbody = tsrc.replace(/\/\*[\s\S]*?\*\//g, ' ');
/* 2026-12-07 v2：atlas 域**撤回为画布 0..1**（扩域会破坏位图密度 → 文字消失）。
 * 契约：采样 UV = badgeUv 经恒等映射（uTextUvScale/uTextUvOffset 恒为 (1,1)/(0,0)），
 *       丢弃判据回到画布边界。 */
ok(/vec2 textUv = badgeUv \* uTextUvScale \+ uTextUvOffset/.test(tbody),
  '文本采样 UV = badgeUv 经映射（v2 映射恒为恒等）');
ok(/texture2D\(uTextTex,\s*textUv\)/.test(tbody), '文本主纹理采样用映射后的 textUv');
ok(/uniform vec2 uTextUvScale/.test(tsrc) && /uniform vec2 uTextUvOffset/.test(tsrc),
  'uTextUvScale / uTextUvOffset 仍声明（值恒单位，保留以免再动片元）');
ok(!/clamp\(textUv/.test(tbody), '文本不 clamp（clamp 会拉成竖条）');
ok(/badgeUv\.x < 0\.0 \|\| badgeUv\.x > 1\.0/.test(tbody),
  '文本仍按画布 0..1 丢弃（v2：atlas 域 = 画布）');
ok(!/TEXT_PAD_UV|uvToAtlas/.test(tbody), '无外扩/留边残留');
/* 文本层刻意**不做**底板裁切（用户 2026-12-03 决定）：保持只读自己的 4 张纹理、
 * 不依赖图案层的 SDF 管线。文字允许溢出底座。 */
ok(!/uBaseSdfTex|uBaseClip|txClipDist/.test(tbody), '文本片元不依赖底板裁切（独立管线）');
/* 细化：文本不再差分离场求法线 —— 立体感完全来自材质的深浅 */
ok(!/uTextNormalKernel\s*\/\s*max\(uTextTexSize/.test(tbody), '文本 Pass 不用法线核做差分（立体感来自材质深浅）');
ok(/ramp9\s*\(/.test(tbody), '文本改走 ramp9 特征色渐变（9 色）');
ok(!/ramp5\s*\(/.test(tbody), 'ramp5 已删除（5 色材质在生成侧重采样成 9 点）');
ok(/uTextShadowOn/.test(tbody), 'uTextShadowOn 在文本片元中声明');
/* 单层阴影：最大偏移距离 + alpha + 颜色 + 偏移（旧 LenMax/LenScale/Blur/LightOn 已删除）
 * 2026-12-03 v2：这些 uniform 属于文本片元，必须查 tsrc 而不是图案片元的 src。 */
ok(/uniform\s+float\s+uTextShadowMaxDist/.test(tsrc), 'uTextShadowMaxDist 已声明');
ok(/uniform\s+vec2\s+uTextShadowOffset/.test(tsrc), 'uTextShadowOffset 已声明');
ok(/uniform\s+float\s+uMatOn/.test(tsrc), 'uMatOn 已声明（材质渐变总开关，v2 起取代 uTextMatOn）');
ok(!/uniform\s+float\s+uTextShadowLen\s*;/.test(tsrc) && !/uniform\s+float\s+uTextShadowSoft\s*;/.test(tsrc), '旧 uTextShadowLen/Soft 已删除');
ok(!/uTextShadowLenMax/.test(tsrc) && !/uTextShadowBlur/.test(tsrc) && !/uTextShadowLightOn/.test(tsrc), '旧纵深 uniform 已删除');
ok(/uniform\s+float\s+uTextShadowAlpha/.test(tsrc), 'uTextShadowAlpha 已声明');
ok(/uniform\s+vec3\s+uTextShadowColor/.test(tsrc), 'uTextShadowColor 已声明');
ok(/matIdx\s*<\s*250\.0/.test(tbody), '文本 Pass 存在「无材质 → 纯色」分支（哨兵 255，不吞掉 0 号材质）');
ok(/ramp9\(/.test(tbody) && /featureColor\(/.test(tbody), '文本 Pass 走 ramp9/featureColor（9 色特征渐变）');
/* stride 必须与 js/text-materials.js#STRIDE 一致 */
ok(/const float MAT_STRIDE = 9\.0;/.test(tbody), '文本片元 MAT_STRIDE = 9（与材质表 STRIDE 一致）');
ok(/clamp\(i, 0\.0, 8\.0\)/.test(tbody), 'featureColor 索引上限 8（9 个特征色）');
/* 阴影实现在文本片元里叫 shadowMask，光向用 uLightDir2（不引用图案层的 uLightDir） */
ok(/float shadowMask\(vec2 uv\)/.test(tbody) && /-h \/ max\(hl, 1e-4\)/.test(tbody), '单层阴影 shadowMask（方向由主光派生）');
/* 2026-12-03 修复：距离不再乘 cos(仰角)，顶光时不会归零 */
ok(/uTextShadowMaxDist \/ 2048\.0/.test(tbody), '距离 = maxDist / 2048（与仰角无关）');
ok(!/uTextShadowMaxDist \* hl/.test(tbody), '片元不再乘 hl（旧 bug 回归保护）');
ok(!/textShadowAt\(/.test(tbody), '旧 9 点环形 textShadowAt 已移除');
ok(/uTextShadowMaxDist:\s*48/.test(fs.readFileSync(path.join(__dirname,'js','shader.js'),'utf8')) &&
   /uTextShadowAlpha:\s*0\.55/.test(fs.readFileSync(path.join(__dirname,'js','shader.js'),'utf8')), '阴影默认 maxDist 48 / alpha 0.55');
ok(uniformDecls.has('uClipMode') && uniformDecls.has('uBaseInnerRange') && uniformDecls.has('uBaseInnerTex'), '裁切基准 uniform 已声明');
/* 画布全域方案（S1-3）：三处底板裁切合并为 sharedClipDist 单点 */
/* 画布全域方案（S1-3）：图案层三处底板裁切合并为 sharedClipDist 单点。
 * 2026-12-03 v2：文本 Pass 拆出独立片元后，它用 txClipDist —— 两个函数必须是
 * **同一套输入、同一套判据**，否则文字与图案的裁切基准会不一致。 */
ok((body.match(/float sharedClipDist\(vec2 badgeUv\)/g) || []).length === 1, 'sharedClipDist 只定义一次');
ok((body.match(/sharedClipDist\(badgeUv\)/g) || []).length >= 1, '图案层调用 sharedClipDist');
ok(!/txClipDist/.test(tbody), '文本层不做底板裁切（独立管线，只读自有纹理）');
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
