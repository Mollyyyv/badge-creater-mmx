# 04 · 分册：性能预算、度量与其他优化

> 展开 `00-master.md` §5「P1-3 / P1-4 / P1-7」与 §7 预算表。**只做设计**；代码片段为契约/伪代码。
> 版本：v1.0 · 2026-12-07

---

## 0. 分册边界

| 做 | 不做 |
|---|---|
| 建立可复现的性能基准与数字门槛 | 改 SDF 生成算法（EDT） |
| 消除可证明冗余的计算（等价重排） | 改片元结构（采样点数量） |
| 建立 HUD 与计数器，让回退可见 | 引入 Web Worker 做重算法（列 P3） |
| 给出「改后如何验证没变差」的判据 | 换渲染后端 / 上 WebGL2 作为默认 |

---

## 1. 基线采集（P0-0，必须先做）

### 1.1 场景定义（`?perf=1&scenario=<name>`）

| 场景 | 构造 | 动作 | 判定目标 |
|---|---|---|---|
| `idle` | 内置示例，无文本，无交互 | 10 秒静止 | O1：帧数 ≤ 10 |
| `pattern-only` | 内置示例，无文本 | 拖「材质·高光」3 秒 | 基准对照 |
| `text-pattern` | 内置示例 + 1 文本层（3 框：直排/上弧线/整圈环字） | ① 拖文本框 3 秒 ② 拖「字距」3 秒 | S1 / S3 |
| `hover-fill` | 同上 + 进入「填色」页签 | 鼠标划 120 次 | S4 |
| `many-text` | 8 文本层 × 2 框 | 拖最后一层 2 秒 | 压力上限 |
| `many-pattern` | 4 个图案叠加 | 拖「图案·3」2 秒 | 图案数放大项 |

### 1.2 计数点（源码插桩位置，**只读，不改变行为**）

| 计数器 | 插桩点（基线行号） | 含义 |
|---|---|---|
| `syncCalls` | `js/main.js:710` 函数入口 | `sync()` 调用次数 |
| `syncMs` | 同上，首尾差值累计 | 同步成本 |
| `thumbBuilt` | `js/layer-thumb.js:172`（`frameDataUrl` 返回真实 url 处） | 实际生成 |
| `thumbHit` | `js/layer-stack.js:188`（缓存命中分支） | 命中 |
| `glExtract` | `js/renderer.js:904`（`extract.canvas` 前） | GPU→CPU 读回 |
| `glRenderExtra` | `js/renderer.js:897`（`finally` 里那次 render） | 额外渲染 |
| `bakeFull` | `js/main.js:1050`（`refreshBox(l,b,true)`） | 全量重烘 |
| `atlasBuild` | `js/main.js:1066`（`rebuildAtlas` 入口） | 重合成 |
| `domListRebuild` | `js/layer-stack.js:595`（`list.innerHTML=''`） | 整表重建 |
| `hoverPick` | `js/main.js:4428` | hover 拾取次数 |
| `uniformWrites` | `js/shader.js:177` 内实际赋值次数 | uniform 写入 |

### 1.3 采集脚本契约

```bash
node scripts/perf-baseline.mjs --scenario text-pattern --runs 3 --out .perf/baseline.json
node scripts/perf-baseline.mjs --compare .perf/baseline.json   # 打印 PASS/FAIL 与差值
```

- 用 `scripts/cdp-client.mjs`（已有）启动无头 Edge → 打开 `index.html?perf=1&scenario=…`
- 通过 `Runtime.evaluate` 调 `Badge.perf.runScenario('text-pattern')`，脚本内部用 `performance.now()` 模拟固定节奏的输入（`pointermove` 合成事件）
- 输出：`{p50,p95,p99,max,frames,counters}` 的 JSON；`--compare` 对照总册 §7 预算输出表格。

---

## 2. 预算表（最终口径）

| 指标 | 场景 | P50 | P95 | 失败阈值 | 测量点 |
|---|---|---|---|---|---|
| 帧时间 | `text-pattern` ① 拖框 | ≤ 14ms | ≤ 22ms | > 26.4ms（1.2×） | rAF 相邻时间戳 |
| 帧时间 | `text-pattern` ② 拖字距 | ≤ 20ms | ≤ 33ms | > 39.6ms | 同上 |
| 帧时间 | `many-text` 拖最末层 | ≤ 20ms | ≤ 33ms | > 39.6ms | 同上 |
| 帧时间 | `pattern-only` | ≤ 12ms | ≤ 18ms | > 21.6ms | 同上 |
| `syncMs` | 任意 | ≤ 1.5ms | ≤ 4ms | > 8ms | `sync` 首尾 |
| `thumbBuilt` | 全部拖拽场景 | 0 | 0 | > 0 | 计数器 |
| `glExtract` | 全部拖拽场景 | 0 | 0 | > 0 | 计数器 |
| `bakeFull` | `text-pattern` ② | ≤ 0.5/帧 | ≤ 1/帧 | > 2/帧 | 计数器 / 帧数 |
| `atlasBuild` | `text-pattern` ② | ≤ 0.5/帧 | ≤ 1/帧 | > 2/帧 | 同上 |
| `domListRebuild` | 全部拖拽场景 | 0 | 0 | > 0 | 计数器 |
| `hoverPick` | `hover-fill` | ≤ 120 | ≤ 125 | > 130 | 计数器 |
| 静止帧数 | `idle`（10s） | ≤ 5 | ≤ 10 | > 30 | 帧计数 |
| 「!」click×20 总耗时 | 任意 | ≤ 400ms | ≤ 600ms | > 1000ms | 合成事件计时 |
| 导出等价 SSIM | — | — | ≥ 0.98 | < 0.97 | `scripts/export-wysiwyg.mjs` |
| 像素回归 SSIM | — | — | ≥ 0.995 | < 0.99 | `scripts/text-light-regression.ps1` |

> 单位约定：时间一律 ms；SSIM 无量纲 0–1；计数为整数次数。全文档只用这一套。

---

## 3. 优化项逐条设计

### O1 · 空闲跳帧（P2）

**现状**：`js/renderer.js:394-395` `app.ticker.add(tick)` 恒 60fps；`tick()`（439-478）每帧 `computeView()` + `frameTargets()`（528-534，每次新建数组）。

**目标**：无下列任一条件时，**不渲染**：

```
需要渲染 = dirty(uniform|overlay|…)
        || timeNeedsProvider()          // 全息幻彩 / 光照动画
        || dragging || animPlaying
        || cameraAnimating
        || forceRender（导出、自检）
```

**契约**：

```js
NS.renderer.setIdlePolicy({ enabled: true, idleProbeMs: 200 });   // 启用空闲检测
NS.renderer.invalidateRender();                                    // 任何需要重绘的写路径调用
```

| 步骤 | 做什么 | 要点 | 失败/降级 |
|---|---|---|---|
| 1 | 维护 `renderDirty` 标志 | 所有原本依赖"下一帧自动生效"的写路径（uniform、sprite 显隐、纹理替换）都要 `invalidateRender()` | 漏调 → 画面不更新；用 `tick()` 计时（>1s 未渲染且 `dirty` 为真）自动补一帧并 warn |
| 2 | `tick()` 首行判断 | 不满足则 `return`（不渲染、不写 uniform） | — |
| 3 | 相机回调保活 | `notifyCameraChange` 已节流，改为由 `invalidateRender` 触发 | — |
| 4 | 恢复时立即画一帧 | `setTimeout(0)` 补一帧，避免可见延迟 | — |

**风险**：R7（全息静止不动）。→ Q1 的默认处理：`timeNeedsProvider()` 为真时豁免。

**验收**：`idle` 场景 10 秒帧数 ≤ 10；`text-pattern` 帧时间不变差。

---

### O2 · 脚本加载（P2，默认暂不启用）

**现状**：`index.html:1660-1709` 共 **48** 个 `<script src>`（含 vendor），总计 **约 971KB**（`js/*`）+ 446KB（pixi），全部阻塞解析。

**方案**（按风险从低到高）：

| 子项 | 内容 | 预期 | 风险 |
|---|---|---|---|
| O2-a | 48 个 `<script>` 加 `defer` | 解析不阻塞；执行仍按文档顺序 | 低（顺序不变） |
| O2-b | 把 `albedo.js`、`sample-svg.js`、`palettes.js`、`colorize.js`、`materials-library.js` 合并为 1 个 `js/bundle-aux.js`（构建期脚本 `scripts/bundle-aux.cjs`，产物入库） | 请求数 −4 | 中（需保持 IIFE 顺序） |
| O2-c | `ai.js`/`materials-library.js` 改为首次使用时动态 `<script>`（懒加载） | 首屏 −35KB | 中（启动自检需标记 optional） |

**【决策】** 本方案只落地 **O2-a**，O2-b/c 列入 Q5 待确认。原因：`test-boot-smoke.cjs` 依赖「按 index.html 顺序执行」，顺序改动会同时改测试语义，收益（本地 file:// 场景）不如风险大。

---

### O3 · 布局/绘制隔离（P2）

**现状**：`css/style.css` 无 `contain`、无 `content-visibility`。

**目标**：

```css
.layer-card { contain: layout paint; }        /* 卡片尺寸由内容决定，layout 隔离安全 */
#layer-list { contain: layout style; }
.text-float-panel:not(.dragging) { contain: layout paint; }
.text-float-panel.dragging { will-change: transform; }
@media (prefers-reduced-motion: reduce) { .help-pop, .lpf { animation: none !important; } }
```

**要点**：`will-change` 只在实际拖动期间加（`.dragging`），常驻会让图层一直留在合成层，反而吃显存。

**验收**：`domListRebuild` 发生时 `Performance.paint` 无整页 layout（DevTools → Rendering → Paint flashing 人工核对）+ `check_design`（若走设计台）无溢出。

---

### O4 · 缩略图提取复用（P1，与 01 分册 4.4 同一件事）

**现状**：`js/renderer.js:902-918` `extractToCanvas()` 每次调用都 `app.renderer.extract.canvas(layerRoot)`。

**目标**：
1. 同一 flush 内多次需要缩略图 → 复用 `renderer.lastFrameCanvas()`（帧末快照，一次/帧）；
2. 必须走 `isolateLayer` 的情况（快照不可用）→ 复用同一帧内的提取结果（缓存 key = 帧序号 + isolate kind 集合），保证 isolate 语义一致。

**契约**：

```js
// renderer.js
let frameSeq = 0, snapshot = null;
function tick() { … ; frameSeq++; snapshot = copyCanvas(app.view, frameSeq); }
function lastFrameCanvas() { return snapshot && snapshot.valid ? snapshot.canvas : null; }
function beginIsolate() { snapshot = null; }   // 隔离期间作废快照
```

**验收**：`test-thumb-drag-freeze.cjs` + `glExtract` 计数（`many-text` 场景 ≤ 1/帧）。

---

### O5 · 图集分辨率自适应降档（P2）

**现状**：`js/main.js:902-947`（`currentViewDensity/currentAtlasRes/ensureAtlasRes/scheduleAtlasResCheck`）只在缩放跨档时**升**；`js/main.js:2021` 附近有 `TEXT_ATLAS_FALLBACK`。

**目标**：静止 3 秒后，若当前档位比"需要的密度"高一档，降回目标档（避免 4K 屏 + 高缩放下长期跑 2048²/4096²）。

| 步骤 | 做什么 | 要点 | 失败/降级 |
|---|---|---|---|
| 1 | 计算 `need = ceil(视口宽 × DPR × 视口内最大缩放)` | 与 `currentViewDensity` 同式 | — |
| 2 | `need` 档位 < 当前档，且静置 ≥ 3s | 延后到 `requestIdleCallback` 执行 | 不降档也不会错，只是多耗内存 |
| 3 | 降档 = `state.textAtlasRes = 目标档` → 全框重烘（粗→细或细→粗任一方向都需重烘） | 用 `scheduler.mark(REBAKE)` 排队 | 重烘失败保留旧档 |

**验收**：`test-text-atlas.cjs` 追加「降档」用例；`many-text` 场景静止后 `atlasBuild` 不再增长。

---

### O6 · 区域计算 Worker 化（P3）

**现状**：`js/regionize.js`（22KB）、`js/colorize.js`（25KB）、`js/region-fill.js`（9KB）在主线程做连通域与自动配色。

**目标**：把 `regionize` 的洪水填充与 `colorize` 的配色分配搬到 `js/workers/region-worker.js`（TypedArray 结构化克隆，`transfer` 转移 buffer 避免拷贝）。

| 步骤 | 做什么 | 要点 | 失败/降级 |
|---|---|---|---|
| 1 | 主线程打包输入（`Uint8ClampedArray` 掩码 + 尺寸 + 参数） | 用 `postMessage(buf, [buf.buffer])` 转移 | `Worker` 不可用（`file://` 下 `new Worker` 可能失败）→ 同步回退主线程 |
| 2 | Worker 返回 `regionGraph` + 配色表 | 版本号防乱序（同 `sdfJob` 的 token 模式） | 出错 → toast + 保留旧 regionGraph |
| 3 | 自动配色改为可取消 | 用户换方案时 `worker.terminate()` 或发 cancel | — |

**验收**：导入 40 万像素以上图案时 UI 无 ≥50ms 长任务（`PerformanceObserver('longtask')`）；结果与主线程版本**逐字节相等**（`test-auto-color.cjs` 对拍）。

---

### O7 · WebGL2 渐进增强（P3，默认关闭）

**现状**：`js/renderer.js:1149` 已能探测 `webgl2: !!…`，但 `PIXI.settings.PREFER_ENV = PIXI.ENV.WEBGL`（README「技术约束实现」明确 WebGL1 为基线）。

**决策**：**维持 WebGL1 为基线**；仅把探测结果写进 `diagnose().caps`，并在 HUD 显示。**不做**片元 WebGL2 分支（会让 `test-glsl-*` 三套测试翻倍）。

---

### O8 · 缩略图编码与懒生成（P2）

| 子项 | 内容 | 收益 |
|---|---|---|
| O8-a | `toDataURL('image/webp', 0.9)`，特性检测失败回落 png | 编码 −40%，data URL 长度 −30% |
| O8-b | 只对「在侧栏可见区域内的卡片」生成（`IntersectionObserver`） | 长列表滚动时 −60% 生成量 |
| O8-c | 文本层缩略图 `tintCache` 按 `size` 分桶复用 canvas | 减少 `createElement('canvas')` |

**验收**：`many-text` 下 `thumbBuilt` 在滚动时 = 可见卡片数。

---

### O9 · uniform 写入再压缩（P2，小收益但零风险）

**现状**：`js/renderer.js:456-470` 已做"值没变就不写"；但 `frameTargets()` 每帧 `new Array` + `indexOf` 去重（O(N²) 但不痛）。`js/shader.js:177 syncUniforms` 在**每次 `sync()`** 全量写一遍所有图案 slot 的材质/纹理 uniform（不改值也写）。

**目标**：`syncUniforms` 内部对「原始值（number/vec）已相同」的字段跳过赋值，仅对纹理/结构变更强制写。缓存 key 与 `materialLut` 签名同源。

**验收**：`uniformWrites` 在 `pattern-only` 场景连续拖同一滑块时 ≤ 首帧写入数 × 1.2。

---

## 4. 片元等价重排（P1-3）细节

> **不允许改变输出**。下面是"改算几次"，不是"改算什么"。

### 4.1 `heightAt` 五次调用 → 一次基准 + 四次差分

**现状**（`index.html:696-701`）：

```glsl
vec3 N = normalize(vec3(
  -(heightAt(puv + ex) - heightAt(puv - ex)),
  -(heightAt(puv + ey) - heightAt(puv - ey)),
  uEps * 2.0 / uDepthScale));
```

`heightAt`（278-295）内部：`texture2D(uSdfTex)` + `texHeight()`（内含 N 次 `texture2D`）+ 可选 `regionIdAt`（`texture2D(uIdTex)`）+ `regionHeight`（`texture2D(uRegionLut)`）。

**重排**：

```glsl
/* 抽出不依赖 UV 的公共项（uChamferWidth/uReliefHeight/uReliefSoft/uSlopeCap/uBaseHeight 都是 uniform） */
/* 差分只需"会随 UV 变的三个采样"：SDF、纹路、区域高度 —— 与改前逐项相减相同 */
float h0  = heightAt(puv);
float hx1 = heightAt(puv + ex), hx0 = heightAt(puv - ex);
float hy1 = heightAt(puv + ey), hy0 = heightAt(puv - ey);
```
→ **本项本身不改采样次数**（仍是 5 次）。真正的节省在下面 4.2/4.3：

### 4.2 纹路 `texHeight` 的早期返回

**要求**：`texHeight(uv, m)` 开头 `if (uTexType < 0.5) return 0.0;`（类型=无 时不算 sin/拉丝）。若现状已如此，本条记为「已满足」并在测试中锁死（防止回归）。

### 4.3 区域分支合并采样

**现状**：
- `index.html:691` `rid = regionIdAt(puv)` → `texture2D(uIdTex, …)`
- `index.html:693` `idA = texture2D(uIdTex, …).a`（**同一 UV 第二次采样**）
- `index.html:708` `slot = floor(texture2D(uIdTex, …).b …)`（**第三次**）
- `index.html:713` `texture2D(uRegionColorTex, …)`

**重排**：合并为一次 `vec4 idTexel = texture2D(uIdTex, ruv);` 再取 `.r/.g/.b/.a`。

```glsl
vec2 ruv = puv * uRegionUvScale + uRegionUvOffset;
vec4 idTexel = (uRegionOn > 0.5) ? texture2D(uIdTex, ruv) : vec4(0.0);
float rid  = floor(idTexel.r * 255.0 + 0.5) + floor(idTexel.g * 255.0 + 0.5) * 256.0;
float idA  = idTexel.a;
float slot = floor(idTexel.b * 255.0 + 0.5);
```

- 节约：**2 次纹理采样**（图案 Pass 内）。
- 等价性：三次采样 UV 完全相同且 `uIdTex` 是 `NEAREST`（README/注释已声明），线性滤波时逐位相等。

### 4.4 `sharedClipDist` 与 `uAlbedo` 的短路

**现状**：`index.html:664` `sharedClipDist(badgeUv)` 在 `uBaseClip<0.5 || uClipMode>1.5` 时返回 1.0（已短路，**不改**）。

### 4.5 采样次数预算（改前 → 改后）

| Pass | 改前最坏采样 | 改后最坏采样 | 说明 |
|---|---|---|---|
| 图案（区域开启、底座开启） | SDF 5 + 底座 5 + id 3 + color 1 + albedo 1 + paint 1 + LUT 3 ≈ **19** | ≈ **17** | 4.3 省 2 |
| 图案（无区域） | SDF 5 + 底座 5 + albedo 1 + paint 1 ≈ 12 | 同（LUT 换绑见 O-LUT） | 见下 |
| 文本 | `uTextTex` 1 + color 1 + matId 1 + LUT 1 + shadow 1–4 | 同 | 不改 |

### 4.6 LUT 换绑（P1-4）

- **不改片元**；`js/shader.js` 在 `uRegionOn=0 && uColorizeOn=0` 时把三处 LUT 读取的目标纹理换绑为 `NS.materials.inheritOnlyLut(matKey)`（256×2，全部槽 = 当前材质）。
- 采样数不变，但**三处采样同纹理同 cacheline**，在移动 GPU / SwiftShader 上有可测收益。
- 生成成本：切材质时重建 1 张 256×2（2048 字节），可忽略。

**验收**：`test-material-lut.cjs` + `test-flat-material.cjs` + 像素回归。

---

## 5. HUD 设计（`js/perf-hud.js`）

```
┌ 性能 ────────────────────────────────┐
│ FPS 58  frame P50 15.2 / P95 21.8 ms │
│ uniform 0.4  overlay 0.6  panel 1.1  │
│ thumb 0.0  rebake 6.3   (budget 12)  │
│ thumb 0/12hit  bake 1  atlas 1        │
│ extract 0  domRebuild 0  uniforms 412│
│ [黄] REBAKE 窗口 66ms（连续超预算 3） │
└──────────────────────────────────────┘
```

| 约束 | 值 |
|---|---|
| 显示条件 | `location.search` 含 `perf=1` |
| 位置 | 右上角，`position:fixed`，`pointer-events:none`，`z-index: 9999` |
| 刷新 | 250ms 节流（不要每帧写 DOM） |
| 关闭 | 小键盘 `0` 或点右上角 ×（带 `pointer-events:auto`） |
| 导出/截图 | 导出前自动隐藏（避免进图） |

---

## 6. 回滚策略

| 优化 | 回滚开关 | 回滚成本 |
|---|---|---|
| 帧调度 | `NS.scheduler.disabled = true`（`sync()` 走 `flushNow`） | 0（一行） |
| 空闲跳帧 | `NS.renderer.setIdlePolicy({enabled:false})` | 0 |
| 缩略图快照 | `NS.layerThumb.useSnapshot = false` | 0 |
| 片元重排 4.3 | 不可运行时回滚（源码改动）→ **单独一个提交**，可直接 `git revert` | 1 提交 |
| LUT 换绑 | `NS.shader.useInheritOnlyLut = false` | 0 |
| HUD | 不加 `?perf=1` 即不显示 | 0 |

**原则**：运行时开关默认全部 `true`（即优化生效），但每个开关都必须存在并可在控制台关闭——用于线上快速止血。

---

## 7. 验收清单（本分册）

| # | 断言 | 测试/脚本 |
|---|---|---|
| 1 | §2 预算表全部 PASS | `scripts/perf-baseline.mjs --compare` |
| 2 | 静止 10s 帧 ≤ 10 | 同上 `idle` |
| 3 | 拖拽期 `thumbBuilt/glExtract/domListRebuild` = 0 | 同上 |
| 4 | uniform 写入收敛（O9） | `test-uniform-write.cjs`（新增） |
| 5 | 片元采样数下降且像素等价 | `test-glsl-semantics.cjs` + 像素回归 SSIM ≥ 0.995 |
| 6 | atlas 降档（O5） | `test-text-atlas.cjs` 追加 |
| 7 | 缩略图编码回落（O8-a） | `test-layer-thumb.cjs` 追加 |
| 8 | 每个回滚开关可用 | `test-perf-switches.cjs`（新增） |

## 8. 待确认（本分册）

| # | 项 | 默认 |
|---|---|---|
| Q7 | 粗档烘焙 512 vs 768 | 512 |
| Q8 | O5 降档静置时间 3s | 3s |
| Q9 | O2-b/c 合并打包是否接受产物入库 | 暂不做 |
| Q10 | HUD 是否要给最终用户看（非 `?perf=1`） | 不给 |

## 9. 变更记录

| 版本 | 日期 | 变更 |
|---|---|---|
| v1.0 | 2026-12-07 | 首版：基线采集、预算表、O1–O9、片元等价重排、HUD、回滚 |
