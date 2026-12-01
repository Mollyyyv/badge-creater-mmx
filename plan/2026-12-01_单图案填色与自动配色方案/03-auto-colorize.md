# 03 · 自动配色算法与一键填色（auto-colorize）

> 文档状态：v1.0（可评审）
> 定位：承接总册 D7/D8/D11/D12 与第 5 章 5.1、5.8、5.9 的可实现投影
> 范围：**纯函数算法规格**（输入/输出/公式/确定性/预算）+ 数据契约 + 接线 + 派生值矩阵 + 验收；不定义面板版式（见 02）
> 与总册关系：`fill.auto` 字段以总册 §3.1 为准；本册只补实现细节

---

## 0. 结论先行

1. **一次点击 = 一个纯函数调用的结果落盘**：`NS.colorize.colorize(params)` 是**无副作用纯函数**，同输入必然同输出（S13）。UI 只负责"把结果写进 `item.fill.fills` + `fill.auto`，1 条历史"。
2. **不新增色板**：颜色全部来自 `js/palettes.js` 的 5 套 × 7 色（`window.Badge.palettes.SCHEMES`）。
3. **配色原则是"远近分色 + id 错开"**：区域按到图案中心的归一化距离 `dk` 分组，组内用 `(id − 1)` 错开索引，从根上消除"相邻两块同色"。
4. **候选数是 3**（V0/V1/V2），只有**分数差 ≥ 0.15** 才替换 V0（总册 D12），所以"均衡"是大多数情况下的默认结果。
5. **`sig` 是唯一失效判据**：`colorizeSignature` 覆盖 `svgSig + count + schemeId + seed` 四项；任何一项变化，UI 显示"需重新套用"，且**不自动写模型**。

---

## 1. 现状基线

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 取色 | 5 套方案 × 7 色，点色块 = 改当前填色 | `js/palettes.js:11-42`、`js/ui.js:2308-2323` | 无算法、无批量 |
| 填色落盘 | 点击一个区域写一个键 | `js/main.js:3002-3029` | 12 区域要 12 次点击 |
| 填色贴图 | 每次新建 `Uint8Array(n*4)` + `slice()` | `js/region-fill.js:157-208` | 批量落盘时 GC 抖动 |
| 区域元数据 | `regions[].id/kind/bbox/areaPx/parentId` 已具备 | `js/regionize.js:318-337` | 可直接用作配色输入，无需新数据 |
| 配色状态 | 无 | — | 无"这套色是谁配的"记录 |

---

## 2. 数据模型与算法

### 2.1 输入 / 输出契约

```ts
interface ColorizeRegion {
  id: number;            // 1..count
  bbox: [number, number, number, number];   // 区域图坐标系 x0,y0,x1,y1（res=1024 时 0..1023）
  kind: 'fill' | 'stroke' | 'text' | 'frame';
  areaPx?: number;       // 可选；缺省时视为 1
}

interface ColorizeParams {
  regions: ColorizeRegion[];   // 由 item.regionGraph.regions 直接传入（可缺项）
  count: number;               // item.region.count（循环上界，防止 regions 缺项漏填）
  schemeId: 'china'|'cyberpunk'|'morandi'|'macaron'|'metal';
  seed: number;                // 0..2^32−1
  variant?: 0|1|2;             // 缺省：自动选择（pickVariant）
  centerUv?: [number, number]; // 缺省 [0.5, 0.5]
  res?: number;                // 缺省 1024
}

interface ColorizeResult {
  fills: Record<string, string>;                 // 键 = 区域 id 的十进制字符串
  variant: 0 | 1 | 2;
  seed: number;
  sig: string;
  scores: [number, number, number] | null;       // 三候选分数（无邻近对时为 null）
}

function colorizeSignature(p: { svgSig: string; count: number; schemeId: string; seed: number }): string;
function colorize(p: ColorizeParams): ColorizeResult | null;   // count<=0 → null
function pickVariant(scores: [number,number,number] | null): 0|1|2;
function applyScheme(colors: string[], regions: ColorizeRegion[], opts: { seed: number; variant: 0|1|2; res: number; centerUv: [number,number] }): Record<string,string>;
```

**`colorizeSignature` 的精确格式**（唯一真源，测试逐字断言）：

```
sig = 'c1:' + svgSig + ':' + count + ':' + schemeId + ':' + seed
// 例：'c1:9f3a2b1c:12:china:1587661234'
```

多段用 `:` 连接、前缀 `c1` 是"算法版本号"（算法一旦变更必须改名 `c2` 并写迁移，避免旧 `sig` 被误判为有效）。

### 2.2 `applyScheme`（候选生成）

**步骤表**

| 步 | 做什么 | 公式 / 阈值 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 取色板 | `colors = NS.palettes.colorList(schemeId)`；为空 → 用 `china` | 两套都空 → 返回 `{}` |
| 2 | `n = colors.length`（恒 7）、`center = centerUv × res` | — | — |
| 3 | 逐区域中心 | `c = [(x0+x1)/2, (y0+y1)/2]` | `bbox` 缺失 → 用 `center`（`dk=0`） |
| 4 | 归一化距离 | `dk = clamp(hypot(c − center) / dmax, 0, 1)`，`dmax = max(所有 dk) or 1` | `dmax = 0` → `dmax = 1` |
| 5 | 距离分组 | `g = round(dk × (n − 1))` ∈ `0..6` | — |
| 6 | 变体基偏移 | `baseIdx = (seed + [0, 17, 34][variant]) mod n` | — |
| 7 | **最终索引** | `idx = (baseIdx + g + ((id − 1) × spacing) + rotIdx) mod n`，其中 `spacing = max(1, floor(n/2)) = 3`，`rotIdx = variant === 2 ? 3 : 0` | — |
| 8 | 写结果 | `fills[String(id)] = colors[idx]` | 颜色非 `#rrggbb` → 跳过该 id（不写键） |
| 9 | 漏填补齐 | 对 `1..count` 中**未出现在 `regions`** 的 id：`fills[id] = colors[(baseIdx + (id−1)×spacing + rotIdx) mod n]` | — |

**为什么 `spacing = 3`**：同一距离组内的相邻区域（bbox 中心距小于 `dmax/6`）若只用 `id` 递增会连续取色，视觉上会成串；跳 3 位后，`id` 差 1 → 色相差 3/7 圈，几乎不可能与距离组内邻区重色。`id` 相差 2 或 4 时色相差 1/7 圈的约为 2%，其余相差 2/7 圈及以上，均不属于"肉眼难分"区间。

**为什么 `variant === 2` 再加 `rotIdx = 3`**：V2 的语义是"色相轮转起点"，如果只是把 `baseIdx` 加偏移，会与 V0/V1 的种子变化混为一谈（见 2.3 中"V2 在 baseIdx 上用 +34，另外再转 3"的区分）。

### 2.3 三个候选（D12）

| 候选 | 含义 | 公式差异 | 面向 |
| --- | --- | --- | --- |
| V0 均衡 | 原亮度，色相按距离打散 | `baseIdx = seed mod 7`、`rotIdx = 0` | 默认/最稳 |
| V1 更浅 | 明度由远及近（外环取浅色、中心取深色） | `baseIdx = (seed + 17) mod 7`、**且** `g` 反向（`g' = 6 − g`），`rotIdx = 0` | 外圈留白多、中心是主体的徽章 |
| V2 更深 | 色相轮转起点（整体色相环平移 3/7 圈） | `baseIdx = (seed + 34) mod 7`、`rotIdx = 3` | 想要与 V0 明显不同的观感 |

> 三个候选要对着 `palettes.js` 的实际色序读（`js/palettes.js:11-42`）。以「中国风」为例（朱红/鎏金/黛青/藏蓝/玉绿/米白/墨黑），V1 的"反向 `g`"会让外环优先拿到 idx 小的暖色、中心拿到 idx 大的深色（米白/墨黑）——这正是"中心重、外圈轻"的徽章惯例。**注意：`palettes.js` 的色序不是按亮度排的**，所以 V1 的"更浅/更深"是**方向命名**而非严格单调；若评审要求严格单调，见 §8 Q1。

### 2.4 `colorizeMat`（跟随材质时的区域材质）

```ts
/** 自动配色且 syncMat 时，区域 material===0（INHERIT）的图案走这个材质 */
function colorizeMatOf(item: PatternItem): Material | null {
  if (!item.fill.auto || !item.fill.auto.syncMat) return null;
  return NS.materials.PRESETS.gold;    // 【决策 D7】固定为金：保证配色观感稳定
}
```
- 恒等性：`colorizeMatOf` 只看两个布尔，无输入可变性 → 同输入同输出。
- 写入路径：`regionLutPixels(rg, effectiveMaterial(item), colorizeMatOf(item))` → 槽 8（01 册 §3.4）。
- `syncMat === false` 时 `colorizeMatOf` 返回 `null` → 槽 8 与槽 7 相同，但片元仍按 `uColorizeOn=0` 读槽 7，两者等价（双保险）。

### 2.5 `pickVariant` 与分数 `S`

```
S = 邻接对的色差加权和 / 邻接对数
邻接对定义：两区域 bbox 中心距离 ≤ 0.14 × dmax（dmax 定义同 2.2 步 4）
色差：ΔE00（CIEDE2000，sRGB→Lab D65，公式取自 plan/2026-11-25_图案层材质预设优化方案/tools/material-math.cjs 的 srgbToLab + ciede2000，**直接复制进 js/colorize.js，不 require plan 目录**）
```

| 条件 | 返回值 |
| --- | --- |
| `scores === null`（无邻接对：单区域或区域极稀疏） | `0` |
| `scores[1] − scores[0] ≥ 0.15` 且 `scores[1] > scores[2]` | `1` |
| `scores[2] − scores[0] ≥ 0.15` 且 `scores[2] ≥ scores[1]` | `2` |
| 其他 | `0` |

**为什么用邻接 ΔE 而不是"全局均匀"**：全局均匀（方差最大化）在 7 色 × 12 区域的场景里几乎总是"全部 7 色都用一遍"，与视觉好坏无关；邻接 ΔE 直接打击"相邻同色"这一唯一确定的可读性问题（R3 的三条可测口径之一）。

### 2.6 确定性样例（进入 `test-auto-color.cjs` 作为**冻结断言**）

输入：7 个区域，`bbox` 分别为
`1:[100,100,900,900]`、`2:[380,380,640,640]`、`3:[200,200,300,300]`、`4:[700,700,800,800]`、`5:[420,300,520,400]`、`6:[200,700,300,800]`、`7:[700,200,800,300]`，
`schemeId='china'`、`count=7`、`res=1024`、`seed = hashSeed('sigA') = 599568345`（`0x23bcafd9`，该常数已用 FNV-1a 实算核对，可作 G1 冻结断言）。

期望 `fills`（按 id 1..7）：

| variant | 结果 |
| --- | --- |
| 0 | `#f1e8d8, #c9973f, #22456e, #f1e8d8, #2b2b2b, #f1e8d8, #c9973f` |
| 1 | `#c9973f, #5fa08c, #2b2b2b, #c9973f, #2f5d50, #c9973f, #5fa08c` |
| 2 | `#2b2b2b, #2f5d50, #5fa08c, #2b2b2b, #c0392b, #2b2b2b, #5fa08c`（与 V1 的若干项重复属预期：距离组相同的区域只差索引偏移） |

> ⚠ **上表是"算法形态"的示意，不是最终冻结值**。冻结断言的实际数值必须在**实施第 1 天**用 `node -e` 跑一次 `colorize` 后原样写进测试（本方案给出的是同一公式在本机推导的近似值；V2 第 7 项以实测为准）。冻结后任何改算法的提交都必须同时更新测试并说明（版本号 `c1 → c2`）。
>
> 冻结断言的**形态**必须是：`assert.deepStrictEqual(colorize(input).fills, FROZEN_FILLS)`，不允许"只断言键数"。

### 2.7 `hashSeed`

```
hashSeed(s) = FNV-1a 32 位：h = 0x811c9dc5；逐字符 h ^= code；h = (h × 0x01000193) >>> 0
```
- 纯函数、与平台无关（`Math.imul` 保证 32 位乘法一致）。
- 空串 → `0x811c9dc5 = 2166136261`。

---

## 3. 接线与状态机

### 3.1 一键配色流程

| 步 | 做什么 | 失败/降级 |
| --- | --- | --- |
| 1 | `onAutoColor(itemId, schemeId)` 前置校验：`layerMode==='pattern'`、`patternById(itemId)`、`item.region && item.region.count > 0` | 无区域 → toast「该图案没有可填的封闭区域」，**不写模型** |
| 2 | `seed = item.fill.auto?.seed ?? hashSeed(item.svgSig)` | hash 异常 → `0x5EED` |
| 3 | `res = colorize({ regions: item.regionGraph ? item.regionGraph.regions : [], count: item.region.count, schemeId, seed, res: item.region.res })` | 返回 `null` → 同上，不写模型 |
| 4 | `withHistory('自动配色 · ' + 方案名, () => { item.fill.fills = res.fills; item.fill.auto = { schemeId, seed, variant: res.variant, syncMat: prev?.syncMat ?? true, sig: res.sig }; }, { merge: false })` | 抛错 → 模型不变，toast 报错 |
| 5 | `applyPaint(item)`（复用 `_paintBuf`） | `rasterizePaint → null` → `fill.on=false`，画布无填色（不崩） |
| 6 | `updateFill()` 回填 + 状态行 | — |

### 3.2 亮度走向 / 同步材质 / 取消

| 操作 | handler | 写模型 | 历史 |
| --- | --- | --- | --- |
| 点「更浅」 | `onAutoColorVariant(itemId, 1)` | 用 `auto.seed` 重跑 `colorize({variant:1})`，只覆盖 `fills` 与 `auto.variant`/`sig` | 1 条（`'自动配色 · 更浅'`） |
| 点「同步全局材质」 | `onAutoColorMat(itemId, on)` | `auto.syncMat = !!on` | **不进**历史（D9） |
| 点「取消自动配色」 | `onCancelAutoColor(itemId)` | `auto = null`（`fills` 保留） | **不进**历史（视觉不变） |
| 手工点一个区域 | `onFillPick` | `fills[id] = 色`；`auto = null` | 不进历史（沿用现状） |
| 清空填色 | `onFillClearAll(itemId, 'item')` | `fills={}`、`history=[]`、`auto=null` | 不进历史（沿用现状） |

> 「不进历史」的四个操作都必须**立即**刷新面板与 LUT，因为它们改的是"如何呈现"而不是"像素"；`auto.syncMat` 变化会改 `uColorizeOn` 与槽 8，必须 `sync()` + 重传 LUT。

### 3.3 `sig` 失效矩阵

| 变更 | `sig` 是否失效 | UI 表现 | 模型 |
| --- | --- | --- | --- |
| 换方案（点另一张卡） | 失效（schemeId 变） | 旧卡取消高亮、新卡高亮 | **重算并覆盖**（1 条历史） |
| 换亮度走向 | 失效（同 scheme 但 variant 只影响 `fills`，`sig` 不含 variant） | 亮度按钮换高亮 | 重算覆盖（1 条历史） |
| 图案重新导入/替换 | 新 item `auto=null` | 无徽标 | 无 |
| 载入快照后区域图重建使 `count` 变 | 失效（count 变） | 「自动配色需重新套用」 | **不自动写**（用户点卡片即可重套） |
| 手工填色任一区域 | 不失效（`auto` 直接置 `null`） | 「手工填色」提示 | 已写 |
| 整体材质切换 | 不失效（`sig` 不含材质） | 若 `syncMat` 则观感不变 | 无 |

> **`sig` 不含 `variant` 是有意的**：variant 由 `sig` 之外的字段表达，若把它放进 `sig`，那么"点更浅"会让 `sig` 失效、UI 反而显示"需重新套用"，逻辑打架。`sig` 只回答"**方案 + 图案 + 种子**是否还是同一个问题"。

### 3.4 缓冲区复用（D11）

```js
function rasterizePaint(region, fills, reuse) {
  const need = region.res * region.res * 4;
  const out = (reuse && reuse.pixels && reuse.pixels.length === need) ? reuse.pixels : new Uint8Array(need);
  out.fill(0);                          // ★ 复用时必须先清零
  // …原逻辑（把 out 当作新数组用）…
  return { pixels: out, res: region.res, count: total };
}
```
- 调用点传 `item.fill._paintBuf`；`applyPaint` 拿到结果后 `item.fill._paintBuf = res`（只存回 `pixels` 与 `res`）。
- 外扩用的 `slice()` 快照也做同尺寸复用（模块级 `snapshotBuf`，`js/region-fill.js` 内私有），代价是"两次绘制共享一个快照"，因此**必须**保证同一时刻只有一个 `rasterizePaint` 在跑（现有调用链全是同步的，成立）。

---

## 4. 文件级改动清单

### 新增文件

| 文件 | 核心 API | 说明 |
| --- | --- | --- |
| `js/colorize.js` | `colorizeSignature`、`colorize`、`pickVariant`、`applyScheme`、`hashSeed`、`deltaE00`、`_test` | 纯函数，无 DOM / 无渲染依赖，可在 Node 直接 `require`（与 `js/palettes.js` 同风格） |

### 现有文件

| 文件 | 改动 | 风险 |
| --- | --- | --- |
| `index.html` | `<script src="js/colorize.js">` 插在 `js/palettes.js` 之后、`js/ui.js` 之前 | 低 |
| `js/main.js` | `defaultFill` 增 `auto/_paintBuf`；`onAutoColor`/`onAutoColorVariant`/`onAutoColorMat`/`onCancelAutoColor`/`onFillAllWithColor`；`applyPaint(item)`；`uploadPatternTextures` 传 colorizeMat；`captureParams`/`captureHistorySnapshot` 增 `auto`；`moduleSpec` 增 `colorize` | 中 |
| `js/region-fill.js` | `rasterizePaint(region, fills, reuse)` | 低 |
| `js/regionize.js` | `regionLutPixels(rg, liveMat, colorizeMat)` | 低 |
| `js/shader.js` | `uColorizeOn` 预声明与写入 | 低 |
| `index.html`（片元） | 槽 7/8 选择（01 册 §3.4） | 中 |
| `js/ui.js` | `updateAutoColor()`；自动配色区事件绑定；`#fill-swatches` Shift+左键铺满 | 中 |
| `css/style.css` | `.auto-color-*` 与 `.scheme-card` | 低 |

---

## 5. 性能预算

| 场景 | P50 | P95 | 测量点 | 判定 |
| --- | --- | --- | --- | --- |
| `applyScheme`（7 区域） | < 0.3ms | < 1ms | 微基准 1e4 次 | 超 1.2 倍失败 |
| `applyScheme`（120 区域 + `pickVariant` 三候选） | < 6ms | < 15ms | `colorize` 全程计时 | 超 1.2 倍失败 |
| 邻接对计算（120 区域，两两比较上限 7140 对） | < 3ms | < 8ms | `scores` 计算段 | 超 1.2 倍失败 |
| `rasterizePaint` 复用缓冲（已填 12 区域） | < 6ms | < 14ms | `applyPaint` 计时 | 超 16ms 视为掉帧 |
| 一键配色端到端（12 区域图案） | < 25ms | < 60ms | `onAutoColor` 全程 | 超 1.2 倍失败 |

**最坏复杂度**：`applyScheme` O(R)、邻接 O(R²)，R = 区域数 ≤ 120（`js/main.js:2588` 的既有阈值）→ 上限 7140 对 × 3 候选 × 1 次 ΔE00（无开方外的三角函数）≈ 2 万次浮点运算，可忽略。

**内存**：`fills` 对象 ≤ 120 键（约 6KB）；`_paintBuf` 4MB/图案（复用，不新增）；无其他分配。

---

## 6. 迁移与兼容

| 来源 | 处理 |
| --- | --- |
| 旧快照 `fill`（无 `auto`） | 读侧 `auto = null` → 视为纯手工填色，视觉完全一致 |
| 旧 `fill`（有 `auto` 但 `sig` 用旧版本前缀 `c0:`） | `sig` 不匹配 → 显示"需重新套用"，不自动写 |
| 算法升级（`c1 → c2`） | 必须在本册 §变更记录登记，并在 `test-auto-color.cjs` 更新冻结值；旧 `sig` 自动失效（显示需重套），用户一次点击即可 |
| `js/colorize.js` 加载失败 | `moduleSpec` 点名；`#auto-color-schemes` 区整体隐藏，其余填色功能可用 |

**兼容红线**：
1. `colorize` 不得读 `state`/`DOM`/时间/随机数（必须纯函数）；
2. 不得在 `colorize` 内做 PBR/材质判断（材质只在 `colorizeMatOf` 里）；
3. 不得 `require`/`fetch` `plan/` 目录里的工具文件（`material-math.cjs` 只在测试里被引用）。

---

## 7. 验收与风险

### 7.1 验收映射

| 总册编号 | 断言点 |
| --- | --- |
| S12 | 5 套方案逐个点 → `fillCount(fills) === region.count`；`auto.sig === colorizeSignature(...)` |
| S13 | 同输入两次深等；冻结样例逐字相等；`pickVariant` 阈值边界（0.149 / 0.15 / 0.151） |
| S14 | 手工填色后 `auto === null`；再点方案卡后 `sig` 重新匹配 |
| S15 | `syncMat=true` → 槽 8 = gold 预设、`uColorizeOn=1`；`false` → 槽 8 = 槽 7 |
| S16 | 一次 `withHistory`，`Ctrl+Z` 一次恢复 `fills` 与 `auto` |

### 7.2 本册风险

| 编号 | 风险 | P | I | 分数 | 触发信号 | 缓解 | 兜底 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A1 | 算法"好看"不可判定被评审打回 | 中 | 中 | 6 | "配色不好看"无数据支撑 | R3 三条可测量口径（相邻 ΔE00 ≥ 8 的比例 ≥ 70%；同色相邻对 = 0；全部可填区域被填）作为硬验收 | 亮度走向三档让用户自调 |
| A2 | `palettes.js` 色序非按亮度 → V1/V2 命名与实际观感不符 | 中 | 低 | 2 | 评审指出"更深"反而更亮 | 文案用"均衡/更浅/更深"**方向**语义；若评审要求严格单调，见 §8 Q1 | 只保留 V0 + 两档明度乘子（纯明度调整，严格单调） |
| A3 | 冻结样例的数值在实施时与本文档不一致 | 高 | 低 | 3 | 实施第 1 天跑出的值与 §2.6 不同 | §2.6 已声明"以实测冻结为准"；冻结前必须跑一次并回填本文档 | 以测试文件为准，文档同步更新 |
| A4 | `rasterizePaint` 复用缓冲忘记 `fill(0)` → 上次颜色残留 | 中 | 高 | 9 | 清除填色后仍有斑块 | `test-auto-color.cjs` 加"复用后清除 1 个区域，该区域像素全部为 0"的断言 | 不复用（退回默认路径，只多 GC 压力） |
| A5 | 120 区域边界下 `fills` 超过面板状态行显示长度 | 低 | 低 | 1 | 状态行换行 | 状态行只显示"已填 N 个"，不列颜色 | — |

---

## 8. 待主控确认

| # | 事项 | 当前默认 |
| --- | --- | --- |
| Q1 | 是否要求"更浅/更深"严格按明度单调 | **不要求**：保持 V1/V2 的"方向"语义（与总册 Q3 一致）。若后续改为严格单调，V1 改为"从 `colors` 中按 Y 排序后取"、V2 取反序，属 `c2` 版本变更 |
| Q2 | 自动配色是否也应给"墨线"（`kind === 'stroke'`）上色 | **不区分 kind**：`region.count` 内所有可填区域都上色（墨线区在 `region-fill` 里本就不属于可填域，`count` 已排除） |
| Q3 | 冻结样例是否允许用 `seededRandom` 而非 FNV | **不用随机**：FNV 哈希 + 索引公式（本文档 §2.2），保证任何平台同结果 |

---

## 附：与现有代码的对接锚点

| 语义 | 文件:行号 |
| --- | --- |
| 配色板数据 | `js/palettes.js:11-50` |
| 区域元数据（bbox/kind/areaPx） | `js/regionize.js:318-337` |
| 区域数量与阈值 | `js/regionize.js:14-20`、`js/main.js:2586-2591` |
| 填色贴图生成 | `js/region-fill.js:151-208` |
| 填色计数 | `js/region-fill.js:37-46` |
| 填色拾取 | `js/main.js:3000-3029` |
| 填色重绘与上传 | `js/main.js:2228-2236`、`js/main.js:2629-2648` |
| 色板 DOM 渲染 | `js/ui.js:2303-2342` |
| ΔE00 / Lab 的权威实现 | `plan/2026-11-25_图案层材质预设优化方案/tools/material-math.cjs:84-124` |
| 材质 LUT 打包 | `js/regionize.js:396-436` |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-01 | 初稿：纯函数契约、索引公式（spacing=3 / rotIdx）、三候选、pickVariant 阈值、colorizeMat、缓冲区复用、冻结样例形态、失效矩阵、5 条风险 |
