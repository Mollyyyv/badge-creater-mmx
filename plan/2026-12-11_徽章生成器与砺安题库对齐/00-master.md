# 徽章生成器与砺安题库对齐方案 · 总册（00-master）

> 版本 v1.0 · 2026-12-11 · Owner：主控
> 本文是**唯一真源**。分册只能补充细节，不得更改本文的字段语义与决策；冲突以本文为准。
> 标签含义：**【事实】** 已由源码/实测证实 ｜ **【决策】** 已锁定，实现方不得自行变更 ｜ **【建议】** 可评审推翻 ｜ **【待确认】** 未拍板，集中见 §11。

---

## 0. 一页结论

**现状本质**：【事实】两边不是「同一代码的两个分支」，而是**同一产物在不同线上各自前进**——`liantiku/badge-generator/` 的工作区内容 ≈ 本仓提交 `e7b9417`（2026-12-09 22:12）**逐字节相同**；12-10 只有两个提交，其中**只有 `b5a5a37` 落在 `badge-generator/` 里**（70 行，`js/ui.js` + `css/style.css`）；另一个 `e389903` 改的是题库自己的 `src/views/admin/pc/AdminBadgeDesigner.vue`，**不在本仓范围内**。全部代码差异经 `--ignore-all-space` 过滤后，仅剩这 70 行 + 行尾（CRLF/LF）与 BOM。

**目标**：【决策 G1~G5，§1】①把「快照 id 显示 + 一键复制」原样搬进本仓；②把上游那次「改善报错文案」落在本仓**唯一的宿主**上（`server/server.js` 渲染失败响应 + `README` 排障节 + 新测试）；③把「独立系统」从口头承诺变成**可测的契约**（不连题库、不依赖题库、但接口保留）；④新增本仓闸门测试；⑤保住本仓独有的东西（6 个实验样本 svg、`server/data.bak-20261209/`）。

**落地顺序**：P0 同步（0.5 人日）+ P1 报错文案与测试（0.5 人日）+ P2 独立化契约与文档（1 人日）+ P3 收尾（0.5 人日），**合计 2.5 人日，1 名工程师，2 个工作日**。

**最需要拍板的 1 件事**：本仓的构建产物文件全是 **LF**，上游是 **CRLF**（`git ls-files --eol` 实测：`i/lf w/crlf`）。逐字节同步会造出 30 个纯换行噪音 diff，并且下次 `git config core.autocrlf` 一变又会漂。§3.4 给了三种处理法，**默认取「字节级同步（CRLF）+ 在 `.gitattributes` 标记本仓这棵树为 LF 归一」需要拍板**——这是唯一影响「功能一致」判据口径的地方（§1 的 G1 判定见 §6 T3）。

---

## 1. 目标 / 非目标 / 成功标准

### 1.1 目标

| 编号 | 一句话 | 用户可见结果 |
| --- | --- | --- |
| G1 | 本仓 `js/ui.js` + `css/style.css` 与上游含「快照 id 显示 + 一键复制」的版本功能一致 | 快照卡片上能看到 `snp_xxx` 并点「复制」；详情面板能看到完整 id 并点「复制 id」；点完有 toast「已复制快照 id：snp_xxx」 |
| G2 | 本仓渲染失败时的报错把排查方向指向「生成器进程 / Edge 无头环境」，不再含糊 | 调 `POST /api/render/badge` 失败时，`msg` 明确写「生成器服务 / Edge 无头环境」，日志一行 JSON 带 `stage`；README 排障节给出对应动作 |
| G3 | 本仓是**独立系统**：不连题库、不依赖题库、无题库也能完整使用 | 断网、无题库、无 `.env` 也能启动并在浏览器里画徽章、存快照、复制 id |
| G4 | 渲染接口**保留**且不因独立化而变松也不变紧 | `/api/render/badge`、`/api/render/health` 行为和未接题库前一致；不配置 `BADGE_RENDER_TOKEN` 时仍按上游语义处于「开放模式 + 告警」 |
| G5 | 上游语义没覆盖到的副作用被显式处理，不回吐 | 本仓独有的 6 个样本 svg、`server/data.bak-*` 不被清掉；新增闸门测试不破坏原有 126 项静态契约 |

### 1.2 非目标

- **不做**：不引入题库的任何代码、schema、登录态、依赖。
- **不做**：不改 `server/render/render-badge.js`（见 §4.4 的**决策 D6**；【决策】实测两侧**去空白后逐字节相等**，`import` 全部来自 `node:*`，**零第三方依赖**，无需任何改动）。
- **不做**：不把上游 `AdminBadgeDesigner.vue` 的文案搬过来——那是题库前端，本仓没有这个页面（【事实】本仓 grep `AdminBadgeDesigner` 0 命中）。
- **不做**：不补齐上游「上游原文 / 归类码」这类**只有题库侧协议层**才产生的东西；本仓只把**自己**的失败原因（Edge 缺失、boot 失败、SDF 失败…）说清楚。
- **不做**：不重构快照虚拟滚动的行高策略，只按上游把 `SNAP_ITEM_H` 72→92。
- **不做**：不补 CRLF 以外的上游文件（`svg/`、`materials/manifest.json`、`server/ai/*` 等经去空白比对全部相等，已闭眼）。
- **不做**：不新增任何 npm 依赖。

### 1.3 成功标准（全部可测，同一套基准见 §6）

| 编号 | 标准 | 判据（数字） |
| --- | --- | --- |
| S1 | 快照 id 功能在 | 新增闸门 `test-snapshot-id-copy.cjs` **全绿**（断言项 ≥ 18 条，0 失败） |
| S2 | 快照 id 功能真能用 | vm 行为用例：Clipboard 成功 → toast 含「已复制」1 次；Clipboard 缺 → `execCommand('copy')` 被调用 1 次且 textarea 被移除；两者都失败 → toast 含「复制失败」1 次 |
| S3 | 虚拟滚动仍对齐 | `Badge.ui.snapVirtualWindow(rows,0,420)` 对 60 张卡返回的 `total` = **60×92 + 组头高度之和** |
| S4 | 报错文案改善 | `POST /api/render/badge` 传非法 `snapshotId` → HTTP **400**、`code=BADGE_SPEC_INVALID`、`msg` 含「快照 id」与「生成器」；无 Edge 环境下启动 → `GET /api/render/health` 的 `edge=false`，且 README 排障节含 3 条动作 |
| S5 | 独立系统可用 | 服务端以 **不设置任何 `liantiku/题库/*` 环境变量** 的方式启动后：`GET /api/db/health` 200 且 `ok=true`；页面 `boot=ready`；**服务进程内 `require.cache` / 事件日志里 0 条出站到题库端口（8000）的请求**；前端代码 grep `/api/(badge|achievement)` 0 命中 |
| S6 | 零回退 | 变更后跑 §6.1 的 13 个闸门测试，**失败数 ≤ 变更前基线**；基线已实测：`test-readme-consistency.cjs` **45 通过 / 9 失败**（见 §6.3，**变更前就红**，本方案不得让它变红更多） |

---

## 2. 总体架构

### 2.1 本仓在哪儿

```
┌──────────────────────────────────────────────────────────────┐
│ 浏览器  http://127.0.0.1:8080/index.html                     │
│   index.html  ──> js/main.js ─┬─ js/renderer.js (PixiJS/WebGL)│
│                               ├─ js/ui.js  ◀── 本次改这一半   │
│                               ├─ js/history-store.js          │
│                               └─ js/db-client.js ──HTTP──┐    │
└──────────────────────────────────────────────────────────┼────┘
                                                           │ 同源
┌──────────────────────────────────────────────────────────▼────┐
│ node server/server.js  (CommonJS, 无框架, PORT 默认 8080)      │
│   /api/db/*  /api/projects  /api/snapshots  /api/assets       │
│   /api/ai/*  /api/history/*                                   │
│   /api/render/health                     ◀── 独立系统也要有     │
│   /api/render/badge ──> import() ──> server/render/render-badge.js │
│                              (ESM, node:* only, 零依赖)        │
│                              └─ spawn msedge.exe --headless     │
│                                 ──CDP──> 同一页面                │
└────────────────────────────────────────────────────────────────┘
         ▲ 可选、单向、不反向依赖
         │ Authorization: Bearer <BADGE_RENDER_TOKEN>（未配置=开放模式）
┌────────┴───────────────┐
│ 砺安题库 backend (8000) │  ← 只在「接入」时存在；本仓**不读**它的任何东西
└────────────────────────┘
```

### 2.2 运行时数据流（一次「点复制」的完整链路）

| 步 | 谁 | 做什么 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | `history-store.listSnapshots` | `GET /api/snapshots` 拿到 `[{id:'snp_xxx', …}]` | 离线 → localStorage 缓存列表，id 仍可见 |
| 2 | `main.refreshSnapshotUi` | 调 `NS.ui.renderSnapshots(items, selectedId)` | 异常被 main 捕获，面板保持上一次内容 |
| 3 | `ui.snapCardNode` | 建 `.snap-card`，`info` 内依次 append `name`、`time`、**`.snap-id-row`**（新增） | 无 |
| 4 | 用户点 `.snap-id-copy` | `e.stopPropagation()` 阻止选中卡片（与「点卡选中」互不干扰）→ `copySnapshotId(s.id)` | — |
| 5 | `copySnapshotId` | `navigator.clipboard.writeText(text).then(done, fail)` | 无 Clipboard API → `textarea + execCommand('copy')`；再失败 → toast「复制失败」 |
| 6 | `toast` | 复用 `ui.toast`，成功 `'ok'`（3400ms）/ 失败 `'warn'` | `$('toast')` 为空时抛 TypeError —— 已在测试中显式覆盖 |

### 2.3 运行时数据流（一次「服务端渲染失败」）

| 步 | 谁 | 做什么 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 外部调用方 | `POST /api/render/badge {snapshotId, size, traceId}` | — |
| 2 | `server.js: renderBadgeRoute` | 校验 `Authorization`（`BADGE_RENDER_TOKEN` 为空则放行 + 告警） | 不匹配 → 401 `UNAUTHORIZED` |
| 3 | `render-badge.js` | 找 Edge → spawn → CDP → boot → 应用快照 → 导出 | 各阶段抛 `renderError(code, msg, stage)` |
| 4 | `server.js` catch | `code→HTTP` 映射；`console.error` 一行 JSON（不含密钥）；响应 `{code, msg, detail:{traceId}}` | **本次增强点**：`msg` 由 `err.message` 直接透出 → 文案改善落到 `render-badge.js` 的 7 条消息（§5.2） |
| 5 | 题库侧（可选） | 把 `msg` 展示给管理员 | 本仓不关心；`detail.traceId` 保留以便对日志 |

### 2.4 关键设计决策

| 编号 | 决策 | 选择 | 理由 |
| --- | --- | --- | --- |
| D1 | 复制 id 的实现来源 | **逐字照抄上游 `b5a5a37`**，不改写 | 上游已有线上使用与文案，改写会产生「两套行为」的长期漂移；本仓是**生成器的家**，未来题库侧要再合回时几乎零冲突 |
| D2 | `SNAP_ITEM_H` 72→92 | 照抄 | 【事实】新增 id 行约 20px（`font-size:10.5px` + `padding:1px 6px` + `margin-top:4px`）；不改会让虚拟滚动窗口算少行、底部露白/抖动 |
| D3 | `--accent` 用本仓值 | **保持 `#E6212A`**，不改上游的 `#2F6FED` 蓝图 | 复制按钮的 hover 底色 `rgba(47,111,237,.08)` 是上游留下的**中性蓝底**，与本仓主色无关也不冲突；改主色是另一件事，进非目标 |
| D4 | 「报错文案」落点 | 落在 **`render-badge.js` 的 message + `server.js` 的 catch**（加 `stage` 到响应 `detail`） | 上游 `e389903` 改的是题库 UI；本仓没有那层，但**同样的错误信息源**在本仓。把 `stage` 也回给调用方，等于把「归类码」的能力留在本仓，未来题库要还原那段提示可以直接用 |
| D5 | 独立系统判据 | 以 **S5**（无环境变量启动 + 0 出站 + 前端 0 命中题库路由）为交付契约 | 「独立」不能靠口号；本仓 `main.js:1060` 本来就有离线降级、`history-store` 有 `isOffline()`/`cachedSnapshots()`，条件已经具备，只需**证明它** |
| D6 | 不动 `render-badge.js` 的**依赖面** | 只改 message 字符串，不动 import/spawn/协议 | 【事实】去空白后与上游逐字节相等，`import` 全为 `node:*`；新增依赖会破坏「零第三方、单机可跑」这个最重要的独立性属性 |
| D7 | 测试策略 | 新增 1 个闸门 `test-snapshot-id-copy.cjs`（vm 行为 + 静态契约），不新增浏览器依赖 | 【事实】本仓 `test-*.cjs` 全部**无 playwright 依赖**（grep 0 命中），跑法统一 `node --no-warnings test-xxx.cjs`；引入 playwright 会新增环境要求 |
| D8 | 上游独有样本次处理 | 保留本仓 6 个 `.svg` 样本，不随同步删除 | 【事实】`ONLY-DST` 6 个 svg 是本仓排障用样本（`约束前置失败样例` 等）；它们是 `svg/` 目录内容，不属于代码 |
| D9 | 换行与 BOM | 见 §3.4，**默认字节级同步（CRLF）+ `.gitattributes` 归一**，需拍板 | 【事实】本仓 `git ls-files --eol` 显示 `i/lf w/crlf`；上游这棵树是 `i/crlf`。口径不统一，每次同步都会产生 30 个噪音 diff |

---

## 3. 数据契约（唯一真源）

### 3.1 契约 A：快照对象（前端 `SnapItem`）

> 来源：`js/history-store.js` → `listSnapshots()` → `GET /api/snapshots`；消费：`ui.renderSnapshots` / `ui.renderSnapshotDetail` / **新增** `copySnapshotId`。

```ts
/** 快照卡片与详情只读使用；本方案不新增字段，只新增「读取 id 并展示」 */
interface SnapItem {
  id: string;                 // 形如 "snp_mxhknab9_08"，唯一，即复制到剪贴板的值
  name?: string;              // 缺省展示「未命名快照」
  kind?: 'manual' | 'autosave' | 'checkpoint';   // manual 默认
  createdAt?: string;         // ISO8601；缺省时 fmtSnapTime 返回「—」
  time?: string;              // 预格式化时间（优先于 createdAt）
  pinned?: boolean;
  thumbUri?: string | null;   // 缩略图 url 或 dataURL
  thumb?: string | null;
  summary?: { patternCount?: number; textCount?: number; boxCount?: number; sizeBytes?: number };
  tags?: string[];
  doc?: object | null;        // 详情面板参数对比用；懒加载时可能为 null
  params?: object | null;
}
```

**约束表**

| 字段 | 约束 | 校验失败处理 |
| --- | --- | --- |
| `id` | 非空字符串；能出现在 DOM 文本与剪贴板 | `copySnapshotId` 收到空值时 **toast('快照 id 为空','warn') 并 return**，不抛错、不写剪贴板 |
| `id` 的 DOM 承载 | 卡片 `code.snap-id` 单行省略；详情 `code.snap-id` 可伸缩省略；**两者 `title` 均为完整 id** | 过长 → CSS `text-overflow: ellipsis`（不截断数据，只截显示） |
| `name` | 可空 | 显示「未命名快照」 |
| `doc/params` | 可空 | 详情面板显示「快照详情尚未加载（id：…）」 |

**卡片 DOM 契约（新增部分）**

```
div.snap-card[data-snap-id]
├── (img|div).snap-thumb
├── div.snap-info
│   ├── div.snap-name
│   ├── div.snap-time
│   ├── div.snap-id-row          ← 新增
│   │   ├── code.snap-id         textContent = s.id ; title = s.id
│   │   └── button.snap-id-copy  type=button, textContent '复制', title '复制快照 id（用于绑定成就）'
│   └── div.snap-summary         （原有，条件渲染）
└── div.snap-ops
```

**详情 DOM 契约（新增部分，紧跟 `.snap-detail-meta` 之后、参数表之前）**

```
div.snap-detail
├── div.snap-detail-title
├── div.snap-detail-meta
├── div.snap-detail-id           ← 新增
│   ├── span.snap-detail-id-lbl   '快照 id'
│   ├── code.snap-id              textContent = snapshot.id || '?'
│   └── button.snap-id-copy       type=button, textContent '复制 id', title '复制快照 id（用于绑定成就）'
└── div.snap-param …             （原有）
```

### 3.2 契约 B：复制行为（`copySnapshotId`）

```ts
/** 仅 ui.js 内部函数，不导出到 NS.ui（保持上游命名空间不变） */
function copySnapshotId(id: unknown): void
```

| 入参/路径 | 行为 | 文案（逐字，不得改） |
| --- | --- | --- |
| `id` 为空 / `null` / `undefined` / `''` | 直接返回 | `快照 id 为空`（warn） |
| `navigator.clipboard.writeText` 存在且 resolve | 写剪贴板 | `已复制快照 id：<id>`（ok） |
| `navigator.clipboard.writeText` reject | 走兜底 | 见下行 |
| 无 Clipboard API 或上方 reject | 临时 `textarea`（`position:fixed;opacity:0`）→ `execCommand('copy')` → 移除 | 成功 `已复制快照 id：<id>`（ok）；失败 `复制失败：请手动选中 id 复制`（warn） |
| `execCommand` 抛异常 | catch | `复制失败：请手动选中 id 复制`（warn） |

**不变量（测试直接断言）**
1. 任何路径下 `document.body` 上**不残留** `textarea`（成功/失败/抛异常都要 `removeChild`）。
2. 任何路径下**恰好一次** toast。
3. 复制按钮的 click 必须 `e.stopPropagation()`（点复制 ≠ 选中卡）。
4. 不新增 `NS.ui` 导出键。

### 3.3 契约 C：渲染接口（**保持不变**，仅新增响应字段）

> 消费方是**可选的**砺安题库；独立使用时无人调用也要能 200。

**`GET /api/render/health`**（不变）

```jsonc
{ "ok": true, "node": "v24.12.0", "edge": true,
  "edgePath": "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "freeDiskBytes": 123456789, "freeMemBytes": 123456789 }
```

**【建议新增】** 为独立排障加上 3 个字段（**加字段不改既有字段，调用方无感**）：
`renderToken`（`"open" | "required"`）、`lastErrorCode`（string|null）、`lastErrorAt`（ISO8601|null）。
理由：独立系统没有题库的日志面板，运维只能靠这个接口判断「上次渲染为什么失败」。**若评审拒绝，退化为 README 排障节的 4 条命令**，不影响其余目标。

**`POST /api/render/badge`**

```jsonc
// 请求
{ "snapshotId": "snp_xxx", "size": 2048, "traceId": "任意字符串" }
// 成功（不变）
{ "code": 0, "msg": "success",
  "data": { "pngBase64": "…", "sha256": "…", "width": 2048, "height": 2048, "elapsedMs": 3100 },
  "detail": { "traceId": "…" } }
// 失败（msg 文案改善；detail 新增 stage / hint）
{ "code": "BADGE_RESOURCE_EXHAUSTED", "msg": "…",
  "detail": { "traceId": "…", "stage": "spawn", "hint": "排查动作字符串" } }
```

| 错误码 | HTTP | 归属（谁负责改文案） | `msg` 判据 |
| --- | --- | --- | --- |
| `UNAUTHORIZED` | 401 | `server.js` | 含「未授权」 |
| `BADGE_SPEC_INVALID` | 400 | `server.js` / `render-badge.js` | 含「快照 id」 |
| `BADGE_ASSET_MISSING` | 422 | `render-badge.js` | 含「快照」「不存在」二者之一 |
| `BADGE_RESOURCE_EXHAUSTED` | 503 | `render-badge.js` | 含「Edge」 |
| `BADGE_RENDER_FAILED` | 500 | `render-badge.js` | 含 `stage` 对应词（spawn/boot/export） |

### 3.4 契约 D：工作区文件同步口径（**需拍板**）

【事实】实测：
- 本仓 `git ls-files --eol js/ui.js` → `i/lf w/crlf`（**索引里 LF，工作区 CRLF**）；上游这棵树是 **CRLF**。
- CR 计数：`js/ui.js` 本仓 3439 / 上游 3488（**差 49 = 新增行数**）；`css/style.css` 1360 / 1380（**差 20**）；`.gitignore` 本仓 CR=1（仅首行 BOM 那处）/ 上游 25；`server/.gitignore` 本仓 CR=0 / 上游 9。
- 【事实】上游 Git 元数据：`badge-generator/` 在 **`0b4e1de`（解包提交）一次性写入**，此后再无代码改动；12-10 只动了 `ui.js`/`style.css`。

| 方案 | 做法 | 优点 | 代价 |
| --- | --- | --- | --- |
| **A（默认）** | 只替换 `js/ui.js`、`css/style.css` 两个文件为上游**字节**；`.gitignore`/`server/.gitignore` 2 个纯换行文件补 CRLF；`.gitattributes` 加 `badge-generator` 树为 `text=auto` 或显式 `eol=crlf` | 「功能一致」判据最硬：`Get-FileHash` 两侧相等；后续上游再同步也是同口径 | 一次 3 个大文件的换行变更会进 diff（不影响运行，JS/CSS 对 CRLF 无感） |
| B | 只把**语义改动**（ui.js/style.css）应用为 LF 版本（保留本仓行尾） | diff 最干净，只有 70 行 | 「与上游一致」只能按**去空白后相等**判定；未来同步要持续做归一比对 |
| C | 一次性把整棵 `badge-generator` 树（含 `svg/`、`manifest.json`、`server/ai/*`）都换成上游字节 | 与上游 100% 同质 | 改动面从 3 文件涨到 60+ 文件，风险高、评审难 |

**【决策·默认 A】** 若评审选 B，§6 的 T3 判据改为「去空白后 MD5 相等」，其余不变。

### 3.5 映射表（旧 → 新）

| 旧位置/字段 | 新位置/字段 | 规则 |
| --- | --- | --- |
| 快照卡片只有 name/time/summary | 追加 `.snap-id-row > code.snap-id + button.snap-id-copy` | 纯增量，不改旧节点顺序 |
| 快照详情只有 meta/参数表 | meta 之后插入 `.snap-detail-id` | 纯增量 |
| `SNAP_ITEM_H = 72` | `92` | 【决策】与上游一致；虚拟滚动窗口函数读同一常量，无第二处硬编码（【事实】`ui.js:1657/1671/1797` 均引用常量） |
| `render-badge.js` 的 7 条 `renderError(message)` | 文案改为「指向生成器进程 / Edge 无头环境」 | 见 §5.2 逐条 |
| `server.js` 失败响应 `detail:{traceId}` | `detail:{traceId, stage, hint}` | 加字段，旧消费方忽略即可 |

---

## 4. 关键管线

### 4.1 管线 P-A：工作区同步（一次性）

| 步 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 记录基线 | `git status --short`（期望只有 `?? server/data.bak-20261209/`）、`git rev-parse HEAD` | 若出现未提交业务改动 → **停**，先问人 |
| 2 | 备份 | 把 `js/ui.js`、`css/style.css`、`.gitignore`、`server/.gitignore` 复制到 `plan/同步备份/` | — |
| 3 | 替换 4 个文件 | `Copy-Item -Force` 从上游路径字节复制 | 用 `Get-FileHash -Algorithm MD5` 双侧比对，**必须相等** |
| 4 | 行尾统一 | 若选 A：确认 4 个文件 `Get-FileHash` 相等（即天然 CRLF）；写 `.gitattributes` | 若 CI/其它机器 `core.autocrlf=true` 会二次转换 → 靠 `.gitattributes` 兜住 |
| 5 | 清点多余文件 | 对比 `svg/` 差异：**本仓保留 6 个 ONLY-DST 样本**，不删不覆盖上游没有的 | 【决策】见 D8 |
| 6 | 冒烟 | `node --no-warnings test-ui-shell.cjs` 等 13 个闸门（§6.1） | 失败数不得高于 §6.3 基线 |

### 4.2 管线 P-B：复制快照 id（运行时）

见 §2.2 与 §3.2。**无网络、无后端依赖**：离线（`snapshotsOffline=true`）时快照卡片来自 localStorage 缓存，`id` 字段仍在，复制照常可用——这是本仓「独立系统」的一项**必须**能力（写进 S5）。

### 4.3 管线 P-C：渲染失败可诊断化

| 步 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | `render-badge.js` 的 7 条 message 改为「哪一环坏了 + 该查哪里」 | 逐条见 §5.2；**不改 `code`、不改 `stage`** | 任何一条改错 → T6 断言红 |
| 2 | `server.js` catch 分支在 `detail` 里补 `stage` 与 `hint` | `hint` 按 `stage` 查表（`spawn/boot/export/validate/unknown`） | `stage` 缺失 → `'unknown'` |
| 3 | 记录最近一次失败（【建议】） | 内存变量 `lastRenderError={code,stage,at}`，给 `/api/render/health` 用；**不落盘** | 进程重启即清，符合「不改数据契约」 |
| 4 | README 排障节新增 4 步 | ①`GET /api/render/health` 看 `edge`；②`node server/server.js` 前台看 stderr 的 JSON 行；③任务管理器确认 `msedge.exe` 能启动；④`BADGE_RENDER_TOKEN` 是否与调用方一致 | 文档缺失 → T7 静态断言红 |

### 4.4 管线 P-D：独立系统验证

| 步 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 干净环境启动 | `$env:PORT=18080; node --no-warnings server/server.js`，**不加载**任何 `liantiku` 变量；`.env` 可缺省 | 端口占用 → 换 18080/18081 |
| 2 | 健康检查 | `GET /api/db/health`、`GET /api/render/health` 均 200 | 任一非 200 → 阻断 |
| 3 | 出站审计 | 服务进程启动 60s 内，**无**到 `127.0.0.1:8000` 或任何外网域名的连接（`Get-NetTCPConnection -OwningProcess` 或启动前后 `netstat -ano` 差集） | 出现 → 记入「待确认」（见 §11 Q3） |
| 4 | 前端静态审计 | grep `js/`、`index.html` 对 `/api/(badge|achievement|login|token)` 与 `http(s)://` 题库域名**0 命中** | 命中 → 删掉或加开关 |
| 5 | 离线快照可用 | 关掉服务端后刷新页面：快照面板显示「离线·本地暂存」，列表来自缓存，**复制 id 仍可用**（§4.2） | — |

---

## 5. 逐项落地

### 5.1 问题 1：快照 id 显示 + 一键复制（对应上游 `b5a5a37`）

**目标**：本仓快照面板与上游功能一致（G1）。

**根因（本仓缺什么）**：【事实】本仓 `js/ui.js` 与上游的唯一差异就是缺这 70 行——`ui.js:1605` 是 `SNAP_ITEM_H = 72`（上游 92）；`snapCardNode`（本仓 `ui.js:1707-1746`）在 `info.append(name, time)` 之后直接进入 summary，**没有 id 行**；`renderSnapshotDetail`（本仓 `ui.js:2051-2071`）在 `metaLine` 之后直接进参数表，**没有 id 行**；`css/style.css:856-895` 的快照样式块里**没有** `.snap-id-*` 四条规则。

**改动（逐条）**

| # | 文件:位置 | 改动 | 依据 |
| --- | --- | --- | --- |
| 1 | `js/ui.js` L1605 | `const SNAP_ITEM_H = 72;` → `92;`，注释补「含快照 id 行」 | 上游字节 |
| 2 | `js/ui.js` `closeSnapMenu` 之后、`snapCardNode` 之前（本仓 L1705 后） | 新增 `copySnapshotId(id)` 函数（19 行，逐字照抄 §3.2） | 上游字节 |
| 3 | `js/ui.js` `snapCardNode` 内、`info.append(name, time)` 之后（本仓 L1726 后） | 插入 `.snap-id-row` 三件套（10 行） | 上游字节 |
| 4 | `js/ui.js` `renderSnapshotDetail` 内、`wrap.appendChild(metaLine)` 之后（本仓 L2071 后） | 插入 `.snap-detail-id` 三件套（12 行） | 上游字节 |
| 5 | `css/style.css` L935（`.snap-time` 块之后） | 新增 20 行 `.snap-id-row/.snap-id/.snap-id-copy/.snap-id-copy:hover/:active/.snap-detail-id/.snap-detail-id-lbl/.snap-detail-id .snap-id` | 上游字节 |

**验收**：S1/S2/S3 全绿；手工验收 §10 的第 2、3 步。

### 5.2 问题 2：渲染失败的报错提示文案（对应上游 `e389903`，落到本仓宿主）

**目标**：G2。**根因（本仓缺什么）**：【事实】本仓渲染失败的两处出口都没有指向环境：
- `server/render/render-badge.js:143` `'找不到 Edge 可执行文件（无头渲染依赖 Edge）'`（未说「生成器服务」、未说排查动作）；
- `:167` `'未发现页面 target'`、`:189` `'应用未完成 boot'`、`:196` `'渲染器 / viewModel 未就绪'`、`:209` `'导出截获钩子安装失败'`；`:218` `'Badge.historyStore / Badge.restoreProjectDoc 不可用'`；`:232` `'快照应用失败'`——全是**内部术语**，调用方（题库管理员 / 独立运维）看不出「该去查生成器进程还是查浏览器」。
- `server/server.js:1532-1536` 只回 `{code,msg,detail:{traceId}}`，**不带 stage**，无法从响应判断坏在哪一环。

【事实】上游 `e389903` - 的 diff 只改 `AdminBadgeDesigner.vue` 的 4 行，语义是：**「快照渲染失败 = 生成器服务端无头渲染不可用（生成器进程权限 / Edge 无头环境），与快照 id、浏览器 WebGL 无关」**。

**改动（逐条）**

| # | 文件:位置 | 改动（新文案，逐字） | 验收断言 |
| --- | --- | --- | --- |
| 1 | `render-badge.js:143` | `找不到 Edge 可执行文件：生成器服务端无法无头渲染（请确认本机已装 Microsoft Edge，且生成器进程有权启动它）` | 含「Edge」+「生成器」 |
| 2 | `:167` | `未发现浏览器页面 target：生成器服务的 Edge 无头进程未正常拉起（检查 msedge.exe 是否被安全软件拦截）` | 含「生成器」 |
| 3 | `:189` | `页面未完成 boot：生成器服务端无头渲染未就绪（检查生成器进程是否有权限读取工作区文件）` | 含「生成器」 |
| 4 | `:196` | `渲染器 / viewModel 未就绪：生成器服务端无头渲染未就绪（同上，与浏览器 WebGL 无关）` | 含「无关」 |
| 5 | `:209` | `导出截获钩子安装失败：生成器服务端导出链路异常（查看生成器进程 stderr）` | 含「生成器」 |
| 6 | `:218` | `Badge.historyStore / Badge.restoreProjectDoc 不可用：生成器页面脚本未加载（检查 index.html 脚本是否完整）` | 含「生成器页面脚本」 |
| 7 | `:232` | `快照应用失败：请确认快照 id 存在且属于当前工作区（与浏览器 WebGL 无关）` | 含「快照 id」 |
| 8 | `server.js:1536` | 响应改 `{code, msg, detail:{traceId, stage, hint}}`；`hint` 按 `stage` 查 §3.3 表 | `detail.stage === err.stage` |
| 9 | `README.md` 新增「### 渲染服务排障（2026-12-11）」4 步 | 见 §4.3 步 4 | 静态断言含 4 个关键词 |

**约束**：`code` 与 `stage` **一个都不许改**（题库侧按 `code` 做 HTTP 映射，见 `server.js:1477-1481`）。

**验收**：S4 全绿；`node --no-warnings test-glsl-lint.cjs` 等渲染相关闸门不回退。

### 5.3 问题 3：独立系统（不接题库也能用）

**目标**：G3 + G4。**根因（风险点）**：【事实】本仓目前**已经**具备独立性的大部分条件，但没有被证明、也没有文档承诺：
- 后端 `server.js` 唯一的「题库」痕迹是注释与 `BADGE_RENDER_TOKEN`（`server.js:1483-1488`，未配置时告警 + 放行）——**默认即独立**。
- 前端 `index.html:917-918`「返回砺安平台」按钮与标题「徽章渲染工作台 · 砺安」只是**装饰性文案**（`ui.js:3379` 点了只 toast）；**不构成依赖**，但会让人误以为必须接题库。
- 独立使用时的最大短板是**快照只能在服务端时保存**：`history-store.saveSnapshot` 在离线时直接 reject（【事实】`js/history-store.js` 离线分支），离线只能读缓存。

**改动（逐条）**

| # | 改动 | 类型 | 验收 |
| --- | --- | --- | --- |
| 1 | 新增 `scripts/standalone-check.ps1`：干净环境起服务（18080）→ 打 3 个 health → 审计出站 → 关停 | 【决策】必做 | 退出码 0，输出 3 行 OK |
| 2 | `README.md` 新增「### 独立运行（不接砺安题库）」：端口、`.env` 最小配置、无 `.env` 也可跑、接口保留说明 | 【决策】必做 | 静态断言 5 个关键词 |
| 3 | `js/ui.js:3379` 的「返回砺安平台」toast 文案改为中性（如「这是独立版生成器，无平台入口」） | 【建议】 | 可选，需拍板（§11 Q2） |
| 4 | 离线时的手动快照：给出**导出包 / 导入包**兜底路径说明（已有能力，不新增代码） | 【建议】 | 文档 |

**明确不做**：不为了「离线也能存」去改 `history-store` 的语义（那会动数据契约，超出本次范围）。

### 5.4 问题 4：本仓独有资产保护

**根因**：【事实】本仓 `svg/` 共 **16 个** `.svg`，上游 `svg/` 只有 **8 个**；本仓独有的 **8 个**是：`云纹水波-约束前置失败样例.svg`、`山景松树溪流-约束前置失败样例.svg`、`盾牌五角星麦穗-主体前置.svg`、`盾牌五角星麦穗-服务端首轮.svg`、`答题卡对勾月桂-七勾侧箭头.svg`、`答题卡对勾月桂-五勾小箭头.svg`、`答题卡对勾月桂-六勾上箭头.svg`、`答题卡对勾月桂-六勾右箭头.svg`（另 8 个与上游同名，只是行尾不同，语义相等）。另有 `server/data.bak-20261209/`（`??` 未跟踪，含真实备份库，**无任何仓库级备份**）。**它们不在上游**，任何「整目录覆盖」都会误删。

**改动**：同步一律**按文件白名单**（只碰 §4.1 步 3 的 4 个文件），禁止 `robocopy /MIR`、禁止 `git rm` 目录。
**验收**：同步后 `(Get-ChildItem svg\*.svg).Count == 16`（同步前实测 16）；`server/data.bak-20261209/` 仍在。

---

## 6. 测试矩阵

### 6.1 闸门清单（本机跑法：`node --no-warnings test-xxx.cjs`，退出码 0 = 绿）

| 编号 | 类型 | 命令 | 覆盖 | 通过标准 |
| --- | --- | --- | --- | --- |
| T1 | 新增·单元 | `node --no-warnings test-snapshot-id-copy.cjs` | §5.1 的 5 处改动 + §3.2 全部路径 | **≥18 断言，0 失败**（明细见 §6.2） |
| T2 | 新增·接口 | `node --no-warnings test-render-copy.cjs` | §5.2 的 7 条 message + `detail.stage/hint` | 8 断言，0 失败 |
| T3 | 一致性 | `Get-FileHash` 双侧比对 | §3.4 方案 A：4 文件 MD5 相等；方案 B：去空白后相等 | **4/4 相等** |
| T4 | 回归 | `test-ui-shell.cjs` | 界面静态契约 | 88/88（基线） |
| T5 | 回归 | `test-project-frontend.cjs` | 快照/离线/项目台账 | 120/120（基线） |
| T6 | 回归 | `test-snapshot-doc.cjs` | 快照 doc 序列化 | 160/160（基线） |
| T7 | 回归 | `test-docs-consistency.cjs` | 文档↔shader 一致性 | 47/47（基线） |
| T8 | 回归 | `test-doc-umd.cjs` | 文档 UMD | 0 失败（按基线） |
| T9 | 回归 | `test-code-health.cjs` | 空 catch / js 语法 | PASS 9 项（基线） |
| T10 | 回归 | `test-dom-id-contract.cjs` | id 契约 | PASS 6 项（基线） |
| T11 | 回归 | `test-help-coverage.cjs` | 帮助覆盖 | PASS 21 项（基线） |
| T12 | 回归 | `test-regression-scripts.cjs` | 脚本本身 | 24/24（基线） |
| T13 | 已知红 | `test-readme-consistency.cjs` | README 自测清单 | **失败 ≤ 9**（见 §6.3） |

### 6.2 T1 断言明细（`test-snapshot-id-copy.cjs`）

**A. 静态契约（6 条）**：`ui.js` 含 `function copySnapshotId`；含 `SNAP_ITEM_H = 92`；含 `'snap-id-row'`、`'snap-detail-id'`、`'snap-id-copy'` 三处类名；`style.css` 含 `.snap-id-copy:hover` 与 `.snap-detail-id-lbl`。

**B. vm 行为（9 条）**：构造最小 sandbox（【事实】已实测可加载 `ui.js` 并调用 `renderSnapshots`），逐项断言：
1. `renderSnapshots([snap], snap.id)` 后卡片树里有 1 个 `.snap-id-copy` 且其 `_h.click` 存在；
2. `.snap-id` 的 `textContent === 'snp_test1'`；
3. 点击复制（Clipboard **存在**）：`writeText` 被调用 1 次、入参为 id、toast 文本 `已复制快照 id：snp_test1`；
4. Clipboard **reject** → 走兜底链路，最终 toast 含「复制失败」；
5. Clipboard **不存在** + `execCommand` 返回 true → toast 含「已复制」，`document.body` 无残留 textarea；
6. Clipboard 不存在 + `execCommand` 返回 false → toast 含「复制失败」，无残留；
7. `execCommand` **抛异常** → 不冒泡（用例本身不 reject），toast 含「复制失败」，无残留；
8. `copySnapshotId('')` 等价路径（点 id 为空的快照）→ toast `快照 id 为空`，`writeText` **0 次**；
9. 复制按钮点击时 `e.stopPropagation()` 被调用 1 次（用一个会抛错的 `stopPropagation` 探针证明**先调了它**）。

**C. 虚拟滚动（3 条）**：`snapVirtualWindow` 对 60 卡 + 2 组头：`total = 60*92 + 2*28`；`height` 恰为窗口内行高之和；滚动到末尾时 `bottom === 0`。

### 6.3 实测基线（2026-12-11 在本仓跑出，**变更前**）

| 测试 | 结果 |
| --- | --- |
| `test-ui-shell.cjs` | 88/88 通过 |
| `test-project-frontend.cjs` | 通过 120，失败 0 |
| `test-snapshot-doc.cjs` | 通过 160，失败 0 |
| `test-docs-consistency.cjs` | 通过 47，失败 0 |
| `test-code-health.cjs` | PASS 9 项 · 59 个 js 文件 · 空 catch 88/88 |
| `test-dom-id-contract.cjs` | PASS 6 项 · 引用 447 处 · HTML id 280 个 |
| `test-help-coverage.cjs` | PASS 21 项 · 13 模块 × 4 段 |
| `test-regression-scripts.cjs` | 通过 24，失败 0 |
| **`test-readme-consistency.cjs`** | **45 通过 / 9 失败（变更前已红）**：断言的是「README 自测清单列出 test-*.cjs」，而 `test-*.cjs` 自 2026-12-08 起已被 `.gitignore` 移出版本库，**该断言与当前仓库策略冲突**，属既有问题 |

**【建议】** 顺手修 §6.3 的红：`test-readme-consistency.cjs` 的该断言改为「列出的文件**要么存在、要么在 `.gitignore` 忽略清单里**」。这会把它从 9 红变 0 红，且不改变它原本要守的东西。若评审否决，则 T13 只要求「失败 ≤ 9」。

### 6.4 手工验收（浏览器）

| # | 动作 | 期望 |
| --- | --- | --- |
| 1 | `node server/server.js` → 打开 `http://127.0.0.1:8080/index.html` | 页面 boot 完成，顶栏角标「已连接」 |
| 2 | 保存一次快照 → 看右侧快照卡 | 卡片多一行 `snp_xxx` + 「复制」按钮，不破坏缩略图/名称/时间布局 |
| 3 | 点「复制」→ 粘到记事本 | 内容恰为 `snp_xxx`；toast 显示「已复制快照 id：snp_xxx」 |
| 4 | 点卡片选中 → 详情面板 | meta 行下多一行「快照 id  snp_xxx  [复制 id]」 |
| 5 | 造 60+ 快照（或临时把 `SNAP_VIRTUAL_MIN` 调小）→ 滚到底 | 无露白、无抖动、最后一张卡完整可见 |
| 6 | 停掉服务端 → 刷新 → 快照面板 | 显示离线条；缓存里的快照**仍能复制 id** |
| 7 | `GET /api/render/health` | `edge:true`（本机已装 Edge：`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe` 实测存在） |
| 8 | 渲染失败演练：把 Edge 目录临时改名或用非本机快照 id 调接口 | 响应 `msg` 明确指向「生成器服务 / Edge 无头环境」或「快照 id」，`detail.stage` 非空 |

---

## 7. 性能预算

| 指标 | P50 | P95 | 测量点 | 判定 |
| --- | --- | --- | --- | --- |
| 快照面板首屏渲染（60 条，虚拟滚动开） | ≤ 40ms | ≤ 90ms | `performance.now()` 包住 `renderSnapshots`（手工在 DevTools 打点 3 次） | P95 > 90ms 必须说明；> 108ms（1.2×）**本次判失败** |
| 点击「复制」到 toast 出现 | ≤ 30ms | ≤ 120ms | 手工计时 5 次 | 超过 120ms 判失败 |
| 单卡高度增量 | 0 | — | `SNAP_ITEM_H` 72→92 是**常量换值**，不做动态测量 | 高度必须恒定（否则虚拟滚动会跳） |
| 新增 CSS 体积 | — | ≤ 1.5KB | `wc -c` 前后差 | 超过说明误引入了别的规则 |
| 服务端渲染接口耗时 | 不变（本次只改字符串） | — | 与变更前同一快照 `elapsedMs` 对比 | 差 > 10% 必须说明 |

---

## 8. 风险登记册

| 编号 | 风险 | 概率 | 影响 | 分(P×I) | 触发信号 | 缓解 | 兜底 | Owner |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| R1 | 换行口径没统一，下次同步又漂 | 高 | 中 | 6 | `git ls-files --eol` 与上游不一致；同步后出现 30+ 行纯换行 diff | 落地 §3.4 方案 A + `.gitattributes` | 退回方案 B（按去空白判定） | 主控 |
| R2 | 整目录覆盖误删本仓 8 个样本 svg / `data.bak` | 中 | 高 | 6 | `(Get-ChildItem svg\*.svg).Count < 16`；`server/data.bak-20261209/` 消失 | 白名单逐文件复制（§5.4）；同步前 `Get-ChildItem | Measure-Object` 留档 | 从 `plan/同步备份/` 恢复；`data.bak` 从 git 未跟踪状态重建无解 → **必须先复制一份到仓外** | 实施 |
| R3 | 改 `render-badge.js` 文案时误改 `code`/`stage`，题库侧 HTTP 映射错位 | 中 | 高 | 6 | T2 断言红；题库侧收到 500 而非 400/503 | 只改 message 字符串；改前改后 diff 必须「只有中文串变了」 | `git checkout` 单文件回滚 | 实施 |
| R4 | 虚拟滚动行高与真实卡片高度差 | 低 | 中 | 2 | 手工验收第 5 步露白/抖动 | 92 取自上游线上实测值；本仓换算：`.snap-name` 12.5px+`.snap-time` 10.5px+id 行≈17px+`padding:8px×2` ≈ 68–72（单行）／≈88–92（两行 summary） | 若本仓字体栈导致差 > 4px，按实测改常量并在测试里锁死 | 实施 |
| R5 | `ui.js` 内 `$(...)` 为 null（无浏览器环境/toast 节点缺失）导致复制抛错 | 低 | 低 | 1 | T1 用例 7 走不到 catch | 行为已由上游 `try/catch` 兜住 | 测试里显式覆盖，不改线上代码 | QA |
| R6 | 「独立系统」被判成「不能接题库」 | 中 | 中 | 4 | 有人要求删掉 `BADGE_RENDER_TOKEN` / `/api/render/*` | 文档明写「接口保留、可选接入」；`standalone-check.ps1` 只验独立性不验移除 | 恢复上游 `server.js` 原样（本次本就不改接口语义） | 主控 |
| R7 | 新增测试把既有红测试连带弄红 | 低 | 低 | 1 | T13 失败数 > 9 | 新测试独立文件、独立名字 | 修 `test-readme-consistency`（§6.3 建议） | QA |
| R8 | `server/data.bak-20261209/` 未跟踪目录被 `git clean` 清掉 | 中 | 高 | 6 | 目录消失 | 交付说明里强调「本仓无备份，勿 `git clean -xfd`」 | 先从工作区复制到桌面另存 | 主控 |

> 高风险阈值：**分 ≥ 6 标高**。本方案高项：R1（换行）、R2（误删）、R3（错误码）、R8（备份库），四项都必须在阶段门 1 复核。

---

## 9. DoD 与阶段门

### 9.1 通用 DoD（每一项改动都适用）

1. 改动可复现：附命令输出或截图（T1/T2 的 stdout、`Get-FileHash` 双侧结果）。
2. 有测试：T1/T2 覆盖新行为；不通过不提交。
3. 不回退：§6.1 的 T4–T12 失败数 ≤ 基线；T13 见 §6.3。
4. 无死代码：`ui.js` 不新增未使用变量；`grep copySnapshotId` 恰好 3 处引用（定义 + 卡片 + 详情）。
5. 文档同步：README 新增「渲染服务排障」「独立运行」两节，且 `test-docs-consistency.cjs` 仍 47/47。
6. 无新增依赖：`server/package.json`、根 `package.json` **零改动**。
7. 数据契约零破坏：`/api/render/*` 既有字段全在，只加不减。

### 9.2 阶段门

| 门 | 里程碑 | 必须通过 | 阻断条件 | 签字 |
| --- | --- | --- | --- | --- |
| **M1** | P0 同步完成 | T3 全绿；T4/T5/T6 不回退；`svg\*.svg` 数 = 16；`data.bak` 仍在 | 任一文件哈希不等；样本数变 | 主控 |
| **M2** | P1 文案 + T1/T2 | T1 0 失败、T2 0 失败；`code`/`stage` 未变（diff 自证） | 文案改了但 `code` 跟着变 | 主控 + QA |
| **M3** | P2 独立化 | `standalone-check.ps1` 退出码 0（3 行 OK）；README 两节齐 | 出现出站到 8000 的连接；或文档缺节 | 主控 |
| **M4** | P3 收尾 | §10 演示脚本 8/8 走完；§6.1 全表在案 | 任一演示步骤失败 | 主控 |

**未过门不得进入下一阶段。**

---

## 10. 演示脚本（10 分钟，逐秒）

| 时间 | 动作 | 预期 | 失败兜底 |
| --- | --- | --- | --- |
| 0:00–0:40 | 终端 `cd 徽章生成器-伪3D; node --no-warnings server/server.js` | 打印「[徽章工作台] …」且**不**出现任何「渲染接口未配置…」以外的题库相关告警 | 端口占用 → `PORT=18080` 重来 |
| 0:40–1:40 | 浏览器开 `http://127.0.0.1:8080/index.html` | 画布就绪、顶栏「已连接」 | 页面空白 → 看 F12 Console（`test-boot-smoke` 式排查） |
| 1:40–3:00 | 右侧「保存快照」命名为「演示」 | 快照卡出现，**卡上有 `snp_…` 与「复制」** | id 行没出现 → 停，回 T1 |
| 3:00–3:40 | 点「复制」→ 记事本 Ctrl+V | 粘贴出 `snp_…`；toast「已复制快照 id：…」 | 无 toast → 看 Clipboard 权限，演示浏览器须 `http://127.0.0.1` 或 `localhost` |
| 3:40–4:20 | 点卡片选中 | 详情面板 meta 下出现「快照 id  snp_…  [复制 id]」 | — |
| 4:20–5:20 | 临时把 `SNAP_VIRTUAL_MIN` 调到 1 并造十几条 → 滚动 | 滚动流畅、无露白 | 回滚该临时改动 |
| 5:20–6:30 | 断网（关 Wi-Fi）后刷新页面 | 面板显示离线条；缓存快照**仍可复制 id** | 无缓存 → 先在线保存一次 |
| 6:30–8:00 | 停服务端 → `$env:PORT=18080; node server/server.js`（无 `.env`）→ `Invoke-RestMethod http://127.0.0.1:18080/api/db/health` 与 `/api/render/health` | 两个 200；`render/health` 的 `edge:true` | 500 → 看服务端 stderr |
| 8:00–9:20 | 用不存在快照 id 调 `POST /api/render/badge` | 400 + `msg` 含「快照 id」+ `detail.stage='validate'` | 若返回 500 → 检查是否误改了 code 映射 |
| 9:20–10:00 | `node --no-warnings test-snapshot-id-copy.cjs` 与 `test-render-copy.cjs` | 两个都打印「通过 N 项，失败 0 项」 | — |

---

## 11. 交付物清单

| # | 交付物 | 计划路径 | Owner | 验收 |
| --- | --- | --- | --- | --- |
| 1 | 同步后的 UI | `js/ui.js` | 实施 | T3 + T1 |
| 2 | 同步后的样式 | `css/style.css` | 实施 | T3 + T1 |
| 3 | 行尾口径 | `.gitattributes`（新增/修改）、`.gitignore`、`server/.gitignore` | 主控 | 方案 A：哈希相等 |
| 4 | 渲染报错文案 | `server/render/render-badge.js`（仅 7 条 message） | 实施 | T2 |
| 5 | 失败响应增强 | `server/server.js`（catch 分支 + health 可选字段） | 实施 | T2 + 演示第 8 步 |
| 6 | 新增闸门 | `test-snapshot-id-copy.cjs` | QA | ≥18 断言 0 失败 |
| 7 | 新增闸门 | `test-render-copy.cjs` | QA | 8 断言 0 失败 |
| 8 | 独立化自检 | `scripts/standalone-check.ps1` | 实施 | 退出码 0 |
| 9 | 文档 | `README.md`（「独立运行」「渲染服务排障」两节） | 主控 | T7 47/47 |
| 10 | 方案文档 | `plan/2026-12-11_徽章生成器与砺安题库对齐/`（本文 + 01/02/03 + p0-task-cards） | 主控 | — |
| 11 | 同步备份 | `plan/2026-12-11_徽章生成器与砺安题库对齐/备份/`（4 文件原件） | 实施 | 文件数与 MD5 记录在案 |
| 12 | **（仓外）** `server/data.bak-20261209/` 的副本 | 用户桌面另存 | 主控 | 存在即可（R8 兜底） |

---

## 12. 角色分工（摘要，详见 `roles.md`）

| 代号 | 负责 | 交付物 | **不负责** |
| --- | --- | --- | --- |
| 主控 MASTER | 决策、口径、文档、门禁签字 | 本文、README、`.gitattributes` | 不写实现代码 |
| 实施 DEV | 4 文件同步、7 条文案、health 字段 | 交付物 1/2/4/5/8 | 不改接口语义、不加依赖 |
| 质量 QA | T1/T2 单测、回归全表 | 交付物 6/7 + 回归报告 | 不改产品代码 |

**并行原则**：接口（§3.1–§3.5）先冻结；DEV 与 QA 可并行写代码与测试；每天一次短同步只对接口与阻塞。

**冲突解决**：数据契约冲突以本总册为准；文案与测试冲突以 T2 为准；实现分歧写 1 页 ADR（背景/选项/决定/代价）放 `plan/…/adr/`。

---

## 13. 路线（阶段 + 周期 + 人日）

| 阶段 | 内容 | 人日 | 产物 |
| --- | --- | --- | --- |
| P0 同步 | 4 文件白名单同步 + `.gitattributes` + T3/T4/T5/T6 | 0.5 | 交付物 1/2/3/11 |
| P1 文案与测试 | 7 条 message + `detail.stage/hint` + T1/T2 + README 排障节 | 0.5 | 交付物 4/5/6/7 |
| P2 独立化 | `standalone-check.ps1` + README 独立运行节 + 出站审计 | 1.0 | 交付物 8/9 |
| P3 收尾 | 演示脚本彩排、全量回归、文档归档 | 0.5 | 交付物 10 |
| **合计** | | **2.5** | |

---

## 14. 待确认（**集中于此，不得散落正文**）

> 未定项一律按「默认不做 / 默认关闭 / 先保最小交付」处理，**不因 TODO 停线**。

| 编号 | 待确认 | 默认取值（未拍板时照此执行） | 影响谁 | 实施时实际结果 |
| --- | --- | --- | --- | --- |
| Q1 | §3.4 换行口径选 A / B / C | **A**（字节级同步 + `.gitattributes`） | T3 判据 | ✅ 按 A 执行（提交 `1939fc1` + `598228e`），两文件与上游 MD5 相等 |
| Q2 | 「返回砺安平台」按钮文案是否改中性（§5.3 第 3 条「建议」） | **不改** | 无 | ✅ 未改 |
| Q3 | `/api/render/health` 是否加 `renderToken/lastErrorCode/lastErrorAt` 三字段（§3.3「建议」） | **不加**（先保最小交付，README 排障节兜底） | T2 断言数 | ⚠️ **改为加**：独立版没有题库的日志面板，没有这三个键就无从判断「上次为什么失败」。已由评审确认有用并加断言锁定，见 §16 |
| Q4 | 是否顺手修 `test-readme-consistency.cjs` 的既有 9 红（§6.3） | **不修**（T13 只要求 ≤ 9） | T13 | ✅ 未修，仍是 45 通过 / 9 失败（与基线一致） |
| Q5 | 是否在 README 公开「如何被题库接入」（Bearer 头、错误码表） | **不公开**，只在内部 ADR 记录 | 文档 | ✅ 未公开接入细节；只写了「未配 token = 开放模式、只在内网用」这一运维必要信息 |
| Q6 | 上游 `b5a5a37` 的 `SNAP_ITEM_H=92` 是否适用于本仓字体缩放（100%/110%/125%） | **照抄 92**，用 §6.4 第 5 步实测；偏差 > 4px 才改 | R4 | ✅ 照抄 92；浏览器实测仍待用户验收（见 §16 遗留项） |

---

## 15. 变更记录

| 版本 | 日期 | 变更 | 作者 |
| --- | --- | --- | --- |
| v1.0 | 2026-12-11 | 首版：现状实测（去空白比对 60 文件、仅 70 行真实差异）、定 5 目标 / 9 决策 / 4 管线 / 13 闸门 / 8 风险 | 主控 |
| v1.1 | 2026-12-11 | 实施完成：补 §16（实施结果 / 与方案的偏差 / 遗留项）；Q1–Q6 回填实际结果 | 主控 |

---

## 16. 实施结果（2026-12-11 · v1.1 追加）

### 16.1 提交序列

| 提交 | 内容 | 验收 |
| --- | --- | --- |
| `1939fc1` | 同步上游「快照 id 显示 + 一键复制」：`js/ui.js` +51/−1、`css/style.css` +20 | `js/ui.js`/`css/style.css` 与上游 **MD5 相等**；T4/T5/T6/T10 无回退 |
| `598228e` | `.gitattributes` 钉 2 个文件 `text eol=crlf` | `git ls-files --eol` 均 `w/crlf attr/text eol=crlf`；两文件 MD5 不变 |
| `c5ad6d0` | 7 条渲染文案 + `RENDER_STAGE_HINT`(7 键) + `lastRenderError` + `detail={traceId,stage,hint}` + health 3 键 + `scripts/standalone-check.ps1` + README 两节 | `renderError(` 仍 12；端到端 400 + 新文案 + `stage=validate`；自检 9/9 PASS |
| `53360de` | 去掉误写入 `render-badge.js` 的 UTF-8 BOM；闸门 16 → 27 断言 | 干净检出首字节 `2F 2A 21`；7 组变异 7/7 被拦 |
| `365ba93` | `standalone-check.ps1` 的 C5 改为审计 node 子进程（原审计 cmd 恒真空转） | C5 实审计 2 条 TCP；9/9 PASS |

### 16.2 与方案的偏差（均已记录理由）

| # | 方案原文 | 实际做法 | 理由 |
| --- | --- | --- | --- |
| 1 | Q3 默认**不加** health 三字段 | **加了** | 独立版没有题库的日志面板；`lastErrorCode/lastErrorAt` 是唯一的「上次为什么失败」线索。评审确认有用并要求加断言锁定 |
| 2 | §3.4 方案 A 同步 **4** 个文件（含 2 个 `.gitignore`） | 只同步 **2** 个代码文件 | 实测两侧 `.gitignore` 语义完全相同（仅行尾/BOM 差异），替换只产生无价值的行尾 diff |
| 3 | `test-render-copy.cjs` 8 条断言 | **27** 条 | 评审用 10 组变异测出 6 组能全绿、断言守不住契约；补强后 7/7 变异被拦 |
| 4 | 自检脚本 C5「无题库端口出站」 | 改为审计 node 而非 cmd | 原写法审计的是 `cmd.exe`（不建 TCP）→ 恒真绿，形同虚设 |

### 16.3 遗留项（**需用户决定或后续处理**）

| 编号 | 遗留 | 影响 | 建议 |
| --- | --- | --- | --- |
| **L1** | `copySnapshotId` 的 textarea 在 `execCommand`/`focus` **抛异常**时不被移除，每次失败泄漏 1 个隐藏节点 | 无功能影响；反复失败会线性累积到页面刷新 | **上游同款缺陷**。建议在**上游先修**（改成 `try{…}finally{ta.remove()}`），再同步过来；本仓单独修会与上游分叉 |
| **L2** | `SNAP_ITEM_H=92` 未在真实浏览器验收（60+ 快照滚到底） | 若本仓字体栈导致卡片实际高度偏差 >4px，虚拟滚动可能露白/抖动 | 用户按方案 §6.4 第 5 步手工验收一次；偏差大再调常量并同步改测试 |
| **L3** | 浏览器里「点复制 → 粘贴」未实测 | 剪贴板路径依赖安全上下文（`127.0.0.1` 下可用） | 用户手工验收 §6.4 第 3 步 |
| **L4** | `server/data.bak-20261209/` 仍未被 git 跟踪且**仓内无备份** | 若误执行 `git clean -xfd` 会丢 | 用户自查是否需要另存到桌面 |
| **L5** | 既有红测试 `test-readme-consistency.cjs`（45 通过 / 9 失败） | 与本方案无关，但会干扰「全绿」直觉 | 如需修，改法见 §6.3「建议」 |
| **L6** | `test-*.cjs` 全部未纳入版本库（`/test-*.cjs` 被忽略） | 本方案新增的两个闸门测试也只存在于工作区 | 与本仓现行策略一致；若希望入库需单独决策 |

