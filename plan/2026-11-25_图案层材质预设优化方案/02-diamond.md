# 02 · 钻石（碎面 · 火彩 · 假折射透底）

> 文档状态：v1.0（可评审）
> 定位：承接总册第 5.3 章
> 范围：钻石效果的算法选型、着色器契约、参数、mediump 红线、验收；**不改任何应用代码**
> 决策前提：用户已选「假折射 + 碎钻闪烁」——**不新增中间纹理、不读取下方图层**。

---

## 0. 结论先行

1. 【事实】现状钻石 = 「一个针尖白点 + 近黑底」：`metallic=0` 使 `kd=0.15` 偏低，`shininess=180` 在 `mediump` 下 `pow(ndh,180)` 只有 `ndh>0.94` 才不归零，高光面积 < 1% 像素。
2. 【事实】`N` 完全来自 SDF 高度场，大面积内部 `N=(0,0,1)` → 同一颜色；**没有"面片"这个概念**，所以谈不上"碎"。
3. 【决策】钻石观感拆成四层，逐层独立门控：**① 碎面法线 → ② 火彩（逐面色相）→ ③ 假折射透底 → ④ 折射亮边**。任一层参数为 0 即退出，不影响其他材质。
4. 【决策】碎面用**分片常量（piecewise-constant）随机倾斜**，不用平滑噪声——锐利的面片边界正是"碎"的来源；平滑噪声只会得到"凹凸"。
5. 【决策】`facetScale` 定义在**图案内容 UV 空间**（"横跨图案多少格"），因此 1024 预览与 4096 导出看到同样的碎面密度（跨分辨率稳定）。
6. 【红线】`precision mediump float`（`index.html:9`）：`pow` 指数上限 **96**；哈希坐标必须压到 `|x| < 256`；**禁止** `sin(大参数)`（mediump 范围 ±2¹⁴，会溢出成未定义）。
7. 【红线】WebGL1 禁 `dFdx/dFdy`（`test-shader-syntax.cjs` 强制）→ 抗锯齿只能解析式淡出，不能用屏幕导数。

---

## 1. 现状基线

| 口径 | flat | lit | dark | bevel |
| --- | --- | --- | --- | --- |
| lineMode=1 | 55,56,57 (L*23) | 102,104,105 (L*44) | 44,45,46 (L*18) | 68,69,71 (L*29) |
| lineMode=0 | 52,53,54 (L*22) | 64,65,66 (L*27) | 35,35,36 (L*14) | 23,24,24 (L*8) |

与全息幻彩平坦区 ΔE00 = **0.68**（几乎同色），与白银 = 14.47 —— 说明"透明感/高亮"全都没有兑现，只是又一个灰色金属。

---

## 2. 行业算法与取舍

| 层 | 通行算法 | 本方案采用 | 理由 |
| --- | --- | --- | --- |
| 碎面 | Voronoi F1/F2 蜂窝（9 邻域搜索）；Delaunay 切面 | **改用哈希格（hash cell）** | Voronoi 9 次采样在 `mediump` + 4 Pass 结构下太贵；哈希格给同样的"分片常量"观感，成本约 12 ALU |
| 碎面法线 | 法线贴图（预先烘一张碎面法线图） | **不用贴图** | 纹理单元已降到 10；且导出分辨率变化会让贴图法线失真 |
| 火花 | 高次幂高光 + 阈值（Disney《海洋奇缘》式 procedural glitter）；Yan et al. 的 sparkle 模型 | **采用高次幂 + 逐面哈希** | 与现有 Blinn-Phong 同一套 `H` 向量，能直接复用 `uLightDir` |
| 色散/火彩 | 逐波长 IOR（Cauchy 方程）+ 多次内反射；实时近似用 RGB 三通道偏移 | **采用"逐面色相偏移"的卡通近似** | 真实色散在钻石上主要发生在**透射路径**，本方案没有透射路径；用逐面色相是同类观感的最低成本实现 |
| 薄膜干涉（虹彩） | Airy 近似三波长（Belcour & Barla 2017） | **不采用** | 属于「全息」的语言；钻石要的是"火彩"不是"油膜" |
| 透射/通透 | 屏幕空间折射、立方体环境采样、厚度近似 | **采用"底板底色混入"** | 用户已选「假折射」；`uBaseFillColor` + 1 次 `uBaseSdfTex` 采样即可 |
| 抗锯齿 | `fwidth` 自适应 | **采用解析式淡出** | WebGL1 红线（禁 `dFdx/dFdy`） |

---

## 3. 着色器契约

### 3.1 新增 uniform（图案材质 6 个，与 `uBm*` 边框一套镜像）

```glsl
uniform float uEnvStr;        /* 0..2  环境反射强度（01 分册） */
uniform float uFacetScale;    /* 0..255 碎面格数（横跨图案内容 UV），0 = 关闭 */
uniform float uFacetTilt;     /* 0..1  碎面倾斜幅度（切线斜率） */
uniform float uSparkle;       /* 0..1  火花强度 */
uniform float uDispersion;    /* 0..2  火彩色散强度 */
uniform float uTransmission;  /* 0..1  假透底混合系数 */
```

### 3.2 mediump 安全哈希

```glsl
/* mediump 只有 10 位尾数：绝不能对 >256 的坐标做 sin(dot(...))（会溢出/丢低位）。
 * 这里用 Hoskins 的无三角函数哈希，输入先压到 [0,256)。 */
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
```

### 3.3 主函数（放在 `matRegion()` 之后、`shade()` 之前）

```glsl
/* 钻石增强：碎面法线 → 假透底 → 火彩 → 折射亮边。
 * 门控为「全部参数为 0 时原样返回」，其他材质零代价。
 * badgeUv：徽章 UV（透底要回算底板 UV）
 * puv    ：图案内容 UV（碎面频率域，与图层缩放/旋转同步）
 * m0     ：到图案边界的距离（px@当前分辨率），用于只在内部扰动
 */
vec3 facetEnhance(vec2 badgeUv, vec2 puv, float m0, vec3 N, vec3 col, Mat mt) {
  if (mt.facetScale < 0.5 && mt.transmission < 0.001 && mt.sparkle < 0.001) return col;

  /* ---- 1) 碎面：分片常量随机倾斜 ---- */
  float fs = max(mt.facetScale, 1.0);
  vec2 cell = floor(puv * fs);
  float hA = hash12(cell);
  float hB = hash12(cell + 19.19);
  float ang = hA * 6.28318;
  float mag = sqrt(hB) * mt.facetTilt;
  vec2 tilt = vec2(cos(ang), sin(ang)) * mag;
  /* 只在图案内部扰动：倒角/描边保留几何法线，否则外缘会"碎裂" */
  float inner = smoothstep(uEps, uEps * 8.0, m0);
  /* 单元过小（<3px）时淡出，防高 facetScale 下的摩尔纹（无 dFdx，用已知分辨率算） */
  float cellPx = uSdfSize / fs;
  inner *= smoothstep(1.5, 3.0, cellPx);
  vec3 Nf = normalize(vec3(N.xy + tilt * inner, max(N.z, 0.02)));

  /* ---- 2) 假折射透底：映出下方底板底色 ---- */
  if (mt.transmission > 0.001 && uBaseEnabled > 0.5) {
    vec2 buv = layerUv(badgeUv, uBaseUvOff, uBaseUvScale, uBaseRot);
    vec4 tb = texture2D(uBaseSdfTex, buv);
    float hasBase = step(-uAaPx, baseSolidDist(tb));       /* 下方确有底板才透 */
    vec3 underCol = uBaseFillColor * 1.15;                  /* 折射提亮 */
    float t = mt.transmission * hasBase * (0.55 + 0.45 * clamp(Nf.z, 0.0, 1.0));
    col = mix(col, underCol, t);
  }

  /* ---- 3) 火彩 + 火花 ---- */
  if (mt.sparkle > 0.001) {
    vec3 H2 = normalize(uLightDir + vec3(0.0, 0.0, 1.0));
    float sp = pow(max(dot(Nf, H2), 0.0), 96.0);            /* 上限 96：mediump 安全线 */
    float spFill = pow(max(dot(Nf, normalize(uFillDir + vec3(0.0, 0.0, 1.0))), 0.0), 96.0) * 0.45;
    /* 逐面色相：真实色散是 IOR 随波长变化，这里用面片哈希错开 RGB，得到"火彩" */
    float hue = fract(hA + 0.37 * (Nf.x + Nf.y) * mt.dispersion);
    vec3 fire = hsv2rgb(vec3(hue, 0.72, 1.0));
    col += fire * (sp + spFill) * mt.sparkle * 1.6;
  }

  /* ---- 4) 折射亮边：掠射角提亮 ---- */
  col += vec3(pow(1.0 - clamp(N.z, 0.0, 1.0), 3.0) * 0.30) * mt.transmission;

  /* 追加项可能超 1.0；统一截断在 1.9，避免三通道同时饱和成白死块（总册 4.4） */
  return min(col, vec3(1.9));
}
```

### 3.4 调用点（两处，必须都改，否则拖拽预览会「变样」）

| Pass | 位置 | 调用 |
| --- | --- | --- |
| 图案（`uPass = 1`） | `index.html:638` `col = shade(N, mt);` **之后、`mix(paint)` 之前** | `col = facetEnhance(badgeUv, puv, m0, N, col, mt);` |
| 单框预览（`uPass = 3`） | `index.html:524` `col = (uUnlit>0.5)? baseCol : shade(N, mt);` 之后 | `col = facetEnhance(badgeUv, luv, a * 40.0, N, col, mt);`（`a` 为框位图 alpha，`×40` 是"距边界距离"的粗估，只影响内/外过渡） |

**文本层 Pass（`uPass = 2`）不调用**：该 Pass 是平涂（`index.html:565` 不调 `shade()`），钻石参数对它只影响 LUT 契约，不影响观感——这一点必须写进 `help.js` 文案，避免用户困惑。

### 3.5 为什么"分片常量"是正确选择

| 方案 | 观感 | 成本 |
| --- | --- | --- |
| 平滑噪声扰动法线 | 像「磨砂玻璃 / 锤纹」 | 低 |
| **分片常量（本方案）** | **像「碎钻拼面」——边界锐利、面片内亮度一致** | 低 |
| 真实切面几何（SDF 切面） | 最真 | 需重建 SDF，改动量 10× |

"碎"来自**边界的不连续**，不是来自噪声的高频。这是本节唯一的形状层决策。

---

## 4. mediump 精度红线（R1 的技术底稿）

`mediump` 最小规格：范围 ±2¹⁴、相对精度 2⁻¹⁰。据此：

| 写法 | 风险 | 规避 |
| --- | --- | --- |
| `pow(x, 800)` | `x<0.995` 时直接下溢到 0，整片纯黑 | 指数上限 **96** |
| `sin(dot(p, vec2(127.1, 311.7)))` | `dot` 可达 3×10⁴ > 2¹⁴，溢出 | 用 `hash12`（无三角函数，坐标先压到 <256） |
| `(uv - 0.5) * uSdfSize`（=±2048） | 在 4096 下超范围 | 只在 `puv*fs`（≤255）域内运算 |
| `1.0 - N.z` 的 5 次方 | 安全（输入 ≤1） | 无需处理 |

**设备自检**：`shader.selfCheck()` 已打印 `MAX_FRAGMENT_UNIFORM_VECTORS` 等能力（`shader.js:340-347`）；P0-0 任务再补一条 `gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.MEDIUM_FLOAT)` 的记录值，写入 `baseline.md`。若 `precision` 为 0（极少数设备降级），`facetScale` 默认下降为 48。

---

## 5. 参数与标定

| 参数 | 起始值 | 作用 | 标定档位 |
| --- | --- | --- | --- |
| `facetScale` | **72** | 横跨图案的格数 | 48 / **72** / 96；判据：M2 密度达标且 1024 预览无规则网格 |
| `facetTilt` | **0.55** | 最大倾角 ≈ atan(0.55) = 29° | 0.40 / **0.55** / 0.70 |
| `sparkle` | **1.00** | 火花增益 | 0.7 / **1.0** |
| `dispersion` | **1.15** | 逐面色相偏移幅度 | 0.8 / **1.15** / 1.5 |
| `transmission` | **0.55** | 底色混入量 | 0.40 / **0.55** / 0.70 |
| `envStrength` | **0.55** | 面片上的环境梯度（让碎面"有明暗"） | 0.40 / **0.55** / 0.75 |

**为什么 `facetScale=72`**：2048 基准下每格 ≈ 28px（若图案占 2048），1024 预览下 ≈ 14px；单格 ≥ 10px 时肉眼能看清"面"，又不会碎成噪点。96 格在 1024 下 ≈ 10px 已到下限。

---

## 6. 验收（总册 M2/M3/M5/M7）

| 编号 | 指标 | 测量方式 | 阈值 |
| --- | --- | --- | --- |
| D1 | 碎光密度 | 钻石 2048 导出，图案区 3×3 邻域内亮度 > 邻域均值 +6% 的像素数 ÷ 面积 | **≥ 1 / 2000 px²** |
| D2 | 不过曝成片 | 图案区亮度 > 0.95 的像素占比 | **≤ 15%**（防整片发白） |
| D3 | 碎面可见度 | 图案区亮度标准差 − 现状标准差（0.05） | **≥ +0.07** |
| D4 | 透底可关断 | `ΔE00(钻石区均值, 底板底色)`：transmission=0.55 时记为 A，=0 时记为 B | **A ≤ 0.6 × B** |
| D5 | 底板关闭降级 | 关闭底板后 transmission 不生效，钻石保持不透明 | 图案区 alpha 全部 ≥ 0.99，无"漏底"孔洞 |
| D6 | 预览帧率 | 1024 画布，钻石选中，rAF 120 帧 | P50 ≤ 14 ms，**P95 ≤ 24 ms** |
| D7 | 导出耗时 | 2048 导出 3 次取中位 | **≤ 1.45× 基线** |
| D8 | 跨分辨率一致 | 1024 与 4096 导出的碎面格数 | 相对偏差 **≤ 5%** |

---

## 7. 风险

| # | 风险 | 触发信号 | 缓解 | 兜底 |
| --- | --- | --- | --- | --- |
| D-R1 | `pow(·,96)` 在部分 `mediump` 实现下仍过早归零 → 只有零星几点 | 钻石只有 3~5 个亮点 | 指数分两档（96 → 64）用 `sparkle` 门控切换；先用 64 出效果再逐档加 | 降到 48 并提高 `sparkle` 增益 |
| D-R2 | 碎面格在高分辨率导出出现规则网格 | 4096 样张可见棋盘 | `cellPx` 淡出（3.3 已含）；`facetScale` 用图案内格数而非像素数 | 关闭碎面，仅保留火彩与透底 |
| D-R3 | 透底与底板裁切冲突（`uClipMode=inner` 时下方未必是底色） | 钻石区出现底板外颜色 | `baseSolidDist(tb) > −uAaPx` 门控（3.3 已含） | `transmission` 视为 0 |
| D-R4 | 拖拽单框预览时钻石"变样" | 拖动中碎面消失/重排 | 必须实现 3.4 的 uPass=3 调用点 | 预览期临时关闭碎面并在松手后恢复（需 `setPreviewAlpha` 配合） |
| D-R5 | 火彩色相过艳变成"彩虹糖" | 钻石出现大面积彩虹色块 | `hsv2rgb` 饱和度固定 0.72、只作用于高光峰值项 | `dispersion` 降到 0.8 |
