# 徽章伪3D渲染工作台 · 系统收尾方案（总册）

> 版本：v1.0（2026-12-08）
> 决策基线：主控（用户）本轮拍板 —「整理系统、完善存储路径和逻辑、删除测试文件」（含 2026-12-08 对话中两次「删除测试文件」的既往指示）
> 适用仓库：`C:\Users\mumuxi\Desktop\徽章生成器-伪3D`（纯前端单页 PixiJS + `server/` Node 无框架后端 + `node:sqlite`）
> 文档关系：`00-master.md` 是唯一真源；`p0-task-cards.md` 是可开工任务卡，只补充执行细节，不改本册字段语义。
> 标签：【事实】= 已在源码/实测中确认；【决策】= 本轮锁定；【建议】= 可评审推翻；【待确认】= 集中在第 12 章。

---

## 0. 一页结论

- **现状本质**：功能已闭环（项目/快照/AI 生成/历史留存都在 `server/data/` 下正常工作），但仓库根目录同时沉淀了 **3 类不该进版本库的东西**——① 158 个开发期测试与探针文件（含把真实 git 配置写进仓库的 `tatus`）；② 约 660 MB 测试产物与截图（根目录 `.tmp/` 下 290 个测试临时目录、`.screenshots/`、`.trae-html-share-packages/`、若干调试图）；③ 一条停用的旧存储链路（`server/.cache/ai` 兼容读层 + `aiStore.cleanup()`），它让「AI 图片存哪」有两个答案，且 `server/.cache` 根本不在任何 `.gitignore` 里。
- **目标一句话**：让仓库回到「一个应用、一套运行时数据目录、一个启动命令」的状态——根目录只剩应用与文档，测试/调试文件不在版本库里，所有可写数据都在 `WB_DATA_DIR` 一个根下，旧缓存读层降级为只读、生命周期有定数。
- **落地顺序**：P0 止血与清仓（约 0.75 人日，可一次完成）→ P1 存储路径与逻辑收敛（约 0.5 人日）→ P2 守卫与文档闭环（约 0.25 人日）。**合计约 1.5 人日，单人一天半可交付**；无新增依赖、无数据库结构变更。

---

## 1. 目标、非目标与成功标准

### 1.1 目标

| # | 目标 | 用户可见结果 |
| --- | --- | --- |
| G1 | 版本库里不再有测试与探针文件 | `git ls-files` 匹配 `test*` 的结果为 0（157 个 `test*.cjs` + 1 个 `test.html`），`README.md` 不再教人双击 `test.html` |
| G2 | 仓库根目录只剩应用与文档 | 根目录跟踪文件从 167 个降到 ≤ 12 个；`.tmp/`（396 MB）、`.screenshots/`、`.trae-html-share-packages/`、`.tmp-book.jpg`、`.tmp-probe.cjs`、`debug-shot.jpg`、`tatus`、`improve.txt` 在工作树中不存在 |
| G3 | 所有可写数据在一个根下，`server/` 其余部分不可写 | 删除 `server/.cache/ai` 后重启，服务正常启动、`GET /api/ai/image/img_*` 返回 404、日志无 `ENOENT`；`server/.cache/` 不再被创建 |
| G4 | 旧存储链路不再有清理/删除语义 | 启动日志出现「只读兼容层：旧缓存目录已归档」或「不存在（跳过）」，不再出现「`aiStore.cleanup()`」 |
| G5 | 存储约定可被机器守护 | 新增守卫脚本；任何人把测试、产物、数据目录提交进 git，或把写路径散布到 `WB_DATA_DIR` 之外，运行即失败 |
| G6 | README 与真实行为一致 | README 不再有指向已删除文件（`test.html`、`test-*.cjs`）的引用；数据目录表新增「归档目录 / 额度 / 画像」三行 |

### 1.2 非目标

- **不做** 删除或迁移 `server/data/` 下的任何生产数据（46 快照 / 2 项目 / 2 素材 / 2 图案，见 §7.3 备份处置）。
- **不做** 修改前端 `index.html`（单文件，102 KB，已跟踪）与 `js/` 下 60 个模块的加载顺序（`js/adjust.js` 保持原样，见 §5.4）。
- **不做** 删除历史方案文档（`plan/` 下 43 个目录，用户从未要求清理，是项目决策档案）。
- **不做** 重写 `server/ai/store.js` 的兼容读能力——旧 `img_*` 历史 id 仍需可读（`resolveAiImage` 第三级回退）。
- **不做** 新增测试框架、不引入 eslint/prettier/dotenv 等依赖；Node ≥ 22.5 现有能力内完成。
- **不做** 改动数据库 schema（不含迁移文件），不改任何 `/api/*` 的请求/响应契约。

### 1.3 成功标准（每条可测，命令见括注）

| # | 判据 | 通过标准 |
| --- | --- | --- |
| S1 | `git ls-files` 中测试文件数 | `git ls-files | Select-String -Pattern '^test' | Measure-Object` 结果为 **0** |
| S2 | 根目录跟踪文件数 | `git ls-files | Where-Object { $_ -notmatch '/' }` 结果 **≤ 12**，且恰好为 §3.2 白名单 |
| S3 | 测试产物目录 | `Test-Path .tmp`、`Test-Path .screenshots`、`Test-Path .trae-html-share-packages`、`Test-Path tatus` 全部为 **False** |
| S4 | 旧缓存目录 | `Test-Path server/.cache` 为 **False**；`server/.cache/ai.old` 下 4 个文件已按 §5.2 归档到 `server/data/legacy-cache-archive/` |
| S5 | 冷启动 3 秒内 | 启动日志含 `[缓存] 旧图片缓存：`（只读兼容层）且**不含** `aiStore.cleanup()` |
| S6 | 兼容读仍可用 | 用旧 id `img_mxdyz4pm_895de7` 请求 `/api/ai/image/img_mxdyz4pm_895de7` → HTTP **200**，字节与 `图片/生成稿/万题王2.jpg` 一致（MD5 相等） |
| S7 | 守卫脚本 | `node scripts/check-repo-hygiene.mjs` 退出码 **0**，输出 `[hygiene] PASS` |
| S8 | 文档一致 | `Select-String -Path README.md -Pattern 'test\.html|test-[a-z0-9-]+\.cjs'` 结果为 **0 行** |
| S9 | 应用可运行 | `node server/server.js` 启动后 `GET /api/db/health` → `{ok:true}`，`GET /` → 200，`GET /materials/manifest.json` → 200 |

---

## 2. 总体架构

### 2.1 存储分层（收尾后）

```
仓库根 徽章生成器-伪3D/
├─ index.html  css/  js/  vendor/  materials/  svg/  package.json  package-lock.json  README.md   ← 应用与文档（进 git）
├─ 图片/                                ← 静态资产：材质源图 + 素材源图（进 git，被 js/ 与 manifest 引用）
├─ scripts/                             ← 运维脚本（进 git：db-backup / db-gc / db-restore / db-stats / check-repo-hygiene）
├─ plan/                                ← 历史方案档案（进 git）
└─ server/
   ├─ server.js  ai/  package.json  .env.example  .gitignore     ← 代码（进 git）
   ├─ .env  .quota.json                                          ← 本机机密 / 额度（gitignore）
   ├─ .prefs.json（运行时生成于数据根，见 P1-2）                    ← 画像（gitignore）
   └─ data/  ◀────────────────────────────────────────────────  WB_DATA_DIR（默认值；gitignore）
      ├─ badge.db  badge.db-wal  badge.db-shm
      ├─ images/       原图（内容寻址）
      ├─ thumbs/       缩略图
      ├─ backups/      迁移前 / 每日 03:00 / GC 前副本
      ├─ runtime/      新增：quota.json、prefs.json（本机运行状态）
      ├─ legacy-cache-archive/  新增：旧 .cache/ai.old 归档（只读，人工过期）
      ├─ migrations.log
```

### 2.2 关键设计决策

| # | 决策 | 选择 | 理由 |
| --- | --- | --- | --- |
| D1 | 测试文件去留 | **移出 git**（`git rm --cached`），工作树文件**保留在磁盘**，并追加到 `.gitignore` | 用户两次说「删除测试文件」；保留磁盘副本让后续排障仍有工具可用；`git rm` 可随时从 `0fc487c` 恢复。硬删工作树会让 `README` 里大量引用失效且不可逆，收益为零 |
| D2 | 旧缓存兼容层 | **保留读、删除清理**：`aiStore` 继续承担 `/api/ai/results` 兜底与 `resolveAiImage` 第三级；移除 `aiStore.cleanup()` 调用 | 移除清理语义就彻底消除「24h TTL 误删还没搬走的图」这条历史事故路径（`server.js:761-787` 注释记录了该事故）；兼容读是旧 `img_*` 记录的唯一活路 |
| D3 | 旧缓存目录位置 | 从 `server/.cache/ai` 迁到 `WB_DATA_DIR/legacy-cache-archive/`，原目录删除 | 「所有可写/可读的运行时数据都在一个根下」；`server/.cache` 之前连 `.gitignore` 都没覆盖，属清理遗漏 |
| D4 | 额度与画像文件位置 | 默认从 `server/.quota.json`、`server/.prefs.json` 迁到 `WB_DATA_DIR/runtime/`，启动时把旧位置的文件**一次性搬迁** | 与 D3 同一理由；`WB_DATA_DIR` 换盘时运行状态跟着走，不会出现「库在 D 盘、额度还在 C 盘」的割裂 |
| D5 | 守卫形态 | 新增 `scripts/check-repo-hygiene.mjs`（纯 Node，无依赖），定义根目录白名单 + 禁用路径前缀 | 用户明确要求「删除测试文件」，守卫把「一次清理」变成「永不再长回来」；比 CI 钩子轻，可直接手动跑 |
| D6 | 版本库根 `.gitignore` | 从 5 行扩到覆盖全部产物目录（`.screenshots/`、`.trae-html-share-packages/`、`server/.cache/`、`server/.prefs.json*`、`test*.cjs`、`test.html` 等） | 当前只有 `.superpowers/`、`.tmp/`、`.perf/`、`.worktrees/`、`server/data/` 五行，其它产物全部漏网 |
| D7 | `图片/` 目录去留 | **保留并跟踪**（不清理不重命名） | 【事实】`js/text-materials.js` 7 处、`materials/manifest.json` 148 处 `source` 字段、`scripts/build-feature-colors.cjs`、`scripts/build-materials.cjs` 均引用它；删或改名会让材质/素材重新构建链路断掉，属超出本轮范围的可读性优化 |
| D8 | `git rm` 提交方式 | 单独一个提交 `chore(repo): 移除测试文件与调试产物`，与 P1/P2 的代码改动分开 | 让「清仓」可单独回滚、可单独 review；代码改动不与大规模删除混在同一 diff |

### 2.3 数据流（收尾后一次「打开工作台 → 存稿 → 生成 → 画廊」的完整链路）

1. `index.html` 由 `server/server.js` 静态托管（`serveStatic`，`server.js:704-717`，已屏蔽 `server/` 与 `.` 前缀路径）。【事实】
2. 前端 `js/db-client.js` / `js/history-store.js` → `/api/projects`、`/api/snapshots`；`repo.createSnapshot()` 写 `snapshots` + `snapshot_patterns`，缩略图写 `WB_DATA_DIR/thumbs/`。【事实】
3. AI 生成：`/api/ai/text2image` → `saveGenerationWithAsset()` → `repo.putAsset()` 写 `WB_DATA_DIR/images/` + `assets` 行。【事实】
4. 兼容读：旧 id → `resolveAiImage()` → `assets`（命中）→ 内存 → **只读** `legacy-cache-archive`。【收尾后】
5. 备份：`db.open()` 注册每日 03:00 → `backups/`。【事实】
6. 本机运行状态：额度 `quota.json`、画像 `prefs.json` → `WB_DATA_DIR/runtime/`。【收尾后】

---

## 3. 数据契约（唯一真源）

### 3.1 路径契约（`FileLayout`）

唯一真源是 **`WB_DATA_DIR`**。除 `.env`（密钥，必须人工维护）与其 `server/.env.example` 模板外，**任何运行时写入都必须在 `WB_DATA_DIR` 之下**。

| 逻辑名 | 物理路径（默认） | 覆盖变量 | 写入方 | 生命周期 |
| --- | --- | --- | --- | --- |
| `dbFile` | `WB_DATA_DIR/badge.db` | `WB_DB_FILE` | `ai/db/index.js:37` | 长期 + 每日备份 |
| `imagesDir` | `WB_DATA_DIR/images/` | — | `ai/db/repo.js:172` | 长期，不自动淘汰 |
| `thumbsDir` | `WB_DATA_DIR/thumbs/` | — | `ai/db/repo.js:173` | 随所属记录 |
| `backupsDir` | `dirname(dbFile)/backups/` | — | `ai/db/index.js:39` | ≤24 份 |
| `legacyCacheDir` | `WB_DATA_DIR/legacy-cache-archive/` | `AI_CACHE_DIR` | 启动一次性归档（P1-1） | 只读，人工过期 |
| `runtimeDir` | `WB_DATA_DIR/runtime/` | — | `server.js` 额度 / `ai/prefs.js` 画像（P1-2） | 重启保留 |
| `quotaFile` | `runtimeDir/quota.json` | `AI_QUOTA_FILE` | `server.js:142`（P1-2 改默认值） | 每日滚动 |
| `prefsFile` | `runtimeDir/prefs.json` | `AI_PREFS_FILE` | `ai/prefs.js:23`（P1-2 改默认值） | 长期 |
| `migrationsLog` | `WB_DATA_DIR/migrations.log` | — | `ai/db/index.js:201` | 最近 200 行 |

### 3.2 版本库根目录白名单（进 git 的文件必须在此表内或其子目录内）

| 条目 | 类型 | 理由 |
| --- | --- | --- |
| `index.html`、`css/`、`js/`、`vendor/` | 应用 | 运行时必需 |
| `materials/`、`svg/`、`图片/` | 静态资产 | `manifest.json` 与 `js/text-materials.js` 直接引用 |
| `server/`（仅代码与模板，`data/`、`.cache/`、`.quota.json`、`.prefs.json*`、`.env` 除外） | 后端 | 必需 |
| `scripts/` | 运维脚本 | `db-*.mjs` 与守卫脚本 |
| `plan/` | 方案档案 | 决策溯源 |
| `package.json`、`package-lock.json`、`.gitignore`、`README.md`、`.env.example` | 元数据/文档 | 必需 |

白名单之外的新文件**允许存在但不得提交**；提交即被守卫脚本判失败（P2-1）。

### 3.3 约束表

| 约束 | 规则 | 违反时处理 |
| --- | --- | --- |
| C-1 根目录 | 根目录只允许 §3.2 的 12 个条目 | `check-repo-hygiene` 失败，列出多余条目 |
| C-2 测试文件 | 任何跟踪文件不得匹配 `test*.cjs`、`test*.html`、`*-probe.*` | 守卫失败 |
| C-3 产物目录 | `.tmp/`、`.perf/`、`.screenshots/`、`.worktrees/`、`.trae-html-share-packages/`、`.superpowers/` 不得被跟踪 | 守卫失败 |
| C-4 数据目录 | `server/data/`、`server/.cache/`、`server/.prefs.json*`、`server/.quota.json` 不得被跟踪 | 守卫失败 |
| C-5 迁移失败 | 旧缓存归档若失败（ENOSPC/EBUSY），**不得删除源目录**，不得阻塞启动 | 打 warn 日志，下次启动重试（沿用 `migrate-cache.js` 既有语义：`cleanupSafe()`） |
| C-6 兼容读 | 归档目录只读；`aiStore.get()` / `list()` / `patch()` 可调用，`save()` / `cleanup()` 不再有生产调用方 | 代码评审门（R2）检查 |

### 3.4 迁移表（旧路径 → 新路径）

| 旧 | 新 | 规则 |
| --- | --- | --- |
| `server/.cache/ai/`（已空） | 删除 | 本机实测为空目录；有文件时按 `migrate-cache.js` 先迁 `assets` 再归档（机制已存在，不新增） |
| `server/.cache/ai.old/`（4 文件，584 KB） | `WB_DATA_DIR/legacy-cache-archive/` | 目录整体 rename（同卷），保留 `img_*` 文件名与 `.json` sidecar |
| `server/.quota.json` | `WB_DATA_DIR/runtime/quota.json` | 启动时若目标不存在且源存在 → 读取源内容写目标 → 删除源；内容格式不变（`{"date":"…","used":N}`） |
| `server/.prefs.json` / `.bak` | `WB_DATA_DIR/runtime/prefs.json` / `.bak` | 同上；本机当前不存在，逻辑仍要正确 |

---

## 4. 关键管线（存储归档与运行状态迁移）

### 4.1 P1-1 旧缓存归档（启动时执行一次）

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 计算 `archiveDir = path.join(dataDir,'legacy-cache-archive')` | `dataDir = path.dirname(db.path)`，与 `repo.js:dataDir()` 同源 | 库不可用 → 跳过整段，日志 warn |
| 2 | 若 `server/.cache/ai.old` 不存在、且 `server/.cache/ai` 也存在 → 不动作 | 保持现有 `migrateCache()` 对活动缓存的处理顺序 | — |
| 3 | 若 `ai.old` 存在：目标不存在 → `fs.renameSync(ai.old, archiveDir)`；目标存在 → 逐文件移动（≥ 0 个） | 目标存在时按文件名去重，同名不同大小 → 改名 `img_xxx.1.jpg` | rename 失败（EXDEV/EBUSY）→ 逐文件 copy+unlink；仍失败 → warn 并**保留源** |
| 4 | 删除空的 `server/.cache` 目录 | `fs.rmdirSync(cacheRoot)`，非空即失败忽略 | 保留，下次重试 |
| 5 | 把 `aiStore` 的 `dir` 指向 `archiveDir` | `createStore({dir: archiveDir})`，`mkdirSync` 已有 | `ENOENT`/权限失败 → store 置为「空 store」桩，`get/list` 返回 null/[]，启动继续 |
| 6 | 打日志 | `[缓存] 旧图片缓存：只读兼容层（N 条记录，归档于 …）` 或 `[缓存] 旧图片缓存：不存在（跳过）` | 日志必须**不含** `aiStore.cleanup()` |

### 4.2 P1-2 运行状态迁移（额度 / 画像）

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 常量改为 `path.join(DATA_DIR, 'runtime', 'quota.json')` | `DATA_DIR` 优先取 `WB_DATA_DIR`（`process.env.WB_DATA_DIR`），未设时取 `path.join(__dirname,'data')` | — |
| 2 | `mkdirSync(runtimeDir, {recursive:true})` | 权限失败 → 退回旧位置 `server/.quota.json` 并 warn | 额度仍可用，不阻塞 |
| 3 | 旧文件搬迁 | 目标不存在 && 源存在 → 读 JSON 校验后 `renameSync`（跨盘失败则 copy+unlink） | 源 JSON 损坏 → 忽略源，按当日 `used=0` 起算 |
| 4 | `ai/prefs.js` 的 `DEFAULT_FILE` 同样改为数据根下 `runtime/prefs.json` | 保持 `AI_PREFS_FILE` 覆盖优先级不变 | 同上前提下回退旧位置 |

### 4.3 P1-3 `aiStore` 清理语义移除

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 删除 `server.js` 中 `if (migSafe) aiStore.cleanup()` / `else 跳过` 分支整体 | 替换为 §4.1 的归档管线；`migrate-cache.js` 与 `cleanupSafe` 保留（脚本复用） | — |
| 2 | 启动迁移段独立于 `db` 分支执行 | 当前整段嵌在 `try { db = require('./ai/db').open() }` 内（`server.js:748-794`），库不可用时归档不发生 | 库不可用 → 仅做目录归档与删除，不做 `assets` 迁移 |

---

## 5. 逐项落地

### 5.1 问题 1：测试与探针文件进了版本库

- **目标**：G1、G2 —— `git ls-files` 无测试文件。
- **根因**：仓库从未建立测试域隔离。`.gitignore` 只有 5 行（`server/.gitignore` 也只有 6 行），根目录 157 个 `test-*.cjs` + `test.html` 自 2026-11 以来被逐个提交；同期产生的 `tatus`（29 行，内容是 `git config --list --show-origin` 的输出，含本机 `D:/安装包/Git/etc/gitconfig` 路径与该机器 git 配置）、`improve.txt`、`DEBUG-NOTES.md` 同样被提交。
- **改动**：
  1. 根目录 `.gitignore` 追加 §D6 所列规则（测试模式、产物目录、`server/.cache/`、`server/.prefs.json*`）。
  2. `git rm --cached` 全部 157 个 `test-*.cjs` 与 `test.html`（工作树保留，见 §6.2 复核清单）。
  3. `git rm`（连工作树）`tatus`、`improve.txt`、`.tmp-book.jpg`、`.tmp-probe.cjs`、`debug-shot.jpg`。
  4. `DEBUG-NOTES.md` **保留**：它是渲染修复的决策记录，不是测试文件；目录整理后仍进 git。
- **验收**：
  - S1 通过（`git ls-files | Select-String '^test'` 计数为 0）。
  - `Test-Path tatus`、`Test-Path improve.txt` 为 False。
  - 任一 `test-*.cjs` 被 `git add .` 后，`git status` 不出现暂存项。

### 5.2 问题 2：产物目录与调试图留在工作树

- **目标**：G2 —— 根目录干净。
- **根因**：测试脚本把临时目录建在仓库根的 `.tmp/`（`test-lib/prod-data-guard.cjs` 与各测试 `mkdtemp` 均指向根 `.tmp/`），`.tmp/` 已被 gitignore，但**从未清理**，本机已积累 290 个子目录 / 396 MB；`.screenshots/`、`.trae-html-share-packages/`（2 × 1.4 MB 的 HTML 分享包）同样未被 gitignore。
- **改动**：
  1. 物理删除根 `.tmp/`（396 MB，全部是 `mx*` 后缀测试临时目录，无生产数据）、`.screenshots/`、`.trae-html-share-packages/`、`.tmp-book.jpg`、`.tmp-probe.cjs`、`debug-shot.jpg`。
  2. `.gitignore` 覆盖上述路径，防止再生。
  3. `server/.cache/ai.old/` 的 4 个文件按 §3.4 归档进数据根后再删 `server/.cache/`。
- **例外（不删）**：
  - `.worktrees/db-snapshot-history/`：空的 git worktree 残留目录（内部 0 个文件，资源管理器可见删不掉）；执行 `git worktree prune` 后手动删目录。
  - `.superpowers/`、`.dsh/`：工具链目录，已在 gitignore 或属于本机配置。
- **验收**：
  - S3、S4 通过。
  - 删除前后生产库不变：`node scripts/db-stats.mjs` 的 `snapshots=46 / projects=2 / assets=2 / patterns=2` 与删除前一致。

### 5.3 问题 3：存储路径分散在两处，且有一处漏管

- **目标**：G3、G4 —— 所有运行时数据只落 `WB_DATA_DIR`；旧链路无清理语义。
- **根因**（带代码位置）：
  - `server/ai/store.js:25` `DEFAULT_DIR = server/.cache/ai`；`server.js:176` 无条件 `createStore()`（`mkdirSync` 在 `store.js:34`），导致 `server/.cache/ai` 每次启动都被重建。
  - `server.js:781-787` 在迁移完成后调用 `aiStore.cleanup()`；`store.js:108-127` 按 24h TTL + 200 张 / 256MB 淘汰。历史事故记录在 `server.js:761-765` 注释里：迁移未完成时跑 cleanup 会删掉没搬进 assets 的图。
  - `server/.cache/` **不在任何 `.gitignore`**（`server/.gitignore` 只有 `.cache/`，这是 `server/.cache/` 的祖先匹配——【事实】该规则实际生效，但 `server/.cache/ai.old` 里的图片仍可能被误提交，需显式禁止）。
  - `server/.quota.json`（`server.js:142-144`）与 `.prefs.json`（`ai/prefs.js:23`）固定写 `__dirname`，`WB_DATA_DIR` 换盘时不跟随。
- **改动**：按 §4.1 / §4.2 / §4.3 三条管线执行；`server/.env.example` 与 README 同步更新（P2-2）。
- **验收**：
  - S3、S5、S6、S9 通过。
  - 换盘演练：`$env:WB_DATA_DIR='D:\badge-data'` 启动 → `D:\badge-data\runtime\quota.json` 被创建，`D:\badge-data\badge.db` 为当前库，`server/.quota.json` 不存在。
  - 库不可用演练：`$env:WB_DB_FILE='C:\不存在的盘\x.db'` 启动 → 进入无数据库模式，日志仍有 `[缓存] 旧图片缓存：…`，服务可用。

### 5.4 问题 4：根目录/模块层的零散残留

- **目标**：根目录只剩应用与文档；不引入新的孤儿文件。
- **根因**：`js/adjust.js`（18 KB）在所有 `<script>` 标签中均未加载（【事实】`index.html` 59 个脚本引用，磁盘 60 个 js，仅此一个未被引用）；`serveStatic` 与测试契约均不依赖它。
- **改动**【建议，可推翻】：保留 `js/adjust.js` 并加 3 行头注释「纯函数库，供 test.html 与 re-illustration 使用；当前 index.html 不加载」，**不删除**。
- **验收**：`node .tmp/check-scripts.cjs` 等价检查（守卫脚本 P2-1 内建）输出孤儿列表与白名单一致。

### 5.5 问题 5：清理后无守卫，容易反复

- **目标**：G5。
- **根因**：`.gitignore` 长期只覆盖 5 条路径，新增产物目录靠人记。
- **改动**：新增 `scripts/check-repo-hygiene.mjs`，执行 §3.3 的 C-1 ~ C-4 四条检查，退出码 0/1。
- **验收**：S7 通过；人为 `git add -f test-ai-api.cjs` 后守卫退出码为 1 并打印违规路径。

---

## 6. 测试矩阵（收尾后可由守卫与冒烟脚本守护）

| 类型 | 覆盖 | 工具/命令 | 通过标准 | 频率 |
| --- | --- | --- | --- | --- |
| 仓库卫生 | 根目录白名单、测试/产物/数据不跟踪 | `node scripts/check-repo-hygiene.mjs` | 退出码 0 | 每次提交前 / 手动 |
| 启动冒烟 | 无数据库模式、库可用、旧缓存只读层 | `node scripts/demo-smoke.mjs` | 全部 `check()` 通过；`.tmp/` 下运行，不碰 `server/data` | 每次 P0/P1 改动后 |
| 兼容读 | 旧 `img_*` id 仍 200 | 运行中服务 `Invoke-WebRequest /api/ai/image/img_mxdyz4pm_895de7` | HTTP 200 且字节 MD5 与 `图片/生成稿/万题王2.jpg` 相等 | P1-1 完成后一次 |
| 数据完整性 | 删除产物后生产库未变 | `node scripts/db-stats.mjs`（前后各一次） | `snapshots=46 projects=2 assets=2 patterns=2` | P0 前后各一次 |
| 前端启动 | 59 个脚本加载、boot 不抛异常 | 浏览器打开 `http://127.0.0.1:8080/`；守卫脚本检查引用/磁盘一一对应 | 控制台无报错；孤儿列表为空 | P2 后一次 |
| 数据库健康 | 库可读、schema_version=3 | `GET /api/db/health` | `{ok:true, version:3}` | 每次改动后 |

> 说明：157 个 `test-*.cjs` 移出版本库后，它们**不再作为项目测试门**；可用的回归手段收敛为上表的守卫 + `demo-smoke` + `db-stats` 三项，均为脚本而非手测。

---

## 7. 性能预算与容量

| 场景 | P50 | P95 | 测量点 | 当前基线 |
| --- | --- | --- | --- | --- |
| 冷启动（`node server/server.js` → 端口可连） | ≤ 250 ms | ≤ 800 ms | 进程启动日志到 `服务已启动` 的墙钟 | 收尾前实测约 200~400 ms（含开库，自检默认关） |
| 旧缓存归档（一次性） | ≤ 20 ms | ≤ 200 ms | 归档段前后 `Date.now()` 差，日志打印 | 4 文件 / 584 KB，同卷 rename |
| 仓库体积（.git） | — | ≤ 当前体积 | `git count-objects -vH` 前后对比 | 收尾前约 40 MB（含大量测试与 plan 历史，本轮不动历史） |

**判定规则**：冷启动 P95 超过 800 ms 的 1.2 倍（960 ms）即判失败，需回退 P1-2 的旧文件探测逻辑（改为惰性探测）。

### 7.3 生产数据现状（保护基线）

【事实】`server/data/badge.db`：`snapshots=46`、`projects=2`、`assets=2`、`patterns=2`、`idempotency_keys=54`、`images/` 2 个文件（0.6 MB）、`thumbs/` 4 个文件、`backups/` 1 份（`badge-pre-migrate-v3-20261208-195916.db`）。**本轮任何操作前后此集合必须不变。**

---

## 8. 风险登记册

| 编号 | 风险 | P | I | 分数 | 触发信号 | 缓解 | 兜底 | Owner |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| R1 | 归档 rename 跨盘失败（`WB_DATA_DIR` 在别的盘） | 中 | 中 | 4 | 日志 `EXDEV` | 先试同卷 rename，失败改 copy+unlink | 失败时保留源目录，下次重试（C-5） | 后端 |
| R2 | 删除 `aiStore.cleanup()` 后旧图堆积 | 低 | 低 | 1 | `legacy-cache-archive` 体积增长 | 归档后只读、不再写入，体积冻结在 584 KB | 需要时手工删除归档目录 | 后端 |
| R3 | 动态 `require` 的脚本依赖被删 | 低 | 高 | 3 | `scripts/demo-smoke.mjs` 报 `Cannot find module` | §6.2 复核清单：只保留 `scripts/` 入口所需的测试文件；其它测试文件移出版本库但**不删磁盘** | 从 `0fc487c` 恢复 | 运维 |
| R4 | `WB_DATA_DIR` 未设但 `WB_DB_FILE` 被设 → 运行状态仍落 `server/data` | 中 | 低 | 2 | 换盘演练中 `server/.quota.json` 被新建 | P1-2 的 `DATA_DIR` 优先读 `WB_DATA_DIR`，其次 `dirname(dbFile)` | 演练验收（§5.3）覆盖该组合 | 后端 |
| R5 | 误删 `.tmp/` 中仍有未收尾的测试临时数据 | 低 | 低 | 1 | — | 先按 `LastWriteTime` 清单核对：全部为 `2026/12/8 21:05` 前后的测试目录 | 测试产物可重新生成 | 运维 |
| R6 | README 与代码常量脱节 | 中 | 中 | 4 | S8 失败 | P2-2 同步 README 数据目录表与环境变量表 | 以代码为准回改文档 | 文档 |
| R7 | 守卫脚本误报（根目录白名单写漏） | 低 | 中 | 2 | 正常文件被判违规 | 白名单从 §3.2 原样落地；先干跑一次确认 | 临时 `--allow <path>` 参数 | 运维 |

**高风险判定**：分数 ≥ 4 为高风险（R1、R6），P0 退出前与 P2 退出前各复核一次。

---

## 9. DoD 与阶段门

### 9.1 通用 DoD（每个任务）

- [ ] 改动前用 `node scripts/db-stats.mjs` 记录生产库行数；改动后一致。
- [ ] 每项验收给出**命令 + 输出**（截图或控制台文本）。
- [ ] 无死代码：删除的调用点在 `grep` 中为 0（例如 `aiStore.cleanup` 在 `server/` 内为 0 处）。
- [ ] 文档同步：README 数据目录表、环境变量表、`server/.env.example` 与本册 §3.1 一致。
- [ ] 旧数据可读：S6 兼容读通过。

### 9.2 阶段门

| 门 | 必须通过 | 阻断条件 | 签字 |
| --- | --- | --- | --- |
| G0 → P0 | 本册与 `p0-task-cards.md` 评审通过 | 任一验收不可测（无命令/无数字） | 主控 |
| P0 退出 | S1、S2、S3、S4 全绿；`db-stats` 前后一致；工作树可 `git status` 干净 | 任一测试文件或产物仍被跟踪；生产库行数变化 | 主控 |
| P1 退出 | S5、S6、S9 全绿；换盘演练与无库演练通过；冷启动 P95 ≤ 960 ms | 启动日志出现 `ENOENT` / `aiStore.cleanup()`；归档失败仍删源 | 主控 |
| P2 退出 | S7、S8 全绿；`demo-smoke` 全通过 | 守卫脚本失败；README 仍有 `test.html` 引用 | 主控 |

---

## 10. 演示脚本（10 分钟）

| 时间 | 动作 | 预期 | 失败兜底 |
| --- | --- | --- | --- |
| 0:00 | `git status` / `git ls-files | Select-String '^test'` | 工作树干净；测试文件 0 个 | 回查 P0-1 的 `git rm --cached` 是否漏了文件 |
| 0:30 | 资源管理器打开仓库根 | 无 `.tmp/`、`.screenshots/`、`tatus`、`improve.txt`、`debug-shot.jpg` | 按 §5.2 清单逐项核 |
| 1:30 | `Start-Process node server/server.js` | 日志：数据库已打开、`[缓存] 旧图片缓存：只读兼容层（N 条记录…）`、服务已启动 | 日志 `ENOENT` → 检查 `legacy-cache-archive` 是否存在 |
| 2:30 | 浏览器打开 `http://127.0.0.1:8080/` | 工作台正常渲染、材质/素材栏可加载 | 控制台报错 → 检查 `js/` 与 `index.html` 引用 |
| 4:00 | 左侧项目列表 → 打开第一个项目 → 存一次快照 → 生成历史面板可见 | 快照计数 +1，历史卡片有图 | 失败则看 `GET /api/db/health` |
| 6:00 | 直接访问 `/api/ai/image/img_mxdyz4pm_895de7` | HTTP 200，与 `图片/生成稿/万题王2.jpg` 一致 | 404 → `legacy-cache-archive` 文件缺失 |
| 7:30 | `node scripts/check-repo-hygiene.mjs` | `[hygiene] PASS` | 按打印的违规路径处理 |
| 8:30 | `node scripts/db-stats.mjs` | `snapshots=47`（演示时新增 1 条）、其余与 §7.3 基线一致 | — |
| 9:30 | 结束：关闭服务 | 进程退出无异常 | — |

---

## 11. 交付物清单

| 交付物 | 计划路径 | Owner | 验收 |
| --- | --- | --- | --- |
| 总册 | `plan/2026-12-08_系统收尾_存储路径_测试文件清理方案/00-master.md` | 主控 | 本册 |
| P0 任务卡 | 同目录 `p0-task-cards.md` | 主控 | 每条有命令级验收 |
| 扩写的 `.gitignore` | `.gitignore` | 运维 | C-1~C-4 |
| 归档管线（P1-1/P1-2/P1-3） | `server/server.js`、`server/ai/prefs.js` | 后端 | S3、S5、S6 |
| 守卫脚本 | `scripts/check-repo-hygiene.mjs` | 运维 | S7 |
| 文档同步 | `README.md`、`server/.env.example` | 文档 | S8 |

---

## 12. 待确认（集中，默认不做/默认按建议执行）

| # | 待确认项 | 默认建议 | 拍板人 |
| --- | --- | --- | --- |
| Q1 | 157 个 `test-*.cjs` 是否**连工作树一起删**（而不是只移出版本库） | 只移出版本库，工作树保留（可随时 `git rm` 或恢复） | 用户 |
| Q2 | `图片/` 目录（232 MB，172 个文件，含 `生成稿/` 中间产物）是否整理 | 保留原地不动（被 4 处代码引用），仅在 README 说明「源图仓库」 | 用户 |
| Q3 | `plan/` 下 43 个历史方案目录是否归档到 `plan/archive/` | 保持不动 | 用户 |
| Q4 | `DEBUG-NOTES.md`、`画面约束提示词.md` 是否合并进 README 附录 | 保持独立文件 | 用户 |
| Q5 | 是否需要 git 历史瘦身（测试文件占用的历史对象） | 不做（`git filter-repo` 会重写历史，风险高于收益） | 用户 |
| Q6 | `js/adjust.js` 是否删除（当前未被 `index.html` 加载） | 保留 + 头注释 | 用户 |

---

## 13. 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-08 | 首版：P0 清仓 + P1 存储收敛 + P2 守卫与文档 |

> 本册只做设计，不改应用代码。按 P0 → P1 → P2 执行，每阶段结束用第 9 章验收。
