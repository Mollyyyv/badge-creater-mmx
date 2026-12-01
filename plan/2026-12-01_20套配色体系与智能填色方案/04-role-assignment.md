# 04 · 按角色的区域→颜色分配（role-assignment）

> 文档状态：v1.0（可评审）
> 定位：承接总册 D9/D10/D11、G4、§4.3；**这是"不再简单顺序填入"的核心算法**
> 与总册关系：`ColorizeParams/ColorizeResult` 以总册 §3.4 为准

---

## 0. 结论先行

1. **分配不是"按 id 轮流取色"，而是"先定角色、再定区域、最后在角色池里轮转"**：墨线→`ink`、底色→`ground`、主体→`accent`、其余按类别模板取 `structure/hint/decor`。
2. **类别模板决定"谁是主体"**：放射类的瓣是主体、徽章类的内部图形是主体、插画类按面积分层、文字类取 `ink` 为主。
3. **相邻冲突修正**：两区域相邻且同色 → 换同角色池的下一个色；池耗尽才允许重复。
4. **可比性**：`assignByRole` 与一期 `assignSequential` 并存，S9 要求同输入下至少 5/8 区域颜色不同，证明"不是简单顺序"。

---

## 1. 现状基线

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 分配公式 | `idx = (seed + 距离组 + (id−1)×3) % n` | `js/colorize.js:150-155` | 纯位置轮转：图案内容不参与；同方案在任何图案上色彩结构一致 |
| 候选 | V0/V1/V2 三候选 = 基偏移/反向组/色相轮转 | `js/colorize.js:146-154` | 三种变体本质仍是无角色的轮转 |
| 评分 | 邻接平均 ΔE | `js/colorize.js:181-215` | 可复用（作为最终候选之间的择优） |

---

## 2. 分配输入

```ts
interface AssignInput {
  colors: Record<PaletteRole, string[]>;   // 角色池（来自 NS.palettes.byRole）
  groups: Array<{ ids: number[]; center: [number,number]; bbox: number[] }>;  // 对称组或单区域
  regions: RegionLike[];                    // 全量（用于查 kind/面积）
  cls: PatternClass;
  seed: number;
  variant: 0 | 1 | 2;
  res: number;
}
interface AssignOutput {
  fills: Record<string, string>;   // 区域 id → hex
  usedRoles: Record<string, number>;  // 调试：各角色用了几次
  collisions: number;              // 相邻同色次数（评分用）
}
```

---

## 3. 类别模板（"谁是主体"）

`主体` = 优先拿 `accent` 的区域集合。模板只决定**优先级**，不改角色池内容。

| 类别 | 底色（`ground`/`hint`） | 主体（`accent`） | 其余 | 理由 |
| --- | --- | --- | --- | --- |
| `radial` 放射 | 面积最大的 frame，若无则最大的非主体块 | 中心块 + 与中心距离排在前 40% 的等大块（瓣） | 外圈小块 → `structure`；碎屑 → `decor` | 放射类视觉焦点在中心与瓣尖 |
| `emblem` 徽章 | 最大 frame | 面积第 1~3 大的非 frame 块 | 中等块 → `structure`；小块 → `decor`；分隔带 → `hint` | 徽章靠"内部图形 vs 底"的对比 |
| `wreath` 环花 | 外环带（`areaRatio` 最大的那些叶）用 `hint`，中心块用 `ground` | 中心块 + 最靠内的 2 片叶 | 其余叶 → `structure/decor` 交替 | 环花要"花心突出、叶片成环" |
| `illustrative` 插画 | 面积前 25% 的块 | 面积 25%~60% 的块 | 其余按面积分层 `structure → decor` | 插画靠层次，不靠单一焦点 |
| `text` 文字 | 最大的非薄块（或 frame） | 所有薄块 → `ink`（笔画） | 非薄的背景块 → `hint` | 文字必须"深字 + 浅底" |
| `glyph` 单字形 | 唯一/最大的块 → `ground` | 其余 → `accent` | — | 只有一两块时靠对比 |

> **`variant` 的作用**（沿用一期的"亮度走向"三档，但现在作用于**角色内排序**）：
> - `V0 均衡`：角色池按用户给定顺序取；
> - `V1 更浅`：池内按 Lab 明度**从亮到暗**排序后取（整体偏亮）；
> - `V2 更深`：池内按明度**从暗到亮**排序后取（整体偏深）。

---

## 4. 分配算法（逐步骤）

```
assignByRole(input):
  1. 角色池准备
       pools = { ground:[…], hint:[…], accent:[…], structure:[…], decor:[…], ink:[…] }
       每个池按 variant 排序（V1 亮→暗，V2 暗→亮，V0 原顺序）
       空池回退链：hint→ground→decor→accent；structure→decor→accent；decor→structure→accent
  2. 区域分档
       frames   = regions.filter(kind==='frame') 按面积降序
       strokes  = regions.filter(kind==='stroke')
       others   = 其余，按面积降序
       nA = others.length
  3. 角色绑定（按模板）
       a. 墨线：strokes 全部 → ink[0]
       b. 底色：frames[0] → ground[0]；无 frame → others[0] → ground[0]
       c. 辅助：frames[1..] → hint 轮转
       d. 主体：模板选出的主体集合 → accent 轮转
       e. 其余：按面积档次 → structure / decor 轮转
  4. 对称写回：同一组的区域共用第 3 步算出的颜色（组按第 3 步作为整体参与轮转）
  5. 相邻冲突修正（最多 2 轮）：
       for 每对相邻组 (g1,g2) 若同色：
         在「g2 当前角色池」里找下一个未与 g1 相同的色 → 换上
         若池耗尽 → 放宽到 decor 池；仍无 → 记 collisions++ 并保留
  6. 漏项补齐：1..count 中未覆盖的 id → decor 轮转（带 seed 偏移）
  7. 返回 { fills, usedRoles, collisions }
```

**轮转规则**：`pool[i % pool.length]`，其中 `i` 是"该角色已用过次数 + seed 偏移`（`seed % pool.length`）。这样同一方案在不同图案上点色起点不同，但同图案两次结果一致（确定性）。

**为什么以"组"为单位轮转**：对称对必须同色，若按区域轮转，左右两侧会取到池里不同位置。

---

## 5. 与一期对照（S9 的判据）

| 项 | 一期 `assignSequential` | 本册 `assignByRole` |
| --- | --- | --- |
| 输入 | 仅 `id` 与到中心距离 | `kind`、面积、到中心距离、角向、角色池 |
| 底色 | 无概念 | 必然落在 `ground/hint` |
| 墨线 | 无概念 | 必然 `ink` |
| 同方案不同图案 | 色彩结构相似 | 随类别模板变化 |
| 相邻同色 | 靠"跳 3 位"概率规避 | 主动检测 + 换色 |

**S9 判定**：同一图案（12 区域）、同一方案（`dunhuang`）、同一 seed 下，两种算法的 `fills` 逐区域比较，**至少 5 个区域颜色不同**。

---

## 6. 文件级改动

| 文件 | 改动 | 风险 |
| --- | --- | --- |
| `js/colorize.js` | 新增 `assignByRole`；`applyScheme` 改名 `assignSequential`（保留导出，测试与兜底用）；`colorize()` 增 `symmetric/cls` 入参、`cls/symmetry/applied` 出参；`ALGO_VERSION='c2'`；`colorizeSignature` 加 `sym` 段 | 中：改的是核心分配 |
| `js/main.js` | `onAutoColor` 传 `symmetric: state.patternPanel.autoSymmetry`，记录 `auto.cls/symMode/symmetric`；`sig` 用新签名 | 低 |
| `js/ui.js` | 状态行显示类别与对称（[`05`](05-ui-and-tests.md)） | 低 |

**`sig` 新格式**（测试冻结）：

```
c2:<svgSig>:<count>:<schemeId>:<seed>:<symApplied 0|1>
```

---

## 7. 性能

| 场景 | P50 | P95 |
| --- | --- | --- |
| `assignByRole`（12 区域） | < 2ms | < 5ms |
| `assignByRole`（120 区域 + 2 轮冲突修正） | < 10ms | < 25ms |

复杂度：分档 O(n log n)；相邻对 O(n²)（复用一期的邻接判定）；冲突修正最多 2 轮 → 整体 O(n²)，n ≤ 120 可忽略。

---

## 8. 验收与风险

| 总册编号 | 本册断言点 |
| --- | --- |
| S6 | 最大 frame 的颜色 ∈ `{ground, hint}` |
| S7 | 所有 `kind==='stroke'` 区域颜色 = `ink[0]` |
| S8 | 相邻区域不同色（`structure/accent` 不得重复） |
| S9 | 与 `assignSequential` 相比 ≥ 5/8 区域不同色 |

| 编号 | 风险 | P | I | 分数 | 触发信号 | 缓解 | 兜底 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A1 | 模板让某些区域拿不到合适角色（边框也是 frame 但很小） | 中 | 中 | 6 | 边框变成"底色"、整图一片白 | frame 按面积降序，只有最大 frame 当底色；小 frame 归 `hint` | 降级为顺序算法 |
| A2 | 冲突修正把图案打乱（越修越花） | 中 | 中 | 6 | 配色杂乱 | 每区域最多换 2 次；优先保"角色语义"（不让底线色变成点色） | 关闭冲突修正（`opts.shuffleFix=false`） |
| A3 | `variant` 三档与角色模板叠加后差异不明显 | 低 | 中 | 2 | 点"更浅"看不出来 | 池内排序改变取值顺序，实测差异 ≥ 3 个区域不同色（写进测试） | 回退到"按明度乘子调色"（需新增许可） |

---

## 附：模板选择速查（实现时直接抄）

```
radial        ground=frame0  accent=[中心块]+[最近40%的等大块]  structure=外圈块  decor=碎屑
emblem        ground=frame0  accent=面积前3的others            structure=中等  hint=次大frame  decor=小
wreath        ground=中心块  hint=外环最大的几片              accent=[中心块]+[最内2片]
illustrative  ground=面积前25%  accent=25%~60%                 structure=其余大块  decor=碎屑
text          ink=全部薄块    ground=最大非薄块                 hint=其余非薄块
glyph         ground=唯一/最大  accent=其余
```

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-01 | 初稿：6 类别模板、7 步分配算法、组为单位轮转、相邻冲突修正、S9 对照判据、`c2` 签名格式、3 条风险 |
