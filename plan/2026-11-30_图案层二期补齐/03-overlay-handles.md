# 03 · 旋转手柄（P2）

> 文档状态：**v1.2**（2026-11-30，最终口径）
> 定位：承接总册 4.5 与 Q6/Q6b 拍板结论
> 范围：`pattern-overlay.js` 旋转柄的**框内挂载**、增量旋转、显隐门控、撤销合并
> 与总册关系：只做交互，不改 `PatternItem` 契约

## 0. 结论先行

**拍板结论（2026-11-30，用户）**：

| 决策 | 结论 |
| --- | --- |
| 8 手柄 | **不做** |
| 缩放 | **滚轮**，按原比例（等比） |
| 旋转 | **旋转手柄**，效果**与文本层完全一致** |
| 柄的跟随行为 | **柄跟着框一起转**（挂在框内，随 `transform: rotate()` 转） |
| 跳角 | **不允许**，必须用增量旋转 |
| 整体层旋转 | **不做**（整体态不显示旋转柄，也不提供整体旋转入口） |

**实现方式**：直接复用文本层已验证的两块能力——
- 旋转数学：`NS.textGesture.rotationFromDrag(startRotation, startPointerAngle, currentPointerAngle, snap)`（`text-gesture.js:36-41`）
- 视觉：`.h-rot` 手柄 + `.rot-line` 连接线 + `.rot-center` 中心十字（`style.css:304-329`）

不重新发明旋转逻辑，保证「和文本层一样」是**代码级一致**，而非「看起来差不多」。

## 1. 现状基线

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 虚线框 | `.pattern-sel-box` 显示 AABB 并整体 `rotate()` | `pattern-overlay.js:53-58` | 框随图案转（正确） |
| 旋转柄 | `.pattern-rot-grip`，12px 白圆 | `pattern-overlay.js:22-25`、`style.css:281` | 视觉与文本层不一致；命中区仅 12px |
| 旋转计算 | 指针绝对角 `atan2(dy,dx)+90` | `pattern-overlay.js:71-76` | **跳角**（按下即跳到指针方向） |
| 写回 | 只写 `p.transform.rotation` | `main.js` `onSetPatternTransform` | 无撤销 |
| 文本层参照 | `rotationFromDrag` 增量 + 15° 吸附 | `text-gesture.js:36-41`；`selection-overlay.js:436-440` | ✅ 可复用 |
| 滚轮缩放 | 等比、鼠标位置为锚点 | `main.js:2089-2117`、`renderer.js:488-496` | ✅ 已可用 |

> **注**：v1.1 曾计划把柄挂到 host 上按旋转角独立定位（柄不随框转）。**该方案已废弃** —— 用户要求「柄跟着框一起转」，与文本层一致。

## 2. 数据模型（DOM 结构）

```html
<div class="pattern-sel-box" style="left..top..width..height..transform:rotate(θdeg)">
  <!-- 柄在框内 → 天然跟随框的 rotate() 一起转 -->
  <div class="pattern-rot-hit" title="拖拽旋转（Shift 15° 吸附）"></div>
  <div class="pattern-rot-line"></div>
  <div class="pattern-rot-center"></div>
</div>
```

**关键**：柄是 `box` 的**子元素**，且 box 有 `transform: rotate(θ)` —— 因此柄自动绕框中心随 θ 转动，无需任何 JS 重新定位。这正是文本层 `.box-hit` 的做法（`selection-overlay.js:436-440`）。

## 3. 关键流程

### 3.1 旋转数学：直接复用文本层

```js
// 按下时
const TG = NS.textGesture;
const a0 = Math.atan2(downY - cy, downX - cx) * 180 / Math.PI;   // 起点角（度）
const r0 = ap.transform.rotation || 0;

// 移动时（增量，绝不跳角）
const a1 = Math.atan2(nowY - cy, nowX - cx) * 180 / Math.PI;
const deg = TG.rotationFromDrag(r0, a0, a1, ev.shiftKey);   // ← 复用，含 15° 吸附
handlers.onSetPatternTransform(activeId, { rotation: deg }, { merge: true });
```

**为什么这样就不跳角**：`rotationFromDrag` 只累加 `a1 − a0` 的角度差，与柄的初始朝向无关（`text-gesture.js:29` 注释原文：「这样抓在手柄任意位置都不会跳角」）。

**兜底**：若 `NS.textGesture` 未加载，用内置等价实现
`normalizeDeg(r0 + normalizeDeg(a1 - a0))`。

### 3.2 视觉与文本层对齐

| 元素 | 类名 | 样式来源 |
| --- | --- | --- |
| 旋转柄 | `.pattern-rot-hit`（20×20，蓝底白边，↻ 图标，`top:-34px`） | 复用 `style.css:304-313` |
| 连接线 | `.pattern-rot-line`（1px 竖线，`top:-22px; height:22px`） | 仿 `style.css:315-318` |
| 中心十字 | `.pattern-rot-center`（13px 十字） | 仿 `style.css:320-329` |

CSS 具体值（照抄文本层，保证视觉一致）：

```css
.pattern-rot-hit {
  position: absolute; left: calc(50% - 10px); top: -34px;
  width: 20px; height: 20px; border-radius: 50%;
  background: #2F6FED; border: 2px solid #fff;
  cursor: grab; z-index: 6; pointer-events: auto;
}
.pattern-rot-hit::after {
  content: '↻'; position: absolute; inset: 0; display: flex;
  align-items: center; justify-content: center; font-size: 12px; color: #fff;
}
.pattern-rot-hit::before { content: ''; position: absolute; inset: -8px; }  /* 命中区 36px */
.pattern-rot-hit:active { cursor: grabbing; }
.pattern-rot-line {
  position: absolute; left: 50%; top: -22px; width: 1px; height: 22px;
  background: #2F6FED; pointer-events: none;
}
.pattern-rot-center {
  position: absolute; left: 50%; top: 50%; width: 13px; height: 13px;
  transform: translate(-50%, -50%); pointer-events: none; opacity: .9;
}
```

### 3.3 显隐门控

| 条件 | 柄 |
| --- | --- |
| `layerMode === 'pattern'` 且 `patternEditTarget === 'item'` 且有 active 图案（可见、有 sdf） | **显示** |
| `patternEditTarget === 'group'`（整体态） | **隐藏**（Q6b：整体层不做旋转） |
| 无选中 / 非图案层 | 隐藏 |

### 3.4 撤销合并

一次拖拽 = 1 条撤销：

```js
handlers.onBeginGesture && handlers.onBeginGesture('图案旋转');   // down
handlers.onSetPatternTransform(id, { rotation }, { merge: true }); // move × N
handlers.onEndGesture && handlers.onEndGesture();                 // up
```

若 `onBeginGesture/onEndGesture` 不存在 → `onSetPatternTransform` 内部用 `withHistory(..., {merge:true})` 合并。

## 4. 文件级改动清单

| 文件 | 改动 | 风险 |
| --- | --- | --- |
| `js/pattern-overlay.js` | 柄改为 box 子元素（保持）；新增 `.pattern-rot-line` / `.pattern-rot-center`；旋转改用 `NS.textGesture.rotationFromDrag`；显隐门控；拖拽生命周期 | 中 |
| `js/main.js` | `onSetPatternTransform` 的 rotation 分支：整体态直接 return（不做整体旋转）+ `withHistory(merge)` | 低 |
| `css/style.css` | 新增 `.pattern-rot-hit` / `.pattern-rot-line` / `.pattern-rot-center`（照抄文本层样式），可删除旧的 `.pattern-rot-grip` | 低 |
| `index.html` | 确认 `text-gesture.js` 在 `pattern-overlay.js` **之前**加载 | 低 |

## 5. 性能预算

| 场景 | P50 | P95 | 说明 |
| --- | --- | --- | --- |
| `sync()`（重定位框） | < 1ms | < 4ms | 柄随框转，**无需额外计算柄位置**（比 v1.1 独立定位方案更省） |
| `pointermove` 旋转 | < 2ms | < 6ms | 一次 atan2 + 一次 `rotationFromDrag` + 写回 |

## 6. 迁移与兼容

- 柄的 DOM 层级不变（仍是 `box` 的直接子元素），仅改类名与样式 → 无结构性破坏。
- 保证「和文本层一样」：数学同一函数、视觉同一套尺寸/颜色。
- **无整体旋转入口**（Q6b）：`patternGroupTransform.rotation` 仍可经参数面板 `patternRotation` 调整（该项已存在于 `applyParam`），但画布上不提供柄，且 `onSetPatternTransform` 在整体态拒绝写 rotation。

## 7. 验收与风险

### 验收

| 编号 | 断言 |
| --- | --- |
| H1 | `.pattern-sel-box` 内**不存在** `.handle` 元素（确认无 8 手柄） |
| H2 | 选中图案且 `patternEditTarget==='item'` 时 `.pattern-rot-hit` 可见 |
| H3 | `patternEditTarget==='group'` 时旋转柄隐藏 |
| H4 | **柄随框转**：柄是 `.pattern-sel-box` 的子孙节点，且 box 的 `transform` 含 `rotate(...)` |
| H5 | **不跳角**：`rotationFromDrag(0, 0, 0, false) === 0`（按下不动角度不变）；`rotationFromDrag(30, 45, 45, false) === 30` |
| H6 | 转过 90°：`rotationFromDrag(0, 0, 90, false) === 90`；`rotationFromDrag(0, -90, 0, false) === 90` |
| H7 | Shift 吸附：`rotationFromDrag(0, 0, 17, true)` 结果为 15 的整数倍 |
| H8 | 一次拖拽产生 1 条撤销记录 |
| H9 | 整体态调 `onSetPatternTransform(id,{rotation})` **不改变** `patternGroupTransform.rotation`，也不改任何 item 的 rotation |
| S9 | 滚轮缩放：选中图案后滚轮 → 该项 `transform.scale` 变化，等比、锚点保持 |
| S9b | 整体态滚轮 → `patternGroupTransform.scale` 变化，各 item `transform` 逐字段不变 |

### 风险

| 风险 | 缓解 | 兜底 |
| --- | --- | --- |
| 柄随框转到下方时与图案重叠、遮挡 | 柄始终在框「上方」侧（框转它也转），符合直觉；z-index 6 | 可视化减淡 |
| 旋转中 `sync()` 触发 full sync 掉帧 | 复用现有 `sync()` | 必要时加轻量 `applyEl` |
| `text-gesture.js` 未加载 | `init()` 检测 `NS.textGesture`，缺失则用内置增量算法 | 见 3.1 兜底 |

## 附：待确认

| # | 事项 | 默认 |
| --- | --- | --- |
| Q1 | 是否显示度数读数（文本层有 `.box-readout`） | **做**：复用文本层读数样式，拖拽时显示当前角度 |
| Q2 | 整体层是否显示旋转柄 | **不显示**（Q6b 拍板：整体层不做整体旋转） |
| Q3 | 是否显示中心十字 | **显示**：与文本层一致，让用户知道绕哪里转 |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-30 | 初稿：8 手柄方案 |
| v1.1 | 2026-11-30 | Q6 拍板：废弃 8 手柄；改为「仅旋转手柄」，缩放改滚轮等比 |
| v1.2 | 2026-11-30 | **Q6b 拍板**：旋转效果与文本层完全一致 —— 柄挂在框内**随框转**、增量**不跳角**、**整体层不旋转**。改为复用 `textGesture.rotationFromDrag` + 文本层视觉；废弃 v1.1 的「柄独立定位」方案 |
