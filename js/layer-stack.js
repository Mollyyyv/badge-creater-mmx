/*!
 * layer-stack.js — 图层栈侧栏（底板 / 图案 / 文本层卡片）
 * 只做 DOM 渲染与事件转发；模型与写操作全部走 main.js 的 handlers。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};
  const $ = id => document.getElementById(id);
  let getState = null;
  let handlers = null;
  let dragId = null;
  let scheduled = false;
  const thumbCache = new Map();   // id → { sig, url }

  const activeOf = st => st.layerMode === 'text' ? st.textSelection
    : (st.layerMode === 'group' ? 'group' : st.layerMode);

  function sigOf(item, st, layer) {
    if (item.kind === 'text') {
      return JSON.stringify([
        layer.id, layer.visible, layer.opacity,
        layer.boxes.map(b => [b.id, b.z, b.visible, b.rotation, b.rect, b.fill, b.content, b.fontSize, b.font, b.layout, b.material]),
      ]);
    }
    if (item.kind === 'pattern') return JSON.stringify([st.svgSig, st.patternTransform, st.patternVisible]);
    if (item.kind === 'group') return JSON.stringify([st.svgSig, st.patternTransform, st.patternVisible, st.baseTransform, st.base, st.baseVisible]);
    return JSON.stringify([st.svgSig, st.baseTransform, st.base, st.baseVisible]);
  }

  function thumbOf(item, st, layer) {
    const id = item.id;
    const sig = sigOf(item, st, layer);
    const hit = thumbCache.get(id);
    if (hit && hit.sig === sig) return hit.url;
    /* 拖拽/滑块期间最多 300ms 重绘一次，避免缩略图拖慢交互；到点自动补一次 */
    if (hit && Date.now() - (hit.t || 0) < 300) {
      clearTimeout(hit.timer);
      hit.timer = setTimeout(() => { thumbCache.delete(id); render(); }, 320);
      return hit.url;
    }
    let url = null;
    try {
      if (item.kind === 'text') {
        url = NS.layerThumb.textLayerDataUrl(layer, 112,
          boxId => st.boxBaked && st.boxBaked[layer.id + ':' + boxId]);
      } else if (NS.renderer && NS.renderer.captureLayerThumbnail) {
        url = NS.renderer.captureLayerThumbnail(id, 128);
      }    } catch (e) { url = null; }
    if (url) thumbCache.set(id, { sig, url, t: Date.now() });
    return url;
  }

  function makeIconButton(cls, label, pressed) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.textContent = label;
    b.setAttribute('aria-pressed', pressed ? 'true' : 'false');
    return b;
  }

  function startRename(card, item, layer) {
    const nameEl = card.querySelector('.layer-name');
    if (!nameEl || card.querySelector('input.layer-name-input')) return;
    const input = document.createElement('input');
    input.className = 'layer-name-input';
    input.value = layer.name || '';
    input.maxLength = 24;
    nameEl.replaceWith(input);
    input.focus(); input.select();
    const done = commit => {
      const v = input.value.trim();
      input.replaceWith(nameEl);
      if (commit) handlers.onRenameLayer(item.id, v || ('文本 ' + (layer.name || item.id)));
    };
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); done(true); }
      else if (e.key === 'Escape') { e.preventDefault(); done(false); }
      e.stopPropagation();
    });
    input.addEventListener('blur', () => done(true));
  }

  function makeCard(item, st, active) {
    const layer = item.layer || null;
    const isGroup = item.kind === 'group';
    const card = document.createElement('div');
    card.className = 'layer-card' + (active === item.id ? ' selected' : '') +
      (isGroup ? ' group' : '') +
      (st.paramsLayerId === item.id ? ' params-open' : '') +
      (item.kind === 'text' && layer && layer.locked ? ' locked' : '');
    card.dataset.layerId = item.id;
    card.dataset.kind = item.kind;
    card.setAttribute('role', 'option');
    card.setAttribute('aria-selected', active === item.id ? 'true' : 'false');
    card.draggable = item.kind === 'text';

    if (isGroup) {
      const url = thumbOf(item, st, null);
      if (url) {
        const img = document.createElement('img');
        img.className = 'layer-thumb';
        img.alt = '';
        img.src = url;
        card.appendChild(img);
      } else {
        const ph = document.createElement('div');
        ph.className = 'layer-thumb group-thumb';
        ph.textContent = '⊕';
        card.appendChild(ph);
      }
    } else {
      const img = document.createElement('img');
      img.className = 'layer-thumb';
      img.alt = '';
      const url = thumbOf(item, st, layer);
      if (url) img.src = url;
      card.appendChild(img);
    }

    const meta = document.createElement('div');
    meta.className = 'layer-meta';
    const badge = document.createElement('span');
    badge.className = 'layer-badge ' + item.kind;
    badge.textContent = isGroup ? '整体' :
      (item.kind === 'text' ? ('文本 · ' + ((layer.boxes || []).length)) :
        (item.kind === 'base' ? '底板' : '图案'));
    const name = document.createElement('span');
    name.className = 'layer-name';
    name.textContent = isGroup ? '整体（图案 + 底板）' :
      (item.kind === 'text' ? (layer.name || item.id) :
        (item.kind === 'base' ? '底板层' : '图案层'));
    meta.appendChild(badge); meta.appendChild(name);
    card.appendChild(meta);

    /* 参数调试：悬停显示；点击只展开侧栏抽屉，不切换 layerMode */
    if (!isGroup) {
      const params = document.createElement('button');
      params.type = 'button';
      params.className = 'layer-params-btn';
      params.textContent = '参数调试';
      params.title = '在该层卡片下方展开参数';
      params.addEventListener('click', e => {
        e.preventDefault(); e.stopPropagation();
        handlers.onOpenLayerParams(item.id);
      });
      card.appendChild(params);
    }

    if (isGroup) {
      const spacer = document.createElement('span');
      spacer.className = 'layer-lock';
      card.appendChild(spacer);
      card.addEventListener('click', e => {
        if (e.target.closest('button, input')) return;
        handlers.onEnterLayer('group');
      });
      return card;
    }

    const visible = item.kind === 'text' ? layer.visible !== false
      : (item.kind === 'pattern' ? st.patternVisible !== false : st.baseVisible !== false);
    const eye = makeIconButton('layer-eye' + (visible ? '' : ' off'), visible ? '👁' : '🚫', visible);
    eye.title = visible ? '隐藏图层' : '显示图层';
    eye.addEventListener('click', e => {
      e.stopPropagation();
      handlers.onToggleLayerVisible(item.id, !visible);
    });
    card.appendChild(eye);

    if (item.kind === 'text') {
      const locked = layer.locked === true;
      const lock = makeIconButton('layer-lock' + (locked ? ' on' : ''), locked ? '🔒' : '🔓', locked);
      lock.title = locked ? '解锁图层' : '锁定图层';
      lock.addEventListener('click', e => {
        e.stopPropagation();
        handlers.onToggleLayerLock(item.id, !locked);
      });
      card.appendChild(lock);
    } else {
      const spacer = document.createElement('span');
      spacer.className = 'layer-lock';
      card.appendChild(spacer);
    }

    card.addEventListener('click', e => {
      if (e.target.closest('button, input')) return;
      handlers.onEnterLayer(item.id);
    });
    name.addEventListener('dblclick', e => {
      e.stopPropagation();
      if (item.kind === 'text') startRename(card, item, layer);
    });

    if (item.kind === 'text') {
      card.addEventListener('dragstart', e => {
        dragId = item.id;
        card.classList.add('dragging');
        try { e.dataTransfer.setData('text/plain', item.id); e.dataTransfer.effectAllowed = 'move'; } catch (err) { /* 忽略 */ }
      });
      card.addEventListener('dragend', () => {
        dragId = null;
        card.classList.remove('dragging');
        clearDropMarks();
      });
    }
    return card;
  }

  function clearDropMarks() {
    const list = $('layer-list');
    if (!list) return;
    for (const c of list.querySelectorAll('.drop-before,.drop-after')) {
      c.classList.remove('drop-before', 'drop-after');
    }
  }

  function bindDragTarget(card, item) {
    card.addEventListener('dragover', e => {
      if (!dragId || dragId === item.id || item.kind !== 'text') return;
      e.preventDefault();
      clearDropMarks();
      const r = card.getBoundingClientRect();
      card.classList.add(e.clientY < r.top + r.height / 2 ? 'drop-before' : 'drop-after');
    });
    card.addEventListener('dragleave', () => card.classList.remove('drop-before', 'drop-after'));
    card.addEventListener('drop', e => {
      if (!dragId || dragId === item.id || item.kind !== 'text') return;
      e.preventDefault();
      const st = getState();
      const from = st.textLayers.findIndex(l => l.id === dragId);
      const target = st.textLayers.findIndex(l => l.id === item.id);
      if (from < 0 || target < 0) return;
      const r = card.getBoundingClientRect();
      const after = e.clientY >= r.top + r.height / 2;
      let to = target + (after ? 1 : 0);
      if (to > from) to--;
      clearDropMarks();
      if (to !== from) handlers.onMoveTextLayerTo(dragId, to);
    });
  }

  function renderNow() {
    const st = getState && getState();
    const list = $('layer-list');
    if (!st || !list) return;
    const scroll = list.scrollTop;
    const active = activeOf(st);
    list.innerHTML = '';

    const items = [
      { kind: 'group', id: 'group' },
      { kind: 'base', id: 'base' },
      { kind: 'pattern', id: 'pattern' },
    ];
    for (const l of (st.textLayers || [])) items.push({ kind: 'text', id: l.id, layer: l });

    for (const item of items) {
      const card = makeCard(item, st, active);
      card.dataset.kind = item.kind;
      if (item.kind === 'text') bindDragTarget(card, item);
      list.appendChild(card);
    }
    const empty = $('layer-empty');
    if (empty) empty.hidden = !!(st.textLayers && st.textLayers.length);
    list.scrollTop = scroll;
  }

  function render() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => { scheduled = false; renderNow(); });
  }

  function invalidate(id) {
    if (id) thumbCache.delete(id); else thumbCache.clear();
    render();
  }

  function init(opts) {
    getState = opts.getState;
    handlers = opts.handlers;
    const add = $('btn-layer-new-text');
    if (add) add.addEventListener('click', () => handlers.onAddTextLayer(null));
    const more = $('btn-layer-more');
    if (more) more.addEventListener('click', () => handlers.onAddTextLayer(null));
    const dup = $('btn-layer-dup');
    if (dup) dup.addEventListener('click', () => {
      const st = getState();
      if (st && st.textSelection) handlers.onDuplicateTextLayer(st.textSelection);
    });
    const del = $('btn-layer-del');
    if (del) del.addEventListener('click', () => {
      const st = getState();
      if (st && st.textSelection) handlers.onRemoveTextLayer(st.textSelection);
    });
    render();
  }

  NS.layerStack = { init, render, invalidate, renderNow };
})();
