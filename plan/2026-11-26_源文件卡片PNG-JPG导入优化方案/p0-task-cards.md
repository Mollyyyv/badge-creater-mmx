# P0 任务卡（「源文件」卡 PNG/JPG 导入，可直接开工）

## P0-1 后端：新增 `readRawBody` 与图片直传矢量化端点（问题 G2/G3 后端）

**目标**：让后端能接受图片字节并复用 `run()` 产出 SVG。

**根因**：`server/server.js:89 readJsonBody` 有 2MB 上限，且旧 `/api/ai/vectorize`（`:206`）只认 `imageId`，本地位图没有 id。`server/ai/vectorize.js:105 run(buffer,opts)` 已是纯函数可直接复用。

**改动文件**：

| 文件 | 改动 |
| --- | --- |
| `server/server.js` | 新增 `readRawBody(req, maxBytes)`；新增 `vectorizeImageRaw(req,res)`；路由注册 `POST /api/ai/vectorize-image` |
| `server/ai/vectorize.js` | 不改（复用） |

**步骤**：
1. 写 `readRawBody(req, maxBytes)`：用数组收 chunk，累计字节；超限 `req.destroy()` 并 reject。
2. 写 `vectorizeImageRaw`：读体 → `JSON.parse` → `Buffer.from(payload.data,'base64')` → 校验非空且 `≤ 20MB` → `runVectorize(buffer, { mime, threshold, autoThreshold, invert, preset })` → `json(res,200,{code:0,msg:'success',data:result})`；异常按 `err.code` 归 400/422。
3. 在路由表（`:296-317` 附近）注册 `POST` 分支。

**验收**：
- `curl` 用 png base64 → `code:0`，`data.svg` 含 `<svg`；垃圾 base64 → 400；非图片魔数 → 422。

**风险**：base64 膨胀撞上限 → `readRawBody` 28MB + 前端 18MB 预拦。

---

## P0-2 后端：新增矢量化单测（问题：可回归）

**目标**：png/jpeg 解码与输出可测。

**改动文件**：新增 `test-ai-vectorize.cjs`（仿 `test-ai-vectorize.cjs` 既有命名，若已存在则扩展）。

**步骤**：
1. `require('./server/ai/vectorize')`，`run(require('fs').readFileSync('svg/...png'))` 或内存生成 png/jpeg buffer。
2. 断言：png、jpeg 各返回 `svg.includes('<svg')`、`paths >= 1`；`invert:true` → `result.invert === true`。

**验收**：`node test-ai-vectorize.cjs` 全绿。

**风险**：无 png/jpeg 样例 → 用 `pngjs`/`jpeg-js` 现场生成最小图。

---

## P0-3 前端：文件分流 + 读字节（问题 G1）

**目标**：拖入/选择 PNG/JPG 进入位图分支，SVG 零回归。

**根因**：`js/ui.js:1104 readFile` 一律 `readAsText`。

**改动文件**：`js/ui.js`（`readFile`、新增 `isRaster`/`readImageFile`/`sniffLocal`）、`js/ui.js` 三处拖拽 + `accept`、`index.html` dropzone/drop-overlay 文案。

**步骤**：
1. 加 `isRaster(f)`、`sniffLocal(bytes)`（PNG `89 50 4E 47` / JPEG `FF D8 FF`）。
2. `readFile` 内：`if (isRaster(f)) return readImageFile(f)`。
3. `readImageFile`：`readAsArrayBuffer` → `Uint8Array` → 18MB/魔数预拦 → `NS.ai.importRasterImage(bytes, mime, f.name)`。
4. 更新 `file-input accept=".svg,image/svg+xml,image/png,image/jpeg"` 与 dropzone/overlay 文案「SVG / PNG / JPG」。

**验收**：拖 PNG 进 `importRasterImage`；拖 SVG 行为与改前一致。

**风险**：误判扩展名 → 服务端魔数为准兜底，前端预拦仅降噪。

---

## P0-4 前端：复用矢量化弹窗（问题 G2/G3 前端）

**目标**：本地位图走与文生图一致的矢量化弹窗并装载。

**根因**：`js/ai.js:409 openVectorize` 依赖 `result.id`。

**改动文件**：`js/ai.js`。

**步骤**：
1. 抽 `openVectorizeCore({ request, onConfirm, defaultName, noteText })`，承载原弹窗 DOM/阈值/反相/预设/预览/loading。
2. 原 `openVectorize` 改为薄封装：`request` = 旧 `imageId`，`onConfirm` = `onFile(svg,'AI生成线稿.svg','ai-generate',aiMeta)`。
3. 新增 `importRasterImage(bytes,mime,name)`：`request` = `requestRasterVectorize`（`POST /api/ai/vectorize-image` 传 `{mime,data:base64,...}`），`onConfirm` = `onFile(svg, name去扩展名+'.svg','raster-import',null)`。
4. 实现 `requestRasterVectorize`：复用 ai.js 的 `dataUrl`/统计行/abort 逻辑；base64 用分块 `btoa`。

**验收**：拖 PNG → 弹窗预览二值线稿 → 确认 → 画布可见图案，`state.svgSource==='raster-import'`。

**风险**：抽弹窗回归文生图 → 保留 `openVectorize` 兼容层 + P3 回归。

---

## P0-5 前端：来源文案与帮助收敛（问题 G4 体验）

**目标**：来源显示与帮助与实际能力一致。

**改动文件**：`js/ui.js:1196 sourceName`、`js/help.js:11 source`。

**步骤**：
1. `sourceName` 增加 `return s === 'ai-generate' ? 'AI 文生图' : s === 'raster-import' ? '本地位图导入' : '本地/内置'`。
2. `help.js` `source` 的 `what/params/how/mis` 补 PNG/JPG 位图 → 自动矢量化说明与灰度定位提示。

**验收**：导入位图后快照「素材来源」显示「本地位图导入」；help popover 提及 PNG/JPG。

**风险**：文案漂移 → 与 01-frontend 第 5.5 节对应核对。

---

## 依赖与并行

```
P0-1(后端端点) ──┬──> P0-4(前端弹窗接入, 需端点契约冻结)
P0-2(后端单测) ─┘
P0-3(前端分流) ──────> 独立，可与后端并行（先连 mock）
P0-5(文案/help) ─────> 依赖 P0-3/P0-4 完成
```

> 并行原则：P0-1 与 P0-3 可同日开工（后端契约先冻结为总册 3.1）；P0-4 在 P0-1 联调后合入；P0-5 收尾。

## P0 退出标准（逐条可验）

1. 拖 PNG/JPG → 弹窗 → 确认 → 画布可见，`visible > 0`。
2. 拖 SVG → 零回归（行为与改前一致）。
3. 超限/非图片/垃圾字节 三种失败 → 明确 toast，画布不清空。
4. `sourceName` 显示「本地位图导入」；help 文案含 PNG/JPG。
5. `node test-ai-vectorize.cjs` 通过；`scripts/ai-smoke.mjs`、`scripts/ui-smoke.mjs` 不报错。
