# 分册 01：三个新建/套用入口

- 归属阶段：P1
- Owner：**R**（渲染/模型）
- 上游契约：[`00-master.md`](./00-master.md) §3
- 状态：待评审

---

## 1. 目标

提供三个语义清晰的入口，供 UI 调用：

| 入口 | 语义 | 调用方 |
| --- | --- | --- |
| `onAddTextLayerWithPreset(presetId)` | 新建文本层（内含 1 个按预设初始化的框）并进入编辑态 | `＋文本层` 下拉 |
| `onAddTextBoxWithPreset(presetId)` | 在当前文本层新建一个框（按预设初始化） | `＋文本框` 下拉 |
| `applyPresetToBox(layerId, boxId, presetId)` | 把预设的框级字段套到已有框（不新建） | 「布局」下拉 11 项 |

---

## 2. 根因（带位置）

| 编号 | 事实 | 位置 |
| --- | --- | --- |
| F1 | `＋文本层` 只调 `onAddTextLayer(null)`，不带预设、不进编辑态 | `js/layer-stack.js:671-672` |
| F2 | `＋文本框` 只调 `handlers.onAddTextBox(layerId)`，不带预设 | `js/ui.js:740-743` |
| F3 | `addTextLayer` 已有正确骨架（建层/推入/选中/刷新），但**末尾无 `focusTextEditor`** | `js/main.js#addTextLayer` |
| F4 | `defaultLayer` **自带 1 个框** | `js/text-layers.js#defaultLayer` |
| F5 | `setTextParam` 只能逐字段写，无"整框套预设"能力 | `js/main.js#setTextParam` |
| F6 | `presetToLayer` 同时含图层级（name/z/opacity）与框级字段 | `js/main.js#presetToLayer` |

---

## 3. 设计

### 3.1 `addTextLayerWithPreset(presetId)`

```
1. 查预设：TEXT_PRESETS_V2.find(id) → 无则该 id 视为「内建布局预设」(layout:xxx)，
   有则用其 boxes[0] 作为首框的 patch
2. 复用 addTextLayer 的骨架（层数上限检查 → 建层 → push → 选中首框 → 刷新）
3. ★ 末尾补：focusTextEditor() —— 这是与「＋文本框」观感一致的关键
4. ★ 已含 syncFloatPanel()
```

**三情形为何天然满足**：`addTextLayer` 无条件 `push` 新层并设 `state.textSelection = layer.id`，与调用前的 `layerMode` 无关。因此 `group/base/pattern/text` 四种状态下结果一致。

### 3.2 `addTextBoxWithPreset(presetId)`

```
1. 前置：当前必须处于文本层（findTextLayer(state.textSelection) 非空）
   —— 否则 toast「请先进入一个文本图层」，返回 null
2. 取预设的框级字段作为 patch
3. 调现有 addTextBox(layerId, patch)
```

### 3.3 `applyPresetToBox(layerId, boxId, presetId)`

```
1. 定位：findTextLayer(layerId) → boxes.find(id===boxId)，任一缺失则 toast 并返回 false
2. 取 patch：
   - 6 个版式预设 → preset.boxes[0]
   - 5 种布局 → { layout: { kind } }（见总册 §3.3）
3. 按白名单写入（总册 §3.2 的 20 个字段）：
     for (k of BOX_LEVEL_KEYS) {
       if (!(k in patch)) continue;
       if (k === 'content') { if (!box.content) box.content = patch.content; continue; }  // Q2
       if (k === 'layout') { box.layout = { ...box.layout, ...patch.layout }; continue; }
       box[k] = clone(patch[k]);
     }
4. clampBox(box) → syncLayerMirror(layer) → refreshBox(layer, box, true)
5. syncTextPass() → sync() → updateTextPanel() → syncFloatPanel()
6. 整体包在 withHistory('应用版式') 里（一次撤销）
```

**关键约束**：不写 `rect/fit/rotation/scale/stretch/id/z/name/visible/locked/legacy`（总册 §3.2）。

---

## 4. 验收

| 编号 | 判据 | 方法 |
| --- | --- | --- |
| A1 | `addTextLayerWithPreset` 在 4 种 `layerMode` 下都能调，层数 +1 | 单测 |
| A2 | 新层 `boxes.length === 1`（不是 2） | 单测 |
| A3 | 新建后 `selectedBoxIds.length === 1` 且 `layerMode === 'text'` | 单测 |
| A4 | `addTextLayerWithPreset` 调用了 `focusTextEditor` | 静态 + 单测（注入 spy） |
| A5 | 无文本层时 `addTextLayerWithPreset` 仍能建层 | 单测 |
| A6 | `applyPresetToBox` 只改白名单内字段；`name/z/opacity/rect` 不变 | 单测（逐字段比对） |
| A7 | 已有内容的框不被预设文案覆盖；空框会写入 | 单测 |
| A8 | `applyPresetToBox` 对 11 个 id 全部可用（6 预设 + 5 布局） | 单测循环 |
| A9 | 层数/框数达上限时 toast 且返回 null，不抛异常 | 单测 |

---

## 5. 风险（本分册专属）

| 编号 | 风险 | 概率 | 影响 | 缓解 | 兜底 |
| --- | --- | --- | --- | --- | --- |
| R1-1 | `addTextLayer` 被改了却没意识到它被多处调用 | 中 | 中 | **不改** `addTextLayer` 签名，只在其末尾加聚焦；新增独立入口 | 回退聚焦调用 |
| R1-2 | 预设的 `rect` 让新建框跑到奇怪位置 | 中 | 低 | 新建时用 `presetToLayer` 已有逻辑（含 rect）；**套到已有框时不碰 rect** | — |
| R1-3 | 白名单按名排除会误伤框自身的 `name`/`z` | 中 | 中 | 用**显式白名单**而非"排除图层字段"（总册陷阱记录） | — |

---

## 6. 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-03 | 初版：三入口设计、白名单写入、三情形天然满足的论证 |
