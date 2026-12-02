# 分册 02：浮窗自由拖动与位置记忆

- 归属阶段：P2
- Owner：**I**（交互）
- 上游契约：[`00-master.md`](./00-master.md) §3.1、§3.2
- 状态：待评审

---

## 1. 目标

浮窗可用鼠标自由拖到画布任意位置；拖动后的位置按框记住，切走再切回保持不变。

---

## 2. 根因（带位置）

| 编号 | 事实 | 位置 |
| --- | --- | --- |
| F1 | 每次 `sync` / `reposition` 都重算位置 | `js/text-float-panel.js#place()` 调 `pickPlacement` |
| F2 | 无任何手动位置通道 | 模块内只有 `suppressedFor` / `boundBoxId` / `lastH` 三个状态 |
| F3 | 相机变化会回调 `reposition` | `js/main.js` 注册 `NS.renderer.setCameraChangeCallback(() => …reposition(state))` |
| F4 | 标题栏已是独立元素 | `.tfp-head`，内含标题与关闭按钮 |

---

## 3. 设计

### 3.1 状态

```js
/* 每框的手动位置（内存级，不落盘 —— 总册 D3） */
const manualPos = new Map();     // boxId -> {left, top}

/* 拖动会话 */
let dragState = null;            // {active, startX, startY, originLeft, originTop, boxId, moved}
const CLICK_EPS = 3;             // 位移 < 3px 视为点击，不记为拖动
```

### 3.2 定位优先级（改动 `place()`）

```js
function place(box) {
  const panel = $('text-float-panel');
  const wrap = $('canvas-wrap');
  // …容器/度量校验同现状…

  const W = panelWidth(wrap);              // 现状逻辑保留
  const manual = box && manualPos.get(box.id);
  if (manual) {
    /* ① 手动位置优先：直接 clamp 进容器（容器尺寸可能已变） */
    const c = clampPos(manual.left, manual.top, W, wrap.clientWidth, wrap.clientHeight);
    panel.style.width = W + 'px';
    panel.style.left = Math.round(c.left) + 'px';
    panel.style.top = Math.round(c.top) + 'px';
    panel.dataset.strategy = 'manual';
    return;
  }
  /* ② 否则自动贴靠（现状逻辑不变） */
  // …pickPlacement…
}
```

**为什么手动优先**：【决策】用户选定。若自动优先，拖动后下一次相机回调会把窗口拽回贴框位，拖动等于无效。

### 3.3 clamp 规则

```js
function clampPos(left, top, W, wrapW, wrapH) {
  const maxL = Math.max(0, wrapW - W);
  const maxT = Math.max(0, wrapH - HEAD_H);   // 标题栏必须留在容器内
  return {
    left: Math.min(Math.max(0, left), maxL),
    top: Math.min(Math.max(0, top), maxT),
  };
}
```

- **左/上**：不小于 0
- **右**：整块宽不超出容器（否则内容被切掉）
- **下**：只保证标题栏可见（浮窗可能比容器高，`max-height` 已限制，此处保守取 `wrapH - HEAD_H`）

> 【事实】已用 8 条几何用例预演，S3/S4/S6 全部可达（见 §6 验收来源）。

### 3.4 拖动交互

| 事件 | 处理 |
| --- | --- |
| `pointerdown` on `.tfp-head` | 若 `e.target.closest('[data-no-drag]')`（关闭按钮）→ 忽略；否则 `setPointerCapture`，记录起点与当前 left/top |
| `pointermove` | `left = originLeft + (clientX - startX)`、`top` 同理 → `clampPos` → 写样式；累计位移 ≥ `CLICK_EPS` 时 `moved = true` |
| `pointerup` | `releasePointerCapture`；`moved` 为真 → `manualPos.set(boxId, {left, top})`，`dataset.strategy='manual'` |
| `pointercancel` | 同 up，但**不写** `manualPos`（异常中断不记忆位置） |

**关键：拖动中抑制相机回调**

```js
function reposition(state) {
  if (dragState && dragState.active) return;   /* 拖动时相机回调不得插手 */
  // …现状逻辑…
}
```

不加这句，缩放画布或 `tick` 触发 `reposition` 会与拖动同时写 `left/top`，表现为窗口抖动。

### 3.5 生命周期清理

| 时机 | 动作 |
| --- | --- |
| 框被删除 | `sync()` 里遍历 `manualPos` 的 key，不在当前所有框中则 `delete`（顺带 prune，避免 Map 随删除无限增长） |
| 双击标题栏 | `manualPos.delete(boxId)` → 回到自动贴靠（Q1 的无 UI 兜底） |
| 切换框 | **不动** `manualPos`（每框独立记忆，这是 S4 的要求） |

### 3.6 视觉反馈

| 状态 | 光标 | 其他 |
| --- | --- | --- |
| 标题栏悬停 | `cursor: grab` | — |
| 拖动中 | `cursor: grabbing` | `user-select: none`（防止拖出一片文字选区） |

---

## 4. 验收

| 编号 | 判据 | 方法 |
| --- | --- | --- |
| B1 | `pointerdown` + `move` 100px → `panel.style.left` 增加 100 | 假 DOM 行为测试 |
| B2 | 位移 2px → 松手后 `manualPos` 无该框记录 | 同上（3px 阈值） |
| B3 | 拖动到远超右边界 → `left ≤ wrapW - panelW` | 同上（clamp） |
| B4 | 拖动到负数 → `left === 0`、`top === 0` | 同上 |
| B5 | 框 A 拖动 → 切 B（未拖）→ 切回 A：位置 === 拖动后位置 | 同上（per-box 记忆） |
| B6 | 拖动中调 `reposition(state)` → 位置不变 | 同上（相机抑制） |
| B7 | 框 A 被删除后 `manualPos` 不再含 A | 同上（prune） |
| B8 | 双击标题栏 → 回自动贴靠，`dataset.strategy !== 'manual'` | 同上 |

---

## 5. 风险（本分册专属）

| 编号 | 风险 | 概率 | 影响 | 缓解 | 兜底 |
| --- | --- | --- | --- | --- | --- |
| R2-1 | `setPointerCapture` 不可用（旧浏览器） | 低 | 中 | 用 `try/catch`；失败退回直接在 `document` 上监听 move/up | 不可拖（自动贴靠仍可用） |
| R2-2 | 拖动中相机 `reposition` 抖动 | 中 | 中 | `dragState.active` 时 return（§3.4） | 拖动期间临时解绑回调 |
| R2-3 | 标题栏误触拖动（用户只想点关闭） | 中 | 低 | 关闭按钮加 `data-no-drag` 并在 `pointerdown` 里跳过 | — |
| R2-4 | 拖动时选中/拖动文本框（事件穿透） | 中 | 中 | 浮窗 `pointer-events: auto` 且拖动中 `setPointerCapture`，事件不落到画布 | — |

---

## 6. 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-03 | 初版：手动位置优先、clamp 规则、拖动抑制相机回调、per-box 记忆与 prune |
