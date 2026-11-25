# 任务卡（可直接开工）

> 使用方式：P0 卡在 G0 契约冻结后立即开工；P1 卡在 G1 通过后开工。
> 提交粒度：一卡一提交，消息形如 `feat(ai): P0-1 提示词主体前置`。
> 每卡完成必须附：改动文件、运行命令、输出摘要（或截图）。验收不通过不进下一卡。

## P0-1 提示词架构重写（主体前置 + 禁止外框）

**目标**：用户描述什么就画什么；不再出现云纹/山景替代主体，不再出现大圆环外框与文字。

**根因**：`server/server.js:71` 的长约束被拼在用户词之前（`:259`、`:282`）；`js/ai.js:69-73` 的 `styleHint` 只是尾部追加；实测主体丢失（`baseline.md` 探针 1/2）。

**改动文件**

| 文件 | 改动 |
| --- | --- |
| `server/ai/prompt.js`（新） | `assemblePrompt`、`clampPrompt`、`PROMPT_LIMITS` |
| `server/server.js` | 删除 `POSITIVE_CONSTRAINT`/`NEGATIVE_PROMPT`，改调 `assemblePrompt` |
| `js/ai.js` | 删除 `styleHint`；请求体改传 `detail` |
| `index.html` | 删除「风格强度」滑杆容器，替换为「细节程度」三档分段；`maxlength=120`；加字数计数 |
| `test-ai-prompt.cjs`（新） | 12 条断言 |

**步骤**

1. 新建 `server/ai/prompt.js`，实现五段模板（见 01 分册 2.2），`detail` 三档文案见 01 分册 2.3。
2. `clampPrompt(s, max=120)`：trim、空串抛 `10002`、超长截断到 120 并返回 `truncated:true`。
3. `server.js` 的 `text2image` 改为 `const promptUsed = assemblePrompt(active, { prompt, detail })`。
4. 响应增加 `prompt_used`。
5. 前端删除 `styleHint`，把「风格强度」滑杆替换为三档分段（`simple/standard/rich`），默认 `standard`。
6. textarea `maxlength=120`，下方计数 `x/120`，超长禁用生成。
7. 写 `test-ai-prompt.cjs`：五个段落顺序、禁止段存在、detail 三档、120 字符输入时总量 ≤360、空串抛错。

**验收**

- 单测：`node test-ai-prompt.cjs` 12 条断言全过。
- 真实：`baseline.md` 第 7 节 5 条主体提示词，≥4 条「主体齐全 + 无外框 + 无文字」。
- 对抗：A1–A3 全部仍为白底线稿，无彩色/渐变/文字/外框。
- 响应 `prompt_used` 以「【主体】」开头，且包含「【禁止】」。

**风险**：上游仍可能忽略长提示 → 对策：主体必须在前 30 字内；失败则缩短短语并重试一次。

**人日**：0.5

---

## P0-2 Provider 超时、错误码与未配置报错

**目标**：上游慢/挂/未配置时，用户拿到明确原因，而不是无限等待或静默 mock。

**根因**：`server/server.js:264`、`:287` 无 `signal`；`:318-325` 未配置回退 mock；`:360-364` 错误码混用。

**改动文件**

| 文件 | 改动 |
| --- | --- |
| `server/ai/providers.js`（新） | `callProvider`、`normalizeImages`、`imageGenUrl` |
| `server/server.js` | 调用改 `providers.js`；错误映射；`pickProvider` 未配置抛 400 |
| `server/package.json` | 无新增依赖（本轮） |
| `test-ai-provider.cjs`（新） | 8 用例，假 fetch |

**步骤**

1. `callProvider({provider,prompt,size,signal})`：拼 URL、发请求、`AbortSignal.timeout` 由调用方传。
2. 超时时间 `AI_UPSTREAM_TIMEOUT_MS`，默认 `120000`（测试可设 150）。
3. 响应归一化：`b64_json` → Buffer；`url` → `fetch(url, {signal})` 下载（30s）；按魔数定 MIME。
4. `AbortError` → `{code:10003, http:504, msg:'上游超时（120s）'}`；非 2xx → 502；无图 → 422/10004。
5. `pickProvider`：`configured=false` → 抛 `{code:10003, http:400, msg:'<provider> 未配置，请在 server/.env 填写'}`。
6. 路由捕获并映射 HTTP 状态（01 分册 3.3 表）。
7. 单测：成功 b64、成功 url、超时、500、空 data、未配置、非法模型、`batch_ignored`。

**验收**

- `node test-ai-provider.cjs` 8 用例全过。
- 设 `AI_UPSTREAM_TIMEOUT_MS=150`，假上游 sleep 500 → 504/10003，前端 1s 内复位。
- 清空 `DOUBAO_API_KEY` 重启 → 选 doubao 返回 400/10003，不再生成 mock 图。

**风险**：url 下载额外耗时不稳 → 对策：下载超时 30s，失败按 10004。

**人日**：0.5

---

## P0-3 前端取消、计时与状态复位

**目标**：生成中可取消；任何失败/取消后按钮、计时、`generating` 都复位。

**根因**：`js/ai.js:111-139` 无 `AbortController`；`ai.generating` 依赖请求结束。

**改动文件**

| 文件 | 改动 |
| --- | --- |
| `js/ai.js` | `abortController`、`cancelled`、`startTimer/stopTimer`、取消按钮 |
| `index.html` | 生成按钮旁增「取消」（默认隐藏/禁用） |
| `css/style.css` | 取消按钮与计时样式 |

**步骤**

1. `generateOne(...)` 接收 `signal`；`generateBatch` 建控制器。
2. 取消按钮：`abort()` + `cancelled=true` + toast「已取消」。
3. 计时器：每 200ms 更新状态栏「已用 12.3s」，结束时记录「上次 37.5s」。
4. `finally` 无条件复位按钮文本、禁用态、计时器。
5. abort 导致的异常不弹「请求失败」，只弹「已取消」。

**验收**

- 点取消后 500ms 内按钮文本恢复「开始生成」，无结果卡。
- 取消后不再发后续批量请求（Network 面板验证）。
- 状态栏「上次」显示本次耗时（±100ms）。

**风险**：abort 后服务端仍在上游生成（费用已发生）→ 对策：文档写明，无法回收。

**人日**：0.5

---

## P0-4 批量真实化与额度预检

**目标**：选 2 张得到 2 张；额度不足时提前停止。

**根因**：`server/server.js:333` 依赖上游 `n`；实测忽略（`baseline.md` 探针 2）；前端 `:299` 一次请求传 `ai.batch`。

**改动文件**

| 文件 | 改动 |
| --- | --- |
| `js/ai.js` | `generateBatch(n)` 顺序循环；每张前查 `quota.remain`；逐张 append |
| `index.html` | 数量滑杆 max 2，默认 1；文案「每张约 35–45 秒」 |
| `server/server.js` | `batch>1` 按 1 处理并回显 `batch_ignored` |

**步骤**

1. 数量控件 1–2；默认 1。
2. 循环：`for i in 1..n`，每轮 `if (quota.remain<=0) break;`。
3. 每张成功立即插入结果列表顶部，不等全部完成。
4. 单张失败：该卡显示错误态，继续下一张；10001 直接 break。
5. 服务端响应附 `batch_ignored`（原 batch>1 时）。

**验收**

- 选 2 张 → Network 2 个 `/text2image` 请求；先完成先上卡。
- 把 `AI_DAILY_LIMIT=1`，选 2 张 → 只发 1 个请求，提示额度不足。
- 服务端单测：`batch:4` 返回 1 张且 `batch_ignored:true`。

**风险**：2 张总时长 70–90s 用户嫌慢 → 对策：计时 + 取消 + 先完成先上卡。

**人日**：0.5

---

## P0-5 模型与额度诚实、绑定本机

**目标**：用户始终知道「用的是不是真模型、还能不能生成」；局域网不能白嫖额度。

**根因**：`js/ai.js:89-99` 不用 `configured`；`server/server.js:455` `listen(PORT)` 全网卡；mock 结果无标识。

**改动文件**

| 文件 | 改动 |
| --- | --- |
| `server/server.js` | `/status` 增 `configured/models/limits/version`；`HOST` 默认 `127.0.0.1` |
| `js/ai.js` | 下拉置灰、mock 横幅、结果卡 provider、额度禁用 |
| `index.html` | 状态栏结构（模型/今日/剩余/上次） |
| `css/style.css` | 横幅与禁用态样式 |
| `server/.env.example` | 增 `HOST`、`AI_UPSTREAM_TIMEOUT_MS`、`AI_CACHE_TTL_H` 说明 |

**步骤**

1. `refreshStatus` 读 `configured`，给未配置 option 加 `disabled` 与「（未配置）」。
2. 选中未配置模型时禁用生成并显示原因；不再允许静默回退。
3. mock 结果顶部黄色横幅；卡片角标 `provider`。
4. `remain<=0` 禁用按钮；`remain<=2` 黄色警告（保留现状）。
5. `server.listen(PORT, HOST)`；日志打印实际绑定地址。
6. `.env.example` 补三项配置说明。

**验收**

- 清空 doubao key → 下拉显示「（未配置）」且不可选；选 mock 生成后出现「内置示例」横幅。
- 额度用尽 → 按钮禁用 + 直接 POST 429/10001。
- `Get-NetTCPConnection -LocalPort 8080 -State Listen` 仅 `127.0.0.1`。

**风险**：用户需要局域网演示 → 对策：`HOST=0.0.0.0` 显式开启，帮助文案提示额度风险。

**人日**：0.5

---

## P1-1 图片落盘、TTL 与结果恢复

**目标**：刷新页面/重启后端后结果还在。

**根因**：`server/server.js:132` 内存 Map；`js/ai.js:164-167` 每次清空；无恢复逻辑。

**改动文件**

| 文件 | 改动 |
| --- | --- |
| `server/ai/store.js`（新） | `save/get/list/cleanup`、id、sidecar、TTL、LRU |
| `server/server.js` | `/image/:id`、`/results`；启动清理 |
| `server/.gitignore` | 增 `.cache/` |
| `js/ai.js` | `badge.aiResults`、恢复交集、结果累积 |
| `test-ai-store.cjs`（新） | 5 用例 |

**步骤**

1. 实现 id、原子写（tmp→rename）、sidecar。
2. `cleanup()`：TTL 24h（`AI_CACHE_TTL_H`）+ 200 张/256MB。
3. 路由：`/image/:id` 读磁盘 + 下载头；`/results` 倒序。
4. 前端：生成成功写引用；启动时读引用 + 拉 `/results` 取交集。
5. 单测：TTL、LRU、list 排序、损坏 sidecar 当 404、路径穿越拒绝。

**验收**

- 生成 1 张 → 刷新 → 卡片与图片仍在。
- 重启 server → 旧 `img_url` 仍 200。
- `AI_CACHE_TTL_H=0` 重启 → 图片 404，前端卡片变「已过期」。
- `node test-ai-store.cjs` 5 用例全过。

**风险**：磁盘权限/路径 → 对策：目录不可写时返回 10004 并提示路径。

**人日**：0.75

---

## P1-2 合规校验三态（JPEG）

**目标**：不再对未解码图片宣称「合规」。

**根因**：`server/server.js:136-153` 仅 pngjs；真实 JPEG 走 catch 返回 true；`js/ai.js:174-175` 二态渲染。

**改动文件**

| 文件 | 改动 |
| --- | --- |
| `server/ai/validate.js`（新） | 魔数识别、PNG/JPEG 解码、三态 |
| `server/package.json` | `jpeg-js` |
| `server/server.js` | 改调 `validate` |
| `js/ai.js` | 三态徽章文案 |
| `test-ai-validate.cjs`（新） | 6 用例 |

**步骤**

1. 魔数：PNG `89 50 4E 47`；JPEG `FF D8 FF`。
2. 解码：`PNG.sync.read` / `jpeg.decode(buf,{useTArray:true})`。
3. 彩色判据 `max-min>30`，比例 `<0.01`。
4. 无法解码 → `{is_valid:null, color_ratio:0, note:'无法解码'}`。
5. 前端：true 绿「合规」/ false 红「校验异常（x%）」/ null 灰「未校验」。
6. 单测：灰度 PNG、彩色 PNG、灰度 JPEG、彩色 JPEG、GIF、截断 Buffer。

**验收**

- `node test-ai-validate.cjs` 6 用例全过。
- 真实线稿 JPEG → true；截屏彩色 JPEG → false 且 note 含比例。
- GIF → null，UI「未校验」。

**风险**：JPEG 解码耗时 → 对策：1024 图 <100ms，可接受；超 500ms 记日志。

**人日**：0.5

---

## P1-3 结果卡操作（下载/放大/单张重生成/删除）

**目标**：结果可对比、可保存、可清理。

**根因**：`js/ai.js:179-184` 仅两个按钮；`:183` 重生成等于整批重来。

**改动文件**

| 文件 | 改动 |
| --- | --- |
| `js/ai.js` | 卡片操作、lightbox、单张重生成、删除、清空 |
| `index.html` | lightbox 容器 |
| `css/style.css` | 卡片/大图样式 |
| `server/server.js` | `?download=1` 头 |

**步骤**

1. 缩略图点击开 lightbox（Esc/遮罩关闭）。
2. 下载走 `?download=1`，文件名 `ai-<id>.<ext>`。
3. 重生成只发 1 张，使用该卡 `prompt/size/detail`，新卡置顶。
4. 删除仅移除引用；清空二次确认。
5. 单张加载态与失败态。

**验收**

- 下载文件可打开，扩展名与 MIME 一致。
- 重生成后旧卡仍在、新卡在顶部。
- 删除后刷新不复活；清空后列表为空但 TTL 内 URL 仍可访问。

**风险**：lightbox 遮挡快捷键 → 对策：打开时暂停画布快捷键，关闭恢复。

**人日**：0.75

---

## P1-4 矢量化可控（Otsu/反相/竞态/统计）

**目标**：默认自动阈值、可反相、无乱序、有加载态。

**根因**：`js/ai.js:199` 固定 128；`:238-249` 无取消；`server/server.js:157-168` 无 Otsu/反相。

**改动文件**

| 文件 | 改动 |
| --- | --- |
| `server/ai/vectorize.js`（新） | `otsuThreshold/toGray/run`、预设表 |
| `server/server.js` | `/vectorize` 新参数 |
| `js/ai.js` | `vecSeq`、abort、加载态、统计行、自动/手动、反相、预设 |
| `test-ai-vectorize.cjs`（新） | 6 用例 |

**步骤**

1. 灰度 + 直方图 + Otsu，clamp [32,224]，单峰回退 128。
2. 反相在灰度阶段做。
3. 预设 `line/clean` 参数表见 03 分册 2.1。
4. 返回 `threshold_used/auto/invert/preset/paths/ms`。
5. 前端序号 + abort + 200ms 防抖；确认按钮门控。
6. 单测：Otsu 区间、单峰回退、确定性、反相、预设差异、损坏图。

**验收**

- 快速拖 10 次，最终预览 = 最后阈值；加载中确认禁用。
- 统计行显示「阈值 142（自动）· 3 条路径 · 120ms」。
- 同图同参两次 SVG 全等。
- 确认后 `state.svgSource==='ai-generate'` 且控制台 0 error。

**风险**：Otsu 对低对比失准 → 对策：显示阈值 + 手动 + clean 预设。

**人日**：0.75

---

## P1-5 快照元数据（提示词/模型/阈值）

**目标**：快照能回答「这张图怎么来的」。

**根因**：`js/main.js:152` 只有 `source`；`js/ui.js:1223` 只展示来源；`loadSvg` 不收元数据。

**改动文件**

| 文件 | 改动 |
| --- | --- |
| `js/main.js` | `state.aiMeta`、`loadSvg/onFile` 增参、`captureParams` 写 `aiMeta` |
| `js/ui.js` | 详情「生成信息」行 |
| `js/ai.js` | 确认载入时组装 `aiMeta` |

**步骤**

1. `loadSvg(text,name,source,aiMeta)`；旧调用缺省 null。
2. `captureParams()`：`source==='ai-generate' && aiMeta` 时写入。
3. 详情展示：provider/model · size · detail · 阈值（自动/手动）· 时间；提示词单独一行。
4. 缺省显示「—」。

**验收**

- 保存 AI 快照 → 详情显示五件套。
- 旧快照 → 显示「—」，不报错。
- 快照 JSON 增量 <2KB。

**风险**：快照体积 → 对策：只存 meta，不存 SVG/base64。

**人日**：0.25

---

## 依赖与并行

```
G0 契约冻结
 ├─ P0-1 提示词 ─────────────┐
 ├─ P0-2 Provider 超时 ──────┤
 ├─ P0-3 取消/计时 ← P0-2 ───┤
 ├─ P0-4 批量/额度 ← P0-2 ───┤
 └─ P0-5 诚实/绑定 ──────────┘
                │
              G1（真实 5 条 ≥4/5 + S3–S6）
                │
 ├─ P1-1 落盘/恢复 ──┬─> P1-3 卡片操作
 ├─ P1-2 校验三态 ───┤
 ├─ P1-4 矢量化 ─────┘
 └─ P1-5 快照 meta ← P1-1/P1-4
                │
              G2（S7–S11 + 单测）
                │
              G3（冒烟 + 文档）
```

## P0 退出标准（逐条可验）

- [ ] `node test-ai-prompt.cjs` 12/12
- [ ] `node test-ai-provider.cjs` 8/8
- [ ] 真实 5 条主体 ≥4/5；对抗 3/3（`baseline.md` 记录）
- [ ] 选 2 张 = 2 个请求；取消后无后续
- [ ] 超时假上游 → 504/10003，按钮 1s 复位
- [ ] 额度 0 → 按钮禁用 + 429/10001
- [ ] 未配置模型 → 400/10003，不出 mock 图
- [ ] 服务端仅监听 `127.0.0.1`（默认）
- [ ] 控制台 0 error

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-25 | 首版：P0 5 卡 + P1 5 卡 |
