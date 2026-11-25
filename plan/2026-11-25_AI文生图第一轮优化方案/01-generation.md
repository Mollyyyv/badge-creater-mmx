# 01 · 生成链路（提示词 · Provider · 批量 · 超时 · 额度）

> 文档状态：v1.0（可评审）
> 定位：承接总册第 5.1–5.4 节的实现投影
> 范围：只定义提示词组装、provider 适配、批量语义、超时与额度；**本文件不改任何应用代码**
> 与总册关系：总册第 3 章接口的唯一可实现映射；字段冲突以总册为准

## 0. 结论先行

1. **提示词必须主体前置**：实测「约束在前、用户词在后」时，上游画的是云纹/山景，与「盾牌五角星麦穗」无关；把主体放到第一段、约束后置后一次命中。这是第一轮收益最大的单点改动。
2. **显式禁止外框与文字**：探针 1 的输出带一个大圆环外框，进入 SDF 会变成整枚徽章的外圈；仅靠「构图居中」压不住，必须在【构图】【禁止】两段写死。
3. **`n` 不可用，批量放前端**：`batch=2` 实测只返回 1 张；服务端不要把批量当能力，前端顺序发请求才能逐张上卡、逐张取消。
4. **未配置不再静默回退 mock**：现在的回退让「配了 key 但写错模型」看起来像成功；第一轮改为 400 明确报错，mock 只在用户主动选择时运行。
5. **超时 120s、前端可取消**：实测单张 37.5s；120s 是兜底而非目标，P95 目标 90s。

## 1. 现状基线

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 提示词组装 | 固定长约束 + `\n用户需求：` + 用户词 | `server/server.js:71`、`:259`、`:282` | 约束稀释主体；实测主体丢失 |
| 伪参数 | 「风格强度」滑杆只拼「图案尽量简洁/可包含较多细节」 | `js/ai.js:69-73`、`:109` | 用户以为在调模型参数，实际是一句提示词 |
| 长度 | textarea `maxlength=500`，服务端无上限 | `index.html:881`、`server/server.js:331` | 超长提示稀释主体，且无计数 |
| 批量 | 服务端把 `batch` 传给上游 `n` | `server/server.js:333`、`:244-251`、`:276-300` | 上游忽略 `n`；实测 `batch=2` 只回 1 张 |
| 超时 | `fetch` 无 `signal` | `server/server.js:264`、`:287` | 请求可无限挂起 |
| 取消 | 无 `AbortController` | `js/ai.js:111-139` | 只能等，按钮永久「生成中…」 |
| Provider 回退 | 未配置 → 回退 mock | `server/server.js:318-325` | 静默成功，mock 冒充真实 |
| 额度 | 只判 `remain<=0`；前端不禁用 | `server/server.js:337-340`、`js/ai.js:89-99` | 用尽后仍可点；批量无预检 |
| 状态 | `configured` 已返回但前端不用 | `server/server.js:426-433`、`js/ai.js:91-97` | 下拉框不反映真实配置 |
| 错误码 | 10003 混用超时/未配置/上游错误 | `server/server.js:360-364` | 用户不知道该改配置还是重试 |

## 2. 数据模型

### 2.1 提示词档案

```ts
type DetailLevel = 'simple' | 'standard' | 'rich';

interface PromptProfile {
  subject: string;   // 用户输入，1..120 字符，原样放入【主体】
  style: string;     // 固定
  composition: string; // 固定
  detail: string;    // 由 DetailLevel 映射
  forbidden: string; // 固定
}
```

### 2.2 组装模板（唯一真源，`server/ai/prompt.js`）

```
【主体】{subject}
【风格】黑白单线线稿，白底黑线，仅轮廓，无填充、无渐变、无阴影、无光影、无透视、无线条纹理；线条连续闭合，适合矢量化为 SVG。
【构图】单一主体居中，四周留白不少于 8%；不画外框、不画圆形边框、不写字、不画背景装饰。
【细节】{detail}
【禁止】彩色、上色、渐变、阴影、写实、3D 渲染、纹理、噪点、背景、虚化、透视、填充、复杂笔触、水彩、油画、文字、水印、外框。
```

### 2.3 细节档位表

| 档位 | 文案 | 适用 | 对 vtracer 的影响 |
| --- | --- | --- | --- |
| `simple` | 图案尽量简洁，线条数量少而清晰，只保留主体轮廓与一条内部主结构线。 | 小尺寸、远看识别 | 路径少、闭合好、阈值宽容 |
| `standard` | 细节适中，主体结构完整，内部纹样不超过 3 层。 | 默认 | 路径 3–10 条 |
| `rich` | 允许较多细节，但每条线须清晰分离，不粘连、不交叉成块。 | 大尺寸、复杂纹章 | 路径多，需更高阈值/clean 预设 |

前端把原来的 0–1「风格强度」滑杆改为三档分段控件，文案「细节程度」；旧 localStorage 不保存该值，无迁移。

### 2.4 Provider 配置与行为

| provider | 端点 | 鉴权 | 请求体关键字段 | 已知事实 |
| --- | --- | --- | --- | --- |
| `mock` | 无 | 无 | 无 | 本地 SDF 画星/环/盾；忽略 prompt；仅用户主动选择 |
| `doubao` | `${base}/images/generations` | `Bearer DOUBAO_API_KEY` | `model,prompt,size,n,response_format` | 实测 `response_format:'b64_json'` 生效，返回 JPEG；`n` 被忽略 |
| `openai` | `${base}/images/generations` | `Bearer OPENAI_API_KEY` | 同上 | 未真实联调；按 OpenAI Images 规范兼容 |

### 2.5 请求/响应映射

| 总册字段 | 服务端处理 | 上游字段 | 备注 |
| --- | --- | --- | --- |
| `prompt` | `clampPrompt(120)` → `assemblePrompt` | `prompt` | 完整文本进 `prompt_used` 返回 |
| `model` | 枚举校验 → `pickProvider` | 由 provider 决定 | 非法值 400/10002 |
| `size` | 枚举校验 | `size` | 仅两档 |
| `detail` | 枚举 → 文案 | 无 | 只影响 prompt |
| `batch` | 固定 1 | `n:1` | >1 时 `batch_ignored=true` |

## 3. 关键流程

### 3.1 参数校验（任何上游调用之前）

| 步骤 | 做什么 | 阈值 | 失败 |
| --- | --- | --- | --- |
| 1 | trim prompt | 长度 1..120 | 400/10002「提示词需 1–120 字」 |
| 2 | 校验 size | `1024x1024`/`2048x2048` | 400/10005 |
| 3 | 校验 detail | 三值 | 400/10002 |
| 4 | 校验 model | 三值 | 400/10002 |
| 5 | 额度预检 | `remain>=1` | 429/10001 |

### 3.2 上游调用（`server/ai/providers.js`）

| 步骤 | 做什么 | 实现要点 | 失败 |
| --- | --- | --- | --- |
| 1 | 拼 URL | base 可含 `/images/generations`，自动去重 | 500/10003 |
| 2 | 发起请求 | `signal: AbortSignal.timeout(120000)` | `AbortError` → 504/10003 |
| 3 | 判 HTTP | `resp.ok` 为假读 `error.message` | 502/10003 |
| 4 | 取图 | `b64_json` 优先；否则 `url` 下载（30s 超时） | 422/10004 |
| 5 | 判 MIME | 按魔数识别 PNG/JPEG | 未知 → 422/10004 |
| 6 | 返回 | `{buffer, mime}`；尺寸由 `validate` 解码得出 | — |

### 3.3 错误码表

| code | HTTP | 含义 | 用户文案 | 前端动作 |
| --- | --- | --- | --- | --- |
| 10001 | 429 | 额度耗尽 | 今日额度已用完（3/3），明日重置或调高 `AI_DAILY_LIMIT` | 禁用生成，刷新 status |
| 10002 | 400 | 参数/提示词非法 | 原 msg + 当前限制 | 聚焦提示词框 |
| 10003 | 502/504 | 上游失败/超时 | 上游超时（120s）或服务异常，可重试 | 显示「重试」按钮 |
| 10004 | 422 | 图片无效/缺失 | 上游未返回有效图片或图片已过期 | 提示重新生成 |
| 10005 | 400 | 尺寸不支持 | 仅支持 1024×1024 / 2048×2048 | 回退 1024 |

### 3.4 前端批量循环（`js/ai.js`）

```
generateBatch(n):
  abortPrev(); cancelled = false; seq++
  for i in 1..n:
    if cancelled: break
    if quota.remain <= 0: toast; break
    发起单图请求（独立 AbortController）
    成功 → appendResult(); 更新 quota/elapsed
    失败 → 标记该张失败；若 10001 → break
  finally: generating=false; 按钮复位; 计时停止
```

| 规则 | 值 | 理由 |
| --- | --- | --- |
| N 范围 | 1..2 | 单张 35–45s，2 张已 70–90s |
| 并发 | 1（顺序） | 避免上游限流；先完成先上卡 |
| 取消 | abort 当前，不再发后续 | 用户可随时止损 |
| 额度 | 每张前重读 | 避免批内超额 |
| 失败 | 单张失败不中断已成功 | 部分成功可接受 |

### 3.5 状态与诚实提示

| 场景 | 展示 |
| --- | --- |
| 未配置的模型 | 下拉项 `disabled`，文案「Doubao 文生图（未配置）」 |
| 用户选 mock | 结果区顶部黄色横幅「内置示例，非真实生成」，卡片标注 provider=mock |
| 生成中 | 按钮变「取消」，状态栏「已用 12.3s」 |
| 上次耗时 | 状态栏「上次 37.5s」 |
| 额度 ≤2 | 状态栏黄色警告（保留现有 `.warn`） |

## 4. 文件级改动清单

### 现有文件

| 文件 | 改动 | 函数签名 | 风险 |
| --- | --- | --- | --- |
| `server/server.js` | 删内联 provider/prompt；路由改调 `server/ai/*`；status 增 limits/models；错误码映射 | `text2image(req,res)` 保持路由签名 | 中：拆分时勿改响应外层 `{code,msg,data,quota}` |
| `server/package.json` | 增 `jpeg-js` 依赖 | — | 低 |
| `js/ai.js` | 删 `styleHint`；批量循环、AbortController、取消按钮、计时、结果持久化、三态徽章、lightbox（与 02 分册共同） | `NS.ai.init(state, handlers)` 不变 | 中：单文件改动大，按 P0/P1 分两次提交 |
| `index.html` | 数量 1–2、细节三档、取消按钮、提示词计数、查看完整提示词、结果区结构 | — | 低 |
| `css/style.css` | 结果列表/横幅/lightbox/计数样式 | — | 低 |
| `js/help.js` | AI 帮助文案更新（批量、取消、mock 横幅） | — | 低 |

### 新增文件

| 文件 | 核心 API | 说明 |
| --- | --- | --- |
| `server/ai/prompt.js` | `assemblePrompt(provider, {prompt, detail}) → string`；`clampPrompt(s, max=120)` | 唯一真源；导出 `PROMPT_LIMITS` |
| `server/ai/providers.js` | `callProvider({provider, prompt, size, signal}) → {buffer,mime}`；`normalizeImages(data)` | 超时、url/b64 归一化、错误码 |
| `server/ai/validate.js` | `validate(buffer, mime) → {is_valid, color_ratio, note, width, height}` | 02 分册详述 |
| `server/ai/store.js` | `save({buffer,mime,meta}) → ImageMeta`；`get(id)`；`list(limit)`；`cleanup()` | 02 分册详述 |
| `server/ai/vectorize.js` | `vectorize(buffer, opts) → {svg,threshold_used,paths,ms}` | 03 分册详述 |

## 5. 性能与预算

| 场景 | P50 | P95 | 测量点 | 当前基线 |
| --- | --- | --- | --- | --- |
| 真实单张 1024 | 35s | 90s | 点击 → 首卡 | 37.5s |
| 真实单张 2048 | 45s | 120s | 同上 | 未测 |
| 批量 2 张 | 70s | 180s | 点击 → 第 2 卡 | 推算 |
| 服务端超时 | — | 120s | AbortSignal | 无（现状） |
| 提示词组装 | <1ms | 2ms | 单测 | — |

**判定规则**：P95 超 90s 记录为不达标，必须分析是上游波动还是 2048 尺寸；连续 3 次超 120s 视为上游不可用，演示切 mock。

## 6. 迁移与兼容

| 旧行为 | 新行为 | 兼容措施 |
| --- | --- | --- |
| `batch` 1–4 | 1–2，服务端按 1 | `batch>1` 回显 `batch_ignored`，不报错 |
| 未配置回退 mock | 400/10003 | 前端把该选项置灰，用户主动选 mock 才走 mock |
| 前端拼 `styleHint` | 只传 `detail` | 旧请求无 `detail` → 默认 standard |
| `maxlength=500` | 120 | 读取旧 prompt 时截断并 toast |
| 错误提示统一 toast | 按错误码给动作 | 旧错误码保留 |

## 7. 验收与风险

### 验收

- S1：5 条主体提示词 ≥4/5；S2：3 条对抗 3/3。
- S3：2 张 = 2 个请求，先完成先上卡，取消后无后续。
- S4：假上游 130s → 504/10003；S5：取消 500ms 内复位。
- S6：额度 0 → 按钮禁用 + 429。
- `node test-ai-prompt.cjs`、`test-ai-provider.cjs` 全过。

### 风险

| 风险 | 缓解 | 兜底 | Owner |
| --- | --- | --- | --- |
| 上游对长提示仍不遵循 | 主体前置 + 禁止段 + 对抗回归 | 模板改写 / 换 provider | A |
| 2048 显著更慢或不被支持 | UI 标注较慢；P0 实测 3 次 | 只保留 1024 | A |
| 超时后上游仍在生成、产生计费 | 超时只影响本地等待，不重试 | 下次生成前查额度对账 | A |
| mock 演示被误认为真实 | 黄色横幅 + provider 徽章 | 演示脚本明确说明 | B |

## 8. 待主控确认

| # | 事项 | 默认 | 拍板人 |
| --- | --- | --- | --- |
| Q1 | 是否保留 2048 | 保留，UI 标注「较慢」 | 主控 |
| Q2 | 取消后是否自动清理已发出的上游请求费用 | 无法回收，靠额度计数；不额外处理 | 主控 |
| Q3 | 是否允许前端选择 `openai` 兼容平台 | 允许，但未配置时置灰 | 主控 |

## 附：与现有代码的对接锚点

| 位置 | 现状 | 本轮动作 |
| --- | --- | --- |
| `server/server.js:71-72` | 固定正/负提示词常量 | 移到 `server/ai/prompt.js` 并重写 |
| `server/server.js:239-242` | `imageGenUrl` | 移入 `providers.js` |
| `server/server.js:244-251` | mock provider | 保留 shapes，增加「按关键词选形」为可选增强（第二轮） |
| `server/server.js:253-274` | openai provider | 加超时、url 下载 |
| `server/server.js:276-300` | doubao provider | 加超时、`n:1`、url 兜底 |
| `server/server.js:318-325` | `pickProvider` | 未配置不再回退 |
| `server/server.js:328-365` | `text2image` | 拆校验/组装/调用/落盘/响应 |
| `server/server.js:426-433` | `/status` | 增 `configured/models/limits` |
| `js/ai.js:69-73` | `styleHint` | 删除 |
| `js/ai.js:102-140` | `generate` | 改 `generateBatch` + abort + 计时 |
| `js/ai.js:286-287` | batch/strength 滑块 | batch 1–2；strength 改三档分段 |
| `index.html:874-913` | AI 模块结构 | 增取消/计数/细节档/结果区语义 |
