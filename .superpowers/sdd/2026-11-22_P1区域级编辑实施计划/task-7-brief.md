# Task 7 brief — 区域检查器面板（UI）

P1 第 7 个任务：右栏新增「区域」检查器，选中区域后能改 名称/颜色/材质/高度/可见/锁定/层级，多选时批量改色/材质。

## 1. index.html（右栏面板，底座面板之上）
新增 `<details class="sec" data-panel="region" open>`，summary「区域」+ help-btn（data-help="region"）。内部结构：
- 状态行 `#region-status`：未选中→「点击画布选中区域」；单选→「区域 #id · kind」；多选→「已选 N 个区域」。
- 单选区（`#region-single`）：名称 `<input id="region-name">`；颜色 `<input type="color" id="region-color">` + hex 输入 `#region-color-val` + 8 色块 `#region-swatches`（仿 fill 面板）；材质下拉 `#sel-region-material`（选项：inherit=跟随全局 + 6 预设）；高度滑杆容器 `#region-height-slider`；复选 `#chk-region-visible`「可见」、`#chk-region-locked`「锁定」；按钮「上移」「下移」「重置该区」。
- 多选区（`#region-multi`）：批量颜色 `#region-batch-color` + 批量材质下拉 `#sel-region-batch-material`。
- 提示行：材质槽 0=inherit、1..6=铜/银/金/铂/钻/全息。

## 2. js/ui.js
- `SLIDERS.region = { height: { label: '区域高度 px', min: 0, max: 40, step: 0.5 } }`（R9：px@2048）。
- 新增 `updateRegionInspector()`：读 `state.selection.ids` 与 `state.regionGraph`，切换 `#region-single`/`#region-multi` 显隐、填充状态行、名称/颜色/材质/高度/复选/按钮态；单选把当前值回填控件（颜色回填 colorOverride 或 color）。
- 事件接线（在 init 里，仿 fill/base 面板写法）：
  - `#region-name` change → `handlers.onRegionName(selId, value)`
  - `#region-color` input → `handlers.onRegionColor(selId, value)`；hex/色块同 fill 面板逻辑
  - `#sel-region-material` change → `handlers.onRegionMaterial(selId, +value)`
  - 高度滑杆（makeSlider）→ `handlers.onRegionHeight(selId, value)`
  - `#chk-region-visible` → `handlers.onRegionVisible(selId, checked)`
  - `#chk-region-locked` → `handlers.onRegionLocked(selId, checked)`
  - 上移/下移 → `handlers.onRegionZ(selId, +1/-1)`
  - 重置该区 → `handlers.onRegionColor(selId, null)` + `handlers.onRegionMaterial(selId, 0)` + `handlers.onRegionHeight(selId, 0)` + `handlers.onRegionVisible(selId, true)`
  - 批量颜色/材质 → 遍历 `state.selection.ids` 逐区调用 onRegionColor/onRegionMaterial
- 把 `updateRegionInspector` 加入 `NS.ui` 导出与 `resetAll()`。

## 3. js/main.js（一行）
在 `selectRegion` 末尾（sync 之后）加 `if (NS.ui.updateRegionInspector) NS.ui.updateRegionInspector();`（选中变化刷新检查器）。

## 4. js/help.js
新增 `region` 帮助条目（四段：作用/参数/交互/误用）。

## 验证
- `node --check js/ui.js js/main.js` 通过。
- 静态：updateRegionInspector 的字段回填/事件 id 与 index.html 控件 id 一一对应（无 `$` 取空）。

## 约束
- 不派 subagent；不改 EDT/SDF；材质下拉选项值必须 0..6 与 T5 约定一致；颜色默认值来自 region.color（十六进制）。

## 报告契约
完整报告写 C:\Users\mumuxi\Desktop\徽章生成器-伪3D\.superpowers\sdd\2026-11-22_P1区域级编辑实施计划\task-7-report.md；返回只含：状态、提交 hash、node --check 结果、疑虑。
