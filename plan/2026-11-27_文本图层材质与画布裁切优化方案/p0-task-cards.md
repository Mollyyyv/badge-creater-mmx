# p0-task-cards.md · 首批可立即开工的任务卡

> 父文档：`00-master.md`（唯一真源）。分册：`01-text-frame.md` / `02-text-material.md` / `03-flat-shadow.md` / `04-design-features.md`。
> 卡格式：编号 / 名称 / 阶段 / Owner / 依赖 / 并行 / 失败测试 / 改动 / 证据 / 验收 / 预估。
> **执行纪律**：每卡先写失败测试（红）→ 最小实现（绿）→ 交接清单 → 提交；一卡一提交，提交信息 `feat(text): S1-2 atlas 全域合成`。

---

## 阶段总览

| 阶段 | 卡片 | 人日合计 |
| --- | --- | --- |
| S0 | S0-1 基线登记 | 0.5 |
| S1 | S1-1 ~ S1-6 | 2.75 |
| S2 | S2-1 ~ S2-6 | 3.0 |
| S3 | S3-1 ~ S3-4 | 2.5 |
| S4 | S4-1 ~ S4-5 | 4.0（S4-1 1.0 + S4-2 0.5 + S4-3 0.75 + S4-4 0.75 + S4-5 1.0） |
| S5 | S5-1 ~ S5-4 | 2.5 |
| — | 实施小计 | **15.25**（S0 0.5 / S1 2.75 / S2 3.0 / S3 2.5 / S4 4.0 / S5 2.5；取整 15.5；另 2.5 人日为 LEAD 评审/文档/ADR，总计 **18.0**，与总册 §0 一致） |

---

# S0 · 基线登记（先做，任何阶段门都依赖它）

## S0-1 · 性能与像素基线登记

| 项 | 内容 |
| --- | --- |
| 阶段 | S0 |
| Owner | QA |
| 依赖 | 无 |
| 并行 | 可与其他卡并行（只读） |
| 做什么 | ① 用 `scripts/ui-smoke.mjs` 的 CDP 客户端写 `scripts/text-light-regression.mjs` 骨架（只做「加载页面 → 注入 fixture → 截屏」）；② 采集 5 个性能点（总册 §7）5 次中位数，写进本卡「基线」表；③ 采集改动前 B1–B6 的 6 张基准截图，存 `.tmp/text-light/baseline/` |
| 失败测试 | 无（基线卡） |
| 证据 | 基线表 + 6 张 PNG + `Badge.debug.perf` 原始 JSON |
| 验收 | 总册 §7 的「基线」列被填满；`Badge.debug.perf` 存在且包含 5 个键 |
| 预估 | 0.5 人日 |

---

# S1 · 画布全域显示（G1）

## S1-1 · `js/text-extent.js` 纯函数模块

| 项 | 内容 |
| --- | --- |
| 阶段 / Owner / 依赖 / 并行 | S1 / APP / 无 / 可与 S1-2、S1-3 并行 |
| 失败测试 | `test-text-extent.cjs`：空层 → null；单框（无旋转）→ AABB = rect；旋转 45° 的方形框 → 半边长 `(w+h)/2·0.7071`；隐藏层/隐藏框默认不参与；`includeHidden` 参与；`unionAll([])` → null、`unionAll` 丢弃 null；`overlaps` 相离/相接/相交/eps；`viewRect([2,2],[0.25,0.25])` → `{x0:-0.125, y0:-0.125, x1:0.375, y1:0.375}` |
| 改动 | 新建 `js/text-extent.js`（`NS.textExtent`），`index.html` 在 `text-atlas.js` 之后引入 |
| 证据 | `node test-text-extent.cjs` 输出 |
| 验收 | 0 失败；模块无 `document`/`window.Badge.renderer` 依赖（静态断言） |
| 预估 | 0.5 人日 |

## S1-2 · atlas 全域合成（去掉 0..1 内容裁剪）

| 项 | 内容 |
| --- | --- |
| 阶段 / Owner / 依赖 / 并行 | S1 / APP / S1-1 / 与 S1-3、S1-4 并行 |
| 失败测试 | `test-text-bake-v3.cjs` 修订：把「框跨出 0..1 域外不写入」反转为「域外仍写入，仅越出画布像素丢弃」；新增「框完全在画布外（x=1.2）→ atlas 全空但 `alphaCount=0`，不抛错」；新增「签名包含 res」 |
| 改动 | `js/text-bake.js#compositeAtlas`：删除 `bx/by` 0..1 判定；`sig` 增加 `res` 与 `maxAreaRatio` 标记；注释改为「atlas = 画布」 |
| 证据 | 测试输出 + 浏览器：框拖到画布右缘外，文字可见 |
| 验收 | `test-text-bake-v3` 全绿；V1-2 通过 |
| 预估 | 0.5 人日 |

## S1-3 · 片元边界对齐（`sharedClipDist`）

| 项 | 内容 |
| --- | --- |
| 阶段 / Owner / 依赖 / 并行 | S1 / RND / 无 / 与 S1-2 并行（改不同文件） |
| 失败测试 | `test-shader-syntax.cjs`：新增「`sharedClipDist(` 定义 1 次、调用 ≥3 次（文本/预览/图案）」；「文本 Pass 注释含『画布域』」；保留「`badgeUv` 0..1 判定存在」；「`baseSolidDist(texture2D(uBaseSdfTex` 在文本/预览 Pass 内不再直接出现」 |
| 改动 | `index.html`：新增 `sharedClipDist()`；文本 Pass/预览 Pass/图案 Pass 三处 `uBaseClip` 段改调用；文本 Pass 的边界注释改写 |
| 证据 | `node scripts/shader-compile-check.cjs` + 浏览器「渲染自检」日志 `COMPILE_OK` |
| 验收 | 静态断言全绿；`COMPILE_OK`；V1-3 通过 |
| 预估 | 0.5 人日 |

## S1-4 · 取景与找回（`fit` 含文本 + 定位胶囊 + 空白拖拽）

| 项 | 内容 |
| --- | --- |
| 阶段 / Owner / 依赖 / 并行 | S1 / APP + INT / S1-1 / 与 S1-5 并行 |
| 失败测试 | `test-shader-syntax.cjs` **不适用**；新增到 `test-text-extent.cjs`：「`viewRect` 与片元同式（JS 复算 `badgeUv`）」；`test-ui-shell.cjs`：「`#text-locate` 元素存在」「`updateTextLocateHint` 被 `sync` 调用」 |
| 改动 | `js/main.js`：`layerExtent()` 并入 `NS.textExtent.contentExtent`（`state.textFitExtent !== false`）；`sync()` 末尾调 `NS.ui.setTextLocateHint(...)`；空白点击分支改为「文本盒与视口无交集时启动整层拖拽」；`state.textFitExtent = true` 默认。`js/renderer.js`：`getViewUniforms()`。`js/ui.js` + `index.html`：画布右下「定位到文字」胶囊（`.locate-pill`）与 `setTextLocateHint` |
| 证据 | 浏览器：B2 放大 3× 后点击胶囊 → 截图 |
| 验收 | V1-1、V1-4、V1-5 通过 |
| 预估 | 0.5 人日 |

## S1-5 · atlas 分辨率改为字号驱动

| 项 | 内容 |
| --- | --- |
| 阶段 / Owner / 依赖 / 并行 | S1 / APP / 无 / 与 S1-6 并行 |
| 失败测试 | `test-text-atlas.cjs` 修订：`resolveTextAtlasRes([], 4096) === 2048`（保持）；`[{rect:{w:1.24,h:0.85}, fontSize:400}] → 1024`（新语义）；`[{rect:{w:2,h:2}, fontSize:64}] → 1024`（框宽无关）；`[{rect:{w:0.2,h:0.1}, fontSize:300}] → 1024`；`[...], 1024) === 1024`（低配） |
| 改动 | `js/text-atlas.js#resolveTextAtlasRes`（见 01 册 §5.2） |
| 证据 | 测试输出 |
| 验收 | 全绿；浏览器大字号文字边缘不糊（B3 截图目视） |
| 预估 | 0.25 人日 |

## S1-6 · 选框语义与超大框保护

| 项 | 内容 |
| --- | --- |
| 阶段 / Owner / 依赖 / 并行 | S1 / INT + APP / S1-2 / 与 S1-5 并行 |
| 失败测试 | `test-ui-shell.cjs`：「`.box-off` 样式存在」；`test-text-bake-v3.cjs`：「`maxAreaRatio` 超限框被跳过（`compositeAtlas` 返回 `skipped:1`）」 |
| 改动 | `js/selection-overlay.js#outside()` 与 `applyEl`（`.outside` 只用于「远离画布」、新增 `.box-off` 虚线）；`css/style.css` 两条规则；`js/main.js#rebuildAtlas` 面积预检 + toast |
| 证据 | 浏览器：框在画布边缘外时的选框截图 |
| 验收 | V1-8（无文本层 B5 逐像素不变） |
| 预估 | 0.5 人日 |

**S1 门（M2）**：V1-1 ~ V1-8 全过 + `test-text-extent` / `test-text-bake-v3` / `test-text-atlas` / `test-ui-shell` 全绿。

---

# S2 · 材质闭环（G2）

## S2-1 · LUT v2（INHERIT 槽）

| 项 | 内容 |
| --- | --- |
| 阶段 / Owner / 依赖 / 并行 | S2 / DATA / S1 门 / 与 S2-2 并行 |
| 失败测试 | `test-text-material.cjs`（新）：「`regionLutPixels(null)` 缺参抛 TypeError」；「`regionLutPixels(null, gold)` 第 1 行 s=7 的 5 个 texel 与 gold 打包值一致」；「独立解码器对 s=1..7 往返误差在量化步长内」；「`test-materials.cjs` 原 354 项 + 新 1 项」 |
| 改动 | `js/regionize.js#regionLutPixels(rg, liveMat)`；`js/main.js:1757`、`js/exporter.js:367`、`test-materials.cjs:96` 三处补参 |
| 证据 | 两份测试输出 |
| 验收 | A5 通过；`test-materials` 全绿 |
| 预估 | 0.5 人日 |

## S2-2 · 片元 `texelToMat` 单点 + `matInherit`

| 项 | 内容 |
| --- | --- |
| 阶段 / Owner / 依赖 / 并行 | S2 / RND / 无（可与 S2-1 并行，签名在 roles.md 冻结） / 与 S2-3 并行 |
| 失败测试 | `test-shader-syntax.cjs`：「`Mat texelToMat(` 定义 1 次」；「`matRegion` 函数体 ≤ 10 行且调用 `texelToMat`」；「`matInherit()` 存在且使用 `matLutFetch(7.0` 」 |
| 改动 | `index.html`：抽 `texelToMat(a,b,c,d,e,metalFill)`；`matRegion` 改 3 行；新增 `matInherit()`；`Mat` 构造的 `metalFill` 由调用方显式传入 |
| 证据 | `COMPILE_OK` + 静态断言 |
| 验收 | 图案层六材质观感与改动前逐像素一致（V2-1 的图案侧基线） |
| 预估 | 0.5 人日 |

## S2-3 · `frameUniforms` + `setLightProvider`

| 项 | 内容 |
| --- | --- |
| 阶段 / Owner / 依赖 / 并行 | S2 / APP / S1 门 / 与 S2-2 并行 |
| 失败测试 | `test-shader-syntax.cjs`（或新 `test-frame-uniforms.cjs`）：`frameUniforms` 只写 6 个键（黑名单断言：不含 `uLightIntensity` 等）；`renderer.tick` 调用它；`main.sync` 调用它；`exporter` 调用它 3 次 |
| 改动 | `js/shader.js#frameUniforms`；`js/renderer.js#tick` + `setLightProvider`；`js/main.js` 注入 provider 并在 `sync()` 末尾调用；`js/exporter.js` 三套过滤器调用 |
| 证据 | 浏览器：拖光照，文本与图案高光同时移动（截图两张） |
| 验收 | A4 前置：文本与图案的光照同源；风险 R2 的 B5 逐像素不变 |
| 预估 | 0.5 人日 |

## S2-4 · 文本 Pass 恢复 `shade` + `facetEnhance`（`textShade` 共用）

| 项 | 内容 |
| --- | --- |
| 阶段 / Owner / 依赖 / 并行 | S2 / RND / S2-2、S2-3 / 串行（依赖两者） |
| 失败测试 | `test-shader-syntax.cjs`：「`textShade(` 在文本 Pass 与预览 Pass 各出现 ≥1 次」；「`slot >= 6.5` 分支在两个 Pass 都在、且都在 `textShade` 之前」；「文本 Pass `slot` 钳位上限是 7.0」 |
| 改动 | `index.html`：`textShade` helper；两个 Pass 分流；预览 `facetEnhance` 的 `m0` 改 `TP.r*uTextDistUv*2048`；`uBoxMat` 支持 7 |
| 证据 | V2-1 并排截图（6 对）+ V2-5 拖拽前后 ΔE 报告 |
| 验收 | V2-1、V2-3、V2-5、V2-6 通过 |
| 预估 | 0.75 人日 |

## S2-5 · `uTextMatOn` / `uTextNormalKernel` / `uUnlit` 语义

| 项 | 内容 |
| --- | --- |
| 阶段 / Owner / 依赖 / 并行 | S2 / APP + RND / S2-4 / 与 S2-6 并行 |
| 失败测试 | `test-text-material.cjs`：`syncTextPass` 纯函数 — res 1024/2048/4096 → kernel 1.5/2.0/4.0；`matOn=false` → `uTextMatOn=0` |
| 改动 | `js/shader.js#syncTextPass` + `createUniforms`；`js/main.js#syncTextPass` 组装参数；`index.html` `uUnlit` 分支（D11） |
| 证据 | 单测 + 线稿预览六材质截图（V2-4） |
| 验收 | V2-2、V2-4、V2-7 通过 |
| 预估 | 0.5 人日 |

## S2-6 · UI（材质槽文案 + 材质渲染开关）与文案

| 项 | 内容 |
| --- | --- |
| 阶段 / Owner / 依赖 / 并行 | S2 / INT / S2-5（读同一 state） / 与 S2-5 并行 |
| 失败测试 | `test-ui-shell.cjs`：「`#chk-text-mat-on` 存在」；「材质槽 option 文案含『跟随图案层』与『平涂』」；`test-*-help`（或静态）：「`help.js` 文本条目含『跟随图案层』」 |
| 改动 | `js/ui.js` 下拉文案 + 复选框；`js/main.js` `applyParam('textMatOn')`；`js/help.js` 文案 |
| 证据 | 浏览器截图 |
| 验收 | 开关切换即时生效（不重烘） |
| 预估 | 0.25 人日 |

**S2 门（M3）**：A4/A5 + V2-1..V2-7 + `COMPILE_OK`。

---

# S3 · 平涂阴影与光照可视化（G3）

## S3-1 · `js/text-shadow.js` 纯函数 + 常量表

| 项 | 内容 |
| --- | --- |
| 阶段 / Owner / 依赖 / 并行 | S3 / APP / S2 门 / 与 S3-2 并行 |
| 失败测试 | `test-text-shadow.cjs`：`params()` 旧 key 换算（`{len:48}` → `lenMaxPx 48`、`{soft:16}` → `blur 0.4`、新 key 优先）；`project()` 四组输入（`[0,0,1]`→0、`[0,0.7071,0.7071]`→48 且 `dir [0,-1]`、`[0.5,-0.5,0.7071]`→48 且 `dir ≈[-0.7071,0.7071]`、`[0,0,1]` 退化方向）；`lenPx ≤ 120`；常量表与 `03-flat-shadow.md` §2.6 逐项相等 |
| 改动 | 新建 `js/text-shadow.js`；`index.html` 引入 |
| 证据 | 测试输出 |
| 验收 | 0 失败；A7 的数值表可被此测试独立复算 |
| 预估 | 0.5 人日 |

## S3-2 · 片元拖影 `textShadowTrace`

| 项 | 内容 |
| --- | --- |
| 阶段 / Owner / 依赖 / 并行 | S3 / RND / S2 门 / 与 S3-1 并行 |
| 失败测试 | `test-shader-syntax.cjs`：「`textShadowAt(` 删除」；「`textShadowTrace(` 在两 Pass 均出现」；「不含 `1.0 - uLightDir.z`」；「不含 `invSize`」；「`uTextShadowLen/Soft` 声明删除、新增 7 个键」 |
| 改动 | `index.html`：`textShadowTrace` + `textShadowProj` + 合成；两 Pass slot 7 分支；uniform 声明替换 |
| 证据 | `COMPILE_OK`；V3-1/V3-2 的 20 张截图 |
| 验收 | V3-1..V3-4、V3-7 通过 |
| 预估 | 1.0 人日 |

## S3-3 · state/UI（阴影参数与读数）

| 项 | 内容 |
| --- | --- |
| 阶段 / Owner / 依赖 / 并行 | S3 / INT + APP / S3-1 / 与 S3-2 并行 |
| 失败测试 | `test-ui-shell.cjs`：5 个新控件 id 存在且被 `updateTextShadowRow` 回填；`test-text-shadow.cjs`：`applyParam('textShadowLen')` 写 `maxLenRatio` 且 clamp 0..2 |
| 改动 | `js/main.js` `state.textShadow` 默认 + `applyParam` 分支；`js/ui.js` 控件与回填；`index.html` DOM |
| 证据 | 浏览器：拖滑块即时变化 |
| 验收 | V3-5、V3-6 通过 |
| 预估 | 0.5 人日 |

## S3-4 · 光照盘罗盘 + 阴影矢线 + 读数

| 项 | 内容 |
| --- | --- |
| 阶段 / Owner / 依赖 / 并行 | S3 / INT / S3-3 / 串行 |
| 失败测试 | `test-ui-shell.cjs`：「`#shadow-compass` 与 `#light-readout` 存在」；`test-text-shadow.cjs`：方位角/仰角由 `lightDirFromPointer` 反算的正确性（纯函数抽到 `js/lighting.js#azElFromPointer`） |
| 改动 | `js/lighting.js` 新增 `azElFromPointer`；`js/ui.js#drawLightDisk` 加罗盘与矢线；`index.html` DOM |
| 证据 | 浏览器四方向截图 |
| 验收 | V3-6 通过（读数/矢线/拖影对照） |
| 预估 | 0.5 人日 |

**S3 门（M4）**：A6/A7 + V3-1..V3-7 + 20 张基线归档。

---

# S4 · 设计能力（G4）

## S4-1 · 文字预设 v2

| 项 | 内容 |
| --- | --- |
| 阶段 / Owner / 依赖 / 并行 | S4 / DATA + INT / S3 门 / 与 S4-2 并行 |
| 失败测试 | `test-text-preset-v2.cjs`：6 套逐字段（`04-design-features.md` §1.3 表）；应用后 id 重编号、z 递增；序列化往返 |
| 改动 | `js/text-layers.js#createPresetsV2`；`js/ui.js` 模板区；`js/main.js` handler |
| 证据 | 测试 + 6 张应用截图 |
| 验收 | F1-1..F1-4 |
| 预估 | 1.0 人日 |

## S4-2 · 材质同步

| 项 | 内容 |
| --- | --- |
| 阶段 / Owner / 依赖 / 并行 | S4 / APP + INT / S3 门 / 与 S4-1 并行 |
| 失败测试 | `test-text-sync-material.cjs`：`applyTextOp({op:'syncMaterial',scope:'layer'|'all'})` 的模型层断言（F2-1..F2-4）；「只改 material/materialFx」 |
| 改动 | `js/main.js#applyTextOp` + `handlers.onSyncTextMaterial`；`js/ui.js` 两按钮；`js/context-menu.js` 菜单项 |
| 证据 | 测试 + 浏览器一次撤销恢复 |
| 验收 | F2-1..F2-5 |
| 预估 | 0.5 人日 |

## S4-3 · 轮廓细节（颜色图 A 三态）

| 项 | 内容 |
| --- | --- |
| 阶段 / Owner / 依赖 / 并行 | S4 / DATA + RND / S4-1（预设引用 outline） / 与 S4-2 并行 |
| 失败测试 | `test-text-outline.cjs`：`bakeBox` 外扩 `ceil(width·R/2048)` 像素、字面像素不变、颜色子图 A=128/255 分布；`boxShapeSig` 含 `outline` |
| 改动 | `js/text-layers.js`（字段/夹紧/签名）；`js/text-bake.js`（外扩）；`js/text-bake.js#compositeAtlas`（先轮廓后字面）；`index.html`（`isFace/isOutline`）；`js/ui.js`（控件） |
| 证据 | 测试 + F3-1..F3-4 截图 |
| 验收 | F3-1..F3-4 |
| 预估 | **0.75 人日**（原估 1.0，外扩在烘焙期完成、片元只多一个分支） |

## S4-4 · 轻量投影

| 项 | 内容 |
| --- | --- |
| 阶段 / Owner / 依赖 / 并行 | S4 / RND + INT / S3-2 / 与 S4-3 并行 |
| 失败测试 | `test-shader-syntax.cjs`：「`uTextShadowLightOn` 声明且出现在材质分支（`slot < 6.5`）」；`test-ui-shell.cjs`：「`#chk-text-shadow-light` 存在」 |
| 改动 | `index.html` 材质分支插入投影；`js/shader.js` uniform；`js/main.js`/`js/ui.js` 开关 |
| 证据 | F4-1..F4-4 |
| 验收 | F4-1..F4-4（`lightOn=false` 时 A4 不受影响） |
| 预估 | **0.75 人日**（原估 1.0，复用 `textShadowTrace` 且 4 步固定） |

## S4-5 · 动画预览 / 导出 + 缩略图按材质

| 项 | 内容 |
| --- | --- |
| 阶段 / Owner / 依赖 / 并行 | S4 / APP + INT / S2/S3 门 / 与 S4-1..S4-4 并行 |
| 失败测试 | `test-anim-export.cjs`（新）：`animFrameParams(k, fps, seconds, speedDegPerSec)` 纯函数（首帧 uTime=0、光向=起点；第 k 帧 uTime=k/fps；末帧 < seconds）；`layer-thumb` 的 `fillColor` 分支（material 0/1..6/7） |
| 改动 | 新建 `js/anim-export.js`（+ 极简 zip）；`js/renderer.js#setClockOffset`；`js/layer-thumb.js`；`js/layer-stack.js`；`js/ui.js` 控件 |
| 证据 | 测试 + F5-1..F5-4 + F6-1..F6-3 |
| 验收 | F5/F6 全部 |
| 预估 | 1.0 人日 |

**S4 门（M5）**：F1–F4 验收全过；F5/F6 随 S5。

---

# S5 · 收尾（导出、文档、迁移、全量回归）

## S5-1 · 导出对齐（4096 重烘 + frameUniforms + 取景含文本）

| 项 | 内容 |
| --- | --- |
| 阶段 / Owner / 依赖 / 并行 | S5 / EXP / S4 门 / 与 S5-2、S5-3 并行 |
| 失败测试 | `test-export-config.cjs` 扩展：「`exportPng` 调用 `frameUniforms` 3 次」「`textRes = res >= 2048 ? 4096 : res`」「导出取景含 `textExtent.contentExtent`」 |
| 改动 | `js/exporter.js` |
| 证据 | 2048/4096 导出 PNG + SSIM 报告 |
| 验收 | V1-6、V1-7；导出与预览 ΔE₀₀ P95 ≤ 6 |
| 预估 | 1.0 人日 |

## S5-2 · 快照迁移与回归

| 项 | 内容 |
| --- | --- |
| 阶段 / Owner / 依赖 / 并行 | S5 / DATA / S5-1（并行可做） / 与 S5-1 并行 |
| 失败测试 | `test-text-serialize.cjs`：旧快照（`textShadow:{len,soft}`、`material:7` 无 `materialFx`）载入后语义正确、往返 1:1 |
| 改动 | `js/text-layers.js`（materialFx 幂等）、`js/text-shadow.js`（旧 key 换算） |
| 证据 | 测试 + 旧快照载入截图 |
| 验收 | DoD 第 3 条 |
| 预估 | 0.5 人日 |

## S5-3 · 文档同步

| 项 | 内容 |
| --- | --- |
| 阶段 / Owner / 依赖 / 并行 | S5 / INT + LEAD / 与 S5-1、S5-2 并行 |
| 失败测试 | `test-ui-shell.cjs`：「`help.js` 文本条目包含新控件名（跟随图案层/材质渲染/轮廓/轻量投影/光照动画）」 |
| 改动 | `js/help.js`、`README.md`、本方案 `实施状态.md` |
| 证据 | diff |
| 验收 | DoD 第 5 条 |
| 预估 | 0.5 人日 |

## S5-4 · 全量回归与收口

| 项 | 内容 |
| --- | --- |
| 阶段 / Owner / 依赖 / 并行 | S5 / QA + LEAD / S5-1..S5-3 / 串行 |
| 失败测试 | — |
| 做什么 | `node test-*.cjs` 全量（39 套）；`scripts/text-light-regression.mjs` 6/6；`shader-compile-check` `COMPILE_OK`；性能 5 点复测；`git diff --check`、UTF-8、id 唯一 |
| 证据 | 全量输出 + 基准报告 + 性能表 |
| 验收 | 总册 §9.2 S5 |
| 预估 | 0.5 人日 |

---

## 依赖图（并行关系一览）

```
S0-1 ───────────────┐
                    ├─ S1-1 ─┬─ S1-2 ── S1-6 ─┐
                    │        ├─ S1-4 ◄─ S1-1   │
                    ├─ S1-5 (独立)              │
                    ├─ S1-3 (独立)              │
                    ▼                           ▼
              [S1 门 M2] ── S2-1 ──┐      S2-2 ──┐
                       S2-3 ───────┼─────── S2-4 ◄─┴─ S2-5 ── S2-6
                    ▼
              [S2 门 M3] ── S3-1 ──┐
                       S3-2 ◄──────┴─ S3-3 ── S3-4
                    ▼
              [S3 门 M4] ── S4-1 ──┐        S4-2 ──┐
                       S4-3 ───────┼──────── S4-4 ◄─┴─ S4-5
                    ▼
              [S4 门 M5] ── S5-1 ──┐   S5-2 ──┐   S5-3 ──┐
                       S5-4 ◄──────┴─────────┴───────────┘  (M6)
```

> 图中 `◄` 表示「依赖左侧卡片完成」；同一列内并列的卡片彼此无依赖、可并行。S1-3 与 S1-2 改不同文件（片元 vs `text-bake.js`），必须并行以缩短 S1。

---

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-27 | 首版：S0 1 卡 + S1 6 卡 + S2 6 卡 + S3 4 卡 + S4 5 卡 + S5 4 卡，共 26 卡 |
