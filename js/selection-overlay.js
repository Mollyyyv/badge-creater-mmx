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
  const TG = () => NS.textGesture;
  let getState = null;
  let handlers = null;
  let root = null;
  let gesture = null;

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

  /* 部分在画布 0..1 之外（框与画布仍有交集）：与画布有交集但 AABB 越界 */
  function partiallyOff(b) {
    const r = b.rect;
    if (!(r.w > 0) || !(r.h > 0)) return false;
    const off = r.x < 0 || r.y < 0 || r.x + r.w > 1 || r.y + r.h > 1;
    const crosses = r.x < 1 && r.x + r.w > 0 && r.y < 1 && r.y + r.h > 0;
    return off && crosses;
  }

  function applyEl(el, b, m) {
    if (!el || !b || !m) return;
    const r = b.rect;
    el.style.left = (m.left + r.x * m.D) + 'px';
    el.style.top = (m.top + r.y * m.D) + 'px';
    el.style.width = Math.max(1, r.w * m.D) + 'px';
    el.style.height = Math.max(1, r.h * m.D) + 'px';
    el.style.transform = 'rotate(' + (b.rotation || 0) + 'deg)';
    /* outside：远离画布（拖回成本高）→ 红色读数提示；
     * box-off：部分在画布 0..1 之外（合法排版，仍可选中/拖回）→ 虚线圈，不降透明度。 */
    el.classList.toggle('outside', outside(b));
    el.classList.toggle('box-off', partiallyOff(b));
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
    syncMenu();
  }

  /* ---------- 右键简易操作栏 ----------
   * 菜单挂在 #canvas-wrap（不挂在 #sel-overlay 内），避免 render() 的 innerHTML='' 清掉节点。
   * 菜单只读写当前 box 的模型字段，写操作统一走 handlers.onSetTextParam。 */
  let menu = null;
  let menuBoxId = null;
  let menuSig = '';
  let sizeTimer = null;

  function menuBox(st) {
    const l = activeLayer(st);
    if (!l) return null;
    return (l.boxes || []).find(b => b.id === menuBoxId) || null;
  }

  function fillFontOptions() {
    const sel = document.querySelector('.bm-font');
    if (!sel) return;
    sel.innerHTML = '';
    if (NS.fonts && NS.fonts.groups) {
      for (const g of NS.fonts.groups()) {
        const og = document.createElement('optgroup');
        og.label = g.label;
        for (const f of g.items) {
          const o = document.createElement('option');
          o.value = f.stack;
          o.textContent = f.label;
          og.appendChild(o);
        }
        sel.appendChild(og);
      }
      return;
    }
    const src = $('sel-text-font');
    if (src) for (const o of src.options) sel.appendChild(new Option(o.textContent, o.value));
  }

  function buildMenu() {
    menu = document.createElement('div');
    menu.className = 'box-menu';
    menu.id = 'box-menu';
    menu.hidden = true;
    menu.setAttribute('role', 'menu');
    menu.innerHTML =
      '<div class="bm-row"><span class="bm-lbl">字体</span><select class="bm-font" data-k="font" aria-label="字体"></select></div>' +
      '<div class="bm-row"><span class="bm-lbl">字号</span><input class="bm-size" data-k="fontSize" type="number" min="8" max="400" step="1" aria-label="字号"><span class="bm-unit">px</span></div>' +
      '<div class="bm-row"><span class="bm-lbl">材质</span><select class="bm-mat" data-k="material" aria-label="材质"></select></div>' +
      '<div class="bm-row"><span class="bm-lbl">布局</span><select class="bm-layout" data-k="layoutKind" aria-label="布局"></select></div>' +
      '<div class="bm-sep"></div>' +
      '<div class="bm-newbox"><span class="bm-lbl">新建文本框</span>' +
        '<div class="bm-chips">' +
          '<button type="button" data-newbox="straight" title="直排">直排</button>' +
          '<button type="button" data-newbox="archUp" title="上弧线">上弧</button>' +
          '<button type="button" data-newbox="archDown" title="下弧线">下弧</button>' +
          '<button type="button" data-newbox="ring" title="整圈环字">环字</button>' +
          '<button type="button" data-newbox="diagonal" title="斜排">斜排</button>' +
        '</div>' +
      '</div>' +
      '<div class="bm-sep"></div>' +
      '<div class="bm-actions"><button type="button" data-act="duplicate">复制框</button><button type="button" data-act="more">更多参数</button><button type="button" data-act="delete">删除框</button></div>';
    fillFontOptions();

    const mat = menu.querySelector('.bm-mat');
    mat.appendChild(new Option('跟随全局（inherit）', '0'));
    NS.materials.KEYS.forEach((k, i) => mat.appendChild(new Option(NS.materials.PRESETS[k].name, String(i + 1))));

    const layout = menu.querySelector('.bm-layout');
    [['straight', '直排'], ['archUp', '上弧线'], ['archDown', '下弧线'], ['ring', '整圈环字'], ['diagonal', '斜排']]
      .forEach(([v, label]) => layout.appendChild(new Option(label, v)));

    menu.addEventListener('pointerdown', e => e.stopPropagation());
    menu.addEventListener('click', e => {
      const nb = e.target.closest('[data-newbox]');
      if (nb) {
        e.preventDefault();
        const st = getState && getState();
        const l = activeLayer(st);
        const cur = l && (l.boxes || []).find(b => b.id === menuBoxId);
        createBoxWithLayout(nb.dataset.newbox, cur, null, null);
        closeMenu();
        return;
      }
      const act = e.target.closest('[data-act]');
      if (!act) return;
      const st = getState && getState();
      const l = activeLayer(st);
      if (!l) return;
      if (act.dataset.act === 'more') {
        closeMenu();
        if (handlers.onOpenLayerParams) handlers.onOpenLayerParams(l.id);
      } else if (act.dataset.act === 'duplicate') {
        closeMenu();
        if (handlers.onDuplicateBox && menuBoxId) handlers.onDuplicateBox(l.id, menuBoxId);
      } else if (act.dataset.act === 'delete') {
        closeMenu();
        if (handlers.onDeleteSelected) handlers.onDeleteSelected();
      }
    });

    menu.querySelector('.bm-font').addEventListener('change', e => {
      const st = getState && getState();
      const l = activeLayer(st);
      if (!l) return;
      if (handlers.onSetTextFont) handlers.onSetTextFont(l.id, e.target.value);
      else handlers.onSetTextParam(l.id, 'font', e.target.value);
    });
    const size = menu.querySelector('.bm-size');
    const applySize = () => {
      const st = getState && getState();
      const l = activeLayer(st);
      if (!l) return;
      const n = Number(size.value);
      if (!isFinite(n) || n < 8 || n > 400) { syncMenu(true); return; }
      handlers.onSetTextParam(l.id, 'fontSize', Math.round(n));
    };
    size.addEventListener('input', () => {
      if (sizeTimer) clearTimeout(sizeTimer);
      sizeTimer = setTimeout(() => { sizeTimer = null; applySize(); }, 120);
    });
    size.addEventListener('change', () => {
      if (sizeTimer) { clearTimeout(sizeTimer); sizeTimer = null; }
      applySize();
    });
    menu.querySelector('.bm-mat').addEventListener('change', e => {
      const st = getState && getState();
      const l = activeLayer(st);
      if (l) handlers.onSetTextParam(l.id, 'material', +e.target.value);
    });
    menu.querySelector('.bm-layout').addEventListener('change', e => {
      const st = getState && getState();
      const l = activeLayer(st);
      if (l) handlers.onSetTextParam(l.id, 'layoutMode', e.target.value);
    });

    const wrap = $('canvas-wrap');
    (wrap || document.body).appendChild(menu);
  }

  function setIfIdle(el, value) {
    if (!el) return;
    if (document.activeElement === el) return;
    if (String(el.value) !== String(value)) el.value = value;
  }

  function syncMenu(force) {
    if (!menu || menu.hidden) return;
    const st = getState && getState();
    const b = menuBox(st);
    if (!b) { closeMenu(); return; }
    const sig = [b.id, b.font, b.fontSize, b.material, b.layout && b.layout.kind].join('|');
    if (!force && sig === menuSig) return;
    menuSig = sig;
    setIfIdle(menu.querySelector('.bm-font'), b.font || 'sans-serif');
    setIfIdle(menu.querySelector('.bm-size'), b.fontSize || 64);
    setIfIdle(menu.querySelector('.bm-mat'), String(b.material || 0));
    setIfIdle(menu.querySelector('.bm-layout'), (b.layout && b.layout.kind) || 'straight');
  }

  function openMenu(boxId, clientX, clientY) {
    if (!menu) buildMenu();
    const wrap = $('canvas-wrap');
    if (!wrap) return;
    menuBoxId = boxId;
    menuSig = '';
    menu.hidden = false;
    menu.style.visibility = 'hidden';
    syncMenu(true);
    const r = wrap.getBoundingClientRect();
    const mw = menu.offsetWidth || 220;
    const mh = menu.offsetHeight || 180;
    let x = clientX - r.left + 6;
    let y = clientY - r.top + 6;
    x = Math.max(6, Math.min(wrap.clientWidth - mw - 6, x));
    if (y + mh > wrap.clientHeight - 6) y = Math.max(6, y - mh - 12);
    menu.style.left = x + 'px';
    menu.style.top = y + 'px';
    menu.style.visibility = '';
  }

  function closeMenu() {
    if (sizeTimer) { clearTimeout(sizeTimer); sizeTimer = null; }
    if (menu) menu.hidden = true;
    menuBoxId = null;
    menuSig = '';
  }

  /* 按分布新建文本框：baseBox 有值时以其中心为锚，否则用光标 UV */
  function createBoxWithLayout(kind, baseBox, clientX, clientY) {
    const st = getState && getState();
    if (!st) return;
    let l = activeLayer(st);
    if (!l) {
      handlers.onAddTextLayer(null);
      l = activeLayer(getState());
    }
    if (!l) return;
    const preset = NS.textLayers.boxPresetForLayout(kind);
    const rect = Object.assign({}, preset.rect);
    if (baseBox && baseBox.rect) {
      const c = baseBox.rect;
      rect.x = c.x + c.w / 2 - rect.w / 2;
      rect.y = c.y + c.h / 2 - rect.h / 2;
    } else if (Number.isFinite(clientX) && Number.isFinite(clientY)) {
      const m = metrics();
      const wrap = $('canvas-wrap');
      if (m && m.D > 0 && wrap) {
        const r = wrap.getBoundingClientRect();
        const u = (clientX - r.left - m.left) / m.D;
        const v = (clientY - r.top - m.top) / m.D;
        if (u >= -0.5 && u <= 1.5 && v >= -0.5 && v <= 1.5) {
          rect.x = u - rect.w / 2;
          rect.y = v - rect.h / 2;
        }
      }
    }
    handlers.onAddTextBox(l.id, {
      rect, layout: preset.layout, fontSize: preset.fontSize, fill: preset.fill,
    });
  }

  /* 画布空白处右键：文本模式下新建文本框（与图层卡同一套五项分布） */
  function initCanvasMenu() {
    const wrap = $('canvas-wrap');
    if (!wrap) return;
    wrap.addEventListener('contextmenu', e => {
      const st = getState && getState();
      if (!st || st.layerMode !== 'text') return;
      if (e.target.closest('.box-hit, #box-menu, .ctx-menu')) return;
      e.preventDefault();
      const items = [
        ['straight', '直排'], ['archUp', '上弧线'], ['archDown', '下弧线'],
        ['ring', '整圈环字'], ['diagonal', '斜排'],
      ].map(([kind, label]) => ({
        label,
        onSelect: () => createBoxWithLayout(kind, null, e.clientX, e.clientY),
      }));
      NS.contextMenu.open({ x: e.clientX, y: e.clientY, ariaLabel: '新建文本框', items });
    });
  }

  /* 布局参考线：由 text-layout-v4 的字形中心生成，保证任意布局都穿字心。 */
  let guideCtx = null;
  function layoutGeometry(box) {
    if (!NS.textLayoutV4) return null;
    if (!guideCtx) {
      const c = document.createElement('canvas');
      c.width = 1; c.height = 1;
      guideCtx = c.getContext('2d', { willReadFrequently: true });
    }
    const m = (ch, px) => {
      guideCtx.font = `${box.weight || 'normal'} ${px || box.fontSize || 64}px ${box.font || 'sans-serif'}`;
      const w = guideCtx.measureText(ch).width;
      return isFinite(w) && w > 0 ? w : (px || box.fontSize || 64) * 0.6;
    };
    try { return NS.textLayoutV4.layoutText(box, m); } catch (e) { return null; }
  }

  function refreshLayoutGuide(box) {
    if (!root || !box) return;
    const el = root.querySelector('.box-hit[data-box-id="' + box.id + '"]');
    if (!el || !el.dataset.layerId) return;
    el.querySelectorAll('.layout-guide,.layout-handle').forEach(n => n.remove());
    addLayoutGuide(el, box, el.dataset.layerId);
  }

  function addLayoutGuide(el, box, layerId) {
    const lay = box.layout || {};
    const kind = lay.kind || 'straight';
    if (!['archUp', 'archDown', 'ring', 'straight', 'diagonal'].includes(kind)) return;
    const geo = layoutGeometry(box);
    if (!geo || !geo.glyphs || !geo.glyphs.length) return;
    const frame = geo.frame || { w: 1, h: 1 };
    const groups = new Map();
    for (const g of geo.glyphs) {
      const li = g.line || 0;
      if (!groups.has(li)) groups.set(li, []);
      groups.get(li).push({
        x: Math.max(0, Math.min(100, g.x / Math.max(1, frame.w) * 100)),
        y: Math.max(0, Math.min(100, g.y / Math.max(1, frame.h) * 100)),
      });
    }
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'layout-guide');
    svg.setAttribute('viewBox', '0 0 100 100');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('aria-hidden', 'true');
    const mk = (tag, attrs) => {
      const n = document.createElementNS(ns, tag);
      for (const k in attrs) n.setAttribute(k, attrs[k]);
      svg.appendChild(n);
      return n;
    };
    for (const [, pts] of groups) {
      if (!pts.length) continue;
      let d = 'M ' + pts.map(p => p.x.toFixed(2) + ' ' + p.y.toFixed(2)).join(' L ');
      if (kind === 'ring' && pts.length > 1) d += ' Z';
      mk('path', { d, class: 'lg-line' });
    }
    el.appendChild(svg);

    const first = groups.values().next().value || [];
    const last = Array.from(groups.values()).pop() || [];
    if (kind === 'archUp' || kind === 'archDown') {
      let best = first[0];
      for (const p of first) {
        if (kind === 'archUp' ? p.y < best.y : p.y > best.y) best = p;
      }
      addLayoutHandle(el, box, layerId, 'arch', best.x, best.y, '弧度');
    } else if (kind === 'ring') {
      const startP = first[0] || { x: 50, y: 2 };
      const r = Math.max(8, Math.max(...first.map(p => Math.hypot(p.x - 50, p.y - 50))));
      addLayoutHandle(el, box, layerId, 'ring-radius', Math.min(98, 50 + r), 50, '半径');
      addLayoutHandle(el, box, layerId, 'ring-start', startP.x, startP.y, '起点角');
    } else {
      const endP = last[last.length - 1] || { x: 86, y: 50 };
      addLayoutHandle(el, box, layerId, 'flow', endP.x, endP.y, '走势角');
      addLayoutHandle(el, box, layerId, 'skew', 78, 12, '字体倾斜');
    }
  }

  function addLayoutHandle(el, box, layerId, lh, xPct, yPct, title) {
    const h = document.createElement('div');
    h.className = 'layout-handle lh-' + lh;
    h.dataset.lh = lh;
    h.style.left = xPct + '%';
    h.style.top = yPct + '%';
    h.title = title + '（拖拽调节，双击复位）';
    h.addEventListener('dblclick', e => {
      e.preventDefault(); e.stopPropagation();
      const reset = lh === 'arch' ? { curvature: 50 } : (lh === 'ring-radius' ? { radius: 0.35 } :
        (lh === 'ring-start' ? { startAngle: 0 } : (lh === 'flow' ? { flowAngle: (box.layout && box.layout.kind === 'diagonal') ? 30 : 0 } : { glyphSkew: 0 })));
      handlers.onSetTextParam(layerId, 'layout', reset);
    });
    el.appendChild(h);
  }

  function makeHit(layer, box, selected, single) {
    const el = document.createElement('div');
    el.className = 'box-hit' + (selected ? ' selected' : '') + (box.locked ? ' locked' : '');
    el.dataset.boxId = box.id;
    el.dataset.layerId = layer.id;
    const outline = document.createElement('div');
    outline.className = 'box-outline';
    el.appendChild(outline);

    if (selected && !box.locked) {
      if (single) {
        const center = document.createElement('div');
        center.className = 'rot-center';
        el.appendChild(center);
        const line = document.createElement('div');
        line.className = 'rot-line';
        el.appendChild(line);
        const rot = document.createElement('div');
        rot.className = 'handle h-rot';
        rot.dataset.h = 'rot';
        rot.title = '拖拽旋转（Shift 15° 吸附）';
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
        addLayoutGuide(el, box, layer.id);
      } else {
        /* 多选：每个框给一个旋转手柄，抓任意一个都绕组包围盒中心转 */
        const line = document.createElement('div');
        line.className = 'rot-line';
        el.appendChild(line);
        const rot = document.createElement('div');
        rot.className = 'handle h-rot';
        rot.dataset.h = 'rot';
        rot.title = '拖拽绕组心旋转（Shift 15° 吸附）';
        el.appendChild(rot);
      }
    }

    el.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      closeMenu();
      const l = activeLayer(getState());
      if (!l) return;
      const b = (l.boxes || []).find(x => x.id === box.id);
      if (!b || b.locked) return;
      e.preventDefault();
      e.stopPropagation();
      const handleEl = e.target.closest('[data-h]');
      const layoutEl = e.target.closest('[data-lh]');
      const h = handleEl ? handleEl.dataset.h : (layoutEl ? ('layout:' + layoutEl.dataset.lh) : null);
      const st0 = getState();
      const already = (st0.selectedBoxIds || []).includes(b.id) && (st0.selectedBoxIds || []).length > 1;
      const keepGroup = h === 'rot' && (st0.selectedBoxIds || []).length > 1;
      const ids = handlers.onSelectBox(l.id, b.id, e.shiftKey, already && !e.shiftKey && !keepGroup);
      if (e.shiftKey && !ids.includes(b.id)) return;   // Shift 取消选中，不进入拖拽
      const elNow = root.querySelector('.box-hit[data-box-id="' + b.id + '"]');
      startGesture(e, l, b, h, elNow, ids);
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
    el.addEventListener('contextmenu', e => {
      e.preventDefault();
      e.stopPropagation();
      const l = activeLayer(getState());
      if (!l) return;
      const cur = (l.boxes || []).find(x => x.id === box.id);
      if (!cur) return;
      if (cur.locked) { handlers.onSelectBox(l.id, box.id, false); return; }
      handlers.onSelectBox(l.id, box.id, false);
      openMenu(box.id, e.clientX, e.clientY);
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
    if (!l) { closeMenu(); return; }
    const ids = selectedIds(st);
    const single = ids.length === 1;
    for (const b of (l.boxes || [])) {
      if (!b || b.visible === false) continue;
      root.appendChild(makeHit(l, b, ids.includes(b.id), single));
    }
    sync();
  }

  function startGesture(e, layer, box, handle, el, selectedIds) {
    const m = metrics();
    if (!m) return;
    const cur = handlers.onBoxGestureStart(layer.id, box.id);
    if (!cur) return;
    const ids = Array.isArray(selectedIds) ? selectedIds.slice() : [];
    const st = getState();
    const layerObj = (st.textLayers || []).find(l => l.id === layer.id);
    const groupBoxes = ids.length > 1 && layerObj
      ? ids.map(id => (layerObj.boxes || []).find(x => x.id === id)).filter(Boolean)
      : [];
    const gb = TG().groupBounds(groupBoxes.map(x => x.rect));
    const useGroupCenter = ids.length > 1 && handle === 'rot' && gb.w > 0;
    const centerUv = useGroupCenter ? { x: gb.cx, y: gb.cy }
      : { x: cur.rect.x + cur.rect.w / 2, y: cur.rect.y + cur.rect.h / 2 };
    let centerPx = { x: m.left + centerUv.x * m.D, y: m.top + centerUv.y * m.D };
    /* 以真实 DOM 中心为准：CSS 变换/画布 metrics 有误差时，旋转仍绕用户看到的中心 */
    try {
      if (useGroupCenter && root) {
        const els = Array.from(root.querySelectorAll('.box-hit.selected'));
        if (els.length) {
          let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
          for (const node of els) {
            const r = node.getBoundingClientRect();
            x0 = Math.min(x0, r.left); y0 = Math.min(y0, r.top);
            x1 = Math.max(x1, r.right); y1 = Math.max(y1, r.bottom);
          }
          centerPx = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
        }
      } else if (el) {
        const r = el.getBoundingClientRect();
        centerPx = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }
    } catch (err) { /* 回退 metrics */ }
    const cxPx = centerPx.x;
    const cyPx = centerPx.y;
    const TGm = TG();
    const isLayout = !!(handle && handle.indexOf('layout:') === 0);
    gesture = {
      layerId: layer.id, boxId: box.id, handle: handle || null, el,
      pointerId: e.pointerId,
      mode: isLayout ? 'layout' : (handle === 'rot' ? 'rotate' : (handle ? 'scale' : 'move')),
      group: ids.length > 1 && !handle,
      groupIds: ids, groupCenter: gb,
      startX: e.clientX, startY: e.clientY,
      startPointer: TGm ? TGm.angleOf(e.clientX - cxPx, e.clientY - cyPx) : 0,
      centerPx,
      rect: Object.assign({}, cur.rect), rotation: cur.rotation || 0,
      stretchX: cur.stretchX == null ? 1 : cur.stretchX,
      stretchY: cur.stretchY == null ? 1 : cur.stretchY,
      layoutStart: JSON.parse(JSON.stringify(cur.layout || {})),
      frameW: Math.max(40, cur.rect.w * m.D), frameH: Math.max(40, cur.rect.h * m.D),
      fontSize: cur.fontSize || 64, m,
    };
    if (gesture.mode === 'rotate') {
      try { (el || e.target).setPointerCapture(e.pointerId); } catch (err) { /* 旧浏览器退回 document 监听 */ }
      if (el) el.classList.add('rotating');
    }
    document.addEventListener('pointermove', onMove, true);
    document.addEventListener('pointerup', onUp, true);
    document.addEventListener('pointercancel', onCancel, true);
  }

  function onMove(e) {
    if (!gesture) return;
    if (gesture.pointerId != null && e.pointerId != null && e.pointerId !== gesture.pointerId) return;
    e.preventDefault();
    const g = gesture;
    const dxPx = e.clientX - g.startX, dyPx = e.clientY - g.startY;
    let patch = null;

    if (g.mode === 'move') {
      let dx = dxPx / g.m.D, dy = dyPx / g.m.D;
      if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
      patch = g.group ? { delta: { dx, dy } } : { rect: { x: g.rect.x + dx, y: g.rect.y + dy } };
    } else if (g.mode === 'layout') {
      const TGm = TG();
      const lh = g.handle.slice(7);
      const start = g.layoutStart || {};
      const rad0 = (g.rotation || 0) * Math.PI / 180;
      const c0 = Math.cos(rad0), s0 = Math.sin(rad0);
      const ldx = c0 * dxPx + s0 * dyPx;
      const ldy = -s0 * dxPx + c0 * dyPx;
      let lay = null;
      if (lh === 'arch') {
        lay = { curvature: TGm.archCurvatureFromDrag(start.curvature == null ? 50 : start.curvature, ldy, g.frameH) };
      } else if (lh === 'ring-radius') {
        lay = { radius: TGm.ringRadiusFromDrag(start.radius == null ? 0.35 : start.radius, ldx, g.frameW) };
      } else if (lh === 'ring-start' || lh === 'flow') {
        const cx = g.centerPx ? g.centerPx.x : g.m.left + (g.rect.x + g.rect.w / 2) * g.m.D;
        const cy = g.centerPx ? g.centerPx.y : g.m.top + (g.rect.y + g.rect.h / 2) * g.m.D;
        const curP = TGm.angleOf(e.clientX - cx, e.clientY - cy);
        const base = lh === 'ring-start' ? (start.startAngle || 0) : (start.flowAngle || 0);
        lay = lh === 'ring-start'
          ? { startAngle: TGm.rotationFromDrag(base, g.startPointer, curP, e.shiftKey) }
          : { flowAngle: TGm.rotationFromDrag(base, g.startPointer, curP, e.shiftKey) };
      } else if (lh === 'skew') {
        lay = { glyphSkew: TGm.skewFromDrag(start.glyphSkew || 0, ldx, g.frameW) };
      }
      if (lay) patch = { layout: lay };
    } else if (g.mode === 'rotate') {
      const groupRotate = g.groupIds && g.groupIds.length > 1 && g.groupCenter && g.groupCenter.w > 0;
      const cx = g.centerPx ? g.centerPx.x : g.m.left + (g.rect.x + g.rect.w / 2) * g.m.D;
      const cy = g.centerPx ? g.centerPx.y : g.m.top + (g.rect.y + g.rect.h / 2) * g.m.D;
      const TGm = TG();
      const curPointer = TGm.angleOf(e.clientX - cx, e.clientY - cy);
      const a = TGm.rotationFromDrag(g.rotation, g.startPointer, curPointer, e.shiftKey);
      if (groupRotate) {
        patch = { rotateGroup: { delta: TGm.normalizeDeg(a - g.rotation), center: g.groupCenter } };
      } else {
        patch = { rotation: a };
      }
    } else {
      const TGm = TG();
      const res = TGm.resizeRect(g.rect, g.handle, dxPx / g.m.D, dyPx / g.m.D, g.rotation, e.shiftKey, MIN);
      /* 角/边统一：字号按几何平均缩放；非等比部分由 stretch 承担。
       * 角手柄默认自由，Shift 才等比（用户确认 Q1）。 */
      const kx = Math.max(0.02, res.scaleX || 1);
      const ky = Math.max(0.02, res.scaleY || 1);
      const plan = TGm.scalePlan(kx, ky, g.fontSize, g.stretchX || 1, g.stretchY || 1);
      const layoutPatch = {};
      if (g.layoutStart && g.layoutStart.kind === 'ring' && g.layoutStart.radius != null) {
        layoutPatch.radius = Math.max(0.05, Math.min(0.49, g.layoutStart.radius * plan.fontScale));
      }
      patch = {
        rect: res.rect, fit: 'text', fontSize: plan.fontSize,
        stretchX: plan.stretchX, stretchY: plan.stretchY,
        layout: Object.keys(layoutPatch).length ? layoutPatch : null,
      };
    }
    if (!patch) return;
    const b = handlers.onBoxGestureUpdate(patch);
    if (b) {
      if (patch.rotateGroup) { sync(); return; }
      if (patch.layout || patch.stretchX != null) refreshLayoutGuide(b);
      const el = root && root.querySelector('.box-hit[data-box-id="' + b.id + '"]');
      applyEl(el, b, metrics());
    }
  }

  function finish(cancel) {
    if (!gesture) return;
    const g = gesture;
    gesture = null;
    if (g.el) g.el.classList.remove('rotating');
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
    if (e.key === 'Escape' && menu && !menu.hidden) { closeMenu(); return; }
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
    buildMenu();
    initCanvasMenu();
    document.addEventListener('pointerdown', e => {
      if (!menu || menu.hidden) return;
      if (menu.contains(e.target)) return;
      closeMenu();
    }, true);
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

  NS.selectionOverlay = { init, render, sync, startMarquee, syncMenu, closeMenu };
})();
