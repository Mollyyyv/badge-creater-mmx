# 分册 02 · 渲染与合成（`js/renderer.js` + `js/layer-thumb.js`）

- 版本：v1.0 / 2026-12-01
- Owner：渲染
- 上游：01 分册（`NS.layerFrame`）、总册 §3.3 / §4.1 / §4.2
- 下游：03 分册（缓存）、04 分册（测试）
- 本分册只做设计；代码块为**契约**，不是实现

---

## 1. 约束（违反即打回）

| 编号 | 约束 | 出处 / 理由 |
| --- | --- | --- |
| C1 | 不得新建 `PIXI.Filter` / `PIXI.Program` / `PIXI.Application` | `renderer.js:229` 「Filter 仅初始化一次（禁止频繁新建 Filter 实例）」 |
| C2 | 不得调用 `app.renderer.resize()` 改变主画布分辨率 | 会触发全量 uniform/纹理重绑，导致一次缩略图抖动整个画布 |
| C3 | 不得在主渲染路径（ticker）内执行缩略图生成 | 缩略图在 `rAF` 回调里执行；ticker 也是 rAF，但注册更早，本方案要求缩略图生成**必须在 `renderer.render(app.stage)` 之后**（见 §3.4） |
| C4 | `isolateLayer` 之后的恢复**必须**走 `applyVisibility()` | `renderer.js:543-552` 是可见性的唯一权威口径 |
| C5 | 所有新分支必须 `try/finally`，`finally` 内不得抛错 | 防止打断 `main.sync()`（在 `onViewChange` 回调链上） |
| C6 | 不得修改 `state` | 缩略图只读；例外：`onSyncBoxBake` 走 `main` 的 handler，由 main 统一写历史边界 |

---

## 2. `renderer.js` 新增接口（冻结）

```js
/**
 * 隔离某层的可见性。返回 restore()，必须在 finally 中调用。
 * @param kind 'pattern' | 'base' | 'group' | 'pattern-item' | 'text'
 * @param opts { patternIndex?: number }
 * @returns restore: () => void
 */
isolateLayer(kind, opts)

/**
 * 把「指定层」按取景盒 ext 渲染到 size×size 的 2D canvas 并返回。
 * 内部自带 isolate → render → restore 全套，调用方不需要再调 isolateLayer。
 * @param ext  FrameExtent  [x0,y0,x1,y1]
 * @param size 整数边长
 * @param kind 同上
 * @param opts { patternIndex?, padPx? }
 * @returns HTMLCanvasElement | null
 */
renderLayerToCanvas(kind, ext, size, opts)
```

> **【决策】** 对外只暴露 `renderLayerToCanvas` 一个入口；`isolateLayer` 也导出，是为了 04 分册能对可见性规则做独立单测（在无 WebGL 的假 PIXI 环境下）。

### 2.1 可见性矩阵（`isolateLayer`）

| kind | `baseSprite.visible` | `patternSlots[i].sprite.visible` | `textSprite.visible` | `previewSprite.visible` |
| --- | --- | --- | --- | --- |
| `pattern` | `false` | `s.visible && !!s.sdfTexture` 全部为真则 `true`，否则 `false` | `false` | `false` |
| `base` | `!!baseSdfInfo` | 全 `false` | `false` | `false` |
| `group` | `!!baseSdfInfo` | 同上 | `false` | `false` |
| `pattern-item` | `false` | 仅 `i === opts.patternIndex && slot.sdfTexture` 为 `true`，其余 `false` | `false` | `false` |
| `text` | `false` | 全 `false` | `false` | `false` |

**`restore()` 实现**：无条件调用 `applyVisibility()`（C4）。**禁止**保存旧 `visible` 再写回（旧实现 `renderer.js:696-708` 的做法，已被证明会与 ticker 抢帧）。

### 2.2 `renderLayerToCanvas` 步骤规格

```
renderLayerToCanvas(kind, ext, size, opts):
  if !app || !layerRoot: return null
  if !(ext[2] > ext[0]) || !(ext[3] > ext[1]): ext = [0,0,1,1]
  size = clamp(round(size), 48, 256)

  restore = isolateLayer(kind, opts)
  try:
    off = ensureOffscreen(1024)              // 共享 RenderTexture，resolution = 1
    stage2 = tmpStage()                       // 复用一个 PIXI.Container 作为临时根
    stage2.addChild(layerRoot)                // 从 app.stage 摘下

    bw = ext[2] - ext[0]; bh = ext[3] - ext[1]
    k = min(off.w / bw, off.h / bh)           // 等比铺满，不拉伸
    stage2.scale.set(k, k)
    stage2.position.set(-ext[0] * k, -ext[1] * k)

    app.renderer.render(stage2, off)          // 一次渲染，无 clear 之外的副作用

  finally:
    if stage2: stage2.removeChild(layerRoot)
    if app.stage: app.stage.addChild(layerRoot)     // 挂回（childIndex 由 applyVisibility 之后的下一帧重建）
    resetTmpStage()
    restore()

  // 2D 缩放（在 finally 之外，用 off 的像素快照）
  c = canvas(size, size)
  dx = round((size - bw*k/sizeScale) / 2) …  // 等价：直接把 off 缩小到 size 后居中
  c.getContext('2d').drawImage(offCanvas, 0, 0, off.w, off.h, 0, 0, size, size)
  return c
```

**关键点**

1. `layerRoot` 被摘下的时间窗口内，若 ticker 触发 `render(app.stage)`，主画布会**少一层**。因此整个过程必须**同步完成**（不 `await`），且 §3.4 规定它发生在 `render(app.stage)` 之后、同一帧内不会再有 ticker 渲染。若仍有风险，开启 §3.4 的「ticker 暂停」开关。
2. `layerRoot` 挂回 `app.stage` 时 `childIndex` 会变成最后一个——`app.stage` 只有 `layerRoot` 一个子节点（`renderer.js:290`，`app.stage.addChild(layerRoot)` 是唯一一次），因此无副作用。
3. 离屏渲染使用 1024² 是**待确认 Q1 的文案 B**。若 Q1 定案为文案 A（直接渲染到 `size×size`），把 `off` 尺寸改为 `size`，并把 `stage2.scale` 乘 `sizeScale = min(size/bw, size/bh)`。**两种文案的二等分居中公式相同**，只是缩放基数不同。
4. `off` 在渲染前必须 `app.renderer.framebuffer.clear(off, 0,0,0,0)` 或渲染时 `clear: true`，否则上一次缩略图的残影会叠加（**这是最容易漏的一步**）。
5. 纹理过滤：`layerRoot` 内的 sprite 都带 `PIXI.Filter`，滤镜的 `resolution` 已设为 `0`（= 继承渲染目标，`renderer.js:248`）→ 渲染到离屏时自动按离屏分辨率算，无需改动。

### 2.3 离屏资源池

| 资源 | 生命周期 | 说明 |
| --- | --- | --- |
| `sharedRT`（1024² RenderTexture） | 模块级，首次用时创建，`renderer.destroy` 时销毁 | 唯一一份；缩略图串行生成，无需池 |
| `tmpStage`（PIXI.Container） | 模块级 | 仅用于承载 `layerRoot`，每次使用后重置 `scale/position/filters` |
| `offCanvas`（2D canvas 1024²） | 模块级 | 从 `sharedRT` 读回时使用 |
| 结果 canvas（`size×size`） | 每次新建 | 直接交给 `toDataURL`，结束后由 GC 回收 |

**显存预算**：`1024×1024×4×2（buffer）×2（前端/后端）≈ 16MB`。与 `renderer.js` 现有的 `mipmap: ON` 图案纹理（`res` 通常 1024–2048）同量级，可接受。

---

## 3. `layer-thumb.js` 规格

### 3.1 对外接口（冻结）

```js
NS.layerThumb = {
  frameDataUrl(item, st, layer, opts),   // 新增：唯一出口
  textLayerDataUrl(layer, size, getBitmap, ctx),  // 保留：内部委托 frameDataUrl
  fillColor, materialColor,              // 不变
};
```

`item` 形态沿用 `layer-stack.makeCard` 传入的对象：`{ kind: 'group'|'pattern'|'base'|'text'|'pattern-item', id, layer?, item?, index? }`。

### 3.2 `frameDataUrl` 步骤

| 序 | 动作 | 实现要点 | 失败 |
| --- | --- | --- | --- |
| 1 | `kind = item.kind` | `'text'` → §3.3；其余 → §3.4 | — |
| 2 | `size = clamp(opts.size || 128, 48, 256)` | — | — |
| 3 | `ext = layerFrame.frameRect(st, rs, ctx) \|\| [0,0,1,1]` | `rs` 来自 `NS.debug.renderState`，`ctx` 来自 `NS.layerFrameCtx`；任一缺失 → `[0,0,1,1]` | — |
| 4 | `c = renderer.renderLayerToCanvas(kind, ext, size, {patternIndex: item.index})` | — | `null` → 返回 `null`（调用方画占位） |
| 5 | `frame = ext.map(clamp 到 [-2,3])` | 画框外扩上限 2 UV，防止畸变层把画框画到屏幕外 | — |
| 6 | `drawFrame(c, ext, size, st)` | 见 §3.5 | try/catch |
| 7 | `return c.toDataURL('image/png')` | — | 抛错 → `null` |

### 3.3 文本层合成（CPU）

**不得**复用 `textBake.compositeAtlas`（它按 `res×res` 把**所有可见层**烘到一张 atlas，语义是「全局文本贴图」，与「单层缩略图」不符，且成本高 2–4 倍）。

合成算法（在 `size×size` 的 2D canvas 上）：

```
scale = size                     // 1 UV → size px
ctx2d.clearRect
ctx2d.setTransform(1,0,0,1,0,0)
ctx2d.scale(scale, scale)        // 之后所有坐标都用 UV

boxes = (layer.boxes || []).filter(boxVisible).sort(by z)
drawn = 0
for b of boxes:
  bm = getBitmap(b.id)
  if bm && bm.coverage === 0 && isEmptyContent(b): continue        // ②-3：与画布一致
  r = b.rect
  if bm && bm.pixels:
      tmp = maskToColor(bm, materialColor(b, {matKey}))            // 缓存：key = bm.version|color
      ctx2d.save(); ctx2d.globalAlpha = layer.opacity ?? 1
      translate(r.x + r.w/2, r.y + r.h/2); rotate(b.rotation||0)
      drawImage(tmp, -r.w/2, -r.h/2, r.w, r.h)
      ctx2d.restore(); drawn++
  else:
      // ②-2：未烘焙 → 带旋转的虚线轮廓，绝不画蓝灰实心块
      ctx2d.save(); ctx2d.globalAlpha = 0.6
      translate(r.x + r.w/2, r.y + r.h/2); rotate(b.rotation||0)
      ctx2d.setLineDash([2/scale, 2/scale]); ctx2d.lineWidth = 1/scale
      ctx2d.strokeStyle = 'rgba(47,111,237,.6)'
      ctx2d.strokeRect(-r.w/2, -r.h/2, r.w, r.h)
      ctx2d.restore(); drawn++
```

**`materialColor` 的共享**：`layer-thumb.js:20-33` 已实现（槽 1–6 → 预设基色；槽 0 → 跟随 `ctx.matKey`；槽 7 → 填充色）。**保持不变**——它决定了"缩略图里这层字是什么颜色"，与画布着色器的 `textMatFor(slot)` 语义一致。

**`drawn === 0`** → 走总册 §4.3「空层」：只画框 + 占位图标（由 `layer-stack` 处理，`frameDataUrl` 返回一张只有画框的图 + 标记 `item._empty = true`；或者更简单：返回 `null` 且 `layer-stack` 判定为 `placeholder`）。**【决策】** 采用后者：`frameDataUrl` 返回 `null`，由 `layer-stack` 统一渲染 `.layer-thumb.placeholder`（少一个状态标记）。

### 3.4 非文本层

直接 `renderer.renderLayerToCanvas(kind, ext, size, {patternIndex})`。渲染后需确认**该层真的画了东西**：

```
if (isEmptyCanvas(c)) return null;     // 全透明 → 让上层画占位
```

`isEmptyCanvas`：`getImageData` 的 `alpha > 8` 像素占比 < `0.1%` → 视为空。**注意**：`getImageData` 在 `canvas` 尺寸 ≤ 256 时成本 ≤ 0.3ms，可接受。

### 3.5 画框绘制（`drawFrame`）

**目的**：让"该层坐标系 0..1 的画框"在缩略图里可见。它是**画布框的缩放**，不是新加的装饰。

```
if ext 已被缩略图边界完整覆盖（|x0|≤1e-6 && |y0|≤1e-6 && |x1-1|≤1e-6 && |y1-1|≤1e-6）:
    画内缩 0.5px 的 1px 实线框，颜色 var(--border) 的等价色 rgba(0,0,0,.12)
else:
    在缩略图坐标里绘制 ext 的矩形边界（通常会落在缩略图之外 → 不可见 = 正确语义）
    仅当 ext 部分可见时绘制那一段
```

**画框必须画在「缩略图坐标系」里，按 `(uv - ext.x0)/(ext.x1-ext.x0) * size` 映射**。当 `ext = [0,0,1,1]` 时即恰好落在缩略图四边。

**绝不在缩略图里画"内容外接框"**——那就是旧的 `cropToContent` 语义，已明确禁止。

### 3.6 与 `selection-overlay` 的口径一致性

缩略图的画框 = 该层坐标系 0..1 = 画布 `#canvas-wrap` 的 0..1（`renderer.getViewMetrics()` 的 `left/top/D`）。因此：

| 画布上看得见的东西 | 缩略图上应出现的位置 |
| --- | --- |
| 徽章内容（图案/底座） | `((badgeUv - ext.x0) / (ext.x1-ext.x0)) * size` 同式 |
| 文本层选中框（`.box-hit`） | 框的 `rect` 按 `m.left + r.x*m.D` 映射；缩略图里按 `r.x * size`（因 `ext=[0,0,1,1]`）同式 |
| 图案单项虚线框（`.pattern-sel-box`） | `patternBoxGeometry` 的 `w = 2r·s·D`；缩略图里 `2r·s·size / (ext.x1-ext.x0)` 同式 |

---

## 4. 与既有代码的差异清单（逐条，供 code review 对照）

| 既有 | 新 | 差异原因 |
| --- | --- | --- |
| `renderer.captureThumbnail` → `extract.canvas(layerRoot)` + `cropToContent` | `renderLayerToCanvas(kind, ext, size)` | 取景从"内容外接框"改为"该层画框"（总册 G1） |
| `captureLayerThumbnail` 保存/恢复 `sprite.visible` | `isolateLayer` 的 restore 调 `applyVisibility()` | 消除 ticker 抢帧（总册 §5.5） |
| `capturePatternThumbnail(index)` 同时隐藏 base/text | 同（`kind:'pattern-item'`） | 行为不变，只是合并进 `isolateLayer` |
| `layer-thumb.textLayerDataUrl` 联合 AABB 取景 | 恒定 `[0,0,1,1]` | 总册 §5.2 ②-1 |
| 位图缺失画蓝灰实心块 | 画带旋转虚线轮廓 | 总册 §5.2 ②-2 |
| 缩略图 128×97 非方图 | 恒定 `size×size` 方图 | 配合 `object-fit: fill`（D7） |

---

## 5. 性能注意

1. **同一层同一帧只生成一次**：由 03 分册的 rAF 合并保证（一次 `renderNow` 内每张卡只调一次）。
2. **不要缓存"结果 canvas"**，只缓存 data URL。data URL 是 32-bit 字符串，`<img>` 的 `src` 相同时浏览器不重新解码。
3. **`getImageData` 使用 `{ willReadFrequently: true }`** 的 2D 上下文，否则 Chrome 会回落到软件光栅化并告警。
4. **`toDataURL('image/png')` 对 128×128 约 0.3–0.8ms**；如果 S-7 超标，改用 `OffscreenCanvas.convertToBlob()`（异步）会破坏同步返回契约，**不改**——保持 PNG。

---

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-01 | 初稿 |
