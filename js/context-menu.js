/*!
 * context-menu.js — body 级单例右键菜单（支持二级菜单 / 键盘导航）
 * 只做 DOM 渲染与交互；菜单项动作由调用方以 onSelect 注入。
 * 约束：同一时刻只有一个菜单；越界自动翻转；外部点击 / Esc / 滚动 / resize 关闭。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  let menu = null;
  let submenu = null;
  let openFlag = false;
  let items = [];
  let subItems = [];
  let subOwner = -1;
  let onCloseCb = null;
  let prevFocus = null;
  let subTimer = null;
  let act = { level: 0, i: -1 };

  function ensure() {
    if (menu) return;
    menu = document.createElement('div');
    menu.className = 'ctx-menu';
    menu.id = 'ctx-menu';
    menu.hidden = true;
    menu.tabIndex = -1;
    menu.setAttribute('role', 'menu');
    document.body.appendChild(menu);

    submenu = document.createElement('div');
    submenu.className = 'ctx-menu';
    submenu.id = 'ctx-submenu';
    submenu.hidden = true;
    submenu.tabIndex = -1;
    submenu.setAttribute('role', 'menu');
    document.body.appendChild(submenu);

    menu.addEventListener('pointerdown', e => e.stopPropagation());
    submenu.addEventListener('pointerdown', e => e.stopPropagation());
    menu.addEventListener('click', onMenuClick);
    submenu.addEventListener('click', onMenuClick);
    menu.addEventListener('mouseover', onHover);
    submenu.addEventListener('mouseover', onHoverSub);
    menu.addEventListener('mouseleave', scheduleSubClose);
    submenu.addEventListener('mouseenter', cancelSubClose);
    submenu.addEventListener('mouseleave', scheduleSubClose);

    document.addEventListener('pointerdown', onDocDown, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', close);
    /* 只响应用户滚动（wheel/touch），避免面板重渲染设置 scrollTop 时误关菜单 */
    document.addEventListener('wheel', close, { capture: true, passive: true });
    document.addEventListener('touchmove', close, { capture: true, passive: true });
  }

  function render(list, el, level) {
    el.innerHTML = '';
    list.forEach((it, i) => {
      if (it && it.separator) {
        const sep = document.createElement('div');
        sep.className = 'ctx-sep';
        el.appendChild(sep);
        return;
      }
      const row = document.createElement('div');
      row.className = 'ctx-item' +
        (it.danger ? ' danger' : '') +
        (it.disabled ? ' disabled' : '');
      row.dataset.i = String(i);
      row.dataset.level = String(level);
      row.setAttribute('role', 'menuitem');
      if (it.disabled) row.setAttribute('aria-disabled', 'true');
      if (it.submenu) row.setAttribute('aria-haspopup', 'menu');

      const icon = document.createElement('span');
      icon.className = 'ctx-icon';
      if (it.icon) icon.innerHTML = it.icon;
      row.appendChild(icon);

      const label = document.createElement('span');
      label.className = 'ctx-label';
      label.textContent = it.label;
      row.appendChild(label);

      if (it.shortcut) {
        const sc = document.createElement('span');
        sc.className = 'ctx-shortcut';
        sc.textContent = it.shortcut;
        row.appendChild(sc);
      }
      if (it.submenu) {
        const ar = document.createElement('span');
        ar.className = 'ctx-arrow';
        ar.textContent = '▸';
        row.appendChild(ar);
      }
      el.appendChild(row);
    });
  }

  function place(el, x, y) {
    el.style.left = '0px';
    el.style.top = '0px';
    el.hidden = false;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let left = x;
    let top = y;
    if (left + w > window.innerWidth - 8) left = Math.max(8, window.innerWidth - w - 8);
    if (top + h > window.innerHeight - 8) top = Math.max(8, y - h - 4);
    el.style.left = left + 'px';
    el.style.top = top + 'px';
  }

  function firstEnabled(list) {
    for (let i = 0; i < list.length; i++) if (list[i] && !list[i].separator && !list[i].disabled) return i;
    return -1;
  }

  function paint() {
    for (const row of menu.querySelectorAll('.ctx-item')) {
      row.classList.toggle('active', act.level === 0 && Number(row.dataset.i) === act.i);
    }
    for (const row of submenu.querySelectorAll('.ctx-item')) {
      row.classList.toggle('active', act.level === 1 && Number(row.dataset.i) === act.i);
    }
  }

  function openSubmenuAt(i) {
    const it = items[i];
    if (!it || !it.submenu || it.disabled) return;
    subItems = it.submenu;
    subOwner = i;
    render(subItems, submenu, 1);
    const anchor = menu.querySelector('.ctx-item[data-i="' + i + '"]');
    if (!anchor) return;
    cancelSubClose();
    const r = anchor.getBoundingClientRect();
    submenu.hidden = false;
    submenu.style.left = '0px';
    submenu.style.top = '0px';
    const w = submenu.offsetWidth;
    const h = submenu.offsetHeight;
    let left = r.right + 2;
    if (left + w > window.innerWidth - 8) left = Math.max(8, r.left - w - 2);
    let top = r.top - 4;
    if (top + h > window.innerHeight - 8) top = Math.max(8, window.innerHeight - h - 8);
    submenu.style.left = left + 'px';
    submenu.style.top = top + 'px';
    anchor.classList.add('active');
  }

  function closeSub() {
    cancelSubClose();
    if (submenu) submenu.hidden = true;
    subItems = [];
    subOwner = -1;
    if (act.level === 1) act = { level: 0, i: act.i };
    for (const row of menu ? menu.querySelectorAll('.ctx-item') : []) row.classList.remove('active');
  }

  function scheduleSubClose() {
    cancelSubClose();
    subTimer = setTimeout(() => { subTimer = null; closeSub(); }, 160);
  }
  function cancelSubClose() {
    if (subTimer) { clearTimeout(subTimer); subTimer = null; }
  }

  function onHover(e) {
    const row = e.target.closest('.ctx-item');
    if (!row) return;
    const i = Number(row.dataset.i);
    const it = items[i];
    if (!it || it.disabled) return;
    act = { level: 0, i };
    if (it.submenu) openSubmenuAt(i); else closeSub();
    paint();
  }

  function onHoverSub(e) {
    const row = e.target.closest('.ctx-item');
    if (!row) return;
    const i = Number(row.dataset.i);
    if (!subItems[i] || subItems[i].disabled) return;
    act = { level: 1, i };
    paint();
  }

  function onMenuClick(e) {
    const row = e.target.closest('.ctx-item');
    if (!row) return;
    const i = Number(row.dataset.i);
    const level = Number(row.dataset.level);
    const it = level === 1 ? subItems[i] : items[i];
    if (!it || it.disabled) return;
    if (it.submenu) { openSubmenuAt(i); return; }
    // 先关闭再执行，动作里可以安全地打开别的弹层
    const fn = it.onSelect;
    close();
    if (fn) fn();
  }

  function activate() {
    const list = act.level === 1 ? subItems : items;
    const it = list[act.i];
    if (!it || it.disabled) return;
    if (it.submenu) { openSubmenuAt(act.i); return; }
    const fn = it.onSelect;
    close();
    if (fn) fn();
  }

  function move(delta) {
    const list = act.level === 1 ? subItems : items;
    if (!list.length) return;
    let i = act.i;
    for (let n = 0; n < list.length; n++) {
      i = (i + delta + list.length) % list.length;
      const it = list[i];
      if (it && !it.separator && !it.disabled) { act = { level: act.level, i }; break; }
    }
    if (act.level === 0) {
      const it = items[act.i];
      if (it && it.submenu) openSubmenuAt(act.i); else closeSub();
    }
    paint();
  }

  function onKey(e) {
    if (!openFlag) return;
    const k = e.key;
    if (k === 'Escape') {
      e.preventDefault(); e.stopPropagation();
      if (!submenu.hidden) closeSub(); else close();
      return;
    }
    if (k === 'ArrowDown' || k === 'ArrowUp') {
      e.preventDefault();
      move(k === 'ArrowDown' ? 1 : -1);
      return;
    }
    if (k === 'ArrowRight') {
      if (act.level === 0) {
        const it = items[act.i];
        if (it && it.submenu) { e.preventDefault(); openSubmenuAt(act.i); }
      }
      return;
    }
    if (k === 'ArrowLeft') {
      if (!submenu.hidden) { e.preventDefault(); closeSub(); }
      return;
    }
    if (k === 'Enter' || k === ' ') { e.preventDefault(); activate(); }
  }

  function onDocDown(e) {
    if (!openFlag) return;
    if (menu.contains(e.target) || submenu.contains(e.target)) return;
    close();
  }

  function open(opts) {
    ensure();
    close();
    items = opts.items || [];
    onCloseCb = opts.onClose || null;
    openFlag = true;
    prevFocus = document.activeElement;
    render(items, menu, 0);
    menu.hidden = false;
    menu.setAttribute('aria-label', opts.ariaLabel || '菜单');
    place(menu, Number(opts.x) + 2, Number(opts.y) + 2);
    act = { level: 0, i: firstEnabled(items) };
    paint();
    try { menu.focus({ preventScroll: true }); } catch (err) { /* 忽略 */ }
  }

  function close() {
    if (!menu) return;
    cancelSubClose();
    const wasOpen = openFlag;
    openFlag = false;
    menu.hidden = true;
    submenu.hidden = true;
    subItems = [];
    subOwner = -1;
    act = { level: 0, i: -1 };
    const cb = onCloseCb;
    onCloseCb = null;
    if (wasOpen && prevFocus && typeof prevFocus.focus === 'function') {
      try { prevFocus.focus({ preventScroll: true }); } catch (err) { /* 忽略 */ }
    }
    prevFocus = null;
    if (wasOpen && cb) cb();
  }

  function isOpen() { return openFlag; }

  NS.contextMenu = { open, close, isOpen };
})();
