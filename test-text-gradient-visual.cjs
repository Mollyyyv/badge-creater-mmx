#!/usr/bin/env node
'use strict';
/*
 * test-text-gradient-visual.cjs — 渐变「看起来」对不对（数值验收）
 *
 * 用户报过两个症状：
 *   「除了平涂，其他材质都是白色」  → 特征色没进片元 / 亮度全高
 *   「现在的材质只显示某一个颜色」  → 5 点渐变塌成一个值
 *
 * 本测试不跑 GPU，而是：
 *   1) 从 js/text-materials.js 取每个材质的 5 个特征色；
 *   2) 用与片元**同一套** ramp5 逻辑（从 js/text-materials.js 的 ramp5Js 取）渲染 t=0..1；
 *   3) 断言：亮度单调不减、跨度够大、不是单色、无 NaN。
 * 片元侧的 GLSL 由 test-glsl-lint 与 test-text-shader-skeleton 保证与 JS 同构。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = __dirname;

let pass = 0;
const fails = [];
function ok(cond, name) { if (cond) { pass++; return; } fails.push(name); console.error('  \u2717 ' + name); }

const sandbox = { console, document: { createElement() { return { getContext() { return null; } }; } } };
sandbox.window = sandbox; sandbox.self = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/text-materials.js'), 'utf8'), sandbox, { filename: 'text-materials.js' });
const TM = sandbox.Badge.textMaterials;
ok(!!TM && Array.isArray(TM.TEXT_MATERIALS), 'textMaterials 加载成功');

/* stops / ramp5Js 用的是 0..1 归一化值（colorLutPixels 才 ×255）。
 * 这里统一换算成 0..255 再做感知量判断，与屏幕上看到的一致。 */
const to255 = c => c.map(v => Math.max(0, Math.min(255, v * 255)));
const lum = c => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const hex = c => '#' + c.map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');

const NAMES = ['brushed-copper', 'brushed-silver', 'gold-foil', 'wood-grain', 'diamond-facet', 'lazer-holo', 'platinum'];
ok(TM.TEXT_MATERIALS.length === NAMES.length, '共 ' + NAMES.length + ' 个内置材质（实际 ' + TM.TEXT_MATERIALS.length + '）');

for (const id of NAMES) {
  const m = TM.TEXT_MATERIALS.find(x => x.id === id);
  if (!m) { fails.push('缺少材质 ' + id); console.error('  \u2717 缺少材质 ' + id); continue; }
  const stops = m.stops;
  /* 2026-12-03 二期：色数可变 —— 钻石/幻彩 9 色，其余 5 色。两种都必须能撑起渐变。 */
  ok(Array.isArray(stops) && (stops.length === 5 || stops.length === 9),
    id + ' 特征色数为 5 或 9（实际 ' + (stops && stops.length) + '）');
  if (!Array.isArray(stops) || (stops.length !== 5 && stops.length !== 9)) continue;

  /* 一条从边沿(t=0)到中心(t=1)的采样线 */
  const SAMPLES = 21;
  const cols = [];
  for (let i = 0; i < SAMPLES; i++) cols.push(to255(TM.ramp9Js(i / (SAMPLES - 1), stops)));

  /* 1. 无 NaN / 无越界 */
  let bad = 0;
  cols.forEach(c => { if (!c.every(v => Number.isFinite(v) && v >= -1 && v <= 256)) bad++; });
  ok(bad === 0, id + '：渐变采样无 NaN / 无越界（' + bad + ' 个坏样本）');

  /* 2. 亮度单调不减（沿 t 递增，允许 1 级量化抖动） */
  let drops = 0, maxDrop = 0;
  for (let i = 1; i < cols.length; i++) {
    const d = lum(cols[i]) - lum(cols[i - 1]);
    if (d < -1.5) { drops++; maxDrop = Math.min(maxDrop, d); }
  }
  ok(drops === 0, id + '：边沿→中心亮度单调不减（' + drops + ' 处下降，最深 ' + maxDrop.toFixed(1) + '）');

  /* 3. 跨度够大（首末亮度差）——太小就"只显示某一个颜色" */
  const L0 = lum(cols[0]), L1 = lum(cols[cols.length - 1]);
  const span = L1 - L0;
  ok(span >= 25, id + '：亮度跨度 ≥ 25（实际 ' + span.toFixed(1) + '）');

  /* 4. 不是单色：至少 4 个明显不同的颜色 */
  const uniq = new Set(cols.map(c => c.map(v => Math.round(v / 6)).join(',')));
  ok(uniq.size >= 4, id + '：渐变有 ≥4 个可辨色阶（实际 ' + uniq.size + '）');

  /* 5. 不是全白（「其他材质都是白色」的直接断言）：中心亮度不能接近 255 纯白，
   *    除非该材质本身就是白金/钻石这类浅色金属。 */
  const center = cols[cols.length - 1];
  const isWhite = center[0] > 250 && center[1] > 250 && center[2] > 250;
  ok(!isWhite, id + '：中心不是纯白（' + hex(center) + '）');

  console.log(`  ${id.padEnd(15)} 边沿 ${hex(cols[0])} → 中心 ${hex(center)}  跨度 ${span.toFixed(0)}  色阶 ${uniq.size}`);
}

/* 6. 各材质之间必须彼此可辨（不能所有材质长得一样）
 * 判据用**整条渐变的平均色**，不是最亮档：
 * 铂金/钻石/幻彩的最亮档都接近白色（#fafbfa / #efdcf4），这是金属高光的真实特征，
 * 拿最亮档比较会误判「材质雷同」。平均色才代表用户实际看到的主体观感。 */
{
  const meanOf = (id) => {
    const m = TM.TEXT_MATERIALS.find(x => x.id === id);
    if (!m) return null;
    const SAMPLES = 21;
    const acc = [0, 0, 0];
    for (let i = 0; i < SAMPLES; i++) {
      const c = to255(TM.ramp9Js(i / (SAMPLES - 1), m.stops));
      for (let k = 0; k < 3; k++) acc[k] += c[k] / SAMPLES;
    }
    return acc;
  };
  const means = NAMES.map(meanOf).filter(Boolean);
  let dup = 0;
  for (let i = 0; i < means.length; i++) {
    for (let j = i + 1; j < means.length; j++) {
      const d = Math.sqrt(means[i].reduce((s, v, k) => s + (v - means[j][k]) ** 2, 0));
      if (d < 20) {
        dup++;
        console.error('  ✗ 材质平均色过于接近：' + NAMES[i] + ' vs ' + NAMES[j] +
          ' 距离 ' + d.toFixed(1) + '  (' + means[i].map(Math.round).join(',') + ') vs (' +
          means[j].map(Math.round).join(',') + ')');
      }
    }
  }
  ok(dup === 0, '各材质平均色彼此可辨（' + dup + ' 对过于接近）');
}

console.log('\n' + pass + ' 项通过，' + fails.length + ' 项失败');
if (fails.length) process.exit(1);
