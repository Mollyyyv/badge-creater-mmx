# 分册 02 · 跨语言 LUT 契约测试（`test-material-lut.cjs`）

- 版本：v1.0 / 2026-12-02
- Owner：QA
- 上游：总册 §3.2 / §5.2
- 下游：03 分册（验收）
- 本分册只做设计；代码块为**契约**

---

## 1. 为什么必须有这个测试

LUT 的**编码**在 JavaScript（`js/regionize.js#writeLutSlot`），**解码**在 GLSL（`index.html#texelToMat`）。

两种语言之间没有类型系统、没有编译期检查、没有共享常量。任何一侧改一位，另一侧不会报错——只会让颜色悄悄变错。而这次真正的问题（`metalFill` 被写成常数）即使两侧编码完全一致也拦不住，因为问题出在**调用点的实参**上。

因此需要两层断言：

| 层 | 拦什么 | 手段 |
| --- | --- | --- |
| **编码-解码一致性** | 字节位序漂移 | JS 模拟 GLSL 采样 + 解包，逐字段往返比对 |
| **调用点契约** | 实参被写成常数（本次故障） | 解析 GLSL 源码，检查每个 `texelToMat` 调用的第 6 个实参 |

---

## 2. 测试文件骨架（体例沿用 `test-text-extent.cjs`）

```js
'use strict';
const fs = require('fs'), path = require('path');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗', m); } };

/* ---------- 1. 加载编码侧：regionize.js 的 writeLutSlot ---------- */
global.window = { Badge: {} };
(0, eval)(fs.readFileSync(path.join(__dirname, 'js', 'materials.js'), 'utf8'));
(0, eval)(fs.readFileSync(path.join(__dirname, 'js', 'regionize.js'), 'utf8'));
const NS = global.window.Badge;
const R = NS.regionize;

/* ---------- 2. 解码侧：解析 index.html 的 texelToMat ---------- */
const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const TTM = extractTexelToMat(html);            // 返回 18 个实参字符串

/* ---------- 3. 模拟 GLSL 采样 ---------- */
function matLutFetch(px, texel, row) { /* 见 §3.1 */ }
function texelToMatJs(a, b, c, d, e, metalFill) { /* 见 §3.2，必须与 GLSL 逐式对应 */ }
```

---

## 3. 契约

### 3.1 `matLutFetch` 的 JS 模拟（唯一真源：`index.html`）

```glsl
vec4 matLutFetch(float s, float row) {
  return texture2D(uRegionLut, vec2((s * 5.0 + row + 0.5) / 256.0, 0.75));
}
```

JS 等价：

```
texelIndex = floor(s * 5 + row + 0.5)     // 纹理宽 256，NEAREST 取最近 texel
rowIndex   = floor(0.75 * 2) = 1          // y=0.75 → LUT 第 1 行
byteOffset = rowIndex * 256 * 4 + texelIndex * 4
返回 [px[b]/255, px[b+1]/255, px[b+2]/255, px[b+3]/255]
```

**约束**：`5.0` 必须与 `js/regionize.js` 的 `LUT_STRIDE` 相同；`256` 必须与 `regionLutPixels` 的 `W` 相同。测试里**不得**自己再写一份常量，必须从 `NS.regionize.LUT_STRIDE` 读取。

### 3.2 `texelToMat` 的字段表（18 位，逐位对应 `struct Mat`）

| 位 | 字段 | 来源表达式 | 反算公式（JS 侧） |
| --- | --- | --- | --- |
| 0 | baseColor.r | `a.r` | `a[0] * 255` |
| 1 | baseColor.g | `a.g` | `a[1] * 255` |
| 2 | baseColor.b | `a.b` | `a[2] * 255` |
| 3 | ambient | `a.a` | `a[3]` |
| 4 | diffuse | `b.x` | `b[0]` |
| 5 | specular | `b.y` | `b[1]` |
| 6 | shininess | `c.x * 255` | `c[0] * 255` |
| 7 | metallic | `b.z` | `b[2]` |
| 8 | roughness | `b.w` | `b[3]` |
| 9 | ior | `c.y * 2.55` | `c[1] * 2.55` |
| 10 | holoOn | `step(0.001, c.w)` | `c[3] > 0.001 ? 1 : 0` |
| 11 | hueSpeed | `c.z * 2` | `c[2] * 2` |
| 12 | holoStrength | `c.w` | `c[3]` |
| 13 | metalFill | **调用方实参** | 不参与往返（见 §4） |
| 14 | envStrength | `d.x * 2` | `d[0] * 2` |
| 15 | sparkle | `d.y` | `d[1]` |
| 16 | dispersion | `d.z * 2` | `d[2] * 2` |
| 17 | transmission | `d.w` | `d[3]` |
| 18 | facetScale | `e.x` | `e[0]` |
| 19 | facetTilt | `e.y` | `e[1]` |

> 注：`struct Mat` 实际是 18 个字段（`baseColor` 是 `vec3`），上表把 rgb 拆开列是为了逐通道断言，共 20 条通道断言。

### 3.3 往返容差（由 LUT 的 8-bit 量化决定）

| 字段 | 编码 | 最大量化误差 | 断言容差 |
| --- | --- | --- | --- |
| 0..2 baseColor | `round(v)`，v∈0..255 | 0.5 / 255 | ≤ 1.0（以 0..255 计） |
| 3 ambient | `round(v*255)/255` | 0.5/255 | ≤ 0.005 |
| 4 diffuse | 同上 | 0.5/255 | ≤ 0.005 |
| 5 specular | 同上 | 0.5/255 | ≤ 0.005 |
| 6 shininess | `round(v)`（0..255） | 0.5 | ≤ 0.5 |
| 7 metallic | `round(v*255)/255` | 0.5/255 | ≤ 0.005 |
| 8 roughness | 同上 | 0.5/255 | ≤ 0.005 |
| 9 ior | `round(v/2.55*255)/255*2.55` | 2.55/255 ≈ 0.01 | ≤ 0.011 |
| 10 holoOn | 布尔 | 0 | 精确相等 |
| 11 hueSpeed | `round(v/2*255)/255*2` | 2/255 ≈ 0.0078 | ≤ 0.008 |
| 12 holoStrength | `round(v*255)/255` | 0.5/255 | ≤ 0.005 |
| 14 envStrength | `round(v/2*255)/255*2` | 2/255 | ≤ 0.008 |
| 15 sparkle | `round(v*255)/255` | 0.5/255 | ≤ 0.005 |
| 16 dispersion | `round(v/2*255)/255*2` | 2/255 | ≤ 0.008 |
| 17 transmission | `round(v*255)/255` | 0.5/255 | ≤ 0.005 |
| 18 facetScale | `round(v)` | 0.5 | ≤ 0.5 |
| 19 facetTilt | `round(v*255)/255` | 0.5/255 | ≤ 0.005 |

---

## 4. 断言清单（≥ 30 条）

### 4.1 往返一致性（六种预设 × 全字段）

对 `NS.materials.KEYS` 的每个预设：

- 用 `writeLutSlot` 写入槽 1..6
- 用 §3.1 模拟采样、§3.2 解包
- 逐字段比对，容差取 §3.3

**断言数**：6 预设 × 17 字段 = **102 条**（远超 30）。

### 4.2 调用点契约（拦本次故障）

| 编号 | 断言 |
| --- | --- |
| C-1 | `texelToMat(` 在着色器中出现的调用点数 = **4**（`matShape` 不用、`matRegion`、`matInherit`、`matColorize`） |
| C-2 | `matInherit()` 的第 6 个实参**不是**数字字面量 |
| C-3 | `matInherit()` 的第 6 个实参 === `matRegion()` 的第 6 个实参 |
| C-4 | `matRegion()` 的第 6 个实参 === `matShape()` 的 `metalFill` 位（`uLineMetalFill`） |
| C-5 | `matColorize()` 的第 6 个实参是 `0.0`（唯一豁免，且必须仍是 0） |
| C-6 | 源码中不存在子串 `matLutFetch(7.0, 4.0), 0.0` |

### 4.3 结构完整性

| 编号 | 断言 |
| --- | --- |
| S-1 | `struct Mat` 字段数 = 18，且顺序与 §3.2 表一致 |
| S-2 | `texelToMat` 返回的 `Mat(...)` 实参个数 = 18 |
| S-3 | `NS.regionize.LUT_STRIDE` = 5，且 GLSL 中 `s * 5.0` 同步 |
| S-4 | `regionLutPixels` 返回 `res = 256, height = 2` |

---

## 5. 实施要点

1. **不要**在测试里硬编码 stride / 宽度；从 `NS.regionize` 读取，GO 侧若改常量测试会自动跟随（同时 S-3 会提醒 GLSL 也要改）。
2. **不要**用正则一把抓 `texelToMat` 的实参——内部有 `step(0.001, c.w)` 这类含逗号的调用，必须按**括号深度**切分（本次排查时按逗号切分曾产生假阳性）。
3. 断言失败信息必须打印「期望 vs 实际」的数值，便于定位是编码错还是解码错。

---

## 6. 验收

`node test-material-lut.cjs` 退出码 0，输出：

```
往返一致性：102/102
调用点契约：6/6
结构完整性：4/4
通过 112 项，失败 0 项
```

---

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-02 | 初稿 |
