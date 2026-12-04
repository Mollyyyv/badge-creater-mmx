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
/* 阴影参数收敛到 textPassUniforms()（预览与导出同一来源），再逐项下发到 uniform */
ok(/maxDistPx: sp\.maxDistPx/.test(main) && /offsetUv: sp\.offsetUv/.test(main), '最大偏移/偏移进入 textPassUniforms');
ok(/u\.uTextShadowMaxDist = tp\.shadow\.maxDistPx/.test(main) && /u\.uTextShadowOffset = tp\.shadow\.offsetUv/.test(main),
  '预览文本 Pass 从 textPassUniforms 下发最大偏移/偏移');
ok(/uTextShadowMaxDist: 48/.test(shader), 'uniform 默认 maxDist 48');

/* ---------- ② 单层偏移实现 ---------- */
ok(/float shadowMask\(vec2 uv\)/.test(tbody), 'shadowMask 单参函数（文本片元内）');
/* 2026-12-03 修复：距离不再乘 cos(仰角)，顶光时不会归零 */
ok(/uTextShadowMaxDist \/ 2048\.0/.test(tbody), '距离 = maxDist / 2048（与仰角无关）');
ok(!/uTextShadowMaxDist \* hl/.test(tbody), '片元不再乘 hl（旧 bug 回归保护）');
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

/* ---------- ⑤ 数值安全（2026-12-03 修复：距离不再乘 cos 仰角） ----------
 * 旧行为：project 返回 distUv = maxDist×cos(仰角)/2048，顶光时为 0 → 阴影消失。
 * 新契约：project 只返回方向；距离恒为 maxDistPx，与仰角无关。 */
ok(!('distUv' in TS.project([0, 0, 1])), 'project 不再返回 distUv（距离由调用方算）');
ok(TS.project([0, 0, 1]).dirUv[1] === -1, '正上方光 → 方向回退 (0,-1)');
{
  const p1 = TS.project([0, 1e-9, 1]);
  ok(Array.isArray(p1.dirUv) && p1.dirUv.every(Number.isFinite), '极短水平分量也不产生 NaN');
}
{
  const flat = TS.project([1, 0, 0]);
  ok(Array.isArray(flat.dirUv) && flat.dirUv.every(Number.isFinite), '水平光（L.z=0）：方向有限，不除零');
  /* 距离由 params 给出，恒为 maxDist 且与仰角无关 */
  const d = TS.params({ maxDist: 48 }).maxDistPx;
  ok(d === 48, `水平光下距离 = maxDist（实际 ${d}）`);
}
{
  /* 回归保护：近顶光不再把距离压到 0 */
  const nearTopDir = TS.project([0, Math.cos(Math.PI / 2 - 0.001), Math.sin(Math.PI / 2 - 0.001)]);
  ok(Array.isArray(nearTopDir.dirUv) && nearTopDir.dirUv.every(Number.isFinite), '近顶光方向仍有限');
  ok(TS.params({ maxDist: 96 }).maxDistPx === 96, '近顶光距离仍为 maxDist=96（旧 bug 回归保护）');
}
ok(/CONST\.maxDistCap/.test(read('js/text-shadow.js')), '上限常量集中在 CONST');
/* 量程必须与 CONST.maxDistCap 一致（旧 bug：滑块 max=2，数据上限 120） */
{
  const md = read('js/text-shadow.js').match(/maxDistCap:\s*(\d+)/);
  const cap = md ? Number(md[1]) : -1;
  const slider = html.match(/id="text-shadow-len"[^>]*max="(\d+)"/);
  const numBox = html.match(/id="text-shadow-len-num"[^>]*max="(\d+)"/);
  ok(cap === 120, `CONST.maxDistCap = 120（实际 ${cap}）`);
  ok(slider && Number(slider[1]) === cap, `滑块量程 = maxDistCap（实际 ${slider && slider[1]}）`);
  ok(numBox && Number(numBox[1]) === cap, `数字框量程 = maxDistCap（实际 ${numBox && numBox[1]}）`);
}
/* 死控件必须已删除 */
ok(!/id="text-shadow-blur"/.test(html), '「软度」控件已删除（shadowBlur 从未被读取）');
ok(!/id="chk-text-shadow-light"/.test(html), '「材质字也投影」已删除（shadowLight 从未被读取）');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
