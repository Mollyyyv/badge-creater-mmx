# P0 任务卡（首批可立即开工）

> 每张卡 = 一次可独立提交的动作；**验收未过不提交**。所有命令在本仓根目录 `C:\Users\mumuxi\Desktop\徽章生成器-伪3D` 下执行。
> 全局前置闸门（P0-T0）通过前，其余卡一律不动手。

---

## P0-T0 · 基线留档（MASTER，15 分钟）

| 项 | 内容 |
| --- | --- |
| 做什么 | 记录变更前状态，供事后比对 |
| 步骤 | 1) `git status --short`（期望只有 `?? server/data.bak-20261209/`）<br>2) `git rev-parse HEAD`（期望 `e7b9417`）<br>3) 4 文件 MD5：`Get-FileHash js\ui.js,css\style.css,.gitignore,server\.gitignore -Algorithm MD5`<br>4) `(Get-ChildItem svg\*.svg).Count`（期望 **16**）<br>5) 跑 §6.1 的 T4–T13，把末行结果贴进 `回归-基线.md` |
| 验收 | 5 段输出齐全，存到 `plan/2026-12-11_…/回归-基线.md` |
| 测试 | 无 |
| 并行 | 可与 P0-T1 并行（只读） |

---

## P0-T1 · 同步 `js/ui.js`（DEV，20 分钟）

| 项 | 内容 |
| --- | --- |
| 根因 | 本仓 `ui.js` 缺上游 `b5a5a37` 的 51 行：`copySnapshotId` 函数（19 行）+ 卡片 id 行（10 行）+ 详情 id 行（12 行）+ `SNAP_ITEM_H` 72→92 + 1 行改注释 |
| 步骤 | 1) 备份：`Copy-Item js\ui.js plan\2026-12-11_…\备份\ui.js`（备份目录 `备份/`，命名 `<原文件名>.bak`）<br>2) `Copy-Item -Force "C:\Users\mumuxi\Desktop\liantiku\li_an-question_bank\badge-generator\js\ui.js" js\ui.js`<br>3) 校验：`Get-FileHash js\ui.js -Algorithm MD5` 与源端相等<br>4) `node --no-warnings test-ui-shell.cjs` |
| 验收 | MD5 相等；`test-ui-shell.cjs` **88/88**；`grep -c copySnapshotId js\ui.js` = 3（定义 + 2 处调用） |
| 测试 | T1（P1-T3 写好后回填）、T4 |
| 并行 | 与 P0-T2 同时做，**最后统一提交** |

---

## P0-T2 · 同步 `css/style.css`（DEV，10 分钟）

| 项 | 内容 |
| --- | --- |
| 根因 | `style.css` 缺 20 行 `.snap-id-*` / `.snap-detail-id*` 规则；快照 id 行没有样式会挤成一坨灰字 |
| 步骤 | 1) 备份 `css/style.css` → `备份/style.css.bak`<br>2) `Copy-Item -Force "<源>\css\style.css" css\style.css`<br>3) MD5 校验<br>4) `node --no-warnings test-ui-shell.cjs`（含 CSS 静态断言） |
| 验收 | MD5 相等；`.snap-id-copy:hover`、`.snap-detail-id-lbl` 各命中 1 次 |
| 测试 | T1（A 段静态断言）、T4 |
| 并行 | 与 P0-T1 并行 |

---

## P0-T3 · 行尾口径落 `.gitattributes`（MASTER，15 分钟）

| 项 | 内容 |
| --- | --- |
| 根因 | 【事实】本仓这棵树索引是 LF、上游是 CRLF；`core.autocrlf` 一变，下次同步又漂（R1） |
| 步骤 | 1) 若取方案 A：确认两个 `.gitignore` 也换成上游字节（`Copy-Item -Force` × 2）<br>2) 在 `.gitattributes` 追加一行：`js/ui.js text eol=crlf` + `css/style.css text eol=crlf` + `*.gitignore text eol=crlf`（**只列这 4 个文件，不做 `*` 全仓通配**，避免影响 shader 相关断言）<br>3) `git add .gitattributes && git ls-files --eol js/ui.js css/style.css` |
| 验收 | `git ls-files --eol` 显示这 4 个文件 **`eol=crlf` 一致**；`test-docs-consistency.cjs` 仍 47/47 |
| 测试 | T3、T7 |
| 并行 | 需在 P0-T1/T2 之后（要重算哈希） |

---

## P0-T4 · 独有资产清点（DEV，10 分钟）

| 项 | 内容 |
| --- | --- |
| 根因 | 【事实】本仓 `svg/` 16 个 vs 上游 8 个；`server/data.bak-20261209/` 未跟踪且**无仓内备份**（R2/R8） |
| 步骤 | 1) `(Get-ChildItem svg\*.svg).Count` → 必须 **16**<br>2) `Get-ChildItem server\data.bak-20261209 -Recurse -File | Measure-Object` 记录<br>3) 把 `server\data.bak-20261209\` 复制一份到**桌面仓外目录**（用户确认后才做，涉及真实数据） |
| 验收 | svg=16；`data.bak` 文件数不变；仓外副本存在 |
| 测试 | 无（人工核对） |
| 并行 | 与 P0-T1/T2 并行 |

---

## P0-T5 · M1 门禁复核（MASTER，10 分钟）

| 项 | 内容 |
| --- | --- |
| 做什么 | 过门 |
| 步骤 | 对照 `roles.md` §3 的 M1 清单逐条打钩；失败项开单回 DEV |
| 验收 | M1 全绿 → 进入 P1 |
| 测试 | T3/T4/T5/T6 |
| 并行 | 串行，必须在 P0-T1~T4 之后 |

---

## 下一批（P1，等待 M1 通过后开单）

| 卡 | 标题 | Owner | 预估 |
| --- | --- | --- | --- |
| P1-T1 | 7 条渲染失败文案（`render-badge.js`） | DEV | 20m |
| P1-T2 | `stage/hint` + 最近失败记忆（`server.js`） | DEV | 40m |
| P1-T3 | 新增闸门 `test-snapshot-id-copy.cjs`（≥18 断言） | QA | 2h |
| P1-T4 | 新增闸门 `test-render-copy.cjs`（8 断言） | QA | 1h |
| P1-T5 | README「渲染服务排障」节 | MASTER | 30m |
| P1-T6 | M2 门禁复核 | MASTER | 10m |
