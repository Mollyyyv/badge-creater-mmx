# 01 · 文本材质（文本与图案层材质一致）

> 文档状态：v0.1 草案（可评审）
> 定位：承接总册 §5 G1 的「文本材质」可实现投影
> 范围：只定义通道契约 / 基色门控 / heightOffset / slot 与覆盖度；**本文件不改任何应用代码**
> 与总册关系：总册 §3.1「文本 atlas 通道契约」与 §3.2「材质基色覆盖契约」的唯一可实现映射

## 0. 结论先行（硬结论）

1. **不转 SVG/SDF**：文本保持「Canvas2D 栅格化 + CPU 无符号 EDT」路径；问题全部收敛在 atlas 打包/解码这一处通道契约，属局部 bug。
2. **主根因是「距离场没写进片元读的通道」**：`compositeAtlas`（`js/text-bake.js:671`）把 R/G/B 强写 255、距离只留低 3 位塞 A；片元 `textDistAt`（`index.html:606-608`）却读 B 通道 → B 恒 255 → 距离恒值 → 法线全平。
3. 修复 = **一处通道重写（B=距离、G=覆盖、A=0x80|slot<<3）+ 三处片元对齐（textCoverAt 读 G、textSlotAt 去 +0.5、textMatFor 基色门控）+ 一处 heightOffset 补项**，预览与导出共用 `compositeAtlas` 同步生效。
4. 纹理上传是 `PIXI.ALPHA_MODES.NPM`（`renderer.js:443`），**无预乘 alpha**；`text-bake.js:649-655` 关于「PMA 会把 RGB 打成 0」的注释是过期误判，应同步更正注释。

## 1. 现状基线

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 栅格化 | `ctx.fillText/strokeText` 画系统字体 | `js/text-bake.js:489-509` | 正确，保留 |
| 距离场 | alpha 掩膜 → 无符号 EDT → R 通道 | `js/text-bake.js:364-384`、`521-530` | 正确（8bit），保留 |
| 合成 | 所有框合成单张 atlas | `js/text-bake.js:566-706` | **R1/R4/R5/R6 都在这里** |
| 片元解码 | `textDistAt/textCoverAt/textSlotAt` | `index.html:606-637` | **R1/R4/R5 读取侧与写入侧脱节** |
| 材质选择 | `textMatFor(slot, C)` | `index.html:642-649` | **R2 基色覆盖无条件** |
| 高度 | `textHeightAt` | `index.html:610-616` | **R3 缺 heightOffset** |

## 2. 数据模型（本域结构体 + 与总册映射）

### 2.1 atlas 像素通道（D2，唯一真源）

| 通道 | 字节序 | 写入值 | 来源 | 片元读取 |
| --- | --- | --- | --- | --- |
| R | byte0 | 255 | 常量 | 不使用 |
| G | byte1 | `P[so+3]`（覆盖度 0..255） | `bakeBox` Canvas2D alpha | `textCoverAt` 读 `.g` |
| B | byte2 | `P[so]`（距离 0..255） | `bakeBox` EDT 归一化 | `textDistAt` 读 `.b` |
| A | byte3 | `0x80 \| (slot << 3)` | `box.material` | `textSlotAt` 读 `.a` bits5..3 |

### 2.2 小端 u32 写（真实浏览器路径）

```js
// js/text-bake.js#compositeAtlas 主循环内（替换 line 671）
const d8 = P[so] & 0xff;                 // R = 距离
const cov = P[so + 3];                   // A = 覆盖度
const slot8 = slot & 0x07;
// 小端 u32：byte0=R=255, byte1=G=cov, byte2=B=d8, byte3=A=0x80|slot<<3
out32[idx] = 0x000000ff
           | ((cov & 0xff) << 8)
           | ((d8 & 0xff) << 16)
           | ((0x80 | (slot8 << 3)) << 24);
```

### 2.3 非小端 fallback（逐字节，与 u32 分支同义）

```js
// js/text-bake.js#compositeAtlas else 分支（替换 line 680-684）
const o = idx * 4;
out[o]     = 255;                         // R
out[o + 1] = cov & 0xff;                  // G = 覆盖度
out[o + 2] = d8 & 0xff;                   // B = 距离
out[o + 3] = 0x80 | (slot8 << 3);         // A = flag + slot
```

> 两个分支必须逐位同义，消除 R6（非小端不一致）。

## 3. 关键流程与阈值

### 3.1 距离场归一化（保持现状，只改落点）

`distancePixels`（`js/text-bake.js:364-384`）返回 `{ dist: Float32Array, scale }`，`bakeBox` 把它归一化写入 R（`js/text-bake.js:521-530`）：
- `norm = min(1, dv * distInfo.scale)`，`r = round(norm * 255)`；
- `DIST_MAX_UV = 0.05`（`js/text-bake.js:363`）。

片元 `textDistAt`（`index.html:606-608`）：
```glsl
float textDistAt(vec2 uv) {
  return (texture2D(uTextTex, uv).b * 255.0 + 0.5) / 127.0 * uTextDistUv;
}
```
> 写入侧 B=`d8`（0..255）后，`.b*255 = d8`，距离随 EDT 变化，法线恢复。此式**无需改**，只需写入侧正确。

### 3.2 槽位解包（去 +0.5）

```glsl
float textSlotAt(vec2 uv) {
  float a = texture2D(uTextTex, uv).a * 255.0;
  return floor(a / 8.0) - floor(a / 64.0) * 8.0;   /* 去掉 +0.5 */
}
```
> A = `0x80|slot<<3` 时 `a=128+slot*8`，`floor(a/8)=16+slot`，`floor(a/64)*8=16`，结果=slot，干净无进位。

### 3.3 覆盖度（改读 G）

```glsl
float textCoverAt(vec2 uv) {
  return texture2D(uTextTex, uv).g;   /* 覆盖度，改自 .a */
}
```
> G = `P[so+3]`（Canvas2D alpha，含抗锯齿），恢复软边与不透明输出。同步修正注释 `index.html:628-631`。

### 3.4 材质基色门控（D3）

```glsl
Mat textMatFor(float slot, vec4 C) {
  Mat mt = matInherit();
  if (slot >= 0.5) mt = matRegion(slot);
  /* 基色覆盖：仅在「非材质优先」且填充色为显式彩色时 tint（对齐图案层 chroma 门控） */
  if (uTextColorOn > 0.5 && uTextMatPriority < 0.5 && chromaOf(C.rgb) > 0.05) mt.baseColor = C.rgb;
  return mt;
}
```
> `chromaOf` 复用/对齐图案层的色度判定（`index.html:940-947` 同源逻辑）。`uTextMatPriority` 新 uniform，默认 1（材质优先），或复用全局 `uMatPriority`——见总册 Q1。

### 3.5 heightOffset 补项（D4）

```glsl
float textHeightAt(vec2 uv) {
  float dPx = textDistAt(uv) * 2048.0;
  float uu = clamp(dPx / max(uChamferWidth, 0.5), 0.0, 1.0);
  float pk = clamp(uChamferFalloff, 0.05, 0.95);
  return uReliefHeight * (1.0 - smoothstep(uChamferWidth * 0.6, uChamferWidth * 0.6 + uReliefSoft, dPx))
       + uChamferHeight * smoothstep(0.0, pk, uu) * (1.0 - smoothstep(pk, 1.0, uu))
       + uBoxHeight * uTextHeightScale;   /* 补：heightOffset 抬升（与预览 boxHeightAt 同式） */
}
```
> `uBoxHeight` 为框 `heightOffset`，主 Pass 与预览 Pass 共用同一 `textHeightAt`，消除「松手跳变」。

## 4. 文件级改动清单

### 现有文件

| 文件 | 改动 | 函数/位置 | 风险 |
| --- | --- | --- | --- |
| `js/text-bake.js` | 重写 `compositeAtlas` 通道写入（u32 + fallback 两分支同义）；更正 PMA 注释 | `:649-690` | R1/R4/R5/R6；低（纯字节重排） |
| `index.html` | `textCoverAt` 改读 `.g`；`textSlotAt` 去 `+0.5`；`textMatFor` 基色门控；`textHeightAt` 补 heightOffset；更正通道注释 | `:606-649`、`:628-631` | 片元语法（GLSL ES1.00 无 ?: 结构体） |
| `js/shader.js` | 新增 `uTextMatPriority`（若采用）默认值 + `syncUniforms` 下发 | `:108-122` | uniform 预算 +1 float |
| `js/ui.js` | 若提供「材质优先」开关则接线 | 文本卡 | 低 |
| `test-text-atlas-contract.cjs` | 断言改为 B=距离、G=覆盖、A 解包干净、距离随 EDT 变化 | 全文 | 高（当前测试把 B=255 当正确，必须同步改） |

### 新增文件

| 文件 | 核心 API | 说明 |
| --- | --- | --- |
| 无 | — | 本轮不新增模块，改动全在既有文件 |

## 5. 性能与内存预算

- 通道重写（B/G 换位）零额外开销：原已写满 4 字节，只是字节内容变化。
- 无新增纹理单元、无新增采样次数。
- 基色门控/heightOffset 为片元内 O(1) 分支，无成本。

## 6. 迁移与兼容

- **旧快照兼容**：`material/materialFx/heightOffset` 字段语义不变，只修渲染读取；载入后强制 `rebuildAtlas()` 一次（签名含通道版本，见总册 R1）。
- **旧 atlas 缓存**：`compositeAtlas` 签名 `sig` 已含 `bmVer`（`js/text-bake.js:696-699`），通道版本变更需并入 `sig`，否则复用旧纹理。**建议**在 `atlasSig`/`sig` 加通道版本号常量。

## 7. 验收与风险

### 验收（可测）

- **A1**：槽 1..6 与图案层同材质并排 ΔE₀₀ ≤ 4（中位）/ ≤ 8（P95）；字面中心法线非平。
- **A2**：`textDistAt` 在字面中心 vs 边缘存在显著差异（变异系数 > 0.3）。
- **单元**：`test-text-atlas-contract.cjs` 修订后全绿，且断言「距离随 EDT 变化」而非「距离 > 0」。

### 风险

| 风险 | 对策 |
| --- | --- |
| 通道版本变更导致旧纹理复用错位 | `sig` 加通道版本；载入强制重烘 |
| 基色门控让用户「改了填充色却不变色」 | UI 明确「材质优先」开关；平涂(7)仍用填充色 |
| 片元 `chromaOf` 与图案层不完全同源 | 抽同一个 GLSL 函数，避免两处漂移 |

## 8. 待主控确认（集中）

| # | 问题 | 建议默认 | 拍板人 |
| --- | --- | --- | --- |
| Q1 | `uTextMatPriority` 默认 1（材质优先）还是复用全局 `uMatPriority` | 默认 1（文本槽 1..6 材质优先） | 主控 |

## 附：与现有代码的对接锚点（函数名:行号速查表）

| 锚点 | 位置 |
| --- | --- |
| `distancePixels` / `smoothDistanceField` | `js/text-bake.js:364-384` / `388-418` |
| `bakeBox` R=距离/A=覆盖写入 | `js/text-bake.js:521-530` |
| `compositeAtlas` 通道写入（待改） | `js/text-bake.js:649-690` |
| `textDistAt` / `textCoverAt` / `textSlotAt` | `index.html:606-608` / `630-632` / `635-637` |
| `textMatFor` | `index.html:642-649` |
| `textHeightAt` / `boxHeightAt` | `index.html:610-616` / `619-626` |
| 图案层 chroma 门控 / uMatPriority | `index.html:940-947` |
| 纹理上传 NPM | `renderer.js:439-444` |
| 通道契约测试 | `test-text-atlas-contract.cjs` |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v0.1 | 2026-11-28 | 首版：D2 通道契约、R1–R6 根因、片元对齐、验收 |
