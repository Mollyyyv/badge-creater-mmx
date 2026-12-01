# P1 任务卡（可直接开工）

> P1 = 编辑目标主线收口。本文件把 `02-edit-target.md` 拆成 4 张可独立提交的任务卡。

## P1-1 `editTargetTransform()` 收口

**目标**：新增唯一判定入口，返回当前编辑目标的可写变换对象。

**根因**：同一判断在 4 处复制，其中 `ui.js` 两处无视 target。

**改动文件**：`js/main.js`

**步骤**：
1. 在 `activePattern()`（`main.js:111`）之后新增：
   ```js
   function editTargetTransform() {
     if (state.patternEditTarget === 'item') {
       const ap = activePattern();
       if (ap) return ap.transform;
     }
     return state.patternGroupTransform;
   }
   ```
2. handlers 增只读别名：`getEditTargetTransform() { return editTargetTransform(); },`

**验收**：E1 / E2 / E3（`02-edit-target.md` 第 7 章）。

---

## P1-2 参数面板读写跟随

**目标**：滑块初值与回显跟随编辑目标，并显示「作用于」提示。

**根因**：`ui.js:2225-2229` 与 `ui.js:336-343` 硬编码 `activePattern().transform`。

**改动文件**：`js/ui.js`、`index.html`、`css/style.css`

**步骤**：
1. `ui.js:2225-2229` 改：
   ```js
   const pt = (handlers.getEditTargetTransform && handlers.getEditTargetTransform())
     || { x: 0, y: 0, scale: 1, rotation: 0 };
   ```
2. `ui.js:338-343` 的 `updateTransforms()` 同理替换首两行，并追加提示更新：
   ```js
   const hint = document.getElementById('edit-target-hint');
   if (hint) {
     const ap = activePattern();
     hint.textContent = (state.patternEditTarget === 'item' && ap)
       ? '作用于：图案 · ' + (state.patternItems.indexOf(ap) + 1)
       : '作用于：图案层整体';
   }
   ```
3. `index.html` 在 `#shape-layer-sliders` 上方加 `<span id="edit-target-hint" class="edit-target-hint">作用于：图案层整体</span>`。
4. `css/style.css` 加 `.edit-target-hint { font-size: 12px; color: var(--muted); display:block; margin: 0 0 6px; }`。

**验收**：S1 / S2；E9 / E10。

---

## P1-3 画布点选语义 + 区域门控

**目标**：点图案 = 选中并进单项；点空白 = 回整体；左键不再误改区域。

**根因**：`main.js:3000-3009` 只设 `activePatternId`，且无条件执行区域拾取。

**改动文件**：`js/main.js`、`js/ui.js`

**步骤**：
1. `defaultState()`（`main.js:12`）增 `regionPickMode: false,`。
2. `onCanvasPick` 改为：
   ```js
   onCanvasPick(p) {
     const hit = topPatternAt(p.clientX, p.clientY);
     if (hit) {
       state.activePatternId = hit.id;
       state.patternEditTarget = 'item';
     } else {
       state.patternEditTarget = 'group';
       state.activePatternId = null;
     }
     NS.ui.updateLayerStack && NS.ui.updateLayerStack();
     NS.ui.updateTransforms && NS.ui.updateTransforms();
     const ap = activePattern();
     if (ap && ap.fill.tool !== 'off') { handlers.onFillPick(p); return; }
     if (!state.regionPickMode) return;          // ★ 区域门控
     const id = pickRegion(p.clientX, p.clientY);
     selectRegion(id, p.shiftKey);
     const rg = activePattern() && activePattern().regionGraph;
     NS.ui.toast(id ? ('已选中区域 ' + (rg && rg.regions[id - 1] && (rg.regions[id - 1].name || id))) : '已清空选择', 'ok');
   },
   ```
3. `applyParam` 增 case：
   ```js
   case 'regionPickMode':
     state.regionPickMode = !!value;
     break;
   ```
4. `ui.js` 子页签切换（`ui.js:2246-2254`）末尾加：
   ```js
   handlers.onParam('regionPickMode', which === 'fill');
   ```

**验收**：S3 / S4 / S5；E4 / E5 / E6 / E7。

---

## P1-4 悬浮不再劫持

**目标**：悬停不改变选中。

**根因**：`main.js:3012-3018` 中 `if (hit && state.activePatternId !== hit.id) state.activePatternId = hit.id;`。

**改动文件**：`js/main.js`

**步骤**：整段替换为：
```js
onHover(clientX, clientY) {
  if (!state.regionPickMode) return;
  const ap = activePattern();
  if (!ap) return;
  const id = pickRegion(clientX, clientY);
  if (ap.selection.hover !== id) { ap.selection.hover = id; sync(); }
},
```

**验收**：S6；E8。

---

## 依赖与并行

```
P1-1 (editTargetTransform) ──► P1-2 (面板读写)
                           └──► P1-3 (点选+门控)  ← 与 P1-2 可并行
P1-4 (悬浮) ─── 独立，随时可做
```

## P1 退出标准

- [ ] `editTargetTransform()` 存在且被面板两处调用（`grep getEditTargetTransform js/ui.js` 命中 2 次）。
- [ ] `onCanvasPick` 同时设置 `activePatternId` 与 `patternEditTarget`。
- [ ] `onCanvasPick` 的区域分支被 `state.regionPickMode` 门控。
- [ ] `onHover` 不再出现 `state.activePatternId =`。
- [ ] `node test-pattern-edit-target.cjs` 全绿（E1–E10）。
- [ ] 58 个既有测试文件仍全绿。

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-30 | 初稿 |
