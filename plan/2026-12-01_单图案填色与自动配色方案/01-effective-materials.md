# 01 · 材质预设与程序化纹路的作用域（effective-material）

> 文档状态：v1.0（可评审）
> 定位：承接总册第 2 章 D1/D2/D6/D7 与第 5 章 5.3–5.4 的可实现投影
> 范围：只定义**作用域解析、读写分流、LUT 槽分配、预览/导出一致性、验收**；不改任何应用代码
> 与总册关系：字段语义以总册 §3.1 为准，本册只补充实现细节。冲突以总册为准。

---

## 0. 结论先行

1. **作用域只有一种表达**：`item.material === null` 即"跟随整体"，非 `null` 即"独立"；同理 `item.tex === null`。没有第三态、没有"部分继承"（细调覆盖是独立于 `material` 的第二个字段，语义见 §2.2）。
2. **解析只有两个入口**：`effectiveMaterial(item)` 与 `effectiveTex(item)`，模板照抄 `editTargetTransform()`（`js/main.js:125-136`）——"当前在编辑谁"只允许一处判断。
3. **下发只有两处**：预览 `js/main.js:2651 syncPatterns()` 与导出 `js/exporter.js:437-448`，两者必须传入**完全相同的三个覆盖** `{mat, tex, matPriority}`。
4. **区域材质 LUT 槽位**：槽 7 继续是 INHERIT（但要写"该图案的 effective 材质"），新增槽 8 = 自动配色的 `colorizeMat`（见 03 册）。槽 8 是**追加**，不重排既有 1..7（`test-materials.cjs` 冻结的槽序不受影响）。
5. **纹理（程序化纹路）不做槽位**：它只有 `uTex*` 一组 uniform，跟着 `syncUniforms` 走同一个覆盖参数即可，零新增纹理。

---

## 1. 现状基线

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 材质预设选择 | 只有一个 `#sel-mat` 下拉，写 `state.mat` | `index.html:1398-1416`、`js/ui.js:2168-2176`、`js/main.js:2305-2311` | 图案项无法表达"我要别的材质" |
| 材质细调 | 四个滑块写 `state.mat[k]` | `js/ui.js:2179-2182`、`js/main.js:2316-2331` | 同上 |
| 纹路 | 下拉 + 五个滑块写 `state.tex` | `index.html:1418-1426`、`js/main.js:2332-2338` | 同上 |
| 下发（预览） | `syncUniforms(…, state, it.sdf, { item: world, base })` | `js/main.js:2665` | `M = st.mat`、`T = st.tex` 是全局单例（`js/shader.js:155-186`） |
| 下发（导出） | 同上 | `js/exporter.js:444` | 同上 |
| 区域材质 LUT 槽 7（INHERIT） | `regionLutPixels(rg, liveMat)` | `js/regionize.js:418-436`、调用点 `js/main.js:2643` | 写的是全局材质，图案级材质进不了区域着色 |
| 材质优先 | 全局 bool | `js/main.js:17,2312-2315`、`js/shader.js:200` | 同上 |

---

## 2. 数据模型

### 2.1 字段与语义

```ts
type MatKey = 'copper' | 'silver' | 'gold' | 'platinum' | 'diamond' | 'hologram';

interface PatternItemScope {
  material: MatKey | null;          // null = 跟随整体 state.mat
  /**
   * 细调覆盖：null = 完全跟随（当 material 也为 null 时，连细调都跟随整体）；
   * 非 null = 在"material 解析出的预设/整体材质"上覆盖这四个通道。
   * 不变式：materialOverride !== null ⇒ material !== null（写细调时若 material 为 null，先显式化为当前整体 key）
   */
  materialOverride: { specular: number; metallic: number; roughness: number; shininess: number } | null;
  tex: null | { type: 0|1|2|3; scope: 0|1; density: number; depth: number; blur: number; angle: number; falloff: number };
}
```

### 2.2 与总册的字段映射

| 总册字段 | 本册语义 | 默认值 | 写入者 |
| --- | --- | --- | --- |
| `item.material` | 预设 key 或 null | `null` | `onPatternMat`、`onResetPatternMaterialScope`、`applyParam('matSpecular'…)` 的显式化 |
| `item.materialOverride` | 四通道覆盖或 null | `null` | `applyParam('matSpecular'\|'matMetallic'\|'matRoughness'\|'matShininess')`（图案态）、`onPatternMat`（清空） |
| `item.tex` | 五+二字段快照或 null | `null` | `applyParam('texType'\|'texScope'\|'tex*')`（图案态）、`onResetPatternTexScope` |
| `item.matPriorityOverride` | `undefined`（跟随）或 bool | `undefined` | 本方案**不写**，仅快照保留 |

### 2.3 解析函数（本册唯一 API）

```ts
/** 该图案实际使用的材质（引用，调用方不得修改返回对象） */
function effectiveMaterial(item: PatternItem | null): Material;
// 伪代码：
//   const base = (item && item.material && NS.materials.PRESETS[item.material]) || state.mat;
//   if (!item || !item.materialOverride) return base;
//   const o = item.materialOverride;
//   return NS.materials.sanitize({ ...base, ...pick(o, ['specular','metallic','roughness','shininess']) });

/** 该图案实际使用的纹路（引用） */
function effectiveTex(item: PatternItem | null): Tex;
//   const base = (item && item.tex) || state.tex;

/** 「材质优先」的生效值 */
function effectiveMatPriority(item: PatternItem | null): boolean;
//   if (item && typeof item.matPriorityOverride === 'boolean') return item.matPriorityOverride;
//   return !!state.matPriority;

/** 面板「编辑目标」的材质/纹路来源（D2：唯一读入口） */
function editTargetMaterial(): { scope: 'group'|'item'; item: PatternItem|null; material: Material; label: string };
function editTargetTex():      { scope: 'group'|'item'; item: PatternItem|null; tex: Tex; label: string };
//   scope = (patternEditTarget === 'item' && patternById(editPatternId)) ? 'item' : 'group'
//   label = scope==='group' ? '图案层整体' : ('图案 · ' + (indexOf(item)+1))
```

**不变量**（由 `test-pattern-scope.cjs` 断言）

- `effectiveMaterial(item)` 恒返回一个含全部 17 个数值字段 + `baseColor[3]` 的对象，`sanitize` 后所有值在 `NS.materials.RANGE` 内。
- `effectiveMaterial(null) === state.mat`（同一引用；调用方不得改）。
- `effectiveTex(item)` 恒返回含 7 字段的对象。
- `item.material !== null ⇒ effectiveMaterial(item).key !== state.mat.key`（可能是同一个 key，但对象不是同一个）。

---

## 3. 关键流程

### 3.1 写侧分流（`applyParam` 的 8 个 key）

| key | 整体态（`patternEditTarget==='group'`） | 图案态（`patternEditTarget==='item'`） | 备注 |
| --- | --- | --- | --- |
| `mat` | `state.mat = sanitize({...PRESETS[v], key: v})`；`applyRegionTextures()`；`updateMat()` | 浮窗无 `mat` 卡 → 走不到；保留兜底 `item.material = v; item.materialOverride = null` | 整体写入**不**触碰任何 `item.material`（S6） |
| `matSpecular` | `state.mat.specular = v` | 若 `item.material==null` → `item.material = state.mat.key`；`item.materialOverride = { ...本图案四通道, specular: v }` | 一次写入即独立 |
| `matMetallic` | 同上 | 同上 | |
| `matRoughness` | 同上 | 同上 | |
| `matShininess` | 同上 | 同上 | |
| `texType` | `state.tex.type = v` | `item.tex = { ...effectiveTex(item), type: v }` | 首次写入快照全量 |
| `texScope` | `state.tex.scope = v` | `item.tex = { ...effectiveTex(item), scope: v }` | |
| `texDensity`/`texDepth`/`texBlur`/`texAngle`/`texFalloff` | `state.tex[k] = v` | `item.tex = { ...effectiveTex(item), [k]: v }` | |

**写入后的统一收尾**：`sync()`（预览）+ `NS.ui.updateMat()`/`updateTexVisibility()`（回填）+ `updatePatternScopeBadges()`（徽标）。

### 3.2 读侧（面板回填）

`updateMat()`（`js/ui.js:257`）改为：

```js
const t = handlers.getEditTargetMaterialInfo();
const m = t.material;                        // effectiveMaterial 或 state.mat
$('mat-dot').style.background = …m…;
$('mat-name').textContent = m.name;
$('mat-desc').textContent = …;
setMatSliders(m);                            // 四通道取 m 的值
$('sel-mat').value = t.scope === 'item'
  ? (t.item.material || t.item ? keyOf(m) : state.mat.key)
  : state.mat.key;
```

> `#sel-mat` 在图案态表示"该图案当前实际材质"：若 `item.material===null`（跟随）则显示整体 key，但徽标说"跟随整体"。

### 3.3 下发（预览 + 导出）

`syncPatterns()`（预览）与 `exporter.js` 的图案循环（导出）都必须写成同一形状：

```js
const eff = {
  item: world,
  base: state.baseSdf,
  mat: effectiveMaterial(it),
  tex: effectiveTex(it),
  matPriority: effectiveMatPriority(it),
};
NS.shader.syncUniforms(slot.filter.uniforms, state, it.sdf || blankSdf(), eff);
```

`syncUniforms` 里对应的三行改动：

```js
const M = opts.mat || st.mat;        // was: const M = st.mat;
const T = opts.tex || st.tex;        // was: const T = st.tex;
u.uMatPriority = opts.matPriority != null ? (opts.matPriority ? 1 : 0) : (st.matPriority ? 1 : 0);
```

**为什么要"保持不变性"**：`syncUniforms` 也被底板 Pass（`js/exporter.js:449`）与文本 Pass（`js/exporter.js:450`）调用，它们不传 `mat/tex` → 自然回落 `st.mat`/`st.tex`，底板与文本行为完全不变。

### 3.4 区域材质 LUT（槽 7 / 槽 8）

| 槽 | 含义 | 写什么 | 读什么（片元） |
| --- | --- | --- | --- |
| 1..6 | 六个预设 | `NS.materials.PRESETS[KEYS[i]]`（不变） | 区域 `material ∈ 1..6` |
| 7 | INHERIT | **该图案**的 `effectiveMaterial(item)`（原为 `state.mat`） | 区域 `material === 0`，且自动配色未跟随 |
| 8（新） | COLORIZE | 自动配色的 `colorizeMat`；无自动配色时与槽 7 相同 | 区域 `material === 0` 且 `uColorizeOn > 0.5` |

调用点统一为：

```js
function colorizeMatOf(item) {
  if (!item || !item.fill.auto || !item.fill.auto.syncMat) return null;
  return NS.materials.PRESETS.gold;     // D7：把配置传给片元，派生值在 03 册 §2.4 定
}
NS.regionize.regionLutPixels(item.regionGraph, effectiveMaterial(item), colorizeMatOf(item));
```

片元侧改动（`index.html` 的 `texelToMat` 调用处）：

```glsl
uniform float uColorizeOn;   // 新增
// 原：texelToMat(uRegionLut, vec2(uv.x, 7.0))
// 新：
texelToMat(uRegionLut, vec2(uv.x, uColorizeOn > 0.5 ? 8.0 : 7.0))
```

`js/shader.js` 的 `createUniforms()` 增 `uColorizeOn: 0`；`syncUniforms` 增：
```js
u.uColorizeOn = (item && item.fill && item.fill.auto && item.fill.auto.syncMat) ? 1 : 0;
```

**约束**：`LUT_STRIDE = 5`、`256 宽 × 2 高` 不变；槽 8 起点 = `s*5 = 40`，末端 texel 44 < 256（`js/regionize.js:396-416`）。`test-materials.cjs` 冻结的是"槽 1..6 与槽 7 的写入值"，槽 8 属追加，不会触碰冻结断言。

### 3.5 作用域复位

`onResetPatternMaterialScope(id)`：
```
item.material = null; item.materialOverride = null;
applyRegionTextures();      // 重传该图案 LUT（槽 7 回到整体材质）
sync(); updateMat(); updatePatternScopeBadges();
```
`onResetPatternTexScope(id)`：`item.tex = null; sync(); updateTexVisibility(); updatePatternScopeBadges();`

两者都**不记历史**（与"材质优先"开关同类的纯显示设置；见总册 D9）。

---

## 4. 文件级改动清单

### 现有文件

| 文件 | 改动 | 函数签名 | 风险 |
| --- | --- | --- | --- |
| `js/main.js` | 新增 6 个解析函数；删除 4 处内联判断 | `effectiveMaterial(item): Material`<br>`effectiveTex(item): Tex`<br>`effectiveMatPriority(item): boolean`<br>`editTargetMaterial(): {scope,item,material,label}`<br>`editTargetTex(): {scope,item,tex,label}`<br>`hashSeed(s): number` | 低：只读函数 |
| `js/main.js` | `applyParam` 8 个 case 分流 | 无签名变化 | 中：写路径，需 S5–S9 |
| `js/main.js` | `syncPatterns` 传 `mat/tex/matPriority` | 不变 | 低 |
| `js/main.js` | `uploadPatternTextures` 传 effective + colorizeMat | 不变 | 低 |
| `js/shader.js` | `M/T/uMatPriority` 覆盖 + `uColorizeOn` | `syncUniforms(target, st, sdf, opts)` 的 `opts` 增三键 | 低（缺省回落全局） |
| `js/regionize.js` | `regionLutPixels(rg, liveMat, colorizeMat?)` | 新增第 3 参（可选） | 低（不改槽 1..7 语义） |
| `js/exporter.js` | 图案循环传三覆盖 + LUT 加 colorizeMat | 无 | 中：导出 parity |
| `index.html` | 片元新增 `uColorizeOn` 与槽选择 | — | 中：GLSL，需 `test-shader-syntax.cjs`/`test-glsl-webgl1.cjs` 绿 |
| `js/ui.js` | `updateMat`/`updateTexVisibility` 改读编辑目标；徽标 | 新增 `updatePatternScopeBadges()` | 低 |
| `js/help.js` | `mat`/`tex` 两条 `how`/`mis` 补作用域说明 | — | 极低 |

### 新增文件

| 文件 | 核心 API | 说明 |
| --- | --- | --- |
| （无） | — | 本册不新增文件；`js/colorize.js` 属 03 册 |

---

## 5. 性能与内存预算

| 场景 | P50 | P95 | 测量点 |
| --- | --- | --- | --- |
| `effectiveMaterial` 单次 | < 6µs | < 15µs | 微基准（1e5 次平均） |
| `syncPatterns`（N=20，含 20 次 effective） | < 1.2ms | < 3ms | `sync()` 计时 |
| 图案态材质细调拖动 | < 4ms | < 8ms | `applyParam` + `sync` 计时 |
| LUT 重传（单图案） | < 1.5ms | < 4ms | `uploadPatternTextures` 计时 |

**内存**：`materialOverride` 48B/图案、`tex` 约 120B/图案；N=20 合计 < 4KB。LUT 纹理 2KB/图案（已有），槽 8 不增加纹理数量。

---

## 6. 迁移与兼容

| 来源 | 处理 | 结果 |
| --- | --- | --- |
| 旧快照（无 `material/materialOverride/tex`） | 读侧缺省 `null`/`null`/`null` | 视觉与升级前**逐像素一致** |
| 旧快照（有 `mat` 但无图案级字段） | `state.mat` 照常恢复 | 同上 |
| 历史快照（`captureHistorySnapshot`） | 增加 `material/materialOverride/tex` 三字段 | 撤销材质切换可还原 |
| 刚导入的图案 | `buildPatternItem` 初始化 `null/null/null` | 默认跟随整体 |
| 删除图案 | 无需清理（字段随 item 一起释放） | — |

**兼容红线**：
1. 不得为了"顺手"在整体切材质时把 `item.material` 刷成 `null`（S6）；
2. 不得在图案态切材质时改 `state.mat`（S5）；
3. 底板边框材质（`state.base.borderMaterial`）与文本材质（`LUT 槽 7` = `state.mat`）**不受**本册影响，仍走全局。

---

## 7. 验收与风险

### 7.1 验收映射（总册编号）

| 总册编号 | 本册断言点 |
| --- | --- |
| S5 | `B.material==='diamond'`、`state.mat.key==='gold'`、A/C `material===null` |
| S6 | 整体换铜后 A/B/C `item.material` 仍全 `null` |
| S7 | 复位后 `effectiveMaterial(B).key === state.mat.key` |
| S8 | 细调覆盖不污染整体；显式化后 `material !== null` |
| S9 | `item.tex.type===2` 而 `state.tex.type===1` |
| S15 | LUT 槽 7/8 的写入值与 `uColorizeOn` |
| S17 | 预览/导出 SSIM ≥ 0.99 |

### 7.2 本册风险

| 编号 | 风险 | P | I | 分数 | 触发信号 | 缓解 | 兜底 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| M1 | 导出漏传 `mat/tex` 覆盖 → 预览/导出不一致 | 中 | 高 | 9 | SSIM < 0.99 | 预览与导出写同一个 `eff` 对象构造；`test-pattern-scope.cjs` 断言两处出现同一三元组 | parity 用例进阶段门 G-P1 |
| M2 | 片元槽 8 选择写错（漏 `uColorizeOn` 声明） | 中 | 高 | 9 | 着色器编译失败 / 全黑 | `test-shader-syntax.cjs` + `test-glsl-webgl1.cjs` + 片元 `uniform` 声明与 `createUniforms` 双侧断言 | 槽 8 保持全 0 时也不影响槽 7 |
| M3 | `effectiveMaterial` 返回 `state.mat` 引用被调用方改写 | 低 | 高 | 3 | 换一个图案的细调后其他图案也变 | 约定"只读"；`materialOverride` 路径每次都 `sanitize({...})` 产生新对象 | 单测断言 `effectiveMaterial(null) === state.mat` 且 `effectiveMaterial(B) !== state.mat` |
| M4 | 纹路"半跟随"（只有部分字段独立）造成理解困难 | 低 | 中 | 2 | 反馈"改了一个滑块别的也变了" | `item.tex` 永远全量快照（首次写入即拷贝 7 字段） | 徽标 + 复位按钮 |

---

## 8. 待主控确认

无新增待确认项；总册「附：待确认」Q1（材质优先不逐图案）即本册 D6 的出处。

---

## 附：与现有代码的对接锚点

| 语义 | 文件:行号 |
| --- | --- |
| 变换作用域唯一入口（本册模板） | `js/main.js:125-136` |
| 整体/单项合成 | `js/main.js:141-155` |
| 材质预设表与槽序 | `js/materials.js:19-99` |
| 材质范围 clamp | `js/materials.js:101-126` |
| 材质 uniform 下发 | `js/shader.js:155-173` |
| 纹路 uniform 下发 | `js/shader.js:175-186` |
| 材质优先 uniform | `js/shader.js:197-200` |
| 预览逐图案下发 | `js/main.js:2651-2667` |
| 导出逐图案下发 | `js/exporter.js:437-448` |
| 区域 LUT 打包 | `js/regionize.js:386-436` |
| LUT 上传调用 | `js/main.js:2639-2645` |
| 材质参数写入口 | `js/main.js:2305-2338` |
| 材质面板回填 | `js/ui.js:250-275` |
| 纹路滑块定义 | `js/ui.js:57-63` |
| 纹路显隐规则 | `js/ui.js:270-275` |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-01 | 初稿：解析函数、写侧分流表、下发三覆盖、LUT 槽 7/8 分配、迁移红线、验收与 4 条风险 |
