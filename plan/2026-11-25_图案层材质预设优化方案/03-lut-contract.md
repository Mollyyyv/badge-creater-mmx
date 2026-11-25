# 03 · 材质 LUT 契约（3 → 5 texel/槽 · 四路同源）

> 文档状态：v1.0（可评审）
> 定位：承接总册第 3/4 章与 5.4 节
> 范围：LUT 字节布局、打包/解码契约、改动点、量化误差、失败模式、验证；**不改任何应用代码**
> 与总册关系：总册第 3 章 `MaterialPreset` 的逐字节可实现映射

---

## 0. 结论先行

1. 【事实】材质有两条下发通路：全局标量（`uBaseColor`/`uShininess`… 与 `uBm*`）和逐槽 LUT（`uRegionLut`，256×2 RGBA8，`NEAREST`）。区域材质、文本层材质槽、单框预览、以及未来的边框全走 LUT。
2. 【事实】现 LUT 每槽 **3 texel / 12 字节**，刚好被 11 个旧字段填满（`index.html:40-46` 注释 + `regionize.js:399-409` 打包）。**加一个字段就必须加宽**。
3. 【决策】stride **3 → 5**（每槽 20 字节，6 槽共 30 texel ≤ 256 宽）。新增 2 个 texel：`d` 放 4 个 0..1/0..2 标量，`e` 放 `facetScale`/`facetTilt` + **2 字节预留**（避免下次再改格式）。
4. 【决策】LUT 是**纯内存结构**，不落盘、不进快照 → **无数据迁移**；但渲染器与 exporter 的**占位纹理**必须同步（`renderer.js:106`、`exporter.js:141`），否则占位白纹理会解出越界槽。
5. 【红线】`NEAREST` + 关 mipmap 不可动：G 通道存槽号，mip 平均会把相邻材质混成错误槽（`renderer.js:368` 已有注释）。
6. 【红线】打包与解码必须**同一个提交内成对改**；由 `test-materials.cjs` 的独立解码器守门（R3）。

---

## 1. 现状布局（v1.0）

`uRegionLut`：256 × 2 RGBA8，两个 texel 中心 `v = 0.25`（第 0 行）与 `v = 0.75`（第 1 行）。

| 行 | texel 索引 | 内容 |
| --- | --- | --- |
| 0 | `rid`（0..255） | R = 区域高度偏移（px@2048，byte 直存） |
| 1 | `3s + 0` | `(baseR, baseG, baseB, ambient×255)` |
| 1 | `3s + 1` | `(diffuse×255, specular×255, metallic×255, roughness×255)` |
| 1 | `3s + 2` | `(shininess, ior/2.55×255, hueShiftSpeed/2×255, hologramStrength×255)` |

`s = 1..6`（槽 0 = inherit，不占 LUT）。

---

## 2. 新布局（v1.1，stride = 5）

| 行 | texel 索引 | R | G | B | A |
| --- | --- | --- | --- | --- | --- |
| 0 | `rid` | 区域高度偏移 | — | — | 255 |
| 1 | `5s + 0` | baseColor.r | baseColor.g | baseColor.b | ambient×255 |
| 1 | `5s + 1` | diffuse×255 | specular×255 | metallic×255 | roughness×255 |
| 1 | `5s + 2` | shininess | ior/2.55×255 | hueShiftSpeed/2×255 | hologramStrength×255 |
| 1 | `5s + 3` | **envStrength/2×255** | **sparkle×255** | **dispersion/2×255** | **transmission×255** |
| 1 | `5s + 4` | **facetScale** | **facetTilt×255** | 预留 0 | 预留 0 |

> texel 中心 UV = `((s × STRIDE) + row + 0.5) / 256`，`v = 0.75`。`STRIDE = 5` 必须由 `NS.regionize.LUT_STRIDE` 单一来源导出。

---

## 3. 解码契约（GLSL）

```glsl
/* LUT 采样：槽 s 的第 row 个 texel（row 0..4）。WebGL1 无动态数组索引，故走 texture2D。 */
vec4 matLutFetch(float s, float row) {
  return texture2D(uRegionLut, vec2((s * 5.0 + row + 0.5) / 256.0, 0.75));
}

Mat matRegion(float slot) {
  if (slot < 0.5) return matShape();                 /* 槽 0 = inherit，零区域编辑时逐像素不变 */
  float s = clamp(floor(slot + 0.5), 1.0, 6.0);      /* ★ 新增 clamp：防 id 图 B 通道异常值越界读边界 texel */
  vec4 a = matLutFetch(s, 0.0);
  vec4 b = matLutFetch(s, 1.0);
  vec4 c = matLutFetch(s, 2.0);
  vec4 d = matLutFetch(s, 3.0);
  vec4 e = matLutFetch(s, 4.0);
  return Mat(
    a.rgb, a.a,                    /* baseColor, ambient   */
    b.x, b.y, c.x * 255.0,         /* diffuse, specular, shininess */
    b.z, b.w, c.y * 2.55,          /* metallic, roughness, ior     */
    step(0.001, c.w), c.z * 2.0, c.w,  /* holoOn, hueSpeed, holoStrength */
    uLineMetalFill,                /* metalFill（图案层专属） */
    d.x * 2.0,                     /* envStrength   */
    d.y,                           /* sparkle       */
    d.z * 2.0,                     /* dispersion    */
    d.w,                           /* transmission  */
    e.x * 255.0,                   /* facetScale    */
    e.y                            /* facetTilt     */
  );
}
```

**构造参数顺序与 `struct Mat` 成员顺序必须逐字对应**（GLSL ES 1.00 的 struct 构造要求参数个数与顺序完全一致，错位不会报错，只会静默串值）：

```glsl
struct Mat {
  vec3 baseColor; float ambient;
  float diffuse;  float specular; float shininess;
  float metallic; float roughness; float ior;
  float holoOn;   float hueSpeed;  float holoStrength;
  float metalFill;
  /* v1.1 追加，顺序锁定 */
  float envStrength; float sparkle; float dispersion; float transmission;
  float facetScale;  float facetTilt;
};
```

`matShape()` 与 `matBase()` 必须同步补齐 18 个实参，否则编译失败（这是"改结构体必须三处一起改"的强约束，也是 P0-2 的验收项）。

---

## 4. 打包契约（JS）

```js
const LUT_STRIDE = 5;   /* 每槽 texel 数；与 shader 的 matLutFetch 成对修改 */

function regionLutPixels(rg) {
  const W = 256, H = 2, px = new Uint8Array(W * H * 4);
  for (let i = 3; i < px.length; i += 4) px[i] = 255;
  /* 第 0 行：区域高度 */
  if (rg) for (const r of rg.regions) if (r.id >= 0 && r.id < W) {
    px[r.id * 4] = Math.max(0, Math.min(255, Math.round(r.heightOffset)));
  }
  /* 第 1 行：六种材质预设 */
  const KEYS = NS.materials.KEYS;                 /* 槽序锁定，禁止重排 */
  for (let i = 0; i < KEYS.length; i++) {
    const m = NS.materials.PRESETS[KEYS[i]];
    const b = W * 4 + (i + 1) * LUT_STRIDE * 4;
    px[b + 0]  = m.baseColor[0]; px[b + 1]  = m.baseColor[1]; px[b + 2]  = m.baseColor[2];
    px[b + 3]  = Math.round(m.ambient * 255);
    px[b + 4]  = Math.round(m.diffuse * 255); px[b + 5]  = Math.round(m.specular * 255);
    px[b + 6]  = Math.round(m.metallic * 255); px[b + 7] = Math.round(m.roughness * 255);
    px[b + 8]  = Math.round(m.shininess);
    px[b + 9]  = Math.round(m.ior / 2.55 * 255);
    px[b + 10] = Math.round(m.hueShiftSpeed / 2 * 255);
    px[b + 11] = Math.round(m.hologramStrength * 255);
    px[b + 12] = Math.round(m.envStrength / 2 * 255);
    px[b + 13] = Math.round(m.sparkle * 255);
    px[b + 14] = Math.round(m.dispersion / 2 * 255);
    px[b + 15] = Math.round(m.transmission * 255);
    px[b + 16] = Math.round(m.facetScale);
    px[b + 17] = Math.round(m.facetTilt * 255);
    /* b+18 / b+19 预留：保持 0 */
  }
  return { pixels: px, res: W, height: H };
}
```

---

## 5. 量化误差（不需要变精度，但要写进验收）

| 字段 | 编码 | 量化步长 | 可接受？ |
| --- | --- | --- | --- |
| `ambient`/`diffuse`/`specular`/`metallic`/`roughness`/`sparkle`/`transmission`/`holoStrength` | ×255 | 0.0039 | 是（远低于 8bit 输出分辨率） |
| `envStrength`/`dispersion`/`hueShiftSpeed` | ÷2 | 0.0078 | 是（局部 0.5% 的强度差不可见） |
| `facetScale` | ×1 | 1 格 | 是 |
| `shininess` | ×1 | 1 | 是（0..200 内） |
| `ior` | ÷2.55 | 0.01 | 是；**注意上限 2.55**，钻石 2.42 安全 |

**已知后果**：区域材质与全局材质的数值会有 ≤ 0.008 的差，因此"区域选钻石"与"全局选钻石"**不会逐像素相同**，只要求**观感一致**（总册 A/B 而非逐像素）。

---

## 6. 改动点清单

| 文件 | 位置 | 改动 | 风险 |
| --- | --- | --- | --- |
| `js/regionize.js` | `regionLutPixels`（386-411） | 新增 `LUT_STRIDE = 5`；`(s*3)` → `(i+1)*5`；补 6 个字节；导出 `LUT_STRIDE` | 与 shader 成对改 |
| `index.html` | 片元 40-46 行 LUT 注释 | 更新为 5 texel 布局说明 | 文档漂移 |
| `index.html` | `matLutFetch`（366-368） | `s*3.0` → `s*5.0` | 同上 |
| `index.html` | `matRegion`（373-381） | 增读 2 个 texel + 6 个字段 + `clamp(s,1,6)` | 参数顺序错位 |
| `index.html` | `struct Mat`（321-334） | 末尾追加 6 字段 | 三处构造函数必须同改 |
| `index.html` | `matShape`/`matBase`（337-345） | 补 6 个实参 | 编译失败（易发现） |
| `js/shader.js` | `createUniforms`（55-110） | +6 图案 +6 边框 | uniform 预算（R2） |
| `js/shader.js` | `syncUniforms` 图案块（142-153） | +6 行 | — |
| `js/shader.js` | `syncUniforms` 边框块（194-208） | +6 行 | — |
| `js/renderer.js` | 占位（106）、上传（595） | 无需改代码，但**必须回归验证**占位仍为 `WHITE` 且 `uRegionOn` 门控有效 | R11 会复现 |
| `js/exporter.js` | 占位（141）、上传（367-369） | 同上 | 导出与预览不一致 |

---

## 7. 失败模式与判别

| 症状 | 最可能原因 | 判别命令/方法 |
| --- | --- | --- |
| 六种材质在区域里看起来完全一样 | 打包 stride 改了、shader 没改（或反之） | `node test-materials.cjs` 的往返测试直接定位到具体字段 |
| 整个图案变白 | LUT 是占位白纹理（R11 门控失效），`slot=255` 被 clamp 到 6 = 全息（白） | 检查 `uRegionOn` 是否 0；检查 `regionGraph` 是否为空 |
| 区域材质改了预设不刷新 | 切预设未触发 LUT 重上传（R8） | 切材质后读 `regionLutPixels` 的字节，看 envStrength 是否更新 |
| 只有 envStrength 生效、sparkle 无效 | texel 索引差 1（常见：`b+12` 写成 `b+13`） | 逐字节 dump 一个槽与参数表比对 |
| 边框材质与图案材质同一材质却观感不同 | 边框走 `uBm*` 标量未加新字段 | 检查 `syncUniforms` 边框块是否补了 6 行 |

---

## 8. 验证

### 8.1 往返测试（`test-materials.cjs` 内，独立实现）

```js
/* 严格按 03 分册第 2/3 节的字节布局重写一份解码器（不复用打包代码，避免同错互证） */
function decodeSlot(px, slot) {
  const W = 256, b = W * 4 + slot * 5 * 4;
  return {
    baseColor: [px[b], px[b + 1], px[b + 2]],
    ambient: px[b + 3] / 255,
    diffuse: px[b + 4] / 255, specular: px[b + 5] / 255,
    metallic: px[b + 6] / 255, roughness: px[b + 7] / 255,
    shininess: px[b + 8],
    ior: px[b + 9] / 255 * 2.55,
    hueShiftSpeed: px[b + 10] / 255 * 2,
    hologramStrength: px[b + 11] / 255,
    envStrength: px[b + 12] / 255 * 2,
    sparkle: px[b + 13] / 255,
    dispersion: px[b + 14] / 255 * 2,
    transmission: px[b + 15] / 255,
    facetScale: px[b + 16],
    facetTilt: px[b + 17] / 255,
  };
}
```

**通过标准**：对 6 个槽逐字段比较，误差必须满足
`|Δ| ≤ 1/255`（0..1 字段）／`≤ 0.01`（`ior`）／`≤ 0.5`（`shininess`）／`= 0`（`facetScale` 整数）。

### 8.2 一致性断言

- 槽 1..6 的解码值必须与 `NS.materials.PRESETS[NS.materials.KEYS[i]]` 同源对应（顺序不可错）。
- **白银 / 黄金 / 全息** 三个槽的 `envStrength/sparkle/dispersion/transmission/facetScale/facetTilt` 解码后**必须全部精确为 0**。
- `LUT_STRIDE === 5` 且 shader 源码中 `matLutFetch` 的乘数也是 `5.0`（正则断言，防单边改动）。

### 8.3 运行时回归

- 开启底板 + 一个有区域覆盖的 SVG，逐一切换 6 种材质，区域材质与全局材质各自截图，目视一致（样张 `.screenshots/mat/region-<key>.png`）。
- 拖拽文本框，确认单框预览（uPass=3）的钻石仍有碎面（D-R4）。
