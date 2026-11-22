# Task 7 评审 — 区域检查器面板（UI）

> 评审对象：提交 b8b7791「feat(region): region inspector panel」
> 依据：task-7-brief.md · task-7-report.md · task-7-review.pkg（+ 实读 index.html / js/ui.js / js/main.js / js/help.js / js/shader.js / js/regionize.js / js/materials.js / plan 两份）
> 全局约束逐字核对：不派 subagent、不改 EDT/SDF、复用 makeSlider/makeColorControl、材质 0..6、onRegion* 签名、颜色默认值来自 region.color。

---

## 判定一：Spec 合规 —— ✅ 合规

brief 全部条目与全局约束均满足。唯一「偏差」（面板放左栏而非 brief 标题所述「右栏」）经核实是 brief/计划自身的内部矛盾：brief 第 1 节的真实锚点是「底座面板之上」，而「底座图层」面板（data-panel="base"）实际在左侧 `#panel`，右侧 `#snapshot-panel` 只承载快照管理、无任何编辑面板。实现者按可验证锚点 + variant-B 布局落地在左栏底座之上，属**正确修正**而非违规。

## 判定二：任务质量 —— ✅ 合格（含若干 Minor / ⚠️ 改进点）

代码与既有写法一致（复用 makeSlider、FILL_SWATCH_COLORS、hex 校验范式），接线完整、无取空、无漏接；`node --check js/ui.js js/main.js js/help.js` 独立复验均退出码 0；报告 3 条疑虑判断全部成立。

---

## 逐条 Findings

### 重点核查项

**F1 · 控件 id 与 `$()` 取用一一对应 —— Critical · 通过**
updateRegionInspector 与 init 事件接线中共引用 17 个控件 id（region-status / region-single / region-multi / region-name / region-color / region-color-val / region-swatches / sel-region-material / region-height-slider / chk-region-visible / chk-region-locked / btn-region-up / btn-region-down / btn-region-reset / region-batch-color / region-batch-color-val / sel-region-batch-material），经程序化比对全部存在于 index.html，无取空、无漏接。四个模块级缓存引用（regionColorInput / regionColorHexInput / regionBatchColorInput / regionBatchColorHexInput）与 regionHeightSlider 均在 init 内、首次调用 updateRegionInspector 之前赋值；updateRegionInspector 顶部 `if (!regionColorInput) return;` 兜底早期调用。

**F2 · makeSlider 新增 onChange 是否破坏既有滑块 —— Critical · 通过**
签名由 3 参扩为 4 参（onChange 可选），`emit = onChange || (v => handlers.onParam(paramKey, v))` 对既有 8 处三参调用（mat/line/tex/layer/light/shape/base，见 ui.js 873/880/905/911/917/935/1028）行为完全等价，零回归。区域滑杆传 `paramKey=null` + onChange 箭头：因 onChange 为真值，paramKey 永不被解引用，`set()` 返回对象不受影响。无新造滑块组件。

**F3 · 单选回填与 handlers 调用 —— Critical · 通过（附注 z）**
- name → `$('region-name').value = r.name`；change → `onRegionName(id, value)` ✅
- color → `(r.colorOverride || r.color || '#000000').toLowerCase()`（先覆盖色、后原始色，符合 brief）；input/hex/色块均走 `onRegionColor(id, '#rrggbb')` ✅
- material → `String(r.material)`（0..6）；change → `onRegionMaterial(id, +value)` ✅
- height → `regionHeightSlider.set(r.heightOffset || 0)`；滑杆 → `onRegionHeight(id, number)` ✅
- visible/locked → `checked = r.visible !== false` / `!!r.locked`；change → `onRegionVisible/Locked(id, bool)` ✅
- z → **无展示控件**（brief 亦未指定 z 数值输入），仅「上移/下移」→ `onRegionZ(id, +1/-1)`，与 T5 增量签名一致 ✅
- 重置该区 → `onRegionColor(id,null)` + `onRegionMaterial(id,0)` + `onRegionHeight(id,0)` + `onRegionVisible(id,true)`，逐字匹配 brief ✅

**F4 · 多选批量遍历 selection.ids —— Critical · 通过**
批量颜色（input + hex change）与批量材质 change 均 `for (const id of state.selection.ids) handlers.onRegionColor/onRegionMaterial(id, …)`，逐区正确遍历；`state.selection.ids` 恒为 Set（defaultState/onClearSvg/selectRegion 均保证非空）。**Minor**：每区一次 applyRegionTextures 全量重烘焙 + sync，N 区即 N 次纹理重传，正确但低效——与 brief「逐区调用」指令一致，非缺陷。

**F5 · 面板放左栏（底座之上）—— Important · 实现者判断正确，brief 自相矛盾**
variant-B 布局（plan/2026-11-13_徽章UI改版变体B方案.md 标题即「左参数 + 中画布 + 右预设快照」，§3.3 明确右侧为快照预设管理面板）与现行 index.html 一致：左侧 `#panel` 收容全部编辑面板，右侧 `#snapshot-panel` 仅快照。brief/计划写「右栏新增」但锚点「底座面板之上」落在左栏，二者不可兼得。实现者以可验证锚点为准，把 `data-panel="region"` 插在 `data-panel="base"`（底座图层）之前、fill 之后，符合操作流排序与「底座面板之上」。**判定：偏离合理、正确，非违规**；建议在计划归档时把「右栏」措辞订正为「左侧参数面板、底座面板之上」，避免后续任务照抄。

**F6 · help.js region 四段齐全 —— Critical · 通过**
region 条目含 title/what/params/how/mis 四段（作用/参数/交互/误用），`data-help="region"` 与 HELP.region 键对应，内容覆盖名称/颜色/材质/高度/可见/锁定/层级/多选批量，与面板控件一致。

### 全局约束逐字核对

**F7 · 材质下拉选项值 0..6 与 T5 一致 —— Critical · 通过**
选项 0 = 「跟随全局（inherit）」；1..6 由 `NS.materials.KEYS.forEach((k,i) => value=String(i+1), text=PRESETS[k].name)` 生成，KEYS 顺序 copper/silver/gold/platinum/diamond/hologram → 1..6，与计划 Data Model L72、shader.js LUT 槽位 1..6、片元 `matRegion(slot)` 完全一致；面板提示行与 help 文案亦一致。

**F8 · 颜色默认值来自 region.color —— Critical · 通过**
`(r.colorOverride || r.color || '#000000')`，初始 colorOverride=null 时回退 r.color（regionize.toHex 产出小写 `#rrggbb`），符合约束；小写 hex 为 `<input type=color>` 合法值，与 fill 面板 `rgbToHex` 惯例一致。

**F9 · 不改 EDT/SDF、不派 subagent —— 通过**
diff 仅动 index.html / js/ui.js / js/main.js（1 行）/ js/help.js，未触碰 sdf.js / stroke-sdf.js / base-sdf.js；评审过程未发现 subagent 调用。

### 报告疑虑核对

**F10 · 疑虑 2（额外补 #region-batch-color-val）—— Minor · 成立、无害**
多选区额外补 hex 输入，与单选颜色控件/fill 面板结构一致，接线与校验正确，属增强，不影响 brief 条目。

**F11 · 疑虑 3（locked 语义）—— Minor · 成立、处理正确**
applyRegionOp 中 locked = 「不记撤销」而非「禁止编辑」，面板在锁定时仍可改值、仅不产生撤销记录；brief 未要求锁定后禁用编辑，实现保留既有 T5 语义正确。若后续需要「锁定=禁编辑」，属 T5 职责（applyRegionOp 门控），不在本任务范围。

**F12 · z 层级无渲染消费 —— ⚠️（跨任务，非本任务缺陷）**
「上移/下移」已正确接线 onRegionZ(±1)，但 grep 全仓 `.z` 发现 z 字段无任何渲染消费：shader.js 仅读 heightOffset/material/visible/colorOverride，applyRegionOp 注释明言「name/locked/z 不触渲染」。故两个按钮当前无可见效果。这属 T4/T5 未实现 z 排序的既有缺口（2.5D 高度场未做区域层叠），T7 接线本身正确；建议在 T10 回归时记录此已知限制，避免误判为 T7 缺陷。

**F13 · node --check —— 通过**
独立复验 `node --check js/ui.js / js/main.js / js/help.js` 均 EXIT=0（报告声明属实）。

---

## 附注（非阻断）

- resetAll 与 NS.ui 导出均已加入 updateRegionInspector（diff ui.js 508 / 515 行），main.js selectRegion 末尾 sync 后调用，选中变化即时刷新，符合 brief 第 3 节。
- updateRegionInspector 顶部守卫仅判 regionColorInput、未判 regionHeightSlider；因 init 内两赋值之间无该函数调用，实际安全（F1 已覆盖）。
- 状态行对 regionGraph 为空新增「当前图案没有可编辑区域」分支，较 brief「点击画布选中区域」更友好，属正向增强。
