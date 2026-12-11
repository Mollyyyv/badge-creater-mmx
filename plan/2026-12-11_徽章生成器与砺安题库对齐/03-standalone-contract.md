# 分册 03 · 独立系统：契约、自检与文档

> 归属：**DEV（脚本）+ MASTER（文档）+ QA（审计）**
> 本分册只补总册细节；「独立」的验收判据以 `00-master.md` §1.3 S5 与 §4.4 为准。

---

## 1. 「独立」到底指什么（三层，缺一不可）

| 层 | 定义 | 当前本仓状态（【事实】实测） |
| --- | --- | --- |
| L1 运行独立 | 起一个 `node server/server.js` 就能用，不需要题库后端 | ✅ 已具备：`PORT` 默认 8080，`HOST` 默认 `127.0.0.1`；`BADGE_RENDER_TOKEN` 未配置只告警不阻断 |
| L2 数据独立 | 数据全落本仓 `server/data/`（或 `WB_DATA_DIR`），不与题库共享库/账号 | ✅ 已具备：`server/ai/db/*` 自带 SQLite 迁移；`main.js` 首启建默认项目 |
| L3 离线可降级 | 服务端不可达时不白屏，快照可读、可复制 id | ✅ 已具备：`db-client.init` 永不 reject；`history-store.isOffline()` + `cachedSnapshots()`；`main.js:1066` 离线走缓存 |

**结论**：本仓**已经是**独立系统，缺的是**证明**与**文档承诺**，以及两个小尾巴：

| 尾巴 | 现状 | 处理 |
| --- | --- | --- |
| 顶栏「‹ 返回砺安平台」按钮 | 点了只 toast「砺安平台入口（独立子系统演示环境）」 | 总册 Q2：默认**不改**；若要改，改成 `这是独立版生成器，没有平台入口` 并把按钮 title 一起改 |
| 标题「徽章渲染工作台 · 砺安」 | 品牌文案 | 同上，不改（改了会与上游 README/文档截图不一致） |

**明确不做**：不删 `/api/render/*`、不删 `BADGE_RENDER_TOKEN`、不删「返回」按钮——「接口保留、可选接入」本身就是目标（总册 G4）。

---

## 2. 契约：独立运行的最小条件

| 条件 | 必需 | 缺省行为 |
| --- | --- | --- |
| Node ≥ 22.5 | 是 | `server/package.json` `engines`（实测本机 **v24.12.0**） |
| `server/node_modules`（vtracer / jpeg-js / pngjs） | 是（已在仓内） | 首次运行由 README 的 `npm install` 步骤补齐 |
| `server/.env` | **否** | 全部走默认：`AI_PROVIDER=mock`、`AI_DAILY_LIMIT=10`、`PORT=8080`、`HOST=127.0.0.1` |
| Microsoft Edge | **否**（只影响 `/api/render/badge`） | health 的 `edge=false`；渲染调用返回 503 + 新文案 |
| 砺安题库后端 | **否** | 前端不调它；渲染接口只被它**可选**调用 |
| 网络 | **否**（AI 文生图除外） | 本地绘制、快照、复制 id 全离线可用 |

> **注意**：`server/.env` 当前**存在于本机**（`AI_PROVIDER=mock`，`PORT=8080`），但已被 `server/.gitignore` 忽略。自检必须**不依赖**它：临时改名跑一次通过，才算 L1 达标。

---

## 3. 自检脚本 `scripts/standalone-check.ps1`

### 3.1 契约

```
用法: powershell -ExecutionPolicy Bypass -File scripts/standalone-check.ps1 [-Port 18080]
退出码: 0 = 全部通过；1 = 任一项失败（打印失败项）
输出: 每条一行 "OK / FAIL - <检查名> - <证据>"
```

### 3.2 检查项（8 条，逐条可判）

| # | 检查 | 做法 | 通过判据 |
| --- | --- | --- | --- |
| C1 | 无 `.env` 也能起 | `Rename-Item server\.env server\.env.checkbak`（若存在）→ 后台起服务 | 5s 内端口可连；**finally 里必须改回**（改名失败 → 直接 FAIL，不许带着改名跑） |
| C2 | 数据库自检 | `GET /api/db/health` | HTTP 200 且 `ok -ne $false` |
| C3 | 渲染服务自检 | `GET /api/render/health` | HTTP 200 且字段 `ok/edge/edgePath` 齐全 |
| C4 | 首页可加载 | `GET /index.html` 与 `GET /js/main.js` | 均 200；`main.js` 长度 > 200KB |
| C5 | 出站审计（无题库端口） | 起服务前后 `netstat -ano` 差集 + `Get-NetTCPConnection -OwningProcess <pid>` | **无** `127.0.0.1:8000` / `:9000` 的**主动出站**（LISTEN 自己的 8080 除外） |
| C6 | 前端静态审计 | `Select-String js\ -Pattern 'api/(badge|achievement|login|token)'` 与题库域名 | **0 命中** |
| C7 | 接口保留 | 用**错误 token** 打 `POST /api/render/badge`（若配置了 token）或打非法 id | 有响应（400/401/503），**不是 404**——证明路由还在 |
| C8 | 收尾 | 杀进程、改回 `.env`、删临时日志 | 端口释放；`.env` 存在（若原存在） |

### 3.3 实现要点

- **不要 `Start-Process -RedirectStandardOutput` 到 `$env:TEMP` 之后忘了读**：失败时打印最后 20 行。
- 起服务一律 `node --no-warnings server.js`（与 `server/package.json` 的 `start` 一致）。
- 端口冲突 → 直接 FAIL 并提示换 `-Port`，**不要**偷偷 kill 别人的进程。
- `Rename-Item` 必须包在 `try/finally` 里，`finally` 里判断 `.checkbak` 是否存在再改回（幂等）。
- 脚本本身不许引入任何 npm 包。

### 3.4 退出码与阶段门

M3 阶段门要求 `退出码 0` 且输出 **8 行 OK**。

---

## 4. 文档（README 两节，逐条要点）

### 4.1 `### 独立运行（不接砺安题库）` —— 插在 README 的「快速开始」之后

必须包含（静态断言会查关键词）：

1. **一句定位**：本目录是**独立版徽章渲染工作台**，不依赖砺安题库，可单机使用。
2. **启动**：`cd server && npm install && node --no-warnings server.js` → `http://127.0.0.1:8080/index.html`。
3. **最小配置**：`server/.env` 可缺省；需要 AI 文生图才配 key（`AI_PROVIDER=mock` 为离线演示）。
4. **数据在哪**：`server/data/`（或 `WB_DATA_DIR`）；**强调**：本目录是唯一数据根，拷走即可迁移。
5. **接口保留说明**：`/api/render/badge` 与 `/api/render/health` 为**可选**对接口，不配置 `BADGE_RENDER_TOKEN` 时处于开放模式（仅监听 `127.0.0.1` 时安全）。
6. **离线行为**：服务不可达 → 顶栏「离线·本地暂存」，快照面板只读缓存，**快照 id 仍可复制**。

### 4.2 `### 渲染服务排障（2026-12-11）` —— 插在「后端与数据目录」之后

必须包含 **4 步动作**（关键词：`/api/render/health`、`edge`、`stderr`、`BADGE_RENDER_TOKEN`）：

| 步 | 动作 | 判断 |
| --- | --- | --- |
| 1 | `GET /api/render/health` | `edge=false` → 装 Edge / 解除安全软件拦截 |
| 2 | 看生成器进程 stderr 的一行 JSON（含 `stage` / `errorCode` / `traceId`） | `stage=spawn` → 进程权限；`boot` → 工作区读权限；`applySnapshot` → 快照 id 不在库 |
| 3 | `stage=boot` 或 `export` 时，确认生成器进程**能读**工作区目录（本仓常以服务身份运行） | — |
| 4 | 调用方带了 Bearer 头？`BADGE_RENDER_TOKEN` 两侧是否一致 | 401 → 不一致 |

并附**【事实】**提醒：渲染端是**无头 Edge（SwiftShader 软件渲染）**，与浏览器 WebGL 无关；浏览器里能看到画面，不代表服务端能渲染。

---

## 5. 验收

| 类型 | 判据 |
| --- | --- |
| 脚本 | `standalone-check.ps1` 退出码 0，8 行 OK |
| 文档 | 两节关键词齐全；`test-docs-consistency.cjs` 仍 47/47；`test-readme-consistency.cjs` 失败数 ≤ 9（或修完 0，见总册 Q4） |
| 手工 | 总册 §6.4 第 6 步（离线复制 id）+ §10 第 7–8 步 |

---

## 6. 风险

| 编号 | 风险 | 处理 |
| --- | --- | --- |
| R6 | 有人把「独立」理解成「切断接口」 | 本文 §1 末段「明确不做」写死；评审时口述一次 |
| 新增 | `.env` 改名脚本中途崩溃 → 本机配置「消失」 | `try/finally` + 启动时先检查 `.checkbak` 存在并恢复；脚本首行打印备份路径 |
| 新增 | 出站审计误报（浏览器自己打到 8000） | 只审计**服务进程 pid** 的连接，不审计全机 |

---

## 7. 变更记录

| 版本 | 日期 | 变更 | 作者 |
| --- | --- | --- | --- |
| v1.0 | 2026-12-11 | 首版：三层定义、6 项最小条件、8 条自检、两节文档要点 | MASTER/DEV |
