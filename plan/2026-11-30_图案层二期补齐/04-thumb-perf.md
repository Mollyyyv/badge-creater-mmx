# 04 · 交互细节与性能（P3）

> 文档状态：v1.0（2026-11-30）
> 定位：承接总册 4.6、4.7
> 范围：缩略图缓存与节流、图案栈「＋ 导入图案」入口
> 与总册关系：只做性能与入口补强，不改数据契约

## 0. 结论先行

1. **缩略图**：当前每次 `renderNow()` 都对每个图案同步渲染一帧 + `toDataURL`。N=20 时一次侧栏刷新 = 20 次完整 WebGL 渲染 + 20 次 PNG 编码。改为**缓存 + 空闲队列**，首屏最多同步生成 3 张。
2. **导入入口**：图案层卡右侧补 `＋` 按钮，复用既有 `onFile` 打开文件选择。

## 1. 现状基线

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 缩略图调用 | 每张卡构造时同步调用 | `layer-stack.js:387` | 无缓存、无节流 |
| 缩略图实现 | 隐藏其它 sprite → 渲染 → `toDataURL` → 还原 | `renderer.js:691-706` | 每次都是完整一帧 |
| 文本层缩略图 | 有 `thumbCache`（`{sig,url,t}`）+ 320ms 延迟渲染 | `layer-stack.js:14`、`:48-72` | ✅ 已有正确范式，图案层没沿用 |
| 导入入口 | 只能从素材库/上传按钮 | — | 图案栈内无快捷入口 |

**一期 04 册第 5 章要求**：「缩略图（N 项）P50 < 300ms/项，拖拽期 300ms 节流（同 `layer-stack.js:54`）」——未落地。

## 2. 数据模型

```ts
interface ThumbEntry {
  key: string;     // `${id}|${svgSig}|${scale.toFixed(3)}`
  url: string;     // dataURL
  t: number;       // 生成时刻
}
// layer-stack.js 内部
const patternThumbCache: Map<string, ThumbEntry>;
const patternThumbQueue: string[];      // 待生成 itemId 队列
let thumbPumpScheduled: boolean;
```

**缓存键取舍**：只含 `id | svgSig | scale`。
- 含 `svgSig`：换图必失效。
- 含 `scale`：缩放后缩略图应更新（视觉变化明显）。
- **不含** `x/y/rotation`：位移与旋转不改变缩略图的「内容外观」（缩略图是单图案渲染，不含构图位置）。

## 3. 关键流程

### 3.1 缓存命中

| 步骤 | 做什么 | 实现要点 |
| --- | --- | --- |
| 1 | 计算键 | `thumbKey(item)` |
| 2 | 查缓存 | 命中 → `img.src = entry.url`，**不触发渲染** |
| 3 | 未命中 | 先渲染占位（CSS 棋盘格），把 id 推入队列，`img.dataset.pending = '1'` |

### 3.2 空闲队列泵

| 步骤 | 做什么 | 实现要点 |
| --- | --- | --- |
| 1 | 调度 | `scheduleThumbPump()`：`requestIdleCallback(pump, {timeout: 400})`，无该 API 时退 `setTimeout(pump, 50)` |
| 2 | 泵一帧 | 每次取队列首项，生成缩略图，写缓存，**只更新那一个 `<img>`**（按 `data-pattern-id` 查 DOM） |
| 3 | 继续 | 若队列非空且本帧还有空档 → 再 `scheduleThumbPump()` |
| 4 | 失效 | `invalidatePatternThumb(id)`：删缓存键 + 若在队列中则去重 |

**首屏快速路径**：`renderNow()` 中，前 3 项直接同步生成（避免首屏空白），其余入队。

### 3.3 失效时机

| 触发 | 处理 |
| --- | --- |
| `addPattern` | 无需（新 id 天然未命中） |
| `onRemovePattern(id)` | `invalidatePatternThumb(id)` |
| `onSetPatternTransform(id, {scale})` | `invalidatePatternThumb(id)`（仅 scale 变化时；x/y/rotation 不失效） |
| `setLayerMode('pattern')` 进入 | 无需（走缓存） |
| 预览分辨率 `previewRes` 变化 | `patternThumbCache.clear()` |

### 3.4 「＋ 导入图案」入口

| 步骤 | 做什么 | 实现要点 |
| --- | --- | --- |
| 1 | 图案层卡加按钮 | `makeCard` 的 `kind==='pattern'` 分支，`actions` 前置一个 `＋` |
| 2 | 点击 | 触发与顶部「导入素材」相同的 `<input type="file">` 流程 |
| 3 | 结果 | 选中 SVG → `onFile` → `addPattern` 追加（一期语义） |

## 4. 文件级改动清单

| 文件 | 改动 | 风险 |
| --- | --- | --- |
| `js/layer-stack.js` | `patternThumbCache` / `patternThumbQueue`；`thumbKey`；`scheduleThumbPump`；`makePatternItemCard` 改走缓存；`makeCard` 加 `＋` 按钮 | 低 |
| `js/main.js` | `onSetPatternTransform` 中 scale 变化时调 `NS.ui.invalidatePatternThumb` | 低 |
| `js/ui.js` | 导出 `invalidatePatternThumb`（转发到 layer-stack） | 低 |

## 5. 性能预算

| 场景 | P50 | P95 | 测量点 | 判定 |
| --- | --- | --- | --- | --- |
| 侧栏刷新（N=20，全缓存） | < 50ms | < 120ms | `renderNow()` 前后 | 超 1.2 倍失败 |
| 首屏同步生成 3 张 | < 180ms | < 400ms | 同上 | 超 400ms 降为 1 张 |
| 单张空闲生成 | < 60ms | < 150ms | `capturePatternThumbnail` 内部 | 不得阻塞超 1 帧 |
| 缩放后失效重建 | < 60ms | < 150ms | 同上 | — |

**当前基线（改造前）**：N=20 时每次刷新 ≥ 20 × (渲染 10~30ms + 编码 5~15ms) ≈ **300~900ms**，是可感知卡顿。

| 指标 | 改造前 | 目标 |
| --- | --- | --- |
| 刷新耗时（N=20） | 300~900ms | < 50ms（全缓存命中） |
| `capturePatternThumbnail` 调用次数 | 20 | ≤ 3（首屏）+ 队列按需 |

## 6. 迁移与兼容

- 缓存为内存态，不持久化，刷新页面即重建。
- 无 `requestIdleCallback`（旧 Safari）→ `setTimeout` 兜底，行为略差但不阻塞。

## 7. 验收与风险

### 验收

| 编号 | 断言 |
| --- | --- |
| T1 | 连续调用 `renderNow()` 两次，第二次 `capturePatternThumbnail` 调用次数为 0（全缓存命中） |
| T2 | `thumbKey(item)` 在 `x/y/rotation` 变化时**不变**，在 `scale` 或 `svgSig` 变化时**改变** |
| T3 | `invalidatePatternThumb(id)` 后下一次 `renderNow()` 触发一次生成 |
| T4 | `patternThumbQueue` 首屏只同步消费前 3 项 |
| T5 | 图案层卡存在「＋」按钮，点击后触发文件选择（可用 spy 断言 `click` 被调用） |

### 风险

| 风险 | 缓解 | 兜底 |
| --- | --- | --- |
| 缓存键含 transform 导致频繁失效（总册 R3） | 键只含 `scale`，位移/旋转不失效 | 退化为仅 `svgSig` |
| 空闲生成时机不确定，用户看到长时间占位 | 首屏同步 3 张 + `timeout:400` 强制唤醒 | 降到 1 张，其余立即同步 |
| `pointer-events` 改动影响画布手势 | 见 03 册第 6 章 | 手测回归 |

## 附：待确认

| # | 事项 | 默认 |
| --- | --- | --- |
| Q1 | 首屏同步生成张数 | **3**（N≤3 时全同步，视觉无空白） |
| Q2 | 缩略图是否含位移（键是否含 x/y） | **不含**（见 2 章理由） |
| Q3 | 是否给图案缩略图加「选中高亮边框」 | **做**：复用 `.layer-card.selected` 已有样式 |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-30 | 初稿 |
