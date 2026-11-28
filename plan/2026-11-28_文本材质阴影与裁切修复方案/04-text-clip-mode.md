# 04 · 文本裁切基准（启用底板后按裁切基准整体切割）

> 文档状态：v0.1 草案（可评审）
> 定位：承接总册 §5 G4 的「裁切基准」可实现投影
> 范围：只定义底座裁切纹理补绑（预览 4 套 filter + 导出 3 套 filter）；**本文件不改任何应用代码**
> 与总册关系：总册 D8 决策的唯一可实现映射

## 0. 结论先行（硬结论）

1. **文本 Pass 片元已正确接入 `sharedClipDist`**（`index.html:836`），与图案层同一函数、同一基准——片元无需改。
2. **真正根因是纹理绑定遗漏**：`renderer.setBaseTexture`/`setBaseInner`（`js/renderer.js:608-609`、`:625-626`）只写 `filter`（图案）+`baseFilter`（底板），**从不写 `textFilter`/`previewFilter`**；文本 Filter 恒采样 `PIXI.Texture.WHITE` → `sharedClipDist` 恒正 → 预览中文本三种 clipMode 全不裁切。
3. **「逐字消失」不是逐字烘焙**：文本 atlas 是整画布合成（`text-bake.js:566-706`），片元无逐字 discard；该观感实为**导出 + clipMode=1（内接形）**在离散环字上的表现（`exporter.js:375` 没给 `exportTextFilter` 绑外侧场）。
4. 修复 = 补绑 4 处纹理：预览 `textFilter`+`previewFilter` 的 `uBaseSdfTex`+`uBaseInnerTex`，导出 `exportTextFilter` 的 `uBaseSdfTex`。

## 1. 现状基线

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 底座三场生成 | solid/stroke/inner 打包 | `js/base-sdf.js:185-218` | 正确 |
| uniform 下发 | `uBaseClip/uClipMode/uBaseInnerRange/量程` | `js/shader.js:207-214` | 已覆盖文本 uniforms |
| 片元裁切 | `sharedClipDist` 唯一实现 + 图案/文本/预览共用 | `index.html:251-257`、`:836`、`:780`、`:893` | 正确 |
| 纹理上传 | `setBaseTexture`/`setBaseInner` | `js/renderer.js:597-627` | **只写 filter+baseFilter，漏 text/preview** |
| 导出绑定 | `uBaseSdfTex` / `uBaseInnerTex` | `js/exporter.js:373-375`、`:424-428` | **漏 exportTextFilter.uBaseSdfTex** |

## 2. 数据模型

### 2.1 底座纹理三场（不变）

| 场 | 打包 | 用途 |
| --- | --- | --- |
| solid（固体场） | R+G 16bit（`base-sdf.js:191`） | clipMode=0 底座外侧裁切 |
| stroke（边框场） | B+A 16bit（`base-sdf.js:192`） | 边框环带材质 |
| inner（内接形场） | R+G 16bit（`base-sdf.js:202`） | clipMode=1 边框里侧裁切 |

### 2.2 片元解码（不变）

```glsl
float sharedClipDist(vec2 badgeUv) {
  if (uBaseClip < 0.5 || uClipMode > 1.5) return 1.0;
  vec2 buv0 = layerUv(badgeUv, uBaseUvOff, uBaseUvScale, uBaseRot);
  return (uClipMode < 0.5)
    ? baseSolidDist(texture2D(uBaseSdfTex, buv0))   /* 外侧 */
    : innerDist(texture2D(uBaseInnerTex, buv0));    /* 里侧 */
}
```

## 3. 关键流程（纹理补绑）

### 3.1 预览侧（`js/renderer.js`）

```js
function setBaseTexture(baseOut) {
  // ... 上传 baseTexture（不变） ...
  const tex = baseTexture || PIXI.Texture.WHITE;
  if (filter) filter.uniforms.uBaseSdfTex = tex;
  if (baseFilter) baseFilter.uniforms.uBaseSdfTex = tex;
  if (textFilter) textFilter.uniforms.uBaseSdfTex = tex;          // 新增
  if (previewFilter) previewFilter.uniforms.uBaseSdfTex = tex;     // 新增
  setBaseInner(baseOut ? baseOut.inner : null, baseOut ? baseOut.res : 0);
}

function setBaseInner(innerOut, res) {
  // ... 上传 baseInnerTexture（不变） ...
  const itex = baseInnerTexture || PIXI.Texture.WHITE;
  if (filter) filter.uniforms.uBaseInnerTex = itex;
  if (baseFilter) baseFilter.uniforms.uBaseInnerTex = itex;
  if (textFilter) textFilter.uniforms.uBaseInnerTex = itex;        // 新增
  if (previewFilter) previewFilter.uniforms.uBaseInnerTex = itex;   // 新增
}
```

### 3.2 导出侧（`js/exporter.js`）

`js/exporter.js:373-375` 处补：
```js
exportBaseFilter.uniforms.uBaseSdfTex = baseTex;   // 已有
exportFilter.uniforms.uBaseSdfTex = baseTex;        // 已有（图案）
exportTextFilter.uniforms.uBaseSdfTex = baseTex;    // 新增（文本）
```
> `uBaseInnerTex`（`:424-428`）已绑 `exportTextFilter`，保持即可；建议抽共用 helper 统一 destroy/复用（见 R5）。

## 4. 文件级改动清单

### 现有文件

| 文件 | 改动 | 函数/位置 | 风险 |
| --- | --- | --- | --- |
| `js/renderer.js` | `setBaseTexture`/`setBaseInner` 补写 text/preview filter | `:608-609`、`:625-626` | 低（填已有 uniform） |
| `js/exporter.js` | 补 `exportTextFilter.uBaseSdfTex` | `:373-375` | 低 |
| `test-clip.cjs` / `test-base-sdf.cjs` | 增补「四套预览 filter + 三套导出 filter 均绑定底座裁切纹理」断言 | 全文 | 高（防再次遗漏） |

### 新增文件：无

## 5. 性能与内存预算

- 补绑只是给已有 uniform 赋值，**不新增纹理单元**（`uBaseSdfTex`/`uBaseInnerTex` 是片元共享声明，所有 Pass 早已计入 sampler 数）。
- 导出 inner 纹理生命周期：抽 helper 统一 destroy，避免泄漏。

## 6. 迁移与兼容

- 无字段迁移；`clipMode` 语义不变。
- 修复后预览与导出一致（此前预览全不裁、导出 inner 裁/外侧不裁）。

## 7. 验收与风险

### 验收（可测）

- **A5**：`clipMode ∈ {solid, inner, none}` 三档下，文本与图案层在同一 `badgeUv` 处 `sharedClipDist` 值逐点一致；solid 下底座外文字 alpha=0、none 下=255、inner 下边框带内文字被整段裁切。
- **单元**：`test-clip.cjs`/`test-base-sdf.cjs` 增补纹理绑定断言。

### 风险

| 风险 | 对策 |
| --- | --- |
| 裁切边缘硬锯齿（硬 discard） | 与图案层同式（共用 `sharedClipDist`），观感一致；如需软边单独评估（非本轮） |
| 环字跨边框带被内接形整段切（观感「缺字」） | 属 clipMode=1 语义正确；UI/文档明确提示 |
| 导出 inner 纹理泄漏 | 抽 helper 统一 destroy/复用 |

## 8. 待主控确认：无新增（clipMode 语义沿用总册 Q4 关联）

## 附：对接锚点速查表

| 锚点 | 位置 |
| --- | --- |
| 底座三场生成/打包 | `js/base-sdf.js:185-218` |
| 16bit pack | `js/sdf.js:197-200` |
| 解码 `baseSolidDist`/`innerDist` | `index.html:230-239` |
| `sharedClipDist` 唯一实现 | `index.html:251-257` |
| 图案 discard | `index.html:893-896` |
| 文本 discard | `index.html:836` |
| 预览 discard | `index.html:780` |
| 纹理上传（漏 text/preview） | `js/renderer.js:608-609`、`:625-626` |
| 多 filter 同步先例（LUT） | `js/renderer.js:675-684` |
| 导出绑定（漏 exportTextFilter 外侧） | `js/exporter.js:373-375`、`:424-428` |
| clipMode state/UI | `js/main.js:66-68`、`:2330-2332`；`js/ui.js:2353-2354` |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v0.1 | 2026-11-28 | 首版：纹理补绑（预览 4 套 + 导出 3 套）、验收 |
