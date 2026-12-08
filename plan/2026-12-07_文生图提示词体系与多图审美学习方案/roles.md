# 多角色分工与接口契约

> 目的：让本方案变成可并行、可评审、可交接的角色产物。
> 代码量不大（4 个新文件 + 5 个改动文件），角色按**文件所有权**划分，避免同文件冲突。

## 1. 角色与交付物

| 角色 | 代号 | 负责 | 交付物 | 不负责 |
| --- | --- | --- | --- | --- |
| 主控 | OPS | 拍板待确认项、阶段门签字、帮助文案终审 | 签字记录、变更记录 | 写代码 |
| 提示词工程 | PE | `server/ai/prompt.js` 全部文案与组装 | `prompt.js`、`test-ai-prompt.cjs` | 变体算法、画像 |
| 变体工程 | VE | `server/ai/variants.js`、`server/ai/prompt.js` 的变体**注入钩子**（只加参数，不改文案） | `variants.js`、`test-ai-variants.cjs` | 改 v2 文案 |
| 学习工程 | LE | `server/ai/prefs.js`、`server/ai/store.js`、`server/server.js` 三条新路由 | `prefs.js`、`test-ai-prefs.cjs`、路由 | 提示词文案 |
| 前端 | FE | `index.html`、`js/ai.js`、`js/ai-repeat.js`、`css/style.css`、`js/help-content.js` | 01 册 §2 结构与 04 册全部 | 后端逻辑 |
| QA | QA | 4 个测试文件、基准盲评、演示脚本复演 | 测试报告、评分表 | 改实现 |

## 2. 接口契约（先冻结，再并行）

### 2.1 PE → VE（提示词组装）

```ts
// server/ai/prompt.js 导出（冻结）
assemblePromptV2(opts: {
  prompt: string;                          // 1..120
  detail?: 'simple' | 'standard' | 'rich'; // 缺省 'standard'
  variant?: Variant;                       // 缺省 null
  prefsApplied?: VariantAxisBias[];        // 缺省 []
}): string;                                // 超 1000 抛 {code:10002}

DUPLICATE_TERMS: Array<{ term: string; group: string }>;
PROMPT_LIMITS: { max: 120; maxTotal: 1000 };
PROMPT_VERSION: 'v2';
```

**注入契约**：`variant.axes[0].axis` 决定补丁追加到哪一段，映射表（冻结）：

| axis | 追加段 |
| --- | --- |
| `composition` | 【构图】 |
| `line` | 【线条】 |
| `scale` | 【构图】 |
| `ornament` | 【细节】 |
| `view` | 【构图】 |
| `margin` | 【构图】 |

追加格式：`原段文本 + ' ' + variant.promptPatch`（补丁以「此外，」开头，PE 不加前缀）。

### 2.2 VE → LE（服务端调用）

```ts
// server/ai/variants.js 导出（冻结）
MAX_VARIANTS: 4;
VARIANT_AXES: Record<AxisId, { label: string; levels: Array<{ key: string; label: string; neutral: boolean; patch: string }> }>;
plan(opts: { count: number; prefs: PrefsSummary | null; detail: string }): Variant[];
build(item: { axis: AxisId; level: string; score: number }): Variant;
```

`plan()` **禁止**读 `Date.now()`、`Math.random()`、文件系统、环境变量。

### 2.3 LE → VE / PE（画像摘要）

```ts
// server/ai/prefs.js 导出（冻结）
createPrefs(opts?: { file?: string }): {
  summary(): PrefsSummary;                   // 总册 §3.3
  record(input: { groupId: string; chosen: GeneratedImageMeta; siblings: GeneratedImageMeta[] }): { event: PrefEvent; summary: PrefsSummary };
  reset(opts?: { axis?: AxisId }): PrefsSummary;
  load(): { file: PrefsFile; recovered: boolean };
};
```

`summary().applied` 是 VE/PE 唯一可消费的「画像结论」，**不得**在 VE/PE 里自行读 `.prefs.json`。

### 2.4 LE → FE（HTTP，冻结）

见总册 §3.6；前端只依赖响应字段，不依赖实现。

### 2.5 FE 契约

```ts
// 前端内部（js/ai.js）
interface AiResultView extends GeneratedImageMeta {
  group_id: string; variant_label: string; preferred: boolean;
}
addResult(meta: GeneratedImageMeta): void;   // 分组逻辑在内部
```

## 3. 评审门

| 门 | 时点 | 通过条件 | 责任人 |
| --- | --- | --- | --- |
| M1 文案冻结 | P0 开工前 | 01/02 册所有逐字文案无 `TBD`，主控确认 | OPS |
| M2 接口冻结 | P0 开工前 | §2 五个签名确认 | OPS + 四工程 |
| G-P0 | P0 结束 | `test-ai-prompt` + `test-ai-repeat` + `test-ai-api` 全绿；盲评 ≥20/25 | OPS |
| G-P1 | P1 结束 | `test-ai-variants` 全绿；盲测「看得出侧重」≥70% | OPS |
| G-P2 | P2 结束 | `test-ai-prefs` 全绿；S7–S10 通过 | OPS |
| G-P3 | P3 结束 | 全测试绿；演示脚本通过 | OPS |

## 4. 冲突解决

- 数据契约冲突 → **以总册 §3 为准**。
- 文案冲突 → 以 **01/02 册逐字文案**为准（总册是结构真源，分册是文本真源）。
- 体验与提示词长度冲突 → **先保提示词可读性**（≤1000 字），再谈所谓「更详细」。
- 实现分歧 → 写 1 页 ADR（背景 / 选项 / 决定 / 代价），存于本目录 `adr/`。

## 5. 交接清单

**PE**

- [ ] `prompt.js` 六个常量与 01 册 §2.2 逐字一致
- [ ] `assemblePromptV2` 按 §2.1 签名
- [ ] `DUPLICATE_TERMS` 与 01 册 §2.4 一致
- [ ] `test-ai-prompt.cjs` 提交

**VE**

- [ ] 17 个变体文案与 02 册 §2 逐字一致
- [ ] `plan()` 确定性单测通过
- [ ] 互斥 X1–X6 单测通过
- [ ] 补丁映射表与 §2.1 一致

**LE**

- [ ] `createPrefs` 签名与 §2.3 一致
- [ ] 三端点与总册 §3.6 一致
- [ ] 损坏兜底单测通过
- [ ] `store.patch` 白名单生效

**FE**

- [ ] DOM 与 04 册 §2 一致
- [ ] 全部文案与 04 册 §4 逐字一致
- [ ] 占位卡 → 替换流程可用
- [ ] 窄面板单列

**QA**

- [ ] 4 个测试文件全绿
- [ ] 盲评表已填（01 册 §6）
- [ ] 演示脚本记录

## 6. 并行与依赖

```
M1/M2 冻结
   │
   ├── PE: P0-1 ─────────────┐
   ├── FE: P0-3 ─────────────┤
   ├── LE: P0-2 ─────────────┤
   │                         ▼
   │                     G-P0 门
   │                         │
   ├── VE: P1-1 ◄────────────┘──> P1-2（LE）──> P1-3（FE）──> G-P1
   │
   └── LE: P2-1 ──> P2-2 ──> P2-4（FE）
             └────> P2-3（VE+PE）──> G-P2 ──> P3 ──> G-P3
```

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-07 | 首版：六角色、五个冻结接口、六个评审门、交接清单 |
