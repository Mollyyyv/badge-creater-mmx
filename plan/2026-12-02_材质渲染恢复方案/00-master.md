# 材质渲染恢复 · 总册

- 版本：v1.0
- 日期：2026-12-02
- 状态：待评审（评审通过后按 `p0-task-cards.md` 开工）
- 适用代码基线：`index.html`（片元着色器内联）、`js/shader.js`、`js/materials.js`、`js/regionize.js`、`js/renderer.js`、`js/main.js`
- 读者：全部参与方，且**先读本册再读分册**

---

## 0. 一页结论

**现状本质**：材质 LUT 的编码（`writeLutSlot`）与解码（`texelToMat`）**完全正确**，18 个字段逐一吻合（§5.2 已逐位复算）。真正的问题只有一行：`matInherit()` 把 `metalFill` 硬编码为 `0.0`。

这一行同时击穿了**图案层**与**文本层**的默认材质路径：

| 层 | 材质来源 | 实际走到的函数 | metalFill | 后果 |
| --- | --- | --- | --- | --- |
| 图案层 | `slot 0`（跟随）→ 槽 7 = 该图案 effective 材质 | `matInherit()` | **0.0** ❌ | 金属材质漫反射为 0 + 无斜面补光 → 只剩环境色，发黑/发平 |
| 图案层 | `slot 1..6`（区域独立材质） | `matRegion(s)` | `uLineMetalFill` ✅ | 正常 |
| 文本层 | `slot 0`（跟随图案层） | `matInherit()` | **0.0** ❌ | 同上 |
| 文本层 | `slot 1..6` | `matRegion(s)` | `uLineMetalFill` ✅ | 正常 |
| 底板边框 | `uBm*` 标量直传，不走 LUT | `matBase()` | 独立字段 | 正常 |

**这与「缩略图修复」无关**：该行由提交 `d35b1d1`（S2 材质闭环）引入，早于本轮所有改动（§5.1 git 已证实）。

**目标一句话**：恢复图案层与文本层默认材质（槽 0 / 槽 7）的光照响应，使其与区域独立材质（槽 1..6）走完全相同的 `metalFill` 通路。

**落地顺序与周期（1 人全职估算）**

| 阶段 | 内容 | 周期 | 人日 |
| --- | --- | --- | --- |
| S1 | 修复 `matInherit()` 的 `metalFill` 入参 + 统一为唯一真源 | 0.25 天 | 0.25 |
| S2 | 补回归：LUT 往返一致性 + 材质通路边数 + 像素级材质区分 | 0.5 天 | 0.5 |
| S3 | 真机验收（六材质 × 图案/文本/底板） | 0.25 天 | 0.25 |
| **合计** | | **1 个工作日** | **1.0** |

---

## 1. 目标 / 非目标 / 成功标准

### 1.1 目标

| 编号 | 目标 | 用户可见结果 |
| --- | --- | --- |
| G1 | **图案层默认材质恢复**：槽 0（跟随）与槽 1..6（独立）在相同光照下产生相同的光照响应 | 图案层切黄金/白银/全息等材质，「金属反光」「高光带」回来了 |
| G2 | **文本层默认材质恢复**：文本材质槽 0（跟随图案层）与槽 1..6 光照响应一致 | 文字跟随图案材质时不再发黑、不再像平涂 |
| G3 | **metalFill 单一真源**：图层补光强度只能有一个定义点，不得在多处硬编码 | 后续不会再出现「某条路径漏填某一项」 |
| G4 | **可判定**：材质是否正确由像素比对自动验收，不靠肉眼 | 改完之后跑一次脚本就知道有没有退化 |

### 1.2 非目标（**不做**，防范围蔓延）

- **不做**材质调参（不改 `PRESETS` 的 ambient/diffuse/specular/metallic 数值）。本次只修「通路」，不动「参数」。
- **不做**新增材质通道或新的 `Mat` 字段。
- **不改** LUT 的打包格式（256×2、stride 5、槽位 1..8）。已复算证明其正确，动它只会引入新风险。
- **不做**底板边框材质（`uBm*`）的任何改动——它不走 LUT，本来就正常。
- **不改** `uLineMetalFill = 0.28 * mode` 的取值。
- **不引入**新的着色器 uniform。

### 1.3 成功标准

基准场景：**B1** 内置示例 SVG + 默认圆盘底座 + 光照默认；**B2** B1 + 文本层「徽章」二字，材质槽设为 0（跟随）；**B3** B1 下依次切六种材质（gold / silver / copper / steel / holo / white）。

| 编号 | 判据 | 通过标准 |
| --- | --- | --- |
| S-1 | LUT 往返一致（单测） | `writeLutSlot` → `texelToMat` 的 17 个 float 字段往返误差：`shininess` ≤ 0.5，其余 ≤ 0.01（含 ior/envStrength/dispersion 的 ×2 / ÷2.55 量化误差） |
| S-2 | metalFill 通路边数（静态） | `texelToMat` 在着色器内的**每一个**调用点，`metalFill` 实参都不是字面量常数（0/1 等），全部来自 uniform 或同一求值函数 |
| S-3 | 槽 0 与槽 1..6 光照响应一致（像素） | B3 场景下，把**区域材质设为素材同款预设**与**整层材质设为同款预设**两种配置分别截图，非透明区平均色 **ΔE ≤ 2.0** |
| S-4 | 材质可区分（像素） | B3 六种材质两两平均色差 **≥ 3 种**组合 ΔE > 8（当前基线为 6 种全部可区分，修复后不得下降） |
| S-5 | 文本层材质生效（像素） | B2 文本层切材质槽 1..6，与槽 0 相比平均色 **ΔE > 3**（证明材质确实作用到文字上） |
| S-6 | 无回归 | 全部 `test-*.cjs` 通过（当前基线见 §6） |

---

## 2. 总体架构

### 2.1 材质取值链路（修复后）

```
state.mat / item.material（JS 预设）
        │
        ├──► syncUniforms()（js/shader.js:159-177）──► uBaseColor / uAmbient / … 标量
        │         └─► matShape()  ← 槽 0 的「全局标量通路」
        │
        └──► regionLutPixels()（js/regionize.js:427）
                  └─► writeLutSlot(slot, mat)   槽 1..6 预设 / 槽 7 INHERIT / 槽 8 COLORIZE
                          │
                          └─► uRegionLut 纹理（256×2）
                                  └─► matLutFetch(s, row)  ← GLSL
                                          └─► texelToMat(a,b,c,d,e, metalFill)
                                                    │
                    ┌───────────────────────────────┴──────────────────────┐
                    │                                                      │
             matInherit()  → metalFill = ???  ❌ 当前硬编码 0.0       matRegion()  → metalFill = uLineMetalFill ✅
                    │                                                      │
             图案 Pass: slot 0                                       图案 Pass: slot 1..6
             文本 Pass: slot 0                                       文本 Pass: slot 1..6
```

### 2.2 关键设计决策

| 编号 | 决策 | 替代方案 | **理由** |
| --- | --- | --- | --- |
| D1 | `matInherit()` 的 `metalFill` 改为 `uLineMetalFill` | 改用 JS 常量、改用新的 uniform | `matShape()` 与 `matRegion()` 已经在用 `uLineMetalFill`；同一层里槽 0 与槽 1..6 必须同源，否则「切到区域独立材质」时亮度会跳变 |
| D2 | 保留 `matLutFetch` 的 stride 5 硬编码在 GLSL 中 | 改成 uniform `uLutStride` | 与 `js/regionize.js` 的 `LUT_STRIDE` 存在**跨语言重复**，但它被单测 S-1 锁住；加 uniform 会多一次每帧 uniform 写入，收益为负 |
| D3 | 补一条**跨语言**的 LUT 契约单测（用 JS 模拟 GLSL 采样） | 只在浏览器里目视 | 本次故障的教训是：编码/解码分处两语言，无测试就会悄悄漂移；纯 JS 模拟即可覆盖 |
| D4 | 不改 `texelToMat` 的签名 | 让 `texelToMat` 自己从 uniform 取 `metalFill` | 签名里显式传参才能让「有的调用点传 0」这种错误**可被静态检查发现**（S-2 就是查这个） |

### 2.3 运行时数据流（一次「切换材质」）

| 序号 | 位置 | 动作 | 产出 |
| --- | --- | --- | --- |
| 1 | UI 材质下拉 → `handlers.onParam('mat', key)` | 写 `state.mat` 或 `item.material` | 模型更新 |
| 2 | `applyParam` → `applyRegionTextures()`（`main.js:2493`） | 重建所有图案槽纹理 + 重传文本 LUT | LUT 纹理更新 |
| 3 | `sync()` | `syncUniforms` 下发标量 + `setTextRegionLut` | uniform 就绪 |
| 4 | `tick()` / `syncFrameUniforms()` | 写相机与 `uLineMetalFill`（`shader.js:304`） | 补光强度就绪 |
| 5 | 片元：槽 0 → `matInherit()` | **本次修复点**：`metalFill = uLineMetalFill` | 光照响应正确 |

---

## 3. 数据契约（唯一真源）

### 3.1 `Mat` 结构与构造契约

```glsl
// index.html 片元着色器内联定义；顺序锁定，任何构造点必须逐字对应
struct Mat {
  vec3  baseColor;    // 0  基色（0..1）
  float ambient;      // 1  环境反射系数（0..1）
  float diffuse;      // 2  漫反射系数（0..1）
  float specular;     // 3  高光强度（0..1）
  float shininess;    // 4  高光指数（单值，非 0..1）
  float metallic;     // 5  金属度（0..1）
  float roughness;    // 6  粗糙度（0..1）
  float ior;          // 7  折射率（单值，>1 才生效）
  float holoOn;       // 8  全息开关（0/1）
  float hueSpeed;     // 9  色相滚动速度（单值）
  float holoStrength; // 10 全息强度（0..1）
  float metalFill;    // 11 斜面金属补光（0..1）  ← 本次故障字段
  float envStrength;  // 12 环境反射强度（单值）
  float sparkle;      // 13 火彩强度（0..1）
  float dispersion;   // 14 色散（单值）
  float transmission; // 15 假透底（0..1）
  float facetScale;   // 16 碎面尺度（单值）
  float facetTilt;    // 17 碎面倾角（0..1）
};
```

**构造约束表**

| 字段 | 约束 | 校验失败处理 |
| --- | --- | --- |
| `baseColor` | 三分量均在 0..1 | 由 `uBaseColor`/LUT 保障，只读 |
| `holoOn` | 必须是 `step(0.001, c.w)`（不能直接用 `c.w`） | 直接写会导致 0..1 连续值被当布尔，全息强度 >0 时误开 |
| **`metalFill`** | **必须来自 `uLineMetalFill`，禁止字面量** | 违反即 S-2 失败 |
| `shininess` | 0..255（LUT 用 1 字节编码） | 超界截断到 255 |

### 3.2 LUT 打包契约（跨语言，禁止单方变更）

```
纹理尺寸：256 × 2（W=256, H=2）
行 0（y≈0.25）：区域高度（R 通道，0..255 → ×uRegionHeightScale）
行 1（y≈0.75）：材质数据，按槽位排布
槽位 s 的起始 texel = s * LUT_STRIDE，LUT_STRIDE = 5
槽位映射：1..6 = 六种预设，7 = INHERIT（该图案 effective 材质），8 = COLORIZE

单槽 5 个 texel 的字节布局（texel0.x .. texel4.y，共 20 字节）：
  t0: baseColor.r, baseColor.g, baseColor.b, ambient*255
  t1: diffuse*255, specular*255, metallic*255, roughness*255
  t2: shininess, ior/2.55*255, hueShiftSpeed/2*255, hologramStrength*255
  t3: envStrength/2*255, sparkle*255, dispersion/2*255, transmission*255
  t4: round(facetScale), facetTilt*255, 预留 0, 预留 0
```

**唯一真源声明**：本表的编码侧唯一实现是 `js/regionize.js` 的 `writeLutSlot`，解码侧唯一实现是 `index.html` 的 `texelToMat`。任何一侧改动都必须通过 §6 的 S-1 单测。

### 3.3 迁移表

无数据迁移。本次仅修复着色器内部一个实参，不涉及任何持久化字段。

---

## 4. 关键管线

### 4.1 管线 A：图案层材质（`uPass = 1`）

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| A1 | 取区域 id 与材质槽 | `slot = floor(idTex.b * 255 + 0.5)`，`uRegionOn = 0` 时强制 0 | 越界由 `matRegion` 的 `clamp(1,6)` 兜住 |
| A2 | **槽 0** → `matInherit()` | `metalFill = uLineMetalFill`（**修复点**） | 若 `uLineMetalFill` 未写入则保持初始值 0（`shader.js:107`），退化为旧行为而非崩溃 |
| A3 | 槽 1..6 → `matRegion(s)` | `metalFill = uLineMetalFill` | 同上 |
| A4 | 自动配色 → `matColorize()` | `metalFill = 0.0`（**保持不变**，槽 8 是配色专用，不参与线稿补光） | — |
| A5 | 基色覆盖 | 区域覆盖色 / albedo × (1 − uMatPriority) | — |
| A6 | `shade(N, mt)` + `facetEnhance(...)` | — | — |

### 4.2 管线 B：文本层材质（`uPass = 2`）

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| B1 | 从 atlas A 通道解材质槽 | `textSlotAt(tc)` = `(a*255)>>3 & 7` | — |
| B2 | **槽 0** → `matInherit()` | 同 A2（**修复点**） | 同上 |
| B3 | 槽 1..6 → `matRegion(s)` | 同 A3 | — |
| B4 | 平涂（槽 7） | `slot >= 6.5` 分支直接输出平涂色，不进 `texelToMat` | — |
| B5 | `textShade(...)` | 与图案层同一 `shade()` | — |

> **【决策】** 文本层槽 0 也使用 `uLineMetalFill`。虽然文本不做线稿补光（原注释如此），但 `uLineMetalFill` 在文本 Pass 的 uniform 里会被 `syncUniforms` 正常写入（同一个 `frameTargets`），取值与图案层一致；而「硬编码 0」会让文本的金属材质同样发黑。若评审认为文本不应有斜面补光，则改为**在文本 Pass 传一个显式 uniform `uTextMetalFill`**（见 §12 Q1），但仍须落在 S-2 的「非字面量」约束内。

---

## 5. 逐项落地

### 5.1 问题 ① 图案层 / 文本层默认材质（槽 0）失去光照响应

**目标**：G1、G2、G3。

**根因**

- `index.html` 片元着色器 `matInherit()`：
  ```glsl
  Mat matInherit() {
    return texelToMat(matLutFetch(7.0, 0.0), matLutFetch(7.0, 1.0), matLutFetch(7.0, 2.0),
                      matLutFetch(7.0, 3.0), matLutFetch(7.0, 4.0), 0.0);   // ← metalFill 硬编码 0.0
  }
  ```
- 对比同文件 `matShape()`（第 414 行）与 `matRegion()`（第 466 行）都传 `uLineMetalFill`。
- `metalFill` 在 `shade()` 中唯一用途：
  ```glsl
  col += mt.baseColor * (1.0 - max(N.z, 0.0)) * mt.metalFill;
  ```
  即「按倾斜程度补回基色」。金属材质 `kd = diffuse × (1 − metallic)`，metallic = 1 时 `kd = 0`，漫反射项整体为 0；倾斜面又拿不到高光，于是只剩 `baseColor × ambient × ambientLight` —— 这就是用户看到的「材质效果没了」。
- 该行由提交 `d35b1d1`（S2 材质闭环）引入，**与本轮缩略图改动无关**（`git log -S` 已证实）。

**改动（逐条）**

| 编号 | 文件:位置 | 改动 |
| --- | --- | --- |
| ①-1 | `index.html` 片元着色器 `matInherit()` | 最后一个实参 `0.0` → `uLineMetalFill` |
| ①-2 | `index.html` 该函数上方注释 | 更新为「metalFill 与 matShape / matRegion 同源：统一取 uLineMetalFill」，删掉「文本层传 0.0」的过期说明 |
| ①-3 | `js/shader.js:304` 附近注释 | 补一句：`uLineMetalFill` 是所有材质取值通路（标量 / LUT 槽 0 / LUT 槽 1..6）的**唯一补光来源**，禁止任何调用点硬编码 |

**验收**：S-1、S-2、S-3、S-4、S-5。

### 5.2 问题 ② 缺少跨语言的 LUT 契约测试（本次能长期潜藏的原委）

**目标**：G4。

**根因**：LUT 编码在 JS（`regionize.js`），解码在 GLSL（`index.html`），两种语言无法共享类型，也没有任何测试把两者对齐。`texelToMat` 的 18 个构造位一旦错位、或某个实参被写成常数，都不会报错，只会「颜色不对」。

**改动（逐条）**

| 编号 | 文件 | 改动 |
| --- | --- | --- |
| ②-1 | 新建 `test-material-lut.cjs` | 在 Node 里执行 `writeLutSlot`（从 `regionize.js` 抽或 `eval` 加载），再用 JS 模拟 `matLutFetch` 的 texel 寻址与 `texelToMat` 的解包，逐字段往返比对 |
| ②-2 | 同上 | 解析 `index.html` 的 `texelToMat` 源码，按括号深度切参，断言**第 12 个语义位（metalFill）不是数字字面量**（S-2） |
| ②-3 | 同上 | 断言 `matInherit()` 与 `matShape()` / `matRegion()` 的 `metalFill` 实参字符串一致 |

**验收**：S-1、S-2。

---

## 6. 测试矩阵

| 类型 | 覆盖 | 工具/命令 | 通过标准 | 频率 |
| --- | --- | --- | --- | --- |
| 单测：LUT 往返 | 17 个 float 字段 encode→decode | `node test-material-lut.cjs` | 误差：`shininess` ≤ 0.5，其余 ≤ 0.01；断言数 ≥ 30 | 每次提交 |
| 单测：metalFill 通路 | 所有 `texelToMat` 调用点的 `metalFill` 实参 | 同上 | 0 个字面量；`matInherit` / `matShape` / `matRegion` 三者同为 `uLineMetalFill` | 每次提交 |
| 单测：现有材质库 | `PRESETS` 六种预设字段完整 | `node test-materials.cjs`（既有） | 全绿 | 每次提交 |
| 静态：着色器语法 | GLSL 可编译 | `node test-shader-syntax.cjs`（既有） | 全绿 | 每次提交 |
| 像素：材质区分 | S-3 / S-4 / S-5 | 真机目视（无头浏览器在本机不可用，见下） | 见 §1.3 | 发版前 |
| 回归 | 全部脚本 | `Get-ChildItem test-*.cjs \| ForEach-Object { node $_ }` | 全部 exit 0 | 每次提交 |

> **【事实】** 本机无头浏览器不可用（Playwright pipe 传输被拒、headless shell 调试端口不监听、WS 1006 断开），S-3~S-5 的像素比对需真机执行，判定口径见 §10。

---

## 7. 性能预算

本次改动只把一个实参从常数换成 uniform 读取，**不新增任何纹理采样、分支或 uniform**。

| 指标 | P50 | P95 | 基线 | 判定 |
| --- | --- | --- | --- | --- |
| 单帧片元耗时（B3） | 变化 ≤ 0.5% | 变化 ≤ 0.5% | 现状 | 超 1% 判失败 |
| `matInherit()` 指令数 | 不变 | 不变 | 5 次 texture2D + 1 次结构体构造 | 多一次寄存器读取，无可测影响 |

---

## 8. 风险登记册

| 编号 | 风险 | 概率 | 影响 | 分数 | 触发信号 | 缓解 | 兜底 | Owner |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| R1 | 文本层引入「不该有的线稿补光」，文字变得比原来亮 | 中(3) | 中(3) | 9 | 文本层与图案层亮度差超预期 | §12 Q1 优先；若评审否决则改 `uTextMetalFill` 并单独给值 | 文本 Pass 回退为 0，只修图案层（G2 降级） | 渲染 |
| R2 | `uLineMetalFill` 在某些 Pass 未写入，读到初始值 0 | 低(2) | 中(3) | 6 | 修复后仍发黑 | `frameTargets()` 已覆盖四个 Pass + 所有图案槽（`renderer.js:470-476`） | 在 `syncUniforms` 里显式再写一次 | 渲染 |
| R3 | 改着色器字符串时破坏了 GLSL 语法 | 中(3) | 高(4) | **12 高** | 画布白屏 / 自检报着色器错误 | 改完立即跑 `test-shader-syntax.cjs` + `node test-glsl-semantics.cjs` | 一行 revert | 渲染 |
| R4 | 单测模拟的 GLSL 寻址与真实采样不一致（假绿） | 中(3) | 中(3) | 9 | 真机仍不对但单测全绿 | 模拟函数须与 `matLutFetch` **逐式对应**并在注释里互相引用 | 真机目视兜底 | QA |
| R5 | 认为「材质没了」其实还包含别的通道问题 | 中(3) | 中(3) | 9 | 修复后仍有某个材质不对 | §10 六材质逐个走一遍 | 追加诊断（见 §12 Q2） | 产品 |

---

## 9. DoD 与阶段门

### 9.1 通用 DoD

1. 改动可按 `git diff` 逐行复核；`matInherit()` 只改实参、不重构。
2. `node test-material-lut.cjs` 全绿，断言 ≥ 30 条。
3. 既有 `test-shader-syntax.cjs` / `test-glsl-semantics.cjs` / `test-glsl-webgl1.cjs` / `test-materials.cjs` / `test-text-material.cjs` 全绿。
4. 无死代码：过期注释（「文本层传 0.0」）必须**删除**而不是留着。
5. 文档同步：`计划/实施状态` 记录根因与验证结果。

### 9.2 阶段门

| 阶段 | 必须通过 | 阻断条件 | 签字人 |
| --- | --- | --- | --- |
| G0 评审 | Q1 有结论 | Q1 未定 | 架构 |
| G1 · S1 | 着色器语法测试全绿 | 任一 GLSL 编译测试失败 | 渲染 |
| G2 · S2 | S-1、S-2 全绿 | 有字面量 metalFill | QA |
| G3 · S3 | §10 六材质真机全部正常 | 任一材质异常且非已知原因 | 产品 |

---

## 10. 演示脚本（5 分钟）

| 时间 | 动作 | 预期 | 失败兜底 |
| --- | --- | --- | --- |
| 0:00 | 打开页面，看默认图案（金色） | 图案有金属高光带、倾斜面不发黑 | 若发黑 → ①-1 未生效，检查是否缓存 |
| 1:00 | 材质下拉依次切 silver / copper / steel | 三种金属明显不同：银偏冷白、铜偏红、钢偏灰亮 | 若都一样 → R5，检查 LUT 上传 |
| 2:30 | 切 holo（全息） | 出现随角度变化的彩虹色 | — |
| 3:00 | 切 white（白瓷） | 呈哑光白，高光柔和 | — |
| 3:30 | 新建文本层，输入「徽章」，材质选「跟随全局」 | 文字跟随图案材质，有立体光照，不发黑 | 若发黑 → R1/Q1 |
| 4:00 | 文本材质依次选六个预设 | 每种文字材质明显不同（S-5 ΔE > 3） | — |
| 4:30 | 区域材质设为某预设，整层材质设为不同预设 | 两者各自独立生效 | — |

---

## 11. 交付物清单

| 交付物 | 计划路径 | Owner | 验收 |
| --- | --- | --- | --- |
| 着色器修复 | `index.html`（`matInherit`） | 渲染 | S-2 |
| 注释清理 | `index.html`、`js/shader.js` | 渲染 | DoD-4 |
| LUT 契约单测 | `test-material-lut.cjs`（新） | QA | S-1、S-2 |
| 状态记录 | `plan/2026-12-02_材质渲染恢复方案/实施状态.md` | 架构 | 与代码一致 |

---

## 12. 待确认（TODO 集中区）

| 编号 | 待确认项 | 当前默认行为 | 需要谁拍板 | 影响 |
| --- | --- | --- | --- | --- |
| Q1 | 文本层槽 0 是否应享受 `uLineMetalFill` 斜面补光（原注释写「文本不做线稿补光」） | **默认享受**（与图案层同源），理由是「槽 0 与槽 1..6 必须一致」 | 渲染 + 产品 | 文本层整体亮度 |
| Q2 | 用户所说「材质都没了」是否还包含**底板边框**材质异常 | 按「底板不走 LUT、本就正常」处理，不在本次范围 | 产品 | 是否追加任务卡 P1 |

---

## 附：变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-02 | 初稿：总册 + 3 分册 + roles + p0 任务卡 |
