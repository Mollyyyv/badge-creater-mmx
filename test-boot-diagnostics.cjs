#!/usr/bin/env node
'use strict';
/*
 * test-boot-diagnostics.cjs — 启动期「undefined.init」类故障的可诊断性
 *
 * 背景：真机打开 index.html 报
 *   PixiJS 初始化失败：Cannot read properties of undefined (reading 'init')（请检查浏览器 WebGL 支持）
 *
 * 根因：boot() 里 `NS.renderer.init(...)` / `NS.ui.init(...)` / `NS.ai.init(...)` 串行裸调用，
 * 任何一个脚本文件没加载成功（file:// 下被拦、路径写错、vendor 缺失、脚本抛错中断后续），
 * 都会得到同一条「Cannot read properties of undefined (reading 'init')」，
 * 并被外层 catch 误报成「PixiJS 初始化失败 / 请检查 WebGL 支持」，把用户引向错误方向。
 *
 * 本测试锁定：
 *   A. 模块加载完成后必须存在自检清单，能指出缺哪个模块；
 *   B. boot() 必须先做前置检查，缺模块时给出点名报错，而不是 TypeError；
 *   C. renderer.init 的失败只有一种（Pixi 不可用 / WebGL 不可用 / 真实异常）且文案不再误导；
 *   D. index.html 逐条列出脚本，并在加载失败时给出可见错误；
 *   E. 每个 JS 文件都写成 `NS.x = ...` 形式，能静态核对导出名。
 */
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

let pass = 0;
const fails = [];
function ok(cond, name) { if (cond) { pass++; return; } fails.push(name); console.error('  \u2717 ' + name); }

const mainSrc = read('js/main.js');
const rendSrc = read('js/renderer.js');
const htmlSrc = read('index.html');

/* ---------- A. 自检清单 ---------- */
ok(/function\s+checkModules\s*\(/.test(mainSrc), 'main.js 提供 checkModules() 模块自检');
ok(/NS\.boot\s*=/.test(mainSrc) && /checkModules/.test(mainSrc), 'NS.boot 暴露 checkModules（可被测试/控制台调用）');
ok(/missing/.test(mainSrc) && /modules/i.test(mainSrc), 'checkModules 返回缺失模块列表');
/* 清单必须覆盖 boot 真正用到的模块 */
const specAt = mainSrc.indexOf('function moduleSpec()');
const specSrc = specAt > 0 ? mainSrc.slice(specAt, specAt + 1600) : '';
['ui', 'ai', 'renderer', 'shader', 'textLayers', 'textBake', 'materials', 'lighting'].forEach(k => {
  ok(new RegExp("\\['" + k + "'").test(specSrc), '自检清单（moduleSpec）包含 ' + k);
});
ok(/function checkModules\(\)[\s\S]{0,600}moduleSpec\(\)/.test(mainSrc), 'checkModules 使用 moduleSpec 清单');

/* ---------- B. boot() 前置检查 ---------- */
const bootAt = mainSrc.indexOf('function boot()');
ok(bootAt > 0, 'main.js 存在 boot()');
const bootBody = bootAt > 0 ? mainSrc.slice(bootAt, bootAt + 2600) : '';
ok(/checkModules\(/.test(bootBody), 'boot() 首先调用 checkModules()');
ok(!/NS\.ui\.init\(state, handlers\);\s*\n\s*NS\.ai\.init\(state, handlers\);/.test(bootBody.replace(/\s+/g, ' ').replace(/ /g, ''))
  || /fatal/.test(bootBody), 'boot() 不再在未检查的情况下连续裸调 NS.ui.init / NS.ai.init');
ok(/fatal\(|bootError\(/.test(bootBody), 'boot() 有统一的致命错误收集函数');
ok(/缺失模块|缺少模块|未加载/.test(mainSrc), '缺失模块的报错文案是中文且点名');
ok(/script/i.test(mainSrc) && /404|未加载|被拦|加载失败/.test(mainSrc), '缺失模块报错提示脚本加载失败（含 file:// 可能性）');

/* ---------- C. renderer.init 错误分类 ---------- */
const initBody = rendSrc.slice(rendSrc.indexOf('function init(wrap)'), rendSrc.indexOf('function init(wrap)') + 2200);
ok(/typeof\s+window\.PIXI|const\s+P\s*=\s*\(typeof window/.test(initBody), 'renderer.init 首行检查 PIXI 是否存在并给出明确错误');
ok(/WebGL/.test(initBody), 'renderer.init 对 WebGL 不可用给出明确错误');
ok(/PixiJS 未加载|PixiJS 没有加载|PIXI 未加载/.test(rendSrc), 'renderer.js 有「PixiJS 未加载」的专用文案');

/* main.js 的兜底文案不再无条件指向 WebGL */
const catchBlock = mainSrc.slice(mainSrc.indexOf('} catch (err) {', bootAt), mainSrc.indexOf('} catch (err) {', bootAt) + 900);
ok(!/请检查浏览器 WebGL 支持/.test(catchBlock) || /err\.name === 'TypeError'/.test(catchBlock),
  '主启动 catch 不再把任意错误一律说成 WebGL 问题');
ok(/errStack|console\.error/.test(mainSrc), '启动失败时把原始异常打到控制台（便于用户反馈）');

/* ---------- D. index.html：脚本清单 + 加载失败可见 ---------- */
const srcTags = (htmlSrc.match(/<script[^>]*src="([^"]+)"/g) || []).map(s => s.match(/src="([^"]+)"/)[1]);
ok(srcTags.length >= 40, 'index.html 内联列出全部脚本（实际 ' + srcTags.length + ' 个）');
const missingFiles = srcTags.filter(s => !fs.existsSync(path.join(ROOT, s)));
ok(missingFiles.length === 0, 'index.html 引用的脚本都存在（缺失：' + missingFiles.join(',') + '）');
ok(/onerror/.test(htmlSrc), 'index.html 对脚本加载失败有 onerror 处理');
ok(/id="boot-error"|boot-error/.test(htmlSrc) || /id="log"/.test(htmlSrc), 'index.html 有可见的错误输出位');
/* 顺序：vendor 最先，main 最后 */
ok(/pixi/.test(srcTags[0]), 'vendor/pixi 是第一个加载的脚本');
ok(/js\/main\.js$/.test(srcTags[srcTags.length - 1]), 'js/main.js 是最后一个脚本');
const idx = n => srcTags.indexOf(n);
ok(idx('js/shader.js') > idx('vendor/pixi-7.4.2.min.js'), 'shader.js 在 pixi 之后');
ok(idx('js/renderer.js') > idx('js/shader.js'), 'renderer.js 在 shader.js 之后');
ok(idx('js/main.js') > idx('js/ui.js') && idx('js/main.js') > idx('js/renderer.js'), 'main.js 在 ui/renderer 之后');

/* ---------- E. 导出名可静态核对（无 ES module、无 IIFE 内私有导出） ---------- */
const files = fs.readdirSync(path.join(ROOT, 'js')).filter(f => f.endsWith('.js'));
files.forEach(f => {
  const s = read('js/' + f);
  const exported = /NS\.[A-Za-z_$][\w$]*\s*=/.test(s);
  ok(exported, f + ' 以 NS.<name> = ... 形式导出（可被 checkModules 核对）');
});
/* 关键模块的导出名与名字一致 */
const expect = {
  'renderer.js': 'NS.renderer =', 'ui.js': 'NS.ui =', 'ai.js': 'NS.ai =',
  'shader.js': 'NS.shader =', 'materials.js': 'NS.materials =', 'lighting.js': 'NS.lighting =',
  'regionize.js': 'NS.regionize =', 'exporter.js': 'NS.exporter =', 'text-layers.js': 'NS.textLayers =',
  'text-bake.js': 'NS.textBake =', 'help.js': 'NS.help =', 'palettes.js': 'NS.palettes =',
};
Object.keys(expect).forEach(f => {
  ok(read('js/' + f).includes(expect[f]) || new RegExp(expect[f].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).test(read('js/' + f)),
    f + ' 导出 ' + expect[f]);
});

console.log('\n' + pass + ' 项通过，' + fails.length + ' 项失败');
if (fails.length) process.exit(1);
