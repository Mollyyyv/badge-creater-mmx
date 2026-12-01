# 单图案填色与自动配色 · 完整解决方案（总册）

> 版本：v1.0（2026-12-01）
> 需求来源：用户 2026-12-01 原话三条 ——
> ①「图案层现在是每个图案一个图层，希望将填色板块从图案层整体的参数栏中移出，迁移成每个图案的小图层的独立填色功能」；
> ②「材质预设、图案层构图的所有参数都要进行规整，选中图案层整体，显示的参数对图案层上的所有图案（即图案整体）生效；从图案小图层的参数入口进入调参，则只对该层图案生效」；
> ③「每个图案的填色功能下新增自动配色功能，支持一键填色」。
> 决策基线（用户已拍板）：**每图案独立填色**、**两项作用域 = {跟随整体, 独立}**、**自动配色每个图案只保留一套**、**构图子页签与区域填色子页签合并为「构图与填色」**。
> 适用仓库：`C:\Users\mumuxi\Desktop\徽章生成器-伪3D`（原生 HTML/CSS/JS + PixiJS v7 WebGL + 纯 Node 后端）
> 文档关系：本册是**唯一真源**；`01`–`04` 分册只补细节不改语义，冲突以本册第 3 章为准。

---

## 文档地图

| 文件 | 内容 | 读者 |
| --- | --- | --- |
| [`00-master.md`](00-master.md) | 总册：决策、架构、数据契约、逐项落地、测试/性能/风险/DoD/演示 | 全员，先读 |
| [`01-effective-materials.md`](01-effective-materials.md) | 材质预设与程序化纹路的「跟随/独立」作用域解析 + 材质优先逐图案化 | 模型/渲染 |
| [`02-pattern-fill-panel.md`](02-pattern-fill-panel.md) | 填色板块迁移到图案项参数浮窗、构图与填色合并、面板状态单一真源 | 交互 |
| [`03-auto-colorize.md`](03-auto-colorize.md) | 自动配色的算法、确定性、数据契约、派生值矩阵、性能 | 算法/渲染 |
| [`04-tests-dod.md`](04-tests-dod.md) | 测试矩阵、DoD、阶段门、演示脚本、回归改动清单 | QA/全员 |
| [`roles.md`](roles.md) | 角色边界、冻结接口、评审门、交接清单、并行依赖 | 全员，开工前读 |
| [`p0-task-cards.md`](p0-task-cards.md) | 首批可开工任务卡（根因/步骤/验收/风险） | 开发/QA |

**执行顺序**：`P0（数据契约与纯函数）→ P1（渲染与作用域）→ P2（面板迁移）→ P3（自动配色）→ P4（闭环）`。每阶段结束用第 9 章阶段门验收，未通过不进入下一阶段。

**关键约定（唯一真源）**

1. **图案列表唯一真源** = `state.patternItems: PatternItem[]`（数组顺序 = 自底向上 z 序）。本方案不新增图案数组。
2. **作用域唯一解析入口** = `effectiveMaterial(item)`（main.js 新增，样板同 `editTargetTransform()`）。任何地方不得再写 `item.material ?? state.material` 这类内联判断。
3. **参数卡片唯一物理位置** = `index.html` 的 `data-panel="shape"`（构图）+ `data-panel="fill"`（填色）两张卡；它们**只**被「图案·N」的参数浮窗借用 DOM（`moveParamsToSlot`），不再加入整体组的常驻清单。
4. **面板状态唯一真源** = `state.patternPanel: { tab, slot, itemColor, schemeId, autoSig }`，可序列化，测试可逐字段断言；**UI 不保留模块级面板状态**。
5. **自动配色唯一真源** = `item.fill.auto = { schemeId, seed, variant, syncMat, sig }`；`fills` 永远是派生结果的落盘值，任何时刻 `sig` 不匹配即视为「需重新套用」。
6. **不做**：多套自动配色并存、图案锁定/重命名、组内嵌套、图案级光源覆盖、单图案独立浮雕参数（逐条理由见 1.2）。

---

## 0. 一页结论

- **现状本质一句话**：图案层已经"每个图案一个 sprite 图层"，**填色的数据（`item.fill`）也早就按图案分开了**，但**填色的 UI（`#fill`）仍放在"图案层整体"参数浮窗里**，且永远只作用当前 `activePattern()`（`js/main.js:2979-3050` 六个 handler 全部读 `activePattern()`）——用户以为在给"选的图案"填色，实际上是在给"最后点击的那个图案"填色，一旦切选就串味；而材质预设与纹路更是纯全局单例（`state.mat` / `state.tex`，`js/main.js:14,18`），图案项上完全不可写。
- **目标一句话**：把「构图 / 填色 / 材质预设 / 程序化纹路」四张卡全部按**作用域**规整——选中「图案层」卡时这四张卡改的是**全部图案**，从「图案 · N」卡的「参数」进入时这四张卡改的是**该图案一项**；同时给每个图案的填色新增**一键自动配色**（5 套既有配色方案 × 3 个亮度走向，确定性、可撤销、可跟随全局材质）。
- **落地顺序与人日**：P0 数据契约与纯函数 **2.0** → P1 渲染与作用域 **1.5** → P2 面板迁移 **2.5** → P3 自动配色 **2.0** → P4 闭环 **1.5**，合计 **9.5 人日**。
- **最大风险**：`test-mat-priority.cjs` 把「材质优先级 = 全局 bool」写成了源码级正则断言（`test-mat-priority.cjs:45`），逐图案化后**一定**会红——这是**预期内**的测试改写，不是回归（见 4.0 与 04 册 §2）。

---

## 1. 目标、非目标与成功标准

### 1.1 目标

| # | 目标 | 用户可见结果 | 来源 |
| --- | --- | --- | --- |
| G1 | 填色板块迁到图案项 | 从「图案 · 2」卡的「参数」进入，浮窗里**只有**该图案的构图与填色；点画布上的图案 2 再填色，改的一定是图案 2 | 需求 ① |
| G2 | 整体态不再出现填色板块 | 「图案层」卡参数浮窗只有「构图与填色 → 构图」页签，填色页签**不存在**（不显示、不可点，也不留灰色占位） | 需求 ① |
| G3 | 构图参数按作用域分流 | 整体态拖「图案缩放」→ 全部图案一起变、每个 `item.transform` 逐字段不变；图案态拖同一滑块 → 只有该项变 | 需求 ② |
| G4 | 材质预设按作用域分流 | 整体态换预设 / 拉高光 → 全部「跟随整体」的图案一起变；图案态换预设 → 只有该项变，其余项与整体全部不变 | 需求 ② |
| G5 | 程序化纹路按作用域分流 | 同 G4，纹路类型/作用域/五个滑块按同一规则分流 | 需求 ② |
| G6 | 作用域可见、可复位 | 图案态浮窗顶部显示「材质：跟随整体（黄金）」「纹路：独立」徽标；点「跟随整体」一键复位，外观回到与整体一致 | 需求 ②（用户可理解） |
| G7 | 一键自动配色 | 图案态「构图与填色 → 填色」页签里有「自动配色」一栏，点任一方案卡 → 该图案所有可填封闭区域按方案上色，一次点击、一步撤销 | 需求 ③ |
| G8 | 自动配色可控可逆 | 每个图案只保留一套方案；三个亮度走向（均衡/更浅/更深）即时换色；「同步全局材质」决定自动配色是否跟随整体材质；「清除填色」可回到手工填色 | 需求 ③ |
| G9 | 零回归 | 既有 60 个测试文件与新增断言全绿；导出与预览一致（SSIM ≥ 0.99） | 总要求 |

### 1.2 非目标

- **不做** 多套自动配色并存（每个图案 `fill.auto` 单值）。理由：`colorize` 已覆盖手工 `fills`，多套需要"方案列表 + 当前选中 + 逐套 signature"三件套，收益低于维护成本。
- **不做** 图案锁定 / 重命名（沿用 2026-11-29 一期 Q1 的已拍板结论）。
- **不做** 图案级独立光源、立体参数（`layers.*`：倒角/浮雕/深度）。理由：它们按 SDF 分辨率与整帧几何统一换算（`js/shader.js:146-153`），逐图案写会引入"不同图案倒角宽度不一致"的视觉噪声，且不在本次两条需求之内。
- **不做** 区域填色（`item.region`)与区域检查器（`item.regionGraph`）合并为一套。理由：两套区域的识别算法、`kind` 语义、`bbox` 契约都不同（`region-fill.js:54` 以墨线为界只区分内外；`regionize.js:196` 按 bbox 长宽比区分 文字/描边/外框/填充），合并属另一次契约变更。
- **不做** 图案级的「材质优先」与全局「材质优先」同时可编辑（两个开关会打架）。理由：见 D6，整体态开关就是全图案开关，图案态开关会对单项显式化。
- **不做** 自动配色引入新增色板（只用 `js/palettes.js` 现有 5 套 × 7 色）。理由：色板是用户拍板过的既有资产，新增色板属产品决策，不在本次需求内。
- **不做** 参数浮窗的版式重做（仍是现有 `#layer-params-drawer` 单卡抽屉，只有内容与分组变化）。

### 1.3 成功标准

**基准样例**：导入 3 个内置素材（A = 五角星类 `honor` 第 1 个、B = 麦穗类 `plant` 第 1 个、C = 书本类 `books` 第 1 个），底板关闭；A 居中，B 左移 200px，C 右移 200px；全局材质 `gold`。

| 编号 | 验收口径 | 通过标准（数字 / 精确取值） |
| --- | --- | --- |
| S1 | 图案态浮窗内容 | `paramsLayerId === 'A'` 时浮窗内 `.lpd-body` 的 `data-panel` 集合严格等于 `['shape','fill']`（按 DOM 顺序）；`['mat','tex']` 在该浮窗内**不存在**（`#pattern-param-group` 索引为 -1） |
| S2 | 整体态浮窗内容 | `paramsLayerId === 'pattern'` 时 `#pattern-param-group` 的 `data-panel` 集合 **按序** 等于 `['shape','mat','tex']`；`#fill` 不在其中；`#shape-tabs` 内 `button[data-shape-tab="fill"]` 的 `offsetParent === null`（不可见） |
| S3 | 构图作用域·整体 | 整体态把 `patternScale` 从 1 拖到 1.5 → `state.patternGroupTransform.scale === 1.5`，A/B/C 的 `transform` 与操作前逐字段相等（深比较 4 字段全等） |
| S4 | 构图作用域·单项 | 图案态选中 B，把 `patternOffsetX` 从 0 拖到 120 → 仅 `B.transform.x === 120`，A/C 的 `transform` 逐字段不变，`patternGroupTransform` 逐字段不变 |
| S5 | 材质作用域·单项写入即独立 | 图案态选中 B，选「钻石」→ `B.material === 'diamond'`，`state.mat.key === 'gold'`，`A.material === null`、`C.material === null`；`effectiveMaterial(B).key === 'diamond'`，`effectiveMaterial(A).key === 'gold'` |
| S6 | 材质作用域·整体写入不覆盖独立项 | 接着在整体态选「铜」→ `state.mat.key === 'copper'`，`A/B/C` 的 `item.material` 全为 `null`（整体写入不得因"顺手刷一遍"而把独立项改成跟随）；`NS.ui.updateMat()` 后 `#sel-mat` 显示 `copper` |
| S7 | 材质作用域·回跟随 | 图案态选中 B 点「跟随整体」→ `B.material === null`，`effectiveMaterial(B).key === 'copper'`（与整体一致），且 `B.material === null` 时对整体再次换「铂金」，B 的 `effectiveMaterial().key === 'platinum'` |
| S8 | 材质细倾参数逐图案 | 图案态拖「高光」到 0.30 → `B.materialOverride.specular === 0.30`（`material` 不为 null 时同时生效）；整体态拖「高光」到 0.90 → `state.mat.specular === 0.90` 且 `B.materialOverride.specular === 0.30`（独立项不被覆盖） |
| S9 | 纹路作用域 | 同上口径作用于 `state.tex`（整体）与 `item.tex`（单项）：图案态把纹路改成「竖向拉丝」→ `B.tex.type === 2`，`state.tex.type` 保持 1 |
| S10 | 填色不串图案 | 图案态选中 B 填色 3 个区域 → `B.fill.fills` 有 3 个键，A/C 的 `fill.fills` 键数为 0；随后点画布选中 A，B 的 3 个填色**仍存在**且 `B.fill.on === true` |
| S11 | 填色工具指向 | 图案态选中 B，点「填色」再点画布上 B 的某区域 → 即使画布点击先命中了 A（A 在上层且覆盖该点），写入的仍是 `B.fill.fills`（`onFillPick` 以 `state.editPatternId` 为目标，不以命中项为目标） |
| S12 | 自动配色·一键 | 图案态选中 C，按序点 5 个方案卡 → 每次 `NS.regionFill.fillCount(C.fill.fills) === C.region.count`（全部可填区域被填满）；`C.fill.auto.sig === colorizeSignature(C)` |
| S13 | 自动配色·确定性 | 同一 `(svgSig, region.count, schemeId, seed)` 调 `NS.colorize.colorize` 两次，返回的 `fills` 键值对逐项相等；V1 变异（明度由远及近）与 V2 变异（色相轮转起点）= 2 个候选，`pickVariant` 在分数差 ≥ 0.15 时才换成 V2 |
| S14 | 自动配色·派生 | 手工填色后 `C.fill.auto !== null`（自动配色被显式取消）→ 自动配色徽标消失；重新点方案卡后 `auto.sig` 重新匹配 |
| S15 | 自动配色·跟随材质 | `auto.syncMat === true`（默认）时把全局材质换成「铜」→ `material.colorize` uniform 的 LUT 槽 7（INHERIT）写入的是 effective 铜材质；`syncMat === false` 时 LUT 槽 7 写入的是 gold 预设 |
| S16 | 撤销粒度 | 「自动配色 · 中国风」一次写下 N 个 fills → `Ctrl+Z` 一次回到配色前（`fillCount === 0` 且 `fill.auto === null`）；「同步全局材质」开关的切换**不进**撤销栈 |
| S17 | 导出一致 | 基准样例导出 PNG 与预览同构图 SSIM ≥ 0.99；「自动配色 + 1 个独立材质图案」构图下同样 ≥ 0.99 |
| S18 | 零回归 | 既有 60 个 `test-*.cjs` + 新增 3 个测试文件全绿；`test-mat-priority.cjs` 按 04 册 §2.1 追加 6 条断言后全绿 |

---

## 2. 总体架构

### 2.1 分层（ASCII）

```
┌────────────────────────────────────────────────────────────────────────────┐
│ 交互层                                                                      │
│  js/layer-stack.js  「图案·N」卡新增 .layer-params-btn ──► onOpenLayerParams(id) │
│  js/ui.js           moveParamsToSlot 三分支：base / pattern-item / pattern    │
│                     updateFill / updateMat / updateTex 改读「面板目标」      │
│  index.html         #fill 卡 + #shape-tabs 增加状态徽标 + .fill-none-opt 改容器 │
│  css/style.css      .scope-badge / .auto-color-* / .fill-none-opt             │
└──────────┬─────────────────────────────────────────────────────────────────┘
           │ handlers（唯一写入口）
┌──────────▼─────────────────────────────────────────────────────────────────┐
│ 模型层 js/main.js                                                           │
│  state.patternPanel { tab, slot, itemColor, schemeId, autoSig }             │
│  state.editPatternId : string | null      ← 面板目标（图案态 = 该图案 id）   │
│  effectiveMaterial(item) / effectiveTex(item) / editTargetMaterial()        │
│  applyParam 的 mat* / tex* / pattern* 分支按「编辑目标」分流                  │
│  onAutoColor(itemId, schemeId) / onAutoColorVariant / onAutoColorMat /       │
│  onCancelAutoColor / onSetFillColorFor(…) / onFillClearAll(itemId, scope)    │
└──────────┬─────────────────────────────────────────────────────────────────┘
           │ 派生 + 上传
┌──────────▼─────────────────────────────────────────────────────────────────┐
│ 渲染层                                                                      │
│  js/colorize.js（新，纯函数）  colorize / colorizeSignature / pickVariant      │
│  js/region-fill.js            rasterizePaint(region, fills, paint)          │
│  js/regionize.js              regionLutPixels(rg, liveMat, colorizeMat?)     │
│  js/shader.js                 uColorizeOn / uColorizeMat（LUT 槽 8）          │
│  js/exporter.js               同一口径（matPriority 逐项 + colorizeMat）      │
└────────────────────────────────────────────────────────────────────────────┘
```

### 2.2 关键设计决策

| 决策 | 选择 | 理由 |
| --- | --- | --- |
| D1 作用域来源 | **每个可调参数都有家**：整体值在 `state.*`，单项值在 `item.*`（`null`/`undefined` = 跟随整体） | 与用户心智"整体是一层、图案是子层"一致；也天然支持"新建图案默认跟随"（不必逐个初始化） |
| D2 作用域解析收口 | 新增 `effectiveMaterial(item)` / `effectiveTex(item)`，模板抄已有的 `editTargetTransform()`（`js/main.js:130`） | 一期教训：同一语义在 4 处各写一遍就必然漂移。一个读入口 = 面板回显、渲染、导出、缩略图全部同源 |
| D3 参数卡物理位置 | `data-panel="shape"` 与 `data-panel="fill"` 两张卡是唯一实例；**图案项浮窗借走，整体浮窗还给 stash**（不 clone） | `js/ui.js:1857-1910` 已经是"只移动 DOM 节点、不改控件 id"的方案，沿用即零重复 id、零重复事件绑定 |
| D4 图案项参数入口 | 图案卡新增 `.layer-params-btn`（复用文本层同款胶囊），`onOpenLayerParams(itemId)` 支持图案 id | 需求原话"从图案小图层的参数入口进入调参"；文本层已有完全相同的入口，认知一致 |
| D5 填色目标 | 填色工具与填色拾取一律作用于 `editFillTarget()`：图案态 = `state.editPatternId` 指向的图案；整体态**没有填色功能**（G2） | 需求 ①"迁移成每个图案的独立填色"；同时堵住"填色写到画布命中项"的串味路径（S11） |
| D6 材质优先开关 | 开关绑整体 `state.matPriority`（整体态可见）；图案态**不显示**该开关；若该图案显式设过 `item.matPriorityOverride`，图案态显示一个只读提示「材质优先：已开/已关（整体）」+ 一个「按整体重置」按钮 | 一个视觉开关两个作用面会互相覆盖（整体写 → 全部；单项写 → 一项），用户无法预测；沿用"开关在整体、单项只读继承"的单一物理位置原则 |
| D7 自动配色的 `syncMat` | `fill.auto.syncMat` 默认 `true`；为 `true` 时该图案的区域材质 LUT 槽 7（INHERIT）写入 **effective 材质**，`false` 时写入 `NS.materials.PRESETS[gold]` | 用户要的是"自动配色出来后颜色稳定、不被换整体材质打断"，同时保留"跟随整体"的自由；写入 LUT 而不是改 `state.mat`，所以不影响任何其他层 |
| D8 自动配色只保留一套 | `fill.auto` 单值 + `sig`；`sig` 不匹配即"需重新套用" | 与需求原话"每个图案只保留一套"一致；`sig` 让"换方案 / 换亮度走向 / 换图案"三种失效自动被捕获 |
| D9 撤销粒度 | 自动配色 = 1 条 `withHistory`（`merge:false`）；手工填色沿用现有 `applyPaint`（**不进**历史）；`syncMat` 切换与页签切换**不**进历史 | 与文本层"一次输入 = 一条"一致；开关类设置进历史会让撤销栈变成噪声（区域锁定开关的既有豁免同此语义，见 03 册脚注） |
| D10 面板状态 | 显式落到 `state.patternPanel`（可序列化） | 现在的页签选中态、当前配色方案、当前颜色都在 `ui.js` 闭包里（`js/ui.js:2304-2342`），切图案后"当前颜色"会串到别的图案；落 state 后才能"每个图案记住自己的当前色"并被测试逐字段断言 |
| D11 `paint` 缓冲区复用 | `rasterizePaint(region, fills, reuse)` 传入上一个 buffer 时先 `fill(0)` 再复用 | 自动配色单次最多重绘 8 万像素级缓冲区 1 次；N=20 图案全量重绘时若不复用会瞬间产生 20 个 4MB 临时数组 → GC 抖动（预算见第 7 章） |
| D12 候选选择 | V0（原亮度）→ V1（明度由远及近，即外环深、中心浅 50%）→ V2（色相轮转起点，即 120° / 240°）三个候选，用 CIEDE2000 最大化相邻区域 ΔE 代理分数 `S`，只替换候选数 = 2 且 `S(V1/V2) − S(V0) ≥ 0.15` 时才采纳 | 需求要"一键出好看的配色"，纯按 `区域 id % 7` 会因 id 顺序与视觉相邻无关而出现"相邻两块同色"；按 bbox 中心距离区分远/近是最便宜的视觉邻接代理（实测见 03 册 §3） |

### 2.3 运行时数据流

**链路 A：从「图案 · 2」卡的「参数」进面板 → 拖「图案缩放」**

1. `layer-stack.js` 图案卡 `.layer-params-btn` click → `handlers.onOpenLayerParams('B')`（`js/layer-stack.js:376-424` 内新增按钮；main.js `openLayerParams` 增加"图案 id 分支"）。
2. main：`state.paramsLayerId = 'B'`；`state.patternEditTarget = 'item'`；`state.activePatternId = 'B'`；`state.editPatternId = 'B'`；`NS.ui.showLayerParams('B')`。
3. ui：`moveParamsToSlot('B')` 把 `data-panel="shape"` + `data-panel="fill"` 移入 `#layer-param-slot`，把 `mat`/`tex` 移回 `#param-stash`；`#fill-tab-btn` 禁用态解除；`updateTransforms()` + `updateFill()` 回填。
4. 拖滑块 → `makeSlider` emit → `handlers.onParam('patternScale', 1.2)`。
5. main `applyParam` → `case 'patternScale'` 写 `editTargetTransform().scale = 1.2`（`js/main.js:2411` 已有，语义不变）→ `sync()`。**此时 `item.material` 等不受影响**。
6. **同一滑块在整体态 → `patternGroupTransform.scale`（已有）。**

**链路 B：在图案态换材质预设「钻石」**

1. 浮窗里点「图案材质」卡的「钻石」→ main `onPatternMat('B', 'diamond')`。
2. `B.material = 'diamond'`；`B.materialOverride = null`；`applyRegionTextures()` 重传 B 的 LUT（`regionize.regionLutPixels` 的槽 7 = `effectiveMaterial(B)`）；`sync()` 让 B 槽的 `uMat*` uniform 写入 `effectiveMaterial(B)`。
3. `updateMat()` 回填：徽标「材质：独立（钻石）」，`#sel-mat` = `diamond`，四个细调滑块 = `effectiveMaterial(B)` 的四个值。
4. **同一操作在整体态（浮窗里没有 `mat` 卡）→ 去「素材与参数 → 材质预设」同款卡**：`state.mat = PRESETS[value]`，所有 `item.material === null` 的图案在 `sync()` 时自然跟随。

**链路 C：图案态点「自动配色 · 中国风」**

1. `onAutoColor('C', 'china')` → 校验 `layerMode === 'pattern'` 且 `C.region` 存在。
2. `NS.colorize.colorize({ regions: C.regionGraph.regions, count: C.region.count, schemeId, seed: C.fill.auto?.seed ?? hash(B.svgSig) })` → `{ fills, variant, seed, sig }`。
3. `withHistory('自动配色 · 中国风', () => { C.fill.fills = fills; C.fill.auto = { schemeId, seed, variant, syncMat: prev?.syncMat ?? true, sig }; applyPaint(C); })`。
4. `applyPaint(C)`：`rasterizePaint(C.region, C.fill.fills, C.fill._paintBuf)` → 复用缓冲 → `uploadPatternTextures(C, idx)`（LUT 槽 7 = effective 或 gold，见 D7）→ `sync()`。
5. `updateFill()`：方案卡高亮、状态行「可填区域 12 个 · 已填 12 个 · 自动配色：中国风（均衡）」。
6. `Ctrl+Z` → main 的快照恢复（`restoreHistorySnapshot`，`js/main.js:1651`）恢复 `fill.fills` 与 `fill.auto` → `applyPaint` 全量 → 面板回填。

---

## 3. 数据契约（唯一真源）

### 3.1 接口（全量字段）

```ts
/* ===== 图案项（在 2026-11-29 一期契约上增量，★ = 本方案新增/变更） ===== */
interface PatternItem {
  id: string;
  name: string;
  source: 'local-upload' | 'raster-import' | 'ai-generate' | 'builtin-material';
  svgText: string;
  svgSig: string;
  transform: { x: number; y: number; scale: number; rotation: number };  // 已有
  visible: boolean;                                                      // 已有

  /* ★ 材质作用域：null = 跟随整体 state.mat；字符串 = 独立（值为 PRESETS 的 key） */
  material: 'copper' | 'silver' | 'gold' | 'platinum' | 'diamond' | 'hologram' | null;
  /* ★ 材质细调覆盖：null = 完全跟随（含"跟随"态继承整体细调）；非 null = 在与 material 解析结果上覆盖这四个通道 */
  materialOverride: { specular: number; metallic: number; roughness: number; shininess: number } | null;
  /* ★ 材质优先显式覆盖：undefined = 跟随整体（默认/不落盘）；true|false = 该项显式指定。本方案只读不写，保留给快照迁移 */
  matPriorityOverride?: boolean;

  /* ★ 纹路作用域：null = 跟随整体 state.tex；对象 = 独立（五字段全量，不做逐字段继承） */
  tex: null | { type: 0 | 1 | 2 | 3; scope: 0 | 1; density: number; depth: number; blur: number; angle: number; falloff: number };

  /* 填色（沿用一期形状，新增 auto / _paintBuf） */
  fill: {
    tool: 'off' | 'fill';
    color: string;                 // '#rrggbb' | 'none'
    fills: Record<string, string>; // 区域 id(1..N) → '#rrggbb'
    on: boolean;
    history: Array<{ id: number; prev: string | null }>;
    /* ★ 自动配色（每个图案只保留一套）：null = 无自动配色 */
    auto: null | { schemeId: 'china' | 'cyberpunk' | 'morandi' | 'macaron' | 'metal';
                   seed: number;            // 0..4294967295（FNV-1a 32 位无符号）
                   variant: 0 | 1 | 2;      // 0 原亮度 / 1 明度由远及近 / 2 色相轮转起点
                   syncMat: boolean;        // true = 区域材质跟随 effective 材质
                   sig: string; };          // colorizeSignature 结果，与派生参数比对
    _paintBuf: { pixels: Uint8Array; res: number } | null;  // ★ 计算缓存，不入快照/不序列化
  };

  region: RegionFillOut | null;    // 已有（regionFill.build）
  regionGraph: RegionizeOut | null;// 已有（regionize.build，提供 regions[].bbox/kind/areaPx 供配色使用）
  selection: { ids: Set<number>; hover: number }; // 已有
}

/* ===== 新增/变更的全局状态 ===== */
interface State {
  mat: Material;    // 整体材质（已有）
  tex: Tex;         // 整体纹路（已有）
  matPriority: boolean;  // 整体「材质优先」（已有语义不变）

  /* ★ 面板目标：图案态 = 该图案 id；整体态/base/文本 = null */
  editPatternId: string | null;

  /* ★ 图案层参数面板状态（唯一真源，可序列化） */
  patternPanel: {
    tab: 'compose' | 'fill';          // 当前子页签（整体态恒为 'compose'）
    slot: 'stash' | 'drawer';         // 四张图案卡当前挂载位置
    itemColor: Record<string, string>; // 每个图案各自的当前填色（id → '#rrggbb'|'none'），默认 '#c0392b'
    schemeId: 'china' | 'cyberpunk' | 'morandi' | 'macaron' | 'metal'; // 手工取色用的 swatch 页签，默认 'china'
    autoSig: string;                  // 自动配色 UI 的「已应用签名」镜像（仅显示用，真值在 item.fill.auto.sig）
  };
}
```

### 3.2 唯一编辑入口

| 语义 | 唯一入口（main.js 的 handlers / 内部函数） | 写哪些字段 |
| --- | --- | --- |
| 打开某层参数 | `onOpenLayerParams(id)`（已有，扩展图案 id） | `paramsLayerId`、`patternEditTarget`、`activePatternId`、`editPatternId` |
| 构图参数 | `onParam('patternOffsetX' \| 'patternOffsetY' \| 'patternScale' \| 'patternRotation', v)`（已有） | `editTargetTransform()` 分流 |
| 材质预设（整体） | `onParam('mat', key)`（已有） | `state.mat` |
| 材质预设（单项） | `onPatternMat(itemId, key \| null)`（新） | `item.material`、`item.materialOverride` |
| 材质细调 | `onParam('matSpecular'\|'matMetallic'\|'matRoughness'\|'matShininess', v)` → 按 `editTargetMaterial()` 分流 | `state.mat.*` 或 `item.materialOverride.*` |
| 纹路 | `onParam('texType'\|'texScope'\|'texDensity'\|…)` → 按 `editTargetTex()` 分流 | `state.tex.*` 或 `item.tex.*` |
| 作用域复位 | `onResetPatternMaterialScope(itemId)` / `onResetPatternTexScope(itemId)`（新） | `item.material = null; item.materialOverride = null` / `item.tex = null` |
| 子页签 | `onPatternPanelTab(tab)`（新，替代 `onParam('regionPickMode', …)`） | `patternPanel.tab`、`regionPickMode` |
| 当前填色 | `onPatternFillColor(hex)`（新，行为不变但落 `patternPanel.itemColor[itemId]`） | `patternPanel.itemColor[activeId]` |
| 填色工具 | `onFillTool(itemId, tool)`（签名扩展） | `item.fill.tool` |
| 填色拾取 | `onFillPick(ev)`（已有，目标改为 `editFillTarget()`） | `item.fill.fills` + `item.fill.auto = null` |
| 填色撤销/清空 | `onFillUndo(itemId?)` / `onFillClearAll(itemId, scope: 'item')`（签名扩展；本方案只有 'item'） | `item.fill.fills/history/auto` |
| 自动配色 | `onAutoColor(itemId, schemeId)`（新） | `item.fill.fills`、`item.fill.auto`（一次 `withHistory`） |
| 自动配色亮度走向 | `onAutoColorVariant(itemId, variant)`（新） | 同上（一次 `withHistory`） |
| 自动配色材质同步 | `onAutoColorMat(itemId, on)`（新） | `item.fill.auto.syncMat`（不进历史） |
| 取消自动配色 | `onCancelAutoColor(itemId)`（新） | `item.fill.auto = null`（fills 保留为手工值） |

> **约束**：以上之外不得有任何函数写 `item.material / item.tex / item.fill.auto`（`applyParam` 的 `mat`/`tex` 分支只能经 `editTargetMaterial()`/`editTargetTex()` 间接写）。

### 3.3 约束表

| 字段 | 约束 | 校验失败处理 |
| --- | --- | --- |
| `item.material` | `null` 或 ∈ `NS.materials.KEYS`（6 值） | 非法 → `null`（跟随整体），`console.warn` 一次 |
| `item.materialOverride.*` | 四项 ∈ 对应 `SLIDERS.mat[k]` 的 `[min,max]`；非数值 → 删除该键（回到跟随该通道） | clamp（复用 `NS.materials.sanitize` 的 RANGE） |
| `item.tex` | 存在时五字段齐全；范围同 `js/ui.js:57-63` 的 `SLIDERS.tex` | 缺字段 → 从 `state.tex` 补齐；越界 → clamp |
| `item.fill.auto.schemeId` | ∈ `NS.palettes.SCHEMES[].id` | 非法 → `auto = null`（并保留 fills） |
| `item.fill.auto.variant` | ∈ `{0,1,2}` | 非法 → 0 |
| `item.fill.auto.seed` | 整数 0..2^32−1 | 非法 → `hash(item.svgSig)` |
| `fill.fills` 的键 | 必须是 `region.ids` 中出现的 1..count；值是 `#rrggbb` | 无效键在 `rasterizePaint` 里被忽略（已有行为） |
| `editPatternId` | `null` 或存在于 `patternItems` | 悬空 → 置 `null` 并回退 `patternEditTarget='group'`（在 `openLayerParams`/`removePattern`/快照恢复三处统一做） |
| `patternPanel.tab` | ∈ `{compose, fill}`；`patternEditTarget === 'group'` 时强制 `'compose'` | 非法 → `'compose'` |
| `patternPanel.itemColor[id]` | `#rrggbb` 或 `'none'` | 非法 → `'#c0392b'` |
| 自动配色写入量 | 单次写入区域数 ≤ `region.count`（≤ 1024² 内识别出的区域数上限，历史观测 ≤ 120） | 超过 120 时 toast 警告（沿用 `js/main.js:2588` 的既有阈值） |

### 3.4 旧数据迁移

| 旧字段 | 新字段 | 规则 |
| --- | --- | --- |
| 旧快照 `params.patternItems[i]`（无 `material/tex/auto`） | `item.material = null`、`item.tex = null`、`item.fill.auto = null` | 读侧缺省即"跟随整体" → **旧快照载入后视觉与升级前逐像素一致**（因为升级前本来就是全局单例） |
| `state.matPriority`（全局 bool，已有） | `state.matPriority`（语义不变）+ `item.matPriorityOverride`（缺省 undefined） | 不改写任何值；新增字段只供回读 |
| `state.regionPickMode`（已有 bool） | `patternPanel.tab`（主真源）+ `regionPickMode`（派生镜像） | 载入时 `regionPickMode=true` 且 `patternEditTarget==='item'` → `tab='fill'`，否则 `'compose'`；此后 `tab` 单向驱动 `regionPickMode` |
| 无 `patternPanel` 的旧 state | `defaultState().patternPanel` | 缺省全量；`itemColor` 初始化为 `{}`（首次读取时补 `'#c0392b'`） |
| 旧 `PatternItem`（一期无 `material` 字段） | 同上 | `buildPatternItem`（`js/main.js:2564-2593`）新增三个字段的初始化 |
| 快照 `captureParams`（`js/main.js:240-274`） | 增加 `material/materialOverride/tex/fill.auto/syncMat` | 序列化时 `auto` 整个对象落盘；`_paintBuf` **不**落盘 |
| 历史快照 `captureHistorySnapshot`（`js/main.js:1621-1630`） | patterns[i] 增加 `material/materialOverride/tex` 与 `fill.auto` | 撤销自动配色与材质切换都必须能还原 |

---

## 4. 关键管线/流程

### 4.1 打开图案项参数浮窗

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 点击图案卡「参数」 | `layer-stack.js` 新增 `.layer-params-btn`（同文本层胶囊），`stopPropagation` 防触发卡片选中 | 按钮渲染失败 → 卡片点击仍可选中（`onSelectPattern` 独立） |
| 2 | main 分流 | `openLayerParams(id)`：`id` 命中 `patternById` → 图案分支；`'pattern'` → 整体分支；`'base'` → 底板分支 | id 不存在 → `closeLayerParams()` |
| 3 | 写面板状态 | `editPatternId = id`；`patternEditTarget='item'`；`activePatternId=id`；`patternPanel.tab='compose'`；`regionPickMode=false` | 无 SDF 的新图案 → 允许打开（构图表单可用，填色页签显示"区域识别中"） |
| 4 | ui 迁移节点 | `moveParamsToSlot('pattern:' + id)`：`shape`+`fill` → slot；`mat`+`tex` → stash | slot 不存在 → 直接 return（不抛错） |
| 5 | 回填 | `updateTransforms()`、`updateFill()`、`updatePatternScopeBadges()` | 任一回填抛错 → `try/catch` 记录并继续（不得让面板不出现） |

### 4.2 材质 / 纹路作用域解析与下发

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 解析 | `effectiveMaterial(item)`：`base = item.material ? PRESETS[item.material] : state.mat`；有 `materialOverride` 时四通道覆盖；再 `NS.materials.sanitize` | `item.material` 非法 → 回落 `state.mat` |
| 2 | 预览下发 | `syncPatterns()`（`js/main.js:2651`）把 `{ item: world, mat: effectiveMaterial(it), tex: effectiveTex(it) }` 传给 `syncUniforms` | `effectiveMaterial` 抛错 → 用 `state.mat`，且 console.warn 一次性 |
| 3 | 导出下发 | `exporter.js:444` 同口径（同一 `mat/tex` 覆盖） | 同上 |
| 4 | 区域 LUT | `regionLutPixels(rg, effectiveMaterial(item), colorizeMat)` 的槽 7 = 该图案材质（槽 7 已是 INHERIT 语义） | LUT 生成失败 → 槽 7 写 `state.mat` |
| 5 | 文本层不受影响 | 文本 LUT 仍用 `state.mat`（`applyRegionTextures` 的 `setTextRegionLut` 参数不变） | — |
| 6 | 面板回填 | `updateMat()`/`updateTexVisibility()` 读 `editTargetMaterial()`/`editTargetTex()`；徽标显示"跟随整体（铜）/ 独立（钻石）" | 无目标 → 读整体 |

### 4.3 自动配色（一键填色）

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 前置校验 | `layerMode==='pattern'` 且目标图案有 `region.count > 0` 且 `regionGraph` | 无区域 → toast「该图案没有可填的封闭区域」，不写模型 |
| 2 | 取 seed | `seed = item.fill.auto?.seed ?? hashSeed(item.svgSig)` | hash 失败 → `0x5EED` |
| 3 | 生成候选 | `NS.colorize.colorize({regions, count, schemeId, seed})` → V0/V1/V2 三候选，`pickVariant` 选一个 | 返回 null（count=0）→ toast 不写 |
| 4 | 写入模型（1 条历史） | `withHistory('自动配色 · ' + 方案名, () => { fills = cand.fills; auto = {…, sig}; }, { merge:false })` | 抛错 → 模型不变，toast 报错 |
| 5 | 重绘与上传 | `applyPaint(item)`：`rasterizePaint(…, item.fill._paintBuf)` 复用缓冲 → `uploadPatternTextures` | `rasterizePaint` 返回 null → `fill.on=false`，画布不加填色（不崩） |
| 6 | 回填面板 | `updateFill()`：方案卡高亮 + 状态行 + 「清除填色」可用 | — |

### 4.4 自动配色失效与重套（`sig` 机制）

| 触发 | 行为 |
| --- | --- |
| 换方案卡 | 重算候选 → 覆盖 `fills` + `auto`（1 条历史） |
| 换亮度走向 | `variant` 指定候选（V0/V1/V2）→ 重算 `fills`（1 条历史） |
| 手工填色一个区域（`onFillPick`） | `auto = null`（自动配色被显式取消，面板第 6 行降为「手工填色」提示）；`fills` 保留 |
| `onCancelAutoColor` | `auto = null`，`fills` 保留（视觉不变，只是不再被识别为自动配色） |
| 图案重新导入/替换（`replacePattern`） | 新 item 的 `auto` 天然为 `null` |
| `sig` 不匹配（例如快照/历史恢复后区域图重建导致 `count` 变化） | 面板显示「自动配色需重新套用」+ 方案卡不再高亮；**不自动写模型**（避免载入旧档时产生意外写入） |
| 整体材质切换（与其他图案） | `syncMat===true` 的图案在 `sync()` 时 LUT 槽 7 变化即自动跟随，**不产生历史记录** |

### 4.5 任何一步异常都不得白屏

统一约定：面板回填、徽标刷新、缩略图、LUT 生成、自动配色候选生成**全部**包 `try/catch`，异常只 `console.warn` + 面板降级（按钮禁用 / 文案"暂不可用"），主链路（画布预览）继续跑。

---

## 5. 逐项落地

### 5.1 P0-1 数据契约与纯函数层（G3 的底座）

- **目标**：`PatternItem` 增加 `material/materialOverride/tex/fill.auto`；新增 `js/colorize.js` 纯函数模块；`region-fill.rasterizePaint` 支持复用缓冲；`main.js` 提供 `effectiveMaterial/effectiveTex`。
- **根因**：`js/main.js:2564-2593` 的 `buildPatternItem` 未初始化这三类字段；`js/region-fill.js:157-208` 每次新建 `Uint8Array(n*4)` 且 `slice()` 一份快照；无任何配色算法模块。
- **改动**：
  1. `js/main.js` `buildPatternItem` 增加 `material: null, materialOverride: null, tex: null`，`defaultFill()`（`js/main.js:170`）增加 `auto: null, _paintBuf: null`。
  2. `js/main.js` 新增 `effectiveMaterial(item)`、`effectiveTex(item)`、`editTargetMaterial()`、`editTargetTex()`、`editFillTarget()`、`hashSeed(svgSig)`。
  3. `js/colorize.js` 新增（纯函数，见 [`03-auto-colorize.md`](03-auto-colorize.md) §2）。
  4. `js/region-fill.js` `rasterizePaint(region, fills, reuse)`：`reuse` 命中同尺寸时 `pixels.fill(0)` 后复用；外扩仍用一份快照（可复用的同尺寸快照缓存）。
  5. `index.html` 在 `js/palettes.js` 之后插入 `<script src="js/colorize.js" …>`；`main.js` `moduleSpec()`（`js/main.js:3341-3355`）增加 `['colorize', () => !!(NS.colorize && typeof NS.colorize.colorize === 'function')]`。
- **失败/降级**：`colorize.js` 缺失 → `moduleSpec` 点名，启动期提示"JS 模块加载失败"，不进入 `NS.x.init` 裸调用（沿用 `js/main.js:3399` 已有机制）。
- **验收**：S13；`node test-auto-color.cjs` 全绿。

### 5.2 P0-2 面板状态收口与入口扩展

- **目标**：面板目标与页签状态只有一个真源；图案卡提供参数入口。
- **根因**：
  - 填色模块级状态在 `js/ui.js:2304-2306`（`currentSchemeId` 闭包）与 `js/ui.js:2282-2285`（初值取 `activePattern()`），切图案时"当前颜色/方案"会串。
  - 页签切换只写 `regionPickMode`（`js/ui.js:2264-2276`），而"当前页签"本身无真源，`showLayerParams` 无法知道该展开哪个。
  - 图案卡（`js/layer-stack.js:376-424`）没有「参数」按钮。
- **改动**：
  1. `defaultState()` 增 `editPatternId: null` 与 `patternPanel: { tab:'compose', slot:'stash', itemColor:{}, schemeId:'china', autoSig:'' }`。
  2. `openLayerParams(id)`（`js/main.js:1090`）三分支；图案分支写 §3.2 的四个字段；关闭时 `editPatternId = null`。
  3. `layer-stack.js` `makePatternItemCard` 增 `.layer-params-btn`（`handlers.onOpenLayerParams(p.id)`）；`render()` 时把 `st.paramsLayerId === p.id` 映射成卡片 `params-open` 类。
  4. `ui.js` `showLayerParams(id)` 分支：`'base'` / `pattern:<itemId>` / `'pattern'`，调用新的 `moveParamsToSlot`。
  5. `ui.js` 子页签改为读写 `handlers.onPatternPanelTab`，不再直接 `onParam('regionPickMode')`；`regionPickMode` 由 main 在 `onPatternPanelTab` 内派生。
- **失败/降级**：图案在浮窗打开期间被删除 → `removePattern`（`js/main.js:202`）内若 `editPatternId === id` 则自动 `closeLayerParams()`。
- **验收**：S1、S2、S11。

### 5.3 P1-1 渲染与导出按项下发材质/纹路（G4/G5）

- **目标**：每个图案槽用自己的人生效材质/纹路渲染；导出一致。
- **根因**：
  - `js/shader.js:155-186` 只从 `st.mat` / `st.tex` 取值，`opts.item` 仅用于 `transform`、`fill`、`region`。
  - `js/main.js:2665` 只传 `{ item: world, base }`。
  - `js/exporter.js:444` 同上。
  - `js/regionize.js:425-434` 的 LUT 槽 7 只拿 `liveMat`（全局），图案级材质无法进区域着色路径。
  - `uMatPriority` 从 `st.matPriority` 单一取值（`js/shader.js:200`）。
- **改动**：
  1. `js/shader.js` `syncUniforms`：`const M = opts.mat || st.mat;` `const T = opts.tex || st.tex;`；`u.uMatPriority` 改 `opts.matPriority != null ? (opts.matPriority ? 1 : 0) : (st.matPriority ? 1 : 0)`。
  2. `js/main.js` `syncPatterns()`：传 `{ item: world, base: state.baseSdf, mat: effectiveMaterial(it), tex: effectiveTex(it), matPriority: effectiveMatPriority(it) }`。
  3. `uploadPatternTextures`（`js/main.js:2631`）：`tex.lutOut = NS.regionize.regionLutPixels(item.regionGraph, effectiveMaterial(item), colorizeMatOf(item))`。
  4. `js/regionize.js` `regionLutPixels(rg, liveMat, colorizeMat)`：新增第 3 参写入 **槽 8**（`LUT_COLORIZE_SLOT = 8`）；`writeLutSlot(px, 8, colorizeMat || liveMat)`。
  5. `js/exporter.js:444`：同口径传 `mat/tex/matPriority`；导出槽的 LUT 生成处（`js/exporter.js` 内 `regionLutPixels` 调用）同步加 `colorizeMat`。
  6. `index.html` 片元：新增 `uniform float uColorizeOn;`；`texelToMat` 调用处（区域材质路径）按 `uColorizeOn > 0.5 ? 8.0 : 7.0` 选 INHERIT 槽；`createUniforms` 增 `uColorizeOn: 0`。
  7. `js/shader.js`：`u.uColorizeOn = (item && item.fill && item.fill.auto && item.fill.auto.syncMat) ? 1 : 0`。
- **失败/降级**：`effectiveMaterial` 异常 → `state.mat`；`colorizeMat` 生成异常 → 传 `null`（回落槽 7 = 该图案材质）。
- **验收**：S5–S9、S15、S17。

### 5.4 P1-2 材质/纹路参数的读写分流（G4/G5 的写侧）

- **目标**：`applyParam` 的材质/纹路分支按「编辑目标」落盘。
- **根因**：`js/main.js:2305-2338` 的 `mat`/`matPriority`/`matSpecular|Metallic|Roughness|Shininess`/`texType`/`texScope` 全部无条件写 `state.*`。
- **改动**：
  1. `editTargetMaterial()`：图案态且 `editPatternId` 命中 → 返回 `{ item }`；否则 `{ global: true }`。
  2. `case 'mat'`：整体 → 现有逻辑；图案态不会走到这里（浮窗无 `mat` 卡），但保留兜底：按图案写 `item.material = key`。
  3. `case 'matSpecular' … 'matShininess'`：整体 → 写 `state.mat[k]`；图案态 → `item.material = item.material || (state.mat.key)`（显式化，避免"只覆盖细调却仍显示跟随"的歧义）并写 `item.materialOverride[k] = v`。
  4. `case 'texType'|'texScope'|'texDensity'…`：整体 → `state.tex`；图案态 → `item.tex = {...effectiveTex(item), [k]: v}`（首次写入即快照全量，避免后续整体变化"半跟随"）。
  5. 新增 `case 'matPrioritySingle'`？**不新增**：整体开关继续写 `state.matPriority`（D6）。
- **失败/降级**：无 `editPatternId` 但有 `patternEditTarget==='item'` → 回落 `activePattern()`，保证行为不比现在差。
- **验收**：S5–S9。

### 5.5 P2-1 填色板块迁移（G1/G2）

- **目标**：填色只存在于图案项参数浮窗；整体浮窗不再出现。
- **根因**：
  - `index.html:1051-1089` 把「构图」与「区域填色」都放在 `data-panel="shape"` 里；`js/ui.js:1861` 的 `LAYER_PARAM_PANELS.pattern = ['shape','region','mat','tex']` 让 `shape`（连同 `#fill`）出现在整体浮窗。
  - 六个填色 handler（`js/main.js:2979-3050`）只读 `activePattern()`。
  - `js/main.js:3005-3006` 的 `onFillPick` 在 `onCanvasPick` 里"点画布先命中再填色"，命中项可能是别的图案。
- **改动**：
  1. `index.html`：把 `#fill` 从 `data-panel="shape"` 内移出，成为独立的 `<details class="sec" data-panel="fill" id="fill-panel">`；`#shape-tabs` 的两个按钮加 `id="shape-tab-compose"` / `id="shape-tab-fill"`。
  2. `js/ui.js` `LAYER_PARAM_PANELS.pattern` 改为 `['shape','mat','tex']`（`fill` 不属于整体）。
  3. `moveParamsToSlot` 三分支：`pattern:<itemId>` → `[shape, fill]`；`pattern` → `[shape, mat, tex]`；其他同现状。
  4. `updateFill()`（`js/ui.js:1068`）改读 `editFillTarget()`（经 `handlers.getEditFillTarget()`），并把 `disabled` 条件从"`layerMode==='pattern'`"改为"面板目标是某个图案项"。
  5. `js/main.js` 六个 handler 改为带 `itemId` 的明确目标；`onFillPick` 目标 = `editFillTarget()` 而非画布命中项；`onCanvasPick`（`js/main.js:3059-3069`）在填色工具开启时**不**改变 `editPatternId`（只提示"当前填色对象：图案·2"一次）。
  6. 整体态若 `patternPanel.tab === 'fill'` → 强制 `'compose'`（约束表已定）。
- **失败/降级**：目标图案无 `region` → 填色按钮禁用 + 状态行"当前图案没有可填的封闭区域"（沿用现有文案 `js/ui.js:1099`）。
- **验收**：S1、S2、S10、S11。

### 5.6 P2-2 构图与填色合并为一个子页签组（G1 的版式）

- **目标**：图案态浮窗里「构图」与「填色」是两个页签而不是两张折叠卡。
- **根因**：`#shape-tabs` 的显隐逻辑绑在 `#shape-compose-body` 与 `#fill` 两个兄弟节点上（`js/ui.js:2261-2277`），而 `#fill` 现在要独立成卡。
- **改动**：
  1. `index.html` 中 `#fill` 卡**内含** `#shape-tabs`？——否。改为：`#shape-tabs` 保留在 `#shape` 卡内，但**页签内容**跨节点：`#shape-compose-body` 与 `#fill` 由同一 `patternPanel.tab` 驱动显隐，浮窗打开时把 `#fill` **视觉上紧随** `#shape` 之后（同为 slot 子节点），并在 `#shape` 卡显示页签条、`#fill` 卡隐藏自己的 `summary` 标题（`data-tab-owner` 标记）。
  2. `js/ui.js` 新增 `applyPatternPanelTab(tab)`：切换 `#shape-compose-body`/`#fill` 的 `display`，同步页签 `active` 类，面板目标为整体时禁用并隐藏 `fill` 页签按钮。
  3. `regionPickMode` 由 `main.onPatternPanelTab` 单向下发。
- **失败/降级**：`#fill` 卡找不到 → 只在 `#shape` 内显示构图，填色页签按钮 disabled + title 提示"填色卡未加载"。
- **验收**：S2（整体态）与 S1（图案态）+ 演示脚本第 3:00 行。

### 5.7 P2-3 作用域徽标与复位（G6）

- **目标**：用户一眼看出当前调的是"整体"还是"独立"，并能一键回跟随。
- **根因**：现状 `#edit-target-hint`（`index.html:1063`）只说"作用于：图案·N"，没有说明材质/纹路是独立的还是跟随的。
- **改动**：
  1. `index.html`：`#shape` 卡顶部加 `#pattern-scope-hint`（「作用于：图案层整体 / 图案 · 2」）；`#mat`、`#tex` 卡顶部各加 `#mat-scope-badge`、`#tex-scope-badge`（「材质：跟随整体（黄金）」/「独立（钻石）」+ 一个 `.scope-reset` 按钮）。
  2. `js/ui.js` 新增 `updatePatternScopeBadges()`：从 `handlers.getEditTargetMaterialInfo()` 取 `{ scope, label }`；`updateTransforms()` 末尾调用。
  3. 复位按钮 → `handlers.onResetPatternMaterialScope(id)` / `onResetPatternTexScope(id)`，写后 `sync()` + `applyRegionTextures()`。
  4. `css/style.css` 新增 `.scope-badge`、`.scope-badge.independent`、`.scope-reset`。
- **失败/降级**：徽标取不到信息 → 显示「材质：跟随整体」。
- **验收**：S5、S7、S9。

### 5.8 P3-1 自动配色算法（G7）

- **目标**：一键把方案铺满该图案全部可填区域，确定、稳定、好看。
- **根因**：无任何配色算法；现有 `#fill-swatches` 只做"点色块改当前色"（`js/ui.js:2308-2323`）。
- **改动**：`js/colorize.js` 新增（完整规格见 [`03-auto-colorize.md`](03-auto-colorize.md)）：
  - `colorizeSignature({svgSig, count, schemeId, seed})` → `string`
  - `colorize(params)` → `{ fills, variant, seed, sig, scores } | null`
  - `pickVariant(scores)` → `0|1|2`
  - `applyScheme(schemeColors, regions, opts)` → `Record<string,string>`
- **失败/降级**：见 §4.3 第 3 步。
- **验收**：S12、S13、S14。

### 5.9 P3-2 自动配色 UI 与接线（G7/G8）

- **目标**：图案态填色页签内可见可点；不污染其他图案。
- **改动**：
  1. `index.html` `#fill` 卡在 `#btn-fill-tool` 之上加「一键自动配色」区：5 个方案卡（`#auto-color-schemes`）、3 个亮度走向按钮（`#auto-color-variants`）、`#chk-auto-color-sync-mat`（「同步全局材质」，默认勾选）、`#btn-auto-color-cancel`。
  2. `js/ui.js` 新增 `updateAutoColor()`：方案卡高亮 = `auto.schemeId` 且 `sig` 匹配；亮度按钮高亮 = `auto.variant`；同步开关 = `auto.syncMat`；`sig` 不匹配时显示「自动配色需重新套用」。
  3. 点击 → `handlers.onAutoColor(id, schemeId)`；亮度 → `handlers.onAutoColorVariant`；开关 → `handlers.onAutoColorMat`；取消 → `handlers.onCancelAutoColor`。
  4. `applyPaint()` 与 `uploadPatternTextures` 改成按 item 传参（`applyPaint(item)`），自动配色后只重传该项纹理 + 该槽 LUT。
- **失败/降级**：`NS.colorize` 缺失 → 「一键自动配色」区整体隐藏（其余填色功能可用）。
- **验收**：S12、S15、S16。

### 5.10 P4 闭环

- **目标**：测试、文档、帮助文案、快照/历史路径全部同步。
- **改动**：新增 `test-pattern-scope.cjs`、`test-auto-color.cjs`、`test-fill-migration.cjs`；改写 `test-mat-priority.cjs` §4/§5 两段；更新 `js/help.js` 的 `shape`/`fill`/`mat`/`tex` 四条；更新 `README.md` 与 `plan/2026-11-30_图案层二期补齐/00-master.md` 的"后续"标注（避免下一任误以为填色仍在整体卡）。
- **验收**：S18 + 04 册第 1 章全绿。

---

## 6. 测试矩阵

| 类型 | 覆盖 | 工具/命令 | 通过标准（数字） | 频率 |
| --- | --- | --- | --- | --- |
| 纯函数单测 | `colorize`/`colorizeSignature`/`pickVariant`/`applyScheme` | `node test-auto-color.cjs` | ≥ 22 条断言全绿；同输入两次 `fills` 深等；`fills` 键数 = `region.count` | 每次改 |
| 运行时单测 | `effectiveMaterial/effectiveTex`、`applyParam` 分流、`editFillTarget`、`openLayerParams` 三分支 | `node test-pattern-scope.cjs`（vm 装载 main.js 纯函数区段 + 桩） | ≥ 18 条断言全绿 | 每次改 |
| 静态契约 | 卡归属（`shape/fill` 只在图案浮窗；`mat/tex` 只在整体浮窗）、页签禁用、`regionPickMode` 单向派生 | `node test-fill-migration.cjs` | ≥ 14 条断言全绿 | 每次改 |
| 回归 | 既有 60 文件 | `Get-ChildItem test-*.cjs \| ForEach-Object { node $_.Name }` | 0 失败 | 每次改 |
| 导出 parity | 基准样例 + 自动配色 + 1 个独立材质图案 | `node scripts/ui-smoke.mjs`（扩展 3 个用例） | 预览 vs 导出 SSIM ≥ 0.99 | P4 阶段门 |
| 手测 | S1–S17 演示脚本 | 浏览器（`plan/2026-12-01_单图案填色与自动配色方案/04-tests-dod.md` §4） | 逐条肉眼 + 控制台 0 error | 交付前 |

---

## 7. 性能预算

| 场景 | P50 | P95 | 测量点 | 判定规则 |
| --- | --- | --- | --- | --- |
| `colorize` 单图案（12 区域，1024² 区域图） | < 12ms | < 30ms | `NS.colorize.colorize` 内部 `performance.now()` | 超 1.2 倍判定失败 |
| `colorize` 单图案（120 区域，碎屑最多的素材） | < 40ms | < 90ms | 同上 | 同上 |
| `rasterizePaint`（复用缓冲，12 区域已填） | < 6ms | < 14ms | `applyPaint` 计时 | 超 16ms 视为掉帧 |
| `rasterizePaint`（新建缓冲，N=20 全量重传） | < 120ms | < 260ms | `applyRegionTextures` 计时 | 超 1.2 倍判定失败 |
| 图案态切「构图/填色」页签 | < 16ms | < 40ms | `applyPatternPanelTab` 计时 | 超 16ms 视为掉帧 |
| 面板滑块拖动（材质细调，图案态） | < 4ms | < 8ms | `updateTransforms`+`updateMat` 计时 | 超 16ms 视为掉帧 |
| 单个图案材质切换的全链路（含 LUT 重传） | < 20ms | < 50ms | `onPatternMat` 全程 | 超 1.2 倍判定失败 |

> 当前基线：【事实】`rasterizePaint` 一次 1024² 遍历 104.8 万像素 + 1px 外扩，在测试机上约 8–15ms（`js/region-fill.js:157-208` 的循环体为纯数组读写）；本方案新增的复用缓冲只是去掉 GC，不改变复杂度。
> 规则：P95 超 1.2 倍必须在该阶段门的评审记录里写明原因与降级方案；未写明即阻断。

---

## 8. 风险登记册

| 编号 | 风险 | P | I | 分数 | 触发信号 | 缓解 | 兜底 | Owner |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| R1 | 参数卡 DOM 借用导致"同一控件出现在两处"或事件重复绑定 | 中 | 高 | 9 | 改整体滑块却动了单项；或某控件失效 | 唯一实例 + `moveParamsToSlot` 三分支全覆盖（不许 clone、不许 `innerHTML`） | 单测 `test-fill-migration.cjs` 断言四卡的"唯一性" | 交互 |
| R2 | `test-mat-priority.cjs` 源码级断言因逐图案化变红，被误判为回归 | 高 | 低 | 3 | CI 红但行为正确 | 04 册 §2.1 给出改写后的完整断言清单，随本方案同批提交 | 断言改成"行为断言"（读 `effectiveMatPriority`）而非正则匹配源码 | QA |
| R3 | 自动配色"好看"的主观性导致验收不可判定 | 中 | 中 | 6 | 评审时"我觉得不好看" | 把主观拆成 3 条可测量：①相邻区域 ΔE00 ≥ 8 的比例 ≥ 70% ②同色相邻对数 = 0（相邻区域不重复取色）③单次点击 ≤ 每图案 120 区域全部上色 | 保留"亮度走向"三档让用户自己调 | 算法 |
| R4 | 快照/历史遗漏 `material/tex/auto`，撤销后串味 | 中 | 高 | 9 | 撤销一步后某图案材质跳变 | §3.4 迁移表逐字段列出；`captureHistorySnapshot`/`captureParams` 成对改动 | 恢复后强制 `applyRegionTextures()` 全量重传 | 模型 |
| R5 | `region.count` 与 `regionGraph.regions` 数量不一致导致配色漏填 | 低 | 中 | 2 | 状态行显示"已填 10 / 可填 12" | `colorize` 的循环上界取 `count`，`regionGraph` 缺项时用 `id % 7` 兜底 | 面板黄色提示"当前图案存在未登记区域" | 算法 |
| R6 | 逐图案材质让 GPU LUT 纹理每个图案一份，显存线性增长 | 低 | 中 | 2 | N=20 时上下文丢失 | LUT 仅 256×2 RGBA8 = 2KB/图案，20 个 = 40KB（可忽略）；仍以 `MAX_PATTERNS=20` 硬上限保护 | 超限拒绝追加（已有） | 渲染 |
| R7 | 页签合并后老用户找不到区域拾取模式 | 中 | 中 | 6 | 反馈"选不中区域了" | 「填色」页签即拾取模式（`regionPickMode` 派生）；`help.js` 与 `README` 同批更新 | 填色工具开启时也能拾取区域（两条路径并存） | 交互 |
| R8 | 图案态切"独立材质"后，用户以为整体也变了 | 中 | 低 | 2 | 反馈"别的图案没变" | 徽标「材质：独立（钻石）」+ 复位按钮；切换时 toast「已仅对该图案生效」 | 右键菜单「材质跟随整体」 | 交互 |

> 分数 ≥ 6（R1/R3/R4/R7）在对应阶段门必须复核缓解是否落地。

---

## 9. DoD 与阶段门

**通用 DoD**

1. 每条改动有对应断言（单测或静态契约断言），并能在 `node test-*.cjs` 里复现；
2. `node --check js/*.js` 之外的模块级检查：`test-boot-smoke.cjs` 必须绿（脚本顺序、`NS.*` 覆盖、`moduleSpec`）；
3. 旧数据可迁移：旧快照载入后视觉与升级前一致（04 册 §3 的"零变化"用例）；
4. 无死代码：`LAYER_PARAM_PANELS.pattern` 不含 `fill`；`ui.js` 无残留 `currentSchemeId` 闭包状态；`onFillPick` 无"按画布命中项填色"分支；
5. 文档同步：本方案 00–04 与 `js/help.js`、`README.md`、`plan/2026-11-30_图案层二期补齐/00-master.md` 的 Q1 结论一致；
6. 截图/数字证据写进提交说明（面板两张态各 1 张、自动配色前后各 1 张、SSIM 数字）。

| 门 | 必须通过 | 阻断条件 | 签字 |
| --- | --- | --- | --- |
| G-P0 契约 | `test-auto-color.cjs`、`test-pattern-scope.cjs` 全绿；`test-boot-smoke.cjs` 绿 | 新增字段未初始化 / `moduleSpec` 缺 `colorize` | 主控 |
| G-P1 渲染 | S5–S9、S15、S17 | 任一图案的材质/纹路未独立生效，或导出与预览不一致（SSIM < 0.99） | 主控 + 渲染 |
| G-P2 面板 | S1–S4、S10–S11 | 填色仍在整体浮窗 / 页签状态串图案 / 填色写到命中项 | 主控 + 交互 |
| G-P3 自动配色 | S12–S14、S16 | 一键未铺满全部可填区域 / 不可撤销 / 每次结果不同 | 主控 + 算法 |
| G-P4 闭环 | S18 + 第 6 章全绿 | 任一回归 | 主控 + QA |

---

## 10. 演示脚本

| 时间 | 动作 | 预期 | 失败兜底 |
| --- | --- | --- | --- |
| 0:00 | 起后端 `node server/server.js`，打开页面，从素材栏导入 `honor`/`plant`/`books` 各 1 个 | 画布 3 个图案，侧栏「图案层」下 3 张卡片 | 查 `state.patternItems.length` |
| 0:30 | 点「图案层」卡上的「参数」 | 浮窗三张卡：构图与填色（只有"构图"页签）、材质预设、程序化纹路；**没有"填色"页签** | 查 `#shape-tab-fill.offsetParent === null` |
| 1:00 | 整体态拖「图案缩放」到 1.5 | 三个图案一起放大 | 查 `patternGroupTransform.scale` |
| 1:20 | 整体态把材质换成「铜」 | 三个图案一起变铜色 | 查 `effectiveMaterial(A/B/C).key === 'copper'` |
| 1:50 | 点第 2 张图案卡上的「参数」 | 浮窗只有两张卡：构图与填色、填色（页签「构图/填色」可点）；材质/纹路卡消失 | 查 `.lpd-body [data-panel]` |
| 2:10 | 图案态拖「图案缩放」到 0.8 | 只有第 2 个图案缩小 | 查 `B.transform.scale` |
| 2:30 | 图案态切「填色」页签，点「填色」，在画布上点第 2 个图案的 2 个封闭区域 | 只有第 2 个图案出现 2 块色，状态行「已填 2 个」 | 查 `B.fill.fills` 键数 |
| 2:50 | 点「一键自动配色 · 中国风」 | 第 2 个图案所有可填区域一次性上色；状态行「自动配色：中国风（均衡）」 | 查 `fillCount === region.count` |
| 3:00 | 点亮度走向「更深」 | 整体变深但仍是中国风色相 | 查 `auto.variant === 2` |
| 3:10 | 按 `Ctrl+Z` 两次 | 依次回到"更深"之前与配色之前（手工的 2 块色仍在） | 查 history 长度与 `fillCount` |
| 3:20 | 再点「一键自动配色 · 赛博朋克」，然后取消勾选「同步全局材质」 | 配色不变；随后在整体态把材质换成「铂金」→ 第 2 个图案配色不变，其余图案变铂金 | 查 `auto.syncMat === false` 与各图案 LUT 槽 8 |
| 3:40 | 图案态把材质设成「钻石」，看徽标 | 徽标「材质：独立（钻石）」；其余图案仍是铂金 | 查 `B.material === 'diamond'` |
| 3:55 | 点徽标旁「跟随整体」 | 徽标变「跟随整体（铂金）」，第 2 个图案外观回到铂金 | 查 `B.material === null` |
| 4:10 | 点「导出图片」 | 正常出图；与预览 SSIM ≥ 0.99 | 查 console 无 error |

---

## 11. 交付物清单

| 交付物 | 计划路径 | Owner | 验收 |
| --- | --- | --- | --- |
| 数据契约字段与迁移 | `js/main.js`（`buildPatternItem`/`defaultFill`/`defaultState`/`captureParams`/`captureHistorySnapshot`） | 模型 | S5/S8 + 04 册 §3 |
| 作用域解析 | `js/main.js`（`effectiveMaterial`/`effectiveTex`/`editTargetMaterial`/`editTargetTex`/`editFillTarget`/`hashSeed`） | 模型 | S5–S9 |
| 渲染分流 | `js/shader.js`、`js/main.js`、`js/exporter.js`、`js/regionize.js`、`index.html`（片元） | 渲染 | S15/S17 |
| 面板迁移 | `index.html`、`js/ui.js`、`js/layer-stack.js`、`css/style.css` | 交互 | S1–S4/S10/S11 |
| 自动配色算法 | `js/colorize.js`（新）、`index.html`（脚本引入） | 算法 | S12/S13 |
| 自动配色 UI | `index.html`、`js/ui.js`、`css/style.css` | 交互 | S12/S14/S16 |
| 测试 | `test-auto-color.cjs`、`test-pattern-scope.cjs`、`test-fill-migration.cjs`（新）；`test-mat-priority.cjs`（改写） | QA | 第 6 章 |
| 帮助与文档 | `js/help.js`、`README.md`、`plan/2026-11-30_图案层二期补齐/00-master.md`（Q1 补记） | 交互 | DoD 第 5 条 |
| 本方案 | `plan/2026-12-01_单图案填色与自动配色方案/` | 主控 | 本册 DoD |

---

## 附：待确认

| # | 事项 | 当前默认（未拍板前按此执行） | 拍板人 |
| --- | --- | --- | --- |
| Q1 | 「材质优先」是否允许逐图案独立 | **不允许**：整体一个开关（D6），图案态只读显示「按整体：已开/已关」+「重置」 | 主控 |
| Q2 | 构图滑块（位置/缩放/旋转）是否需要"单项改完是否跟随整体再变化"的继承关系 | **不继承**：单项值是"在整体之上的相对量"，整体再缩放时单项位置仍随整体放大（现状 `compositeTransform` 语义，不改） | 主控 |
| Q3 | 自动配色的亮度走向是否命名"均衡/更浅/更深" | **采用**该三命名；文案可在评审时调整，语义（V0/V1/V2）不变 | 主控 |
| Q4 | 自动配色是否需要在整体态提供"全部图案一键配色" | **不做**（本次只做图案项；整体是"构图"语义，不含填色） | 主控 |

> **未拍板不影响开工**：以上四项的"当前默认"均已写入契约，实现方不得自行改默认值。

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-01 | 初稿：三条需求拆成 G1–G9；确立 12 条设计决策（D1–D12）；数据契约、5 条管线、10 项落地、测试矩阵、性能预算、8 条风险、5 个阶段门、演示脚本 |
