# Task 6 评审 — 2D 点选 + 悬浮

## 结论 1：Spec 合规 — 不合规 ❌
全局约束「不改填色既有行为（填色工具开着时点击仍走 onFillPick）」在运行时被破坏：
`onCanvasPick` 里以裸标识符 `onFillPick(p)` 调用，而 `onFillPick` 只是 `handlers` 对象字面量的方法属性（main.js L936），作用域链中不存在同名绑定，填色点击会抛 `ReferenceError: onFillPick is not defined`，填色点击实际失效。该缺陷源自 brief 第 2 节的代码模板（brief 原文即写 `onFillPick(p)`），属 brief 级缺陷被逐字复刻。

## 结论 2：任务质量 — 不合格 ❌
核心分流存在 1 个 CRITICAL 运行时缺陷（F1）；其余三项核查（②hover 可达、③坐标链同构、④Set 增删与 sync）均正确，node --check 通过。根因在 brief 模板而非纯实现者失误，但交付物不可合并，需修正 `onFillPick` → `handlers.onFillPick`（并同步更正 brief 模板）后重验。

---

## Findings

**F1 · CRITICAL · 填色点击抛 ReferenceError（违反「不改填色既有行为」）**
main.js L987：`if (state.fill.tool !== 'off') { onFillPick(p); return; }`。
`onFillPick` 仅作为 handlers 对象字面量方法存在（L936），无同名的 function 声明 / var / let / const 绑定（grep 全文件仅 L936 定义、L987 调用两处）。
裸标识符在方法体内无法解析为兄弟方法属性 → 填色工具开着时每次点击命中该分支即抛 `ReferenceError: onFillPick is not defined`。
修复：`handlers.onFillPick(p)`（handlers 在调用时已初始化，可安全引用）。
注：此缺陷来自 brief 模板逐字复刻，brief 本身也写 `onFillPick(p)`，需连同 brief 一并更正。

**F2 · PASS · ① 分流结构本身正确（除 F1 裸引用外门控等价成立）**
renderer pointerup 去掉 `fillMode &&` 后，任何模式干净点击都回调 onPick 并带 shiftKey；boot 处 `onPick = handlers.onCanvasPick`；onCanvasPick 用 `fill.tool!=='off'` 分流。
等价性成立：`fillMode === (fill.tool!=='off')`（L875/L925 均 `setFillMode(state.fill.tool!=='off')`）。
`fillMode` 仍被 idleCursor（L115）与 setFillMode（L360-363）使用，非死代码。

**F3 · PASS · ② hover 非拖拽分支真正可达**
renderer.js pointermove：原 `if(!drag) return;` 改为 `if(!drag){ if(onHover) onHover(e.clientX,e.clientY); return; }`。
无按钮悬停时 drag===null → 触发 onHover；拖拽时 drag 非空 → 不触发。报告疑虑 #1 的改法正确、语义等价且已生效。

**F4 · PASS · ③ 坐标链与 onFillPick 同构，uvTransform 对象正确（用 regionGraph 非 region）**
pickRegion：`screenToSdfUv → sdfToShapeUv → regionFill.uvTransform(state.sdf, state.regionGraph) → regionize.regionAt(rg, …)`。
regionFill.region 与 regionize.regionGraph 均 RES=1024、pad=0.03、同一 `NS.sdf.fitTransform(vb,1024,1024,pad)`，`.fit/.res` 完全相同，故 `regionFill.uvTransform` 对二者输出一致；regionize 无 uvTransform 导出，借 regionFill.uvTransform 传 regionGraph 正确。regionize.regionAt 与 regionFill.regionAt 实现一致（floor·边界·ids 采样）。
与 onFillPick 同构，仅采样 id 图不同（区域编辑 regionGraph vs 填色 region），符合本任务语义；未错用 `region`。

**F5 · PASS · ④ selection.ids 的 Set 增删与 sync 正确**
selectRegion additive：`has(id)→delete` / `else if(id)→add`；非 additive：`new Set(id?[id]:[])` 覆盖；逐字匹配 brief，每分支后 `sync()`。
sync 经 shader.js L267-269 读 `state.selection` 写 uSelectedId/uHoverId，链路闭合。Shift+空白(id=0) 不增不删（no-op），与 brief 代码一致。

**F6 · ⚠️/LOW · 多选时选中描边消失（uSelectedId 仅单选）**
shader.js L268：`uSelectedId = (sel.ids.size===1) ? Array.from(sel.ids)[0] : 0`。
Shift 加选第二个区域后 uSelectedId=0，选中描边消失（仅单选描边）。属 T4 既有设计，非本任务 Set 逻辑问题；若验收要求多选描边，需 T7 按 id 集合另行处理。

**F7 · INFO/LOW · 悬浮未按 fillMode 门控**
onHover 无 fill 模式判断，填色工具开着时悬浮也会点亮 uHoverId 并 sync。报告疑虑 #2 已说明，逐字匹配 brief 的 onHover 原文；点击分流不受影响，仅填色模式下出现区域高亮（轻微 UX 噪声）。

**F8 · INFO · node --check 通过（已复跑）**
`node --check js/main.js js/renderer.js` → exit 0。语法合法，但无法捕获 F1 的运行时 ReferenceError。
