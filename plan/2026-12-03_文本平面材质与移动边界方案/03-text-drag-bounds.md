# 03 · 文本移动边界与图案层统一

> 文档状态：v1.0 草案（可评审）
> 定位：承接总册 §5.4（G4）
> 范围：边界口径、纯函数契约、五处接入点；**本文件不改任何应用代码**
> 与总册关系：常量 `DRAG_LIMIT_PX2048 = 2048` 由总册 §3.5 声明为唯一真源；本册给出实现映射

---

## 0. 结论先行（与旧文档的差异先说清楚）

1. **旧方案的目标是错的**。`2026-11-28_文本材质阴影与裁切修复方案/03-text-drag-bounds.md` 把「文本拖拽边界」定义为「钳到画布 0..1」，理由是「防止文字被画布切掉」。用户本次的要求恰恰相反：**文本要和图案一样能拖到那个范围**。
2. **图案的实际范围是 ±1.0 画布 UV**（`main.js:2402-2403`：`Math.max(-2048, Math.min(2048, x + dx))`，单位 px@2048，而 2048 px = 1.0 UV）。所以文本的新边界与图案**完全相同**，而不是在旧边界上打个折扣。
3. **模型层本来就没拦**：`clampBox` 允许 `x/y ∈ [-1, 2]`（`js/text-layers.js:511-512`），是交互层的 `clampToCanvas` 把它钳死在 `[0,1]`，造成「模型说可以、交互不让」。
4. **不能简单删掉 `clampToCanvas`**：它做的事（按旋转 AABB 判越界）仍然正确，只是**边界值**用错了。正确做法是把 `[0,1]` 换成 `[0.5−1, 0.5+1]`。
5. **五处调用点**全在 `js/main.js`，另有缩放手势一处间接影响。改完后 `js/main.js` 里 `clampToCanvas(` 的调用数必须为 **0**（静态可测）。

---

## 1. 现状基线

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 模型层 clamp | `r.x ∈ [-1, 2]`，`r.y ∈ [-1, 2]`，宽高 0.05..4 | `js/text-layers.js:510-514` | 允许范围本身是对的（±(1+框宽)） |
| 交互层 clamp（旧） | 旋转 AABB 钳到 `[−pad, 1+pad]`，`pad = 0` | `js/text-extent.js:107-123` | **边界值错误**：把「画布」当成「可移动范围」 |
| 框拖拽 | `clampBox` → `clampToCanvas` | `js/main.js:1766-1767` | 拖不出画布 |
| 键盘微调 | `clampBox` → `clampToCanvas` | `js/main.js:2018-2019` | 同上 |
| 手势更新（单框 / 组） | `clampBox` → `clampToCanvas` | `js/main.js:2092-2093`、`:2129-2130` | 同上 |
| 手势提交 | `clampToCanvas` | `js/main.js:2142-2143` | 同上 |
| 缩放手势 | `resizeRect` 纯几何，不 clamp | `js/selection-overlay.js:637-653` | 缩放后无钳制（依赖提交路径） |
| 图案/底板 | `±2048` px@2048 | `js/main.js:2402-2403` | **这是基准** |
| 常量重复 | `2048` 在 `main.js` 内联 2 次 | `js/main.js:2402-2403` | 无单一真源 |

---

## 2. 数据模型

### 2.1 坐标与单位

| 量 | 单位 | 定义 |
| --- | --- | --- |
| 画布 UV | 无量纲 | `0..1`，徽章全域（片元 `badgeUv` 同域） |
| 画布中心 | UV | `(0.5, 0.5)` |
| `DRAG_LIMIT_PX2048` | px@2048 | `2048`（= 1.0 UV） |
| `DRAG_LIMIT_UV` | UV | `DRAG_LIMIT_PX2048 / 2048 = 1.0` |
| 可移动范围 | UV | `[0.5 − 1.0, 0.5 + 1.0] = [−0.5, 1.5]`（**指中心点**） |

### 2.2 纯函数契约

```js
/**
 * 把文本框可移动位置钳到「与图案层相同」的范围。
 * 判据的是框旋转 AABB 的**中心**落在 [0.5 ± limitUv] 内——不是 AABB 的四条边。
 *
 * 为什么按中心而不是按边：
 *   图案的钳制对象是 transform.x/y（即图案中心），不是图案包围盒的边。
 *   若文本按 AABB 边钳制，大框会比小框更早被拦住，两者手感不一致，
 *   而用户要的是「和图案一样」。
 *
 * @param {{x:number,y:number,w:number,h:number}} rect  未旋转的框矩形（UV）
 * @param {number} rotation  旋转角（度，顺时针为正）
 * @param {number} [limitUv] 可移动半幅（UV），默认 DRAG_LIMIT_UV = 1.0
 * @returns {number} dx、dy 需要施加的位移（原地修改 rect 并返回 rect）
 */
function clampToDragBounds(rect, rotation, limitUv) {}
```

### 2.3 与旧函数的关系

| 函数 | 处理 |
| --- | --- |
| `clampToCanvas(rect, rotation, pad)` | **保留**（`test-text-extent.cjs` 有断言），加 `@deprecated` 注释，全仓调用点清零 |
| `clampToDragBounds(rect, rotation, limitUv)` | **新增**，唯一允许的文本边界入口 |
| `boxRect(b)` | 复用，不修改（旋转 AABB 计算） |

---

## 3. 关键流程

### 3.1 算法

```
clampToDragBounds(rect, rotation, limitUv = 1.0):
  1. aabb = boxRect({rect, rotation})            // 复用既有：中心 + 旋转半宽/半高
  2. cx = aabb.x0 + (aabb.x1 - aabb.x0) / 2      // = rect.x + w/2（旋转不改变中心）
     cy = aabb.y0 + (aabb.y1 - aabb.y0) / 2
  3. cx' = clamp(cx, 0.5 - limitUv, 0.5 + limitUv)
     cy' = clamp(cy, 0.5 - limitUv, 0.5 + limitUv)
  4. rect.x += (cx' - cx);  rect.y += (cy' - cy)
  5. return rect
```

**为什么中心不受旋转影响**：`boxRect` 的 `cx = rect.x + w/2`、`cy = rect.y + h/2`（`js/text-extent.js:29-30`），是用**未旋转矩形**的中心算的，旋转只改变 `hx/hy`（半宽半高）。所以第 2 步等价于 `cx = rect.x + w/2`，可以直接省掉 AABB。AABB 在本函数里**不需要**——这正是与旧函数的关键简化。

> **简化后的完整判定**（不依赖 `boxRect`）：
> `cx = rect.x + rect.w/2`，钳 `cx ∈ [0.5 − L, 0.5 + L]`，`rect.x = cx' − rect.w/2`。旋转完全不影响位置边界。

**超大框的处理**：中心钳制天然支持超大框（框中心仍在 `[−0.5, 1.5]` 内即可），不需要「对齐一边」的特判，比旧函数更简单且行为更合理。

### 3.2 五处接入

| # | 路径 | 位置 | 改动 |
| --- | --- | --- | --- |
| 1 | 框拖拽移动 | `js/main.js:1766-1767` | `clampBox(b)` 后调 `clampToDragBounds(b.rect)` |
| 2 | 键盘微调 | `js/main.js:2018-2019` | 同上（循环内逐框） |
| 3 | 手势更新·单框 | `js/main.js:2092-2093` | 同上 |
| 4 | 手势更新·组 | `js/main.js:2129-2130` | 同上（逐框，保持组内相对位置由 `delta` 保证） |
| 5 | 手势提交 | `js/main.js:2142-2143` | 同上 |

> 组拖拽的钳制要**按组统一平移**，不能逐框独立钳（否则组会被挤变形）。实现：先算组内所有框的 `cx/cy` 的**最大越界量**，再统一施加同一个 `dx/dy`。第 4 处需要新增一个内部函数 `clampGroupToDragBounds(boxes, limitUv)`。

### 3.3 缩放手势

`selection-overlay.js:648-652` 产出的 `rect` 经 `onBoxGestureUpdate`（第 3/5 处）进入主流程，**已有钳制覆盖**。但缩放的锚点是手柄对角，中心会移动，因此缩放后中心可能越界——由第 3 处钳回来。

**约束**：缩放时若因钳制导致无法继续放大，**不得**中断手势，只钳位置（与拖拽一致）。

### 3.4 图案侧对齐

`js/main.js:2402-2403` 的 `2048` 字面量改为：

```js
const L = NS.textExtent.DRAG_LIMIT_PX2048;   // = 2048
t.x = Math.max(-L, Math.min(L, t.x + dux * L));
t.y = Math.max(-L, Math.min(L, t.y + duy * L));
```

> 注意：图案的 `t.x` 单位就是 px@2048（`dux = dx/d` 是 UV，乘 2048 回到 px），与 `DRAG_LIMIT_PX2048` 同量纲，可直接替换。

---

## 4. 文件级改动清单

| 文件 | 改动 | 函数 | 风险 |
| --- | --- | --- | --- |
| `js/text-extent.js` | 新增 `DRAG_LIMIT_PX2048`、`DRAG_LIMIT_UV`、`clampToDragBounds`；`clampToCanvas` 加 `@deprecated` | `:16`、`:107`、`:125` | 低（纯函数） |
| `js/main.js` | 五处替换 + `dragLayers` 常量化 + 新增 `clampGroupToDragBounds` | `:1767`、`:2019`、`:2093`、`:2130`、`:2143`、`:2402-2403` | 中（手势链） |
| `js/selection-overlay.js` | 不改（由提交路径覆盖） | — | — |
| `test-text-extent.cjs` | 新增 `clampToDragBounds` 断言（保留 `clampToCanvas` 旧断言） | 全文 | 高 |

### 新增文件

无。

---

## 5. 性能与内存

| 项目 | 预算 | 说明 |
| --- | --- | --- |
| 单次钳制耗时 | ≤ 0.5 µs | 4 次加减 + 4 次比较，无三角函数（省掉了旧函数的 cos/sin） |
| 拖拽中每帧调用 | 1（单框）/ N（组） | N ≤ 12（`BOX_MAX`） |
| 新增内存 | 0 | 纯标量 |

---

## 6. 迁移与兼容

| 旧状态 | 新行为 | 兼容红线 |
| --- | --- | --- |
| 快照里文本 `rect.x/y` 在 `[0,1]` 内 | 不变 | — |
| 快照里文本 `rect.x/y` 恰好被旧边界钳在 0 或 1 | **不自动外推**，保持原位 | 不猜测用户意图 |
| 快照里 `rect.x/y` 越出 `[-1,2]` | `clampBox` 仍然钳到 `[-1,2]` | 模型层红线不变 |
| 单框 `w` 或 `h` = 4（`BOX_MAX_UV`） | 中心钳制仍可拖动 | 旧函数「对齐一边」的特判废弃 |

---

## 7. 验收与风险

### 验收（对应总册 §5.4 A4-1..A4-4）

| 编号 | 断言 | 通过标准 |
| --- | --- | --- |
| 03-A1 | 中心 `cx = 0.5` 不动 | `dx == 0` |
| 03-A2 | 中心 `cx = 2.0` 被钳到 `1.5` | `rect.x + w/2 == 1.5`（误差 ≤ 1e-9） |
| 03-A3 | 中心 `cx = -1.0` 被钳到 `-0.5` | 同上 |
| 03-A4 | 任意旋转角 0°/17°/45°/90°/133° 结果一致 | 位移量与旋转角无关（严格相等） |
| 03-A5 | 超大框 `w = 4`、中心 0.5 | 位移 0 |
| 03-A6 | `js/main.js` 中 `clampToCanvas(` 调用数 | **0** |
| 03-A7 | `DRAG_LIMIT_PX2048` 在 `text-extent.js` 与 `main.js` 同源 | `main.js` 内联 `2048` 在 `dragLayers` 中出现 0 次 |
| 03-A8 | 代码内 `DRAG_LIMIT_UV === DRAG_LIMIT_PX2048 / 2048` | 恒等 |

### 风险

| 风险 | 对策 |
| --- | --- |
| 组拖拽逐框钳制导致组变形 | 实现 `clampGroupToDragBounds`（按组统一平移），第 4 处专用 |
| 用户把文字拖到视野外找不到 | 复用既有「定位到文字」胶囊（`README:53`），并纳入演示脚本 07:00 |
| 旧测试断言「文本被钳到 0..1」 | `test-text-extent.cjs` 中相关断言必须**改为新边界**，不得静默删除；在 `实施状态.md` 记录「旧期望已更正」 |
| `clampToCanvas` 仍被其它模块引用 | 静态断言 03-A6 只查 `main.js`；需全局 `grep clampToCanvas` 确认为 0 调用 |

---

## 8. 待主控确认

| 编号 | 项 | 默认建议 | 拍板人 |
| --- | --- | --- | --- |
| 03-Q1 | 文本可移动范围是否**完全等于**图案（±1.0 UV），还是可以更大 | 完全等于（满足「统一」） | I |
| 03-Q2 | 是否在拖到画布外时给出视觉提示（如框变虚） | 不提示（与图案一致） | 产品 |
| 03-Q3 | `clampToCanvas` 何时可以删除 | P4 阶段确认无调用后删除 | 主控 |

---

## 附：对接锚点速查

| 锚点 | 位置 |
| --- | --- |
| `boxRect` 旋转 AABB | `js/text-extent.js:22-34` |
| `clampToCanvas`（旧） | `js/text-extent.js:107-123` |
| 导出表 | `js/text-extent.js:125` |
| `clampBox` 模型层 | `js/text-layers.js:502-520` |
| 框拖拽接入 | `js/main.js:1766-1767` |
| 微调接入 | `js/main.js:2018-2019` |
| 手势单框接入 | `js/main.js:2092-2093` |
| 手势组接入 | `js/main.js:2129-2130` |
| 手势提交接入 | `js/main.js:2142-2143` |
| 图案钳制基准 | `js/main.js:2402-2403` |
| 缩放手势产出 | `js/selection-overlay.js:637-653` |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-03 | 首版：纠正旧方案边界定义、中心钳制化简、组拖拽统一平移 |
