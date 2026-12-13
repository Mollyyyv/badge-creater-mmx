#!/usr/bin/env node
'use strict';
/*
 * test-thumb-drag-freeze.cjs — 缩略图在拖拽期必须冻结（P0-3 核心验收）
 *
 * 背景（01-stall-diagnosis R-B/R-C）：
 *   原实现每次缩略图缓存失配都会同步调用 frameDataUrl → 离屏渲染（全画布读回 + 2 次渲染）
 *   → 文本层还会触发强制重烘 + 1024²/2048² 重合成。一次拖拽每秒触发 60 次。
 *
 * 断言（静态契约 + 结构契约）：
 *   T1 layer-stack.syncFromState 不再直接调 frameDataUrl（只打 thumbPending 标记）
 *   T2 生成在 flushThumbs 里，且 flushThumbs 在 scheduler.busy 时直接返回
 *   T3 renderNow 默认 buildThumbs=false（PANEL 阶段只查缓存，miss 画占位）
 *   T4 layer-thumb 的补烘走 NS.rebake 排队，不再同步 onSyncBoxBake
 *   T5 renderer 提供 lastFrameCanvas / beginThumbBatch，且 isolateLayer 期间快照作废
 *   T6 main 的箱拖拽 begin/endBusy 成对出现
 *
 * 用法：node test-thumb-drag-freeze.cjs
 */
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;

let pass = 0;
const fails = [];
function ok(cond, name) {
  if (cond) { pass++; return; }
  fails.push(name);
  console.log('  X ' + name);
}
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');

const ls = strip(read('js/layer-stack.js'));
const lt = strip(read('js/layer-thumb.js'));
const rd = strip(read('js/renderer.js'));
const mn = strip(read('js/main.js'));

/* ---------- T1 syncFromState 不生成缩略图 ---------- */
const syncBody = (ls.match(/function syncFromState\(st\) \{[\s\S]*?\n  \}/) || [])[0] || '';
ok(syncBody.length > 100, 'T0 找到 syncFromState');
ok(!/frameDataUrl|thumbOf\(/.test(syncBody), 'T1 syncFromState 不再直接生成缩略图');
ok(/thumbPending\s*=\s*true/.test(syncBody), 'T1b syncFromState 只打 thumbPending 标记');

/* ---------- T2 flushThumbs 受 busy 保护 ---------- */
const flushBody = (ls.match(/function flushThumbs\(\) \{[\s\S]*?\n  \}/) || [])[0] || '';
ok(/scheduler\.busy/.test(flushBody), 'T2a flushThumbs 检查 scheduler.busy');
ok(/buildThumbs:\s*true/.test(flushBody), 'T2b flushThumbs 才允许 buildThumbs');
ok(ls.indexOf('function flushThumbs') > ls.indexOf('function syncFromState'),
  'T2c flushThumbs 是独立入口（不再是 sync 的内联副作用）');

/* ---------- T3 renderNow 默认不生成 ---------- */
ok(/function renderNow\(opts\)/.test(ls), 'T3a renderNow 接受 opts');
ok(/const allowBuild = !!\(opts && opts\.buildThumbs\)/.test(ls), 'T3b 默认 buildThumbs 为假');
ok(/renderNow\(\{ buildThumbs: false \}\)|renderNow\(\)/.test(ls), 'T3c 常规重绘不生成缩略图');

/* ---------- T4 补烘改为排队 ---------- */
ok(/NS\.rebake\.schedule|onSyncBoxBake\(l\.id, b\.id\)/.test(lt), 'T4a layer-thumb 通过 onSyncBoxBake 排队');
const onSync = (mn.match(/function syncBoxBake\(layerId, boxId\) \{[\s\S]*?\n  \}/) || [])[0] || '';
ok(/NS\.rebake\.schedule/.test(onSync), 'T4b main.syncBoxBake 改为 NS.rebake.schedule');
ok(!/refreshBox\(/.test(onSync), 'T4c main.syncBoxBake 不再同步调用 refreshBox');

/* ---------- T5 快照机制 ---------- */
ok(/function lastFrameCanvas\(\)/.test(rd), 'T5a renderer 提供 lastFrameCanvas');
ok(/function takeSnapshot\(\)/.test(rd), 'T5b renderer 有帧末快照实现');
const iso = (rd.match(/function isolateLayer\(kind, opts\) \{[\s\S]*?\n  \}/) || [])[0] || '';
ok(/beginIsolate\(\)/.test(iso), 'T5c isolateLayer 进入时作废快照');
ok(/endIsolate\(\)/.test(iso), 'T5d isolateLayer 的 restore 恢复快照状态');
ok(/lastFrameCanvas,/.test(rd) || /lastFrameCanvas\b/.test(rd.split('NS.renderer =')[1] || ''),
  'T5e lastFrameCanvas 已导出');
ok(/get useSnapshot\(\)/.test(lt) && /set useSnapshot\(v\)/.test(lt), 'T5f 提供 useSnapshot 回滚开关');

/* ---------- T6 busy 成对 ---------- */
ok(/NS\.scheduler\.beginBusy\(\)/.test(mn), 'T6a 文本框拖拽开始时 beginBusy');
ok(/NS\.scheduler\.endBusy\(\)/.test(mn), 'T6b 文本框拖拽结束时 endBusy');

/* ---------- T7 调度器接线 ---------- */
ok(/STAGE\.THUMB,\s*syncThumbStage/.test(mn), 'T7a THUMB 阶段注册了 syncThumbStage');
ok(/STAGE\.REBAKE,\s*syncRebakeStage/.test(mn), 'T7b REBAKE 阶段注册了 syncRebakeStage');
const thumbStage = (mn.match(/function syncThumbStage\(\) \{[\s\S]*?\n  \}/) || [])[0] || '';
ok(/scheduler\.busy/.test(thumbStage), 'T7c syncThumbStage 自身也挡 busy（双保险）');

/* ---------- 输出 ---------- */
if (fails.length) {
  console.log('[thumb-drag-freeze] FAIL ' + fails.length + ' 项');
  process.exit(1);
}
console.log('[thumb-drag-freeze] PASS ' + pass + ' 项');
