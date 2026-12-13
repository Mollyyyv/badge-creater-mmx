#!/usr/bin/env node
'use strict';
/*
 * test-text-material-sync-removed.cjs — 「同层 / 全部」材质同步按钮必须彻底移除
 *
 * 用户要求：文本框属性里材质后面的「同层」「全部」两个按钮删掉。
 *
 * 只删 <button> 不够 —— 背后有一条「框 → 同层/全部」的模型函数链，
 * 不清理会留下三处死代码（UI 监听、main 回调、main 模型函数），
 * 后人看到会以为功能还在。本测试锁住**全链路 0 残留**。
 *
 * 能力说明（不是回归）：删除后「选中多个框 → 改材质」仍然一次生效，
 * 走的是 js/main.js#applyTextMaterialId 的多选分支，与本功能无关。
 *
 * 运行：node test-text-material-sync-removed.cjs
 */
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

let pass = 0;
const fails = [];
function ok(cond, name) { if (cond) { pass++; return; } fails.push(name); console.error('  \u2717 ' + name); }

const html = read('index.html');
const ui = read('js/ui.js');
const main = read('js/main.js');

/* ---------- ①② DOM ---------- */
ok(!/id="btn-text-mat-layer"/.test(html), 'index.html 不含 #btn-text-mat-layer');
ok(!/id="btn-text-mat-all"/.test(html), 'index.html 不含 #btn-text-mat-all');
ok(!/>同层</.test(html), 'index.html 不含「同层」按钮文案');
ok(!/>全部</.test(html), 'index.html 不含「全部」按钮文案');

/* ---------- ③④ 监听 ---------- */
ok(!/btn-text-mat-layer/.test(ui), 'js/ui.js 不再引用 btn-text-mat-layer');
ok(!/btn-text-mat-all/.test(ui), 'js/ui.js 不再引用 btn-text-mat-all');
ok(!/onSyncTextMaterial/.test(ui), 'js/ui.js 不再调用 onSyncTextMaterial');

/* ---------- ⑤⑥⑦ main 回调与模型 ---------- */
ok(!/onSyncTextMaterial/.test(main), 'js/main.js 不再有 onSyncTextMaterial 回调');
ok(!/function\s+syncTextMaterialModel/.test(main), 'js/main.js 不再有 syncTextMaterialModel');
ok(!/function\s+syncTextMaterial\b/.test(main), 'js/main.js 不再有 syncTextMaterial');

/* ---------- 全库 0 残留（排除测试自身与本文件） ---------- */
{
  const files = ['index.html', 'js/ui.js', 'js/main.js'];
  let hits = 0;
  for (const f of files) {
    const s = read(f);
    hits += (s.match(/SyncTextMaterial/g) || []).length;
  }
  ok(hits === 0, `全库 SyncTextMaterial 命中 0（实际 ${hits}）`);
}

/* ---------- 反向保护：多选批量改材质必须仍然可用 ---------- */
ok(/function applyTextMaterialId\(/.test(main), 'applyTextMaterialId 仍存在（多选批量的替代路径）');
ok(/selIds\.length > 1/.test(main), 'applyTextMaterialId 保留多选分支（一次改多个框）');
ok(/function setTextMaterialId/.test(read('js/text-layers.js')), 'NS.textLayers.setTextMaterialId 唯一写入口仍在');

/* ---------- 材质下拉仍有「无材质（纯色）」选项 ----------
 * 注意：「跟随全局（inherit）」在图案层/批量下拉里仍合法存在，
 * 这里只校验**文字材质下拉**（sel-text-material）不再添加 inherit 项。 */
{
  const i = ui.indexOf("$('sel-text-material')");
  const seg = i >= 0 ? ui.slice(i, i + 900) : '';
  ok(!/inherit/i.test(seg), '文字材质下拉不再添加「跟随全局」项（v2 已与图案层解耦）');
}
ok(/无材质（纯色）/.test(ui), '文字材质下拉有「无材质（纯色）」选项');

console.log('\n' + pass + ' 项通过，' + fails.length + ' 项失败');
if (fails.length) process.exit(1);
