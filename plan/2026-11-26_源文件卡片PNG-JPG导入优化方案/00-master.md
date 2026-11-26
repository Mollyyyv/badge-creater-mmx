# 「源文件」卡片 PNG/JPG 拖拽导入与自动矢量化 · 完整解决方案（总册）

> 版本：v1.0（2026-11-26）
> 适用仓库：`C:\Users\mumuxi\Desktop\徽章生成器-伪3D`（原生 JS + 原生 Node http 后端，无前端构建）
> 文档关系：本册是总入口，唯一真源；分册 `01-frontend.md`、`02-backend.md`、QP 见 `p0-task-cards.md`。
> 决策基线（主控已拍板）：① 复用文生图矢量化链路（`server/ai/vectorize.js` 的 `run()` 纯函数 + vtracer），不新造矢量化实现；② 只新增一个「图片字节 → SVG」的后端入口，前端轮询/复用现有「矢量化弹窗」交互；③ 导入结果落回现有 `handlers.onFile(svg, name, source, aiMeta)` 装载链路，不改渲染/SDF 下半段。

---

## 0. 一页结论

- **现状本质一句话**：源文件卡只读文本文件当作 SVG 解析（`ui.js:1104 readFile → readAsText`），拖入 PNG/JPG 会被 `svgParser.parse` 当 SVG 解析失败，用户只能走「AI 文生图 → 矢量化」绕远路才能把位图变成可渲染徽章。
- **目标一句话**：让「源文件」卡直接拖入/选择 PNG、JPG（含 JPEG）图片，复用文生图的 vtracer 矢量化能力，自动转成 SVG 并像普通 SVG 一样载入、渲染到画布。
- **落地顺序**：P0 后端新增「图片直传矢量化」入口（1h）→ P1 前端接管位图文件并接入矢量化弹窗 + 复用装载（2h）→ P2 卡片文案/校验/降级与帮助文案收敛（1h）→ P3 测试与回归（1h）。合计约 **5 人时 / 1 个开发者**。

---

## 1. 目标、非目标与成功标准

### 1.1 目标

| # | 目标 | 用户可见结果 |
| --- | --- | --- |
| G1 | 源文件卡支持拖拽/选择 PNG 与 JPG（JPEG）位图 | 把一张本地 PNG 拖到虚线框，不用任何额外点击即被识别为图片 |
| G2 | 复用文生图的矢量化转 SVG 能力 | 位图导入后走与「AI 文生图·矢量化转 SVG」同一条 vtracer 链路，产出等价 SVG |
| G3 | 矢量化结果自动渲染到画布 | 确认后图案以伪 3D 材质呈现在画布上，缩略图/文件信息刷新 |
| G4 | 出错的兜底可用 | 超限、无法解码、非支持格式时给出明确 toast，画布不白屏 |

### 1.2 非目标

- **不做** 前端内联矢量化（不在浏览器跑 vtracer/wasm），矢量化一律走 Node 后端，保持与文生图一致。
- **不做** GIF/WebP/BMP/HEIC/TIFF 等其它位图格式支撑（本期只 PNG + JPEG）。
- **不做** 位图「彩色保留」矢量化（vtracer 用 `clustering:'bw'` 二值输出，彩色图会先灰度化再二值，符合「徽章线稿/黑白」现有定位）。
- **不做** 在线图片 URL 导入（仍只支持本地文件，与现状 help 文案一致）。
- **不做** 渲染/SDF/材质下半段的任何改动——只是给已有装载链路喂进一份新 SVG。

### 1.3 成功标准（同一条基准样例验收）

- S1：拖入 `样例A.png`（黑白线稿，1024×1024），卡片显示「图片 → 自动矢量化」，画布出现图案，`svgName` 为 `样例A.svg`，状态栏 `渲染自检通过`。
- S2：拖入 `样例B.jpg`（彩色照片 2048×2048），Otsu 自动阈值无报错，缩略图显示二值化线稿，画布可见图元 `visible > 0`。
- S3：拖入 `样例C.png`（30MB 超限）与 `样例D.txt`（非图片），分别 toast 报错，画布保持前一份图案不被清空。
- S4：矢量化耗时 P50 < 800ms、P95 < 2500ms（2048² 基准，见第 7 章）。

---

## 2. 总体架构

### 2.1 分层

```
┌────────────────────────────────────────────────────────────┐
│  ui.js  源文件卡(dropzone/file-input) ── 整窗 drop-overlay    │
│     │  readFile(f) 按 MIME/扩展名分流                         │
│     ├── *.svg / text  → 现状 readAsText → onFile(svgText)     │
│     └── *.png/*.jpg  → NEW readImageFile(f)                   │
│                          │                                   │
│  ai.js（复用） 矢量化弹窗 openVectorizeByImage(bytes,meta)     │
│                          │  POST /api/ai/vectorize-image      │
│                          ▼                                   │
│  server.js  vectorizeImageRaw(req) ── 读 JSON body(base64)    │
│                          │  尺寸/类型校验                       │
│                          ▼                                   │
│  server/ai/vectorize.js  run(buffer, opts)  ← 复用纯函数       │
│     vtracer(convertBuffer, {clustering:'bw',…})               │
│                          ▼                                   │
│  handlers.onFile(svg,'x.svg','raster-import',meta)            │
│     └─ main.js loadSvg → svgParser → SDF → renderer（不动）    │
└────────────────────────────────────────────────────────────┘
```

### 2.2 关键设计决策

| 决策 | 选择 | 理由 |
| --- | --- | --- |
| 矢量化放前端还是后端 | 后端（复用 `run()`） | vtracer 是 Rust WASM，Node 侧已跑通；前端无 wasm 加载基建，强行内联会引入新依赖与内存峰值风险 |
| 新端点形态 | 新增 `POST /api/ai/vectorize-image`（JSON，图字节 base64） | 现有 `/api/ai/vectorize` 只认 `imageId`（`aiStore.get`），本地文件没有 id；直传字节能复用 `run(buffer)` 且不落盘 |
| 矢量化交互 | 复用 ai.js 的「矢量化转 SVG」弹窗，加一个「图片直传」入口函数 | 阈值/反相/预设/预览/确认交互已完备，复用即省 UI 成本、保持体验一致 |
| 装载标记 `source` | 新增 `'raster-import'` | 快照面板 `sourceName` 需区分「本地位图导入」，同时 `aiMeta` 不带 AI 字段 |
| 文件类型判定 | 服务端 `sniff()`（魔数）为准，前端扩展名/MIME 只做预筛 | `vectorize.js` 已有 `sniff()` 魔数校验，比扩展名可靠，防止改名绕过 |
| 彩色图策略 | 灰度化后 `clustering:'bw'` 二值 | 与文生图「黑白线稿」定位一致；`isMaskEntry` 需要深色填充路径 |

### 2.3 运行时数据流（一次 PNG 导入的完整链路）

```
1 drop 事件          ui.js:2304 / :2320 取 files[0]
2 分流                readFile(f) 按 type/name 判 image/png|jpeg
3 读字节              FileReader.readAsArrayBuffer → Uint8Array
4 弹窗                ai.readImageVectorize(bytes, meta, handlers)
5 请求                POST /api/ai/vectorize-image {mime, data(base64), autoThreshold,invert,preset}
6 后端校验            sniff() magic + bytes<=20MB + 仅 png/jpeg
7 复用矢量化          run(Buffer.from(base64), {mime, autoThreshold, invert, preset})
8 返回                {code:0, data:{svg, threshold_used, auto, paths, ms, preset}}
9 预览                dataUrl(svg) → <img> 预览，统计行刷新
10 确认               handlers.onFile(svg, 原名+.svg, 'raster-import', {}) → loadSvg → SDF → 画布
```

**任何一步失败都不白屏**：后端错误 → toast + 弹窗停留可重试；确认前 `currentSvg` 为空 → 按钮禁用；`loadSvg` 内部已有解析/深色路径/geom 失败分支。

---

## 3. 数据契约（唯一真源）

### 3.1 新增请求 `POST /api/ai/vectorize-image`

请求体（JSON，Content-Type `application/json`）：

```ts
interface VectorizeImageRequest {
  mime: 'image/png' | 'image/jpeg';   // 前端预判，后端以魔数为准
  data: string;                        // 图片字节的 base64（无 data: 前缀）
  autoThreshold?: boolean;             // 缺省 true
  threshold?: number;                  // 1..254，仅 autoThreshold=false 时生效
  invert?: boolean;                    // 缺省 false
  preset?: 'line' | 'clean';           // 缺省 'line'
}

interface VectorizeImageResponse {
  code: 0; msg: 'success';
  data: {
    svg: string;                 // vtracer 输出的 <svg>…</svg>
    threshold_used: number;      // 实际阈值（含 Otsu 结果）
    auto: boolean;               // 是否走了自动阈值
    invert: boolean;
    preset: 'line' | 'clean';
    paths: number;               // <path 数量
    ms: number;                  // 矢量化耗时
  };
}
```

错误分支沿用现有 `10004` 语义：

```ts
interface VectorizeImageError {
  code: 10004; msg: string;      // 具体原因（见 3.3）
}
```

### 3.2 唯一真源与唯一编辑入口

- **唯一真源**：`server/ai/vectorize.js` 的 `run(buffer, opts)` 是「图片 → SVG」的唯一实现。新端点与旧端点是它的两个调用方，不许复制粘贴算法。
- **唯一装载入口**：`main.js` 的 `loadSvg(text, name, source, aiMeta)`。位图流程最终也必须调用 `handlers.onFile(...)` 进入它，不得绕过直接改 `state`。

### 3.3 约束表

| 字段 / 条件 | 约束 | 校验失败处理 |
| --- | --- | --- |
| 图片字节 | `Buffer` 非空；`length ≤ 20MB` | 422 `code:10004`「图片为空 / 图片超过 20MB」 |
| 图片类型 | 魔数命中 PNG(`89504E47`) 或 JPEG(`FFD8FF`) | 422「不支持格式（仅 PNG/JPEG）」 |
| `data` 解码 | base64 可解出 Buffer | 400「图片数据非 base64」 |
| `threshold` | 1..254 整数 | clamp 到 `[1,254]` 再四舍五入（与现 `run()` 一致） |
| 请求体整体 | JSON ≤ 2MB（复用 `readJsonBody`） | 现有「请求体过大」 |

> 备注：base64 会膨胀 ~4/3，20MB 原图 → ~27MB base64，会撞 `readJsonBody` 的 2MB 上限。因此**必须**在 `readJsonBody` 之外新增按字节读体的能力（见 02-backend 分册 3.4），或把直传上限降到 ≤ 1.5MB。本册【决策】：新增 `readRawBody(req, maxBytes)` 支持 28MB 上限，前端在 `> 18MB` 时直接本地拦截提示，避免无谓上传。

### 3.4 装载约定（`handlers.onFile` 扩参）

| 旧字段 | 新字段/值 | 规则 |
| --- | --- | --- |
| `name`(SVG 文件名) | `原名去扩展名 + '.svg'` | `photo.jpg` → `photo.svg`；用于状态栏与 `file-info` |
| `source`('local-upload' / 'ai-generate') | 新增 `'raster-import'` | 快照「素材来源」→ `sourceName` 返回「本地位图导入」 |
| `aiMeta`(null / AI 对象) | 传 `null`（或 `{raster:{原文件名,宽,高}}`） | 位图无 AI 提示词/模型，快照 AI 段不展示 |

---

## 4. 关键管线 / 流程

### 4.1 前端位图分流管线

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | `readFile(f)` 判类型 | `f.type` 或 `f.name` 命中 `image/png|jpeg`，否则走原 `readAsText` | SVG/文本保持原逻辑零回归 |
| 2 | 读字节 | `readAsArrayBuffer` → 转 `Uint8Array` | `onerror` → toast「读取文件失败」 |
| 3 | 本地预筛 | 字节 > 18MB 或非 png/jpeg 魔数 → 直接 toast 拦截 | 不发起网络 |
| 4 | 打开弹窗 | 复用矢量化弹窗，仅把「确认」文案改为对应行为 | 后端不可达 → 状态行「后端未启动」 |
| 5 | 确认装载 | `onFile(svg, 'x.svg', 'raster-import', null)` | `loadSvg` 内置解析失败兜底 |

### 4.2 后端矢量化管线

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 读原始体 | `readRawBody(req, 28MB)` | 超限 → 413「请求体过大」 |
| 2 | 解 JSON | 解析 `mime/data/opts` | JSON 坏 → 400 |
| 3 | base64 解码 | `Buffer.from(data,'base64')` | 非法 → 400 |
| 4 | 复用 | `run(buffer, opts)` | 抛错 → 422；`msg` 透传 |

---

## 5. 逐项落地

### 5.1 G1 前端分流（`js/ui.js:1104`）

- **目标**：拖入/选择 png/jpg 时进入位图分支。
- **根因**：`readFile` 无格式分支，一律 `readAsText`。
- **改动**：
  1. 新增 `isRaster(f)` 判定。
  2. `readFile` 内分支：位图 → `NS.ai.importRasterImage(f)`；否则原逻辑。
  3. `dropzone`/`file-input`/整窗 drop 三处 `.accept` 与「拖拽提示文案」更新（见 5.5）。
- **验收**：拖 PNG → 进入弹窗；拖 SVG → 行为与改前一致。

### 5.2 前端弹窗复用（`js/ai.js` 新增 `importRasterImage`）

- **目标**：复用「矢量化转 SVG」弹窗完成预览与装载。
- **根因**：`openVectorize` 依赖 `result.id`（imageId），本地文件没有 id。
- **改动**：抽取弹窗构建为 `openVectorizeCore({ request, onConfirm, defaultName })`，原 `openVectorize` 与新 `importRasterImage` 各自注入 `request`（旧：`{imageId}`；新：`{mime,data}`）与 `onConfirm`。
- **验收**：弹窗阈值/反相/预设/预览/统计与文生图一致；本地确认后走 `onFile(..., 'raster-import', null)`。

### 5.3 后端新端点（`server/server.js`）

- **目标**：接受图片字节并复用 `runVectorize`。
- **根因**：`/api/ai/vectorize` 只认 `imageId`。
- **改动**：
  1. 新增 `readRawBody(req, max)`（按字节累计，超限 `req.destroy`）。
  2. 新增 `vectorizeImageRaw(req,res)`：读体 → JSON → base64 → `run(buffer, opts)`。
  3. 路由注册 `POST /api/ai/vectorize-image`。
- **验收**：`curl` 用一张本地 png 的 base64 POST，返回 `code:0` 与 `data.svg`。

### 5.4 前端请求函数与错误映射（`js/ai.js`）

- **改动**：新增 `requestRasterVectorize(bytes, mime, opts)` → `fetch('/api/ai/vectorize-image')`；复用现有 `dataUrl`、统计行格式、loading/abort 逻辑。
- **验收**：超限/非 base64 返回时 toast 文案来自后端 `msg`。

### 5.5 文案/帮助/装饰收敛

- **改动**：
  1. `index.html:855` dropzone 文案：「拖拽 SVG / PNG / JPG 图片到这里」；`input accept=".svg,image/svg+xml,image/png,image/jpeg"`；`drop-overlay(:1367)` 文案同步。
  2. `help.js:11 source` 三条补齐 PNG/JPG 说明。
  3. `ui.js:1197 sourceName` 增加 `'raster-import' → '本地位图导入'`。
- **验收**：帮助 popover 与实际能力一致。

---

## 6. 测试矩阵

| 类型 | 覆盖 | 工具/命令 | 通过标准（数字） | 频率 |
| --- | --- | --- | --- | --- |
| 后端单测 | `run()` 对 PNG/JPEG 的 gray/threshold/svg 输出 | `node test-ai-vectorize.cjs`（新增） | png 与 jpeg 各解码成功；svg 含 `<svg`；paths ≥ 1 | 每次后端改动 |
| 后端集成 | `/vectorize-image` 端到端 | `node scripts/ai-smoke.mjs`（扩展） | 真实 png base64 → code:0，svg 非空 | 每次发布前 |
| 前端交互 | 拖拽分流/弹窗/装载 | `scripts/ui-smoke.mjs`（扩展） | 位图分支命中；SVG 旧路径无回归 | 每次前端改动 |
| 视觉回归 | 导入后画布可见图元 | 人工 + 截图 | `readStats().visible > 0`；缩略图非空 | 每阶段门 |

---

## 7. 性能预算

| 场景 | P50 | P95 | 测量点 | 当前基线 |
| --- | --- | --- | --- | --- |
| 端到端（读字节 → 矢量 → onFile） | < 800ms | < 2500ms | 前端 `performance.now()` 打点 | 文生图矢量化均值 ~数百 ms（1024²） |
| 后端 `run()` 单次 | < 600ms | < 2000ms | 后端 `ms` 字段 | 同左 |
| 内存峰值（2048²） | < 160MB | < 256MB | `process.memoryUsage()` 抽样 | vtracer 灰度+PNG 往返 |

**判据**：P95 > 1.2× 预算 → 标记性能缺陷，进风险 R3 处置。

---

## 8. 风险登记册

| 编号 | 风险 | P | I | 分数 | 触发信号 | 缓解 | 兜底 | Owner |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| R1 | base64 上传撞 2MB 上限 | 高 | 高 | 9 | 大图 400「请求体过大」 | 新增 `readRawBody`；前端 >18MB 本地拦截 | 降级：把直传上限设为 1.5MB 并在文案标注 | 后端 |
| R2 | 彩色照片二值化效果差 | 中 | 中 | 4 | 用户反馈「看不清」 | 预设 clean + 阈值可调；help 注明灰度定位 | 提供「反相」兜底 | 前端 |
| R3 | 大图矢量化卡顿 | 中 | 中 | 4 | P95 超标 | 前端限制 2048×2048 内；vtracer 已有 simplify | 提示「图片过大，建议压缩」 | 前端 |
| R4 | SVG 旧路径回归 | 低 | 高 | 3 | SVG 导入报错 | 分流隔离，SVG 走原函数 | 回滚 ui.js 单文件 | QA |
| R5 | 后端进程未重启（旧进程无新路由） | 高 | 中 | 8 | 前端 toast「矢量化请求失败」；网络面板 `POST /api/ai/vectorize-image` 返回 405 纯文本 | 前端识别非 JSON 响应，提示「接口不可用，请重启后端」；文档标注「改后端须重启」 | 重启 `node server/server.js` | 前端/运维 |

> **R5 已实际发生过（2026-11-26）**：用户导入「书页翻动」2048² JPEG 时提示「矢量化请求失败」。已复现定位——该图 216KB / base64 288KB，后端端点与矢量化本身**完全正常**（HTTP 200、7 条路径、630ms）；失败原因是**用户的 server 进程仍是改动前的旧代码**，`POST /api/ai/vectorize-image` 不存在，请求落到静态服务返回 **HTTP 405 纯文本 `Method Not Allowed`**，前端 `resp.json()` 解析失败 → `catch` → toast「矢量化请求失败」。已加固：前端改为先读 `resp.text()` 再判断 JSON，404/405 时明确提示「接口不可用：请重启后端 node server/server.js 后重试」。同轮顺带修复 vtracer 输出缺 `viewBox` 的问题（`server/ai/vectorize.js` 新增 `ensureViewBox`）。

---

## 9. DoD 与阶段门

**通用 DoD**：每条改动可复现（命令/截图）；有对应测试；旧数据（已有 SVG 导入/快照）可迁移不回归；无死代码；文档同步（help/README）。

| 门 | 必须通过 | 阻断条件 | 签字 |
| --- | --- | --- | --- |
| P0 后端就绪 | `test-ai-vectorize.cjs` 通过；`curl` 端到端 code:0 | 端到端 422 或 svg 空 | 后端 |
| P1 前端可用 | 拖 PNG 出现弹窗且确认后画布可见 | 位图分支未命中或 onFile 报错 | 前端 |
| P2 体验收敛 | 三类失败样例 toast 正确、画布不清空 | 任意失败样例白屏/清空 | QA |
| P3 回归闭环 | SVG 旧路径 + 快照来源显示 `raster-import` 正确 | 旧路径回归 | QA |

---

## 10. 演示脚本（10 分钟）

| 时间 | 动作 | 预期 | 失败兜底 |
| --- | --- | --- | --- |
| 0:00 | 打开工作台，确认后端已启动 | 状态栏正常 | 提示 `node server/server.js` |
| 0:30 | 拖入黑白线稿 PNG | 出现矢量化弹窗，预览显示二值线稿 | 报错则看 toast 文案 |
| 2:00 | 调阈值/反相，观察预览刷新 | 预览与统计行实时变化 | 还原默认自动阈值 |
| 3:30 | 点「确认」 | 画布出现伪 3D 图案，缩略图刷新 | 退到弹窗重试 |
| 5:00 | 拖入彩色 JPG | 自动 Otsu，无报错 | 切「去碎屑」预设 |
| 7:00 | 拖入超限/非图片文件 | 明确 toast，画布保留前图案 | 截图记录文案 |
| 9:00 | 拖入普通 SVG | 行为与优化前一致（零回归） | 回滚 ui.js |

---

## 11. 交付物清单

| 交付物 | 计划路径 | Owner | 验收 |
| --- | --- | --- | --- |
| 总册 | `plan/2026-11-26_源文件卡片PNG-JPG导入优化方案/00-master.md` | 主控 | 本文 |
| 前端分册 | `…01-frontend.md` | 前端 | UI/交互可落地 |
| 后端分册 | `…02-backend.md` | 后端 | 端点/校验可落地 |
| 任务卡 | `…p0-task-cards.md` | 开发/QA | 可立即开工 |
| 后端实现 | `server/server.js`、`server/ai/vectorize.js`（无改） | 后端 | 5.3 验收 |
| 前端实现 | `js/ui.js`、`js/ai.js`、`index.html`、`js/help.js` | 前端 | 5.1/5.2/5.5 验收 |
| 测试 | `test-ai-vectorize.cjs`（新增）+ 扩展 smoke | QA | 第 6 章数值 |
