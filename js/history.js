/*!
 * history.js — 全局撤销/重做（快照事务）
 * 纯逻辑：capture/restore/equal 由调用方注入，本模块不依赖 DOM / state。
 * 约束：limit 步、maxBytes 上限、同标签 600ms 合并、pending 时 undo 先提交。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};
  const MERGE_MS = 600;

  function create(opts) {
    opts = opts || {};
    const limit = Math.max(1, opts.limit || 30);
    const maxBytes = Math.max(1024, opts.maxBytes || (4 * 1024 * 1024));
    const capture = opts.capture || (() => ({}));
    const restore = opts.restore || (() => {});
    const equal = opts.equal || ((a, b) => JSON.stringify(a) === JSON.stringify(b));

    let undoStack = [];
    let redoStack = [];
    let pending = null;     // { label, before }
    let depth = 0;
    let seq = 0;

    function bytesOf(entry) {
      try { return JSON.stringify(entry).length; } catch (e) { return 0; }
    }

    function trim() {
      while (undoStack.length > limit) undoStack.shift();
      let total = 0;
      for (const e of undoStack) total += bytesOf(e);
      while (undoStack.length > 1 && total > maxBytes) {
        total -= bytesOf(undoStack.shift());
      }
    }

    function begin(label) {
      if (pending) { depth++; return; }
      pending = { label: String(label || '操作'), before: capture() };
      depth = 1;
    }

    function commit(o) {
      if (!pending) return false;
      if (depth > 1) { depth--; return false; }
      const label = pending.label;
      const before = pending.before;
      pending = null;
      depth = 0;
      const after = capture();
      if (equal(before, after)) return false;

      const now = Date.now();
      const top = undoStack[undoStack.length - 1];
      if (o && o.merge && top && top.label === label && now - top.t < MERGE_MS) {
        top.after = after;
        top.t = now;
        redoStack = [];
        trim();
        return true;
      }

      undoStack.push({ id: ++seq, label, t: now, before, after });
      redoStack = [];
      trim();
      return true;
    }

    function cancel() {
      if (!pending) return false;
      const before = pending.before;
      pending = null;
      depth = 0;
      try { restore(before); } catch (e) { /* 恢复失败不阻塞 */ }
      return true;
    }

    /* 直接用调用方持有的 before 快照入栈（用于「预览已写模型、提交才入历史」的编辑会话）。
     * 与 begin/commit 的区别：不在调用时 capture 之前的状态，避免 before==after 而丢步。 */
    function record(label, before) {
      const after = capture();
      if (equal(before, after)) return false;
      undoStack.push({ id: ++seq, label: String(label || '操作'), t: Date.now(), before, after });
      redoStack = [];
      trim();
      return true;
    }

    function undo() {
      if (pending) { commit(); return false; }   // 先落盘，不连撤半截事务
      const entry = undoStack.pop();
      if (!entry) return false;
      try { restore(entry.before); } catch (e) { undoStack.push(entry); return false; }
      redoStack.push(entry);
      return true;
    }

    function redo() {
      if (pending) commit();
      const entry = redoStack.pop();
      if (!entry) return false;
      try { restore(entry.after); } catch (e) { redoStack.push(entry); return false; }
      undoStack.push(entry);
      return true;
    }

    function clear() {
      undoStack = []; redoStack = []; pending = null; depth = 0;
    }

    return {
      begin, commit, cancel, undo, redo, clear, record,
      canUndo: () => undoStack.length > 0,
      canRedo: () => redoStack.length > 0,
      size: () => undoStack.length,
      pending: () => !!pending,
      peek: () => undoStack[undoStack.length - 1] || null,
      _stacks: () => ({ undo: undoStack.length, redo: redoStack.length }),
    };
  }

  NS.history = { create };
})();
