# 分册 02 · 交互与画布编辑

> 归属：交互域。只做设计，不改代码。字段语义以总册第 3 章为准。

## 1. 本册范围

| 负责 | 不负责 |
| --- | --- |
| 内容输入提交语义（Enter / 按钮 / 提示） | 自动适配算法（分册 01） |
| 画布命中、选框、三个手柄 | 撤销栈结构（分册 03） |
| 画布内文字编辑（含 IME） | 渲染 Pass 改动 |
| 键盘快捷键与 PPT 级最小操作集 | 数据迁移 |

## 2. 现状与问题（【事实】）

| # | 事实 | 位置 | 后果 |
| --- | --- | --- | --- |
| 1 | 内容框 `input` 直连参数写入 | `js/ui.js:487` | 每敲 1 字触发整层重烘 + 全层合成；中文输入法组合期反复重烘 |
| 2 | 无 Enter / 无「应用」按钮 / 无成功提示 | `js/ui.js:486-488` | 用户不知道是否生效；输入框失焦后状态不明 |
| 3 | 画布点击只做区域选中 | `js/main.js:1301-1307`（`onCanvasPick`） | 点文字没有任何反应 |
| 4 | 交互只有「拖拽移动 / 滚轮缩放」 | `js/main.js:513-545`（`dragLayers` / `zoomLayersAt`） | 无旋转、无选框、无命中 |
| 5 | 文本编辑无撤销 | `js/main.js`（只有 `regionHistory`，`:76`） | 误删无法回退 |

## 3. 内容提交（G1）

### 3.1 状态机

```
idle ──input──► dirty(草稿) ──Enter/按钮/blur──► commit ──► idle
                   │
                   └─compositionstart──► composing ──compositionend──► dirty
```

**规则（【决策】）**：
1. `input` 只写 `textDraft`，**禁止**调用 `onSetTextParam`。
2. `composing===true` 时 `Enter` 不触发 commit（避免选词确认键被吞）。
3. `blur` 触发 commit 的条件：`textDraft.content !== layer.content`。
4. commit 后 `textDraft` 清空并回到 `idle`。
5. 切换选中层 / 切换模板 / 删除层时，若 `dirty` 则先 commit 再切（不丢草稿）。

### 3.2 提示文案（可读性要求）

| 场景 | 文案模板 |
| --- | --- |
| 正常 | `已应用：「{内容前 12 字}」· {n} 字 · {布局} · 字号 {fs}px` |
| 有自动修正 | 追加 `· ⚠ {第一条 fix}`（最多 1 条，其余进面板状态行） |
| 空内容 | `内容为空，未生成文字（输入后按 Enter 应用）` |
| 超长截断 | `内容超 200 字，已截断为 200 字` |

**约束**：提示必须同时出现在 **toast** 与**面板状态行**（toast 3.4s 消失，状态行常驻）。

### 3.3 控件

- 内容行：`<input id="text-content">` + `<button id="btn-text-apply">应用</button>`。
- 帮助文案（`help.js` 的 `text` 条目）补充：`Enter 或「应用」确认；中文输入法选词期间不会误提交`。

## 4. 画布命中与选框（G3 前置）

### 4.1 命中

- 入口：`onCanvasPick` 之前插入文本命中分支（**仅在 `layerMode==='text'` 或「文本优先」时**，避免抢走填色/区域选择）。
- 顺序：按 `z` 降序（最上层优先）。
- 判定：见总册 4.5；为性能先做层级 AABB 粗筛，再做逐字判定。
- 命中后：`textSelection = id`；若同一次点击带 `shift` 则追加多选（P2 只做单选，多选留 P3）。

### 4.2 选框与手柄的位置

```
选框 = 全体字形 AABB（旋转后）外扩 8 CSS px
手柄：
  旋转手柄：选框上方中点向上 24 px，圆形 12 px 直径
  缩放手柄：选框右下角，方形 12 px
  移动区：选框内部
```

- 覆盖层：新增 `div#text-overlay`（绝对定位，`pointer-events:none`；仅手柄与选框边框 `pointer-events:auto`）。
- 位置换算：UV → CSS 像素用 `renderer` 的相机（`displaySize / zoom / viewPos`），复用 `screenToSdfUv` 的逆变换（需在 `renderer.js` 新增 `sdfUvToScreen([u,v])`）。
- **约束**：覆盖层必须在相机缩放/平移、层变换、面板折叠后都跟随；重算时机 = `sync()` 之后（一次性）。

## 5. 三个手柄的交互规格（G4）

| 手柄 | 起始 | 过程 | 结束 | 映射 |
| --- | --- | --- | --- | --- |
| 移动 | 选框内按下 | 指针位移 → `uTextOffset`（UV 预览） | 松手把偏移写回 `anchor`（`mode='percent'`，`x/y` 为排版中心），重烘一次 | `anchor` |
| 旋转 | 旋转手柄按下 | 角度 = `atan2` 相对选框中心；`rotation = 起始rotation + Δ`，量化 0.5° | 松手提交一次 | `rotation` |
| 缩放 | 角手柄按下 | 距离比 `k` → `fontSize = 起始fontSize × k`，clamp 8..400，量化 1px | 松手提交一次 | `fontSize` |

**数值约束**：
- `rotation` 超 ±180 → 归一化（不改方向感）。
- `fontSize` 到边界时光标变 `not-allowed`，并在状态行显示「已达字号上限 400」。
- 拖动中**禁止**入撤销栈；只在松手入栈一次。

**与相机的隔离**：所有手柄角度/距离都在 **UV 空间**计算（先 `screenToSdfUv` 再算），避免相机 zoom 影响手感（R5 缓解）。

## 6. 画布内文字编辑（G3）

### 6.1 方案（【待确认】Q3，默认 `<input>`）

```
双击命中 → 覆盖层出现 <input>，位置/宽度/字号近似该层字形盒
         → 值 = layer.content，全选，聚焦
         → 输入走「草稿 → Enter/失焦 commit」（复用第 3 章状态机）
         → Esc 取消（恢复 layer.content）并退出
```

**为什么 `<input>`**：单行、IME 兼容性最好（`composition` 事件稳定）、不引入 `contenteditable` 的富文本副作用。多行随 P3 的 wrap 一起做。

### 6.2 覆盖层样式

- 半透明底（`rgba(255,255,255,.92)`）+ 主题色边框，避免与文字重叠看不清。
- 字号按**屏幕像素**计算：`layer.fontSize × (屏幕缩放)`，clamp 12..48 px，保证可读。
- 输入框宽度 = 字形 AABB 宽度（最小 160px）。

### 6.3 IME 兼容（R3 兜底）

| 事件 | 处理 |
| --- | --- |
| `compositionstart` | `composing=true`；**不**读 DOM 值 |
| `compositionupdate` | 忽略 |
| `compositionend` | `composing=false`；读 `e.data` 合并到草稿；不自动提交 |
| `keydown Enter` | 若 `composing` → 吞掉；否则提交流程 |
| `blur` | 若 `composing` → 先等 `compositionend` 再提交（用 setTimeout 0） |

## 7. PPT 级操作集（G5）

| 操作 | 快捷键 | 前置 | 备注 |
| --- | --- | --- | --- |
| 选中 | 单击 | 文本模式 | — |
| 编辑 | 双击 | 选中 | — |
| 移动 | 拖框内 | 选中 | 预览偏移 |
| 旋转 | 拖旋转手柄 | 选中 | 0.5° 量化 |
| 缩放 | 拖角手柄 | 选中 | 1px 量化 |
| 删除 | `Delete` / `Backspace` | 选中且不在编辑态 | 需二次确认？**不需要**（有撤销） |
| 复制一层 | `Ctrl+D` | 选中 | 新 id、`z+1`、内容相同 |
| 上移/下移层 | `Ctrl+]` / `Ctrl+[` | 选中 | 重排 `z` |
| 居中 | 按钮「居中」 | 选中 | `anchor={mode:'center'}` |
| 复位变换 | 按钮「复位」 | 选中 | `rotation=0`、`anchor=center`、`arcRadius=0.33` |
| 取消选中 | `Esc` | — | 退出编辑态优先 |

**约束**：编辑态下（覆盖层聚焦）所有画布快捷键失效，避免 `Delete` 删层。

## 8. 验收

| 编号 | 判据 |
| --- | --- |
| U-01 | 输入 10 字未按 Enter，画布像素不变（截图 diff = 0） |
| U-02 | 按 Enter 后 ≤ 150ms 可见；toast 与状态行同时出现 |
| U-03 | 中文输入法输入 5 字，`bake` 计数只 +1（组合期 0 次） |
| U-04 | 20 次随机点击字形，命中 ≥ 19 次；点空白清空选中 |
| U-05 | 旋转手柄拖 30°，读数 30±1°，JSON 中 `rotation` 同步 |
| U-06 | 缩放手柄拖到上限，`fontSize=400` 且提示「已达上限」 |
| U-07 | 双击进入编辑，Esc 退出且内容回滚 |
| U-08 | `Ctrl+Z` 撤销移动/旋转/缩放/内容各一次，均生效 |
| U-09 | 相机 zoom 2× 后旋转手柄，角度误差 ≤ 2° |
