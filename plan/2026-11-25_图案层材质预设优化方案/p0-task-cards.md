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
P0-6 材质优先开关(UI) ── 全独立，可与 P0-1 同时开工（只碰 1 处片元 + 接线）
```

P0-2 与 P0-3 都**不产生任何可见变化**（新字段全 0），因此可以先各自独立验证「六材质逐像素不变」，再进 P0-4。
P0-6 的默认态（关闭）同样零可见变化，因此它的「OFF 逐像素相同」验收可与 P0-2/P0-3 用同一份基线图。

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
3. 铜参数改为：`baseColor [214,132,64]`、`ambient 0.36`、`diffuse 0.45`、`specular 0.65`、`shininess 36`、`metallic 0.95`、`roughness 0.26`、`envStrength 0.45`（最终值见 01 第 4 章，用户定稿）。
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

## P0-6 「材质优先」开关（UI + uniform）

**目标**：在「源文件」卡加一个默认关闭的复选框，开启后导入图案的填充色不再覆盖材质基色（G7 / M8）。

**根因**：`index.html:633-637` 对 `chroma > 0.05` 的像素执行 `mt.baseColor = mix(mt.baseColor, c, step(0.05,chroma)*albedo.a)`，彩色素材会把材质基色整体替换 → 铜/铂金/钻石在彩色素材上完全消失。

**改动文件**：

| 文件 | 改动 |
| --- | --- |
| `index.html`「源文件」卡（723-735） | 插入复选框与逐字 tooltip |
| `index.html` 片元 | `uniform float uMatPriority;` + 权重乘 `(1.0 - uMatPriority)`（唯一一处） |
| `js/shader.js` | `createUniforms` 加 `uMatPriority: 0`；`syncUniforms` 加一行 |
| `js/main.js` | 初始 state 加 `matPriority: false`；`applyParam` 加 case |
| `js/ui.js` | `bind()` 里挂 `change`；状态同步函数里回写 `checked` |
| `js/help.js` | `source` 条目（11-17 行）补文案 |
| `scripts/ui-smoke.mjs` | 新增一项断言 |

**步骤**：

1. `index.html` 在 `<div class="file-info" id="file-info">` 之后插入：
   ```html
   <label class="check-row" title="开启后材质基色优先，图案填充色不再覆盖材质">
     <input type="checkbox" id="chk-mat-priority"> 材质优先
   </label>
   ```
   > `title` 必须**逐字**等于用户给定文案；`check-row` 是既有样式类（`chk-line-art` 用的是同一个）。
2. `js/main.js` 初始 state（`main.js:14` 的 `mat` 附近）加 `matPriority: false,`。
3. `js/main.js` `applyParam` 增加分支（**不要**放进 `BASE_GEOM_KEYMAP`，否则会触发一次无意义的底座重建）：
   ```js
   case 'matPriority':
     state.matPriority = !!value;
     break;
   ```
4. `js/shader.js` `createUniforms()` 加 `uMatPriority: 0,`；`syncUniforms`（图案材质同步块末尾）加：
   ```js
   u.uMatPriority = st.matPriority ? 1 : 0;
   ```
5. `index.html` 片元：材质 uniform 区加 `uniform float uMatPriority;`，并把图案 Pass 的覆盖权重改为：
   ```glsl
   float w = step(0.05, chroma) * albedo.a * (1.0 - uMatPriority);
   mt.baseColor = mix(mt.baseColor, c, w);
   ```
   `matShapeShade()`（`index.html:348-357`）全仓无调用点，**不改逻辑**，只在上方加一行注释：`/* 注意：本函数当前无调用点；若启用需同步 uMatPriority */`。
6. `js/ui.js` `bind()` 里（与 `chk-base` 同批，约 1743 行）：
   ```js
   $('chk-mat-priority').addEventListener('change', e => handlers.onParam('matPriority', e.target.checked));
   ```
7. `js/ui.js` 状态同步（约 1514 行 `updateTransforms(); updateMat(); updateTexVisibility(); updateFill();` 那一批之后）：
   ```js
   $('chk-mat-priority').checked = !!state.matPriority;
   ```
8. `js/help.js` `source` 条目：
   - `params`：增加「材质优先（默认关闭）」
   - `mis`：增加「关闭时彩色填充会覆盖材质基色（保留插画原色）；开启后材质基色优先，图案填充色不再覆盖材质。该开关只影响导入图案的填充色，不影响区域填色、区域覆盖色、文本层颜色与底座边框材质。」
9. `scripts/ui-smoke.mjs` 增加断言：
   ```js
   const tip = await c.evalJs(`document.getElementById('chk-mat-priority')?.title || ''`);
   ok('材质优先开关存在且 tooltip 逐字正确',
      tip === '开启后材质基色优先，图案填充色不再覆盖材质', tip);
   ```

**验收**（对应 `01-material-model.md` 7.7 的 P1~P6）：

- [ ] P1 开关关闭：六材质导出 PNG 与未加开关前**逐像素相同**（`maxAbsDiff = 0`）。
- [ ] P2 开关开启：导入 ≥2 色 SVG + 铜材质，图案区均值色与关闭态 **ΔE00 ≥ 15**。
- [ ] P3 边界正确：开启后区域覆盖色仍优先、区域填色仍是平涂、文本层颜色不变。
- [ ] P4 内置示例（纯黑线稿）ON/OFF **逐像素相同**。
- [ ] P5 开启/关闭的 2048 导出耗时差 **≤ 2%**。
- [ ] P6 `ui-smoke.mjs` 新增断言 PASS，且 `title` 逐字匹配。

**风险**：用户可能以为开关会让「所有颜色」消失。缓解：help 文案写明边界（第 8 步），且 tooltip 用的是「图案填充色」而非「颜色」措辞。

**并行**：与 P0-1 ~ P0-5 完全独立（只碰一处片元 + UI 接线），可与 P0-1 同时开工。

---

## P0 退出标准（逐条可验）

- [x] `baseline.md` 建立：离线模型值已采集；真机值待回填（见该文件 §2/§3）。
- [x] `test-materials.cjs` / `test-shader-syntax.cjs` 全绿。
- [ ] 六材质在 P0-1/P0-2/P0-3 三个阶段各自「逐像素不变」——**需浏览器导出，沙箱内未验证**。
- [x] 铜：平坦区 L\* ≥ 34，与金 ΔE00 ≥ 10（实测 34.4 / 15.7）。
- [ ] 黄金/白银/全息：`maxAbsDiff ≤ 1`——**需两版各导出一次，沙箱内未验证**。
- [ ] `MAX_FRAGMENT_UNIFORM_VECTORS` 余量 ≥ 20（13 个新 uniform）——**待真机采集**。
- [x] `help.js` 文案已同步：材质描述 + `source` 条目的「材质优先」。
- [x] 「材质优先」开关：tooltip 逐字、默认关闭、接线 6 处齐全（`test-mat-priority.cjs` 19 项全过）；ON 态 ΔE00 ≥ 15 与边界行为需真机目视。

---

## 实施状态（2026-11-25，第一轮）

| 任务 | 状态 | 证据 |
| --- | --- | --- |
| P0-1 材质字段与 sanitize | ✅ 完成 | `test-materials.cjs` 354 项全过；`sanitize` 越界 clamp 由该测试覆盖 |
| P0-2 着色器契约（Mat/Uniform/三构造点） | ✅ 完成 | `test-shader-syntax.cjs` 17 项全过（含三方 uniform 一致、uniform 向量 < 200） |
| P0-3 LUT stride 3→5 | ✅ 完成 | `test-materials.cjs` 的独立解码器往返 96 项全过；槽 0 未被写入 |
| P0-4 环境反射 + 铜 | ✅ 完成 | `test-material-calib.cjs`：A1 34.4 / A2 15.7 / A6 0.057 |
| P0-6 材质优先开关 | ✅ 完成 | `test-mat-priority.cjs` 19 项全过（markup/片元/shader/main/ui/help 六处） |
| P0-5 测试三件套 | 🟡 部分 | `test-materials.cjs`、`test-material-calib.cjs`、`test-mat-priority.cjs`、`scripts/mat-stats.cjs`、`scripts/shader-compile-check.cjs` 已就位；`scripts/mat-regression.mjs`（M4 像素回归）与 `scripts/mat-shots.mjs`（CDP 批量导出）待浏览器可用时补 |
| P0-0 基线 | 🟡 部分 | 离线模型值已入库；真机 GPU 能力/帧率/导出耗时需按 `baseline.md` §3 回填 |

**阻塞项**：本次执行环境无法启动浏览器（Edge 的 mojo / 临时目录被沙箱拒绝），
因此「真机 GLSL 编译」「M4 像素回归」「M5/M7 性能」三项无法自证。
补齐方式与命令见 `baseline.md` §3；GLSL 编译一条命令即可确认（`scripts/shader-compile-check.cjs`），
若 `COMPILE_FAIL`，页面「渲染自检」面板会同时给出编译日志。
