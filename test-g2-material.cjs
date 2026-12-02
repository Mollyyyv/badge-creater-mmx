/*!
 * test-g2-material.cjs — G2「文本材质槽与图案层一致」的回归护栏
 *
 * 背景：沙箱内无像素截图，本测试用**代码不变量**锁定「文本与图案走同一套材质/光照」：
 *   ① 材质来源同一份：文本槽 0 → LUT s=7 INHERIT（与图案同 data）；1..6 → PRESETS 打包
 *   ② 解包单点：texelToMat；matRegion/matInherit 都走它
 *   ③ 着色单点：文本 Pass 与预览 Pass 都走 textMatFor + textShade
 *   ④ 光照同源：frameUniforms 是唯一写入口；renderer 注入 lightProvider 每帧刷新
 *   ⑤ LUT 永不回落到白纹理（否则解出 holoStrength=1）
 *   ⑥ 逃生阀：uTextMatOn=0 时两 Pass 都强制平涂（slot=7）
 *
 * 运行：node test-g2-material.cjs   （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };

const html = read('index.html');
const main = read('js/main.js');
const shader = read('js/shader.js');
const renderer = read('js/renderer.js');
const exporter = read('js/exporter.js');
const regionize = read('js/regionize.js');
const frag = html.match(/<script type="x-shader\/x-fragment" id="badge-fragment-shader">([\s\S]*?)<\/script>/)[1];
const body = frag.replace(/\/\*[\s\S]*?\*\//g, ' ');
const expr = (body.match(/Mat matRegion\(float slot\)\s*\{([\s\S]*?)\n\}/) || [])[1] || '';

/* ---------- ① 材质来源同一份 ---------- */
ok(/LUT_INHERIT_SLOT = 7/.test(regionize), 'LUT 定义 INHERIT 槽 = 7');
ok(/writeLutSlot\(px, LUT_INHERIT_SLOT, liveMat\)/.test(regionize), 'LUT s=7 写入 liveMat（图案层当前材质）');
ok(/if \(!liveMat \|\| !Array\.isArray\(liveMat\.baseColor\)\)/.test(regionize), 'regionLutPixels 强制 liveMat');
ok(/applyRegionTextures[\s\S]{0,400}regionLutPixels\(ap \? ap\.regionGraph : null, state\.mat\)/.test(main), '预览上传 LUT 时传 state.mat');
/* 逐图案作用域（2026-12-01 方案 01 册 §3.4）：图案槽的 INHERIT 槽 7 = 该图案 effective 材质，
 * 槽 8 = 自动配色跟随材质。文本 LUT 仍传 state.mat（见上一行）。 */
ok(/regionLutPixels\(item\.regionGraph, effectiveMaterial\(item\), colorizeMatOf\(item\)\)/.test(main),
  '图案槽按项上传 LUT 时传 effectiveMaterial(item) + colorizeMat');
ok(/regionLutPixels\(it\.regionGraph, rr\.mat \|\| state\.mat, colorizeOf\(it\)\)/.test(exporter),
  '导出图案槽同样传 effective 材质 + colorizeMat（与预览同口径）');
ok(/regionLutPixels\(items\[0\] && items\[0\]\.regionGraph, state\.mat\)/.test(exporter), '导出上传 LUT 时传 state.mat');
ok(/if \(state\.textLayers && state\.textLayers\.length\) applyRegionTextures\(\);/.test(main), '切换全局材质后重传 LUT');

/* ---------- ② 解包单点 ---------- */
ok((body.match(/Mat texelToMat\(/g) || []).length === 1, 'texelToMat 只定义一次');
ok(/texelToMat\(matLutFetch\(s, 0\.0\)/.test(expr), 'matRegion 走 texelToMat');
ok(/Mat matInherit\(\)/.test(body) && /matLutFetch\(7\.0, 0\.0\)/.test(body), 'matInherit 读 s=7');
ok(!/uRegionLut = regionLutTexture \|\| PIXI\.Texture\.WHITE/.test(renderer) &&
  !/uRegionLut = exportRegionLutTexture \|\| PIXI\.Texture\.WHITE/.test(exporter), 'LUT 不再回落 WHITE 占位（构造期占位除外）');

/* ---------- ③ 着色单点 ----------
 * 2026-12-03 v2：文本不再借道图案层材质（textMatFor / textShade 已随统一片元的
 * 文本分支一起删除），改为「特征色 + ramp5 径向渐变」。下面锁定 v2 的对应不变量：
 * ramp5 只定义一次、材质解析只有一个入口、渐变参数来自材质表。 */
const tfrag = html.match(/<script type="x-shader\/x-fragment" id="text-fragment-shader">([\s\S]*?)<\/script>/)[1];
const tbody = tfrag.replace(/\/\*[\s\S]*?\*\//g, ' ');
ok((tbody.match(/vec3 ramp5\(/g) || []).length === 1, 'ramp5 在文本片元中只定义一次');
ok((tbody.match(/vec3 featureColor\(/g) || []).length === 1, 'featureColor 只定义一次（色表唯一入口）');
ok(/const float MAT_STRIDE = 5\.0;/.test(tbody) && /const float LUT_W = 256\.0;/.test(tbody),
  '文本片元的色表步长需与 js/text-materials.js 一致（STRIDE=5 / LUT_W=256）');
ok(/uColorLut/.test(tbody) && /uTextMatIdTex/.test(tbody), '文本片元按材质索引查特征色表');
/* 图层的旧材质路径确实已经不在图案片元里了（防止误以为还在用） */
ok(!/Mat textMatFor\(float slot, vec4 C\)\s*\{/.test(body), '图案片元不再定义 textMatFor（v2 已解耦）');

/* ---------- ④ 光照同源 ---------- */
ok(/function frameUniforms\(u, ctx\)/.test(shader), 'shader 导出 frameUniforms');
ok(/NS\.shader\.frameUniforms\(u, ctx\)/.test(renderer), 'renderer.tick 经 frameUniforms');
ok(/NS\.renderer\.setLightProvider\(lightProviderCtx\)/.test(main), 'main 注入 lightProvider');
ok(/NS\.shader\.frameUniforms\(u, frameCtx\)/.test(exporter), '导出经 frameUniforms');

/* ---------- ⑤ 逃生阀（v2：uMatOn） ---------- */
ok(/bool useMat = \(uMatOn > 0\.5\)/.test(tbody), 'uMatOn=0 时文本走纯色（逃生阀）');
ok(/uMatOn: 1/.test(shader), 'createTextUniforms 默认开启材质渐变');
ok(/matOn: state\.textMatOn !== false/.test(main), 'main 把 textMatOn 传给 syncTextGradientUniforms');

/* ---------- ⑥ 线稿预览语义（D11，v2） ---------- */
ok(/\(uUnlit < 0\.5\)/.test(tbody), 'unlit 下不做材质渐变（只出纯色，与线稿预览语义一致）');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
