# 多角色分工与接口契约

> 目的：让本方案变成多个可并行、可评审、可交接的角色产物。
> 铁律：**接口先冻结，实现各自独立**；每天一次短同步只对接口与阻塞。

---

## 1. 角色与交付物

| 角色 | 代号 | 负责 | 交付物 | **不负责** |
| --- | --- | --- | --- | --- |
| 主控 / 架构 | ARCH | 本方案 00–03 的最终解释权；阶段门签字；契约冲突裁决 | 契约冻结通知、阶段门记录 | 不写应用代码 |
| 模型工程师 | MODEL | `auto.baseEdit`、七个纯函数、`onFillPickAt`、`onFillUndo/Clear/All`、`onFillRevertToAuto`、`onAutoColorReapply` | `js/main.js` 模型段 + `test-fill-reedit.cjs` 的 `M*` | 不改 `js/renderer.js`、不改面板 DOM、不改 `js/colorize.js` |
| 交互 / 渲染工程师 | UI | `pickFillTarget` 的调用方、`onHover` 两分支、**吸管双入口（右键 + 工具按钮）**、三态 `fill.tool`、`setFillCursor`、`contextmenu` 接线 | `js/renderer.js` + `js/main.js` 的拾取段 + `test-fill-reedit.cjs` 的 `P*` | 不改 `fills` 写入逻辑（只调 `onFillColor`）、不改历史 |
| 面板工程师 | PANEL | 状态行三段式、**三枚新按钮（含吸管）**、`fill-hint` 四分支、`updateAutoColor` 降级、CSS | `index.html` + `js/ui.js` + `css/style.css` + `test-fill-reedit.cjs` 的 `U*` | 不改模型字段、不改取点算法 |
| QA | QA | 改写 `test-fill-migration.cjs` F8/F9、全量回归、演示脚本执行、SSIM 对比 | 测试报告、SSIM 数字、截图 | 不改产品代码 |
| 文档 | DOC | `js/help.js` 的 `fill` 条目、`README.md`、上游一期总册变更记录 | 文案三处一致 | 不改代码逻辑 |

---

## 2. 接口契约（先冻结，再并行）

### 2.1 MODEL → UI / PANEL

```ts
/* 冻结版本 v1.1（吸管双入口） */
function fillToolActive(item: PatternItem | null): boolean;   // tool ∈ {'fill','eyedropper'}
function pickFillTarget(clientX: number, clientY: number):
  | { item: PatternItem; id: number; uv: [number, number] }
  | { error: 'no-target' | 'no-region' | 'outside-pattern' | 'id0' };

/* handlers 上的签名（PANEL 只调这些） */
onFillPickAt(p: { clientX: number; clientY: number; shiftKey?: boolean }, opts?: { force?: boolean }): void;
onFillPick(p: { clientX: number; clientY: number }): void;      // = onFillPickAt(p, {})
onFillTool(tool: 'fill' | 'eyedropper'): void;                 // ★ 扩三态（同工具再点 = 'off'）
onFillUndo(itemId?: string | null): void;
onFillClear(itemId?: string | null): void;
onFillAllWithColor(hex: string): void;
onFillRevertToAuto(itemId?: string | null): void;              // 新增
onAutoColorReapply(itemId?: string | null): void;              // 新增
onCanvasContextMenu(e: { clientX: number; clientY: number; preventDefault(): void }): void; // 新增
```

**INV-1**：`onFillPickAt` 写入的 `fills` 只能落在 `editFillTarget()` 指向的图案上；**永不**落在 `topPatternAt()` 命中的图案上。
**INV-2**：`onFillPickAt` 成功后必须满足 `item.fill.auto === null || auto.sig === colorizeSignature(...)`（见 01 册 §3.3）。
**INV-3**：`onCanvasContextMenu` **永不**修改 `fills`；只可能调 `onFillColor`。
**INV-6**：`fill.tool === 'eyedropper'` 时，画布左键**永不**调用 `onFillPickAt`；`'fill'` 时**永不**走取色。两态互斥由 `onCanvasPick` 的分支顺序保证（02 册 §3.2.4）。

### 2.2 MODEL → PANEL（只读派生，供文案）

```ts
/* 通过 handlers 暴露（只读，PANEL 不得改返回值） */
fillAutoEditedIds(item: PatternItem): number[];      // 升序
fillAutoBase(item: PatternItem): Record<string,string> | null;
fillSigMatches(item: PatternItem): boolean;
```

**INV-4**：以上三个函数**不得**写任何字段（`ensureBaseEdit` 不在其中，它是写函数，只在 MODEL 内调用）。

### 2.3 UI → MODEL

```ts
/* 渲染层只负责把事件转成坐标回调，不判断业务 */
NS.renderer.onContextMenu = (e) => void;          // 新增 setter
NS.renderer.setFillCursor(mode: 'fill' | 'eyedropper' | null): void; // 新增：null = 不接管
```

**INV-5**：`js/renderer.js` 不得 import / 调任何 `handlers.onXxx`（保持现有单向依赖：main → renderer）。

### 2.4 PANEL → MODEL

仅通过 `NS.handlers.*`；PANEL 不得直接改 `state`（例外：既有代码里的只读访问）。

---

## 3. 评审门

| 门 | 时点 | 通过条件 | 责任人 |
| --- | --- | --- | --- |
| G-P0 契约 | P0 结束 | `p0-task-cards.md` 退出标准 7 条全勾；`pickFillTarget` 单一实现；`onFillPickAt` 顺序正确 | ARCH + MODEL |
| G-P1 主链路 | P1 结束 | S1–S5、S8、S9 | ARCH + MODEL |
| G-P2 反馈 | P2 结束 | S6、S7、**S7b**、S10；U1–U8；悬停 P50 < 4ms | ARCH + UI + PANEL |
| G-P3 闭环 | P3 结束 | S11、S12；全量回归 0 失败；SSIM ≥ 0.99 | ARCH + QA |

---

## 4. 冲突解决

| 冲突类型 | 裁决规则 |
| --- | --- |
| 数据契约 | 以总册第 3 章为准；分册与总册冲突时改分册 |
| 视觉 vs 性能 | 先保性能底线（总册第 7 章 P95）；视觉让步方式写进阶段门记录 |
| 撤销粒度争议 | 以 01 册 §5.2 的粒度对照表为准（【事实】来自 `js/history.js:56`） |
| 实现分歧 > 0.5 人日 | 写 1 页 ADR（背景 / 选项 / 决定 / 代价），由 ARCH 拍板 |

---

## 5. 交接清单

**MODEL**

- [ ] 七个纯函数 + `ensureBaseEdit` 顺序经 `M1` 断言验证
- [ ] `onFillPickAt` 不含 `auto = null`（除 `ensureBaseEdit` 失配兜底）
- [ ] 四处写路径（Pick/Undo/Clear/All）都走 `withHistory`
- [ ] `historyStacks` 只读导出

**UI**

- [ ] `pickFillTarget` 四类失败码不抛错
- [ ] `onHover` 两分支互不干扰；两模式都关时不 `sync()`；吸管态也写 hover
- [ ] 右键只在工具开启（`'fill'`/`'eyedropper'`）且取点成功时 `preventDefault`
- [ ] **吸管分支在 `onCanvasPick` 的 `'fill'` 分支之前**（P9）
- [ ] 12 处 `tool` 判断按 02 册 §3.4 表逐处核对，⚠️ 三处已改
- [ ] `setFillCursor` 与 `setFillMode` 解耦，9 处既有 `setFillMode(false)` 未改

**PANEL**

- [ ] 9 个既有控件 id 全在
- [ ] 状态行三段式与 03 册 §2.2 逐字一致
- [ ] 三枚新按钮（重新套用 / 全部还原 / 吸管）启用条件与 03 册 §2.3 一致
- [ ] `sig` 失配时亮度按钮**不再**置灰

**QA**

- [ ] `test-fill-migration.cjs` F8/F9 改为行为断言
- [ ] 新增 `test-fill-reedit.cjs` ≥ 30 条
- [ ] 全量 `test-*.cjs` 0 失败
- [ ] 演示脚本 S1–S12 手测截图

**DOC**

- [ ] `help.js` `fill` 三段与 03 册 §4.2 逐字一致
- [ ] `README.md` 段落与 03 册 §4.3 逐字一致
- [ ] 上游一期总册变更记录追加一行

---

## 6. 并行与依赖

```
冻结桩（ARCH）
   ├── MODEL：P0-2 模型契约 ────────────┐
   ├── UI：   P0-1 / P2-2 拾取与右键 ────┤
   └── PANEL：P2-1 面板（可先用桩 UI） ──┤
                                         ▼
                                  MODEL：P0-3 撤销粒度（串行，依赖两者）
                                         ▼
                                  QA：P3 全量回归 + SSIM
                                         ▼
                                  DOC：与代码同批提交
```

- **可并行**：MODEL 的纯函数（P0-2）与 UI 的取点/悬停/右键（P0-1、P2-2）互不依赖。
- **可并行**：PANEL 的状态行与按钮可以先接"桩版"`onFillRevertToAuto`（不做事的空函数），等 MODEL 交付后替换。
- **必须串行**：P0-3 依赖 P0-1 的 `pickFillTarget` 与 P0-2 的 `ensureBaseEdit`。
- **必须串行**：`NS.debug` 对象由 P0-1 与 P0-2 同时改 → 约定两份键名不重叠（`pickFillTarget`/`uvToRegionId` vs `isAutoBase` 等），或串行提交。

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-02 | 初稿：6 个角色、5 条不变式、4 个评审门、冲突规则、交接清单、依赖图 |
