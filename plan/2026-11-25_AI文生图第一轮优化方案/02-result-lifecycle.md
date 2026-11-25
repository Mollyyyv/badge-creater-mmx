# 02 · 结果生命周期（落盘 · 校验 · 结果卡 · 快照溯源）

> 文档状态：v1.0（可评审）
> 定位：承接总册第 5.5、5.6、5.8 节的实现投影
> 范围：图片存储、TTL/LRU、灰度校验三态、结果列表恢复、结果卡操作、快照元数据；**不改应用代码**
> 与总册关系：总册 3.1 的 `ImageMeta / StoredResult / SnapshotAiMeta` 唯一实现映射

## 0. 结论先行

1. **图片从内存搬到磁盘**：现状 `Map` 无 TTL、重启即丢；磁盘 + sidecar JSON 才能做到刷新/重启可恢复。
2. **`is_valid` 必须是三态**：真实 Doubao 回 JPEG，pngjs 解不了却在 `catch` 里返回 `true`，导致「合规」徽章是假的；无法解码就显示「未校验」，不许冒充通过。
3. **结果区是「累积列表」不是「本次结果」**：现状每次生成先清空；改为本地引用 + 服务端元数据交集恢复。
4. **下载/放大是刚需**：生成一次 35–45s，用户必须能对比、保存、再看；卡片只有「矢量化 / 重生成」不够。
5. **快照要能回答来源**：提示词、模型、尺寸、阈值、时间五件套进 `aiMeta`，旧快照缺省 `null`。

## 1. 现状基线

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 存储 | `const imageStore = new Map()`，进程内 | `server/server.js:132` | 重启丢；无上限；无 TTL |
| 读取 | `GET /api/ai/image/:id` 直接返回 Map 值 | `server/server.js:440-445` | 无下载头；无 404 之外的过期语义 |
| 校验 | 仅 pngjs；非 PNG 直接 `is_valid:true` | `server/server.js:136-153` | 假合规 |
| 前端徽章 | `is_valid ? '合规 · 黑白线稿' : '校验异常'` | `js/ai.js:174-175` | 无法表达「未校验」 |
| 结果列表 | 每次 `innerHTML=''`，只保留本次 | `js/ai.js:164-167` | 上一批丢失，无法对比 |
| 单张重生成 | `generate(1)` 重跑整批 | `js/ai.js:183` | 不是单张替换 |
| 持久化 | 仅提示词存 localStorage | `js/ai.js:20`、`:272-283` | 结果不存，刷新即空 |
| 操作 | 只有「矢量化」「重生成」 | `js/ai.js:179-184` | 无下载、无放大、无删除 |
| 快照 | 只记录 `source` | `js/main.js:152`；`js/ui.js:1223` | 无法回溯提示词/模型/阈值 |
| 载入签名 | `loadSvg(text,name,source)` | `js/main.js:1996`、`:2190` | 无法携带元数据 |

## 2. 数据模型

### 2.1 图片记录（磁盘 sidecar）

```ts
interface ImageRecord {
  id: string;             // img_<base36 时间>_<6 位随机>
  file: string;           // <id>.png | <id>.jpg，仅文件名
  mime: 'image/png' | 'image/jpeg';
  bytes: number;          // 1..20_000_000
  width: number;
  height: number;
  created_at: string;     // ISO 8601，UTC
  provider: 'mock' | 'openai' | 'doubao';
  model: string;
  prompt: string;         // 用户原始输入（不含系统约束）
  prompt_used: string;    // 实际发送的完整提示词，≤360 字符
  size: '1024x1024' | '2048x2048';
  detail: 'simple' | 'standard' | 'rich';
  is_valid: boolean | null;
  color_ratio: number;    // 0..1
  note: string;
}
```

存储布局：

```
server/.cache/ai/
  img_m3k2p1_a8f3c2.jpg
  img_m3k2p1_a8f3c2.json
  ...
```

- 目录不存在时自动创建；`server/.gitignore` 增 `.cache/`。
- `id` 生成：`img_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`（6 位十六进制）。
- 扩展名按 MIME：PNG → `.png`，JPEG → `.jpg`。

### 2.2 对外元数据

`GET /api/ai/results?limit=20` 返回 `ImageMeta[]`，字段为 `ImageRecord` 去掉 `file`，并按 `created_at` 倒序。

### 2.3 前端引用

```ts
// localStorage['badge.aiResults']，最多 20 条
interface StoredResult {
  id: string;
  img_url: string;
  provider: string;
  model: string;
  prompt: string;
  size: string;
  detail: string;
  is_valid: boolean | null;
  created_at: string;
}
```

前端**不存** base64、不存 SVG；图片始终走 `/api/ai/image/:id`。

### 2.4 快照元数据

```ts
// 仅 params.source === 'ai-generate' 时写入
interface SnapshotAiMeta {
  prompt: string;
  provider: string;
  model: string;
  size: string;
  detail: string;
  vectorize: { threshold: number; auto: boolean; invert: boolean; preset: 'line' | 'clean' };
  generatedAt: string;
}
```

约束：`prompt ≤120`、`prompt` 不含系统约束（便于用户复用）；`generatedAt` 取生成完成时刻。

## 3. 关键流程

### 3.1 落盘（`store.save`）

| 步骤 | 做什么 | 实现要点 | 失败 |
| --- | --- | --- | --- |
| 1 | 生成 id | 时间 + 6 位随机 | 冲突则重试 1 次 |
| 2 | 写图片 | `fs.writeFileSync(tmp)` → `rename` 原子替换 | 磁盘满 → 500/10004 |
| 3 | 写 sidecar | JSON 先写 `.tmp` 再 rename | 失败删除已写图片 |
| 4 | 触发清理 | `cleanup()`：过期 + LRU | 清理失败只记日志，不影响返回 |
| 5 | 返回 | `ImageMeta` | — |

**上限**：200 张或 256MB，先按 `created_at` 升序删，直到满足两条上限；TTL 24h。
**清理时机**：进程启动一次 + 每次 `save` 后一次；清理过程同步但条目 ≤200，耗时 <20ms。

### 3.2 读取（`store.get` / `GET /api/ai/image/:id`）

| 步骤 | 做什么 | 实现要点 | 失败 |
| --- | --- | --- | --- |
| 1 | 校验 id | 正则 `/^img_[a-z0-9]+_[a-z0-9]{6}$/` | 404 |
| 2 | 读 sidecar | 不存在或损坏 → 404 | 404 |
| 3 | 读文件 | `fs.createReadStream` | 404 |
| 4 | 响应头 | `Content-Type`、`Cache-Control: public, max-age=3600`；`?download=1` 时加 `Content-Disposition: attachment; filename="ai-<id>.<ext>"` | — |

**安全**：id 白名单 + `path.join(CACHE_DIR, record.file)` 后再校验 `startsWith(CACHE_DIR)`，防路径穿越。

### 3.3 列表恢复（刷新/重启）

| 步骤 | 做什么 | 实现要点 | 失败 |
| --- | --- | --- | --- |
| 1 | 读 localStorage | JSON 解析失败 → `[]` | 静默 |
| 2 | `GET /api/ai/results?limit=20` | 失败 → 只显示本地引用并标「离线」 | toast 一次 |
| 3 | 取交集 | 本地 id ∈ 服务端 id | 缺失项移除 |
| 4 | 合并新结果 | 服务端有、本地无的补进列表 | — |
| 5 | 渲染 | 时间倒序 | 图片 onerror → 「已过期」占位 |

### 3.4 结果卡操作

| 操作 | 行为 | 实现要点 | 失败 |
| --- | --- | --- | --- |
| 点击缩略图 | 打开 lightbox | 大图 `img_url`，Esc/遮罩关闭 | 404 → 提示已过期 |
| 下载 | `<a download>` 指向 `?download=1` | 文件名由服务端给；前端不猜扩展名 | 404 → toast |
| 重生成 | 用该卡 `prompt/size/detail` 重发 1 张 | 新卡插入顶部；旧卡保留 | 失败只提示 |
| 删除 | 从列表移除引用 | 不删磁盘（TTL 管） | — |
| 清空列表 | 清空本地引用 | 保留磁盘 | 二次确认 |

### 3.5 灰度校验（`validate.js`）

| 步骤 | 做什么 | 判据 | 结果 |
| --- | --- | --- | --- |
| 1 | 识别格式 | 魔数 `89 50 4E 47` / `FF D8 FF` | 未知 → `is_valid=null`，note「无法解码」 |
| 2 | 解码 | pngjs / jpeg-js，同时得到 `width/height` | 失败 → `null` |
| 3 | 遍历像素 | 跳过 alpha<16 | — |
| 4 | 彩色判据 | `max(r,g,b)-min(r,g,b) > 30` 计为彩色 | — |
| 5 | 比例 | `colored/total`，保留 3 位 | `<0.01` → true；否则 false |
| 6 | 备注 | false 时 note「彩色像素占比 3.2%」 | — |

**为什么阈值仍是 30 / 1%**：与现状一致，避免引入新口径；真实线稿 JPEG 有压缩噪点，1% 容忍度已验证不误判（探针图 colorRatio=0，见 `baseline.md`）。

### 3.6 快照写入与展示

| 步骤 | 做什么 | 实现要点 | 失败 |
| --- | --- | --- | --- |
| 1 | 载入时记录 | `loadSvg(text,name,'ai-generate',aiMeta)` | 无 meta → null |
| 2 | 保存快照 | `captureParams()` 写 `aiMeta` | 非 AI 来源不写 |
| 3 | 详情渲染 | `ui.js` 增「生成信息」行 | 缺省「—」 |
| 4 | 应用快照 | 只读展示，不回填提示词框 | — |

展示格式：

```
生成信息：doubao / doubao-seedream-5-0-flash · 1024×1024 · standard · 阈值 142（自动）· 2026-11-25 22:40
提示词：盾牌纹样，中央五角星，两侧麦穗环绕
```

## 4. 文件级改动清单

### 现有文件

| 文件 | 改动 | 函数签名 | 风险 |
| --- | --- | --- | --- |
| `server/server.js` | 删除内存 Map；`/image/:id` 走 store；新增 `/api/ai/results`；`text2image` 落盘 | `serveImage(req,res,id)` | 中：注意 404/过期语义 |
| `server/package.json` | `jpeg-js` | — | 低 |
| `server/.gitignore` | 增 `.cache/` | — | 低 |
| `js/ai.js` | 结果累积、恢复、卡片操作、三态徽章 | `renderResults()` 重写 | 中：避免重复绑定 |
| `js/main.js` | `loadSvg/onFile` 增参、`state.aiMeta`、`captureParams` | `loadSvg(text,name,source,aiMeta)` | 中：旧调用兼容 |
| `js/ui.js` | 快照详情「生成信息」行 | `renderSnapshotDetail()` | 低 |
| `css/style.css` | 结果卡、横幅、lightbox | — | 低 |
| `index.html` | 结果区容器语义、lightbox 节点 | — | 低 |

### 新增文件

| 文件 | 核心 API | 说明 |
| --- | --- | --- |
| `server/ai/store.js` | `save`, `get`, `list`, `cleanup`, `CACHE_DIR` | 磁盘 + TTL + LRU |
| `server/ai/validate.js` | `validate(buffer, mime)` | 三态 + 彩色占比 + 尺寸 |

## 5. 性能与内存预算

| 场景 | P50 | P95 | 测量点 | 当前基线 |
| --- | --- | --- | --- | --- |
| 落盘 1 张（200KB–2MB） | 10ms | 50ms | `store.save` 内部计时 | 无（内存） |
| 读图 | 20ms | 50ms | `/image/:id` | 内存 <5ms |
| 列表 20 条 | 30ms | 100ms | `/results` | 无 |
| 清理（≤200 条） | 10ms | 30ms | 启动日志 | 无 |
| 磁盘占用 | — | 256MB | `du .cache/ai` | 无上限 |
| 内存 | — | 350MB | RSS | 无上限 |

## 6. 迁移与兼容

| 旧行为 | 新行为 | 措施 |
| --- | --- | --- |
| 内存图片重启即失 | 磁盘保留 24h | 旧 id 失效返回 404，前端移除卡片 |
| 无 `/results` | 新增 | 旧前端不调用，不影响 |
| `is_valid` 只 true/false | 增 null | 前端同批更新；旧缓存 JS 会把 null 当 true 显示绿色「合规」，属显示陈旧，强制刷新即可；不做版本协商 |
| 快照无 `aiMeta` | 可选字段 | 缺省 null |
| 结果列表每次清空 | 累积 | 首次升级本地无历史，自动为空 |

## 7. 验收与风险

### 验收

- S7：生成 → 刷新 → 卡片恢复；S8：重启后端 → 图片 200。
- S9：彩色 JPEG `false`、灰度 JPEG `true`、GIF `null` + 「未校验」。
- 下载文件名含 id 与正确扩展名。
- 删除/清空只影响列表，磁盘仍可访问（在 TTL 内）。
- 快照详情显示五件套；旧快照「—」。
- `node test-ai-store.cjs`、`test-ai-validate.cjs` 全过。

### 风险

| 风险 | 缓解 | 兜底 | Owner |
| --- | --- | --- | --- |
| 磁盘写满 | 256MB 上限 + 启动清理 | 报 10004 并提示清理 `.cache/ai` | B |
| sidecar 损坏 | 读失败当 404 | 前端移除卡片 | A |
| 旧缓存前端把 null 当合规 | 前后端同批发布；发版说明提醒强刷 | 强制刷新 | B |
| 图片 id 猜解 | 6 位随机 + 24h TTL | 后续加签名 | A |
| localStorage 超限 | 只存 20 条引用（约 10KB） | 超出丢最旧 | B |

## 8. 待主控确认

| # | 事项 | 默认 | 拍板人 |
| --- | --- | --- | --- |
| Q1 | TTL 24h 是否够演示 | 24h；可配 `AI_CACHE_TTL_H` | 主控 |
| Q2 | 旧缓存前端把 null 当 true | 接受（仅显示层面）；前后端同批发布，发版说明提醒强刷 | 主控 |
| Q3 | 删除卡片是否同时删磁盘 | 否，交给 TTL | 主控 |

## 附：与现有代码的对接锚点

| 位置 | 现状 | 本轮动作 |
| --- | --- | --- |
| `server/server.js:132-133` | `imageStore`、`imageSeq` | 删除，改 `store.save` |
| `server/server.js:136-154` | `validateGrayscale` | 移入 `validate.js`，加 JPEG 与 null |
| `server/server.js:346-351` | 生成后入 Map | 改落盘 |
| `server/server.js:440-445` | 读 Map | 改 `store.get` + 下载头 |
| `js/ai.js:26-30` | `ai.results` 内存数组 | 改持久化引用 |
| `js/ai.js:128` | 结果映射 | 增 provider/model/created_at |
| `js/ai.js:164-188` | 渲染并清空 | 累积渲染 + 卡片操作 |
| `js/main.js:152` | `source` | 同层增 `aiMeta` |
| `js/main.js:1996`、`:2190` | `loadSvg/onFile` | 增第 4 参 |
| `js/ui.js:1223` | 素材来源行 | 增生成信息行 |
