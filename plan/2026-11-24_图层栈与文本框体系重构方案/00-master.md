# 图层栈与文本框体系重构 · 总册（决策与契约）

> 版本：v1.0（2026-11-24）｜决策基线：Q1–Q8 沿用评审稿 v0.2；Q9=**素材与参数**；Q10–Q12 按建议。
> 标签约定：**【事实】** 已由源码/实测证实；**【决策】** 已锁定；**【建议】** 可评审推翻；**【待确认】** 见第 12 章。
> 冲突时以本册为准；分册只补细节，不改字段语义。本册只做设计，不改应用代码。

## 0. 一页结论

**现状本质（一句话）**：文本层是「一层 = 一条 `content` + 一套字体/材质 + 一条路径」的整层位图，定位靠 `anchor`，交互靠顶栏四模式切换；没有框、没有层内对象、没有全局撤销，图层与文本框都不具备「对象编辑」的最小前提。

**目标（一句话）**：把左列改成「图层 ｜ 素材与参数」标签页侧栏，把文本层改成「容器 + 多文本框」，让进入/选中/缩放/旋转/改字/撤销/导出形成一条闭环，且不破坏现有 SDF 与着色管线。

**落地顺序（单人，按 P0 卡顺序）**：

| 阶段 | 内容 | 预估 | 可独立验收 |
| --- | --- | --- | --- |
| P0-A | 契约 v3 + 迁移 + 框级烘焙/合成 + 框内多行排版（P0-2/3/4） | 5 人日 | 是（Node 测试 + 3 框可见） |
| P0-B | 全局撤销（含区域栈并入）（P0-1） | 1.5 人日 | 是（30 步往返） |
| P0-C | 标签页侧栏 + 图层栈 + 缩略图 + 进入/退出（P0-6） | 3 人日 | 是（进层后非同层不可命中） |
| P0-D | 选框覆盖层 + GPU 预览 + 属性面板 + 浮动条（P0-5/7/8） | 6 人日 | 是（全链路演示） |
| P0-E | 上弯弧/下弯弧 + 导出 2048 重烘 + 性能验收（P0-9） | 1.5 人日 | 是（导出与预览一致） |

> P0 总预估 **17 人日**；P1（其余 5 形状、多选组变换、吸附、就地编辑、缩略图增量）另计 8–10 人日；P2 见评审稿 §9。

---

## 1. 目标 / 非目标 / 成功标准

### 1.1 目标

| 编号 | 目标 | 用户可见结果 |
| --- | --- | --- |
| G1 | 左列成为 PPT 式标签页侧栏（`图层` ｜ `素材与参数`） | 打开页面默认看到图层缩略图栈；点「素材与参数」才看到原参数；一键收起为 24px 竖条，画布自动重取景 |
| G2 | 图层栈可进入/退出，进层后隔离编辑 | 点文本层卡片即进入；非同层元素变 35% 幽灵且点不中；Esc / 面包屑回整体视图 |
| G3 | 文本层支持多框，每框独立内容/字体/字号/材质/布局/变换 | 一层建 3 个框，各自拖动、缩放、旋转、改字，互不影响 |
| G4 | 框级选中与 PPT 式手柄 | 单击出虚线框 + 8 手柄 + 旋转柄；拖移/角缩放/边缩放/旋转/框选/多选全部可用 |
| G5 | 一处可达的字号/材质/字体/布局操作条 | 选中框后框上方出现浮动条；改字号/材质/布局即时生效 |
| G6 | 7 种 PPT 文字转换（P0 先交上弯/下弯） | 选「上弯弧」后字形真实弯曲，不是只换基线；强度/弧角可调 |
| G7 | 一切几何与样式操作可撤销 | `Ctrl+Z` 连续 30 步回到任意历史点；区域编辑也走同一栈 |

### 1.2 非目标

- **不做** 富文本（同框多字体/多颜色）——P2。
- **不做** 任意字体上传或字体文件引入——沿用系统字体栈。
- **不做** 3D 挤出文字，文本仍是 2D 光栅 + 材质光照。
- **不做** 文本层参与「整体」缩放——整体仍只缩放图案 + 底板。
- **不做** 文本轮廓转 SDF、不做框内表格/项目符号/段落缩进。
- **不做** 第四栏、不做画布浮层式图层面板（评审稿 Q4 已否决）。
- **不做** 旧版快照的完整多框回显——旧版只读 `boxes[0]` 并提示。

### 1.3 成功标准（同一基准样例）

基准样例：内置示例图案 + 圆形底座（边框 28）+ 1080×900 窗口 + 文本层 3 框（直排标题 / 上弯弧副标题 / 大数字）。

| 编号 | 判据（可测） |
| --- | --- |
| S1 | 3 框全部可见，框包围盒与字形包围盒中心偏差 ≤ 2px@1024；改字号只重烘该框（其余框 bake 计数不变） |
| S2 | 进层后 40 次随机点选非同层元素，误命中 0 次；退出后跨层点选恢复 |
| S3 | 拖拽单框 ≥ 50fps（1080p、12 框、核显基线机）；松手到合成完成 ≤ 200ms |
| S4 | 角缩放 100→200px 时字号读数同比变化 ±1px@2048；边缩放只改单轴；旋转 30° 读数 30±1° |
| S5 | `Ctrl+Z` 连续 30 步可逐步回退，第 31 步提示「已到最早」；重做 30 步可回到终态，JSON 逐字节一致（除时间戳） |
| S6 | 2048 导出与 1024 预览下采样后：alpha 最大差 ≤ 8/255，覆盖率差 ≤ 0.5%，形状目视无 1px 以上偏移 |
| S7 | 侧栏切页 ≤ 100ms 无白屏；收起→画布重取景 300ms 内完成，取景偏差 ≤ 2px |
| S8 | 全部 Node 套件（现有 + 新增 5 个）退出码 0；浏览器控制台无 error |

---

## 2. 总体架构

### 2.1 分层

```
┌──────────────────────── UI 层（index.html / ui.js / 新增 layer-stack.js / selection-overlay.js）────────────────────────┐
│ 标签页侧栏：图层栈（缩略图/显隐/锁定/拖排/重命名/进入） ｜ 素材与参数（原 details.sec 全量）                                │
│ 画布覆盖层：选框/手柄/旋转柄/框选/读数/参考线（DOM，不进 WebGL）                                                          │
│ 浮动操作条：字体/字号/材质/布局/填充/更多                                                                                  │
└───────────────────────────────────────────┬────────────────────────────────────────────────────────────────────────────┘
                                            │ handlers.onUiIntent(intent) / onTextOp(op)
┌───────────────────────────────────────────▼────────────────────────────────────────────────────────────────────────────┐
│ 控制层（main.js）                                                                                                         │
│  state.layerMode / textSelection / ui 唯一真源；applyTextOp 统一写入口；history 事务；烘焙/合成调度；导出编排                                          │
└───────────────────────────────────────────┬────────────────────────────────────────────────────────────────────────────┘
┌───────────────────────────────────────────▼────────────────────────────────────────────────────────────────────────────┐
│ 领域层（纯函数，可 Node 测）                                                                                              │
│  text-layers.js：v3 模型 + 迁移 + 夹紧                                                                                    │
│  text-layout.js：layoutInRect（多行/对齐/自动缩） + 原路径布字                                                            │
│  text-warp.js（新）：7 形状的字形级仿射（位置/旋转/纵向缩放），无位图重采样                                        │
│  text-bake.js：单框烘焙（框局部位图） + 所有层/框合成一张 atlas                                                              │
│  history.js（新）：快照事务 + 合并 + 上限                                                                                  │
│  layer-thumb.js（新）：按层缩略图（形状精确/材质近似）                                                                      │
└───────────────────────────────────────────┬────────────────────────────────────────────────────────────────────────────┘
┌───────────────────────────────────────────▼────────────────────────────────────────────────────────────────────────────┐
│ 渲染层（renderer.js / shader.js / index.html GLSL）                                                                       │
│  uPass=2 文本 Pass：R=遮罩 G=材质槽 B=高度 A=有无；单张 atlas + uPass=3 单框预览；纹理单元不新增                    │
└────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┘
```

### 2.2 关键设计决策

| # | 决策 | 选择 | 理由 |
| --- | --- | --- | --- |
| D1 | 侧栏形态 | 接管左列 340px，`图层` ｜ `素材与参数` 两页 | 评审稿 Q4 已否决画布浮层；三栏不变，零新增列 |
| D2 | 第二页名 | **素材与参数** | 源文件/AI 出图属「素材」，底座/材质/光照属「参数」；5 字在 340px 与 180px 最小宽下均放得下（实测 65px + 38px + 28px 收起键 ≈ 143px） |
| D3 | 图层状态真源 | 沿用现有 `{layerMode, textSelection}`；`activeLayerId/editScope` 只读派生 | 不新增第二份状态；顶栏与侧栏读写同一对字段，天然同步 |
| D4 | 文本数据 | 层 → `boxes[]`，每框自带 rect/rotation/scale/排版/外观 | 手柄必须作用在矩形上；一层多框是用户明确要求 |
| D5 | 烘焙单元 | **文本框**，不是图层 | 单框改字只重烘该框；层内合成只在变换/顺序变化时重跑 |
| D6 | 合成输出 | 所有可见层/框合成一张 RGBA，`uPass=2` 契约不变 | 不碰 SDF/着色主链；纹理单元不增 |
| D7 | 拖拽预览 | 活动框从 atlas 剔除，走独立预览 Filter + Sprite（同片元，仅 1 份实例） | 拖拽帧率由 GPU 决定；不再 CPU 逐像素重合成 |
| D8 | 形变位置 | 排版之后、光栅化之前：逐字形仿射（N13） | 不占 uniform、不进 GLSL；无位图重采样，字更锐利；导出与预览同函数 |
| D9 | 撤销模型 | 快照事务（before/after），不存像素 | 8 层 × 12 框的模型 < 40KB/步，30 步 < 2MB；实现简单、可覆盖批量操作 |
| D10 | 缩略图 | 文本层用 2D 形状精确 + 材质近似；图案/底板用隔离渲染 | 避免 8 个 Filter；56px 下材质近似不可辨；成本可控 |

### 2.3 运行时数据流（一次拖拽）

```
pointerdown(overlay) → 命中 box → begin('移动文本框')
  → pointermove: 改 box.rect.x/y（不写历史）→ preview 精灵 uniform 更新（GPU 画）
  → pointerup: commit('移动文本框') → 夹紧 → 标记该框 transform 脏
  → compositeAtlas()（只重采样变化框的 bbox）→ 上传 atlas
  → history.push(before, after) → 广播 ui 更新（面板读数/缩略图待刷新）
```

### 2.4 跨需求红线（不可破）

| # | 红线 | 本方案落点 |
| --- | --- | --- |
| 1 | 三栏结构不变：左 340px / 中画布 / 右快照 300px | 01 §2、§6.2；收起只缩本列，不覆盖画布 |
| 2 | 零构建、零新依赖、离线可用 | 全部原生 DOM/Canvas/WebGL；不引字体文件/UI 框架 |
| 3 | SDF 四通道、`uPass` 分流、预乘输出、Filter 只初始化一次 | 02 §4–6：只加 1 个预览 Filter（一次），不改主链 |
| 4 | WebGL1 / GLSL ES 1.00 / mediump；纹理单元 ≤10 | 02 §6.4：预览不新增 sampler；`diagnose` 实测 |
| 5 | 不新增 uniform 数组 | 形变在 CPU；仅加 1 个 mat3 + 2 float（02 §6.4 有降级） |
| 6 | 导出所见即所得：同一烘焙/合成/形变路径 | 02 §7、04 §5；选框/手柄/幽灵不入图 |
| 7 | 一切几何操作可撤销 | 05；P0-1 前置门禁 |

---

## 3. 数据契约（唯一真源）

### 3.1 TypeScript 接口

```ts
type LayerId = 'base' | 'pattern' | `t${number}`;
type EditScope = 'global' | 'layer';
type Tab = 'layers' | 'params';

interface UiState {
  tab: Tab;                        // 默认 'layers'
  collapsed: boolean;              // 默认 false；P0 宽度固定 340
  selectedBoxIds: string[];        // 仅 editScope='layer' 且活动层为文本层时非空
  textEditBoxId: string | null;    // P0 恒 null；P1 就地编辑用
}

/* 图层选择真源 = 现有 state.layerMode + state.textSelection（不新增第二份）：
 *   layerMode: 'pattern' | 'base' | 'group' | 'text'
 *   textSelection: 当前文本层 id（layerMode='text' 时消费；切走时保留，便于切回）
 * 以下两个是只读派生，供分册与 UI 统一口径： */
type ActiveLayerId = 'pattern' | 'base' | string | null;  // layerMode==='text' ? textSelection
                                                          // : layerMode==='group' ? null : layerMode
type EditScope = 'global' | 'layer';                      // layerMode==='group' ? 'global' : 'layer'

interface TextLayerV3 {
  _v: 3;
  type: 'text';
  id: string;                      // 't1'… 全局唯一
  name: string;                    // 空名回填「文本 N」
  visible: boolean;
  locked: boolean;
  z: number;                       // 文本层之间排序；10 起
  opacity: number;                 // 0..1，默认 1（层整体，不参与着色，仅合成）
  boxes: TextBoxV3[];
}

interface TextBoxV3 {
  id: string;                      // 'b1'… 层内唯一
  name?: string;
  z: number;                       // 层内排序，0 起
  visible: boolean;
  locked: boolean;
  // 几何（画布 UV；x/y 为未旋转矩形左上角）
  rect: { x: number; y: number; w: number; h: number };  // w/h > 0
  rotation: number;                // 度，绕矩形中心，(-180,180]
  scale: number;                   // 0.1..10，仅作等比拖拽基准；最终尺寸以 rect 为准
  // 排版（框内）
  content: string;                 // ≤200 码点
  font: string; weight: string;
  fontSize: number;                // px@2048，8..400
  letterSpacing: number;           // px@2048，-20..60
  lineHeight: number;              // 0.8..2.4
  align: 'left' | 'center' | 'right' | 'justify';
  valign: 'top' | 'middle' | 'bottom';   // 新增，默认 middle
  autoShrink: { on: boolean; minFontSize: number };
  overflow: 'shrink' | 'wrap' | 'clip' | 'allow';
  // 外观（形状级）
  fill: { type: 'solid'; color: string } | { type: 'gradient'; from: string; to: string; angle: number };
  stroke: { width: number; color: string };
  shadow: { blur: number; dx: number; dy: number; color: string; alpha: number };
  material: number;                // 0=跟随全局，1..6
  heightOffset: number;            // 0..1
  // 布局（形状级）
  layout: {
    kind: 'straight' | 'arc' | 'bezier'
        | 'archUp' | 'archDown' | 'wave'
        | 'trapezoid' | 'trapezoidInv' | 'chevronL' | 'chevronR';
    strength: number;              // 0..100
    arcAngle: number;              // 10..360，默认 60
    waveCount: 0.5 | 1 | 2;        // 默认 1
    skew: number;                  // 0..60，默认 25
    followCurve: boolean;          // 默认 true
    gridX: number; gridY: number;  // 固定 32×8，不进 UI
  };
  // 兼容镜像（只读，v3 渲染不读取；写入时同步，保证旧版可读）
  legacy?: {
    anchor?: { mode: 'center' | 'percent' | 'polar'; x?: number; y?: number; radius?: number; angleDeg?: number };
    arcRadius?: number;
    startAngle?: number; endAngle?: number;
    distribution?: string; orientation?: string; autoFlip?: boolean;
    path?: { points: [number, number][] } | null;
    layoutMode?: 'straight' | 'arc' | 'bezier';
  };
}

/** 写入协议：所有 UI 意图归一成一条 op，由 applyTextOp 统一夹紧/事务/重烘 */
type TextOp =
  | { t: 'box.add'; layerId: string; box: Partial<TextBoxV3> }
  | { t: 'box.del'; layerId: string; boxIds: string[] }
  | { t: 'box.patch'; layerId: string; boxId: string; patch: Partial<TextBoxV3>; level: 'transform' | 'shape' }
  | { t: 'box.reorder'; layerId: string; boxId: string; toIndex: number }
  | { t: 'layer.add'; preset?: Partial<TextLayerV3> }
  | { t: 'layer.del'; layerId: string }
  | { t: 'layer.patch'; layerId: string; patch: Partial<Pick<TextLayerV3, 'name' | 'visible' | 'locked' | 'z' | 'opacity'>> }
  | { t: 'layer.reorder'; layerId: string; toIndex: number }
  | { t: 'batch.patch'; layerId: string; boxIds: string[]; patch: Partial<TextBoxV3>; level: 'shape' }
  | { t: 'ui.select'; layerId?: LayerId; boxIds?: string[]; scope?: EditScope };
```

### 3.2 唯一编辑入口

- `applyTextOp(op)` 在 `main.js` 内：**夹紧 → 记录 before → 改模型 → 标脏 → 重烘/合成 → 广播 → commit**。
- UI 事件（`ui.js` / `layer-stack.js` / `selection-overlay.js`）只能 `handlers.onTextOp(op)`，禁止直接改 `state.textLayers`。
- `activeLayerId` / `editScope` 是只读派生（见 §3.1），不存进 `state`；`layerMode` 仍是真源，但只允许经 `setLayerMode(mode)` 修改（内部清选区、记历史、广播）。

### 3.3 约束表（校验失败一律 clamp，不 reject）

| 字段 | 约束 | 失败处理 |
| --- | --- | --- |
| `rect.x/y` | -1..2（允许出画布，Q7） | clamp 并 toast「已到画布边界」 |
| `rect.w/h` | 8px@2048（0.003906）..4.0 | clamp 到边界；负值取绝对值 |
| `rotation` | 归一化 (-180,180] | 取模归一 |
| `scale` | 0.1..10 | clamp |
| `fontSize` | 8..400 | clamp |
| `letterSpacing` | -20..60 | clamp |
| `lineHeight` | 0.8..2.4 | clamp |
| `content` | ≤200 码点 | 截断 + 提示「已截断到 200 字」 |
| `material` | 0..6 整数 | 四舍五入 + clamp |
| `heightOffset` | 0..1 | clamp |
| `layout.strength` | 0..100 | clamp |
| `layout.arcAngle` | 10..360 | clamp |
| `layout.waveCount` | 0.5 / 1 / 2 | 就近取（0.75→1，1.6→2） |
| `layout.skew` | 0..60 | clamp |
| `fill/stroke/shadow` 颜色 | `#rrggbb` | 非法回退默认色 |
| `boxes.length` | 1..12 | 新建超限拒绝并提示；删除到 0 保留空层 |
| `textLayers.length` | 1..8 | 超限拒绝并提示 |

### 3.4 迁移表（v2 → v3）

| 旧 | 新 | 规则 |
| --- | --- | --- |
| 层级 `content`/字体/材质/布局 | `boxes[0]` 同名字段 | 全部搬入首框；写入时把首框镜像回层字段（旧版可读），v3 渲染不读层字段 |
| `anchor` | `rect` 中心 + `legacy.anchor` | `resolveAnchor()` 得中心 `cx,cy`；直排：`w = clamp(0.9, Σem*fontSize/2048+0.04)`, `h = fontSize*lineHeight/2048*行数`（码点估算，不依赖 Canvas）；弧排：`w=h=2*arcRadius`；贝塞尔：`w=h=0.8`；rect 以中心反推左上角 |
| `layoutMode` | `layout.kind` | `straight/arc/bezier` 原样；其余新形状 `layoutMode='straight'` + `layout.kind=新形状` |
| `arcRadius` | `rect` 尺寸 + `legacy.arcRadius` | 写入时镜像 `min(w,h)/2`，渲染不读 |
| `startAngle/endAngle/distribution/orientation/autoFlip` | `legacy.*` | 原样保留；弧排渲染仍读这些（角度跨度/分布/朝向） |
| `path.points` | `legacy.path` | 原样保留；`layout.kind='bezier'` 时使用 |
| 无 `boxes` | 单框 | 迁移幂等：`_v===3` 不再迁移 |
| 旧版读 v3 | — | 只认 `boxes[0]`，UI 提示「该快照含多框，旧版仅显示首框」 |

---

## 4. 关键管线

### 4.1 进入 / 退出图层

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 点卡片 | `setLayerMode('text')` + `textSelection=id`，清空 `selectedBoxIds` | 锁定层：不进入，toast「已锁定」 |
| 2 | 幽灵化 | 底板/图案 sprite `alpha=0.35`；**进入文本层**时非活动文本层 `sa*=0.35`（仍是同一 atlas） | 导出 `ghost=false`，不把幽灵写进 PNG；图案/底板模式不改文本亮度 |
| 3 | 命中隔离 | 覆盖层只挂活动层 box 的命中块 | 活动层为空 → 只显示空白框选 |
| 4 | 参数页 | 只启用本层对应 sec，其余标题置灰 | 无对应 sec 时显示「本层无参数」 |
| 5 | 退出 | Esc（无选区）/ 面包屑「整体视图」 | 有选区时 Esc 先清选区；再按退出 |

### 4.2 改框属性（形状级 vs 变换级）

| 输入 | 判定 | 动作 | 预算 |
| --- | --- | --- | --- |
| 内容/字体/字号/字重/字距/行高/对齐/填充/描边/阴影/材质/布局/rect.w/h | `shape`（rect.w/h 也重烘，因为字号随框缩放） | 只重烘该框 → 重合成该层 → 上传 | 烘焙 ≤6ms/框，合成 ≤8ms/层 |
| rect.x/y、rotation、scale、z、visible、locked | `transform` | 只重合成该层（框位图复用） | ≤8ms/层 |
| 层 name/visible/locked/z/opacity | 层级 | 重合成全部可见文本层（或只重排） | ≤20ms |

> 注意：`rect.w/h` 改变会改变框内可用宽度与 autoShrink 结果，故归 `shape`；手柄拖拽期间用它预览，松手才重烘一次。

### 4.3 合成 / 上传

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 取所有可见层的框，按（层 z, 框 z）升序 | 隐藏框不参与；锁定框仍参与（锁定只禁编辑） | 空层 → 合成图全透明 |
| 2 | 逐框算目标 AABB | 旋转矩形 AABB，扩 2px 余量 | 越界允许，画布外自然裁掉 |
| 3 | 逐像素逆变换采样 | 采样框位图 R/A，双线性；`sa>0` 才写 | 采样越界跳过 |
| 4 | over 合成 | `outR=sa+outR*(1-sa)`；`outG=slot`、`outB=height` | 最上层贡献材质（Q5） |
| 5 | 上传 | `Texture.fromBuffer` 1024 RGBA NPM；签名未变则复用 | 失败 toast + 保留旧纹理 |

### 4.4 拖拽预览（GPU）

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 拖拽开始 | 该框从 atlas 剔除（只重合成一次，~4ms） | 剔除失败 → 退回 CPU 全量合成 |
| 2 | 创建/复用预览 | `previewFilter` + `previewSprite` 初始化时各建 1 份，永不重建 | Filter 创建失败 → CPU 合成兜底 |
| 3 | 每帧 | 只改 `uViewScale/uViewOffset` 与 `uTextOn`；纹理不动 | 掉帧 → 降为 30fps 节流 |
| 4 | 松手 | 合回 atlas（120ms 防抖），移除预览 | 合成超时 200ms → 提示「合成较慢」 |

### 4.5 导出

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 逐层逐框重烘 | 框位图分辨率按导出 res，**不再 `min(1024,res)`** | 单框失败 → 跳过该框 + 日志 |
| 2 | 形变 | 与预览同一 `text-warp` 参数，网格按 res 等比加密 | 形变异常 → 回退直排 |
| 3 | 合成 | 每层合成到 2048 累加器；逐框释放位图 | 峰值 >64MB → 降到 1024 并提示 |
| 4 | 上传/渲染 | 复用 `exportTextFilter`；`uTextOn` 按实际 | 失败 → 中止导出并 toast |

### 4.6 缩略图

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 触发 | 内容签名变化 → 300ms 防抖；拖动中不画 | 队列满 → 只画活动层 |
| 2 | 文本层 | 2D 合成：框位图 mask × 层填充色，按 z 叠加，128×128 | 位图缺失 → 占位灰块 |
| 3 | 图案/底板 | `renderer.captureThumbnail` 的隔离版：仅目标 sprite 渲染到 128 RT | 失败 → 上次位图 |
| 4 | 缓存 | 键 = 层内容签名；LRU 8 项 | 内存 >8MB → 清最旧 |

---

## 5. 逐项落地（对应评审稿 A–E）

### 5.1 需求 A：图层栈侧栏

**目标**：左列标签页 + 缩略图栈 + 进入/退出。

**现状（【事实】）**：左列是单个 `<aside class="panel" id="panel">`（`index.html:618`），内部 9 个 `<details class="sec">`；顶栏四模式按钮在 `index.html:601-613`；收起实现为 `display:none`（`css/style.css:100`、`js/ui.js:1118-1134`）；图层管理靠 `sel-text-layer` 下拉 + ↑↓ 按钮（`index.html:818-827`、`js/ui.js:373-482`）。

**改动**：见 `01-layer-stack.md`。要点：标签行 40px + 内容区；`图层` 页卡片栈；`素材与参数` 页保留原 sec 顺序；收起为 24px 轨道并 `fit()`；`localStorage` 存 `{tab,collapsed,width}`；卡片支持拖排/双击改名/眼睛/锁/右键菜单；`sel-text-layer` 与 ↑↓ 整体移除（快捷键保留）。

**验收**：S2、S7；`图层` 页 10 张卡片（底板+图案+8 文本）滚动 60fps；进层/退出 40 次误命中 0。

### 5.2 需求 B：文本容器 + 多框

**目标**：层 → `boxes[]`，每框独立。

**现状（【事实】）**：`textLayers` 一层一条 `content`；`TEXT_MAX=6`（`js/main.js:298`）；烘焙整层 1024²（`js/text-bake.js:116-166`）；合成逐层全图 1M 像素（`:224-262`）；`SHAPE_KEYS` 只含层级字段（`js/text-layers.js:14-17`）。

**改动**：见 `02-text-multibox.md`。要点：v3 契约 + 迁移；`layoutInRect` 多行；单框烘焙；bbox 合成；GPU 预览；上限 8 层/12 框/24 全局框。

**验收**：S1、S3、S4；单框重烘 ≤6ms；12 框拖拽 ≥50fps。

### 5.3 需求 C：选中框与变换

**目标**：PPT 式选框/手柄/拖移/多选。

**现状（【事实】）**：画布只有整层拖拽（`js/main.js:597-608`），无任何框级命中/覆盖层；相机在 `js/renderer.js:252-260`，屏幕→UV 在 `:461-466`。

**改动**：见 `03-selection-overlay.md`。要点：DOM 覆盖层；每框一个命中块；8 手柄 + 旋转柄；框选；多选 P0 只移动/删除/批量样式；坐标每帧写 `matrix3d`。

**验收**：S2、S4；手柄 8px 命中 ±2px；旋转 15° 吸附。

### 5.4 需求 D：操作条 + 属性分组

**目标**：字号/材质/字体/布局一处可达。

**现状（【事实】）**：所有文本控件挤在 `文本图层` sec（`index.html:814-930`），无浮动条；`updateTextPanel` 全量刷新（`js/ui.js:373-482`）。

**改动**：见 `01-layer-stack.md` §7 与 `03-selection-overlay.md` §6。要点：浮动条 6 项；多选混合值显示「—」；面板 `文本框属性` 分组按选中框渲染；数值/滑块提交语义沿用 `text-commit`。

**验收**：单框改 5 项参数 → 预览更新 ≤100ms；多选批量改材质 3 框一致。

### 5.5 需求 E：布局形状

**目标**：7 种 PPT 转换 + 保留原 3 模式。

**现状（【事实】）**：只有 `straight/arc/bezier`（`js/text-layout.js:97-177`），无网格形变；`buildPath` 在 `js/text-bake.js:22-36`。

**改动**：见 `04-text-warp.md`。要点：`layout.kind` 统一；字形级仿射（N13）；上弯/下弯 P0；互斥规则；非法值回退。

**验收**：7 形状几何断言 + 视觉样例；2048/1024 形状偏差 ≤1px。

---

## 6. 测试矩阵

| 类型 | 覆盖 | 工具/命令 | 通过标准（数字） | 频率 |
| --- | --- | --- | --- | --- |
| 单元 | v3 迁移、夹紧、1:1 未知字段 | `node test-text-schema-v3.cjs` | 断言 ≥ 40 条全过；旧 v2 快照迁移后 `boxes.length===1` | 每次改 text-layers |
| 单元 | 框内多行/对齐/自动缩 | `node test-text-layout-rect.cjs` | 3 段 30 字换行数正确；autoShrink 后总高 ≤rect.h | 每次改 layout |
| 单元 | 形变场无 NaN/端点/对称 | `node test-text-warp.cjs` | P0 3 形状 ×100 采样；P1 扩到 7 形状；`strength=0` 与直排误差 ≤1e-6 | 每次改 warp |
| 单元 | 框级烘焙/合成通道 | `node test-text-bake-v3.cjs` | 2 框互不影响；G=槽、B=高度、A=有无；`excludeBoxId` 后该区 alpha=0 | 每次改 bake |
| 单元 | 撤销事务/合并/上限 | `node test-history.cjs` | 30 步往返 JSON 相等；第 31 步淘汰最旧；分支清空 redo | 每次改 history |
| 回归 | 现有 9 套件 | `node test-text-*.cjs`、`node test-base-sdf.cjs` 等 | 退出码 0 | 每次提交 |
| 视觉 | 预览 vs 导出 | `test/text-parity.html`（浏览器，零依赖） | 下采样后 alpha 最大差 ≤8/255；覆盖率差 ≤0.5% | 每个 P0 卡 |
| 性能 | 12 框拖拽 / 合成 / 烘焙 | `test/text-perf.html` | P50/P95 达第 7 章；P95 超 1.2× 判失败 | 每个阶段门 |
| 交互 | 误命中 / 手柄 / 快捷键 | 手工清单（40 次点选、20 次拖拽） | 误命中 0；手柄误差 ±2px；快捷键全可达 | 阶段门 |

---

## 7. 性能预算

| 场景 | P50 目标 | P95 目标 | 测量点 | 当前基线 |
| --- | --- | --- | --- | --- |
| 单框拖拽（12 框，1080p） | ≥60fps | ≥50fps | `requestAnimationFrame` 1s 窗口 | 现有无框级路径；P0-9 首测回填，未测不放行 |
| 单框重烘（中文 30 字） | ≤4ms | ≤6ms | `performance.now()` 包 `bakeBox` | 整层烘焙 1024 现约 8–14ms；P0-9 首测回填 |
| 单层合成（12 框） | ≤6ms | ≤8ms | 包 `compositeAtlas` | 现有整层 1M 像素逐点；P0-9 首测回填 |
| 松手到完成 | ≤120ms | ≤200ms | pointerup → 纹理上传完 | P0-9 首测回填 |
| 10 张卡片缩略图全量 | ≤40ms | ≤60ms | 包批量任务 | P0-9 首测回填 |
| 侧栏切页 | ≤50ms | ≤100ms | 点击 → 下一帧 | P0-9 首测回填 |
| 收起→重取景 | ≤200ms | ≤300ms | 点击 → `fit()` 完成 | P0-9 首测回填 |
| 导出 2048（3 框） | ≤1.2s | ≤1.8s | 点导出 → PNG blob | P0-9 首测回填 |
| 内存峰值 | ≤48MB | ≤64MB | `performance.memory` / 手算 | P0-9 首测回填 |

**判定规则**：P95 超目标 1.2 倍即阶段门失败；失败先降级（预览 30fps / 导出 1024），再定位。基线机 = Intel Ultra 5 125H 核显 + 1080p 窗口；每次记录浏览器版本与 `diagnose().caps`。

---

## 8. 风险登记册

| 编号 | 风险 | P | I | 分 | 触发信号 | 缓解 | 兜底 | Owner |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| R1 | 逐框 CPU 合成成瓶颈 | 中 | 高 | 6 | 12 框拖拽 <45fps | 预览走 GPU；合成只在松手；bbox 循环 | 降 1024→768 合成 | 渲染 |
| R2 | 预览层 z 序瞬态错误（活动框盖住更高 z 框） | 高 | 低 | 3 | 同层重叠框拖拽时遮挡翻转 | 拖拽期最多 200ms；松手立即合回 | 拖拽期隐藏更高 z 框轮廓提示 | 渲染 |
| R3 | 覆盖层与画布坐标漂移 | 中 | 高 | 6 | 快速缩放/resize 后选框偏移 >2px | 每帧写同一矩阵；resize 重算；`transitionend` 重算 | 临时隐藏覆盖层 1 帧 | 交互 |
| R4 | 导出内存峰值 | 中 | 中 | 4 | 24 框 @2048 导出 OOM/卡顿 | 逐框烘焙即释放；峰值监控 | 自动降 1024 + 提示 | 导出 |
| R5 | 旧快照降级显示异常 | 中 | 中 | 4 | 旧版打开多框快照只显示首框 | 明确提示 + 只读保护；不静默丢数据 | 提供「另存为新版」按钮 | 数据 |
| R6 | 形变与弧排叠加 | 低 | 中 | 2 | 字形双重扭曲 | UI 互斥，选一个清另一个 | 迁移时清空 | 交互 |
| R7 | 无撤销直接上线 | 低 | 高 | 3 | 误操作不可恢复 | P0-B 前置门禁 | 阶段门阻断 | 主控 |
| R8 | 双入口状态不同步 | 中 | 中 | 4 | 顶栏与侧栏选中不一致 | 单一 `state.ui`；变更广播 | 每次渲染前对账 | 前端 |
| R9 | 侧栏过渡期命中错位 | 中 | 中 | 4 | 180ms 内点击命中偏移 | 过渡期禁用命中/手柄 | 过渡结束统一重算 | 交互 |
| R10 | 快捷键被浏览器占用 | 高 | 低 | 3 | Ctrl+1 切了浏览器标签 | 改用 Alt+1/2、Alt+0、Ctrl+Alt+D | 面板按钮始终可达 | 交互 |
| R11 | G 通道材质在框边界被线性插值 | 中 | 低 | 2 | 不同材质框紧贴时出现 ≤1px 色边 | 每框 G/B 为常量；合成按像素写；边界只影响 1 texel | 单 sampler 无法逐通道 NEAREST；P0 接受，P1 用 2× atlas 或独立 NEAREST 贴图 | 渲染 |
| R12 | 缩略图重绘拖慢主线程 | 中 | 中 | 4 | 拖动滑块掉帧 | 300ms 防抖 + 拖动期不画 + 预算 8ms | 只画活动层 | 前端 |

---

## 9. DoD 与阶段门

### 9.1 通用 DoD

- [ ] 每个任务有可复现命令/截图；Node 套件退出码 0。
- [ ] 新字段有迁移用例；旧快照可读、不静默丢数据。
- [ ] 无死代码：`sel-text-layer`、`btn-text-up/down`、旧 `layerMode` 赋值路径全部移除或标注只读。
- [ ] 文档同步：本册 §3 契约与实现一致；分册改动记录更新。
- [ ] 性能打点存在且纳入验收；P95 超标有记录。
- [ ] 导出与预览走同一 `bakeBox + warp + composite` 代码路径。

### 9.2 阶段门

| 门 | 必须通过 | 阻断条件 | 签字 |
| --- | --- | --- | --- |
| G0 方案评审 | 本册 + 五分册通过；Q9–Q12 落定 | 任一契约字段仍有歧义 | 主控 |
| G1 数据/渲染 | S1、S3；`test-text-schema-v3` / `layout-rect` / `text-bake-v3` 全绿 | 单框重烘 >8ms 或合成 >12ms | 渲染 + 主控 |
| G2 侧栏/选框 | S2、S4、S7；误命中 0 | 进层隔离失效或坐标漂移 >2px | 交互 + 主控 |
| G3 撤销/导出/性能 | S5、S6；`test-history` / `text-warp` 全绿；P95 全部达标 | 30 步往返不一致或导出偏差超限 | 主控 |
| P0 退出 | 10 分钟演示脚本一次通过 | 任一 S 项失败 | 主控 |

---

## 10. 演示脚本（10 分钟）

| 时间 | 动作 | 预期 | 失败兜底 |
| --- | --- | --- | --- |
| 0:00 | 打开页面 | 默认 `图层` 页，3 层卡片可见，画布正常 | 刷新；看控制台 |
| 0:30 | 点「素材与参数」再点回 | 切页 ≤100ms，无白屏；滚动位置各自保留 | 检查 tab 状态 |
| 1:00 | 点文本层卡片进入 | 非同层变 35% 幽灵；面包屑出现 | 检查 `editScope` |
| 1:30 | 点画布 3 个框 | 逐个出虚线框 + 8 手柄 | 检查命中块 |
| 2:30 | 拖角缩放第 1 框到 2× | 字号同步变大；读数 `W×H` 更新 | 检查 rect.w 与 fontSize |
| 3:30 | 旋转第 2 框 30° | 角度读数 30±1°；Shift 吸附 15° | 检查 rotation |
| 4:30 | 双击第 3 框改字 | P0：聚焦素材页内容框；输入后 Enter 生效 | 检查 commit |
| 5:30 | 浮动条改材质/字号 | 即时生效；面板同步 | 检查广播 |
| 6:30 | 布局切「上弯弧」 | 字形真实弯曲；强度滑块生效 | 检查 warp |
| 7:30 | 连续 Ctrl+Z 5 次 | 逐步回退到布局前；再 Ctrl+Y 5 次复原 | 检查历史栈 |
| 8:30 | 收起侧栏 | 24px 轨道；画布重取景 300ms 内 | 检查 fit |
| 9:00 | 导出 2048 PNG | 与预览一致；无选框/手柄 | 对比叠图 |
| 9:40 | 打开旧 v2 快照 | 单框显示 + 提示「旧版仅显示首框」 | 检查迁移 |

---

## 11. 交付物清单

| 交付物 | 计划路径 | 验收 |
| --- | --- | --- |
| 侧栏与图层栈 | `index.html`、`css/style.css`、`js/ui.js`、新增 `js/layer-stack.js` | G2 |
| 缩略图 | 新增 `js/layer-thumb.js`、`js/renderer.js` 扩展 | 10 张卡片 ≤60ms |
| 多框模型 | `js/text-layers.js`、`js/text-bake.js`、`js/text-layout.js` | G1 |
| 选框覆盖层 | 新增 `js/selection-overlay.js`、`js/renderer.js` 视图矩阵 | G2 |
| 形变 | 新增 `js/text-warp.js` | G3 |
| 撤销 | 新增 `js/history.js`、`js/main.js` 接入 | G3 |
| 导出 | `js/exporter.js` | S6 |
| 测试 | 新增 `test-text-schema-v3.cjs`、`test-text-layout-rect.cjs`、`test-text-bake-v3.cjs`、`test-text-warp.cjs`、`test-history.cjs`、`test/text-parity.html`、`test/text-perf.html` | 全绿 |

---

## 12. 决议与待确认

### 12.1 已定

| 编号 | 问题 | 决议 |
| --- | --- | --- |
| Q1 | 全局撤销 | P0 前置门禁，≥30 步，覆盖图层增删排序/框变换/字体材质布局/批量 |
| Q2 | 文本层上限 | 8 层（`TEXT_MAX=6` → 8；合成图合并所有层，无着色器槽位约束） |
| Q3 | 合成图分辨率 | 1024 基准，超预算升 2048（实现口径见 N14：P0 固定 1024，P1 实测后决定） |
| Q4 | 侧栏位置 | PPT 式标签页侧栏，接管左列 340px |
| Q5 | 每框材质 | 0..6 材质槽，合成时逐像素取最上层框 |
| Q6 | 框内富文本 | P2 |
| Q7 | 框拖出画布 | 允许越界 + 选框变红 + 导出按实际裁切 |
| Q8 | 旋转默认 | 自由角度，Shift 吸附 15° |
| Q9 | 第二页名 | **素材与参数** |
| Q10 | 侧栏宽度拖拽 | P1；P0 固定 340px |
| Q11 | 快照并入标签页 | 保持独立 |
| Q12 | 保留顶栏 layerbar | 保留，双向同步 |

### 12.2 本方案新增、按建议默认执行（可推翻）

| 编号 | 问题 | 默认 | 推翻影响 |
| --- | --- | --- | --- |
| N1 | 快捷键冲突 | `Alt+1/2` 切页、`Alt+0` 收起、`Ctrl+Alt+D` 复制框 | 仅改键位表 |
| N2 | 状态真源 | 沿用 `{layerMode, textSelection}`；`activeLayerId/editScope` 只读派生 | 仅改映射函数，不动顶栏语义 |
| N3 | 框内多行 | P0 支持直排多行 + `valign` | 不支持则文本框退化单行，G3 不成立 |
| N4 | rect 权威 | `rect` 唯一；旧 `arcRadius/anchor` 只读镜像 | 若坚持旧参数权威，需双写冲突规则 |
| N5 | 预览 z 序 | 拖拽期活动框置顶，松手合回 | 若要求严格 z 序，需 3 段 atlas 合成，成本 +1 人日 |
| N6 | 导出分辨率 | 逐框按导出 res 重烘，峰值 ≤64MB | 维持 1024 则 2048 导出文字发虚，S6 需放宽 |
| N7 | 缩略图 | 文本层形状精确/材质近似 | 要完全一致需 GPU 隔离，成本 +0.5 人日 |
| N8 | 撤销合并 | 区域栈并入全局，区域按钮委托全局 | 保持两套则 Ctrl+Z 语义分裂 |
| N9 | 多选变换 | P0 移动/删除/复制/批量样式；组缩放旋转 P1 | P0 做组变换 +2 人日 |
| N10 | 就地编辑 | P0 双击聚焦面板内容框；覆盖层 textarea P1 | P0 做需处理 IME + 旋转框，+1.5 人日 |
| N11 | 锁定/隐藏规则 | 锁定不可进入；隐藏可进入但画布不命中 | 语义相反会误操作 |
| N12 | a11y | 列表 roving tabindex + aria-selected + 拖排替代键 | 不做则键盘用户无法排序 |
| N13 | 7 形状实现方式 | 字形级仿射（位置/旋转/纵向缩放），不做整框位图重采样 | 改用网格引擎 +1.5 人日；字段与公式已预留 |
| N14 | Q3「超预算升 2048」的触发条件 | P0 固定 1024；超预算先降预览质量；P1 实测后再定高倍缩放升 2048 | 若 P0 必须升 2048，合成成本 ×4，需重排性能预算 |

### 12.3 仍需主控一句话确认（不阻塞开工）

1. **N13 形变方式**：是否接受「字形级仿射」而非整框位图网格？（默认接受，见 04 §8）
2. **N5 预览 z 序**是否接受「拖拽期活动框临时置顶」？（默认接受）
3. **N10 就地编辑**是否确认 P1？（默认 P1，P0 用面板输入）
4. **N4 rect 权威**是否确认旧 `arcRadius` 只读？（默认确认）

> 以上四项不回答也可按默认开工；回答后只改对应分册，不影响其它章。
