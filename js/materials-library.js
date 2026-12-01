/*!
 * materials-library.js — 素材栏（系统内置图案库）
 *
 * 职责：拉取 materials/manifest.json → 渲染「全部 + 类别」chips + 素材网格（SVG 缩略图懒加载）
 *       → 点击卡片 fetch 完整 SVG → 复用 handlers.onFile 载入画布（source='builtin-material'）。
 *
 * 依赖：NS.ui（toast）、handlers.onFile（复用 loadSvg 装载 SVG）。
 * 降级：manifest 拉取失败 / 版本不兼容 / 素材 404 均只影响本面板，不阻断应用其余功能。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  const MANIFEST_URL = 'materials/manifest.json';
  const REQUIRED_VERSION = 1;

  const el = (tag, cls) => { const e = document.createElement(tag); if (cls) e.className = cls; return e; };

  const lib = {
    manifest: null,     // MaterialManifest（唯一真源，总册 3.1）
    categoryId: null,   // 当前筛选；null = 全部
    activeId: null,     // 当前载入的 item.id（选中态）
    loadingId: null,    // 载入中的 item.id
    multiSelect: false, // 多选模式
    selected: new Set(),// 多选勾选的素材 id
    handlers: null,
  };

  function gridEl() { return document.getElementById('material-grid'); }
  function catsEl() { return document.getElementById('material-cats'); }
  function emptyEl() { return document.getElementById('material-empty'); }

  function cardFor(id) {
    return document.querySelector('#material-grid .mat-card[data-id="' + id + '"]');
  }

  /* ---------- 渲染 ---------- */
  function renderCats() {
    const wrap = catsEl();
    if (!wrap) return;
    wrap.innerHTML = '';
    const all = el('button', 'mat-chip');
    all.type = 'button';
    all.dataset.id = '';
    all.textContent = '全部';
    all.classList.toggle('active', lib.categoryId === null);
    all.addEventListener('click', () => { lib.categoryId = null; renderCats(); renderGrid(); });
    wrap.appendChild(all);

    for (const c of lib.manifest.categories) {
      const chip = el('button', 'mat-chip');
      chip.type = 'button';
      chip.dataset.id = c.id;
      chip.textContent = c.label;
      chip.classList.toggle('active', lib.categoryId === c.id);
      chip.addEventListener('click', () => { lib.categoryId = c.id; renderCats(); renderGrid(); });
      wrap.appendChild(chip);
    }
  }

  function renderGrid() {
    const wrap = gridEl();
    const empty = emptyEl();
    if (!wrap) return;

    const cats = lib.categoryId
      ? lib.manifest.categories.filter(c => c.id === lib.categoryId)
      : lib.manifest.categories;
    const items = [];
    for (const c of cats) items.push(...c.materials);

    wrap.innerHTML = '';
    if (!items.length) {
      if (empty) { empty.hidden = false; empty.textContent = '该类别暂无素材'; }
      return;
    }
    if (empty) empty.hidden = true;

    for (const item of items) {
      const card = el('button', 'mat-card');
      card.type = 'button';
      card.dataset.id = item.id;
      card.title = lib.multiSelect ? '点击勾选/取消' : item.name;
      card.classList.toggle('selected', lib.selected.has(item.id));
      card.addEventListener('click', () => {
        if (lib.multiSelect) {
          if (lib.selected.has(item.id)) lib.selected.delete(item.id);
          else lib.selected.add(item.id);
          syncCardStates();
          updateImportBtn();
        } else {
          loadMaterial(item);
        }
      });

      const img = el('img', 'mat-thumb');
      img.loading = 'lazy';
      img.alt = item.name;
      img.src = item.svg;
      img.addEventListener('error', () => { img.classList.add('placeholder'); });

      const name = el('span', 'mat-name');
      name.textContent = item.name;

      card.append(img, name);
      wrap.appendChild(card);
    }
    syncCardStates();
  }

  /* 选中/载入态在卡片间同步（不整表重绘，避免缩略图闪动） */
  function syncCardStates() {
    const all = document.querySelectorAll('#material-grid .mat-card');
    for (const card of all) {
      const id = card.dataset.id;
      card.classList.toggle('active', id === lib.activeId);
      card.classList.toggle('loading', id === lib.loadingId);
      card.classList.toggle('selected', lib.selected.has(id));
    }
  }

  /* ---------- 多选工具栏 ---------- */
  function toolbarEl() { return document.getElementById('material-toolbar'); }

  function createToolbar() {
    const wrap = toolbarEl();
    if (!wrap) return;
    wrap.innerHTML = '';
    const toggle = el('button', 'btn');
    toggle.type = 'button';
    toggle.textContent = lib.multiSelect ? '多选：开' : '多选：关';
    toggle.style.flex = '1';
    toggle.addEventListener('click', () => {
      lib.multiSelect = !lib.multiSelect;
      if (!lib.multiSelect) lib.selected.clear();
      toggle.textContent = lib.multiSelect ? '多选：开' : '多选：关';
      toggle.classList.toggle('primary', lib.multiSelect);
      importBtn.hidden = !lib.multiSelect;
      renderGrid();
    });
    const importBtn = el('button', 'btn primary');
    importBtn.type = 'button';
    importBtn.textContent = '导入选中 (0)';
    importBtn.hidden = true;
    importBtn.addEventListener('click', importSelected);
    wrap.append(toggle, importBtn);
    window.__matImportBtn = importBtn; // 便于 updateImportBtn 引用
    if (lib.multiSelect) toggle.classList.add('primary');
    updateImportBtn();
  }

  function updateImportBtn() {
    const b = window.__matImportBtn;
    if (b) { b.textContent = '导入选中 (' + lib.selected.size + ')'; b.disabled = lib.selected.size === 0; }
  }

  async function importSelected() {
    if (!lib.selected.size) { NS.ui.toast('请先勾选素材', 'warn'); return; }
    const ids = [...lib.selected];
    let ok = 0;
    for (const id of ids) {
      const item = (function find() {
        for (const c of lib.manifest.categories) {
          const m = c.materials.find(x => x.id === id);
          if (m) return m;
        }
        return null;
      })();
      if (!item) continue;
      try {
        const resp = await fetch(item.svg);
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        const svgText = await resp.text();
        lib.handlers.onFile(svgText, item.name, 'builtin-material', { categoryId: item.category, materialId: item.id, name: item.name });
        ok++;
      } catch (e) {
        NS.ui.toast('素材加载失败：' + item.name, 'err');
      }
    }
    lib.multiSelect = false;
    lib.selected.clear();
    renderGrid();
    createToolbar();
    NS.ui.toast('已导入 ' + ok + ' 个素材', 'ok');
  }

  /* ---------- 载入 ---------- */
  async function loadMaterial(item) {
    if (lib.loadingId) return; // 防连点
    lib.loadingId = item.id;
    syncCardStates();
    try {
      const resp = await fetch(item.svg);
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const svgText = await resp.text();
      lib.activeId = item.id;
      lib.loadingId = null;
      syncCardStates();
      lib.handlers.onFile(svgText, item.name, 'builtin-material', {
        categoryId: item.category,
        materialId: item.id,
        name: item.name,
      });
      NS.ui.toast('已载入素材：' + item.name, 'ok');
    } catch (e) {
      lib.loadingId = null;
      syncCardStates();
      const card = cardFor(item.id);
      if (card) card.classList.add('failed');
      NS.ui.toast('素材加载失败：' + (e && e.message || '未知错误'), 'err');
    }
  }

  /* ---------- 初始化 ---------- */
  async function init(handlers) {
    lib.handlers = handlers;
    const empty = emptyEl();
    if (empty) { empty.hidden = false; empty.textContent = '素材库加载中…'; }

    let manifest;
    try {
      const resp = await fetch(MANIFEST_URL);
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      manifest = await resp.json();
    } catch (e) {
      if (empty) { empty.hidden = false; empty.textContent = '素材库加载失败（请确认后端已启动 node server/server.js）'; }
      return;
    }

    if (!manifest || manifest.version !== REQUIRED_VERSION) {
      if (empty) { empty.hidden = false; empty.textContent = '素材库版本不兼容，请重跑 node scripts/build-materials.cjs'; }
      return;
    }
    if (!Array.isArray(manifest.categories) || !manifest.categories.length) {
      if (empty) { empty.hidden = false; empty.textContent = '暂无素材'; }
      return;
    }

    lib.manifest = manifest;
    createToolbar();
    renderCats();
    renderGrid();
  }

  NS.materialLibrary = { init, _lib: lib };
})();
