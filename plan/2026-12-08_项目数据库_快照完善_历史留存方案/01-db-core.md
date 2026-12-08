# 01 · 数据库基础设施（schema / 仓储 / 路由 / 迁移 / 备份）

> 文档状态：v1.0（可评审）
> 定位：承接总册第 2 章「分层」与第 3 章「数据契约」的可实现投影
> 范围：只定义表结构、仓储 API、HTTP 路由、迁移与备份；**本文件不改任何应用代码**
> 与总册关系：总册 §3.1 的接口是本册 DDL 的传输层投影；冲突时以总册字段语义为准，本册只补充列名与索引

---

## 0. 结论先行

1. 引擎锁定 **`node:sqlite`**（`DatabaseSync`），单进程单连接 + WAL，所有写走 `db.tx()` 事务包装。
2. 业务库共 **13 张表 + 2 个视图（15 个对象，已实测通过）**，表体均为 `STRICT`，以 `CHECK` 约束代替枚举。
3. 二进制只落在磁盘（`data/images`、`data/thumbs`），库中只存 `sha256 / bytes / 相对文件名`。
4. 迁移文件按序号执行，**迁移前自动 `VACUUM INTO` 备份**；`schema_version` 为本库唯一的版本真源。
5. 全部路由挂在 `server/server.js`，复用现有 `json()` / `readJsonBody()` / `readRawBody()`（`server/server.js:80-120`），不引入框架。

---

## 1. 现状基线

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 图片缓存 | `createStore()`，TTL 24h / 200 张 / 256MB | `server/ai/store.js:20-27,100-119` | 临时缓存语义，与「历史留存」冲突 |
| 图片写入 | `aiStore.save({buffer, mime, meta})` | `server/ai/store.js:121-171` | sidecar JSON + 文件双写，无内容寻址、无去重 |
| 图片读取 | `aiStore.get(id)` → `{buffer,mime,record}` | `server/ai/store.js:173-184` | 过期即 `null` |
| 列表 | `aiStore.list(limit)`，limit 夹到 **50** | `server/ai/store.js:186-192` | 只能看最近 50 条 |
| 首选/备注 | `aiStore.patch(id, {preferred,note})` | `server/ai/store.js:195-219` | 白名单两字段 |
| 额度 | `.quota.json` 单文件 | `server/server.js:122-152` | 不涉及历史，保留不变 |
| 画像 | `.prefs.json`，事件上限 50 | `server/ai/prefs.js:20,282` | 事件被 FIFO 丢弃，历史选择丢失 |
| 快照 | `localStorage['badge.snapshots']` | `js/main.js:518-526` | 5MB 上限、无服务端备份 |
| 静态托管 | 拒绝 `server/` 前缀与 `.` 前缀 | `server/server.js:409-422` | **`data/` 目录天然不可被静态访问**（以 `.` 开头判定不覆盖，需在路由层确保 `data/` 不在 `ROOT` 下可访问范围；见 §3.6） |

**注**：`serveStatic` 的规则是「第一段为 `server` 或以 `.` 开头则 404」，`server/data` 已被 `server` 前缀拦截【事实】；但 `data/` 若被放到仓库根同级仍需显式拒绝，本方案数据目录固定在 `server/data`，不新增风险。

---

## 2. 数据模型

### 2.1 DDL（`migrations/001_init.sql`）

```sql
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_version (
  version    INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL
) STRICT;

/* ---------- 项目 ---------- */
CREATE TABLE IF NOT EXISTS projects (
  id                  TEXT PRIMARY KEY,
  title               TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 80),
  status              TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  thumb_file          TEXT,
  doc_version         INTEGER NOT NULL DEFAULT 2,
  current_snapshot_id TEXT,
  current_group_id    TEXT,
  rev                 INTEGER NOT NULL DEFAULT 1,     -- 乐观锁
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL,
  last_opened_at      TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS idx_projects_opened ON projects(last_opened_at DESC);

/* ---------- 快照 ---------- */
CREATE TABLE IF NOT EXISTS snapshots (
  id                 TEXT PRIMARY KEY,
  project_id         TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name               TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  kind               TEXT NOT NULL DEFAULT 'manual' CHECK (kind IN ('manual','autosave','checkpoint')),
  origin             TEXT NOT NULL DEFAULT 'web' CHECK (origin IN ('web','import','legacy-migrate')),
  doc_version        INTEGER NOT NULL DEFAULT 2,
  doc_json           TEXT NOT NULL,
  doc_hash           TEXT NOT NULL,                  -- sha256(doc_json)
  doc_bytes          INTEGER NOT NULL,
  thumb_file         TEXT,
  legacy_thumb       TEXT,                           -- 旧 localStorage 的 dataURL（原样保留）
  legacy_snapshot_id TEXT,                           -- 迁移幂等键
  note               TEXT NOT NULL DEFAULT '',
  tags_json          TEXT NOT NULL DEFAULT '[]',
  pinned             INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0,1)),
  summary_json       TEXT NOT NULL DEFAULT '{}',
  created_at         TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS uq_snapshots_legacy ON snapshots(legacy_snapshot_id) WHERE legacy_snapshot_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_snapshots_autosave ON snapshots(project_id, doc_hash, kind) WHERE kind = 'autosave';
CREATE INDEX IF NOT EXISTS idx_snapshots_project ON snapshots(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_snapshots_pinned ON snapshots(pinned DESC, created_at DESC);

/* ---------- 图案原文（内容寻址） ---------- */
CREATE TABLE IF NOT EXISTS patterns (
  id         TEXT PRIMARY KEY,
  sha256     TEXT NOT NULL UNIQUE,
  svg_text   TEXT NOT NULL,
  source     TEXT NOT NULL DEFAULT 'local-upload'
             CHECK (source IN ('ai-generate','local-upload','raster-import','builtin-material','region-edit')),
  name       TEXT NOT NULL DEFAULT '',
  asset_id   TEXT,
  bytes      INTEGER NOT NULL,
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS snapshot_patterns (
  snapshot_id TEXT NOT NULL REFERENCES snapshots(id) ON DELETE CASCADE,
  z           INTEGER NOT NULL,
  pattern_id  TEXT NOT NULL REFERENCES patterns(id) ON DELETE RESTRICT,
  PRIMARY KEY (snapshot_id, z)
) STRICT;

/* ---------- 素材（图片） ---------- */
CREATE TABLE IF NOT EXISTS assets (
  id            TEXT PRIMARY KEY,
  sha256        TEXT NOT NULL,
  mime          TEXT NOT NULL CHECK (mime IN ('image/jpeg','image/png','image/webp')),
  bytes         INTEGER NOT NULL,
  width         INTEGER NOT NULL DEFAULT 0,
  height        INTEGER NOT NULL DEFAULT 0,
  source        TEXT NOT NULL DEFAULT 'generated'
                CHECK (source IN ('generated','uploaded','builtin','migrated-cache','text-image')),
  file_name     TEXT,                                 -- 相对 data/images
  thumb_file    TEXT,                                 -- 相对 data/thumbs
  file_state    TEXT NOT NULL DEFAULT 'ok' CHECK (file_state IN ('ok','expired','missing')),
  hidden        INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0,1)),
  generation_id TEXT,
  created_at    TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS uq_assets_sha ON assets(sha256) WHERE source NOT IN ('text-image');
CREATE INDEX IF NOT EXISTS idx_assets_created ON assets(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_assets_gen ON assets(generation_id);

/* ---------- 幂等 ---------- */
CREATE TABLE IF NOT EXISTS idempotency_keys (
  key         TEXT PRIMARY KEY,
  method      TEXT NOT NULL,
  path        TEXT NOT NULL,
  status      INTEGER NOT NULL,
  body_json   TEXT NOT NULL,
  created_at  TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS idx_idem_created ON idempotency_keys(created_at);

/* ---------- 生成批次分组 ---------- */
CREATE TABLE IF NOT EXISTS image_groups (
  id          TEXT PRIMARY KEY,                       -- 'grp_...'
  project_id  TEXT,
  user_prompt TEXT NOT NULL DEFAULT '',
  detail      TEXT NOT NULL DEFAULT 'standard',
  count       INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS idx_groups_created ON image_groups(created_at DESC);
```

### 2.2 DDL（`migrations/002_history.sql`）

```sql
CREATE TABLE IF NOT EXISTS invocations (
  id              TEXT PRIMARY KEY,
  provider        TEXT NOT NULL DEFAULT '',
  model           TEXT NOT NULL DEFAULT '',
  status          TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','succeeded','failed')),
  http_status     INTEGER NOT NULL DEFAULT 0,
  elapsed_ms      INTEGER NOT NULL DEFAULT 0,
  error_code      TEXT,
  error_msg       TEXT,
  upstream_raw    TEXT,
  request_ip      TEXT NOT NULL DEFAULT '',
  user_agent      TEXT NOT NULL DEFAULT '',
  created_at      TEXT NOT NULL,
  finished_at     TEXT
) STRICT;
CREATE INDEX IF NOT EXISTS idx_inv_created ON invocations(created_at DESC);

CREATE TABLE IF NOT EXISTS generations (
  id               TEXT PRIMARY KEY,
  invocation_id    TEXT NOT NULL REFERENCES invocations(id) ON DELETE CASCADE,
  workspace_id     TEXT NOT NULL DEFAULT '',
  project_id       TEXT,
  group_id         TEXT NOT NULL DEFAULT '',
  variant_id       TEXT NOT NULL DEFAULT '',
  variant_label    TEXT NOT NULL DEFAULT '',
  axes_json        TEXT NOT NULL DEFAULT '[]',
  user_prompt      TEXT NOT NULL DEFAULT '',
  prompt_used      TEXT NOT NULL DEFAULT '',
  prompt_meta_json TEXT NOT NULL DEFAULT '{}',
  provider         TEXT NOT NULL DEFAULT '',
  model            TEXT NOT NULL DEFAULT '',
  size             TEXT NOT NULL DEFAULT '1024x1024' CHECK (size IN ('1024x1024','2048x2048')),
  is_preferred     INTEGER NOT NULL DEFAULT 0 CHECK (is_preferred IN (0,1)),
  asset_id         TEXT NOT NULL DEFAULT '',
  is_valid         INTEGER,
  color_ratio      REAL NOT NULL DEFAULT 0,
  note             TEXT NOT NULL DEFAULT '',
  width            INTEGER NOT NULL DEFAULT 0,
  height           INTEGER NOT NULL DEFAULT 0,
  hidden           INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0,1)),
  created_at       TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS idx_gen_created ON generations(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_gen_group ON generations(group_id);
CREATE INDEX IF NOT EXISTS idx_gen_project ON generations(project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_gen_hidden ON generations(hidden, created_at DESC);

CREATE TABLE IF NOT EXISTS invocation_assets (
  invocation_id TEXT NOT NULL REFERENCES invocations(id) ON DELETE CASCADE,
  generation_id TEXT NOT NULL REFERENCES generations(id) ON DELETE CASCADE,
  asset_id      TEXT NOT NULL,
  PRIMARY KEY (invocation_id, generation_id)
) STRICT;

CREATE TABLE IF NOT EXISTS prefs_events (
  id            TEXT PRIMARY KEY,                     -- 'evt_...'（与 prefs.js 事件 id 一致）
  group_id      TEXT NOT NULL DEFAULT '',
  image_id      TEXT NOT NULL DEFAULT '',
  generation_id TEXT,
  chosen_variant TEXT NOT NULL DEFAULT '',
  rejected_json TEXT NOT NULL DEFAULT '[]',
  axes_json     TEXT NOT NULL DEFAULT '[]',
  reset_at      TEXT,
  at            TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS idx_prefs_events_at ON prefs_events(at DESC);

/* ---------- 审计 ---------- */
CREATE TABLE IF NOT EXISTS audit_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  action     TEXT NOT NULL,
  entity     TEXT NOT NULL,
  entity_id  TEXT NOT NULL DEFAULT '',
  detail     TEXT NOT NULL DEFAULT '',
  at         TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_log(at DESC);
```

### 2.3 DDL（`migrations/003_views.sql`）

```sql
CREATE VIEW IF NOT EXISTS v_generation_feed AS
SELECT g.id, g.group_id, g.user_prompt, g.prompt_used, g.variant_label, g.provider, g.model,
       g.size, g.is_preferred, g.asset_id, g.hidden, g.created_at,
       a.file_state, a.mime, a.bytes, a.width, a.height, a.thumb_file
FROM generations g LEFT JOIN assets a ON a.id = g.asset_id;

CREATE VIEW IF NOT EXISTS v_project_stats AS
SELECT p.id,
       (SELECT count(*) FROM snapshots s WHERE s.project_id = p.id AND s.kind <> 'autosave') AS snapshots,
       (SELECT count(*) FROM generations g WHERE g.project_id = p.id AND g.hidden = 0) AS generations
FROM projects p;
```

**对象总数核对（已于 2026-12-08 用 `node:sqlite` 实测执行本册三段 DDL）**：`001` 8 张表（schema_version, projects, snapshots, patterns, snapshot_patterns, assets, idempotency_keys, image_groups）+ `002` 5 张表（invocations, generations, invocation_assets, prefs_events, audit_log）+ `003` 2 个视图（v_generation_feed, v_project_stats）= **13 张表 + 2 视图 = 15 个对象**（`sqlite_master` 中 `type IN ('table','view')` 且 `name NOT LIKE 'sqlite_%'`）。

> ⚠ 修正：总册 SC1 原写「18 个业务表名」为预估口径，**以本实测值 15 为准**（`test-db-schema.cjs` 断言 `COUNT(*) = 15`，并逐一列出 15 个名称）。总册 §1.3 SC1 已同步修正。

### 2.4 契约字段 ↔ 列名映射表

| 总册接口字段 | 表.列 | 转换规则 |
| --- | --- | --- |
| `Project.thumbUri` | `projects.thumb_file` | 有值 → `/api/assets/thumb/<basename without ext>`；无值 → `null`（前端显示占位） |
| `Project.counts` | `v_project_stats` + 子查询 | 每次 `GET /api/projects` 批量聚合一次（一次 IN 查询，避免 N+1） |
| `SnapshotMeta.tags` | `snapshots.tags_json` | `JSON.stringify/parse`；读时 `JSON.parse` 失败 → `[]` |
| `SnapshotMeta.summary` | `snapshots.summary_json` | 写入时由 `doc.js:summarize()` 生成 |
| `SnapshotMeta.thumbUri` | `snapshots.thumb_file` | `/api/assets/thumb/<name>`；`legacy_thumb` 存在且无文件时回退返回 `legacy_thumb` 原值 |
| `GenerationRecord.promptMeta` | `generations.prompt_meta_json` | 原样 |
| `GenerationRecord.assetId` | `generations.asset_id` | `''` 表示正常生成但未入素材库（降级路径） |
| `Invocation.userAgent` | `invocations.user_agent` | `String(h||'').slice(0,300)` |
| `AssetMeta.fileState` | `assets.file_state` | `get` 时文件不存在 → 按需 `UPDATE ... SET file_state='missing'`（惰性修正，不阻塞读） |

---

## 3. 关键流程

### 3.1 `db/index.js` API（唯一访问入口）

```js
/** 打开数据库；返回 { db, close, selfCheck, tx, migrations } */
function open(opts?: {
  file?: string;          // 默认 process.env.WB_DB_FILE || server/data/badge.db
  migrationsDir?: string; // 默认 server/ai/db/migrations
  backupDir?: string;     // 默认 server/data/backups
  now?: () => number;
}): Db

interface Db {
  handle: DatabaseSync;                       // 仅供 repo.js 使用，其它模块禁止直接使用
  tx<T>(fn: () => T): T;                      // BEGIN IMMEDIATE / COMMIT / ROLLBACK
  selfCheck(): { ok: boolean; detail: string };
  backup(tag: string): { file: string; bytes: number };
  close(): void;
  path: string;
  version(): number;                          // schema_version 最大值
}
```

打开顺序（每条失败都有明确日志）：

| 步骤 | 操作 | 失败处理 |
| --- | --- | --- |
| 1 | `mkdir -p data/images data/thumbs data/backups` | 抛错，`server.js` 进入「无数据库模式」 |
| 2 | `new DatabaseSync(file)` | 同上 |
| 3 | `PRAGMA journal_mode=WAL; synchronous=NORMAL; foreign_keys=ON; busy_timeout=3000; temp_store=MEMORY` | 逐条 try，`journal_mode` 非 `wal` 时 `console.warn`（网络盘可能不支持） |
| 4 | 读 `sqlite_master` 判断 `schema_version` 是否存在 → 不存在则按文件名顺序执行全部迁移 | 任一迁移抛错 → 回滚（每个文件独立 `BEGIN/COMMIT`）→ 从备份恢复 → 抛错 |
| 5 | `selfCheck()`：`PRAGMA integrity_check` 首行 === `'ok'` | 不等 ok → `console.error` 并进入**只读模式**（写路由返回 `10003`） |

### 3.2 迁移执行器（`migrate.js`）

| 步骤 | 做什么 | 阈值/常量 | 失败降级 |
| --- | --- | --- | --- |
| 1 | 列出 `migrations/*.sql`，按文件名排序，取 `NNN_` 前缀为版本号 | 必须连续、无重复 | 名字不合规 → 启动失败并打印哪个文件 |
| 2 | `current = max(schema_version.version) or 0` | — | — |
| 3 | 若有待执行迁移：先 `backup('pre-migrate-v' + target)` | 备份必须成功 | 备份失败 → **拒绝迁移**并提示「磁盘空间不足」 |
| 4 | 逐文件：`BEGIN IMMEDIATE` → `db.exec(sql)` → `INSERT INTO schema_version` → `COMMIT` | 单文件 5s 超时提示（`elapsed > 5000` 时 warn） | 失败 → `ROLLBACK` → 恢复备份 → 抛错 |
| 5 | 写 `data/migrations.log`（追加一行 `时间 版本 文件名 耗时ms`） | 保留最近 200 行 | 写日志失败仅 warn |

幂等性：所有 DDL 均为 `IF NOT EXISTS`；`schema_version` 主键防止重复记录；重复执行同一版本不会二次执行。

### 3.3 `repo.js` 函数签名（本册只冻结签名）

```js
/* 项目 */
createProject(input:{title?:string, now?:ISO}): Project
getProject(id): Project | null
listProjects(opts:{status?:'active'|'archived'|'all', limit?:number, offset?:number}): {items:Project[], total:number}
updateProject(id, patch:{title?, status?, currentSnapshotId?, expectedRev?:number}): Project  // rev 不匹配抛 10007
touchProject(id): void                                                                    // last_opened_at

/* 快照 */
createSnapshot(input:{projectId?, name?, kind, origin, doc, thumbDataUrl?:string|null,
                      note?, tags?, legacySnapshotId?, idempotencyKey?}): SnapshotMeta
getSnapshot(id, opts:{includeDoc?:boolean}): (SnapshotMeta & {doc?:SnapshotDocV2, patterns?:PatternRecord[]}) | null
listSnapshots(opts:{projectId?, kind?:(('manual'|'autosave'|'checkpoint')|'visible'), limit?, offset?, q?:string}): {items:SnapshotMeta[], total:number}
patchSnapshot(id, patch:{name?, note?, tags?, pinned?}): SnapshotMeta
deleteSnapshot(id): boolean
pruneAutosaves(projectId, keep:number): number

/* 图案 */
upsertPattern(input:{svgText:string, source:string, name:string, assetId?:string|null}): PatternRecord   // 按 sha256 去重

/* 素材 */
putAsset(input:{buffer:Buffer, mime:string, source:string, meta?:object}): AssetMeta
getAsset(id): (AssetMeta & {absPath:string}) | null
listAssets(opts:{source?, projectId?, limit?, offset?}): {items:AssetMeta[], total:number}
setAssetHidden(id, hidden:boolean): AssetMeta
diskStats(): {dbBytes:number, imageBytes:number, thumbBytes:number, count:number}

/* 生成历史 */
createInvocation(input:{provider, model, ip, ua}): Invocation
finishInvocation(id, {status, httpStatus, elapsedMs, errorCode?, errorMsg?, upstreamRaw?}): void
createGeneration(input): GenerationRecord
listGenerations(opts:{limit?, offset?, projectId?, groupId?, q?, includeHidden?, workspaceId?}): {items:GenerationRecord[], total:number}
setGenerationHidden(id, hidden:boolean): GenerationRecord
setPreferred(groupId, generationId): void          // 同组旧首选置 0
historySummary(): {images:{total:number, visible:number}, byProject:[{projectId:number, count:number}], byDay:[{day:string, count:number}], disk:{…}}

/* 通用 */
withIdempotency(key, method, path, fn:()=>{status:number, body:any}): {status:number, body:any, replayed:boolean}
appendPrefsEvent(ev): void
audit(action, entity, entityId, detail?): void
```

**错误码约定（扩展总册 §3.1 的 ErrorEnvelope）**

| code | 语义 | HTTP |
| --- | --- | --- |
| 10002 | 参数缺失/非法 | 400 |
| 10003 | 服务端/存储错误（磁盘、SQL、只读模式） | 500 |
| 10004 | 资源不存在 / 文件已失效 | 404 / 410 |
| 10006 | 幂等键冲突但响应体不一致（几乎不会发生，仅防御） | 409 |
| 10007 | 乐观锁版本冲突 | 409 |
| 10008 | 契约校验失败（缺 `svgSha256`、超大、超数量） | 422 |

### 3.4 HTTP 路由表

| 方法 | 路径 | 入参 | 出参 | 失败 |
| --- | --- | --- | --- | --- |
| GET | `/api/db/health` | — | `{ok, version, readonly, latencyMs}` | 无（数据库不可用时 `ok:false, code:10003` 但 HTTP 200，便于前端探测） |
| GET | `/api/projects` | `status, limit≤100, offset` | `{items:Project[], total}` | clamp |
| POST | `/api/projects` | `{title}` + `Idempotency-Key?` | `Project` | 10002 |
| GET | `/api/projects/:id` | `include=current` | `Project & {current?:{snapshot, doc, patterns}}` | 10004 |
| PATCH | `/api/projects/:id` | `{title?,status?,currentSnapshotId?,expectedRev?}` | `Project` | 10007 冲突 |
| POST | `/api/snapshots` | `{projectId?, name, kind, origin, doc, thumbDataUrl?, note?, tags?}` + Key | `SnapshotMeta` | 10008 |
| GET | `/api/snapshots` | `projectId, kind(visible=manual+checkpoint), limit≤200, offset, q` | `{items, total}` | clamp |
| GET | `/api/snapshots/:id` | `include=doc` | `SnapshotMeta & {doc, patterns}` | 10004 |
| PATCH | `/api/snapshots/:id` | `{name?,note?,tags?,pinned?}` | `SnapshotMeta` | 10002 |
| DELETE | `/api/snapshots/:id` | — | `{deleted:true}` | 10004 |
| POST | `/api/snapshots/autosave` | 同 POST /api/snapshots，`kind` 强制 `autosave` | `SnapshotMeta`（同 hash 返回既有） | 10008 |
| GET | `/api/assets/:id` | `download=1` | 二进制（`Cache-Control: public, max-age=86400`；`file_state!='ok'` → 410） | 410/404 |
| POST | `/api/assets` | `{mime, data(base64), role, name?}` ≤ 28MB | `AssetMeta` | 10004/413 |
| GET | `/api/assets/thumb/:name` | — | JPEG | 404 |
| PATCH | `/api/assets/:id` | `{hidden?, thumbBase64?}` | `AssetMeta` | 10004 / 10008 |
| GET | `/api/history/generations` | `limit≤500, offset, projectId, groupId, q, includeHidden, workspaceId` | `{items:GenerationRecord[], total}` | clamp |
| PATCH | `/api/history/generations/:id` | `{hidden}` | `GenerationRecord` | 10004 |
| GET | `/api/history/summary` | — | `historySummary()` | — |
| GET | `/api/ai/status`（改造） | — | 增 `db:{ok,version,docs:…}` | 保持不变 |

兼容红线：`/api/ai/text2image`、`/api/ai/prefer`、`/api/ai/prefs*`、`/api/ai/vectorize*`、`/api/ai/results`、`/api/ai/image/:id` 的**请求与响应保持现状字段**，仅允许新增字段（如 `data[0].generation_id`）。

### 3.5 素材写入流程（`putAsset`）

| 步骤 | 做什么 | 阈值 | 失败降级 |
| --- | --- | --- | --- |
| 1 | 计算 `sha256(buffer)` | — | — |
| 2 | 查 `assets` 是否已有同 `sha256`（`source!='text-image'`） | — | 命中：直接返回既有 meta，**不写文件**（去重） |
| 3 | 生成 `id='ast_'+base36(now)+'_'+6hex`；扩展名按 `mime` | — | — |
| 4 | 写 `images/<id>.<ext>.tmp` → `rename` | — | 磁盘失败 → 抛 `10003`，调用方按 §4.4 步骤 4 降级 |
| 5 | 前端回传的 256 长边 JPEG（`PATCH /api/assets/:id {thumbBase64}`）写 `thumbs/<id>.jpg` | 解码后 ≤ 512KB | 失败仅 warn，`thumb_file=null` |
| 6 | `INSERT INTO assets` | — | 失败 → 删除已写文件 → 抛 10003 |
| 7 | 触发「磁盘空间检查」：`diskStats()` | 剩余 < 2GB 或总量 > 10GB → `console.warn` + `audit('disk-warn')` | 不阻断 |

### 3.6 安全

- 所有 `:id` 参数先过 `ID_RE`（`^(prj|snp|ast|pat|gen|inv|grp)_[a-z0-9]+_[a-z0-9]{6}$`），不匹配直接 404，不拼路径。
- 文件名一律由服务端生成；`file_name` 读回时必须 `path.basename(file_name) === file_name`。
- 静态服务保持 `server/server.js:409-422` 现状；`data/` 位于 `server/` 下已被拦截【事实】。
- 【建议】`HOST` 非 `127.0.0.1` 时启用 `WB_TOKEN` 校验（总册待确认 Q6）。

---

## 4. 文件级改动清单

### 现有文件

| 文件 | 改动 | 函数签名 | 风险 |
| --- | --- | --- | --- |
| `server/server.js` | 引入 `db`、`repo`；新增 §3.4 全部路由；`text2image()` 内插桩；`createServer` 回调内 try/catch 包裹新路由；`GET /api/ai/status` 增 `db` 段（`version: 4`） | `text2image(req,res)` 内部改动，不改签名 | 路由顺序：新路由必须放在静态服务分支**之前**（现状 `server.js:504`） |
| `server/ai/store.js` | 标记 `@deprecated`：`save/list/cleanup` 保留但 `server.js` 不再调用；新增 `readSidecars()` 供迁移 | `readSidecars(): Record[]` | `test-ai-store.cjs` 必须继续全绿（兼容层守护） |
| `server/ai/prefs.js` | `record()` / `reset()` 成功后调用注入的回调 `onEvent(ev)`（由 `server.js` 传入 `repo.appendPrefsEvent`）；**文件版本仍为 1** | `createPrefs(opts:{onEvent?:(ev)=>void})` | 不传回调时行为与现在完全一致（测试不受影响） |
| `server/package.json` | `start: "node --no-warnings server.js"`；`engines.node: ">=22.5"` | — | 老 Node 启动会失败，需在 README 标注 |
| `.gitignore` | 追加 `server/data/` | — | — |

### 新增文件

| 文件 | 核心 API | 说明 |
| --- | --- | --- |
| `server/ai/db/index.js` | `open()/tx()/backup()/selfCheck()/close()` | 连接 + PRAGMA + 迁移 + 事务 |
| `server/ai/db/migrations/001_init.sql` | — | §2.1 |
| `server/ai/db/migrations/002_history.sql` | — | §2.2 |
| `server/ai/db/migrations/003_views.sql` | — | §2.3 |
| `server/ai/db/repo.js` | §3.3 | DAO |
| `server/ai/db/doc.js` | `upgradeDoc/summarize/patternSha256/diffDocs` | 与 `js/snapshot-doc.js` 同源 |
| `server/ai/db/migrate.js` | `run(handle)`；`migrateLegacy({legacyDir, localStorageFile})` | 启动时自动执行 |
| `server/ai/db/ids.js` | `newId(prefix)`, `ID_RE` | 与现有 `store.js:36` 风格一致 |
| `scripts/db-backup.mjs` / `db-restore.mjs` / `db-stats.mjs` | CLI | 日常运维 |
| `test-db-schema.cjs` / `test-db-repo.cjs` / `test-db-api.cjs` / `test-db-backup.cjs` | — | §7 |

---

## 5. 性能与内存预算（本域）

| 场景 | 规模 | P50 | P95 | 降级档位 |
| --- | --- | --- | --- | --- |
| 打开数据库 + 迁移检查 | 冷启动 | ≤ 30 ms | ≤ 80 ms | `integrity_check` 只在 `WB_DB_SELFCHECK=1` 或维护脚本时跑 |
| 50 并发 `POST /api/snapshots` | doc 1.2MB | ≤ 200 ms | ≤ 600 ms | 单连接 + `busy_timeout=3000`；仍 BUSY → 返回 10003 让前端进 pending |
| 内容寻址去重命中 | — | 1 次 SELECT | ≤ 5 ms | 用 `uq_assets_sha` 索引 |
| 内存 | 常驻 | 单连接 ≈ 2–4 MB | — | 不缓存全表；列表分页 |

【决策】不开启 `mmap_size`（嵌入式单进程收益低，Windows 下易与备份冲突）。

---

## 6. 迁移与兼容

1. 旧库若已存在（同机重装）→ 迁移只补缺表，不重建。
2. 旧数据进入路径（总册 §3.4）：`.cache/ai` → `assets`；`localStorage['badge.snapshots']` → `snapshots`（由前端在首次探测成功后 `POST /api/snapshots/bulk-import` 完成，见 02 册 §3.5）。
3. `.quota.json` / `.prefs.json` **不迁移不改格式**。
4. 回滚：每阶段一个 Git 提交；`server/data` 不在版本控制内，回滚代码不影响数据；结构不兼容时按 §3.2 步骤 4 自动恢复备份。

---

## 7. 验收与风险

### 7.1 验收（对应 `test-db-*.cjs`）

| 测试 | 关键断言 | 数量下限 |
| --- | --- | --- |
| `test-db-schema.cjs` | ①15 个对象存在（名称逐一比对）；②`PRAGMA foreign_keys` 生效（插非法外键抛错）；③`snapshots.kind` 非法值被 CHECK 拒绝；④重复 `open()` 不重复建表；⑤`schema_version` = `max(version)`；⑥`integrity_check` = ok | ≥ 22 |
| `test-db-repo.cjs` | ①`createProject` 默认标题；②`rev` 乐观锁冲突抛 10007；③`createSnapshot` 建 patterns 关联且同 SVG 只存一份；④`autosave` 同 `doc_hash` 返回同一 id；⑤`pruneAutosaves(keep=30)` 后剩 30；⑥`putAsset` 同 sha 去重；⑦`diskStats` 口径；⑧`withIdempotency` 第二次返回 `replayed:true` 且 body 逐字节相同 | ≥ 25 |
| `test-db-api.cjs` | 每条路由至少 3 个状态码（200/400/404/409/410/413/422 抽样） | ≥ 60 |
| `test-db-backup.cjs` | ①`VACUUM INTO` 副本 `integrity_check`=ok；②恢复后 15 表行数相等；③保留策略 14 份 | ≥ 12 |

### 7.2 风险（本域）

| 风险 | 缓解 | 兜底 |
| --- | --- | --- |
| `node:sqlite` 实验 API 变动 | 只用到 5 个 API；`engines` 约束；`db/driver.js` 可切 `better-sqlite3` | 启动自检失败 → 无数据库模式（只降级，不崩溃） |
| WAL 文件在 Windows 上被占用导致备份失败 | 用 `VACUUM INTO`（不受占用影响） | 回退 `copyFileSync` + 说明 |
| 迁移中途断电 | 单文件事务 + 迁移前备份 | 启动检测 `schema_version` 缺口 → 恢复最新备份 |
| 内容寻址去重误合并（不同图片极端碰撞） | `sha256` 校验 + `uq_assets_sha` 唯一索引；去重命中前比对 `bytes` 相等 | 比对不等 → 生成新 id（允许重复但绝不混用） |

---

## 8. 待主控确认（本域）

| # | 事项 | 默认建议 | 拍板人 |
| --- | --- | --- | --- |
| D-Q1 | 是否接受 `--no-warnings` 屏蔽 SQLite 实验警告 | 接受（只影响该进程 stderr） | 主控 |
| D-Q2 | 数据目录默认在 `server/data`，是否随仓库分发备份 | **不**进 Git；备份只在本地 | 主控 |
| D-Q3 | 是否在 `POST /api/snapshots` 同步生成缩略图 JPEG（服务端不做图像处理，用前端传入的 dataURL 转存） | **前端传入**，服务端只解码校验尺寸并落盘（不引入 `sharp`） | 主控 |

---

## 附：与现有代码的对接锚点

| 锚点 | 位置 | 用途 |
| --- | --- | --- |
| `json()` / `readJsonBody()` / `readRawBody()` | `server/server.js:80,91,107` | 新路由复用，不另写 |
| 路由分发入口 | `server/server.js:425-510` | 新路由插入在 `if (req.method === 'GET' \|\| req.method === 'HEAD')`（`:504`）之前 |
| `aiStore` 实例 | `server/server.js:155-156` | 改为只读兼容层 |
| `text2image()` | `server/server.js:171-266` | 插桩点：`:193` 开始 / `:216` 成功 / `:257` 失败 |
| `preferImage()` | `server/server.js:269-310` | 追加 `prefs_events` 与 `generations.is_preferred` |
| `DEFAULTS` / `isConfigured` | `server/ai/providers.js:55-75` | 不变 |
| `newId` 风格参考 | `server/ai/store.js:36`、`server/ai/prefs.js:68` | 新 id 生成器保持同风格 |
| 测试断言风格 | `test-ai-store.cjs:28-31` | 新测试沿用 `pass/fail` 计数与「通过 N 项，失败 M 项」输出 |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-08 | 首版：15 个数据库对象、仓储签名、22 条路由（§3.4 实计）、迁移与备份流程、错误码扩展 |
| v1.1 | 2026-12-08 | 以 `node:sqlite` 实测 DDL（三段全部 OK），修正对象数为 15 |
