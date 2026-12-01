# 02 · 编辑目标主线收口（P1）

> 文档状态：v1.0（2026-11-30）
> 定位：承接总册 4.1–4.4，本册是 P1 阶段的**唯一实现投影**
> 范围：`editTargetTransform()` 收口、面板读写跟随、画布点选语义、区域门控、悬浮修复
> 与总册关系：字段语义以总册第 3 章为准

## 0. 结论先行

一期把「当前在编辑谁」这个判断**复制到了 4 个地方**，其中只有 2 处写对。本期把它收成一个函数 `editTargetTransform()`，所有消费方（面板读、面板写、手柄、回显提示）统一调它。

```
改前：4 处各自判断 patternEditTarget（2 处正确、2 处无视）
改后：1 处实现 + N 处调用，无重复判断
```

## 1. 现状基线

| 路径 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 画布拖拽 | 读 `layerTargets()`，尊重 target | `main.js:2058-2065` | ✅ 正确 |
| 滚轮缩放 | 同上 | `main.js:2085-2117` | ✅ 正确 |
| 参数面板写 | `applyParam` 按 target 分流 | `main.js:2386-2398` | ✅ 正确 |
| 参数面板读 | 硬编码 `activePattern().transform` | `ui.js:2225-2229`、`ui.js:336-343` | ❌ 无视 target |
| 画布点选 | 只设 `activePatternId` | `main.js:3000-3009` | ❌ 不改 target |
| 悬浮 | 直接改写 `activePatternId` | `main.js:3012-3018` | ❌ 劫持选中 |
| 虚线框 | 读 `worldTransform(ap)` | `pattern-overlay.js:44` | ⚠️ 只框住 active 单项，整体态无框（见 Q2） |

## 2. 数据契约

```ts
/** 当前编辑目标的可写变换对象（引用；不得缓存） */
function editTargetTransform(): PatternTransform
```

**实现**（`main.js`，紧随 `activePattern()` 之后）：

```js
/* 当前编辑目标的可写变换对象：整体 → patternGroupTransform；单项 → activePattern().transform。
 * 这是「当前在编辑谁」的唯一判定入口，面板/手柄/提示一律调它，禁止再各自判断 patternEditTarget。 */
function editTargetTransform() {
  if (state.patternEditTarget === 'item') {
    const ap = activePattern();
    if (ap) return ap.transform;      // 悬空时按契约回退到整体（总册 3.2）
  }
  return state.patternGroupTransform;
}
```

**不变量**（单测须覆盖）：
- 返回对象恒非 null。
- target=`'item'` 且 `activePatternId` 悬空 → 返回 `patternGroupTransform`。
- target=`'group'` → 恒返回 `patternGroupTransform`，与 `activePattern()` 是否为 null 无关。

## 3. 关键流程

### 3.1 面板读取（G1）

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 建滑块初值 | `const pt = NS.handlers.getEditTargetTransform();` | handler 缺失 → 回退 `{0,0,1,0}` |
| 2 | 回显 | `updateTransforms()` 同样调该 handler | 同上 |
| 3 | 状态提示 | 更新 `.edit-target-hint` 文本：`作用于：图案层整体` / `作用于：图案·N`（N = `state.patternItems.indexOf(active)+1`） | 无图案 → `作用于：图案层整体` |

### 3.2 面板写入（已有，保持不变）

`applyParam` 的 4 个 case 已正确分流，**本期不改写侧**，只补一条测试断言防止未来回退。

### 3.3 画布点选（G2）

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 命中 | `topPatternAt(x,y)` | null → 走 3 |
| 2 | 命中图案 | `activePatternId = hit.id`；`patternEditTarget = 'item'` | — |
| 3 | 未命中 | `patternEditTarget = 'group'`；`activePatternId = null` | — |
| 4 | 同步 UI | `updateLayerStack()` + `updateTransforms()` | UI 未就绪 → 跳过 |

### 3.4 区域拾取门控（G3）

| 条件 | 左键行为 |
| --- | --- |
| `state.regionPickMode === true` | 执行 `pickRegion` + `selectRegion` + toast |
| `state.regionPickMode === false`（默认） | **只选图案**，不碰区域，不弹 toast |
| 填色工具开启（`activePattern().fill.tool !== 'off'`） | 填色（优先于以上） |

`regionPickMode` 由「参数与素材 → 图案层」子页签切换置位：`fill` 页签 → `true`；`compose` 页签 → `false`。

### 3.5 悬浮（G5）

| 步骤 | 做什么 | 实现要点 |
| --- | --- | --- |
| 1 | 门控 | `if (!state.regionPickMode) return;` |
| 2 | 只更新 active 的 hover | 不写 `activePatternId` |

## 4. 文件级改动清单

| 文件 | 改动 | 风险 |
| --- | --- | --- |
| `js/main.js` | 新增 `editTargetTransform()`；`onCanvasPick` 设 target + 区域门控；`onHover` 去掉劫持；`defaultState` 增 `regionPickMode:false`；handlers 增 `getEditTargetTransform`、`onParam('regionPickMode')` | 中 |
| `js/ui.js` | 滑块初值 / `updateTransforms` 改调 handler；新增 `.edit-target-hint` 元素与更新；子页签切换置 `regionPickMode` | 中 |
| `index.html` | 「构图」子页签内加 `<span id="edit-target-hint" class="edit-target-hint">作用于：图案层整体</span>` | 低 |
| `css/style.css` | `.edit-target-hint` 样式（次要文字、右侧对齐） | 低 |

## 5. 性能预算

| 场景 | P50 | P95 | 说明 |
| --- | --- | --- | --- |
| `editTargetTransform()` | < 0.01ms | < 0.05ms | 一次属性读 + 一次数组查找 |
| `updateTransforms()` | < 1ms | < 4ms | 更新 4 个滑块 + 1 段文本 |
| `onCanvasPick` 命中 | < 1ms | < 2ms | `topPatternAt` 最多 N 次逆变换 |
| `onHover` | < 0.2ms | < 1ms | 非区域模式直接 return |

## 6. 迁移与兼容

- `patternEditTarget` 语义不变，默认值仍为 `'group'`，旧快照无需迁移。
- 新增 `regionPickMode` 默认 `false` = **行为变更**：左键不再顺带选区域。这是修正（对齐一期 Q3），但会改变老用户手感 → 帮助文案需同步说明「选区域请切到『区域填色』子页签」。
- 旧快照缺 `regionPickMode` → 视为 `false`。

## 7. 验收与风险

### 验收

| 编号 | 断言（可测） |
| --- | --- |
| E1 | `editTargetTransform()` 在 target=`'group'` 时 `=== state.patternGroupTransform`（同一引用） |
| E2 | target=`'item'` 且选中存在 → `=== activePattern().transform` |
| E3 | target=`'item'` 但 `activePatternId` 悬空 → 回退 `patternGroupTransform`，不抛错 |
| E4 | 调 `onCanvasPick` 命中图案后 `patternEditTarget==='item'` |
| E5 | 调 `onCanvasPick` 未命中后 `patternEditTarget==='group'` 且 `activePatternId===null` |
| E6 | `regionPickMode===false` 时 `onCanvasPick` 不改变 `selection.ids`，且 toast 调用 0 次 |
| E7 | `regionPickMode===true` 时 `onCanvasPick` 正确选中区域并改变 `selection.ids` |
| E8 | `onHover` 掠过非 active 图案后 `activePatternId` 不变 |
| E9 | `applyParam('patternScale', v)` 在 group 态改 `patternGroupTransform.scale`，各 item `transform.scale` 逐字段不变 |
| E10 | `applyParam('patternScale', v)` 在 item 态只改该项 |

### 风险

| 风险 | 缓解 | 兜底 |
| --- | --- | --- |
| 点选自动切单项，用户想整体操作时误判（总册 R1） | 面板显式显示「作用于：…」；空白点击回整体 | 「图案层」卡一键切整体 |
| 区域拾取门控让老用户找不到入口（总册 R4） | 子页签切换自动置位 + 帮助文案 | 保留 Shift+左键临时选区域 |

## 附：对接锚点

| 锚点 | 位置 |
| --- | --- |
| `activePattern()` | `main.js:111-114` |
| `layerTargets()` | `main.js:2058-2065` |
| `applyParam` pattern 分支 | `main.js:2386-2398` |
| `onCanvasPick` | `main.js:3000-3009` |
| `onHover` | `main.js:3012-3018` |
| `selectPattern` / `selectPatternGroup` | `main.js:2884-2891` |
| `updateTransforms` | `ui.js:336-350` |
| 滑块初始化 | `ui.js:2222-2237` |
| 子页签切换 | `ui.js:2241-2254` |
| `defaultState` | `main.js:12-98` |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-30 | 初稿 |
