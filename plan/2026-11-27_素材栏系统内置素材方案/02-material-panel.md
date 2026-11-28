# 02 · 素材栏前端（UI + 预览 + 载入）

> 文档状态：v0.1 草案（可评审）
> 定位：承接总册第 4.2/5.1/5.3 章的前端可实现投影
> 范围：只定义 DOM、模块接口、渲染/载入流程、样式、降级与验收；**本文件不改任何应用代码**
> 与总册关系：总册第 3 章字段的唯一可实现映射，字段语义以总册为准

## 0. 结论先行

1. 素材栏作为「源文件」卡内的嵌套折叠区 `.sec.sub`，含「类别 chips + 网格卡片」，不新增侧栏 tab。
2. 新增 `js/materials-library.js`，挂 `NS.materialLibrary = { init(handlers) }`，在 `ui.js/ai.js` 之后、`main.js` 之前加载。
3. 预览 = `<img loading="lazy" src="materials/<catId>/<itemId>.svg">`，浏览器直接栅格化 SVG；点击卡片才 `fetch` 完整 SVG 文本并 `handlers.onFile(...)` 载入。
4. 所有失败（清单 404 / svg 404 / 载入失败）只降级到面板级提示，不白屏、不影响其余面板。
5. 复用现有 `handlers.onFile(text, name, source, meta)` 签名，`source='builtin-material'`，`meta={categoryId,materialId,name}`，主控侧写入 `state.materialMeta`。

## 1. 现状基线

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 源文件面板 | `<details data-panel="src">` 含 dropzone/file-info/svg-thumb/按钮 | `index.html:992-1007` | 无内置素材入口 |
| 载入链路 | `handlers.onFile → loadSvg` 全量就绪 | `main.js:2610 / 2415` | 可直接复用 |
| 缩略图机制 | `setThumb` 用 Blob URL 展示当前 SVG | `ui.js:1347-1358` | 素材卡缩略图可用 `<img src>` 直读静态 SVG |
| 折叠卡样式 | `.sec.sub` 嵌套卡已定义 | `style.css:681-683` | 素材栏嵌套卡可复用 |
| 脚本加载顺序 | 依赖序在 `index.html:1612-1652` | — | 新模块插 `ai.js`(1651) 之后、`main.js`(1652) 之前 |

## 2. 数据模型（本域结构体 + 与总册映射）

本域内存态：

```ts
interface LibraryState {
  manifest: MaterialManifest | null;   // = 总册 3.1，唯一真源
  categoryId: string | null;           // 当前筛选；null = 全部
  activeId: string | null;             // 当前载入的 item.id（选中态高亮）
  loadingId: string | null;            // 载入中的 item.id
}
```

映射表（前端消费 → 总册字段）：

| 前端用途 | 总册字段 | 消费点 |
| --- | --- | --- |
| 类别 chips | `categories[].id / label / order` | 渲染 `#material-cats` |
| 卡片缩略图 | `materials[].svg` | `<img src>` |
| 卡片名称 | `materials[].name` | 卡片标题 + `onFile` 的 name |
| 载入 | `materials[].svg` + `id/category/name` | `fetch(svg)` → `onFile` |

## 3. 关键流程

### 3.1 初始化

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 拉清单 | `fetch('materials/manifest.json')`，校验 `version===1`，内存缓存 | 404/非 JSON/版本不符 → `#material-grid` 显示「素材库加载失败/版本不兼容」，隐藏类别区 |
| 2 | 渲染类别 chips | 「全部」+ `categories` 按 `order` 排序 | 空 categories → 显示「暂无素材」 |
| 3 | 渲染网格 | 全部卡片（默认 `categoryId=null`），`<img loading="lazy">` | 逐卡 `<img>` onerror 灰显占位 |

### 3.2 点击载入

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 选中 | 卡片进入 `loadingId` 态 + 禁用再点 | — |
| 2 | 取 SVG | `fetch(item.svg)` → `text()` | 404/网络 → toast「素材加载失败」+ 恢复卡片态 |
| 3 | 载入 | `handlers.onFile(svgText, item.name, 'builtin-material', {categoryId, materialId, name})` | `loadSvg` 失败走既有 toast（`main.js:2422` 等） |
| 4 | 高亮 | 成功后设 `activeId=item.id`，重绘 chips/卡片选中态 | 失败不设 activeId |

### 3.3 阈值表（UX 参数）

| 参数 | 值 | 说明 |
| --- | --- | --- |
| 网格列数 | 3（面板宽约 280px） | 缩略图约 80px |
| 缩略图比例 | `aspect-ratio:1` | 与 `svg-thumb` 白底一致（总册 Q4 默认） |
| 懒加载 | `loading="lazy"` + 首屏只渲染可见 | 总册 D6 |
| fetch 超时 | 无（本地静态，靠 onerror/异常） | 保持简单 |

## 4. 文件级改动清单

### 新增文件

| 文件 | 核心 API | 说明 |
| --- | --- | --- |
| `js/materials-library.js` | `NS.materialLibrary.init(handlers)` | 面板逻辑全在此 |

### 现有文件

| 文件 | 改动 | 函数签名 | 风险 |
| --- | --- | --- | --- |
| `index.html` | 「源文件」`svg-thumb` 后插素材栏 `<details class="sec sub" id="material-library" open>`；`1651` 后加 `<script src="js/materials-library.js">` | — | 低（纯增 DOM） |
| `css/style.css` | 增 `.mat-cats/.mat-chip/.mat-chip.active/.mat-grid/.mat-card/.mat-card.active/.mat-card.loading/.mat-thumb/.mat-name/.mat-empty` | — | 低 |
| `js/main.js` | `defaultState()` 增 `materialMeta:null`；`loadSvg` 写 `materialMeta`；`onReset` 生命周期与 aiMeta 一致 | `loadSvg(text,name,source,aiMeta)` 保持；内部新增 materialMeta 处理 | 中（触及状态契约，需回归） |
| `js/help.js` | `HELP.source` 的 `how/mis` 补一句「素材栏点选即载入」 | — | 低 |

> `main.js` 的 `handlers.onFile(text,name,source,aiMeta)` 参数名是 `aiMeta`，对内置素材建议把第 4 参命名为 `meta`（或复用 aiMeta 位承载 materialMeta）；为避免歧义，**决策**：`onFile(text, name, source, meta)` 第 4 参为通用元数据，`loadSvg` 内按 `source` 分流写入 `aiMeta`（source=ai-generate）或 `materialMeta`（source=builtin-material）。此为最小签名兼容改动。

## 5. 性能与内存预算

| 场景 | P50 | P95 | 降级档位 |
| --- | --- | --- | --- |
| 清单 + 首屏渲染 | < 150ms | < 300ms | 超预算 → 分页/只渲染首屏 12 卡（懒加载已覆盖） |
| 点击→载入完成 | < 1.5s | < 4s | 超 1.2 倍 → 排查 SDF 复杂度（总册 R2） |
| 面板内存 | 清单 ~10–20KB + 栅格化缩略图 | — | 完整 SVG 仅当前一份（`state.svgText`） |

## 6. 迁移与兼容

- 不迁移旧数据：素材库纯新增，`svgSource` 新枚举值不破坏旧快照（旧快照 `svgSource` 仍为 `local-upload/ai-generate`）。
- 兼容红线：`handlers.onFile` 4 参签名保持兼容（既有 `ai.js` 调用 `onFile(svg, name, 'ai-generate', aiMeta)` 与 `onFile(svg, svgName, 'raster-import', null)` 不变）。
- 无后端时：`manifest.json` 404 → 素材栏占位提示，不阻断（总册 4.2 降级）。

## 7. 验收与风险

### 验收

| 编号 | 断言 |
| --- | --- |
| B1 | 展开「源文件」可见「素材（内置图案库）」，含「全部 + 10 类」chips |
| B2 | 每类卡片数 = manifest 对应 `count`；缩略图 `img.naturalWidth > 0` |
| B3 | 点「书籍类」仅剩 11 卡；点「全部」恢复 117 卡 |
| B4 | 点任一卡片 → `fetch` 命中 → 画布 `stats.visible > 0`，`state.svgSource==='builtin-material'` |
| B5 | 断网/删 manifest 后：面板占位提示，页面其余功能正常（不白屏） |
| B6 | 既有导入路径（拖拽 SVG/PNG/JPG、内置示例、移除图案）无回归 |

### 风险

| 风险 | 缓解 | 兜底 |
| --- | --- | --- |
| 卡片 404 | `<img onerror>` 灰显 + fetch 失败 toast | 面板不白屏 |
| 状态契约改动回归 | `main.js` 改动点集中、跑回归测试 | 回滚 `materialMeta` 改动 |

## 8. 待主控确认

- Q1（搜索）、Q3（收藏/最近）、Q4（缩略图底色）见总册「待确认」，本册按默认执行。

## 附：与现有代码的对接锚点（速查）

| 锚点 | 位置 |
| --- | --- |
| 源文件卡 | `index.html:992-1007` |
| 脚本加载列表 | `index.html:1612-1652` |
| `handlers.onFile` | `main.js:2610` |
| `loadSvg` | `main.js:2415` |
| `defaultState` | `main.js:12` |
| `onReset` 保留清单 | `main.js:2660-2713` |
| `setThumb` | `ui.js:1347` |
| `.sec.sub` 样式 | `style.css:681` |
| `HELP.source` | `help.js:11-17` |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v0.1 | 2026-11-27 | 初稿 |
