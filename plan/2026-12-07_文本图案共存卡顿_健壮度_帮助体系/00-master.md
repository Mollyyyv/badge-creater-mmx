# 00 · 总册：文本+图案共存卡顿治理 · 健壮度 · 模块帮助体系 · 性能优化

> 本方案是本目录内**唯一真源**。分册（01–05）只补充实现细节，不改本册任何字段语义；冲突以本册为准。
> 标签约定：**【事实】** 已由源码/实测证实；**【决策】** 已锁定，实现方不得自行变更；**【建议】** 可评审推翻；**【待确认】** 未拍板，实现方不得默认取值后开工。

- 版本：v1.0
- 日期：2026-12-07
- 基线提交：工作区当前 HEAD（`C:\Users\mumuxi\Desktop\徽章生成器-伪3D`）
- 代码基线取证：`node test*.cjs` 全量 92 个脚本 → **91 通过 / 1 失败**（`test-vectorize-image-http.cjs` 因 `127.0.0.1:8080` 后端未启动而失败，属环境依赖，非代码缺陷）

---

## 0. 一页结论

**现状本质：** 不是「GPU 画不动」，而是**一次用户操作触发了数量级失控的主线程工作**——`sync()` 是唯一的高频写入口（全仓 69 处调用点），它在**每次**调用里同步做四件重活：① 图层缩略图 cache-miss 时触发 `renderer.extract.canvas(layerRoot)`（整块画布 GPU→CPU 读回 + 额外一次 `app.renderer.render`）；② 同上路径里 `onSyncBoxBake` → `refreshBox(force=true)` 全量重烘文本框位图 + 重合成 1024²/2048² atlas；③ `layerStack.syncFromState` 对每个卡片做全量对象签名序列化；④ 鼠标悬停（`onHover`）改 `region.hover` 后也走 `sync()`。文本层与图案层**同时存在**时，②③ 的输入量翻倍、①的像素量不变但触发频率变高，于是表现为「一有文字就卡」。

**目标一句话：** 把 `sync()` 从「同步做完一切」改成「**记账 + 单帧合并 + 分级渲染**」，并让帮助面板成为可验收的产品形态（12 模块 × 四段 × 与控件一一对应）。

**落地顺序（阶段 / 周期 / 人日）：**

| 阶段 | 内容 | 周期 | 人日 | 出口条件 |
|---|---|---|---|---|
| P0 | 卡顿止血（M1/M2/M4/M6/M7 任务卡） | 第 1 周 | 6–7 | 基准场景 P95 帧 ≤ 22ms，缩略图调用数 0（拖拽期） |
| P1 | 健壮度（知识库、帧循环、纹理生命周期、帮助数据 P0 级补齐） | 第 2 周 | 8–10 | 全量测试 ≥ 92+新增全绿；`?perf=1` 面板可用 |
| P2 | 帮助体系完整化（i18n 字典 + 控件映射 + 一致性测试） | 第 3 周 | 5–6 | 12 模块 × 4 段 + 控件映射覆盖率 100% |
| P3 | 性能纵深（LUT 开关、ticker 暂停、WebGL2、静态后台 worker 化） | 第 4–5 周 | 10–12 | 预算表全绿、演示脚本可复现 |

合计约 **29–35 人日**，单人串行约 5 周；P0 可立即开工，不依赖任何待确认项。

---

## 1. 目标 / 非目标 / 成功标准

### 1.1 目标

| 编号 | 目标 | 用户可见结果 |
|---|---|---|
| G1 | 文本 + 图案共存时交互不掉帧 | 拖动文本框、拖 6 个属性滑块、旋转图案时画面跟手，不出现「停一下再跳」 |
| G2 | 悬停（hover）不再重算任何非 hover 内容 | 填色/吸管模式下鼠标划过图案，高亮立即变化且不卡 |
| G3 | 三处确定性代码缺陷消除（重复函数、伪 ID、导出丢色层） | 改字体/编辑文字/导出后表现与「最新代码」完全一致 |
| G4 | 渲染健壮：上下文丢失、字体迟到、烘焙失败都有明确降级 | 任何异常不白屏、不静默、有可读提示 |
| G5 | 12 个模块的「!」帮助四段内容与当前控件 1:1 对齐，支持 hover 与点击、可键盘操作 | 用户点「!」得到的每个参数名都能在面板里找到 |
| G6 | 性能可观测：内置 `?perf=1` HUD + 基准脚本 | 任何回退都能在 30 秒内定位到具体阶段 |

### 1.2 非目标（逐条锁死，防蔓延）

- **不做** 框架迁移（不引入 React/Vue/TS 重写 `js/*.js`）。**【决策】**
- **不做** 渲染管线重写（SDF 生成算法、片元结构不动；仅做**等价重排**：采样复用、开关门控）。**【决策】**
- **不做** 文本图层数上限从 8 提升；**不做** atlas 分辨率档位改动。**【决策】**
- **不做** 后端 `server/` 的 AI 配额/密钥体系改造（只在 G4 范围内加超时与错误分类提示）。**【决策】**
- **不做** 移动端/触屏适配重构。**【决策】**
- **不做** 构建工具链（不引入 webpack/vite/rollup）。「减少同步阻塞」用 `<script defer>` + 现有 IIFE 模块顺序解决。**【决策】**

### 1.3 成功标准（同一张基准样例验收）

基准样例 = 内置示例五角星（`js/sample-svg.js`）+ 1 个文本层 3 个框（直排/上弧线/整圈环字），预览 SDF 1024²，atlas 1024²，视口 1440×900，DPR 1。

| 编号 | 可测标准 | 数值 |
|---|---|---|
| S1 | 拖动文本框（连续 3 秒，60 次 pointermove）每次 input→paint | P95 ≤ 22ms，P50 ≤ 14ms |
| S2 | 拖「材质·高光」滑块 60 次 | P95 ≤ 22ms |
| S3 | 拖「字距 / 行高」滑块 60 次（触发重烘路径） | P95 ≤ 33ms，重烘次数 ≤ 20（即 3 帧合并 1 次） |
| S4 | 填色模式下鼠标快速划过 120 次 | 缩略图生成调用 = 0；P95 ≤ 18ms（与 §7「pattern-only ≤ 18ms」同口径） |
| S5 | 拖拽期 `renderLayerToCanvas` 调用次数 | **0**（当前每次 cache-miss 都调） |
| S6 | 拖拽期 `refreshBox(force=true)` 调用次数 | **0**（当前每次 cache-miss 都调 1+ 次） |
| S7 | 点击「!」到 popover 可见 | ≤ 50ms（click），≤ 400ms（hover，含 250ms 意图延迟） |
| S8 | 12 模块 × 4 段文本齐全 + 控件映射覆盖率 | 100%，`test-help-coverage.cjs` 退出码 0 |
| S9 | 全量测试 | `node test*.cjs` 全部通过（向量测试允许因 8080 未启动而 skip 并打印 SKIP，不计失败） |

---

## 2. 总体架构

### 2.1 分层图（现状 → 目标）

```
┌───────────────────────────── 现状 ─────────────────────────────┐
  UI 事件(ui.js)                                        tick(rAF)
      │                                                     │
      └──► handlers.* ──► sync() ◄──────────────────────────┘ (uniform)
                          │ 同步 / 串行 / 无合并
        ┌─────────────────┼──────────────────┬───────────────────┐
        ▼                 ▼                  ▼                   ▼
  syncPatterns()    layerStack.          selectionOverlay     textFloatPanel
  (shader.uniform)  syncFromState()      .sync()              reposition
                       │
                       ▼  cache-miss（同步！）
                 layerThumb.frameDataUrl
                     ├─► renderer.renderLayerToCanvas
                     │      └─► isolateLayer + extractToCanvas(extract.canvas)
                     │          + app.renderer.render(stage) + toDataURL
                     └─► handlers.onSyncBoxBake
                            └─► refreshBox(force) + rebuildAtlas(res²像素循环)

┌───────────────────────────── 目标 ─────────────────────────────┐
  UI 事件 ──► dispatch(mutation)                    tick(rAF, 无变化就不跑)
                 │                                        │
                 ▼                                        ▼
        ┌──────────── FrameScheduler ────────────┐   帧级 uniform（已有增量写）
        │ dirty: Set<Stage>  + 单一 rAF 回调       │
        │  Stage = UNIFORM | OVERLAY | TEXT |     │
        │          THUMB | PANEL | REBAKE          │
        └───────┬─────────────────────────────────┘
                │ 每帧按优先级 flush，带预算
     ┌──────────┼──────────┬──────────────┬─────────────────┐
     ▼          ▼          ▼              ▼                 ▼
  UNIFORM    OVERLAY     PANEL        THUMB(空闲)        REBAKE(≥2帧节流)
  (同步写)   (CSS 变换)  (DOM diff)   (每帧≤1张,可取消)   (合并+超时降级)
                                          │
                                          ▼
                                  缩略图 = 上一帧画布裁切
                                  （拖拽期不重算，拖完补一次）
```

### 2.2 关键设计决策

| # | 决策 | 选择 | 理由 |
|---|---|---|---|
| D1 | 高频写入口是什么 | **保留 `sync()` 作为唯一「语义写入口」，但把它拆成「标脏」+「flush」两段** | 69 处调用点不能一次性改签名（回归风险不可控）；拆分后调用点无需改动，行为立即变成合并执行 |
| D2 | 合并粒度 | 单一 rAF（不是 setTimeout 0，不是每类各一个 rAF） | 多 rAF 会互相抢帧、顺序不确定；单一 rAF 内按固定顺序 flush 保证 uniform 先于 overlay |
| D3 | 缩略图数据来源 | **优先用「动画帧结束后画布快照」+ CSS 裁切**，其次离屏渲染 | 现状 `extractToCanvas` 每张缩略图 = 1 次全画布 readPixels 级拷贝 + 1 次额外 render；文本+图案共存时卡片数 12+，一次 sync 最坏 12 次 |
| D4 | 重烘节流阈值 | **2 帧（≈33ms）合并 + 最大延迟 100ms 强制执行** | 40ms（现状 `boxGesture.lastBake`）在 60fps 下等于「每 3 帧烘 1 次」，而 1 次烘焙 ≈ 8–25ms，必然掉帧；合并到 1 次/2帧 且用低分辨率预览档烘焙，单帧预算可控 |
| D5 | 布局签名失效判据 | 只在**卡片集合或缩略图签名变化**时重渲染列表（现状已是），额外加「拖拽期整层跳过」 | 现有 `computeStSig` 已经正确，缺的只是列表 DOM 重建本身（`list.innerHTML=''` 每帧重建全部卡片）也要进预算 |
| D6 | hover 是否触发 sync | **不再触发 sync**，改为独立 `OVERLAY_ONLY` 通道 | `sync()` 里 4 类副作用对 hover 全部无关（hover 只影响片元 `uHoverId` 与覆盖层描边） |
| D7 | `uRegionLut` 优化方式 | **不删采样点，用「纹理换绑到构造器」做等价优化** | 删采样会改片元结构，被 `test-shader-*` 系列锁死；换绑零风险。详见 04 分册 |
| D8 | 帮助内容存放 | **从 `help.js` 内联对象迁到 `help-content.js` 字典 + JSDoc 标注 `@panel`** | 便于一致性测试用 AST/正则解析控件，避免「手写帮助与面板漂移」 |
| D9 | 帮助交互 | hover 延迟 **250ms**（现状 300ms）；click 立即；再次 click 关闭；Esc/外部点击关闭；`aria-expanded` 同步 | 300ms 在手感上「点了没反应」，而产品要求「悬停/点击解释」两者都要顺 |
| D10 | 性能观测入口 | `index.html?perf=1` 渲染内置 HUD（帧时间 P50/P95、各阶段耗时、调用计数） | 不依赖 DevTools，验收脚本可读 `window.Badge.perf` |
| D11 | 测试新增方式 | 沿用现有 **Node + `vm` + DOM 桩 + 源码正则静态契约** 风格（92 个 `.cjs` 已证明可行） | 零新依赖、跑得快、CI 友好 |
| D12 | 浏览器像素验收 | 复用 `scripts/cdp-client.mjs` + 无头 Edge | 仓库已有该能力（`scripts/export-wysiwyg.mjs`） |

### 2.3 运行时数据流（一次「拖动字距滑块」的完整链路·目标态）

```
1. ui.js 滑块 input        → handlers.onTextParam(layerId,'letterSpacing',v)
2. main.setTextParam       → 写模型 b.letterSpacing（level='shape'）
3. scheduleRebake(box)     → 打 REBAKE 脏标（**不立即烘焙**）
4. sync()                  → 打 UNIFORM + PANEL + OVERLAY 脏标（**不再内联任何渲染**）
5. rAF flush（本帧或下帧）
   a. UNIFORM: shader.syncUniforms（已是增量比对写）
   b. PANEL:   ui.updateTextPanel（读 DOM 对比再写）
   c. OVERLAY: selectionOverlay/patternOverlay sync（CSS transform 更新）
   d. REBAKE:  若距上次烘焙 ≥2 帧 → refreshBox(预览档) → rebuildAtlas（仅当签名变）
6. 渲染：Pixi 正常一帧（纹理已更新）
7. 鼠标抬起：立即执行一次 final bake（force=true，预览档），再补一次 2048 档（空闲时）
```

---

## 3. 数据契约（唯一真源）

### 3.1 `FrameStage` —— 脏标枚举

```ts
/** 帧阶段脏标：位掩码，可 OR 组合。定义于 js/frame-scheduler.js。 */
const Stage = {
  UNIFORM: 1 << 0,   // shader uniform / 相机同步（最轻，最先）
  OVERLAY: 1 << 1,   // 选框 / 图案框 / 旋转柄
  PANEL:   1 << 2,   // 侧栏与浮窗 DOM
  THUMB:   1 << 3,   // 图层缩略图（可延后、可丢弃）
  REBAKE:  1 << 4,   // 文本烘焙 + atlas 重合成（最重，需节流）
  FULL:    0x1f,
};
```

| 字段 | 约束 | 校验失败处理 |
|---|---|---|
| stage 位掩码 | 必须是上述 5 位之一或组合；0 表示「无变化，跳过整帧」 | 未知位 → `console.warn` 并忽略该位（不抛错） |
| 调度入口 | 只允许 `NS.scheduler.mark(stage)`；**禁止**在 `sync()` 外直接调用 `layerStack.render()` / `rebuildAtlas()` | 由 `test-scheduler-contract.cjs` 静态断言调用点白名单 |

### 3.2 `PerfSample` —— 性能采样

```ts
interface PerfSample {
  t: number;            // performance.now()
  frameMs: number;      // 相邻两帧开始时间差
  stages: {             // 本次 flush 各阶段耗时（ms）
    uniform: number; overlay: number; panel: number; thumb: number; rebake: number;
  };
  counters: {
    thumbBuilt: number;     // 本次实际生成缩略图张数
    thumbHit: number;       // 缓存命中数
    rebakeFull: number;     // 全量重烘（force）次数
    atlasRebuild: number;   // atlas 重合成次数
    uniformWrites: number;  // uniform 实际写入次数
    domListRebuild: number; // 图层列表整表重建次数
  };
  buckets: { inFrame: number; outFrame: number }; // 落在帧内/帧外（>16.7ms）的次数
}
```

| 字段 | 约束 | 校验失败处理 |
|---|---|---|
| `frameMs` | (0, 1000] | 越界采样丢弃并计数 `perfDrop++` |
| 环形缓冲 | 容量 600（≈10 秒 @60fps） | 满则覆盖最旧，**不增长**（避免 GC 抖动） |
| 暴露 | `window.Badge.perf.snapshot()` 返回 `{p50,p95,max,frames,counters总和}` | 未开启 `?perf=1` 时仍采样（成本 <0.05ms/帧），但不显示 HUD |

### 3.3 `HelpModule` —— 帮助数据契约

```ts
interface HelpSection { title: string; body: string; }   // 一段正文，纯文本（禁 HTML）
interface HelpModule {
  id: string;                      // 与 index.html 的 data-help 值一致：source|ai|shape|fill|region|base|layer|text|mat|tex|light|debug
  title: string;                   // 面板标题，须与 <summary> 文本一致
  what: string;                    // 作用
  params: string;                  // 参数
  how: string;                     // 交互
  mis: string;                      // 误用
  controls: string[];              // 该模块覆盖的控件 id（用于覆盖率测试）
  since: string;                   // 最近审校日期 YYYY-MM-DD
}
```

| 约束 | 说明 | 校验失败处理 |
|---|---|---|
| `id` | 必须能 `document.querySelector('.help-btn[data-help=id]')` 找到 **且仅 1 个** | `test-help-coverage.cjs` 失败（硬门） |
| `title` | 必须与对应 `<summary>` 的首个文本节点 trim 后相等 | 同上 |
| 四段 | `what/params/how/mis` 均非空；每段长度 30–600 字（`how` 上限 900） | 超长 → 警告（不失败），过短 → 失败 |
| `controls` | 每项必须在 `index.html` 中存在 `id=`；覆盖率 = `controls` 中出现的 id 数 / 该模块 `<details>` 内全部 `id` 数 ≥ 0.9 | < 0.9 失败 |
| 纯文本 | 禁止 `<` `>` 直接出现在 body（渲染层用 `textContent`） | 静态断言失败 |
| 版本 | `since` 必须是合法日期且在 [今天-365, 今天] 内 | 过期 → 警告 |

### 3.4 `ThumbResult` —— 缩略图结果

```ts
interface ThumbResult {
  ok: boolean;
  url: string | null;    // data:image/png;base64 …；ok=false 时必须为 null
  sig: string;           // 生成时的签名；缓存命中要求**完全相等**
  ms: number;            // 生成耗时
  source: 'gl-render' | 'canvas-snapshot' | 'cpu-compose';
}
```

| 约束 | 校验失败处理 |
|---|---|
| `ok=false` ⇒ `url===null`（绝不返回旧图） | 现状已满足，测试锁死 |
| 拖拽期（`scheduler.busy===true`）**禁止**产生 `source==='gl-render'` | `test-thumb-drag-freeze.cjs` 断言 |
| 缓存容量 ≤ 32，LRU | 已在 `THUMB_CACHE_MAX` |

### 3.5 旧字段 → 新字段映射（迁移表）

| 旧位置 | 新位置 | 迁移规则 |
|---|---|---|
| `js/help.js` 内 `const HELP = {...}` | `js/help-content.js` 的 `NS.helpContent.MODULES` | 逐条搬移，补齐 `id/controls/since`；`help.js` 保留同名导出的只读视图 `NS.help.data`（向后兼容测试） |
| `boxGesture.lastBake`（40ms 节流） | `scheduler.mark('REBAKE')` + `REBAKE_MIN_GAP_MS=33` | 删除局部变量，统一由 scheduler 节流；行为等价或更平滑 |
| `main.sync()` 内联 4 段副作用 | `sync()` = `scheduler.mark(FULL)`；flush 在 `frame-scheduler.js` | 保留 `sync({immediate:true})` 逃生口给导出/测试 |
| `renderer.renderLayerToCanvas` 直接调用 | `layerThumb.frameDataUrl` 内先查 `renderer.lastFrameCanvas()` | 画布快照不可用时回落原路径 |

---

## 4. 关键管线

### 4.1 帧调度管线（`js/frame-scheduler.js`，新增）

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
|---|---|---|---|
| 1 | `mark(stage)` | 位或写入 `dirty`；若 `rafId===0` 则 `requestAnimationFrame(flush)` | rAF 不可用（极老浏览器）→ 同步 flush 一次 |
| 2 | `flush(ts)` | 计算 `dt`；按 `UNIFORM→OVERLAY→PANEL→THUMB→REBAKE` 顺序执行各阶段 | 任一阶段抛错 → `try/catch` 逐阶段隔离，记录 `stageErrors[stage]++`，继续后续阶段 |
| 3 | 预算控制 | 本帧累计耗时 > `FRAME_BUDGET_MS(12)` 时，`THUMB/REBAKE` 重新标脏留到下帧 | 连续 3 帧超预算 → 自动把 `REBAKE` 窗口从 33ms 放宽到 66ms，并在 HUD 标黄 |
| 4 | `busy` 窗口 | `beginBusy()/endBusy()` 由指针拖拽、滑块输入包围；busy 期 `THUMB` 不执行、`REBAKE` 走「粗略档」（缩略分辨率） | 指针无限不释放 → 2s 看门狗强制 `endBusy()` |
| 5 | 空闲补算 | `requestIdleCallback`（有则用，无则 200ms 定时）执行被跳过的 THUMB + 高精度 REBAKE | 页面隐藏（`visibilitychange`）→ 暂停全部后台工作 |

### 4.2 缩略图管线（改造 `js/layer-thumb.js` + `js/renderer.js`）

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
|---|---|---|---|
| 1 | 查缓存 | `sig` 全等才命中（现状逻辑保留） | — |
| 2 | 拖拽期？ | `scheduler.busy` 为真 → 返回 `{ok:false,url:null}`，**不生成**，由列表保持上次 DOM 不重绘 | 列表本身也不重建（D5） |
| 3 | 取画布快照 | `renderer.lastFrameCanvas()`（在 `tick()` 末尾/`render()` 后缓存一份离屏副本，**只拷一次/帧**） | 快照为空 → 步骤 4 |
| 4 | 回落离屏渲染 | 原 `renderLayerToCanvas`（`isolateLayer` + `extractToCanvas`） | 返回 null → 占位（现状） |
| 5 | 补烘 | 保留 `onSyncBoxBake`，但**加节流**：同一 box 100ms 内最多 1 次；且只在该层可见时执行 | 失败 → 沿用旧位图（现状） |
| 6 | 编码 | `toDataURL('image/png')` → 改为 `toDataURL('image/webp',0.9)`（Chrome 支持）；不支持则回落 png | 不支持 → png |

### 4.3 文本烘焙管线（改造 `js/main.js`）

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
|---|---|---|---|
| 1 | 判脏 | `isDirtyBoxShape`（现状） | — |
| 2 | 选档 | busy 期用 `min(textAtlasRes, 512)` 粗档；空闲补终档 | 档位越界 → clamp 到 [256, 4096] |
| 3 | 烘焙 | `bakeBox`（现状） | 抛错 → toast + 保留旧位图 |
| 4 | 合并 | 同一 flush 内多个框一起烘，最后一次 `rebuildAtlas`（**不是每框一次**） | — |
| 5 | atlas | `compositeAtlas` 复用 `state.atlasBuf`（现状已有） | 面积超限跳过并提示（现状） |

### 4.4 帮助面板管线（改造 `js/help.js`）

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
|---|---|---|---|
| 1 | 事件 | `pointerenter`（不是 mouseover）→ 250ms 定时器；`pointerleave` → 取消定时器 + 若已展开且指针离开 popover 600ms 后关闭 | 触摸设备（`matchMedia('(hover:none)')`）→ 只用 click |
| 2 | 打开 | `open(btn)`：读 `NS.helpContent.MODULES[id]` → **DOM 复用**（popover 只创建一次，用 `textContent` 逐段赋值） | 缺数据 → 显示「该模块暂无说明」+ 实际 id 值，并 `console.warn`（`test-help-coverage` A1 应在 CI 阶段就拦住） |
| 3 | 定位 | 现状 `position()` 保留；补充：popover 高 > 视口 70% 时改「居中层」并允许内部滚动 | 视口极小 → 固定底部抽屉 |
| 4 | 可访问性 | `aria-expanded`、`role="dialog"`（点击）/`role="tooltip"`（悬停）切换；焦点进入 popover 后 Tab 可在段内滚动 | — |
| 5 | 关闭 | Esc / 外部点击 / `pointerleave`（悬停态）/ 再次点击按钮 | — |

---

## 5. 逐项落地（问题 → 根因 → 改动 → 验收）

> 完整实现细节见分册；此处给根因与验收口径，分册不得偏离。

### P1-1 文本+图案共存时拖动卡顿

- **目标**：S1/S2 达标。
- **根因**（`文件名:行号` 均为当前基线）：
  1. `js/main.js:710-745` `sync()` 内串行执行 `layerStack.syncFromState`（740）、`selectionOverlay.sync`（734）、`patternOverlay.sync`（736）；
  2. `js/layer-stack.js:184-206` `thumbOf()` 在签名失配时**同步**调用 `NS.layerThumb.frameDataUrl`；
  3. `js/layer-thumb.js:191-199` 文本层会触发 `NS.handlers.onSyncBoxBake` → `js/main.js:1042-1059` `refreshBox(...,true)` + `rebuildAtlas()`；`refreshBox` 经 `js/main.js:1006` `bakeBox` 全量重烘；`rebuildAtlas` 经 `js/text-bake.js:604-766` 逐像素写 1024²/2048² × 最多 3 张 Uint8ClampedArray；
  4. 文本框的签名 `js/layer-stack.js:69-96` 含 `content/font/weight/fontSize/letterSpacing/lineHeight/...`，拖「字距/行高/字号」任何一个都令签名变化 → 每帧走 2+3；
  5. `js/renderer.js:844-899` `renderLayerToCanvas` = `isolateLayer` + `extractToCanvas`（`app.renderer.extract.canvas(layerRoot)`，全画布读回）+ `finally` 里**再一次** `app.renderer.render(app.stage)`；文本+图案共存时卡片最多 `1+8+1+N+1` 张，全 miss 时一次 sync 最坏十几次该调用。
- **改动**：
  - 【决策】新增 `js/frame-scheduler.js`（契约见 3.1/4.1），`sync()` 改为标脏（改动点 1 处，保留 `immediate` 逃生口）；
  - 【决策】`layer-thumb` 优先使用帧末快照（4.2），拖拽期不生成；
  - 【决策】`onSyncBoxBake` 移出 `sync` 链，只在 `THUMB` 阶段且非 busy 时触发，且 100ms 内同框最多 1 次；
  - 【决策】文本重烘采用粗档 + 合并（4.3）；
  - 【决策】hover 走 `OVERLAY` 单通道（见 P1-2）。
- **验收**：S1/S3/S5/S6；`node test-scheduler-contract.cjs`、`node test-thumb-drag-freeze.cjs` 通过。

### P1-2 填色模式鼠标划过卡顿

- **目标**：S4 达标。
- **根因**：`js/main.js:4428-4442` `onHover` 在 hover id 变化时 `sync()`，而 `pickRegion/pickFillTarget`（`js/main.js:242-268`）每次都要做 UV 反算 + 纹理取样换算；`sync()` 再触发 P1-1 的全链路。
- **改动**：`onHover` 改为 `mark(OVERLAY)` + 单独写 `uHoverId` uniform（新增 `NS.shader.setHoverId(id)`）；加入 8px 移动阈值（同一 UV 区域不重复拾取）。
- **验收**：`node test-hover-light.cjs`（断言 hover 路径不调用 `layerStack.syncFromState`/`renderLayerToCanvas`）+ S4。

### P1-3 高密度像素下 edge 帧过重（纹理采样冗余）

- **目标**：降低每像素固定成本，为 P1-1 的帧预算腾空间。
- **根因**：`index.html:696-701` 法线用 `heightAt` 四次中心差分，`heightAt`（278-295）内部各采样 `uSdfTex`、`texHeight`、(可选) `uIdTex`；`index.html:693/708` 又各自采样 `uIdTex`；`index.html:246` 的 `regionIdUv` 在 `uRegionOn<0.5` 时仍被 `texture2D(uIdTex) else 分支` 命中；`index.html:237` 的 `sharedClipDist` 在 `uBaseClip<0.5` 时短路（已 OK），但 `uBaseInnerTex` 与 `uBaseSdfTex` 双份采样。
- **改动**（不改结果，只改「算几次」）：
  - 法线改为：先在 `heightAt(puv)` 处算一次基准 `h0`，四个差分点只重算「与 UV 相关的部分」；
  - `uIdTex` 单次采样：把 `regionIdAt` 与 `idA/slot` 合并成结构体 `RegionSample`；
  - `uRegionOn<0.5` 时整个区域分支（含 `uRegionLut` 采样）走**等价常量** `matInherit()`（改前已由 `uColorizeOn/uRegionOn` 门控，但仍有 3 次采样）。
- **验收**：`node test-glsl-semantics.cjs`（把片元转译执行与 JS 对拍）必须仍然通过；`node scripts/verify-shader.cjs --run` 编译通过；像素回归 `scripts/text-light-regression.ps1` 的 SSIM ≥ 0.995（相对改前，允许 LSB 级差异）。

### P1-4 `uRegionLut` 按需换绑（不删采样）

- **目标**：消灭「无文本/无区域时仍在采样 LUT」的固定成本。
- **根因**：`index.html:429/433/437` 三处 `texture2D(uRegionLut, …)` 在 `matInherit()` 路径下也会执行（`js/shader.js:123-150` 初始化时注入的是 256×2 白纹理）。
- **改动**：【决策】**不改片元**。在 `regionize.regionLutPixels()` 之外新增 `NS.materials.inheritOnlyLut(key)`，返回一张 256×2 的 LUT，其**全部槽位**都填成当前全局材质的参数；当 `uRegionOn=0 && uColorizeOn=0` 时，`shader.syncUniforms` 换绑到这张表。采样次数不变，但采样缓存命中率 100%（同一像素同一行）。原先需 3 次非连续 texel 采样 → 现在 1 个 cacheline。
- **理由**：「删采样」需要改片元结构，会被 `test-shader-syntax/glsl-lint/glsl-semantics` 三个测试锁死且引入像素差异；「换绑」零结构改动、零视觉差异。
- **验收**：`node test-material-lut.cjs`、`node test-flat-material.cjs` 通过；`node test-shader-syntax.cjs` 通过（片元 SHA 不变）。

### P1-5 确定性缺陷（必须修）

| # | 缺陷 | 根因 | 改动 | 验收 |
|---|---|---|---|---|
| P1-5a | 字体相关行为以「后定义覆盖先定义」生效，改的时候容易只改到第一份 | `js/main.js` 中 `beginTextEdit`（1807）、`previewTextContent`（1820）、`commitTextEdit`（1837）、`cancelTextEdit`（1872）与（1889/1902/1919/1954）**各定义两次**；`setTextFont`（2205、2245）定义两次 | 删除第一份（被覆盖那份），只保留生效版本；用 `/* 单一实现：重复定义曾被静默覆盖，见 2026-12-07 方案 */` 标注 | `node test-code-health.cjs` 断言「同文件内同名顶层函数 ≤1」 |
| P1-5b | 导出丢失文本颜色子图 | `js/exporter.js:462` 调用 `compositeAtlas(state.textLayers, boxBaked, res)` **只有 3 参**，而 `js/text-bake.js:604` 签名为 `(layers, boxBaked, res, opts)`；`opts.buffer` 缺省时产出 `out.color` 由 `compositeAtlas` 内部决定——但导出侧随后 `atlas.color` 分支（`exporter.js:470-476`）依赖预览侧才设置的 opts，导致「预览有色、导出无色」的可复现差异 | 统一走 `exportJob` 已抓取的同一份 opts；新增 `NS.textBake.compositeAtlasForExport(layers,baked,res,opts)` 并把 opts 写进 `exportJob.textAtlasOpts` | `node test-text-bake-v3.cjs` 新增断言：导出 atlas 与预览 atlas 在 `res/opts` 相同下**逐字节相等** |
| P1-5c | 10 个伪 ID 在 JS 里被引用但 DOM 不存在 | `js/ui.js` 引用 `sel-text-layer, text-name, text-visible, btn-text-new, btn-text-del, btn-text-up, btn-text-down, pattern-param-group, pattern-item-param-group`；`js/layer-stack.js` 引用 `btn-layer-more`；`js/exporter.js` 引用 `export-fallback`（全仓 421 处 `$()`/`getElementById` 引用，仅这 10 个唯一缺失） | 逐个判定：已被新面板替代的 → 删除读取代码；仍需要的 → 在 `index.html` 补节点 | `node test-dom-id-contract.cjs`：所有 `$('id')`/`getElementById('id')` 的静态字面量必须在 HTML 中存在（白名单为空） |

### P1-6 帮助体系（12 模块 × 四段）

- **目标**：S7/S8 达标。
- **根因**：`js/help.js:10-95` 的 `HELP` 对象是**手写快照**，与 `index.html` 面板（947–1342）的控件已经漂移；例如：
  - `ai`：实际控件有 模型 / 提示词(≤120) / 图像尺寸(1024²、2048²) / 高级参数(生成数量滑杆 + 细节三档) / 快捷模板(4 项) / 取消 / 清空提示词 / 状态行；文案未提「清空提示词」「图像尺寸 2048 较慢」；
  - `shape`：实际面板**只有构图页签**（位置/缩放/旋转 + 「复位图案位置与缩放」），填色已独立成 `fill` 卡；文案仍写「填色页签…取色器…5 套方案 × 每套 7 色」，与现状（20 套方案）不符；
  - `region`：实际控件含「撤销/重做」「批量颜色/批量材质」「重置该区」；文案写「z 层级暂不参与渲染」，而 `onRegionZ` 已接线；
  - `base`：实际含「底座底色 + 快捷色板 + 裁切基准(3 项) + 图层调试(4 项) + 复位底座位置」；文案参数列表未含「底座底色/图层调试」；
  - `layer`：参数名称为「倒角宽度/高度/峰值、浮雕高度/软边、底板高度、立体深度」，但**未给出范围**（其余模块都有范围）；
  - `text`：实际有「不透明度滑杆」「启用材质渐变」开关在**文本框属性**卡内，文案把二者混在长参数串里；
  - `mat`：实际有 `sel-mat` 下拉 + 色卡 + 「精细参数」动态滑杆 + 「线稿材质增强」开关键 + 状态行；文案未提「线稿材质增强开关」；
  - `tex`：实际有两个下拉（纹路类型 `sel-tex`、作用域 `sel-tex-scope`）+ 动态滑杆；文案未说明「作用域下拉」是什么；
  - `light`：实际有灯盘 canvas、仰角/方位角输入、动态滑杆、**光照动画（预览开关 + 时长 + 导出 WebM）**；文案完全没写动画与导出；
  - `debug`：实际有 SDF 分辨率（256/512/1024/2048）、渲染模式（auto/solid/stroke）、调试视图、适配视图、重置平移缩放、运行渲染自检、**重置全部参数**、自检日志框；文案未提「重置全部参数」「渲染模式三档」；
  - `source`：实际含「素材」折叠区（工具栏 + 类别 tablist + 网格）、「材质优先」、「加载内置示例」「移除图案」、viewBox/路径统计、原始矢量缩略图；文案已较全但缺「素材工具栏」与「材质优先仅影响导入图案填充色」的边界重申。
- **改动**：
  - 【决策】新建 `js/help-content.js`，把上述 12 条按 `HelpModule` 契约重写（**每模块四段**），每段内**按面板控件自上而下**叙述，参数名与控件标签逐字一致；
  - 【决策】`js/help.js` 只保留渲染与交互，交互改为 4.4；
  - 【决策】新增 `test-help-coverage.cjs`（覆盖率 + 标题一致 + 四段齐全 + 伪 ID）。
- **验收**：S7/S8；`node test-help-coverage.cjs` 退出码 0。

### P1-7 其他性能优化（纵深）

| # | 优化 | 现状证据 | 预期收益 | 风险 | 归属 |
|---|---|---|---|---|---|
| O1 | 主循环空闲暂停：无 `uTime` 依赖、无动画、无脏标时**跳帧不渲染** | `js/renderer.js:439-478` tick 每帧都跑 `computeView` + `frameTargets().forEach`；Pixi ticker 恒 60fps | 静止时 GPU/CPU 占用 ≈0，笔记本显著省电、温控不降频 | 相机回调依赖 tick → 改为事件驱动 | P2 |
| O2 | 48 个 `<script>` 改 `defer` + 合并 3 个一次性模块 | `index.html:1660-1709` 48 个阻塞脚本共 971KB；另 `ai.js`(26KB)、`renderer.js` 等首屏非必需 | 首屏可交互时间 −150～300ms（本地磁盘） | `test-boot-smoke` 按顺序执行，需同步调整 | P2 |
| O3 | 布局/绘制隔离：侧栏卡片加 `contain: layout paint`，浮窗 `will-change: transform` 仅拖动期间 | `css/style.css` 未见 `contain` | 图层列表重建时避免整页 layout | 低 | P2 |
| O4 | `extract.canvas` 结果复用（同帧多张卡片共享一次提取） | `js/renderer.js:902-918` 每次调用都提取 | 最坏情况 12 次 → 1 次 | 中（需保证 isolateLayer 态一致） | P1 |
| O5 | 图集分辨率按「设备像素×视图缩放」自适应，静止期降档 | `js/main.js:902-947` `currentAtlasRes/ensureAtlasRes` 只在跨档时升不动手 | 4K 屏/高缩放下 atlas 内存与合成时间减半 | 需保证清晰度不降（档位切换带尺寸校验） | P2 |
| O6 | 区域填色/自动配色搬到 Web Worker | `js/colorize.js`（24KB）、`js/region-fill.js` | 自动配色大图案不冻结 UI | 中（需结构化克隆 TypedArray） | P3 |
| O7 | WebGL2 能力探测（渐进增强，不改默认 WebGL1 契约） | `js/renderer.js:1149` 已能探测但未利用 | 未来材质可用 half-float | 低（保持 WebGL1 为基线） | P3 |
| O8 | 缩略图改 `image/webp` + 懒编码（可见屏内才生成） | `js/layer-thumb.js:203/210` `toDataURL('image/png')` | 编码耗时 −40%，内存 −30% | 低 | P2 |

---

## 6. 测试矩阵

| 类型 | 覆盖 | 工具/命令 | 通过标准（数字） | 频率 |
|---|---|---|---|---|
| 单元/静态契约 | 调度器、缩略图冻结、hover 轻量化、DOM ID、重复函数、帮助覆盖 | `node test-scheduler-contract.cjs` `node test-thumb-drag-freeze.cjs` `node test-hover-light.cjs` `node test-dom-id-contract.cjs` `node test-code-health.cjs` `node test-help-coverage.cjs` | 全部退出码 0；断言总数 ≥ 60 | 每次提交 |
| 回归（既有） | 92 个 `.cjs` | `node test*.cjs`（脚本：`scripts/run-tests.ps1`，新增） | 通过率 100%；`test-vectorize-image-http` 无后端时打印 `SKIP` 且不计失败 | 每次提交 |
| 着色器静态 | 片元结构不变 | `node test-shader-syntax.cjs` `node test-glsl-lint.cjs` `node test-glsl-semantics.cjs` | 全通过；片元源码 SHA 与基线一致（O4 不动片元） | 每次提交 |
| 像素回归 | 材质/文字/阴影视觉 | `powershell -File scripts/text-light-regression.ps1` | 相对基线 SSIM ≥ 0.995，ΔRGB ≤ 2/255 | 每日 |
| 导出等价 | 导出 vs 画布 | `node scripts/export-wysiwyg.mjs` | SSIM ≥ 0.98，宽高比差 ≤ 1% | 每日 |
| 性能基准 | S1–S6 | `node scripts/perf-baseline.mjs`（新增，CDP 驱动） | 见 §7 预算表 | 每日 + 每个 P 阶段门 |
| 帮助一致性 | S7/S8 | `node test-help-coverage.cjs` | 覆盖率 100%，四段齐全 | 每次提交 |

**测试文件清单（新增 7 个）：**

1. `test-frame-scheduler.cjs` — 位掩码合并、顺序、预算、busy 窗口、看门狗
2. `test-scheduler-contract.cjs` — 禁止直连副作用的调用点白名单
3. `test-thumb-drag-freeze.cjs` — 拖拽期 0 次 `renderLayerToCanvas`/`onSyncBoxBake`
4. `test-hover-light.cjs` — hover 不触发 sync 副作用
5. `test-dom-id-contract.cjs` — 421 处 ID 引用全部存在
6. `test-code-health.cjs` — 同文件同名顶层函数唯一、无空 catch 白名单之外
7. `test-help-coverage.cjs` — 帮助数据契约 + 覆盖率

---

## 7. 性能预算

基准场景同 §1.3。测量点：`requestAnimationFrame` 时间戳（帧间隔）+ `Scheduler.flush` 内 `performance.now()` 差值 + `PerfSample.counters`。

| 指标 | 基线（现状，待 P0-0 实测填入） | P50 目标 | P95 目标 | 判定规则 |
|---|---|---|---|---|
| 拖动文本框帧时间 | 待测 | ≤ 14ms | ≤ 22ms | P95 > 1.2×目标 → 该阶段门失败 |
| 拖材质滑块帧时间 | 待测 | ≤ 14ms | ≤ 22ms | 同上 |
| 拖字距/行高帧时间 | 待测 | ≤ 20ms | ≤ 33ms | 同上 |
| 静止时帧数（10 秒） | 600（恒跑） | ≤ 5 | ≤ 10 | 超了视为 O1 未完成 |
| `sync()` 同步耗时 | 待测（最坏含 12 次提取） | ≤ 1.5ms | ≤ 4ms | > 8ms 直接失败 |
| 拖拽期缩略图生成数 | 每次 miss 都生成 | 0 | 0 | > 0 失败 |
| 拖拽期全量重烘次数 | 每帧 ≥1 | ≤ 0.5/帧 | ≤ 1/帧 | > 2/帧 失败 |
| 图层列表整表重建次数/秒 | 待测 | ≤ 5 | ≤ 15 | 拖拽期 > 0 失败 |
| 「!」click → popover 可见 | 待测 | ≤ 30ms | ≤ 50ms | > 100ms 失败 |
| 首屏可交互（本地） | 待测 | — | ≤ 2.0s | O2 完成后复核 |

**测量方法（必须可复现）：**`node scripts/perf-baseline.mjs --scenario text-pattern --runs 3`，取 3 次中位数；每次运行前 `?perf=1&scenario=…` 预热 2 秒。

---

## 8. 风险登记册

| 编号 | 风险 | 概率 | 影响 | 分数 | 触发信号 | 缓解 | 兜底 | Owner |
|---|---|---|---|---|---|---|---|---|
| R1 | 帧调度改造引入「顺序依赖」回归（uniform 晚于 overlay → 选框偏移一帧） | 中(3) | 高(4) | 12 | 画布选框与图案错位 1 帧、拖拽抖动 | 固定 flush 顺序 + `test-frame-scheduler` 顺序断言 | `sync({immediate:true})` 逃生口，按调用点逐个回退 | 前端架构 |
| R2 | 缩略图走「帧末快照」后取景不一致（快照含 UI 脏前状态） | 中(3) | 中(3) | 9 | 缩略图与画布不符 | 快照在 `renderer.render` 之后 `tick` 结束拷贝；`isolateLayer` 仍为回落主路径 | 回落原 `renderLayerToCanvas` | 渲染 |
| R3 | 帮助文案与面板继续漂移 | 高(4) | 低(2) | 8 | `test-help-coverage` 失败 | 覆盖率硬门 + `since` 过期告警 | 帮助失配时仍可读（不阻断） | 产品/文档 |
| R4 | 修 `exporter` 的 `compositeAtlas` opts 改变导出像素 | 中(3) | 高(4) | 12 | `export-wysiwyg` SSIM 下降 | 先取基线 SSIM，改动后对比 | 回退 exporter 单文件 | 导出 |
| R5 | `defer` 化导致 `test-boot-smoke` 与真实加载顺序不一致 | 中(3) | 中(3) | 9 | 启动后 `NS.*` 缺失 | 保持 `index.html` 中顺序不变，只改属性 | 保留阻塞加载（放弃 O2） | 工程效率 |
| R6 | 性能优化「等价性」判断错误（O4/片元改动） | 中(3) | 高(4) | 12 | 像素 SSIM < 0.995 | 每项优化单独提交 + 像素回归 | 单点回滚 | 渲染 |
| R7 | 高 DPI 设备上粗档烘焙可见模糊 | 中(3) | 中(2) | 6 | 拖拽中文字发虚、松手变清晰 | 松手立即补终档（4.3 步骤 2） | 粗档下限提到 1024 | 文本 |
| R8 | 新增 7 个测试文件抬高维护成本 | 中(3) | 低(2) | 6 | 测试常年红灯 | 全部断言可定位到文件:行号 | 允许 `--fast` 跳过像素回归 | QA |

**高风险（≥10）：R1、R4、R6 —— 阶段门必须复核。**

---

## 9. DoD 与阶段门

### 9.1 通用 DoD（每个任务卡都必须满足）

1. 可复现：附带运行命令或截图，不接受「我这边好了」；
2. 有测试：新增行为必须有对应断言（既有测试文件内追加或新增文件）；
3. 旧数据可迁移：快照（`localStorage['badge.snapshots']`）与旧帮助数据不因升级失效；
4. 无死代码：删除的代码同步删除其引用（`test-dom-id-contract` / `test-code-health` 守护）；
5. 文档同步：`README.md` 的「性能与抗锯齿」「已知限制」章节与 `plan/…/实施状态.md` 同步更新；
6. 无新增全局泄漏：新模块必须挂在 `window.Badge.*` 下并带 `'use strict'` IIFE。

### 9.2 阶段门

| 门 | 必须通过 | 阻断条件 | 签字人 |
|---|---|---|---|
| G-P0（1 周末） | S1/S4/S5/S6 + `test-thumb-drag-freeze` + `test-dom-id-contract` | 拖拽期仍有缩略图生成，或 10 个伪 ID 仍有引用 | 主控 |
| G-P1（2 周末） | S2/S3/S9 + 像素回归 SSIM≥0.995 + `?perf=1` 可用 | 任一回归测试红，或 R1/R4/R6 未复核 | 主控 + QA |
| G-P2（3 周末） | S7/S8 | 帮助覆盖率 < 100% | 产品 |
| G-P3（5 周末） | §7 预算表全绿 + 演示脚本可复现 | 任一 P95 超 1.2× | 主控 + QA |

**未通过不进入下一阶段。**

---

## 10. 演示脚本（10 分钟）

| 时间 | 动作 | 预期 | 失败兜底 |
|---|---|---|---|
| 0:00 | `python -m http.server 8000` → 打开 `http://127.0.0.1:8000/index.html?perf=1` | 内置示例 + HUD 出现 | 直接双击 `index.html`（若浏览器允许） |
| 0:30 | 点「＋ 文本层」→ 选「主标题弧排」 | 文本层出现、浮窗弹出 | 用模板区版式预设 |
| 1:00 | 连续拖动主标题 3 秒 | 画面跟手；HUD 可见帧 P95 ≤ 22ms | 打开 `Badge.perf.snapshot()` 打印 |
| 2:00 | 拖「字距」滑块 3 秒 | 文字跟随、无卡顿；HUD 中 `rebakeFull` ≤ 1/帧 | 检查 HUD「REBAKE」条 |
| 3:00 | 切到「填色」页签，鼠标在图案上快速划过 5 秒 | 高亮跟手；HUD `thumbBuilt=0` | 看 `Badge.layerStack.debug` |
| 4:00 | 点任一模块「!」（click） | ≤50ms 内四段弹层 | — |
| 4:30 | 悬停「!」250ms 不点 | 弹层出现，移开自动消失 | — |
| 5:00 | 依次点开 12 个「!」，对照面板读「参数」段 | 每个参数名都能在面板里找到 | 演示 `test-help-coverage` 输出 |
| 6:30 | 点「预览与调试 → 运行渲染自检」 | 状态栏「渲染自检通过：可见像素 N」 | 看渲染自检日志框 |
| 7:00 | 导出 2048 PNG（透明裁切） | 导出完成，文字颜色与画布一致（P1-5b） | 对比 `scripts/export-wysiwyg.mjs` 输出 |
| 8:00 | `node scripts/perf-baseline.mjs` | 打印 §7 表格全部 PASS | 打印 FAIL 明细截图 |
| 9:00 | `node test*.cjs` 汇总 | 「PASS=99 FAIL=0」 | 列出红项 |

---

## 11. 交付物清单

| 交付物 | 计划路径 | Owner | 验收 |
|---|---|---|---|
| 帧调度器 | `js/frame-scheduler.js`（新） | 前端架构 | `test-frame-scheduler.cjs` |
| 调度器接入 | `js/main.js`（`sync` 改造 + `onHover` 改造 + 重烘节流） | 前端架构 | S1/S4 |
| 缩略图改造 | `js/layer-thumb.js`、`js/layer-stack.js`、`js/renderer.js`（`lastFrameCanvas`） | 渲染 | S5/`test-thumb-drag-freeze` |
| 片元等价重排 | `index.html`（`heightAt`/法线/区域采样） | 渲染 | SSIM≥0.995 + glsl 测试 |
| LUT 换绑 | `js/shader.js`、`js/materials.js`（`inheritOnlyLut`） | 渲染 | `test-material-lut` |
| 确定性缺陷修复 | `js/main.js`（重复函数）、`js/exporter.js`、`js/ui.js`、`index.html`（伪 ID） | 全栈 | `test-code-health` / `test-dom-id-contract` |
| 帮助数据 | `js/help-content.js`（新） | 产品/文档 | `test-help-coverage` |
| 帮助交互 | `js/help.js` | 前端 | S7 |
| 性能观测 | `js/perf-hud.js`（新）、`index.html` 注册 | 工程质量 | §7 |
| 性能脚本 | `scripts/perf-baseline.mjs`（新）、`scripts/run-tests.ps1`（新） | QA | 演示脚本 8:00 |
| 新测试（7 个） | `test-*.cjs`（见 §6） | QA | 全绿 |
| 文档 | `README.md`（性能/限制）、`plan/…/实施状态.md`（新） | 文档 | 评审 |

---

## 12. 待确认（集中，不藏在正文）

> 未定项一律按「默认不做 / 默认关闭 / 先保最小交付」处理，**不因 TODO 停线**。

| # | 待确认项 | 默认处理 |
|---|---|---|
| Q1 | 是否允许为了 O1（空闲暂停）改变「恒 60fps」的观感（例如全息材质色相滚动需要在静止时也推进） | 默认**开启** O1，但对 `hueSpeed>0` 的材质或光照动画开启时自动豁免 |
| Q2 | 帮助文案是否要英文版 | 默认**不做**，契约里保留 `locale` 字段未用 |
| Q3 | 粗档烘焙的档位（512 vs 768） | 默认 **512**，由 R7 复核后可调 |
| Q4 | `toDataURL('image/webp')` 是否可接受（Safari 13 以下不支持） | 默认**特性检测后启用**，失败回落 png |
| Q5 | O2 的 `defer` 是否接受首屏白屏时间略增 | 默认**暂不启用**，P2 末用 `perf-baseline` 数据再定 |
| Q6 | 是否要把 `test-vectorize-image-http.cjs` 改为「无后端自动 SKIP」 | 默认**改**（只加 SKIP 分支，不改其断言） |

---

## 13. 变更记录

| 版本 | 日期 | 变更 |
|---|---|---|
| v1.0 | 2026-12-07 | 首版：总册 + 5 分册 + roles + P0 任务卡 |
