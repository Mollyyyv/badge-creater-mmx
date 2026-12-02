# 多角色分工与接口契约

> 目的：让本方案变成多个可并行、可评审、可交接的角色产物。**接口先冻结，实现各自独立。**
> 适用：`2026-12-03_文本平面材质与移动边界方案`

---

## 1. 角色与交付物

| 角色 | 代号 | 负责 | 交付物 | **不负责** |
| --- | --- | --- | --- | --- |
| 主控/架构 | **A** | 总册、契约冻结、阶段门签字、跨域冲突裁决 | `00-master.md`、评审记录 | 不写实现代码 |
| 着色器/渲染 | **R** | 片元 `flatShade`、图集通道、LUT 扩行、槽位解码 | `index.html` 片元、`js/text-bake.js`、`js/regionize.js` | 不改材质数值（V 的领域）、不改 UI |
| 材质/视觉 | **V** | 八材质 `flat*` 数值、材质面板、观感把关 | `js/materials.js`、`js/ui.js` 材质区、分册 02 | 不改着色算法（R 的领域） |
| 交互 | **I** | 边界纯函数、五处接入、组拖拽、缩放 | `js/text-extent.js`、`js/main.js` 交互段、`js/selection-overlay.js` | 不改图集分辨率、不改材质 |
| 性能 | **P** | 图集分辨率公式、防抖、显存预算、导出对齐 | `js/text-atlas.js`、`js/text-bake.js#boxSize`、`js/exporter.js` | 不改边界与材质 |
| QA | **Q** | 测试矩阵、像素回归脚本、回归证据 | `test-*.cjs` 扩展、`scripts/*.mjs`、`实施状态.md` | 不改产品代码 |

> **注意**：`js/main.js`、`js/text-bake.js`、`index.html` 是**多角色交叉文件**，必须按 §2.4 的「文件占用时间窗」错峰编辑。

---

## 2. 接口契约（先冻结，再并行）

### 2.1 R → V（材质数据消费）

```js
/** R 提供：片元消费的平面字段（只读，由 V 在 materials.js 中定义） */
// flatStops: FlatStop[]   // 2..8 个，至少 5 个才用满 4 段
// flatSheen: number       // 0..1
// flatAniso: number       // 0..1
// flatEdgePx: number      // 8..64
// flatGrain: number       // 0..1
```

**冻结签名**：`vec3 flatShade(Mat mt, float u01, float e01, float cov)`
- R 保证：字段缺失或全 0 时退化为单色，不抛错。
- V 保证：字段值域由 `RANGE` 约束，经 `sanitize` 后合法。

### 2.2 V → Q（槽位表）

```js
/** V 提供：位于 js/materials.js */
NS.materials.KEYS;        // ['copper','silver','gold','platinum','diamond','hologram','wood']
NS.materials.SLOT_OF;     // { copper:1, silver:2, gold:3, platinum:4, diamond:5, hologram:6, wood:9 }
NS.materials.TOTAL_SLOTS; // 16（可用槽上限，见分册 01 §2.1）
```

**冻结约束**：`SLOT_OF[k] === KEYS.indexOf(k) + 1` 对前 6 项恒成立；`wood` 的槽号由 §4 冲突解决裁决。

### 2.3 P → Q（分辨率函数）

```js
/** P 提供：位于 js/text-atlas.js */
NS.textAtlas.resolveTextAtlasRes(boxes, maxTextureSize, opts);
// opts: { viewDensity?: number = 0.5, dpr?: number = 1 }
// 返回：2 的幂，1024..min(4096, maxTextureSize)
// 硬约束：opts 缺省时与改造前逐输入相同（04-A1）
```

### 2.4 I → Q（边界函数）

```js
/** I 提供：位于 js/text-extent.js */
NS.textExtent.DRAG_LIMIT_PX2048;  // 2048
NS.textExtent.DRAG_LIMIT_UV;      // 1.0
NS.textExtent.clampToDragBounds(rect, rotation, limitUv); // 原地修改并返回 rect
```

### 2.5 文件占用时间窗（防同一文件并发编辑）

| 文件 | P0 | P1 | P2 | P3 | P4 |
| --- | --- | --- | --- | --- | --- |
| `js/materials.js` | V | — | V | — | — |
| `index.html`（片元） | — | **R** | — | — | — |
| `js/text-bake.js` | R（通道） | **R**（高度删除） | — | **P**（boxSize） | — |
| `js/regionize.js` | — | **R** | V（校验） | — | — |
| `js/shader.js` | — | R | — | — | — |
| `js/ui.js` | — | — | **V** | — | — |
| `js/text-atlas.js` | — | — | — | **P** | — |
| `js/text-extent.js` | — | — | — | **I** | — |
| `js/main.js` | — | — | — | **P + I 分区**（见下） | — |
| `js/exporter.js` | — | — | — | **P** | — |
| 测试文件 | Q | Q | Q | Q | Q |

> **`js/main.js` 的 P 与 I 分区**（避免冲突）：
> - I 负责：`:1766-1767`、`:2018-2019`、`:2092-2093`、`:2129-2130`、`:2142-2143`、`:2402-2403`
> - P 负责：`:698-723`（`atlasMaxTextureSize` / `currentAtlasRes` / `ensureAtlasRes`）
> - 两者**不得**编辑对方的行区间；`clampGroupToDragBounds` 由 I 新增在 `js/text-extent.js`，`main.js` 只调用。

---

## 3. 评审门

| 门 | 时点 | 通过条件 | 责任人 |
| --- | --- | --- | --- |
| **G0 契约冻结** | P0 结束 | §2 五个签名全部落进代码骨架并导出；`test-*.cjs` 仍 67 通过 | A + 全体 |
| **G1 平面材质** | P1 结束 | 总册 A1-1..A1-4 全绿；文本 Pass 无高度差分 | A + V + Q |
| **G2 配色** | P2 结束 | A3-1..A3-4 全绿；21 组合 ΔE00 ≥ 4 | A + V + Q |
| **G3 边界与清晰度** | P3 结束 | A2-*、A4-* 全绿 | A + P + I + Q |
| **G4 发布** | P4 结束 | T-9 ≥ 67、演示脚本全绿 | A |

---

## 4. 冲突解决

| 冲突类型 | 裁决规则 | 记录 |
| --- | --- | --- |
| **数据契约冲突**（字段名/类型/槽号） | **以总册 §3 为准**；分册只能补充 | 写进 `实施状态.md` 的「契约变更」行 |
| **视觉 vs 性能冲突**（平面配色不够好 vs 采样预算） | **先保性能底线**（总册 §7 P95 预算），视觉方案在预算内调整 | 1 页 ADR |
| **实现分歧**（两种做法都可行） | 写 1 页 ADR：背景 / 选项 / 决定 / 代价 | ADR 放本目录 `adr/` |
| **木制槽号冲突**（Q1：与 COLORIZE 槽 8 撞） | **A 裁决**，R 执行；未裁决前 P0 阻塞 | 见总册 §12 Q1 |
| **128 MB vs 4096 档**（04-Q1） | **P 提案 + A 裁决** | 见分册 04 §8 |

---

## 5. 交接清单

### R（着色器/渲染）交付前自检

- [ ] `flatShade` 已导出且主 Pass / 预览 Pass 共用
- [ ] `textHeightAt` / `boxHeightAt` 全仓调用数为 0
- [ ] `textSlotAt` 能解出 0..15
- [ ] 一次 `vec4` 取齐覆盖度/距离/槽位
- [ ] LUT 第 2 行写入与 `256×4` 尺寸同步
- [ ] 交付说明里附 `grep` 证据

### V（材质/视觉）交付前自检

- [ ] 7 个预设的 5 个 `flat*` 字段齐全
- [ ] `SLOT_OF` 与 `KEYS` 一致
- [ ] 4 处材质下拉改用 `SLOT_OF`
- [ ] 参考图对照截图（4 张）附在交付说明

### I（交互）交付前自检

- [ ] `clampToDragBounds` 有单元测试（03-A1..A5）
- [ ] `main.js` 中 `clampToCanvas(` 调用数 0
- [ ] 组拖拽统一平移
- [ ] `DRAG_LIMIT_PX2048` 单一真源

### P（性能）交付前自检

- [ ] 缺省调用回归（04-A1）
- [ ] 防抖与拖拽冻结
- [ ] 导出对齐
- [ ] 显存降级链

### Q（QA）交付前自检

- [ ] T-1..T-10 全部有命令与输出
- [ ] 反向验证：每个关键修复都验证过「改回错误状态测试会 FAIL」
- [ ] `实施状态.md` 逐项回填证据

---

## 6. 并行与依赖

```
            ┌──────────── P0 契约冻结（A）────────────┐
            │  materials.js 字段骨架（V）             │
            │  text-extent 函数骨架（I）              │
            │  text-atlas 函数骨架（P）               │
            └───────┬──────────┬──────────┬───────────┘
                    │          │          │
        ┌───────────▼──┐  ┌────▼─────┐  ┌─▼──────────┐
        │ P1 R：管线    │  │ P2 V：配色│  │ P3 I：边界  │
        │ (index.html) │  │ (materials)│  │ (extent)   │
        └───────┬──────┘  └────┬─────┘  └─┬──────────┘
                │              │          │
                │   ┌──────────▼──────────▼───────────┐
                │   │ P3 P：分辨率（text-atlas/export）│
                │   └──────────┬──────────────────────┘
                ▼              ▼
        ┌───────────────────────────────┐
        │ P4 回归（Q）：T-1..T-10 + 演示 │
        └───────────────────────────────┘
```

**可并行关系**：
- P1（R）与 P2（V）**可并行**：契约 §2.1 已冻结 `flatShade` 签名与字段名。
- P2（V）与 P3-I（I）**可并行**：不共享文件。
- P3-P（P）**依赖 P1**：`boxSize` 改动与图集通道改动同在 `text-bake.js`（时间窗 §2.5）。
- P4 **依赖全部**。

---

## 7. 每日同步（15 分钟，只对接口与阻塞）

| 议程 | 时长 | 输出 |
| --- | --- | --- |
| 接口是否有变 | 5 min | 有变 → 改总册并全员通知 |
| 各自的阻塞 | 5 min | 阻塞项 + 谁接手 |
| 阶段门进度 | 5 min | 距下一门还差哪几条 |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-03 | 首版：6 角色、4 组接口契约、文件占用时间窗、5 道评审门 |
