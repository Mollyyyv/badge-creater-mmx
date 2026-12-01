# 03 · 填色分层与命中拾取

> 文档状态：v0.1 草案（可评审）
> 定位：承接总册第 5.3 章的填色与拾取可实现投影
> 范围：只定义「每图案独立填色」「逆序命中」「图案选中 vs 区域选中」的流程与契约；**本文件不改任何应用代码**
> 与总册关系：总册第 3 章字段的唯一可实现映射，字段语义以总册为准

## 0. 结论先行

1. 填色/区域完全「按图案项隔离」：每项一份 `region` + `fill.fills` + `regionGraph` + `selection`，`applyPaint(itemId)` 只重绘该项 paint 纹理。
2. 遮挡由「每图案独立 sprite 合成」天然实现（`region-fill.js` 纯函数不改，每图案各调一次）。
3. 命中「顶→底逆序」：`badgeToLayerUv(uv, item.transform)` 逆变换 → 查该项 SDF/区域，首个命中 = activePattern。
4. 手势分流（总册 Q3 默认）：非填色模式左键 = 选图案（虚线框）；填色工具开 = 对命中图案填色；区域选中走「区域」子页签拾取模式，作用对象 = activePattern 的 regionGraph。

## 1. 现状基线

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 填色贴图 | `applyPaint` 只操作 `state.region/fill` | `main.js:2096-2102` | 单值 |
| 区域贴图 | `applyRegionTextures` 只操作 `state.regionGraph` | `main.js:2105-2114` | 单值 |
| 命中 | `pickRegion` 用 `state.patternTransform`+`state.regionGraph` | `main.js:2134-2142` | 单值 |
| 点选分流 | `onCanvasPick` 非填色走区域选中 | `main.js:2805-2810` | 无「选图案」概念 |
| 悬浮 | `onHover` 查 `state.regionGraph` | `main.js:2813-2816` | 单值 |
| 区域操作 | `applyRegionOp` 查 `state.regionGraph.regions` | `main.js:2120-2131` | 单值 |

## 2. 数据模型（本域）

```ts
// activePattern() = patternItems.find(p => p.id === activePatternId) || null
// 命中结果
interface HitResult {
  itemId: string;            // 命中的图案 id
  regionId: number;          // 该项内区域 id（0 = 未命中可填区，仅命中图案轮廓）
  suv: [number, number];     // 该项局部 SDF 采样坐标
}
```

## 3. 关键流程

### 3.1 逆序命中

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 屏幕→徽章 UV | `renderer.screenToSdfUv`（`renderer.js:688`） | null → 返回空 |
| 2 | 顶→底遍历 | `for (i = n-1; i >= 0; i--)` | 跳过 `visible=false` / `sdf=null` |
| 3 | 逆变换 | `badgeToLayerUv(uv, item.transform)`（同 `sdfToShapeUv` 现有逆变换，`main.js:2091`） | — |
| 4 | 区域命中 | `regionFill.uvTransform(item.sdf, item.region)` → `regionAt`（`region-fill.js:142`）；无 region 则用 SDF 覆盖判定 | 无命中 → 继续下一项 |
| 5 | 返回 | 首个命中项 | 全无 → null |

### 3.2 填色（`onFillPick` 泛化）

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 命中 | 逆序命中 → HitResult | null → 无操作 |
| 2 | 写 fills | `item.fill.fills[regionId] = color`（或擦除） | regionId=0 → toast「此处不可填」 |
| 3 | 重绘 | `applyPaint(item.id)` 只重绘该项 | — |

### 3.3 图案选中 vs 区域选中

| 手势 | 行为 | 说明 |
| --- | --- | --- |
| 非填色模式左键 | `selectPattern(命中项 id)` | 设 activePatternId + 虚线框（总册 Q3 默认） |
| Shift+左键（或区域模式） | 选中 activePattern 内区域 | 保留区域多选（`selectRegion`，`main.js:2145`） |
| 填色工具左键 | 对命中项填色 | `onFillPick` |
| 空白点击 | 清空图案选择 + 清空区域选择 | — |

> `onHover`（`main.js:2813`）改为：非填色时悬浮命中项高亮（可选）；填色时悬浮命中项内区域 id。

## 4. 文件级改动清单

| 文件 | 改动 | 风险 |
| --- | --- | --- |
| `js/main.js` | `applyPaint(itemId)`、`pickRegion(itemId,x,y)`、`onCanvasPick/onHover` 逆序命中分流、`applyRegionOp` 加 itemId 参数、`sdfToShapeUv` 泛化为 `badgeToLayerUv(uv, transform)` | 中 |

## 5. 性能与内存预算

| 场景 | P50 | P95 | 说明 |
| --- | --- | --- | --- |
| 逆序命中（N=20） | < 1ms | < 2ms | 每项一次 `regionAt` 查表 |
| `applyPaint`（单图案） | < 10ms | < 30ms | `rasterizePaint` 1024² + 1px 外扩 |

## 6. 迁移与兼容

- 填色数据 `fills` 每项独立；旧单图案填色迁移到 `patternItems[0].fill`（总册 3.3）。
- 区域检查器（P1）本次不重构内部区域 z，只把作用对象从全局 `regionGraph` 改为 `activePattern().regionGraph`。

## 7. 验收与风险

### 验收

| 编号 | 断言 |
| --- | --- |
| F1 | 给 A 填色后 B/C `fill.fills` 为空，A `fills` 非空且 `applyPaint` 只重传 A 纹理 |
| F2 | 交叠区逆序命中返回最上层 id |
| F3 | 上层图案置顶后，交叠区采样色 = 上层色（遮挡生效） |

### 风险

| 风险 | 缓解 | 兜底 |
| --- | --- | --- |
| 选图案 vs 选区域手势冲突（总册 R3） | 明确分流（3.3 表） | 空白点击/Esc 清空 |

## 8. 已拍板

- Q3（左键选图案、区域走子页签拾取）已于 2026-11-29 拍板，见总册「已拍板」。

## 附：对接锚点

| 锚点 | 位置 |
| --- | --- |
| `applyPaint` | `main.js:2096` |
| `applyRegionTextures` | `main.js:2105` |
| `pickRegion` | `main.js:2134` |
| `selectRegion` | `main.js:2145` |
| `onCanvasPick` | `main.js:2805` |
| `onHover` | `main.js:2813` |
| `sdfToShapeUv` / `badgeToLayerUv` | `main.js:2091` |
| `regionAt` | `region-fill.js:142` |
| `rasterizePaint` | `region-fill.js:157` |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v0.1 | 2026-11-29 | 初稿 |
