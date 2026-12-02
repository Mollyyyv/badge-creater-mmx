# 文本阴影修复与布局下拉整合

- 版本：**v1.0**
- 日期：2026-12-03
- 前置：[`../2026-12-03_文本参数浮窗三期_内容迁入与拖动白底/`](../2026-12-03_文本参数浮窗三期_内容迁入与拖动白底/README.md)（三期已完成，86/86 测试通过）
- 状态：**待评审**

---

## 0. 一页结论

**现状本质一句话**：文本阴影有两个独立缺陷——① **滑块量程与数据单位不匹配**（滑块 max=2，数据默认 48px），用户一拖就把 48 压成 ≤2，阴影必然消失；② 阴影偏移 = `maxDist × cos(仰角)`，光接近顶光时偏移归零，阴影也消失。同时布局控件存在"下拉 5 项 + 按钮 5 个"的重复，而 6 个版式预设被放在另一个位置。

**目标一句话**：修好阴影（去仰角耦合 + 修正量程 + 删死控件），把 11 种布局统一到**一个下拉菜单**里，删掉重复的布局按钮。

**落地顺序与周期**：

| 阶段 | 内容 | 人日 | 可并行 |
| --- | --- | --- | --- |
| P0 | 契约冻结：阴影字段与量程、布局下拉语义 | 0.5 | — |
| P1 | 阴影修复（核心：去仰角耦合 + 量程对齐 + 删死控件） | 1.5 | ✅ 与 P2 并行 |
| P2 | 布局下拉 11 项整合 + 删除布局按钮 | 1.5 | ✅ 与 P1 并行 |
| P3 | 回归 + 文档同步 | 0.5 | — |
| **合计** | | **4.0 人日** | |

---

## 1. 目标 / 非目标 / 成功标准

### 1.1 目标

| 编号 | 目标 | 用户可见结果 |
| --- | --- | --- |
| **G1** | 阴影「最大长度」滑块量程与数据单位一致 | 默认 48 时滑块在中间偏右；能拖到 0~120 全范围，拖大阴影变长、拖小变短，**不再一动就消失** |
| **G2** | 阴影偏移不再乘 `cos(仰角)` | 无论光源仰角多少，调大「最大长度」都能看到阴影 |
| **G3** | 删除「软度」与「材质字也投影」两个死控件 | 侧栏不再出现这两个无效控件 |
| **G4** | 布局下拉包含 **11 项**（6 版式预设 + 5 布局） | 一个下拉里能选全部 11 种 |
| **G5** | 删除重复的布局按钮（`layout-chips` 5 个按钮） | 浮窗里不再出现那排布局按钮 |

### 1.2 非目标

- **不做** 新增第 7 个版式预设。
- **不做** 阴影模糊（软度）功能本身——该参数从未被片元读取，本期直接删除而非实现。
- **不做** 「材质字也投影」的功能实现——用户明确要求删除。
- **不做** 修改光照模型本身（仰角仍影响图案层浮雕/高光，只是不再影响文本阴影长度）。
- **不做** 布局下拉的搜索/分组折叠（11 项直接平铺）。

### 1.3 成功标准

| 编号 | 判据 | 量法 |
| --- | --- | --- |
| S1 | 「最大长度」滑块 `min=0 max=120 step=1`，数字框同 | 静态断言 |
| S2 | 默认值 48 落在滑块量程中位附近（48/120 = 40%） | 静态 + 目视 |
| S3 | `project()` 返回值 `distUv` 与仰角无关：同一 maxDist 下，仰角 0°/45°/90° 的 `distPx` **完全相等** | 纯函数单测（`test-text-shadow.cjs`） |
| S4 | 仰角 90°（正顶光）时 `distPx === maxDist`（而非 0） | 同上 |
| S5 | 全库无 `shadowBlur` / `shadowLight` / `text-shadow-blur` / `chk-text-shadow-light` 残留 | 静态 0 命中 |
| S6 | 布局下拉恰好 11 个 `<option>`，名称与清单完全一致 | 静态断言 |
| S7 | `layout-chips` 全库 0 残留 | 静态 0 命中 |
| S8 | 全量测试 ≥ 86 通过 | `node test-*.cjs` |

---

## 2. 总体架构

### 2.1 阴影数据流（修复后）

```
侧栏控件                  ui.js                    main.js                 shader
─────────                ──────                   ───────                 ──────
[启用]      ──────→ onParam('textShadowOn')  ──→ state.textShadow.on
[最大长度]  ──────→ onParam('textShadowLen') ──→ state.textShadow.maxDist  ─┐
[不透明度]  ──────→ onParam('textShadowAlpha')→ state.textShadow.alpha      ├─→ params()
[颜色]      ──────→ onParam('textShadowColor')→ state.textShadow.color      │   ↓
[偏移 X/Y]  ──────→ onParam('textShadowOffset')→ offsetX/Y                 ─┘  project()
                                                                              ↓
                                              syncTextPass() → uTextShadowMaxDist
                                                            → uTextShadowOffset
```

**关键变化**：`project()` 不再读光向仰角，输出 `distUv = maxDist / 2048`（常量），方向仍由光向方位角决定。

### 2.2 布局下拉（整合后）

```
[布局 ▾]  ──→ change 事件
              ├─ 值以 preset: 开头  → onAddTextLayerPreset(id)   （新建图层，6 个版式）
              └─ 值以 layout: 开头  → setP('layoutMode', kind)   （改当前框，5 种布局）
```

【决策】用**值前缀**区分两类语义，一个下拉承载 11 项。

### 2.3 关键设计决策

| 编号 | 决策 | 选择 | 理由 |
| --- | --- | --- | --- |
| D1 | 阴影长度与仰角的关系 | **完全解耦**：`distPx = maxDist` | 【决策】用户选定方案 1。实测：仰角 ≥75° 时 `cos(仰角) ≤ 0.26`，48px 变成 ≤12px，再加字形外像素本身无覆盖度 → 阴影必然消失。解耦后"调大就看得见"可预期 |
| D2 | 「最大长度」量程 | **0..120 px，step 1** | 【事实】`text-shadow-len` 滑块当前 `max=2`，而数据默认 48、硬上限 120。单位错配是"一拖就消失"的直接原因（一拖即被 clamp 到 ≤2） |
| D3 | 默认值 | 保持 **48** | 落在 0..120 的 40% 处，视觉上接近中位，且不改变现有工程观感 |
| D4 | 「软度」控件 | **删除** | 【事实】`shadowBlur` 全库 0 次读取，是死控件 |
| D5 | 「材质字也投影」 | **删除** | 【决策】用户要求；且 `shadowLight` 全库 0 次读取，本就是死控件 |
| D6 | 11 种布局的承载方式 | **单一下拉 + 值前缀** | 用户要求"以下拉菜单形式呈现（和现在一致）"。前缀避免新增第二个控件 |
| D7 | 6 个版式预设的语义 | 选中即**新建图层**（保持现状） | 预设的定位是"新建一套版式"，不是"改当前框布局"；改语义会影响已有工程。下拉里用 optgroup 分组表达差异 |
| D8 | 5 种布局的语义 | 改**当前框**的 `layoutMode` | 保持现状；与预设语义不同，因此必须分组 |

---

## 3. 数据契约

### 3.1 阴影模型

```ts
interface TextShadowState {
  on: boolean;          // 启用
  maxDist: number;      // 阴影偏移距离 px@2048；范围 0..120，默认 48
  alpha: number;        // 不透明度；0..0.8，默认 0.55
  color: [number, number, number];  // 0..1 三元组
  offsetX: number;      // 附加偏移 ×距离；-1..1
  offsetY: number;      // 同上
}

// project() 新签名（光向只用于方向，不再影响距离）
project(lightDir: number[], maxDistPx: number): { dirUv: [number, number] };
//   dirUv = -normalize(lightDir.xy)；正顶光（|xy|≈0）时回退 (0,-1)
//
// 【契约变更】不再返回 distUv —— 距离改由调用方直接算 maxDistPx / 2048
```

### 3.2 布局下拉

```html
<select id="sel-text-layout">
  <optgroup label="版式预设（新建图层）">
    <option value="preset:preset-v2-title-arch">主标题弧排</option>
    <option value="preset:preset-v2-sub-straight">副标题直排</option>
    <option value="preset:preset-v2-ring-brand">环字品牌名</option>
    <option value="preset:preset-v2-year-diagonal">年份斜排</option>
    <option value="preset:preset-v2-outline-emphasis">描边强调</option>
    <option value="preset:preset-v2-min-flat">极简平涂</option>
  </optgroup>
  <optgroup label="布局（修改当前框）">
    <option value="layout:straight">直排</option>
    <option value="layout:archUp">上弧线</option>
    <option value="layout:archDown">下弧线</option>
    <option value="layout:ring">整圈环字</option>
    <option value="layout:diagonal">斜排</option>
  </optgroup>
</select>
```

### 3.3 约束表

| 字段 | 约束 | 校验失败处理 |
| --- | --- | --- |
| `maxDist` | 0..120，整数 | clamp（`applyParam` 已有） |
| `sharp`/`blur` | **不存在**（删除） | — |
| `layoutMode` | 枚举 5 种 | 未知值回退 `straight` |
| 下拉值格式 | 必须含 `:` 前缀 | 无前缀 → 忽略并 toast 提示 |

### 3.4 迁移表

| 旧 | 新 | 规则 |
| --- | --- | --- |
| `state.textShadow.maxLenRatio`（旧字段） | `maxDist = ratio × 80` | 已有兼容（`params()` 内） |
| `state.textShadow.len`（更旧） | `maxDist = len` | 已有兼容 |
| `sel-text-layout` 值为 `straight` 等裸值 | `layout:straight` | 旧快照无此字段，仅下拉 DOM 变更，无需迁移 |
| `text-shadow-blur` / `chk-text-shadow-light` | **删除** | 快照中若有对应字段，读取时忽略 |

### 3.5 唯一真源与唯一入口

- **阴影参数真源**：`state.textShadow`（全局一套，所有文字共用）。
- **唯一写入口**：`handlers.onParam('textShadow*', value)` → `main.applyParam`。
- **阴影距离真源**：`NS.textShadow.project()` + `maxDistPx / 2048`（片元同式）。

---

## 4. 关键管线

### 4.1 阴影渲染管线（修复后）

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 取参数 | `params(state.textShadow)` → `{on, maxDistPx, alpha, color, offsetUv}` | 缺字段用默认 |
| 2 | 求方向 | `project(lightDir)` → `dirUv`（只算方向） | 正顶光回退 (0,-1) |
| 3 | 求距离 | `distUv = maxDistPx / 2048` | **与仰角无关** |
| 4 | 下发 | `uTextShadowMaxDist / Offset / Alpha / Color / On` | — |
| 5 | 片元采样 | `texture2D(uTextTex, uv - dir*distUv + o).g` | `on=0` 直接返回 0 |

### 4.2 布局下拉管线

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 用户选择 | `change` 事件读 `e.target.value` | — |
| 2 | 解析前缀 | `startsWith('preset:')` / `startsWith('layout:')` | 都不是 → 忽略 + toast |
| 3 | 分流 | 预设 → 新建图层；布局 → 改当前框 | 新建失败（层数上限）→ 既有 toast |
| 4 | 回填 | 布局变更后 `updateTextPanel()` 回显 `layout:<kind>` | — |

---

## 5. 逐项落地

### 5.1 需求 1：阴影参数无效（一调整就不显示）

**根因（两处，均已实测）**：

| 编号 | 根因 | 位置 | 证据（实测） |
| --- | --- | --- | --- |
| **R1（主因）** | **阴影距离乘 cos(仰角)**：`distPx = maxDist × cos(仰角)` | `js/text-shadow.js#project` | 48px 在仰角 60°/75°/89°/90° 下分别衰减为 **24 / 12.4 / 0.84 / 0 px**。偏移 ≈0 时采样点落回字形外空像素（覆盖度 0）→ **阴影完全消失**。这是"一调整就不显示"的主因 |
| **R2（次因）** | **滑块量程与数据单位错配**：滑块 `min=0 max=2 step=0.01`，数据 `maxDist` 默认 48、上限 120 | `index.html` `#text-shadow-len` | 拖动时被 clamp 到 0..2。实测 2px 偏移**仍可见**（只是很短），所以它不会让阴影完全消失，但会让"调大"这一最基本的操作**完全失效**——用户拖到最右也只有 2px |

> 【事实修正】规划初期我判断 R2 是"一拖就消失"的直接原因；实测后修正为：R2 让"调大"无效（2px 仍可见），R1 才是阴影真正消失的原因。两条都要修。

**改动**：
1. `index.html`：`#text-shadow-len` 与 `#text-shadow-len-num` 改为 `min=0 max=120 step=1 value=48`。
2. `js/text-shadow.js#project`：**去掉 `hl` 因子**，`distPx = maxDist`；返回值简化为 `{dirUv}`（距离由调用方算）。
3. `js/main.js#syncTextPass`：`u.uTextShadowMaxDist` 直接用 `sp.maxDistPx`（不受仰角影响）。
4. `index.html` 片元 `shadowMask`：`distUv = uTextShadowMaxDist / 2048.0`（去掉 `* hl`）。
5. 删除 `#text-shadow-blur` / `#text-shadow-blur-num` 及其 `<div class="ctrl-row">`。
6. 删除 `#chk-text-shadow-light` 及其 `label`。
7. `js/ui.js#updateTextShadowRow`：删除对 blur 的回显（本就没有）。

**验收**：S1、S2、S3、S4、S5。

**修复效果对照（实测数据）**：

| 场景 | 修复前偏移 | 修复后偏移 | 结果 |
| --- | --- | --- | --- |
| 仰角 0°，maxDist 48 | 48.00px | 48.00px | 不变 |
| 仰角 60°，maxDist 48 | 24.00px | **48.00px** | 更明显 |
| 仰角 75°，maxDist 48 | 12.42px | **48.00px** | 更明显 |
| 仰角 89°，maxDist 48 | 0.84px | **48.00px** | 从"看不见"到"可见" |
| 仰角 90°（正顶光），maxDist 48 | **0.00px** | **48.00px** | 从"完全消失"到"正常" |
| 任意仰角，滑块误设为 2 | 2.00px | 2.00px | 修复量程后可拖到 120 |

### 5.2 需求 2：删除「材质字也投影（轻投影）」

**根因**：【事实】`shadowLight` 在全库 **0 次读取**，从未影响渲染。

**改动**：
1. `index.html` 删除该 `label`。
2. 全库确认无 `shadowLight` 引用（当前已是 0，删除后仍需静态锁）。

**验收**：S5。

### 5.3 需求 3：布局下拉整合 11 项

**根因**：
- 【事实】`#sel-text-layout` 只有 5 项（`straight/archUp/archDown/ring/diagonal`）。
- 【事实】6 个版式预设另有按钮渲染在 `#text-presets`（`js/ui.js:739-749`），走 `onAddTextLayerPreset` **新建图层**。
- 【事实】`#layout-chips` 的 5 个按钮与下拉 5 项**完全重复**。

**改动**：
1. `index.html`：`#sel-text-layout` 改为 11 项、两个 `<optgroup>`（版式预设 / 布局）。
2. `js/ui.js` 的 `sel-text-layout` change 监听改为前缀分流：
   ```js
   $('sel-text-layout').addEventListener('change', e => {
     const v = String(e.target.value || '');
     if (v.startsWith('preset:')) {
       handlers.onAddTextLayerPreset(v.slice(7));
     } else if (v.startsWith('layout:')) {
       setP('layoutMode', v.slice(7));
     }
     /* 预设是新建图层，不是改当前框：选完把下拉复位到当前框的布局 */
     updateLayoutSelectToCurrentBox();
   });
   ```
3. `js/ui.js#updateTextPanel`：`setVal('sel-text-layout', kind)` 改为 `setVal('sel-text-layout', 'layout:' + kind)`。
4. 删除 `#layout-chips` 整块 HTML 与 `layoutChips` 的监听、以及 `querySelectorAll('#layout-chips [data-kind]')` 回显。
5. **删除** `#text-presets` 的 6 个预设按钮（用户确认：下拉已含全部 11 项，按钮重复）。
   同时删除 `js/ui.js:739-756` 的预设按钮渲染循环，以及 `index.html:925` 的 `#text-presets` 容器。

**验收**：S6、S7。

### 5.4 需求 4：删除调整布局的按钮

即 5.3 第 4 步。

**验收**：S7。

---

## 6. 测试矩阵

| 类型 | 覆盖 | 工具/命令 | 通过标准 | 频率 |
| --- | --- | --- | --- | --- |
| 单元·阴影公式 | `project()` 输出与仰角无关 | `test-text-shadow.cjs`（改） | 仰角 0/45/90° 的 distPx 全等，且等于 maxDist | 每次提交 |
| 单元·量程 | 滑块 min/max 与数据范围一致 | `test-text-shadow.cjs`（新增） | 120 = 数据上限 | 每次提交 |
| 静态·死控件 | blur / shadowLight 0 残留 | `test-text-shadow.cjs`（新增） | 0 命中 | 每次提交 |
| 静态·下拉 | 11 个 option、名称与清单一致 | `test-text-layout-select.cjs`（新） | 11/11 | 每次提交 |
| 静态·按钮删除 | `layout-chips` 0 残留 | 同上 | 0 命中 | 每次提交 |
| 行为·分流 | `preset:` 新建 / `layout:` 改框 | 同上（假 DOM） | 各 1 次调用且参数正确 | 每次提交 |
| 全量 | 全部 | `node test-*.cjs` | ≥86 通过 | 每次提交 |

---

## 7. 性能预算

| 指标 | 基线 | P50 | P95 | 测量点 |
| --- | --- | --- | --- | --- |
| 拖阴影滑块到画面更新 | 未测 | ≤ 8 ms | ≤ 24 ms | `applyParam` 前后计时 |
| `syncTextPass` 单次 | ≤ 4 ms | ≤ 4 ms | ≤ 8 ms | 函数计时 |

**判定**：拖滑块时目视卡顿（掉帧 >1）判失败。

---

## 8. 风险登记册

| 编号 | 风险 | 概率 | 影响 | 分数 | 触发信号 | 缓解 | 兜底 | Owner |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| R1 | 去掉仰角耦合后，顶光下阴影"突然出现"观感突兀 | 中 | 低 | 2 | 目视顶光时阴影过大 | 保留 `offsetX/Y` 微调 + `alpha` 控制强度 | 用户可把最大长度调小 | I |
| R2 | 下拉 11 项过长，在窄浮窗里展开被截断 | 中 | 中 | 4 | 展开后项被裁 | `optgroup` 分组 + 原生 select 滚动 | 缩短名称 | I |
| R3 | 预设项误选（用户只想改布局却点了预设，多出一个图层） | 中 | 高 | 6 | 用户反馈"莫名多了一层" | `optgroup` 明确分组文案「版式预设（新建图层）」 | 选中后 undo 可撤销 | I |
| R4 | 旧工程快照含 `textShadow.blur` 字段导致读取异常 | 低 | 低 | 1 | 控制台报错 | `params()` 只读白名单字段，未知字段忽略 | — | R |
| R5 | 删除 `layout-chips` 后 `updateTextPanel` 残留引用抛错 | 中 | 中 | 4 | TypeError | 同步删双向引用 + 静态 0 残留锁 | — | R |

高风险（≥6）：**R3** 必须阶段门复核。

---

## 9. DoD 与阶段门

### 9.1 通用 DoD

- [ ] 每条改动有测试，能证明"改前红、改后绿"
- [ ] 删除控件时 HTML + JS 监听 + JS 回显三处同清
- [ ] 全库 0 残留：`shadowBlur` / `shadowLight` / `layout-chips` / `text-shadow-blur`
- [ ] 文档同步：README 阴影与布局小节、`实施状态.md`
- [ ] 全量测试 ≥86 通过

### 9.2 阶段门

| 阶段 | 必须通过 | 阻断条件 | 签字人 |
| --- | --- | --- | --- |
| P0 → P1 | 契约 §3 冻结；86 测试仍全绿 | 测试下降 | 主控 |
| P1 → P2 | S1–S5 全过 | 阴影任一场景仍不可见 | R + Q |
| P2 → P3 | S6/S7 全过 + R3 已缓解 | 下拉错位触发新建 | I + Q |
| P3 完成 | S8 全过 + 真机目视 | 有残留 | Q |

---

## 10. 演示脚本（8 分钟）

| 时间 | 动作 | 预期 | 失败兜底 |
| --- | --- | --- | --- |
| 0:00 | 选中文本框，看侧栏阴影区 | 「最大长度」滑块在 40% 位置，显示 48 | 位置在最左 → 量程未改 |
| 0:40 | 拖动「最大长度」到 100 | 阴影明显变长；不再消失 | 消失 → P1 未完成 |
| 1:30 | 拖到 10 | 阴影变短但仍可见 | — |
| 2:10 | 把光源拖到正上方（顶光） | 阴影仍可见（长度不变） | 消失 → 仰角耦合未去 |
| 3:00 | 调「不透明度」到 0.2 | 阴影变淡 | — |
| 3:40 | 检查侧栏 | 无「软度」、无「材质字也投影」 | 残留 → S5 失败 |
| 4:30 | 打开布局下拉 | 两组共 11 项 | 少于 11 → S6 失败 |
| 5:30 | 选「上弧线」 | 当前框布局改变，图层数不变 | 多出图层 → 分流错误 |
| 6:30 | 选「描边强调」 | 新建一个图层 | 无变化 → 分流错误 |
| 7:30 | 检查浮窗 | 无那排布局按钮 | 残留 → S7 失败 |

---

## 11. 交付物清单

| 交付物 | 计划路径 | Owner | 验收 |
| --- | --- | --- | --- |
| 阴影量程修正 | `index.html`（改） | I | S1/S2 |
| 去仰角耦合 | `js/text-shadow.js` + 片元 `shadowMask`（改） | R | S3/S4 |
| 死控件删除 | `index.html` / `js/ui.js`（改） | I | S5 |
| 布局下拉 11 项 | `index.html`（改） | I | S6 |
| 下拉分流逻辑 | `js/ui.js`（改） | R | 行为测试 |
| 布局按钮删除 | `index.html` / `js/ui.js`（改） | R | S7 |
| 测试 | `test-text-shadow.cjs`（改）、`test-text-layout-select.cjs`（新） | Q | 全绿 |
| 文档 | `README.md` / `实施状态.md` | 主控 | 一致性测试通过 |

---

## 12. 待确认项

| 编号 | 项 | 默认（未确认按此执行） | 影响 |
| --- | --- | --- | --- |
| **Q1** | 「最大长度」单位在界面上是否显示 px | **不显示**（保持纯数字） | §5.1 |
| **Q2** | 下拉里 6 个预设是否需要保留原来的按钮入口 | **不保留**（用户已确认：删掉预设按钮，只留下拉） | §5.3 |
| **Q3** | 顶光时阴影方向取哪个 | **(0, -1)**（向下，与现状一致） | §3.1 |
| **Q4** | 「不透明度」滑块量程是否也要调 | **保持 0..0.8**（与数据一致，无 bug） | §5.1 |
| **Q5** | 是否给阴影加「偏移 X/Y」回中按钮 | **不做** | — |

---

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-03 | 初版：阴影量程修复、去仰角耦合、删死控件、11 项布局下拉、删重复按钮 |
