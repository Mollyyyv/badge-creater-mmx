# Task 3 评审 — 区域贴图声明与上传（uIdTex + uRegionColorTex）

## 结论

- **Spec：✅ 合规**（brief 四处改动逐项落实，无遗漏；仅一处字面级偏离，属无害超集，见 Minor-1）
- **质量：通过**（alphaMode 全 NPM 一致、旧纹理 destroy 无泄漏、底板 Pass 未被误改、未发现功能 bug；1 个潜伏型 Minor 供 T4 关注）

---

## A. Spec 合规（逐项）

### 1. index.html
- **script include regionize.js** — ✅ 正确。位于 `js/region-fill.js` 之后、`js/materials.js` 之前，早于 `js/main.js`，满足「早于 main.js」。
- **片元两个 sampler 声明** — ✅ 正确。紧邻 `uPaintTex` 之后、`uniform float uPaintOn;` 之前，仅两条 `uniform sampler2D uIdTex; / uRegionColorTex;` + 一段注释，未写任何采样/材质逻辑。未改 SDF/EDT 片元算法。

### 2. renderer.js
- **模块级变量 regionIdTexture / regionColorTexture** — ✅ 顶部声明，紧邻 `paintTexture`。
- **init 中 WHITE 初始化** — ✅ 在 uPaintTex 初始化的同一 `[uniforms, baseUniforms].forEach` 内加 `u.uIdTex / u.uRegionColorTex = PIXI.Texture.WHITE`，仿照 uSdfTex/uPaintTex 注入方式（不写 createUniforms）。见 Minor-1。
- **setRegionTextures(idOut, colorOut)** — ✅ 完全仿照 setPaint（实测 setPaint 第 311 行 `if (paintTexture) { paintTexture.destroy(true); paintTexture = null; }`）：destroy 旧纹理 → `fromBuffer(..., {scaleMode:LINEAR, mipmap:ON, alphaMode:NPM})` → 赋 `filter.uniforms.uIdTex/uRegionColorTex`（无则 WHITE）。
- **挂 NS.renderer 导出** — ✅ `NS.renderer = { ..., setRegionTextures, ... }`。

### 3. exporter.js
- **模块级变量 exportRegionIdTexture / exportRegionColorTexture** — ✅ 顶部声明。
- **ensureExportRenderer WHITE 初始化** — ✅ 在 uPaintTex WHITE 的同一 `[patternUniforms, baseUniforms].forEach` 内加两条 WHITE。见 Minor-1。
- **exportPng 上传** — ✅ 严格按 brief：在 `exportFilter.uniforms.uPaintTex = ...` 之后，先 destroy 两张旧纹理，再按 `state.regionGraph` 用 `NS.regionize.idPixels / colorOverridePixels` 建 NPM 纹理并赋 `exportFilter.uniforms`。

### 4. main.js
- **applyRegionTextures() helper** — ✅ 与 brief 逐字一致（rg 为空传 null）。
- **loadSvg 调用** — ✅ 在 `state.regionGraph = NS.regionize.build(parsed, geom)` 成功后（try 内）、`await rebuildSdf()` 之前。
- **onClearSvg 调用** — ✅ 在 `state.regionGraph = null` 之后调用，回落白纹理。

## B. 任务质量

- **alphaMode NPM** — ✅ renderer（330/338 行）与 exporter（123/125 行）均用 `PIXI.ALPHA_MODES.NPM`，与 uSdfTex/uPaintTex 一致，避免预乘破坏 id(R+G 16bit)/覆盖色数据通道。
- **纹理泄漏（destroy 旧纹理）** — ✅ setRegionTextures 与 exportPng 均在重建前 destroy 旧纹理；setPaint 同款模式，无新增泄漏类。见 Minor-3。
- **NPM 一致性** — ✅ 两端全部 NPM，无混用。
- **底板 Pass 误改** — ✅ 未误改。对 baseUniforms/baseFilter 唯一改动是补两条 WHITE 初始化（沿用既有 forEach），无渲染逻辑改动，uPass=0 仍不采样这两张纹理。见 Minor-1。
- **bug** — 未发现功能级 bug。node --check 三文件实测退出码 0（见下）。regionize.js 已暴露 `idPixels/colorOverridePixels` 且返回 `{ pixels, res }`，与 fromBuffer 调用签名匹配。

---

## 逐条 Findings

- **[Minor-1]** exporter.js / renderer.js 的 WHITE 初始化写进既有 `[patternUniforms, baseUniforms].forEach`（exporter）与 `[uniforms, baseUniforms].forEach`（renderer），即 baseFilter/baseUniforms 也拿到 `uIdTex/uRegionColorTex = WHITE`。brief 字面只写「给 patternUniforms / filter.uniforms」，但「同一处」本就是遍历两组的 forEach、且「仿照 uSdfTex/uPaintTex 注入方式」天然覆盖两组。属无害超集：baseFilter 用同一份 frag（已含这两条声明），补 WHITE 反而避免 undefined；uPass=0 不采样，无功能影响。**不算偏离，仅记录。**

- **[Minor-2]** main.js loadSvg 的 catch 分支未复位区域纹理：若 `NS.regionize.build` 抛错（regionGraph 已置 null），`applyRegionTextures()` 不执行，renderer 会残留上一次 SVG 上传的 id/覆盖色纹理。T3 无采样逻辑，无可观察影响；onClearSvg 已显式回落白纹理。建议 T4 在 catch 分支也调用 `applyRegionTextures()`。**brief 忠实（brief 指定调用点在 try 内成功后），属 brief 级潜伏缺口，非实现偏离。**

- **[Minor-3]** 三处纹理无「应用级 teardown」destroy（renderer 的 regionIdTexture/regionColorTexture、exporter 的 exportRegionIdTexture/exportRegionColorTexture 均只在下次 set/export 时销毁）。与既有 paintTexture/exportPaintTexture 行为一致，不构成本任务新引入的泄漏；onClearSvg 已能回落并销毁。仅供参考。

- **[⚠️ Cannot verify from diff]** 浏览器真机自检（无控制台报错、`NS.shader.selfCheck()` 不报 sampler 超限）。本环境无 WebGL/浏览器，报告也已注明未执行。静态推断：两条 sampler 声明未被采样 → 编译器判 inactive，不占 sampler 单元，selfCheck 仅校验编译/链接且逻辑未变，预期通过；需父代理在真实浏览器复核。

---

## 验证记录（评审者实测）

- `node --check js/main.js js/renderer.js js/exporter.js` 三文件各自退出码 0（$LASTEXITCODE=0，无 stderr）—— 与报告一致。
- 提交 hash `4b797de9ac1889813f150a54121ae364901ecea4`，4 files changed，与 diff 一致。
- regionize.js 存在且暴露 `build / idPixels / colorOverridePixels`，返回 `{ pixels: Uint8Array, res: number }`，与 `fromBuffer(pixels, res, res, ...)` 匹配。
