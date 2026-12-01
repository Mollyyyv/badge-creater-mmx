/*!
 * layer-stack.js — 图层栈侧栏（底板 / 图案 / 文本层卡片）
 * 只做 DOM 渲染与事件转发；模型与写操作全部走 main.js 的 handlers。
 * 显示顺序：整体 → 文本层（上层在前）→ 图案 → 底板；数组顺序仍是唯一真源。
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

  const LAYOUT_LABELS = [
    ['straight', '直排'],
    ['archUp', '上弧线'],
    ['archDown', '下弧线'],
    ['ring', '整圈环字'],
    ['diagonal', '斜排'],
  ];

  /* 内联 SVG：不依赖 emoji 字体，跨系统渲染一致 */
  const ICON_COPY = '<svg viewBox="0 0 16 16" aria-hidden="true">' +
    '<rect x="5.5" y="5.5" width="8" height="8" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.3"/>' +
    '<path d="M10.5 5.5V3.9A1.4 1.4 0 0 0 9.1 2.5H3.9A1.4 1.4 0 0 0 2.5 3.9v5.2A1.4 1.4 0 0 0 3.9 10.5h1.6" fill="none" stroke="currentColor" stroke-width="1.3"/>' +
    '</svg>';
  const ICON_TRASH = '<svg viewBox="0 0 16 16" aria-hidden="true">' +
    '<path d="M3 4.5h10M6.2 4.5V3.2c0-.4.3-.7.7-.7h2.2c.4 0 .7.3.7.7v1.3M4.3 4.5l.6 8.1c0 .5.4.9.9.9h4.4c.5 0 .9-.4.9-.9l.6-8.1M6.6 7.2v3.9M9.4 7.2v3.9" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round"/>' +
    '</svg>';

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
        /* F6：缩略图按材质槽着色（槽 0 跟随图案层当前材质，见 layer-thumb.materialColor） */
        const matKey = (st.mat && st.mat.key) || 'gold';
        url = NS.layerThumb.textLayerDataUrl(layer, 112,
          boxId => st.boxBaked && st.boxBaked[layer.id + ':' + boxId], { matKey });
      } else if (NS.renderer && NS.renderer.captureLayerThumbnail) {
        url = NS.renderer.captureLayerThumbnail(id, 128);
      }
    } catch (e) { url = null; }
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

  /* ---------------- 卡片右键菜单 ---------------- */

  function newBoxPatch(kind, n) {
    const b = NS.textLayers.boxPresetForLayout(kind);
    const off = 0.02 * n;
    return {
      rect: Object.assign({}, b.rect, { x: b.rect.x + off, y: b.rect.y + off }),
      layout: b.layout,
      fontSize: b.fontSize,
      fill: b.fill,
    };
  }

  function addBoxWithLayout(layerId, kind) {
    const st = getState();
    const l = (st.textLayers || []).find(x => x.id === layerId);
    if (!l) return;
    if (l.locked) { NS.ui.toast('图层已锁定，先解锁再新建文本框', 'warn'); return; }
    const n = (l.boxes || []).length;
    handlers.onAddTextBox(layerId, newBoxPatch(kind, n));
  }

  function openTextMenu(item, x, y) {
    const st = getState();
    const l = (st.textLayers || []).find(v => v.id === item.id);
    if (!l) return;
    const locked = !!l.locked;
    NS.contextMenu.open({
      x, y,
      ariaLabel: '图层操作',
      items: [
        {
          label: '新建文本框', icon: '＋', disabled: locked,
          submenu: LAYOUT_LABELS.map(([kind, label]) => ({
            label, disabled: locked,
            onSelect: () => addBoxWithLayout(item.id, kind),
          })),
        },
        { separator: true },
        { label: '复制图层', icon: ICON_COPY, shortcut: 'Ctrl+C', onSelect: () => handlers.onDuplicateLayer(item.id) },
        {
          label: '重命名', icon: '',
          onSelect: () => {
            const list = $('layer-list');
            const card = list && list.querySelector('[data-layer-id="' + item.id + '"]');
            if (card) startRename(card, item, l);
          },
        },
        { label: '删除图层', icon: ICON_TRASH, danger: true, disabled: locked, onSelect: () => handlers.onRemoveTextLayer(item.id) },
      ],
    });
  }

  function openFixedMenu(item, x, y) {
    const isPattern = item.kind === 'pattern';
    NS.contextMenu.open({
      x, y,
      ariaLabel: '图层操作',
      items: [{
        label: isPattern ? '清空图案' : '清空底板',
        icon: ICON_TRASH, danger: true,
        onSelect: () => handlers.onClearLayer(item.kind),
      }],
    });
  }

  /* ---------------- 卡片 ---------------- */

  function makeCard(item, st, active) {
    const layer = item.layer || null;
    const isGroup = item.kind === 'group';
    const isText = item.kind === 'text';
    const card = document.createElement('div');
    card.className = 'layer-card' + (active === item.id ? ' selected' : '') +
      (isGroup ? ' group' : '') +
      (st.paramsLayerId === item.id ? ' params-open' : '') +
      (isText && layer && layer.locked ? ' locked' : '');
    card.dataset.layerId = item.id;
    card.dataset.kind = item.kind;
    card.setAttribute('role', 'option');
    card.setAttribute('aria-selected', active === item.id ? 'true' : 'false');
    card.draggable = isText;
    if (isText) card.title = '拖动调整图层顺序 · 右键更多操作';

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
      (isText ? ('文本 · ' + ((layer.boxes || []).length)) :
        (item.kind === 'base' ? '底板' : '图案'));
    const name = document.createElement('span');
    name.className = 'layer-name';
    name.textContent = isGroup ? '整体（图案 + 底板）' :
      (isText ? (layer.name || item.id) :
        (item.kind === 'base' ? '底板层' : '图案层'));
    meta.appendChild(badge); meta.appendChild(name);
    card.appendChild(meta);

    if (isGroup) {
      card.addEventListener('click', e => {
        if (e.target.closest('button, input')) return;
        handlers.onEnterLayer('group');
      });
      return card;
    }

    const actions = document.createElement('div');
    actions.className = 'layer-actions';

    /* 参数：文字胶囊，高频入口 */
    const params = document.createElement('button');
    params.type = 'button';
    params.className = 'layer-params-btn';
    params.textContent = '参数';
    params.title = '展开参数调试（可拖动浮窗）';
    params.addEventListener('click', e => {
      e.preventDefault(); e.stopPropagation();
      handlers.onOpenLayerParams(item.id);
    });
    actions.appendChild(params);

    /* 复制：仅文本层 */
    if (isText) {
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'layer-icon layer-copy';
      copy.innerHTML = ICON_COPY;
      copy.title = '复制图层（Ctrl+C）';
      copy.setAttribute('aria-label', '复制图层');
      copy.addEventListener('click', e => {
        e.stopPropagation();
        handlers.onDuplicateLayer(item.id);
      });
      actions.appendChild(copy);
    }

    /* 删除 / 清空 */
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'layer-icon layer-del';
    del.innerHTML = ICON_TRASH;
    del.title = isText ? '删除图层' : (item.kind === 'pattern' ? '清空图案' : '清空底板');
    del.setAttribute('aria-label', del.title);
    del.addEventListener('click', e => {
      e.stopPropagation();
      if (isText) {
        if (layer.locked) { NS.ui.toast('图层已锁定，先解锁再删除', 'warn'); return; }
        handlers.onRemoveTextLayer(item.id);
      } else {
        handlers.onClearLayer(item.kind);
      }
    });
    actions.appendChild(del);

    /* 显隐 */
    const visible = isText ? layer.visible !== false
      : (item.kind === 'pattern' ? st.patternVisible !== false : st.baseVisible !== false);
    const eye = makeIconButton('layer-eye' + (visible ? '' : ' off'), visible ? '👁' : '🚫', visible);
    eye.title = visible ? '隐藏图层' : '显示图层';
    eye.setAttribute('aria-label', eye.title);
    eye.addEventListener('click', e => {
      e.stopPropagation();
      handlers.onToggleLayerVisible(item.id, !visible);
    });
    actions.appendChild(eye);

    /* 锁定：仅文本层 */
    if (isText) {
      const locked = layer.locked === true;
      const lock = makeIconButton('layer-lock' + (locked ? ' on' : ''), locked ? '🔒' : '🔓', locked);
      lock.title = locked ? '解锁图层' : '锁定图层';
      lock.setAttribute('aria-label', lock.title);
      lock.addEventListener('click', e => {
        e.stopPropagation();
        handlers.onToggleLayerLock(item.id, !locked);
      });
      actions.appendChild(lock);
    }

    card.appendChild(actions);

    card.addEventListener('click', e => {
      if (e.target.closest('button, input')) return;
      if (item.kind === 'pattern') { handlers.onEnterLayer('pattern'); handlers.onSelectPatternGroup(); return; }
      handlers.onEnterLayer(item.id);
    });
    name.addEventListener('dblclick', e => {
      e.stopPropagation();
      if (isText) startRename(card, item, layer);
    });

    card.addEventListener('contextmenu', e => {
      e.preventDefault();
      e.stopPropagation();
      if (active !== item.id) handlers.onEnterLayer(item.id);
      if (isText) openTextMenu(item, e.clientX, e.clientY);
      else openFixedMenu(item, e.clientX, e.clientY);
    });

    if (isText) {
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
      const ids = (st.textLayers || []).map(l => l.id);
      const r = card.getBoundingClientRect();
      const after = e.clientY >= r.top + r.height / 2;
      /* 显示序上层在前：落在目标上半区 = 数组里排到目标之后（更高层） */
      const next = NS.textLayers.moveIdTo(ids, dragId, item.id, !after);
      clearDropMarks();
      if (next.join() === ids.join()) return;
      handlers.onMoveTextLayerTo(dragId, next.indexOf(dragId));
    });
  }

  /* 图案栈子卡片（拖拽排序 + 置顶/置底/删除/显隐） */
  function makePatternItemCard(p, st, index) {
    const card = document.createElement('div');
    card.className = 'layer-card pattern-item' + (st.activePatternId === p.id ? ' selected' : '');
    card.dataset.layerId = p.id;
    card.dataset.kind = 'pattern-item';
    card.draggable = true;
    card.title = '拖动调整顺序 · 点击选中';

    const img = document.createElement('img');
    img.className = 'layer-thumb';
    img.alt = '';
    const url = (NS.renderer && NS.renderer.capturePatternThumbnail) ? NS.renderer.capturePatternThumbnail(index, 96) : null;
    if (url) img.src = url;
    card.appendChild(img);

    const meta = document.createElement('div');
    meta.className = 'layer-meta';
    const badge = document.createElement('span');
    badge.className = 'layer-badge pattern';
    badge.textContent = '图案 · ' + (index + 1);
    const name = document.createElement('span');
    name.className = 'layer-name';
    name.textContent = p.name || p.id;
    meta.appendChild(badge); meta.appendChild(name);
    card.appendChild(meta);

    const actions = document.createElement('div');
    actions.className = 'layer-actions';
    /* 参数：图案项自己的参数浮窗（构图与填色），与文本层同款胶囊
     * —— 需求 ②「从图案小图层的参数入口进入调参，则只对该层图案生效」 */
    const params = document.createElement('button');
    params.type = 'button';
    params.className = 'layer-params-btn';
    params.textContent = '参数';
    params.title = '展开该图案的参数（构图与填色）';
    params.addEventListener('click', e => {
      e.preventDefault(); e.stopPropagation();
      handlers.onOpenLayerParams(p.id);
    });
    actions.appendChild(params);
    const top = makeIconButton('layer-icon', '⏫', false); top.title = '置顶';
    top.addEventListener('click', e => { e.stopPropagation(); handlers.onSetPatternTop(p.id); });
    const bottom = makeIconButton('layer-icon', '⏬', false); bottom.title = '置底';
    bottom.addEventListener('click', e => { e.stopPropagation(); handlers.onSetPatternBottom(p.id); });
    const eye = makeIconButton('layer-eye' + (p.visible !== false ? '' : ' off'), p.visible !== false ? '👁' : '🚫', p.visible !== false);
    eye.title = p.visible !== false ? '隐藏图案' : '显示图案';
    eye.addEventListener('click', e => { e.stopPropagation(); handlers.onTogglePatternVisible(p.id, p.visible === false); });
    const del = makeIconButton('layer-icon layer-del', '', false);
    del.innerHTML = ICON_TRASH; del.title = '删除图案';
    del.addEventListener('click', e => { e.stopPropagation(); handlers.onRemovePattern(p.id); });
    actions.append(top, bottom, eye, del);
    card.appendChild(actions);

    card.addEventListener('click', e => { if (e.target.closest('button')) return; handlers.onSelectPattern(p.id); });
    card.addEventListener('dragstart', e => {
      dragId = p.id; card.classList.add('dragging');
      try { e.dataTransfer.setData('text/plain', p.id); e.dataTransfer.effectAllowed = 'move'; } catch (err) { /* 忽略 */ }
    });
    card.addEventListener('dragend', () => { dragId = null; card.classList.remove('dragging'); clearDropMarks(); });
    return card;
  }

  function bindPatternDragTarget(card, p, items) {
    card.addEventListener('dragover', e => {
      if (!dragId || dragId === p.id) return;
      e.preventDefault();
      clearDropMarks();
      const r = card.getBoundingClientRect();
      card.classList.add(e.clientY < r.top + r.height / 2 ? 'drop-before' : 'drop-after');
    });
    card.addEventListener('dragleave', () => card.classList.remove('drop-before', 'drop-after'));
    card.addEventListener('drop', e => {
      if (!dragId || dragId === p.id) return;
      e.preventDefault();
      const r = card.getBoundingClientRect();
      const after = e.clientY >= r.top + r.height / 2;
      const ids = items.map(x => x.id);
      const targetIdx = ids.indexOf(p.id) + (after ? 1 : 0);
      clearDropMarks();
      handlers.onMovePatternTo(dragId, targetIdx);
    });
  }

  function renderNow() {
    const st = getState && getState();
    const list = $('layer-list');
    if (!st || !list) return;
    const scroll = list.scrollTop;
    const active = activeOf(st);
    list.innerHTML = '';

    const items = [{ kind: 'group', id: 'group' }];
    for (const l of (st.textLayers || []).slice().reverse()) {
      items.push({ kind: 'text', id: l.id, layer: l });
    }
    items.push({ kind: 'pattern', id: 'pattern' });
    /* 图案栈子列表（图案层模式：上层在前，含缩略图 + 拖拽 + 置顶/置底/删除/显隐） */
    const patItems = (Array.isArray(st.patternItems) ? st.patternItems : []).slice().reverse();
    if (st.layerMode === 'pattern' && patItems.length) {
      for (let k = 0; k < patItems.length; k++) {
        const p = patItems[k];
        items.push({ kind: 'pattern-item', id: p.id, item: p, index: st.patternItems.indexOf(p) });
      }
    }
    items.push({ kind: 'base', id: 'base' });

    for (const item of items) {
      let card;
      if (item.kind === 'pattern-item') card = makePatternItemCard(item.item, st, item.index);
      else card = makeCard(item, st, active);
      card.dataset.kind = item.kind;
      if (item.kind === 'text') bindDragTarget(card, item);
      else if (item.kind === 'pattern-item') bindPatternDragTarget(card, item.item, patItems);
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
    render();
  }

  NS.layerStack = { init, render, invalidate, renderNow };
})();
