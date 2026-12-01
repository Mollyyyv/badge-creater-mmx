# 角色与分工（roles.md）

- 版本：v1.0 / 2026-12-01
- 适用：本方案全部阶段（S1–S4）

---

## 1. 角色表

| 代号 | 负责 | 交付物 | **不负责**（越界即打回） |
| --- | --- | --- | --- |
| **A · 架构** | 取景口径、状态注入、缓存签名、`main.sync()` 接线 | `js/layer-frame.js`（新）、`js/layer-stack.js`、`js/main.js` 的相关段、01/03 分册的实现 | 不改 `renderer.js` 的渲染内部、不改着色器、不改 CSS |
| **R · 渲染** | `isolateLayer` / `renderLayerToCanvas` / 文本 CPU 合成 | `js/renderer.js`、`js/layer-thumb.js`、02 分册的实现 | 不写 `state`（除 `onSyncBoxBake` 经 main）、不改 `layer-stack.js` |
| **I · 交互** | CSS、占位元素、可见性枚举与用户提示 | `css/style.css`、占位 DOM 结构、文案 | 不改渲染逻辑、不改缓存逻辑 |
| **Q · QA** | 单测、集成比对、验收报告 | `test-layer-frame.cjs`、`test-layer-thumb.cjs`、`scripts/layer-thumb-regression.mjs`、`实施状态.md`、验收报告 | 不改业务代码（发现问题写任务卡） |

---

## 2. 接口契约（冻结后不得单方变更）

### 2.1 A → R

```js
// A 保证：
NS.layerFrame = { boxAabb, circleAabb, unionExtent, frameRect, boxVisible, boxSettled, DEFAULTS }
NS.layerFrameCtx = { extentOf: (t, r) => Extent, worldTransform: (item) => Transform }  // rendererReady 后赋值
NS.debug.renderState                       // getter，返回 RenderState（总册 §3.2）

// A 要求 R：
//  frameRect 返回 null 或退化时，R 必须回退 [0,0,1,1]；R 不得自行计算取景。
```

### 2.2 R → A

```js
// R 保证：
renderer.renderLayerToCanvas(kind, ext, size, opts) => HTMLCanvasElement | null
renderer.isolateLayer(kind, opts) => restore
NS.layerThumb.frameDataUrl(item, st, layer, opts) => string | null

// R 要求 A：
//  st 与 layer 由 layer-stack 传入，R 只读；
//  文本层重烘必须走 handlers.onSyncBoxBake(layerId, boxId)，禁止 R 直接调 main 内部函数。
```

### 2.3 A ← I

```js
// I 保证：.layer-thumb 的盒子尺寸恒为 40×40（100% 由 CSS），object-fit:fill；
//          占位元素 class 名 = 'layer-thumb placeholder'，data-kind ∈ {text,pattern,base,group,pattern-item}
// I 要求 A：appendThumb 在 url 为 null 时必须产出上述占位元素（不得留空 <img>）。
```

---

## 3. 评审门

| 门 | 必须通过 | 阻断条件 | 签字人 |
| --- | --- | --- | --- |
| G0 评审 | 总册 §3 契约定稿；Q1、Q2 有结论 | R1 / R3 无兜底 | A |
| G1 · S1 完成 | `test-layer-frame.cjs` 全绿；A/R 接口联调通过（`frameRect` 能被 `layer-thumb` 调通） | 等价性断言失败 | A + Q |
| G2 · S2 完成 | S-1 / S-2 / S-4 全绿；真实浏览器实测 R1 | 离屏偏移 > 1px | R + Q |
| G3 · S3 完成 | S-5 全绿；无任何返回旧 url 的代码路径（`grep` 证明） | 存在陈旧回报 | A + Q |
| G4 · S4 完成 | S-3 / S-6 / S-7 / S-8 全绿；人工冒烟通过；文档同步 | 任一红 | Q |

**未通过不进入下一阶段。**

---

## 4. 交接清单（每个任务卡完成时逐项打勾）

- [ ] 改动文件清单与任务卡一致（不多不少）
- [ ] 新增导出函数在 L1 有断言
- [ ] `git diff` 无调试残留（`console.log`、临时变量、注释掉的旧实现）
- [ ] 旧路径已真实删除（不是 `//` 注释掉）
- [ ] 该任务卡「验收」一节全部跑过，输出粘进 `实施状态.md`
- [ ] 影响的其它角色任务卡已同步（例如 A 改了 `frameRect` 实现 → R 需重跑 S-1）

---

## 5. 冲突解决

| 冲突类型 | 裁决 |
| --- | --- |
| 总册与分册字段语义冲突 | **以总册 §3 为准**；分册需修订 |
| 视觉（画框样式）与性能冲突 | **先保性能底线**（S-7）；画框可退化为 1px 单色 |
| 实现分歧（两条都可行） | 写 1 页 ADR：背景 / 选项 / 决定 / 代价，存入本目录 `adr/` |
| 验收数字不一致 | 以总册 §1.3 为准，其余文档一律引用不复制 |

---

## 6. 每日同步（并行期）

只对两件事：**接口变更** 与 **阻塞项**。每次 ≤ 15 分钟。其它一律异步（任务卡评论）。

---

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-01 | 初稿 |
