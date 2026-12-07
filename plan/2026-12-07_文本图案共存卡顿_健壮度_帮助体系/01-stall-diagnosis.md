# 01 · 分册：文本 + 图案共存卡顿的根因诊断

> 本分册是 `00-master.md` §5「P1-1 / P1-2」的展开。**只做诊断与设计，不写实现代码**（贴出的代码片段均为"契约/伪代码"）。
> 所有 `文件:行号` 均对应 2026-12-07 工作区基线，修改时请以「函数名 + 特征串」定位，行号仅作参考。

- 版本：v1.0 · 2026-12-07

---

## 0. 结论先行

「文本 + 图案同时出现才卡」不是线性变慢，而是**三处乘性叠加**：

```
单次操作成本 ≈ (卡片数 × 缩略图成本) × (文本框数 × 重烘成本) + (像素数 × 片元成本)
                  ↑ 文本出现后卡片数从 3 涨到 4..12     ↑ 文本出现前 = 0          ↑ 固定
```

其中前两项**全部同步发生在 `sync()` 里**，而 `sync()` 在一次交互中会被调用 1–3 次（写模型 1 次 + hover 1 次 + 相机变化回调 1 次）。

---

## 1. 取证方法（可复现）

| 步骤 | 命令 / 操作 | 观察点 |
|---|---|---|
| E1 | `grep -n "sync();" js/main.js` | 69 处 `sync()` 调用点，集中在所有写路径 |
| E2 | `node test*.cjs` | 92 个脚本，91 通过（基线健康，说明问题不在既有功能测试覆盖范围） |
| E3 | 在 `sync()` 首尾插入 `performance.now()` 打点（临时、不入提交） | 一次「拖字距」的单次 `sync()` 耗时 |
| E4 | 在 `layer-thumb.js:frameDataUrl` 入口 `console.count('thumb')` | 拖拽 1 秒内生成次数 |
| E5 | 在 `main.js:refreshBox` 入口 `console.count('bake')` | 同上，重烘次数 |
| E6 | 在 `renderer.js:extractToCanvas` 入口 `console.count('extract')` | 同上，GPU→CPU 读回次数 |
| E7 | Chrome DevTools Performance → 录制「拖字距 3 秒」 | 主线程火焰图应出现长条 `extract.canvas` / `bakeBox` / `compositeAtlas` |

**E3–E7 是 P0 的第一个子任务（P0-0），把基线填进总册 §7 的空格。**

---

## 2. 根因清单

### R-A（致命）`sync()` 是同步副作用总线

**位置**：`js/main.js:710-745`

```js
function sync() {
  const blank = blankSdf();
  syncPatterns();                                   // 1. N 个图案 × shader 全量 uniform
  NS.shader.syncUniforms(...baseUniforms...);       // 2. 底座
  ...textUniforms... NS.shader.syncTextLayers(...); // 3. 文本
  ...previewUniforms...                             // 4.
  NS.renderer.setLayerVisibility(pv, bv);           // 5.
  if (NS.selectionOverlay) NS.selectionOverlay.sync();
  if (NS.patternOverlay) NS.patternOverlay.sync();
  if (NS.layerStack) NS.layerStack.syncFromState(state);   // ★ 同步缩略图
  if (NS.renderer.syncFrameUniforms) NS.renderer.syncFrameUniforms(...);
  if (NS.ui.setTextLocateHint) NS.ui.setTextLocateHint(...);
}
```

- **事实**：第 7 行 `layerStack.syncFromState` 在签名变化时会**同步**生成缩略图。
- **事实**：一次指针拖拽在 60fps 下产生 60 次 `pointermove`，若 UI 层每个 move 调一次 `sync()`（见 `js/main.js:2660/2679/2719` 的手势路径），则最坏 60 次/秒触发缩略图链路。
- **结论**：**这是卡顿的第一主因**。

### R-B（致命）缩略图 cache-miss 触发 GPU→CPU 全画布读回 + 二次渲染

**位置**：`js/layer-stack.js:184-206`（`thumbOf`）、`js/layer-thumb.js:206-210`、`js/renderer.js:844-899`、`js/renderer.js:902-918`

```
thumbOf (sig 不等)
  └─ layerThumb.frameDataUrl
       ├─ (text) handlers.onSyncBoxBake → main.syncBoxBake → refreshBox(force=true) …  见 R-C
       └─ (其余) renderer.renderLayerToCanvas
                    ├─ isolateLayer(kind)              // 改 5 个 sprite.visible
                    ├─ extractToCanvas()               // app.renderer.extract.canvas(layerRoot)：整画布 readback
                    │    └─ 内部需要 render 一次
                    ├─ 2D drawImage 缩放/裁切
                    └─ finally { app.renderer.render(app.stage); }   // ★ 又渲染一次
```

- **事实**：每生成 1 张缩略图，就有 **1 次全画布像素读回 + 2 次完整渲染 + 1 次 `toDataURL` 编码**。
- **事实**：`canvas` 尺寸通常是 900×800~1600×900，读回字节量 ≈ 900×800×4 ≈ 2.9MB/次；`toDataURL('image/png')` 在 96~128px 上约 0.2–0.6ms，128px 文本合成另计。
- **事实**：文本层走 CPU 合成（`js/layer-thumb.js:124-160`），每次新建 `canvas` 并对每个框 `createImageData/putImageData`（`tintedBitmap`），`tintCache` 以 `version|wxh|color` 为键，签名变化即 miss。
- **文本 + 图案共存时卡片数**：`cardIds`（`js/layer-stack.js:135-144`）= `group` + 每文本层 1 张 + `pattern` + 图案层模式下每个图案 1 张 + `base`。1 文本层 + 1 图案时 = 5 张；8 文本层 + 4 图案时 = 15 张。

### R-C（致命）缩略图链路里强制重烘文本框 + 重合成 atlas

**位置**：`js/layer-thumb.js:191-199` → `js/main.js:1042-1059` → `js/main.js:996-1023` → `js/main.js:1066-1093` → `js/text-bake.js:498-583 / 604-766`

- **事实**：`frameDataUrl` 对文本层逐框判断 `LF.boxSettled(b, bm, {res})`，不满足就调 `onSyncBoxBake` → `refreshBox(l,b,force=true)`。
- **事实**：`refreshBox` 里 `bakeBox(b, res, res)` 是"2048 超采样 → 4× 盒式降采样到 1024"（`js/text-bake.js:323-364` 注释），单框 8–25ms 量级；随后 `downsampleBitmap` 再做一次全图循环。
- **事实**：`rebuildAtlas` → `compositeAtlas` 分配/填充 `res*res*4` 三个数组（`out`、可能 `colorOut`、恒 `matOut`）并逐像素 `over` 合成。1024² 时 3 × 4MB = 12MB 内存触碰；2048² 时 3 × 16MB = 48MB。
- **事实**：`refreshBox` 每次都会 `state.textAtlas = null`（`js/main.js:1015`），于是 `syncBoxBake` 必然再 `rebuildAtlas()`（`js/main.js:1051`）。
- **文本 + 图案共存时**：图案层自身的缩略图签名只含 `mat.key`、`transform`、`sdf.res`，拖字距时不变 → 图案卡片不会 miss；**真正的放大器是「文本签名敏感度」**：`boxSig`（`js/layer-stack.js:69-80`）包含 `letterSpacing/lineHeight/fontSize/rect/rotation/stretchX/stretchY/shadow/stroke/outline/material/heightOffset`，**任何一项动都会让该文本层缩略图签名变化 → 进 R-C**。

### R-D（重要）hover 也走 `sync()` 全链路

**位置**：`js/main.js:4428-4442`

```js
onHover(clientX, clientY) {
  if (state.regionPickMode) { … if (hover!==id) { hover=id; sync(); } return; }
  const pick = pickFillTarget(clientX, clientY);
  if (t.selection.hover !== id) { t.selection.hover = id; sync(); }
}
```

- **事实**：hover 只影响片元 `uHoverId` 与覆盖层描边（`index.html:732`），但走的是 R-A 全链路。
- **事实**：`renderer.onHover` 在**每次 pointermove** 调用（`js/renderer.js:358`），无节流、无位移阈值。
- **后果**：填色/吸管模式下"鼠标划过就卡"；且这里 `sync()` 会带着当时的**文本签名**一起跑，所以「文本 + 图案」一起出现时，单纯移动鼠标也会触发 R-C。

### R-E（重要）`sync()` 内部还有「全量对象签名」成本

**位置**：`js/layer-stack.js:49-171`

- `sigOf` 递归序列化每个对象，`boxSig` 每框 ~25 个字段，`textLayerSig` 每层遍历全部框并拼 `[boxSig, boxVersion, bm.version]`；`computeStSig` 再对每张卡做 `thumbSig`。
- **事实**：8 文本层 × 4 框时，一次 `computeStSig` 要做 ~32 次 `boxSig` + 32 次 `JSON.stringify` 递归，量级 0.3–1ms。单次不算致命，但它**跟着 R-A 一起被调 60 次/秒**。

### R-F（次要）图层列表整表重建

**位置**：`js/layer-stack.js:589-624`

- `renderNow()` 先 `list.innerHTML=''`，再 `createElement` 重建所有卡片。即使签名只变一项，也要重建全部 DOM。
- **事实**：该函数自身有 `requestAnimationFrame` 合并（`render()`，626-630），所以最多 1 次/帧；但它在帧内跑，计入 R-A 的预算。

### R-G（次要）渲染主循环无「无变化跳帧」

**位置**：`js/renderer.js:439-478`

- 每帧都 `computeView()` + `frameTargets().forEach(...)`；虽然已做"值没变就不写"，但**循环本身 + `buildFrameCtx`**仍在跑，`frameTargets()` 每次新建数组。
- **后果**：静止时仍有持续 CPU 占用；与 R-A 叠加时（sync 后立即 tick）更容易撞帧。

---

## 3. 为什么"图案组合很多"也会慢（另一条独立路径）

**位置**：`js/main.js:690-697`（`syncPatterns`）、`js/shader.js:177`（`syncUniforms`）

- **事实**：图案栈是**每个图案一个 Filter slot**（`js/renderer.js:114 alignPatterns`）；每个 slot 在 `sync()` 里跑一遍 `shader.syncUniforms`，在 `tick()` 里跑一遍 `frameTargets` 循环。
- **事实**：`frameTargets()`（`js/renderer.js:528-534`）每帧遍历全部 slot。
- **结论**：图案数 N 时 CPU 遍历是 O(N)；但**真正贵的是每 slot 的纹理集**：每个图案 slot 各自上传 SDF + 区域图 + 填色图 + LUT（`js/renderer.js:967-1010` 一类的 `setXxx`），多图案时纹理内存与采样压力线性增长。
- **缓解（本方案范围内）**：P2 的 O4（`extract` 结果复用）与 O1（空闲跳帧）能显著降低 N 的常数项；**不在本方案做** slot 合并或实例化（非目标，见总册 §1.2）。

---

## 4. 设计：把 `sync()` 拆成「标脏 + 分级 flush」

### 4.1 契约

```js
// js/frame-scheduler.js（新）
NS.scheduler = {
  mark(stageBits),            // 位或累积；内部 requestAnimationFrame(flush)
  sync(stageBits),            // mark 的别名，供 main.sync() 调用
  beginBusy(),                // 指针拖拽 / 滑块输入包围
  endBusy(),
  flushNow(stageBits),        // 同步立即执行（导出、测试、逃生口）
  get busy(),
  stats(),                    // PerfSample 累加器只读视图
};
```

**`main.sync()` 新形态：**

```js
function sync(opts) {
  const stage = (opts && opts.stage) || NS.scheduler.STAGE.FULL;
  if (opts && opts.immediate) return NS.scheduler.flushNow(stage);
  NS.scheduler.mark(stage);
}
```

**flush 顺序（固定，不可调）：** `UNIFORM → OVERLAY → PANEL → THUMB → REBAKE`。

### 4.2 `sync()` 原实现到阶段函数的映射表

| 原 `sync()` 行 | 原动作 | 新阶段 | 备注 |
|---|---|---|---|
| 713 `syncPatterns()` | 图案 uniform | `UNIFORM` | 保留 |
| 715 底座 uniform | | `UNIFORM` | |
| 719-720 文本 uniform | | `UNIFORM` | |
| 721 `setTextVisible` | sprite 显隐 | `UNIFORM` | 必须是轻量 setter |
| 724 预览 uniform | | `UNIFORM` | |
| 728-733 `setLayerVisibility` | sprite 显隐 | `UNIFORM` | |
| 734 `selectionOverlay.sync()` | DOM 覆盖层 | `OVERLAY` | |
| 736 `patternOverlay.sync()` | DOM 覆盖层 | `OVERLAY` | |
| 740 `layerStack.syncFromState` | 签名 + 列表重建 | `PANEL`（签名）+ `THUMB`（生成） | **拆分**：签名比较进 PANEL，生成进 THUMB |
| 742 `syncFrameUniforms` | 相机/时间 | `UNIFORM` | 与 tick 幂等 |
| 744 `setTextLocateHint` | 一个胶囊显隐 | `PANEL` | |

### 4.3 hover 专用通道

```js
// main.js
onHover(cx, cy) {
  if (sameUvAsLast(cx, cy)) return;                 // 8px 位移阈值
  const id = pickHoverId(cx, cy);                   // 纯计算，不改模型
  if (lastHoverId === id) return;
  lastHoverId = id;
  NS.shader.setHoverId(id);                         // 单 uniform 写
  NS.scheduler.mark(NS.scheduler.STAGE.OVERLAY);    // 只刷新描边层
}
```

- `setHoverId` 需要 `shader.js` 暴露；内部写 `uHoverId` 到**所有** 含 `uHoverId` 的 uniform 集合（图案 slot + base），并在 tick 的 `frameUniforms` 之外**不被覆盖**（验证：`frameUniforms` 不写 `uHoverId`）。
- 现状 `region.hover` 被用于其他逻辑时，改为**同时写模型但标脏只用 OVERLAY**（模型写入是 O(1)）。

### 4.4 缩略图三档来源

| 档 | 条件 | 成本 | 代码 |
|---|---|---|---|
| A：帧末快照 | 非 busy、`renderer.lastFrameCanvas()` 有效 | 只做 2D 裁切 + `toDataURL` | 新增 `renderer.lastFrameCanvas()` |
| B：离屏渲染 | A 不可用（刚启动/上下文丢失恢复） | 现状 `renderLayerToCanvas` | 保留 |
| C：CPU 合成 | 文本层 | 现状 `composeTextLayer` | 保留，但走 A 的取景（`ext` 相同） |

**`lastFrameCanvas()` 设计：**

- 在 `tick()` 末尾（Pixi 渲染后）用 `gl.readPixels` 拷到一张离屏 2D canvas（**仅当本帧有渲染发生**、且距上次拷贝 ≥ 1 帧）。
- 尺寸限制：宽 > 1024 时按 0.5 降采样后再存（缩略图 96–128px，0.5 足够）。
- 失效条件：`isolateLayer` 进行中（直接返回 null，避免截到"只剩一层"的画面）；`busy` 期间不更新。

> ★ 风险 R2 的缓解：**快照必须在 `applyVisibility()` 生效后的第一帧之后才取**。实现上用"帧序号"标记：`isolateLayer` 期间 `frameSeq++`，快照只记录 `frameSeq` 正常的帧。

### 4.5 重烘节流

```js
// main.js：replace boxGesture.lastBake(40ms) and onSyncBoxBake 的直调
const REBAKE_MIN_GAP_MS = 33;     // 2 帧
const REBAKE_MAX_DELAY_MS = 100;  // 强制兜底
function scheduleRebake(layerId, boxId, opts) {
  rebakePending.set(layerId + ':' + boxId, opts || {});
  NS.scheduler.mark(NS.scheduler.STAGE.REBAKE);
}
// flush 内：
//  - now - lastRebakeAt < REBAKE_MIN_GAP_MS 且 now - firstPendingAt < REBAKE_MAX_DELAY_MS → 留到下帧
//  - busy 时用粗档 res = min(textAtlasRes, 512)；非 busy 用终档
//  - 一次 flush 内合并全部 pending，最后统一 rebuildAtlas()
```

---

## 5. 验收（本分册）

| 断言 | 测试文件 | 判定 |
|---|---|---|
| 拖拽期 `renderLayerToCanvas` 调用 = 0 | `test-thumb-drag-freeze.cjs` | 桩函数计数断言 |
| 拖拽期 `refreshBox(force=true)` 调用 = 0 | 同上 | |
| hover 不调用 `layerStack.syncFromState` | `test-hover-light.cjs` | 桩替换后计数 |
| flush 顺序固定 | `test-frame-scheduler.cjs` | 记录调用序 |
| `sync()` 单次同步成本 ≤ 1.5ms（P50） | `scripts/perf-baseline.mjs` | 数字 |
| 帧 P95（场景 S1/S2/S3） | 同上 | 见总册 §7 |

## 6. 变更记录

| 版本 | 日期 | 变更 |
|---|---|---|
| v1.0 | 2026-12-07 | 首版：7 条根因（R-A…R-G）+ 分级调度设计 |
