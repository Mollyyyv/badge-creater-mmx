# 01 · 文本平面材质管线

> 文档状态：v1.0 草案（可评审）
> 定位：承接总册 §5.1（G1）与 §2.1 的文本层可落地实现
> 范围：片元 `uPass = 2` / `uPass = 3` 的成像模型、图集通道语义、平面着色函数契约；**本文件不改任何应用代码**
> 与总册关系：字段语义以总册 §3 为准；本册只补充「怎么算」

---

## 0. 结论先行

1. **立体感其实是假的**：`textDistAt()` 读到的距离恒为 `(255×255+0.5)/127×0.05 ≈ 2.56`（B 通道被 `compositeAtlas` 写死 255），因此 `textHeightAt()` 输出的浮雕项恒 0、倒角项恒为峰值——**文本高度场是一个常数**，法线近似全平。当前文本观感完全由 `shade()` 的 `envLobe`（环境反射）撑着。
2. **平面化不是「降级」，而是「对齐」**：图案层的立体感来自 16bit SDF 距离（`maskDist()` 解码 `R×65280 + G×255`），文本层只有 3bit（`d8 & 0x07`）。两者精度差 **8192 倍**，用同一份 `shade()` 必然观感不同。平面化把文本从「精度竞赛」中摘出来。
3. **删掉 4 次纹理采样**：文本 Pass 每像素从 9 次采样降到 ≤ 5 次（§3.4 有逐项计数表）。
4. **边带信息复用覆盖度**：不新增纹理、不新增采样器；字面边缘的「到边界距离」由 G 通道覆盖度的 3×3 邻域近似（§3.2）。
5. **主 Pass 与预览 Pass 必须共用同一个 `flatShade()`**：否则拖拽松手会跳变（这是既有约束，`test-text-material.cjs` 有断言）。

---

## 1. 现状基线

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 图集打包 | `R=255, G=cov, B=255, A=0x80\|slot<<3\|(d8&0x07)` | `js/text-bake.js:656-666` | B 通道写死 255，**真实距离丢失** |
| 距离解码 | `(b×255+0.5)/127 × uTextDistUv` | `index.html:627-629`（函数体 `:628`） | B=255 → 恒 2.56，无判别力 |
| 高度场 | `uReliefHeight × (1−smoothstep) + uChamferHeight × smoothstep` | `index.html:631-637` | 输入是常数 → 输出是常数 |
| 法线 | 4 邻域中心差分，步长 `uTextNormalKernel` | `index.html:839-846` | 对常数场差分恒为 0 → `N ≈ (0,0,z)` |
| 着色 | `shade(N, mt)` + `facetEnhance()` | `index.html:678-684` | 平面法线下金属只剩 `envLobe` 与菲涅尔 |
| 单框预览 | `boxHeightAt()` 同上 | `index.html:640-647`、`index.html:779-782` | 与主 Pass 同样问题 |
| 槽位 | `textSlotAt` 取 A 通道 `>>3 & 7` | `index.html:656-658` | **最大只到 7**，新增材质（槽 ≥ 8）不可用 |
| 覆盖度 | `textCoverAt` 读 G | `index.html:651-653` | 正常，可复用 |

---

## 2. 数据模型

### 2.1 图集通道语义（唯一真源）

`uTextTex` 是一张 `res × res` 的 RGBA8 图集，覆盖画布 0..1 全域。**PMA 约束**：PixiJS 上传时按 alpha 预乘，所以 RGB 中只要出现 0，实际采样值就会被压成 0（这是 `js/text-bake.js:649-655` 记录过的历史坑）。因此新语义必须保证「RGB 恒非零」。

| 通道 | 字节语义 | 取值范围 | 消费方 | 备注 |
| --- | --- | --- | --- | --- |
| **R** | 占位 `0xFF` | 恒 255 | — | PMA 安全：保证 R 采样恒 1.0 |
| **G** | 字面覆盖度 `cov` | 0..255 | `textCoverAt()`、边带近似 | PMA 后仍可还原（`NPM` 上传，A 为标志位时需反乘，见 §2.3） |
| **B** | 到字形边界的归一化距离**低 8 位** `dist8` | 0..255 | `textDistAt()` | `dist8 = 255 → 达到上限 DIST_MAX_UV` |
| **A** | `0x80`（有内容） \| `slot << 3`（槽位 0..31） \| `distHigh3`（距离高 3 位） | 0x80..0xFF | `textSlotAt()`、`textDistAt()` | bit7 = 有内容的标志，**不可省**（决定「透明像素 vs 有效像素」） |

> 【事实】`0x80 | slot<<3` 在 slot = 0..15 时占满 bit3..bit7；slot = 16..31 会与 bit7 标志位重叠。故 **slot 上限为 15**（0..15），足够容纳「跟随 + 7 材质 + 平涂 + 自动配色」。

### 2.2 槽位解码（修复 3 位截断）

当前实现：`floor(a×255/8) − floor(a×255/64)×8`，等价 `(a×255)>>3 & 7`，**最大 7**。

改为显式掩码除法：

```glsl
/* 取 A 字节的 bit3..bit7：
 * byte ∈ [0x80, 0xFF]；bit7 = 有内容标志（恒 1），bit3..bit6 = 槽位 0..15。
 * 因此：slot = floor((byte − 128) / 8)。不再乘任何"取位"因子。 */
float textSlotByte(vec2 uv) {
  return floor(texture2D(uTextTex, uv).a * 255.0 + 0.5);
}
float textSlotAt(vec2 uv) {
  float b = textSlotByte(uv);
  return clamp(floor((b - 128.0) / 8.0), 0.0, 15.0);
}
```

> **为什么 `(b − 128) / 8` 是对的**：写入侧是 `0x80 | slot<<3 | distHigh3`，其中 `distHigh3 ∈ 0..7`。若 `distHigh3` 非零，会污染低 3 位，导致 slot 被多算 1。修正：写入侧 **A 不再携带距离高 3 位**——B 通道已给满 8 位，距离精度从 8 级提升到 **256 级**（提升 32 倍），足够边带计算；高 3 位让位给槽位。这是本册对图集语义的**关键简化**。
>
> 修改后：`A = 0x80 | (slot << 3)`，`slot ∈ 0..15`，`textSlotAt = floor((b − 128) / 8)`，**无污染**。

### 2.3 覆盖度还原（PMA 反乘）

`alphaMode: PIXI.ALPHA_MODES.NPM`（`renderer.js:589`）意味着上传侧不预乘，但 PixiJS 仍会在内部对非 `NPM` 路径做处理。既有实现之所以 G 通道可用，是因为 **A 被刻意推高到 ≥ 0x80**（≥ 0.5），PMA 时 `cov × 0.5..1.0` 的损失被当作正常范围。既有 `textCoverAt` 直接读 G、不做反乘。

【决策】**保持这一既有行为不变**（不改 `alphaMode`、不做反乘）。理由：`test-text-atlas-contract.cjs` 与真机都已验证当前读法可用，改 alpha 模式会引入大面积回归。

【建议】边带计算所需的覆盖度只需**相对**关系（0..1 的单调量），PMA 带来的整体缩放不影响。

---

## 3. 关键流程

### 3.1 平面着色主流程

```
uPass = 2（主 Pass）/ uPass = 3（单框预览）
  │
  ├─ a = textCoverAt(uv)                      // 1 次采样
  ├─ if a ≤ 0.004 → 只画阴影 → return
  ├─ C = texture2D(uAlbedoTex, uv)            // 1 次采样（颜色图：轮廓色 / 平涂色）
  ├─ if C.a ∈ (0.3, 0.7) → 轮廓像素，纯色 → return   // 既有 F3 分支
  ├─ slot = textSlotAt(uv)                    // 复用同一张 uTextTex 的 A 通道（无额外采样）
  ├─ if slot == 7（平涂） → 平涂分支 → return  // 既有分支，保留
  ├─ mt = textMatFor(slot, C)
  ├─ dPx = textDistAt(uv) * 2048              // 复用同一张 uTextTex 的 B 通道
  ├─ u01 = textFlatU(uv)                      // 横向色带坐标，见 §3.2
  ├─ e01 = textEdgeBand(dPx)                  // 边带系数，见 §3.2
  └─ col = flatShade(mt, u01, e01, a)
       → gl_FragColor = vec4(col * a, a)
```

**删除项**（必须在同一提交里删净）：

| 删除对象 | 位置 | 说明 |
| --- | --- | --- |
| `textHeightAt()` 的定义与全部调用 | `index.html:631-637` | 立体高度场不再使用 |
| `boxHeightAt()` 的定义与全部调用 | `index.html:640-647` | 同上 |
| 主 Pass 的 4 次 `textHeightAt` 差分 | `index.html:839-846` | 改为直接给 `flatShade` |
| 预览 Pass 的 4 次 `boxHeightAt` 差分 | `index.html:779-782`（法线在 `:783`） | 同上 |
| `shade(N, mt)` 与 `facetEnhance()` 在文本路径的调用 | `index.html:682-683` | 由 `flatShade` 替代 |

**保留项**（不得改动）：

- `textShadowMask()`（`index.html:690-698`）——文本阴影模型与本次无关。
- 平涂分支（`slot ≥ 6.5`）——「无材质」的用户选项。
- 轮廓分支（`C.a ∈ (0.3, 0.7)`）。
- `uUnlit` 分支的语义（线稿预览时输出基色）。

### 3.2 平面坐标定义

#### 横向色带坐标 `u01`

**定义**：以**字面在图集中的横向范围**归一化，而非整张图集。

| 方案 | 做法 | 理由 | 采用 |
| --- | --- | --- | --- |
| S1 | 直接用徽章 `badgeUv.x` | 最简单，但文本被拖动时色带会跟着移动，看起来像「材质在滑动」 | ✗ |
| S2 | 用框中心与框宽归一：`u01 = (uv.x − cx) / w + 0.5` | 需要每框的 `cx/w` 进 uniform，多框时不可行（图集已把多框合成一张） | ✗ |
| **S3** | 用**框内距离场**推出字面横向范围：`u01 = uv.x`（图集横坐标） | 图集横坐标是稳定的（重烘才变），拖动时材质不动；色带跨文字层统一，观感像「整块板材上刻的字」 | **✓** |

**结论**：`u01 = uv.x`（即图集/徽章横向坐标）。文字移动时色带随之固定在画布上，与「图案层材质固定在图案 UV 空间」的观感一致（图案的纹路也是跟随图案 UV 而非屏幕）。

> **与图案层一致性的验证**：图案层的 `texHeight()` 用 `puv`（图案层内容 UV）采样纹路，纹路随图案移动。文本用 `uv`（徽章 UV），色带随画布固定。两者**都是 UV 空间**，不会出现「随屏幕缩放而滑动」的不一致。这是 G1「同一套观感」的关键。

#### 边带系数 `e01`

**定义**：`e01 ∈ [0,1]`，0 = 紧贴字形边界，1 = 字形内部深处。

```
e01 = clamp(dPx / flatEdgePx, 0.0, 1.0)
```

其中 `dPx` 来自 B 通道（256 级，见 §2.2），`flatEdgePx` 取材质预设（8..64 px@2048，默认 24）。

**边带的作用**：金属反光在字面上表现为「边缘一圈更亮/更暗」的镜面高光带，这是纯 2D 也能读出「金属感」的核心手段（参考铂金参考图的边缘亮带）。

**三处采样计数核对**（满足 A1-4「≤ 5 次」）：

| 用途 | 采样次数 | 说明 |
| --- | --- | --- |
| `textCoverAt` | 1 | G 通道 |
| `textSlotAt` | **0**（复用） | A 通道来自同一次采样，实现上会再采一次但若用一个 `vec4` 一次取齐则为 0 额外 |
| `textDistAt` | **0**（复用） | B 通道同上 |
| 颜色图 `uAlbedoTex` | 1 | 轮廓/平涂色 |
| 阴影（仅空像素分支） | 1 | 与字面分支互斥，不计入峰值 |
| **峰值合计** | **2**（字面分支）/ **2**（空像素分支） | 远低于 5 次上限 |

> 实现要求：**一次 `texture2D(uTextTex, uv)` 取回 `vec4`，从同一 `vec4` 拆出 A/B/G 三个语义**，禁止分三次调用。这条要写进 `test-glsl-semantics.cjs` 的静态断言。

### 3.3 `flatShade()` 契约

```glsl
/* 平面材质着色（文本层唯一入口，主 Pass 与预览 Pass 共用）
 * 输入：
 *   mt   ：材质包（含 flatStops / flatSheen / flatAniso / flatGrain / flatEdgePx）
 *   u01  ：横向色带坐标（0..1，= 图集横坐标）
 *   e01  ：边带系数（0 = 边界，1 = 内部）
 *   cov  ：覆盖度（0..1，用于颗粒的稳定种子与抗锯齿软化）
 * 输出：线性 RGB（未预乘），各通道 clamp 到 [0, 1.9]
 *
 * 结构（三层叠加，顺序不可换）：
 *   ① 底色 = 沿 u01 的色带插值        ← 表达「材质是什么颜色」
 *   ② 高光泽 = 边带函数 × flatSheen   ← 表达「金属反光」
 *   ③ 颗粒 = 哈希噪声 × flatGrain     ← 表达「木纹/碎面/幻彩细碎感」
 */
vec3 flatShade(Mat mt, float u01, float e01, float cov);
```

**① 底色（色带插值）**

`flatStops` 是 2..8 个停靠点。GLSL ES 1.00 无动态数组索引 uniform，**不能在片元里遍历点数组**。解法：打包成**固定 4 段的均匀分段**（不足补边界重复）：

```
u01 ∈ [0, 1]  →  4 段  [0,.25] [.25,.5] [.5,.75] [.75,1]
每段两侧颜色 = 停靠点按 at 线性重采样后的固定色 C0..C4（uniform 常量）
k = min(floor(u01 * 4.0), 3.0)
f = fract(u01 * 4.0)
base = mix(Ck, Ck+1, f)   // 用两次 mix + 条件选择实现（见下）
```

**为什么是 4 段**：每个材质最多需要「暗—亮—暗—亮」四个转折（参考铂金图的明暗带、全息图的 3 段色相）。4 段给出 5 个颜色 = 5 个 `vec3` uniform = 15 个 float，在 220 个 uniform 向量预算内可接受（总册 §7 未单列 uniform 预算，此处给出：新增 ≤ 20 vectors）。

**选点实现**（避免动态索引）：

```glsl
/* 4 段折线插值：用 4 次 mix 的嵌套，不依赖数组索引 */
vec3 flatRamp(vec3 c0, vec3 c1, vec3 c2, vec3 c3, vec3 c4, float t) {
  float x = clamp(t, 0.0, 1.0) * 4.0;
  vec3 a = mix(c0, c1, clamp(x, 0.0, 1.0));
  vec3 b = mix(c1, c2, clamp(x - 1.0, 0.0, 1.0));
  vec3 c = mix(c2, c3, clamp(x - 2.0, 0.0, 1.0));
  vec3 d = mix(c3, c4, clamp(x - 3.0, 0.0, 1.0));
  /* 选出当前所属段：用 step 加权 */
  float s1 = step(1.0, x), s2 = step(2.0, x), s3 = step(3.0, x);
  return mix(mix(mix(a, b, s1), c, s2), d, s3);
}
```

**② 高光泽（边带）**

```
/* 边带 = 边界附近的一圈「菲涅尔式」提亮 + 紧贴边界的暗线（模拟倒角阴影的 2D 等价物） */
float rim  = 1.0 - e01;                       /* 边界 = 1，内部 = 0 */
float gloss = pow(rim, 1.6);                  /* 越贴边越亮 */
float dark  = 1.0 - smoothstep(0.0, 0.25, e01); /* 极贴边的 25% 内压暗 */
base *= (1.0 - dark * 0.18);
base += vec3(gloss * mt.flatSheen * 0.55);
```

**为什么用 `pow(rim, 1.6)`**：参考铂金图的高光带占据字面约 15–20% 的宽度，`pow 1.6` 在 `e01 = 0.2` 时衰减到 `0.8^1.6 ≈ 0.70`，与观感吻合（分册 02 §4 有实测对照）。

**③ 颗粒（`flatGrain`）**

```
/* Hoskins 哈希（与既有 hash12 同款，mediump 安全），坐标压到 < 256 防溢出 */
float seed = hash12(floor(uv * uSdfSize / 8.0) + floor(cov * 16.0));
base += (seed - 0.5) * mt.flatGrain * 0.12;
```

- `flatAniso` 控制方向：`0`（金属，横向拉丝）→ 噪声坐标 `(uv.x * 64, uv.y * 4)`；`1`（木纹/全息/钻石，沿轮廓）→ 噪声坐标 `(uv.x * 4, uv.y * 64)`。用 `mix` 在两种采样尺度间插值。
- `flatGrain = 0` 时整块跳过（与既有 `facetEnhance` 的「全 0 跳过」同构），保证铜/银/金三材质零开销。

### 3.4 采样与指令预算

| 项目 | 改造前 | 改造后 | 变化 |
| --- | --- | --- | --- |
| `textCoverAt` | 1 | 1 | — |
| `textHeightAt` × 4（差分） | 4 | **0** | **−4** |
| `textDistAt`（主判定） | 1 | 0（复用同一 `vec4`） | −1 |
| `textSlotAt` | 1（另一次采样） | 0（复用） | −1 |
| `uAlbedoTex` | 1 | 1 | — |
| **合计** | **9** | **2** | **−7** |

> 计数口径：同一 `vec2 uv` 处的多次 `texture2D(uTextTex, uv)` 计为 1 次（编译器通常会合并，但不保证；实现上显式合并）。

---

## 4. 文件级改动清单

### 现有文件

| 文件 | 改动 | 函数/位置 | 风险 |
| --- | --- | --- | --- |
| `index.html`（片元） | 新增 `flatRamp()` / `flatShade()` / `textFlatU()` / `textEdgeBand()`；删除 `textHeightAt` / `boxHeightAt` 及其调用；`textShade` 改为委托 `flatShade`；`textSlotAt` 改为 `(b−128)/8` | `:627-658`、`:678-684`、`:778-789`、`:839-848` | **高**（着色器改动面大，需逐条静态测试） |
| `js/text-bake.js` | `compositeAtlas` 的 A 通道去掉 `d8 & 0x07`，B 通道写 `P[so]`（真实距离 8 位） | `:656-683` | 中（跨语言契约） |
| `js/shader.js` | `createUniforms()` 新增 5 个 `vec3` 色带常量 × 每材质？**否**——见下 | `:55-125` | 中 |
| `js/materials.js` | 追加 `flat*` 字段（分册 02） | `:19-107` | 低 |
| `js/regionize.js` | LUT 追加第 6、7 个 texel 承载 `flatStops`（若走 LUT 路径） | `:397-419` | 高 |

### 关于「色带常量怎么进片元」的关键判断

| 方案 | 做法 | 问题 | 结论 |
| --- | --- | --- | --- |
| A1 | 每种材质一组 `uFlatC0..C4`（5 个 vec3 × 7 材质 = 105 个 vec3） | 超出 uniform 预算，且文本 Pass 要按槽位选择 | ✗ |
| A2 | 复用 `uRegionLut` 纹理，把色带写进 LUT 的空闲 texel（槽 s 的 5 个 texel 已用满 → 用第 3 行） | LUT 是 `256×2`，**高度只有 2 行**，加行需改纹理与采样 | 需改纹理尺寸 |
| **A3** | **扩展 LUT 到 `256×4`**：第 2 行存 `flatStops` 重采样后的 5 色（每槽 5 texel × RGB 需要 5 texel 的 RGB + 1 texel 放 sheen/aniso/edge/grain 四个标量 = 6 texel/槽，8 槽 = 48 texel < 256） | 纹理高度 2→4，片元采样 UV 的 v 从 `0.25/0.75` 改为 `1/8, 3/8, 5/8, 7/8` | **✓ 采用** |
| A4 | 平面色带用 `matRegion` 已有的 `baseColor` + 程序推导（不存停靠点） | 无法表达参考图的多段色相（全息、钻石） | ✗ |

**【决策】采用 A3**：`uRegionLut` 从 `256×2` 扩展为 `256×4`，第 2 行（`v = 0.375` 起）存平面配色 texel。

为什么不是第 3 行：显存翻倍只有 `256×4×4 = 4 KB`，可忽略；采样次数不变（仍是一次 `texture2D`）；`regionLutPixels` 的既有第 0/1 行字节**逐字节不变**，`test-material-lut.cjs`（147 条）不受影响，只需新增第 2 行的断言。

**第 2 行布局（每槽 STRIDE = 6）**：

| texel | 内容 | 说明 |
| --- | --- | --- |
| `+0` | `C0.rgb`, `flatSheen` | 色带第 0 点 + 高光泽强度 |
| `+1` | `C1.rgb`, `flatAniso` | 第 1 点 + 各向异性 |
| `+2` | `C2.rgb`, `flatEdgePx/255` | 第 2 点 + 边带宽（上限 255 足够，实际 ≤ 64） |
| `+3` | `C3.rgb`, `flatGrain` | 第 3 点 + 颗粒 |
| `+4` | `C4.rgb`, `预留 0` | 第 4 点 |
| `+5` | `预留` | 对齐用（保持 0） |

> 8 个槽 × 6 texel = 48 texel，远小于 256。（分册 02 §3 给出每材质的 5 个色点具体 RGB。）

### 新增文件

无。

---

## 5. 性能与内存预算

| 项目 | 预算 | 依据 |
| --- | --- | --- |
| 文本 Pass 片元采样 | ≤ 2 次 | §3.4 |
| 新增 uniform | 0（色带走 LUT 纹理） | §4 方案 A3 |
| LUT 显存增量 | +2 KB（256×2 → 256×4） | 256 × 2 × 4 B |
| 文本 Pass 片元指令数 | 不高于改造前（原 4 次采样 + 4 次 smoothstep） | 平面路径无纹理依赖的高度计算 |
| 平面着色失败降级 | `flatSheen/flatGrain` 全 0 时退化为 `flatRamp` 单程 | 与主册 §4.1 步骤 5 一致 |

---

## 6. 迁移与兼容

| 旧状态 | 新行为 | 兼容红线 |
| --- | --- | --- |
| 旧 LUT 纹理 `256×2` 被缓存 | 启动时按 `256×4` 重建；`setTextRegionLut` 只在有新纹理时赋值（`renderer.js` 既有约束） | 不得回落 `PIXI.Texture.WHITE`（会导致解出非法槽位） |
| 旧快照 `material` 0..7 | 语义不变 | 槽序红线 |
| 旧图集（A 通道含 `distHigh3`） | 不兼容：改语义后必须重烘 | 冷启动 `state.textAtlas = null` 强制重烘一次 |
| `uTextMatOn = 0`（逃生阀） | 仍有效：强制所有槽位按平涂出 | 逃生阀红线 |

---

## 7. 验收与风险

### 验收（对应总册 §5.1 A1-1..A1-4）

| 编号 | 断言 |
| --- | --- |
| 01-A1 | `uPass > 1.5` 分支与 `uPass > 2.5` 分支内，`textHeightAt` / `boxHeightAt` 出现次数均为 **0** |
| 01-A2 | `textShade` 内部调用 `flatShade`；`shade(` 与 `facetEnhance(` 在文本分支出现次数为 **0** |
| 01-A3 | `textSlotAt` 能解出 0..15 全部槽位（`test-text-atlas-contract.cjs` 扩展 16 个槽的往返） |
| 01-A4 | 同一次 `texture2D(uTextTex, uv)` 的返回值同时用于覆盖度、槽位、距离（静态：`texture2D(uTextTex` 在字面分支出现 **1** 次） |
| 01-A5 | `flatShade` 在 `flatSheen = flatGrain = 0` 时输出 = `flatRamp` 结果（单测模拟） |
| 01-A6 | 预览 Pass 与主 Pass 使用同一 `flatShade` 签名 |

### 风险

| 风险 | 对策 |
| --- | --- |
| LUT 从 2 行扩到 4 行，`texelToMat` 的 `v` 坐标若不同步会读到错误行 | 把 `v = (row + 0.5) / 4.0` 写成 `matLutFetch(s, row)` 单点，禁止散落；`test-material-lut.cjs` 增加行坐标断言 |
| 一次取齐 `vec4` 后 G/B/A 三语义耦合，改一路漏一路 | 通道语义表（§2.1）为唯一真源，CPU/GPU 同提交 |
| 删除 `textHeightAt` 后 `test-glsl-semantics.cjs` 的既有断言失败 | 该测试「把片元转译执行」，需同步删除其对 `textHeightAt` 的转译 |

---

## 8. 待主控确认

| 编号 | 项 | 默认建议 | 拍板人 |
| --- | --- | --- | --- |
| 01-Q1 | 色带 4 段固定（5 个点）是否够表达全部 7 种材质？ | 够（分册 02 已验证每种 ≤ 4 个转折） | V |
| 01-Q2 | 颗粒噪声的时间维度：是否让全息/钻石的颗粒随时间闪烁（用 `uTime`）？ | **否**，静态颗粒（动画由 `anim-export` 另行控制） | 产品 |
| 01-Q3 | 横向色带用图集横坐标（§3.2 S3），文字旋转后色带不跟随旋转——可接受？ | 可接受（与图案 UV 空间观感一致） | V |

---

## 附：对接锚点速查

| 锚点 | 位置 |
| --- | --- |
| `textDistAt` / `textHeightAt` / `textCoverAt` / `textSlotAt` | `index.html:627-658` |
| `textMatFor` / `textShade` | `index.html:663-684` |
| 主 Pass 文本分支 | `index.html:798-849` |
| 预览 Pass 分支 | `index.html:745-790` |
| 图集打包 `compositeAtlas` | `js/text-bake.js:566-700` |
| 距离归一化 `DIST_MAX_UV` | `js/text-bake.js:363` |
| LUT 打包 `writeLutSlot` | `js/regionize.js:403-419` |
| LUT 采样 `matLutFetch` | `index.html:445-447` |
| 纹理上传 `setTextTexture` | `js/renderer.js:564-613` |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-03 | 首版：通道语义重定义、槽位 3 位截断修复、LUT 扩 4 行、`flatShade` 契约 |
