# 03 · 偏好学习（选择 → 审美画像 → 回写提示词）

> 文档状态：v1.0（可评审）
> 定位：承接总册 §3.3、§4.3、§5.5 的实现投影
> 范围：只定义事件、画像存储、置信度、回写规则与验收；**本文件不改任何应用代码**
> 与总册关系：总册 §3.3 `PrefsFile` 的唯一可实现映射；算法冲突以本册为准

## 0. 结论先行

1. 用户每点一次「设为最满意」，产生**一个选择事件**：选中图各轴 **+1**，同组未被选中的图各轴 **−0.5**（**仅当该轴档位不同**才扣）。
2. 画像 = 6 轴 × 各档位得分 + 正样本数 `n`；**置信度 = max(0, counts[bias]) / n**；`n ≥ 2` 且置信度 ≥ 0.6 才算「可应用」。
3. 可应用的轴走三条路径回写：①变体计划里排序靠前并强制包含；②生成【偏好】段（≤2 条短语）；③不改 detail 正文（本版**取消**该路径，理由见 §4.2）。
4. 画像只影响提示词文本，**不影响任何渲染/材质参数**；面板上写明这句。
5. 画像文件在本机 `server/.prefs.json`，原子写 + 损坏兜底（`.prefs.json.bak`），可用「清空画像」一键归零。

## 1. 现状基线

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 选择入口 | 无 | `js/ai.js` 全文 | 无从产生偏好数据 |
| 结果更新 | 只有 save/get/list/cleanup | `server/ai/store.js:114-182` | 无法把「首选」写回图片 |
| 后端路由 | `/status`、`/text2image`、`/vectorize`、`/vectorize-image`、`/results`、`/image/:id` | `server/server.js:330-377` | 无 prefs 相关端点 |
| 本地状态 | `badge.aiPrompt / aiDetail / aiResults` | `js/ai.js:19-21` | 无偏好键 |
| 持久化范式 | 图片 sidecar 原子写（tmp+rename）、额度 JSON 直写 | `store.js:127-129` / `server.js:135-137` | 画像应采用前者的原子写 |

## 2. 事件与数据结构

### 2.1 选择事件

```ts
interface PrefEvent {
  id: string;                       // 'evt_' + base36(now) + '_' + hex6
  group_id: string;
  image_id: string;                 // 被选中的图
  chosen_variant: string;           // 如 'line-bold'
  rejected_variants: string[];      // 同组其他图变体 id（去重，可空）
  axes: VariantAxisBias[];          // 选中图的轴；空数组 = 中性选择（只记事件）
  at: string;                       // ISO
}
```

**生成规则**：

- `groupId` 缺失（老图）时：把该 `image_id` 自身当作分组，`rejected_variants = []`。
- `axes` 取自 sidecar（P1 起写入）；缺失 → `[]` → 事件记入 `events`，但**不更新任何轴**。

### 2.2 画像文件（落盘）

```json
{
  "version": 1,
  "updated_at": "2026-12-07T10:20:31.000Z",
  "axes": {
    "line": { "bias": "bold", "counts": { "bold": 2, "fine": -0.5, "uniform": 0 }, "n": 2 },
    "composition": { "bias": "symmetric", "counts": { "symmetric": 1.5, "centered": 0 }, "n": 2 }
  },
  "events": [ { "id": "evt_...", "group_id": "grp_...", "image_id": "img_...", "chosen_variant": "line-bold", "rejected_variants": ["composition-symmetric"], "axes": [{ "axis": "line", "bias": "bold" }], "at": "2026-12-07T10:20:31.000Z" } ]
}
```

- `events` 只保留最近 **50** 条（FIFO 截断）。
- `axes` 只保留 `n > 0` 的轴（中性选择不创建轴条目）。

### 2.3 摘要（给前端，不落盘）

`PrefsSummary` 见总册 §3.3；`summary()` 计算：

```
for axis of ALL_AXES:
  st = file.axes[axis]; if (!st || !st.n) → 该轴 bias=null, confidence=0, applied=false
  maxCount = max(0, ...len(levels) × counts)
  confidence = round(max(0, maxCount) / st.n, 2)
  applied = (st.n >= 2 && confidence >= 0.6)
```

## 3. `record()` 算法（唯一写入口）

```
record({ groupId, chosen, siblings }):      // chosen / siblings 均为 GeneratedImageMeta
  ev = makeEvent(...)
  for ax of chosen.axes:
     if (NEUTRAL[ax.axis] === ax.bias) continue            // 中性档不计
     st = ensureAxis(ax.axis)
     st.counts[ax.bias] = (st.counts[ax.bias] || 0) + 1
     st.n += 1
  for sib of siblings:                                    // 弱负样本
     for ax of sib.axes:
        if (NEUTRAL[ax.axis] === ax.bias) continue
        if (ax.bias === chosenBiasOf(sib.axis)) continue  // 同档不扣
        st = ensureAxis(ax.axis)                           // 不增加 n
        st.counts[ax.bias] = (st.counts[ax.bias] || 0) - 0.5
  for ax of allAxes: recomputeBias(ax)                    // 取 counts 最大者；并列 → 保留原 bias；全 ≤0 → null
  pushEvent(ev); truncateEvents(50)
  save()                                                  // 原子写；失败 → 内存回滚 + 抛错
```

- **`recomputeBias`**：`bias = argmax(counts)`（仅当 `max > 0` 时有值）；并列时保留旧 `bias`（稳定），旧值不在并列项中时取 `AXIS_ORDER` 中靠前者。
- **弱负样本不会把 `n` 抬高**，所以 `confidence` 的分母始终是「用户真正选过几次」。
- 权重常数集中在 `prefs.js` 顶部：`POS = 1.0`、`NEG = 0.5`、`MIN_N = 2`、`MIN_CONF = 0.6`、`MAX_EVENTS = 50`。

## 4. 回写规则（画像 → 提示词）

### 4.1 路径 ①：变体计划

- `plan()` 的 `scoreOf` 给 `prefs.bias` 对应档位 **+2**（见 02 册 §3.1），使其在排序中靠前。
- `applied` 中每个轴**强制出现在**本次计划里（02 册 §3.1 第 3 步）。
- 效果：用户偏好「粗线」时，N=1 也拿到 `line-bold`；N=3 时粗线版必在其中。

### 4.2 路径 ②：【偏好】段（唯一新增段落）

```
【偏好】用户历史选择倾向（只调上述细节风格，不覆盖前面的硬约束）：线条更粗、对称正面构图。
```

- 只在 `applied` 非空时出现。
- 最多 **2 项**，按 `confidence` 降序取；同级按 `AXIS_ORDER`。
- 短语表（`PREF_PHRASE`，逐字）：

| axis | level | 短语 |
| --- | --- | --- |
| composition | symmetric | 对称正面构图 |
| composition | dynamic | 轻量动感构图 |
| line | bold | 线条更粗 |
| line | fine | 线条更细更轻盈 |
| scale | large | 主体更大 |
| scale | small | 主体偏小留白多 |
| ornament | none | 不加装饰 |
| ornament | rich | 对称装饰环绕 |
| view | slight | 轻微侧视 |
| view | diagonal | 对角构图 |
| margin | more | 留白更多 |

- **本版不做路径 ③（detail 正文追加）**【决策】：`detail` 三档是「复杂度开关」，掺进审美短语会让「简洁/标准/丰富」语义漂移，且三档文案在 01 册已逐字锁定。该路径保留为 P4 可选项。

### 4.3 反例（不会发生）

- 画像不会删除用户写的任何词；不会改写【主体】段；不会触碰【禁止】段（偏好段自带「不覆盖硬约束」声明）。
- 画像不会改变 `size`、`detail`、模型、额度。

## 5. 首选持久化（图片侧）

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 取消同组旧首选 | `store.list(50)` 过滤 `group_id` 相同且 `preferred` → `store.patch(id,{preferred:false})` | 单条失败记日志继续 |
| 2 | 设置新首选 | `store.patch(imageId,{preferred:true})` | 失败 → 返回 500 但不回滚画像（画像更重要，下次查看时以画像为准） |
| 3 | 返回 | `{ data:{ image, prefs }, applied }` | — |

`store.patch` 约束：只接受白名单字段 `preferred:boolean`、`note:string`；其余字段忽略并返回原记录。实现为「读 JSON → 合并 → tmp 写 → rename」。

## 6. 文件清单与 API

| 文件 | 改动 / 新增 | 签名 | 风险 |
| --- | --- | --- | --- |
| `server/ai/prefs.js`（新增） | 画像读写、record、reset、summary | `createPrefs({file}) → { load, save, record, reset, summary, applied }` | 中：并发写；单进程单用户可接受 |
| `server/ai/store.js` | 新增 `patch(id, fields)`；`publicMeta` 增 `preferred/group_id/variant_id/variant_label` | `patch(id, {preferred?, note?}) → meta|null` | 低 |
| `server/server.js` | 新增 3 路由；`text2image` 把 `prefs.summary()` 传给 `plan()` 与 `assemblePromptV2` | `POST /api/ai/prefer`、`GET /api/ai/prefs`、`POST /api/ai/prefs/reset` | 中：路由必须在静态托管之前 |
| `server/ai/prompt.js` | 接受 `prefsApplied` 追加【偏好】 | `assemblePromptV2({..., prefsApplied})` | 低 |
| `server/ai/variants.js` | `plan()` 读 `prefs` 排序与覆盖 | `plan({count,prefs,detail})` | 低 |
| `js/ai.js` / `index.html` / `css/style.css` | 首选按钮、选中态、画像面板 | 见 04 册 | 中 |

### 6.1 API 细节

**`POST /api/ai/prefer`**

```
请求：{ imageId: 'img_xxx_abc123', groupId?: 'grp_xxx_abc123' }
响应 200：
{
  "code": 0,
  "data": { "image": GeneratedImageMeta, "prefs": PrefsSummary },
  "applied": [{ "axis": "line", "bias": "bold" }]
}
错误：404/10004「图片不存在或已过期」；400/10002「缺少 imageId」；500/10003「偏好保存失败」
```

**`GET /api/ai/prefs`**

```
响应 200：{ "code": 0, "data": PrefsSummary, "recovered": false }
recovered=true 表示检测到文件损坏并已重置为空白像（同时生成 .prefs.json.bak）
```

**`POST /api/ai/prefs/reset`**

```
请求：{ confirm: true }
响应 200：{ "code": 0, "data": PrefsSummary(归零) }
错误：400/10002「需要 confirm:true」
```

**面板上的「拉回均衡」（单轴纠正）**：不新增端点，复用 `POST /api/ai/prefs/reset` 的扩展形式——`{ confirm:true, axis:'line' }`：

- `axis` 缺省 → 清空全部（现有行为，向后兼容）。
- `axis` 给定 → 只删除该轴条目与相关事件里的该轴（事件保留，不破坏历史）。

## 7. 文件损坏与并发

| 场景 | 处理 | 验收 |
| --- | --- | --- |
| `.prefs.json` 不存在 | 视为空白像，首次 `record` 时创建 | `GET /prefs` 返回全 0、`recovered:false` |
| JSON 解析失败 | 文件复制为 `.prefs.json.bak`，重置空白像，`recovered:true` | S10 |
| `version` 不等于 1 | 同上（未来版本迁移入口） | 单测 |
| 写盘中途进程被杀 | tmp+rename 保证要么旧文件要么新文件 | 单测（模拟写抛错，原文件不变） |
| 两次请求并发 prefer | Node 单线程顺序执行 `record+save`，天然串行 | 单测：并发 5 次 prefer，最终 `total_choices=5` |

## 8. 验收

| # | 验收项 | 判定 |
| --- | --- | --- |
| P1 | 一次选择：选中轴 +1 | `counts['bold']===1`, `n===1` |
| P2 | 同组其他图弱负 | 其他轴 `counts['symmetric']===-0.5`，`n` 不变 |
| P3 | 同档不扣 | 两张都是 `uniform` 中性 → 不产生轴条目 |
| P4 | 置信度 | 选 2 次粗线 → `confidence=1.0`；选 2 次粗 + 1 次细 → `0.67` |
| P5 | applied 阈值 | `n=1` 时不 applied；`n=2 & conf≥0.6` 时 applied |
| P6 | 【偏好】段 | applied 非空 → `prompt_used` 含「【偏好】」且含短语 |
| P7 | 上限 2 项 | 3 个轴达标时只出现 2 项（按 confidence 降序） |
| P8 | reset 全部 | `axes` 归空、`events` 保留 |
| P9 | reset 单轴 | 只删指定轴 |
| P10 | 损坏恢复 | 非法 JSON → `recovered:true` + `.bak` 存在 + 生成不受影响 |
| P11 | 首选持久 | 刷新 + 重启后端后仍 `preferred:true` |
| P12 | 画像不影响渲染 | 快照 `params` 中无任何字段随画像变化（人工核对） |

## 9. 待确认

| 编号 | 事项 | 默认 |
| --- | --- | --- |
| Q10 | 弱负样本权重 0.5 是否合适 | 0.5（常数可调） |
| Q11 | 是否记录「查看放大图但未选」作为隐式信号 | **不记录** |
| Q12 | 事件上限 50 条是否足够做「最近趋势」 | 50 |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-07 | 首版：事件、画像、置信度、三条回写（本版做 ① ②，③ 延后）、三端点、损坏兜底 |
