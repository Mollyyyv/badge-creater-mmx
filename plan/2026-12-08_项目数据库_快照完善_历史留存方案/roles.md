# 多角色分工与接口契约（项目数据库 / 快照完善 / 历史留存）

> 目的：让本方案拆成多个可并行、可评审、可交接的角色产物。**接口先冻结，实现各自独立**，每天一次 15 分钟同步只对接口与阻塞。
> 前置：全员先读 `00-master.md` §3（数据契约）与 §8（风险）。

---

## 1. 角色与交付物

| 角色 | 代号 | 负责 | 交付物 | **不负责** |
| --- | --- | --- | --- | --- |
| 架构/主控 | **ARCH** | 数据契约冻结、冲突仲裁、阶段门签字、文档一致性 | `00-master.md`、`roles.md`、变更记录 | 写业务代码 |
| 后端·存储 | **BE-DB** | `server/ai/db/*`、迁移、备份工具、仓储 API | `db/index.js`、`migrations/*.sql`、`repo.js`、`scripts/db-*.mjs` | 改前端、改渲染、改提示词工程 |
| 后端·接口 | **BE-API** | `server/server.js` 新路由、`text2image/prefer` 插桩、`store.js` 降级 | 路由实现、`server/ai/history.js`、`asset-memory.js` | 定义表结构（用 BE-DB 的签名）、改 UI 文案 |
| 前端·数据层 | **FE-DATA** | `db-client.js`、`history-store.js`、`image-cache.js`、`sha256.js`、`snapshot-doc.js` | 前端模块 + 单位测试桩 | 改面板布局、改渲染参数 |
| 前端·快照 | **FE-SNAP** | `main.js` 的 `captureProjectDoc / restoreProjectDoc`、快照 UI、迁移 | 快照全链路 | 改生成历史 UI、改数据库层 |
| 前端·历史 | **FE-HIST** | `ai.js` 分页与历史面板、提示词查看器、`js/ui.js` 历史面板 | 生成历史 UI、AI 元数据传递 | 改快照文档结构、改撤销栈 |
| QA | **QA** | 测试矩阵、回归基线、像素比对脚本、阶段门证据 | `test-db-*.cjs` 等全部新测试、`scripts/snapshot-e2e.mjs` | 修业务代码（只提 bug 与最小复现） |
| 文档/帮助 | **DOC** | README、`help-content.js`、`实施状态.md` | 文档更新 | 改功能行为 |

---

## 2. 接口契约（先冻结，再并行）

### 2.1 BE-DB → 全员

```ts
/* server/ai/db/index.js */
open(opts?): Db
interface Db {
  handle: DatabaseSync;          // 仅 repo.js 可用
  tx<T>(fn:()=>T): T;
  selfCheck(): {ok:boolean, detail:string};
  backup(tag:string): {file:string, bytes:number};
  close(): void;
  path: string;
  version(): number;             // 必须 = 3
}

/* server/ai/db/repo.js —— 全部同步函数，失败抛 {code, msg, http} */
createProject(input:{title?:string}): Project
getProject(id:string): Project|null
listProjects(opts?:{status?, limit?, offset?}): {items:Project[], total:number}
updateProject(id:string, patch:{title?,status?,currentSnapshotId?,expectedRev?}): Project
createSnapshot(input:{projectId?:string, name:string, kind:'manual'|'autosave'|'checkpoint',
                     origin:'web'|'import'|'legacy-migrate', doc:SnapshotDocV2,
                     patterns:{id?:string,name:string,source:string,svgText:string}[],
                     thumbDataUrl?:string|null, note?:string, tags?:string[],
                     legacySnapshotId?:string|null}): SnapshotMeta
getSnapshot(id:string, opts?:{includeDoc?:boolean}): (SnapshotMeta & {doc?:SnapshotDocV2, patterns?:PatternRecord[]})|null
listSnapshots(opts?:{projectId?, kind?:'manual'|'autosave'|'checkpoint'|'visible', limit?, offset?, q?}): {items:SnapshotMeta[], total:number}
patchSnapshot(id:string, patch:{name?,note?,tags?,pinned?}): SnapshotMeta
deleteSnapshot(id:string): boolean
pruneAutosaves(projectId:string, keep:number): number
upsertPattern(input:{svgText:string, source:string, name:string, assetId?:string|null}): PatternRecord
putAsset(input:{buffer:Buffer, mime:string, source:string, meta?:object}): AssetMeta
getAsset(id:string): (AssetMeta & {absPath:string})|null
setAsset(id:string, patch:{hidden?:boolean, thumbBase64?:string}): AssetMeta
setAssetHidden(id:string, hidden:boolean): AssetMeta
listAssets(opts?): {items:AssetMeta[], total:number}
diskStats(): {dbBytes:number, imageBytes:number, thumbBytes:number, count:number, free:number}
createInvocation(input:{provider:string, model:string, ip:string, ua:string}): Invocation
finishInvocation(id:string, r:{status:'succeeded'|'failed', httpStatus:number, elapsedMs:number,
                 errorCode?:string|null, errorMsg?:string|null, upstreamRaw?:string|null}): void
createGeneration(input:GenerationRecordInput): GenerationRecord
listGenerations(opts?:{limit?,offset?,projectId?,groupId?,workspaceId?,q?,from?,to?,includeHidden?}): {items:GenerationRecord[], total:number}
setGenerationHidden(id:string, hidden:boolean): GenerationRecord
setPreferred(groupId:string, generationId:string): void
historySummary(): HistorySummary
withIdempotency<T>(key:string|null, method:string, path:string, fn:()=>{status:number, body:any}): {status:number, body:any, replayed:boolean}
appendPrefsEvent(ev:object): void
```

**冻结项**：以上签名中出现的**全部字段名与枚举值**。任何一方需要新增字段，先找 ARCH，在总册 §3.1 加字段后同步四个分册，方可实现。

### 2.2 BE-API → FE-DATA

HTTP 响应一律 `{code:0, msg:'success', data:T}`；错误 `{code, msg, detail?}`。路由清单见 `01-db-core.md` §3.4。
冻结项：**URL 路径、HTTP 方法、`ErrnoEnvelope.code` 取值（10002/10003/10004/10006/10007/10008）、`Envelope.data` 字段（即总册 §3.1 接口）**。

### 2.3 FE-DATA → FE-SNAP / FE-HIST

```ts
NS.dbClient   : §2.1（04 册）
NS.historyStore: §2.2（04 册）
NS.imageCache : { get(assetId, uri): Promise<{blobUrl,fromCache}|null>, put, evictTo }
NS.sha256     : { hex(s:string): string }
NS.snapshotDoc: { VOID, createEmptyDoc, upgradeDoc, summarize, collectAssets, normalizeFillColor, HISTORY_KEYS }
```

调用约束（冻结）：
- `main.js` **只允许**通过 `NS.historyStore.saveSnapshot/applySnapshot/deleteSnapshot` 操作快照；不得直接 `fetch('/api/snapshots')`。
- `ai.js` **只允许**通过 `NS.dbClient`；不得直接读 `localStorage['badge.snapshots']`。
- `history-store.js` **只允许**通过 `NS.dbClient` 发请求；不得直接 `fetch`。

### 2.4 FE-SNAP → QA

```ts
/* 供 E2E / 排障注入（挂在 NS.debug 下，只读） */
NS.debug.db = {
  captureDoc(): SnapshotDocV2,
  applyDoc(doc: SnapshotDocV2): Promise<{ok:boolean, warnings:string[]}>,
  lastApplyReport(): {patternsExpected:number, patternsRestored:number, warnings:string[]},
  exportPngSnapshot(): Promise<Blob>      // 调用现有导出到 Blob（不改 UI）
}
```

---

## 3. 评审门

| 门 | 时点 | 通过条件 | 责任人 |
| --- | --- | --- | --- |
| R0 契约冻结 | P0 开工前 | 本文件 §2 签名经 ARCH 签字；四个分册字段与总册 §3.1 无冲突 | ARCH |
| R1 P0 完成 | 第 3 天 | 总册 G-P0 全通过；`test-db-schema/repo/api/backup` 全绿 | BE-DB + QA |
| R2 快照联调 | 第 6 天 | `test-snapshot-doc` + `test-snapshot-apply` 全绿；SC2/SC3 | FE-SNAP + FE-DATA |
| R3 历史联调 | 第 8 天 | `test-history-api` + `test-history-retention` 全绿；SC4/SC5/SC6 | BE-API + FE-HIST |
| R4 交付前评审 | 第 11 天 | 总册 §9 阶段门全部签字；演示脚本（§10）完整走通 | ARCH |

---

## 4. 冲突解决

| 冲突类型 | 裁决原则 |
| --- | --- |
| 数据契约冲突（字段名/类型/枚举） | **以总册 §3.1 为准**；分册与实现服从；变更必须走 ARCH 并更新变更记录 |
| 视觉 vs 性能冲突 | **先保性能底线**（总册 §7 的 P95 判据）；视觉可降级（骨架、占位、懒加载） |
| 前端 vs 后端对"谁负责生成缩略图"分歧 | 以总册 D3 + 03 册 §3.2 为准（前端生成，服务端只落盘） |
| 实现路线分歧（> 0.5 人日的分叉） | 写 1 页 ADR：背景 / 选项 A/B / 决定 / 代价，放本目录 `adr/`，ARCH 在 R 门拍板 |
| 测试期望值冲突（存量测试需改） | 只允许「契约升级」类修改（如 `status.version 3→4`），需在任务卡写明理由与新旧断言 |

---

## 5. 交接清单

### BE-DB → BE-API

- [ ] `repo.js` 全部函数可 `require` 且用临时目录跑通
- [ ] `open()` 在 `WB_DB_FILE` 指向不存在目录时能自建
- [ ] `Db.version() === 3`
- [ ] 错误对象形状 `{code, msg, http}` 与 01 册 §3.3 一致
- [ ] `test-db-*.cjs` 全绿，输出贴到任务卡

### BE-API → FE-DATA

- [ ] 22 条路由全部可 `curl`（给出示例命令与期望 JSON）
- [ ] `/api/ai/text2image` 的响应体**旧字段全部存在**（对比 `server.js:241-256` 逐字段）
- [ ] 失败分支返回 `code/msg/raw/upstream_code` 与现状一致
- [ ] `GET /api/db/health` 在数据库关闭时也返回 200

### FE-DATA → FE-SNAP / FE-HIST

- [ ] `NS.dbClient` 的 `available` 状态机有单测
- [ ] `NS.snapshotDoc.upgradeDoc` 双端输出一致（`test-doc-umd.cjs`）
- [ ] `NS.sha256` 与 `node:crypto` 结果一致（≥ 6 组）
- [ ] 离线队列补传有单测（`test-db-client.cjs`）

### FE-SNAP / FE-HIST → QA

- [ ] `NS.debug.db.lastApplyReport()` 可用
- [ ] 全部文案与 04 册 §4.5 逐字一致
- [ ] 快照应用后 `history.canUndo() === false`
- [ ] 历史面板分页到底后再滚动不发请求（`hasMore=false`）

---

## 6. 并行与依赖

```
                    ┌─────────────┐
                    │ R0 契约冻结 │  ARCH
                    └──────┬──────┘
           ┌───────────────┼────────────────┬──────────────────┐
           ▼               ▼                ▼                  ▼
    ┌────────────┐  ┌────────────┐   ┌─────────────┐   ┌─────────────┐
    │ BE-DB (3d) │  │FE-DATA(2d) │   │ DOC 帮助(1d)│   │ QA 测试框架 │
    └─────┬──────┘  └─────┬──────┘   └─────────────┘   └──────┬──────┘
          ▼               │                                    │
    ┌────────────┐        │                                    │
    │ BE-API (3d)│        │                                    │
    └─────┬──────┘        │                                    │
          └───────┬───────┴───────────────┐                    │
                  ▼                       ▼                    ▼
          ┌──────────────┐        ┌──────────────┐      ┌────────────┐
          │ FE-SNAP (3d) │        │ FE-HIST (2d) │      │ 回归 + E2E │
          └──────┬───────┘        └──────┬───────┘      └─────┬──────┘
                 └───────────┬───────────┘                    │
                             ▼                                ▼
                     ┌──────────────────────────────────────────┐
                     │ R4 交付评审（演示脚本 10 分钟）            │
                     └──────────────────────────────────────────┘
```

关键路径：**BE-DB → BE-API → FE-SNAP/FE-HIST → QA**。FE-DATA 与 DOC 可并行；QA 的测试框架在 R0 后即可开写（先写桩、后接真实现）。

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-08 | 首版：8 个角色、冻结契约（repo / HTTP / 前端模块 / 调试出口）、5 道评审门、冲突裁决与交接清单 |
