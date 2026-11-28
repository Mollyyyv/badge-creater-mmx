# 文本图层 · 材质一致性 / 平涂阴影 / 拖拽边界 / 裁切基准 —— 总册

> 版本 v1.0 · 日期 2026-11-28 · 状态：可评审（只做设计，不改应用代码）
> 需求来源：用户口述四条强制项（文本材质对齐图案层、平涂阴影不显示、文字截断改拖拽边界、文本按裁切基准整体切割）
> 关联历史：`plan/2026-11-27_文本图层材质与画布裁切优化方案/00-master.md`（G1–G4 已落地但遗留缺陷）、`plan/2026-11-25_文本渲染与导出修复方案/`（slot7 平涂 + 阴影方向）
> 阅读顺序：本册 → `roles.md` → `p0-task-cards.md` → 按角色读分册 01–04

---

## 0. 一页结论

**现状本质**：文本层与图案层在「材质」「阴影」「边界」「裁切」四条通路上都存在**局部契约脱节**——① 文本 atlas 的距离场根本没写进片元读取的通道（B 恒 255），导致法线全平、材质退化成「平面亮片」；② 平涂阴影被片元里「字形外像素提前 return」整段拦截，永远画不出来；③ 文本拖拽只有 `clampBox` 的极松钳制（rect ∈ [-1,2]），把字拖出画布 0..1 后被烘焙与片元两处硬裁剪切断；④ 文本/预览 Filter 从未绑定底座的裁切纹理，`sharedClipDist` 恒采样白纹理，文本三种裁切基准全部失效。

**目标**：四条各修一处根因，让文本层在材质观感、平涂阴影、拖拽边界、裁切基准四项上与图案层/底板层**逐字对齐**，且不引入新架构（保留「Canvas2D 栅格化 + CPU 无符号 EDT」路径，不转 SVG/SDF）。

**落地顺序**（4 个阶段 + 1 次基线登记，共 **6.5 人日**，详见 §9 与 `p0-task-cards.md`）：

| 阶段 | 主题 | 人日 | 阻断条件 |
| --- | --- | --- | --- |
| S0 | 基线与像素回归脚本登记（先做） | 0.5 | 基线未登记 |
| S1 | 材质闭环（问题1：通道契约 + 基色门控 + heightOffset + slot/覆盖） | 2.0 | A1 ΔE 超标或 GLSL 编译失败 |
| S2 | 平涂阴影（问题2：控制流重排 + 覆盖度采样 + 导出下发） | 1.5 | A3 阴影仍不显示或方向/长度超标 |
| S3 | 拖拽边界（问题3：框内容 AABB 钳到画布 0..1） | 1.5 | A4 文字仍被截断或拖出界 |
| S4 | 裁切基准（问题4：补绑底座裁切纹理，预览+导出） | 1.0 | A5 文本与图案裁切边界不一致 |
| — | LEAD 评审 / 文档 / 全量回归 | 1.5 | — |
| — | 合计 | **6.5** | — |

---

## 1. 目标 / 非目标 / 成功标准

### 1.1 目标

| 编号 | 目标 | 用户可见结果 |
| --- | --- | --- |
| G1 | **文本材质与图案层一致** | 材质槽 1..6 与图案层同材质并排观感一致（有倒角/浮雕/边缘高光/金属感，颜色 = 材质基色），不再退化成「平面亮片」或「只改光泽不改色相」 |
| G2 | **平涂材质（槽 7）的阴影随光照方向显示并伸缩** | 槽 7 平涂字在非顶光下有可见拖影，方向始终落在光源对面，光越斜越长、顶光收拢 |
| G3 | **文本拖拽边界与图案/底板/整体一致** | 把文本框往任意方向拖，文字内容包围盒**永不越过画布 0..1**，不出现「被画布边切断」的截断；超界即停 |
| G4 | **文本按裁切基准整体切割** | 启用底板后，切「底座外侧/边框里侧/不裁切」三档，文本与图案层在同一基准下被**同一道连续边界**切割（整块素材切割，非逐字消失）；预览与导出一致 |

### 1.2 非目标（本轮明确不做）

- **不做** 把文本转成 SVG / 矢量 SDF 管线（见 D1 理由：系统字体/中文无法可靠读回字形路径）。
- **不做** 真实物理软阴影（PCSS/VSM）——维持上一轮的「相对拖影」视觉模型，只修控制流与采样。
- **不做** 文本层的区域填色、区域级材质（区域属图案层语义）。
- **不做** 基于 WebGL2 / GLSL 300 重写；全部改动保持 GLSL ES 1.00 + mediump。
- **不做** 新增 sampler 或把距离/覆盖拆成独立纹理（纹理单元预算不变，见 §2.2）。
- **不改** `NS.materials.PRESETS` 已验收数值（`test-materials.cjs` 冻结）。
- **不改死** `clampBox` 的 `rect ∈ [-1,2]` 模型契约（大框 `BOX_MAX_UV=4` 与 `.box-off` 合法排版仍需保留），边界钳制放交互手势层。

### 1.3 成功标准（全部可测，基准样例见 §6）

| 编号 | 口径 | 数字 |
| --- | --- | --- |
| A1 | 材质一致 | 文本框材质槽 `1..6` 与图案层同材质并排截图：**ΔE₀₀ ≤ 4**（中位）、**ΔE₀₀ ≤ 8**（P95）；且字面法线非平（字面中心 `textDistAt` 有梯度） |
| A2 | 距离场恢复 | atlas B 通道 = 真实 EDT 距离：字面中心与边缘的 `textDistAt` 值**存在显著差异**（变异系数 > 0.3），不再是常数 255 |
| A3 | 阴影显示 | 槽 7 平涂 + 主光方位 225°、仰角 45°：拖影**可见**（阴影区 alpha ≥ 0.2），方向与光源反向（方位角误差 ≤ 10°），长度 `lenPx 实测 − 理论值` ≤ **2px**（理论 = `L·cosθ/sinθ`，见 `js/text-shadow.js#project`） |
| A4 | 拖拽边界 | 把文本框向 4 个方向拖到极限，旋转 AABB `x0/y0/x1/y1 ∈ [0,1]`（容差 ±0.005）；画布内可见文字像素数 / 逻辑像素数 = **100%**（抗锯齿边缘 ≤1px 除外） |
| A5 | 裁切一致 | `clipMode ∈ {solid, inner, none}` 三档下，文本层与图案层在同一 `badgeUv` 处的 `sharedClipDist` 值**逐点一致**（同一函数/同一纹理）；`solid` 下底座外文字 alpha=0、`none` 下=255、`inner` 下边框带内文字被整段裁切 |
| A6 | 回归 | 全套 `node test-*.cjs` **54 套全绿**（新增 4 套 + 修订 `test-text-atlas-contract`）；`test-materials.cjs` 仍全绿；`test-shader-syntax.cjs` uniform 向量 < 200、sampler ≤ 9 |

---

## 2. 总体架构

### 2.1 分层与数据流（文本 Pass）

```
┌────────────── 状态层（唯一真源） ──────────────┐
│ state.textLayers[] (NS.textLayers v3)           │
│   box.material(0..7)/heightOffset/fill/stroke   │
│ state.textShadow / state.light / state.clipMode │
└───────────────┬─────────────────────────────────┘
                │ bakeBox()（Canvas2D 栅格化 + EDT）
┌───────────────▼───────────────┐   ┌─────────────────────────────┐
│ 框位图 bm.pixels               │   │ 颜色子图 bm.color.pixels     │
│  R=距离(0..255)  A=覆盖(0..255)│   │  RGB=烘焙色  A=0/128/255     │
└───────────────┬───────────────┘   └──────────────┬──────────────┘
                │ compositeAtlas()（整画布合成）     │
┌───────────────▼─────────────────────────────────▼──────────────┐
│ 文本 atlas（uTextTex，res² RGBA8，NPM 上传）                      │
│  【新契约】R=255 占位 · G=覆盖度 · B=距离(8bit) · A=0x80|slot<<3 │
│  颜色图（uAlbedoTex）：RGB=字面色 · A=0/128/255                   │
└───────────────┬─────────────────────────────────────────────────┘
                │ setTextTexture() / setBaseTexture() / setBaseInner()
┌───────────────▼─────────────────────────────────────────────────┐
│ 文本 Pass（uPass=2）片元：                                       │
│  ① badgeUv ∈ [0,1] 外 discard（纹理域，G3 后由拖拽边界保证不越界）│
│  ② a = textCoverAt(tc) = G 通道覆盖度（新）                       │
│  ③ 平涂分支：a<=0.004 时仍计算 textShadowMask（G2 关键重排）      │
│  ④ sharedClipDist(badgeUv) 裁切（uBaseSdfTex/uBaseInnerTex 已补绑）│
│  ⑤ 材质：textMatFor(slot) + textShade（distance 来自 B 通道）     │
└───────────────┬─────────────────────────────────────────────────┘
                │ renderer（预览）/ exporter（导出）
└───────────────┴─────────────────────────────────────────────────┘
```

### 2.2 关键设计决策表

| 编号 | 决策 | 选择 | 理由 |
| --- | --- | --- | --- |
| D1 | 文本渲染路径 | **保留 Canvas2D 栅格化 + CPU 无符号 EDT**，不转 SVG/SDF | 中文/系统字体只能用 `ctx.fillText` 可靠渲染，浏览器无标准 API 把系统字形读回路径；问题全部收敛在 atlas 打包/解码一处契约，属局部 bug 而非架构缺陷 |
| D2 | atlas 通道契约（唯一真源） | `R=255 占位 · G=覆盖度 · B=距离(8bit) · A=0x80(有内容)\|slot<<3`；颜色图不变 | 覆盖度从被打包的 A 里解放到 G；距离完整 8bit 写入 B；A 只放 flag+slot（bits0-2=0），消除 `textSlotAt` 的 `+0.5` 进位污染；R 保持 255 为 PMA 安全占位（纹理虽 NPM，占位零成本） |
| D3 | 材质基色覆盖 | 对齐图案层语义：**chroma 门控 + 材质优先**；槽 1..6 显式材质默认「材质基色优先」，只有平涂(7)/轮廓用烘焙填充色 | 根因 R2：默认填充色 `#ffcc66` 无条件覆盖材质基色，导致「切材质只改光泽不改色相」；与图案层 `uMatPriority`/chroma 门控对齐才能逐字一致 |
| D4 | heightOffset | 补进 `textHeightAt` 主 Pass（`+ uTextHeightScale * 框 heightOffset`），预览与主 Pass 同式 | 根因 R3：`heightOffset` 字段已存在但片元未消费；预览 `boxHeightAt` 用了、主 Pass 没用 → 松手跳变 |
| D5 | 平涂阴影控制流 | 重排文本 Pass：`a<=0.004` 早退**仅作用于材质/轮廓路径**；槽 7 或 `uTextShadowOn>0.5` 时，字形外像素继续算 `textShadowMask` 并输出 `max(a, shadow)`；`textShadowTrace`/`textCoverAt` 改用 G 通道覆盖度 | 根因①（拖影像素被早退拦截）+ 根因②（打包 A 被当覆盖度）两处同时修，否则只修早退会暴露硬边/亮度错 |
| D6 | 导出下发 | `exporter.js` 镜像 `main.syncTextPass`：补 `textMatUniforms` + `textShadow.params` 的 `uTextShadow*` 写入 | 根因③：导出文本 Pass 从不吃 `uTextShadow*`，只吃 `createUniforms` 默认值 → 预览/导出阴影不一致 |
| D7 | 拖拽边界 | 新增交互层纯函数「框旋转 AABB 钳到画布 0..1」（用 `NS.textExtent.boxRect`），在 `updateBoxGesture`/`nudgeSelectedBoxes`/`dragTextLayer` 三处 + 缩放手势统一应用；**不改** `clampBox` 模型契约 | 与图案/底板/整体的 `dragLayers` 平移钳制（±2048px）同语义；放交互层避免破坏大框 `BOX_MAX_UV=4` 与 `.box-off` 合法排版 |
| D8 | 裁切纹理补绑 | `renderer.setBaseTexture/setBaseInner` 增写 `textFilter`+`previewFilter`；`exporter` 增写 `exportTextFilter.uBaseSdfTex` | 根因：文本/预览 Filter 的 `uBaseSdfTex/uBaseInnerTex` 恒为 WHITE → `sharedClipDist` 恒正 → 文本三档裁切全部失效；补绑即可复用现有 `sharedClipDist`，零片元改动 |

### 2.3 运行时数据流（一次「选材质 + 拖光 + 拖字 + 切裁切」的完整链路）

1. 用户把文本框材质切到「金」→ `applyParam('material', 3)` → `setTextParam` → `withHistory` → `clampBox` → `syncTextPass()`。
2. `syncTextPass` 写 `uTextMatOn/uTextNormalKernel/uTextTexSize` 与 `uTextShadow*`，触发 `rebuildAtlas()`。
3. `compositeAtlas` 按**新契约**把距离写入 B、覆盖度写入 G、槽写入 A 高 5 位 → `setTextTexture` 上传（NPM）。
4. 片元 `uPass=2`：`textCoverAt` 读 G 得真实覆盖 → 平涂分支对字形外像素也计算 `textShadowMask` → `textMatFor(slot)` 读 `textDistAt`（B 通道真实距离）求法线 → `textShade` 用材质基色（槽1..6 材质优先）。
5. 用户拖光照盘 → `lightProviderCtx` → `frameUniforms` 写四套 filter 的 `uLightDir` → `textShadowProj` 得正确方向/长度。
6. 用户拖文本框 → 交互层 `clampToCanvas` 把旋转 AABB 钳到 0..1 → 字永不越界。
7. 用户切「裁切基准=边框里侧」→ `applyParam('clipMode','inner')` → `syncUniforms` 写 `uClipMode` → 文本 Pass 用**已补绑**的 `uBaseInnerTex` 采样 → `sharedClipDist` 与图案层同值裁切。

---

## 3. 数据契约（唯一真源）

### 3.1 文本 atlas 通道契约（本轮核心变更，D2）

> **唯一真源 = `js/text-bake.js#compositeAtlas`（写入）+ `index.html` 片元 `textDistAt/textCoverAt/textSlotAt`（读取）**。两侧必须成对，由 `test-text-atlas-contract.cjs` 锁死。

```ts
// 写入侧（compositeAtlas，res×res RGBA8，每像素 4 字节，小端 u32 或逐字节）
//   R = 255                       （PMA 安全占位，不承载语义）
//   G = P[so+3]                    （覆盖度 0..255，来自 bakeBox 的 Canvas2D alpha）
//   B = P[so]                      （无符号 EDT 距离 0..255，0=字面边界，255=最大）
//   A = 0x80 | (slot << 3)        （bit7=有内容；bit5..3=材质槽 0..7；bit2..0=0）
//
// 读取侧（index.html 片元）
//   textDistAt(uv)  = (texture2D(uTextTex,uv).b * 255.0 + 0.5) / 127.0 * uTextDistUv
//   textCoverAt(uv) = texture2D(uTextTex,uv).g            /* 覆盖度（新，改自 .a） */
//   textSlotAt(uv)  = floor(texture2D(uTextTex,uv).a * 255.0 / 8.0)          /* bits5..3 */
//                     - floor(texture2D(uTextTex,uv).a * 255.0 / 64.0) * 8.0 /* 去掉 +0.5 */
```

### 3.2 材质基色覆盖契约（D3）

| 槽位 | 基色来源 | 说明 |
| --- | --- | --- |
| 0（跟随全局） | `matInherit().baseColor` | 读 LUT INHERIT 槽实时值，与图案层全局材质一致 |
| 1..6（显式材质） | `matRegion(slot).baseColor`（**材质优先，默认不被填充色覆盖**） | 仅当「材质优先关闭」且填充色 chroma 超阈值时用填充色 tint |
| 7（平涂） | 烘焙填充色 `C.rgb`（`uTextColorOn` 时）或灰 `vec3(0.6)` | 平涂语义 = 字面色 |
| 轮廓（A=128） | 烘焙轮廓色 `C.rgb` | 纯色 + 轻微明暗，不参与材质 |

### 3.3 约束表

| 字段 | 约束 | 校验失败处理 |
| --- | --- | --- |
| `material` | 整数 0..7 | `Math.round` + clamp（现有行为保留） |
| `heightOffset` | 0..1 | clamp |
| `textShadow.*` | `on:bool`、`maxLenRatio 0..2`、`blur 0..1`、`alpha 0..0.8`、`offsetX/Y -1..1` | clamp（`js/text-shadow.js#params`） |
| atlas 通道 | G/B 各 8bit、A=0x80\|slot<<3、bit2..0=0 | 写入侧强制位掩码；测试断言 |
| `clipMode` | `'solid' \| 'inner' \| 'none'` | 非法值回退 `'solid'`（`js/main.js:237`） |
| 拖拽边界 | 旋转 AABB ∈ [0,1]（±0.005） | `clampToCanvas` 钳制 |

### 3.4 映射 / 迁移表

| 数据 | 烘焙位置（bakeBox） | 合成位置（compositeAtlas） | 片元读取 |
| --- | --- | --- | --- |
| 距离 | `bm.pixels` R（0..255） | **B 通道（新）** | `textDistAt` 读 `.b` |
| 覆盖度 | `bm.pixels` A（0..255） | **G 通道（新）** | `textCoverAt` 读 `.g`（新） |
| 材质槽 | `box.material` | **A 高 5 位（0x80\|slot<<3）** | `textSlotAt` 读 `.a` bits5..3（去 +0.5） |
| 填充色/描边/轮廓 | `bm.color.pixels` RGB+A | 颜色子图不变 | `uAlbedoTex` |
| 平涂阴影 | — | — | 采样 `uTextTex.g`（覆盖度）+ `uTextShadow*` + `uLightDir` |
| 裁切基准 | — | — | `uBaseSdfTex`/`uBaseInnerTex`（已补绑）+ `uClipMode` |

> **唯一编辑入口声明**：文本参数写入口只有 `main.js#setTextParam`（`handlers.onSetTextParam` → `withHistory`）。本轮新增的拖拽边界钳制、材质基色门控、阴影重排、裁切补绑**不新增写入口**，只在既有渲染/交互链内修复。

---

## 4. 关键管线/流程

### 4.1 文本 Pass 片元控制流（G2 重排后，唯一真源）

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | `badgeUv` 0..1 外 discard | 纹理域边界，G3 后由拖拽边界保证不越界 | — |
| 2 | `a = textCoverAt(tc)`（G 通道覆盖度） | 覆盖度 0..1，真实 AA | 白纹理 → 0 |
| 3 | **平涂阴影分支**：槽 7 或 `uTextShadowOn>0.5` 时，即使 `a<=0.004` 也继续 | 阴影要画在字形外像素（根因①） | `shadow=0` |
| 4 | 材质/轮廓分支：`a<=0.004` 早退 | 只有材质/轮廓才需要字面覆盖 | — |
| 5 | `sharedClipDist(badgeUv) <= -uAaPx` discard | 裁切基准（问题4 补绑纹理后生效） | 无底座 → 返回 1.0 |
| 6 | 材质：`textMatFor(slot)` + `textShade`（distance 来自 B） | 法线来自真实距离场 | LUT 未上传 → `matShape()` 保底 |
| 7 | 输出预乘 `vec4(col*outA, outA)` | 覆盖度用 G，不再用打包 A | — |

### 4.2 拖拽边界管线（G3）

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 手势产生 `dx/dy`（UV） | `selection-overlay.js:595-598` | — |
| 2 | `rect += dx/dy` + `clampBox` | 模型层 clamp（rect ∈ [-1,2]）不变 | — |
| 3 | **`clampToCanvas(rect, rotation)`**：旋转 AABB 钳到 0..1 | 用 `NS.textExtent.boxRect`；越界量回写 `rect`；框>画布时对齐一边 | 框面积 >4× 画布跳过 |
| 4 | `syncTextPass()` + 合成 | 新 rect 落进 atlas | 异常保留旧位图 |

### 4.3 裁切基准管线（G4）

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 底座 SDF 生成（solid/stroke/inner 三场） | `base-sdf.js:185-218` | 无底座 → `uBaseClip=0` |
| 2 | 上传：`setBaseTexture`/`setBaseInner` | **本轮补写 textFilter+previewFilter**（D8） | 缺 inner → 回退外侧 |
| 3 | `syncUniforms` 写 `uBaseClip/uClipMode/uBaseInnerRange/量程` | `shader.js:207-214`，已覆盖文本 uniforms | — |
| 4 | 片元 `sharedClipDist` 按 `uClipMode` 三档采样裁切 | `index.html:251-257` 唯一实现，图案/文本/预览共用 | — |

---

## 5. 逐项落地（对应 4 个问题）

> 每条：目标 → 根因（`文件:行号`，已核实）→ 改动 → 验收。分册给伪代码与细节。

### G1 · 文本材质与图案层一致（问题 1）

**根因**

| # | 位置 | 现象 |
| --- | --- | --- |
| ①-1 | `js/text-bake.js:671` 写 `0x00ffffff\|(...<<24)`（B 恒 255） vs `index.html:606-608` `textDistAt` 读 `.b` | **主因**：距离场高 7 位丢失，`textDistAt` 恒 ≈0.1006 UV → `textHeightAt` 全片恒定 → 法线全平 (0,0,1) → 倒角/浮雕/金属高光全毁 |
| ①-2 | `index.html:647` vs `index.html:940-947` | 填充色无条件覆盖材质基色（图案层是 chroma 门控 + `uMatPriority`）→ 切材质只改光泽不改色相 |
| ①-3 | `index.html:610-616` | `textHeightAt` 缺 `+heightOffset*uTextHeightScale` 项 → `heightOffset` 字段失效 |
| ①-4 | `index.html:635-637` | `textSlotAt` 的 `+0.5` 进位 + A 低 3 位距离污染 → 槽位带状跳变（slot 读成 slot+1） |
| ①-5 | `index.html:630-632` + `js/text-bake.js:638-639` | 覆盖 alpha 未写入 atlas，`textCoverAt` 返回打包 A(≈0.5..1) → 硬锯齿 + ~50% 半透明 |
| ①-6 | `js/text-bake.js:683` | 非小端 fallback 分支与 u32 分支语义不一致（潜伏，小端浏览器不走） |

**改动**（细节见 `01-text-material.md`）

1. 重写 `compositeAtlas` 通道写入为 D2 契约（B=距离、G=覆盖、A=0x80\|slot<<3、R=255），u32 与 fallback 两分支同义。
2. `textCoverAt` 改读 `.g`；`textSlotAt` 去掉 `+0.5`。
3. `textMatFor` 基色覆盖加 chroma 门控 + 材质优先（D3）。
4. `textHeightAt` 补 `+heightOffset` 项（D4）。
5. 修订 `test-text-atlas-contract.cjs`：断言 B=距离（非 255）、G=覆盖、A 解包 slot 干净、距离随 EDT 变化。

**验收**：A1/A2 + `test-text-atlas-contract.cjs` 修订后全绿。

### G2 · 平涂阴影显示并随光伸缩（问题 2）

**根因**

| # | 位置 | 现象 |
| --- | --- | --- |
| ②-1 | `index.html:833-834`（主 Pass）、`:777-778`（预览 Pass） | `if (a<=0.004) return` 在平涂阴影分支**之前**把字形外像素整体丢弃；拖影要画在字形外 → 阴影永远不可达 |
| ②-2 | `index.html:695`（`textShadowTrace` 采样 `.a`）、`:860`（`1.0-a`） | 把打包后的 A 通道当 0..1 覆盖度采样 → 硬边、亮度错 |
| ②-3 | `js/exporter.js:441-447` | 导出文本 Pass 从不下发 `uTextShadow*`/`textMatUniforms` → 导出阴影只吃默认值 |

**改动**（细节见 `02-flat-shadow.md`）

1. 重排主 Pass/预览 Pass 控制流：`a<=0.004` 早退仅作用于材质/轮廓；槽 7 或 `uTextShadowOn>0.5` 时字形外像素继续算 `textShadowMask` 并输出 `max(a, shadow)`。
2. `textShadowTrace`/`textCoverAt` 改用 G 通道覆盖度（与 G1 共用 D2 契约）。
3. `exporter.js` 补 `textMatUniforms` + `textShadow.params` 下发。

**验收**：A3 + `test-text-shadow.cjs` 增补「片元控制流：平涂分支的 `textShadowMask` 调用不受 `a<=0.004` 早退拦截」断言。

### G3 · 文本拖拽边界与图案/底板/整体一致（问题 3）

**根因**

| # | 位置 | 现象 |
| --- | --- | --- |
| ③-1 | `js/text-layers.js:511-512` | `clampBox` 把 rect 钳到 `x/y ∈ [-1,2]`，允许把框/字形拖出画布 0..1 |
| ③-2 | `js/text-bake.js:645-646` + `index.html:829-831` | 出界像素在烘焙层与片元层被两处 0..1 硬裁剪 → 字被切 |
| ③-3 | `js/main.js:2033-2034`（图案/底板/整体用 `dragLayers` 钳 ±2048px） vs `js/main.js:1497/1714/1823/1835`（文本三路径只 `clampBox`） | 文本缺少与图案/底板/整体同级的边界钳制 |

**改动**（细节见 `03-text-drag-bounds.md`）

1. 新增 `NS.textExtent.clampToCanvas(rect, rotation)`（或同义纯函数）：用 `boxRect` 求旋转 AABB，越界量回写 `rect`，钳到 0..1。
2. 在 `updateBoxGesture`（`:1823/:1835`）、`nudgeSelectedBoxes`（`:1714`）、`dragTextLayer`（`:1497`）三处 `clampBox` 后追加 `clampToCanvas`；缩放手势 `selection-overlay.js:637-653` 结果也钳制。
3. 不直接改死 `clampBox` 的 `-1..2`（保留大框语义）。

**验收**：A4 + `test-text-extent.cjs` 增补 `clampToCanvas` 边界断言。

### G4 · 文本按裁切基准整体切割（问题 4）

**根因**

| # | 位置 | 现象 |
| --- | --- | --- |
| ④-1 | `js/renderer.js:608-609`（`uBaseSdfTex`）、`:625-626`（`uBaseInnerTex`） | 只写 `filter`+`baseFilter`，**从不写 `textFilter`/`previewFilter`** → 文本 Filter 恒采样 WHITE → `sharedClipDist` 恒正 → 文本三档裁切全部失效 |
| ④-2 | `js/exporter.js:375` | 导出侧 `uBaseSdfTex` 未绑 `exportTextFilter`（inner 已绑 `:424-428`）→ 导出 `clipMode=0` 不裁文本、`clipMode=1` 裁文本，与预览不一致；环字跨边框带被内接形整段切掉 → 「逐字消失」观感 |

> 说明：文本 atlas 是**整画布合成**（`text-bake.js:566-706`），片元无逐字 discard；「逐字消失」非烘焙机制，而是导出+inner 在离散环字上的表现。

**改动**（细节见 `04-text-clip-mode.md`）

1. `setBaseTexture` 增写 `textFilter.uniforms.uBaseSdfTex` + `previewFilter.uniforms.uBaseSdfTex`。
2. `setBaseInner` 增写 `textFilter.uniforms.uBaseInnerTex` + `previewFilter.uniforms.uBaseInnerTex`。
3. `exporter.js` 增写 `exportTextFilter.uniforms.uBaseSdfTex`。
4. 抽共用 helper 处理 destroy/复用，避免导出纹理泄漏。

**验收**：A5 + `test-clip.cjs`/`test-base-sdf.cjs` 增补「四套 filter 均绑定底座裁切纹理」断言。

---

## 6. 测试矩阵

| 类型 | 覆盖 | 工具/命令 | 通过标准（数字） | 频率 |
| --- | --- | --- | --- | --- |
| 单元（通道契约） | atlas B=距离/G=覆盖/A=slot 往返 | `node test-text-atlas-contract.cjs`（修订） | 0 失败；距离随 EDT 变化（变异系数 >0.3） | 每次提交 |
| 单元（阴影公式） | `project()` + 片元控制流 | `node test-text-shadow.cjs`（增补） | 0 失败；阴影调用点不受 `a<=0.004` 早退拦截 | 每次提交 |
| 单元（边界） | `clampToCanvas` 边界钳制 | `node test-text-extent.cjs`（增补） | 0 失败；AABB ∈ [0,1] | 每次提交 |
| 单元（裁切绑定） | 四套 filter 底座纹理绑定 | `node test-clip.cjs` + `test-base-sdf.cjs`（增补） | 0 失败 | 每次提交 |
| 静态（片元契约） | 无 `uTextTex` 越界采样、uniform 预算、GLSL ES1.00 | `node test-shader-syntax.cjs` | 0 失败；vec < 200；sampler ≤ 9 | 每次提交 |
| 真机编译 | GLSL 语义 | `node scripts/verify-shader.cjs --run` 或浏览器「渲染自检」 | `COMPILE_OK` | 每次改片元 |
| 像素回归 | 材质 ΔE、阴影方位/长度、裁切一致性 | `scripts/text-light-regression.mjs`（复用 CDP） | A1/A3/A5 阈值 | 每阶段门 |
| 回归 | 54 套既有 + 新增 | `node test-*.cjs` | 全绿 | 每次提交 |

基准样例（固定 fixture，写进 `scripts/fixtures/text-light.json`）：

1. `B1-materials`：同一层 6 框材质 1..6，与图案层同材质并排 → A1/A2；
2. `B2-flat-shadow`：槽 7，字号 200，方位 225°/仰角 45° → A3；
3. `B3-drag-bounds`：文本框拖到 4 方向极限 → A4；
4. `B4-clip`：clipMode solid/inner/none 三档 + 环字跨边框 → A5。

---

## 7. 性能预算

> 基线在 S0 由性能 owner 用 `Badge.debug.perf` 实测登记（同机、同 fixture、5 次取中位数），未填基线不得进阶段门。本轮改动均为「通道重写 + 控制流重排 + 纹理补绑」，**不新增纹理单元、不新增采样次数上限**，预期性能无回退。

| 测量点 | 基线 | P50 目标 | P95 目标 | 测量方式 |
| --- | --- | --- | --- | --- |
| `compositeAtlas`（6 框 2048） | S0 登记 | ≤ max(基线×1.05, 32ms) | ≤ max(基线×1.15, 45ms) | `performance.now()` |
| 文本 Pass GPU（1920×1080） | S0 登记 | ≤ max(基线×1.05, 2.0ms) | ≤ max(基线×1.15, 3.0ms) | CPU 提交时间 |
| 一次 `refreshBox`（字号 96） | S0 登记 | ≤ max(基线×1.05, 80ms) | ≤ max(基线×1.15, 150ms) | 同上 |

**判定规则**：任一 P95 超过目标 1.2 倍即阶段门不通过；P50 超标 1.5 倍必须写明原因。通道重写（B/G 换位）零额外开销；阴影重排只在槽7分支多一次 `max(a,shadow)` 合成，属 O(1)。

---

## 8. 风险登记册

| 编号 | 风险 | P | I | 分数 | 触发信号 | 缓解 | 兜底 | Owner |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| R1 | 通道契约重写导致旧纹理缓存/旧快照语义漂移 | 2 | 4 | 8 | `test-text-atlas-contract` 失败、材质槽错乱 | 写入侧强位掩码；测试锁死两侧成对；签名含通道版本 | 载入时强制重烘一次 atlas | 渲染 |
| R2 | 阴影重排后平涂字「加粗一圈」观感回归 | 2 | 3 | 6 | 用户反馈阴影糊成一团 | `textShadowTrace` 改用 G 覆盖度 + 步进衰减不变 | `uTextShadowOn=0` 或 `blur=0`（4 步） | 渲染 |
| R3 | `clampToCanvas` 让大框/环字无法定位（框>画布时） | 2 | 3 | 6 | 大框无法拖到期望位置 | 框 AABB 大于画布时按「对齐一边」钳制，不强制收缩 | 大框提示 + 允许 `.box-off` 手动输入坐标 | 交互 |
| R4 | 裁切纹理补绑后文本在底座外被硬切（无软过渡） | 2 | 2 | 4 | 文本裁切边缘锯齿 | 与图案层同式（共用 `sharedClipDist`），观感一致 | 切 `clipMode=none` 关闭 | 渲染 |
| R5 | 导出 inner 纹理生命周期泄漏 | 1 | 2 | 2 | 连续导出后 GPU 纹理增长 | 抽共用 helper 统一 destroy/复用 | 导出后强制 `destroy(true)` | 导出 |

≥6 分风险：R1、R2、R3 —— 阶段门必须复核。

---

## 9. DoD 与阶段门

### 9.1 通用 DoD（每任务都要满足）

1. 改动可复现（截图/命令输出附任务卡「证据」栏）；
2. 有测试且先失败后通过（TDD），新增/修订测试进 `node test-*.cjs`；
3. 旧快照可载入；`test-text-serialize.cjs`/`test-text-schema-v3.cjs` 全绿；
4. 无死代码（被替换分支删除并注释）；
5. 文档同步：`README.md`、`js/help.js`、本方案 `实施状态.md`；
6. `git diff --check` 干净；文件 UTF-8；`index.html` 元素 id 唯一。

### 9.2 阶段门

| 阶段 | 必须通过 | 阻断条件 | 签字人 |
| --- | --- | --- | --- |
| S0 | 性能 4 点基线与 4 张基准图登记 | 基线未登记 | QA |
| S1 | A1/A2；`test-text-atlas-contract` 修订后全绿；GLSL `COMPILE_OK` | ΔE 超阈值；GLSL 编译失败 | 主控 + 渲染 |
| S2 | A3；`test-text-shadow` 增补全绿 | 阴影仍不显示/方向或长度超标 | 主控 + 渲染 |
| S3 | A4；`test-text-extent` 增补全绿 | 文字仍被截断或拖出界 | 主控 + 交互 |
| S4 | A5；`test-clip`/`test-base-sdf` 增补全绿 | 文本与图案裁切边界不一致 | 主控 + 渲染 |
| S5 | 54 套全绿 + 新增 4 套；导出 2048/4096 正常 | 任一不达标 | 主控 |

---

## 10. 演示脚本（10 分钟）

| 时间 | 动作 | 预期 | 失败兜底 |
| --- | --- | --- | --- |
| 0:00 | 打开页面，新建文本层「徽章梦想家 2026」 | 文字出现、第一屏完整可见 | 无文字 → 看渲染自检日志 |
| 0:30 | 材质槽依次选 铜/银/金/铂金/钻石/全息 | 每种都有倒角/浮雕/边缘高光，颜色 = 材质基色（ΔE≤4），不再「平面亮片」 | 勾掉/勾上「材质光照」对比 |
| 2:30 | 选「平涂」；把光照拖到左下 45° | 拖影出现在文字右下、方向与光源反向、长度可测 | `uTextShadowOn` 检查 |
| 4:00 | 仰角从 90° 拉到 30° | 拖影由短变长、封顶 120px | 对照 `02-flat-shadow.md` |
| 4:30 | 拖文本框往四方向顶到极限 | 文字内容盒永不越画布 0..1，不切字 | 查 `clampToCanvas` |
| 6:00 | 开底座，切裁切基准 solid→inner→none | 文本与图案在同一基准被同一道边界切割；inner 下边框带内文字整段消失（非逐字跳） | 查 `uBaseSdfTex`/`uBaseInnerTex` 绑定 |
| 8:00 | 导出 PNG 2048 | 导出与预览一致（含阴影、裁切、材质） | 对比 normalizeExport 前后 |

---

## 11. 交付物清单

| 交付物 | 计划路径 | Owner | 验收 |
| --- | --- | --- | --- |
| 总册 | `00-master.md` | 主控 | 本文件通过评审 |
| 分册 01–04 | `01-text-material.md` … `04-text-clip-mode.md` | 各域 | 每册有根因表/改动表/验收阈值 |
| 角色与接口 | `roles.md` | 主控 | 接口签名与总册 §3 一致 |
| 任务卡 | `p0-task-cards.md` | 主控/QA | 每卡含根因/文件/步骤/验收/测试 |
| 通道契约修复 | `js/text-bake.js` + `index.html`（`textDistAt/textCoverAt/textSlotAt`） | 渲染 | A1/A2 + 修订测试 |
| 材质基色门控 | `index.html`（`textMatFor`）+ 可能 `js/ui.js` | 渲染 | A1 |
| 阴影重排 | `index.html`（文本/预览 Pass 控制流） | 渲染 | A3 |
| 导出下发 | `js/exporter.js` | 导出 | A3 + 导出一致 |
| 拖拽边界 | `js/text-extent.js`（`clampToCanvas`）+ `js/main.js`/`js/selection-overlay.js` | 交互 | A4 |
| 裁切补绑 | `js/renderer.js` + `js/exporter.js` | 渲染 | A5 |
| 测试 | 新增/修订 `test-text-atlas-contract`/`test-text-shadow`/`test-text-extent`/`test-clip`/`test-base-sdf` | QA | 54+ 套全绿 |
| 状态记录 | `实施状态.md` | 主控 | 每阶段门后更新 |

---

## 12. 待确认（集中，正文不得默认取值开工）

| # | 问题 | 建议默认 | 影响 |
| --- | --- | --- | --- |
| Q1 | 槽 1..6 显式材质是否默认「材质基色优先」（不被填充色覆盖） | 是（材质优先），与「材质与图案层一致」目标对齐 | A1 判定口径 |
| Q2 | 平涂阴影是否对「材质字（槽1..6）」也默认开启轻投影 | 否（沿用 `lightOn` 默认关），本轮只修槽7平涂阴影 | 范围 |
| Q3 | 拖拽边界用「框旋转 AABB」还是「实际字形包围盒（layout bounds）」 | 先用框旋转 AABB（`boxRect`），环字/溢出用 layout bounds 作增强 | A4 精度 |
| Q4 | 文本超出底座边界（`clipMode=none` 已关裁切）时是否仍允许拖出画布 | 否（画布 0..1 是硬边界，与图案/底板/整体一致） | G3 语义 |

---

## 13. 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-28 | 首版：四条根因锁定（通道契约/阴影控制流/拖拽边界/裁切补绑）、D1–D8、契约、测试、风险、阶段门、演示、交付物 |

> 本册只做设计，不改应用代码。按 S0→S1→…执行，每阶段结束用第 9 章验收。
