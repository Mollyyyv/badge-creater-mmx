# 02 · 后端（图片直传矢量化端点）

> 文档状态：v1.0 草案（可评审）
> 定位：承接总册第 5.3 章的后端可实现投影
> 范围：只定义后端端点、读体方式、复用边界、验收；**本文件不改任何应用代码**
> 与总册关系：总册第 3 章请求/响应契约的唯一后端实现

## 0. 结论先行

1. 不复制矢量化算法，`server/ai/vectorize.js` 的 `run(buffer, opts)` 是唯一真源，新端点只是它的调用方。
2. 唯一硬骨头：`readJsonBody` 有 2MB 上限，装不下 base64；新增 `readRawBody(req, maxBytes)` 按字节读体。
3. 端点 `POST /api/ai/vectorize-image` 与旧 `/api/ai/vectorize` 共享 `10004` 错误码语义，前端零学习成本。

## 1. 现状基线

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 读 JSON 体 | 2MB 上限，字符串拼接 | `server/server.js:89 readJsonBody` | base64 大图装不下 |
| 矢量化纯函数 | `run(buffer, opts)` 已封装 | `server/ai/vectorize.js:105` | 可复用，无需改 |
| 魔数嗅探 | `sniff(buf)` 支持 png/jpeg | `server/ai/vectorize.js:28` | 可复用 |
| 旧端点 | 只认 `imageId` | `server/server.js:206 vectorizeImage` | 本地文件无 id |

## 2. 数据模型（后端）

### 2.1 请求映射（总册 3.1 → 后端）

```js
// 新端点入参
{
  mime: 'image/png' | 'image/jpeg',
  data: '<base64 bytes, no prefix>',
  autoThreshold?: boolean,
  threshold?: number,
  invert?: boolean,
  preset?: 'line' | 'clean',
}
```

后端把 `{ data, mime, autoThreshold, threshold, invert, preset }` 原样映射到 `run(Buffer.from(data,'base64'), opts)` 的 `opts`（`mime` 用于 `sniff` 兜底，实际以魔数为准）。

### 2.2 与总册字段映射

| 总册字段 | 后端变量 | 规则 |
| --- | --- | --- |
| `mime` | `payload.mime` | 透传给 `run`，仅作 sniff 失败兜底 |
| `data` | `Buffer.from(payload.data,'base64')` | 解码失败 → 400 |
| 其余 opts | `payload.*` | 与现有 `vectorizeImage` 一致 |

## 3. 关键流程

### 3.1 `readRawBody(req, maxBytes)`

| 步骤 | 做什么 | 实现要点 | 失败降级 |
| --- | --- | --- | --- |
| 1 | 累计 Buffer 分块 | 用数组收 chunk，累计 byte 数 | — |
| 2 | 超限检测 | 累计 > `maxBytes` → `req.destroy()` + reject「请求体过大」 | 413 响应 |
| 3 | 返回 Buffer | `Buffer.concat(chunks)` | — |

> 与现有 `readJsonBody` 并存，不替换（旧端点/文生图仍需字符串 JSON）。

### 3.2 `vectorizeImageRaw` 流程

| 步骤 | 做什么 | 实现要点 | 失败降级 |
| --- | --- | --- | --- |
| 1 | `readRawBody(req, 28MB)` | 上限 = 20MB 图 × 4/3 base64 余量 | 超限 → 413 |
| 2 | `JSON.parse` | 体转对象 | 坏 → 400 |
| 3 | `Buffer.from(data,'base64')` | 校验非空且 `≤ 20MB` | 空/超限 → 422 `10004` |
| 4 | `run(buffer, opts)` | 复用纯函数 | 抛错 → 422，msg 透传 |

### 3.3 阈值/重试（与现有矢量化完全一致）

无需新阈值表；`run()` 内部已处理 Otsu/手动/反相/预设。

## 4. 文件级改动清单

### 现有文件

| 文件 | 改动 | 函数签名 | 风险 |
| --- | --- | --- | --- |
| `server/server.js` | 新增 `readRawBody`；新增 `vectorizeImageRaw`；路由注册 | `vectorizeImageRaw(req,res)` | 低（全新函数） |
| `server/ai/vectorize.js` | **不改** | `run(buffer, opts)` 复用 | 无 |

### 新增文件

| 文件 | 核心 API | 说明 |
| --- | --- | --- |
| `test-ai-vectorize.cjs` | 调用 `server/ai/vectorize` 直测 png/jpeg | 见总册第 6 章 |

## 5. 性能与内存预算

| 场景 | 预算 | 降级档位 |
| --- | --- | --- |
| 体大小 | ≤ 28MB | 超限 413，不整段缓冲（分块累计后即判） |
| 解码后原图 | ≤ 20MB（`MAX_IMAGE_BYTES`） | 超限 422 |
| 矢量化耗时 | P50 < 600ms / P95 < 2000ms | `run` 内部 vtracer 已 simplify |

## 6. 迁移与兼容

- 旧 `/api/ai/vectorize` 行为不变；新端点为增量，不迁移旧数据。
- `aiStore` 不参与新端点（本地图不落盘），避免占用 AI 缓存额度、避免 `id` 白名单复杂度。
- 错误码复用 `10004`，前端 `ai.js` 现有的 `d.code !== 0` 分支天然兼容。

## 7. 验收与风险

### 7.1 验收（可测）

1. `node test-ai-vectorize.cjs`：png 与 jpeg 各返回合法 `<svg`，paths ≥ 1。
2. `curl -X POST /api/ai/vectorize-image` 用 png base64 → `code:0`，`data.svg` 非空。
3. 传 base64 垃圾 → 400；传非图片魔数 → 422「不支持格式」；传 >20MB（压缩后）→ 422。
4. 传 `preset:'clean'` → `data.preset === 'clean'`；传 `invert:true` → `data.invert === true`。

### 7.2 风险表

| 编号 | 风险 | P | I | 分数 | 缓解 | Owner |
| --- | --- | --- | --- | --- | --- | --- |
| B1 | base64 膨胀撞上限 | 高 | 高 | 9 | `readRawBody` 28MB；前端 18MB 预拦 | 后端 |
| B2 | 同步 `run` 阻塞事件循环 | 中 | 低 | 2 | vtracer 单图毫秒~秒级，现有文生图已接受 | 后端 |

## 8. 待主控确认

- 无。上限 20MB 沿用 `MAX_IMAGE_BYTES`，未新拍板。

## 附：对接锚点速查

| 锚点 | 位置 |
| --- | --- |
| `readJsonBody` | `server/server.js:89` |
| 旧 `vectorizeImage` | `server/server.js:206` |
| 路由表 | `server/server.js:296-317` |
| `run` | `server/ai/vectorize.js:105` |
| `sniff` | `server/ai/vectorize.js:28` |
| `MAX_IMAGE_BYTES` | `server/ai/store.js:18` |

> 变更记录：v1.0 初稿（2026-11-26）。
