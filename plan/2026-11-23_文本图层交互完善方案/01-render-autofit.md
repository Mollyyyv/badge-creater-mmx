# 分册 01 · 渲染管线与自动适配

> 归属：渲染域。只做设计，不改代码。字段语义以总册第 3 章为准，冲突以总册为准。

## 1. 本册范围

| 负责 | 不负责 |
| --- | --- |
| 几何根因修复（锚点/弧半径拆分）的实现设计 | 画布手柄与命中交互（见分册 02） |
| 角度约定与预设角修正 | 撤销栈与迁移（见分册 03） |
| 自动适配算法（A1–A6） | 面板布局（见分册 02） |
| 烘焙/合成的性能路径 | 导出编码（仅需保证同源） |

## 2. 几何修复

### 2.1 现状（【事实】）

```
text-bake.js:23   const c = NS.textLayers.resolveAnchor(layer.anchor);
text-bake.js:31   const R = (layer.anchor && layer.anchor.radius != null) ? layer.anchor.radius : 0.42;
text-bake.js:32   const arc = NS.textLayout.arcPath(R, layer.startAngle, layer.endAngle, 256, [c.cx, c.cy]);
```

- `c` 是**锚点位置**，却被当作**弧线圆心**；
- `layer.anchor.radius` 是**位置半径**，却被当作**弧线半径**；
- 默认 `anchor={polar,0.42,0°}`（`text-layers.js:30`）→ 弧心 `(0.5,0.08)`、半径 `0.42`；
- 实测路径点 `y` 最小 `-0.284`（7 点中 3 点在画布外）。

### 2.2 目标实现（【决策】D1）

```
buildPath(layer):
  c  = resolveAnchor(layer.anchor)          # 排版中心（位置）
  if layoutMode == 'bezier':  pts = bezier(path.points 相对 c)
  elif layoutMode == 'straight': pts = linePath(c.cx-0.4, c.cy, c.cx+0.4, c.cy)
  else: pts = arcPath(layer.arcRadius, startAngle, endAngle, 256, [c.cx, c.cy])
  return rotatePath(pts, c, layer.rotation)
```

**不变量**（必须写成断言）：
1. `arcRadius ∈ [0.15, 0.48]`；
2. 弧排时所有路径点满足 `0.02 ≤ x,y ≤ 0.98`（自动适配负责保证；`buildPath` 本身不夹紧，避免掩盖用户意图）；
3. `rotation` 只影响点的位置，不影响弧长 `s`（`rotatePath` 保持 `s`）。

### 2.3 预设角修正（【决策】D2）

| 预设 | 现值 | 新值 | 依据 |
| --- | --- | --- | --- |
| `preset-arc-top`（上弧标题） | −150 .. −30 | **−60 .. 60** | 0°=正上、顺时针 → 顶部扇区为 [−60,60] |
| `preset-arc-lower`（下弧环字） | 20 .. 160 | **120 .. 240** | 180°=正下 |
| `preset-full`（整圈） | 0 .. 360 | 不变 | — |
| `preset-title` / `preset-number`（直排居中） | — | 增加 `arcRadius` 无关字段 | — |
| `preset-bezier` | — | 控制点相对 anchor，保持 | — |

**验收**：5 个预设各生成一次，路径点 100% 在 `[0.02,0.98]`，且「上弧标题」首字落在 `y<0.5` 且 `x<0.5`（左上），末字 `x>0.5`。

## 3. 自动适配算法（G2）

### 3.1 接口

```ts
interface FitResult {
  layer: TextLayerV2;          // 修正后的副本
  fixes: Array<{ code: 'A2'|'A3'|'A4'|'A5'; text: string }>;  // 供 toast
  bounds: { x0:number; y0:number; x1:number; y1:number };       // 字形包围盒（UV）
}
autoFit(layer: TextLayerV2, opts: { force?: boolean }): FitResult
```

### 3.2 规则（与总册 4.2 一一对应，顺序固定）

| 序号 | 条件 | 动作 | 提示文案 |
| --- | --- | --- | --- |
| A1 | `content.trim()===''` | 不改任何字段，返回 `fixes:[]` | 由调用方提示「内容为空，未生成文字」 |
| A2 | `layoutMode==='arc'` 且（`arcRadius` 越界 或 包围盒越界） | `arcRadius` 以 0.005 步长递减（最多 40 次）直到包围盒 ∈ [0.06,0.94]；若降到 0.15 仍越界，转 `layoutMode='straight'` 并提示 | 「弧半径过大，已缩到 {r}」/「已改为直排」 |
| A3 | 字串总宽 `W > 路径长 L` | `overflow='shrink'`、`autoShrink.on=true`、`autoShrink.minFontSize=min(其值, fontSize)` | 「文字过长，已自动缩字号」 |
| A4 | 层 `visible===false` 且调用方声明是「新建后首次输入」 | `visible=true` | 「已自动设为可见」 |
| A5 | 弧长 `< 0.15·2π·arcRadius` | `endAngle = startAngle ± 54`（取原方向） | 「弧段过短，已扩到 54°」 |
| A6 | 汇总 `fixes` | 最多展示 2 条 | — |

### 3.3 锁定规则（【决策】D7）

- 用户手动改动 `arcRadius / fontSize / startAngle / endAngle` 任一 → 该层 `autoFitLocked = true`（仅会话内，不落盘）。
- `autoFitLocked` 时只允许 A3/A4（安全类），A2/A5 跳过，并在面板显示「自动适配已锁定（点此重跑）」。
- 「自动适配」按钮 → `autoFit(layer, {force:true})` 并解锁。

### 3.4 判定"越界"的口径

- 用**字形包围盒**而非路径点：`glyph bbox = [x−advance/2, y−fontSize/2048×0.6, x+advance/2, y+fontSize/2048×0.6]` 旋转后取 AABB。
- 阈值 `[0.06, 0.94]`：留 6% 边距，避免文字贴到画布边缘被裁。

## 4. 性能路径

| 场景 | 处理 | 预算 |
| --- | --- | --- |
| 内容 commit | 只重烘该层 → 重合成全部可见层（合成是 O(N·res²)） | P95 ≤ 150ms |
| 拖动移动（预览） | 不重烘：文本 Pass 增加 `uTextOffset`（UV 位移） | P95 帧 ≤ 33ms |
| 参数滑块（字号/字距/角度） | `input` 节流 60ms 后重烘；`change` 立即重烘一次 | P95 ≤ 120ms |
| 6 层同时可见 | 合成 6×1024² | P95 ≤ 60ms；超 80ms 降采样 768² |

**降采样规则**：`composite` 的时间 > 80ms 时，把合成图分辨率改为 768²（单层烘焙仍 1024²，合成时按最近邻取样），并在日志提示一次。

## 5. 验收

| 编号 | 判据 |
| --- | --- |
| R-01 | 5 个预设路径点 100% 在 `[0.02,0.98]` |
| R-02 | 默认层 + 内容「中华人民共和国」commit 后，字形包围盒 ∈ `[0.06,0.94]` |
| R-03 | 自动适配对同一输入幂等（连跑 2 次，`fixes` 第 2 次为空） |
| R-04 | `autoFitLocked` 后手动值不被覆盖（连 commit 3 次值不变） |
| R-05 | 合成耗时 ≤ 60ms（6 层，1024²，Node 桩） |
| R-06 | 导出与预览同一输入下像素差 = 0（同分辨率） |
