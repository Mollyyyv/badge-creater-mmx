# 03 · 选框与变换交互（PPT 式覆盖层）

> 定位：承接总册 §5.3 与评审稿需求 C（C1–C4）；所有选框/手柄/参考线用 DOM 画，**不进 WebGL、不进导出**。
> 与总册关系：`selectedBoxIds` 存于 `state.ui`；所有写操作走 `applyTextOp`。

## 0. 结论先行

1. 覆盖层是 `.canvas-wrap` 内的一个 `position:absolute; inset:0` 容器；容器本身 `pointer-events:none`，只有「框命中块」和「手柄」为 `auto`。
2. 每帧同步只写一个 `transform` 字符串（容器不动，框元素动），由 `renderer.onViewChange` 触发；禁止 `requestAnimationFrame` 轮询读取 DOM。
3. 命中交给浏览器：每框一个透明命中块，旋转/遮挡/点选排序天然正确；框选用矩形与框 AABB 求交。
4. P0 多选只支持移动/删除/复制/批量改样式；组缩放、组旋转 P1（N9），避免组变换矩阵的边界 bug。
5. 双击框 P0 只做「切到 `素材与参数` 页并聚焦内容框」，覆盖层 textarea 为 P1（N10）。
6. 快捷键全部避开浏览器保留键：不用 `Ctrl+1/2/D/F7`，改用 `Alt+1/2/0`、`Ctrl+Alt+D`。

## 1. 现状基线（【事实】）

| 项 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 画布指针 | `pointerdown` 直接进入 `camera` 或 `layer` 拖拽 | `js/renderer.js:172-228` | 没有「框」层级 |
| 图层拖拽 | `dragLayers` 移动整层锚点 | `js/main.js:597-608` | 无法拖单框 |
| 相机 | `computeView` 输出归一化 scale/offset | `js/renderer.js:252-260` | 未暴露 CSS 像素矩阵 |
| 屏幕→UV | `screenToSdfUv` | `js/renderer.js:461-466` | 只到 badge UV，无框逆变换 |
| 画布尺寸 | `displaySize = sdfInfo.res*baseFit*zoom` | `js/renderer.js:262-264` | 可直接用于 DOM |
| 适配 | `fit()` 重算 `viewPos/baseFit` | `js/renderer.js:495-512` | 收起/展开后需重算覆盖层 |

## 2. DOM 与坐标

### 2.1 DOM

```html
<section class="stage">
  <div class="canvas-wrap" id="canvas-wrap">
    <!-- WebGL canvas 由 renderer 插入 -->
    <div class="sel-overlay" id="sel-overlay" aria-hidden="false">
      <!-- 每框一个命中块；选中时块内追加手柄 -->
      <div class="box-hit" data-box-id="b1" style="transform: translate(...) rotate(...)">
        <div class="box-outline"></div>
        <div class="handle h-nw" data-h="nw"></div>
        <div class="handle h-n"  data-h="n"></div>
        <div class="handle h-ne" data-h="ne"></div>
        <div class="handle h-e"  data-h="e"></div>
        <div class="handle h-se" data-h="se"></div>
        <div class="handle h-s"  data-h="s"></div>
        <div class="handle h-sw" data-h="sw"></div>
        <div class="handle h-w"  data-h="w"></div>
        <div class="handle h-rot" data-h="rot" title="旋转（Shift 吸附 15°）"></div>
        <div class="rot-line"></div>
        <div class="box-readout">W×H · 30°</div>
      </div>
      <div class="marquee" hidden></div>
      <div class="guide-v" hidden></div><div class="guide-h" hidden></div>
    </div>
  </div>
</section>
```

### 2.2 坐标公式（唯一口径）

```
D      = renderer.displaySize()                  // 1 个 badge UV 对应的 CSS 像素
left   = viewPos.x - D/2                         // badge UV (0,0) 在 canvas-wrap 内的 CSS 坐标
top    = viewPos.y - D/2
screen = (left + u*D, top + v*D)

框元素：
  width  = rect.w * D
  height = rect.h * D
  left   = (left + rect.x*D)          // 用 translate 写
  top    = (top  + rect.y*D)
  transform-origin: 50% 50%
  transform: translate(px, py) rotate(rotation deg)
```

- `renderer` 新增 `getViewMetrics(): {D, left, top}`（只读、无副作用）。
- 同步时机：`renderer.updateAa()` 已调用 `onViewChange`（`js/renderer.js:625`），把覆盖层 `syncAll()` 挂到该回调；相机缩放/平移、窗口 resize、侧栏收起 `fit()`、框变换、层切换都走同一条。
  - **现状缺口**：相机平移（`js/renderer.js:193-195`）只改 `viewPos`，不触发 `onViewChange`；必须在平移每帧后补调，或在 `tick()` 里检测 `viewPos/zoom` 变化后触发一次，否则平移时选框会漂移。
- **禁止**每帧读 `getBoundingClientRect()`；只在 resize / `transitionend` 读一次。
- DPR：DOM 用 CSS 像素，`D` 已是 CSS 像素，无需乘 DPR。

## 3. 命中与框选

### 3.1 命中块

- 每个可见框一个 `.box-hit`，按 `(layer.z, box.z)` 升序插入 DOM；后插入的在上，浏览器按 DOM 顺序命中，天然符合 z 序。
- `.box-hit { pointer-events:auto; background:transparent; }`；框内任意透明像素也可点中（PPT 行为）。
- 隐藏框不生成命中块；锁定层不生成；整体视图（`layerMode='group'`）生成只读命中块（可选中、无手柄）。
- 命中优先级（从高到低）：手柄 → 框命中块 → 空白画布（框选）→ 相机。

### 3.2 框选

| 项 | 规则 |
| --- | --- |
| 触发 | `editScope='layer'` 且 pointerdown 在空白处（非手柄/非框） |
| 形态 | 半透明蓝框（`#2F6FED` 12% 填充 + 1px 边） |
| 命中 | 框的旋转 AABB 与框选矩形相交即选中（P0 用 AABB，P1 可换 SAT） |
| 追加 | `Shift` 追加/减选 |
| 结束 | pointerup 隐藏；点空白不拖动则清空选区 |
| 与相机 | 按住空格 / 中键 → 交给相机，不启动框选 |

### 3.3 选区渲染

- 单选：1px 虚线 `#2F6FED`（4/3），8 个 8px 白色圆点 + 1px 边，旋转柄在上边中点上方 24px + 1px 引线。
- 多选：每框各一圈 + 外层总包围框（虚线更浅）；手柄只在外层总框上（P1 组变换）；P0 多选不显示缩放手柄，只显示移动/删除。
- 越界（Q7）：框任一角出 `[0,1]` → 选框变 `#E5484D`，右上角显示「越界」角标；仍允许。
- 读数：拖拽时框下方 `W×H · θ°`，2s 后淡出；`aria-live="polite"` 同步文本。

## 4. 手柄与变换

### 4.1 手柄定义

| 手柄 | 位置 | 光标 | 行为 |
| --- | --- | --- | --- |
| `nw/ne/se/sw` | 四角 | `nwse-resize` / `nesw-resize` | 等比缩放（默认锁比例；`Shift` 解锁=自由） |
| `n/s/e/w` | 四边中点 | `n-resize` 等 | 单轴缩放；字号随该轴比例变化 |
| `rot` | 上边中点上方 24px | `crosshair` | 绕中心旋转；`Shift` 吸附 15° |
| 框内 | 任意 | `move` | 拖移；`Shift` 锁水平/垂直 |

### 4.2 变换公式（以拖拽起点快照为准）

拖拽开始记录 `{rect0, rot0, fs0, boxW0, boxH0, pointer0}`，之后每帧用**增量**算，避免误差累积。

| 操作 | 公式 | 约束 |
| --- | --- | --- |
| 移动 | `dx=(px-px0)/D; dy=(py-py0)/D; rect.x=rect0.x+dx; rect.y=rect0.y+dy` | `Shift`：只取 \|dx\|、\|dy\| 较大者；边界 clamp -1..2 |
| 角缩放 | 对角为锚 `A`；`k = 投影(pointer-A, 对角方向)/投影(pointer0-A, 对角方向)`；`w=w0*k, h=h0*k`（锁比例） | 最小 8px@2048；负向钳到最小；`Shift` 时分别算 w/h |
| 边缩放（e/w） | 对边为锚；`w=w0 + (px-px0)/D * 方向`；`h` 不变 | 最小 8px；字号 `fs=fs0*(w/w0)` |
| 边缩放（n/s） | 对边为锚；`h` 变化；`w` 不变 | 字号 `fs=fs0*(h/h0)` |
| 中心缩放 | `Alt` + 任意手柄：以 `rect` 中心为锚，w/h 双向增 | 最小 8px |
| 旋转 | `θ = atan2(px-cx, -(py-cy))`（0°=正上、顺时针）；`rotation=θ` | `Shift` 吸附 15°；归一化 (-180,180] |
| 复制拖拽 | `Alt` + 拖框（非手柄） | 先复制（偏移 8px），再拖副本 |

- **字号联动**：角缩放 `fs=fs0*k`；边缩放按被改轴比例；`scale` 字段只记录本次等比基准，最终以 `rect` 与 `fontSize` 为准。
- **实时预览**：`pointermove` 只改 DOM 与本地草稿，**不写模型、不写历史**；`pointerup` 一次 `applyTextOp({level:'transform'|'shape'})`。
- **吸附**：P0 不做参考线；P1 做画布中心/边界/其他框边（阈值 4 屏幕 px，`Ctrl` 临时禁用）。
- **微调**：方向键 1px@2048（`1/2048` UV），`Shift` 10px；连续按键 500ms 内合并为一步撤销。

### 4.3 提交级别

| 改动 | level | 后果 |
| --- | --- | --- |
| 移动/旋转 | transform | 只重合成 |
| 缩放（rect.w/h + fontSize） | shape | 重烘该框 + 重合成 |
| 复制/删除/改 z | transform | 重合成 |
| 批量改样式 | shape | 重烘每个选中框 |

### 4.3 吸附与参考线（P1）

| 项 | 规则 |
| --- | --- |
| 吸附对象 | 画布中心十字、画布四边与 8% 安全区、其他框的边/中心线、底板中心 |
| 阈值 | 屏幕 4px（按 `D` 折算到 UV：`4/D`） |
| 参考线 | 命中时显示 1px 洋红 `#E6007A` 线 + 端点小三角；离开阈值立即隐藏 |
| 角度吸附 | 0/15/30/45/90（旋转时 `Shift` 固定 15°） |
| 临时禁用 | 按住 `Ctrl`（Windows）/ `⌘`（macOS） |
| 优先级 | 中心 > 边 > 其他框；同距离取先命中者，避免抖动 |
| P0 | 不做；`Ctrl` 禁用在 P1 生效 |

## 5. 多选（P0 范围）

| 能力 | P0 | P1 |
| --- | --- | --- |
| `Shift` 加选/减选 | ✅ | — |
| 框选 | ✅ | — |
| 整体移动 | ✅ | — |
| 批量删除/复制 | ✅ | — |
| 批量改字体/字号/材质/布局/填充 | ✅ | — |
| 组缩放 | ❌（提示「P1」） | ✅ |
| 组旋转 | ❌ | ✅ |
| 对齐/分布 | ❌ | ✅ |

- 多选时属性面板：混合值显示「—」；改一项应用到全部选中框（`batch.patch`）。
- 多选框数上限 24（全局框数），超过提示。

## 6. 双击进入编辑（P0 范围）

| 项 | P0 | P1 |
| --- | --- | --- |
| 双击框 | 切到 `素材与参数` 页 → 展开 `文本框属性` → 聚焦 `#text-content` → 全选 | 覆盖层 textarea 就地编辑 |
| Enter | 提交内容（沿用 `text-commit`） | 同 P0；`Shift+Enter` 换行 |
| Esc | 退出编辑、保持选中 | 同 P0 |
| IME | 组合期不提交（`compositionstart/end`） | 同 P0 |
| 旋转框内编辑 | 不适用（面板输入） | textarea 随框旋转，需处理光标坐标 |

> P0 选择面板输入的理由：覆盖层 textarea 在旋转/缩放框内要同步光标、选区、滚动，且 IME 候选框定位复杂；先把内容编辑跑通，再升级。

### 6.1 浮动操作条（D1）

| 项 | 规则 |
| --- | --- |
| 出现条件 | 有选中框（单选/多选）且未在文字编辑态、未在拖拽中 |
| 位置 | 选区总包围框上方 8px 居中；上方空间 <48px 时翻到下方 8px |
| 宽度 | ≤560px；超出折叠为「更多」；窄窗口（<720px）只留字号/材质/更多 |
| 层级 | `z-index` 高于覆盖层手柄，低于 `stage-tools`；点击条不改变选区 |
| 常驻项 | 字体、字号、材质、布局形状、填充色、更多 |
| 多选 | 显示「批量」徽标；混合值显示「—」；改动应用到全部选中框 |
| 隐藏 | 拖拽/缩放/旋转进行中隐藏（避免遮挡手柄与读数）；`Esc` 先关条再清选区 |

- 所有控件沿用现有 `.ctrl-row/.lbl/.slider` 样式；不引入新配色。
- 数值输入：`Enter`/失焦提交；非法/越界回填边界 + toast；上下键步进（`Shift` ×10）。
- 滑块：`input` 实时预览不写历史；`pointerup/change` 一次提交。

### 6.2 属性分组（D2，`素材与参数` 页「文本框属性」sec）

| 分组 | 字段 |
| --- | --- |
| 文字 | 内容（多行 textarea，200 码点）、水平对齐、垂直对齐、行距、字距 |
| 字体 | 字体、字重、字号（8–400，px@2048） |
| 填充 | 纯色 / 线性渐变（起止色 + 角度） |
| 描边 | 宽度 0–24、颜色 |
| 阴影 | 模糊 0–40、偏移 ±40、颜色、透明度 |
| 材质 | 材质槽 0–6 + 浮雕权重 `heightOffset` |
| 布局 | 形状、强度、波数/斜角（按形状显隐）、跟随曲率、溢出策略 |
| 变换 | X/Y/W/H（px@2048 与 UV 双向显示）、旋转、等比锁、复位 |

- 分组顺序固定；未选中框时整组置灰 + 提示，不隐藏（让用户知道去哪找）。
- 所有控件沿用现有 `.ctrl-row/.lbl/.slider`；不引入新配色。

## 7. 快捷键与可访问性

### 7.1 快捷键（含冲突替代）

| 动作 | 键 | 冲突说明 |
| --- | --- | --- |
| 选择/取消选择 | `Shift`+点击 | — |
| 全选本层框 | `Ctrl+A`（画布聚焦时） | 浏览器全选可 `preventDefault` |
| 删除框 | `Delete` / `Backspace` | — |
| 复制框 | `Ctrl+Alt+D` | `Ctrl+D` 是 Chrome 书签，网页无法可靠拦截 |
| 移动 1px / 10px | 方向键 / `Shift`+方向键 | — |
| 旋转吸附 15° | `Shift`+拖旋转柄 | — |
| 自由/等比切换 | `Shift`+拖角 | — |
| 中心缩放 | `Alt`+拖角/边 | — |
| 复制拖拽 | `Alt`+拖框 | — |
| 撤销/重做 | `Ctrl+Z` / `Ctrl+Y`、`Ctrl+Shift+Z` | 全局统一 |
| 退出层 | `Esc`（无选区） | 有选区先清选区 |
| 切页 | `Alt+1` / `Alt+2` | 不用 `Ctrl+1/2`（浏览器标签页） |
| 收起侧栏 | `Alt+0` | 不用 `F7`（光标浏览） |
| 临时禁用吸附 | `Ctrl`（P1） | — |

### 7.2 可访问性

- `#sel-overlay` 加 `role="group" aria-label="画布选区"`；每个手柄 `role="button" tabindex="-1"`，`aria-label` = 「左上缩放手柄」等。
- 画布 `tabindex="0"`；方向键、Delete、Ctrl+A 在画布聚焦时生效；`aria-live="polite"` 播报「已选中 2 个文本框，位置 x,y，尺寸 w×h」。
- 手柄视觉尺寸 8px、命中区 12px（`::before` 扩大）；触控/手写笔 P2 再放大到 16px。
- 颜色不是唯一信息：越界有文字角标，锁定有图标 + `aria-disabled`。

## 8. 手势状态机

```
idle
 ├─ pointerdown(handle)        → resizing / rotating
 ├─ pointerdown(box)           → maybeDrag（4px 死区）
 ├─ pointerdown(blank)         → marquee
 ├─ pointerdown(space|middle)  → camera（交回 renderer）
 └─ dblclick(box)              → editing（P0 聚焦面板）

maybeDrag --move>4px--> dragging
maybeDrag --up--> 单击选中（Shift 切换）

resizing/rotating/dragging --pointerup--> commit → idle
resizing/rotating/dragging --Esc--> cancel（恢复草稿）→ idle
marquee --pointerup--> 应用选区 → idle
```

- 手势进行中屏蔽第二次 `pointerdown`（`pointerId` 锁定 + `setPointerCapture`）。
- `Esc` 优先级：取消进行中手势 → 关闭浮动条 → 清空选区 → 退出图层；任一步处理即停止。
- 任何未捕获异常：结束手势、恢复草稿、toast，不锁死。
- 覆盖层隐藏条件：无文本层 / 活动层为图案或底板 / 侧栏收起动画中（仅过渡期）。

## 9. 文件级改动

| 文件 | 改动 | 风险 |
| --- | --- | --- |
| 新增 `js/selection-overlay.js` | DOM 渲染、命中、手柄、框选、手势状态机、矩阵同步 | 高：与 renderer 事件顺序 |
| `js/renderer.js:172-228` | `pointerdown` 前先问 `onOverlayPointerDown(e)`；返回 `true` 则不启动 layer/camera | 中：别破坏空格/中键相机 |
| `js/renderer.js:252-264` | 新增 `getViewMetrics()`；`displaySize()` 已有 | 低 |
| `js/renderer.js:625` | `onViewChange` 回调保持；新增 `onResize` 统一通知 | 低 |
| `js/main.js` | `selectedBoxIds` 增删、`applyTextOp`、方向键/快捷键、`delete/copy` | 中 |
| `index.html` | `.canvas-wrap` 内加 `.sel-overlay`；`#canvas-wrap` 不拦截事件 | 低 |
| `css/style.css` | `.sel-overlay/.box-hit/.handle/.marquee/.guide/.box-readout` | 中：z-index 高于 canvas、低于 stage-tools |
| `js/ui.js` | 双击框切页并聚焦；`updateTextboxSec` 读选区 | 低 |
| `test-history.cjs` | 覆盖移动/缩放/旋转的 before/after | — |

## 10. 验收

- [ ] 40 次随机点选非同层元素，误命中 0（S2）。
- [ ] 角缩放 100→200px：字号同比 ±1px@2048；边缩放只改单轴（S4）。
- [ ] 旋转 30° 读数 30±1°；`Shift` 吸附 15°；越界框变红。
- [ ] 快速缩放/窗口 resize/侧栏收起后，选框与框偏差 ≤2px（R3）。
- [ ] 框选 12 框命中数正确；`Shift` 追加/减选正确。
- [ ] `Ctrl+Z` 一次撤销一次拖拽（不是每帧一步）。
- [ ] 键盘全流程可完成：选中 → 移动 → 删除 → 撤销；焦点环可见。

## 变更记录

| 日期 | 版本 | 变更 |
| --- | --- | --- |
| 2026-11-24 | v1.0 | 首版：覆盖层、坐标、命中、手势、多选范围、快捷键冲突、a11y |
