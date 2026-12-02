# 01 · 文本渲染管线解耦

> 文档状态：v2.0 草案（可评审）
> 定位：承接总册 §5.1（G1）
> 范围：文本独立片元的完整接口、uniform 契约、Filter 拆分、降级策略；**本文件不改任何应用代码**
> 与总册关系：字段语义以总册 §3 为准，本册只补充「怎么拆」

---

## 0. 结论先行

1. **当前三层共用一个片元**【事实】：`renderer.js:246` 读一次源码，`baseFilter`/`textFilter`/`previewFilter` 全用它（`:247`、`:253`、`:262`），靠 `uPass` 分流。
2. **拆分后反而更安全**：合一时声明 **9 个 sampler**（超 WebGL1 保证的 8 个）；拆开后图案片元 8 个、文本片元 **2 个**，双双合规。
3. **文本片元不碰几何**：纯 uniform 特征色 + 字形图的覆盖度与距离，不做 SDF/高度/法线/光照。**v2 起也不采样任何材质贴图**。
4. **文本 Filter 失败不得影响图案层**：维持 `renderer.js:252-260` 的独立 try/catch，并增加「降级纯色」。
5. **`uUnlit` 语义保留**：线稿预览只输出纯色。

---

## 1. 现状基线

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 片元读取 | `readFragmentSrc()` 读一份源码 | `js/renderer.js:246` | 单份 |
| 三 Filter | 共用 `frag` | `js/renderer.js:247`、`:253`、`:262` | 完全共用 |
| 分流 | `if (uPass < 0.5) / > 2.5 / > 1.5` | `index.html` | 分支耦合 |
| 文本着色 | `flatShade`（横向 5 色带） | `index.html` | 需整体替换（分册 02） |
| 文本依赖图案参数 | 共用 `uChamfer*/uRelief*/uLightDir` 等 | `index.html` | 改图案影响文本 |
| sampler 总数 | 9 个 | `index.html` | 超 8 |

---

## 2. 数据模型

### 2.1 文本片元 uniform 清单（共 14 个）

| uniform | 类型 | 语义 | 范围/默认 |
| --- | --- | --- | --- |
| `uTextTex` | sampler2D | 字形图集（G=覆盖度，B=距离低 8 位，A=标志） | — |
| `uTextColorTex` | sampler2D | 轮廓色 / 纯色图 | — |
| `uTextOn` | float | 有无文本 | 0/1 |
| `uC0`,`uC1`,`uC2`,`uC3`,`uC4` | vec3 ×5 | 特征色，C0 最暗 → C4 最亮 | 0..1 |
| `uMatOn` | float | 材质总开关（逃生阀） | 0/1，默认 1 |
| `uStrokeHalfPx` | float | 典型笔画半宽 px@2048 | ≥2，默认 12 |
| `uGradStrength` | float | 立体强度 | 0.25..4，默认 1 |
| `uGradContrast` | float | 渐变对比 | 0.5..2，默认 1 |
| `uGradBias` | float | 亮区偏移 | -0.5..0.5，默认 0 |
| `uTextDistUv` | float | 距离解码系数 | 0.05 |
| `uViewScale`,`uViewOffset` | vec2 | 相机 | — |
| `uAaPx` | float | 抗锯齿 | — |
| `uTextShadowOn/MaxDist/Alpha/Color/Offset` | — | 阴影 | 沿用 |

### 2.2 禁止出现在文本片元的标识符（静态检查清单）

```
uSdfTex  uBaseSdfTex  uBaseInnerTex  uPaintTex  uIdTex  uRegionColorTex  uRegionLut
uChamferWidth  uChamferHeight  uChamferFalloff  uReliefHeight  uReliefSoft
uBaseHeight  uDepthScale  uMaskRange  uOuterRange  uSdfSize  uEps  uSlopeCap  uLineMode
uLightDir  uFillDir  uLightColor  uLightIntensity  uAmbientLight  uFillIntensity
uEnvStr  uFacetScale  uFacetTilt  uSparkle  uDispersion  uTransmission
uHoloOn  uHueSpeed  uHoloStrength  uBaseColor  uAmbient  uDiffuse  uSpecular
uShininess  uMetallic  uRoughness  uIor  uPass  uBaseEnabled  uBaseClip  uClipMode
uTextMatTex  uMatCell  uMatTile  uMatRot  uMatContrast      ← v1 贴图方案遗留，v2 不得出现
```

> 最后一行的 5 个是 **v1 贴图方案**的 uniform，v2 明确不引入。静态检查同时守护「别把 v1 的东西漏进来」。

### 2.3 多框材质不同的处理

每个文本框有自己的 `matId`。文本图集把所有可见框合成**一张**图，片元看到的是合成后的像素 —— 那么「不同框不同材质」怎么实现？

| 方案 | 做法 | 问题 | 结论 |
| --- | --- | --- | --- |
| M1 | 每框一个 sprite + Filter | Filter 随框数增长，违反既有约束 | ✗ |
| M2 | 把材质 id 打包进字形图集通道 | 4 个通道已各有用途（G 覆盖度 / B 距离 / A 标志 / R 占位） | ✗ |
| **M3** | **新增 1 通道小图 `uTextMatIdTex`**（每像素存材质索引） | 多 1 个采样器（文本片元 2→3，仍 ≤8） | **✓ 采用** |

**【决策】采用 M3**：`uTextMatIdTex` 与字形图集同分辨率，`compositeAtlas` 合成时顺便写入每像素的材质索引（0..6，255 = 纯色）。

**片元侧**：由于特征色是 uniform（不是表），无法按像素索引取不同材质的 5 个色 —— 因此**逐像素多材质需要用「把 7 组特征色打包进一张 256×1 的 1D 纹理」**。

| 方案 | 做法 | 评价 |
| --- | --- | --- |
| N1 | 7 组 × 5 色 = 35 个 texel，打包进 256×1 纹理（`uColorLut`） | 加 1 采样器（文本片元 4 个，仍 ≤8）；**支持多框异材质** |
| N2 | 只支持「所有框同一材质」（写 `uC0..uC4` 单组 uniform） | 采样器 3 个；但多框异材质做不了 |

**【决策】N1**：用 `uColorLut`（256×1，RGBA8：每材质 5 个 texel，RGB = 色值）替代 5 个 vec3 uniform。

- 优点：多框异材质天然支持；切材质只改 `uTextMatIdTex` 的像素（其实连重传都不用——图集重建时顺带更新）。
- 代价：多 1 个采样器（共 4 个，仍远低于 8）。

> **这样 uniform 清单调整为**：去掉 `uC0..uC4`，增加 `uColorLut`（sampler）与 `uTextMatIdTex`（sampler）。总采样器 = 字形 + 颜色 + 色表 + 材质索引 = **4 个**。

### 2.4 采样器最终清单（4 个，均 ≤ 8）

| # | 采样器 | 用途 |
| --- | --- | --- |
| 1 | `uTextTex` | 字形（覆盖度 + 距离） |
| 2 | `uTextColorTex` | 轮廓 / 纯色 |
| 3 | `uTextMatIdTex` | 每像素材质索引 |
| 4 | `uColorLut` | 7 组 × 5 特征色 |

---

## 3. 关键流程

### 3.1 文本片元主流程（伪代码契约）

```
main():
  1. badgeUv = 相机逆变换
  2. if uTextOn < 0.5 → discard
  3. TX = texture2D(uTextTex, badgeUv);  a = TX.g;  dPx = dist(TX)
  4. if a <= 0.004 → 只画阴影 → return
  5. C = texture2D(uTextColorTex, badgeUv)
  6. if C.a ∈ (0.3, 0.7) → 轮廓像素：纯色 → return
  7. matIdx = texture2D(uTextMatIdTex, badgeUv).r * 255
  8. if matIdx < 250 and uMatOn > 0.5:
        t = clamp(dPx / max(uStrokeHalfPx,2) * uGradStrength + uGradBias, 0, 1)
        t = clamp((t-0.5)*uGradContrast + 0.5, 0, 1)
        c0..c4 = lutFetch(matIdx, 0..4)      // uColorLut
        col = ramp5(c0,c1,c2,c3,c4, t)
     else:
        col = C.rgb                            // 纯色
  9. if uUnlit > 0.5 → col = C.rgb
 10. gl_FragColor = vec4(col * a, a)
```

**关键**：第 8 步只有 1 次除法、2 次 clamp、5 次 mix、5 次 LUT 采样 —— 无几何计算。

### 3.2 Filter 创建与降级

| 步骤 | 做什么 | 失败/降级 |
| --- | --- | --- |
| 1 | 读 `#text-fragment-shader` | 缺失 → 抛 `NO_TEXT_SHADER` |
| 2 | 创建 `textFilter`（独立 try/catch） | 失败 → 文本层不渲染，**图案层正常** |
| 3 | 创建 `textPreviewFilter` | 失败 → 拖拽走 CPU 重合成 |
| 4 | 编译失败写日志 | `NS.ui.appendLog`，用户可见 |

### 3.3 销毁与重建

Filter 只在 `renderer.init()` 创建一次（遵循既有约束）。切材质不重建 Filter、不重传纹理（图集重建时一并更新 `uTextMatIdTex`）。

---

## 4. 文件级改动清单

| 文件 | 改动 | 位置 | 风险 |
| --- | --- | --- | --- |
| `index.html` | **新增** `#text-fragment-shader` | 现有片元之后 | 中 |
| `index.html` | **删除**原片元的 `uPass > 1.5` 与 `uPass > 2.5` 两块 | 文本/预览分支 | **高** |
| `index.html` | 删除仅文本使用的 `flatShade`/`flatRamp`/`textShade`/`textMatFor` | 文本函数区 | 中 |
| `js/shader.js` | `readTextFragmentSrc()`、`createTextUniforms()`、`syncTextMatUniforms()` | 新增 | 中 |
| `js/renderer.js` | `textFilter`/`previewFilter` 改用文本片元 | `:246-267` | **高** |
| `js/renderer.js` | 绑定 `uTextMatIdTex`、`uColorLut` | `:564-613`、`:918` | 中 |
| `js/text-bake.js` | `compositeAtlas` 额外产出材质索引图 | `:566-700` | 中 |

---

## 5. 性能与内存

| 项目 | 预算 |
| --- | --- |
| 文本片元采样 | ≤ 4 次（字形/颜色/材质索引/色表；阴影分支互斥） |
| Filter 数量 | 固定 2 个 |
| 切材质开销 | ≤ 1 次图集重建（成本同现有） |
| 新增显存 | 色表 256×1×4B = 1 KB；材质索引图 = 字形图集同尺寸（≤16 MB，与现有同量级） |

---

## 6. 迁移与兼容

| 旧状态 | 新行为 | 红线 |
| --- | --- | --- |
| 旧 LUT 平面配色行 | 文本不再读 | 图案层仍读第 1 行 |
| `box.material` | 忽略 | 字段保留 |
| 描边 / 轮廓 | 不变 | **必须保持** |
| `uUnlit` | 只出纯色 | 保持 |
| 阴影 | 不变 | 保持 |

---

## 7. 验收与风险

| 编号 | 断言 | 通过标准 |
| --- | --- | --- |
| 01-A1 | 文本片元不含禁用标识符 | 命中 **0** |
| 01-A2 | 文本片元 ≠ 图案片元（SHA256） | 不同 |
| 01-A3 | `textFilter` 由文本源码创建 | 静态匹配 |
| 01-A4 | 文本 Filter 失败不影响图案层 | 构造失败场景验证 |
| 01-A5 | `flatShade`/`flatRamp` 零引用 | 0 |
| 01-A6 | 文本片元采样器 ≤ 4 | 计数 |

**风险**：从合一片元删文本分支时误删图案代码 → 前后逐段 diff + `test-glsl-lint` 双重把关。

---

## 8. 待主控确认

| 编号 | 项 | 默认建议 | 拍板人 |
| --- | --- | --- | --- |
| 01-Q1 | 采用 N1（色表纹理，支持多框异材质）还是 N2（单组 uniform，仅同材质） | **N1** | R |
| 01-Q2 | 材质索引图是否与字形图集同分辨率 | 是 | P |
| 01-Q3 | `uUnlit` 行为 | 只出纯色 | V |

---

## 附：对接锚点速查

| 锚点 | 位置 |
| --- | --- |
| `readFragmentSrc` | `js/shader.js:28-32` |
| Filter 创建 | `js/renderer.js:246-267` |
| 文本 Pass 分支 | `index.html` `uPass > 1.5` 块 |
| `flatShade` | `index.html` |
| 字形图集上传 | `js/renderer.js:564-613` |
| `setTextRegionLut`（可复用为 `uColorLut` 上传） | `js/renderer.js:918` |
| `compositeAtlas` | `js/text-bake.js:566-700` |
| uniform 预声明 | `js/shader.js:55-125` |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v2.0 | 2026-12-03 | 去掉贴图 uniform；改用 **色表纹理 N1**（支持多框异材质），采样器 4 个；补充禁用清单含 v1 遗留名 |
| v1.0 | 2026-12-03 | 首版（贴图方案） |
