# 02 · 命中与拾取（取点收敛、悬停高亮、吸管双入口）

> 文档状态：v1.1 草案（可评审）
> 定位：承接总册 §4.1（`pickFillTarget`）、§4.6（悬停）、§4.7（吸管双入口）与 §5.1 / §5.5
> 范围：只定义取点算法、工具三态、刷新时机、事件接线与降级；**本文件不改任何应用代码**
> 与总册关系：总册 3.1 的 `FillPick` 类型的唯一可实现映射

---

## 0. 结论先行

1. 【事实】"悬停不显示"不是着色器问题：`js/shader.js:334` 已经把 `item.selection.hover` 写进 `uHoverId`，`index.html:731-738` 也已经画了橙色描边。**缺的是工具模式下没人去写 `selection.hover`**——`onHover` 第一行就 `if (!state.regionPickMode) return;`（`js/main.js:3792`），而点「填色」工具时 `regionPickMode` 恒为 `false`（切页签才置真，`js/main.js:3736`）。
2. 【事实】工具态与光标靠 `setFillMode(true)`（`js/renderer.js:1019-1023`），但该标志只被 `onPick` 消费，且被 9 处手写的 `setFillMode(false)` 反复清零；新增 `setFillCursor` 与之解耦，改由纹理上传点统一写（总册 D9）。
3. 【决策】**吸管双入口**（用户 2026-12-02 拍板）：`fill.tool` 扩为三态 `'off' | 'fill' | 'eyedropper'`。
   - **右键**：`'fill'` 态下可用（临时吸管，取完仍是填色工具）；
   - **按钮**：进入 `'eyedropper'` 态，左键点区域取色，可连续取色。
   两条路径共用 `sampleFillColor(t, id)`，**都只改当前色，不写 `fills`**。
4. 【决策】取点只留一份实现 `pickFillTarget`，左键填色、悬停高亮、吸管（左右键）四处共用。
5. 【决策】失败原因分成 4 个码并给不同 toast，不再"点哪都说是封闭区域问题"。

---

## 1. 现状基线

| 项 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 左键填色取点 | 内联四步：`screenToSdfUv` → `badgeToLayerUv` → `uvTransform` → `regionAt` | `js/main.js:3523-3531` | 无法复用；拿不到"为什么失败" |
| 区域检查器取点 | 同样的四步，但目标取 `activePattern()` 与 `regionGraph` | `js/main.js:2714-2724` | 第二份实现，必然与上者漂移 |
| 悬停 | 仅 `regionPickMode` 下写 `selection.hover`；否则整段 return | `js/main.js:3791-3798` | 工具模式无高亮（断点 ④） |
| 工具状态 | `fill.tool` 二态 `'off' \| 'fill'` | `js/main.js:3513` | 装不下"吸管"这第三种工具 |
| 工具判断 | **12 处**按「是否 `!== 'off'`」判定 | 见 §3.5 表 | 扩三态后其中 3 处必须改，否则吸管被当成填色 |
| 光标 | `fillMode` 标志 + `idleCursor()` | `js/renderer.js:326`、`:1019-1023` | 9 处手写清零（见 §5 清单），漏一处即不一致 |
| 右键 | 明确不绑定：`if (!camera && e.button !== 0) return; /* 右键不绑定任何动作 */` | `js/renderer.js:339` | 无吸管 |
| 失败文案 | 三类失败同一句 | `js/main.js:3532-3534` | 「点图案外」也说"请点击线条围合的内部" |

---

## 2. 取点算法（`pickFillTarget`）

### 2.1 分步表

| 步 | 输入 → 输出 | 代码契约 | 失败码 |
| --- | --- | --- | --- |
| 1 | `(clientX, clientY)` → `{item}` | `const t = editFillTarget()`（`js/main.js:226-228`） | `no-target` |
| 2 | `t` → 前置校验 | `!t.region \|\| !t.region.count \|\| !t.sdf` | `no-region` |
| 3 | `(clientX, clientY)` → `sdfUv` | `NS.renderer.screenToSdfUv(x, y)`（返回 `null` 表示画布外或相机未就绪） | `outside-pattern` |
| 4 | `sdfUv` → `layerUv` | `badgeToLayerUv(sdfUv, patternWorldTransform(t))` | `outside-pattern` |
| 5 | `layerUv` → `regionUv` | `uvTransform(t.sdf, t.region)` → `u = layerUv[0]*scale[0] + offset[0]`，`v` 同理 | — |
| 6 | `regionUv` → `id` | `NS.regionFill.regionAt(t.region, u, v)` | `id0`（= 返回值 0） |

> 【事实】步 5 的仿射**不能省**：`region.res`（1024）与 `sdf.res`（预览分辨率）不一定相等，`uvTransform` 负责两者的取景对齐（`js/region-fill.js:127-141`）。一期两条路径都是这个顺序（`:3525-3531`、`:2718-2723`）。

### 2.2 返回类型与内部结构

```ts
function pickFillTarget(clientX: number, clientY: number):
  | { item: PatternItem; id: number; uv: [number, number] }   // uv = 区域图 UV（未取整）
  | { error: 'no-target' | 'no-region' | 'outside-pattern' | 'id0' }
```

- `uv` 返回**未取整**的浮点；`regionAt` 内部才 `Math.floor`。留浮点是为了将来做"邻区优先"（若 `id0`，可回退到最近的 1px 邻域），本次不实现。
- 共享内部函数：

```ts
/* 工具态：是否处于会接管画布左键的工具（填色 或 吸管） */
function fillToolActive(item) {
  return !!(item && item.fill &&
    (item.fill.tool === 'fill' || item.fill.tool === 'eyedropper'));
}

/* 图案层 UV → 区域 id；fill（region）与 regionGraph 两条路径共用 */
function uvToRegionId(sdf, regionLike, layerUv, at) {
  const tr = NS.regionFill.uvTransform(sdf, regionLike);
  return at(regionLike, layerUv[0] * tr.scale[0] + tr.offset[0],
                       layerUv[1] * tr.scale[1] + tr.offset[1]);
}
```

- `pickRegion`（区域检查器）改为：

```ts
const suv = badgeToLayerUv(uv, patternWorldTransform(ap));
return uvToRegionId(ap.sdf, ap.regionGraph, suv, NS.regionize.regionAt);
```

### 2.3 失败码 → 文案映射

| 失败码 | 触发条件 | toast 文案 | 类型 |
| --- | --- | --- | --- |
| `no-target` | 整体态 / 没有打开任何图案项参数浮窗 | 「请在「图案 · N」卡的参数浮窗里填色（整体层不提供填色）」 | `warn` |
| `no-region` | 该图案没有识别出任何可填区域 | 「当前图案没有可填的封闭区域」 | `warn` |
| `outside-pattern` | 点在图案外 / 画布外 / 相机未就绪 | 「这里不在当前图案上（只对当前图案填色）」 | `warn` |
| `id0` | 在图案上，但该点是线条本身或贴边/过小的碎屑 | 「该位置不是封闭区域（请点击线条围合的内部）」 | `warn` |

> 【决策】`outside-pattern` 与 `id0` 必须分开：前者是"点错地方"，后者是"这块不能填"。合并后用户会以为图案边缘坏了。

---

## 3. 事件接线

### 3.1 悬停（`onHover` 两分支）

```ts
onHover(clientX, clientY) {
  if (state.regionPickMode) {               // 分支 A：区域检查器（一期语义，逐字保留）
    const ap = activePattern(); if (!ap) return;
    const id = pickRegion(clientX, clientY);
    if (ap.selection.hover !== id) { ap.selection.hover = id; sync(); }
    return;
  }
  const t = editFillTarget();               // 分支 B：工具模式（填色 或 吸管，新增）
  if (!t || !fillToolActive(t)) return;     // fillToolActive = tool==='fill' || 'eyedropper'
  const pick = pickFillTarget(clientX, clientY);
  const id = pick.error ? 0 : pick.id;
  if (t.selection.hover !== id) { t.selection.hover = id; sync(); }
}
```

| 项 | 约定 |
| --- | --- |
| 触发源 | `js/renderer.js:347-351` 的 `pointermove`（非拖拽时）；已存在，不改 |
| 节流 | **不需要**：只有 `id` 变化才 `sync()`（一期判据，`:3796`），同一区域内移动零开销 |
| 清空 | 鼠标移到图案外 → `pick` 返回 `outside-pattern` / `id0` → `id = 0` → 与当前 `hover` 不等则清 0 并 `sync()` |
| 拖拽中 | `pointermove` 走 `drag` 分支，不触发 `onHover`（`js/renderer.js:347-348` 的 `if (!drag)`），所以拖图案时不会闪烁 |
| 多图案 | 工具分支只对 `editFillTarget()` 生效；鼠标划过**别的**图案不会高亮它们（总册 D5 的"目标恒为面板目标"） |
| 吸管态 | **也显示**悬停描边（用户需要知道"这一下会吸到哪块"） |
| 性能 | 见总册第 7 章「悬停 `onHover` → `sync()` 全链路」P50 < 4ms / P95 < 12ms |

### 3.2 吸管双入口（右键 + 工具按钮）

**3.2.1 三态工具与状态机**

```ts
type FillTool = 'off' | 'fill' | 'eyedropper';

/* 工具是否处于"会接管画布左键"的状态 */
function fillToolActive(item) {
  return !!(item && item.fill && (item.fill.tool === 'fill' || item.fill.tool === 'eyedropper'));
}
```

| 当前态 | 动作 | 下一态 | 光标 | 右键行为 | 左键行为 |
| --- | --- | --- | --- | --- | --- |
| `off` | 点「填色」/ 按 `K` | `fill` | crosshair | 浏览器菜单 | 命中图案 = 选中图案（既有） |
| `off` | 点「吸管」/ 按 `I` | `eyedropper` | copy | 浏览器菜单 | 命中图案 = 选中图案（既有） |
| `fill` | 点「填色」/ `K` / `Esc` / `V` | `off` | grab | 浏览器菜单 | 选中图案 |
| `fill` | 点「吸管」/ `I` | `eyedropper` | copy | **取色**（保持 `fill`） | **取色** |
| `fill` | 右键 | 不变 | crosshair | **取色**（临时吸管） | 填色 |
| `eyedropper` | 点「吸管」/ `I` / `Esc` / `V` | `off` | grab | **取色**（同左键） | 选中图案 |
| `eyedropper` | 点「填色」/ `K` | `fill` | crosshair | 取色 | 填色 |

> 【决策】吸管态下**右键也取色**（与左键一致），因为此时浏览器菜单本来就不是用户想要的；`off` 态下右键完全放行。这样"右键 = 取色"在**任何工具开启时**都成立，降低记忆负担。

**3.2.2 统一取色实现**

```ts
function sampleFillColor(t, id) {
  if (!t || !id) return false;
  const pickColor = t.fill.fills[id]                                            // ① 该区当前填色
    || (t.fill.auto && t.fill.auto.baseEdit && t.fill.auto.baseEdit[id])        // ② 自动配色基准
    || (t.fill.color !== 'none' ? t.fill.color : '#C0392B');                    // ③ 当前色兜底
  handlers.onFillColor(pickColor);            // 只改 fill.color + itemColor，不写 fills/history
  NS.ui.toast('已吸取颜色 ' + pickColor.toUpperCase()
    + (t.fill.tool === 'eyedropper' ? '（继续点可连续取色）' : '（左键点击其他区域即可填入）'), 'ok');
  return true;
}
```

**3.2.3 右键入口（`'fill'` 态）**

```ts
// js/renderer.js —— 新增
let onContextMenu = null;
view.addEventListener('contextmenu', e => { if (onContextMenu) onContextMenu(e); });
// 导出 getter/setter 与 onPick 并列（`js/renderer.js:1246` 的导出对象）

// js/main.js —— 接线（与 `NS.renderer.onPick = handlers.onCanvasPick` 同一处，`:4172`）
NS.renderer.onContextMenu = handlers.onCanvasContextMenu;
```

```ts
onCanvasContextMenu(e) {
  const t = editFillTarget();
  if (!t || !fillToolActive(t)) return;      // 工具未开：保留浏览器菜单（不 preventDefault）
  let pick;
  try { pick = pickFillTarget(e.clientX, e.clientY); }
  catch (err) { console.warn(err); return; } // 取点异常：不吞菜单，也不写模型
  if (pick.error) { NS.ui.toast('该位置没有可吸取的颜色', 'warn'); return; }
  e.preventDefault();                        // 只有真正要取色时才吞菜单
  sampleFillColor(t, pick.id);
}
```

> **顺序要求**：`preventDefault` 放在**取点成功之后**。放在函数开头会导致"工具开着但点在图案外"时浏览器菜单也被吞掉，用户无法右键刷新页面。

**3.2.4 左键入口（`'eyedropper'` 态）**

在 `onCanvasPick`（`js/main.js:3757`）里，**必须插在既有填色分支之前**：

```ts
onCanvasPick(p) {
  if (state.regionPickMode) { …一期分支… return; }

  /* ★ 新增：吸管工具（必须在下面的 'fill' 分支之前，否则被 tool !== 'off' 误判成填色） */
  const t0 = editFillTarget();
  if (t0 && t0.fill.tool === 'eyedropper') {
    const pick = pickFillTarget(p.clientX, p.clientY);
    if (pick.error) { toastFillPickError(pick.error, 'sample'); return; }
    sampleFillColor(t0, pick.id);
    return;                                  // 保持在吸管态，可连续取色
  }

  const fillTarget = editFillTarget();
  if (fillTarget && fillTarget.fill.tool !== 'off') { handlers.onFillPick(p); return; }
  …
}
```

**3.2.5 `onFillTool` 三态切换（`js/main.js:3493-3506`）**

```ts
onFillTool(tool) {                           // tool: 'fill' | 'eyedropper'
  const t = editFillTarget();
  if (!t) { NS.ui.toast('请在「图案 · N」卡的参数浮窗里填色（整体层不提供填色）', 'warn'); return; }
  const want = tool === 'eyedropper' ? 'eyedropper' : 'fill';
  if (!t.region) { NS.ui.toast('当前图案没有可填的封闭区域', 'warn'); return; }
  t.fill.tool = t.fill.tool === want ? 'off' : want;   // 同一工具再点 = 关；换工具 = 切
  NS.renderer.setFillMode(t.fill.tool === 'fill');     // ⚠️ 不再是 !== 'off'
  applyPaint(t);                                       // 顺带刷新光标（D9 收口点）
  NS.ui.updateFill();
}
```

**3.2.6 入口对照**

| 入口 | 手势 | 生效条件 | 是否改变 `tool` | 是否写 `fills` |
| --- | --- | --- | --- | --- |
| 右键快捷 | 右键单击区域 | `tool === 'fill'` 或 `'eyedropper'` | 否 | 否 |
| 吸管按钮 | 点 `#btn-fill-eyedropper` → 左键单击区域 | `tool === 'eyedropper'` | 是（进/出吸管态） | 否 |
| 快捷键 `I` | 按键 → 左键单击区域 | 同上 | 是 | 否 |
| 填色按钮 | 点 `#btn-fill-tool` → 左键单击区域 | `tool === 'fill'` | 是 | **是** |

### 3.3 光标（`setFillCursor`）

```ts
// js/renderer.js
let fillCursorMode = null;                    // null | 'fill' | 'eyedropper'
function cursorOf(mode) { return mode === 'eyedropper' ? 'copy' : 'crosshair'; }
function idleCursor() {
  const m = fillMode ? 'fill' : fillCursorMode;   // fillMode 优先（拾取门控）
  return m ? cursorOf(m) : 'grab';
}
/* mode = null 表示工具关闭：不再接管光标 */
function setFillCursor(mode) {
  fillCursorMode = (mode === 'fill' || mode === 'eyedropper') ? mode : null;
  if (app) app.view.style.cursor = drag ? 'grabbing' : idleCursor();
}
```

```ts
// js/main.js —— uploadPatternTextures 末尾（总册 D9 的收口点）
const isEdit = item === editFillTarget();
const mode = (isEdit && fillToolActive(item)) ? item.fill.tool : null;
NS.renderer.setFillCursor && NS.renderer.setFillCursor(mode);
```

| 项 | 约定 |
| --- | --- |
| 为什么不复用 `setFillMode` | `setFillMode` 是**拾取门控**（`onPick` 是否填色，`js/renderer.js:57` + `js/main.js:3756`）；光标应只由"当前工具态"决定，且吸管与填色要**不同**光标（copy vs crosshair） |
| 生效时机 | 任意会调 `uploadPatternTextures` 的路径（`applyPaint`、`applyRegionTextures`、载入图案、删图案、撤销恢复）之后 |
| 兜底 | `setFillCursor` 不存在（旧缓存）→ 可选调用，不抛错 |

### 3.4 工具判断改造点（12 处）

【事实】`fill.tool` 现有 12 处按二元语义处理。扩三态后逐处核对（⚠️ = **必须**改）：

| 位置 | 一期写法 | 改法 | 原因 |
| --- | --- | --- | --- |
| `js/main.js:1126` | 循环 `= 'off'` | 不改 | 全部关闭 |
| `js/main.js:1385` | `!== 'off'` | 不改 | 任何工具态都要关 |
| `js/main.js:1422` | `!== 'off'` | 不改 | 同上 |
| `js/main.js:2635`（V 键） | 循环 `= 'off'` | 不改 | — |
| `js/main.js:2653`（Esc） | 循环 `= 'off'` | 不改 | — |
| `js/main.js:3513` | 同工具再点 = `'off'` | 不改 | 三态天然支持 |
| `js/main.js:3514` | `setFillMode(tool !== 'off')` | ⚠️ → `setFillMode(tool === 'fill')` | 吸管态不应开启填色拾取门控 |
| `js/main.js:3532`（`onFillPick` 前置） | `tool === 'off'` 才 return | ⚠️ → `tool !== 'fill'` 就 return | 吸管态不能走填色 |
| `js/main.js:3766`（`onCanvasPick`） | `tool !== 'off'` 就填色 | ⚠️ **先插吸管分支**、再保留原判断 | 吸管态必须先截走 |
| `js/main.js:3838` | 循环 `= 'off'` | 不改 | — |
| `js/ui.js:1155` | `!== 'off'` | 不改 | 关闭工具 |
| `js/ui.js:1160` | `primary` 只给 `'fill'` | 改为两工具各自高亮；`js/ui.js:1203` hint 改三分支 | 否则吸管态看起来"没按" |
| `js/ui.js:1203` | `=== 'fill'` 二分 | 改三分支（见 03 册 §4.1） | 吸管态需要自己的提示 |

> `grep -c "fill.tool\|fill\.tool"` 在 `js/` 下应仍为 16 行（12 处判断 + 4 处纯赋值），新增的 `fillToolActive` 内联判断会使其略增——以"逻辑正确"而非"行数不变"为准。

---

## 4. 文件级改动清单

| 文件 | 改动 | 风险 |
| --- | --- | --- |
| `js/main.js` | 新增 `pickFillTarget` / `uvToRegionId` / `toastFillPickError` / `onFillPickAt` / `onCanvasContextMenu` / `sampleFillColor` / `fillToolActive`；改 `onHover`、`pickRegion`、`onCanvasPick`（吸管分支）、`onFillTool`（三态）、`uploadPatternTextures` 末尾；接线 `NS.renderer.onContextMenu` | 高：`onFillPick` 的形状变了，`test-fill-migration.cjs` 的源码断言要改（03 册 §7）；`onCanvasPick` 的分支顺序错一次就会把吸管当填色 |
| `js/renderer.js` | `contextmenu` 监听 + `onContextMenu` getter/setter；`fillCursorMode` + `setFillCursor(mode)`；`idleCursor` 改判据（`crosshair` / `copy`） | 中：`idleCursor` 被 `setFillMode`、`pointerdown/up` 共用，改动后要回归"拖拽时 grabbing、松开后回工具光标" |
| `index.html` | 新增 `#btn-fill-eyedropper`（与 `#btn-fill-tool` 同一 `.btn-row`） | 低 |

---

## 5. 性能与内存预算

| 场景 | P50 | P95 | 测量点 | 降级 |
| --- | --- | --- | --- | --- |
| `pickFillTarget` 单次（1024² 查表 + 1 次矩阵乘） | < 0.2ms | < 1ms | 函数内 `performance.now()` | 无 |
| 悬停跨区一次（`pickFillTarget` + `sync()`） | < 4ms | < 12ms | `onHover` 全程 | 超 12ms → 加 60ms 节流（总册 R3 兜底） |
| 右键吸管一次（`'fill'`/`'eyedropper'`） | < 1ms | < 3ms | `onCanvasContextMenu` 全程 | 无 |
| 吸管按钮切换一次（`onFillTool` + `applyPaint`） | < 8ms | < 20ms | `onFillTool` 全程 | 与手工填一块同量级（重烘 1 次） |
| 内存 | 0 新增常驻结构（`pickFillTarget` 返回短生命周期对象） | — | — | — |

---

## 6. 迁移与兼容

- 无落盘字段变化；`selection.hover` 本就不落盘（`js/main.js:1986-2002` 的 `captureHistorySnapshot` 不取 `selection`）。
- 【事实】`onOpenLayerParams` / `onPatternPanelTab` / 载入图案都会把 `regionPickMode` 置 `false`（`js/main.js:1348,1359,3736`），但**不会**清 `selection.hover`。因此切换图案后旧图案可能残留一个 hover 值 → 在 `onPatternPanelTab` 末尾与 `openLayerParams` 图案分支末尾各加一次 `t.selection.hover = 0`（无 `sync()`，因紧接着就有一次 `sync()`）。
- `pickRegion` 改为调 `uvToRegionId` 后，必须断言 `test-pattern-edit-target.cjs` 中与区域取点相关的用例仍绿（该测试装载的是 `editTargetTransform` 等纯函数，不受影响；但 `region.js` 类测试会走真实 `pickRegion`，须跑全量回归）。

---

## 7. 验收与风险

**本域验收**

| 编号 | 断言 |
| --- | --- |
| P1 | `pickFillTarget` 在四种失败条件下分别返回 4 个不同 `error` 码，且**不抛错** |
| P2 | 同一点上 `pickFillTarget(...).id` 与 `pickRegion(...)` 返回相同 id（同一 sdf/region 夹具） |
| P3 | `onHover` 在 `regionPickMode=false` 且 `fill.tool` ∈ `{'fill','eyedropper'}` 时写入 `selection.hover` 并调用 `sync()` |
| P4 | `onHover` 在两种模式都关时不写 `hover`、不调 `sync()` |
| P5 | `onCanvasContextMenu` 在 `tool='off'` 时不 `preventDefault`、不写 `fill.color`；在取点失败（点在图案外）时**也不** `preventDefault` |
| P6 | `onCanvasContextMenu` 在 `'fill'` 与 `'eyedropper'` 两态都写 `fill.color` 但 `fills` 逐键不变、`fill.history` 长度不变 |
| P7 | `setFillCursor('fill')` → `idleCursor() === 'crosshair'`；`setFillCursor('eyedropper')` → `'copy'`；`setFillCursor(null)` 且 `fillMode=false` → `'grab'` |
| P8 | `fillToolActive` 对三态返回 `false/true/true` |
| P9 | `onCanvasPick` 在 `tool='eyedropper'` 时不调用 `onFillPick`、`fills` 不变（分支顺序正确性） |
| P10 | `onFillTool('eyedropper')` 两次 → `tool` 走 `off → eyedropper → off`；`onFillTool('fill')` 在吸管态 → `'fill'`（切换而非关闭） |

**风险**

| 编号 | 风险 | 缓解 | 兜底 |
| --- | --- | --- | --- |
| R12 | 右键吸管与将来可能的画布右键菜单冲突 | 只在工具开启（`'fill'`/`'eyedropper'`）且取点成功时 `preventDefault`；工具是显式开关，用户清楚"现在在填色/吸管" | 若产品引入画布右键菜单 → 吸管迁到 `Alt+左键`（`e.altKey` 分支），右键恢复放行 |
| R13 | `idleCursor` 改动影响拖拽手感 | 改动只把判据从 `fillMode` 扩成 `fillMode ? 'fill' : fillCursorMode`；`pointerdown` 时写 `'grabbing'` 的路径不变（`js/renderer.js:344`） | 回归：拖拽松手后光标回工具光标/`grab`，3 条手测（填色/吸管/关闭） |
| R14 | 悬停 `sync()` 在 20 图案时掉帧 | `sync()` 只刷 uniform 与缩略图失效标记；缩略图有 `syncFromState` 的失效机制（不每次重烘） | 见总册 R3 的 60ms 节流兜底 |
| R15 | 三态改造漏改其中一处，出现"吸管去填色"或光标错 | §3.4 的 12 处表逐处核对，⚠️ 三处必须改；P7/P9/P10 三条断言覆盖 | 若仍有遗漏 → 回退为独立 `state.eyedropper` 布尔（总册 R5 兜底） |

---

## 附：与现有代码的对接锚点

| 锚点 | 位置 |
| --- | --- |
| `onFillPick` 取点四步 | `js/main.js:3523-3531` |
| `pickRegion` | `js/main.js:2714-2724` |
| `onHover` | `js/main.js:3791-3798` |
| `onCanvasPick` 的填色分流 | `js/main.js:3757-3758`（吸管分支插在此**之前**） |
| `onFillTool` 现状 | `js/main.js:3493-3506` |
| `fill.tool` 的 12 处二元判断 | `js/main.js:1126,1385,1422,2635,2653,3513,3514,3532,3766,3838`、`js/ui.js:1155,1160`（另 `:1203` 为 hint 分支） |
| `K` 快捷键（填色） / `V`、`Esc`（全部关闭） | `js/main.js:2638-2639`、`:2634-2637`、`:2652-2655` |
| `setFillMode` / `idleCursor` | `js/renderer.js:1019-1023`、`:326` |
| `pointerdown`/`pointermove`/`pointerup` | `js/renderer.js:337-372` |
| 右键早退 | `js/renderer.js:339` |
| `uHoverId` 写入 | `js/shader.js:332-334` |
| 悬停/选中描边着色 | `index.html:730-739` |
| `uvTransform` | `js/region-fill.js:127-141` |
| `regionAt`（fill） | `js/region-fill.js:144-151` |
| `regionAt`（regionize） | `js/regionize.js:343-350` |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-02 | 初稿：`pickFillTarget` 6 步、4 个失败码与文案、`onHover` 两分支、右键吸管、`setFillCursor` 收口、P1–P7 验收 |
| v1.1 | 2026-12-02 | 按用户拍板改为**吸管双入口**：`fill.tool` 扩三态（§3.2.1 状态机）、`sampleFillColor` 统一取色、右键入口改为取点成功后才 `preventDefault`、新增左键吸管分支与 `onFillTool` 三态切换、`setFillCursor(mode)` 支持 copy 光标、§3.4 列出 12 处工具判断改造（⚠️ 三处必须改）、P8–P10 新增断言 |
