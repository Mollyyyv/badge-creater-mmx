# P0 任务卡（可直接开工）

> 范围：P0 = 数据契约 + 面板状态 + 纯函数算法。做完这 6 张卡，P1/P2/P3 才可以并行。
> 约定：每张卡**可独立提交、独立回滚**；验收证据（命令输出原文 + 截图）写进提交说明。
> 编号对应：总册 §5 的 5.1/5.2，分册的 01 §3、02 §3、03 §2。

---

## P0-1 图案项新增三个作用域字段与初始化

**目标**：`PatternItem` 具备 `material / materialOverride / tex` 三个字段，新建图案默认"跟随整体"，旧数据读侧缺省即跟随。

**根因**：
- `js/main.js:2564-2593` 的 `buildPatternItem` 只初始化 `transform/visible/fill/region/regionGraph/selection`；
- `js/main.js:170-172` 的 `defaultFill` 只有 `tool/color/fills/on/history`；
- 全仓无任何"图案级材质"字段。

**改动文件**

| 文件 | 改动 |
| --- | --- |
| `js/main.js` | `buildPatternItem` 增加 `material: null, materialOverride: null, tex: null` |
| `js/main.js` | `defaultFill(color)` 增加 `auto: null, _paintBuf: null` |

**步骤**
1. 在 `buildPatternItem` 的 `visible: true,` 之后插入三行（`material/matPriorityOverride/tex`）。
2. 在 `defaultFill` 的返回对象末尾追加 `auto: null, _paintBuf: null`。
3. `node --check js/main.js`。
4. `node test-pattern-multi.cjs`、`node test-pattern-render.cjs`（既有契约不受影响）。

**验收**
- `addPattern(...)` 后 `item.material === null && item.materialOverride === null && item.tex === null`；
- `item.fill.auto === null && item.fill._paintBuf === null`；
- 上述 2 个既有测试仍绿。

**风险**：`Object.assign` 式浅拷贝（`js/main.js:2664` 的 `Object.assign({}, it, { transform: … })`）会把 `fill._paintBuf`（4MB）也拷贝成引用 → 渲染路径只读不写，安全；但 **`captureParams`（`js/main.js:261-274`）与历史快照（`js/main.js:1621-1630`）必须显式挑字段**（现状已经是显式挑字段），**不得改成 `{...p}` 全量拷贝**，否则每步撤销都会复制 4MB 缓冲区。

**并行**：与 P0-4（纯函数）零依赖，可同时开工。

---

## P0-2 面板状态与图案参数入口

**目标**：新增 `state.patternPanel` 与 `state.editPatternId`；`onOpenLayerParams` 支持图案 id；图案卡出现「参数」按钮。

**根因**：
- `defaultState()`（`js/main.js:12-102`）无面板状态字段；
- `openLayerParams`（`js/main.js:1090-1105`）只有 `base` / `pattern` / 文本三分支，图案 id 会落进"文本层"分支并 `closeLayerParams()`；
- `makePatternItemCard`（`js/layer-stack.js:376-424`）无 `.layer-params-btn`。

**改动文件**

| 文件 | 改动 |
| --- | --- |
| `js/main.js` | `defaultState` 增 `editPatternId: null`、`patternPanel: { tab:'compose', slot:'stash', itemColor:{}, schemeId:'china', autoSig:'' }` |
| `js/main.js` | `openLayerParams(id)` 增图案分支（四字段同一次写入）；`closeLayerParams` 清 `editPatternId`；`removePattern` 处理"目标被删" |
| `js/main.js` | handlers 挂 `getEditTargetMaterialInfo / getEditTargetTexInfo / getEditFillTarget / onPatternPanelTab / onPatternFillColor / onPatternSchemeTab / onAutoColor*`（后三个先留空实现，P3 填） |
| `js/layer-stack.js` | `makePatternItemCard` 加 `.layer-params-btn`（`e.stopPropagation()` + `onOpenLayerParams(p.id)`）；`params-open` 类判定含图案 id |
| `css/style.css` | `.pattern-item .layer-params-btn` 悬停显示规则（与文本层 `.layer-card:hover .layer-params-btn` 同款） |

**步骤**
1. 写状态字段；`resetAll`/`setState` 不需改（`state` 整体替换）。
2. `openLayerParams`：
   ```js
   const p = patternById(id);
   if (p) {
     state.paramsLayerId = id;
     state.patternEditTarget = 'item';
     state.activePatternId = id;
     state.editPatternId = id;
     state.patternPanel.tab = 'compose';
     state.patternPanel.slot = 'drawer';
     handlers 内部：state.regionPickMode = false;
     NS.ui.showLayerParams('pattern:' + id);
     NS.ui.updateLayerStack();
     return;
   }
   ```
3. `removePattern`（`js/main.js:202-212`）末尾：`if (state.editPatternId === id) { state.editPatternId = null; state.patternEditTarget = 'group'; closeLayerParams(); }`。
4. 图案卡按钮：`params.textContent = '参数'`，`title = '展开该图案的参数（构图与填色）'`。
5. 在 `makePatternItemCard` 的 actions 里**放在最前**（与文本层一致）。

**验收**
- 点图案卡「参数」→ `state.paramsLayerId === item.id && state.editPatternId === item.id && state.patternPanel.tab === 'compose'`；
- 点卡片主体不触发参数按钮（`e.stopPropagation()` 生效）；
- 删除当前打开的图案 → 浮窗自动关闭，`editPatternId === null`；
- `node test-layer-entry.cjs` 仍绿。

**风险**：`openLayerParams` 被 `ensureLayerParams`（`js/main.js:1113`）复用（新建文本框时自动打开）→ 图案分支必须放**最前**，且不改变文本层的现有行为。

**并行**：依赖 P0-1 的字段（只用到 `patternById`，实际可同时开工）。

---

## P0-3 `colorize.js` 纯函数模块 + 脚本注册

**目标**：`NS.colorize` 四函数可用、纯、确定；`moduleSpec` 已注册。

**根因**：
- 全仓无配色算法；
- `moduleSpec()`（`js/main.js:3341-3355`）是启动期模块自检的唯一清单，新增脚本不注册会被 `test-boot-smoke.cjs` 判为"缺模块"。

**改动文件**

| 文件 | 改动 |
| --- | --- |
| `js/colorize.js`（新） | IIFE + `window.Badge` 命名空间；`hashSeed / colorizeSignature / applyScheme / pickVariant / deltaE00 / colorize` + `_test` |
| `index.html` | `<script src="js/colorize.js" …>` 插在 `js/palettes.js`（`:1656`）之后、`js/ui.js`（`:1657`）之前 |
| `js/main.js` | `moduleSpec()` 增 `['colorize', () => !!(NS.colorize && typeof NS.colorize.colorize === 'function')], 'js/colorize.js',` |

**步骤**
1. 按 03 册 §2.1–§2.7 实现；`srgbToLab`/`ciede2000` **复制**自 `plan/2026-11-25_图案层材质预设优化方案/tools/material-math.cjs:84-124`（不 require plan 目录）。
2. `module.exports` 不需要（浏览器 IIFE 风格，与 `js/palettes.js` 一致）；Node 测试用 `global.window = {}` + `require`。
3. 跑一次实测样例，把 V0/V1/V2 的 `fills` 原样回填到 03 册 §2.6 与 `test-auto-color.cjs` 的 `FROZEN_V0/V1/V2`。
4. `node test-palettes.cjs`、`node test-boot-smoke.cjs`。

**验收**
- `NS.colorize` 五函数均为 function；
- `colorize({count:0,…}) === null`；
- 同输入两次 `JSON.stringify` 相等；
- `node test-boot-smoke.cjs` 绿（`checkModules().ok === true`）；
- 冻结样例已回填（03 册 §2.6 与测试文件同步）。

**风险**：算法一旦上测就"冻结"，后续改动必须 `c1 → c2` → 本卡要求**第 1 天就冻结**，把调优放在 P3 用"新增变体"的方式而非改公式。

**并行**：完全独立，第一天即可开工。

---

## P0-4 作用域解析函数

**目标**：`effectiveMaterial / effectiveTex / effectiveMatPriority / editTargetMaterial / editTargetTex / editFillTarget / hashSeed` 可用，且**只有这一处**做作用域判断。

**根因**：
- 作用域判断现在散落在 `js/main.js:2405-2416`（构图用内联三元表达式写了 4 遍）；
- 材质/纹路完全没有作用域概念（`js/shader.js:155-186` 直接读 `st.mat/st.tex`）。

**改动文件**

| 文件 | 改动 |
| --- | --- |
| `js/main.js` | 在 `editTargetTransform()`（`:125-136`）之后新增 §01 册 §2.3 的 6 个函数 + `hashSeed` |

**步骤**
1. 抄 `editTargetTransform` 的写法（含"悬空回退整体"的注释），保持同一风格。
2. `hashSeed` 用 `Math.imul` 实现 FNV-1a（与 `js/main.js` 里既有的 `svgSig` 哈希函数不同名、不同用途，避免混淆）。
3. 把 `js/main.js:2405-2416` 的 4 处内联三元表达式改为 `editTargetTransform()`（**纯重构，行为不变**）。
4. `node test-pattern-render.cjs`（它专门守护 group/item 分流）。

**验收**
- `effectiveMaterial(null) === state.mat`（同一引用）；
- `effectiveMaterial({material:'diamond', materialOverride:null})` 返回 `PRESETS.diamond` 的副本（深比较相等、引用不同）；
- `effectiveMaterial({material:'不存在的key'})` 回落 `state.mat`；
- `hashSeed('') === 2166136261`；
- 步骤 3 后 `test-pattern-render.cjs` 绿。

**风险**：`editTargetTransform` 重构改动 4 处构图写路径 → 必须单独一次提交，便于回滚。

**并行**：依赖 P0-1（字段存在），可与 P0-3 并行。

---

## P0-5 `applyParam` 材质/纹路按作用域分流

**目标**：整体态写 `state.mat/state.tex`，图案态写 `item.material/materialOverride/tex`。

**根因**：`js/main.js:2305-2338` 的 8 个 case 无条件写 `state.*`。

**改动文件**

| 文件 | 改动 |
| --- | --- |
| `js/main.js` | `case 'mat'`、`'matSpecular'|'matMetallic'|'matRoughness'|'matShininess'`、`'texType'|'texScope'|'texDensity'|'texDepth'|'texBlur'|'texAngle'|'texFalloff'` 共 11 个 case 按 01 册 §3.1 分流 |

**步骤**
1. 引入 `const t = editTargetMaterial();` / `const tx = editTargetTex();`（每 case 内取，**不缓存**）。
2. 图案态细调写入时先显式化：`if (!item.material) item.material = state.mat.key;`，再写 `item.materialOverride`。
3. 纹路图案态：`item.tex = Object.assign({}, tx.tex, { [field]: value });`。
4. 每个 case 末尾统一 `sync()` + `NS.ui.updateMat()`/`updateTexVisibility()` + `NS.ui.updatePatternScopeBadges()`。

**验收**
- 整体态 `mat` → 三个图案 `item.material` 全 `null`（S6）；
- 图案态 `matSpecular` → `item.material !== null && item.materialOverride.specular === v`（S8）；
- 图案态 `texType` → `item.tex` 七字段齐全且 `state.tex.type` 不变（S9）；
- `node test-pattern-scope.cjs` 的 G2 六条全绿。

**风险**：`sync()` 在滑块每个 `input` 都调（高频）→ 保留现有行为（现状已在每个 case 里调 `updateMat`），新增只有一次 `updatePatternScopeBadges`（纯文本写入，< 1ms）。

**并行**：依赖 P0-4 的解析函数。

---

## P0-6 测试骨架三件套

**目标**：三个新测试文件先立骨架并跑绿（部分断言先 `SKIP` 标注），让后续每天都有回归基线。

**改动文件**

| 文件 | 改动 |
| --- | --- |
| `test-auto-color.cjs`（新） | 03 册 §3.1 的 G1–G6 组 |
| `test-pattern-scope.cjs`（新） | 03 册/02 册对应的 G1–G4 组（§3.2 of 04 册） |
| `test-fill-migration.cjs`（新） | 04 册 §3.3 的 F1–F14 |
| `test-mat-priority.cjs` | 末尾追加 04 册 §2.1.1 的 M1–M6 |

**步骤**
1. 全部仿照 `test-palettes.cjs` / `test-layer-entry.cjs` 的极简风格（`let pass/fail` + `ok()` + `process.exit(fail?1:0)`）。
2. `test-pattern-scope.cjs` 若无法稳定抽取 main.js 纯函数区段，用"手写等价探针"方式（04 册 §3.2 已允许），但**不得**在生产代码加导出钩子。
3. P0 结束时 F1–F14 中属于 P0 范围的（F11、F12）必须先绿；P2 范围（F1–F10）允许先红并以 `console.log('  PENDING ...')` 标记，不进 `fail` 计数——**必须在 P2 结束时移除 PENDING**。

**验收**
- `node test-auto-color.cjs` ≥ 22 条全绿；
- `node test-pattern-scope.cjs` ≥ 18 条全绿；
- `node test-mat-priority.cjs` 原 14 条 + 新 6 条全绿；
- `node test-fill-migration.cjs` P0 范围内全绿，PENDING 项有明确归属卡号。

**风险**：PENDING 易被遗忘 → 在 `plan/2026-12-01_单图案填色与自动配色方案/roles.md` §5 交接清单里逐条勾选，阶段门 G-P2 强制清零。

**并行**：与 P0-3 的接口直接相关，建议同一天两人结对。

---

## 依赖与并行

```
P0-1 字段初始化 ──┬─► P0-4 解析函数 ──► P0-5 applyParam 分流 ──► [P1-1 渲染 / P1-2 写侧完成]
                  └─► P0-2 面板状态与入口 ──► [P2-1 填色迁移]

P0-3 colorize.js（独立）──► P0-6 测试（与 P0-3 结对）

P0-6 测试骨架 ◄── 依赖 P0-3 的接口（可与 P0-3 同日完成）
```

**第一天可同时开工**：P0-1（MODEL）、P0-3 + P0-6 的 `test-auto-color.cjs`（ALGO+QA）、P0-6 的 `test-fill-migration.cjs` 骨架（QA）。
**第二天**：P0-4、P0-2。
**第三天**：P0-5 + G-P0 阶段门。

---

## P0 退出标准（逐条可验）

- [ ] `addPattern` 后三个作用域字段均为 `null`，`fill.auto === null`
- [ ] `state.patternPanel` 与 `state.editPatternId` 存在于 `defaultState()`，快照往返不丢
- [ ] 图案卡「参数」按钮出现且只对当前打开项显示 `params-open`
- [ ] 删除当前打开图案 → 浮窗自动关、`editPatternId === null`
- [ ] `NS.colorize` 五函数可用、纯、确定，冻结样例已回填
- [ ] `NS.boot.checkModules().ok === true`（`colorize` 已注册）
- [ ] 六个解析函数可用；构图 4 处内联三元表达式已改掉且 `test-pattern-render.cjs` 绿
- [ ] `applyParam` 11 个材质/纹路 case 已按作用域分流
- [ ] `test-auto-color.cjs` ≥ 22、`test-pattern-scope.cjs` ≥ 18、`test-mat-priority.cjs` ≥ 20 全绿
- [ ] `test-fill-migration.cjs` 的 PENDING 项全部有卡号归属，无人默默忽略

---

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-01 | 初稿：6 张 P0 卡（字段、面板状态、配色纯函数、解析函数、写侧分流、测试骨架）+ 依赖图 + 10 条退出标准 |
