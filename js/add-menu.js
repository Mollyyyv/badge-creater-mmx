/*!
 * add-menu.js — 图层区「＋文本层」「＋文本框」的悬停版式菜单
 *
 * 需求（2026-12-03）：鼠标悬浮于两个按钮时，以下拉菜单形式展示 11 种预设
 * （6 个版式预设 + 5 种布局），点击任意一项即按该预设新建。
 *
 * 设计要点：
 *   1. **单节点复用**：全应用只有一个 #add-menu。两个按钮共享它，
 *      按需重新填充与定位；每按钮各建一个会残留幽灵菜单。
 *   2. **时序**：悬停 150ms 才展开（防鼠标划过闪烁）；
 *      移出后 200ms 才收起（给"从按钮移进菜单"留穿越时间，
 *      不留这个延迟会导致菜单在鼠标到达前消失，点不到）。
 *   3. **fixed 定位**：不随侧栏滚动偏移。
 *
 * 本模块只管展示与点击，不碰任何业务状态。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  const OPEN_DELAY = 150;    /* ms：悬停多久后展开 */
  const CLOSE_DELAY = 200;   /* ms：移出多久后收起 */

  const $ = id => document.getElementById(id);
  let menu = null;
  let openTimer = null;
  let closeTimer = null;
  let curBtn = null;
  let curOnPick = null;
  let curItems = [];

  function clearTimers() {
    if (openTimer) { clearTimeout(openTimer); openTimer = null; }
    if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
  }

  function ensureMenu() {
    if (menu) return menu;
    menu = $('add-menu');
    if (!menu) {
      /* 兜底：HTML 里没写容器时动态创建，避免整个功能不可用 */
      menu = document.createElement('div');
      menu.id = 'add-menu';
      menu.className = 'add-menu';
      if (document.body && document.body.appendChild) document.body.appendChild(menu);
    }
    menu.addEventListener('mouseenter', () => { if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; } });
    menu.addEventListener('mouseleave', () => scheduleClose());
    menu.addEventListener('click', e => {
      const item = e.target && e.target.closest ? e.target.closest('[data-preset-id]') : null;
      if (!item) return;
      const id = item.dataset.presetId;
      const cb = curOnPick;
      close();
      if (cb && id) cb(id);
    });
    return menu;
  }

  function render(items) {
    const m = ensureMenu();
    if (!m) return;
    m.innerHTML = '';
    for (const it of items) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'add-menu-item';
      b.dataset.presetId = it.id;
      const name = document.createElement('span');
      name.className = 'ami-name';
      name.textContent = it.name;
      b.appendChild(name);
      if (it.desc) {
        const desc = document.createElement('span');
        desc.className = 'ami-desc';
        desc.textContent = it.desc;
        b.appendChild(desc);
      }
      m.appendChild(b);
    }
  }

  function place(btn) {
    const m = ensureMenu();
    if (!m || !btn || !btn.getBoundingClientRect) return;
    const r = btn.getBoundingClientRect();
    /* 先显示再量宽，避免 width=0 时算错右边界 */
    m.hidden = false;
    const mw = m.offsetWidth || 220;
    const vw = (typeof window !== 'undefined' && window.innerWidth) || 1280;
    let left = r.left;
    if (left + mw > vw - 8) left = Math.max(8, vw - mw - 8);
    m.style.left = Math.round(left) + 'px';
    m.style.top = Math.round(r.bottom + 4) + 'px';
  }

  function open(btn) {
    const m = ensureMenu();
    if (!m || !btn) return;
    /* 每次展开现取 items（预设集合可能变化） */
    const items = (typeof curItems === 'function' ? curItems() : curItems) || [];
    render(items);
    place(btn);
    m.hidden = false;
  }

  function scheduleClose() {
    if (closeTimer) clearTimeout(closeTimer);
    closeTimer = setTimeout(() => { closeTimer = null; close(); }, CLOSE_DELAY);
  }

  function close() {
    clearTimers();
    if (menu) menu.hidden = true;
    curBtn = null;
  }

  /**
   * 给按钮挂上悬停菜单（幂等）。
   * @param {HTMLElement} btn 触发按钮
   * @param {() => Array<{id:string,name:string,desc?:string}>} getItems 每次展开时现取
   * @param {(id:string) => void} onPick 选中项的回调
   */
  function attach(btn, getItems, onPick) {
    if (!btn || btn.__addMenuBound) return;
    btn.__addMenuBound = true;
    const itemsFn = getItems;
    const pick = onPick;

    btn.addEventListener('mouseenter', () => {
      if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
      if (openTimer) clearTimeout(openTimer);
      openTimer = setTimeout(() => {
        openTimer = null;
        curBtn = btn;
        curItems = itemsFn;
        curOnPick = pick;
        open(btn);
      }, OPEN_DELAY);
    });
    btn.addEventListener('mouseleave', () => {
      if (openTimer) { clearTimeout(openTimer); openTimer = null; }
      scheduleClose();
    });
    /* 点击按钮本身：收起菜单，按原默认行为走（不拦截 click） */
    btn.addEventListener('click', () => close());
  }

  NS.addMenu = { attach, close, _OPEN_DELAY: OPEN_DELAY, _CLOSE_DELAY: CLOSE_DELAY };
})();
