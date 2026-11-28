/*!
 * test-g3-shadow.cjs — G3「平涂阴影随光照方向变化并伸缩」的回归护栏
 *
 * 覆盖（除 test-text-shadow.cjs 的数值/常量断言外的**接线层**）：
 *   ① 参数链路：state.textShadow → NS.textShadow.params → uniform（main.syncTextPass）
 *   ② 拖影实现：方向步进 + 角度软化；两 Pass 共用 textShadowMask
 *   ③ 光照源：uLightDir 由 frameUniforms 每帧写（否则阴影不会跟指针动）
 *   ④ UI：光照盘读数 + 阴影读数 + 新控件
 *   ⑤ 无 NaN 路径：正上方光 lenPx=0；近水平光被 |L.xy| 下限保护；上限 120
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

/* ---------- ① 参数链路 ---------- */
ok(/const sp = NS\.textShadow\.params\(state\.textShadow, maxFontSize\)/.test(main), 'main 用 NS.textShadow.params 换算');
ok(/u\.uTextShadowLenMax = sp\.lenMaxPx/.test(main) && /u\.uTextShadowLenScale = sp\.lenScale/.test(main), '长度参数下发');
ok(/u\.uTextShadowBlur = sp\.blur/.test(main) && /u\.uTextShadowOffset = sp\.offsetUv/.test(main), '软度/偏移下发');
ok(/function visibleMaxFontSize\(\)/.test(main), 'lenScale 取可见框最大字号');
ok(/uTextShadowLenMax: 48/.test(shader) && /uTextShadowBlur: 0\.5/.test(shader), 'uniform 默认值');

/* ---------- ② 拖影实现 ---------- */
ok(/float textShadowTrace\(vec2 uv, vec2 dir, float lenUv, float steps, float soft\)/.test(body), 'textShadowTrace 带方向/步数/软度');
ok(/for \(float i = 1\.0; i <= 8\.0; i \+= 1\.0\)/.test(body), '步进循环上限 8（WebGL1 常量循环）');
/* ±15° 锥形软化：GLSL ES 1.00 没有 transpose()，实现改为「同一旋转公式代 -k」得到反向旋转，
 * 两条旁支分别采样一次；这里断言「有两条方向不同的旁支 + 都用了 ±k 的三角函数」。 */
ok(/vec2 d1 = vec2\(ck \* dir\.x - sk \* dir\.y, sk \* dir\.x \+ ck \* dir\.y\)/.test(body)
  && /vec2 d2 = vec2\(ck \* dir\.x \+ sk \* dir\.y, -sk \* dir\.x \+ ck \* dir\.y\)/.test(body),
  'soft>0.25 时的 ±15° 角度软化（d1/d2 互为反向旋转）');
ok(/vec4 s1 = texture2D\(uTextTex, uv - d1 \* \(stepUv \* j\)\)/.test(body)
  && /vec4 s2 = texture2D\(uTextTex, uv - d2 \* \(stepUv \* j\)\)/.test(body)
  && /a1 = max\(a1, \(s1sl >= 6\.5\) \? s1\.g : 0\.0\)/.test(body)
  && /a2 = max\(a2, \(s2sl >= 6\.5\) \? s2\.g : 0\.0\)/.test(body),
  '两条旁支各自采样并取最大（−dir 方向 + 槽位门控覆盖度）');
ok((body.match(/textShadowMask\(/g) || []).length >= 3, 'textShadowMask 两 Pass 共用（≥3 处）');
ok(/vec3 textShadowProj\(\)/.test(body), 'textShadowProj 由 uLightDir 派生');

/* ---------- ③ 光照源 ---------- */
ok(/uLightDir/.test(frag) && /frameUniforms/.test(shader), 'uLightDir 由 frameUniforms 写入');
ok(/lightProviderCtx|lightDirFromPointer\(src\.px, src\.py\)/.test(main), '光向与图案层同源');

/* ---------- ④ UI ---------- */
ok(/id="light-readout"/.test(html) && /drawLightDisk/.test(ui), '光照盘读数');
ok(/id="text-shadow-readout"/.test(html), '阴影长度读数');
ok(/azElFromPointer/.test(read('js/lighting.js')), '方位/仰角纯函数');
ok(/id="text-shadow-off-x"/.test(html) && /id="text-shadow-blur"/.test(html), '软度/偏移控件');

/* ---------- ⑤ 数值安全 ---------- */
ok(TS.project([0, 0, 1], 48, 1).lenPx === 0, '正上方光 → lenPx=0（阴影收进字形）');
ok(TS.project([0, 1e-9, 1], 48, 1).lenPx === 0, '极短水平分量也不产生 NaN');
const flat = TS.project([1, 0, 0], 48, 1);
ok(Number.isFinite(flat.lenPx) && flat.lenPx === 120, '水平光（L.z=0）：投影趋于无穷 → 被 120 封顶，不除零');
const nearTop = TS.project([0, Math.sin(Math.PI / 2 - 0.001), Math.cos(Math.PI / 2 - 0.001)], 96, 2);
ok(nearTop.lenPx === 120, '近顶光 + 大字号 → 被 120 封顶');
ok(/CONST\.maxPx/.test(read('js/text-shadow.js')), '上限常量集中在 CONST');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
