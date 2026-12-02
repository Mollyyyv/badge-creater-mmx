# 分册 01 · 着色器修复（`index.html` 片元 · `matInherit`）

- 版本：v1.0 / 2026-12-02
- Owner：渲染
- 上游：总册 §3.1 / §5.1
- 下游：02 分册（测试）、03 分册（验收）
- **本分册只做设计**；GLSL 片段为**契约**，落地时逐字对照

---

## 1. 改动范围（唯一允许改的地方）

| 允许 | 禁止 |
| --- | --- |
| `matInherit()` 的最后一个实参 | 改 `texelToMat` 的签名或解包位序 |
| 相关注释 | 改 `matShape()` / `matRegion()` / `matColorize()` |
| — | 改 LUT 尺寸、stride、槽位编号 |
| — | 改 `shade()` / `facetEnhance()` 的公式 |

---

## 2. 修复前后对照

### 2.1 修复前（当前代码，`index.html` 片元着色器）

```glsl
/* INHERIT（文本材质槽 0）：读 LUT 第 7 槽 = 图案层当前全局材质（state.mat 实时值），
 * 因此切换图案材质时文本会自动跟随（无需重烘文本，只需重传 LUT）。
 * metalFill 由调用方显式给出：图案层传 uLineMetalFill，文本层传 0.0（文本不做线稿补光）。 */
Mat matInherit() {
  return texelToMat(matLutFetch(7.0, 0.0), matLutFetch(7.0, 1.0), matLutFetch(7.0, 2.0),
                    matLutFetch(7.0, 3.0), matLutFetch(7.0, 4.0), 0.0);
}
```

**缺陷**：注释声称「由调用方显式给出」，但函数体把 `0.0` 写死；而 `matInherit()` 的**两个调用点**（图案 Pass `slot 0`、文本 Pass `slot 0`）都没法覆盖它。

### 2.2 修复后

```glsl
/* INHERIT（槽 7 = 图案层当前 effective 材质）与预设槽（1..6）共用同一份 LUT 编码，
 * 因此 metalFill 必须与 matShape() / matRegion() 同源：统一取 uLineMetalFill。
 * 硬编码常数会让「槽 0」与「槽 1..6」在相同光照下亮度不一致 —— 金属材质的 kd 为 0，
 * 少掉斜面补光后只剩环境色，表现为「材质效果消失」。 */
Mat matInherit() {
  return texelToMat(matLutFetch(7.0, 0.0), matLutFetch(7.0, 1.0), matLutFetch(7.0, 2.0),
                    matLutFetch(7.0, 3.0), matLutFetch(7.0, 4.0), uLineMetalFill);
}
```

---

## 3. 为什么 `metalFill` 是关键字段（定量说明）

`shade()`（`index.html`）中的三项：

```
① 环境：col  = baseColor × ambient × uAmbientLight
② 漫反：col += baseColor × kd × (ndl·light + ndf·fill)     其中 kd = diffuse × (1 − metallic)
③ 高光：col += specCol × ks × fres × pow(ndh, shininess) × uLightIntensity
④ 补光：col += baseColor × (1 − N.z) × metalFill          ← metalFill 唯一用途
```

对**金属预设**（`metallic = 1`）：

| 项 | 取值 | 说明 |
| --- | --- | --- |
| ② 漫反 | `kd = diffuse × 0 = 0` | 金属没有漫反射，这是物理正确行为 |
| ③ 高光 | 只在法线正对半程向量时出现 | 图案是平面/浅浮雕，大部分像素 `ndh` 不大，高光弱 |
| ④ 补光 | **`metalFill = 0` 时为 0** | → 倾斜面只剩「环境色 × 基色」 |
| ① 环境 | `0.16..0.36 × 基色` | 暗、平、无层次 = 用户眼中的「材质没了」 |

`metalFill = uLineMetalFill = 0.28 × mode`（`shader.js:304`）时，④ 项按 `(1 − N.z)` 补回基色，倾斜面才有层次。

> **【事实】** `mode` 由墨线典型半宽决定（`shader.js:297-301`）：实心图案 `mode = 0` → `metalFill = 0`。因此**实心图案本就不依赖 metalFill**；本次故障主要影响**线稿类图案**（`mode → 1`）。这与用户描述「图案和文本的材质渲染效果都没了」中的「图案」部分一致，但需要真机确认实心图案是否也受影响（§6 验收项）。

---

## 4. 三个调用点的实参矩阵（修复后）

| 函数 | `metalFill` 实参 | 是否允许字面量 |
| --- | --- | --- |
| `matShape()` | `uLineMetalFill` | ❌ |
| `matRegion(slot)` | `uLineMetalFill` | ❌ |
| `matInherit()` | `uLineMetalFill`（**本次修复**） | ❌ |
| `matColorize()` | `0.0` | ✅ **唯一豁免**（配色槽不参与线稿补光，且它不是「材质槽」，是调色专用） |

> **【决策】** `matColorize` 的 `0.0` 保持不变。理由：槽 8 承载的是自动配色结果，其语义是「颜色」而非「材质」，加补光会让配色色偏。

---

## 5. 落地步骤

1. 找到 `index.html` 中 `Mat matInherit()`（用 `IndexOf('Mat matInherit')` 定位，不要用行号——行号会随其它改动漂移）。
2. 替换函数体与上方注释为 §2.2 的内容。
3. 跑 `node test-shader-syntax.cjs`、`node test-glsl-semantics.cjs`、`node test-glsl-webgl1.cjs`。
4. 在 `js/shader.js:304` 上方补一行注释，声明 `uLineMetalFill` 是唯一补光来源。
5. 真机按 03 分册脚本验收。

---

## 6. 验收（可测）

| 编号 | 判据 | 通过标准 |
| --- | --- | --- |
| A-1 | GLSL 语法 | `test-shader-syntax.cjs` / `test-glsl-webgl1.cjs` 全绿 |
| A-2 | 静态：无字面量 | `grep -c 'matLutFetch(7.0, 4.0), 0.0'` = **0** |
| A-3 | 静态：三者同源 | `matShape` / `matRegion` / `matInherit` 的 `metalFill` 实参均为 `uLineMetalFill` |
| A-4 | 真机：线稿图案 | 切 gold / silver / copper，倾斜线面有基色层次，不发黑 |
| A-5 | 真机：实心图案 | 与修复前相比**不应有明显变化**（`mode = 0` 时 `metalFill = 0`，修复前后等价） |

> A-5 是重要的**反向校验**：如果实心图案外观发生变化，说明 `uLineMetalFill` 的取值与预期不符（R2）。

---

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-02 | 初稿 |
