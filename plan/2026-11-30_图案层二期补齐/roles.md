# 二期角色分工与接口契约

> 目的：让补齐工作可并行、可评审、可交接。
> 数据契约唯一真源 = `00-master.md` 第 3 章。

## 1. 角色与交付物

| 角色 | 代号 | 负责 | 交付物 | 不负责 |
| --- | --- | --- | --- | --- |
| 主控/架构 | ARCH | 决策、契约、阶段门 | `00-master.md`、评审结论 | 不写实现 |
| 模型工程师 | MODEL | `editTargetTransform`、点选语义、悬浮修复 | `js/main.js`（helper + handlers） | 不改 DOM/CSS |
| 交互工程师 | UX | 面板读写跟随、旋转手柄、缩略图缓存、导入入口 | `js/ui.js`、`js/layer-stack.js`、`js/pattern-overlay.js`、`index.html`、`css/style.css` | 不改 SDF/着色器 |
| QA | QA | 运行时单测、导出回归、全量回归 | `test-pattern-edit-target.cjs`、验收报告 | 不改产品代码 |

## 2. 接口契约（先冻结，再并行）

### 2.1 MODEL → UX

```ts
// 唯一判定入口：返回当前编辑目标的可写变换对象（引用，不得缓存）
handlers.getEditTargetTransform(): PatternTransform

// 变换写回（手柄/拖拽共用）
handlers.onSetPatternTransform(id: string, patch: Partial<PatternTransform>, opts?: { merge?: boolean }): void

// 编辑状态只读
state.patternEditTarget: 'group' | 'item'
state.regionPickMode: boolean
state.activePatternId: string | null
state.patternItems: PatternItem[]
```

**UX 消费规则**：面板/手柄一律调 `getEditTargetTransform()`，**禁止**自行判断 `patternEditTarget`。

### 2.2 UX → MODEL

```ts
handlers.onParam('regionPickMode', boolean)   // 子页签切换时置位
handlers.onParam('patternScale' | 'patternOffsetX' | 'patternOffsetY' | 'patternRotation', number)
```

### 2.3 RENDER → UX（缩略图）

```ts
renderer.capturePatternThumbnail(index: number, maxSize: number): string | null   // 已存在
renderer.getViewMetrics(): { D: number; left: number; top: number }               // 已存在
renderer.extentOf(t: PatternTransform, radiusUv?: number): [number,number,number,number]  // 已存在
```

### 2.4 ARCH → QA（验收口径）

- S1–S12（总册 1.3）、E1–E10（02 册 7 章）、H1–H7（03 册 7 章）、T1–T5（04 册 7 章）。
- 性能口径：总册第 6 章 + 各分册第 5 章；单位统一为 ms / 次 / 帧。

## 3. 评审门

| 门 | 时点 | 通过条件 | 责任人 |
| --- | --- | --- | --- |
| 契约冻结 | 开工前 | `getEditTargetTransform` 签名、`regionPickMode` 语义、旋转写回分流口径无异议 | ARCH |
| G-P0 | 已完成 | S11（导出不抛错） | ARCH |
| G-P1 | MODEL+UX 完成 P1 | S1–S6、E1–E10 | ARCH |
| G-P2 | P2 完成 | S7–S9、H1–H7 | ARCH |
| G-P3 | P3 完成 | S10、T1–T5 | ARCH |
| G-P4 | 闭环 | S12、第 5 章全绿 | ARCH+QA |

## 4. 冲突解决

- 数据契约冲突 → `00-master.md` 第 3 章为准。
- 「用户想整体却被切成单项」类争议 → 以面板「作用于」提示为唯一可视依据，必要时补 ADR。
- 性能 vs 交互丰富度 → 先保 16ms 帧预算。

## 5. 交接清单

- [ ] MODEL：`editTargetTransform()` 落地；`onCanvasPick` 双写；`onHover` 去劫持；`regionPickMode` 入 state。
- [ ] UX：面板两处改调 handler + 提示元素；旋转手柄（定位/增量旋转/门控）；缩略图缓存与队列；导入入口。
- [ ] QA：`test-pattern-edit-target.cjs` 覆盖 E/H/T；`exporter.js` 裸调用静态断言；58 文件回归。
- [ ] ARCH：阶段门结论 + 一期 `05-修复与整体缩放.md` 的 Q1 回填「不做独立滑块，改为作用于提示」。

## 6. 并行与依赖

```
P0 (已修 exporter) ─────────────────────────────► 无依赖
P1-1 (editTargetTransform) ──┬──► P1-2 (面板读写)
                             └──► P1-3 (点选+门控)
P1-4 (悬浮) ──── 独立
P2 (旋转手柄) ── 依赖 P1-1（需要 editTargetTransform 判定整体/单项态）
P3 (缩略图) ──── 独立
QA ──────────── P1 后介入，随每卡补断言
```

> 关键路径：`P1-1` 是唯一前置；`P2` 与 `P1-2/P1-3` 可并行；`P3` 完全独立。

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-30 | 初稿 |
