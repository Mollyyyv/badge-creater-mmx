# 图层缩略图 ⇄ 画布 显示同步修复 · 总册

- 版本：v1.0
- 日期：2026-12-01
- 状态：待评审（评审通过后按 `p0-task-cards.md` 开工）
- 适用代码基线：`index.html` / `js/layer-stack.js` / `js/layer-thumb.js` / `js/renderer.js` / `js/selection-overlay.js` / `js/text-bake.js` / `js/main.js` / `css/style.css`（2026-12-01 快照）
- 读者：全部参与方，且**先读本册再读分册**

---

## 0. 一页结论

**现状本质**：图层卡片缩略图不是在「同一套取景与同一套变换」下画出来的。三类图层用了三套彼此独立的取景规则，再加上一层只在时间上节流、不在内容上校验的缓存，于是缩略图会与画布长期不一致，甚至已经不存在的层还显示着旧图。

| 层 | 缩略图取自 | 取景规则 | 与画布一致？ |
| --- | --- | --- | --- |
| 图案 / 底板 / 整体 | `renderer.captureThumbnail` → `cropToContent` | **裁到非透明像素的外接框**，舍入到整数像素并用 `object-fit` 撑满 40×40 | ❌ 画布有留白与画框，缩略图没有 |
| 文本层 | `layerThumb.textLayerDataUrl` | 框联合 AABB 外扩 8%，再**裁到该 AABB** | ❌ 不画画布框；未烘焙的框只画一块 18% 蓝灰方块；空框直接白图 |
| 缓存 | `thumbCache`：签名不匹配时**300ms 内仍返回旧图** | 内容已变更也照样返回旧 URL | ❌ 拖拽/撤销后长期残留旧图 |
| 失效 | `invalidate()` **全工程零调用** | `boxBaked` 变更后缓存的缩略图永不刷新 | ❌ |

**目标一句话**：图层缩略图 = 画布在该层坐标系里的**等比例整个画框**的缩小副本。看得见的层边界（画布白框、底座外轮廓），在缩略图里就在同一条线上的相同相对位置；缩略图里看得见的内容都是该层**当前**的可操作内容。

**落地顺序与周期（1 人全职估算）**

| 阶段 | 内容 | 周期 | 人日 |
| --- | --- | --- | --- |
| S1 | 端口 `extentOf`/`worldTransform` 到 main，新增 `NS.layerFrame` 取景纯函数 + 单测 | 0.5 天 | 0.5 |
| S2 | 统一的共享渲染 + 裁剪管线（图案/底板/整体/文本全部走它） | 1.5 天 | 1.5 |
| S3 | 缓存改为内容签名 + 状态驱动失效 + 去掉 300ms 陈旧回报 | 1 天 | 1.0 |
| S4 | 视觉统一（`object-fit: fill`、画框、落空占位）+ 回归测试 + 文档同步 | 1 天 | 1.0 |
| **合计** | | **4 个工作日** | **4.0** |

---

## 1. 目标 / 非目标 / 成功标准

### 1.1 目标

| 编号 | 目标 | 用户可见结果 |
| --- | --- | --- |
| G1 | **取景一致**：缩略图取景 = 画布在该层坐标系中的完整画框（0..1），等比、居中、不裁边 | 「整体」缩略图就是整个画布的比例缩略图，圆盘居中、四周留白与画布相同 |
| G2 | **范围一致**：缩略图中出现的内容集合 = 选中该层后可在画布上操作的内容集合（同可见性、同变换、同透明度） | 图层里看到的那几行字/那个图案，就是画布上点得到、拖得动的那些 |
| G3 | **新鲜一致**：任何能改变该层画面的操作（拖拽、滑块、撤销/重做、烘焙完成、字体加载完成、显隐、排序、快照应用）之后，缩略图在一个渲染帧内与新画面一致 | 拖完松手，缩略图就是新的；撤销后缩略图也退回去；不会出现「已删除的层还留着字」 |
| G4 | **无越界泄漏**：缩略图不得显示该层以外的内容（对齐空白处看到「其它层的幽灵」） | 选中文本层时，缩略图里看不到底板和图案 |
| G5 | **可判定**：以上四条用同一组基准场景 + 像素比对自动验收，不靠肉眼主观判断 | 每次改动跑一次脚本就知道有没有退化 |

### 1.2 非目标（**不做**，防范围蔓延）

- **不做**「缩略图实时跟随拖拽」的逐帧重绘。拖拽期间允许最多 1 帧滞后；松手后必须追平（见 G3 的时限口径 §1.3）。
- **不改变**画布本身的取景逻辑（`renderer.fit` / `extentProvider` / `layerExtent`）与边框绘制的看板数据。缩略图向画布口径对齐，**不是**反过来改画布去迁就缩略图。
- **不改**图案/底板的 SDF 生成、着色器、导出管线。缩略图只消费现有渲染结果（复用精灵节点，不新建 Filter / 不改 uniform）。
- **不做**缩略图的鼠标交互（拖拽排序、右键菜单等已有行为不动）。
- **不做**「缩略图角标标明画框」这类新视觉语言（画框就是画布框本身缩小，不额外加标记）。
- **不引入**新依赖、新构建步骤、新测试框架；沿用现有 `node test-*.cjs` 的自测体例。

### 1.3 成功标准（与测试矩阵 §6 同一套数字）

验收基准集：**B1** 内置示例 SVG + 默认圆盘底座；**B2** B1 + 文本层 3 层（含一层旋转 30°、一层隐藏、一层锁定）；**B3** B2 + 第二个图案项且整体缩放 1.6×、整体旋转 20°；**B4** B2 + 文本框中有一个 `fit:'text'` 且内容清空。

| 编号 | 判据 | 通过标准 |
| --- | --- | --- |
| S-1 | 取景一致（B1/B2/B3，全部卡片） | 缩略图与「内存基准图」的**像素差 ≤ 1.0%**（ΔR/ΔG/ΔB 任一通道 > 8 记为差异像素，判定区 = 缩略图整块） |
| S-2 | 取景一致（同 S-1） | 画框边线的缩略图位置与基准图的**位置误差 ≤ 1px**（40×40 缩略图坐标系） |
| S-3 | 范围一致（B2/B3） | 隐藏层的缩略图与「该层全部隐藏」基准图**像素差 ≤ 1.0%**；可见层不得包含隐藏层的像素（用单色注入法：把隐藏层内容染成品红 `#FF00FF`，命中像素占比 = 0） |
| S-4 | 无越界泄漏（B3） | 文本层缩略图中底板/图案色像素占比 = 0（染色法同理） |
| S-5 | 新鲜一致（B2，拖拽/撤销/滑块各 20 次） | 操作结束后 1 个渲染帧（≤ 33ms）内，20/20 次像素差 ≤ 1.0% |
| S-6 | 空层不画像（B4） | 内容为空且已烘焙的文本框缩略图与「该层为空」基准图像素差 ≤ 1.0%（允许显示画框与落空占位，见 §4.3） |
| S-7 | 缩略图生成耗时 | P50 ≤ 8ms、P95 ≤ 20ms（单张 128px 缩略图，B3 场景，见 §7） |
| S-8 | 回归 | 现有全部 `node test-*.cjs` 全绿（基线：`test-layer-entry.cjs` 53/53、`test-text-extent.cjs` 100% 通过） |

---

## 2. 总体架构

### 2.1 分层图

```
┌──────────────────────────────────────────────────────────────────────┐
│ layer-stack.js（DOM 层）                                               │
│   renderNow(): 遍历 items → 每张卡取 url = thumbOf(item)                │
│   ├─ 缓存键 = (item.id, 内容签名 sig)                                  │
│   ├─ 构建期禁止陈旧回报（无 hit 就现算，算不出就给占位）                  │
│   └─ <img class="layer-thumb">  ← CSS object-fit: fill（1:1 拉伸）      │
└───────────────────────────▲──────────────────────────────────────────┘
                            │ NS.layerThumb.frameDataUrl(rs, size)
┌───────────────────────────┴──────────────────────────────────────────┐
│ layer-thumb.js（缩略图唯一出口 · 新增 frameDataUrl）                     │
│   1) NS.layerFrame.frameRect(st, rs, providerCtx)  → 取景盒（徽章 UV）  │
│   2) 共享 PIXI 渲染器 render 到 offscreen（复用主 Stage 的精灵，零新 Filter）│
│   3) 按 frameRect 裁剪 + 等比缩放到 size×size → toDataURL               │
│   4) 画框线（该层坐标系 0..1 边界）+ 落空占位                            │
└──────▲──────────────┬──────────────────────────┬─────────────────────┘
       │              │                          │
┌──────┴───────┐ ┌────┴──────────────┐ ┌─────────┴────────────┐
│ layer-frame  │ │ renderer.js（只读  │ │ text-bake.js（只读   │
│ .js（纯函数） │ │ 消费精灵可见性）    │ │ 复用 bakeBox）        │
│ extentOf /   │ │ isolateLayer() 开关 │ │ 空内容判定 isBoxEmpty │
│ frameRect /  │ │ patterns/base/text  │ └──────────────────────┘
│ boxSettled   │ │ /preview 的 visible │
└──────────────┘ └────────────────────┘
       ▲
       │ 注入 providerCtx（extentOf 依赖 renderer.sdfInfo.res）
┌──────┴───────────────────────────────────────────────────────────────┐
│ main.js（状态与几何真源）                                              │
│   layerExtentFrom({patterns, base, text})  ← 从现有 layerExtent 抽出   │
│   textExtentRectFrom / patternStackExtentFrom                          │
│   visibleBoxes(layer)  ← 「画布上看得见的框」唯一判定                    │
│   sync(): NS.layerStack.syncFromState(state)  ← 状态驱动失效           │
└──────────────────────────────────────────────────────────────────────┘
```

### 2.2 关键设计决策

| 编号 | 决策 | 替代方案 | **理由** |
| --- | --- | --- | --- |
| D1 | **图案/底板缩略图改用「与文本层共用的画布级取景」**：渲染整块画布后按 `frameRect` 裁剪，不再 `cropToContent` | ① 保留 `cropToContent` 并把画布框也裁掉；② 直接对 `layerRoot` 做 `filterFrame` 截取 | ① 裁掉后画框就没了，取景仍不一致；② `PIXI.RenderTexture` + `frame` 需要对每个精灵重新计算 UV 与 filter uniform，等于半重写渲染管线，违反「不改渲染内核」约束（`renderer.js:862-863` 注释已明确） |
| D2 | **共用主渲染器的 `app.renderer` 渲染到共享 offscreen 纹理**，不新建 PIXI Renderer | 为缩略图单独 `new PIXI.Renderer()` / `app2` | 新 Renderer 要重新编译着色器、重新建 Filter，启动成本 > 100ms，且会翻倍 WebGL 上下文（`renderer.js:198` 已明确提示 WebGL 上下文是稀缺资源） |
| D3 | **取景口径函数化并下沉到 `js/layer-frame.js` 纯函数**，`renderer.extentOf` 与 `main` 的几何函数通过注入端口提供 | 在 `layer-thumb.js` 里直接 `require` `main` 的内部状态 | 纯函数才能在 Node 里单测（沿用 `test-text-extent.cjs` 的 `global.window` + `eval` 体例），并且杜绝「缩略图与画布各算一遍取景」 |
| D4 | **缓存键改为内容签名，移除「300ms 内返回旧图」** | 继续用时间节流 | 时间节流是「先返回错、稍后改对」的语义，直接违反 G3；而真正的性能问题由 D5 的「只有可见卡才生成」解决，不需要牺牲正确性 |
| D5 | **只给当前可见的卡片生成缩略图**（卡数 ≤ 10，全量也 < 50ms），且同一帧内同一层只算一次 | 全量预生成 + 预热缓存 | 卡数上限由 `TEXT_MAX = 8`（`main.js:690`）+ 3 个固定层决定，规模天然很小；预生成会让每次状态变化都触发 8 张文本缩略图 |
| D6 | **失效由 `main.sync()` 状态驱动**（`layerStack.syncFromState`），而不是靠各写入口手动调 `invalidate` | 在 40+ 个写入口逐个补 `invalidate` | 现工程 `invalidate` 正是因为没有统一调用点而零调用（§5.1-③）；状态驱动有唯一真源，漏改风险降到 0 |
| D7 | **`object-fit: fill`**，缩略图内容框 = 0..1 画框的等比缩放 | 保留默认 `fill`（`cover`） | `.layer-thumb` 是 40×40 硬尺寸（`style.css:150-153`），`cover` 会裁掉 0..1 画框的四边，等于违反 G1 |

### 2.3 运行时数据流（一次「拖文本框」的完整链路）

| 序号 | 发生位置 | 动作 | 产出 |
| --- | --- | --- | --- |
| 1 | `selection-overlay.onMove` → `handlers.onBoxGestureUpdate` | 改 `b.rect`、`refreshBox`、`textAtlas=null` | 模型与烘焙位图已更新 |
| 2 | `main.sync()` | 下发 uniform、`NS.selectionOverlay.sync()`、`NS.patternOverlay.sync()`，**新增** `NS.layerStack.syncFromState(state)` | 传给图层栈的「状态指纹」 |
| 3 | `layer-stack.syncFromState` | 指纹与上次不同 → 标脏 → `requestAnimationFrame(renderNow)` | 合并同帧多次 sync |
| 4 | `layer-stack.renderNow` | 遍历卡片，`thumbOf(item, st, layer)` | 命中缓存则复用；否则调 `layerThumb.frameDataUrl` |
| 5 | `layerThumb.frameDataUrl` | `layerFrame.frameRect` → 隔离渲染 → 裁剪缩放 → 画框 → `toDataURL` | PNG data URL，写入 `thumbCache[id] = {sig, url}` |
| 6 | `renderNow` | `img.src = url`（内容相同时不动 DOM） | UI 与画布一致 |

**降级路径**：第 5 步任何异常（`gl` 丢失、离屏纹理分配失败、`toDataURL` 抛错）→ 捕获后返回 `null` → 第 4 步渲染 `.layer-thumb.placeholder`（棋盘格 + 层类型图标）→ **绝不抛到 `main.sync()`**（`sync()` 在 `onViewChange` 回调里，抛错会打断相机更新）。

---

## 3. 数据契约（唯一真源）

> 本节为全方案的**唯一真源**。分册只能补充细节，**不得改字段语义**；冲突以本节为准。

### 3.1 取景盒类型 `FrameRect`

```ts
/** 取景盒：徽章 UV（与片元 badgeUv 同域）。[x0,y0,x1,y1] 或具名对象二选一，本方案统一用数组以复用 main 的 extent 形态 */
type FrameExtent = [number, number, number, number];  // [x0, y0, x1, y1]，单位 UV，满足 x1 > x0 且 y1 > y0
```

### 3.2 `NS.layerFrame` 对外接口（`js/layer-frame.js`，新文件）

```ts
interface ProviderCtx {
  extentOf(t: Transform, radiusUv: number): FrameExtent | null;
  worldTransform(item: PatternItem): Transform;   // 与 main.patternWorldTransform 同一函数
}

interface Transform { x: number; y: number; scale: number; rotation: number }  // x/y 为 px@2048，scale 无量纲，rotation 为度

interface BoxSettledOpts { res: number /* bake 密度 e.g. 1024 */ }

/** 单框旋转后的 AABB（与 textExtent.boxRect 同式；半径按 rect 自身） */
boxAabb(box: { rect: {x,y,w,h}; rotation?: number }): FrameExtent | null

/** 单位圆的旋转 AABB（与 renderer.extentOf 同式）。radiusUv 缺省 0.5 */
circleAabb(t: Transform, radiusUv?: number): FrameExtent

/** 取景盒的唯一计算入口。返回 null 表示「无内容可取景」——调用方必须按原样回退到画布全域 [0,0,1,1] */
frameRect(st: State, rs: RenderState, ctx: ProviderCtx): FrameExtent | null

/** 该框的可见像素能否被已缓存的烘焙位图覆盖（用于判断是否需要同步重烘焙） */
boxSettled(box: TextBox, bm: BakedBitmap | null | undefined, opts: BoxSettledOpts): boolean

/** 该框在画布上是否「看得见」（与 selection-overlay.render 的过滤口径一致） */
boxVisible(box: TextBox): boolean
```

`rs` = 渲染状态快照，由 `main.createRenderState()` 产出：

```ts
interface RenderState {
  patternSlots: Array<{ sdf: unknown | null; visible: boolean }>;  // 来自 main.syncPatterns 的槽序，与 state.patternItems 一一对应
  baseSdf: { res: number; badgeRadiusPx: number } | null;
  baseEnabled: boolean;     // = state.base.enabled
  baseVisible: boolean;     // = state.baseVisible && state.base.enabled，且 baseDebug 不为 3
  patternVisible: boolean;  // = state.patternItems.length > 0，且 baseDebug 不为 1/2
  textVisible: boolean;     // = state.textVisible !== false
}
```

**`frameRect` 的判定规则（按顺序，命中即返回）**

| 顺序 | 条件 | 返回 |
| --- | --- | --- |
| 1 | `st.layerMode === 'group'` | `extentOf(·)` 并集：所有 `rs.patternSlots[i].visible && sdf` 的图案项（`worldTransform`，radius 0.5）∪ 底座（`baseTransform`，radius `baseSdf.badgeRadiusPx/baseSdf.res`，且 `baseVisible`）∪ 文本（`textExtentRect` 同口径）；**全空 → 回退 `[0,0,1,1]`** |
| 2 | `st.layerMode === 'base'` 且 `baseVisible` | `extentOf(st.baseTransform, r)`；无底座 SDF → `[0,0,1,1]` |
| 3 | `st.layerMode === 'pattern'` 且 `patternEditTarget === 'group'` | 所有**可见**图案项的并集（`worldTransform`，radius 0.5）；全空 → `[0,0,1,1]` |
| 4 | `st.layerMode === 'pattern'` 且 `patternEditTarget === 'item'` | `extentOf(worldTransform(activePattern), r)`，`r = sdf.badgeRadiusPx / sdf.res`；无 sdf → `[0,0,1,1]` |
| 5 | `st.layerMode === 'text'` | **恒定 `[0,0,1,1]`**（文字坐标系就是画布坐标系，画框即边界，见 D4 依据 §5.3-R3） |
| 6 | 其它（`layerMode` 缺省/非法） | `[0,0,1,1]` |

> **【决策】** 文本层永远 `[0,0,1,1]`。理由：文本框 rect 是画布 UV（`text-layers.js:7`、`selection-overlay.applyEl` 的 `m.left + r.x*m.D`），文本层不存在独立的平移/缩放/旋转容器，所以「该层的可操作范围」天然就是整块画布。这也是 B4 中「框在画布外」时缩略图仍能显示框跑出画框的原因。

### 3.3 隔离渲染契约（`renderer.js` 新增）

```ts
/** 唯一允许写精灵可见性的隔离入口。返回 restore()，必须放在 finally */
isolateLayer(kind: 'pattern' | 'base' | 'group' | 'pattern-item' | 'text',
             opts?: { patternIndex?: number }): () => void
```

规则：

1. `pattern`：所有 `patternSlots[i].visible && sdf` 置 true；`baseSprite`、`textSprite`、`previewSprite` 置 false。
2. `base`：仅 `baseSprite`（且 `baseSdfInfo` 存在）true；其余 false。
3. `group`：图案 + 底座按各自可用性 true；文本、预览 false。
4. `pattern-item`（需 `opts.patternIndex`）：仅该槽 true（要求 `sdf` 存在）；其余 false。**索引越界 → 全部 false 并返回 no-op restore**。
5. `text`：**图像类内容全关**（图案、底座、文本、预览），因为文本缩略图走 CPU 合成（§4.3）。
6. 与 `captureLayerThumbnail` / `capturePatternThumbnail` 的关键差异：**`restore()` 不再恢复「旧值」，而是统一调用 `applyVisibility()`**，让可见性回到 `showPattern/showBase/showText` 的权威口径，杜绝「截图过程中被 ticker 抢帧导致精灵残留隐藏」的闪烁类缺陷（`layer-stack.js` 旧代码 `renderer.js:696-708`、`712-727` 即属此类：`setTimeout` 内的 rAF 重绘与 restore 之间存在竞态窗口）。

### 3.4 缓存条目契约（`layer-stack.js` 内部）

```ts
interface ThumbEntry {
  sig: string;    // 内容签名，见 §3.5
  url: string;    // data:image/png;base64,…
  at: number;     // Date.now()，仅用于 LRU 淘汰排序，不参与「是否陈旧」判定
}
// key = item.id（'group' | 'pattern' | 'base' | textLayerId | patternItemId）
// 容量上限 THUMB_CACHE_MAX = 32，超出按 at 升序淘汰（同时淘汰对应 <img> 的旧 src）
```

### 3.5 内容签名 `sig`（替代旧 `sigOf`）

旧的 `sigOf`（`layer-stack.js:36-46`）只覆盖了「变换 + 图案文本」，漏了字体、描边、烘焙版本、显隐等。新签名**必须**覆盖下表全部字段，缺一项就是一处潜在的陈旧缩略图：

| 层 | 必需字段 |
| --- | --- |
| 图案 | `st.layerMode`, `st.patternEditTarget`, `st.activePatternId`, 每个 `patternItems[i]` 的 `{id, visible, transform{x,y,scale,rotation}, sdf?.res, sdf?.badgeRadiusPx}` |
| 底板 | `st.layerMode`, `base.enabled`, `baseVisible`, `baseDebug`, `baseTransform{x,y,scale,rotation}`, `baseSdf?.res`, `baseSdf?.badgeRadiusPx` |
| 整体 | 上面两行全部 + 所有可见文本层的 `{id, z, visible}` 与每框的 `{id, z, visible, rect, rotation}` |
| 文本层 | 该层 `{id, visible, opacity, z}` + 每框 `{id, z, visible, rotation, rect{w,h}, fill, font, weight, fontSize, content, layout, material, stroke, outline, shadow, stretchX, stretchY}` + **烘焙版本** `st.boxVersion[layerId+':'+boxId]` + `st.boxBaked[key]?.version` + `st.mat?.key`（材质槽 0 继承全局材质，`layer-thumb.js:28`） |
| 图案项（子卡） | `{id, visible, transform}` + 索引 + `st.mat?.key` |
| 全局 | `st.textAtlasRes`（缺省 `2048`）、`st.textMatOn !== false` |

**签名实现规范**：统一走一个 `sig(obj)` → `JSON.stringify`，对象字段序固定（按上表书写顺序），数值由 `round6(v) = Math.round(v * 1e6) / 1e6` 归一，避免浮点尾差导致无谓重算。

### 3.6 缓存约束表

| 字段 | 约束 | 校验失败处理 |
| --- | --- | --- |
| `sig` | 必须严格等于本次计算的签名 | 不等 → **立即重算**（禁止返回旧 url） |
| `url` | 以 `data:image/png` 开头 | 否则视为 miss |
| `frameRect` 返回值 | `x1 > x0 && y1 > y0`，且四项均为有限数 | 否则回退 `[0,0,1,1]` |
| `size` | 整数，`48 ≤ size ≤ 256` | 钳制到该区间；缩略图默认 128、图案项子卡 96 |
| `patternIndex` | `0 ≤ i < patternSlots.length` | 越界 → 空转（全隐藏渲染只得到空图，不报错） |

### 3.7 迁移表（旧 → 新）

| 旧字段/函数 | 新字段/函数 | 规则 |
| --- | --- | --- |
| `layer-stack.sigOf()` | `layer-stack.thumbSig()` | 直接替换；新签名是旧签名的超集，序列化格式不要求兼容（纯内存缓存） |
| `layer-thumb.textLayerDataUrl(layer, size, getBitmap, ctx)` | 保留签名，内部改为「整块画布取景 + 画框」 | 调用方无感知；返回的 data URL 语义从「内容裁切」变为「画框等比」 |
| `renderer.captureLayerThumbnail(id, maxSize)` | `renderer.isolateLayer()` + `layerThumb.frameDataUrl()` | 保留旧函数导出 1 个版本周期，内部委托新管线（便于平滑回滚） |
| `renderer.capturePatternThumbnail(index, maxSize)` | 同上（`kind:'pattern-item'`） | 同上 |
| `renderer.cropToContent(canvas)` | 删除 | 唯一调用方是 `captureThumbnail`；后者用于**快照**缩略图（`main.js:3664`），仍保留 `cropToContent`，**但图层缩略图不再使用它** |
| `layerStack.invalidate(id)` | `layerStack.syncFromState(st)` + 内部 `invalidateThumb(id)` | 新入口自动判定，不再要求调用方手动 invalidate |

---

## 4. 关键管线 / 流程

### 4.1 管线 A：图案 / 底板 / 整体 / 图案项缩略图

| 步骤 | 做什么 | 实现要点 | 失败 / 降级 |
| --- | --- | --- | --- |
| A1 | 取签名 | `sig = thumbSig(item, st, layer)`（§3.5） | 签名抛错 → 走 A7 降级（占位） |
| A2 | 查缓存 | `hit && hit.sig === sig` 才可用 | 任何不符 → 继续 A3，**不得返回旧 url** |
| A3 | 求取景盒 | `ext = layerFrame.frameRect(st, rs, ctx) || [0,0,1,1]` | 非有限/退化 → `[0,0,1,1]` |
| A4 | 隔离 | `restore = renderer.isolateLayer(kind, {patternIndex})` | `renderer` 未就绪 → 返回 `null` → 占位 |
| A5 | 渲染 | `tex = renderer.renderOffscreen(ext, size)`：共享 `app.renderer` + 共享 `RenderTexture(square7)`，`renderTexture` 设置为 UV 缩放到 `ext` | 分配纹理失败 / 上下文丢失 → 捕获 → `null` |
| A6 | 编码 | 把 `tex` 画进 2D canvas，叠画框线，`toDataURL('image/png')` | `toDataURL` 抛错（画布被污染）→ `null` |
| A7 | 复原 | `restore()` **在 finally 中执行**，内部调 `applyVisibility()` | 复原抛错 → `console.warn`，不得冒泡 |
| A8 | 落缓存 | `thumbCache.set(id, {sig, url, at})`，超容量淘汰 | — |

**`renderOffscreen` 的精确做法（唯一实现，禁止各处分叉）**

1. 记录 `stageScale = app.stage.scale.x/y`、`stagePos = app.stage.position.x/y`。
2. 把 `layerRoot` 从 `app.stage` 摘下（`app.stage.removeChild(layerRoot)`），挂到一个**临时 Stage**（避免在主 Stage 上做 UV 变换时把 `app.stage` 的其它子节点一并移动）。
3. 设 `tempStage.scale = { x: app.renderer.width / (ext[2]-ext[0]) , y: app.renderer.height / (ext[3]-ext[1]) }`，`tempStage.position = { x: -ext[0] * scaleX, y: -ext[1] * scaleY }`。
4. `app.renderer.render(tempStage, { renderTexture: sharedRT, clear: true })`。
5. `restore`：摘下再挂回 `app.stage`，写回 `stageScale/stagePos`；`renderer.render(app.stage)` 立即补一帧。
6. 读回：`sharedRT` 用 `PIXI.RenderTexture.create({ width: size, height: size })` 并设 `resolution = 1`，渲染前 `app.renderer.resize` **不要**改（改用 tempStage 缩放达到目标尺寸）。

> **【待确认 Q1】** PIXI 7.4.2 的 `renderer.render(displayObject, { renderTexture })` 是否会隐式使用 `displayObject` 自身的 `transform` 与 `filter.padding`。若实测发现滤镜 padding 被临时 Stage 的 scale 放大，则改用文案 B（见 §12 Q1），即渲染到 **1024×1024 离屏**后再用 2D canvas 缩放。**在 Q1 定案前，A5 的实现必须按文案 B（离屏 1024 再缩）先落地**——这条不影响验收，只影响峰值显存（1024²×2 buffer ≈ 16MB）。

### 4.2 管线 B：文本层缩略图

| 步骤 | 做什么 | 实现要点 | 失败 / 降级 |
| --- | --- | --- | --- |
| B1 | 取签名 | §3.5 文本行 | 抛错 → 占位 |
| B2 | 查缓存 | 同上（命中即返回） | — |
| B3 | 取景盒 | 恒定 `[0,0,1,1]` | — |
| B4 | 逐框同步烘焙 | 对每个"画布上看得见"的框：`bm = baked[key]`；若 `!layerFrame.boxSettled(box, bm, {res})` → `main.handlers.onSyncBoxBake(layerId, boxId)` 同步重烘一次 | 重烘抛错 → 沿用旧 `bm`，继续 |
| B5 | 合成 | `NS.textBake.compositeAtlas` 不宜复用（它会把全部层烘到 atlas）；改为在 `layer-thumb` 内用 2D canvas 直接合成：每框位图 → 按 `materialColor` 上色 → 按 `rect`/`rotation` 画到画布坐标系 | 单框位图缺失 → 该框跳过（不画蓝灰方块，见 R4） |
| B6 | 缩放 + 画框 | 画布坐标 0..1 等比映射到 `size×size`，叠画框 | — |
| B7 | 落缓存 | 同 A8 | — |

**B4 的必要性（关键根因）**：`refreshBox` 只在"形状级脏"时重烘（`main.js:768-795`），而 `bakeBox` 会在 `layoutBox` 中把 `fit:'text'` 框的 `rect` 改写成内容包围盒（`text-bake.js:306-310`）。当内容变短时 `rect` 变小、旧位图还在，若文本层不是当前激活层，就**没有任何路径**触发重烘——旧位图会以旧尺寸被 `layer-thumb` 画出来，这就是「缩略图显示的范围和画布不一致」的核心来源之一。

**`boxSettled` 判定规则**：满足任一条即视为已 settled（无需重烘）：
1. `bm` 为空 → 未 settled（必须重烘）。
2. `box.fit === 'fixed'` → settled（固定框不会改 rect，纹理只取决于内容，而内容变更必有签名变化 → 缓存 miss）。
3. 由 `volume(box)` 推出的内容包围盒：
   - 宽 `W = sum(advance(ch)) + letterSpacing*(n-1)`，`advance(ch) = measurePx(ch, box.fontSize)`（与 `text-layout-v4` 同字体串）
   - 高 `H = 1 * lineHeight * fontSize`（单行；多行时 `H *= 行数`，行数 = 按 `overflow:'wrap'` 与 `W / rect.w` 估算的上取整，**保守取大**）
   - 贴边量 `extra = ceil(strokeW/2 + shadowBlur/2 + max(|dx|,|dy|))`
   - 若 `|rect.w - W/2048| ≤ tolerance` 且 `|rect.h - H/2048| ≤ tolerance` 且 `W/2048 + 2*extra/2048 ≤ rect.w + tolerance` → settled
   - `tolerance = 2 / res`（`res` = bake 密度，1024 时 ≈ 0.002 UV）
4. 其它情况 → **未 settled**（宁可多烘一次，不可画旧图；重烘成本由 §7 预算兜底）

> **【决策】** 判定失败方向一律偏「未 settled」。

### 4.3 管线 C：空层与落空占位

| 情形 | 缩略图内容 | 理由 |
| --- | --- | --- |
| 文本层可见框数 = 0（全隐藏或全删） | 只画画框 + 居中「空」图标（`.layer-thumb.placeholder`），**不画内容** | 画布上确实什么都看不到 |
| 文本层有框但框已烘焙且像素覆盖为 0（B4 内容为空） | 只画画框 + 占位图标 | 与画布一致：画布也是空的 |
| 文本层有框但**尚未烘焙**（首次进入） | 画框 + 该框的虚线轮廓（表示"该框存在但暂无像素"） | 不能让用户误以为框不存在 |
| 图案层无图案 / 底板层未启用 | 画框 + 占位图标 | — |
| 缩略图生成失败 | `.layer-thumb.placeholder`（棋盘格 + 类型图标） | 绝不显示 stale 内容 |

> **【决策】** 占位统一用 `div.layer-thumb.placeholder > i.lt-icon`（`::before` 画符号），不使用 emoji（跨系统渲染不一致，见 `layer-stack.js:24` 的既有约定）。符号：文本 `Aa`、图案 `◈`、底板 `◉`、整体 `⊕`、空层 `∅`。

### 4.4 管线 D：失效与刷新

| 触发源 | 位置 | 动作 |
| --- | --- | --- |
| 任意 `sync()` | `main.js:537-567` 末尾 | `NS.layerStack.syncFromState(state)`（**唯一新增调用点**） |
| `syncFromState` 内 | `layer-stack.js` | 算「状态指纹」`stSig`（= 所有卡片 sig 的拼接哈希）；若 `stSig === lastStSig` 直接返回；否则标脏 + `requestAnimationFrame(renderNow)` |
| 层被删除 | `removeTextLayer` / `removePattern` | `thumbCache.delete(id)` + 从 `lastStSig` 移除（`sync()` 之后自然完成） |
| 图案项重排 | `onMovePatternTo` | 签名含 index，自然失效 |
| 撤销 / 重做 | `history.restore` → `sync()` | 自然失效 |
| 快照应用 | `resetAll` → `updateLayerBar`→`render()` | 自然失效 |
| 字体加载完成 | `setTextFont().then` → `refreshBox` → `sync()` | 自然失效 |
| 烘焙完成 | `refreshBox` 后必然 `sync()` | 自然失效 |

> `render()` 仍保留为公开入口（`ui.updateLayerBar` 调它），内部改为「标脏 + rAF」，与 `syncFromState` 共用同一条路径。

---

## 5. 逐项落地

### 5.1 问题 ① 图案 / 底板 / 整体缩略图取景与画布不一致

**目标**：G1。缩略图是整块画框的等比缩小副本。

**根因**

- `renderer.js:956-971` `captureThumbnail`：先 `extract.canvas(layerRoot)`，再 `cropToContent(src)`（`renderer.js:928-953`）——**裁到非透明内容的外接框**，且 `pad = 4` 屏幕像素。
- `renderer.js:961-966` 再按 `maxSize / max(w,h)` 等比缩放，**宽高各自取整**，得到 128×97 这类非方形图。
- `css/style.css:150-153` `.layer-thumb { width:40px; height:40px }` 且未写 `object-fit` → 默认 `fill`（等价 `cover`，**裁切**）→ 一张 128×97 的图被裁掉上下各约 16%，而 128×128 的方形图勉强不被裁。
- 结果：图案层缩略图**只显示图案本身**，画布白框、底座外轮廓、画布四周的留白全部消失。用户对比画布（有圆盘、有留白、有画框）与缩略图（只剩一块图案），自然判定「不同步」。

**改动（逐条）**

| 编号 | 文件:行 | 改动 |
| --- | --- | --- |
| ①-1 | 新建 `js/layer-frame.js` | 实现 §3.2 全部接口；`circleAabb` 与 `renderer.extentOf`（`renderer.js:813-823`）**逐式一致**；`boxAabb` 与 `textExtent.boxRect`（`text-extent.js:22-34`）**逐式一致** |
| ①-2 | `js/main.js:2189-2218` | 抽出 `layerExtentFrom(sel)`、`patternStackExtentFrom(sel)`、`textExtentRectFrom(sel)`，原 `layerExtent()` 改为 `layerExtentFrom({patterns:true,base:true,text:true})`（行为不变，`exportExtent` 同样复用） |
| ①-3 | `js/main.js:3928-3939` | `NS.debug` 增加 `get renderState()`，返回 §3.2 的 `RenderState`；新增 `NS.layerFrameCtx = { extentOf: NS.renderer.extentOf, worldTransform: patternWorldTransform }`（在 `rendererReady` 后赋值，`main.js:3883-3896` 区块） |
| ①-4 | `js/renderer.js` 新增 | `isolateLayer()`（§3.3）、`renderOffscreen(ext, size)`（§4.1）；**不新增任何 `PIXI.Filter`** |
| ①-5 | `js/layer-thumb.js` | 新增 `frameDataUrl(item, st, layer, {size})`，图案/底板/整体走管线 A，文本走管线 B |
| ①-6 | `js/layer-stack.js:48-72,189-210,376-389` | `thumbOf` 改走 `frameDataUrl`；所有 `<img class="layer-thumb">` 统一 `width/height` 不变（CSS 处理） |
| ①-7 | `css/style.css:150-153` | `.layer-thumb` 增加 `object-fit: fill; background-color: var(--panel)`，保留棋盘格 |

**验收**：S-1、S-2。

### 5.2 问题 ② 文本层缩略图内容集合与画布不一致

**目标**：G2、G5。

**根因**

- `layer-thumb.js:74-79`：位图缺失时画 `rgba(47,111,237,0.18)` 的实心矩形，且 `continue` **完全不理会 `b.rotation`** → 旋转框在缩略图里显示成一个正放的蓝块，位置/朝向与画布完全不同。
- `layer-thumb.js:42-45` 过滤 `visible === false`，但**没有过滤掉「已烘焙且像素为空」的框**；而画布（`text-bake.compositeAtlas`）同样跳过空像素框，于是缩略图会用一个"框大小"的遮罩画出内容（因为遮罩是自己画的蓝块），画布却是空的。
- `layer-thumb.js:47-58` 取框的**联合 AABB** 为取景——当只有 1 个框时，缩略图里这 1 个框占满整张缩略图；而画布上这个框只占画布的一小块。**「缩略图显示的范围」与「画布上该层的范围」因此根本不同**。
- `layer-thumb.js:93-99` 用 `layer.opacity` 作用到每个框，但画布 atlas 也是这样 over 合成的，此处**不是**根因，保持。
- 未同步烘焙（§4.2 B4）：内容变短后 `rect` 已被 `layoutBox` 改写，但位图还是旧的、更大的尺寸 → 缩略图按新 `rect` 拉伸旧位图，文字被压缩变形，画布上却是清晰的新内容。

**改动（逐条）**

| 编号 | 文件:行 | 改动 |
| --- | --- | --- |
| ②-1 | `js/layer-thumb.js:47-66` | 删除联合 AABB 取景，改为 `frames = [[0,0,1,1]]`（画框）；`scale = size`，`ox = oy = 0` |
| ②-2 | `js/layer-thumb.js:74-79` | 位图缺失分支改为：画**带旋转的虚线框轮廓**（`strokeStyle:'rgba(47,111,237,.45)'`，`lineWidth = 1`，`setLineDash([2,2])`），不填充 |
| ②-3 | `js/layer-thumb.js` 新增过滤 | 位图存在但 `bm.coverage === 0 && b.content.trim() === ''` → 完全跳过该框（与画布一致） |
| ②-4 | `js/layer-thumb.js` 新增 | 结束时只在「无任何已绘制框且无轮廓」时返回纯画框图（管线 C 第 1、2 行） |
| ②-5 | `js/main.js` 新增 handler `onSyncBoxBake(layerId, boxId)` | 同步调用 `refreshBox`，返回新位图；**不写历史**（烘焙是派生态） |
| ②-6 | `js/layer-thumb.js` 管线 B4 | 见 §4.2 |
| ②-7 | `js/layer-frame.js` | `boxSettled()` 按 §4.2 规则实现 |

**验收**：S-3（隐藏框）、S-4（无泄漏）、S-6（空层）。

### 5.3 问题 ③ 缓存陈旧、`invalidate` 零调用

**目标**：G3。

**根因**

- `layer-stack.js:53-58`：签名不匹配时，若距上次生成 < 300ms，**返回旧 url 并预约 320ms 后重绘**。这是"先错后对"的补偿式设计——只要用户在这 300ms 内停手（最常见的交互：快速拖一下松手），预约的重绘会在 `render()` 内再次 `thumbOf`，但此时 `hit.t` 已被刷新过，**有可能再次进入 300ms 分支**（`hit.t` 只在真正生成时才更新，所以第二次必定生成——但前提是 `render()` 真的被调用；而 `render()` 只由 `updateLayerBar`/`setSideTab` 驱动，`sync()` 不驱动它）。
- `layer-stack.js:502-505` `invalidate()`：全工程 grep 结果为 **0 处调用**（`grep -r "invalidate(" js/` 只命中定义处）。
- `main.sync()`（`main.js:537-567`）已经包含 `NS.selectionOverlay.sync()`、`NS.patternOverlay.sync()`，但**不含图层栈**。也就是说：**画布的覆盖率最高的刷新入口 `sync()` 根本没通知图层栈**。

**改动（逐条）**

| 编号 | 文件:行 | 改动 |
| --- | --- | --- |
| ③-1 | `layer-stack.js:53-58` | **删除 300ms 分支**。命中仅当 `hit.sig === sig` |
| ③-2 | `layer-stack.js:36-46` | `sigOf` → `thumbSig`（§3.5） |
| ③-3 | `layer-stack.js` 新增 `syncFromState(st)` | 计算全局状态指纹（所有卡片 sig 拼接的 FNV-1a，与 `main.svgSig` 同算法）；与 `lastStSig` 相同则直接返回；否则 `invalidateThumb(missingIds)` + `render()` |
| ③-4 | `main.js:560-562` | 在 `selectionOverlay.sync()` 之后追加 `if (NS.layerStack && NS.layerStack.syncFromState) NS.layerStack.syncFromState(state);` |
| ③-5 | `layer-stack.js:502-505` | `invalidate(id)` 保留为薄封装（转调内部 `invalidateThumb`），并在注释中注明「新代码请用 syncFromState」 |
| ③-6 | `layer-stack.js:13` | `thumbCache` 加容量上限 32 + LRU 淘汰 |
| ③-7 | `layer-stack.js:496-500` | `render()` 改为「若已有 rAF 计划则直接 return；否则标脏 + rAF」，保持合并 |

**验收**：S-5。

### 5.4 问题 ④ 缩略图与操作范围不一致（选中态、纹理分叉）

**目标**：G2 —— "缩略图显示的范围"必须等于"实际选中该图层可以操作的范围"。

**根因（三处语义分叉）**

1. **图案层整体态**：画布上 `patternEditTarget === 'group'` 时，可操作的是**全部可见图案项 + 整体缩放平移**（`layerTargets()`，`main.js:2259-2266`），但缩略图 `captureLayerThumbnail('pattern')` 只画精灵可见性为真的项——**单看没有 bug**。真正的分叉在 `pattern-overlay.js:124-125`：单项态才画虚线框，整体态画布上**没有任何框**，而缩略图里却是一个有边界的图。此时「缩略图的范围」没有对应的可操作边界。
   → **处置**：整体态的取景改为**全部可见图案项的并集**（§3.2 规则 3），与 `patternStackExtent()` 同式；这样缩略图的边界 = 整体缩放平移的作用范围。
2. **底板层**：`pattern-overlay` 不画底板框，但 `patternOverlay.sync()` 的 `show` 条件含 `st.layerMode === 'pattern'`，即底板层**完全没有可视边界**。缩略图却以底座外轮廓为边界。
   → **处置**：本方案不新增画布边（非目标），但保证底板层缩略图的边界 = `extentOf(baseTransform, badgeRadiusPx/res)`，与 `zoomLayersAt` 作用在 `layerTargets()` 上的数学边界**完全同式**。这是"范围一致"能达到的最强口径。
3. **文本层**：选中态可操作范围是画布 0..1（含拖拽 `clampToCanvas`，`main.js:1743`），缩略图却是联合 AABB。
   → **处置**：§5.2 ②-1。

**改动**：已包含在 §3.2 规则 3/5、§5.2 ②-1 中；另需：

| 编号 | 文件:行 | 改动 |
| --- | --- | --- |
| ④-1 | `layer-frame.js` | `frameRect` 对 `layerMode:'pattern'` 的整体态使用 `patternStackExtentFrom({visibleOnly:true})` |
| ④-2 | `js/ui.js:1114-1126` | `updateLayerBar()` 的 hint 文案保持不动（不在本方案范围），但 `updateLayerStack()` 的调用保留 |

### 5.5 问题 ⑤ 隔离渲染的竞态与残留

**目标**：G4。

**根因**：`renderer.js:694-727` 两个 capture 函数用「记录 → 改 visible → 截图 → finally 恢复」模式。`app.renderer.extract.canvas()` 内部会**再渲染一遍**，但 PIXI 的 ticker 在 rAF 里也会渲染主 Stage。二者在同一帧内的执行顺序不确定，一旦 `extract` 之后的 `restore` 在 ticker 渲染前执行，用户就会看到一帧「只有图案/只有底板」的闪烁。更糟的是 `layer-stack.js:56` 的 `setTimeout(() => { thumbCache.delete(id); render(); })` 在 320ms 后再触发一次截图，形成**周期性闪烁窗口**。

**改动**：§3.3 的 `isolateLayer`（restore 统一调 `applyVisibility()`）+ ③-1（删除 300ms 定时器，消除周期性截图）。

**验收**：S-4 + 人工冒烟（附录 A「无闪烁」步骤）。

---

## 6. 测试矩阵

| 类型 | 覆盖 | 工具 / 命令 | 通过标准 | 频率 |
| --- | --- | --- | --- | --- |
| 单测：取景纯函数 | `layer-frame.js` 全部导出（`boxAabb`/`circleAabb`/`frameRect`/`boxSettled`） | `node test-layer-frame.cjs`（新增，体例同 `test-text-extent.cjs`） | 断言条数 ≥ 40，全部通过；`circleAabb` 与 `renderer.extentOf` 在 100 组随机 `(scale,rotation)` 上 **误差 ≤ 1e-12** | 每次提交 |
| 单测：签名契约 | `layer-stack.thumbSig` 覆盖 §3.5 全字段 | `node test-layer-thumb.cjs`（新增，用 `jsdom`-less 的 `global.window` + DOM stub） | 对每个字段单独改动一次，`sig` **必须**变化（≥ 24 个字段 → ≥ 24 条断言） | 每次提交 |
| 集成：像素比对 | S-1 ~ S-6 | `node scripts/layer-thumb-regression.mjs`（在已有 `scripts/` 下新增，用 Puppeteer 未引入则用现有 headless 方案，见 §12 Q2） | 见 §1.3 S-1~S-6 数字 | 每个 P0 任务完成 + 发版前 |
| 回归 | 既有全部脚本 | `Get-ChildItem test-*.cjs \| ForEach-Object { node $_ }` | 全部 `exit 0`；`test-layer-entry.cjs` ≥ 53/53 | 每次提交 |
| 性能 | S-7 | 同集成脚本，内置 `performance.now()` 打点 | P50 ≤ 8ms、P95 ≤ 20ms | 每个性能相关改动 |
| 人工冒烟 | 附录 A 脚本 | 手工 | 逐步通过 | 发版前 |

---

## 7. 性能预算

**测量点**：`layerThumb.frameDataUrl` 入口到返回 data URL 的墙钟时间；单卡。场景 B3（2 图案 + 1 底座 + 3 文本层）；128px。

| 指标 | P50 | P95 | 基线（当前实现） | 判定 |
| --- | --- | --- | --- | --- |
| 单张缩略图生成 | ≤ 8ms | ≤ 20ms | 图案类约 3–6ms（`extract.canvas` + `cropToContent` 的 O(w·h) 扫描在 128px 时约 2ms）；文本类约 1–3ms | P95 超标必须说明；**超 1.2 倍（24ms）直接判失败** |
| 首帧全量重建（10 张卡） | ≤ 60ms | ≤ 120ms | ~30ms | 同上 |
| 拖拽期间每帧额外开销 | ≤ 2ms | ≤ 5ms | 0ms（旧实现靠 300ms 节流规避） | 同上 |
| 内存：缩略图缓存 | ≤ 4MB（32 × 128×128×4 ≈ 2MB + base64 膨胀到 ≈ 2.7MB） | 同上 | 无上限 | 超限直接判失败 |

**兜底**：若 P95 超标且无法在实现内解决，启用 §12 Q3 的降级开关（拖拽期间降 `size` 到 96）。

---

## 8. 风险登记册

| 编号 | 风险 | 概率 | 影响 | 分数 | 触发信号 | 缓解 | 兜底 | Owner |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| R1 | PIXI `render(displayObject, {renderTexture})` 对滤镜 padding / `outputFrame` 的处理与预期不符，导致缩略图整体偏移或内容被切 | 中(3) | 高(4) | **12 高** | 集成比对 S-1 失败且失败区域集中在边缘 | 先落地文案 B（1024 离屏 + 2D 缩放），把 UV 变换交给 2D canvas 的 `drawImage` | 直接禁止使用 RenderTexture，全部走「渲染整帧到主 canvas 再 `drawImage` 裁剪」 | 渲染 |
| R2 | 离屏渲染时改精灵 `visible` 与 ticker 抢帧 → 画布闪烁 | 中(3) | 中(3) | 9 | 冒烟出现 1 帧闪烁 | `isolateLayer` 的 restore 调 `applyVisibility()`；离屏渲染前后各 `render(app.stage)` 一次 | 关闭 `autoStart`，截图期间 `app.ticker.stop()`，结束后 `start()` | 渲染 |
| R3 | `boxSettled` 判定过于宽松 → 又出现旧位图拉伸 | 中(3) | 高(4) | **12 高** | 长文本改短后变形 | 规则 3 的 `tolerance` 取 `2/res`；**保守取大**的高度估算 | 一律判「未 settled」（每次缩略图都重烘一次），用 S-7 预算兜底 | 算法 |
| R4 | 同步重烘在拖拽路径上造成卡顿（`frameDataUrl` 在 rAF 内执行） | 中(3) | 中(3) | 9 | 拖拽掉帧 P95 > 20ms | 只对「非当前激活层」+「未 settled」的框重烘；当前层的框在 `onMove` 内已被 `refreshBox` 覆盖 | 拖拽手势期间（`boxGesture` 非空）跳过 B4 同步重烘，松手后补 | 交互 |
| R5 | 文本层取景改为整块画布后，小字号文字在 40px 缩略图里不可辨 | 高(4) | 低(2) | 8 | 用户体验反馈「看不清」 | 这是 G1 的必然代价；通过卡片 hover 放大预览（**不做**，进待确认 Q4） | 提供 `title` 提示层名与框数 | 交互 |
| R6 | 已有测试脚本假设了旧缩略图行为（`test-pattern-multi.cjs:41` 断言导出名；`test-anim-export.cjs:44` 读 `NS.layerThumb`） | 中(3) | 低(2) | 6 | 回归脚本 FAIL | 保留旧导出名 1 个版本周期（§3.7） | 同步更新测试断言 | QA |
| R7 | `frameRect` 依赖 `state.baseDebug` 等 UI 调试开关，遗漏导致背景层出现在缩略图 | 中(3) | 中(3) | 9 | S-4 失败 | 把 `baseDebug` 计入签名与 `frameRect` | `isolateLayer` 内部再校一遍 `showPattern/showBase` | 架构 |

> 分数 = 概率 × 影响；≥ 12 为高风险，阶段门必须复核。

---

## 9. DoD 与阶段门

### 9.1 通用 DoD（每个任务都必须满足）

1. 改动可按 `git diff` 逐行复核；无可疑死代码（删除的 `cropToContent` 调用、`sigOf` 必须真的移除而非留注释）。
2. 每个新增导出函数都在 `test-*.cjs` 里有 ≥ 1 条断言；`layer-frame.js` 断言 ≥ 40 条。
3. 既有 `test-*.cjs` 全绿。
4. 集成比对 S-1 ~ S-6 全绿。
5. 性能 S-7 达标。
6. `README.md` 的模块清单（若有 `js/layer-frame.js` 相关描述）与 `docs` 中的脚本加载顺序同步更新。
7. 不引入新运行时依赖。

### 9.2 阶段门

| 阶段 | 必须通过 | 阻断条件 | 签字人 |
| --- | --- | --- | --- |
| G0 评审 | 本总册 §3 契约定稿；§12 的 Q1/Q2 已有结论 | 任一高风险项 R1/R3 未给出兜底 | 架构 |
| G1（S1 完成） | `test-layer-frame.cjs` 全绿且 `circleAabb` 与 `extentOf` 等价性 100 组通过 | 误差 > 1e-12 | 架构 |
| G2（S2 完成） | S-1/S-2/S-4 全绿；R1 已在真实浏览器实测 | 离屏渲染偏移 > 1px | 渲染 |
| G3（S3 完成） | S-5 全绿；`grep "invalidate(" js/` 不再有「零调用」状态 | 存在任何返回旧 url 的路径 | 架构 |
| G4（S4 完成） | S-3/S-6/S-7/S-8 全绿；人工冒烟通过 | 任一红 | QA |

---

## 10. 演示脚本（10 分钟）

| 时间 | 动作 | 预期 | 失败兜底 |
| --- | --- | --- | --- |
| 0:00 | 打开 `index.html`（本地服务），观察「整体」「图案」「底板」三张卡 | 三张缩略图都是**整块画框**的等比缩小，圆盘居中、留白比例与画布相同 | 若只有内容无画框 → R1，切文案 B |
| 1:30 | 点「图案」卡进入图案层，滚轮放大图案 | 缩略图随之放大，但**画框不变**（取景是画布，不是内容） | 若画框跟着变 → `frameRect` 规则 3 写错 |
| 2:30 | 在「素材与参数」拖动整体缩放滑块 | 缩略图与画布同步变化；松手后立即一致 | 若滞后 > 1 帧 → ③-4 未接 |
| 3:30 | 新建文本层，输入「徽章」，拖出画布外 | 缩略图里能看到这块字**跑出画框边缘**（被裁掉的部分看不到），与画布一致 | 若看不到框 → ②-1 未改 |
| 5:00 | 隐藏一个文本框 | 该框从缩略图消失，其余不动 | 若仍在 → ② 的可见性过滤 |
| 6:00 | 把文本内容改短（长句 → 单字） | 缩略图中文字立即可辨、不拉伸变形 | 若变形 → B4/R3 |
| 7:00 | Ctrl+Z 撤销 3 次 | 缩略图与画布同步回退，无残留 | 若有残留 → ③-4 |
| 8:00 | 进入图案层，选中「图案 · 2」子卡 | 该子卡缩略图只含该图案，无其它图案/底板 | 若泄漏 → §3.3 规则 4 |
| 9:00 | 删除一个文本层 | 卡片消失，缓存中无残留 | 若残留 → ③-3 `invalidateThumb` |

---

## 11. 交付物清单

| 交付物 | 计划路径 | Owner | 验收 |
| --- | --- | --- | --- |
| 取景纯函数 | `js/layer-frame.js`（新） | 架构 | `test-layer-frame.cjs` ≥ 40 条全绿 |
| 隔离渲染 + 离屏渲染 | `js/renderer.js`（改） | 渲染 | S-1/S-4 绿；无新增 Filter |
| 缩略图统一出口 | `js/layer-thumb.js`（改） | 渲染 | S-1~S-6 绿 |
| 缓存与失效 | `js/layer-stack.js`（改） | 架构 | S-5 绿 |
| 状态注入 | `js/main.js`（改） | 架构 | `sync()` 内含 `syncFromState` |
| 样式 | `css/style.css`（改） | 交互 | `object-fit: fill` + 占位样式 |
| 单测 | `test-layer-frame.cjs`、`test-layer-thumb.cjs`（新） | QA | 全绿 |
| 集成比对脚本 | `scripts/layer-thumb-regression.mjs`（新） | QA | S-1~S-7 输出报告 |
| 文档 | `README.md`（模块清单）、本目录 `实施状态.md` | 架构 | 与实际代码一致 |

---

## 12. 待确认（TODO 集中区，实现方**不得**默认取值后开工）

| 编号 | 待确认项 | 当前默认行为 | 需要谁拍板 | 影响 |
| --- | --- | --- | --- | --- |
| Q1 | PIXI 7.4.2 离屏渲染的 `filter.padding` 与 `outputFrame` 语义（R1） | **先按文案 B 落地**：渲染到 1024² 离屏纹理 → 2D canvas 等比缩到 `size` | 渲染 Owner 实测定案 | 峰值显存 16MB vs 文案 A 的 2MB |
| Q2 | 集成像素比对脚本的运行方式（本工程 `scripts/` 下是否已有 headless 浏览器方案） | 先按「现有 `scripts/` 目录下 `*.mjs` 的方式」实现；若无 headless 能力，则**先只做单测**，把 S-1~S-6 降级为人工冒烟（附录 A） | QA Owner | S-1~S-6 自动化程度 |
| Q3 | 拖拽期间是否允许缩略图降尺寸到 96（性能兜底） | **默认不降**（先保正确性） | 交互 Owner | 拖拽帧预算 |
| Q4 | 是否新增「卡片 hover 放大预览」以缓解 R5 | **不做** | 产品 | 无 |
| Q5 | `.layer-thumb` 的棋盘格背景是否保留（Q1 之后画框外区域） | **保留**（与画布棋盘格语义一致） | 交互 Owner | 视觉 |

---

## 附：变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-01 | 初稿：总册 + 4 分册 + roles + p0 任务卡 |
