/*!
 * test-text-shadow.cjs — 平涂阴影（G3）：投影公式 / 参数换算 / 常量表 / 片元契约
 *
 * 模型（见 plan/2026-11-27_.../03-flat-shadow.md §2）：
 *   屏幕位移 Δ = −normalize(L.xy) · L · tan(仰角)，L = uTextShadowLenMax × uTextShadowLenScale；
 *   tan 部分用 sinT = max(|L.xy|, 0.06) 做下限（正上方光不除零）。
 *
 * 运行：node test-text-shadow.cjs   （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;

global.window = { Badge: {} };
(0, eval)(fs.readFileSync(path.join(ROOT, 'js', 'lighting.js'), 'utf8'));
(0, eval)(fs.readFileSync(path.join(ROOT, 'js', 'text-shadow.js'), 'utf8'));
const NS = global.window.Badge;
const S = NS.textShadow;
const L = NS.lighting;

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };
const near = (a, b, eps) => Math.abs(a - b) <= (eps == null ? 1e-6 : eps);

if (!S) { console.error('FAIL: NS.textShadow 未导出'); process.exit(1); }

/* ---------- 1. 常量表 ---------- */
const C = S.CONST;
ok(C.lenMaxPx === 48, 'CONST.lenMaxPx = 48');
ok(C.lenMaxRatioCap === 2, 'CONST.lenMaxRatioCap = 2');
ok(C.maxPx === 120, 'CONST.maxPx = 120');
ok(C.blurDefault === 0.5, 'CONST.blurDefault = 0.5');
ok(C.alphaDefault === 0.55, 'CONST.alphaDefault = 0.55');
ok(C.sinTMin === 0.06, 'CONST.sinTMin = 0.06');
ok(C.slope === 1.6, 'CONST.slope = 1.6');
ok(C.wrapThreshold === 0.25 && near(C.wrapHalfAngle, 0.26), 'CONST 环绕阈值/半角');

/* ---------- 2. params：旧 key 换算 + 范围 clamp ---------- */
const p1 = S.params({ len: 48, soft: 16 });
ok(near(p1.lenMaxPx, 48), '旧 len=48 → lenMaxPx 48');
ok(near(p1.blur, 16 / 40), '旧 soft=16 → blur 0.4');
/* F4：材质轻投影（lightOn） */
ok(p1.lightOn === false, '默认不做材质轻投影（lightOn=false，保持 A4 判据干净）');
ok(S.params({ lightOn: true }).lightOn === true, 'lightOn=true 透传');
ok(near(p1.lightScaleRatio, 0.35) && near(p1.lightAlphaRatio, 0.5), '轻投影系数：长度 0.35、不透明度 0.5');
ok(S.CONST.lightScaleRatio === 0.35 && S.CONST.lightAlphaRatio === 0.5, 'CONST 记录轻投影系数');
const p2 = S.params({ maxLenRatio: 0.6 });
ok(near(p2.lenMaxPx, 48), 'maxLenRatio 0.6 → 48px');
const p3 = S.params({ len: 96, maxLenRatio: 0.1 });
ok(near(p3.lenMaxPx, 8), '新 key 优先于旧 key（0.1 → 8px）');
const p4 = S.params({ maxLenRatio: 9, alpha: 5, blur: -1 });
ok(near(p4.lenMaxPx, 160) && near(p4.alpha, 0.8) && near(p4.blur, 0), '越界值 clamp（ratio 2、alpha 0.8、blur 0）');
const p5 = S.params({ offsetX: 9, offsetY: -9 });
ok(near(p5.offsetUv[0], 1) && near(p5.offsetUv[1], -1), 'offset clamp 到 ±1');
const p6 = S.params({ color: [300, -5, 128] });
ok(p6.color[0] === 1 && p6.color[1] === 0 && near(p6.color[2], 128 / 255), 'color clamp 到 0..1（超 255 视为 1）');
const p7 = S.params({});
ok(near(p7.lenMaxPx, 48) && near(p7.blur, 0.5) && near(p7.alpha, 0.55) && p7.color.join(',') === '0,0,0', '默认参数 48/0.5/0.55/黑');
/* lenScale 由字号给出 */
const p8 = S.params({}, 192);
ok(near(p8.lenScale, 2), '字号 192 → lenScale 2');
const p9 = S.params({}, 24);
ok(near(p9.lenScale, 0.5), '字号 24 → lenScale 0.5（下限）');

/* ---------- 3. project：投影公式 ---------- */
/* 俯视光：无偏移 */
const d0 = S.project([0, 0, 1], 48, 1);
ok(near(d0.lenPx, 0) && near(d0.dirUv[0], 0) && near(d0.dirUv[1], -1), '正上方光：lenPx 0、方向 (0,-1)');
/* 45° 仰角、光来自上方（L.z = sinθ，L.xy 归一化） */
const theta = 45 * Math.PI / 180;
const d1 = S.project([0, Math.sin(theta), Math.cos(theta)], 48, 1);
ok(near(d1.lenPx, 48, 1e-6), `仰角 45°：lenPx = 48·tan45 = 48（实际 ${d1.lenPx}）`);
ok(near(d1.dirUv[1], -1, 1e-6), '光来自下方 → 阴影朝上 (0,-1)');
/* 仰角 60°：lenPx = 48·sin60/cos60 = 48·tan60 ≈ 83.1 —— 越斜（仰角越低）越长 */
const t60 = 60 * Math.PI / 180;
const d2 = S.project([0, Math.sin(t60), Math.cos(t60)], 48, 1);
ok(near(d2.lenPx, 48 * Math.tan(t60), 1e-6), '仰角 60°：lenPx = 48·tan60 ≈ 83.1');
/* 仰角 30°：lenPx = 48·tan30 ≈ 27.7（比 60° 短） */
const t30 = 30 * Math.PI / 180;
const d2b = S.project([0, Math.sin(t30), Math.cos(t30)], 48, 1);
ok(near(d2b.lenPx, 48 * Math.tan(t30), 1e-6), '仰角 30°：lenPx = 48·tan30 ≈ 27.7');
ok(d2.lenPx > d2b.lenPx, '仰角 60° 的拖影比 30° 长（越斜越长）');
/* 近水平光（θ≈3.4°）：lenPx = 48·tanθ ≈ 2.9（很短） */
const t3 = 0.06;
const d3 = S.project([0, Math.sin(t3), Math.cos(t3)], 48, 1);
ok(near(d3.lenPx, 48 * Math.tan(t3), 0.01) && d3.lenPx < 4, '近水平光：lenPx ≈ 2.9（很短）');
/* 接近顶光（θ≈89.9°）：1/tanθ 发散 → 被 clamp 到 120 */
const d4 = S.project([0, Math.sin(Math.PI / 2 - 0.0017), Math.cos(Math.PI / 2 - 0.0017)], 48, 1);
ok(near(d4.lenPx, 120, 1e-9), '近顶光：lenPx 被截断到 120');
const d4b = S.project([0, Math.sin(Math.PI / 2 - 0.01), Math.cos(Math.PI / 2 - 0.01)], 48, 2);
ok(near(d4b.lenPx, 120, 1e-9), 'lenScale 2 + 近顶光：仍被截断到 120');
/* 侧向光：方向 = 光源反方向（屏幕 y 向下） */
const d5 = S.project([0.5, -0.5, Math.SQRT1_2], 48, 1);
ok(near(d5.dirUv[0], -Math.SQRT1_2, 1e-6) && near(d5.dirUv[1], Math.SQRT1_2, 1e-6), '光在左下 → 阴影方向右上');
/* lenScale */
const d6 = S.project([0, Math.sin(theta), Math.cos(theta)], 48, 2);
ok(near(d6.lenPx, 96, 1e-6), 'lenScale 2 → lenPx 翻倍');

/* ---------- 4. azElFromPointer ---------- */
const a1 = L.azElFromPointer(0, 0);
ok(near(a1.azimuth, 0) && near(a1.elevation, 90), '指针在圆心 → 仰角 90°');
const a2 = L.azElFromPointer(1, 0);
ok(near(a2.azimuth, 90) && near(a2.elevation, 0), '指针在右侧 → 方位 90°、仰角 0°');
const a3 = L.azElFromPointer(0, -1);
ok(near(a3.azimuth, 0) && near(a3.elevation, 0), '指针在上方 → 方位 0°、仰角 0°');
const a4 = L.azElFromPointer(0, 1);
ok(near(Math.abs(a4.azimuth), 180), '指针在下方 → 方位 ±180°');

/* ---------- 5. 片元契约 ---------- */
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const frag = html.match(/<script type="x-shader\/x-fragment" id="badge-fragment-shader">([\s\S]*?)<\/script>/)[1];
const body = frag.replace(/\/\*[\s\S]*?\*\//g, ' ');
ok(!/1\.0 - uLightDir\.z/.test(body), '旧公式 (1 − uLightDir.z) 已移除');
ok(!/[^a-zA-Z]invSize[^a-zA-Z]/.test(body) || /1\.0 \/ 2048\.0/.test(body), '不再用 1/uTextTexSize 换算阴影长度');
ok(/float textShadowTrace\(/.test(body), 'textShadowTrace 存在');
ok(/vec3 textShadowProj\(\)/.test(body), 'textShadowProj 存在');
ok((body.match(/textShadowProj\(\)/g) || []).length >= 3, 'textShadowProj 定义 + 两 Pass 调用（≥3）');
ok((body.match(/textShadowTrace\(/g) || []).length >= 2, 'textShadowTrace 定义 1 次 + textShadowMask 调用（≥2 次出现）');
ok((body.match(/textShadowMask\(/g) || []).length >= 3, 'textShadowMask 定义 1 次 + 两 Pass 调用');
ok(/uTextShadowLenMax/.test(frag) && /uTextShadowLenScale/.test(frag) && /uTextShadowBlur/.test(frag) && /uTextShadowOffset/.test(frag),
  '新阴影 uniform 已声明');
/* F4：材质轻投影只在材质分支（slot < 6.5）生效 */
ok(/uniform\s+float\s+uTextShadowLightOn/.test(frag), 'uTextShadowLightOn 已声明');
ok(/uTextShadowLightOn > 0\.5/.test(body), '片元存在 lightOn 分支');
ok(/pr\.z \* 0\.35/.test(body) && /textShadowMask\(tc, vec3\(pr\.xy, pr\.z \* 0\.35\)\)/.test(body) && /\) \* 0\.5;/.test(body), '轻投影长度 ×0.35、不透明度 ×0.5');

/* G2 修复（2026-11-28）：平涂阴影控制流 + 采样方向 + 覆盖度通道 */
ok(/if \(a <= 0\.004\)\s*\{[\s\S]{0,200}?textShadowMask\(/.test(body),
  '平涂阴影：空像素分支内先算 textShadowMask（阴影画到字形外，不被早退拦截）');
ok(/uv - dir \* \(stepUv \* i\)/.test(body), '拖影沿光方向（−dir）采样，朝向字形');
ok(/uv - d1 \* \(stepUv \* j\)/.test(body) && /uv - d2 \* \(stepUv \* j\)/.test(body), '软边旁支同样沿 −dir 采样');
ok(/float cov = sp\.g/.test(body), '拖影覆盖度改读 G 通道（不再读打包 A）');
ok(/sl >= 6\.5/.test(body), '拖影只累计平涂(槽≥6.5)字形覆盖');

/* ---------- 6. shader.js：uniform 默认值 ---------- */
const shaderSrc = fs.readFileSync(path.join(ROOT, 'js', 'shader.js'), 'utf8');
ok(/uTextShadowLenMax: 48/.test(shaderSrc) && /uTextShadowLenScale: 1/.test(shaderSrc) && /uTextShadowBlur: 0\.5/.test(shaderSrc),
  'createUniforms 写入新阴影默认值');
ok(!/uTextShadowLen: 48/.test(shaderSrc) && !/uTextShadowSoft: 16/.test(shaderSrc), '旧 uTextShadowLen/Soft 默认值已移除');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
