# 分册 04 · 面向设计的能力补充（G4）

> 父文档：`00-master.md`（唯一真源）。本册只补充实现细节，不改字段语义。
> 覆盖目标：G4。覆盖能力：F1 文字预设 / F2 材质同步 / F3 轮廓细节 / F4 轻量投影 / F5 光照动画 / F6 缩略图。
> 前置依赖：F2 依赖 02 册（材质闭环）；F4 依赖 03 册（拖影管线）；F6 依赖 F1/F2 的模型字段。
> **排序原则**：F1–F4 必须在 S1–S3 通过之后做（它们都建立在「画布全域 + 材质闭环 + 拖影」之上）；F5/F6 可与 F1–F4 并行。

---

## 0. 能力总览

| 编号 | 能力 | 解决的设计痛点 | 数据影响 | 人日 |
| --- | --- | --- | --- | --- |
| F1 | 文字预设（6 套，含版式 + 材质 + 阴影） | 新用户面对「五种布局 × 十几项参数」无从下手 | 只读数据 + 一个「应用」动作 | 1.0 |
| F2 | 材质同步（同层/全层/跟随图案层标记） | 多框多层的徽章材质不一致，手工逐个改 | 一次事务写多个框 | 0.5 |
| F3 | 轮廓细节（8 向外扩） | 金属字压在浅色底板上边界不清 | 3 个框级字段 + 烘焙 | 1.0 |
| F4 | 轻量投影（材质字也投影） | 材质字看起来像「贴纸」，没有压在底板上的纵深 | 1 个开关 + 1 个 uniform | 1.0 |
| F5 | 光照动画预览/导出 | 全息/色相滚动的动态卖点无法交付 | 无持久数据 | 1.5 |
| F6 | 缩略图按材质 | 侧栏缩略图全是同色，看不出哪层是金/银 | 无持久数据 | 0.5 |

---

## 1. F1 · 文字预设（`text-presets` v2）

### 1.1 现状

`js/text-layers.js:289-318` 的 `createPresets()` 只产出「5 种布局 + 1 个内容词」的空壳（内容 = 布局名，材质/阴影/描边全默认）。用户点完之后仍要逐项调。

### 1.2 数据契约

```ts
interface TextPresetV2 {
  id: string;              // 'preset-v2-title-arch' 等，稳定不变
  name: string;            // 按钮文案
  desc: string;            // tooltip：一句话说明用途
  layerName: string;       // 新建层的 name
  content: string;
  boxes: Partial<TextBoxV3>[];   // 1..3 个框（弧排主标题 + 直排副标题等）
}
```

- **不引入新字段**：`boxes[]` 里出现的键必须都在 `TextBoxV3` 契约内（`content/fontSize/font/weight/fill/stroke/shadow/material/heightOffset/layout/fit/rect/rotation`）。
- 预设**不含** `id`（新建时重新编号）、不含 `visible/locked/z`（按数组顺序赋 z）。
- 应用动作 = `handlers.onAddTextLayer(preset)` 的扩展：跑一遍 `clampBox` + 分配 id，写入 `state.textLayers`，**一次** `withHistory('应用预设')`。

### 1.3 6 套预设（数值即契约，验收照此逐项核对）

| id | 名称 | 内容 | boxes | 关键参数 |
| --- | --- | --- | --- | --- |
| `preset-v2-title-arch` | 主标题弧排 | `卓越服务` | 1 框 archUp | `fontSize 132, weight bold, layout{kind:'archUp', curvature 55, orientation 'out'}, material 1(铜), heightOffset 0.25, stroke{0}, fill '#ffd27a'` |
| `preset-v2-sub-straight` | 副标题直排 | `以匠心 · 铸经典` | 1 框 straight | `fontSize 56, weight normal, letterSpacing 4, material 7(平涂), fill '#f4efe2', stroke{width 6, color '#1b1b1b'}` |
| `preset-v2-ring-brand` | 环字品牌名 | `BRAND · SINCE 1998` | 1 框 ring | `fontSize 64, layout{kind:'ring', radius 0.4, spread 'full', orientation 'out'}, material 0(跟随图案层)` |
| `preset-v2-year-diagonal` | 年份斜排 | `2026` | 1 框 diagonal | `fontSize 160, layout{kind:'diagonal', flowAngle 30}, material 6(全息), heightOffset 0.3` |
| `preset-v2-outline-emphasis` | 描边强调 | `金榜题名` | 1 框 straight | `fontSize 120, weight '900', material 3(金), stroke{width 10, color '#5a3a00'}，且 `outline{on:true, width:10, color:'#1a1208'}`（F3） |
| `preset-v2-min-flat` | 极简平涂 | `设计之选` | 2 框 | 主框 `fontSize 110, material 7, fill '#2f6fed', shadowFx 轻投影关闭`；副框 `fontSize 44, letterSpacing 8, material 7, fill '#ffffff'` |

### 1.4 交互

| 位置 | 行为 |
| --- | --- |
| 文本卡模板区（`#text-presets`） | 6 个按钮，按上表顺序；`title = desc` |
| 应用后 | 选中新层、进入文本模式、`fit()` 只做「框在画布外时」的定位（不强制重置视图） |
| 已有层 | 模板按钮**只新建**，不覆盖当前层（避免误覆盖）；覆盖入口是右键菜单「用预设替换本层」（S4 之后再做，见 Q9） |

### 1.5 验收

| 编号 | 操作 | 通过标准 |
| --- | --- | --- |
| F1-1 | 依次点 6 个按钮 | 6 次都能建层；`textLayers` 数量 +1/次；每次只需一次撤销即可回到前状态 |
| F1-2 | 点「主标题弧排」 | 层内框的 `layout.kind === 'archUp'`、`material === 1`、`fontSize === 132`（逐项断言） |
| F1-3 | 1000×700 视口下点任意预设 | 文字完整可见（不依赖 S1 的 fit 也成立，因为 rect 在画布内） |
| F1-4 | 预设 → 快照 → 重载 | 与新建时逐字段一致（`test-text-serialize` 覆盖） |

---

## 2. F2 · 材质同步

### 2.1 语义

| 档位 | 作用域 | 写入字段 | 是否动布局 |
| --- | --- | --- | --- |
| A. 同步到同层其余框 | 当前层所有框 | `material`（+`materialFx`） | 否 |
| B. 同步到全部文本层（所有框） | 全部层全部框 | `material`（+`materialFx`） | 否 |
| C. 跟随图案层标记 | 单个框 | `material = 0` | 否 |

> 只同步「材质」，不同步颜色/描边/字号——避免「一键把设计稿改花」。阴影是全局的（03 册 D9），不在同步范围。

### 2.2 入口

| 位置 | 控件 |
| --- | --- |
| 文本卡材质槽行右侧 | 两个小按钮：`同层` / `全部`（`aria-label="材质同步到同层文本框"` / `"材质同步到全部文本框"`） |
| 画布框右键菜单 | 「材质 ▸ 同步到同层 / 同步到全部」 |

### 2.3 实现

```js
/* main.js —— 新增 handler，一次事务 */
handlers.onSyncTextMaterial = (layerId, boxId, scope /* 'layer' | 'all' */) =>
  withHistory('同步材质', () => applyTextOp({ op: 'syncMaterial', layerId, boxId, scope }));
```

`applyTextOp` 的 `syncMaterial`：
1. 找到源框 `b0`（必须可见且存在），取 `material/materialFx`；
2. 目标集合 = `scope === 'layer' ? 本层其它框 : 全部层全部框`（排除源框与隐藏框——隐藏框默认**也**同步，见 Q12 默认“是”，因为用户后续会打开）；
3. 逐个 `Object.assign` + `clampBox`，**只改** `material/materialFx`；
4. `state.textAtlas = null; syncTextPass(); sync(); NS.ui.updateTextPanel();`
5. 返回修改数量 `n`，UI toast `材质已同步到 ${n} 个文本框`。

### 2.4 验收

| 编号 | 操作 | 通过标准 |
| --- | --- | --- |
| F2-1 | 三层共 7 框，源框材质 3 →「全部」 | 7 框 `material === 3`；`materialFx` 全删；一次撤销全恢复 |
| F2-2 | 源框材质 7 →「同层」 | 同层其它框 = 7 且 `materialFx === 'flat'`；其它层不变 |
| F2-3 | 源框材质 0 | 目标框 `material === 0` 且 `materialFx` 删除（回到跟随图案层） |
| F2-4 | 隐藏框 | 同步后隐藏框也被更新（打开显隐即生效） |
| F2-5 | 渲染 | 同步后 atlas 重新合成一次（`Badge.debug.atlas.sig` 变化），不需重烘位图（`bake` 计数不变） |

---

## 3. F3 · 轮廓细节（8 向外扩）

### 3.1 为什么不是「描边加宽」

现有 `stroke` 是 Canvas2D 的 `strokeText`（居中描边：向外 `w/2`、向内 `w/2`），加宽会让**字面变瘦**、金属面变窄。设计上常见的「金属字 + 一圈底色」需要的是**纯向外**的外扩轮廓。

### 3.2 方案（候选与取舍）

「逐框轮廓参数 + 单张合成图」有两条路，本册**选 B**：

| 方案 | 做法 | 代价 | 结论 |
| --- | --- | --- | --- |
| A. 片元外扩 | 片元用 `uTextOutlineOn/Width/Color` 做 8 向采样外扩 | 参数只能**全局一套**（不能逐框），且每像素 16 次额外采样 | 不选（丢失逐框能力） |
| B. 烘焙期外扩 + 颜色图 A 三态 | `bakeBox` 在字面像素外扩 `ceil(width·R/2048)` 像素，写进颜色子图：字面 **A=255**、轮廓 **A=128**；`compositeAtlas` 先铺轮廓层再铺字面层 | 颜色图 A 通道语义从「是否字面」变成三态（0/128/255）；片元颜色覆盖条件要按 `isFace` 判断 | **选它**：逐框、零新纹理、零新 sampler |

片元端（文本 Pass 与预览 Pass 一致）：

```glsl
vec4 C = texture2D(uAlbedoTex, tc);
bool isFace    = (C.a >= 0.7);                    // 255 → 字面
bool isOutline = (C.a > 0.3 && C.a < 0.7);        // 128 → 轮廓

vec3 faceCol;
if (isOutline) faceCol = C.rgb * (0.9 + 0.1 * smoothstep(0.0, 4.0, dPx));   // 轮廓：纯色 + 轻微明暗
else           faceCol = textShade(...);                                     // 字面：材质
```

- 纹理约束：文本 Pass 里 `uAlbedoTex` 就是文本颜色图，`alphaMode: NPM` 直通（`renderer.js:375-384`），A=128 不会被预乘破坏；
- 颜色覆盖条件从 `C.a > 0.5` 改为 `isFace`（`uTextColorOn` 生效时轮廓不被当成字面盖色）；
- 兼容：改动前颜色子图 A 恒 255（`bakeBox` 里 `colorPixels` 直接拷贝字面 alpha，字面内为 255），因此 `A ∈ (0.3, 0.7)` 只会是轮廓像素。

### 3.3 数据契约

```ts
interface TextOutline {
  on: boolean;        // 默认 false
  width: number;      // px@2048, 0..24, 默认 6
  color: string;      // #rrggbb, 默认 '#000000'
}
// 挂在 TextBoxV3.outline（clampBox：on → Boolean；width clamp 0..24；color hex）
// boxShapeSig 必须包含 outline（改轮廓需要重烘）
```

### 3.4 实现步骤

| 步骤 | 文件 | 内容 |
| --- | --- | --- |
| 1 | `js/text-layers.js` | `defaultBox()` 加 `outline`；`clampBox` 夹紧；`boxShapeSig` 加入 `b.outline`；`deserialize` 缺省补 |
| 2 | `js/text-bake.js` | `bakeBox` 增加 `outline` 处理：在字面像素外扩 `ceil(width × R/2048)` 像素，写入 `color` 子图 A=128、RGB=轮廓色；字面像素仍 A=255 |
| 3 | `js/text-bake.js` | `compositeAtlas` 的 out32 写法：轮廓像素用 `(A<<24)|(hb<<16)|(slot<<8)|R` 写覆盖（与字面同式，但**先写**轮廓、后写字面，保证字面覆盖轮廓）；颜色图按 A=128/255 区分 |
| 4 | `index.html` | 文本 Pass：`isOutline` 判断；轮廓像素走「平涂轮廓色 × 边缘明暗（0.9..1.0）」，字面像素走材质 |
| 5 | `js/ui.js` | 文本卡「描边」行下方加一行「轮廓」：开关 + 宽度 + 颜色 |
| 6 | `js/help.js` | 文案：「轮廓为纯向外扩的底色圈，不会吃掉字面；与描边可叠加」 |

### 3.5 验收

| 编号 | 操作 | 通过标准 |
| --- | --- | --- |
| F3-1 | 字号 120，轮廓 10px 黑 | 字面笔画宽度**不变**（与关闭轮廓对比，字面 alpha 轮廓逐像素差 ≤ 1px） |
| F3-2 | 上同 | 轮廓外缘比字面外缘外扩 10±1px@2048（四方向测量） |
| F3-3 | 轮廓 + 材质 3（金） | 轮廓区域不透出金属高光（是纯色） |
| F3-4 | 轮廓像素与图案层重叠 | 轮廓遮挡下方图案（alpha=255）；平涂阴影的拖影以「字面 alpha」为源（`textShadowTrace` 采样合成图 A，轮廓在合成图中同样记为覆盖 → 影随整体外形，不出现「只影字形、轮廓无影」的断层） |

---

## 4. F4 · 轻量投影（材质字也投影）

### 4.1 语义

- 对所有材质槽（0 与 1..6）在字形外投一层**与平涂阴影同方向、同仰角关系**的软投影，但强度更低（`alpha × 0.5`）、长度更短（`lenPx × 0.35`）；
- `slot 7`（平涂）不走此分支（它已有完整拖影，避免重复）；
- 轮廓像素（F3）**也投**：投影采样用合成图 A 通道，轮廓像素在合成图里有覆盖，因此影随「字+轮廓」的整体外形；
- 默认**关闭**（`state.textShadow.lightOn = false`），保持「六材质与图案层一致」的判据（A4）不被投影干扰。

### 4.2 数据契约

```ts
// state.textShadow 追加
lightOn: boolean;    // 默认 false：材质字是否投影
// uniform：uTextShadowLightOn（0/1），由 NS.shader.syncTextPass 写入
```

### 4.3 实现

片元在「材质分支」输出前插入：

```glsl
if (uTextShadowLightOn > 0.5) {
  float sl = textShadowTrace(tc, sdir, lenUv * 0.35, 4.0, 0.6) * uTextShadowAlpha * 0.5;
  float sa = sl * (1.0 - a);
  outCol = mix(outCol, mix(vec3(0.0), uTextShadowColor, 0.5), clamp(sa * 1.6, 0.0, 1.0));
  outA   = max(a, sl);
}
```

- 复用 03 册的 `textShadowTrace` 与 `lenUv/sdir`，**零新增公式**；
- 4 步固定（材质分支本来就要跑 `shade + facetEnhance`，不额外加重）。

### 4.4 验收

| 编号 | 操作 | 通过标准 |
| --- | --- | --- |
| F4-1 | 材质 3（金）+ `lightOn` | 字外出现方向正确的软投影；拖光照方向随之旋转 |
| F4-2 | `lightOn=false` | 与改动前同材质截图 ΔE₀₀ P95 ≤ 2（不影响 A4 判据） |
| F4-3 | slot 7 | 平涂分支不受 `lightOn` 影响（不重复投影） |
| F4-4 | 性能 | 开启后文本 Pass P95 增幅 ≤ 15% |

---

## 5. F5 · 光照动画预览 / 导出

### 5.1 语义

- 「预览」：主光指针沿圆周自动匀速旋转（**临时光向**由 `requestAnimationFrame` 推进，不写 `state.light`、不进历史/快照），`uTime` 继续逐帧增长 → 全息色相滚动 + 高光扫过；
- 「导出」：按固定帧率渲染 N 帧（默认 24fps × 3s = 72 帧），用 `MediaRecorder` 捕获到 WebM（VP9）；若 `MediaRecorder`/`captureStream` 不可用 → 导出 PNG 序列 zip（复用现有 `saveBlob`）。

### 5.2 契约

```ts
interface LightAnim {
  on: boolean;        // 预览中
  speedDegPerSec: number;  // 默认 36（10 秒一圈）
  seconds: number;         // 导出时长，1..10，默认 3
  fps: number;             // 12/24/30，默认 24
}
```

### 5.3 实现要点

| 点 | 做法 |
| --- | --- |
| 预览 | `renderer` 新增 `setClockOffset(t)`（在 `uTime = (now - t0 + t)/1000` 中加偏移）；预览循环用 `requestAnimationFrame` 写入**临时光向** `rendererLight = { px, py }`（`main` 把 `lightProvider` 改为「优先读临时光向，否则读 `state.light`」），不写 `state.light`、不写历史、不写快照 |
| 导出 | 关闭预览循环 → 固定 `fps` 步进：每帧设 `clockOffset = k/fps` 与 `rendererLight` 方位 → `app.renderer.render(app.stage)` → `app.renderer.gl` 读回（`readPixels`）→ `putImageData` 到 `2D canvas` → `canvas.captureStream(fps)` 交给 `MediaRecorder` |
| 帧一致 | 同一 `k` 帧在「导出」与「预览暂停在第 k 帧」下截图必须逐像素一致（`uTime` 与光向由同一函数 `animFrameParams(k, fps, seconds, speedDegPerSec)` 给出，纯函数） |
| 兜底 | 不支持 `MediaRecorder`/`captureStream` → 逐帧 `canvas.toBlob('image/png')`，用极简 store 模式 zip（纯 JS，≤6KB，无依赖）打包下载 `badge-anim.zip` |

### 5.4 验收

| 编号 | 操作 | 通过标准 |
| --- | --- | --- |
| F5-1 | 预览 10s | 光绕一圈；全息色相可见滚动；CPU 占用 ≤ 单帧渲染 × 1.2 |
| F5-2 | 导出 3s / 24fps | 得到 72 帧的 WebM；首帧与「预览暂停在第 0 帧」逐像素一致（差 ≤ 1） |
| F5-3 | 不支持录屏的环境 | 导出 zip 成功；帧数 72 |
| F5-4 | 导出过程 | 不影响 `state`（快照未被污染）；导出后可继续编辑 |

---

## 6. F6 · 文本层缩略图按材质

### 6.1 现状

`js/layer-thumb.js:9-12` 的 `fillColor(box)` 一律取 `fill.color`，所以六种材质在缩略图里都是同一个金色。

### 6.2 方案

`fillColor(box, ctx)`（`ctx = { matKey, lightDir }`，由 `layer-stack.js` 从 `state.mat.key` 与 `state.light` 组装后传入）：

| `material` | 缩略图色 |
| --- | --- |
| 0 | `PRESETS[state.mat.key].baseColor`（跟随图案层时用全局当前材质） |
| 1..6 | `PRESETS[KEYS[material-1]].baseColor` |
| 7 | `fill.color`（平涂本来就是填充色） |

附带：平涂框（7）在缩略图里加一层 8% 黑的下偏移阴影（偏移方向取 `ctx.lightDir` 的 `−xy`，投影到缩略图 2D），使侧栏能区分「平涂有影/无影」。材质框（1..6）不加阴影（F4 默认关闭）。

### 6.3 验收

| 编号 | 操作 | 通过标准 |
| --- | --- | --- |
| F6-1 | 6 个框材质 1..6 | 6 个缩略图主色各不相同（ΔE₀₀ ≥ 6） |
| F6-2 | 材质 0 + 全局切到铜 | 缩略图颜色随全局材质变化（切一次重绘一次） |
| F6-3 | 拖拽中 | 缩略图刷新仍遵守 300ms 节流（不引入新卡顿） |

---

## 7. 测试与验收汇总（S4）

| 测试 | 内容 |
| --- | --- |
| `test-text-preset-v2.cjs`（新增） | 6 套预设逐字段断言（§1.3 表）；应用后 `id` 重编号、`z` 递增；序列化往返 |
| `test-text-sync-material.cjs`（新增） | §2.4 F2-1..F2-4 的纯函数版（`applyTextOp({op:'syncMaterial'})` 的模型层） |
| `test-text-outline.cjs`（新增） | `bakeBox` 外扩像素数 = `ceil(width·R/2048)`；字面像素不变；`color` 子图 A=128/255 分布 |
| `test-ui-shell.cjs`（修订） | 新控件 id（预设 6 个、同步 2 个、轮廓 3 个、投影 1 个、动画 4 个）存在 |
| `test-shader-syntax.cjs`（修订） | `uTextShadowLightOn` 声明；轮廓走颜色图（不新增 sampler/uniform）；uniform 预算 < 200 |
| 浏览器 | F1-3、F2-5、F3-1..4、F4-1..4、F5-1..4、F6-1..3 |

---

## 8. 风险（本册专属）

| 风险 | P | I | 缓解 | 兜底 |
| --- | --- | --- | --- | --- |
| 轮廓语义挤占颜色图 A 通道，导致颜色判断回归 | 2 | 4 | 片元 `isFace = C.a >= 0.7`，旧数据 A 恒 255 仍成立；`test-text-bake-v3` 增加 A 分布断言 | 轮廓改为「烘焙时直接画进字形外扩的 alpha 环」，完全不动 A 语义 |
| 轮廓让 `fit=text` 的框尺寸跳变 | 3 | 2 | `outline` 计入 `boxShapeSig` 与 `padOf`（同描边）；改轮廓后自动重排 | 首次设置时提示「已按轮廓重新适配框」 |
| 轻量投影影响 A4 材质一致性判据 | 2 | 3 | 默认关闭；A4 基线在 `lightOn=false` 下采集 | 判据文档写明前提 |
| 动画导出吃内存（72 帧 × 2048²） | 3 | 3 | 逐帧渲染后立即释放临时帧纹理；导出分辨率按 2048 渲染，不做 4096 | 内存不足时降到 1024 并 toast |
| 预设写死中文内容，英文用户不适用 | 1 | 2 | 预设内容可编辑（应用后即普通文本） | 预设表加 `en` 字段（后续） |

---

## 9. 文件归属与阶段门

| 能力 | 主改文件 | 备注 |
| --- | --- | --- |
| F1 | `js/text-layers.js`、`js/ui.js`、`js/help.js`、`test-text-preset-v2.cjs` | 预设数值即契约 |
| F2 | `js/main.js`（`applyTextOp`）、`js/ui.js`、`js/context-menu.js`、`test-text-sync-material.cjs` | 一次事务 |
| F3 | `js/text-layers.js`、`js/text-bake.js`、`index.html`、`js/ui.js`、`test-text-outline.cjs` | 片元零新增 uniform |
| F4 | `index.html`、`js/shader.js`、`js/main.js`、`js/ui.js` | 复用 `textShadowTrace` |
| F5 | `js/anim-export.js`（新增）、`js/renderer.js`（`setClockOffset`）、`js/ui.js` | 不污染 `state.light` |
| F6 | `js/layer-thumb.js`、`js/layer-stack.js` | ±ΔE ≥ 6 |

**阶段门：S4** —— F1–F4 验收全过；F5/F6 随 S5 收尾（见总册 §9.2）。

---

## 10. 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-27 | 首版：F1–F6 契约、预设数值表、同步语义、轮廓 A 三态方案、轻量投影、动画导出、缩略图、验收与风险 |
