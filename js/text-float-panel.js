/*!
 * text-float-panel.js — 整个「文本框属性」改为每个文本框独立的悬浮窗
 *
 * 需求（2026-12-03 二期修订）：不是只要一个精简小窗，而是把原先常驻侧栏的
 * **整块「文本框属性」**变成与单个文本框绑定的悬浮窗 —— 选中哪个框，
 * 它旁边就出现属于那个框的完整参数面板。
 *
 * 关键设计：**搬 DOM，不重写控件**。
 *   面板里的控件（位置/尺寸/旋转/字号/锚点/布局/材质/字体/填充/描边/轮廓/
 *   框操作按钮…）都带固定 id，整块已搬到 index.html 的 #text-float-panel 里。
 *   因此 js/ui.js 里既有的 addEventListener 绑定、updateTextPanel() 的回显逻辑
 *   全部照常工作，本模块只负责三件事：
 *     1. 显示/隐藏（选中即显示、失选隐藏、多选隐藏、图层隐藏则不显示）
 *     2. 定位（4 候选位，复用 NS.renderer.getViewMetrics() 与选区覆盖层同式换算）
 *     3. 触发 ui 回显（调用 NS.ui.updateTextPanel()）
 *
 * 留在侧栏的是**全局项**（作用于所有文字，不属于单框）：
 *   · 启用材质渐变 chk-text-mat-on
 *   · 平涂阴影 text-shadow-row
 *   · 文本内容 textarea、图层不透明度
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  const GAP = 12;      /* 浮窗与框的间距 */
  const PAD = 8;       /* 浮窗与容器边缘的最小留白 */
  const MIN_W = 236;
  const MAX_W = 320;
  const CLICK_EPS = 3; /* 位移 < 3px 视为点击，不记为拖动 */
  const HEAD_H = 34;   /* 标题栏高度：拖动夹取时至少保证它可见 */

  const $ = id => document.getElementById(id);

  let suppressedFor = null;   /* 用户手动关闭后抑制的框 id */
  let boundBoxId = null;
  let lastH = 0;              /* 量过的高度缓存 */

  /* 每框的手动位置（内存级，不落盘）。
   * 拖过某个框的浮窗后记下来；没拖过的框继续自动贴靠。 */
  const manualPos = new Map();   // boxId -> {left, top}

  /* 拖动会话 */
  let dragState = null;          // {active, startX, startY, originLeft, originTop, boxId, moved}
  let dragBound = false;         // 标题栏监听是否已安装（幂等）
  let lastState = null;          // 最近一次 sync 的 state，供 resetPos 重新定位用

  /* ---------------- 纯几何：选位（可单测，不碰 DOM） ---------------- */

  /**
   * 把位置夹进容器，保证浮窗不会丢。
   * 左/上不小于 0；右侧不超出（否则内容被切掉）；
   * 下侧只保证**标题栏可见**（浮窗可能比容器高，max-height 已限制）。
   */
  function clampPos(left, top, W, wrapW, wrapH) {
    const maxL = Math.max(0, wrapW - W);
    const maxT = Math.max(0, wrapH - HEAD_H);
    return {
      left: Math.min(Math.max(0, left), maxL),
      top: Math.min(Math.max(0, top), maxT),
    };
  }

  /**
   * 在 4 个候选位里挑一个。
   * @param {{boxLeft:number,boxTop:number,boxRight:number,boxBottom:number}} box 框的容器像素矩形
   * @returns {{left:number, top:number, strategy:string}}
   */
  function pickPlacement(box, W, H, wrapW, wrapH) {
    const cx = (box.boxLeft + box.boxRight) / 2;
    const cy = (box.boxTop + box.boxBottom) / 2;
    const coversCentre = (l, t) => l <= cx && cx <= l + W && t <= cy && cy <= t + H;
    const inside = (l, t) => l >= PAD && t >= PAD && l + W <= wrapW - PAD && t + H <= wrapH - PAD;
    const cands = [
      ['right', box.boxRight + GAP, cy - H / 2],
      ['left', box.boxLeft - W - GAP, cy - H / 2],
      ['bottom', cx - W / 2, box.boxBottom + GAP],
      ['top', cx - W / 2, box.boxTop - H - GAP],
    ];
    for (const [name, l, t] of cands) {
      if (!coversCentre(l, t) && inside(l, t)) return { left: l, top: t, strategy: name };
    }
    /* 兜底：右侧夹取进容器（可能部分覆盖框，但保证可见可操作） */
    const l = Math.min(Math.max(PAD, box.boxRight + GAP), Math.max(PAD, wrapW - W - PAD));
    const t = Math.min(Math.max(PAD, cy - H / 2), Math.max(PAD, wrapH - H - PAD));
    return { left: l, top: t, strategy: 'fallback' };
  }

  /* ---------------- 定位 ---------------- */

  /** 由框的 0..1 矩形算容器像素矩形；与 selection-overlay.js#applyEl 同式 */
  function boxPixelRect(box, m) {
    const r = box.rect || { x: 0, y: 0, w: 0, h: 0 };
    return {
      boxLeft: m.left + r.x * m.D,
      boxTop: m.top + r.y * m.D,
      boxRight: m.left + (r.x + r.w) * m.D,
      boxBottom: m.top + (r.y + r.h) * m.D,
    };
  }

  function place(box) {
    const panel = $('text-float-panel');
    const wrap = $('canvas-wrap');
    if (!panel || !wrap) return;
    const wrapW = wrap.clientWidth, wrapH = wrap.clientHeight;
    if (!(wrapW > 0) || !(wrapH > 0)) return;     /* 布局未完成，等下次 sync */

    /* 宽度：内容多，给宽一点；窄容器自适应 */
    const W = Math.round(Math.min(MAX_W, Math.max(MIN_W, Math.min(MAX_W, wrapW * 0.32))));
    panel.style.width = W + 'px';

    /* ① 手动位置优先：用户拖过这个框的浮窗 → 就用他放的地方（clamp 进容器，
     *    因为容器尺寸可能已经变了）。这一条必须在前，否则相机回调会把窗口
     *    拽回贴框位，拖动等于无效。 */
    const manual = box && manualPos.get(box.id);
    if (manual) {
      const c = clampPos(manual.left, manual.top, W, wrapW, wrapH);
      panel.style.left = Math.round(c.left) + 'px';
      panel.style.top = Math.round(c.top) + 'px';
      panel.dataset.strategy = 'manual';
      return;
    }

    /* ② 没拖过 → 自动贴靠 */
    const m = NS.renderer && NS.renderer.getViewMetrics ? NS.renderer.getViewMetrics() : null;
    if (!m || !(m.D > 0)) return;
    if (lastH < 40) lastH = panel.offsetHeight || 320;
    const r = boxPixelRect(box, m);
    const p = pickPlacement(r, W, lastH, wrapW, wrapH);
    panel.style.left = Math.round(p.left) + 'px';
    panel.style.top = Math.round(p.top) + 'px';
    panel.dataset.strategy = p.strategy;
  }

  /* ---------------- 回显 ---------------- */

  function boxOf(state, boxId) {
    for (const l of (state.textLayers || [])) {
      for (const b of (l.boxes || [])) {
        if (b.id === boxId) return { layer: l, box: b };
      }
    }
    return null;
  }

  function fillTitle(box) {
    const t = $('tfp-title');
    if (!t) return;
    const name = box && (box.name || box.id);
    t.textContent = '文本框参数' + (name ? ' · ' + name : '');
  }

  /* ---------------- 对外接口 ---------------- */

  /**
   * 根据当前状态显示/定位/隐藏浮窗，并让 ui 回显字段值。
   * @param {object} state 应用状态（需要 textSelection / selectedBoxIds / textLayers）
   */
  function sync(state) {
    const panel = $('text-float-panel');
    if (!panel) return;
    if (!state) { hide(); return; }
    lastState = state;

    /* 清理已不存在的框的手动位置，避免 Map 随增删无限增长 */
    if (manualPos.size) {
      const alive = new Set();
      for (const l of (state.textLayers || [])) {
        for (const b of (l.boxes || [])) alive.add(b.id);
      }
      for (const k of Array.from(manualPos.keys())) {
        if (!alive.has(k)) manualPos.delete(k);
      }
    }

    const ids = state.selectedBoxIds || [];
    /* 多选 / 无选中 → 隐藏。
     * 关键：取消选中时必须**清除关闭抑制**，否则用户关掉浮窗后重新点这个框
     * 就再也打不开了（sync 一进来就命中抑制分支）。 */
    if (ids.length !== 1) {
      suppressedFor = null;
      hide();
      return;
    }
    const boxId = ids[0];
    if (suppressedFor && suppressedFor !== boxId) suppressedFor = null;
    if (suppressedFor === boxId) { hide(); return; }

    const hit = boxOf(state, boxId);
    if (!hit || !hit.layer || hit.layer.visible === false) { hide(); return; }

    boundBoxId = boxId;
    panel.hidden = false;
    panel.dataset.boxId = boxId;

    /* 内容由 ui.js 统一回显（它按 id 找控件，浮窗里的控件同样是这些 id） */
    if (NS.ui && NS.ui.updateTextPanel) NS.ui.updateTextPanel();
    fillTitle(hit.box);

    lastH = panel.offsetHeight || lastH;
    place(hit.box);
  }

  function hide() {
    const panel = $('text-float-panel');
    if (panel) panel.hidden = true;
    boundBoxId = null;
  }

  function isOpen() {
    const panel = $('text-float-panel');
    return !!(panel && !panel.hidden);
  }

  /* 相机缩放/平移后只更新位置（不重建 DOM、不回显），供 renderer 节流回调调用。
   * 拖动中必须直接 return：否则相机回调会和拖动同时写 left/top，表现为窗口抖动。 */
  function reposition(state) {
    if (dragState && dragState.active) return;
    if (!isOpen() || !state || !boundBoxId) return;
    const hit = boxOf(state, boundBoxId);
    if (!hit) { hide(); return; }
    place(hit.box);
  }

  /* 关闭按钮：抑制当前框，直到它被重新选中 */
  function bindClose() {
    const btn = $('tfp-close');
    if (!btn || btn.__bound) return;
    btn.__bound = true;
    btn.addEventListener('click', () => {
      suppressedFor = boundBoxId;
      hide();
    });
  }

  /* ---------------- 拖动 ---------------- */

  function currentLeftTop(panel) {
    return {
      left: parseFloat(panel.style.left) || 0,
      top: parseFloat(panel.style.top) || 0,
    };
  }

  function onPointerDown(e) {
    const panel = $('text-float-panel');
    if (!panel || panel.hidden || !boundBoxId) return;
    /* 关闭按钮等交互元素不触发拖动 */
    if (e.target && e.target.closest && e.target.closest('[data-no-drag]')) return;
    const cur = currentLeftTop(panel);
    dragState = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      originLeft: cur.left,
      originTop: cur.top,
      boxId: boundBoxId,
      moved: false,
      pointerId: e.pointerId,
    };
    try {
      if (panel.setPointerCapture && e.pointerId != null) panel.setPointerCapture(e.pointerId);
    } catch (err) { /* 捕获失败不影响拖动：move/up 仍会在 panel 上冒泡 */ }
    if (panel.style) panel.style.cursor = 'grabbing';
    if (e.preventDefault) e.preventDefault();
  }

  function onPointerMove(e) {
    if (!dragState || !dragState.active) return;
    const panel = $('text-float-panel');
    const wrap = $('canvas-wrap');
    if (!panel || !wrap) return;
    const dx = e.clientX - dragState.startX;
    const dy = e.clientY - dragState.startY;
    if (Math.abs(dx) >= CLICK_EPS || Math.abs(dy) >= CLICK_EPS) dragState.moved = true;
    const W = panel.offsetWidth || MAX_W;
    const c = clampPos(dragState.originLeft + dx, dragState.originTop + dy, W,
      wrap.clientWidth, wrap.clientHeight);
    panel.style.left = Math.round(c.left) + 'px';
    panel.style.top = Math.round(c.top) + 'px';
  }

  function onPointerUp(e, commit) {
    if (!dragState) return;
    const panel = $('text-float-panel');
    const st = dragState;
    dragState = null;
    if (panel) {
      if (panel.style) panel.style.cursor = '';
      try {
        if (panel.releasePointerCapture && st.pointerId != null) panel.releasePointerCapture(st.pointerId);
      } catch (err) { /* 忽略 */ }
    }
    /* pointercancel 是异常中断（如系统手势），不记忆位置 */
    if (!commit) return;
    if (!st.moved) return;                     /* 位移 < 3px：视为点击，不改位置 */
    if (panel && st.boxId) {
      manualPos.set(st.boxId, currentLeftTop(panel));
      panel.dataset.strategy = 'manual';
    }
  }

  /** 安装标题栏拖动监听（幂等）。main 在 syncFloatPanel 里调用。 */
  function bindDrag() {
    if (dragBound) return;
    const panel = $('text-float-panel');
    if (!panel) return;
    const head = panel.querySelector ? panel.querySelector('.tfp-head') : null;
    if (!head) return;
    dragBound = true;
    head.addEventListener('pointerdown', onPointerDown);
    /* move / up 挂在 panel 上：setPointerCapture 后事件目标仍在 panel */
    panel.addEventListener('pointermove', onPointerMove);
    panel.addEventListener('pointerup', e => onPointerUp(e, true));
    panel.addEventListener('pointercancel', e => onPointerUp(e, false));
    /* 双击标题栏：清除该框的手动位置，回到自动贴靠 */
    head.addEventListener('dblclick', () => {
      if (boundBoxId) resetPos(boundBoxId);
    });
  }

  /** 清除某框的手动位置 → 下次 sync/place 回到自动贴靠 */
  function resetPos(boxId) {
    if (!boxId) return;
    manualPos.delete(boxId);
    if (boundBoxId === boxId) {
      const hit = lastState && boxOf(lastState, boxId);
      if (hit) place(hit.box);
    }
  }

  /* sync 时记录 state，供 resetPos 重新定位用 */

  NS.textFloatPanel = {
    sync, hide, isOpen, reposition, bindClose, bindDrag, resetPos,
    pickPlacement, clampPos,
    _test: { boxPixelRect, GAP, PAD, MIN_W, MAX_W, HEAD_H, CLICK_EPS,
      manualPos, getDragState: () => dragState },
  };
})();
