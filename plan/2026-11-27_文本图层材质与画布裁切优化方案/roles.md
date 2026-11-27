# roles.md · 角色责任、接口契约、评审门与交接清单

> 父文档：`00-master.md`（唯一真源）。本册定义「谁做什么、交付什么类型、不做什么」。
> 原则：**接口先冻结，实现各自独立；每天一次短同步只对接口与阻塞。**

---

## 1. 角色表

| 代号 | 角色 | 负责 | 交付物 | **不负责** |
| --- | --- | --- | --- | --- |
| **LEAD** | 主控 / 架构 | 总册契约、阶段门、风险登记、跨册冲突裁决、`实施状态.md` | 总册更新、阶段报告、ADR | 不写业务代码 |
| **RND** | 渲染（片元） | `index.html` 片元（文本/预览 Pass、`sharedClipDist`、`texelToMat`、`textShade`、`textShadowTrace`）、`js/shader.js` | 片元 diff、`COMPILE_OK` 证据、`test-shader-syntax` 通过 | 不改数据模型、不改 UI |
| **DATA** | 数据 / 模型 | `js/text-layers.js`、`js/regionize.js`（`regionLutPixels`）、快照迁移、`materialFx`/`outline`/`lightOn` 字段 | 模型 diff、`test-text-serialize`/`test-text-schema-v3`/`test-materials` 通过 | 不改片元、不改手势 |
| **INT** | 交互（UI/手势） | `js/ui.js`、`js/selection-overlay.js`、`js/text-gesture.js`、`js/context-menu.js`、`js/help.js` | 控件 diff、id 唯一性证据、`test-ui-shell` 通过 | 不改渲染公式 |
| **APP** | 应用层（状态/取景/管线） | `js/main.js`（`sync`/`syncTextPass`/`setTextParam`/`applyParam`/`layerExtent`/`applyTextOp`）、`js/renderer.js`（`tick`/`frameUniforms` 接线/`setLightProvider`/`getViewUniforms`）、`js/text-atlas.js`、新增 `js/text-extent.js`、`js/text-shadow.js`、`js/anim-export.js` | 纯函数模块 + 单测、接线 diff | 不改片元源码、不改 DOM 结构 |
| **EXP** | 导出 | `js/exporter.js` | 导出 diff + 2048/4096 对比图 | 不改预览路径 |
| **QA** | 测试 / 回归 | `test-*.cjs` 新增与修订、`scripts/text-light-regression.mjs`、`scripts/fixtures/text-light.json`、像素分析 | 测试套件、基准报告、失败清单 | 不改产品代码（只提 issue） |

人日分配（与总册 §0 对齐）：LEAD 2.5 / RND 4.0 / DATA 1.0 / INT 3.0 / APP 3.5 / EXP 1.0 / QA 3.0 = **18.0**。
卡片级拆分见 `p0-task-cards.md`：S0 0.5 + S1 2.75 + S2 3.0 + S3 2.5 + S4 4.0 + S5 2.5 = 15.25（取整 15.5），另 LEAD 2.5（评审/文档/ADR）。各角色卡片归属：RND = S1-3 / S2-2 / S2-4 / S2-5 / S3-2 / S4-3(联) / S4-4；DATA = S2-1 / S4-1 / S4-3(联) / S5-2；INT = S1-4(联) / S1-6(联) / S2-6 / S3-3(联) / S3-4 / S4-1(联) / S4-2(联) / S4-5(联)；APP = S1-1 / S1-2 / S1-4(联) / S1-5 / S1-6(联) / S2-3 / S2-5(联) / S3-1 / S3-3(联) / S4-2(联) / S4-5(联)；EXP = S5-1；QA = S0-1 / S5-4（以及其他卡的测试评审）。

---

## 2. 接口契约（冻结项，实现方不得自行改变）

### 2.1 RND 对上游消费、对下游输出

```ts
// 消费（APP 提供）
uniforms: uLightDir vec3, uFillDir vec3, uTime float, uAaPx float,
          uViewScale vec2, uViewOffset vec2,
          uTextMatOn float, uTextNormalKernel float, uTextTexSize float,
          uTextShadowOn/LenMax/LenScale/Blur/Alpha float, uTextShadowColor vec3,
          uTextShadowOffset vec2, uTextShadowLightOn float

// 输出（片元内可见的 GLSL 符号；APP 的静态测试会按名字断言存在）
float sharedClipDist(vec2 badgeUv);
Mat   texelToMat(vec4 a, vec4 b, vec4 c, vec4 d, vec4 e, float metalFill);
Mat   matRegion(float slot);          // 1..6
Mat   matInherit();                   // 7 槽 → 跟随全局
Mat   textMatFor(float slot, vec4 C);
vec3  textShade(vec2 badgeUv, vec2 luv, float distPx, vec3 N, Mat mt);
float textShadowTrace(vec2 uv, vec2 dir, float lenUv, float steps, float soft);
```

**RND 不做**：不读 `state`、不决定 slot 语义（slot 由 DATA/APP 写入 G 通道）、不新增 sampler。

### 2.2 DATA 对上下游

```ts
regionLutPixels(rg: RegionGraph|null, liveMat: Material20): { pixels: Uint8Array; res: 256; height: 2 }
  // 必填 liveMat；缺参抛 TypeError；s=7 槽写 liveMat

clampBox(b: TextBoxV3): TextBoxV3      // 新增：materialFx ∈ {undefined,'flat'}；'flat' ⇔ material 7
boxShapeSig(b): string                  // 新增：含 b.outline（F3）
```

**DATA 不做**：不决定 `shadow` 的视觉参数（那是 APP/片元的常量表）、不改 `regionLutPixels` 的 `s=1..6` 字节布局。

### 2.3 APP 对上下游

```ts
syncTextPass(): void
  // 调用 NS.shader.syncTextPass(tu, { matOn, res, shadow: state.textShadow, maxFontSizePx })
  // 自身只负责：计算 maxFontSizePx、保证有层才 rebuildAtlas

frameUniforms(u, ctx): void             // NS.shader 导出，APP 在 tick/sync/export 三处调用
setLightProvider(fn): void              // renderer：() => ({ lightDir, fillDir })
getViewUniforms(): { scale:[number,number]; offset:[number,number] }

textExtent.contentExtent(layers, opts): Rect|null
textExtent.unionAll(rects): Rect|null
textExtent.overlaps(a, b, eps): boolean
textExtent.viewRect(scale, offset): Rect

textShadow.params(shadow, maxFontSizePx): { on, lenMaxPx, lenScale, blur, alpha, color, offsetUv }
textShadow.project(lightDir, lenMaxPx, lenScale): { dirUv:[number,number]; lenPx:number; sinT:number }
```

**APP 不做**：不写 GLSL 常量（常量表在 `js/text-shadow.js` 与测试里双写互校）、不改导出。

### 2.4 EXP 对上游消费

- 文本重烘：`NS.textBake.bakeBox(b, textRes, textRes)` + `NS.textBake.downsampleBitmap(hi, boxSize(b, res, res).w, ...)`；
- 取景：图案 ∪ 底板 ∪ `NS.textExtent.contentExtent(state.textLayers)`；
- 帧 uniform：`NS.shader.frameUniforms(exportFilter.uniforms, ctx)`（`ctx` 由 `main` 通过 `NS.exporter.exportPng(state, input, ctx)` 传入）。

### 2.5 QA 契约

- 新增测试命名固定：`test-text-extent.cjs` / `test-text-material.cjs` / `test-text-shadow.cjs` / `test-text-preset-v2.cjs` / `test-text-sync-material.cjs` / `test-text-outline.cjs`；
- 每套测试**必须** `process.exit(fail ? 1 : 0)`，输出末尾 `通过 N 项，失败 M 项`；
- 基准脚本 `scripts/text-light-regression.mjs` 的哈希 **fixture id → 断言 id** 与总册 §1.3 一一对应。

---

## 3. 评审门

| 门 | 时机 | 参与 | 通过条件 | 未通过处理 |
| --- | --- | --- | --- | --- |
| **M0 设计评审** | 本方案提交后 | LEAD + 全部 owner | 四标签无冲突；待确认项都有默认值；接口签名一致 | 修改文档后再评 |
| **M1 契约冻结** | S1 开工前 | RND/DATA/APP/QA | 本册 §2 全部签名被各 owner 书面确认 | 未确认不开工 |
| **M2 S1 门** | 画布全域完成 | LEAD + QA + INT | 总册 §9.2 S1 条件 | 回滚本轮提交 |
| **M3 S2 门** | 材质闭环完成 | LEAD + RND + DATA | S2 条件 + `COMPILE_OK` | 保留 `uTextMatOn=0` 逃生 |
| **M4 S3 门** | 阴影完成 | LEAD + QA + RND | S3 条件 + 20 张基线 | 回滚阴影公式 |
| **M5 S4 门** | 设计能力完成 | LEAD + 全体 | S4 条件 | 拆到 S5 |
| **M6 收尾** | 全量回归 | LEAD | S5 条件 + 文档齐全 | 不发布 |

---

## 4. 交接清单（每个任务完成时贴进任务卡）

- [ ] 改动的文件与行号范围（`git diff --stat`）
- [ ] 相关测试输出（命令 + 末尾 3 行）
- [ ] 浏览器证据：截图路径（`.tmp/text-light/<task-id>/`）+ 复现步骤
- [ ] 若改了片元：`COMPILE_OK` 文本 + uniform 向量数
- [ ] 若无实际 UI 改动：写明「无 UI 影响」
- [ ] 是否影响旧快照（是/否 + 迁移说明）
- [ ] 是否影响性能（与总册 §7 的哪个点有关 + 实测值）

---

## 5. 冲突解决

| 冲突 | 裁决规则 |
| --- | --- |
| 数据契约冲突 | 以总册 §3 为准；分册只能补充细节 |
| 视觉观感 vs 性能 | 先保性能底线（总册 §7）；观感回退到「默认参数可调」 |
| 平涂阴影「越斜越长」vs「顶光收拢」 | 以总册 G3 与 `03-flat-shadow.md` §2.5 为准（默认 `clamp`；`collapse` 为配置项） |
| RND 与 DATA 对 slot 语义分歧 | 以总册 D4 为准（0 跟随 / 1..6 预设 / 7 平涂） |
| 实现分歧超过 0.5 人日 | 写 1 页 ADR（背景 / 选项 / 决定 / 代价），存 `plan/…/adr/` 并在总册变更记录引用 |

---

## 6. 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-27 | 首版：7 角色、接口冻结、6 道评审门、交接清单、冲突裁决 |
