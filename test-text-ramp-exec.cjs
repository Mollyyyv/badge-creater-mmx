/*!
 * test-text-ramp-exec.cjs — 真实执行文本片元里的 featureColor / ramp5，验证七材质渐变色
 *
 * 为什么需要：test-text-gradient-visual.cjs 用的是 js/text-materials.js 的 ramp5Js，
 * 它证明的是「材质表里的特征色渐变合理」；但屏幕上真正跑的是 index.html 里
 * #text-fragment-shader 的 GLSL。本脚本把那段 GLSL 逐字取出来转译成 JS 执行，
 * 数据来自真实的 colorLutPixels() —— 整条链路（JS 打包 LUT → GLSL 查表 → 渐变）都在测。
 *
 * 验收（对应用户需求）：
 *   · 每个材质：边沿最暗 → 中心最亮，亮度单调不减
 *   · 亮度跨度足够大（不是单色平涂）
 *   · 七材质两两可区分（不是「都显示某一个颜色」）
 *   · 越靠近中间越亮、越靠近边沿越深（用户对 3D 感的定义）
 *
 * 运行：node test-text-ramp-exec.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;

global.window = { Badge: {} };
(0, eval)(fs.readFileSync(path.join(ROOT, 'js/text-materials.js'), 'utf8'));
const TM = global.window.Badge.textMaterials;

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };

/* ---------- 1. 取文本片元源码，抽取 featureColor / ramp5 ---------- */
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const frag = html.match(/<script type="x-shader\/x-fragment" id="text-fragment-shader">([\s\S]*?)<\/script>/)[1];
const body = frag.replace(/\/\*[\s\S]*?\*\//g, ' ');

function extractBody(name) {
  const re = new RegExp('\\b' + name + '\\s*\\([^)]*\\)\\s*\\{');
  const m = re.exec(body);
  if (!m) throw new Error('找不到函数：' + name);
  const start = m.index + m[0].length - 1;
  let depth = 0;
  for (let i = start; i < body.length; i++) {
    if (body[i] === '{') depth++;
    else if (body[i] === '}') { depth--; if (depth === 0) return body.slice(start + 1, i); }
  }
  throw new Error('函数未闭合：' + name);
}

/* ---------- 2. 极简 GLSL→JS 运行时 ---------- */
const gClamp = (x, a, b) => Math.min(b, Math.max(a, x));
const gMixVec = (a, b, t) => a.map((x, i) => x + (b[i] - x) * t);
const gStep = (e, x) => (x < e ? 0 : 1);
const gSmooth = (e0, e1, x) => { const t = gClamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };
const gFloor = x => Math.floor(x);

/* 把 GLSL 正文转译成可执行 JS */
function translate(src) {
  return src
    .replace(/\btexture2D\(\s*uColorLut\s*,\s*vec2\(([^;]+?)\)\s*\)\s*\.rgb/g, '__lut($1)')
    .replace(/\bvec3\s+(?=[A-Za-z_])/g, 'let ')
    .replace(/\bfloat\s+(?=[A-Za-z_])/g, 'let ')
    .replace(/\bclamp\(/g, '__clamp(')
    .replace(/\bsmoothstep\(/g, '__smooth(')
    .replace(/\bmix\(/g, '__mix(')
    .replace(/\bstep\(/g, '__step(')
    .replace(/\bfloor\(/g, '__floor(')
    .replace(/\bmax\(/g, '__max(')
    .replace(/\bmin\(/g, '__min(');
}

function makeRuntime(lutPixels) {
  const fnClamp = (x, a, b) => (Array.isArray(x) ? x.map(v => gClamp(v, a, b)) : gClamp(x, a, b));
  const fnMax = (a, b) => Math.max(a, b);
  const fnMin = (a, b) => Math.min(a, b);
  /* uColorLut：256×1，每材质 STRIDE=9 个 texel；GLSL 采样点 x = (idx+0.5)/LUT_W */
  const sampleLut = (xNorm) => {
    const LUT_W = TM.LUT_W;
    const px = gClamp(Math.floor(xNorm * LUT_W), 0, LUT_W - 1);
    const o = px * 4;
    return [lutPixels[o] / 255, lutPixels[o + 1] / 255, lutPixels[o + 2] / 255];
  };

  /* featureColor(m, i)：GLSL 里 idx = clamp(m,0,51)*MAT_STRIDE + clamp(i,0,8)，
   * 再取 texel ((idx + 0.5) / LUT_W)。这里把 texture2D 调用整体替换成 __lut(xNorm)。 */
  const fcBody = translate(extractBody('featureColor'));
  const featureColor = new Function('m', 'i', 'MAT_STRIDE', 'LUT_W', '__lut', '__clamp', '__max', '__min',
    '__floor', fcBody);
  const fc = (m, i) => featureColor(m, i, TM.STRIDE, TM.LUT_W,
    sampleLut, fnClamp, fnMax, fnMin, gFloor);

  /* ramp9：GLSL 用累进 mix + seg01(x,i)。转译时把 seg01(x, i) 展开成 smoothstep。 */
  const rpBody = translate(extractBody('ramp9'))
    .replace(/seg01\(\s*x\s*,\s*([0-9.]+)\s*\)/g, (mm, i) => `__smooth(${i}, ${Number(i) + 1}, x)`);
  const ramp9 = new Function('c0', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8', 't',
    '__mix', '__smooth', '__step', '__clamp', '__max', '__min', rpBody);
  const ramp = (cs, t) => ramp9(cs[0], cs[1], cs[2], cs[3], cs[4], cs[5], cs[6], cs[7], cs[8], t,
    gMixVec, gSmooth, gStep, fnClamp, fnMax, fnMin);

  return { fc, ramp };
}

/* ---------- 3. 真实 LUT + 逐材质采样 ---------- */
const lut = TM.colorLutPixels();
const RT = makeRuntime(lut.pixels);

const lum = c => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const hex = c => '#' + c.map(v => Math.round(gClamp(v, 0, 1) * 255).toString(16).padStart(2, '0')).join('');

const NAMES = TM.TEXT_MATERIALS.map(m => m.id);
const avg = {};
console.log('\n材质渐变色（GLSL 实执行）：');
for (let mi = 0; mi < NAMES.length; mi++) {
  /* 与片元 main() 完全一致的取色方式：featureColor(matIdx, 0..8) → ramp9。
   * LUT 里 5 色材质已被重采样成 9 个等距点，所以统一取 9 个。 */
  const c = [0, 1, 2, 3, 4, 5, 6, 7, 8].map(i => RT.fc(mi, i));
  const SAMPLES = 21;
  const cols = [];
  for (let i = 0; i < SAMPLES; i++) cols.push(RT.ramp(c, i / (SAMPLES - 1)));

  const L0 = lum(cols[0]), L1 = lum(cols[cols.length - 1]);
  const id = NAMES[mi];
  avg[id] = cols[Math.floor(SAMPLES / 2)];
  /* ×255 打印，和屏幕上的 0..255 亮度同量级，便于人工核对 */
  console.log(`  ${id.padEnd(15)} 边沿 ${hex(cols[0])} → 中心 ${hex(cols[cols.length - 1])}   亮度跨度 ${((L1 - L0) * 255).toFixed(0)}`);

  ok(cols.every(cc => cc.every(v => Number.isFinite(v))), id + '：GLSL 渐变输出都是有限数（无 NaN）');
  ok(cols.every(cc => cc.every(v => v >= -0.001 && v <= 1.001)), id + '：输出都在 [0,1] 内');
  /* 边沿→中心亮度单调不减（1 级量化抖动容差） */
  let drops = 0;
  for (let i = 1; i < cols.length; i++) if (lum(cols[i]) - lum(cols[i - 1]) < -0.006) drops++;
  ok(drops === 0, id + '：边沿→中心 monotonically 变亮（' + drops + ' 处下降）');
  ok(L1 - L0 >= 0.09, id + '：亮度跨度 ≥ 0.09（实际 ' + (L1 - L0).toFixed(3) + '）——不能是单色');
  const uniq = new Set(cols.map(cc => cc.map(v => Math.round(v * 40)).join(',')));
  ok(uniq.size >= 4, id + '：≥4 个可辨色阶（实际 ' + uniq.size + '）');
  /* 「不能是纯白」的正确判据：不是看中心单点，而是看**整片**是否都接近白。
   * 钻石/铂金这类高亮金属，中心档本来就接近 #fff（这是材质真实特征）；
   * 真正的故障是「整条笔画都发白」，即 21 个采样全部 > 0.98。 */
  const allWhite = cols.every(cc => cc.every(v => v > 0.98));
  ok(!allWhite, id + '：整片不是纯白（中心 ' + hex(cols[cols.length - 1]) + '）');
}

/* ---------- 4. 七材质两两可区分（「都显示某一个颜色」的直接防线） ---------- */
let closePairs = 0, pairs = 0;
for (let i = 0; i < NAMES.length; i++) {
  for (let j = i + 1; j < NAMES.length; j++) {
    pairs++;
    const a = avg[NAMES[i]], b = avg[NAMES[j]];
    const d = Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2);
    if (d < 0.06) { closePairs++; console.error('  ✗ 材质过于接近：' + NAMES[i] + ' vs ' + NAMES[j] + ' 距离 ' + d.toFixed(4)); }
  }
}
ok(closePairs === 0, `七材质两两可区分（${pairs - closePairs}/${pairs} 对）`);

/* ---------- 5. 木制：用户点名要的「有材质图片的木制」必须偏暖 ---------- */
const wood = avg['wood-grain'];
ok(!!wood, '存在 wood-grain 材质');
if (wood) ok(wood[0] > wood[2], `木制偏暖（R ${wood[0].toFixed(3)} > B ${wood[2].toFixed(3)}）`);

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
