# 多角色分工与接口契约

> 目的：让本方案变成多个可并行、可评审、可交接的角色产物。
> 冻结原则：**接口先冻结，实现各自独立**；每天一次 15 分钟短同步，只对接口与阻塞。
> 范围：只写"谁做什么、接口长什么样、谁签字"；业务细节见 00–04。

---

## 1. 角色与交付物

| 角色 | 代号 | 负责 | 交付物 | **不负责** |
| --- | --- | --- | --- | --- |
| 主控/架构 | ARCH | 决策基线、契约冲突裁决、阶段门签字、`sig` 版本号裁定 | 本方案维护、ADR、验收结论 | 具体编码 |
| 模型 | MODEL | `PatternItem` 新字段、迁移、解析函数、`applyParam` 分流、快照/历史 | `js/main.js`（契约区段） | DOM、GLSL、配色算法 |
| 渲染 | GFX | 逐图案材质/纹路下发、LUT 槽 7/8、片元、导出 parity | `js/shader.js`、`js/exporter.js`、`js/regionize.js`、`index.html` 片元 | 面板、`main.js` 业务路由 |
| 交互 | UI | 四卡归属、页签状态机、图案卡参数入口、徽标、自动配色区、文案 | `index.html`（面板区）、`js/ui.js`、`js/layer-stack.js`、`js/help.js`、`css/style.css` | 算法、渲染、模型字段语义 |
| 算法 | ALGO | `js/colorize.js`、冻结样例、`pickVariant`、性能 | `js/colorize.js`、`test-auto-color.cjs` | 面板、渲染 |
| QA | QA | 测试矩阵执行、既有测试处置、性能测量、演示脚本 | 测试报告、截图、性能数字 | 设计与实现 |

**边界纪律**：任何角色不得在自己"不负责"的文件里提交代码；需要改动时走 §4 的冲突解决流程，由该文件 Owner 落地。

---

## 2. 接口契约（开工前冻结）

### 2.1 MODEL → UI（只读状态与只读入口）

```ts
// 状态字段（唯一真源，见 00 册 §3.1）
state.editPatternId: string | null;
state.patternPanel: {
  tab: 'compose' | 'fill';
  slot: 'stash' | 'drawer';
  itemColor: Record<string, string>;
  schemeId: 'china'|'cyberpunk'|'morandi'|'macaron'|'metal';
  autoSig: string;
};

// 只读查询（UI 通过 handlers 调，不直接调内部函数）
handlers.getEditTargetTransform(): PatternTransform;              // 已有
handlers.getEditTargetMaterialInfo(): {
  scope: 'group' | 'item';
  item: PatternItem | null;
  material: Material;            // effectiveMaterial(item) 或 state.mat
  label: string;                 // '图案层整体' | '图案 · 2'
  isFollowing: boolean;          // item.material === null
  isIndependent: boolean;        // item.material !== null
};
handlers.getEditTargetTexInfo(): {
  scope: 'group' | 'item';
  item: PatternItem | null;
  tex: Tex;
  isFollowing: boolean;
};
handlers.getEditFillTarget(): PatternItem | null;   // 图案态 = 目标项；整体态 = null
handlers.getHistoryLength(): number;
```

### 2.2 UI → MODEL（全部写操作）

```ts
// 参数入口
handlers.onOpenLayerParams(id: 'base' | 'pattern' | string): void;  // string 可为图案 id（新增）

// 构图（已有 key，语义按编辑目标分流）
handlers.onParam('patternOffsetX'|'patternOffsetY'|'patternScale'|'patternRotation', v: number): void;

// 材质 / 纹路（按编辑目标分流）
handlers.onParam('mat'|'matSpecular'|'matMetallic'|'matRoughness'|'matShininess', v): void;
handlers.onParam('texType'|'texScope'|'texDensity'|'texDepth'|'texBlur'|'texAngle'|'texFalloff', v): void;
handlers.onPatternMat(itemId: string, key: string | null): void;          // key=null = 复位为跟随
handlers.onResetPatternMaterialScope(itemId: string): void;
handlers.onResetPatternTexScope(itemId: string): void;

// 面板状态
handlers.onPatternPanelTab(tab: 'compose' | 'fill'): void;    // 唯一写 regionPickMode 的入口
handlers.onPatternFillColor(hex: string): void;               // '#rrggbb' | 'none'
handlers.onPatternSchemeTab(schemeId: string): void;          // 手工色板的 swatch 页签

// 填色（目标由 main 内部经 editFillTarget() 解析，UI 不传目标）
handlers.onFillTool(tool: 'fill'): void;
handlers.onFillPick(ev: { clientX: number; clientY: number; shiftKey: boolean }): void;
handlers.onFillUndo(): void;
handlers.onFillClear(): void;
handlers.onFillAllWithColor(hex: string): void;               // Shift+色块：单色铺满（1 条历史）

// 自动配色
handlers.onAutoColor(itemId: string, schemeId: string): void;
handlers.onAutoColorVariant(itemId: string, variant: 0 | 1 | 2): void;
handlers.onAutoColorMat(itemId: string, on: boolean): void;   // 不进历史
handlers.onCancelAutoColor(itemId: string): void;             // 不进历史
```

### 2.3 ALGO → MODEL 与 UI

```ts
// NS.colorize（纯函数，无副作用；COLORIZE_API 冻结）
interface ColorizeInput {
  regions: Array<{ id: number; bbox: [number,number,number,number]; kind: string; areaPx?: number }>;
  count: number; schemeId: string; seed: number;
  variant?: 0|1|2; res?: number; centerUv?: [number, number];
}
interface ColorizeOutput {
  fills: Record<string, string>;
  variant: 0|1|2; seed: number; sig: string;
  scores: [number, number, number] | null;
}
NS.colorize.colorize(p: ColorizeInput): ColorizeOutput | null;
NS.colorize.colorizeSignature(p: { svgSig: string; count: number; schemeId: string; seed: number }): string;
NS.colorize.pickVariant(scores: [number,number,number] | null): 0|1|2;
NS.colorize.hashSeed(s: string): number;   // FNV-1a 32 位
```

**冻结条款**：
- `sig` 前缀 `c1` 一经发布即锁定；算法任何改变都要 `c2` + 04 册变更记录。
- `colorize` 内**禁止**读 `window.Badge.state` / DOM / `Date.now()` / `Math.random()`。

### 2.4 GFX → MODEL

```ts
// 逐图案下发（main 构造，GFX 消费）
interface PatternUniformOverrides {
  item: PatternItem;            // 已合成世界变换的浅拷贝
  base: BaseSdfOut | null;
  mat: Material;                // = effectiveMaterial(item)
  tex: Tex;                     // = effectiveTex(item)
  matPriority: boolean;         // = effectiveMatPriority(item)
}
NS.shader.syncUniforms(target, state, sdf, opts: PatternUniformOverrides): void;

// LUT 打包（第 3 参可选，保持旧调用兼容）
NS.regionize.regionLutPixels(rg: RegionizeOut | null, liveMat: Material, colorizeMat?: Material | null): { pixels: Uint8Array; res: 256; height: 2 };
// 槽位约定：1..6 预设、7 INHERIT=liveMat、8 COLORIZE=colorizeMat || liveMat

// 片元契约
uniform float uColorizeOn;   // 0/1；1 时区域 material===0 走 LUT 槽 8
```

### 2.5 QA ← 全员

| 输入 | 格式 | 时点 |
| --- | --- | --- |
| 变更说明 | 提交说明 + 影响文件 + 对应总册编号（S/G） | 每次提交 |
| 验收证据 | `node test-*.cjs` 输出原文 + 2 张截图（两种面板态）+ SSIM 数字 | 每个阶段门 |
| 性能数据 | 04 册 §5 脚本输出（P50/P95 七个场景） | G-P2 起每个门 |
| 已知问题 | 列表（现象 / 复现步骤 / 影响面 / 编号） | 阶段门 |

---

## 3. 评审门

| 门 | 时点 | 通过条件 | 责任人 |
| --- | --- | --- | --- |
| G0 设计门 | 编码前 | 00–04 评审通过；总册「附：待确认」Q1–Q4 采用默认或给出结论；§2 接口冻结签字 | ARCH |
| G-P0 契约门 | 第 3 天 | 新字段初始化 + 解析函数 + `colorize.js` 纯函数 + 三个新测试骨架 | MODEL + ALGO + QA |
| G-P1 渲染门 | 第 5 天 | S5–S9、S15、S17；`test-mat-priority.cjs`（原 14 条 + 新 6 条）绿 | GFX + MODEL |
| G-P2 面板门 | 第 8 天 | S1–S4、S10–S11；`test-fill-migration.cjs` 绿；性能 3 个场景在预算内 | UI + QA |
| G-P3 算法门 | 第 10 天 | S12–S14、S16；冻结样例已回填 03 册与测试 | ALGO + QA |
| G-P4 收口门 | 交付前 | 04 册 §6 全部勾选；全量测试 0 失败；演示脚本 16 步通过 | ARCH + QA |

---

## 4. 冲突解决

1. **数据契约冲突**：以总册 `00-master.md` §3 为准；分册只能补充细节，不得改字段语义。分册若发现总册有误，先改总册（附变更记录）再改分册。
2. **视觉 vs 性能**：先保性能底线（总册第 7 章）；视觉降级必须写进阶段门记录（谁、什么、降到哪）。
3. **"好看"分歧**：以 03 册 R3 的三条可测量口径为准（相邻 ΔE00 ≥ 8 的比例 ≥ 70% / 同色相邻对 = 0 / 全部可填区域被填）；主观偏好通过「亮度走向」三档解决，不改算法。
4. **接口分歧**：§2 已冻结的接口不得在实现期改名或改参数顺序；新增参数必须是末尾可选参数（如 `regionLutPixels` 的第 3 参）。
5. **文件归属争议**：谁负责就谁改；需要别人改的，在本册 §2 新增一条契约并请 ARCH 签字后再动。
6. **无法裁决**：写 1 页 ADR（背景 / 选项 / 决定 / 代价）放 `plan/2026-12-01_单图案填色与自动配色方案/adr/ADR-<编号>-<主题>.md`。

---

## 5. 交接清单

### MODEL → UI

- [ ] `state.patternPanel` 与 `state.editPatternId` 已加入 `defaultState()`，且 `NS.ui.setState` 能拿到
- [ ] `handlers.getEditTargetMaterialInfo / getEditTargetTexInfo / getEditFillTarget` 已挂到 handlers 表
- [ ] `openLayerParams(itemId)` 四字段同一次写入；`closeLayerParams()` 清 `editPatternId`
- [ ] `removePattern` 内处理"目标被删 → 自动关浮窗"
- [ ] `onPatternPanelTab` 是 `regionPickMode` 的唯一写入口
- [ ] `captureParams` / `captureHistorySnapshot` / `restoreHistorySnapshot` 三处成对加入 `material/materialOverride/tex/fill.auto`

### MODEL → GFX

- [ ] `effectiveMaterial / effectiveTex / effectiveMatPriority` 已导出（供 main 内部 + 测试探针）
- [ ] `syncPatterns()` 已传 `mat/tex/matPriority` 三覆盖
- [ ] `uploadPatternTextures` 已传 `colorizeMat`
- [ ] 三个新字段已在 `buildPatternItem` 初始化

### GFX → MODEL

- [ ] `syncUniforms` 的 `opts.mat/opts.tex/opts.matPriority` 缺省回落全局（底板/文本不受影响）
- [ ] `regionLutPixels` 第 3 参可选，旧调用兼容
- [ ] 槽 8 起始 texel = 40，末端 = 44 < 256；槽 1..7 写入值逐字节不变
- [ ] 片元 `uColorizeOn` 已声明，`createUniforms` 已预声明 `uColorizeOn: 0`
- [ ] `exporter.js` 图案循环与预览传同一三元组

### ALGO → MODEL/UI

- [ ] `NS.colorize` 四函数签名与 §2.3 完全一致
- [ ] 冻结样例已跑出实测值，并回填 03 册 §2.6 与 `test-auto-color.cjs`
- [ ] `hashSeed('sigA')` 的实测常数已冻结
- [ ] `colorize` 无 `state`/DOM/时间/随机依赖（用 `grep` 自证）

### UI → QA

- [ ] `LAYER_PARAM_PANELS.pattern` 不含 `fill`
- [ ] `moveParamsToSlot` 三分支 + `pattern-item-param-group`
- [ ] 图案卡 `.layer-params-btn` 出现且不触发卡片选中
- [ ] `#fill` 九个控件 id 全保留
- [ ] `#auto-color-schemes / #auto-color-variants / #chk-auto-color-sync-mat` 已渲染
- [ ] `js/help.js` 四条（shape / fill / mat / tex）已更新为"按作用域生效"

---

## 6. 并行与依赖

```
ARCH：G0 冻结 §2 接口（第 0 天）
  │
  ├─ MODEL：P0-1 字段与解析 ──► P0-2 面板状态与入口 ──► P1-2 applyParam 分流 ──► P4 快照/历史
  │        │                                                    │
  │        └──────────────► GFX：P1-1 下发 + 槽 8 + 片元 + 导出 ◄┘（依赖 MODEL 的解析函数签名）
  │
  ├─ ALGO：colorize.js（独立，可与 MODEL 并行）──► 冻结样例回填 ──► test-auto-color
  │
  ├─ UI：P2-1 填色迁移（依赖 MODEL 的 handlers）──► P2-2 页合并 ──► P2-3 徽标 ──► P3-2 自动配色区（依赖 ALGO 接口）
  │
  └─ QA：测试骨架（P0 起）──► 各阶段门
```

**可并行（第一天同时开工）**：
- ALGO 的 `js/colorize.js` + `test-auto-color.cjs`（只依赖 `js/palettes.js`）；
- MODEL 的字段与解析函数（只依赖 `js/materials.js`）；
- QA 的三个测试骨架（只依赖 DOM/源码的 id 与正则）。

**强依赖**：
- GFX 的 `syncUniforms` 三覆盖依赖 MODEL 的解析函数**已存在**（可先用桩 `item => state.mat` 联调）；
- UI 的 P2-1 依赖 MODEL 的 `onOpenLayerParams(itemId)` 与 `getEditFillTarget()`；
- UI 的 P3-2 只依赖 ALGO 的 §2.3 签名（不需要等算法调优完成）。

**关键路径**：MODEL P0-2 → UI P2-1 → UI P2-2 → 演示脚本。工期紧时先保这条链，ALGO 与 GFX 可并行消化。

---

## 7. 工作量与排期（人日）

| 阶段 | MODEL | GFX | UI | ALGO | QA | 合计 |
| --- | --- | --- | --- | --- | --- | --- |
| P0 契约 | 1.0 | 0 | 0.5 | 1.0 | 0.5 | 3.0 |
| P1 渲染 | 0.5 | 1.5 | 0 | 0 | 0.5 | 2.5 |
| P2 面板 | 0.5 | 0 | 2.0 | 0 | 0.5 | 3.0 |
| P3 自动配色 | 0.5 | 0.5 | 1.0 | 1.0 | 0.5 | 3.5 |
| P4 闭环 | 0.5 | 0.5 | 0.5 | 0.5 | 1.0 | 3.0 |
| **合计** | **3.0** | **2.5** | **4.0** | **2.5** | **3.0** | **15 人日 → 并行后约 9.5 人日** |

（串行 15 人日，按 §6 的并行图压缩到约 9.5 人日的关键路径。）

---

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-01 | 初稿：6 个角色与边界、5 组冻结接口、6 个评审门、6 条冲突规则、6 组交接清单、并行图与 9.5 人日排期 |
