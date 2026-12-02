# 分册 01：内容输入框与「框」属性迁入浮窗

- 归属阶段：P1
- Owner：**I**（交互）+ **R**（清理）
- 上游契约：[`00-master.md`](./00-master.md) §3（唯一真源）
- 状态：待评审

---

## 1. 目标

侧栏「文本框属性」里不再有内容输入框、不再有「框/层」分页；所有这些都在单框浮窗里。

---

## 2. 根因（带位置）

| 编号 | 事实 | 位置 |
| --- | --- | --- |
| F1 | 内容 textarea 仍在侧栏 | `index.html` 侧栏面板内 `id="text-content"` |
| F2 | 「应用」按钮仍在侧栏 | 同面板 `id="btn-text-apply"` |
| F3 | 侧栏仍有「框/层」分页按钮 | `id="text-prop-seg"`，两个 `data-prop` 按钮 |
| F4 | 分页的「框」页已空 | `text-box-props` 已在二期搬入浮窗，侧栏分页点「框」无内容可显示 |
| F5 | 「层」页只剩不透明度 | `text-layer-props` 内仅 `text-opacity` / `text-opacity-num` |
| F6 | 内容编辑是一整套状态机 | `js/ui.js:774-856`：草稿 `ensureDraft`、`doCommit(trigger)`、`input`→preview、`blur`/`click`/`enter` 三种触发、IME 组合期抑制 |
| F7 | 状态机只认 id | `ui.js:776` `const contentEl = $('text-content')` —— 不感知宿主位置 |
| F8 | 聚焦逻辑依赖 `closest('details')` | `ui.js:2432` `const sec = el.closest('details'); if (sec) sec.open = true;` |

---

## 3. 设计

### 3.1 搬移清单（DOM 位置）

**搬进浮窗**（`.tfp-body` 之外，固定在顶部不随滚动）：

```html
<div class="text-float-panel" id="text-float-panel" hidden>
  <div class="tfp-head">…标题 + 关闭…</div>

  <!-- 内容：固定在顶部，不随参数滚动消失（Q5） -->
  <div class="tfp-content">
    <div class="ctrl-row" style="align-items:flex-start">
      <span class="lbl">内容</span>
      <textarea id="text-content" …></textarea>
      <button class="btn" id="btn-text-apply">应用</button>
    </div>
  </div>

  <!-- 参数：可滚动 -->
  <div class="tfp-body" id="tfp-body">
    …框属性 / 锚点 / 布局 / 材质 / 字体 / 描边 / 轮廓 / 框操作…
  </div>
</div>
```

**从侧栏删除**：

| 删除对象 | 位置 | 处置 |
| --- | --- | --- |
| 内容 `ctrl-row`（含 textarea + 应用按钮） | 面板顶部 | 搬到浮窗 `.tfp-content` |
| `#text-prop-seg` 整个分页条 | 面板中部 | **删除**（框页已空） |
| `#text-layer-props` 外层容器 | 分页之后 | **拆掉容器**，把「不透明度」一行直接放进面板体 |
| 「下面两项是全局设置…」提示 | 面板下部 | 保留（Q4），文案微调为「全局设置」 |

### 3.2 侧栏最终形态

```
文本框属性（侧栏，白底）
├─ 提示：单个文本框的参数在画布浮窗里调
├─ 不透明度 [滑块] [数字]          ← 图层级
├─ 启用材质渐变 [x]                ← 全局
└─ 平涂阴影（可折叠区）             ← 全局
```

### 3.3 `ui.js` 改动

| 位置 | 改动 | 原因 |
| --- | --- | --- |
| `propSeg` 块（分页监听） | **删除** | 分页元素已不存在 |
| `updateTextPanel()` 中对 `text-box-props`/`text-layer-props` 的显隐 | **删除** | 元素已不存在 |
| `focusTextEditor()` | `closest('details')` 为 null 时不报错（已判空），改为：若 `el` 在 `#text-float-panel` 内则直接 focus，不做 `scrollIntoView` 到侧栏 | 浮窗不在侧栏滚动容器里，`scrollIntoView` 会滚动整个页面 |

```js
/* focusTextEditor 改动示意 */
function focusTextEditor() {
  const run = () => {
    const el = $('text-content');
    if (!el) return false;
    const inFloat = el.closest && el.closest('#text-float-panel');
    if (!inFloat) {
      const sec = el.closest('details');
      if (sec) sec.open = true;
      if (el.scrollIntoView) { try { el.scrollIntoView({ block: 'center' }); } catch (e) {} }
    }
    el.focus();
    try { el.select(); } catch (e) {}
    return true;
  };
  …
}
```

### 3.4 内容状态机：**零改动**

【决策】不修改 `ui.js:774-856` 的任何一行。
【理由】只要 `#text-content` 这个 id 存在且唯一，`ensureDraft` / `doCommit` / 三种触发 / IME 抑制全部照常。搬节点是最小风险路径（总册 D1）。

**必须验证的三条既有行为（回归红线）**：
1. `Enter` 提交（Shift+Enter 换行）
2. 失焦提交
3. IME 组合期（`isComposing`）不提交

---

## 4. 验收

| 编号 | 判据 | 方法 |
| --- | --- | --- |
| A1 | `#text-content` 在 `#text-float-panel` 内 | 静态 DOM 断言 |
| A2 | `#text-content` 不在侧栏面板内 | 同上 |
| A3 | `#btn-text-apply` 与 A1/A2 同 | 同上 |
| A4 | `#text-prop-seg` 全库不存在 | 静态 0 残留 |
| A5 | `#text-layer-props` 全库不存在（容器已拆） | 同上 |
| A6 | `#text-opacity` 仍在侧栏面板内 | 静态 DOM 断言 |
| A7 | `ui.js` 无 `propSeg` / `text-box-props` / `text-layer-props` 引用 | 静态 0 残留 |
| A8 | 内容状态机三条红线行为全过 | `test-text-commit.cjs` + 新增断言 |
| A9 | 全量测试 ≥85 | `node test-*.cjs` |

---

## 5. 风险（本分册专属）

| 编号 | 风险 | 概率 | 影响 | 缓解 | 兜底 |
| --- | --- | --- | --- | --- | --- |
| R1-1 | 搬走后 IME 组合期状态丢失 | 中 | 高 | 搬节点保 id，状态机零改动；A8 专项回归 | 内容框回退侧栏 |
| R1-2 | `focusTextEditor` 在浮窗里 `scrollIntoView` 抖动整个页面 | 中 | 低 | 判 `inFloat` 分支跳过滚动（§3.3） | 直接 `focus()` |
| R1-3 | 删分页后 `ui.js` 残留引用抛错 | 中 | 中 | 全删 + A7 静态锁 | 判空兜底 |

---

## 6. 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-03 | 初版：搬移清单、侧栏终态、focusTextEditor 调整、状态机零改动决策 |
