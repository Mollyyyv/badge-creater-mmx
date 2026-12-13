#!/usr/bin/env node
'use strict';
/*
 * test-text-add-layer-modes.cjs — 「＋文本层」在三（四）种图层状态下都能新建层
 *
 * 用户需求（2026-12-03）：点击【＋文本层】自动在新建的文本层中新建一个文本框，
 * 显示效果与【＋文本框】一致；且在任何情况下都能点。
 *
 * 三种情形（用户裁决：结果统一为"总是新建层"）：
 *   ① 当前处于某个文本层   → 仍新建一个层
 *   ② 当前没有文本层       → 新建层
 *   ③ 当前在其他图层       → 新建层
 *
 * 关键契约：
 *   · 层数 +1
 *   · 新层恰好 1 个框（defaultLayer 自带 1 个，不能再加第二个）
 *   · 新建后 selectedBoxIds 恰好 1 个、layerMode === 'text'（与＋文本框一致）
 *
 * 运行：node test-text-add-layer-modes.cjs
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = __dirname;

let pass = 0;
const fails = [];
function ok(cond, name) { if (cond) { pass++; return; } fails.push(name); console.error('  \u2717 ' + name); }

/* ---------- 用真实 textLayers 模块 + 最小 main 桩验证三情形 ---------- */
const sandbox = {
  console, document: { createElement() { return { style: {}, getContext() { return null; } }; } },
  setTimeout, clearTimeout,
};
sandbox.window = sandbox; sandbox.self = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/text-layers.js'), 'utf8'), sandbox, { filename: 'text-layers.js' });
const TL = sandbox.window.Badge.textLayers;
ok(!!TL, 'textLayers 加载成功');

/* ---------- 复刻 addTextLayerWithPreset 的核心语义（与 main.js 同构） ---------- */
function simulateAddTextLayerWithPreset(state, patch) {
  if (state.textLayers.length >= 8) return { ok: false, reason: 'max' };
  const id = 't' + (state.textLayers.length + 1);
  const layer = TL.defaultLayer(id);
  const b0 = layer.boxes && layer.boxes[0];
  if (!b0) return { ok: false, reason: 'nobox' };
  if (patch) Object.assign(b0, patch);
  TL.clampLayer(layer);
  state.textLayers.push(layer);
  state.textSelection = layer.id;
  state.selectedBoxIds = [b0.id];
  state.layerMode = 'text';
  return { ok: true, layer, box: b0 };
}

console.log('\n--- S3/S4/S5 三情形矩阵 ---');
const CASES = [
  ['① 当前在某个文本层', 'text', 1],
  ['② 当前没有文本层', 'group', 0],
  ['③ 当前在图案层', 'pattern', 1],
  ['④ 当前在底板层', 'base', 1],
];
for (const [label, mode, existingLayers] of CASES) {
  const st = {
    textLayers: Array.from({ length: existingLayers }, (_, i) => TL.defaultLayer('t' + (i + 1))),
    textSelection: existingLayers ? 't1' : null,
    selectedBoxIds: [],
    layerMode: mode,
  };
  const before = st.textLayers.length;
  const r = simulateAddTextLayerWithPreset(st, { fontSize: 132 });
  ok(r.ok, `${label}：调用成功`);
  if (!r.ok) continue;
  ok(st.textLayers.length === before + 1,
    `${label}：层数 +1（${before} → ${st.textLayers.length}）`);
  ok(r.layer.boxes.length === 1,
    `${label}：新层恰好 1 个框（实际 ${r.layer.boxes.length}）`);
  ok(st.selectedBoxIds.length === 1,
    `${label}：选中恰好 1 个框（实际 ${st.selectedBoxIds.length}）`);
  ok(st.layerMode === 'text', `${label}：layerMode = 'text'（实际 ${st.layerMode}）`);
  ok(st.textSelection === r.layer.id, `${label}：当前层切到新层`);
  ok(r.box.fontSize === 132, `${label}：预设已套用到首框（fontSize=${r.box.fontSize}）`);
}

/* ---------- 与「＋文本框」的一致性 ---------- */
console.log('\n--- 与 ＋文本框 的一致性 ---');
{
  /* ＋文本框：在已有层里加一个框 → 选中 1 个框、layerMode='text' */
  const st = { textLayers: [TL.defaultLayer('t1')], textSelection: 't1', selectedBoxIds: [], layerMode: 'text' };
  const lay = st.textLayers[0];
  const nb = TL.clampBox(TL.defaultBox('b2'));
  nb.z = lay.boxes.length;
  lay.boxes.push(nb);
  st.selectedBoxIds = [nb.id];
  st.layerMode = 'text';
  const boxMode = { sel: st.selectedBoxIds.length, mode: st.layerMode };

  /* ＋文本层：新建层 → 选中 1 个框、layerMode='text' */
  const st2 = { textLayers: [TL.defaultLayer('t1')], textSelection: 't1', selectedBoxIds: [], layerMode: 'text' };
  simulateAddTextLayerWithPreset(st2, {});
  const layerModeRes = { sel: st2.selectedBoxIds.length, mode: st2.layerMode };

  ok(boxMode.sel === layerModeRes.sel, `两者选中框数一致（${boxMode.sel} vs ${layerModeRes.sel}）`);
  ok(boxMode.mode === layerModeRes.mode, `两者 layerMode 一致（${boxMode.mode} vs ${layerModeRes.mode}）`);
}

/* ---------- 上限保护 ---------- */
console.log('\n--- 上限保护 ---');
{
  const st = { textLayers: Array.from({ length: 8 }, (_, i) => TL.defaultLayer('t' + i)), selectedBoxIds: [], layerMode: 'group' };
  const r = simulateAddTextLayerWithPreset(st, {});
  ok(!r.ok && r.reason === 'max', `层数达上限时拒绝新建（reason=${r.reason}）`);
}

/* ---------- main.js 静态契约 ---------- */
console.log('\n--- main.js 静态契约 ---');
{
  const main = fs.readFileSync(path.join(ROOT, 'js', 'main.js'), 'utf8');
  ok(/function addTextLayerWithPreset/.test(main), 'main.js 有 addTextLayerWithPreset');
  ok(/function addTextBoxWithPreset/.test(main), 'main.js 有 addTextBoxWithPreset');
  ok(/function applyPresetToBox/.test(main), 'main.js 有 applyPresetToBox');
  /* 关键：新建层后必须聚焦输入框（与＋文本框观感一致） */
  const fnBody = main.slice(main.indexOf('function addTextLayerWithPreset'), main.indexOf('function addTextBoxWithPreset'));
  ok(/focusTextEditor/.test(fnBody), 'addTextLayerWithPreset 末尾调用 focusTextEditor（与＋文本框一致）');
  ok(/syncFloatPanel/.test(fnBody), 'addTextLayerWithPreset 调用 syncFloatPanel（浮窗弹出）');
  /* 不应重复建框 */
  ok(!/addTextBox\s*\(/.test(fnBody), 'addTextLayerWithPreset 不再额外调用 addTextBox（避免 2 个框）');
  /* handlers 暴露 */
  ok(/onAddTextLayerWithPreset/.test(main), 'handlers 暴露 onAddTextLayerWithPreset');
  ok(/onAddTextBoxWithPreset/.test(main), 'handlers 暴露 onAddTextBoxWithPreset');
  ok(/onApplyPresetToBox/.test(main), 'handlers 暴露 onApplyPresetToBox');
}

console.log('\n' + pass + ' 项通过，' + fails.length + ' 项失败');
if (fails.length) process.exit(1);
