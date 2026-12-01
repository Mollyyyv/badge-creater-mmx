# 图案旋转交互修正方案（总册）

> 版本：v1.0（2026-12-01）
> 前序：`2026-11-30_图案层二期补齐/`（P1 编辑目标收口、P2 旋转手柄已落地）
> 本册目的：修正旋转交互的**三个实测缺陷**——框随角度胀缩、旋转中心漂移、手感不稳；并明确「保留图案实时渲染」这一必须能力。
> 适用仓库：`C:\Users\mumuxi\Desktop\徽章生成器-伪3D`

---

## 0. 一页结论

- **现状本质一句话**：旋转数学（增量、不跳角）已经和文本层一致，但**框的几何**用了「旋转后 AABB」，导致 45° 时框胀大 41%，同时旋转中心每帧跟着 AABB 漂移，手感发飘。
- **目标一句话**：让图案旋转的**框、旋转中心、视觉反馈**全部与文本层对齐；图案本身**保持实时渲染**（拖动时就看到最终效果，不做飞框占位）。
- **落地顺序**：P1 框几何改用「未旋转尺寸」（止血）→ P2 旋转中心固定 → P3 手感增强（阈值/光标/读数）→ P4 回归。
- **总工作量**：约 **1.5 人日**。

---

## 1. 目标、非目标与成功标准

### 1.1 目标

| # | 目标 | 用户可见结果 |
| --- | --- | --- |
| G1 | 框不随角度胀缩 | 旋转时虚线框尺寸恒定，只有方向在变 |
| G2 | 旋转中心固定 | 图案绕自身中心转，不出现「一边转一边飘」 |
| G3 | 手感对齐文本层 | 抓柄即转、按住不动不跳、Shift 吸附 15°、光标 grab/grabbing |
| G4 | 保留图案实时渲染 | 拖动过程中图案本体实时跟着转，所见即所得 |
| G5 | 无回归 | 取景/命中/导出等依赖 `extentOf` 的逻辑不受影响 |

### 1.2 非目标

- **不做** 旋转时改用「飞框占位、松手再渲染」的方案（用户明确要求保留实时渲染）。
- **不做** 非等比缩放（`transform` 仍只有单一 `scale`）。
- **不做** 整体层旋转（Q6b 已拍板）。
- **不做** 旋转吸附到 90°（只保留 Shift 15°）。
- **不做** 修改 `renderer.extentOf` 的语义（取景仍需要 AABB）。

### 1.3 成功标准

基准：导入 1 个图案，点选进入单项态，拖旋转柄转满一圈。

| 编号 | 验收口径 | 通过标准（可测） |
| --- | --- | --- |
| S1 | 框宽高恒定 | 连续记录 0°/15°/30°/45°/60°/90° 六个角度下的 `box.offsetWidth/offsetHeight`，**最大值 − 最小值 ≤ 1px** |
| S2 | 框尺寸正确 | 0° 时框宽 ≈ 图案直径（`2 × r × D`），误差 ≤ 2px |
| S3 | 旋转中心固定 | 旋转全程 `cx/cy` 变化 ≤ 1px（以图案中心为准，与角度无关） |
| S4 | 不跳角 | 按下后不移动 → `rotation` 变化 0°（误差 ≤ 0.5°） |
| S5 | 转过 90° | 从 0° 拖过约 90° → `rotation` ≈ 90°（误差 ≤ 1°） |
| S6 | Shift 吸附 | Shift 拖动 → `rotation % 15 === 0` |
| S7 | 图案实时跟随 | 拖动过程中（pointermove 后同一帧）`uPatternRot` 已更新；画面无「先转框后转图」的滞后感 |
| S8 | 无回归 | 59 个测试文件全绿 |

---

## 2. 总体架构

### 2.1 缺陷定位

当前 `pattern-overlay.js#sync()` 的两处几何是错的：

```js
// 第 90-96 行（现状）
const r = Math.max(0.05, ap.sdf.badgeRadiusPx / ap.sdf.res);
const wt = worldTransform(ap);
const e = NS.renderer.extentOf(wt, r);        // ← 返回【旋转后的 AABB】
const left = m.left + e[0] * m.D;
const top  = m.top  + e[1] * m.D;
const w = Math.max(1, (e[2] - e[0]) * m.D);   // ← AABB 宽（随角度胀缩）
const h = Math.max(1, (e[3] - e[1]) * m.D);   // ← AABB 高（随角度胀缩）
cx = left + w / 2;                            // ← 中心随 AABB 漂移
cy = top + h / 2;

box.style.width = w + 'px';
box.style.height = h + 'px';
box.style.transform = 'rotate(' + rotation + 'deg)';   // ← 又转一次
```

而 `renderer.extentOf`（`renderer.js:793-802`）的第 799-800 行：

```js
const hx = r * c + r * s;   // |cos| + |sin|
const hy = r * s + r * c;
```

**这就是「奇怪的缩放」的来源**：

| 角度 | `|cos|+|sin|` | 框相对 0° 的尺寸 |
| --- | --- | --- |
| 0° | 1.000 | 100% |
| 45° | **1.414** | **+41%** |
| 90° | 1.000 | 100% |

即：**框在旋转过程中胀到 1.41 倍再缩回来**，再叠加 `rotate()`，视觉上就是「一边转一边鼓胀」。

### 2.2 文本层为什么没有这个问题（对照【事实】）

`selection-overlay.js#applyEl`（第 47-54 行）：

```js
const r = b.rect;                                   // 未旋转的 rect
el.style.width  = Math.max(1, r.w * m.D) + 'px';     // 恒定
el.style.height = Math.max(1, r.h * m.D) + 'px';     // 恒定
el.style.transform = 'rotate(' + (b.rotation || 0) + 'deg)';
```

**尺寸取未旋转的 `rect`，旋转只作用于 `transform`** —— 尺寸与角度解耦。

### 2.3 关键设计决策

| 决策 | 选择 | 理由 |
| --- | --- | --- |
| D1 框尺寸来源 | 用「未旋转尺寸」：`2 × r × scale × D`，不使用 `extentOf` 的 AABB | 尺寸必须与角度解耦，才能不胀缩 |
| D2 框位置来源 | 用**图案中心**（变换后的中心点）定位，而非 AABB 左上角 | 中心固定 → 旋转中心固定 → 不漂移 |
| D3 是否改 `extentOf` | **不改**。新增 `patternBoxGeometry()` 供 overlay 专用 | `extentOf` 的 AABB 语义被取景（`layerExtent`）、导出、`groupAnchor` 依赖，改了会波及全链路 |
| D4 旋转中心 | 取图案中心（`0.5 + off/2048` 变换后的点），**不取 AABB 中心** | 图案绕自身中心转才符合直觉；AABB 中心在旋转时跳动 |
| D5 实时渲染 | 保持现状：每次 `pointermove` → `onSetPatternTransform` → `sync()` → 图案 uniform 重下发 | 用户要求所见即所得；且图案渲染本就是 GPU uniform 更新，无重建成本 |
| D6 挡帧保护 | `pointermove` 里用 `requestAnimationFrame` 合并同一帧内的多次写入 | 高刷新率鼠标（>120Hz）下避免重复全量 sync |

---

## 3. 数据契约

### 3.1 新增纯函数（唯一几何来源）

```ts
/**
 * 图案虚线框的几何：尺寸与旋转角解耦。
 * @returns { left, top, w, h, cx, cy }  —— CSS px（相对 canvas-wrap）
 */
function patternBoxGeometry(wt: PatternTransform, radiusUv: number, m: {D,left,top}): {
  left: number; top: number; w: number; h: number; cx: number; cy: number;
};
```

**计算式（写死，不得自行变更）**：

```
// 图案中心（徽章 UV → CSS px）
ux = 0.5 + wt.x / 2048
uy = 0.5 + wt.y / 2048
cx = m.left + ux * m.D
cy = m.top  + uy * m.D

// 未旋转尺寸（不含 |cos|+|sin|）
d  = 2 * radiusUv * wt.scale * m.D      // 直径（CSS px）
w  = max(1, d)
h  = max(1, d)

// 左上角 = 中心 − 半尺寸（CSS 的 rotate 绕中心，需先按未旋转框定位）
left = cx - w / 2
top  = cy - h / 2
```

**不变量**：
- `w`、`h` 与 `wt.rotation` **无关**。
- `cx`、`cy` 与 `wt.rotation` **无关**。

### 3.2 约束

| 字段 | 约束 | 校验失败处理 |
| --- | --- | --- |
| `radiusUv` | 0.05..0.5 | clamp 到该区间；`sdf` 缺失时取 0.5 |
| `wt.scale` | 0.2..4 | 由既有 `onSetPatternTransform` clamp |
| `m.D` | > 0 | ≤ 0 时几何函数返回 `null`，overlay 隐藏 |
| `w/h` | ≥ 1px | `Math.max(1, …)` |

---

## 4. 逐项落地

### 4.1 P1 框几何改用未旋转尺寸（G1/G2）

- **目标**：框尺寸恒定、中心固定在图案中心。
- **根因**：`pattern-overlay.js:92` 用 `extentOf` 的 AABB 作宽高；`:99` 又把 AABB 中心当旋转中心。
- **改动**：
  1. `pattern-overlay.js` 新增 `patternBoxGeometry()`（见 3.1），替换 `:90-106` 的几何计算。
  2. 删除 `box.style.transform` 之前对 `w/h` 的 AABB 依赖。
  3. `cx/cy` 改为几何函数的返回值（图案中心）。
- **验收**：S1、S2、S3。

### 4.2 P2 旋转中心固定 + 手感（G3）

- **目标**：抓柄即转、不跳、Shift 吸附、光标正确。
- **根因**：`cx/cy` 随 AABB 漂移（P1 修复后即可固定）；缺少 `grabbing` 光标类与拖拽中的视觉强化。
- **改动**：
  1. P1 后 `cx/cy` 已固定，`angleOf()` 无需改动。
  2. `pattern-overlay.js` 的 `pointerdown` 中：`rotGrip.classList.add('grabbing')`；`up` 中移除。
  3. CSS 增 `.pattern-rot-hit.grabbing { cursor: grabbing; }`。
  4. 拖拽中给框加 `.rotating` 类，CSS 让框线加粗到 `2px`（视觉反馈，不改变尺寸）。
- **验收**：S4、S5、S6。

### 4.3 P3 实时渲染与挡帧（G4）

- **目标**：图案实时跟随，且高刷新率下不重复 sync。
- **根因**：现状每次 `pointermove` 立刻 `onSetPatternTransform` → `sync()`（全量 uniform 重写）。普通鼠标可用，但 120Hz+ 会触发多次同帧 sync。
- **改动**：
  1. `pattern-overlay.js` 的 `move` 回调改为：
     ```js
     let rafPending = 0, pendingDeg = null;
     const flush = () => {
       rafPending = 0;
       if (pendingDeg == null) return;
       const d = pendingDeg; pendingDeg = null;
       handlers.onSetPatternTransform(id, { rotation: d }, { merge: true });
     };
     const move = ev => {
       const a1 = angleOf(ev.clientX, ev.clientY);
       pendingDeg = rotationFromDrag(r0, a0, a1, ev.shiftKey);
       if (!rafPending) rafPending = requestAnimationFrame(flush);
     };
     const up = () => { if (rafPending) { cancelAnimationFrame(rafPending); flush(); } ... };
     ```
  2. **不改** `sync()` 与 `syncPatterns()`：图案仍由 GPU uniform 实时更新。
- **验收**：S7。

### 4.4 P4 回归（G5）

- 跑 59 个测试文件。
- 新增断言：`patternBoxGeometry` 的六个角度尺寸恒定；中心不随角变化。

---

## 5. 测试矩阵

| 类型 | 覆盖 | 工具/命令 | 通过标准 | 频率 |
| --- | --- | --- | --- | --- |
| 纯函数单测 | `patternBoxGeometry` 六角度尺寸/中心恒定 | `node test-pattern-rotation.cjs`（新增） | S1/S2/S3 断言全绿 | 每次改 |
| 交互单测 | 不跳角、90°、Shift 吸附、rAF 合并 | 同上 | S4/S5/S6/S7 断言全绿 | 每次改 |
| 全量回归 | 59 文件 | `Get-ChildItem test-*.cjs \| % { node $_ }` | 0 失败 | 每次改 |
| 手测 | 转满一圈观察框 | 浏览器 | 框无明显胀缩、无漂移 | 交付前 |

---

## 6. 性能预算

| 场景 | P50 | P95 | 测量点 | 判定 |
| --- | --- | --- | --- | --- |
| 单次 `pointermove`（含 rAF 合并） | < 2ms | < 6ms | 手柄 handler 计时 | > 16ms 视为掉帧 |
| `patternBoxGeometry()` | < 0.05ms | < 0.1ms | 纯算术 | — |
| 旋转全流程（一次 full sync） | < 8ms | < 16ms | `sync()` 计时 | > 16ms 需优化 uniform 写入 |

**当前基线**：无 AABB 问题外的性能隐患；本次主要修正确性问题。

---

## 7. 风险登记册

| 编号 | 风险 | P | I | 分数 | 触发信号 | 缓解 | 兜底 | Owner |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| R1 | 框与图案边缘不贴合（`radiusUv` 定义与图案实际内容半径不符） | 中 | 中 | 6 | 框比图案大/小一圈 | 用 `badgeRadiusPx / res` 作为内容半径（与渲染一致） | 回退固定 0.5 | 交互 |
| R2 | rAF 合并导致「松手瞬间角度丢失」 | 低 | 中 | 3 | 快速一甩后角度与实际不符 | `up` 时 `cancelAnimationFrame` 后立刻 `flush()` | 不用 rAF，直接同步写 | 交互 |
| R3 | 改动影响取景 | 低 | 高 | 3 | 图案被裁切 | **不改 `extentOf`**，取景仍用 AABB | 保留双函数 | 渲染 |

---

## 8. DoD 与阶段门

**通用 DoD**：每条改动有断言；`patternBoxGeometry` 为纯函数且可单测；无死代码；文档同步。

| 门 | 必须通过 | 阻断条件 | 签字 |
| --- | --- | --- | --- |
| G-P1 | S1/S2/S3 | 框仍在胀缩或中心仍漂移 | 主控 |
| G-P2 | S4/S5/S6 | 跳角或吸附失效 | 主控 |
| G-P3 | S7 | 图案不再实时跟随 | 主控 |
| G-P4 | S8 + 第 5 章全绿 | 任一回归 | 主控+QA |

---

## 9. 演示脚本

| 时间 | 动作 | 预期 | 失败兜底 |
| --- | --- | --- | --- |
| 0:00 | 打开页面，点选图案 | 出现虚线框 + 旋转柄 | 查 `patternEditTarget` |
| 0:20 | 拖柄缓慢转一圈 | 框尺寸不变、只有方向在变；图案实时跟着转 | 观察框宽高 |
| 0:50 | 拖到 45° 停住 | 框宽高与 0° 时**相同**（不再 +41%） | 量 `offsetWidth` |
| 1:10 | 按住 Shift 拖 | 角度吸附到 15° 整数倍 | 查 `rotation` |
| 1:30 | 松开后 Ctrl+Z | 一次回到旋转前 | 查 history |

---

## 10. 交付物清单

| 交付物 | 计划路径 | Owner | 验收 |
| --- | --- | --- | --- |
| 框几何纯函数 | `js/pattern-overlay.js` | 交互 | S1–S3 |
| 手感增强 | `js/pattern-overlay.js` + `css/style.css` | 交互 | S4–S6 |
| rAF 合并 | `js/pattern-overlay.js` | 交互 | S7 |
| 测试 | `test-pattern-rotation.cjs`（新增） | QA | 第 5 章 |

---

## 附：待确认

| # | 事项 | 默认处理 |
| --- | --- | --- |
| Q1 | 拖拽时是否显示角度读数（文本层有 `.box-readout`） | **做**：复用文本层样式，显示 `123°` |
| Q2 | 框线在旋转中是否加粗反馈 | **做**：`.rotating` 时 2px |
| Q3 | 是否需要 90° 吸附（除 Shift 15° 外） | **不做** |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-01 | 初稿：定位「框随角度胀缩 +41%」与「旋转中心漂移」两个几何缺陷；明确保留实时渲染 |
