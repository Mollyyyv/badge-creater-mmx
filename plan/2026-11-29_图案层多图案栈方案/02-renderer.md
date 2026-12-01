# 02 · 多图案渲染（N 个 Pattern Sprite + 导出）

> 文档状态：v0.1 草案（可评审）
> 定位：承接总册第 4.2/5.2 章的渲染可实现投影
> 范围：只定义渲染器/着色器/导出器的文件级改动、sprite 池契约、uniform 同步契约、预算；**本文件不改任何应用代码**
> 与总册关系：总册第 3 章字段的唯一可实现映射，字段语义以总册为准

## 0. 结论先行

1. 预览渲染器：单 `patternSprite`（`renderer.js:182`）→ 「pattern sprite 池」，每项 = 1 个 `PIXI.Sprite` + 1 个 `PIXI.Filter`（`uPass=1`）+ 独立 uniform 组，池内 sprite 的 `layerRoot` childIndex 严格等于 `patternItems` 下标（`[0]` 底 → `[n-1]` 顶），插在 `baseSprite` 之后、`textSprite` 之前。
2. 纹理按项绑定：新增 `renderer.setPatternItem(i, { sdf, albedo, paint, idOut, colorOut, lutOut })`，内部按索引取对应 filter 绑 `uSdfTex/uAlbedoTex/uPaintTex/uIdTex/uRegionColorTex/uRegionLut`。
3. uniform 同步：`shader.syncUniforms(target, st, sdf, opts)` 增 `opts.item`，把 `item.transform/visible/fill/region/selection` 覆盖全局默认；`main.sync()` 循环逐项调用。
4. 导出：`exporter.js` 单 `exportSprite/exportFilter` → N 个，逐项 `sdf.generate` 后逐项 sync 并合成，顺序与预览一致。
5. 遮挡由 Pixi 显示列表天然实现，无额外混合逻辑；base 纹理每项 pattern filter 都采样同一份（`uBaseSdfTex/uBaseInnerTex` 不变）。

## 1. 现状基线

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 单 pattern sprite | 1 个 sprite + 1 filter | `renderer.js:182-185` | 只能渲染 1 图案 |
| 纹理单点绑定 | `setSdf/setPaint/setRegionTextures` 只写唯一 filter | `renderer.js:565/630/646` | 无法按项区分 |
| 显隐单点 | `showPattern` 单布尔 | `renderer.js:58/397` | 无法按项显隐 |
| 变换单点 | `syncUniforms` 从 `st.patternTransform` 读单值 | `shader.js:238-242` | 无法按项变换 |
| 导出单点 | 1 `exportSprite` + 1 次 `sdf.generate` | `exporter.js:147/158/294/441` | 导出丢多图案 |

## 2. 数据模型（本域映射）

```ts
// renderer 内部 sprite 池（与 patternItems 下标对齐）
interface PatternSpriteSlot {
  sprite: PIXI.Sprite;
  filter: PIXI.Filter;          // uPass = 1
  // 纹理引用（用于销毁复用判断）
  sdfTexture / albedoTexture / paintTexture / idTexture / colorTexture / lutTexture: PIXI.Texture | null;
}

// 每项纹理载荷（main 侧产出，renderer 只消费）
interface PatternTextures {
  sdf: SdfOut;                 // { pixels, res, fit, centerUv, albedo? }
  paint: { pixels, res } | null;
  idOut: { pixels, res } | null;
  colorOut: { pixels, res } | null;
  lutOut: { pixels, res, height } | null;
}
```

## 3. 关键流程

### 3.1 sprite 池对齐（`renderer.alignPatterns(n)`）

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 增删 | 池长度 < n → 新建 sprite+filter 插到 `layerRoot`（base 后、text 前）；> n → 销毁多余 | filter 建失败 → 复用现有 Filter 类失败降级（同 `textFilter` try/catch，`renderer.js:160`） |
| 2 | 排序 | `childIndex` 按 `patternItems` 顺序重排（底→顶） | 缺失 → 惰性重建 |
| 3 | 显隐 | 每 sprite.visible = `item.visible && !!item.sdf` | 无 sdf → 隐藏 |

### 3.2 逐项纹理上传（`renderer.setPatternItem(i, textures)`）

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 取 slot | `slots[i]` | 越界 → 忽略 |
| 2 | 绑 SDF/albedo | 复用 `setSdf` 内的 `fromBuffer` 逻辑（`renderer.js:568`） | 旧纹理 destroy 后换新 |
| 3 | 绑 paint | 复用 `setPaint` 逻辑（`renderer.js:630`） | 无 → WHITE + uPaintOn=0 |
| 4 | 绑 region 三件套 | 复用 `setRegionTextures` 逻辑（`renderer.js:646`） | 无 → WHITE |

### 3.3 逐项 uniform 同步（`main.sync()`）

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 对齐池 | `renderer.alignPatterns(n)` | — |
| 2 | 逐项 sync | `for (i, item) shader.syncUniforms(slots[i].filter.uniforms, state, item.sdf, { item, base: state.baseSdf })` | item.sdf 为 null → 跳过 |
| 3 | base/text/preview | 保持现有 `syncUniforms`（无 item 覆盖） | — |

> `shader.syncUniforms` 的 `opts.item` 存在时：`uPatternUvOff/uPatternUvScale/uPatternRot` 取 `item.transform`，`uPaintOn/uPaintUv*` 取 `item.fill/region`，`uRegionOn/uRegionUv*/uSelectedId/uHoverId` 取 `item.regionGraph/selection`；不存在时回落到 `st` 旧字段（向后兼容，过渡期）。

## 4. 文件级改动清单

| 文件 | 改动 | 函数签名 | 风险 |
| --- | --- | --- | --- |
| `js/renderer.js` | 单 sprite → 池；新增 `alignPatterns/setPatternItem`；`applyVisibility/sizeSprites/setLayerVisibility/setLayerAlpha` 泛化到池 | `alignPatterns(n)`、`setPatternItem(i, tex)` | 中 |
| `js/shader.js` | `syncUniforms` 增 `opts.item` 覆盖 | `syncUniforms(target, st, sdf, opts)` | 低（纯增量） |
| `js/exporter.js` | N export sprite 合成 | `renderExport()` 内部循环 | 高（两套路径需一致） |
| `js/main.js` | `sync()` 循环逐项 | — | 中 |

## 5. 性能与内存预算

| 场景 | P50 | P95 | 降级档位 |
| --- | --- | --- | --- |
| N=20 整帧合成 | < 16ms | < 33ms | 超 1.2 倍 → 降低 previewRes / 拒绝追加 |
| 每项 SDF 纹理 | 4MB（1024² RGBA） | — | 隐藏图案是否释放见 Q2 |
| 重排/置顶置底 | 仅改 childIndex | 零 SDF 重算 | — |
| 绘制调用 | N+2（pattern + base + text） | ≤ 22 | 超 MAX_PATTERNS 拒绝 |

## 6. 迁移与兼容

- 过渡期 `syncUniforms` 无 `opts.item` 时读旧字段，保证旧 `loadSvg` 单路径先跑通，再切数组。
- 导出与预览共用同一 `syncUniforms` 与同一 sprite 池结构，杜绝双路径漂移（总册 R4）。

## 7. 验收与风险

### 验收

| 编号 | 断言 |
| --- | --- |
| R1 | `alignPatterns(3)` 后 `layerRoot.children` 顺序 = base → p0 → p1 → p2 → text |
| R2 | 置顶后 p2 与 p0 交换 childIndex，且遮挡顺序在 `readStats` 采样中体现 |
| R3 | 导出 N 图案与预览 SSIM ≥ 0.98 |

### 风险

| 风险 | 缓解 | 兜底 |
| --- | --- | --- |
| 纹理/绘制超预算（总册 R2） | MAX_PATTERNS=20 + 复用纹理 | 超限拒绝 |
| 导出漂移（总册 R4） | 共用 syncUniforms + SSIM 测试 | 导出前自检 |

## 8. 已拍板

- Q2（不做惰性销毁）已于 2026-11-29 拍板，见总册「已拍板」。

## 附：对接锚点

| 锚点 | 位置 |
| --- | --- |
| patternSprite/filter 初始化 | `renderer.js:182-185` |
| layerRoot 组装 | `renderer.js:187-204` |
| setSdf/setPaint/setRegionTextures | `renderer.js:565/630/646` |
| syncUniforms patternTransform | `shader.js:238-242` |
| syncUniforms paint/region | `shader.js:255/267` |
| exporter 单 sprite/filter | `exporter.js:147/158/294/441` |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v0.1 | 2026-11-29 | 初稿 |
