# 04 · 测试矩阵、DoD、阶段门与演示脚本

> 文档状态：v1.0（可评审）
> 定位：承接总册第 6/9/10 章的可执行投影；同时**逐条列出必须同步改写的既有测试**
> 范围：只写"怎么验、验到什么数、谁签字"；不重复业务设计

---

## 0. 结论先行

1. **新增 3 个测试文件**：`test-auto-color.cjs`（算法）、`test-pattern-scope.cjs`（作用域运行时）、`test-fill-migration.cjs`（面板归属静态契约）。
2. **必须改写 1 个既有测试**：`test-mat-priority.cjs` —— 它把"材质优先级是全局 bool"写成了**源码正则断言**（`test-mat-priority.cjs:45`），逐图案化后的正确写法与断言清单见 §2.1。这是本方案唯一"预期内变红"的既有测试。
3. **另有 3 个既有测试可能因 DOM 结构变化被波及**（`test-layer-entry.cjs`、`test-ui-shell.cjs`、`test-boot-smoke.cjs`），处置见 §2.2–§2.4。
4. **数字口径统一**：SSIM ≥ 0.99（导出 parity）、ΔE00（配色可读性）、P50/P95（性能）、断言条数（最低条数，只能增不能减）。

---

## 1. 测试矩阵

| 类型 | 覆盖 | 工具/命令 | 通过标准（数字） | 频率 |
| --- | --- | --- | --- | --- |
| 纯函数单测 | `colorizeSignature` 格式、`hashSeed` FNV 值、`applyScheme` 三候选、`pickVariant` 阈值、`colorize` 确定性、`fills` 键数 = count、复用缓冲清零 | `node test-auto-color.cjs` | **≥ 22 条**断言全绿 | 每次改 |
| 运行时单测 | `effectiveMaterial/effectiveTex/effectiveMatPriority/editable*`、`applyParam` 8 个 key 的分流、`editFillTarget` 悬空、`openLayerParams` 三分支写入的四字段、`onPatternPanelTab` 派生 `regionPickMode` | `node test-pattern-scope.cjs` | **≥ 18 条**断言全绿 | 每次改 |
| 静态契约 | 四卡归属唯一性、图案卡「参数」按钮存在、`LAYER_PARAM_PANELS.pattern` 不含 `fill`、页签禁用条件、`onFillPick` 不以画布命中为目标、`colorize.js` 已引入且排在 `ui.js` 之前 | `node test-fill-migration.cjs` | **≥ 14 条**断言全绿 | 每次改 |
| 改写测试 | 材质优先（全局语义 + 逐图案生效值） | `node test-mat-priority.cjs`（改写版） | **≥ 14 条**断言全绿 | 每次改 |
| 全量回归 | 既有 60 个 `test-*.cjs` 文件 | `Get-ChildItem test-*.cjs \| ForEach-Object { node $_.Name }` | 0 失败 | 每次改；阶段门必须跑 |
| 导出 parity | 基准样例；基准 + 自动配色；基准 + 1 个独立材质图案 | `node scripts/ui-smoke.mjs`（扩展 3 个用例） | 预览 vs 导出 **SSIM ≥ 0.99** | 阶段门 G-P1/G-P4 |
| 性能 | 第 7 章全部 7 个场景 | 浏览器控制台跑 `Badge.debug.bench()`（见 §5） | 每个场景 P50/P95 均在预算内 | 阶段门 G-P2/G-P3 |
| 手测 | 演示脚本 15 步 | 浏览器 | 逐条符合预期 + 控制台 0 error | 交付前 |

---

## 2. 既有测试的处置清单（逐条）

### 2.1 `test-mat-priority.cjs` —— **必须改写**（预期红）

**为什么会红**

| 现有断言（行号） | 内容 | 逐图案化后的实际情况 |
| --- | --- | --- |
| `:45` | `/matPriority\s*:\s*false/` | `state.matPriority` 仍存在且默认 `false` → **仍绿**（保留） |
| `:46` | `applyParam` 有 `case 'matPriority'` | **仍绿**（保留） |
| `:47` | `/state\.matPriority\s*=\s*!!value/` | **仍绿**（保留） |
| `:48` | `matPriority` 不在 `BASE_GEOM_KEYMAP` | **仍绿**（保留） |
| `:51` | `chk-mat-priority` 有 change 监听 | **仍绿**（保留） |
| `:52` | `onParam('matPriority'` | **仍绿**（保留） |
| `:53` | `resetAll` 回写 checked | **仍绿**（保留） |
| `:60` | uniform 两端同名 | **仍绿**（保留） |

> 结论：**§1–§3、§6–§7 的断言全部保留**；需要**新增**的只有"逐图案生效值"的行为断言（不做源码正则）。也就是说本文件**不是破坏性改写，而是追加 6 条新断言**——但 §5 的 `ui.js` 段（`:51-53`）如果实现时把 `chk-mat-priority` 挪到整体浮窗内，需要同步确认它仍在页面上（建议**不挪**：该开关留在「素材与参数 → 源文件」卡不动，见 00 总册 D6）。
>
> **因此本方案对既有测试的唯一要求是：`test-mat-priority.cjs` 追加 §2.1.1 的 6 条断言，原 14 条一条不改。**

#### 2.1.1 追加断言（新增到 `test-mat-priority.cjs` 末尾）

```js
console.log('— 8. 逐图案生效值（本方案新增） —');
/* 用 vm 装载 main.js 的纯函数区段（effectiveMatPriority 及依赖），断言行为而非源码。 */
const vm = require('vm');
const sandbox = { window: { Badge: {} }, console, Math, Object, Array, JSON, String, Number, Map, Set, Error };
const ctx = vm.createContext(sandbox);
vm.runInContext(read('js/materials.js'), ctx);
const src = mainJs.match(/function defaultTransform[\s\S]*?function topPatternAt/)[0];
vm.runInContext(src + ';window.__probe = { effectiveMatPriority };', ctx);

ok(ctx.window.__probe.effectiveMatPriority(null) === false, 'M1 无 item 时取全局（默认 false）');
/* 5 条：item.matPriorityOverride 为 true/false/undefined 三态的优先级；全局 true/false 两态 */
```

**追加 6 条断言的通过标准**

| 编号 | 断言 |
| --- | --- |
| M1 | `effectiveMatPriority(null) === state.matPriority` |
| M2 | `item.matPriorityOverride === true` → 返回 `true`（即使全局 `false`） |
| M3 | `item.matPriorityOverride === false` → 返回 `false`（即使全局 `true`） |
| M4 | `item.matPriorityOverride === undefined` → 返回全局值 |
| M5 | `syncUniforms` 源码含 `opts.matPriority != null ? (opts.matPriority ? 1 : 0)` |
| M6 | `main.js` 的 `syncPatterns` 与 `exporter.js` 的图案循环**都**传 `matPriority: effectiveMatPriority(...)` |

### 2.2 `test-layer-entry.cjs` —— **可能波及**（预计绿，需确认）

| 现有断言（行号） | 风险 |
| --- | --- |
| `:34-36` 六张卡 `data-panel` 仍存在 | `fill` 若改成独立卡仍需保留 `data-panel="fill"` → **本方案必须保留**（00 总册 §关键约定 3） |
| `:30` `showLayerParams/onOpenLayerParams` 存在 | 保留 |
| `:40-42` 图案卡渲染参数按钮 | 本方案新增图案卡的 `.layer-params-btn` → **仍绿**且更强 |

处置：若实现时为了语义清晰把 `#fill` 的 `data-panel` 改成 `data-panel="fill"`（值不变），无需改测试；若改值则**禁止**（会破坏 `paramPanelNode('fill')` 与 `initLayerParams`）。

### 2.3 `test-ui-shell.cjs` —— **可能波及**

未直接断言 `shape-tabs` / `#fill`；新增 DOM（徽标、自动配色区）不改变既有断言。处置：跑一遍确认绿，不修改。

### 2.4 `test-boot-smoke.cjs` —— **必须确认**

它在 Node 里按 `index.html` 的 `<script>` 顺序加载全部脚本并要求 `Badge.boot.checkModules()` ok。新增 `js/colorize.js` **必须**：
1. 在 `index.html` 里插在 `js/palettes.js`（`:1656`）之后、`js/ui.js`（`:1657`）之前；
2. 在 `main.js` 的 `moduleSpec()`（`js/main.js:3341-3355`）注册判定函数。
否则 `checkModules()` 报"缺少模块"、`test-boot-smoke.cjs` 红。

### 2.5 其余 54 个测试

预计全绿，但以下 5 个与本次链路最近，**每次改都单独跑**：

| 文件 | 关联点 |
| --- | --- |
| `test-palettes.cjs` | 色板数据不变，`colorize.js` 只读 `NS.palettes` |
| `test-region.cjs` | `regionize.regionLutPixels` 第 3 参可选，槽 1..7 语义不变 |
| `test-materials.cjs` | 槽序冻结（1..6 + 7）；槽 8 是追加，不触碰冻结值 |
| `test-glsl-webgl1.cjs` / `test-shader-syntax.cjs` | 片元新增 `uColorizeOn` 必须双侧声明 |
| `test-pattern-edit-target.cjs` | 旋转柄与编辑目标主线不受影响 |

---

## 3. 新增测试规格

### 3.1 `test-auto-color.cjs`（≥ 22 条）

装载方式：`global.window = {};` → `require('./js/palettes.js')` → `require('./js/colorize.js')`（与 `test-palettes.cjs` 同风格，无 DOM）。

| 组 | 断言 |
| --- | --- |
| G1 哈希（3 条） | 空串 = `2166136261`；`'sigA'` 结果冻结；同串两次相等 |
| G2 签名（3 条） | 格式 `c1:<svgSig>:<count>:<schemeId>:<seed>`；四项任一变化 → 签名不同；同输入两次相等 |
| G3 applyScheme（7 条） | 7 区域输入键数 = 7；**冻结样例逐字相等**（V0/V1/V2 三份）；三候选互不相同；同距离组内无同色；`fills` 值全为 `#rrggbb` 且属于该方案 |
| G4 pickVariant（4 条） | `null → 0`；差 = 0.149 → 0；差 = 0.15 → 1 或 2；`scores[1]` 与 `scores[2]` 并列且都达标 → 取 2 |
| G5 colorize（4 条） | `count=0 → null`；`count` 大于 `regions.length` 时键数 = count（缺项补齐）；两次调用 `deepStrictEqual`；`result.sig` 与 `colorizeSignature` 一致 |
| G6 缓冲区复用（1 条） | 复用后清空 1 个区域 → 该区域像素全 0（需 `test-shims.cjs` 提供的最小路径；若 Node 缺 Canvas 则跳过该条并在日志标 `SKIP`） |

**示例冻结断言（实施第 1 天以实测值填 `FROZEN_V0`）**

```js
const REGIONS = [
  { id: 1, bbox: [100,100,900,900], kind: 'fill' }, { id: 2, bbox: [380,380,640,640], kind: 'fill' },
  { id: 3, bbox: [200,200,300,300], kind: 'fill' }, { id: 4, bbox: [700,700,800,800], kind: 'fill' },
  { id: 5, bbox: [420,300,520,400], kind: 'fill' }, { id: 6, bbox: [200,700,300,800], kind: 'fill' },
  { id: 7, bbox: [700,200,800,300], kind: 'fill' },
];
const IN = { regions: REGIONS, count: 7, schemeId: 'china', seed: C.hashSeed('sigA'), res: 1024 };
assert.deepStrictEqual(C.colorize(IN).fills, FROZEN_V0);   // 见 03 册 §2.6 的声明：以实测冻结为准
```

### 3.2 `test-pattern-scope.cjs`（≥ 18 条）

装载方式：`vm` 装载 `js/main.js` 被 `/* ================= 图案栈 ================= */` 与 `/* ================= 参数路由 ================= */` 包围的纯函数区段 + 桩掉 `NS.ui`/`NS.renderer`。若区段抽取不稳定，退化为"只装载 `js/colorize.js` + 手写 `applyParam` 的等价分流探针"——**禁止**为测试在生产代码里加导出钩子（除既有 `NS.debug`）。

| 组 | 断言 |
| --- | --- |
| G1 解析（5 条） | `effectiveMaterial(null) === state.mat`；独立项返回新对象；细调覆盖生效；非法 key 回落全局；`effectiveTex` 缺省 = `state.tex` |
| G2 写侧分流（6 条） | `mat` 整体写全局不碰 item；`matSpecular` 图案态显式化 `material` 并写 `materialOverride`；`texType` 图案态写 `item.tex`（7 字段齐全）；`texDensity` 图案态不改 `state.tex`；复位后 `material/Override/tex` 三字段为 `null`；悬空 `editPatternId` 回落 |
| G3 目标（3 条） | `editFillTarget()` 图案态 = 目标项；整体态 = `null`；目标被删 = `null` |
| G4 面板状态（4 条） | `onPatternPanelTab('fill')` 在整体态被强制 `compose`；图案态派生 `regionPickMode=true`；切回 compose 派生 `false`；`patternPanel.itemColor` 逐图案独立 |

### 3.3 `test-fill-migration.cjs`（≥ 14 条，静态）

| # | 断言 |
| --- | --- |
| F1 | `index.html` 中 `data-panel="fill"` 恰好出现 1 次 |
| F2 | `data-panel="fill"` 不在 `data-panel="shape"` 的 `<details>` 内部（用"从 `data-panel="shape"` 起截到下一个同级 `</details>`"的文本窗口判定） |
| F3 | `js/ui.js` 的 `LAYER_PARAM_PANELS` 定义中 `pattern:` 数组不含 `'fill'` |
| F4 | `js/ui.js` 含 `pattern-item-param-group` 且其成员为 `['shape','fill']` |
| F5 | `js/layer-stack.js` 的 `makePatternItemCard` 内出现 `layer-params-btn` 且回调 `onOpenLayerParams(p.id)` |
| F6 | `#shape-tab-fill` 与 `#shape-tab-compose` 两个 id 存在 |
| F7 | `#btn-fill-tool` / `#fill-color` / `#fill-color-val` / `#fill-schemes` / `#fill-swatches` / `#btn-fill-none` / `#btn-fill-undo` / `#btn-fill-clear` / `#fill-status` 九个 id 全部保留 |
| F8 | `js/main.js` 的 `onFillPick` 内**不出现** `topPatternAt(` |
| F9 | `js/main.js` 的 `onFillPick` 内出现 `editFillTarget()` |
| F10 | `js/main.js` 含 `onPatternPanelTab` 且 `regionPickMode` 只在其中被写（`onParam('regionPickMode'` 不再出现在 `js/ui.js`） |
| F11 | `index.html` 中 `js/colorize.js` 的 `<script>` 行号 < `js/ui.js` 的行号 |
| F12 | `js/main.js` 的 `moduleSpec()` 含 `'colorize'` |
| F13 | `index.html` 含 `#auto-color-schemes`、`#auto-color-variants`、`#chk-auto-color-sync-mat` |
| F14 | `index.html` 片元含 `uniform float uColorizeOn;` 且 `js/shader.js` 的 `createUniforms` 预声明 `uColorizeOn: 0` |

---

## 4. 演示脚本（可复现验收，10 分钟）

| 时间 | 动作 | 预期 | 失败兜底 |
| --- | --- | --- | --- |
| 0:00 | `node server/server.js` → 打开 `http://127.0.0.1:8080/` | 工作台正常，控制台 0 error | 查 `Badge.boot.checkModules()` |
| 0:20 | 素材栏分别导入 `honor`/`plant`/`books` 各 1 个 | 画布 3 图案；侧栏「图案层」下 3 张卡片，每张卡悬停出现「参数」 | 查 `state.patternItems.length` |
| 0:40 | 点「图案层」卡的「参数」 | 浮窗三卡：构图与填色、材质预设、程序化纹路；**无「填色」页签** | 查 `#shape-tab-fill.hidden` |
| 1:00 | 整体态拖「图案缩放」→ 1.5 | 三图案一起放大 | 查 `patternGroupTransform.scale` |
| 1:15 | 整体态把材质换「铜」 | 三图案一起变铜色 | 查 `effectiveMaterial(...).key` |
| 1:35 | 点第 2 张图案卡的「参数」 | 浮窗只有「构图与填色 / 填色」两张；材质与纹路卡消失 | 查 `.lpd-body [data-panel]` |
| 1:55 | 图案态拖「图案缩放」→ 0.8 | 只有第 2 个图案缩小 | 查该项 `transform.scale` |
| 2:15 | 切「填色」页签 → 点「填色」→ 点第 2 个图案的 2 个封闭区域 | 只有第 2 个图案出现 2 块色；状态行「已填 2 个」 | 查 `B.fill.fills` 键数 |
| 2:35 | 点「一键自动配色 · 中国风」 | 第 2 个图案全部可填区域一次性上色；状态行「自动配色：中国风（均衡）」 | 查 `fillCount === region.count` |
| 2:50 | 点「更深」 | 整图变深，方案仍是「中国风」 | 查 `auto.variant === 2` |
| 3:00 | `Ctrl+Z` ×2 | 依次回到「更深」前、「配色前」（手工 2 块仍在） | 查 `fillCount` |
| 3:15 | 再点「自动配色 · 赛博朋克」→ 取消勾选「同步全局材质」 | 配色不变 | 查 `auto.syncMat === false` |
| 3:30 | 整体态把材质换「铂金」 | 第 3/1 图案变铂金；第 2 图案配色不变 | 查各图案 LUT 槽 8 |
| 3:45 | 图案态把第 2 个图案材质设「钻石」→ 点徽标旁「跟随整体」 | 先「独立（钻石）」，复位后「跟随整体（铂金）」 | 查 `B.material` |
| 4:05 | 点「导出图片」 | 正常出图，与预览 SSIM ≥ 0.99 | 查 console |
| 4:20 | 载入一份**升级前**保存的快照 | 画面与保存时一致（材质量化、填色、构图全等） | 04 册 §3 "零变化"用例 |

---

## 5. 性能测量方法

在页面控制台执行（不新增生产代码，只用既有 `Badge.debug.state` + 临时计时）：

```js
// 1) colorize（120 区域最坏样本需先导入 knowledge-3b2eee80.svg）
const C = Badge.colorize, it = Badge.debug.state.patternItems[0];
const t = []; for (let i = 0; i < 30; i++) { const t0 = performance.now();
  C.colorize({ regions: it.regionGraph.regions, count: it.region.count, schemeId: 'china', seed: 1, res: it.region.res });
  t.push(performance.now() - t0); }
t.sort((a, b) => a - b);
console.log('colorize P50', t[15].toFixed(2), 'P95', t[28].toFixed(2));

// 2) rasterizePaint 复用缓冲
const R = Badge.regionFill, fill = { 1: '#c0392b', 2: '#c9973f' };
R.rasterizePaint(it.region, fill, it.fill._paintBuf);            // 预热
const t2 = []; for (let i = 0; i < 30; i++) { const t0 = performance.now();
  R.rasterizePaint(it.region, fill, it.fill._paintBuf); t2.push(performance.now() - t0); }
t2.sort((a, b) => a - b);
console.log('rasterize P50', t2[15].toFixed(2), 'P95', t2[28].toFixed(2));

// 3) 一键配色端到端
const t3 = []; for (let i = 0; i < 10; i++) { const t0 = performance.now();
  Badge.handlers.onAutoColor(it.id, 'morandi'); t3.push(performance.now() - t0); }
t3.sort((a, b) => a - b); console.log('onAutoColor P50', t3[5].toFixed(2), 'P95', t3[9].toFixed(2));
```

**判定**：每个场景取 30 次样本（端到端 10 次），P50/P95 都要在总册第 7 章预算内；P95 超 1.2 倍必须在阶段门记录里写明原因与降级方案，否则阻断。

---

## 6. DoD（逐条可勾选）

- [ ] 四卡归属唯一：`document.querySelectorAll('[data-panel="fill"]').length === 1`
- [ ] 整体浮窗无填色入口：`#shape-tab-fill.hidden === true` 且 `#fill-panel` 不在 `.lpd-body`
- [ ] 图案项浮窗有填色：`.lpd-body [data-panel]` === `['shape','fill']`
- [ ] 六个填色 handler 的目标是 `editFillTarget()`，且目标在打开浮窗时钉住（S10/S11）
- [ ] `onFillPick` 不含 `topPatternAt(`（F8）
- [ ] 材质/纹路按作用域分流，整体写入不覆盖独立项（S5–S9）
- [ ] 三个候选 + 冻结样例 + `pickVariant` 阈值断言全绿（S13）
- [ ] 一键配色 = 1 条历史，`Ctrl+Z` 一次恢复（S16）
- [ ] 旧快照载入"零变化"（§3 用例 + 肉眼）
- [ ] `test-boot-smoke.cjs` 绿（新脚本已注册 `moduleSpec`）
- [ ] `test-mat-priority.cjs` 原 14 条不改 + 新 6 条全绿
- [ ] 全量 60 + 3 个测试文件 0 失败
- [ ] 导出 parity SSIM ≥ 0.99 ×3 用例
- [ ] 第 7 章 7 个性能场景在预算内
- [ ] `js/help.js`、`README.md`、`plan/2026-11-30_图案层二期补齐/00-master.md` 三处文档同步
- [ ] 无死代码：`ui.js` 无 `currentSchemeId` 闭包、`onParam('regionPickMode'` 无调用

---

## 7. 阶段门

| 门 | 时点 | 必须通过 | 阻断条件 | 签字 |
| --- | --- | --- | --- | --- |
| G-P0 契约 | P0 结束（第 3 天） | `test-auto-color.cjs` ≥ 22 条、`test-pattern-scope.cjs` ≥ 18 条、`test-boot-smoke.cjs` 绿 | 任一红；或 `moduleSpec` 缺 `colorize` | 主控 |
| G-P1 渲染 | P1 结束（第 5 天） | S5–S9、S15、S17（SSIM ≥ 0.99） | 独立材质未生效 / 导出与预览不一致 / 片元编译失败 | 主控 + 渲染 |
| G-P2 面板 | P2 结束（第 8 天） | S1–S4、S10–S11、`test-fill-migration.cjs` ≥ 14 条 | 填色仍在整体浮窗 / 页签状态串图案 / 填色写到命中项 | 主控 + 交互 |
| G-P3 自动配色 | P3 结束（第 10 天） | S12–S14、S16、性能 2 个 colorize 场景 | 未铺满 / 不可撤销 / 每次结果不同 / 性能超 1.2 倍 | 主控 + 算法 |
| G-P4 闭环 | 交付前 | S18、§6 全部勾选、§4 演示脚本 16 步 | 任一回归 | 主控 + QA |

---

## 8. 待主控确认

无新增；总册「附：待确认」的 Q1–Q4 为唯一未决项，均已有默认处理，不阻断开工。

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-01 | 初稿：测试矩阵、既有测试逐条处置（含 `test-mat-priority.cjs` 追加 6 条的具体断言）、3 个新测试规格、16 步演示脚本、性能测量脚本、16 条 DoD、5 个阶段门 |
