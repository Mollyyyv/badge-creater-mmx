# P0 任务卡（可直接开工）

> 本文件只列 **P0 阶段**（契约冻结 + 止血）的任务卡。P1–P4 的任务在阶段门通过后再拆分。
> 每张卡的「验收」都必须可测；「依赖」明确标注可并行性。
> 所有路径相对仓库根 `C:\Users\mumuxi\Desktop\徽章生成器-伪3D`。

---

## 现状基线（开工前必须先确认）

```
node test-*.cjs 全量    → 68 个，通过 67，失败 1
失败项：test-vectorize-image-http.cjs（需先启动 server/server.js，端口 8080，环境性失败）
本阶段通过标准：通过数 ≥ 67，且失败项集合 ⊆ {test-vectorize-image-http.cjs}
```

---

## P0-1 冻结材质平面字段与槽位表（V）

**目标**：让 `flatShade` 的消费方与生产方在同一个契约上，且新增木制不撞既有槽位。

**根因**：`js/materials.js:91` 的 `KEYS` 只有 6 项且被测试冻结；`js/materials.js:102-107` 的 `RANGE` 无平面字段；`js/regionize.js:398-400` 的 `LUT_INHERIT_SLOT = 7`、`LUT_COLORIZE_SLOT = 8` 会被「KEYS 变长后循环写 7 个槽」**直接覆盖**（撞槽）。

**改动文件**

| 文件 | 改动 |
| --- | --- |
| `js/materials.js` | 追加 `FIELDS` 5 项、`RANGE` 4 项、保留 `KEYS` 前 6 项并追加 `'wood'`、新增 `SLOT_OF` / `TOTAL_SLOTS`、`sanitize` 增加 `flatStops` 规范化 |
| `js/regionize.js` | 槽 7/8 的常量改为从 `SLOT_OF` 派生（`INHERIT` 仍为 7，`COLORIZE` 仍为 8，循环写入改为「跳过 ≥ 7 以外的保留槽」） |
| `test-materials.cjs` | `FIELDS` 数量断言 20 → 25 |

**步骤**

1. 在 `PRESETS` 的**每个**预设对象末尾追加 5 个空占位字段（`flatStops: [], flatSheen: 0, flatAniso: 0, flatEdgePx: 24, flatGrain: 0`）。
2. `FIELDS` 追加 `'flatStops','flatSheen','flatAniso','flatEdgePx','flatGrain'`。
3. `RANGE` 追加 `flatSheen:[0,1], flatAniso:[0,1], flatGrain:[0,1], flatEdgePx:[8,64]`。
4. `KEYS` 追加 `'wood'`；新增：
   ```js
   const SLOT_OF = { copper:1, silver:2, gold:3, platinum:4, diamond:5, hologram:6, wood:9 };
   const TOTAL_SLOTS = 16;
   ```
5. `sanitize` 增加：`flatStops` 若非数组或长度 < 2，回落到 `[{at:0,rgb:baseColor/255},{at:1,rgb:baseColor/255}]`；否则逐项 clamp `at∈[0,1]`、`rgb` 各通道 `[0,1]` 并按键升序排序。
6. `regionize.regionLutPixels` 的循环改为 `for (const k of KEYS) writeLutSlot(px, SLOT_OF[k], PRESETS[k])`，并**断言** `SLOT_OF[k] !== LUT_INHERIT_SLOT && SLOT_OF[k] !== LUT_COLORIZE_SLOT`。
7. 新增预设 `wood`（数值先放分册 02 §3.7 的表，P2 再精调）。

**验收**

- [ ] `node test-materials.cjs` 通过（含 25 字段断言）
- [ ] `node test-material-lut.cjs` 通过（147 条）
- [ ] `node test-text-material.cjs` 通过
- [ ] 新增单测：`SLOT_OF[k] !== 7 && SLOT_OF[k] !== 8` 对全部 `KEYS` 成立
- [ ] 新增单测：`sanitize({})` 补齐 5 个 `flat*` 字段且类型正确

**依赖**：无。**可并行**：P0-2、P0-3、P0-4。

**风险**：撞槽若未处理，槽 7（跟随图案层）的材质会被木制覆盖，表现为「文本材质跟随失效」。对策 = 步骤 6 的断言。

---

## P0-2 冻结图集通道语义骨架（R）

**目标**：把「一次 `vec4` 取齐 + 槽位 0..15」的契约先落成可测的骨架，P1 再补 `flatShade` 实现。

**根因**：`js/text-bake.js:665` 的 `A = 0x80 | slot<<3 | (d8 & 0x07)` 让槽位被 `distHigh3` 污染，且片元 `index.html:656-658` 用 `>>3 & 7` 最多解到 7。

**改动文件**

| 文件 | 改动 |
| --- | --- |
| `js/text-bake.js` | `compositeAtlas` 的 A 通道改为 `0x80 \| (slot << 3)`（去掉 `d8 & 0x07`），B 通道改为写 `P[so]`（真实距离 8 位） |
| `index.html` | `textSlotAt` 改为 `floor((b − 128)/8)`，clamp `0..15` |
| `test-text-atlas-contract.cjs` | 槽位往返扩展到 0..15；新增「B 通道非 0」断言 |

**步骤**

1. 修改 CPU 写入侧（u32 分支与逐字节分支**两处**，`js/text-bake.js:665` 与 `:676-677`）。
2. 修改 GLSL 读取侧 `textSlotAt`。
3. 修改 GLSL `textDistAt`：`(b*255.0 + 0.5) / 255.0 * uTextDistUv`。
4. 扩展测试：`[0..15].forEach(slot => ...)`，断言 `textSlotAt` 还原一致。
5. 断言：`fakeMask` 全不透明时 B 通道解出的距离 > 0。

**验收**

- [ ] `node test-text-atlas-contract.cjs` 通过（含 16 个槽位往返）
- [ ] 槽位 0 与 7 仍可区分
- [ ] 距离 > 0（不再恒为 2.56 的误判）

**依赖**：无。**可并行**：P0-1、P0-3、P0-4。

**风险**：改 A 通道后所有旧图集失效 → 必须强制重烘（`state.textAtlas = null` 冷启动），且 `boxBaked` 缓存需清空。

---

## P0-3 冻结边界纯函数骨架（I）

**目标**：让「文本可移动范围 = 图案可移动范围」有一个单一入口。

**根因**：`js/text-extent.js:107-123` 把边界定为 `[0,1]`，与 `js/main.js:2402-2403` 的 `±2048` 不一致。

**改动文件**

| 文件 | 改动 |
| --- | --- |
| `js/text-extent.js` | 新增 `DRAG_LIMIT_PX2048` / `DRAG_LIMIT_UV` / `clampToDragBounds`；`clampToCanvas` 加 `@deprecated` |
| `test-text-extent.cjs` | 新增 `clampToDragBounds` 断言 |

**步骤**

1. 新增常量与函数（实现见分册 03 §3.1）。
2. **先不接入** `main.js`（P3 再接入，避免与 P3-P 抢 `main.js` 时间窗）。
3. 单元测试覆盖分册 03 的 03-A1..A5。

**验收**

- [ ] `node test-text-extent.cjs` 通过（新旧断言并存）
- [ ] `clampToDragBounds` 在 0°/17°/45°/90°/133° 下位移量严格相等

**依赖**：无。**可并行**：P0-1、P0-2、P0-4。

---

## P0-4 冻结分辨率函数兼容性（P）

**目标**：让 `resolveTextAtlasRes` 支持密度参数，同时**不改变**缺省调用的行为。

**根因**：`js/text-atlas.js:19-31` 只看字号。

**改动文件**

| 文件 | 改动 |
| --- | --- |
| `js/text-atlas.js` | 增加第三参 `opts`；新增 `densityFactor(dens)`；导出 `DISCRETE_STEPS` |
| `test-text-atlas.cjs` | 新增「缺省调用与改造前逐输入相同」断言 |

**步骤**

1. 实现 `densityFactor`（分册 04 §2.3 的 5 档表）。
2. `resolveTextAtlasRes(boxes, maxTextureSize, opts)`：`opts` 缺省时 `viewDensity = 0.5`（→ `factor = 1`），保持旧行为。
3. 单元测试：对 `boxes` 的若干组合，断言 `resolveTextAtlasRes(b, m)` 与改造前实现的结果**完全相同**。

**验收**

- [ ] `node test-text-atlas.cjs` 通过
- [ ] 04-A1 回归断言通过
- [ ] `densityFactor` 在 `{0.25,0.5,1,2,4,8}` 上单调不减

**依赖**：无。**可并行**：P0-1、P0-2、P0-3。

---

## P0-5 主控裁决两项阻塞（A）

**目标**：在 P0 门禁前敲定两个会改变实现的分叉。

| 编号 | 待裁决 | 默认建议 | 影响面 |
| --- | --- | --- | --- |
| Q1 | 木制槽号 8 还是 9（与 COLORIZE 撞槽） | **9** | P0-1 的 `SLOT_OF`、分册 02 §4 表 |
| 04-Q1 | 显存上限放宽到 160 MB 启用 4096，还是最高锁 2048 | 放宽到 **160 MB** | 分册 04 §2/§5、总册 A2-4 |

**步骤**

1. A 阅读总册 §12 与分册 04 §8，给出裁决。
2. 回填到总册 §12 与对应分册。
3. 通知 V 与 P 更新骨架数值。

**验收**

- [ ] 总册 §12 表格的两项从「待确认」变为「已裁决 + 值」
- [ ] `roles.md` §4 的冲突记录行被更新

**依赖**：无（建议最先做，因为它阻塞 P0-1 的值）。

---

## 依赖与并行

```
P0-5（裁决）───► P0-1（V：材质契约）──┐
                                     │
P0-2（R：图集通道）───────────────────┼──► P0 门禁（A）
                                     │
P0-3（I：边界骨架）───────────────────┤
                                     │
P0-4（P：分辨率兼容）─────────────────┘
```

- P0-5 先于 P0-1（同一人 A→V 串行，约 0.1 天）。
- P0-1 / P0-2 / P0-3 / P0-4 **完全并行**（不同文件）。

---

## P0 退出标准（逐条可验）

- [ ] `node test-*.cjs` 全量：通过数 **≥ 67**，失败集合 ⊆ `{test-vectorize-image-http.cjs}`
- [ ] `node test-material-lut.cjs` → 147 条全过
- [ ] `node test-text-atlas-contract.cjs` → 槽位 0..15 全过，B 通道非 0
- [ ] `node test-materials.cjs` → 25 字段断言
- [ ] `node test-text-extent.cjs` → `clampToDragBounds` 新断言通过
- [ ] 占位符自查：`Select-String -Path "plan/2026-12-03_文本平面材质与移动边界方案/*.md" -Pattern 'T[B]D|TO[D]O|待[补]充|适当[加]校验|类似[任]务'` → **无输出**（方括号写法是为了让本行自身不被匹配）
- [ ] 总册 §12 两处待确认已裁决
- [ ] `实施状态.md` 已建立并回填 P0 五项

---

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-03 | 首版：P0 五张任务卡、并行图、退出标准 |
