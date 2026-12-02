# P0 任务卡

> 每张卡的「验收」都是可执行命令或可断言的数值，不接受"测试通过"这类空话。

---

## 卡 01：内容输入框迁入浮窗 + 分页清理

- **Owner**：I + R
- **前置**：无
- **预计**：1.0 人日
- **并行**：与卡 02、卡 03 并行

### 根因
【事实】`index.html` 侧栏面板内仍有 `#text-content`（textarea）、`#btn-text-apply`、`#text-prop-seg`（框/层分页）、`#text-layer-props`（只剩不透明度）。「框」页 `#text-box-props` 已在二期搬走，分页点「框」无内容。

### 步骤
1. `index.html`：把「内容」整个 `ctrl-row`（textarea + 应用按钮）剪到 `#text-float-panel` 内、`.tfp-body` **之前**，包一层 `<div class="tfp-content">`。
2. 删除 `#text-prop-seg` 整块。
3. 拆掉 `#text-layer-props` 容器，把其中「不透明度」的 `ctrl-row` 直接放进侧栏面板体。
4. `js/ui.js`：删除 `propSeg` 的 `addEventListener` 块（含 `text-box-props` / `text-layer-props` 引用）。
5. `js/ui.js`：`focusTextEditor()` 增加 `inFloat` 分支——在浮窗内时不 `closest('details').open`、不 `scrollIntoView`，只 `focus()` + `select()`。
6. **不修改** `js/ui.js:774-856` 内容状态机的任何一行。

### 验收
| 命令/断言 | 通过标准 |
| --- | --- |
| `node test-text-float-panel.cjs` | S1/S2 全过 |
| 全库 grep `text-prop-seg` | 0 命中 |
| 全库 grep `text-layer-props` | 0 命中 |
| 全库 grep `text-box-props`（在 `ui.js`） | 0 命中 |
| `node test-text-commit.cjs` | 现有断言全过（Enter / 失焦 / IME） |

### 不做
- 不改内容提交逻辑
- 不改侧栏全局项（材质渐变开关、平涂阴影）

---

## 卡 02：浮窗拖动与位置记忆

- **Owner**：I
- **前置**：无（可与卡 01 并行开发，但 P3 前需合并）
- **预计**：1.5 人日

### 根因
【事实】`js/text-float-panel.js#place()` 每次都调 `pickPlacement` 重算，没有任何手动位置通道（模块内仅 `suppressedFor`/`boundBoxId`/`lastH` 三个状态）。

### 步骤
1. 新增模块状态：`const manualPos = new Map()`、`let dragState = null`、`const CLICK_EPS = 3`。
2. 新增 `clampPos(left, top, W, wrapW, wrapH)` 纯函数并导出到 `_test`。
3. `place(box)` 前置判断：`manualPos.get(box.id)` 存在 → clamp 后直接用，`dataset.strategy='manual'`，return。
4. 新增 `bindDrag()`：在 `.tfp-head` 上绑 `pointerdown/move/up/cancel`；`pointerdown` 时若 `e.target.closest('[data-no-drag]')` 则忽略。
5. `reposition(state)` 首行加 `if (dragState && dragState.active) return;`。
6. `pointerup` 且 `moved` → `manualPos.set(boxId, pos)`；`pointercancel` → 清理但不写入。
7. 标题栏双击 → `resetPos(boxId)`（删 `manualPos`，回自动贴靠）。
8. `sync()` 内 prune：删除不在任何现有框中的 `manualPos` key。
9. `main.js` 的 `syncFloatPanel()` 里加 `NS.textFloatPanel.bindDrag()`。

### 验收
| 命令 | 通过标准 |
| --- | --- |
| `node test-text-float-drag.cjs` | B1–B8 全过 |
| `node test-text-float-panel.cjs` | 无回归 |
| 目视 | 拖动跟手、不抖动、不拖出画布 |

### 不做
- 不落盘（刷新回自动贴靠）
- 不做吸附辅助线

---

## 卡 03：白底样式统一

- **Owner**：I
- **前置**：卡 01 完成（需要 `.tfp-content` 的最终 DOM）
- **预计**：1.0 人日

### 根因
【事实】`css/style.css` 中 `.text-float-panel` 用 `background: rgba(20,22,26,.94)` / `color:#E8EBEF`，且在浮窗作用域重复定义了 `.lbl`/`select`/`input`/`.btn` 的深色变体，覆盖了 L634-654 的全局基础样式。

### 步骤
1. `.text-float-panel`：`background: var(--panel)`、`color: var(--text)`、`border: 1px solid var(--border)`、`box-shadow: var(--shadow-pop)`。
2. **删除**浮窗作用域内全部深色覆盖规则（分册 03 §3.4 的清单）。
3. **保留**两条例外：`.ctrl-row .lbl { width:auto; flex:0 0 auto; min-width:44px }`、`.ctrl-row .num { flex:1 1 0; min-width:48px }`。
4. `.tfp-head` 白底 + `border-bottom: 1px solid var(--border)` + `cursor: grab` / `:active { cursor: grabbing }`。
5. `.tfp-content { background: var(--panel-2); border-bottom: 1px solid var(--border); }`。
6. 浮窗宽度 `280px → 300px`。

### 验收
| 断言 | 通过标准 |
| --- | --- |
| 浮窗 CSS 规则内 grep `rgba(20, 22, 26` | 0 命中 |
| 浮窗 CSS 规则内 grep `#E8EBEF`/`#B9C0C9`/`#C9D0D8`/`#8E97A3` | 0 命中 |
| `.text-float-panel .lbl` 规则存在且只含 width/flex/min-width | 目视 CSS |
| 目视 | 浮窗与侧栏并排，控件外观一致；白底在浅灰画布上有清晰边界 |
| 目视 | 「位置 X/Y」一行不溢出（无横向滚动条） |

---

## 卡 04：测试扩展

- **Owner**：Q
- **前置**：卡 01/02/03
- **预计**：0.5 人日

### 步骤
1. 扩展 `test-text-float-panel.cjs`：
   - 归入浮窗的控件加 `text-content`、`btn-text-apply`
   - 断言 `text-prop-seg` / `text-layer-props` / `text-box-props` 全库 0 残留
   - 断言侧栏仍含 `text-opacity`
   - 白底静态检查（无深色字面量、使用 `var(--panel)`）
2. 新建 `test-text-float-drag.cjs`（假 DOM）：
   - B1 拖动改坐标 / B2 3px 阈值 / B3 右界 clamp / B4 负数 clamp
   - B5 per-box 记忆往返 / B6 拖动中 reposition 不改位置
   - B7 框删除后 prune / B8 双击复位
3. 确认 `test-text-commit.cjs` 仍全绿。

### 验收
`node test-*.cjs` → **≥85 通过**，且三个新/改测试全绿。

---

## 并行关系图

```
卡01(I+R) ──┐
             ├──→ 卡03(I) ──┐
卡02(I) ─────┘              ├──→ 卡04(Q) ──→ 阶段门 G-3
                            │
                            └──→ 文档同步(A)
```

**关键路径**：卡01 → 卡03 → 卡04。

---

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-03 | 初版 4 张卡 + 并行关系图 |
