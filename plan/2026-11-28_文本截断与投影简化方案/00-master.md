# 文本截断修复 + 文本投影简化 —— 总册

> 版本 v1.0 · 日期 2026-11-28 · 状态：可评审（只做设计，不改应用代码）
> 需求来源：用户口述两条强制项（①文本在图案层可见处仍被截断 ②文本阴影改为「灰色复制偏移」，随光照盘角度、无需纵深）
> 关联历史：`plan/2026-11-28_文本材质阴影与裁切修复方案/`（上一轮已修平涂阴影的显示与通道契约，但阴影模型为 ray-march 纵深拖影，需按本册简化）
> 阅读顺序：本册 → `roles.md` → `p0-task-cards.md` → 分册 01/02

---

## 0. 一页结论

**现状本质**：两处遗留缺陷——① 文本在「图案层能显示的区域」内仍会被切断，根因有两处边界不一致：文本框 `clampBox` 允许 `rect ∈ [-1,2]`（`js/text-layers.js:511`），而 atlas 合成与片元都按画布 0..1 硬裁剪（`js/text-bake.js:646`、`index.html:834`），图案层却是「内容取景 + 留白」，天然不会越界；② 上一轮实现的是「沿光方向 ray-march 的纵深拖影」，既不是用户想要的简单投影，又在细微角度下不够直觉。

**目标**：① 让文本与图案/底板/整体一致——内容包围盒永不越画布 0..1，超界即停、不截断；② 把阴影从「纵深拖影」换成「灰色复制偏移」——一份文本副本按光照盘方位角偏移、固定小距离、纯灰，随盘上细微角度变化，不做纵深拉伸。

**落地顺序**（2 个阶段 + 1 次基线，共 **3.5 人日**）：

| 阶段 | 主题 | 人日 | 阻断条件 |
| --- | --- | --- | --- |
| S0 | 基线登记（先做） | 0.5 | 未登记 |
| S1 | 文本截断修复（拖拽边界钳制 + 字形包围盒余量） | 1.5 | 文字仍被截断 |
| S2 | 阴影简化为灰色复制偏移 | 1.5 | 阴影不随方位角 / 出现纵深 |
| — | 合计 | **3.5** | — |

---

## 1. 目标 / 非目标 / 成功标准

### 1.1 目标

| 编号 | 目标 | 用户可见结果 |
| --- | --- | --- |
| G1 | **文本不再被截断** | 把文本框往任意方向拖、旋转、放大，文字内容包围盒**永不越过画布 0..1**，不出现「图案能显示、文字被切掉」；超界即停 |
| G2 | **阴影 = 灰色复制偏移** | 文本下方出现一份「灰色副本」，随光照盘方位角旋转（偏移方向=光源对面），偏移距离固定、无纵深拉伸 |

### 1.2 非目标

- **不做** 真实物理软阴影（PCSS/VSM）、纵深拖影（`lenPx = L/tanθ` 随仰角伸长）。
- **不做** 阴影随仰角改变长度（偏移距离固定）。
- **不做** 文本转 SVG/SDF（沿用栅格化路径）。
- **不做** 新增 sampler / WebGL2 重写。
- **不改** `NS.materials.PRESETS` 数值。

### 1.3 成功标准（可测，基准样例见 §6）

| 编号 | 口径 | 数字 |
| --- | --- | --- |
| A1 | 零截断 | 把文本框拖到 4 方向极限 + 旋转 45°，旋转 AABB ∈ [0,1]（容差 ±0.005）；画布内可见文字像素 / 逻辑像素 = **100%**（抗锯齿 ≤1px 除外） |
| A2 | 字形不溢出框 | 基准长文本（含拉丁重音 `Á É Ǒ` + CJK）在 `fit='text'` 下，字形 ink 包围盒全部落在框位图内（溢出像素数 = 0） |
| A3 | 阴影方向 | 光照盘方位 0°/90°/180°/270° 四档，阴影重心相对文字重心方位角误差 ≤ **10°**，且始终在光源对面 |
| A4 | 阴影距离随仰角 | 仰角 10°/45°/80° 三档，偏移距离 = `maxDist × cos(仰角)`（误差 ≤ 2px@2048）；仰角越斜偏移越大、顶光(90°)归零 |
| A5 | 回归 | 全套 `node test-*.cjs` 全绿；`test-shader-syntax` uniform 向量 < 200、sampler ≤ 9 |

---

## 2. 总体架构

### 2.1 分层与数据流

```
┌────────────── 状态层 ──────────────┐
│ state.textLayers[]（box.rect/rotation/fit）│
│ state.textShadow（改为 {on, maxDist, alpha, color, offsetX/Y}）│
│ state.light.px/py（光照盘：方位角定方向、仰角定偏移距离）│
└───────────────┬───────────────────┘
                │ bakeBox()：boxSize 按包围盒 + 余量
┌───────────────▼───────────────────┐
│ 框位图（覆盖度→G / 距离→R / 颜色图）│  ← G1：boxSize 余量加大，字形不溢出
└───────────────┬───────────────────┘
                │ compositeAtlas()：AABB + 像素 0..1 裁剪（G1 由拖拽钳制保证不越界）
┌───────────────▼─────────────────────────────────────────────────┐
│ 文本 Pass（uPass=2）片元：                                       │
│  ① badgeUv 0..1 外 discard（G1 后不触发）                        │
│  ② 平涂阴影 = 灰色复制偏移（G2：单次采样 uv − dir·distUv）         │
│  ③ sharedClipDist 裁切                                          │
│  ④ 材质 / 平涂 着色                                              │
└───────────────┬─────────────────────────────────────────────────┘
                │ renderer（预览）/ exporter（导出）
```

### 2.2 关键设计决策表

| 编号 | 决策 | 选择 | 理由 |
| --- | --- | --- | --- |
| D1 | 截断修复边界 | 新增交互层 `clampToCanvas`，用 `text-extent.boxRect`（旋转 AABB）把框钳到 0..1；**不改** `clampBox` 的 `-1..2` | 与图案/底板/整体 `dragLayers` 平移钳制同语义；放交互层避免破坏大框语义 |
| D2 | 字形包围盒余量 | `boxSize` 的余量从固定 `PAD=4` 提升为「字号比例 + 描边/轮廓/阴影」，并在 `glyphCorners` 高度估算用 `measureText` 实测 ink 上/下界 | 根因：`h = fontPx*1.05` 低估拉丁重音/大升部字形，固定 4px 余量在大字号下几乎为 0 → 字形被框位图切掉 |
| D3 | 阴影模型 | 废弃 ray-march 纵深拖影，改为**单次采样偏移复制**：`shadow(uv) = coverage(uv − dir·distUv)`，`dir = −normalize(uLightDir.xy)`，`distUv = maxDist·cos(仰角)/2048` | 满足「复制一份文本+灰色」；单层偏移、每像素 1 次采样（原 4–24 次）；仰角决定距离、方位角决定方向 |
| D4 | 阴影方向/距离来源 | **方位角**定偏移方向（`−normalize(uLightDir.xy)`）、**仰角**定偏移距离（`× cos(仰角)`） | 用户要「随盘角度和方向呈现不同偏移」；仰角同时仍驱动材质光照（不变） |
| D5 | 阴影适用范围 | 对所有文本槽位生效（不再只 slot7 平涂） | 用户原话「复制一份文本」，语义即整份文本投影；简化掉 slot 门控与 F4 轻投影 |
| D6 | 阴影偏移量 | `distPx = maxDist × cos(仰角)`，方向由盘方位角决定；`maxDist`（`uTextShadowMaxDist`）为**最大偏移距离**，默认 48px@2048、范围 0..120 | 仰角决定偏移距离、方位角决定方向；单层偏移、有最大值封顶；顶光(仰角90°)偏移归零 |

---

## 3. 数据契约（唯一真源）

### 3.1 阴影状态（G2 变更）

```ts
// 旧（纵深拖影）
interface TextShadowV1 {
  on: boolean;
  maxLenRatio: number;   // 0..2，最大拖影长度 ×80
  blur: number;          // 0..1
  alpha: number;         // 0..0.8
  color: [number,number,number];
  offsetX: number; offsetY: number;
}
// 新（单层灰色复制偏移，随仰角）
interface TextShadowV2 {
  on: boolean;
  maxDist: number;       // 最大偏移距离 px@2048，默认 48，范围 0..120（仰角=0° 时的偏移）
  alpha: number;         // 0..0.8，默认 0.55
  color: [number,number,number];  // 灰色，默认 [0.45,0.45,0.45]（用户要灰色）
  offsetX: number; offsetY: number;  // 手动微调，-1..1（保留）
}
```

### 3.2 映射 / 迁移表

| 旧字段 | 新字段 | 规则 |
| --- | --- | --- |
| `maxLenRatio` | `maxDist` | 旧快照读取时 `maxDist = clamp(maxLenRatio * 80, 0, 120)`（0.6 → 48px，视觉等价）；新 key 优先 |
| `blur` | （删除） | 单层偏移不需要模糊；旧值忽略，序列化 1:1 保留未知字段 |
| `len`/`soft`（更旧） | `maxDist`/（删除） | 沿用 `text-shadow.js` 换算：`maxDist = clamp(len, 0, 120)` |

### 3.3 约束表

| 字段 | 约束 | 校验失败处理 |
| --- | --- | --- |
| `textShadow.maxDist` | 0..120 | clamp |
| `textShadow.alpha` | 0..0.8 | clamp |
| `textShadow.color` | RGB 0..1 | clamp |
| 拖拽边界 | 旋转 AABB ∈ [0,1]（±0.005） | `clampToCanvas` 钳制 |
| 框位图余量 | ≥ `0.12×fontSize` + 描边/轮廓/阴影 | `boxSize` 兜底 |

### 3.4 唯一真源声明

文本参数写入口只有 `main.js#setTextParam`；阴影参数写入口 `applyParam('textShadow*')`。本轮不新增写入口，只在渲染/交互链内修复。

---

## 4. 关键管线

### 4.1 拖拽边界钳制（G1）

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 手势 `dx/dy` → `rect += dx/dy` | `selection-overlay.js:595-598` | — |
| 2 | `clampBox` | 模型层 clamp（rect ∈ [-1,2]）不变 | — |
| 3 | `clampToCanvas(rect, rotation)` | 用 `text-extent.boxRect` 求旋转 AABB，越界量回写 rect | 框>画布 → 对齐一边 |
| 4 | 合成 + 片元 | rect 落进 atlas，0..1 内不触发裁剪 | — |

### 4.2 阴影偏移复制（G2）

| 步骤 | 做什么 | 数值 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 方向 `dir = −normalize(uLightDir.xy)` | 屏幕 y 向下 | `uLightDir.xy≈0`（顶光）→ `(0,-1)` |
| 2 | 偏移 `distPx = uTextShadowMaxDist × length(uLightDir.xy)`，`distUv = distPx/2048` | `length(uLightDir.xy) = cos(仰角)`；顶光 → 0 | 0 → 无阴影 |
| 3 | 采样 `shadow = texture2D(uTextTex, uv − dir*distUv).g` | 覆盖度（G），单次采样 | 越界采样 CLAMP 到边（无害） |
| 4 | 合成灰色：`shCol = uTextShadowColor`；`outA = max(a, shadow*alpha)` | 字面像素 a=1 不受影响 | — |

---

## 5. 逐项落地

### G1 · 文本不再被截断（问题 1）

**根因**

| # | 位置 | 现象 |
| --- | --- | --- |
| ①-1 | `js/text-layers.js:511` | `clampBox` 把 rect 钳到 `x/y ∈ [-1,2]`，允许框/字形被拖出画布 0..1 |
| ①-2 | `js/text-bake.js:646` + `index.html:834` | atlas 合成与片元都按画布 0..1 硬裁剪，出界字被切；图案层是「内容取景+留白」，天然不越界 → 形成「图案能显示、文字被切」的不对称 |
| ①-3 | `js/text-layout-v4.js:45`（`h = g.fontPx*1.05`）+ `:11`（`PAD=4`） | 字形高度估算 `1.05×字号` + 固定 4px 余量，低估拉丁重音/大升部字形；大字号下 4px 几乎为 0 → 字形被框位图（Canvas2D 边界）切掉 |

**改动**（细节见 `01-text-truncation.md`）

1. `js/text-extent.js` 新增 `clampToCanvas(rect, rotation, pad)`；在 `updateBoxGesture`/`nudgeSelectedBoxes`/`dragTextLayer` 三处 + 缩放接入。
2. `js/text-layout-v4.js`：`glyphCorners` 高度改由 `measureText` 的 `actualBoundingBoxAscent/Descent` 实测；`boxSize`/`padOf` 余量改为 `max(PAD, 0.12×fontSize) + 描边/轮廓/阴影`。

**验收**：A1/A2 + `test-text-extent.cjs` 增补 `clampToCanvas` 断言 + `test-text-bake-v3.cjs` 增补「重音字形不溢出」。

### G2 · 阴影 = 灰色复制偏移（问题 2）

**根因**

| # | 位置 | 现象 |
| --- | --- | --- |
| ②-1 | `index.html:666-677`（`textShadowProj` 长度 `L/tanθ`）+ `:681-718`（`textShadowTrace` ray-march） | 当前是「随仰角伸长的纵深拖影」，不是用户要的简单投影 |
| ②-2 | `js/shader.js:117`、`js/text-shadow.js:16-34`、`js/main.js:28` | 阴影参数仍是 `maxLenRatio/blur`（纵深语义），需换成 `dist`（固定偏移） |

**改动**（细节见 `02-text-shadow-simple.md`）

1. `index.html`：`textShadowProj` 改为只返回方向；`textShadowTrace` 的 ray-march 改为单次采样 `uv − dir*distUv`；删除槽位门控（D5）。
2. `js/text-shadow.js`：`params` 返回 `{on, distPx, alpha, color, offsetUv}`；`project` 改为 `{dirUv, distUv}`；旧 key 换算。
3. `js/shader.js`：`uTextShadowLenMax/LenScale/Blur` → `uTextShadowDist`；默认灰色 `[0.45,0.45,0.45]`。
4. `js/main.js`/`js/ui.js`/`js/exporter.js`：阴影参数下发与 UI 控件同步改为 `dist` + 灰色默认值。

**验收**：A3/A4 + `test-text-shadow.cjs` 增补「固定偏移、只取方位角、灰色默认」断言。

---

## 6. 测试矩阵

| 类型 | 覆盖 | 工具/命令 | 通过标准 | 频率 |
| --- | --- | --- | --- | --- |
| 单元（边界） | `clampToCanvas` | `node test-text-extent.cjs`（增补） | 0 失败；AABB ∈ [0,1] | 每次提交 |
| 单元（字形溢出） | 重音字形 ink 包围盒 | `node test-text-bake-v3.cjs`（增补） | 溢出像素 = 0 | 每次提交 |
| 单元（阴影） | 固定偏移/方位角/灰色 | `node test-text-shadow.cjs`（增补） | 0 失败 | 每次提交 |
| 静态 | 片元契约、uniform 预算 | `node test-shader-syntax.cjs` | 0 失败 | 每次提交 |
| 回归 | 全量 | `node test-*.cjs` | 全绿 | 每次提交 |

基准样例：`B1-drag`（拖 4 方向极限 + 旋转）、`B2-accent`（`Á É Ǒ 徽章`）、`B3-shadow`（方位 0/90/180/270 + 仰角 10/45/80）。

---

## 7. 性能预算

| 测量点 | 基线 | P50 目标 | P95 目标 |
| --- | --- | --- | --- |
| `compositeAtlas`（6 框 2048） | S0 登记 | ≤ max(基线×1.05, 32ms) | ≤ max(基线×1.15, 45ms) |
| 文本 Pass GPU（1920×1080） | S0 登记 | ≤ max(基线×0.8, 1.5ms) | ≤ max(基线×0.9, 2.5ms) |

**说明**：G2 把阴影从「每空像素 4–24 次采样」降到「1 次采样」，文本 Pass GPU 成本**下降**；G1 的 `boxSize` 余量加大使框位图略大，`compositeAtlas` 写入像素略增（可忽略）。

---

## 8. 风险登记册

| 编号 | 风险 | P | I | 分数 | 触发信号 | 缓解 | 兜底 | Owner |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| R1 | `clampToCanvas` 让大框/环字无法定位 | 2 | 3 | 6 | 大框拖不动 | AABB>画布时对齐一边 | 允许 `.box-off` 手动坐标 | 交互 |
| R2 | 阴影改灰色后观感偏淡/偏暗 | 2 | 2 | 4 | 用户反馈 | 灰色默认 `0.45` + alpha 0.55 可调 | 调 `dist/alpha/color` | 渲染 |
| R3 | `measureText` ink 边界兼容性（老浏览器无 `actualBoundingBox*`） | 2 | 2 | 4 | 返回 undefined | 有值才用，否则回退 `1.05×` | 兜底固定余量 | 渲染 |

≥6 分风险：R1 —— 阶段门复核。

---

## 9. DoD 与阶段门

### 9.1 通用 DoD

1. 可复现（截图/命令输出）；2. 测试先失败后通过；3. 旧快照可载入；4. 无死代码；5. 文档同步（README/help/实施状态）；6. `git diff --check` 干净。

### 9.2 阶段门

| 阶段 | 必须通过 | 阻断 | 签字 |
| --- | --- | --- | --- |
| S0 | 基线登记 | 未登记 | QA |
| S1 | A1/A2 + `test-text-extent`/`test-text-bake-v3` 全绿 | 仍截断 | 主控+交互 |
| S2 | A3/A4 + `test-text-shadow` 全绿 + `COMPILE_OK` | 阴影不随方位角/出现纵深 | 主控+渲染 |

---

## 10. 演示脚本（6 分钟）

| 时间 | 动作 | 预期 | 失败兜底 |
| --- | --- | --- | --- |
| 0:00 | 新建文本层「徽章梦想家 2026」，拖向 4 方向极限 | 文字内容盒不越画布、不切字 | 查 `clampToCanvas` |
| 1:00 | 输入「Á É Ǒ 徽章」，旋转 45° | 重音符号完整，不被框切 | 查 `boxSize` 余量 |
| 2:30 | 选文本，拖光照盘绕一圈 | 灰色阴影随方位角旋转、方向在光源对面 | `uTextShadowOn` |
| 4:30 | 仰角从 10° 拉到 80° | 阴影偏移距离不变（无纵深） | 查 `uTextShadowDist` 固定 |

---

## 11. 交付物清单

| 交付物 | 路径 | Owner | 验收 |
| --- | --- | --- | --- |
| 总册 | `00-master.md` | 主控 | 通过评审 |
| 分册 01/02 | `01-text-truncation.md` / `02-text-shadow-simple.md` | 交互/渲染 | 根因表/改动表/验收 |
| 角色与接口 | `roles.md` | 主控 | 签名与 §3 一致 |
| 任务卡 | `p0-task-cards.md` | 主控/QA | 每卡可执行 |
| 边界钳制 | `js/text-extent.js` + `js/main.js`/`selection-overlay.js` | 交互 | A1 |
| 字形余量 | `js/text-layout-v4.js` + `js/text-bake.js` | 渲染 | A2 |
| 阴影简化 | `index.html` + `js/text-shadow.js` + `js/shader.js` + `js/main.js`/`ui.js`/`exporter.js` | 渲染 | A3/A4 |
| 测试 | `test-text-extent`/`test-text-bake-v3`/`test-text-shadow` 增补 | QA | 全绿 |

---

## 12. 待确认（集中）

| # | 问题 | 建议默认 | 影响 |
| --- | --- | --- | --- |
| Q1 | 阴影是否对**所有**文本槽位生效（含材质字） | 是（D5，整份文本投影） | G2 范围 |
| Q2 | 阴影灰色默认值 | `[0.45,0.45,0.45]`（中性灰） | 观感 |
| Q3 | 最大偏移距离默认值 | `48px@2048`（= 旧 lenMaxPx），范围 0..120 | A4 口径 |
| Q4 | F4「材质轻投影」是否随本次一起删除 | 是（D5 简化） | 范围 |

---

## 13. 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-28 | 首版：截断双根因 + 阴影简化为灰色复制偏移 |

> 本册只做设计，不改应用代码。按 S0→S1→S2 执行。
