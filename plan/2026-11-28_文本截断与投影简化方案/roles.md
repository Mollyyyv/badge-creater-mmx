# 多角色分工与接口契约（2026-11-28 文本截断与投影简化方案）

## 1. 角色与交付物

| 角色 | 代号 | 负责 | 交付物 | 不负责 |
| --- | --- | --- | --- | --- |
| 主控/架构 | LEAD | 决策基线、契约唯一真源、阶段门 | 总册、roles、实施状态 | 不写实现 |
| 交互（手势/边界） | UX | `clampToCanvas` + 三处移动/缩放接入 | 01 分册代码 + 测试 | 不碰 GLSL/字形测量 |
| 渲染（字形/片元） | RENDER | `glyphCorners` ink 实测、`boxSize` 余量、片元阴影简化 | 01/02 分册渲染部分 + 测试 | 不碰手势 |
| QA | QA | 测试矩阵、基线、验收回填 | 测试文件、基线图 | 不改实现 |

## 2. 接口契约（先冻结）

### 2.1 UX → 交互层

```js
// js/text-extent.js（新增，纯函数）
NS.textExtent.clampToCanvas(rect, rotation, pad = 0) -> rect
// 接入：js/main.js:1497/1714/1823/1835 + js/selection-overlay.js:637-653
```

### 2.2 RENDER → 字形测量

```js
// js/text-layout-v4.js glyphCorners：用 measure(ch, fontPx) 返回的
// TextMetrics.actualBoundingBoxAscent/Descent/Left/Right（无则回退 1.05×）
// padOf：max(PAD=4, 0.12×fontSize) + stroke/2 + outline + shadow
```

### 2.3 RENDER → 片元（阴影契约）

```glsl
vec2 textShadowDir();          // = -normalize(uLightDir.xy)，顶光回退 (0,-1)
float textShadowMask(vec2 uv); // = texture2D(uTextTex, uv - dir*maxDist*cos(仰角)/2048 + o).g * uTextShadowAlpha
// uniform：uTextShadowOn / uTextShadowMaxDist / uTextShadowAlpha / uTextShadowColor / uTextShadowOffset
// 删除：uTextShadowLenMax / uTextShadowLenScale / uTextShadowBlur / uTextShadowLightOn
```

### 2.4 RENDER → JS 模型

```js
// js/text-shadow.js
NS.textShadow.params(shadowState) -> { on, maxDistPx, alpha, color, offsetUv }
NS.textShadow.project(lightDir, maxDistPx) -> { dirUv, distUv }  // distUv = maxDistPx*length(L.xy)/2048
// state.textShadow = { on, maxDist, alpha, color, offsetX, offsetY }
```

## 3. 评审门

| 门 | 时点 | 通过条件 | 责任人 |
| --- | --- | --- | --- |
| 契约冻结 | 开工前 | 各方签字 | LEAD |
| S1 | 截断完成 | A1/A2 + test 全绿 | LEAD+UX+RENDER |
| S2 | 阴影完成 | A3/A4 + test 全绿 + COMPILE_OK | LEAD+RENDER |

## 4. 冲突解决

- 数据契约冲突 → 总册 §3；视觉 vs 性能 → 先保性能；分歧 → 1 页 ADR。

## 5. 交接清单

- [ ] UX：`clampToCanvas` + 接入 + `test-text-extent` 增补，附边界截图。
- [ ] RENDER：ink 实测 + 余量 + `test-text-bake-v3` 增补，附重音截图。
- [ ] RENDER：片元/JS/UI/导出阴影简化 + `test-text-shadow` 增补，附四方位截图。
- [ ] QA：基线 + 全量回归 + 验收回填。
- [ ] LEAD：README/help/实施状态/变更记录。

## 6. 并行与依赖

```
契约冻结
├─► UX(S1 边界) ──► 依赖：无
└─► RENDER(S1 字形 + S2 阴影) ──► 依赖：无（可并行）
```
