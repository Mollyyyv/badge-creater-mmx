# Task 8 brief — 区域撤销/重做 + 快捷键 + 快照持久化收尾

P1 第 8 个任务：区域编辑的撤销/重做（regionHistory 栈）+ Ctrl+Z/Ctrl+Shift+Z/Ctrl+Y 快捷键 + 区域面板撤销/重做按钮。快照持久化已在 T2/T5 完成（captureParams 序列化 regions、applySnapshotParams 恢复 + 重烘焙），本任务只补撤销/重做。

## 1. js/main.js
- defaultState 在 regionHistory 之后加 `regionRedo: []`。
- 新增 regionApply helper 与两个 handler（放在 applyRegionOp 附近）：
```js
function regionApply(entry, value) {
  const rg = state.regionGraph; if (!rg) return;
  const r = rg.regions[entry.regionId - 1]; if (!r) return;
  r[entry.field] = value;
  if (entry.field === 'colorOverride' || entry.field === 'material' || entry.field === 'visible') applyRegionTextures();
  sync();
  if (NS.ui.updateRegionInspector) NS.ui.updateRegionInspector();
}
onRegionUndo() {
  const e = state.regionHistory.pop(); if (!e) { NS.ui.toast('没有可撤销的区域编辑', 'warn'); return; }
  state.regionRedo.push(e);
  regionApply(e, e.prev);
},
onRegionRedo() {
  const e = state.regionRedo.pop(); if (!e) { NS.ui.toast('没有可重做的区域编辑', 'warn'); return; }
  state.regionHistory.push(e);
  regionApply(e, e.next);
},
```
- applyRegionOp 里，在 `state.regionHistory.push(...)` 之后加 `state.regionRedo = [];`（新编辑清空重做栈）。
- initShortcuts 里，在现有 `if (e.ctrlKey || e.metaKey || e.altKey) return;` **之前**加：
```js
  if ((e.ctrlKey || e.metaKey) && !e.altKey) {
    const k = String(e.key || '').toLowerCase();
    if (k === 'z') { e.preventDefault(); e.shiftKey ? handlers.onRegionRedo() : handlers.onRegionUndo(); return; }
    if (k === 'y') { e.preventDefault(); handlers.onRegionRedo(); return; }
  }
```
- handlers 暴露 onRegionUndo/onRegionRedo（供 ui 接线）。

## 2. index.html + js/ui.js（区域面板加撤销/重做按钮）
在区域检查器面板（T7 的 data-panel="region"）内加两个按钮 `#btn-region-undo`「撤销」、`#btn-region-redo`「重做」，ui.js init 里接线到 `handlers.onRegionUndo/onRegionRedo`。

## 验证
- `node --check js/main.js js/ui.js` 通过。
- 静态：undo 弹栈后 field 分支与 applyRegionOp 一致；Ctrl+Z 在 ctrlKey 早退之前被处理。

## 约束
- 不派 subagent；不改 EDT/SDF；撤销/重做只作用于区域编辑（不动全局参数撤销）。

## 报告契约
完整报告写 C:\Users\mumuxi\Desktop\徽章生成器-伪3D\.superpowers\sdd\2026-11-22_P1区域级编辑实施计划\task-8-report.md；返回只含：状态、提交 hash、node --check 结果、疑虑。
