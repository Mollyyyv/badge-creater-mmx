# 04 · 文本图集抗栅格化（按设备像素密度自适应）

> 文档状态：v1.0 草案（可评审）
> 定位：承接总册 §5.2（G2）
> 范围：图集分辨率推导公式、重烘时机、预算与降级；**本文件不改任何应用代码**
> 与总册关系：上限值与 §1.2「不做 mipmap」的红线以总册为准

---

## 0. 结论先行

1. **栅格化的本质是「图集密度 < 屏幕密度」**。当前图集边长只由**字号**决定（`js/text-atlas.js:19-31`：`need = (fontSize + strokeWidth) × 2`），与设备像素比、相机缩放**完全无关**。屏幕密度随放大线性增长，图集密度却是常量 → 超过某个倍率必然欠采样。
2. **量化**：视口 1280×900、内置示例 `res = 2048`、`baseFit = 0.86 × 900 / 2048 ≈ 0.378` → 100% 时 1 UV ≈ **774 CSS px**；`zoom` 上限 24（`renderer.js:530`）→ 2400% 时 1 UV ≈ **18576 CSS px**。图集只有 2048 px/UV，**放大 9.07 倍后即不足 1:1**，再往上就是纯放大像素。
3. **修复 = 反向推导**：从「屏幕上一 UV 占多少设备像素」出发，反算图集需要多大，再受 `MAX_TEXTURE_SIZE` 与内存预算封顶。
4. **不能让分辨率随缩放连续变化**：会每帧重烘、拖垮交互。必须**离散分档 + 防抖**（分档边界 100% / 200% / 400% / 800% / 1600%）。
5. **主册 §12 Q5 已建议上限锁 4096**：`MAX_TEXTURE_SIZE = 8192` 的设备上若开到 8192，几何图 + 颜色图两张 8192²×4B = **512 MB**，会直接触发显存溢出（RK3）。本册据此设计降级链。

---

## 1. 现状基线

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 分辨率选择 | `need = max(2048, (fontSize + stroke) × 2)`；`cap = min(4096, MAX_TEXTURE_SIZE)` | `js/text-atlas.js:19-31` | **只看字号**，不看 DPR/缩放 |
| 框位图尺寸 | `R = min(density, maxSize/maxSide)` | `js/text-bake.js:272-279` | 密度被框边长封顶，小框大字号时不足 |
| 档位切换 | `ensureAtlasRes()` 两轮迭代，跨档重烘全部框 | `js/main.js:713-723` | 无防抖；缩放时可能频繁触发 |
| 相机缩放上限 | `zoom = min(24, max(0.15, …))` | `js/renderer.js:530` | 24 倍是硬上限 |
| 显示尺寸 | `displaySize = res × baseFit × zoom` | `js/renderer.js:504-506` | 这是「屏幕密度」的直接来源 |
| DP R | `dpr = min(devicePixelRatio, 2)` | `js/renderer.js:213` | 与 Pixi 分辨率同口径 |
| 导出 | `textRes = (res ≥ 2048 && maxTex ≥ 4096) ? 4096 : res` | `js/exporter.js:394` | 与预览公式不一致 |
| 纹理上传 | `LINEAR` + `mipmap: OFF` | `js/renderer.js:585-590` | 缩小无 mip（本次不处理，见总册 §1.2） |
| 拖拽中预览 | 0.55 轻量预览 | `main.js`（`beginBoxGesture`） | 已有降低重烘的机制 |

---

## 2. 数据模型

### 2.1 推导公式（唯一真源）

**目标**：图集的「每 UV 像素数」≥ 屏幕的「每 UV 设备像素数」。

```
屏幕密度（设备像素 / UV）：
  density = displaySize() × dpr
          = sdfRes × baseFit × zoom × dpr

图集需要的最小边长（px / UV）：
  needPx = fontSizePx@2048 × k
```

其中 `k` 是**清晰度倍数**。

**为什么 `fontSizePx@2048` 是合适的度量**：一个英文数字字符的高度约等于 `fontSize`，一个汉字的字面高约等于 `fontSize`（`text-layout-v4` 的数字字高比例）。因此「每个字占多少图集像素」直接由 `fontSize` 决定，字号是分辨率的正确主变量——这印证了既有公式的**变量选对了，只是倍数不够**。

**`k` 的取值推导**：

| 量 | 值 | 来源 |
| --- | --- | --- |
| 一个汉字在 2048 基准下的字面高 | ≈ `fontSize` px | 字面高 ≈ 字号 |
| 屏幕上该字的设备像素高 | `fontSize × baseFit × zoom × dpr` | `displaySize()` 同源 |
| 图集上该字的像素高（`res` 边长图集） | `fontSize × res / 2048` | 图集密度 = `res/2048` |
| 两者相等（1:1） | `res = 2048 × baseFit × zoom × dpr` | — |

**关键结论**：`res_1to1 = 2048 × baseFit × zoom × dpr`，**与字号无关**。字号影响的是「需要几个图集像素画一个字」，而清晰度取决于「图集密度 vs 屏幕密度」。

以基线视口实测：`baseFit ≈ 0.378`、`dpr = 1`：
- `zoom = 1` → `res_1to1 = 2048 × 0.378 ≈ 774` → 2048 足够（2.6 倍余量）
- `zoom = 4` → `res_1to1 ≈ 3097` → 2048 不足，需要 4096
- `zoom = 8` → `res_1to1 ≈ 6194` → 4096 仍不足（但受上限封顶）

于是公式定为：

```
resRaw = 2048 × resizeFactor       // resizeFactor 见 §2.3
resRaw = max(resRaw, (fontSize + strokeWidth) × 2)   // 保留既有字号下限
res    = nextPow2(clamp(resRaw, 1024, cap))
cap    = min(4096, MAX_TEXTURE_SIZE)                 // Q5：不启用 8192
```

### 2.2 新增参数

| 名称 | 类型 | 默认 | 范围 | 说明 |
| --- | --- | --- | --- | --- |
| `viewDensity` | number | `1` | `0.1..16` | `baseFit × zoom`，由渲染器提供 |
| `dpr` | number | `1` | `1..2` | 与 Pixi 同口径 |
| `cap` | number | `4096` | `1024..8192` | 由 `MAX_TEXTURE_SIZE` 推导，**Q5 建议锁 4096** |

### 2.3 `resizeFactor` 分档表

连续公式会导致连续重烘，因此**量化到 5 档**：

| 档 | 条件（`viewDensity × dpr`） | `resizeFactor` | 典型场景（基线视口） |
| --- | --- | --- | --- |
| L0 | `< 0.5` | `1` | 100% 及以下 |
| L1 | `[0.5, 1.0)` | `2` | zoom ≈ 1.3–2.6 |
| L2 | `[1.0, 2.0)` | `4` | zoom ≈ 2.6–5.3 |
| L3 | `[2.0, 4.0)` | `8` | zoom ≈ 5.3–10.6 |
| L4 | `≥ 4.0` | `16` | zoom ≈ 10.6–24 |

> 档位边界取 2 的幂，保证「升一档 = 分辨率翻倍」，且与 `nextPow2` 对齐，避免档位切换时跳两个幂次。

### 2.4 `boxSize()` 的修正

`js/text-bake.js:272-279` 的 `R = min(density, maxSize / maxSide)` 在小框大字号时把密度封顶。修正：

```
R = min( max(density, 屏幕密度需求), maxSize / maxSide )
```

其中「屏幕密度需求」按 §2.1 同一公式由 `viewDensity × dpr` 推出。**上限仍是 `maxSize`**（框位图不能超过图集边长）。

---

## 3. 关键流程

### 3.1 分辨率决策

```
resolveTextAtlasRes(boxes, maxTextureSize, opts):
  1. cap  = min(4096, maxTextureSize || 4096)         // Q5
  2. dens = (opts.viewDensity || 1) × (opts.dpr || 1)
  3. factor = 分档(dens)                              // §2.3
  4. needPx = max(2048 × factor, 各框 (fontSize + stroke) × 2)
  5. return nextPow2(clamp(needPx, 1024, cap))
```

**兼容性**：`opts` 缺省时（既有调用 `resolveTextAtlasRes(boxes, maxTextureSize)`）`dens = 1` → `factor = 2`（因为 `1.0 ∈ [0.5, 1.0)`… 不，`1.0` 落在 L2）。

> **必须处理边界**：`dens = 1.0` 究竟算 L1 还是 L2？【决策】区间取**左闭右开**，`1.0` 归 L2（`factor = 4`）。但这会让**缺省调用**从旧的「最低 2048」跳到 8192 → 被 cap 截到 4096，属于**静默行为变化**。
>
> 因此：**【决策】** 缺省 `opts`（旧调用）时 `viewDensity` 默认取 **0.5**，即 `factor = 1`，行为与今天一致。新调用方（`main.js` / `exporter.js`）必须显式传 `viewDensity`。这样测试 `test-text-atlas.cjs` 的既有断言不被破坏。

### 3.2 重烘时机与防抖

| 触发 | 处理 | 防抖 |
| --- | --- | --- |
| 字号/描边变化 | `ensureAtlasRes()` 立即判定（既有） | 无 |
| 相机缩放跨档 | 判定档位变化才重烘 | **250 ms** |
| 视口尺寸变化 | 重算 `viewDensity`，跨档才重烘 | 250 ms |
| 拖拽中 | **冻结**图集分辨率，松手后重算 | — |
| 导出 | 单独按导出 `res` 走 `exporter.js:394` | 无 |

**为什么拖拽中冻结**：拖拽帧率预算 45 fps（总册 §7），一次 1024² 重烘 P95 已达 120 ms。拖拽中若触发重烘会直接卡顿。

### 3.3 导出链路对齐

`js/exporter.js:394` 的 `textRes` 改为调用同一 `resolveTextAtlasRes`，参数：

```
resolveTextAtlasRes(boxes, maxTex, { viewDensity: exportRes / 2048, dpr: 1 })
```

这样导出分辨率与预览的「密度语义」一致：导出 4096 时图集密度对应 2 倍屏幕密度。

### 3.4 降级链

| 条件 | 行为 | 提示 |
| --- | --- | --- |
| `MAX_TEXTURE_SIZE < 4096` | `cap` 取设备上限 | — |
| 两张图集（几何 + 颜色）总显存 > 128 MB | 降一档重算 | toast「为节省显存已降低文字清晰度」 |
| 重烘抛异常 | 保留旧图集 | toast「文字重烘失败」 |
| `webglcontextlost` | 停止重烘 | 既有提示 |

**显存计算**：`2 × res² × 4` 字节。`res = 4096` → 134 MB > 128 MB → **4096 档会触发降级**。

> 【事实】这意味着总册 §5.2 A2-4 的「≤ 128 MB」与「最高档 4096」**互相矛盾**。见 §8 Q1。

---

## 4. 文件级改动清单

| 文件 | 改动 | 函数 | 风险 |
| --- | --- | --- | --- |
| `js/text-atlas.js` | `resolveTextAtlasRes` 增加第三参数 `opts`；新增 `densityFactor`、`DISCRETE_STEPS` 导出 | `:19-33` | **高**（既有调用兼容） |
| `js/text-bake.js` | `boxSize` 的 `R` 公式修正 | `:272-279` | 中 |
| `js/main.js` | `currentAtlasRes()` 传入 `viewDensity × dpr`；`ensureAtlasRes` 加 250ms 防抖；拖拽中冻结 | `:706-723` | 中 |
| `js/main.js` | 相机缩放变更时触发 `ensureAtlasRes`（防抖） | `renderer.onViewChange` 回调处 | 中 |
| `js/renderer.js` | 暴露 `baseFit × zoom`（已有 `getViewMetrics().D`，可直接复用） | `:1013-1016` | 低 |
| `js/exporter.js` | `textRes` 改为统一公式 | `:394` | 中 |
| `test-text-atlas.cjs` | 新增分档与公式断言；**保留**既有缺省调用断言 | 全文 | 高 |

### 新增文件

无。

---

## 5. 性能与内存预算

| 档 | 图集边长 | 单张显存 | 两张 | 合成 P95 | 重烘 P95 |
| --- | --- | --- | --- | --- | --- |
| L0 (2048) | 2048² | 16 MB | 32 MB | ≤ 60 ms | ≤ 120 ms |
| L1 (4096) | 4096² | 67 MB | 134 MB | ≤ 240 ms | ≤ 120 ms |
| 4096 以上 | — | — | — | **不启用** | — |

> 合成耗时按像素数线性外推：1024² 的 P95 为 18 ms → 2048² ≈ 72 ms（取 60 ms 目标需实测）、4096² ≈ 288 ms（表内 240 ms 为 P95 目标，超 1.2 倍 = 288 ms 即失败，正好卡在线上——见 §8 Q2）。

---

## 6. 迁移与兼容

| 旧状态 | 新行为 | 兼容红线 |
| --- | --- | --- |
| `state.textAtlasRes`（运行时派生值，不进快照） | 冷启动按新公式重算 | 不写快照 |
| 缺省 `resolveTextAtlasRes(boxes, maxSize)` | `viewDensity` 默认 0.5 → `factor = 1` → 与旧行为一致 | **测试红线** |
| 导出 4096 | 走统一公式 | 观感一致 |
| 低端机（`MAX_TEXTURE_SIZE = 2048`） | cap = 2048，行为不变 | 不崩 |

---

## 7. 验收与风险

### 验收（对应总册 §5.2 A2-1..A2-4）

| 编号 | 断言 | 通过标准 |
| --- | --- | --- |
| 04-A1 | 缺省调用 `resolveTextAtlasRes(boxes, 4096)` | 与改造前**逐输入相同**（回归保护） |
| 04-A2 | `viewDensity ∈ {0.25, 0.5, 1, 2, 4, 8}` 的输出 | 单调不减；均为 2 的幂；≤ cap |
| 04-A3 | `dpr = 2` 相对 `dpr = 1` 的输出 | 不小于（同 viewDensity） |
| 04-A4 | cap 生效 | `MAX_TEXTURE_SIZE = 2048` 时输出 ≤ 2048 |
| 04-A5 | 显存降级 | 计算结果 > 128 MB 时自动降一档，且发出 toast |
| 04-A6 | 拖拽中不重烘 | 拖拽 60 帧内 `refreshBox` 调用数 = **0** |
| 04-A7 | 2400% 边缘平滑度 | 非平滑边缘像素占比 ≤ 8% |

### 风险

| 风险 | 对策 |
| --- | --- |
| 4096 档显存 134 MB 超过 128 MB 预算（A2-4 与 §5 冲突） | 见 §8 Q1，需拍板 |
| 缺省参数行为变化导致既有测试失败 | 04-A1 回归断言 + `viewDensity` 默认 0.5 |
| 缩放跨档时画面「跳清晰度」 | 250ms 防抖 + 只在跨档重烘；拖拽中冻结 |
| `boxSize` 修改后框位图超过图集边长 | 保留 `maxSize / maxSide` 上限 |

---

## 8. 待主控确认

| 编号 | 项 | 默认建议 | 拍板人 |
| --- | --- | --- | --- |
| 04-Q1 | **总册 A2-4 的 128 MB 上限与「最高档 4096」矛盾**（两张 4096² = 134 MB）。是放宽到 160 MB 启用 4096，还是把最高档锁在 2048？ | 放宽到 **160 MB** 并启用 4096；超限才降级 | P + 主控 |
| 04-Q2 | 4096 档合成 P95 目标 240 ms 是否可接受（缩放跨档时会有一次可见停顿） | 可接受（配合防抖与拖拽冻结） | P |
| 04-Q3 | 是否需要为「缩小」加 mipmap | **不做**（总册 §1.2 红线） | 主控 |
| 04-Q4 | 分档边界 2 的幂是否需要按实测调整 | 按实测再定，先按 §2.3 | P |

---

## 附：对接锚点速查

| 锚点 | 位置 |
| --- | --- |
| `resolveTextAtlasRes` / `nextPow2` | `js/text-atlas.js:9-33` |
| `boxSize` | `js/text-bake.js:272-279` |
| `ensureAtlasRes` | `js/main.js:713-723` |
| `currentAtlasRes` | `js/main.js:706-710` |
| `atlasMaxTextureSize` | `js/main.js:698-704` |
| `displaySize` / `computeView` | `js/renderer.js:494-506` |
| `zoom` 上限 | `js/renderer.js:530` |
| `getViewMetrics().D` | `js/renderer.js:1013-1016` |
| dpr | `js/renderer.js:213` |
| 纹理上传参数 | `js/renderer.js:585-590` |
| 导出 textRes | `js/exporter.js:394` |
| 拖拽轻量预览 | `js/main.js#beginBoxGesture` |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-03 | 首版：密度反推公式、5 档离散化、纯函数兼容策略、显存预算矛盾上报 |
