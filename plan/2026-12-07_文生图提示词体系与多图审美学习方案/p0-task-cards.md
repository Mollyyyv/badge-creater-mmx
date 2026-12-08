# P0 任务卡（可直接开工）

> 本文件把总册与分册的结论拆成**可独立开工、可独立验收**的任务卡。每卡：目标 / 根因 / 改动文件 / 步骤 / 验收 / 风险。
> 顺序按 P0 → P1 → P2；同阶段内标【并行】的卡可同时做（不共享文件）。

## P0 阶段（提示词体系 + 输入框提示）

### P0-1 · 系统提示词 v2（`server/ai/prompt.js`）

**目标**：内置提示词按《画面约束提示词.md》工程化为七段，含 9 个数字约束。
**根因**：`server/ai/prompt.js:17-25` 只有「留白 8%」一个数字，缺占画比/留白阈值/线宽分级/黑块上限/前后关系/状态识别线。
**改动文件**：

| 文件 | 改动 |
| --- | --- |
| `server/ai/prompt.js` | 替换 `STYLE/COMPOSITION/FORBIDDEN`；新增 `LINE_V2/COLOR_V2/FORBIDDEN_V2/NEGATIVE_EN/PREFERENCE_HEADER`；新增 `assemblePromptV2`；`PROMPT_LIMITS.maxTotal` → 1000；`DETAIL_TEXT` 换 01 册 §2.3 文案；新增 `DUPLICATE_TERMS`、`PROMPT_VERSION='v2'` |
| `test-ai-prompt.cjs`（新增） | 纯函数单测 14 条 |

**步骤**：

1. 在 `prompt.js` 中按 `01-prompt-system.md` §2.2 **逐字**粘贴六个常量；段名用 `【风格】【构图】【线条】【用色】【细节】【禁止】【偏好】`。
2. 实现 `assemblePromptV2({ prompt, detail, variant, prefsApplied })`：`ORDER_V2` 拼接 → 变体补丁追加到对应段末尾（`；此外，` 前缀由补丁自带则不加） → 可选【偏好】→ 总长 ≤1000。
3. 旧 `assemblePrompt(provider, opts)` 保持签名，内部 `return assemblePromptV2({ prompt: o.prompt, detail: o.detail })`，避免 `server.js` P0 期间必须同步改。
4. `DETAIL_TEXT` 三档按 01 册 §2.3 替换。
5. 写 `test-ai-prompt.cjs`：断言段顺序、每段非空、含 `60%–70%`/`≥4%`/`1.8%–2.2%`/`15%`/`0.4%` 五个数字、禁止段含「文字」「外框」、`maxTotal` 超限抛 10002、`simple` 与 `rich` 文案不同。

**验收**：`node test-ai-prompt.cjs` 全绿；人工比对 01 册 §3 示例。

**风险**：v2 过长稀释主体（R1）→ 主体仍第一段；`AI_PROMPT_VERSION=v1` 环境开关保留（默认 v2）。

---

### P0-2 · status v3 + `prompt_used` 回传【并行】

**目标**：前端拿到 `limits.max_total`、重复检测词典；结果卡能查看完整提示词。
**根因**：`server/server.js:345-349` 的 `limits` 无 `max_total`；`prompt_used` 只在响应顶层，未写入 `data[0]`（`server.js:202-213`）。
**改动文件**：

| 文件 | 改动 |
| --- | --- |
| `server/server.js` | status 增 `limits.max_total`、`prompts:{version, duplicate_terms}`、`version:3`；`store.save` 的 `meta` 已含 `prompt_used`（`store.js:142`），需在 `publicMeta` 暴露 `prompt_used` |
| `server/ai/store.js` | `publicMeta` 增 `prompt_used: rec.prompt_used \|\| ''` |
| `test-ai-api.cjs` | 断言 `version===3`、`limits.max_total===1000`、`prompts.version==='v2'`、`data[0].prompt_used` 非空 |

**步骤**：

1. `prompt.js` 导出 `DUPLICATE_TERMS`（`{term, group}[]`），`server.js` 在 status 里只回 `term` 字符串数组（减少体积）。
2. `publicMeta` 增字段；旧 sidecar 无该字段时回 `''`。
3. 改测试断言（同时把现有 `version===2` 改为 3）。

**验收**：`node test-ai-api.cjs` 全绿；`curl /api/ai/status` 可见新字段。

**风险**：旧测试红（R8）→ 同卡内同步改断言。

---

### P0-3 · 输入框提示 + 「不用再写」+ 重复检测【并行，与 P0-2 不共享文件】

**目标**：用户看到「只需描述什么/不用说明什么」，重复内容实时提示。
**根因**：`index.html:1001` 只有一句「系统自动补黑白线稿约束」，无「不用写」清单；`js/ai.js` 无任何重复检测。
**改动文件**：

| 文件 | 改动 |
| --- | --- |
| `index.html` | 按 `04-frontend-ux.md` §2 替换 AI 卡提示词区 |
| `js/ai-repeat.js`（新增） | `NS.aiRepeat.detect(input, terms)` + `FALLBACK_TERMS`（01 册 §2.4 词典副本） |
| `js/ai.js` | `refreshStatus` 保存 `ai.prompts`；`input` 事件调 `detect` 并控制提示条 |
| `css/style.css` | `.ai-prompt-title`、`.ai-no-repeat`、`.ai-repeat-hint` |
| `test-ai-repeat.cjs`（新增） | 纯函数：命中/未命中/多组归并/英文大小写 |

**步骤**：

1. 结构按 04 册 §2 落 DOM（文案逐字）。
2. `detect()` 返回 `{hits:[{group,label,words}], count}`；不修改输入。
3. 提示条文案按 04 册 §4；`count===0` 时 `hidden`。
4. 单测：`『黑白线稿，居中，不要外框和文字』` → `count>=3`。

**验收**：S4；U1、U2；`node test-ai-repeat.cjs` 全绿。

**风险**：词典与提示词漂移 → 词典只在 `prompt.js` 定义一次，前端仅副本并在 status 缺失时兜底。

---

## P1 阶段（多图变体）

### P1-1 · 变体引擎 `server/ai/variants.js`

**目标**：确定性变体计划与逐字补丁。
**根因**：`js/ai.js:228` 每张请求体完全相同；服务端无变体钩子。
**改动文件**：

| 文件 | 改动 |
| --- | --- |
| `server/ai/variants.js`（新增） | §3 全部：`VARIANT_AXES`、`EXCLUSIVE`、`AXIS_ORDER`、`plan`、`build`、`scoreOf`、`MAX_VARIANTS=4` |
| `test-ai-variants.cjs`（新增） | 16 条断言 |
| `server/ai/prompt.js` | `assemblePromptV2` 支持 `variant` 注入 |

**步骤**：

1. 逐字抄 02 册 §2 的 17 个变体文案（中性档 `promptPatch: ''`）。
2. 实现 `score`、稳定排序、轮转、画像覆盖、互斥、兜底（02 册 §3.1 伪代码）。
3. 写测试：确定性、数量、互不重复、互斥、覆盖、注入精度、补丁长度、声明句存在。

**验收**：V1–V7。

**风险**：文案被「优化」导致偏离（R2）→ 单测断言每档 `promptPatch` 包含「不形成外框」或等价声明。

---

### P1-2 · 服务端批量语义（`server/server.js`）【依赖 P1-1】

**目标**：`batch 1..4`、`variantIndex`、`groupId` 全链路。
**根因**：`server/server.js:165,210,347` 固定张数 2、`batch_ignored`。
**改动文件**：`server/server.js`、`server/ai/store.js`、`test-ai-api.cjs`。

**步骤**：

1. 读 `batch`（clamp 1..4）、`variantIndex`（clamp 0..batch-1）、`groupId`（正则，否则生成）。
2. `plan({count: batch, prefs: null, detail})` → 取第 `variantIndex` 项 → `assemblePromptV2`。
3. `store.save` meta 增 `group_id/variant_id/variant_label`（+`axes` 存 JSON 字符串）；`publicMeta` 暴露。
4. 响应增 `variant`、`group_id`、`batch_clamped`；`batch_ignored` 暂保留恒 `false`。
5. 测试：N=3 三次请求 → 三份 `prompt_used` 不同且差异段 ≤2；`batch=5` → `batch_clamped:true` 且只影响计数语义（仍只出 1 张）。

**验收**：S5、S6。

**风险**：与旧测试冲突（R8）→ 同卡同步。

---

### P1-3 · 张数 1–4 + 变体网格（前端）【依赖 P1-2】

**目标**：用户可选 1–4 张，结果按组网格展示并带变体标签。
**根因**：`js/ai.js:653` 滑杆 `max:2`；`js/ai.js:346-348` 结果单列无分组。
**改动文件**：`js/ai.js`、`index.html`（滑块区无结构改动）、`css/style.css`。

**步骤**：

1. `DEFAULT_LIMITS.max_batch=3`；滑杆 `max:4`、`value:3`；`ai.batch` 持久化 `badge.aiVariantN`。
2. 生成循环改 `variantIndex:i, batch:N, groupId`；先建 N 个占位卡（04 册 §5.2）。
3. `addResult(meta, variant)` 分组渲染（04 册 §3）；历史结果进「更早结果」。
4. 生成中禁用滑杆；`remain<N` 时降张数并显示原因（04 册 §5.1）。

**验收**：U3–U6、V9。

**风险**：窄面板按钮挤行（R10）→ `<340px` 单列。

---

## P2 阶段（审美学习）

### P2-1 · 画像存储 `server/ai/prefs.js` + `store.patch`

**目标**：选择事件 → 画像 → 摘要，可容错可重置。
**根因**：`server/ai/store.js` 无更新接口；无任何偏好文件。
**改动文件**：`server/ai/prefs.js`（新增）、`server/ai/store.js`（`patch`）、`test-ai-prefs.cjs`（新增）。

**步骤**：按 03 册 §3 实现 `record/reset/summary/applied`；原子写；损坏 → `.bak` + `recovered`。

**验收**：P1–P5、P8–P10。

---

### P2-2 · 三端点（prefer / prefs / prefs/reset）【依赖 P2-1】

**目标**：首选可持久。
**改动文件**：`server/server.js`、`test-ai-api.cjs`。

**步骤**：按 03 册 §6.1 实现；`prefer` 内先取消同组旧首选再写新首选再 `record`；响应含 `applied`。

**验收**：S7、P11。

---

### P2-3 · 画像回写提示词 + 变体排序【依赖 P2-1】

**目标**：下一批生成体现偏好。
**改动文件**：`server/ai/prompt.js`（【偏好】段）、`server/ai/variants.js`（`plan` 接 prefs）、`test-ai-variants.cjs`（覆盖用例）、`test-ai-prompt.cjs`（偏好段用例）。

**步骤**：`server.js` 在 `text2image` 里 `const prefs = aiPrefs.summary()` → 传 `plan` 与 `assemblePromptV2`；`applied` 最多 2 项。

**验收**：S8、P6、P7。

---

### P2-4 · 前端首选 + 画像面板【依赖 P2-2】

**目标**：点选最满意、看到并纠正画像。
**改动文件**：`js/ai.js`、`index.html`、`css/style.css`、`js/help-content.js`。

**步骤**：按 04 册 §5.3、§5.4 与 §4 文案实现。

**验收**：U7–U9；S9。

---

## P3 阶段（收口）

| 卡 | 内容 | 验收 |
| --- | --- | --- |
| P3-1 | 删除 `batch_ignored` 旧字段与 v1 常量；更新全部测试与帮助文案 | 全测试绿；无死代码 |
| P3-2 | 真实 doubao 基准回归（5 条 × 1 张 + 3 条对抗） | S2 ≥23/25、S3 3/3 |
| P3-3 | `plan/2026-11-25_AI文生图第一轮优化方案/提示词.md` 追加 v2 章节（新旧对照） | 文档同步 |
| P3-4 | 演示脚本一次跑通（总册 §10） | 10 分钟全过 |

## 依赖与并行

```
P0-1 ──┬─> P1-1 ─> P1-2 ─> P1-3
P0-2 ──┘             │
P0-3 ────────────────┘（前端，与后端口径无关，可全程并行）
P1-2 ─> P2-1 ─> P2-2 ─> P2-4
          └────> P2-3 ──┘
P2-3/P2-4 ─> P3-*
```

| 并行组 | 卡片 | 共享文件？ |
| --- | --- | --- |
| 组 1 | P0-1 与 P0-3 | 否（`prompt.js` vs `index.html/js/ai-repeat.js`） |
| 组 2 | P0-2 与 P0-3 | 否 |
| 组 3 | P2-1 与 P2-4（骨架先行） | `js/ai.js` 仅 P2-4 动 |

## P0 退出标准（逐条可验）

- [ ] `node test-ai-prompt.cjs` 通过（≥14 断言）
- [ ] `node test-ai-repeat.cjs` 通过（≥6 断言）
- [ ] `node test-ai-api.cjs` 通过（含 status v3 断言）
- [ ] 页面输入框显示「只需写主体与状态」，折叠区 7 类齐全
- [ ] 粘贴含「黑白线稿/居中/外框」的描述出现提示条
- [ ] 5 条基准盲评 ≥20/25（G-P0 门，人工）
