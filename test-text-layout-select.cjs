#!/usr/bin/env node
'use strict';
/*
 * test-text-layout-select.cjs — 布局下拉整合为 11 项（2026-12-03）
 *
 * 需求：把「主标题弧排/副标题直排/环字品牌名/年份斜排/描边强调/极简平涂」
 * 6 个版式预设 + 「直排/上弧线/下弧线/整圈环字/斜排」5 种布局，
 * 统一收进一个下拉；删掉与下拉重复的布局按钮和已重复的预设按钮。
 *
 * 关键风险（总册 R3）：预设 = **新建图层**，布局 = **改当前框**，语义不同。
 * 本测试用 optgroup 分组 + 值前缀双重方式锁住这个区别。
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

/* ---------- 1. 下拉结构 ---------- */
const si = html.indexOf('id="sel-text-layout"');
const se = html.indexOf('</select>', si);
const selHtml = si >= 0 ? html.slice(si, se) : '';
ok(si >= 0 && se > si, '找到 #sel-text-layout');

const options = [...selHtml.matchAll(/<option value="([^"]+)">([^<]+)<\/option>/g)]
  .map(m => ({ value: m[1], label: m[2].trim() }));
const groups = [...selHtml.matchAll(/<optgroup label="([^"]+)">/g)].map(m => m[1]);

ok(options.length === 11, `选项数 = 11（实际 ${options.length}）`);
ok(groups.length === 2, `optgroup 数 = 2（实际 ${groups.length}）`);

/* 11 项名称与顺序必须与需求清单完全一致 */
const WANT = [
  '主标题弧排', '副标题直排', '环字品牌名', '年份斜排', '描边强调', '极简平涂',
  '直排', '上弧线', '下弧线', '整圈环字', '斜排',
];
ok(options.length === WANT.length && options.every((o, i) => o.label === WANT[i]),
  `11 项名称与顺序完全一致（实际 ${options.map(o => o.label).join('/')}）`);

/* 前缀与分组语义 */
const presetOpts = options.filter(o => o.value.startsWith('preset:'));
const layoutOpts = options.filter(o => o.value.startsWith('layout:'));
ok(presetOpts.length === 6, `preset: 前缀 6 项（实际 ${presetOpts.length}）`);
ok(layoutOpts.length === 5, `layout: 前缀 5 项（实际 ${layoutOpts.length}）`);
ok(options.every(o => o.value.startsWith('preset:') || o.value.startsWith('layout:')),
  '所有选项值都带前缀（无裸值）');

/* 分组文案必须说明语义差异（R3 缓解措施） */
ok(groups.some(g => /新建图层/.test(g)), '第一组标注「新建图层」（预设语义）');
ok(groups.some(g => /修改当前框/.test(g)), '第二组标注「修改当前框」（布局语义）');

/* 5 种布局的 value 与代码里的 layoutMode 取值一致 */
const KINDS = ['straight', 'archUp', 'archDown', 'ring', 'diagonal'];
ok(layoutOpts.every((o, i) => o.value === 'layout:' + KINDS[i]),
  `布局值 = layout:<kind>（实际 ${layoutOpts.map(o => o.value).join(',')}）`);

/* 6 个预设 id 必须与 main.js 的 TEXT_PRESETS_V2 真实存在 */
{
  const main = fs.readFileSync(path.join(ROOT, 'js', 'main.js'), 'utf8');
  for (const o of presetOpts) {
    const id = o.value.slice(7);
    ok(new RegExp("id:\\s*'" + id + "'").test(main), `预设 id 存在于 TEXT_PRESETS_V2：${id}`);
  }
}

/* ---------- 2. 重复入口已删除 ---------- */
ok(html.indexOf('layout-chips') < 0, '#layout-chips 已删除（与下拉重复）');
ok(html.indexOf('text-presets') < 0, '#text-presets 容器已删除（预设已入下拉）');
{
  const ui = fs.readFileSync(path.join(ROOT, 'js', 'ui.js'), 'utf8');
  ok(ui.indexOf('layoutChips') < 0, 'ui.js 无 layoutChips 监听残留');
  ok(!/data-presetId/.test(ui), 'ui.js 无预设按钮渲染残留');
}
/* 朝向按钮是另一个控件，不得误删 */
ok(html.indexOf('text-orient-chips') >= 0, '#text-orient-chips 仍存在（未被误删）');

/* ---------- 3. 行为：前缀分流 ---------- */
function bootUi(args) {
  /* 取 ui.js 里那段 change 监听，用最小桩执行，验证分流目标 */
  const ui = fs.readFileSync(path.join(ROOT, 'js', 'ui.js'), 'utf8');
  const m = ui.match(/\$\('sel-text-layout'\)\.addEventListener\('change',[\s\S]*?\n    \}\);/);
  return m ? m[0] : null;
}
{
  const block = bootUi();
  ok(!!block, '找到布局下拉的 change 监听');
  ok(block && /startsWith\('preset:'\)/.test(block), '监听用 preset: 前缀判断');
  ok(block && /onAddTextLayerPreset\(v\.slice\(7\)\)/.test(block), 'preset: → onAddTextLayerPreset(去前缀 id)');
  ok(block && /startsWith\('layout:'\)/.test(block), '监听用 layout: 前缀判断');
  ok(block && /setP\('layoutMode', v\.slice\(7\)\)/.test(block), 'layout: → setP(layoutMode, 去前缀 kind)');
}

/* 行为仿真：喂不同的 value，确认走对分支 */
{
  const calls = [];
  const setP = (k, v) => calls.push(['setP', k, v]);
  const handlers = { onAddTextLayerPreset: id => calls.push(['preset', id]) };
  const updateTextPanel = () => calls.push(['update']);
  /* 从源码里取出事件处理体，重写成可执行函数 */
  const block = bootUi();
  const bodyM = block && block.match(/addEventListener\('change', e => \{([\s\S]*?)\n    \}\);/);
  ok(!!bodyM, '可提取事件处理体');
  if (bodyM) {
    const fn = new Function('e', 'handlers', 'setP', 'updateTextPanel', bodyM[1]);
    fn({ target: { value: 'preset:preset-v2-title-arch' } }, handlers, setP, updateTextPanel);
    ok(calls.some(c => c[0] === 'preset' && c[1] === 'preset-v2-title-arch'),
      '选预设 → onAddTextLayerPreset("preset-v2-title-arch")' +
      '（实际 ' + JSON.stringify(calls) + '）');
    calls.length = 0;
    fn({ target: { value: 'layout:archUp' } }, handlers, setP, updateTextPanel);
    ok(calls.some(c => c[0] === 'setP' && c[1] === 'layoutMode' && c[2] === 'archUp'),
      '选布局 → setP("layoutMode","archUp")（实际 ' + JSON.stringify(calls) + '）');
    ok(!calls.some(c => c[0] === 'preset'), '选布局不触发预设新建');
    calls.length = 0;
    fn({ target: { value: 'garbage' } }, handlers, setP, updateTextPanel);
    ok(calls.length === 0, '无前缀值被忽略（不做任何操作）');
  }
}

/* ---------- 4. 回显带前缀 ---------- */
{
  const ui = fs.readFileSync(path.join(ROOT, 'js', 'ui.js'), 'utf8');
  ok(/setVal\('sel-text-layout',\s*'layout:'\s*\+\s*kind\)/.test(ui),
    'updateTextPanel 回显为 layout:<kind>（与原值不冲突）');
}

console.log('\n' + pass + ' 项通过，' + fails.length + ' 项失败');
if (fails.length) process.exit(1);
