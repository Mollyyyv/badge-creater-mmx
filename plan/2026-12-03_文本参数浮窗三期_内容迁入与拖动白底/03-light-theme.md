# 分册 03：浮窗白底样式统一

- 归属阶段：P3
- Owner：**I**（交互/视觉）
- 上游契约：[`00-master.md`](./00-master.md) §2.2 D6
- 状态：待评审

---

## 1. 目标

浮窗视觉与侧栏「文本框属性」一致：白底、深色文字、同样的圆角/边框/阴影/控件外观。

---

## 2. 根因（带位置）

| 编号 | 事实 | 位置 |
| --- | --- | --- |
| F1 | 浮窗是深色硬编码 | `css/style.css` `.text-float-panel`：`background: rgba(20, 22, 26, .94)`、`color: #E8EBEF` |
| F2 | 浮窗作用域重复覆盖了控件的深色变体 | 同文件 `.text-float-panel .lbl { color:#B9C0C9 }`、`select/input { background: rgba(255,255,255,.08) }` 等 |
| F3 | **侧栏的控件基础样式已存在且是全局的** | `.row, .ctrl-row`（L634）、`.ctrl-row .lbl`（L635）、`.slider-ctrl`（L639）、`input[type=number].num`（L643） |
| F4 | 设计 token 完备 | `:root` 有 `--panel:#FFFFFF`、`--border`、`--text`、`--text-2`、`--muted`、`--shadow-pop`、`--accent` |

> 【事实】F3 是本分册的关键：只要**删掉**浮窗作用域的覆盖规则，里面的 `.ctrl-row`/`.lbl`/`.num`/`select`/`input` 会自动套用侧栏同一套基础样式，天然一致，无需重写控件外观。

---

## 3. 设计

### 3.1 容器

| 属性 | 旧（深色） | 新（白底） | 理由 |
| --- | --- | --- | --- |
| `background` | `rgba(20, 22, 26, .94)` | `var(--panel)` | 与侧栏面板同色 |
| `color` | `#E8EBEF` | `var(--text)` | 与侧栏正文同色 |
| `border` | `1px solid rgba(255,255,255,.14)` | `1px solid var(--border)` | 同侧栏分隔线 |
| `box-shadow` | `0 8px 24px rgba(0,0,0,.38)` | `var(--shadow-pop)` | 既有浮层阴影 token |
| `border-radius` | `10px` | `10px`（不变） | — |

### 3.2 标题栏

| 属性 | 新值 |
| --- | --- |
| `padding` | `8px 10px` |
| `border-bottom` | `1px solid var(--border)` |
| `.tfp-title` | `color: var(--text)`、`font-weight: 600`、`font-size: 13px`（对齐侧栏 summary） |
| `cursor` | `grab` / 拖动中 `grabbing` |

### 3.3 关闭按钮

| 属性 | 新值 |
| --- | --- |
| `background` | `transparent` |
| `color` | `var(--muted)` |
| `hover` | `background: var(--bg)`、`color: var(--text)` |
| `border-radius` | `6px` |

### 3.4 控件：**删除覆盖，回落到全局**

**删除**以下 `.text-float-panel` 作用域内的深色覆盖规则：

```css
/* 全部删除 */
.text-float-panel .ctrl-row { …gap: 6px; margin: 6px 0; flex-wrap: wrap; }
.text-float-panel .lbl { …color: #B9C0C9; font-size: 11px; }
.text-float-panel select,
.text-float-panel input[type="range"],
.text-float-panel input.num,
.text-float-panel input[type="text"] { background: rgba(255,255,255,.08); color:#E8EBEF; border-color: rgba(255,255,255,.16); }
.text-float-panel select { … }
.text-float-panel input.num { … }
.text-float-panel input[type="color"] { …rgba(255,255,255,.16)… }
.text-float-panel .check-row,
.text-float-panel .chk-inline { color:#C9D0D8; }
.text-float-panel .btn { …rgba(255,255,255,.10)… }
.text-float-panel .btn:hover { …rgba(255,255,255,.20)… }
.text-float-panel .layout-chip,
.text-float-panel .seg button { …rgba(255,255,255,.08)… }
.text-float-panel .fill-hint { color:#8E97A3; }
.text-float-panel .tfp-body::-webkit-scrollbar-thumb { background: rgba(255,255,255,.18); }
```

删除后，控件自动套用 L634-654 的全局规则 + `.btn` / `.check-row` / `.seg button` 的全局定义 → 与侧栏**逐像素同源**。

**需保留的浮窗专属规则**（布局，非配色）：

```css
.text-float-panel { position:absolute; width:300px; max-height:…; display:flex; flex-direction:column; overflow:hidden; pointer-events:auto; z-index:1; }
.text-float-panel[hidden] { display:none; }
.text-float-panel .tfp-head { display:flex; align-items:center; justify-content:space-between; gap:8px; flex:0 0 auto; }
.text-float-panel .tfp-content { flex:0 0 auto; }           /* 内容固定顶部（Q5） */
.text-float-panel .tfp-body { flex:1 1 auto; overflow-y:auto; }
.text-float-panel .tfp-actions { border-top:1px solid var(--border); }
.text-float-panel .ctrl-row { flex-wrap: wrap; }             /* 窄容器下换行 */
```

**必须保留的两条例外（不是可选的微调）**：

```css
/* 例外 1：侧栏的 .ctrl-row .lbl 固定 width:78px，是从 340px 侧栏推出来的。
 * 浮窗放不下：实测「位置 X/Y」需要 320px、「旋转+字号」需要 308px，
 * 而 280px 浮窗的内容宽只有 260px → 溢出 60px / 48px。
 * 把宽度交还给内容，靠 flex 自适应。 */
.text-float-panel .ctrl-row .lbl { width: auto; flex: 0 0 auto; min-width: 44px; }

/* 例外 2：数字框在侧栏是 flex:1 1 0，浮窗里允许换行后要保持同一行对齐 */
.text-float-panel .ctrl-row .num { flex: 1 1 0; min-width: 48px; }
```

**宽度决策**：浮窗宽度定为 **300px**（二期是 280px）。依据是上面的实测——260px 内容宽放不下双标签行，300px 内容宽 280px 仍紧，但配合「标签 width:auto + 数字框 flex」后两个数字框各得约 100px，够用且不溢出。

【事实】实测数据（浮窗 280px、内容宽 260px）：

| 行 | 需要宽度 | 结果 |
| --- | --- | --- |
| 位置 X/Y（标签+num+标签+num） | 320px | ❌ 溢出 60px |
| 宽 / 高（同上） | 320px | ❌ 溢出 60px |
| 旋转 + 字号（num+num） | 308px | ❌ 溢出 48px |
| 材质下拉（flex:1） | 216px | ✅ |
| 描边（num+color） | 178px | ✅ |

### 3.5 内容区

```css
.text-float-panel .tfp-content { padding: 8px 10px; border-bottom: 1px solid var(--border); background: var(--panel-2); }
.text-float-panel .tfp-content textarea { width:100%; min-height:48px; resize:vertical; }
```

`--panel-2`（`#FBFCFD`）给内容区一点层次区分，但不脱离白底体系。

---

## 4. 验收

| 编号 | 判据 | 方法 |
| --- | --- | --- |
| C1 | `.text-float-panel` 规则内不出现 `rgba(20, 22, 26` | 静态检查 |
| C2 | 浮窗作用域内不出现 `#E8EBEF` / `#B9C0C9` / `#C9D0D8` / `#8E97A3` 等深色字面量 | 静态检查 |
| C3 | `background` 使用 `var(--panel)` | 静态检查 |
| C4 | 浮窗内 `.lbl` 的 `color` 由全局 `.ctrl-row .lbl` 提供（浮窗作用域无深色覆盖） | 静态：`.text-float-panel .lbl { … color: … }` 规则不存在，只允许 `width/flex/min-width` |
| C5 | 浮窗内 `.ctrl-row` 仅保留 `flex-wrap` | 静态：该规则体内容只有 wrap |
| C6 | 目视：浮窗与侧栏并排，控件边框/字号/颜色一致 | 人工 |
| C7 | 目视：浮窗白底在浅灰画布（`#E9EDF2`）上有清晰边界 | 人工（R4 风险） |
| C8 | 浮窗宽 300px；「位置 X/Y」一行不溢出（`scrollWidth ≤ clientWidth`） | 人工 + 目视无双滚动条 |

---

## 5. 风险（本分册专属）

| 编号 | 风险 | 概率 | 影响 | 缓解 | 兜底 |
| --- | --- | --- | --- | --- | --- |
| R3-1 | 删掉覆盖后全局 `.lbl { width:78px }` 让双标签行溢出 | **必然（已实测）** | 中 | 已给出例外规则 1/2 + 浮窗加宽到 300px（§3.4） | 逐控件微调 |
| R3-2 | 白底浮窗落在浅色画布上看不出边界（= 总册 R4） | 中 | 中 | `--shadow-pop` + `var(--border)` 双保险 | 加 `outline` 或轻微磨砂 |
| R3-3 | 深色字面量删漏，出现白底深色混搭 | 中 | 低 | C1/C2 静态检查兜底 | — |

> 【事实】R3-1 **不是推测而是已实测**：浮窗 280px 时内容宽 260px，「位置 X/Y」需 320px、「旋转+字号」需 308px，分别溢出 60px / 48px。因此分册把宽度定为 300px 并保留两条必然需要的例外规则。此风险必须在 P3 阶段门以 C8 复核。

---

## 6. 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-03 | 初版：删除深色覆盖回落全局基础样式、容器/标题栏白底 token、R3-1 标签宽度例外 |
