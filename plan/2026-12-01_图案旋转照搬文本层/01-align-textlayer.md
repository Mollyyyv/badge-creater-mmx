# 01 · 与文本层逐项对齐的实现映射

> 文档状态：v1.0（2026-12-01）
> 定位：承接总册第 4 章，本册是唯一的实现投影
> 范围：`pattern-overlay.js` 的柄结构、中心捕获、角度计算、拖拽期与结束行为
> 与总册关系：决策以总册 2.3 为准

## 0. 结论先行

**不做任何自研几何。** 逐项复制 `selection-overlay.js` 的三段代码：

| 段 | 文本层原文位置 | 复制到 |
| --- | --- | --- |
| 柄的 DOM 结构 | `selection-overlay.js:428-450` | `pattern-overlay.js#ensureRoot` |
| 中心捕获（down 时） | `selection-overlay.js:541-557` | `pattern-overlay.js#bindGrip` 的 pointerdown |
| 拖拽 + 结束 | `selection-overlay.js:587-676` | `pattern-overlay.js#bindGrip` 的 onMove/finish |

## 1. 对照表（逐项）

### 1.1 DOM 结构

| 文本层 | 图案层（本方案） |
| --- | --- |
| `el = .box-hit`，带 `transform:rotate()` | `root = .pattern-sel-box`，带 `transform:rotate()` |
| `rot.className = 'handle h-rot'` | `rotGrip.className = 'pattern-rot-hit'` |
| `rot.title = '拖拽旋转（Shift 15° 吸附）'` | 同文字 |
| `el.appendChild(rot)` | `root.appendChild(rotGrip)` |
| 同样 append `rot-line` / `rot-center` / `box-readout` | `pattern-rot-line` / `pattern-rot-center` / `pattern-rot-readout` |

### 1.2 CSS

| 属性 | 文本层 `.h-rot` | 图案层 `.pattern-rot-hit` |
| --- | --- | --- |
| `left` | `calc(50% - 10px)` | 同 |
| `top` | `-34px` | 同 |
| `width/height` | `20px` | 同 |
| `border-radius` | `50%` | 同 |
| `background` | `#2F6FED` | 同 |
| `border` | `2px solid #fff` | 同 |
| `::after` | `content:'↻'` | 同 |
| `::before` | `inset:-8px`（命中 36px） | 同 |

`rot-line`：`left:50%; top:-22px; width:1px; height:22px`。
`readout`：`left:50%; bottom:-24px; transform:translateX(-50%)`。

### 1.3 中心捕获

```js
/* 文本层 selection-overlay.js:541-557 的同款逻辑 */
let centerPx;
const fallbackCenter = () => {
  const m = NS.renderer && NS.renderer.getViewMetrics ? NS.renderer.getViewMetrics() : null;
  const wtx = (typeof worldTransform === 'function') ? worldTransform(ap) : ap.transform;
  const rr = ap.sdf && ap.sdf.res
    ? Math.min(0.5, Math.max(0.05, ap.sdf.badgeRadiusPx / ap.sdf.res)) : 0.5;
  const gg = m ? patternBoxGeometry(wtx, rr, m) : null;
  return gg ? { x: gg.cx, y: gg.cy } : { x: e.clientX, y: e.clientY };
};
try {
  const r = root.getBoundingClientRect();
  centerPx = (r.width > 0 && r.height > 0)
    ? { x: r.left + r.width / 2, y: r.top + r.height / 2 }
    : fallbackCenter();
} catch (err) { centerPx = fallbackCenter(); }
```

**关键**：`centerPx` 只在 `pointerdown` 计算一次，全程不变。

### 1.4 角度

```js
const angleOfPt = (px, py) => Math.atan2(px - centerPx.x, -(py - centerPx.y)) * 180 / Math.PI;
const startPointer = angleOfPt(e.clientX, e.clientY);
const startRotation = ap.transform.rotation || 0;

// onMove
const cur = angleOfPt(pt.x, pt.y);
const deg = rotationFromDrag(startRotation, startPointer, cur, ev.shiftKey);
// = normalizeDeg(startRotation + normalizeDeg(cur - startPointer))
```

### 1.5 拖拽期与结束

```js
// onMove：只改 DOM，不碰模型
const deg = rotationFromDrag(startRotation, startPointer, angleOfPt(pt.x, pt.y), ev.shiftKey);
previewDeg = deg;
if (root) root.style.transform = 'rotate(' + deg + 'deg)';
if (rotReadout) rotReadout.textContent = Math.round(deg) + '°';

// pointerup：一次写回 + 全量重绘
handlers.onSetPatternTransform(id, { rotation: previewDeg }, { merge: true });
handlers.onEndGesture && handlers.onEndGesture();
handlers.onSyncAll && handlers.onSyncAll();

// pointercancel：丢弃预览，DOM 回原角度
if (root) root.style.transform = 'rotate(' + startRotation + 'deg)';
```

## 2. 需要删除的旧逻辑

| 删除项 | 原因 |
| --- | --- |
| `GRIP_ARM` / `gripArmFor` / `gripPos` / `ARM_MIN` / `ARM_MAX` / `ARM_GAP` | 不再自研臂长 |
| `sync()` 中的柄定位代码块（`gp = gripPos(...)` 等） | 交给 CSS |
| `onMove` 中的 `centerOf()` 实时计算 | 改为 down 时固定 |
| `accDeg` / `lastA` 累计状态 | 改为 `rotationFromDrag(startRotation, startPointer, cur)` |
| `syncPatternSlotLight`（若仅被此处使用） | 拖拽期不再触碰渲染器 |

## 3. 保留的部分

| 保留项 | 原因 |
| --- | --- |
| `patternBoxGeometry()` | 仍用于 `sync()` 定位**虚线框本身**（框尺寸恒定、不随角度胀缩的修复） |
| `rotationFromDrag()`（含 `normalizeDeg`） | 与文本层同一函数 |
| 整体态不显示框与柄 | Q6b 拍板 |
| `.rotating` 类与 CSS | 视觉反馈 |

## 4. 验收

| 编号 | 断言 |
| --- | --- |
| C1 | 柄的父节点是 `.pattern-sel-box`（不是 host） |
| C2 | 柄 CSS 为 `left:calc(50% - 10px); top:-34px`（源码断言） |
| C3 | 源码中不存在 `GRIP_ARM` / `gripArmFor` / `gripPos` |
| C4 | `onMove` 中不出现 `onSetPatternTransform` 调用 |
| C5 | `pointerup` 中出现 `onSetPatternTransform` + `onSyncAll` |
| C6 | 中心来自 `getBoundingClientRect`，且有 `fallbackCenter` 兜底 |
| C7 | 拖拽 5 次 pointermove 后，模型中 `transform.rotation` **仍为初值** |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-01 | 初稿 |
