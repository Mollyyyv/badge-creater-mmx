# 01 · 旋转柄几何与灵敏度

> 文档状态：v1.0（2026-12-01）
> 定位：承接总册 4.1–4.3，本册是唯一实现投影
> 范围：`pattern-overlay.js` 柄的挂载与定位、固定臂长、旋转中心实时化、CSS
> 与总册关系：常量与公式以总册第 3 章为准

## 0. 结论先行

两处改动，解决两个问题：

| 改动 | 解决 |
| --- | --- |
| 柄从 `box` 子元素 → **host 同级**，按「框中心正上方固定距离」绝对定位 | 过 180° 不反向（方位恒定） |
| 臂长从「框边长/2 + 34」→ **固定 96px** | 大/小图案手感一致（灵敏度与尺寸解耦） |

角度累计算法**不动**（已验证增量恒为 ±step，数学正确）。

## 1. 现状基线

| 项 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 柄挂载 | `root.appendChild(rotGrip)`（root = `.pattern-sel-box`） | `pattern-overlay.js` `ensureRoot` | 随 box 的 `rotate()` 一起转 |
| 柄定位 | CSS `top:-34px; left:calc(50% - 10px)` | `style.css` `.pattern-rot-hit` | 臂长 = 框高/2 + 34，随尺寸变 |
| 旋转中心 | 模块变量 `cx/cy`，由 `sync()` 更新 | `pattern-overlay.js` | 滞后一帧 |
| 角度算法 | `accDeg += normalizeDeg(a1 - lastA)` | `onMove` | ✅ 正确，不动 |

## 2. 契约

### 2.1 常量

```js
const GRIP_ARM  = 96;   // 柄到框中心的距离（CSS px），与图案尺寸无关
const GRIP_SIZE = 20;   // 柄直径（与 CSS width/height 一致）
```

### 2.2 DOM 结构（改后）

```html
<!-- host = #sel-overlay -->
<div class="pattern-rot-line"></div>       <!-- 连接线：框顶 → 柄 -->
<div class="pattern-rot-hit"></div>        <!-- 旋转柄：绝对定位，不随框转 -->
<div class="pattern-rot-readout"></div>    <!-- 角度读数 -->
<div class="pattern-sel-box" style="transform:rotate(θdeg)">
  <div class="pattern-rot-center"></div>   <!-- 中心十字仍随框（无所谓方向） -->
</div>
```

**关键**：柄与连接线是 `host` 的子元素（与 box 同级），因此**不受 box 的 `transform` 影响**。

### 2.3 定位公式（写死）

```
// 框中心（来自 patternBoxGeometry，每帧实时）
cx, cy

// 柄中心 = 框中心正上方固定距离
gx = cx
gy = cy - GRIP_ARM

// 换算到 host 坐标系（host 与 box 同为 position:absolute inset:0，原点相同）
left = gx - GRIP_SIZE / 2
top  = gy - GRIP_SIZE / 2
```

### 2.4 旋转中心实时化

```js
// onMove 内
const m  = NS.renderer.getViewMetrics();          // 每帧取
const wt = worldTransformOf(activeItem);
const g  = patternBoxGeometry(wt, radiusUv, m);   // 每帧算
if (!g) return;                                    // 跳过本帧
const a1 = angleOf(pt.x - 0, pt.y - 0, g.cx, g.cy);   // 用 g.cx/g.cy
```

**不变量**：
- 柄的 `left/top` 与 `wt.rotation` **无关**。
- 柄的 `left/top` 与框尺寸**无关**（只随框中心平移）。

## 3. 关键流程

### 3.1 为什么「固定方位」能消除反向

| 框角度 | 柄的屏幕方位（改前：随框） | 柄的屏幕方位（改后：固定） |
| --- | --- | --- |
| 0° | 正上 | 正上 |
| 90° | 正右 | **正上** |
| 180° | 正下 ← 歧义 | **正上** |
| 270° | 正左 | **正上** |

柄恒定在正上方后，「向右拖 = 顺时针」在**任何角度**都成立，用户无需推断。

### 3.2 为什么固定臂长能改善跟手

改前：`arm = 框边长/2 + 34`，90° 弧长 `= arm × π/2`。

| 框边长 | 改前弧长 | 改后弧长（arm=96） |
| --- | --- | --- |
| 120px | 148px | 151px |
| 480px | 430px | 151px |
| 800px | 682px | 151px |

改后大图案转 90° 只需 151px（改前 682px），**手感与小图案一致**。

### 3.3 连接线自适应

`.rot-line` 从框顶连到柄：
```
lineTop    = cy - 框高/2        // 框顶（屏幕坐标）
lineHeight = (cy - GRIP_ARM) - lineTop   // 到柄的距离
```
若 `lineHeight <= 0`（柄落在框内），则隐藏连接线。

## 4. 文件级改动清单

| 文件 | 改动 | 风险 |
| --- | --- | --- |
| `js/pattern-overlay.js` | `ensureRoot` 把柄/线/读数挂 host；`sync` 按公式定位；`onMove` 实时取中心；新增 `GRIP_ARM/GRIP_SIZE` 常量 | 中 |
| `css/style.css` | `.pattern-rot-hit` 去掉 `top:-34px/left:calc(...)`，改为纯 `position:absolute`；`.pattern-rot-line` 同理 | 低 |

## 5. 性能预算

| 场景 | P50 | P95 | 说明 |
| --- | --- | --- | --- |
| `sync()` 定位柄 | < 0.1ms | < 0.3ms | 纯算术 + 4 次 style |
| `onMove` 实时取中心 | < 0.05ms | < 0.1ms | 一次 `getViewMetrics` + 一次纯函数 |

## 6. 迁移与兼容

- DOM 层级变化不影响 `selection-overlay.js`（它用 `.box-hit .h-rot`，类名不同）。
- CSS 改动仅限 `.pattern-rot-*`，不波及其他。
- 视觉上与文本层仍有相似性（蓝底 ↻ 圆形柄 + 连接线 + 中心十字），但方位固定。

## 7. 验收与风险

### 验收

| 编号 | 断言 |
| --- | --- |
| B1 | `gripPos(cx, cy, rot)` 对任意 `rot` 返回同一 `gx/gy`（柄不随转） |
| B2 | `gripArm()` 恒返回 96 |
| B3 | 框边长 120 与 600 时，柄到中心距离都是 96（差 ≤ 1e-9） |
| B4 | 转 90° 所需弧长：`96 × π/2 ≈ 150.8`，两种框尺寸下相等 |
| B5 | 柄的 DOM 父节点是 host（**不是** `.pattern-sel-box`） |
| B6 | `onMove` 不读模块级 `cx/cy`（源码断言） |
| B7 | 顺时针过 180° 后连续 5 帧增量全部 `> 0` |

### 风险

| 风险 | 缓解 | 兜底 |
| --- | --- | --- |
| 柄与框视觉脱节（总册 R1） | 保留连接线 | 柄加描边 |
| 大图案时柄落在图案内部（总册 R2） | 96 为折中值 | 可改 `clamp(80, 96, 140)` |
| 柄层级被 canvas 覆盖（总册 R4） | host 为 `#sel-overlay`（z-index:2） | 提 z-index |

## 附：待确认

| # | 事项 | 默认 |
| --- | --- | --- |
| Q1 | `GRIP_ARM` 取值 | **96** |
| Q2 | 柄落入框内时是否隐藏连接线 | **隐藏**（视觉更干净） |
| Q3 | 是否保留「柄随框转」作为可选项 | **不保留**：方位固定是消除歧义的关键 |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-01 | 初稿 |
