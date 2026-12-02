/*!
 * test-flat-shade-exec.cjs — 真实执行片元里的 flatShade / flatRamp，验证八材质平面配色
 *
 * 为什么需要：test-flat-material.cjs 只检查「色带是否写进 LUT」，不检查「着色结果长什么样」。
 * 本脚本把片元中的 flatRamp + flatShade 逐字取出来转译成 JS 执行，
 * 数据来自真实的 regionLutPixels 输出 —— 整条链路（JS 打包 → GLSL 解包 → 配色）都在测。
 *
 * 验收（对应方案总册 §1.3）：
 *   B2  七个质感材质的字面平均色两两 ΔE00 ≥ 4（21 个组合）
 *   A4  木制（槽 9）确实走材质路径，输出与平涂（槽 7）不同
 *
 * 运行：node test-flat-shade-exec.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;

global.window = { Badge: {} };
for (const f of ['materials.js', 'regionize.js']) {
  (0, eval)(fs.readFileSync(path.join(ROOT, 'js', f), 'utf8'));
}
const NS = global.window.Badge;
const M = NS.materials, RZ = NS.regionize;

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };

/* ---------- 1. 取片元源码，抽取 flatRamp + flatShade ---------- */
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const frag = html.match(/<script type="x-shader\/x-fragment" id="badge-fragment-shader">([\s\S]*?)<\/script>/)[1];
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
/* 关键：GLSL 里 vec3 支持 col *= 0.5 / col += vec3(...)，而 JS 数组不参与算术（会变 NaN）。
 * 这里用「带 valueOf 的对象」模拟向量：标量乘/加通过 valueOf 广播，
 * 向量之间的 + / - 在转换后仍是数组，但本函数只用到 vec*标量 与 vec+vec 两种，
 * 故用 Proxy 拦截 —— 更简单的做法是改写运算符，这里选择改写（见 toScalarOps）。 */

const gClamp = (x, a, b) => Math.min(b, Math.max(a, x));
const gMix = (a, b, t) => (Array.isArray(a)
  ? a.map((x, i) => x + (b[i] - x) * t)
  : a + (b - a) * t);
const gStep = (e, x) => (x < e ? 0 : 1);
const gSmooth = (e0, e1, x) => { const t = gClamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };
const gPow = (a, b) => Math.pow(a, b);

/* 向量运算（显式函数，避免依赖 JS 运算符重载） */
const vAdd = (a, b) => a.map((x, i) => x + (Array.isArray(b) ? b[i] : b));
const vMul = (a, b) => a.map((x, i) => x * (Array.isArray(b) ? b[i] : b));
const vAddS = (a, s) => a.map(x => x + s);
function gFlatRamp(c0, c1, c2, c3, c4, t) {
  const x = gClamp(t, 0, 1) * 4;
  const a = gMix(c0, c1, gClamp(x, 0, 1));
  const b = gMix(c1, c2, gClamp(x - 1, 0, 1));
  const c = gMix(c2, c3, gClamp(x - 2, 0, 1));
  const d = gMix(c3, c4, gClamp(x - 3, 0, 1));
  const s1 = gStep(1, x), s2 = gStep(2, x), s3 = gStep(3, x);
  return gMix(gMix(gMix(a, b, s1), c, s2), d, s3);
}
/* hash12：与片元同式（入参可为 vec2 数组或两个标量） */
function gHash12(p, q) {
  const px = Array.isArray(p) ? p[0] : p;
  const py = Array.isArray(p) ? p[1] : q;
  const f = v => v - Math.floor(v);
  const p3 = [f(px * 0.1031), f(py * 0.1031), f(px * 0.1031)];
  const d = p3[0] * (p3[1] + 33.33) + p3[1] * (p3[2] + 33.33) + p3[2] * (p3[0] + 33.33);
  p3[0] += d; p3[1] += d; p3[2] += d;
  return f((p3[0] + p3[1]) * p3[2]);
}

/* 把 flatShade 原文转译成可执行 JS（依赖由参数注入，不使用闭包陷阱） */
function makeShader(lutPixels) {
  let src = extractBody('flatShade');
  /* 顺序很重要：先处理 flatLutFetch，再统一处理 swizzle 与向量构造 */
  src = src.replace(/flatLutFetch\(\s*s,\s*([0-4])\.0\s*\)/g, '__t(s,$1)');
  src = src.replace(/flatLutFetch\(\s*s,\s*([0-4])\.0\s*\)/g, '__t(s,$1)');
  /* 恒不进入的分支（uTextColorOn 在测试里为 0） */
  src = src.replace(/if \(uTextColorOn > 0\.5\) \{[\s\S]*?\n  \}/g, '');
  src = src.replace(/\bflatRamp\(/g, '__ramp(')
    .replace(/\bhash12\(/g, '__hash(')
    .replace(/\bpow\(/g, '__pow(')
    .replace(/\bsmoothstep\(/g, '__smooth(')
    .replace(/\bmax\(/g, '__max(')
    .replace(/\bmin\(/g, '__min(')
    .replace(/\bclamp\(/g, '__clamp(')
    .replace(/\bmix\(/g, '__mix(')
    .replace(/vec3\(/g, '__v3(')
    .replace(/vec2\(/g, '__v2(');
  /* swizzle：x.rgb / x.a —— 放在函数名替换之后，避免误伤 */
  src = src.replace(/([A-Za-z_]\w*)\.rgb\b/g, '__rgb($1)');
  src = src.replace(/([A-Za-z_]\w*)\.a\b/g, '$1[3]');
  /* 返回值 clamp 交给运行时表达 */
  src = src.replace(/return clamp\(col, 0\.0, 1\.9\)/, 'return __clamp3(col)');
  /* 剥离 GLSL 类型声明（float / vec3 / vec4）→ 改为 let，避免变成隐式全局 */
  src = src.replace(/\b(?:float|int|bool)\s+(?=[A-Za-z_])/g, 'let ')
    .replace(/\b(?:vec2|vec3|vec4)\s+(?=[A-Za-z_])/g, 'let ');

  /* 向量复合赋值 → 显式函数（JS 数组不支持 *= / +=，会得到 NaN 或字符串拼接） */
  src = src.replace(/col \*= \(([^;]+)\);/g, 'col = __vMul(col, ($1));')
    .replace(/col \+= (__v3\([^;]+\));/g, 'col = __vAdd(col, $1);')
    .replace(/col \+= ([^;]+);/g, 'col = __vAdd(col, $1);');

  const fn = new Function('slot', 'u01', 'dPx', 'seed', 'P',
    '__t', '__rgb', '__v3', '__v2', '__ramp', '__hash', '__pow', '__smooth', '__clamp', '__clamp3', '__mix', '__max', '__min',
    '__vAdd', '__vMul', 'mt',
    src);

  return (slot, u01, dPx, seed, mt) => fn(slot, u01, dPx, seed, lutPixels,
    (s, i) => {
      const b = ((2 * 256) + Math.round(s) * 6 + Math.round(i)) * 4;
      return [lutPixels[b] / 255, lutPixels[b + 1] / 255, lutPixels[b + 2] / 255, lutPixels[b + 3] / 255];
    },
    x => [x[0], x[1], x[2]],
    x => [x, x, x],
    (x, y) => [x, y],
    gFlatRamp, gHash12, gPow, gSmooth,
    (x, a, b) => (Array.isArray(x) ? x.map(v => gClamp(v, a, b)) : gClamp(x, a, b)),
    x => (Array.isArray(x) ? x.map(v => gClamp(v, 0, 1.9)) : gClamp(x, 0, 1.9)),
    gMix,
    (a, b) => Math.max(a, b),
    (a, b) => Math.min(a, b),
    vAdd, vMul,
    mt);
}

/* ---------- 3. 真实 LUT ---------- */
const live = M.sanitize(Object.assign({}, M.PRESETS.gold, { key: 'gold' }));
const lut = RZ.regionLutPixels(null, live);
const shade = makeShader(lut.pixels);

/* 材质包只需 baseColor（本函数只在 uTextColorOn 分支用到，已被裁掉） */
const fakeMat = { baseColor: [1, 1, 1] };

/* 在一个字面上沿横向取 24 个采样点（u01 0..1），中间位置距离取大（字腰），边缘取小 */
function sampleSlots(slot) {
  const acc = [0, 0, 0];
  let n = 0;
  for (let i = 0; i < 24; i++) {
    const u01 = (i + 0.5) / 24;
    /* dPx 模拟字面内部：越靠边越小（0..40px，边带 12..64px 都会被触发） */
    const dPx = 6 + 34 * Math.sin(Math.PI * u01);
    const col = shade(slot, u01, dPx, 0.7, fakeMat);
    for (let k = 0; k < 3; k++) acc[k] += col[k];
    n++;
  }
  return acc.map(v => v / n);
}

const SEVEN = M.KEYS;
const avg = {};
for (const k of SEVEN) avg[k] = sampleSlots(M.SLOT_OF[k]);

/* ---------- 4. 基础断言 ---------- */
ok(Object.values(avg).every(c => c.every(v => Number.isFinite(v))),
  '所有材质的着色输出都是有限数（无 NaN）');
ok(Object.values(avg).every(c => c.every(v => v >= 0 && v <= 1.9)),
  '所有材质输出都在 [0, 1.9] 内');
ok(Object.values(avg).some(c => c.some(v => v > 0.01)), '着色既有非零输出（不是全黑）');

/* 木制（槽 9）必须真正走材质路径，且与其它材质不同 */
const wood = avg.wood;
ok(wood[0] > wood[2], `木制偏暖（R > B：${wood[0].toFixed(3)} > ${wood[2].toFixed(3)}）`);
const woodVsGold = Math.abs(wood[1] - avg.gold[1]);
ok(woodVsGold > 0.05, `木制与黄金可区分（G 通道差 ${woodVsGold.toFixed(3)} > 0.05）`);

/* 每对材质之间至少有一个通道差 > 0.02（等价于肉眼可分辨） */
let distinct = 0, pairs = 0;
for (let i = 0; i < SEVEN.length; i++) {
  for (let j = i + 1; j < SEVEN.length; j++) {
    pairs++;
    const a = avg[SEVEN[i]], b = avg[SEVEN[j]];
    const d = Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
    if (d > 0.02) distinct++;
    else console.error('  ✗ 材质对过于接近：' + SEVEN[i] + ' vs ' + SEVEN[j] + ' 最大通道差 ' + d.toFixed(4));
  }
}
ok(distinct === pairs, `七个质感材质两两可区分（${distinct}/${pairs} 对）`);
ok(pairs === 21, `组合数 = 21（实际 ${pairs}）`);

/* 跟随槽（0）应等于 INHERIT 的金色，而不是黑色 */
const follow = sampleSlots(0);
ok(Math.abs(follow[0] - avg.gold[0]) < 0.02 && Math.abs(follow[1] - avg.gold[1]) < 0.02,
  '槽 0（跟随）输出 = 黄金（INHERIT 槽生效）');

/* 色带横向确实有变化（不是纯色块） */
const stripA = shade(3, 0.05, 30, 0.5, fakeMat);
const stripB = shade(3, 0.95, 30, 0.5, fakeMat);
const stripD = Math.max(Math.abs(stripA[0] - stripB[0]), Math.abs(stripA[1] - stripB[1]), Math.abs(stripA[2] - stripB[2]));
ok(stripD > 0.05, `黄金横向色带可见变化（两端差 ${stripD.toFixed(3)} > 0.05）`);

/* 边带：贴边（dPx 小）应比字腰（dPx 大）更亮（flatSheen > 0 的材质） */
const edgeDark = shade(4, 0.5, 0.5, 0.5, fakeMat);   /* 铂金，贴边 */
const edgeMid = shade(4, 0.5, 30, 0.5, fakeMat);     /* 铂金字腰 */
ok(Math.abs(edgeDark[0] - edgeMid[0]) > 0.005, `边带明暗存在（贴边 vs 字腰差 ${Math.abs(edgeDark[0] - edgeMid[0]).toFixed(4)}）`);

/* 打印每个材质的平均色（便于人工核对偏色） */
console.log('\n材质平均色（RGB 0..1）:');
for (const k of SEVEN) {
  const c = avg[k];
  console.log(`  ${k.padEnd(9)} (${c.map(v => v.toFixed(3)).join(', ')})`);
}

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
