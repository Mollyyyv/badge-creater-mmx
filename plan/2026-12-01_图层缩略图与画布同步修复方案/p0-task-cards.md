# P0 任务卡（可立即开工）

- 版本：v1.0 / 2026-12-01
- 顺序约束：**P0-1 → P0-2 → (P0-3 ∥ P0-4) → P0-5 → P0-6 → P0-7**
- 并行性：P0-3（渲染）与 P0-4（缓存）接口冻结后完全并行；P0-7 依赖 P0-1/P0-2 的产物
- 每张卡完成时必须满足 `roles.md` §4 交接清单全部打勾

---

## P0-1 · 取景纯函数 `js/layer-frame.js`

| 项 | 内容 |
| --- | --- |
| **Owner** | A 架构 |
| **并行性** | 可立即开工；阻塞 P0-3 / P0-4 / P0-7 |
| **估时** | 0.5 人日 |
| **根因** | 取景规则分散在 `renderer.cropToContent`（内容外接框）与 `layer-thumb` 的联合 AABB（另一套）里，画布用 `main.layerExtent`，三套口径。没有"某一层的画框"这个概念。 |
| **文件** | 新建 `js/layer-frame.js`；改 `js/main.js`（抽 `layerExtentFrom`/`patternStackExtentFrom`/`textExtentRectFrom`）；改 `index.html`（脚本引入，位于 `text-extent.js` 之后、`layer-thumb.js` 之前） |
| **步骤** | 1. 建文件，实现 `boxAabb`/`circleAabb`/`unionExtent`/`boxVisible`（01 分册 §3.1–3.5）<br>2. 实现 `boxSettled`（01 分册 §3.6）<br>3. 实现 `frameRect` 六条规则（01 分册 §3.4）<br>4. `main.js`：把 `layerExtent()` 等改为委托式（行为不变）<br>5. `index.html` 插入 `<script src="js/layer-frame.js" …>` |
| **验收** | `node test-layer-frame.cjs` ≥ 53 条全绿（该测试由 P0-7 提供；本卡可先内联临时断言，P0-7 落地后改为引用） |
| **测试** | T-1 ~ T-7 |
| **风险** | R3（`boxSettled` 宽松）→ 见 01 分册 §3.6 的默认 `measure` 保守取值 |

---

## P0-2 · 隔离渲染 + 离屏渲染（`renderer.js`）

| 项 | 内容 |
| --- | --- |
| **Owner** | R 渲染 |
| **并行性** | 依赖 P0-1 的类型（可先按接口签名写，实现可独立）；阻塞 P0-3 |
| **估时** | 0.75 人日 |
| **根因** | `captureLayerThumbnail` / `capturePatternThumbnail`（`renderer.js:694-727`）用「记录旧 visible → 改 → 截图 → 恢复旧值」，与 ticker 抢帧；且取景只能是整帧，无法按任意 `ext` 渲染。 |
| **文件** | `js/renderer.js` |
| **步骤** | 1. 实现 `isolateLayer(kind, opts)`：按 02 分册 §2.1 可见性矩阵；`restore` 调 `applyVisibility()`<br>2. 实现 `renderLayerToCanvas(kind, ext, size, opts)`：按 02 分册 §2.2；含共享 `sharedRT(1024²)` + `tmpStage` + `offCanvas`<br>3. 渲染前**必须**清空离屏（`clear:true` 或显式 `framebuffer.clear`）<br>4. 在 `NS.renderer` 导出两个新函数<br>5. `captureLayerThumbnail` / `capturePatternThumbnail` 改为薄封装委托（总册 §3.7），保留导出名 |
| **验收** | ① 控制台手测：`Badge.renderer.renderLayerToCanvas('base', [0,0,1,1], 128)` 返回 128×128 canvas 且底座居中、无裁边；`Badge.renderer.renderLayerToCanvas('base', [0.25,0.25,0.75,0.75], 128)` 返回底座放大 2 倍<br>② 连续调用 50 次，主画布无可见闪烁（`addEventListener('webglcontextlost')` 无触发，肉眼无闪）<br>③ `new PIXI.Filter(` 出现次数仍为 4 |
| **测试** | 02 分册 §2.1 可见性矩阵（在假 PIXI 下可单测 `isolateLayer`） |
| **风险** | R1（离屏语义）、R2（抢帧）→ 见总册 §8 兜底 |

---

## P0-3 · 缩略图统一出口（`layer-thumb.js`）

| 项 | 内容 |
| --- | --- |
| **Owner** | R 渲染 |
| **并行性** | 依赖 P0-1 / P0-2；可与 P0-4 并行 |
| **估时** | 0.75 人日 |
| **根因** | 文本层缩略图自己一套合成：联合 AABB 取景（`layer-thumb.js:47-66`）、未烘焙画蓝灰实心块（`:76-78`）、不理会 `b.rotation`、画布上没有的框也画出来。 |
| **文件** | `js/layer-thumb.js` |
| **步骤** | 1. 新增 `frameDataUrl(item, st, layer, opts)`（02 分册 §3.2）<br>2. 文本分支实现 §3.3 的 CPU 合成（含 `bm.coverage===0 && 空内容` 跳过、未烘焙画旋转虚线轮廓）<br>3. 非文本分支走 `renderLayerToCanvas` + `isEmptyCanvas`<br>4. `drawFrame` 实现 §3.5<br>5. 旧 `textLayerDataUrl` 改为委托<br>6. 文本层 B4：对未 settled 的框调 `handlers.onSyncBoxBake`，**每卡每帧最多 1 次**（`triedThisFrame`） |
| **验收** | ① S-1、S-4、S-6 全绿<br>② 文本层缩略图里，旋转 30° 的框在缩略图里也是旋转的（目视）<br>③ 内容清空的 `fit:'text'` 框不再出现蓝色方块 |
| **测试** | U-5（`materialColor` 不变）；S-1/S-3/S-4/S-6 |
| **风险** | R4（重烘卡顿）→ 见总册 §8 |

---

## P0-4 · 缓存与失效（`layer-stack.js` + `main.js`）

| 项 | 内容 |
| --- | --- |
| **Owner** | A 架构 |
| **并行性** | 依赖 P0-1；可与 P0-3 并行（只依赖 `frameDataUrl` 的签名，不依赖其实现） |
| **估时** | 0.75 人日 |
| **根因** | F1–F6（见 03 分册 §1）：300ms 陈旧回报、签名漏 8 类字段、`invalidate` 零调用、`sync()` 不通知图层栈、缓存无上限。 |
| **文件** | `js/layer-stack.js`、`js/main.js` |
| **步骤** | 1. 删除 `layer-stack.js:53-58` 的 300ms 分支与相关 `timer`<br>2. `sigOf` → `thumbSig`（总册 §3.5 / 03 分册 §3.2）<br>3. 新增 `syncFromState(st)`（03 分册 §4）与 `pruneCache`<br>4. 新增 `appendThumb`，收敛 3 处缩略图 DOM 构造<br>5. `main.js` 的 `sync()` 追加 `syncFromState`<br>6. `main.js` 新增 `onSyncBoxBake`（含 `boxBakeBusy` 防重入、**不调 sync**）<br>7. `NS.debug.renderState` + `NS.layerFrameCtx`<br>8. `thumbCache` 上限 32 + LRU |
| **验收** | ① S-5 全绿（20/20）<br>② I-6：连续 100 次 `sync()` → `renderNow` 只调 1 次<br>③ `grep "Date.now() - (hit.t"` 无结果 |
| **测试** | U-1 ~ U-4、U-6、I-1 ~ I-6 |
| **风险** | 无限循环（03 分册 §9）→ 严格遵守「`onSyncBoxBake` 不调 sync」 |

---

## P0-5 · 样式与占位（`css/style.css` + 占位 DOM）

| 项 | 内容 |
| --- | --- |
| **Owner** | I 交互 |
| **并行性** | 依赖 P0-4 的 `appendThumb`（可先定义 class 契约） |
| **估时** | 0.25 人日 |
| **根因** | `.layer-thumb` 固定 40×40 且无 `object-fit`（默认 `fill` ≈ `cover`），非方形缩略图被裁边；失败时 `<img>` 空白无提示。 |
| **文件** | `css/style.css`、`js/layer-stack.js`（占位结构由 P0-4 产出） |
| **步骤** | 1. `.layer-thumb { object-fit: fill; }`（保留棋盘格）<br>2. 新增 `.layer-thumb.placeholder` 与 `[data-kind]` 的 `::before` 符号<br>3. 确认 `img` 与占位元素盒子尺寸一致（40×40，`flex:none`） |
| **验收** | ① 缩略图在任何层都恰好占满 40×40 且不裁边<br>② 空层/失败时显示占位符号，不显示空白<br>③ 深浅色主题下占位符号对比度 ≥ 3:1 |
| **测试** | V-5（CSS 含 `object-fit`） |
| **风险** | 无 |

---

## P0-6 · 性能与回归收口

| 项 | 内容 |
| --- | --- |
| **Owner** | Q QA |
| **并行性** | 依赖 P0-1 ~ P0-5 |
| **估时** | 0.5 人日 |
| **根因** | 去掉 300ms 节流后，所有缩略图都会即时生成，需要证明性能没有回退。 |
| **文件** | 无业务代码；产出性能数据 |
| **步骤** | 1. 在 B3 场景下打点 100 次 `frameDataUrl`，统计 P50/P95<br>2. 拖拽 10 秒，统计帧间隔 P95<br>3. 跑全部 `test-*.cjs` 记录回归基线 |
| **验收** | S-7 达标；拖拽无掉帧（P95 帧间隔 ≤ 20ms）；全部回归脚本不降 |
| **测试** | S-7 |
| **风险** | 若超标 → 启用总册 Q3（拖拽期降 size），需 A 拍板 |

---

## P0-7 · 单测与集成比对脚本

| 项 | 内容 |
| --- | --- |
| **Owner** | Q QA |
| **并行性** | 可与 P0-1 并行（先写测试后写实现，符合 TDD）；阻塞 G4 |
| **估时** | 0.75 人日 |
| **根因** | 现状 `sigOf` 漏字段、`invalidate` 零调用这类缺陷**没有任何测试能发现**，所以才会长期存在。 |
| **文件** | 新建 `test-layer-frame.cjs`、`test-layer-thumb.cjs`、`scripts/layer-thumb-regression.mjs`；改 `test-layer-entry.cjs`（V-1..V-6） |
| **步骤** | 1. `test-layer-frame.cjs`：T-1 ~ T-7（04 分册 §2）<br>2. `test-layer-thumb.cjs`：U-1 ~ U-6（04 分册 §3）<br>3. `test-layer-entry.cjs` 追加 V-1 ~ V-6（04 分册 §4）<br>4. `scripts/layer-thumb-regression.mjs`：S-1 ~ S-7（04 分册 §5） |
| **验收** | ① 所有新测试在 P0-1/P0-4 的**错误实现**上必须 FAIL（做一次反向验证）<br>② 在正确实现上全绿<br>③ `test-layer-entry.cjs` ≥ 53 + 6 条 |
| **测试** | 自测 |
| **风险** | Q2（headless 不可用）→ 退化为 `--manual` 模式 + 附录 A |

---

## 任务卡依赖图

```
P0-1 ──┬── P0-2 ── P0-3 ──┐
       │                  ├── P0-6 ── P0-7(收口) ── G4
       └── P0-4 ── P0-5 ──┘
P0-7(测试先行) ── 与 P0-1 / P0-4 并行
```

---

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-01 | 初稿 |
