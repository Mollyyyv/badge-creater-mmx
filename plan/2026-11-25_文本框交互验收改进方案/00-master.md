# 文本框交互与布局 · 手动验收改进方案（总册）

> 版本：v1.0（2026-11-25，待评审）
> 触发：2026-11-25 手动验收 12 条问题 + 「任何布局虚线穿过字体中心」
> 范围：只做设计与实施计划；**本文件不改应用代码**
> 现状代码：`C:\Users\mumuxi\Desktop\徽章生成器-伪3D`

## 0. 一页结论

这一轮不是再补几个样式，而是把文本框从「能用」推到「可交付」：**四模式彻底移除、旋转/缩放符合 PPT 手感、8 手柄可伸缩字形、拖拽实时虚线预览、旧模板换新、导出绕开浏览器拦截**。

根因集中在五处：

1. 顶栏仍保留 `layerbar` 的四个显隐勾选（`index.html:672-677`），被用户视为“四模式”。
2. 旋转/缩放仍走旧手势：旋转手柄 14px、无 pointer capture、无 rAF 合并；缩放只改 `rect` 不改字号，`glyphScale` 完全不存在。
3. 拖拽时 `rebuildAtlas` 只按 `box.id` 排除预览框（`main.js:1106/1349` → `text-bake.js:480`）；框 id 在层内唯一、跨层重复（`b1`），于是拖 A 层 `b1` 会把 B/C 层的 `b1` 一起排除，表现为“其他文本框随机消失”。
4. 布局参考线只在选中时构建一次（`selection-overlay.js:225-280`），拖拽只更新模型/重烘，不更新参考线；弧顶/环字点拖动时看不到“释放后的效果”。
5. 导出只有 `<a download>`（`exporter.js:30-38`），`file://` 下被 Chrome 安全策略拦截，没有兜底。

实施顺序：P0 交互止血（2–3 人日）→ P1 缩放/伸缩与实时预览（3–4 人日）→ P2 布局 UI/模板/导出（2–3 人日）→ P3 回归与演示（1–2 人日）。

## 1. 目标 / 非目标 / 成功标准

### 1.1 目标

| # | 目标 | 用户可见结果 |
| --- | --- | --- |
| G1 | 顶栏不再有四模式 | 顶栏只剩标题、缩放、导出；图层入口只在侧栏 |
| G2 | 旋转 PPT 手感 | 抓旋转点可连续 360° 转，首帧不跳，Shift 15°，不丢指针 |
| G3 | 缩放联动字号 | 拖 8 手柄时框与字号一起缩放；框随内容，不设裁剪边界 |
| G4 | 8 手柄可伸缩字形 | 边手柄非等比拉伸，字形跟随拉伸，角手柄等比 |
| G5 | 拖拽不再丢其他层 | 拖 A 层时 B/C 层文本框始终可见 |
| G6 | 弧线正/反向 | 上/下弧有明确「正向 / 反向」按钮 |
| G7 | 上弧/下弧快捷切换 | 布局区有「上弧线 / 下弧线」按钮，不只下拉 |
| G8 | 实时虚线预览 | 拖橙色点时，虚线立即显示释放后的排布 |
| G9 | 任意布局虚线穿字心 | 直排/斜排/上弧/下弧/整圈的虚线都穿过字形中心 |
| G10 | 模板换新 | 5 个模板分别对应 5 种布局 |
| G11 | 导出可用 | `file://` 下不再被静默拦截，有可操作的保存兜底 |

### 1.2 非目标

- **不做** 双击画布内联编辑（仍用侧栏内容框）。
- **不做** 任意贝塞尔路径 / 3D 文字 / 透视。
- **不做** 跨图层多选旋转（多选仍限当前层）。
- **不做** 自动上传/服务端导出。
- **不做** 把材质/光照改成新体系。

### 1.3 成功标准

- 顶栏 `document.querySelector('.layerbar') === null`。
- 旋转从 0° 拖到 360°：连续、无回跳；首帧角度变化 ≤0.5°；P95 帧 ≤16ms。
- 字号 64 的框拖角放大 1.5×：字号≈96、框≈1.5×；拖边宽 1.5×：框宽 1.5×、字形 x 拉伸 1.5×。
- 两层各有一个 `b1`，拖 A 层 `b1` 的 atlas 中 B 层 alpha 不变。
- 拖弧顶时虚线随指针变化，松手后字形与虚线一致。
- 5 个模板分别命中 5 个 `layout.kind`。
- `file://` 导出有“新标签打开/复制/尝试下载”三选一，不再只有失败。

## 2. 总体架构与决策

### 2.1 分层

```
UI（index.html / ui.js）
  ├─ 侧栏图层卡（入口 + 显隐 eye）
  ├─ 文本属性（布局按钮 / 朝向 / 弧度 / 缩放）
  └─ 覆盖层（selection-overlay：框、8 手柄、旋转、参考线、控制点）
        │
交互纯函数（text-gesture.js：rotation / resize / group / handle mapping）
        │
模型（text-layers.js：LayoutSpec / fit / stretch / 迁移）
        │
排版（text-layout-v4.js：5 布局 + 字形中心 + 包围盒）
        │
烘焙（text-bake.js：Canvas2D → 几何图/颜色图）
        │
GPU（shader.js / renderer.js：uPass 0/1/2/3）
        │
导出（exporter.js：离屏渲染 + 保存兜底）
```

### 2.2 关键决策

| 决策 | 选择 | 理由 |
| --- | --- | --- |
| 顶栏四个勾选 | **删除整个 `layerbar`**；显隐走侧栏卡片 eye；线稿移到侧栏/快捷键 L | 用户明确“四模式删除”；避免顶栏与侧栏两套入口 |
| 缩放与字号 | 角手柄默认自由、Shift 等比；边手柄非等比；字号取几何平均、非等比部分由字形拉伸承担 | 满足“字号随框变”与“字体伸缩”，并符合用户确认的 Q1 |
| 伸缩字段 | 新增 `stretchX/stretchY`，不覆盖 `fontSize` | 字号与字形拉伸解耦，可独立复位 |
| 参考线 | 统一由 `text-layout-v4` 的字形中心生成 | 用户要求“任何布局虚线穿字心”，几何唯一真源 |
| 拖拽预览 | 模型实时更新 + 虚线即时重绘；文字重烘节流/松手落盘 | 先保证手感，再保证像素 |
| 排除框 | `exclude: {layerId, boxId}` | 修复跨层同 id 误排除 |
| 导出 | Picker → 新标签/复制 → 下载 三级兜底 | `file://` 下 `a.download` 不可靠 |
| 模板 | 5 个模板 = 5 个 kind | 用户明确替代旧模板 |

## 3. 数据契约（唯一真源）

### 3.1 TextBoxV4 增量

```ts
interface TextBoxV4 {
  rect: { x: number; y: number; w: number; h: number };
  fit: 'text' | 'fixed';
  rotation: number;              // 度，(-180,180]
  fontSize: number;              // px@2048，8..400
  stretchX: number;              // 1 默认，0.25..4；字形/字距横向拉伸
  stretchY: number;              // 1 默认，0.25..4；字形高度拉伸
  layout: LayoutSpec;
  // ...content/font/fill/material 不变
}
```

约束：

| 字段 | 约束 | 失败处理 |
| --- | --- | --- |
| `stretchX/Y` | 0.25..4 | clamp |
| `fontSize` | 8..400 | clamp |
| `rotation` | 任意，存储归一化 | `normDeg` |
| `fit` | text/fixed | 非法回 text |
| `rect.w/h` | ≥8px@2048 | clamp |

`stretchX/Y` 参与 `boxShapeSig`（形状级，改后需重烘）；`rotation` 不参与。

### 3.2 排版输出增量

```ts
interface Glyph {
  ch: string;
  x: number; y: number;      // px@2048，frame 内
  angle: number;
  skew: number;
  fontPx: number;
  advance: number;
  line: number;              // 多行/多段编号，供虚线路径分组
}
```

`layoutText` 在应用 `stretchX/Y` 后输出最终中心；`bounds` 也随之拉伸。这样烘焙、选中框、虚线使用同一套坐标。

### 3.3 预览/排除键

```ts
type BoxKey = `${layerId}:${boxId}`;
interface ExcludeSpec { layerId: string; boxId: string }
```

`compositeAtlas` 用 `exclude.layerId && exclude.boxId` 双条件；`previewKey` 同样用 `BoxKey`，不再用裸 `boxId`。

### 3.4 迁移

| 旧字段 | 新字段 | 规则 |
| --- | --- | --- |
| 无 `stretchX/Y` | 1/1 | 默认 |
| `box.scale`（旧未用） | 忽略 | 保留字段不读 |
| 旧模板 | 新 5 模板 | 新模板只影响新建；旧快照数据保留 |

## 4. 12 条问题 → 根因 → 改动 → 验收

> 分册细节见 `01-interaction.md`、`02-layout-ui.md`、`03-render-export.md`。

| # | 问题 | 根因（文件:行） | 改动摘要 | 验收 |
| --- | --- | --- | --- | --- |
| 1 | 顶栏四模式仍在 | `index.html:672-677` `layerbar` 四个 checkbox | 删除 `layerbar` 整块 + ui.js 绑定；显隐走 layer-card eye；线稿移到侧栏 | 顶栏无 `.layerbar`，侧栏可切显隐/线稿 |
| 2 | 旋转困难 | `selection-overlay.js:404-482`；`.h-rot` 14px `css:246-254` | 20px 视觉/32px 命中、pointer capture、unwrap delta、rAF、隐藏布局控制点、无 DOM 重建 | 360° 连续；首帧 ≤0.5°；P95 ≤16ms |
| 3 | 缩放不联动字号 | `selection-overlay.js:490-493` 只发 `{rect,fit}`；`resizeRect` 无字号 | 角手柄 `fontSize*=k`；边手柄 `fontSize*=sqrt(kx*ky)`；保持 fit=text | 64→96 框/字号同步 |
| 4 | 不能拉伸字形 | `text-layout-v4.js` 无 stretch；`text-bake.js:401` 只有 scaleY=1 | 新增 `stretchX/Y`；排版中心/字形/烘焙统一应用；8 手柄映射 | 边手柄 1.5× 时字形 x 拉伸 1.5× |
| 5 | 拖拽其他层消失 | `main.js:1106/1349` 传裸 `b.id`；`text-bake.js:480` 只比 `b.id` | `exclude:{layerId,boxId}`；`previewKey` 带层；回归测试 | 两层 b1 拖一层，另一层 alpha 不变 |
| 6 | 上/下弧无正向反向 | `ui.js:465-466` 朝向行仅 arch/ring；标签“朝外/朝内” | 弧线区加「正向/反向」segmented；映射 out/in；常显 | 切反向字形翻 180° |
| 7 | 没有上/下弧按钮 | 仅 `sel-text-layout` 下拉 `index.html:962` | 布局区加 5 个快捷 chip；上/下弧可点切换 | 按钮与下拉双向同步 |
| 8 | 拖点无实时虚线 | 参考线只在 `makeHit` 构建；`main.js` 拖拽不通知 overlay | 拖拽时用建议 layout 实时重绘虚线；文字重烘节流 | 拖动虚线连续跟随 |
| 9 | 同上 | 同上 | 同上 | 同上 |
| 10 | 交互不流畅 | 每次 pointermove 重烘/重建；无 rAF/capture | rAF 合并、预览层、松手落盘、缓存 measure | 旋转 P95≤16ms；布局拖拽≥50fps |
| 11 | 旧模板 | `text-layers.js:286-333` 旧风格 5 模板 | 换成 5 个 kind 模板；更新测试 | 5 模板 kind 一一对应 |
| 12 | 导出被安全拦截 | `exporter.js:30-38` 仅 `a.download` | Picker → 新标签/剪贴板 → 下载兜底；说明 `file://` | `file://` 可保存/打开 |
| 附 | 虚线穿字心 | 参考线用百分比/近似弧 | 从 glyph 中心生成路径；所有布局统一 | 虚线过每个字形中心 |

## 5. 关键管线

### 5.1 旋转

```
pointerdown(.h-rot) → startGesture(mode='rotate')
  record startPointer, startRotation, pointerId
  setPointerCapture
pointermove → rAF：
  delta = unwrap(current - start)
  rotation = normalize(startRotation + delta)
  if Shift: snap 15
  applyEl(transform only)
pointerup/cancel → releasePointerCapture, commit history
```

- 不重烘、不重建 DOM、不触发 layout guide。
- 角度小于阈值（如 2°）不写 history，避免点击产生撤销。
- 双击/触屏长按不参与。

### 5.2 缩放 + 伸缩

```
pointerdown(handle)
  kx = (w + hx*lx)/w, ky = (h + hy*ly)/h
  corner: 默认取 kx/ky；Shift 时取对角等比
  font = base * sqrt(kx*ky); stretch = base * kx/sqrt(kx*ky), ky/sqrt(kx*ky)
  rect = resizeRect(...)
  fit = 'text'  // 不设裁剪边界；内容越界时烘焙也强制 fit=text
  layout.radius *= sqrt(kx*ky) (ring only)
  clamp stretch 0.25..4
```

- 角手柄默认自由缩放，Shift 才等比；边手柄始终非等比。
- 边手柄允许非等比；字形拉伸由 `stretchX/Y` 承担。
- 缩放中不重烘；松手一次重烘 + 1 条历史。

### 5.3 虚线预览

```
pointermove(layout handle)
  proposal = merge(box.layout, patch)
  glyphs = textLayoutV4.layoutText({...box, layout: proposal}, measure)
  drawGuide(polyline through glyphs centers)
  throttled bake (rAF, e.g. 60ms) or release-only
```

- 参考线是**纯几何**，不依赖 GPU；拖动先看到线，文字可稍后。
- 所有布局都按 `glyph.line` 分组画中心线；环字用闭合路径。

## 6. 测试矩阵

| 类型 | 覆盖 | 工具 | 通过标准 |
| --- | --- | --- | --- |
| 纯函数 | 旋转 unwrap/360、缩放映射、stretch 公式 | `test-text-gesture.cjs` 扩展 | 角度误差 ≤1e-6；净缩放 = kx/ky |
| 排版 | 5 布局 glyph 中心、line 分组、stretch 包围盒 | `test-text-layout-v4.cjs` 扩展 | 中心误差 ≤0.01px@2048 |
| 合成 | 两层同 `b1` 排除只影响目标 | `test-text-bake-v3.cjs` 扩展 | 另一层 alpha 不变 |
| 模板 | 5 模板 kind/朝向 | `test-text-serialize.cjs` | 一一对应 |
| 静态 | 无 `layerbar`、按钮/朝向/线稿入口 | `test-layer-entry.cjs` | 断言全过 |
| 浏览器 | 360° 旋转、字号联动、拖拽消失、实时虚线、导出兜底 | CDP 脚本 | 10 分钟演示脚本全绿 |

## 7. 性能预算

| 场景 | P50 | P95 | 测量点 |
| --- | --- | --- | --- |
| 旋转 pointermove → 样式更新 | ≤4ms | ≤8ms | `performance.now()` |
| 布局拖拽虚线重绘 | ≤6ms | ≤12ms | 同上 |
| 缩放手势 | ≤8ms | ≤16ms | 同上 |
| 松手重烘（单框 2048 + EDT） | ≤8ms | ≤14ms | `bakeBox` 前后 |
| 导出 2048 | ≤1.5s | ≤3s | 导出按钮到 Blob |

## 8. 风险登记册

| # | 风险 | P | I | 触发 | 缓解 | 兜底 |
| --- | --- | --- | --- | --- | --- | --- |
| R1 | 旋转 pointer capture 在旧浏览器不支持 | 2 | 3 | 手势丢失 | feature detect + document listeners | 退回 document move |
| R2 | 边手柄拉伸导致字距/行距崩 | 3 | 3 | 文字重叠 | 限制 0.25..4；中心/边界同步 | 一键重置 stretch |
| R3 | 实时虚线计算卡顿 | 2 | 3 | 拖拽掉帧 | rAF + 只算几何；不重烘 | 拖拽只画线，松手落字 |
| R4 | 删除 layerbar 后线稿无入口 | 2 | 2 | 用户找不到 | 侧栏保留线稿 + L 快捷键 | 参数页按钮 |
| R5 | 导出 Picker 需要用户手势 | 3 | 3 | 异步后调用被拒 | 点击时先拿 handle | 新标签打开 |
| R6 | `file://` 剪贴板不可用 | 3 | 2 | 复制失败 | 先检测 API | 新标签/右键保存 |
| R7 | 旧模板/旧快照迁移 | 2 | 3 | 打开报错 | 只改新建模板；数据保留 | 回退默认模板 |
| R8 | 同 id 修复影响 preview | 3 | 3 | 拖拽预览失效 | 双条件 key + 回归 | 关闭 preview 走全量合成 |

## 9. DoD 与阶段门

通用 DoD：

- 代码有测试，测试可复现；
- 旧数据可迁移，不丢字段；
- 无死代码（layerbar/旧模板控件清理）；
- 文档同步 `README`/help；
- 手动演示脚本可复现。

阶段门：

| 阶段 | 必须通过 | 阻断 |
| --- | --- | --- |
| P0 | 顶栏无 layerbar；两层 b1 回归；旋转 360° | 任一失败 |
| P1 | 缩放字号/拉伸；实时虚线；P95 预算 | 拖拽掉帧/字距崩 |
| P2 | 5 按钮/朝向/模板/导出兜底 | 导出仍静默失败 |
| P3 | 12 条清单 + 10 分钟演示 | 任一阻断 |

## 10. 演示脚本（10 分钟）

| 时间 | 动作 | 预期 |
| --- | --- | --- |
| 0:00 | 刷新，指出顶栏 | 无四模式/四勾选 |
| 0:30 | 新建文本层，输入 | 实时上屏 |
| 1:00 | 拖顶部旋转点转 360° | 连续不跳，Shift 15° |
| 2:00 | 拖角手柄 1.5× | 框与字号一起变 |
| 3:00 | 拖边手柄横向 1.5× | 字形拉伸、框变宽 |
| 4:00 | 建第二层，两层都有 b1，拖第一层 | 第二层不消失 |
| 5:00 | 上弧线，切正向/反向 | 字形翻 180° |
| 5:30 | 点「下弧线」按钮 | 立即切换 |
| 6:00 | 拖弧顶/环半径 | 虚线实时跟随，穿字心 |
| 7:00 | 点 5 个模板 | 5 种布局 |
| 8:00 | `file://` 导出 | 新标签/复制/下载兜底可用 |
| 9:00 | 导出 2048 | 文字/材质与预览一致 |

## 11. 交付物

| 交付物 | 路径 | Owner |
| --- | --- | --- |
| 总册 | `plan/2026-11-25_文本框交互验收改进方案/00-master.md` | 主控 |
| 交互分册 | `01-interaction.md` | 交互 |
| 布局/UI 分册 | `02-layout-ui.md` | 前端/设计 |
| 渲染/导出分册 | `03-render-export.md` | 图形/平台 |
| 角色 | `roles.md` | 主控 |
| P0 任务卡 | `p0-task-cards.md` | 开发/QA |
| 实施状态（后续） | `实施状态.md` | 开发 |

## 12. 待确认（不阻塞 P0）

| # | 问题 | 默认建议 |
| --- | --- | --- |
| Q1 | 角手柄默认等比，Shift 锁定比例，是否反转为「默认自由、Shift 等比」？ | **默认自由，Shift 等比**（用户已确认） |
| Q2 | 边手柄字号取几何平均 `sqrt(kx*ky)` 是否接受？ | 接受；可用「重置伸缩」恢复 |
| Q3 | 删除整个 layerbar 还是只删四个勾选？ | **整块删除**；线稿移侧栏 |
| Q4 | 导出优先 Picker 还是直接新标签？ | Picker 可用时优先；`file://` 新标签 |
| Q5 | 模板内容用「徽章」还是保留示例长文本？ | 短文本「徽章」更容易看清布局 |

> 以上默认不阻塞 P0；若主控改选，先改总册再改分册。

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-25 | 首版：12 条验收问题 + 虚线穿字心，总册与三分册 |
