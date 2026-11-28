# 01 · 文本截断修复（图案可见处文字被切）

> 文档状态：v0.1 草案（可评审）
> 定位：承接总册 §5 G1
> 范围：只定义拖拽边界钳制 + 字形包围盒余量；**本文件不改任何应用代码**
> 与总册关系：总册 D1/D2 决策的唯一可实现映射

## 0. 结论先行

1. **两处边界不一致**导致「图案能显示、文字被切」：文本框 `clampBox` 允许 `rect ∈ [-1,2]`，而 atlas 合成（`js/text-bake.js:646`）与片元（`index.html:834`）都按画布 0..1 硬裁剪；图案层是「内容取景+留白」，天然不越界。
2. **第二处**：`glyphCorners` 用 `h = fontPx*1.05` + 固定 `PAD=4` 估算字形高度，低估拉丁重音/大升部字形，大字号下余量趋近 0 → 字形被框位图（Canvas2D 边界）切掉。
3. 修复 = 交互层 `clampToCanvas`（旋转 AABB 钳到 0..1）+ 字形包围盒实测（`measureText.actualBoundingBox*`）+ 余量按字号比例。

## 1. 现状基线

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 模型 clamp | rect ∈ [-1,2] | `js/text-layers.js:511` | 允许拖出画布 |
| atlas 裁剪 | 像素 0..1 越界 continue | `js/text-bake.js:646` | 出界字没进 atlas |
| 片元裁剪 | badgeUv 0..1 外 discard | `index.html:834` | 出界字被切 |
| 字形高度估算 | `h = fontPx*1.05` | `js/text-layout-v4.js:45` | 低估重音/大升部 |
| 余量 | `PAD=4` 固定 | `js/text-layout-v4.js:11` | 大字号下趋近 0 |

## 2. 数据模型

### 2.1 `clampToCanvas`（交互层，放 `js/text-extent.js`）

```js
// 用既有 boxRect(b)（js/text-extent.js:22-34）求旋转 AABB，越界量回写 rect
function clampToCanvas(rect, rotation, pad = 0) {
  const r = boxRect({ rect, rotation });
  if (!r) return rect;
  let dx = 0, dy = 0;
  if (r.x1 - r.x0 <= 1 + 2 * pad) {
    if (r.x0 < -pad) dx = -pad - r.x0;
    else if (r.x1 > 1 + pad) dx = 1 + pad - r.x1;
  } else dx = -pad - r.x0;          // 框 AABB > 画布：对齐左边
  if (r.y1 - r.y0 <= 1 + 2 * pad) {
    if (r.y0 < -pad) dy = -pad - r.y0;
    else if (r.y1 > 1 + pad) dy = 1 + pad - r.y1;
  } else dy = -pad - r.y0;
  rect.x += dx; rect.y += dy;
  return rect;
}
```

### 2.2 字形包围盒实测（`js/text-layout-v4.js`）

```js
// glyphCorners 内：用 measureText 的 ink 边界替代 1.05 估算
function glyphInk(g, measure) {
  const m = measure ? measure(g.ch, g.fontPx) : null;
  // TextMetrics.actualBoundingBoxAscent/Descent/Left/Right（有则用，无则回退 1.05）
  const ascent = (m && typeof m.actualBoundingBoxAscent === 'number') ? m.actualBoundingBoxAscent : g.fontPx * 0.5 * 1.05;
  const descent = (m && typeof m.actualBoundingBoxDescent === 'number') ? m.actualBoundingBoxDescent : g.fontPx * 0.5 * 1.05;
  return { ascent, descent };
}
```

### 2.3 余量按字号比例（`boxSize`/`padOf`）

```js
// padOf 改为：max(PAD, 0.12 * fontSize) + stroke/2 + outline + shadow
const extra = Math.ceil(Math.max(PAD, 0.12 * fontPxOf(box)) +
  (Number(st.width)||0)/2 + outlineW + (Number(sh.blur)||0)/2 +
  Math.max(Math.abs(Number(sh.dx)||0), Math.abs(Number(sh.dy)||0)));
```

## 3. 关键流程

### 3.1 拖拽边界（三处移动 + 缩放）

| 接入点 | 位置 | 改动 |
| --- | --- | --- |
| 框拖拽 | `js/main.js:1823/:1835` | `clampBox` 后追加 `clampToCanvas` |
| 键盘微调 | `js/main.js:1714` | 同上 |
| 层拖拽 | `js/main.js:1497` | 同上 |
| 缩放 | `js/selection-overlay.js:637-653` | 结果写回前追加 |

### 3.2 字形余量

`bakeBox` → `layoutBox` → `layoutText` → `glyphCorners`（实测 ink）+ `padOf`（比例余量）→ `frame` 足够大 → `boxSize` 位图足够大 → 字形不溢出。

## 4. 文件级改动清单

| 文件 | 改动 | 函数 | 风险 |
| --- | --- | --- | --- |
| `js/text-extent.js` | 新增 `clampToCanvas` 并导出 | `:100` 导出表 | 低（纯函数） |
| `js/main.js` | 三处移动接入 | `:1497/1714/1823/1835` | 中（手势链） |
| `js/selection-overlay.js` | 缩放接入 | `:637-653` | 中 |
| `js/text-layout-v4.js` | `glyphCorners` 用 ink 实测；`padOf` 比例余量 | `:15-24/:42-59` | 低 |
| `test-text-extent.cjs` | 增补 `clampToCanvas` 断言 | 全文 | 高 |
| `test-text-bake-v3.cjs` | 增补「重音字形不溢出」 | 全文 | 高 |

### 新增文件：无

## 5. 性能与内存预算

- `clampToCanvas` 每次拖拽 O(1)；`boxSize` 余量略增使框位图略大（写入像素 ≤ +12%），可忽略。

## 6. 迁移与兼容

- 不改 `clampBox` 的 `-1..2`（保留大框语义）；历史快照里已越界的框载入时 `clampToCanvas` 一次回正。

## 7. 验收与风险

- **A1**：拖 4 方向极限 + 旋转 45°，AABB ∈ [0,1]（±0.005），可见像素 100%。
- **A2**：`Á É Ǒ 徽章` 在 `fit='text'` 下溢出像素 = 0。
- 风险：大框无法定位（R1，对齐一边兜底）；`actualBoundingBox*` 兼容（R3，回退 1.05）。

## 8. 待主控确认：无新增（见总册 Q 无，边界口径已定）

## 附：对接锚点速查表

| 锚点 | 位置 |
| --- | --- |
| `boxRect` | `js/text-extent.js:22-34` |
| `clampBox`（-1..2） | `js/text-layers.js:502-514` |
| atlas 裁剪 | `js/text-bake.js:646` |
| 片元裁剪 | `index.html:834` |
| `glyphCorners` 高度 1.05 | `js/text-layout-v4.js:45` |
| `PAD=4` | `js/text-layout-v4.js:11` |
| `padOf` | `js/text-layout-v4.js:15-24` |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v0.1 | 2026-11-28 | 首版：clampToCanvas + ink 实测 + 比例余量 |
