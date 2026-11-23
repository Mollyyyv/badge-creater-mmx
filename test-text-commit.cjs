/*!
 * test-text-commit.cjs — 内容「草稿 → 提交」状态机（js/text-commit.js）无浏览器自测
 * 覆盖总册 §4.1 / 分册 02 §3：Enter 提交、组合态（IME）不提交、blur 仅在内容变化时提交、
 * 空内容提示、超长截断提示、提交后的可读提示文案。
 * 运行：node test-text-commit.cjs    （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs'), path = require('path');
global.window = { Badge: {} };
(0, eval)(fs.readFileSync(path.join(__dirname, 'js', 'text-commit.js'), 'utf8'));
const C = global.window.Badge.textCommit;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };
if (!C) { console.error('FAIL: NS.textCommit 未导出'); process.exit(1); }

/* ---------- 1. 草稿状态 ---------- */
let draft = C.create('t1', '原文');
ok(draft.id === 't1' && draft.content === '原文' && draft.dirty === false, 'create：id/内容/非脏');

draft = C.input(draft, '原文改');
ok(draft.content === '原文改' && draft.dirty === true, 'input：写入草稿并置脏（不提交）');

/* 组合态（IME 候选）期间 input 仍只写草稿，且标记 composing */
draft = C.compositionStart(draft);
ok(draft.composing === true, 'compositionStart：置组合态');
draft = C.input(draft, '原文改徽');
ok(draft.content === '原文改徽' && draft.composing === true, '组合态 input 只改草稿');
draft = C.compositionEnd(draft, '原文改徽章');
ok(draft.composing === false && draft.content === '原文改徽章', 'compositionEnd：合并组合结果、清组合态');

/* ---------- 2. 谁可以提交 ---------- */
ok(C.canCommit(draft, 'enter') === true, '普通态按 Enter → 可提交');
ok(C.canCommit(draft, 'button') === true, '点「应用」→ 可提交');
const composing = C.input(C.compositionStart(draft), '原文改徽章A');
ok(C.canCommit(composing, 'enter') === false, '组合态按 Enter → 不提交（不吞选词键）');
ok(C.canCommit(draft, 'blur') === true, 'blur 且内容有变 → 可提交');

const clean = C.create('t1', '原文');
ok(C.canCommit(clean, 'blur') === false, 'blur 但内容未变 → 不提交');
ok(C.canCommit(clean, 'enter') === false, '内容未变按 Enter → 不提交（避免无谓重烘）');

/* ---------- 3. 提交结果与提示 ---------- */
const r1 = C.commit(C.input(clean, '徽章文字'), { layoutMode: 'arc', fontSize: 64 });
ok(r1.ok === true, '合法内容 → 提交成功');
ok(r1.content === '徽章文字', '提交返回新内容');
ok(r1.message.indexOf('已应用') === 0, `提示以「已应用」开头（实际「${r1.message}」）`);
ok(r1.message.indexOf('4 字') >= 0, `提示含字数（实际「${r1.message}」）`);
ok(r1.message.indexOf('弧排') >= 0, `提示含布局（实际「${r1.message}」）`);
ok(r1.message.indexOf('64') >= 0, `提示含字号（实际「${r1.message}」）`);

const r2 = C.commit(C.create('t2', ''), { layoutMode: 'straight', fontSize: 32 });
ok(r2.ok === false && r2.message.indexOf('内容为空') >= 0, '空内容 → 拒绝提交并提示');

/* 超长：截断到 200 码点并提示 */
const long = '字'.repeat(260);
const r3 = C.commit(C.input(C.create('t3', ''), long), { layoutMode: 'arc', fontSize: 64 });
ok(Array.from(r3.content).length === 200, `超长内容截断到 200 码点（实际 ${Array.from(r3.content).length}）`);
ok(r3.message.indexOf('截断') >= 0, `提示含截断说明（实际「${r3.message.slice(0, 40)}…」）`);

/* 中文按码点计数（不按 UTF-16 长度） */
const r4 = C.commit(C.input(C.create('t4', ''), '徽章'), { layoutMode: 'arc', fontSize: 64 });
ok(r4.message.indexOf('2 字') >= 0, '中文按字符计数（「徽章」= 2 字）');

/* 布局名映射 */
ok(C.layoutName('arc') === '弧排' && C.layoutName('straight') === '直排' && C.layoutName('bezier') === '贝塞尔',
  'layoutName 三种布局');
ok(C.layoutName('???') === '弧排', 'layoutName 未知值回落「弧排」');

/* 自动修正项并入提示（最多 1 条） */
const withFix = C.commit(C.input(C.create('t5', ''), '很长的文字'), { layoutMode: 'arc', fontSize: 64 }, ['自动缩字号', '弧半径收窄']);
ok(withFix.message.indexOf('自动缩字号') >= 0, '提示包含第一条自动修正');
ok(withFix.message.indexOf('弧半径收窄') < 0, '提示只显示第一条修正');

/* 提交后草稿复位（不脏、清空） */
const done = C.afterCommit();
ok(done.dirty === false && done.content === '', 'afterCommit：草稿复位为空且非脏');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
