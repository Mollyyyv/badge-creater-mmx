# 徽章伪 3D 渲染工作台（PixiJS v7）

纯前端单页应用：上传 SVG 徽章 → 提取轮廓 → 生成 SDF 距离场 → 构建分层高度场 → 自定义 GLSL 着色（简化 Blinn-Phong）→ 导出 PNG/JPEG/WebP（1024/2048/4096）。全程浏览器本地完成，无服务端、无真实 3D 模型、无外部纹理。

渲染基于 **PixiJS v7.4.2（本地 vendor，固定版本）的 Pixi Filter**，仅输出**正面立体徽章图**（正交俯视 + 距离场高度扰动 + 差分法线），**不需要 3D 网格、不做旋转预览**。

## 快速开始

双击打开 `index.html` 即可（内置示例徽章自动加载，可直接调节参数/导出）。

- PixiJS 7.4.2 已本地化在 `vendor/pixi-7.4.2.min.js`（UMD），无需 CDN、无需联网。
- 其余模块均为项目内自包含 JS，无 ES 模块、无构建步骤，`file://` 直接可用。
- 双击 `test.html` 可运行纯模块自测（覆盖矩阵/SVG 路径/轮廓/镂空分类/EDT/SDF 打包/描边中心线/底座距离场，不依赖 PixiJS/WebGL）。

## 图层能力（三个 Pass）

| 图层 | 着色器 | 说明 |
| --- | --- | --- |
| 底板层 | `uPass = 0` | 圆 / 正多边形底板 + 边框环；独立大小、位置、旋转 |
| 图案层 | `uPass = 1` | SVG 图案 SDF；**裁切基准可切换**：按底座外侧（默认）/ 按边框里侧 / 不裁切（底座卡「裁切基准」） |
| 文本层 | `uPass = 2` | 独立第三类图层，最多 6 层按 z 合成；直排 / 上弧线 / 下弧线 / 整圈环字 / 斜排；参与材质光照（`matRegion` + `shade`） |

### 图案裁切基准

- `base-sdf.js` 在固体场 / 边框场之外**新增内接形场** `inner`（半径 = R − 边框宽度 的内接多边形，独立 RGBA 纹理）；固体场与旧 `pixels` 逐字节不变；
- 片元按 `uClipMode` 三档选择裁切基准，默认 `0`（外侧）与改动前逐像素一致；
- 「按边框里侧」时图案在边框环带内不再出现，边框本身不受影响。

### 文本图层

模块：`js/text-layout-v4.js`（五种布局 / 内容包围盒 / 字形中心）→ `js/text-layers.js`（图层模型 / 预设 / JSON 往返 / 锚点解析 / 旧布局迁移）→ `js/text-bake.js`（Canvas2D 烘焙）→ 片元 `uPass = 2`；选中框交互在 `js/selection-overlay.js` + `js/text-gesture.js`。顶栏不再有图层工具栏，显隐在侧栏 layer-card，线稿预览在图层页底部/快捷键 L。

- **五种布局**：直排 / 上弧线 / 下弧线 / 整圈环字 / 斜排；弧形与环字支持正向 / 反向（`orientation out/in`）、可视化弧度/半径/起点控制点；直排/斜排支持走势角 ±60° 与字体倾斜 ±45°；
- **文本材质（与图案层同源）**：槽 0=跟随图案层当前材质（LUT 的 `s=7` INHERIT 槽实时写入 `state.mat`），1..6=铜/银/金/铂/钻/全息（片元用 `texelToMat()` 解包同一张 `uRegionLut`，走与图案层**同一个** `textShade()`），**7=无材质（平涂）**。切换全局材质文本会同步变化，不再出现「一选材质就全息幻彩」；侧栏还有「同层 / 全部」一键把文本材质对齐到图案层，以及 `材质光照` 开关（`uTextMatOn=0` 时全部按平涂出基色+倒角）。
- **平涂阴影随光照伸/缩**：平面斜投影拖影，长度 `lenPx = clamp(L · sinθ / Lz, 0, 120) = L / tanθ`（θ = 光线与底板夹角）——**光越斜影子越长，顶光时收拢为 0**，方向 = `−normalize(L.xy)`（随方位角旋转）；`blur` 大时叠加 ±15° 的两条采样做软化；字号越大上限越高（`uTextShadowLenScale`）。参数：`textShadow = {on, maxLenRatio, blur, alpha, color, offsetX, offsetY}`，旧 `len/soft` 快照读取时自动换算。
- **文本边界（画布全域）**：文本 atlas 覆盖**整个画布 0..1**，`compositeAtlas` 只按像素越界裁剪、不做内容裁剪；文本框可以跨越画布边缘（跨边部分照常渲染，只是画布外不可见）。视口丢失时画布右下角出现「定位到文字」胶囊，`fit` 取景自动并入文本包围盒。
- **框随文字**：`fit='text'` 默认，字号/内容/布局变化后自动更新包围盒；手动缩放后仍保持 `fit='text'`（不把框当裁剪边界），固定框越界也会自动切回；
- **旋转/缩放**：旋转按「起始角 + 增量」+ 真实 DOM 中心，抓任意点不跳角，Shift 15°；8 手柄缩放联动字号（角默认自由、Shift 等比；边手柄非等比时按 `stretchX/Y` 拉伸字形）；
- **自适应文本纹理**：`js/text-atlas.js#resolveTextAtlasRes` 按**字号 + 描边宽度**选 2048/4096（下限 2048、上限受 `MAX_TEXTURE_SIZE` 约束，框宽不再抬分辨率）；拖动中 0.55 轻量预览，松手恢复满材质；导出时若预览分辨率 ≥2048 会按 4096 重烘再降采样。
- **设计能力**：6 套文字预设（`TEXT_PRESETS_V2`）、材质同步、纯向外扩轮廓（烘焙期膨胀，轮廓独立颜色）、材质轻投影（长度 ×0.35、不透明度 ×0.5，默认关）、光照动画预览 + WebM 导出（`js/anim-export.js`，vp9→vp8→webm 回退，24fps / 1–10s）。
- **溢出**：缩字号（受最小字号保护）/ 换行 / 允许溢出 / 截断越界字；
- **两级缓存**：布局/框尺寸/`fit` 变化重排并重烘该框；移动/旋转只改变换，不重烘；改 A 层不影响 B / C（`handlers.onTextStats()` 可看计数）；
- **JSON 1:1**：`NS.textLayers.serialize / deserialize` 深拷贝 + 默认值补齐，未知字段原样保留，随快照一起存取；
- 文本层自带 `anchor`，**不参与「整体」缩放**（整体只缩放图案 + 底板）；切到「文本」模式（快捷键 `4`）后拖拽移动、滚轮 / `Z` 缩放字号；默认「框随文字」。

### 自测

```bash
node test-clip.cjs           # 底座内接形场（图案里侧裁切基准）
node test-text-layout-v4.cjs # 五种布局（直排/上弧/下弧/整圈/斜排）
node test-text-gesture.cjs   # 旋转增量 / PPT 缩放 / 布局控制点映射
node test-text-serialize.cjs # 图层模型 / JSON 往返 / 锚点
node test-text-bake-v3.cjs   # 框级烘焙 / 图集合成（Canvas2D 桩）
node test-text-cache.cjs     # 两级缓存 + 叠放顺序 + JSON 1:1（端到端）
node test-text-sdf.cjs       # 文本材质距离场（EDT 公开接口）
node test-fonts.cjs          # 字体注册表（分组 / 回退 / 唯一 id）
node test-layer-entry.cjs    # 图层入口 / 参数抽屉 / 文本交互静态契约
node test-shader-syntax.cjs  # 片元静态检查（配对 / uniform 预算 / WebGL1 红线）
node test-base-sdf.cjs && node test-stroke-sdf.cjs && node test-adjust.cjs   # 内核回归
```

文本图层专项（G1 画布全域 / G2 材质同源 / G3 阴影随光）：

```bash
node test-text-extent.cjs     # 取景并入文本包围盒 / 视口与框相交
node test-text-material.cjs   # 材质槽 → LUT 槽位映射、材质同步模型
node test-text-shadow.cjs     # 投影公式 1/tanθ（长度/方向/钳制/字号缩放）
node test-anim-export.cjs     # 光照动画帧参数 + WebM 导出降级
node test-glsl-semantics.cjs  # 把片元里的 texelToMat / textShadowProj 转译执行后与 JS 对拍
node test-docs-consistency.cjs # 文档与代码常量公式口径一致
node test-g1-canvas.cjs && node test-g2-material.cjs && node test-g3-shadow.cjs  # 按需求目标分组的不变量护栏
```

像素回归（需真实浏览器，脚本自启 headless Edge/Chrome）：

```bash
powershell -File scripts/text-light-regression.ps1   # T1 画布全域 / T2 六材质可区分 / T3 阴影四方位五档
node scripts/verify-shader.cjs --run                 # 真实 GPU 编译片元（沙箱内只能拿到 SHA 与探针）
```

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

### 底座图层系统（Base SDF）

右侧「底座」面板（**默认关闭**，手动勾选启用）为图案下方叠加一个底板层，三层堆叠：**底座底色 → 底座边框 → 用户图案**（上层直接覆盖下层）：

- **内置形状**：圆形 / 正方形 / 菱形（45° 方）/ 三角形 / 五边形，与图案共用坐标空间（圆心 = 图案取景中心，半径 = `badgeRadiusPx × 半径倍率`；`badgeRadiusPx` = **内容到取景中心的真实最大距离**——实心管线取外轮廓顶点最大距、描边管线取端点/控制点最大距外扩线宽，圆形内容不再按 bbox 对角半长虚增 √2），不支持自定义底座外形。
- **底座固体场**：驱动全局裁切——任何超出底座边界的图案/边框像素在片元内直接 `discard`（裁切下沉到着色器，无 JS 位图裁切，边缘 alpha 梯度连续）；内部填充纯色平面（无凸起、无纹路），可取色器或快捷色块调整。
- **底座边框场**：环带 `min(s_outer, −s_inner)`（外接多边形与内接多边形之差），完全落在底座固体区内；边框为**独立材质**（与图案材质同一材质枚举、互不影响），仅在边框区域应用现有 PBR 浮雕，底色区域保持平面。
- **生成方式**：正 n 边形有符号距离闭式（≤5 条边逐边线段距离 + 凸包符号），无栅格化/EDT；距离按渲染消费上限钳制（倒角 ≤ 80、浮雕带 ≤ 168，px@2048 基准），远外部为常量、深内部按**内切圆半径**（apothem = R·cos(π/n)，圆 = R）取常量 → 仅中间环带逐像素解析求值。与图案 SDF 同 16bit 双通道打包契约（R+G=固体场、B+A=边框场），复用 `uSdfTex` 同机制的 `uBaseSdfTex` 采样器。
- **自动取景**：底座开启时取景盒并入底座圆盘（内容中心 ± badgeRadiusPx×半径倍率），任意倍率下底座完整落在 SDF 域内、不被画布边界裁平（图案随倍率等比缩小，1.2× 约 0.90×、2.0× 约 0.54×）；无图案仅底座时半径饱和于纹理可用半宽（约 ≥1.17× 贴画布边）。底座/图案的独立**偏移**仍可能把内容移出取景域被裁切，属预期。
- **图层调试视图**：底座面板「图层调试」下拉可单独渲染 **只底色 / 只底座边框 / 只图案** 某一层（材质 PBR 照常、底座裁切保持），用于定位问题在 SDF 生成还是图层合成/材质渲染。
- **层独立排版**：图案层与底座层可分别移动位置（px@2048 基准），图案层可独立缩放（0.5–2×）；均为 UV 变换 uniform，**零 SDF 重算**，拖动即时生效。
- **重建路径**：形状 / 边框宽度调整只重算底座 SDF（图案 SDF 复用，300ms 共享防抖）；半径倍率与启用开关改变取景盒，触发图案 SDF 全量重建（同样 300ms 防抖）；移除图案后底座可独立渲染；底座关闭时完全走内容取景，输出与改动前逐位一致。
- **校验**：边框宽度需小于底座半径（越界钳制为半径 ×0.9）；默认 **60**（px@2048）。

## 区域编辑

右侧「区域」面板（自动识别）把导入 SVG 的彩色填充 / 描边 / 文字按「颜色量化 + 按色连通域」自动切分为可独立编辑的区域（色块 / 描边 / 文字 / 外框各自成区：≤12 代表色、4 邻域同代表色才连通、碎屑并入最近同色大分量）：

- **逐区域字段**：颜色（覆盖色，取色器 / 十六进制 / 快捷色块）、材质（0=跟随全局，1..6=铜/银/金/铂/钻/全息）、区域高度（px@2048，局部隆起）、可见、命名、锁定。
- **交互**：画布点选区域、Shift 多选、悬浮高亮；撤销 Ctrl+Z、重做 Ctrl+Shift+Z / Ctrl+Y；「重置该区」一键恢复覆盖色 / 材质 / 高度 / 可见。
- **快照持久化**：区域编辑字段随参数快照保存 / 恢复（区域 id 与图案强绑定，换图重建区域图，快照按图案签名对齐恢复）。
- **已知限制**：z 层级暂不参与渲染（仅保留为元数据）；浏览器渲染自检需人工复核；彩色 SVG 区域效果最佳，纯线稿（无填充）仅整体成区。

### 图层与配色方案

- 图案层与底板层为两个独立图层，可分别显隐与变换；顶部「图案层 / 底板层 / 整体」三态是图层编辑的唯一入口（快捷键 1/2/3）。
- 缩放统一为「先选层、再缩放」：滚轮或 Z（放大）/ Shift+Z（缩小）只作用于当前层；整体模式同步缩放两者。
- 区域填色已并入「图案层」卡（「构图 / 区域填色」子页签），颜色栏提供 5 套风格配色（中国风 / 赛博朋克 / 莫兰迪 / 马卡龙 / 金银金属），每套 7 色。

## 徽章分层模型

| 层 | 参数 | 说明 |
|---|---|---|
| 底座底色（可选） | 形状 / 大小 / 位置 / 底色 | 底板层，全局裁切边界 + 平面纯色，无凸起 |
| 底座边框（可选） | 边框宽度 / 独立材质 | 底板外缘环带，材质浮雕 + 倒角 |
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
| 底座 SDF 生成 | `js/base-sdf.js`（正多边形固体场 + 边框环场闭式，16bit 双通道打包，异步分块带进度） |
| 文本取景 / 阴影 / 动画导出 | `js/text-extent.js`、`js/text-shadow.js`、`js/anim-export.js` |
| 片元着色器 | `index.html` 内 `<script type="x-shader/x-fragment">`（高度场/纹路/光照 GLSL 全内联） |
| 顶点着色器 / uniform 同步 / 编译自检 | `js/shader.js` |
| 材质参数切换 | `js/materials.js` |
| 光源交互控制 | `js/lighting.js`（方向换算，圆盘 UI 在 `js/ui.js`） |
| 实时预览画布 | `js/renderer.js`（PixiJS Application + 复用 Filter，缩放/平移/棋盘格/抗锯齿） |
| 透明 PNG 导出 | `js/exporter.js`（离屏 PixiJS Renderer + 复用 Filter，重生成高分辨率 SDF） |
| 界面接线 / 主控 | `js/ui.js` / `js/main.js` |

## 性能与抗锯齿

- 预览默认 1024² SDF（可在 256–2048 调节）；导出前按所选分辨率（默认 2048²）重新生成，进度条显示。
- 导出格式：PNG（透明）/ JPEG（白底）/ WebP（透明）；保存走 Picker → 下载 → 新标签/剪贴板/系统分享；`file://` 下弹保存面板。
- EDT 为 O(n) 精确算法，异步分块执行不冻结 UI（2048² 约 1–3 秒）。
- SDF 以 16bit 双通道打包，线性滤波下无损；边缘 alpha = `smoothstep(-aaPx, aaPx, dist)`，aaPx 按屏幕像素折算（钳制 0.2–4 SDF px），缩放时轮廓始终锐利。
- PixiJS 强制 WebGL1（`PIXI.settings.PREFER_ENV = PIXI.ENV.WEBGL`），片元按 GLSL ES 1.00 书写（`gl_FragColor`/`texture2D`/`attribute`/`varying`）。

## 启动故障自查

打开页面若出现红色横幅，可直接按横幅点名处理（不再只有一句 TypeError）：

| 横幅文案 | 含义 | 处理 |
| --- | --- | --- |
| 脚本加载失败：js/xxx.js | 该 `<script src>` 没加载成功（文件缺失 / `file://` 被拦 / 路径写错） | 确认文件存在；改用本地静态服务器（`python -m http.server` 后访问 `http://127.0.0.1:8000/`） |
| 启动中止：模块加载失败 | 文件都在，但某个脚本执行到一半抛错，导致后续模块未注册 | 打开 F12 控制台看 `[boot]` 前缀的原始异常；控制台执行 `Badge.boot.checkModules()` 可看缺失清单 |
| PixiJS 未加载 | `vendor/pixi-7.4.2.min.js` 没执行 | 确认 vendor 目录完整 |
| 渲染器无法创建（WebGL 不可用） | 浏览器/驱动禁用了 WebGL | `chrome://gpu` 查看；远程桌面、精简虚拟机常见 |

自检命令（Node，无需浏览器）：

```bash
node test-boot-diagnostics.cjs   # 启动链路的静态契约（模块自检 / 错误分类 / onerror）
node test-boot-smoke.cjs         # 用 vm + DOM 桩真执行 index.html 的全部 41 个脚本，验证 boot 不抛异常
```

## 已知限制

- 不支持 `clipPath`、`mask`、渐变填充、外部图像、外部字体（文本用 Canvas 系统字体渲染）。
- 文本为栅格化参与，不参与外轮廓倒角；描边参与主体 mask，不参与倒角剪影。
- 镂空按 SVG fill-rule 语义在**同一 path 内**分类（跨 path 嵌套的镂空请合并到同一 path 或使用 evenodd）。
- 描边模式忽略 linecap/linejoin（线段端头为平头）、不支持差集/交集布尔；贝塞尔分段 ≤ 128。
- 底座与图案共享同一 SDF 取景域，底座开启时取景自动扩框容纳底座圆盘（任意倍率完整可见，图案等比缩小）；底座/图案层独立偏移超出取景域的部分仍会被裁切。
- 需要 WebGL1（GLSL ES 1.00）；透明导出依赖 `toBlob` + `preserveDrawingBuffer`/渲染纹理读回。
- 文本图层：文本框可以跨出画布，但画布之外的部分不可见（atlas 域 = 画布 0..1，靠取景/定位不全靠扩域）；面积超过画布 4 倍的异常框会跳过烘焙并提示。
- 平涂阴影是平面斜投影近似（不是真实法线阴影）：顶光时长度归零、光接近水平时由 120px 封顶，不做接触硬化。

## 库来源说明

- PixiJS v7.4.2（MIT）：本地 vendor `vendor/pixi-7.4.2.min.js`，UMD 构建，固定版本。
- [parse-svg-path](https://github.com/jkroso/parse-svg-path)（MIT）与 [svg-path-contours](https://github.com/mattdesl/svg-path-contours)（MIT）——在 `js/parse-svg-path.js`、`js/svg-path-contours.js` 中作为兼容重新实现内置（无外部依赖）。
- 距离场采用 Felzenszwalb–Huttenlocher 精确 EDT（自实现），功能等价于 `svg-path-sdf` 的栅格化+距离场，但为 O(n) 精确算法，2048² 下精度与性能更优。
