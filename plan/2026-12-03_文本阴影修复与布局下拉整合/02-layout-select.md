# 分册 02：布局下拉整合 11 项

- 归属阶段：P2
- Owner：**I**（交互）+ **R**（清理）
- 上游契约：[`00-master.md`](./00-master.md) §3.2
- 状态：待评审

---

## 1. 目标

一个布局下拉涵盖 **11 种**（6 版式预设 + 5 布局）；删掉与下拉重复的布局按钮。

---

## 2. 根因（带位置）

| 编号 | 事实 | 位置 |
| --- | --- | --- |
| F1 | 布局下拉只有 5 项 | `index.html` `#sel-text-layout`：`straight/archUp/archDown/ring/diagonal` |
| F2 | 6 个版式预设是**按钮**，且渲染在另一个容器 | `js/ui.js:739-749`，容器 `index.html:925 #text-presets` |
| F3 | 预设按钮走**新建图层**，不是改当前框 | `handlers.onAddTextLayerPreset(p.id)` |
| F4 | 布局按钮（5 个 chips）与下拉 5 项**完全重复** | `index.html` `#layout-chips`；`js/ui.js:949-953` |
| F5 | 两者语义不同 | 预设=新建；布局=改当前框 `layoutMode` |

---

## 3. 设计

### 3.1 下拉结构（11 项，两个 optgroup）

```html
<select id="sel-text-layout" style="flex:1">
  <optgroup label="版式预设（新建图层）">
    <option value="preset:preset-v2-title-arch">主标题弧排</option>
    <option value="preset:preset-v2-sub-straight">副标题直排</option>
    <option value="preset:preset-v2-ring-brand">环字品牌名</option>
    <option value="preset:preset-v2-year-diagonal">年份斜排</option>
    <option value="preset:preset-v2-outline-emphasis">描边强调</option>
    <option value="preset:preset-v2-min-flat">极简平涂</option>
  </optgroup>
  <optgroup label="布局（改当前框）">
    <option value="layout:straight">直排</option>
    <option value="layout:archUp">上弧线</option>
    <option value="layout:archDown">下弧线</option>
    <option value="layout:ring">整圈环字</option>
    <option value="layout:diagonal">斜排</option>
  </optgroup>
</select>
```

【决策】用 `optgroup` 分组 + 值前缀，把两种语义放进同一下拉。

**为什么必须分组**：两者行为不同——选预设会**新建一个图层**，选布局只**改当前框**。若不分组、不标文字，用户选预设时会莫名多出一层（总册 R3，高风险）。

### 3.2 分流逻辑

```js
$('sel-text-layout').addEventListener('change', e => {
  const v = String(e.target.value || '');
  if (v.startsWith('preset:')) {
    if (handlers.onAddTextLayerPreset) handlers.onAddTextLayerPreset(v.slice(7));
    /* 预设是新建图层：新图层成为当前选中，下拉需回显新框布局 */
    if (NS.ui && NS.ui.updateTextPanel) NS.ui.updateTextPanel();
  } else if (v.startsWith('layout:')) {
    setP('layoutMode', v.slice(7));
  }
});
```

**复位规则**：预设新建后，新图层已被选中，`updateTextPanel()` 会把下拉设为新框的 `layout:<kind>`。用户不会看到"选完还停在预设项"的困惑状态。

### 3.3 回显

```js
/* updateTextPanel 内 */
setVal('sel-text-layout', 'layout:' + kind);   // 原为 setVal('sel-text-layout', kind)
```

### 3.4 删除重复按钮

| 删除对象 | 位置 |
| --- | --- |
| `#layout-chips` 整块（5 个 `<button data-kind>`） | `index.html` |
| `layoutChips.addEventListener(...)` | `js/ui.js:949-953` |
| `querySelectorAll('#layout-chips [data-kind]').forEach(...)` 回显 | `js/ui.js:580-584` |

**删除**：`#text-presets` 的 6 个预设按钮及其容器（`index.html:925`）、渲染循环（`js/ui.js:739-756`）。
【决策】用户确认：下拉已完整包含 11 项，按钮属重复入口，一并删除。

### 3.5 与 `#text-orient-chips`（朝向）的区别

【事实】`#text-orient-chips`（正向/反向）是**另一个**控件，与布局按钮无关，**不删**。方案只删 `#layout-chips`。

---

## 4. 验收

| 编号 | 判据 | 方法 |
| --- | --- | --- |
| B1 | `#sel-text-layout` 恰有 **11** 个 `<option>` | 静态解析 HTML |
| B2 | 11 项名称与清单完全一致、顺序一致 | 静态断言数组比对 |
| B3 | 有 2 个 `<optgroup>`，label 分别为「版式预设（新建图层）」「布局（改当前框）」 | 静态 |
| B4 | 全库 `layout-chips` 0 命中 | 静态 |
| B5 | 选 `preset:` 项 → 调 `onAddTextLayerPreset(id)` 且参数为去前缀的纯 id | 假 DOM 行为测试 |
| B6 | 选 `layout:` 项 → 调 `onSetTextParam(layerId,'layoutMode',kind)` | 同上 |
| B7 | `updateTextPanel` 后下拉值为 `layout:<当前框 kind>` | 同上 |
| B8 | `#text-orient-chips` **仍存在**（未被误删） | 静态 |
| B9 | 全量测试 ≥86 | `node test-*.cjs` |

---

## 5. 风险（本分册专属）

| 编号 | 风险 | 概率 | 影响 | 缓解 | 兜底 |
| --- | --- | --- | --- | --- | --- |
| R2-1 | 用户误选预设，多出一个图层 | 中 | 高 | optgroup 文案明确「新建图层」；选中后新图层成为当前框，行为可预期 | Ctrl+Z 撤销 |
| R2-2 | 删 `layout-chips` 后回显代码残留抛错 | 中 | 中 | 双向删除 + B4 静态锁 | 判空 |
| R2-3 | 误删 `text-orient-chips`（长得像） | 低 | 中 | B8 显式断言其仍存在 | — |
| R2-4 | 11 项在窄浮窗里展开被截断 | 中 | 低 | 原生 select 自带滚动 | — |

---

## 6. 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-03 | 初版：optgroup 语义分组、前缀分流、复位规则、删 layout-chips |
