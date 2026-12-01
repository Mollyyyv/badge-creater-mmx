# 01 · 一期实现审计报告（文档 vs 代码逐条核对）

> 文档状态：v1.0（2026-11-30）
> 定位：为本期补齐方案提供**证据基线**。所有结论均给出 `文件:行号`，供复核。
> 审计范围：一期 `2026-11-29_图案层多图案栈方案/` 全部 8 份文档的验收项（S1–S10 / M1–M4 / R1–R3 / F1–F3 / U1–U5）与接口契约（`roles.md` 第 2 章）。

## 0. 结论先行

| 分类 | 数量 | 说明 |
| --- | --- | --- |
| 一期验收项已实现 | **25 / 26** | 多图案栈主干全部可用 |
| 一期验收项未实现 | 1 | Q4 的「8 手柄」（**2026-11-30 Q6 拍板作废**，改为滚轮缩放 + 旋转柄） |
| 文档设计缺口（不在验收编号内） | 5 | 编辑目标读侧、点选语义、区域门控、悬浮劫持、缩略图节流 |
| 本轮新发现的阻断缺陷 | 1 | 导出调用未定义 `ap()`（已修复） |

**一句话**：一期的「多图案骨架」完成度高，但「编辑目标」这条主线只在**写入口**收口，**读入口**（面板回显、画布点选、悬浮）三处都没跟上，这正是用户感知到「设想没实现」的直接原因。

---

## 1. 一期验收项逐条核对

| 编号 | 验收内容 | 状态 | 证据（文件:行号） | 备注 |
| --- | --- | --- | --- | --- |
| S1 | 素材多选导入 | ✅ | `materials-library.js:24 multiSelect`、`:157 importSelected` | 多选开关 + 批量导入齐备 |
| S2 | 每图案独立变换 | ✅ | `main.js` `buildPatternItem` 中 `transform: defaultTransform()` | transform 下沉到 item |
| S3 | 每图案独立填色 | ✅ | `main.js` `defaultFill()`、`ap.fill` 多处 | fill 下沉到 item |
| S4 | 分层遮挡 | ✅ | `renderer.js` `alignPatterns` + `setChildIndex` | 由 Pixi 显示列表实现 |
| S5 | 逆序命中 | ✅ | `main.js` `topPatternAt`：`for (let i = state.patternItems.length - 1; i >= 0; i--)` | 顶→底 |
| S6 | 排序/置顶/置底 | ✅ | `main.js` `movePatternTo` / `setPatternTop` / `setPatternBottom` | 数组 splice |
| S7 | 虚线框 | ✅（部分） | `pattern-overlay.js:21 .pattern-sel-box` | 框有，手柄缺（见 3.1） |
| S8 | 旧快照迁移 | ✅ | `main.js:306 Array.isArray(p.patternItems)`、`:308` 按 id/svgSig 对齐 | 兼容旧字段 |
| S9 | 导出一致 | ✅ | `exporter.js` `exportPatternSlots` + `opts.worldTransform` | 多槽 + 世界变换 |
| S10 | 无回归 | ✅ | `test-*.cjs` 共 58 个文件全绿 | — |
| M1 | addPattern 追加 + 选中最后 | ✅ | `main.js` `state.patternItems.push(item)`、`state.activePatternId = item.id` | — |
| M2 | 重排顺序正确 | ✅ | 同 S6 | — |
| M3 | 旧快照逐字段迁移 | ✅ | `main.js:310-314` 逐个字段回填 transform/visible/fill | — |
| M4 | 变换 clamp | ✅ | `main.js` `Math.max(-2048, Math.min(2048, …))`、`Math.min(4, Math.max(0.2, …))` | — |
| R1 | childIndex = base→p0..pn→text | ✅ | `renderer.js` `setChildIndex(baseSprite, 0)` 后逐槽 `1+i` | — |
| R2 | 置顶后遮挡顺序变化 | ✅ | `renderer.js` `layerRoot.setChildIndex` | — |
| R3 | 导出 N 图案一致 | ✅ | `exporter.js` 逐槽 `syncUniforms(..., {item: world})` | — |
| F1 | 每项 fills 独立 | ✅ | `main.js` `applyPaint` → `uploadPatternTextures(ap, activePatternIndex())` | — |
| F2 | 逆序命中返回最上层 | ✅ | `main.js` `topPatternAt` | — |
| F3 | 遮挡生效 | ✅ | `main.js` `alignPatterns(items.length)` | — |
| U1 | 多选导入 N 项 | ✅ | `materials-library.js:157` | — |
| U2 | 拖拽排序 | ✅ | `layer-stack.js` `bindPatternDragTarget` | — |
| U3 | 置顶/置底按钮 | ✅ | `layer-stack.js:404-407` | — |
| U4 | 虚线框跟随变换 | ✅ | `pattern-overlay.js` `worldTransform(ap)` + `extentOf` | 支持整体⊕单项 |
| U5 | 删除单项 | ✅ | `layer-stack.js:411-413` | — |
| Q4 | **虚线框 8 手柄** | ⚠️ 已作废 | `pattern-overlay.js` 仅 `pattern-sel-box` + `pattern-rot-grip` | **2026-11-30 Q6 拍板：不做 8 手柄**，改为滚轮缩放 + 旋转柄 |

---

## 2. 一期文档要求但代码缺失（设计缺口）

| # | 来源 | 要求原文要点 | 代码现状 | 依据 |
| --- | --- | --- | --- | --- |
| A | `00-master.md` D6 / `04-interaction.md` 3.3 | 参数面板位移/缩放/旋转滑块需区分整体与单项 | 滑块初值/回显硬编码 `activePattern().transform` | `ui.js:2225-2229`、`ui.js:336-343` |
| B | `00-master.md` D5 | 点画布上的图案 = 选中该项，拖拽/滚轮改为操作该项 | `onCanvasPick` 只设 `activePatternId`，不设 `patternEditTarget` | `main.js:3000-3009` |
| C | `00-master.md` Q3 | 左键 = 选图案；区域选中走「区域」子页签拾取模式 | 左键**无条件**执行 `pickRegion` + `selectRegion` + toast | `main.js:3005-3008` |
| D | `04-interaction.md` 第 5 章 | 缩略图 300ms 节流 / 惰性生成 | 每次 `renderNow()` 同步调用；函数内部强渲染 + `toDataURL` | `layer-stack.js:387`、`renderer.js:691-706` |
| E | `04-interaction.md` 第 2 节 | 图案分组卡含「＋ 导入图案」按钮 | 无该按钮 | `layer-stack.js:375-419` |

### 关于 A 的关键补充

写入口**已经**支持整体：

```js
// main.js:2386-2398
case 'patternOffsetX':
  (state.patternEditTarget === 'item' && activePattern()
     ? activePattern().transform
     : state.patternGroupTransform).x = value;
```

即：`applyParam` 写对了目标，但 `ui.js` 读错了目标。结果是**双向不一致**——整体缩放后滑块仍显示单项值，用户一拖滑块又变成改单项。这是「设想没实现」最核心的一处。

### 关于 B 的后果推演

1. 用户点「图案层」卡 → `patternEditTarget='group'`（`layer-stack.js:312`）
2. 用户直接点画布上的图案 B → 只有 `activePatternId=B`，`patternEditTarget` 仍是 `'group'`
3. 用户拖拽 → `layerTargets()` 返回 `[state.patternGroupTransform]`（`main.js:2062`）
4. **结果：用户以为在移动 B，实际移动了整个图案层**

---

## 3. 一期未覆盖、本轮新发现

### 3.1 `pattern-overlay.js` 旋转柄的缺陷

> **注意（v1.1 修订）**：2026-11-30 用户拍板 **Q6：不做 8 手柄**，缩放改用滚轮等比。因此本节原先「8 手柄缺失」的结论**不再是缺陷**，只保留旋转柄本身的三处真实缺陷。

- `css/style.css:290-300` 的 `.box-hit .handle` 8 手柄样式由文本层 `selection-overlay.js` 使用，**图案框不引用**（符合 Q6）。
- 旋转柄虽存在（`pattern-overlay.js:22-25`），但有三处缺陷：
  1. **柄随框旋转**：框在 `:58` 整体 `rotate()`，而柄用 `left:50%; top:-14px`（`:60-61`）在框内定位 → 旋转后柄的位置与朝向随框漂移。
  2. **跳角**：`:71-76` 用指针绝对角 `atan2(dy,dx)+90`，按下瞬间角度跳到指针方向。
  3. **整体态写错对象**：`main.js` `onSetPatternTransform` 只写单项 `p.transform.rotation`，`patternEditTarget==='group'` 时仍只转当前图案。
  4. **不可撤销**：该 handler 无 `withHistory`。

### 3.2 `onHover` 静默改写选中

```js
// main.js:3012-3018
onHover(clientX, clientY) {
  const hit = topPatternAt(clientX, clientY);
  if (hit && state.activePatternId !== hit.id) { state.activePatternId = hit.id; }  // ← 劫持
  ...
}
```

用户在 A 上按下、拖到 B 上方，选中已切到 B；`layerTargets()` 随之变化，拖拽对象中途改主。与 B 缺口叠加时行为更难预测。

### 3.3 导出调用未定义函数（阻断级，已修复）

```js
// exporter.js:306（修复前）
if (!ap() && !state.base.enabled && ...)
```

全文件 `ap` 定义处 **0** 个（已用脚本 grep 确认）。点「导出图片」必抛 `ReferenceError: ap is not defined`。

**为什么测试没发现**：58 个测试文件均为「源码文本断言」或「纯函数单测」，没有一条真正执行 `exportPng` 的主流程；`node --check` 只查语法，查不出未定义标识符。这是测试体系的盲区，本期需补。

---

## 4. 一期文档自身的待确认项（影响本期）

| # | 来源 | 事项 | 建议 |
| --- | --- | --- | --- |
| 1 | `05-修复与整体缩放.md` Q1 | 参数面板是否给整体独立滑块 | 本期 Q1：不做，改为「同一组滑块 + 作用于状态提示」 |
| 2 | `05-修复与整体缩放.md` Q2 | 重置图案层变换按钮 | 已实现（`onResetPatternGroup`），保留 |

---

## 5. 测试体系盲区（本期需补）

| 盲区 | 现状 | 影响 | 本期对策 |
| --- | --- | --- | --- |
| 无运行时执行 | 多数测试读源码做正则断言 | 未定义变量、逻辑分支错误查不出 | 新增 `test-pattern-edit-target.cjs`，用 vm 装载真实模块并**调用**函数 |
| 无导出主流程测试 | 只有 `test-export-config.cjs` 的配置断言 | `ap()` 这类错误漏网 | 加一条「`exporter.js` 中不存在未声明裸调用」的静态断言 |
| 无交互行为测试 | 手柄/点选靠手测 | 旋转柄三处缺陷长期未被发现 | 旋转柄定位/增量旋转纯函数入单测 |

---

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-30 | 初稿：26 项验收逐条核对 + 5 项设计缺口 + 3 项新发现 + 测试盲区分析 |
| v1.1 | 2026-11-30 | Q6 拍板后修订：8 手柄结论作废，3.1 改为「旋转柄的三处真实缺陷」 |
