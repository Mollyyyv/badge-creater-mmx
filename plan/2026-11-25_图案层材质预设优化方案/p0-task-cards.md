# P0 任务卡（可直接开工）

> 前置：通读 `00-master.md` 与 `roles.md`。P0 出口即评审门 **G-A**。
> 全部任务遵守「追加不修改」：`shade()` 原行一字不改。
> 测试命令统一在仓库根目录执行。

## 依赖与并行

```
P0-0 基线测量(QA) ──┐
P0-1 材质字段(MAT) ──┼──► P0-2 着色器契约(SH) ──┐
                    │                          ├──► P0-4 环境反射+铜 ──► G-A
P0-1 材质字段(MAT) ──┴──► P0-3 LUT stride(PIPE)┘
                                                     P0-5 测试三件套(QA) 随 P0-2~P0-4 并行
```

P0-2 与 P0-3 都**不产生任何可见变化**（新字段全 0），因此可以先各自独立验证「六材质逐像素不变」，再进 P0-4。

---

## P0-0 基线测量（QA）

**目标**：把总册第 7 章的「基线」全部填成实测值，避免后续用相对数字时无据可依。

**根因**：现在仓库里没有任何材质维度的量化基线；性能预算也只有相对值。

**改动文件**：

| 文件 | 改动 |
| --- | --- |
| `scripts/mat-stats.cjs`（新建） | 纯 Node：读入若干 PNG，输出图案区（α>0.9）的均值 RGB / L\* / a\* / b\* / 亮度标准差 / 亮部占比 / 碎光点密度 / 两两 ΔE00。**不依赖浏览器** |
| `scripts/mat-shots.mjs`（新建） | CDP 便捷封装：复用 `scripts/ui-smoke.mjs` 的启动方式（Edge 由 PowerShell 外部启动，`CDP_PORT` 传入），遍历 6 材质导出 2048 PNG 到 `.screenshots/mat/`，再调用 `mat-stats.cjs` |
| `plan/2026-11-25_图案层材质预设优化方案/baseline.md`（新建） | 写入实测结果 |

**步骤**：

1. 写 `scripts/mat-stats.cjs`（约定接口）：
   ```js
   // 用法：node scripts/mat-stats.cjs .screenshots/mat/*.png
   // 输出：每张图的 { file, pixels, meanRGB, lab, lsd, hiRatio, sparkDensity }
   //      以及同一批图的两两 { pair, dE00 }
   const { PNG } = require('path/to/pngjs');   // 仓库自带：server/node_modules/pngjs
   ```
   指标定义必须与 `01` 第 6 章一致：
   - `lsd` = 图案区相对亮度 Y 的标准差（0..1）
   - `hiRatio` = Y > 0.7 的像素占比
   - `sparkDensity` = 3×3 邻域中 `Y > 邻域均值 + 0.06` 的像素数 ÷ 图案区面积 × 1e6
   - `dE00` = 两图图案区均值色的 CIEDE2000
2. 在页面控制台（或 CDP）记录 GPU 能力，写进 `baseline.md`：
   ```js
   const gl = Badge.renderer.gl;
   const fmt = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.MEDIUM_FLOAT);
   ({ maxUniformVectors: gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_VECTORS),
      maxTextureUnits: gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS),
      mediumFloat: { rangeMin: fmt.rangeMin, rangeMax: fmt.rangeMax, precision: fmt.precision } })
   ```
3. 用「内置示例 + 默认光源 + 关闭底板」逐一切换 6 材质，各导出 2048 PNG，命名 `v1-<key>.png`，跑 `mat-stats.cjs` 得到基线表。
4. 测预览帧率：1024 画布，连续 120 帧 `requestAnimationFrame` 间隔，取 P50/P95，记录。
5. 测导出耗时：2048 导出 3 次取中位，记录。
6. 把上述数据写入 `baseline.md`（表格，字段：材质 / meanRGB / L\* / lsd / hiRatio / sparkDensity / 导出耗时）。

**验收**：

- [ ] `baseline.md` 五个表格全部有数字，无空单元。
- [ ] `mediumFloat.precision` 已记录（用于 02 分册 R1 的判定）。
- [ ] `node scripts/mat-stats.cjs .screenshots/mat/v1-*.png` 能一张不落地输出 6 行 + 15 组 `pair`。

**风险**：CDP 在受限沙箱下可能连不上（WebSocket 挂起）。对策：`mat-shots.mjs` 只做便捷封装；**指标计算一律走 `mat-stats.cjs`**，PNG 可由人工点击「导出图片」得到，因此基线测量不被浏览器自动化阻塞。

---

## P0-1 材质字段与 sanitize（MAT）

**目标**：`PRESETS` 从 11 字段扩到 20 字段，新增 6 个字段全部为 0（本卡**不产生任何可见变化**）；提供 `sanitize()` 与字段清单。

**根因**：`js/materials.js:9-58` 只有 11 个字段，没有承载环境反射/碎面/透底的参数位。

**改动文件**：

| 文件 | 改动 |
| --- | --- |
| `js/materials.js` | 六预设各 +6 字段（全 0）；新增 `FIELDS` 清单与 `sanitize()`；导出 |
| `js/main.js` | `applyParam('mat')` 分支在写 `state.mat` 前调用 `sanitize` |

**步骤**：

1. 在 `js/materials.js` 每个预设对象末尾追加：
   ```js
   envStrength: 0, facetScale: 0, facetTilt: 0, sparkle: 0, dispersion: 0, transmission: 0,
   ```
2. 新增字段清单与校验（与总册 3.3 约束表一致）：
   ```js
   /* 20 字段的顺序即文档顺序；测试按此逐项断言 */
   const FIELDS = ['baseColor','ambient','diffuse','specular','shininess','metallic','roughness',
     'ior','hologram','hueShiftSpeed','hologramStrength','envStrength','facetScale','facetTilt',
     'sparkle','dispersion','transmission','name','desc','key'];

   const RANGE = {
     ambient: [0, 1], diffuse: [0, 1], specular: [0, 1], metallic: [0, 1],
     hologramStrength: [0, 1], sparkle: [0, 1], transmission: [0, 1], facetTilt: [0, 1],
     shininess: [1, 200], roughness: [0.01, 1], ior: [1, 2.55],
     hueShiftSpeed: [0, 2], envStrength: [0, 2], dispersion: [0, 2], facetScale: [0, 255],
   };
   const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

   /* 纯函数：越界一律 clamp（不抛异常、不白屏）；facetScale 取整 */
   function sanitize(m) {
     const o = { ...m };
     if (!Array.isArray(o.baseColor) || o.baseColor.length !== 3) o.baseColor = [200, 200, 200];
     o.baseColor = o.baseColor.map(v => Math.round(clamp(Number(v) || 0, 0, 255)));
     for (const k of Object.keys(RANGE)) {
       const [a, b] = RANGE[k];
       const v = Number(o[k]);
       o[k] = Number.isFinite(v) ? clamp(v, a, b) : a;
     }
     o.facetScale = Math.round(o.facetScale);
     o.hologram = !!o.hologram;
     if (!o.name) o.name = o.key || '未命名';
     if (!o.desc) o.desc = '';
     return o;
   }
   ```
3. `js/main.js:1753` 改为：
   ```js
   case 'mat':
     state.mat = NS.materials.sanitize({ ...NS.materials.PRESETS[value], key: value });
     NS.ui.updateMat();
     break;
   ```
4. 快照恢复路径（`main.js:159`）同样套 `sanitize`。

**验收**：

- [ ] `Object.keys(PRESETS.gold)` 包含 `FIELDS` 全部 20 项。
- [ ] 六材质在改动前后导出的 PNG **逐像素相同**（新增字段全 0，未接任何着色器逻辑）。
- [ ] `sanitize({envStrength: 9})` 返回 `envStrength === 2`；`sanitize({facetScale: 12.6})` 返回 `13`；`sanitize({})` 不抛异常。

**风险**：给 `state.mat` 加了 `key` 之外的字段后，`ui.js:1224` 的快照对比只比对 `name`，不受影响（已核对）。

**并行**：与 P0-0 / P0-3 完全并行。

---

## P0-2 着色器契约：Mat / Uniform / 三构造点（SH）

**目标**：把 18 成员的 `Mat`、12 个新 uniform 与三处构造点接好，**输出与改动前逐像素相同**。

**根因**：`index.html:321-334` 的 `Mat` 只有 12 成员；`matRegion` 只解码 11 个字段；`shader.js` 无新 uniform。不先把契约做对，任何新效果都没有下发通路。

**改动文件**：

| 文件 | 改动 |
| --- | --- |
| `index.html` 片元 | `struct Mat` +6；`matShape`/`matBase`/`matRegion` 补实参；新增 12 个 uniform 声明 |
| `js/shader.js` | `createUniforms()` +12；`syncUniforms` 图案块与边框块各 +6 行 |

**步骤**：

1. `struct Mat` 末尾追加（顺序锁定）：
   ```glsl
   float envStrength; float sparkle; float dispersion; float transmission;
   float facetScale;  float facetTilt;
   ```
2. 新增 uniform 声明（图案 6 + 边框 6），名字与 `createUniforms` 必须逐字一致，按既有风格一行一个：
   ```glsl
   uniform float uEnvStr;
   uniform float uFacetScale;
   uniform float uFacetTilt;
   uniform float uSparkle;
   uniform float uDispersion;
   uniform float uTransmission;
   uniform float uBmEnvStr;
   uniform float uBmFacetScale;
   uniform float uBmFacetTilt;
   uniform float uBmSparkle;
   uniform float uBmDispersion;
   uniform float uBmTransmission;
   ```
3. `matShape()` / `matBase()` 补 6 个实参（图案取 `uEnvStr`…、边框取 `uBmEnvStr`…）。
4. **本卡不改 `matRegion` 的解码逻辑**：`Mat` 里新增的 6 个字段在 LUT 路径上暂时恒为 0（写死字面量 0.0），因此不依赖 stride 变更。读 5 texel 的解码属于 P0-3。
5. `js/shader.js` `createUniforms()` 追加：
   ```js
   uEnvStr: 0, uFacetScale: 0, uFacetTilt: 0, uSparkle: 0, uDispersion: 0, uTransmission: 0,
   uBmEnvStr: 0, uBmFacetScale: 0, uBmFacetTilt: 0, uBmSparkle: 0, uBmDispersion: 0, uBmTransmission: 0,
   ```
6. `syncUniforms` 图案块（`shader.js:142-153`）追加：
   ```js
   u.uEnvStr = M.envStrength || 0;
   u.uFacetScale = M.facetScale || 0;
   u.uFacetTilt = M.facetTilt || 0;
   u.uSparkle = M.sparkle || 0;
   u.uDispersion = M.dispersion || 0;
   u.uTransmission = M.transmission || 0;
   ```
7. 边框块（`shader.js:194-208`）追加同构 6 行（取 `BM.*` 写 `uBm*`）。

**验收**：

- [ ] `node test-shader-syntax.cjs` 退出码 0（会校验「片元声明 / `createUniforms` / 引用」三方一致）。
- [ ] `selfCheck()` 日志出现「着色器编译/链接成功」且 GPU 能力行仍打印。
- [ ] 六材质导出 PNG 与 P0-1 之后的结果**逐像素相同**（新 uniform 全 0）。
- [ ] `gl.getProgramParameter` 无新增告警；`MAX_FRAGMENT_UNIFORM_VECTORS` 未被超出（对照 `baseline.md`）。

**风险**：R2（uniform 预算）。若 `baseline.md` 记录的 `maxUniformVectors < 128`，本卡必须先与用户确认是否提前启用 P3 的「`uBm*` 并入 LUT」。

---

## P0-3 LUT stride 3 → 5（PIPE）

**目标**：LUT 每槽 12 → 20 字节，区域材质/文本层/单框预览能拿到新字段；**输出仍逐像素不变**（新字段全 0）。

**根因**：`index.html:366-368` 的 `matLutFetch(s,row)` 用 `s*3.0+row`；`regionize.js:399-409` 按 3 texel 打包 —— 不加宽，新参数永远到不了区域材质。

**改动文件**：

| 文件 | 改动 |
| --- | --- |
| `js/regionize.js` | `LUT_STRIDE = 5`；`regionLutPixels` 打包改 stride；导出 `LUT_STRIDE` |
| `index.html` 片元 | `matLutFetch` 乘数 3 → 5；`matRegion` 读 5 texel；更新 40-46 行 LUT 注释 |

**步骤**：

1. `js/regionize.js` 顶部常量区加 `const LUT_STRIDE = 5;`，并在 `NS.regionize` 导出里加 `LUT_STRIDE`。
2. 按 `03-lut-contract.md` 第 4 章的代码替换 `regionLutPixels` 的打包循环（`b = W*4 + (i+1)*LUT_STRIDE*4`）。
3. `index.html` 的 `matLutFetch` 改为 `s * 5.0 + row`，`matRegion` 读 `d`/`e` 两个 texel。
4. 更新 `index.html:40-46` 的 LUT 注释为 5 texel 布局（文档漂移是后续排查的主要障碍）。
5. 检查 `renderer.js:106` 与 `exporter.js:141` 的占位纹理仍为 `PIXI.Texture.WHITE`，且 `uRegionOn` 门控（`shader.js:239`）未被改坏。

**验收**：

- [ ] `node test-materials.cjs` 的 LUT 往返测试绿（误差按 `03` 第 8.1 节）。
- [ ] 六材质导出 PNG 与 P0-2 之后**逐像素相同**。
- [ ] 随机取一个区域，设材质为「铜」，切到「金」后区域颜色**跟随变化**（证明 LUT 重上传链路通）。
- [ ] 关闭底板、清空图案时无「整屏白」（R11 门控仍有效）。

**风险**：R3（打包/解码错位）。由「独立解码器」测试守门；打包与解码必须同一提交。

---

## P0-4 环境反射项 + 铜参数（SH + MAT）

**目标**：实现总册 5.1 的铜改善与 01 分册第 3 章的环境反射模型。这是**第一个产生可见变化**的任务。

**根因**：`shade()` 无环境反射项；铜 `baseColor` 最暗（L\*21 vs 金 43）、`specular` 最低（0.35）、`shininess` 最小（24）→ 见 01 第 0 节第 5 条。

**改动文件**：

| 文件 | 改动 |
| --- | --- |
| `index.html` 片元 | 新增 `const ENV_*` 与 `envLobe()`；`shade()` 的 `return col;` 前插入追加块 |
| `js/materials.js` | 铜 11 个字段改为 01 第 4 章的值，`envStrength: 0.45` |

**步骤**：

1. 在 `hsv2rgb` 之后、`struct Mat` 之前插入 `ENV_*` 常量与 `envLobe()`（代码见 `01-material-model.md` 3.1）。
2. 在 `shade()` 中 `return col;` **之前**插入追加块（`01` 3.2）。**不得**改动任何既有行。
3. 铜参数改为：`baseColor [226,146,76]`、`ambient 0.30`、`diffuse 0.45`、`specular 0.65`、`shininess 36`、`metallic 0.95`、`roughness 0.26`、`envStrength 0.45`。
4. 其余五材质 `envStrength` 保持 0（本卡只开铜）。

**验收**：

- [ ] `node test-shader-syntax.cjs` 绿。
- [ ] 铜：图案区平坦区均值 L\* **≥ 34**（基线 21）；与黄金 ΔE00 **≥ 10**。
- [ ] 黄金 / 白银 / 全息：`mat-regression.mjs` 报 **maxAbsDiff ≤ 1**。
- [ ] 拖动光源圆盘，铜的反射亮带随之移动（证明 `envLobe` 用了 `uLightDir`）。

**风险**：R1（mediump 下 `pow` 行为）。若铜的反射带忽明忽暗，先把 `envLobe` 的 `shin` 上限从 60 降到 40 再做判断。

---

## P0-5 测试三件套（QA）

**目标**：把总册第 6 章的测试矩阵变成可执行脚本。

**改动文件**：

| 文件 | 内容 |
| --- | --- |
| `test-materials.cjs`（新建） | 字段齐全/范围/`KEYS` 冻结/旧 11 字段值冻结/LUT 往返/已验收材质新字段为 0/`LUT_STRIDE` 与 shader 源码一致 |
| `scripts/mat-stats.cjs`（P0-0 产物） | 指标计算（纯 Node） |
| `scripts/mat-regression.mjs`（新建） | `git worktree add .tmp/baseline HEAD` → 两版本各导出一次 → 逐像素比 |

**步骤**：

1. 按 `test-palettes.cjs` 的写法（`global.window = { Badge: {} }` + `eval`）加载 `materials.js` 与 `regionize.js`。
2. 冻结断言：把 v1.0 的 11 个旧字段值写死在测试里（黄金/白银/全息 逐字节比对），任何改动立刻失败。
3. 冻结断言：黄金/白银/全息 的 6 个新字段必须 `=== 0`。
4. LUT 往返：调 `regionLutPixels(null)`，用 `03` 第 8.1 节的独立解码器逐字段比对。
5. 正则断言：读 `index.html` 源码，断言 `matLutFetch` 内出现 `s * ${NS.regionize.LUT_STRIDE}.0`。
6. `mat-regression.mjs`：
   ```bash
   git worktree add .tmp/baseline HEAD
   # 用 CDP 或人工导出两版 PNG 到 .screenshots/reg/{old,new}/
   node scripts/mat-stats.cjs --diff .screenshots/reg/old .screenshots/reg/new
   git worktree remove .tmp/baseline --force
   ```
   逐像素比较用 `pngjs`，输出 `maxAbsDiff` 与超阈值的像素 bounding box（用于定位差异区域）。

**验收**：

- [ ] `node test-materials.cjs` 退出码 0，且**故意**把 `gold.envStrength` 改成 0.1 时能失败（自检测试有效性）。
- [ ] `node test-shader-syntax.cjs` 退出码 0。
- [ ] `mat-regression.mjs` 对黄金/白银/全息输出 `maxAbsDiff ≤ 1`。

**风险**：`git worktree` 在中文路径下可用性（本仓库路径含中文）。若失败，改用 `git archive HEAD | tar -x -C .tmp/baseline` 的等价做法。

---

## P0 退出标准（逐条可验）

- [ ] `baseline.md` 完整，无空单元。
- [ ] `test-materials.cjs` / `test-shader-syntax.cjs` 全绿。
- [ ] 六材质在 P0-1/P0-2/P0-3 三个阶段各自「逐像素不变」。
- [ ] 铜：平坦区 L\* ≥ 34，与金 ΔE00 ≥ 10。
- [ ] 黄金/白银/全息：`maxAbsDiff ≤ 1`。
- [ ] `MAX_FRAGMENT_UNIFORM_VECTORS` 有 ≥ 20 的余量（12 个新 uniform + 后续 6 个的缓冲）。
- [ ] `help.js` 材质文案已同步（至少把"铜/铂金/钻石"的描述改到与新行为一致）。
