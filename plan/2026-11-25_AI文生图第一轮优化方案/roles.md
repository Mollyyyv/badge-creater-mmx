# 多角色分工与接口契约

> 目的：让方案变成可并行、可评审、可交接的角色产物。
> 铁律：接口先冻结，实现各自独立；每天一次短同步只对接口与阻塞。

## 1. 角色与交付物

| 角色 | 代号 | 负责 | 交付物 | 不负责 |
| --- | --- | --- | --- | --- |
| 主控/架构 | E | 契约冻结、阶段门、冲突裁决、文档真源 | 总册定稿、评审记录、ADR | 不写业务代码 |
| 后端链路 | A | 提示词组装、provider 适配、超时、路由、磁盘缓存、额度 | `server/ai/prompt.js`、`providers.js`、`store.js`、`server.js` | 不改前端 DOM/样式；不调 vtracer 参数 |
| 前端交互 | B | AI 模块 UI、批量循环、取消、结果卡、恢复、快照联动 | `js/ai.js`、`index.html`、`css/style.css`、`js/main.js`、`js/ui.js`、`js/help.js` | 不写图像算法；不改 provider 请求体 |
| 图像算法 | C | 灰度三态校验、Otsu、反相、预设、矢量化统计 | `server/ai/validate.js`、`vectorize.js`、对应单测 | 不改路由；不改前端 |
| QA/验收 | D | 单测、冒烟、真实回归、基线维护 | `test-ai-*.cjs`、`scripts/ai-smoke.mjs`、`baseline.md` | 不改业务逻辑；只提缺陷与证据 |

## 2. 接口契约（先冻结，再并行）

### 2.1 A → B（HTTP，唯一真源=总册 3.1）

```
GET  /api/ai/status
  → { code:0, provider, configured:{mock,openai,doubao}, models:{mock,doubao,openai},
      quota:{today_used,today_limit,remain}, limits:{max_prompt:120,max_batch:2,sizes:[]}, version:2 }

POST /api/ai/text2image
  ← { model, prompt, size, detail }
  → { code:0, provider, model, fallback:false, elapsed_ms, prompt_used,
      data:[ImageItem], quota } | { code, msg, quota? }

GET  /api/ai/results?limit=20
  → { code:0, data:[ImageMeta] }

GET  /api/ai/image/:id[?download=1]
  → binary / 404

POST /api/ai/vectorize
  ← { imageId, threshold?, autoThreshold?, invert?, preset? }
  → { code:0, data:VectorizeResult } | { code, msg }
```

**冻结项**：字段名、单位、枚举值、错误码、HTTP 状态。任何一方要改，走评审门 G0 重签。

### 2.2 C → A（Node 函数）

```js
// server/ai/validate.js
validate(buffer: Buffer, mime: string)
  → { is_valid: boolean|null, color_ratio: number, note: string,
      width: number, height: number }

// server/ai/vectorize.js
run(buffer: Buffer, opts: {
  threshold?: number, autoThreshold?: boolean, invert?: boolean, preset?: 'line'|'clean'
}) → { svg: string, threshold_used: number, auto: boolean, invert: boolean,
      preset: 'line'|'clean', paths: number, ms: number }
```

### 2.3 B → A（前端请求）

- 不发送系统约束文本，只发送 `prompt`（≤120）与 `detail`。
- 每张图一个请求；不发送 `batch>1`。
- 请求携带 `AbortSignal`；服务端不感知取消（客户端中止连接）。

### 2.4 B → 快照（`main.js` / `ui.js`）

```js
loadSvg(text, name, source, aiMeta?)
handlers.onFile(text, name, source, aiMeta?)
captureParams() → { ..., source, aiMeta? }
```

`aiMeta` 结构见 02 分册 2.4；缺省 `null`。

## 3. 评审门

| 门 | 时点 | 通过条件 | 责任人 |
| --- | --- | --- | --- |
| G0 契约冻结 | 开工前 | 总册第 3 章 + 本文件签字；字段/错误码无歧义 | E，A/B/C 会签 |
| G1 P0 验收 | 2.5 天后 | 总册 S3/S4/S5/S6 + 5 条真实主体 ≥4/5 | E + D |
| G2 P1 验收 | 5.5 天后 | S7/S8/S9/S10/S11；单测全绿 | E + D |
| G3 交付 | 6.5 天后 | S12；冒烟 8/8；控制台 0 error；文档同步 | E |

## 4. 冲突解决

| 冲突 | 规则 |
| --- | --- |
| 数据契约字段不一致 | 以总册第 3 章为准，分册只能补充 |
| 视觉/交互 与 性能 冲突 | 先保性能底线（总册第 7 章），视觉让步 |
| 实现分歧（如 Otsu 放前端还是后端） | 已决策放后端；若推翻，写 1 页 ADR（背景/选项/决定/代价）再改 |
| 进度冲突 | 保 P0；P1 可裁剪到「落盘 + 三态 + 下载」三项最小集 |

## 5. 交接清单

### A 后端链路

- [ ] `prompt.js` 单测通过，`prompt_used` 随响应返回
- [ ] `providers.js` 超时/url/b64 归一化通过
- [ ] 未配置 provider 返回 400/10003，不再回退 mock
- [ ] `store.js` 落盘/TTL/LRU 通过
- [ ] `/status` 含 `configured/models/limits/version`
- [ ] 默认绑定 `127.0.0.1`，`HOST` 可覆盖

### B 前端交互

- [ ] 删除 `styleHint`，改传 `detail`
- [ ] 批量 1–2、逐张上卡、取消生效
- [ ] 结果累积 + localStorage 引用 + 刷新恢复
- [ ] 三态徽章、mock 横幅、下载、lightbox、删除
- [ ] 矢量化弹窗序号/abort/加载态/统计
- [ ] 快照 `aiMeta` 写入与展示

### C 图像算法

- [ ] JPEG/PNG/未知格式三态
- [ ] Otsu 区间、单峰回退、clamp
- [ ] 反相与预设参数表
- [ ] 确定性（两次 SVG 全等）
- [ ] 空图/损坏图不抛未捕获异常

### D QA

- [ ] 6 个单测 + 1 个冒烟可一键跑
- [ ] 真实回归 5+3 记录到 `baseline.md`
- [ ] 性能数据回填总册第 7 章
- [ ] 缺陷单附复现步骤与截图

## 6. 并行与依赖

```
G0 契约冻结
   │
   ├── A(后端链路) ──┬──> C(校验/矢量化) ──> A 集成
   │                 └──> B(前端交互) ──> 集成联调
   │
   └── D(QA) 同步写单测骨架（可先 mock 契约）
                     │
                 G1 ─┴─> P1（结果生命周期/矢量化/快照）──> G2 ──> G3
```

关键路径：A 的 `prompt.js + providers.js`（P0 第一天）→ B 的批量/取消（第二天）→ C 的 validate（第二天）→ P1 的 store/vectorize。

## 7. 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-25 | 首版：角色、契约、评审门、交接清单 |
