# 分册 02 · 文本材质体系（G2：材质槽与图案层完全一致）

> 父文档：`00-master.md`（唯一真源）。本册只补充实现细节，不改字段语义。
> 覆盖目标：G2。覆盖决策：D4 / D5 / D6 / D7 / D11。
> 角色：材质、渲染。**本册不涉及**阴影（见 03 册）与新增设计能力（见 04 册）。

---

## 1. 根因（已核实，按「必须修复的顺序」排列）

> 顺序很重要：先修 ②-8（白 LUT）→ 再修 ②-1/②-2/②-3（光照/法线）→ 再修 ②-5/②-6（主 Pass 缺 shade）→ 最后修 ②-4/②-7/②-9（解包与钳位）。否则会出现「修了仍全息」或「松手跳变」。

| 顺序 | # | 位置 | 事实 | 造成的用户可见现象 |
| --- | --- | --- | --- | --- |
| 1 | ②-8 | `js/main.js:1749-1759`（`applyRegionTextures` 才上传 LUT）、`js/renderer.js:584-595`、`js/exporter.js:366-369` | LUT 只在「区域编辑」路径上传；若从未编辑区域，`uRegionLut` 可能是 `PIXI.Texture.WHITE` | `matLutFetch(s,row)` 读全白 → `c.w = 1` → `holoOn = step(0.001,1) = 1`、`holoStrength = 1`、`hueSpeed = 1` → **全息项以 85% 权重混入** → 「一选材质就显示全息幻彩」 |
| 2a | ②-1 | `js/renderer.js:266-276`、`js/renderer.js:400-432`、`js/main.js:287-300` | 预览/文本过滤器的 `uLightDir/uFillDir/uTime/uAaPx` 从未被写 | 六种材质在文本上都只按「正上方光」着色，拖光照毫无反应；用户无法判断材质是否生效 |
| 2b | ②-2 | `js/shader.js:113`（仅声明） | `uTextNormalKernel` 从未被 `syncTextPass` 写入 | 见 2c |
| 2c | ②-3 | `index.html:747` | `e = uTextNormalKernel / max(uTextTexSize,1)` → `e = 0` → `hR−hL = 0` → `N = normalize(0,0,1)` | 字面永远平法线：金属只剩环境色/极窄高光，钻石的 `facetEnhance` 也只能在没有法线起伏时退化 |
| 3a | ②-5 | `index.html:753-772` | 文本 Pass 只有「平涂 + 边缘压暗」，**没有 `shade(N, mt)`** | 六种材质槽都显示为浅色平涂 |
| 3b | ②-6 | `index.html:690-714` | 预览 Pass 有 `shade + facetEnhance` | 拖拽时「有材质」、松手后「变平涂」→ 观感跳变，用户以为材质坏了 |
| 4 | ②-4 | `index.html:437-450` vs `js/regionize.js:386-423` | `matRegion` 的解包依赖「位置对齐」：`metalFill` 位被 `uLineMetalFill` 顶替、`facetScale/facetTilt` 读 `e.x*255/e.y` 且解包常数的含义没有命名 | 一旦为加 INHERIT 槽而调整 LUT 打包，就会静默错位（本册必须动这块） |
| 5 | ②-7 | `index.html:689-708` | 预览 `slot = clamp(uBoxMat,0,7)`、平涂分支在 `:690` 能进，但 `matRegion(slot)`（`:708`）把 7 再钳到 6 | 拖平涂框时按「槽 6 全息」渲染 |
| 6 | ②-9 | `index.html:689` vs `:753` | 两处 slot 钳位语义不同 | 松手瞬间材质切回平涂（跳变） |
| 7 | ②-10 | `index.html:714`（预览 `facetEnhance(badgeUv, luv, a*40.0, …)`） | 预览用 `α×40` 粗估「到边界距离」，主 Pass 用真实的 `R×uTextDistUv×2048` | 钻石/透底在拖拽前后亮度不同 |

---

## 2. 设计决策

| 决策 | 选择 | 理由 |
| --- | --- | --- |
| 槽语义 | `0 = 跟随全局（INHERIT）`、`1..6 = PRESETS`、`7 = 平涂` | 与图案层区域材质槽一致（`ui.js` 区域 UI 0 = 跟随全局） |
| INHERIT 实现 | LUT 第 1 行新增 `s = 7` 槽，写入 `st.mat` 的实时值；片元 `matInherit()` 读它 | 不新增 uniform、不新增 sampler；与 `1..6` 同一解包函数，天然一致 |
| 解包单点 | 新 GLSL `texelToMat(vec4 a,b,c,d,e, float metalFill)` | 「打包常数 ↔ 解包常数」只存在一处，`test-text-material.cjs` 可逐字段锁死 |
| LUT 行布局 | 保持 `256×2`，第 1 行 `s ∈ 1..7` × `STRIDE 5` ⇒ 占 texel `5..39`（< 256） | 不改纹理尺寸、不改 `matLutFetch` 的 UV 公式 |
| `uTextMatOn` | 新增渲染开关，`0` = 全部按平涂输出 | 逃生阀：真机出现材质异常时可一键回到上一版观感，不阻塞其它阶段 |
| 文本 `metalFill` | 文本传 `0.0`（不做线稿补光） | `uLineMetalFill` 是按图案线稿宽度自动判定的图案层专属量；文本用它会让字面整体提亮、破坏「与图案层一致」的判据 |
| 文本 `uUnlit`（线稿预览） | 基色 × 倒角明暗，禁用全息/碎面/环境反射 | 见 D11：线稿预览是「看结构」的模式，全息会干扰判读 |
| 字色覆盖 | `uTextColorOn && C.a>0.5 && slot<6.5` 才覆盖基色 | 平涂分支本来就用填充色；六材质沿用历史语义（填充色即材质基色） |

---

## 3. 接口契约

### 3.1 LUT 布局 v2（`js/regionize.js`）

```ts
NS.regionize.regionLutPixels(rg, liveMat) -> { pixels: Uint8Array(256*2*4), res: 256, height: 2 }
/* 第 0 行（v=0.25）R = 区域 id → 高度偏移字节（不变）
 * 第 1 行（v=0.75）：
 *   s = 1..6  六种预设（不变，STRIDE=5，字节布局见下）
 *   s = 7     INHERIT：写入 liveMat（= state.mat，由 main 传入）
 * 约束：liveMat 必填（缺参抛 TypeError）。不得以 PRESETS.gold 之类默认值代替——
 *       那样「跟随全局」在材质切换后不会更新，用户会看到「文本不跟随图案层」。
 */
```

单个槽 `s` 的 5 个 texel（`b = W*4 + s*STRIDE*4`）：

| texel | 字段 | 编码 | 解码（`texelToMat`） |
| --- | --- | --- | --- |
| `+0` | baseColor.r, .g, .b, ambient | `r,g,b` 直存；`ambient×255` | `rgb = t.rgb`，`ambient = t.a` |
| `+1` | diffuse, specular, metallic, roughness | 各 `×255` | 各 `/255`（着色器直接用归一化值） |
| `+2` | shininess, ior, hueShiftSpeed, hologramStrength | `shininess` 直存；`ior/2.55×255`；`hueShiftSpeed/2×255`；`hologramStrength×255` | `shininess = t.x`；`ior = t.y×2.55`；`hueSpeed = t.z×2`；`holo = step(0.001, t.w)`、`holoStrength = t.w` |
| `+3` | envStrength, sparkle, dispersion, transmission | `envStrength/2×255`；`sparkle×255`；`dispersion/2×255`；`transmission×255` | `×2`、`×1`、`×2`、`×1` |
| `+4` | facetScale, facetTilt, 预留=0, 预留=0 | `facetScale` 直存；`facetTilt×255` | `facetScale = t.x`；`facetTilt = t.y` |

> 以上数值编码与 `test-materials.cjs` 现有往返断言完全一致（本册只新增 `s=7` 的写入与一个集中解包函数，不改 1..6 的任何字节）。

### 3.2 GLSL 契约

```glsl
/* 唯一解包点（图案层/文本/预览/INHERIT 全部复用） */
Mat texelToMat(vec4 a, vec4 b, vec4 c, vec4 d, vec4 e, float metalFill);
/* 尺寸：Mat(a.rgb, a.a, b.x, b.y, c.x*255.0, b.z, b.w, c.y*2.55,
 *          step(0.001, c.w), c.z*2.0, c.w, metalFill,
 *          d.x*2.0, d.y, d.z*2.0, d.w, e.x*255.0, e.y) */

Mat matRegion(float slot);   /* 1..6，钳位；不变的外部语义 */
Mat matInherit();            /* NEW：texelToMat(7 槽, uLineMetalFill=0.0) */

/* 文本材质唯一选择点 */
Mat textMatFor(float slot, vec4 C);

/* 文本着色唯一入口（主 Pass 与预览 Pass 共用） */
vec3 textShade(vec2 badgeUv, vec2 luv, float distPx, vec3 N, Mat mt);
```

### 3.3 JS 契约

```js
NS.shader.syncTextPass(u, { matOn, res, shadow })   // 纯函数，返回写入了哪些键（便于单测）
/*   u.uTextMatOn      = matOn ? 1 : 0
 *   u.uTextNormalKernel = Math.max(1.5, 2.0 * res / 2048)
 *   u.uTextTexSize   = res
 *   （阴影相关键由 03 册负责，同一函数内）
 */
NS.shader.frameUniforms(u, ctx)                    // 见 01 册 §5.3
NS.textLayers.clampBox(b)  // 增加 materialFx ↔ material 幂等同步（见总册 3.3）
```

---

## 4. 管线（片元，文本 Pass 与预览 Pass 一致）

```
采样 T（R 距离 / G 槽 / B 高度 / A 覆盖）、C（颜色图）
  │
  ├─ slot ← floor(T.g*255+0.5)，钳 0..7（uTextMatOn=0 → 7）
  │
  ├─ slot ≥ 6.5 ──► 平涂：flatCol = 基色 ×(0.78+0.22·smoothstep(0,0.025,T.r)) + 03 册阴影
  │
  └─ 否则 ──► mt = textMatFor(slot, C)
              N   = 距离场中心差分（e = uTextNormalKernel/uTextTexSize）
              dPx = T.r × uTextDistUv × 2048
              col = uUnlit ? mt.baseColor ×(0.84+0.16·smoothstep(0,6,dPx)) : shade(N, mt)
              col = uUnlit ? col : facetEnhance(badgeUv, tc, dPx, N, col, mt)
              out = vec4(col·a, a)
```

**关键点**
1. `facetEnhance` 的 `m0` 参数统一为 **px@2048**（主 Pass 用 `T.r × uTextDistUv × 2048`，预览 Pass 用 `TP.r × uTextDistUv × 2048`）——消除 ②-10。
2. 选择 INHERIT 时 `mt` 来自 7 槽（= `st.mat` 实时值）；因此「图案层换全局材质 → 文本跟着变」无需重烘文本。
3. `uTextMatOn = 0` 时 `slot` 强制为 7，**保留阴影**（用户可单独关阴影）→ 上一版观感的近似复现。

---

## 5. 逐文件改动

| 文件 | 位置 | 改动 | 验证 |
| --- | --- | --- | --- |
| `js/regionize.js` | `regionLutPixels(rg)` | 增加第 2 参 `liveMat`，写 `s = 7`；缺参抛 `TypeError('regionLutPixels: liveMat 必填')` | `test-text-material.cjs` A5 往返；`test-materials.cjs` 仍 354 项 |
| `js/main.js` | `applyRegionTextures()` | 调用改为 `regionLutPixels(rg, state.mat)` | 同上 |
| `js/main.js` | `applyParam('mat')` | 切换全局材质后若存在文本层 → 重传 LUT（`applyRegionTextures()`），否则 INHERIT 槽过期 | 浏览器：切全局材质，文本（槽 0）同步变化 |
| `js/renderer.js` / `js/exporter.js` | LUT 上传入口 | 预览由 `main.applyRegionTextures → renderer.setRegionTextures(…, regionLutPixels(rg, state.mat))` 驱动（只有这一条路径）；导出侧 `js/exporter.js:367` 改为 `regionLutPixels(state.regionGraph, state.mat)`。**保证任何一次上传都不是 WHITE 占位** | 静态断言：`setRegionTextures` 的第三个实参不得是字面量 `null` |
| `index.html` | `matRegion` 段 | 抽出 `texelToMat`，`matRegion` 改 3 行；新增 `matInherit()` | `test-shader-syntax.cjs` 新增「`texelToMat` 单点」 |
| `index.html` | 文本 Pass 与预览 Pass | 分流改为 `slot ≥ 6.5 ? 平涂 : textShade(...)`；`slot` 钳 0..7；预览 `uBoxMat` 可为 7 | `COMPILE_OK` + 拖拽/松手一致性 |
| `index.html` | `textShade` | 新增 helper；`uUnlit` 分支见 D11 | — |
| `js/shader.js` | `createUniforms` | `uTextMatOn: 1`（默认开启） | 单测 |
| `js/shader.js` | `syncTextPass` | 写 `uTextMatOn / uTextNormalKernel / uTextTexSize` | 单测：res=2048 → kernel 2.0；res=4096 → 4.0；res=1024 → 1.5 |
| `js/main.js` | `syncTextPass` | 调 `NS.shader.syncTextPass` | 同上 |
| `js/renderer.js` | `tick` | 调 `frameUniforms`（见 01 册） | 浏览器：拖光照，文本材质随光变化 |
| `js/exporter.js` | 三套过滤器 | 调 `frameUniforms` | 导出与预览一致 |
| `js/text-layers.js` | `clampBox` | `materialFx` ↔ `material` 幂等同步；序列化保留未知字段（已满足） | `test-text-serialize.cjs` |
| `js/ui.js` | 材质槽下拉 | 选项文案改为「跟随图案层（0）/ 铜…全息 / 平涂（7）」；下方加「材质渲染」复选框（`uTextMatOn`） | 浏览器 |
| `js/help.js` | 文本条目 | params/mis 文案同步 | 静态断言（帮助文案含「跟随图案层」与「平涂阴影随光」） |
| `test-materials.cjs` | `:96` | 唯一调用点补第二参 `PRESETS.gold` | 354 项不变 + 新增「7 槽存在」1 项 |

---

## 6. 验收

| 编号 | 操作 | 通过标准 |
| --- | --- | --- |
| V2-1 | `B3-materials`：图案层放同一路径 6 份，分别设材质 1..6；文本层 6 个框分别设 1..6，`uUnlit=0`，光默认 | 每对并排区域 **ΔE₀₀ 中位 ≤ 4、P95 ≤ 8** |
| V2-2 | 文本槽 0 + 图案全局材质依次切换六种 | 文本颜色/高光**逐帧变化**；与图案层同材质的 ΔE 满足 V2-1 |
| V2-3 | 拖光照指针绕圈，文本槽 1..6 | 字面高光/环境反射随光移动（截图序列中高光重心位移 > 5px） |
| V2-4 | 切「线稿预览」（`uUnlit=1`） | 六种材质都显示为**有体积感的基色**，无 RGB 彩虹、无碎面闪烁 |
| V2-5 | 拖拽文本框（预览 Pass）与松手（主 Pass）截图 | 同一帧前后 ΔE₀₀ P95 ≤ 8（消除 ②-6/②-10 的跳变） |
| V2-6 | 全新会话（未做任何区域编辑）直接给文本选「铜」 | 不得出现全息/彩虹（②-8 回归） |
| V2-7 | LUT 往返（纯 Node） | 7 个槽（含 INHERIT）逐字段误差：`ior ≤ 1.2%`，其余 ≤ 1 个量化步长+1 |

---

## 7. 测试

| 测试 | 内容 | 关键断言 |
| --- | --- | --- |
| 新增 `test-text-material.cjs` | ① `regionLutPixels(rg, liveMat)`：无 rg 也写 7 槽；缺 `liveMat` 抛错；② 独立解码器（按 §3.1 表重写，不复用打包代码）对 7 个槽往返；③ `syncTextPass` 纯函数：matOn/kernel/texSize；④ 静态：`index.html` 中 `texelToMat(` 只出现 1 次定义 + `matRegion/matInherit` 2 次调用；⑤ 静态：文本 Pass 与预览 Pass 都调用 `textShade(`；⑥ 静态：`uRegionLut` 赋值处不含 `Texture.WHITE` | 全部通过 |
| `test-shader-syntax.cjs` | 新增 `uTextMatOn` 声明与 `createUniforms` 默认值；`slot ≥ 6.5` 分支在**两个** Pass 都存在；uniform 预算 < 200 | 全部通过 |
| `test-materials.cjs` | 现有 354 项必须不变 | 全绿 |
| `test-text-schema-v3.cjs` / `test-text-serialize.cjs` | `materialFx` 幂等与往返 | 全绿 |

---

## 8. 风险（本册专属）

| 风险 | P | I | 缓解 | 兜底 |
| --- | --- | --- | --- | --- |
| `regionLutPixels` 增加必填参数，漏改调用点 → 运行时抛错 | 3 | 2 | 全仓调用点共 3 处：`js/main.js:1757`、`js/exporter.js:367`、`test-materials.cjs:96`；三处都显式传 `state.mat`（测试传 `PRESETS.gold`）；缺参立即抛 `TypeError` 而非静默 | 传 `state.mat` 默认值 |
| INHERIT 槽让 LUT 行变长，`matLutFetch` 越界 | 1 | 3 | `s ≤ 7` ⇒ texel `≤ 39 < 256`；`matLutFetch` 公式不变 | 钳 `s` 到 7 |
| 文本恢复 `shade` 后大字号出现「网格」（历史问题，见 `文本材质恢复计划.md` §4） | 3 | 3 | `uTextNormalKernel ≥ 1.5` 且随分辨率升到 4.0；先做 V2-1 目视；如仍出现，把 `textHeightAt` 的浮雕段加 `smoothstep` 软化（参数 `uTextBevSoft`，本方案**不新增**，改用已存在的 `uReliefSoft`，默认由 `state.layers.reliefSoft` 决定） | 降级到「法线加权混入平法线」`mix(N, vec3(0,0,1), 0.35)` |
| 槽 0 语义从「全局标量 uniform」改成「LUT 7 槽」后与图案层的 `matShape()`（含 `uLineMode` 宽化高光）有细微差异 | 2 | 2 | 差异只在线稿模式下 `shininess` 宽化；文本不参与线稿判定（一致） | 文档说明 |

---

## 9. 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-27 | 首版：根因 10 条（含修复顺序）、LUT v2 布局、`texelToMat` 单点、`textShade`、验收 7 条、风险 4 条 |
| v1.1 | 2026-11-27 | 行号与缺陷描述按复核结果校正（②-4/②-5/②-6/②-7/②-9/②-10）；风险表去掉未落地的 `uTextBevSoft` |
