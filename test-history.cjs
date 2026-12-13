/*!
 * test-history.cjs — 全局撤销/重做（js/history.js）无浏览器自测
 * 覆盖：begin/commit/cancel、no-op、undo/redo、redo 清空、limit、merge、嵌套、maxBytes。
 * 运行：node test-history.cjs    （退出码 0 = 全绿）
 */
'use strict';
const fs = require('fs'), path = require('path');
global.window = { Badge: {} };
(0, eval)(fs.readFileSync(path.join(__dirname, 'js', 'history.js'), 'utf8'));
const H = global.window.Badge.history;
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };
if (!H) { console.error('FAIL: NS.history 未导出'); process.exit(1); }

function make(limit, maxBytes) {
  const state = { n: 0, text: '' };
  const h = H.create({
    limit: limit || 30,
    maxBytes: maxBytes || 4 * 1024 * 1024,
    capture: () => JSON.parse(JSON.stringify(state)),
    restore: s => { state.n = s.n; state.text = s.text; },
    equal: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  });
  return { h, state };
}

/* ---------- 1. 基本 undo/redo ---------- */
let { h, state } = make();
h.begin('加一');
state.n = 1;
h.commit();
ok(h.canUndo() === true && h.canRedo() === false, 'commit 后可撤销、不可重做');
h.undo();
ok(state.n === 0, 'undo 回到 before');
ok(h.canRedo() === true, 'undo 后可重做');
h.redo();
ok(state.n === 1, 'redo 回到 after');

/* ---------- 2. no-op 不入栈 ---------- */
h.begin('无变化');
h.commit();
ok(h.canUndo() === true && h.size() === 1, 'no-op 不新增 entry');

/* ---------- 3. redo 被新编辑清空 ---------- */
h.undo();
h.begin('新分支');
state.n = 9;
h.commit();
ok(h.canRedo() === false, '新编辑清空 redo');
ok(h.size() === 1, '分支后只保留新 entry');

/* ---------- 4. cancel 恢复 before ---------- */
h.begin('取消');
state.n = 42;
h.cancel();
ok(state.n === 9, 'cancel 恢复 before（9）');
ok(h.size() === 1, 'cancel 不入栈');

/* ---------- 5. 嵌套 begin 只在最外层提交 ---------- */
h.begin('外');
h.begin('内');
state.n = 10;
h.commit();
ok(h.size() === 1, '内层 commit 不提交');
h.commit();
ok(h.size() === 2, '外层 commit 提交为 1 步');
h.undo();
ok(state.n === 9, '撤销外层回到 9');

/* ---------- 6. limit 淘汰最旧 ---------- */
({ h, state } = make(3));
for (let i = 1; i <= 5; i++) { h.begin('n' + i); state.n = i; h.commit(); }
ok(h.size() === 3, 'limit=3 只保留 3 步');
let u = 0; while (h.undo()) u++;
ok(u === 3 && state.n === 2, `连续撤销 3 步到 n=2（实际 n=${state.n}）`);

/* ---------- 6b. 30 步往返（P0 退出标准） ---------- */
({ h, state } = make(30));
for (let i = 1; i <= 35; i++) { h.begin('s' + i); state.n = i; h.commit(); }
ok(h.size() === 30, '35 次操作后只保留 30 步');
let u30 = 0; while (h.undo()) u30++;
ok(u30 === 30 && state.n === 5, `30 次撤销回到 n=5（实际 n=${state.n}）`);
let r30 = 0; while (h.redo()) r30++;
ok(r30 === 30 && state.n === 35, `30 次重做回到 n=35（实际 n=${state.n}）`);

/* ---------- 7. merge 同标签 600ms 内合并 ---------- */
({ h, state } = make());
h.begin('改字号'); state.n = 10; h.commit({ merge: true });
h.begin('改字号'); state.n = 20; h.commit({ merge: true });
ok(h.size() === 1, '同标签 merge 合并为 1 步');
h.undo();
ok(state.n === 0, '撤销合并步回到初始');
h.redo();
ok(state.n === 20, '重做合并步到最终值');

/* 不同标签不合并 */
h.begin('改材质'); state.n = 30; h.commit({ merge: true });
ok(h.size() === 2, '不同标签不合并');

/* ---------- 8. maxBytes 淘汰 ---------- */
({ h, state } = make(30, 200));
for (let i = 1; i <= 10; i++) {
  h.begin('长文本' + i);
  state.n = i; state.text = 'x'.repeat(80);
  h.commit();
}
ok(h.size() < 10, `maxBytes 触发淘汰（实际 ${h.size()} 步）`);
ok(h.canUndo() === true, '淘汰后仍可撤销');

/* ---------- 9. undo 前自动 commit pending ---------- */
({ h, state } = make());
h.begin('进行中');
state.n = 5;
h.undo();
ok(state.n === 5 && h.size() === 1, 'undo 前先提交 pending');

/* ---------- 10. 空栈安全 ---------- */
const z = make();
ok(z.h.undo() === false, '空栈 undo 返回 false');
ok(z.h.redo() === false, '空栈 redo 返回 false');

/* ---------- 11. record：调用方持有 before（预览先写模型、提交才入栈） ---------- */
({ h, state } = make());
const before = JSON.parse(JSON.stringify(state));
state.n = 7;                       // 模拟预览已写模型
h.record('改文字', before);
ok(h.size() === 1 && h.canUndo() === true, 'record 直接入栈');
h.undo();
ok(state.n === 0, 'record 撤销回到 before');
ok(h.record('无变化', JSON.parse(JSON.stringify(state))) === false, 'record no-op 不入栈');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
