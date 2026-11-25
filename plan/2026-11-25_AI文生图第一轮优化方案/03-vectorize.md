# 03 · 矢量化（自动阈值 · 反相 · 预设 · 竞态 · 统计）

> 文档状态：v1.0（可评审）
> 定位：承接总册第 5.7 节的实现投影
> 范围：Otsu 阈值、反相、vtracer 预设、请求令牌、加载态、统计与验收；**不改应用代码**
> 与总册关系：总册 3.1 的 `VectorizeRequest / VectorizeResponse` 唯一实现映射

## 0. 结论先行

1. **阈值默认自动**：现状固定 128，光照明暗/JPEG 压缩不同的图会断线或糊成块；Otsu 先给一个可用起点，用户再微调。
2. **必须支持反相**：模型可能输出「黑底白线」，直接矢量化会得到一整块黑色背景，进入 SDF 就是实心徽章；反相是一键兜底。
3. **竞态必须消灭**：现状防抖 260ms 但没有取消，快速拖滑杆会出现「后发先至」，预览与阈值对不上；用序号 + AbortController。
4. **加载中不能点确认**：现状首次请求未回时点「确认」只会 toast「请先完成矢量化」，用户以为坏了。
5. **预设只做两档**：`line`（默认，保线）与 `clean`（去碎屑、强简化）；更多参数留第二轮，避免把 vtracer 调参面板搬给用户。

## 1. 现状基线

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 阈值 | 固定 128 作默认，滑杆 1–254 | `js/ai.js:199-200` | 无自动；黑底图无解 |
| 参数 | `filterSpeckle:4`、`cornerThreshold:60`、`pathPrecision:2`、`simplify:1.5` 写死 | `server/server.js:157-168` | 无预设；复杂线稿易断/易碎 |
| 防抖 | 260ms `setTimeout` | `js/ai.js:238-242` | 无取消，响应乱序 |
| 加载态 | 无；预览区直接替换 `src` | `js/ai.js:218-236` | 用户不知道是否在算 |
| 确认 | 仅判 `currentSvg` 非空 | `js/ai.js:251-256` | 加载中可点；旧结果可能被当新结果 |
| 反相 | 无 | — | 黑底线稿不可用 |
| 统计 | 无 | — | 用户不知道阈值/路径数/耗时 |
| 错误 | toast「矢量化失败」 | `js/ai.js:229`、`:234` | 无原因、无恢复建议 |

## 2. 数据模型

```ts
type Preset = 'line' | 'clean';

interface VectorizeOptions {
  threshold?: number;       // 1..254；提供且未给 autoThreshold → 手动
  autoThreshold?: boolean;  // 默认 true
  invert?: boolean;         // 默认 false
  preset: Preset;           // 默认 line
}

interface VectorizeResult {
  svg: string;              // 以 <svg 开头，含 viewBox
  threshold_used: number;   // 1..254
  auto: boolean;            // 本次是否自动
  invert: boolean;
  preset: Preset;
  paths: number;            // <path 计数
  ms: number;               // vtracer 耗时
}
```

### 2.1 预设参数表（唯一真源，`server/ai/vectorize.js`）

| 参数 | `line`（默认） | `clean` | 理由 |
| --- | --- | --- | --- |
| `clustering` | `bw` | `bw` | 线稿只有黑白 |
| `mode` | `spline` | `spline` | 曲线更贴合手绘/徽章 |
| `binaryThreshold` | 计算值 | 计算值 | Otsu 或手动 |
| `filterSpeckle` | 4 | 12 | clean 去掉 JPEG 噪点碎屑 |
| `cornerThreshold` | 60 | 90 | clean 更平滑 |
| `colorPrecision` | 6 | 6 | 黑白无需更高 |
| `pathPrecision` | 2 | 1.5 | clean 更小的路径 |
| `simplify` | 1.5 | 2.5 | clean 更强简化 |

### 2.2 Otsu 阈值规则

| 步骤 | 规则 |
| --- | --- |
| 1 | 解码为 RGB，透明像素按白（255）处理 |
| 2 | 灰度 `gray = round(0.299R + 0.587G + 0.114B)` |
| 3 | 256 桶直方图，归一化 |
| 4 | 遍历 t=1..254，最大化类间方差 `w0*w1*(μ0-μ1)²` |
| 5 | 若直方图单峰（最大类间方差 < 1e-6）→ 回退 128，`auto=false` |
| 6 | 结果 clamp 到 [32, 224]，避免全黑/全白 |
| 7 | 记录 `threshold_used` 返回 |

**反相**：在灰度阶段 `gray = 255 - gray`，再算阈值/矢量化；其余不变。返回 `invert:true`，前端按钮高亮。

## 3. 关键流程

### 3.1 打开弹窗与首次矢量化

| 步骤 | 做什么 | 实现要点 | 失败 |
| --- | --- | --- | --- |
| 1 | 建弹窗 | 默认 `auto=true, invert=false, preset='line'` | — |
| 2 | 禁用确认 | `currentSvg=''`，按钮 `disabled` | — |
| 3 | 发请求 | `vecSeq=1`，`autoThreshold:true` | 失败 → 预览区错误态 + 重试按钮 |
| 4 | 渲染 | 预览图 + 统计行 | SVG 解析失败 → 错误态 |
| 5 | 启用确认 | `seq===latest` 且 SVG 非空 | — |

### 3.2 手动调阈值

| 步骤 | 做什么 | 实现要点 | 失败 |
| --- | --- | --- | --- |
| 1 | 拖动滑杆/输入 | 200ms 防抖 | — |
| 2 | 切手动 | `autoThreshold=false`，显示「手动」 | — |
| 3 | 发请求 | `seq++`；abort 上一请求 | abort 不提示错误 |
| 4 | 响应 | 仅 `seq===latest` 才渲染 | 旧响应丢弃 |
| 5 | 统计 | 「阈值 156（手动）· 5 条路径 · 118ms」 | — |

### 3.3 切自动 / 反相 / 预设

| 操作 | 行为 | 失败 |
| --- | --- | --- |
| 点「自动」 | `autoThreshold=true`，滑杆置灰并显示服务端返回值 | 回退手动 |
| 勾「反相」 | 立即重算（同一序号机制） | 保持原预览 |
| 切 `clean` | 立即重算 | 保持原预览 |

### 3.4 确认载入

| 步骤 | 做什么 | 实现要点 | 失败 |
| --- | --- | --- | --- |
| 1 | 校验 | `seq===latest && svg` 且按钮未禁用 | 提示「请等待当前预览完成」 |
| 2 | 关闭弹窗 | 清理 abort/定时器 | — |
| 3 | 载入 | `handlers.onFile(svg,'AI生成线稿.svg','ai-generate',aiMeta)` | 沿用 `loadSvg` 的解析失败 toast |
| 4 | 提示 | 「已载入 AI 线稿 SVG，开始渲染」 | — |

**载入兼容性**：`loadSvg` 只保留深色填充路径（`js/main.js:2011`）；vtracer `bw` 输出为黑色 `<path>`，白底不产生深色路径；若出现黑底（未反相），会出现一个覆盖全图的黑色 path，用户可用「反相」修复。

## 4. 文件级改动清单

### 现有文件

| 文件 | 改动 | 函数签名 | 风险 |
| --- | --- | --- | --- |
| `server/server.js` | `/vectorize` 改调 `vectorize.run`；解析新参数 | `vectorizeImage(req,res)` | 低 |
| `js/ai.js` | 弹窗重写：序号、abort、加载态、统计、自动/反相/预设、确认门控 | `openVectorize(result)` | 中：弹窗逻辑集中，注意解绑 |
| `index.html` | 弹窗结构（若改为模板节点） | — | 低 |
| `css/style.css` | 加载骨架、统计行、分段控件 | — | 低 |

### 新增文件

| 文件 | 核心 API | 说明 |
| --- | --- | --- |
| `server/ai/vectorize.js` | `otsuThreshold(gray)`；`toGray(buffer,mime)`；`run(buffer,opts) → VectorizeResult` | 纯函数可单测 |

## 5. 性能与预算

| 场景 | P50 | P95 | 测量点 | 当前基线 |
| --- | --- | --- | --- | --- |
| Otsu（1024） | 5ms | 15ms | 单测 | — |
| vtracer 1024 `line` | 150ms | 800ms | `ms` 字段 | 100–155ms（4 次） |
| vtracer 2048 `line` | 500ms | 2500ms | 同上 | 未测 |
| 端到端（含传输） | 200ms | 1200ms | 点击 → 预览 | — |
| SVG 体积 1024 | 15KB | 60KB | `svg.length` | 12–18KB |

**降级**：1024 超过 2s → 提示「当前图较复杂，建议用 clean 预设」；超过 5s → 中止并 toast，不改参数重试。

## 6. 迁移与兼容

| 旧请求 | 新行为 | 措施 |
| --- | --- | --- |
| `{imageId, threshold}` | 视为手动阈值 | `autoThreshold` 缺省 → false |
| `{imageId}` | 默认自动 | `autoThreshold=true` |
| 响应只有 `{svg}` | 增字段 | 纯增量，旧前端忽略 |
| 默认参数 128 | 自动阈值 | 旧前端不传 threshold 时会变自动；文档标注 |

## 7. 验收与风险

### 验收

- S10：快速拖动 10 次，最终预览 = 最后阈值；加载中确认按钮 `disabled`。
- Otsu：合成图（白底 235、线条 20、30% 抗锯齿过渡）阈值 ∈ [90,170]；单峰图回退 128。
- 确定性：同一输入 + 同一参数跑 2 次，SVG 字符串全等。
- 反相：同一图正/反两次，`threshold_used` 可不同，但输出路径数差异 ≤20%。
- 载入：确认后 `state.svgName === 'AI生成线稿.svg'`，`state.svgSource === 'ai-generate'`，控制台 0 error。
- 单测 `node test-ai-vectorize.cjs` 6 用例全过。

### 风险

| 风险 | 缓解 | 兜底 | Owner |
| --- | --- | --- | --- |
| Otsu 在低对比/大面积留白图失准 | clamp [32,224] + 显示阈值 + 可手动 | 手动 128 + 反相 | C |
| 复杂图路径过多导致 SDF 慢 | 统计行 >30 条路径提示换 clean | 调高阈值/重生成 | C |
| 黑底线稿未反相直接载入 | 载入前若检测到「暗像素占比 >60%」提示反相 | 用户手动反相 | B |
| SVG 过大导致 data URL 卡顿 | >2MB 提示并禁用确认 | 用 clean 预设 | B |

> 「暗像素占比 >60% 提示反相」为【建议】，实现方可在 P1 顺带做，不阻塞验收。

## 8. 待主控确认

| # | 事项 | 默认 | 拍板人 |
| --- | --- | --- | --- |
| Q1 | 是否暴露 `filterSpeckle` 滑杆 | 不暴露，只给 line/clean | 主控 |
| Q2 | 是否做自动裁边 | 第二轮 | 主控 |
| Q3 | 反相默认值 | 关闭 | 主控 |

## 附：与现有代码的对接锚点

| 位置 | 现状 | 本轮动作 |
| --- | --- | --- |
| `server/server.js:157-168` | `vectorize(buffer,threshold)` | 移入 `vectorize.js`，增 Otsu/反相/预设 |
| `server/server.js:367-379` | `/vectorize` 路由 | 解析新参数，返回统计 |
| `js/ai.js:191-265` | `openVectorize` | 序号 + abort + 加载态 + 统计 + 门控 |
| `js/ai.js:238-249` | 防抖 | 保留 200ms，增 abort 与 seq |
| `js/ai.js:231` | data URL | 保留；>2MB 提示 |
