#!/usr/bin/env node
'use strict';
/*
 * test-css-hidden.cjs — 静态契约：凡是「用 JS 设 element.hidden 来隐藏」的元素，
 * 在 CSS 里必须有一条配套的 `.<class>[hidden] { display: none }`。
 *
 * 为什么需要它（2026-12-08 真实故障）：
 *   AI 矢量化弹窗的 loading 遮罩 `.ai-vloading` 写了 `display: flex`（绝对定位铺满预览区）。
 *   浏览器 UA 样式表里的 `[hidden] { display: none }` 是 **UA 来源**，
 *   而作者样式 `display: flex` 是 **作者来源** —— 层叠上作者普通声明胜出。
 *   于是 `busy.hidden = true` 只改属性、不改渲染：请求 126ms 就返回了、预览和
 *   「确认加载到画布」按钮早已可用，遮罩却一直盖在上面显示「矢量化中…」。
 *
 * 判据：扫描 js/ 下所有 `.hidden = true` / `.hidden = !x` 赋值，取元素变量名，
 * 找到它创建时用的 class（el('div', 'xxx') 或 className = 'xxx'），
 * 再到 style.css 里核对 `.<class>[hidden]` 规则存在且为 display:none。
 *
 * 用法：node test-css-hidden.cjs
 */
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;

let pass = 0;
const fails = [];
function ok(cond, name) {
  if (cond) { pass++; return; }
  fails.push(name);
  console.error('  \u2717 ' + name);
}

const rawCss = fs.readFileSync(path.join(ROOT, 'css', 'style.css'), 'utf8');
/* 剥掉块注释：否则 `.btn {` 前的中文注释会让选择器匹配错位 */
const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');

/** 该选择器作为**整条规则的完整选择器**时的 display 值（无则 null）。
 *  只匹配「行首/} 之后 到 {」之间恰好等于 selector 的情况，
 *  因此 `.topbar .btn`、`.x .ai-vloading` 这类后代选择器不会被当成基态规则。 */
function displayOf(selector) {
  const esc = selector.replace(/[.[\]*+?^$(){}|\\]/g, '\\$&');
  const re = new RegExp('(?:^|[};])\\s*(' + esc + ')\\s*\\{([^{}]*)\\}', 'g');
  let m;
  while ((m = re.exec(css))) {
    const d = m[2].match(/(?:^|;)\s*display\s*:\s*([a-z-]+)/);
    if (d) return d[1];
  }
  return null;
}

/** 收集 [className, 源文件, 变量名] —— 只认 el(tag, 'class') 与 className = 'class' 两种造元素写法 */
function classOfVar(src, varName) {
  const patterns = [
    new RegExp('(?:const|let|var)\\s+' + varName + "\\s*=\\s*el\\(\\s*'[^']*'\\s*,\\s*'([^']+)'"),
    new RegExp(varName + "\\s*=\\s*el\\(\\s*'[^']*'\\s*,\\s*'([^']+)'"),
    new RegExp(varName + "\\.className\\s*=\\s*'([^']+)'"),
  ];
  for (const p of patterns) {
    const m = src.match(p);
    if (m) return m[1].split(/\s+/)[0];
  }
  return null;
}

const jsDir = path.join(ROOT, 'js');
const hits = [];       // {var, class, file}
for (const f of fs.readdirSync(jsDir).filter(n => n.endsWith('.js'))) {
  const src = fs.readFileSync(path.join(jsDir, f), 'utf8');
  /* 形如 `busy.hidden = !on` / `xxx.hidden = true` / `el.hidden = false` */
  const re = /\b([A-Za-z_$][\w$]*)\.hidden\s*=/g;
  const seen = new Set();
  let m;
  while ((m = re.exec(src))) {
    const v = m[1];
    if (seen.has(v)) continue;
    seen.add(v);
    const cls = classOfVar(src, v);
    if (cls) hits.push({ var: v, cls, file: f });
  }
}

ok(hits.length > 0, 'C0 找到至少一处 .hidden 赋值（扫描本身有效）');

for (const h of hits) {
  /* 判定只认「该 class 的基态规则本身设了 display」——这正是 .ai-vloading 的形态。
   * 后代/状态变体（.topbar .btn、.x:hover）取决于元素实际所在容器，
   * 静态分析无法可靠判断，不作为契约（避免误报）。 */
  const exact = displayOf('.' + h.cls);
  if (exact === null || exact === 'none') { pass++; continue; }
  const disp = displayOf('.' + h.cls + '[hidden]');
  ok(disp === 'none',
    'C1 .' + h.cls + '[' + h.var + '.hidden，' + h.file + '] 基态 display:' + exact + ' → 必须有配套 [hidden]{display:none}（实际：' +
    (disp === null ? '缺失，hidden 会失效' : disp) + '）');
}

/* 关键用例单独钉死：矢量化遮罩（本次故障点） */
ok(displayOf('.ai-vloading[hidden]') === 'none', 'C2 .ai-vloading[hidden] { display:none }（矢量化遮罩必须能被 hidden 关掉）');
ok(displayOf('.ai-vloading') === 'flex', 'C3 .ai-vloading 基础规则仍是 flex（定位遮罩，不能为了修 bug 改成 none）');

if (fails.length) {
  console.error('\n[css-hidden] FAIL ' + fails.length + ' 项');
  process.exit(1);
}
console.log('[css-hidden] PASS ' + pass + ' 项（检查 ' + hits.length + ' 个 hidden 元素）');
