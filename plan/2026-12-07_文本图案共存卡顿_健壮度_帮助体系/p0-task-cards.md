# p0-task-cards · P0 首批可立即开工的任务卡

> 版本：v1.0 · 2026-12-07
> 规则：每张卡 = 一个可独立提交的改动；**根因 → 文件:行号 → 步骤 → 验收 → 测试 → 并行**。
> **未冻结接口（roles.md §2）不得开工依赖它的任务**；本目录内任务均不依赖 §12 的待确认项。

---

## P0-0 · 性能基线采集（**必须第一个做**）

| 项 | 内容 |
|---|---|
| **根因** | 无基线的优化无法判定"变快/变慢"。总册 §7 的 10 个指标全部为"待测" |
| **文件** | 新增 `js/perf-hud.js`、`scripts/perf-baseline.mjs`；`index.html` 引入 1 行 |
| **步骤** | 1. 新建 `js/perf-hud.js`：环形缓冲 600、`NS.perf.start/stop/snapshot`、`?perf=1` 显示 HUD（250ms 节流）<br>2. 按 `04-perf-budget.md` §1.2 的 11 个计数点插桩（**只计数，不改行为**）<br>3. 新建 `scripts/perf-baseline.mjs`：CDP 启动 Edge → 跑 6 个场景 → 输出 JSON<br>4. 跑一遍，把基线数字填进总册 §7 |
| **验收** | `node scripts/perf-baseline.mjs --scenario text-pattern --runs 3` 输出含 `p50/p95/counters`；HUD 在 `?perf=1` 下可见 |
| **测试** | `test-perf-hud.cjs`：环形缓冲不增长、snapshot 字段齐全、`?perf=1` 判定正确 |
| **并行** | 可与 P0-3、P0-4、P0-5 并行（本卡不改业务逻辑） |

---

## P0-1 · 帧调度器（阻塞后续两张卡）

| 项 | 内容 |
|---|---|
| **根因** | `js/main.js:710-745` `sync()` 在单次调用内同步执行缩略图生成、覆盖层同步、列表重建（`01-stall-diagnosis.md` R-A） |
| **文件** | 新增 `js/frame-scheduler.js`；`js/main.js`（`sync` 函数体）；`index.html`（引入 1 行）；`js/main.js:4726`（`moduleSpec` 加 1 项） |
| **步骤** | 1. 实现 `NS.scheduler`（契约 `roles.md` §2.1）：`STAGE`、`mark/sync/flushNow`、`beginBusy/endBusy` + 2s 看门狗、`register(stage, fn)`、`stats()`<br>2. 固定 flush 顺序 `UNIFORM→OVERLAY→PANEL→THUMB→REBAKE`，每阶段 `try/catch` 隔离并计入 `stageErrors`<br>3. 帧预算 12ms：超预算时 THUMB/REBAKE 重新标脏并 break<br>4. `document.hidden` 时暂停 THUMB/REBAKE，可见时补 flush<br>5. `main.js` 的 `sync()` 改为 `mark(FULL)`，保留 `sync({immediate:true})` 走 `flushNow`<br>6. 在 `main.js` 里把原 `sync()` 的 6 段动作拆成 5 个 `register` 的函数（映射见 `01` §4.2 表） |
| **验收** | 画布行为与改前一致（手测：拖图案、选中区域、切层、撤销）；`?perf=1` 下各阶段耗时可见 |
| **测试** | `test-frame-scheduler.cjs`：合并（连续 3 次 mark → 1 次 flush）、顺序、预算顺延、阶段异常隔离、看门狗、隐藏页暂停、`flushNow` 重入保护 |
| **并行** | **阻塞 P0-2、P0-3**；可与 P0-4/P0-5 并行 |

---

## P0-2 · hover 轻量化

| 项 | 内容 |
|---|---|
| **根因** | `js/main.js:4428-4442` `onHover` 在 hover 变化时调 `sync()`，走 R-A 全链路（区域拾取 + 缩略图 + 重烘）；`js/renderer.js:358` 每次 pointermove 都回调，无节流 |
| **文件** | `js/main.js`（`onHover`）、`js/shader.js`（新增 `setHoverId`）、`js/renderer.js`（位移阈值） |
| **步骤** | 1. `shader.js` 暴露 `setHoverId(id)`：向所有含 `uHoverId` 的 uniform 集合写值（图案 slot + base）<br>2. `main.onHover` 改为：8px 位移阈值 → 拾取 id → 若变则 `setHoverId(id)` + `mark(OVERLAY)`；**不再 `sync()`**<br>3. 保留对模型 `region.hover` 的 O(1) 写入（供其他读取点）<br>4. 校验 `frameUniforms` **不写** `uHoverId`（防止下一帧被覆盖回旧值） |
| **验收** | 填色/吸管模式划过图案，高亮跟手；`?perf=1` 中 `hoverPick ≤ 120`（120 次移动） |
| **测试** | `test-hover-light.cjs`：桩替换 `layerStack.syncFromState`/`renderLayerToCanvas`，断言 hover 路径调用数为 0；断言 `uHoverId` 在 tick 一帧后仍为新值 |
| **并行** | 依赖 P0-1（`mark`） |

---

## P0-3 · 缩略图拖拽冻结 + 帧末快照

| 项 | 内容 |
|---|---|
| **根因** | `js/layer-stack.js:184-206` 签名失配时**同步**生成缩略图；`js/renderer.js:844-899` 每张缩略图 = 全画布 readback + 2 次完整渲染（`01` R-B） |
| **文件** | `js/renderer.js`（`lastFrameCanvas`、`beginIsolate`）、`js/layer-thumb.js`（`useSnapshot`）、`js/layer-stack.js`（busy 期跳过） |
| **步骤** | 1. `renderer`：`frameSeq` + `snapshot`（帧末拷贝一份离屏 2D canvas，宽 > 1024 时 0.5 降采样）；`isolateLayer` 期间置 `snapshot=null`<br>2. `layerThumb.frameDataUrl`：优先进 `source='canvas-snapshot'` 路径（用快照按 `ext` 裁切/缩放），不可用回落 `'gl-render'`<br>3. `layerStack.syncFromState`：`NS.scheduler.busy` 为真时只记录签名、不渲染列表、不生成缩略图<br>4. 加 `NS.layerThumb.useSnapshot = true` 回滚开关 |
| **验收** | 拖拽期 `thumbBuilt = 0`、`glExtract = 0`、`domListRebuild = 0`；松手后所有卡片缩略图正确刷新 |
| **测试** | `test-thumb-drag-freeze.cjs`：拖拽期 0 次；松手后 1 次；`useSnapshot=false` 时行为与改前一致（对照断言） |
| **并行** | 依赖 P0-1 的 `busy`；可与 P0-4 并行 |

---

## P0-4 · DOM ID 契约清理

| 项 | 内容 |
|---|---|
| **根因** | 10 个唯一伪 ID（`05-code-health.md` D3）：`js/ui.js` 9 个、`js/layer-stack.js` 1 个、`js/exporter.js` 1 个 |
| **文件** | `js/ui.js`、`js/layer-stack.js`、`js/exporter.js`、（必要时）`index.html` |
| **步骤** | 1. 先写 `test-dom-id-contract.cjs`（读 `js/*.js` 的 `$('…')`/`getElementById('…')` 字面量 vs `index.html` id 集合），**此时失败**<br>2. 逐项按 `05` D3 表处置：被新 UI 取代的删分支；仍需要的补节点<br>3. `ALLOWLIST = []` 写死，不允许白名单 |
| **验收** | 测试绿；运行期无 `null.style` 报错 |
| **测试** | `test-dom-id-contract.cjs` |
| **并行** | 完全独立，可第一时间开工 |

---

## P0-5 · 帮助数据外置 + 12 模块文案录入

| 项 | 内容 |
|---|---|
| **根因** | `js/help.js:10-95` 的 `HELP` 是手写快照，与面板已漂移（`03-help-modules.md` §0 诊断表 12 条） |
| **文件** | 新增 `js/help-content.js`、`test-help-coverage.cjs`；改 `js/help.js`、`index.html`（引入）、`js/main.js`（`moduleSpec`） |
| **步骤** | 1. 新建 `js/help-content.js`，按 `03` §2 全文录入 12 模块 × 4 段 + `controls` + `since`<br>2. `index.html` 在 `help.js` **前**引入<br>3. `help.js`：`HELP` 换成 `NS.helpContent.MODULES`；`innerHTML` 改为 `textContent` 逐段赋值（DOM 复用）<br>4. 写 `test-help-coverage.cjs`（A1–A10） |
| **验收** | `test-help-coverage.cjs` 绿；12 个「!」点开均有四段 |
| **测试** | `test-help-coverage.cjs` |
| **并行** | 完全独立 |

---

## P0-6 · 帮助交互手感（hover 250ms / 点击切换 / 移入保持）

| 项 | 内容 |
|---|---|
| **根因** | `js/help.js:140-163` 用 `mouseover` + 300ms，且在子元素间重复触发；点击无切换；指针移入 popover 会关闭 |
| **文件** | `js/help.js`、`css/style.css`（`.help-pop` 居中层/滚动） |
| **步骤** | 1. `pointerenter` + 250ms、`pointerleave` 取消<br>2. 点击切换（`aria-expanded`）；再次点击关闭<br>3. 指针进入 popover 保持展开，离开 600ms 关闭<br>4. 高度 > 70% 视口 → 居中 + 内部滚动<br>5. `(hover:none)` 只保留 click |
| **验收** | S7：click → 可见 ≤ 50ms；hover 250ms 出现；移入 popover 不消失 |
| **测试** | `test-help-coverage.cjs` 追加交互断言（假时钟） |
| **并行** | 依赖 P0-5（数据） |

---

## P0-7 · 字距/行高拖动的重烘节流

| 项 | 内容 |
|---|---|
| **根因** | `js/main.js:2674` `boxGesture.lastBake` 40ms 节流 + `js/main.js:1042-1059` `onSyncBoxBake` 无条件 `refreshBox(force)` + `rebuildAtlas`（`01` R-C） |
| **文件** | `js/main.js`（`updateBoxGesture`、`syncBoxBake`、新增 `scheduleRebake`） |
| **步骤** | 1. 新增 `scheduleRebake(layerId, boxId, opts)`：写入 pending Map + `mark(REBAKE)`<br>2. REBAKE 阶段：距上次 ≥ 33ms 或距首次 ≥ 100ms 才执行；一次 flush 内合并全部 pending，最后**统一** `rebuildAtlas()` 一次<br>3. busy 期用粗档 `min(textAtlasRes, 512)`；非 busy 用终档<br>4. 删除 `boxGesture.lastBake` 局部节流；`onSyncBoxBake` 改为 `scheduleRebake` |
| **验收** | S3：拖字距 P95 ≤ 33ms、`bakeFull ≤ 1/帧`、`atlasBuild ≤ 1/帧`；松手后文字清晰（终档） |
| **测试** | `test-text-cache.cjs` 追加；`test-text-bake-v3.cjs` 追加（粗档→终档必发生） |
| **并行** | 依赖 P0-1 |

---

## P0-8 · 导出 atlas 等价修复（D2）

| 项 | 内容 |
|---|---|
| **根因** | `js/exporter.js:462` 调用 `NS.textBake.compositeAtlas(state.textLayers, boxBaked, res)` **缺 opts**（声明在 `js/text-bake.js:604` 为 4 参）→ 导出侧颜色子图丢失 |
| **文件** | `js/main.js`（`exportJob` 增 `textAtlasOpts`）、`js/exporter.js` |
| **步骤** | 1. `exportJob` 增加 `textAtlasOpts = { buffers: state.atlasBufs, exclude:null, ghost:false, editScope:null }`<br>2. `exporter` 改为把该 opts 传入 `compositeAtlas`<br>3. 跑 `scripts/export-wysiwyg.mjs` 记 SSIM 前后值 |
| **验收** | 导出图与画布一致（SSIM ≥ 0.98）；带轮廓/描边颜色的文字导出后颜色正确 |
| **测试** | `test-text-bake-v3.cjs` 追加：同参两次 `compositeAtlas` 逐字节相等；`atlas.color/matId` 非空 |
| **并行** | 完全独立（**注意 R4 风险：像素变化，必须单独提交**） |

---

## P0-9 · 去重同名函数（D1）

| 项 | 内容 |
|---|---|
| **根因** | `js/main.js`：`beginTextEdit`(1807/1889)、`previewTextContent`(1820/1902)、`commitTextEdit`(1837/1919)、`cancelTextEdit`(1872/1954)、`setTextFont`(2205/2245) 各定义两次，后者静默覆盖前者 |
| **文件** | `js/main.js` |
| **步骤** | 1. `git log -L` 比对两份内容与引入时间<br>2. 保留**生效版**（后者），删除前者；加「单一实现」注释<br>3. 写 `test-code-health.cjs` 规则 C1 |
| **验收** | `test-code-health.cjs` C1 绿；文本编辑/字体相关测试全绿 |
| **测试** | `test-code-health.cjs`、`test-text-commit.cjs`、`test-text-gesture.cjs` |
| **并行** | 完全独立；但**必须单独提交**（便于 revert） |

---

## 任务依赖图

```
P0-0 (基线)  ──────────────► 填数字（总册 §7）

P0-1 (调度器) ──┬──► P0-2 (hover)
                ├──► P0-3 (缩略图冻结)
                └──► P0-7 (重烘节流)

P0-4 (ID 契约)      ── 独立
P0-5 (帮助数据) ──► P0-6 (帮助交互)
P0-8 (导出 atlas)   ── 独立
P0-9 (去重函数)     ── 独立
```

**并行度**：P0-0/P0-1/P0-4/P0-5/P0-8/P0-9 可 6 人同时开工；P0-2/3/7 在 P0-1 冻结接口后并行；P0-6 依赖 P0-5。

---

## 提交规范（每张卡）

```
<类型>(<域>): <一句话>

根因: <文件:行号> <现象>
改动: <1–3 条>
验收: <命令 + 数字>
风险: <R编号 或 无>
```

`<类型>` ∈ `perf|fix|feat|test|docs`；`<域>` ∈ `scheduler|thumb|render|text|help|export|health`。

## 变更记录

| 版本 | 日期 | 变更 |
|---|---|---|
| v1.0 | 2026-12-07 | 首版：P0-0 … P0-9 共 10 张任务卡 + 依赖图 + 提交规范 |
