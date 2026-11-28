# P0 任务卡（可直接开工）

> P0 = 资产管线 + 素材栏骨架（止血/最小可用）。P1/P2/P3 见各分册，本文件只列「立即开工、无阻塞依赖」的首批任务。

## P0-1 编写资产生成脚本（总册 5.2 / 01 册）

**目标**：`node scripts/build-materials.cjs` 生成 117 个 SVG + manifest。
**根因**：`server/ai/vectorize.js:105 run()` 已有转 svg 能力，但无离线批处理入口。
**改动文件**：

| 文件 | 改动 |
| --- | --- |
| `scripts/build-materials.cjs` | 新增（唯一编辑入口） |

**步骤**：
1. 写 `CATEGORIES` 显式映射表（10 类 → id/label/order，见 01 册 2 节）。
2. 递归扫描 `图片/素材/**/*.{png,jpg,jpeg}`，按父目录分组、按 order/id 排序。
3. 逐图 `run(buf,{preset:'clean',autoThreshold:true,invert:false})`，try/catch 记 skipped。
4. 质检：`paths>0`；统计 bytes/paths，超 800KB/5000 计 outliers。
5. 落盘 `materials/<catId>/<itemId>.svg`（id = catId + '-' + md5(相对路径).slice(0,8)）。
6. 写 `materials/manifest.json`（`version:1`，字段见总册 3.1）。
7. 幂等：`generatedAt` 取源目录最新 mtime（`--now` 可覆盖）。

**验收**：A1–A5（01 册 7）。

## P0-2 生成资产并入库（总册 S1–S4）

**目标**：产出并提交 `materials/**`。
**根因**：依赖 P0-1。
**改动文件**：`materials/manifest.json` + `materials/<catId>/*.svg`（生成产物）。

**步骤**：
1. 运行 `node scripts/build-materials.cjs`。
2. 核对 stdout `total=117 skipped=0`；抽查 3 个 SVG 含 `<svg`+`viewBox`。
3. `git add materials/` 提交（`package.json` 无新依赖）。

**验收**：S1–S4；`test-materials.cjs`（见 P0-5）通过。

## P0-3 素材栏 DOM + 样式（总册 5.1）

**目标**：源文件卡内出现素材栏骨架。
**根因**：`index.html:992-1007` 源文件卡无内置素材入口。

**改动文件**：

| 文件 | 改动 |
| --- | --- |
| `index.html` | `svg-thumb` 后插 `<details class="sec sub" id="material-library" open>`（含 `#material-cats` + `#material-grid`）；`1651` 后加脚本标签 |
| `css/style.css` | 增 `.mat-cats/.mat-chip/.mat-grid/.mat-card/.mat-thumb/.mat-name/.mat-empty` |

**步骤**：
1. 插入嵌套卡 DOM（类别 chips 容器 + 网格容器 + 空态占位）。
2. 写 3 列网格样式；缩略图 `aspect-ratio:1; object-fit:contain` 白底；选中态 `.active`、载入态 `.loading`。
3. 加 `<script src="js/materials-library.js">` 于 `ai.js` 之后、`main.js` 之前。

**验收**：B1（02 册 7）。

## P0-4 素材栏逻辑模块（总册 5.1 / 02 册）

**目标**：拉清单、渲染类别+网格、点击载入。
**根因**：`handlers.onFile → loadSvg` 已就绪（`main.js:2610/2415`），缺面板逻辑。

**改动文件**：

| 文件 | 改动 |
| --- | --- |
| `js/materials-library.js` | 新增 `NS.materialLibrary.init(handlers)` |
| `js/main.js` | `defaultState` 增 `materialMeta:null`；`loadSvg` 按 source 写 `materialMeta` |

**步骤**：
1. `init(handlers)`：`fetch('materials/manifest.json')` → 校验 version → 缓存 → 渲染 chips（全部 + 10 类）+ 网格（`<img loading="lazy">`）。
2. chip 点击过滤网格；卡片点击 `fetch(item.svg)` → `handlers.onFile(svgText, item.name, 'builtin-material', {categoryId,materialId,name})`。
3. 选中态 `activeId` 高亮、载入态 `loadingId` 禁用再点。
4. `main.js`：`loadSvg` 内 `source==='builtin-material'` 时写 `state.materialMeta`（第 4 参 meta），否则维持 aiMeta 语义。

**验收**：B2–B4、B6（02 册 7）。

## P0-5 一致性测试脚本（总册第 6 章）

**目标**：验证 manifest ↔ 磁盘 ↔ 静态服务一致。
**根因**：清单只由脚本生成（总册 R3），需防手改漂移。

**改动文件**：`test/test-materials.cjs`（新增）。

**步骤**：
1. 读 manifest，断言 `version===1`、条目数=磁盘 SVG 数。
2. 断言每个 `item.svg` 文件存在、含 `<svg`+`viewBox`、`paths>0`。
3. 用 `http.get('http://127.0.0.1:8080/materials/manifest.json')` 与抽 1 个 svg，断言 200 + 正确 Content-Type（后端启动时）。

**验收**：第 6 章「清单一致性/静态服务」两行。

## 依赖与并行

```
P0-1 (脚本) ──► P0-2 (生成入库) ──► P0-5 (一致性测试)
P0-3 (DOM/样式) ──► P0-4 (逻辑) ──► P0-5
```

> P0-3/P0-4 与 P0-1/P0-2 可并行（前端先用 mock manifest 开发）；P0-5 依赖 P0-2 与 P0-4。

## P0 退出标准（逐条可验）

- [ ] `node scripts/build-materials.cjs` 退出码 0，`total=117 skipped=0`。
- [ ] `materials/` 已提交，manifest 与 117 个 SVG 就位。
- [ ] 素材栏可见，类别 chips = 11（全部+10），网格有卡片缩略图。
- [ ] 点卡片画布非空（`stats.visible>0`），`state.svgSource==='builtin-material'`。
- [ ] `node test/test-materials.cjs` 通过。

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-27 | 初稿 |
