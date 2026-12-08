# 项目数据库 · 快照完善 · 历史留存 完整解决方案（总册）

> 版本：v1.1（2026-12-08）
> 决策基线：需求原话「计划数据库的搭建，完善快照功能以及历史信息的留存，包括但不限于文生图的提示词、历史生成的所有图片」。据此锁定三条主控意图：【决策】①要有**服务端数据库**；②快照要**完整可还原**（不止参数）；③**文生图历史上限从「TTL 24h / 200 张 / 20 条引用」改为「永久留存全部」**。
> 适用仓库：`C:\Users\mumuxi\Desktop\徽章生成器-伪3D`（纯前端 Vanilla JS + PixiJS/WebGL 伪3D 渲染器；`server/server.js` 为静态托管 + AI 代理；测试为根目录 `test-*.cjs`，`node test-xxx.cjs` 直接跑）
> 文档关系：本册是总入口与**唯一真源**；`01..04` 分册只补充实现细节，不改字段语义；`roles.md` 开工前读；`p0-task-cards.md` 是可立即开工的任务卡。
> 本方案只做设计，**不改任何应用代码**。

---

## 0. 一页结论

**现状本质**：快照只存 34 个渲染参数、丢图案原始 SVG 与文本图层；文生图图片 24 小时过期、200 张即淘汰、浏览器侧最多引用 20 条；全部历史散落在 `localStorage`（约 5MB 上限）与 `server/.cache` 临时目录，没有任何数据库。

**目标**：引入**服务端 SQLite 数据库（`node:sqlite`，零新依赖）**作为项目/快照/生成历史的唯一真源，**本机图片文件永久保留**，前端降级为可用且可同步的本地缓存；快照升级为**完整项目文档**，文生图提示词与全部历史图片可按项目、按批次永久追溯。

**落地顺序**：`P0 基础工程（schema + DAO + 测试）→ P1 快照落库与完整还原 → P2 文生图素材入库 + 全部历史 → P3 项目台账 + 迁移/备份/面板 → P4 收口（旧路径下线）`，约 **11 个工作日**（估算 5 人日 + 实现 12 人日 + 测试 4 人日，见 §9）。

---

## 1. 目标、非目标与成功标准

### 1.1 目标

| # | 目标 | 用户可见结果 |
| --- | --- | --- |
| G1 | 搭建服务端 SQLite 数据库（`server/data/badge.db`），统一承载项目、快照、生成图片、调用日志 | 关掉浏览器、隔天重启服务，所有快照与生成图片仍在、可打开 |
| G2 | 快照升级为**完整项目文档**：图案 SVG 原文、完整变换、作用域材质、区域编辑、填色（含自动配色）、文本图层、底板、光照，全部可 1:1 还原 | 保存快照 → 改乱所有参数、删掉图案、改文本 → 点「应用」→ 画布与保存时执行**像素级一致** |
| G3 | 快照历史留存与追溯：每次生成一条记录，含**用户原文提示词**、**实际发送的完整提示词**、组装时使用的偏好快照、模型参数 | 快照库点任一条 → 能看到「这条徽章是怎么描述出来的」 |
| G4 | **文生图全部历史图片永久保存于本机**（不再 TTL、不再 LRU 淘汰），提示词与全部历史图片可检索、可复用 | 「生成历史」面板能翻到最早的批次，重发、矢量化、下载都可用，重启后仍在 |
| G5 | 项目台账：多个徽章项目并存、自动存稿、可恢复 | 关闭标签页再打开，画布与关闭前一致；项目列表里能切回任意项目 |
| G6 | 迁移与容灾：旧 `badge.snapshots` 自动迁移；快照库可 JSON 全量导出/导入；数据库每日自动备份 | 导入旧快照库 JSON 不丢任何图案与文字 |

### 1.2 非目标

- **不做** 多用户账号体系与权限（本机单人工作台，`HOST` 默认 `127.0.0.1`）。
- **不做** 云端同步 / 远程数据库 / 把原图上传到外部服务。
- **不做** 生成历史的「软删除」；「删除」在方案里是**隔离**（`hidden=1`，可恢复）。
- **不做** 快照之间的像素 diff、版本树合并、协作审阅。
- **不做** 让快照记录历史的每一次参数微调（那是撤销栈的职责；快照是**用户主动保存的里程碑**）。
- **不做** 修改提示词工程、变体引擎、审美画像算法（画像文件只加归档，不改语义）。
- **不做** 把 `node:sqlite` 换成 `better-sqlite3`（Node 24.12 内置 SQLite 3.50.4 已实测可用【事实】）。
- **不做** 改变现有导出（PNG/WEBM）与渲染管线的任何行为。

### 1.3 成功标准（同一组基准样例，逐条可测）

基准样例 **S1**：AI 生成「一册打开的书，右页翻起」2 张 → 将第 1 张矢量化后载入 → 再导入一个本地位图矢量化为第 2 个图案 → 手动给 3 个区域改色、1 个区域换一种材质 → 底板改「六边形」边框 → 添加 2 行文本（弧排 + 直排）→ 保存快照「S1-基线」→ 改动 12 处参数 → 应用「S1-基线」。

| # | 断言 | 判定标准 |
| --- | --- | --- |
| SC1 | 数据库落盘 | 执行后 `server/data/badge.db` 存在；`sqlite_master` 中 `type IN ('table','view')` 且非 `sqlite_` 前缀的对象 **恰好 15 个**（13 表 + 2 视图，DDL 已于 2026-12-08 用 `node:sqlite` 实测通过，清单见 01 册 §2.3） |
| SC2 | 快照完整还原（像素级） | 应用快照前后各导出一次 1024×1024 PNG，**像素差 ≤ 0.1%**、**SSIM ≥ 0.998**（对比脚本 `scripts/snapshot-e2e.mjs`，见 03 册 §7） |
| SC3 | 图案原文不丢 | 快照 JSON 中 2 条 `patterns[].svg_text` 均非空，且 `sha256` 与源一致；应用后图案数量、顺序、`svgSig` 与保存时逐项相等 |
| SC4 | 提示词全量留存 | 2 条 `generations` 记录 `user_prompt` 逐字等于输入；`prompt_used` 包含【主体】【风格】【构图】【线条】【用色】【细节】【禁止】七段；`prompt_meta_json` 非空 |
| SC5 | 图片永久保留 | 把系统时间推进 720 小时后重启服务，`/api/ai/image/<id>` 仍 200，`GET /api/history/summary` 的 `images.total` 不减 |
| SC6 | 历史全部可见 | 页面前端 `ai.results` 在恢复后**完整覆盖**库中全部可见生成记录（12 条上限取消），卡片数 = 接口返回 `total`（上限 500 内） |
| SC7 | 旧数据迁移 | 手工写入 6 条旧格式 `badge.snapshots`（含 `thumb` dataURL），写入 `migrate v1` 后：`snapshots` 表 6 条、`kind='checkpoint'`、`legacy_thumb` 非空、`patterns` 关联 0 条 |
| SC8 | 失败可降级不白屏 | 停掉后端 → 页面正常启动、快照面板显示「服务端不可用·只读缓存」、保存快照提示写本地缓存；重启后快照自动补传成功 |
| SC9 | 备份可恢复 | 执行 `node scripts/db-backup.mjs` 生成 `.db.bak`；删除 `.db` 后用备份恢复，`GET /api/snapshots?projectId=X` 返回条数与备份前相等 |
| SC10 | 无回归 | §6 测试矩阵「回归存量」全部 `test-*.cjs` 通过数 ≥ 基线（见 6.3） |

---

## 2. 总体架构

### 2.1 分层框图

```
┌─────────────────────────────────────────────────────────────── 浏览器（file/http 同源即可） ─┐
│ index.html                                                                                    │
│  ├ js/db-client.js   ★新增：唯一的数据库 HTTP 客户端（超时 4s、单次重试、失败进 pending 队列）   │
│  ├ js/history-store.js ★新增：快照 / 生成记录的前端缓存层（localStorage 引用 + 薄缓存）          │
│  ├ js/ai.js          ▲改造：结果列表改为分页拉取全部历史；生成成功后在缓存里追加 assets          │
│  ├ js/main.js        ▲改造：快照保存/应用/删除走 store；应用前取 Blob 上传/取 SVG 文本           │
│  ├ js/ui.js          ▲改造：快照列表虚拟化、生成历史面板、项目切换器（06/07 面板）              │
│  └ js/image-cache.js ★新增：API 不可用时的响应缓存层（renderer.captureThumbnail 复用）          │
└───────────────────────────────────────────────┬───────────────────────────────────────────────┘
                                                │ HTTP JSON / 二进制（同源，无 CORS 新配置）
┌───────────────────────────────────────────────▼──────────────────── server/server.js ────────┐
│ 路由：/api/projects /api/snapshots /api/assets /api/history /api/production /api/ai/*         │
│  ├ server/ai/db/index.js     ★新增：连接池（单连接）+ PRAGMA + 迁移执行器 + 事务包装           │
│  ├ server/ai/db/migrations/  ★新增：001_init.sql / 002_history.sql / 003_views.sql             │
│  ├ server/ai/db/repo.js      ★新增：DAO（projects/snapshots/assets/generations/invocations）    │
│  ├ server/ai/prompt.js       （不改）
│  ├ server/ai/prefs.js        ▲改造：文件版本 v1→v2，新增 events.archive（不参与计算）
│  ├ server/ai/store.js        ▲改造：降级为「旧缓存读取器」，写路径改走 assets 仓储
│  └ server/ai/variants.js     （不改）
└───────────────────────────────────────────────┬───────────────────────────────────────────────┘
                                                │
┌───────────────────────────────────────────────▼───────────────────────────────────────────────┐
│ server/data/badge.db  (WAL)   schema_version 3，13 表 + 2 视图（实测 15 个对象）              │
│ server/data/images/<id>.jpg|.png   原图（永久，不 TTL、不 LRU）                                 │
│ server/data/thumbs/<id>.jpg        快照/项目缩略图（JPEG q0.82，最长边 256）                    │
│ server/data/backups/badge-YYYYMMDD.db   每日/每次迁移前备份（保留 14 份）                       │
└───────────────────────────────────────────────────────────────────────────────────────────────┘
```

### 2.2 关键设计决策

| # | 决策 | 选择 | 理由 |
| --- | --- | --- | --- |
| D1 | 数据库引擎 | **`node:sqlite`（Node ≥ 22.5 内置，本机实测 24.12.0 / SQLite 3.50.4 可用）** | 零新依赖、跨平台零编译；项目现有依赖只有 `@visioncortex/vtracer`/`jpeg-js`/`pngjs`，新增原生模块会带来安装失败风险；同步 API 与现有 `fs` 同步写风格一致。代价：需启动参数 `--no-warnings` 屏蔽 ExperimentalWarning（【建议】写进 `server/package.json` 的 `start` 脚本） |
| D2 | 原图存储 | **磁盘文件 + 数据库存元数据** | 单图 0.2–3 MB，BLOB 进库会让备份与 `VACUUM` 变慢、WAL 放大；文件放 `data/images/` 便于直接拷贝／用系统看图工具打开；库损坏时图仍可保 |
| D3 | 缩略图存储 | **磁盘 JPEG（q0.82，最长边 256）** | 快照列表虚拟化后每屏最多 24 张缩略图，dataURL 直塞 JSON 会让列表接口膨胀 10 倍 |
| D4 | 快照内容 | **完整项目文档快照**（全部图案 SVG 原文 + 文本图层 + 全部渲染参数），**不自动**内嵌图片二进制 | 图片用**内容寻址引用**（`asset_id` + `sha256`），同一批生成图被多个快照引用时只存一份；引用为 0 的素材仍不删（历史要求），由用户显式清理 |
| D5 | 幂等写入 | 所有写接口支持 `Idempotency-Key`（UUID），服务端建 24h 去重表 | 自动存稿频繁调用 + 前端「单次重试」，没有幂等键会产生重复快照 |
| D6 | 数据库版本化 | `schema_version` 表 + 编号 SQL 迁移，**同一引擎在应用内自动执行** | 用户会直接 `node server/server.js`，不允许「手动跑迁移脚本」这种易忘步骤；迁移前自动备份 |
| D7 | 前端降级 | **服务端为唯一真源；`localStorage` 只存引用与待同步队列** | 后端不可用或用户用静态服务器打开时页面必须能启动（现状 `js/ai.js:285` 已有「后端未启动」提示）；恢复后 `pending` 队列自动补传 |
| D8 | 历史可见数量 | 服务端接口上限 **500 条/页**，前端分页「更早结果」；数据库**不设条数上限** | 兼顾「全部历史」与首屏渲染成本（DOM 卡片 500 条约 0.4s，见 §7） |
| D9 | 旧图片来源 | 迁移时把 `server/.cache/ai/*` 中仍有效的图**迁入** `assets`，过期的只迁移 sidecar 元数据并标 `file_state='expired'` | 满足「全部历史」在能力范围内的最大化；过期文件已物理删除，如实标记而不是伪造 |
| D10 | 删除语义 | AI 结果卡「删除」= **隔离**（`hidden=1`）；快照「删除」= 真删（有二次确认 + 可先导出） | 用户删除生成结果多为一键多选误触，符合「历史留存」主诉求；快照是用户显式管理的对象，保留真删语义 |

### 2.3 运行时数据流

**(a) 一次手动保存快照**

```
点「保存快照」→ ui.openSnapshotNameModal
 → main.onSaveSnapshot(name)
    1. renderer.captureThumbnail(256) → dataURL（PNG）
    2. captureParams()（升级为 captureProjectDoc()，TEXT_ASSETS 引用预取 SVG 文本）
    3. dbClient.post('/api/snapshots', { idempotencyKey, projectId, kind:'manual', name, doc, thumbDataUrl })
    4. 服务端：事务内 upsert project → insert snapshot → upsert patterns（按 sha256 去重）
               → insert snapshot_patterns → patch projects.current_snapshot_id → 写 thumb 文件
    5. 200 → 刷新左侧列表（本地缓存插入）+ toast「已保存快照」
    失败 → 本地 pending 队列 + toast「服务端不可用，已暂存本地，恢复后自动补传」
```

**(b) 应用快照**

```
点「应用」→ main.onApplySnapshot(id)
 1. GET /api/snapshots/:id?include=doc → { doc, patterns:[{id,svg_text}], blobMap:{asset_id:{url,mime}} }
 2. 无项目 / 当前项目为空 → 直接 restoreProject(doc)
 3. 当前项目已有内容 → autoSaveCurrent() → 新建项目(SNAPSHOT:<name>) → restoreProject(doc)
 4. restoreProject：图案按 sha256 与 doc.pattern_order 逐项 buildPatternItem（保 id/变换/作用域/填色/区域）
                    → textLayers.deserialize → base/mat/light/layers → rebuildSdf → applyRegionTextures
 5. 每个 asset 在其出现位置用 fetch(url) → Blob 替换占位（失败 = 棋盘格占位 + 角标「原图缺失」）
```

**(c) 一次文生图**

```
js/ai.js generateBatch → POST /api/ai/text2image（不变）
 服务端 text2image() 内：
   ① 写调用开始行（invocations.status='running'）
   ② 落原图 → assets（source='generated'，永久）
   ③ 写 generations（user_prompt / prompt_used / prompt_meta_json / prefs_snapshot / variant_*）
   ④ 写 invocation_assets（asset ↔ invocation ↔ group）
   ⑤ 回填 projects/groups/image_groups（若请求带 projectId / workspaceId）
   ⑥ invocations.status='succeeded'
 失败分支：status='failed' + error_code/error_msg + 401 原文（供「上游原文」面板复现）
```

---

## 3. 数据契约（唯一真源）

> 以下 TypeScript 接口即**传输层（HTTP JSON）与服务端仓储**的正式契约；数据库列名见 01 册 §2 的 DDL，二者由 01 册 §2.4 映射表一一对应。字段出现「// 单位」者，单位为该字段唯一有效语义，禁止在其他文档另定。

### 3.1 核心接口

```ts
/* ---------- 通用 ---------- */
type ISO = string;                         // "2026-12-08T08:46:56.000Z"（服务端统一 UTC ISO 8601）
type Sha256 = string;                      // 64 位小写十六进制
interface Envelope<T> { code: 0; msg: 'success'; data: T }
interface ErrorEnvelope { code: 10002 | 10003 | 10004 | 10006 | 10007 | 10008; msg: string; detail?: string }

/* ---------- 项目 ---------- */
interface Project {
  id: string;                // 'prj_' + base36 时间 + '_' + 6hex
  title: string;             // 1..80 字
  status: 'active' | 'archived';        // archived = 列表里隐藏
  thumbUri: string | null;   // '/api/assets/thumb/<id>' | 'data:image/jpeg;base64,...'
  docVersion: number;        // 快照文档 schema 版本，当前 2
  createdAt: ISO; updatedAt: ISO; lastOpenedAt: ISO;
  counts: { snapshots: number; patterns: number; generations: number; assets: number };
  currentSnapshotId: string | null;
}

/* ---------- 快照 ---------- */
interface SnapshotMeta {
  id: string;                // 'snp_' + base36 时间 + '_' + 6hex
  projectId: string;
  name: string;              // 1..80 字，默认「快照 N」
  kind: 'manual' | 'autosave' | 'checkpoint';   // manual = 用户手动；autosave = 自动存稿；checkpoint = 迁移/导入
  origin: 'web' | 'import' | 'legacy-migrate';
  docVersion: number;        // 2
  thumbUri: string | null;
  note: string;              // ≤ 500，用户备注
  tags: string[];            // ≤ 8 个，每个 ≤ 24 字
  createdAt: ISO;
  summary: {                 // 列表展示用，服务端从 doc 抽取（口径见 02 册 §3.2）
    materialKey: string; baseShape: string; clipMode: 'solid'|'inner'|'none';
    patternCount: number; textCount: number; boxCount: number;
    sizeBytes: number;       // doc_json 字节数
  };
  pinned: boolean;           // 置顶
}

interface PatternRecord {    // 内容寻址的图案原文
  id: string;                // 'pat_' + base36 时间 + '_' + 6hex
  sha256: Sha256;
  svgText: string;           // 原始 SVG 字符串（≤ 8 MB）
  source: 'ai-generate' | 'local-upload' | 'raster-import' | 'builtin-material' | 'region-edit';
  name: string;              // ≤ 120
  assetId: string | null;    // AI 来源时指向原位图
  createdAt: ISO;
}

/* ★ 快照文档 = captureParams() 的完整升级版（唯一真源） */
interface SnapshotDocV2 {
  docVersion: 2;
  mat: { key: string; specular: number; metallic: number; roughness: number; shininess: number };
  tex: { type: number; scope: number; density: number; depth: number; blur: number; angle: number; falloff: number };
  layers: { chamferWidth: number; chamferHeight: number; chamferFalloff: number;
            reliefHeight: number; reliefSoft: number; baseHeight: number; depthScale: number };
  light: { px: number; py: number; intensity: number; color: [number,number,number];
           ambient: number; fill: number };
  base: { enabled: boolean; shape: string; borderWidth: number;
          borderMaterial: string; fillColor: [number,number,number] };
  /** 图案栈，顺序 = z（[0] 最底层） */
  patterns: Array<{
    id: string;                       // 原 pattern id（pat-...），恢复时沿用
    name: string; source: string;
    svgSha256: Sha256;                // 必填；为空则拒绝保存（防止"丢图案原文"）
    renderMode: 'auto' | 'solid' | 'stroke';
    transform: { x: number; y: number; scale: number; rotation: number };  // x/y: px@2048；rotation: 度
    visible: boolean;
    material: string | null;          // null = 跟随整体 state.mat
    materialOverride: { specular?: number; metallic?: number; roughness?: number; shininess?: number } | null;
    tex: { type: number; scope: number; density: number; depth: number; blur: number; angle: number; falloff: number } | null;
    matPriorityOverride?: boolean;
    fill: { color: string | null;     // '#rrggbb' | 'none' | null
            fills: Record<string, string>;   // 区域 id → '#rrggbb'
            auto: Record<string, unknown> | null };   // 自动配色结果快照（原样存）
    regions: Array<Record<string, unknown>> | null;    // 区域编辑字段（原样存）
    aiMeta: {                          // AI 来源追溯（source='ai-generate' 时必填）
      assetId: string; generationId: string; prompt: string; promptUsed: string;
      variantLabel: string; provider: string; model: string; size: string; detail: string;
      vectorize: { threshold: number; auto: boolean; invert: boolean; preset: string };
      generatedAt: ISO;
    } | null;
    materialMeta: Record<string, unknown> | null;     // 内置素材来源
  }>;
  activePatternId: string | null;
  patternGroupTransform: { x: number; y: number; scale: number; rotation: number };
  baseTransform: { x: number; y: number; scale: number; rotation: number };
  layerMode: 'pattern' | 'base' | 'group' | 'text';
  baseVisible: boolean; unlit: boolean; baseDebug: 0 | 1 | 2 | 3;
  clipMode: 'solid' | 'inner' | 'none';
  lineArt: { enabled: boolean; boost: number; relief: number };
  renderMode: string;
  textLayers: unknown[];              // NS.textLayers.serialize() 的逐字输出
  textVisible: boolean;
  textMatOn: boolean;
  textShadow: { on: boolean; maxDist: number; alpha: number; color: [number,number,number];
                offsetX: number; offsetY: number };
  lightAnim: { on: boolean; speedDegPerSec: number; seconds: number; fps: number; elevation: number };
  /** 二进制引用：文案里出现 <img data-asset="<id>"> 时，前端按 id 取 Blob 并替换 */
  assets: Array<{ assetId: string; role: 'pattern-source' | 'text-image' | 'base-texture' }>;
  camera: { zoom: number; centerX: number; centerY: number } | null;   // 可选，恢复后尽量回到同一视角
}

/* ---------- 生成图片（素材） ---------- */
interface AssetMeta {
  id: string;                // 'ast_' + base36 时间 + '_' + 6hex
  sha256: Sha256;
  mime: 'image/jpeg' | 'image/png' | 'image/webp';
  bytes: number;
  width: number; height: number;
  source: 'generated' | 'uploaded' | 'builtin' | 'migrated-cache' | 'text-image';
  fileState: 'ok' | 'expired' | 'missing';   // expired = sidecar 在、原图已不存在
  uri: string;               // '/api/assets/<id>'（fileState != 'ok' 时返回 410）
  thumbUri: string | null;
  createdAt: ISO; hidden: boolean;
  generationId: string | null;
}

/* ---------- 文生图历史 ---------- */
interface GenerationRecord {
  id: string;                // 'gen_' + base36 时间 + '_' + 6hex
  invocationId: string;
  workspaceId: string;       // 浏览器工作台实例 id（UUID，localStorage badge.workspaceId）
  projectId: string | null;
  groupId: string;           // 'grp_...'
  variantId: string; variantLabel: string;
  axes: Array<{ axis: string; bias: string }>;
  userPrompt: string;        // 用户原文（≤ 200 字，服务端再截断一次）
  promptUsed: string;        // 实际发送的完整提示词（≤ max_total 1000 字）
  promptMeta: {              // 组装输入的可追溯快照
    promptVersion: string;   // 'v2'
    detail: 'simple' | 'standard' | 'rich';
    prefsApplied: Array<{ axis: string; bias: string }>;
    prefsSnapshot: Record<string, unknown>;   // aiPrefs.summary() 原始输出
    variantPatch: string;    // 变体追加句
    duplicateTerms: string[];
  };
  provider: string; model: string; size: '1024x1024' | '2048x2048';
  isPreferred: boolean;
  assetId: string;
  createdAt: ISO;
}

/* ---------- 调用日志 ---------- */
interface Invocation {
  id: string;                // 'inv_' + base36 时间 + '_' + 6hex
  provider: string; model: string; status: 'running' | 'succeeded' | 'failed';
  httpStatus: number; elapsedMs: number;
  errorCode: string | null; errorMsg: string | null; upstreamRaw: string | null;
  requestIp: string;         // 记录本机来源，便于排查误访问
  userAgent: string;         // 截断 300 字
  createdAt: ISO; finishedAt: ISO | null;
}
```

### 3.2 唯一编辑入口与写入协议

- 【决策】**唯一真源** = `badge.db`；`localStorage` 只允许存：`badge.workspaceId`、`badge.db.pending`（待同步队列）、`badge.aiResults.ref`（最近结果引用，仅用于离线冷启动占位）。
- 【决策】**快照唯一写入口** = `POST /api/snapshots`（新建）与 `PATCH /api/snapshots/:id`（改名 / 备注 / 标签 / 置顶）。任何代码不得直写 `snapshots` 表。
- 【决策】**素材唯一写入口** = `POST /api/assets`（multipart 或 base64 JSON，二选一由 03 册 §3 定：**采用 base64 JSON + `Content-Length ≤ 28MB`**，复用现有 `readRawBody`）与 `DELETE /api/assets/:id`（= 隔离，不物理删）。
- 写请求头：`Content-Type: application/json`；可选 `Idempotency-Key: <uuid>`。
- 读接口一律返回 `Envelope`；`code=0` 才视为成功。

### 3.3 约束表

| 字段 | 约束 | 校验失败处理 |
| --- | --- | --- |
| `project.title` | 长度 1–80，去首尾空白 | 空 → 用 `未命名项目 <n>`；超长 → 截断到 80 并 `warnings.push` |
| `snapshot.name` | 长度 1–80 | 空 → 「快照 N」；超长截断 |
| `snapshot.tags` | ≤ 8 个，每个 ≤ 24 字 | 超出丢弃并 `warnings` |
| `doc.patterns[].svgSha256` | 必填、64 位小写 hex、与 `patterns.svg_text` 复算一致 | **拒绝保存**（`code=10008`）并在前端提示「图案原文缺失，拒绝保存以免丢图」 |
| `doc.patterns.length` | 0–20（与 `main.js:119 MAX_PATTERNS` 一致） | > 20 → 拒绝（`10008`） |
| `pattern.svg_text` | ≤ 8 MB | 拒绝该图案；`10008` |
| `textLayers` | 数组 ≤ 50 层；序列化字符串 ≤ 2 MB | > 50 层 → 截断并 `warnings`；> 2MB → 拒绝（`10008`） |
| `doc_json` 总量 | ≤ 16 MB | 拒绝（`10008`），提示「快照过大，请减少图案数量」 |
| `thumbDataUrl` | `data:image/(png|jpeg|webp);base64,` 开头，解码 ≤ 512 KB | 非法 → 丢弃缩略图，快照照存（`thumbUri=null`） |
| `generation.user_prompt` | ≤ 200 字 | 服务端截断至 200（记 `prompt_meta.truncated=true`） |
| `generation.prompt_used` | ≤ PROMPT_LIMITS.maxTotal | 与 prompt.js 同源截断 |
| `assets` 单文件 | ≤ 20 MB（沿用 `MAX_IMAGE_BYTES`） | `10004` |
| `page` / `limit` | `limit ∈ [1, 500]`，`offset ≥ 0` | 越界 → clamp |
| `HOST` 非 `127.0.0.1`/`localhost` 时的写接口 | 【建议】要求 `X-Workbench-Token` 与环境变量 `WB_TOKEN` 一致 | 401；本机回环地址不校验（保持现状零配置） |

### 3.4 旧数据迁移表

| 旧位置 / 字段 | 新位置 | 规则 |
| --- | --- | --- |
| `localStorage['badge.snapshots']`（`[{id,name,time,thumb,params}]`） | `snapshots` + `projects` | `kind='checkpoint'`、`origin='legacy-migrate'`；`doc = upgradeDocV1(params)`；`thumb` dataURL 原样写入 `legacy_thumb`，同时写 `thumbs/` 文件；**`created_at` 用 `time` 解析失败时用迁移时间**；全部挂到新建项目「迁移的旧快照」 |
| `params.patternItems[].svgText` | `patterns.svg_text` | 按 `sha256` upsert，同一 SVG 跨快照只存一份 |
| `params.patternItems[]`（`id/name/source/svgSig/renderMode/transform/visible/material/materialOverride/tex/matPriorityOverride/fill/regions/aiMeta/materialMeta`） | `doc.patterns[]` | 逐字段搬移；`svgSig` 不搬（由 `sha256` 取代，恢复时重算 `svgSig` 并校验）；`fill.color` 为"状态"时的取色规则见下 |
| `fill.color`（运行时可能是状态对象而非 `'#rrggbb'`） | `doc.patterns[].fill.color` | 保存时**先归一**：若为字符串直接存；若为对象且有 `color` 字段取其值；若为对象且无颜色 → 存 `currentPatternFillColorHex()` 的当前实际绘制色（`NS.ui.rgbToHex` 同算法），仍取不到存 `null` |
| `localStorage['badge.aiResults']` | 仅保留最近 20 条引用到 `badge.aiResults.ref`（不迁移进库） | 图片与元数据已由服务端 `assets`/`generations` 承载；迁移时对每条若有 `id` 且库中无对应记录，则补一条 `assets(file_state='expired')` 元数据 |
| `server/.quota.json` | **不变**（仍为日计数文件） | 与历史无关，迁移会引入额度过期逻辑风险 |
| `server/.prefs.json`（version 1） | **不变**（继续作为算法输入）+ `prefs_events` 表追加 | `prefs.js` 版本保持 1（不改 `test-ai-prefs.cjs:178` 的 `version:99 → recovered` 断言）；改为在 `record()` 成功后**追加**一行 `prefs_events`，`reset` 时同步标记 `reset_at` |
| `server/.cache/ai/img_*.json` / `img_*.png|jpg` | `assets` + `data/images/` | 文件存在 → 复制至 `images/`，`source='migrated-cache'`，`fileState='ok'`；文件缺失 → 只迁元数据，`fileState='expired'`；迁移后 `.cache/ai` 目录改名为 `.cache/ai.old`（保留 7 天后由运维手删，不自动删） |

**docVersion 升级函数（`js/snapshot-doc.js` 与服务端 `server/ai/db/doc.js` 共用同一份 JS，Node 侧 `require`，浏览器侧 IIFE 挂 `NS.snapshotDoc`）**

```ts
upgradeDoc(raw: unknown, fromVersionGuess?: number): { doc: SnapshotDocV2; warnings: string[] }
```
规则：①逐字段白名单拷贝，未知字段丢弃但记 `warnings`；②缺 `textShadow/lightAnim/textMatOn` 的旧快照填入 `defaultState()` 对应值（与「旧快照缺键 → 保持当前状态」的旧语义相比**更严格**，因为目标是可还原）；③`patterns[].svgSha256` 缺失时用 `svgText` 现算，无 `svgText` 则丢弃该项并 `warnings.push('图案 <id> 缺原文，已跳过')`。

---

## 4. 关键管线

### 4.1 启动与「后端不可用」降级

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | `server.js` 启动即开库 | `db.open()` → `PRAGMA journal_mode=WAL / synchronous=NORMAL / foreign_keys=ON / busy_timeout=3000`；执行迁移；`db.selfCheck()`（`PRAGMA integrity_check` 仅取首行） | 开库失败 → 打印原因并以「无数据库模式」启动：所有 `/api/{projects,snapshots,assets,history}` 返回 `code=10003`，`/api/ai/*` 与静态资源仍可用 |
| 2 | 启动后台任务 | ①过期 `invocations(running)` 置 `failed(重启中断)`；②每日 03:00 备份（`setTimeout` 链）；③`.cache/ai` 一次性迁移（若目录存在且 `migrated` 标记未写） | 任一任务异常只 `console.warn`，不退出 |
| 3 | 浏览器 `js/db-client.js` 探测 | `GET /api/db/health`（1000ms 超时） | 失败 → `NS.dbClient.available=false`；页面正常启动，UI 显示离线角标 |
| 4 | 前端补传 | 若 `badge.db.pending` 非空 → 依次重放（每次 4s 超时、单次重试、退避 2s） | 仍失败 → 保留队列，下次启动再试 |

### 4.2 快照保存 / 自动存稿

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 触发 | 手动：按钮；自动：`withHistory` 每提交 **3000ms** 防抖 + `beforeunload` 立即执行（`navigator.sendBeacon('/api/snapshots/autosave')`） | `sendBeacon` 大小上限 ~64KB → 自动存稿只存 **doc 差异过大的完整文档**，超 64KB 时退化为 `fetch(..., {keepalive:true})` |
| 2 | 生成 doc | `captureProjectDoc()`：基于 `captureParams()`（`main.js:529`）+ 提取 `patterns[].svgText` → `svgSha256`（浏览器 `crypto.subtle.digest`，需 **HTTPS/localhost 安全上下文**；`file://` 下不可用 → 回退到 `js/sha256.js` ★新增的纯 JS 实现，≥ 1MB/s） | 摘要失败 → 不落库，toast 错误（绝不存无 hash 的图案） |
| 3 | 去重 | 若 `doc` 与**最近一次自动存稿**的 `doc_hash` 相同 → 跳过（服务端以 `sha256(doc_json)` 判重，24h 内 `kind='autosave'` 同一 hash 直接返回既有记录） | — |
| 4 | 落库 | 见 2.3(a) 第 4 步（事务内 ≤ 16 MB 写入，实测 P95 < 60ms，见 §7） | 磁盘满 → `10003` + 前端提示；不丢内存中状态 |
| 5 | 列表 | 自动存稿在 UI 里与手动快照分开展示：`kind='autosave'` 默认折叠，最多保留 **最近 30 条**（服务端 `DELETE /api/snapshots?kind=autosave&keep=30` 在写入后异步清理） | 清理失败不阻断 |

### 4.3 快照应用（完整还原）

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 取文档 | `GET /api/snapshots/:id?include=doc` | 404 → toast「快照已不存在，已刷新列表」 |
| 2 | 升级文档 | `upgradeDoc(doc)` | 有 `warnings` → 应用后 toast 汇总（最多 3 条） |
| 3 | 保护当前 | 当前项目有未保存改动 → 先 `autosave` 一条，再新建项目分支 `SNAPSHOT:<name>`（`projects.title` 加后缀 `· 来自快照`） | 自动存稿失败但仍内存可用 → 询问用户「继续（当前内容可能丢失）/取消」 |
| 4 | 还原图案 | **不做「长度相等且 svgSig 相同」的快速路径**（现状 `main.js:630-631` 的快速路径只在图案完全相同时生效，是"丢图"主因之一）；一律按 `doc.patterns` **顺序重建**：`buildPatternItem(svgText, name, source, aiMetaOrMaterialMeta, renderMode)` → 覆盖 `id/transform/visible/material/materialOverride/tex/matPriorityOverride/fill/regions` → 校验 `svgSig` | 单个图案解析失败 → 跳过并在画布上留 `warnings` 提示；其余照常 |
| 5 | 还原文本 | `NS.textLayers.deserialize(doc.textLayers)`；清空 `boxBaked/boxPrev/boxVersion/textAtlas` 后逐层 `refreshTextLayer(id, true)` + `syncTextPass()` | 单层失败 → 该层置 `visible=false` 并提示 |
| 6 | 还原其他 | `mat/tex/layers/light/base/baseTransform/patternGroupTransform/layerMode/clipMode/lineArt/renderMode/textMatOn/textShadow/lightAnim/textVisible/unlit/baseDebug` 逐项赋值（复用 `applySnapshotParams` 的字段写法） | — |
| 7 | 重渲染 | `rebuildSdf()` → `applyRegionTextures()` → `NS.ui.resetAll()` → `sync({ immediate: true })` | — |
| 8 | 图片就位 | 对 `doc.assets` 逐个 `fetch(uri)` → `assetUrl` 缓存；文案中的 `data-asset` 替换为 `blob:` URL | 410（原图过期）→ 用缩略图放大占位 + 角标「原图缺失」 |

### 4.4 文生图持久化

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 记录开始 | `invocations` 插行（`status='running'`），返回 `invocationId` | 写失败 → 继续生成，仅 `console.warn`（不能让日志失败拖垮主流程） |
| 2 | 组装提示词 | 现有 `assemblePromptV2`（`server.js:202-208`）**不变** | — |
| 3 | 调上游 | 现有 `callProvider`（`server.js:215`）**不变** | 失败 → 更新 invocation 为 `failed` + `raw` 原文（现状只回传给前端、不落库，刷新即丢） |
| 4 | 存图 | `assets.put(buffer, meta)`：流式写 `images/<id>.<ext>` → 计算 `sha256` → 插入行 → 若同 `sha256` 已存在则复用旧 `asset_id` 并删除新文件（内容寻址去重） | 磁盘失败 → 仍返回图片（`/api/ai/image/:id` 回退读内存 Buffer 15 分钟），`generations` 记 `asset_id=''` 并 `warnings` |
| 5 | 写生成记录 | `generations` 全字段（含 `prefs_snapshot = aiPrefs.summary()` 的深拷贝） | 失败 → 见步骤 4 降级 |
| 6 | 入组 | `image_groups` + `invocation_assets`；若请求带 `projectId` → `projects.current_group_id` | — |
| 7 | 响应 | 现有响应体保持兼容；**新增** `data[0].generation_id`、`data[0].asset_id` | — |

### 4.5 启动时重建 AI 结果网格

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 拉历史 | `GET /api/history/generations?limit=120&offset=0`（按 `created_at` 倒序，`hidden=0`） | 失败 → 用 `badge.aiResults.ref` 渲染离线占位（现状行为保留，`ai.js:644-662`） |
| 2 | 分组渲染 | 与现状相同的 `createGroupNode` + `createCard`；组头显示「N 张 · 提示词摘要」；`preferred` 从库读 | — |
| 3 | 翻页 | 列表底部「加载更早的 120 条」，直到 `offset ≥ total` | — |
| 4 | 重发 | 「重生成」 = 用原 `user_prompt/detail/size` 再生成一条**新**记录（原记录不改） | — |

### 4.6 备份与恢复

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 触发 | 每日 03:00 + 迁移前 + 手动 `node scripts/db-backup.mjs` | 时间跨天未运行 → 启动时检测 `backups/` 最新日期，超 24h 立即补一次 |
| 2 | 执行 | `db.prepare('VACUUM INTO ?').run(absPath)`（SQLite 3.27+ 支持，可在 WAL 下安全执行；结果是一个完整干净副本） | 失败 → 回退 `fs.copyFileSync`（含 `-wal`/`-shm`）并 `console.warn('一致性不保证')` |
| 3 | 保留 | 保留最近 **14** 份 + 每月 1 份（共上限 24 份） | 超出只删最旧 |
| 4 | 恢复 | `node scripts/db-restore.mjs <file>`：校验 `PRAGMA integrity_check` = `ok` → 备份当前 → 覆盖 → 提示重启 | 校验失败拒绝恢复 |

---

## 5. 逐项落地（对应需求的每一个问题，附带根因定位）

> 根因均指向具体 `文件:行号`（2026-12-08 现状快照）。改动逐条列出；验收标准均可在 §6 找到对应测试文件与数字。

### 问题 1｜没有数据库：全部状态散落在 localStorage 与临时缓存目录

**目标**：建立 `badge.db` 作为唯一真源（G1/G5）。

**根因**
- `js/main.js:518-526`：`SNAPSHOT_KEY='badge.snapshots'`，整个快照库（**含 base64 缩略图**）写进 `localStorage`。
- `js/ai.js:608-620`：`persistResults()` 只把结果**引用**写 `localStorage`（截 20 条），图片本体在 `server/.cache/ai` 下 24h 过期（`server/ai/store.js:23-25`）。
- `server/server.js:155-156`：`aiStore.cleanup()` 每次启动即执行淘汰。
- 全仓无任何 `indexedDB` 使用（已检索 `js/`，0 命中），无数据库。

**改动**
1. 新增 `server/ai/db/index.js`、`migrations/001_init.sql`、`repo.js`（见 01 册 §2/§4）。
2. `server/server.js` 顶部：`const db = require('./ai/db').open()`；注册 `/api/db/health`、`/api/projects*`、`/api/snapshots*`、`/api/assets*`、`/api/history*` 路由（01/03 册）。
3. `server/package.json`：`"scripts": { "start": "node --no-warnings server.js" }`；`"engines": { "node": ">=22.5" }`。
4. `.gitignore` 追加 `server/data/`；新增 `server/data/.gitkeep` 与 `server/data/README.md`（说明备份与恢复）。

**验收**：SC1；`node test-db-schema.cjs` ≥ 22 断言全绿。

---

### 问题 2｜快照「不完整」：图案原文不存，应用快照会丢图案与文字

**目标**：快照 = 可 1:1 还原的完整项目文档（G2）。

**根因**
- `js/main.js:551-572`：快照 `patternItems` **存了** `svgText`，但 `js/main.js:629-631` 的还原逻辑只有在「长度相等且每项 `svgSig` 都相等」时才逐项回放，否则走 `main.js:646` 的重建分支；而 `main.js:631` 的 `matches` 判定要求**顺序与 id 同时匹配**——一旦用户在保存后又导入过新图案（当前栈变化），就整体重建。重建分支依赖 `buildPatternItem`（`main.js:3622`），它把 `svgText` 重新解析：只要某次导入的 `svgText` 含有快照后修改过的内容（如区域编辑后 `region-edit` 生成的改写 SVG），`svgSig` 就变，**`applySnapshotParams` 也不会再报错，只是静默换成另一份几何**。
- 更直接的缺陷：`captureParams()` 把 `fill.color` 原样存下（`main.js:567`），而运行时 `fill.color` 可能是**状态对象**（"跟随区域填色"等语义），恢复后 `applyPaint` 取到的颜色可能与保存时不同。
- `captureParams()` **完全不含** `state.textShadow`、`state.lightAnim`、`state.textMatOn`（`main.js:529-587` 全字段清单可核对），因此「应用快照」后文本阴影方向与光照动画设置**保持当前值**，与快照保存时不一致。
- 应用快照**不清撤销栈**：`applySnapshotParams`（`main.js:599-700`）直接写 `state`，随后用户按 `Ctrl+Z` 会把 `history` 恢复成"应用前"的文本层，而图案栈不回滚 → **状态撕裂**。
- `applySnapshotParams` 在缺字段时静默保留当前值（如 `main.js:622 base.shape || 'circle'`、`main.js:684 if (p.renderMode)`），导致"部分字段来自快照、部分来自当前"，不可判定。

**改动**
1. 新增 `js/snapshot-doc.js`（浏览器 IIFE）+ `server/ai/db/doc.js`（`module.exports`），**同一份源文件**用「UMD 薄壳」同时导出（写法：`if (typeof module === 'object') module.exports = API; if (typeof window !== 'undefined') (window.Badge = window.Badge || {}).snapshotDoc = API;`）。
2. `js/main.js`：
   - 新增 `captureProjectDoc()`：在 `captureParams()` 基础上补 `textShadow/lightAnim/textMatOn`、`patterns[].svgSha256`、`patterns[].fill.color` 归一（§3.4 规则）、`textLayers`、`assets[]`。
   - `applySnapshotParams(p)` 改名为 `restoreProjectDoc(doc, opts)`：**严格模式**——缺字段用 `defaultState()` 默认值并 `warnings`，不保留当前值。
   - `onApplySnapshot`：`history.clear()`（应用快照是一次原子替换，不进撤销栈）；然后 `restoreProjectDoc`。
   - `onSaveSnapshot` 改走 `NS.dbClient`（§2.3a）。
3. `js/renderer.js`：新增 `captureThumbnailAs(mime, quality, maxSize)`；`captureThumbnail` 保留为兼容包装。JPEG 质量 0.82、默认 256。
4. `js/ui.js:1676-1726 buildSnapshotRows`：把 `aiMeta` 读取位置改为 `p.patterns[active]?.aiMeta`（现状 `p.aiMeta` 恒 undefined，该 5 行对比表**从未显示过**），并把对比表扩展为「快照 / 当前 / 差异标记」。

**验收**：SC2、SC3；`node test-snapshot-doc.cjs`（≥ 40 断言，覆盖 docVersion 升级、字段白名单、颜色归一、sha 校验）。

---

### 问题 3｜快照「不完整」之二：快照明细面板的 AI 行恒为空

**根因**：`js/ui.js:1679-1680` 读 `p.aiMeta` / `st.aiMeta`，但快照根对象从未有 `aiMeta` 字段（它是**图案项**的字段，`main.js:555` 存于 `patternItems[i].aiMeta`）；`state.aiMeta` 也不存在。→ `if (ai)` 恒 false，用户永远看不到「生成提示词 / 生成模型 / 生成尺寸 / 矢量化 / 生成时间」。

**改动**：`buildSnapshotRows(p, st, ctx)` 增加第三参数 `ctx = { activeIndex, layersDiff }`；AI 行数据源改为 `p.patterns[i].aiMeta`，并额外增加「提示词全文」折叠块（`<details>`）与「查看原图」（`assetId` → `/api/assets/:id`）。

**验收**：`node test-snapshot-detail.cjs` ≥ 12 断言（含「有 aiMeta 的图案会渲染 5 行」与「无 aiMeta 时 0 行」）。

---

### 问题 4｜文生图提示词没有留存：库里没有，重启即丢

**目标**：提示词全量可追溯（G3）。

**根因**
- `server/server.js:222-238`：`prompt_used` 确实写进了 sidecar；但 sidecar 在 `server/.cache/ai`，**24h 后随图片一起被 `cleanup()` 删除**（`store.js:100-119`），重启也照删。
- 组装输入（变体补丁、偏好档位、细节档、重复词）没有保存：`server.js:197-208` 用到的 `prefsSummary / variant / prefPhrases` 只在内存。
- 失败调用（欠费/限流）与上游原文不落库（`server.js:257-265` 只回给前端）。

**改动**
1. 新增 `migrations/002_history.sql`：`generations`、`invocations`、`prefs_events`、`image_groups`、`invocation_assets`（01 册 §2 全量 DDL）。
2. `server/server.js text2image()` 按 §4.4 插桩，**响应体字段只增不改**。
3. `POST /api/ai/prefer` 成功后追加 `prefs_events`（chosen/siblings/variant/axes/at）。
4. 前端 `js/ai.js:861-899 openPromptViewer` 增加「组装输入」区：变体侧重、偏好档位、细节档、提示词版本（读 `r.prompt_meta`）。

**验收**：SC4；`node test-history-api.cjs`（≥ 30 断言）、`node test-ai-api.cjs` 回归全绿。

---

### 问题 5｜历史图片被淘汰：24h 过期 / 200 张 / 256MB 上限 / 前端只留 20 条

**目标**：全部历史图片永久保留（G4）。

**根因**
- `server/ai/store.js:23-25`：`ttlHours=24`、`maxFiles=200`、`maxBytes=256MB`；`cleanup()` 在 `save()` 末尾与启动时（`server.js:156`）执行 → **图片是临时缓存语义**。
- `server/server.js:487-489`：`/api/ai/results` 的 `limit` 上限由 `store.list()` 夹到 **50**（`store.js:187`）。
- `js/ai.js:610`：`persistResults()` 只持久化 `slice(0,20)`；`js/ai.js:649` 只拉 20 条。

**改动**
1. 原图写 `server/data/images/`（永久），`assets` 表为元数据真源；`store.js` 保留为**只读兼容层**（`getForLegacy()`），不再被 `text2image` 写路径调用。
2. 新增 `GET /api/history/generations?limit&offset`（上限 500/页）与 `GET /api/history/summary`（总数、按项目/按天计数）。
3. 前端 `ai.js`：`restoreResults()` 改为分页；「删除」改为 `PATCH /api/history/generations/:id {hidden:true}`（新增接口）。
4. 提供「导出全部历史索引」按钮：下载 `history-index.json`（元数据 + 本地路径），**不打包图片**（图片已在磁盘，避免 100MB 级下载）。

**验收**：SC5、SC6；`node test-history-retention.cjs`（构造 250 张、推进时钟 720h，断言全在）。

---

### 问题 6｜撤销栈与快照/项目互相撕裂

**根因**：`js/history.js:108-110 clear()` 存在，但 `applySnapshotParams` 不调用；同时 `js/ai.js` 把新图案交给 `addPattern`（`main.js:3678`）**不记历史**（该函数末尾无 `withHistory`），因此「导入 → 撤销」撤销不到导入动作，而快照应用后 `Ctrl+Z` 只能撤文本 → 状态不一致。

**改动**
1. `applySnapshotParams → restoreProjectDoc` 末尾 `history.clear()`。
2. `addPattern` 包一层 `withHistory('导入图案', …)`；`removePattern`（`main.js:482`）同样包一层（**⚠ 升级为 P0 前置项**：现状删除图案不可撤销，与快照比对本就容易丢东西）。
3. `history` 的 `capture/restore` 扩为包含 `base.enabled/shape/borderWidth/borderMaterial/fillColor`（现状仅 `textLayers + patterns`，`main.js:2375-2415` 已含 `base`，核对即可，无需改）。
4. 项目切换 / 快照应用后 `history.clear()` + `ui.renderSnapshots` 重绘。

**验收**：`node test-history.cjs` 回归全绿 + `test-snapshot-apply.cjs` 断言「应用快照后 `canUndo()===false`」。

---

### 问题 7｜项目切换与自动存稿缺失

**根因**：`main.js:114` 只有一个全局 `state`，无项目概念；刷新页面全部丢失（`localStorage` 只存快照，不存当前工程）。

**改动**
1. 新增 `projects` 表 + `/api/projects` CRUD（01 册 §4）。
2. 前端「项目选择器」（`index.html` 顶栏右侧新增 `<select id="project-select">` + 「新建项目」）。切换流程：`autosave 当前` → `GET /api/projects/:id/current`（= `current_snapshot_id` 指向的快照 doc）→ `restoreProjectDoc`。
3. 自动存稿：`withHistory` 提交后 3000ms 防抖 + `beforeunload` `sendBeacon`；服务端 `kind='autosave'`，保留最近 30 条。
4. 首屏：若 URL 带 `?project=<id>` 则打开该项目；否则打开 `projects.last_opened_at` 最新的项目；无项目则创建「默认项目」。

**验收**：`node test-project-api.cjs` ≥ 20 断言；E2E 场景「刷新页面画布还原」（03 册 §7 E2E-2）。

---

## 6. 测试矩阵

### 6.1 新增测试（全部 `node test-xxx.cjs`，风格与现有 `assert` 计数一致）

| 类型 | 覆盖 | 工具/命令 | 通过标准（数字） | 频率 |
| --- | --- | --- | --- | --- |
| 单元·schema | 15 个对象（13 表 + 2 视图）、索引、外键、`PRAGMA integrity_check`、`schema_version=3` | `node test-db-schema.cjs` | ≥ 22 断言全过；`integrity_check` = `ok` | 每次提交 |
| 单元·doc | `upgradeDoc` 白名单/缺字段/sha 计算/颜色归一/超限拒绝 | `node test-snapshot-doc.cjs` | ≥ 40 断言；非法输入 100% 触发 `warnings` 或拒绝 | 每次提交 |
| 单元·repo | 快照 upsert、幂等键命中、事务回滚、并发 50 次写入无 `SQLITE_BUSY` | `node test-db-repo.cjs` | ≥ 25 断言；50 并发 P95 < 200ms | 每次提交 |
| 集成·API | 项目/快照/素材/历史 全路由，含 400/404/409/413/422 分支 | `node test-db-api.cjs`（独立端口 8138 + 独立 `data/` 目录） | 每条路由 ≥ 3 个状态码断言，≥ 60 断言全过 | 每次提交 |
| 集成·历史 | 250 张生成、720h 时钟推进、淘汰不触发、分页一致 | `node test-history-retention.cjs` | 图片存活 250/250；分页拼接无重无漏 | 每次提交 |
| 集成·迁移 | 旧 localStorage 快照 6 条 / `.cache/ai` 4 个文件 / 过期图元数据 | `node test-migrate.cjs` | 迁移后条数、hash、`fileState` 三项全部相等 | 每次提交 |
| 集成·备份 | `VACUUM INTO` 副本可打开、删除主库后恢复 | `node test-db-backup.cjs` | 恢复后行数逐表相等 | 每次提交 |
| 前端契约 | `js/db-client.js` 超时/重试/pending 队列；`snapshot-doc.js` UMD 双端一致 | `node test-db-client.cjs`、`node test-doc-umd.cjs` | ≥ 20 断言；同输入同输出（双端各跑一遍比对） | 每次提交 |
| E2E（无头） | 保存→改动→应用 像素差；刷新还原；后端停机降级 | `node scripts/snapshot-e2e.mjs`（03 册 §7 定义，CDP 或 `playwright`） | 像素差 ≤ 0.1%，SSIM ≥ 0.998 | 每个阶段门 |

### 6.2 无头浏览器说明

【事实】`plan/2026-12-07_…/实施记录-2026-12-08.md §5` 记录：本机沙箱内 Chrome/Edge headless 建立 mojo 通道被拒，CDP 起不来；`playwright` 不可安装。因此 **E2E 为 P2/P3 阶段门的「尽力项」**：若 E2E 不可运行，以 `test-snapshot-doc.cjs` 的「save→restore 往返相等（doc JSON 深比较）」与 `test-snapshot-apply.cjs` 的 DOM 桩（沿用 `test-ai-frontend.cjs` 的 stub 风格）替代，并**明确记录为替代验收**（不能标为已通过像素比对）。

### 6.3 回归存量（不得下降）

基线（2026-12-08 本机实测）：`test-boot-smoke` 29、`test-history` 23、`test-ai-store` 23、`test-ai-api` 110、`test-ai-prefs` 51、`test-ai-frontend` 35、`test-ai-ui-contract` 57、`test-dom-id-contract` 6、`test-help-coverage` 20、`test-readme-consistency` 54、`test-docs-consistency` 47、`test-regression-scripts` 24、`test-ui-shell` 88、`test-undefined-identifiers` 4。任一文件通过数 < 基线即门禁失败。

**已知需同步修改的存量断言**（属于契约升级，不是回归）：
- `test-ai-api.cjs:76`：`status.version === 3` → **改为 `version === 4`**（新增 `db` 段）；同步 README 中 status 示例。
- `test-ai-api.cjs:196` 与 `test-ai-prefs.cjs`：`prefs.js` 版本**保持 1**（不改），故无需变更。
- `test-ai-store.cjs`：`store.js` 保留 `save/get/list/cleanup` 全部导出签名 → 无需变更，但新增 `createStore` 不再被 `server.js` 主路径使用，测试仍需保持全绿（作为兼容层守护）。

### 6.4 视觉/像素判定口径（全文档统一）

- 像素差：两图同尺寸逐像素 `|ΔR|+|ΔG|+|ΔB| > 8` 记一个差异像素；**差异像素 / 总像素 ≤ 0.1%**。
- SSIM：`skimage.metrics.structural_similarity` 默认 7×7 高斯窗；**≥ 0.998**（抗锯齿边缘差异可容忍）。
- 快照往返（无渲染）：`JSON.stringify(upgradeDoc(restored))` 与 `JSON.stringify(upgradeDoc(saved))` **逐字节相等**（字段顺序由固定 serde 保证）。

---

## 7. 性能预算

测量点：`server/server.js` 路由入口 `process.hrtime.bigint()` 到 `res.end`；前端在 `js/db-client.js` 记录 `performance.mark`。基线取自现有 `js/perf-hud.js` 与 `scripts/perf-baseline.mjs`（帧相关指标不变，见最后一行）。

| 场景 | 规模 | P50 | P95 | 超标判据 | 当前基线 |
| --- | --- | --- | --- | --- | --- |
| `POST /api/snapshots`（手动） | doc 1.2MB / 3 图案 / 2 文本层 | ≤ 25 ms | ≤ 60 ms | P95 > 72ms（1.2×）判失败 | 新增 |
| `POST /api/snapshots`（大） | doc 12MB / 20 图案 | ≤ 120 ms | ≤ 260 ms | P95 > 312ms 判失败 | 新增 |
| `GET /api/snapshots?limit=50`（列表） | 500 条库 | ≤ 12 ms | ≤ 30 ms | P95 > 36ms 判失败 | 新增 |
| `GET /api/snapshots/:id?include=doc` | doc 1.2MB | ≤ 15 ms | ≤ 40 ms | P95 > 48ms | 新增 |
| `POST /api/assets`（base64 3MB） | JPEG 1024² | ≤ 40 ms | ≤ 110 ms | P95 > 132ms | 现有 `readRawBody` 路径 |
| `GET /api/history/generations?limit=120` | 5000 条库 | ≤ 20 ms | ≤ 55 ms | P95 > 66ms | 新增 |
| 并发写（单连接 + 事务） | 50 个并发保存 | ≤ 200 ms | ≤ 600 ms | 出现 1 次 `SQLITE_BUSY` 即失败 | 新增（`busy_timeout=3000` 保证） |
| 数据库体积 | 5000 张 1MB 图 + 200 快照 | — | — | 超过 10 GB 时提示用户清理（不自动删） | 新增 |
| 渲染帧率（回归） | 现有场景 | 不劣化 > 5% | 不劣化 > 5% | `scripts/perf-baseline.mjs` 结果对比 | 以当前本机为基线录制 |

**预算结论**：数据库引入**不进渲染循环**；快照保存只在用户显式操作/3s 防抖时发生；前端列表使用**虚拟滚动**（只渲染可视 24 张卡），保证 500 条快照仍能 60fps 滚动。

---

## 8. 风险登记册

> 分数 = 概率 P(1-5) × 影响 I(1-5)；**≥ 12 为高风险**，阶段门必须复核。

| # | 风险 | P | I | 分数 | 触发信号 | 缓解 | 兜底 | Owner |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| R1 | `node:sqlite` 在不同 Node 版本间 API 变动（当前标记 experimental） | 2 | 4 | 8 | Node 升级后 `require('node:sqlite')` 或 `DatabaseSync` 签名报错 | 仓储层全部走 `db/index.js` 薄封装（只用到 `exec/prepare/run/get/all/close` 5 个 API）；`engines.node>=22.5`；启动 `selfCheck()` | 一键切换：`db/index.js` 提供 `WB_DB_DRIVER=better-sqlite3` 分支，仓储 SQL 不变 | 平台 |
| R2 | 磁盘空间失控（永久保留图片） | 4 | 3 | 12 **高** | `GET /api/history/summary` 的 `disk.bytes` > 10GB 或 剩余空间 < 2GB | UI 顶部显示占用；提供「导出索引 + 隔离清理」；不自动删 | 只读模式：空间不足时 `assets.put` 降级为「仅内存 15 分钟」并标 `file_state='missing'` | 后端 |
| R3 | 快照保存时图案 `svgText` 已丢失/被改写 → 还原不一致 | 3 | 4 | 12 **高** | `POST /api/snapshots` 返回 `10008`；或 `test-snapshot-doc` 出现 sha 不符 | `svgSha256` 强校验 + 保存前 `svgSig` 复算；`addPattern` 统一保留原文 | 拒绝保存并弹「有图案缺原文，请重新导入后再保存」，**绝不静默存坏数据** | 前端 |
| R4 | `localStorage` 写入 pending 队列超 5MB 配额 | 2 | 3 | 6 | `QuotaExceededError` | pending 只存「接口参数 + doc 链引用」，不存图片二进制；队列上限 50 条 | 超限时丢弃最旧并 toast | 前端 |
| R5 | 应用快照触发的 SDF 重建造成长卡顿（20 图案） | 3 | 3 | 9 | 应用耗时 > 2s（`perf-hud` 标记 `sb-restore`） | 复用 `rebuildSdf` 的竞态令牌；应用期间禁用画布交互并显示进度 | 大快照分两帧重建（图案分片） | 前端 |
| R6 | 旧快照迁移丢失字段（`fill.color` 状态对象归一取色不准） | 3 | 3 | 9 | `warnings` 含「fill.color 缺省」 | 迁移前**自动导出**一份 `徽章快照库.json` 到下载目录；迁移记录写 `origin='legacy-migrate'` | 迁移是可重放的（`legacy_snapshot_id` 唯一键），可撤销整批 | 前端 |
| R7 | 多标签页同时编辑同一项目产生覆盖 | 3 | 3 | 9 | 两个标签同时 `autosave` 同一 project | `projects.rev` 乐观锁：`PATCH` 带 `expectedRev`，冲突返回 409 | 冲突时生成两条快照，让用户二选一 | 前端 |
| R8 | 备份文件损坏/恢复后 WAL 残留 | 1 | 4 | 4 | `integrity_check` ≠ ok | `VACUUM INTO` 生成干净副本；恢复脚本先校验 | 回退上一份备份；仍不行则从 `.db.bak` 链找 | 运维 |
| R9 | 前端 `file://` 打开时无 `crypto.subtle` 与跨协议 fetch | 2 | 3 | 6 | `dbClient` 健康检查失败；`subtle` 报错 | 纯 JS `sha256.js` 兜底；`file://` 下明确提示「建议用 `node server/server.js` 打开」 | 快照走本地缓存 + 导出 JSON | 前端 |
| R10 | 改动触发现有 100+ 测试中的隐式契约（如 `store.js` 行为） | 3 | 4 | 12 **高** | `test-*.cjs` 出现新增失败 | P0 只加不改；`store.js` 保持只读；每阶段跑全量回归 | 单文件回滚 Git 提交（每任务一提交） | QA |

---

## 9. DoD 与阶段门

### 9.1 通用 DoD（每个任务）

- [ ] 有可复现的验证证据（测试输出粘贴到任务卡，或截图 / 命令与结果）。
- [ ] 新代码有对应测试，测试文件在根目录、`node test-xxx.cjs` 可直接跑，输出「通过 N 项，失败 M 项」。
- [ ] 存量测试通过数 ≥ 基线（§6.3）。
- [ ] 旧数据可迁移，且迁移幂等（重复跑不产生重复行）。
- [ ] 无死代码：被替换的旧路径（如 `store.js` 写路径）要么删除、要么标注 `@deprecated` 并写明替代。
- [ ] 文档同步：README 的「后端接口」与 `js/help-content.js` 的 `ai` 条目同步更新；`test-readme-consistency.cjs` / `test-help-coverage.cjs` 仍全绿。
- [ ] 代码中无 `console.log` 调试残留（`test-code-health.cjs` 风格约束）。

### 9.2 阶段门

| 门 | 必须通过 | 阻断条件 | 签字 |
| --- | --- | --- | --- |
| **G-P0** 基础工程 | SC1；`test-db-schema` / `test-db-repo` / `test-db-api` / `test-db-backup` 全绿；§6.3 回归基线 | 任一表缺索引导致列表查询 > 30ms P95；`integrity_check` 失败 | 后端 + QA |
| **G-P1** 快照落库 | SC2/SC3/SC8；`test-snapshot-doc` / `test-snapshot-apply` 全绿；E2E 或替代验收（§6.2）有记录 | 保存快照出现 `10008`；应用后图案数 ≠ 保存时图案数 | 前端 + QA |
| **G-P2** 历史留存 | SC4/SC5/SC6；`test-history-retention` / `test-history-api` 全绿 | 720h 推进后任一图 404；`generations` 有 `user_prompt=''` | 后端 + QA |
| **G-P3** 台账与迁移 | SC7/SC9；`test-project-api` / `test-migrate` / `test-db-backup` 全绿 | 迁移后旧快照条数 ≠ 迁移前；备份恢复行数不等 | 全体 |
| **G-P4** 收口 | SC10；`store.js` 写路径下线并有 `@deprecated` 标注；README/帮助更新 | 存量测试数下降 | 主控 |

---

## 10. 演示脚本（10 分钟）

| 时间 | 动作 | 预期 | 失败兜底 |
| --- | --- | --- | --- |
| 0:00–0:40 | `node server/server.js`，打开 `http://127.0.0.1:8080` | 顶栏出现项目选择器，显示「默认项目」；右下角离线角标**不出现** | 若显示「服务端不可用」→ 检查 `server/data/` 可写 |
| 0:40–2:30 | 文生图「一册打开的书，右页翻起」，2 张 → 设为最满意 → 第 1 张矢量化载入 | 网格出现 2 张卡；左栏生成历史 +2 | 额度不足 → 演示「生成历史」里已有的旧记录 |
| 2:30–4:00 | 再加 1 个本地位图导入；改 3 个区域颜色、1 个区域材质；底板 → 六边形 | 画面按预期变化 | 任一步失败 → 跳过，直接进入下一步（不影响核心演示） |
| 4:00–4:30 | 添加 2 行文本（弧排 + 直排） | 文本可见并跟随光照阴影 | 用「文字」预设一键生成 |
| 4:30–5:00 | 保存快照「S1-基线」 | 左侧快照卡出现 JPEG 缩略图；明细面板出现「生成提示词」5 行（本方案修复项） | 保存失败 → 展示 pending 队列自动补传 |
| 5:00–6:00 | 改 12 处参数（材质、图案缩放、光源、裁切、底框、字号、阴影角度） | 画面明显偏离基线 | — |
| 6:00–6:40 | 应用「S1-基线」→ 导出 PNG，与保存前导出的 PNG 比对 | 像素差 ≤ 0.1%（脚本输出数字） | 展示 doc 往返 JSON 相等作为替代证据 |
| 6:40–7:40 | 打开「生成历史」→ 翻到最早批次 → 点「提示词」 | 能看到用户原文与完整七段提示词、变体侧重、偏好档位 | — |
| 7:40–8:20 | 关闭服务器，刷新页面 | 页面正常、快照可浏览（只读）、保存改为本地暂存 | — |
| 8:20–8:50 | 重启服务器，刷新 | pending 自动补传成功，toast「已同步 N 条」 | 展示 `badge.db` 文件与 `images/` 目录 |
| 8:50–9:30 | 打开 `server/data/badge.db`（任意 SQLite 工具）执行 `select count(*) from generations/generations` | 计数 ≥ 演示生成数 + 历史数 | 用 `sqlite3` CLI 或 `node scripts/db-stats.mjs` |
| 9:30–10:00 | `node scripts/db-backup.mjs` → 展示 `backups/` | 新备份文件出现且可打开 | 展示 `VACUUM INTO` 日志 |

---

## 11. 交付物清单

| 交付物 | 计划路径 | Owner | 验收 |
| --- | --- | --- | --- |
| 数据库层 | `server/ai/db/index.js`、`repo.js`、`doc.js`、`migrations/001..003.sql` | 后端 | `test-db-schema` / `test-db-repo` 全绿 |
| 路由层 | `server/server.js`（新增 `/api/db/health`、`/api/projects*`、`/api/snapshots*`、`/api/assets*`、`/api/history*`） | 后端 | `test-db-api` / `test-history-api` 全绿 |
| 生成历史插桩 | `server/server.js text2image/prefer` + `migrations/002_history.sql` | 后端 | `test-history-retention` 全绿，SC4/SC5 |
| 快照文档 | `js/snapshot-doc.js` + `server/ai/db/doc.js`（同源 UMD） | 前端 | `test-snapshot-doc` / `test-doc-umd` 全绿 |
| 前端数据库客户端 | `js/db-client.js`、`js/history-store.js`、`js/sha256.js`、`js/image-cache.js` | 前端 | `test-db-client` 全绿；SC8 |
| 快照 UI | `js/main.js`（capture/restore/apply/delete/import/export）、`js/ui.js`（列表虚拟化、明细面板、项目选择器） | 前端 | SC2/SC3/SC7；`test-snapshot-apply`、`test-snapshot-detail` |
| 生成历史 UI | `js/ai.js`（分页、隐藏、提示词查看器「组装输入」区）、`index.html`（生成历史面板） | 前端 | SC4/SC6 |
| 迁移与备份工具 | `server/ai/db/migrate.js`、`scripts/db-backup.mjs`、`scripts/db-restore.mjs`、`scripts/db-stats.mjs` | 后端 | `test-migrate` / `test-db-backup` 全绿；SC7/SC9 |
| 测试 | `test-db-*.cjs`、`test-snapshot-*.cjs`、`test-history-*.cjs`、`test-project-api.cjs`、`test-migrate.cjs`、`scripts/snapshot-e2e.mjs` | QA | §6 矩阵全部达标 |
| 文档 | README「后端接口与数据目录」、`js/help-content.js` 的 `ai` 条目、本方案目录 `实施状态.md` | 主控 | `test-readme-consistency` / `test-help-coverage` 全绿 |
| 方案文档 | 本目录 `00-master.md`、`01..04`、`roles.md`、`p0-task-cards.md` | 主控 | 本文档自检清单全勾 |

---

## 待确认（集中，默认值已写死，实现方不得另行取值）

| # | 事项 | 默认建议（未拍板前按此实现） | 拍板人 |
| --- | --- | --- | --- |
| Q1 | 快照是否需要「自动存稿」功能 | **做**，3s 防抖、保留 30 条（问题 7） | 主控 |
| Q2 | 「删除」AI 结果是否为隔离而非物理删除 | **隔离**（`hidden=1`），另设「清理隔离项」 | 主控 |
| Q3 | 快照是否要内嵌原图（自包含，可跨机器） | **默认不内嵌**；提供「导出为自包含包 (.zip + .json)」作为 P4 可选项 | 主控 |
| Q4 | 数据目录是否允许迁移到其他磁盘（图片多） | **支持** `WB_DATA_DIR` 环境变量覆盖 `server/data` | 主控 |
| Q5 | 是否需要「按天/按项目」统计报表 | 仅提供 `GET /api/history/summary` 数字 + 磁盘占用 | 主控 |
| Q6 | `HOST` 非回环时是否启用 `WB_TOKEN` | **启用**（§3.3 末行） | 主控 |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.1 | 2026-12-08 | 用 `node:sqlite` 实测执行 01 册三段 DDL，对象数由预估 18 修正为实测 **15**（13 表 + 2 视图）；SC1 / §2.1 框图 / §6.1 同步 |
| v1.0 | 2026-12-08 | 首版：数据库选型、快照文档 v2、生成历史永久留存、项目台账、迁移与备份；含 6 个待确认项（另有 01/02/03/04 分册 14 项，汇总见 README） |
