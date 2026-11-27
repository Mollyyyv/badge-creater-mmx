# 文本图层 · 画布裁切 / 材质体系 / 光照阴影 / 设计能力 —— 总册

> 版本 v1.0 · 日期 2026-11-27 · 状态：可评审（只做设计，不改代码）
> 需求来源：用户口述三条强制项 + 「其他设计由你计划」
> 关联历史：`plan/2026-11-25_文本渲染与导出修复方案/文本出界截断·边框默认值·平涂阴影计划.md`（§C1/C3 未落地）、`文本材质恢复计划.md`（slot 7 平涂 + 阴影方向已落地一半）、`plan/2026-11-24_图层入口与文本体系优化方案/03-text-material.md`
> 阅读顺序：本册 → `roles.md` → `p0-task-cards.md` → 按角色读分册 01–04

---

## 0. 一页结论

**现状本质**：文本层与图案层共用「徽章 UV 0..1」这一个坐标系，于是出现了三处不对称：① 文本合成图（atlas）与片元都按 `badgeUv ∈ [0,1]` 裁切，而图案/底板的可见边界是底座 `uBaseClip`，所以在把徽章放大/平移后，**文字被画布矩形在字中间切断，而图案仍然完整**；② 文本材质通路没有闭环——文本/预览过滤器的光向 uniform 从未被写（`uLightDir` 恒 `[0,0,1]`）、`uTextNormalKernel` 从未被赋值（法线退化成 `normalize(0,0,1)`）、主 Pass 根本没有 `shade(N, mt)`、LUT 只在区域编辑路径上传（可能是占位白纹理 → 解出 `holoStrength=1`）、`matRegion` 丢弃 `uLineMetalFill`——**任一条都会让用户看到「一选材质就全息/纯色」**；③ 平涂阴影的长度用错公式（`uTextShadowLen × (1−uLightDir.z)`，不含 `tanθ`，仰角 45° 时只有 14px@2048），且 9 点环形采样只能模糊不能拉长，阴影相对字形**既没有方向偏移也没有拉伸**。

**目标**：把文本层升级为「与图案层同级、可在整个画布内自由排版并被同一光照点亮」的图层：画布内零裁切、材质槽与图案层逐字段一致、平涂阴影按光源方位/仰角真实伸缩，并补一组设计侧能力（预设、材质同步、轮廓线、轻量阴影）。

**落地顺序**（5 个阶段 + 1 次基线登记，共 18 人日，详见 §9 与 `p0-task-cards.md`）：

| 阶段 | 主题 | 人日 | 阻断条件 |
| --- | --- | --- | --- |
| S0 | 基线与像素回归脚本登记（先做，供所有阶段门对照） | 0.5 | 基线未登记 |
| S1 | 画布全域显示（裁切解耦 + 自动适配取景 + 选框/命中域同步） | 2.75 | 浏览器 6 枚基准断言未全绿 |
| S2 | 材质闭环（光照 uniform 同步 / 法线 / LUT 双向往返 / 联合矩阵） | 3.0 | 往返 ΔE 或基准像素超标 |
| S3 | 平涂阴影与光照可视化（光源方位标尺 / 相对拖影） | 2.5 | 四方向 + 五档仰角复现失败 |
| S4 | 设计能力（预设/同步/轮廓细节/轻量阴影/动画预览导出） | 4.0 | F1–F4 任一验收失败 |
| S5 | 收尾（导出 4096 重烘、文档、全量回归、快照迁移） | 2.5 | 全量测试非全绿或旧快照打不开 |
| — | LEAD 评审 / 文档 / ADR | 2.5 | — |
| — | 合计 | **18.0** | — |

---

## 1. 目标 / 非目标 / 成功标准

### 1.1 目标

| 编号 | 目标 | 用户可见结果 |
| --- | --- | --- |
| G1 | **文本在整个画布内完全渲染、不被任何裁切** | 把徽章放大到超出视口、或把文本框拖到徽章边缘外，文字仍然完整；只有「底座/边框」这一道与图案层相同的物理边界会挡住它（且该边界可用「不裁切」关闭） |
| G2 | **文本材质与图案层一致** | 材质槽 1..6 = 图案层那六种材质（铜/银/金/铂金/钻石/全息），0 = 跟随全局；选中任意一种，**渲染结果与该材质在图案层上的观感一致**，不再退化成全息/纯色 |
| G3 | **平涂材质（槽 7）有与光照联动的阴影** | 拖主光方位：阴影始终落在**光源对面**并随之旋转；光越斜（仰角越低）阴影越长，仰角接近 90° 时封顶为最长，不再变化 |
| G4 | **面向设计的能力补充** | 文字预设、材质同步（层内/框间/跟随图案）、轮廓线细节、轻量投影、光照动画一键预览与导出视频 |

### 1.2 非目标（本轮明确不做）

- **不做** 真实物理软阴影（PCSS/VSM）：光照是逐帧 uniform，`uLightDir.z` 随指针连续变化，任何预烘焙阴影图都会跳变；也不做面积光源半影渐变→改用「相对拖影」视觉模型（见 `03-flat-shadow.md` §2.2）。
- **不做** 把整张文本 atlas 提到 4096 常驻：预览维持自适应 `resolveTextAtlasRes`，只在导出时按需升档（见 `01-text-frame.md` §3.4）。
- **不做** 文本跟随图案层一起旋转/缩放（文本仍以徽章 UV 为坐标，图案层变换不影响文本）。
- **不做** 文本层的区域填色、区域级材质（区域属于图案层语义）。
- **不做** 基于 WebGL2 / GLSL 300 的重写；全部改动保持 GLSL ES 1.00 + mediump 红线。
- **不做** 新增 sampler 或把描边/阴影拆成独立纹理（纹理单元已用 9/9）。
- **不改** `NS.materials.PRESETS` 任何已验收数值（`test-materials.cjs` 冻结 20 字段）。

### 1.3 成功标准（全部可测，基准样例见 §10）

| 编号 | 口径 | 数字 |
| --- | --- | --- |
| A1 | 画布内零裁切 | 基准「长文本横跨徽章」在**首帧 fit 视图**与 **3× 放大 + 平移**两种视图下，文字可见像素数 / 文字逻辑像素数 = **100%**（允许抗锯齿边缘 ≤1px） |
| A2 | 只有底座边界会挡字 | 「文本伸到徽章外」场景：文本 alpha 在 `uBaseClip` 内 = 255；在 `uClipMode=solid` 下底座外 = 0；在 `uClipMode=none` 下 = 255 |
| A3 | 取景包含文字 | `fit()` 后文字内容包围盒四边距画布边 ≥ **2%** 画布宽高（`extentProvider` 未纳入文字时该值 < 0） |
| A4 | 材质闭环 | 文本框材质槽 `s∈0..6` 与图案层同材质并排截图：**ΔE₀₀ ≤ 4**（中位），**ΔE₀₀ ≤ 8**（P95） |
| A5 | 材质往返 | `PRESETS → LUT → matLutFetch → Mat` 往返：`ior` 相对误差 ≤ **1.2%**（1/2.55 量化步长），其余字段 ≤ 1 个量化步长 + 1 |
| A6 | 阴影方向 | 主光方位 0°/90°/180°/270° 四张截图：阴影重心相对字形重心的方位角误差 ≤ **10°**，且始终与光源**反向** |
| A7 | 阴影伸缩 | 光方位 225°，仰角 `3.44°/30°/45°/60°/89.9°` 五档：`lenPx ≈ 2.9 / 27.7 / 48 / 83 / 120`（±2px），即随仰角**单调伸长并封顶 120px**；`0°` 时 `lenPx ≈ 0`；全程无 NaN（推导与常量见 `03-flat-shadow.md` §2） |
| A8 | 回归 | 全套 `node test-*.cjs` **36 套全绿**；`test-materials.cjs` 仍 354 项通过；`test-shader-syntax.cjs` uniform 向量数 < 200、纹理单元 ≤ 9 |

---

## 2. 总体架构

### 2.1 分层与数据流（现状 → 目标）

```
┌──────────────── 状态层（唯一真源） ────────────────┐
│ state.textLayers[]  (NS.textLayers v3 契约)          │
│   layer: id/visible/z/opacity/boxes[]                │
│   box  : rect/rotation/fit/layout/fill/stroke/shadow │
│          material(0..7)/heightOffset                 │
│ state.textShadow  (平涂阴影全局参数)  ← NEW: 语义统一 │
│ state.light.px/py (主光指针)                         │
└───────────────┬─────────────────────────────────────┘
                │ rebuildAtlas()（CPU 合成）
┌───────────────▼─────────────┐   ┌──────────────────────────────┐
│ 文本 atlas（res² RGBA8）     │   │ 框位图 bakeBox（R=距离/A=覆盖）│
│  R=A 覆盖 / G=材质槽         │◄──│  color 子图（RGB=填充色）      │
│  B=高度                      │   └──────────────────────────────┘
└───────────────┬─────────────┘
                │ setTextTexture()（Pixi Texture.fromBuffer, NPM）
┌───────────────▼─────────────────────────────────────────────┐
│ 文本 Pass（uPass=2）片元：                                   │
│  ① 画布域判定：badgeUv ∈ [0,1] 之外 → discard（视口，不是内容）│
│  ② uBaseClip（与图案层同一函数 sharedClipDist）               │
│  ③ 材质：uTextMatOn ? matRegion(slot) : 平涂+阴影             │
│  ④ frameUniforms()：uLightDir/uFillDir/uTime/uAaPx/uView*     │
└───────────────┬─────────────────────────────────────────────┘
                │ renderer（预览 Filter）/ exporter（离屏 Filter）
┌───────────────▼─────────────────────────────────────────────┐
│ 取景：renderer.extentProvider = layerExtent()（含文本包围盒）  │
│ 导出：exportExtent()（含文本包围盒）+ normalizeExport()        │
└─────────────────────────────────────────────────────────────┘
```

### 2.2 关键设计决策表

| 编号 | 决策 | 选择 | 理由 |
| --- | --- | --- | --- |
| D1 | 文本可显示的区域 | **整个画布（badge 0..1）+ 未被底座裁掉的部分**，与图案层同一道 `uBaseClip` | 用户强制需求 G1；保留 0..1 只是视口边界（纹理采样无法越界），不是内容边界 |
| D2 | 文本 atlas 分辨率 | 预览沿用 `resolveTextAtlasRes`（1024/2048/4096，受 GPU 限制）；导出升到 4096 重烘 | 0..1 全域意味着 1 texel = 1/2048 徽章，字号 ≤ 300 时单个字形 ≥ 100 texel，笔画宽度 ≥ 3 texel，满足材质法线需要 |
| D3 | 视图适配 | `extentProvider` 的联合包围盒**纳入可见文本内容包围盒**（与图案/底板取并集） | 否则放大徽章后 `fit()` 看不见文字；且与图案层「放大后仍可见」的直觉一致 |
| D4 | 材质槽语义 | `0 = 跟随全局（INHERIT，读图案层 `st.mat` 实时值）`、`1..6 = PRESETS`、`7 = 平涂` | 与图案层区域材质槽（`ui.js:906`「跟随全局（inherit）」）完全对齐；解决「图案层全局材质换了、文本不跟随」 |
| D5 | 材质实现通路 | 仍走 `uRegionLut` 第 1 行（6 槽 × STRIDE 5）+ `matRegion(slot)`，**补齐 6 个 texel 的 INHERIT 槽** | 不新增 uniform、不新增纹理单元；6 槽与图案层同一份数据源（`regionize.regionLutPixels`）天然一致 |
| D6 | 光照 uniform | 抽 `frameUniforms(u)`：`uLightDir/uFillDir/uTime/uAaPx/uViewScale/uViewOffset` 一处写入，预览 4 套 + 导出 3 套过滤器的 tick/sync 全部调用 | 根因 ②：预览子 Pass 从未同步光照；抽函数才能让「三处观感一致」可被单测守护 |
| D7 | 法线核 | `uTextNormalKernel` 在 `syncTextPass` 按 atlas 分辨率写入（默认 `max(1.5, 2.0×s)`） | 根因 ③：该 uniform 从不存在（`normalize(0,0,1)`），六材质只剩环境色/高光死区 |
| D8 | 平涂阴影模型 | **相对拖影**：阴影 = 字形沿「光源反方向」按斜投影（平行光）拉出的软拖影，屏幕位移 `Δ = −L.xy/Lz · H`，相对字高 `1/cosθ`；片元用 **8 步光线步进（+可选 ±15° 环绕）** 近似 eikonal max | 根因 ③：正确几何投影才能「越斜越长」；不做真实半影（见 §1.2） |
| D9 | 阴影参数归属 | 全局一套 `state.textShadow`（沿用历史 Q5 决策）+ **提供「把当前阴影设置复制到所有框」的一致性操作** | 保持 uniform 预算与历史契约；用一键同步满足「逐框视觉一致」 |
| D10 | 光照可视化 | 光照控制盘增加**方位标尺**（方位角°/仰角°读数 + 八向罗盘 + 画出阴影方向矢线） | 用户看得到阴影方向，才调得动光照；纯 DOM，零着色器成本 |
| D11 | 线稿预览下的材质 | `uUnlit=1` 仍保留材质语义：基色取材质基色、**不输出全息/碎面/环境反射**，但保留倒角明暗 | 解决「一选材质全息幻彩」的第三个诱因：全息在 unlit 下也应是一块稳定色 |
| D12 | 导出 4096 | 导出时若 `res ≥ 2048`，文本按 4096 重烘后再用 `downsampleBitmap` 降采样到导出密度 | 高分辨率导出下文字边缘与材质法线不糊 |
| D13 | 动画导出 | 复用导出帧循环，`uTime` 逐帧推进，走 `MediaRecorder`（WebM） | 全息/色相滚动的动态质感是设计卖点；不引入新依赖 |
| D14 | 旧快照 | 不迁移字段语义；`textMatOn` 缺省 = `true`、`material` 缺省 = 0 | 与历史数据兼容；老快照加载后自动获得新行为 |

---

## 3. 数据契约（唯一真源）

### 3.1 文本框（TextBoxV3，`js/text-layers.js:114-156` / `:500-562`）

```ts
interface TextBoxV3 {
  id: string;
  name: string;
  z: number;                      // 框内叠放；仅同层内排序
  visible: boolean;
  locked: boolean;
  // —— 几何（画布 UV；x/y = 未旋转矩形左上角，可为负/大于 1）——
  rect: { x: number; y: number; w: number; h: number };  // x,y ∈ [-1,2]; w,h ∈ [8/2048, 4]
  fit: 'text' | 'fixed';          // text = 框随文字；fixed = 固定框
  rotation: number;               // 度，(-180,180]
  scale: number;                  // 0.1..10（历史字段，渲染不读）
  stretchX: number; stretchY: number;   // 0.25..4 字形伸缩
  // —— 排版 ——
  content: string;                // ≤200 码点
  font: string; fontId?: string; weight: 'normal'|'bold'|'900'|string;
  fontSize: number;               // px@2048, 8..400
  letterSpacing: number;          // px@2048, -20..60
  lineHeight: number;             // 0.8..2.4
  align: 'left'|'center'|'right'|'justify';
  valign: 'top'|'middle'|'bottom';
  autoShrink: { on: boolean; minFontSize: number };   // 6..min(fontSize,120)
  overflow: 'shrink'|'wrap'|'clip'|'allow';
  // —— 外观 ——
  fill: { type: 'solid'; color: string } | { type: 'gradient'; from: string; to: string; angle?: number };
  stroke: { width: number; color: string };           // 0..24 px@2048
  shadow: { blur: number; dx: number; dy: number; color: string; alpha: number };  // 烘焙进像素，≤40 / ±40
  material: 0|1|2|3|4|5|6|7;      // 0=跟随全局(INHERIT) 1..6=PRESETS 7=平涂
  materialFx?: 'flat';            // 声明式平涂（不写 material 时的等价新字段，见 3.3）
  heightOffset: number;           // 0..1 字面抬升
  layout: LayoutV4;               // straight/archUp/archDown/ring/diagonal
  legacy: Record<string, unknown>;
}
interface LayoutV4 {
  kind: 'straight'|'archUp'|'archDown'|'ring'|'diagonal';
  orientation: 'in'|'out';
  curvature: number;              // 0..100
  radius: number;                 // 0.05..0.49
  startAngle: number;             // -180..180
  direction: 'cw'|'ccw';
  spread: 'full'|'natural';
  flowAngle: number;              // -60..60
  glyphSkew: number;              // -45..45
}
```

### 3.2 全局渲染状态（`state`，`js/main.js:20-100`）

```ts
interface TextRenderState {
  textLayers: TextLayer[];
  textSelection: string | null;
  selectedBoxIds: string[];
  textVisible: boolean;
  textAtlasRes: number | null;         // resolveTextAtlasRes 结果
  textMatOn: boolean;                  // NEW：文本框渲染材质（false = 全部按平涂，逃生开关）
  textFitExtent: boolean;              // NEW：fit() 是否把文本纳入取景（默认 true）
  textShadow: {                        // 平涂阴影（全局一套）
    on: boolean;                       // 默认 true
    maxLenRatio: number;               // NEW 0..2 最大拖影长度（×字高），默认 0.6
    blur: number;                      // 0..1 拖影/边缘软度，默认 0.5
    alpha: number;                     // 0..0.8 阴影不透明度，默认 0.55
    color: [number, number, number];   // 0..1 线性 RGB，默认 [0,0,0]
    offsetX: number; offsetY: number;  // NEW -1..1 手工附加偏移（×字高），默认 0
  };
  light: { px: number; py: number; color: [number,number,number]; intensity: number; ambient: number; fill: number };
  unlit: boolean;
  clipMode: 'solid' | 'inner' | 'none';
}
```

### 3.3 材质槽的声明式别名（迁移友好）

| 旧字段组合 | 新字段 | 规则 |
| --- | --- | --- |
| `material: 0` | `material: 0` | 语义由「跟随全局」保持不变（S2 前是读全局标量 uniform，S2 后读 LUT INHERIT 槽，数值来源同一份 `st.mat`） |
| `material: 7` | `materialFx: 'flat'` | `clampBox` 若见 `materialFx === 'flat'` 则强制 `material = 7`；若 `material === 7` 则补 `materialFx = 'flat'`（幂等，序列化 1:1 保留未知字段） |
| `material: 1..6` | 不变 | 槽序锁定（`materials.KEYS`） |

### 3.4 约束表

| 字段 | 约束 | 校验失败处理 |
| --- | --- | --- |
| `material` | 整数 0..7 | `Math.round` + clamp（现有行为保留） |
| `materialFx` | 仅 `'flat'` 或 undefined | 其它值删除该字段 |
| `textShadow.maxLenRatio` | 0..2 | clamp |
| `textShadow.blur` | 0..1 | clamp |
| `textShadow.alpha` | 0..0.8 | clamp（历史契约一致） |
| `textShadow.offsetX/Y` | -1..1 | clamp |
| `textAtlasRes` | 1024/2048/4096 且 ≤ `MAX_TEXTURE_SIZE` | 回退 2048 |
| `rect` | 见 3.1 | `clampBox` 现有夹紧不变 |
| 每层框数 / 层数 | ≤12 / ≤8 | 超出拒绝新增并 toast |

### 3.5 映射 / 迁移表（字段 → 渲染位置）

| 数据 | 烘焙位置 | 合成位置 | 片元读取 |
| --- | --- | --- | --- |
| `fill` / `stroke` / `shadow` | `bakeBox` 像素 + `color` 子图 | `colorSig` 进签名 | `uAlbedoTex`（文本 Pass 复用该 sampler） |
| `material` | 合成时写进 **G 通道** | `out32` = `(A<<24)|(hb<<16)|(slot<<8)|R` | `slot = floor(T.g*255+0.5)` |
| `heightOffset` | 合成时写进 **B 通道** | 同上 | `textHeightAt` 的 `T.b * uTextHeightScale` |
| 距离场 | `distancePixels` 写入 **R** | 直接拷贝上层 R | 法线差分 + 平涂边缘压暗 |
| 覆盖 | `A`（含 layer.opacity） | `nA = sa + dA(1−sa)` | `a` |
| 平涂阴影 | — | — | 采样 atlas **A 通道** + `uTextShadow*` + `uLightDir` |
| 光照 | — | — | `uLightDir / uFillDir / uLightColor…`（由 `frameUniforms` 保证新鲜） |

> **唯一真源声明**：所有文本参数的写入口只有 `main.js#setTextParam`（`handlers.onSetTextParam` → `withHistory`）。UI、画布手势、右键菜单、快照载入都必须经它；任何新增能力（预设、同步、轮廓、轻量阴影）只允许**产生一次 `setTextParam`/`applyTextOp` 调用**，不得直接改 `state`。

---

## 4. 关键管线

### 4.1 预览渲染管线（每帧 / 每次 sync）

| 步骤 | 做什么 | 实现要点 | 失败 / 降级 |
| --- | --- | --- | --- |
| 1 | `sync()` → `syncUniforms(4 套)` | 保留现状 | 无 SDF 时用 `blankShape(64)` |
| 2 | `frameUniforms(u)` × 4 | **NEW**：统一写 `uLightDir/uFillDir/uTime/uAaPx/uViewScale/uViewOffset` | 无 |
| 3 | `syncTextPass()` | 写 `uTextMatOn/uTextNormalKernel/uTextShadow*/uTextShadow*`，`syncTextLayers` | 无层 → `setTextTexture(null)` |
| 4 | `ensureAtlasRes()` → `refreshBox()`（按脏标记） | 分辨率跨档才全量重烘 | 烘焙异常 → 保留旧位图 + toast |
| 5 | `compositeAtlas()` → 签名比对 | 签名不变复用纹理（零上传） | 异常 → 保留旧 atlas |
| 6 | `renderer.tick()` | `uTime` 逐帧；`uAaPx` 逐帧 | — |
| 7 | 取景 `fit()` / 滚轮缩放 | `extentProvider` 返回含文本的联合盒 | provider 抛错 → 回退 `[0,0,1,1]` |

### 4.2 材质解析管线（片元，单函数）

```glsl
/* 唯一材质选择点：所有文本像素都从它取 Mat */
Mat textMatFor(float slot, vec4 C) {
  Mat mt;
  if (slot < 0.5)      mt = matInherit();          // 读 LUT INHERIT 槽（= st.mat 实时值）
  else if (slot > 6.5) mt = matFlatBase();         // 平涂：基色来自颜色图/灰
  else                 mt = matRegion(slot);
  if (uTextColorOn > 0.5 && C.a > 0.5 && slot < 6.5) mt.baseColor = C.rgb;  // 字色覆盖
  return mt;
}
```

| 步骤 | 做什么 | 失败 / 降级 |
| --- | --- | --- |
| 1 | 读 `slot`（G 通道，钳 0..7） | 占位白纹理 → slot=255 → 钳到 7 → 平涂（不会读到行尾垃圾） |
| 2 | `uTextMatOn=0` → 强制 7 | 逃生开关，一键回到上一版观感 |
| 3 | slot 0 → `matInherit()`；1..6 → `matRegion()`；7 → 平涂 | LUT 未上传时 `matInherit` 返回 `matShape()`（保底） |
| 4 | 颜色覆盖 | 平涂不走覆盖（平涂本来就吃填充色） |
| 5 | `uUnlit=1` → 输出基色 × 倒角明暗，跳过全息/碎面/环境 | 见 D11 |

### 4.3 平涂阴影管线（片元，仅 slot 7）

| 步骤 | 做什么 | 数值（唯一真源在 `03-flat-shadow.md` §2） |
| --- | --- | --- |
| 1 | 屏幕方向 `dir = −normalize(uLightDir.xy)` | `uLightDir.xy≈0`（正上方光）时 `dir = (0,-1)` |
| 2 | 透视缩短 `sinT = max(length(uLightDir.xy), 0.06)` | 软下限，防除零（R7） |
| 3 | 斜投影长度 `lenPx = clamp(L × uLightDir.z / sinT, 0, 120)` | `L = uTextShadowLenMax(默认 48) × uTextShadowLenScale(字号)`；`uLightDir.z = sin(仰角)`，故 `lenPx = L·tan(仰角)` |
| 4 | 换算到 atlas UV：`lenUv = lenPx / 2048` | atlas 覆盖画布 0..1，与分辨率无关（旧实现用 `1/uTextTexSize`，4096 下会减半） |
| 5 | 逐像素拖影：4/6/8 步沿 `dir` 步进取 `max`，`blur > 0.25` 时再叠加 ±15° 各一条 | `steps = mix(4, 8, uTextShadowBlur)`；采样次数 ≤ 24，仅在 slot 7 分支 |
| 6 | 合成：`shFinal = shadow × alpha × (1 − a)`；`shCol = mix(0, uTextShadowColor, 0.5)`；`col = mix(flatCol, shCol, clamp(shFinal×1.6,0,1))` | 字下方不重复压暗 |
| 7 | 输出 `outA = max(a, shadow × alpha)`，`vec4(col·outA, outA)`（预乘） | 与图案层预乘约定一致 |

### 4.4 导出管线（与预览等价）

| 步骤 | 变更点 |
| --- | --- |
| 1 | SDF 生成 2048/4096（不变） |
| 2 | **文本重烘**：`textRes = 4096`（若 `res ≥ 2048`），逐框 `bakeBox` 后 `downsampleBitmap` 到导出密度 |
| 3 | `compositeAtlas` 用同一份 `state.textLayers`、同一 `regionLutPixels` |
| 4 | 三套导出过滤器全部调用 `frameUniforms`（新增） |
| 5 | 导出取景 `exportExtent()` = 图案 ∪ 底板 ∪ **文本内容盒**；`span ×1.04` 不变 |
| 6 | 帧渲染 → 反预乘 → `normalizeExport`（不变） |

---

## 5. 逐项落地（强制需求）

> 每条：目标 → 根因（`文件:行号`，均已核实）→ 改动 → 验收。分册给伪代码与细节。

### G1 · 文本在整个画布内完全渲染、不被任何裁切

**根因**

| # | 位置 | 现象 |
| --- | --- | --- |
| ①-1 | `js/text-bake.js:584-585` | `compositeAtlas` 只写 `bx,by ∈ [0,1)` 的像素，框跨出徽章的部分**直接丢** |
| ①-2 | `index.html:730` | 文本 Pass `badgeUv` 出 0..1 直接 `discard`（图案层用 `puv`，但图案层相对徽章永远在 0..1 内，所以只有文本受害） |
| ①-3 | `js/renderer.js:634-651` `js/main.js:1588-1599` | `fit()` 取景盒 = 图案 ∪ 底板，**不含文本**；放大徽章后文字被推出可视区（视觉上等同裁切） |
| ①-4 | `js/selection-overlay.js:33-36` | 框 AABB 出 0..1 即标 `outside` 并降透明度，与「可排版到画布任意处」矛盾 |
| ①-5 | `js/main.js:1566-1575` | 文本模式未选中时点画布空白**不启动**整层拖拽（`return true` 吞掉手势），文字出界后不易找回 |
| ①-6 | `js/exporter.js:389`→`:449-453` | 导出用 `res²` 画布渲染整帧，相机 `uViewScale = 1/span` 的 `span` 只由图案/底板包围盒决定；文字若落在该包围盒之外，就在 `normalizeExport` 之前被画布直接切掉（导出比预览更快「丢字」） |
| ①-7 | `js/text-atlas.js:16-31` + `index.html:725-731` | `resolveTextAtlasRes` 把「框宽 × 2048」当作密度需求，对 `rect` 可到 4×画布的框会把 atlas 顶到 4096；但片元按 `badgeUv` 全域采样，**框越大并不越清晰**，反而拉伸了已有的 1/2048 像素网格 → 观感「发虚、缺笔画」 |

**改动**

1. **atlas 域 = 画布域**：删除 `bx/by` 的 0..1 判定，改为 `px ∈ [0,res)` 像素裁剪（数组安全）。0..1 的语义降级为「atlas 就是画布」。
2. **片元边界只保留两道**：`badgeUv` ∈ [0,1]（纹理采样域，不可去掉）+ `uBaseClip`（与图案层同一个 `sharedClipDist()` 函数，替换两处重复代码 `index.html:675-681` 与 `:738-744`，并把预览 Pass 的 `:675-681` 一起并入）。
3. **取景含文本**：`textContentExtent()`（新纯函数，`js/text-extent.js`）返回所有可见文本框旋转后的 AABB；`layerExtent()` 与导出 `exportExtent()` 取并集；`state.textFitExtent` 可关。
4. **失焦找回**：文本模式下若「所有可见框 + 内容盒」与当前视口无交集（或内容盒三边在画布外），画布右下角出现「定位到文字」胶囊按钮 → 点击执行 `fit()`。
5. **选框语义**：`outside` 类只用于「超出画布无限远」的提示（`x+w < -0.5` 等），画布边缘外仍可选中、可拖回；框落在画布外时选框线改为虚线（`--box-off`）。
6. **不裁切开关**：底座卡「裁切基准」已有 `solid/inner/none`，在文本卡加一行只读提示「文本与图案层共用此基准」，并链接到同一下拉。

**验收**：A1/A2/A3 三条 + `test-text-bake-v3.cjs` 新增「框跨 0..1 仍写入」断言（现有 `:213-219` 断言需同步改写为「边界外仍写入」）。

### G2 · 文本材质与图案层完全一致

**根因**

| # | 位置 | 现象 |
| --- | --- | --- |
| ②-1 | `js/renderer.js:266-276`（`tick` 只刷 `[uniforms, baseUniforms, textUniforms, previewUniforms]`）、`js/renderer.js:400-432`（预览过滤器只写 `uBoxMat/uBoxHeight/uBoxPx/uBoxInv`）、`js/main.js:287-300` | 文本/预览过滤器的 `uLightDir/uFillDir/uTime/uAaPx` **从未被写**（停在 `createUniforms` 默认值）→ 拖主光时文本材质毫不变化，`uLightDir` 恒 `(0,0,1)`、`uTime` 恒 0 |
| ②-2 | `js/shader.js:113` | `uTextNormalKernel` 只在 `createUniforms` 里有值，`syncTextPass` 从不写 |
| ②-3 | `index.html:747` | 法线差分步长 `e = uTextNormalKernel / max(uTextTexSize,1)`：`uTextNormalKernel` 未同步时 e≈0 → `hR−hL≈0` → `N = normalize(0,0,1)` = 平法线 → 金属只剩环境色/极窄高光（与「材质不对」的第一观感一致） |
| ②-4 | `index.html:447-450` vs `js/regionize.js:397-423` | `matRegion` 解包点错位：`a.rgb/a.a/b.x/b.y/c.x*255/b.z/b.w/c.y*2.55/step(0.001,c.w)/c.z*2.0/c.w/uLineMetalFill/d.x*2.0/d.y/d.z*2.0/d.w/e.x*255.0/e.y` —— 第 12 个字段 `metalFill` 被 `uLineMetalFill` 顶替（图案层线稿补光在区域材质路径可用，但文本层不该继承它），第 17/18 字段 `facetScale/facetTilt` 读 `e.x*255/e.y`；解包完全依赖「位置对齐」而非命名契约，任何 LUT 布局调整都会静默错位 |
| ②-5 | `index.html:753-772`（文本 Pass，`uPass>1.5`） | 文本分支 **没有 `shade(N, mt)`**：`col = flatBase * (0.78 + 0.22*smoothstep(…))`，六种材质全被平涂替代（`slot>=6.5` 才走平涂分支，但六种材质本应走光照） |
| ②-6 | `index.html:690-714`（预览 Pass，`uPass>2.5`） | 预览 Pass 有 `shade` + `facetEnhance`，主 Pass（atlas）没有 → 松手后观感跳变；且预览 `facetEnhance` 的 `m0 = a * 40.0`（`:714`）与主 Pass 的 `distPx` 不同量纲 |
| ②-7 | `index.html:689` + `js/renderer.js:429` | 预览 `slot = clamp(uBoxMat, 0, 7)`，平涂分支在 `:690` 能进；但 `matRegion(slot)`（`:708`）会把 7 再钳到 6 → **拖动平涂框时按全息材质渲染**，松手才变平涂 |
| ②-8 | `js/main.js:1749-1759`、`js/renderer.js:584-595`、`js/exporter.js:366-369` | LUT 只在 `applyRegionTextures()`（区域编辑路径）上传；若 `uRegionLut` 仍是 `PIXI.Texture.WHITE`，`matLutFetch` 读全 255 → `c.w=1 → holoStrength=1`、`step(0.001,1)=1` → **全息项以 85% 权重混入** → 「一选材质就显示全息幻彩」 |
| ②-9 | `index.html:689` vs `:753` | 两处 slot 钳位不同（预览 `clamp(uBoxMat,0,7)`；文本 Pass `clamp(floor(T.g*255+0.5),0,7)` 之后再被 `matRegion` 钳 1..6），平涂框在两条路径上行为不一致 |

> **偏差说明**：`test-materials.cjs`（354 项）已覆盖打包 → 独立解码器的往返，所以本方案**不假设 ior 等数值乘数有错**；确认的材质通路缺陷是 ②-4（解包靠位置对齐 + `metalFill` 语义混用）、②-8（LUT 可能未上传）与 ②-9（slot 钳位不一致）。三者由 `test-text-material.cjs` 在 S2-1/S2-2 锁死。
> **「一选材质就显示全息幻彩」的归因**：②-8（白 LUT → `holoStrength=1`）+ ②-5（主 Pass 无 `shade`）+ ②-2/②-3（光照与法线缺位）三条叠加。修复顺序必须 **②-8 → ②-2/②-3 → ②-5/②-6 → ②-4/②-9**，否则会出现「修了仍全息」或「松手跳变」。

**改动**

1. **材质通路单点化**：新增 GLSL `texelToMat(vec4 a, vec4 b, vec4 c, vec4 d, vec4 e, float metalFill)`（唯一解包点），`matRegion/matInherit/matFlatBase` 全部走它；`metalFill` 显式传入（图案层传 `uLineMetalFill`，文本传 `0.0`）。
2. **INHERIT 槽**：`regionLutPixels` 在 `s = 1..6` 之后补 `s = 7` 槽写入 `st.mat` 的实时值（`regionLutPixels(rg, liveMat)` 增加第二参），片元 `matInherit()` = `texelToMat(7 槽)`；`applyRegionTextures` 在材质切换时重上传 LUT。
3. **文本 Pass 恢复 `shade` + `facetEnhance`**，与预览 Pass 用**同一段 helper**：
   ```glsl
   vec3 textShade(vec2 badgeUv, vec2 luv, float a, float distPx, vec3 N, Mat mt, vec4 C) {
     if (uUnlit > 0.5) return mt.baseColor * (0.84 + 0.16 * smoothstep(0.0, 6.0, distPx));
     vec3 col = shade(N, mt);
     return facetEnhance(badgeUv, luv, distPx, N, col, mt);
   }
   ```
4. **`uTextMatOn` 总开关**（D11）：`0` = 全部按平涂（上一版观感），`1` = 材质闭环。UI 放在文本卡「材质槽」下方。
5. **`uBoxMat` 支持 7**：预览 Pass 复用主 Pass 的 `slot` 判定，平涂框拖拽时也走平涂+阴影。
6. **法线核**：`syncTextPass` 写 `u.uTextNormalKernel = Math.max(1.5, 2.0 * res/2048)`。
7. **`frameUniforms`**：抽函数并在 `renderer.tick()`、`main.sync()`、`exporter` 三处调用（见 D6）。

**验收**：A4/A5 + 新增 `test-text-material.cjs`（LUT 往返 + uniform 同步 + 片元静态断言）+ 截图对比脚本。

### G3 · 平涂材质的阴影随光照方向变化并伸长缩短

**根因**

| # | 位置 | 现象 |
| --- | --- | --- |
| ③-1 | `index.html:697-701`（预览）、`:762-766`（主 Pass） | `off = −sdir × (uTextShadowLen × invSize) × (1 − uLightDir.z)`：仰角 45° 时 = 48×0.293 ≈ **14px@2048**（不足 0.7% 画布宽），且**不含 `tanθ`/透视缩短**，与几何投影无关；`invSize = 1/uTextTexSize` 又让 4096 下偏移减半 |
| ③-2 | `index.html:605-620` | 9 点环形采样 ≈ 一次模糊平均，只「糊」不「拉长」：阴影永远是贴字的模糊副本 |
| ③-3 | `js/ui.js:380-398` + 光照盘绘制函数 `drawLightDisk` | 阴影参数是全局一套且只有 4 个控件；光照盘没有方位/仰角读数、没有阴影方向指示 → 用户无法观察「阴影跟着光走」的因果关系 |
| ③-4 | `js/main.js:1848-1863` | 只有 `on/len/soft/alpha/color` 五个字段（clamp 上限 120/40/0.8）→ 无法表达「最大投影长度/软度/附加偏移」 |
| ③-5 | `index.html:702-705`、`:768-772` | `outA = max(a, shadow)`、`col = mix(flatCol, uTextShadowColor, shFinal)`：阴影作为独立 alpha 叠在字周围，缺少随光位移的字下遮蔽 → 看上去像「字形加粗了一圈」，不像投影 |

**改动**

1. **几何投影公式**（见 §4.3 步骤 1–4 与 `03-flat-shadow.md` §2）：`lenPx = clamp(L × uLightDir.z / sinT, 0, 120)`。
2. **逐像素拖影**：`textShadowAt()` 重写为沿 `dir` 的 4/6/8 步光线步进（`blur > 0.25` 再叠加 ±15° 环绕），替代环形 9 点。
3. **参数扩展**：`maxLenRatio / blur / offsetX / offsetY`（默认 0.6 / 0.5 / 0 / 0），UI 四个控件；旧的 `len/soft` 字段映射为 `maxLenRatio = len/80`、`blur = soft/40`（读旧快照时换算，旧 key 保留在对象上以维持 1:1 往返）。
4. **光照可视化**（D10）：光照盘加罗盘指示（N 上、E 右）+ 方位/仰角读数 + 阴影方向矢线；「平涂阴影」区显示当前拖影长度（px@2048）。
5. **`collapseTop` 配置**：默认 `'clamp'`（近顶光封顶 120px）；切 `'collapse'` 则顶光收拢到字形底下（见 `03-flat-shadow.md` §2.5）。

**验收**：A6/A7 + `test-text-shadow.cjs`（JS 侧复算公式 vs GLSL 常量）+ 4 方向 × 5 仰角 = 20 张截图基线。

### G4 · 其他设计能力（摘要，细节见 `04-design-features.md`）

| 编号 | 能力 | 价值 | 人日 |
| --- | --- | --- | --- |
| F1 | 文字预设（`text-presets` v2）：6 套「中文徽章常用」组合（主标题弧排/副标题直排/环字品牌名/年份斜排/描边强调/极简平涂） | 新用户 3 秒得到可用版式 | 1.0 |
| F2 | 材质同步（三档）：框 → 同层其余框 / 框 → 全部文本层 / 「跟随图案层」标记（`material: 0` 渲染为跟随状态的徽标） | 设计稿一致性 | 0.5 |
| F3 | 轮廓细节（8 向字面外扩，`outlineOn/outlineColor/outlineWidth`） | 金属字加一圈底色/深色外扩是徽章常见做法，且不需要额外纹理 | 1.0 |
| F4 | 轻量投影（槽 1..6 可用）：非平涂材质也有一层随光的软投影，复用 03 册的拖影管线，长度系数 0.35、不透明度 0.5 × `alpha` | 立体字压在底板上更「立」 | 1.0 |
| F5 | 光照动画一键预览 / 导出 WebM（`uTime` 逐帧 + 主光指针自动绕行） | 全息/色相滚动可交付 | 1.5 |
| F6 | 文本图层缩略图按材质基色 + 平涂阴影渲染（`layer-thumb.js` 目前一律 `fillColor`） | 侧栏一眼分辨 | 0.5 |

---

## 6. 测试矩阵

| 类型 | 覆盖 | 工具 / 命令 | 通过标准 | 频率 |
| --- | --- | --- | --- | --- |
| 单元（纯函数） | `text-extent`、阴影公式、LUT 往返、`materialFx` 迁移 | `node test-text-extent.cjs` / `test-text-material.cjs` / `test-text-shadow.cjs` | 0 失败；断言数 ≥ 60 | 每次提交 |
| 静态（片元契约） | `frameUniforms` 覆盖、无 `uTextTex` 出界采样、`sharedClipDist` 单点、uniform 预算 | `node test-shader-syntax.cjs` | 0 失败；vec 槽 < 200；sampler ≤ 9 | 每次提交 |
| 数据契约 | 旧快照（`material:7` 无 `materialFx`）载入 | `node test-text-serialize.cjs` / `test-text-schema-v3.cjs` | 往返 1:1；`materialFx` 幂等 | 每次提交 |
| 真机编译 | GLSL 语义 | `node scripts/shader-compile-check.cjs` → `msedge --dump-dom` 或用户浏览器「渲染自检」 | `COMPILE_OK` | 每次改片元 |
| 浏览器自动化 | G1/G2/G3 基准 6 枚 | `scripts/text-light-regression.mjs`（复用 `scripts/ui-smoke.mjs` 的 CDP 客户端，S1 交付） | 6/6 通过；异常数 0 | 每阶段门 |
| 像素回归 | 材质 ΔE、阴影方位 | 同上脚本：`Page.captureScreenshot` + `Badge.debug` 读回 + 像素分析 | A4–A7 阈值 | 每阶段门 |
| 回归 | 36 套既有 | `node test-*.cjs` | 全绿 | 每次提交 |

基准样例（固定 fixture，写进 `scripts/fixtures/text-light.json`）：

1. `B1-long-line`：`徽章梦想家 2026`，字号 96，直排，居中 → 测 A1/A3；
2. `B2-wide-zoom`：`B1` 的框移到 `x:1.02`（伸出画布右缘）→ 测 A2；
3. `B3-materials`：同一层 6 个框，材质 1..6 → 测 A4/A5；
4. `B4-flat-shadow`：槽 7，字号 200，直排 → 测 A6/A7（4 方位 × 5 仰角 = 20 张）；
5. `B5-empty`：无文本层 → 测「零文本不改变渲染」（与改动前逐像素一致）；
6. `B6-unlit`：`B3` + 线稿预览开关 → 测 V2-4。

---

## 7. 性能预算

> **基线登记规则**：下表「基线」列在 S1-T0 由性能 owner 用 `Badge.debug.perf` 实测填入（同一台机器、同一 fixture、5 次取中位数），填完即冻结；**未填基线不得进入阶段门**。目标值以「改动前基线 × 系数」表达，系数与绝对值同时成立才算达标。

| 测量点 | 基线 | P50 目标 | P95 目标 | 测量方式 |
| --- | --- | --- | --- | --- |
| `compositeAtlas`（3 层 / 6 框，2048） | S1-T0 实测登记 | ≤ max(基线 × 1.15, 32ms) | ≤ max(基线 × 1.30, 45ms) | `performance.now()` 打点写 `state.perf`，`Badge.debug.perf` 暴露 |
| 文本 Pass GPU（全屏 1920×1080） | S1-T0 实测登记 | ≤ max(基线 × 1.1, 2.0ms) | ≤ max(基线 × 1.25, 3.0ms) | `EXT_disjoint_timer_query` 不可用则用 CPU 提交时间 |
| 一次 `refreshBox`（字号 96，单框） | S1-T0 实测登记 | ≤ max(基线 × 1.1, 80ms) | ≤ max(基线 × 1.25, 150ms) | 同上 |
| 拖拽中 `updatePreviewBox` 重烘 | S1-T0 实测登记 | ≤ max(基线 × 1.1, 60ms) | ≤ max(基线 × 1.25, 120ms) | 同上 |
| 导出 2048（含文本 4096 重烘 + 降采样） | S1-T0 实测登记 | ≤ max(基线 × 1.3, 2.0s) | ≤ max(基线 × 1.5, 3.5s) | 导出前后时间戳 |

**判定规则**：任一 P95 超过目标 **1.2 倍** 即阶段门不通过；P50 超标 1.5 倍必须在阶段报告里写明原因并给出下一步。`compositeAtlas` 的新增开销来自「不裁剪」带来的写入像素数增加（理论上限 4×，只在框面积 >4×画布时触达）与签名计算，平涂阴影是纯 GPU 成本（记在「文本 Pass GPU」一行）；若 `compositeAtlas` P95 超标，启用 Q7 的降级策略（跳过超面积框）。

---

## 8. 风险登记册

| 编号 | 风险 | P | I | 分数 | 触发信号 | 缓解 | 兜底 | Owner |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| R1 | 去掉 0..1 裁剪后，超大框（`w` 最大 4）把 atlas 写满导致 `compositeAtlas` 变慢 | 3 | 3 | 9 | P95 > 45ms | 按 `rect` 面积预分配；框 AABB 与 atlas 无交集即跳过（已有） | 框面积 > 4×画布时提示并跳过该框写入 | 性能 |
| R2 | `frameUniforms` 改动影响图案/底板观感 | 2 | 5 | 10 | B5 基准像素差 > 0 | 只补写从未写过的键；图案/底板原本由 `tick` 写，抽函数保持同一来源 | 回退到「仅文本/预览过滤器调用」 | 渲染 |
| R3 | INHERIT 槽让图案层区域 LUT 多写一个槽，误改区域材质 | 2 | 4 | 8 | `test-materials.cjs` 失败 | 槽 7 在字符串「1..6 之外」，`matRegion` 钳 1..6 不受影响；新增断言锁死 | 保留旧 `matShape()` 路径（`uTextMatOn=0`） | 材质 |
| R4 | 步进拖影在低端 GPU 掉帧 | 3 | 2 | 6 | 文本 Pass P95 > 3ms | 步数随 `uTextShadowBlur` 自适应（4/6/8）；只在 slot 7 分支执行 | `uTextShadowOn=0` 或 `blur=0`（4 步） | 渲染 |
| R5 | 旧快照 `material:7` 与新 `materialFx` 双写不一致 | 2 | 3 | 6 | 切换槽后往返漂移 | `clampBox` 幂等同步（3.3）；`test-text-serialize` 断言 | 载入时以 `material` 为准 | 数据 |
| R6 | 导出 4096 时 SDF + 文本 atlas + 文本颜色图三张纹理同时在显存（按 RGBA8、4096² 每张 64MB 计） | 3 | 3 | 9 | 导出 OOM / 上下文丢失 | 导出后立即 `destroy`；颜色图与 atlas 同分辨率；`fromBuffer` 走 NPM 直通不额外拷贝 | 降到 2048 重烘并 toast | 导出 |
| R7 | 正上方光（`uLightDir.xy≈0`）时阴影方向/长度退化（除零、NaN） | 2 | 3 | 6 | 画面出现黑块/闪烁 | `sinT` 下限 0.06 + `lenPx` 双向 clamp + 方向在 `length<1e-4` 时取 `(0,-1)` | 该帧 `shadow=0` | 渲染 |
| R8 | 线稿预览下材质语义变化（D11）引起老用户不习惯 | 2 | 2 | 4 | 用户反馈 | 文档 + 帮助页写明；`uTextMatOn` 可关 | 保留旧平涂分支作为 `unlit` 下选项 | 交互 |
| R9 | 取景含文本后，`fit()` 让徽章变小 | 1 | 3 | 3 | 用户觉得「图变小了」 | 只在文本内容盒真的超出图案盒时才纳入；`textFitExtent` 可关 | 关掉即恢复旧行为 | 交互 |

≥6 分风险：R1、R2、R3、R4、R6、R7 —— 阶段门必须复核。

---

## 9. DoD 与阶段门

### 9.1 通用 DoD（每个任务都要满足）

1. 改动可复现：截图或命令输出附在任务卡「证据」栏；
2. 有测试且先失败后通过（TDD），新增测试进 `node test-*.cjs` 体系；
3. 旧快照可载入；`test-text-serialize.cjs` 与 `test-text-schema-v3.cjs` 全绿；
4. 无死代码（被替换的分支删除并注释说明）；
5. 文档同步：`README.md`、`js/help.js`、本方案 `实施状态.md`；
6. `git diff --check` 干净；文件 UTF-8；`index.html` 内元素 id 唯一。

### 9.2 阶段门

| 阶段 | 必须通过 | 阻断条件 | 签字人 |
| --- | --- | --- | --- |
| S0 | 性能 5 点基线与 6 张基准图登记 | 基线未登记 | QA |
| S1 | A1/A2/A3；`test-text-bake-v3` / `test-text-extent` 全绿 | 任一基准不通过；`test-shader-syntax` 失败 | 主控 + QA |
| S2 | A4/A5；`test-text-material` 全绿；GLSL `COMPILE_OK` | 材质并排 ΔE 超阈值；出现 GLSL 编译失败 | 主控 + 渲染 |
| S3 | A6/A7；20 张截图基线归档 | 方位误差 > 10°；`lenPx` 五档任一偏差 > 2px | 主控 + QA |
| S4 | F1–F4 验收（见分册 04）；性能 P95 达标 | 性能超 1.2 倍；F1–F4 任一验收失败 | 主控 |
| S5 | 36 套全绿 + 新增 3 套；导出 2048/4096 正常；动画导出帧一致率 100%；文档齐全 | 任一不达标 | 主控 |

---

## 10. 演示脚本（10 分钟）

| 时间 | 动作 | 预期 | 失败兜底 |
| --- | --- | --- | --- |
| 0:00 | 打开页面，新建文本层「徽章梦想家 2026」 | 文字出现并在第一屏完整可见 | 若无文字 → 看「渲染自检日志」 |
| 0:30 | 滚轮放大到 3×，把框拖到画布右上角外 | 文字**完整显示**，不被画布矩形切断 | 若被切 → 查 `compositeAtlas` 是否仍含 0..1 判定 |
| 1:30 | 打开底座「裁切基准」切到「不裁切」再切回「底座外侧」 | 文字在底座外的部分随裁切基准出现/消失（与图案层一致） | 同上 |
| 2:00 | 按「定位到文字」或双击滚轮 `fit()` | 取景同时包含徽章与文字 | 查 `extentProvider` |
| 2:30 | 材质槽依次选 铜/银/金/铂金/钻石/全息 | 每种都与图案层同材质并排观感一致（ΔE ≤ 4）；不再「全是全息」 | 勾掉「材质渲染」与勾上对比验证 |
| 4:30 | 选「平涂」；拖光照指针绕一圈 | 阴影始终在光源对面并随之旋转 | `uTextShadowOn` 检查 |
| 6:00 | 仰角从近 0° 拉到近 90° | 拖影由短变长，到 75° 后封顶不再变化；读数面板的「拖影 xx px」与画面一致 | 数值对照 `03-flat-shadow.md` §2.5 |
| 6:30 | 应用预设「主标题弧排」→「材质同步到全部文本层」 | 版式与材质一键统一 | — |
| 7:30 | 打开「光照动画预览」→ 导出 WebM | 全息色相滚动成片 | `MediaRecorder` 不可用 → 导出 PNG 序列 zip（见 04 册 F5 兜底） |
| 9:00 | 导出 PNG 4096 | 文字清晰、与预览一致 | 对比 normalizeExport 前后 |

---

## 11. 交付物清单

| 交付物 | 计划路径 | Owner | 验收 |
| --- | --- | --- | --- |
| 总册 | `plan/2026-11-27_文本图层材质与画布裁切优化方案/00-master.md` | 主控 | 本文件通过评审 |
| 分册 01–04 | 同目录 `01-text-frame.md` … `04-design-features.md` | 各域 | 每册有根因表、改动表、验收阈值 |
| 角色与接口 | `roles.md` | 主控 | 接口签名与总册 §3 一致 |
| 任务卡 | `p0-task-cards.md` | 主控/QA | 每卡含根因/文件/步骤/验收/测试/并行 |
| 新纯函数模块 | `js/text-extent.js` | 渲染 | 纯函数无 DOM，`test-text-extent.cjs` 覆盖 |
| 片元重构 | `index.html`（文本/预览 Pass + helper） | 渲染 | `COMPILE_OK` + 静态断言 |
| uniform 同步 | `js/shader.js`（`frameUniforms`、`syncTextPass`、`uText*`） | 渲染 | 单测 + 预览/导出一致 |
| LUT 扩展 | `js/regionize.js`（`regionLutPixels(rg, liveMat)`） | 材质 | 往返测试 |
| 取景与命中 | `js/main.js`、`js/renderer.js`、`js/selection-overlay.js` | 交互 | A3 + 手势回归 |
| 导出 | `js/exporter.js`（4096 重烘、`frameUniforms`、取景含文本） | 导出 | 2048/4096 导出对比 |
| 测试 | `test-text-extent.cjs`、`test-text-material.cjs`、`test-text-shadow.cjs` + 既有套件修订（`test-text-bake-v3` / `test-shader-syntax` / `test-text-atlas` / `test-materials` / `test-ui-shell`） | QA | 39 套全绿 |
| 自动化脚本 | `scripts/text-light-regression.mjs` + `scripts/fixtures/text-light.json` | QA | 6/6 基准 |
| 状态记录 | `实施状态.md` | 主控 | 每阶段门后更新 |
| 帮助文档 | `js/help.js` 文本图层条目、`README.md` | 交互 | 逐字覆盖新控件 |

---

## 12. 待确认（集中，正文不得默认取值开工）

| # | 问题 | 建议默认 | 影响 |
| --- | --- | --- | --- |
| Q1 | 文本超出徽章后，是否允许在**底座外**也可见（即 `uBaseClip=none` 时文字溢出到透明背景）？ | 允许（G1 原话「整个画布」；底座裁切由用户在「裁切基准」自行决定） | A2 判定口径 |
| Q2 | 「整个画布」是否指**视口**（相机缩放/平移后的可见区域）还是**徽章 0..1**？ | 徽章 0..1（= 画布），视口外由相机平移找回 | 渲染边界 |
| Q3 | `fit()` 是否把文本纳入取景 | 纳入（`textFitExtent: true`） | A3 |
| Q4 | 材质槽 0 的语义 | 跟随全局（读 `st.mat` 实时值，经 INHERIT 槽） | G2 |
| Q5 | `uUnlit`（线稿预览）下文本是否保留材质基色语义 | 保留基色 + 倒角明暗，禁用全息/碎面/环境 | R8 |
| Q6 | 平涂阴影是否允许逐框 | 全局一套（沿用历史）；用 F2「材质/阴影同步」按钮保证一致性 | D9 |
| Q7 | 超大框（面积 > 4×画布）时的 atlas 写入策略 | 跳过并 toast，不降分辨率 | R1 |
| Q8 | 导出文本重烘分辨率 | `res ≥ 2048` 时 4096，再降采样 | 导出质量 |
| Q9 | 是否要「文本框模板」进快照（预设携带版式 + 材质） | 携带版式与材质，不携带内容 | F1 |
| Q10 | 动画导出格式 | WebM（VP9，24fps，3s 默认） | F5 |

---

## 13. 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-27 | 首版：G1–G4、D1–D14、契约、4 条管线、风险、阶段门、演示、交付物、待确认 |
