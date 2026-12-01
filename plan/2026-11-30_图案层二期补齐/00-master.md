# 图案层多图案栈 · 二期补齐方案（总册）

> 版本：v1.0（2026-11-30）
> 前序：`2026-11-29_图案层多图案栈方案/`（下称「一期」）——一期已完成数据模型、多 Pass 渲染、填色分层、图案栈交互四块地基，并通过 58 个测试文件。
> 本册目的：**一期文档已写明、但代码未落地的功能补齐**，外加修复一期实施过程中新暴露的阻断级缺陷。
> 适用仓库：`C:\Users\mumuxi\Desktop\徽章生成器-伪3D`（原生 HTML/CSS/JS + PixiJS v7 WebGL + 纯 Node 后端）

---

## 0. 一页结论

- **现状本质一句话**：一期的「多图案共存」骨架已经跑通（能显示、能叠加、能各自变换），但**「编辑目标」这条主线的语义只完成了一半**——写入口按整体/单项分流了，读入口（参数面板回显、画布点选、悬浮）却没跟上；同时一期文档承诺的旋转手柄与缩略图节流未达标。
- **触发**：用户实测「之前对图案层的设想没有实现」。
- **存量缺陷**：审计中额外发现**导出功能被一个未定义函数引用打断**（`exporter.js:306` 调用从未定义的 `ap()`）——点「导出图片」必然抛 `ReferenceError`。**已在本轮修复**（见 4.0）。
- **落地顺序**：P0 阻断修复（已做）→ P1 编辑目标主线收口（本方案重心）→ P2 旋转手柄 → P3 交互细节与性能 → P4 验收闭环。
- **总工作量**：约 **4.5 人日**（P1 1.5 / P2 1.5 / P3 1 / P4 0.5）。

---

## 1. 目标、非目标与成功标准

### 1.1 目标

| # | 目标 | 用户可见结果 | 来源 |
| --- | --- | --- | --- |
| G1 | 编辑目标读侧收口 | 面板滑块随「整体 / 图案·N」切换显示对应数值，拖动即改对应对象 | 一期 D5/D6 未落地 |
| G2 | 画布点选切换编辑目标 | 点画布上的图案 = 选中该图案并进入单项编辑；点空白 = 回到整体 | 一期 D5 未落地 |
| G3 | 左键不再误改区域选中 | 点选图案时不再弹「已选中区域 / 已清空选择」 | 一期 Q3 未落地 |
| G4 | 旋转手柄（不设 8 手柄） | 选中图案后框上出现旋转手柄，拖动即旋转；缩放改为滚轮按原比例进行 | Q4 修订（见下） |
| G5 | 悬浮不劫持选中 | 鼠标划过其他图案时不改变当前选中 | 一期未覆盖的真实缺陷 |
| G6 | 缩略图不再逐帧重渲 | 侧栏刷新不再触发 N 次同步渲染 + PNG 编码 | 一期 04 册第 5 章未落地 |
| G7 | 导出可用 | 点「导出图片」不再报 `ReferenceError` | 本轮新发现，已修 |

### 1.1.1 G4 修订说明（2026-11-30 用户拍板）

**变更前的方案**：一期 Q4 要求「复用 selection-overlay 的 8 手柄 + 旋转柄」，即 8 个手柄做移动/缩放 + 旋转柄做旋转。

**变更后（现行）**：

| 交互 | 载体 | 说明 |
| --- | --- | --- |
| **缩放** | **滚轮**（画布上滚动） | 选中图案后滚轮缩放该项；选中「图案层」时缩放整体。**始终等比**（`transform` 只有单一 `scale`） |
| **旋转** | **旋转手柄** | 选中图案后框上出现手柄，**随框一起转**、增量不跳角（与文本层一致）；整体层不旋转。无 8 手柄 |
| **移动** | 画布拖拽 / 参数面板 | 沿用既有 |

**理由**：用户明确表示不需要 8 手柄；滚轮缩放已是既有能力（`main.js:2089 zoomLayersAt`，等比、以鼠标位置为锚点），无需新增手柄 DOM 与命中区域，交互更轻。旋转是滚轮无法替代的能力，故保留手柄。

**影响**：03 分册改为「旋转手柄（与文本层一致：柄随框转、不跳角）」，见 03 册 v1.2。

### 1.2 非目标

- **不做** 图案的组内嵌套、布尔运算（沿用一期 1.2）。
- **不做** 区域级 z 排序重构（沿用一期）。
- **不做** 懒加载/淘汰图案 SDF 纹理（一期 Q2 已拍板不做）。
- **不做** 图案锁定/重命名（沿用一期）。
- **不做** 参数面板的版式重做（只在现有滑块上加「作用于」状态与回显分流）。

### 1.3 成功标准

基准样例：导入 3 个素材图案（A/B/C），底板关闭；A 居中，B/C 各自偏移。

| 编号 | 验收口径 | 通过标准（可测） |
| --- | --- | --- |
| S1 | 面板回显跟随 | 点「图案层」→ 滑块显示 `patternGroupTransform` 值；点「图案·2」→ 显示 B 的 `transform` 值。两组值不同时，切换后滑块数值相应变化（逐字段相等） |
| S2 | 面板写入跟随 | group 态拖 `patternScale` 滑块 → `patternGroupTransform.scale` 改变且所有 item 的 `transform.scale` **逐字段不变**；item 态拖同滑块 → 只有该项 `transform.scale` 改变 |
| S3 | 画布点选切换目标 | 点画布上的 B → `activePatternId===B.id` 且 `patternEditTarget==='item'`；随后拖拽只改 B |
| S4 | 空白点击回整体 | 在无图案处点击 → `patternEditTarget==='group'`，`activePatternId` 保持或置 null（二选一，见 Q2） |
| S5 | 点选无副作用 | 点选图案时 `selection.ids` 不改变、无 toast 弹出（可用 spy 统计 toast 调用次数 = 0） |
| S6 | 悬浮不劫持 | 鼠标从 A 掠过 B 移到 C 上方停住，`activePatternId` 始终是点击时选中的那项 |
| S7 | 旋转手柄可见 | 选中图案后 `patternEditTarget==='item'`，DOM 中 `.pattern-rot-hit` 可见；未选中图案时不显示 |
| S7b | 无 8 手柄 | `.pattern-sel-box` 内**不存在** `.handle` 元素（一期 8 手柄方案已废弃） |
| S8 | 旋转手柄可旋转 | 拖动旋转柄绕框中心转过 90° → 该项 `transform.rotation` 变化 90°（误差 ≤ 1°），其他项 `transform` 逐字段不变 |
| S8b | 旋转可撤销 | 一次旋转拖拽（down→up）只产生 1 条撤销记录；`Ctrl+Z` 一次即回到旋转前角度 |
| S8c | 柄随框转 + 不跳角 | 柄是 `.pattern-sel-box` 的子孙节点且框带 `rotate()`；`rotationFromDrag(30,45,45,false)===30`（按下不动角度不变） |
| S8d | 整体层不旋转 | `patternEditTarget==='group'` 时旋转柄隐藏，且 `patternGroupTransform.rotation` 不被画布操作改变 |
| S9 | 滚轮等比缩放 | 选中图案后画布滚轮放大 → 该项 `transform.scale` 增大，且 `x/y/rotation` 按锚点公式同步变化（保持鼠标下的点不动）；**不改变宽高比**（`transform` 无独立轴向字段） |
| S9b | 整体态滚轮 | 选中「图案层」后滚轮 → `patternGroupTransform.scale` 改变，各 item 的 `transform` 逐字段不变 |
| S10 | 缩略图节流 | N=20 时侧栏刷新一次，`capturePatternThumbnail` 实际调用次数 ≤ 3（首屏）+ 缓存命中其余；刷新耗时 P50 < 50ms |
| S11 | 导出可用 | 点「导出图片」不抛异常，产出 PNG 与预览 SSIM ≥ 0.98 |
| S12 | 无回归 | 58 个测试文件全绿 + 新增断言全绿 |

---

## 2. 总体架构

### 2.1 「编辑目标」单一真源

一期的核心概念已经存在，但只在一半的代码路径里被尊重。本期把它确立为**唯一判定入口**：

```
                    ┌──────────────────────────────┐
                    │ state.patternEditTarget      │
                    │   'group' | 'item'           │
                    └──────────────┬───────────────┘
                                   │  唯一读入口
                    ┌──────────────┴───────────────┐
                    │ editTargetTransform()        │  ← 本期新增（main.js）
                    │  group → patternGroupTransform│
                    │  item  → activePattern().transform │
                    └──────────────┬───────────────┘
        ┌───────────────┬──────────┴─────────┬──────────────────┐
        │               │                    │                  │
   画布拖拽          滚轮缩放           参数面板读写        虚线框手柄
   dragLayers      zoomLayersAt        ui.js 滑块        pattern-overlay
   （已用 layerTargets，（已用）        （本期改）        （本期新增）
     本期保持）
```

**决策 D1**：新增 `editTargetTransform()` 作为「当前编辑目标的可写变换对象」唯一获取入口；`layerTargets()` 保留（它是「当前模式可操作对象**列表**」，语义不同——整体层要同时动图案组+底板）。

**理由**：一期出现 GAP-1/GAP-2 的根因就是「同一个语义（当前在编辑谁）在 4 个地方各写了一遍判断」。收口到一个函数后，新增消费方不需要再复写条件。

### 2.2 关键设计决策

| 决策 | 选择 | 理由 |
| --- | --- | --- |
| D1 变换对象获取 | 新增 `editTargetTransform()`；面板/手柄/回显都调它 | 消除四处重复判断，防止再次漂移 |
| D2 点选语义 | `onCanvasPick` 命中图案 → 设 `activePatternId` **且** `patternEditTarget='item'`；未命中 → `'group'` | 与「点图案·N 卡」一致；用户点谁就想改谁 |
| D3 空白点击 | `patternEditTarget='group'`，`activePatternId` 置 `null` | 「没选中具体谁」= 操作整体，与图层栈「图案层卡」语义对齐（见 Q2） |
| D4 区域选中门控 | `onCanvasPick` 仅当「区域」子页签为激活态（`state.regionPickMode===true`）才执行 `pickRegion/selectRegion` | 一期 Q3 拍板如此；现状是无条件执行 |
| D5 悬浮 | `onHover` 不再写 `activePatternId`；只在该项是 active 时更新区域 hover | 悬浮是「预览态」，不应改变持久选择 |
| D6 旋转柄 | 复用文本层 `.h-rot` 视觉 + `textGesture.rotationFromDrag` 数学；柄**挂在框内随框转**；**不做 8 手柄** | 用户 2026-11-30 拍板：效果与文本层完全一致 |
| D7 缩放载体 | 滚轮（既有 `zoomLayersAt`，等比、鼠标位置为锚点） | 既有能力已满足「按原比例缩放」，无需新增手柄 |
| D8 旋转写回 | **仅单项**写 `item.transform.rotation`；整体态拒绝写 rotation | Q6b：整体层不做整体旋转；整体角仍可经参数面板调整 |
| D9 缩略图缓存 | 按 `(itemId, svgSig, scale)` 作缓存键；命中直接返回 dataURL；`requestIdleCallback` 分批生成 | 一期 04 册第 5 章要求 300ms 节流；纯缓存可让重复刷新零成本 |
| D10 导出守卫 | 无可见图案判定改 `patternItems.some(p => p.visible !== false)` | 原先调未定义的 `ap()` |

---

## 3. 数据契约

### 3.1 新增/变更字段

```ts
interface State {
  /**
   * 图案层编辑目标。
   * 'group' = 作用对象是 patternGroupTransform（整体：所有图案一起动）
   * 'item'  = 作用对象是 activePattern().transform（单项）
   */
  patternEditTarget: 'group' | 'item';   // 默认 'group'（一期已存在，语义不变）

  /**
   * 区域拾取模式（本期新增）。
   * true 时左键点画布走「选区域」；false 时左键只选图案。
   * 由「参数与素材 → 图案层 → 区域填色」子页签切换时置位。
   */
  regionPickMode: boolean;              // 默认 false
}

interface PatternTransform {
  x: number;        // px@2048，范围 -2048..2048
  y: number;        // px@2048，范围 -2048..2048
  scale: number;    // 倍率，范围 0.2..4
  rotation: number; // 度，范围 -180..180
}
```

### 3.2 约束表

| 字段 | 约束 | 校验失败处理 |
| --- | --- | --- |
| `patternEditTarget` | ∈ `{'group','item'}` | 非法值 → `'group'` |
| `patternEditTarget === 'item'` | 必须 `activePatternId` 命中存在项 | 悬空 → 回退 `'group'` |
| `regionPickMode` | boolean | 非法 → `false` |
| `transform.x/y` | −2048..2048 | clamp（沿用 `setPatternTransform`） |
| `transform.scale` | 0.2..4 | clamp |
| `transform.rotation` | −180..180 | 归一化到该区间 |

### 3.3 `editTargetTransform()` 契约（本期唯一新增 API）

```ts
/**
 * 返回「当前编辑目标」的可写变换对象（引用，直接改即生效）。
 * 调用方不得缓存返回值（布局切换后可能指向另一个对象）。
 */
function editTargetTransform(): PatternTransform;
// 实现：
//   if (state.patternEditTarget === 'item') {
//     const ap = activePattern();
//     if (ap) return ap.transform;
//   }
//   return state.patternGroupTransform;
```

**不变量**：任意时刻 `editTargetTransform()` 返回的对象必非 null。

---

## 4. 逐项落地

### 4.0 P0 阻断修复：导出调用未定义函数（已完成）

- **目标**：导出不再抛异常。
- **根因**：`js/exporter.js:306` 调用 `ap()`，而该文件从未定义 `ap`。
- **改动**：
  ```js
  // 改前
  if (!ap() && !state.base.enabled && ...)
  // 改后
  const hasVisiblePattern = (state.patternItems || []).some(p => p && p.visible !== false);
  if (!hasVisiblePattern && !state.base.enabled && ...)
  ```
- **验收**：S11。
- **状态**：✅ 本轮已修复并 `node --check` 通过。

---

### 4.1 P1-1 参数面板读侧收口（G1）

- **目标**：滑块初值与回显跟随 `patternEditTarget`。
- **根因**：
  - `js/ui.js:2225-2229` 建滑块时 `const ap = activePattern(); const pt = ap ? ap.transform : {...}` —— 硬编码单项。
  - `js/ui.js:336-343` `updateTransforms()` 同样硬编码 `activePattern().transform`。
  - 而写侧 `js/main.js:2386-2398` 已按 `patternEditTarget` 分流。
- **改动**：
  1. `js/ui.js` 初始化：改为 `const pt = handlers.getEditTargetTransform();`
  2. `js/ui.js` `updateTransforms()`：同上，读同一个函数。
  3. `js/ui.js` 在滑块区加一行状态提示：`作用于：图案层整体` / `作用于：图案·2`（`<span class="edit-target-hint">`），随 `updateTransforms()` 更新。
  4. `js/main.js` 新增 `getEditTargetTransform()` 挂到 `handlers`（只读别名，返回 `editTargetTransform()`）。
- **失败/降级**：`activePattern()` 为 null 且 target 为 `'item'` → 返回 `patternGroupTransform`（按 3.2 约束回退）。
- **验收**：S1、S2。

---

### 4.2 P1-2 画布点选切换编辑目标（G2）

- **目标**：点画布上的图案 → 进入该项的单项编辑。
- **根因**：`js/main.js:3000-3009` `onCanvasPick` 只写 `state.activePatternId = hit.id`，未写 `patternEditTarget`。
- **改动**：
  ```js
  onCanvasPick(p) {
    const hit = topPatternAt(p.clientX, p.clientY);
    if (hit) {
      state.activePatternId = hit.id;
      state.patternEditTarget = 'item';       // ★ 新增
    } else {
      state.patternEditTarget = 'group';      // ★ 新增：空白 = 操作整体
      state.activePatternId = null;
    }
    ...
  }
  ```
  改完需 `NS.ui.updateLayerStack()` + `NS.ui.updateTransforms()` 让侧栏高亮与面板同步。
- **失败/降级**：无命中时不改变 `activePatternId` 也可以接受，但**必须**把 `patternEditTarget` 置回 `'group'`，否则会出现「无选中却在单项模式」的悬空态。
- **验收**：S3、S4。

---

### 4.3 P1-3 区域选中门控（G3）

- **目标**：左键只选图案；区域选中仅在区域拾取模式生效。
- **根因**：`js/main.js:3005-3008` 无条件执行 `pickRegion` + `selectRegion` + toast。
- **改动**：
  1. `defaultState()` 增 `regionPickMode: false`。
  2. `onCanvasPick` 中区域分支加门控：
     ```js
     if (state.regionPickMode) {
       const id = pickRegion(p.clientX, p.clientY);
       selectRegion(id, p.shiftKey);
       NS.ui.toast(...);          // 提示只在区域模式出现
     }
     ```
  3. `js/ui.js` 子页签切换（`shapeTabs` 点击，`ui.js:2246-2254`）：切到 `fill` 页签时 `handlers.onParam('regionPickMode', true)`，切回 `compose` 时置 `false`。
- **失败/降级**：`regionPickMode` 为 true 但当前图案无 `regionGraph` → `pickRegion` 返回 0，不弹错误，静默清空。
- **验收**：S5。

---

### 4.4 P1-4 悬浮不劫持（G5）

- **目标**：悬停不改变选中。
- **根因**：`js/main.js:3012-3018` 里 `if (hit && state.activePatternId !== hit.id) { state.activePatternId = hit.id; }`。
- **改动**：删除该行；hover 只对**当前 active** 的图案做区域高亮：
  ```js
  onHover(clientX, clientY) {
    if (!state.regionPickMode) return;          // 非区域模式不查区域
    const ap = activePattern();
    if (!ap) return;
    const id = pickRegion(clientX, clientY);
    if (ap.selection.hover !== id) { ap.selection.hover = id; sync(); }
  }
  ```
- **验收**：S6。

---

### 4.5 P2 旋转手柄（G4）

- **目标**：选中图案后，虚线框上出现旋转手柄，**效果与文本层完全一致**（柄随框转、增量不跳角）；不引入 8 手柄；整体层不旋转。
- **拍板（2026-11-30 Q6 / Q6b）**：
  - 缩放 = **滚轮**（等比），不做 8 手柄；
  - 旋转 = **旋转柄**，行为照抄文本层：**柄挂在框内随框一起转**；
  - **不跳角**（增量旋转）；**整体层不做整体旋转**。
- **根因**：
  1. 旋转柄现用 `top:-14px` 的 12px 小白圆（`pattern-overlay.js:22-25`、`style.css:281`），视觉与文本层 `.h-rot`（20px 蓝底 ↻ + 连接线 + 中心十字）不一致。
  2. 旋转用指针**绝对角** `atan2(dy,dx)+90`（`:71-76`）→ **按下即跳角**。
  3. `onSetPatternTransform` 无 `withHistory` → 旋转**不可撤销**。
- **改动**：

  **A. `js/pattern-overlay.js`（复用文本层旋转数学）**
  1. 柄保持为 `box` 的**子元素**（因此天然随 `box` 的 `transform: rotate()` 一起转）。
  2. 旋转改用文本层已验证的纯函数：
     ```js
     // down：记录起点角与初始角
     const a0 = Math.atan2(downY - cy, downX - cx) * 180 / Math.PI;
     const r0 = ap.transform.rotation || 0;
     // move：增量旋转（含 15° 吸附）
     const a1 = Math.atan2(nowY - cy, nowX - cx) * 180 / Math.PI;
     const deg = NS.textGesture.rotationFromDrag(r0, a0, a1, ev.shiftKey);
     handlers.onSetPatternTransform(activeId, { rotation: deg }, { merge: true });
     ```
     兜底：`NS.textGesture` 缺失时用 `normalizeDeg(r0 + normalizeDeg(a1 - a0))`。
  3. 新增 `.pattern-rot-line`（连接线）与 `.pattern-rot-center`（中心十字），结构照抄文本层。
  4. 显示门控：仅 `patternEditTarget === 'item'` 且有 active 图案时显示；整体态隐藏。

  **B. `js/main.js`（整体态拒绝旋转 + 撤销）**
  1. `onSetPatternTransform` 的 `rotation` 分支：`patternEditTarget === 'item'` 才写 `p.transform.rotation`；**整体态直接不写**（Q6b：整体层不旋转）。
  2. 包 `withHistory('图案旋转', () => {...}, { merge: true })`，一次拖拽合并为 1 条。

  **C. `css/style.css`**
  - 新增 `.pattern-rot-hit` / `.pattern-rot-line` / `.pattern-rot-center`，尺寸与颜色照抄 `.box-hit .h-rot`（`style.css:304-329`）；旧 `.pattern-rot-grip` 可删。

- **失败/降级**：`getViewMetrics()` 为 null 时不显示柄；`activePattern()` 为 null 时柄隐藏，不报错。
- **验收**：S7、S7b、S8、S8b、S8c。

> **已废弃**：一期 Q4 的「8 手柄」方案；以及 v1.1 的「柄独立定位（不随框转）」方案 —— 用户要求与文本层一致，即**柄随框转**。

> **实现细节见 [`03-overlay-handles.md`](03-overlay-handles.md) v1.2。**

---

### 4.6 P3 缩略图缓存与节流（G6）

- **目标**：侧栏刷新不再 N 次同步渲染。
- **根因**：`js/layer-stack.js:387` 每次 `renderNow()` 都同步调 `capturePatternThumbnail`；后者（`renderer.js:691-706`）内部强渲染 + `toDataURL`。
- **改动**（`js/layer-stack.js`）：
  1. 新增 `patternThumbCache = new Map()`，键 = `item.id + '|' + item.svgSig + '|' + JSON.stringify(item.transform)`（含 transform，保证移动后缩略图更新；如需更省可只用 id+sig+scale）。
  2. `makePatternItemCard` 先查缓存：命中 → 直接用 dataURL，不调渲染；未命中 → 显示占位（棋盘格），并 `setTimeout(…, 0)` 延后生成。
  3. 延后生成用队列：每次最多生成 1 张，`requestIdleCallback`（不可用时退 `setTimeout 50`）驱动。
  4. `invalidatePatternThumbs()`：在 `onRemovePattern`、`addPattern`、`onSetPatternTransform` 后清对应键。
- **失败/降级**：`capturePatternThumbnail` 返回 null → 显示占位块，不报错。
- **验收**：S10。

---

### 4.7 P3 「＋ 导入图案」入口（G6 附带，可裁）

- **目标**：图案栈内可直接追加图案。
- **根因**：`js/layer-stack.js:375-419` 与图案层卡都没有该按钮（一期 04 册第 2 节要求）。
- **改动**：图案层卡（`makeCard` 的 `kind==='pattern'` 分支）右侧加 `＋` 按钮，点击触发既有导入入口（与顶部「导入素材」同一条 `handlers.onFile` 打开文件选择）。
- **验收**：点击后出现文件选择框，选中 SVG 后 `patternItems.length + 1`。

---

## 5. 测试矩阵

| 类型 | 覆盖 | 工具/命令 | 通过标准 | 频率 |
| --- | --- | --- | --- | --- |
| 契约单测 | `editTargetTransform()` 分流、默认值、悬空回退 | `node test-pattern-edit-target.cjs`（新增） | 6 条断言全绿 | 每次改 |
| 交互单测 | `onCanvasPick` 设 target、空白回 group、区域门控、hover 不改 id | 同上 | 8 条断言全绿 | 每次改 |
| 旋转单测 | 无 `.handle`；柄随框转；`rotationFromDrag` 增量/吸附；整体态拒绝旋转 | 同上 | H1–H9 全绿 | 每次改 |
| 导出回归 | 无 `ap()` 残留；无图案时正确取消 | `node test-export-config.cjs` + 新增断言 | 断言全绿 | 每次改 |
| 全量回归 | 58 文件 | `Get-ChildItem test-*.cjs \| % { node $_ }` | 0 失败 | 每次改 |
| 手测 | S1–S10 演示脚本 | 浏览器 | 逐条肉眼确认 | 交付前 |

---

## 6. 性能预算

| 场景 | P50 | P95 | 测量点 | 判定规则 |
| --- | --- | --- | --- | --- |
| 侧栏刷新（N=20，缩略图全缓存） | < 50ms | < 120ms | `renderNow()` 前后 `performance.now()` | 超 1.2 倍判定失败 |
| 首次缩略图生成（N=20，空闲队列） | 每张 < 60ms | 每张 < 150ms | `capturePatternThumbnail` 内部计时 | 不阻塞主线程超过 1 帧 |
| 旋转拖拽（单次 pointermove） | < 2ms | < 6ms | 旋转 handler 计时 | 超 16ms 视为掉帧 |
| 面板滑块拖动 | < 4ms | < 8ms | `updateTransforms` 计时 | 同上 |

---

## 7. 风险登记册

| 编号 | 风险 | P | I | 分数 | 触发信号 | 缓解 | 兜底 | Owner |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| R1 | 点选自动切单项，用户想整体操作时误判 | 中 | 中 | 6 | 用户反馈「动了一个结果全动了/只动了一个」 | 面板显式显示「作用于：…」；空白点击回整体 | 保留「图案层」卡一键回整体 | 交互 |
| R2 | 旋转仍跳角或柄与文本层不一致 | 中 | 中 | 6 | 按下瞬间图案跳转 / 柄外观与文本层不同 | 直接复用 `textGesture.rotationFromDrag` + 文本层 CSS，代码级一致 | 内置增量算法兜底 | 交互 |
| R3 | 缩略图缓存键含 transform 导致频繁失效 | 中 | 低 | 3 | 拖动后缩略图闪烁 | 缓存键只取 `id+sig+scale`（位移不影响缩略图外观） | 退化为仅在 `sig` 变化时失效 | 交互 |
| R4 | 区域拾取模式门控后，老用户找不到选区域入口 | 中 | 中 | 6 | 反馈「选不中区域了」 | 子页签切换自动置位 + 帮助文案更新 | 保留 Shift+左键临时选区域 | 交互 |
| R5 | 修复 `ap()` 时误改导出语义 | 低 | 高 | 3 | 有图案却提示「无图案可导出」 | 判定用 `visible !== false`，与渲染一致 | 补导出单测 | 渲染 |

> 分数 ≥ 6（R1/R2/R4）在阶段门复核。

---

## 8. DoD 与阶段门

**通用 DoD**：每条改动有对应断言；`node --check` 之外还要过 `test-pattern-edit-target.cjs`；无死代码（删掉被替换的旧判断）；文档同步（本期 + 一期 `05-修复与整体缩放.md` 的 Q1 结论）。

| 门 | 必须通过 | 阻断条件 | 签字 |
| --- | --- | --- | --- |
| G-P0 | S11（导出不抛错） | 导出仍报错 | 主控 |
| G-P1 | S1–S6 | 面板/画布/悬浮任一处仍不跟随编辑目标 | 主控 |
| G-P2 | S7/S7b/S8/S8b/S8c/S8d/S9/S9b | 旋转跳角、柄不随框转、或整体层仍可旋转 | 主控 |
| G-P3 | S10 | 缩略图仍逐帧重渲 | 主控 |
| G-P4 | S12 + 第 5 章全绿 | 任一回归 | 主控+QA |

---

## 9. 演示脚本

| 时间 | 动作 | 预期 | 失败兜底 |
| --- | --- | --- | --- |
| 0:00 | 打开页面，导入 3 个素材 | 画布出现 3 图案，侧栏 3 张缩略图 | 查 `patternItems.length` |
| 0:30 | 点「图案层」卡 | 面板提示「作用于：图案层整体」，滑块为 0/0/1/0 | 查 `patternEditTarget` |
| 1:00 | 拖 `缩放` 滑块到 1.5 | 三个图案一起放大且相对位置不变 | 查 `patternGroupTransform.scale` |
| 1:30 | 点画布上的图案 B | 面板提示变「作用于：图案·2」，滑块显示 B 的值 | 查 `patternEditTarget==='item'` |
| 2:00 | 选中 B 后滚轮缩放 | 只有 B 等比缩放，其余不动 | 查 B 与其他项 transform |
| 2:30 | 拖 B 框上的旋转柄转 90° | 只有 B 旋转，虚线框跟着转、旋转柄始终在框的「上方」（跟着转） | 查 B.rotation 与其他项 |
| 2:45 | 按 Ctrl+Z | B 角度回到旋转前，只回退一步 | 查 history 长度 |
| 3:00 | 鼠标划过 A、C，再回到 B | 选中始终是 B | 查 `activePatternId` |
| 3:30 | 点空白处 | 面板回到「作用于：图案层整体」 | 查 `patternEditTarget` |
| 4:00 | 点「导出图片」 | 正常出图，不报错 | 查 console |

---

## 10. 交付物清单

| 交付物 | 计划路径 | Owner | 验收 |
| --- | --- | --- | --- |
| 变换对象收口 | `js/main.js`（`editTargetTransform` + `getEditTargetTransform` handler） | 模型 | S1/S2 |
| 画布点选 | `js/main.js`（`onCanvasPick`） | 模型 | S3/S4 |
| 区域门控 | `js/main.js` + `js/ui.js`（子页签 → `regionPickMode`） | 交互 | S5 |
| 悬浮修复 | `js/main.js`（`onHover`） | 交互 | S6 |
| 旋转手柄 | `js/pattern-overlay.js` + `js/main.js` + `css/style.css` | 交互 | S7–S9b |
| 缩略图缓存 | `js/layer-stack.js` | 交互 | S10 |
| 导出修复 | `js/exporter.js` | 渲染 | S11 |
| 测试 | `test-pattern-edit-target.cjs`（新增） | QA | 第 5 章 |

---

## 附：待确认

| # | 事项 | 默认处理 |
| --- | --- | --- |
| Q1 | 参数面板是否新增「图案层整体」独立滑块组（与原单项滑块并列） | **不做**：沿用同一组滑块 + 「作用于」状态提示（改动小、认知成本低）。若后续要并列，另开一册 |
| Q2 | 空白点击后 `activePatternId` 是置 `null` 还是保持不变 | **置 null**：与「无具体选中 = 操作整体」一致；侧栏高亮随之消失 |
| Q3 | 是否需要非等比缩放（拉扁图案） | **不做**：需给 `transform` 增 `scaleX/scaleY`，属契约变更 |
| Q4 | 缩略图缓存键是否含位移 | **不含**：位移不改变缩略图外观，含位移会导致拖动时频繁失效 |
| Q5 | 旋转是否也需要历史合并（一次拖拽 = 1 条撤销） | **需要**：与画布拖拽一致 |
| **Q6** | **【已拍板 2026-11-30】虚线框是否给 8 手柄** | **不给**。缩放改用滚轮（等比），只保留旋转手柄 |
| **Q6b** | **【已拍板 2026-11-30】旋转效果与文本层一致？** | **是**：柄跟着框一起转、不跳角；**整体层不做整体旋转**（整体态隐藏柄） |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-30 | 初稿：基于一期文档与代码交叉审计，确定 7 个目标、5 个阶段门；修复导出 `ap()` 阻断缺陷 |
| v1.1 | 2026-11-30 | Q6 拍板：**废弃 8 手柄**，缩放改滚轮等比；G4 改为「旋转手柄」，S7–S9 重写，D6–D8 更新 |
| v1.2 | 2026-11-30 | **Q6b 拍板**：旋转与文本层完全一致（柄随框转、不跳角、Shift 15° 吸附）；**整体层不做整体旋转**；4.5 改为复用 `textGesture.rotationFromDrag`；新增 S8c/S8d，D6/D8/Q6b/R2 更新 |
