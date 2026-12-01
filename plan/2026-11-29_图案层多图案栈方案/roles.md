# 多角色分工与接口契约

> 目的：让方案变成可并行、可评审、可交接的角色产物。
> 数据契约唯一真源 = 总册第 3 章 `state.patternItems`。

## 1. 角色与交付物

| 角色 | 代号 | 负责 | 交付物 | 不负责 |
| --- | --- | --- | --- | --- |
| 主控/架构 | ARCH | 决策、数据契约、阶段门 | `00-master.md`、评审结论 | 不写实现 |
| 模型工程师 | MODEL | 状态重构 + handlers + 迁移 | `js/main.js`（state/handlers/captureParams） | 不改渲染/着色器 |
| 渲染工程师 | RENDER | 渲染器 sprite 池 + 着色器 + 导出 | `js/renderer.js`、`js/shader.js`、`js/exporter.js` | 不改状态契约 |
| 交互工程师 | UX | 图案栈/虚线框/多选导入 | `js/layer-stack.js`、`js/selection-overlay.js`（或新）、`js/materials-library.js`、`css/style.css`、`index.html` | 不改 SDF/着色器 |
| QA | QA | 测试 + 回归 + 性能验收 | `test/test-pattern-multi.cjs`、冒烟扩展、验收报告 | 不改产品代码 |

## 2. 接口契约（先冻结，再并行）

### 2.1 MODEL → RENDER（上游状态输出）

```ts
state.patternItems: PatternItem[]        // 顺序 = 自底向上 z 序（总册 3.1）
state.activePatternId: string | null
state.baseSdf: SdfOut | null             // 共享，不变
// PatternItem 含：id/name/source/svgText/parsed/geom/sdf/transform/visible/fill/region/regionGraph/selection
```

RENDER 消费规则：只读 `patternItems` 与 `baseSdf`，逐项绑定纹理 + `syncUniforms(..., {item})`；不写 `patternItems`。

### 2.2 MODEL → UX（handlers 输出）

```ts
handlers.onImportPattern(svgText, name, source, meta)   // 追加（多选导入逐项调）
handlers.onMovePatternTo(id, toIndex)                    // 拖拽排序
handlers.onSetPatternTop(id) / onSetPatternBottom(id)
handlers.onRemovePattern(id) / onClearPatterns()
handlers.onSelectPattern(id)                             // 点画布选中 + 虚线框
handlers.onTogglePatternVisible(id, v)
handlers.onSetPatternTransform(id, patch)                // {x,y,scale,rotation}
handlers.onFillPickAt(itemId, clientX, clientY)          // 填色
handlers.getActivePattern()                              // → activePattern() 只读
```

UX 消费规则：只调 handlers 与 `getState()` 只读视图，不直接改 `patternItems`。

### 2.3 RENDER → UX（缩略图输出）

```ts
renderer.capturePatternThumbnail(itemId, maxSize) : string|null  // dataURL
renderer.getViewMetrics() : { D, left, top }                     // 虚线框定位（已存在 renderer.js:756）
renderer.extentOf(transform, radiusUv) : [x0,y0,x1,y1]           // AABB（已存在 renderer.js:710）
```

### 2.4 ARCH → QA（验收口径）

- 验收编号 S1–S10（总册 1.3）、M1–M4（01）、R1–R3（02）、F1–F3（03）、U1–U5（04）。
- 性能口径：第 7 章（总册）+ 各分册第 5 章，单位 ms / MB / 帧。

## 3. 评审门

| 门 | 时点 | 通过条件 | 责任人 |
| --- | --- | --- | --- |
| 契约冻结 | 开工前 | `PatternItem` 字段、handlers 签名、`syncUniforms opts.item` 语义无异议 | ARCH |
| G-P0 | 模型完成 | S1/S8、M1–M4 | ARCH |
| G-P1 | 渲染完成 | S2/S4/S9、R1–R3 | ARCH |
| G-P2 | 填色拾取完成 | S3/S5、F1–F3 | ARCH |
| G-P3 | 交互完成 | S6/S7、U1–U5 | ARCH |
| G-P4 | 闭环 | S10、测试全绿 | ARCH+QA |

## 4. 冲突解决

- 数据契约冲突 → 总册第 3 章为准。
- 视觉 vs 性能冲突 → 先保性能底线（MAX_PATTERNS + 60fps）。
- 实现分歧 → 1 页 ADR（背景/选项/决定/代价）交 ARCH。

## 5. 交接清单

- [ ] MODEL：`patternItems` 唯一真源、handlers 齐全、旧快照迁移单测绿、旧单值字段清除。
- [ ] RENDER：sprite 池对齐、逐项纹理/uniform、导出与预览一致、SSIM 测试绿。
- [ ] UX：多选导入、图案栈拖拽/置顶置底/虚线框、缩略图节流。
- [ ] QA：`test-pattern-multi.cjs` 覆盖 M/F/R/U，冒烟覆盖 S1–S10。
- [ ] ARCH：阶段门结论（Q1–Q5 已于 2026-11-29 拍板，见总册「已拍板」）。

## 6. 并行与依赖

```
MODEL (patternItems + handlers + 迁移) ──┐
                                          ├──► RENDER (sprite 池 + syncUniforms item)
ARCH (契约冻结: PatternItem + handlers)  ──┘        │
                                                     ├──► UX (图案栈/虚线框/多选)
RENDER ──────────────────────────────────────────────┘
        └──► QA (test-pattern-multi + 冒烟) 在 P1 后介入
```

> 关键路径：ARCH 先冻结契约（`PatternItem` 字段 + handlers 签名 + `syncUniforms opts.item`）→ MODEL 与 RENDER 可并行（RENDER 用 mock 多图案数据先做 sprite 池），UX 在 P0 后可介入，QA 在 P1 后介入。

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-29 | 初稿 |
