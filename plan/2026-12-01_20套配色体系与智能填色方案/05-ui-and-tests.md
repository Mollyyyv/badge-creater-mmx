# 05 · UI 改动、测试矩阵、DoD 与演示

> 文档状态：v1.0（可评审）
> 定位：承接总册 G1/G2/G5/G6、S13/S14、§6/§9/§10
> 与总册关系：验收编号与数字以总册 §1.3 为准

---

## 0. 结论先行

1. **20 张方案卡**放进 `#auto-color-schemes`（3 列网格 + 面板内滚动 `max-height:240px`），每张卡显示 8 色色条 + 方案名（超长截断，`title` 显示全名）。
2. **手工取色栏**从"5 个页签 + 7 个色块"改为**一个 20 项 `<select>` + 8 个色块**（色块带中文色名 `title`），容量从 7 变为 8。
3. **新增 3 个 UI 元素**：`#chk-auto-color-symmetry`（对称填色开关，默认开）、类别徽标（在 `#auto-color-status` 内）、对称徽标（同）。未检出对称时开关置灰 + `title` 说明。
4. **测试**：改写 2 个（`test-palettes.cjs`、`test-auto-color.cjs`）、新增 3 个（`test-pattern-classify.cjs`、`test-symmetry.cjs`、`test-role-assign.cjs`）。

---

## 1. 现状基线

| 元素 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 自动配色卡 | `SCHEMES` 循环生成，`grid-template-columns: repeat(3, 1fr)` | `js/ui.js:2585-2605`、`css/style.css` `.auto-color-schemes` | 20 张会撑爆面板（无滚动） |
| 手工取色页签 | 5 个 `.scheme-tab` 按钮 | `js/ui.js:2568-2583` | 20 个页签会换行成一大片 |
| 色块 | 7 个 `.swatch` | `js/ui.js` `renderSchemeSwatches` | 每套变 8 色 |
| 状态行 | 只显示"已应用：方案（亮度）" | `js/ui.js:1250-1268` | 不显示类别与对称 |

---

## 2. UI 改动

### 2.1 自动配色面板（`#fill` 卡内）

```html
<div class="sec-subtitle" style="margin-top:0">一键自动配色</div>
<div id="auto-color-schemes" class="auto-color-schemes" title="…"></div>   <!-- 20 张，内部滚动 -->
<div class="ctrl-row" id="auto-color-variant-row">
  <span class="lbl" style="width:60px">亮度走向</span>
  <div class="seg auto-color-variants" id="auto-color-variants">…均衡/更浅/更深…</div>
</div>
<div class="ctrl-row">
  <label class="chk-inline"><input type="checkbox" id="chk-auto-color-symmetry" checked> 对称填色</label>
  <label class="chk-inline"><input type="checkbox" id="chk-auto-color-sync-mat" checked> 同步全局材质</label>
  <button class="btn" id="btn-auto-color-cancel" style="margin-left:auto">取消自动配色</button>
</div>
<div class="fill-hint" id="auto-color-status">…（含「识别：放射 · 对称：左右」）</div>
```

**CSS**（`css/style.css`）：

```css
.auto-color-schemes {
  display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px;
  max-height: 240px; overflow-y: auto; padding-right: 2px;   /* ★ 20 套滚动 */
}
.auto-color-schemes .auto-color-card { …（保持一期）… }
.auto-color-schemes .auto-color-name {
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;  /* 超长截断 */
}
```

**卡片内容**：色条（8 段 `<i>`）+ 名称（截断）+ `title="敦煌壁画 · 东方矿物古彩 · 厚重做旧"`。

### 2.2 手工取色栏

```html
<div class="ctrl-row">
  <span class="lbl">配色方案</span>
  <select id="sel-fill-scheme" style="flex:1"></select>   <!-- 20 项，★ 替代原页签 -->
</div>
<div class="swatches" id="fill-swatches"></div>           <!-- 8 色块 -->
```

| 行为 | 说明 |
| --- | --- |
| 下拉切换 | 调 `handlers.onPatternSchemeTab(id)`（一期已存在），刷新 8 个色块 |
| 色块点击 | 普通 = 设当前色；Shift+点击 = 单色铺满（一期已有） |
| 色块 `title` | `色名 #RRGGBB（Shift+点击 = 用该色铺满全部可填区域）` |
| `#fill-schemes` | **保留 id**（测试与旧脚本引用），但内容改为空 div 或直接移除渲染；`test-fill-migration.cjs` 的 id 断言需同步放宽 |

> 兼容做法：把 `#fill-schemes` 保留为容器、里面只放那一个 `<select>`，这样 `test-fill-migration.cjs` 的 `id 保留` 断言不用改。

### 2.3 状态行文案（逐字）

| 场景 | 文案 |
| --- | --- |
| 已应用 + 对称生效 | `已应用：敦煌壁画（均衡）；识别：放射 · 对称：左右。点其他方案可换色。` |
| 已应用 + 无对称 | `已应用：马卡龙（均衡）；识别：插画 · 对称：未检出。点其他方案可换色。` |
| 需重套 | `自动配色需重新套用：图案或方案已变化，点任一方案重算。` |
| 角色不足 | `该方案层次不足（缺深色/底色），已按顺序配色。` |
| 未选方案 | `选择方案即一键填满该图案的全部可填区域（可撤销）。` |

### 2.4 对称开关联动

| 条件 | 开关 | 状态行 |
| --- | --- | --- |
| 已应用自动配色且 `auto.symMode` 非空 | 可勾选，勾选态 = `auto.symmetric` | 显示对称模式 |
| 已应用但 `symMode` 为空 | `disabled`，`title="该图案未检出对称结构"` | 显示「对称：未检出」 |
| 切换开关 | 触发 `onAutoColorSymmetry(itemId, on)` → **重画**（1 条历史） | 刷新 |

> **注意**：切换开关会重画（因为对称改变分组），所以是**1 条历史**；开关状态本身也写进 `auto.symmetric`，但**不与重画分开记两条**。

---

## 3. 测试矩阵

| 类型 | 文件 | 覆盖 | 通过标准 |
| --- | --- | --- | --- |
| 色板 | `test-palettes.cjs`（改写） | 20×8、角色完备、唯一值 159、顺序与名称、`byRole`、`SCHEME_ID_MIGRATION` | ≥ 18 条 |
| 分类 | `test-pattern-classify.cjs`（新） | 15 合成样本 + 3 边界、`features` 数值、`CLASS_LABELS` | 正确 ≥ 14/15（`illus8` 标 KNOWN） |
| 对称 | `test-symmetry.cjs`（新） | 4 模式公式、6 样本、贪心不抢配对、`tol` clamp、`pairKey` | ≥ 16 条 |
| 分配 | `test-role-assign.cjs`（新） | 角色命中（S6/S7/S8）、对称相等（S11）、与顺序算法差异（S9）、角色不足回退 | ≥ 20 条 |
| 自动配色 | `test-auto-color.cjs`（改写） | `sig` 格式 `c2:…:sym`、`colorize` 返回 `cls/symmetry/applied`、确定性 | ≥ 30 条 |
| 静态契约 | `test-fill-migration.cjs`（小改） | 19 项：`#chk-auto-color-symmetry` 存在、`#sel-fill-scheme` 存在、脚本顺序 | ≥ 48 条 |
| 全量回归 | 全部 | 61 → 64 个文件 | 0 失败 |

### 3.1 `test-auto-color.cjs` 必须改的断言

| 原断言 | 改为 |
| --- | --- |
| `SIG === 'c1:abc:12:china:7'` | `SIG === 'c2:abc:12:dunhuang:7:0'`（新增 `sym` 段） |
| `colorizeSignature({schemeId:'china'})` | 用 `dunhuang` |
| `colorsOf('china')` | `colorsOf('dunhuang')` |
| `FROZEN_V0`（china 顺序算法结果） | 改为 `assignSequential` 的冻结值，并新增 `assignByRole` 的冻结值（实测回填） |

### 3.2 新增断言清单（关键）

| 文件 | 编号 | 断言 |
| --- | --- | --- |
| classify | K1 | `classify(shield) === 'emblem'` |
| classify | K2 | `classify(star8) === 'radial'`；`classify(wreath8) === 'wreath'` |
| classify | K3 | `classify(text14) === 'text'`；`classify(glyph2) === 'glyph'` |
| symmetry | Y1 | `detect(shield).mode === 'lr'` 且 `ratio ≥ 0.8` |
| symmetry | Y2 | `detect(wreath).mode === 'r180'` |
| symmetry | Y3 | `detect(star5).mode === null` |
| symmetry | Y4 | `detect(simple).mode === null` |
| assign | A1 | frame 色 ∈ `{ground, hint}` |
| assign | A2 | stroke 色 === `ink[0]` |
| assign | A3 | 相邻不同色（同角色池足够时） |
| assign | A4 | 对称对颜色 `===` |
| assign | A5 | 与 `assignSequential` ≥ 5/8 区域不同 |

---

## 4. DoD

- [ ] `SCHEMES.length === 20`，每套 8 色、角色齐备
- [ ] `NS.palettes.byRole('dunhuang','ink')` 返回 1 个
- [ ] `classify` 对 14/15 样本正确（`illus8` 标 KNOWN）
- [ ] `detect` 对 `shield → lr`、`wreath → r180`、`star5 → null`
- [ ] `assignByRole` 满足 S6/S7/S8/S9
- [ ] 对称开关 → 每对镜像区域同色
- [ ] 自动配色面板 20 张卡、可滚动
- [ ] 手工取色下拉 20 项、色块 8 个
- [ ] 状态行含「识别：」与「对称：」
- [ ] `sig` 前缀 `c2`；旧 `c1` 显示需重套
- [ ] `test-boot-smoke.cjs` 绿（`patternClass`/`symmetry` 已注册）
- [ ] 64 个测试文件 0 失败
- [ ] `help.js` fill 条目、README 同步

---

## 5. 演示脚本（3 分钟）

| 时间 | 动作 | 预期 | 失败兜底 |
| --- | --- | --- | --- |
| 0:00 | 导入 `honor` 星形素材 → 图案参数 → 填色页签 | 20 张方案卡（可滚动）；手工配色下拉 20 项 | 数 `.auto-color-card` |
| 0:20 | 点「敦煌壁画」 | 星形立刻上色；状态行「识别：放射 · 对称：未检出」（五瓣无镜像） | 查 `auto.cls` |
| 0:40 | 点「包豪斯/蒙德里安」 | 中心与瓣明显不同色；底色是纸白 | 查中心色 ∈ ground |
| 1:00 | 导入 `police` 盾形素材 → 点「包豪斯」 | 状态行「对称：左右」；左右同色 | 逐对比较 |
| 1:20 | 取消「对称填色」 | 左右出现不同色 | 查 `auto.symmetric === false` |
| 1:35 | 再勾上 | 恢复对称 | — |
| 1:50 | 点「梵高后印象」 | 底色亮黄、主体深蓝/红，明显"印象派" | 目测 + 查 frame 色 |
| 2:10 | 切「更浅 / 更深」 | 整体明暗变化，类别与对称提示不变 | — |
| 2:30 | `Ctrl+Z` ×2 | 依次回退 | 查 history |
| 2:50 | 换 `books` 素材再试 | 识别为「徽章」或「插画」，配色与星形不同 | 对比 `auto.cls` |

---

## 6. 风险

| 编号 | 风险 | P | I | 分数 | 触发信号 | 缓解 | 兜底 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| U1 | 20 张卡让面板找不到某套 | 高 | 低 | 3 | 反馈"找不到新古典" | 滚动区 + 按顺序排列；`title` 显示全名 | 加"搜索/筛选"（后续） |
| U2 | 手工取色的 20 项下拉太长 | 中 | 低 | 2 | 滚动困难 | 原生 select 自带滚动 | 保留页签（可回退） |
| U3 | 沿用 `#fill-schemes` 容器导致 CSS 残留影响 select | 低 | 低 | 1 | 布局错位 | 容器内只放 select，旧 `.scheme-tab` 样式保留但不再使用 | — |
| U4 | 对称开关切换后"重画"与"开关记录"被记成 2 条历史 | 中 | 中 | 6 | 撤销需要两次 | `onAutoColorSymmetry` 内**先写开关再包一次 withHistory**，只入 1 条 | 测试 S16 覆盖 |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-01 | 初稿：20 卡滚动区、下拉改版、对称开关与徽标、逐字文案、测试矩阵（改写 2 + 新增 3）、DoD、3 分钟演示、4 条 UI 风险 |
