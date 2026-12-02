# P0 任务卡

---

## 卡 01：三个入口（新建层 / 新建框 / 套用到当前框）

- **Owner**：R
- **前置**：无
- **预计**：1.0 人日
- **并行**：与卡 02、卡 03 并行

### 根因
| 编号 | 事实 | 位置 |
| --- | --- | --- |
| F1 | `addTextLayer` 已有正确骨架但末尾**无 `focusTextEditor`** → 与 `＋文本框` 观感不同 | `js/main.js#addTextLayer` |
| F2 | `setTextParam` 无"整框套预设"能力 | `js/main.js#setTextParam` |
| F3 | `presetToLayer` 混有图层级字段 | `js/main.js#presetToLayer` |

### 步骤
1. `js/main.js` 新增常量 `BOX_PRESET_KEYS`（20 项白名单）与 `LAYOUT_PRESETS`（5 项内建布局）。
2. 新增 `addTextLayerWithPreset(presetId)`：复用 `addTextLayer` 骨架 + 末尾 `focusTextEditor()`。
3. 新增 `addTextBoxWithPreset(presetId)`：校验当前在文本层 → 取预设框级字段作 patch → `addTextBox`。
4. 新增 `applyPresetToBox(layerId, boxId, presetId)`：
   - 按白名单写入；`content` 仅在框为空时写入；`layout` 合并；**不碰** `rect` 等 12 个字段
   - `clampBox` → `refreshBox` → `syncTextPass` → `sync` → `updateTextPanel` → `syncFloatPanel`
   - 外层 `withHistory('应用版式')`
5. 在 handlers 上暴露 `onAddTextLayerWithPreset` / `onAddTextBoxWithPreset` / `onApplyPresetToBox`。

### 验收
| 命令 | 通过标准 |
| --- | --- |
| `node test-text-add-layer-modes.cjs` | 三情形 4/4：层 +1、新层 1 框、选中 1 框、layerMode='text' |
| `node test-preset-apply-to-box.cjs` | 20 字段被正确写入；12 字段不变；已有文字不被覆盖；11 个 id 全可用 |
| 全量 | ≥86 通过 |

### 不做
- 不改 `addTextLayer` 的签名与其原有调用方行为
- 不实现版本化/自定义预设

---

## 卡 02：悬停 11 项菜单

- **Owner**：I
- **前置**：无（可与卡 01 并行，用假 handlers 开发）
- **预计**：1.5 人日

### 根因
【事实】两个按钮只绑定 `click`；全库无 hover 菜单组件。

### 步骤
1. 新建 `js/add-menu.js`：`attach(btn, getItems, onPick)` + `close()`。
2. `index.html`：新增 `<div id="add-menu" class="add-menu" hidden></div>`（body 级）与 `<script>` 引入。
3. `css/style.css`：菜单 fixed 定位、白底、项 hover 高亮、名称+desc 两行。
4. `js/layer-stack.js`：`#btn-layer-new-text` 上 `attach(...)`，`onPick` → `onAddTextLayerWithPreset(id)`。
5. `js/ui.js`：`#btn-text-add-box` 上 `attach(...)`，`onPick` → `onAddTextBoxWithPreset(id)`。
6. 保留两个按钮原来的 `click` 默认行为（建默认层/默认框）。

### 验收
| 命令 | 通过标准 |
| --- | --- |
| `node test-add-menu.cjs` | B1–B8 全绿 |
| 静态 | `#add-menu` 唯一 |
| 目视 | 悬停 150ms 出菜单；从按钮移到菜单不消失 |

---

## 卡 03：布局下拉改为修改当前框

- **Owner**：R + I
- **前置**：卡 01（需要 `applyPresetToBox`）
- **预计**：1.0 人日

### 根因
【事实】当前 `preset:` 前缀走"新建图层"；`layout:` 只改 kind。用户要求 11 项都改当前框。

### 步骤
1. `js/ui.js` 的 `#sel-text-layout` change 监听改为**单一分支**：取当前层+框 → `onApplyPresetToBox(l.id, b.id, value)`；无框则 toast + 复位。
2. 6 个预设项的 value 去掉 `preset:` 前缀（改为裸 id）。
3. `updateLayoutSelect()` 回显 `layout:<kind>`。
4. 删除 `ui.js` 中对 `onAddTextLayerPreset` 的调用。
5. 下拉 `title` 改为「套用到当前文本框」；optgroup 文案改为「版式（套用到当前框）」。

### 验收
| 命令 | 通过标准 |
| --- | --- |
| `node test-text-layout-select.cjs`（改） | 11 项；任选一项 `textLayers.length` 不变；无 `onAddTextLayerPreset` 调用 |
| 全量 | ≥86 |

---

## 并行关系图

```
卡01(R) ──┐
           ├──→ 卡03(R+I) ──→ 阶段门 G-3
卡02(I) ──┘
```

---

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-03 | 初版 3 张卡 + 并行关系图 |
