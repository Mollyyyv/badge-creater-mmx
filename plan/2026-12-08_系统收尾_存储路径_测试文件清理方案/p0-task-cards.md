# P0 任务卡（可直接开工）

> 对应总册：`00-master.md`（版本 v1.0）。本文件只补执行细节，不改总册字段语义；冲突以总册为准。
> 执行顺序：P0-1 → P0-2 → P0-3 → P1-1 → P1-2 → P1-3 → P2-1 → P2-2。

---

## P0-1 测试文件移出版本库（问题 1，G1）

**目标**：`git ls-files` 中匹配 `^test` 的结果为 0，磁盘上的测试文件保留。

**根因**：仓库从未建立测试域隔离，157 个 `test-*.cjs` + `test.html` 被逐个提交；`.gitignore` 仅 5 行。

**改动文件**

| 文件 | 改动 |
| --- | --- |
| `.gitignore` | 追加产物与测试规则（见下） |
| — | 157 个 `test-*.cjs` + `test.html` 从索引移除 |

**步骤**

1. 扩写 `.gitignore`（在现有 5 行之后追加）：

   ```gitignore
   # —— 测试文件（2026-12-08 起移出版本库；磁盘副本保留）——
   /test-*.cjs
   /test*.html
   # 产物与截图（运行时生成，不进版本库）
   .screenshots/
   .trae-html-share-packages/
   # 防漏：本机运行状态与旧缓存（数据根默认在 server/data/）
   server/.cache/
   server/.prefs.json
   server/.prefs.json.bak
   server/.quota.json
   ```

2. 从索引移除测试文件（**不删磁盘**）：

   ```powershell
   git rm --cached --quiet (git ls-files 'test-*.cjs' 'test*.html')
   ```

3. 连磁盘删除调试残留：

   ```powershell
   git rm -q tatus improve.txt .tmp-book.jpg .tmp-probe.cjs debug-shot.jpg
   ```

4. `DEBUG-NOTES.md` 保留（不是测试文件，是渲染修复决策记录）。

**验收**

| 判据 | 命令 | 通过标准 |
| --- | --- | --- |
| S1 | `git ls-files | Select-String '^test' | Measure-Object` | `Count = 0` |
| 磁盘保留 | `Test-Path test-ai-api.cjs` | `True` |
| 残留已删 | `Test-Path tatus; Test-Path improve.txt` | 两项均 `False` |
| 不再误提交 | `git add . ; git status --short` | 不出现任何 `test*` 条目 |

**风险**：R3（动态依赖）。**对策**：执行前先跑 `node scripts/demo-smoke.mjs` 记录基线结果，执行后同样能跑即通过。

---

## P0-2 清空测试产物与截图（问题 2，G2）

**目标**：`.tmp/`（396 MB）、`.screenshots/`、`.trae-html-share-packages/`、`.tmp-book.jpg`、`.tmp-probe.cjs`、`debug-shot.jpg` 在磁盘上不存在。

**根因**：各测试 `mkdtemp` 指向仓库根 `.tmp/`，从未被清理；`.screenshots/` 与 `.trae-html-share-packages/` 未被 gitignore。

**步骤**

1. 保护基线：`node scripts/db-stats.mjs` 记录 `snapshots / projects / assets / patterns` 行数。
2. 确认 `.tmp/` 内容全部为测试产物：`Get-ChildItem .tmp | Sort-Object LastWriteTime -Descending | Select-Object -First 5`——应全部是 `2026/12/8 21:0x` 前后的 `<test>-mx<8位>` 目录。
3. 删除：

   ```powershell
   Remove-Item -Recurse -Force .tmp, .screenshots, .trae-html-share-packages -ErrorAction Stop
   Remove-Item -Force .tmp-book.jpg, .tmp-probe.cjs, debug-shot.jpg -ErrorAction Stop
   ```

4. 清理空 worktree 残留：

   ```powershell
   git worktree prune
   Remove-Item -Recurse -Force .worktrees/db-snapshot-history -ErrorAction SilentlyContinue
   ```

5. 复跑 `node scripts/db-stats.mjs`，与步骤 1 的结果比较。

**验收**

| 判据 | 命令 | 通过标准 |
| --- | --- | --- |
| S3 | `Test-Path .tmp .screenshots .trae-html-share-packages .tmp-book.jpg .tmp-probe.cjs debug-shot.jpg` | 全部 `False` |
| 数据不变 | `node scripts/db-stats.mjs` | 行数与基线完全一致（§7.3：snapshots=46 / projects=2 / assets=2 / patterns=2） |
| 无 git 影响 | `git status --short` | 只有 P0-1 的索引变更 |

**风险**：R5（误删未收尾数据）。**对策**：步骤 2 的时间戳核对；`.tmp/` 已 gitignore 且全部由测试生成，可重新生成。

---

## P0-3 根目录零散残留（问题 4）

**目标**：根目录跟踪文件 ≤ 12 个，且等于总册 §3.2 白名单。

**根因**：`tatus`（git config 输出）、`improve.txt`（后续方向笔记，已过时）、`.tmp-book.jpg` / `debug-shot.jpg`（调试图）被提交。

**步骤**

1. P0-1 步骤 3 已覆盖 `tatus` / `improve.txt` / `.tmp-book.jpg` / `.tmp-probe.cjs` / `debug-shot.jpg`。
2. 给 `js/adjust.js` 加 3 行头注释（当前被 0 个 `<script>` 引用，是纯函数库）：`/* 纯函数库（无 PixiJS 依赖）：取景换算与 SDF 后处理。当前 index.html 不加载，保留供排障脚本引用。 */`
3. 不改动其它根目录文件。

**验收**

| 判据 | 命令 | 通过标准 |
| --- | --- | --- |
| S2 | `git ls-files | Where-Object { $_ -notmatch '/' }` | 输出恰为：`.gitignore`、`DEBUG-NOTES.md`、`README.md`、`index.html`、`package-lock.json`、`package.json`、`画面约束提示词.md`（≤ 12） |
| 孤儿脚本 | 守卫脚本 P2-1 | `js/` 与 `<script>` 引用一一对应（`js/adjust.js` 在白名单内） |

---

## P1-1 旧缓存归档 + 移除 cleanup（问题 3，G3/G4）

**目标**：`server/.cache/` 不再存在/不再被创建；启动日志显示只读兼容层；`aiStore.cleanup()` 无生产调用。

**根因**

| 位置 | 问题 |
| --- | --- |
| `server/ai/store.js:25` | `DEFAULT_DIR = server/.cache/ai` |
| `server/ai/store.js:34` | 构造即 `mkdirSync` → 每次启动重建 `server/.cache/ai` |
| `server/server.js:176` | 启动即 `createStore()` |
| `server/server.js:781-787` | 迁移完成后 `aiStore.cleanup()`（24h TTL / 200 张 / 256MB） |
| `server/server.js:748-794` | 整段嵌在开库 `try` 内，库不可用时归档不执行 |

**改动文件**

| 文件 | 改动 |
| --- | --- |
| `server/server.js` | ① `aiStore` 创建改为「库目录就绪后再建，dir 指向 `legacy-cache-archive`」；② 归档段移出开库 `try`，失败只 warn；③ 删除 `aiStore.cleanup()` 调用块 |
| `server/ai/store.js` | 不改接口；仅在头注释补「dir 默认值仅供脚本/测试使用，server 侧显式传 dir」 |
| `server/ai/migrate-cache.js` | 不改；`migrateCache`/`cleanupSafe` 继续供脚本使用 |

**步骤**

1. 在 `server.js` 的 `db` 初始化成功分支内新增归档函数 `archiveLegacyCache()`（总册 §4.1）：
   - `archiveDir = path.join(path.dirname(db.path), 'legacy-cache-archive')`；
   - 源 `old = path.join(__dirname, '.cache', 'ai.old')`；
   - `fs.existsSync(old)` → 目标不存在则 `renameSync`；目标存在则逐文件移动（同名按大小判重，冲突改名 `<name>.N`）；
   - 尝试 `fs.rmdirSync(path.join(__dirname, '.cache'))`（仅空目录成功）；
   - 返回 `{moved, archivedDir, error}`。
2. `aiStore` 改为 `let aiStore = null` 与 `getStore()` 惰性创建：首次使用时以 `{ dir: archiveDir }` 创建；创建失败返回空 store 桩（`get→null`、`list→[]`、`patch→null`、`save→抛错`）。**该桩只需覆盖 `get/list/patch` 三个读接口**。
3. 删除 `server.js:781-787` 的 `if (migSafe) aiStore.cleanup() else 跳过` 整块；保留 `migrateCache()` 对**活动** `.cache/ai` 的处理（有文件时先迁 assets 再归档，逻辑复用 `migrate-cache.js`）。
4. 日志统一为：
   - 成功：`[缓存] 旧图片缓存：只读兼容层（N 条记录，归档于 <archiveDir>）`
   - 无源：`[缓存] 旧图片缓存：不存在（跳过）`
   - 失败：`[缓存] 旧图片缓存归档失败（保留源，下次重试）：<msg>`
5. `grep` 确认 `aiStore.cleanup` 在 `server/` 下为 0 处。

**验收**

| 判据 | 命令 | 通过标准 |
| --- | --- | --- |
| S4 | `Test-Path server/.cache` | `False` |
| 归档到位 | `Get-ChildItem server/data/legacy-cache-archive` | 4 个文件（2 `.jpg` + 2 `.json`） |
| S5 | 启动后看日志 | 含 `只读兼容层`，不含 `aiStore.cleanup()` |
| S6 | `Invoke-WebRequest http://127.0.0.1:8080/api/ai/image/img_mxdyz4pm_895de7` | `StatusCode=200`，字节 MD5 = `图片/生成稿/万题王2.jpg` 的 MD5 |
| 无死代码 | `Select-String -Path server/server.js -Pattern 'aiStore.cleanup'` | 0 行 |
| 无库演练 | `$env:WB_DB_FILE='C:\nope\x.db'; node server/server.js` | 打 `旧图片缓存` 日志，服务可响应 `GET /` |

**风险**：R1（跨盘 rename）、R2（旧图堆积）。**对策**：copy+unlink 兜底；归档只读且不再增长。

---

## P1-2 运行状态（额度/画像）迁入数据根（问题 3）

**目标**：`WB_DATA_DIR` 换盘时额度与画像跟随；`server/.quota.json` / `server/.prefs.json` 不再被新建。

**根因**：`server.js:142-144` 与 `ai/prefs.js:23` 固定写 `__dirname`。

**改动文件**

| 文件 | 改动 |
| --- | --- |
| `server/server.js` | `DATA_DIR` 常量（`WB_DATA_DIR` > `path.join(__dirname,'data')`）；`QUOTA_FILE` 默认改为 `<DATA_DIR>/runtime/quota.json`；新增 `migrateRuntimeFiles()` |
| `server/ai/prefs.js` | `DEFAULT_FILE` 改为 `<WB_DATA_DIR 或 __dirname/../data>/runtime/prefs.json`；`createPrefs` 内 `mkdirSync(dirname)` 已存在 |

**步骤**

1. `server.js` 顶部（`ROOT` 附近）新增 `const DATA_DIR = process.env.WB_DATA_DIR ? path.resolve(process.env.WB_DATA_DIR) : path.join(__dirname, 'data');`。
2. `QUOTA_FILE` 默认改为 `path.join(DATA_DIR, 'runtime', 'quota.json')`；`AI_QUOTA_FILE` 覆盖优先级不变（相对路径仍相对 `ROOT`）。
3. 新增 `migrateRuntimeFiles()`：对 `['.quota.json','.prefs.json','.prefs.json.bak']` 三个旧路径：
   - 目标不存在 && 源存在 → 读源 JSON 校验（`JSON.parse` 成功）→ 移到目标；解析失败 → 忽略。
   - `mkdirSync(dirname(target), {recursive:true})` 失败 → 打 warn 并退回旧路径（额度功能不能因迁移死亡）。
4. 调用点放在额度初始化**之前**、`.env` 加载之后。
5. `ai/prefs.js` 的 `DEFAULT_FILE` 同样改造；不触及其它逻辑。

**验收**

| 判据 | 命令 | 通过标准 |
| --- | --- | --- |
| 默认位置 | 启动后 `Get-ChildItem server/data/runtime` | 含 `quota.json` |
| 旧位置不再新建 | `Test-Path server/.quota.json` | 迁移完成后 `False` |
| 换盘演练 | `$env:WB_DATA_DIR='D:\badge-data'; node server/server.js` | `D:\badge-data\runtime\quota.json` 生成；库为 `D:\badge-data\badge.db` |
| 额度格式不变 | `Get-Content server/data/runtime/quota.json` | `{"date":"2026-12-08","used":N}` |

---

## P1-3 启动段解耦（问题 3，健壮性）

**目标**：库不可用时仍完成旧缓存目录归档与删除，不阻塞启动。

**根因**：`server.js:748-794` 把「开库 → 迁移 → cleanup」串在同一 `try`，任一环节抛错整段跳过。

**步骤**

1. 将 `archiveLegacyCache()` 拆为不依赖 `repo` 的纯目录操作 + 依赖 `repo` 的 `assets` 迁移两段：
   - 目录归档与删除：无条件执行（只要 `.cache` 存在）。
   - `assets` 迁移：仅 `repo` 可用时执行。
2. 两段各自 `try/catch`，只 warn。

**验收**：无库演练（P1-1 末行）通过，且日志顺序为 `数据库不可用` 之后仍有 `[缓存]` 行。

---

## P2-1 仓库卫生守卫（问题 5，G5）

**目标**：`node scripts/check-repo-hygiene.mjs` 返回 0；违规时返回 1 并打印路径。

**改动文件**：新增 `scripts/check-repo-hygiene.mjs`（纯 Node，无依赖，遵循项目脚本风格）。

**检查项**

| 编号 | 检查 | 失败输出 |
| --- | --- | --- |
| C-1 | 根目录跟踪文件 ∈ §3.2 白名单（7 个文件 + 6 个目录前缀） | 列出多余条目 |
| C-2 | 无跟踪文件匹配 `(^|/)test[^/]*\.(cjs|html)$`、`probe` | 列出文件 |
| C-3 | 无跟踪文件位于 `.tmp/`、`.perf/`、`.screenshots/`、`.worktrees/`、`.trae-html-share-packages/`、`.superpowers/` | 列出文件 |
| C-4 | 无跟踪文件位于 `server/data/`、`server/.cache/`、`server/.quota.json`、`server/.prefs.json*` | 列出文件 |
| C-5（软） | `index.html` 引用的 `js/*.js`、`vendor/*.js` 均存在；磁盘 `js/*.js` 孤儿在显式白名单内（当前 `js/adjust.js`） | 列出缺失/孤儿 |

**验收**：S7 通过；`git add -f test-ai-api.cjs` 后退出码 1。

---

## P2-2 文档同步（G6）

**目标**：README 与代码一致。

**改动文件**：`README.md`、`server/.env.example`。

**步骤**

1. 删除 README 第 13 行「双击 `test.html` 可运行纯模块自测」整句。
2. 检查 README 第 131-187、511-512 等「测试命令清单」段落：保留 `scripts/demo-smoke.mjs`、`scripts/db-*.mjs`、`scripts/export-wysiwyg.mjs`、`scripts/perf-baseline.mjs` 等仍在 `scripts/` 的入口；删除对已移出版本库的 `test-*.cjs` 的命令与说明（这些文件仍在磁盘、可继续手工使用，但 README 不再作为项目门）。
3. 「后端与数据目录」表的路径列补三行：`server/data/legacy-cache-archive/`（旧缓存归档，只读）、`server/data/runtime/quota.json`（每日额度）、`server/data/runtime/prefs.json`（审美画像）。
4. 环境变量表补 `AI_CACHE_DIR`（旧缓存兼容目录覆盖）与 `AI_QUOTA_FILE` / `AI_PREFS_FILE` 的默认值变更说明。
5. `server/.env.example`：`AI_PROVIDER` 段后补 `# 数据根：WB_DATA_DIR（默认 server/data），额度/画像落在 <WB_DATA_DIR>/runtime/`。

**验收**：S8 通过；README 中 `server/data/` 表与总册 §3.1 一致。

---

## 依赖与并行

```
P0-1 ──┬─► P0-2 ──► P0-3 ──► P1-1 ──┬─► P1-3 ──► P2-1 ──► P2-2
       │                           │
       └───────────────────────────┴─► P1-2 ─────┘
```

- P0 三项可串行执行，互不阻塞。
- P1-1 与 P1-2 可并行（不同文件区域：`server.js` 的缓存段 vs 额度段 + `ai/prefs.js`），但**同一人**执行以避免 `server.js` 冲突。
- P2-2 依赖 P1-1/P1-2 定稿后的默认路径。

---

## P0 退出标准（逐条可验）

1. `git ls-files | Select-String '^test'` → 0 条。
2. 根目录跟踪文件 ≤ 12 且等于白名单。
3. `.tmp/`、`.screenshots/`、`.trae-html-share-packages/`、`tatus`、`improve.txt`、`debug-shot.jpg` 均不存在。
4. `node scripts/db-stats.mjs` 行数与基线一致（snapshots=46 / projects=2 / assets=2 / patterns=2）。
5. `git status --short` 仅包含 P0 的三项变更。
6. `node scripts/demo-smoke.mjs` 全部通过（数据落 `.tmp/`，不碰 `server/data`；注意 P0-2 删除 `.tmp/` 后脚本会重建）。
