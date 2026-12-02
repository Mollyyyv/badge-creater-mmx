# 分册 03：布局下拉 11 项统一改为「修改当前框」

- 归属阶段：P3
- Owner：**R**（逻辑）+ **I**（下拉）
- 上游契约：[`00-master.md`](./00-master.md) §3.3
- 状态：待评审

---

## 1. 目标

「布局」下拉的 11 项全部作用于**当前选中的文本框**，不再新建任何图层。

---

## 2. 根因

| 编号 | 事实 | 位置 |
| --- | --- | --- |
| F1 | 上一轮实现里 `preset:` 前缀走 `onAddTextLayerPreset`（**新建图层**） | `js/ui.js` 布局下拉 change 监听 |
| F2 | `layout:` 前缀只调 `setP('layoutMode')`，只改 kind，**不改字号/材质/描边等** | 同上 |
| F3 | 用户要求 11 项"都要能够修改当前选中文本框" | 本轮需求 3 |

---

## 3. 设计

### 3.1 单一分支（消除两套路径）

```js
$('sel-text-layout').addEventListener('change', e => {
  const presetId = String(e.target.value || '');
  const l = currentTextLayer();
  const b = currentTextBox();
  if (!l || !b) {
    NS.ui.toast('请先选中一个文本框', 'warn');
    updateLayoutSelect();          /* 复位到当前实际布局 */
    return;
  }
  handlers.onApplyPresetToBox(l.id, b.id, presetId);
});
```

【决策】6 个版式预设与 5 种布局都作为"预设 id"传入，由 `applyPresetToBox` 统一处理（总册 §3.3 把它们建模为同构条目）。

### 3.2 下拉项的值

| 项 | value | 由谁处理 |
| --- | --- | --- |
| 6 个版式预设 | `preset-v2-title-arch` 等**裸 id** | `applyPresetToBox` 从 `TEXT_PRESETS_V2` 查 |
| 5 种布局 | `layout:straight` 等 | `applyPresetToBox` 从内建布局表查 |

【决策】**去掉 `preset:` 前缀**——因为它在本轮已不代表"新建"，保留前缀会误导后人。6 个预设用裸 id，5 个布局用 `layout:` 前缀，靠"能否在 `TEXT_PRESETS_V2` 中找到"区分。

### 3.3 回显（Q3 的落地）

框上没有"预设来源"字段，无法精确回显"这个框用的是哪个版式"。因此：

```js
function updateLayoutSelect() {
  const b = currentTextBox();
  const kind = (b && b.layout && b.layout.kind) || 'straight';
  const sel = $('sel-text-layout');
  if (sel) sel.value = 'layout:' + kind;    /* 只回显 5 种布局，版式预设显示为"未选中" */
}
```

【建议】这是可接受的降级：用户选完一个版式预设后，下拉会跳到对应的 `layout:<kind>`（因为预设也设了 kind），至少能反映"布局类型"。

---

## 4. 验收

| 编号 | 判据 | 方法 |
| --- | --- | --- |
| C1 | 11 项中任选一项：`textLayers.length` 不变 | 单测循环 11 次 |
| C2 | 11 项都改变了当前框的某个字段（或布局 kind） | 同上 |
| C3 | 未选中框时选下拉 → toast + 下拉复位，不抛异常 | 单测 |
| C4 | `ui.js` 不再调 `onAddTextLayerPreset` | 静态 0 命中 |
| C5 | 下拉仍是 11 项、2 个 optgroup | 静态 |
| C6 | 选项 value 与 `applyPresetToBox` 的查表口径一致 | 单测（11 个 id 全可解析） |

---

## 5. 风险（本分册专属）

| 编号 | 风险 | 概率 | 影响 | 缓解 | 兜底 |
| --- | --- | --- | --- | --- | --- |
| R3-1 | 去掉 `preset:` 前缀后旧测试断言失效 | 高 | 低 | 同步改 `test-text-layout-select.cjs`（预期变更） | — |
| R3-2 | 用户以为下拉仍会新建图层 | 中 | 中 | 侧栏下拉 `title` 改为「套用到当前文本框」；optgroup 文案改「版式（套用到当前框）」 | 可撤销 |
| R3-3 | 选版式预设后下拉跳到 layout:xxx，用户以为没生效 | 中 | 低 | 一帧内框已变（字号/材质），视觉反馈明显 | — |

---

## 6. 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-03 | 初版：单一分支、去 preset: 前缀、回显降级策略 |
