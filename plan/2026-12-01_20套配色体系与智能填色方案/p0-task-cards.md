# P0 任务卡（可直接开工）

> 范围：P0 = 20 套色板数据 + 两个纯函数模块（分类 / 对称）。做完这 4 张卡，P1 的分配与 P2 的 UI 才能并行。
> 约定：每张卡可独立提交、独立回滚；验收证据写进提交说明。

---

## P0-1 20 套色板与角色标注（需求 ①）

**目标**：`js/palettes.js` 换成 20 套 × 8 色，每色带 `role`；`byRole` 可用；旧 id 有迁移表。

**根因**：`js/palettes.js:11-42` 只有 5 套 × 7 色，无角色字段。

**改动文件**

| 文件 | 改动 |
| --- | --- |
| `js/palettes.js` | 整文件改写（数据源 = [`01-palettes-20.md`](01-palettes-20.md) §3，逐字） |
| `test-palettes.cjs` | 改写断言（见步骤 4） |

**步骤**
1. 按 §3 的 20 张表逐套写入 `SCHEMES`（`{ id, name, tag, colors: [{hex,name,role}] }`）；hex 全小写、顺序 = 用户给定。
2. 实现 `byRole(id, role)`：`SCHEMES` 里 `filter(c => c.role === role).map(c => c.hex)`；`byId/colorList` 保持现签名。
3. 导出 `ALL_ROLES` 与 `SCHEME_ID_MIGRATION`。
4. 改写 `test-palettes.cjs`：数量 20、每套 8、角色完备、唯一值 159、名称顺序、`byRole`、迁移表。

**验收**
- `SCHEMES.length === 20`；`colors.length === 8`；每套 `ink===1 && ground===1 && accent>=2`；
- 160 个色值唯一 159（重复恰为 `#a3b899`）；
- `SCHEMES.map(s=>s.name)` 逐字等于用户给定 20 个名称；
- `node test-palettes.cjs` ≥ 18 条全绿。

**风险**：色值大小写/空格不一致 → 唯一值统计偏移。缓解：全部小写，测试逐字比对。

**并行**：与 P0-2、P0-3 完全独立。

---

## P0-2 图案类别分类器（需求 ② 的基础）

**目标**：`NS.patternClass.classify` 可用、确定、可解释（返回 `why`）。

**根因**：一期无类别概念（`js/colorize.js` 只用距离与 id）。

**改动文件**：`js/pattern-classify.js`（新）、`index.html`（引入）、`js/main.js`（`moduleSpec`）、`test-pattern-classify.cjs`（新）

**步骤**
1. 实现 `features()`：`n / frameCount / strokeRatio / angReg / areaCV / areaRatio / distCV`（定义见 [`02`](02-pattern-classify.md) §2）。
2. 实现 6 条有序规则（§3，**注意用修正后的阈值**：`angReg ≥ 0.65`；`n ≥ 12 && angReg < 0.60` 才判 illustrative）。
3. `CLASS_LABELS` 中英映射。
4. 写测试：15 个合成样本（构造代码见 §4 的样本描述），`illus8` 标 `KNOWN` 不计失败。

**验收**
- 14/15 正确（`illus8` 已知边界）；
- `classify([], 1024)` → `glyph` 不抛错；
- 同输入两次结果相同。

**风险**：阈值对 5~7 个区域敏感 → 已实测 `radial5 = 0.67`，阈值定 0.65。

**并行**：与 P0-1、P0-3 独立。

---

## P0-3 对称检测（需求 ③ 的基础）

**目标**：`NS.symmetry.detect` 返回模式、配对、配对率。

**根因**：一期无对称概念。

**改动文件**：`js/symmetry.js`（新）、`index.html`（引入）、`js/main.js`（`moduleSpec`）、`test-symmetry.cjs`（新）

**步骤**
1. 内容中心 = 非 frame 并集中心（无非 frame 用全部）。
2. 4 个镜像公式（[`03`](03-symmetric-assign.md) §2.2）。
3. 贪心配对（按距离升序，一区域只入一对），`tolPx` 默认 24，clamp 4..96。
4. `ratio = pairs.length / floor(n/2)`；`≥ 0.80` 成立；检测链 `lr → tb → r180`。
5. `pairKey(a,b)` 规范化；`MODE_LABELS`。

**验收**
- `shield → lr`（ratio ≥ 0.8）；`wreath → r180`；`star5 → null`；`simple → null`；
- `detect` 对 <2 区域返回 `{mode:null,ratio:0,pairs:[],singles:[]}`；
- 一个区域不会被两个配对抢走（构造 3 区域用例）。

**风险**：`wreath` 只有 180° 对称 → 检测链必须含 `r180`，否则麦穗永远检不出。

**并行**：与 P0-1、P0-2 独立。

---

## P0-4 按角色分配（需求 ② 的核心）→ 实际落在 P1，但 P0 先立骨架

**目标**：`assignByRole` 骨架 + 6 个类别模板 + 与 `assignSequential` 的对照测试。

**根因**：`js/colorize.js:123-173` 是纯顺序轮转。

**改动文件**：`js/colorize.js`、`test-role-assign.cjs`（新）

**步骤**
1. 把一期 `applyScheme` 改名 `assignSequential` 并保留导出。
2. 新增 `assignByRole`（7 步见 [`04`](04-role-assignment.md) §4）。
3. `colorize()` 增 `symmetric/cls` 入参与 `cls/symmetry/applied` 出参；`ALGO_VERSION='c2'`；`sig` 加 `sym` 段。
4. 测试：S6/S7/S8/S9 + 角色不足回退。

**验收**
- frame 色 ∈ `{ground,hint}`；stroke 色 = `ink[0]`；
- 相邻不同色；与 `assignSequential` ≥ 5/8 区域不同；
- 角色不足的方案（构造）回退顺序算法且 `fallback:true`。

**风险**：改核心分配 → 必须保留 `assignSequential` 作为可回退路径（配置或代码开关）。

**并行**：依赖 P0-1（`byRole`）与 P0-2/P0-3（`cls` 与 `sym`）。

---

## 依赖与并行

```
P0-1 色板 20 套 ───────────┐
P0-2 分类器（独立）─────────┼─► P0-4 分配（assignByRole）
P0-3 对称（独立）───────────┘         │
                                      └─► P1 MODEL 接线 ─► P2 UI ─► P3 闭环
```

**第一天可三人并行**：P0-1 / P0-2 / P0-3。

---

## P0 退出标准

- [ ] 20 套色板数据就位，角色齐备，`test-palettes.cjs` 绿
- [ ] `classify` 14/15，`test-pattern-classify.cjs` 绿
- [ ] `detect` 4 模式正确，`test-symmetry.cjs` 绿
- [ ] `assignByRole` 满足 S6–S9，`test-role-assign.cjs` 绿
- [ ] `moduleSpec` 已注册 `patternClass` 与 `symmetry`，`test-boot-smoke.cjs` 绿

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-01 | 初稿：4 张 P0 卡（色板、分类、对称、分配）、依赖图、5 条退出标准 |
