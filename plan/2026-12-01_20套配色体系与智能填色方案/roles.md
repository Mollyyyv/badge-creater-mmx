# 多角色分工与接口契约（20 套配色体系）

> 目的：让本方案变成可并行、可评审、可交接的角色产物。
> 冻结原则：接口先冻结，实现各自独立；每天一次短同步只对接口与阻塞。

---

## 1. 角色与交付物

| 角色 | 代号 | 负责 | 交付物 | **不负责** |
| --- | --- | --- | --- | --- |
| 主控/架构 | ARCH | 决策基线、冲突裁决、阶段门签字、`c2` 版本裁定 | 本册维护、ADR | 编码 |
| 数据 | DATA | 20 套色板与角色标注、迁移表 | `js/palettes.js`、`test-palettes.cjs` | 算法、UI |
| 算法 | ALGO | 分类器、对称检测、按角色分配 | `js/pattern-classify.js`、`js/symmetry.js`、`js/colorize.js`、对应测试 | UI、渲染 |
| 交互 | UI | 20 卡滚动区、下拉改版、对称开关与徽标、文案 | `js/ui.js`、`index.html`、`css/style.css`、`js/help.js` | 算法 |
| 模型 | MODEL | `onAutoColor` 传参、`auto` 字段扩展、`sig` 迁移 | `js/main.js` | 算法内部 |
| QA | QA | 测试矩阵、改写既有断言、演示脚本 | 测试报告、截图 | 设计 |

---

## 2. 冻结接口

### 2.1 DATA → ALGO/UI

```ts
NS.palettes = {
  SCHEMES: Array<{ id: string; name: string; tag: string;
                   colors: Array<{ hex: string; name: string; role: PaletteRole }> }>;
  byId(id: string): Scheme | null;
  colorList(id: string): string[] | null;          // 8 个 hex（一期兼容）
  byRole(id: string, role: PaletteRole): string[]; // 该角色 hex 列表
  ALL_ROLES: PaletteRole[];
  SCHEME_ID_MIGRATION: Record<string, string>;     // { china:'dunhuang', metal:'neoclassic' }
};
type PaletteRole = 'ground' | 'hint' | 'accent' | 'structure' | 'decor' | 'ink';
```

### 2.2 ALGO → 内部

```ts
NS.patternClass.classify(regions: RegionLike[], res: number): ClassifyResult;
NS.patternClass.features(regions: RegionLike[], res: number): ClassifyFeatures;
NS.patternClass.CLASS_LABELS: Record<PatternClass, string>;

NS.symmetry.detect(regions: RegionLike[], res: number, tolPx?: number): SymResult;
NS.symmetry.MODES: SymMode[];
NS.symmetry.MODE_LABELS: Record<'lr'|'tb'|'r180'|'diag', string>;

NS.colorize.colorize(p: ColorizeParams): ColorizeResult | null;
NS.colorize.colorizeSignature(p): string;          // 'c2:<svgSig>:<count>:<schemeId>:<seed>:<sym>'
NS.colorize.assignByRole(input: AssignInput): AssignOutput;
NS.colorize.assignSequential(colors, regions, opts): Record<string,string>;  // 一期算法，兜底/对照
NS.colorize.ALGO_VERSION;  // 'c2'
```

### 2.3 ALGO → MODEL

```ts
interface ColorizeResult {
  fills; variant; seed; sig; scores;
  cls: PatternClass;
  symmetry: SymResult;
  applied: boolean;           // 对称是否真的生效
  usedRoles?: Record<string, number>;
  collisions?: number;
}
```

### 2.4 MODEL → UI

```ts
handlers.onAutoColor(itemId, schemeId): void;            // 一期已有，内部传 symmetric
handlers.onAutoColorSymmetry(itemId, on): void;          // 新增：切换对称并重画（1 条历史）
handlers.getAutoColorInfo(itemId): {
  applied: boolean; cls: PatternClass | null; symMode: SymMode;
  symmetric: boolean; variant: 0|1|2; schemeId: string;
};
state.patternPanel.autoSymmetry: boolean;                // 默认 true
item.fill.auto.symmetric / .cls / .symMode;              // 记录本次使用的参数
```

---

## 3. 评审门

| 门 | 时点 | 通过条件 | 责任人 |
| --- | --- | --- | --- |
| G0 设计门 | 编码前 | 本册 7 份评审通过；总册 Q1–Q4 采用默认 | ARCH |
| G-P0 数据与纯函数 | 第 3 天 | S1–S5、S10、S12 | DATA + ALGO |
| G-P1 分配 | 第 5 天 | S6–S9、S11、S16 | ALGO + QA |
| G-P2 UI | 第 7 天 | S13、S14、U1 缓解 | UI |
| G-P3 闭环 | 第 8 天 | S15、S17、S18 | ARCH + QA |

---

## 4. 冲突解决

1. 数据契约冲突：以总册 §3 为准；分册只补细节。
2. 分类/对称阈值分歧：以 [`02`](02-pattern-classify.md) §4、[`03`](03-symmetric-assign.md) §3 的实测表为准，改阈值必须同时更新测试与实测表。
3. 视觉 vs 性能：先保性能（总册 §7）。
4. UI 布局分歧：以 [`05`](05-ui-and-tests.md) §2 为准（3 列 + 240px 滚动）。
5. 无法裁决：写 1 页 ADR 放 `adr/`。

---

## 5. 交接清单

### DATA → ALGO

- [ ] `SCHEMES` 20 套 × 8 色 × 3 字段
- [ ] `byRole` 对 6 种角色均返回数组（可为空）
- [ ] `SCHEME_ID_MIGRATION` 导出
- [ ] `test-palettes.cjs` 覆盖唯一值 159 与顺序

### ALGO → MODEL

- [ ] `colorize` 返回 `cls/symmetry/applied`
- [ ] `sig` 为 `c2:…:<sym>`
- [ ] 角色不足时回退 `assignSequential` 并在结果里标 `applied:false` 之外的 `fallback:true`
- [ ] `assignSequential` 保留导出

### MODEL → UI

- [ ] `onAutoColor` 读取 `state.patternPanel.autoSymmetry`
- [ ] `item.fill.auto` 增 `symmetric/cls/symMode`
- [ ] `onAutoColorSymmetry` 存在且只入 1 条历史
- [ ] 旧 `schemeId` 载入走 `SCHEME_ID_MIGRATION`

### UI → QA

- [ ] `#chk-auto-color-symmetry`、`#sel-fill-scheme` 就位
- [ ] 20 卡滚动区
- [ ] 状态行含「识别：」「对称：」
- [ ] 未检出对称时开关置灰

---

## 6. 并行与依赖

```
ARCH 冻结接口（第 0 天）
  ├─ DATA：palettes.js 20 套 ──────────────┐
  ├─ ALGO：classify + symmetry（独立，可并行）─┤
  │        └─► assignByRole（依赖 DATA 的 byRole）
  ├─ MODEL：onAutoColor 传参（依赖 ALGO 签名，可先桩）
  └─ UI：20 卡 + 下拉 + 对称开关（依赖 DATA 的 SCHEMES 形状）
```

**第一天可三人并行**：DATA（色板）、ALGO（classify/symmetry 纯函数）、UI（布局骨架）。
**强依赖**：`assignByRole` 依赖 DATA 的 `byRole`；UI 的对称徽标依赖 MODEL 的 `getAutoColorInfo`。
**关键路径**：DATA → assignByRole → MODEL 接线 → 演示。

---

## 7. 排期

| 阶段 | DATA | ALGO | MODEL | UI | QA | 合计 |
| --- | --- | --- | --- | --- | --- | --- |
| P0 | 1.0 | 1.0 | 0 | 0.5 | 0.5 | 3.0 |
| P1 | 0 | 1.5 | 0.5 | 0 | 0.5 | 2.5 |
| P2 | 0 | 0 | 0.5 | 2.0 | 0.5 | 3.0 |
| P3 | 0.5 | 0.5 | 0 | 0.5 | 1.0 | 2.5 |
| **合计** | **1.5** | **3.0** | **1.0** | **3.0** | **2.5** | **11 人日 → 并行后约 6.5 人日** |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-01 | 初稿：6 角色、4 组冻结接口、5 个评审门、5 组交接清单、并行图与 6.5 人日 |
