# 02 · 变体引擎（同一描述的 N 种不同角度）

> 文档状态：v1.0（可评审）
> 定位：承接总册 §3.4、§4.2、§5.3、§5.4 的实现投影
> 范围：只定义轴表、逐字文案、互斥矩阵、`plan()`/`build()` 算法与验收；**本文件不改任何应用代码**
> 与总册关系：总册 §3.1 `Variant` 与 §3.4 轴表的可实现映射；文案冲突以本册为准

## 0. 结论先行

1. 「不同角度」= **6 个正交轴**（构图 / 线条 / 主体比例 / 装饰密度 / 视角 / 留白侧重）× 每轴 2–3 档；一次 N 张，**每张只在一个轴上偏转**，让用户的选择信号干净可学。
2. 每个变体只往**一个段落**追加 **≤ 1 句（≤ 80 字）**，其余段与「均衡版」逐字相同——保证「描述还是那个描述」。
3. 计划由服务端**纯函数** `plan()` 产出：同一 `(count, prefs, detail)` 必然字节级相同 → 可单测、可复现、可回放。
4. 每个 `promptPatch` 的末句固定为「不形成外框、不进入背景」类声明，杜绝与【禁止】段打架（风险 R9）。

## 1. 现状基线

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 张数上限 | 2 | `server/server.js:347`、`js/ai.js:23`、`:653` | 无法一次出 3–4 个方案 |
| 请求体 | 每张完全相同 | `js/ai.js:228` | N 张只是「同一次抽奖抽 N 次」 |
| 提示词 | 无变体注入点 | `server/ai/prompt.js:57-63` | 服务端没有「按角度微调」的钩子 |
| 结果卡 | 无变体标签 | `js/ai.js:292-330` | 用户看不出在挑什么 |
| 响应 | `batch_ignored` 直接告知「批量被忽略」 | `server/server.js:210` | 语义上已放弃多图 |

## 2. 轴表与逐字文案（`VARIANT_AXES` · 唯一登记处 `server/ai/variants.js`）

> 规则：`neutral: true` 的档位是**中性档**，不进候选池、不产生画像信号，仅用作兜底「均衡版」。

### 2.1 `composition` 构图（作用段：`composition`）

| level | label（卡片显示） | neutral | promptPatch（逐字） |
| --- | --- | --- | --- |
| `centered` | 均衡居中 | ✅ | （空串） |
| `symmetric` | 对称正面 | ❌ | 此外，整体严格左右对称：中轴线两侧的元素镜像摆放，主体与装饰的大小、位置一一对应，不出现单侧偏移或不对称排版；不形成外框，不进入背景。 |
| `dynamic` | 稳中带动感 | ❌ | 此外，在保持居中的前提下加入轻量动感：主体略微倾斜 3°–8°，或让飘带、枝叶、火焰等元素沿同一方向舒展，形成一致的视觉流向；倾斜不造成阅读障碍，不形成外框，不进入背景。 |

### 2.2 `line` 线条（作用段：`line`）

| level | label | neutral | promptPatch（逐字） |
| --- | --- | --- | --- |
| `uniform` | 全线统一粗细 | ✅ | （空串） |
| `bold` | 外轮廓更粗 | ❌ | 此外，外轮廓线加粗到画面边长的 2.4%–2.8%，内部结构线保持 0.9%–1.3%，形成更强的粗细对比，缩到 64px 仍清晰可辨；线端干净不外扩，不形成外框，不进入背景。 |
| `fine` | 线条更细更轻盈 | ❌ | 此外，外轮廓线收细到画面边长的 1.4%–1.7%，内部结构线 0.7%–0.9%，整体更轻盈；最细处仍不低于画面边长 0.4%，不断线、不虚化，不形成外框，不进入背景。 |

### 2.3 `scale` 主体比例（作用段：`composition`）

| level | label | neutral | promptPatch（逐字） |
| --- | --- | --- | --- |
| `medium` | 主体适中 | ✅ | （空串） |
| `large` | 主体更大 | ❌ | 此外，主体放大到占画面 70%–75%，视觉重心更饱满，四边留白收窄到画面边长 5%–8% 且仍均匀；放大后不裁切主体外轮廓，不形成外框，不进入背景。 |
| `small` | 主体偏小 | ❌ | 此外，主体缩小到占画面 50%–55%，四周留白加大到画面边长 9%–11% 且均匀，构图更透气；不因缩小而简化主体结构，不形成外框，不进入背景。 |

### 2.4 `ornament` 装饰密度（作用段：`detail`）

| level | label | neutral | promptPatch（逐字） |
| --- | --- | --- | --- |
| `echo` | 少量同主题装饰 | ✅ | （空串） |
| `none` | 不加任何装饰 | ❌ | 此外，除主体本身外不加任何装饰元素：不画星形、叶片、光点、飘带，只保留主体轮廓与必要内部结构。 |
| `rich` | 对称装饰环绕 | ❌ | 此外，在主体外围加一圈与主体同主题的对称装饰（例如两侧各一枝同形枝叶、上方一个同形星形），均匀环绕、间距一致、体量明显小于主体，不压盖主体轮廓；不形成外框，不进入背景。 |

### 2.5 `view` 视角（作用段：`composition`）

| level | label | neutral | promptPatch（逐字） |
| --- | --- | --- | --- |
| `front` | 正视角 | ✅ | （空串） |
| `slight` | 轻微侧视 | ❌ | 此外，采用轻微侧视角（约 15°–25°），露出主体一个侧面以体现体积，但整体仍居中、轮廓完整可辨；不使用强透视或俯仰视角，不形成外框，不进入背景。 |
| `diagonal` | 对角构图 | ❌ | 此外，允许主体沿画布对角线方向排布（左下到右上或反之），整体仍居中且最外接框不超出画面 75%；不使用强透视，不形成外框，不进入背景。 |

### 2.6 `margin` 留白侧重（作用段：`composition`）

| level | label | neutral | promptPatch（逐字） |
| --- | --- | --- | --- |
| `even` | 留白均匀 | ✅ | （空串） |
| `more` | 留白更多 | ❌ | 此外，画面留白优先：主体保持在 55%–60%，四边留白加大且对称均匀，单侧留白可略多于对侧以形成呼吸感；不因留白而缩小主体结构细节，不形成外框，不进入背景。 |

### 2.7 候选池计数

非中性档合计：`composition 2 + line 2 + scale 2 + ornament 2 + view 2 + margin 1 = 11` 个候选；加 6 个中性档 = 17 个变体对象（中性档只在兜底时用）。**互斥后仍 ≥ 9**，N≤4 恒有解（需严格证明，见 §3.2）。

## 3. 算法

### 3.1 `plan({ count, prefs, detail })` 伪代码

```
plan(count, prefsSummary, detail):
  N = clamp(int(count || 1), 1, 4)
  pool = 所有非中性 (axis, level) 变体                        // 11 个
  pool = pool.filter(v => !isExcludedByOther(v, chosen))      // 逐步应用 §3.2 互斥，见 3.2 伪代码
  scored = pool.map(v => ({ ...v, score: scoreOf(v, prefsSummary) }))
  // 稳定排序：score 降序 → 轴顺序（AXIS_ORDER 下标）升序 → level 顺序升序
  scored.sort(stableCmp)
  // 1) 每轴至多一个：按 AXIS_ORDER 轮转取
  chosen = []
  for axis of AXIS_ORDER:                  // ['composition','line','scale','ornament','view','margin']
     pick = scored.find(v => v.axis === axis && !conflicts(v, chosen))
     if (pick) chosen.push(pick)
     if (chosen.length === N) break
  // 2) 不足 N：按排序补，跳过冲突
  for v of scored:
     if (chosen.length === N) break
     if (chosen.some(c => c.id === v.id)) continue
     if (conflicts(v, chosen)) continue
     chosen.push(v)
  // 3) 画像强制覆盖：applied 里每个轴必须出现在结果中
  for a of prefsSummary.applied:
     if (chosen.some(c => c.axis === a.axis)) continue
     cand = scored.find(v => v.axis === a.axis && !conflicts(v, chosen))
     if (cand) { 用 cand 替换 chosen 中 score 最低、且不是 applied 轴的项 }
  // 4) 仍不足 N：补中性「均衡版」
  for neutral of NEUTRALS:
     if (chosen.length === N) break
     if (conflicts(neutral, chosen)) continue
     chosen.push(neutral)
  return chosen.map(build)
```

**`scoreOf(v, prefs)`**

```
base = (prefs && prefs.axes[v.axis] && prefs.axes[v.axis].bias === v.level) ? 2 : 0
bonus = 0
if (prefs && prefs.axes[v.axis]) {
  const st = prefs.axes[v.axis]
  const maxCount = Math.max(0, ...Object.values(st.counts))
  if (maxCount > 0) bonus = 0.5 * ((st.counts[v.level] || 0) / maxCount)
}
return base + bonus
```

- 无画像 → 全部 `score = 0` → 退化为「按轴顺序轮转」，结果固定为 `composition` → `line` → `scale` → `ornament` …（N=3 时为 composition/line/scale）。
- 为了让 N=3 的首屏不至于永远都是「构图/线条/比例」，`AXIS_ORDER` 随 `detail` 轮转起点：`simple` 从 `scale` 起，`standard` 从 `composition` 起，`rich` 从 `ornament` 起（见 §3.3）。

### 3.2 互斥矩阵

| 规则 id | 条件 | 判定 |
| --- | --- | --- |
| X1 | `composition-symmetric` ⊕ `view-diagonal` | 不可共存 |
| X2 | `composition-symmetric` ⊕ `view-slight` | 不可共存（对称 + 侧视自相矛盾） |
| X3 | `scale-large` ⊕ `margin-more` | 不可共存 |
| X4 | `ornament-rich` ⊕ `margin-more` | 不可共存（装饰环绕会占用留白） |
| X5 | `ornament-rich` ⊕ `scale-small` | 不可共存（主体已缩小，再加环绕装饰会失焦） |
| X6 | 同轴 | 不可共存（同轴只取一个） |

**`conflicts(v, chosen)`** = `chosen.some(c => c.axis === v.axis || EXCLUSIVE.some(([a,b]) => (a===v.id&&b===c.id)||(b===v.id&&a===c.id)))`

**N=4 可行性证明**：每轴至多 1 个 ⇒ 最多 6 个；冲突只发生在 `{symmetric, diagonal, slight}`、`{large, more}`、`{rich, more, small}` 三组内。取 `composition-centered + line-* + scale-medium + ornament-* + view-front + margin-*` 中任意每轴 1 个，三组冲突均不触发 ⇒ 6 个无冲突变体恒存在 ⇒ N=4 必有解。

### 3.3 `AXIS_ORDER` 按 detail 轮转

| detail | 起点轴 | 结果顺序（完整） |
| --- | --- | --- |
| `simple` | `scale` | scale → ornament → margin → composition → line → view |
| `standard` | `composition` | composition → line → scale → ornament → view → margin |
| `rich` | `ornament` | ornament → view → composition → line → scale → margin |

理由：`simple` 时用户更关心「主体大小/别太乱/留白」；`rich` 时更关心「装饰与视角」。**该表是【建议】**，可被评审推翻，推翻需记录理由（只影响同一细节档下 N 张的默认组合，不影响正确性）。

### 3.4 `build(planItem)` 输出

```
Variant {
  id: `${axis}-${level}`,                       // 如 'line-bold'
  label: LEVEL_LABEL[axis][level],              // 如 '外轮廓更粗'
  axes: [{ axis, bias: level }],
  promptPatch: LEVEL_PATCH[axis][level],        // 中性档为 ''
  detailPatch: '',                              // 本版所有变体为 ''；预留位
  score: number                                 // scoreOf 结果，保留两位小数
}
```

**【决策】** 本版**不做「双轴合成」**（一个变体同时偏转 2 个轴）：双轴会让一次选择污染两个轴的信号，违反 D7 的「信号干净」原则。字段 `axes` 保留数组形态以兼容未来。

### 3.5 确定性要求（单测断言）

- 同一进程内调用 `plan()` 两次，`JSON.stringify` 相等。
- 不同进程（重启后端）结果相同（不依赖 `Date.now()`、`Math.random()`）。
- 画像改变时，仅 `score` 与排序可能变化；**没有任何画像时**，N 与 detail 相同的计划必须与首次上线版本一致（用固定快照测试保护）。

## 4. 与提示词组装的对接

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | `server.js` 读 `batch`、`variantIndex` | clamp 到 `[1,4]` / `[0,batch-1]` | 越界 → clamp + `batch_clamped:true` |
| 2 | 调 `variants.plan({count: batch, prefs, detail})` | `prefs = prefs.summary()` | 画像读失败 → 传 `null`（纯中性计划） |
| 3 | 取 `plan[Math.min(variantIndex, plan.length-1)]` | 变体数不足时取最后一个 | — |
| 4 | `prompt.assemblePromptV2({ prompt, detail, variant, prefsApplied })` | 补丁追加到对应段末尾，以「；此外，」连接 | 段名非法 → 忽略补丁 |
| 5 | 保存图片时写入 `group_id / variant_id / variant_label / axes` | sidecar 增字段（`store.js`） | 写入失败 → 照旧保存（缺字段可读回为空） |

**段落追加示例**（`standard`，第 2 张是 `line-bold`）：

```
【构图】…（与示例完全相同）
【线条】线条边缘锐利干净，…明显加粗，一眼可辨；此外，外轮廓线加粗到画面边长的 2.4%–2.8%，内部结构线保持 0.9%–1.3%，形成更强的粗细对比，缩到 64px 仍清晰可辨；线端干净不外扩，不形成外框，不进入背景。
【用色】…（与示例完全相同）
```

单测断言：只比较 `prompt_used` 的【线条】段不同，其余段落**逐字相同**。

## 5. 文件级改动清单

| 文件 | 改动 | 函数签名 | 风险 |
| --- | --- | --- | --- |
| `server/ai/variants.js`（新增） | 轴表、文案、互斥、plan/build/scoreOf | `plan({count,prefs,detail}) → Variant[]`；`build(item) → Variant`；`VARIANT_AXES`；`AXIS_ORDER`；`MAX_VARIANTS = 4` | 中：文案必须逐字照抄；任何「优化措辞」都需回到本文档改 |
| `server/ai/prompt.js` | 新增 `assemblePromptV2` 的变体注入 | `assemblePromptV2({prompt, detail, variant, prefsApplied})` | 低 |
| `server/server.js` | 解析 `batch/variantIndex/groupId`；`max_batch:4`；回传 `variant/group_id` | — | 中：不要改变「每请求 1 张」事实 |
| `server/ai/store.js` | sidecar 增 `group_id/variant_id/variant_label/axes`；`publicMeta` 同步 | `save({..., meta})` | 低 |
| `js/ai.js` | 循环传 `variantIndex/batch/groupId`；分组网格；变体标签 | — | 中 |

## 6. 验收

| # | 验收项 | 判定 |
| --- | --- | --- |
| V1 | 轴表完整性 | 6 轴、17 个变体、每个非中性 `promptPatch` ≤80 字且以声明句结尾 |
| V2 | 确定性 | 两次 `plan()` JSON 相等；重启后仍相等（快照测试） |
| V3 | 数量 | N=1..4 时 `plan().length === N` |
| V4 | 互不重复 | N 个变体 `axes` 签名两两不同 |
| V5 | 互斥 | 生成的组合中 X1–X6 均不出现 |
| V6 | 画像覆盖 | `applied` 中每个轴都出现在计划中（N ≥ |applied| 时） |
| V7 | 注入精度 | 同一描述 N=3，三份 `prompt_used` 的差异只出现在 1–2 个段落 |
| V8 | 盲测 | 3 张中「看得出至少 2 个不同侧重」≥70%（人工，10 组） |
| V9 | mock 提示 | mock 结果卡片标签后缀「（示例不体现）」 |

## 7. 待确认

| 编号 | 事项 | 默认取值 |
| --- | --- | --- |
| Q7 | 是否允许双轴合成变体（如「对称 + 粗线」） | 不做（§3.4） |
| Q8 | `AXIS_ORDER` 随 detail 轮转是否保留 | 保留（§3.3，【建议】级） |
| Q9 | 默认 N=3 时是否总是含「构图」与「线条」两个高频轴 | 是（`standard` 顺序前两位） |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-07 | 首版：6 轴 17 变体逐字文案、互斥 X1–X6、plan 伪代码、确定性要求 |
