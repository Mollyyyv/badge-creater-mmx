# 分册 02 · 服务端：渲染失败文案 + 接口契约

> 归属：**DEV（实施）+ QA（测试）** ｜ 对应上游意图：`li_an-question_bank` 提交 `e389903`（2026-12-10 21:10）
> 本分册只补总册细节；接口字段语义以 `00-master.md` §3.3 为准。

---

## 1. 为什么落点不是「照抄上游那个文件」

【事实】上游 `e389903` 只改了 1 个文件：`src/views/admin/pc/AdminBadgeDesigner.vue` 的 4 行（题库管理端页面）。本仓**没有这个文件**（全仓 grep `AdminBadgeDesigner` 0 命中）——本仓是生成器本体，题库那是它的调用方。

上游那段文案的**语义**（逐字摘录）是：

> 快照渲染失败 = **生成器服务端无头渲染不可用（生成器进程权限 / Edge 无头环境）**，与快照 id、**浏览器 WebGL 无关**。请改用「导入图片」发布，或检查生成器进程 / Edge 无头环境后重试。

在本仓，这个语义唯一的宿主是**渲染链路的错误源**：`server/render/render-badge.js` 的 message + `server/server.js` 的失败响应。因此：

| 上游动作 | 本仓等价动作 |
| --- | --- |
| 把「WebGL 问题」改成「生成器进程 / Edge 无头环境」 | 把 7 条内部术语 message 改成「哪一环坏了 + 查哪里」 |
| 加一句「与快照 id 无关」 | 在 `BADGE_ASSET_MISSING` / `applySnapshot` 的 message 里点明「快照 id 是否存在」 |
| 给管理员一句可操作的替代路径 | 在 README 排障节给出 4 步可操作动作（本仓没有「导入图片」按钮，改为 health + stderr + Edge + token） |
| （上游无）把「归类码」透给前端 | **本仓补**：`detail.stage` + `detail.hint`，让调用方不读代码也能分类 |

---

## 2. 契约（冻结）

### 2.1 错误对象

```ts
interface RenderError extends Error {
  code: 'BADGE_SPEC_INVALID' | 'BADGE_ASSET_MISSING' | 'BADGE_RESOURCE_EXHAUSTED' | 'BADGE_RENDER_FAILED';
  stage?: 'validate' | 'spawn' | 'boot' | 'export' | 'applySnapshot' | 'render';
  message: string;   // 面向人：要能回答「哪一环坏了 / 该查什么」
}
```

**【决策】`code` 与 `stage` 的取值集合不得增删改**（题库侧按 `code` 做 HTTP 映射：`server.js` `RENDER_CODE_TO_HTTP`）。本分册只改 `message`。

### 2.2 失败响应（`POST /api/render/badge`）

```jsonc
{ "code": "<RenderError.code>", "msg": "<RenderError.message>",
  "detail": { "traceId": "<string>", "stage": "<stage|'unknown'>", "hint": "<排障动作>" } }
```

| 约束 | 校验失败处理 |
| --- | --- |
| `msg` 必须是**中文、面向人**、且**不得含堆栈或密钥** | 只透出 `err.message`；不 `String(err.stack)` |
| `detail` **只加不减**：`traceId` 必须保留 | 旧消费方按字段名取，加字段无感 |
| `hint` 由 `stage` 查表得出，**不由文案拼接** | 表见 §3.2；未知 stage → `hint` 取 `'unknown'` 那条 |
| 日志行 `console.error(JSON.stringify({...}))` 字段不变 | 如需加字段只追加 `hint`（同样一行 JSON） |

---

## 3. 落点（逐条）

### 3.0 完整错误清单（【事实】本仓实测，共 **12 处 `renderError(` 调用**，其中 1 处是函数定义 L44）

| 行 | code | stage | 旧 message | 本次是否改 |
| --- | --- | --- | --- | --- |
| 134 | `BADGE_SPEC_INVALID` | validate | `非法快照 id：…` | ✅ 改 |
| 143 | `BADGE_RESOURCE_EXHAUSTED` | spawn | `找不到 Edge 可执行文件（无头渲染依赖 Edge）` | ✅ 改 |
| 167 | `BADGE_RENDER_FAILED` | spawn | `未发现页面 target` | ✅ 改 |
| 189 | `BADGE_RENDER_FAILED` | boot | `应用未完成 boot` | ✅ 改 |
| 196 | `BADGE_RENDER_FAILED` | boot | `渲染器 / viewModel 未就绪` | ✅ 改 |
| 209 | `BADGE_RENDER_FAILED` | export | `导出截获钩子安装失败` | ✅ 改 |
| 233 | `BADGE_ASSET_MISSING` | applySnapshot | `快照加载失败：` + why（why 的 inner 在 218） | ✅ 改（218 inner + 233 拼接） |
| 261 | `BADGE_RENDER_FAILED` | export | `导出未产出图片（可能无图案可导出）` | ❌ 不改（已说清） |
| 276 | `BADGE_RENDER_FAILED` | export | `导出图片编码失败` | ❌ 不改（已说清） |
| 279 | `BADGE_RENDER_FAILED` | export | `导出图片为空` | ❌ 不改（已说清） |
| 287 | `BADGE_RENDER_FAILED` | render | `(err.message) \|\| String(err)`（未分类兜底） | ❌ 不改（原样透出，由 server 的 hint 兜） |

> **「7 条」= 上面 7 个 ✅。** 改完不许新增/删除任何 `renderError(` 调用点（基线 12 处 = 1 定义 + 11 调用）。

### 3.1 `server/render/render-badge.js` —— 只改 7 条 message

> 行号为【事实】本仓当前行号；每条的 `renderError(code, message, stage)` 调用形态**不变**。

| # | 行 | stage | 旧 message | 新 message（逐字） |
| --- | --- | --- | --- | --- |
| 1 | 134 | `validate` | `'非法快照 id：' + String(snapshotId)` | `'非法快照 id：' + String(snapshotId) + '（格式应为 snp_xxx_xxxxxx，与生成器渲染环境无关；请从设计工作台快照卡上的「复制」取得）'` |
| 2 | 143 | `spawn` | `'找不到 Edge 可执行文件（无头渲染依赖 Edge）'` | `'生成器服务端无法无头渲染：找不到 Microsoft Edge（请安装 Edge，并确认生成器进程有权启动它）'` |
| 3 | 167 | `spawn` | `'未发现页面 target'` | `'生成器服务端无头渲染未就绪：Edge 无头进程没有拉起页面（检查 msedge.exe 是否被安全软件拦截）'` |
| 4 | 189 | `boot` | `'应用未完成 boot'` | `'生成器页面未完成 boot：无头渲染环境没有加载出工作台（检查生成器进程是否有权限读取工作区文件）'` |
| 5 | 196 | `boot` | `'渲染器 / viewModel 未就绪'` | `'生成器页面渲染器 / viewModel 未就绪：无头渲染环境异常（与浏览器 WebGL 无关，看生成器进程 stderr）'` |
| 6 | 209 | `export` | `'导出截获钩子安装失败'` | `'生成器服务端导出链路异常：导出截获钩子安装失败（看生成器进程 stderr 定位页面脚本）'` |
| 7 | 218 | `applySnapshot`（经 233 拼装） | `'Badge.historyStore / Badge.restoreProjectDoc 不可用'` → 最终 `'快照加载失败：' + why` | inner 改为 `'生成器页面脚本未加载（historyStore / restoreProjectDoc 不可用）'`；233 处最终串改为 `'快照应用失败：' + why + '（请确认快照 id 存在且属于当前工作区）'` |

补充说明：

- 第 1 条（`BADGE_SPEC_INVALID`）是**唯一**需要说「与快照 id 有关」的地方——上游文案强调的是「快照渲染失败**不是** id 问题」，而本仓这条恰好**就是** id 问题，必须点明，否则运维会去查环境。
- 第 4/5 条严格按「无头渲染环境 vs 浏览器 WebGL」措辞，这是上游那句「与浏览器 WebGL 无关」的落地。
- 232 行的 `why` 兜底串 `'快照应用失败'` 保留（它是「没有更具体原因」时的兜底），第 7 条挂在 233 的拼接里。

### 3.2 `server/server.js` —— catch 分支 + 可选 health 字段

**catch 分支（当前 L1527–1537）**：

| 步 | 现状 | 改为 |
| --- | --- | --- |
| 取 code/stage | `const code = err.code \|\| 'BADGE_RENDER_FAILED'`；`const stage = err.stage \|\| 'unknown'` | 不变 |
| HTTP 映射 | `RENDER_CODE_TO_HTTP[code] \|\| 500` | 不变 |
| 结构化日志 | `console.error(JSON.stringify({traceId, snapshotId, stage, errorCode, elapsedMs, message}))` | **追加** `hint: renderHint(stage)` |
| 响应 | `json(res, http, {code, msg, detail})`，`detail = {traceId}` | `detail = {traceId, stage, hint}` |
| 记忆最近一次失败 | — | 新模块级 `let lastRenderError = null;` → `{code, stage, at: new Date().toISOString()}`（仅在失败分支写，**不落盘**） |

**`renderHint(stage)` 查表（逐字）**：

| stage | hint |
| --- | --- |
| `validate` | `从设计工作台快照卡点「复制」重新取得快照 id，再试一次` |
| `spawn` | `确认本机已装 Microsoft Edge，且生成器进程有权启动 msedge.exe（安全软件可能拦截）` |
| `boot` | `确认生成器进程对工作区目录有读取权限，并查看生成器进程 stderr 里的 boot 失败原因` |
| `export` | `查看生成器进程 stderr；必要时把 size 降到 1024 重试` |
| `applySnapshot` | `确认该快照 id 存在于当前工作区（GET /api/snapshots 内能查到）` |
| `render` | `查看生成器进程 stderr 里的完整错误` |
| `unknown` | `先看 GET /api/render/health 的 edge 字段，再看生成器进程 stderr` |

**health 字段（【建议】，对应总册 §11 Q3，默认不加）**：若拍板要加，只追加 3 个键，不动既有键：

```jsonc
{ "ok": true, "node": "...", "edge": true, "edgePath": "...", "freeDiskBytes": 0, "freeMemBytes": 0,
  "renderToken": "open" /* or "required" */,
  "lastErrorCode": "BADGE_RESOURCE_EXHAUSTED" /* or null */,
  "lastErrorAt": "2026-12-11T12:00:00.000Z" /* or null */ }
```

---

## 4. 向后兼容

| 消费方 | 影响 | 说明 |
| --- | --- | --- |
| 砺安题库 `BADGE_RENDER_URL`（其侧默认 **9000**） | **无** | 只用到 `code`/`msg`/`data.*`；`code` 与 HTTP 映射不变 |
| 题库侧代理层（`backend`）自产的错误码 | **无** | 题库另有 `BADGE_UPSTREAM_FAILED`(502) / `BADGE_NOT_FOUND`(404) 两个**它自己**产生的码，本仓从不返回（【事实】本仓 `server.js` 只返回 3 个映射 + `UNAUTHORIZED`） |
| 本仓前端 | **无** | 前端不调 `/api/render/*`（【事实】`js/` grep `api/render` 0 命中） |
| 运维脚本 | **无** | health 既有字段全在 |
| 快照 id 正则 | **无** | `SNAPSHOT_ID_RE` 未动 |

### 4.1 【事实】接入侧当前状态（影响「报错文案改善」的实际收益）

读上游 `docs/ops/徽章生成器接入_使用与运维手册_v1.md`（v1, 2026-12-09，`b21dcd6` 版）与 `docs/superpowers/specs/徽章设计工作台工作区内自托管_总体解决方案_v1.md`（2026-12-10）得：

1. **无头渲染（方式 A）在其接入时实测就是坏的**：上游原文「方式 A 渲染：无头 Edge 崩溃（`未发现页面 target`），与设计工作台 UI 无关」「Edge 无头在本机崩溃，属独立环境问题」，并把「修复方式 A 无头渲染出图」列为**非目标**。
2. 生产替代路径是**方式 B：导入图片**（管理端切「图片来源 → 导入图片」上传 PNG）。
3. 上游「默认 9000」指的是**它的启动脚本**（`scripts/start_badge_generator.ps1 -Port 9000` → `PORT=9000`）与其 `BADGE_RENDER_URL` 默认值；本仓 `server.js` 的 `PORT` 缺省仍是 **8080**（【事实】`server.js:48`）。

**对本方案的结论**：
- 这两件事都**不改变**本方案（本仓源码仍是权威、接口仍保留），但**必须写进 README 排障节**：`未发现页面 target` 这类失败在两边的历史里**都出现过**，所以新文案要能直接指向「Edge 无头进程没起来」而不是「WebGL / 快照 id」——这正是本次文案改善的价值，且**可交叉验证**。
- README 独立运行节需提示：若与题库同机运行，注意 **8080（本仓默认） vs 9000（题库启动脚本默认）** 两套端口口径，二选一并三处同步（`PORT` / 题库 `BADGE_RENDER_URL` / 题库 `VITE_BADGE_WORKBENCH_URL`）。

---

## 5. 验收

### 5.1 自动化闸门 `test-render-copy.cjs`（新增，8 断言）

> 跑法：`node --no-warnings test-render-copy.cjs`。**不启动真实 Edge、不发网络请求**（本机虽已装 Edge，但闸门要能在无 Edge 机器上绿）。

| # | 断言 | 判据 |
| --- | --- | --- |
| 1 | `render-badge.js` 源码含 7 条新文案的关键词 | 分别命中「Microsoft Edge」「无头进程」「boot」「WebGL」「导出截获钩子」「页面脚本未加载」「快照应用失败」；且**旧文案全部消失**（「找不到 Edge 可执行文件」「未发现页面 target」「应用未完成 boot」「渲染器 / viewModel 未就绪」「导出截获钩子安装失败」「Badge.historyStore / Badge.restoreProjectDoc 不可用」0 命中） |
| 2 | 7 条以外无新增/删除 `renderError(` 调用点 | 全文 `renderError(` 出现次数 **= 12**（基线 12 = 1 定义 + 11 调用，见 §3.0） |
| 3 | `code` 字面量集合未变 | 源码里出现的 `'BADGE_*'` 去重后仍为 4 种 |
| 4 | `server.js` 含 `renderHint` 函数与 7 个 stage 键 | 7 个键各出现 ≥1 次 |
| 5 | `server.js` 的失败响应含 `stage` 与 `hint` | 源码含 `detail = { traceId, stage, hint }` 等价结构 |
| 6 | `RENDER_CODE_TO_HTTP` 映射未变 | 恰好 3 条：400/422/503 |
| 7 | `BADGE_RENDER_TOKEN` 未配置时**不阻断** | 源码仍保留 `if (!RENDER_TOKEN) { console.warn(...) }` 且**无**早退 `return` |
| 8 | 无新增依赖 | `server/package.json` 的 `dependencies` 键集 = `{@visioncortex/vtracer, jpeg-js, pngjs}` |

> **判据补充（负向断言）**：T2 必须断言 **`detail` 不含 `snapshotId`**——渲染接口在 Bearer 鉴权后的响应体里回传快照 id 属于不必要的暴露（上游从未回传），本仓也不加。

### 5.2 端到端（手工，总册 §10 第 8–9 步）

```powershell
# 1) 服务起来
cd C:\Users\mumuxi\Desktop\徽章生成器-伪3D\server; node --no-warnings server.js
# 2) 非法 id → 400 + 建议文案 + stage=validate
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8080/api/render/badge `
  -ContentType 'application/json' -Body '{"snapshotId":"bad","size":512}'
# 期望：code=BADGE_SPEC_INVALID；msg 含「快照 id」；detail.stage='validate'；detail.hint 含「复制」
```

Edge 缺失演练（可选、**需人确认**）：临时把 `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe` 改名 **不推荐**；改为断言源码分支即可（断言 #1/#7）。

---

## 6. 风险与坑

1. **改文案时手滑改到 `code`**：R3（总册 §8）。提交前 `git diff -- server/render/render-badge.js` 必须**只有**含中文的字符串行变化。
2. **中文串断行**：新文案较长，注意保持单行字符串，不要无意引入换行符，否则 `test-render-copy.cjs` 的包含断言仍会过、但日志里会出现多行 JSON 被拆开（影响「一行结构化 JSON」的约定）。
3. **不要给 message 加正则敏感字符**（如 `$&`）——没有用到替换，但保持纯中文最稳。
4. **health 的 `lastErrorCode` 必须只在失败分支写**，否则成功渲染后仍显示旧错误，误导排障（若拍板要加时）。
5. **本仓没有 WebGL 兜底路径**：渲染端是 SwiftShader 软件渲染（`render-badge.js` 头部注释），所以「浏览器 WebGL」这条误导在本仓尤其要避免——这是文案改动的核心价值。

---

## 7. 变更记录

| 版本 | 日期 | 变更 | 作者 |
| --- | --- | --- | --- |
| v1.0 | 2026-12-11 | 首版：7 条新文案、hint 查表、8 条闸门、兼容表 | DEV |
