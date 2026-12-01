# 图案旋转手感诊断 · 文档地图

> 状态：可评审。执行顺序：P0 角度连续化 → P1 `uTime` 按需 → P2 overlay 收敛 → P3 验收。
> 前序：[`../2026-12-01_图案旋转交互修正/`](../2026-12-01_图案旋转交互修正/README.md)（框几何已修）

| 文件 | 内容 | 读者 |
| --- | --- | --- |
| [`00-master.md`](00-master.md) | 总册：三现象定位、根因探针、P0–P3、**R1–R8 依次排查表** | 全员，先读 |
| [`01-angle-continuity.md`](01-angle-continuity.md) | 分册：逐帧增量累加的公式、跨 ±180 的数学证明、中心点保护 | 交互工程师 |
| [`p0-task-cards.md`](p0-task-cards.md) | P0 任务卡（根因/文件/步骤/验收/依赖） | 开发/QA，先开工 |

## 核心结论

现象三条 → 两个独立根因：

1. **-180°~-360° 转不动**：`normalizeDeg` 把角度折到 `(-180,180]`，逆时针过 -180 时每一步都被折回 +170 附近。探针实测 `normalizeDeg(-185) = 175`，**一步跳 360°**。
   → 修法：手势内维护**不归一**的 `accDeg`，逐帧 `accDeg += normalizeDeg(a1 - lastA)`；只把归一值写进 `transform.rotation`。

2. **一个图案也慢**：`tick()` 里 `u.uTime !== t` 恒真（t 是秒数，每帧变），强制**每个**图案槽每帧重建 uniform 缓冲。而 `uTime` 只影响全息幻彩，默认黄金材质 `hueShiftSpeed = 0` 完全用不到。
   → 修法：按需写入。

## 关键约定

- **不改 `text-gesture.js`**：文本层依赖 `normalizeDeg` 的 `(-180,180]` 语义。
- **存储不变**：`transform.rotation` 仍归一到 `[-180,180]`，旧快照兼容。
- **累计态不落盘**：`accDeg` 只活在拖拽闭包里。
- **实时渲染保留**：light 路径仍即时写 uniform。

## 若修复后仍慢

总册第 5 章给出 **R1–R8 依次排查表**，每步只验证一项（角度连续性 → `uTime` → uniform 计数 → 面板刷新 → 事件频率 → DOM 写入 → GPU Pass → `readStats` 回读），并写明每项的判定标准与对应动作。

## 技术栈

原生 HTML/CSS/JS + PixiJS v7 WebGL + 纯 Node 后端。
