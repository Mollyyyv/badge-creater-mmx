/*!
 * help.js — 每个参数模块的「!」帮助提示
 *
 * 内容唯一真源在 js/help-content.js（12 模块 × 作用 / 参数 / 交互 / 误用）。
 * 本文件只负责渲染与交互，不含任何文案。
 *
 * 交互契约（2026-12-07 重做）：
 *   · 悬停：pointerenter 起 250ms 定时器；pointerleave 取消。指针移入弹层保持展开，
 *     离开弹层 600ms 后关闭（否则长文案无法用鼠标滚读）。
 *   · 点击：立即打开；再次点击同一按钮关闭；aria-expanded 同步。
 *   · 键盘：focusin 打开、Esc 关闭并把焦点还给按钮；弹层可聚焦滚动。
 *   · 触摸设备（hover:none）：只用点击。
 *   · 定位：优先按钮右侧，越界翻到左侧；弹层高于视口 70% 时改为居中抽屉并内部滚动。
 *   · 内容渲染：textContent 逐段赋值（不用 innerHTML），弹层 DOM 只创建一次。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  const HOVER_DELAY_MS = 250;
  const LEAVE_GRACE_MS = 600;

  let popover = null;
  let currentBtn = null;
  let hoverTimer = 0;
  let closeTimer = 0;

  const SECTIONS = [
    ['what', '作用'],
    ['params', '参数'],
    ['how', '交互'],
    ['mis', '误用'],
  ];

  /* ---------------- DOM ---------------- */

  function buildPopover() {
    if (popover) return popover;
    popover = document.createElement('div');
    popover.className = 'help-pop';
    popover.setAttribute('role', 'dialog');
    popover.setAttribute('aria-label', '模块说明');
    popover.setAttribute('tabindex', '-1');
    const title = document.createElement('div');
    title.className = 'help-pop-title';
    const body = document.createElement('div');
    body.className = 'help-pop-body';
    const rows = SECTIONS.map(([key, label]) => {
      const sec = document.createElement('div');
      sec.className = 'help-pop-sec';
      sec.dataset.sec = key;
      const b = document.createElement('b');
      b.textContent = label;
      const span = document.createElement('span');
      sec.appendChild(b);
      sec.appendChild(span);
      body.appendChild(sec);
      return { key, sec, span };
    });
    popover.appendChild(title);
    popover.appendChild(body);
    popover._parts = { title, rows };
    document.body.appendChild(popover);

    /* 指针在弹层内不关闭（离开按钮到移入弹层之间的间隙由 LEAVE_GRACE 覆盖） */
    popover.addEventListener('pointerenter', () => clearTimeout(closeTimer));
    popover.addEventListener('pointerleave', () => scheduleClose());
    return popover;
  }

  /* ---------------- 打开 / 关闭 ---------------- */

  function dataOf(btn) {
    const id = btn && btn.dataset ? btn.dataset.help : '';
    const HC = NS.helpContent;
    if (!HC) return null;
    return HC.get(id) || null;
  }

  function open(btn, mode) {
    const h = dataOf(btn);
    if (!h) {
      /* 缺数据不应该发生（test-help-coverage 会在 CI 拦住），但仍给出可读提示 */
      if (window.console) console.warn('[帮助] 缺少模块数据：', btn && btn.dataset && btn.dataset.help);
      return false;
    }
    clearTimeout(hoverTimer);
    clearTimeout(closeTimer);
    buildPopover();
    if (currentBtn && currentBtn !== btn) setExpanded(currentBtn, false);
    currentBtn = btn;
    setExpanded(btn, true);
    popover.setAttribute('role', mode === 'hover' ? 'tooltip' : 'dialog');

    const parts = popover._parts;
    parts.title.textContent = h.title;
    for (const row of parts.rows) {
      const text = String(h[row.key] == null ? '' : h[row.key]);
      row.span.textContent = text;
      /* 参数段与交互段是多条并列项（用换行分隔），保持为可读的多行文本 */
      row.span.style.whiteSpace = 'pre-wrap';
    }
    popover.classList.add('show');
    /* 先显示再量尺寸，否则 offsetWidth/Height 为 0 会算错位置 */
    position(btn);
    return true;
  }

  function close() {
    clearTimeout(hoverTimer);
    clearTimeout(closeTimer);
    if (!popover) return;
    popover.classList.remove('show', 'center');
    if (currentBtn) setExpanded(currentBtn, false);
    currentBtn = null;
  }

  function scheduleClose() {
    clearTimeout(closeTimer);
    closeTimer = setTimeout(() => {
      /* 指针已经移回按钮或弹层则不关 */
      if (currentBtn && currentBtn.matches(':hover')) return;
      if (popover && popover.matches(':hover')) return;
      close();
    }, LEAVE_GRACE_MS);
  }

  function setExpanded(btn, on) {
    if (!btn) return;
    if (on) btn.setAttribute('aria-expanded', 'true');
    else btn.removeAttribute('aria-expanded');
  }

  /* ---------------- 定位 ---------------- */

  function position(btn) {
    if (!popover || !btn) return;
    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;
    popover.classList.remove('center');
    const r = btn.getBoundingClientRect();
    const pw = popover.offsetWidth || 320;
    const ph = popover.offsetHeight || 240;

    /* 高于视口 70%：改居中抽屉，内部滚动（长文案不再被底部截断） */
    if (ph > vh * 0.7) {
      popover.classList.add('center');
      popover.style.left = '';
      popover.style.top = '';
      return;
    }

    let left = r.right + 10;
    let top = r.top;
    if (left + pw > vw - 8) left = r.left - pw - 10;
    if (left < 8) left = 8;
    if (top + ph > vh - 8) top = Math.max(8, vh - ph - 8);
    if (top < 8) top = 8;
    popover.style.left = left + 'px';
    popover.style.top = top + 'px';
  }

  /* ---------------- 初始化 ---------------- */

  function isTouchOnly() {
    return !!(window.matchMedia && window.matchMedia('(hover: none)').matches);
  }

  function init() {
    buildPopover();
    if (isTouchOnly()) return;   /* 触摸设备只用 click，绑定在下方统一处理 */

    /* 悬停：用 pointerenter/leave（mouseover 会在子元素之间反复触发） */
    document.addEventListener('pointerover', e => {
      const btn = e.target && e.target.closest ? e.target.closest('.help-btn') : null;
      if (!btn) return;
      if (btn === currentBtn && popover.classList.contains('show')) return;
      clearTimeout(hoverTimer);
      hoverTimer = setTimeout(() => open(btn, 'hover'), HOVER_DELAY_MS);
    });
    document.addEventListener('pointerout', e => {
      const btn = e.target && e.target.closest ? e.target.closest('.help-btn') : null;
      if (!btn) return;
      clearTimeout(hoverTimer);
      /* 移向弹层时不要立刻关：交给 popover 自己的 pointerenter / 宽限定时器 */
      const to = e.relatedTarget;
      if (to && popover && popover.contains(to)) return;
      if (popover.classList.contains('show') && currentBtn === btn) scheduleClose();
    });
  }

  /* 点击 / 键盘 / 滚轮等：无论是否触摸都要绑定 */
  function bindGlobal() {
    document.addEventListener('click', e => {
      const btn = e.target && e.target.closest ? e.target.closest('.help-btn') : null;
      if (btn) {
        e.preventDefault();
        e.stopPropagation();
        if (currentBtn === btn && popover.classList.contains('show')) { close(); return; }
        open(btn, 'click');
        return;
      }
      if (popover && popover.classList.contains('show') && !popover.contains(e.target)) close();
    });
    document.addEventListener('focusin', e => {
      const btn = e.target && e.target.closest ? e.target.closest('.help-btn') : null;
      if (btn) open(btn, 'click');
    });
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape') return;
      if (!popover || !popover.classList.contains('show')) return;
      const back = currentBtn;
      close();
      if (back && back.focus) back.focus();
    });
    window.addEventListener('resize', () => {
      if (currentBtn && popover && popover.classList.contains('show')) position(currentBtn);
    });
  }

  NS.help = {
    init,
    open(id) {
      const btn = document.querySelector('.help-btn[data-help="' + id + '"]');
      return btn ? open(btn, 'click') : false;
    },
    close,
    isOpen() { return !!(popover && popover.classList.contains('show')); },
    /* 向后兼容：旧代码读 NS.help.data */
    get data() { return NS.helpContent ? NS.helpContent.MODULES : {}; },
  };

  function boot() { init(); bindGlobal(); }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
