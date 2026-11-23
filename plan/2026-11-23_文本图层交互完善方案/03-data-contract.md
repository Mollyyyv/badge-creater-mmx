# 分册 03 · 数据契约、迁移与撤销

> 归属：数据域。只做设计，不改代码。**字段语义以总册第 3 章为唯一真源。**

## 1. 本册范围

| 负责 | 不负责 |
| --- | --- |
| v1 → v2 迁移规则与幂等实现设计 | 自动适配算法（分册 01） |
| 撤销栈（文本编辑并入统一栈） | 手柄计算（分册 02） |
| 序列化/反序列化与快照兼容 | UI 文案 |

## 2. 契约变更清单（v1 → v2）

| 变更 | 类型 | 默认值 | 理由 |
| --- | --- | --- | --- |
| 新增 `arcRadius: number` | 新增字段 | `0.33` | 弧排半径从 `anchor.radius` 拆出（总册 D1） |
| `anchor.radius` 语义收窄 | 语义变更 | — | 只表示「排版中心位置半径」，不再兼作弧半径 |
| 新增 `_v: 2` | 版本标记 | `2` | 迁移幂等判据 |
| `heightOffset` 归一化为 0..1 | 语义变更 | `0.2` | v1 注释称 px@2048、UI 却 0..0.3、合成按 /0.3（`text-layers.js:6,27`、`ui.js:354`、`text-bake.js:229`） |
| 预设角度修正 | 数据修正 | — | 上弧 −150..−30 → −60..60；下弧 20..160 → 120..240（总册 5.1） |

**不变量**（写入 `deserialize` 后的断言，单测覆盖）：
1. `_v === 2`；
2. `arcRadius ∈ [0.15, 0.48]`；
3. `heightOffset ∈ [0, 1]`；
4. `autoShrink.minFontSize ≤ fontSize`；
5. 未知字段全量保留（JSON 1:1）。

## 3. 迁移算法

```
deserialize(json):
  arr = JSON.parse(json) 或 json
  for o of arr:
     v = o._v || 1
     if v < 2: o = migrateV1toV2(o)
     o = applyDefaults(o)      # 缺省字段用 defaultLayer 补齐
     o = clampAll(o)           # 按总册 3.2 约束表 clamp
  return arr

migrateV1toV2(o):
  if !o.arcRadius:
     if o.layoutMode === 'arc':
        o.arcRadius = clamp(o.anchor?.radius ?? 0.42, .15, .48)
        o.anchor = { mode: 'center' }        # 位置归中心（弧排的正常形态）
     else:
        o.arcRadius = 0.33                    # 非弧排：只补默认
  if o.heightOffset != null and o.heightOffset <= 0.3:
     o.heightOffset = clamp(o.heightOffset / 0.3, 0, 1)   # 旧值域 → 归一化
  else:
     o.heightOffset = 0.2
  o._v = 2
  return o
```

**幂等性**：`migrateV1toV2` 仅在 `_v<2` 时执行；对已迁移对象再执行不改变任何字段（单测：`migrate(migrate(x)) === migrate(x)`）。

**旧快照兼容**：快照 `params.textLayers` 与独立的文本层 JSON 都走同一 `deserialize`，迁移天然覆盖（【事实】快照保存/恢复在 `main.js` 的 `captureParams` / `applySnapshotParams` 中已调用 `NS.textLayers.serialize/deserialize`）。

**风险 R1 兜底**：迁移前把原始数组存到 `state.textLegacy`（会话内只读），若迁移后渲染异常，可一键回滚到 v1 字段（面板提供「回滚文本层数据」按钮，仅调试期显示）。

## 4. 撤销栈

### 4.1 结构（与 `regionHistory` 同构，【事实】`main.js:658`）

```ts
interface TextEdit {
  kind: 'text';        // 与区域编辑区分
  layerId: string;
  field: 'content' | 'rotation' | 'fontSize' | 'arcRadius' | 'anchor' | 'z' | 'visible' | 'material' | 'add' | 'remove' | 'clone';
  prev: any;           // 上一版值（add 时为 null）
  next: any;           // 本版值（remove 时为 null）
  time: number;
}
```

### 4.2 规则

| 规则 | 取值 | 理由 |
| --- | --- | --- |
| 入栈时机 | commit（内容）、手柄松手、面板 `change`、增删层、复制、重排 | 拖动过程不入栈，避免每帧一条 |
| 合并窗口 | 同一 `layerId+field` 在 400 ms 内的连续 `change` 合并为一条 | 滑块拖动只在停手后留一条 |
| 上限 | 50 条（超出丢最旧） | 内存 |
| 与区域栈的关系 | **共用** `state.history`，`Ctrl+Z` 按时间倒序统一撤销 | 用户心智只有一个撤销 |
| 撤销后 | 重烘受影响层 + 重合成 + 面板刷新 | — |

### 4.3 与既有 `regionHistory` 的迁移

- 保留 `regionHistory` 字段（不必改），新增 `history` 统一栈；`Ctrl+Z` 先看 `history`，为空再回退到 `regionHistory`（保证旧行为不回归）。
- P2 结束后若统一栈稳定，再把 `regionHistory` 合并（P3 清理项）。

## 5. 快照与导出契约

| 项 | 要求 |
| --- | --- |
| 快照内容 | `textLayers` 全量（含 `_v`）+ `textVisible` + `textSelection`（可空） |
| 恢复 | 走 `deserialize`（含迁移）→ 逐层 `refreshTextLayer(force)` → 合成 → 面板刷新 |
| 导出 | 与预览同一套 `bake + composite`，分辨率 `min(1024, exportRes)`，**字节级同源** |
| 未知字段 | 全程保留 |

## 6. 验收

| 编号 | 判据 |
| --- | --- |
| D-01 | v1 样例（含 polar 弧排）迁移后：`_v=2`、`anchor.mode='center'`、`arcRadius≈旧radius` |
| D-02 | 迁移幂等：连续迁移 3 次，JSON 完全相等 |
| D-03 | 未知字段 `__x` 在往返 + 迁移后仍存在 |
| D-04 | `clampAll` 对每个越界字段生效（12 条断言，覆盖总册 3.2） |
| D-05 | 撤销：commit → 撤销 → 内容回到上一版；再重做 → 回到新版 |
| D-06 | 400ms 合并窗口：连续 10 次 `change` 只入栈 1 条 |
| D-07 | 旧快照恢复后渲染与保存时一致（像素 diff = 0） |
