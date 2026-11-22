# Task 3 brief — 区域贴图声明与上传（uIdTex + uRegionColorTex）

P1 第 3 个任务：让区域 id 贴图(uIdTex)与区域颜色覆盖贴图(uRegionColorTex)在预览与导出两端**声明 + 上传**。本任务只声明+上传，**不写片元采样/材质/高度逻辑**（那是 T4）。

## 改动文件与精确内容

### 1. index.html
(a) 底部脚本区，在 `<script src="js/region-fill.js"></script>` 之后加：
```html
<script src="js/regionize.js"></script>
```
（这是计划遗漏，本任务补上；regionize 运行时才用 albedo/sdf，加载顺序只需早于 main.js。）

(b) 片元着色器 uniform 声明区（`uPaintTex` 附近）加两个 sampler 声明（本任务不采样）：
```glsl
uniform sampler2D uIdTex;
uniform sampler2D uRegionColorTex;
```

### 2. js/renderer.js
- 顶部加两个模块级变量 `regionIdTexture / regionColorTexture`。
- 在 `uPaintTex` 被初始化为 PIXI.Texture.WHITE 的同一处，把 `filter.uniforms.uIdTex`、`filter.uniforms.uRegionColorTex` 也初始化为 PIXI.Texture.WHITE（`uIdTex/uRegionColorTex` 不写进 createUniforms，仿照 uSdfTex/uPaintTex 的注入方式）。
- 新增 `setRegionTextures(idOut, colorOut)`：destroy 旧纹理，`PIXI.Texture.fromBuffer(pixels, res, res, {scaleMode:LINEAR, mipmap:ON, alphaMode:NPM})` 建新纹理，赋给 `filter.uniforms.uIdTex / uRegionColorTex`（无则 WHITE）。完全仿照现有 `setPaint(out)` 写法。
- 把 `setRegionTextures` 挂到 `NS.renderer` 导出对象。

### 3. js/exporter.js
- `ensureExportRenderer()` 里（uPaintTex 初始化为 WHITE 的同一处），给 patternUniforms 加 `uIdTex/uRegionColorTex = PIXI.Texture.WHITE`。
- `exportPng()` 里，在现有 uPaintTex 上传之后加：
```js
if (exportRegionIdTexture) { exportRegionIdTexture.destroy(true); exportRegionIdTexture = null; }
if (exportRegionColorTexture) { exportRegionColorTexture.destroy(true); exportRegionColorTexture = null; }
if (state.regionGraph) {
  const idOut = NS.regionize.idPixels(state.regionGraph);
  exportRegionIdTexture = PIXI.Texture.fromBuffer(idOut.pixels, idOut.res, idOut.res, { scaleMode: PIXI.SCALE_MODES.LINEAR, mipmap: PIXI.MIPMAP_MODES.ON, alphaMode: PIXI.ALPHA_MODES.NPM });
  const cOut = NS.regionize.colorOverridePixels(state.regionGraph);
  exportRegionColorTexture = PIXI.Texture.fromBuffer(cOut.pixels, cOut.res, cOut.res, { scaleMode: PIXI.SCALE_MODES.LINEAR, mipmap: PIXI.MIPMAP_MODES.ON, alphaMode: PIXI.ALPHA_MODES.NPM });
}
exportFilter.uniforms.uIdTex = exportRegionIdTexture || PIXI.Texture.WHITE;
exportFilter.uniforms.uRegionColorTex = exportRegionColorTexture || PIXI.Texture.WHITE;
```
（顶部再补两个模块级变量 `exportRegionIdTexture / exportRegionColorTexture`。）

### 4. js/main.js
- 新增 helper（放在 applyPaint 附近）：
```js
function applyRegionTextures() {
  const rg = state.regionGraph;
  NS.renderer.setRegionTextures(
    rg ? NS.regionize.idPixels(rg) : null,
    rg ? NS.regionize.colorOverridePixels(rg) : null
  );
}
```
- `loadSvg()` 里 regionGraph 构建成功后（T2 加的 try/catch 内、rebuildSdf 之前）调用 `applyRegionTextures();`。
- `onClearSvg()` 里清空 regionGraph 后调用 `applyRegionTextures();`（上传 null → 白纹理）。

## 验证
- `node --check js/main.js js/renderer.js js/exporter.js` 全过（退出码 0）。
- 浏览器：打开 index.html 无控制台报错、着色器自检通过（`NS.shader.selfCheck()` 不报新 sampler 超限）。真机采样效果 T4 才可见，本任务只需「无报错 + 上传路径正确」。

## 约束
- 不派 subagent；不改 EDT/SDF 算法；改动最小、仿照 setPaint 既有写法。
- 片元只加两个 sampler 声明，不写任何采样/材质逻辑。

## 报告契约
完整报告写 C:\Users\mumuxi\Desktop\徽章生成器-伪3D\.superpowers\sdd\2026-11-22_P1区域级编辑实施计划\task-3-report.md；返回只含：状态、提交 hash、node --check 结果、浏览器自检结果、疑虑。
