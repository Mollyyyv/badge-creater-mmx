# 自动配色后手工改色（图案层填色续写）· 完整解决方案（总册）

> 版本：v1.0（2026-12-02）
> 需求来源：用户 2026-12-02 原话 —— **「完善图案层的填色功能：选择自动填色后的图案还要能够继续手工填色进行区域颜色的修改」**
> 决策基线（本方案据源码与服务既有约定锁定，逐条见 2.2 决策表）：
> ① **自动配色结果之后必须能手工逐区域改写**（不必先「取消自动配色」、不必从头填一遍）；
> ② **手工改写一条即改写一次**（1 次指针操作 = 1 条 Ctrl+Z），不再和「自动配色」这一步合并；
> ③ **自动配色标记保留**（改完仍显示「已应用：敦煌（均衡）」，另标「手工改 N 处」），因此**另加**「重新套用」与「全部还原为自动配色」两个动作；
> ④ 若旧有的 `auto.sig` 不匹配，手工改写照常可用（这是当前唯一完全走不通的场景，必须修）；
> ⑤ **吸管双入口**（用户 2026-12-02 追加拍板）：**右键快捷使用** + **填色卡上的工具按钮**（「吸管」按钮），两者等价。因此 `fill.tool` 从二态 `'off' | 'fill'` 扩为三态 `'off' | 'fill' | 'eyedropper'`。
> 适用仓库：`C:\Users\mumuxi\Desktop\徽章生成器-伪3D`（原生 HTML/CSS/JS + PixiJS v7 WebGL + 纯 Node 后端）
> 文档关系：本册是**唯一真源**；`01`–`03` 分册只补细节不改语义，冲突以本册第 3 章为准。
> 上游方案：`plan/2026-12-01_单图案填色与自动配色方案/`（下文简称**一期**）。一期已上线，本方案在其契约上**增量**，不推翻任何一期字段。

---

## 文档地图

| 文件 | 内容 | 读者 |
| --- | --- | --- |
| [`00-master.md`](00-master.md) | 总册：决策、架构、数据契约、逐项落地、测试/性能/风险/DoD/演示 | 全员，先读 |
| [`01-model-history.md`](01-model-history.md) | 模型与历史：`auto.baseEdit` 基准语义、7 个纯函数、撤销粒度（`js/history.js` 实测）、`fill.history` 数据化、快照/迁移 | 模型 |
| [`02-hit-and-pick.md`](02-hit-and-pick.md) | 命中与拾取：`pickFillTarget` 抽取、4 个失败码、`onHover` 两分支、**吸管双入口（右键 + 工具按钮）**、三态 `fill.tool`、光标 | 交互/渲染 |
| [`03-ui-and-feedback.md`](03-ui-and-feedback.md) | 面板与反馈：`fill-status` 三段式、三枚新按钮（含吸管）、`sig` 失配降级、help 与 README 全文、`test-fill-migration.cjs` 改写 | 交互/QA |
| [`p0-task-cards.md`](p0-task-cards.md) | 首批可开工任务卡（根因/文件/步骤/验收/测试/并行） | 开发/QA |
| [`roles.md`](roles.md) | 角色边界、冻结接口、评审门、交接清单、并行依赖 | 全员，开工前读 |

**执行顺序**：`P0（契约与纯函数）→ P1（手工改写主链路）→ P2（反馈与收口）→ P3（闭环：测试/文档/help）`。每阶段结束用第 9 章阶段门验收，未通过不进入下一阶段。

**关键约定（唯一真源）**

1. **手工改写唯一入口** = `NS.handlers.onFillPickAt(p, opts)`；现有 `onFillPick(p)` 保留为 `onFillPickAt(p, {})` 的薄封装（旧调用点与旧测试不受影响）。任何地方不得再自行「取点 → 算 id → 写 fills」。
2. **取点唯一实现** = `pickFillTarget(clientX, clientY)` → `{ item, id, uv } | { error }`。画布左键填色与右键吸管**共用**它。
3. **自动配色真值唯一来源** = `item.fill.auto`；**基准值** `item.fill.auto.baseEdit`（一期旧档 `null` = 以当前 `fills` 为基准）。任何写 `baseEdit` 的地方必须同时保证 `sig` 仍然匹配。
4. **撤销粒度唯一口径** = 「1 次指针操作 = 1 条历史」：手工填色 `withHistory('填色 · 区域 ' + id, fn, { merge: true })`。
   【事实】`js/history.js:56` 的合并判据是 `top.label === label && now - top.t < 600`——**只看标签与该条历史的写入时间**，没有「合并键」参数。因此：**不同区域必须不同标签**（`'填色 · 区域 3'` vs `'填色 · 区域 4'`）才能各自成条；**同一区域 600ms 内的连点**会合并成一条（这是期望行为：双击误触只产生 1 条）。实测：同标签连点 3 个不同区域 → 栈长 1（错误）；不同标签 → 栈长 3（正确）。
5. **面板回填唯一入口** = `NS.ui.updateFill()`：`fill-status` / `fill-hint` / 自动配色区 / 统计行的所有文字都在它内部拼装，禁止在别的函数里直接 `textContent =` 状态行。
6. **吸管动作唯一实现** = `sampleFillColor(t, id)`（内部函数）：`onCanvasContextMenu`（右键）与 `onCanvasPick` 的吸管分支（左键）**都只调它**；它只写 `fill.color` 与 `patternPanel.itemColor[id]`，**永不**写 `fills`/`history`。
7. **不做**：整片拖拽刷色、图层级「分色板」编辑器、改「相邻不同色」算法、色相/明度偏移滑杆、把手工色并入下一次自动配色（逐条理由见 1.2）。

---

## 0. 一页结论

- **现状本质一句话**：`onFillPick` **其实已经能**在自动配色之后改写单个区域——但整条链路上有 **5 处断点**让它「看起来不能」或「改完就丢」：① `sig` 不匹配时 `updateAutoColor` 把「亮度走向」按钮全部 `disabled`、状态行只显示「自动配色需重新套用」，用户以为填色也一起失效（`js/ui.js:1240-1277`）；② 手工改写**静默**把 `auto` 置 `null`（`js/main.js:3546`），面板上「已应用：敦煌」整行消失，用户以为配色被撤销了；③ 手工填色**不进撤销栈**（`js/main.js:3547-3548` 只 push 进 `fill.history`），第 2 次点错就只能「清空全部填色」重来；④ 填色模式下**没有任何区域高亮**（`syncUniforms` 只在 `regionPickMode` 下写 `uHoverId`，而切到填色页签时 `regionPickMode` 被强制为 `false`，`js/main.js:3736`），用户只能盲点，点偏了不知道该点哪里；⑤ 面板**没有吸管**：想「把某块改成旁边那块的颜色」要手动记色值——而区域检查器里的「颜色」（`colorOverride`）是**另一套**数据（`js/main.js:2701-2711`），改了不长在填色上，属误用陷阱。
- **目标一句话**：把「自动配色 → 逐块微调」做成一条能来回走的路：改写**立刻生效且有高亮反馈**、**每一步可 Ctrl+Z**、**自动配色标记保留并可一键还原/重算**、**吸管一键取邻近色**、**未套用自动配色时也能直接手填**。
- **落地顺序与人日**：P0 契约与纯函数 **1.0** → P1 手工改写主链路 **1.5** → P2 反馈与收口 **1.5**（吸管双入口 + 三态工具判断改造 +0.5）→ P3 闭环 **1.0**，合计 **5.0 人日**。
- **最大风险**：`test-fill-migration.cjs:74-76` 用**源码级正则**断言 `onFillPick` 的方法体形状（`const t = editFillTarget();`、不含 `topPatternAt(`）。P0 把取点抽成 `pickFillTarget()` 后这条断言**一定会红**——这是**预期内**的测试改写（改为行为断言），不是回归（见 R2 与 03 册 §7）。

---

## 1. 目标、非目标与成功标准

### 1.1 目标

| # | 目标 | 用户可见结果 | 来源 |
| --- | --- | --- | --- |
| G1 | 自动配色后**直接**手工改写 | 点「一键自动配色·敦煌」→ 不点任何「取消」，直接点某块 → 该块立刻变新色，其余块**逐字节不变** | 需求原话 |
| G2 | 手写**逐次可撤销** | 连续点错 3 块 → `Ctrl+Z` 三次依次回到前一步；第 4 次回到自动配色刚完成时的样子 | 需求原话（"修改"隐含可回退） |
| G3 | 自动配色标记**不消失** | 改完 2 块后，面板仍显示「已应用：敦煌（均衡）· 手工改 2 处」，配色方案卡仍高亮 | 决策 ③ |
| G4 | **一键还原 / 重算** | 「全部还原为自动配色」→ 2 块手工色回到敦煌配色；「重新套用」→ 换配色参数后也能一键重铺 | 决策 ③ |
| G5 | **改时有高亮** | 填色模式开启后，鼠标悬停的区域出现橙色描边（与区域检查器同一视觉），点击即填 | 断点 ④ |
| G6 | **吸管取色（双入口）** | ① 填色工具开启时**右键**画布任一区域；② 点填色卡上的**「吸管」按钮**后**左键**点任一区域——两条路径都让该区域颜色成为当前填色色，**都不写入任何区域** | 断点 ⑤ + ⑤ 追加 |
| G7 | **未套用时也能手填** | 载入一个从未自动配色的图案，切到「填色」页签，左键直接点 → 上色（当前已可用，本方案加回归断言锁住） | 断点 ① |
| G8 | **sig 失效不阻塞手填** | 换过图案区域 / 载入旧档导致 `sig` 不匹配时，左键手填照常；状态行提示「自动配色需重新套用」，但**不**影响填色按钮 | 断点 ① |
| G9 | 零回归 | 既有 `test-*.cjs` 全绿（仅 1 个按 03 册 §7 改写为行为断言）；导出与预览一致（SSIM ≥ 0.99） | 总要求 |

### 1.2 非目标

- **不做** 整片拖拽刷色 / 油漆桶填充整片连通区以外的「笔刷」。理由：需求原话是"区域颜色的修改"，逐区域点选已是正确粒度；拖拽刷色要改 `pointermove` 的分流与历史合并策略（当前 `pointermove` 只做图层拖拽与 hover），引入新的手势竞态，收益低于风险。
- **不做** 图层级「分色板」（把所有同色块列成一个可批量改的色板）。理由：需要新建一层"颜色 → 区域集合"的派生索引与第二个编辑面板，属产品决策，不在本条需求内。
- **不做** 修改 `js/colorize.js` 的「相邻不同色」算法、不改 `colorizeSignature` 的 `c3` 版本号。理由：算法与配色观感已在 20 套方案评审中拍板（`test-auto-color.cjs` 锁定 `conflicts`/`pairs` 数值）；本方案只动"结果之后的作者性编辑"。
- **不做** 色相 / 明度偏移滑杆（把手工色按 HSL 微调后再写入）。理由：会与「亮度走向」V0/V1/V2 的语义重叠，且用户可以直接用吸管 + 色块选色。
- **不做** 把手工色并入下一次自动配色的"保色区域"。理由：需要"锁定色"的第三态字段（`locked: true`）与一整套 UI，属独立产品项；本方案用「重新套用（覆盖手工）」+「撤销」覆盖同一场景。
- **不做** 改动 `item.regionGraph.regions[].colorOverride`（区域检查器那套「颜色」）。理由：该字段走 `uColorTex` 覆盖材质基色，与填色贴图 `paint` 是两条独立渲染通路（`regionize.js:369-384` 与 `region-fill.js:163-219`），合并属另一次契约变更。本方案只负责在 UI 上**说清楚两者的区别**，并在 03 册给出交叉提示文案。
- **不做** 新增持久化键或 schema 版本号。理由：新增字段全部是 `item.fill` 下的可选键，旧档缺省即回落（3.4）。

### 1.3 成功标准

**基准样例**：`node server/server.js` 起后端，打开页面，点「素材」载入 `honor` 类第 1 个图案（A，居中，底板保持默认圆形）；打开 A 的「图案 · 1」参数浮窗 →「填色」页签。

| 编号 | 验收口径 | 通过标准（数字 / 精确取值） |
| --- | --- | --- |
| S1 | 自动配色后手填不改邻块 | 点方案卡「敦煌」→ 记录 `fills` 快照 `F0`（键值全等）→ 左键点区域 `id=k`（`F0[k] = c0`）写下颜色 `h`（`h ≠ c0`）→ `fillCount(fills) === fillCount(F0)`，且对所有 `id ≠ k` 有 `fills[id] === F0[id]`（逐键比较），`fills[k] === h.toLowerCase()` |
| S2 | 手填后标记保留 | 同 S1 之后：`fill.auto !== null`，`fill.auto.schemeId === 'dunhuang'`，`fill.auto.sig === NS.colorize.colorizeSignature({svgSig, count, schemeId, seed})`（sig 仍匹配），`fill.auto.baseEdit[k] === h.toLowerCase()` |
| S3 | 逐次撤销 | 同 S1 再点另外 2 块（共 3 次，间隔 > 600ms）→ 全局 `history.size()` +3（`NS.getState` 旁可读 `history` 的 `_stacks()`，见 01 册 §5）；`Ctrl+Z` ×1 → 第 3 块回到配色值（前 2 块仍为手填色）；`Ctrl+Z` ×2 → `fills` 与 `F0` 逐键全等且「手工改」链消失（`auto` 仍非 null）；再 `Ctrl+Z` ×1 → `fills` 键数 0、`auto === null`（回到配色前） |
| S4 | 全部还原 | 3 次手填后点「全部还原为自动配色」→ `fills` 与 `F0` 逐键全等、`auto.baseEdit === null`；`Ctrl+Z` 一次 → 3 块手填色全部回来 |
| S5 | 重新套用 | 3 次手填后点「重新套用」→ `fillCount === region.count`、`auto.baseEdit === null`、`fills` 与「清空后重跑同方案」的结果逐键全等；`Ctrl+Z` 一次 → 手填色回来 |
| S6 | 悬停高亮 | 填色工具开启、`state.regionPickMode === false` 时把鼠标移到某区域内部并停顿 16ms → 该图案 `selection.hover === id`，且 `uHoverId === id`（`NS.renderer.patternSlots[i].filter.uniforms.uHoverId`）；移出图案 → `hover === 0` |
| S7 | 吸管·右键快捷 | 填色工具（`tool === 'fill'`）开启时，在区域 `id=k` 上 `contextmenu` → `fill.color === fills[k]`（该块未填时取 `auto.baseEdit[k]`）；`fills` **逐键不变**、`fill.history` 长度不变、`history` 栈深度不变；当前色输入框同步；`fill.tool` 仍为 `'fill'`、光标仍为十字 |
| S8 | sig 不匹配不阻塞 | 人为把 `fill.auto.sig` 改成 `'c3:x'` → 左键点空白区域仍然写入 `fills`（`fillCount` +1）；填色工具按钮 `disabled === false`；状态行含「需重新套用」且不含「无法填色」 |
| S7b | 吸管·工具按钮 | 点「吸管」按钮 → `fill.tool === 'eyedropper'`、按钮带 `primary`、「填色」按钮不带；左键点区域 `id=k` → `fill.color === fills[k]`、`fills` 逐键不变、`tool` **仍为** `'eyedropper'`（可连续取色）；点区域外 → toast「这里不在当前图案上」且**不**退出工具；再点「吸管」按钮 → `tool === 'off'`、右键恢复浏览器菜单 |
| S9 | 无自动配色时手填 | 新载入图案（`auto === null`）→ 左键点 3 块 → `fillCount === 3`、`auto === null`、`autoBaseEntered` 提示出现一次 |
| S10 | 越界取点不崩 | 在图案**外**（画布空白处）左键点 → `fills` 不变、toast「该位置不是封闭区域」、console 0 error；右键点图案外 → 无写入、无异常 |
| S11 | 导出一致 | 基准样例「自动配色 + 3 块手填」导出 PNG 与预览同构图 SSIM ≥ 0.99；导出图**不含**选中/悬浮橙色描边（导出时 `uSelectedId = uHoverId = 0`，`js/exporter.js:467`） |
| S12 | 零回归 | 既有 `test-*.cjs` 全绿；`test-fill-migration.cjs` 按 03 册 §7 改写后全绿；新增 `test-fill-reedit.cjs` ≥ 30 条断言全绿 |

---

## 2. 总体架构

### 2.1 分层（ASCII）

```
┌─────────────────────────────────────────────────────────────────────────────┐
│ 交互层                                                                       │
│  js/renderer.js   按"填色启用"而非"区域拾取模式"切换 crosshair 光标          │
│                   （新增 setFillCursor(on)，与 setFillMode 解耦）            │
│  js/ui.js         updateFill()：状态行/提示/统计行/自动配色区统一拼装         │
│                   新增 #btn-auto-color-reapply、#btn-fill-reset-to-auto       │
│                   #fill-status 内嵌「手工改 N 处」可点 span                    │
│  index.html       三枚新按钮（重新套用/全部还原/吸管）+ #fill-status 内容由 JS 拼装 │
│  js/main.js       onHover：填色模式下也更新 selection.hover（抽 syncRegionHover）│
│                   onCanvasContext → 右键吸管（不写 fills）                     │
│  css/style.css    .fill-status-link（可点还原）、#fill-status 单行截断          │
└──────────┬──────────────────────────────────────────────────────────────────┘
           │ handlers（唯一写入口）
┌──────────▼──────────────────────────────────────────────────────────────────┐
│ 模型层 js/main.js                                                            │
│  pickFillTarget(x, y) → {item, id, uv} | {error}    ← 取点唯一实现            │
│  onFillPickAt(p, opts)  ← 手工改写唯一入口（批量 / 历史 / 悬浮刷新）          │
│  onFillRevertToAuto(itemId) / onAutoColorReapply(itemId)                       │
│  writeFillBase(item) / fillAutoUnknownKeys(item) / isAutoUnknownKey(item, id)  │
│  fill.history 条目 {id, prev, next, label, autoBefore}（一期 {id, prev} 兼容） │
└──────────┬──────────────────────────────────────────────────────────────────┘
           │ 派生 + 上传
┌──────────▼──────────────────────────────────────────────────────────────────┐
│ 渲染层（不改算法，只改取数与回填）                                             │
│  js/region-fill.js     rasterizePaint 不变（fills 仍是唯一颜色来源）           │
│  js/shader.js          uHoverId 由 item.selection 读；不需改 shader          │
│  js/exporter.js        paint 取 fills（不变）；导出时清空 hover（已有）       │
│  js/colorize.js        不改（重新套用 = 用 auto.schemeId/seed/variant 重跑）   │
└─────────────────────────────────────────────────────────────────────────────┘
```

### 2.2 关键设计决策

| 决策 | 选择 | 理由 |
| --- | --- | --- |
| D1 手工改写后 `auto` 的去留 | **保留 `auto`**（不置 `null`），另用 `auto.baseEdit` 记录"自动配色刚铺完的基准值" | 一期 D8 的「单值 `auto` + `sig`」不变；用户诉求是"能继续改"，不是"改完就不算自动配色了"。置 `null` 会让面板整行消失（断点 ②），用户以为配色丢了 |
| D2 手改区的识别方式 | **`auto.baseEdit` 与该区当前 `fills[id]` 比较**：不等即"手工改过"；`baseEdit === null` 时用 `fill.history` 里该区最后一条 `autoBefore: true` 条目兜底 | 需要一个可序列化、可跨撤销复原的「基准」；用历史栈兜底的是旧档（一期落盘无 `baseEdit`），保证旧快照也显示正确的「手工改 N 处」 |
| D3 保留 `auto` 后如何证明"还是自动配色" | `sig` **不因手改而失效**：`baseEdit` 记基准、`sig` 只随"派生参数（svgSig/count/schemeId/seed）"变化 | 一期语义是「sig 不匹配 = 需重新套用」。手改不改派生参数，所以 sig 必须继续匹配——否则改一块就退化成断点 ① 的失效态 |
| D4 撤销粒度 | 手工填色改为 `withHistory('填色 · 区域 k', fn, { merge: true })`——**标签里带区域 id**，不同区域天然不合并；`fill.history` 继续保留（用于「填色·撤销」按钮的即时回退）但**不再是唯一撤销** | 一期 D9 把手工填色排除在历史之外，理由是"避免滑块噪声"；但填色是**离散动作**，每次点击就是一次可命名操作，排除它让用户无法回退（断点 ③）。【事实】`js/history.js:56` 合并只看 `label` + 600ms，`merge: true` 时**同标签**的连点必然并成 1 条（实测：同标签 3 次 → 1 条），所以标签必须逐区域唯一；这样双击误触同一块只会留 1 条，符合直觉 |
| D5 `fill.history` 条目的数据化 | 条目从 `{id, prev}` 扩展为 `{id, prev, next, label, autoBefore}`；`prev` 缺 `next` 的旧条目仍可 `pop` 回退 | 让「填色·撤销」能同步写成历史栈的一条（否则撤销后全局 Ctrl+Z 与局部撤销会互相覆盖）；`autoBefore` 让旧档可推断手改区 |
| D6 悬停高亮的门控 | 从 `state.regionPickMode` 改为 `state.regionPickMode \|\| fillToolActive(activePattern())`（`fillToolActive` = `tool ∈ {'fill','eyedropper'}`） | 工具模式下（**含吸管**）用户同样需要知道"这一下会改/吸哪块"；两者互斥进入（切页签写 `regionPickMode`，开工具写 `fill.tool`），门控取并集不会冲突 |
| D7 吸管双入口 | `fill.tool` 扩为三态 `'off' \| 'fill' \| 'eyedropper'`。**右键**：填色工具（`'fill'`）开启时可用，等效"临时吸管"，取完色工具仍是填色；**按钮**：点「吸管」进入 `'eyedropper'` 工具，左键点区域即取色，留在吸管态可连续取色，再次点按钮 / 按 Esc / 按 V / 切到填色按钮退出。两入口共用 `sampleFillColor()` | 用户追加拍板"既要右键快捷，也要工具按钮"。做成进工具的**模式**（而不是一次性动作）与绘画软件惯例一致，也便于连续取色；`fill.tool` 已有单一状态位，扩三态比新增 `state.eyedropper` 更省状态源。**必须**同时改造 12 处二元判断（见 §5.5 清单），否则 `tool !== 'off'` 会把吸管误判成填色 |
| D8 「重新套用」与「全部还原」分开 | **重新套用** = 重跑 `colorize()`（覆盖手改，1 条历史）；**全部还原** = 把 `fills` 改回 `baseEdit`（保留手改在历史里可再撤回），`baseEdit = null` | 两者都不需要新建算法："还原"只是数据回放，"套用"复用一期 `onAutoColor` 的既有逻辑（含 toast 与统计）。合并成一个按钮会让"想撤销手改"和"想换配色"抢同一个入口 |
| D9 `sync()` 收口悬浮与工具态 | `uploadPatternTextures` 末尾统一 `NS.renderer.setFillCursor(fillToolActive(item) && item === editFillTarget(), item.fill.tool)` | 一期里工具态与光标有 9 处手写 `setFillMode(false)`（`js/main.js:1126,1308,1386,1423,2632,2650,3106,3410,3834`），漏一处就出现"工具开着但光标是抓手"或反过来；收口到纹理上传点可保证任意写路径后一致 |
| D10 吸管不写 `fills`/`history` | `sampleFillColor` 只改 `fill.color` 与 `state.patternPanel.itemColor[id]`，不进历史、不改 `fills` | 与「选色块」完全同语义（`onFillColor` 也不进历史），用户心理模型一致：**选色不是编辑**。右键与工具按钮两条路径都必须遵守 |
| D11 越界/未命中统一文案 | `pickFillTarget` 返回 `{error}` 码（`no-target` / `no-region` / `outside-pattern` / `id0`），由 `toastFillPickError` 决定 toast 文案；吸管复用同一套（措辞微调） | 一期把三类失败都塞成同一句 `'该位置不是封闭区域…'`（`js/main.js:3532-3534`），点图案外也说"请点击线条围合的内部"，误导用户以为图案有问题 |
| D12 不改 `colorize.js` | 重新套用/还原都只读 `auto.{schemeId, seed, variant}` 后调用既有 `colorize()` | 算法与 20 套方案已由 `test-auto-color.cjs` 锁定；改算法会让所有已存快照的 `sig` 失效（一次载入全部显示"需重新套用"） |
| D13 吸管时的光标 | 吸管态用 `copy` 光标（不是十字），填色态仍是十字 | 两工具在同一张图上，光标是唯一"我现在是哪个工具"的即时反馈；`copy` 在 Windows 上稳定可用 |

### 2.3 运行时数据流

**链路 A：自动配色后手工改一块（本方案的主链路）**

1. `#fill` 页签里点方案卡「敦煌」→ ui `handlers.onAutoColor(null, 'dunhuang')` → main `onAutoColor` 走一期逻辑：`withHistory('自动配色 · 敦煌', …)` 写 `fills` + `auto = { schemeId, seed, variant, syncMat, sig, baseEdit: null }`。
2. 点「填色」按钮 → `onFillTool('fill')` → `t.fill.tool = 'fill'` → `NS.renderer.setFillMode(true)` → `updateFill()`。
3. 鼠标移到图案某区域 → renderer `pointermove` → `handlers.onHover(x, y)` → 因 `fillToolActive(activePattern())` 为真 → `pickFillTarget(x, y)` → `id` → `activePattern().selection.hover = id` → `sync()` → `syncUniforms` 写 `uHoverId = id`（`js/shader.js:334`）→ 画布出橙色描边。
4. 左键点同一处 → renderer `pointerdown` → `onPick` → `handlers.onCanvasPick(p)` → `fillTarget.fill.tool !== 'off'` 分支 → `onFillPickAt(p, {})`。
5. main：`pickFillTarget` 复算 id；`prev = fills[id]`；`ensureBaseEdit(t)`：若 `auto && auto.baseEdit == null` → `auto.baseEdit = { ...fills }`（此时 `fills` **尚未**被改，即配色刚铺完的原样），并补 `sig` 校验（不匹配则 `auto = null`）。
6. `h = fill.color`；`if (h === 'none')` → 若 `prev` 为空 toast 并返回；否则 `delete fills[id]`；`else` → `h === prev` 则返回，否则 `fills[id] = h`。
7. `fill.history.push({ id, prev, next: h, label: kindOf(id), autoBefore: isAutoBase(t, id) })`。
8. `withHistory('填色 · 区域 ' + id, () => { …步骤 4、6 的写入…; applyPaint(t); }, { merge: true })`。
9. `applyPaint` → `uploadPatternTextures` → `rasterizePaint(region, fills)` 重烘 paint 贴图 → `sync()` → 新色立刻出现在画布与缩略图。
10. `updateFill()`：状态行「可填区域 11 个 · 已填 11 个 · 自动配色：敦煌（均衡）· 手工改 1 处（点此还原该处）」，方案卡仍高亮（`sig` 匹配）。
11. `Ctrl+Z` → 历史快照恢复 `fills` + `auto`（含 `baseEdit`）→ `applyRegionTextures` + `applyPaint` → 面板回填。

**链路 B：右键吸管**

1. 填色模式下在某区域上右键 → renderer `contextmenu` → `handlers.onCanvasContextMenu(e)` → `onFillPickAt` 的旁路 `onFillEyeball(x, y)`（main 内部）→ `pickFillTarget` → `id`。
2. `fills[id]` 有值 → `onFillColor(fills[id])`（等价于点该色色块）；无值 → 取「该区域在自动配色中的基准色」`auto.baseEdit[id]`；仍无 → toast「该区域没有颜色可吸取」。
3. `fills` 与 `history` **均不变**；状态行不变；当前色输入框更新。

**链路 C：全部还原为自动配色**

1. 状态行里点「手工改 N 处」→ `handlers.onFillRevertToAuto(editPatternId)`。
2. main：`base = t.fill.auto.baseEdit || autoBaseFromHistory(t)`；`base` 为空 → toast 不写。
3. `withHistory('还原为自动配色', () => { t.fill.fills = { ...base }; t.fill.auto.baseEdit = null; applyPaint(t); })`（不 merge，一次到位）。
4. `updateFill()`：状态行回到「已应用：敦煌（均衡）」，「手工改」链消失，「全部还原」按钮置灰。

**链路 D：重新套用**

1. 点「重新套用」→ `handlers.onAutoColorReapply(id)` → main 读 `auto.{schemeId, seed, variant}` 调 `NS.colorize.colorize({... variant })`。
2. 成功 → `withHistory('重新套用自动配色', () => { fills = res.fills; auto = {...auto, variant: res.variant, sig: res.sig, baseEdit: null}; applyPaint(t); })`。
3. 失败（`res === null` / 抛错）→ toast「重新套用失败，请重试」，模型不变。

---

## 3. 数据契约（唯一真源）

### 3.1 接口（全量字段，★ = 本方案新增/变更）

```ts
/* ===== 图案项 fill（一期契约增量） ===== */
interface PatternFill {
  tool: 'off' | 'fill' | 'eyedropper';   // ★ 一期为 'off' | 'fill'，本方案扩三态（D7）
                                         //   'off'        = 工具关闭（左键命中图案 = 选中图案）
                                         //   'fill'       = 填色工具（左键 = 填色；右键 = 临时吸管）
                                         //   'eyedropper' = 吸管工具（左键 = 取色；右键 = 同样取色）
  color: string;                         // 已有：'#rrggbb' | 'none'
  fills: Record<string, string>;         // 已有：区域 id(1..N) → '#rrggbb'（唯一颜色来源）
  on: boolean;                           // 已有：派生（rasterizePaint 结果非空）
  history: FillHistoryEntry[];           // ★ 条目结构扩展（见下）

  auto: null | {                         // 已有：每个图案一套
    schemeId: string;                    //      ∈ NS.palettes.SCHEMES[].id
    seed: number;                        //      0..4294967295
    variant: 0 | 1 | 2;
    syncMat: boolean;
    sig: string;                         //      colorizeSignature 结果
    /* ★ 自动配色基准：自动配色（或最近一次重新套用）刚铺完时 fills 的逐键拷贝。
     *   null = 旧档未记录 / 已被「全部还原」清空；此时以历史栈或当前 fills 兜底（见 D2）。 */
    baseEdit: Record<string, string> | null;
  };

  _paintBuf: { pixels: Uint8Array; res: number } | null;  // 已有：计算缓存，不落盘
}

/* ★ 填色历史条目（一期只有 { id, prev }，此处为三点扩展） */
interface FillHistoryEntry {
  id: number;                 // 区域 id（1..region.count）
  prev: string | null;        // 写入前该区的颜色（null = 未填）
  next: string | 'none';      // ★ 写入后：'#rrggbb' 或 'none'（表示被删除/清空）
  label: string;              // ★ 人读标签：「填色 · 区域 3」
  autoBefore: boolean;        // ★ 本次写入前，该区是否仍等于自动配色基准（true = 改的是自动配色色）
}

/* ★ 取点结果（不落盘，进程内结构） */
type FillPick =
  | { item: PatternItem; id: number; uv: [number, number] }
  | { error: 'no-target' | 'no-region' | 'outside-pattern' | 'id0' };

/* ===== 面板派生展示（不落盘） ===== */
interface AutoEditView {
  edited: number[];     // 被手工改过的区域 id，升序；= { id | fills[id] ≠ base[id] }
  base: Record<string, string> | null;  // 当前生效的基准（null = 无法还原）
}
```

### 3.2 唯一编辑入口

| 语义 | 唯一入口（main.js） | 写哪些字段 |
| --- | --- | --- |
| 取点 | `pickFillTarget(clientX, clientY)`（内部） | **不写**；左键填色与右键吸管共用 |
| 手工填一块 / 批量 | `handlers.onFillPickAt(p, opts)`（新）；`onFillPick(p)` = `onFillPickAt(p, {})` | `fills`、`history`、`auto.baseEdit`（首次）、`auto`（仅 sig 失效时置 null） |
| 单色铺满（Shift+色块） | `handlers.onFillAllWithColor(hex)`（已有，改走 `ensureBaseEdit` + 新历史粒度） | 同上 |
| 填色·撤销 | `handlers.onFillUndo(itemId?)`（已有，改走 `withHistory`） | `fills`、`history` |
| 清空全部填色 | `handlers.onFillClear(itemId?)`（已有，改走 `withHistory`） | `fills`、`history`、`auto = null` |
| 全部还原为自动配色 | `handlers.onFillRevertToAuto(itemId)`（新） | `fills`（= base）、`auto.baseEdit = null` |
| 重新套用 | `handlers.onAutoColorReapply(itemId)`（新） | `fills`、`auto.{variant, sig, baseEdit}` |
| 自动配色（含换方案/亮度） | `handlers.onAutoColor` / `onAutoColorVariant`（已有，各自末尾加 `baseEdit = null`） | `fills`、`auto` |
| 取色（选当前色） | `handlers.onFillColor(hex)`（已有，右键吸管与吸管工具共用） | `fill.color`、`patternPanel.itemColor[id]`；**不**写 `fills`/`history` |
| 吸管取色（两条路径） | `sampleFillColor(t, id)`（内部；右键入口 `onCanvasContextMenu`、左键入口 `onCanvasPick` 的吸管分支都只调它） | 同上（经 `onFillColor`） |
| 切换工具 | `handlers.onFillTool(tool)`（已有，扩三态：`'fill'` / `'eyedropper'`，再次点同工具 = `'off'`） | `fill.tool` |
| 悬停区域 | `handlers.onHover(x, y)`（已有，扩门控） | `selection.hover`（非编辑态，不进历史） |

> **约束**：以上之外**不得**有任何函数写 `fill.fills`、`fill.auto`、`fill.history`（`restoreHistorySnapshot` / 快照载入 / `buildPatternItem` 属恢复与构造，除外）。`auto.baseEdit` 的写入只允许出现在 `ensureBaseEdit()` 与 `onAutoColor*` / `onFillRevertToAuto` / `onAutoColorReapply` 四处。

### 3.3 约束表

| 字段 | 约束 | 校验失败处理 |
| --- | --- | --- |
| `fill.auto.baseEdit` | `null` 或 `Record<'1'..'N', '#rrggbb'>`；键必须是 `region.ids` 中出现过的 id | 无效键在 `rasterizePaint` 中被忽略（既有行为）；非对象 → 置 `null` |
| `fill.auto.sig` | 必须等于 `colorizeSignature({svgSig, count, schemeId, seed})`；**手改不改 sig** | 不匹配 → 不阻挡手填（G8）；面板显示「需重新套用」；用户在「重新套用」前手填时，`ensureBaseEdit` 把 `auto` 置 `null`（D2 兜底，避免"半套用"状态被误读） |
| `fill.history[i].id` | 1..`region.count` | 恢复时丢弃越界条目（`onFillUndo` 跳过并继续弹下一条） |
| `fill.history[i].next` | `'#rrggbb'` 或 `'none'` | 缺字段（旧条目）→ 视为 `'none'` |
| `fill.history[i].autoBefore` | `boolean` | 缺字段 → `false` |
| `fill.history` 长度 | ≤ 500（LIFO 截断保留最新） | 超出 → `splice(0, len - 500)` |
| `fill.tool` | ∈ `{'off','fill','eyedropper'}` | 非法值 → `'off'`；缺省（旧档无该键）→ `'off'` |
| `state.patternPanel.itemColor[id]` | `'#rrggbb'` 或 `'none'` | 非法 → `'#C0392B'` |
| 手工写入次数/秒 | 无上限（单击 ≤ 1 次写入） | 不适用 |
| `pickFillTarget` 输入 | `clientX/Y` 为有限数 | 非有限数 → `{ error: 'no-target' }` |

### 3.4 旧数据迁移

| 旧字段 | 新字段 | 规则 |
| --- | --- | --- |
| `auto` 无 `baseEdit`（一期落盘） | `auto.baseEdit = null` | 读侧缺省即 `null`。面板「手工改 N 处」改用**历史栈推断**（`autoBaseFromHistory`：对每个 id，若存在 `autoBefore: true` 的条目，则该 id 的基准取该条目最早的 `prev`）；历史栈为空（刚载入快照）→ 视为"未手改"，显示「已应用」 |
| `auto === null` + 有 `fills`（一期「取消自动配色」或纯手填） | `auto.baseEdit` 无关 | 不显示「还原」按钮（无可还原基准）；「重新套用」不可用（无 `schemeId`） |
| `fill.history` 条目缺 `next/label/autoBefore` | 同上 | 只用于 `pop` 回退；`onFillUndo` 的 `next` 推断为 `'none'` |
| 旧快照 `params.patternItems[i].fill.auto`（无 `baseEdit`） | 同上 | `captureParams` 序列化时会**自动带上** `baseEdit`（对象展开），旧档缺键 → `undefined` → 读侧当 `null` |
| 旧历史快照 `patterns[i].fill.auto`（无 `baseEdit`） | 同上 | `captureHistorySnapshot` 已有 `auto: p.fill.auto ? { ...p.fill.auto } : null`（`js/main.js:1996`），自动携带新键；恢复时缺键 → `null` |
| 无 `fill.history` 条目结构的老图案 | 空数组 | `buildPatternItem` 初始化时 `history: []`（既有） |
| `fill.tool` 旧档只有 `'off'`/`'fill'` | 三态枚举 | **读侧天然兼容**：旧值只有两种，`'eyedropper'` 只可能由新代码写入。不需要迁移脚本 |

**零变化保证**：以上全部是「旧档缺键 → 回落 `null`」的**读侧**兼容，不做任何写侧改写；载入旧快照后画布视觉与升级前逐像素一致（S12 的零变化用例）。

---

## 4. 关键管线/流程

### 4.1 取点：`pickFillTarget(clientX, clientY)`

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 解析目标 | `const t = editFillTarget()`；`null` → `{ error: 'no-target' }` | 整体态点画布不填色（一期语义） |
| 2 | 前置检查 | `!t.region` → `'no-region'`；`!t.sdf` → `'no-region'` | 面板按钮本就 disabled，此处兜底 |
| 3 | 屏幕 → 徽章 UV → 图案 UV | `screenToSdfUv` → `badgeToLayerUv(uv, patternWorldTransform(t))`；任一为 `null` → `'outside-pattern'` | 屏幕外取点返回 null |
| 4 | 图案 UV → 区域图 UV | `NS.regionFill.uvTransform(t.sdf, t.region)` 的 `scale/offset` 仿射 | — |
| 5 | 查区域 id | `NS.regionFill.regionAt(t.region, u, v)` | `0` → `'id0'` |
| 6 | 返回 | `{ item: t, id, uv }` | — |

> **不变式**：`regionAt` 的 `u,v` 必须先按 `uvTransform` 仿射，不能直接传图案 UV（一期 `onFillPick` 与 `pickRegion` 都是这个顺序，`js/main.js:3525-3531`）。抽函数时必须逐字保留。

### 4.2 手工填一块：`onFillPickAt(p, opts)`

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 取点 | `pickFillTarget(p.clientX, p.clientY)` | `{error}` → `toastFillPickError(code)`（映射表见 02 册 §3.2），**不写模型** |
| 2 | 校验工具态 | `opts.force` 为真时跳过；否则 `t.fill.tool === 'off'` → 静默 return（一期语义） | — |
| 3 | 准备基准 | `ensureBaseEdit(t)`：`auto && auto.baseEdit == null` → 若 `autoBaseFromHistory(t)` 有值用它，否则 `{ ...fills }`；并在 `sig` 不匹配时 `auto = null`（D2） | 基准准备失败 → `baseEdit` 保持 `null`，其余照常写 |
| 4 | 算新值 | `h = t.fill.color \|\| '#C0392B'`；`'none'` → 删除键；否则小写化写入 | `h` 非法（非 `#rrggbb`/`none`）→ toast 并 return |
| 5 | 幂等短路 | `prev === h`（或 `'none'` 且 `prev` 为空）→ return（不写历史） | — |
| 6 | 记局部历史 | `fillHistoryPush(t, { id, prev, next, label, autoBefore })` | 超过 500 条截断 |
| 7 | 全局历史 1 条 | `withHistory('填色 · 区域 ' + id, () => { 写入 + applyPaint(t); }, { merge: true })` | `withHistory` 内部已 `try/catch` + `history.cancel()` |
| 8 | 面板回填 | `applyPaint` 末尾已调 `NS.ui.updateFill()` | — |

> **顺序要求**：模型写入（步骤 4、6）必须发生在 `withHistory` 的 `begin → fn → commit` **之间**，否则 `merge` 的首尾快照抓不到差异（`history.begin` 抓的是"改前"快照）。实现上即：把步骤 4、6 放进 `fn` 内。

修正后的步骤 6–7 顺序（实现按此写）：

```
const label = '填色 · 区域 ' + id;              /* 区域 id 进标签：保证不同区域不合并（关键约定 4） */
withHistory(label, () => {
  if (h === 'none') delete t.fill.fills[id]; else t.fill.fills[id] = h;
  fillHistoryPush(t, { id, prev, next: (h === 'none' ? 'none' : h), label, autoBefore });
  applyPaint(t);
}, { merge: true });
```

### 4.3 填色·撤销：`onFillUndo(itemId?)`

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 目标 | `itemId ? patternById(itemId) : editFillTarget()` | `null` → return |
| 2 | 弹条目 | `fillHistoryPop(t)`：从尾部弹出；`id` 越界则继续弹 | 栈空 → toast「没有可撤销的填色操作」 |
| 3 | 回写 | `prev == null` → `delete fills[id]`；否则 `fills[id] = prev` | — |
| 4 | 全局历史 | `withHistory('填色·撤销', () => { 回写 + applyPaint(t); })`（`merge: true`） | — |

### 4.4 全部还原为自动配色：`onFillRevertToAuto(itemId)`

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 取基准 | `base = t.fill.auto.baseEdit \|\| autoBaseFromHistory(t)` | `null`/空 → toast「没有可还原的自动配色基准」并 return |
| 2 | 校验有差异 | `edited = fillAutoEditedIds(t, base)`；`length === 0` → toast「没有手工改动」并 return | — |
| 3 | 一次写入 | `withHistory('还原为自动配色', () => { fills = { ...base }; auto.baseEdit = null; applyPaint(t); })`（`merge` **不**开：整片还原必须一条） | 抛错 → 模型不变 |
| 4 | 回填 | `updateFill()`：状态行去掉「手工改」链、两枚按钮置灰 | — |

### 4.5 重新套用：`onAutoColorReapply(itemId)`

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 前置 | `t.fill.auto` 存在；`NS.colorize` 存在；`t.region.count > 0` | 任一不满足 → 按钮 disabled（03 册 §2.3），此处兜底 return |
| 2 | 重跑 | `NS.colorize.colorize({ regions, count, schemeId, seed, res, variant, svgSig })`，参数与 `onAutoColorVariant` 完全同构（`js/main.js:3642-3650`） | 抛错/null → toast「重新套用失败，请重试」 |
| 3 | 写入 | `withHistory('重新套用自动配色', () => { fills = res.fills; auto = {...auto, variant: res.variant, sig: res.sig, baseEdit: null}; autoSig = res.sig; applyPaint(t); })` | — |
| 4 | toast | 与 `onAutoColor` 同格式（方案名 + 亮度 + 色数 + 相邻统计） | — |

### 4.6 悬停高亮：`onHover(x, y)`

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 门控 | `if (state.regionPickMode) → 一期分支（pickRegion + 当前图案）`；`else if (fillToolActive(activePattern())) → 填色/吸管分支`；否则 return（`fillToolActive` = `tool === 'fill' \|\| tool === 'eyedropper'`） | 两个模式都不开 → 不改 hover（不产生无效 `sync()`） |
| 2 | 取 id | 用 `pickFillTarget(x, y)` 的 `id`（与左键**同一实现**，保证"悬停哪块就点哪块"） | `{error}` → `id = 0` |
| 3 | 写状态 | `const t = editFillTarget() \|\| activePattern()`；`t.selection.hover !== id` 才写并 `sync()` | 目标为空 → return |
| 4 | 清悬停 | `id === 0` 且当前 `hover !== 0` → 清 0 并 `sync()`（覆盖"移到图案外"） | — |

> 【决策】吸管态**也**显示悬停描边：用户需要知道"这一下会吸到哪块的颜色"。

### 4.7 吸管取色（双入口）：`sampleFillColor` + 两个入口

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 0 | 统一实现 | `sampleFillColor(t, id)`：按 ① `fills[id]` → ② `auto.baseEdit[id]` → ③ `fill.color`（`'none'` 时回退 `'#C0392B'`）取色，调 `onFillColor(色)`，toast「已吸取颜色 #RRGGBB」 | `t`/`id` 非法 → 不写、toast |
| 1R | 右键入口 `onCanvasContextMenu(e)` | 门控 `editFillTarget().fill.tool === 'fill'`（**仅填色工具**；吸管工具态下右键不拦截） | 门控不通过 → 完全不处理，保留浏览器菜单 |
| 2R | 阻止菜单 + 取点 | `e.preventDefault()` → `pickFillTarget(e.clientX, e.clientY)` | `{error}` → toast「该位置没有可吸取的颜色」 |
| 3R | 取色 | `sampleFillColor(t, id)`；**不改** `fill.tool`（右键是临时吸管，松手后仍是填色工具） | — |
| 1L | 左键入口（`onCanvasPick` 内新增分支） | 在既有 `fill.tool !== 'off'` 分支**之前**插入：`if (t.fill.tool === 'eyedropper') { pick → sampleFillColor; return; }` | `{error}` → toast 并 **return**（不落到"选中图案"分支，避免误切选中） |
| 2L | 连续取色 | 取完色后 `tool` **保持** `'eyedropper'`，可继续点别的区域 | — |
| 3L | 退出方式 | 再次点「吸管」按钮 / 点「填色」按钮 / 按 `Esc` / 按 `V` / 关闭浮窗 / 切非图案层 | 均由既有 12 处 `tool = 'off'` 路径承担（§5.5） |

> **顺序要求**：`onCanvasPick` 的新分支必须排在 `if (fillTarget && fillTarget.fill.tool !== 'off') { onFillPick(p) }`（`js/main.js:3766`）**之前**，否则 `'eyedropper'` 满足 `!== 'off'`，会把吸管当成填色执行——这是本方案最容易踩的一个坑。

### 4.8 任何一步异常都不得白屏

统一约定（沿用一期 §4.5）：`pickFillTarget`、`ensureBaseEdit`、`fillAutoEditedIds`、面板回填、悬停刷新、吸管**全部**包 `try/catch`；异常只 `console.warn` + 面板降级（按钮置灰 / 文案"暂不可用"），主链路（画布预览）继续跑。`pickFillTarget` 内部对 `screenToSdfUv` / `uvTransform` 的调用必须判空（`renderer` 在某些初始化阶段返回 `null`）。

---

## 5. 逐项落地

### 5.1 P0-1 取点与拾取重构（G5/G6/G8 底座）

- **目标**：取点只有一处实现；左键填色、悬停高亮、右键吸管共用；失败原因可区分。
- **根因**：
  - `js/main.js:3520-3531`：`onFillPick` 内联了 `screenToSdfUv → badgeToLayerUv → uvTransform → regionAt` 四步，无法复用；`js/main.js:2714-2724` 的 `pickRegion` 是**同构的第二份**（走 `activePattern` 与 `regionGraph`，字段不同），两份必然漂移。
  - `js/main.js:3532-3534`：三类失败合并成一句 toast。
  - `js/shader.js:332-334`：`uHoverId` 只读 `item.selection.hover`，而 `selection.hover` 只在 `regionPickMode` 下被写（`js/main.js:3791-3798`），填色模式下恒为 0。
- **改动**：
  1. `js/main.js` 新增 `pickFillTarget(clientX, clientY)`（§4.1），返回 `FillPick`。
  2. `onFillPick(p)` 改为 `onFillPickAt(p, {})` 的封装；`onFillPickAt` 用 `pickFillTarget`。
  3. 新增 `toastFillPickError(code)`（映射表见 02 册 §3.2）。
  4. `onHover` 改为 §4.6 的两分支；新增内部 `syncRegionHover(t, id)`。
  5. `js/renderer.js` 新增 `setFillCursor(mode | null)`（`'fill'` → crosshair、`'eyedropper'` → copy、`null` → 不接管），`idleCursor()` 改为 `(fillMode || fillCursorMode) ? cursorOf(fillCursorMode || 'fill') : 'grab'`；`js/main.js` 的 `setFillMode(...)` 调用点不改，另在 `uploadPatternTextures` 末尾调 `setFillCursor(fillToolActive(item) && item === editFillTarget() ? item.fill.tool : null)`（D9 / D13）。
- **失败/降级**：`regionAt` 抛错 → `pickFillTarget` 返回 `'id0'`；`screenToSdfUv` 返回 `null` → `'outside-pattern'`。
- **验收**：S6、S7、S10。

### 5.2 P1-1 手工改写主链路（G1/G2/G3/G8）

- **目标**：自动配色后可逐块改写；每步可撤销；`auto` 保留且 `sig` 仍匹配。
- **根因**：
  - `js/main.js:3536-3548`：`t.fill.auto = null` 静默抹掉配色标记；`fill.history.push` 后**未** `withHistory`，全局撤销栈看不到这一步。
  - `js/main.js:3551-3557`：`onFillUndo` 也不进全局历史。
  - `js/main.js:3574-3585`：`onFillAllWithColor` 用固定标签「单色铺满」且未开 `merge`，连点每次各成一条（语义可接受）；本方案只要求它**同批**改走 `ensureBaseEdit`，标签不动。
- **改动**：
  1. 新增 `ensureBaseEdit(t)`（§3.2 / 01 册 §3.2）、`isAutoBase(t, id)`、`fillAutoEditedIds(t, base?)`、`autoBaseFromHistory(t)`、`fillHistoryPush(t, entry)`、`fillHistoryPop(t)`。
  2. `onFillPickAt` 按 §4.2 重写（删除 `t.fill.auto = null` 一行；写入包进 `withHistory`）。
  3. `onFillUndo` 按 §4.3、`onFillClear` 与 `onFillAllWithColor` 按 §3.2 统一走 `withHistory`。
  4. `onAutoColor` / `onAutoColorVariant` 末尾把 `baseEdit` 置 `null`（新建基准 = "刚铺完"就是全量配色）。
  5. `buildPatternItem` 的 `defaultFill` 增 `auto: null`（已有）不变；`auto` 对象构造处统一增加 `baseEdit: null`（`js/main.js:3617-3619`）。
- **失败/降级**：`ensureBaseEdit` 抛错 → `baseEdit` 保持 `null`，"手工改 N 处"降级为不显示（功能不阻塞）。
- **验收**：S1、S2、S3、S8、S9。

### 5.3 P1-2 还原与重算（G4）

- **目标**：手改后可一键还原，也可一键按当前参数重铺。
- **根因**：无对应入口。一期只有「取消自动配色」（`js/main.js:3675-3684`，置 `auto = null` 且**保留**手改色），它解决的是"脱掉自动配色标记"，不是"把手改色退回去"。
- **改动**：新增 `onFillRevertToAuto(itemId)`（§4.4）、`onAutoColorReapply(itemId)`（§4.5）；两者在 `handlers` 上导出。
- **失败/降级**：见 §4.4 / §4.5。
- **验收**：S4、S5。

### 5.4 P2-1 面板文案与控件（G3/G9）

- **目标**：状态行如实反映"已自动配色 + 手工改了 N 处"，并提供还原入口。
- **根因**：
  - `js/ui.js:1181-1196`：状态行只有「可填区域 / 已填 / 自动配色：X（Y）」三块，没有手改计数，也没有还原入口。
  - `js/ui.js:1236-1277`：`updateAutoColor` 的 `ok = sigMatches(item)` 一旦为假，亮度按钮全 `disabled`、方案卡不高亮，整块区域看上去"坏了"。
  - `js/ui.js:1197-1208`：`fill-hint` 文案只讲"点封闭区域填色"，没讲"右键吸色""修改会自动保留配色"。
- **改动**：
  1. `updateFill()` 的状态行拼装改为函数 `fillStatusText(item)`，包含「已填 n/N · 自动配色：X（Y）· 手工改 k 处」。
  2. `#fill-status` 内插 `<span class="fill-status-link">手工改 k 处</span>`，click → `handlers.onFillRevertToAuto(editPatternId)`（事件委托注册一次）。
  3. `#btn-fill-tool` 保持"一键取消自动配色"与「还原」的语义区分：`#fill` 卡新增两枚按钮 `#btn-auto-color-reapply`（「重新套用」）与 `#btn-fill-reset-to-auto`（「全部还原为配色」）。
  4. `updateAutoColor()`：`sig` 不匹配时不再 disable 亮度按钮，改为显示「需重新套用」+ 自动启用「重新套用」按钮（与 G8 一致：不阻塞手填）。
  5. `fill-hint` 文案按下表改写（03 册 §4 有全文）。
- **失败/降级**：`#btn-fill-reset-to-auto` 找不到 → 状态行链接仍可用（两条入口任一生效）。
- **验收**：S2、S3（按钮交互部分）、S8。

### 5.5 P2-2 吸管双入口接线（G6）

- **目标**：右键（填色工具下）与「吸管」按钮（左键）两条路径都能取色，且都不写 `fills`。
- **根因**：`js/renderer.js:339` 明确「右键不绑定任何动作」，没有 `contextmenu` 监听；`fill.tool` 只有二态，装不下"吸管工具"。
- **改动**：
  1. `js/renderer.js`：`view.addEventListener('contextmenu', e => { if (onContextMenu) onContextMenu(e); });`，并导出 setter `onContextMenu`；`setFillCursor` 支持 `'fill'`（crosshair）/ `'eyedropper'`（copy）/ `null`（不接管）。
  2. `js/main.js`：`NS.renderer.onContextMenu = handlers.onCanvasContextMenu`（与 `NS.renderer.onPick = handlers.onCanvasPick` 同一处）。
  3. 新增内部 `fillToolActive(item)`（`tool === 'fill' || tool === 'eyedropper'`）与 `sampleFillColor(t, id)`（§4.7 步骤 0）。
  4. `onCanvasContextMenu(e)` 按 §4.7（只在 `tool === 'fill'` 时生效）。
  5. `onCanvasPick` 在既有填色分支**之前**插入吸管分支（§4.7 的"顺序要求"）。
  6. `onFillTool(tool)` 扩三态：再次点同一工具 → `'off'`；点另一工具 → 切换。仓内调用方与快捷键：`ui.js` 的 `#btn-fill-tool` 传 `'fill'`，新增 `#btn-fill-eyedropper` 传 `'eyedropper'`；`K` 快捷键（`js/main.js:2639`）仍绑定填色，新增 `I` 绑定吸管。**前置校验改为 `t.region` 存在即可**（吸管在无可用区域时取不到色，但不应让按钮报错）。
  7. **12 处二元 `tool` 判断逐个改造**（否则吸管会被当成填色）：

     | 位置 | 一期写法 | 改法 |
     | --- | --- | --- |
     | `js/main.js:1126` | `p.fill.tool = 'off'` | 不变（关闭即 off） |
     | `js/main.js:1385` | `ap.fill.tool !== 'off'` | 不变（三态都非 off 时统一关掉，语义正确） |
     | `js/main.js:1422` | `ap0.fill.tool !== 'off'` | 同上 |
     | `js/main.js:2635` | 循环置 `'off'` | 不变 |
     | `js/main.js:2653` | 循环置 `'off'` | 不变 |
     | `js/main.js:3513` | `t.fill.tool = t.fill.tool === tool ? 'off' : tool` | 不变（同一工具再点 = 关，换工具 = 切换，天然支持三态） |
     | `js/main.js:3514` | `setFillMode(t.fill.tool !== 'off')` | 改 `setFillMode(t.fill.tool === 'fill')` ⚠️ |
     | `js/main.js:3532` | `t.fill.tool === 'off'`（`onFillPick` 前置） | 改 `t.fill.tool !== 'fill'` ⚠️（吸管态不走填色） |
     | `js/main.js:3766` | `fillTarget.fill.tool !== 'off'` | 保留，但**前面先插吸管分支**（§4.7） ⚠️ |
     | `js/main.js:3838` | 循环置 `'off'` | 不变 |
     | `js/ui.js:1155` | `fill.tool !== 'off'` | 不变 |
     | `js/ui.js:1160` | `classList.toggle('primary', fill.tool === 'fill')` | 保留，另加 `#btn-fill-eyedropper` 的 `primary`（`tool === 'eyedropper'`） |
     | `js/ui.js:1203` | `fill.tool === 'fill'` 分支选 hint 文案 | 改为三分支 hint（03 册 §4.1 已含吸管态文案） |

     > ⚠️ 的三处是**必须**改的：漏改任一处就会出现"点吸管去填色"或"吸管态光标是十字"。
- **失败/降级**：`pickFillTarget` 抛错 → 右键不 `preventDefault`（保留浏览器菜单），左键 toast 并 return；两路径都不写模型。
- **验收**：S7、S7b、S10。

### 5.6 P3 闭环

- **目标**：测试、help、README、上游方案状态表同步。
- **改动**：
  1. 新增 `test-fill-reedit.cjs`（≥ 36 条断言，覆盖 S1–S5、S7b、S8、S9 的 vm 级行为 + 源码级接线 + §5.5 的 12 处工具判断）。
  2. `test-fill-migration.cjs` §F8/F9 两条源码正则改为**行为断言**（03 册 §7）。
  3. `js/help.js` 的 `fill` 条目「交互 / 误用」两段改写（03 册 §4）。
  4. `README.md` 的填色章节补「自动配色后可直接改色 / 右键或吸管按钮取色 / 还原」。
  5. 上游 `plan/2026-12-01_单图案填色与自动配色方案/00-master.md` 的「变更记录」追加一行指向本方案；`plan/2026-11-30_图案层二期补齐/00-master.md` 不需要改（本方案不改那期契约）。
- **验收**：S11、S12。

---

## 6. 测试矩阵

| 类型 | 覆盖 | 工具/命令 | 通过标准（数字） | 频率 |
| --- | --- | --- | --- | --- |
| 纯函数单测 | `fillAutoEditedIds` / `autoBaseFromHistory` / `ensureBaseEdit` / `isAutoBase` / `fillHistoryPush/Pop` / `fillToolActive` | `node test-fill-reedit.cjs` | ≥ 36 条断言全绿；同输入同输出（运行两次结果全等） | 每次改 |
| 运行时单测 | `onFillPickAt` 的三类失败 / 幂等短路 / 历史合并（同区域连点 5 次 = 1 条，5 个不同区域 = 5 条）/ 吸管双入口都不写 `fills` | `node test-fill-reedit.cjs` | 全绿 | 每次改 |
| 静态契约 | `onFillPickAt` 不进 `topPatternAt`；`fill.auto = null` 不再出现在 `onFillPickAt` 内；标签形如 `'填色 · 区域 '`；`contextmenu` 监听存在；`setFillMode(t.fill.tool === 'fill')`、吸管分支在填色分支之前 | `node test-fill-migration.cjs`（改写后）+ `test-fill-reedit.cjs` | 全绿 | 每次改 |
| 回归 | 既有 `test-*.cjs`（约 80 个文件） | `Get-ChildItem test-*.cjs \| ForEach-Object { node $_.Name }` | 0 失败 | 每次改 |
| 导出 parity | 基准样例 + 自动配色 + 3 块手填 | `node scripts/ui-smoke.mjs`（扩展 1 个用例） | 预览 vs 导出 SSIM ≥ 0.99 | P3 阶段门 |
| 手测 | S1–S12 演示脚本 | 浏览器 | 逐条肉眼 + console 0 error | 交付前 |

---

## 7. 性能预算

| 场景 | P50 | P95 | 测量点 | 判定规则 |
| --- | --- | --- | --- | --- |
| `pickFillTarget` 单次（1024² 区域图查表） | < 0.2ms | < 1ms | `onFillPickAt` 内 `performance.now()` | 超 2 倍判定失败 |
| 悬停 `onHover` → `sync()` 全链路（每区域切换一次的频率） | < 4ms | < 12ms | `onHover` 全程 | 超 16ms 视为掉帧 |
| 手工填一块（`rasterizePaint` 复用缓冲 + 上传 + `sync()`） | < 8ms | < 20ms | `onFillPickAt` 全程 | 超 16ms 需在阶段门记录原因 |
| 「全部还原」+ `rasterizePaint` | < 10ms | < 24ms | `onFillRevertToAuto` 全程 | 超 1.2 倍判定失败 |
| 「重新套用」（`colorize` + 重绘，12 区域） | < 25ms | < 60ms | `onAutoColorReapply` 全程 | 超 1.2 倍判定失败 |

> 当前基线：【事实】`rasterizePaint` 一次 1024² 遍历 104.8 万像素 + 1px 外扩约 8–15ms（一期 §7 实测值，`js/region-fill.js:163-219`）；本方案只改**写入路径**，不增加遍历次数（每次手填仍是 1 次重烘），复杂度不变。
> 悬停节流：【决策】`onHover` 只在 `id` 变化时 `sync()`（一期已如此，`js/main.js:3796`），填色分支沿用该判据——同一区域内移动鼠标不产生任何开销；无节流需求。
> 规则：P95 超 1.2 倍必须在该阶段门的评审记录里写明原因与降级方案；未写明即阻断。

---

## 8. 风险登记册

| 编号 | 风险 | P | I | 分数 | 触发信号 | 缓解 | 兜底 | Owner |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| R1 | `withHistory(…, { merge: true })` 把两次**独立**点击合成一条（用户以为点了 2 次、撤销一次却退回 2 块） | 中 | 中 | 6 | 用户反馈"撤销一次退太多" | 【事实】`js/history.js:56` 只按 `label` + 600ms 合并，**没有 key 参数**，所以靠「标签里带区域 id」保证不同区域必成不同条（§3.2 / 关键约定 4）；`test-fill-reedit.cjs` 有专项断言：连点 3 个不同区域 → `/api` 等价 `history.size() === 3` | 若发现同标签仍被合并（改动了 `history.js` 的合并规则）→ 填色改传 `merge: false`，代价是双击误触会产生 2 条 | 模型 |
| R2 | `test-fill-migration.cjs:74-76` 源码正则因 `onFillPick` 改写而变红 | 高 | 低 | 3 | CI 红但行为正确 | 03 册 §7 给出改写后的完整断言；随本方案同批提交 | 改为行为断言（vm 装载 `onFillPickAt` + 桩 `pickFillTarget`） | QA |
| R3 | 悬停 `sync()` 拖慢大图案（20 图案 × 4MB 纹理重传） | 中 | 高 | 9 | 悬停时 FPS 掉到 30 以下 | `onHover` 只写 `selection.hover` 并 `sync()`；`sync()` 里的 `syncPatterns()` 只改 uniform，**不**重传纹理（`uploadPatternTextures` 只在 `applyPaint` 调）；`uploadPatternTextures` 里的 `setFillCursor` 是纯 DOM style 写，不触发烘焙 | 若实测掉帧 → 悬停改为 60ms 节流 | 渲染 |
| R4 | `baseEdit` 与 `fills` 长期不一致（用户手改后又"重新套用"，再撤销） | 低 | 中 | 2 | 状态行「手工改 N 处」数字与实际不符 | 所有写 `fills` 的入口都在 §3.2 表内；`baseEdit` 只在 4 处写；`fillAutoEditedIds` 每次都从**当前** `base` 现算，不缓存 | 状态行只做"显示"，点击时才重算 | 模型 |
| R5 | 三态 `tool` 改造漏改，导致吸管被当成填色（`tool !== 'off'` 把 `'eyedropper'` 也放行） | 高 | 高 | 9 | 点吸管后画布被填色；或填色时光标是 copy（吸管光标） | §5.5 列出**全部 12 处**判断与改法，其中 3 处（`3514`/`3532`/`3766`）标 ⚠️ 必须改；`test-fill-reedit.cjs` 加一条"吸管态下 `onCanvasPick` 不写 `fills`"的行为断言 | 若发现第四态需求，回退为「吸管不使用 `fill.tool`，改用独立 `state.eyedropper` 布尔」——改动面反而更小 | 交互 |
| R5b | 右键吸管抢走浏览器/画布的既有右键行为 | 中 | 低 | 2 | 用户反馈"右键菜单没了" | 只在 `tool === 'fill'` 时 `preventDefault`；`'off'` 与 `'eyedropper'` 态完全保留 | 吸管态下右键同样取色（但不改变工具） | 交互 |
| R6 | 旧快照无 `baseEdit`，`autoBaseFromHistory` 推断出错误的"手改集合" | 中 | 低 | 2 | 载入旧档后状态行显示"手工改 3 处"但用户没改过 | 历史栈为空时**不推断**（显示「已应用」）；只有在会话内手改过才推断 | 用户点「全部还原」时若无基准 → toast 不写 | 模型 |
| R7 | `ensureBaseEdit` 在 `sig` 不匹配时把 `auto` 置 `null`，用户"改了 1 块，方案卡高亮没了" | 低 | 中 | 2 | 反馈"改一块自动配色就没了" | 仅在 `sig` **本就不匹配**（已经是"需重新套用"态）时才置 `null`；正常态永不置 `null` | 状态行保留「原方案：敦煌（需重新套用）」文字 | 模型 |
| R8 | 选色块 / 吸管不进历史，与"填色进历史"造成心理不一致 | 低 | 低 | 1 | 用户反馈"选色也要撤销？" | `help` 与 `fill-hint` 明确「选色不是编辑」，且按钮旁无撤销提示 | — | 交互 |

> 分数 ≥ 6（R1/R3）在对应阶段门必须复核缓解是否落地。

---

## 9. DoD 与阶段门

**通用 DoD**

1. 每条改动有对应断言（`test-fill-reedit.cjs` 或改写的 `test-fill-migration.cjs`），并能在 `node test-*.cjs` 里复现；
2. `node test-boot-smoke.cjs` 绿（新增 `contextmenu` 监听与 `setFillCursor` 不破坏启动自检）；
3. 旧数据可迁移：旧快照（无 `baseEdit`、`history` 条目无 `next/label/autoBefore`）载入后视觉与升级前逐像素一致；
4. 无死代码：`onFillPick` 内不再出现 `t.fill.auto = null`；`pickRegion` 与 `pickFillTarget` 中「仿射 → regionAt」的重复实现收敛为一份（`pickRegion` 保留自己的 `regionGraph` 取数，但仿射两步改为调用 `pickFillTarget` 内部的 `uvToRegionId`）；
5. 文档同步：本方案 00–03、`js/help.js` 的 `fill` 条目、`README.md` 三处对「自动配色后改色」的表述一致（统一用词：**手工改色 / 手工改动 / 还原**）；
6. 截图/数字证据写进提交说明（自动配色后状态行 1 张、手改后状态行 1 张、悬停高亮 1 张、SSIM 数字）。

| 门 | 必须通过 | 阻断条件 | 签字 |
| --- | --- | --- | --- |
| G-P0 契约 | `test-fill-reedit.cjs` 的纯函数段全绿；`test-boot-smoke.cjs` 绿 | 新增字段未初始化 / `pickFillTarget` 未收敛 | 主控 |
| G-P1 主链路 | S1–S5、S8、S9 | 手改后 `auto` 被置 `null` / 手改不进历史 / 手改改动了邻块 | 主控 + 模型 |
| G-P2 反馈 | S6、S7、S10；状态行三种文案 | 悬停无高亮 / 右键吸管写入 `fills` / 越界取点抛错 | 主控 + 交互 |
| G-P3 闭环 | S11、S12 + 第 6 章全绿 | 任一回归 / SSIM < 0.99 | 主控 + QA |

---

## 10. 演示脚本

| 时间 | 动作 | 预期 | 失败兜底 |
| --- | --- | --- | --- |
| 0:00 | 起 `node server/server.js`，打开页面，素材栏载入 `honor` 第 1 个，点「图案 · 1」卡「参数」 | 浮窗两张卡；「构图/填色」页签可点 | 查 `#shape-tab-fill.disabled === false` |
| 0:20 | 切「填色」，点方案卡「敦煌」 | 全部可填区域上色；状态行「可填区域 11 个 · 已填 11 个 · 自动配色：敦煌（均衡）」 | 查 `fillCount === region.count` |
| 0:35 | 点「填色」按钮，鼠标在图案上慢慢移动 | 经过的区域出现橙色描边；光标变十字 | 查 `uHoverId` 随鼠标变化 |
| 0:50 | 左键点其中一块 | 该块立刻变成当前色；状态行追加「· 手工改 1 处（点此还原该处）」；方案卡**仍高亮** | 查 `fill.auto !== null` 且 `fills` 仅 1 键变化 |
| 1:05 | 再点另外两块 | 「手工改 3 处」 | 查 `fillAutoEditedIds().length === 3` |
| 1:20 | `Ctrl+Z` 一次 | 只退回最后一块 | 查 `edited.length === 2` |
| 1:35 | `Ctrl+Z` 两次 | 回到自动配色刚铺完的样子（3 块手改全部退回，「手工改」链消失） | 查 `fills` 与配色时逐键全等 |
| 1:50 | 再点 2 块手改，然后在**另一块**上右键 | 该块颜色成为当前色（toast「已吸取颜色」），`fills` 不变；**工具仍是填色**（光标仍是十字），可直接左键继续填 | 查 `fill.tool === 'fill'` 且 `fill.color` 已变 |
| 2:02 | 点「吸管」按钮 → 左键点第 3 块 | 进入吸管态（光标变 copy、吸管按钮高亮）；取到第 3 块颜色并 toast；工具**仍为吸管**，可再点第 4 块连续取色 | 查 `fill.tool === 'eyedropper'` 且 `fills` 键数不变 |
| 2:10 | 再点「填色」按钮 → 左键点第 3 块 | 第 3 块变成刚吸取到的颜色 | 查 `fills[3] === fill.color` |
| 2:20 | 点状态行「手工改 3 处」 | 3 块全部回到配色色；状态行只剩「已应用：敦煌（均衡）」 | 查 `fills` 与配色时逐键全等 |
| 2:35 | 点「重新套用」 | 全图重铺（视觉与 0:20 相同）；多一条历史 | 查 `auto.baseEdit === null` |
| 2:50 | `Ctrl+Z` 一次 | 还原到「重新套用」之前 | 查 `history` 长度 |
| 3:05 | 手动把 `fill.auto.sig` 改坏（控制台），再左键点一块 | 仍然能填；状态行「自动配色需重新套用」，**不**出现"无法填色" | 查 `fills` 键数 +1 |
| 3:20 | 点「导出图片」 | 正常出图；与预览 SSIM ≥ 0.99；导出图无橙色描边 | 查 console 无 error |

---

## 11. 交付物清单

| 交付物 | 计划路径 | Owner | 验收 |
| --- | --- | --- | --- |
| 取点与拾取 | `js/main.js`（`pickFillTarget`/`uvToRegionId`/`toastFillPickError`/`onHover`/`onFillPickAt`/`onCanvasContextMenu`/`sampleFillColor`/`fillToolActive`）、`js/renderer.js`（`setFillCursor`/`contextmenu`） | 交互+渲染 | S6/S7/S7b/S10 |
| 模型与历史 | `js/main.js`（`ensureBaseEdit`/`isAutoBase`/`fillAutoEditedIds`/`autoBaseFromHistory`/`fillHistoryPush/Pop`/`onFillRevertToAuto`/`onAutoColorReapply`、`onAutoColor*` 的 `baseEdit`） | 模型 | S1–S5/S8/S9 |
| 面板与反馈 | `js/ui.js`（`fillStatusText`/`updateAutoColor`/`fill-hint`/`#btn-fill-eyedropper` 接线）、`index.html`（`#btn-auto-color-reapply`、`#btn-fill-reset-to-auto`、`#btn-fill-eyedropper`）、`css/style.css`（`.fill-status-link`、`#fill-status` 截断） | 交互 | S2/S3/S7b/S8 |
| 测试 | `test-fill-reedit.cjs`（新）、`test-fill-migration.cjs`（改写 F8/F9） | QA | 第 6 章 |
| 帮助与文档 | `js/help.js`（`fill` 条目）、`README.md`、上游一期总册变更记录 | 交互 | DoD 第 5 条 |
| 本方案 | `plan/2026-12-02_自动配色后手工改色方案/` | 主控 | 本册 DoD |

---

## 附：待确认

| # | 事项 | 当前默认（未拍板前按此执行） | 拍板人 |
| --- | --- | --- | --- |
| Q1 | 手工改色后是否保留「已应用：X（Y）」方案高亮 | **保留**（D1/D3） | 产品 |
| Q2 | ~~吸管用右键还是加一个工具按钮~~ | **已拍板（2026-12-02）**：两者都要——右键快捷 + 「吸管」工具按钮，`fill.tool` 扩三态（D7） | 用户 ✅ |
| Q2b | 吸管工具的快捷键用 `I` | **`I`**（与 `K`=填色、`V`=退出 相邻；`I` 当前未被占用） | 交互 |
| Q3 | 手改是否合并进下一次自动配色（保色） | **不合并**（1.2 非目标） | 产品 |
| Q4 | 「全部还原为自动配色」是否要二次确认弹窗 | **不要**（有 Ctrl+Z，且属可逆操作） | 交互 |
| Q5 | 悬停高亮是否也用橙色（与区域检查器一致）还是填色专属色（如青色） | **橙色**（沿用既有 `vec3(1.0,0.45,0.15)`，见 `index.html:737-738`），不改 shader；吸管态同样显示 | 视觉 |

> **未拍板不影响开工**：以上五项"当前默认"均已写入契约，实现方不得自行改默认值。

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-02 | 初稿：对应用户「自动配色后继续手工填色」一条需求；拆 G1–G9；确立 D1–D12；数据契约新增 `auto.baseEdit` 与 `fill.history` 三字段；5 条管线；6 项落地；测试矩阵、性能预算、8 条风险、4 个阶段门、演示脚本 |
| v1.1 | 2026-12-02 | 按用户追加拍板改为**吸管双入口**（右键快捷 + 「吸管」工具按钮）：`fill.tool` 扩三态（D7）、新增 D13 吸管光标、G6/S7/S7b 重写、§4.7 改为双入口流程、§5.5 列出 12 处工具判断改造（⚠️ 三处必须改）、R5/R5b 更新、演示脚本与 Q2 更新、人日 4.5 → 5.0 |

> 本方案只做设计，不改应用代码。按 P0→P1→P2→P3 执行，每阶段结束用第 9 章验收。
