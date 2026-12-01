# P1 任务卡（可直接开工）

## P1-1 恢复柄为框的子元素 + CSS 对齐

**目标**：柄的 DOM 与 CSS 与文本层逐项一致。

**根因**：上一版把柄挂 host、方位固定、JS 算坐标，与文本层不同（总册 2.2）。

**改动文件**：`js/pattern-overlay.js`、`css/style.css`

**步骤**：
1. `ensureRoot()` 中把柄/线/读数改为 `root.appendChild(...)`：
   ```js
   root.appendChild(rotLine);
   root.appendChild(rotCenter);
   root.appendChild(rotGrip);
   root.appendChild(rotReadout);
   host.appendChild(root);   // 只挂框
   ```
2. 删除 `GRIP_ARM` / `ARM_MIN` / `ARM_MAX` / `ARM_GAP` / `gripArmFor` / `gripPos`。
3. `sync()` 删除整个「柄定位」代码块（`const gp = gripPos(...)` 到读数 top 赋值）。
4. CSS `.pattern-rot-hit` 恢复为：
   ```css
   .pattern-rot-hit {
     position: absolute; left: calc(50% - 10px); top: -34px;
     width: 20px; height: 20px; border-radius: 50%;
     background: #2F6FED; border: 2px solid #fff;
     cursor: grab; z-index: 6; pointer-events: auto; display: none;
   }
   ```
   `.pattern-rot-line`：`left:50%; top:-22px; width:1px; height:22px`。
   `.pattern-rot-readout`：`left:50%; bottom:-24px; transform:translateX(-50%)`。

**验收**：C1、C2、C3；S1。

---

## P1-2 中心改为 down 时捕获

**目标**：与文本层一致（`getBoundingClientRect` 中心，一次固定）。

**根因**：当前每帧 `centerOf()` 重算（总册 2.2）。

**改动文件**：`js/pattern-overlay.js`

**步骤**：`bindGrip` 的 pointerdown 中：
```js
const fallbackCenter = () => {
  const m = NS.renderer && NS.renderer.getViewMetrics ? NS.renderer.getViewMetrics() : null;
  const wtx = (typeof worldTransform === 'function') ? worldTransform(ap) : ap.transform;
  const rr = ap.sdf && ap.sdf.res
    ? Math.min(0.5, Math.max(0.05, ap.sdf.badgeRadiusPx / ap.sdf.res)) : 0.5;
  const gg = m ? patternBoxGeometry(wtx, rr, m) : null;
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
const startRotation = ap.transform.rotation || 0;
```
删除 `centerOf()` 及 `onMove` 中的调用。

**验收**：C6；S2。

---

## P1-3 角度改用文本层口径

**目标**：`rotationFromDrag(startRotation, startPointer, cur, shift)`。

**根因**：当前用 `accDeg` 逐帧累加。

**改动文件**：`js/pattern-overlay.js`

**步骤**：`onMove` 中：
```js
const deg = rotationFromDrag(startRotation, startPointer, angleOfPt(pt.x, pt.y), ev.shiftKey);
```
删除 `accDeg` / `lastA`。

**验收**：S5（复用 A1–A7）。

---

## P1-4 拖拽仅改 DOM，松手落地

**目标**：拖拽期不碰模型与渲染器；`pointerup` 一次性写回。

**根因**：当前每次 move 调 `onSetPatternTransform` + `syncPatternSlotLight` → 卡顿。

**改动文件**：`js/pattern-overlay.js`

**步骤**：
1. `onMove` 只做：
   ```js
   previewDeg = deg;
   if (root) root.style.transform = 'rotate(' + deg + 'deg)';
   if (rotReadout) rotReadout.textContent = Math.round(deg) + '°';
   ```
2. `finish(commit)` 中：
   ```js
   if (commit) {
     handlers.onSetPatternTransform(id, { rotation: previewDeg }, { merge: true });
     handlers.onEndGesture && handlers.onEndGesture();
     handlers.onSyncAll && handlers.onSyncAll();
   } else {
     if (root) root.style.transform = 'rotate(' + startRotation + 'deg)';
     handlers.onEndGesture && handlers.onEndGesture();
   }
   ```
3. `pointerup` → `finish(true)`；`pointercancel` → `finish(false)`。

**验收**：C4、C5、C7；S3、S4。

---

## P1-5 收尾

**目标**：删除死代码，更新测试。

**步骤**：
1. 若 `syncPatternSlotLight` 无其他调用方，删除（`main.js`）。
2. `test-pattern-rotation.cjs`：
   - B 系列（臂长）改为 C 系列（结构对齐）。
   - 保留 A 系列（角度数学）、框几何系列。
3. 60 个测试文件全绿。

**验收**：S6。

---

## 依赖与并行

```
P1-1 (结构) ──► P1-2 (中心) ──► P1-3 (角度) ──► P1-4 (拖拽/落地) ──► P1-5 (收尾)
```

严格串行：每一步都改同一个 `bindGrip` 函数。

## P1 退出标准

- [ ] 柄是 `.pattern-sel-box` 的子元素。
- [ ] 源码中无 `GRIP_ARM` / `gripArmFor` / `gripPos` / `accDeg`。
- [ ] `onMove` 中无 `onSetPatternTransform`。
- [ ] `pointerup` 中有 `onSetPatternTransform` + `onSyncAll`。
- [ ] 中心来自 `getBoundingClientRect`。
- [ ] C1–C7 全绿；A 系列保留；60 文件全绿。

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-01 | 初稿 |
