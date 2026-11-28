# 素材栏系统内置素材方案（总册）

> 版本：v1.0（2026-11-27）
> 决策基线：主控已拍板 ① 复用现有转 svg 代码离线生成静态资产 ② 资产落盘 `materials/` 并提交仓库 ③ 素材栏作为「源文件」卡内嵌套折叠区 ④ 预览 = SVG 缩略图懒加载
> 适用仓库：`C:\Users\mumuxi\Desktop\徽章生成器-伪3D`（原生 HTML/CSS/JS 前端 + 纯 Node 无框架后端）
> 文档关系：本册是总入口；分册按本册接口与顺序执行，冲突以本册为准。

---

## 0. 一页结论

- **现状本质一句话**：工作台已有一套成熟的「位图 → 矢量化 SVG → 载入画布渲染」链路（`server/ai/vectorize.js` 的 `run()` + 前端 `handlers.onFile → loadSvg`），但「源文件」卡只支持单次拖入/导入，没有可反复挑选的系统内置素材库。
- **目标一句话**：把 `图片\素材\` 下 10 类 117 个伪 3D 素材用现有转 svg 代码离线转成 SVG，作为系统内置素材库放进「源文件」卡新增的【素材】栏，按类别整理并支持图案预览、点击即载入渲染。
- **落地顺序**：P0 资产管线（生成 117 个 SVG + manifest）→ P1 素材栏骨架（UI + 预览 + 载入）→ P2 精修（懒加载/选中态/降级）→ P3 闭环（测试 + 帮助文案 + 文档）。总工作量约 3～4 人日（资产管线 1 人日、前端 1.5 人日、QA 0.5 人日、收口 0.5 人日）。

---

## 1. 目标、非目标与成功标准

### 1.1 目标

| # | 目标 | 用户可见结果 |
| --- | --- | --- |
| G1 | 用现有转 svg 代码把 `图片\素材\` 全部素材离线转成 SVG | 运行一条命令后生成 117 个 SVG + 清单，全部可被静态服务访问 |
| G2 | 在「源文件」卡内新增【素材】栏，按类别整理 | 面板出现「全部 + 10 个类别」筛选，素材按类别分组展示 |
| G3 | 支持图案预览 | 每张素材卡片显示黑白线稿缩略图，点击后画布完整渲染该图案 |
| G4 | 点击素材即载入，复用现有渲染链路 | 点卡片后画布出现对应徽章图案，无额外导入步骤 |

### 1.2 非目标

- **不做** 在线/动态矢量化：素材转 SVG 是一次性离线构建，运行时不跑 vtracer。
- **不做** 素材增删改的运行时管理（上传、删除、重命名内置素材）；内置库只读。
- **不做** 彩色素材保留：与现有位图导入一致，一律灰度 + Otsu 二值化成黑白线稿。
- **不做** 为缩略图引入服务端栅格化器（如 sharp/canvas）；预览直接用浏览器渲染 SVG。
- **不做** 替换现有「加载内置示例 / 拖拽导入 / AI 文生图」入口；素材栏是并列补充。
- **不做** 素材搜索/收藏/最近使用（列入「待确认」，默认关闭）。

### 1.3 成功标准（同一批 117 个素材为基准样例）

| 编号 | 验收口径 | 通过标准（数字） |
| --- | --- | --- |
| S1 | 生成完整度 | 117 个源图全部生成 SVG（跳过数 = 0；个别不可解码需在 manifest 中显式记录） |
| S2 | SVG 合法性 | 100% 输出含 `<svg` 根标签且含 `viewBox`（复用 `ensureViewBox`） |
| S3 | 体积预算 | 单素材 SVG ≤ 800KB 且 path 数 ≤ 5000；超限项 ≤ 5 个且被显式标注 |
| S4 | 清单一致性 | `manifest.json` 的条目数 = 磁盘 SVG 文件数 = 成功生成数 |
| S5 | 预览可见 | 素材栏每张卡片缩略图非空、可辨识（`<img>` 自然宽高 > 0） |
| S6 | 载入成功 | 点击任一素材，`verifyRenderOutput` 读回的 `stats.visible > 0`（画布非空） |
| S7 | 无回归 | 现有「拖拽 SVG / 拖拽 PNG/JPG / 加载内置示例 / 移除图案」四条路径全通过 |

---

## 2. 总体架构

### 2.1 分层

```
┌────────────────────────────────────────────────────────────────┐
│ 浏览器（index.html + js/）                                      │
│   js/materials-library.js   ← 新增：拉清单/渲染类别+网格/点击载入 │
│   js/ui.js (setThumb/…)      ← 复用：源文件缩略图更新            │
│   js/main.js (handlers.onFile → loadSvg → rebuildSdf) ← 复用    │
└───────────────▲──────────────────────────────▲─────────────────┘
                │ fetch manifest.json / .svg    │ onFile(svg,name,source,meta)
┌───────────────┴──────────────────────────────┴─────────────────┐
│ 静态服务 server/server.js (serveStatic, ROOT=项目根)             │
│   GET /materials/manifest.json                                  │
│   GET /materials/<catId>/<itemId>.svg                           │
└───────────────▲─────────────────────────────────────────────────┘
                │ 离线生成（一次性，Node）
┌───────────────┴─────────────────────────────────────────────────┐
│ scripts/build-materials.cjs   ← 新增：扫描图片/素材 → run() → 落盘 │
│   └─ server/ai/vectorize.js run()   ← 复用「当前转 svg 代码」    │
│   └─ @visioncortex/vtracer / pngjs / jpeg-js   ← 已装依赖        │
│ 输入：图片/素材/**/*.{png,jpg,jpeg}（117 个，156.14MB）           │
│ 输出：materials/manifest.json + materials/<catId>/*.svg（117 个） │
└────────────────────────────────────────────────────────────────┘
```

### 2.2 关键设计决策

| 决策 | 选择 | 理由 |
| --- | --- | --- |
| D1 资产形态 | 预生成静态文件 `materials/` + `manifest.json`，提交进仓库 | 与既有「静态托管、零新增 API」架构一致（`server.js:301` `serveStatic` 已就绪）；内置素材开箱即用、离线可用、可 diff 可版本化 |
| D2 转 svg 实现 | 复用 `server/ai/vectorize.js` 的 `run()`，不新写算法 | 需求明确「使用当前的转 svg 代码」；统一 Otsu/反相/预设/vtracer 行为，避免两套阈值逻辑漂移 |
| D3 转 svg 默认参数 | `preset='clean'`、`autoThreshold=true`、`invert=false` | 源图为彩色伪 3D PNG，灰度化 + Otsu 会带中灰噪声；`clean`（filterSpeckle 12 / simplify 2.5 / cornerThreshold 90，`vectorize.js:19`）去碎屑强简化，压 path 数与体积 |
| D4 命名 | 磁盘用 ASCII 名 `materials/<catId>/<itemId>.svg`；中文名存 manifest | 规避中文文件名 URL 编码脆弱性（`server.js:302` 虽 decodeURIComponent，但 `<img src>`/fetch 需 encode）；manifest 是展示唯一真源 |
| D5 UI 位置 | 「源文件」卡内新增嵌套折叠区 `.sec.sub` | 需求「在源文件中新增【素材】栏」；复用现有折叠卡样式（`style.css:681`）与载入链路 |
| D6 预览方案 | SVG 缩略图 `<img loading="lazy">`；点击卡片才 fetch 完整 SVG | 117 个全量文本首屏会拖慢；SVG 本身即预览，无需额外 PNG（无服务端栅格化器） |
| D7 溯源字段 | 新增 `svgSource='builtin-material'` + `state.materialMeta`，不复用 `aiMeta` | `aiMeta` 语义绑定 `ai-generate`（`main.js:53`）；内置素材溯源字段不同 |

### 2.3 运行时数据流（一次「点选素材」完整链路）

1. 页面加载 → `materials-library.js` `fetch('materials/manifest.json')` → 渲染「全部 + 10 类别」chips + 网格卡片（每卡 `<img loading="lazy" src="materials/<catId>/<itemId>.svg">`）。
2. 用户点某类别 chip → 过滤网格；点某卡片 → 卡片进入「载入中」态。
3. `fetch(svg 相对路径)` 取 SVG 文本 → 调 `handlers.onFile(svgText, name, 'builtin-material', { categoryId, materialId, name })`。
4. `main.js loadSvg`（`main.js:2415`）解析 → 过滤深色填充 → `buildGeom` → 写 `state.svgName/svgText/svgSource/materialMeta` → `setFileInfo/setThumb` → 重建区域图 → `rebuildSdf`。
5. 渲染一帧后 `verifyRenderOutput` 读回像素，非空则成功；空则 toast 报错（复用既有自检）。

---

## 3. 数据契约（唯一真源）

> **唯一真源**：`materials/manifest.json`（由 `scripts/build-materials.cjs` 生成）。
> **唯一编辑入口**：`scripts/build-materials.cjs`——任何资产/清单变更必须重跑脚本，禁止手改 manifest 或 SVG 文件名。

### 3.1 接口（全量字段）

```ts
interface MaterialManifest {
  version: 1;                    // 契约版本，前端据此判兼容
  generatedAt: string;           // ISO8601，脚本生成时刻
  presets: {
    preset: 'clean' | 'line';    // 构建所用预设（默认 clean）
    autoThreshold: boolean;      // 默认 true
    invert: boolean;             // 默认 false
    note: string;                // 一句话说明（如“彩色伪3D源图，灰度+Otsu+clean”）
  };
  stats: {
    total: number;               // 成功生成数（= categories 内 materials 总数）
    skipped: number;             // 解码失败跳过数（0 为正常）
    totalBytes: number;          // 全部 SVG 字节和
    outliers: number;            // 超预算（bytes>800KB 或 paths>5000）的条目数
  };
  categories: MaterialCategory[];
}

interface MaterialCategory {
  id: string;                    // ASCII slug，如 "books"
  label: string;                 // 中文，如 "书籍类"
  order: number;                 // 1..10，按「一..十」语义排序
  count: number;                 // 本类素材数
  materials: MaterialItem[];
}

interface MaterialItem {
  id: string;                    // ASCII slug，如 "books-3b2f1a"（catId + 短哈希）
  name: string;                  // 中文显示名，如 "书-单本"（去掉扩展名）
  category: string;              // = 所属 category.id
  svg: string;                   // 相对路径 "materials/<catId>/<id>.svg"
  w: number;                     // 源图宽 px
  h: number;                     // 源图高 px
  paths: number;                 // SVG <path> 数（质检）
  bytes: number;                 // SVG 字节数（质检）
  source: string;                // 源图相对路径（溯源）
}
```

### 3.2 约束表

| 字段 | 约束 | 校验失败处理 |
| --- | --- | --- |
| `version` | 必须 = 1 | 前端读到未知版本 → 提示「素材库版本不兼容，请重跑构建脚本」并隐藏素材栏 |
| `category.id` / `item.id` | ASCII `[a-z0-9-]+`，唯一 | 脚本内断言；重复即构建失败 |
| `item.svg` | 必须能 `GET` 200 且 `Content-Type: image/svg+xml` | 前端 fetch 失败 → toast + 卡片标记失败态 |
| `item.paths` | > 0 | = 0 视为空矢量化，构建时剔除并计入 skipped |
| `item.bytes` | ≤ 800KB（预算） | 超限不剔除，仅 `outliers++` 标注；P2 人工复核或换参数重跑 |
| `item.paths` | ≤ 5000（预算） | 同上，仅标注 |
| `item.name` | 非空、去扩展名 | 空则用源文件名兜底 |

### 3.3 旧数据迁移

| 旧字段/路径 | 新字段/路径 | 规则 |
| --- | --- | --- |
| `图片\素材\<类别>\*.png/jpg`（源图） | `materials\<catId>\<itemId>.svg` | 一对一转换；`item.source` 记录原相对路径 |
| `state.svgSource` 取值 `'local-upload'|'ai-generate'` | 新增 `'builtin-material'` | 枚举扩展，旧值不变，旧快照不受影响 |
| `state.aiMeta`（仅 ai-generate） | 新增 `state.materialMeta` | 并行字段，互不覆盖；二者不同时非空 |

---

## 4. 关键管线/流程

### 4.1 资产生成管线（P0）

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 扫描 `图片/素材/**/*.{png,jpg,jpeg}` | `fs.readdirSync(recursive)` 按直接父目录分组 | 目录缺失 → 报错退出（exit 2） |
| 2 | 类别映射 | 显式表 `CATEGORIES`：中文目录 → {id,label,order} | 未映射目录 → 告警并跳过该目录 |
| 3 | 逐图转 SVG | `run(buffer, { preset:'clean', autoThreshold:true, invert:false })` | 单图解码失败 → 记录、计入 skipped、继续 |
| 4 | 质检门 | `paths>0`；统计 `bytes/paths`，超预算计入 outliers | `paths=0` → 剔除 |
| 5 | 落盘 | `materials/<catId>/<itemId>.svg`，ASCII 名 | 写失败 → 该条计入 skipped，继续 |
| 6 | 生成清单 | 写 `materials/manifest.json` | 失败 → 退出（exit 1） |

### 4.2 素材栏载入管线（P1）

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 拉清单 | `fetch('materials/manifest.json')`，内存缓存 | 失败 → 素材栏显示「素材库加载失败」占位，不影响其余面板 |
| 2 | 渲染类别 chips | 「全部」+ 按 `order` 排序的 10 类 | 空清单 → 显示「暂无素材」 |
| 3 | 渲染网格 | 每卡 `<img loading="lazy">` + 名称 | `<img>` 加载失败 → 卡片灰显占位 |
| 4 | 点击载入 | `fetch(svg)` → `onFile(...)` | fetch 失败 → toast + 卡片失败态；`loadSvg` 失败沿用现有 toast |

> 任何一步异常都不得让系统白屏：素材栏失败只降级到「面板级占位/提示」，渲染主链路与其余面板不受影响。

---

## 5. 逐项落地

### 5.1 新增素材栏（G2/G3/G4）

- **目标**：在「源文件」卡内出现可筛选、可预览、点击即载入的内置素材库。
- **根因**：`index.html:992-1007` 「源文件」`<details data-panel="src">` 只有 dropzone / file-info / chk-mat-priority / svg-thumb / 两个按钮，无内置素材入口。
- **改动**：
  1. `index.html`：在 `svg-thumb`（`index.html:1001`）之后、`btn-row` 之前插入 `<details class="sec sub" id="material-library" open>`，内含 `<div id="material-cats">` + `<div id="material-grid">`。
  2. `css/style.css`：新增 `.mat-cats / .mat-chip / .mat-grid / .mat-card / .mat-thumb / .mat-name` 样式（网格 3 列，缩略图 `aspect-ratio:1`，`object-fit:contain`）。
  3. 新增 `js/materials-library.js`：拉清单、渲染、点击载入。
  4. `index.html:1651` 之后追加 `<script src="js/materials-library.js">`（在 `main.js` 之前，`ai.js` 之后）。
- **验收**：S5、S6。

### 5.2 资产生成（G1）

- **目标**：一键生成 117 个 SVG + manifest。
- **根因**：现有转 svg 能力在 `server/ai/vectorize.js:105 run()`，但无离线批处理入口。
- **改动**：新增 `scripts/build-materials.cjs`，`require('../server/ai/vectorize')`（Node 从 `scripts/` 解析到 `server/ai/vectorize.js`，其 `pngjs/vtracer` 依赖经 `server/node_modules` 解析，`scripts/mat-stats.cjs:25` 已验证该模式）。
- **验收**：S1、S2、S3、S4。

### 5.3 溯源字段（G4 支撑）

- **目标**：素材来源可溯源（快照/导出保留）。
- **根因**：`main.js:50-53` `svgSource` 枚举与 `aiMeta` 注释未含内置素材。
- **改动**：
  1. `main.js:12 defaultState()` 增 `materialMeta: null`。
  2. `main.js:2440-2445 loadSvg()` 设 `state.svgSource = source || 'local-upload'` 已通用，补充 `state.materialMeta = (source === 'builtin-material' ? (aiMeta || null) : null)`——或独立参数；`handlers.onFile` 签名不变（`onFile(text,name,source,meta)` 已可承载）。
  3. `main.js:2660-2713 onReset()` 中 `materialMeta` 生命周期与 `aiMeta` 一致（同赋值点、同重置点），不引入新语义。
- **验收**：点击素材后 `state.svgSource === 'builtin-material'` 且 `materialMeta` 非空；重置行为与 aiMeta 一致。

---

## 6. 测试矩阵

| 类型 | 覆盖 | 工具/命令 | 通过标准（数字） | 频率 |
| --- | --- | --- | --- | --- |
| 构建单测 | 117 源图全量转 SVG | `node scripts/build-materials.cjs` | 成功 117、skipped 0、outliers ≤ 5 | 每次改脚本跑一次 |
| 幂等 | 重跑结果确定 | 连续跑两次后 diff `manifest.json` | 字节级一致 | 每次改脚本跑一次 |
| 清单一致性 | manifest ↔ 磁盘 | `node test/test-materials.cjs` | 条目数=文件数=成功数；每个 `svg` 可 GET | 每次构建后 |
| 静态服务 | manifest / svg 可访问 | `curl -I` 或测试脚本 | 200 且 `application/json` / `image/svg+xml` | 每次构建后 |
| 前端冒烟 | 面板渲染 + 载入 | `scripts/ui-smoke.mjs`（扩展现有） | 10 类别 chips + 卡片缩略图 naturalWidth>0；点击后 `stats.visible>0` | 每次前端改动 |
| 回归 | 旧导入路径 | `node test/test-*.cjs` 相关 + 手测 | 拖拽 SVG / PNG/JPG / 内置示例 / 移除图案 全通过 | P3 收口 |

---

## 7. 性能预算

| 场景 | P50 | P95 | 测量点 | 当前基线 |
| --- | --- | --- | --- | --- |
| manifest 拉取 | < 30ms | < 100ms | 本地静态 GET | 无（新） |
| 网格首屏（可见约 12 卡） | < 150ms | < 300ms | DOM 渲染 + 懒加载首屏 | 无（新） |
| 点击→载入完成（含 SDF 重建） | < 1.5s | < 4s | `fetch` 结束到 `verifyRenderOutput` 非空 | 与现有拖拽导入同链路，参考其耗时 |
| 素材栏内存 | 缩略图按需栅格化 | — | 仅保留清单 + 当前 SVG 文本 | 无（新） |

> P95 超标必须说明；超 1.2 倍直接判失败。缩略图只保留清单（~10–20KB）+ 浏览器对 `<img>` 的栅格化结果，完整 SVG 文本仅在点击时 fetch、解析后即随 `state.svgText` 只保留当前一份。

---

## 8. 风险登记册

| 编号 | 风险 | P | I | 分数 | 触发信号 | 缓解 | 兜底 | Owner |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| R1 | 彩色伪 3D 源图灰度化后噪声多、轮廓碎 | 高 | 中 | 9 | 生成后 path 数/体积异常高 | `clean` 预设 + 质检门 + outliers 标注 | 对超限项换参数（反相/手动阈值）重跑 | 资产管线 |
| R2 | 复杂素材 SVG 过大，SDF 构建慢 | 中 | 高 | 8 | 点击载入 P95 > 4s 或 path>5000 | 体积/path 预算 + 懒加载 + 单次只载一个 | 超限素材标注「高复杂度」提示，仍可载 | 前端 |
| R3 | manifest 与磁盘不一致（手改文件） | 中 | 中 | 6 | 前端点卡片 fetch 404 | 清单只由脚本生成；`test-materials.cjs` 一致性检查 | 前端对 404 显示失败态不白屏 | 资产管线 |
| R4 | 156MB 源图仍在 ROOT 内被静态托管 | 低 | 低 | 2 | 带宽被拖（他人访问源图） | 源图本就可访问，属既有行为，不加新面 | 必要时 `serveStatic` 加黑名单（待确认） | 主控 |
| R5 | 前端契约版本漂移 | 低 | 中 | 3 | 改 manifest 结构未升 version | 固定 `version:1` 断言 | 前端判版本，不兼容即隐藏并提示重跑 | 前端 |

> 分数 ≥ 6 的（R1/R2/R3）在 P0/P1 阶段门必须复核缓解是否落地。

---

## 9. DoD 与阶段门

**通用 DoD**（每个任务）：可复现（命令/截图输出）；有测试断言；不破坏既有导入路径；无死代码；文档同步（本方案 + help.js 文案）；变更记录表已填。

| 门 | 必须通过 | 阻断条件 | 签字 |
| --- | --- | --- | --- |
| G-P0 资产 | S1–S4 全过；`node scripts/build-materials.cjs` 退出码 0 | 存在 skipped 或空矢量化未说明 | 主控 |
| G-P1 骨架 | S5/S6 过；素材栏可点选载入 | 点击素材画布空（visible=0） | 主控 |
| G-P2 精修 | 第 7 章预算达标；懒加载生效；404/失败态不白屏 | P95 超 1.2 倍 | 主控 |
| G-P3 闭环 | 第 6 章测试矩阵全绿；S7 回归过 | 任一回归路径失败 | 主控 |

> 未通过本阶段门，不进入下一阶段。

---

## 10. 演示脚本

| 时间 | 动作 | 预期 | 失败兜底 |
| --- | --- | --- | --- |
| 0:00 | 启动 `node server/server.js`，打开页面 | 工作台正常，左侧「源文件」卡内出现「素材（内置图案库）」折叠区 | 若无：刷新页面 / 确认后端已启动 |
| 0:30 | 展开素材栏，点「书籍类」chip | 网格只剩书籍类 11 个素材，缩略图为黑白线稿 | 缩略图不显示：按 F12 看 404，检查 manifest 路径 |
| 1:00 | 点「书-单本」 | 画布出现对应徽章图案，上方「原始矢量预览」同步更新 | 画布空：读 console 报错，检查 `loadSvg` toast |
| 1:30 | 切「全部」，点另一类素材（如「五角星-实心」） | 画布切换为新图案，无残留 | 残留：确认 `onClearSvg` 或重建逻辑 |
| 2:00 | 点「移除图案」 | 图案清空、底座（若开）独立渲染 | — |

（演示脚本按 2 分钟核心路径展开，其余 8 分钟用于讲架构与验收口径。）

---

## 11. 交付物清单

| 交付物 | 计划路径 | Owner | 验收 |
| --- | --- | --- | --- |
| 资产生成脚本 | `scripts/build-materials.cjs` | 资产管线 | S1–S4 |
| 生成资产 | `materials/manifest.json` + `materials/<catId>/*.svg` | 资产管线 | S2–S4 |
| 前端模块 | `js/materials-library.js` | 前端 | S5–S6 |
| 面板 DOM | `index.html`（素材栏区 + script 标签） | 前端 | S5 |
| 面板样式 | `css/style.css`（`.mat-*`） | 前端 | S5 |
| 帮助文案 | `js/help.js`（source 段补素材栏说明） | 前端 | 文案覆盖 G2–G4 |
| 状态扩展 | `js/main.js`（svgSource/materialMeta） | 前端 | 5.3 验收 |
| 一致性测试 | `test/test-materials.cjs` | QA | 第 6 章 |
| 方案文档 | `plan/2026-11-27_素材栏系统内置素材方案/` | 主控 | 本册 DoD |

> 本册只做设计，不改应用代码。按 P0→P1→P2→P3 执行，每阶段结束用第 9 章验收。

---

## 附：待确认（集中）

| # | 待确认项 | 默认 | 拍板人 |
| --- | --- | --- | --- |
| Q1 | 素材栏是否加「搜索框」过滤 | 不做（仅类别筛选） | 主控 |
| Q2 | 是否在 `serveStatic` 屏蔽 `图片/` 源图 | 不改（属既有行为） | 主控 |
| Q3 | 是否加「最近使用/收藏」本地持久化 | 不做 | 主控 |
| Q4 | 缩略图是否统一固定底色（白 vs 棋盘格透明） | 白底（与 `svg-thumb` 一致） | 主控 |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-27 | 初稿：总册骨架 + 决策基线 + 数据契约 + 管线 + 验收 |
