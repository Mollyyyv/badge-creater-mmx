# P0 ~ P3 任务卡（可直接开工）

> 使用方式：按卡片顺序执行；每张卡是一个可独立评审的交付物。
> 每张卡完成后：跑本卡「测试」命令 → 回填 `实施状态.md` → 交给 ARCH/QA 过门。
> 约定：`【事实】` 已由源码证实；`【决策】` 已拍板；`【建议】` 可推翻。

---

## P0-1 左栏两页签等宽

**目标**：`#tab-layers` 与 `#tab-params` 视觉各占一半，误差 ≤ 1px。

**根因**：`css/style.css:80-84` 的 `.side-tabbar` 是 flex，`.side-tab`（85-89）无伸缩权重，宽度由文字与内边距决定；`.side-collapse`（92-97）再用 `margin-left:auto` 占位。

**改动文件**：

| 文件 | 改动 |
| --- | --- |
| `css/style.css` | `.side-tabbar` 改 grid `1fr 1fr 28px`；`.side-tab` 居中 + 胶囊态；`.side-collapse` 去掉 `margin-left:auto` |

**步骤**：

1. 将 `.side-tabbar` 替换为：

   ```css
   .side-tabbar {
     flex: none; display: grid; grid-template-columns: 1fr 1fr 28px;
     gap: 4px; align-items: stretch; height: 44px; padding: 6px 8px;
     border-bottom: 1px solid var(--border); background: var(--panel);
   }
   ```

2. `.side-tab` 增加 `display:flex; align-items:center; justify-content:center; min-width:0; border:1px solid transparent; border-radius:8px; white-space:nowrap;`。
3. `.side-tab.active` 改为白底 + 1px 边框 + `inset 0 -2px 0 var(--accent)`。
4. `.side-collapse` 删除 `margin-left:auto`，改 `margin:0; align-self:center; justify-self:center;`。
5. 在 1440/1280/1024 三档窗口截图确认无换行、无横向滚动。

**验收**：

- [ ] `|rect(#tab-layers).width − rect(#tab-params).width| ≤ 1`（三档窗口）
- [ ] 选中态白底胶囊清晰可辨
- [ ] `Alt+1/Alt+2` 切换仍有效
- [ ] 折叠/展开按钮位置正常（24px 折叠条）

**测试**：`node scripts/ui-smoke.mjs`（追加等宽断言）；手工截图。

**风险**：低。若 grid 在旧 Edge 不支持，回退 `flex:1 1 0`（Modern Edge 无此问题）。

**预估**：0.25 人日。

---

## P0-2 图层卡图标化 + 移除工具栏复制/删除

**目标**：文本卡上有「参数 / 复制 / 删除 / 显隐 / 锁定」；底板/图案卡有「清空 / 显隐」；工具栏只剩「＋ 文本层」「＋ 文本框」。

**根因**：工具栏按钮在 `index.html:845-846`；卡片动作只有参数/显隐/锁定（`js/layer-stack.js:136-184`）；复制/删除依赖 `state.textSelection`（`js/layer-stack.js:287-296`）。

**改动文件**：

| 文件 | 改动 |
| --- | --- |
| `index.html` | 删除 `#btn-layer-dup`、`#btn-layer-del`（845-846） |
| `js/layer-stack.js` | `makeCard` 增加 `.layer-actions` 容器与图标按钮；`init` 删除 dup/del 绑定 |
| `js/main.js` | 新增 `handlers.onDuplicateLayer(id)`（内部 `withHistory('复制文本层', () => duplicateTextLayer(id))`） |
| `css/style.css` | 缩略图 56→40；`.layer-actions`、`.layer-icon`、`.layer-copy`、`.layer-del` |
| `js/help.js` | 文案改为「点卡片上的参数」 |

**步骤**：

1. `index.html` 删除两个 `<button>`，工具栏保留两个「＋」。
2. `layer-stack.js` 在 `makeCard` 里构造动作区（顺序：参数、复制、删除、显隐、锁定）；文本层渲染复制，固定层渲染清空。
3. 每个图标按钮：`type="button"`、`title`、`aria-label`、`e.stopPropagation()`。
4. CSS：`.layer-actions { display:flex; gap:2px; flex:none; }`、`.layer-icon { width:22px;height:22px;... }`、参数胶囊 30×22。
5. 删除 `init` 中 `btn-layer-dup`/`btn-layer-del` 的监听（287-296）。
6. `help.js` 三处文案同步（29/43/85 行）。

**验收**：

- [ ] 文本卡 `.layer-actions button` 数量 = 5
- [ ] 图案/底板卡按钮 = 2（清空 + 显隐）
- [ ] `#btn-layer-dup`、`#btn-layer-del` 不存在
- [ ] 340px 栏内不换行、名称至少显示 8 个汉字
- [ ] 每个图标可 Tab 聚焦、有 focus 环

**测试**：`node test-ui-shell.cjs`（新增断言）；`node scripts/ui-smoke.mjs`。

**风险**：中（340px 溢出）。若溢出，参数改回 28px 宽或名称允许 6 字截断。

**预估**：0.5 人日。

---

## P0-3 删除 `main.js` 重复函数定义（止血）

**目标**：`ensureLayerParams` / `openLayerParams` / `closeLayerParams` 各只保留一份。

**根因**：`js/main.js:654-687` 与 `690-710` 两段完全重复；函数声明提升导致后者覆盖前者，任何只改一段的修改都会“看起来没生效”。

**改动文件**：`js/main.js`

**步骤**：

1. 对比 `main.js:654-670` 与 `690-705`：内容一致，保留后者（690-705）。
2. 对比 `closeLayerParams`：`672-675` 与 `707-710`，保留后者。
3. 删除 `654-687` 整段（含重复的 `ensureLayerParams: 678-681` 与 `684-687`）。
4. 在保留段上方加注释：`/* 参数浮窗唯一入口：ensureLayerParams / openLayerParams / closeLayerParams（勿重复定义） */`。
5. `node --check js/main.js` 语法校验。

**验收**：

- [ ] `grep -c "function openLayerParams" js/main.js` = 1
- [ ] 三函数各 1 处定义
- [ ] 点任意层「参数」仍能打开（浮窗/抽屉）
- [ ] 控制台无 `undefined is not a function`

**测试**：`node test-ui-shell.cjs` 增加「定义次数 = 1」断言；`node scripts/ui-smoke.mjs`。

**风险**：高（误删新版本）。删前用 `git diff` 确认两段等价。

**预估**：0.1 人日。

---

## P0-4 历史快照补 `base` 配置

**目标**：为「清空底板」提供 `Ctrl+Z` 可撤销能力。

**根因**：`captureHistorySnapshot()`（`js/main.js:1195-1212`）只存 textLayers/transform/fills/regions/vis，不含 `base.enabled/shape/...`；`restoreHistorySnapshot()` 对应不恢复。

**改动文件**：`js/main.js`、`test-history.cjs`

**步骤**：

1. `captureHistorySnapshot()` 增加：

   ```js
   base: {
     enabled: state.base.enabled, shape: state.base.shape,
     borderWidth: state.base.borderWidth,
     borderMaterial: state.base.borderMaterial,
     fillColor: [...state.base.fillColor],
   },
   ```

2. `restoreHistorySnapshot()` 在恢复 vis 后：

   ```js
   if (snap.base) {
     state.base.enabled = !!snap.base.enabled;
     state.base.shape = snap.base.shape || 'circle';
     state.base.borderWidth = Number.isFinite(snap.base.borderWidth) ? snap.base.borderWidth : 28;
     state.base.borderMaterial = snap.base.borderMaterial || 'gold';
     state.base.fillColor = Array.isArray(snap.base.fillColor) ? [...snap.base.fillColor] : [0.5, 0.38, 0.84];
     NS.ui.updateBase();
     scheduleRebuild({ skipShape: true });
   }
   ```

3. `test-history.cjs` 追加：修改 `base.enabled/shape` → 提交 → 撤销 → 断言恢复。

**验收**：

- [ ] 撤销后 `base.enabled` / `shape` 回到修改前
- [ ] `test-history.cjs` 全绿
- [ ] 旧快照（无 `base` 字段）恢复不报错（走 `if (snap.base)` 分支跳过）

**测试**：`node test-history.cjs`；`node test-base-sdf.cjs`。

**风险**：中（恢复后需重算底座 SDF）。`scheduleRebuild({skipShape:true})` 300ms 防抖，不阻塞撤销。

**预估**：0.25 人日。

---

## P0-5 固定层「清空」语义

**目标**：图案层清空 = 二次确认后移除图案（文本/底板保留）；底板层清空 = 关闭并复位，可撤销。

**根因**：`onClearSvg()`（`main.js:2252-2274`）会 `history.clear()`，且无确认；底板无清空入口。

**改动文件**：`js/main.js`、`js/ui.js`、`js/layer-stack.js`、`css/style.css`

**步骤**：

1. `ui.js` 新增 `confirm(opts)`：body 级 `#confirm-mask`，`role="alertdialog"`，返回 `Promise<boolean>`；Esc/取消 resolve(false)。
2. `main.js` 新增 `onClearPattern()`：复制 `onClearSvg` 逻辑但**不** `history.clear()`、**不**写历史（SVG 不在快照内），保留 `textLayers` 与 `base`，最后 `toast('已清空图案（需重新导入）','warn')`。
3. `main.js` 新增 `clearBase()`（见分册 01 §3.3），用 `withHistory('清空底板', ...)`。
4. `handlers.onClearLayer(id)` 分派：`pattern` → `await NS.ui.confirm(...)` 后 `onClearPattern()`；`base` → `clearBase()`。
5. `layer-stack.js` 的 🗑 按钮与右键菜单调用 `onClearLayer`。

**验收**：

- [ ] 点图案 🗑 弹确认；取消后 `state.svgText` 不为空、画面不变
- [ ] 确认后 `state.svgText === ''`、文本层仍在、`history.length` 未清零
- [ ] 点底板 🗑 后 `base.enabled === false`；`Ctrl+Z` 恢复
- [ ] 确认框 Esc/点遮罩 = 取消

**测试**：`node scripts/ui-smoke.mjs`；`node test-layer-entry.cjs`。

**风险**：高（图案丢失）。确认文案必须写明「需重新导入」。

**预估**：0.5 人日。

---

## P1-1 参数调试浮窗

**目标**：参数卡从右侧弹出、单层卡壳、全窗口可拖拽、位置记忆。

**根因**：`#layer-params-drawer` 在 `#pane-layers` 内且 `position:sticky`（`css/style.css:171-176`）；`lpd-head` 造成第二层壳（`index.html:854-860`）；`showLayerParams` 的 `scrollIntoView`（`ui.js:1517`）会滚动页面。

**改动文件**：`index.html`、`css/style.css`、`js/ui.js`

**步骤**：

1. 按分册 02 §2.1 替换 DOM（去 `lpd-head`，留 `#lpf-grip`、`#lpd-close`、`#layer-param-slot`）。
2. 按分册 02 §2.3 替换 CSS（fixed/宽 340/单壳/内部 `.sec` 归零）。
3. `initLayerParams()` 末尾 `document.body.appendChild(drawer)` + `initParamFloat()`。
4. `initParamFloat()`：读 `badge.paramFloat.v1` → `clampPos` → 应用；绑定 grip 与 summary 的 pointerdown；resize 夹紧；`savePosition` 300ms 防抖。
5. `showLayerParams()` 删除 `lpd-kind/name` 写入与 `scrollIntoView`；首次打开调用 `placeFloat(defaultPosition())`；切换层不重算位置。
6. `closeLayerParams()` 移除 `.params-open`，焦点还原。
7. 删除 `main.js:654-687` 重复块（若 P0-3 未做）。

**验收**：

- [ ] `drawer.parentElement === document.body`
- [ ] `getComputedStyle(drawer).position === 'fixed'`
- [ ] 内部首个 `details.sec` 的 `borderTopWidth === '0px'`
- [ ] 拖 (+120,+80) 后 left/top 变化 ≈ 120/80
- [ ] 刷新后位置差 ≤ 2px
- [ ] 拖到四角外仍保留 ≥56px 可抓
- [ ] summary 拖动不折叠、点击仍折叠
- [ ] 图案 4 卡只有一层外框

**测试**：`node test-layer-entry.cjs`（更新断言）；`node scripts/ui-smoke.mjs`（追加 fixed/portal/drag 断言）。

**风险**：高（事件与裁剪）。见总册 R01/R07。

**预估**：1 人日。

---

## P1-2 列表反转 + `moveIdTo` + 拖拽排序

**目标**：列表上层在前；拖拽改变 z 顺序且无 off-by-one。

**根因**：`layer-stack.js:251-256` 正序渲染；`bindDragTarget` 的 drop 直接把显示下标当数组下标（232-239）。

**改动文件**：`js/text-layers.js`、`js/layer-stack.js`、`test-text-box-preset.cjs`

**步骤**：

1. `text-layers.js` 实现并导出 `moveIdTo`（分册 01 §3.1），加入 `NS.textLayers`。
2. `renderNow()` 的 items 改为 `group → textLayers.slice().reverse() → pattern → base`。
3. `bindDragTarget` 的 drop 改为：

   ```js
   const ids = st.textLayers.map(l => l.id);
   const after = e.clientY >= rect.top + rect.height / 2;
   const next = NS.textLayers.moveIdTo(ids, dragId, item.id, !after);
   if (next.join() !== ids.join()) handlers.onMoveTextLayerTo(dragId, next.indexOf(dragId));
   ```

4. 拖拽时给 `document.body` 加 `.is-dragging-layer`，光标 `grabbing`。
5. 单测六条边界（分册 01 §3.1 表）。

**验收**：

- [ ] 3 层时显示顺序为 C/B/A（数组 [A,B,C]）
- [ ] 拖 A 到 C 上半区 → 数组 `[B,C,A]`，画布 A 在最上
- [ ] `Ctrl+Z` 一次恢复
- [ ] 固定层不显示插入线、不可作为目标
- [ ] 六条 `moveIdTo` 用例全绿

**测试**：`node test-text-box-preset.cjs`；`node scripts/ui-smoke.mjs`。

**风险**：高（排序错位）。必须用 id 计算，不得用显示下标。

**预估**：0.5 人日。

---

## P1-3 `Ctrl+C` 复制文本层

**目标**：文本模式下选中层，`Ctrl+C` 复制整层；输入框内不拦截。

**根因**：`initShortcuts`（`main.js:1619-1662`）只处理 `Ctrl+Z/Y/]/[`；复制仅 `Ctrl+Alt+D`（`ui.js:1432`）与工具栏。

**改动文件**：`js/main.js`

**步骤**：

1. 新增 `handlers.onCopySelectedLayer()`（分册 01 §3.2），返回 boolean。
2. `initShortcuts` 的 `(ctrl||meta) && !alt` 分支加：

   ```js
   if (k === 'c' && state.layerMode === 'text' && state.textSelection) {
     if (handlers.onCopySelectedLayer()) { e.preventDefault(); return; }
   }
   ```

3. 保持既有「target 为 INPUT/TEXTAREA/SELECT/contentEditable → return」在最前。
4. 上限 8 层时不 `preventDefault`，让浏览器复制行为不受影响。

**验收**：

- [ ] 画布/侧栏焦点下 `Ctrl+C` → 层数 +1、名称含「 副本」
- [ ] 文本框内 `Ctrl+C` → 文字复制，层数不变
- [ ] `Ctrl+Z` 一次撤销复制
- [ ] 8 层时 toast，不新增

**测试**：`node scripts/ui-smoke.mjs`（追加键盘断言）。

**风险**：中（抢输入框复制）。见总册 R04。

**预估**：0.25 人日。

---

## P1-4 `context-menu` 模块

**目标**：body 级单例菜单，支持二级菜单与键盘。

**改动文件**：`js/context-menu.js`（新）、`index.html`

**步骤**：

1. 实现 `open/close/isOpen`；节点 `#ctx-menu` 懒创建，`appendChild(document.body)`。
2. 渲染 `items`（分隔线/禁用/danger/submenu）。
3. 定位：`x+2,y+2`，越界翻转，边距 8px。
4. 子菜单：hover/→ 打开，←/离开 180ms 关闭，贴边翻转。
5. 关闭：外部 `pointerdown`、Esc、`scroll`（capture）、`resize`。
6. 键盘：↑↓/→/←/Enter/Esc。
7. `index.html` 在 `layer-stack.js` 之前引入。
8. CSS 约 45 行（z=55）。

**验收**：

- [ ] 四个角右键，菜单完整可见
- [ ] 子菜单可 hover 与键盘打开
- [ ] Esc 逐级关闭
- [ ] 点击外部关闭且不误触
- [ ] 焦点打开时进入菜单、关闭后还原

**测试**：`node test-ui-shell.cjs`（文件存在 + API 字符串）；`node scripts/ui-smoke.mjs`。

**风险**：中（定位/事件冒泡）。

**预估**：0.5 人日。

---

## P1-5 五种分布 + 双入口

**目标**：文本卡右键 / 画布右键均可新建五分布文本框。

**改动文件**：`js/text-layers.js`、`js/layer-stack.js`、`js/selection-overlay.js`、`js/main.js`

**步骤**：

1. `boxPresetForLayout(kind, opts)` 按分册 03 §3.2 实现并导出。
2. `layer-stack.js` 文本卡 `contextmenu` → 菜单（新建文本框 ▸ 五项 / 复制 / 重命名 / 删除）。
3. `selection-overlay.js`：
   - 框菜单加 5 个 `data-newbox` chip 与「复制框」；
   - `#canvas-wrap` 空白右键（仅文本模式）→ 同一菜单；
   - 用 `getViewMetrics` 换算光标 UV。
4. `main.js` 暴露 `handlers.onDuplicateBox(layerId, boxId)`。
5. 连续新建偏移 `+0.02 * boxes.length`。

**验收**：

- [ ] 两个入口都出现固定顺序 5 项
- [ ] 五种 kind 分别创建成功，字段与表一致
- [ ] 画布右键新框中心距光标 ≤ 24px
- [ ] 12 框上限 toast，无历史
- [ ] 新建后浮窗打开、输入框聚焦
- [ ] 无 SDF 重建（`textStats().bake` 只 +1）

**测试**：`node test-text-box-preset.cjs`；`node scripts/ui-smoke.mjs`。

**风险**：中（坐标换算）。见分册 03 §3.3。

**预估**：0.75 人日。

---

## P2-1 顶栏排版

**目标**：白字 13.5px/600，对比度 ≥ 4.5:1，1440 不换行。

**改动文件**：`css/style.css`、`js/ui.js`

**步骤**：

1. 加 `.topbar .btn` 覆盖（分册 04 §2.3）。
2. `#btn-export` 保留 `.primary`，字号 13.5/700。
3. `setExporting` 恢复文案「导出图片」，并禁用 `#btn-export-confirm`。
4. 窄屏媒体查询（<1200px）。

**验收**：

- [ ] 对比度脚本计算 ≥ 4.5:1（全部顶栏按钮）
- [ ] 字号 ≥ 13px
- [ ] 1440/1280/1024 不换行、不裁字
- [ ] 导出中/结束文案正确

**测试**：`node scripts/ui-smoke.mjs`（追加 `getComputedStyle` 断言）。

**预估**：0.25 人日。

---

## P2-2 导出弹层

**目标**：四项参数移入 `#export-pop`，点「导出图片」开弹层，确认后导出。

**改动文件**：`index.html`、`css/style.css`、`js/ui.js`

**步骤**：

1. 顶栏四个控件剪切到 body 末尾 `#export-pop`（保留 id）。
2. `#btn-export` 改为 toggle；新增 `#btn-export-confirm` 绑定 `handlers.onExport`。
3. 实现 `placePopover`、外部点击/Esc 关闭、resize 重新定位。
4. 格式联动（JPEG 白底禁用背景、PNG 禁用质量）。
5. 文件名预览 + `badge.export.v1` 持久化。
6. 导出开始关闭弹层，`setExporting` 同步禁用。

**验收**：

- [ ] 顶栏无 `#sel-export-*`
- [ ] 弹层四项可改，JPEG/PNG 联动正确
- [ ] 导出文件名与预览一致
- [ ] 刷新后参数保持
- [ ] 同参数导出 PNG 哈希不变

**测试**：`node test-export-config.cjs`；`node scripts/ui-smoke.mjs`。

**风险**：中（id 重复/事件双绑）。

**预估**：0.75 人日。

---

## P3-1 回归与收口

**目标**：测试矩阵全绿、像素哈希一致、演示脚本可复现。

**步骤**：

1. 跑全部 Node 测试：

   ```powershell
   node test-text-box-preset.cjs
   node test-ui-shell.cjs
   node test-layer-entry.cjs
   node test-history.cjs
   node test-base-sdf.cjs
   node test-stroke-sdf.cjs
   node test-text-bake.cjs
   node test-export-config.cjs
   ```

2. 浏览器冒烟（外部启动 Edge + CDP）：

   ```powershell
   pwsh scripts/ui-smoke.ps1
   ```

3. 像素回归：改造前后各导出 2048 PNG → `Get-FileHash -Algorithm SHA256` 对比；哈希不同时用 `server/node_modules/pngjs` 解码后逐像素比较（要求 maxAbsDiff = 0），并在证据中注明原因。
4. 按总册第 10 章演示脚本走一遍，截图存 `.screenshots/ui-refactor/`。
5. 回填 `实施状态.md` 与 `00-master.md` 变更记录。

**验收**：

- [ ] 全部命令退出码 0
- [ ] CDP 12+ 条断言 PASS，`Runtime.exceptionThrown = 0`
- [ ] 两张 PNG 哈希相同
- [ ] 演示脚本 10 分钟无卡点
- [ ] `help.js` 文案与最终交互一致

**预估**：1 人日。

---

## 依赖与并行

```
P0-3（去重）──┐
P0-4（历史）──┼──► P0-5（清空）
P0-1（页签）──┤
P0-2（图标）──┘
        │
        ├──► P1-2（排序）──► P1-3（Ctrl+C）
        │
        ├──► P1-1（浮窗）──► P1-5（右键新建，需浮窗聚焦）
        │
        └──► P1-4（菜单模块）──► P1-5
                                   │
P2-1（顶栏）──► P2-2（导出）────────┤
                                   ▼
                                P3-1（收口）
```

**可并行**：P0-1/P0-2/P0-3/P0-4 互不冲突（不同文件区段）；P1-1 与 P1-2 可并行（ui.js vs layer-stack.js/text-layers.js）；P2-1 与 P2-2 需串行（同一顶栏区段）。
**必须串行**：`index.html` 同一时间只允许一人修改；P1-5 依赖 P1-4 与 P1-1。

## P0 退出标准（逐条可验）

- [ ] 页签等宽（三档窗口）
- [ ] 图层卡 5 图标，工具栏无复制/删除
- [ ] `openLayerParams` 定义次数 = 1
- [ ] 历史快照含 `base` 且可撤销底板清空
- [ ] 图案清空有确认且不清历史；底板清空可撤销
- [ ] `node test-layer-entry.cjs`、`node test-history.cjs`、`node test-base-sdf.cjs` 全绿
