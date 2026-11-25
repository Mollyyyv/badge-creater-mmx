# 03 · 右键菜单与「新建文本框」五种分布（文本分册）

> 文档状态：v1.0（可评审）
> 定位：承接总册第 5.3 节；为文本图层提供「卡片右键 / 画布右键」两个入口与五种分布初始几何
> 范围：菜单结构、菜单项契约、五种分布的精确参数、放置规则、纯函数与验收；**本文件不改任何应用代码**
> 与总册关系：`addTextBox` / `onAddTextBox` 既有契约不变，本册只提供 `patch` 的生成规则

## 0. 结论先行

1. 新增单例菜单模块 `js/context-menu.js`（body 级、fixed、z=55、支持二级菜单、键盘导航）。
2. 两个入口：**文本图层卡片右键**、**画布右键**（仅文本模式）；菜单项完全一致。
3. 「新建文本框」是二级菜单，固定 5 项：直排 / 上弧线 / 下弧线 / 整圈环字 / 斜排。
4. 初始几何只由纯函数 `textLayers.boxPresetForLayout(kind, opts)` 产出，禁止 UI 内散落常量。
5. 卡片入口在层内居中放置；画布入口以光标 UV 为框中心（用 `getViewMetrics` 换算）。
6. 新建后走既有 `addTextBox` 流程：一条历史、一次框烘焙、一次 atlas 合成、自动聚焦输入、自动打开参数浮窗。

## 1. 现状基线

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 画布右键 | 仅文本框上可右键，菜单为字体/字号/材质/布局下拉 + 更多参数/删除框 | `js/selection-overlay.js:107-183`、`404-414` | 没有「新建文本框」；图层空白处右键无菜单 |
| 图层卡片右键 | 无 `contextmenu` 处理 | `js/layer-stack.js:84-208` | 无法从图层发起新建 |
| 新增文本框 | 工具栏「＋ 文本框」→ `addTextBox(layerId)`，固定 `defaultBox` | `index.html:844`、`js/main.js:517-543` | 只能建直排默认框，无法指定分布 |
| 五种布局 | 模型与渲染已支持 | `js/text-layers.js:19`（`LAYOUT_KINDS`）、`text-layout-v4.js` | 缺少「按分布生成初始框」 |
| 预设模板 | 5 个模板创建**整层** | `js/text-layers.js:289-318` | 不是「层内新建框」，且内容写死示例文字 |
| 布局下拉 | 框菜单里有 5 项下拉 | `js/selection-overlay.js:126-128` | 只能改已有框，不能新建 |

## 2. 菜单模块契约

### 2.1 API

```js
NS.contextMenu.open({
  x: number,            // clientX
  y: number,            // clientY
  items: MenuItem[],
  ariaLabel?: string,
  onClose?: () => void,
});
NS.contextMenu.close();
NS.contextMenu.isOpen(): boolean;
```

```ts
type MenuItem =
  | { separator: true }
  | {
      label: string;
      icon?: string;        // 单字符，如 '⧉'
      shortcut?: string;    // 右侧灰字，如 'Ctrl+C'
      disabled?: boolean;
      danger?: boolean;     // 红色（删除/清空）
      hint?: string;        // 副标题（可选，灰色小字）
      onSelect?: () => void;
      submenu?: MenuItem[]; // 有子项时显示 '▸'
    };
```

### 2.2 行为

| 项 | 规则 |
| --- | --- |
| 单例 | 全局只有一个 `#ctx-menu` 节点，`open()` 先 `close()` |
| 定位 | 先按 `x+2,y+2` 放；超出右/下边界时左/上翻转；距边 8px |
| 子菜单 | hover/→ 打开，贴父项右侧；放不下则翻到左侧；离开 180ms 关闭 |
| 点击 | `pointerdown` 外部关闭；菜单内 `stopPropagation` |
| 键盘 | ↑↓ 移动、→ 进入子菜单、← 返回、Enter 执行、Esc 逐级关闭 |
| 滚动/resize | 关闭 |
| 焦点 | 打开时焦点移到菜单容器（`tabindex="-1"`）；关闭后还原到触发元素 |
| 可访问性 | `role="menu"`，项 `role="menuitem"`，`aria-disabled`、`aria-haspopup` |
| 样式 | 白底、1px 边框、8px 圆角、`--shadow-pop`、项高 30px、字号 12.5px |

### 2.3 菜单结构

**文本图层卡片右键**：

```
┌──────────────────────────────┐
│ 新建文本框                  ▸ │
│ ──────────────────────────── │
│ ⧉ 复制图层          Ctrl+C   │
│ ✎ 重命名                      │
│ 🗑 删除图层                   │   ← danger
└──────────────────────────────┘
        └─ 子菜单：
           ○ 直排
           ○ 上弧线
           ○ 下弧线
           ○ 整圈环字
           ○ 斜排
```

**图案层卡片右键**：

```
┌──────────────────────────────┐
│ 🗑 清空图案                   │   ← danger（二次确认）
└──────────────────────────────┘
```

**底板层卡片右键**：`🗑 清空底板`（可撤销，不确认）。
**整体卡**：不响应右键。
**画布右键（文本模式）**：与文本卡片右键相同，但「复制/重命名/删除图层」置灰或隐藏（层操作在侧栏更直观）。

## 3. 五种分布

### 3.1 纯函数

```js
/* 五分布唯一真源：数值与本节表 3-2 逐项一致 */
const PRESET = {
  straight: { rect: { x: 0.36, y: 0.44, w: 0.28, h: 0.12 }, fontSize: 96,
    layout: { kind: 'straight', flowAngle: 0, glyphSkew: 0 } },
  archUp: { rect: { x: 0.28, y: 0.28, w: 0.44, h: 0.20 }, fontSize: 88,
    layout: { kind: 'archUp', curvature: 50, orientation: 'out' } },
  archDown: { rect: { x: 0.28, y: 0.50, w: 0.44, h: 0.20 }, fontSize: 88,
    layout: { kind: 'archDown', curvature: 50, orientation: 'out' } },
  ring: { rect: { x: 0.25, y: 0.25, w: 0.50, h: 0.50 }, fontSize: 72,
    layout: { kind: 'ring', radius: 0.35, startAngle: 0, direction: 'cw', spread: 'full', orientation: 'out' } },
  diagonal: { rect: { x: 0.32, y: 0.40, w: 0.36, h: 0.16 }, fontSize: 96,
    layout: { kind: 'diagonal', flowAngle: 30, glyphSkew: 0 } },
};

/**
 * 生成「新建文本框」初始框。
 * @param {string} kind  LAYOUT_KINDS 之一
 * @param {object} [opts] { rect, fontSize, font, fill, material }
 * @returns {object} Box（id='b1' 占位），已 clampBox
 */
function boxPresetForLayout(kind, opts) {
  const k = LAYOUT_KINDS.includes(kind) ? kind : 'straight';
  const o = opts || {};
  const b = defaultBox('b1');
  b.content = '';
  b.fit = 'text';
  b.font = o.font || b.font;
  b.fontSize = num(o.fontSize, PRESET[k].fontSize);
  b.fill = o.fill ? clone(o.fill) : { type: 'solid', color: '#ffcc66' };
  b.material = o.material != null ? o.material : 0;
  b.rect = Object.assign({}, PRESET[k].rect, o.rect || {});
  b.layout = Object.assign({}, b.layout, PRESET[k].layout);
  return clampBox(b);
}
```

### 3.2 参数表（唯一真源）

| kind | 菜单文案 | rect `{x,y,w,h}` | fontSize | layout patch | 视觉意图 |
| --- | --- | --- | --- | --- | --- |
| `straight` | 直排 | `{0.36, 0.44, 0.28, 0.12}` | 96 | `{kind:'straight', flowAngle:0, glyphSkew:0}` | 画面中心偏上一行字 |
| `archUp` | 上弧线 | `{0.28, 0.28, 0.44, 0.20}` | 88 | `{kind:'archUp', curvature:50, orientation:'out'}` | 上半区拱起，像徽章上沿 |
| `archDown` | 下弧线 | `{0.28, 0.50, 0.44, 0.20}` | 88 | `{kind:'archDown', curvature:50, orientation:'out'}` | 下半区下弯，像徽章下沿 |
| `ring` | 整圈环字 | `{0.25, 0.25, 0.50, 0.50}` | 72 | `{kind:'ring', radius:0.35, startAngle:0, direction:'cw', spread:'full', orientation:'out'}` | 环绕中心，留出图案区 |
| `diagonal` | 斜排 | `{0.32, 0.40, 0.36, 0.16}` | 96 | `{kind:'diagonal', flowAngle:30, glyphSkew:0}` | 30° 斜向排布 |

**公共默认**（与 `defaultBox` 一致，`text-layers.js:114-156`）：

| 字段 | 值 |
| --- | --- |
| `content` | `''`（空，等待输入；空框由选中框虚线可见） |
| `fit` | `'text'` |
| `weight` / `font` | `'bold'` / `'sans-serif'` |
| `align` / `valign` | `'center'` / `'middle'` |
| `overflow` | `'wrap'` |
| `autoShrink` | `{on:true, minFontSize:20}` |
| `fill` | `{type:'solid', color:'#ffcc66'}` |
| `material` | `0`（跟随全局） |
| `heightOffset` | `0.2` |
| `visible` | `true` |

> 数值理由：五种 rect 互不重叠；`ring` 取 0.5×0.5 让整圈文字有足够包围盒；`archUp/archDown` 分别贴上半/下半，避免新建即与图案中心打架。字号按「弧线需要更宽」取 88、整圈取 72、直排/斜排取 96。

### 3.3 放置规则

| 入口 | 位置来源 | 计算 |
| --- | --- | --- |
| 图层卡片右键 | 层内默认位 | 直接用 `PRESET[k].rect` |
| 画布右键 | 光标 | 取 `m = NS.renderer.getViewMetrics()`、`wrap = #canvas-wrap.getBoundingClientRect()`；`u = (clientX - wrap.left - m.left) / m.D`，`v = (clientY - wrap.top - m.top) / m.D`；`rect.x = u - w/2`，`rect.y = v - h/2`，再 `clampBox` |
| 已有框右键 | 当前框 | 以当前框中心为中心，套用新分布的 w/h |

**边界**：
- 光标在画布外（`u/v` 不在 `[-0.5,1.5]`）→ 回退层内默认位；
- `m.D` 为 0 或 `getViewMetrics` 不可用 → 回退层内默认位；
- 连续新建 5 次：每次都用固定默认位会重叠 → 第 N 个框按 `+0.02*N` 偏移（N 为当前框数），偏移量写进 `opts.rect` 后再 clamp。

### 3.4 菜单项到动作

```js
function openNewTextBoxMenu(layerId, clientX, clientY, baseRect) {
  const items = [
    { label: '直排', onSelect: () => add('straight') },
    { label: '上弧线', onSelect: () => add('archUp') },
    { label: '下弧线', onSelect: () => add('archDown') },
    { label: '整圈环字', onSelect: () => add('ring') },
    { label: '斜排', onSelect: () => add('diagonal') },
  ];
  function add(kind) {
    const b = NS.textLayers.boxPresetForLayout(kind, baseRect ? { rect: baseRect } : undefined);
    handlers.onAddTextBox(layerId, { rect: b.rect, layout: b.layout, fontSize: b.fontSize, fill: b.fill });
  }
  NS.contextMenu.open({ x: clientX, y: clientY, items, ariaLabel: '新建文本框' });
}
```

> 注意：`addTextBox` 内部先 `defaultBox` 再 `Object.assign(patch)`，因此 patch 必须只带**被覆盖的字段**（rect/layout/fontSize/fill），不要传整个 `b`（会把占位 id 带进去）。若要复用整个预设，改为在 `main.js` 增加 `addTextBoxFromPreset(layerId, presetBox)`，避免 id 冲突。**本方案选择传 patch 的最小集合**，实施更简单。

## 4. 关键流程

### 4.1 卡片右键 → 新建

| 步骤 | 动作 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | `contextmenu` on `.layer-card[data-kind=text]` | `preventDefault/stopPropagation`；记录触发元素 | 未选中该层 → 先选中 |
| 2 | 打开菜单 | 五项 + 分隔线 + 层操作 | 层锁定 → 五项 disabled，提示「图层已锁定」 |
| 3 | 选分布 | 计算默认 rect + 当前框数偏移 | 达 12 框 → toast，不写历史 |
| 4 | 创建 | `handlers.onAddTextBox(layerId, patch)` | 返回 null → 菜单已关，无副作用 |
| 5 | 聚焦 | `addTextBox` 内 `ensureLayerParams` + `focusTextEditor` | 浮窗未开 → 由 ensure 打开 |

### 4.2 画布右键 → 新建

| 步骤 | 动作 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | `contextmenu` on `#canvas-wrap`（或 `#sel-overlay` 空白处） | 仅 `state.layerMode === 'text'`；`preventDefault` | 非文本模式 → 不拦截，原生菜单也不出现（`preventDefault` 仅在文本模式） |
| 2 | 命中框？ | 若 `e.target.closest('.box-hit')` → 交给框菜单 | — |
| 3 | 换算 UV | `getViewMetrics` 公式 | `D<=0` → 回退居中 |
| 4 | 打开菜单 | 五项（层操作可隐藏） | 无文本层 → 先 `onAddTextLayer(null)` 再建框 |
| 5 | 选分布 | 同上，rect 以光标为中心 | — |

### 4.3 框菜单追加项

现有框菜单（`selection-overlay.js:113-119`）在 `bm-actions` 前追加：

```html
<div class="bm-sep"></div>
<div class="bm-row bm-newbox">
  <span class="bm-lbl">新建文本框</span>
  <div class="bm-chips">
    <button type="button" data-newbox="straight">直排</button>
    <button type="button" data-newbox="archUp">上弧</button>
    <button type="button" data-newbox="archDown">下弧</button>
    <button type="button" data-newbox="ring">环字</button>
    <button type="button" data-newbox="diagonal">斜排</button>
  </div>
</div>
```

- 5 个 chip 一行，`font-size:11px`，`title` 为完整名称；
- 点击后以当前框中心创建；
- `bm-actions` 增加「复制框」（`handlers.onDuplicateBox` 已存在，`main.js:545-569`，但未在 `handlers` 暴露——需新增 `onDuplicateBox(layerId, boxId)`）。

## 5. 文件级改动清单

| 文件 | 改动 | 关键点 | 风险 |
| --- | --- | --- | --- |
| `js/context-menu.js`（新） | 单例菜单 + 子菜单 + 键盘 | 约 180 行，无依赖 | 中：定位/键盘 |
| `index.html` | `<script src="js/context-menu.js"></script>`，放在 `layer-stack.js` 之前 | 顺序：text-layers → context-menu → layer-stack | 低 |
| `js/text-layers.js` | 新增 `boxPresetForLayout`、`moveIdTo` 并导出 | 纯函数 | 低 |
| `js/layer-stack.js` | 文本卡 `contextmenu`；清空菜单项 | 调 `NS.contextMenu.open` | 中 |
| `js/selection-overlay.js` | 框菜单加「新建文本框」chip 行；画布空白右键；`bm-actions` 加「复制框」 | 复用 `boxPresetForLayout` | 中：菜单定位 |
| `js/main.js` | `handlers.onDuplicateBox`；`onAddTextBox` 已存在 | 不改 `addTextBox` 主体 | 低 |
| `js/ui.js` | 无 | — | — |
| `help.js` | 文本层说明补「右键新建」 | — | 低 |
| `test-text-box-preset.cjs`（新） | 五分布 + `moveIdTo` | 见 §6 | — |

## 6. 测试

### 6.1 `test-text-box-preset.cjs`

```js
'use strict';
const assert = require('assert');
const fs = require('fs'), path = require('path');
global.window = { Badge: {} };
(0, eval)(fs.readFileSync(path.join(__dirname, 'js', 'text-layers.js'), 'utf8'));
const L = global.window.Badge.textLayers;

const CASES = [
  ['straight', { x: .36, y: .44, w: .28, h: .12 }, 96],
  ['archUp',   { x: .28, y: .28, w: .44, h: .20 }, 88],
  ['archDown', { x: .28, y: .50, w: .44, h: .20 }, 88],
  ['ring',     { x: .25, y: .25, w: .50, h: .50 }, 72],
  ['diagonal', { x: .32, y: .40, w: .36, h: .16 }, 96],
];

for (const [kind, rect, fs] of CASES) {
  const b = L.boxPresetForLayout(kind);
  assert(b.layout.kind === kind);
  assert(JSON.stringify(b.rect) === JSON.stringify(rect));  // 逐字段
  assert(b.fontSize === fs && b.fit === 'text');
  assert(b.content === '' && b.visible === true);
}

// 覆盖项
const custom = L.boxPresetForLayout('ring', { fontSize: 120, rect: { w: .6, h: .6 } });
assert(custom.fontSize === 120 && custom.rect.w === .6 && custom.rect.h === .6);

// 未知 kind 回退
assert(L.boxPresetForLayout('nope').layout.kind === 'straight');

// moveIdTo 六条边界用例（见 01 分册 §3.1）
```

### 6.2 `test-ui-shell.cjs` 追加

- `index.html` 含 `js/context-menu.js`；
- `layer-stack.js` 含 `contextmenu` 与 `onNewTextBox`；
- `selection-overlay.js` 含 `data-newbox` 五个值；
- `text-layers.js` 导出 `boxPresetForLayout`、`moveIdTo`。

## 7. 验收

| # | 验收项 | 方法 | 通过标准 |
| --- | --- | --- | --- |
| C1 | 卡片右键 | 右键文本卡 | 菜单出现，含「新建文本框 ▸」+ 复制/重命名/删除 |
| C2 | 五项顺序 | 展开子菜单 | 直排/上弧线/下弧线/整圈环字/斜排 |
| C3 | 画布右键 | 文本模式下空白处右键 | 同一五项菜单；非文本模式无菜单 |
| C4 | 创建成功 | 点「整圈环字」 | 框数 +1，`layout.kind==='ring'`，半径 0.35，居中 |
| C5 | 五种覆盖 | 依次创建 5 个 | kind 分别为 straight/archUp/archDown/ring/diagonal |
| C6 | 光标放置 | 在画布右下右键 → 直排 | 新框中心距光标 ≤ 24px（按当前缩放） |
| C7 | 上限 | 已有 12 框再新建 | toast，框数不变，无历史记录 |
| C8 | 锁定层 | 锁定后右键 | 五项 disabled，无法创建 |
| C9 | 菜单边界 | 在视口右下角右键 | 菜单向左/上翻转，完整可见 |
| C10 | 键盘 | 右键后按 ↑↓→ Enter | 可完成新建；Esc 逐级关闭 |
| C11 | 聚焦 | 新建后 | 参数浮窗打开，`#text-content` 获得焦点 |
| C12 | 性能 | 新建一次 | 无 SDF 重建；`textStats().bake` 只 +1 |

## 8. 待确认（默认已定）

| # | 议题 | 默认决策 | 拍板人 |
| --- | --- | --- | --- |
| Q1 | 空框是否显示占位文字 | **不显示**，用选中框虚线表示 | 主控 |
| Q2 | 画布右键是否含层操作 | **隐藏**（层操作在侧栏） | 主控 |
| Q3 | 连续新建偏移 | 每次 `+0.02`，最多 12 框 | 主控 |
| Q4 | 「直线」文案 | 用「直排」（模型 kind=straight） | 用户 |
| Q5 | 框菜单是否改为二级菜单 | **不**，用 5 个 chip 更少点击 | 主控 |

## 附：对接锚点

| 功能 | 位置 |
| --- | --- |
| 布局枚举 | `js/text-layers.js:19` |
| 默认框 | `js/text-layers.js:114-156` |
| 新建框 | `js/main.js:517-543` |
| 复制框 | `js/main.js:545-569` |
| 框菜单 | `js/selection-overlay.js:107-183` |
| 框右键 | `js/selection-overlay.js:404-414` |
| 画布坐标 | `js/renderer.js:599-605 / 667-671` |
| 预设模板 | `js/text-layers.js:289-318` |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-25 | 初稿 |
