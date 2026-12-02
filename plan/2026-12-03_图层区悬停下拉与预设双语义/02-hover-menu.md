# 分册 02：悬停 11 项下拉菜单

- 归属阶段：P2
- Owner：**I**（交互）
- 上游契约：[`00-master.md`](./00-master.md) §4.4
- 状态：待评审

---

## 1. 目标

鼠标悬浮在 `＋文本层` 或 `＋文本框` 上时，弹出含 **11 项**的菜单；点任意一项即按该预设新建。

---

## 2. 根因

| 编号 | 事实 | 位置 |
| --- | --- | --- |
| F1 | 两个按钮只绑定了 `click`，无任何悬停菜单 | `js/layer-stack.js:671`、`js/ui.js:740` |
| F2 | 全库无 hover 下拉组件 | 已 grep 三处 UI 文件，0 命中 |

---

## 3. 设计

### 3.1 单一菜单节点（D6）

```html
<!-- body 级，fixed 定位 -->
<div id="add-menu" class="add-menu" hidden role="menu"></div>
```

**为什么单节点**：两个按钮共享同一个菜单，按需重新填充内容与定位。多节点会在切换按钮时残留。

### 3.2 接口

```ts
NS.addMenu = {
  /**
   * 给按钮挂上悬停菜单。
   * @param btn HTMLElement 触发按钮
   * @param getItems () => Array<{ id, name, desc }>  每次展开时现取（预设可能变）
   * @param onPick (id) => void
   */
  attach(btn, getItems, onPick): void,
  close(): void,
};
```

### 3.3 时序（D7）

```
mouseenter(btn)  → 150ms 后展开
mouseleave(btn)  → 200ms 后收起（若鼠标不在菜单上）
mouseenter(menu) → 清除收起定时器
mouseleave(menu) → 200ms 后收起
click(item)      → 调 onPick → 立即收起
```

**为什么 150ms 展开**：鼠标从屏幕别处滑过按钮时不会闪出菜单。
**为什么 200ms 收起**：给"从按钮移到菜单"留出穿越时间。若贴合无间隙，200ms 足够。

### 3.4 定位

```js
const r = btn.getBoundingClientRect();
menu.style.left = Math.round(r.left) + 'px';
menu.style.top  = Math.round(r.bottom + 4) + 'px';   // 按钮下方 4px
/* 右边界溢出时向左贴 */
if (r.left + menuW > innerWidth - 8) menu.style.left = Math.round(innerWidth - menuW - 8) + 'px';
```

`position: fixed` + `getBoundingClientRect()` → 不受侧栏滚动影响。

### 3.5 菜单项渲染

```html
<button class="add-menu-item" data-preset-id="preset-v2-title-arch">
  <span class="ami-name">主标题弧排</span>
  <span class="ami-desc">上弧线主标题 · 铜质 · 字面抬升</span>
</button>
```
11 项直接平铺，无分组（两个按钮已各自表达"造层"/"造框"，菜单内容相同）。

### 3.6 两处按钮的接线

| 按钮 | getItems 来源 | onPick |
| --- | --- | --- |
| `#btn-layer-new-text` | `TEXT_PRESETS_V2` 映射为 `{id,name,desc}` | `handlers.onAddTextLayerWithPreset(id)` |
| `#btn-text-add-box` | 同上 | `handlers.onAddTextBoxWithPreset(id)` |

**点击按钮本身**（不选菜单项）仍执行原来的默认行为：`＋文本层` 建默认层、`＋文本框` 建默认框。

---

## 4. 验收

| 编号 | 判据 | 方法 |
| --- | --- | --- |
| B1 | `mouseenter` 后 150ms 内菜单可见 | 假 DOM + 定时器推进 |
| B2 | 菜单含 11 个可点项 | 假 DOM |
| B3 | 点第 i 项 → `onPick` 收到对应 id | 假 DOM |
| B4 | 点项后菜单立即隐藏 | 同上 |
| B5 | `mouseleave` 后 200ms 菜单隐藏 | 定时器推进 |
| B6 | 从按钮移到菜单（在 200ms 内）菜单不消失 | 定时器推进 |
| B7 | 两个按钮共用同一 DOM 节点（`#add-menu` 唯一） | 静态 |
| B8 | 菜单项文本 = 预设 name；副标题 = desc | 假 DOM |

---

## 5. 风险（本分册专属）

| 编号 | 风险 | 概率 | 影响 | 缓解 | 兜底 |
| --- | --- | --- | --- | --- | --- |
| R2-1 | 菜单消失太快点不到（R1 高风险） | 高 | 中 | 200ms 收起 + 进入菜单清定时器 | 菜单紧贴按钮（4px） |
| R2-2 | 菜单被侧栏溢出裁切 | 中 | 中 | `position:fixed` + 右边界修正 | — |
| R2-3 | 定时器未清理导致内存泄漏/幽灵菜单 | 中 | 低 | `attach` 内闭包持有并统一清理 | — |

---

## 6. 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-03 | 初版：单节点复用、150/200ms 时序、fixed 定位、两按钮接线 |
