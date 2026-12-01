# 图案层多图案栈完整解决方案（总册）

> 版本：v1.0（2026-11-29）
> 决策基线：主控已拍板 ① 图案从单值改为 `patternItems[]` 数组（唯一真源）② 渲染从单 pattern Sprite 泛化为 N 个独立 Pattern Sprite ③ 每图案独立填色/区域，遮挡由 Sprite 合成天然实现 ④ 图案层内用「缩略图栈 + 拖拽排序 + 置顶/置底 + 虚线选中框」交互 ⑤ 导入语义从「替换」改为「追加」
> 适用仓库：`C:\Users\mumuxi\Desktop\徽章生成器-伪3D`（原生 HTML/CSS/JS + PixiJS v7 WebGL + 纯 Node 后端）
> 文档关系：本册是总入口；分册按本册接口与顺序执行，冲突以本册为准。

---

## 0. 一页结论

- **现状本质一句话**：图案层目前是「单图案」模型——`state.parsed/geom/sdf/svgText/patternTransform/fill/region/regionGraph/selection` 全是单值，渲染器是 1 个 `patternSprite`（`uPass=1`），任何新图案都会**替换**旧图案。
- **目标一句话**：把图案层从「单图案」升级为「多图案栈」——多个图案共存，各自独立移动/缩放/填色，按 z 序遮挡，支持缩略图排序、点选虚线框、置顶/置底。
- **落地顺序**：P0 数据模型重构（单值→数组，含迁移）→ P1 渲染多 Pass（预览 + 导出 + 遮挡）→ P2 填色分层 + 命中拾取 → P3 交互（缩略图栈/拖拽排序/虚线框/置顶置底/多选导入）→ P4 闭环（测试/性能/文档）。总工作量约 8～10 人日（模型 1.5、渲染 2.5、填色拾取 1.5、交互 2、QA 1.5）。

---

## 1. 目标、非目标与成功标准

### 1.1 目标

| # | 目标 | 用户可见结果 |
| --- | --- | --- |
| G1 | 素材多选导入 | 「素材」栏可勾选多个素材，一键追加进图案层 |
| G2 | 多图案共存 | 画布上同时显示多个图案（素材/SVG/位图/AI 生成的图案并列） |
| G3 | 每图案独立变换 | 每个图案可单独选中、移动、缩放、旋转，互不影响 |
| G4 | 每图案可填色且按层遮挡 | 每个图案都能油漆桶填色；上层图案的填色遮挡下层对应位置 |
| G5 | 图案排序 + 选中可视化 | 图案层内显示缩略图栈，可拖拽排序、置顶/置底；画布上点选图案出现虚线框 |
| G6 | 兼容迁移 | 旧单图案文档/快照自动迁移为新模型，不丢图案与填色 |

### 1.2 非目标

- **不做** 图案的组内嵌套（图案里再套图案）；只支持扁平的一维 z 栈。
- **不做** 图案的「合并/布尔运算」（并集/交集/差集）。
- **不做** 单图案内部的区域 z 排序重构（`regionize` 的区域 z 保持现状，本次只新增「图案级」z 栈）。
- **不做** 把文本层/底板层并入图案栈（它们保持独立图层类别，图案栈只含图案）。
- **不做** 图案的锁定（锁定/重命名等只在文本层；图案栈卡片提供显隐/删除/置顶置底，不提供锁定）。

### 1.3 成功标准（基准样例：3 个素材图案「书-单本」「五角星-实心」「麦穗-一束麦穗」+ 1 个 AI 线稿）

| 编号 | 验收口径 | 通过标准（数字） |
| --- | --- | --- |
| S1 | 多选导入 | 素材栏勾选 3 个素材点「导入」，`patternItems.length` 从 0 → 3 |
| S2 | 独立变换 | 拖动选中图案 A，B/C 的 `transform` 不变（逐字段相等） |
| S3 | 独立填色 | 给 A 填色后，B/C 的 `fill.fills` 为空；A 填色像素 `count>0` |
| S4 | 分层遮挡 | 把 A 置顶后，A 的填色像素覆盖 B/C 同位置（`readStats` 对交叠区取样：上层色优先） |
| S5 | 命中正确 | 在交叠区点击，命中 `activePatternId === 最上层该处有图案的 id` |
| S6 | 排序/置顶置底 | 拖拽缩略图到顶/点「置顶」后 `patternItems` 顺序变化且画布遮挡顺序同步 |
| S7 | 虚线框 | 选中图案后画布出现其变换 AABB 虚线框，换选后框位置/大小跟随 |
| S8 | 迁移 | 打开旧单图案快照，图案+填色不丢，`patternItems.length === 1` |
| S9 | 导出一致 | 导出 PNG 与预览合成一致（SSIM ≥ 0.98 对同一构图） |
| S10 | 无回归 | 既有单图案拖拽/缩放/填色/AI/位图导入/内置示例/移除 全通过 |

---

## 2. 总体架构

### 2.1 分层（ASCII）

```
┌──────────────────────────────────────────────────────────────────┐
│ 浏览器前端                                                         │
│   js/layer-stack.js     ← 改：图案层进入后渲染「图案栈」缩略图+拖拽 │
│   js/selection-overlay.js ← 改/泛化：图案项虚线选中框（PPT 式）      │
│   js/materials-library.js← 改：多选 + 追加导入                       │
│   js/region-fill.js     ← 复用（每图案一份 region，无改）            │
│   js/regionize.js       ← 复用（每图案一份 regionGraph，无改）       │
│   js/shader.js          ← 改：syncUniforms 支持按 patternItem 覆盖    │
│   js/renderer.js        ← 改：单 patternSprite → N 个 pattern sprite │
│   js/exporter.js        ← 改：N 个 export pattern sprite 合成        │
│   js/main.js            ← 改：state 重构 + 全链路路由                 │
└───────────────────────────────▲──────────────────────────────────┘
                                 │ 复用（无改）
┌───────────────────────────────┴──────────────────────────────────┐
│ 静态服务 / 转 svg（server/*）——本次不动                             │
└──────────────────────────────────────────────────────────────────┘
```

### 2.2 关键设计决策

| 决策 | 选择 | 理由 |
| --- | --- | --- |
| D1 数据模型 | `state.patternItems: PatternItem[]`（数组顺序 = 自底向上 z 序）为唯一真源；单图案字段全部下沉到 item | 多图案共存是根需求，单值必须改数组；「数组 = 真源」与文本层 `textLayers` 一致，心智统一 |
| D2 渲染 | 渲染器单 `patternSprite`（`renderer.js:182`）→ N 个 pattern sprite，每项独立 `PIXI.Filter` + 独立 uniform 组 + 独立纹理（SDF/albedo/paint/region），`layerRoot` 内 base→pattern[底→顶]→text | 每图案独立变换/填色/区域都需要独立 uniform+纹理；z 序由 Pixi 显示列表天然实现（上层自动遮挡下层，满足需求 5） |
| D3 填色分层 | 每项独立 `region` + `fill.fills` + paint 纹理；遮挡由「每项独立 sprite 合成」实现，无额外逻辑 | `region-fill.js` 是纯函数（`region-fill.js:54/157`），只需「每图案各调一次」，不改算法 |
| D4 命中拾取 | 点击从顶到底逆序命中：对每项做逆变换→局部 UV→查该项 SDF/区域，首个命中 = activePattern | 符合「上层优先」直觉；`regionAt`（`region-fill.js:142`）已提供局部命中 |
| D5 交互 | 图案层进入后显示「图案栈」（缩略图 + 拖拽排序 + 置顶/置底/删除/显隐），复用文本层卡片的拖拽模式（`layer-stack.js:327-372`）；点画布选中并显示虚线框（**8 手柄移动 + 旋转柄**，复用 selection-overlay 的 PPT 框） | 与文本层交互一致，零新心智模型；旋转柄直接复用 `selection-overlay.js` 已有实现 |
| D6 导入语义 | 素材多选/拖拽/AI/位图导入由「替换」改为「追加」 | 需求 1/3 要求多图案共存；追加是唯一自洽语义 |
| D7 兼容迁移 | 旧单图案字段/快照 `source/patternTransform/...` 迁移为单元素 `patternItems`；`captureParams`/`applySnapshotParams` 双向兼容 | 不破坏已有快照与导出（`main.js:152/211`） |
| D8 数量上限 | `MAX_PATTERNS = 20`，超限拒绝并 toast | GPU 纹理内存 + 绘制调用预算（见第 7 章） |
| D9 导出 | `exporter.js` 同步泛化为 N 个 export pattern sprite 合成（`exporter.js:147/158/294/441`） | 预览与导出必须一致（S9） |
| D10 渲染模式 | `renderMode/effectiveMode` 每项独立（solid/stroke） | 不同素材可一个实心一个描边（`main.js:2351 detectMode`） |

### 2.3 运行时数据流（一次「点选图案并拖动」）

1. 画布左键按下 → `renderer` pointerdown（`renderer.js:237`）→ `drag` 模式，`press` 记起点。
2. `pointermove` 超 `CLICK_SLOP`（`renderer.js:255`）→ `onLayerDrag(dx,dy)`。
3. `main.dragLayers`（`main.js:2014`）→ `layerTargets()` 返回 active 图案的 `transform`（新逻辑：`[activePattern.transform]`）→ 更新 x/y → `sync()`。
4. `sync()`（`main.js:302`）循环 `patternItems`，对每项调 `shader.syncUniforms(该项 filter.uniforms, state, 该项 sdf, { item, base })`（新签名）→ 该项 transform/fill/region 下发。
5. 若 `press.moved === false`（干净点击）→ `pointerup` 触发 `onPick`（`renderer.js:272-279`）→ `main.onCanvasPick` 逆序命中 → 设 `activePatternId` + 画虚线框。

---

## 3. 数据契约（唯一真源）

> **唯一真源**：`state.patternItems: PatternItem[]`（数组顺序 = 自底向上 z 序，`[0]=最底层`）。
> **唯一编辑入口**：`main.js` 的 pattern 系列 handlers（`addPattern / removePattern / movePatternTo / setPatternTop / setPatternBottom / setPatternTransform / setPatternFill / selectPattern / togglePatternVisible`），一切写操作走 `withHistory` 可撤销可审计。

### 3.1 接口（全量字段）

```ts
interface PatternItem {
  id: string;                    // 稳定 id（时间戳+随机，同文本层 id 风格）
  name: string;                  // 显示名（素材名 / SVG 文件名 / 'AI 线稿' / '位图'）
  source: 'local-upload' | 'raster-import' | 'ai-generate' | 'builtin-material';
  aiMeta: object | null;         // source=ai-generate
  materialMeta: object | null;   // source=builtin-material
  svgText: string;               // 原始 SVG 文本（快照/导出用）
  svgSig: string;                // FNV-1a 签名（svgSig，main.js:2080）
  parsed: ParsedSvg;             // svg-parser 输出（已 isMaskEntry 过滤）
  geom: Geom;                    // contours/stroke 几何（buildGeom，main.js:2359）
  renderMode: 'auto' | 'solid' | 'stroke';   // 用户选择
  effectiveMode: 'solid' | 'stroke';          // 实际生效
  sdf: SdfOut | null;            // 该图案 SDF（1024/2048²，含 fit/centerUv/albedo）
  transform: { x: number; y: number; scale: number; rotation: number }; // px@2048 / 倍率 / 度
  visible: boolean;              // 单图案显隐
  fill: { tool: 'off'|'fill'; color: string; fills: Record<string,string>; on: boolean; history: any[] };
  region: RegionFillOut | null;  // 区域填色图（regionFill.build，region-fill.js:54）
  regionGraph: RegionizeOut | null; // 区域编辑图（regionize.build）
  selection: { ids: Set<number>; hover: number }; // 该图案内的区域选择
}

interface GlobalPatternState {
  patternItems: PatternItem[];
  activePatternId: string | null;   // 当前选中图案（null = 无选中）
  // 以下从旧 state 上移为全局共享（语义不变）：
  mat: Material; tex: Tex; light: Light; layers: Layers; textShadow: TextShadow;
  base: Base; baseSdf: SdfOut | null; baseTransform: Transform; clipMode: string;
  renderMode: 'auto'|'solid'|'stroke';  // 【建议】保留为「新图案默认渲染模式」；已存在的项各自持 renderMode
}
```

### 3.2 约束表

| 字段 | 约束 | 校验失败处理 |
| --- | --- | --- |
| `patternItems.length` | 0 ≤ n ≤ 20（MAX_PATTERNS） | 追加时超限 → 拒绝 + toast「图案最多 20 个」 |
| `item.id` | 唯一、非空 | 重复 → 重新生成（不落盘） |
| `item.transform.x/y` | −2048..2048 | clamp（沿用 `dragLayers` 的 clamp，`main.js:2020`） |
| `item.transform.scale` | 0.2..4 | clamp（沿用 `zoomLayersAt`，`main.js:1983`） |
| `item.transform.rotation` | −180..180 | clamp |
| `item.visible` | boolean | 非法 → true |
| `activePatternId` | null 或存在于 patternItems | 悬空 → 置 null（删除/清空时） |
| `item.sdf` | null 或含 `pixels/res/fit/albedo` | null 视为「未构建」，渲染跳过该项 |

### 3.3 旧数据迁移

| 旧字段（单值） | 新字段 | 规则 |
| --- | --- | --- |
| `state.parsed/geom/sdf/svgText/svgName/svgSource/aiMeta/materialMeta` | `patternItems[0].{...}` | 有图案时打包为单项；无图案 → 空数组 |
| `state.patternTransform` | `patternItems[0].transform` | 直接搬移 |
| `state.patternVisible` | `patternItems[0].visible` | 直接搬移 |
| `state.fill`（含 fills/history） | `patternItems[0].fill` | 直接搬移 |
| `state.region` | `patternItems[0].region` | 直接搬移 |
| `state.regionGraph/selection` | `patternItems[0].regionGraph/selection` | 直接搬移 |
| `state.svgSig` | `patternItems[0].svgSig` | 直接搬移 |
| 快照 `params.source/patternTransform/fill/...` | 快照 `params.patternItems` | 读旧字段→构造单元素数组；新快照写 `patternItems` |

> 迁移在 `loadSvg` 旧调用点 / `captureParams` / `applySnapshotParams` 三处集中完成，不散落。

---

## 4. 关键管线/流程

### 4.1 追加图案（导入/素材/AI/位图共用）

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 解析 SVG | `NS.svgParser.parse(text)` + `isMaskEntry` 过滤（`main.js:2407/2415`） | 解析失败 → toast，不追加 |
| 2 | 建几何 | `buildGeom(parsed, svgDim)`（`main.js:2422`） | 无外轮廓 → toast，不追加 |
| 3 | 建 region/regionGraph | 每项各调 `regionFill.build` / `regionize.build`（`main.js:2442/2451`） | 识别失败 → 记 null，不阻断 |
| 4 | 生成该项 SDF | `sdf.generate` / `strokeSdf.generate`（`main.js:2553`） | 失败 → toast，不追加 |
| 5 | 追加 + 置顶选中 | `patternItems.push(item)`；`activePatternId = item.id` | 超 MAX → 拒绝 |

### 4.2 重排（拖拽/置顶/置底）

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 移动数组 | `splice` 移动 / 移首 / 移尾 | 非法 id → 忽略 |
| 2 | 重排 sprite | 渲染器按新顺序重建 layerRoot 中 pattern sprite 的 childIndex | sprite 缺失 → 惰性重建 |
| 3 | sync | 逐项重下发 uniform | 无 SDF 项跳过 |

### 4.3 命中拾取（点选图案/填色/区域）

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 屏幕→徽章 UV | `renderer.screenToSdfUv`（`renderer.js:688`） | 无 sdf → 返回 |
| 2 | 逆序命中 | 顶→底对每项：`badgeToLayerUv(uv, item.transform)` → 查该项 `regionAt`/SDF 覆盖 | 无命中 → 清空选择 |
| 3 | 分流 | 填色工具开 → 对该项 `onFillPick`；否则 → `selectPattern(item.id)` + 虚线框 | — |

> 任何一步异常都不得白屏：渲染/命中失败降级为「跳过该项 + toast」，主链路不崩。

---

## 5. 逐项落地

### 5.1 数据模型重构（G1/G2/G6，问题 1/2/3）

- **目标**：单图案字段 → `patternItems[]`。
- **根因**：`main.js:12 defaultState()` 及 `main.js:2400 loadSvg()` 全用单值；`state.parsed/geom/sdf/patternTransform/fill/region/regionGraph/selection/svgSig/patternVisible` 九处单值。
- **改动**：`defaultState` 增 `patternItems:[]`+`activePatternId:null`；`loadSvg` 改名为 `addPattern`（追加）；新增 `removePattern/selectPattern/movePatternTo/setPatternTop/setPatternBottom/setPatternTransform/setPatternFill/togglePatternVisible`；`captureParams`（`main.js:152`）与 `applySnapshotParams`（`main.js:211`）双向迁移。
- **验收**：S1、S8。

### 5.2 渲染多 Pass（G2/G3，问题 2/3）

- **目标**：画布同时渲染 N 个图案、独立变换、按序遮挡。
- **根因**：`renderer.js:182` 单 `patternSprite` + 单 `filter`；`setSdf`（`renderer.js:565`）/`setPaint`（`renderer.js:630`）/`setRegionTextures`（`renderer.js:646`）都只绑定到唯一 filter。
- **改动**：渲染器改为「pattern sprite 池」（惰性增删，按 `patternItems` 对齐）；新增 `setPatternItem(i, {sdf, albedo, paint, region...})` 按索引绑定纹理；`sync()`（`main.js:302`）改为逐项调 `shader.syncUniforms`（`shader.js:132` 增 item 覆盖参数）。
- **验收**：S2、S4、S9。

### 5.3 填色分层 + 命中（G4/G5，问题 5）

- **目标**：每图案独立填色、按层遮挡、点击命中上层。
- **根因**：`applyPaint`（`main.js:2096`）/`pickRegion`（`main.js:2134`）/`onCanvasPick`（`main.js:2805`）都只操作 `state.region/fill/selection` 单值。
- **改动**：`applyPaint(itemId)`、`pickRegion(itemId, x, y)`、`onCanvasPick` 先逆序命中 activePattern 再分流填色/选中。
- **验收**：S3、S4、S5。

### 5.4 交互（G5，问题 4）

- **目标**：图案层缩略图栈 + 拖拽排序 + 置顶/置底 + 虚线选中框。
- **根因**：`layer-stack.js:386` 图案是单卡；`selection-overlay.js` 只做文本框（`activeLayer` 仅 text 模式，`selection-overlay.js:17`）。
- **改动**：`layer-stack.js` 图案卡进入后渲染 `patternItems` 子列表（缩略图+拖拽+置顶/置底/删除/显隐，复用 `bindDragTarget`）；`selection-overlay.js` 或新 `pattern-overlay.js` 为 activePattern 画变换 AABB 虚线框（含 8 手柄移动 + 旋转柄，旋转经 `setPatternTransform(id,{rotation})` 写回）。
- **验收**：S6、S7。

---

## 6. 测试矩阵

| 类型 | 覆盖 | 工具/命令 | 通过标准（数字） | 频率 |
| --- | --- | --- | --- | --- |
| 数据迁移单测 | 旧单图案快照 → 新模型 | `node test/test-pattern-multi.cjs` | 迁移后 `patternItems.length===1` 且 fill/transform 逐字段相等 | 每次改模型跑 |
| 渲染合成 | N 图案遮挡顺序 | `scripts/ui-smoke.mjs`（扩展）+ 采样比对 | 置顶后交叠区上层色优先（像素比对一致） | 每次改渲染 |
| 命中单测 | 逆序命中 | `node test/test-pattern-multi.cjs` | 交叠区命中=最上层 id | 每次改拾取 |
| 填色单测 | 每项独立 fills | `node test/test-pattern-multi.cjs` | 给 A 填色后 B/C `fills` 空、A `fills` 非空 | 每次改填色 |
| 导出一致 | 预览 vs 导出 | `node test/test-export-config.cjs`（扩展）+ SSIM | SSIM ≥ 0.98 | 每次改导出 |
| 回归 | 旧单图案全链路 | `node test/test-*.cjs` 相关 | S10 全过 | P4 收口 |

---

## 7. 性能预算

| 场景 | P50 | P95 | 测量点 | 当前基线 |
| --- | --- | --- | --- | --- |
| 单图案 SDF 生成 | < 800ms | < 2s | `rebuildSdf`（`main.js:2525`） | 现有同分辨率基线 |
| 追加 1 个图案（含 SDF） | < 1s | < 2.5s | `addPattern` 全程 | 同导入路径 |
| N=20 图案整帧合成 | < 16ms | < 33ms（60fps 底线） | `renderer` tick + `readStats` | 无（新） |
| GPU 纹理内存（preview 1024²） | 4MB/图案 | ≤ 80MB（20 图案） | SDF+albedo+paint+region 纹理 | 无（新） |
| 重排/置顶置底 | < 16ms | < 33ms | 仅改 childIndex + sync，零 SDF 重算 | 无（新） |

> P95 超标必须说明；超 1.2 倍直接失败。**决策**：`MAX_PATTERNS=20` 是硬上限，依据 = 20 图案 × 4MB（1024² RGBA SDF）+ 每项 paint/region 纹理，约 80–120MB GPU；WebGL1 纹理单元（`MAX_TEXTURE_IMAGE_UNITS` 通常 16）逐 filter 绑定不受 N 影响，但总显存与绘制调用数受 N 线性影响。超限不扩容（见「已拍板」Q2）。

---

## 8. 风险登记册

| 编号 | 风险 | P | I | 分数 | 触发信号 | 缓解 | 兜底 | Owner |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| R1 | 状态重构面广，回归风险高 | 高 | 高 | 12 | 旧单图案路径崩/错位 | 分阶段迁移 + 迁移单测 + `patternItems` 访问全部收口到 helper | 迁移层保留旧字段别名读，回滚 | 模型 |
| R2 | N sprite 绘制调用/纹理内存超预算 | 中 | 高 | 9 | N 大时掉帧/上下文丢失 | `MAX_PATTERNS=20` + 纹理复用 + 惰性销毁 | 超限拒绝追加；必要时降 previewRes | 渲染 |
| R3 | 命中拾取语义冲突（选图案 vs 选区域） | 中 | 中 | 6 | 点选后行为不符合直觉 | 明确「点选=选图案，区域选中走区域模式」 | 提供 Esc/空点清空选择 | 交互 |
| R4 | 导出与预览漂移（两套渲染路径） | 中 | 高 | 9 | 导出 SSIM < 0.98 | exporter 与 renderer 共用同一 `syncUniforms` + 同一 sprite 池结构 | 导出前自检 + SSIM 测试 | 渲染 |
| R5 | 旧快照迁移丢填色 | 中 | 中 | 6 | 迁移后 fills 空 | 迁移单测逐字段比对 | 旧字段保留读取兼容，不覆盖 | 模型 |

> 分数 ≥ 6 的（R1/R2/R3/R4/R5）在对应阶段门必须复核缓解是否落地。

---

## 9. DoD 与阶段门

**通用 DoD**：每任务可复现（命令/截图）；有测试断言；旧数据可迁移；无死代码（旧单值字段清干净）；文档同步（本方案 + help.js）；变更记录表已填。

| 门 | 必须通过 | 阻断条件 | 签字 |
| --- | --- | --- | --- |
| G-P0 模型 | S1/S8 + 迁移单测全绿 | 旧快照迁移丢图案/填色 | 主控 |
| G-P1 渲染 | S2/S4/S9；60fps 预算 | N 图案合成掉帧或遮挡错误 | 主控 |
| G-P2 填色拾取 | S3/S5 | 交叠区命中错误或串色 | 主控 |
| G-P3 交互 | S6/S7 | 拖拽排序/置顶置底不生效 | 主控 |
| G-P4 闭环 | S10 + 第 6 章全绿 | 任一回归失败 | 主控+QA |

---

## 10. 演示脚本

| 时间 | 动作 | 预期 | 失败兜底 |
| --- | --- | --- | --- |
| 0:00 | 起后端，打开页面 | 工作台正常 | 刷新/查后端 |
| 0:30 | 素材栏多选 3 个素材点导入 | 画布出现 3 个图案，图案栈 3 张缩略图 | 无：查 `patternItems.length` |
| 1:00 | 点选最上图案，拖动 | 仅该图案移动，出现虚线框 | 查 activePatternId |
| 1:30 | 给选中图案填色 | 仅该图案被填色 | 查 fills |
| 2:00 | 把该图案拖到栈顶/置顶 | 交叠区遮挡顺序变化 | 采样比对像素 |
| 2:30 | 点「置底」再点另一图案 | 顺序与选中框正确 | — |
| 3:00 | 导出 PNG | 与预览一致 | SSIM |

---

## 11. 交付物清单

| 交付物 | 计划路径 | Owner | 验收 |
| --- | --- | --- | --- |
| 数据模型 + handlers | `js/main.js` | 模型 | S1/S8 |
| 渲染多 Pass | `js/renderer.js`、`js/shader.js` | 渲染 | S2/S4 |
| 导出多图案 | `js/exporter.js` | 渲染 | S9 |
| 填色/命中 | `js/main.js`（applyPaint/pickRegion/onCanvasPick） | 填色 | S3/S5 |
| 图案栈交互 | `js/layer-stack.js`、`js/selection-overlay.js`（或新 pattern-overlay.js）、`css/style.css` | 交互 | S6/S7 |
| 多选导入 | `js/materials-library.js`、`js/ui.js`、`index.html` | 交互 | S1 |
| 测试 | `test/test-pattern-multi.cjs` + 扩展现有冒烟 | QA | 第 6 章 |
| 帮助文案 | `js/help.js` | 交互 | 覆盖 G1–G5 |
| 方案文档 | `plan/2026-11-29_图案层多图案栈方案/` | 主控 | 本册 DoD |

> 本册只做设计，不改应用代码。按 P0→P1→P2→P3→P4 执行，每阶段用第 9 章验收。

---

## 附：已拍板（2026-11-29 评审确认，无待确认项）

| # | 事项 | 拍板结论 |
| --- | --- | --- |
| Q1 | `MAX_PATTERNS` 取值 | 20（硬上限，超限拒绝追加） |
| Q2 | 图案 SDF 惰性销毁/显存淘汰 | 不做（保留纹理，隐藏仅显隐） |
| Q3 | 区域选中 vs 图案选中手势 | 左键=选图案；区域选中走「区域」子页签拾取模式 |
| Q4 | 虚线框旋转手柄 | **给旋转手柄**（复用 selection-overlay 的「8 手柄 + 旋转柄 + 读数」） |
| Q5 | 旧 `renderMode` | 保留为「新图案默认渲染模式」 |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-29 | 初稿：总册骨架 + 决策基线 + 数据契约 + 管线 + 验收 |
| v1.1 | 2026-11-29 | 评审确认：Q4 改为「给旋转手柄」，Q1/Q2/Q3/Q5 按默认拍板；待确认节转「已拍板」 |
