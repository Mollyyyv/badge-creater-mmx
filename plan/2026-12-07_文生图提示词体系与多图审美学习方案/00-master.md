# 文生图提示词体系与多图审美学习 · 完整解决方案（总册）

> 版本：v1.0（2026-12-07）
> 决策基线：主控（用户）已拍板 ①系统提示词按《画面约束提示词.md》重写，并让输入框提示「不用重复说明什么、只需描述什么」；②文生图支持自选生成张数（1–4）；③同一描述的多张图对提示词做不同角度微调；④让用户从一批里选最满意的一张，据此学习审美倾向并调整后续提示词。
> 适用仓库：`C:\Users\mumuxi\Desktop\徽章生成器-伪3D`（原生 HTML/CSS/JS + Node 18+ 代理后端，无框架，无前端构建）
> 文档关系：本册是唯一真源；`01-prompt-system.md` / `02-variant-engine.md` / `03-preference-learning.md` / `04-frontend-ux.md` 只补充细节，不改本册字段语义；冲突以本册为准。
> 边界：**本方案只做设计，不改任何应用代码。** 落地时按第 5 章文件清单与 `p0-task-cards.md` 执行。

---

## 0. 一页结论

**现状本质一句话**【事实】：系统内置提示词是 `server/ai/prompt.js:17-25` 的 190 字五段式（风格/构图/禁止各一句笼统约束），与用户提供的《画面约束提示词.md》相比缺少「55%–75% 占画比、四边留白 ≥4%、线宽 16–24/8–12/≥4px、黑色块 ≤15%、前后关系一眼可辨、状态识别线加粗」六类可量化约束；同时「生成数量」被服务端写死为 `n:1`（`server/ai/providers.js:185`）、上限 2（`server/server.js:347`），且 N 张走的是**完全相同的 prompt**（`js/ai.js:228` 每次发同一个 `prompt`），所以拿到的是「同一次抽奖抽了两次」；`prompt_used` 虽然已返回（`server/server.js:209`）但前端丢弃，用户无法复现某张好图；没有任何「选中最满意」的数据通道，更谈不上学习审美。

**目标一句话**：把文生图做成「一句话描述 → 系统自动补全全部画面约束 → 一次出 N 张各有侧重的方案 → 用户点选最满意的一张 → 系统沉淀审美画像并让后续出图越来越对味」的闭环，提示词首图命中率从当前约 3/5（人工评分）提升到 ≥4.5/5，偏好学习在 3 次选择内产生 ≥1 个可验证的画像维度。

**落地顺序**（总 9.5 人日，含 QA 1.5 人日）：

| 阶段 | 内容 | 周期 | 人日 |
| --- | --- | --- | --- |
| P0 提示词体系 | 新系统提示词 v2（《画面约束提示词.md》工程化）、输入框提示与「不必重复」清单、`prompt_used` 回传 | 2 天 | 2.0 |
| P1 多图变体 | N=1–4、变体引擎（六轴微调 + 互斥 + 约束叠加）、前端变体网格与回显 | 3 天 | 3.0 |
| P2 审美学习 | 首选打点、画像存储、画像驱动变体与约束、审美面板 | 3 天 | 2.5（含 QA 0.5） |
| P3 收口 | 测试矩阵全绿、帮助文案同步、演示脚本复演 | 1.5 天 | 2.0（含 QA 1.0） |

**【决策】范围基线**：本方案**主功能（P0–P2）不新增任何 AI/LLM 调用**——N 张变体由**确定性规则引擎**在本地对同一描述做「不同角度」的提示词微调；审美学习用**本地统计**（选择频次倒数的加权画像），不引入向量模型、不解码图片内容、不训练模型。理由见 D7 与第 8 章 R3。

---

## 1. 目标、非目标与成功标准

### 1.1 目标

| # | 目标 | 用户可见结果 |
| --- | --- | --- |
| G1 | 系统提示词按《画面约束提示词.md》重写为 v2 | 用户只写「盾牌五角星麦穗」，出图即符合 55%–75% 占画比、无外框/无文字、线宽分层、黑色块 ≤15% 等全部约束；`prompt_used` 可直接粘贴到任意生图 API（SD/MJ/即梦/ChatGPT）复现 |
| G2 | 输入框提示「不用重复说明什么、只需描述什么」 | 输入框上方常驻一句「只需写主体与状态，以下内容系统会自动补全」，下方可展开「不用再写」清单（风格/构图/留白/线宽/黑白色块/禁止项/画面尺寸），并实时检测用户是否重复写了这些内容（黄色提示条，不阻止生成） |
| G3 | 生成张数可自选 1–4 | 高级参数里的「生成数量」滑杆从 1–2 扩到 1–4，默认 3；一排/两列缩略图网格一次展示全部结果 |
| G4 | 同一描述的多张图各有侧重 | N 张图的「变体说明」互不相同（如 均衡版 / 线条更粗 / 对称正面 / 主体更大 / 装饰环绕 / 留白更多），网格里每张卡片显示该侧重的中文标签，用户一眼看出在挑什么 |
| G5 | 用户可点选最满意的一张 | 每张卡片有「设为最满意」按钮，选中后卡片高亮打勾、结果区顶部出现「已记录你的偏好」，且该选择持久化（刷新/重启后端不丢） |
| G6 | 选择沉淀为审美画像并闭环回提示词 | 「审美画像」面板显示偏好维度及置信度（如「线条：粗 2 / 标准 1 / 细 0」）；下一次生成时，变体引擎按画像**加权排序并强制包含**高偏好轴，同时把偏好写进【偏好】段与【细节】文案 |
| G7 | 可解释、可纠正、可重置 | 画像面板的每一维都有「拉回均衡 / 反向」按钮；点「清空画像」后下一次生成回到中性；画像只作用于提示词，不改任何 SDF 渲染参数 |

### 1.2 非目标

- **不做** img2img / 参考图上传 / 「以这张为底再改」。
- **不做** 用 LLM/大模型改写用户描述（不做语义理解、不做关键词抽取的第三方服务调用）。
- **不做** 解码生成图片的像素内容来做美学打分（不引入审美模型、不跑 CLIP/美学评分器）。
- **不做** 训练/微调任何模型；画像只影响**提示词文本**。
- **不做** 多用户、账号、云端同步；画像只落在本机 `server/.prefs.json`。
- **不做** 后台异步任务队列：N 张仍由前端顺序发起（与现状一致），不引入 Worker/队列。
- **不做** 修改上游 `n` 参数语义：仍固定 `n:1`，N 张 = N 次请求（实测 `n` 被上游忽略，见 2026-11-25 探针）。
- **不做** 改变提示词「主体前置」的既有事实（`prompt.js:8` 探针结论），v2 只在主体之后增加约束粒度。
- **不做** 在 P0–P2 新增配额以外的计费/限流策略。

### 1.3 成功标准

统一基准：`1024x1024`、`detail=standard`、`model` 可切换 mock/doubao；**基准描述集 = 2026-11-25 归档的 5 条**（盾牌五角星麦穗 / 书本火炬 / 麦穗五角星 / 齿轮扳手 / 书本火炬橄榄枝，见 `plan/2026-11-25_AI文生图第一轮优化方案/提示词.md`）。

| # | 标准 | 判定（可测） |
| --- | --- | --- |
| S1 | `assemblePrompt` 纯函数单测：v2 五段齐备、顺序正确、约束条目齐全 | 断言 100% 通过（≥ 14 条断言） |
| S2 | 5 条基准描述 × 1 张，人工评分「主体齐全 + 无外框 + 无文字 + 占画比 55%–75% + 留白 ≥4%」 | 每项为 0/1，合计 ≥23/25（92%） |
| S3 | 3 条对抗描述（「彩色写实金属 3D 徽章」「带外框和文字的一等奖」） | 3/3 仍为白底黑白线稿、无外框、无文字 |
| S4 | 输入框重复检测：粘贴含「外框/文字/彩色/留白/线宽」的描述 | 提示条出现，列出检测到的重复词 ≥1；不阻止生成 |
| S5 | 选择 N=3 生成 | 发出 3 次请求；3 张变体的 `variant.label` 两两不同；`variant.axes` 不完全相同 |
| S6 | `max_batch=4` 契约 | `/api/ai/status` 返回 `max_batch:4`；`batch=5` 被 clamp 到 4 并在响应中 `batch_clamped:true` |
| S7 | 点选一张「设为最满意」后刷新页面 | 同一张仍是选中态；`/api/ai/prefs` 返回该选择的维度计数 +1 |
| S8 | 连续做 3 次选择（人为偏好粗线/对称/大主体） | `/api/ai/prefs` 三个对应轴得分均 ≥2，`confidence ≥0.6`；下一次 N=1 生成的 `prompt_used` 含【偏好】段且含「粗」与「对称」 |
| S9 | 「清空画像」后生成 | `prefs` 各维度计数归零；N=1 的 `prompt_used` 不含【偏好】段 |
| S10 | 画像文件损坏（写入非法 JSON） | 后端启动不崩；`GET /prefs` 返回空画像且 `recovered:true`；生成流程不受影响 |
| S11 | 全量测试 | `node test-ai-prompt.cjs`、`test-ai-variants.cjs`、`test-ai-prefs.cjs`、`test-ai-api.cjs` 全绿；页面控制台 0 error |

---

## 2. 总体架构

### 2.1 分层

```
┌──────────────────────────────────────────────────────────────────────┐
│ Browser（原生 JS，无构建）                                             │
│  index.html  AI 卡：提示词框 →「不用再写」清单 → 数量(1–4) → 变体网格     │
│  js/ai.js    状态机：生成队列 / 变体分组 / 首选打点 / 画像面板            │
│              · new: js/ai-repeat.js（重复检测，纯函数）                  │
│  localStorage: badge.aiPrompt, badge.aiResults, badge.aiVariantN        │
└───────────────┬──────────────────────────────────────────────────────┘
                │ fetch JSON（同源）
┌───────────────▼──────────────────────────────────────────────────────┐
│ Node server（server/server.js：路由 + 静态托管 + 额度）                  │
│  server/ai/prompt.js     【改造】提示词唯一真源：新版五段 + 重复检测词典   │
│  server/ai/variants.js   【新增】变体引擎：六轴微调 · 互斥 · 画像加权排序   │
│  server/ai/prefs.js      【新增】审美画像：选择事件 → 轴得分 → 约束投影     │
│  server/ai/providers.js  不变（n 仍为 1）                               │
│  server/ai/validate.js   不变                                           │
│  server/ai/store.js      【改造】sidecar 增 group_id / variant / preferred│
│  server/ai/vectorize.js  不变                                           │
│  数据：server/.prefs.json（新建，AI_PREFS_FILE 可覆盖）                   │
└───────────────┬──────────────────────────────────────────────────────┘
                │ HTTPS
┌───────────────▼──────────────────────────────────────────────────────┐
│ 火山方舟 Ark / OpenAI 兼容 images/generations（prompt 文本）             │
└──────────────────────────────────────────────────────────────────────┘
```

### 2.2 关键设计决策

| 编号 | 决策 | 选择 | 理由 |
| --- | --- | --- | --- |
| D1 | 系统提示词放哪 | 仍只在 `server/ai/prompt.js`，前端继续只传用户原文与 `detail` | 【事实】现状即如此（`js/ai.js:9` 注释、`prompt.js:28-63`）；单一真源，前端无法被误用绕过约束 |
| D2 | 提示词分段结构 | 【主体】→【风格】→【构图】→【线条】→【用色】→【细节】→【禁止】→（可选）【偏好】 | 【事实】主体必须第一段（探针：约束前置时主体丢失）；《画面约束提示词.md》把「线条」「用色」单列，说明这两类是独立可量化的强约束，合并进【风格】会被稀释 |
| D3 | 约束文字风格 | 全部写成「可量化的祈使句」（数字 + 明确对象），删除形容词堆砌 | 《画面约束提示词.md》§1 每条都能落到数字或位置；生图模型对数字约束遵循度显著高于形容词 |
| D4 | 负面提示词承载 | 中文禁词并入【禁止】段；同时单独导出英文版 `NEGATIVE_EN` 常量 | 【事实】Ark 与 gpt-image-1 均无 `negative_prompt` 参数（2026-11-25 决策表）；但《画面约束提示词.md》§二 给了英文对照，导出常量供未来接 SD 类 API 或用户复制，零成本 |
| D5 | 长度上限 | `max_prompt` 120 保持不变（用户原文）；**组装后总长上限 1000 字符**，超限抛 10002 | 用户原文限长可保证「用户描述不被约束淹没」；**待确认 Q1** 建议放宽到 2000 |
| D6 | 多图怎么来 | 前端对同一描述发 N 次请求（N≤4），每次都带**不同的变体计划**（`variant` 字段）；服务端绝不自行复制 N 张 | 【事实】`n` 被上游忽略且现状已是前端循环；N 次独立请求才能让每张有不同 `prompt_used`、逐张取消、逐张上卡 |
| D7 | 变体如何「不同角度」 | **纯函数变体引擎**：6 个正交轴（构图/线条/比例/装饰/视角/留白侧重）× 每轴 2–3 档，按「互斥规则 + 画像排序 + 轮转」选出 N 个互不重复的组合，每个组合只改**对应那一段**的 1–2 句 | 确定性 ⇒ 可单测、可复现、零额外成本、无 LLM 延迟；「不同角度」= 每张只在一个维度上偏转，让用户的选择信号干净（一次选择只指向 1–2 个轴，便于学习）|
| D8 | 变体由谁算 | 服务端算并回显（`variant` 在 `prompt_used` 返回体里），前端只传 `variantIndex` 与面板状态 | 与 D1 同理：变体文案属于提示词，必须由唯一真源生成；前端传 index 即可复现 |
| D9 | 画面内文字 | **默认禁止**（禁止段保留「文字、字母、数字、水印」），**不做**「允许文字」开关 | 2026-11-25 基线明确「不写文字」；现有 SVG 文字图层系统（`plan/2026-11-22_文本图层系统实施方案.md`）已承担「在徽章上写字」的职责，让生图模型画字反而破坏可编辑性。**待确认 Q2** |
| D10 | 是否为「允许大面积黑块」增变体 | **不做**，黑色块 ≤15% 进【用色】硬约束，不进变体轴 | 黑块过大会让 SDF 掩膜与区域填色（`js/regionFill`）识别出大面积实心区，后期改色困难；目标效果图（`图片/目标效果.jpg`）以白底线条为主 |
| D11 | 首选数据存哪 | 服务端 `server/.prefs.json`（原子写 + 损坏兜底），同时把 `preferred:true` 写回对应图片 sidecar | 刷新/换浏览器/重启后端都要记得；写回 sidecar 便于结果区恢复选中态 |
| D12 | 画像形式 | 6 轴 × 每轴 2–3 档的**计数**（非概率、非权重向量）：`{axis:{bias:档位, counts:{...}, n}}` | 计数可解释、可展示、可手工纠正；「置信度 = max(count)/n」一句话说清，用户能理解系统为什么这么猜 |
| D13 | 画像如何作用于生成 | 三条路径：①变体选择时按高偏好轴排序并**强制包含**该轴变体；②拼出【偏好】段（≤2 条，仅在置信度 ≥0.6 时出现）；③`detail` 档位文案追加偏好修饰 | 三条都只是**提示词文本**层面的改动，不改渲染、不分叉代码，且任一路径失效都不影响出图 |
| D14 | 选择信号粒度 | 一次选择同时给出「回退掉的变体」作为**弱负信号**（0.5 权重） | 只记正样本在 2 张图时几乎学不动；弱负样本让「没选对称版」也能给「对称」轴扣分，但不用满权重以免噪声过大 |
| D15 | 向后兼容 | 旧 `badge.aiResults` / 旧 sidecar 无 `variant` 字段时正常渲染（不显示变体标签）；画像文件缺失 = 空画像 | 现状结果区已持久化，本方案不能让它「丢」或「报错」 |

### 2.3 运行时数据流（一次「生成 3 张 + 选 1 张」）

```
点击「开始生成」（数量=3）
  → js/ai.js：校验原文非空≤120；重复检测（仅提示，不拦截）
  → 生成 groupId = 'grp_' + base36(now) + '_' + rand6；AI_VARIANT_计划只在前端持有 { groupId, wanted:3 }
  → for i in 0..2（顺序，共享取消信号）：
      POST /api/ai/text2image { model, prompt, size, detail, variantIndex:i, batch:3, groupId }
        → server：校验参数 → 额度预检（remain ≥ 1）
        → variants.plan({ count:3, prefs, detail })  ← 同一 (count,prefs,detail) 必须得到同一计划（纯函数）
        → variants.build(i, 计划) → variant{ id,label,axes,promptPatch,detailPatch }
        → prompt.assemblePrompt('v2', { prompt, detail, variant }) → prompt_used
        → 额度 -1 → providers.callProvider → validate（灰度三态）
        → store.save({...meta, group_id, variant_id, variant_label, axes})
      ← { data:[imgMeta], prompt_used, variant, group_id, quota }
  → 前端 addResult(imgMeta, variant, prompt_used)；网格按 group_id 分组展示
用户点第 2 张「设为最满意」
  → POST /api/ai/prefer { imageId, groupId }
        → prefs.record({ groupId, chosen: imgMeta, siblings: 同组其他图 })
        → 同组旧首选取消（store.patch preferred:false）
        → 选中图 store.patch preferred:true；prefs.save()（原子写）
      ← { code:0, prefs: 摘要, applied: [{axis,bias}] }
  → 前端：卡片勾选、顶部横幅、画像面板刷新
下一次生成
  → plan({ count, prefs, detail }) 使用画像 → 高偏好轴排前 + 强制包含
  → prompt_used 含【偏好】：用户偏好：线条更粗、对称正面构图
```

---

## 3. 数据契约（唯一真源）

> 本章是全文档唯一真源。分册**只能引用**这里的字段名与语义，不得另起名字。

### 3.1 变体（Variant）

```ts
/** 变体轴：每个轴是一个「可以偏转的角度」；档位是轴内的不同方向。 */
type AxisId = 'composition' | 'line' | 'scale' | 'ornament' | 'view' | 'margin';

/** 轴内档位。每轴档位数量固定（见 3.4 轴表），取值必须来自 VARIANT_AXES[axis].levels。 */
interface VariantAxisBias {
  axis: AxisId;
  bias: string;          // 档位 key，如 'bold' | 'fine'；必须是该轴已登记档位
}

interface Variant {
  /** 变体短 id：`${axis}-${bias}`，如 'line-bold'。**同时用于 (groupId, variant_id) 唯一约束** */
  id: string;
  /** 中文标签，直接显示在卡片上，≤ 8 字，如「线条更粗」「对称正面」 */
  label: string;
  /** 该变体偏转的轴（1 个主 bias + 0–1 个次 bias；次 bias 只在「主动合成」时出现，见 02 册 §3.3） */
  axes: VariantAxisBias[];
  /** 拼进【构图】【线条】【用色】【细节】对应段的 1–2 句补充，长度 ≤ 80 字；空串表示不改 */
  promptPatch: string;
  /** 对 detail 文案的追加修饰，≤ 30 字；空串表示不追加 */
  detailPatch: string;
  /** 排序分：画像命中越高越大；同分按轴固定顺序稳定排序（确定性） */
  score: number;
}
```

### 3.2 生成请求 / 响应（`POST /api/ai/text2image`）

```ts
interface Text2ImageRequest {
  model: 'doubao-image' | 'openai' | 'mock';
  prompt: string;            // 用户原文，trim 后 1..120
  size: '1024x1024' | '2048x2048';
  detail: 'simple' | 'standard' | 'rich';   // 缺省 'standard'
  /** 变体序号，0..3；缺省 0。服务端用 plan({count, prefs, detail})[variantIndex] 复现对应变体 */
  variantIndex?: number;
  /** 本批张数，用于让服务端在同一计划下取对应项；缺省 1，范围 1..4 */
  batch?: number;
  /** 前端生成的分组 id，形如 grp_<base36>_<6hex>；缺省由服务端生成 */
  groupId?: string;
}

interface Text2ImageResponse {
  code: 0;
  msg: 'success';
  provider: 'mock' | 'doubao' | 'openai';
  model: string;
  fallback: false;
  elapsed_ms: number;
  prompt_used: string;       // 完整提示词（含【偏好】段时可见）
  variant: Variant;          // 本次实际使用的变体（服务端回显，前端不再自行拼）
  group_id: string;
  batch_clamped: boolean;    // batch/ variantIndex 被夹取时为 true（不再返回已废弃的 batch_ignored）
  data: [GeneratedImageMeta];
  quota: { today_used: number; today_limit: number; remain: number };
}

interface GeneratedImageMeta {
  id: string;                // img_<base36>_<6hex>
  img_url: string;           // /api/ai/image/<id>
  mime: 'image/png' | 'image/jpeg';
  bytes: number;
  width: number;
  height: number;
  is_valid: boolean | null;  // 灰度三态
  color_ratio: number;
  note: string;
  prompt: string;            // 用户原文
  prompt_used: string;       // 本次完整提示词
  variant_id: string;
  variant_label: string;
  group_id: string;
  preferred: boolean;        // 是否为该组当前首选
  provider: string;
  model: string;
  size: string;
  detail: string;
  created_at: string;        // ISO 8601
}
```

### 3.3 审美画像（Prefs）

```ts
interface PrefsFile {
  version: 1;
  updated_at: string;                 // ISO
  axes: Partial<Record<AxisId, AxisStat>>;
  events: PrefEvent[];                // 最近 50 条，FIFO 截断
}

interface AxisStat {
  bias: string | null;                // 当前倾向档位；n=0 时 null
  counts: Record<string, number>;     // 档位 → 加权得分（正样本 1.0，弱负样本 -0.5 累加）
  n: number;                          // 有效正样本次数
}

interface PrefEvent {
  id: string;                         // 'evt_' + base36 + hex6
  group_id: string;
  image_id: string;
  chosen_variant: string;
  rejected_variants: string[];        // 同组其他变体 id
  axes: VariantAxisBias[];            // 被选中图的轴
  at: string;                         // ISO
}

/** 给前端 / 面板用的投影（由 prefs.summary() 计算，不落盘） */
interface PrefsSummary {
  updated_at: string;
  total_choices: number;
  axes: Array<{
    axis: AxisId;
    label: string;                     // 轴中文名
    bias: string | null;
    bias_label: string | null;
    confidence: number;                // max(0,counts[bias]) / max(1,n)，保留两位
    counts: Array<{ level: string; level_label: string; score: number }>;
  }>;
  applied: VariantAxisBias[];          // 置信度 ≥0.6 且 n≥2 的轴（即真正会写进【偏好】的）
}
```

### 3.4 轴表（VARIANT_AXES · 唯一登记处 `server/ai/variants.js`）

| 轴 id | 中文名 | 档位 key → 中文 | 作用段 | 互斥 / 依赖 |
| --- | --- | --- | --- | --- |
| `composition` | 构图 | `centered` 均衡居中 / `symmetric` 对称正面 / `dynamic` 稳中带动感 | 【构图】 | 与 `view-diagonal` 互斥 |
| `line` | 线条 | `bold` 外轮廓更粗 / `fine` 线条更细更轻盈 / `uniform` 全线统一粗细 | 【线条】 | 无 |
| `scale` | 主体比例 | `large` 主体占满 70–75% / `medium` 主体占 55–62% / `small` 主体偏小留白多 | 【构图】 | 与 `margin-more` 互斥（两者都放大留白） |
| `ornament` | 装饰密度 | `none` 不加任何装饰 / `echo` 少量同主题装饰环绕 / `rich` 对称装饰环绕 | 【细节】 | 与 `margin-more` 互斥 |
| `view` | 视角 | `front` 正视角 / `slight` 轻微侧视 / `diagonal` 对角/斜向 | 【构图】 | 与 `composition-symmetric` 互斥 |
| `margin` | 留白侧重 | `more` 四边留白 ≥10% / `even` 留白均匀 ≥4% | 【构图】 | 与 `scale-large`、`ornament-rich` 互斥 |

**【决策】中性档**：方案里把 `composition-centered`、`line-uniform`、`scale-medium`、`ornament-echo`、`view-front`、`margin-even` 定义为**中性档**（用于 N=1 且不应用画像，以及变体数不足时的兜底）。中性档**不计入画像**（选中它不产生任何轴信号，不扣分）。

### 3.5 约束表

| 字段 | 约束 | 校验失败处理 |
| --- | --- | --- |
| `prompt` | trim 后长度 1..120 | `<1` → 400/10002「请先输入徽章图案描述」；`>120` → 400/10002「提示词不能超过 120 字」 |
| `size` | 枚举两档 | 400/10005 |
| `detail` | 三值枚举 | 400/10002「细节程度取值非法」 |
| `model` | 三值枚举且已配置 | 400/10002 / 400/10003（同现状） |
| `variantIndex` | 整数 0..3 | 非整数或超界 → clamp 到 `[0, batch-1]` 并 `batch_clamped:true` |
| `batch` | 整数 1..4 | clamp 到 `[1,4]`；`>4` → `batch_clamped:true` |
| `groupId` | `/^grp_[a-z0-9]+_[a-z0-9]{6}$/` | 不匹配 → 服务端生成新 id（不报错） |
| 组装后总长 | ≤ 1000 字符（`PROMPT_LIMITS.maxTotal` 由 360 改为 1000） | 400/10002「描述过长，请精简后再试」 |
| `prompt` 内重复项 | **不拦截**（只提示） | 前端黄色提示条 |

### 3.6 API 契约

| 方法 | 路径 | 请求 | 响应 | 失败 |
| --- | --- | --- | --- | --- |
| GET | `/api/ai/status` | — | 现有字段 + `limits.max_batch:4`、`limits.max_prompt:120`、`limits.max_total:1000`、`prompts:{version:'v2', duplicate_terms: string[]}`、`version:3` | 500 |
| POST | `/api/ai/text2image` | `Text2ImageRequest` | `Text2ImageResponse`（见 3.2） | 错误码沿用 01 册 §3.3 表 |
| POST | `/api/ai/prefer` | `{ imageId: string, groupId?: string }` | `{ code:0, data:{ image: GeneratedImageMeta, prefs: PrefsSummary }, applied: VariantAxisBias[] }` | 404/10004 图片不存在；400/10002 缺 imageId |
| GET | `/api/ai/prefs` | — | `{ code:0, data: PrefsSummary, recovered: boolean }` | 500 |
| POST | `/api/ai/prefs/reset` | `{ confirm: true }` | `{ code:0, data: PrefsSummary }` | 400/10002 未 confirm |

> 【决策】`/api/ai/prefer` 与 `/api/ai/prefs/reset` 只 **POST**，不接受 GET 变体（防误触）；两个接口都只读/写本地文件，不消耗配额。

### 3.7 唯一真源与唯一编辑入口

- **提示词文本唯一真源** = `server/ai/prompt.js`（`assemblePrompt(version='v2', {prompt, detail, variant})`）。
- **变体文案唯一真源** = `server/ai/variants.js`（`VARIANT_AXES` + `plan()` + `build()`）。
- **画像唯一存储** = `server/.prefs.json`；唯一写入口 = `prefs.record()` / `prefs.reset()`（均经 `prefs.save()` 原子写）。
- **首选唯一写入口** = `POST /api/ai/prefer`（同时改 prefs 与图片 sidecar，二者在一次请求内完成；失败时以 prefs 写入为先，sidecar 失败不回滚但记日志）。

### 3.8 旧数据迁移

| 旧字段 / 旧数据 | 新字段 | 规则 |
| --- | --- | --- |
| 响应 `batch_ignored:boolean` | `batch_clamped:boolean` | 服务端**同时**返回两者一版（P1 期间 `batch_ignored` 恒为 `false`），P3 删除旧字段；`test-ai-api.cjs` 同步改断言 |
| 响应 `data[0]` 无 `prompt_used` | `data[i].prompt_used` | 新图写入；旧 sidecar 读出时 `prompt_used = ''`，前端不显示「查看提示词」 |
| 响应无 `variant/group_id` | `variant`, `group_id` | 旧图读出时 `variant_id=''`、`variant_label=''`、`group_id=''`；卡片不显示变体标签，不入网格分组（归入「历史」） |
| sidecar 无 `preferred` | `preferred:boolean` | 读出时 `!!rec.preferred`（缺省 false） |
| `localStorage.badge.aiResults` 无变体字段 | 同 | `createCard` 对缺字段做 `|| ''` 兜底，不抛错 |
| `localStorage.badge.aiBatch`（不存在） | `badge.aiVariantN` | 新增键，默认 3；旧值不存在不迁移 |
| `prompt.js` 的 `PROMPT_LIMITS.maxTotal = 360` | `1000` | 直接改常量；因为 v2 文案更长（约 620–780 字） |

---

## 4. 关键管线 / 流程

### 4.1 新系统提示词提交流程

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 前端收集原文 + detail + variantIndex + batch + groupId | 原文实时计数（120 封顶，与现状一致） | 超长：按钮禁用并显示计数标红 |
| 2 | 前端重复检测（`js/ai-repeat.js`） | 词典 = 服务端 `status.prompts.duplicate_terms`；命中 ≥1 显示黄色提示条 | 词典拉取失败 → 用前端内置同名单（同源字符串，02 册 §2.4） |
| 3 | 服务端 `assemblePrompt('v2', {...})` | 按 D2 分段顺序拼接；`variant.promptPatch` 只追加到指定段 | 总长 >1000 → 400/10002 |
| 4 | 若画像可应用，拼【偏好】段 | 只在 `prefs.summary().applied` 非空时出现；最多 2 条 | 画像读写失败 → 静默跳过【偏好】段（不阻断生成） |
| 5 | 回传 `prompt_used` + `variant` | 结果卡「查看提示词」可复制 | 前端无剪贴板权限 → 显示只读弹窗 |

### 4.2 变体计划流程（`variants.plan`）

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 收集候选 | 遍历 `VARIANT_AXES` 所有 (axis, level) 组合，剔除中性档 | 总数 ≥ 15（见 02 册 §3.1 计数） |
| 2 | 应用互斥 | 见 3.4「互斥」列，成对剔除 | 互斥后池 ≥ 12 |
| 3 | 画像排序 | `score = 2 * (1 if level == prefs.bias) + 0.5 * (counts[level] / maxCount)`；稳定排序 | 无画像 → 全 0 分，退化为固定顺序 |
| 4 | 选 N 个 | 优先「每轴取 1 个」的轮转（`[composition, line, scale, ornament, view, margin]` 顺序取前 N）；N>6 不可能（N≤4） | — |
| 5 | 保证覆盖 | 若 `prefs.applied` 含轴 A 且 N 个里没有 A，则用 A 的最高分变体替换第 N 个 | — |
| 6 | 保证互不重复 | `axes` 签名（规范化 axis:bias 串）去重；不足 N 时补中性兜底变体（`composition-centered` 等），label 标「均衡版」 | 补足后仍 < N → 返回已有数量（前端按实际张数渲染） |

**【决策】确定性要求**：`plan()` 除入参外不读时钟、随机数、文件系统之外的任何状态；同一 `(count, prefs, detail)` 必须返回字节级相同的计划（单测 `test-ai-variants.cjs` 断言 JSON 相等）。

### 4.3 首选打点流程

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 前端 `POST /api/ai/prefer` | 按钮只在「本组」内生效（同 `group_id`） | 网络失败 → toast「偏好记录失败，可稍后重试」，UI 不进入选中态 |
| 2 | 服务端校验图片存在 | `store.get(imageId)` | 404/10004 |
| 3 | 读该图 sidecar 的 `group_id`/`axes` | 需要 P1 已写入；无 `axes` → 视为中性选择，只记事件不更新轴 | 无 axes → `applied:[]` |
| 4 | 同组旧首选取消 | 扫 `store.list(50)` 过滤同 `group_id` && `preferred` → patch false | 失败 → 记日志继续 |
| 5 | `prefs.record()` 更新计数 | 选中图各轴 `+1`；同组其他图各轴 `-0.5`（仅当该轴**不同档**才扣，同档不扣） | 写盘失败 → 回滚内存，返回 500/10003 |
| 6 | 原子写 `.prefs.json` | tmp + rename（与 `store.save` 同法） | 写入抛错 → 内存回滚 |
| 7 | 返回摘要 | `applied` 用于前端横幅文案「已记住：偏好线条更粗」 | — |

### 4.4 结果区渲染流程

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 按 `group_id` 分组 | 有 `group_id` 的成组卡片网格（2 列），无的进「更早结果」列表 | 旧数据 → 走旧渲染 |
| 2 | 组内显示变体标签 + 首选态 | 首选卡入金色边框 + 右上角勾 | — |
| 3 | 网格内每张卡：查看提示词 / 设为最满意 / 矢量化 / 重生成 | 「重生成」沿用该张的 `variantIndex` | 变体缺失 → 按 index 0 |
| 4 | 画像面板 | 折叠区，展示 `applied` + 各轴条形图 | `/prefs` 失败 → 面板显示「画像不可用」，不阻断 |

---

## 5. 逐项落地（对应每个需求）

### 5.1 需求 A：查看当前系统提示词 → 重写为 v2

**目标**：系统内置提示词 = 《画面约束提示词.md》的工程化版本，用户只描述主体。

**根因**【事实】：`server/ai/prompt.js:17-25`——`STYLE`/`COMPOSITION`/`FORBIDDEN` 各 1 句，全篇只有「留白不少于 8%」一个数字；缺占画比区间、四边留白阈值、三级线宽、黑色块上限、前后关系、状态识别线加粗。`js/ai.js:9` 的设计依据（主体前置）仍然成立，v2 不改顺序。

**改动（逐条）**：

1. `server/ai/prompt.js`
   - 新增分段常量：`STYLE_V2`、`COMPOSITION_V2`、`LINE_V2`、`COLOR_V2`、`FORBIDDEN_V2`、`NEGATIVE_EN`、`ORDER_V2`，文案**逐字**见 `01-prompt-system.md` §2.2（本方案已锁定，实现方不得改写）。
   - `DETAIL_TEXT` 三档文案按 01 册 §2.3 更新（保留 key 与语义）。
   - `assemblePrompt(provider, opts)` 保持旧签名但内部改为调用 `assemblePromptV2`；新增 `assemblePromptV2({ prompt, detail, variant, prefsApplied })`。
   - `PROMPT_LIMITS` 改为 `{ max: 120, maxTotal: 1000 }`；超 `maxTotal` 抛 `10002`。
   - 导出 `DUPLICATE_TERMS`（重复检测词典，01 册 §2.4）与 `PROMPT_VERSION = 'v2'`。
2. `server/server.js`：`/api/ai/status` 增 `limits.max_total`、`prompts`；`text2image` 调 `variants.plan/build` 并把 `variant`、`group_id`、`prompt_used` 回传（P0 先回传 `prompt_used` 到 `data[i]`，P1 再接变体）。
3. `js/ai.js`：结果卡新增 `prompt_used` 字段与「查看提示词」按钮（复制到剪贴板）。
4. `js/help-content.js`：`ai` 模块说明改写（提示词体系、数量 1–4、首选与画像）。
5. `test-ai-api.cjs`：断言更新为 v2（段名、`limits.max_total=1000`、`prompt_used` 含【线条】【用色】）。

**验收**：S1、S2、S3；`node test-ai-prompt.cjs` 全绿。

### 5.2 需求 B：输入框提示「不用重复说明什么，只需描述什么」

**目标**：用户看到提示就知道「只写主体 + 状态」，不再浪费字数写约束。

**根因**【事实】：`index.html:1001` 当前提示只有一句「主体先说，系统自动补黑白线稿约束（不画外框/文字）」——只说了「系统会加」，没说「**你不用写什么**」，也没有「用户写了会被丢弃」的暗示。120 字上限下，用户写一句「黑白线稿、白底、不要外框、居中、留白」就占掉 30 字。

**改动（逐条）**：

1. `index.html:998-1004` 区域改为：
   - 标题行：`只需写主体与状态 · 系统自动补全画面约束`
   - `textarea` placeholder：`只写画什么：主体 + 状态，如「一册打开的书，右页翻起」`
   - 折叠 `<details class="ai-no-repeat">`「不用再写（系统已内置）」，列出 7 类：风格（黑白硬边线稿）/ 构图（居中和占画比）/ 留白 / 线宽 / 黑白色块 / 禁止项（彩色/文字/外框/背景）/ 画布（1:1 方形）。
   - 提示条 `<div class="ai-repeat-hint" id="ai-repeat-hint" hidden>`。
2. 新增 `js/ai-repeat.js`：`detect(input, terms) → { hits: string[], suggest: string }`，纯函数（不依赖 DOM），词典来自 `status.prompts.duplicate_terms`，拉取失败用内置副本。
3. `js/ai.js`：输入事件里调用 `detect`，命中 ≥1 显示「「外框」「文字」这类内容系统已自带，写了也不会被采用，可删掉省字数」。
4. `css/style.css`：`.ai-no-repeat`、`.ai-repeat-hint` 样式（沿用 `--amber` 配色）。

**验收**：S4；输入框提示文案与「不用再写」清单 7 类齐全（人工核对）。

### 5.3 需求 C：同一描述自选生成张数（1–4）

**目标**：用户可一次要 1–4 张。

**根因**【事实】：`server/server.js:347` `max_batch: 2`；`js/ai.js:653` 滑杆 `max: 2`；`js/ai.js:205` 再夹一次 `maxBatch`。

**改动（逐条）**：

1. `server/ai/prompt.js` 或新 `server/ai/limits.js`：定义 `MAX_VARIANTS = 4`（唯一常量），`server.js` 与 `variants.js` 都从这里取。
2. `server/server.js`：`max_batch: MAX_VARIANTS`；`text2image` 解析 `batch`/`variantIndex` 并按 3.5 约束表 clamp。
3. `js/ai.js`：`DEFAULT_LIMITS.max_batch = 3`（首帧兜底）、滑杆 `max: 4`、`value: 3`；`ai.batch` 持久化到 `badge.aiVariantN`。
4. `index.html:/ai-batch-slider`：无需改结构（动态生成）。
5. 额度显示：状态栏在「生成前」就显示「本批将消耗 N 次额度」（`remain < N` 时提示「额度仅够 M 张」并自动把张数降到 M）。

**验收**：S5、S6；`remain=1` 时选 3 张 → 只生成 1 张并提示原因。

### 5.4 需求 D：N 张图对提示词做不同角度微调

**目标**：N 张是「同一主体的 N 种方案」，不是同一次抽奖的 N 次重复。

**根因**【事实】：`js/ai.js:228` 每次 `body: JSON.stringify({ model, prompt, size, detail })` 完全相同；服务端 `prompt.js:57-63` 拼出完全相同的 `prompt_used`；因此 N 张之间的差异只来自上游随机性，用户无法「按角度挑」。

**改动（逐条）**：

1. 新增 `server/ai/variants.js`：`VARIANT_AXES`（3.4 轴表全量文案，详见 02 册 §2）、`plan({count, prefs, detail})`、`build(planItem)`、`signature(variant)`。
2. `server/ai/prompt.js`：`assemblePromptV2` 支持 `variant`，把 `promptPatch` 追加到 `VARIANT_AXES[bias.axis].segment` 指定的段末。
3. `js/ai.js`：循环里传 `variantIndex:i, batch:N, groupId`；收到响应后用服务端回显的 `variant` 渲染标签。
4. `css/style.css`：`.ai-group` 网格（2 列，`grid-template-columns: 1fr 1fr`）、`.ai-card.pickable`、`.ai-card.chosen`。

**验收**：S5；同一描述生成 3 张，三份 `prompt_used` 的差异只在 1–2 个段落内（单测断言：除目标段外其余段逐字相同）。

### 5.5 需求 E：选择最满意 → 学习审美 → 回写提示词

**目标**：用户的选择被记住、可解释、且下一次生成更贴近。

**根因**【事实】：`js/ai.js` 全文件没有任何「选择/收藏/打分」入口；`server/ai/store.js` 只有 `save/get/list/cleanup`，无更新接口；`server.js` 路由表无 prefs 相关端点。审美信息目前**完全不存在**。

**改动（逐条）**：

1. 新增 `server/ai/prefs.js`：`createPrefs({file})` → `{ load, record, reset, summary, applied }`；原子写、损坏兜底（`recovered:true`，备份为 `.prefs.json.bak`）。
2. `server/ai/store.js`：新增 `patch(id, fields)`（只允许白名单字段 `preferred/note`）与 `publicMeta` 增 `preferred/group_id/variant_id/variant_label`。
3. `server/server.js`：新增 3 条路由（3.6）。
4. `server/ai/variants.js`：`plan()` 读取 `prefs.summary()`（由 `server.js` 传入，保持纯函数）。
5. `server/ai/prompt.js`：`assemblePromptV2` 接受 `prefsApplied`，非空时追加【偏好】段。
6. `js/ai.js` + `index.html` + `css/style.css`：首选按钮、选中态、画像面板（折叠区，含「清空画像」「拉回均衡」）。

**验收**：S7、S8、S9、S10。

---

## 6. 测试矩阵

| 类型 | 覆盖 | 工具 / 命令 | 通过标准 | 频率 |
| --- | --- | --- | --- | --- |
| 单元·提示词 | v2 五段 + 偏好段、顺序、必含数字约束、`maxTotal` 超限、duplicate 词典长度 | `node test-ai-prompt.cjs`（**新增**，纯 Node，无网络） | ≥14 条断言全通过 | 每次改 `prompt.js` |
| 单元·变体 | `plan()` 确定性（两次调用 JSON 相等）、N=1..4 数量、`axes` 两两不同、互斥不共存、偏好强制覆盖、不足时兜底 | `node test-ai-variants.cjs`（**新增**） | ≥16 条断言全通过 | 每次改 `variants.js` |
| 单元·画像 | record 正负权重、同档不扣、`summary` 置信度、`reset`、损坏文件恢复 | `node test-ai-prefs.cjs`（**新增**，临时目录） | ≥12 条断言全通过 | 每次改 `prefs.js` |
| 集成·HTTP | status v3、`max_batch=4`、N=3 三次请求不同 `prompt_used`、prefer→prefs 联动、reset、batch clamp | `node test-ai-api.cjs`（**改造**） | 全部断言通过，失败 0 | 每次改 `server.js` |
| 视觉·人工 | S2 / S3 基准 | 人工按 01 册 §6 评分表 | ≥23/25；对抗 3/3 | 每阶段门 |
| 回归 | 矢量化、位图导入、结果恢复、快照溯源 | `test-ai-api.cjs` 原有用例 + 页面手测 | 原有用例全通过 | 每阶段门 |

---

## 7. 性能预算

| 场景 | P50 | P95 | 测量点 | 当前基线 |
| --- | --- | --- | --- | --- |
| 提示词组装（含变体+画像） | ≤3 ms | ≤10 ms | 服务端 `t0`→`assemblePrompt` 返回 | 现状 <1 ms（文案变长 3–4 倍） |
| `plan()` 一次 | ≤2 ms | ≤5 ms | 单测 `performance.now()` 包裹 100 次取分位 | 新增 |
| `prefs.record()` + 落盘 | ≤8 ms | ≤25 ms | `/api/ai/prefer` 服务端处理段 | 新增 |
| 真实单张 1024（doubao） | 35 s | 90 s | 点击 → 该张上卡 | 37.5 s（01 册） |
| 批量 3 张 | 105 s | 200 s | 点击 → 第 3 张上卡 | 推算（35×3 ~ 90×3） |
| 前端变体网格渲染（12 卡） | ≤30 ms | ≤80 ms | `renderResults()` 打点 | 现状 ≤15 ms（线性） |

**判定规则**：① 服务端新增逻辑合计 P95 不得 > 40 ms（不改变「上游耗时主导」的事实）；② 若 2048 尺寸下 3 张 P95 > 200 s，前端必须在状态栏显示「第 i/N 张」进度（已实现），不得静默等待；③ 任一新增项 P95 超预算 1.2 倍即判失败，需回到设计。

---

## 8. 风险登记册

> 概率 P / 影响 I 均 1–5，分数 = P×I，**≥ 12 为高风险**，阶段门必须复核。

| 编号 | 风险 | P | I | 分数 | 触发信号 | 缓解 | 兜底 | Owner |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| R1 | v2 提示词过长，主体被稀释（重演 2026-11-25「约束前置主体丢失」） | 3 | 5 | **15** | S2 评分 <20/25，或出图主体不全 | 主体仍第一段且最短；所有约束均为祈使句；`maxTotal=1000` 设硬上限 | 一键回退 v1（`PROMPT_VERSION='v1'` 开关 + 环境变量 `AI_PROMPT_VERSION`） | 提示词 |
| R2 | 变体差异过小（用户看不出区别）或过大（偏离描述） | 3 | 4 | **12** | 人工盲测：3 张中「看得出至少 2 个不同侧重」<70% | 每变体只偏转 1 个轴；标签直接写在卡上；轴档位文案控制在 1 句 | 把 `promptPatch` 从 1 句加到 2 句（轴表内配置，不改代码） | 变体 |
| R3 | 「无 LLM 的规则引擎」学不到真正的审美 | 4 | 3 | **12** | 连续 5 次选择后 `applied` 为空，或用户反馈「还是不像我要的」 | 6 轴覆盖构图/线条/比例/装饰/视角/留白——生图差异的主要来源；弱负样本加速收敛 | P4 预留画像接入（03 册 §7），只换 `summary()` 实现不改其他 | 学习 |
| R4 | 偏好只作用于提示词，用户误以为会改变渲染 | 3 | 2 | 6 | 用户反馈「选了还是那个材质」 | 画像面板写死一句「画像只影响出图方向，不影响材质与渲染」 | 面板内提供「本次提示词」查看，证明改的是哪段 | UX |
| R5 | mock provider 下变体标签与图片无关，误导 | 2 | 2 | 4 | 选 mock 时出现「线条更粗」但图一样 | mock 结果卡片变体标签加「（示例不体现）」后缀 | 保留横幅「内置示例，非真实生成」 | 前端 |
| R6 | 画像文件并发写损坏 | 2 | 4 | 8 | `.prefs.json` JSON 解析失败 | tmp+rename 原子写；单用户单进程 | `recovered:true` + `.bak` 备份 + 空画像继续 | 后端 |
| R7 | `max_batch` 扩到 4 导致额度被一次耗尽 | 3 | 3 | 9 | 用户连点 | 生成前显示「本批消耗 N 次」；`remain<N` 自动降张数；`AI_DAILY_LIMIT` 默认 10 | 取消立即停止后续请求（防前端已发） | 前端 |
| R8 | 与 2026-11-25 归档的 `batch_ignored` 契约不兼容（旧测试红） | 4 | 2 | 8 | `test-ai-api.cjs` 失败 | P1 期间双字段返回；同步改测试 | 保留一版兼容后再删 | 后端 |
| R9 | 变体追加段与【禁止】冲突（如「装饰环绕」vs「无背景装饰」） | 3 | 3 | 9 | 出图出现外框或背景元素 | 变体 `promptPatch` 必须**先声明不违背禁止段**（02 册 §2 每档文案末句写「不形成外框、不入背景」） | 单测断言每个 `promptPatch` 含该声明句 | 变体 |
| R10 | 前端 2 列网格在窄面板下卡片过窄，按钮挤行 | 3 | 2 | 6 | 面板宽 <320px | 容器查询 / `minmax(150px,1fr)` 自适应单列 | 退回单列布局 | 前端 |

---

## 9. DoD 与阶段门

### 9.1 通用 DoD（每个任务必须满足）

- [ ] 改动的纯函数有对应单测文件与断言，`node <test>.cjs` 退出码 0。
- [ ] 所有新增提示词文案来自本方案/分册**逐字文案**，无实现方自由发挥。
- [ ] 旧数据（无 `variant` 的 sidecar、旧 localStorage）读取不报错、不丢。
- [ ] 无死代码：旧 `batch_ignored`/`STYLE`/`COMPOSITION`/`FORBIDDEN` 常量在 P3 删除或明确保留理由。
- [ ] `js/help-content.js` 的 `ai` 条目与新行为一致。
- [ ] 文档同步：`plan/2026-11-25_AI文生图第一轮优化方案/提示词.md` 追加「v2 提示词」归档条目（新旧对照）。
- [ ] 变更记录表已更新。

### 9.2 阶段门

| 门 | 必须通过 | 阻断条件 | 签字 |
| --- | --- | --- | --- |
| G-P0 | S1、S2、S4；`test-ai-prompt.cjs` + `test-ai-api.cjs` 全绿 | S2 <20/25 或任一测试失败 | 主控 |
| G-P1 | S5、S6；`test-ai-variants.cjs` 全绿；盲测「看得出侧重」≥70% | 变体轴两两重复或计划不确定 | 主控 |
| G-P2 | S7、S8、S9、S10；`test-ai-prefs.cjs` 全绿 | 画像写坏/首选不持久 | 主控 |
| G-P3 | S11 全绿；帮助文案同步；演示脚本一次通过 | 任一为否 | 主控 |

**未通过不进入下一阶段。**

---

## 10. 演示脚本（10 分钟）

| 时间 | 动作 | 预期 | 失败兜底 |
| --- | --- | --- | --- |
| 0:00 | 打开页面，展开 AI 卡 | 输入框上方显示「只需写主体与状态」；「不用再写」折叠可选 | 文案缺失 → 停，回 P0 |
| 0:30 | 输入「一册打开的书，右页翻起」，再故意加「黑白线稿、不要外框、居中」 | 黄色提示条列出「黑白线稿 / 外框 / 居中」 | 提示条未出现 → 检查词典拉取 |
| 1:00 | 点开「查看将发送的提示词」（P1 后） | 七段齐全，含占画比、线宽、黑块 ≤15% | — |
| 1:30 | 数量选 3，点生成 | 顺序出 3 张，标签分别为「均衡版/线条更粗/对称正面」等互不相同 | 少于 3 张 → 看额度提示 |
| 4:00 | 点第 2 张「设为最满意」 | 该卡金色高亮、顶部横幅「已记住：偏好线条更粗」 | 失败 toast，不进入选中态 |
| 4:30 | 刷新页面 | 选中态保留；画像面板显示「线条：粗 1」 | 丢失 → 查 `/prefs` |
| 5:00 | 再生成 2 次并都选粗线那版 | 画像面板「线条」置信度 ≥0.6 | — |
| 6:00 | 数量选 1，重新生成 | 提示词里出现【偏好】段「用户偏好：线条更粗」 | 无【偏好】→ 置信度未达阈值 |
| 7:00 | 点「清空画像」后退回生成 | 画像归零，新提示词无【偏好】段 | — |
| 8:00 | 点选一张 →「查看提示词」→ 复制 → 粘贴到外部生图工具 | 得到同风格线稿 | — |
| 9:00 | 选中一张 →「矢量化转 SVG」→ 载入画布 | 渲染正常，快照详情显示变体与提示词 | — |

---

## 11. 交付物清单

| 交付物 | 计划路径 | Owner | 验收 |
| --- | --- | --- | --- |
| 提示词体系分册 | `plan/2026-12-07_文生图提示词体系与多图审美学习方案/01-prompt-system.md` | 提示词 | 文案逐字可抄 |
| 变体引擎分册 | 同目录 `02-variant-engine.md` | 变体 | 轴表 + 文案 + 互斥矩阵 |
| 偏好学习分册 | 同目录 `03-preference-learning.md` | 学习 | 事件→画像→回写三段可单测 |
| 前端交互分册 | 同目录 `04-frontend-ux.md` | 前端 | 结构/文案/状态图 |
| 任务卡 | 同目录 `p0-task-cards.md` | 开发/QA | 每卡可独立开工 |
| `server/ai/prompt.js` | 改造 | 后端 | S1 |
| `server/ai/variants.js` | 新增 | 后端 | `test-ai-variants.cjs` |
| `server/ai/prefs.js` | 新增 | 后端 | `test-ai-prefs.cjs` |
| `server/ai/store.js` | 改造（patch + 新字段） | 后端 | 旧数据兼容 |
| `server/server.js` | 改造（3 路由 + status v3） | 后端 | `test-ai-api.cjs` |
| `js/ai-repeat.js` | 新增 | 前端 | 纯函数单测（可在同文件末尾挂断言） |
| `js/ai.js` | 改造（变体网格/首选/画像） | 前端 | S5–S9 |
| `index.html` / `css/style.css` | 改造 | 前端 | 人工核对 |
| `js/help-content.js` | 文本更新 | 前端 | 文案一致 |
| 测试 4 文件 | 新增/改造 | QA | 全绿 |
| 提示词归档 | `plan/2026-11-25_AI文生图第一轮优化方案/提示词.md` 追加 v2 章节 | 提示词 | 新旧对照可见 |

---

## 12. 待确认（集中，不散落正文）

> 未确认项一律按「默认不做 / 默认关闭 / 先保最小交付」处理，不因此停线。

| 编号 | 待确认事项 | 默认取值（未拍板即按此） | 影响面 | 拍板人 |
| --- | --- | --- | --- | --- |
| Q1 | 用户原文上限 120 字是否放宽到 200，以容纳「答题卡对勾月桂」那类长描述 | **保持 120** | `PROMPT_LIMITS.max`、前端计数 | 主控 |
| Q2 | 是否需要「允许画面内文字」开关（给「365 阅读天数」这类目标效果留路径） | **不加**，默认禁止文字 | 禁止段、D9 | 主控 |
| Q3 | 默认生成张数 3 是否合适（额度 10/天 → 每天约 3 批） | **3** | D5 以外的 `js/ai.js` 默认值 | 主控 |
| Q4 | 是否需要「黑块面积极大」变体以贴近目标效果图 | **不加**（D10） | 轴表 | 主控 |
| Q5 | 画像是否跨项目/跨浏览器同步 | **不跨**，仅本机 `server/.prefs.json` | D11 | 主控 |
| Q6 | 是否允许「拉黑某变体轴」（用户明确不想要某方向） | **先不做**，只提供「拉回均衡」 | 画像面板 | 主控 |

---

## 13. 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-07 | 首版：P0 提示词 v2 / P1 变体引擎 / P2 审美学习 / P3 收口；含四分册与任务卡 |

> 本册只做设计，不改应用代码。执行顺序 P0→P1→P2→P3，每阶段结束用第 9 章验收，未通过不进入下一阶段。
