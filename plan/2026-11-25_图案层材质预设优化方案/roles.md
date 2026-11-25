# 多角色分工与接口契约

> 目的：让本方案变成可并行、可评审、可交接的角色产物。
> 本项目实际是「1 名开发者 + 1 名验收人」，角色按**责任域**切分而非按人头；同一个人可以兼任，但**同一提交不得同时跨越两个域而跳过对应评审门**。

---

## 1. 角色与交付物

| 角色 | 代号 | 负责 | 交付物 | 不负责 |
| --- | --- | --- | --- | --- |
| 材质模型 | **MAT** | `js/materials.js` 的 20 字段与值、`sanitize()`、参数标定、`01` 分册落值 | 六材质参数表、标定记录 | 不写 GLSL、不改 LUT 布局 |
| 着色器 | **SH** | `index.html` 片元（`Mat`/`envLobe`/`facetEnhance`/`shade` 追加块）、`js/shader.js` 的 uniform | GLSL 与 uniform 同步 | 不改预设数值（只消费 MAT 的表） |
| 数据通路 | **PIPE** | `js/regionize.js` LUT 打包、`renderer/exporter` 上传、切换预设时的重上传 | stride=5 的打包/解码一对 | 不决定材质参数语义 |
| 验收 | **QA** | 三个脚本（`test-materials.cjs`/`mat-shots.mjs`/`mat-regression.mjs`）、指标判定、`baseline.md` | 指标报告与门禁结论 | 不改业务代码（只提缺陷单） |

> **P0-6（「材质优先」开关）的归属**：归 **SH** 主责——它跨片元与 UI 接线，但业务面只有「1 个 change handler + 1 行状态同步 + 1 行 uniform + 1 处权重」，不宜拆给两个角色；MAT 只负责确认它不改变材质语义。

---

## 2. 接口契约（先冻结，再并行）

### 2.1 MAT → SH：材质参数包

```js
/** 唯一真源：NS.materials.PRESETS[key]。20 字段，字段名与顺序见 01 分册第 4 章。 */
NS.materials.PRESETS : { [key: string]: MaterialPreset }
NS.materials.KEYS    : string[]   // ['copper','silver','gold','platinum','diamond','hologram'] —— 槽序锁定
NS.materials.sanitize(m: MaterialPreset): MaterialPreset   // 按总册 3.3 约束表 clamp，纯函数
```

SH 只允许读取以下键：`baseColor/ambient/diffuse/specular/shininess/metallic/roughness/ior/hologram/hueShiftSpeed/hologramStrength` + 新增 `envStrength/facetScale/facetTilt/sparkle/dispersion/transmission`。**不得**在 GLSL 里出现任何新的材质数值字面量（常量只允许 `ENV_*` 与指数上限 96，且必须在 01/02 分册中登记）。

### 2.2 SH → PIPE：材质结构体

```glsl
struct Mat {                 // 18 成员，顺序锁定
  vec3 baseColor; float ambient;
  float diffuse;  float specular; float shininess;
  float metallic; float roughness; float ior;
  float holoOn;   float hueSpeed;  float holoStrength;
  float metalFill;
  float envStrength; float sparkle; float dispersion; float transmission;
  float facetScale;  float facetTilt;
};
```

三处构造点：`matShape()`（全局图案）、`matBase()`（底座边框）、`matRegion(slot)`（LUT）。**三处必须同改**，参数顺序与成员顺序逐字一致。

### 2.3 PIPE → SH：LUT 布局

```js
NS.regionize.LUT_STRIDE : 5   // 每槽 texel 数，与 matLutFetch 的乘数成对
NS.regionize.regionLutPixels(rg): { pixels: Uint8Array, res: 256, height: 2 }
```

字节语义见 `03-lut-contract.md` 第 2 章。**该表是唯一真源**，任何一方改动都必须先改表、再改两侧代码。

### 2.4 SH → QA：可观测契约

| 观测点 | 取法 | 用途 |
| --- | --- | --- |
| `Badge.state.mat` | 运行时读 | 断言 20 字段齐全 |
| `Badge.state.mat.key` | 运行时读 | 断言当前预设 |
| `Badge.state.matPriority` | 运行时读 | 断言开关状态（布尔） |
| `#chk-mat-priority` 的 `title` | DOM 读 | 断言 tooltip 逐字 |
| 导出 PNG | `Badge.exporter.exportPng` 或 CDP 截图 | 全部视觉指标 |
| `SelfCheck` 日志 | `ui.appendLog` 内容 | uniform 向量 / 精度能力 |

### 2.5 SH → MAT/UI：「材质优先」开关

```ts
state.matPriority: boolean        // 默认 false；不持久化；重置回 false
uMatPriority: 0 | 1               // 由 state 派生，唯一消费点在图案 Pass 的 albedo 覆盖权重
```

**边界（契约级，不许改）**：只作用于 `index.html:633-637` 的 albedo 覆盖分支。区域覆盖色（`index.html:631` 分支）、区域填色（`paint`）、文本层（`uTextColorOn`）、底座边框（`uBm*`）**一律不受影响**。任何把这些也纳入开关的改动，必须先改本契约再改代码。

---

## 3. 评审门

| 门 | 时点 | 通过条件 | 责任人 |
| --- | --- | --- | --- |
| **G-A** | P0 出口（契约 + 环境反射 + 铜 + 材质优先开关） | 六材质**全部**逐像素不变（P0-2/P0-3 阶段）；随后铜达标且黄金/白银/全息仍不变（P0-4 阶段）；P0-6 的 OFF 态零回归、ON 态 ΔE00 ≥ 15、tooltip 逐字 | QA 出数 + 用户目视 |
| **G-B** | P1 出口（铂金） | `01` 分册 A3/A4/A5 达标；用户目视"一眼能分" | 用户 |
| **G-C** | P2 出口（钻石） | `02` 分册 D1~D8 达标；拖动预览不变样 | QA + 用户 |
| **G-D** | P3 出口（收口） | 全部指标绿 + `ui-smoke` 绿 + `baseline.md` 为最终值 | 用户签字 |

---

## 4. 冲突解决

1. **数据契约冲突** → 以 `03-lut-contract.md` 第 2 章为准。
2. **视觉与性能冲突** → 先保性能底线（总册第 7 章 P95），再调视觉；调视觉只能改材质参数，不能改指数上限 96 与 `ENV_*` 常量（那属于模型变更，需回到 MAT/SH 双签）。
3. **"像不像"的分歧** → 不许口头争论，一律出 A/B 样张 + 指标数字，按 `01` 第 5 章档位表取下一档，最多两轮；两轮仍不一致则升级为 1 页 ADR（背景/选项/决定/代价）后由用户拍板。

---

## 5. 交接清单

**MAT 交接给 SH**

- [ ] `js/materials.js` 六材质 20 字段齐全，`test-materials.cjs` 绿
- [ ] 交付最终值表（本目录 `01-material-model.md` 第 4 章已同步）
- [ ] 明示哪些字段对哪三种已验收材质必须为 0

**SH 交接给 PIPE**

- [ ] `struct Mat` 18 成员顺序冻结，提交里附一段注释
- [ ] `matShape`/`matBase`/`matRegion` 三处构造已同步
- [ ] 新 uniform 名单（12 个）与 `createUniforms`/片元声明三方一致
- [ ] 说明哪些 uniform 由 LUT 取代（避免 PIPE 重复下发）

**PIPE 交接给 QA**

- [ ] `LUT_STRIDE = 5` 已导出
- [ ] 打包/解码成对改，`test-materials.cjs` 往返绿
- [ ] 切预设会触发 LUT 重上传（R8）

**QA 交接给用户**

- [ ] `.screenshots/mat/` 六张 1024 样张 + 一张区域钻石样张
- [ ] 指标表（A1~A7 / D1~D8 / M4）
- [ ] 演示脚本可逐步复现（总册第 10 章）

---

## 6. 并行与依赖

```
        ┌──────────── MAT（参数与标定） ────────────┐
        │                                           │
  P0-1 材质字段 ──┐                                  │
                  ├──► P0-2 契约（Mat/Uniform/LUT） ──┼──► P0-3 环境反射+铜
  PIPE LUT 布局 ──┘                                  │        │
                                                     │        ▼
                                                     └──► P1 铂金标定（MAT+SH）
                                                              │
                                                              ▼
                                                    P2 钻石（SH）──► P3 回归（QA）
```

**可并行的三条线**：
- L1（MAT）：参数表与 `sanitize` 不依赖任何 GLSL。
- L2（SH）：`envLobe` 与追加块可先写，先不接参数（`envStrength` 恒 0 时输出不变）。
- L3（PIPE）：LUT stride 与打包可独立于视觉先行落地（新字段全 0 时同样输出不变）。

三条线在 **P0-2** 汇合一次（契约冻结），之后各自推进；`P0-3` 是第一个产生可见变化的任务，因此**必须**在 G-A 门做逐像素回归。
