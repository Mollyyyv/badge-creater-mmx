# 02 · 填色板块迁移与参数面板状态（pattern-fill-panel）

> 文档状态：v1.0（可评审）
> 定位：承接总册 D3/D4/D5/D10 与第 5 章 5.2、5.5、5.6、5.7 的可实现投影
> 范围：面板的**节点归属、页签状态机、目标解析、填色用途链、版式与文案**；不定义配色算法（见 03）
> 与总册关系：状态字段以总册 §3.1 为准；本册只补充 DOM 结构与交互细节

---

## 0. 结论先行

1. **四张卡，两个宿主，零复制**：`shape`、`fill` 两张卡只存在于「图案 · N」的浮窗；`mat`、`tex` 两张卡只存在于「图案层整体」的浮窗；四张卡是**唯一实例**，靠 `moveParamsToSlot` 移动节点（不 clone、不 `innerHTML`）。
2. **页签状态机只有一个真源**：`state.patternPanel.tab ∈ {'compose','fill'}`；整体态强制 `'compose'` 且「填色」页签按钮 `disabled + hidden`。
3. **填色有且只有一个目标**：`editFillTarget()` = 图案态下 `editPatternId` 指向的图案；它在 `onOpenLayerParams` 时被钉住，**不随画布点击改变**，避免"点 A 填到 B"。
4. **整体态不存在填色**：`#fill` 卡不在整体浮窗里，也不在「素材与参数」页次里（`#param-stash`）；整体态没有任何入口能触发 `onFillTool/onFillPick`。
5. **区域拾取模式的唯一写入口**：`onPatternPanelTab(tab)`，`regionPickMode` 由它单向派生（不再是 `onParam('regionPickMode', …)` 直写）。

---

## 1. 现状基线

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 卡归属 | `LAYER_PARAM_PANELS.pattern = ['shape','region','mat','tex']`，`shape` 卡内同时含构图与 `#fill` | `js/ui.js:1861`、`index.html:1051-1089` | 填色出现在整体浮窗里（需求 ① 的原始现象） |
| 参数入口 | 图案卡只有置顶/置底/眼睛/删除，**没有「参数」** | `js/layer-stack.js:376-424` | 无法"从图案小图层的参数入口进入"（需求 ②） |
| 浮窗目标 | `showLayerParams('pattern')` 固定挂整体组 | `js/ui.js:1911-1924` | 图案态无独立浮窗 |
| 页签状态 | 选中态只反映在 DOM 的 `.active` 类；`regionPickMode` 由点击时 `onParam` 直写 | `js/ui.js:2260-2277` | 无真源：重开浮窗后页签不会恢复到上次、快照后不还原 |
| 当前填色 | 模块级 `currentSchemeId = 'china'` 闭包；初值取 `activePattern()` | `js/ui.js:2282-2306` | 切换图案后"当前颜色"和"配色方案页签"会串 |
| 填色目标 | 六个 handler 全部 `activePattern()`；`onFillPick` 在 `onCanvasPick` 里先命中再填 | `js/main.js:2979-3050`、`js/main.js:3059-3069` | 填色会写到"画布命中的那个图案"，而不是"面板里选中的那个" |
| `#fill` 的启用条件 | `disabled = noRegion \|\| !patternMode` | `js/ui.js:1074-1084` | 与"面板目标"无关 |
| 空色选项 | `#btn-fill-none` 是**独立按钮**，不参与 `#fill-color`/`#fill-color-val` 的互斥状态 | `index.html:1081`、`js/ui.js:1086-1095` | 整体态移除填色后，"无颜色"会变成一个无处安放的按钮 |

---

## 2. 数据模型

### 2.1 新增状态（唯一真源）

```ts
interface PatternPanelState {
  tab: 'compose' | 'fill';             // 默认 'compose'
  slot: 'stash' | 'drawer';            // 四卡当前挂载处（默认 'stash'）
  itemColor: Record<string, string>;   // 图案 id → '#rrggbb' | 'none'；缺省 '#c0392b'
  schemeId: 'china'|'cyberpunk'|'morandi'|'macaron'|'metal';  // 手工取色的 swatch 页签
  autoSig: string;                     // 自动配色显示态镜像（真值在 item.fill.auto.sig）
}

type EditPatternId = string | null;    // 面板目标（图案态 = 该图案 id）
```

### 2.2 派生关系表

| 派生值 | 公式 | 谁写 | 谁读 |
| --- | --- | --- | --- |
| `regionPickMode` | `patternPanel.tab === 'fill' && patternEditTarget === 'item'` | 仅 `onPatternPanelTab`（及 `openLayerParams` 打开图案态时） | `onCanvasPick`、`onHover` |
| `editFillTarget()` | `patternById(state.editPatternId)`（悬空返回 `null`） | 由 `openLayerParams`/`closeLayerParams`/`removePattern` 维护 `editPatternId` | `updateFill`、6 个填色 handler、`onFillPick` |
| 面板回显的「当前色」 | `patternPanel.itemColor[target.id] ?? '#c0392b'` | `onPatternFillColor`、`onFillUndo`（不写）、重置 | `updateFill` |
| `#btn-fill-none.primary` | `当前色 === 'none'` | 读派生 | — |
| `#shape-tab-fill` 可见/可用 | `patternEditTarget === 'item' && !!editFillTarget()` | 由 `applyPatternPanelTab` 维护 | — |

### 2.3 约束

| 字段 | 约束 | 失败处理 |
| --- | --- | --- |
| `patternPanel.tab` | `compose`/`fill` | 非法 → `compose` |
| `patternPanel.tab` 与 `patternEditTarget` | `'group'` 时必为 `compose` | 强制回 `compose` |
| `editPatternId` | `null` 或有效 id | 悬空 → `null` + `patternEditTarget='group'` |
| `itemColor[id]` | `#rrggbb` 或 `none` | 非法 → `'#c0392b'` |

---

## 3. 关键流程

### 3.1 打开图案项浮窗（`onOpenLayerParams(itemId)`）

| 步骤 | 做什么 | 约束 |
| --- | --- | --- |
| 1 | `patternById(id)` 命中？ | 未命中 → `closeLayerParams()` |
| 2 | 写目标四字段：`paramsLayerId=id`、`patternEditTarget='item'`、`activePatternId=id`、`editPatternId=id` | 四个字段必须**同一次**写入（任何一个单独写都会造成悬空） |
| 3 | `patternPanel.tab='compose'`、`regionPickMode=false` | 每次打开回到构图页签（与"每次点参数都是这个控件"一致） |
| 4 | `histFlush()`：把当前拖拽事务收尾（`flushDragHistory`，已有） | 防止上一个手势的 merge 历史吃到本次写入 |
| 5 | `NS.ui.showLayerParams('pattern:' + id)` | UI 内部再 `moveParamsToSlot` |
| 6 | `NS.ui.updateLayerStack()` 让卡片出现 `params-open` 类 | 同名徽标只在当前那张卡上 |

### 3.2 打开整体浮窗（`onOpenLayerParams('pattern')`）

| 步骤 | 做什么 |
| --- | --- |
| 1 | `paramsLayerId='pattern'`、`patternEditTarget='group'`、**`editPatternId=null`** |
| 2 | `patternPanel.tab='compose'`、`regionPickMode=false` |
| 3 | `showLayerParams('pattern')` → `moveParamsToSlot('pattern')` 挂 `[shape, mat, tex]` |
| 4 | `updateTransforms()` + `updateMat()` + `updateTexVisibility()` + `updatePatternScopeBadges()` |

> **关键**：`editPatternId` 在整体态必须置 `null`（不是"留着上一个图案"）。否则 `onFillPick` 仍会指向旧图案——这就是"整体态不存在填色"的实现保证（总册 G2）。

### 3.3 参数卡归属（`moveParamsToSlot` 三分支）

```js
function moveParamsToSlot(layerId) {
  // layerId: 'base' | 'pattern' | 'pattern:<itemId>' | <textLayerId>
  const slot = $('layer-param-slot');
  if (!slot) return null;
  while (slot.firstChild) stashNode(slot.firstChild);   // 先把 slot 内全部退回 stash（已有行为）

  if (layerId === 'base')      { slot.appendChild(paramPanelNode('base')); return …; }
  if (layerId === 'pattern')   { const g = ensurePatternGroup(); slot.appendChild(g); return g; }
  if (isPatternItemId(layerId)) {
    const g = el('div', 'param-group'); g.id = 'pattern-item-param-group';
    for (const key of ['shape', 'fill']) {           // ★ 只有这两张
      const node = paramPanelNode(key);
      if (node) g.appendChild(node);
    }
    slot.appendChild(g);
    return g;
  }
  slot.appendChild(paramPanelNode('text'));
  return …;
}
```

`ensurePatternGroup()` 的清单同步改为：

```js
const LAYER_PARAM_PANELS = { base: ['base'], pattern: ['shape', 'mat', 'tex'] };  // ★ 移除 'fill'
```

**唯一性保证**：`paramPanelNode(key)` 是 `document.querySelector('details[data-panel="…"]')`，全页只有一个节点；`moveParamsToSlot` 每次先把 slot 内节点退回 `#param-stash`，所以任一时刻四张卡只会出现在 stash 或某个浮窗里的**一个**位置。

### 3.4 页签状态机（`applyPatternPanelTab(tab)`）

| 转入条件 | `#shape-tab-compose` | `#shape-tab-fill` | `#shape-compose-body` | `#fill` 卡 | `regionPickMode` |
| --- | --- | --- | --- | --- | --- |
| 目标 = 整体 | active | `disabled` + `hidden` | 显示 | `hidden`（无论 tab） | `false` |
| 目标 = 图案 + `tab='compose'` | active | 可点 | 显示 | `hidden` | `false` |
| 目标 = 图案 + `tab='fill'` | 可点 | active | `hidden` | 显示 | `true` |

实现约束：
- 用 `hidden` 属性切换（不是 `style.display`），方便测试断言 `el.hidden === true`；
- `#fill` 卡在图案态隐藏自己的 `<summary>`（加 `data-tab-owner="shape"`），只显示 `.sec-body`，视觉上成为「构图与填色」的第二页；
- 切页签**不**写历史、**不**触发 `sync()`（页签与渲染无关，除 `regionPickMode` 影响命中分流）。

### 3.5 填色用途链（目标钉住）

| 入口 | 目标 | 行为 |
| --- | --- | --- |
| 点「填色」按钮 `#btn-fill-tool` | `editFillTarget()` | `target.fill.tool` 取反；`NS.renderer.setFillMode(tool !== 'off')` |
| 画布点击（`onCanvasPick`） | — | **先**判 `regionPickMode`：为 `true` → 选中区域（`pickRegion`）；**不**改 `editPatternId` |
| 画布点击（填色工具开启） | `editFillTarget()` | 不论画布命中谁，都写入 `target.fill.fills`；命中空处 → toast「请点击目标图案的封闭区域」 |
| 手工填色 | `editFillTarget()` | 写 `fills[id]`，并 **`target.fill.auto = null`**（自动配色被显式取消） |
| 撤销填色 | `editFillTarget()` | 沿用 `fill.history` 弹栈 |
| 清空填色 | `editFillTarget()` | `fills={}`、`history=[]`、`auto=null` |

`onCanvasPick` 的顺序（改写 `js/main.js:3059-3069`）：

```
1) 若 regionPickMode：pickRegion → selectRegion（不改 editPatternId），return
2) 若 editFillTarget() 且其 fill.tool !== 'off'：onFillPick(p)（目标 = editFillTarget），return
3) 画布命中图案 → 命中项设 activePatternId + patternEditTarget='item'（保持现状）
   → ★ 若当前正打开了某个图案的浮窗（paramsLayerId 是图案 id），同时把 editPatternId 同步为命中项，
      并 updateFill() 刷新面板（"我点到了谁就调谁"与面板目标一致）
4) 空白 → 不改（沿用二期 Q2 拍板）
```

> 第 3 步的 `editPatternId` 同步是**有意的**：用户在浮窗开着时用画布点选另一个图案，直觉是"现在面板在调它"。但它只在 `patternEditTarget==='item'` 且 `paramsLayerId` 为图案 id 时发生——若浮窗关着，点选只改 `activePatternId`。

### 3.6 当前填色颜色（逐图案记忆）

```
onPatternFillColor(hex):                       // hex ∈ '#rrggbb' | 'none'
  const t = editFillTarget(); if (!t) return;
  state.patternPanel.itemColor[t.id] = hex;
  handlers.onParam('regionPickMode', …)        // 不涉及
  NS.ui.updateFill();                          // 只回填，不写模型（颜色在填色时才落到 fills）
```
- 方案色板（`#fill-swatches`）左键点击 = 设当前色；**Shift + 左键 = 立即把该色应用到该图案全部可填区域**（等价于"单色铺满"，1 条历史，与自动配色同一入口 `onFillAllWithColor(itemId, hex)`）。
- 退出图案态（关闭浮窗 / 切到整体）后，`itemColor[id]` 保留（每个图案记住自己的当前色）。

---

## 4. 版式与文案

### 4.1 图案项浮窗（`pattern:<itemId>`）

```
┌─ ⟨参数⟩ 图案 · 2 · 麦穗 ───────────────────────── × ┐
│ [构图] [填色]                                       │  ← #shape-tabs
│ 作用于：图案 · 2                                     │  ← #edit-target-hint
│ ── 构图 ─────────────────────────────────────────── │
│ 图案位置 X …  图案位置 Y …  图案缩放 …  图案旋转 …   │
│ [复位图案位置与缩放]                                 │
│ ── 填色 ─────────────────────────────────────────── │
│ （只有切到「填色」时显示）                            │
│ [填色]                                               │  ← #btn-fill-tool
│ 一键自动配色  [中国风][赛博朋克][莫兰迪][马卡龙][金属] │  ← #auto-color-schemes
│ 亮度走向  [均衡][更浅][更深]  ☑ 同步全局材质          │  ← #auto-color-variants
│ [取消自动配色]（仅 auto≠null 时可用）                 │
│ 填色颜色 ■ #C0392B   [方案页签: 中国风 赛博朋克 …]     │
│ [7 个方案色块]                                        │
│ [无颜色（透明）]                                      │  ← 与色板同组的单选选项
│ [撤销]  [清空全部填色]                                │
│ 可填区域 12 个 · 已填 12 个 · 自动配色：中国风（均衡） │  ← #fill-status
└─────────────────────────────────────────────────────┘
```

### 4.2 整体浮窗（`pattern`）

```
┌─ ⟨参数⟩ 图案层 ───────────────────────────────────── × ┐
│ 作用于：图案层整体                                     │
│ ── 构图 ──────────────────────────────────────────── │
│ 图案位置 X … 缩放 … 旋转 …   [复位]                    │
│ ── 材质预设（对全部图案生效） ───────────────────────── │
│ [预设下拉] … 四个细调滑块                              │
│ ── 程序化纹路（对全部图案生效） ─────────────────────── │
│ [纹路类型] [作用域] 五个滑块                            │
└────────────────────────────────────────────────────────┘
（无「填色」页签、无 #fill 卡）
```

### 4.3 文案清单（逐字）

| 位置 | 文案 |
| --- | --- |
| 图案项浮窗标题 | `图案 · N · {name}`（N 为栈内序号，1 基） |
| 构图页签 | `构图` |
| 填色页签 | `填色` |
| 整体浮窗构图卡小结 | `作用于图案层整体（全部图案）` |
| 整体浮窗材质卡小结 | `材质预设 · 对全部图案生效` |
| 整体浮窗纹路卡小结 | `程序化纹路 · 对全部图案生效` |
| 图案项材质徽标 | `材质：独立（钻石）` / `材质：跟随整体（黄金）` |
| 图案项纹路徽标 | `纹路：独立（竖向拉丝）` / `纹路：跟随整体（同心圆）` |
| 复位按钮 | `跟随整体` |
| 填色状态·手工 | `可填区域 12 个 · 已填 2 个` |
| 填色状态·自动 | `可填区域 12 个 · 已填 12 个 · 自动配色：中国风（均衡）` |
| 填色状态·需重套 | `可填区域 12 个 · 已填 10 个 · 自动配色需重新套用` |
| 空色按钮 | `无颜色（透明）` |
| 空区域提示 | `当前图案没有可填的封闭区域`（沿用 `js/ui.js:1099`） |

---

## 5. 文件级改动清单

### 现有文件

| 文件 | 改动 | 风险 |
| --- | --- | --- |
| `index.html` | ① `#fill` 从 `data-panel="shape"` 内移出为独立 `<details data-panel="fill" id="fill-panel" data-tab-owner="shape">`；② `#shape-tabs` 两个按钮加 id；③ `#fill-color` 行加「无颜色」选项（作为 `#fill-color-val` 的同组单选项，删掉旧的独立按钮 `#btn-fill-none`，保留 id 以便测试）；④ 新增自动配色区 DOM；⑤ `#mat`/`#tex` 卡顶部加徽标节点 | 中：DOM 结构变化，`test-ui-shell.cjs`/`test-layer-entry.cjs` 需同步 |
| `js/ui.js` | `LAYER_PARAM_PANELS.pattern` 去掉 `fill`；`moveParamsToSlot` 三分支；`showLayerParams` 三分支；`applyPatternPanelTab`；`updateFill` 改目标；`updateMat`/`updateTexVisibility` 改目标；`currentSchemeId` 迁 `state.patternPanel.schemeId`；`updatePatternScopeBadges`；删除对 `#btn-fill-none` 的独立监听（并入单选组） | 中 |
| `js/layer-stack.js` | `makePatternItemCard` 加 `.layer-params-btn`（文案「参数」、title「展开该图案的参数（构图与填色）」）；`params-open` 类判定含图案 id | 低 |
| `js/main.js` | `defaultState` 增两字段；`openLayerParams` 三分支 + `editPatternId` 维护；`onPatternPanelTab`；6 个填色 handler 加目标；`onCanvasPick` 顺序改写 | 中（行为核心） |
| `css/style.css` | `.pattern-item .layer-params-btn` 显示规则（与文本层一致）；`.scope-badge`；`.auto-color-*`；`.fill-none-opt`；`#fill-panel summary[data-tab-owner]` 隐藏 | 低 |

### 新增文件

| 文件 | 核心 API | 说明 |
| --- | --- | --- |
| （无） | — | 本册不新增文件 |

---

## 6. 性能与内存预算

| 场景 | P50 | P95 | 测量点 |
| --- | --- | --- | --- |
| 切页签（`applyPatternPanelTab`） | < 2ms | < 6ms | 函数计时 |
| 打开图案浮窗（含节点迁移 + 3 次回填） | < 8ms | < 20ms | `onOpenLayerParams` 全程 |
| 图案卡渲染（N=20，含新增「参数」按钮） | < 4ms | < 10ms | `renderNow()` 增量 |
| `updateFill` 回填 | < 1.5ms | < 4ms | 函数计时 |

**内存**：`patternPanel` 常驻对象 < 1KB（N=20 时 `itemColor` 约 20 × 30B）。

---

## 7. 迁移与兼容

| 来源 | 处理 |
| --- | --- |
| 旧 state/快照无 `patternPanel` | 用 `defaultState().patternPanel` 全量补；`itemColor` 为空对象 |
| 旧 `regionPickMode=true` | 载入时若无 `patternPanel.tab`：`tab = regionPickMode && patternEditTarget==='item' ? 'fill' : 'compose'` |
| 旧 `#btn-fill-none` 按钮被脚本引用 | 保留 id，改为 `.fill-none-opt` 的 `<button role="radio">`，`updateFill` 里的 `$('btn-fill-none').classList.toggle('primary', …)` 仍可用 |
| 整体态用户曾用填色 | 升级后整体态无填色入口；已有 `item.fill` 数据不受影响（仍由图案项浮窗编辑） |

**兼容红线**：
1. 不得为"填色方便"在整体浮窗里留任何填色按钮（G2）；
2. 不得让 `onFillPick` 回退到 `topPatternAt()` 的命中结果（S11）；
3. `#fill` 的控件 id 全部保留（`btn-fill-tool` / `fill-color` / `fill-color-val` / `fill-schemes` / `fill-swatches` / `btn-fill-none` / `btn-fill-undo` / `btn-fill-clear` / `fill-status` / `fill-hint`），只改容器与归属。

---

## 8. 验收与风险

### 8.1 验收映射

| 总册编号 | 本册断言点 |
| --- | --- |
| S1 | `moveParamsToSlot('pattern:B')` 后 `.lpd-body [data-panel]` === `['shape','fill']` |
| S2 | `moveParamsToSlot('pattern')` 后 `#pattern-param-group [data-panel]` === `['shape','mat','tex']`；`#shape-tab-fill.hidden === true` |
| S10 | 填色只落 `editFillTarget().fill.fills` |
| S11 | 画布点击命中 A 但目标为 B 时，写入 `B.fill.fills` |

### 8.2 本册风险

| 编号 | 风险 | P | I | 分数 | 触发信号 | 缓解 | 兜底 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| F1 | 四卡同时出现在两个浮窗或 stash | 低 | 高 | 3 | 同一控件被点两次才生效 / 面板空白 | `moveParamsToSlot` 先清空 slot；`test-fill-migration.cjs` 断言全页 `[data-panel="fill"]` 数量恒为 1 | 关闭浮窗即全部退回 stash |
| F2 | 图案删除后浮窗仍指向已删图案 | 中 | 中 | 6 | 浮窗标题还是"图案 · 3"但画布已无 | `removePattern` 内 `if (editPatternId === id) closeLayerParams()`；`updateFill` 目标悬空即禁用 | 目标悬空时面板显示"目标已删除"，一键关闭 |
| F3 | 画布点选"同步 editPatternId"导致用户以为动的是别的图案 | 中 | 中 | 6 | 反馈"点了一下图案，浮窗里的值变了" | 只在浮窗目标为图案项时同步；面板标题与「作用于」提示同步更新；写一条 toast「正在编辑：图案 · N」 | 提供「锁定编辑目标」开关（默认关，不做本次范围） |
| F4 | 页签 `hidden` 与 `style.display` 混用导致状态卡住 | 低 | 中 | 2 | 点页签无反应 | 统一用 `hidden` 属性；`applyPatternPanelTab` 是唯一写 DOM 显隐的函数 | 重开浮窗即复位到 `compose` |

---

## 9. 待主控确认

无新增；总册 Q4（整体态不做"全部一键配色"）即本册"整体态无填色"的理由来源。

---

## 附：与现有代码的对接锚点

| 语义 | 文件:行号 |
| --- | --- |
| 参数卡归属清单 | `js/ui.js:1861` |
| 整体组合并逻辑 | `js/ui.js:1867-1875` |
| 节点迁移 | `js/ui.js:1877-1909` |
| 浮窗显示与回填 | `js/ui.js:1911-1930` |
| 子页签切换（现状） | `js/ui.js:2259-2277` |
| 填色面板回填（现状） | `js/ui.js:1067-1110` |
| 填色初值与配色方案（现状） | `js/ui.js:2279-2347` |
| 图案卡渲染 | `js/layer-stack.js:375-424` |
| 参数浮窗入口 | `js/main.js:1090-1116` |
| 填色六个 handler | `js/main.js:2976-3050` |
| 画布点击分流 | `js/main.js:3054-3069` |
| 填色 `#fill` 卡 DOM | `index.html:1068-1087` |
| 参数抽屉 DOM | `index.html:949-956` |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-01 | 初稿：四卡两宿主、页签状态机、目标钉住、用途链、版式文案、迁移红线、4 条风险 |
