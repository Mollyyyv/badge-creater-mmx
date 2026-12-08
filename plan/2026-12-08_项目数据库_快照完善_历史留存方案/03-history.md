# 03 · 文生图历史留存（提示词全量 / 图片永久 / 检索与复用）

> 文档状态：v1.0（可评审）
> 定位：承接总册第 3 章 `GenerationRecord` / `AssetMeta` 与第 5 章「问题 4/5」的可实现投影
> 范围：只定义生成历史的写入、存储、读取、检索、导出与前端接入；**本文件不改任何应用代码**
> 与总册关系：字段语义以总册 §3.1 为准；本册补充写入时机、降级路径与 UI 交互

---

## 0. 结论先行

1. 历史图片的**淘汰机制整体撤销**：不再 TTL、不再 200 张 / 256MB 上限；原图永久存 `server/data/images/`，库中只存元数据。**唯一例外**：磁盘剩余 < 2GB 时进入保护模式（只存内存 15 分钟 + 标记缺失），并在 UI 显式告知。
2. 每次生成写**一条 `generations`**（含用户原文、实际发送全文、变体、偏好快照）+ **一条 `invocations`**（含失败与上游原文）；失败调用同样入账，不再"刷新即丢"。
3. 前端「生成历史」面板按**批次（group）**展示，支持按项目/日期/提示词检索、按需翻页（500/页，库内无上限）、隐藏（非物理删除）、重发、矢量化、下载、查看完整提示词。
4. 与快照打通：快照里每个 AI 图案通过 `aiMeta.generationId/assetId` 可回溯到这条生成记录与这张原图。

---

## 1. 现状基线

| # | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| H1 | 原图 TTL 24h，启动即 `cleanup()` | `server/ai/store.js:23,100-119`；`server/server.js:155-156` | 隔天图片全没了 |
| H2 | 上限 200 张 / 256MB，按 `created_at` 旧到新淘汰 | `server/ai/store.js:24-25,107-117` | 生成 200 张后最早的图开始被删 |
| H3 | `prompt_used` 只在 sidecar 里 | `server/server.js:222-238`；`store.js:149` | 随图一起过期 |
| H4 | 组装输入（偏好摘要 / 变体补丁 / 详情档 / 重复词）不保存 | `server/server.js:197-208` | 无法解释"为什么发的是这段提示词" |
| H5 | 失败调用不落库，原文只回传前端 | `server/server.js:257-265`；`js/ai.js:400` | 关闭页面即丢，无法复盘欠费/限流 |
| H6 | 列表上限夹到 50 | `server/ai/store.js:187` + `server/server.js:487-489` | 最多看 50 条 |
| H7 | 前端只持久化最近 20 条引用 | `js/ai.js:610-618`（`slice(0,20)`） | 重启后只剩 20 条卡片 |
| H8 | 删除按钮直接从列表移除 | `js/ai.js:634-642` | 与服务端记录不一致（服务端仍留，直到过期） |
| H9 | `restoreResults()` 只有"有本地引用才拉接口" | `js/ai.js:644-662` | 本地引用为空（换浏览器/清缓存）时历史不显示 |
| H10 | 首选只回写 sidecar `preferred` | `server/server.js:288`；`store.js:195-219` | 过期后首选丢失；画像事件 FIFO 上限 50（`prefs.js:20`） |

---

## 2. 数据模型

### 2.1 写入关系

```
invocations 1 ──< generations 1 ──1 assets（asset_id）
     └──< invocation_assets >── generations
image_groups 1 ──< generations（group_id）
projects 1 ──< generations（project_id，可空）
prefs_events ──> generations（image_id / generation_id）
```

### 2.2 `prompt_meta_json` 结构（总册 §3.1 `promptMeta` 的实现）

```json
{
  "promptVersion": "v2",
  "detail": "standard",
  "prefsApplied": [{ "axis": "line", "bias": "bold" }],
  "prefsSnapshot": { "updated_at": "…", "total_choices": 3, "axes": [ … ], "applied": [ … ] },
  "variantPatch": "此外，外轮廓线加粗到画面边长的 2.4%–2.8%…",
  "duplicateTerms": ["黑白线稿", "居中"],
  "batch": 2,
  "variantIndex": 0,
  "truncated": false
}
```

来源（逐一对应 `server/server.js:197-208` 的变量）：
- `prefsSnapshot` = `aiPrefs.summary()` 的 `JSON.parse(JSON.stringify(...))`（**深拷贝**，避免后续变更污染）→ `server.js:197`
- `variantPatch` = `variant.patch`（`variants.js` 各档 `patch` 字段）→ `server.js:199`
- `duplicateTerms` = 用户原文实际命中的 `DUPLICATE_TERMS` 项 → 新增计算（见 2.3）
- `batch/variantIndex` = 夹取后的 `batch` / `variantIndex` → `server.js:180-186`

### 2.3 新增计算：命中重复词

`prompt.js` 已导出 `DUPLICATE_TERMS`（`server/server.js:28` 已 import）。在 `text2image()` 中：

```js
const hitTerms = DUPLICATE_TERMS
  .filter(t => t.term && String(payload.prompt || '').includes(t.term))
  .map(t => t.term);
```
> 与前端 `js/ai-repeat.js` 的检测口径一致性由 `test-history-api.cjs` 断言（同一输入，前后端命中集合相等）。

### 2.4 图片文件命名与目录

| 路径 | 内容 | 生命周期 |
| --- | --- | --- |
| `server/data/images/<assetId>.<jpg\|png>` | 原图（生成 / 上传 / 迁移） | 永久；仅用户「隔离清理」或空间保护时移除 |
| `server/data/thumbs/<assetId>.jpg` | 256 长边缩略图（列表网格用） | 随原图 |
| `server/data/thumbs/snap_<snapshotId>.jpg` | 快照缩略图 | 随快照删除 |
| `server/data/images/.tmp` | 写入中转 | 启动时清空 |

### 2.5 读取投影

`v_generation_feed`（01 册 §2.3）一次 JOIN 出列表所需的全部字段，避免 N+1：

```sql
SELECT g.id, g.group_id, g.user_prompt, g.prompt_used, g.variant_label, g.provider, g.model,
       g.size, g.is_preferred, g.asset_id, g.hidden, g.created_at,
       a.file_state, a.mime, a.bytes, a.width, a.height, a.thumb_file
FROM generations g LEFT JOIN assets a ON a.id = g.asset_id
WHERE g.hidden = 0 AND (:projectId IS NULL OR g.project_id = :projectId)
ORDER BY g.created_at DESC, g.id DESC
LIMIT :limit OFFSET :offset;
```

---

## 3. 关键流程

### 3.1 生成写入（`text2image` 插桩，`server/server.js:171-266`）

| 步骤 | 位置 | 做什么 | 失败降级 |
| --- | --- | --- | --- |
| 1 | `:173` 之后 | 解析 `workspaceId`（请求体新增可选字段，来自 `localStorage['badge.workspaceId']`）、`projectId`（可空） | 非法格式 → 置空，不报错 |
| 2 | `:194` 之后（provider 已确定） | `const inv = repo.createInvocation({provider: active, model: modelName, ip, ua})` | 建行失败 → `console.warn` 后继续（不允许日志拖垮主流程） |
| 3 | `:197-208` 后 | 计算 `hitTerms`（§2.3），组装 `prompt_meta_json` | — |
| 4 | `:211` 额度检查 `remain <= 0` 分支 | `repo.finishInvocation(inv.id, {status:'failed', httpStatus:429, errorCode:'10001', errorMsg:'额度已耗尽'})` 后返回 429 | 记录失败 → warn |
| 5 | `:215` 前后 | `try { img = await callProvider(...) }`：成功分支继续；失败分支 `repo.finishInvocation(inv.id, {status:'failed', errorCode, errorMsg, upstreamRaw: err.raw, httpStatus, elapsedMs})` 后再走现有 `json(res, http, body)` | 记录失败 → warn |
| 6 | `:216` | `consumeQuota(1)`（不变）；再 `repo.finishInvocation(inv.id, {status:'succeeded', httpStatus:200, elapsedMs})` | — |
| 7 | `:218-239` | **替换** `aiStore.save(...)` 为：`asset = repo.putAsset({buffer, mime, source:'generated', meta:{…} })`；随后 `gen = repo.createGeneration({…, assetId: asset.id})`；`repo.linkInvocation(inv.id, gen.id)` | `putAsset` 抛错 → 进入「内存兜底」（步骤 8） |
| 8 | `:241-256` | 响应体：保留全部现有字段；`data[0]` 增加 `generation_id`、`asset_id`；`img_url` 改为 `/api/assets/${assetId}`；**同时**保留 `/api/ai/image/:id` 对旧 id 的兼容（返回 `assets` 中的文件） | 内存兜底：`assetMemory.put(buffer, mime, 15min)`，`img_url = '/api/ai/image/' + memId`，`generations.asset_id=''`，响应带 `warnings:['图片未落盘']` |
| 9 | 事务性 | 步骤 7 的「putAsset + createGeneration + linkInvocation」放在 `db.tx()` 中 | 事务失败 → 整体回滚，文件在 `putAsset` 内已被删（01 册 §3.5 步骤 6） |

**首张/后续张**：`js/ai.js:382-455` 逐张请求，每张一次 `text2image`，因此每张一条 `invocation` + 一条 `generation`，共享 `group_id`。`image_groups` 由服务端在每次写入时 `INSERT OR IGNORE` + `UPDATE count = (SELECT count(*) …)`。

### 3.2 缩略图生成（服务端）

【决策】服务端**不引入图像库**：原图由服务端直接落盘；列表用缩略图由**前端**在拿到结果后生成（`createImageBitmap` + `OffscreenCanvas` 输出 256 长边 JPEG），再 `PATCH /api/assets/:id {thumbBase64}` 回传。若浏览器不支持 `OffscreenCanvas` → 不回传，列表直接用原图（`loading="lazy"`）。

> 理由：项目已有 `jpeg-js`（可编码）与 `pngjs`（可解码），但在 Node 侧做高质量重采样需手写缩放、代码量与边界风险都高；上游又是 JPEG 为主。前端 `OffscreenCanvas` 一行 `drawImage` 即可，质量与耗时代价最低。

### 3.3 首选（`/api/ai/prefer` 改造，`server/server.js:269-310`）

| 步骤 | 改动 |
| --- | --- |
| 1 | `repo.setPreferred(groupId, generationId)`：同组 `is_preferred=0`，目标 `=1` |
| 2 | 画像 `aiPrefs.record(...)` 不变（`prefs.js` 语义不动） |
| 3 | 回调 `onEvent(ev)` → `repo.appendPrefsEvent(ev)`（`prefs.js` 事件 FIFO 只影响算法，库里保留全部） |
| 4 | 响应体不变；`data.image` 改由 `repo.listGenerations({groupId})` 取 |

### 3.4 查询与检索（`GET /api/history/generations`）

| 参数 | 约束 | 说明 |
| --- | --- | --- |
| `limit` | 1–500，默认 120 | 超出 clamp |
| `offset` | ≥ 0 | — |
| `projectId` / `groupId` / `workspaceId` | 精确匹配 | — |
| `q` | ≤ 100 字 | `user_prompt LIKE '%q%' OR prompt_used LIKE '%q%'`（FTS 留待 P4，见 Q） |
| `from` / `to` | ISO 日期 | `created_at` 范围 |
| `includeHidden` | `0/1` | 默认 0 |

返回：`{ items, total, page:{limit, offset, hasMore} }`。`total` 用 `COUNT(*)` 同条件（≤ 5000 条时 < 5ms）。

### 3.5 隐藏 / 恢复（`PATCH /api/history/generations/:id`）

- `hidden=1`：卡片从网格移除，`assets.hidden=1`（素材库不显示），文件**保留**。
- 恢复：`hidden=0` 从「已隐藏」抽屉恢复（04 册 UI）。
- 【决策】不提供物理删除的常规入口；仅在 P4 提供「清理已隐藏超过 90 天的记录」运维脚本 `scripts/db-gc.mjs`（默认 `--dry-run`）。

### 3.6 与快照打通

`js/ai.js:1073-1087 openVectorize → onConfirm` 里构造的 `aiMeta` 增加：
```js
assetId: result.asset_id || result.id,
generationId: result.generation_id || '',
promptUsed: result.prompt_used || '',
```
`js/ui.js:1676 buildSnapshotRows` 据此显示 AI 行（02 册 S8 修复），并提供「打开原图」（`/api/assets/:id`）。

---

## 4. 文件级改动清单

### 现有文件

| 文件 | 改动 | 风险 |
| --- | --- | --- |
| `server/server.js` | `text2image()` 按 §3.1 插桩；`preferImage()` 按 §3.3；`/api/ai/results` 改读 `repo.listGenerations`（保持响应结构）；新增 `/api/history/*`；`/api/ai/image/:id` 增加「从 `assets` 查」的兼容分支 | 插桩位置在 try/catch 内，任何 DB 异常必须被吞并降级（不能 500） |
| `server/ai/store.js` | 保留全部导出；新增 `readAll()` 供迁移；`save()` 保留但 `@deprecated` | `test-ai-store.cjs` 必须仍全绿 |
| `js/ai.js` | ①`restoreResults()` 改分页（`restoreHistory(offset)`）；②`persistResults()` 只存 20 条引用（降级用）；③新增「生成历史」面板入口与渲染；④`removeResult` → `PATCH hidden`；⑤`promptMeta` 展示；⑥`aiMeta` 增 `assetId/generationId`；⑦缩略图上传（§3.2） | `ai.results` 数组结构不变（卡片渲染零改动） |
| `index.html` | 新增「生成历史」面板（`ai-results` 下方折叠区）+ 筛选条（项目 / 日期 / 关键词 / 显示隐藏） | — |
| `css/style.css` | 历史筛选条、批次头、隐藏徽章 | — |

### 新增文件

| 文件 | 核心 API |
| --- | --- |
| `server/ai/history.js` | `buildPromptMeta({payload, prefsSummary, variant, duplicates})`、`toFeedItem(gen, asset)` —— 纯函数，单测友好 |
| `server/ai/asset-memory.js` | `put(buffer,mime,ttlMs)`, `get(id)` —— 落盘失败时的 15 分钟内存兜底 |
| `test-history-api.cjs` / `test-history-retention.cjs` | 见 §7 |

---

## 5. 性能与存储预算

| 场景 | 规模 | P50 | P95 | 判据 |
| --- | --- | --- | --- | --- |
| `POST /api/ai/text2image` 增加开销（不含上游） | 1 张 1MB | ≤ 35ms | ≤ 90ms | P95 超过基线 +90ms 判失败 |
| `GET /api/history/generations?limit=120` | 5000 条 | ≤ 20ms | ≤ 55ms | P95 > 66ms |
| `GET /api/assets/:id`（磁盘直出） | 3MB | ≤ 8ms | ≤ 25ms | P95 > 30ms |
| 列表首屏渲染 120 卡 | — | ≤ 180ms | ≤ 400ms | `perf-hud` 标记 `ai-history-render` |
| 存储增长 | 每张 1024² JPEG ≈ 0.3MB / 2048² ≈ 1.2MB | — | — | 5000 张 ≈ 1.5–6GB；`summary.disk` 超 10GB 告警 |

**降级档位（空间保护，唯一会自动停存的场景）**

| 条件 | 行为 | 用户可见 |
| --- | --- | --- |
| 剩余磁盘 < 1GB | `putAsset` 抛 `10003`，走内存兜底 15 分钟，`generations.asset_id=''` | 「磁盘空间不足，本张图片仅保留 15 分钟」黄色横幅 |
| 剩余磁盘 1–2GB | 正常写，`audit('disk-warn')` | 顶部黄色提示 + 「打开数据目录」按钮 |
| `data/images` 总量 > 10GB | 正常写 | 「图片已占 10.3GB，建议清理隐藏记录」提示（不自动删） |

---

## 6. 迁移与兼容

| 项 | 规则 |
| --- | --- |
| `/api/ai/results` | 响应结构保持 `{code, data:[meta…]}`；数据源改 `v_generation_feed`；`limit` 上限由 50 提升到 500（**放宽不破坏**） |
| `/api/ai/image/:id` | 先查 `assets(id)`；再查旧 `.cache/ai`（若仍在）；都没有 → 404 |
| `img_url` | 新记录为 `/api/assets/<id>`；旧前端（缓存中的卡片）仍持有 `/api/ai/image/img_…` → 兼容分支覆盖 |
| `.cache/ai` | 迁移进 `assets` → 目录改名 `ai.old`（02 册不涉及） |
| `prefs.json` | 不改格式（总册 §3.4）；新增 `prefs_events` 只是旁路归档 |
| `localStorage['badge.aiResults']` | 只保留 20 条引用供离线冷启动；库中存在记录时以库为准 |
| 额度文件 | 不变 |

---

## 7. 验收与风险

### 7.1 验收

| 测试 | 断言要点 | 数量下限 |
| --- | --- | --- |
| `test-history-api.cjs` | ①`text2image` 成功后 `generations` 1 条且 `user_prompt` 逐字相等；②`prompt_used` 含七段标记；③`prompt_meta_json.prefsSnapshot` 与 `/api/ai/prefs` 一致；④失败调用 → `invocations.status='failed'` + `upstream_raw` 非空；⑤`prefer` → `is_preferred` 同组唯一 + `prefs_events` +1；⑥`hidden` 往返；⑦`q` 命中 `user_prompt` 与 `prompt_used`；⑧分页无重无漏；⑨重复词前后端口径一致 | ≥ 30 |
| `test-history-retention.cjs` | ①写入 250 张（mock provider），`images` 目录 250 个文件；②注入 `now=+720h` 后 `GET /api/ai/results` 仍 250 条；③`summary.images.total=250`；④第 201 张写入时不删第 1 张；⑤磁盘保护：模拟 `diskStats().free < 1GB` → 500 响应带「仅保留 15 分钟」 | ≥ 15 |
| `test-ai-api.cjs`（改造存量） | `status.version` 断言 3 → **4**；其余不变 | 110 |
| `test-ai-frontend.cjs`（改造存量） | 增加「恢复时创建 120 张卡」断言 | ≥ 35 |

### 7.2 风险

| 风险 | 触发信号 | 缓解 | 兜底 |
| --- | --- | --- | --- |
| 磁盘被图片填满 | `diskStats().free` 下降 | 三级空间保护 + 顶部告警 + 索引导出 | 只读模式 |
| 服务端缩略图缺失时列表卡顿 | `ai-history-render` P95 > 400ms | 前端 `loading="lazy"` + 占位骨架 | 关掉缩略图直接显示原图 |
| `prompt_used` 过长导致库膨胀 | `prompt_used` 平均 > 2KB | 已是 ≤ 1000 字的硬上限（`PROMPT_LIMITS.maxTotal`） | — |
| 并发首选导致同组两条 `is_preferred=1` | `SELECT count(*) WHERE is_preferred=1 AND group_id=?` > 1 | `setPreferred` 在 `db.tx()` 内先清零再置位 | 启动自检修正 |
| 上游返回超大图（> 20MB） | `putAsset` 抛 10004 | 现有 `validate()` + `MAX_IMAGE_BYTES` 拦截 | 该张失败并记 `invocations.failed` |

---

## 8. 待主控确认（本域）

| # | 事项 | 默认建议 | 拍板人 |
| --- | --- | --- | --- |
| H-Q1 | 是否做 SQLite FTS5 全文检索 | **P4 可选**；P2 先用 `LIKE`（5000 条内 < 10ms） | 主控 |
| H-Q2 | 隐藏记录是否允许物理清理 | 仅提供 `scripts/db-gc.mjs --older-than 90d --dry-run` | 主控 |
| H-Q3 | 缩略图由前端生成并回传 | **是**（避免引入图像处理依赖） | 主控 |
| H-Q4 | 「重发」是否带上原变体 | **带**（同 `variantIndex`），并新增 `regenerateFrom` 字段指向原 generation | 主控 |

---

## 附：对接锚点

| 锚点 | 位置 | 说明 |
| --- | --- | --- |
| `text2image()` | `server/server.js:171-266` | 插桩点 `:193/:197-208/:215/:218-239/:241-256/:257-265` |
| `preferImage()` | `server/server.js:269-310` | 改写首选与事件归档 |
| `/api/ai/results` | `server/server.js:487-489` | 换数据源、放宽上限 |
| `/api/ai/image/:id` | `server/server.js:491-502` | 加 `assets` 兼容分支 |
| `aiPrefs.summary()` | `server/ai/prefs.js:195-229` | `prefsSnapshot` 来源 |
| `variants.plan()` / `variant.patch` | `server/ai/variants.js:34-84`、`plan` | `variantPatch` 来源 |
| `DUPLICATE_TERMS` | `server/ai/prompt.js`（由 `server.js:28` 导入） | `duplicateTerms` 来源 |
| `validate()` | `server/ai/validate.js` | 合规与尺寸校验（不变） |
| `persistResults()` | `js/ai.js:608-620` | 改为引用缓存 |
| `restoreResults()` | `js/ai.js:644-662` | 改分页 |
| `addResult()` / `removeResult()` | `js/ai.js:622-642` | 隐藏语义 |
| `openVectorize().onConfirm` | `js/ai.js:1073-1088` | 写 `aiMeta.assetId/generationId` |
| `openPromptViewer()` | `js/ai.js:861-899` | 增加「组装输入」区 |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-08 | 首版：撤销淘汰机制、生成/调用双记账、提示词溯源结构、检索与隐藏语义、空间保护三级降档 |
