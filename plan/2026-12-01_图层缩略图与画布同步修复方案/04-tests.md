# 分册 04 · 测试、验收与文档（QA）

- 版本：v1.0 / 2026-12-01
- Owner：QA
- 上游：总册 §6 / §9 / §10；01–03 分册
- 本分册只做设计；代码块为**契约**

---

## 1. 测试分层

```
L1 纯函数单测（Node，无浏览器）
   test-layer-frame.cjs      ← 新增，01 分册全部导出
   test-layer-thumb.cjs      ← 新增，03 分册签名 + 02 分册纯逻辑（materialColor 等）

L2 静态契约检查（Node，读源码）
   test-layer-entry.cjs      ← 既有，追加本方案的静态断言

L3 集成像素比对（headless，需真实 WebGL）
   scripts/layer-thumb-regression.mjs  ← 新增（总册 Q2）

L4 人工冒烟
   附录 A 脚本
```

---

## 2. L1 · `test-layer-frame.cjs`（新增）

**体例**：完全照搬 `test-text-extent.cjs:8-15`（`global.window = { Badge: {} }` + `(0, eval)` + `ok()` 计数 + `process.exit(fail ? 1 : 0)`）。

| 编号 | 覆盖 | 断言数 | 通过标准 |
| --- | --- | --- | --- |
| T-1 | `boxAabb` 与 `textExtent.boxRect` 等价 | ≥ 6 | 三组样例（无旋转 / 45° 方形 / 90° 非方）逐项 ≤ `1e-12`；`null`/零尺寸返回 `null` |
| T-2 | `circleAabb` 与 `renderer.extentOf` 等价 | ≥ 5 | 100 组随机参数逐项 ≤ `1e-12`；`radiusUv = 0` 不被当作缺省；`scale = 0` 不回落到 1 |
| T-3 | `unionExtent` | ≥ 5 | 空 → `null`；含 `null` 丢弃；退化矩形仍参与 |
| T-4 | `boxVisible` | ≥ 4 | `visible:false` → false；`locked:true` 且 `visible:true` → **true** |
| T-5 | `boxSettled` | ≥ 12 | 总册 §4.2 四条规则各 ≥ 3 条；空内容 + 已烘焙 → true；长→短 → false；`fit:'fixed'` → true；`bm=null` → false |
| T-6 | `frameRect` 六条规则 | ≥ 20 | `layerMode:'text'` → 恒 `[0,0,1,1]`；`pattern+group` 不含底座；`pattern+item` 只含当前项；全空 → `[0,0,1,1]`；`baseVisible:false` → `[0,0,1,1]` |
| T-7 | `frameRect` 与 `main.layerExtent` 等价 | ≥ 1 | 20 组场景逐项 ≤ `1e-12`（用 01 分册 §4 的对照实现） |

**合计断言 ≥ 53 条。**

**T-2 的对照实现**：`renderer.js` 不能在 Node 中 `eval`（它引用 `document`/`PIXI`）。因此在测试文件内**内联一份 `extentOf` 的逐行拷贝**，并在文件头注释标注「与 `js/renderer.js:813-823` 同式，改动其一时必须同步」。为防止两份漂移，追加一条**源码级断言**：

```js
// L2 交叉检查（放在 test-layer-frame.cjs 末尾或 test-layer-entry.cjs）
const r = fs.readFileSync('js/renderer.js','utf8');
ok(/hx = r \* c \+ r \* s/.test(r) && /const hx = r \* c \+ r \* s;/.test(fs.readFileSync('js/layer-frame.js','utf8')),
   'circleAabb 与 extentOf 的 AABB 半边长公式同式');
```

---

## 3. L1 · `test-layer-thumb.cjs`（新增）

**必要性**：签名漏字段是本方案最容易复发的一类缺陷（现状 `sigOf` 就漏了 8 个字段）。必须逐字段断言。

| 编号 | 覆盖 | 断言数 | 通过标准 |
| --- | --- | --- | --- |
| U-1 | `thumbSig` 覆盖总册 §3.5 全字段 | ≥ 24 | 对每个字段做「单字段改动 → 签名必须变化」；24 个字段 → 24 条 |
| U-2 | 无关字段不引发重算 | ≥ 3 | 改 `st.layerMode` 对文本层签名**不**变化；改编辑器草稿 `st.textDraft` **不**变化 |
| U-3 | 浮点归一 | ≥ 2 | `x = 0.1+0.2` 与 `x = 0.3` 产生**相同**签名 |
| U-4 | `undefined` 归一 | ≥ 2 | `{opacity: undefined}` 与 `{opacity: 1}` 产生**相同**签名（因默认值均为 1） |
| U-5 | `materialColor` 行为不变 | ≥ 4 | 槽 1 → 预设基色；槽 0 → 跟随 `matKey`；槽 7 → `fill.color`；渐变 → `fill.from` |
| U-6 | `cardIds` 顺序 | ≥ 2 | 与 `renderNow` 的 items 构造同序；`layerMode !== 'pattern'` 时不含图案项 |

**合计断言 ≥ 37 条。**

**DOM stub**：`layer-stack.js` / `layer-thumb.js` 顶层不进 DOM（只在函数体里），因此 Node + 极简 stub 即可 `eval`：

```js
global.window = { Badge: {} };
global.document = { createElement: () => ({ getContext: () => ({}), width:0, height:0 }) };
global.requestAnimationFrame = fn => { fn(); return 1; };
```

（仅在 `thumbSig` / `materialColor` 这类纯逻辑测试中需要；`frameDataUrl` 不在 L1 覆盖范围。）

---

## 4. L2 · `test-layer-entry.cjs` 追加断言

| 编号 | 断言 |
| --- | --- |
| V-1 | `layer-stack.js` 中**不存在** `300` / `320` 的陈旧回报分支（`!/Date\.now\(\) - \(hit\.t/`） |
| V-2 | `main.js` 的 `sync()` 体内包含 `layerStack.syncFromState` |
| V-3 | `layer-frame.js` 被 `index.html` 引入，且 `src` 顺序在 `layer-thumb.js` **之前** |
| V-4 | `renderer.js` 中 `captureThumbnail(` 的调用点 ⊆ {`main.js:3664`（快照）, `renderLayerToCanvas` 内部} |
| V-5 | `css/style.css` 中 `.layer-thumb` 规则含 `object-fit` |
| V-6 | `renderer.js` 中 `new PIXI.Filter(` 的出现次数 **≤ 4**（既有 4 个，不得新增） |

---

## 5. L3 · `scripts/layer-thumb-regression.mjs`（新增）

### 5.1 运行方式（默认，受总册 Q2 约束）

- 若工程已有可用的 headless 方案 → 用它；否则先用 `--manual` 模式输出**基准图 vs 当前图**的拼图，交人工按附录 A 判定。
- 脚本契约：

```
node scripts/layer-thumb-regression.mjs [--scenario B1|B2|B3|B4] [--sizes 40,96,128] [--manual]

输出：
  每个场景 × 每张卡一行：cardId | sig | 生成耗时 | 与基准差% | 判定 PASS/FAIL
  末尾汇总：FAIL 数，退出码 = FAIL ? 1 : 0
```

### 5.2 基准图来源

**必须在 S1 阶段就冻结基准**（拍一次现行**正确**行为的截图不成立——现状就是错的）。因此基准图由**独立渲染路径**产生：

| 方式 | 做法 | 可靠性 |
| --- | --- | --- |
| **B-a（推荐）** | 用主画布 `#canvas-wrap` 的 `getBoundingClientRect()` + 直接对 `app.view` 调用 `renderer.extract.canvas()` **不加 `cropToContent`**，再按 40×40 缩放 | 与生产代码走同一渲染核心，但取景路径独立 → 能检出取景回归 |
| B-b | 手工在画布上截 40×40（Figma/截图工具）后纳入仓库 `plan/…/baseline/*.png` | 可检出渲染核心回归，但不可复现 |
| B-c | 两法一致性：B-a 与 B-b 差 ≤ 1.0% 才采纳 B-a | — |

**【决策】** 采用 **B-a**，并在 S1 阶段先用 B-b 人工校准 3 张卡（整体/图案/底板）。

### 5.3 判定算法（像素差）

```
diff(a, b) = count(像素 p where maxΔ(p.R,p.G,p.B) > 8) / (W*H)
```

- `W = H = 40`（与 `.layer-thumb` 的 CSS 尺寸一致，直接测用户看到的像素）。
- `Δ` 在**预乘 alpha 展开后**比较（避免透明区 RGB 噪声）。
- 透明区域的比较规则：两侧 `alpha < 8` 的像素**不计入分母**；一侧 alpha ≥ 8 另一侧 < 8 → 计为差异像素。

### 5.4 S-3 / S-4 的染色法

- 在页面里注入 `Badge.debug.state` 的改写（**仅测试期**）：把目标层的内容染成 `#FF00FF`（文字改 `fill.color`，图案/底板通过 `state.mat` 换成纯品红平涂），截图后统计品红像素（`R>200 && G<60 && B>200`）占比。
- 判据：该占比必须为 `0`（S-4）或等于基准中该层应有占比 ±1%（S-3）。

---

## 6. L4 · 人工冒烟（附录 A 引用总册 §10）

见总册 §10 的 10 分钟脚本；本分册追加两条：

| 时间 | 动作 | 预期 |
| --- | --- | --- |
| A1 | 收起侧栏 → 拖动画布 → 展开侧栏 | 展开瞬间缩略图即为最新，无「先旧后新」 |
| A2 | 在 WebGL 上下文丢失后（`Badge.renderer.gl.getExtension('WEBGL_lose_context').loseContext()`） | 缩略图变占位，**不白屏、不报未捕获异常**；刷新页面后恢复 |

---

## 7. 回归基线（执行前先记录，执行后必须不降）

| 脚本 | 当前基线 | 要求 |
| --- | --- | --- |
| `test-layer-entry.cjs` | 53/53 | ≥ 53/53 且含 V-1..V-6 |
| `test-text-extent.cjs` | 全绿 | 全绿 |
| `test-pattern-multi.cjs` | 31/0 | 31/0 |
| 其余 `test-*.cjs` | 首次执行时记录 | 不得由本方案引入新失败 |

> 执行命令（PowerShell）：
> ```powershell
> Get-ChildItem test-*.cjs | ForEach-Object { $o = node $_.Name 2>&1; "{0}`t{1}" -f $_.Name, $LASTEXITCODE }
> ```

---

## 8. 验收报告模板

```
## 图层缩略图同步修复 · 验收报告
- 基线提交：<sha>
- 执行日期：<YYYY-MM-DD>
- L1：test-layer-frame.cjs <n>/<n> · test-layer-thumb.cjs <n>/<n>
- L2：test-layer-entry.cjs <n>/<n>
- L3：S-1 <x>% · S-2 <x>px · S-3 <x>% · S-4 <x> · S-5 <n>/20 · S-6 <x>% · S-7 P50/P95 <x>/<y>ms
- L4：附录 A 全部通过 / 失败项：<列表>
- 结论：PASS / FAIL（FAIL 时附阻断条件与负责角色）
```

---

## 9. 文档同步（DoD 之一）

| 文档 | 必须更新的内容 |
| --- | --- |
| `README.md` | 模块清单加入 `js/layer-frame.js`；如有"缩略图"章节，改写为「画框等比缩略图」语义 |
| `plan/2026-12-01_图层缩略图与画布同步修复方案/实施状态.md` | 每个任务完成后填状态与证据（输出片段） |
| `index.html` 注释 | 脚本顺序块无需注释改动，但 `V-3` 保证顺序 |

---

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-01 | 初稿 |
