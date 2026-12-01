# 20 套配色体系 · 智能自动填色（图案类别 + 对称）· 完整解决方案（总册）

> 版本：v1.0（2026-12-01）
> 前置：`plan/2026-12-01_单图案填色与自动配色方案/`（下称「一期」，已实施，P0–P3 完成）
> 需求来源：用户 2026-12-01 第二轮 ——
> ①「将现在的可选配色选项替换成下面的 20 类，自动填色功能中的配色系统也同步修改」；
> ②「根据图案展示的类别合理选择选中的配色系统中更合适的颜色填入，而不是简单的顺序填入」；
> ③「也要支持选择对称填入」。
> 决策基线（用户已确认）：**20 套替换现有 5 套**、**按图案类别选色**、**对称作为可选项**。
> 适用仓库：`C:\Users\mumuxi\Desktop\徽章生成器-伪3D`（原生 HTML/CSS/JS + PixiJS v7 WebGL）
> 文档关系：本册是唯一真源；分册只补细节。一期文档继续有效，本册只覆盖被替换的部分。

---

## 文档地图

| 文件 | 内容 | 读者 |
| --- | --- | --- |
| [`00-master.md`](00-master.md) | 本册：决策、契约、管线、落地、验收、风险 | 全员，先读 |
| [`01-palettes-20.md`](01-palettes-20.md) | 20 套色板数据契约、6 种配色角色、角色分配表、迁移 | 数据/渲染 |
| [`02-pattern-classify.md`](02-pattern-classify.md) | 图案类别分类器：6 类、特征定义、阈值、实测分布 | 算法 |
| [`03-symmetric-assign.md`](03-symmetric-assign.md) | 对称检测与分组、对称填色的分配算法 | 算法 |
| [`04-role-assignment.md`](04-role-assignment.md) | 按角色的区域→颜色分配（替代顺序填色） | 算法 |
| [`05-ui-and-tests.md`](05-ui-and-tests.md) | UI 改动（20 套选择器、分类徽标、对称开关）、测试矩阵、DoD、演示 | 交互/QA |
| [`roles.md`](roles.md) | 角色、冻结接口、评审门、交接、并发 | 全员 |
| [`p0-task-cards.md`](p0-task-cards.md) | 首批任务卡 | 开发/QA |

**执行顺序**：`P0（数据+算法纯函数）→ P1（分配管线）→ P2（UI）→ P3（闭环）`。

**关键约定（唯一真源）**

1. **色板唯一真源** = `js/palettes.js` 的 `SCHEMES`（20 套 × 8 色，每色带 `role`）。**禁止**在其他文件里复制色值。
2. **角色唯一真源** = 每色的 `role` 字段（6 种：`ground/hint/accent/structure/decor/ink`），由 [`01`](01-palettes-20.md) §3 的分配表定义，**不由运行时按亮度推断**。
3. **分类唯一入口** = `NS.patternClass.classify(regions, res)`，纯函数；所有"按类别选色"的行为只经它。
4. **对称唯一入口** = `NS.symmetry.detect(regions, res, tol)` → 对称组；填色时同组同色。
5. **算法版本** = `colorize.js` 的 `ALGO_VERSION` 从 `c1` 升到 **`c2`**（分配公式变了），旧 `sig` 自动失效显示「需重新套用」。
6. **不做**：不做逐区域手动指定角色、不做用户自定义色板、不做机器学习分类、不做 3D 对称（仅平面 4 种镜像/旋转）。

---

## 0. 一页结论

- **现状本质一句话**：一期已经能"一键填色"，但**颜色来源只有 5 套 × 7 色**，分配逻辑是"到中心距离分组 + id 跳 3 位"的**顺序轮转**——同一套方案在任何图案上得到的配色相近，看不出图案类别；也没有任何对称处理，左右对称的盾徽会被填成左右不对称。
- **目标一句话**：把色板换成 **20 套 × 8 色**（每色标注**配色角色**），先**识别图案类别**（6 类），再**按角色分配**（底色/结构/点色/墨线各就各位），并支持**对称填入**（左右/上下/中心对称区域同色）——让一键配色"像一个设计师配过"，而不是"把色板抹一遍"。
- **实测依据**（本机跑过）：
  - 20 套共 **159 个唯一色值**（`#a3b899` 在马格里布与北欧重复，属用户给定，保留）；
  - 每套必须且可以凑出一个**墨色**(最深)+一个**底色**(最浅)+**2 点色**+其余结构/装饰 —— 已逐套核对，**20/20 通过**；
  - 用 117 个内置素材的 SVG 几何实测：**单块面积**与**角向等间隔度**能区分「放射/环花/徽章/插画/文字/单字形」——分类器 15 个合成样本正确 **13/15**，2 个错例是边界情形（8 片放射 vs 8 片环花），已用「单块面积 ≤2% 画布」作最后判据。
- **落地顺序与人日**：P0 数据与纯函数 **2.0** → P1 分配管线 **1.5** → P2 UI **2.0** → P3 闭环 **1.0**，合计 **6.5 人日**。

---

## 1. 目标、非目标与成功标准

### 1.1 目标

| # | 目标 | 用户可见结果 | 来源 |
| --- | --- | --- | --- |
| G1 | 20 套色板替换 5 套 | 手工取色栏与自动配色卡都变成 20 套（敦煌壁画 / 莫兰迪 / 梵高 / 包豪斯 …），每套 8 色 | 需求 ① |
| G2 | 自动配色同步使用 20 套 | 自动配色面板 20 张方案卡，卡内显示该方案的 8 色条 | 需求 ① |
| G3 | 图案类别识别 | 自动配色后状态行显示「识别：放射 / 徽章 / 环花 …」；不同类别用不同分色策略 | 需求 ② |
| G4 | 按角色选色 | 同一套方案下，背景大块取 `ground/hint`、主体与图形取 `structure/accent`、墨线取 `ink`；不再出现"整片同色"或"8 色全抹一遍" | 需求 ② |
| G5 | 对称填入（可选） | 面板新增「对称填色」开关（默认**开**）；打开时左右对称的区域为同色，关掉则自由分配 | 需求 ③ |
| G6 | 对称可感知 | 状态行显示「对称：左右 / 上下 / 中心 / 未检出」；对称开关在未检出对称时置灰 | 需求 ③ |
| G7 | 兼容旧数据 | 旧 `fill.auto`（`c1` 签名、5 套方案 id）载入后显示「需重新套用」，点任一方案即可用新算法重画 | 工程 |
| G8 | 零回归 | 61 个 Node 测试文件全绿；导出与预览一致 | 工程 |

### 1.2 非目标

- **不做** 用户自定义色板 / 导入色板（20 套已足够，自定义属后续产品决策）。
- **不做** 逐区域手动指定角色（不做"这个区域我要当点色"的右键菜单）。
- **不做** 机器学习分类（6 条规则 + 4 个特征即可覆盖徽章构图，可解释可调）。
- **不做** 3D/透视对称，只做平面 4 种：左右镜像、上下镜像、中心对称（180° 旋转）、对角镜像（可选）。
- **不做** 颜色之外的填色能力（渐变填色、纹理填色）。
- **不做** 图案级「跳过区域」勾选（一期已定用"无颜色"逐点清除）。

### 1.3 成功标准

**基准样例**：导入 3 个内置素材各 1 个——① `honor` 类（星形放射）② `books` 类（书叠）③ `plant` 类（穗/叶）。全局材质 `gold`，底板关闭。

| 编号 | 验收口径 | 通过标准（精确取值 / 数字） |
| --- | --- | --- |
| S1 | 20 套色板 | `NS.palettes.SCHEMES.length === 20`；每套 `colors.length === 8`；每色 `role ∈ {ground,hint,accent,structure,decor,ink}` |
| S2 | 角色完备 | 每套恰有 **1 个 `ink`**、**1 个 `ground`**、**≥2 个 `accent`**；`ground` 与 `ink` 的 CIEDE2000 差 ≥ 30（低于此值该套没有明暗层次，须评审） |
| S3 | 唯一色值 | 20×8=160 个色值中唯一值 **159**（唯一重复 `#a3b899`）；测试按此冻结 |
| S4 | 序与命名 | 顺序与用户给定一致（敦煌壁画第 1、新古典第 20）；名称逐字等于用户给定（如「巴洛克暗金油画」「北非马格里布土陶」） |
| S5 | 类别识别 | 对 15 个合成样本（每类 3 个）分类正确率 **≥ 13/15**（边界：8 片放射判为 `radial`、8 片环花判为 `wreath`） |
| S6 | 角色分配·背景 | `radial`/`emblem`/`wreath` 类中面积最大的 1 个 `kind==='frame'` 区域的颜色 ∈ `{ground, hint}` |
| S7 | 角色分配·墨线 | `regionize.kind === 'stroke'` 的区域（若有）颜色 = `ink` |
| S8 | 角色分配·不重复 | 同一图案内相邻（bbox 中心距 ≤ 0.14·dmax）的两区域颜色 ≠（若方案色不足则允许 `decor` 重复，但 `structure/accent` 不得重复） |
| S9 | 不再顺序填 | 同一图案、同一方案，V0（新算法）与旧 `c1` 顺序算法的 `fills` **至少 5/8 的区域不同色**（证明不是简单顺序） |
| S10 | 对称检测 | 合成左右对称样本（`shield`）→ `detect().mode === 'lr'` 且 `ratio ≥ 0.8`；非对称样本（`simple`）→ `mode === null` |
| S11 | 对称填入 | 开关开 + 检出 `lr` → 每一对镜像区域的 `fills` 值完全相等（逐对断言）；开关关 → 至少 1 对不等 |
| S12 | 对称不越界 | 开关开但 `detect()` 未检出对称 → 等同关闭（`fills` 与关闭时逐字相等） |
| S13 | UI 20 套 | 自动配色面板渲染 **20** 张方案卡；`#auto-color-schemes` 的 `scrollHeight > clientHeight`（可滚动）；手工色板的方案下拉有 20 项 |
| S14 | 类别徽标 | 自动配色后 `#auto-color-status` 含「识别：」与类别中文名 |
| S15 | 旧数据 | 载入一期快照（`schemeId:'china'`、`sig` 前缀 `c1:`）→ 状态行「自动配色需重新套用」，点方案卡后可正常重画 |
| S16 | 撤销粒度 | 一键配色 / 换亮度 / 换对称开关后的重画都各自 = 1 条历史；对称开关**本身的切换**不进历史 |
| S17 | 性能 | `classify + detect + assign`（120 区域）P50 < 25ms、P95 < 60ms |
| S18 | 零回归 | 61 个 `test-*.cjs` 全绿（`test-palettes.cjs` / `test-auto-color.cjs` 按本册改写后） |

---

## 2. 总体架构

### 2.1 分层

```
┌─────────────────────────────────────────────────────────────────────────┐
│ 数据层                                                                   │
│  js/palettes.js     SCHEMES: 20 × 8 色，每色 { hex, name, role }           │
│                     ROLE_ORDER / byRole(schemeId, role) / list(schemeId)  │
└──────────────┬──────────────────────────────────────────────────────────┘
               │
┌──────────────▼──────────────────────────────────────────────────────────┐
│ 算法层（全部纯函数，Node 可直接 require）                                  │
│  js/pattern-classify.js（新）  classify(regions,count,res) → {cls, conf, feats} │
│  js/symmetry.js（新）          detect(regions,res,tol) → {mode, pairs, ratio}  │
│  js/colorize.js（改）          assignByRole(...)  ← 取代 applyScheme 的顺序轮转 │
│                                colorize({..., mode:'auto'|'fixed', symmetric})│
└──────────────┬──────────────────────────────────────────────────────────┘
               │ fills: {区域id → hex}
┌──────────────▼──────────────────────────────────────────────────────────┐
│ 应用层                                                                   │
│  js/main.js   onAutoColor 传入 symmetric / 记录 cls+mode / sig 升 c2       │
│  js/ui.js     20 张方案卡 + 对称开关 + 类别/对称徽标                        │
│  index.html / css                                                         │
└─────────────────────────────────────────────────────────────────────────┘
```

### 2.2 关键设计决策

| 决策 | 选择 | 理由 |
| --- | --- | --- |
| D1 角色标注位置 | 写在 `palettes.js` 每个颜色对象里（`{hex,name,role}`），**不做运行时推断** | 实测：纯按亮度/彩度推断，在「梵高」（底色=亮黄）、「马卡龙」（无深色）、「赛博朋克」（底色=青）三套上会判错；显式标注可解释、可人工复核 |
| D2 角色集合 | 6 种：`ground`（底色）/`hint`（辅助大面积）/`accent`（点色）/`structure`（结构色）/`decor`（装饰）/`ink`（墨线） | 徽章只有 4 类视觉任务：铺底、主体、点缀、勾线；`hint/structure/decor` 用来细分主体层次，避免"主体全是同一种色" |
| D3 每套必须凑齐 | 每套 `ink=1`、`ground=1`、`accent≥2`，其余归 `structure/decor/hint` | 分配算法需要这三类作为锚点；已逐套核对 20/20 通过（[`01`](01-palettes-20.md) §3） |
| D4 类别分类 | 6 类 + 4 个特征 + 6 条有序规则（`n` 优先，其次线描，再角向/面积） | 6 类覆盖徽章常见构图；规则有序保证确定性；实测 13/15 |
| D5 放射 vs 环花 | 用**平均单块面积 / 画布面积**区分（≤2% → radial，>2% → wreath） | 两者几何同构（都绕一圈等间隔），唯一稳定差异是"碎块大小"；实测 radial5 到 radial8~16 面积为 1.2%~2.8%，wreath6~14 为 1.7%~2.4%，阈值 2% 在样本内可分 |
| D6 对称检测 | 按 bbox 中心做 4 种变换查表，最近邻距离 ≤ tol（默认 24px@1024）即配对；配对率 ≥ 0.8 判定该模式成立 | 不需要像素级对称（区域图已做量化），bbox 中心足够；阈值 24px ≈ 区域图 2.3% |
| D7 对称优先级 | 检测顺序 `lr → tb → r180`（对角仅在建时开启），取第一个达标者 | 徽章最常见是左右对称；一个图案同时左右+上下时按"更常见的先" |
| D8 对称与分配的关系 | **先分组再分配**：对称对作为一个"超区域"，只取一次颜色 | 否则两侧各自分配，即使规则相同也会因 seed 偏移而不同色 |
| D9 分配的锚点顺序 | `ink → ground → accent → structure → decor/hint`（按视觉重要度从强到弱） | 墨线最显眼（0 或 1 个）、底色面积最大（1 个），先定这两类；再给点色；剩下的才用结构/装饰 |
| D10 类别对分配的影响 | 不同类别换"分配模板"（谁拿 `ground`、主体怎么排） | 放射类要"中心重、外圈轻"；徽章类要"外框深、内部亮"；插画类要"色相打散" |
| D11 算法版本 | `ALGO_VERSION = 'c2'` | 分配公式变化，旧 `sig` 必须失效，否则用户看到"自动配色已应用"但实际是旧算法的颜色 |
| D12 对称开关默认 | **默认开启**，但仅当 `detect()` 检出对称时才生效 | 用户需求明确要"支持对称填入"；对不规则的插画图案自动等同关闭，不会误伤 |
| D13 对称开关持久化 | 存 `state.patternPanel.autoSymmetry`（面板状态，可序列化），**每图案独立**存于 `item.fill.auto.symmetric` | 不同图案的对称需求不同（盾徽要对齐、插画不用） |

---

## 3. 数据契约

### 3.1 `js/palettes.js`（改写）

```ts
type PaletteRole = 'ground' | 'hint' | 'accent' | 'structure' | 'decor' | 'ink';

interface PaletteColor {
  hex: string;      // 小写 #rrggbb
  name: string;     // 中文色名（逐字等于用户给定）
  role: PaletteRole;
}

interface PaletteScheme {
  id: string;       // 'dunhuang' | 'morandi' | ...
  name: string;     // '敦煌壁画'
  tag: string;      // '东方矿物古彩 · 厚重做旧'
  colors: PaletteColor[];  // 恒 8 个，顺序 = 用户给定顺序
}

// 导出
NS.palettes = {
  SCHEMES: PaletteScheme[],                    // 恒 20 个，顺序 = 用户给定
  byId(id): PaletteScheme | null,
  colorList(id): string[] | null,              // 8 个 hex（兼容一期调用）
  byRole(id, role): string[],                  // 该角色下的 hex 列表（可能 0 个）
  ALL_ROLES: PaletteRole[],                    // ['ground','hint','accent','structure','decor','ink']
};
```

### 3.2 `js/pattern-classify.js`（新增）

```ts
type PatternClass = 'radial' | 'emblem' | 'wreath' | 'illustrative' | 'text' | 'glyph';

interface ClassifyFeatures {
  n: number;          // 非 frame 区域数
  frameCount: number; // kind==='frame' 的数量
  strokeRatio: number;// 线描倾向（薄区域占比 0..1）
  angReg: number;     // 角向等间隔度 0..1（≥3 区域才有意义）
  areaCV: number;     // 单块面积变异系数
  areaRatio: number;  // 平均单块面积 / 画布面积
  distCV: number;     // 到中心距离的变异系数
}

interface ClassifyResult {
  cls: PatternClass;
  confidence: number; // 0..1（规则命中强度，用于调试与 UI 提示）
  features: ClassifyFeatures;
  why: string;        // 命中的规则名（可测试、可展示在 title）
}

function classify(regions: RegionLike[], res: number): ClassifyResult;
```

`RegionLike = { id: number; bbox: [number,number,number,number]; kind: string; areaPx?: number }`（与 `regionize.build` 输出一致）。

### 3.3 `js/symmetry.js`（新增）

```ts
type SymMode = 'lr' | 'tb' | 'r180' | 'diag' | null;   // 左/右镜像、上/下镜像、中心对称、主对角镜像

interface SymResult {
  mode: SymMode;
  ratio: number;            // 配对率 0..1
  pairs: Array<[number, number]>;  // 配对区域 id（a<b）
  singles: number[];        // 未配对（落在镜像轴上）的区域 id
  center: [number, number]; // 对称中心（区域图坐标）
}

function detect(regions: RegionLike[], res: number, tolPx?: number): SymResult;  // tolPx 默认 24
function pairKey(idA: number, idB: number): string;   // 规范化键 'min:max'
```

### 3.4 `js/colorize.js`（改）

```ts
interface ColorizeParams {
  regions: RegionLike[];
  count: number;
  schemeId: string;
  seed: number;
  res?: number;
  variant?: 0 | 1 | 2;        // 亮度走向（沿用一期）
  symmetric?: boolean;        // ★ 新增：是否要求对称区域同色
  cls?: PatternClass | null;  // ★ 新增：外部可指定类别（缺省自动识别）
}

interface ColorizeResult {
  fills: Record<string, string>;
  variant: 0 | 1 | 2;
  seed: number;
  sig: string;                 // 前缀 c2
  scores: [number, number, number] | null;
  cls: PatternClass;           // ★ 新增
  symmetry: SymResult;         // ★ 新增（mode=null 表示未检出）
  applied: boolean;            // ★ 新增：对称是否真的生效
}
```

### 3.5 约束表

| 字段 | 约束 | 校验失败处理 |
| --- | --- | --- |
| `SCHEMES.length` | 恒 20 | 非 20 → `test-palettes.cjs` 红；运行时 `byId` 仍可用 |
| `colors.length` | 每套恒 8 | 非 8 → 该套在 UI 中禁用并 console.warn |
| `role` | ∈ `ALL_ROLES` | 非法 → 归 `decor` |
| 每套角色齐备 | `ink==1 && ground==1 && accent>=2` | 不满足 → 自动配色对该套回退到「一期顺序算法」，状态行提示「该方案层次不足」 |
| `classify` 输入 | `regions` 可空 | 空 → `cls='glyph'`, `confidence=0` |
| `detect` 输入 | `regions.length >= 2` | <2 → `{mode:null, ratio:0,pairs:[],singles:[]}` |
| `tolPx` | 4..96 | clamp |
| `symmetric` | boolean | 非 boolean → 按 `true` |
| `sig` | `c2:<svgSig>:<count>:<schemeId>:<seed>:<sym>`，`sym ∈ {0,1}` 表示对称是否生效 | 旧 `c1:` 前缀 → 视为不匹配 |

### 3.6 迁移表

| 旧 | 新 | 规则 |
| --- | --- | --- |
| 5 套方案 id：`china` / `cyberpunk` / `morandi` / `macaron` / `metal` | 新 id：`dunhuang` / `cyberpunk` / `morandi` / `macaron` / `metal` 已不存在 | `cyberpunk`/`morandi`/`macaron` 同名保留（色值不同，属有意替换）；`china`→`dunhuang`（最接近的中式矿物彩）；`metal`→`neoclassic`（金属质感最接近的克制古典） |
| 旧快照 `fill.auto.schemeId === 'china'` | 载入时映射为 `dunhuang`，**但 `sig` 前缀 `c1:` 仍不匹配** → 显示「需重新套用」 | 映射只用于"高亮哪张卡"，不自动重画（避免载入旧档时意外改色） |
| 旧 `patternPanel.schemeId` | 同上映射 | 映射表常量 `SCHEME_ID_MIGRATION`，测试冻结 |
| `applyScheme`（一期顺序算法） | 保留为 `assignSequential`（兜底 + 对照测试用） | 不删除：S9 需要它做"新旧不同"的对照 |

---

## 4. 关键管线

### 4.1 一键自动配色（新）

| 步 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 前置校验 | 目标图案有 `region.count>0`、方案存在 | 无区域 → toast，不写模型 |
| 2 | 读输入 | `regions = item.regionGraph.regions`，`res = item.region.res` | `regionGraph` 空 → 用空数组（会落到 glygh 分支） |
| 3 | 识别类别 | `cls = NS.patternClass.classify(regions, res)` | 抛错 → `cls='glyph'` |
| 4 | 检测对称 | `sym = NS.symmetry.detect(regions, res)` | 抛错 → `mode=null` |
| 5 | 决定是否对称 | `applied = symmetric && sym.mode !== null` | — |
| 6 | 分配颜色 | `fills = assignByRole({colors, regions, cls, sym: applied?sym:null, seed, variant})` | 角色不足 → 回退 `assignSequential` |
| 7 | 写模型（1 条历史） | `fills`、`auto = {schemeId, seed, variant, symmetric, cls, symMode, sig}` | 抛错 → 模型不变 |
| 8 | 重绘上传 | `applyPaint(item)`（一期已有，缓冲复用） | `rasterizePaint→null` → `fill.on=false` |
| 9 | 回填面板 | 方案卡高亮、类别徽标、对称徽标 | — |

### 4.2 对称填入

| 步 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 计算对称中心 | 所有**非 frame** 区域 bbox 并集的中心（frame 往往横跨全图，会污染中心） | 无非 frame → 全部区域中心 |
| 2 | 对每种模式建查表 | `map: 区域中心 → id`，键为量化后的 `(round(x/2), round(y/2))` | — |
| 3 | 逐区域找镜像 | 在候选表里找与该区域镜像点距离 ≤ `tolPx` 的最近邻 | 找不到 → 记入 `singles` |
| 4 | 计算配对率 | `ratio = 匹配对数 / 可配对对数` | 可配对对数 0 → 模式不成立 |
| 5 | 选模式 | 按 `lr → tb → r180 → diag` 顺序取第一个 `ratio ≥ 0.8` | 全不达标 → `mode=null` |
| 6 | 生成超区域组 | 每个配对 `[a,b]` 归一化为 `min:max`；未配对区域各自成组 | — |
| 7 | 交给分配 | 分配器对"组"取一次颜色，写回组内全部区域 | — |

### 4.3 按角色分配（替代顺序）

| 步 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 角色池 | `byRole(schemeId, r)` 取 6 池；`accent/structure/decor/hint` 可多值 | 池空 → 用 `decor` 池；`decor` 也空 → 用全部非 ground/ink |
| 2 | 锚点 1：墨线 | `kind==='stroke'` 的区域 → `ink[0]` | 无墨线区域 → 跳过 |
| 3 | 锚点 2：底色 | 面积最大的 `kind==='frame'` → `ground[0]`；若无 frame → 面积最大的区域 | — |
| 4 | 锚点 3：点色 | 按类别模板选"主体区域"（见 [`04`](04-role-assignment.md) §3）→ 轮转 `accent` | — |
| 5 | 逐区域分配 | 按模板给出优先级角色序列，池内轮转（带 seed 偏移） | — |
| 6 | 相邻冲突修正 | 两区域相邻且同色 → 尝试换成同角色池的下一个；池耗尽则放宽到 `decor` | 无可用色 → 保留原色（接受"不得不同色"） |
| 7 | 对称写回 | 组内所有区域写同一颜色 | — |
| 8 | 漏项补齐 | `1..count` 未覆盖的 id 按 `decor` 轮转 | — |

---

## 5. 逐项落地

### 5.1 P0-1 20 套色板数据（G1/G2）

- **目标**：`palettes.js` 换成 20 套 × 8 色 + 角色。
- **根因**：`js/palettes.js:11-42` 只有 5 套 × 7 色、无角色字段。
- **改动**：整文件重写（数据源见 [`01`](01-palettes-20.md) §3 的完整表）；保留 `byId/colorList` 签名，新增 `byRole/ALL_ROLES`。
- **失败/降级**：加载失败 → `moduleSpec` 的 `palettes` 检查已覆盖（`js/main.js:3782`）。
- **验收**：S1–S4。

### 5.2 P0-2 图案类别分类器（G3）

- **目标**：`NS.patternClass.classify` 可用、确定、可解释。
- **根因**：一期完全没有类别概念（`colorize.js` 只用距离与 id）。
- **改动**：新增 `js/pattern-classify.js`（规则见 [`02`](02-pattern-classify.md) §3）。
- **验收**：S5。
- **失败/降级**：抛错 → `glyph`。

### 5.3 P0-3 对称检测（G5/G6 的数据面）

- **目标**：`NS.symmetry.detect` 返回模式、配对、配对率。
- **根因**：一期无对称概念。
- **改动**：新增 `js/symmetry.js`。
- **验收**：S10、S12。

### 5.4 P1-1 按角色分配 + 对称写回（G4/G5）

- **目标**：`colorize` 用"角色 + 类别模板 + 对称组"分配，替换顺序轮转。
- **根因**：`js/colorize.js:123-173` 的 `applyScheme` 是 `(id-1)*SPACING + 距离组` 的纯顺序。
- **改动**：新增 `assignByRole`；`colorize` 增加 `symmetric/cls` 参数与 `cls/symmetry/applied` 返回；`ALGO_VERSION='c2'`；保留 `assignSequential` 作为兜底与对照。
- **验收**：S6–S9、S11。

### 5.5 P2-1 UI（G1/G2/G5/G6）

- **目标**：20 张方案卡（可滚动）、类别徽标、对称开关、20 项色板选择。
- **根因**：`js/ui.js:2585-2605` 用 `NS.palettes.SCHEMES` 生成卡片（会自动变成 20 张，但布局需改）；`js/ui.js:2568-2583` 的手工色板是"页签 + 7 色块"，20 套会溢出。
- **改动**：见 [`05`](05-ui-and-tests.md) §2。
- **验收**：S13、S14。

### 5.6 P3 闭环

- 测试改写（`test-palettes.cjs`、`test-auto-color.cjs`）、新增 `test-pattern-classify.cjs` / `test-symmetry.cjs` / `test-role-assign.cjs`；文档与 help 同步。

---

## 6. 测试矩阵

| 类型 | 覆盖 | 工具 | 通过标准 | 频率 |
| --- | --- | --- | --- | --- |
| 色板数据 | 20×8、角色完备、唯一色值 159、顺序与名称 | `node test-palettes.cjs` | ≥ 18 条断言 | 每次改 |
| 分类器 | 15 个合成样本 + 边界 | `node test-pattern-classify.cjs` | 正确率 ≥ 13/15 | 每次改 |
| 对称 | 4 模式 × 对称/非对称样本、配对率、tol | `node test-symmetry.cjs` | ≥ 16 条断言 | 每次改 |
| 分配 | 角色命中（S6/S7/S8/S9）、对称相等（S11） | `node test-role-assign.cjs` | ≥ 20 条断言 | 每次改 |
| 既有 | 61 个测试文件 | `Get-ChildItem test-*.cjs \| % { node $_ }` | 0 失败 | 每次改 |
| 导出 parity | 20 套各取 1 张 | `node scripts/fill-scope-e2e.mjs` | SSIM ≥ 0.99 | 阶段门 |

---

## 7. 性能预算

| 场景 | P50 | P95 | 测量点 | 判定 |
| --- | --- | --- | --- | --- |
| `classify`（120 区域） | < 3ms | < 8ms | 函数计时 | 超 1.2 倍失败 |
| `detect`（120 区域 × 3 模式） | < 6ms | < 15ms | 函数计时 | 同上 |
| `assignByRole`（120 区域 + 冲突修正） | < 10ms | < 25ms | 函数计时 | 同上 |
| 一键配色端到端（120 区域） | < 30ms | < 70ms | `onAutoColor` 全程 | 同上 |
| 20 张方案卡渲染 | < 30ms | < 70ms | UI 首次渲染 | >16ms 掉帧需说明 |

---

## 8. 风险登记册

| 编号 | 风险 | P | I | 分数 | 触发信号 | 缓解 | 兜底 | Owner |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| R1 | 分类在真实素材上误判，导致"按类别选色"看不出差异 | 中 | 高 | 9 | 用户反馈"两类图案配得一样" | 分类器 13/15 有实测数据；边界样本已写进测试 | 分类错误也不影响渲染，仅影响分色策略 | 算法 |
| R2 | 角色分配让某些方案"层次不足"（如马卡龙无深色） | 中 | 中 | 6 | 配色发灰、墨线不显 | 每套逐一核对角色（20/20）；`ground-ink` ΔE < 30 的套在文档中标注 | 回退顺序算法 + 状态行提示 | 数据 |
| R3 | 对称检测误报（插画恰好在镜像上） | 中 | 中 | 6 | 插画被强行对称、左右染色不自然 | 配对率阈值 0.8 + 中心取非 frame 并集；开关可关 | 对称开关关掉即自由分配 | 算法 |
| R4 | 20 张卡让面板过长 | 高 | 低 | 3 | 面板需滚动很久 | 卡改 3 列网格 + 面板内滚动区（max-height 240px）；方案名过长截断 | 只显示色条 + 名称缩写 | 交互 |
| R5 | 旧快照的 `china` 方案找不到，用户以为丢配置 | 中 | 中 | 6 | 打开旧档方案卡无高亮 | `SCHEME_ID_MIGRATION` 映射到 `dunhuang` 并高亮 + 显示「需重新套用」 | 映射表测试冻结 | 模型 |
| R6 | `sig` 升 c2 后所有旧配色显示"需重套" | 低 | 低 | 1 | 载入旧档出现提示 | 属预期（算法变了），提示文案说明"点任一方案即可重画" | — | 算法 |

> 分数 ≥ 6（R1/R2/R3/R5）在阶段门复核。

---

## 9. DoD 与阶段门

**通用 DoD**：每条改动有断言；`node --check` 全部通过；`test-boot-smoke.cjs` 绿（新脚本注册 `moduleSpec`）；无死代码（`applyScheme` 改名 `assignSequential` 并被测试引用）；文档同步（`help.js` 的 fill 条目、README、本册）。

| 门 | 必须通过 | 阻断条件 | 签字 |
| --- | --- | --- | --- |
| G-P0 数据与纯函数 | S1–S5、S10、S12 | 色板数据或分类/对称测试红 | 主控 |
| G-P1 分配 | S6–S9、S11、S16 | 顺序填色痕迹仍在 / 对称对不相等 | 主控 |
| G-P2 UI | S13–S14、R4 缓解 | 20 卡溢出不滚动 / 徽标缺失 | 主控 |
| G-P3 闭环 | S15、S17、S18 | 任一回归 / 性能超 1.2 倍 | 主控 + QA |

---

## 10. 演示脚本

| 时间 | 动作 | 预期 | 失败兜底 |
| --- | --- | --- | --- |
| 0:00 | 打开页面，导入 `honor` 星形素材 | 画布出现星形图案 | 查 `patternItems.length` |
| 0:15 | 点该图案卡「参数」→「填色」页签 | 自动配色面板显示 **20** 张方案卡（可滚动） | 数 `.auto-color-card` |
| 0:30 | 点「敦煌壁画」 | 星形一次上色；状态行「识别：放射 · 对称：未检出 · 自动配色：敦煌壁画（均衡）」 | 查 `auto.cls` |
| 0:45 | 点「马卡龙」 | 同图案换成甜软配色；中心与外圈颜色不同 | 查中心区域色 ∈ ground/hint |
| 1:00 | 导入盾形素材（左右对称），点「包豪斯」 | 状态行「对称：左右」；左右两半同色 | 查每对镜像区域颜色相等 |
| 1:15 | 关闭「对称填色」开关 | 左右两半颜色不同 | 查 `auto.symmetric === false` |
| 1:30 | 再打开开关 | 恢复对称 | — |
| 1:45 | `Ctrl+Z` | 回到关闭对称前（1 步） | 查 history |
| 2:00 | 打开一期旧快照 | 状态行「自动配色需重新套用」；点方案卡后正常重画 | 查 `sig` 前缀 |

---

## 11. 交付物清单

| 交付物 | 路径 | Owner | 验收 |
| --- | --- | --- | --- |
| 20 套色板 + 角色 | `js/palettes.js` | 数据 | S1–S4 |
| 分类器 | `js/pattern-classify.js`（新） | 算法 | S5 |
| 对称检测 | `js/symmetry.js`（新） | 算法 | S10、S12 |
| 角色分配 + c2 | `js/colorize.js` | 算法 | S6–S9、S11 |
| 应用接线 | `js/main.js`（`onAutoColor` 传参 / 记录 cls / 迁移 id） | 模型 | S15 |
| UI | `js/ui.js`、`index.html`、`css/style.css` | 交互 | S13、S14 |
| 测试 | 4 个新/改测试文件 | QA | §6 |
| 文档 | 本册 + `help.js` + README | 交互 | DoD |

---

## 附：待确认

| # | 事项 | 当前默认（未拍板前按此执行） | 拍板人 |
| --- | --- | --- | --- |
| Q1 | `china`/`metal` 两个旧 id 如何映射 | `china→dunhuang`、`metal→neoclassic` | 主控 |
| Q2 | 对称开关默认值 | **开**（未检出对称时自动等同关闭） | 主控 |
| Q3 | 是否需要对角镜像（`diag`） | **默认关闭**，`detect` 支持但不在默认检测链中 | 主控 |
| Q4 | 方案卡的排列 | 3 列网格 + 面板内滚动（max-height 240px） | 主控 |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-01 | 初稿：20 套 × 8 色 + 6 角色、6 类分类器、4 模式对称检测、按角色分配、c2 版本、17 项验收 |
