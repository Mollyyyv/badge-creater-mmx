# 图案旋转交互修正 · 文档地图

> 状态：可评审。执行顺序：P1 框几何 → P2 手感 → P3 实时渲染挡帧 → P4 回归。
> 前序：[`../2026-11-30_图案层二期补齐/`](../2026-11-30_图案层二期补齐/README.md)

| 文件 | 内容 | 读者 |
| --- | --- | --- |
| [`00-master.md`](00-master.md) | 总册：缺陷定位、几何契约、决策、验收、预算、风险、DoD、演示 | 全员，先读 |
| [`01-rotation-geometry.md`](01-rotation-geometry.md) | 分册：`patternBoxGeometry` 公式、旋转中心、rAF 合并、视觉反馈 | 交互工程师 |
| [`p1-task-cards.md`](p1-task-cards.md) | P1 任务卡（根因/文件/步骤/验收/依赖） | 开发/QA，先开工 |

## 核心结论（三句话）

1. **根因是一个几何误用**：`renderer.extentOf()` 返回的是**旋转后的 AABB**（含 `|cos|+|sin|` 胀量），被误当成框的宽高和位置 —— 45° 时框胀大 **41%**，中心也随角度漂移。
2. **修法对齐文本层**：尺寸取「未旋转直径」、位置取「图案中心」，旋转只作用于 `transform`。文本层 `applyEl` 正是这么做的。
3. **不动 `extentOf`**：取景（`layerExtent`）、导出、`groupAnchor` 都依赖它的 AABB 语义，改了会波及全链路。

## 关键约定

- **唯一几何来源**：`patternBoxGeometry(wt, radiusUv, m)`；`w/h/cx/cy` 与 `rotation` 完全解耦。
- **旋转中心** = 图案中心（`0.5 + off/2048` 变换后的点），不是 AABB 中心。
- **保留实时渲染**：每次 `pointermove` 用 rAF 合并后调用 `onSetPatternTransform` → `sync()` → 图案 uniform 实时更新。不做「飞框占位」。
- **不跳角**：`rotationFromDrag(r0, a0, a1, shift)` 增量累加，Shift 吸附 15°。

## 技术栈

原生 HTML/CSS/JS + PixiJS v7 WebGL + 纯 Node 后端。
