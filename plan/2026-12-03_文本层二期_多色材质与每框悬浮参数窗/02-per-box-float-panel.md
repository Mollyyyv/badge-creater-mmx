# 分册 02：每框独立的悬浮参数窗

- 归属阶段：P2
- Owner：**I**（交互）+ **Q**（验收）
- 上游契约：[`00-master.md`](./00-master.md) §3.2（参数白名单）、§3.5（写入口）
- 状态：待评审

---

## 1. 本分册要解决的问题

| 需求 | 现状 | 期望 |
| --- | --- | --- |
| 每个文本框绑定一个参数悬浮框 | 所有框共用侧栏 `文本框属性` 一份 DOM | 选中哪个框，画布上就出现属于**那个框**的浮窗 |
| 点选文本框时显示 | 侧栏面板常驻，与选中状态弱关联 | 选中即显示、失选即隐藏、换框即跟随 |

---

## 2. 根因（带位置）

| 编号 | 事实 | 位置 |
| --- | --- | --- |
| F1 | 文本属性面板是**唯一**一份，所有框共用 | `index.html:1183` `<details class="sec" data-panel="text">` |
| F2 | 参数滑块 DOM 也只有一份 | `index.html:1308` `<div id="text-param-sliders">` |
| F3 | 全量刷新函数不区分"哪个框的窗" | `js/ui.js:497 updateTextPanel()` |
| F4 | 画布容器与既有绝对定位覆盖层 | `index.html:1496 #canvas-wrap`、`:1506 #sel-overlay` |
| F5 | 框 0..1 坐标 → 容器像素的既有换算 | `js/selection-overlay.js:29 metrics()`、`:47 applyEl()` |
| F6 | 选中唯一入口（3 个） | `js/main.js:2176 selectBox`、`:2197 selectBoxes`、`:2192 clearBoxSelection` |

---

## 3. 设计

### 3.1 结构

```html
<div class="canvas-wrap" id="canvas-wrap">
  <div class="float-layer" id="text-float-layer"><!-- pointer-events:none -->
    <div class="text-float-panel" id="text-float-panel" hidden><!-- pointer-events:auto -->
      <div class="tfp-head">
        <span class="tfp-title">文本框参数</span>
        <button class="tfp-close" id="tfp-close" type="button" aria-label="关闭">×</button>
      </div>
      <div class="tfp-body">
        <div class="ctrl-row">
          <span class="lbl">材质（渐变）</span>
          <select id="tfp-material" style="flex:1"></select>
        </div>
        <div id="tfp-sliders"></div>
      </div>
    </div>
  </div>
  <div class="sel-overlay" id="sel-overlay"></div>
</div>
```

**层级顺序**：`float-layer` 在 `sel-overlay` **之前** → 选区框绘制在上层，保证框的选中边线不被浮窗盖住。

### 3.2 定位算法（复用既有度量，不新增坐标函数）

```
m = NS.renderer.getViewMetrics()        // { left, top, D }，D = 画布边长(px)
boxLeft   = m.left + r.x * m.D
boxTop    = m.top  + r.y * m.D
boxRight  = m.left + (r.x + r.w) * m.D
boxBottom = m.top  + (r.y + r.h) * m.D
boxCx     = (boxLeft + boxRight) / 2
boxCy     = (boxTop + boxBottom) / 2
```

**4 个候选位**（优先级从上到下，取第一个满足"不压框中心 + 完全在容器内"的）：

| 优先级 | 位置 | left | top |
| --- | --- | --- | --- |
| 1 | 右侧 | `boxRight + 12` | `boxCy - H/2` |
| 2 | 左侧 | `boxLeft - W - 12` | `boxCy - H/2` |
| 3 | 下方 | `boxCx - W/2` | `boxBottom + 12` |
| 4 | 上方 | `boxCx - W/2` | `boxTop - H - 12` |

**判定**：
- `W = 240`（CSS 固定），`H = panel.offsetHeight`（挂载后量一次，之后缓存）。
- "不压框中心"：`!(left <= boxCx <= left+W && top <= boxCy <= top+H)`。
- "完全在容器内"：`left >= 8 && top >= 8 && left+W <= wrap.clientWidth-8 && top+H <= wrap.clientHeight-8`。

**兜底**：4 个都不可行时，取右侧并把 left/top 夹进容器（允许部分覆盖框）；若连夹取后宽度都不够（容器 < 264px），把 W 降到 `max(160, wrap.clientWidth - 24)`。

### 3.3 显示 / 隐藏 / 跟随

| 事件 | 动作 |
| --- | --- |
| `selectBox` / `selectBoxes` 后 | `sync(state)`：若恰好选中 1 个框 → 定位并显示；否则隐藏（多选不显示浮窗，见 §3.5） |
| `clearBoxSelection` 后 | `hide()` |
| 相机缩放/平移（`tick`） | 节流 60ms 后重新定位（只改 `left/top`，不重建 DOM） |
| 框被拖动 | 同上（框 rect 变化已在 sync 内读） |
| 切换文本层 | `sync()` 重新解析 boxId，旧框不存在 → `hide()` |
| 点浮窗关闭按钮 | `hide()` 并设 `suppressedForBoxId = boxId`，该框再次被**重新选中**时恢复 |

### 3.4 数据绑定

- `sync(state)` 每次从 `state.textLayers` 重新读取当前框（**不自缓存**，避免 R4 双源不一致）。
- 回显：材质下拉 `value = box.matId || ''`；滑块 `value = box[key] ?? 默认值`。
- 改值：材质 → `handlers.onTextMaterialId(id)`；滑块 → `handlers.onSetTextParam(layerId, key, val)`。
- 改完后：`sync(state)` 一次刷新自身 + `NS.ui.updateTextPanel()` 刷新侧栏（保持两处一致）。

### 3.5 多选时的行为（必须写死）

| 选中数 | 浮窗 |
| --- | --- |
| 0 | 隐藏 |
| 1 | 显示该框 |
| ≥2 | **隐藏**（多框参数可能不同，逐框窗会互相矛盾） |

> 理由：多选时侧栏面板本身就处于"批量/混合值"状态，浮窗强行显示会误导用户以为改的是单框。

---

## 4. 样式契约

| 属性 | 值 | 理由 |
| --- | --- | --- |
| 宽 | `240px`（窄容器时自适应下限 160px） | 容纳一个下拉 + 5 行滑块，不遮画布太多 |
| 圆角 | `10px` | 与现有 `.stage-tools` 一致 |
| 背景 | `rgba(20,22,26,.92)` | 半透明，能看见被遮住的画布内容 |
| 边框 | `1px solid rgba(255,255,255,.14)` | 在深浅画布上都可辨 |
| 阴影 | `0 8px 24px rgba(0,0,0,.38)` | 与画布内容区分层次 |
| z-index | 浮层 60，选区层 50 | 保证浮窗在画布内容之上、选区框之下 |
| 过渡 | `transform .12s ease-out`（仅出现时） | 移动时不动画，避免拖动框时抖动 |

---

## 5. 改动清单

| 文件 | 改动 | 必须 |
| --- | --- | --- |
| `js/text-float-panel.js` | **新增**：`sync/hide/isOpen`、定位、绑定 | ✅ |
| `index.html` | 新增 `#text-float-layer` / `#text-float-panel` DOM + 样式 + `<script>` 引入 | ✅ |
| `js/main.js` | 3 处选中入口末尾调 `sync`；`tick` 中节流重定位 | ✅ |
| `js/ui.js` | 材质下拉选项生成复用给浮窗（抽 `fillMaterialOptions(select)`） | ✅ |
| `test-text-float-panel.cjs` | **新增**：纯几何 + 唯一性断言 | ✅ |

---

## 6. 验收

| 编号 | 判据 | 量法 |
| --- | --- | --- |
| B1 | 选中框 A：可见浮窗数 == 1，且 `panel.dataset.boxId === A` | `test-text-float-panel.cjs` |
| B2 | 改选 B：可见浮窗数仍 == 1，`dataset.boxId === B`，且 left/top 有变化 | 同上 |
| B3 | 清空选择：可见浮窗数 == 0 | 同上 |
| B4 | 多选 2 个：可见浮窗数 == 0 | 同上 |
| B5 | 框中心点不在浮窗矩形内（4 候选任一可行时） | 纯几何函数 `pickPlacement()` 单测 |
| B6 | 浮窗矩形完全落在容器内（容器 ≥ 264×400 时） | 同上 |
| B7 | 浮窗里改字号后，`state` 中该框 `fontSize` 改变且**只改该框** | 假 state 驱动 |
| B8 | 拖动框 20 次后 DOM 节点数仍为 1 | 同上（复用单节点） |

---

## 7. 风险（本分册专属）

| 编号 | 风险 | 概率 | 影响 | 缓解 | 兜底 |
| --- | --- | --- | --- | --- | --- |
| R2-1 | 拖动框时浮窗逐帧重排导致掉帧 | 中 | 中 | 只改 `left/top`（不重建 DOM）+ 60ms 节流 | 拖动期间隐藏浮窗，松手再现 |
| R2-2 | 容器尺寸为 0（布局未完成时 sync） | 中 | 低 | `clientWidth/H === 0` 直接 return，等 tick 下次 | 忽略 |
| R2-3 | 浮窗与侧栏回显不一致 | 中 | 高 | 两侧都不缓存，改完同刷 | 侧栏设为只读 |
| R2-4 | 关闭后用户不知如何再打开 | 低 | 低 | 重新点选该框即恢复 | — |

---

## 8. 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-03 | 初版：复用 `getViewMetrics` 定位、4 候选位、多选隐藏、单节点复用 |
