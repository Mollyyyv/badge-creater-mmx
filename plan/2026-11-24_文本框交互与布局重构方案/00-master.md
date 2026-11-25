# 文本框交互与布局重构方案（PPT 行为基线）

> 版本：v0.1（2026-11-24，草案，待评审）
> 目标：按 PowerPoint 的操作习惯重做文本框的选中、旋转、缩放、布局与可视化调节
> 范围：只做设计与实施计划，**本文件不改任何应用代码**
> 现状代码：`C:\Users\mumuxi\Desktop\徽章生成器-伪3D`

## 0. 一页结论

现状的四个问题不是四个独立 bug，而是同一组模型缺口的四个表现：

1. **旋转不可用**：旋转手势用「指针绝对角度」直接覆盖 `rotation`，没有记录按下时的起始角，抓住手柄就会跳角；手柄小、无中心标记、无手感。
2. **选中框错位**：选中框画的是 `box.rect`（排版矩形），不是文字实际包围盒；`layoutInRect` 又会为了塞进矩形静默缩小字号，所以调大字号后文字和框都不跟随。
3. **未选中文字变浅**：进入文本层时 `rebuildAtlas` 开启 ghost，非当前文本层统一乘 0.35 alpha，看起来像“未选中就没有材质”。
4. **布局模型与需求不匹配**：模型里有 10 种布局、UI 只暴露 5 种，弧形用 `warpGlyphs` 近似，缺少「朝内/朝外」两种径向朝向、缺少整圈环字、缺少斜排、缺少字体倾斜与走势倾斜、缺少可视化弧度控制。

本方案把文本框重构为 **「内容包围盒 + 5 种布局 + 布局手柄」** 的 PPT 模型：

- 旋转：按下时记录起始角，按增量旋转；中心轴 + Shift 15° 吸附 + 角度读数 + 中心十字。
- 选中框：默认**框随文字**（fit=text），手动缩放后切到 fit=fixed；两模式可切换。
- 文字显示：删除文本层 ghost，所有未隐藏图层始终满透明度渲染；只有当前图层参与命中。
- 布局：`直排 / 上弧线 / 下弧线 / 整圈环字 / 斜排` 五种；弧形与环字支持朝内/朝外；直排/斜排支持走势角与字体倾斜；弧形/环字提供虚线参考线与可拖拽控制点。

实施分四阶段：P0 手感止血 2 人日 → P1 布局模型与引擎 4 人日 → P2 可视化手柄与选中框 4 人日 → P3 测试/性能/收口 2 人日。

## 1. 现状与根因

### 1.1 旋转不实用

| 事实 | 位置 | 后果 |
| --- | --- | --- |
| 旋转手势直接算指针相对框中心的绝对角度，并覆盖 `rotation` | `js/selection-overlay.js:357-362` | 抓到手柄的瞬间文字跳到指针方向，无法“从当前角度继续转” |
| 手势开始时没有记录按下角与起始旋转 | `js/selection-overlay.js:321-337` | 无法做增量旋转，也无法做 Shift 外的手感补偿 |
| 手柄 14px、无中心轴标记、无角度提示 | `js/selection-overlay.js:244-257`；`css/style.css:208-224` | 小框/大框都难抓；用户不知道绕哪里转 |
| 角手柄默认保持宽高比，边手柄才单向 | `js/selection-overlay.js:363-375` | 与 PPT 相反：PPT 默认自由缩放，Shift 才等比例 |

**结论**：旋转算法要先改为「起始角 + 增量」，再谈手柄外观；否则改多大都不好用。

### 1.2 选中框不跟随文字

| 事实 | 位置 | 后果 |
| --- | --- | --- |
| 选中框完全按 `box.rect` 定位 | `js/selection-overlay.js:40-55` | 框是“排版矩形”，不是文字包围盒 |
| 排版在固定 `rect.w/rect.h` 内换行，溢出时静默缩字号 | `js/text-layout.js:215-382`（缩字循环 `322-334`） | 调大字号可能被 autoShrink 吃掉，文字没变大、框也没变 |
| `setTextParam(fontSize)` 只重烘，不更新 rect | `js/main.js:817` 附近 | 字号与框彻底脱钩 |
| 弧形/环字用 `rect` 或 legacy `arcRadius` 反推几何 | `js/text-bake.js:282-317` | 框、弧、字三者不在同一坐标系 |

**结论**：需要新增 `fit` 模式与「内容包围盒」计算；否则只能靠手动拖框去“追”文字。

### 1.3 未选中文字变浅

| 事实 | 位置 | 后果 |
| --- | --- | --- |
| 文本层模式下 `rebuildAtlas` 传 `ghost: true` | `js/main.js:387-397`（`:392`） | 非当前文本层全部压暗 |
| 合成时非活动层 `sa0 *= 0.35` | `js/text-bake.js:539-540` | 看起来像“只有点选后才显示材质” |
| 命中只取当前层 | `js/selection-overlay.js:19-22` | 交互隔离本身已正确，问题只是视觉压暗 |

**结论**：删除文本层 ghost；交互隔离保留。这样“没隐藏就清晰、只有当前层可操作”。

### 1.4 布局模型

| 事实 | 位置 | 后果 |
| --- | --- | --- |
| 模型有 10 种：`straight/arc/bezier/archUp/archDown/wave/trapezoid/trapezoidInv/chevronL/chevronR` | `js/text-layers.js:19-20` | 与需求“只保留 5 种”冲突 |
| UI 只有 5 个选项：直排/弧排/贝塞尔/上弯/下弯 | `index.html:961-969` | 贝塞尔/弧排不是需求要的整圈/斜排 |
| 上弯/下弯用 `warpGlyphs` 把直排字形沿弧平移 | `js/text-warp.js:12-36` | 只有“跟随曲线”，没有径向朝向切换 |
| 弧排用 `layoutOnPath` 的 `faceCenter/faceOut/tangent` | `js/text-layout.js:184-203` | 有朝内/朝外概念，但上弯/下弯没接 |
| 整圈只能靠 `arc` 起止角 0..360 拼 | `js/text-bake.js:296-300` | 没有独立的整圈起点/方向/半径控制 |
| 无斜排、无字体倾斜、无走势角 | 全仓库 | 需求 4 的直排/斜排能力缺失 |
| 弧形只有 `text-warp-strength` 一个滑杆 | `index.html:970-973` | 没有画布上的弧度控制点 |

## 2. 目标与非目标

### 2.1 目标

| # | 目标 | 用户可见结果 |
| --- | --- | --- |
| G1 | 旋转手感与 PPT 一致 | 抓住手柄从当前角度继续转，不跳角；中心十字；Shift 15° 吸附；角度读数 |
| G2 | 选中框跟随文字 | 调字号/改内容/换布局后，框自动包住文字；手动缩放才固定框 |
| G3 | 未选中文字正常渲染 | 只要图层未隐藏，所有文字都是正常材质与透明度 |
| G4 | 只操作当前层 | 点其它文本层的文字不会选中；当前层可正常点选/拖拽 |
| G5 | 五种布局 | 直排、上弧线、下弧线、整圈环字、斜排 |
| G6 | 弧形/环字两种朝向 | 朝圆心 / 朝圆心反向；参数与画布表现一致 |
| G7 | 可视化弧度 | 选中后出现虚线弧/圆与可拖控制点，拖动直接改弧度/半径/起点 |
| G8 | 直排/斜排角度 | 字体倾斜角 + 整体走势角，参数与画布手柄双向同步 |

### 2.2 非目标

- **不做** 3D 文字、透视变形、自由曲线路径编辑。
- **不做** 富文本（同一框多字号/多颜色段落）。
- **不做** 文本框内多列排版。
- **不做** 弧形/环字的多行排版（首版单行；多行见 Q6）。
- **不做** 跨图层批量选择文本框（多选只在当前层内）。
- **不做** 手势触屏专用适配（保留 pointer events，触屏后续）。

## 3. PPT 行为基线

| 操作 | PPT 行为 | 本方案落地 |
| --- | --- | --- |
| 单击 | 选中，出现 8 个缩放手柄 + 1 个旋转手柄 | 保留；选中框改为内容包围盒 |
| 拖拽框内 | 移动 | 保留；Shift 锁水平/垂直 |
| 拖拽旋转手柄 | 绕框中心旋转；Shift 15° 吸附；实时角度 | 改为增量旋转；中心十字；角度 tooltip |
| 拖拽角手柄 | 默认自由缩放；Shift 保持比例 | 反转当前默认；Alt 从中心缩放（可选） |
| 拖拽边手柄 | 单轴缩放 | 保留 |
| 双击 | 进入文字编辑 | 保留（当前聚焦内容框） |
| Esc | 退出编辑/取消手势 | 保留 |
| 框随文字 | “根据文字调整形状大小” | 新增 `fit:'text'` 默认；手动缩放切 `fixed` |
| 未选中对象 | 正常显示，只是没有手柄 | 删除文本层 ghost |
| 多选 | 组框、组旋转 | 当前层内多选；组旋转绕组包围盒中心 |

## 4. 数据契约 v4

### 4.1 布局类型

```ts
type LayoutKind = 'straight' | 'archUp' | 'archDown' | 'ring' | 'diagonal';
type Orientation = 'in' | 'out';      // 朝圆心 / 朝圆心反向
type FitMode = 'text' | 'fixed';      // 框随文字 / 固定框
```

### 4.2 `LayoutSpec`

```ts
interface LayoutSpec {
  kind: LayoutKind;

  /* 弧形 / 环字 */
  orientation: Orientation;   // 默认 'out'（上弧正向可读）
  curvature: number;          // 0..100；0=直线，100=半圆（archUp/archDown）
  radius: number;             // 0.05..0.49（UV）；ring 专用，默认 0.35
  startAngle: number;         // -180..180；ring 起点，0=正上方
  direction: 'cw' | 'ccw';    // ring 文字方向，默认 cw
  spread: 'full' | 'natural'; // ring：整圈铺满 / 按字距自然排，默认 full

  /* 直排 / 斜排 */
  flowAngle: number;          // -60..60°；整体走势角，默认 straight=0 / diagonal=30
  glyphSkew: number;          // -45..45°；字体倾斜（剪切），默认 0

  /* 排版 */
  lineHeight: number;         // 0.8..2.4
  letterSpacing: number;      // px@2048
}
```

### 4.3 框与内容包围盒

```ts
interface TextBoxV4 {
  rect: { x: number; y: number; w: number; h: number }; // 画布 UV
  fit: FitMode;              // 默认 'text'
  rotation: number;
  // ...content/font/material 等同 v3
  layout: LayoutSpec;
  contentBounds?: { x: number; y: number; w: number; h: number }; // 派生，不持久化
}
```

**语义（【决策】）**
- `fit='text'`：布局几何由字号/内容/布局参数决定；每次重烘后计算 `contentBounds`，把 `rect` 更新为包围盒（外扩 4px@2048）。**不换行**，宽度取最长行。
- `fit='fixed'`：`rect` 是用户框；文字在框内换行/缩字；`contentBounds` 只用于调试与虚框。
- 手动拖任意缩放手柄 → 自动切 `fit='fixed'`；侧栏/右键提供「适配文字」按钮切回 `text`。
- 弧形/环字在 `fit='text'` 下：几何由字号 + `curvature`/`radius` 决定，`rect` 是结果包围盒；避免“改 rect 又改布局”的循环。
- 旋转不改变 rect，只改 `rotation`；选中框随 rotation 旋转。

### 4.4 约束

| 字段 | 约束 | 越界处理 |
| --- | --- | --- |
| `curvature` | 0..100 | clamp |
| `radius` | 0.05..0.49 | clamp；大于框半宽时按框半宽 |
| `startAngle` | -180..180 | 归一化 |
| `flowAngle` | -60..60 | clamp |
| `glyphSkew` | -45..45 | clamp |
| `fit` | text/fixed | 非法回落 text |
| `rect.w/h` | ≥8px@2048 | clamp |

### 4.5 旧数据迁移

| 旧 kind | 新 kind | 规则 |
| --- | --- | --- |
| `straight` | `straight` | flowAngle=0, glyphSkew=0 |
| `archUp` | `archUp` | curvature = 旧 `strength`（0..100）；orientation='out' |
| `archDown` | `archDown` | 同上，orientation='out' |
| `arc`（sweep ≥330） | `ring` | startAngle=旧 startAngle；direction 由起止角判断；orientation 由旧 `faceCenter/faceOut` 映射 |
| `arc`（sweep <330） | `archUp`/`archDown` | 按旧起止角是否跨过 0° 判断；orientation 映射 |
| `bezier` | `straight` | 内容/字号保留；旧 path 存 `legacy.path` |
| `wave/trapezoid*/chevron*` | `straight` | 内容/字号保留；旧 kind 存 `legacy.layoutKind` |

迁移后未知字段原样保留；`deserialize` 不丢数据。

## 5. 五种布局算法

坐标：框局部 UV，x 右、y 下，中心 C=(0.5,0.5)；所有长度最终换 px@2048。

### 5.1 直排 `straight`

- 基线水平；行内按字距排；多行按 `lineHeight` 堆叠。
- 每个字形：`x/y` 来自 `layoutInRect`，`angle=flowAngle`（若 Q2 选“字形随走势转”），`skew=glyphSkew`。
- `flowAngle≠0` 时整块绕 C 旋转 `flowAngle`；`fit='fixed'` 仍按未旋转框换行，再把整块旋转。
- `glyphSkew` 只剪切字形（不改字距/基线），canvas 变换 `x' = x + tan(skew)·y`。

### 5.2 斜排 `diagonal`

两种候选语义（Q2，默认 A）：

- **A（推荐）**：与直排同引擎，`flowAngle` 默认 30°；字形随基线旋转。`diagonal` 是预设，避免用户从直排手动调。
- **B**：字形保持正立，后续行沿 `flowAngle` 水平错位，形成斜切文本块（类似 PPT 的“倾斜”视觉，但不是旋转）。

首版按 A 实现；若选 B，引擎增加 `shearRows`，`glyphSkew` 仍独立。

### 5.3 上弧线 / 下弧线 `archUp` / `archDown`

输入：弦宽 `W`（fit:text 时为整行字宽；fixed 时为 rect.w×2048）、拱高 `h = curvature/100 × W/2`、字号。

```
R = (W²/4 + h²) / (2h)        // h→0 时 R→∞，退化为直排
θ = asin((W/2)/R)
圆心 = 弦中点沿法线偏移 (R-h)
弧长参数 s ∈ [-θ, θ]（上弧；下弧符号相反）
```

- 每个字按累计 advance 映射到 `s`，位置 `C + R·(sin s, ∓cos s)`。
- 朝向：
  - `out`：字形顶部背离圆心，`glyph.angle = s`（上弧顶部 0°，左侧负、右侧正）；
  - `in`：`glyph.angle = s + 180°`（上下颠倒）。
- `curvature=0` 时走直排，避免 R 无穷大。
- 可视化：虚线画弧；顶点（s=0）放控制点，上下拖改 `curvature`；`curvature` 与拖拽点 y 双向映射。

### 5.4 整圈环字 `ring`

- 圆心 C；半径 `R = radius × 2048`（UV 约定下即 `radius` 直接为 UV 半径）。
- `startAngle` 为第一个字中心角（0=正上方）；`direction=cw` 时角增大，ccw 时减小。
- `spread='full'`：所有字中心角在 360° 内等分，首尾留 1 个字的间隙；`natural`：按字距/弧长排，剩余角度留空。
- 每个字：
  - 位置 `C + R·(sin a, -cos a)`；
  - `out`：`angle = a`；`in`：`angle = a + 180°`。
- 可视化：虚线画整圆；两个控制点：
  - 半径点（在 startAngle 方向）：径向拖动改 `radius`；
  - 起点点（在 startAngle 位置）：绕圆拖动改 `startAngle`。
- 单行；换行不生效（Q6）。

### 5.5 朝向定义（避免歧义）

```
out（朝外）: 字的“上”指向远离圆心      in（朝内）: 字的“上”指向圆心
       ↑                                      ↓
    A  B  C                                 C  B  A
   （上弧可读）                            （上弧倒置，内侧可读）
```

侧栏用「朝外 / 朝内」；代码用 `orientation:'out'|'in'`。旧 `faceOut` → `out`，`faceCenter` → `in`。

### 5.6 内容包围盒与自动适配

- 每个字形按字号、`angle`、`skew` 取四个角，旋转后求 min/max；并集 + 4px 内边距。
- `fit='text'`：`rect` 更新为包围盒，中心保持原框中心；连续两次变化 <0.5px 停止（最多 3 次迭代）。
- `fit='fixed'`：不更新 rect；`contentBounds` 仅用于选中框内部的浅色虚框（可选）。
- 弧形/环字：包围盒由几何直接算，不反推布局参数。

## 6. 选中框与手柄

### 6.1 旋转（G1）

```js
// startGesture
gesture.startPointer = angleOf(e.clientX - cx, e.clientY - cy);
gesture.startRotation = cur.rotation || 0;

// onMove (rotate)
let delta = normalize(currentPointer - startPointer);
let a = startRotation + delta;
if (e.shiftKey) a = Math.round(a / 15) * 15;
patch = { rotation: a };
```

- 中心轴：选中时在框中心画 3px 十字；旋转手柄在框上方 28px。
- 角度 tooltip 跟随指针，显示 `12.5°`；松手后保留在读数条。
- 多选：以组包围盒中心为轴，所有框 `rotation += delta`，框中心绕组心旋转。
- 取消：Esc 恢复手势前 rotation（已有 `onCancel` 路径）。

### 6.2 缩放（PPT 语义）

- 角手柄：默认自由缩放；`Shift` 保持宽高比。
- 边手柄：单轴缩放。
- 手动缩放 → `fit='fixed'`。
- 最小 8px@2048；越界 clamp。
- 可选：`Alt` 从中心缩放（默认不做）。

### 6.3 命中与图层隔离（G4）

- 覆盖层只渲染 `activeLayer(st)` 的框（现有 `selection-overlay.js:19-22`）。
- 未选中文字层：正常渲染，不接收指针（没有 hit 元素）。
- 点空白清空当前层选中；切层时清空上一层的 `selectedBoxIds`（`openLayerParams` 已做，重构时保留）。

### 6.4 删除 ghost（G3）

- `rebuildAtlas` 不再传 `ghost:true`；`text-bake.compositeAtlas` 保留 ghost 代码但生产路径不启用（便于将来“聚焦模式”）。
- 当前层仍可通过选中框/手柄识别；不靠压暗其它层。

## 7. 可视化调节

### 7.1 图层

在 `#sel-overlay` 内增加一个 SVG 参考层（`pointer-events:none`）+ HTML 控制点：

- 虚线：`stroke:#C8763F`、`stroke-dasharray:4 3`、1px；选中时才显示。
- 控制点：14px 橙色圆形，白描边；与蓝色缩放手柄区分。
- 控制点只在单选、未锁定时出现。

### 7.2 各布局控制点

| 布局 | 参考线 | 控制点 | 拖动映射 |
| --- | --- | --- | --- |
| 上/下弧 | 圆弧 | 弧顶点 1 个 | 竖向拖动 → 拱高/curvature（0..100） |
| 整圈环字 | 整圆 | 半径点、起点 | 径向拖动 → radius；绕圆拖动 → startAngle |
| 直排/斜排 | 基线 + 倾斜示意 | 走势角点、倾斜点 | 绕框心拖动 → flowAngle；横向拖动 → glyphSkew |
| 直排/斜排（fixed） | 基线 | 同上 | 同上 |

- 拖拽中实时更新 `layout` 并重烘（80ms 防抖）；松手入 1 条历史（复用 `onBoxGestureStart/Update/End` 扩展 `layout` patch）。
- `Shift` 吸附：flowAngle 15°、startAngle 15°；curvature/radius 连续。
- 双击控制点恢复默认（curvature=0 / radius=0.35 / startAngle=0 / flowAngle 默认 / skew=0）。

### 7.3 参数与手柄双向

- 侧栏/右键菜单改参数 → 重烘 → 手柄位置更新（`sync()` 重新计算）。
- 手柄拖动 → `setTextParam` 同源写模型 → 侧栏回填（跳过 activeElement）。
- 避免回环：手势期间只写一次 `layout` 补丁，UI 回填跳过正在拖的输入。

## 8. 渲染与烘焙改动

### 8.1 字形元数据

```ts
interface Glyph {
  ch: string;
  x: number; y: number;      // 框局部 UV
  angle: number;             // 弧度，含 flowAngle/径向朝向
  skew: number;              // 度，字体倾斜
  scaleY: number;
  fontSize: number;          // 归一化字号
  advance: number;
}
```

### 8.2 烘焙变换顺序

```
translate(g.x*bw, g.y*bh)
rotate(g.angle)
transform(1, tan(skew), 0, 1, 0, 0)   // 剪切
fillText(ch, 0, 0)
```

距离场/颜色图流程不变（`bakeBox` → `compositeAtlas` → 两张纹理）。

### 8.3 布局函数拆分

新增 `js/text-layout-v4.js`（纯函数）：

```ts
layoutText(box, measure): {
  glyphs: Glyph[];
  bounds: { x, y, w, h };   // UV
  geometry: { kind, center, radius?, sagitta?, chord? };
  overflowed: boolean;
}
```

- 输入只依赖 `content/fontSize/font/layout/fit(rect 仅 fixed 用)`。
- 输出字形、包围盒与几何；烘焙只消费字形。
- 旧 `layoutInRect/layoutOnPath/warpGlyphs` 保留给迁移与回归测试，生产路径走新函数。

## 9. 文件级改动清单

| 文件 | 改动 | 风险 |
| --- | --- | --- |
| `js/text-layers.js` | `LAYOUT_KINDS` 改为 5；`LayoutSpec` 默认值/夹紧/迁移；`fit` 字段 | 中 |
| `js/text-layout-v4.js`（新增） | 五种布局 + 包围盒 + 几何 | 高 |
| `js/text-bake.js` | `layoutBox` 改调新引擎；glyph skew 变换；不再 ghost | 高 |
| `js/main.js` | `setTextParam` 支持 layout/fit；手势 layout patch；`rebuildAtlas` 去 ghost；`fit` 切换 | 中 |
| `js/selection-overlay.js` | 旋转增量；8 手柄 PPT 缩放；参考线/控制点；命中隔离；角度 tooltip | 高 |
| `index.html` | 布局下拉 5 项；朝向/curvature/radius/start/flow/skew 控件；SVG 参考层 | 中 |
| `js/ui.js` | 控件显隐/回填；「适配文字」按钮；手柄参数同步 | 中 |
| `css/style.css` | 控制点/参考线/中心十字/tooltip；选中框样式 | 低 |
| `test/*` | 新增布局/手势纯函数测试；更新迁移/序列化测试 | 中 |

## 10. 测试矩阵

| 类型 | 覆盖 | 工具 | 通过标准 |
| --- | --- | --- | --- |
| 布局单测 | 5 种布局的位置/角度/包围盒；0/100 弧度；朝向翻转 | 新增 `test-text-layout-v4.cjs` | 每 kind ≥6 断言；包围盒误差 ≤0.5px@2048 |
| 环字单测 | 360° 分布、cw/ccw、in/out、起点 | 同上 | 首尾角度差 360±0.01；朝内 angle 差 180±0.01 |
| 斜排单测 | flowAngle/glyphSkew 组合 | 同上 | 变换矩阵与解析值误差 ≤1e-6 |
| 迁移单测 | 旧 10 kind → 新 5 kind | `test-text-schema-v3.cjs` 扩展 | 旧 JSON 不报错、内容/字号保留 |
| 旋转单测 | 起始角+增量、15° 吸附、无跳角 | 新增 `test-text-gesture.cjs` | 抓任意点首帧角度变化 ≤0.5° |
| 手势映射 | 弧顶/半径/起点/走势/倾斜拖拽 → 参数 | 同上 | 单调、clamp、双向一致 |
| 烘焙回归 | 字形坐标/距离场/颜色图 | `test-text-bake-v3.cjs` | 现有 35 项 + 新增 ≥6 项 |
| 手动 | 选中/旋转/缩放/布局/手柄/未选中显示 | 浏览器演示脚本 | G1–G8 全绿 |

## 11. 性能预算

| 场景 | P50 | P95 | 说明 |
| --- | --- | --- | --- |
| 单框重排+重烘（5 种布局） | ≤6ms | ≤12ms | 含 EDT；与现方案同量级 |
| 拖拽控制点重排 | ≤16ms/帧 | ≤24ms/帧 | 80ms 防抖；拖拽中可只重排不重烘（几何层预览） |
| 选中框同步 | ≤2ms | ≤4ms | 包围盒计算 + DOM 变换 |
| 12 框合成 | ≤3ms | ≤6ms | ghost 删除后不变 |

## 12. 风险

| # | 风险 | 触发 | 缓解 | 兜底 |
| --- | --- | --- | --- | --- |
| R1 | 自动适配与固定框语义冲突 | 用户拖框后又改字号 | `fit` 显式；手动缩放切 fixed；按钮可切回 | 保持 fixed，仅提示「适配文字」 |
| R2 | 弧形包围盒与 rect 循环 | 改 rect 又改布局 | fit:text 下几何不依赖 rect | 固定框兜底 |
| R3 | 旋转多选几何错误 | 组心计算错 | 纯函数测试 + 组框中心 | 多选禁用旋转 |
| R4 | 控制点与缩放手柄抢命中 | 位置重叠 | 控制点外移/优先级最高/不同颜色 | 只显示一种布局控制点 |
| R5 | 旧布局迁移丢设计 | 贝塞尔/波浪被拍平 | legacy 保留；迁移提示 | 保留旧 kind 只读渲染 |
| R6 | 环字短文本被拉得很开 | spread=full | 默认 full；可切 natural | natural 按字距 |
| R7 | 字形 skew 影响测距/包围盒 | 剪切后 bbox 变大 | bbox 用剪切后四角 | 剪切角限制 ±45° |
| R8 | 大量文本框重排卡顿 | 12 框同时改布局 | 只重排当前框；缓存 | 拖拽期几何层预览 |

## 13. 分阶段实施

| 阶段 | 内容 | 人日 | 退出标准 |
| --- | --- | --- | --- |
| P0 手感止血 | 旋转增量 + 中心十字 + 角度 tooltip；删除 ghost；PPT 缩放默认；命中隔离复核 | 2 | G1、G3、G4；旋转首帧不跳角 |
| P1 布局模型 | v4 契约/迁移；5 种布局引擎；侧栏 5 项与条件参数；预设更新 | 4 | G5、G6；单测全过 |
| P2 可视手柄 | 内容包围盒/fit；虚线参考线；弧顶/半径/起点/走势/倾斜控制点；手柄↔参数同步 | 4 | G2、G7、G8；手动演示通过 |
| P3 收口 | 性能、迁移回归、演示脚本、文档 | 2 | 全量测试 + 10 分钟演示 |

**依赖**：P0 独立；P1 依赖 P0 的 rotation 模型；P2 依赖 P1 的 LayoutSpec；P3 最后。

## 14. 验收（可测）

| 编号 | 判据 |
| --- | --- |
| A-01 | 抓住旋转手柄任意位置，首帧角度变化 ≤0.5°；拖 30° 读数 30±0.5° |
| A-02 | 旋转 30° 后 `glyphSig` 不变；框与文字一起转，不重排 |
| A-03 | 字号 64→120，fit=text 时框在 2 帧内包住文字；fit=fixed 时框不变 |
| A-04 | 手动拖角手柄：默认自由缩放；Shift 等比例 |
| A-05 | 进入文本层：非当前层文字 alpha=255，不压暗 |
| A-06 | 点非当前层文字不选中；当前层可选中/拖拽 |
| A-07 | 布局下拉只有 5 项；选每项渲染符合定义 |
| A-08 | 上弧「朝外/朝内」切换，所有字形 angle 相差 180° |
| A-09 | 拖弧顶点：curvature 0→100 单调；虚线弧跟随 |
| A-10 | 环字：cw/ccw、起点、半径手柄生效；首尾角度覆盖 360° |
| A-11 | 直排/斜排：flowAngle/glyphSkew 滑块与手柄双向一致 |
| A-12 | 双击手柄恢复默认；Esc 取消手势 |

## 15. 待确认（请拍板）

| # | 问题 | 默认建议 | 影响 |
| --- | --- | --- | --- |
| Q1 | 字号变化后默认「框随文字」还是「固定框」？手动缩放后是否切固定？ | **框随文字（fit=text）**；手动缩放切 fixed；提供「适配文字」按钮 | 决定 #2 的实现 |
| Q2 | 「斜排」是字形随基线旋转，还是字形正立、逐行错位？ | **字形随基线旋转**（与直排同引擎，默认 30°） | 决定引擎与手柄 |
| Q3 | 弧形弧度用「拱高/curvature」还是「半径」控制？ | **拱高（0..100）**；环字用半径 | 决定手柄映射 |
| Q4 | 整圈环字是否需要顺时针/逆时针 + 朝内/朝外 4 种组合？短文本是否铺满整圈？ | **四组合都支持**；默认 `cw + out + full` | 决定参数与算法 |
| Q5 | 旧布局（贝塞尔/波浪/梯形/箭头）删除还是保留？ | **删除 UI，迁移为直排**；旧字段存 legacy | 决定迁移范围 |
| Q6 | 弧形/环字是否支持多行？ | **首版单行**；多行留后续 | 决定引擎复杂度 |
| Q7 | 旋转吸附：只有 Shift 15°，还要 Alt 1° 细调吗？ | **Shift 15°**；不做 Alt | 决定手感 |
| Q8 | 字体倾斜/走势角范围？ | **±45° / ±60°** | 决定控件范围 |

> 以上 8 项确认前不进入编码；确认后按 P0→P1→P2→P3 执行。
