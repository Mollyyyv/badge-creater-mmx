# P0 任务卡（可直接开工）

> P0 = 数据模型重构（止血/地基）。P1–P4 见各分册，本文件只列「立即开工、无阻塞依赖」的首批任务。

## P0-1 状态重构：单值 → patternItems（总册 5.1 / 01 册）

**目标**：`state.patternItems[]` + `activePatternId` 落地，旧字段清除。
**根因**：`main.js:12 defaultState()`、`main.js:44-49`、`main.js:2400 loadSvg()` 全用单值。
**改动文件**：`js/main.js`

**步骤**：
1. `defaultState()` 增 `patternItems: []`、`activePatternId: null`；删 `parsed/geom/sdf/svgName/svgText/svgSource/aiMeta/materialMeta/patternTransform/patternVisible/fill/region/regionGraph/selection/svgSig`。
2. 新增 `nextPatternId()`（同 `nextTextId` 风格）。
3. 把 `loadSvg` 改名为 `addPattern(text, name, source, meta)`：解析+`buildGeom`+region/regionGraph+SDF 后 `push`，设 `activePatternId`。
4. 新增 handlers：`onImportPattern/onRemovePattern/onClearPatterns/onMovePatternTo/onSetPatternTop/onSetPatternBottom/onSelectPattern/onTogglePatternVisible/onSetPatternTransform/onFillPickAt`（全部 `withHistory`，清空/删除二次确认）。
5. 新增 `activePattern()` helper，全局替换对旧单值字段的访问（`sync/layerTargets/dragLayers/zoomLayersAt/applyPaint/pickRegion/onCanvasPick/onHover/applyRegionOp/onRenderMode/onClearSvg/onReset/captureParams/applySnapshotParams` 等）——本步先让旧路径以「单元素数组」语义跑通。

**验收**：M1、M2、M4（01 册）。

## P0-2 快照/重置双向迁移（总册 5.1 / 01 册）

**目标**：旧快照无损迁移为单元素 `patternItems`。
**根因**：`main.js:152 captureParams()` 写单值、`main.js:211 applySnapshotParams()` 读单值。
**改动文件**：`js/main.js`

**步骤**：
1. `captureParams()` 写 `patternItems`（每项含 `svgText/name/source/aiMeta/materialMeta/transform/visible/fill/selection`；不序列化 parsed/geom/sdf/region/regionGraph）。
2. `applySnapshotParams()` 读 `patternItems`；旧字段 `patternTransform/fill/...` 存在时构造单元素数组（向后兼容）。
3. `onReset()` 保留 `patternItems`（与旧「重置保留图案」语义一致），迁移 `activePatternId`。

**验收**：M3（01 册）、S8。

## P0-3 迁移单测（总册第 6 章 / 01 册）

**目标**：锁定迁移与 handler 行为。
**根因**：面广回归（总册 R1），需回归网。
**改动文件**：`test/test-pattern-multi.cjs`（新增）

**步骤**：
1. 构造旧快照 `{patternTransform:{x:1,y:2,scale:1.5,rotation:30}, fill:{fills:{3:'#fff'}}, source:'local-upload'}`，断言迁移后 `patternItems[0].transform/fill` 逐字段相等。
2. 断言 `addPattern`×3 后 `length===3`、`activePatternId===最后 id`。
3. 断言 `setPatternTop/Bottom/movePatternTo` 顺序正确；`setPatternTransform` clamp。

**验收**：M1–M4 全绿。

## P0-4 契约冻结文档（roles.md 第 2 章）

**目标**：冻结 `PatternItem` 字段 + handlers 签名，供 RENDER/UX 并行开工。
**改动文件**：本方案 `roles.md`

**步骤**：Q1–Q5 已于 2026-11-29 拍板（`MAX_PATTERNS=20`、不做惰性销毁、左键选图案/区域走子页签、虚线框给旋转手柄、旧 renderMode 保留为默认），结论已回填 `00-master.md`「已拍板」节；开发按拍板值执行，不再留待确认。

**验收**：`roles.md` 第 2 章接口无异议。

## 依赖与并行

```
P0-1 (状态重构) ──► P0-2 (迁移) ──► P0-3 (单测)
P0-4 (契约冻结) ──────────────────► P1 渲染 / P2 填色 / P3 交互
```

> P0-4 可与 P0-1 并行；P0-4 冻结后 RENDER 即可用 mock 多图案数据并行做 sprite 池（P1）。

## P0 退出标准（逐条可验）

- [ ] `state.patternItems` 为唯一真源，旧单值字段全部删除（`grep parsed|geom|patternTransform|svgText` 仅出现在 item 上下文）。
- [ ] `addPattern` 追加而非替换；`activePatternId` 随选随改。
- [ ] 旧快照迁移后图案+填色不丢（M3）。
- [ ] `node test/test-pattern-multi.cjs` 全绿。

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-29 | 初稿 |
