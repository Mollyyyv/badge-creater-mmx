# 02 · 快照完善（完整项目文档 / 保存 / 还原 / 迁移 / 导入导出）

> 文档状态：v1.0（可评审）
> 定位：承接总册第 3 章 `SnapshotDocV2` 与第 5 章「问题 2/3/6/7」的可实现投影
> 范围：只定义快照文档结构、采集、还原、迁移与导入导出；**本文件不改任何应用代码**
> 与总册关系：本册的字段清单是总册 §3.1 `SnapshotDocV2` 的**逐字段实现说明**，不得增删字段语义

---

## 0. 结论先行

1. 现状快照的两大缺陷是**「字段不全」（缺 `textShadow/lightAnim/textMatOn`、`fill.color` 未归一）**与**「还原路径会静默换图」（`main.js:630` 的 `matches` 快速路径 + `buildPatternItem` 重解析）**。
2. 快照文档升级为 **docVersion 2**，图案原文按**内容寻址（sha256）** 与快照关联；保存时**强校验** `svgSha256`，缺失即拒绝，杜绝"静默存坏"。
3. 还原改为**唯一路径**：按 `doc.patterns` 顺序全部重建，**移除**「长度相等 + svgSig 相同」的快速路径（它只在"图案完全没变"时有意义，而那种情况重建代价极小）。
4. 快照应用是**原子替换**：`history.clear()` + 严格默认值填充，不再"部分来自快照、部分来自当前"。
5. 旧快照自动迁移，**迁移前自动导出一份 JSON**；导入导出格式=`快照包 v2`（含 doc + 图案原文 + 可选图片）。

---

## 1. 现状基线（逐条带代码位置）

| # | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| S1 | `captureParams()` 采集 34 项参数（含图案 `svgText`） | `js/main.js:529-587` | **缺** `state.textShadow`（`main.js:25-33`）、`state.lightAnim`（`main.js:110`）、`state.textMatOn`（`main.js:108`） |
| S2 | `patternItems[]` 存 `fill.color` 原样 | `js/main.js:567` | `fill.color` 运行时可能是**状态对象**（非 `'#rrggbb'`），恢复后 `applyPaint` 取色不一致 |
| S3 | 还原仅在 `matches` 时逐项回放 | `js/main.js:630-631` | `matches = 长度相等 && 每项 id 与 svgSig 都相等`；保存后只要增加/删除/替换过任何图案，就整体走重建分支 |
| S4 | 重建分支 `buildPatternItem(sp.svgText, …)` | `js/main.js:646-665` | 重建后 `it.id = sp.id`，但 `svgSig` 由新解析结果决定；若 `svgText` 含区域编辑改写版，几何会变，且**无任何提示** |
| S5 | 缺字段时保留当前值 | `js/main.js:601-684`（`p.mat.key \|\| gold`、`p.base.shape \|\| 'circle'`、`if (p.renderMode)`…） | 结果不可判定：部分来自快照、部分来自当前 |
| S6 | 应用快照不清撤销栈 | `js/main.js:4719-4724` | 应用后 `Ctrl+Z` 只回滚文本层，图案不回滚 → 状态撕裂 |
| S7 | 新增/删除图案不入撤销 | `js/main.js:3678-3699 addPattern`、`main.js:482-500 removePattern` | 删除图案不可撤销；与快照比对本就容易丢东西 |
| S8 | 快照明细的 AI 行恒空 | `js/ui.js:1679-1680` 读 `p.aiMeta` | 快照根对象没有 `aiMeta`；字段在 `patternItems[i].aiMeta`（`main.js:555`） |
| S9 | 快照库全塞 `localStorage`（含 base64 缩略图） | `js/main.js:518-526`、`:4704`（160px PNG dataURL） | 5MB 配额；3–5 条带缩略图即可能写失败（写失败被吞掉：`main.js:525 catch`） |
| S10 | 保存失败静默 | `js/main.js:525` | 用户以为存上了，实际没有 |
| S11 | 导入旧格式快照可直接进内存 | `js/main.js:4759-4788` | 不做字段校验，坏快照会污染列表、应用时部分生效 |
| S12 | 快照导出 `{version:1, snapshots}` | `js/main.js:4747` | 不含图案原文以外的任何可追溯信息（无 AI 元数据增强、无项目概念） |

---

## 2. 数据模型（SnapshotDocV2 逐字段说明）

### 2.1 结构与默认值

`js/snapshot-doc.js`（浏览器 IIFE）+ `server/ai/db/doc.js`（Node），**同一份源文件**通过 UMD 薄壳双端导出：

```js
/* 文件头 */
(function (root, factory) {
  const API = factory();
  if (typeof module === 'object' && module.exports) module.exports = API;
  if (root && root.Badge) root.Badge.snapshotDoc = API;
})(typeof window !== 'undefined' ? window : null, function () { /* … */ return API; });
```

导出的 API：

```ts
VOID = 2;                                                  // 当前 docVersion
createEmptyDoc(): SnapshotDocV2                            // 全部字段取 defaultState() 默认值
upgradeDoc(raw: unknown, opts?: {hasher?: (s:string)=>string}): {doc: SnapshotDocV2, warnings: string[], dropped: string[]}
summarize(doc: SnapshotDocV2): SnapshotSummary             // 列表用的轻量摘要
collectAssets(doc: SnapshotDocV2): Array<{assetId, role}>  // 去重后的二进制引用
normalizeFillColor(v: unknown): string | null              // 归一规则（§2.3）
HISTORY_KEYS: string[]                                     // 进撤销栈的字段子集（§5.4）
```

### 2.2 字段 ↔ 现有 `state` 映射

| `doc` 字段 | 来源 | 默认值（`defaultState()`） | 备注 |
| --- | --- | --- | --- |
| `mat` | `state.mat`（`main.js:14`） | `{...PRESETS.gold, key:'gold'}` | `key` 必须存在于 `NS.materials.PRESETS`，否则回落 `gold` + warn |
| `tex` | `state.tex`（`:18`） | `{type:1,scope:0,density:10,depth:2.2,blur:0.35,angle:30,falloff:0.7}` | 7 字段全量 |
| `layers` | `state.layers`（`:19-22`） | 见源码 | 7 字段全量 |
| `light` | `state.light`（`:23`） | `{px:-0.35,py:-0.35,intensity:1.4,color:[1,1,1],ambient:0.4,fill:0.5}` | `color` 为 0..1 数组 |
| `base` | `state.base`（`:66-72`） | `{enabled:false,shape:'circle',borderWidth:60,borderMaterial:'gold',fillColor:[0.5,0.38,0.84]}` | — |
| `patterns[]` | `state.patternItems`（`:551-572` 升级） | `[]` | 顺序 = z，`[0]` 最底 |
| `activePatternId` | `state.activePatternId` | `null` | 不存在时回落栈顶 |
| `patternGroupTransform` | `:574` | `{x:0,y:0,scale:1,rotation:0}` | — |
| `baseTransform` | `:575` | `{x:0,y:0,scale:1.2,rotation:0}` | — |
| `layerMode` | `:576` | `'pattern'` | 枚举 4 值 |
| `baseVisible` / `unlit` / `baseDebug` | `:577-579` | `true` / `false` / `0` | — |
| `clipMode` | `:580` | `'solid'` | 枚举 3 值 |
| `lineArt` | `:581` | `{enabled:true,boost:1,relief:0.35}` | — |
| `renderMode` | `:582` | `'auto'` | — |
| `textLayers` | `NS.textLayers.serialize(state.textLayers)`（`:584`） | `[]` | 1:1，未知字段原样保留 |
| `textVisible` | `:585` | `true` | — |
| **`textMatOn`** | `state.textMatOn`（`:108`） | `true` | **新增**（现状漏采） |
| **`textShadow`** | `state.textShadow`（`:25-33`） | `{on:true,maxDist:48,alpha:0.55,color:[.45,.45,.45],offsetX:0,offsetY:0}` | **新增** |
| **`lightAnim`** | `state.lightAnim`（`:110`） | `{on:false,speedDegPerSec:36,seconds:3,fps:24,elevation:0}` | **新增** |
| `assets[]` | 由 `patterns[].aiMeta.assetId` + 文本层中的 `data-asset` 汇总 | `[]` | 去重、按 `role` 标注 |
| `camera` | `NS.renderer.viewCenter()` + 当前 zoom | `null` | 【建议】P2 再做；恢复后仅 `renderer.fit()` 之外的软恢复 |

### 2.3 `fill.color` 归一规则（解决 S2）

```
输入 v：
  v === 'none'                     → 'none'
  /^#[0-9a-fA-F]{6}$/.test(v)      → 小写化后返回
  对象且 typeof v.color === 'string' → 递归 normalizeFillColor(v.color)
  对象且 v.mode === 'none'         → 'none'
  其它（状态对象含 RGB 数组）        → 取 rgbToHex 结果；取不到 → null
输出：'#rrggbb' | 'none' | null（null = 跟随自动配色，由 fill.auto 决定）
```

验收：`test-snapshot-doc.cjs` 对 6 类输入逐一断言；`null` 时恢复后 `applyPaint()` 结果与保存前一致（doc 往返深比较相等）。

### 2.4 摘要 `summarize()`

```ts
{
  materialKey: doc.mat.key,
  baseShape: doc.base.enabled ? doc.base.shape : 'off',
  clipMode: doc.clipMode,
  patternCount: doc.patterns.length,
  textCount: doc.textLayers.length,
  boxCount: sum(textLayers[].boxes.length),
  sizeBytes: Buffer.byteLength(JSON.stringify(doc))
}
```
生成在服务端 `POST /api/snapshots` 内，一次 O(n) 扫描，n ≤ 20 图案。

---

## 3. 关键流程

### 3.1 采集（`captureProjectDoc()`，`js/main.js`）

| 步骤 | 做什么 | 实现要点 | 失败降级 |
| --- | --- | --- | --- |
| 1 | 调 `snapshotDoc.createEmptyDoc()` 取默认骨架 | 防止漏字段 | — |
| 2 | 从 `state` 逐字段拷贝（§2.2） | 显式列字段，不用展开 `{...state}`（避免把 `patternItems[].parsed/sdf` 等巨物拷进去） | — |
| 3 | 图案：`state.patternItems.map(p => ({ id, name, source, renderMode, transform, visible, material, materialOverride, tex, matPriorityOverride, fill: {color: normalizeFillColor(p.fill.color), fills:{...p.fill.fills}, auto: p.fill.auto ?? null}, regions: p.regionGraph?.regions.map(r=>({...r})) ?? null, aiMeta, materialMeta }))` | `svgText` **不进 doc**（另走 `patterns` 表 / 导入包正文），doc 只存 `svgSha256` | 缺 `svgText` → 记录到 `dropped`，保存前拒绝（§3.2 步骤 4） |
| 4 | 计算 `svgSha256` | `crypto.subtle.digest('SHA-256')`（`window.isSecureContext` 为真时）；否则 `js/sha256.js`；两者结果必须一致（`test-doc-umd.cjs` 双端比对） | 摘要异常 → 保存失败并 toast |
| 5 | `textLayers`：`NS.textLayers.serialize(state.textLayers)` | 保留 `boxBaked` **不**序列化（与现状一致） | — |
| 6 | 汇总 `assets[]` | 从 `patterns[].aiMeta.assetId` + 文本内容里的 `data-asset="<id>"` 正则抽取，去重 | — |
| 7 | `camera` | 读 `NS.renderer.viewCenter()` 与 zoom；无渲染器则 `null` | — |

### 3.2 保存（`onSaveSnapshot` / 自动存稿）

| 步骤 | 做什么 | 阈值 | 失败降级 |
| --- | --- | --- | --- |
| 1 | 名称弹窗（现状 `NS.ui.openSnapshotNameModal`，`ui.js:1754`） | 默认 `快照 N`（N = 当前项目快照数 + 1） | 取消 → 不保存 |
| 2 | `renderer.captureThumbnailAs('image/jpeg', 0.82, 256)` | 解码前 ≤ 512KB | `null` → 无缩略图照存 |
| 3 | `captureProjectDoc()` | doc_json ≤ 16MB | 超限 → 拒绝 + 提示「减少图案/文本层」 |
| 4 | **本地预校验**（复用 `snapshotDoc.upgradeDoc` 的校验分支） | `patterns.length ∈ [0,20]`、每项 `svgSha256` 64 hex、`textLayers` ≤ 50 层 | 不通过 → 不发起请求，列出全部问题（最多 5 条） |
| 5 | `dbClient.post('/api/snapshots', {idempotencyKey: uuid(), projectId, name, kind, origin:'web', doc, thumbDataUrl, patterns: [{id, name, source, svgText}]})` | 超时 4000ms，重试 1 次 | 失败 → 写 `badge.db.pending` + toast「服务端不可用，已暂存本地，恢复后自动补传」 |
| 6 | 成功后：更新项目 `current_snapshot_id`、刷新列表（本地内存插入）、`ui.renderSnapshotDetail` | — | — |

**自动存稿**（`kind='autosave'`）：`withHistory` 提交后 3000ms 防抖；`beforeunload` 时若 pending 变更 → `navigator.sendBeacon('/api/snapshots/autosave', blob)`；服务端按 `(project_id, doc_hash)` 去重（`uq_snapshots_autosave`），同 hash 直接返回既有；写入后 `pruneAutosaves(projectId, 30)`。

### 3.3 还原（`restoreProjectDoc(doc, opts)`，替换 `applySnapshotParams`）

| 步骤 | 做什么 | 实现要点 | 失败降级 |
| --- | --- | --- | --- |
| 1 | 隔离当前状态 | 调用方先 `autosave` + 新建项目分支（总册 §4.3 步骤 3） | 询问用户继续/取消 |
| 2 | `const {doc: d, warnings} = snapshotDoc.upgradeDoc(raw)` | 严格模式：缺字段 → 默认值 + warn | warnings 汇总 toast（≤3 条） |
| 3 | 清派生缓存 | `state.boxBaked={}; boxPrev={}; boxVersion={}; textAtlas=null; boxVersion…`（与现状 `main.js:689-692` 同） | — |
| 4 | **图案全量重建** | `state.patternItems = d.patterns.map(sp => { const it = buildPatternItem(svgTextOf(sp.svgSha256), sp.name, sp.source, sp.aiMeta \|\| sp.materialMeta, sp.renderMode); if (!it) return null; it.id = sp.id; it.svgSig = svgSig(svgText); Object.assign(it.transform, sp.transform); it.visible = sp.visible; it.material = sp.material; it.materialOverride = sp.materialOverride; it.tex = sp.tex; it.matPriorityOverride = sp.matPriorityOverride; it.fill = {color: sp.fill.color, fills: {...sp.fill.fills}, auto: sp.fill.auto, history: []}; if (it.regionGraph && sp.regions) 按 id 合并; return it; }).filter(Boolean)` | 单图案解析失败 → 跳过 + warn「图案 <name> 无法重建」；**数量核对**：重建数 ≠ doc 数 → 明确提示 |
| 5 | `state.activePatternId` 校正（不存在 → 栈顶） | — | — |
| 6 | 文本层 | `NS.textLayers.deserialize(d.textLayers)` → 清缓存 → 逐层 `refreshTextLayer(id, true)` → `syncTextPass()` | 单层失败 → `visible=false` + warn |
| 7 | 其它参数 | `mat`（`NS.materials.sanitize`）、`tex`、`layers`、`light`、`base`、`baseTransform`、`patternGroupTransform`、`layerMode`、`baseVisible`、`unlit`、`baseDebug`、`clipMode`、`lineArt`、`renderMode`、`textVisible`、`textMatOn`、`textShadow`、`lightAnim` | — |
| 8 | 重渲染 | `rebuildSdf()` → `applyRegionTextures()` → `NS.ui.resetAll()` → `sync({immediate:true})` | — |
| 9 | 原子化收尾 | `history.clear()`；`NS.ui.updateLayerStack/updateLayerBar/updateFill/updateTextPanel` | — |
| 10 | 图片就位 | 对 `doc.assets` 逐个 `imageCache.get(assetId, uri)` → `blob:` URL；文本内容中 `data-asset` 替换 | 410 → 缩略图占位 + 角标「原图缺失」 |

**为什么移除快速路径**：现状 `main.js:630` 的 `matches` 只有在「图案完全没动」时才为真，此时代价与重建相同；而它为假时走重建却**不检查 id 唯一性/顺序**，是"应用快照后图案顺序变了"的隐患。统一走重建后，顺序 = `doc.patterns` 顺序，可判定。

### 3.4 删除 / 清空

| 操作 | 行为 | 二次确认 |
| --- | --- | --- |
| 删除单条 | `DELETE /api/snapshots/:id`（级联删 `snapshot_patterns`；`patterns` 按引用计数不删） | `window.confirm('删除快照「name」？此操作不可撤销，建议先导出。')` |
| 清空全部 | 逐条删除（前端循环，最多 200 条/次），失败中断并提示已完成条数 | 需输入 `清空` 二字 |
| 自动存稿清理 | 服务端 `pruneAutosaves` | 自动 |

### 3.5 旧快照迁移（`js/history-store.js`）

| 步骤 | 做什么 | 阈值 | 失败降级 |
| --- | --- | --- | --- |
| 1 | 读 `localStorage['badge.snapshots']` 与 `badge.snapshots.migrated` 标记 | 无标记才执行 | 解析失败 → 备份原串到 `badge.snapshots.broken` 后跳过 |
| 2 | **先导出** `徽章快照库-迁移前-YYYYMMDD-HHmm.json`（现状 `onExportSnapshots` 的格式 `{version:1, snapshots}`） | 无快照则跳过 | 下载被拦截 → 提示用户手动点「导出」后重试迁移 |
| 3 | 对每条：`upgradeDoc(params)` → 生成 `SnapshotDocV2`；`patterns[]` 从 `params.patternItems[].svgText` 提取 | 单条失败 → 记 `failed[]` 继续 | 失败条目保留在 `localStorage`，不清除 |
| 4 | `POST /api/snapshots/bulk-import`（新增路由，01 册 §3 补充：`{items:[{legacyId, name, time, thumbDataUrl, doc, patterns}]}`，服务端逐条事务、`legacy_snapshot_id` 幂等） | ≤ 200 条/请求 | 部分失败 → 返回 `{ok, failed:[{legacyId, reason}]}` |
| 5 | 全部成功 → 写 `badge.snapshots.migrated=<ISO>`，把原键改名为 `badge.snapshots.archived`（**不删除**，保留 30 天后由用户手动清理） | — | 有失败 → 不写标记，下次启动重试（幂等键保证不重复） |

### 3.6 导入 / 导出（快照包 v2）

**导出单条**（`GET /api/snapshots/:id/export`）：

```json
{
  "format": "badge.snapshot.pkg",
  "version": 2,
  "exportedAt": "2026-12-08T…",
  "snapshot": { "id", "name", "kind", "note", "tags", "createdAt", "summary" },
  "doc": { /* SnapshotDocV2，assets[] 保持引用形态 */ },
  "patterns": [ { "sha256": "…", "name": "AI生成线稿.svg", "source": "ai-generate", "svgText": "<svg…" } ],
  "embeds": [ { "assetId": "ast_…", "mime": "image/jpeg", "sha256": "…", "base64": "…" } ]
}
```
`embeds` 默认**为空**（`?embed=1` 才内嵌，单文件上限 50MB，超出则 `413` 并提示改用「不内嵌 + 手动拷贝 `server/data/images`」）。

**导入**（`POST /api/snapshots/import`）：
1. 校验 `format === 'badge.snapshot.pkg'`、`version === 2`；
2. `doc` 过 `upgradeDoc`；`patterns[]` 按 `sha256` upsert；
3. `embeds[]` 逐条 `putAsset`（已存在同 sha 则复用）；
4. 导入的 `assetId` 在本机不存在时**改写**为 `embeds` 中的新 id（URL 失效自愈）；
5. 全部成功 → 返回新 `SnapshotMeta`；任一失败 → 整体事务回滚（`10008` + 失败原因）。

**导出全部**：`GET /api/snapshots/export-all?projectId=` 返回 `{format:'badge.snapshotlib', version:2, items:[…pkg…]}`（不内嵌图片）。兼容现状：前端仍可读旧 `{version:1, snapshots}`（走 §3.5 步骤 3 的同一 `upgradeDoc`）。

---

## 4. 文件级改动清单

### 现有文件

| 文件 | 改动 | 关键函数（签名不变/新增） | 风险 |
| --- | --- | --- | --- |
| `js/main.js` | ①新增 `captureProjectDoc()`；②`applySnapshotParams(p)` → `restoreProjectDoc(doc, opts)`；③`onSaveSnapshot/onApplySnapshot/onDeleteSnapshot/onClearSnapshots/onExportSnapshots/onImportSnapshots` 全部改走 `dbClient`；④`addPattern` / `removePattern` 包 `withHistory`；⑤删除 `SNAPSHOT_KEY` 读写 | `restoreProjectDoc(doc:SnapshotDocV2, opts:{source:'snapshot'\|'import'\|'project'})` | 应用快照期间 `sync()` 多条路径；需禁用交互（`state.exporting` 复用为 `restoring`） |
| `js/ui.js` | ①`renderSnapshots` 虚拟化 + 置顶/标签/自动存稿分组；②`buildSnapshotRows` 修 AI 行（S8）并扩展对比列；③新增「生成历史」面板（04 册）；④新增项目选择器交互 | `renderSnapshots(items, selectedId, opts:{virtual?:boolean})` | 虚拟化会改变现有 DOM 结构 → `test-dom-id-contract.cjs` 必须核对（仅 id 契约，不改 id） |
| `js/renderer.js` | 新增 `captureThumbnailAs(mime, quality, maxSize)`；`captureThumbnail` 保留（内部转调） | `captureThumbnailAs(mime:'image/jpeg'\|'image/png', quality?, maxSize?): string\|null` | 导出路径未变 |
| `js/text-layers.js` | `serialize` 输出增加 `schema` 字段（`{schema: 3}`）仅作标记，`deserialize` 忽略未知 | — | 保持向后兼容 |
| `index.html` | 新增 `<script src="js/sha256.js">`、`js/snapshot-doc.js`（**必须在 `main.js` 之前**）、`js/db-client.js`、`js/history-store.js`、`js/image-cache.js`；快照面板加「筛选 / 标签」控件 | — | 脚本顺序：`snapshot-doc.js` 在 `ui.js` 之后、`main.js` 之前 |
| `css/style.css` | 快照卡虚拟列表容器、标签 chip、离线角标、「原图缺失」角标 | — | — |

### 新增文件

| 文件 | 核心 API | 说明 |
| --- | --- | --- |
| `js/snapshot-doc.js` | §2.1 | 双端同源 |
| `js/history-store.js` | `init({dbClient, storage})`, `listSnapshots()`, `saveSnapshot()`, `applySnapshot()`, `migrateLegacy()`, `isOffline()` | 快照前端缓存与降级 |
| `js/image-cache.js` | `get(assetId, uri)`, `set(assetId, blob)`, `evict(count)` | Blob 缓存（上限 64 MB / LRU） |
| `js/sha256.js` | `sha256Hex(string): string` | `file://` / 非安全上下文兜底 |
| `server/ai/db/doc.js` | 同 `js/snapshot-doc.js` | Node 复用 |
| `server/ai/db/repo.js`（新增部分） | `importPackage()`, `exportPackage()` | 导入导出事务 |

---

## 5. 性能与降级

### 5.1 预算

| 场景 | 规模 | P50 | P95 | 降级档位 |
| --- | --- | --- | --- | --- |
| 采集 doc（20 图案，各 200KB SVG） | — | ≤ 40 ms | ≤ 120 ms | 摘要并行：`Promise.all` 计算 20 个 sha256 |
| 保存（网络 + 写库） | doc 12MB | ≤ 120 ms | ≤ 260 ms | 见总册 §7 |
| 还原（20 图案 + 8 文本层） | — | ≤ 900 ms | ≤ 2000 ms | 分帧重建：每 5 个图案让出一帧（`await raf()`），期间显示进度条 |
| 列表虚拟滚动 | 500 条 | 16ms/帧 | 20ms/帧 | 只渲染可视 24 卡 |

### 5.2 内存

- doc 常驻内存：≤ 16MB（只保留当前项目一个 doc，不缓存历史 doc）。
- Blob 缓存：≤ 64MB，按 LRU 淘汰；`URL.revokeObjectURL` 在淘汰时调用（防泄漏）。

---

## 6. 迁移与兼容

| 输入 | 处理 | 幂等键 |
| --- | --- | --- |
| docVersion 1（无 `docVersion`） | 按 §3.5 规则升级 | — |
| docVersion 2 | 白名单校验后直用 | — |
| docVersion > 2 | 拒绝（`10008`，提示升级客户端） | — |
| 旧 `{version:1, snapshots}` JSON | §3.5 步骤 3 | `legacy_snapshot_id` |
| `badge.snapshot.pkg` v2 | §3.6 导入 | `doc_hash` + `name` 判重（同日同名同 hash 视为重复，返回既有） |

**兼容红线**：`localStorage` 中旧键 `badge.snapshots` **只改名不删除**；`onExportSnapshots` 导出的 `{version:1, snapshots}` 格式**仍可被新版本导入**。

---

## 7. 验收与风险

### 7.1 验收

| 测试 | 断言要点 | 数量下限 |
| --- | --- | --- |
| `test-snapshot-doc.cjs` | ①`createEmptyDoc` 字段全与 `defaultState()` 对齐（逐键）；②`upgradeDoc` v1→v2 补 3 个新字段；③`fill.color` 6 类输入归一；④缺 `svgSha256` → `dropped` + 调用方拒绝；⑤20 项以上 `patterns` 拒绝；⑥`textLayers` 51 层截断；⑦`summarize` 计数正确；⑧往返深比较相等 | ≥ 40 |
| `test-doc-umd.cjs` | 同输入在 Node 与浏览器桩（`vm` 注入假 `window.Badge`）下 `JSON.stringify` 相同 | ≥ 6 |
| `test-snapshot-apply.cjs` | DOM 桩（沿用 `test-ai-frontend.cjs` 风格）跑真实 `main.js`：①应用后 `patternItems.length` 与 doc 相等；②顺序 id 列表相等；③`history.canUndo()===false`；④`fill.color` 归一后的颜色写入 `applyPaint` 的入参；⑤图案解析失败时其余仍还原 + warn | ≥ 15 |
| `test-migrate.cjs` | 见总册 §6.1 | ≥ 12 |
| E2E `scripts/snapshot-e2e.mjs` | 像素差 ≤ 0.1% / SSIM ≥ 0.998 | 1 组图 |

### 7.2 风险

| 风险 | 触发信号 | 缓解 | 兜底 |
| --- | --- | --- | --- |
| 还原后图案数少于 doc（解析失败） | 还原步骤 4 的「数量核对」告警 | 失败图案在 UI 中列出名称与原因 | 从 `patterns` 表重新取原文再试一次 |
| `crypto.subtle` 不可用导致 sha 不一致 | `test-doc-umd` 双端比对失败 | `js/sha256.js` 作为唯一实现（不经 `subtle`）——【建议】直接统一用纯 JS 版，避免双实现 | — |
| 自动存稿过于频繁破坏列表 | `snapshots kind='autosave'` 数量 > 30 | 服务端 `pruneAutosaves` + 去重 | 前端默认折叠自动存稿分组 |
| 虚拟化改变可测 DOM | `test-dom-id-contract` 失败 | 虚拟列表容器保留全部现有 id（`snap-list`/`snap-detail`），只在内部裁剪子节点 | 关闭虚拟化开关（>50 条才启用） |

---

## 8. 待主控确认（本域）

| # | 事项 | 默认建议 | 拍板人 |
| --- | --- | --- | --- |
| S-Q1 | 快照 `camera` 是否纳入 | **纳入但只软恢复**（P2）；不纳入则应用后固定 `fit()` | 主控 |
| S-Q2 | 导出是否默认内嵌图片 | **不内嵌**（图片已在本地磁盘）；P4 再加「自包含包」 | 主控 |
| S-Q3 | 自动存稿条数 | **30** | 主控 |
| S-Q4 | 旧 `badge.snapshots.archived` 保留期 | **30 天**，之后提示用户手动清理（不自动删） | 主控 |

---

## 附：对接锚点

| 锚点 | 位置 | 说明 |
| --- | --- | --- |
| `captureParams()` | `js/main.js:529-587` | 被 `captureProjectDoc()` 取代，保留为内部子步骤 |
| `applyScopeFromSnapshot()` | `js/main.js:591-597` | 保留，步骤 4 中逐图案调用 |
| `applySnapshotParams()` | `js/main.js:599-700` | 改名为 `restoreProjectDoc`，**删除** `:630` 的 `matches` 分支 |
| `captureHistorySnapshot()` | `js/main.js:2375-2415` | 撤销栈契约，不变 |
| `restoreHistorySnapshot()` | `js/main.js:2417-2500` | 撤销栈契约，不变 |
| `buildPatternItem()` | `js/main.js:3622-3675` | 还原时复用；`source='ai-generate'` 时 `aiMeta` 必须传入（`:3644`） |
| `addPattern()` | `js/main.js:3678-3699` | 包 `withHistory('导入图案')` |
| `removePattern()` | `js/main.js:482-500` | 包 `withHistory('删除图案')` |
| `onSaveSnapshot…onImportSnapshots` | `js/main.js:4701-4788` | 全部改走 `dbClient` |
| `buildSnapshotRows()` | `js/ui.js:1676-1726` | 修 `p.aiMeta` → `p.patterns[i].aiMeta` |
| `renderSnapshots()` / `renderSnapshotDetail()` | `js/ui.js:1598-1633` / `:1728-1752` | 虚拟化 + 对比列 |
| `openSnapshotNameModal()` | `js/ui.js:1754-1761` | 不变 |
| `NS.textLayers.serialize/deserialize` | `js/text-layers.js:601,606` | 1:1 保存 |
| `history.clear()` | `js/history.js:108-110` | 应用快照后调用 |
| `renderer.captureThumbnail()` | `js/renderer.js:1334-1349` | 新增 JPEG 版本 |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-08 | 首版：SnapshotDocV2 全字段映射、归一规则、保存/还原/迁移/导入导出流程、12 条现状缺陷定位 |
