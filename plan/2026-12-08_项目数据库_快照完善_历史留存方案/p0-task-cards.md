# P0 任务卡（可直接开工）

> 范围：仅 P0 —— **数据库基础工程**（表结构、仓储、路由、备份、前端 HTTP 客户端）。
> 原则：**只加不改**。P0 结束时现有功能行为零变化（`text2image` 仍写旧缓存），只是把新地基铺好并验证。
> 每张卡 = 一个 Git 提交；提交信息前缀 `feat(db)/`、`test(db)/`。
> 前置：`roles.md` §2 契约已由 ARCH 签字（R0）。

---

## P0-1 数据库打开与迁移执行器

**目标**：`node -e "require('./server/ai/db').open()"` 能在空目录自动建库、建 15 个对象、`version()===3`。

**根因/背景**：全仓库无任何数据库代码（`js/` 与 `server/` 检索 `indexedDB|sqlite|better-sqlite3` 均 0 命中【事实】）。

**改动文件**

| 文件 | 改动 |
| --- | --- |
| `server/ai/db/index.js`（新增） | `open/tx/selfCheck/backup/close/version`，按 01 册 §3.1 步骤表实现；`PRAGMA journal_mode=WAL, synchronous=NORMAL, foreign_keys=ON, busy_timeout=3000, temp_store=MEMORY` |
| `server/ai/db/ids.js`（新增） | `newId(prefix)`，`ID_RE`（`^(prj\|snp\|ast\|pat\|gen\|inv\|grp)_[a-z0-9]+_[a-z0-9]{6}$`） |
| `server/ai/db/migrations/001_init.sql` | 照抄 01 册 §2.1（**已经在 `node:sqlite` 上实测通过**） |
| `server/ai/db/migrations/002_history.sql` | 照抄 01 册 §2.2 |
| `server/ai/db/migrations/003_views.sql` | 照抄 01 册 §2.3 |
| `server/ai/db/migrate.js`（新增） | 01 册 §3.2 五步；文件名 `^\d{3}_[a-z0-9_]+\.sql$` |
| `.gitignore` | 追加 `server/data/` |

**步骤**
1. 建目录与 `.gitignore`；写 `ids.js`。
2. 写三段 SQL（直接复制，不要改写）。
3. 写 `migrate.js`（备份 → 逐文件事务 → 写 `schema_version` → 写 `migrations.log`）。
4. 写 `index.js`（打开 → PRAGMA → migrate → selfCheck）。
5. 写 `test-db-schema.cjs`：①15 个对象逐一存在；②外键生效（插非法 `project_id` 快照抛错）；③`kind` 非法被 CHECK 拒；④重复 `open()` 不重复插入 `schema_version`；⑤`version()===3`；⑥`integrity_check` = `ok`；⑦`journal_mode` = `wal`。
6. 跑 `node test-db-schema.cjs` 与 `node test-ai-store.cjs test-history.cjs test-boot-smoke.cjs` 确认无回归。

**验收**
- `node test-db-schema.cjs` ≥ 22 断言全绿。
- 删除 `server/data` 后重新运行仍全绿（自建目录）。
- `git status` 中不含 `server/data/`。

**风险**：Node 版本 < 22.5 无 `node:sqlite` → `open()` 抛「需要 Node ≥ 22.5」，`server.js` 捕获后进入无数据库模式（P0-3 实现）。对策：启动日志明确打印 Node 版本。

---

## P0-2 仓储层（项目 / 快照 / 图案 / 素材 / 幂等）

**目标**：`repo.js` 的 §2.1（roles.md）前半部分函数全部可用。

**根因/背景**：快照现状只有 `localStorage`（`js/main.js:518-526`），无服务端实体。

**改动文件**

| 文件 | 改动 |
| --- | --- |
| `server/ai/db/repo.js`（新增） | `createProject/getProject/listProjects/updateProject`、`createSnapshot/getSnapshot/listSnapshots/patchSnapshot/deleteSnapshot/pruneAutosaves`、`upsertPattern`、`putAsset/getAsset/setAsset/setAssetHidden/listAssets/diskStats`、`withIdempotency`、`audit` |
| `server/ai/db/doc.js`（新增） | 先放**最小版**：`summarize(doc)`、`docHash(json)`；`upgradeDoc` 在 P0-4 与前端同源完成后合入 |
| `server/ai/db/repo.js`（内部） | `snapshot.summary` 由 `doc.js:summarize` 生成 |

**步骤**
1. 实现项目 CRUD；`updateProject` 用 `expectedRev` 做乐观锁（不匹配抛 `{code:10007, http:409}`）。
2. 实现 `createSnapshot`：事务内 ① upsert 项目（缺省创建「未命名项目」）② insert `snapshots`（计算 `doc_hash`/`doc_bytes`/`summary`）③ 对每个图案 `upsertPattern`（按 sha256）④ insert `snapshot_patterns`（`z = 数组下标`）⑤ `projects.current_snapshot_id = id` ⑥ `thumbDataUrl` 解码写 `thumbs/snap_<id>.jpg`；`legacy_thumb` 原样存列。
3. `pruneAutosaves(projectId, keep)`：按 `created_at` 保留最近 keep 条，删其余。
4. `upsertPattern`：先 `SELECT by sha256`，命中直接返回；否则插入并回填 `bytes`。
5. `putAsset`：按 01 册 §3.5 六步（sha 去重 → 写 `.tmp` → rename → insert → 失败删文件）。
6. `withIdempotency`：先查键；命中返回 `{replayed:true}` 与存储的 `body_json`；未命中执行 `fn` 后存 `status/body_json`；`key` 为空直接执行。过期清理（> 24h）在 `open()` 时顺带执行。
7. 写 `test-db-repo.cjs`（≥ 25 断言，见 01 册 §7.1）。

**验收**
- `node test-db-repo.cjs` ≥ 25 断言全绿。
- 关键断言：`createSnapshot` 后 `snapshot_patterns` 行数 = `patterns` 入参数；同一 SVG 保存两次 `patterns` 仅 1 行；同 `(project_id, doc_hash, kind='autosave')` 二次保存返回同一 id。
- `withIdempotency` 二次调用 `body` 逐字节相同。

**风险**：`STRICT` 表对类型严格（如传 `undefined` 会报错）→ 所有 `run()` 参数先过显式归一（`?? null`）。

---

## P0-3 HTTP 路由 + 健康检查 + 无数据库模式

**目标**：`/api/db/health`、`/api/projects*`、`/api/snapshots*`、`/api/assets*` 可用；数据库不可用时服务仍起、`/api/ai/*` 不受影响。

**根因/背景**：`server/server.js:425-510` 的路由表无任何持久化接口；`server.js:504` 的静态分支会兜底所有 GET。

**改动文件**

| 文件 | 改动 |
| --- | --- |
| `server/server.js` | 顶部 `let db = null; try { db = require('./ai/db').open() } catch(e) { console.error }`；新增 `dbApi(req,res,u)` 分发函数并**插在 `server.js:504` 静态分支之前**；`GET /api/ai/status` 增加 `db:{ok, version}` 段并把 `version` 改为 **4** |
| `server/package.json` | `"start": "node --no-warnings server.js"`、`"engines": {"node": ">=22.5"}` |
| `test-ai-api.cjs` | `status.version` 期望 3 → 4（**契约升级**，同提交） |
| `README.md` | 「后端接口」小节加新路由表摘要 |

**步骤**
1. 写路由分发（全部先过 `ID_RE`）。
2. 无数据库模式：`db === null` 时所有新路由返回 `{code:10003, msg:'数据库不可用：<原因>'}`, HTTP 200（便于前端探测并显示原因）；日志打印一次。
3. `/api/db/health` 永远 200：`{ok, version, readonly, latencyMs}`。
4. 写 `test-db-api.cjs`（独立端口 8138 + 独立 `WB_DB_FILE` 指向 `.tmp/dbapi-<stamp>/badge.db`）：每路由 3 个状态码。
5. 跑回归：`test-ai-api.cjs`、`test-boot-smoke.cjs`、`test-readme-consistency.cjs`。

**验收**
- `node test-db-api.cjs` ≥ 60 断言全绿。
- 把 `WB_DB_FILE` 指向不可写路径启动 → 服务能起、`/api/db/health` 返回 `ok:false`、`POST /api/ai/vectorize-image` 仍 200。
- `node test-ai-api.cjs` 全绿（110）。

**风险**：新路由挡住静态文件（如 `/api` 正好也是文件名）→ 路由前缀统一 `/api/`，不会与根目录文件冲突。

---

## P0-4 前端数据库客户端 + 纯 JS sha256 + 文档升级函数（双端同源）

**目标**：`NS.dbClient` 可用、离线入队可补传；`NS.sha256` 与 Node `crypto` 一致；`NS.snapshotDoc.upgradeDoc` 双端一致。

**根因/背景**：现状所有持久化直写 `localStorage` 且失败被吞（`js/main.js:525`、`js/ai.js:618`），无统一出口。

**改动文件**

| 文件 | 改动 |
| --- | --- |
| `js/sha256.js`（新增） | 纯 JS SHA-256，导出 `NS.sha256.hex` |
| `js/snapshot-doc.js`（新增） | UMD 双端；`createEmptyDoc/upgradeDoc/summarize/normalizeFillColor/collectAssets/VOID` |
| `server/ai/db/doc.js`（改） | 改为 `module.exports = require('../../js/snapshot-doc.js')`（**同源唯一实现**） |
| `js/db-client.js`（新增） | 04 册 §2.1 |
| `index.html` | 新增 3 个 `<script>`（顺序见 04 册 §2.5） |
| `js/main.js` | `moduleSpec()` 增 `sha256 / snapshotDoc / dbClient` 3 项 |
| `test-boot-smoke.cjs` / `test-dom-id-contract.cjs` | 同步期望（契约升级） |
| `test-db-client.cjs` / `test-doc-umd.cjs`（新增） | 见下 |

**步骤**
1. `sha256.js`：实现 + 自测（`test-doc-umd.cjs` 中与 `node:crypto` 比对 6 组：空串、ASCII、中文、emoji、200KB SVG、含 `\r\n`）。
2. `snapshot-doc.js`：先实现 `createEmptyDoc`（字段与 `defaultState()` 逐键对齐）、`upgradeDoc` 白名单、`normalizeFillColor` 6 类规则、`summarize`。
3. `server/ai/db/doc.js` 改为 `require` 前端文件（Node 下 `window` 不存在，UMD 分支走 `module.exports`）。
4. `db-client.js`：`fetch` 包装 + 超时 + 重试 + pending 队列 + `onChange`。
5. 写 `test-db-client.cjs`（桩 `fetch`）、`test-doc-umd.cjs`（`vm` 注入假 `window`）。
6. 跑 `test-boot-smoke.cjs`、`test-undefined-identifiers.cjs`、`test-dom-id-contract.cjs`。

**验收**
- `node test-db-client.cjs` ≥ 20 断言全绿；`node test-doc-umd.cjs` ≥ 6 断言全绿。
- `upgradeDoc(v1 快照)` 的 3 个新字段（`textMatOn/textShadow/lightAnim`）等于 `defaultState()` 值。
- `dbClient` 在 `fetch` 永挂起时 4s 返回 `available=false`，不抛未捕获异常。

**风险**：`server/ai/db/doc.js` 依赖 `../../js/snapshot-doc.js` 路径穿过前端目录 → 若未来前端文件被构建打包会断。对策：文件头注明「**双端共享文件，不得移动**」，并在 `test-doc-umd.cjs` 中断言路径存在。

---

## P0-5 备份 / 恢复 / 统计脚本

**目标**：`node scripts/db-backup.mjs` 产出可打开的副本；`node scripts/db-restore.mjs <file>` 可恢复；`node scripts/db-stats.mjs` 打印统计。

**根因/背景**：现状无任何数据备份能力（快照在浏览器里，图片在临时缓存里）。

**改动文件**

| 文件 | 改动 |
| --- | --- |
| `scripts/db-backup.mjs`（新增） | `VACUUM INTO data/backups/badge-YYYYMMDD-HHmmss.db`；保留 14 份 + 每月 1 份（上限 24） |
| `scripts/db-restore.mjs`（新增） | 校验 `integrity_check` → 备份当前 → 覆盖 → 提示重启 |
| `scripts/db-stats.mjs`（新增） | 打印 `diskStats()` + 各表行数（`sqlite_master` 遍历） |
| `server/ai/db/index.js` | `open()` 后注册「每日 03:00 备份」`setTimeout` 链（启动时若最新备份超 24h 立即补一次） |
| `test-db-backup.cjs`（新增） | 见下 |

**步骤**
1. 三个脚本复用 `require('../server/ai/db').open()`。
2. `backup()` 内部：`db.prepare('VACUUM INTO ?').run(absPath)`；失败回退 `fs.copyFileSync` + warn。
3. 测试：建 15 表 → 各插 1 行 → 备份 → 删主库 → 恢复 → 逐表行数比对 → 保留策略（造 20 个旧备份名，调用清理，剩 14）。

**验收**
- `node test-db-backup.cjs` ≥ 12 断言全绿。
- `node scripts/db-stats.mjs` 在空库上输出 15 张表的行数且不报错。

**风险**：`VACUUM INTO` 在同路径已存在文件时报错 → 文件名带秒级时间戳，冲突概率可忽略，且冲突时回退 copy。

---

## 依赖与并行

```
P0-1 ──┬── P0-2 ── P0-3 ──┐
       │                 ├── P0-退出
       └── P0-5 ─────────┤
P0-4（不依赖 P0-1，可与 P0-1/2 并行）─┘
```

- P0-4 的 `snapshot-doc.js` / `sha256.js` / `db-client.js` **完全不依赖数据库代码**，可由 FE-DATA 立刻开工。
- P0-3 依赖 P0-2；P0-5 依赖 P0-1。
- 建议分工：BE-DB 做 P0-1/2/5，FE-DATA 做 P0-4，BE-API 在 P0-2 完成后做 P0-3，QA 并行写测试文件骨架（先写桩）。

---

## P0 退出标准（逐条可验）

- [ ] `node test-db-schema.cjs` ≥ 22 断言全绿
- [ ] `node test-db-repo.cjs` ≥ 25 断言全绿
- [ ] `node test-db-api.cjs` ≥ 60 断言全绿
- [ ] `node test-db-backup.cjs` ≥ 12 断言全绿
- [ ] `node test-db-client.cjs` ≥ 20 断言全绿
- [ ] `node test-doc-umd.cjs` ≥ 6 断言全绿
- [ ] 回归基线（`test-boot-smoke` 29+3、`test-history` 23、`test-ai-store` 23、`test-ai-api` 110、`test-dom-id-contract`、`test-undefined-identifiers`、`test-readme-consistency`、`test-docs-consistency`、`test-regression-scripts`、`test-ui-shell`）**全部通过**
- [ ] 现有页面行为零变化：`node server/server.js` → 文生图仍出图、快照仍存 `localStorage`（P1 才切换）
- [ ] 删除 `server/data` 后启动自动重建；`git status` 不含 `server/data`
- [ ] 演示：`node scripts/db-stats.mjs` 能列出 15 张表；`node scripts/db-backup.mjs` 生成可打开的 `.db` 文件

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-08 | 首版：5 张 P0 任务卡（库/仓储/路由/前端客户端/备份），依赖图与退出标准 |
