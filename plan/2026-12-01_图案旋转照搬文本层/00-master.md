# 图案旋转手柄：完全对齐文本层方案（总册）

> 版本：v1.0（2026-12-01）
> 前序：`2026-12-01_图案旋转反向与跟手优化/`（柄方位固定 + 臂长自适应，用户实测「体验不如文本层」）
> 本册目的：**放弃自研几何，逐行照搬文本层 `selection-overlay.js` 的旋转实现**，并明确放弃实时预览这一约束。
> 适用仓库：`C:\Users\mumuxi\Desktop\徽章生成器-伪3D`

---

## 0. 一页结论

前三轮修改都在**自研旋转几何**（框尺寸、臂长、柄方位、中心计算）。用户连续反馈：反向、跟手差、视觉别扭。**根因是我在重新发明文本层已经做对的东西。**

文本层的旋转实现历经多轮打磨，有三个关键设计是我此前没复刻的：

| 文本层的做法 | 我的实现 | 差异后果 |
| --- | --- | --- |
| 旋转中心取**真实 DOM 的 `getBoundingClientRect()` 中心**，在 `pointerdown` 时一次性捕获 | 每帧重算几何中心 | 中心漂移一帧；且有累计误差 |
| 拖拽期间**只更新 DOM（`applyEl`）**，结束才 `render()` 全量重绘 | 每次 move 改模型 + 全量 sync | 卡顿来源 |
| 柄**随框转**（`el` 的子元素），臂长 `框高/2 + 34` | 柄方位固定 / 臂长自适应 | 用户觉得「不是那个熟悉的手感」 |

**本方案：完整复刻文本层的三件事，并接受「旋转时不实时渲染图案」。**

**工作量**：约 **1 人日**（改动集中在 `pattern-overlay.js`，pattern 渲染路径简化）。

---

## 1. 目标、非目标与成功标准

### 1.1 目标

| # | 目标 | 用户可见结果 |
| --- | --- | --- |
| G1 | 手感与文本层完全一致 | 同样的抓握、同样的转向、同样的旋转灵敏度 |
| G2 | 拖拽流畅 | 旋转时框平滑跟手，无卡顿 |
| G3 | 松手后图案到位 | 松手瞬间图案旋转到最终角度（允许旋转中图案不动） |
| G4 | 不出现反向 | 顺/逆时针均符合直觉 |

### 1.2 非目标

- **不做** 旋转过程中的图案实时预览（【决策】用户明确允许放弃）。
- **不做** 自研臂长/方位算法（Q0：本次完全以文本层为准，不再调整几何）。
- **不做** 修改 `selection-overlay.js`（文本层已满足要求）。
- **不做** 整体层旋转（Q6b 已拍板）。

### 1.3 成功标准

| 编号 | 验收口径 | 通过标准（可测） |
| --- | --- | --- |
| S1 | 结构一致 | 图案柄的 DOM 结构、CSS 类名、定位方式与文本层 `.h-rot` 逐项对齐 |
| S2 | 中心来源一致 | 旋转中心来自 `getBoundingClientRect()`，且在 `pointerdown` 时捕获一次 |
| S3 | 拖拽期不碰模型 | 拖拽中仅写 DOM；`patternSlots[*].uniforms` 值**不变**（探针） |
| S4 | 松手后到位 | `pointerup` 后图案 `transform.rotation` = 拖拽结束角度（误差 ≤ 1°） |
| S5 | 无反向 | 顺/逆时针各转 400°，每帧增量同向（复用现有 A/B 系列断言） |
| S6 | 无回归 | 60 个测试文件全绿 |
| S7 | 主观 | 用户实测「和文本层手感一样」 |

---

## 2. 现状对比

### 2.1 文本层实现（唯一参照）

**结构**（`selection-overlay.js:428-450`）：柄是 `el`（`.box-hit`）的子元素，`el` 带 `transform: rotate()` → 柄随框转。

**定位**（`style.css` `.box-hit .h-rot`）：
```css
left: calc(50% - 10px); top: -34px; width: 20px; height: 20px;
background: #2F6FED; border: 2px solid #fff;
```

**旋转中心**（`selection-overlay.js:541-557`）：
```js
let centerPx = { x: m.left + centerUv.x * m.D, y: m.top + centerUv.y * m.D };
try {
  if (el) {
    const r = el.getBoundingClientRect();
    centerPx = { x: r.left + r.width / 2, y: r.top + r.height / 2 };   // ← 真实 DOM 中心
  }
} catch (err) { /* 回退 metrics */ }
```
**在 `pointerdown` 时算一次并存入 `gesture.centerPx`**。

**角度**（`selection-overlay.js:629-630`）：
```js
const curPointer = TGm.angleOf(e.clientX - cx, e.clientY - cy);
const a = TGm.rotationFromDrag(g.rotation, g.startPointer, curPointer, e.shiftKey);
```
`g.rotation` / `g.startPointer` / `centerPx` 全部在 down 时固定。

**拖拽期**（`selection-overlay.js:654-661`）：只做 `handlers.onBoxGestureUpdate(patch)` + `applyEl(el, b, metrics())` —— **改模型 + 只更新该框 DOM**，不重绘渲染器。

**结束时**（`selection-overlay.js:664-674`）：`handlers.onBoxGestureEnd()` + `render()` —— **一次全量重绘**。

### 2.2 我的实现（问题所在）

| 项 | 我的做法 | 后果 |
| --- | --- | --- |
| 中心 | 每帧 `patternBoxGeometry()` 重算 | 与文本层「down 时固定」不一致 |
| 拖拽期 | 每次 move 改模型 + `syncPatternSlotLight` | 图案实时重算 → 卡顿 |
| 柄 | 挂 host、方位固定、臂长自适应 | 与文本层「柄随框转」不同 → 手感陌生 |

### 2.3 关键设计决策

| 决策 | 选择 | 理由 |
| --- | --- | --- |
| D1 柄的位置 | **柄随框转**，作为 `.pattern-sel-box` 的子元素，CSS `top:-34px` | 与文本层逐项一致，用户要求「照文本层」 |
| D2 旋转中心 | `pointerdown` 时取 `box.getBoundingClientRect()` 中心，**全程固定** | 文本层同款；消除帧间漂移 |
| D3 角度 | `rotationFromDrag(g.rotation, g.startPointer, curPointer, shift)`，三个输入全在 down 时固定 | 文本层同款（绝对的「起点-当前」差值，不用累加） |
| D4 拖拽期 | **只更新虚线框 DOM**（`applyBox()`），不调 `sync()` | 用户允许放弃实时预览；消除卡顿 |
| D5 结束时 | `onEndGesture()` + `sync()` 全量重绘一次 | 图案一次性到位 |
| D6 角度存储 | 拖拽中把「预览角度」存在闭包里；结束时写入 `transform.rotation` | 模型在拖拽期间不变，撤销只有一步 |

> **D3 与现有实现的差异说明**：现有用「逐帧增量累加」解决 ±180 折返；文本层用「down 时固定 startRotation + startPointer，每次从起点算」。
> 二者都能避免折返，但**文本层的方式更简单**（无需累加状态）。本方案采用文本层方式，并在下方 3.2 说明它为何不会折返。

---

## 3. 数据契约

### 3.1 手势状态（`pointerdown` 时一次性捕获）

```ts
interface PatternRotateGesture {
  boxEl: HTMLElement;      // .pattern-sel-box（用于取中心 + 定位柄）
  pointerId: number;
  centerPx: { x: number; y: number };   // getBoundingClientRect 中心，全程固定
  startPointer: number;    // down 时指针相对中心的角度（度）
  startRotation: number;   // down 时的 transform.rotation
  previewDeg: number;      // 拖拽中的预览角度（仅存闭包，不写模型）
}
```

### 3.2 为什么不折返（与文本层同款）

```
previewDeg = rotationFromDrag(startRotation, startPointer, currentPointer, shift)
           = normalizeDeg(startRotation + normalizeDeg(currentPointer - startPointer))
```

`normalizeDeg(currentPointer - startPointer)` 是**相对起点的最小角度差**，恒在 `[-180, 180]`。
由于 `startPointer` 是固定值，`currentPointer` 连续变化时该差值也连续 —— **不累积、不折返**。

【事实】现有测试 `test-pattern-rotation.cjs` 的 A1–A7 已覆盖 `rotationFromDrag` 的跨 ±180 行为，本方案直接复用该函数，断言全部保留。

**限制**：单次拖拽最多转 180°（因差值被归一）。这与文本层行为一致 —— 文本层同样如此。若要转超过 180°，用户松手后再次拖动。

> 【待确认】Q1：是否需要支持「单次拖拽转超过 180°」。默认**与文本层一致，不支持**。

### 3.3 约束

| 字段 | 约束 | 校验失败处理 |
| --- | --- | --- |
| `centerPx` | 来自 `getBoundingClientRect()`，不可为 0×0 | 宽高为 0 时回退 `getViewMetrics` 计算 |
| `previewDeg` | `[-180, 180]` | `normalizeDeg` |
| 写模型时机 | **仅 `pointerup`** | 拖拽中不写 |

---

## 4. 修复管线

### 4.1 P1 柄结构对齐文本层（G1）

- **目标**：柄作为框的子元素、随框转、CSS 定位同款。
- **根因**：当前柄挂 host、方位固定、JS 计算坐标（前一版方案）。
- **改动**（`js/pattern-overlay.js`）：
  1. `ensureRoot()` 恢复为：`root.appendChild(rotLine); root.appendChild(rotCenter); root.appendChild(rotGrip); root.appendChild(rotReadout);`
  2. 删除 `gripPos/gripArmFor/ARM_MIN/ARM_MAX/ARM_GAP` 全部臂长逻辑。
  3. `sync()` 删除柄定位代码块（交由 CSS）。
- **改动**（`css/style.css`）：
  ```css
  .pattern-rot-hit {
    position: absolute; left: calc(50% - 10px); top: -34px;
    width: 20px; height: 20px; border-radius: 50%;
    background: #2F6FED; border: 2px solid #fff;
    cursor: grab; z-index: 6; pointer-events: auto; display: none;
  }
  .pattern-rot-line { position: absolute; left: 50%; top: -22px; width: 1px; height: 22px; ... }
  .pattern-rot-readout { position: absolute; left: 50%; bottom: -24px; transform: translateX(-50%); ... }
  ```
- **验收**：S1。

### 4.2 P2 旋转中心 down 时固定（G1）

- **目标**：中心与文本层一致（真实 DOM 中心，一次捕获）。
- **根因**：当前每帧重算（`centerOf()`）。
- **改动**：
  1. `pointerdown` 中：
     ```js
     let centerPx;
     try {
       const r = box.getBoundingClientRect();
       centerPx = (r.width > 0 && r.height > 0)
         ? { x: r.left + r.width / 2, y: r.top + r.height / 2 }
         : fallbackCenter();
     } catch (e) { centerPx = fallbackCenter(); }
     ```
     `fallbackCenter()` 用 `getViewMetrics()` + `patternBoxGeometry()` 的 `cx/cy`。
  2. 删除 `centerOf()` 与 `onMove` 里的实时计算。
- **验收**：S2。

### 4.3 P3 角度改用文本层口径（G1/G4）

- **目标**：`rotationFromDrag(startRotation, startPointer, currentPointer, shift)`。
- **根因**：当前用 `accDeg` 逐帧累加。
- **改动**：
  ```js
  const startPointer = angleOfPt(e.clientX, e.clientY, centerPx);
  const startRotation = ap.transform.rotation || 0;
  // onMove:
  const cur = angleOfPt(pt.x, pt.y, centerPx);
  gesture.previewDeg = rotationFromDrag(startRotation, startPointer, cur, ev.shiftKey);
  ```
- **验收**：S5（复用 A1–A7 断言）。

### 4.4 P4 放弃实时预览，改为松手落地（G2/G3）

- **目标**：拖拽期只动 DOM，结束时一次性写模型 + 全量重绘。
- **根因**：当前每次 move 写模型 + `syncPatternSlotLight` → 卡顿。
- **改动**：
  1. `onMove` 中**不再调用** `handlers.onSetPatternTransform`；改为：
     ```js
     applyPreview(gesture.previewDeg);   // 只改 box 的 transform + 读数
     ```
     ```js
     function applyPreview(deg) {
       if (box) box.style.transform = 'rotate(' + deg + 'deg)';
       if (rotReadout) rotReadout.textContent = Math.round(deg) + '°';
     }
     ```
  2. `pointerup` 时：
     ```js
     handlers.onSetPatternTransform(id, { rotation: gesture.previewDeg }, { merge: true });
     handlers.onEndGesture && handlers.onEndGesture();
     handlers.onSyncAll && handlers.onSyncAll();   // 图案一次性到位
     ```
  3. `pointercancel`：恢复 `startRotation`（不落模型）。
- **验收**：S3、S4。

### 4.5 P5 收尾（G6）

- 删除 `syncPatternSlotLight`（若已无其他调用方）。
- 更新 `test-pattern-rotation.cjs` 中与柄定位相关的断言（B 系列）。
- 60 个测试文件全绿。

---

## 5. 依次排查方案（若仍有问题）

| 步骤 | 排查项 | 做法 | 判定 |
| --- | --- | --- | --- |
| R1 | 结构是否一致 | 比对图案柄与 `.h-rot` 的 CSS（left/top/尺寸/颜色） | 逐项相同 |
| R2 | 中心是否 down 时固定 | 转 90° 过程中打印 `gesture.centerPx` | 全程不变 |
| R3 | 拖拽期是否碰模型 | 拖拽中打印 `transform.rotation` | 不变 |
| R4 | 松手后是否到位 | 松手后打印 `transform.rotation` | = 预览角度 |
| R5 | 是否仍卡顿 | Performance 面板看长任务 | 无 > 16ms 任务 |
| R6 | 反向 | 顺/逆各转 400° 观察 | 同向 |

---

## 6. 测试矩阵

| 类型 | 覆盖 | 工具/命令 | 通过标准 | 频率 |
| --- | --- | --- | --- | --- |
| 结构对齐 | 柄是框子元素 + CSS 定位 | `node test-pattern-rotation.cjs` | S1 断言全绿 | 每次改 |
| 中心固定 | down 时取 DOM 中心 | 同上（DOM 桩） | S2 全绿 | 每次改 |
| 不碰模型 | 拖拽中模型不变 | 同上（探针统计写次数） | S3 全绿 | 每次改 |
| 松手到位 | 结束写回角度 | 同上 | S4 全绿 | 每次改 |
| 角度数学 | 跨 ±180 / 顺逆 | 同上（A1–A7 保留） | S5 全绿 | 每次改 |
| 全量回归 | 60 文件 | `Get-ChildItem test-*.cjs \| % { node $_ }` | 0 失败 | 每次改 |
| 手测 | 第 10 章 | 浏览器 | 逐条 | 交付前 |

---

## 7. 性能预算

| 场景 | P50 | P95 | 测量点 | 判定 |
| --- | --- | --- | --- | --- |
| 单次 `pointermove`（仅改 DOM） | < 0.1ms | < 0.5ms | `onMove` 计时 | > 4ms 视为异常 |
| 松手时全量 sync | < 16ms | < 33ms | `onSyncAll` 计时 | > 50ms 需优化 |

**预期收益**：拖拽期不再触发图案 uniform 重算，单帧成本从「全量 sync」降到「2 次 style 写入」。

---

## 8. 风险登记册

| 编号 | 风险 | P | I | 分数 | 触发信号 | 缓解 | 兜底 | Owner |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| R1 | 旋转中图案不动，用户误以为没响应 | 中 | 中 | 6 | 用户以为卡了 | 框本身在转 + 角度读数实时更新 | 恢复轻量实时预览 | 交互 |
| R2 | 柄随框转，过 180° 再现方位歧义 | 中 | 中 | 6 | 转 180° 后向上拖变逆时针 | **与文本层完全一致**（用户明确要求照文本层） | 可选：加角度读数辅助判断 | 交互 |
| R3 | 单次拖拽最多转 180° | 中 | 低 | 3 | 想一次转很多转不动 | 与文本层一致；松手再拖 | 改回累计算法 | 交互 |
| R4 | `getBoundingClientRect` 在框隐藏时返回 0 | 低 | 中 | 3 | 中心算错 | 宽高为 0 时回退 metrics 计算 | 直接用 metrics | 交互 |

> 分数 ≥ 6（R1/R2）的阶段门复核。

---

## 9. DoD 与阶段门

| 门 | 必须通过 | 阻断条件 | 签字 |
| --- | --- | --- | --- |
| G-P1 | S1/S2 | 结构与文本层不一致 | 主控 |
| G-P2 | S3/S4 | 拖拽期仍在写模型 | 主控 |
| G-P3 | S5/S6 | 出现反向或有回归 | 主控+QA |
| G-P4 | S7 | 用户仍觉得手感不如文本层 | 主控 |

---

## 10. 演示脚本

| 时间 | 动作 | 预期 | 失败兜底 |
| --- | --- | --- | --- |
| 0:00 | 选一个文本框，拖它的旋转柄 | 记下手感（基准） | — |
| 0:20 | 点选图案，拖它的旋转柄 | **手感与刚才一致** | 走 R1/R2 |
| 0:45 | 顺时针转 | 框随图案转，柄跟着框转 | — |
| 1:05 | 松手 | 图案一次性旋到最终角度 | 走 R4 |
| 1:25 | 逆时针转 | 方向正确 | 走 R6 |
| 1:40 | 连续快速拖拽 | 框平滑跟手，无卡顿 | 走 R5 |

---

## 11. 交付物清单

| 交付物 | 计划路径 | Owner | 验收 |
| --- | --- | --- | --- |
| 柄结构对齐 | `js/pattern-overlay.js` + `css/style.css` | 交互 | S1 |
| 中心 down 固定 | `js/pattern-overlay.js` | 交互 | S2 |
| 拖拽仅改 DOM | `js/pattern-overlay.js` | 交互 | S3/S4 |
| 松手落地 | `js/pattern-overlay.js` + `js/main.js` | 交互 | S4 |
| 测试更新 | `test-pattern-rotation.cjs` | QA | 第 6 章 |

---

## 附：待确认

| # | 事项 | 默认处理 |
| --- | --- | --- |
| Q0 | 是否完全以文本层为准、不再自研几何 | **是**：本方案不引入任何自定义臂长/方位参数 |
| Q1 | 单次拖拽是否支持转超过 180° | **不支持**：与文本层一致，松手再拖 |
| Q2 | 旋转中是否给「图案区域」一点视觉反馈（如虚线框加粗） | **做**：沿用现有 `.rotating` 样式 |
| Q3 | 是否保留角度读数 | **做**：与文本层 `.box-readout` 一致 |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-01 | 初稿：放弃自研几何，逐项复刻文本层旋转（柄随框转 / 中心 down 时固定 / 拖拽仅改 DOM / 松手落地） |
