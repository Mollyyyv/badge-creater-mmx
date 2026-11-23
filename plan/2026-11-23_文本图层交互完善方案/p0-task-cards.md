# P0 任务卡（可直接开工）

> 只列 P0：**修几何根因 + 输入提交语义**。每张卡可直接执行，验收可测。分册编号见 `00-master.md` 第 11 章。

## 任务卡总览

| # | 标题 | 依赖 | 预估 | 并行 |
| --- | --- | --- | --- | --- |
| P0-1 | 拆分 `anchor` 与 `arcRadius`（含迁移） | — | 3h | 否（其余都依赖它） |
| P0-2 | 修正角度约定与 5 个预设角 | P0-1 | 1h | 可与 P0-3 并行 |
| P0-3 | 内容 draft/commit + Enter + 应用按钮 + 提示 | — | 2.5h | 可与 P0-2 并行 |
| P0-4 | P0 回归与新增单测 | P0-1..3 | 2h | 否 |

---

## P0-1 · 拆分 `anchor` 与 `arcRadius`

**根因**（【事实】）：`js/text-bake.js:31-32` 把 `anchor.radius` 当弧半径、把锚点当弧心；默认值下路径 3/7 点在画布外（实测 `y=-0.284`）。

**文件**
- 改：`js/text-layers.js`（契约 v2 + 迁移）、`js/text-bake.js`（buildPath）、`js/ui.js`（新增弧半径滑块）、`js/main.js`（`onSetTextParam` 支持 `arcRadius`）
- 测：`test-text-serialize.cjs`（扩迁移用例）、`test-text-bake.cjs`（路径不越界）

**步骤**
1. `text-layers.js`：`defaultLayer` 增 `arcRadius: 0.33`、`heightOffset` 改 `0.2`，并加 `_v: 2`。
2. `text-layers.js`：`deserialize` 内加 `migrateV1toV2`（规则见分册 03 §3）与 `clampAll`（总册 §3.2）。
3. `text-bake.js`：`buildPath` 弧排分支改为 `arcPath(layer.arcRadius, startAngle, endAngle, 256, [c.cx, c.cy])`，删除 `R = layer.anchor.radius`。
4. `ui.js`：`TEXT_SLIDERS` 增 `arcRadius` {min:0.15,max:0.48,step:0.005}；在弧排时显示。
5. `main.js`：`onSetTextParam` 的 `arcRadius` 走「形状级/布局级」判定（属布局级 → 重算布局、需要重光栅化时按 isDirtyShape 之外单独标记为需重画）。

**验收**
- `node test-text-bake.cjs`：新增断言「默认层 + 预设 A 的路径点 100% ∈ [0.02,0.98]」通过。
- `node test-text-serialize.cjs`：迁移断言（D-01/D-02/D-03）通过。
- 浏览器：默认模板「上弧标题」文字完整可见（截图）。

**提交**：`fix(text): split arcRadius from anchor (v1 to v2 migration)`

---

## P0-2 · 修正角度约定与预设角

**根因**（【事实】）：`arcPath` 实现为 `0°=正上、顺时针`（`js/text-layout.js:11-28`），但预设按另一套约定写，导致「上弧标题」画在左侧、「下弧环字」画在右侧。

**文件**：`js/text-layers.js`（`createPresets`）、`js/help.js`（文案）、`index.html`（角度标签）、`test-text-layout.cjs`（断言）

**步骤**
1. `preset-arc-top`：`startAngle=-60, endAngle=60`。
2. `preset-arc-lower`：`startAngle=120, endAngle=240`。
3. 面板起始/结束角滑块 label 改「起始角 °（0=正上，顺时针）」。
4. `help.js` 的 `text` 条目补一句角度约定。
5. `test-text-layout.cjs` 增断言：上弧预设首字 `x<0.5 && y<0.5`，末字 `x>0.5`。

**验收**：5 个预设逐个截图可见；新断言通过。

**提交**：`fix(text): correct preset arc angles to 0deg-up clockwise convention`

---

## P0-3 · 内容 draft/commit（Enter + 应用 + 提示）

**根因**（【事实】）：`js/ui.js:487` 把 `input` 直连参数写入，每字一次整层重烘；无 Enter、无按钮、无提示。

**文件**：`js/ui.js`、`js/main.js`、`index.html`

**步骤**
1. `index.html`：内容行加 `<button id="btn-text-apply">应用</button>`。
2. `ui.js`：新增 `textDraft = { id, content, dirty }`；`input` 只更新它。
3. `ui.js`：`compositionstart/update/end` 维护 `composing`；组合期 Enter 不提交（分册 02 §6.3）。
4. `ui.js`：`keydown Enter`、`btn-text-apply` 点击、`blur`（内容有变）→ `handlers.onCommitTextContent(id, content, {source})`。
5. `main.js`：新增 `onCommitTextContent`：写 `content` → 自动适配（P1 前先只做 A4 可见性）→ 重烘 → 合成 → toast + 状态行。
6. 提示文案按分册 02 §3.2。

**验收**（U-01/U-02/U-03）
- 未按 Enter 时画布像素不变（截图 diff = 0）。
- Enter 后 ≤150ms 可见，toast 与状态行同时出现。
- 中文输入法输入 5 字，`onTextStats().bake[id]` 只 +1。

**提交**：`feat(text): draft+commit content with Enter, apply button and feedback`

---

## P0-4 · P0 回归与新增单测

**步骤**
1. 新增 `test-text-autofit.cjs`（P0 只测迁移后的 `clampAll` 与路径不越界；自动适配算法在 P1 补全）。
2. 跑全量：

```bash
node test-base-sdf.cjs && node test-stroke-sdf.cjs && node test-adjust.cjs && \
node test-region.cjs && node test-palettes.cjs && \
node test-text-layout.cjs && node test-text-serialize.cjs && \
node test-text-bake.cjs && node test-text-cache.cjs && node test-shader-syntax.cjs
```

3. 浏览器人工验收：按总册第 10 章脚本 0:00–2:00 段。

**验收**：10 个既有套件 + 新套件全绿；演示脚本前 2 分钟全部符合预期；留截图。

**提交**：`test(text): P0 regression for arcRadius split and commit flow`

---

## 并行与阻塞

```
P0-1 ──┬─► P0-2 ──┐
       │          ├─► P0-4
P0-3 ──┴──────────┘
```

- P0-1 是唯一阻塞项（契约变更）；
- P0-2 与 P0-3 可并行（改不同文件，除 `ui.js` 的滑块/输入行需约定行号）；
- P0-4 必须最后。

## 已知环境约束（【事实】）

- 本机 headless 浏览器被沙箱阻断（`mojo platform_channel 拒绝访问`），**P0 的浏览器验收必须人工**。
- `test-clip.cjs` 现有 2 项红（与文本无关，已记录），本 P0 不触碰。
