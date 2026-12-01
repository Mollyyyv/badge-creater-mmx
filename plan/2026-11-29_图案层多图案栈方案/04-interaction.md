# 04 · 图案栈交互（多选导入 / 缩略图排序 / 虚线选中框 / 置顶置底）

> 文档状态：v0.1 草案（可评审）
> 定位：承接总册第 5.4 章的交互可实现投影
> 范围：只定义素材多选、图案栈 DOM、拖拽排序、置顶/置底、虚线框的交互与样式契约；**本文件不改任何应用代码**
> 与总册关系：总册第 3 章字段的唯一可实现映射，字段语义以总册为准

## 0. 结论先行

1. 素材栏加「多选模式」：每张素材卡加勾选框 + 顶部「导入选中（N）」，导入即 `addPattern` 循环追加，`activePatternId` = 最后导入项。
2. 图案栈 = 「图案层」卡进入后，在侧栏 `#layer-list` 内把单张「图案」卡替换为「图案」分组卡 + 子列表（每项一张卡：缩略图 + 名称 + 置顶/置底/删除/显隐），复用文本层拖拽排序（`layer-stack.js:327-372`）。
3. 虚线选中框 = 泛化 `selection-overlay.js`（或新 `pattern-overlay.js`）为 activePattern 画变换 AABB，**含 8 手柄移动 + 旋转柄**（旋转经 `setPatternTransform(id,{rotation})` 写回，复用 `selection-overlay.js` 已有的「8 手柄 + 旋转柄 + 读数」实现）。
4. 置顶/置底 = `setPatternTop/Bottom`，即数组移尾/移头，零 SDF 重算。

## 1. 现状基线

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 素材单点导入 | 点卡片即 `onFile` 替换 | `materials-library.js:121` | 无多选、替换语义 |
| 图案单卡 | `layer-stack.js:386` 单「图案」卡 | `layer-stack.js:382-394` | 无子列表 |
| 拖拽排序 | 仅文本层 `draggable`+`bindDragTarget` | `layer-stack.js:186/327-372` | 图案不可拖 |
| 虚线框 | `selection-overlay.js` 仅文本框（`activeLayer` 仅 text） | `selection-overlay.js:17-27` | 图案无框 |
| 置顶/置底 | 无（文本层有 `onMoveTextLayer` ±1） | `main.js:2903` | 无快速置顶 |

## 2. 数据模型（本域 DOM 结构）

```html
<!-- #layer-list 内，图案层进入（layerMode==='pattern'）时： -->
<div class="layer-card group" data-layer-id="pattern">
  <span class="layer-badge pattern">图案</span>
  <span class="layer-name">图案层</span>
  <button class="btn" data-act="add-pattern">＋ 导入图案</button>
</div>
<!-- 子列表（patternItems 自顶向下显示，同文本层「上层在前」） -->
<div class="pattern-stack" id="pattern-stack">
  <!-- 每项：可拖拽，data-pattern-id=item.id -->
  <div class="layer-card pattern-item selected" data-pattern-id="...">
    <img class="layer-thumb" src="缩略图">
    <span class="layer-name">书-单本</span>
    <span class="layer-badge">#1</span>
    <div class="layer-actions">
      <button data-act="top">置顶</button>
      <button data-act="bottom">置底</button>
      <button data-act="del">删除</button>
      <button data-act="eye">显隐</button>
    </div>
  </div>
</div>
```

缩略图：`renderer.capturePatternThumbnail(itemId, 96)`（新增，隐藏其他 sprite 只渲染该项，参考 `captureLayerThumbnail`，`renderer.js:548`）。

## 3. 关键流程

### 3.1 多选导入

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 进入多选 | 素材栏「多选」开关；点卡片切换勾选态 | — |
| 2 | 导入 | `导入选中（N）` → 逐项 `handlers.onImportPattern(svgText, name, 'builtin-material', meta)` | 某项失败 → 跳过 + toast，继续 |
| 3 | 结束 | 最后成功项设为 activePatternId | 全部失败 → 无变化 |

### 3.2 拖拽排序 + 置顶/置底

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 拖拽 | `draggable` + `bindDragTarget`（复制文本层逻辑，`layer-stack.js:350`） | 落点计算同文本层 |
| 2 | 落点 | `handlers.onMovePatternTo(id, toIndex)` | 顺序不变 → 忽略 |
| 3 | 置顶/置底 | `setPatternTop/Bottom` → splice 移尾/移头 | — |

### 3.3 虚线选中框

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 计算 AABB | `renderer.extentOf(item.transform, radiusUv)`（`renderer.js:710`）+ `getViewMetrics`（`renderer.js:756`） | 无 sdf → 无框 |
| 2 | 画框 | 复用 selection-overlay 的 DOM 命中块：8 手柄 + 旋转柄 + 读数（`selection-overlay.js:2` 已有此套件） | — |
| 3 | 移动/旋转写回 | 手柄拖拽 → `setPatternTransform(id, {x,y,scale,rotation})`；旋转柄 → 只改 rotation | 越界 clamp（−2048..2048 / 0.2..4 / −180..180） |
| 4 | 同步 | `sync()` / 拖动中每帧 `applyEl` | — |

## 4. 文件级改动清单

| 文件 | 改动 | 风险 |
| --- | --- | --- |
| `js/materials-library.js` | 多选模式 + `onImportPattern` | 低 |
| `js/layer-stack.js` | 图案分组卡 + 子列表 + 拖拽 + 置顶/置底/删除/显隐 | 中 |
| `js/selection-overlay.js`（或新 `js/pattern-overlay.js`） | 图案项虚线框 | 中 |
| `js/renderer.js` | `capturePatternThumbnail(itemId, maxSize)` | 低 |
| `js/main.js` | `onImportPattern/onMovePatternTo/setPatternTop/Bottom/selectPattern` handlers | 中 |
| `css/style.css` | `.pattern-stack / .pattern-item / .mat-check` 等 | 低 |

## 5. 性能与内存预算

| 场景 | P50 | P95 | 说明 |
| --- | --- | --- | --- |
| 缩略图（N 项） | < 300ms/项 | < 600ms/项 | `capturePatternThumbnail` 单项渲染；拖拽期 300ms 节流（同 `layer-stack.js:54`） |
| 拖拽/置顶置底 | 零 SDF 重算 | — | 仅 childIndex + sync |

## 6. 迁移与兼容

- 图案栈在 `layerMode !== 'pattern'` 时收起为单张「图案」卡（保持现有外观）；进入后才展开子列表。
- 旧「清空图案」语义改为「清空全部图案」（`clearPatterns`），二次确认文案更新。

## 7. 验收与风险

### 验收

| 编号 | 断言 |
| --- | --- |
| U1 | 勾选 3 个素材点导入，`patternItems.length===3`，栈内 3 张缩略图 |
| U2 | 拖拽栈内卡片到底，`patternItems` 顺序变化且画布遮挡同步 |
| U3 | 点「置顶」，该项移到 `patternItems` 尾；点「置底」移到头 |
| U4 | 点画布选中图案后出现虚线框，换选后框位置/大小跟随 |
| U5 | 删除单项，`patternItems.length-1`，画布该项消失 |

### 风险

| 风险 | 缓解 | 兜底 |
| --- | --- | --- |
| 缩略图拖慢交互 | 300ms 节流 + 惰性生成 | 无缩略图用占位 |

## 8. 已拍板

- Q1（MAX_PATTERNS=20）、Q3（左键选图案、区域走子页签）、Q4（给旋转手柄）、Q5（旧 renderMode 保留为默认）已于 2026-11-29 拍板，见总册「已拍板」。

## 附：对接锚点

| 锚点 | 位置 |
| --- | --- |
| 素材点击载入 | `materials-library.js:121` |
| 图案单卡 | `layer-stack.js:386` |
| 文本层拖拽 | `layer-stack.js:327-372` |
| 文本层缩略图 | `layer-stack.js:48-72` |
| selection-overlay 文本框 | `selection-overlay.js:17-27` |
| captureLayerThumbnail | `renderer.js:548` |
| extentOf | `renderer.js:710` |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v0.1 | 2026-11-29 | 初稿 |
| v0.2 | 2026-11-29 | Q4 拍板：虚线框给旋转手柄；3.3 补旋转写回步骤 |
