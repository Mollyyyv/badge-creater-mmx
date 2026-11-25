# 界面布局与交互重构 · 完整解决方案（总册）

> 版本：v1.0（2026-11-25）
> 决策基线：主控已拍板 ① 两页签等宽 ② 复制/删除图标化进图层卡 ③ 右键五种分布新建文本框 ④ 参数调试改右侧可拖拽浮窗 ⑤ 顶栏字重排 ⑥ 导出四项参数收进弹层
> 适用仓库：`C:\Users\mumuxi\Desktop\徽章生成器-伪3D`（原生 JS + PixiJS v7.4.2 Filter，`file://` 直接运行，无构建）
> 文档关系：本册是唯一真源；分册只补充细节，不改本册字段语义。

---

## 0. 一页结论

**现状本质**：图层栈、参数卡、导出参数三处都停留在「功能能用、布局与操作路径不顺手」的状态——两个页签挤在左侧 340px 栏的一角、复制/删除必须先在工具栏选层再点按钮、参数卡以「抽屉 + 图层名壳子 + 内层卡」两层嵌套贴在左栏底部、导出四个下拉框占满顶栏并把按钮文字压成 12.5px 深灰。

**目标**：把左栏做成设计软件常用的「等宽页签 + 卡片内图标操作」结构；参数卡从左侧抽屉升级为「右侧弹出、单层卡壳、全窗口可拖拽」的浮窗；文本图层右键即可在光标处新建五种分布的文本框；顶栏只保留动作按钮，导出四项参数进入锚定弹层。

**落地顺序**：`P0 结构止血与等宽页签（1 人日）→ P1 图层卡/浮窗/右键菜单（2 人日）→ P2 顶栏与导出弹层（1 人日）→ P3 回归收口（1 人日）`，合计 5 人日。

**硬边界**：不改着色器、SDF、烘焙与合成；同一参数下导出 PNG 必须与改造前逐字节一致；任何一步失败都不得白屏，最差回退到旧交互。

---

## 1. 目标、非目标与成功标准

### 1.1 目标

| # | 目标 | 用户可见结果 |
| --- | --- | --- |
| G1 | 左栏两个页签视觉等宽 | 「图层」「素材与参数」各占左栏一半宽度，误差 ≤ 1px，选中态一眼可辨 |
| G2 | 图层操作图标化、就地可点 | 每个文本图层卡片上直接有「参数 / 复制 / 删除」图标；底板层、图案层卡片有「清空」图标；工具栏不再有复制/删除 |
| G3 | 键盘与拖拽可管理图层顺序 | 选中文本层按 `Ctrl+C` 复制整层；上下拖动卡片即改变前后遮挡，落点有 2px 插入线 |
| G4 | 文本图层右键新建五种分布文本框 | 右键文本层卡片或画布，出现「新建文本框 ▸ 直排/上弧线/下弧线/整圈环字/斜排」，创建后自动聚焦输入 |
| G5 | 参数调试改为可拖拽浮窗 | 点「参数」后卡片从右侧出现，只有一层卡壳，可拖到任意位置，位置被记住，Esc/× 关闭 |
| G6 | 顶栏文字清晰、导出参数收进弹层 | 顶栏按钮白字 13.5px/600 以上对比度；点「导出图片」弹出四项参数卡片，确认后才导出 |

### 1.2 非目标

- **不做**：新增或修改任何材质/光照参数、着色器 uniform、SDF 编码。
- **不做**：允许底板层 / 图案层参与拖拽排序（它们是固定层）。
- **不做**：多浮窗并存（同一时刻只一个参数浮窗；切换图层时复用同一窗口）。
- **不做**：文本框级别的复制/粘贴（本次 `Ctrl+C` 只作用于图层）。
- **不做**：导出新增格式、新增分辨率档位、导出预设管理。
- **不做**：移动端 / 触屏专属布局（仍以桌面 1280px 以上为主，窄屏只保证不重叠、可滚动）。
- **不做**：替换 emoji 图标为图标字体（列为 P3 建议项，不阻塞验收）。

### 1.3 成功标准

基准样例：内置示例徽章 + 3 个文本层（直排 / 上弧线 / 整圈环字）+ 底板开启。同一台机器、同一浏览器、窗口 1440×900。

| # | 成功标准（可测） | 判定 |
| --- | --- | --- |
| S1 | 两页签宽度差 | `|w1 − w2| ≤ 1px`（CDP 取 `getBoundingClientRect().width`） |
| S2 | 图层卡图标齐全 | 文本卡含 5 个可点按钮（参数/复制/删除/显隐/锁定）；底板/图案卡各含「清空」 |
| S3 | 工具栏无复制/删除 | `#btn-layer-dup`、`#btn-layer-del` 从 DOM 消失 |
| S4 | Ctrl+C 复制 | 文本层数 +1，新层名以「 副本」结尾，`Ctrl+Z` 一次可撤销 |
| S5 | 拖拽排序 | 拖动第 3 张文本卡到第 1 张上方，数组顺序反转对应项，画布遮挡随之改变，`Ctrl+Z` 可撤销 |
| S6 | 右键五分布 | 菜单出现 5 个布局项；任选其一层内框数 +1，新框 `layout.kind` 等于所选 |
| S7 | 浮窗单壳 | 浮窗内 `details.sec` 的 `border-width` 计算值为 0，浮窗外壳有且仅有一个 1px 边框 |
| S8 | 浮窗可拖拽 | 拖动握把 120px 后 `left/top` 变化，刷新页面后位置保持（±2px） |
| S9 | 顶栏可读 | 顶栏所有按钮文字前景/背景对比度 ≥ 4.5:1，字号 ≥ 13px |
| S10 | 导出弹层 | 顶栏直接子元素中不再有 `#sel-export-*`；点「导出图片」弹出含四项参数的卡片 |
| S11 | 渲染零回归 | 同一快照下 2048 PNG 与改造前 `SHA-256` 相同 |
| S12 | 无 JS 异常 | CDP `Runtime.exceptionThrown` 数量 = 0 |

---

## 2. 总体架构

### 2.1 分层（现状与改造后）

```
┌──────────────────────────────────────────────────────────────┐
│ index.html 顶栏 .topbar                                       │
│  [返回][品牌] … [导出进度] [收起参数][快照][导出图片▾]          │
│                                   └─ #export-pop（body 级浮层） │
├───────────────┬──────────────────────────┬───────────────────┤
│ 左栏 .panel    │ 画布 .stage               │ 右栏 快照 .panel   │
│ ┌───────────┐ │  canvas-wrap              │                   │
│ │页签 1fr1fr│ │   sel-overlay（框/菜单）   │                   │
│ ├───────────┤ │                           │                   │
│ │图层卡×N    │ │        ┌──────────────┐   │                   │
│ │ 图标操作   │ │        │ 参数浮窗      │←──┼─ 默认右侧弹出     │
│ └───────────┘ │        │ (body 级 fixed)│  │                   │
│  页签2 素材   │        └──────────────┘   │                   │
└───────────────┴──────────────────────────┴───────────────────┘
                     ↑ 右键菜单 #ctx-menu（body 级 fixed, z=55）
```

关键点：**参数浮窗与右键菜单都挂到 `document.body`**。原因：左栏 `.side-tabs` 设了 `overflow:hidden`（`css/style.css:79`），浮层留在内部会被裁剪；`position:fixed` 虽然多数情况能逃逸裁剪，但一旦祖先出现 `transform/filter` 就会重新被包含，语义不可靠。DOM 迁移不改控件 id，因此 `ui.js` 既有的事件绑定全部继续有效（这是上一轮「参数卡迁移」已经验证过的做法，见 `js/ui.js:1445-1498`）。

### 2.2 关键设计决策

| 决策 | 选择 | 理由 |
| --- | --- | --- |
| 页签等宽实现 | `.side-tabbar` 改 `display:grid; grid-template-columns:1fr 1fr 28px` | 两页签天然等宽，收起按钮占固定 28px，不挤占页签宽度；比 `flex:1` + 绝对定位更稳 |
| 卡片操作入口 | 图标直接放进 `.layer-card`，参数仍保留「参数」文字胶囊 | 复制/删除是低频破坏性操作，图标 + `title` 足够；参数是高频入口，保留文字可发现性 |
| 删除语义 | 文本层 = 删除；图案层 = 清空（确认）；底板层 = 清空（关闭+复位） | 固定层不能真正消失；图案 SVG 不在撤销快照内，必须确认；底板可逆，无需确认 |
| 图层显示顺序 | 文本层在列表中「上层在前」（数组尾先渲染） | 设计软件惯例：列表顶 = 画面顶；同时修正现状「数组头在上」导致的拖拽方向反直觉 |
| 浮窗壳层 | 浮窗提供唯一外框，内部 `details.sec` 边框/阴影归零 | 满足「不要两层嵌套」；`details` 自己的 `summary` 就是窗口标题，无须再加图层名壳 |
| 浮窗定位 | `position:fixed` + 视口坐标，默认右侧（快照面板左侧），位置存 localStorage | 符合「从右侧栏位置弹出、全界面可移动」；不写进快照，避免污染设计数据 |
| 右键菜单 | 新建 `js/context-menu.js` 单例，画布框菜单保留但追加「新建文本框」行 | 两处入口需要同一套五项分布，抽公共菜单避免两份常量漂移 |
| 新框初始几何 | 纯函数 `boxPresetForLayout(kind, opts)` | 可 Node 单测、可被画布/卡片/未来快捷键复用；UI 不硬编码尺寸 |
| 导出弹层 | 原四个 `sel-export-*` 控件整体移入 `#export-pop`，`#btn-export` 改为开关 | id 不变 → `main.js:2162-2173` 的读取逻辑零改动，回归面最小 |

### 2.3 运行时数据流（一次「右键新建上弧线文本框」）

```
contextmenu(card|canvas)
  → NS.contextMenu.open(items)
  → 用户点「上弧线」
  → NS.textLayers.boxPresetForLayout('archUp', {rect|fontSize})
  → handlers.onAddTextBox(layerId, patch)            [main.js:2390]
  → withHistory('新建文本框', addTextBox)             [main.js:517-543]
  → clampBox → l.boxes.push → selectedBoxIds=[id]
  → syncLayerMirror → refreshBox(bake) → syncTextPass(atlas)
  → sync()（uniform 更新）→ NS.ui.updateTextPanel()
  → ensureLayerParams(l.id) → showLayerParams()（浮窗）
  → focusTextEditor()（textarea 聚焦，直接输入）
```

关键约束：**新建框不得触发 SDF 重建**；只允许一次框级烘焙 + 一次 atlas 合成（现状即如此，见 `main.js:536-541`）。

---

## 3. 数据契约（唯一真源）

### 3.1 图层顺序

```ts
/** 文本层数组：下标 0 = 最底，末尾 = 最顶；z 必须满足 z === 10 + index */
type TextLayerStack = TextLayer[];

/** 固定层不参与排序，渲染顺序恒定：group → textLayers(底→顶) → pattern → base */
type FixedLayerId = 'group' | 'base' | 'pattern';
```

| 字段 | 约束 | 校验失败处理 |
| --- | --- | --- |
| `textLayers.length` | 0..8（`LAYER_MAX`，`text-layers.js:18`） | 复制/新建拒绝，toast「文本图层最多 8 层」 |
| `textLayers[i].z` | 整数，`10 + i` | 任何重排/新增/删除后统一 `arr.forEach((l,k)=>l.z=10+k)` |
| `textSelection` | 必须是现存层 id 或 `null` | 删除后回退到相邻层或 `null` |
| `paramsLayerId` | `'base'|'pattern'|textId|null`，不持久化（`main.js:59-60`） | 层不存在时关闭浮窗 |

**显示顺序**：列表自上而下 = `group` → `textLayers` 倒序 → `pattern` → `base`。禁止在 DOM 层单独排序而不改数组——数组是唯一真源。

### 3.2 新增纯函数契约

```ts
/**
 * 按布局分布生成一个「新建文本框」初始框。
 * @param kind   'straight' | 'archUp' | 'archDown' | 'ring' | 'diagonal'
 * @param opts   { rect?: Rect; fontSize?: number; font?: string; fill?: Fill; material?: number }
 * @returns      全新 Box（id='b1' 占位，由 addTextBox 重新编号），已 clampBox
 */
boxPresetForLayout(kind, opts?): Box

/**
 * 在有序 id 列表中移动某项到目标项之前/之后，返回新数组（不修改入参）。
 * @param ids       有序 id（数组顺序即 z 顺序）
 * @param dragId    被拖动项
 * @param targetId  目标项
 * @param placeAfter true=放到目标之后（更高层）
 */
moveIdTo(ids: string[], dragId: string, targetId: string, placeAfter: boolean): string[]
```

| 输入 | 约束 | 失败处理 |
| --- | --- | --- |
| `kind` | 必须属于 `LAYOUT_KINDS` | 回退 `'straight'` |
| `opts.rect` | `w/h ∈ [8/2048, 4]`，x/y ∈ [-0.5, 1.5] | 交给 `clampBox` 夹紧 |
| `moveIdTo` 的 id | dragId/targetId 均存在且不同 | 原样返回入参副本（幂等） |

### 3.3 UI 偏好存储（不进入快照）

| 键 | 结构 | 写入时机 | 读取容错 |
| --- | --- | --- | --- |
| `badge.paramFloat.v1` | `{ x:number, y:number }` 视口坐标 | 浮窗拖动结束（500ms 防抖） | JSON 解析失败/非数字 → 用默认右侧位置 |
| `badge.export.v1` | `{ format:'png'|'jpeg'|'webp', size:1024|2048|4096, background:'transparent'|'white', quality:number }` | 弹层内每次变更 | 逐字段校验，非法项回默认（复用 `export-config.js` 的归一化口径） |

### 3.4 右键菜单项契约

```ts
type MenuItem =
  | { separator: true }
  | { label: string; icon?: string; shortcut?: string; disabled?: boolean;
      danger?: boolean; onSelect?: () => void; submenu?: MenuItem[] };
```

| 约束 | 值 |
| --- | --- |
| 同时只允许一个菜单 | `NS.contextMenu.open` 前先 `close()` |
| 视口内定位 | 菜单右/下越界时向左/上翻转，边距 8px |
| 关闭条件 | 点击外部 / Esc / 滚动 / 窗口 resize / 选择任一项 |
| z-index | 55（高于画布框菜单 6、浮窗 45；低于 toast 60、modal 70） |

### 3.5 旧数据迁移

本方案**不新增持久化设计字段**，无需数据迁移。既有快照中的 `textLayers[]` 顺序与 `z` 继续有效；若历史快照出现 `z` 与下标不一致，加载后由 `restoreHistorySnapshot` / `deserialize` 的既有逻辑按数组顺序重烘，不做额外改写（避免破坏 JSON 1:1 往返）。

---

## 4. 关键管线

### 4.1 打开参数浮窗

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 点卡片「参数」 | `layer-stack.js` 调 `handlers.onOpenLayerParams(id)` | 层不存在 → 关闭浮窗 |
| 2 | 选中层 | 文本层同时设 `textSelection` 与首框选中（`main.js:655-670`） | 无框 → 只开参数，不选中框 |
| 3 | 迁移卡节点 | `moveParamsToSlot(id)` 把 `details[data-panel]` 从 stash 移入 `#layer-param-slot` | 节点缺失 → 关闭浮窗并 toast |
| 4 | 定位 | 首次用右侧默认位；有存档用存档；越界夹紧 | 视口过窄 → 夹到 8px 边距 |
| 5 | 刷新值 | base→`updateBase()`；pattern→四件套；text→`updateTextPanel()` | 任一抛错 → 保留上一次内容，不白屏 |
| 6 | 标记 | 卡片加 `.params-open`，浮窗 `hidden=false` | — |

### 4.2 拖拽重排图层

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | `dragstart` | 只允许文本卡；记录 `dragId`，加 `.dragging` | 拖固定层 → 不启动 |
| 2 | `dragover` | 目标必须是文本卡；按指针在卡片上半/下半加 `.drop-before/.drop-after` | 无目标 → 清除插入线 |
| 3 | `drop` | 用显示序 → 数组序换算出目标位置；调 `handlers.onMoveTextLayerTo(id,to)` | 目标相同 → 不写历史 |
| 4 | 提交 | `withHistory('重排文本层')` → 重排数组 → `z=10+k` → 清 atlas → 重合成 | 合成失败 → 保留旧 atlas，toast 提示 |
| 5 | 收尾 | 清插入线、移除 `.dragging`、重绘列表 | — |

**显示序换算**：显示下标 `v` 与数组下标 `a` 满足 `a = n - 1 - v`。禁止在 `drop` 里直接 `arr.splice(v)`——必须先映射到数组下标，或用 `moveIdTo` 以 id 为准，避免 off-by-one。

### 4.3 右键新建文本框

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 触发 | 文本卡 `contextmenu` 或画布 `contextmenu`（文本模式） | 非文本模式右键画布 → 不弹菜单 |
| 2 | 菜单 | `NS.contextMenu.open`，项 = 五种分布 | 无文本层 → 先建层再建框 |
| 3 | 生成 | `boxPresetForLayout(kind, opts)` | 未知 kind → straight |
| 4 | 落位 | 卡片入口用层内居中；画布入口用光标 UV 居中 | 光标在画布外 → 回退居中 |
| 5 | 创建 | `handlers.onAddTextBox` → 历史一条、烘焙一次、聚焦输入 | 达 12 框上限 → toast，不写历史 |

### 4.4 导出

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 点「导出图片」 | 只开关 `#export-pop`，不触发导出 | 弹层已在 → 关闭 |
| 2 | 改参数 | 四个控件触发既有 change/input 逻辑 | 非法质量 → `normalizeExportConfig` 夹到 0.6..1 |
| 3 | 点「导出」 | 关闭弹层 → `handlers.onExport()` | 导出失败 → 保留弹层参数，toast 报错 |
| 4 | 导出中 | 顶栏进度条 + 按钮「导出中…」，禁用触发与确认 | 结束恢复「导出图片」 |

---

## 5. 逐项落地（对应六项需求）

### 5.1 需求 1：左栏两页签各占一半

**目标**：`#tab-layers` 与 `#tab-params` 等宽，视觉上各占左栏一半。

**根因**：`.side-tabbar` 是 `display:flex`（`css/style.css:80-84`），`.side-tab` 没有 `flex` 伸缩权重（`css/style.css:85-89`），宽度由文字 + 12px 左右内边距决定；「图层」两字与「素材与参数」五字天然不等宽，右侧还要留 26px 收起按钮（`css/style.css:92-97`）。

**改动**：
1. `css/style.css` 的 `.side-tabbar` 改为 `display:grid; grid-template-columns:1fr 1fr 28px; gap:4px; height:44px; padding:6px 8px;`。
2. `.side-tab` 增加 `display:flex; align-items:center; justify-content:center; min-width:0; white-space:nowrap; border-radius:8px; font-size:13px;`。
3. 选中态由「下划线」改为「白底胶囊 + accent 文字 + 1px 边框」，与顶栏按钮同语义。
4. `.side-collapse` 去掉 `margin-left:auto`，改为 grid 第三列的 26×26 居中按钮。
5. 折叠态 `.side-tabs.collapsed` 规则不变（整条 tabbar 隐藏）。

**验收**：CDP 取两个 tab 的 `getBoundingClientRect().width`，差值 ≤ 1px；1440/1280/1024 三档窗口均成立；键盘 `Alt+1/Alt+2` 仍可切换（`ui.js:1434-1437` 不动）。

### 5.2 需求 2：图层卡图标操作、Ctrl+C、拖拽排序、固定层清空

**目标**：复制/删除从工具栏移到每个图层卡片；文本层支持 `Ctrl+C`；拖拽改变前后关系；底板/图案的删除 = 清空。

**根因**：
- 工具栏 `#btn-layer-dup` / `#btn-layer-del` 位于 `index.html:845-846`，依赖 `state.textSelection`（`layer-stack.js:287-296`），未选层时是死按钮；
- 卡片动作只有「参数 / 显隐 / 锁定」（`layer-stack.js:136-184`），没有复制/删除；
- 列表按 `group → base → pattern → textLayers` 正序渲染（`layer-stack.js:251-256`），数组头（最低层）显示在最上面，与设计软件相反；
- 拖拽只支持文本卡作为目标（`layer-stack.js:218-241`），且 `drop` 用显示下标直接当数组下标（`layer-stack.js:232-239`），反转显示后必须换算法；
- 底板层、图案层不可删除；`onClearSvg()` 会 `history.clear()`（`main.js:2266`），清空图案不可撤销。

**改动**：
1. `index.html` 删除 `#btn-layer-dup`、`#btn-layer-del` 两个按钮（`index.html:845-846`），工具栏只留「＋ 文本层」「＋ 文本框」。
2. `layer-stack.js` 卡片动作区新增：文本层 `参数`（保留文字胶囊）、`复制`（`⧉`）、`删除`（`🗑`）、`显隐`、`锁定`；底板/图案层 `清空`（`🗑`，`title` 分别为「清空底板」「清空图案」）。所有图标按钮带 `aria-label` 与 `title`。
3. 新增 handlers：`onDuplicateLayer(id)`（文本层走 `duplicateTextLayer`；固定层 no-op）、`onClearLayer(id)`（pattern → 确认后清空；base → 关闭并复位）、`onCopySelectedLayer()`。
4. `main.js:1619-1662` 增加：`Ctrl/Cmd+C` 且焦点不在输入控件、`layerMode==='text'`、`textSelection` 存在 → `onCopySelectedLayer()`；不拦截浏览器复制（仅在条件满足时 `preventDefault`）。
5. 列表渲染顺序改为 `group → textLayers 倒序 → pattern → base`；新增纯函数 `textLayers.moveIdTo` 处理重排。
6. 拖拽落点：文本卡上下半区显示插入线；drop 后调用 `onMoveTextLayerTo`，由数组统一重排 `z`。
7. 固定层清空语义：
   - 图案：弹确认「移除图案后需重新导入才能恢复，是否继续？」→ 确认后清空 `parsed/geom/region/fill`，**不**调用 `history.clear()`，保留文本层与底板；
   - 底板：`enabled=false` + 形状/边框/颜色复位 + `baseTransform` 复位，写一条历史「清空底板」，toast「已清空底板（可在参数面板重新启用）」。
8. `help.js` 三处文案同步（「悬停卡片点参数调试」→「点卡片上的参数」；复制/删除快捷键说明）。

**验收**：
- 文本卡 5 个按钮均可点，`title` 正确；底板/图案卡只有「清空」+ 显隐；
- `Ctrl+C` 后层数 +1、名称后缀「 副本」、`Ctrl+Z` 一次回到复制前；
- 拖第 3 张到第 1 张上方后，`state.textLayers` 顺序与画布遮挡一致；`Ctrl+Z` 一次恢复；
- 图案清空弹确认，取消则无任何变化；底板清空后 `state.base.enabled === false`；
- 刷新后顺序保持（快照/序列化沿用数组顺序）。

### 5.3 需求 3：文本图层右键新建五种分布文本框

**目标**：在文本图层内右键 → 新建文本框 → 直排/上弧线/下弧线/整圈环字/斜排。

**根因**：现有右键菜单只存在于画布文本框（`selection-overlay.js:404-414`），菜单项是字体/字号/材质/布局下拉（`selection-overlay.js:113-119`），没有「新建文本框」；图层卡片完全没有右键；层内新增框只能点工具栏「＋ 文本框」（`index.html:844`），且固定使用 `defaultBox`（`main.js:526`），无法指定分布。

**改动**：
1. 新增 `js/context-menu.js`（单例、body 级、submenu、键盘导航），`index.html` 在 `selection-overlay.js` 之后引入。
2. `text-layers.js` 新增 `boxPresetForLayout(kind, opts)` 并导出；五种分布初始参数见分册 ③ 表 3-2。
3. `selection-overlay.js` 的框菜单追加一行「新建文本框」+ 5 个布局 chip，或二级菜单；框菜单 action 增加「复制框」。
4. `layer-stack.js` 文本卡 `contextmenu` → 菜单：`新建文本框 ▸ 5 项`、`复制图层`、`重命名`、`删除图层`；底板/图案卡 → `清空`。
5. 画布空白处 `contextmenu`（仅 `layerMode==='text'`）→ 同一菜单；用 `NS.renderer.screenToSdfUv(clientX, clientY)` 取光标 UV，作为新框中心。
6. 创建后 `addTextBox` 既有流程负责聚焦与打开参数浮窗。

**验收**：
- 两处右键均出现 5 个布局项，顺序固定为 直排/上弧线/下弧线/整圈环字/斜排；
- 任选一项后层内框数 +1，`box.layout.kind` 等于所选，`fit==='text'`；
- 连续点 5 次得到 5 个不同 kind 的框，各自落在预期区域（直排/斜排在中心带、上弧偏上、下弧偏下、环字居中覆盖）；
- 达 12 框上限时 toast 且不写历史；
- `Esc` 关闭菜单，点击外部关闭，菜单不超出视口。

### 5.4 需求 4：参数调试改右侧可拖拽浮窗、去掉两层壳

**目标**：点「参数」后卡片从右侧弹出，只有原内层功能卡，无图层名外壳；可拖到系统任意位置；不再贴左栏悬浮。

**根因**：
- 抽屉 `#layer-params-drawer` 在 `#pane-layers` 内（`index.html:853-861`），CSS `position:sticky; bottom:0`（`css/style.css:171-176`）→ 只能贴在左栏底部；
- 抽屉自带 `lpd-head` 图层名壳（`index.html:854-859`）+ 内层 `details.sec` 卡，形成两层边框/阴影；
- `showLayerParams()` 最后 `drawer.scrollIntoView()`（`ui.js:1517`），浮窗化后会造成页面滚动；
- `main.js` 中 `ensureLayerParams` / `openLayerParams` / `closeLayerParams` 各定义了**两遍**（`main.js:654-710`），后定义的函数覆盖前者，属合并残留的重复代码。

**改动**：
1. `index.html` 抽屉改为浮窗骨架（保留 id `layer-params-drawer`）：去掉 `lpd-head`/`lpd-kind`/`lpd-name`/`lpd-sub`，只留一个绝对定位的 20px 握把 `#lpf-grip`（`⠿`）与关闭钮 `#lpd-close`（`×`），内容容器仍为 `#layer-param-slot`。
2. `css/style.css`：`.layer-params-drawer` 改 `position:fixed`、`z-index:45`、宽 340px、最大高 72vh、单层边框/阴影；`.lpd-body > .sec { border:0; box-shadow:none; background:transparent; }`，`.sec + .sec { border-top:1px solid var(--border); }`。
3. `ui.js` 新增 `initParamFloat()`：把节点 `document.body.appendChild`（portal）、读位置、绑定握把拖拽（pointer capture + 4px 阈值）、resize 夹紧、Esc 关闭、位置 500ms 防抖持久化。
4. `showLayerParams()` 删除 `scrollIntoView`，改为「首次打开定位到右侧」；`closeLayerParams()` 同步 `.params-open`。
5. `main.js` 删除重复的 `ensureLayerParams`/`openLayerParams`/`closeLayerParams` 定义块（保留 `main.js:690-710` 这一版），并补注释说明唯一入口。
6. 浮窗跟随图层切换：`onOpenLayerParams` 复用同一节点，只换内容与标题。

**验收**：
- 浮窗 `getComputedStyle(...).position === 'fixed'`，且 `parentNode === document.body`；
- 浮窗内第一个 `details.sec` 的 `border-top-width === '0px'`，浮窗外壳有 1px 边框；
- 拖动握把 120px，`left/top` 变化且刷新后保持 ±2px；
- 左栏滚动时浮窗位置不变（不再 sticky）；
- Esc 与 × 均可关闭；再次点同一层「参数」是切换（关闭）；
- 无重复定义的 `openLayerParams`（静态测试断言只出现 1 次）。

### 5.5 需求 5：顶栏字体颜色与大小

**目标**：顶栏所有按钮文字清晰可读。

**根因**：`.btn` 默认 `color: var(--text-2)`（#374151）+ 白底（`css/style.css:392-396`）；顶栏里 `#btn-toggle-panel`、`#btn-toggle-snapshot` 用 `.btn.ghost` 只去掉背景（`css/style.css:401`），于是深灰字压在 `#102E79` 深蓝上，对比度约 3.1:1，低于 AA 4.5:1；字号 12.5px 偏小；`setExporting()` 还会把按钮文案改成「导出透明 PNG」（`ui.js:1331-1334`），与「导出图片」不一致且更长。

**改动**：
1. 顶栏作用域样式：`.topbar .btn { color:#fff; background:rgba(255,255,255,.10); border-color:rgba(255,255,255,.38); font-size:13.5px; font-weight:600; height:34px; padding:0 13px; white-space:nowrap; }`；hover `background:rgba(255,255,255,.18)`、`border-color:#fff`；disabled `opacity:.5`。
2. `.topbar .btn.primary { background:var(--accent); border-color:var(--accent); color:#fff; font-weight:700; }`（`#E6212A` 对白字对比度 4.57:1）。
3. `.topbar select` 高度 34px、字号 13px；`.plabel` 12px、`rgba(255,255,255,.92)`；`.brand-sub` 12px、`rgba(255,255,255,.78)`。
4. `#btn-export` 文案固定「导出图片」，`aria-haspopup="dialog"`、`aria-expanded` 同步。
5. `setExporting()` 恢复文案改为「导出图片」，并同时禁用 `#btn-export-confirm`。
6. 窄屏（<1200px）：隐藏 `.brand-sub`，顶栏 `gap:8px`，按钮 `padding:0 10px`，避免换行/截断。

**验收**：顶栏按钮文字对比度 ≥ 4.5:1（用取色脚本计算）；字号 ≥ 13px；1440 宽下顶栏不换行、不出现文字被裁；导出中/结束后文案正确复位。

### 5.6 需求 6：导出四项参数收进弹层

**目标**：顶栏不再直接展示四个选择框；点「导出图片」弹出卡片，卡片内选四项参数并确认导出。

**根因**：格式/背景/质量/分辨率四个控件直接排在顶栏（`index.html:814-829`），占约 460px 宽，挤压品牌与按钮，也把 12.5px 深灰字问题放大。

**改动**：
1. `index.html` 删除顶栏直排控件，`#btn-export` 改为触发器；新增 body 级 `#export-pop`（`role="dialog"`、`aria-label="导出设置"`），内部**原样保留** `#sel-export-format` / `#sel-export-res` / `#sel-export-bg` / `#sel-export-quality`，再加 `#export-name-preview` 与 `#btn-export-confirm`。
2. `css/style.css` 新增 `.export-pop`（fixed、z 46、宽 320、右对齐按钮、单层边框、阴影、方向箭头）。
3. `ui.js` 新增 `initExportPopover()`：`#btn-export` 点击开关；外部点击/Esc/滚动关闭；resize 重新定位；导出开始关闭；`aria-expanded` 同步；参数变更写 `badge.export.v1`。
4. `#btn-export-confirm` 点击 → `handlers.onExport()`；导出中禁用。
5. 背景项在 `format==='jpeg'` 时禁用并强制「白底」（`export-config.js` 已有归一化，UI 只做视觉联动）；质量项在 `png` 时禁用。
6. 文件名预览随格式/分辨率变化：`徽章-<size>px.<ext>`。

**验收**：
- 顶栏直接子元素中不存在 `#sel-export-*`；
- 点「导出图片」弹层出现且四项可改；再点关闭；
- 选 JPEG 时背景变「白底」且禁用；选 PNG 时质量禁用；
- 点「导出」后下载文件名与预览一致，分辨率符合所选；
- 与改造前同参数导出 PNG 的 SHA-256 相同（S11）。

---

## 6. 测试矩阵

| 类型 | 覆盖 | 工具/命令 | 通过标准 | 频率 |
| --- | --- | --- | --- | --- |
| 纯函数单测 | `boxPresetForLayout` 五分布、`moveIdTo` 边界 | `node test-text-box-preset.cjs` | 断言全过；5 种 kind 的 `rect`/`layout` 字段精确匹配；`moveIdTo` 首/尾/相邻/未知 id 全绿 | 每次提交 |
| 静态契约 | DOM id 迁移、工具栏删除、图标存在、浮窗 CSS、导出弹层、Ctrl+C、无重复函数 | `node test-ui-shell.cjs` | 全部 ok；重复定义计数 = 1 | 每次提交 |
| 既有回归 | 图层入口/参数卡/文本交互契约 | `node test-layer-entry.cjs` | 更新后全绿（允许改断言，不允许删覆盖） | 每次提交 |
| 渲染回归 | SDF/文本/导出配置 | `node test-base-sdf.cjs && node test-stroke-sdf.cjs && node test-text-bake.cjs && node test-export-config.cjs` | 全绿 | 每次提交 |
| 浏览器冒烟 | 等宽、图标、浮窗 fixed、拖拽、右键五分布、导出弹层 | `node scripts/ui-smoke.mjs` | 12 条断言全 PASS，`Runtime.exceptionThrown = 0` | 每个任务卡完成时 |
| 像素回归 | 导出结果不受 UI 影响 | 改造前后各导出 2048 PNG，`Get-FileHash -Algorithm SHA256` | 哈希相同；若编码器写入可变元数据导致哈希不同，改用 `server/node_modules/pngjs` 解码后逐像素比较，要求 maxAbsDiff = 0 | P3 门 |
| 手工验收 | 对比度、拖拽手感、窄屏 | 演示脚本第 10 章 | 逐条符合预期 | P2/P3 门 |

---

## 7. 性能预算

| 场景 | P50 | P95 | 测量点 | 当前基线 |
| --- | --- | --- | --- | --- |
| 页签切换 / 图标点击 | ≤ 16ms | ≤ 33ms | `performance.now()` 包住 click → 下一帧 | 未测（本方案新增） |
| 参数浮窗打开（含节点迁移 + 值回填） | ≤ 50ms | ≤ 100ms | click → `requestAnimationFrame` 两次 | 抽屉现状约 30–60ms |
| 浮窗拖动帧率 | ≥ 58fps | ≥ 55fps | 拖动 2s 采样 `requestAnimationFrame` 间隔 | 未测 |
| 图层重排提交（6 文本层 @2048） | ≤ 120ms | ≤ 200ms | drop → `syncTextPass` 完成 | atlas 重合成现状约 60–150ms |
| 右键菜单打开 | ≤ 16ms | ≤ 33ms | 右键 → 菜单可见 | 未测 |
| 导出弹层打开 | ≤ 16ms | ≤ 33ms | 点击 → 可见 | 未测 |
| 内存增量 | ≤ 2MB | — | 浮窗/菜单常驻节点 + 5 组预设对象 | — |

判定规则：P95 超预算 1.2 倍即判失败；图层重排超 200ms 必须先排查是否误触发全量 SDF 重建（本方案禁止重建）。

---

## 8. 风险登记册

| 编号 | 风险 | P | I | 分数 | 触发信号 | 缓解 | 兜底 | Owner |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| R01 | 浮窗被 `.side-tabs { overflow:hidden }` 裁剪 | 中 | 高 | 8 | 浮窗只显示一条边/被切 | 初始化即 portal 到 body，不依赖 `position:fixed` 逃逸 | 回退为 body 级绝对定位 + resize 重算 | 交互 |
| R02 | 卡片加 5 个图标后 340px 栏放不下、名称全被截断 | 高 | 中 | 8 | 卡片换行/图标溢出 | 缩略图 56→40px、按钮 22px、名称 `min-width:0`；1280 宽度下实测 | 参数改回文字胶囊、复制/删除收进「…」菜单 | 侧栏 |
| R03 | 列表反转后拖拽 off-by-one，层序错乱 | 高 | 高 | 9 | 拖动后目标层偏移一位 | 用 `moveIdTo` 以 id 操作 + 单测覆盖首/尾/相邻 | 回退到正序显示并保留旧 drop 逻辑 | 侧栏/QA |
| R04 | `Ctrl+C` 抢走输入框复制 | 中 | 高 | 8 | 文本框内无法复制文字 | 事件源为 input/textarea/select/contenteditable 时直接 return | 改为 `Ctrl+Alt+C` | 交互 |
| R05 | 图案清空后无法恢复（历史不含 SVG） | 中 | 高 | 8 | 误点清空丢图案 | 二次确认弹窗 + 文案明确后果 | 保留 `state.svgText` 于内存，提供「撤销清空」一次性按钮 | 侧栏 |
| R06 | 底板清空不可撤销（历史快照不含 base 配置） | 中 | 中 | 6 | Ctrl+Z 后底板仍关 | 清空操作写历史前，把 `base` 配置并入 `captureHistorySnapshot` | 不做历史，改为 toast 指引重新启用 | 主控 |
| R07 | 移动 `details` 节点导致某控件事件失效 | 低 | 高 | 6 | 面板内控件点了没反应 | 只移动节点、不改 id；冒烟覆盖 base/pattern/text 三面板各 1 个控件 | 保留原抽屉作为降级开关（feature flag） | 交互 |
| R08 | 导出弹层被顶栏 `overflow` 裁剪 | 低 | 中 | 4 | 弹层下半截被切 | body 级 portal + fixed 定位 | 改为向上弹出 | 顶栏 |
| R09 | main.js 重复函数删除时误删新版本 | 中 | 高 | 8 | 打开参数报 `undefined` | 只删 `main.js:654-687` 这一整段旧副本，保留 690-710；静态测试断言定义次数 = 1 | 用 git diff 逐段核对 | 主控 |
| R10 | 窄屏（<1100px）浮窗与快照面板重叠 | 中 | 低 | 4 | 浮窗压住快照 | 默认位置按快照面板实际宽度计算；拖拽可避开 | 打开时若重叠，自动左移 24px | 交互 |
| R11 | emoji 图标在不同系统渲染差异 | 中 | 低 | 4 | 复制/删除图标显示为方块 | 使用 Unicode 10+ 字符（`⧉` `🗑` `⠿`），字体回退到 Segoe UI Symbol | P3 换内联 SVG | 视觉 |
| R12 | 新增静态测试与旧断言冲突 | 高 | 低 | 6 | CI/本地 `test-layer-entry` 红 | 先更新旧断言再新增；只放宽「结构调整」相关项 | 保留旧测试为 `legacy` 子集 | QA |

高风险（≥8）必须在阶段门复核：R01/R02/R03/R04/R05/R09/R11 中的 8 分项。

---

## 9. DoD 与阶段门

### 9.1 通用 DoD（每个任务卡）

- [ ] 改动文件与任务卡一致，无顺手重构。
- [ ] 新增/修改的纯函数有 Node 单测，且断言写死期望值。
- [ ] `node test-ui-shell.cjs`、`node test-layer-entry.cjs`、`node scripts/ui-smoke.mjs` 全绿。
- [ ] CDP 截图（1440×900）与改动前对比，除目标区域外无视觉变化。
- [ ] 同一快照导出 2048 PNG 哈希不变。
- [ ] 键盘可达：所有新按钮可 Tab 聚焦、有可见 focus、有 `aria-label`。
- [ ] 文案中文、与 `help.js` 一致，无「TBD/TODO」。
- [ ] 控制台无异常、无 404（新增脚本已在 `index.html` 引入）。

### 9.2 阶段门

| 门 | 必须通过 | 阻断条件 | 签字 |
| --- | --- | --- | --- |
| P0 门 | 页签等宽；工具栏复制/删除移除；文本卡 5 图标；旧测试更新后全绿 | 任一卡片溢出换行；`test-layer-entry` 红 | 主控 |
| P1 门 | 浮窗 fixed 且单壳可拖拽；Ctrl+C；拖拽排序；右键五分布；固定层清空语义 | 浮窗被裁剪；排序 off-by-one；Ctrl+C 抢输入框 | 主控 + QA |
| P2 门 | 顶栏对比度 ≥4.5、字号 ≥13；导出弹层四项可改且导出成功 | 顶栏换行/裁字；导出参数读不到 | 主控 |
| P3 门 | 测试矩阵全绿；像素哈希一致；演示脚本 10 分钟可复现 | 任一回归；控制台异常 | 主控 + QA |

---

## 10. 演示脚本（10 分钟）

| 时间 | 动作 | 预期 | 失败兜底 |
| --- | --- | --- | --- |
| 0:00 | 打开 `index.html`，看左栏 | 两页签等宽，选中态为白底胶囊 | 若仍不等宽，检查 grid 列定义 |
| 0:40 | 切到「素材与参数」再切回 | 内容切换无跳动，滚动位置保留 | 检查 `.side-pane[hidden]` |
| 1:20 | 点文本层卡片「参数」 | 右侧弹出单层卡壳浮窗，无图层名外壳 | 检查 portal 与 border 归零 |
| 2:00 | 拖动浮窗到画布左下 | 跟随指针，边界夹紧，松手后位置保持 | 检查 pointer capture |
| 2:40 | 刷新页面 | 浮窗位置保持（±2px） | 检查 localStorage |
| 3:10 | 选中文本层按 `Ctrl+C` | 新增「 副本」层，画布出现第二份文字 | 检查焦点是否在输入框 |
| 3:50 | 拖第 3 张文本卡到第 1 张上方 | 插入线跟随，松手后遮挡顺序改变 | 检查 `moveIdTo` |
| 4:30 | `Ctrl+Z` | 顺序恢复 | 检查历史事务 |
| 5:00 | 右键文本卡 → 新建文本框 → 整圈环字 | 新框出现并聚焦，层内框数 +1 | 检查 `boxPresetForLayout('ring')` |
| 5:40 | 在画布空白处右键 → 上弧线 | 新框在光标附近，布局为上弧 | 检查 `screenToSdfUv` |
| 6:20 | 点图案层「清空」 | 确认弹窗；取消后无变化；确认后图案消失、文本保留 | 检查未调用 `history.clear()` |
| 7:00 | 点底板层「清空」 | 底板关闭，`Ctrl+Z` 恢复 | 检查 base 入历史 |
| 7:40 | 点「导出图片」 | 弹出四项参数卡片，顶栏无下拉框 | 检查 body portal |
| 8:20 | 选 JPEG/2048/质量 0.9 → 导出 | 下载 `徽章-2048px.jpg`，进度条正常 | 检查 `onExport` 读取 id |
| 9:00 | 检查顶栏文字 | 白字清晰、无裁切、无换行 | 对比度脚本 |
| 9:30 | 控制台 | 0 异常 | 看 CDP `Runtime.exceptionThrown` |

---

## 11. 交付物清单

| 交付物 | 计划路径 | Owner | 验收 |
| --- | --- | --- | --- |
| 左栏等宽 + 图层卡图标 + 拖拽 | `index.html` / `css/style.css` / `js/layer-stack.js` / `js/main.js` | 侧栏工程师 | S1–S5 |
| 参数浮窗 | `index.html` / `css/style.css` / `js/ui.js` / `js/main.js` | 交互工程师 | S7–S8 |
| 右键菜单与五分布 | `js/context-menu.js`（新）/ `js/text-layers.js` / `js/selection-overlay.js` / `js/layer-stack.js` | 文本工程师 | S6 |
| 顶栏与导出弹层 | `index.html` / `css/style.css` / `js/ui.js` | 顶栏工程师 | S9–S10 |
| 纯函数测试 | `test-text-box-preset.cjs`（新） | QA | 断言全绿 |
| 静态契约测试 | `test-ui-shell.cjs`（新）、`test-layer-entry.cjs`（更新） | QA | 断言全绿 |
| 浏览器冒烟 | `scripts/ui-smoke.mjs`（更新） | QA | 全 PASS |
| 帮助文案 | `js/help.js` | 交互工程师 | 与最终交互一致 |
| 验收证据 | `plan/2026-11-25_界面布局与交互重构方案/实施状态.md` | 主控 | 每卡附截图/命令输出 |

> 本册只做设计，不改应用代码。按 P0→P1→P2→P3 执行，每阶段结束用第 9 章验收。

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-25 | 初稿 |
| v1.1 | 2026-11-25 | 实施完成：六项需求全部落位；13 个 Node 测试套件 + Chrome 注入式 harness 13/13 PASS；证据见 `实施状态.md` |
