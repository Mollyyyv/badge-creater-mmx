# 01 · 图层入口与参数调试抽屉（需求 1–3）

> 文档状态：v1.0（可评审）
> 定位：承接总册 §5.1–§5.3
> 范围：只定义架构/接口/流程/文件级改动/预算/验收；**本文件不改任何应用代码**
> 与总册关系：总册 §3 字段的可实现映射；字段冲突以总册为准

## 0. 结论先行

1. **顶栏四模式按钮整块删除**，`state.layerMode` 只由侧栏图层卡片驱动；快捷键保留但不算「入口 UI」。
2. **「整体」新增为侧栏虚拟卡**，否则删除按钮后整体缩放不可达（总册 Q1 默认）。
3. **参数调试 = 图层页底部固定抽屉**，不是卡片内联：图层栈每次状态变化 `innerHTML=''` 重渲染（`js/layer-stack.js:202-225`），内联参数节点会在拖滑块时被销毁、丢焦点。
4. **迁移的是 DOM 节点，不是重写控件**：`details[data-panel=base|pattern|text]` 原样搬进抽屉，所有 `id` 与 `js/ui.js` 绑定保持不变，零回归。
5. **参数调试不改变 `layerMode`**：展开面板只做「调参」，进入/幽灵化仍由点卡片主体触发，避免用户只是想改边框就整层变暗。

## 1. 现状基线

| # | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 1 | 顶栏 `layerbar` 有 4 个模式按钮 | `index.html:635-649`（seg 在 638-643） | 与侧栏图层栈重复表达同一状态 |
| 2 | 模式按钮事件与回填 | `js/ui.js:1507-1510`、`js/ui.js:749-766` | 删除按钮需同步删这两处分支，否则空引用 |
| 3 | 侧栏已有唯一入口能力 | `js/main.js:1983-1986` `onEnterLayer`；卡片点击 `js/layer-stack.js:139-142` | 能力齐全，只差去掉顶栏 |
| 4 | 图层栈先底板、再图案、再文本 | `js/layer-stack.js:204-208` | 无「整体」卡，删除按钮后 group 无入口 |
| 5 | 图层栈 rAF 合并 + 全量重建 | `js/layer-stack.js:221-225`、`:202` | 参数卡不能内联；拖滑块会重建 DOM |
| 6 | 底座参数卡在「素材与参数」页 | `index.html:816-861`（父容器 `:672`） | 与「底板层」卡片分居两页 |
| 7 | 图案相关卡片同样在参数页 | `index.html:735-771`、`773-814`、`1010-1028`、`1030-1038` | 与「图案层」卡片分居两页 |
| 8 | 立体参数是图案+底板共用 | `index.html:863-866`；着色器 `index.html:226-263`、`245-263` | 不应只挂在某一层下 |
| 9 | 参数页折叠状态按 `data-panel` 持久化 | `js/ui.js:1220-1232` | 迁移节点后键不变，折叠状态仍有效 |
| 10 | 文本属性被置顶到参数页 | `js/ui.js:1295-1298` | 与 Q2「迁入抽屉」冲突，需删除该 `prepend` |

## 2. 数据模型

### 2.1 新增 UI 状态

```ts
// js/main.js defaultState() 追加
paramsLayerId: null as null | 'base' | 'pattern' | string;

// 语义：
//   'base'    → 抽屉承载 details[data-panel="base"]
//   'pattern' → 抽屉承载 pattern 参数组（4 张卡）
//   string    → 文本层 id，抽屉承载 details[data-panel="text"]
//   null      → 抽屉关闭
```

**不持久化**：刷新后回到关闭态，避免旧层 id 失效（总册 §3.4）。

### 2.2 图层入口联合类型

```ts
type LayerEntryId = 'group' | 'base' | 'pattern' | string; // string = 文本层 id

function entryKind(id: LayerEntryId): 'group'|'base'|'pattern'|'text';
// 'group'|'base'|'pattern' 为字面量；其余一律视为文本层 id
```

### 2.3 抽屉 DOM 契约

```html
<!-- 放在 #pane-layers 内、#layer-list 之后；始终存在，隐藏用 hidden -->
<section id="layer-params-drawer" class="layer-params-drawer" hidden
         aria-label="图层参数调试">
  <header class="lpd-head">
    <span class="lpd-kind" id="lpd-kind">底板</span>
    <span class="lpd-name" id="lpd-name">底板层</span>
    <span class="lpd-sub" id="lpd-sub">参数调试</span>
    <button type="button" class="lpd-close" id="lpd-close" aria-label="关闭参数调试">×</button>
  </header>
  <div class="lpd-body" id="layer-param-slot"><!-- 被迁入的 <details> --></div>
</section>

<!-- 参数页只保留一个不可见的暂存区，保证节点永远有父节点（避免被 GC/丢监听） -->
<div id="param-stash" hidden></div>
```

**约束**：`#layer-param-slot` 内同一时刻只允许一个层的参数组；切换时先把旧节点 `appendChild` 回 `#param-stash`，再迁入新节点。

### 2.4 迁移表

| 源节点 | 目标 | 触发 | 规则 |
| --- | --- | --- | --- |
| `details[data-panel="base"]` | `#layer-param-slot` | `paramsLayerId='base'` | 原样迁移，不改 id |
| `details[data-panel="shape"]` + `[data-panel="region"]` + `[data-panel="mat"]` + `[data-panel="tex"]` | `#pattern-param-group` → slot | `paramsLayerId='pattern'` | 4 张卡包进一个 `<div>`，顺序固定 |
| `details[data-panel="text"]` | slot | `paramsLayerId=textId` | 原样迁移；`prepend` 到参数页的逻辑删除 |
| `details[data-panel="layer"]`（立体参数） | 留参数页 | — | 图案+底板共用，见总册 Q5 |

## 3. 关键流程

### 3.1 进入图层（侧栏唯一入口）

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 点卡片主体 | `layer-stack.js:139-142` 已有 `handlers.onEnterLayer(item.id)` | 点的是按钮/输入框 → 跳过（现状已判 `closest('button,input')`） |
| 2 | 进入模式 | `main.js:1983-1986`：`pattern/base/group` 走 `setLayerMode`；文本先 `textSelection=id` 再走 `'text'` | 文本层不存在 → `setLayerMode` 内部回落 pattern（`main.js:621-631`） |
| 3 | 同步 UI | `setLayerMode` 末尾已调 `updateLayerBar/updateLayerStack/updateTextPanel`（`main.js:646-650`） | 任一 UI 模块缺失 → 判空调用 |
| 4 | 提示文案 | `updateLayerBar` 的 `hints` 保留（`ui.js:758-764`），group 文案同步 | — |

**验收**：4 种模式各点一次，`state.layerMode` 与卡片选中态一一对应。

### 3.2 打开参数调试抽屉

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 悬停卡片 | CSS：`.layer-card:hover .layer-params-btn, .layer-card:focus-within .layer-params-btn { opacity:1; pointer-events:auto }` | 触屏：按钮常显 `opacity:.45` |
| 2 | 点「参数调试」 | `e.stopPropagation()` 防触发卡片进入模式；`handlers.onOpenLayerParams(id)` | 事件未绑定 → 建卡时绑定 |
| 3 | 写状态 | `state.paramsLayerId = id`；同 id 再点 = 关闭（`null`） | 文本层 id 不存在 → `null` + 关闭 |
| 4 | 迁移节点 | `ui.showLayerParams(id)`：按 §2.4 迁移；`drawer.hidden=false` | 节点缺失 → 抽屉显示「该层暂无可调参数」 |
| 5 | 刷新值 | `base` → `updateBase()`；`pattern` → `updateTransforms() + updateMat() + updateTexVisibility() + updateFill()`；文本 → `updateTextPanel()` | 抛错 → `console.warn`，渲染不阻塞 |
| 6 | 定位 | `drawer.scrollIntoView({block:'nearest'})`；不滚动整页 | — |
| 7 | 关闭 | × / 再点同按钮 / Esc / 点其它层「参数调试」 | 只 `hidden=true`，节点留 slot |

**阈值**：打开 ≤16ms（P95）；不得触发 SDF 重建（`state.base` 相关计数不变）。

### 3.3 图案参数组结构

```html
<div id="pattern-param-group" class="param-group">
  <!-- 顺序固定，均为迁移来的原节点 -->
  <details class="sec" data-panel="shape">…</details>
  <details class="sec" data-panel="region">…</details>
  <details class="sec" data-panel="mat">…</details>
  <details class="sec" data-panel="tex">…</details>
</div>
```

**理由**：4 张卡同属「图案层」的构图/填色/材质/纹路，放在一起才符合「参数跟着图层走」；`<details>` 各自折叠，不会一次撑满侧栏。

### 3.4 与快捷键的关系

| 输入 | 行为 | 是否算「入口」 |
| --- | --- | --- |
| 点侧栏卡片 | 进入模式 | 是（唯一 UI 入口） |
| `1/2/3/4` | 进入 pattern/base/group/text | 否（键盘加速器，保留） |
| `Alt+0` | 收起/展开侧栏 | 否 |
| `Alt+1/2` | 切侧栏页签 | 否 |

## 4. 文件级改动清单

### 现有文件

| 文件 | 改动 | 关键签名 | 风险 |
| --- | --- | --- | --- |
| `index.html` | 删除 `#layer-mode-seg`（638-643）；在 `#pane-layers` 末尾加抽屉与 `#param-stash`；把 `data-panel="base/pattern/region/mat/tex/text"` 的 `<details>` 从 `#pane-params` 移到「暂存区」（可用 HTML 直接挪，也可运行时迁移） | — | 低 |
| `js/ui.js` | `updateLayerBar` 删除 seg 分支（749-766）；删除 seg 绑定（1507-1510）；新增 `showLayerParams/closeLayerParams`；`initLeftPanel` 删除 `textSec.prepend`（1295-1298） | `showLayerParams(id: LayerEntryId): void` | 中：迁移节点不能重建 |
| `js/layer-stack.js` | `makeCard` 增加 hover 按钮（base/pattern/text）；`renderNow` items 增加 `{kind:'group', id:'group'}`；`activeOf` 支持 group | `makeParamsBtn(item, handlers): HTMLButtonElement` | 低：DOM 重建时按钮随卡片重建 |
| `js/main.js` | `defaultState` 增加 `paramsLayerId`；handlers 增加 `onOpenLayerParams/onCloseLayerParams`；`onEnterLayer` 支持 `'group'` | `onOpenLayerParams(id): void` | 低 |
| `css/style.css` | `.layer-params-btn` 默认 `opacity:0`，hover/focus 显示；`.layer-params-drawer` 粘底、最大高 46vh、内部滚动 | — | 低 |
| `js/help.js` | 底板/图案/文本条目把「顶部工具栏 / 快捷键」改为「侧栏图层卡片 → 参数调试」 | — | 低 |
| `README.md` | 图层能力段落补充「入口只保留侧栏」 | — | 低 |

### 新增文件

| 文件 | 核心 API | 说明 |
| --- | --- | --- |
| 无 | — | 本域不新增模块，避免为迁移 DOM 引入第二套状态 |

## 5. 性能与内存预算

| 指标 | P50 | P95 | 测量点 | 依据 |
| --- | --- | --- | --- | --- |
| 打开抽屉 | ≤8ms | ≤16ms | click → `drawer.hidden=false` | 只做 1 次 `appendChild` |
| 关闭抽屉 | ≤4ms | ≤8ms | click → `hidden=true` | 不迁移节点 |
| 切换层参数组 | ≤12ms | ≤24ms | 旧节点回 stash + 新节点入 slot | 2 次 `appendChild` |
| 内存增量 | ≤0.2MB | — | 抽屉/暂存区 DOM | 无新增位图 |

**降级**：若 `appendChild` 触发布局抖动超过 24ms，改为 `content-visibility:auto` + `contain:layout paint` 于抽屉，避免影响画布帧。

## 6. 迁移与兼容

| 场景 | 规则 |
| --- | --- |
| 旧 localStorage 折叠状态 | `data-panel` 键不变 → 继续生效 |
| 旧快照 `layerMode='group'` | 继续合法；新增整体卡后 UI 可见 |
| 旧书签/帮助文案 | 帮助文案更新；不保留旧版「顶栏」描述 |
| 抽屉状态 | 不持久化；刷新关闭 |
| `#layer-hint` | 保留；group 文案与卡片名一致 |

## 7. 验收与风险

### 验收

| 编号 | 判据 |
| --- | --- |
| L-01 | `document.querySelectorAll('#layer-mode-seg').length === 0` |
| L-02 | 侧栏点 4 类卡片，模式与选中态正确；点击卡片内按钮不触发进入 |
| L-03 | 悬停底板/图案/文本卡显示「参数调试」；点击展开/再点关闭 |
| L-04 | 抽屉内底板参数全部可调；边框宽度改 → SDF 重建 +1；大小改 → 重建 +0 |
| L-05 | 抽屉内图案 4 卡顺序固定；区域填色/材质/纹路仍生效 |
| L-06 | 参数页不再含 `[data-panel=base|pattern|region|mat|tex|text]` |
| L-07 | 打开抽屉时 `document.activeElement` 不变（不抢焦点） |
| L-08 | 旧快照恢复后模式/参数正确 |

### 风险

| 编号 | 风险 | 触发信号 | 缓解 | 兜底 |
| --- | --- | --- | --- | --- |
| R1 | 迁移节点后事件失效 | 滑块无响应 | 只 `appendChild`，不 clone/innerHTML | 保留 stash 中的原节点引用，搬回即可 |
| R2 | 折叠状态错乱 | 打开全展开/全收起 | 键不变；迁移后 `initCollapse` 重读 | 抽屉内强制展开第一张卡 |
| R3 | 整体卡无缩略图 | 卡片空白 | `captureLayerThumbnail('group')` 同时显示 pattern+base；或复用两图合成 | 用文字徽标兜底 |
| R4 | 参数页变空后用户迷路 | 用户找不到材质 | 帮助/提示文案指向侧栏 | 参数页顶部加一行「按层调参请到图层页」 |

## 8. 待主控确认

| # | 事项 | 默认 | 拍板人 |
| --- | --- | --- | --- |
| Q1 | 是否给整体模式加侧栏卡 | 加 | 主控 |
| Q2 | 文本属性是否迁入抽屉 | 迁入 | 主控 |
| Q5 | 立体参数归属 | 留参数页 | 图形 |

## 附：与现有代码的对接锚点

| 锚点 | 位置 |
| --- | --- |
| 模式按钮 DOM | `index.html:638-643` |
| 模式按钮事件 | `js/ui.js:1507-1510` |
| 模式回填 | `js/ui.js:749-766` |
| 卡片点击 | `js/layer-stack.js:139-142` |
| 图层栈重建 | `js/layer-stack.js:196-225` |
| 进入图层 | `js/main.js:1983-1986` |
| `setLayerMode` | `js/main.js:620-651` |
| 底座参数卡 | `index.html:816-861` |
| 图案参数卡 | `index.html:735-771` |
| 区域卡 | `index.html:773-814` |
| 材质预设卡 | `index.html:1010-1028` |
| 纹路卡 | `index.html:1030-1038` |
| 立体参数卡 | `index.html:863-866` |
| 文本属性卡 | `index.html:868-1008` |
| 参数页置顶文本卡 | `js/ui.js:1295-1298` |
| 折叠持久化 | `js/ui.js:1220-1232` |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-24 | 首版：入口收敛、整体卡、参数调试抽屉、DOM 节点迁移 |
