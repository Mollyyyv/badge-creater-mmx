# 多角色分工与接口契约（2026-11-28 文本材质阴影与裁切修复方案）

> 目的：让方案变成多个可并行、可评审、可交接的角色产物。接口先冻结，实现各自独立。

## 1. 角色与交付物

| 角色 | 代号 | 负责 | 交付物 | 不负责 |
| --- | --- | --- | --- | --- |
| 主控/架构 | LEAD | 决策基线、契约唯一真源、阶段门、文档收口 | 总册、roles、实施状态 | 不写实现代码 |
| 渲染（片元/合成） | RENDER | 通道契约、片元控制流、法线/材质/阴影 GLSL | 01/02 分册对应代码 + 测试 | 不碰交互手势、导出离屏管线 |
| 交互（手势/边界） | UX | 拖拽/缩放边界钳制、clampToCanvas | 03 分册代码 + 测试 | 不碰 GLSL、LUT、纹理上传 |
| 导出 | EXPORT | 导出侧 uniform 下发、裁切纹理绑定、离屏一致性 | 02/04 分册导出部分 + 测试 | 不碰预览渲染与交互 |
| QA | QA | 测试矩阵、像素回归、基线登记、验收回填 | 测试文件、基线图、报告 | 不改实现 |

## 2. 接口契约（先冻结，再并行）

### 2.1 RENDER → 片元（GLSL，唯一真源）

```glsl
// atlas 通道（uTextTex）契约，与 JS 写入成对：
//   R=255 占位 · G=覆盖度 · B=距离(8bit) · A=0x80|slot<<3
float textDistAt(vec2 uv);    // 读 .b，返回 0..0.05 UV 距离
float textCoverAt(vec2 uv);   // 读 .g，返回 0..1 覆盖度（改自 .a）
float textSlotAt(vec2 uv);    // 读 .a bits5..3，返回 0..7（去 +0.5）
Mat   textMatFor(float slot, vec4 C);  // 基色门控（chroma + uTextMatPriority）
float textHeightAt(vec2 uv);  // 补 +uBoxHeight*uTextHeightScale
```

### 2.2 JS 写入侧 → 片元（RENDER，与 GLSL 成对）

```js
// js/text-bake.js#compositeAtlas，每像素：
//   byte0 R = 255
//   byte1 G = P[so+3]          // 覆盖度
//   byte2 B = P[so]            // 距离
//   byte3 A = 0x80 | (slot<<3)
```

### 2.3 UX → 交互层

```js
// js/text-extent.js（新增，纯函数，可 Node 单测）
NS.textExtent.clampToCanvas(rect, rotation, pad = 0) -> rect
// 接入点（均由 UX 负责）：
//   js/main.js:1497 / 1714 / 1823 / 1835（移动）+ js/selection-overlay.js:637-653（缩放）
```

### 2.4 RENDER/EXPORT → 纹理绑定

```js
// 预览侧 js/renderer.js setBaseTexture/setBaseInner：
//   filter / baseFilter / textFilter / previewFilter 四套都绑 uBaseSdfTex + uBaseInnerTex
// 导出侧 js/exporter.js：exportFilter / exportBaseFilter / exportTextFilter 三套都绑 uBaseSdfTex + uBaseInnerTex
```

### 2.5 EXPORT → 阴影/材质标量

```js
// js/exporter.js 文本 Pass 处（镜像 js/main.js:599-620）：
//   NS.shader.textMatUniforms(exportTextFilter.uniforms, { res, matOn });
//   const sp = NS.textShadow.params(state.textShadow, maxFontSize);
//   写 uTextShadowOn/LenMax/LenScale/Blur/Alpha/Color/Offset/LightOn
```

## 3. 评审门

| 门 | 时点 | 通过条件 | 责任人 |
| --- | --- | --- | --- |
| 契约冻结 | 开工前 | GLSL 通道契约 + JS 写入契约 + 接口签名 各方签字 | LEAD |
| S1 | 材质完成 | A1/A2 + `test-text-atlas-contract` 全绿 + `COMPILE_OK` | LEAD+RENDER |
| S2 | 阴影完成 | A3 + `test-text-shadow` 增补全绿 | LEAD+RENDER+EXPORT |
| S3 | 边界完成 | A4 + `test-text-extent` 增补全绿 | LEAD+UX |
| S4 | 裁切完成 | A5 + `test-clip`/`test-base-sdf` 增补全绿 | LEAD+RENDER+EXPORT |
| S5 | 收口 | 54+ 套全绿 + 导出正常 | LEAD |

## 4. 冲突解决

- **数据契约冲突** → 以总册 §3 为唯一真源（尤其 atlas 通道契约 D2）。
- **视觉 vs 性能冲突** → 先保性能底线（§7 性能预算），再谈视觉。
- **实现分歧** → 写 1 页 ADR（背景/选项/决定/代价），交 LEAD 裁决。

## 5. 交接清单

- [ ] RENDER：`compositeAtlas` 通道重写 + 片元 `textDistAt/textCoverAt/textSlotAt/textMatFor/textHeightAt` 对齐 + `test-text-atlas-contract` 修订，附 ΔE 截图。
- [ ] RENDER：片元控制流重排（早退下移 + 拖影采样改 G）+ `test-text-shadow` 增补，附阴影截图。
- [ ] UX：`clampToCanvas` + 三处移动 + 缩放接入 + `test-text-extent` 增补，附边界截图。
- [ ] RENDER+EXPORT：预览四套 + 导出三套裁切纹理补绑 + 测试增补，附三档裁切截图。
- [ ] EXPORT：导出文本 Pass 补 `textMatUniforms`/`uTextShadow*`，附导出与预览对比。
- [ ] QA：基线登记 + 4 张基准图 + 全量回归 + 验收回填。
- [ ] LEAD：README/help 文案 + 实施状态 + 变更记录。

## 6. 并行与依赖（ASCII 依赖图）

```
契约冻结（D2 通道契约）
   ├─► RENDER(01 材质) ──► 依赖：无
   │        └─► RENDER(02 阴影) ──► 依赖：D2 覆盖度(G) 已就绪
   ├─► UX(03 边界) ──► 依赖：无（纯交互层）
   └─► RENDER/EXPORT(04 裁切) ──► 依赖：无（纯纹理补绑）

S0 基线（QA，先行）→ S1→S2→S3→S4（可并行 S1/S3/S4，S2 依赖 S1）
```

> 并行原则：**接口先冻结（D2 通道契约），实现各自独立，每天一次短同步只对接口与阻塞。**
