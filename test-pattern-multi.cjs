/*!
 * test-pattern-multi.cjs — 图案层多图案栈数据契约测试
 *
 * 守护：patternItems[] 唯一真源、handlers 齐全、旧单值字段已清除、
 *       渲染器 sprite 池 API、素材多选、逆序命中。
 * 运行：node test-pattern-multi.cjs（退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

let pass = 0, fail = 0;
const ok = (c, msg) => { if (c) pass++; else { fail++; console.error('  ✗', msg); } };

const main = read('js/main.js');
const renderer = read('js/renderer.js');
const lib = read('js/materials-library.js');
const stack = read('js/layer-stack.js');
const overlay = read('js/pattern-overlay.js');

/* ---------- 1. 状态真源 ---------- */
ok(/patternItems:\s*\[\]/.test(main), 'defaultState 含 patternItems: []');
ok(/activePatternId:\s*null/.test(main), 'defaultState 含 activePatternId: null');
ok(/MAX_PATTERNS\s*=\s*20/.test(main), 'MAX_PATTERNS = 20（Q1 拍板）');
ok(/function activePattern\(\)/.test(main), 'activePattern() helper 存在');

/* ---------- 2. 旧单值字段已清除（patternTransform/fill/region 等不再作为顶层 state 字段） ---------- */
ok(!/patternTransform:\s*\{/.test(main), '顶层 patternTransform 已移除（下沉到 item）');
ok(!/patternVisible:\s*true/.test(main), '顶层 patternVisible 已移除');
ok(!/^[ \t]*fill:\s*\{/.test(main), '顶层 fill 已移除');

/* ---------- 3. handlers 齐全 ---------- */
['onMovePatternTo', 'onSetPatternTop', 'onSetPatternBottom', 'onRemovePattern', 'onSelectPattern', 'onTogglePatternVisible'].forEach(h => {
  ok(new RegExp(h + '\\(').test(main), 'handler ' + h + ' 存在');
});
ok(/async function addPattern\(/.test(main), 'addPattern 存在（追加语义）');

/* ---------- 4. 渲染器 sprite 池 API ---------- */
['alignPatterns', 'setPatternItem', 'setTextRegionLut', 'setPatternVisible', 'capturePatternThumbnail'].forEach(fn => {
  ok(new RegExp('function ' + fn + '\\(').test(renderer) || new RegExp(fn + ',').test(renderer), 'renderer 提供 ' + fn);
});

/* ---------- 5. 逆序命中 ---------- */
ok(/function topPatternAt\(/.test(main), 'topPatternAt 逆序命中存在');
ok(/for \(let i = state\.patternItems\.length - 1; i >= 0; i--\)/.test(main), 'topPatternAt 顶→底逆序遍历');

/* ---------- 6. 素材多选 ---------- */
ok(/multiSelect:\s*false/.test(lib), '素材库 multiSelect 状态存在');
ok(/selected:\s*new Set\(\)/.test(lib), '素材库 selected Set 存在');
ok(/function importSelected\(/.test(lib), '素材库 importSelected 批量导入存在');

/* ---------- 7. 图案栈交互 ---------- */
ok(/function makePatternItemCard\(/.test(stack), 'layer-stack 图案栈卡片存在');
ok(/function bindPatternDragTarget\(/.test(stack), 'layer-stack 图案拖拽排序存在');

/* ---------- 8. 虚线选中框 ---------- */
ok(/function sync\(\)/.test(overlay) && /pattern-sel-box/.test(overlay), 'pattern-overlay 虚线框存在');
/* Q4/Q6/Q6b 拍板：只保留旋转柄（不做 8 手柄），柄随框转、增量不跳角 */
ok(/pattern-rot-hit/.test(overlay) && /onSetPatternTransform/.test(overlay), 'pattern-overlay 旋转柄存在（Q4/Q6b）');
ok(/rotationFromDrag/.test(overlay), 'pattern-overlay 旋转复用增量算法（不跳角）');
ok(/onSetPatternTransform\(id, patch, opts\)/.test(main), 'main.js 提供 onSetPatternTransform 旋转写回');
ok(/pattern-overlay\.js/.test(read('index.html')), 'index.html 引入 pattern-overlay.js');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
