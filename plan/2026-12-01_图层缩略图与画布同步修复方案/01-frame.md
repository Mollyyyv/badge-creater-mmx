# 分册 01 · 取景几何（`js/layer-frame.js`）

- 版本：v1.0 / 2026-12-01
- Owner：架构
- 上游：总册 §3.2 / §5.1
- 下游：02 分册（渲染）、03 分册（缓存）、04 分册（测试）
- **本分册只做设计，不写业务实现**；文中的代码块全部是**接口签名与契约**，落地时按其语义实现

---

## 1. 文件职责边界

| 做 | 不做 |
| --- | --- |
| 纯几何：旋转矩形 AABB、单位圆旋转 AABB、取景盒并集 | 不读写 `state`（只读传入的快照） |
| `frameRect` 的分层判定（总册 §3.2 六条规则） | 不碰 DOM、不碰 PIXI、不碰 `document` |
| `boxSettled` 的内容包围盒估算 | 不做实际的字宽测量（通过注入 `measure` 端口） |
| `boxVisible` 唯一判定 | 不缓存任何结果 |

**可测性要求**：加载方式必须是

```js
global.window = { Badge: {} };
(0, eval)(fs.readFileSync('js/layer-frame.js', 'utf8'));
```

即可在 Node 中取得 `global.window.Badge.layerFrame`——与 `test-text-extent.cjs:8-10` 完全一致。因此文件内**禁止出现** `document` / `window.Badge.renderer` 等浏览器专有引用（`window.Badge` 除外）。

---

## 2. 导出接口（冻结）

```js
NS.layerFrame = {
  boxAabb,       // (box) => [x0,y0,x1,y1] | null
  circleAabb,    // (t, radiusUv?) => [x0,y0,x1,y1]
  unionExtent,   // (list: Array<Extent|null>) => Extent | null
  frameRect,     // (st, rs, ctx) => Extent | null
  boxVisible,    // (box) => boolean
  boxSettled,    // (box, bm, opts) => boolean
  DEFAULTS,      // { radiusUv: 0.5, settleTolerancePx: 2 }
};
```

---

## 3. 逐函数规格

### 3.1 `boxAabb(box)` → `Extent | null`

**与 `text-extent.js:22-34` 的 `boxRect` 逐式一致**（同一套数学，不得引入新近似）：

```
rad = (box.rotation || 0) * π / 180
c = |cos rad|, s = |sin rad|
w = box.rect.w, h = box.rect.h
cx = rect.x + w/2, cy = rect.y + h/2
hx = (c*w + s*h) / 2, hy = (s*w + c*h) / 2
→ [cx-hx, cy-hy, cx+hx, cy+hy]
```

**边界**：`rect` 缺失、`w <= 0`、`h <= 0`、任一项非有限 → 返回 `null`。

**契约测试**（04 分册 T-1）：取 `test-text-extent.cjs:34-42` 的三组样例，`boxAabb` 结果与 `textExtent.boxRect` 在 `1e-12` 内一致。

### 3.2 `circleAabb(t, radiusUv)` → `Extent`

**与 `renderer.js:813-823` 的 `extentOf` 逐式一致**：

```
rad = (t.rotation || 0) * π / 180
c = |cos rad|, s = |sin rad|
offX = t.x / 2048, offY = t.y / 2048
r = (radiusUv != null ? radiusUv : 0.5) * t.scale
hx = r*c + r*s
hy = r*s + r*c
→ [0.5 + offX - hx, 0.5 + offY - hy, 0.5 + offX + hx, 0.5 + offY + hy]
```

**注意（易错点）**：`renderer.js:94` 的 `patternBoxGeometry` 注释明确禁止用 `Number(radiusUv) || 0.5`，因为 `0` 是 falsy。`circleAabb` 必须用 `radiusUv != null ? radiusUv : 0.5`。同理 `t.scale` 为 `0` 时**不得**回落到 `1`（`extentOf` 原样使用），只有 `undefined/null` 时才按 `0.5` 处理 radius。

**契约测试**（T-2）：100 组随机 `{x∈[-2048,2048], y∈[-2048,2048], scale∈[0.1,4], rotation∈[-360,360]}`，`circleAabb` 与 `renderer.extentOf` 逐项误差 ≤ `1e-12`。`renderer.extentOf` 在 Node 中不可加载，因此**测试里内联一份 `extentOf` 的等价实现**作为对照（04 分册 T-2 说明具体做法）。

### 3.3 `unionExtent(list)` → `Extent | null`

- 丢弃 `null` 与任何非有限项；
- `x1 <= x0` 或 `y1 <= y0` 的退化项**仍参与**并集（因为 0 宽度的图案是合法的「退化可见」）；
- 空列表 → `null`。

### 3.4 `frameRect(st, rs, ctx)` → `Extent | null`

按总册 §3.2 六条规则实现。伪代码（**是规格，不是实现代码**）：

```
frameRect(st, rs, ctx):
  if !st: return null
  switch st.layerMode:
    case 'group':   return groupExtent(st, rs, ctx)
    case 'base':    return baseVisible ? baseExtent(st, rs, ctx) : [0,0,1,1]
    case 'pattern': return (st.patternEditTarget === 'item')
                          ? itemExtent(st, rs, ctx)
                          : groupPatternsExtent(st, rs, ctx)
    case 'text':    return [0,0,1,1]        // 恒定
    default:        return [0,0,1,1]
```

子函数规格：

| 子函数 | 输入 | 并集成员 | 缺省回退 |
| --- | --- | --- | --- |
| `groupExtent` | 全部 `patternItems[i]` 且 `rs.patternSlots[i].visible && sdf` | `circleAabb(ctx.worldTransform(item), 0.5)` | 并入 `baseExtent`、`textExtent` 后为空 → `[0,0,1,1]` |
| `groupPatternsExtent` | 同上（**不含底座**） | 同上 | 全空 → `[0,0,1,1]` |
| `baseExtent` | `rs.baseVisible && rs.baseSdf` | `circleAabb(st.baseTransform, rs.baseSdf.badgeRadiusPx / rs.baseSdf.res)` | 无 baseSdf → `[0,0,1,1]` |
| `itemExtent` | 当前项 = `st.patternItems.find(id === st.activePatternId)`，缺省回落数组末项（与 `main.activePattern` 同式） | `circleAabb(ctx.worldTransform(item), item.sdf.badgeRadiusPx / item.sdf.res)` | 无项/无 sdf → `[0,0,1,1]` |
| `textExtent`（整体态并入用） | 可见文本层（`visible !== false`）中可见框（`boxVisible`）的 `boxAabb` 并集 | — | 空 → `null`（不并入） |

**规范理由**：`groupPatternsExtent` 与 `main.patternStackExtent()`（`main.js:2269-2278`）**必须同式**——后者是相机在图案层的取景依据（`main.layerExtent` 的第一项）。若两者不同，就会出现「缩略图边界 ≠ 画布上该层被缩放进画框的边界」。

**契约测试**（T-3）：`group: {patterns:true, base:true, text:true}` 的 `groupExtent` 与 `main.layerExtent()` 在 20 组场景下逐项一致。

### 3.5 `boxVisible(box)` → `boolean`

```
return !!box && box.visible !== false
```

**唯一真源**：`selection-overlay.render()`（`selection-overlay.js:517-520`）用的就是 `box.visible !== false`。**不得**加入 `box.locked` 判断——锁定的框在画布上仍然可见、可点选（`selection-overlay.js:464-483` 只是禁止拖拽）。把 `locked` 排除会在缩略图上产生「**多出来的消失**」。

### 3.6 `boxSettled(box, bm, opts)` → `boolean`

**目的**：判断「已缓存的烘焙位图」是否已经覆盖「当前 box 的内容在画布上会占的范围」。为 `false` 时必须同步重烘（总册 §4.2 B4）。

```
boxSettled(box, bm, { res, measure }):
  if !bm || !bm.pixels: return false                    // 规则 1
  if box.fit === 'fixed':  return true                  // 规则 2
  rect = box.rect
  measure = opts.measure || defaultMeasure              // 默认：fontSize*0.62 近似，见下

  W = Σ advance(ch) + letterSpacing*(n-1)               // px@2048
  H = lineHeight * fontSize * lines                     // px@2048
       lines = 1
       if box.overflow === 'wrap': lines = max(1, ceil(W / max(1, rect.w*2048)))
                                                   // 保守：按最长单行宽度估行数
  extra = ceil(stroke.width/2 + shadow.blur/2 + max(|shadow.dx|, |shadow.dy|))   // px@2048
  tol   = DEFAULTS.settleTolerancePx / res              // UV

  dw = |rect.w - W/2048|
  dh = |rect.h - H/2048|
  fits = (W + 2*extra)/2048 <= rect.w + tol
  return dw <= tol && dh <= tol && fits                 // 规则 3
  // 其它 → false（规则 4：宁可多烘）
```

**`defaultMeasure`**：`ch => (box.fontSize || 64) * 0.62`。理由：这是最保守的中文全角字宽近似（真实 CJK 字宽 ≈ 1.0 倍字号，拉丁 ≈ 0.5–0.6 倍）；取 0.62 会让 `W` **偏小** → `dw` 偏大 → **更容易判未 settled** → 符合「保守取大」的决策方向。

> **【决策】** 默认 `measure` 宁可判 false。若要精确，`layer-stack.js` 可传入真实 `measure`（通过 `NS.textLayoutV4` 的字体串），但**不作为 P0 要求**。

**契约测试**（T-4）：20 组构造用例，包含
- 空内容 + 已烘焙小 `bm` → `true`（规则 3 中 `W=0, H=lineHeight*fontSize` 与 `rect` 相符时成立；若 `rect` 明显更大 → `false`）
- `fit:'fixed'` + 任意 `bm` → `true`
- `bm = null` → `false`
- 长句 → 单字（`rect` 变小） → `false`

---

## 4. 与既有模块的等价性断言（防双实现漂移）

| 新函数 | 既有实现 | 断言 |
| --- | --- | --- |
| `boxAabb` | `text-extent.js:22-34` `boxRect` | 数值逐项 `≤ 1e-12` |
| `circleAabb` | `renderer.js:813-823` `extentOf` | 数值逐项 `≤ 1e-12` |
| `groupPatternsExtent` | `main.js:2269-2278` `patternStackExtent` | 数值逐项 `≤ 1e-12` |
| `groupExtent` | `main.js:2192-2210` `layerExtent` | 数值逐项 `≤ 1e-12` |
| `boxVisible` | `selection-overlay.js:518` | 语义一致（`visible !== false`） |

> **【建议】** 在 `main.js` 侧把 `layerExtent()` / `patternStackExtent()` 改为调用 `NS.layerFrame` 的实现（总册 §5.1 ①-2），从而**从结构上消灭双实现**。若不改，则必须在 04 分册的回归里保留本表的等价性断言。

---

## 5. 实施顺序

1. 建文件 + 导出 `boxAabb` / `circleAabb` / `unionExtent`（30%）。
2. 写 `test-layer-frame.cjs` 的 T-1 / T-2 / T-3（此时全绿才算完成第 1 步）。
3. 实现 `boxVisible` / `boxSettled` + T-4。
4. 实现 `frameRect` + T-5（六条规则各 ≥ 2 条断言，≥ 20 条）。

---

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-01 | 初稿 |
