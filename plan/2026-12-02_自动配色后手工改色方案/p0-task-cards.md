# P0 任务卡（可直接开工）

> 对应总册 §5 的 P0 阶段：**契约与纯函数**。P0 结束必须能通过总册阶段门 `G-P0`。
> 每张卡都是「一个开发者、一个提交」可完成的粒度；卡与卡之间的依赖见文末依赖图。
> 所有行号以 2026-12-02 的 `main` 为准（`js/main.js` 4262 行、`js/ui.js` 2962 行、`js/renderer.js` 1282 行）。

---

## P0-1 取点收敛：`pickFillTarget` + `uvToRegionId` + 失败码

**目标**：左键填色、悬停高亮、右键吸管共用同一份"屏幕坐标 → 区域 id"实现，并能区分四类失败。

**根因**（【事实】，均已核对）：
- `js/main.js:3523-3531`：`onFillPick` 内联 `screenToSdfUv → badgeToLayerUv → uvTransform → regionAt` 四步。
- `js/main.js:2714-2724`：`pickRegion` 是同构的第二份实现（目标是 `activePattern()` + `regionGraph`）。
- `js/main.js:3532-3534`：三类失败合并成同一句 toast。

**改动文件**

| 文件 | 改动 |
| --- | --- |
| `js/main.js` | 新增 `fillToolActive(item)`（`tool === 'fill' \|\| tool === 'eyedropper'`）、`uvToRegionId(sdf, regionLike, layerUv, at)`、`pickFillTarget(x, y)`、`toastFillPickError(code, mode?)`；`pickRegion` 改为调用 `uvToRegionId` |
| `js/main.js` | `NS.debug`（`:4230`）导出 `pickFillTarget`、`uvToRegionId`，供测试装载 |

> 【事实】一版草稿用的是 `fillToolOn(item)`（仅判 `'fill'`）。按用户 2026-12-02 的拍板（吸管双入口），工具状态扩为三态，此函数改名为 **`fillToolActive`** 并接受 `'fill'`/`'eyedropper'` 两种；**不要再**新增一个只判 `'fill'` 的同名近义函数（会让"工具开着但悬停不高亮"再现）。

**步骤**

1. 新增 `fillToolActive(item)`：`!!(item && item.fill && (item.fill.tool === 'fill' || item.fill.tool === 'eyedropper'))`。
2. 新增 `uvToRegionId(sdf, regionLike, layerUv, at)`：内部只做 `NS.regionFill.uvTransform` 的仿射与 `at(regionLike, u, v)` 调用（02 册 §2.2）。
3. 新增 `pickFillTarget(clientX, clientY)`，按 02 册 §2.1 的 6 步实现；每步失败返回对应 `error` 码；整体包 `try/catch`，异常返回 `{ error: 'outside-pattern' }` 并 `console.warn`。
4. `pickRegion`（`:2714`）改为：取 `ap`/`sdf`/`regionGraph` 后 `return uvToRegionId(ap.sdf, ap.regionGraph, suv, NS.regionize.regionAt)`。
5. 新增 `toastFillPickError(code, mode?)`，文案表见 02 册 §2.3；`mode === 'sample'` 时把「不是封闭区域」类文案换成「该位置没有可吸取的颜色」。
6. `NS.debug` 增加两个只读导出。
7. **同时**把 `js/main.js:3532` 的 `onFillPick` 前置改掉：`tool !== 'fill'` 才 return（⚠️ 02 册 §3.4）；此步与 P0-3 有交叠，若 P0-3 已先落地则以 P0-3 为准。

**验收（可测）**

- `pickFillTarget` 对 `no-target / no-region / outside-pattern / id0` 四类输入分别返回四个不同 `error` 码且不抛错（P1）。
- 同一夹具下 `pickFillTarget(...).id === pickRegion(...)`（P2）。
- `node test-region.cjs`、`node test-pattern-edit-target.cjs` 全绿（`pickRegion` 已改）。

**测试**

- 新增到 `test-fill-reedit.cjs` 的 `P1` / `P2` 两组断言。

**风险**：`regionAt` 的两次调用签名不同（`js/region-fill.js:144` 的 `regionAt(region, u, v)` 与 `js/regionize.js:343` 的 `regionAt(rg, u, v)`）——第 4 个参数 `at` 就是为了消化这个差异，**不要**把两个 `regionAt` 合并。

**并行**：与 P0-2、P0-3 无冲突（不同函数）；但会改 `NS.debug`，与 P0-3 改同一对象 → **串行**在 P0-3 之前，或约定 `NS.debug` 的两个键名互不覆盖。

---

## P0-2 模型契约：`auto.baseEdit` + 六个纯函数

**目标**：自动配色结果可被"基准化"，从而识别哪些块被手工改过。

**根因**（【事实】）：`js/main.js:3617-3619` 构造 `auto` 时没有基准字段；`js/main.js:3546` 手改直接把 `auto = null`，无从判断"改了哪几块"。

**改动文件**

| 文件 | 改动 |
| --- | --- |
| `js/main.js` | 新增 `isAutoBase`、`fillAutoEditedIds`、`autoBaseFromHistory`、`ensureBaseEdit`、`fillHistoryPush`、`fillHistoryPop`、`regionKindLabel`；`onAutoColor`（`:3617`）与 `onAutoColorVariant`（`:3656`）构造/更新 `auto` 时补 `baseEdit: null` |
| `js/main.js` | `NS.debug` 导出上述纯函数（与 P0-1 合并到同一提交或约定键名） |

**步骤**

1. 实现 01 册 §3.1 的 7 个函数（严格按表里的签名与复杂度）。
2. `ensureBaseEdit` 必须包含 01 册 §3.3 的 `sig` 失配兜底（失配 → `auto = null` 并返回 `null`）。
3. `onAutoColor` 的对象字面量加 `baseEdit: null`。
4. `onAutoColorVariant` 的 `Object.assign({}, t.fill.auto, {...})` 追加 `baseEdit: null`。
5. `buildPatternItem` 的 `defaultFill()`（`:271-281`）无需改（`auto: null` 已存在）。

**验收（可测）**

- M1–M7（01 册 §7）：基准快照时序、手改后 `auto` 四字段不变、`edited` 集合、删除键也计入、旧栈推断、旧条目兼容、500 条截断。
- `node test-auto-color.cjs` 全绿（`auto` 新增键不影响既有断言）。

**测试**：`test-fill-reedit.cjs` 的 `M1`–`M7`。

**风险**：`fillSigMatches` 目前在 `js/ui.js:1221-1232`。若下沉到 main.js，会动 ui.js 的一处调用 → 需同时跑 `test-ui-shell.cjs`。**允许**先复制，PR 注明（01 册 R9）。

**并行**：可与 P0-1 并行（函数不重叠）；`NS.debug` 导出需协调。

---

## P0-3 撤销粒度：`onFillPickAt` + 四处写路径统一走 `withHistory`

**目标**：每次手工改色 = 1 条可撤销；不同区域不合并；「填色·撤销」与全局历史一致。

**根因**（【事实】，含实测）：
- `js/main.js:3547-3548`：`fill.history.push` 后只 `applyPaint`，**未** `withHistory`。
- `js/main.js:3551-3557`：`onFillUndo` 只 `pop` 局部栈。
- `js/history.js:56`：合并判据 `top.label === label && now - top.t < 600`，**无 key**。实测：同标签连点 3 个不同区域 → 栈长 1；不同标签 → 栈长 3。

**改动文件**

| 文件 | 改动 |
| --- | --- |
| `js/main.js` | `onFillPick` → `onFillPickAt(p, opts)`（封装保留 `onFillPick`）；改写 `onFillUndo` / `onFillClear` / `onFillAllWithColor`；`handlers` 导出 `onFillPickAt` |
| `js/main.js` | `NS.debug.historyStacks: () => (history ? history._stacks() : null)` |

**步骤**

1. `onFillPick(p)` 改为 `onFillPickAt(p, {})`。
2. `onFillPickAt(p, opts)` 按总册 §4.2 的 8 步实现；**`ensureBaseEdit` 必须先于 `fills` 写入**（01 册 §3.2）。
3. 标签 = `'填色 · 区域 ' + id`；`opts.force` 为真时跳过 `tool === 'off'` 检查（供将来批量/测试用）。
4. 删除 `t.fill.auto = null;` 这一行（改为由 `ensureBaseEdit` 的失配兜底负责置空）。
5. `onFillUndo`：先 `fillHistoryPop`，再 `withHistory('填色·撤销', …)` 回写 + `applyPaint`。
6. `onFillClear` / `onFillAllWithColor`：写操作移入 `withHistory` 的 `fn` 内；`auto` 仍置 `null`（"清空"语义 = 彻底回到手填前）。
7. 加 `historyStacks` 只读导出。

**验收（可测）**

- M8：连点 3 个不同区域（> 600ms 间隔）→ `undo` 增 3。
- M9：同区域 600ms 内点 2 次 → `undo` 只增 1。
- 手改后 `auto !== null` 且 `sig` 匹配（S2）。
- 手改不改邻块（S1）。

**测试**：`test-fill-reedit.cjs` 的 `M8`/`M9` + 行为组。

**风险**：**最高**。`onFillPickAt` 是主写路径，任何顺序错误都会导致"改了不生效"或"撤销退太多"。必须逐条对照 01 册 §3.2 的代码骨架。

**并行**：依赖 P0-1（用 `pickFillTarget`）与 P0-2（用 `ensureBaseEdit` / `fillHistoryPush`）→ **串行**在两者之后。

---

## P0 依赖图

```
P0-1 取点收敛 ──┐
                 ├──► P0-3 撤销粒度 ──► （P0 出口）
P0-2 模型契约 ──┘
        ▲
        └── 与 P0-1 可并行；两者共同修改 NS.debug 时需串行或约定键名
```

---

## P0 退出标准（逐条可验）

- [ ] `node test-fill-reedit.cjs` 的 `P*` 与 `M*` 共 20 条断言全绿（P1–P10 计 10 条，M1–M9 计 9 条，加 1 条"`ensureBaseEdit` 先于写入"）。
- [ ] `node test-auto-color.cjs`、`node test-region.cjs`、`node test-pattern-edit-target.cjs`、`node test-boot-smoke.cjs` 全绿。
- [ ] `pickFillTarget` 在 `js/main.js` 中只有 **1** 处实现（`grep -c "function pickFillTarget"` = 1），`uvTransform` 的仿射在 `onFillPickAt` / `onHover` 中**无**内联副本。
- [ ] `onFillPickAt` 函数体内**不含** `t.fill.auto = null`；前置判断为 `tool !== 'fill'` 就 return。
- [ ] 工具判定函数只有 **1** 个（`fillToolActive`），且同时覆盖 `'fill'` 与 `'eyedropper'`。
- [ ] 手工填色标签形如 `'填色 · 区域 '`，且没有跨区域共用的固定标签。
- [ ] 手工改 3 块后 `auto !== null` 且 `sig` 仍匹配。
- [ ] 以 2026-12-02 前的旧快照载入 → 画布逐像素一致（截图对比）。
