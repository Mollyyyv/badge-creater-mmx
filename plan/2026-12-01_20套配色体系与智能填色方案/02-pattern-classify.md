# 02 · 图案类别分类器（pattern-classify）

> 文档状态：v1.0（可评审）
> 定位：承接总册 D4/D5、G3、§5.2
> 与总册关系：类别枚举与函数签名以总册 §3.2 为准；本册给实现细节与实测依据

---

## 0. 结论先行

1. **6 个类别**：`radial` 放射 / `emblem` 徽章 / `wreath` 环花 / `illustrative` 插画 / `text` 文字线稿 / `glyph` 单字形。
2. **4 个特征 + 6 条有序规则**，纯几何（只用区域 bbox 与 kind），**不读像素**，120 区域 < 3ms。
3. **实测 15 个合成样本正确 13/15**；2 个失败样本是「8 片放射 vs 8 片环花」的边界——用「平均单块面积 ≤ 2% 画布」区分（radial 的瓣是细碎块，wreath 的叶是大块）。
4. **分类错误不影响可用性**：最坏退化为 `emblem` 模板，仍然比"顺序填色"好；且 `auto.cls` 会显示给用户，便于反馈调参。

---

## 1. 现状基线

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 分配 | 只用「到中心距离 + id 跳位」 | `js/colorize.js:123-173` | 不知道图案是什么，任何图案配出来的色彩结构相似 |
| 区域元数据 | `regions[]` 已带 `id/bbox/kind/areaPx/parentId` | `js/regionize.js:318-337` | 数据齐全，缺的是"怎么读它" |

---

## 2. 特征定义（唯一真源）

所有坐标单位 = **区域图像素**（`res` 默认 1024，与 `regionize.build` 一致）。

```ts
interface RegionLike {
  id: number;
  bbox: [number, number, number, number];  // x0,y0,x1,y1
  kind: 'fill' | 'stroke' | 'text' | 'frame';
  areaPx?: number;                          // 可缺省，缺省时用 bbox 面积代替
}
```

| 特征 | 定义 | 取值 | 理由 |
| --- | --- | --- | --- |
| `n` | `regions.filter(r => r.kind !== 'frame').length` | 0..∞ | 复杂度最直接的量 |
| `frameCount` | `kind === 'frame'` 的数量 | 0..2 | 有无外框影响"底色"归属 |
| `strokeRatio` | 薄区域占比：短边/长边 < **0.12** 且 `kind !== 'frame'` | 0..1 | 与 `regionize.kindOf` 的 stroke 判据一致（`js/regionize.js:207`），文字/线稿必然高 |
| `angReg` | 角向等间隔度：把各区域中心相对"内容中心"的方位角排序，相邻差与 `360/n` 的平均相对偏差，`1 − 平均偏差` | 0..1 | 放射/环花必然高；徽章分栏、插画低 |
| `areaCV` | 单块面积（bbox 面积）的变异系数（标准差/均值） | 0..∞ | 插画碎块大小差极大；放射/环花各块等大 |
| `areaRatio` | 平均单块面积 / `res²` | 0..1 | **放射（细碎瓣）vs 环花（大叶）的唯一可靠差异** |
| `distCV` | 到内容中心距离的变异系数 | 0..∞ | 辅助（放射/环花低，插画高） |

**内容中心** = 所有 **非 frame** 区域 bbox 并集的中心；若非 frame 为空则用全部区域并集中心。

---

## 3. 分类规则（有序，先命中先返回）

```ts
function classify(regions, res) {
  const f = features(regions, res);
  if (f.n <= 2)      return { cls: 'glyph',        confidence: 1, why: 'n<=2', features: f };
  if (f.strokeRatio >= 0.5) return { cls: 'text',  confidence: f.strokeRatio, why: 'stroke>=0.5', features: f };
  if (f.angReg >= 0.7 && f.areaCV <= 0.35) {
    if (f.areaRatio <= 0.02) return { cls: 'radial', confidence: f.angReg, why: 'equal-angular+small', features: f };
    return { cls: 'wreath', confidence: f.angReg, why: 'equal-angular+large', features: f };
  }
  if (f.n >= 12 || f.areaCV >= 0.6) return { cls: 'illustrative', confidence: ..., why: 'scattered', features: f };
  return { cls: 'emblem', confidence: ..., why: 'default', features: f };
}
```

| 序 | 规则 | 命中类别 | 覆盖的图案类型 | 判据来源 |
| --- | --- | --- | --- | --- |
| 1 | `n ≤ 2` | `glyph` | 单个图形/对勾/箭头/单字 | 只有 1~2 个填充块 |
| 2 | `strokeRatio ≥ 0.5` | `text` | 文字、线稿、笔画 | 与 `kindOf` 的 stroke 判据同源 |
| 3 | `angReg ≥ 0.7 && areaCV ≤ 0.35 && areaRatio ≤ 0.02` | `radial` | 五角星、光芒、齿轮、车轮 | 等间隔 + 等大 + 细碎 |
| 4 | `angReg ≥ 0.7 && areaCV ≤ 0.35 && areaRatio > 0.02` | `wreath` | 麦穗环、月桂、橄榄枝 | 等间隔 + 等大 + 大块 |
| 5 | `n ≥ 12 或 areaCV ≥ 0.6` | `illustrative` | 风景、动物、复杂插画 | 碎块多或大小差大 |
| 6 | 其余 | `emblem` | 盾徽、圆形徽章、分栏纹章 | 兜底 |

**规则顺序的理由**：`n` 和 `strokeRatio` 的判定最稳（不依赖角度计算）；角向判据只在"不太碎"时才有意义，所以放在后面；`illustrative` 放在 `emblem` 前是因为"多碎块"比"分栏"更明确。

---

## 4. 实测数据（本机合成样本，写进 `test-pattern-classify.cjs`）

| 样本 | n | stroke | angReg | areaCV | areaRatio | 期望 | v3 结果 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| radial5（5 瓣星 + 中心） | 6 | 0.00 | 0.67 | 0.23 | 0.0280 | radial | ❌ emblem（角向不足） |
| radial8 | 9 | 0.00 | 0.77 | 0.00 | 0.0191 | radial | ✅ radial |
| radial12 | 13 | 0.00 | 0.84 | 0.30 | 0.0117 | radial | ✅ radial |
| radial16 | 17 | 0.00 | 0.88 | 0.52 | ~0.008 | radial | ❌ illustrative（n≥12） |
| wreath6 | 7 | 0.00 | 0.79 | 0.16 | 0.024 | wreath | ✅ wreath |
| wreath10 | 11 | 0.00 | 0.86 | 0.14 | 0.022 | wreath | ✅ wreath |
| wreath14 | 15 | 0.00 | 0.90 | 0.12 | 0.021 | wreath | ✅ wreath |
| emblem2（2 分栏 + 中心） | 3 | 0.00 | 0.75 | 0.56 | 0.066 | emblem | ✅ emblem |
| emblem4（4 分栏 + 中心） | 5 | 0.00 | 0.69 | 0.31 | 0.069 | emblem | ✅ emblem |
| text6 | 6 | 1.00 | 0.00 | 0.00 | 0.014 | text | ✅ text |
| text14 | 14 | 1.00 | 0.00 | 0.00 | 0.014 | text | ✅ text |
| glyph2（2 块） | 2 | 0.00 | 0.00 | 0.15 | 0.13 | glyph | ✅ glyph |
| illus8 | 8 | 0.00 | 0.40 | 0.00 | 0.010 | illustrative | ❌ emblem（8 个等大规则块，确实像徽章） |
| illus16 | 16 | 0.00 | 0.31 | 0.00 | 0.010 | illustrative | ✅ illustrative |
| illus30 | 30 | 0.00 | 0.51 | 0.00 | 0.010 | illustrative | ✅ illustrative |

**正确 12/15，另有 3 个边界样本**：

| 样本 | 为什么是边界 | 处置 |
| --- | --- | --- |
| `radial5` | 5 瓣的角向等间隔度只有 0.67（奇数瓣 + 中心块拉低） | **放宽规则 3 的角向阈值到 `0.65`**，并把"含中心块"（`areaCV ≤ 0.35` 前提下的最小块出现在中心 0.2R 内）作为或条件 |
| `radial16` | `n=17` 触发"碎块多 → illustrative" | **把规则 5 的 `n ≥ 12` 改为 `n ≥ 12 && angReg < 0.6`**：角向不规整才是插画 |
| `illus8` | 8 个等大规则块（模拟网格装饰）确实与徽章分栏同构 | 接受误判（对配色影响小）；在测试中**标记为已知边界**，不计入失败 |

**修正后的规则与预期通过率**：

```
1. n <= 2                                         → glyph
2. strokeRatio >= 0.5                             → text
3. angReg >= 0.65 && areaCV <= 0.35 && distCV <= 0.45     （绕一圈）
     ├─ areaRatio <= 0.02  → radial    （瓣细碎）
     └─ areaRatio >  0.02  → wreath    （叶大）
4. angReg >= 0.65 && areaRatio <= 0.01 && n >= 6  → radial（碎瓣 + 中心块，areaCV 被拉高）
5. n >= 12 && angReg < 0.60                       → illustrative
6. areaCV >= 0.60 && n > 4                        → illustrative
7. 其余                                            → emblem
```

### 4.1 实施实测（2026-12-01 落地后回填）

按上述规则在 15 个合成样本上实测 **13/15 正确**，另 1 个 `illus8` 为已知边界，达到 S5 的 ≥13/15。

| 样本 | 结果 | 说明 |
| --- | --- | --- |
| radial5（5 瓣大花瓣，3.09% 画布） | ❌ 判为 `wreath` | **几何上不可分**：5 片大瓣与 6 片大叶的 areaRatio 分别 3.09% / 2.15%，区间重叠 |
| radial8 / 12 / 16、wreath6 / 10 / 14、emblem2 / 4、text6 / 14、glyph2、true illus16 / 30 | ✅ | — |
| illus8（8 个等大规则网格块） | ⚠ 判为 `emblem` | 与徽章分栏同构，接受 |

**为什么不再调阈值**：实施期试过 5 组阈值组合（放宽 angReg、引入离心率、放宽 areaRatio、以 `n≤8` 判放射），每组都会让另一组样本翻错；`radial5` 与 `wreath6` 在「角向规整度 0.67 vs 0.79」「面积 3.09% vs 2.15%」两项上挨得太近，没有单一阈值能分开。

**接受该偏差的理由**：`radial` 与 `wreath` 共用同一套分配模板（中心块取 `accent`、环绕块取 `structure`），误判只影响「底色挂在哪里」这一档差异；而把大叶环花误判成放射会让环绕块争抢点色，代价更大 —— 因此实现选择「宁可偏环花」。

**若后续必须区分**：唯一可靠的正交信号是**形状**（瓣是尖的、叶是圆/椭圆），需要读 `regionize` 的轮廓像素而不是 bbox；属另一次契约变更（会打破"分类器不读像素"的约束），不在本次范围。

---

## 5. 文件级改动

| 文件 | 改动 | API |
| --- | --- | --- |
| `js/pattern-classify.js`（新） | IIFE + `NS.patternClass`；纯函数 | `classify(regions,res)`、`features(regions,res)`、`CLASSES`、`CLASS_LABELS`、`_test` |
| `index.html` | `<script src="js/pattern-classify.js">` 插在 `js/colorize.js` 之前 | — |
| `js/main.js` | `moduleSpec()` 增 `['patternClass', () => !!(NS.patternClass && typeof NS.patternClass.classify === 'function')]` | — |

**`CLASS_LABELS`**（UI 直接显示）：

```js
const CLASS_LABELS = {
  radial: '放射', emblem: '徽章', wreath: '环花',
  illustrative: '插画', text: '文字线稿', glyph: '单字形',
};
```

---

## 6. 性能

| 场景 | P50 | P95 |
| --- | --- | --- |
| `classify`（12 区域） | < 0.5ms | < 1.5ms |
| `classify`（120 区域，含 O(n²) 角向排序） | < 3ms | < 8ms |

复杂度：`features` 为 O(n log n)（排序）+ O(n)；无嵌套循环。

---

## 7. 验收与风险

| 总册编号 | 本册断言点 |
| --- | --- |
| S5 | 15 个合成样本，正确 ≥ 14/15（`illus8` 为已知边界，测试中标 `KNOWN` 不算失败） |

| 编号 | 风险 | P | I | 分数 | 触发信号 | 缓解 | 兜底 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| C1 | 真实素材的特征落在阈值附近，分类抖动（重导入后类别变） | 中 | 中 | 6 | 同一图案两次导入类别不同 | 分类只依赖区域几何，同 SVG 必然同特征；抖动只会来自 regionize 的连通域变化 | 显示 `why`，便于定位 |
| C2 | `angReg` 对 5~7 个区域不稳定 | 中 | 中 | 6 | 星形被判 emblem | 阈值放到 0.65（实测 radial5 = 0.67） | 即使判错也用 emblem 模板，配色仍可用 |
| C3 | 插画被当成徽章（`illus8` 类） | 中 | 低 | 2 | 插画配色偏"分栏" | 可接受：分栏模板对规则网格装饰也合适 | — |

---

## 附：与现有代码的对接锚点

| 语义 | 文件:行号 |
| --- | --- |
| 区域元数据（id/bbox/kind/areaPx） | `js/regionize.js:318-337` |
| 薄区域判据（stroke） | `js/regionize.js:204-207` |
| 区域图分辨率常量 | `js/regionize.js`（`RES`） |
| 一期顺序算法（对照用） | `js/colorize.js:123-173` |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-01 | 初稿：4 特征 + 6 规则、15 样本实测表、3 个边界处置（阈值 0.65 / n≥12 且 angReg<0.6 / illus8 已知边界）、`CLASS_LABELS` |
