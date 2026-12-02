# 01 · 模型与历史（`auto.baseEdit`、撤销粒度、`fill.history` 数据化）

> 文档状态：v1.0 草案（可评审）
> 定位：承接总册第 3 章「数据契约」与 §5.2 / §5.3 的可实现投影
> 范围：只定义数据结构、纯函数、写路径与迁移；**本文件不改任何应用代码**
> 与总册关系：总册 3.1 字段的唯一可实现映射，字段语义不得在此被改写

---

## 0. 结论先行

1. 【事实】一期的 `onFillPick` **已经**能在自动配色之后改写单个区域（`js/main.js:3536-3544`），真正的模型层问题是三件：手改即 `auto = null`（`:3546`）、手改不进全局历史（`:3547-3548`）、没有"还原基准"可以被回落。
2. 【决策】手工改色**保留** `item.fill.auto`，用 `auto.baseEdit` 记住"自动配色刚铺完的样子"；`sig` 不因手改失效。
3. 【事实】`js/history.js:56` 的合并判据是 `label` + 600ms，**没有 key 参数**。所以"不同区域各成一条"只能靠标签逐区域唯一实现，不能靠传 key（实测：同标签 3 次 → 栈长 1）。
4. 【决策】`fill.history` 条目从 `{id, prev}` 扩展为 `{id, prev, next, label, autoBefore}`，旧条目缺字段时按 §4 规则回落，**不改旧档落盘内容**。
5. 【决策】一切"能写 `fills` 的地方"都归到总册 §3.2 表；`baseEdit` 的写点固定为 4 处，多一处即评审阻断。

---

## 1. 现状基线

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 手填写入 | `t.fill.fills[id] = color` 或 `delete` | `js/main.js:3538-3544` | 写入本身正确，`rasterizePaint` 每次都从 `fills` 全量重烘（`js/region-fill.js:163-219`），所以"改了不生效"不是渲染问题 |
| 手填后标记 | `t.fill.auto = null` | `js/main.js:3546` | 面板「自动配色：敦煌（均衡）」整行消失（`js/ui.js:1185-1190`），用户以为配色被撤销 |
| 手填历史 | `t.fill.history.push({ id, prev })`，**不进** `withHistory` | `js/main.js:3547-3548` | Ctrl+Z 撤不到手填；只能「清空全部填色」重来 |
| 填色·撤销 | `onFillUndo` 只 `pop` 局部栈 | `js/main.js:3551-3557` | 与全局历史各自为政；`pop` 后没有 `next` 可供正向重做 |
| 单色铺满 | `withHistory('单色铺满', …)` + `auto = null` | `js/main.js:3574-3585` | 同样抹掉自动配色标记 |
| 自动配色 | `withHistory('自动配色 · 名', …)` 写 `fills` + `auto` | `js/main.js:3615-3622` | 无 `baseEdit`，所以"配色刚完成的原样"事后无法复原 |
| 历史快照 | `fill: { color, fills, auto }`（展开 `{...auto}`） | `js/main.js:1993-1997` | 快照**自动携带** `baseEdit`；恢复时 `{...sp.fill.auto}`（`:2056`）同样自动带；无需改结构 |

---

## 2. 数据模型

### 2.1 与总册字段的映射

| 总册字段（3.1） | 本域实现 | 默认值 | 落盘 | 进历史快照 | 进参数快照 |
| --- | --- | --- | --- | --- | --- |
| `fill.auto.baseEdit` | `Record<string,string> \| null` | `null` | 是（对象展开自动携带） | 是（同上） | 是（同上） |
| `fill.history[]` | `{id, prev, next, label, autoBefore}[]` | `[]` | **否**（`captureParams` 不含 `history`，维持一期） | **否**（`captureHistorySnapshot` 只取 `color/fills/auto`） | **否** |
| `state.patternPanel.itemColor` | 既有 | `{}` | 否 | 否 | 否 |

> **为什么 `history` 不落盘**：它是「会话内 LIFO 回退」的即时工具，跨会话保留没有意义（撤销栈本身就是跨会话失效的，`js/history.js:108` 的 `clear`），落盘只会让快照变大且升级后无法解释。一期也不落盘。

### 2.2 `auto` 对象全量形状（构造点唯一）

```ts
/* 唯一构造点：js/main.js onAutoColor（新建）与 onAutoColorVariant（保留旧字段） */
{
  schemeId: string,
  seed: number,
  variant: 0 | 1 | 2,
  syncMat: boolean,
  sig: string,
  baseEdit: Record<string, string> | null,   // ★ 新增
}
```

【决策】新建/切换方案/切亮度走向时 `baseEdit` **一律置 `null`**：含义是"基准就是刚铺完的这批 `fills`"，由 `ensureBaseEdit` 在**下一次手填之前**懒拷贝（§3.2）。这样不需要在配色时就存一份拷贝（省一次 N 键的浅拷贝，且配色后若做了"清空再配色"也不会残留旧基准）。

---

## 3. 纯函数与写路径

### 3.1 纯函数表（全部为 `js/main.js` 内部函数，通过 `NS.debug` 暴露给测试）

| 函数 | 签名 | 行为 | 复杂度 |
| --- | --- | --- | --- |
| `isAutoBase(t, id)` | `(PatternItem, number) => boolean` | `!!t.fill.auto && !!t.fill.auto.baseEdit && t.fill.auto.baseEdit[id] === t.fill.fills[id]`；`baseEdit` 为 `null` 时返回 `false` | O(1) |
| `fillAutoEditedIds(t, base?)` | `(PatternItem, base?) => number[]` | `base = base \|\| t.fill.auto?.baseEdit \|\| autoBaseFromHistory(t)`；`null` → `[]`；否则取所有 `fills[id] !== base[id]`（含"手填了基准里没有的区"与"删了基准里的区"）的 id，升序 | O(N)，N = fills 键数 ≤ 120 |
| `autoBaseFromHistory(t)` | `(PatternItem) => Record<string,string>\|null` | 仅当 `fill.history` 非空时推断：对`autoBefore === true` 的条目，按出现顺序**取最早一条的 `prev`** 作为该 id 的基准；无任何 `autoBefore` 条目 → `null`；空栈 → `null` | O(H)，H ≤ 500 |
| `ensureBaseEdit(t)` | `(PatternItem) => Record<string,string>\|null` | 若 `!t.fill.auto` → `null`（不写）；若 `auto.baseEdit` 已存在 → 原样返回；否则 `auto.baseEdit = { ...t.fill.fills }`（**必须在改 `fills` 之前调用**）并返回它 | O(N) |
| `fillHistoryPush(t, e)` | `(PatternItem, FillHistoryEntry) => void` | `push`；长度 > 500 时 `splice(0, len-500)` | O(1) |
| `fillHistoryPop(t)` | `(PatternItem) => FillHistoryEntry\|null` | 从尾部弹；若 `id` 不在 `1..region.count` 继续弹 | O(1) 摊还 |
| `regionKindLabel(t, id)` | `(PatternItem, number) => string` | 优先 `t.regionGraph.regions[id-1].name`；否则 `'区域 ' + id` | O(1) |

> 【决策】这些函数是**纯读/纯写字段**、不调渲染、不调 `sync()`、不 `toast`——便于 `vm` 装载单测（与 `test-pattern-edit-target.cjs:96-110` 的装载方式同构）。

### 3.2 `ensureBaseEdit` 的调用时机（先基准、后写入）

顺序是**不可交换**的：

```
1. pickFillTarget → id
2. prev = fills[id] || null
3. baseEarly = ensureBaseEdit(t)            ← 此时 fills 仍是"配色刚铺完"的样子
4. autoBefore = !!baseEarly && baseEarly[id] === prev
5. h = fill.color
6. withHistory('填色 · 区域 ' + id, () => { 写 fills; fillHistoryPush; applyPaint; })
```

【事实】把 `ensureBaseEdit` 放到写入之后，`baseEdit` 会等于"改后"的 `fills`，`fillAutoEditedIds` 恒为空 → 「手工改 N 处」永远不显示。`test-fill-reedit.cjs` 有一条断言专门锁这个顺序（装载 `onFillPickAt` 源码，检查 `ensureBaseEdit` 的调用位置先于 `fills[` 赋值）。

### 3.3 `sig` 失效时的兜底（D2 / R7）

```
ensureBaseEdit(t):
  if (!t.fill.auto) return null;
  if (!sigMatches(t.fill.auto)) {         // 派生参数变了：基准无意义
    t.fill.auto = null;                    // 只在这一种情况下允许由手填路径写 auto = null
    return null;
  }
  if (!t.fill.auto.baseEdit) t.fill.auto.baseEdit = { ...t.fill.fills };
  return t.fill.auto.baseEdit;
```

- `sigMatches` 是 `js/ui.js:1221-1232` 的既有实现（**目前在 ui.js 里**）。【决策】把它下沉到 `js/main.js`（`function fillSigMatches(item)`），`ui.js` 改为调 `handlers.fillSigMatches` 或 `NS.main` 导出，避免"模型层依赖 UI 层"。若下沉成本高于 0.2 人日，允许保留在 ui.js 并在 main.js 内**复制**一份，但必须在 PR 里注明"两份实现需同步"（见 R9）。

---

## 4. 迁移与兼容

### 4.1 读侧回落表

| 场景 | 判定 | 行为 |
| --- | --- | --- |
| `auto` 存在、无 `baseEdit` 键（一期落盘） | `auto.baseEdit === undefined` | `updateFill` 用 `autoBaseFromHistory` 推断；`ensureBaseEdit` 首次手填时补 `{ ...fills }`（那时 `fills` 仍是自动配色原样——**注意**：若用户在载入旧档后已手改过、但旧档没有 `baseEdit`，那么第一次手填会把"已含旧手改的 fills"当基准 → 「手工改」计数从 0 开始。这是**可接受降级**：旧档本来就没记录基准） |
| `auto` 存在、`baseEdit` 为 `{}`（异常数据） | `fillAutoEditedIds` 返回所有 fills 键 | 状态行显示"手工改 N 处"，点还原会得到空 fills。为避免：`onFillRevertToAuto` 在 `base` 键数为 0 且 `fills` 键数 > 0 时 **拒绝**并 toast「基准缺失，无法还原」 |
| `fill.history` 条目缺 `next` | `e.next === undefined` | `onFillUndo` 回写 `prev`；正向重做时该步视为 `'none'`（删区），并 toast 提示一次 |
| `fill.history` 条目缺 `autoBefore` | `e.autoBefore === undefined` | `false`（不参与基准推断） |
| `fill.history` 长度 > 500（手改极端场景） | 写入时截断 | 保留最新 500 条；更早的只能靠 Ctrl+Z（全局历史 `limit = 30`，见 §5） |
| 图案被重新导入（`replacePattern`） | 新 item | `fill.auto = null`、`history = []`（一期语义，天然兼容） |
| `fill.tool` 旧档只有 `'off'`/`'fill'` | 三态枚举 `'off' \| 'fill' \| 'eyedropper'`（总册 D7） | **读侧天然兼容**：旧值只有前两种，`'eyedropper'` 只可能由新代码写入，无需迁移脚本；非法值一律回落 `'off'` |
| `fill.history` 的条目结构 | 新增 `next/label/autoBefore` | 旧条目缺字段 → `next='none'`、`autoBefore=false`（§4.1） |

### 4.2 零变化声明

本方案**不修改任何落盘字段的既有键**，只**追加** `auto.baseEdit` 与 `history[i].next/label/autoBefore`。升级后打开旧快照：`fills` 不变、`auto.schemeId/seed/variant/syncMat/sig` 不变 → 画布逐像素一致。

---

## 5. 撤销粒度与历史栈

### 5.1 【事实】`js/history.js` 的合并规则

```js
// js/history.js:54-62
const now = Date.now();
const top = undoStack[undoStack.length - 1];
if (o && o.merge && top && top.label === label && now - top.t < MERGE_MS) {
  top.after = after; top.t = now; ...
}
undoStack.push({ id: ++seq, label, t: now, before, after });
```

- `MERGE_MS = 600`（`:9`）
- 判据只有两个：**标签相同** 且 **距上次提交 < 600ms**
- 没有 `key` 参数；`withHistory` 的 `opts` 全量透传给 `commit`（`js/main.js:2106-2116`）
- 撤销栈上限 `limit = 30`（`create` 默认值），超限 `shift` 最旧

### 5.2 本方案的粒度对照表

| 操作 | 标签 | `merge` | 结果 |
| --- | --- | --- | --- |
| 手填区域 3 | `填色 · 区域 3` | 是 | 1 条 |
| 600ms 内向区域 3 再点另一色 | `填色 · 区域 3` | 是 | 并入上条（双击误触只留 1 条） |
| 600ms 内点区域 4 | `填色 · 区域 4` | 是 | 新 1 条（标签不同） |
| 单色铺满 | `单色铺满` | 否 | 每次 1 条 |
| 填色·撤销 | `填色·撤销` | 是 | 连点「撤销」600ms 内合并为 1 条（预期：像退回一步） |
| 清空全部填色 | `清空全部填色` | 否 | 1 条 |
| 全部还原为自动配色 | `还原为自动配色` | 否 | 1 条 |
| 重新套用 | `重新套用自动配色` | 否 | 1 条 |
| 自动配色 / 亮度走向 | `自动配色 · <方案名>` / `自动配色 · <亮度>` | 否（一期既有） | 每次 1 条 |

> 【决策】撤销栈 `limit = 30` 不改：一次会话内连续手改 30 块以内都能撤回；超出的靠「还原为自动配色」一次回到底。把 `limit` 调大会让 `captureHistorySnapshot`（每步存全部图案的 `fills`）的内存线性上涨，收益低于成本。

### 5.3 测试可观测性

`history` 是 `js/main.js` 的模块内变量（`let history = null;`，`:115`），未导出。【建议】在 `NS.debug`（`:4230` 起已有该对象）里加一行 `historyStacks: () => (history ? history._stacks() : null)`，供 S3 与 `test-fill-reedit.cjs` 断言栈深度。该导出只读、不影响产品行为。

---

## 6. 文件级改动清单

### 现有文件

| 文件 | 改动 | 函数签名 | 风险 |
| --- | --- | --- | --- |
| `js/main.js` | 新增 8 个纯函数（§3.1）；`onFillPick` → `onFillPickAt`；改写 `onFillUndo` / `onFillClear` / `onFillAllWithColor`；`onAutoColor*` 补 `baseEdit: null`；新增 `onFillRevertToAuto` / `onAutoColorReapply`；`onFillTool` 扩三态（`'fill'`/`'eyedropper'`）；`handlers` 导出；`NS.debug.historyStacks` | `onFillPickAt(p, opts)`、`onFillTool(tool)`、`onFillRevertToAuto(itemId)`、`onAutoColorReapply(itemId)` | 高：动的是主写路径，必须逐条对齐 §3.2 顺序 |
| `js/ui.js` | `sigMatches` 下沉（或保留+同步）；`fillStatusText` 拼装（03 册） | — | 低 |
| `js/history.js` | **不改** | — | — |

### 新增文件

| 文件 | 核心 API | 说明 |
| --- | --- | --- |
| `test-fill-reedit.cjs` | `ok()` 断言 | 见 03 册 §7 的断言清单 |

---

## 7. 验收与风险

**本域验收（可由 `test-fill-reedit.cjs` 直接断言）**

| 编号 | 断言 |
| --- | --- |
| M1 | `ensureBaseEdit` 在 `fills` 未改前调用 → `baseEdit` 与调用当时 `fills` 深等 |
| M2 | 手填后 `auto` 非 null，`schemeId/seed/variant/sig` 四字段与手填前逐字段相等 |
| M3 | 手填后 `fillAutoEditedIds(t)` 恰好等于手填过的 id 集合 |
| M4 | `fills` 从 `baseEdit` 删掉一个键 → 该 id 计入 `edited` |
| M5 | `auto.baseEdit === null` 且 `history` 无 `autoBefore` 条目 → `autoBaseFromHistory` 返回 `null` |
| M6 | 旧条目 `{id, prev}` 经 `fillHistoryPop` 后 `onFillUndo` 仍能正确回写 |
| M7 | `history` 超 500 条 → 长度截到 500，保留最新一条 |
| M8 | 连点 3 个不同区域（> 600ms 间隔）→ `history._stacks().undo` 增 3 |
| M9 | 同区域 600ms 内点 2 次 → `undo` 只增 1 |
| M10 | `sig` 不匹配时 `ensureBaseEdit` 置 `auto = null` 并返回 `null`，但**不抛错**、后续写入照常 |

**风险**

| 编号 | 风险 | 缓解 | 兜底 |
| --- | --- | --- | --- |
| R9 | `sigMatches` 复制两份后漂移 | 优先下沉到 main.js；若复制，PR 里注明并在 `test-fill-reedit.cjs` 加一条"两份实现返回相同结果"的断言 | 保留 ui.js 原件，main.js 调 `NS.ui.fillSigMatches` |
| R10 | 旧档首次手填把"含旧手改的 fills"当基准 | 见 §4.1 第一行；状态行计数从 0 开始 | 用户可「重新套用」重建基准 |
| R11 | `baseEdit` 让每图案 `fills` 存两份（快照体积 +N 键） | 每键约 16 字节，120 键 ≈ 2KB/图案，20 图案 ≈ 40KB，远低于 `maxBytes`（`js/history.js:14` 的 4MB） | 超限时 `trim()` 自动丢弃最旧历史，不会崩 |

---

## 附：与现有代码的对接锚点

| 锚点 | 位置 |
| --- | --- |
| `onFillPick` 定义 | `js/main.js:3520-3549` |
| `onFillUndo` / `onFillClear` / `onFillAllWithColor` | `js/main.js:3551-3586` |
| `onAutoColor` / `onAutoColorVariant` / `onAutoColorMat` / `onCancelAutoColor` | `js/main.js:3592-3684` |
| `withHistory` | `js/main.js:2106-2117` |
| `captureHistorySnapshot` 的 `fill` 段 | `js/main.js:1993-1997` |
| `restoreHistorySnapshot` 的 `fill` 恢复 | `js/main.js:2053-2058` |
| `defaultFill` / `buildPatternItem` | `js/main.js:271-281`（`auto: null` 在 `:275`） |
| `history.create` 合并规则 | `js/history.js:44-68` |
| `sigMatches` | `js/ui.js:1221-1232` |
| `NS.debug` 导出处 | `js/main.js:4230` |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-02 | 初稿：`baseEdit` 契约、8 个纯函数、`history.js` 合并规则实测、迁移回落表、M1–M10 验收 |
| v1.1 | 2026-12-02 | 按用户拍板（吸管双入口）补充：`fill.tool` 三态读侧兼容、`onFillTool(tool)` 签名扩三态 |
