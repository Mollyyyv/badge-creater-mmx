/*!
 * selection-overlay.js — 画布选框覆盖层（PPT 式）
 * DOM 覆盖层：每框一个命中块；选中时 8 手柄 + 旋转柄 + 读数。
 * 手势只改草稿，pointerup 才通过 handlers 落一次历史。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};
  const $ = id => document.getElementById(id);
  const MIN = 8 / 2048;
  let getState = null;
  let handlers = null;
  let root = null;
  let gesture = null;

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const deg = r => r * 180 / Math.PI;

  function activeLayer(st) {
    if (st.layerMode !== 'text') return null;
    return (st.textLayers || []).find(l => l.id === st.textSelection) || null;
  }

  function selectedIds(st) {
    const l = activeLayer(st);
    if (!l) return [];
    const all = new Set((l.boxes || []).map(b => b.id));
    return (st.selectedBoxIds || []).filter(id => all.has(id));
  }

  function metrics() {
    return NS.renderer && NS.renderer.getViewMetrics ? NS.renderer.getViewMetrics() : null;
  }

  function outside(b) {
    const r = b.rect;
    return r.x < 0 || r.y < 0 || r.x + r.w > 1 || r.y + r.h > 1;
  }

  function applyEl(el, b, m) {
    if (!el || !b || !m) return;
    const r = b.rect;
    el.style.left = (m.left + r.x * m.D) + 'px';
    el.style.top = (m.top + r.y * m.D) + 'px';
    el.style.width = Math.max(1, r.w * m.D) + 'px';
    el.style.height = Math.max(1, r.h * m.D) + 'px';
    el.style.transform = 'rotate(' + (b.rotation || 0) + 'deg)';
    el.classList.toggle('outside', outside(b));
    const read = el.querySelector('.box-readout');
    if (read) {
      read.style.transform = 'translateX(-50%) rotate(' + (-(b.rotation || 0)) + 'deg)';
      read.textContent = Math.round(r.w * 2048) + '×' + Math.round(r.h * 2048) +
        ' · ' + Math.round(b.rotation || 0) + '°';
    }
  }

  function sync() {
    const st = getState && getState();
    const m = metrics();
    if (!st || !m || !root) return;
    const ids = new Set(selectedIds(st));
    for (const el of root.querySelectorAll('.box-hit')) {
      const l = activeLayer(st);
      const b = l && (l.boxes || []).find(x => x.id === el.dataset.boxId);
      if (!b) continue;
      applyEl(el, b, m);
      el.classList.toggle('selected', ids.has(b.id));
      el.classList.toggle('locked', !!b.locked);
    }
    syncFloatBar();
  }

  function syncFloatBar() {
    const bar = root && root.querySelector('.box-floatbar');
    if (!bar) return;
    const sel = root.querySelector('.box-hit.selected');
    if (!sel || root.querySelectorAll('.box-hit.selected').length !== 1) { bar.hidden = true; return; }
    bar.hidden = false;
    const w = bar.offsetWidth || 300;
    let left = sel.offsetLeft + sel.offsetWidth / 2;
    let top = sel.offsetTop - 38;
    if (top < 4) top = sel.offsetTop + sel.offsetHeight + 38;
    left = Math.max(w / 2 + 4, Math.min(root.clientWidth - w / 2 - 4, left));
    bar.style.left = left + 'px';
    bar.style.top = top + 'px';
  }

  function makeFloatBar() {
    const bar = document.createElement('div');
    bar.className = 'box-floatbar';
    const items = [
      ['字体', 'sel-text-font'], ['字号', 'text-font-size'], ['材质', 'sel-text-material'],
      ['布局', 'sel-text-layout'], ['填充', 'text-fill-val'], ['更多', 'text-content'],
    ];
    for (const [label, target] of items) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.addEventListener('pointerdown', e => e.stopPropagation());
      b.addEventListener('click', e => {
        e.preventDefault(); e.stopPropagation();
        if (NS.ui.setSideTab) NS.ui.setSideTab('params');
        setTimeout(() => {
          const t = $(target);
          if (t) { t.focus(); if (t.scrollIntoView) t.scrollIntoView({ block: 'center' }); }
        }, 80);
      });
      bar.appendChild(b);
    }
    return bar;
  }

  function makeHit(layer, box, selected, single) {
    const el = document.createElement('div');
    el.className = 'box-hit' + (selected ? ' selected' : '') + (box.locked ? ' locked' : '');
    el.dataset.boxId = box.id;
    el.dataset.layerId = layer.id;
    const outline = document.createElement('div');
    outline.className = 'box-outline';
    el.appendChild(outline);

    if (selected && single && !box.locked) {
      const line = document.createElement('div');
      line.className = 'rot-line';
      el.appendChild(line);
      const rot = document.createElement('div');
      rot.className = 'handle h-rot';
      rot.dataset.h = 'rot';
      el.appendChild(rot);
      for (const h of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) {
        const d = document.createElement('div');
        d.className = 'handle h-' + h;
        d.dataset.h = h;
        el.appendChild(d);
      }
      const read = document.createElement('div');
      read.className = 'box-readout';
      el.appendChild(read);
    }

    el.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      const l = activeLayer(getState());
      if (!l) return;
      const b = (l.boxes || []).find(x => x.id === box.id);
      if (!b || b.locked) return;
      e.preventDefault();
      e.stopPropagation();
      const handleEl = e.target.closest('[data-h]');
      const h = handleEl ? handleEl.dataset.h : null;
      const st0 = getState();
      const already = (st0.selectedBoxIds || []).includes(b.id) && (st0.selectedBoxIds || []).length > 1;
      const ids = handlers.onSelectBox(l.id, b.id, e.shiftKey, already && !e.shiftKey);
      if (e.shiftKey && !ids.includes(b.id)) return;   // Shift 取消选中，不进入拖拽
      const elNow = root.querySelector('.box-hit[data-box-id="' + b.id + '"]');
      startGesture(e, l, b, h, elNow, ids.length > 1);
    });
    el.addEventListener('dblclick', e => {
      e.preventDefault();
      e.stopPropagation();
      const l = activeLayer(getState());
      if (!l) return;
      handlers.onSelectBox(l.id, box.id, false);
      if (NS.ui.setSideTab) NS.ui.setSideTab('params');
      setTimeout(() => { const t = $('text-content'); if (t) { t.focus(); t.select(); } }, 80);
    });
    return el;
  }

  function render() {
    if (!root) root = $('sel-overlay');
    if (!root) return;
    const st = getState && getState();
    root.innerHTML = '';
    if (!st) return;
    const l = activeLayer(st);
    if (!l) return;
    const ids = selectedIds(st);
    const single = ids.length === 1;
    for (const b of (l.boxes || [])) {
      if (!b || b.visible === false) continue;
      root.appendChild(makeHit(l, b, ids.includes(b.id), single));
    }
    root.appendChild(makeFloatBar());
    sync();
  }

  function startGesture(e, layer, box, handle, el, group) {
    const m = metrics();
    if (!m) return;
    const cur = handlers.onBoxGestureStart(layer.id, box.id);
    if (!cur) return;
    gesture = {
      layerId: layer.id, boxId: box.id, handle: handle || null, el,
      mode: handle === 'rot' ? 'rotate' : (handle ? 'scale' : 'move'),
      group: !!group && !handle,
      startX: e.clientX, startY: e.clientY,
      rect: Object.assign({}, cur.rect), rotation: cur.rotation || 0,
      fontSize: cur.fontSize || 64, m,
    };
    document.addEventListener('pointermove', onMove, true);
    document.addEventListener('pointerup', onUp, true);
    document.addEventListener('pointercancel', onCancel, true);
  }

  function localDelta(dxPx, dyPx, rotation) {
    const rad = (rotation || 0) * Math.PI / 180;
    const c = Math.cos(rad), s = Math.sin(rad);
    const dx = dxPx / (gesture.m.D || 1), dy = dyPx / (gesture.m.D || 1);
    return { lx: c * dx + s * dy, ly: -s * dx + c * dy, dx, dy };
  }

  function onMove(e) {
    if (!gesture) return;
    e.preventDefault();
    const g = gesture;
    const dxPx = e.clientX - g.startX, dyPx = e.clientY - g.startY;
    let patch = null;

    if (g.mode === 'move') {
      let dx = dxPx / g.m.D, dy = dyPx / g.m.D;
      if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
      patch = g.group ? { delta: { dx, dy } } : { rect: { x: g.rect.x + dx, y: g.rect.y + dy } };
    } else if (g.mode === 'rotate') {
      const cx = g.m.left + (g.rect.x + g.rect.w / 2) * g.m.D;
      const cy = g.m.top + (g.rect.y + g.rect.h / 2) * g.m.D;
      let a = deg(Math.atan2(e.clientX - cx, -(e.clientY - cy)));
      if (e.shiftKey) a = Math.round(a / 15) * 15;
      patch = { rotation: a };
    } else {
      const { lx, ly } = localDelta(dxPx, dyPx, g.rotation);
      const h = g.handle;
      const hx = h.includes('e') ? 1 : (h.includes('w') ? -1 : 0);
      const hy = h.includes('s') ? 1 : (h.includes('n') ? -1 : 0);
      let nw = g.rect.w + hx * lx;
      let nh = g.rect.h + hy * ly;
      nw = clamp(nw, MIN, 4); nh = clamp(nh, MIN, 4);
      if (hx !== 0 && hy !== 0 && !e.shiftKey) {
        const k = Math.max(0.05, Math.max(nw / g.rect.w, nh / g.rect.h));
        nw = clamp(g.rect.w * k, MIN, 4);
        nh = clamp(g.rect.h * k, MIN, 4);
      }
      const rad = g.rotation * Math.PI / 180;
      const c = Math.cos(rad), s = Math.sin(rad);
      const cx0 = g.rect.x + g.rect.w / 2, cy0 = g.rect.y + g.rect.h / 2;
      const ax = cx0 + c * (-hx * g.rect.w / 2) - s * (-hy * g.rect.h / 2);
      const ay = cy0 + s * (-hx * g.rect.w / 2) + c * (-hy * g.rect.h / 2);
      const ncx = ax + c * (hx * nw / 2) - s * (hy * nh / 2);
      const ncy = ay + s * (hx * nw / 2) + c * (hy * nh / 2);
      const kf = hx !== 0 ? nw / g.rect.w : nh / g.rect.h;
      patch = {
        rect: { x: ncx - nw / 2, y: ncy - nh / 2, w: nw, h: nh },
        fontSize: Math.round(g.fontSize * kf),
      };
    }
    if (!patch) return;
    const b = handlers.onBoxGestureUpdate(patch);
    if (b) {
      const el = root && root.querySelector('.box-hit[data-box-id="' + b.id + '"]');
      applyEl(el, b, metrics());
    }
  }

  function finish(cancel) {
    if (!gesture) return;
    gesture = null;
    document.removeEventListener('pointermove', onMove, true);
    document.removeEventListener('pointerup', onUp, true);
    document.removeEventListener('pointercancel', onCancel, true);
    handlers.onBoxGestureEnd(!!cancel);
    render();
  }
  function onUp() { finish(false); }
  function onCancel() { finish(true); }

  /* 空白处拖拽框选（由 main.onOverlayPointerDown 转入；renderer 已放弃本次拖拽） */
  function startMarquee(e) {
    if (gesture) return;
    const st = getState && getState();
    if (!st || !activeLayer(st)) return;
    const r = root.getBoundingClientRect();
    const x0 = e.clientX - r.left, y0 = e.clientY - r.top;
    let moved = false;
    const box = document.createElement('div');
    box.className = 'marquee';
    box.style.left = x0 + 'px'; box.style.top = y0 + 'px';
    root.appendChild(box);

    const move = ev => {
      const x = ev.clientX - r.left, y = ev.clientY - r.top;
      const l = Math.min(x0, x), t = Math.min(y0, y), w = Math.abs(x - x0), h = Math.abs(y - y0);
      if (w > 2 || h > 2) moved = true;
      box.style.left = l + 'px'; box.style.top = t + 'px';
      box.style.width = w + 'px'; box.style.height = h + 'px';
    };
    const up = ev => {
      document.removeEventListener('pointermove', move, true);
      document.removeEventListener('pointerup', up, true);
      document.removeEventListener('pointercancel', up, true);
      box.remove();
      if (!moved) { handlers.onSelectBoxes([], e.shiftKey); return; }
      const x = ev.clientX - r.left, y = ev.clientY - r.top;
      const l = Math.min(x0, x), t = Math.min(y0, y);
      const rr = { left: r.left + l, top: r.top + t, right: r.left + l + Math.abs(x - x0), bottom: r.top + t + Math.abs(y - y0) };
      const ids = [];
      for (const el of root.querySelectorAll('.box-hit')) {
        const b = el.getBoundingClientRect();
        if (!(b.right < rr.left || b.left > rr.right || b.bottom < rr.top || b.top > rr.bottom)) ids.push(el.dataset.boxId);
      }
      handlers.onSelectBoxes(ids, e.shiftKey);
    };
    document.addEventListener('pointermove', move, true);
    document.addEventListener('pointerup', up, true);
    document.addEventListener('pointercancel', up, true);
  }

  window.addEventListener('keydown', e => {
    if (gesture && e.key === 'Escape') { e.preventDefault(); finish(true); return; }
    if (gesture) return;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (handlers.onDeleteSelected) { e.preventDefault(); handlers.onDeleteSelected(); }
      return;
    }
    const step = e.shiftKey ? 10 : 1;
    let dx = 0, dy = 0;
    if (e.key === 'ArrowLeft') dx = -step;
    else if (e.key === 'ArrowRight') dx = step;
    else if (e.key === 'ArrowUp') dy = -step;
    else if (e.key === 'ArrowDown') dy = step;
    if ((dx || dy) && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      if (handlers.onNudgeSelected) handlers.onNudgeSelected(dx, dy);
    }
  });

  function init(opts) {
    getState = opts.getState;
    handlers = opts.handlers;
    root = $('sel-overlay');
    if (root) {
      /* 覆盖层命中块挡住画布：滚轮手动转发给 canvas，保持缩放可用 */
      root.addEventListener('wheel', e => {
        const c = document.querySelector('#canvas-wrap canvas');
        if (!c) return;
        e.preventDefault();
        c.dispatchEvent(new WheelEvent('wheel', {
          deltaY: e.deltaY, deltaMode: e.deltaMode,
          clientX: e.clientX, clientY: e.clientY,
          ctrlKey: e.ctrlKey, shiftKey: e.shiftKey,
          bubbles: true, cancelable: true,
        }));
      }, { passive: false });
    }
    render();
  }

  NS.selectionOverlay = { init, render, sync, startMarquee };
})();
