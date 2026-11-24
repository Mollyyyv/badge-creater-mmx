# P0 任务卡（可直接开工）

> 范围：需求 1–3 的全部入口改造 + 文本材质 LUT 兜底 + 回归基线。
> 约定：每张卡可独立提交、独立回滚；验收证据写进提交说明。
> 后续 P1（新建聚焦/实时输入/旋转/右键菜单）、P2（双图材质/字体库）见文末索引。

## P0-1 删除顶栏四模式按钮，新增「整体」侧栏卡

**目标**：图层入口只保留侧栏；四种 `layerMode` 仍全部可达。
**根因**：`index.html:638-643` 的 `#layer-mode-seg` 与侧栏重复表达；`js/ui.js:1507-1510` 绑定该 DOM；`js/layer-stack.js:204-208` 无 group 卡。
**改动文件**

| 文件 | 改动 |
| --- | --- |
| `index.html` | 删除 `#layer-mode-seg` 整块（保留 `.lb-chk` 与 `#layer-hint`） |
| `js/ui.js` | `updateLayerBar`（749-766）删除 `seg` 分支；删除 1507-1510 绑定 |
| `js/layer-stack.js` | items 增加 `{kind:'group', id:'group'}`；`activeOf` 支持 group；`makeCard` 对 group 渲染「整体」徽标与名称 |
| `js/main.js` | `onEnterLayer` 已支持 group（1983-1986），无需改 |
| `js/help.js` | 底板/文本条目去掉「顶部工具栏」表述 |

**步骤**
1. 删 DOM，跑页面确认无 `Uncaught TypeError`。
2. 删绑定与 `updateLayerBar` 的 seg 分支；`updateLayerBar` 仍更新复选框与提示。
3. `layer-stack.js` 增加 group 项：`activeOf` 把 `'group'` 返回 `'group'`；卡片无 eye/lock，缩略图用 `renderer.captureLayerThumbnail('group')`（若未实现则先留空 + 文字徽标）。
4. 卡片点击走 `onEnterLayer('group')`。
5. `help.js` 文案更新。

**验收**
- `document.querySelectorAll('#layer-mode-seg').length === 0`。
- 依次点底板/图案/整体/文本卡，`Badge.state.layerMode` 分别为 `base/pattern/group/text`。
- 快捷键 1/2/3/4 行为不变。
- 控制台 0 error。

**风险**：group 缩略图缺失 → 先用文字徽标，P1 再补合成缩略图。

## P0-2 参数调试抽屉 + 底板参数迁移

**目标**：悬停底板卡出现「参数调试」，点击在侧栏展开原「底座图层」。
**根因**：底座 `<details>` 在参数页（`index.html:816-861`，父容器 `:672`）；图层栈每帧可能重建（`js/layer-stack.js:202-225`），不能内联。
**改动文件**

| 文件 | 改动 |
| --- | --- |
| `index.html` | `#pane-layers` 末尾加 `#layer-params-drawer` + `#layer-param-slot`；`#pane-params` 末尾加 `#param-stash`（hidden）；把 `data-panel="base"` 的 `<details>` 放进 stash |
| `js/ui.js` | 新增 `showLayerParams(id)`/`closeLayerParams()`；`initLeftPanel` 绑定 × 与 Esc |
| `js/layer-stack.js` | 底板卡增加 `.layer-params-btn`（hover 显示），click `stopPropagation` + `handlers.onOpenLayerParams('base')` |
| `js/main.js` | `defaultState` 加 `paramsLayerId:null`；handlers 加 `onOpenLayerParams/onCloseLayerParams` |
| `css/style.css` | `.layer-params-drawer` 布局、`.layer-params-btn` hover/focus 显示 |

**步骤**
1. 建抽屉骨架（header：kind/name/×；body：slot），默认 `hidden`。
2. `#param-stash` 接收节点；迁移用 `slot.appendChild($('...'))`，不 clone、不 innerHTML。
3. `showLayerParams('base')`：`state.paramsLayerId='base'`；迁节点；`drawer.hidden=false`；调 `NS.ui.updateBase()`。
4. 关闭：`paramsLayerId=null`；`drawer.hidden=true`；节点留在 slot。
5. 卡片按钮：`opacity:0` 默认，`:hover/:focus-within` 到 1；点击 `preventDefault/stopPropagation`。
6. Esc 关闭（仅当抽屉可见且焦点不在输入框）。

**验收**
- 悬停底板卡显示「参数调试」；点击展开；再点关闭。
- 抽屉内 11 项参数可调：边框宽度改 → 底座 SDF 重建 +1；大小/旋转/位置改 → 重建 +0（看 `state.base` 或控制台计数）。
- 参数页 DOM 无 `[data-panel="base"]`。
- 打开抽屉 `document.activeElement` 不变。
- `node test-base-sdf.cjs` 仍通过。

**风险**：节点迁移后 `initCollapse` 失效 → 键 `data-panel` 不变；抽屉内第一张卡默认 `open`。

## P0-3 图案参数组迁移

**目标**：悬停图案卡出现「参数调试」，展开「图案层/区域/材质预设/程序化纹路」4 卡。
**根因**：同 P0-2；4 张卡分别在 `index.html:735-771`、`773-814`、`1010-1028`、`1030-1038`。
**改动文件**

| 文件 | 改动 |
| --- | --- |
| `index.html` | 4 个 `<details>` 移入 `#param-stash`；新建 `<div id="pattern-param-group">` 作为迁移容器 |
| `js/ui.js` | `showLayerParams('pattern')` 按固定顺序迁入 4 卡；调 `updateTransforms/updateMat/updateTexVisibility/updateFill` |
| `js/layer-stack.js` | 图案卡增加「参数调试」按钮 |
| `js/main.js` | handler 复用 `onOpenLayerParams` |
| `js/help.js` | 图案条目补「参数调试」路径 |

**步骤**
1. 按 §3.3 顺序把 4 卡 append 到 `#pattern-param-group`，再把 group 放入 slot。
2. 关闭时整组留在 slot；切换到底板/文本时先把 group 搬回 stash。
3. 刷新函数按现有初始化顺序调用，避免 `updateFill` 在 `state.region` 未就绪时报错（判空）。

**验收**
- 抽屉内顺序：图案层 → 区域 → 材质预设 → 程序化纹路。
- 构图滑块、区域填色、区域材质、纹路类型全部仍生效。
- 参数页无这 4 张卡。
- `node test-region.cjs && node test-palettes.cjs` 通过。

**风险**：`updateFill` 依赖 `fillColorInput` 已初始化 → 在 `init` 后调用；判空保护。

## P0-4 文本属性卡迁入抽屉（为 P1 聚焦铺路）

**目标**：文本属性不再在参数页；点文本卡「参数调试」在抽屉展开。
**根因**：`index.html:868-1008` 属参数页，且 `js/ui.js:1295-1298` 把它 `prepend` 到参数页顶部。
**改动文件**

| 文件 | 改动 |
| --- | --- |
| `index.html` | `data-panel="text"` 的 `<details>` 移入 `#param-stash` |
| `js/ui.js` | 删除 `textSec.prepend`（1295-1298）；`showLayerParams(textId)` 迁入并调 `updateTextPanel()` |
| `js/layer-stack.js` | 文本卡增加「参数调试」按钮（与 eye/lock 并列，hover 显示） |
| `js/main.js` | `paramsLayerId` 跟随文本层；层删除时若指向该层 → 置 null 并关抽屉 |
| `css/style.css` | 文本卡按钮不挤占名称宽度（`flex:none`） |

**步骤**
1. 迁移节点，保持所有 id。
2. `showLayerParams(textId)`：先 `state.textSelection=textId`（不改变 `layerMode`），再迁节点、刷新。
3. 层删除/切层时校验 `paramsLayerId` 是否仍存在。
4. 保留参数页其他卡（源文件/AI/光源/立体参数/预览）。

**验收**
- 文本卡「参数调试」展开后，所有文本控件可用，值与当前框一致。
- 参数页无 `[data-panel="text"]`。
- 删除当前文本层：抽屉关闭、无报错。

**风险**：`updateTextPanel` 内部调用 `selectionOverlay.render()` → 抽屉迁移后仍应正常；若 render 抛错，先修判空。

## P0-5 材质 LUT 兜底（预览 + 导出）

**目标**：无区域图时，文本/区域的材质槽 1..6 仍读到预设，不回落白纹理。
**根因**：`js/main.js:1301` 与 `js/exporter.js:250-254` 用 `rg ? regionLutPixels(rg) : null`；`renderer.js:552` 回落 `Texture.WHITE`；`matRegion` 采样白纹理。
**改动文件**

| 文件 | 改动 |
| --- | --- |
| `js/main.js` | `applyRegionTextures` 第三参始终 `NS.regionize.regionLutPixels(rg)` |
| `js/exporter.js` | LUT 不判空，始终 `regionLutPixels(state.regionGraph)` |
| 无 | `regionize.regionLutPixels` 已支持 `rg=null`（`js/regionize.js:392-410`） |

**步骤**
1. 改两处调用。
2. 在控制台设 `Badge.state.regionGraph=null`，调 `Badge.renderer.setRegionTextures(null,null,Badge.regionize.regionLutPixels(null))`，确认 `uRegionLut` 不是 WHITE。
3. 导出同场景对比。

**验收**
- `regionGraph=null` 时，文本材质槽选「黄金」：文字为金色，不是白色；导出同样。
- `uRegionOn` 仍为 0（区域 id 读取关闭），不影响图案。
- `node test-shader-syntax.cjs` 通过。

**风险**：LUT 纹理常驻 2KB，可忽略；`uRegionOn` 门控不要误改。

## P0-6 回归基线与证据

**目标**：P0 改动可证明没破坏既有能力。
**改动文件**

| 文件 | 改动 |
| --- | --- |
| `plan/2026-11-24_图层入口与文本体系优化方案/P0-实施状态.md`（新增） | 记录命令输出、截图、计数 |
| 无代码 | — |

**步骤**
1. 跑 `node test-base-sdf.cjs && node test-stroke-sdf.cjs && node test-adjust.cjs && node test-clip.cjs && node test-region.cjs && node test-palettes.cjs`。
2. 跑 `node test-text-schema-v3.cjs && node test-text-bake-v3.cjs && node test-text-layout-rect.cjs && node test-history.cjs`。
3. 浏览器截图：默认态、底板参数调试展开、图案参数调试展开、文本参数调试展开。
4. 记录 SDF 重建计数（边框宽度 vs 大小）。

**验收**
- 上述命令全过；截图 4 张；计数符合 P0-2。
- 控制台 0 error。

## 依赖与并行

```
P0-1（独立，第一天）
P0-4（独立，第一天）
P0-5（独立，第一天）
P0-2 ──► P0-3 ──► P0-4 的抽屉复用（若 P0-4 先做可后补）
P0-6 依赖 P0-1..P0-5 全部完成
```

## P0 退出标准（逐条可验）

- [ ] `#layer-mode-seg` 数量为 0；4 种模式侧栏可达。
- [ ] 底板/图案/文本卡均有 hover「参数调试」，抽屉可开可关。
- [ ] 参数页不再含 `base/pattern/region/mat/tex/text` 六张卡。
- [ ] 无区域图时文本黄金材质为金色（预览 + 导出）。
- [ ] 6 套内核/契约 Node 测试全过；4 张截图归档。
- [ ] 控制台 0 error。

## 后续索引

| 阶段 | 任务 | 分册 |
| --- | --- | --- |
| P1-1 | 新建文本框聚焦 + 实时预览（预览/提交双通道） | `02-text-interaction.md` §3 |
| P1-2 | 旋转手柄可发现性 + 多选绕组心旋转 | `02-text-interaction.md` §2.4 |
| P1-3 | 右键简易操作栏（字体/字号/材质/布局） | `03-text-material.md` §3 |
| P1-4 | 菜单 ↔ 侧栏双向同步 | `03-text-material.md` §3.4 |
| P2-1 | 文本双图材质（距离场法线 + 颜色图） | `03-text-material.md` §4 |
| P2-2 | 字体注册表 + 22 项可见系统字体 + 5 项预留 | `04-fonts.md` |
| P2-3 | parity（SSIM/ΔE）与性能收口 | 总册 §6–§7 |
