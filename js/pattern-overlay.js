/*!
 * pattern-overlay.js — 图案选中虚线框（AABB）+ 旋转手柄
 *
 * 交互契约（与文本层 selection-overlay 一致）：
 *   · 虚线框显示当前选中图案的变换包围盒，并随图案一起旋转；
 *   · 旋转柄是框的**子元素** → 天然跟随框的 transform:rotate() 绕中心转动，无需 JS 重定位；
 *   · 旋转用 NS.textGesture.rotationFromDrag（增量累加）→ 按下不跳角，Shift 吸附 15°；
 *   · 缩放不做手柄：滚轮等比缩放（main.zoomLayersAt）；
 *   · 整体编辑态（patternEditTarget === 'group'）不显示框与柄：整体层不做整体旋转。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};
  let getState = null;
  let handlers = null;
  let worldTransform = null;   // (item) => 合成后的世界变换（整体 ⊕ 单项）
  let root = null;
  let rotGrip = null;
  let rotLine = null;
  let rotCenter = null;
  let rotReadout = null;   // 角度读数（拖拽时显示）
  let activeId = null;
  let lastGeomKey = '';    // 上次写入 style 的几何键（相同则跳过写入）
  let hostEl = null;       // 当前宿主

  /* 柄的定位完全交给 CSS（与文本层 .h-rot 同款）：
   *   left: calc(50% - 10px); top: -34px
   * 因此不再需要任何臂长计算，也不再需要 cx/cy 模块变量。 */

  function normalizeDeg(a) { a = ((a % 360) + 360) % 360; return a > 180 ? a - 360 : a; }

  /* 宿主校验：所有元素必须仍挂在文档里的 host 上。
   * init() 早于 UI 重建时，缓存的节点可能指向已被移除的旧节点 →
   * 所有 sync 都作用在游离 DOM 上，表现为「框永远不出现」。 */
  function ensureRoot() {
    const host = document.getElementById('sel-overlay') || document.getElementById('canvas-wrap');
    if (!host) return null;
    if (root && root.parentNode === host && hostEl === host) return root;
    hostEl = host;
    if (!root) {
      root = document.createElement('div');
      root.className = 'pattern-sel-box';
      /* 与文本层 .box-hit 完全同构：柄/线/读数都是框的子元素，
       * 因此随框的 transform:rotate() 一起转 —— 这是用户要的手感。 */
      rotLine = document.createElement('div');
      rotLine.className = 'pattern-rot-line';
      rotCenter = document.createElement('div');
      rotCenter.className = 'pattern-rot-center';
      rotGrip = document.createElement('div');
      rotGrip.className = 'pattern-rot-hit';
      rotGrip.title = '拖拽旋转（Shift 15° 吸附）';
      rotReadout = document.createElement('div');
      rotReadout.className = 'pattern-rot-readout';
      root.appendChild(rotLine);
      root.appendChild(rotCenter);
      root.appendChild(rotGrip);
      root.appendChild(rotReadout);
      bindGrip();
    } else if (rotGrip && !rotGrip.__bound) {
      bindGrip();
    }
    host.appendChild(root);
    return root;
  }

  function activePattern(st) {
    if (!st || !Array.isArray(st.patternItems)) return null;
    return st.patternItems.find(p => p.id === st.activePatternId) || null;
  }

  function setGripVisible(on) {
    const d = on ? 'block' : 'none';
    if (rotGrip) rotGrip.style.display = d;
    if (rotCenter) rotCenter.style.display = d;
    if (rotLine) rotLine.style.display = d;
    /* 读数为纯信息展示，仅在拖拽中（.rotating）由 CSS 显示 */
    if (!on && rotReadout) rotReadout.style.display = 'none';
  }

  /* 图案虚线框几何：尺寸与旋转角**解耦**（唯一几何来源）。
   *
   * 不能用 renderer.extentOf() 的返回值当框宽高：那是「旋转后的 AABB」，
   * 半边长 = r·|cos| + r·|sin|，45° 时会胀到 1.414 倍 —— 框在旋转中忽大忽小。
   * 正确做法（与文本层 selection-overlay.applyEl 一致）：
   *   尺寸 = 未旋转直径；位置 = 图案中心；旋转只作用于 CSS transform。
   *
   * @param {{x,y,scale,rotation}} wt 世界变换（整体 ⊕ 单项）
   * @param {number} radiusUv         内容半径（UV，0.05..0.5）
   * @param {{D,left,top}} m          视图度量
   * @returns {{left,top,w,h,cx,cy}|null}
   */
  function patternBoxGeometry(wt, radiusUv, m) {
    if (!wt || !m || !(m.D > 0)) return null;
    /* 注意：不能用 Number(radiusUv) || 0.5 —— 0 是 falsy，会被误判成「未提供」
     * 而回落到 0.5，导致 radiusUv=0 无法被 clamp 到 0.05。 */
    const rv = Number(radiusUv);
    const r = Math.min(0.5, Math.max(0.05, Number.isFinite(rv) ? rv : 0.5));
    const s = Number.isFinite(Number(wt.scale)) ? Number(wt.scale) : 1;
    /* 图案中心：只依赖位移，与 rotation 无关 */
    const ux = 0.5 + (Number(wt.x) || 0) / 2048;
    const uy = 0.5 + (Number(wt.y) || 0) / 2048;
    const cx0 = m.left + ux * m.D;
    const cy0 = m.top + uy * m.D;
    /* 未旋转直径（注意：不含 |cos|+|sin|） */
    const d = Math.max(1, 2 * r * s * m.D);
    return { left: cx0 - d / 2, top: cy0 - d / 2, w: d, h: d, cx: cx0, cy: cy0 };
  }

  function sync() {
    const st = getState && getState();
    const m = NS.renderer && NS.renderer.getViewMetrics ? NS.renderer.getViewMetrics() : null;
    const box = ensureRoot();
    if (!box) return;
    /* 渲染器未就绪 / 无状态：显式隐藏，避免残留上一次的框与柄 */
    if (!st || !m) {
      box.style.display = 'none';
      setGripVisible(false);
      activeId = null;
      return;
    }
    const ap = activePattern(st);
    /* 框与柄只在「图案层 + 单项编辑 + 有可见图案」时出现。
     * 整体态（'group'）不画框：整体层不做整体旋转，框没有明确的语义锚点。 */
    const show = ap && ap.visible !== false && ap.sdf
      && st.layerMode === 'pattern' && st.patternEditTarget === 'item';
    if (!show) {
      box.style.display = 'none';
      setGripVisible(false);
      activeId = null;
      return;
    }
    const r = ap.sdf && ap.sdf.res
      ? Math.min(0.5, Math.max(0.05, ap.sdf.badgeRadiusPx / ap.sdf.res))
      : 0.5;
    const wt = (typeof worldTransform === 'function') ? worldTransform(ap) : ap.transform;
    const g = patternBoxGeometry(wt, r, m);
    if (!g) {
      box.style.display = 'none';
      setGripVisible(false);
      activeId = null;
      return;
    }
    activeId = ap.id;
    if (box.style.display !== 'block') box.style.display = 'block';
    /* 几何/角度都未变时不写 style：拖拽中每次 pointermove 都会调 sync，
     * 无变化仍写 style 会触发浏览器样式重算，拖慢旋转手感。
     * 注意：拖拽期间 sync 不应被调用（旋转只改 DOM），此处的 transform 写入
     * 只服务于「非拖拽」场景（选中、面板滑块、撤销等）。 */
    const key = g.left + '|' + g.top + '|' + g.w + '|' + g.h + '|' + (wt.rotation || 0);
    if (key !== lastGeomKey) {
      lastGeomKey = key;
      box.style.left = g.left + 'px';
      box.style.top = g.top + 'px';
      box.style.width = g.w + 'px';
      box.style.height = g.h + 'px';
      /* 框随图案旋转；柄/线/读数都是框的子元素 → 一并旋转（与文本层一致） */
      box.style.transform = 'rotate(' + (wt.rotation || 0) + 'deg)';
      if (rotReadout) rotReadout.textContent = Math.round(wt.rotation || 0) + '°';
    }
    setGripVisible(true);
  }

  /* 角度工具：直接复用文本层的 rotationFromDrag，保证「和文本层一样」。
   * 注意 atan2 的约定必须与 text-gesture.angleOf 一致：atan2(dx, -dy)，
   * 即 0° = 正上方、顺时针为正。 */
  function rotationFromDrag(startRot, startPointer, currentPointer, snap) {
    const TG = NS.textGesture;
    if (TG && typeof TG.rotationFromDrag === 'function') {
      return TG.rotationFromDrag(startRot, startPointer, currentPointer, snap);
    }
    /* 兜底：与 text-gesture 等价的内置实现 */
    let a = normalizeDeg((Number(startRot) || 0) + normalizeDeg(currentPointer - startPointer));
    if (snap) a = normalizeDeg(Math.round(a / 15) * 15);
    return a;
  }

  function bindGrip() {
    if (!rotGrip || rotGrip.__bound) return;
    rotGrip.__bound = true;
    rotGrip.addEventListener('pointerdown', e => {
      if (!activeId) return;
      e.preventDefault(); e.stopPropagation();
      try { rotGrip.setPointerCapture(e.pointerId); } catch (err) { /* 旧浏览器退回 document 监听 */ }
      const id = activeId;
      const st = getState && getState();
      const ap = activePattern(st);
      if (!ap) return;
      const pid = e.pointerId;
      const r0 = ap.transform.rotation || 0;
      if (handlers.onBeginGesture) handlers.onBeginGesture('图案旋转');
      if (rotGrip) rotGrip.classList.add('grabbing');
      if (root) root.classList.add('rotating');

      /* ── 与文本层 selection-overlay 完全一致的采样方式 ──
       * 1) 在 document 捕获阶段监听：手指/鼠标快速移出柄的矩形也不丢事件；
       * 2) 每次 pointermove 立即写回，不做 rAF 合并、不做时间节流
       *    （写回只改该图案槽的 3 个 uniform，成本远低于一帧预算）；
       * 3) 用 getCoalescedEvents() 取回被浏览器合并的中间样本中的最后一个，
       *    快速甩动时轨迹不丢。 */
      const lastPointOf = ev => {
        if (typeof ev.getCoalescedEvents === 'function') {
          try {
            const list = ev.getCoalescedEvents();
            if (list && list.length) {
              const last = list[list.length - 1];
              if (last && typeof last.clientX === 'number') return { x: last.clientX, y: last.clientY };
            }
          } catch (err) { /* 忽略，退回主事件坐标 */ }
        }
        return { x: ev.clientX, y: ev.clientY };
      };
      /* ── 旋转中心：与文本层一致，pointerdown 时用真实 DOM 中心捕获一次，
       * 全程不再变化。此前每帧重算 + 拖拽中实时改模型，导致
       * 「onMove 写 angle → sync() 又把模型角度覆写回 DOM」互相打架，
       * 表现为抖动与反向。 ── */
      const fallbackCenter = () => {
        const mm = NS.renderer && NS.renderer.getViewMetrics ? NS.renderer.getViewMetrics() : null;
        const wtx = (typeof worldTransform === 'function') ? worldTransform(ap) : ap.transform;
        const rr = ap.sdf && ap.sdf.res
          ? Math.min(0.5, Math.max(0.05, ap.sdf.badgeRadiusPx / ap.sdf.res)) : 0.5;
        const gg = mm ? patternBoxGeometry(wtx, rr, mm) : null;
        return gg ? { x: gg.cx, y: gg.cy } : { x: e.clientX, y: e.clientY };
      };
      let centerPx;
      try {
        const rb = root.getBoundingClientRect();
        centerPx = (rb.width > 0 && rb.height > 0)
          ? { x: rb.left + rb.width / 2, y: rb.top + rb.height / 2 }
          : fallbackCenter();
      } catch (err) { centerPx = fallbackCenter(); }
      const angleOfPt = (px, py) => Math.atan2(px - centerPx.x, -(py - centerPx.y)) * 180 / Math.PI;
      const startPointer = angleOfPt(e.clientX, e.clientY);
      const startRotation = r0;

      /* 拖拽期只更新虚线框，**不碰模型、不碰渲染器**（文本层同款）。
       * 角度用 rotationFromDrag(startRotation, startPointer, cur)：
       * 三个输入全部在 down 时锁定，逐帧从起点重算 —— 不依赖累加状态，
       * 因此不会因模型被实时改写而漂移。 */
      let previewDeg = startRotation;
      const applyPreview = deg => {
        previewDeg = deg;
        if (root) root.style.transform = 'rotate(' + deg + 'deg)';
        if (rotReadout) rotReadout.textContent = Math.round(deg) + '°';
      };

      const onMove = ev => {
        if (pid != null && ev.pointerId != null && ev.pointerId !== pid) return;
        const pt = lastPointOf(ev);
        /* 中心点保护：指针贴近旋转中心时 atan2 抖动剧烈，跳过本帧 */
        if (Math.hypot(pt.x - centerPx.x, pt.y - centerPx.y) < 4) return;
        const cur = angleOfPt(pt.x, pt.y);
        applyPreview(rotationFromDrag(startRotation, startPointer, cur, ev.shiftKey));
      };
      const finish = commit => {
        if (rotGrip) rotGrip.classList.remove('grabbing');
        if (root) root.classList.remove('rotating');
        if (commit) {
          /* 松手才写模型：一次写入 = 一步撤销，图案一次性到位 */
          handlers.onSetPatternTransform(id, { rotation: normalizeDeg(previewDeg) }, { merge: true });
          if (handlers.onEndGesture) handlers.onEndGesture();
          if (handlers.onSyncAll) handlers.onSyncAll();
        } else {
          /* 取消：DOM 回到按下时的角度，模型始终未被修改 */
          if (root) root.style.transform = 'rotate(' + startRotation + 'deg)';
          if (rotReadout) rotReadout.textContent = Math.round(startRotation) + '°';
          if (handlers.onEndGesture) handlers.onEndGesture();
        }
        document.removeEventListener('pointermove', onMove, true);
        document.removeEventListener('pointerup', onUp, true);
        document.removeEventListener('pointercancel', onCancel, true);
      };
      const onUp = () => finish(true);
      const onCancel = () => finish(false);
      document.addEventListener('pointermove', onMove, true);
      document.addEventListener('pointerup', onUp, true);
      document.addEventListener('pointercancel', onCancel, true);
    });
  }

  function init(opts) {
    getState = opts && opts.getState;
    handlers = opts && opts.handlers;
    worldTransform = opts && opts.worldTransform;
    ensureRoot();   // 内部会按需创建并绑定旋转柄
  }

  NS.patternOverlay = {
    init, sync, rotationFromDrag, patternBoxGeometry,
  };
})();
