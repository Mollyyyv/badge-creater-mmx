# 03 · 文本拖拽边界（文字截断 → 超界禁止拖拽）

> 文档状态：v0.1 草案（可评审）
> 定位：承接总册 §5 G3 的「拖拽边界」可实现投影
> 范围：只定义「框内容 AABB 钳到画布 0..1」交互层函数与三处接入；**本文件不改任何应用代码**
> 与总册关系：总册 D7 决策的唯一可实现映射

## 0. 结论先行（硬结论）

1. **截断 = 两处画布 0..1 硬裁剪**：烘焙层 `compositeAtlas`（`js/text-bake.js:645-646`）+ 片元层（`index.html:829-831`）。
2. **根因是拖拽边界过松**：文本三条移动路径（框拖拽/微调/层拖拽）全只走 `clampBox`，rect 钳制为 `x/y ∈ [-1,2]`（`js/text-layers.js:511-512`），允许把框/字形拖出画布 → 触发上面两处裁剪。
3. 图案/底板/整体用 `dragLayers` 钳 ±2048px（`js/main.js:2033-2034`），文本缺同级钳制。
4. 修复 = 新增交互层纯函数 `clampToCanvas`（用 `NS.textExtent.boxRect` 求旋转 AABB），在 `updateBoxGesture`/`nudgeSelectedBoxes`/`dragTextLayer` 三处 + 缩放统一接入；**不改死** `clampBox` 的 `-1..2`。

## 1. 现状基线

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 模型层 clamp | `clampBox` rect ∈ [-1,2]，宽高 ≤ 4 | `js/text-layers.js:511-514` | 过松，允许拖出画布 |
| 烘焙裁剪 | 像素越界 continue + AABB 无交集跳过 | `js/text-bake.js:645-646`、`:614` | 出界字没进 atlas |
| 片元裁剪 | badgeUv 0..1 外 discard | `index.html:829-831` | 出界字被切 |
| 框拖拽 | `updateBoxGesture` → clampBox | `js/main.js:1771-1847` | 缺画布钳制 |
| 微调 | `nudgeSelectedBoxes` → clampBox | `js/main.js:1704-1724` | 缺画布钳制 |
| 层拖拽 | `dragTextLayer` → clampBox | `js/main.js:1477-1512` | 缺画布钳制（且文本模式 onOverlayPointerDown 返回 true，近乎死代码） |
| 缩放手势 | `resizeRect` 纯几何 | `js/selection-overlay.js:637-653` | 缩放后框可越界 |

## 2. 数据模型

### 2.1 旋转 AABB（复用既有纯函数）

`NS.textExtent.boxRect(b)`（`js/text-extent.js:22-34`）已实现旋转 AABB：
- 半宽 `hx = (|cos|·w + |sin|·h)/2`，半高 `hy = (|sin|·w + |cos|·h)/2`；
- 中心 `cx = x + w/2`、`cy = y + h/2`；
- 返回 `{ x0, y0, x1, y1 }`。

### 2.2 新增 `clampToCanvas`（交互层纯函数，建议放 `js/text-extent.js`）

```js
/**
 * 把框的旋转 AABB 钳到画布 0..1（±pad）。越界量回写到未旋转 rect 的 x/y。
 * @param {object} rect  { x, y, w, h }
 * @param {number} rotation 度
 * @param {number} pad 容差（默认 0）
 * @returns {{x,y,w,h}|null} 钳制后的 rect（原地改并返回）；框 AABB 大于画布时按「对齐一边」钳制
 */
function clampToCanvas(rect, rotation, pad = 0) {
  const r = boxRect({ rect, rotation });
  if (!r) return rect;
  let dx = 0, dy = 0;
  // x 方向：AABB 越左 → 右移；越右 → 左移；框宽 > 画布时对齐左/上边
  if (r.x1 - r.x0 <= 1 + 2 * pad) {
    if (r.x0 < 0 - pad) dx = (0 - pad) - r.x0;
    else if (r.x1 > 1 + pad) dx = (1 + pad) - r.x1;
  } else {
    dx = (0 - pad) - r.x0;   // 超大框对齐左边
  }
  if (r.y1 - r.y0 <= 1 + 2 * pad) {
    if (r.y0 < 0 - pad) dy = (0 - pad) - r.y0;
    else if (r.y1 > 1 + pad) dy = (1 + pad) - r.y1;
  } else {
    dy = (0 - pad) - r.y0;
  }
  rect.x += dx; rect.y += dy;
  return rect;
}
```

> 注意：`boxRect` 的 AABB 用 `rotation` 的 cos/sin 绝对值，对任意旋转角都正确；`dx/dy` 是平移量（旋转 AABB 随平移同量平移，无需反变换）。

## 3. 关键流程

### 3.1 三处移动路径接入

```
moveBoxes(dx, dy, rect, rotation):
  1. rect.x += dx; rect.y += dy
  2. NS.textLayers.clampBox(box)          # 模型层 clamp（-1..2 不变）
  3. NS.textExtent.clampToCanvas(rect, rotation, pad=0)   # 新增：画布钳制
  4. 回写 box.legacy.anchor（如现有）
  5. syncTextPass() / updatePreviewBox()
```

接入点：

| 路径 | 位置 | 改动 |
| --- | --- | --- |
| 框拖拽（rect / delta patch） | `js/main.js:1823`、`:1835`（`updateBoxGesture`） | `clampBox` 后追加 `clampToCanvas` |
| 键盘微调 | `js/main.js:1714`（`nudgeSelectedBoxes`） | 同上 |
| 层拖拽 | `js/main.js:1497`（`dragTextLayer`） | 同上 |
| 缩放（resizeRect 结果） | `js/selection-overlay.js:637-653` | 缩放结果回写前追加 `clampToCanvas` |

### 3.2 缩放手势

`resizeRect`（`js/text-gesture.js:105-141`）保持纯几何，**不内嵌钳制**；钳制放调用侧（`selection-overlay.js:638` 拿到 `res` 后、写回 `box.rect` 前调 `clampToCanvas`），保持 `text-gesture.js` 可 Node 单测。

## 4. 文件级改动清单

### 现有文件

| 文件 | 改动 | 函数/位置 | 风险 |
| --- | --- | --- | --- |
| `js/text-extent.js` | 新增 `clampToCanvas` + 导出 | `:100` 导出表 | 低（纯函数） |
| `js/main.js` | 三处移动路径接入 | `:1497`/`:1714`/`:1823`/`:1835` | 中（手势链） |
| `js/selection-overlay.js` | 缩放结果接入 | `:637-653` | 中（缩放链） |
| `test-text-extent.cjs` | 增补 `clampToCanvas` 边界断言 | 全文 | 高 |

### 新增文件：无

## 5. 性能与内存预算

- `clampToCanvas` 每帧拖拽调用一次 `boxRect`（O(1) 三角运算），零成本。
- 无新增纹理/采样。

## 6. 迁移与兼容

- **不改** `clampBox` 的 `-1..2`（保留大框 `BOX_MAX_UV=4` 与 `.box-off` 合法排版）。
- 历史快照里已经越界的框：载入时 `clampToCanvas` 一次即可回正，或保留用户手动坐标（见总册 Q3/Q4）。

## 7. 验收与风险

### 验收（可测）

- **A4**：文本框向 4 方向拖到极限，旋转 AABB ∈ [0,1]（±0.005）；画布内可见文字像素 / 逻辑像素 = 100%（抗锯齿 ≤1px 除外）。
- **单元**：`test-text-extent.cjs` 增补「clampToCanvas：越界回写、超大框对齐一边、任意旋转角」断言。

### 风险

| 风险 | 对策 |
| --- | --- |
| 环字/溢出实际字形超出 boxRect AABB | 增强用 `text-layout-v4` 的 `bounds` 做内容级钳制（总册 Q3） |
| 大框无法拖到期望位置 | AABB > 画布时对齐一边，不强制收缩（总册 R3） |
| 拖拽中每帧 clamp 造成轻微抖动 | pad=0、纯平移回写，无浮点累积 |

## 8. 待主控确认：Q3（boxRect vs layout bounds）、Q4（画布外是否允许）

## 附：对接锚点速查表

| 锚点 | 位置 |
| --- | --- |
| `boxRect`（旋转 AABB） | `js/text-extent.js:22-34` |
| `contentExtent` | `js/text-extent.js:42-59` |
| 模型层 clampBox（-1..2） | `js/text-layers.js:502-514` |
| 框拖拽 | `js/main.js:1771-1847`（clampBox 在 `:1787/1803/1823/1835`） |
| 微调 | `js/main.js:1704-1724`（clampBox `:1714`） |
| 层拖拽 | `js/main.js:1477-1512`（clampBox `:1497`） |
| 缩放 | `js/selection-overlay.js:637-653` |
| 图案/底板/整体钳制参照 | `js/main.js:2027-2038` |
| 烘焙裁剪 | `js/text-bake.js:645-646` |
| 片元裁剪 | `index.html:829-831` |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v0.1 | 2026-11-28 | 首版：clampToCanvas、三处接入、缩放接入、验收 |
