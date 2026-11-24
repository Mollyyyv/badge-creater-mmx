/*!
 * text-commit.js — 文本内容「草稿 → 提交」状态机（纯函数，无 DOM，可 Node 自测）
 * 设计依据：总册 §4.1、分册 02 §3。
 * 职责：把「输入中 / 输入法组合中 / 何时可以提交 / 提交后的提示文案」这些容易写错的状态，
 *       从 ui.js 的事件回调里抽出来，保证 IME 不会误提交、blur 不会白重烘。
 *
 * 草稿字段：
 *   { id, content, base, dirty, composing }
 *   content  = 当前输入框里的值（草稿）
 *   base     = 上一次已生效的值（判断 dirty / 是否需要提交）
 *   composing= 是否处于输入法组合态（组合中按 Enter 不提交）
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  const FALLBACK_MAX = 200;
  function contentMax() {
    const n = NS.textLayers && NS.textLayers.CONTENT_MAX;
    return typeof n === 'number' ? n : FALLBACK_MAX;
  }

  const str = v => String(v == null ? '' : v);

  /* 新建草稿：以当前已生效内容作为 base */
  function create(id, content) {
    const c = str(content);
    return { id: id || null, content: c, base: c, dirty: false, composing: false };
  }

  /* 普通输入（textarea/input 的 input 事件） */
  function input(draft, value) {
    const d = draft || create(null, '');
    const c = str(value);
    return { id: d.id, content: c, base: d.base, dirty: c !== d.base, composing: !!d.composing };
  }

  /* 输入法组合开始：组合期间只改草稿，不提交 */
  function compositionStart(draft) {
    const d = draft || create(null, '');
    return { id: d.id, content: d.content, base: d.base, dirty: d.dirty, composing: true };
  }

  /* 输入法组合结束：把最终文本并入草稿，清组合态（不自动提交） */
  function compositionEnd(draft, finalText) {
    const d = draft || create(null, '');
    const c = str(finalText == null ? d.content : finalText);
    return { id: d.id, content: c, base: d.base, dirty: c !== d.base, composing: false };
  }

  /**
   * 是否可以提交。
   * @param trigger 'enter' | 'button' | 'blur'
   * 规则：组合态下 Enter 一律不提交（否则会吞掉输入法的选词确认键）；
   *       内容与 base 相同则不必提交（避免每次失焦都重烘一层）。
   */
  function canCommit(draft, trigger) {
    if (!draft) return false;
    if (draft.composing && trigger === 'enter') return false;
    return draft.content !== draft.base;
  }

  const LAYOUT_NAMES = { arc: '弧排', straight: '直排', bezier: '贝塞尔', archUp: '上弯', archDown: '下弯' };
  function layoutName(m) { return LAYOUT_NAMES[m] || LAYOUT_NAMES.arc; }

  /* 提示里的内容预览：前 12 个字符，过长加省略号 */
  function preview(text) {
    const chars = Array.from(str(text));
    return chars.length <= 12 ? chars.join('') : chars.slice(0, 12).join('') + '…';
  }

  /**
   * 提交：校验 → 截断 → 生成可读提示。
   * @param draft 草稿
   * @param meta  { layoutMode, fontSize }（仅用于提示文案）
   * @param fixes 自动适配的修正项数组（只展示第一条，避免提示过长）
   * @returns { ok, content, truncated, message }
   */
  function commit(draft, meta, fixes) {
    const m = meta || {};
    const chars = Array.from(str(draft && draft.content));
    if (chars.length === 0) {
      return { ok: false, content: '', truncated: false, message: '内容为空，未生成文字（输入后按 Enter 应用）' };
    }
    const max = contentMax();
    const truncated = chars.length > max;
    const content = truncated ? chars.slice(0, max).join('') : chars.join('');
    const applied = Array.from(content).length;

    let message = '已应用：「' + preview(content) + '」· ' + applied + ' 字 · '
      + layoutName(m.layoutMode) + ' · 字号 ' + Math.round(m.fontSize || 0) + 'px';
    if (truncated) message += ' · ⚠ 内容超 ' + max + ' 字已截断';
    if (fixes && fixes.length) message += ' · ⚠ ' + fixes[0];

    return { ok: true, content, truncated, message };
  }

  /* 提交后复位草稿（保持空白、非脏、非组合） */
  function afterCommit(id) {
    return create(id || null, '');
  }

  NS.textCommit = {
    create, input, compositionStart, compositionEnd, canCommit, commit, afterCommit,
    layoutName, preview, contentMax,
  };
})();
