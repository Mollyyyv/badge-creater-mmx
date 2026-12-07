# 00 · 总册：文本层越界裁切 · 缩略图全部退化

> 本目录是本次修复**唯一真源**。标签：**【事实】** 源码/实测证实　**【决策】** 已锁定　**【建议】** 可推翻　**【待确认】** 未拍板。
> 基线：`2026-12-07 21:47` 工作区（上一轮 P0 实施后）。版本 v1.0。

---

## 0. 一页结论

**现象**（用户实测截图三张）：
1. 文本层被**底座边界裁掉**——文字画在底座外时整段消失（图 3：弧排标题只剩底座内的部分）。
2. **所有**图层缩略图退化为占位方块，控制台刷屏（图 3：`group` / `pattern-item` / `text` 全部报"退化为占位"）。
   连带图 1 出现一次异常帧：画布渲染成金色同心环（`isolateLayer` 反复切换可见性的中间态被拍了下来）。

**根因（两条，互不相关）**

| # | 根因 | 证据 |
|---|---|---|
| R1 | **文本片元在 `badgeUv` 越出 `[0,1]` 时直接 `discard`**，而 `badgeUv` 是**画布坐标**。文本层本应"在整个画布内完整渲染、不受底座裁切"，但当前实现把"画布边界"和"底座边界"都当成了硬边界，且底座开启时取景会放大到容纳底板，导致文本一旦位于底座外侧就整段被丢弃 | `index.html:847-849` |
| R2 | **缩略图与帧末快照互相踩踏**：`renderNow({buildThumbs:true})` 在**同一个同步循环**里依次对每张卡片调 `frameDataUrl` → `renderLayerToCanvas` → `isolateLayer()`（关掉其它 sprite）→ `extractToCanvas()`（触发一次渲染）→ `restore()`。而我在 `tick()` 末尾加的 `takeSnapshot()` 与 `dirty` 判定、以及 `extractToCanvas` 里的 `app.renderer.render(app.stage)` **交错执行**，隔离态的中间帧被读走 → `isBlankCanvas` 判定全透明 → 全部画占位 | `js/renderer.js:844-917`、`js/renderer.js:940-963`、`js/layer-stack.js:685-693` |

**目标一句话**：文本层只受**画布**约束、不受底板约束；缩略图生成与帧渲染严格串行，任何一张都不得因竞争退化为占位。

**落地**：2 个缺陷 + 3 个配套加固，约 1.5 人日。

---

## 1. 目标 / 非目标 / 成功标准

### 1.1 目标

| 编号 | 目标 | 用户可见结果 |
|---|---|---|
| G1 | 文本层不受底座裁切 | 底座开启时，弧排标题可完整绕到底座外侧，不被切掉 |
| G2 | 文本层不受画布裁切以外的任何限制 | 文本完整可见于画布任一位置（画布本身之外仍不可见——那是屏幕边界） |
| G3 | 缩略图不再退化为占位 | 图层/图案/文本卡片都显示真实缩略图 |
| G4 | 缩略图生成期不出现画布异常帧 | 不再出现金色同心环、图层闪烁 |
| G5 | 以上两条都有回归测试锁死 | 改坏了 CI 立刻红 |

### 1.2 非目标

- **不做** 文本层的深度（z）/ 遮挡顺序重构。
- **不做** 缩略图异步化（Worker / OffscreenCanvas）——本轮只修正确性。
- **不做** 改变"画布之外不可见"的既有语义（那是屏幕边界，不是裁切策略）。
- **不做** 底座 `clipMode` 三档的语义变更。

### 1.3 成功标准（可测）

| 编号 | 标准 | 测法 |
|---|---|---|
| S1 | 文本片元**不采样**任何底座纹理，也**不参与** `sharedClipDist` | 静态断言：文本片元段内无 `uBaseSdfTex` / `uBaseInnerTex` / `sharedClipDist` / `uClipMode` |
| S2 | 文本片元的丢弃条件只允许「画布外」与「无文字」两类 | 静态断言：`gl_FragColor = vec4(0.0)` 的出现次数与位置符合白名单 |
| S3 | `isolateLayer` 期间 `takeSnapshot` 必须跳过 | 动态断言：`isolating>0` 时 `lastFrameCanvas()` 返回 `null` |
| S4 | `renderNow({buildThumbs:true})` 期间 tick 不得拍快照、不得重绘 | 动态断言：一次 build 窗口内 `takeSnapshot` 调用数 = 0 |
| S5 | 缩略图生成失败时必须能在控制台定位到原因（已有 `noteFail`），且**同一签名不重复失败刷屏** | 动态断言：同一 `kind+sig` 100ms 内只 warn 1 次 |
| S6 | 全量测试通过 | `node test*.cjs` 全绿 |

---

## 2. 总体架构

### 2.1 R1：文本层裁切口径

```
                 ┌── 图案 Pass ──┐   ┌── 底板 Pass ──┐   ┌── 文本 Pass ──┐
裁切来源          │ sharedClipDist │   │ 自身轮廓       │   │  （无）        │
                  │  ├ 底座外侧    │   │                │   │                │
                  │  ├ 边框里侧    │   │                │   │                │
                  │  └ 不裁切      │   │                │   │                │
画布边界          │ discard        │   │ discard        │   │ discard        │
```

**【决策】D1：文本层不参与任何底板裁切。**
- 理由：产品需求明确"文本层显示不受限制，不受底座裁切影响"；且底板是装饰层，文本是内容层，让装饰层裁内容层在语义上就是错的。
- 实现：文本片元**本来**就没有裁切代码（已核实 `grep uBaseSdfTex` 在 755–895 段内无命中），所以 R1 的真正问题是**画布边界判定与取景的耦合**：底座开启时 `renderer.fit()` 会把相机缩放到"能容纳整个底板"，此时文本若在底板外，其 `badgeUv` 会越出 `[0,1]` —— 被 847 行的画布判定丢弃。

**【决策】D2：文本 atlas 域从「画布 0..1」扩展为「画布 0..1 ∪ 文本实际包围盒」，但**不**改变纹理域**。
- 更准确地说：纹理域仍是 `[0,1]`（WebGL 纹理坐标），真正的修法是**让取景把文本包围盒一起纳入**，使文本不越界。文档已有的 `layerExtentFrom(sel)` 支持 `text` 参与取景（`main.js:2788`），当前 `renderer.fit()` 只用了图案 + 底板。
- 因此 D2 = **取景纳入文本**，而不是扩域。理由：扩域会让 atlas 分辨率被稀释（同样的 res 覆盖更大范围 → 字形变糊），而纳入取景只需让相机多包一点，字形密度不变。

**【决策】D3：当文本包围盒显著大于图案+底板时，允许相机缩小以容纳它；下限钳制到 `minFitScale`（0.2），避免为了一个跑到天边的框把徽章缩成一个点。**

### 2.2 R2：缩略图与帧渲染串行化

```
现状（错误）：
  flushThumbs → renderNow(build)
      for 每张卡:
        frameDataUrl → renderLayerToCanvas
            isolateLayer()      ← 改 sprite.visible
            extractToCanvas()   ← app.renderer.render(stage)  ★渲染
            restore()
        isBlankCanvas()         ← 读回像素
  tick() → takeSnapshot()       ← 与上面同一帧内交错，读到隔离态

目标：
  beginThumbBatch()   ← 进入"缩略图批处理"窗口
    for 每张卡:
      frameDataUrl → renderLayerToCanvas（isolate + extract + restore）
  endThumbBatch()     ← 退出窗口
  tick()             ← 窗口内 takeSnapshot 直接 return，不拍
```

**【决策】D4：用「缩略图批处理窗口」而不是"每张隔离前后各拍一次"。**
- 理由：批量窗口是一次开关，比在每张图前后插入帧同步便宜得多；且 `isolateLayer` 本身已经保证 restore 后补一帧（`renderer.js:915`），窗口只需保证**窗口期间 tick 不拍快照、不额外渲染**。

**【决策】D5：`extractToCanvas` 里那次 `app.renderer.render(app.stage)` 保留。**
- 理由：`extract.canvas()` 依赖一次真实渲染才有内容；删掉会让缩略图全黑。真正要防的是"它与 tick 抢帧"，由 D4 的窗口解决。

---

## 3. 数据契约

### 3.1 `LayerExtentSelection`（取景选择，已有，扩展语义）

```ts
interface LayerExtentSelection {
  patterns: boolean;   // 图案参与取景
  base: boolean;       // 底板参与取景
  text: boolean;       // 文本参与取景（新增：fit 时置 true）
}
```

| 字段 | 约束 | 失败处理 |
|---|---|---|
| `text` | 为 true 时，`textExtentOf(st)` 返回的并集必须并入最终 extent | 返回全零/NaN → 忽略该项（回落到图案+底板） |
| 最终 extent | `w>0 && h>0 && isFinite` | 非法 → 回落 `[0,0,1,1]` |

### 3.2 `ThumbBatchWindow`

```ts
interface ThumbBatchWindow {
  begin(): void;   // 计数 +1；首次进入时置 snapshot=null
  end(): void;     // 计数 -1；归零时恢复快照
  get active(): boolean;
}
```

| 约束 | 失败处理 |
|---|---|
| `begin/end` 必须成对（`finally` 保证） | 计数泄漏 → 2s 看门狗归零并 warn |
| `active` 期间 `takeSnapshot()` 直接 return | — |

### 3.3 `ThumbFailRecord`（防刷屏）

```ts
interface ThumbFailRecord {
  key: string;      // kind + '|' + sig
  at: number;       // ms
  reason: string;
}
```

| 约束 | 失败处理 |
|---|---|
| 同一 key 在 `FAIL_LOG_INTERVAL_MS`（200ms）内只 warn 一次 | 超出则不打印但仍计数 |

---

## 4. 关键管线

### 4.1 取景管线（R1）

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
|---|---|---|---|
| 1 | `renderer.fit()` 计算 extent | 调用 `extentProvider()`（main 注入），选择 `{patterns:true, base:baseOn, text:true}` | provider 抛错 → 回落 `[0,0,1,1]` |
| 2 | 并入文本包围盒 | `textExtentOf(st)` 已是现有实现（`layer-frame.js:138`） | 空文本框不参与（`boxHasContent`） |
| 3 | 钳制缩放 | `scale = max(scale, MIN_FIT_SCALE)` | — |

### 4.2 缩略图管线（R2）

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
|---|---|---|---|
| 1 | `flushThumbs` 进入 | `renderer.beginThumbBatch()` | — |
| 2 | `renderNow({buildThumbs:true})` | 逐卡 `frameDataUrl` | 单卡失败 → 占位（现状） |
| 3 | `finally` 退出 | `renderer.endThumbBatch()` | 计数归零 |
| 4 | 退出后补一帧 | `invalidateRender()` | — |

---

## 5. 逐项落地

### P1 · 文本层不受底座裁切（R1）

- **目标**：G1/G2。
- **根因**：
  - `index.html:847-849` 文本片元在 `badgeUv` 越界时丢弃；
  - 底座开启时 `renderer.fit()` 只按"图案 ∪ 底板"取景，文本越出该范围即越界；
  - 文档（`README.md` 文本图层段）声称"文本在整个画布（徽章基准域 0..1）内完整渲染，只受裁切基准这一道边界约束"——**与实现不符**：实现里文本根本不读裁切基准，却受画布边界限制。
- **改动**：
  1. `renderer.fit()` 的取景选择加入 `text: true`（经 `extentProvider`）；
  2. `main.layerExtentFrom` 已有 text 分支，确认被 `fit` 调用；
  3. **不改**文本片元的画布判定（画布外确实看不见，属屏幕边界）；
  4. 同步修正帮助文案与 README，使"只受画布约束、不受底座约束"成为可验收的口径。
- **验收**：S1/S2 + `test-text-clip-independence.cjs`。

### P2 · 缩略图不退化（R2）

- **目标**：G3/G4。
- **根因**：见 §0 R2，`takeSnapshot` 与 `isolateLayer` 竞争。
- **改动**：
  1. `renderer.js` 新增 `beginThumbBatch/endThumbBatch`（已有雏形 `beginThumbBatch`，需补"窗口内 tick 不拍快照"）；
  2. `takeSnapshot()` 首行判 `thumbBusy() || isolating > 0` 直接 return（现状 tick 里判断了，但 `flushNow` 路径没判断）；
  3. `layer-stack.flushThumbs` 用 `try/finally` 包住 `renderNow`；
  4. `noteFail` 加 key 去重（200ms）。
- **验收**：S3/S4/S5 + `test-thumb-no-degrade.cjs`。

### P3 · 防刷屏与可观测

- **目标**：G3 的辅助。
- **改动**：`noteFail` 去重；`perf.bump('thumbFail')` 已有；HUD 显示失败数。
- **验收**：同一失败 100ms 内只 warn 1 次。

---

## 6. 测试矩阵

| 类型 | 覆盖 | 工具 | 通过标准 | 频率 |
|---|---|---|---|---|
| 静态 | 文本片元无底座裁切 | `test-text-clip-independence.cjs` | 段内 `uBaseSdfTex/uBaseInnerTex/sharedClipDist/uClipMode` 命中数 = 0 | 每次提交 |
| 静态 | 文本片元 discard 白名单 | 同上 | 只有「无文字」「画布外」两处 | 每次提交 |
| 动态 | 文本参与取景 | 同上 | `layerExtentFrom({patterns:true,base:true,text:true})` 包含文本包围盒 | 每次提交 |
| 动态 | 批处理窗口内不拍快照 | `test-thumb-no-degrade.cjs` | `beginThumbBatch()` 后 `lastFrameCanvas()` = null | 每次提交 |
| 动态 | `isolateLayer` 期间快照作废 | 同上 | — | 每次提交 |
| 动态 | 失败去重 | 同上 | 200ms 内 warn ≤1 | 每次提交 |
| 回归 | 既有 102 个测试 | `node test*.cjs` | 全绿 | 每次提交 |

---

## 7. 性能预算

| 指标 | 目标 | 判定 |
|---|---|---|
| 一轮缩略图批处理总耗时（5 张卡） | ≤ 120ms | > 240ms 失败 |
| 批处理窗口内 tick 额外渲染次数 | 0 | > 0 失败 |
| 文本参与取景后的 `fit` 耗时 | ≤ 2ms | > 8ms 失败 |

---

## 8. 风险登记册

| 编号 | 风险 | 概率 | 影响 | 分 | 触发信号 | 缓解 | 兜底 | Owner |
|---|---|---|---|---|---|---|---|---|
| R1 | 文本包围盒极大（跑到画布外很远）时相机缩得太小，徽章变成小点 | 中(3) | 中(3) | 9 | 徽章在画布上明显变小 | `MIN_FIT_SCALE=0.2` 钳制 + 「定位到文字」胶囊 | 提供开关 `state.textFitExtent`（已存在）关闭 | 渲染 |
| R2 | 批处理窗口与用户交互（拖拽）重入 | 中(3) | 中(3) | 9 | 拖拽中缩略图刷新 | 窗口只在 `!scheduler.busy` 时进入 | `finally` 保证退出 | 架构 |
| R3 | 修好 R1 后文本变大/位移，视觉与旧快照不一致 | 中(3) | 低(2) | 6 | 旧快照恢复后文本位置变化 | 快照只存参数，取景实时算 → 无迁移问题 | — | 全栈 |
| R4 | `extractToCanvas` 与快照仍存在边缘竞争 | 低(2) | 高(4) | 8 | 偶发占位 | 窗口 + `isolating` 双保险 | `useSnapshot=false` 回滚开关 | 渲染 |

---

## 9. DoD 与阶段门

通用 DoD：可复现（命令/截图）、有测试、无死代码、文档同步（README + help-content）、无新增空 catch。

| 门 | 必须通过 | 阻断条件 |
|---|---|---|
| G-A | S1–S5 + 既有 102 测试全绿 | 任一红 |
| G-B | 演示：底座开启 + 弧排标题跨越底座外侧仍完整可见 | 文本被切 |

---

## 10. 演示脚本

| 时间 | 动作 | 预期 | 兜底 |
|---|---|---|---|
| 0:00 | 打开页面，导入彩色 SVG（猫头鹰），启用底座 | 底板出现，图案在内 | — |
| 0:20 | 加文本层，套「主标题弧排」，把弧拉开到超出底板 | **文字完整可见，不被底板切断** | 检查控制台无 `[缩略图]` 警告 |
| 0:50 | 看左侧图层列表 | 整体/图案/底板/文本**都有缩略图** | 若占位，看 `Badge.layerThumb.lastFail` |
| 1:10 | 拖动文本框 3 秒 | 不卡、不闪、无同心环 | `?perf=1` 看计数 |
| 1:30 | `node test*.cjs` | 全绿 | 列出红项 |

---

## 11. 交付物清单

| 交付物 | 路径 | Owner | 验收 |
|---|---|---|---|
| 取景纳入文本 | `js/renderer.js`（fit）、`js/main.js`（extentProvider） | 渲染 | S1/S2 |
| 文本片元口径确认 | `index.html`（文本段不改，加注释） | 渲染 | S1/S2 |
| 缩略图批处理窗口 | `js/renderer.js`、`js/layer-stack.js` | 渲染 | S3/S4 |
| 失败去重 | `js/layer-thumb.js` | 渲染 | S5 |
| 回归测试 ×2 | `test-text-clip-independence.cjs`、`test-thumb-no-degrade.cjs` | QA | 全绿 |
| 文案修正 | `README.md`、`js/help-content.js` | 文档 | 与实现一致 |

---

## 12. 待确认

| # | 项 | 默认 |
|---|---|---|
| Q1 | 文本跑得极远时是否允许相机无限缩小 | 默认**钳制** `MIN_FIT_SCALE=0.2` |
| Q2 | 是否给文本层单独的「不参与取景」开关 | 默认**不加**（`state.textFitExtent` 已存在） |
| Q3 | 缩略图失败是否在 HUD 常驻显示 | 默认**只在 `?perf=1` 下显示** |

---

## 13. 变更记录

| 版本 | 日期 | 变更 |
|---|---|---|
| v1.0 | 2026-12-07 | 首版：R1/R2 根因、D1–D5 决策、S1–S6 验收 |
