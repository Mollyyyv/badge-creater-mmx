# 01 · 旋转几何与手感（P1–P3）

> 文档状态：v1.0（2026-12-01）
> 定位：承接总册第 4 章，本册是唯一的实现投影
> 范围：`pattern-overlay.js` 的框几何、旋转中心、rAF 合并、视觉反馈
> 与总册关系：几何公式以总册 3.1 为准，本册只补实现细节

## 0. 结论先行

三个缺陷，一个根因：**把「旋转后的 AABB」当成了框的尺寸和位置**。

```
extentOf()  →  AABB（含 |cos|+|sin| 胀量）
   ↓ 被误用为
框的 width/height  →  45° 时 +41%
框的 left/top      →  中心随角度漂移
   ↓ 再叠加
box.transform = rotate()  →  双重旋转
```

修法：框的**尺寸取未旋转直径**、**位置取图案中心**，旋转只作用于 `transform`。

## 1. 现状基线

| 项 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 框宽高 | `(e[2]-e[0]) * D`（AABB） | `pattern-overlay.js:95-96` | 随角度胀缩 |
| 框位置 | AABB 左上角 | `:93-94` | 中心漂移 |
| 旋转中心 | AABB 中心 | `:97-98` | 随角度跳动 |
| 框旋转 | `rotate(deg)` | `:106` | 与 AABB 叠加成双重变换 |
| 旋转数学 | `rotationFromDrag` 增量 | `:114-123` | ✅ 正确，无需改 |
| 图案渲染 | 每次 pointermove → sync | `main.js` `onSetPatternTransform` | ✅ 实时，保留 |

## 2. 几何契约（唯一来源）

```js
/**
 * 图案虚线框几何：尺寸与旋转角解耦。
 * @param {{x,y,scale,rotation}} wt  世界变换（整体 ⊕ 单项）
 * @param {number} radiusUv          内容半径（UV）
 * @param {{D,left,top}} m           视图度量
 * @returns {{left,top,w,h,cx,cy}|null}
 */
function patternBoxGeometry(wt, radiusUv, m) {
  if (!wt || !m || !(m.D > 0)) return null;
  const r = Math.min(0.5, Math.max(0.05, Number(radiusUv) || 0.5));
  const s = Number(wt.scale) || 1;
  /* 图案中心（与 rotation 无关） */
  const ux = 0.5 + (Number(wt.x) || 0) / 2048;
  const uy = 0.5 + (Number(wt.y) || 0) / 2048;
  const cx = m.left + ux * m.D;
  const cy = m.top + uy * m.D;
  /* 未旋转尺寸：直径 = 2·r·scale·D（注意不含 |cos|+|sin|） */
  const d = Math.max(1, 2 * r * s * m.D);
  return { left: cx - d / 2, top: cy - d / 2, w: d, h: d, cx, cy };
}
```

**不变量**（单测必验）：
- `w`、`h`、`cx`、`cy` 对 `wt.rotation` 的任意取值**完全不变**。
- `wt.rotation` 只影响 `box.style.transform`。

## 3. 关键流程

### 3.1 框定位（替换 sync 中的几何段）

| 步骤 | 做什么 | 实现要点 |
| --- | --- | --- |
| 1 | 取世界变换 | `worldTransform(ap)` |
| 2 | 取内容半径 | `Math.max(0.05, ap.sdf.badgeRadiusPx / ap.sdf.res)`，无 sdf 用 0.5 |
| 3 | 算几何 | `const g = patternBoxGeometry(wt, r, m)`；null → 隐藏框 |
| 4 | 应用 | `left/top/width/height` 取 `g`；`cx/cy` 存模块变量供 `angleOf` 用 |
| 5 | 旋转 | `box.style.transform = 'rotate(' + (wt.rotation || 0) + 'deg)'` |

### 3.2 旋转中心

`angleOf()` 使用 `cx/cy`（图案中心）。P1 修复后这两个值不再随角度变化，因此：

```
atan2(pointerY − cy, pointerX − cx)   // 稳定
rotationFromDrag(r0, a0, a1, shift)   // 增量累加
```

### 3.3 rAF 合并（防高频重复 sync）

| 步骤 | 做什么 | 实现要点 |
| --- | --- | --- |
| 1 | move 记值 | `pendingDeg = rotationFromDrag(...)` |
| 2 | 排帧 | `if (!rafPending) rafPending = requestAnimationFrame(flush)` |
| 3 | flush | 取 `pendingDeg` → `onSetPatternTransform(id, {rotation}, {merge:true})` |
| 4 | up | `cancelAnimationFrame` 后**立刻 flush**（防止丢最后角度） |

### 3.4 视觉反馈

| 状态 | 视觉 |
| --- | --- |
| 常态 | 柄 20px 蓝底 ↻，`cursor: grab` |
| `.grabbing` | `cursor: grabbing` |
| 框 `.rotating` | 框线 `1.5px → 2px`，中心十字 `opacity .5` |
| 拖拽中读数 | `123°` 小标签（可选，见 Q1） |

## 4. 文件级改动清单

| 文件 | 改动 | 风险 |
| --- | --- | --- |
| `js/pattern-overlay.js` | 新增 `patternBoxGeometry()`；替换 sync 几何段；rAF 合并；grabbing/rotating 类 | 中 |
| `css/style.css` | `.pattern-rot-hit.grabbing`、`.pattern-sel-box.rotating`、`.pattern-rot-readout` | 低 |

## 5. 性能预算

| 场景 | P50 | P95 | 说明 |
| --- | --- | --- | --- |
| `patternBoxGeometry` | < 0.05ms | < 0.1ms | 纯算术，无分配（返回对象 1 次） |
| 单次 pointermove | < 1ms | < 3ms | 记值 + 排帧 |
| 单帧 flush（含 sync） | < 8ms | < 16ms | 全量 uniform 重写 |

## 6. 迁移与兼容

- 纯前端几何修正，无数据契约变更，旧快照无需迁移。
- `renderer.extentOf` **不改**，取景/导出/`groupAnchor` 全部保持既有行为。
- 若 `patternBoxGeometry` 返回 null（渲染器未就绪），overlay 显式隐藏。

## 7. 验收与风险

### 验收

| 编号 | 断言 |
| --- | --- |
| R1 | `patternBoxGeometry` 在 rotation=0/15/30/45/60/90 下 `w` 全等（差 ≤ 1e-9） |
| R2 | 同角度序列下 `cx/cy` 全等 |
| R3 | 0° 时 `w ≈ 2 * r * scale * D`（误差 ≤ 1e-6） |
| R4 | `scale` 加倍 → `w` 加倍 |
| R5 | `wt.x` 改变 → `cx` 按 `Δx/2048 * D` 平移，`w` 不变 |
| R6 | `m.D ≤ 0` → 返回 null（不抛错） |
| R7 | `radiusUv` 越界（0 / 9）→ clamp 到 0.05 / 0.5 |
| R8 | 不跳角：`rotationFromDrag(30,45,45,false) === 30` |
| R9 | 90°：`rotationFromDrag(0,0,90,false) === 90` |
| R10 | Shift 吸附：`rotationFromDrag(0,0,17,true) % 15 === 0` |
| R11 | 源码中 `pattern-overlay.js` 不再用 `extentOf` 计算框宽高 |

### 风险

| 风险 | 缓解 | 兜底 |
| --- | --- | --- |
| 框与图案边缘不贴合（内容半径取值偏差） | 用 `badgeRadiusPx/res`（与渲染同源） | 回退 0.5 |
| rAF 丢最后一次角度 | `up` 时先 cancel 再 flush | 去掉 rAF |
| 误改 `extentOf` 影响取景 | 明确不改 | 保留双函数 |

## 附：待确认

| # | 事项 | 默认 |
| --- | --- | --- |
| Q1 | 拖拽角度读数 | **做** |
| Q2 | 旋转中框线加粗 | **做** |
| Q3 | 90° 吸附 | **不做** |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-01 | 初稿 |
