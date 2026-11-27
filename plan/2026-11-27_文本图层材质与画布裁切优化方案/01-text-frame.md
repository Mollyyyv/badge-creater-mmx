# 分册 01 · 文本画布全域显示与取景（G1）

> 父文档：`00-master.md`（唯一真源）。本册只补充实现细节，不改字段语义。
> 覆盖目标：G1。覆盖决策：D1 / D2 / D3 / D12。
> 角色：渲染（片元 + atlas）、交互（选框/命中/失焦找回）、导出。

---

## 1. 根因（已核实，含代码位置）

| # | 位置 | 事实 | 为什么会「被裁」 |
| --- | --- | --- | --- |
| ①-1 | `js/text-bake.js:584-585` | `compositeAtlas` 里 `if (bx < 0 \|\| by < 0 \|\| bx >= 1 \|\| by >= 1) continue;` | 框超出徽章 0..1 的像素**根本没写进 atlas**，画布上自然没有 |
| ①-2 | `index.html:730` | 文本 Pass：`if (badgeUv.x < 0 \|\| badgeUv.x > 1 \|\| …) { discard }` | 即使 atlas 里有像素，画布 0..1 之外的片段也被丢弃 |
| ①-3 | `index.html:718-731` | 文本 Pass 只受「相机 → badgeUv」与「uBaseClip」两道边界 | 结论：**徽章 0..1 对文本是「硬内容边界」，对图案层只是「纹理域」**——这就是不对称的来源 |
| ①-4 | `js/main.js:1588-1599` `js/renderer.js:634-651` | `layerExtent()` = 图案 ∪ 底板；`fit()` 用 `extentProvider()` 求取景 | 放大徽章（滚轮）后 `fit()` 不再含文字；文字被推到视口外 → 看起来和「被裁」一样 |
| ①-5 | `js/exporter.js:449-453` | 导出相机 `span = max(图案/底板包围盒) × 1.04` | 同上，且导出时**没有任何机会**找回文字 |
| ①-6 | `js/selection-overlay.js:33-36` | `outside(b)` 判定 `rect` 出 0..1 → 加 `.outside` 类（虚线 + 降透明度） | 视觉上误导用户「出界=非法」，实际是合法排版 |
| ①-7 | `js/main.js:1566-1575` | 文本模式点画布空白 `return true`（吞掉手势） | 文字拖出视口后无法用「拖空白」把层拉回来 |
| ①-8 | `js/exporter.js:378-388` | 导出时 `bakeBox(b, textRes, textRes)` 固定用 2048/4096，`boxSize` 的密度 `R` 由框决定 | 高分辨率导出下文字仍按原密度重烘，`normalizeExport` 放大后边缘发虚 |

**为什么要把 0..1 当作「画布」而不是「徽章」**：`uViewScale/uViewOffset` 已经把徽章 0..1 映射到屏幕（`renderer.computeView`）。徽章 0..1 就是「画布的正方形基准域」；视口（相机缩放平移）只是它的一个窗口。因此**画布 = 徽章 0..1**，和图案层、底板层共用同一套取景与相机，没有第二套坐标系。

---

## 2. 设计决策（与总册 D1/D2/D3/D12 对齐）

| 决策 | 选择 | 理由 |
| --- | --- | --- |
| 文本可显示范围 | 画布 0..1 全域，再叠加 `uBaseClip` | 与图案层同一物理边界（底座/边框），可用「裁切基准」关闭 |
| atlas 尺寸语义 | `res²` 覆盖画布 0..1，**1 texel = 1/res 画布** | 与 SDF 同一取景，采样 UV 直接等于 `badgeUv`，零仿射 |
| `resolveTextAtlasRes` | 改为「按**字号**需求」：`need = max(fontSize × 2, 1024)`，上限 `min(GPU_MAX, 4096)` | 框变宽不再抬分辨率（框宽与清晰度无关） |
| `fit()` | `textFitExtent` 默认 `true`，把文本内容盒并入取景；文本盒完全在图案盒内时不产生任何变化 | 不改变「无文本层」与「文字在徽章内」的现有取景 |
| 导出 | 取景并入文本盒；`res ≥ 2048` 时文本按 4096 重烘 → `downsampleBitmap` 到导出密度 | 高分辨率输出清晰 |
| 超大框 | `rect` 面积 > 4×画布（`w×h > 4`）时跳过该框合成并 toast（见总册 Q7 默认值） | 防 atlas 被单框写满（风险 R1） |

---

## 3. 接口契约

### 3.1 新增纯函数模块 `js/text-extent.js`（无 DOM / 无 Pixi，可 Node 单测）

```js
/* 返回所有可见文本的包围盒（画布 UV 0..1 基准，可越界），无文本返回 null */
NS.textExtent.contentExtent(layers, opts) -> { x0, y0, x1, y1 } | null
/*   layers: TextLayer[]（读 visible/boxes[].visible/rect/rotation）
 *   opts  : { includeHidden?: boolean = false, pad?: number = 0 }  pad 为 UV 外扩
 * 算法  : 每框 = 旋转后的 OBB → AABB（与 renderer.extentOf 同式），并集。
 *         fit='text' 的框 rect 已在 bakeBox 中被更新为内容包围盒，无需再算字形。
 */
NS.textExtent.unionAll(rects) -> rect | null       // 丢弃 null，求并集
NS.textExtent.overlaps(a, b, eps=0) -> boolean      // 两盒是否相交（含 eps 容差）
NS.textExtent.viewRect(viewScale, viewOffset) -> rect  // 由相机 uniform 求当前视口在画布 UV 中的矩形
/*   viewScale = [sx, sy]，viewOffset = [ox, oy]（与片元同式）：
 *   badgeUv = (screenUv − viewOffset)/viewScale → 视口 [0,1]² 反算回去即 badgeUv ∈ [−ox/sx, (1−ox)/sx] × …
 */
NS.textExtent.TEXT_EXTENT_DEFAULTS = { pad: 0, maxAreaRatio: 4 };
```

### 3.2 `renderer` 契约

```js
NS.renderer.extentOf(t, radiusUv)        // 既有，不变
NS.renderer.getViewMetrics()             // 既有：{ D, left, top }
NS.renderer.getViewUniforms()            // NEW：{ scale:[sx,sy], offset:[ox,oy] }（只读快照）
```

### 3.3 `shader.js` 新增导出

```js
NS.shader.frameUniforms(u, ctx)
/*   ctx = { lightDir, fillDir, time, aaPx, viewScale, viewOffset }
 *   写入：uLightDir / uFillDir / uTime / uAaPx / uViewScale / uViewOffset
 *   所有 Pass（预览 4 套 + 导出 3 套）都必须经它；禁止各 Pass 自行赋值（单测守护）。
 */
```

### 3.4 片元新增

```glsl
/* 底板裁切（图案层与文本层共用；与改动前逐值一致） */
float sharedClipDist(vec2 badgeUv) {
  if (uBaseClip < 0.5 || uClipMode > 1.5) return 1.0;      /* 不裁 */
  vec2 buv0 = layerUv(badgeUv, uBaseUvOff, uBaseUvScale, uBaseRot);
  return (uClipMode < 0.5) ? baseSolidDist(texture2D(uBaseSdfTex, buv0))
                           : innerDist(texture2D(uBaseInnerTex, buv0));
}
```

---

## 4. 管线改动（逐文件）

| 文件 | 位置 | 改动 | 失败/降级 |
| --- | --- | --- | --- |
| `js/text-bake.js` | `compositeAtlas` ①-1 | 删除 `bx/by` 的 0..1 判定，只留 `px,py ∈ [0,res)`；注释改为「atlas = 画布」 | 框面积过大 → 由调用方跳过 |
| `js/text-bake.js` | `compositeAtlas` 签名 | `sig` 增加 `res` 与框面积标记（避免分辨率变化后签名不变复用旧纹理） | — |
| `index.html` | 文本 Pass ①-2 | 边界注释改为「视口/纹理域」；`badgeUv` 判定保留；`uBaseClip` 段改调 `sharedClipDist()` | — |
| `index.html` | 预览 Pass | 同样改调 `sharedClipDist()`；局部 `luv` 判定不变 | — |
| `index.html` | 图案 Pass | `uBaseClip` 段改调 `sharedClipDist()`（语义不变，删重复代码） | — |
| `js/text-atlas.js` | `resolveTextAtlasRes` | 改为字号 + 描边驱动（框宽不再参与）；无框时保持 2048；`cap = min(4096, MAX_TEXTURE_SIZE)` | 超限 → cap |
| `js/main.js` | `layerExtent()` | 并入 `NS.textExtent.contentExtent(state.textLayers)`（`state.textFitExtent !== false` 时） | 返回 null → 不变 |
| `js/main.js` | `rebuildAtlas` | 预检 `w×h > 4` 的框 → 跳过 + 一次性 toast `超大可放大的文本框已跳过（面积 > 4×画布）` | 不阻断其它框 |
| `js/main.js` | `syncTextPass` | 写 `uTextNormalKernel/uTextMatOn/uTextShadow*`（详见 02/03 册） | — |
| `js/main.js` | 空白点击 | 文本模式下若 `textExtent` 与视口不相交 → 启动整层拖拽（而不是吞掉） | — |
| `js/renderer.js` | `fit()` | 无改动；`extentProvider` 已由 main 提供（含文本） | — |
| `js/exporter.js` | `exportExtent` | 并入文本盒；新增 `textRes = res >= 2048 ? 4096 : res`；`bakeBox(..., textRes, textRes)` → `downsampleBitmap` 到 `boxSize(b, res, res)` | 4096 不可用 → 用 `res` 并 toast |
| `js/selection-overlay.js` | `outside()` | 改为「离画布中心距离 > 1.5 个单位」才算 `outside`；框部分在画布外加 `.box-off`（虚线，不降透明度） | — |

---

## 5. 伪代码（契约级，不是实现）

### 5.1 `compositeAtlas` 的写入段

```js
/* 旧：与图案/底板同域：只写 badge 0..1 内 */
// if (bx < 0 || by < 0 || bx >= 1 || by >= 1) continue;
/* 新：atlas 即画布；badgeUv ∈ [0,1] 就是 atlas 的整幅 */
const px = (bx * res) | 0, py = (by * res) | 0;
if (px < 0 || py < 0 || px >= res || py >= res) continue;   // 越出画布才丢
```

### 5.2 `resolveTextAtlasRes`（v2）

```js
function resolveTextAtlasRes(boxes, maxTextureSize) {
  const list = (boxes || []).filter(Boolean);
  let need = 2048;                                   // 无框时保持历史行为
  if (list.length) {
    need = 1024;                                     // 有框：按字号需求，不再看框宽
    for (const b of list) {
      const fs = Number(b.fontSize) || 64;
      const st = Number(b.stroke && b.stroke.width) || 0;
      need = Math.max(need, Math.ceil((fs + st) * 2)); // 1 个字形 ≥ 100 texel@2048
    }
  }
  const cap = Math.max(1024, Math.min(4096, Number(maxTextureSize) || 4096));
  return Math.min(nextPow2(need), cap);
}
```

> 兼容：`test-text-atlas.cjs` 第 17 行「大框/大字号升 4096」在本语义下**失败**（期望值需改为 1024），修订见 §7；「低配 GPU 降 1024」仍成立。

### 5.3 `frameUniforms`

```js
/* 唯一写入口：任何 Pass（预览/导出）都必须经它写帧级 uniform */
NS.shader.frameUniforms(u, ctx)
/*   ctx = { lightDir: vec3, fillDir: vec3, time: sec, aaPx: float, viewScale: vec2, viewOffset: vec2 }
 *   只写这些键：uLightDir uFillDir uTime uAaPx uViewScale uViewOffset
 */
```

`renderer.tick()` 与 `main.sync()` 现在各写一部分（`tick` 只写 time/aa/view，`sync` 写光向），**新方案统一走 `frameUniforms`**：

- `renderer` 增加 `setLightProvider(fn)`，由 `main.init` 注入 `() => ({ lightDir, fillDir })`（复用 `NS.lighting.lightDirFromPointer` 与 `fillDirFrom`，与 `syncUniforms` 同源）；
- `tick()` 每帧：`buildRendererCtx()` → 对 4 套预览过滤器调用 `frameUniforms`；
- `main.sync()` 末尾：同样对 4 套调用一次（保证 `pause` 后首帧正确）；
- `exporter`：3 套导出过滤器各调用一次（`main` 在导出前把 ctx 交给 exporter，或 exporter 用 `NS.shader.frameUniforms` 并自行构造 ctx）。

> 这样「图案层与文本层的光照由同一函数、同一时刻写入」，从结构上消除 ②-1。

### 5.4 失焦找回

```js
function textNeedsLocate() {
  const e = NS.textExtent.contentExtent(state.textLayers);
  if (!e) return false;
  const v = NS.textExtent.viewRect(...NS.renderer.getViewUniforms());
  return !NS.textExtent.overlaps(e, v, 0.02);
}
/* sync() 末尾：NS.ui.setTextLocateHint(textNeedsLocate())
 * 点击胶囊 → NS.renderer.fit()；fit 的 extentProvider 已含文本盒 → 一定会把文字拉回 */
```

---

## 6. 验收（G1 的可测口径）

| 编号 | 场景（fixture） | 操作 | 通过标准 |
| --- | --- | --- | --- |
| V1-1 | `B1-long-line` | 首帧 `fit()` | 文字内容盒四边距画布边 ≥ 2% × 画布宽高（像素断言） |
| V1-2 | `B2-wide-zoom`（框中心 `x=1.02`） | 3× 放大 + 平移 | 文字可见像素 / 文字逻辑像素 = 100%（α ≥ 8 判定） |
| V1-3 | `B2-wide-zoom` | 切「裁切基准」`solid → none` | 底座外文字 alpha：`solid` 下 = 0，`none` 下 = 255 |
| V1-4 | `B1` | 点画布空白拖拽 | 文本层整体平移（`patternTransform` 不变，`box.rect` 改变） |
| V1-5 | `B1` 移出视口 | 触发「定位到文字」 | 1 帧内文字回到视口内（`fit()` 后 `overlaps` 为 true） |
| V1-6 | `B1` | 导出 2048 PNG | 文字在导出图中完整；文字边缘台阶宽度 ≤ 1px@2048 |
| V1-7 | `B1` | 导出 4096 PNG | 文字边缘台阶 ≤ 1px@4096；与 2048 版归一化后 SSIM ≥ 0.99 |
| V1-8 | 无文本层 `B5` | 渲染前后逐像素 | 与改动前**逐像素一致**（`B5` 作为防回归基线） |

---

## 7. 测试修订清单

| 测试 | 现有断言 | 修订 |
| --- | --- | --- |
| `test-text-bake-v3.cjs:213-219` | 「框跨出 0..1 时域外部分不写入」 | 反转为「边界外仍写入；仅越出画布像素被丢」；新增「框完全在 0..1 外仍写入」 |
| `test-shader-syntax.cjs:90` | 「文本 Pass 在 badge 0..1 外丢弃」 | 保留（这是视口/纹理域），但断言文案改为「画布域」；新增「`sharedClipDist` 被文本/预览/图案三处调用」 |
| `test-shader-syntax.cjs:91` | 「无外扩/留边残留」 | 保留 |
| `test-text-atlas.cjs:17` | 「框 1.24×0.85 或字号 400 → 4096」 | 新语义下分辨率**只依赖字号与描边**：`fontSize 400 → need 800 → nextPow2(800) = 1024`（`need` 起点 1024），故该断言改为期望 **1024**；并新增三条锁定「与框宽无关」：① 框 2×2 / 字号 64 → **1024**；② 框 0.2 / 字号 300 → **1024**；③ 无框 → **2048** |
| `js/text-atlas.js` 默认值 | 旧：`need` 初值 2048 | 新：`need` 初值 1024，但 `resolveTextAtlasRes([], 4096)` 仍返回 2048（保持「无框默认 2048」，避免小字号文字在静止时变糊）。实现为：`need = boxes.length ? max(1024, …) : 2048` |
| 新增 `test-text-extent.cjs` | — | `contentExtent` 空/单框/多框/旋转框/隐藏框；`unionAll`；`overlaps`；`viewRect` 与片元同式（用 JS 复算 `badgeUv = (uv−off)/scale`） |

---

## 8. 风险与兜底（本册专属）

| 风险 | P | I | 缓解 | 兜底 |
| --- | --- | --- | --- | --- |
| 不裁剪后超大框写满 atlas（总册 R1） | 3 | 3 | 面积预检 + 单框跳过 | `state.textMaxAreaRatio` 可调 |
| 取景含文本让徽章变小（总册 R9） | 1 | 3 | 仅当文本盒超出图案盒时才纳入 | `textFitExtent:false` |
| 字号线密度导致大字号发虚 | 2 | 2 | 4096 上限 + 导出时 4096 重烘再降采样 | 降低字号或改用导出 4096 |
| 导出时 SDF + atlas + 颜色图三张 4096 纹理同处显存（总册 R6） | 3 | 3 | 导出结束立即 `destroy` | 回落 2048 |

---

## 9. 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-27 | 首版：根因 8 条、契约 4 项、逐文件改动、8 条验收、测试修订 |
