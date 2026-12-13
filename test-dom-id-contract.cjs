#!/usr/bin/env node
'use strict';
/*
 * test-dom-id-contract.cjs — 静态契约：js/ 里引用的元素 id 必须真的存在于 index.html
 *
 * 为什么需要：`$('x')` 对不存在的 id 静默返回 null，调用方若已写 `if (el)` 守卫，
 * 缺陷会以"某个开关点了没反应 / 某段逻辑死掉"的形式潜伏很久。守卫是运行时掩盖，
 * 静态契约才是根治。
 *
 * 规则：
 *   1. 所有 `$('literal')` 与 `getElementById('literal')` 的 id 必须在 index.html 存在；
 *   2. 允许「代码自己创建该 id」的情况（`el.id = 'x'` / `.setAttribute('id','x')` / 模板串），
 *      但必须登记在 SELF_CREATED 白名单里，且白名单每项都要有理由；
 *   3. 白名单不得放行任何"页面里本来就没有、代码也不创建"的 id（即不允许用它糊过去）。
 *
 * 用法：node test-dom-id-contract.cjs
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

/* 代码内自建 id（不是静态 DOM，测试需登记，避免误报）：id → 理由 */
const SELF_CREATED = {
  'pattern-param-group': 'ui.js 用 el() 动态创建参数分组容器（paramsSlot 搬移用）',
  'pattern-item-param-group': 'ui.js 用 el() 动态创建图案项参数分组容器',
  'export-fallback': 'exporter.js 在 file:// 兜底下载时临时创建并随后移除',
};

function read(file) { return fs.readFileSync(path.join(ROOT, file), 'utf8'); }

/* 去掉注释再扫描：否则"旧 #sel-text-layer 已移除"这类注释会被误判成引用 */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}


const html = read('index.html');
const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));

/* 收集 js/ 下所有静态字面量引用 */
const jsFiles = fs.readdirSync(path.join(ROOT, 'js')).filter(f => f.endsWith('.js'));
const refs = [];      // { file, id }
const created = new Set();   // 代码里动态创建的 id
const REF_RE = /(?:\$|getElementById)\(\s*['"]([a-zA-Z0-9_-]+)['"]\s*\)/g;
const CREATE_RE = /(?:\.id\s*=\s*['"]([a-zA-Z0-9_-]+)['"]|setAttribute\(\s*['"]id['"]\s*,\s*['"]([a-zA-Z0-9_-]+)['"])/g;

for (const f of jsFiles) {
  const src = stripComments(read(path.join('js', f)));
  let m;
  while ((m = REF_RE.exec(src))) refs.push({ file: f, id: m[1] });
  let c;
  while ((c = CREATE_RE.exec(src))) created.add(c[1] || c[2]);
}
/* 模板串里拼出来的 id（如 `p-${id}`）不算引用：上面正则只取纯字面量 */

/* ---------- 1. 所有引用必须存在（HTML 或 代码自建） ---------- */
const missing = [];
for (const r of refs) {
  if (htmlIds.has(r.id)) continue;
  if (created.has(r.id) || SELF_CREATED[r.id]) continue;
  missing.push(r.file + ' → ' + r.id);
}

ok(refs.length > 300, 'index.html + js/ 的 id 引用总量合理（实际 ' + refs.length + ' 处）');
ok(missing.length === 0, '所有 id 引用都存在：' + (missing.length ? '\n      ' + [...new Set(missing)].join('\n      ') : 'OK'));

/* ---------- 2. 白名单必须都是「代码真的创建了」或「HTML 真的存在」 ---------- */
const badAllow = [];
for (const id of Object.keys(SELF_CREATED)) {
  if (!created.has(id) && !htmlIds.has(id)) badAllow.push(id);
}
ok(badAllow.length === 0,
  'SELF_CREATED 白名单每项都确实由代码创建或 HTML 存在：' + (badAllow.length ? badAllow.join(', ') : 'OK'));

/* ---------- 3. 已清理的伪 id 不得回潮 ---------- */
const RETIRED = [
  'sel-text-layer', 'text-name', 'text-visible',
  'btn-text-new', 'btn-text-del', 'btn-text-up', 'btn-text-down',
];
const back = RETIRED.filter(id => refs.some(r => r.id === id));
ok(back.length === 0,
  '已删除的旧面板 id 未被重新引用：' + (back.length ? back.join(', ') : 'OK'));

/* ---------- 4. 新帮助/调度相关 id 若已接线则必须存在 ---------- */
['perf-hud', 'help-pop'].forEach(id => {
  const used = refs.some(r => r.id === id) || created.has(id);
  ok(!used || htmlIds.has(id) || created.has(id), 'id ' + id + ' 被引用时必须可解析');
});

/* ---------- 输出 ---------- */
if (fails.length) {
  console.error('\n[dom-id-contract] FAIL ' + fails.length + ' 项');
  process.exit(1);
}
console.log('[dom-id-contract] PASS ' + pass + ' 项 · 引用 ' + refs.length + ' 处 · HTML id ' + htmlIds.size + ' 个');
