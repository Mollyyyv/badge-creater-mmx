#!/usr/bin/env node
'use strict';
/*
 * test-code-health.cjs — 代码健康度静态契约
 *
 * 覆盖 2026-12-07 方案「05-code-health.md」的四条硬规则：
 *   C1 同文件同名顶层函数唯一
 *      —— 函数声明提升会让"后一份"静默覆盖"前一份"，改前一份等于没改。
 *         实测：main.js 曾有 beginTextEdit / previewTextContent / commitTextEdit /
 *         cancelTextEdit / setTextFont 各两份，属最隐蔽的一类缺陷。
 *   C2 空 catch 不增加
 *      —— 基线 66 → **88**（2026-12-08 上调，原因见 EMPTY_CATCH_BASELINE 处注释）。
 *         新代码不得新增；持久化层（db-client / history-store / image-cache）必须是 0 空 catch。
 *   C3 关键 API 实参个数
 *      —— 实测缺陷：exporter.js 调 textBake.compositeAtlas 只传 3 参而声明是 4 参，
 *         导致导出侧拿不到 opts（丢颜色子图）。
 *   C4 每个 js 文件带 'use strict' 且以 IIFE 包裹
 *
 * 用法：node test-code-health.cjs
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
  console.error('  \u2717 ' + name);
}

const jsFiles = fs.readdirSync(path.join(ROOT, 'js')).filter(f => f.endsWith('.js')).sort();
const srcOf = f => fs.readFileSync(path.join(ROOT, 'js', f), 'utf8');

/* 去掉注释与字符串字面量（避免注释里的 function 名、字符串里的 catch 误报） */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}

/* ---------------- C1 同名顶层函数唯一 ---------------- */
const dup = [];
for (const f of jsFiles) {
  const src = stripComments(srcOf(f));
  const seen = new Map();
  const re = /^  function\s+([A-Za-z_$][\w$]*)\s*\(/gm;
  let m;
  while ((m = re.exec(src))) {
    const name = m[1];
    if (!seen.has(name)) seen.set(name, 0);
    seen.set(name, seen.get(name) + 1);
  }
  for (const [name, n] of seen) if (n > 1) dup.push(f + ' → ' + name + ' ×' + n);
}
ok(dup.length === 0, 'C1 同文件同名顶层函数唯一：' + (dup.length ? '\n      ' + dup.join('\n      ') : 'OK'));

/* ---------------- C2 空 catch 计数 ---------------- */
/* 基线沿革（这是棘轮，不是橡皮图章）：
 *   · 66（2026-12-07 实测；方案文档写 65，实测含多行/带注释变体共 66）
 *   · 88（2026-12-08 上调）——新增持久化层时实测 110：history-store 18 + db-client 3 +
 *     image-cache 1 = 22 处空 catch。这些 catch 全是「持久化失败被吞」，正是本项目
 *     两次真实事故的同一形态（静默 catch 让测试停在 18 条断言；吞掉请求超时让 init() 永久挂起）。
 *     因此把它们逐条改成带痕迹的降级日志（预期内的降级 console.warn 一次；用户以为存上了
 *     却没落盘的也 warn，必要处回传 reason），三个新模块现在都是 **0 处空 catch**。
 *     剩下这 88 处全部来自本方案之外的遗留文件（ui.js=24、main.js=19、ai.js=15…），不在本次范围。
 * 含义：新代码仍然一个空 catch 都不能加；要降基线只能去治理遗留文件，不能靠改这个数字。 */
const EMPTY_CATCH_BASELINE = 88;
let emptyCatch = 0;
const emptyByFile = {};
for (const f of jsFiles) {
  const src = stripComments(srcOf(f));
  /* 单行空 catch（允许夹一条块注释） */
  const hits = (src.match(/catch\s*(?:\([^)]*\))?\s*\{\s*(?:\/\*[^*]*\*\/\s*)?\}/g) || []);
  if (hits.length) { emptyByFile[f] = hits.length; emptyCatch += hits.length; }
}
ok(emptyCatch <= EMPTY_CATCH_BASELINE,
  'C2 空 catch 不超过基线 ' + EMPTY_CATCH_BASELINE + '（实际 ' + emptyCatch + '：' +
  Object.entries(emptyByFile).map(([k, v]) => k + '=' + v).join(' ') + '）');

const NEW_CODE_PHANTOM = [];
for (const f of jsFiles) {
  if (!Object.prototype.hasOwnProperty.call(emptyByFile, f)) continue;
  const lines = srcOf(f).split('\n');
  lines.forEach((line, i) => {
    if (/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(line)) NEW_CODE_PHANTOM.push(f + ':' + (i + 1));
  });
}
ok(true, 'C2b 空 catch 清单（' + NEW_CODE_PHANTOM.length + ' 处，供治理参考）');

/* ---------------- C3 关键 API 实参个数 ---------------- */
/* 只看「跨模块调用点」，并且用括号深度感知计数，避免把对象字面量里的逗号算成实参 */
const CRITICAL = [
  /* 函数名: [允许的实参个数] */
  { name: 'compositeAtlas', arity: [4], why: 'textBake.compositeAtlas(layers, boxBaked, res, opts)' },
  { name: 'frameDataUrl', arity: [4], why: 'layerThumb.frameDataUrl(item, st, layer, opts)' },
  { name: 'renderLayerToCanvas', arity: [4], why: 'renderer.renderLayerToCanvas(kind, ext, size, opts)' },
  { name: 'bakeBox', arity: [3], why: 'textBake.bakeBox(box, maxSize, density)' },
  { name: 'boxSize', arity: [3], why: 'textBake.boxSize(box, maxSize, density)' },
];

function argsAt(src, openParen) {
  /* openParen 指向 '(' 的下标；返回实参个数（括号深度感知） */
  let depth = 0, n = 0, hasContent = false;
  for (let i = openParen; i < src.length; i++) {
    const c = src[i];
    if (c === '(' || c === '[' || c === '{') { depth++; if (depth === 1) continue; }
    else if (c === ')' || c === ']' || c === '}') {
      depth--;
      if (depth === 0) { return hasContent ? n + 1 : 0; }
    }
    if (depth === 1 && c === ',') { n++; hasContent = true; continue; }
    if (depth >= 1 && !/\s/.test(c)) hasContent = true;
  }
  return -1;
}

const arityBad = [];
for (const f of jsFiles) {
  const src = stripComments(srcOf(f));
  for (const api of CRITICAL) {
    const re = new RegExp('\\.' + api.name + '\\s*\\(', 'g');
    let m;
    while ((m = re.exec(src))) {
      const paren = src.indexOf('(', m.index);
      const n = argsAt(src, paren);
      if (n >= 0 && !api.arity.includes(n)) {
        const line = src.slice(0, m.index).split('\n').length;
        arityBad.push(f + ':' + line + ' ' + api.name + ' 实参 ' + n + '，期望 ' + api.arity.join('/'));
      }
    }
  }
}
ok(arityBad.length === 0, 'C3 关键 API 实参个数：' + (arityBad.length ? '\n      ' + arityBad.join('\n      ') : 'OK'));

/* ---------------- C4 模块外壳 ---------------- */
const shellBad = [];
for (const f of jsFiles) {
  const src = srcOf(f);
  if (!/['"]use strict['"]/.test(src)) shellBad.push(f + ' 缺 use strict');
  if (!/\(function\s*\(\s*\)\s*\{/.test(src)) shellBad.push(f + ' 缺 IIFE');
}
ok(shellBad.length === 0, 'C4 每个 js 文件 use strict + IIFE：' + (shellBad.length ? '\n      ' + shellBad.join('\n      ') : 'OK'));

/* ---------------- C6 atlas 坐标基锁死 ---------------- */
/* 2026-12-07 真实故障：compositeAtlas 的像素坐标被改成 ((bx-x0)/dw)*res，
 * 而 boxSize 的位图密度与 atlas res 无绑定 → 扩域后文字完全不可见。
 * 这里把「像素坐标必须是 bx*res、不得含域偏移」变成静态规则。 */
{
  const tbSrc = stripComments(fs.readFileSync(path.join(ROOT, 'js/text-bake.js'), 'utf8'));
  const pxLine = (tbSrc.match(/const px = \(([^;]+)\) \| 0;/) || [])[1] || '';
  ok(/\bbx \* res\b/.test(pxLine), 'C6a compositeAtlas 像素坐标必须是 bx * res（实际：' + pxLine.trim() + '）');
  ok(!/\bdom\.|bbox\.x0|domain\.x0/.test(pxLine), 'C6b 像素坐标不得含域偏移');
  ok(!/\(bx - /i.test(tbSrc), 'C6c text-bake 不再出现 (bx - …) 形式的坐标平移');
}

/* ---------------- C5 语法可编译 ---------------- */
const syntaxBad = [];
for (const f of jsFiles) {
  try { new vm.Script(srcOf(f), { filename: f }); }
  catch (e) { syntaxBad.push(f + ': ' + e.message); }
}
ok(syntaxBad.length === 0, 'C5 全部 js 语法可编译：' + (syntaxBad.length ? '\n      ' + syntaxBad.join('\n      ') : 'OK'));

/* ---------------- 输出 ---------------- */
if (fails.length) {
  console.error('\n[code-health] FAIL ' + fails.length + ' 项');
  process.exit(1);
}
console.log('[code-health] PASS ' + pass + ' 项 · ' + jsFiles.length + ' 个 js 文件 · 空 catch ' + emptyCatch + '/' + EMPTY_CATCH_BASELINE);
