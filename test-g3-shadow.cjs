/*!
 * test-g3-shadow.cjs — G3「文本阴影随光照方位角/仰角变化」的回归护栏
 *
 * 覆盖（除 test-text-shadow.cjs 的数值/常量断言外的**接线层**）：
 *   ① 参数链路：state.textShadow → NS.textShadow.params → uniform（main.syncTextPass）
 *   ② 单层偏移实现：textShadowMask 单次采样；两 Pass 共用
 *   ③ 光照源：uLightDir 由 frameUniforms 每帧写（否则阴影不会跟指针动）
 *   ④ UI：光照盘读数 + 阴影读数 + 偏移控件
 *   ⑤ 无 NaN 路径：顶光距离 0；偏移有上限 120
 *
 * 运行：node test-g3-shadow.cjs   （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

global.window = { Badge: {} };
(0, eval)(read('js/text-shadow.js'));
const TS = global.window.Badge.textShadow;

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };

const html = read('index.html');
const main = read('js/main.js');
const shader = read('js/shader.js');
const ui = read('js/ui.js');
const frag = html.match(/<script type="x-shader\/x-fragment" id="badge-fragment-shader">([\s\S]*?)<\/script>/)[1];
const body = frag.replace(/\/\*[\s\S]*?\*\//g, ' ');
/* 2026-12-03 v2：文本 Pass 拆成独立片元，阴影实现随之搬过去（函数名 shadowMask，
 * 光向用 uLightDir2 以免引用图案层的 uLightDir）。文本断言一律查这份。 */
const tFrag = html.match(/<script type="x-shader\/x-fragment" id="text-fragment-shader">([\s\S]*?)<\/script>/)[1];
const tbody = tFrag.replace(/\/\*[\s\S]*?\*\//g, ' ');

/* ---------- ① 参数链路 ---------- */
ok(/const sp = NS\.textShadow\.params\(state\.textShadow\)/.test(main), 'main 用 NS.textShadow.params 换算（单参）');
ok(/u\.uTextShadowMaxDist = sp\.maxDistPx/.test(main) && /u\.uTextShadowOffset = sp\.offsetUv/.test(main), '最大偏移/偏移下发');
ok(/uTextShadowMaxDist: 48/.test(shader), 'uniform 默认 maxDist 48');

/* ---------- ② 单层偏移实现 ---------- */
ok(/float shadowMask\(vec2 uv\)/.test(tbody), 'shadowMask 单参函数（文本片元内）');
ok(/uTextShadowMaxDist \* hl/.test(tbody), '距离 = maxDist × cos(仰角)（hl = |L.xy|）');
ok(/-h \/ max\(hl, 1e-4\)/.test(tbody) || /-h \/ hl/.test(tbody), '方向 = −normalize(uLightDir2)');
ok(/uv - dir \* distUv/.test(tbody), '单次采样 uv − dir·distUv');
ok(!/textShadowTrace/.test(tbody) && !/textShadowProj/.test(tbody), 'ray-march/textShadowProj 已移除');

/* ---------- ③ 光照源 ---------- */
ok(/uLightDir/.test(frag) && /frameUniforms/.test(shader), 'uLightDir 由 frameUniforms 写入');
/* 文本层用自己的 uLightDir2，但必须由同一个 frameUniforms/lightProvider 喂（否则阴影不跟指针动） */
ok(/uLightDir2/.test(tbody) && /uLightDir2/.test(shader), '文本阴影光向 uLightDir2 由 shader.js 下发');
ok(/lightProviderCtx|lightDirFromPointer\(src\.px, src\.py\)/.test(main), '光向与图案层同源');

/* ---------- ④ UI ---------- */
ok(/id="light-readout"/.test(html) && /drawLightDisk/.test(ui), '光照盘读数');
ok(/id="text-shadow-readout"/.test(html), '阴影读数');
ok(/azElFromPointer/.test(read('js/lighting.js')), '方位/仰角纯函数');
ok(/id="text-shadow-off-x"/.test(html) && /id="text-shadow-color"/.test(html), '偏移/颜色控件');

/* ---------- ⑤ 数值安全 ---------- */
ok(TS.project([0, 0, 1], 48).distUv === 0, '正上方光 → distUv=0（阴影收进字形）');
ok(TS.project([0, 1e-9, 1], 48).distUv === 0, '极短水平分量也不产生 NaN');
const flat = TS.project([1, 0, 0], 48);
ok(Number.isFinite(flat.distUv) && Math.abs(flat.distUv - 48 / 2048) < 1e-9, '水平光（L.z=0）：偏移 = maxDist，不除零');
const nearTop = TS.project([0, Math.cos(Math.PI / 2 - 0.001), Math.sin(Math.PI / 2 - 0.001)], 96);
ok(Number.isFinite(nearTop.distUv) && nearTop.distUv < 96 / 2048, '近顶光：偏移趋近 0（有上限、有限）');
ok(/CONST\.maxDistCap/.test(read('js/text-shadow.js')), '上限常量集中在 CONST');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
