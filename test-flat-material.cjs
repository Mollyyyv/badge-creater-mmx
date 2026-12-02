/*!
 * test-flat-material.cjs — 文本平面配色管线（2026-12-03 分册 01）
 *
 * 守护：
 *   1. LUT 扩到 256×4，第 2 行按槽位写入 5 个色点 + 4 个标量（分册 01 §4 方案 A3）；
 *   2. 第 0/1 行字节布局不变（既有 147 条 LUT 往返测试的前提）；
 *   3. 片元用 flatShade 做文本着色，不再有高度场差分；
 *   4. 主 Pass 与预览 Pass 共用同一个文本材质入口。
 *
 * 运行：node test-flat-material.cjs   （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs');
const path = require('path');

global.window = { Badge: {} };
for (const f of ['materials.js', 'regionize.js']) {
  (0, eval)(fs.readFileSync(path.join(__dirname, 'js', f), 'utf8'));
}
const M = global.window.Badge.materials;
const RZ = global.window.Badge.regionize;

let pass = 0, fail = 0;
const ok = (c, msg) => { if (c) pass++; else { fail++; console.error('  ✗', msg); } };

/* ---------- 1. LUT 尺寸与第 2 行 ---------- */
const live = M.sanitize(Object.assign({}, M.PRESETS.hologram, { key: 'hologram' }));
const out = RZ.regionLutPixels(null, live);
ok(out.res === 256, `LUT 宽 256（实际 ${out.res}）`);
ok(out.height === 4, `LUT 高 4（第 0 行高度 / 第 1 行材质 / 第 2 行平面配色 / 第 3 行预留；实际 ${out.height}）`);
ok(out.pixels.length === 256 * 4 * 4, `像素字节数 = 4096（实际 ${out.pixels.length}）`);

/* 第 2 行布局：行索引 2，槽 s 起点 texel = s * FLAT_STRIDE */
const FLAT_STRIDE = RZ.LUT_FLAT_STRIDE;
ok(FLAT_STRIDE === 6, `LUT_FLAT_STRIDE = 6（实际 ${FLAT_STRIDE}）`);
const flatBase = (s, i) => (256 * 2 + s * FLAT_STRIDE + i) * 4;

for (const k of M.KEYS) {
  const s = M.SLOT_OF[k], m = M.PRESETS[k], st = m.flatStops;
  for (let i = 0; i < 5; i++) {
    const b = flatBase(s, i);
    const want = st[i].rgb.map(v => Math.round(v * 255));
    ok(out.pixels[b] === want[0] && out.pixels[b + 1] === want[1] && out.pixels[b + 2] === want[2],
      `${k} 槽 ${s} 色点 C${i} 写入正确（期望 ${want.join(',')}，实际 ${out.pixels[b]},${out.pixels[b + 1]},${out.pixels[b + 2]}）`);
  }
  const scen = out.pixels[flatBase(s, 0) + 3];
  const aniso = out.pixels[flatBase(s, 1) + 3];
  const edge = out.pixels[flatBase(s, 2) + 3];
  const grain = out.pixels[flatBase(s, 3) + 3];
  ok(Math.abs(scen - Math.round(m.flatSheen * 255)) <= 0, `${k} flatSheen 编码（期望 ${Math.round(m.flatSheen * 255)}，实际 ${scen}）`);
  ok(Math.abs(aniso - Math.round(m.flatAniso * 255)) <= 0, `${k} flatAniso 编码（期望 ${Math.round(m.flatAniso * 255)}，实际 ${aniso}）`);
  ok(Math.abs(edge - Math.round(m.flatEdgePx)) <= 0, `${k} flatEdgePx 编码（期望 ${m.flatEdgePx}，实际 ${edge}）`);
  ok(Math.abs(grain - Math.round(m.flatGrain * 255)) <= 0, `${k} flatGrain 编码（期望 ${Math.round(m.flatGrain * 255)}，实际 ${grain}）`);
}
/* INHERIT 槽（7）与 COLORIZE 槽（8）也要有平面配色，否则「跟随」的文字没有色带 */
for (const s of [RZ.LUT_INHERIT_SLOT, RZ.LUT_COLORIZE_SLOT]) {
  const b = flatBase(s, 0);
  const nonZero = out.pixels[b] || out.pixels[b + 1] || out.pixels[b + 2];
  ok(nonZero > 0, `保留槽 ${s} 的第 2 行平面配色已写入（实际 ${out.pixels[b]},${out.pixels[b + 1]},${out.pixels[b + 2]}）`);
}

/* ---------- 2. 第 0/1 行字节布局不变 ---------- */
const g = (s, i) => out.pixels[256 * 4 + (s * 5 + i) * 4];
ok(g(RZ.LUT_INHERIT_SLOT, 0) === live.baseColor[0], 'INHERIT 槽第 1 行仍写 liveMat 基色');
ok(g(M.SLOT_OF.gold, 0) === M.PRESETS.gold.baseColor[0], '槽 3(金) 第 1 行材质未被平面配色影响');
ok(out.pixels[0 * 4 + 3] === 0, '第 0 行 alpha 默认不被误置（除区域外全 0）');

/* ---------- 3. 片元静态契约 ---------- */
const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const frag = html.match(/<script type="x-shader\/x-fragment" id="badge-fragment-shader">([\s\S]*?)<\/script>/)[1];
const body = frag.replace(/\/\*[\s\S]*?\*\//g, ' ');

ok(/vec3\s+flatShade\s*\(/.test(body), '片元定义 flatShade');
ok(/vec3\s+flatRamp\s*\(/.test(body), '片元定义 flatRamp（4 段折线插值）');
ok(!/float\s+textHeightAt\s*\(/.test(body), 'textHeightAt 已删除（文本不再走伪高度场）');
ok(!/float\s+boxHeightAt\s*\(/.test(body), 'boxHeightAt 已删除');
ok(!/textHeightAt\s*\(\s*tc/.test(body), '主 Pass 不再做 textHeightAt 差分采样');
ok(!/boxHeightAt\s*\(\s*luv/.test(body), '预览 Pass 不再做 boxHeightAt 差分采样');
ok(/textShade\s*\([\s\S]{0,400}?flatShade\s*\(/.test(body), 'textShade 委托 flatShade');

/* LUT 读取行坐标必须与 4 行布局一致（行中心 = (row + 0.5) / 4） */
ok(/LUT_ROWS\s*=\s*4\.0/.test(body), '片元声明 LUT_ROWS = 4.0');
ok(/float\s+lutRowV\s*\(\s*float\s+row\s*\)\s*\{[^}]*\(\s*row\s*\+\s*0\.5\s*\)\s*\/\s*LUT_ROWS/.test(body),
  'lutRowV = (row + 0.5) / LUT_ROWS（行中心）');
ok(/matLutFetch\s*\([^)]*\)\s*\{[^}]*lutRowV\s*\(\s*1\.0\s*\)/.test(body), 'matLutFetch 读第 1 行');
ok(/flatLutFetch\s*\([^)]*\)\s*\{[^}]*lutRowV\s*\(\s*2\.0\s*\)/.test(body), 'flatLutFetch 读第 2 行');
ok(!/0\.75\s*\)\s*;?\s*\}?\s*$/.test(body.split('\n').find(l => /matLutFetch/.test(l) && /texture2D/.test(l)) || ''),
  'matLutFetch 不再使用旧的 0.75 行坐标');

/* 单次采样取齐：字面分支内 texture2D(uTextTex 只出现 1 次 */
const faceMatch = body.match(/if \(uPass > 1\.5\)[\s\S]*?gl_FragColor = vec4\(col \* a, a\);/);
ok(!!faceMatch, '找到文本主 Pass 字面分支');
if (faceMatch) {
  const n = (faceMatch[0].match(/texture2D\(\s*uTextTex/g) || []).length;
  ok(n <= 1, `文本主 Pass 每像素只采样 uTextTex 1 次（实际 ${n}）`);
}

/* ---------- 4. 两 Pass 共用入口 ---------- */
ok((body.match(/textShade\s*\(/g) || []).length >= 3, 'textShade 定义 1 次 + 主 Pass / 预览 Pass 各调用（≥3）');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
