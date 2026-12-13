#!/usr/bin/env node
'use strict';
/*
 * test-text-layout-select.cjs — 「布局」下拉 11 项全部套用到当前文本框
 *
 * 2026-12-03 三期（用户需求 3）：11 种版式都要能**修改当前选中文本框**。
 * 上一版里 6 个版式预设走"新建图层"，与要求冲突，现已统一。
 *
 * 核心断言：
 *   · 11 项：6 个版式预设（裸 id）+ 5 种布局（layout: 前缀）
 *   · 任选一项都不新建图层/文本框
 *   · 监听不再调用 onAddTextLayerPreset
 *
 * 运行：node test-text-layout-select.cjs
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = __dirname;

let pass = 0;
const fails = [];
function ok(cond, name) { if (cond) { pass++; return; } fails.push(name); console.error('  \u2717 ' + name); }

const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const ui = fs.readFileSync(path.join(ROOT, 'js', 'ui.js'), 'utf8');
const main = fs.readFileSync(path.join(ROOT, 'js', 'main.js'), 'utf8');

/* ---------- 1. 下拉结构：11 项 ---------- */
const si = html.indexOf('id="sel-text-layout"');
const se = html.indexOf('</select>', si);
const selHtml = si >= 0 ? html.slice(si, se) : '';
ok(si >= 0 && se > si, '找到 #sel-text-layout');

const options = [...selHtml.matchAll(/<option value="([^"]+)">([^<]+)<\/option>/g)]
  .map(m => ({ value: m[1], label: m[2].trim() }));
const groups = [...selHtml.matchAll(/<optgroup label="([^"]+)">/g)].map(m => m[1]);

ok(options.length === 11, `选项数 = 11（实际 ${options.length}）`);
ok(groups.length === 2, `optgroup 数 = 2（实际 ${groups.length}）`);

const WANT = [
  '主标题弧排', '副标题直排', '环字品牌名', '年份斜排', '描边强调', '极简平涂',
  '直排', '上弧线', '下弧线', '整圈环字', '斜排',
];
ok(options.length === WANT.length && options.every((o, i) => o.label === WANT[i]),
  `11 项名称与顺序完全一致（实际 ${options.map(o => o.label).join('/')}）`);

/* ---------- 2. 值格式：6 个裸 id + 5 个 layout: 前缀 ---------- */
const presetOpts = options.filter(o => /^preset-v2-/.test(o.value));
const layoutOpts = options.filter(o => /^layout:/.test(o.value));
ok(presetOpts.length === 6, `版式预设 6 项（裸 id，实际 ${presetOpts.length}）`);
ok(layoutOpts.length === 5, `布局 5 项（layout: 前缀，实际 ${layoutOpts.length}）`);
ok(!/value="preset:/.test(html), '不再有 preset: 前缀（该前缀已无意义）');

/* ---------- 3. 分组文案：都表达"套用到当前框" ---------- */
ok(groups.some(g => /套用/.test(g)), '至少一组标注「套用」语义');
ok(!groups.some(g => /新建图层/.test(g)), '不再有「新建图层」文案（语义已改）');

/* ---------- 4. 6 个预设 id 在 main.js 中真实存在 ---------- */
for (const o of presetOpts) {
  ok(new RegExp("id:\\s*'" + o.value + "'").test(main), `预设 id 存在：${o.value}`);
}

/* ---------- 5. 监听逻辑：单一路径 → onApplyPresetToBox ---------- */
{
  const m = ui.match(/\$\('sel-text-layout'\)\.addEventListener\('change',[\s\S]*?\n    \}\);/);
  ok(!!m, '找到布局下拉 change 监听');
  const block = m ? m[0] : '';
  ok(/onApplyPresetToBox/.test(block), '监听调用 onApplyPresetToBox');
  ok(!/onAddTextLayerPreset/.test(block), '监听不再调用 onAddTextLayerPreset（不再新建）');
  ok(!/startsWith\('preset:'\)/.test(block), '不再有 preset: 前缀分支');
  ok(/currentTextLayer\(\)/.test(block) && /currentTextBox\(\)/.test(block), '监听取当前层与当前框');
  ok(/toast/.test(block), '无框时有 toast 提示');
}

/* ---------- 6. 行为仿真：11 个 id 全部可解析 ---------- */
{
  /* 从 main.js 取 BASE 层验算：内建布局表 + 版式预设表 */
  const sb = {
    console, document: { createElement() { return { style: {}, getContext() { return null; } }; } },
    setTimeout, clearTimeout,
  };
  sb.window = sb; sb.self = sb;
  vm.createContext(sb);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', 'text-layers.js'), 'utf8'), sb, { filename: 'tl.js' });

  /* 抽出 main.js 里的 LAYOUT_PRESETS 与 TEXT_PRESETS_V2 id 表做纯文本校验 */
  const layoutBlock = main.slice(main.indexOf('const LAYOUT_PRESETS'), main.indexOf('function resolvePresetPatch'));
  const layoutIds = [...layoutBlock.matchAll(/id: '(layout:[a-zA-Z]+)'/g)].map(x => x[1]);
  ok(layoutIds.length === 5, `内建布局预设 5 项（实际 ${layoutIds.length}）`);

  /* 下拉里的 5 个 layout: 值必须都能在内建表里找到 */
  for (const o of layoutOpts) {
    ok(layoutIds.includes(o.value), `布局值可解析：${o.value}`);
  }
  /* 下拉里的 6 个裸 id 必须都能在 TEXT_PRESETS_V2 找到 */
  for (const o of presetOpts) {
    ok(new RegExp("id:\\s*'" + o.value + "'").test(main), `预设值可解析：${o.value}`);
  }
}

/* ---------- 7. 回显 ---------- */
ok(/setVal\('sel-text-layout',\s*'layout:'\s*\+\s*kind\)/.test(ui),
  'updateTextPanel 回显 layout:<kind>');

console.log('\n' + pass + ' 项通过，' + fails.length + ' 项失败');
if (fails.length) process.exit(1);
