# 界面布局与交互重构方案（文档入口）

> 版本：v1.0（2026-11-25）
> 目标：左栏索引等宽、图层卡图标化操作与拖拽排序、文本图层右键新建五种分布文本框、参数调试浮窗化、顶栏可读性重排、导出参数收进弹层。
> 适用仓库：`C:\Users\mumuxi\Desktop\徽章生成器-伪3D`（原生 JS + PixiJS v7 Filter + 单页 `index.html`，无构建步骤）
> 边界：**本方案只做设计，不改任何应用代码**。执行按 `P0 → P1 → P2 → P3` 推进，每阶段用 `00-master.md` 第 9 章验收。

## 文档地图

| 文件 | 内容 | 读者 |
| --- | --- | --- |
| [`00-master.md`](00-master.md) | 总册：决策基线、架构、数据契约、六项需求逐项落地、测试矩阵、性能预算、风险、DoD、演示、交付物 | 全员，先读 |
| [`01-sidebar-layers.md`](01-sidebar-layers.md) | 分册 ①：左栏等宽页签、图层卡图标操作、Ctrl+C、拖拽排序、固定层清空语义 | 侧栏/图层工程师 |
| [`02-param-float.md`](02-param-float.md) | 分册 ②：参数调试浮窗（单层壳、可拖拽、位置记忆、层级与边界） | 交互工程师 |
| [`03-text-context-menu.md`](03-text-context-menu.md) | 分册 ③：右键菜单与「新建文本框」五种分布、放置规则、纯函数契约 | 文本/交互工程师 |
| [`04-topbar-export.md`](04-topbar-export.md) | 分册 ④：顶栏字号/配色/对比度、导出参数弹层与会话状态 | 顶栏/导出工程师 |
| [`roles.md`](roles.md) | 角色边界、接口契约（先冻结）、评审门、交接清单 | 全员，开工前读 |
| [`p0-task-cards.md`](p0-task-cards.md) | 首批可直接开工的任务卡（文件/步骤/验收/测试）+ 依赖图 | 开发/QA |
| [`实施状态.md`](实施状态.md) | 每个任务卡的完成状态与验收证据回填位置 | 主控/QA |

**执行顺序**：`P0（结构止血 + 等宽页签 + 图标操作）→ P1（浮窗 + 右键菜单 + 拖拽）→ P2（顶栏 + 导出弹层）→ P3（回归与收口）`。
每个阶段结束用总册第 9 章「DoD 与阶段门」验收，**未通过不进入下一阶段**。

## 关键约定（唯一真源）

1. **唯一真源（图层顺序）** = `state.textLayers[]` 的数组下标；`z = 10 + index`，数组尾 = 最上层。固定层 `group / base / pattern` 不参与排序。
2. **唯一编辑入口（图层写操作）** = `main.js` 的 `handlers`；`layer-stack.js` 只渲染与转发，不直接改模型。
3. **唯一编辑入口（文本框新增）** = `handlers.onAddTextBox(layerId, patch)`；五种分布的初始几何只由纯函数 `textLayers.boxPresetForLayout(kind, opts)` 产出，UI 不得另写一套常量。
4. **唯一导出入口** = `NS.exporter.exportPng(state, config)`；顶栏弹层只负责收集四项参数，仍读取原 `sel-export-*` 控件 id。
5. **不做**：不改着色器、不改 SDF / 烘焙 / 合成算法、不改图层合成顺序（文本层仍在图案层之上）、不新增图层类型、不做多浮窗。
6. **固定层「删除」= 清空**：图案层清空后需确认（SVG 不在撤销快照内）；底板层清空为可逆的「关闭 + 复位」，靠参数面板重新启用。

## 一页数字

| 项 | 值 |
| --- | --- |
| 需求条数 | 6（左栏等宽 / 图层卡 / 右键新建 / 浮窗 / 顶栏 / 导出弹层） |
| 新增模块 | 1 个（`js/context-menu.js`，约 180 行） |
| 新增纯函数 | 2 个（`textLayers.boxPresetForLayout`、`textLayers.moveIdTo`） |
| 改动应用文件 | 8 个（`index.html` / `css/style.css` / `js/ui.js` / `js/main.js` / `js/layer-stack.js` / `js/selection-overlay.js` / `js/text-layers.js` / `js/help.js`） |
| 新增测试 | 2 个（`test-ui-shell.cjs` 静态契约、`test-text-box-preset.cjs` 纯函数） |
| 更新测试 | 2 个（`test-layer-entry.cjs`、`scripts/ui-smoke.mjs`） |
| 新增 localStorage | 2 个键（`badge.paramFloat.v1` / `badge.export.v1`） |
| 总人日 | 5（P0 1 · P1 2 · P2 1 · P3 1） |
| 硬门槛 | 同一参数下导出 PNG 与改造前**逐字节一致**（纯 UI 改动，不得影响渲染） |
| 交互预算 | 页签/图标点击反馈 ≤ 16ms；浮窗拖动 ≥ 55fps；图层重排提交 ≤ 200ms（6 文本层） |

## 与既有方案的关系

- 承接 `plan/2026-11-24_图层入口与文本体系优化方案/`：其中「参数调试抽屉」为本次浮窗化的前置版本，本方案替换其抽屉形态，保留「参数卡 DOM 迁移、控件 id 不变」的做法。
- 承接 `plan/2026-11-24_图层栈与文本框体系重构方案/`：五种布局模型与 `addTextBox` API 已实现，本方案只新增「按分布生成初始框」的纯函数与入口。
- 与 `plan/2026-11-25_图案层材质预设优化方案/` 无交集；本方案不改材质与着色器。

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-25 | 初稿：六项需求全部落位，P0~P3 任务卡与验收口径定稿 |
| v1.1 | 2026-11-25 | 实施完成：13 个 Node 测试套件全绿，Chrome 注入式 harness 13/13 PASS；证据见 [`实施状态.md`](实施状态.md) |
