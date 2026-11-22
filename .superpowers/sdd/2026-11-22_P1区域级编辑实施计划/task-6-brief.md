# Task 6 brief — 2D 点选 + 悬浮（区域拾取）

P1 第 6 个任务：实现「点击选中区域 + 悬浮高亮 + Shift 多选」。复用现有 screenToSdfUv → badgeToLayerUv → uvTransform 坐标链（与 onFillPick 完全同构）。

## 1. js/renderer.js
- pointerup：把现有 `if (fillMode && p && !p.moved && onPick && e.button === 0)` 的 `fillMode &&` 去掉，改为任何模式下干净点击都触发 onPick，并把 shiftKey 带进载荷：
```js
if (p && !p.moved && onPick && e.button === 0) {
  onPick({ clientX: e.clientX, clientY: e.clientY, shiftKey: e.shiftKey });
}
```
- 新增悬浮回调：模块级 `let onHover = null;`；pointermove 里在 drag 处理后加 `if (!drag && onHover) onHover(e.clientX, e.clientY);`；导出对象加 `set onHover(fn) { onHover = fn; }`。

## 2. js/main.js
新增 helper（放在 onFillPick 附近，复用 sdfToShapeUv）：
```js
function pickRegion(clientX, clientY) {
  const uv = NS.renderer.screenToSdfUv(clientX, clientY); if (!uv) return 0;
  const suv = sdfToShapeUv(uv);
  const rg = state.regionGraph; if (!rg) return 0;
  const tr = NS.regionFill.uvTransform(state.sdf, rg);
  return NS.regionize.regionAt(rg,
    suv[0] * tr.scale[0] + tr.offset[0],
    suv[1] * tr.scale[1] + tr.offset[1]);
}
```

选中逻辑：
```js
function selectRegion(id, additive) {
  if (additive) {
    if (state.selection.ids.has(id)) state.selection.ids.delete(id);
    else if (id) state.selection.ids.add(id);
  } else {
    state.selection.ids = new Set(id ? [id] : []);
  }
  sync();
}
```

新增 handlers（并更新现有 onPick 接线，把「填色」与「选择」分流）：
```js
onCanvasPick(p) {
  if (state.fill.tool !== 'off') { onFillPick(p); return; }   // 填色模式：走原 onFillPick
  const id = pickRegion(p.clientX, p.clientY);
  selectRegion(id, p.shiftKey);
  NS.ui.toast(id ? ('已选中区域 ' + (state.regionGraph.regions[id - 1].name || id)) : '已清空选择', 'ok');
},
onHover(clientX, clientY) {
  const id = pickRegion(clientX, clientY);
  if (state.selection.hover !== id) { state.selection.hover = id; sync(); }
},
```
在初始化处把 `NS.renderer.onPick` 指向 `handlers.onCanvasPick`（若现在指向 onFillPick，则改）；并 `NS.renderer.onHover = handlers.onHover;`。

## 交互规则（确认）
- 填色工具开着（K）→ 点击 = 填色（不变）。
- 填色工具关（V/默认）→ 点击 = 选中区域；点空白清空；Shift 点击 = 多选加/减。
- 悬浮实时高亮（uHoverId），选中描边（uSelectedId）已在 T4 就绪。
- 移除图案/换图时 selection 已清空（T2 已做）。

## 验证
- `node --check js/main.js js/renderer.js` 通过。
- 浏览器：导入彩色 SVG → 点封面只选封面（右栏后续 T7 才显示区域卡，本任务先看 toast + 选中描边）、Shift 多选、点空白清空、悬浮有描边、K 进填色仍能填色。

## 约束
- 不派 subagent；不改 EDT/SDF；不改填色既有行为。

## 报告契约
完整报告写 C:\Users\mumuxi\Desktop\徽章生成器-伪3D\.superpowers\sdd\2026-11-22_P1区域级编辑实施计划\task-6-report.md；返回只含：状态、提交 hash、node --check 结果、疑虑。
