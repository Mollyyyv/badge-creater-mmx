# 02 · 布局与 UI 分册：四模式清理、朝向按钮、上下弧、模板、虚线穿字心

> 承接总册 §4（#1/#6/#7/#11/附）与 §4 的 G1/G6/G7/G9/G10
> 只做设计，不改代码。

## 1. 顶栏四模式清理（G1）

### 1.1 现状

【事实】当前 `index.html:671-678` 仍有：

```html
<div class="layerbar">
  <span class="lb-title">图层</span>
  <label><input id="chk-pattern-visible"> 图案</label>
  <label><input id="chk-base-visible"> 底板</label>
  <label><input id="chk-text-visible"> 文本</label>
  <label><input id="chk-unlit"> 线稿预览</label>
</div>
```

【事实】`#layer-mode-seg` 已不存在；用户看到的“四模式”就是这四个勾选（或缓存版本）。无论哪一种，**顶栏不应再承担图层入口**。

### 1.2 决策

【决策】**删除整个 `.layerbar` 块**，不是只删其中两个：

- 图案/底板/文本显隐：侧栏 layer-card 已有 eye 按钮（`layer-stack.js`），保留唯一入口。
- 线稿预览：移到侧栏「图层」页底部一行 `线稿预览` 开关；快捷键 `L` 保留。
- 删除 `ui.js` 的 `updateLayerBar()` 绑定与 `chk-*` 事件。
- 删除 `layerbar` 相关 CSS（避免空壳）。

### 1.3 验收

- `document.querySelector('.layerbar') === null`。
- 侧栏三张图层卡的 eye 仍可切显隐。
- 侧栏线稿开关/快捷键 L 生效。
- 顶栏无“图案/底板/文本/线稿”四个勾选。
- 若用户运行的是旧缓存：文档要求**硬刷新/确认打开的是工作区 `index.html`**；这不是代码问题。

## 2. 布局快捷按钮（G7）

### 2.1 现状

【事实】只有 `sel-text-layout` 下拉（`index.html:962-968`），没有上/下弧按钮；用户 #7 看不到。

### 2.2 决策

【决策】在文本属性顶部加一排 **5 个 chip**（与下拉同源）：

```
[直排] [上弧线] [下弧线] [整圈环字] [斜排]
```

- 点击 → `setLayKind(kind)`；当前 kind 高亮。
- 下拉仍保留（无 JS 时兜底 / 键盘可达）；两者双向：`updateTextPanel` 同时更新 chip active 与 select。
- chip 使用 `role="radiogroup"` / `aria-checked`，键盘左右切换。

### 2.3 验收

- 5 个 chip 始终可见（当前 layer/box 存在）。
- 点「下弧线」立即变 archDown；select 同步。
- 旧布局加载时 chip 高亮正确（迁移后 kind）。

## 3. 弧线正向/反向（G6）

### 3.1 语义

【决策】把现有 `orientation:'out'|'in'` 在 UI 上明确为：

| 按钮 | 模型 | 含义 |
| --- | --- | --- |
| 正向 | `orientation:'out'` | 字顶背离圆心；上弧可正常阅读 |
| 反向 | `orientation:'in'` | 字顶指向圆心；上弧倒置、内侧可读 |

- 上弧/下弧/整圈都显示「正向 / 反向」segmented。
- 下弧的“正向”仍是字顶背离圆心（视觉可能倒置），文案以“正向/反向”而非“朝外/朝内”，避免歧义。
- 切换时重烘一次；虚线同步（见 01 §4）。

### 3.2 显示条件

| 布局 | 正向/反向 | 说明 |
| --- | --- | --- |
| 直排/斜排 | 隐藏 | 无圆心 |
| 上弧/下弧 | 显示 | 用户 #6 明确要求 |
| 整圈 | 显示 | 原有能力保留 |

### 3.3 验收

- 上弧切“反向”：所有字形 angle 与正向差 180°±0.01。
- 下弧切“反向”同理。
- 切换后虚线穿字心仍成立。

## 4. 模板替换（G10）

### 4.1 现状

【事实】`text-layers.js:createPresets()` 当前 5 个模板：上弧标题（朝内）、整圈环字、居中直排标题、居中大数字（金属）、下弧标题。没有斜排；名称是旧设计语言。

### 4.2 决策

【决策】替换为 **5 个布局模板**，内容短、能一眼看出布局：

| 模板名 | kind | 关键字段 | 内容 |
| --- | --- | --- | --- |
| 直排 | straight | fit=text，fontSize 96 | `徽章` |
| 上弧线 | archUp | curvature 50，orientation out | `上弧线` |
| 下弧线 | archDown | curvature 50，orientation out | `下弧线` |
| 整圈环字 | ring | radius .35，start 0，cw，spread full | `整圈环字` |
| 斜排 | diagonal | flowAngle 30，glyphSkew 0 | `斜排` |

- 不再保留“大数字/居中标题”旧模板。
- 旧快照/旧层的 `layoutMode` 继续走迁移，不改历史数据。
- 侧栏按钮由 `createPresets()` 自动生成，不需要改 HTML。

### 4.3 验收

- 5 个模板按钮；点击后 `box.layout.kind` 分别为 5 个值。
- 模板名称与 kind 一一对应。
- 旧模板数据加载不报错（迁移测试保留）。

## 5. 虚线穿字心（G9）

### 5.1 现状

【事实】参考线由 `selection-overlay.js:225-280` 用百分比/近似二次贝塞尔绘制：
- 上/下弧：`M 2 98 Q 50 y 98 98`；
- 环：`circle cx=50 cy=50 r=48`；
- 直/斜：50% 中心线。
这些线**不保证穿过实际字形中心**。

### 5.2 决策

【决策】所有参考线由 `text-layout-v4` 的 glyph 中心生成：

- 排版输出 `Glyph.line`；`selection-overlay` 按 line 分组。
- 直排/斜排：每行 `polyline` 过首末字心（多行多条）。
- 上弧/下弧：过所有字心的 polyline（点数=字数）。
- 整圈：闭合 polyline（首尾相连）。
- 线型：1.2px 橙色 dashed，`vector-effect:non-scaling-stroke`；不填充。
- 控制点位置也由几何算（弧顶=最高字心法线方向，环半径=字心半径，起点=首字心），不再用 48%/顶点百分比。

### 5.3 验收

- 5 种布局分别截图，虚线逐字穿过中心（允许 ≤1px@2048 偏差）。
- 多行直排有两条线，不是一条。
- 旋转框后虚线随框旋转，仍穿字心。

## 6. 侧栏布局与交互整合

### 6.1 顺序（从上到下）

1. 内容框 + 应用；
2. 5 个布局 chip；
3. 正向/反向 segmented（弧线/环）；
4. 弧度（上/下弧）；
5. 半径/起点/方向/铺满（环）；
6. 走势角/字体倾斜（直/斜）；
7. 溢出/材质/字体/填充/描边；
8. 框 X/Y/W/H、旋转、字号、**重置伸缩**。

### 6.2 参数与手柄双向

- 参数 → `setTextParam('layout', patch)` → 重排/重烘 → 覆盖层 `render`/guide 更新。
- 手柄拖动 → 模型实时 → 侧栏值在拖动中不回填（避免抢焦点），松手回填。
- 任何 `layout` 变更都清理旧 `legacy.orientation`，避免旧值覆盖（现状 `main.js` 已做）。

## 7. 测试

| 测试 | 断言 |
| --- | --- |
| `test-layer-entry.cjs` | 无 `.layerbar`；5 chip/正反按钮/线稿入口存在 |
| `test-text-layout-v4` | glyph.line；5 布局中心 path |
| `test-text-serialize` | 5 模板 kind 一一对应 |
| CDP | 点 chip/正反/模板；虚线 path 过字心 |

## 8. 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-25 | 首版：四模式清理、chip、正反、模板、虚线穿字心 |
