# 04 · 前端接入（数据库客户端 / 降级 / 项目台账 / 快照库 / 生成历史 UI）

> 文档状态：v1.0（可评审）
> 定位：承接总册第 4 章「关键管线」在浏览器侧的实现投影，以及第 5 章「问题 7」
> 范围：只定义前端模块边界、UI 结构、交互与降级；**本文件不改任何应用代码**
> 与总册关系：字段语义以总册 §3.1 为准；本册补充「用户怎么操作、失败时看到什么」

---

## 0. 结论先行

1. 前端新增 **4 个独立模块**：`db-client.js`（HTTP）、`history-store.js`（快照/项目缓存与降级）、`image-cache.js`（Blob 缓存）、`sha256.js`（纯 JS 摘要）；`main.js`/`ai.js`/`ui.js` 只在既有 handler 处接线。
2. **服务端不可用永远不阻断页面**：启动探测 1s、写请求 4s 超时 + 单次重试；失败的写进 `localStorage` 队列，恢复后自动补传。
3. 项目台账：顶栏项目选择器 + 自动存稿（3s 防抖）+ 打开即恢复上次项目。
4. 快照库：分组（置顶 / 手动 / 自动存稿）+ 虚拟滚动 + 标签筛选 + 明细对比（修复 AI 行恒空）。
5. 生成历史：批次网格 + 筛选（项目 / 日期 / 关键词 / 显示隐藏）+ 按需翻页 + 查看完整提示词（含组装输入）。

---

## 1. 现状基线

| # | 现状 | 代码位置 | 影响 |
| --- | --- | --- | --- |
| U1 | 启动顺序：`NS.ui.init` → `NS.ai.init` → 渲染器 → `history` 创建 | `js/main.js:4903-4991` | 任何新模块的 init 必须插在这个序列里，且**不得依赖渲染器已就绪** |
| U2 | 模块缺失会整体中止启动 | `js/main.js:4822-4843 moduleSpec()`、`:4895-4901` | 新增脚本必须加进 `moduleSpec()`，否则“加载成功”但不被校验 |
| U3 | 后端不可用时只在 AI 面板显示一行提示 | `js/ai.js:285-291` | 其余面板无感知；快照保存到 `localStorage` 且**失败被吞**（`main.js:525`） |
| U4 | 无项目概念 | `js/main.js:114` | 刷新丢工程 |
| U5 | 快照列表一次全渲染 | `js/ui.js:1598-1633` | 500 条时 DOM 卡顿 |
| U6 | 生成结果一次全渲染（≤ 20） | `js/ai.js:681-722` | 上限 20 才勉强流畅 |
| U7 | 面板开关状态存 `localStorage` | `js/ui.js:123,1975-2004` | 新增面板沿用同一套（`badge.*PanelOpen`） |

---

## 2. 模块与契约

### 2.1 `js/db-client.js`（唯一 HTTP 出口）

```ts
interface DbClient {
  init(opts:{baseUrl?:string, storage?:Storage}): Promise<{available:boolean}>
  available: boolean
  get<T>(path:string, opts?:{timeoutMs?:number}): Promise<T>
  post<T>(path:string, body:any, opts?:{idempotencyKey?:string, keepalive?:boolean, timeoutMs?:number}): Promise<T>
  patch<T>(path:string, body:any): Promise<T>
  del<T>(path:string): Promise<T>
  uploadAsset(bytes:ArrayBuffer|Blob, mime:string): Promise<AssetMeta>   // base64 JSON，>20MB 直接拒绝
  flushPending(): Promise<{sent:number, failed:number}>
  pendingCount(): number
  onChange(fn:(s:{available:boolean, pending:number})=>void): void
}
```

规则（硬约束）：
- 默认 `timeoutMs=4000`；`get` 健康检查 `timeoutMs=1000`。
- 写请求失败：若 `method !== 'GET'` 且 `opts.noRetry !== true` → 重试 1 次（间隔 200ms），仍失败 → 入队 `badge.db.pending`（**只存 `{id, method, path, body, ts, idempotencyKey}`**，body 内不得含二进制，图片必须先转成 `assetId`），并 `toast('服务端不可用，已暂存本地')`。
- 队列上限 50；超限丢最旧并 toast。
- 任意请求收到 `code: 10003` → 视为服务端异常，`available=false`（下一帧重新探测）。
- 所有路径以 `/api` 开头；`baseUrl` 默认空（同源）。

### 2.2 `js/history-store.js`（快照/项目缓存层）

```ts
init(deps:{dbClient, renderer, getState, applyDoc, snapshotDoc, ui, toast}): Promise<void>
listSnapshots(opts:{projectId}): Promise<{items:SnapshotMeta[], source:'db'|'cache'|'local', offline:boolean}>
saveSnapshot({name, kind, doc, thumbDataUrl}): Promise<SnapshotMeta>          // 失败 → 本地 pending，返回 {id:'local_…', pending:true}
applySnapshot(id, ctx): Promise<{ok:boolean, warnings:string[]}>
deleteSnapshot(id): Promise<boolean>
exportSnapshot(id, {embed:boolean}): Promise<void>                            // 触发下载
importPackage(file): Promise<{ok:number, failed:[{index,reason}]}>
migrateLegacyOnce(): Promise<{migrated:number, failed:number}>
switchProject(id): Promise<{ok:boolean}>
```

### 2.3 `js/image-cache.js`

```ts
get(assetId, uri, opts?:{timeoutMs?:number}): Promise<{blobUrl:string, fromCache:boolean} | null>
put(assetId, blob): void
evictTo(maxBytes:number): void   // 默认 64MB
```
- `fetch(uri)` 一次，成功后 `URL.createObjectURL`；淘汰时 `URL.revokeObjectURL`。
- `file_state='expired'`（410）→ 返回 `null`，调用方画"原图缺失"角标。

### 2.4 `js/sha256.js`

- 纯 JS 实现（同步），输入 UTF-8 字符串，输出 64 位小写 hex。
- 与 `node:crypto` 结果一致性由 `test-doc-umd.cjs` 覆盖（≥ 6 组输入，含中文/emoji/超大 SVG）。
- **不使用** `crypto.subtle`（避免 `file://` / 非安全上下文差异导致两端 hash 不一致）。

### 2.5 脚本加载顺序（`index.html:1700-1754`）

```html
<script src="js/sha256.js">        <!-- 任意位置，最前 -->
<script src="js/snapshot-doc.js">  <!-- 在 ui.js 之后 -->
<script src="js/db-client.js" >    <!-- snapshot-doc 之后 -->
<script src="js/history-store.js"> <!-- db-client 之后 -->
<script src="js/image-cache.js">   <!-- 任意位置 -->
… 现有脚本 …
<script src="js/main.js">          <!-- 最后 -->
```
并同步在 `moduleSpec()`（`js/main.js:4822`）增加 5 项：
```
['sha256',     () => !!(NS.sha256 && typeof NS.sha256.hex === 'function')],
['snapshotDoc',() => !!(NS.snapshotDoc && typeof NS.snapshotDoc.upgradeDoc === 'function')],
['dbClient',   () => !!(NS.dbClient && typeof NS.dbClient.init === 'function')],
['historyStore',()=> !!(NS.historyStore && typeof NS.historyStore.init === 'function')],
['imageCache', () => !!(NS.imageCache && typeof NS.imageCache.get === 'function')],
```
（`test-boot-smoke.cjs` 的断言数会随之变化，属契约升级，需在同一次提交中更新该测试的期望。）

---

## 3. 启动与降级流程

| 步骤 | 做什么 | 超时 | 失败 | 用户看到 |
| --- | --- | --- | --- | --- |
| 1 | `NS.ui.init` | — | 现状 fatal | 现状 |
| 2 | `NS.sha256` / `NS.snapshotDoc` 就绪检查 | — | `moduleSpec` 拦截 | 「启动中止：模块加载失败」 |
| 3 | `NS.imageCache.init()` | — | — | — |
| 4 | `await NS.dbClient.init()` | 1000ms | `available=false` | 顶栏出现灰色角标「离线·本地暂存」 |
| 5 | `await NS.historyStore.init()`：拉项目列表 → 打开 `?project=` 或最近项目 | 4000ms | 用 `localStorage` 最近引用渲染只读快照列表 | 快照面板顶部条「服务端不可用 · 只读缓存」 |
| 6 | `NS.ai.init`（现状） | — | 现状 | 现状 |
| 7 | 渲染器初始化（现状） | — | 现状 | 现状 |
| 8 | 若 `dbClient.pendingCount() > 0` → `flushPending()`（后台） | 每项 4s | 保留 | 「已同步 N 条」toast |
| 9 | 若存在 `badge.snapshots` 未迁移 → `migrateLegacyOnce()`（后台，仅在 `available` 时） | 30s | 不写已迁移标记 | 「已迁移 N 条旧快照」toast |

【决策】步骤 4–5 **不得**让 `boot()` 阻塞超过 5s：均包 `Promise.race` 超时；超时即按"离线"继续渲染器初始化。

---

## 4. UI 结构与交互

### 4.1 顶栏项目选择器

```
┌ 徽章工作台 ─────────────────────────────────────────────────────────────────┐
│ [项目 ▼ 默认项目]   [+ 新建]   [导出快照包]        [● 已连接 3 项待同步]      │
└─────────────────────────────────────────────────────────────────────────────┘
```

- `<select id="project-select">`：选项 = 活跃项目（`last_opened_at` 倒序）+ `（已归档）`分组；
- `+ 新建`：`window.prompt('项目名称')` → `POST /api/projects` → 切项目（当前项目先自动存稿）；
- 状态灯：`已连接`（绿）/ `离线·本地暂存 N`（灰）/ `空间不足`（黄，来自 `/api/history/summary`）；
- 切换项目：<kbd>Ctrl</kbd>+<kbd>Tab</kbd> 也可打开选择器。

### 4.2 快照库面板（沿用现有「快照」面板位置）

```
快照 [筛选: 全部 ▾] [标签 ▾] [🔍 关键词]                      [保存当前快照]
──────────────────────────────────────────────────────────────────────────
📌 置顶
  [缩略图] S1-基线            2026-12-08 16:20   [应用][⋮]
手动（12）
  [缩略图] S1-试色            2026-12-08 15:02   [应用][⋮]
  [缩略图] S1-草案            2026-12-08 14:40   [应用][⋮]
自动存稿（30，默认折叠）
  ▸ 2026-12-08 16:05 · 32.4KB
──────────────────────────────────────────────────────────────────────────
明细：S1-基线 · 参数对比
  参数           快照            当前
  生成提示词     一册打开的书…    一册打开的书…
  生成模型       doubao/seedream —
  矢量化         自动·阈值128·line —
  ...
```

- **虚拟滚动**：容器高固定为面板高度，`itemHeight = 72px`，渲染 `[scrollTop/72 - 3, scrollTop/72 + 12]` 区间；条目 id 保持 `data-snap-id`。
- 卡片 ⋮ 菜单：改名 / 备注 / 标签 / 置顶 / 导出包 / 删除。
- 明细面板（`buildSnapshotRows` 修复后）行规则（02 册 §7）：
  - 有 `patterns[i].aiMeta` 时输出 5 行（生成提示词 / 生成模型 / 生成尺寸 / 矢量化 / 生成时间）+「查看原图」按钮；
  - 否则 0 行；
  - 差异行（快照值 ≠ 当前值）加 `.diff` 样式（现状 `ui.js:1745` 已有）。
- 「保存当前快照」失败（离线）→ 卡片显示「待同步」徽章，恢复后变正常。

### 4.3 生成历史面板（AI 面板内新增折叠区）

```
生成历史  [全部项目 ▾] [近 7 天 ▾] [🔍] [☐ 显示已隐藏]          共 1284 张
──────────────────────────────────────────────────────────────────────────
批次 2026-12-08 16:22 · 一册打开的书，右页翻起 · 2 张
  [卡][卡]
批次 2026-12-08 15:40 · 奖杯剪影 · 3 张
  [卡][卡][卡]
                                          [加载更早的 120 张]
```

- 每卡沿用现有 `createCard`（`ai.js:533`）；新卡：
  - 「提示词」→ `openPromptViewer`，弹窗分三块：用户原文 / 完整发送提示词 / **组装输入**（变体侧重、偏好档位、细节档、提示词版本、命中重复词）；
  - 「删除」→ `PATCH hidden`；顶部筛选勾选「显示已隐藏」后可「恢复」；
  - 隐藏状态用角标 `已隐藏`。
- 首屏 120 张、滚动到底自动追加（`IntersectionObserver`），硬上限按 `hasMore`。

### 4.4 加载与骨架

| 时机 | 骨架 | 失败 |
| --- | --- | --- |
| 快照列表拉取中 | 6 个灰卡 shimmer | 「加载失败 [重试]」 |
| 生成历史拉取中 | 现有 `createPlaceholder` 风格灰块 | 「加载失败，已显示本地缓存」 |
| 应用快照中 | 右上角进度条 + 画布 `pointer-events:none` | 结束时 toast「已应用，N 条提示」 |

### 4.5 文案（逐字，供 `test-ai-ui-contract.cjs` 比对）

| key | 文案 |
| --- | --- |
| 离线角标 | `离线·本地暂存` |
| 离线面板条 | `服务端不可用 · 只读缓存` |
| 保存失败 | `服务端不可用，已暂存本地，恢复后自动补传` |
| 补传成功 | `已同步 {n} 条` |
| 迁移提示 | `已迁移 {n} 条旧快照` |
| 空间不足 | `磁盘空间不足，本张图片仅保留 15 分钟` |
| 原图缺失 | `原图缺失` |
| 快照删除确认 | `删除快照「{name}」？此操作不可撤销，建议先导出。` |
| 清空确认 | `清空全部快照不可恢复。请输入「清空」确认` |

---

## 5. 文件级改动清单

### 现有文件

| 文件 | 改动 | 风险 |
| --- | --- | --- |
| `index.html` | 新增 5 个 `<script>`；顶栏项目选择器；快照面板筛选条；AI 面板「生成历史」折叠区 | 脚本顺序错误 → `test-ai-ui-contract.cjs` 的「脚本顺序」断言会抓到 |
| `js/main.js` | `moduleSpec()` 增 5 项；`boot()` 步骤 3–9 接线；`handlers` 中快照相关 6 个方法改调 `historyStore`；`addPattern/removePattern` 包 `withHistory` | `boot()` 变长易漏 `try/catch`：整段用 `await bootDb()` 包裹并内部 try |
| `js/ai.js` | `restoreResults` 分页；`removeResult` 改隐藏；`aiMeta` 增字段；缩略图回传 | `ai.results` 结构不变 |
| `js/ui.js` | `renderSnapshots` 虚拟化 + 分组；`buildSnapshotRows` 修复；新增 `renderHistoryPanel`、`renderProjectSelect`、`setConnState` | 新增函数需加入 `NS.ui` 导出（`ui.js:3009` 附近） |
| `js/help-content.js` | `ai` 条目补「生成历史 / 提示词溯源」；新增 `storage` 条目（数据目录、备份、恢复） | `test-help-coverage.cjs` 会校验帮助条目与 UI 元素对应 |
| `css/style.css` | 选择器、角标、筛选条、虚拟容器、骨架 | — |
| `test-boot-smoke.cjs` / `test-dom-id-contract.cjs` | 新增模块与 id 的期望 | 属契约升级，同提交更新 |

### 新增文件

| 文件 | 说明 |
| --- | --- |
| `js/db-client.js` | §2.1 |
| `js/history-store.js` | §2.2 |
| `js/image-cache.js` | §2.3 |
| `js/sha256.js` | §2.4 |
| `test-db-client.cjs` | 桩 `fetch` 覆盖超时/重试/入队/补传 |
| `test-ui-history-panel.cjs` | DOM 桩覆盖虚拟滚动窗口计算与分组 |

---

## 6. 性能预算（前端）

| 场景 | 规模 | P50 | P95 | 判据 |
| --- | --- | --- | --- | --- |
| `boot` 到渲染器可用（含 DB 探测） | 冷启动 | ≤ +120ms | ≤ +300ms | 超过 +300ms 判失败（`perf-hud` 标 `boot-db`） |
| 快照列表首屏 | 500 条 | ≤ 30ms | ≤ 80ms | 虚拟化后只渲染 ≤ 24 卡 |
| 快照列表滚动帧 | — | 16.7ms | 20ms | 掉帧 > 3 帧/秒 判失败 |
| 生成历史首屏 | 120 卡 | ≤ 180ms | ≤ 400ms | — |
| 应用快照 | 20 图案 / 8 文本层 | ≤ 900ms | ≤ 2000ms | 超 2000ms 走分帧重建 |
| Blob 缓存内存 | — | — | ≤ 64MB | `evictTo` 后 `performance.memory` 可用时校验 |

---

## 7. 验收与风险

### 7.1 验收

| 测试 | 断言要点 | 数量下限 |
| --- | --- | --- |
| `test-db-client.cjs` | ①超时 4s 触发；②写请求失败入队且 body 无二进制；③`flushPending` 成功后清队；④队列 50 上限丢弃最旧；⑤`available` 状态机；⑥`uploadAsset` > 20MB 直接拒绝不发请求 | ≥ 20 |
| `test-ui-history-panel.cjs` | ①虚拟窗口计算（滚到顶/中/底）；②分组折叠；③「显示已隐藏」切换；④提示词弹窗三块文本存在 | ≥ 12 |
| `test-ai-ui-contract.cjs`（存量） | 文案逐字、脚本顺序、帮助一致性 | 57 + 新增 |
| `test-boot-smoke.cjs`（存量） | 模块清单校验通过 | 29 + 5 |

### 7.2 风险

| 风险 | 触发信号 | 缓解 | 兜底 |
| --- | --- | --- | --- |
| `boot()` 因 DB 慢启动变卡 | `boot-db` > 300ms | DB 探测 `Promise.race(1000ms)`，不阻塞渲染器 | 直接跳过 DB 初始化，后台重试 |
| 虚拟滚动与现有点击事件冲突 | 卡片点击错位 | 用 `data-snap-id` 委托，不用闭包绑定 | 关闭虚拟化（> 50 条才开） |
| `test-boot-smoke` / `test-dom-id-contract` 因新增模块失败 | 测试红 | 同 PR 更新期望值并记录 | — |
| `localStorage` 队列超配额 | `QuotaExceededError` | 队列只存文本、上限 50 | 丢最旧 + toast |
| 离线时用户以为已保存 | 卡片显示「待同步」 | 文案 + 角标；浏览器关闭前 `sendBeacon` 尽力补传 | 下次启动补传 |

---

## 8. 待主控确认（本域）

| # | 事项 | 默认建议 | 拍板人 |
| --- | --- | --- | --- |
| U-Q1 | 项目选择器放顶栏还是侧栏 | **顶栏**（侧栏已满） | 主控 |
| U-Q2 | 生成历史与 AI 生成结果是否合并成一块 | **合并**（同一 `ai-results` 容器，历史=全部，生成结果=最前 2 批） | 主控 |
| U-Q3 | 自动存稿是否在 UI 中可关闭 | **可见但默认开**；关闭后 `beforeunload` 仍会存一次 | 主控 |

---

## 附：对接锚点

| 锚点 | 位置 |
| --- | --- |
| 脚本清单 | `index.html:1700-1754` |
| 模块校验清单 | `js/main.js:4822-4843` |
| `boot()` | `js/main.js:4884-4939` |
| `handlers.onSaveSnapshot … onImportSnapshots` | `js/main.js:4701-4788` |
| 快照面板渲染 | `js/ui.js:1598-1633`、`:1728-1752` |
| 快照面板开关持久化 | `js/ui.js:1975-2010`、`:2254` |
| 面板按钮绑定 | `js/ui.js:2958-2961` |
| `NS.ui` 导出表 | `js/ui.js:3009` |
| AI 结果渲染 | `js/ai.js:681-722` |
| AI 生成历史渲染入口 | 新增于 `js/ai.js` 末尾 `NS.ai.init` 内 |
| 帮助条目 | `js/help-content.js` 的 `ai` 模块 |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-08 | 首版：4 个前端模块契约、启动降级序列、三个面板 UI 结构、逐字文案、性能预算 |
