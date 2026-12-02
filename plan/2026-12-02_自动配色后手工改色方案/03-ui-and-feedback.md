# 03 · 面板与反馈（状态行、三枚新按钮、吸管入口、help / README / 测试改写）

> 文档状态：v1.1 草案（可评审）
> 定位：承接总册 §5.4（面板文案与控件）、§5.5（吸管双入口的 DOM 侧）、§5.6（闭环）
> 范围：只定义 DOM 结构、回填规则、文案与测试断言；**本文件不改任何应用代码**
> 与总册关系：总册 3.1 的 `AutoEditView` 派生展示与本册 2.2 的文案模板一一对应

---

## 0. 结论先行

1. 【事实】一期状态行只有三段文字、一个空提示、两枚按钮（`index.html:1094-1098`），**没有任何**"我改过哪些块"或"把我改的退回去"的入口。
2. 【决策】状态行改为"统计 + 自动配色 + 手工改 N 处（可点）"三段式，其中「手工改 N 处」是唯一的**就地还原**入口（不用找按钮）。
3. 【决策】另加三枚按钮：`#btn-auto-color-reapply`（重新套用）、`#btn-fill-reset-to-auto`（全部还原为配色）、**`#btn-fill-eyedropper`（吸管，用户 2026-12-02 拍板的双入口之一）**。
4. 【决策】`sig` 不匹配时**不再**把亮度按钮/方案卡置灰——那是"自动配色需要重算"的提示，不是"填色不能用"的判决（总册 G8）。
5. 【决策】`js/help.js` 的 `fill` 条目要新增两条"误用"：**区域检查器里的「颜色」不是填色**；**手改后保留自动配色标记**；并在"交互"段写清**右键吸色 + 吸管按钮**两种取色方式。

---

## 1. 现状基线（填色卡的 DOM 结构）

```html
<details data-panel="fill" id="fill-panel">          <!-- :1053 -->
  <summary>填色<span>按图案</span></summary>
  <div id="fill">
    <div class="sec-subtitle">一键自动配色</div>
    <div id="auto-color-schemes"></div>               <!-- :1059 -->
    <div id="auto-color-variants">均衡/更浅/更深</div><!-- :1062 -->
    <label><input id="chk-auto-color-sync-mat" checked> 同步全局材质</label>
    <button id="btn-auto-color-cancel">取消自动配色</button>
    <div id="auto-color-status">选择方案即…</div>       <!-- :1072 -->

    <div class="sec-subtitle">手工填色</div>            <!-- :1074 -->
    <button id="btn-fill-tool">填色</button>            <!-- :1076 -->
    <div id="fill-hint">开启后在画布上点击…</div>        <!-- :1078 -->
    <input type="color" id="fill-color">                <!-- :1081 -->
    <input id="fill-color-val" class="hex-input">       <!-- :1082 -->
    <select id="sel-fill-scheme"></select>              <!-- :1087 -->
    <div id="fill-swatches"></div>                      <!-- :1090 -->
    <button id="btn-fill-none">无颜色（透明）</button>    <!-- :1092 -->
    <button id="btn-fill-undo">撤销</button>             <!-- :1095 -->
    <button id="btn-fill-clear">清空全部填色</button>     <!-- :1096 -->
    <div id="fill-status">可填区域 — 个 · 已填 — 个</div><!-- :1098 -->
  </div>
</details>
```

| 问题 | 位置 | 后果 |
| --- | --- | --- |
| 状态行无"手工改"信息 | `:1098` + `js/ui.js:1181-1196` | 用户看不出哪些块是自己改的（断点 ②） |
| 无还原/重算入口 | 整张卡 | 只能「清空全部填色」重来 |
| `sig` 不匹配 → 亮度按钮全灰 | `js/ui.js:1250-1255`（`b.disabled = !auto \|\| !ok`） | 看上去整块坏了（断点 ①） |
| `fill-hint` 不提右键 | `:1078` + `js/ui.js:1197-1208` | 吸管功能没人发现 |
| 「撤销」与全局 Ctrl+Z 的关系不明 | `:1095` | 用户不知道哪个撤销能退回自动配色 |

---

## 2. 目标 DOM（增删表）

### 2.1 结构性改动

| # | 操作 | 目标 | 说明 |
| --- | --- | --- | --- |
| D1 | 新增 | `<div class="btn-row" id="auto-color-actions">` 内含 `<button id="btn-auto-color-reapply">重新套用</button>` 与 `<button id="btn-fill-reset-to-auto">全部还原为配色</button>` | 放在 `#auto-color-status` **之后**、`<div class="sec-subtitle">手工填色</div>` **之前**——归属"自动配色"这一组语义 |
| D2 | 改文案 | `#fill-hint` 的默认文本 | 见 §4.1 |
| D3 | 改内容 | `#fill-status` 的 `textContent` 改为由 JS 拼装（结构不变，仍是 `<div>`） | 见 §2.2 |
| D5 | **新增** | `#btn-fill-eyedropper`（「吸管」按钮）与 `#btn-fill-tool` 同一 `.btn-row` | 吸管双入口的工具按钮侧（02 册 §3.2）；`onFillTool('eyedropper')` |
| D4 | 不改 | 其余控件的 id 与位置 | 旧测试 `test-fill-migration.cjs:71-73` 断言 9 个 id 必须存在，一律保留 |

```html
<!-- 新增片段一：吸管按钮（index.html，替换原 #btn-fill-tool 的 .btn-row） -->
<div class="btn-row" id="fill-tool-row">
  <button type="button" class="btn" id="btn-fill-tool" title="填色：左键点封闭区域填入当前颜色；右键可临时吸色">填色</button>
  <button type="button" class="btn" id="btn-fill-eyedropper" title="吸管：左键点任意区域吸取它的颜色（不修改填色）；快捷键 I">吸管</button>
</div>

<!-- 新增片段二：还原 / 重算（index.html，插在 #auto-color-status 之后） -->
<div class="btn-row auto-color-actions" id="auto-color-actions">
  <button type="button" class="btn" id="btn-auto-color-reapply"
          title="按当前方案与亮度重新铺满全部区域（会覆盖手工改动，可撤销）">重新套用</button>
  <button type="button" class="btn" id="btn-fill-reset-to-auto"
          title="把手工改过的区域退回自动配色的颜色（可撤销）">全部还原为配色</button>
</div>
```

> **保留约束**：`#btn-fill-tool` 的 id 不变（旧断言依赖）；它原先的 `style="flex:1"` 改为由 `.btn-row` 的 flex 布局均分（`css/style.css:675` 的 `.btn-row` 已是 `display:flex; gap:8px`）。

### 2.2 状态行拼装规则（`fillStatusText(item)`）

| 情形 | 输出（精确文案） |
| --- | --- |
| 无目标（整体态） | `整体层没有填色：请点「图案 · N」卡的「参数」` |
| 目标无区域 | `当前图案没有可填的封闭区域` |
| 有区域、当前色为「无颜色」 | `可填区域 N 个 · 已填 M 个 · 当前：无颜色` |
| `auto === null` 且有填色 | `可填区域 N 个 · 已填 M 个` |
| `auto !== null` 且 `sig` 匹配、`edited.length === 0` | `可填区域 N 个 · 已填 M 个 · 自动配色：<方案名>（<均衡/更浅/更深>）` |
| `auto !== null` 且 `sig` 匹配、`edited.length > 0` | `可填区域 N 个 · 已填 M 个 · 自动配色：<方案名>（<亮度>）· 手工改 <k> 处`（「手工改 k 处」渲染为可点 span） |
| `auto !== null` 且 `sig` **不**匹配 | `可填区域 N 个 · 已填 M 个 · 自动配色需重新套用` |

- `<方案名>` 取 `NS.palettes.byId(auto.schemeId).name`，取不到时回落 `auto.schemeId`。
- `<亮度>` 映射与一期一致：`0 → 均衡`、`1 → 更浅`、`2 → 更深`（`js/ui.js:1187`）。
- 「手工改 k 处」的 span：`<span class="fill-status-link" role="button" tabindex="0">手工改 k 处</span>`，`title="点击退回自动配色的颜色（也可 Ctrl+Z 逐块撤回）"`。
- 【决策】状态行**单行截断**（`white-space: nowrap; overflow: hidden; text-overflow: ellipsis`），完整信息靠 `title` 属性；避免浮窗被撑宽。

### 2.3 三枚按钮的启用条件（`updateAutoColor` / `updateFill` 内统一计算）

| 按钮 | enabled 条件 | disabled 时的 `title` |
| --- | --- | --- |
| `#btn-auto-color-reapply` | `auto !== null` **且** `NS.colorize` 存在 **且** `region.count > 0`（**不**要求 `sig` 匹配——正是为了修复失配态） | `仅自动配色后可重新套用` / `该图案没有可填区域` |
| `#btn-fill-reset-to-auto` | `auto !== null` **且** 存在可用基准（`auto.baseEdit` 或 `autoBaseFromHistory`）**且** `fillAutoEditedIds().length > 0` | `没有需要还原的手工改动` |
| `#btn-fill-eyedropper`（新） | 与 `auto` 无关；只要求目标图案存在且 `region.count > 0` | `当前图案没有可填的封闭区域`。**高亮**：`tool === 'eyedropper'` 时加 `.primary` |
| `#btn-fill-tool`（既有） | 同左；**高亮**改为 `tool === 'fill'` 时加 `.primary`（一期为 `=== 'fill'`，语义不变） | `当前图案没有可填的封闭区域` |

### 2.4 「取消自动配色」≠「全部还原为配色」≠「撤销」

| 动作 | 改什么 | 手改色的去处 | 进历史 |
| --- | --- | --- | --- |
| 取消自动配色（既有） | `auto = null` | **保留**（视觉完全不变） | 否（一期语义不改） |
| 全部还原为配色（新） | `fills = base`、`auto.baseEdit = null` | **退回**自动配色色 | 是（1 条） |
| 重新套用（新） | `fills = colorize(...)`、`auto.baseEdit = null` | **被覆盖** | 是（1 条） |
| 填色 · 撤销（既有） | 回退 `fill.history` 最后一条 | 最后一块退回 | 是（1 条） |

> 【决策】「取消自动配色」保持"只脱标记不改颜色"，因为它已在 `js/help.js:37` 的文案里承诺过（"手工改任何一个区域后会自动取消「自动配色」标记（颜色保留）"）——**该句在 v1.0 起不再成立**（手改不再取消标记），改为见 §4.2 的新表述。

### 2.5 `sig` 失配时的 UI 降级（修复断点 ①）

| 控件 | 一期行为 | 本方案行为 |
| --- | --- | --- |
| 20 张方案卡 | `disabled = noRegion \|\| !NS.colorize`（不随 `ok` 变） | **不变** |
| 3 个亮度按钮 | `disabled = !auto \|\| !ok`（**失配即全灰**） | `disabled = !auto \|\| !NS.colorize`；失配时**不再置灰**（点了就走「重新套用」重算） |
| 方案卡高亮 | `auto && ok && schemeId 相同` | **不变**（失配时不高亮，符合"当前显示的不是这个方案的结果"） |
| `#auto-color-status` | 「自动配色需重新套用：图案或方案已变化，点任一方案重算。」 | 追加一句：「也可以直接手工改色，改完点「重新套用」重新铺满。」 |
| `#btn-auto-color-reapply` | 不存在 | 失配时**启用**且加 `.primary` 视觉强调 |

---

## 3. 事件接线（`init()` 内新增，全部用 `addEventListener` 一次注册）

| 元素 | 事件 | 回调 | 备注 |
| --- | --- | --- | --- |
| `#btn-auto-color-reapply` | `click` | `handlers.onAutoColorReapply(state.editPatternId \|\| null)` | 与既有 `#btn-auto-color-cancel`（`js/ui.js:2634-2635`）同一段代码 |
| `#btn-fill-reset-to-auto` | `click` | `handlers.onFillRevertToAuto(state.editPatternId \|\| null)` | 同上 |
| `#fill-status` | `click`（委托） | 命中 `.fill-status-link` → `handlers.onFillRevertToAuto(...)` | 只注册一次；span 每次回填重建，事件在父节点上委托 |
| `#fill-status` | `keydown`（委托，`Enter`/`Space`） | 同上 | 可访问性：span 带 `role="button" tabindex="0"` |
| `#btn-fill-eyedropper` | `click` | `handlers.onFillTool('eyedropper')` | 与既有 `#btn-fill-tool`（`js/ui.js:2637`）并排注册 |

> 【事实】现有 `handlers.onCancelAutoColor(null)` 传 `null` 表示"用 `editFillTarget()`"（`js/main.js:3676`）。新增两个 handler 沿用同一签名：`itemId ? patternById(itemId) : editFillTarget()`。

---

## 4. 文案（help.js 与 hint 全文）

### 4.1 `#fill-hint`（`js/ui.js:1197-1208` 的改写）

| 状态 | 文案 |
| --- | --- |
| 无目标 | `填色只对单个图案生效。`（不变） |
| 无区域 | `图案中没有被线条完全围合的空白区域（或区域过小被忽略）。`（不变） |
| 工具关闭 | `点击「填色」进入填色模式，或点「吸管」吸取颜色；自动配色之后也可以直接点某块改色（每次改动都能 Ctrl+Z 撤回）。` |
| 填色工具开启 + 普通色 | `左键点封闭区域填入当前颜色；右键点任意区域可取色（不修改填色，只换当前色）。` |
| 填色工具开启 + 无颜色 | `无颜色模式：左键点已填面域可清除填充（透出底层），线条材质不受影响。` |
| **吸管工具开启** | `吸管：左键点任意区域吸取它的颜色（不修改填色），可连续取色；取完点「填色」再左键点区域即可填入。再点「吸管」或按 Esc 退出。` |

### 4.2 `js/help.js` 的 `fill` 条目（三处改写）

**`what`（作用）** 补充一句：

> 自动配色之后仍可继续手工改任意区域：改动**不会**取消自动配色标记，面板会显示「手工改 N 处」，可逐块 `Ctrl+Z`、也可一键退回自动配色的颜色。

**`how`（交互）** 改写为：

> ……手工填色：点「填色」后在画布上左键点封闭区域；鼠标悬停时当前区域会出现橙色描边；**取色有两种方式**——① 填色模式下**右键**点任意区域（临时吸管，取完仍可继续填色）；② 点「吸管」按钮或按 `I` 进入吸管模式，左键点任意区域连续取色（再点「吸管」或按 `Esc` 退出）。取色只换当前颜色、**不改**填色；色块普通点击 = 换当前颜色，Shift+点击 = 用该色铺满全部可填区域；选中「无颜色」再点击已填区域即清除填充。自动配色之后手工改过的区域，状态行会显示「手工改 N 处」——点它可以一次退回自动配色的颜色；点「重新套用」会按当前方案重新铺满（覆盖手改）；点「取消自动配色」只是去掉标记，颜色全部保留。撤销：每次手工改色都是独立的一步，`Ctrl+Z` 逐步撤回；「填色 → 撤销」按钮只回退最后一次填色。

**`mis`（误用）** 改写两条、新增两条：

> 只有被线条完整围合的空白区可填（贴边区域与过小碎屑不可填）；手工改色**保留**自动配色标记，面板显示「手工改 N 处」，需要退回时点它或「全部还原为配色」；自动配色是平涂色、不受材质光照影响；勾选「同步全局材质」时，自动配色区域使用固定金色材质，避免换整体材质时配色观感突变。**注意：右侧「区域」检查器里的「颜色」和本卡填色不是一回事**——检查器的颜色走区域覆盖色（影响该区域的材质基色），填色走填色贴图；两者互不影响，想改"某块的平涂色"请用本卡的填色。色板只有 8 色：某个区域的邻居超过 8 个时无法保证全部不同色（极复杂的图案才会遇到）。

### 4.3 `README.md` 的填色章节

在「区域填色」小节末尾追加一段（用词与上面统一）：

> **自动配色后继续改色**：自动配色只是"一键铺底"，之后可以逐块手工改：点到哪改哪，每次改动都是一步独立的撤销；面板状态行会显示「手工改 N 处」，点它可一次退回自动配色的颜色，「重新套用」会按当前方案重铺。取色有两条路：填色模式下**右键**画布任意区域（临时吸管），或点「吸管」按钮（快捷键 `I`）后**左键**点区域连续取色——两者都只换当前色、不改填色。

---

## 5. 样式（`css/style.css`）

```css
/* 状态行：单行截断 + 可点的「手工改 N 处」 */
#fill-status { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.fill-status-link {
  color: var(--accent); text-decoration: underline; cursor: pointer;
  text-underline-offset: 2px;
}
.fill-status-link:hover { filter: brightness(1.15); }
.fill-status-link:focus-visible { outline: 1px solid var(--accent); outline-offset: 2px; border-radius: 3px; }

/* 两枚新按钮与既有 .btn-row 一致，仅让「重新套用」在失配时更显眼 */
#btn-auto-color-reapply.primary { border-color: var(--accent); color: var(--accent); font-weight: 600; }

/* 吸管按钮与填色按钮并排均分，高亮沿用 .btn.primary 既有样式 */
#fill-tool-row { display: flex; gap: 8px; }
#fill-tool-row .btn { flex: 1; }
```

- 【事实】`--accent` / `--border` / `--panel-2` 等变量在 `css/style.css` 顶部已定义（`:575-608` 的自动配色样式直接使用它们），不新增颜色变量。

---

## 6. UI 文件的改动清单

| 文件 | 改动 | 风险 |
| --- | --- | --- |
| `index.html` | 新增 `#auto-color-actions` 两枚按钮（`:1072` 之后）、`#btn-fill-eyedropper`（与 `#btn-fill-tool` 同排） | 低 |
| `js/ui.js` | `updateFill` 的 `fill-status` 段改为 `fillStatusText(item)`；`fill-hint` **四**分支；两工具按钮的 `primary` 各自高亮；`updateAutoColor` 的 `b.disabled` 判据改、新增两按钮启用逻辑与 `.primary` 切换、失配文案追加；`init` 新增 5 处事件 | 中：`updateFill` 每帧都可能被调用，拼装函数必须纯读、不得触发写 |
| `css/style.css` | 状态行截断 + `.fill-status-link` + `.primary` | 低 |
| `js/help.js` | `fill` 条目三段改写 | 低 |
| `README.md` | 追加一段 | 低 |

---

## 7. 测试改写（`test-fill-migration.cjs` §F8/F9）

【事实】现有断言（`:74-76`）：

```js
const pick = (main.match(/onFillPick\(p\) \{[\s\S]*?\n    \},/) || [])[0] || '';
ok(pick.length > 0 && !/topPatternAt\(/.test(pick), 'onFillPick 不取画布命中项（F8）');
ok(/const t = editFillTarget\(\);/.test(pick), 'onFillPick 目标 = editFillTarget()（F9）');
```

改写后（**行为断言**，不再依赖方法体形状）：

| 编号 | 新断言 | 手段 |
| --- | --- | --- |
| F8' | `onFillPick` 是 `onFillPickAt` 的封装：`/onFillPick\(p\) \{[\s\S]{0,200}onFillPickAt\(p/` | 源码 |
| F9' | `onFillPickAt` 的取点走 `pickFillTarget(`，且**不**出现 `topPatternAt(`、`patternById(` 决定目标 | 源码 |
| F9'' | 装载 `onFillPickAt` 到 vm，桩 `pickFillTarget` 返回"命中图案 B 的 id=3"，桩 `editFillTarget` 返回图案 A → 断言写入的是 **A** 的 `fills`（行为） | vm |
| F9''' | `pickFillTarget` 内部调用 `editFillTarget()` 且不调用 `topPatternAt` | 源码 |

`js/help.js` / `README.md` 的文案一致性：`test-docs-consistency.cjs` 目前只校验 `plan/2026-11-27_...`（`:19-20`），**不**覆盖本方案目录，因此不新增文档一致性断言；改由本册 §8 的手测清单兜底。

---

## 8. 验收与风险

**本域验收**

| 编号 | 断言 |
| --- | --- |
| U1 | 自动配色 + 手改 2 块 → `#fill-status.textContent` 含 `自动配色：` 且含 `手工改 2 处` |
| U2 | 点击 `.fill-status-link` 触发 `onFillRevertToAuto`，`fills` 回到基准 |
| U3 | `auto.baseEdit === null` 且无基准 → `#btn-fill-reset-to-auto.disabled === true` |
| U4 | `sig` 失配 → 3 个亮度按钮 `disabled === false`、`#btn-auto-color-reapply.disabled === false` 且带 `primary` 类 |
| U5 | 9 个既有控件 id 全在（`test-fill-migration.cjs:71-73` 原样通过）；新增 `#btn-fill-eyedropper`、`#btn-auto-color-reapply`、`#btn-fill-reset-to-auto` |
| U6 | `#fill-hint` 在填色工具开启时文本含「右键」，在吸管工具开启时文本含「连续取色」 |
| U7 | `help.js` 的 `fill.mis` 含「区域」检查器提示与「保留自动配色标记」表述；`fill.how` 同时提到「右键」与「吸管」 |
| U8 | `#btn-fill-eyedropper` 在 `tool === 'eyedropper'` 时带 `.primary`，此时 `#btn-fill-tool` **不带** |

**风险**

| 编号 | 风险 | 缓解 | 兜底 |
| --- | --- | --- | --- |
| R15 | 状态行单行截断后用户看不到「手工改」链 | 「手工改 N 处」放在**最右**、着色强调；且 `title` 有全文；另有按钮兜底 | 若实测仍被截断 → 状态行改为两行（`#fill-status` 放下 `white-space: normal`），影响面仅 CSS |
| R16 | `updateFill` 每次调 `fillAutoEditedIds`（O(N)，N ≤ 120） | 120 次字符串比较约微秒级；且 `updateFill` 只在写路径后调用，不在每帧 | 加 1 帧缓存（`t.fill._editedCache` + `fills` 版本号），本版不做 |
| R17 | 新按钮 id 与旧测试的正则冲突 | 新增 id 全部前缀 `auto-color-` / `fill-reset-` / `fill-eyedropper`，与既有 9 个 id 不重叠 | — |
| R18 | `#btn-fill-tool` 去掉内联 `flex:1` 后与吸管按钮排版错位 | 改为 `#fill-tool-row .btn { flex: 1 }`，两者各占一半 | 若浮窗过窄 → 改两行堆叠（`.btn-row { flex-wrap: wrap }`） |

---

## 附：与现有代码的对接锚点

| 锚点 | 位置 |
| --- | --- |
| `updateFill` | `js/ui.js:1145-1210` |
| 状态行拼装 | `js/ui.js:1181-1196` |
| `fill-hint` 分支 | `js/ui.js:1197-1208` |
| `updateAutoColor` | `js/ui.js:1234-1279` |
| `sigMatches` | `js/ui.js:1221-1232` |
| 自动配色事件注册段 | `js/ui.js:2602-2640` |
| 填色按钮注册段 | `js/ui.js:2637-2640` |
| 填色卡 DOM | `index.html:1053-1101` |
| `#fill-status` | `index.html:1098` |
| `help.js` `fill` 条目 | `js/help.js:32-38` |
| 待改写的断言 | `test-fill-migration.cjs:74-76` |
| 自动配色样式 | `css/style.css:577-608` |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-02 | 初稿：状态行三段式、两枚新按钮与启用条件、四动作语义对照、`sig` 失配降级、help/README 全文、`test-fill-migration.cjs` F8/F9 改写方案、U1–U7 验收 |
| v1.1 | 2026-12-02 | 按用户拍板加入**吸管工具按钮**：新增 `#btn-fill-eyedropper` DOM 与启用/高亮规则、`fill-hint` 第四分支（吸管态）、`help`/`README` 改写为双入口表述、CSS `#fill-tool-row`、U5/U6/U7 扩写与 U8 新增、R18 |
