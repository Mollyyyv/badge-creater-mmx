# 文本渲染与导出修复 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 消除大字号/布局提交后的浅色与网格，加入 0.55 拖动预览，并把导出扩展为 PNG/JPEG/WebP + 多通道保存。

**Architecture:** 先以纯函数固定自适应 atlas 分辨率，再让 `refreshBox`/`compositeAtlas` 共用该分辨率；文本法线新增 `uTextTexSize`；预览只改 alpha，松手重烘；导出新增配置纯函数与编码/保存分层。

**Tech Stack:** 纯前端 SPA、PixiJS 7.4.2、WebGL1 片元着色器、Node CJS 测试、headless Chrome CDP。

**Spec:** [`00-master.md`](00-master.md)、[`01-text-rendering.md`](01-text-rendering.md)、[`02-export.md`](02-export.md)

## Global Constraints

- 不引入构建步骤；`index.html` 直接 `<script>` 引入新文件。
- 保持 WebGL1：无 `dFdx/dFdy`、无 sampler 动态索引。
- 文本仍限制在 badge 0..1；不扩展画布。
- 4096 atlas 仅大文本按需；低配 GPU 降 2048/1024。
- 拖动 0.55 不得写入模型/历史；松手必须恢复 1。
- `file://` 不承诺自动下载；必须给可操作兜底。
- 每个任务先失败测试再实现，结束跑指定测试。

---

## 任务总览

| # | 任务 | 主要文件 | 依赖 | 验收 |
| --- | --- | --- | --- | --- |
| T0 | 复现与采样诊断 | `.tmp/cdp-text-large.mjs`（临时） | 无 | 记录 preview/commit/atlas 差异 |
| T1 | 自适应 atlas 纯函数 | `js/text-atlas.js`、`test-text-atlas.cjs` | 无 | 1024/2048/4096 单测 |
| T2 | 提交走自适应 atlas | `js/main.js`、`js/text-bake.js` | T1 | 大框不再降 1024 |
| T3 | 颜色图/合成 res 校验 | `js/text-bake.js`、`js/renderer.js` | T2 | color.res=res |
| T4 | 文本法线步长 | `index.html`、`js/renderer.js`、`js/exporter.js` | T2 | 大字号无网格 |
| T5 | 拖动 0.55 预览 | `js/main.js`、`js/renderer.js`、`js/selection-overlay.js` | T2 | 拖动 0.55，松手 1 |
| T6 | 导出配置纯函数 | `js/export-config.js`、`test-export-config.cjs` | 无 | 格式/尺寸/质量单测 |
| T7 | PNG/JPEG/WebP 编码 | `js/exporter.js`、`index.html`、`js/ui.js` | T6 | 3 格式可解码 |
| T8 | 多通道保存 | `js/exporter.js` | T7 | file:// 可用 |
| T9 | 回归/性能/文档 | 全套 | T1–T8 | 22 套 + 新套全绿 |

---

## T0 · 复现与采样诊断

**Files**
- Create: `.tmp/cdp-text-large.mjs`（临时，不提交）
- Read: `js/main.js:306-400`、`js/text-bake.js:325-360/481-560`、`index.html:534-557`

**Interfaces**
- Consumes: `window.Badge.debug`（`main.js:2556` 暴露 `atlas/baked/textUniforms`）
- Produces: `diagnosis.json` 与三张截图，供 T1/T4 定参

- [ ] **Step 1: 启动 headless Chrome，复现大字号**

```js
// .tmp/cdp-text-large.mjs（伪代码，沿用现有 CDP 工具）
await ev('document.getElementById("btn-layer-new-text").click()');
await ev(`(()=>{const t=document.getElementById('text-content');t.value='养兵千日';t.dispatchEvent(new Event('input',{bubbles:true}))})()`);
await ev(`(()=>{const n=document.getElementById('text-font-size');n.value='400';n.dispatchEvent(new Event('change',{bubbles:true}))})()`);
// 拖 SE 手柄到 2500px 宽（或直接 set state 后 refresh）
```

- [ ] **Step 2: 拖动中采样**

```js
const preview = await ev(`(()=>{
  const D=window.Badge.debug, l=D.state.textLayers[0], b=l.boxes[0];
  const baked=D.baked[l.id+':'+b.id] || null;
  return {rect:b.rect, baked:baked && {w:baked.w,h:baked.h}, atlas:D.atlas?.res,
    uni:D.textUniforms.uTextTex?.width, sdf:D.textUniforms.uSdfSize};
})()`);
```

- [ ] **Step 3: 松手后采样并截图**

```js
const after = await ev(`(()=>{const D=window.Badge.debug;return {
  atlas:D.atlas?.res, color:D.atlas?.color?.res,
  uni:D.textUniforms.uTextTex?.width, sdf:D.textUniforms.uSdfSize
}})()`);
await shot('large-preview.png');   // 拖动中
await shot('large-after.png');     // 松手后
```

- [ ] **Step 4: 判定并记录**

预期诊断（待实测确认）：

```json
{"preview":{"atlas":1024,"sdf":1024},"after":{"atlas":1024,"color":1024},
 "box":{"w":1.24,"h":0.85},"note":"提交前 hi=2048 → downsample 1024"}
```

- [ ] **Step 5: 不提交（临时脚本）**

---

## T1 · 自适应 atlas 纯函数

**Files**
- Create: `js/text-atlas.js`
- Create: `test-text-atlas.cjs`
- Modify: `index.html`（引入脚本）

**Interfaces**
- Produces:

```ts
resolveTextAtlasRes(boxes: Array<{rect:{w:number,h:number}, fontSize?:number}>,
                    maxTextureSize?: number): 1024|2048|4096
nextPow2(n:number): number
```

- [ ] **Step 1: 写失败测试**

```js
global.window = { Badge: {} };
(0, eval)(require('fs').readFileSync('js/text-atlas.js','utf8'));
const A = window.Badge.textAtlas;
const cases = [
  [[{rect:{w:0.2,h:0.1},fontSize:64}], 4096, 2048],
  [[{rect:{w:1.24,h:0.85},fontSize:400}], 4096, 4096],
  [[{rect:{w:0.2,h:0.1},fontSize:64}], 1024, 1024], // 低配 GPU
];
for (const [boxes,max,want] of cases) {
  const got = A.resolveTextAtlasRes(boxes,max);
  assert.equal(got,want);
}
```

- [ ] **Step 2: 运行确认失败**

Run: `node test-text-atlas.cjs`
Expected: `resolveTextAtlasRes is not a function`

- [ ] **Step 3: 最小实现**

```js
(function(){
  'use strict';
  const NS = window.Badge = window.Badge || {};
  function nextPow2(n){ let p=1024; while(p<n && p<8192) p*=2; return p; }
  function resolveTextAtlasRes(boxes, maxTextureSize){
    let need = 2048;
    for (const b of (boxes||[])) {
      const r = b.rect || {};
      const fs = Number(b.fontSize) || 64;
      need = Math.max(need,
        Math.ceil((Number(r.w)||0) * 2048),
        Math.ceil((Number(r.h)||0) * 2048),
        Math.ceil(fs * 2));
    }
    const cap = Math.max(1024, Math.min(4096, Number(maxTextureSize)||4096));
    return Math.min(nextPow2(need), cap);
  }
  NS.textAtlas = { resolveTextAtlasRes, nextPow2 };
})();
```

- [ ] **Step 4: 跑通**

Run: `node test-text-atlas.cjs`
Expected: `通过 3 项，失败 0 项`

- [ ] **Step 5: 提交**

```bash
git add js/text-atlas.js test-text-atlas.cjs index.html
git commit -m "feat(text): adaptive text atlas resolution helper"
```

---

## T2 · 提交走自适应 atlas

**Files**
- Modify: `js/main.js:306`（删固定 1024）、`:360-400`（`refreshBox`/`rebuildAtlas`）
- Test: `.tmp/cdp-text-large.mjs` + `test-text-atlas.cjs`

**Interfaces**
- Consumes: `NS.textAtlas.resolveTextAtlasRes`
- Produces: `state.textAtlas.res` 动态；`state.textAtlasRes` 缓存

- [ ] **Step 1: 加失败断言**

```js
// test-text-atlas.cjs 追加：大框解析必须 4096
assert.equal(A.resolveTextAtlasRes([{rect:{w:1.24,h:0.85},fontSize:400}],4096), 4096);
```

Run: `node test-text-atlas.cjs`
Expected: 当前若已实现则 pass；若未接 main，CDP 断言失败

- [ ] **Step 2: main 计算 res**

```js
function currentAtlasRes() {
  const cap = NS.renderer && NS.renderer.maxTextureSize ? NS.renderer.maxTextureSize() : 4096;
  const boxes = state.textLayers.flatMap(l => l.boxes || []);
  return NS.textAtlas.resolveTextAtlasRes(boxes, cap);
}
```

- [ ] **Step 3: refreshBox 用 res 烘焙**

```js
const res = currentAtlasRes();
const hi = NS.textBake.bakeBox(b, res, res);
const target = NS.textBake.boxSize(b, res, res);
const out = (hi.w === target.w && hi.h === target.h)
  ? hi
  : NS.textBake.downsampleBitmap(hi, target.w, target.h);
state.boxBaked[key] = out;
state.textAtlasRes = res;
```

- [ ] **Step 4: rebuildAtlas 用 res**

```js
const res = state.textAtlasRes || currentAtlasRes();
const prev = state.textAtlas;
state.textAtlas = NS.textBake.compositeAtlas(state.textLayers, state.boxBaked, res, {
  exclude: ex,
});
```

- [ ] **Step 5: 浏览器验证**

```text
大字号 400 / 框 1.24：
  auto after.atlas === 4096
  auto after.atlas.color.res === 4096
  auto after.boxBaked.w === 4096（或 boxSize 目标）
  screenshot 无浅色/网格
```

- [ ] **Step 6: 提交**

```bash
git add js/main.js
git commit -m "fix(text): render committed text at adaptive atlas resolution"
```

---

## T3 · 颜色图/合成 res 校验

**Files**
- Modify: `js/text-bake.js:325-360`（`downsampleBitmap` color res）
- Modify: `js/renderer.js:349-380`（texture 创建容错）
- Test: `test-text-bake-v3.cjs`

**Interfaces**
- Produces: `downsampleBitmap().color = {pixels,w,h,res}`；`setTextTexture` 校验 `out.color.res===out.res`

- [ ] **Step 1: 写失败测试**

```js
global.window = { Badge: {} };
(0, eval)(require('fs').readFileSync('js/text-bake.js','utf8'));
const T = window.Badge.textBake;
const layer = window.Badge.textLayers.defaultLayer('c');
const b = layer.boxes[0];
const baked = {};
baked[layer.id+':'+b.id] = T.bakeBox(b, 512, 512);
const out = T.compositeAtlas([layer], baked, 2048);
assert.equal(out.res, 2048);
assert.equal(out.color.res, 2048);
```

Run: `node test-text-bake-v3.cjs`
Expected: 若 color.res 缺失则 FAIL

- [ ] **Step 2: 修 color.res**

```js
return {
  pixels: out, w, h, color: { pixels: colorOut, w, h, res: w },
  coverage: ...,
};
```

- [ ] **Step 3: renderer 校验**

```js
if (!out.color || !out.color.res) throw new Error('text color atlas res missing');
if (out.color.res !== out.res) throw new Error('text color/geometry res mismatch');
```

- [ ] **Step 4: 跑测试**

Run: `node test-text-bake-v3.cjs`
Expected: 42/42（含新断言）

- [ ] **Step 5: 提交**

```bash
git add js/text-bake.js js/renderer.js test-text-bake-v3.cjs
git commit -m "fix(text): keep color atlas resolution in sync"
```

---

## T4 · 文本法线步长（网格/分块）

**Files**
- Modify: `index.html:432-445/534-557`
- Modify: `js/renderer.js`（`uTextTexSize`）
- Modify: `js/exporter.js`（导出时设置）
- Test: `test-shader-syntax.cjs`

**Interfaces**
- Produces: `uniform float uTextTexSize;`；renderer/exporter 在绑定 `uTextTex` 时设置

- [ ] **Step 1: 加静态失败断言**

```js
ok(/uniform\s+float\s+uTextTexSize/.test(src), 'uTextTexSize 已声明');
ok(/uEps\s*\/\s*uTextTexSize/.test(body), '文本法线用文本图分辨率');
```

Run: `node test-shader-syntax.cjs`
Expected: FAIL

- [ ] **Step 2: shader 改步长**

```glsl
float e = max(uEps, 1.5) / max(uTextTexSize, 1.0);
float hL = textHeightAt(badgeUv - vec2(e, 0.0));
// ...
```

- [ ] **Step 3: renderer 设置**

```js
textFilter.uniforms.uTextTexSize = out.res;
previewUniforms.uTextTexSize = out.res;
```

- [ ] **Step 4: exporter 设置**

```js
u.uTextTex = textTexture;
u.uTextTexSize = atlas.res;
```

- [ ] **Step 5: 跑测试**

Run: `node test-shader-syntax.cjs`
Expected: 16/16

- [ ] **Step 6: CDP 大字号截图**

```text
字号 400 / 框 2533×1735：文字表面无网格；与 2048 atlas 对比无块状法线
```

- [ ] **Step 7: 提交**

```bash
git add index.html js/renderer.js js/exporter.js test-shader-syntax.cjs
git commit -m "fix(text): derive normal step from text atlas resolution"
```

---

## T5 · 拖动 0.55 轻量预览

**Files**
- Modify: `js/main.js`（`beginBoxGesture`/`endBoxGesture`）
- Modify: `js/renderer.js`（`previewSprite.alpha`）
- Modify: `js/selection-overlay.js`（可选：`.dragging` 样式）
- Test: `.tmp/cdp-preview-alpha.mjs`

**Interfaces**
- Produces: `state.previewAlpha`（0.55/1）；`renderer.setPreviewAlpha(a)`

- [ ] **Step 1: 写 CDP 失败断言**

```js
// pointerdown 后
const a1 = await ev('window.Badge.debug.state.previewAlpha');
// pointerup 后
const a2 = await ev('window.Badge.debug.state.previewAlpha');
assert.equal(a1, 0.55); assert.equal(a2, 1);
```

- [ ] **Step 2: 实现**

```js
// beginBoxGesture
state.previewAlpha = 0.55;
NS.renderer.setPreviewAlpha(0.55);

// endBoxGesture / cancel
state.previewAlpha = 1;
NS.renderer.setPreviewAlpha(1);
```

- [ ] **Step 3: renderer**

```js
function setPreviewAlpha(a) {
  previewSprite.alpha = Math.max(0, Math.min(1, Number(a) || 1));
}
```

- [ ] **Step 4: 拖动中/松手截图**

```text
拖动中文字明显变浅（0.55），仍可读；松手立即恢复满材质
```

- [ ] **Step 5: 提交**

```bash
git add js/main.js js/renderer.js js/selection-overlay.js
git commit -m "feat(text): translucent drag preview with full commit"
```

---

## T6 · 导出配置纯函数

**Files**
- Create: `js/export-config.js`
- Create: `test-export-config.cjs`
- Modify: `index.html`

**Interfaces**
- Produces:

```ts
normalizeExportConfig(input): {format:'png'|'jpeg'|'webp', size:number,
  quality:number, background:'transparent'|'white', filename:string}
extForFormat(format): string
supportsWebp(canvas): boolean
```

- [ ] **Step 1: 写失败测试**

```js
global.window = { Badge: {} };
(0, eval)(require('fs').readFileSync('js/export-config.js','utf8'));
const C = window.Badge.exportConfig;
assert.deepEqual(C.normalizeExportConfig({format:'jpeg'}).background, 'white');
assert.deepEqual(C.normalizeExportConfig({format:'webp'}).background, 'transparent');
assert.equal(C.normalizeExportConfig({size:9999}).size, 4096);
assert.equal(C.extForFormat('jpeg'), 'jpg');
```

Run: `node test-export-config.cjs`
Expected: FAIL

- [ ] **Step 2: 实现**

```js
(function(){
  'use strict';
  const NS = window.Badge = window.Badge || {};
  const SIZES = [1024,2048,4096];
  function normalizeExportConfig(input){
    const i = input || {};
    const format = ['png','jpeg','webp'].includes(i.format) ? i.format : 'png';
    const size = SIZES.includes(Number(i.size)) ? Number(i.size) : 2048;
    const quality = Math.max(0.6, Math.min(1, Number(i.quality) || 0.92));
    const background = format === 'jpeg' ? 'white'
      : (i.background === 'white' ? 'white' : 'transparent');
    const filename = String(i.filename || `徽章-${size}px.${format==='jpeg'?'jpg':format}`)
      .replace(/[\\/:*?"<>|]/g,'_');
    return {format,size,quality,background,filename};
  }
  function extForFormat(f){ return f==='jpeg'?'jpg':f; }
  NS.exportConfig = { normalizeExportConfig, extForFormat, SIZES };
})();
```

- [ ] **Step 3: 跑通**

Run: `node test-export-config.cjs`
Expected: pass

- [ ] **Step 4: 提交**

```bash
git add js/export-config.js test-export-config.cjs index.html
git commit -m "feat(export): format/quality/background config"
```

---

## T7 · PNG/JPEG/WebP 编码

**Files**
- Modify: `js/exporter.js:212-470`（`exportPng` → `exportImage`）
- Modify: `index.html`（格式/质量/背景控件）
- Modify: `js/ui.js`（面板回填/显隐）
- Test: `test-export-config.cjs` + CDP

**Interfaces**
- Produces: `NS.exporter.exportImage(state, config)`；`renderCanvasBlob(canvas, config)`

- [ ] **Step 1: 失败测试**

```js
// test-export-config.cjs 追加
assert.equal(C.normalizeExportConfig({format:'png'}).background,'transparent');
assert.equal(C.normalizeExportConfig({format:'jpeg',quality:2}).quality,1);
```

- [ ] **Step 2: 编码函数**

```js
async function renderCanvasBlob(canvas, config) {
  if (config.format === 'jpeg') {
    const bg = document.createElement('canvas');
    bg.width = canvas.width; bg.height = canvas.height;
    const c = bg.getContext('2d');
    c.fillStyle = '#fff'; c.fillRect(0,0,bg.width,bg.height);
    c.drawImage(canvas,0,0);
    canvas = bg;
  }
  const mime = 'image/' + (config.format === 'jpeg' ? 'jpeg' : config.format);
  const blob = await new Promise((res,rej)=>canvas.toBlob(b=>b?res(b):rej(new Error('编码失败')), mime, config.quality));
  return { blob, name: config.filename };
}
```

- [ ] **Step 3: exportImage 用 config**

```js
async function exportImage(state, cfg) {
  const config = NS.exportConfig.normalizeExportConfig(cfg);
  // ... existing SDF/rendering ...
  const {blob,name} = await renderCanvasBlob(outCanvas, config);
  await saveBlob(blob, name, saveHandle, config);
}
```

- [ ] **Step 4: UI 面板**

```html
<select id="export-format"><option value="png">PNG 透明</option>...</select>
<select id="export-size">...</select>
<input id="export-quality" type="range" min="0.6" max="1" step="0.05">
<select id="export-bg"><option value="transparent">透明</option><option value="white">白底</option></select>
<input id="export-name">
```

- [ ] **Step 5: CDP 三格式**

```text
PNG 2048：角落 alpha=0
JPEG 2048：角落 RGB=255
WebP：RIFF/WEBP 头，alpha 存在
```

- [ ] **Step 6: 提交**

```bash
git add js/exporter.js index.html js/ui.js
git commit -m "feat(export): PNG/JPEG/WebP with size/quality/background"
```

---

## T8 · 多通道保存

**Files**
- Modify: `js/exporter.js:30-120`
- Test: `.tmp/cdp-export-fallback.mjs`

**Interfaces**
- Consumes: `config.format/name`
- Produces: `saveBlob(blob,name,handle,config) → {method:'picker'|'download'|'tab'|'clipboard'|'share'}`

- [ ] **Step 1: 失败断言**

```js
// file:// 导出后
const modal = await ev('!!document.getElementById("export-fallback")');
const btns = await ev(`[...document.querySelectorAll('#export-fallback [data-act]')].map(b=>b.dataset.act)`);
assert(modal); assert(btns.includes('tab')); assert(btns.includes('copy'));
assert(btns.includes('share')); assert(btns.includes('download'));
```

- [ ] **Step 2: 扩展 saveBlob**

```js
async function saveBlob(blob, name, handle, config) {
  if (handle) { /* writable */ return {method:'picker'}; }
  if (location.protocol !== 'file:') { downloadBlob(blob,name); return {method:'download'}; }
  showExportFallback(blob, name);
  return {method:'tab'};
}
```

- [ ] **Step 3: 面板加分享/复制**

```js
if (navigator.share && navigator.canShare && navigator.canShare({files:[file]})) {
  await navigator.share({files:[file], title:name});
}
```

- [ ] **Step 4: CDP file://**

```text
出现 export-fallback；按钮 5 个；点击新标签/复制不报错
```

- [ ] **Step 5: 提交**

```bash
git add js/exporter.js
git commit -m "feat(export): picker/download/tab/clipboard/share fallbacks"
```

---

## T9 · 回归、性能、文档

**Files**
- Modify: `README.md`、`js/help.js`、`plan/.../实施状态.md`
- Test: 全套 + 新套

- [ ] **Step 1: 跑全套**

```bash
node test-text-atlas.cjs
node test-export-config.cjs
node test-text-bake-v3.cjs
node test-shader-syntax.cjs
# ... 原 22 套
```

Expected: 0 失败

- [ ] **Step 2: 性能记录**

```text
2048 合成 ≤14ms P95；4096 ≤32ms；导出 2048 ≤3s
```

- [ ] **Step 3: 大字号/3 格式/file:// 截图归档**

- [ ] **Step 4: 文档同步**

```text
README：新增 atlas/格式/保存说明
help.js：导出格式/预览浅色
实施状态：测试计数/限制
```

- [ ] **Step 5: 最终提交**

```bash
git add README.md js/help.js plan/
git commit -m "docs: text atlas/export quality notes"
```

## 自查

- [ ] 每个任务有失败测试、实现、通过、提交
- [ ] 类型/函数名一致：`resolveTextAtlasRes`、`normalizeExportConfig`、`exportImage`、`uTextTexSize`
- [ ] 无 TODO/TBD
- [ ] Q4（文本超出 badge）未偷做
