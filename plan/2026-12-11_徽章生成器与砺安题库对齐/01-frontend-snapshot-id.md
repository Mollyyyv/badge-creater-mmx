# 分册 01 · 前端：快照 id 显示与一键复制

> 归属：**DEV（实施）+ QA（测试）** ｜ 上游来源：`li_an-question_bank` 提交 `b5a5a37`（2026-12-10 20:32）
> 本分册只补总册细节，**不改任何字段语义**；冲突以 `00-master.md` §3 为准。
> 分册不含完整实现代码，只给**契约签名 + 落点 + 验收**。

---

## 1. 范围与来源证明

【事实】上游 `badge-generator/` 目录自 `0b4e1de`（解包提交）起**只有一次代码改动**：`b5a5a37`，`js/ui.js +51/-1`、`css/style.css +20`，合计 **70 行**。本仓对应两文件经 `git diff --ignore-all-space` 过滤后**除这 70 行外零差异**。

因此本分册的范围就是：**把这 70 行原样应用**，并且证明它在本仓（不同的主色、不同的字体栈、CRLF 行尾）依然成立。

不做：不改 `NS.ui` 导出面；不改快照数据模型；不改 `history-store`。

---

## 2. 接口契约（冻结）

### 2.1 `function copySnapshotId(id: unknown): void`

- 位置：`js/ui.js`，IIFE 内（`closeSnapMenu` 之后、`snapCardNode` 之前），**不导出**。
- 语义与文案：见总册 §3.2，**逐字**，包括中文全角冒号「：」。
- 不变量：
  1. 任何路径 `document.body` 上不残留临时 `textarea`；
  2. 任何路径恰好一次 `toast`；
  3. 空 id 时**不触碰** `navigator.clipboard`（防止把空串写进剪贴板）。
- 依赖：`toast(msg, type)`（本文件 L2192）、`navigator.clipboard`（可缺省）、`document.execCommand`（可缺省）。

### 2.2 DOM 契约

见总册 §3.1 的两段 DOM 树。**类名不得改名**：`.snap-id-row`、`.snap-id`、`.snap-id-copy`、`.snap-detail-id`、`.snap-detail-id-lbl`。测试 T1 直接按类名断言。

### 2.3 常量契约

`SNAP_ITEM_H = 92`。理由：卡片新增一行 id，约 17–20px。**该常量是虚拟滚动窗口的唯一高度来源**（`ui.js` L1657/L1671/L1797 三处均引用它，无第二处硬编码——【事实】已 grep 确认）。

---

## 3. 落点（逐条，含本仓真实行号）

> 行号基于**变更前**本仓 `js/ui.js`（3439 行）。实施时以 `grep -n` 定位，不按行号硬改。

| # | 落点 | 变更前邻接锚点 | 插入内容 | 行数 |
| --- | --- | --- | --- | --- |
| A1 | 常量 | `const SNAP_ITEM_H = 72;       // 虚拟滚动行高（spec-04 §4.2）` | 改为 `= 92`，注释补「含快照 id 行」 | 改 1 |
| A2 | `copySnapshotId` | `openSnapMenu` 结束（`} catch (e) { /* 无事件坐标：默认定位 */ }` + `}`）与 `function snapCardNode(s, selectedId) {` 之间 | 整函数，带上游原有注释（提到「管理端『徽章设计』页」） | +19 |
| A3 | 卡片 id 行 | `const info = el('div', 'snap-info');` … `info.append(name, time);` 之后、`const summary = snapSummaryText(s.summary);` 之前 | `.snap-id-row` 三件套 | +10 |
| A4 | 详情 id 行 | `wrap.appendChild(metaLine);` 之后、`const doc = snapshot.doc || snapshot.params;` 之前 | `.snap-detail-id` 三件套 | +12 |
| A5 | 样式 | `css/style.css` 中 `.snap-time { … }`（L874）之后、`.snap-ops { … }`（L875）之前 | 20 行 CSS（见 §4） | +20 |

**【决策】** A2 的注释里「填到管理端『徽章设计』页」这句**保留原样**：它是上游上下文说明，本仓独立使用时读起来略怪但无害；删掉会让两侧代码继续漂移。若评审要求本仓自洽，改成 `（独立版：用于对外记录 / 未来接入时绑定成就）`，**两处同时改**（A2、A3、A4 各一处 title），并在 T1 里放宽为「含『复制快照 id』」。

---

## 4. 样式（逐字，供核对，实施时直接复制上游字节）

```css
/* 快照 id 展示 + 一键复制（徽章接入时填到管理端「徽章设计」页绑定成就） */
.snap-id-row { display: flex; align-items: center; gap: 6px; margin-top: 4px; min-width: 0; }
.snap-id {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 10.5px; color: var(--muted);
  background: #F1F5F9; border: 1px solid var(--border);
  border-radius: 6px; padding: 1px 6px;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.snap-id-copy {
  flex: none; font-size: 10.5px; line-height: 1;
  padding: 3px 8px; border-radius: 6px; cursor: pointer;
  color: var(--accent); background: rgba(47, 111, 237, .08);
  border: 1px solid rgba(47, 111, 237, .18);
}
.snap-id-copy:hover { background: rgba(47, 111, 237, .16); }
.snap-id-copy:active { transform: translateY(1px); }
.snap-detail-id { display: flex; align-items: center; gap: 8px; margin: -2px 0 8px; font-size: 11.5px; }
.snap-detail-id-lbl { flex: none; color: var(--muted); }
.snap-detail-id .snap-id { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
```

**引用到的变量全部存在**（【事实】`style.css` `:root` 实测）：`--muted: #6B7280`、`--border: #E5E7EB`、`--accent: #E6212A`。
**注意**：`rgba(47,111,237,…)` 是上游留下的蓝图（中性蓝底），**不要**改成 `var(--accent)`——那会让本仓的红色主色变成按钮底色，视觉过重（上游想表达的是「弱化的次要操作」）。见总册 D3。

### 4.1 视觉验收口径

| 检查项 | 判据 |
| --- | --- |
| 单卡高度增量 | 相对变更前 72px 基线，**增量在 16–24px 之间**（125% 缩放下也不例外，卡高 const 92 不随缩放变） |
| id 行不溢出 | 卡片宽 280px 时（侧栏最窄布局），`code.snap-id` 单行省略、**不换行、不压到缩略图** |
| 按钮不被挤压 | `.snap-id-copy` 的 `flex:none` 生效，右边界始终完整可见 |
| 详情行 | 「快照 id」标签与 id 之间不换行；id 超长时只省略 id |
| 对比度 | `.snap-id` 文本 `#6B7280` on `#F1F5F9` ≈ **4.6:1**（AA 正文达标）；`.snap-id-copy` 文本 `#E6212A` on 白 ≈ **5.0:1**（AA 达标） |

---

## 5. 交互规格

| 场景 | 行为 |
| --- | --- |
| 点「复制」（卡片） | `stopPropagation` → 不选中卡片；toast `已复制快照 id：<id>`（ok） |
| 点「复制 id」（详情） | 不需要 `stopPropagation`（详情不在可点卡片内）；同一函数 |
| 剪贴板被拒（非安全上下文 / 权限拒） | 走 `textarea + execCommand`；仍失败 → `复制失败：请手动选中 id 复制` |
| 离线 | **照常可用**：卡片来自 `history-store` 缓存，`id` 字段仍在 |
| 空 id（理论上不会发生） | `快照 id 为空`（warn），不写剪贴板 |
| 键盘可达 | `<button type="button">` 原生可 Tab 聚焦 + 回车触发（**不新增 tabindex**） |

**安全上下文要求（运维必读）**：`navigator.clipboard` 只在 `https:` 或 `http://localhost|127.0.0.1` 下存在。本仓默认 `HOST=127.0.0.1`，因此**本地默认可用**；若用局域网 IP 打开（`--host 0.0.0.0`），会落到 `execCommand` 兜底，仍可用但依赖浏览器是否还支持该命令。

---

## 6. 验收

### 6.1 自动化

`node --no-warnings test-snapshot-id-copy.cjs` → **≥18 断言，0 失败**。断言清单见总册 §6.2（A 静态 6 条 / B vm 行为 9 条 / C 虚拟滚动 3 条）。

**实现提示（QA）**：本仓已验证 `js/ui.js` 可在 `vm` 沙箱中加载并调通 `renderSnapshots` / `renderSnapshotDetail`；只需提供一个返回稳定元素的最小 DOM（`createElement` / `getElementById` / `body`），`localStorage` 用内存桩。**不要**调 `ui.init`（它需要完整 DOM，会因 `classList` 为 null 失败——【事实】已实测）。

### 6.2 手工

总册 §6.4 的第 2–6 步。

### 6.3 回归

`test-ui-shell.cjs` 88/88、`test-project-frontend.cjs` 120/120、`test-snapshot-doc.cjs` 160/160、`test-dom-id-contract.cjs` PASS 6 项。

---

## 7. 已知坑（实施前必读）

1. **`card.dataset` 是只读 DOMStringMap**：上游注释已提醒，只能逐属性写。本分册新增的 id 行**不碰 dataset**，`data-snap-id` 契约（`test-project-frontend.cjs:566` 断言）不受影响。
2. **`el(tag, cls)` 是 `document.createElement` 的薄封装**，不设 `type`、不设 `title`：所以 id 行代码里必须显式写 `idCopy.type = 'button'`、`idCopy.title = '…'`。漏了 `type` 在表单里会变成 submit。
3. **`toast` 的 `$('toast')` 可能为 null**（在无页面的测试环境里）：`copySnapshotId` 的 `try/catch` 只包住 `execCommand` 分支；Clipboard 分支里的 `done()` 回调抛错会变成未处理 rejection——**QA 的沙箱必须提供 `#toast` 节点**，否则用例 3/5 会假绿。
4. **离线语义**：离线时 `renderSnapshots` 的 `items` 来自 `cachedSnapshots()`，若缓存项缺 `id`，复制会走「为空」分支——这是**预期行为**，不是 bug。
5. **不要动 `SNAP_VIRTUAL_MIN`**（50）。演示脚本第 6 步会临时调它，结束后必须改回。

---

## 8. 变更记录

| 版本 | 日期 | 变更 | 作者 |
| --- | --- | --- | --- |
| v1.0 | 2026-12-11 | 首版：接口冻结、5 个落点、样式逐字、6 类验收、5 个坑 | DEV |
