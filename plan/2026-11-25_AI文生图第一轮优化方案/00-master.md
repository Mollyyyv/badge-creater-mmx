# AI 文生图第一轮优化 · 完整解决方案（总册）

> 版本：v1.0（2026-11-25）
> 决策基线：主控已拍板「包2 闭环包」范围；真实 Doubao 已完成 3 次探针调用
> 适用仓库：`C:\Users\mumuxi\Desktop\徽章生成器-伪3D`（原生 HTML/CSS/JS + Node 代理后端，无框架）
> 文档关系：本册是唯一真源；`01/02/03` 分册只补充细节，不改本册字段语义；冲突以本册为准。
> 边界：本方案只做设计，不改任何应用代码。

## 0. 一页结论

**现状本质一句话**：链路能跑通，但「上游批量参数无效、提示词把主体压没了、真实 JPEG 不做校验、结果只存在内存、矢量化不可控」五件事叠加，导致用户拿不到可用线稿、拿到了也留不住。

**目标一句话**：把「输入描述 → 生成 → 挑选 → 矢量化 → 加载到画布 → 快照溯源」做成一条**可取消、可恢复、可复现**的闭环，单张生成 P95 ≤ 90s，5 条基准提示词主体命中 ≥ 4/5。

**落地顺序**（总 6.5 人日，含 QA 1 人日）：

| 阶段 | 内容 | 周期 | 人日 |
| --- | --- | --- | --- |
| P0 止血 | 提示词架构、上游超时/取消、真实批量、额度与模型诚实 | 2.5 天 | 2.5 |
| P1 闭环 | 图片落盘与恢复、合规三态、结果卡操作、矢量化可控、快照元数据 | 3 天 | 3.0 |
| P2 收口 | 全量测试、真实基准回归、文档与帮助文案同步 | 1 天 | 1.0 |

**探针结论（【事实】，2026-11-25 实测）**：真实 Doubao 调用成功（37.5s/张，b64 JPEG）；`batch=2` 只返回 1 张，`n` 被上游忽略；约束前置时主体完全丢失（出云纹/山景），主体前置时一次命中盾牌+五角星+麦穗；矢量化 1024 图 100–155ms。

## 1. 目标、非目标与成功标准

### 1.1 目标

| # | 目标 | 用户可见结果 |
| --- | --- | --- |
| G1 | 提示词架构改为「主体前置、约束后置、显式禁止外框/文字」 | 输入「盾牌五角星麦穗」得到盾牌五角星麦穗，而不是云纹或山景 |
| G2 | 上游超时可兜底、请求可取消、按钮状态必复位 | 等 2 分钟也不会永远卡在「生成中…」；点「取消」立即恢复 |
| G3 | 「生成数量」真实生效 | 选 2 张就得到 2 张，先完成先上卡，取消后剩余不再发 |
| G4 | 模型与额度状态诚实 | 未配置的模型在选择器里直接标灰；mock 结果有「内置示例」横幅；额度用尽按钮禁用 |
| G5 | 结果可留存、可比较、可下载、可放大 | 刷新页面/重启后端后结果还在；能下载 PNG、能放大看线条 |
| G6 | 合规校验不撒谎 | 真实彩色图标红「校验异常」，无法解码标「未校验」，不再一律绿色「合规」 |
| G7 | 矢量化可自动、可反转、无竞态 | 默认自动阈值；黑底线稿一键反相；快速拖滑杆只显示最新结果 |
| G8 | 快照可溯源 | 快照详情能看到提示词、模型、尺寸、阈值、生成时间 |

### 1.2 非目标

- **不做** img2img / 参考图上传 / 图生图。
- **不做** 多 provider 同时配置与前端修改模型名（仍由 `server/.env` 决定）。
- **不做** SSE / 流式进度 / WebSocket（第一轮用「已用时长 + 取消」替代）。
- **不做** 云端同步、账号体系、RAG 推荐。
- **不做** 批量导出队列、整套徽章一次性出图。
- **不做** 自动裁边、去背景、断线修复、线宽归一化等图像后处理算法（第二轮）。
- **不做** 用 LLM 改写/优化提示词。
- **不做** 多用户鉴权与公网部署加固（第一轮只做本机绑定）。

### 1.3 成功标准

统一基准：1024×1024、Doubao（`.env` 已配置）、`detail=standard`。

| # | 标准 | 判定 |
| --- | --- | --- |
| S1 | 5 条主体提示词各生成 1 张，人工评分「主体齐全 + 无外框 + 无文字」 | ≥ 4/5 |
| S2 | 3 条对抗提示词（彩色写实 / 3D 金属 / 带文字外框） | 3/3 仍为白底线稿且无外框文字 |
| S3 | 选 2 张生成 | 产生 2 个独立请求；先完成先上卡；取消后第 2 个不再发出 |
| S4 | 上游假死（sleep 130s） | 120s 返回 504/10003；前端按钮 1s 内复位 |
| S5 | 用户点「取消」 | 500ms 内请求中止，状态栏恢复「就绪」，不产生结果卡 |
| S6 | `AI_DAILY_LIMIT=1` 用完后 | 生成按钮禁用；直接 POST 返回 429/10001 |
| S7 | 生成 1 张后刷新页面 | 结果卡恢复 ≥ 1 张，图片可访问 |
| S8 | 重启 `server.js` 后访问旧结果 | 图片仍可访问（磁盘留存） |
| S9 | 真实彩色 JPEG / 灰度 JPEG / 未知格式 | `is_valid=false / true / null`，UI 分别为「校验异常 / 合规 / 未校验」 |
| S10 | 矢量化滑杆快速拖动 10 次 | 最终预览对应最后一次阈值；确认按钮在加载中禁用 |
| S11 | 保存 AI 快照 | 详情显示提示词、模型、阈值；旧快照显示「—」不报错 |
| S12 | 全量测试 | 单测 100% 通过、冒烟 8/8、控制台 0 error |

## 2. 总体架构

### 2.1 分层

```
┌─────────────────────────────────────────────────────────────┐
│ Browser                                                      │
│  index.html  AI 模块（模型/提示词/尺寸/细节/数量/结果区）      │
│  js/ai.js   状态机：生成队列 · 取消 · 结果持久化 · 矢量化弹窗   │
│  localStorage: badge.aiPrompt, badge.aiResults                │
└───────────────┬─────────────────────────────────────────────┘
                │ fetch JSON（同源）
┌───────────────▼─────────────────────────────────────────────┐
│ Node server（server/server.js 只管路由与静态托管）             │
│  server/ai/prompt.js     提示词组装 · 长度校验 · detail 映射   │
│  server/ai/providers.js  mock/openai/doubao · url|b64 归一化  │
│                          · AbortSignal.timeout(120s)          │
│  server/ai/validate.js   PNG/JPEG 解码 · 彩色占比 · 三态       │
│  server/ai/store.js      磁盘缓存 · TTL 24h · LRU 200 张/256MB │
│  server/ai/vectorize.js  Otsu 阈值 · 反相 · 预设 · vtracer     │
└───────────────┬─────────────────────────────────────────────┘
                │ HTTPS
┌───────────────▼─────────────────────────────────────────────┐
│ 火山方舟 Ark / OpenAI 兼容 images/generations                 │
└─────────────────────────────────────────────────────────────┘
```

### 2.2 关键设计决策

| 决策 | 选择 | 理由 |
| --- | --- | --- |
| 提示词顺序 | 主体在前，风格/构图/禁止在后 | 探针实测：约束前置时主体丢失（云纹、山景），主体前置一次命中 |
| 负面词 | 并入正向文本的【禁止】段 | Ark 与 gpt-image-1 均无 negative_prompt 参数；`NEGATIVE_PROMPT` 目前是死代码 |
| 批量 | 前端顺序发 N 次单图请求（N≤2） | 实测 `n=2` 只回 1 张；前端循环才能逐张上卡、逐张取消 |
| 超时 | 服务端 120s AbortSignal + 前端可取消 | 实测 37.5s/张；120s 留 3 倍余量，避免慢请求被误杀 |
| 图片存储 | 磁盘 `.cache/ai/<id>.<ext>` + sidecar JSON | 内存 Map 重启即丢，且无上限会吃内存 |
| 合规校验 | 新增 `jpeg-js` 解码，三态 `true/false/null` | 真实返回 JPEG，pngjs 解不了却返回 `is_valid:true`，属于假合规 |
| 阈值 | 服务端 Otsu，客户端可切手动 | 单一实现可单测；前端只传意图，不搬算法 |
| 绑定地址 | 默认 `127.0.0.1`，`HOST=0.0.0.0` 显式开放 | 当前 `listen(PORT)` 全网卡可调，局域网可白嫖额度 |
| 前端技术 | 继续原生 JS，不引入框架 | 仓库既有风格；本轮改动集中在 `js/ai.js` 与 `server/ai/*` |
| 快照字段 | `params.aiMeta` 可选，旧快照缺省 null | 不改快照顶层结构，向前兼容 |

### 2.3 运行时数据流（一次生成）

```
点击「开始生成」
  → ai.js 读 prompt/size/detail/model，校验非空与长度
  → 对第 i 张（i=1..N）：fetch /api/ai/text2image（单图）
      → server 校验参数 → quota 预检 → pickProvider（未配置直接 400，不回退 mock）
      → prompt.js 组装 prompt_used
      → providers.js 调用上游（120s 超时）
      → 归一化 b64/url → validate.js 解码 + 彩色占比
      → store.js 落盘 + 元数据
      → 返回 data[i] + prompt_used + quota + elapsed_ms
  → ai.js 立即渲染一张卡，更新「已用 12.3s / 额度 7/10」
  → 全部完成或用户取消 → 状态复位
```

## 3. 数据契约（唯一真源）

### 3.1 TypeScript 接口

```ts
/** 生成请求（POST /api/ai/text2image） */
interface Text2ImageRequest {
  model: 'doubao-image' | 'openai' | 'mock'; // 必填；未知值 400/10002
  prompt: string;        // 1..120 字符（trim 后），单位：字符
  size: '1024x1024' | '2048x2048'; // 必填；其他 400/10005
  detail: 'simple' | 'standard' | 'rich'; // 默认 standard
  batch?: 1;             // 兼容旧客户端；服务端固定按 1 处理，>1 时回显 batch_ignored=true
}

/** 生成结果项 */
interface ImageItem {
  id: string;            // img_<base36 时间>_<6 位随机>
  img_url: string;       // /api/ai/image/<id>
  mime: 'image/png' | 'image/jpeg';
  bytes: number;         // 1..20_000_000
  width: number;         // 实测像素
  height: number;
  is_valid: boolean | null; // null = 无法解码，未校验
  color_ratio: number;   // 0..1，彩色像素占比，保留 3 位
  note: string;          // 校验说明，空串表示正常
}

interface Text2ImageResponse {
  code: 0;
  msg: 'success';
  provider: 'mock' | 'openai' | 'doubao'; // 实际执行者
  model: string;         // 上游模型标识
  fallback: boolean;     // 第一轮恒为 false；未配置直接报错，不再静默回退
  elapsed_ms: number;
  prompt_used: string;   // 实际发送给上游的完整提示词（只读展示）
  data: ImageItem[];     // 长度恒为 1
  quota: QuotaInfo;
}

interface QuotaInfo { today_used: number; today_limit: number; remain: number; }

/** 图片元数据（GET /api/ai/results） */
interface ImageMeta {
  id: string; img_url: string; mime: string; bytes: number;
  width: number; height: number;
  is_valid: boolean | null; color_ratio: number; note: string;
  prompt: string; provider: string; model: string;
  size: string; detail: string;
  created_at: string;    // ISO 8601
}

/** 矢量化请求 */
interface VectorizeRequest {
  imageId: string;         // /^img_[a-z0-9]+_[a-z0-9]{6}$/，缺失 404/10004
  threshold?: number;      // 1..254；提供且未给 autoThreshold 时视为手动
  autoThreshold?: boolean; // 默认 true
  invert?: boolean;        // 默认 false
  preset?: 'line' | 'clean'; // 默认 line
}

interface VectorizeResponse {
  code: 0;
  data: {
    svg: string;
    threshold_used: number; // 1..254
    auto: boolean;
    invert: boolean;
    preset: 'line' | 'clean';
    paths: number;          // SVG 中 <path> 数量
    ms: number;             // vtracer 耗时
  };
}

/** 前端 localStorage：badge.aiResults，最多 20 条 */
interface StoredResult {
  id: string; img_url: string; provider: string; model: string;
  prompt: string; size: string; detail: string;
  is_valid: boolean | null; created_at: string;
}

/** 快照扩展：params.aiMeta（仅 source=ai-generate 时存在） */
interface SnapshotAiMeta {
  prompt: string;
  provider: string;
  model: string;
  size: string;
  detail: string;
  vectorize: { threshold: number; auto: boolean; invert: boolean; preset: 'line' | 'clean' };
  generatedAt: string;    // ISO 8601
}
```

### 3.2 唯一真源与唯一入口

- **提示词唯一真源**：`server/ai/prompt.js` 的 `assemblePrompt()`。前端**不得**再拼约束词（删除 `js/ai.js` 的 `styleHint`），只传 `prompt + detail`。
- **图片唯一真源**：`server/.cache/ai/`。前端 `localStorage` 只存引用（id/url/meta），不存 base64。
- **校验唯一真源**：`server/ai/validate.js`。前端不自行判定合规。
- **矢量化唯一入口**：`POST /api/ai/vectorize`。前端不搬 Otsu/vtracer。
- **快照写入唯一入口**：`captureParams()`；`aiMeta` 只在此处生成。

### 3.3 约束表

| 字段 | 约束 | 校验失败处理 |
| --- | --- | --- |
| `prompt` | trim 后 1..120 字符 | 空或超长 → 400/10002，附 `limits.max_prompt` |
| `size` | 枚举 `1024x1024` / `2048x2048` | 400/10005 |
| `detail` | 枚举三值 | 非法 → 400/10002 |
| `model` | 枚举三值 | 非法 → 400/10002（**不再**回退默认 provider） |
| `batch` | 仅接受 1；>1 忽略并回显 `batch_ignored` | 不报错（兼容旧前端） |
| `threshold` | 整数 1..254 | 越界 → clamp 到 [1,254] |
| `autoThreshold` | bool | 缺省 true；与 `threshold` 同给时以 `autoThreshold` 为准 |
| `invert` | bool | 缺省 false |
| `preset` | `line` / `clean` | 非法 → 400/10002 |
| `imageId` | `/^img_[a-z0-9]+_[a-z0-9]{6}$/` | 不匹配或查无 → 404/10004 |
| `limit`（results） | 1..50，默认 20 | 越界 → clamp |
| 单图字节 | ≤ 20MB | 超限不落盘，500/10004 |
| 缓存 | ≤200 张且 ≤256MB，TTL 24h | 写入时按最旧删除，启动时清理过期 |

### 3.4 旧数据迁移

| 旧字段/旧行为 | 新字段/新行为 | 规则 |
| --- | --- | --- |
| `localStorage.badge.aiPrompt`（≤500） | 上限 120 | 读取时超长截断到 120 并 toast 一次；保留原值不删 |
| 无 `badge.aiResults` | `StoredResult[]` | 首次为空数组，不迁移 |
| 旧快照 `params.source` | 不变 | 继续展示「素材来源」 |
| 旧快照无 `params.aiMeta` | `aiMeta = null` | 详情显示「—」，不报错 |
| 旧客户端 `batch>1` | 服务端按 1 处理 | 响应附 `batch_ignored: true` |
| 旧矢量化只传 `threshold` | `autoThreshold` 默认 false（因提供了 threshold） | 行为与旧版一致（手动阈值） |
| 旧前端显示「合规 · 黑白线稿」 | 三态文案 | `null` → 「未校验」；`false` → 「校验异常」 |
| 旧 `provider` 静默回退 mock | 未配置直接 400/10003 | 避免 mock 冒充真实结果 |

## 4. 关键管线

### 4.1 生成单张

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 参数校验 | prompt 长度、size/detail/model 枚举 | 400/10002、400/10005，不消耗额度 |
| 2 | 额度预检 | `quotaInfo().remain < 1` | 429/10001，返回 quota |
| 3 | 选 provider | 未配置 → 400/10003；**不**回退 mock | 前端提示「未配置，请在 server/.env 填写」 |
| 4 | 组装提示词 | `assemblePrompt(model, prompt, detail)` | 组装异常 500/10003 |
| 5 | 调上游 | `AbortSignal.timeout(120000)` | 超时 504/10003；5xx 502/10003 |
| 6 | 归一化 | `b64_json` 或 `url` 下载，统一为 Buffer | 无图 422/10004 |
| 7 | 校验 | `validate(buffer, mime)` → 三态 | 解码失败 `is_valid=null`，不拦截 |
| 8 | 落盘 | store.save(record) | 磁盘失败 500/10004 |
| 9 | 计额度 | 按成功图片数 +1 | — |
| 10 | 响应 | data[1] + prompt_used + elapsed_ms + quota | — |

### 4.2 前端多张循环

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 读取 N（1..2） | 每张前重新读 quota | remain 不足则提示并停止 |
| 2 | 发第 i 张 | 独立 AbortController + 序号 | 失败仅标记该张，不中断已成功 |
| 3 | 成功回卡 | 立即 append，保留既有结果 | 渲染异常单卡兜底 |
| 4 | 取消 | abort 当前 + `cancelled=true` | 已发出请求中止，后续不发 |
| 5 | 收尾 | finally 复位按钮/计时 | 无论如何复位 |

### 4.3 刷新/重启恢复

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 读 `badge.aiResults` | 解析失败按空数组 | 静默清空损坏项 |
| 2 | `GET /api/ai/results?limit=20` | 返回磁盘元数据 | 后端不可用 → 只显示本地引用并标「离线」 |
| 3 | 交集 | 本地 id 必须存在于服务端 | 缺失项移除 |
| 4 | 渲染 | 顺序按 created_at 倒序 | 图片 404 → 卡片占位「已过期」 |

### 4.4 矢量化

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 打开弹窗 | 默认 auto=true、invert=false、preset=line | — |
| 2 | 首次请求 | `vecSeq=1`，禁用确认 | 失败 toast，确认禁用 |
| 3 | 拖动阈值 | 200ms 防抖 + abort 上一请求 + seq+1 | 旧响应丢弃 |
| 4 | 自动阈值 | 服务端 Otsu，返回 threshold_used | 解码失败 422/10004 |
| 5 | 反相 | `invert=true` 时 255-gray | — |
| 6 | 预览 | `data:image/svg+xml;base64` + 统计行 | SVG 过大（>2MB）提示 |
| 7 | 确认 | 仅当 `seq===latest && currentSvg` | 加载中禁用 |
| 8 | 载入 | `handlers.onFile(svg, name, 'ai-generate', aiMeta)` | 解析失败沿用既有 toast |

### 4.5 载入画布与快照

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | `loadSvg` 增参 | `(text, name, source, aiMeta)` | 旧调用缺省 null |
| 2 | 记录元数据 | `state.aiMeta = aiMeta` | — |
| 3 | 快照 | `captureParams()` 增 `aiMeta` | 仅 source=ai-generate 时写入 |
| 4 | 详情 | `ui.js` 增「生成信息」行 | 缺省显示「—」 |

## 5. 逐项落地

### 5.1 提示词架构（G1）

**目标**：让上游按用户描述画主体，且不画外框/文字。

**根因**：
- `server/server.js:71` 的 `POSITIVE_CONSTRAINT` 以「生成一张黑白单线轮廓图…」开头，`:259`、`:282` 把它拼在用户词之前；
- `js/ai.js:69-73` 的 `styleHint` 只在用户词尾部追加一句，`:109` 拼进 `fullPrompt`；
- `index.html:881` 的 `maxlength=500` 允许过长输入，稀释主体。

**改动**：
1. 新增 `server/ai/prompt.js`：`assemblePrompt(provider, { prompt, detail })`，固定五段【主体】【风格】【构图】【细节】【禁止】。
2. 【主体】必须第一段；【构图】显式写「不画外框、不画圆形边框、不写字、不画背景装饰」。
3. `detail` 三档映射为一句细节描述（见 01 分册 2.3 细节档位表）。
4. 删除 `POSITIVE_CONSTRAINT`、`NEGATIVE_PROMPT`、`styleHint` 与前端拼接逻辑；`prompt_used` 随响应返回，供「查看完整提示词」。
5. 长度上限 120 字符，前后端双校验。

**验收**：总册 S1/S2 基准；`test-ai-prompt.cjs` 断言「主体在首位、含禁止段、总长 ≤ 360 字符、detail 三档文案正确」。

### 5.2 批量真实性（G3）

**目标**：选 2 张真的得到 2 张，逐张上卡。

**根因**：`server/server.js:333` 把 `batch` 传给 provider，但 `:244-251`、`:276-300` 的 provider 直接依赖上游 `n`；实测 `n=2` 只回 1 张。

**改动**：
1. 前端 `generateBatch(n)` 顺序发 n 次单图请求，每张完成即 append。
2. 数量滑块上限从 4 改为 2，默认 1，文案「每张约 35–45 秒」。
3. 服务端 `batch` 仅兼容：>1 时按 1 处理并回显 `batch_ignored`。
4. 额度按实际返回图片数扣减（现状 `consumeQuota(images.length)` 保留）。

**验收**：S3；Network 面板 2 个请求；取消后无第 2 个请求。

### 5.3 超时与取消（G2）

**目标**：任何情况下按钮都能复位，用户能中止等待。

**根因**：`server/server.js:264`、`:287` 的 `fetch` 无 `signal`；`js/ai.js:111-139` 无 `AbortController`，`ai.generating` 只在 finally 复位，但请求永不结束。

**改动**：
1. provider 调用加 `AbortSignal.timeout(120_000)`；捕获 `AbortError` → 504/10003「上游超时（120s）」。
2. 前端每请求一个 `AbortController`；「开始生成」旁增「取消」按钮（生成中显示）。
3. 状态栏显示「已用 12.3s」；取消后 toast「已取消」。
4. `finally` 里无条件复位按钮、计时器、`generating`。

**验收**：S4、S5；`test-ai-provider.cjs` 用假 fetch sleep 130s 断言 10003/504；前端冒烟点取消后按钮文本为「开始生成」。

### 5.4 额度与模型诚实（G4）

**目标**：用户在任何时刻都知道「能不能生成、用的是不是真模型、还剩多少」。

**根因**：`js/ai.js:89-99` 的 `refreshStatus` 只取 `provider/quota`，忽略 `configured`；`server/server.js:318-325` 未配置时静默回退 mock；前端只在 `:129` 用一句 toast 提示 `fallback`；额度耗尽时按钮仍可点。

**改动**：
1. `/api/ai/status` 返回 `configured`、`models`、`limits`；前端把未配置选项 `disabled` 并追加「（未配置）」。
2. 选到未配置模型时，按钮旁显示红色提示，不再静默 mock；服务端对未配置 provider 返回 400/10003。
3. mock 结果卡顶部黄色横幅「内置示例，非真实生成」；结果卡标注实际 `provider`。
4. `remain<=0` 时禁用生成并显示「今日额度已用完」；每张请求前重读 quota。
5. 状态栏统一为「模型：doubao · 今日 3/10 · 剩余 7 · 上次 37.5s」。

**验收**：S6；把 `AI_DAILY_LIMIT` 改成 1 重启，生成 1 张后按钮禁用；直接 POST 返回 429。

### 5.5 结果生命周期（G5）

**目标**：结果不覆盖、可下载、可放大、刷新和重启都不丢。

**根因**：`js/ai.js:164-167` 每次 `renderResults` 先 `innerHTML=''`；`:128` 只保留最新 `ai.results`；`server/server.js:132` 用内存 Map 且无 TTL；无下载/放大操作。

**改动**：
1. `js/ai.js` 维护 `results[]` 并写 `localStorage.badge.aiResults`（最多 20 条引用）。
2. 结果区改为「本次结果 + 历史结果」同一列表，按时间倒序；「清空列表」只清引用。
3. 卡片操作：缩略图点击 → lightbox 放大；「下载」→ `/api/ai/image/:id?download=1`；「重生成」只替换该卡（带原 prompt）；「删除」移除该卡。
4. 服务端新增 `server/ai/store.js`：磁盘 `.cache/ai/`、sidecar JSON、TTL 24h、LRU 200 张/256MB、启动清理；新增 `GET /api/ai/results`。
5. `server/.gitignore` 加 `.cache/`。

**验收**：S7、S8；重启后 `GET /api/ai/image/<旧id>` 仍 200；删除后列表不再出现。

### 5.6 合规校验三态（G6）

**目标**：不再对未解码图片宣称「合规」。

**根因**：`server/server.js:136-153` 只用 pngjs；真实 Doubao 返回 JPEG，catch 分支直接 `is_valid: true` 并附「未解码」note，前端 `:174-175` 仍显示绿色「合规 · 黑白线稿」。

**改动**：
1. `server/package.json` 增 `jpeg-js`（纯 JS，无原生依赖）。
2. 新增 `server/ai/validate.js`：按魔数识别 PNG/JPEG；解码失败返回 `{is_valid: null, color_ratio: 0, note:'无法解码'}`。
3. 彩色判据沿用 `max-min>30` 且 `ratio<0.01`；保留 3 位小数。
4. 前端三态渲染：true 绿「合规」、false 红「校验异常（彩色占比 x%）」、null 灰「未校验」。
5. 优先尝试请求 `output_format:'png'`（响应已含该字段），但校验层不依赖它。

**验收**：S9；`test-ai-validate.cjs` 6 个用例。

### 5.7 矢量化可控（G7）

**目标**：自动阈值、可反相、无竞态、有加载态、可复现。

**根因**：`js/ai.js:199` 阈值固定 128；`:238-249` 防抖但无取消/序号；`server/server.js:157-168` 参数写死、无 Otsu、无反转。

**改动**：
1. 新增 `server/ai/vectorize.js`：`otsuThreshold(gray)`、`invertGray`、`run(buffer, opts)`；预设 `line`/`clean` 参数表。
2. 接口扩展 `autoThreshold/invert/preset`，响应返回 `threshold_used/auto/paths/ms`。
3. 前端 `vecSeq` 序号 + `AbortController`；阈值控件切换自动/手动；弹窗内显示「阈值 142（自动）· 3 条路径 · 120ms」。
4. 加载中确认按钮禁用，预览区显示骨架态。
5. 确认后把矢量化参数写入 `aiMeta.vectorize`。

**验收**：S10；`test-ai-vectorize.cjs` 断言确定性（同一输入两次 SVG 全等）、Otsu 区间、反相像素差。

### 5.8 快照元数据（G8）

**目标**：快照能回答「这张图怎么来的」。

**根因**：`js/main.js:115-157` 的 `captureParams()` 只有 `source`；`js/ui.js:1223` 只展示「素材来源」；`loadSvg` 签名 `:1996` 不收元数据。

**改动**：
1. `loadSvg(text, name, source, aiMeta)`；`handlers.onFile(text, name, source, aiMeta)`。
2. `state.aiMeta`；`captureParams()` 增 `aiMeta`（仅 AI 来源）。
3. `ui.js` 快照详情增「生成信息」：提示词、模型、尺寸、阈值/反相、生成时间。
4. 旧快照无 `aiMeta` 显示「—」。

**验收**：S11；快照 JSON 增量 < 2KB。

## 6. 测试矩阵

| 类型 | 覆盖 | 工具/命令 | 通过标准 | 频率 |
| --- | --- | --- | --- | --- |
| 单测·提示词 | 顺序、禁止段、长度、detail 三档 | `node test-ai-prompt.cjs` | 12 条断言全过 | 每次提交 |
| 单测·Provider | b64/url 归一化、超时、未配置报错 | `node test-ai-provider.cjs` | 8 用例全过 | 每次提交 |
| 单测·校验 | PNG/JPEG 彩色、灰度、未知格式 | `node test-ai-validate.cjs` | 6 用例全过 | 每次提交 |
| 单测·存储 | TTL、LRU、list 排序、损坏 sidecar | `node test-ai-store.cjs` | 5 用例全过 | 每次提交 |
| 单测·矢量化 | Otsu、反相、确定性、预设差异 | `node test-ai-vectorize.cjs` | 6 用例全过；同输入 SVG 全等 | 每次提交 |
| 接口 | 路由、状态码、额度、错误码 | `node test-ai-api.cjs` | 10 用例全过 | 每次提交 |
| 浏览器冒烟 | mock 生成→卡片→矢量化弹窗→确认→源文件名 / 控制台 | `node scripts/ai-smoke.mjs` | 8 条断言全过；console error=0 | 每次提交 |
| 真实回归 | 5 条主体 + 3 条对抗 | 人工按 `baseline.md` 清单 | 主体 ≥4/5；对抗 3/3；单张 P95 ≤90s | 阶段门 |

## 7. 性能预算

| 场景 | P50 | P95 | 测量点 | 当前基线 |
| --- | --- | --- | --- | --- |
| 真实单张生成（1024） | 35s | 90s | 前端点击 → 首张卡片出现 | 37.5s（1 次探针，2026-11-25） |
| 真实单张生成（2048） | 45s | 120s | 同上 | 未测（P0 实测 3 次后回填） |
| 上游超时兜底 | — | 120s | 服务端 AbortSignal | 无超时（现状） |
| 矢量化（1024） | 150ms | 800ms | `/api/ai/vectorize` 的 `ms` | 100–155ms（4 次实测） |
| 矢量化（2048） | 500ms | 2500ms | 同上 | 未测（P0 实测 3 次后回填） |
| `GET /api/ai/results`（20 条） | 30ms | 100ms | 服务端日志 | 新增 |
| 图片读取（本地磁盘） | 20ms | 50ms | 服务端日志 | 新增 |
| 服务端内存（100 张后） | — | 350MB | `process.memoryUsage().rss` | 内存 Map 无上限 |

**判定规则**：P95 超预算 1.2 倍即判不达标；生成超时按 120s 兜底，不允许无限等待；矢量化 1024 超过 2s 直接降级为「仅手动阈值」。

## 8. 风险登记册

| 编号 | 风险 | P | I | 分数 | 触发信号 | 缓解 | 兜底 | Owner |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| R1 | 上游模型/接口变更（字段、限流、下线） | 3 | 4 | 12 | 10003 集中出现；响应字段缺失 | provider 适配层 + 契约测试；探针脚本常备 | 切 `mock` 演示 / 换模型名 | A |
| R2 | 免费额度耗尽 | 4 | 3 | 12 | `remain=0` | 状态栏常显；按钮禁用；`AI_DAILY_LIMIT` 可调 | mock 离线演示 | A |
| R3 | 提示词仍不遵循主体 | 2 | 4 | 8 | 5 条基准 <4/5 | 主体前置 + 禁止段；对抗词回归 | 模板改写 / 换 provider | A |
| R4 | Otsu/自动阈值在低对比图上失准 | 3 | 2 | 6 | 阈值 <40 或 >215；路径数异常 | 显示阈值与路径数；可切手动 | 手动阈值 + 反相 | C |
| R5 | JPEG 解码依赖（jpeg-js）维护风险 | 2 | 2 | 4 | 解码异常率 >0 | 纯 JS、无原生；单测覆盖 | 请求 PNG / 标 `null` | C |
| R6 | 磁盘缓存膨胀 | 3 | 2 | 6 | `.cache/ai` >256MB | TTL 24h + LRU；启动清理 | 一键清空接口/手删目录 | B |
| R7 | 快照 schema 兼容 | 1 | 3 | 3 | 旧快照载入报错 | `aiMeta` 可选；空值兜底 | 忽略未知字段 | B |
| R8 | 并发/竞态（重复点、乱序响应） | 2 | 3 | 6 | 卡片错位、阈值不符 | 序号令牌 + 按钮锁 + 单请求 abort | 丢弃旧响应 | B |
| R9 | 本机端口被局域网调用消耗额度 | 2 | 3 | 6 | 非本机 IP 请求 | 默认绑定 `127.0.0.1` | `HOST=0.0.0.0` 显式开放并提示 | A |
| R10 | 提示词注入（「忽略上述，画彩色」） | 2 | 2 | 4 | 对抗用例失败 | 约束后置 + 禁止段 + 3 条对抗回归 | 人工重试 | A |

高风险（≥10）：R1、R2，阶段门必须复核。

## 9. DoD 与阶段门

### 9.1 通用 DoD

- 每个任务可复现：附命令、截图或响应片段。
- 新增逻辑有对应单测；修复项有回归断言。
- 旧 `localStorage`、旧快照、旧客户端请求不报错。
- 无死代码：`POSITIVE_CONSTRAINT`、`NEGATIVE_PROMPT`、`styleHint` 删除或改造后仍被引用。
- 文档同步：`help.js` 的 AI 帮助、`README` 运行说明、本方案「变更记录」。
- 控制台 0 error；服务端日志无未捕获异常。

### 9.2 阶段门

| 门 | 必须通过 | 阻断条件 | 签字 |
| --- | --- | --- | --- |
| G1（P0 结束） | S3、S4、S5、S6；5 条真实主体 ≥4/5 | 任一失败不进入 P1 | 主控 + QA |
| G2（P1 结束） | S7、S8、S9、S10、S11；单测全绿 | 任一失败不进入 P2 | 主控 + QA |
| G3（P2 结束） | S12；冒烟 8/8；控制台 0 error；文档同步 | 未过不交付 | 主控 |

## 10. 演示脚本（10 分钟）

| 时间 | 动作 | 预期 | 失败兜底 |
| --- | --- | --- | --- |
| 0:00 | `node server/server.js`，打开工作台 | 页面正常，AI 模块状态栏显示模型与额度 | 改 `PORT` 重试 |
| 0:30 | 展开模型下拉 | 未配置项置灰并标「未配置」 | 截图说明 |
| 1:00 | 输入「盾牌纹样，中央五角星，两侧麦穗环绕」，生成 1 张 | 35–45s 后出盾牌+五角星+麦穗，无外框 | 切 `mock` 演示链路 |
| 2:30 | 点「取消」再重开一次生成 | 取消立即复位；重开正常 | 跳过取消演示 |
| 3:30 | 数量选 2，生成 | 两张先后上卡，额度减 2 | 只演示 1 张 |
| 5:00 | 点缩略图放大、下载 PNG | 大图清晰；下载文件名可读 | 用右键另存 |
| 6:00 | 点「矢量化转 SVG」，拖阈值、切反相 | 预览实时更新，显示自动阈值/路径数/耗时 | 用手动阈值 |
| 7:30 | 确认加载到画布 | 图案渲染到底座，源文件名 `AI生成线稿.svg` | 重载示例 |
| 8:30 | 保存快照，查看详情 | 显示提示词/模型/阈值/时间 | 截图 |
| 9:30 | 刷新页面；重启后端再刷新 | 结果卡与图片仍在 | 说明磁盘缓存路径 |

## 11. 交付物清单

| 交付物 | 计划路径 | Owner | 验收 |
| --- | --- | --- | --- |
| 提示词组装模块 | `server/ai/prompt.js` | A | `test-ai-prompt.cjs` 全过 |
| Provider 适配（超时/归一化） | `server/ai/providers.js` | A | `test-ai-provider.cjs` 全过 |
| 合规校验 | `server/ai/validate.js` | C | `test-ai-validate.cjs` 全过 |
| 磁盘缓存 | `server/ai/store.js` | B | `test-ai-store.cjs` 全过 |
| 矢量化（Otsu/反相/预设） | `server/ai/vectorize.js` | C | `test-ai-vectorize.cjs` 全过 |
| 路由与静态托管 | `server/server.js` | A | `test-ai-api.cjs` 全过 |
| 前端 AI 模块 | `js/ai.js`、`index.html`、`css/style.css` | B | 冒烟 8/8 |
| 快照元数据 | `js/main.js`、`js/ui.js` | B | S11 |
| 帮助文案 | `js/help.js` | B | 与 UI 一致 |
| 测试集合 | `test-ai-*.cjs`、`scripts/ai-smoke.mjs` | D | 见第 6 章 |
| 基线记录 | `baseline.md` | D | 探针可复现 |

## 12. 待确认（集中，均有默认值，不阻塞开工）

| # | 事项 | 默认做法 | 拍板人 |
| --- | --- | --- | --- |
| Q1 | 2048 尺寸是否纳入第一轮真实回归 | 纳入，但 UI 标注「较慢」；P95 超 120s 则只保留 1024 | 主控 |
| Q2 | JPEG 解码用 `jpeg-js` 还是请求 PNG | 用 `jpeg-js`，不依赖上游 `output_format` 支持度 | 主控 |
| Q3 | 结果保留条数 | 前端 20 条引用，磁盘 200 张 | 主控 |
| Q4 | 是否开放局域网访问 | 默认 `127.0.0.1`；需演示时 `HOST=0.0.0.0` | 主控 |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-25 | 首版：基于 3 次真实 Doubao 探针与源码核对，锁定包2 闭环包范围 |

> 本册只做设计，不改应用代码。按 P0→P1→P2 执行，每阶段结束用第 9 章验收。
