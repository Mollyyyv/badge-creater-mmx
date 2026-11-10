# 徽章伪 3D 渲染工作台（PixiJS v7）

纯前端单页应用：上传 SVG 徽章 → 提取轮廓 → 生成 SDF 距离场 → 构建分层高度场 → 自定义 GLSL 着色（简化 Blinn-Phong）→ 导出 2048×2048 透明 PNG。全程浏览器本地完成，无服务端、无真实 3D 模型、无外部纹理。

渲染基于 **PixiJS v7.4.2（本地 vendor，固定版本）的 Pixi Filter**，仅输出**正面立体徽章图**（正交俯视 + 距离场高度扰动 + 差分法线），**不需要 3D 网格、不做旋转预览**。

## 快速开始

双击打开 `index.html` 即可（内置示例徽章自动加载，可直接调节参数/导出）。

- PixiJS 7.4.2 已本地化在 `vendor/pixi-7.4.2.min.js`（UMD），无需 CDN、无需联网。
- 其余模块均为项目内自包含 JS，无 ES 模块、无构建步骤，`file://` 直接可用。
- 双击 `test.html` 可运行纯模块自测（覆盖矩阵/SVG 路径/轮廓/镂空分类/EDT/SDF 打包，不依赖 PixiJS/WebGL）。

## 技术约束实现

| 约束 | 实现 |
|---|---|
| 固定 Pixi 7.4.2 + Pixi Filter | `vendor/pixi-7.4.2.min.js`，`new PIXI.Filter(vertexSrc, fragmentSrc, uniforms)` |
| 顶点着色器硬编码 | `js/shader.js` 内 `VERTEX_SRC` 字符串（复刻 PixiJS 默认滤镜顶点着色器，不外部加载） |
| 片元着色器同步读取 | `index.html` 内 `<script type="x-shader/x-fragment" id="badge-fragment-shader">`，`document.getElementById().textContent` 同步读取，禁止 fetch |
| 片元首行 `precision mediump float;` | 片元源码首行强制；`js/shader.js` 剥离该行交给 PixiJS 自动补全（避免重复声明） |
| 块注释 / 小数点数值 | 片元全部使用 `/* */` 注释、浮点字面量带小数点 |
| 捕获并打印编译日志 | `NS.shader.selfCheck()` 在裸 GL 上编译顶点+片元并打印 `getShaderInfoLog` |
| SDF 独立采样器 | 滤镜自定义 uniform `uSdfTex` 直接采样 SDF 纹理（精灵保持纯白），避免 Pixi 预乘 alpha 破坏 16bit 数据通道 |
| 蒙版只取深色填充 | `svg-parser.fillLuminance()` / `isMaskEntry()`：亮度 < 0.5 的填充与描边参与蒙版，白底/纸色等浅色填充被排除（线稿 SVG 只渲染黑色线条部分） |
| 管线 | SVG → path → 距离场 → 差分法线 → Blinn-Phong |
| 材质 / 纹路预设 | 铜/白银/黄金/铂金/钻石/全息幻彩；无/同心圆/竖拉丝/45° 斜拉丝（纹路作为高度扰动叠加） |
| 禁止频繁新建 Filter | 预览与导出各自只 `new PIXI.Filter(...)` 一次，参数全部经 uniform 动态更新 |
| 仅正视图 | 不做侧向几何、不做 3D 旋转预览，仅缩放/平移 |

## 处理管线

```
SVG 上传 ─► 解析(viewBox/变换/fill-rule，shape→path)
        ─► parse-svg-path 解析 d 属性（含圆弧→三次贝塞尔）
        ─► svg-path-contours 扁平化提取闭合轮廓
        ─► 轮廓分类：嵌套深度奇数次 → 镂空；其余 → 外轮廓
        ─► Canvas 2D 栅格化 + Felzenszwalb 精确欧氏距离变换（O(n)，异步分块）
        ─► 双 SDF 打包 16bit×2 通道进 RGBA 纹理（R+G=全图形距离，B+A=外轮廓距离）
        ─► 取景按内容包围盒（非 viewBox），留白大的画稿自动铺满画布
        ─► PixiJS Texture.fromBuffer 直传 GPU（NPM / 线性滤波）
        ─► Pixi Filter 片元：距离解码 → 高度场（镂空=0，底板=低，浮雕=中，倒角峰值在边缘）
        ─► 邻域差分求法线 → Blinn-Phong + 菲涅尔 + 全息色散
        ─► 透明 PNG 导出（预览低分辨率 / 导出高分辨率）
```

### 双 SDF 设计

- **mask 距离场**（全部图形，含镂空）：驱动 alpha、浮雕、内部纹理。
- **外轮廓距离场**（仅外轮廓剪影）：驱动倒角，保证镂空区域保持 0 高度、无倒角边缘。

### 描边线条模式（Stroke-SDF）

渲染模式下拉（自动 / 实心填充 SDF / 描边线条 SDF）支持 `fill="none"` 的线稿 SVG（Lucide 线性图标、开放路径 stroke 图标）：

- **自动检测**：内容含填充图形 → 实心管线；全部为描边 → 描边管线（含填充的图形强制路由实心）。
- **中心线距离场**：`js/stroke-sdf.js` 提取描边曲线（`<circle>` 闭式快路径；路径展开为线段 + 三次贝塞尔，控制点烘焙元素矩阵、线宽随 √|det m| 缩放），逐像素求到中心线最短距离得 `field = halfStrokeW − dist`，仅线条区域凸起、内部镂空。
- **编码与实心管线完全同构**：同一 16bit 双通道打包与 uniform 契约，着色器 / Pixi 滤镜 / 材质逻辑零修改；`maskRange = 最大线半宽`。
- **边界**：贝塞尔分段总数 ≤ 128（超限警告并拒绝采样）；不支持端点/转角圆角扩展（linecap/linejoin 忽略）；开放路径不自动闭合（Z 仅补回起点线段）；布尔为 SDF 并（不支持差集/交集）。
- **形态说明**：着色器浮雕随「到边界距离」递减，描边渲染为两侧抬起的凸沿 + 边缘倒角，而非中心圆顶；可用「浮雕/倒角」滑块调出多种压印观感。
- **性能**：曲线按线宽细分 + 逐行包围盒裁剪 + 弦距离预过滤，直线/圆走闭式；典型图标 1024² 约 0.2–2 秒（异步分块带进度）。模式切换 300ms 防抖后全量重算。

## 徽章分层模型

| 层 | 参数 | 说明 |
|---|---|---|
| 倒角层 | 宽度 / 高度 / 峰值位置 | 外轮廓内侧边缘形成倒角顶峰，向内平滑过渡 |
| 主体浮雕层 | 高度 / 软边 | 低于倒角峰值、高于底板，靠近任意图形边缘时凸起 |
| 底板基底 | 高度 | 低且平稳，承载程序化纹理 |
| 纹理扰动 | 密度 / 深度 / 模糊 / 角度 / 衰减 | 同心圆螺纹、竖向拉丝、斜向拉丝，作用域可选仅底板或整个表面 |

所有像素参数以 2048px 为基准存储，渲染时按当前 SDF 分辨率等比缩放，预览/导出外观一致。

## 材质预设（精确值）

| 材质 | 基础色 | ambient | diffuse | specular | shininess | metallic | roughness | 特殊 |
|---|---|---|---|---|---|---|---|---|
| 铜 | [184,115,51] | .25 | .6 | .35 | 24 | .82 | .32 | |
| 白银 | [225,228,232] | .2 | .45 | .75 | 60 | .95 | .14 | |
| 黄金 | [255,215,0] | .22 | .5 | .65 | 42 | .92 | .18 | |
| 铂金 | [212,218,222] | .2 | .42 | .82 | 90 | .97 | .08 | |
| 钻石 | [245,250,255] | .1 | .15 | .95 | 180 | 0 | .01 | ior 2.42 菲涅尔边缘提亮 |
| 全息幻彩 | [255,255,255] | .15 | .2 | .85 | 120 | .3 | .05 | RGB 色散 + 色相滚动 1.2，强度 .45 |

规则：roughness 越小 shininess 越高；metallic 越高高光越接近基础色。

## 光照

固定方向光模型：主方向光（左上角 45° 默认，圆盘拖拽：距圆心 = 仰角，角度 = 方位角，强度/颜色可调）+ 环境光 + 对角补光（与主光相对、25° 仰角）。简化 Blinn-Phong，非完整 PBR。

## 模块 → 交付清单映射

| 交付模块 | 文件 |
|---|---|
| SVG 上传与解析 | `js/svg-parser.js`（含 `<use>`/变换累积/shape→path/基础文字） |
| 路径轮廓提取 | `js/parse-svg-path.js`、`js/svg-path-contours.js`、`js/contours.js` |
| SDF 生成 | `js/sdf.js`（精确 EDT，异步分块带进度） |
| 描边 SDF 生成 | `js/stroke-sdf.js`（中心线距离场：贝塞尔牛顿投影 / 线段圆闭式，异步分块带进度） |
| 片元着色器 | `index.html` 内 `<script type="x-shader/x-fragment">`（高度场/纹路/光照 GLSL 全内联） |
| 顶点着色器 / uniform 同步 / 编译自检 | `js/shader.js` |
| 材质参数切换 | `js/materials.js` |
| 光源交互控制 | `js/lighting.js`（方向换算，圆盘 UI 在 `js/ui.js`） |
| 实时预览画布 | `js/renderer.js`（PixiJS Application + 复用 Filter，缩放/平移/棋盘格/抗锯齿） |
| 透明 PNG 导出 | `js/exporter.js`（离屏 PixiJS Renderer + 复用 Filter，重生成高分辨率 SDF） |
| 界面接线 / 主控 | `js/ui.js` / `js/main.js` |

## 性能与抗锯齿

- 预览默认 1024² SDF（可在 256–2048 调节）；导出前按所选分辨率（默认 2048²）重新生成，进度条显示。
- EDT 为 O(n) 精确算法，异步分块执行不冻结 UI（2048² 约 1–3 秒）。
- SDF 以 16bit 双通道打包，线性滤波下无损；边缘 alpha = `smoothstep(-aaPx, aaPx, dist)`，aaPx 按屏幕像素折算（钳制 0.2–4 SDF px），缩放时轮廓始终锐利。
- PixiJS 强制 WebGL1（`PIXI.settings.PREFER_ENV = PIXI.ENV.WEBGL`），片元按 GLSL ES 1.00 书写（`gl_FragColor`/`texture2D`/`attribute`/`varying`）。

## 已知限制

- 不支持 `clipPath`、`mask`、渐变填充、外部图像、外部字体（文本用 Canvas 系统字体渲染）。
- 文本为栅格化参与，不参与外轮廓倒角；描边参与主体 mask，不参与倒角剪影。
- 镂空按 SVG fill-rule 语义在**同一 path 内**分类（跨 path 嵌套的镂空请合并到同一 path 或使用 evenodd）。
- 描边模式忽略 linecap/linejoin（线段端头为平头）、不支持差集/交集布尔；贝塞尔分段 ≤ 128。
- 需要 WebGL1（GLSL ES 1.00）；透明导出依赖 `toBlob` + `preserveDrawingBuffer`/渲染纹理读回。

## 库来源说明

- PixiJS v7.4.2（MIT）：本地 vendor `vendor/pixi-7.4.2.min.js`，UMD 构建，固定版本。
- [parse-svg-path](https://github.com/jkroso/parse-svg-path)（MIT）与 [svg-path-contours](https://github.com/mattdesl/svg-path-contours)（MIT）——在 `js/parse-svg-path.js`、`js/svg-path-contours.js` 中作为兼容重新实现内置（无外部依赖）。
- 距离场采用 Felzenszwalb–Huttenlocher 精确 EDT（自实现），功能等价于 `svg-path-sdf` 的栅格化+距离场，但为 O(n) 精确算法，2048² 下精度与性能更优。
