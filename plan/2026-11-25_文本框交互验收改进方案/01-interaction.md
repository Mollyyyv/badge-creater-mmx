# 01 · 交互分册：旋转、缩放、字形伸缩、实时虚线

> 承接总册 §4（#2/#3/#4/#8/#9/#10）与 §5
> 只做设计，不改代码。字段语义以 `00-master.md` §3 为准。

## 1. 现状与根因

### 1.1 旋转困难

| 事实 | 位置 | 后果 |
| --- | --- | --- |
| 旋转手柄 14×14，命中仅 `::before inset:-6px` ≈ 26px | `css/style.css:246-254` | 小框/高 DPI 下难抓 |
| 手势只在 document 上监听，无 pointer capture | `selection-overlay.js:435` | 指针出窗口/触屏易丢 |
| pointerdown 先 `onSelectBox` 触发 `render()` 重建 DOM | `selection-overlay.js:350-362` | 手柄节点被替换，手感断裂 |
| 只有 transform 更新，无 rAF 合并 | `selection-overlay.js:476-486` | 高频 pointermove 抖动 |
| 布局控制点与旋转手柄同层 | `selection-overlay.js:283-297` | 顶部区域可能误抓 |
| 旋转仍用绝对角度推算 | `js/text-gesture.js:37-42` | 增量本身正确，但起点/中心误差会放大 |

### 1.2 缩放不联动字号/不能拉伸

| 事实 | 位置 | 后果 |
| --- | --- | --- |
| 缩放只发 `{rect, fit:'fixed'}` | `selection-overlay.js:490-493` | 字号不变 |
| `resizeRect` 只返回 rect | `text-gesture.js:74-117` | 无字号/拉伸输出 |
| 排版引擎无 `stretchX/Y` | `text-layout-v4.js` 全文 | 只能靠框裁切 |
| 烘焙只 `ctx.scale(1, scaleY)` | `text-bake.js:401` | 无横向拉伸 |
| `box.scale` 字段未被渲染读取 | `text-layers.js:125` | 旧字段误导 |

### 1.3 拖拽无实时虚线

| 事实 | 位置 | 后果 |
| --- | --- | --- |
| 参考线在 `makeHit` 时按当前 box 构建 | `selection-overlay.js:225-280` | 拖动时不更新 |
| layout 手势只改模型 + 重烘 | `main.js:1385-1400` | 覆盖层不知道新几何 |
| 40ms 节流只重烘，不重绘参考线 | `main.js:1400` | 松手才看到结果 |

## 2. 旋转交互（G2）

### 2.1 结构

```
.box-hit
  .rot-center            中心十字（pointer-events:none）
  .rot-line              指示线
  .h-rot                 20px 视觉圆点 + 32px 隐形命中
  .layout-handle ×N      橙色布局点（旋转中隐藏）
```

### 2.2 手势契约

```ts
interface RotateGesture {
  mode: 'rotate';
  pointerId: number;
  center: { x: number; y: number };   // 屏幕 px
  startPointer: number;               // 度，angleOf(pointer-center)
  startRotation: number;
  lastAngle: number;                  // 最近一次 unwrap 后角度
  moved: boolean;
}
```

步骤：

1. `pointerdown`：`e.currentTarget.setPointerCapture(e.pointerId)`；记录中心、起始角、起始 rotation；**不调用 `onSelectBox` 重建 DOM**（若未选中，先选中再重新取 handle）。
2. `pointermove`：`delta = unwrapAngle(current - startPointer)`；`rotation = normalizeDeg(startRotation + delta)`；Shift 时 `snap15(rotation)`；写 `lastAngle`；rAF 合并后只改 `el.style.transform` 与读数。
3. `pointerup/cancel`：释放 capture；`moved` 为 true 才 `commit` 历史；否则视为点击。
4. 旋转中：`document.body.classList.add('rotating')`，隐藏 `.layout-handle`，避免误抓。

`unwrapAngle` 必须处理跨 ±180：

```js
function unwrapDelta(current, previous) {
  let d = current - previous;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return d;
}
```

累计 `lastAngle`，允许连续多圈；存储仍归一化。

### 2.3 命中与视觉

| 项 | 值 |
| --- | --- |
| 视觉圆点 | 20px，蓝底白边，↻ |
| 隐形命中 | 32px（`::before inset:-6px` 或独立 hit 元素） |
| 指针线 | 1px，高 26px |
| 中心十字 | 13px |
| 光标 | `grab` / `grabbing` |
| 角度读数 | 跟随指针/框下方，显示 `123.5°` |
| Shift | 吸附 15° |
| 触屏 | pointer capture + 32px 命中 |

### 2.4 验收

- 从 0° 连续拖到 360°，角度单调、无回跳；首帧 ≤0.5°。
- 指针移出画布/窗口后仍继续旋转，松手正常。
- Shift 时 37°→30°、38°→45°。
- 旋转不触发重烘（`textStats.bake` 不增）。

## 3. 缩放 + 字形伸缩（G3/G4）

### 3.1 模型

新增 `stretchX/stretchY`（默认 1，0.25..4）。`fontSize` 与 stretch 分离：

- `fontSize`：字体的基础字号（走排版引擎）。
- `stretchX/Y`：在排版结果上对字形中心与字形轮廓做横向/纵向拉伸。

### 3.2 手柄规则

设局部位移 `lx/ly`（考虑 `rotation`），`kx=(w+hx*lx)/w`、`ky=(h+hy*ly)/h`。

| 手柄 | 框 | 字号 | stretch | 说明 |
| --- | --- | --- | --- | --- |
| 四角 | `w*=k, h*=k`（默认自由取 kx/ky；`Shift` 时取对角等比 k） | `fontSize*=sqrt(kx*ky)` | `stretchX*=kx/sqrt(kx*ky)`，`stretchY*=ky/sqrt(kx*ky)` | 默认自由缩放；Shift 才等比；缩放后保持 `fit='text'` |
| 说明 | 缩放不再把框固定成裁剪边界；烘焙时内容越界会自动切回 `fit='text'` | | | 保证文字完整显示 |
| 左右边 | `w*=kx` | `fontSize*=sqrt(kx*ky)`，ky=1 | `stretchX*=kx/sqrt(kx*ky)` | 净字形 x = kx |
| 上下边 | `h*=ky` | 同上 | `stretchY*=ky/sqrt(kx*ky)` | 净字形 y = ky |
| 角+Shift | 等比 | 同角 | 不变 | 不拉伸 |

净效果：`净字形X = fontSizeScale * stretchX`，`净字形Y = fontSizeScale * stretchY`；角手柄净= k，边手柄净= kx/ky。这样既能“字号跟随”，又能“字体伸缩”。

### 3.3 排版与烘焙

`layoutText(box, measure)` 在输出前：

```
cx = frame.w/2
g.x = cx + (g.x - cx) * stretchX
g.advance *= stretchX
g.scaleX = stretchX
g.scaleY = stretchY
```

`bakeBox`：

```js
ctx.translate(g.x * sx, g.y * sy);
if (g.angle) ctx.rotate(g.angle);
if (g.skew) ctx.transform(1, 0, Math.tan(skew), 1, 0, 0);
ctx.scale(g.scaleX || 1, g.scaleY || 1);
```

包围盒用拉伸后的四角；`fit='text'` 时 rect 跟随拉伸后的内容（手动缩放也保持 text，不把框变成裁剪边界）。

### 3.4 重置

侧栏新增「重置伸缩」按钮：`stretchX=stretchY=1`，`fontSize` 不动。右键菜单同样一项。

### 3.5 验收

- 角手柄 1.5×：字号 64→96，框 1.5×，字距同比。
- 边手柄横向 1.5×：框宽 1.5×，字形 x 1.5×，字高不变。
- 边手柄纵向 1.5×：字高 1.5×，行距同比。
- 缩放后 `stretch` 在 0.25..4；超出 clamp。
- 缩放不重烘直到松手；历史 1 条。

## 4. 实时虚线预览（G8/G9）

### 4.1 参考线数据

`layoutText` 输出 glyph `line` 分组。参考线：

| 布局 | 路径 |
| --- | --- |
| 直排 | 每行一条折线：首字中心 → 末字中心 |
| 斜排 | 同上，中心已在倾斜基线上 |
| 上弧/下弧 | 通过所有字心的折线（点数=字数，可直接描边） |
| 整圈环字 | 闭合折线（首尾相连） |

**所有路径都经过 glyph 中心**，不再用框百分比或近似圆弧。

### 4.2 拖拽流程

```
pointerdown(layout handle)
  proposal = clone(box.layout)
pointermove (rAF)
  patch -> proposal
  glyphs = layoutText({...box, layout: proposal}, measure)
  drawGuide(glyphs)          // 立即，纯几何
  scheduleBake(60ms)         // 可选，文字本体
pointerup
  commit proposal, bake once, history once
```

- 参考线重绘 ≤12ms；不需要等待 GPU/EDT。
- 拖动时显示“虚线 + 半透明字形”？首版只画虚线，文字保留旧图；松手后更新文字。用户明确要“虚线显示释放后的效果”，虚线是主反馈。
- 控制点位置由 glyph 几何计算，拖动时点跟随。

### 4.3 测量缓存

`selection-overlay` 持有一个 1×1 canvas + `measure(ch, px)` 缓存；字体变化时清空。`layoutText` 单次 ≤0.02ms（20 字实测），可每帧调用。

### 4.4 验收

- 拖弧顶时虚线连续跟随，不闪、不滞后 >1 帧。
- 虚线穿过每个字形中心；弧线/环字同样。
- 松手后字形与虚线一致（中心偏差 ≤1px@2048）。
- 拖动中不出现其他层消失（见 03）。

## 5. 流畅度（G10）

| 措施 | 说明 |
| --- | --- |
| rAF 合并 | pointermove 只记录最新值，每帧最多一次 DOM/几何更新 |
| 预览/落盘分离 | 拖拽只改模型+虚线；文字重烘 60ms 节流或松手一次 |
| 不重建 DOM | 选中/拖动中不 `root.innerHTML=''`；只更新 transform/guide path |
| pointer capture | 指针离开元素仍收到事件 |
| 命中放大 | 旋转 32px；布局点 24px |
| 字体测量缓存 | 避免每帧 `measureText` |
| 历史合并 | 一次拖拽 1 条，`moved` 阈值 |

性能预算：旋转样式更新 P95≤8ms；虚线重绘 P95≤12ms；松手重烘 P95≤14ms（单框 2048+EDT）。

## 6. 测试

| 测试 | 断言 |
| --- | --- |
| `test-text-gesture` 扩展 | unwrap 跨 ±180、360 累计、snap、resize kx/ky、字号/拉伸公式 |
| `test-text-layout-v4` 扩展 | stretch 后中心/包围盒、line 分组 |
| `test-text-bake` 扩展 | `ctx.scale(scaleX,scaleY)` 被调用、位图尺寸 |
| CDP 旋转 | 0→360 连续，首帧 ≤0.5° |
| CDP 缩放 | 角/边字号、stretch、框同步 |
| CDP 虚线 | 拖动中 path 点数/中心变化 |

## 7. 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-25 | 首版：旋转/缩放/伸缩/实时虚线/流畅度 |
