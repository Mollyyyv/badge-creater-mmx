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
  let thumbPending = false;     // 缩略图待生成（PANEL 阶段只打标，THUMB 阶段才生成）
  let lastStSig = '';           // 全局状态指纹：相同则整帧跳过（性能护栏）
  const thumbCache = new Map(); // id → { sig, url, at }
  const THUMB_CACHE_MAX = 32;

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

  /* ---------------- 缩略图缓存 ----------------
   * 契约（改动前请先读注释）：
   *   1. 命中条件只有一条：签名**完全相同**。绝不"先给旧图、稍后再换新"（旧实现的 300ms 节流
   *      正是缩略图长期停在旧内容的主因）。
   *   2. 缓存失配一律"现算"；算不出来就返回 null，由调用方画占位，**不保留旧图**。
   *   3. 失效由状态驱动（syncFromState），不需要各写入口手动 invalidate。 */

  const round6 = v => (typeof v === 'number' && isFinite(v) ? Math.round(v * 1e6) / 1e6 : v);

  /* 稳定序列化：数值统一 6 位（0.1+0.2 与 0.3 视为相同），undefined/null 统一成 null
   * （JSON.stringify 会丢掉 undefined 键，等于"字段在但值为 undefined"和"字段不在"同签名 —— 静默漏签） */
  function sigOf(v) {
    if (Array.isArray(v)) return '[' + v.map(sigOf).join(',') + ']';
    if (v && typeof v === 'object') {
      const keys = Object.keys(v).sort();
      return '{' + keys.map(k => JSON.stringify(k) + ':' + sigOf(v[k] === undefined ? null : v[k])).join(',') + '}';
    }
    return JSON.stringify(round6(v));
  }

  const rectOf = r => (r ? [r.x, r.y, r.w, r.h] : null);

  /* 图案项 / 底板 / 整体共用的变换签名 */
  function transformSig(t) {
    const x = t || {};
    return { x: x.x, y: x.y, scale: x.scale, rotation: x.rotation };
  }

  /* 文本层单框签名：凡能改变"这一框画出来长什么样 / 画在哪"的字段都必须进签名。
   * 漏一个 = 改那个字段缩略图不刷新（旧实现漏了 font.weight / stroke / outline / shadow /
   * boxVersion / mat.key 等 8 类，正是"不同步"的来源之一）。 */
  function boxSig(b) {
    return {
      id: b.id, z: b.z, visible: b.visible, locked: b.locked,
      rect: rectOf(b.rect), rotation: b.rotation,
      content: b.content, font: b.font, weight: b.weight, fontSize: b.fontSize,
      letterSpacing: b.letterSpacing, lineHeight: b.lineHeight, align: b.align, valign: b.valign,
      overflow: b.overflow, fit: b.fit, autoShrink: b.autoShrink,
      layout: b.layout, fill: b.fill, stroke: b.stroke, outline: b.outline, shadow: b.shadow,
      material: b.material, materialFx: b.materialFx, heightOffset: b.heightOffset,
      stretchX: b.stretchX, stretchY: b.stretchY,
    };
  }

  function textLayerSig(layer, st) {
    const boxes = (layer.boxes || []).map(b => {
      const key = layer.id + ':' + b.id;
      const bm = st.boxBaked && st.boxBaked[key];
      return [boxSig(b), (st.boxVersion && st.boxVersion[key]) || 0, (bm && bm.version) || 0];
    });
    return sigOf([
      layer.id, layer.visible, layer.opacity, layer.z, layer.locked,
      /* 材质槽 0 = 跟随全局材质，因此全局材质也是这一层的输入 */
      (st.mat && st.mat.key) || 'gold',
      st.textAtlasRes || 2048,
      st.textMatOn !== false,
      boxes,
    ]);
  }

  function patternItemSig(st) {
    return sigOf([(st.mat && st.mat.key) || 'gold', (st.patternItems || []).map((p, i) => ({
      id: p.id, z: i, visible: p.visible, transform: transformSig(p.transform),
      sdfRes: p.sdf ? p.sdf.res : null,
      radius: p.sdf ? p.sdf.badgeRadiusPx : null,
    }))]);
  }

  function baseSig(st) {
    return sigOf([
      st.baseDebug || 0,
      st.base && st.base.enabled, st.baseVisible,
      transformSig(st.baseTransform),
      st.baseSdf ? { res: st.baseSdf.res, r: st.baseSdf.badgeRadiusPx } : null,
    ]);
  }

  function thumbSig(item, st, layer) {
    if (item.kind === 'text') return textLayerSig(layer || (item.layer || { id: item.id, boxes: [] }), st);
    if (item.kind === 'pattern-item') {
      const p = item.item || {};
      return sigOf([
        item.index,
        p.id, p.visible, transformSig(p.transform),
        p.sdf ? { res: p.sdf.res, r: p.sdf.badgeRadiusPx } : null,
        (st.mat && st.mat.key) || 'gold',
      ]);
    }
    if (item.kind === 'pattern') return sigOf(['pattern', st.layerMode, st.patternEditTarget, st.activePatternId, patternItemSig(st)]);
    if (item.kind === 'base') return sigOf(['base', st.layerMode, baseSig(st)]);
    /* group：图案 ∪ 底板 ∪ 文本 */
    const texts = (st.textLayers || []).map(l => [l.id, l.visible, l.z,
      (l.boxes || []).map(b => [b.id, b.visible, rectOf(b.rect), b.rotation])]);
    return sigOf(['group', st.layerMode, patternItemSig(st), baseSig(st), texts]);
  }

  /* 卡片集合：顺序必须与 renderNow 的 items 构造一致（失效与指纹都靠它） */
  function cardIds(st) {
    const ids = ['group'];
    for (const l of (st.textLayers || [])) ids.push(l.id);
    ids.push('pattern');
    if (st.layerMode === 'pattern' && Array.isArray(st.patternItems) && st.patternItems.length) {
      for (const p of st.patternItems) ids.push(p.id);
    }
    ids.push('base');
    return ids;
  }

  /* FNV-1a：全局指纹（与 main.svgSig 同算法，但用途不同、互不依赖） */
  function fnv1a(s) {
    let h = 0x811c9dc5;
    const str = String(s || '');
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16);
  }

  function computeStSig(st) {
    const parts = [];
    for (const id of cardIds(st)) {
      const item = id === 'group' || id === 'pattern' || id === 'base'
        ? { kind: id, id }
        : (st.layerMode === 'pattern' ? st.patternItems.find(p => p && p.id === id) : null);
      if (item) {
        parts.push(id + ':' + (id === 'pattern' ? id : thumbSig(item, st, null)));
        continue;
      }
      const l = (st.textLayers || []).find(x => x && x.id === id);
      parts.push(id + ':' + (l ? thumbSig({ kind: 'text', id }, st, l) : '-'));
    }
    return fnv1a(parts.join('|'));
  }

  function pruneCache(keepIds) {
    const keep = new Set(keepIds || []);
    for (const id of [...thumbCache.keys()]) if (!keep.has(id)) thumbCache.delete(id);
    /* 容量上限：按最近使用时间淘汰（LRU，at 只在真正生成/命中时刷新） */
    if (thumbCache.size > THUMB_CACHE_MAX) {
      const sorted = [...thumbCache.entries()].sort((a, b) => (a[1].at || 0) - (b[1].at || 0));
      const drop = thumbCache.size - THUMB_CACHE_MAX;
      for (let i = 0; i < drop; i++) thumbCache.delete(sorted[i][0]);
    }
  }

  /**
   * 取缩略图。
   * @param allowBuild false = 只查缓存（PANEL 阶段重绘列表时用，绝不生成）
   *                   true  = 允许生成（THUMB 阶段 / 空闲时）
   * 拖拽期间即使 allowBuild=true 也不生成（由调度器保证 flushThumbs 不会在 busy 时调用）。
   */
  function thumbOf(item, st, layer, allowBuild) {
    const id = item.id;
    const sig = thumbSig(item, st, layer);
    const hit = thumbCache.get(id);
    if (hit && hit.sig === sig) { hit.at = Date.now(); return hit.url; }
    if (!allowBuild) return null;      // 只查缓存：宁可画占位，也不在 PANEL 阶段做重活
    let url = null;
    try {
      if (NS.layerThumb && NS.layerThumb.frameDataUrl) {
        url = NS.layerThumb.frameDataUrl(item, st, layer, {
          size: item.kind === 'pattern-item' ? 96 : 128,
        });
      }
    } catch (e) {
      if (window.console) console.warn('[图层缩略图] 生成失败：', e);
      url = null;
    }
    if (url) {
      thumbCache.set(id, { sig, url, at: Date.now() });
    } else {
      thumbCache.delete(id);
    }
    return url || null;
  }

  /* 缩略图节点唯一构造点（原实现散在 3 处，容易各自漂移）。
   * 有图 → <img class="layer-thumb">；无图 → <div class="layer-thumb placeholder" data-kind>
   * **不保留旧图**：宁可显示占位，也不显示与画布不符的旧内容。 */
  function appendThumb(card, item, st, layer, allowBuild) {
    const url = thumbOf(item, st, layer, allowBuild);
    let elx;
    if (url) {
      elx = document.createElement('img');
      elx.className = 'layer-thumb';
      elx.alt = '';
      elx.src = url;
    } else {
      elx = document.createElement('div');
      elx.className = 'layer-thumb placeholder';
      elx.dataset.kind = item.kind;
      elx.setAttribute('aria-hidden', 'true');
      const icon = document.createElement('i');
      icon.className = 'lt-icon';
      elx.appendChild(icon);
    }
    card.insertBefore(elx, card.firstChild);
  }

  function makeIconButton(cls, label, pressed) {    const b = document.createElement('button');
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

  function makeCard(item, st, active, allowBuild) {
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

    appendThumb(card, item, st, layer, allowBuild);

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
  function makePatternItemCard(p, st, index, allowBuild) {
    const card = document.createElement('div');
    card.className = 'layer-card pattern-item' + (st.activePatternId === p.id ? ' selected' : '');
    card.dataset.layerId = p.id;
    card.dataset.kind = 'pattern-item';
    card.draggable = true;
    card.title = '拖动调整顺序 · 点击选中';

    appendThumb(card, { kind: 'pattern-item', id: p.id, item: p, index }, st, null, allowBuild);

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

  /**
   * 重绘图层列表。
   * @param opts {buildThumbs?:boolean}
   *   buildThumbs=false（默认）：只查缩略图缓存，miss 就画占位 —— 用于 PANEL 阶段，
   *     保证「改一个数字就重绘列表」不会顺带触发离屏渲染。
   *   buildThumbs=true：允许生成（THUMB 阶段 / 面板初次展开 / 拖拽结束补算）。
   */
  function renderNow(opts) {
    const allowBuild = !!(opts && opts.buildThumbs);
    const st = getState && getState();
    const list = $('layer-list');
    if (!st || !list) return;
    const scroll = list.scrollTop;
    const active = activeOf(st);
    if (NS.perf) NS.perf.bump('domListRebuild');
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
      if (item.kind === 'pattern-item') card = makePatternItemCard(item.item, st, item.index, allowBuild);
      else card = makeCard(item, st, active, allowBuild);
      card.dataset.kind = item.kind;
      if (item.kind === 'text') bindDragTarget(card, item);
      else if (item.kind === 'pattern-item') bindPatternDragTarget(card, item.item, patItems);
      list.appendChild(card);
    }
    const empty = $('layer-empty');
    if (empty) empty.hidden = !!(st.textLayers && st.textLayers.length);
    list.scrollTop = scroll;
  }

  /**
   * PANEL 阶段的重绘入口：只查缩略图缓存，miss 画占位（不生成）。
   * 自排 rAF 保留（同帧多次调用合并成一次）。
   */
  function render() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => { scheduled = false; renderNow({ buildThumbs: false }); });
  }

  /* 侧栏是否可见：不可见时只记账不生成（避免收藏起来的页签白算缩略图） */
  function paneVisible() {
    const pane = $('pane-layers');
    const panel = $('panel');
    if (!pane) return true;
    if (pane.hidden) return false;
    if (panel && panel.classList && panel.classList.contains('collapsed')) return false;
    return true;
  }

  /**
   * 状态驱动失效 —— 由 scheduler 的 PANEL 阶段调用（唯一高频入口）。
   * 有变化才标脏重绘；没有任何变化时直接返回（零成本，避免每帧 rebuild 图层栈 DOM）。
   *
   * 2026-12-07：本函数**不再同步生成缩略图**。签名变化只打一个 thumbPending 标记，
   * 真正的生成在 THUMB 阶段（flushThumbs）执行，且拖拽期间（scheduler.busy）整体跳过。
   * 原实现在签名失配时同步调用 frameDataUrl → 离屏渲染 + 全画布读回 + 文本强制重烘，
   * 一次拖拽每秒触发 60 次，是卡顿的第一主因。
   * @param st state
   */
  function syncFromState(st) {
    if (!st || !$('layer-list')) return;
    if (!paneVisible()) return;          // 展开时由 render() 强制重算
    const next = computeStSig(st);
    if (next === lastStSig) return;
    lastStSig = next;
    thumbPending = true;
    pruneCache(cardIds(st));
    render();
  }

  /** 由 scheduler 的 THUMB 阶段调用：真正生成缩略图并重绘列表 */
  function flushThumbs() {
    if (!thumbPending) return false;
    if (NS.scheduler && NS.scheduler.busy) return false;   // 拖拽中不生成
    if (!paneVisible()) return false;
    thumbPending = false;
    if (NS.perf) NS.perf.bump('thumbHit');
    /* 批处理窗口（2026-12-07）：renderNow({buildThumbs:true}) 会对每张卡做
     * isolateLayer → extract → restore。extract 内部会临时切换渲染目标并强制渲染一帧，
     * 若此时 tick 的帧末快照同时在读画布，两边互相踩踏 —— 表现为「所有缩略图退化为占位」
     * 以及偶发的异常帧（画面变成同心环）。窗口期间 renderer 不提供快照、也不拍新快照。 */
    const R = NS.renderer;
    const hasBatch = !!(R && R.beginThumbBatch && R.endThumbBatch);
    if (hasBatch) R.beginThumbBatch();
    try {
      renderNow({ buildThumbs: true });
    } finally {
      if (hasBatch) R.endThumbBatch();
      /* 窗口退出后请求一帧，让画布恢复到正常可见性 */
      if (R && R.invalidateRender) R.invalidateRender();
    }
    return true;
  }

  /** 面板首次展开 / 拖拽结束：立即补一次缩略图（不等下一帧） */
  function requestThumbsNow() {
    thumbPending = true;
    flushThumbs();
  }

  function invalidateThumb(id) {
    if (id) thumbCache.delete(id); else thumbCache.clear();
    lastStSig = '';
  }

  /* 旧入口：保持可用（调试 / 强制刷新）。新代码请用 syncFromState。 */
  function invalidate(id) {
    invalidateThumb(id);
    thumbPending = true;
    render();
  }

  function init(opts) {
    getState = opts.getState;
    handlers = opts.handlers;
    const add = $('btn-layer-new-text');
    if (add) {
      /* 点击 = 原来的默认行为（建一个空白文本层） */
      add.addEventListener('click', () => handlers.onAddTextLayer(null));
      /* 悬停 = 弹出 11 项版式菜单，点项即按该预设新建层（2026-12-03） */
      if (NS.addMenu && handlers.onAddTextLayerWithPreset) {
        NS.addMenu.attach(add,
          () => (handlers.getTextPresetMenu ? handlers.getTextPresetMenu() : []),
          id => handlers.onAddTextLayerWithPreset(id));
      }
    }
    /* 2026-12-07：旧 #btn-layer-more 已随侧栏重构移除（新建入口统一为 #btn-layer-new-text），
     * 其绑定一并删除 —— 原代码对一个恒为 null 的元素挂监听。 */
    /* 首次渲染需要真的出缩略图（此时没有拖拽，busy=false） */
    thumbPending = true;
    renderNow({ buildThumbs: true });
  }

  NS.layerStack = {
    init, render, invalidate, renderNow, syncFromState, flushThumbs, requestThumbsNow,
    /* 测试与诊断出口（只读） */
    debug: {
      get cacheSize() { return thumbCache.size; },
      get lastStSig() { return lastStSig; },
      thumbSig, cardIds, computeStSig, sigOf,
    },
  };
})();
