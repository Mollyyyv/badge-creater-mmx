# 04 · 文本布局形状库（PPT「文字效果 · 转换」）

> 定位：承接总册 §5.5 与评审稿需求 E（E1–E4）；定义 7 种形状的几何、参数、互斥与降级。
> 关键取舍（N13）：P0/P1 采用**字形级仿射形变（L2-G）**，不做整框位图网格重采样；理由与影响见 §0、§8。

## 0. 结论先行

1. 统一模型：**框内排版 → 逐字形形变 → 逐字形光栅化**。不做整框位图重采样。
2. 因此 `text-warp.js` 是纯函数：`warpGlyph(u, v, box) → {u', v', angle, scaleY}`，可 Node 单测、可导出复用。
3. 7 种形状一次定义完（上弯/下弯/波形/梯形/倒梯形/左领章/右领章），P0 只交 **上弯、下弯**；其余 P1 按同表实现。
4. 与 `arc`/`bezier` 互斥：`layout.kind` 单枚举，UI 以「形状 ｜ 高级（弧排/自由曲线）」两级切换。
5. 保留 `gridX/gridY` 字段但 P0/P1 不读；若未来需要真正的整框图网格形变，再加 `applyBitmapWarp`，不改本册公式。
6. 形变参数全在 CPU 侧，**不新增 uniform、不进 GLSL**；导出与预览调用同一函数，天然一致。

## 1. 现状基线（【事实】）

| 项 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 布局模式 | 只有 `straight/arc/bezier` | `js/text-layers.js:33` | 无 7 种形状 |
| 布字 | 沿路径单行；`wrap` 退化为单行缩字号 | `js/text-layout.js:97-177` | 无框内多行、无逐字缩放 |
| 路径 | `buildPath` 用 `anchor/arcRadius` | `js/text-bake.js:22-36` | 与框 `rect` 冲突 |
| 字形输出 | `{ch,x,y,s,angle,advance,fontSize}` | `js/text-layout.js:170-175` | 缺 `scaleY`，无法做梯形 |
| 光栅化 | 每字 `rotate(angle)` + `fillText` | `js/text-bake.js:134-151` | 可扩展为 `scale` |

## 2. 模型

### 2.1 管线

```
layoutInRect(box) / layoutOnPath(box)        // 产出框局部 UV 的字形
        │
        ▼
warpGlyph(u, v, box)                          // 7 形状：位置 + 旋转 + 纵向缩放
        │
        ▼
rasterize(glyphs, res)                        // translate → rotate → scale(1,scaleY) → fillText
        │
        ▼
bakeBox → (可选) 其他后处理 → 合成
```

- 直排多行、弧排、贝塞尔都先得到「未形变字形」；7 形状在其上做仿射。
- `warpGlyph` 只依赖 `box.layout`、`box.rect`（宽高比）、`u/v`，与分辨率无关。
- 形变后仍可能超出 `rect`：按 `overflow` 处理（`clip` 裁掉、`allow` P1、`wrap` 不适用于形变后的越界）。

### 2.2 坐标系与角度

- `u,v ∈ [0,1]` 为框局部坐标（左上原点，v 向下）。
- 物理尺寸 `W=rect.w`, `H=rect.h`（badge UV，画布正方形故 1:1）。
- 屏幕 y 向下，`ctx.rotate(+θ)` 为顺时针；本册角度统一用「顺时针为正」。
- 斜率换算：`slope_phys = (H/W) · (dv/du)`；`angle = atan2(dv·H, du·W)`。

## 3. 七种形状的形变场

设 `k = layout.strength / 100`（0..1），`A = k * 0.5`（弧高比例），`n = waveCount`，`φ = 0`（P0 固定）。

| 形状 | 位置映射 `(u,v) → (u',v')` | 字形旋转 | 字形纵向缩放 | 参数 |
| --- | --- | --- | --- | --- |
| `straight` | `u'=u, v'=v` | 0 | 1 | — |
| `archUp`（上弯） | `v' = v − A·(1 − 4(u−0.5)²)` | `θ = atan2(8A(u−0.5)·H, W)` | 1 | strength, arcAngle（P1 才用） |
| `archDown`（下弯） | `v' = v + A·(1 − 4(u−0.5)²)` | `θ = atan2(−8A(u−0.5)·H, W)` | 1 | 同上 |
| `wave`（波形） | `v' = v + A'·sin(2πn·u)`，`A'=k·0.25` | `θ = atan2(A'·2πn·cos(2πn·u)·H, W)` | 1 | strength, waveCount |
| `trapezoid`（梯形） | `v' = v·s(u)`（顶边保持水平），`s=1+k·0.6·(2u−1)` | 0 | `s(u)` | strength |
| `trapezoidInv`（倒梯形） | 同上，`s=1−k·0.6·(2u−1)` | 0 | `s(u)` | strength |
| `chevronL`（左领章） | `v' = 0.5 + (v−0.5)·s(u)`，`s=0.15+0.85u` | `θ = −skew°` | `s(u)` | strength, skew |
| `chevronR`（右领章） | 同上，`s=0.15+0.85(1−u)` | `θ = +skew°` | `s(u)` | 同上 |

**约束与联动**：

- `arcAngle`（默认 60）在字形级抛物线下不直接参与几何（抛物线由 `strength` 决定）；保留为 P2 真圆弧的参数，P0/P1 只用于 UI 提示，**不参与计算**。如果评审要求它生效，改为圆弧映射：`R=(W/2)/sin(arcAngle/2)`，`v' = v − (R−√(R²−(u−0.5)²W²))·k`，本册已给公式，切换成本 0.5 人日。
- `waveCount` 取 0.5/1/2；`skew` 0..60 度，仅领章族使用；领章角度直接取 `±skew`，不再经 `atan2` 换算。
- `followCurve=false`：`arch/wave/chevron` 的 `θ` 强制 0（位置仍弯，字头保持竖直）；`trapezoid` 的 `scaleY` 仍生效。
- `strength=0` 时退化为 `straight`（所有形状统一）。

**端点是基准**：`u=0/1` 时 `v'=v`（除梯形/领章族按 `s` 缩放），保证文字不整体漂移；测试断言 `|v'(0)−v| ≤ 1e-6`。

## 4. 与 `arc`/`bezier` 的互斥

| 组合 | 允许 | 说明 |
| --- | --- | --- |
| `kind='arc'` + `archUp/Down` | ❌ | `arc` 是沿弧路径布字（可整圈、可分布），`archUp/Down` 是框内形变；同时开 = 双重弯曲 |
| `kind='bezier'` + 任意形状 | ❌ | 同上 |
| `kind='arc'` + `strength` | — | `arc` 不读 `strength`；UI 隐藏强度滑块 |
| 切换 | 写 `layout.kind`，旧值不保留 | 切换即清空另一套参数（`arc` 的 legacy 角度仍在 `legacy.*`） |

**UI 两级**：

```
布局形状：[ 无（直排） | 上弯弧 | 下弯弧 | 波形 | 梯形 | 倒梯形 | 左领章 | 右领章 ]
高级布局：[ 关闭 | 弧排（可调起止角/分布/朝向） | 自由曲线（贝塞尔） ]
```

- 选「高级」→ `kind='arc'|'bezier'`，同时把形状下拉复位到「无（直排）」。
- 选形状 → `kind=形状`，高级复位到「关闭」。

## 5. 光栅化

```js
// text-bake.renderGlyphs 内，逐字：
ctx.save();
ctx.translate(g.x * res, g.y * res);
if (g.angle) ctx.rotate(g.angle);          // 顺时针，弧度
if (g.scaleY != null && g.scaleY !== 1) ctx.scale(1, g.scaleY);
ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
ctx.font = `${weight} ${g.fontSize * bw}px ${font}`;   // layoutInRect 的 fontSize 已按框宽归一
if (stroke.width) ctx.strokeText(g.ch, 0, 0);
ctx.fillText(g.ch, 0, 0);
ctx.restore();
```

- `scaleY` 只缩纵向，不改字号；文字不会因缩放变细（横向不变）。
- 阴影/描边在 `scaleY` 之前设置，随字形一起缩放（与 PPT 一致）。
- 单字超出框时由 `overflow` 处理；形变后不做二次裁剪（除 `clip`）。

## 6. 参数与默认值

| 字段 | 范围 | 默认 | 适用 |
| --- | --- | --- | --- |
| `kind` | 上表 9 值（含 straight/arc/bezier） | `straight`（新框）/ `arc`（迁移旧层） | 全部 |
| `strength` | 0..100 | 50 | 除 arc/bezier/straight |
| `arcAngle` | 10..360 | 60 | 保留（P2 真圆弧） |
| `waveCount` | 0.5 / 1 / 2 | 1 | wave |
| `skew` | 0..60 | 25 | chevronL/R |
| `followCurve` | bool | true | arch/wave/chevron |
| `gridX/gridY` | 固定 32/8 | 32/8 | 保留不读 |

## 7. 降级与容错

| 场景 | 处理 |
| --- | --- |
| `kind` 非法/未知 | 回退 `straight`，控制台 warn，不白屏 |
| `strength` NaN/越界 | clamp 0..100 |
| 字形数 > 200 | 仍逐字绘制；若单框烘焙 >10ms，提示「文本较长，已简化」并暂停实时预览（松手再画） |
| 形变后大量字出框 | 按 `overflow`：默认 `clip`；状态行提示「形变后 N 字被裁切」 |
| 导出/预览不一致 | 同一 `warpGlyph`，理论上无差；视觉测试兜底（总册 S6） |

## 8. 为什么用字形级仿射（N13，需主控确认）

| 维度 | 字形级仿射（本册） | 整框位图网格（评审稿 E1） |
| --- | --- | --- |
| 视觉 | 弧形/波形/领章与 PPT 一致；梯形纵向拉伸 | 整框连续形变，字间过渡更连续 |
| 清晰度 | 每字按矢量重画，2048 仍锐利 | 位图重采样，强形变下发糊 |
| 通道风险 | 无（不重采样 R/G/B/A） | G 通道需最近邻，边缘易污染 |
| 成本 | 1 人日 + 单测 | 2.5 人日（逆映射、网格、双线性、导出加密） |
| 多行 | 每行独立弯，符合 PPT | 整块连续弯，行距会被拉伸 |
| 回退 | 保留 `gridX/gridY`，P2 可加 `applyBitmapWarp` | — |

> 结论：【建议】P0/P1 走字形级仿射，视觉验收按「与 PPT 参考图并排目视一致」；若主控要求整框连续形变，再启用网格引擎，字段与公式已预留，不影响其它分册。

## 9. 文件级改动

| 文件 | 改动 | 风险 |
| --- | --- | --- |
| 新增 `js/text-warp.js` | `warpGlyph`、`warpGlyphs`、`WARP_KINDS`；纯函数 | 低 |
| `js/text-layout.js` | 输出 `scaleY`；`layoutInRect` 支持 `align/valign` | 中 |
| `js/text-bake.js` | `renderGlyphs` 支持 `g.scaleY`；`bakeBox` 调 `warpGlyphs` | 中 |
| `js/text-layers.js` | `layout.kind` 枚举、默认值、夹紧 | 低 |
| `index.html` | 形状下拉 + 强度/波数/斜角/跟随曲率控件 | 低 |
| `js/ui.js` | 按 `kind` 显隐参数；高级布局互斥 | 中 |
| `test-text-warp.cjs` | P0 3 形状（straight/archUp/archDown）；P1 扩 7 形状 × 100 采样：无 NaN、端点、单调/对称、angle 范围 | — |

## 10. 验收

- [ ] `warpGlyph` 对 7 形状 × 100 采样无 NaN（P0 先 3 形状，P1 补齐 7）；`strength=0` 与 `straight` 误差 ≤1e-6。
- [ ] 上弯/下弯：`u=0/1` 的 `v'` 与 `v` 误差 ≤1e-6；中点偏移 = A。
- [ ] 梯形：`u=0` 与 `u=1` 的 `scaleY` 比值 = `(1−0.6k)/(1+0.6k)`（±1e-6）。
- [ ] 领章：`u=0` 的 `scaleY=0.15`、`u=1` 为 1（左）；右反之。
- [ ] 视觉：7 形状各 1 张 1024 截图，与 PPT 参考并排无一眼差异；导出 2048 同形。
- [ ] 切换形状清空互斥参数；非法 kind 回退 straight 不崩。

## 变更记录

| 日期 | 版本 | 变更 |
| --- | --- | --- |
| 2026-11-24 | v1.0 | 首版：7 形状公式、字形级仿射、互斥、降级；N13 待确认 |
