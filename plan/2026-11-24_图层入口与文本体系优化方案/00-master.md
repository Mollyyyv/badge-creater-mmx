# 徽章工作台 · 图层入口与文本体系优化 完整解决方案（总册）

> 版本：v1.0（2026-11-24）
> 决策基线：主控已确认需求 1/2/3/4（含 ①②③④⑤），技术选型见 §2.2
> 适用仓库：`C:\Users\mumuxi\Desktop\徽章生成器-伪3D`（PixiJS v7 Filter + Canvas2D 文本烘焙，无构建、`file://` 可开）
> 文档关系：本册是唯一真源；各分册只补充细节，不得修改本册字段语义

## 0. 一页结论

**现状本质**：图层入口被顶栏 `layerbar` 与侧栏图层栈重复表达；底板/图案的调试卡片被放在「素材与参数」页，与「图层」页割裂；文本层虽然已有 v3 框模型和选框，但「新建即输入」没有焦点、「实时显示」被提交状态机拦住、填色在烘焙时被丢弃、法线只来自字面遮罩边缘、材质 LUT 在无区域图时回落白纹理、字体只有 6 个系统项。

**目标**：入口收敛到侧栏；参数跟着图层走（悬停「参数调试」展开）；文本框达到 PPT 级最小交互（整框旋转、右键简易栏、侧栏双向同步、新建即输入并实时上屏）；文本材质与图案层同一套光照/材质语义；字体库覆盖楷/隶/行与西文展示体。

**落地顺序**：P0 入口与止血 4 人日 → P1 文本交互 5 人日 → P2 材质完整化 + 字体库 6 人日 → 收口 2 人日，共 **17 人日**（2 人并行约 9 个工作日）。

## 1. 目标、非目标与成功标准

### 1.1 目标

| # | 目标 | 用户可见结果 |
| --- | --- | --- |
| G1 | 删除顶栏四模式按钮，图层入口只保留侧栏 | 顶栏不再出现「图案层/底板层/整体/文本」；点侧栏任一层卡片即进入该层 |
| G2 | 底板层参数迁到图层侧「底板层」处 | 悬停底板卡片出现「参数调试」，点击在侧栏展开原「底座图层」全部参数 |
| G3 | 图案层与 G2 一致 | 悬停图案卡片出现「参数调试」，展开构图/区域填色/区域/材质/纹路 |
| G4 | 新建文本框自动聚焦，输入实时上屏 | 点「＋文本框」后光标已在输入框，键入即见字，无需按 Enter |
| G5 | 选中文本框出现整框旋转 | 顶部旋转手柄/右键旋转项可整体旋转，文字不重排、不挤压 |
| G6 | 右键文本框弹出简易操作栏 | 栏内字体/字号/材质/布局四项可直接改，改完画布立即变 |
| G7 | 简易栏与侧栏同一份参数 | 任一侧修改，另一侧 ≤2 帧同步，不互相覆盖 |
| G8 | 文本材质与图案层一致 | 同一材质槽下，文字与图案的高光/金属感一致；填色/渐变真正生效 |
| G9 | 字体库扩充 | 字体下拉 ≥20 项、分 4 组；楷书/隶书/行书与西文展示体可用，加载失败自动回退 |

### 1.2 非目标

- **不做** 3D 旋转/透视预览（渲染仍是正交俯视 + 高度场）。
- **不做** 图层跨类型拖拽排序（文本层之间拖拽保留现状）。
- **不做** 用户自定义字体上传与字体市场。
- **不做** 富文本（同一文本框内多字号/多颜色段落）。
- **不做** 顶栏整体重设计（除删除四模式按钮外不动导出/快照区）。
- **不做** 触屏长按唤出右键菜单（P2 可选项，默认不做）。
- **不做** 内置隶书字体文件（默认走系统栈，见 §12 Q3）。

### 1.3 成功标准（同一基准：内置示例 SVG + 3 个文本框）

| # | 判据 | 数值 |
| --- | --- | --- |
| S1 | 顶栏四模式按钮 | DOM 中 `#layer-mode-seg` 数量 = 0；4 种模式均可从侧栏 ≤2 次点击进入 |
| S2 | 参数调试抽屉 | 悬停底板/图案卡显示按钮；点击后对应 `<details>` 出现在侧栏抽屉；打开耗时 ≤16ms，SDF 重建计数 +0 |
| S3 | 新建即输入 | 点「＋文本框」后 ≤200ms `#text-content` 获得焦点且内容全选 |
| S4 | 实时上屏 | 输入 5 个汉字，末字到画布像素更新 ≤120ms（P95） |
| S5 | 整框旋转 | 旋转 30° 后 `glyphSig` 与旋转前逐字相同；角度读数误差 ≤0.5° |
| S6 | 右键简易栏 | 右键后 ≤16ms 出现；4 项控件均能改变渲染；与侧栏值差 = 0 |
| S7 | 文本材质 | 同一文本 3 材质槽 + 3 填色：预览 vs 导出 SSIM ≥0.98、平均 ΔE00 ≤2；文字内部亮度标准差 ≥ 图案同材质的 80% |
| S8 | 字体 | 下拉 ≥20 项、4 个 `optgroup`；系统楷/隶/行在 Windows/macOS 至少各命中 1 个；内置字体加载失败时回退 ≤300ms 并只提示 1 次 |

## 2. 总体架构

### 2.1 分层

```
┌─ 顶栏 topbar ──────────────────────────────── 导出 / 快照 / 线稿预览（无模式按钮）
├─ layerbar ────────────────────────────────── 线稿预览 · 全局显隐 · 提示
├─ main ──────────────────────────────────────
│   ├─ 侧栏「图层」pane-layers
│   │    ├─ layer-toolbar（＋文本层 / ＋文本框 / 复制 / 删除）
│   │    ├─ layer-list（layer-stack.js 渲染，rAF 合并）
│   │    │    ├─ 整体卡（虚拟 group）
│   │    │    ├─ 底板卡  ──hover──▶ [参数调试]
│   │    │    ├─ 图案卡  ──hover──▶ [参数调试]
│   │    │    └─ 文本卡 ×N ─hover──▶ [参数调试]
│   │    └─ params-drawer（稳定 DOM，承载被迁移的 <details> 节点）
│   ├─ 侧栏「素材与参数」pane-params（源文件 / AI / 光源 / 立体参数 / 预览调试）
│   └─ 画布 stage
│        ├─ Pixi 三张 Sprite/Filter（base / pattern / text）
│        └─ sel-overlay（selection-overlay.js）
│             ├─ 命中块 + 8 缩放手柄 + 旋转手柄
│             ├─ 右键简易操作栏（新增）
│             └─ 实时输入焦点（侧栏 textarea；画布内联为 P2 备选）
└─ 模型 / 渲染（main.js → text-bake.js → renderer.js → 片元 uPass=2）
```

### 2.2 关键设计决策

| # | 决策 | 选择 | 理由 |
| --- | --- | --- | --- |
| D1 | 「参数调试」展开位置 | 侧栏「图层」页底部**固定抽屉**，不内联到卡片 | `layer-stack.js:196-225` 每次状态变化都用 `innerHTML=''` 重渲染卡片；内联挂载会在拖滑块时销毁节点、丢焦点。抽屉是稳定 DOM，迁移节点即可 |
| D2 | 「整体」模式入口 | 图层栈顶部新增虚拟「整体」卡 | 需求要求入口只在侧栏；只留快捷键会让「整体缩放」在 UI 上不可达 |
| D3 | 文本属性卡归属 | 与底板/图案一致：迁入图层抽屉（素材页不再有「文本框属性」） | 新建文本框后要立刻输入；若属性在另一页签，聚焦会强制跳页。迁移后 ③ 的「同一份参数」也只有一个物理位置 |
| D4 | 实时输入的提交模型 | 输入事件 80ms 防抖走**无历史预览**；Enter/失焦走**一次历史提交** | 既要实时上屏，又不能每敲一个字生成一条撤销。预览允许空串（删空即消失），提交仍走 `text-commit` 校验与提示 |
| D5 | 右键简易栏形态 | 真实控件（select / number），不是「跳转到侧栏」按钮 | 现状 `selection-overlay.js:100-107` 只做 `focus()+scrollIntoView`；需求②要求「可以实现简易操作」，必须直接写模型 |
| D6 | 文本材质实现 | 距离场法线 + 填色颜色贴图 + 材质 LUT 兜底 | 现状填色被 `text-bake.js:397` 丢弃、法线只看边缘 `index.html:514-522`、无区域图时 LUT=WHITE（`main.js:1301`）。三者叠加导致「材质没真正实现」 |
| D7 | 字体交付 | 系统字体栈优先 + OFL 西文/中文艺术字体按需内置 | `file://` 下 Chrome 对 `@font-face` 跨源加载敏感；系统栈零成本、保证可用；内置字体作为增强，失败自动回退 |
| D8 | 旋转语义 | **刚性整框旋转**：只在合成阶段旋转位图，不重排字形 | 这是「防止文字之间挤压变形」的正确模型；现状已如此（`text-bake.js:463-466`），交付重点是让入口可发现、支持多选绕组心旋转，并用测试锁住「旋转不改字形签名」 |

### 2.3 运行时数据流（一次文本框参数改动）

```
用户操作（侧栏滑块 / 右键菜单 / 画布手柄）
  → handlers.onSetTextParam(layerId, key, value)            main.js:1998
  → setTextParam：写 TextBoxV3 + clampBox/clampLayer        main.js:698-777
      ├─ 形状级 key → refreshBox()（bakeBox + EDT + 降采样）  main.js:353-376
      └─ 变换级 key → 只清 textAtlas（rotation/material/heightOffset）
  → syncLayerMirror(l) → syncTextPass() → rebuildAtlas()     main.js:406-417
  → renderer.setTextTexture(atlas) / setTextColorTexture()   renderer.js:344-363
  → sync() → 片元 uPass=2 重绘
  → ui.updateTextPanel()（侧栏回填） + selectionOverlay.sync()（选框/菜单回填）
```

**约束**：任何一侧控件在程序化回填时必须跳过 `document.activeElement`（现状 `ui.js:430-479` 已有此模式），避免拖动中被回写抢焦点。

## 3. 数据契约（唯一真源）

### 3.1 状态新增字段

```ts
// js/main.js defaultState() 追加；均为 UI/派生状态，不进入快照 JSON
interface UiStateV1 {
  paramsLayerId: 'base' | 'pattern' | string | null; // 当前展开参数调试的层 id（string = 文本层 id）
  fontEpoch: Record<string, number>;                 // 字体族 → 加载成功后的版本号（触发重烘）
  fontPending: Record<string, true>;                 // 正在加载的字体族
}

// 现有字段语义不变：layerMode: 'pattern'|'base'|'group'|'text'
```

### 3.2 文本框契约（在 v3 基础上只增不改）

```ts
type TextBoxV3 = {
  id: string;                       // 层内唯一，'b1'..
  rect: { x: number; y: number; w: number; h: number }; // 画布 UV 0..1，未旋转左上角
  rotation: number;                 // 度，(-180,180]，正值顺时针
  content: string;                  // ≤200 码点
  font: string;                     // CSS font-family 栈（向后兼容）
  fontId?: string;                  // 字体注册表 id；旧数据缺失时按 font 字符串匹配
  weight: 'normal' | 'bold' | '900';
  fontSize: number;                 // px@2048，8..400
  letterSpacing: number;            // px@2048，-20..60
  lineHeight: number;               // 0.8..2.4
  align: 'left'|'center'|'right'|'justify';
  valign: 'top'|'middle'|'bottom';
  autoShrink: { on: boolean; minFontSize: number }; // minFontSize px@2048 6..120
  overflow: 'shrink'|'wrap'|'clip'|'allow';
  fill: { type: 'solid'|'gradient'; color?: string; from?: string; to?: string }; // #rrggbb
  stroke: { width: number; color: string };          // width px@2048 0..24
  shadow: { blur: number; dx: number; dy: number; color: string; alpha: number };
  material: 0|1|2|3|4|5|6;          // 0=跟随全局，1..6=铜银金铂钻全息
  heightOffset: number;             // 0..1，字面抬升（UI 显示 0..100%）
  layout: {
    kind: 'straight'|'arc'|'bezier'|'archUp'|'archDown'|'wave'|'trapezoid'|'trapezoidInv'|'chevronL'|'chevronR';
    strength: number;               // 0..100（上弯/下弯）
    arcAngle: number; waveCount: number; skew: number; followCurve: boolean; gridX: number; gridY: number;
  };
  legacy: Record<string, unknown>;   // 旧字段镜像，原样往返
};
```

### 3.3 文本渲染数据契约（本方案的核心变更）

```ts
// 合成图 1：几何/材质通道（替代现有 R=遮罩/G=槽/B=高度/A=有无）
interface TextAtlas {
  pixels: Uint8ClampedArray; // R = 到字面边界距离（UV 归一化 0..1，0=边界）
                             // G = 材质槽 0..6（写 byte 值，采样后四舍五入）
                             // B = heightOffset 0..1
                             // A = 字面覆盖（0..255，抗锯齿保留）
  res: 1024 | 2048;
  count: number; alphaCount: number;
  sig: string;
}

// 合成图 2：字面颜色（新增，让填充/渐变/描边色真正生效）
interface TextColorAtlas {
  pixels: Uint8ClampedArray; // R/G/B = 烘焙时的字面颜色（fill/gradient/描边）
                             // A = 该像素是否有颜色（0/255）
  res: 1024 | 2048;
  sig: string;
}

// 字体注册表
interface FontDef {
  id: string;                        // 'kai-lxgw' / 'cinzel'
  label: string;                     // 下拉显示名
  stack: string;                     // 直接写入 box.font 的 CSS font-family
  category: '中文书法' | '中文印刷' | '中文艺术' | '西文展示' | '西文正文';
  source: 'system' | 'bundled';
  file?: string;                     // bundled 时的 woff2 相对路径
  license: string;                   // 'OFL-1.1' | '系统字体'
}
```

### 3.4 约束表

| 字段 | 约束 | 校验失败处理 |
| --- | --- | --- |
| `paramsLayerId` | 必须是 `'base'`/`'pattern'`/存在的文本层 id/null | 置 null 并关闭抽屉 |
| `font` | 非空字符串；命中注册表则同步 `fontId` | 回退 `FontDef('sans').stack` |
| `fontSize` | 8..400 | `clampBox` 夹紧（现状 `text-layers.js`） |
| `rotation` | 归一化 (-180,180] | `normDeg` 夹紧 |
| `material` | 0..6 整数 | 取整 + 夹紧 |
| `heightOffset` | 0..1 | 夹紧 |
| `TextAtlas.R` | 0..1 的 8bit；0 表示边界 | EDT 失败时整块 R=0（退化为平法线）并 `console.warn`，不白屏 |
| `TextAtlas.G` | 0..6 | 合成前 `Math.round(clamp)` |
| `TextColorAtlas` | 与 `TextAtlas` 同 `res` | 不一致则本帧跳过颜色覆盖 |
| `FontDef.id` | 全局唯一 | 注册表初始化时抛错并拒绝重复项 |

### 3.5 旧数据迁移

| 旧字段/旧行为 | 新字段/新行为 | 规则 |
| --- | --- | --- |
| `box.font` 为 `sans-serif`/`serif`/`monospace`/中文栈 | 保持原字符串；`fontId` 缺失 | 反序列化时按 `stack` 反查注册表；查不到则 `fontId='custom'`，不改字符串 |
| `textAtlas.pixels` 旧语义 R=遮罩 | 新语义 R=距离 | 不持久化 atlas，无需迁移；缓存版本号 +1 强制重建 |
| 无 `fontId` 的旧 JSON/快照 | 允许缺失 | `deserialize` 原样保留未知字段（现状已如此） |
| `layerMode` 快照值 `'pattern'` 等 | 不变 | 快照迁移不改；`'group'` 继续合法 |

## 4. 关键管线

### 4.1 进入图层 / 打开参数调试

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 悬停层卡 | CSS `.layer-card:hover .layer-params-btn { opacity:1 }`；键盘 `:focus-within` 同样显示 | 触屏无 hover：按钮常显 40% 透明 |
| 2 | 点「参数调试」 | `handlers.onOpenLayerParams(id)` → `state.paramsLayerId=id` | 文本层 id 不存在 → 忽略 |
| 3 | 迁入节点 | `ui.moveParamsToDrawer(id)`：把 `details[data-panel=base/pattern/text]` 从 stash `appendChild` 到 `#layer-param-slot` | 节点不存在 → 抽屉显示「该层暂无可调参数」 |
| 4 | 刷新值 | 按 id 调 `updateBase()` / `updateTransforms()+updateMat()` / `updateTextPanel()` | 任一抛错 → 保留 DOM，console.warn，不阻塞渲染 |
| 5 | 关闭 | 点抽屉 × / 再次点「参数调试」/ Esc | 节点留在抽屉内隐藏，不搬回参数页 |

**不改 `layerMode`**：参数调试只展开面板；进入/幽灵化仍由点卡片主体触发（`main.js:1983-1986`）。

### 4.2 新建文本框 → 自动聚焦 → 实时输入

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 新建框 | `addTextBox` 现状（`main.js:481-504`） | 达 12 框上限 → toast，不聚焦 |
| 2 | 打开文本参数 | `paramsLayerId = l.id`；`ui.openTextParams(l.id)` 并确保抽屉可见 | 抽屉不可用 → `setSideTab('params')` 聚焦侧栏 textarea |
| 3 | 聚焦 | `requestAnimationFrame` 后 `contentEl.focus(); contentEl.select()` | `document.activeElement` 不是 textarea → 再试 1 次后 toast「请点内容框输入」 |
| 4 | 输入 | `input` → 80ms 防抖 → `handlers.onPreviewTextContent(l.id, text)` | `composing=true` → 取消防抖，不预览 |
| 5 | 实时上屏 | 预览写 `b.content`（允许空串）→ `refreshBox(l,b,false)` → `syncTextPass()` → `sync()` | 单次预览 >32ms → 自动把防抖升到 200ms，并在状态行提示 |
| 6 | 提交 | Enter（非组合态）/「应用」/失焦 → `onCommitTextEdit`（`history.record` 1 条 + toast + 状态行） | 空内容：提交返回 `ok:false`，但**预览已清空**，不重复 toast |
| 7 | 撤销 | Ctrl+Z 撤销一次回到输入前内容 | 进入编辑时记 `beforeSnapshot`；提交走 `history.record`，预览不入历史 |

### 4.3 右键简易操作栏 → 双向同步

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 右键命中块 | `contextmenu` → `preventDefault`；`onSelectBox` 选中；`menu.open(boxId, clientX, clientY)` | 锁定框 → 菜单只显示「解锁」 |
| 2 | 打开菜单 | 读当前 box，回填 4 个控件；位置按光标 + 8px，越界翻转 | 命中块不存在 → 不打开 |
| 3 | 改值 | 控件 `change/input` → `onSetTextParam`；字号用 120ms 防抖 | 值非法 → 恢复旧值，不写模型 |
| 4 | 侧栏同步 | `updateTextPanel()` 已回填侧栏；再调 `selectionOverlay.syncMenu()` 回填菜单 | 菜单关闭时 `syncMenu` 直接 return |
| 5 | 关闭 | 点外部 / Esc / 选中变化 / 画布缩放 | 拖拽手势期间不打开 |

### 4.4 文本材质管线（预览与导出同一套）

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 烘焙字面 | `bakeBox` 画 fill/stroke/shadow 到 RGBA | Canvas2D 不可用 → 返回空位图 + toast |
| 2 | 生成颜色图 | 保留烘焙 RGB；A=覆盖 | 无颜色 → 全 0，由材质基色兜底 |
| 3 | 生成距离场 | 对 `alpha>127` 掩膜做精确 EDT（`sdf.js:63-81`），R=clamp(dUv/0.05) | EDT 失败 → R=0（平法线）并 warn |
| 4 | 合成两张图 | 覆盖 over；R/G/B 与颜色取**最上层**贡献 | 缓冲不足 → 新建（现状 `atlasBuf` 同构） |
| 5 | 上传纹理 | 几何图 + 颜色图，均 NPM、LINEAR、**mipmap OFF**（保材质槽字节） | 纹理超限 → 颜色图退回纯白 + `uTextColorOn=0` |
| 6 | 片元 | 用 R 梯度求法线 → `matRegion(slot)` → 颜色覆盖 → `shade()` → 预乘输出 | 采样越界 → 回退平法线、材质槽 0 |
| 7 | LUT 兜底 | `applyRegionTextures` **始终**上传 `regionLutPixels(rg)`（`rg=null` 也生成预设行） | 上传失败 → 保留上一张 LUT，不换白纹理 |

### 4.5 字体加载

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 启动注册 | `NS.fonts` 注册表 + 生成 `<optgroup>` | 注册表重复 id → 抛错并跳过 |
| 2 | 选中字体 | `onSetTextFont` 写 `font/fontId` 并立即用回退栈烘焙一次 | 加载失败 → 保持回退栈，不阻塞编辑 |
| 3 | 异步加载 | `document.fonts.load('64px "Family"', '中Aa')`，3s 超时 | `fonts.check` 为 false → 标 unavailable，只提示 1 次 |
| 4 | 重烘 | 加载成功 → `fontEpoch[family]++` → 强制 `refreshBox` 所有该字体框 | 重烘失败 → 保持旧位图 + toast |
| 5 | 内置字体 | `vendor/fonts/*.woff2` + `css/fonts.css` 的 `@font-face` | `file://` 被拦 → 全局提示「内置字体需通过 `node server/server.js` 打开」 |

## 5. 逐项落地（对应需求）

> 每项：目标 → 根因（`文件:行号`）→ 改动 → 验收。详细实现见对应分册。

### 5.1 需求 1：删除顶栏 layerbar 四模式按钮，入口只留侧栏

**根因**
- 【事实】四模式按钮在 `index.html:638-643`（`#layer-mode-seg`），事件在 `js/ui.js:1507-1510`，状态回填在 `js/ui.js:749-766`；同一份 `state.layerMode` 被顶栏与侧栏两层 UI 同时表达。
- 【事实】侧栏已有唯一入口能力：`js/main.js:1983-1986` 的 `onEnterLayer` 已能按卡片 id 切换 `pattern/base/group/text`。

**改动**
1. 删除 `index.html:636-643` 中 `.lb-title` 之外的 `#layer-mode-seg` 整块（保留显隐复选框与 `#layer-hint`）。
2. 删除 `js/ui.js:1507-1510` 的绑定；`updateLayerBar` 去掉 `seg` 分支，仅保留复选框与提示。
3. 图层栈顶部新增虚拟「整体」卡（`layer-stack.js:204-207` 的 items 增加 `{kind:'group', id:'group'}`），点击走 `onEnterLayer('group')`。
4. `help.js` 的底板/文本条目把「快捷键 1/2/3/4 或顶部工具栏」改为「侧栏图层卡片」。

**验收**
- DOM `document.querySelectorAll('#layer-mode-seg').length === 0`。
- 侧栏点底板/图案/整体/任一文本层，`state.layerMode` 分别变为 `base/pattern/group/text`。
- 快捷键 1/2/3/4 行为不变（回归项，不算入口）。
- 详情见 `01-layer-entry.md`。

### 5.2 需求 2：底座参数/材质/调试卡迁到「底板层」处

**根因**
- 【事实】「底座图层」`<details data-panel="base">` 位于 `index.html:816-861`，属于 `#pane-params`（`index.html:672`）；图层卡片由 `layer-stack.js:196-219` 渲染。
- 【事实】图层栈每次状态变化都 `list.innerHTML=''`（`layer-stack.js:202`）并在 rAF 合并（`:221-225`）。因此**不能**把参数卡内联成卡片子节点：拖滑块会销毁节点并丢焦点。

**改动**
1. `#pane-layers` 增加稳定抽屉：`#layer-params-drawer`（header：层名 + ×；body：`#layer-param-slot`）。
2. 底板卡增加 hover 按钮 `.layer-params-btn`（文本「参数调试」），click → `onOpenLayerParams('base')`。
3. `ui.moveParamsToDrawer('base')` 把 `details[data-panel="base"]` 迁入 slot；关闭只隐藏不搬回。
4. 参数页删除该节点；`initCollapse` 的 `data-panel` 键保持不变，折叠状态仍持久化。

**验收**
- 悬停底板卡出现「参数调试」；点击后侧栏抽屉出现且「底座图层」11 项参数可调，拖动边框宽度 SDF 重建计数 +1、拖动大小计数 +0。
- 参数页 DOM 中不存在 `[data-panel="base"]`。
- 打开抽屉前后 `test-base-sdf.cjs` 输出不变。

### 5.3 需求 3：图案层与需求 2 一致

**根因**：同 5.2；图案相关卡片为「图案层」`index.html:735-771`、「区域」`773-814`、「材质预设」`1010-1028`、「程序化纹路」`1030-1038`。

**改动**
1. 图案卡增加「参数调试」；`onOpenLayerParams('pattern')` 把上述 4 个 `<details>` 依次迁入同一个 slot（用 `#pattern-param-group` 包一层）。
2. 「立体参数」`index.html:863-866` 同时被图案与底板使用（`index.html:226-263`），保留在参数页，不迁入（见 §12 Q5）。
3. 区域面板依赖 `state.regionGraph`，迁移后事件与刷新逻辑不动。

**验收**
- 图案卡「参数调试」展开后 4 张卡顺序固定：图案层 → 区域 → 材质预设 → 程序化纹路。
- 侧栏区域点选、填色、材质下拉全部仍生效（与迁移前逐项对照）。
- 详情见 `01-layer-entry.md`。

### 5.4 需求 4 主体：新建文本框自动唤醒光标 + 实时显示

**根因**
- 【事实】`addTextBox`（`js/main.js:481-504`）只刷新面板，从不聚焦；且文本属性在另一页签（`index.html:868` 属于 `#pane-params`，被 `ui.js:1295-1298` 置顶）。
- 【事实】输入事件只写草稿：`js/ui.js:591-595`；只有 Enter/按钮/失焦才提交 `js/ui.js:600-608`；提交还要求内容非空（`text-commit.js:57-61`）。所以“边打边看”被状态机挡住。

**改动**
1. 新建框后：`paramsLayerId=textId` → 打开文本参数抽屉 → `focus()/select()`（必要时 `setSideTab('layers')`）。
2. 新增 `onPreviewTextContent(layerId, text)`：直接写 `b.content`（允许空串）→ `refreshBox` → `syncTextPass` → `sync`；不写历史、不 toast。
3. 输入事件 80ms 防抖调用预览；`compositionstart` 取消防抖，`compositionend` 立即预览；Enter/失焦走 `onCommitTextEdit`（校验 + `history.record`，1 条历史）。
4. 预览路径复用 `boxBaked` 缓存键；内容未变（`dirty=false`）直接复用位图，避免光标移动也重烘。

**验收**
- 新建框 ≤200ms 聚焦；键入 5 字 ≤120ms 上屏；删空后文字消失且无错误 toast。
- 中文输入法组合期 bake 计数 +0；`compositionend` 后 +1。
- 一次输入会话撤销 = 1 步。

### 5.5 需求 4①：点击选中出现旋转调整，整体旋转不挤压

**根因/事实**
- 【事实】旋转手柄已存在：`selection-overlay.js:122-129` 生成 `.h-rot`，`css/style.css:208-211` 样式，旋转手势在 `selection-overlay.js:224-229`。
- 【事实】旋转是刚性整框：`compositeAtlas` 只把框位图按 `b.rotation` 旋转（`text-bake.js:463-466`），字形在 `bakeBox` 之前已排好，旋转不会重排。因此代码路径上不存在“文字之间挤压”。
- 【事实】缺口在可发现性与可用性：手柄只在「单选 + 未锁定」时出现（`selection-overlay.js:122`）；贴画布顶部时手柄可能被裁；多选时无旋转。

**改动**
1. 手柄加大到 14px、加旋转图标与 `title="拖拽旋转（Shift 15° 吸附）"`，命中区外扩 6px。
2. 顶部越界时手柄自动翻到框下方（与浮动条同一翻转逻辑）。
3. 右键菜单增加「旋转」数值项（-180..180，步进 1，Shift 拖拽 15° 吸附）。
4. 多选时：旋转围绕多选框中心，批量写 `rotation`（同一增量）。
5. 用回归测试锁死「旋转不改字形签名」。

**验收**
- 拖旋转手柄 30°：读数 30±0.5°，`glyphSig` 与旋转前逐字相同，bake 计数 +0。
- 多选 2 框旋转 45°：两框 `rotation` 均 +45°（误差 ≤0.5）。
- 详情见 `02-text-interaction.md`。

### 5.6 需求 4②：右键文本框才唤出简易操作栏

**根因**
- 【事实】现状是「选中即显示」的浮动条（`selection-overlay.js:73-111`，`render()` 每次挂载 `makeFloatBar()` 在 `:184`）。
- 【事实】浮动条 6 个按钮只做「切到参数页 + focus + scrollIntoView」（`selection-overlay.js:100-107`），不能直接调参；没有 `contextmenu` 监听。

**改动**
1. 删除常驻浮动条；新增 `contextmenu` 监听：右键命中块 → 选中并打开菜单。
2. 菜单 4 行真实控件：
   - 字体：`NS.fonts` 分组下拉（与侧栏同一份列表）
   - 字号：number（8..400）+ 120ms 防抖
   - 材质：7 槽下拉（跟随全局 + 6 预设）
   - 布局：5 种（直排/弧排/贝塞尔/上弯/下弯）
3. 菜单底部「更多参数」打开图层抽屉的文本卡；「删除框」走 `onDeleteSelected`。
4. 关闭：外部 pointerdown、Esc、选中变化、相机缩放/平移。

**验收**
- 右键 ≤16ms 出现；4 项各改一次，画布均变化；菜单与侧栏值差为 0。
- 左键单击不再出现任何浮动条。
- 详情见 `03-text-material.md` 第 3 章。

### 5.7 需求 4③：简易操作栏与侧栏实时一致

**根因**：菜单（新）与侧栏各自是 DOM；现状唯一刷新入口是 `updateTextPanel()`（`ui.js:381-529`），菜单还没有回填函数；且 `updateTextPanel` 每次 `setTextParam` 都会执行。

**改动**
1. 单一写入口：菜单不直接改 DOM 值，只调 `onSetTextParam`。
2. `updateTextPanel()` 末尾调用 `NS.selectionOverlay.syncMenu()`；`syncMenu` 在菜单关闭时 return，打开时逐控件回填并跳过 `activeElement`。
3. 菜单控件 `change/input` 后不做本地状态缓存，等模型回来再回填。
4. 增加 `menuSig`（boxId + font + fontSize + material + layout.kind），签名不变则不重排菜单 DOM，避免每帧重建。

**验收**
- 侧栏改字体/字号/材质/布局各 1 次，菜单值同步（≤2 帧，差 0）。
- 菜单改同样 4 项，侧栏值同步（差 0）。
- 双边连续改 20 次无回环、无抖动（console 无重复写模型）。

### 5.8 需求 4④：文本材质真正实现，与图案层一致

**根因（三条独立缺陷）**
1. 【事实】填色/渐变被丢弃：`bakeBox` 把烘焙结果改成 `R=A=遮罩、G/B=0`（`text-bake.js:397`），片元只用 `matRegion(slot)` 的基色（`index.html:524`）。`fill` UI（`index.html:984-999`）实际不生效。
2. 【事实】法线只来自字面遮罩梯度：`index.html:514-522` 用 `aR-aL / aU-aD`，字面内部梯度≈0 → 法线≈(0,0,1)；金属 `kd=diffuse*(1-metallic)` 极小（`index.html:383`），平法线只剩环境色，材质“发黑/发平”。
3. 【事实】材质 LUT 在无区域图时回落白纹理：`applyRegionTextures` 传 `rg ? regionLutPixels(rg) : null`（`main.js:1301`），`renderer.js:552` 回落 `PIXI.Texture.WHITE`；`matRegion(slot)` 采样 WHITE 得到白色材质。导出侧同样（`exporter.js:250-254`）。

**改动**
1. 烘焙保留 RGB，新增 `TextColorAtlas`；合成时颜色取最上层贡献。
2. 新增每框距离场：对 `alpha>127` 掩膜做 EDT（复用 `sdf.js:63-81`），R=`clamp(dUv/0.05)`；片元用 R 的 4 邻域差分求法线，公式复用图案 `heightAt` 的浮雕/倒角（`index.html:245-263`）。
3. `matRegion(slot)` 后按颜色图覆盖 `mt.baseColor`（与图案 `index.html:589-596` 的 albedo 覆盖同构）。
4. LUT 兜底：`applyRegionTextures` 与导出侧**始终**上传 `regionLutPixels(state.regionGraph)`（`rg=null` 时函数本身仍会写预设行，见 `regionize.js:392-410`）。
5. 文本纹理 `mipmap: OFF`，避免 G 通道材质槽在 mip 中被平均。
6. `uUnlit` 下文本输出颜色图平涂（与图案 `index.html:583-585` 一致）。

**验收**
- 同一文本框切 6 种材质：高光/金属感可区分；文字内部亮度标准差 ≥ 图案同材质的 80%。
- 无区域图（`state.regionGraph=null`）时切黄金：预览与导出均为金色，不是白色。
- 填色单色/渐变均生效；改填色不改变高光参数（同一材质下高光面积比差 ≤5%）。
- 预览 vs 导出 SSIM ≥0.98、平均 ΔE00 ≤2。
- 详情见 `03-text-material.md`。

### 5.9 需求 4⑤：字体库扩充

**根因**：`index.html:964-974` 只有 6 个 `<option>`（sans/serif/monospace/雅黑/宋体/楷体），全部是系统栈；无注册表、无加载器、无就绪检查；`bakeBox` 的 `ctx.font` 直接用该字符串（`text-bake.js:380`）。

**改动**
1. 新增 `js/fonts.js` 注册表（id/label/stack/category/source/license），字体下拉改为 4 个 `optgroup`。
2. 中文书法/艺术：楷体/隶书/行楷（系统栈优先）、马善政毛笔楷书（行楷）、智芒行书、站酷小薇/庆科黄油/快乐（OFL 预留）；中文印刷：宋体/黑体/楷体/隶书/行楷（系统栈优先）；西文展示：Cinzel、Playfair Display、Cormorant Garamond、Great Vibes、Bebas Neue、Oswald、UnifrakturCook、ZCOOL 系列。
3. 系统栈覆盖 Windows/macOS：楷 `KaiTi/STKaiti/Kaiti SC`，隶 `LiSu/STLiti/Baoli SC`，行 `STXingkai/Xingkai SC/Hannotate SC`。
4. 内置 OFL 字体放 `vendor/fonts/`，`css/fonts.css` 声明 `@font-face`；按需加载，失败回退并只提示一次。
5. 字体加载成功后 `fontEpoch++` 并强制重烘使用该字体的框。

**验收**
- 下拉 ≥18 项、4 组；每组至少 3 项。
- Windows 无 Office 环境：楷（KaiTi）、隶（LiSu）、行（STXingkai，若缺则回退楷）至少可用 2 项。
- 选中「智芒行书」（内置）后 1.5s 内文字变为该字体；`file://` 被拦时 ≤300ms 回退且仅提示 1 次。
- 详情见 `04-fonts.md`。

## 6. 测试矩阵

| 类型 | 覆盖 | 工具/命令 | 通过标准 | 频率 |
| --- | --- | --- | --- | --- |
| 单元（文本材质） | 距离场/两图合成/材质槽/空内容/重叠取上层 | `node test-text-bake-v3.cjs` | 断言全过；R 边界=0、内部单调；G=取上层槽；空内容 alphaCount=0 | 每次提交 |
| 单元（距离场） | 矩形/圆/细线掩膜的 EDT | 新增 `node test-text-sdf.cjs` | 边界像素距离 ≤1.5px；内部最大值与解析值误差 ≤2%；耗时 ≤4ms/25k px | 每次提交 |
| 单元（字体注册表） | id 唯一/分类/栈非空/回退 | 新增 `node test-fonts.cjs` | 0 重复 id；每类 ≥3；缺省字体存在；未知 id 回退 sans | 每次提交 |
| 单元（契约） | `fontId` 可选、未知字段保留、clamp | `node test-text-schema-v3.cjs` | 44 项现有断言 + 新增 6 项全过 | 每次提交 |
| 端到端（parity） | 3 材质 × 3 填色 × 旋转 0/30° 预览 vs 导出 | `test/text-parity.html`（Edge） | SSIM ≥0.98；平均 ΔE00 ≤2；bbox 偏移 ≤1px | 每阶段门 |
| 交互（浏览器） | 新建聚焦、实时输入、IME、右键菜单、抽屉、旋转 | 手动演示脚本 §10 + 截图 | §1.3 S1–S8 全绿 | 每阶段门 |
| 回归（内核） | base/stroke/adjust/clip | `node test-base-sdf.cjs && node test-stroke-sdf.cjs && node test-adjust.cjs && node test-clip.cjs` | 全过，且改动前后输出逐字节一致（未动内核时） | 每次提交 |
| 回归（历史） | 文本预览不入栈、提交入 1 条 | `node test-history.cjs` | 30 步撤销/重做全过；新增预览 20 次 → 历史长度 +0 | 每次提交 |
| 着色器静态检查 | 采样器数量/配对/uniform 预算 | `node test-shader-syntax.cjs` | 采样器 ≤15；无未声明 uniform；配对通过 | 每次提交 |
| 性能 | 单框重烘、live 输入、12 框合成 | `test/text-perf.html` + `scripts/drag-fps.mjs` | 见 §7 | 每阶段门 |

## 7. 性能预算

| 场景 | P50 | P95 | 测量点 | 当前基线 |
| --- | --- | --- | --- | --- |
| 单框重烘（1024 atlas，含 EDT + 颜色图） | ≤6ms | ≤12ms | `refreshBox` 前后 `performance.now()` | 现状 2.8ms（无 EDT） |
| 实时输入端到端（防抖 80ms 起算到纹理上传完成） | ≤90ms | ≤120ms | input 事件 → `setTextTexture` 返回 | 现状无实时路径 |
| 右键菜单打开 | ≤8ms | ≤16ms | contextmenu → 菜单可见 | 新增 |
| 参数抽屉打开（节点迁移） | ≤8ms | ≤16ms | click → 抽屉可见 | 新增 |
| 12 框合成 | ≤2ms | ≤4ms | `compositeAtlas` | 现状 2.9ms |
| 12 框拖拽 | ≥60fps | ≥50fps | `scripts/drag-fps.mjs` | 现状 122fps |
| 2048 导出单框（含 EDT） | ≤25ms | ≤40ms | `bakeBox` 前后 | 现状约 10ms |
| 字体首次加载（本地） | ≤800ms | ≤1500ms | `fonts.load` resolve | 新增 |

**判定规则**：P95 超预算 1.2 倍即失败；实时输入超 120ms 时自动降级为「200ms 防抖 + 预览帧合并」，并在状态行提示；导出超 40ms 时只允许在导出阶段发生，不得影响预览帧率。

## 8. 风险登记册

| 编号 | 风险 | P | I | 分数 | 触发信号 | 缓解 | 兜底 | Owner |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| R1 | `<details>` 迁移破坏事件/折叠状态 | 3 | 4 | 12 | 迁移后滑块无响应 | 只 `appendChild` 不改 id；迁移前后跑演示脚本 | 一键搬回参数页（保留 DOM 引用） | 交互 |
| R2 | 删除模式按钮后「整体」不可达 | 2 | 4 | 8 | 侧栏无 group 入口 | D2 新增整体卡 | 保留快捷键 3 并加提示 | 交互 |
| R3 | 文本材质改造破坏预览/导出 parity | 3 | 5 | 15 | SSIM <0.98 | 两图同源、同 res、同合成函数 | 回退到旧 atlas（开关 `textMaterialV2=false`） | 图形 |
| R4 | 采样器超 WebGL1 预算 | 2 | 4 | 8 | 链接失败/黑屏 | 预算表：现状 9（复用 `uAlbedoTex`，不新增） | 颜色图退回常量色 | 图形 |
| R5 | `file://` 下内置字体被拦 | 4 | 3 | 12 | `fonts.check` false | 系统栈优先；启动检测提示 | 自动回退系统栈，功能不缺失 | 前端 |
| R6 | 实时输入频繁重烘卡顿 | 3 | 3 | 9 | P95 >120ms | 80ms 防抖 + 缓存 + 帧合并 | 自动升到 200ms 或改为 Enter 提交 | 交互 |
| R7 | CJK 字体文件过大拖慢启动 | 3 | 3 | 9 | 首屏 >2s | 只按需加载、不预加载全部 | 只内置中文书法 1–2 款 | 前端 |
| R8 | 右键菜单与画布手势冲突 | 2 | 3 | 6 | 右键后开始拖拽 | `stopPropagation` + 外部关闭 | 菜单打开时禁用画布手势 | 交互 |
| R9 | 旋转仍“挤压”（历史弧排路径） | 2 | 3 | 6 | `glyphSig` 变化 | 测试锁签名；仅在 `layout.kind==='arc'` 时复查 orientation | 提供「复位旋转」 | 交互 |
| R10 | 抽屉打开时图层栈 rAF 重绘抢焦点 | 3 | 3 | 9 | 滑块拖动中断 | 抽屉在列表外，列表重绘不触碰 | 抽屉打开期间暂停列表重绘 | 前端 |
| R11 | 无区域图时 LUT 兜底遗漏导出侧 | 2 | 4 | 8 | 预览金色、导出白色 | 预览/导出共用 `ensureLut()` | 导出前强制上传 LUT | 图形 |
| R12 | 旧快照/旧 JSON 缺 `fontId` | 3 | 2 | 6 | 反序列化报错 | `fontId` 可选 + 反查栈 | 回退 sans | 数据 |

## 9. DoD 与阶段门

**通用 DoD（每个任务）**
1. 有可复现证据：截图或命令输出（测试用例编号写在提交说明）。
2. 有测试：单元或演示脚本至少一种；UI 任务必须附浏览器截图。
3. 旧数据可打开：旧快照 JSON、旧文本层 JSON 不报错、不丢字段。
4. 无死代码：删除的 `#layer-mode-seg` 绑定/样式同步删除；`console` 无新 error。
5. 文档同步：本方案与分册的接口/字段变更回写「变更记录」。

| 门 | 必须通过 | 阻断条件 | 签字 |
| --- | --- | --- | --- |
| G0 设计门 | 本方案评审通过；§12 的 Q1–Q7 有结论或采用默认 | 任一需求无根因/无验收 | 主控 |
| G1 入口门（P0） | S1、S2、S3 全绿；`test-base-sdf/stroke-sdf/adjust/clip` 全过 | 抽屉导致参数失效或 SDF 计数异常 | 交互 + QA |
| G2 材质门（P0/P2） | S7 全绿；parity SSIM ≥0.98；无区域图材质正确 | 预览/导出不一致 | 图形 + QA |
| G3 交互门（P1） | S4、S5、S6 全绿；撤销步数正确 | 输入丢字/IME 误提交/旋转重排 | 交互 + QA |
| G4 字体门（P2） | S8 全绿；`test-fonts.cjs` 通过 | 缺字/崩溃/回退无提示 | 前端 + QA |
| G5 收口门 | 全量 Node 套件 + 演示脚本 10 分钟全过 | 任一回归失败 | 主控 |

## 10. 演示脚本（10 分钟逐秒）

| 时间 | 动作 | 预期 | 失败兜底 |
| --- | --- | --- | --- |
| 0:00–0:40 | 打开页面，指向顶栏 | 无四模式按钮；只有线稿预览/显隐 | 若仍见按钮，检查 `#layer-mode-seg` |
| 0:40–1:30 | 侧栏依次点底板/图案/整体/文本卡 | 模式切换、幽灵化正确、提示更新 | 用快捷键 1/2/3/4 复核状态 |
| 1:30–2:30 | 悬停底板卡 → 参数调试 → 拖边框宽度/大小 | 面板展开；宽度改触发重建，大小不触发 | 看状态行/控制台计数 |
| 2:30–3:20 | 图案卡参数调试 → 区域填色点一个封闭区 | 填色生效，颜色/材质仍可调 | 复位填色重试 |
| 3:20–4:30 | 图层工具条「＋文本框」 | 光标已在内容框；键入「砺安徽章」 | 点击内容框手动聚焦 |
| 4:30–5:10 | 继续输入/删字 | 画布实时变化；删空文字消失 | 按 Enter 提交兜底 |
| 5:10–6:00 | 点选文本框，拖顶部旋转手柄 30°，Shift 吸附 | 整框旋转、文字不重排；读数 30° | 右键菜单旋转数值输入 |
| 6:00–7:00 | 右键文本框 | 简易栏出现；改字体/字号/材质/布局各一次 | 用侧栏改同样参数 |
| 7:00–8:00 | 侧栏改材质，观察简易栏；反向再改 | 双向同步、不互相覆盖 | 关闭重开菜单复核 |
| 8:00–9:00 | 无区域图场景（清空图案）切文本黄金材质 | 文字为金属金，不是白色 | 检查 `uRegionLut` 是否上传 |
| 9:00–9:40 | 字体下拉 | ≥20 项、4 组；切「楷体」/Georgia | `file://` 下看回退提示 |
| 9:40–10:00 | 导出 2048 PNG | 与预览一致；无 error | 对比截图/SSIM 脚本 |

## 11. 交付物清单

| 交付物 | 计划路径 | Owner | 验收 |
| --- | --- | --- | --- |
| 本方案总册 | `plan/2026-11-24_图层入口与文本体系优化方案/00-master.md` | 主控 | 评审通过 |
| 图层入口分册 | `.../01-layer-entry.md` | 交互 | G1 门 |
| 文本交互分册 | `.../02-text-interaction.md` | 交互 | G3 门 |
| 文本材质分册 | `.../03-text-material.md` | 图形 | G2 门 |
| 字体分册 | `.../04-fonts.md` | 前端 | G4 门 |
| P0 任务卡 | `.../p0-task-cards.md` | 开发/QA | 可直接开工 |
| 字体注册表 | `js/fonts.js` | 前端 | `test-fonts.cjs` |
| 字体资源 | `vendor/fonts/*.woff2` + `css/fonts.css` | 前端 | 加载/回退验收 |
| 文本材质实现 | `js/text-bake.js` + `index.html` 片元 + `js/renderer.js` | 图形 | parity 验收 |
| 参数抽屉 | `index.html` + `js/ui.js` + `js/layer-stack.js` | 交互 | G1 验收 |
| 右键菜单 | `js/selection-overlay.js` + `css/style.css` | 交互 | G3 验收 |

## 12. 待确认（集中，默认建议 + 拍板人）

| # | 事项 | 默认建议（未拍板时按此执行） | 拍板人 |
| --- | --- | --- | --- |
| Q1 | 「整体」是否新增侧栏虚拟卡 | **新增**（否则删除模式按钮后整体模式不可达） | 主控 |
| Q2 | 文本属性卡是否一并迁入图层抽屉 | **迁入**（新建即输入不跳页；③ 同源） | 主控 |
| Q3 | 字体交付：系统栈 vs 内置 woff2 | **系统栈优先 + 内置 OFL 增强**；隶书默认走系统（`LiSu/STLiti/Baoli SC`），不内置 | 主控 |
| Q4 | 是否保留常驻浮动条 | **不保留**（按需求②只在右键出现） | 主控 |
| Q5 | 「立体参数」归属 | **留在素材与参数页**（图案与底板共用同一组 uniform） | 图形 |
| Q6 | 新建框后焦点位置 | **侧栏内容 textarea**（低风险）；画布内联输入列为 P2 可选 | 交互 |
| Q7 | 实时预览是否允许空内容 | **允许**（删空即消失，预览不入历史） | 交互 |
| Q8 | 旧方案 U-01「未按 Enter 画布不变」 | **作废**（需求 4 要求实时上屏） | 主控 |
| Q9 | 文本填色是否覆盖材质基色 | **覆盖**（与区域色覆盖图案一致） | 图形 |
| Q10 | 右键菜单是否加「旋转」数值项 | **加** | 交互 |
| Q11 | 内置中文艺术字体 | **0 随包 + 5 预留**（马善政/智芒/站酷小薇/Cinzel/Great Vibes） | 主控 |
| Q12 | 是否接受 `file://` 下内置字体不可用 | **接受**，系统栈保底 | 主控 |

## 13. 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-24 | 首版：需求 1–4⑤ 全量方案；确立唯一真源、材质双贴图、字体分层、参数抽屉四条基线 |
| v1.1 | 2026-11-24 | 实施回写：文本颜色复用 `uAlbedoTex`（采样器仍 9）、`history.record`、字体 22 系统 + 5 预留 |

> 本册只做设计，不改应用代码。按 `P0 → P1 → P2` 执行，每阶段结束用第 9 章验收。
