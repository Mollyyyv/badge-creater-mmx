# P1 任务卡（可直接开工）

## P1-1 `patternBoxGeometry()` 纯函数

**目标**：框的尺寸与旋转角解耦。

**根因**：`pattern-overlay.js:92-96` 用 `renderer.extentOf()` 的 AABB 当框宽高 → 45° 时 +41%。

**改动文件**：`js/pattern-overlay.js`

**步骤**：
1. 在文件内新增（模块级，可被测试抽取）：
   ```js
   function patternBoxGeometry(wt, radiusUv, m) {
     if (!wt || !m || !(m.D > 0)) return null;
     const r = Math.min(0.5, Math.max(0.05, Number(radiusUv) || 0.5));
     const s = Number(wt.scale) || 1;
     const ux = 0.5 + (Number(wt.x) || 0) / 2048;
     const uy = 0.5 + (Number(wt.y) || 0) / 2048;
     const cx = m.left + ux * m.D;
     const cy = m.top + uy * m.D;
     const d = Math.max(1, 2 * r * s * m.D);
     return { left: cx - d / 2, top: cy - d / 2, w: d, h: d, cx, cy };
   }
   ```
2. 挂到导出：`NS.patternOverlay = { init, sync, rotationFromDrag, patternBoxGeometry };`

**验收**：R1–R7（01 册第 7 章）。

---

## P1-2 sync() 改用新几何

**目标**：框定位不再依赖 AABB。

**根因**：`pattern-overlay.js:90-106` 整段几何计算。

**改动文件**：`js/pattern-overlay.js`

**步骤**：把 `:90-106` 替换为：
```js
const r = (ap.sdf && ap.sdf.res)
  ? Math.min(0.5, Math.max(0.05, ap.sdf.badgeRadiusPx / ap.sdf.res))
  : 0.5;
const wt = (typeof worldTransform === 'function') ? worldTransform(ap) : ap.transform;
const g = patternBoxGeometry(wt, r, m);
if (!g) { box.style.display = 'none'; setGripVisible(false); activeId = null; return; }
cx = g.cx; cy = g.cy;
activeId = ap.id;
box.style.display = 'block';
box.style.left = g.left + 'px';
box.style.top = g.top + 'px';
box.style.width = g.w + 'px';
box.style.height = g.h + 'px';
box.style.transform = 'rotate(' + (wt.rotation || 0) + 'deg)';
setGripVisible(true);
```

**验收**：S1/S2/S3；R11（`extentOf` 不再参与框宽高）。

---

## P1-3 rAF 合并 + 视觉反馈

**目标**：高频指针下不重复 sync；拖拽有明确视觉反馈。

**改动文件**：`js/pattern-overlay.js`、`css/style.css`

**步骤**：
1. `bindGrip()` 的 `move`/`up` 改为 rAF 合并：
   ```js
   let rafPending = 0, pendingDeg = null;
   const flush = () => {
     rafPending = 0;
     if (pendingDeg == null) return;
     const d = pendingDeg; pendingDeg = null;
     handlers.onSetPatternTransform(id, { rotation: d }, { merge: true });
   };
   const move = ev => {
     pendingDeg = rotationFromDrag(r0, a0, angleOf(ev.clientX, ev.clientY), ev.shiftKey);
     if (!rafPending) rafPending = requestAnimationFrame(flush);
   };
   const up = () => {
     if (rafPending) { cancelAnimationFrame(rafPending); }
     flush();
     ...
   };
   ```
2. `pointerdown` 加 `rotGrip.classList.add('grabbing')`；`up` 移除。
3. CSS：
   ```css
   .pattern-rot-hit.grabbing { cursor: grabbing; }
   .pattern-sel-box.rotating { border-width: 2px; }
   ```

**验收**：S4/S5/S6/S7；R8–R10。

---

## 依赖与并行

```
P1-1 (纯函数) ──► P1-2 (sync 接入) ──► P1-3 (rAF + 视觉)
                                        └── 测试可并行写
```

## P1 退出标准

- [ ] `patternBoxGeometry` 存在且导出。
- [ ] `pattern-overlay.js` 中**不再出现** `extentOf` 参与框宽高计算。
- [ ] `cx/cy` 来自几何函数，不来自 AABB。
- [ ] rAF 合并在 `up` 时保证最后一次角度写入。
- [ ] `test-pattern-rotation.cjs` 全绿（R1–R11）。
- [ ] 59 个既有测试文件仍全绿。

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-01 | 初稿 |
