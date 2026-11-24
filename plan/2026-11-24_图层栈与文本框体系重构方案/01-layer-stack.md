# 01 · 图层栈与侧栏（PPT 式标签页）

> 定位：承接总册 §5.1 与评审稿需求 A（A1–A8）；只定义结构、状态、交互与文件级改动，不写应用代码。
> 与总册关系：字段语义以总册 §3 为准；本册只补侧栏/图层栈的 DOM、状态与验收。

## 0. 结论先行

1. 左列 `<aside class="panel" id="panel">` 内部拆成「标签行 + 两个内容页」，**不新增第四列**，340px 宽度不变（P0）。
2. 第二页最终名 **`素材与参数`**；标签行总宽约 143px（含收起键），340px 与 P1 最小 180px 都放得下。
3. 图层选择沿用现有 `{layerMode, textSelection}`；`activeLayerId/editScope` 只读派生，禁止再存一份。
4. `图层` 页只负责「看/排序/显隐/锁定/进入」；所有属性编辑回到 `素材与参数` 页，同名分组不得出现两次。
5. 收起不再是 `display:none`，而是 24px 竖轨 + 画布 `fit()`；过渡 180ms 期间禁用命中。

## 1. 现状基线（【事实】）

| 项 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 左栏容器 | 单个 `<aside class="panel" id="panel">`，9 个 `details.sec` | `index.html:618-1012` | 无标签页，无法分层 |
| 收起 | `panel.classList.toggle('collapsed')`，CSS `display:none` | `js/ui.js:1118-1134`、`css/style.css:100` | 收起即消失，无 24px 轨道，不触发 `fit()` |
| 顶栏模式 | 4 个按钮 `data-mode=pattern/base/group/text` | `index.html:601-613`、`js/ui.js:616-633` | 与文本下拉各持一份选择 |
| 文本层管理 | `sel-text-layer` 下拉 + ↑/↓ + 新建/删除 | `index.html:818-827`、`js/ui.js:373-482` | 无缩略图、无锁定、无拖排、无进入/退出 |
| 尺寸 | `.panel { width:340px }` | `css/style.css:87-94` | P0 固定；P1 才可拖 |
| 状态持久化 | 只存 `badge.leftPanelOpen` | `js/ui.js:1121` | 不记 tab/宽度 |

## 2. DOM 结构

```html
<aside class="panel side-tabs" id="panel" data-tab="layers" data-collapsed="false">
  <div class="side-tabbar" role="tablist" aria-label="侧栏">
    <button class="side-tab active" id="tab-layers" role="tab"
            aria-selected="true" aria-controls="pane-layers">图层</button>
    <button class="side-tab" id="tab-params" role="tab"
            aria-selected="false" aria-controls="pane-params">素材与参数</button>
    <button class="side-collapse" id="btn-collapse-side" title="收起侧栏（Alt+0）"
            aria-label="收起侧栏">‹</button>
  </div>

  <div class="side-pane" id="pane-layers" role="tabpanel" aria-labelledby="tab-layers">
    <div class="layer-toolbar">
      <button class="btn" id="btn-layer-new-text" title="新建文本层（Ctrl+Alt+N）">＋ 文本层</button>
      <button class="btn" id="btn-text-add-box" title="在本层新建文本框">＋ 文本框</button>
      <button class="btn" id="btn-layer-dup" title="复制当前文本层">复制</button>
      <button class="btn" id="btn-layer-del" title="删除当前文本层">删除</button>
    </div>
    <div id="text-presets" class="layer-presets"></div>
    <div class="layer-list" id="layer-list" role="listbox" aria-label="图层栈"></div>
    <div class="layer-empty" id="layer-empty" hidden>还没有文本层：点「＋ 文本层」开始</div>
  </div>

  <div class="side-pane" id="pane-params" role="tabpanel" aria-labelledby="tab-params" hidden>
    <!-- 原 9 个 details.sec 原样搬入，顺序不变；新增「文本框属性」sec -->
    <details class="sec" data-panel="src" open>…</details>
    …
    <details class="sec" data-panel="textbox" id="sec-textbox">…</details>
  </div>

  <button class="side-expand" id="btn-expand-side" title="展开侧栏（Alt+0）"
          aria-label="展开侧栏" hidden>›</button>
</aside>
```

```html
<!-- 单张图层卡片（由 layer-stack.js 渲染） -->
<div class="layer-card" role="option" data-layer-id="t1" aria-selected="true" draggable="true">
  <canvas class="layer-thumb" width="112" height="112" aria-hidden="true"></canvas>
  <div class="layer-meta">
    <span class="layer-badge">文本 · 3</span>
    <span class="layer-name" title="双击重命名">文本图层 1</span>
  </div>
  <button class="layer-eye" aria-label="隐藏图层" aria-pressed="true">👁</button>
  <button class="layer-lock" aria-label="锁定图层" aria-pressed="false">🔒</button>
</div>
```

**CSS 关键值**：`.side-tabbar{height:40px;position:sticky;top:0}`；`.side-tab.active{border-bottom:2px solid #2F6FED;font-weight:600}`；`.side-tabs.collapsed{width:24px}`；`.side-tabs.collapsed .side-tabbar{display:none}`；过渡 `width 180ms ease-in-out`；卡片 56px 高。

## 3. 状态机（唯一真源）

### 3.1 真源与派生

```js
// 真源（现有字段，不改语义）
state.layerMode      // 'pattern' | 'base' | 'group' | 'text'
state.textSelection  // 文本层 id；layerMode='text' 时消费
state.ui             // { tab:'layers'|'params', collapsed:boolean, selectedBoxIds:string[] }

// 只读派生（供 UI/覆盖层统一口径，不写回 state）
activeLayerId = layerMode === 'text' ? textSelection
              : layerMode === 'group' ? null
              : layerMode;                       // 'pattern' | 'base'
editScope     = layerMode === 'group' ? 'global' : 'layer';
```

### 3.2 `setLayerMode(mode, opts)`（唯一写入口）

| 入参 | 前置 | 动作 | 不变量 |
| --- | --- | --- | --- |
| `pattern` | 无 | `layerMode='pattern'`；清 `selectedBoxIds`；若侧栏在 `素材与参数` 页 → 自动切 `图层` 页（A7 硬约束 2） | 顶栏 `图案层` 按钮高亮 |
| `base` | 无 | 同上 | `底板层` 高亮 |
| `group` | 无 | `layerMode='group'`；清选区；**不强制展开**侧栏（A7 硬约束 3） | `整体` 高亮 |
| `text` | `textSelection` 必须存在 | 无文本层时先建默认层；切 `图层` 页；高亮对应卡片 | `文本` 高亮 |
| 同值 | — | 只更新高亮，不重算 | 幂等 |

**过渡表（进入/退出）**

| 从 | 到 | 触发 | 结果 |
| --- | --- | --- | --- |
| group | text(t1) | 单击 t1 卡片 | t1 进入；非同层幽灵 35%；面包屑 `整体视图 › 文本图层 1` |
| text(t1) | text(t2) | 单击 t2 卡片 | 直接换层；t1 恢复幽灵；选区清空 |
| text | group | Esc（无选区）/ 面包屑「整体视图」/ 双击空白 | 幽灵恢复；跨层可选中但无手柄 |
| text | pattern/base | 点顶栏模式按钮 | 切目标；侧栏自动切 `图层` 页 |

### 3.3 禁止事项

- 禁止在 `layer-stack.js` 维护 `activeLayerId` 副本；渲染时读派生值。
- 禁止点卡片时直接改 `state.textSelection` 而不经 `setLayerMode('text')`。
- 禁止 `layerMode='text'` 且 `textSelection=null` 的中间态；进入前先建层或回退到上一条文本层。
- 禁止在 `素材与参数` 页放「进入/退出层」按钮（A7：层切换只属 `图层` 页）。

## 4. 图层卡片与进入/退出

### 4.1 卡片信息优先级

> 幽灵化实现：底板/图案 sprite 设 `alpha=0.35`；文本层仅在**进入文本层**时对非活动文本层 `sa*=0.35`（仍是同一张 atlas，不新建 sprite）；图案/底板模式保持文本全亮，避免默认变暗。导出恒 `ghost=false`。

| 区域 | 内容 | 规则 |
| --- | --- | --- |
| 缩略图 | 112×112 位图（2× DPR），显示 56×56 | 棋盘格透明底；内容签名变化才重绘（§5） |
| 类型徽标 | `底板` / `图案` / `文本 · N` | 文本层带框数；底板/图案各 1 张，无框数 |
| 名称 | 双击就地 `<input>`，Enter 提交，Esc 取消 | 空名回填「文本 N」；≤24 字 |
| 眼睛 | 可见开关 | 关闭后整层不参与渲染与导出；`aria-pressed` |
| 锁 | 锁定开关 | 锁定后不可进入/不可变换，但仍可见；卡片显示 🔒 |
| 拖拽手柄 | 整卡可拖 | 上下拖改文本层相对顺序；落点 2px 插入线 |

### 4.2 排序规则（A3）

```
下 → 上：底板（固定）→ 图案（固定）→ 文本层按 z → 层内 boxes 按 z
```
- 拖拽只重排文本层之间；底板/图案不可拖到文本之上。
- 重排只改 `z`，不重建 SDF、不重烘位图；重排后重合成全部可见文本层。

### 4.3 进入 / 退出与锁定/隐藏（A4 + N11）

| 操作 | 行为 |
| --- | --- |
| 单击卡片 | `setLayerMode('text')` + `textSelection=id`；清选区；聚焦卡片的 `aria-selected` |
| 双击卡片名称 | 就地重命名；**不进入层**（避免误触） |
| 双击卡片其他区域 | 进入层 |
| 点击锁定层卡片 | 不进入；toast「图层已锁定，先解锁」；仍可点眼睛 |
| 点击隐藏层卡片 | 可进入（用于改参数），但画布不命中该层；卡片半透明 |
| Esc（层内，无选区） | 退出到整体视图（`layerMode='group'`） |
| Esc（层内，有选区） | 只清选区，不退出 |
| 双击画布空白（层内） | 退出到整体视图 |
| 整体视图点文本框 | 可选中（虚线框，无手柄）；任何几何/属性修改被拒绝并 toast「先进入图层」 |

### 4.4 侧栏操作清单（A6）

| 操作 | 入口 | 快捷键 | 撤销 |
| --- | --- | --- | --- |
| 新建文本层 | `＋ 文本层`（展开 6 个预设 + 空层）/ `⋯` 菜单 | `Ctrl+Alt+N` | 是 |
| 复制层 | 图层页「复制」/ `Ctrl+Alt+D` | `Ctrl+Alt+D` | 是 |
| 删除层 | 图层页「删除」 | — | 是 |
| 上移/下移 | 拖拽 / `⋯` 菜单 | `Ctrl+]` / `Ctrl+[` | 是 |
| 全部显示/隐藏 | `Alt+点眼睛` | — | 是 |
| 全选同层框 | 画布 `Ctrl+A` | `Ctrl+A` | 否（纯选择） |
| 收起侧栏 | `‹` | `Alt+0` | 否 |

> `Ctrl+D` 在 Chrome 是「加入书签」且网页无法可靠拦截，故复制框/层改用 `Ctrl+Alt+D`；`Ctrl+1/2` 被浏览器标签页占用，故切页改 `Alt+1/2`。

## 5. 缩略图（N7）

### 5.1 生成策略

| 层类型 | 方式 | 成本 | 精度 |
| --- | --- | --- | --- |
| 底板 | `renderer.captureLayerThumbnail('base')`：隔离该 sprite 渲染到 128×128 RT | ≤4ms | 像素级 |
| 图案 | 同上（pattern） | ≤4ms | 像素级 |
| 文本 | `layer-thumb.js`：把该层每个框的 baked mask 按 z 叠到 128 canvas，用层 `fill` 首色平涂 | ≤3ms/层（3 框） | 形状精确、材质近似 |

> 文本缩略图**不做材质光照**：56px 显示下不可辨，且避免为每层新建 Filter（违反「Filter 只初始化一次」）。若要完全一致，P1 再评估 GPU 隔离渲染。

### 5.2 触发与缓存

- 缓存键：底板/图案 = `sdfSig/transformSig`；文本 = `layerSig = boxes.map(b => b.id+content+font+fontSize+layout.kind+rect+rotation).join('|')`。
- 防抖 300ms；拖动滑块/拖拽框期间**不重绘**，用旧位图 + `opacity:.6` 占位。
- 队列：同一帧多个层变更合并；总预算 60ms/10 张卡片（底板+图案+8 文本），超时先画活动层，其余下一帧。
- 缓存 LRU 8 项；`localStorage` 不存缩略图（体积大），刷新后首帧重绘。

## 6. 标签页、命名、宽度、快捷键、a11y

### 6.1 命名

- 第一页 `图层`；第二页 **`素材与参数`**。
- 顶栏原「收起参数」按钮文案改「收起侧栏」，与标签行 `‹` 同一动作（不再两套）。
- 帮助文案/`help.js` 中「参数面板」统一改「素材与参数页」。

### 6.2 宽度与收起

| 项 | P0 | P1 |
| --- | --- | --- |
| 宽度 | 固定 340px | 分隔线拖拽 180–480px，双击复位 340 |
| 收起 | 24px 竖轨，保留 `›`；点击/`Alt+0` 展开 | 同 P0 |
| 动画 | `width 180ms ease-in-out` | 同 P0 |
| 收起后画布 | `renderer.fit()` 重新取景；偏差 ≤2px | 同 P0 |
| 过渡期 | 禁用覆盖层手柄与命中；`transitionend` 统一重算矩阵 | 同 P0 |

### 6.3 状态持久化

`localStorage['badge.sidePanel.v1'] = {tab, collapsed, width}`；读取时校验枚举，非法回默认 `{tab:'layers', collapsed:false, width:340}`。切换工程/刷新保持；不存滚动位置（各页 `scrollTop` 各自内存保存，刷新重置）。

### 6.4 快捷键

| 动作 | 键 | 说明 |
| --- | --- | --- |
| 切 `图层` | `Alt+1` | 不用 `Ctrl+1`（浏览器标签页） |
| 切 `素材与参数` | `Alt+2` | 不用 `Ctrl+2` |
| 收起/展开侧栏 | `Alt+0` | 不用 `F7`（光标浏览） |
| 新建文本层 | `Ctrl+Alt+N` | 不与浏览器冲突 |
| 复制层/框 | `Ctrl+Alt+D` | `Ctrl+D` 是书签 |
| 上移/下移层 | `Ctrl+]` / `Ctrl+[` | 焦点不在输入框时 |
| 循环切文本层 | `Tab` / `Shift+Tab`（焦点在图层列表时） | roving tabindex |

### 6.5 可访问性（N12）

- 标签行 `role=tablist`，页 `role=tabpanel`，`aria-selected`/`aria-controls` 同步。
- 图层列表 `role=listbox`，卡片 `role=option`，`aria-selected`；方向键上下移动焦点，Enter 进入，Space 切显隐，`L` 切锁定。
- 拖拽排序有键盘替代：焦点在卡片时 `Ctrl+]` / `Ctrl+[`。
- 缩略图 `aria-hidden`；卡片 `aria-label` = 「文本图层 1，3 个文本框，可见」。
- 焦点环 2px `#2F6FED`；不以颜色单独传达状态（锁/隐藏同时有图标与文案）。

## 7. `素材与参数` 页结构（A8）

### 7.1 分组顺序（原样保留）

```
源文件 → AI 文生图 → 图案合成/填色 → 底座图层 → 文本框属性（新） → 材质 → 纹理 → 光照 → 线稿
```

- 原 `文本图层` sec 拆两部分：模板/新建/删除/排序/命名/显隐/锁定 全部移到 `图层` 页（模板按钮进 `＋ 文本层` 下拉）；框属性（内容/字体/字号/填充/描边/阴影/材质/布局/变换）留在此页，标题改 **`文本框属性`**。
- `文本框属性` 仅在「活动层为文本层且至少选中 1 个框」时可用；否则整组置灰，提示「先在图层面板选中一个文本框」。
- 折叠状态按 `localStorage` 记忆（现有 `badge.collapse` 机制，`js/ui.js:1090-1097`），切页不重置；两页 `scrollTop` 各自保存。
- 顶部「收起参数」按钮改为「收起侧栏」，与 `‹` 同动作。

### 7.2 两页分工（硬约束，A7）

| 能力 | 归属 | 落地 |
| --- | --- | --- |
| 新建/删除/复制/排序/重命名/显隐/锁定/模板 文本层 | `图层` | 移除 `sel-text-layer`、`btn-text-new/up/down/del`、`text-name`、`text-visible`；保留 `btn-text-apply`（内容提交）；模板按钮迁入 `＋ 文本层` |
| 底板/图案 的形状/边框/颜色/材质/变换 | `素材与参数` | 卡片只显示徽标与开关 |
| 选中框的内容/字体/字号/材质/布局/变换 | `素材与参数` | 同名分组不得在 `图层` 页出现 |
| 进入/退出层 | `图层` | `素材与参数` 页不承担层切换 |
| 缩略图刷新 | `图层` | 参数页改属性 → 卡片「待刷新」角标；切回 300ms 内重绘 |

联动三条硬约束：

1. 在 `素材与参数` 页改属性 **不退出** 当前层。
2. 点顶栏模式按钮时，若侧栏在 `素材与参数` 页 → **自动切到 `图层` 页**并高亮。
3. 侧栏收起时，点模式按钮只切目标，**不强制展开**。

### 7.3 空状态

| 场景 | 面板表现 | 画布 |
| --- | --- | --- |
| 无文本层 | `图层` 页显示「＋ 文本层」引导；`文本框属性` 整组置灰 | 正常 |
| 有层无框 | 卡片「文本 · 0」；属性组置灰；画布无命中 | 正常 |
| 层被隐藏 | 卡片半透明 + 眼睛关闭；进入后画布无命中 | 该层不渲染 |
| 层被锁定 | 卡片 🔒；进入被拒；属性组可看不可改（或整组置灰） | 正常渲染 |
| 全部文本层隐藏 | 顶栏「文本」仍勾选但画布无文字；状态行提示「文本层均被隐藏」 | 正常 |

## 8. 文件级改动

| 文件 | 改动 | 风险 |
| --- | --- | --- |
| `index.html:618-1012` | 左列改为 `.side-tabs` + 两个 `.side-pane`；原 sec 搬入 `pane-params`；新增 `sec-textbox`；移除文本层管理控件 | 中：DOM 大挪移，注意 `id` 不重复 |
| `index.html:590` | 「收起参数」→「收起侧栏」 | 低 |
| `css/style.css:87-100` | 新增 `.side-tabs/.side-tabbar/.side-tab/.side-pane/.side-collapse/.layer-list/.layer-card/.layer-thumb`；`.panel.collapsed` 改为 24px 轨道而非 `display:none` | 中：与 `.snapshot-panel.collapsed` 共用选择器，需拆开 |
| `js/ui.js:1118-1134` | `initLeftPanel` 重写为 tab 状态机 + 持久化 + 收起动画 | 中 |
| `js/ui.js:373-482` | `updateTextPanel` 拆为 `updateParamsPage` + `updateTextboxSec`；移除 `sel-text-layer` 分支 | 中 |
| `js/ui.js:616-633` | `updateLayerBar` 改为调用 `setLayerMode` / 派生高亮 | 低 |
| `js/main.js:418-421` | `selectTextLayer` 内部改走 `setLayerMode('text')` | 低 |
| `js/main.js:542-608` | `layerTargets/zoomLayersAt/dragLayers` 继续读 `layerMode`，group 分支不变 | 低 |
| 新增 `js/layer-stack.js` | 渲染卡片、拖排、重命名、眼睛/锁、进入层、缩略图调度；纯 DOM，不碰模型 | 中 |
| 新增 `js/layer-thumb.js` | 文本层 2D 缩略图；调用 `renderer.captureLayerThumbnail` | 低 |
| `js/renderer.js` | 新增 `captureLayerThumbnail(layerId, size)`：隔离 sprite 渲染到 RT；新增 `setLayerAlpha(pattern, base)` 供进层幽灵化 | 中 |
| `test-text-schema-v3.cjs` | 不含 UI；侧栏无单测，走手工清单 | — |

## 9. 验收与风险

### 9.1 验收

- [ ] S2：进层后 40 次随机点选非同层元素，误命中 0 次。
- [ ] S7：切页 ≤100ms 无白屏；收起→`fit()` ≤300ms，取景偏差 ≤2px。
- [ ] 10 张卡片滚动 60fps；缩略图全量重绘 ≤60ms。
- [ ] 顶栏与侧栏选中态 40 次切换 0 次不一致。
- [ ] 键盘：`Alt+1/2/0`、方向键、Enter、Space、`Ctrl+]/[` 全部可达；焦点环可见。
- [ ] 刷新后 `{tab, collapsed}` 保持；非法 localStorage 回默认。

### 9.2 风险

| 风险 | 触发 | 缓解 |
| --- | --- | --- |
| DOM 大挪移导致 `id` 重复/事件丢失 | 搬 sec | 用 `data-panel` 而非位置查询；搬完跑 `grep id=` 去重 |
| `.panel.collapsed` 被快照面板复用 | CSS 选择器冲突 | 拆成 `.side-tabs.collapsed` 与 `.snapshot-panel.collapsed` |
| 收起动画期命中错位 | 180ms 内点击 | 过渡期 `pointer-events:none`；`transitionend` 后重算 |
| 缩略图拖慢拖动 | 滑块连续 input | 300ms 防抖 + 拖动期不画 |
| 锁定层仍被键盘进入 | Tab 焦点 | `aria-disabled` + Enter 拒绝 + toast |

## 变更记录

| 日期 | 版本 | 变更 |
| --- | --- | --- |
| 2026-11-24 | v1.0 | 首版：标签页、状态机、卡片、缩略图、两页分工、a11y |
