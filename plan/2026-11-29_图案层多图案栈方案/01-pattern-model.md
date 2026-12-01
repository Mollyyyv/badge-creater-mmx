# 01 · 图案数据模型（单值 → patternItems[]）

> 文档状态：v0.1 草案（可评审）
> 定位：承接总册第 3/5.1 章的状态重构可实现投影
> 范围：只定义状态结构、handlers 契约、迁移规则、undo/redo 边界、验收；**本文件不改任何应用代码**
> 与总册关系：总册第 3 章字段的唯一可实现映射，字段语义以总册为准

## 0. 结论先行

1. 把九处单值图案字段（`parsed/geom/sdf/svgText/svgName/svgSource/aiMeta/materialMeta` + `patternTransform/patternVisible` + `fill/region/regionGraph/selection/svgSig`）整体下沉为 `state.patternItems: PatternItem[]`。
2. 数组顺序 = 自底向上 z 序；`[0]` 最底层，`[n-1]` 最顶层（与渲染 childIndex 一一对应）。
3. 新增 `activePatternId` 表示「当前选中图案」，是填色/变换/排序的作用对象。
4. 所有写操作走 `withHistory`；「移动/置顶/置底/变换」可撤销，「清空/删除图案」沿用现有「二次确认 + 不可撤销」语义（`main.js:2877 onClearLayer`）。
5. 旧快照/旧 `captureParams` 双向迁移，读旧字段构造单元素数组，写新字段。

## 1. 现状基线

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 状态定义 | 单值图案字段 | `main.js:12 defaultState()`、`main.js:44-49` | 无数组概念 |
| 装载 | `loadSvg` 覆盖写单值 | `main.js:2400-2465` | 新图替换旧图 |
| 序列化 | `captureParams` 写 `source/patternTransform/fill/...` | `main.js:152/168-169` | 单值 |
| 反序列化 | `applySnapshotParams` 读单值 | `main.js:211-214` | 单值 |
| 变换 | `patternTransform` 单对象 | `main.js:69`、`main.js:2267-2277` | 单对象 |
| 填色 | `state.fill/region/regionGraph/selection` 单值 | `main.js:2436-2448` | 单值 |

## 2. 数据模型

### 2.1 结构体（= 总册 3.1，此处补字段来源映射）

| 新字段 | 来源（旧字段） | 备注 |
| --- | --- | --- |
| `item.id` | 新增 `nextPatternId()` | 风格同文本层 id（`nextTextId`，`main.js` 内） |
| `item.name` | `svgName` / 素材名 / 'AI 线稿' / 位图名 | 显示名 |
| `item.source` | `svgSource` | 枚举不变 |
| `item.svgText/svgSig` | `svgText/svgSig` | 原样 |
| `item.parsed/geom` | `parsed/geom` | 原样 |
| `item.renderMode/effectiveMode` | `state.renderMode/effectiveMode` | 下沉到项 |
| `item.sdf` | `state.sdf` | 下沉到项 |
| `item.transform` | `state.patternTransform` | 下沉到项 |
| `item.visible` | `state.patternVisible` | 下沉到项 |
| `item.fill/region/regionGraph/selection` | `state.fill/region/regionGraph/selection` | 下沉到项 |

### 2.2 handlers 契约（`main.js` 新增，唯一编辑入口）

```ts
addPattern(text, name, source, meta): PatternItem | null      // 解析+几何+region+SDF，追加并置顶选中
removePattern(id): void                                       // 删除单项（二次确认）
selectPattern(id): void                                       // 设 activePatternId + 清空填色工具 + sync + 虚线框
movePatternTo(id, toIndex): void                              // 拖拽排序
setPatternTop(id): void                                       // 移到数组尾（最顶层）
setPatternBottom(id): void                                    // 移到数组头（最底层）
setPatternTransform(id, patch): void                          // {x,y,scale,rotation} 合并 + clamp
setPatternFillColor(id, hex): void                            // 填色工具颜色（单项）
setPatternFill(id, regionId, hex|null): void                  // 填/擦某区域（走该项 applyPaint）
togglePatternVisible(id, v): void
clearPatterns(): void                                         // 清空全部（沿用 onClearLayer('pattern')）
```

### 2.3 undo/redo 边界

- `withHistory('追加图案', ...)`、`withHistory('重排图案', ...)`、`withHistory('图案变换', ..., {merge:true})`、`withHistory('图案填色', ...)`。
- `removePattern/clearPatterns` 沿用「二次确认 + 不可撤销」（与现状 `onClearLayer('pattern')` 一致）。
- 快照序列化：`captureParams` 写 `patternItems`（每项含 `svgText/name/source/aiMeta/materialMeta/transform/visible/fill/selection`）；**不序列化** `parsed/geom/sdf/region/regionGraph`（可由 `svgText` 重算）。

## 3. 关键流程

### 3.1 追加图案

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 上限检查 | `patternItems.length >= MAX_PATTERNS` → toast | 拒绝，不追加 |
| 2 | 解析 + 几何 | 复用 `loadSvg` 前 20 行逻辑（`main.js:2400-2423`） | 失败 → toast，不追加 |
| 3 | region/regionGraph | 每项各建一份（`regionFill.build`/`regionize.build`） | 失败 → null |
| 4 | SDF | 异步 `sdf.generate`（每项独立 fit） | 失败 → toast，不追加 |
| 5 | 落栈 | `push` + `activePatternId = id` + `renderer` 增 sprite + sync | — |

### 3.2 迁移

| 步骤 | 做什么 | 实现要点 |
| --- | --- | --- |
| 1 | 读旧字段 | `captureParams` 若存在 `patternTransform`（旧）且无 `patternItems` → 构造单元素数组 |
| 2 | 写新字段 | 新快照写 `patternItems`；读兼容旧字段 |
| 3 | 运行态迁移 | `defaultState` 直接产出空 `patternItems`；`loadSvg` 旧调用点改走 `addPattern` |

## 4. 文件级改动清单

| 文件 | 改动 | 风险 |
| --- | --- | --- |
| `js/main.js` | `defaultState`、`loadSvg→addPattern`、新增 handlers、`captureParams`/`applySnapshotParams` 双向迁移、`withHistory` 包边 | 高（面广，靠迁移单测兜底） |

## 5. 性能与内存预算

| 场景 | P50 | P95 | 说明 |
| --- | --- | --- | --- |
| 迁移（1 个旧快照） | < 1ms | < 5ms | 纯字段搬移 |
| 追加 1 图案（不含 SDF） | < 50ms | < 200ms | parse+geom+region |
| 重排/置顶置底 | < 1ms | < 5ms | 数组 splice |

## 6. 迁移与兼容

- 兼容红线：旧快照 `params.source/patternTransform/fill` 必须能无损迁移为单元素 `patternItems`，否则阻断（S8）。
- 旧字段清理：迁移完成后删除旧单值字段，不留「双真源」；分册外代码一律通过 helper 访问 `activePattern()`（返回当前项或 null）。

## 7. 验收与风险

### 验收

| 编号 | 断言 |
| --- | --- |
| M1 | `addPattern` 3 次后 `patternItems.length===3`，`activePatternId===最后一项 id` |
| M2 | `movePatternTo`/`setPatternTop/Bottom` 后数组顺序与预期一致 |
| M3 | 旧快照 `{patternTransform, fill:{fills:{3:'#fff'}},...}` 迁移后 `patternItems[0].transform/fill` 逐字段相等 |
| M4 | `setPatternTransform` 越界值被 clamp 到 `[-2048,2048]/[0.2,4]` |

### 风险

| 风险 | 缓解 | 兜底 |
| --- | --- | --- |
| 面广回归（总册 R1） | 迁移单测 + 访问收口 helper | 迁移层保留旧字段别名读 |

## 8. 已拍板

- Q1（MAX_PATTERNS=20）、Q5（旧 renderMode 保留为默认）已于 2026-11-29 拍板，见总册「已拍板」。

## 附：对接锚点

| 锚点 | 位置 |
| --- | --- |
| `defaultState` | `main.js:12` |
| `loadSvg` | `main.js:2400` |
| `captureParams` | `main.js:152` |
| `applySnapshotParams` | `main.js:211` |
| `withHistory` | `main.js`（history 封装） |
| `svgSig` | `main.js:2080` |
| `regionFill.build` | `region-fill.js:54` |
| `regionize.build` | `regionize.js` |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v0.1 | 2026-11-29 | 初稿 |
