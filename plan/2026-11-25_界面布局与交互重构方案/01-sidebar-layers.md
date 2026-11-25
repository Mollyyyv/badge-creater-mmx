# 01 · 左栏、图层卡与排序（侧栏分册）

> 文档状态：v1.0（可评审）
> 定位：承接总册第 5.1、5.2 节的可实现投影
> 范围：只定义布局/交互/文件级改动/验收；**本文件不改任何应用代码**
> 与总册关系：字段与语义以总册第 3 章为唯一真源

## 0. 结论先行

1. 页签用 **grid `1fr 1fr 28px`** 等宽，收起按钮独占 28px，三档窗口宽度差 ≤ 1px。
2. 图层卡动作改为「参数胶囊 + 复制/删除图标 + 显隐/锁定」，**全部常显**，图标 22×22、缩略图 56→40px。
3. 列表显示顺序改为 **上层在前**（`group → textLayers 倒序 → pattern → base`），数组仍是唯一真源。
4. 拖拽用**纯函数 `moveIdTo` 以 id 计算**，避免显示序与数组序的 off-by-one；落点有 2px 插入线。
5. `Ctrl+C` 只在「文本模式下已选文本层 + 焦点不在输入控件」时复制整层，其他情况放行给浏览器。
6. 固定层删除 = 清空：图案清空二次确认且不 `history.clear()`；底板清空可撤销（历史快照补 `base`）。

## 1. 现状基线

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 页签 | flex 布局，页签无伸缩权重 | `css/style.css:80-91` | 「图层」与「素材与参数」宽度差约 52px |
| 收起按钮 | `margin-left:auto` 挤在页签右侧 | `css/style.css:92-97` | 进一步压缩右侧页签 |
| 工具栏 | `＋文本层 / ＋文本框 / 复制 / 删除` | `index.html:842-847` | 复制/删除依赖选中层，未选层时是死按钮 |
| 卡片动作 | 参数（悬停显形）+ 显隐 + 锁定 | `js/layer-stack.js:136-184` | 无复制/删除；参数按钮 `opacity:0`，触屏不可见 |
| 列表顺序 | `group, base, pattern, textLayers 正序` | `js/layer-stack.js:251-256` | 数组头（最低层）显示在最上面，与设计软件相反 |
| 拖拽 | 只有文本卡可拖，且只接受文本卡为目标 | `js/layer-stack.js:195-241` | 显示序 = 数组序，反转后现有 `drop` 公式必错 |
| 复制 | 仅 `Ctrl+Alt+D` 或工具栏按钮 | `js/ui.js:1432`、`js/layer-stack.js:287-291` | 无 `Ctrl+C` |
| 图案清空 | `onClearSvg()` 清 `parsed/geom/region/fill` 且 `history.clear()` | `js/main.js:2252-2274` | 不可撤销、无确认 |
| 底板清空 | 无此入口 | — | 只能手工关开关+复位参数 |
| 帮助文案 | 写「悬停卡片点参数调试」 | `js/help.js:29,43,85` | 与新交互不符 |

## 2. 布局规格

### 2.1 页签（需求 1）

```
.side-tabs (340px)
┌──────────────────────────────────────────────────┐
│ ┌───────────────┐ ┌───────────────┐ ┌───┐        │
│ │     图层       │ │  素材与参数    │ │ ‹ │        │ 44px 高
│ └───────────────┘ └───────────────┘ └───┘        │
│      1fr                1fr           28px        │
├──────────────────────────────────────────────────┤
│  pane-layers / pane-params                        │
└──────────────────────────────────────────────────┘
```

```css
.side-tabbar {
  flex: none;
  display: grid;
  grid-template-columns: 1fr 1fr 28px;
  gap: 4px;
  align-items: stretch;
  height: 44px;
  padding: 6px 8px;
  border-bottom: 1px solid var(--border);
  background: var(--panel);
}
.side-tab {
  display: flex; align-items: center; justify-content: center;
  min-width: 0; padding: 0 6px;
  border: 1px solid transparent; border-radius: 8px;
  background: transparent; font: inherit; font-size: 13px;
  color: var(--muted); cursor: pointer; white-space: nowrap;
}
.side-tab:hover { background: var(--panel-2); color: var(--text); }
.side-tab.active {
  background: var(--panel); color: var(--text); font-weight: 600;
  border-color: var(--border-strong); box-shadow: var(--shadow-card);
  box-shadow: var(--shadow-card), inset 0 -2px 0 var(--accent);
}
.side-collapse { margin: 0; align-self: center; justify-self: center; }
```

| 参数 | 值 | 理由 |
| --- | --- | --- |
| 页签高度 | 32px（容器 44 − 上下 6） | 与顶栏 34px 按钮接近，点按舒适 |
| 页签间距 | 4px | 两个胶囊视觉上仍各占一半 |
| 字号 | 13px | 与正文一致；原 13px 保留 |
| 选中态 | 白底 + 1px 边框 + 2px accent 内阴影底线 | 深色下划线在浅色栏里不够显眼，胶囊更符合设计软件 |
| 收起按钮 | 26×26 居中于 28px 列 | 不挤占页签宽度 |

**等宽判定**：`|rect(#tab-layers).width − rect(#tab-params).width| ≤ 1`，在 1440/1280/1024 三档均需成立。折叠态（`.collapsed` 24px）不参与判定。

### 2.2 图层卡（需求 2）

```
┌──────────────────────────────────────────────────────┐
│ ┌────┐  文本 · 2                              [参数] │
│ │缩略│  上弧线主标题                      ⧉  🗑  👁  🔒│
│ └────┘                                               │
└──────────────────────────────────────────────────────┘
  40px   meta flex:1                       22×5 ≈ 118px
```

| 元素 | 规格 | 说明 |
| --- | --- | --- |
| 卡片 | `display:flex; gap:8px; padding:6px 8px; border-radius:10px; min-height:56px` | 保持现状高度 |
| 缩略图 | 40×40（原 56×56） | 腾出 16px 给新增图标 |
| 徽标 | 10px，文本层 `文本 · N` | 不变 |
| 名称 | 12.5px，`min-width:0; text-overflow:ellipsis` | 至少能显示 8 个汉字 |
| 参数 | 文字胶囊 30×22，字号 10.5px，常显 | 高频入口，保留文字可发现性 |
| 复制 | `⧉` 22×22，仅文本层 | `title="复制图层（Ctrl+C）"` |
| 删除 | `🗑` 22×22，文本层=删除；底板/图案=清空 | `title` 随类型变化 |
| 显隐 | `👁/🚫` 24×24（现状） | 不变 |
| 锁定 | `🔒/🔓` 24×24，仅文本层 | 不变；固定层不占位 |
| 参数开卡 | `.layer-card.params-open` 左边框 accent | 与浮窗联动 |

卡片 DOM（`layer-stack.js` 生成）：

```html
<div class="layer-card" data-kind="text" data-layer-id="t2" draggable="true">
  <img class="layer-thumb" alt="">
  <div class="layer-meta">
    <span class="layer-badge text">文本 · 2</span>
    <span class="layer-name">上弧线主标题</span>
  </div>
  <div class="layer-actions">
    <button class="layer-params-btn" type="button" title="展开参数调试">参数</button>
    <button class="layer-icon layer-copy" type="button" title="复制图层（Ctrl+C）" aria-label="复制图层">⧉</button>
    <button class="layer-icon layer-del" type="button" title="删除图层" aria-label="删除图层">🗑</button>
    <button class="layer-eye" type="button" title="隐藏图层" aria-label="隐藏图层">👁</button>
    <button class="layer-lock" type="button" title="锁定图层" aria-label="锁定图层">🔒</button>
  </div>
</div>
```

| 操作 | 文本层 | 图案层 | 底板层 | 整体卡 |
| --- | --- | --- | --- | --- |
| 参数 | ✅ | ✅（4 卡组） | ✅ | ❌ |
| 复制 | ✅ | ❌ | ❌ | ❌ |
| 删除/清空 | ✅ 删除 | ✅ 清空（确认） | ✅ 清空 | ❌ |
| 显隐 | ✅ | ✅ | ✅ | ❌ |
| 锁定 | ✅ | ❌ | ❌ | ❌ |
| 拖拽 | ✅ | ❌ | ❌ | ❌ |
| 右键菜单 | ✅ 5 分布 + 层操作 | ✅ 清空 | ✅ 清空 | ❌ |

> 图标字符：`⧉` (U+29C9)、`🗑` (U+1F5D1)、`⠿` (U+283F)。若目标系统缺字，P3 换内联 SVG（不阻塞）。

### 2.3 列表显示顺序

```
显示（上 → 下）            数组（底 → 顶）
┌──────────────┐
│ 整体          │  group       （固定，不参与）
├──────────────┤
│ 文本 C (z=12) │  textLayers[2]  ← 数组尾
│ 文本 B (z=11) │  textLayers[1]
│ 文本 A (z=10) │  textLayers[0]  ← 数组头
├──────────────┤
│ 图案          │  pattern     （固定）
├──────────────┤
│ 底板          │  base        （固定）
└──────────────┘
```

`renderNow()` 的 `items` 构造改为：

```js
const items = [{ kind: 'group', id: 'group' }];
const texts = (st.textLayers || []).slice().reverse();
for (const l of texts) items.push({ kind: 'text', id: l.id, layer: l });
items.push({ kind: 'pattern', id: 'pattern' });
items.push({ kind: 'base', id: 'base' });
```

理由：设计软件（Figma/PS/AE）列表顶 = 画面顶；同时让「向上拖 = 更靠前」符合直觉。

## 3. 关键流程

### 3.1 拖拽重排

**纯函数**（放入 `js/text-layers.js`，可 Node 单测）：

```js
/**
 * 在有序 id 列表中移动某项到目标项之前/之后，返回新数组（不修改入参）。
 * placeAfter = true 表示放到目标之后（更高层 / 数组更靠后）。
 */
function moveIdTo(ids, dragId, targetId, placeAfter) {
  const src = Array.isArray(ids) ? ids.slice() : [];
  const from = src.indexOf(dragId);
  const ti = src.indexOf(targetId);
  if (from < 0 || ti < 0 || dragId === targetId) return src;
  src.splice(from, 1);
  const anchor = src.indexOf(targetId);
  if (anchor < 0) return Array.isArray(ids) ? ids.slice() : [];
  src.splice(placeAfter ? anchor + 1 : anchor, 0, dragId);
  return src;
}
```

**显示序 → 放置方向映射**（关键，易错）：

| 用户动作 | 显示序结果 | 调 `moveIdTo` 的 `placeAfter` |
| --- | --- | --- |
| 拖到目标卡**上半区**（插入到目标上方） | 被拖项在目标前 | `true`（数组里在目标后面 = 更高层） |
| 拖到目标卡**下半区**（插入到目标下方） | 被拖项在目标后 | `false`（数组里在目标前面 = 更低层） |

**边界用例**（写进单测）：

| # | ids | drag | target | placeAfter | 期望 |
| --- | --- | --- | --- | --- | --- |
| 1 | `[a,b,c]` | `a` | `c` | `true` | `[b,c,a]` |
| 2 | `[a,b,c]` | `c` | `a` | `false` | `[c,a,b]` |
| 3 | `[a,b,c]` | `b` | `a` | `true` | `[a,b,c]`（幂等） |
| 4 | `[a,b,c]` | `a` | `a` | `false` | `[a,b,c]`（不变） |
| 5 | `[a,b,c]` | `x` | `a` | `false` | `[a,b,c]`（未知 id 原样） |
| 6 | `[]` | `a` | `b` | `false` | `[]` |

**drop 处理**：

```js
drop(e) {
  const st = getState();
  const ids = (st.textLayers || []).map(l => l.id);
  const after = e.clientY >= card.getBoundingClientRect().top + card.offsetHeight / 2;
  const next = moveIdTo(ids, dragId, item.id, !after); // 上半区 → 数组更高层
  if (next.join() === ids.join()) return;
  handlers.onMoveTextLayerTo(dragId, next.indexOf(dragId));
}
```

`onMoveTextLayerTo` 现状已做「splice → 重编号 z=10+k → 清 atlas → 重合成」（`main.js:638-652`），无需改。

**视觉**：
- 拖动中卡片 `.dragging { opacity:.55 }`；
- 目标上半区 `.drop-before { box-shadow: 0 -2px 0 var(--accent) }`，下半区 `.drop-after { box-shadow: 0 2px 0 var(--accent) }`；
- 固定层不响应 `dragover`，不加插入线；
- 拖到列表空白处：不处理（避免歧义），保持当前顺序。

### 3.2 Ctrl+C 复制

**守卫顺序**（`main.js` 的 `initShortcuts`）：

```
keydown
  → target 是 INPUT/TEXTAREA/SELECT/contentEditable ? return（不拦截）
  → 不是 Ctrl/Cmd（或带 Alt）? return
  → key === 'c' && state.layerMode === 'text' && state.textSelection ?
        onCopySelectedLayer() → 成功则 preventDefault
  → 否则放行（浏览器默认复制）
```

`onCopySelectedLayer()`：

```js
onCopySelectedLayer() {
  if (state.layerMode !== 'text' || !state.textSelection) return false;
  const id = state.textSelection;
  if (!findTextLayer(id)) return false;
  return !!withHistory('复制文本层', () => duplicateTextLayer(id));
}
```

`duplicateTextLayer` 已负责：深拷贝、新 id、名称加「 副本」、上限 8 层、重烘、选中新层（`main.js:494-514`）。上限时 toast 并返回 `null`，此时 `onCopySelectedLayer` 返回 `false`，不 `preventDefault`。

### 3.3 固定层清空

| 层 | 入口 | 语义 | 历史 | 确认 |
| --- | --- | --- | --- | --- |
| 图案 | 卡片 `🗑` / 右键「清空图案」 | `parsed/geom/region/fill/regionGraph` 全部清空；文本层与底板保留 | **不**写历史（SVG 不在快照内，写了也撤不回），也**不**调用 `history.clear()` | ✅ 必须 |
| 底板 | 卡片 `🗑` / 右键「清空底板」 | `enabled=false`、`shape='circle'`、`borderWidth=28`、`borderMaterial='gold'`、`fillColor=[0.5,0.38,0.84]`、`baseTransform` 复位、`baseSdf=null` | ✅ 可撤销（需把 `base` 并入历史快照） | ❌ 不需要 |

**图案确认弹窗**：复用新增的 `NS.ui.confirm()`（`ui.js` 内实现，body 级 mask，`role="alertdialog"`）：

```js
const ok = await NS.ui.confirm({
  title: '清空图案层？',
  message: '移除后需要重新导入 SVG 才能恢复，文本层与底板不受影响。',
  okText: '清空图案',
  danger: true,
});
if (!ok) return;
handlers.onClearPattern();   // 不 clear history
```

**底板清空实现**（`main.js`）：

```js
function clearBase() {
  withHistory('清空底板', () => {
    state.base = {
      enabled: false, shape: 'circle', borderWidth: 28,
      borderMaterial: 'gold', fillColor: [0.5, 0.38, 0.84],
    };
    state.baseTransform = { x: 0, y: 0, scale: 1.2, rotation: 0 };
    state.baseSdf = null;
    fitOnNextBuild = true;
    NS.ui.updateBase();
    NS.ui.updateLayerBar();
    sync();
    scheduleRebuild();
  });
  NS.ui.toast('已清空底板（可在参数面板重新启用）', 'ok');
}
```

**历史快照扩展**（`main.js:1195-1212`）：新增

```js
base: {
  enabled: state.base.enabled, shape: state.base.shape,
  borderWidth: state.base.borderWidth, borderMaterial: state.base.borderMaterial,
  fillColor: [...state.base.fillColor],
},
```

`restoreHistorySnapshot` 对应恢复（逐字段校验，非法回默认），并在恢复后调用 `NS.ui.updateBase()` 与 `scheduleRebuild()`。这是本次唯一涉及历史快照结构的改动，必须写进测试（`test-history.cjs` 追加一条往返断言）。

### 3.4 右键菜单（详见分册 ③）

卡片右键仅负责「打开菜单」，菜单内容由 `NS.contextMenu` 渲染：

- 文本层：`新建文本框 ▸ 5 项` / `复制图层` / `重命名` / `删除图层`；
- 图案层：`清空图案`；
- 底板层：`清空底板`；
- 整体卡：无菜单。

## 4. 文件级改动清单

### 现有文件

| 文件 | 改动 | 关键签名/选择器 | 风险 |
| --- | --- | --- | --- |
| `index.html` | 删除 `#btn-layer-dup`、`#btn-layer-del`（845-846）；页签结构不变 | `.side-tabbar` 保持 3 子节点 | 低 |
| `css/style.css` | `.side-tabbar`/`.side-tab`/`.side-collapse` 改写（80-97）；`.layer-card`/`.layer-thumb`/`.layer-actions`/`.layer-icon` 新增（110-168） | `.layer-icon` 22×22 | 中：340px 下溢出需实测 |
| `js/layer-stack.js` | `makeCard` 加动作区；`renderNow` 反转文本序；`bindDragTarget` 改用 `moveIdTo` + 反转方向；删除 `init` 中 dup/del 绑定；新增 `contextmenu` | `makeCard(item, st, active)`；`moveIdTo` | 高：排序 off-by-one |
| `js/text-layers.js` | 新增并导出 `moveIdTo` | `NS.textLayers.moveIdTo(ids, dragId, targetId, placeAfter)` | 低 |
| `js/main.js` | 新增 `onDuplicateLayer` / `onClearLayer` / `onCopySelectedLayer` / `onClearPattern` / `clearBase`；`initShortcuts` 加 Ctrl+C；历史快照补 `base` | `handlers.*`；`onDuplicateTextLayer` 合并进 `onDuplicateLayer`（`ui.js:1432` 的 Ctrl+Alt+D 改调后者） | 高：重复函数块删除 |
| `js/ui.js` | 新增 `confirm()`；卡片渲染无直接改动 | `NS.ui.confirm(opts): Promise<boolean>` | 低 |
| `js/help.js` | 三处文案更新 | — | 低 |
| `test-layer-entry.cjs` | 更新「参数调试按钮」等静态断言 | 27-42、62-96 行 | 中：只改结构相关 |

### 新增文件

| 文件 | 核心 API | 说明 |
| --- | --- | --- |
| `test-text-box-preset.cjs` | — | 覆盖 `boxPresetForLayout` + `moveIdTo`（分册 ③ 定义） |
| `test-ui-shell.cjs` | — | 静态契约（分册 ④ 定义） |

## 5. 验收

| # | 验收项 | 方法 | 通过标准 |
| --- | --- | --- | --- |
| A1 | 页签等宽 | CDP 取 `rect.width` | 差值 ≤ 1px，三档窗口均成立 |
| A2 | 工具栏无复制/删除 | `querySelector('#btn-layer-dup') === null` | 通过 |
| A3 | 文本卡 5 按钮 | 查 `.layer-actions button` 数量 | = 5（参数/复制/删除/显隐/锁定） |
| A4 | 固定卡按钮 | 图案卡 = 清空 + 显隐；底板卡 = 清空 + 显隐 | 通过 |
| A5 | 复制 | 点 `⧉` 或 `Ctrl+C` | 层数 +1，名称含「 副本」，`Ctrl+Z` 一次恢复 |
| A6 | 拖拽 | 第 3 张拖到第 1 张上半区 | 数组为 `[b,c,a]` 形式，遮挡改变，`Ctrl+Z` 恢复 |
| A7 | 拖拽无 off-by-one | 六条边界用例 | 单测全绿 |
| A8 | 图案清空 | 点 🗑 | 弹确认；取消无变化；确认后文本保留、`history.length` 不清零 |
| A9 | 底板清空 | 点 🗑 | `enabled=false`；`Ctrl+Z` 恢复 `enabled=true` |
| A10 | 340px 不溢出 | 1440 窗口截图 | 无横向滚动、无换行、名称不被图标压住 |
| A11 | 键盘可达 | Tab 遍历卡片 | 每个图标可聚焦且有 focus 环 |
| A12 | 无异常 | CDP | `Runtime.exceptionThrown = 0` |

## 6. 待确认（默认已定，可推翻）

| # | 议题 | 默认决策 | 拍板人 |
| --- | --- | --- | --- |
| Q1 | 列表是否反转 | **反转**（上层在前） | 主控 |
| Q2 | 复制图标是否给固定层 | **不给**（固定层不可复制） | 主控 |
| Q3 | 图案清空是否可撤销 | **不可撤销 + 二次确认**（SVG 不入历史） | 主控 |
| Q4 | 底板清空是否入历史 | **入**（扩快照 `base`） | 主控 |
| Q5 | 图标用 emoji 还是 SVG | 先 emoji，P3 评估换 SVG | 视觉 |

## 附：对接锚点

| 功能 | 位置 |
| --- | --- |
| 卡片构建 | `js/layer-stack.js:84-208` |
| 列表渲染 | `js/layer-stack.js:243-267` |
| 拖拽 | `js/layer-stack.js:195-241` |
| 工具栏绑定 | `js/layer-stack.js:280-298` |
| 文本层复制/删除/重排 | `js/main.js:494-514 / 606-623 / 638-652` |
| 快捷键 | `js/main.js:1619-1662` |
| 侧栏初始化 | `js/ui.js:1380-1443` |
| 图案清空 | `js/main.js:2252-2274` |
| 历史快照 | `js/main.js:1195-1212 / 1214-1257` |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-25 | 初稿 |
