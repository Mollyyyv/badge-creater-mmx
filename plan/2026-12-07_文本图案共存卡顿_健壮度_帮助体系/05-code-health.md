# 05 · 分册：代码健壮度

> 展开 `00-master.md` §5「P1-5」与通用 DoD。**只做设计**；所有清单均可用现有测试风格（Node + `vm` + 正则/静态分析）自动校验。
> 版本：v1.0 · 2026-12-07

---

## 0. 审计快照（2026-12-07 实测）

| 指标 | 实测值 | 方法 |
|---|---|---|
| `js/*.js` 文件数 | 49 | `Get-ChildItem js -Filter *.js` |
| `index.html` 引入脚本 | 48（含 vendor 1） | 正则 `src="js/..."` |
| JS 总体积 | ≈ 971 KB（不含 pixi 446 KB） | 文件大小累加 |
| 语法错误 | 0 | `new vm.Script(src)` 逐个编译 |
| 同文件同名顶层函数重复 | **5 个名字 / 2 个文件**（实际 4+1 个被静默覆盖） | `function\s+name\(` 计数 |
| `$('id')` / `getElementById('id')` 静态引用 | 421 处 | 正则 |
| 其中在 `index.html` 中**不存在**的 id | **10 个唯一** | 与 HTML `id="…"` 集合求差 |
| 空 catch / 仅注释 catch | 65 处 | `catch (e) {\s*(/\*…\*/)?\s*}` |
| `NS.*` 跨模块调用点 | 421+ | 正则 |
| 已知 arity 冲突（真问题） | 1（`NS.textBake.compositeAtlas` 3 参 vs 4 参声明） | 调用点实参计数 vs 声明 |
| 既有测试 | 92 个 `.cjs`，91 通过 | `node test*.cjs` |

---

## 1. 缺陷清单与修法

### D1 · 同名函数重复定义（静默覆盖）

| 文件 | 函数 | 行号 | 结论 |
|---|---|---|---|
| `js/main.js` | `beginTextEdit` | 1807 / 1889 | 后者生效，前者为死代码 |
| `js/main.js` | `previewTextContent` | 1820 / 1902 | 同上 |
| `js/main.js` | `commitTextEdit` | 1837 / 1919 | 同上 |
| `js/main.js` | `cancelTextEdit` | 1872 / 1954 | 同上 |
| `js/main.js` | `setTextFont` | 2205 / 2245 | 同上 |

**为什么危险**：函数声明提升时**后者覆盖前者**。维护者读到第一份（1807–1884）会以为它是生效逻辑，改它没有任何效果；而 `setTextFont` 的两份如果内容不一致，会导致"改字体只生效一半"这类极难查的问题。

**修法**：

1. 用 `git log -L` 确认两份的差异与引入时间；
2. **保留后者**（生效版），删除前者；
3. 在保留版本上方加注释：`/* 单一实现（2026-12-07 去除重复定义：原 1807-1884 的同名副本被静默覆盖，已删除） */`；
4. `test-code-health.cjs` 断言：`js/*.js` 每个文件内 `function <name>(` 的 name 集合无重复。

**验收**：`node test-code-health.cjs` 退出码 0；`test-text-commit.cjs`、`test-text-gesture.cjs`、`test-text-extent.cjs`、`test-text-layout-v4.cjs` 全通过。

---

### D2 · `exporter` 调用 `compositeAtlas` 少传 opts（导出丢色层）

**证据**：

- `js/text-bake.js:604`：`function compositeAtlas(layers, boxBaked, res, opts)`
- `js/main.js:1073-1076`：预览侧传了 `{ exclude, buffer }`
- `js/exporter.js:462`：`const atlas = NS.textBake.compositeAtlas(state.textLayers, boxBaked, res);` ← **只有 3 参**
- 影响：`opts.color === undefined` 时 `compositeAtlas` 内部的颜色图分支（`js/text-bake.js:630-638`）**不会按导出侧的预期分配/复用**，导致导出侧 `atlas.color` 分支（`exporter.js:470-476`）拿到 `undefined`，描边/轮廓颜色子图丢失 → 「预览有色、导出无色」。

**修法（契约）**：

```js
// main.js: exportJob
job.textAtlasOpts = {
  buffers: state.atlasBufs,          // 04 分册 §3.3
  exclude: null,
  ghost: false,
  editScope: null,
};
// exporter.js
const atlas = NS.textBake.compositeAtlas(state.textLayers, boxBaked, res, job.textAtlasOpts);
```

**验收**：`test-text-bake-v3.cjs` 追加：

```
同一 layers/boxBaked/res/opts 下，compositeAtlas 两次调用结果逐字节相等；
且 atlas.color / atlas.matId 在「有描边/轮廓颜色」的样例上均非空。
```
外加 `node scripts/export-wysiwyg.mjs` 的 SSIM ≥ 0.98。

---

### D3 · 10 个「伪 ID」引用

| # | id | 引用处 | 现状判定 | 处置 |
|---|---|---|---|---|
| 1 | `sel-text-layer` | `js/ui.js:499` | 旧「文本层下拉」已被侧栏 `layer-stack` 取代；代码里已有 `if (sel)` 守卫 | **删除该死分支**（保留 `state.textSelection` 同步逻辑） |
| 2 | `text-name` | `js/ui.js:521`（批量 disable 列表） | 元素不存在；`$(id)` 返回 null 已被 `if (e)` 守卫 | 从数组移除 |
| 3 | `text-visible` | 同上 | 同上 | 从数组移除 |
| 4 | `btn-text-new` | 同上 | 已被 `btn-layer-new-text` 取代 | 从数组移除 |
| 5 | `btn-text-del` | 同上 | 已被图层卡按钮取代 | 从数组移除 |
| 6 | `btn-text-up` | 同上 | 已被卡片拖拽取代 | 从数组移除 |
| 7 | `btn-text-down` | 同上 | 同上 | 从数组移除 |
| 8 | `pattern-param-group` | `js/ui.js` | 参数卡改为「浮窗搬移」后不再有该容器 | 查引用处，若仅 `style.display` 控制则删除 |
| 9 | `pattern-item-param-group` | `js/ui.js` | 同上 | 同上 |
| 10 | `btn-layer-more` | `js/layer-stack.js:682-683` | 侧栏没有「更多」按钮（只有 `btn-layer-new-text`） | 删除该分支；如需保留功能请在 HTML 补按钮 |
| 11 | `export-fallback` | `js/exporter.js` | 导出降级提示容器不存在 | 若用 toast 替代则删除；否则 HTML 补 |

**修法**：逐项判定 → 删除或补节点；**不允许**用 `if (el)` 守卫"糊过去"（守卫是运行时掩盖，静态契约测试才是根治）。

**验收**：`test-dom-id-contract.cjs`：

```
断言 1：js/*.js 中所有 `$('<literal>')` 与 `getElementById('<literal>')` 的 literal
        都在 index.html 的 id 集合内（ALLOWLIST 为空数组）。
断言 2：ALLOWLIST 必须为空（防止以后偷偷加白名单）。
```

---

### D4 · 跨模块 arity 冲突

**唯一确认的真问题**：`NS.textBake.compositeAtlas`（见 D2）。

其余 22 条"arity 冲突"经人工甄别为**误报**：

| 类 | 例子 | 为何是误报 |
|---|---|---|
| 可选参数被省略 | `NS.ui.toast(1)` vs `toast(msg, type)` | JS 允许省略实参 |
| 对象/数组字面量内的逗号被误算 | `NS.shader.syncUniforms(a, {x:1,y:2})` 被数成多参 | 静态计数无法识别嵌套 |
| 具名对象参数 | `NS.history.create({...})` | — |
| 多写实参无害 | `syncUniforms` 多传 11 个 | 多余实参被忽略 |

**修法**：不做全局 arity 检查（噪声太大）；只对**关键 API**建白名单契约：

```js
// test-code-health.cjs 的 CRITICAL_ARITY 表
const CRITICAL_ARITY = {
  'compositeAtlas': [4],
  'frameDataUrl': [4],
  'renderLayerToCanvas': [4],
  'bakeBox': [3],
  'boxSize': [3],
  'syncUniforms': [4],
};
```
对每个调用点用"括号深度感知"的实参计数（考虑 `{[` 嵌套），不匹配则失败。

---

### D5 · 空 catch 治理

见 `02-frame-robustness.md` §5（同一契约，避免重复定义）。此处只补**基线数字**与**计数口径**：

- 基线：65 处；
- 计数口径：`catch\s*\([^)]*\)\s*\{\s*(/\*[^*]*\*/)?\s*\}`（单行）——多行空 catch 由 `test-code-health.cjs` 用括号配平解析补足；
- 门槛：`总数 ≤ 65` 且「新增代码（按 git diff 新增行）中的空 catch = 0」。

---

### D6 · 模块注册清单漂移

**现状**：`js/main.js:4726` `moduleSpec()` 手写模块清单；`js/main.js:4746` `checkModules()` 校验。新增文件若忘记登记，`checkModules` 检测不到（"文件存在但未注册"）。

**修法**：

```js
function moduleSpec() {
  // 从 index.html 的 <script src="js/…"> 派生；vendor 与 optional 懒加载模块排除
  return Array.from(document.querySelectorAll('script[src]'))
    .map(s => s.getAttribute('src'))
    .filter(src => /^js\//.test(src) && !OPTIONAL_MODULES.has(src));
}
```

**验收**：`test-boot-diagnostics.cjs` 追加：`index.html` 中每个 `js/*.js` 都在 `moduleSpec()` 结果中（或列于 `OPTIONAL_MODULES`）。

---

### D7 · 大文件可维护性（渐进，不强拆）

| 文件 | 行数级 | 风险 | 本方案处置 |
|---|---|---|---|
| `js/main.js` | ~4945 行 | 单文件承载状态机+渲染接线+历史+导出装配 | **不拆**（拆会破坏 69 处 `sync()` 与闭包状态）；只做**分区注释**（已有）与 D1 去重 |
| `js/ui.js` | ~3039 行 | 面板绑定 + 动态滑杆 + 状态回填 | 不拆；只做 D3 清理 |
| `js/text-bake.js` | ~777 行 | 烘焙 + 合成 | 不拆 |

**【决策】** 明确记录：本方案不以"拆文件"作为健壮度手段。理由：这些文件靠闭包共享 `state`/`history`/`renderer`，拆分的回归面远大于收益。

---

## 2. 静态契约测试规格（`test-code-health.cjs`）

```js
const RULES = [
  { id: 'C1', name: '同文件同名顶层函数唯一',
    check: src => dupTopLevelFunctions(src) },
  { id: 'C2', name: '空 catch 不增加',
    check: src => countEmptyCatch(src) },
  { id: 'C3', name: '关键 API 实参个数',
    check: (src, file) => arityViolations(src, CRITICAL_ARITY) },
  { id: 'C4', name: '关键 API 调用前不得直接跳过错误',
    check: src => /compositeAtlas\([^,]+,[^,]+,[^,)]+\)/.test(src) ? ['compositeAtlas 缺 opts'] : [] },
  { id: 'C5', name: 'IIFE + use strict',
    check: src => /^\/\*![\s\S]*?\*\/\s*\(function \(\) \{/.test(src) },
];
```

## 3. 落地顺序

| 步 | 动作 | 风险 | 前置 |
|---|---|---|---|
| 1 | `test-code-health.cjs` + `test-dom-id-contract.cjs` 先写好，**允许先红** | 零（只读） | 无 |
| 2 | D3 逐项处置（删分支 / 补节点）；每改一项跑一次测试 | 低 | 1 |
| 3 | D2 修 `exportJob.textAtlasOpts` + exporter；跑 `export-wysiwyg` | 中（R4） | 1 |
| 4 | D1 去重（先 `git log -L` 比对两份内容） | 中（行为可能变，因删的是"以为生效其实没生效"的代码 → 实际**不变**） | 1 |
| 5 | D6 模块清单派生 | 低 | 无 |
| 6 | D5 空 catch 接入 `NS.diag`（见 02 分册） | 低 | 无 |

## 4. 验收清单

| # | 断言 | 测试 |
|---|---|---|
| 1 | 无同文件同名顶层函数 | `test-code-health.cjs` C1 |
| 2 | 空 catch ≤ 65 且新增为 0 | C2 |
| 3 | 关键 API 实参数正确 | C3/C4 |
| 4 | 421 处 ID 引用全部存在、白名单为空 | `test-dom-id-contract.cjs` |
| 5 | 导出 atlas 与预览 atlas 同参逐字节相等 | `test-text-bake-v3.cjs` 追加 |
| 6 | 模块清单与 `index.html` 一致 | `test-boot-diagnostics.cjs` 追加 |
| 7 | 既有 92 个测试全绿 | `node test*.cjs` |

## 5. 变更记录

| 版本 | 日期 | 变更 |
|---|---|---|
| v1.0 | 2026-12-07 | 首版：审计快照 + D1–D7 + 静态契约测试规格 |
