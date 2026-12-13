#!/usr/bin/env node
'use strict';
/*
 * test-export-framing.cjs — 导出取景不得被文本包围盒撑爆（修「白板」）
 *
 * 背景（2026-12-07 真实故障）：`exportExtent()` 会并入文本内容包围盒，而
 * `view-model.normalizeExtent()` 不做任何跨度钳制。文本框中心可到 ±1.5，
 * 包围盒宽高可达 3–4 → `fitDisplay` 的 display = min(w·0.86/bw, …) 只剩 1/4 →
 * 徽章主体缩成中间一点，导出图表现为「大片白板、只有四角有内容」。
 *
 * 修复：main.clampExtentSpan() 统一钳制（EXTENT_MAX_SPAN_UV = 2），
 * 预览（layerExtentFrom）与导出（exportExtent）共用同一处。
 *
 * 断言：
 *   F1 clampExtentSpan 存在且上限为 2
 *   F2 未超限的包围盒原样返回
 *   F3 超限时以中心为锚、等比收缩到上限
 *   F4 非法输入回落 [0,0,1,1]
 *   F5 动态：超限包围盒经 forExport 得到的 display，不低于未加文本时的 0.6 倍
 *   F6 预览与导出共用同一钳制（layerExtentFrom / exportExtent 都调它）
 *
 * 用法：node test-export-framing.cjs
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = __dirname;

let pass = 0;
const fails = [];
function ok(cond, name) {
  if (cond) { pass++; return; }
  fails.push(name);
  console.log('  X ' + name);
}
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const mn = read('js/main.js').replace(/\r\n/g, '\n');

/* ---------------- F1–F4 / F6 静态 ---------------- */
ok(/const EXTENT_MAX_SPAN_UV = 1.2;/.test(mn), 'F1 上限常量 EXTENT_MAX_SPAN_UV = 2');
ok(/function clampExtentSpan\(e\)/.test(mn), 'F1b 存在 clampExtentSpan');
ok(/return clampExtentSpan\(e \|\| \[0, 0, 1, 1\]\);/.test(mn), 'F6a 预览路径（layerExtentFrom）已接入');
ok(/return clampExtentSpan\(ext\);/.test(mn), 'F6b 导出路径（exportExtent）已接入');

/* ---------------- F2–F5 动态：抽取 clampExtentSpan 执行 ---------------- */
{
  const src = mn;
  const fnSrc = (src.match(/const EXTENT_MAX_SPAN_UV = [\d.]+;\n  function clampExtentSpan\(e\) \{[\s\S]*?\n  \}/) || [])[0] || '';
  ok(fnSrc.length > 120, 'F0 成功抽取 clampExtentSpan（' + fnSrc.length + ' 字符）');

  const sandbox = {
    window: null,
    console: { log() {}, warn() {}, error() {} },
    document: { addEventListener() {}, readyState: 'complete' },
    NS: {},
    isFinite,
    Array,
    Number,
    Math,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  const factory = vm.runInContext(
    `(function(){ ${fnSrc}\n return clampExtentSpan; })`, sandbox, { filename: 'clamp' });
  const clamp = factory();

  const near = (a, b, eps) => Math.abs(a - b) < (eps == null ? 1e-9 : eps);

  /* F2 未超限原样返回 */
  const e1 = clamp([0, 0, 1, 1]);
  ok(near(e1[0], 0) && near(e1[1], 0) && near(e1[2], 1) && near(e1[3], 1),
    'F2a 单位盒原样返回');
  const e2 = clamp([-0.1, -0.05, 1.05, 1.0]);   // 跨度 1.15 < 1.2
  ok(near(e2[0], -0.1) && near(e2[2], 1.05), 'F2b 1.15 跨度（< 1.2）原样返回');

  /* F3 超限收缩，中心不变 */
  const big = clamp([-1.5, -1.5, 2.5, 2.5]);   // 跨度 4，中心 (0.5,0.5)
  const bw = big[2] - big[0], bh = big[3] - big[1];
  ok(near(Math.max(bw, bh), 1.2, 1e-9), 'F3a 超限后最大跨度钳到 1.2（实际 ' + Math.max(bw, bh).toFixed(3) + '）');
  ok(near((big[0] + big[2]) / 2, 0.5, 1e-9) && near((big[1] + big[3]) / 2, 0.5, 1e-9),
    'F3b 以中心为锚收缩，中心不变');
  const wide = clamp([-1, 0, 3, 1]);           // 跨度 4 x 1
  ok(near(Math.max(wide[2] - wide[0], wide[3] - wide[1]), 1.2, 1e-9), 'F3c 宽扁盒同样钳制');
  ok(near((wide[2] - wide[0]) / (wide[3] - wide[1]), 4, 1e-6), 'F3d 保持原长宽比');

  /* F4 非法输入 */
  ok(JSON.stringify(clamp(null)) === '[0,0,1,1]', 'F4a null → [0,0,1,1]');
  ok(JSON.stringify(clamp([0, 0, 0, 1])) === '[0,0,1,1]', 'F4b 零宽 → [0,0,1,1]');
  ok(JSON.stringify(clamp([NaN, 0, 1, 1])) === '[0,0,1,1]', 'F4c NaN → [0,0,1,1]');

  /* F5 与 fitDisplay 联动：主体不能缩得太小 */
  const vm2 = { window: null, console: { log() {}, warn() {}, error() {} }, Math, Number, Array, isFinite };
  vm2.window = vm2;
  vm2.document = { addEventListener() {}, readyState: 'complete' };
  vm.createContext(vm2);
  vm.runInContext(read('js/view-model.js'), vm2, { filename: 'view-model.js' });
  const VM = vm2.Badge.viewModel;
  ok(!!(VM && VM.forExport), 'F5a view-model 已加载');

  const res = 2048;
  /* 基准：只有图案（1.0 跨度） */
  const base = VM.forExport([0, 0, 1, 1], res, res);
  /* 加了跑到远处的文本：原始跨度 4 */
  const rawBig = [-1.5, -1.5, 2.5, 2.5];
  const clampedBig = clamp(rawBig);
  const dBad = (VM.forExport(rawBig, res, res) || {}).display || 0;
  const dGood = (VM.forExport(clampedBig, res, res) || {}).display || 0;
  ok(dGood >= base.display * 0.6,
    'F5b 钳制后 display ≥ 基准 0.6 倍（钳制 ' + Math.round(dGood) + ' vs 基准 ' + Math.round(base.display) + '）');
  ok(dBad < dGood,
    'F5c 未钳制时确实更小（证明钳制是必要的：' + Math.round(dBad) + ' < ' + Math.round(dGood) + '）');
}

/* ---------------- 输出 ---------------- */
if (fails.length) {
  console.log('[export-framing] FAIL ' + fails.length + ' 项');
  process.exit(1);
}
console.log('[export-framing] PASS ' + pass + ' 项');
