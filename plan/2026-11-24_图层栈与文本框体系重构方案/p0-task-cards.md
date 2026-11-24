# P0 任务卡（可直接开工）

> 只列 P0：**数据/渲染骨架 → 侧栏/选框 → 撤销/导出**。每张卡可独立执行、独立验收。
> 预估合计 **17 人日**；依赖见文末。执行时先读 `00-master.md` §3 契约与 §9 阶段门。

## 总览

| # | 标题 | 依赖 | 预估 | 关键验收 |
| --- | --- | --- | --- | --- |
| P0-1 | 全局快照事务 + 区域栈并入 | — | 1.5d | 30 步往返一致；区域 `Ctrl+Z` |
| P0-2 | v3 契约、迁移、夹紧 | — | 1.5d | 旧 v2 迁移单框；未知字段保留 |
| P0-3 | `layoutInRect` 框内多行排版 | P0-2 | 1.5d | 30 字换行/对齐/自动缩 |
| P0-4 | 框级烘焙 + bbox 合成 | P0-2/3 | 2d | 3 框可见；单框重烘 ≤6ms |
| P0-5 | `uPass=3` GPU 预览 | P0-4 | 1.5d | 12 框 ≥50fps |
| P0-6 | 标签页侧栏 + 图层栈 | P0-2 | 3d | 进层隔离；切页 ≤100ms |
| P0-7 | 选框覆盖层 + 变换 | P0-4/6 | 3d | 误命中 0；缩放/旋转 |
| P0-8 | 属性面板 + 浮动条 | P0-7 | 1.5d | 改 5 项 ≤100ms |
| P0-9 | 上弯/下弯 + 导出 2048 + 验收 | P0-4/5/8 | 1.5d | 导出偏差 ≤1px；P95 达标 |

---

## P0-1 · 全局快照事务 + 区域栈并入

**目标**：任何写操作都能 `Ctrl+Z` 一步回退；区域撤销并入全局。

**根因**（【事实】）：`js/main.js:697` 只 push 区域字段；`:617` 的 `Ctrl+Z` 直接调区域撤销；`regionHistory/regionRedo` 是两套独立栈。

**文件**
- 新增：`js/history.js`、`test-history.cjs`
- 改：`js/main.js`（`captureHistorySnapshot/restoreHistorySnapshot`、`applyRegionOp`、`onRegionUndo/Redo`、快捷键）、`js/ui.js:1487`、`index.html`（撤销/重做按钮）

**步骤**
1. `history.js` 导出 `create({limit,maxBytes,capture,restore,equal})`，实现 `begin/commit/cancel/undo/redo/canUndo/canRedo`（总册 §2.2）。
2. `main.js` 实现 `captureHistorySnapshot()`：`textLayers` 用 `NS.textLayers.serialize` 深拷贝；含 pattern/base transform、fills、regions 元数据、vis、selectedBoxIds。
3. 实现 `restoreHistorySnapshot(snap)`：反序列化+夹紧 → 按 `boxShapeSig` 复用缓存（v3 未就绪时全量重烘）→ `compositeAtlas`（P0-4 未上线时用旧 `syncTextPass`）→ `applyRegionTextures` → `sync()` → 广播。
4. `applyRegionOp` 包 `begin/commit/cancel`；删掉 `regionHistory.push` 与 `regionApply` 回写逻辑。
5. `onRegionUndo/Redo` 改调全局；`Ctrl+Z`（`:617`）改 `history.undo()`；新增 `Ctrl+Shift+Z` 重做。
6. 区域按钮文案改「全局撤销（Ctrl+Z）」。
7. `test-history.cjs`：假 capture/restore 注入，测 30 步、合并、redo 清空、取消、超限淘汰。

**验收**
- `node test-history.cjs`：30 步往返 JSON 相等；第 31 步淘汰；redo 分支清空。
- 浏览器：拖框 → `Ctrl+Z` 一步回原；区域改色 → `Ctrl+Z` 同步回退。
- 200 次操作后堆增长 <30MB。

**提交**：`feat(history): global snapshot undo/redo, merge region stack`

---

## P0-2 · v3 契约、迁移、夹紧

**目标**：文本层从单 `content` 升级为 `boxes[]`，旧快照可读。

**根因**（【事实】）：`js/text-layers.js:19-51` 一层一条内容；`:216-224` 反序列化只补层级字段；无框概念。

**文件**
- 改：`js/text-layers.js`
- 测：`test-text-schema-v3.cjs`（新增）、`test-text-serialize.cjs`（回归）

**步骤**
1. `defaultTextBox(id)`：总册 §3.1 全字段 + 02 §2.1 默认值；`rect 0.4,0.44,0.2,0.12`。
2. `defaultLayer` 改 `_v:3` + `boxes:[defaultTextBox('b1')]`；保留旧字段（content/font/...）作为只读镜像；`applyTextOp` 写框后同步镜像 `boxes[0]` 到层字段。
3. `clampBox(b)`：按总册 §3.3 逐字段 clamp；`rect.w/h` 最小 `8/2048`；`content` 200 码点。
4. `migrateV2toV3(layer)`：按总册 §3.4 / 02 §2.3 生成单框；直排按码点估算宽高（不依赖 Canvas）；弧排 `w=h=2*arcRadius`；`legacy` 保存旧字段。
5. `deserialize` 串联 `migrateV1toV2 → migrateV2toV3 → clampLayer`；`_v===3` 幂等。
6. `boxShapeSig(box)`、`layerSig(layer)`、`atlasSig(layers)` 导出（供缓存/历史）。
7. `test-text-schema-v3.cjs`：默认值、迁移直排/弧排/贝塞尔、未知字段、夹紧边界、幂等。

**验收**
- `node test-text-schema-v3.cjs` ≥40 断言全过。
- `node test-text-serialize.cjs` 全过（旧 v2 断言仍绿）。
- 旧 v2 快照迁移后 `boxes.length===1`、`content` 不变、`_v===3`；再 `deserialize` 不重复迁移。

**提交**：`feat(text): v3 layer/box schema with v2 migration`

---

## P0-3 · `layoutInRect` 框内多行排版

**目标**：直排框内可换行、水平/垂直对齐、行距、框内 autoShrink。

**根因**（【事实】）：`js/text-layout.js:97-177` 只沿路径单行；`overflow:'wrap'` 退化为单行缩字号（`:113-125`）。

**文件**：改 `js/text-layout.js`；测 `test-text-layout-rect.cjs`（新增）

**步骤**
1. `wrapTokens(text, maxW, measure, fontSize, letterSpacing)`：按 02 §3.2 拆段/分词/贪心换行/硬断；返回 `lines:[{tokens,width}]`。
2. `layoutInRect(box, measure, res)`：换行 → autoShrink（最多 3 轮）→ `align/valign` → 输出 `glyphs[{ch,x,y,angle:0,scaleY:1,fontSize}]`（框局部 UV）。
3. `overflow`：`wrap` 多行、`shrink` 单行缩、`clip` 丢越界、`allow` 映射 `clip` + `overflowed=true`。
4. 保留 `layoutOnPath` 不动；`arc/bezier` 路径改为框局部（02 §3.3）。
5. 测试：3 段 30 字换行数；`center/middle` 首字坐标；autoShrink 后总高 ≤rect.h；单 token 超宽硬断；空内容返回空。

**验收**
- `node test-text-layout-rect.cjs` 全过。
- 1024 下 0.2×0.12 框、64px、30 个中文：行数 3–4，总高 ≤ 框高；`valign=top/middle/bottom` 首行 y 单调。
- 空内容/超长单词/全空格不崩。

**提交**：`feat(text): layoutInRect with wrap/align/valign/autoShrink`

---

## P0-4 · 框级烘焙 + bbox 合成

**目标**：每框一张位图；合成仍是一张 atlas；3 框可见且互不影响。

**根因**（【事实】）：`js/text-bake.js:116-166` 整层 1024² 重画；`:224-262` 逐层扫全图；`js/main.js:339-362` 以层为缓存单位。

**文件**
- 改：`js/text-bake.js`、`js/main.js:298-503`、`js/renderer.js:321-338`
- 测：`test-text-bake-v3.cjs`（新增）、`test-text-cache.cjs`（回归）

**步骤**
1. `bakeBox(box, res)`：`layoutInRect/layoutOnPath` → `warpGlyphs`（P0 先恒等）→ 逐字 `rotate/scale/fillText` → `getImageData` → R=A=alpha，G/B=0。
2. `boxSize(box, atlasRes)`：`R=min(atlasRes, 512/max(w,h))`；`bw=ceil(w*R)`, `bh=ceil(h*R)`（宽高比=rect）。
3. `compositeAtlas(layers, boxBaked, res, {excludeBoxId,onlyLayerId})`：02 §5.2 的 AABB 循环 + over；G/B 写框常量。
4. `main.js`：`state.boxBaked/boxPrev/boxVersion`；`refreshBox(boxId,force)`；`rebuildAtlas()`；`TEXT_MAX=8`。
5. `refreshBox` 用 `boxShapeSig` 判脏；`transform` 变化只 `rebuildAtlas`，不重烘。
6. `renderer.setTextTexture`：`sig` 未变复用；新增 `setTextTextureFromCanvas`（CPU 兜底）。
7. 替换所有旧入口：`addTextLayer`（建默认框）、`applySnapshotParams`（`:238-246` 循环 refresh）、`onReset`（`:1195-1227`）、`syncTextPass`（`:315-333`）全部改走 `refreshBox/rebuildAtlas`；`textBaked/textPrevLayer` 改名或映射到 `boxBaked/boxPrev`；`shader.syncTextLayers` 改判 `visible` 即可。
8. 测试：2 框改 A 字号，B 的 `bakeVersion` 不变；合成后 A/B 像素位置正确；`excludeBoxId` 后该区域 alpha=0。

**验收**
- 3 框各自内容可见；改 1 框字号，其余框 `bake` 计数不变。
- 单框重烘 ≤6ms；12 框合成 ≤8ms（`console.time` 粗测）。
- 合成 atlas 的 R/G/B/A 语义与旧契约一致（G=槽、B=高度、A=有无）。

**提交**：`feat(text): per-box bake and bbox atlas composite`

---

## P0-5 · `uPass=3` GPU 预览

**目标**：拖拽单框 ≥50fps，纹理零上传。

**根因**（【事实】）：`js/main.js:487-503` 拖拽只改锚点并整层重烘/重合成；`js/renderer.js:85-117` 只有 3 个 Filter；文本 Pass 无预览分支。

**文件**
- 改：`index.html:165-174`（uniform 声明）、`:466` 文本分支**之前**（`uPass=3` 分支；或改文本条件为 `uPass>1.5 && uPass<2.5`）、`js/renderer.js:60-140`、`js/main.js`

**步骤**
1. GLSL：声明 `uniform mat3 uBoxInv; uniform float uBoxMat; uniform float uBoxHeight;`；在文本 Pass 分支**之前**加 02 §6.2 的分支（或把文本条件改为 `uPass>1.5 && uPass<2.5`）。
2. `renderer`：`previewUniforms=createUniforms(); previewUniforms.uPass=3`；`previewFilter=new PIXI.Filter(VERTEX_SRC, frag, previewUniforms)`（try/catch）；`previewSprite` 全画布，加在 `textSprite` 后。
3. `setPreviewBox(box, bitmapTexture)`：计算 `uBoxInv`（02 §6.2）、`uBoxMat/uBoxHeight/uSdfSize`、`uTextOn=1`、`uTextTex=bitmap`；`previewSprite.visible=true`。
   同时把 `previewUniforms` 加入 `renderer.tick()` 的相机同步数组，并在 `main.sync()` 里对它调用 `syncUniforms + syncTextLayers`（底板裁切/相机与主 Pass 同源）。
4. `clearPreview()`：隐藏 + 复位 `uTextOn`。
5. `main` 拖拽：pointerdown 时 `rebuildAtlas({excludeBoxId})` + `setPreviewBox`；pointermove 只更新 `uBoxInv`；pointerup `rebuildAtlas()` + `clearPreview()`。
6. 兜底：`previewFilter` 失败 → `previewEnabled=false`，退回 CPU 合成（≥30fps）。

**验收**
- 12 框 1080p 拖拽 ≥50fps（`test/text-perf.html`）。
- 拖拽期该框不重复上传纹理（DevTools/计数器）。
- 松手 ≤200ms 合回，无闪烁；`Esc` 取消恢复原位。
- `renderer.diagnose().caps.textureUnits` 未因预览下降/超限。

**提交**：`feat(render): uPass=3 single-box drag preview`

---

## P0-6 · 标签页侧栏 + 图层栈

**目标**：`图层` ｜ `素材与参数` 两页 + 卡片栈 + 进入/退出 + 收起 24px。

**根因**（【事实】）：`index.html:618` 单面板；`js/ui.js:1118-1134` 收起即 `display:none`；`index.html:818-827` 下拉管理文本层。

**文件**：`index.html:618-1012`、`css/style.css:87-100`、`js/ui.js:373-482/616-633/1118-1134`、新增 `js/layer-stack.js`、`js/layer-thumb.js`、`js/renderer.js`（`captureLayerThumbnail`/`setLayerAlpha`）

**步骤**
1. DOM 改 `.side-tabs` + `pane-layers/pane-params`；原 9 个 sec 搬入 params，顺序不变；新增 `sec-textbox`；移除 `sel-text-layer`、`btn-text-new/up/down/del`、`text-name`、`text-visible`；保留 `btn-text-apply`；`text-presets` 迁入 `图层` 页的 `＋ 文本层` 下拉。
2. CSS：标签行/下划线/两个 pane/24px 轨道/过渡 180ms；`.panel.collapsed` 与 `.snapshot-panel.collapsed` 拆开。
3. `ui.js`：`initLeftPanel` 改为 `{tab,collapsed}` 状态机 + `localStorage['badge.sidePanel.v1']`；`Alt+1/2/0`；`transitionend` 调 `fit()`。
4. `layer-stack.js`：渲染卡片（canvas 56px、徽标、名称、眼睛、锁）；拖排（插入线）；双击改名；点击进入 `setLayerMode`；进入时 `setLayerAlpha(0.35,0.35)` + 重合成（非活动文本层 `sa*=0.35`），退出恢复 1/1。
5. `layer-thumb.js`：文本层 2D 合成缩略图（02/01 §5）；图案/底板调 `captureLayerThumbnail`。
6. `updateTextPanel` 拆成 `updateParamsPage` + `updateTextboxSec`；`updateLayerBar` 只读派生高亮。
7. 顶栏「收起参数」→「收起侧栏」。

**验收**
- 切页 ≤100ms 无白屏；收起→`fit()` ≤300ms，偏差 ≤2px。
- 进层后 40 次随机点选非同层，误命中 0；Esc/面包屑退出。
- 10 张卡片滚动 60fps；缩略图全量 ≤60ms；拖排后 z 正确。
- 刷新后 `{tab,collapsed}` 保持；`Alt+1/2/0` 生效。

**提交**：`feat(ui): tabbed sidebar and layer stack`

---

## P0-7 · 选框覆盖层 + 变换

**目标**：PPT 式选框、8 手柄、旋转、框选、多选移动。

**根因**（【事实】）：`js/renderer.js:172-228` 只有整层/相机拖拽；无 DOM 覆盖层。

**文件**：新增 `js/selection-overlay.js`；改 `js/renderer.js:172-228/252-264`、`index.html`（overlay 容器）、`css/style.css`、`js/main.js`（`selectedBoxIds`、`applyTextOp`）

**步骤**
1. overlay DOM：每框一个 `.box-hit` + 选中时 8 手柄 + 旋转柄 + 读数；按 z 插入。
2. 坐标：`getViewMetrics()` → `D/left/top`；`syncAll()` 写 `translate/rotate`；挂 `onViewChange`。
3. 命中：手柄优先 → 框 → 空白框选；`pointer-events` 只开在命中块/手柄。
4. 变换：移动/角缩放/边缩放/Alt 中心/旋转/Shift 约束（03 §4.2）；拖拽期只改草稿，`pointerup` 一次 `applyTextOp`。
5. 框选：矩形 vs 框 AABB 相交；Shift 追加。
6. 快捷键：方向键、Delete、Ctrl+A、Ctrl+Alt+D、Esc（03 §7）。
7. `renderer.pointerdown` 先问 `onOverlayPointerDown(e)`（空格/中键相机不询问），返回 true 则不启动相机/整层拖拽；新增 `renderer.setLayerAlpha(pattern,base)` 供进层幽灵化。

**验收**
- 40 次点选误命中 0；框选 12 框命中正确。
- 角缩放 2× 字号同比 ±1px@2048；边缩放单轴；旋转 30±1°。
- 快速缩放/窗口 resize/侧栏收起后偏差 ≤2px。
- 拖拽 = 一步撤销；Esc 取消。

**提交**：`feat(overlay): box selection handles and transforms`

---

## P0-8 · 属性面板 + 浮动条

**目标**：选中框后一处可达字号/材质/字体/布局/填充；多选混合值。

**根因**（【事实】）：所有文本控件挤在 `index.html:814-930` 一个 sec；无浮动条。

**文件**：`index.html`（浮动条 + `sec-textbox`）、`css/style.css`、`js/ui.js`、`js/main.js`

**步骤**
1. 浮动条：字体/字号/材质/布局/填充/更多，定位框上方 8px，越界翻下；宽 ≤560px。
2. `sec-textbox` 按 03 §5/§6 分组：文字/字体/填充/描边/阴影/材质/布局/变换；未选中整组置灰 + 提示。
3. 多选：混合值显示「—」；改动走 `batch.patch`，应用到全部选中框。
4. 数值/滑块：Enter/失焦提交；越界回填 + toast；`pointerup/change` 才写历史。
5. 双击框：切到参数页并聚焦 `#text-content`（N10）。
6. 与浮动条双向同步（面板改 → 浮动条刷新；反之亦然）。

**验收**
- 单框改 5 项参数，预览更新 ≤100ms；面板/浮动条/画布三处一致。
- 多选 3 框改材质 → 3 框一致；混合值显示「—」。
- 未选中时整组置灰且有提示；非法数值回填边界。
- 双击框切页并聚焦，输入 Enter 生效。

**提交**：`feat(ui): textbox property panel and floating toolbar`

---

## P0-9 · 上弯/下弯 + 导出 2048 + 验收

**目标**：P0 布局形状交付；导出与预览一致；性能达标。

**根因**（【事实】）：无 7 形状；`js/exporter.js:262` 文本压到 1024。

**文件**：新增 `js/text-warp.js`；改 `js/text-bake.js`、`js/text-layout.js`、`index.html`、`js/ui.js`、`js/exporter.js:259-305`；新增 `test-text-warp.cjs`、`test/text-parity.html`、`test/text-perf.html`

**步骤**
1. `text-warp.js`：`WARP_KINDS` + `warpGlyph`（04 §3 公式，先实现 straight/archUp/archDown）。
2. `renderGlyphs` 支持 `g.angle/g.scaleY`；`bakeBox` 调 `warpGlyphs`。
3. UI：形状下拉（P0 只启用直排/上弯/下弯，其余 `disabled` 标 P1）+ 强度滑块 + 高级布局互斥。
4. 导出：按 `res` 逐框 `bakeBox` + `compositeAtlas`；删除 `min(1024,res)`；`exportTextFilter` 的 `syncTextLayers` 改判可见层；内存降级 1024。
5. `test-text-warp.cjs`：P0 3 形状（straight/archUp/archDown）端点/对称/NaN；`test/text-parity.html`：预览 1024 vs 导出 2048 下采样对比；`test/text-perf.html`：12 框拖拽/合成/烘焙 P50/P95。
6. 全量回归：`node test-text-*.cjs`、`test-base-sdf.cjs`、`test-stroke-sdf.cjs`、`test-shader-syntax.cjs`。

**验收**
- 上弯/下弯 `u=0/1` 端点误差 ≤1e-6；`strength=0` 退化为直排。
- 2048 导出与 1024 预览：alpha 差 ≤8/255、覆盖率差 ≤0.5%、形状偏移 ≤1px@2048。
- 性能 P95：拖拽 ≥50fps、合成 ≤8ms、烘焙 ≤6ms、松手 ≤200ms。
- P0 演示脚本（总册 §10）一次通过。

**提交**：`feat(text): arch warp, 2048 text export, perf gates`

---

## 依赖图

```
P0-1（撤销）──────────────────────────────────────────────┐
                                                          │
P0-2（契约）──┬──> P0-3（排版）──> P0-4（烘焙/合成）──> P0-5（预览）──┐
              │                                        │              │
              └──> P0-6（侧栏/图层栈）──> P0-7（选框）──> P0-8（面板）─┼──> P0-9（形状/导出/验收）
                                                                      │
P0-1 ─────────────────────────────────────────────────────────────────┘
```

- P0-1 与 P0-2 可并行（互不改文件，除 `main.js` 小冲突，建议先 P0-1 后 P0-2）。
- P0-3/4 必须串行；P0-6 可在 P0-4 期间并行（只依赖 P0-2）。
- P0-5 与 P0-6 可并行；P0-7 依赖两者。
- P0-9 最后做，负责把 P0-1 的历史边界、P0-5 的预览、P0-8 的面板串起来验收。

## P0 退出标准（逐条可验）

- [ ] 3 框全链路：进层 → 选中 → 移动/缩放/旋转 → 改字号/材质 → 上弯弧 → 撤销 5 步 → 导出 2048 一致。
- [ ] 30 步撤销/重做往返 JSON 相等；区域编辑同栈。
- [ ] 误命中 0；坐标偏差 ≤2px；切页/收起达标。
- [ ] 全部 Node 套件退出码 0；浏览器无 error。
- [ ] 总册 §10 演示脚本一次通过；P95 全部达标。
