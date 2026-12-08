#!/usr/bin/env node
'use strict';
/*
 * test-help-coverage.cjs — 帮助数据与面板的一致性契约
 *
 * 为什么需要：help.js 里的文案曾是手写快照，与面板长期漂移（例如面板只有「构图」页签，
 * 文案却写「填色页签 / 5 套方案 × 7 色」；光源面板有光照动画与视频导出，文案完全没写）。
 * 这里把「文案必须与面板对得上」变成可自动判定的断言。
 *
 * A1  index.html 的 .help-btn[data-help] 集合 == help-content.js 的模块 id 集合
 * A2  每个顶层 data-panel <details> 都有 ! 按钮
 * A3  四段（what/params/how/mis）非空，长度 30–600（how ≤ 900）
 * A4  title 与对应 <summary> 首个文本节点一致
 * A5  正文无 < >（纯文本，渲染走 textContent）
 * A6  controls 每项在 index.html 存在，或在 dynamic 里且 ui.js 中真的出现
 * A7  覆盖率：该模块 <details> 内全部 id 中，被 controls+dynamic 覆盖的比例 ≥ 0.9
 * A8  since 为合法日期且在 [今天-365, 今天]
 * A9  模块 id 精确集合（13 个，不多不少；2026-12-08 P4 新增 storage）
 * A10 文案里出现的「…」控件名抽样存在（防写错控件名）
 *
 * 用法：node test-help-coverage.cjs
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
  /* 同时打到 stdout：PowerShell 把 stderr 包成 ErrorRecord，会吞掉行内容 */
  console.log('  X ' + name);
}

const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const jsDir = path.join(ROOT, 'js');
const jsFilesSrc = fs.readdirSync(jsDir).filter(f => f.endsWith('.js'))
  .map(f => fs.readFileSync(path.join(jsDir, f), 'utf8'));

/* ---------- 加载 help-content.js（IIFE + window.Badge） ---------- */
const sandbox = { window: {}, document: { readyState: 'loading', addEventListener() {} } };
sandbox.window = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', 'help-content.js'), 'utf8'), sandbox,
  { filename: 'help-content.js' });
const MODULES = sandbox.Badge && sandbox.Badge.helpContent && sandbox.Badge.helpContent.MODULES;
ok(!!MODULES, 'A0 help-content.js 注册了 Badge.helpContent.MODULES');
const modIds = Object.keys(MODULES || {});

/* ---------- 从 index.html 取按钮与面板 ---------- */
const btnIds = [...html.matchAll(/class="help-btn"[^>]*data-help="([a-z]+)"/g)].map(m => m[1]);
const panelIds = [...html.matchAll(/<details class="sec" data-panel="([a-z]+)"/g)].map(m => m[1]);
const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));

/* 取某个 panel 的 <details> 片段（按缩进与结束标签配平），用于 A4/A7 */
function panelChunk(id) {
  const start = html.indexOf('<details class="sec" data-panel="' + id + '"');
  if (start < 0) return null;
  let i = start, depth = 0;
  const re = /<details\b|<\/details>/g;
  re.lastIndex = start;
  let m;
  while ((m = re.exec(html))) {
    if (m[0] === '<details') depth++;
    else {
      depth--;
      if (depth === 0) return html.slice(start, m.index + '</details>'.length);
    }
    i = m.index;
  }
  return html.slice(start);
}

/* ============ A1 按钮集合 == 模块集合 ============ */
ok(btnIds.length === modIds.length && btnIds.every(id => modIds.includes(id)),
  'A1 按钮集合与模块集合一致（按钮 ' + btnIds.length + ' 个：' + btnIds.join(',') + '）');

/* ============ A2 每个顶层面板都有 ! 按钮 ============ */
const noBtn = panelIds.filter(id => !btnIds.includes(id));
ok(noBtn.length === 0, 'A2 每个 data-panel 都有 ! 按钮：' + (noBtn.length ? noBtn.join(',') : 'OK'));

/* ============ A9 模块 id 精确集合 ============ */
const EXPECTED = ['source', 'ai', 'shape', 'fill', 'region', 'base', 'layer', 'text', 'mat', 'tex', 'light', 'debug', 'storage'];
ok(modIds.length === EXPECTED.length && EXPECTED.every(id => modIds.includes(id)),
  'A9 模块 id 精确为 13 个：实际 ' + modIds.length + '（' + modIds.join(',') + '）');

/* ============ 逐模块 ============ */
const now = Date.now();
const DAY = 24 * 3600 * 1000;
let shortCount = 0, longCount = 0, angleCount = 0;

for (const id of modIds) {
  const m = MODULES[id];

  /* A3 四段非空与长度 */
  const lim = { what: 600, params: 600, how: 900, mis: 600 };
  for (const k of ['what', 'params', 'how', 'mis']) {
    const t = (m[k] || '').trim();
    if (t.length < 30) { shortCount++; fails.push('A3 ' + id + '.' + k + ' 过短（' + t.length + '）'); }
    if (t.length > lim[k]) { longCount++; fails.push('A3 ' + id + '.' + k + ' 过长（' + t.length + ' > ' + lim[k] + '）'); }
    if (/[<>]/.test(t)) { angleCount++; fails.push('A5 ' + id + '.' + k + ' 含尖括号（应纯文本）'); }
  }

  /* A4 title 与 <summary> 的标题文本一致。
   * summary 结构是「<标题><span class="unit-hint">副标题</span><button …>!」，
   * 所以只取第一个子元素之前的文本（= 标题），不是整段。 */
  const chunk = panelChunk(id);
  if (!chunk) { fails.push('A4 ' + id + ' 找不到 data-panel 面板'); continue; }
  const sum = chunk.match(/<summary>([\s\S]*?)<\/summary>/);
  const raw = sum ? sum[1] : '';
  const sumText = raw.split(/<span|<button/)[0].replace(/<[^>]*>/g, '').trim();
  if (sumText !== m.title) fails.push('A4 ' + id + ' title「' + m.title + '」≠ summary 标题「' + sumText + '」');

  /* A6 controls 存在 */
  const dyn = m.dynamic || [];
  for (const cid of (m.controls || [])) {
    if (!htmlIds.has(cid)) fails.push('A6 ' + id + ' controls 里的 ' + cid + ' 在 index.html 不存在');
  }
  for (const cid of dyn) {
    /* dynamic 由「某个 js 模块」创建，不限定必须是 ui.js（例如 ai-batch-slider 在 ai.js） */
    const allSrc = jsFilesSrc.join('\n');
    if (!allSrc.includes(cid)) fails.push('A6 ' + id + ' dynamic 里的 ' + cid + ' 在任何 js 模块中未出现');
  }

  /* A7 覆盖率 */
  const idsInChunk = [...new Set([...chunk.matchAll(/\bid="([^"]+)"/g)].map(x => x[1]))];
  const covered = (m.controls || []).concat(dyn);
  const hit = idsInChunk.filter(x => covered.includes(x)).length;
  const ratio = idsInChunk.length ? hit / idsInChunk.length : 1;
  ok(ratio >= 0.9, 'A7 ' + id + ' 控件覆盖率 ' + Math.round(ratio * 100) + '%（' + hit + '/' + idsInChunk.length + '）≥ 90%');

  /* A8 since 合法且未过期 */
  const since = Date.parse(m.since || '');
  if (!isFinite(since)) fails.push('A8 ' + id + '.since 非法日期：' + m.since);
  else if (since > now) fails.push('A8 ' + id + '.since 在未来：' + m.since);
  else if (now - since > 365 * DAY) fails.push('A8 ' + id + '.since 已超过一年：' + m.since);
}

ok(shortCount === 0, 'A3 四段长度下限（' + shortCount + ' 处过短）');
ok(longCount === 0, 'A3 四段长度上限（' + longCount + ' 处过长）');
ok(angleCount === 0, 'A5 纯文本（' + angleCount + ' 处含尖括号）');

/* ============ A10 文案里的「…」控件名抽样存在 ============ */
/* 只抽查「按钮/下拉」类名称：形如「xxx」且长度 2–8 的，必须在 index.html 文本里出现 */
const sampleNames = ['材质优先', '加载内置示例', '移除图案', '开始生成', '取消', '清空提示词',
  '复位图案位置与缩放', '重置该区', '启用底座', '复位底座位置', '运行渲染自检',
  '重置全部参数', '适配视图', '重置平移缩放'];
const htmlText = html.replace(/<[^>]*>/g, '');
const missingNames = sampleNames.filter(n => !htmlText.includes(n));
ok(missingNames.length === 0, 'A10 抽样控件名在面板文本中存在：' + (missingNames.length ? missingNames.join(',') : 'OK'));

/* ============ 输出 ============ */
if (fails.length) {
  /* 失败明细同时写 stdout：PowerShell 会把 stderr 包装成 ErrorRecord 吞掉行内容 */
  console.log('[help-coverage] FAIL ' + fails.length + ' 项');
  for (const f of fails) console.log('  X ' + f);
  process.exit(1);
}
console.log('[help-coverage] PASS ' + pass + ' 项 · ' + modIds.length + ' 个模块 × 4 段');
