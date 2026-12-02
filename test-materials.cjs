/*!
 * test-materials.cjs — 材质数据契约（20 字段 / 槽序 / LUT 往返 / 已验收材质冻结）
 *
 * 守护四件事：
 *   1. 六材质 20 字段齐全且在范围内；
 *   2. 黄金 / 白银 / 全息幻彩 的 11 个旧字段**逐字节不变**，6 个新字段**必须为 0**（视觉回归的前提）；
 *   3. LUT stride 5 的打包 → 独立解码（严格按 03 分册的字节布局重写，不复用打包代码）→ 误差在量化步长内；
 *   4. 打包侧（JS）与解码侧（GLSL）的 stride 一致，防止单边改动。
 *
 * 运行：node test-materials.cjs   （退出码 0 = 全绿）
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
if (!M) { console.error('FAIL: NS.materials 未导出'); process.exit(1); }
if (!RZ) { console.error('FAIL: NS.regionize 未导出'); process.exit(1); }

let pass = 0, fail = 0;
const ok = (c, msg) => { if (c) pass++; else { fail++; console.error('  ✗', msg); } };
const close = (a, b, tol) => Math.abs(a - b) <= tol;

/* ---------- 1. 字段齐全 ---------- */
const FIELDS = M.FIELDS || [];
/* 2026-12-03：追加 5 个平面配色字段（flatStops/flatSheen/flatAniso/flatEdgePx/flatGrain），20 → 25 */
ok(Array.isArray(M.FIELDS) && FIELDS.length === 25, `FIELDS 导出且为 25 项（实际 ${FIELDS.length}）`);
const REQUIRED = ['name', 'baseColor', 'ambient', 'diffuse', 'specular', 'shininess', 'metallic',
  'roughness', 'ior', 'hologram', 'hueShiftSpeed', 'hologramStrength', 'desc',
  'envStrength', 'facetScale', 'facetTilt', 'sparkle', 'dispersion', 'transmission'];
for (const k of REQUIRED) ok(FIELDS.includes(k), `FIELDS 含 ${k}`);
for (const k of ['flatStops', 'flatSheen', 'flatAniso', 'flatEdgePx', 'flatGrain']) {
  ok(FIELDS.includes(k), `FIELDS 含平面配色字段 ${k}`);
}

/* ---------- 2. 槽序冻结 ---------- */
/* 前 6 项顺序冻结（既有快照的材质 id 依赖它）；2026-12-03 末尾追加 wood */
const KEYS = ['copper', 'silver', 'gold', 'platinum', 'diamond', 'hologram'];
ok(JSON.stringify(M.KEYS.slice(0, 6)) === JSON.stringify(KEYS), `KEYS 前 6 项槽序冻结 = ${KEYS.join(',')}`);
ok(M.KEYS.length === 7 && M.KEYS[6] === 'wood', `KEYS 末尾追加 wood（实际 ${M.KEYS.join(',')}）`);

/* ---------- 3. 范围 ---------- */
const RANGE = M.RANGE || {};
ok(Object.keys(RANGE).length >= 15, 'RANGE 表已导出（≥15 个受约束字段）');
for (const key of KEYS) {
  const m = M.PRESETS[key];
  ok(!!m, `预设 ${key} 存在`);
  if (!m) continue;
  for (const f of Object.keys(RANGE)) {
    const [lo, hi] = RANGE[f];
    ok(typeof m[f] === 'number' && m[f] >= lo && m[f] <= hi, `${key}.${f} = ${m[f]} 在 [${lo}, ${hi}]`);
  }
  ok(Array.isArray(m.baseColor) && m.baseColor.length === 3 &&
    m.baseColor.every(v => Number.isInteger(v) && v >= 0 && v <= 255), `${key}.baseColor 是 3 个 0..255 整数`);
  ok(typeof m.hologram === 'boolean', `${key}.hologram 是布尔`);
}

/* ---------- 4. 已验收材质冻结（逐字节） ---------- */
const V1 = {
  gold: { baseColor: [255, 215, 0], ambient: .22, diffuse: .5, specular: .65, shininess: 42, metallic: .92, roughness: .18, ior: 1.0, hologram: false, hueShiftSpeed: 0, hologramStrength: 0 },
  silver: { baseColor: [225, 228, 232], ambient: .2, diffuse: .45, specular: .75, shininess: 60, metallic: .95, roughness: .14, ior: 1.0, hologram: false, hueShiftSpeed: 0, hologramStrength: 0 },
  hologram: { baseColor: [255, 255, 255], ambient: .15, diffuse: .2, specular: .85, shininess: 120, metallic: .3, roughness: .05, ior: 1.0, hologram: true, hueShiftSpeed: 1.2, hologramStrength: .45 },
};
for (const key of Object.keys(V1)) {
  const m = M.PRESETS[key], ref = V1[key];
  for (const f of Object.keys(ref)) {
    const same = Array.isArray(ref[f])
      ? JSON.stringify(m[f]) === JSON.stringify(ref[f])
      : m[f] === ref[f];
    ok(same, `${key}.${f} 与 v1.0 逐字节相同（期望 ${JSON.stringify(ref[f])}，实际 ${JSON.stringify(m[f])}）`);
  }
  for (const f of ['envStrength', 'facetScale', 'facetTilt', 'sparkle', 'dispersion', 'transmission']) {
    ok(m[f] === 0, `${key}.${f} 必须为 0（已验收材质零回归的前提）`);
  }
}

/* ---------- 5. 本次定稿值（改这里 = 改设计，必须同时重跑 test-material-calib） ---------- */
const EXPECT = {
  copper: { baseColor: [214, 132, 64], ambient: 0.36, diffuse: 0.45, specular: 0.65, shininess: 36, metallic: 0.95, roughness: 0.26, envStrength: 0.45 },
  platinum: { baseColor: [205, 203, 197], ambient: 0.16, diffuse: 0.30, specular: 0.82, shininess: 150, metallic: 1.0, roughness: 0.05, envStrength: 0.60 },
  diamond: { baseColor: [246, 250, 255], shininess: 200, metallic: 0, roughness: 0.02, ior: 2.42, envStrength: 0.55, facetScale: 72, facetTilt: 0.55, sparkle: 1.0, dispersion: 1.15, transmission: 0.55 },
};
for (const key of Object.keys(EXPECT)) {
  const m = M.PRESETS[key], ref = EXPECT[key];
  for (const f of Object.keys(ref)) {
    const same = Array.isArray(ref[f])
      ? JSON.stringify(m[f]) === JSON.stringify(ref[f])
      : close(m[f], ref[f], 1e-9);
    ok(same, `${key}.${f} = ${JSON.stringify(ref[f])}（实际 ${JSON.stringify(m[f])}）`);
  }
}

/* ---------- 6. LUT 往返：打包 → 独立解码 ---------- */
const STRIDE = 5;
ok(RZ.LUT_STRIDE === STRIDE, `regionize.LUT_STRIDE === ${STRIDE}（实际 ${RZ.LUT_STRIDE}）`);

/* liveMat 必填（文本槽 0 = 跟随图案层，INHERIT 写进 s=7），这里用 gold 预设代表「当前全局材质」 */
const LIVE = M.sanitize(Object.assign({}, M.PRESETS[M.KEYS[0]], { key: M.KEYS[0] }));
const out = RZ.regionLutPixels(null, LIVE);
/* 2026-12-03：LUT 由 256×2 扩到 256×4（第 2 行存平面配色，见方案 01 分册 §4） */
ok(out && out.res === 256 && out.height === 4, 'regionLutPixels 返回 256×4');
ok(out && out.pixels.length === 256 * 4 * 4, 'LUT 像素字节数 = 4096');
ok(typeof RZ.LUT_INHERIT_SLOT === 'number' && RZ.LUT_INHERIT_SLOT === 7, 'INHERIT 槽位 = 7');

/* 独立解码：严格按 03-lut-contract.md 第 2 章重写，不复用打包逻辑 */
function decodeSlot(px, slot) {
  const W = 256, b = W * 4 + slot * 5 * 4;
  return {
    baseColor: [px[b], px[b + 1], px[b + 2]],
    ambient: px[b + 3] / 255,
    diffuse: px[b + 4] / 255, specular: px[b + 5] / 255,
    metallic: px[b + 6] / 255, roughness: px[b + 7] / 255,
    shininess: px[b + 8],
    ior: px[b + 9] / 255 * 2.55,
    hueShiftSpeed: px[b + 10] / 255 * 2,
    hologramStrength: px[b + 11] / 255,
    envStrength: px[b + 12] / 255 * 2,
    sparkle: px[b + 13] / 255,
    dispersion: px[b + 14] / 255 * 2,
    transmission: px[b + 15] / 255,
    facetScale: px[b + 16],
    facetTilt: px[b + 17] / 255,
  };
}
const UNIT = 1 / 255;
for (let i = 0; i < KEYS.length; i++) {
  const key = KEYS[i], m = M.PRESETS[key], d = decodeSlot(out.pixels, i + 1);
  const tag = `槽 ${i + 1}(${key})`;
  ok(JSON.stringify(d.baseColor) === JSON.stringify(m.baseColor), `${tag} baseColor 往返精确`);
  ok(close(d.ambient, m.ambient, UNIT), `${tag} ambient 往返（Δ=${Math.abs(d.ambient - m.ambient).toFixed(4)}）`);
  ok(close(d.diffuse, m.diffuse, UNIT), `${tag} diffuse 往返`);
  ok(close(d.specular, m.specular, UNIT), `${tag} specular 往返`);
  ok(close(d.metallic, m.metallic, UNIT), `${tag} metallic 往返`);
  ok(close(d.roughness, m.roughness, UNIT), `${tag} roughness 往返`);
  ok(close(d.shininess, m.shininess, 0.5), `${tag} shininess 往返`);
  ok(close(d.ior, m.ior, 0.01), `${tag} ior 往返（Δ=${Math.abs(d.ior - m.ior).toFixed(4)}）`);
  ok(close(d.hueShiftSpeed, m.hueShiftSpeed, 2 * UNIT), `${tag} hueShiftSpeed 往返`);
  ok(close(d.hologramStrength, m.hologramStrength, UNIT), `${tag} hologramStrength 往返`);
  ok(close(d.envStrength, m.envStrength, 2 * UNIT), `${tag} envStrength 往返`);
  ok(close(d.sparkle, m.sparkle, UNIT), `${tag} sparkle 往返`);
  ok(close(d.dispersion, m.dispersion, 2 * UNIT), `${tag} dispersion 往返`);
  ok(close(d.transmission, m.transmission, UNIT), `${tag} transmission 往返`);
  ok(d.facetScale === m.facetScale, `${tag} facetScale 往返精确`);
  ok(close(d.facetTilt, m.facetTilt, UNIT), `${tag} facetTilt 往返`);
}

/* 槽 0 = inherit，不打包材质：第 1 行前 5 个 texel 必须保持初值（全 0），
 * 说明打包从槽 1 开始，matRegion(slot<0.5) 才走 matInherit 路径（LUT s=7） */
const slot0 = decodeSlot(out.pixels, 0);
ok(JSON.stringify(slot0.baseColor) === JSON.stringify([0, 0, 0]) && slot0.ambient === 0,
  `槽 0 未被写入（inherit 走 LUT s=7；实际 baseColor=${JSON.stringify(slot0.baseColor)} ambient=${slot0.ambient}）`);
/* 预留 texel 全 0：LUT 第 1 行不能出现 alpha=255（会被解包成 transmission/预留垃圾值） */
let reservedOk = true;
for (let s = 1; s <= 7; s++) {
  const b = 256 * 4 + s * 5 * 4;
  if (out.pixels[b + 18] !== 0 || out.pixels[b + 19] !== 0) reservedOk = false;
}
ok(reservedOk, 's=1..7 的预留 texel（+4.z / +4.w）全为 0');

/* ---------- 7. 打包侧与解码侧 stride 一致 ---------- */
const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const shaderSrc = html.match(/<script type="x-shader\/x-fragment" id="badge-fragment-shader">([\s\S]*?)<\/script>/)[1];
const body = shaderSrc.replace(/\/\*[\s\S]*?\*\//g, ' ');
ok(new RegExp(`s\\s*\\*\\s*${STRIDE}\\.0\\s*\\+\\s*row`).test(body),
  `片元 matLutFetch 使用 s * ${STRIDE}.0 + row（与 JS 打包成对）`);

/* ---------- 8. 新 uniform 双方声明 ---------- */
const shaderJs = fs.readFileSync(path.join(__dirname, 'js', 'shader.js'), 'utf8');
const UNIFORMS = ['uEnvStr', 'uFacetScale', 'uFacetTilt', 'uSparkle', 'uDispersion', 'uTransmission',
  'uBmEnvStr', 'uBmFacetScale', 'uBmFacetTilt', 'uBmSparkle', 'uBmDispersion', 'uBmTransmission'];
for (const u of UNIFORMS) {
  ok(new RegExp(`uniform\\s+float\\s+${u}\\s*;`).test(shaderSrc), `片元声明 ${u}`);
  ok(new RegExp(`\\b${u}\\s*:`).test(shaderJs), `createUniforms 预声明 ${u}`);
  ok(new RegExp(`u\\.${u}\\s*=`).test(shaderJs), `syncUniforms 写入 ${u}`);
}

/* ---------- 9. Mat 结构体与三处构造点 ---------- */
const matBody = body.match(/struct\s+Mat\s*\{([\s\S]*?)\};/);
ok(!!matBody, '找到 struct Mat');
if (matBody) {
  const fields = Array.from(matBody[1].matchAll(/\b(?:float|vec3|vec4)\s+([A-Za-z_]\w*)\s*;/g), x => x[1]);
  ok(fields.length === 18, `Mat 有 18 个成员（实际 ${fields.length}）`);
  for (const f of ['envStrength', 'sparkle', 'dispersion', 'transmission', 'facetScale', 'facetTilt']) {
    ok(fields.includes(f), `Mat 含 ${f}`);
  }
  ok(fields.indexOf('metalFill') < fields.indexOf('envStrength'), '新字段追加在 metalFill 之后（保序）');
}

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
