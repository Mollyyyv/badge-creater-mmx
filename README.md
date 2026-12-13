# badge-creater-mmx
这是一个伪3d徽章生成器
# 徽章伪 3D 渲染工作台（PixiJS v7）

纯前端单页应用：上传 SVG 徽章 → 提取轮廓 → 生成 SDF 距离场 → 构建分层高度场 → 自定义 GLSL 着色（简化 Blinn-Phong）→ 导出 PNG/JPEG/WebP（1024/2048/4096）。全程浏览器本地完成，无服务端、无真实 3D 模型、无外部纹理。

渲染基于 **PixiJS v7.4.2（本地 vendor，固定版本）的 Pixi Filter**，仅输出**正面立体徽章图**（正交俯视 + 距离场高度扰动 + 差分法线），**不需要 3D 网格、不做旋转预览**。

## 快速开始

双击打开 `index.html` 即可（内置示例徽章自动加载，可直接调节参数/导出）。

- PixiJS 7.4.2 已本地化在 `vendor/pixi-7.4.2.min.js`（UMD），无需 CDN、无需联网。
- 其余模块均为项目内自包含 JS，无 ES 模块、无构建步骤，`file://` 直接可用。
- 双击 `test.html`（本地副本，已移出版本库）可运行纯模块自测（覆盖矩阵/SVG 路径/轮廓/镂空分类/EDT/SDF 打包/描边中心线/底座距离场，不依赖 PixiJS/WebGL）。

### 独立运行（不接砺安题库）

本目录是**独立版**徽章渲染工作台：不依赖砺安题库（服务器、数据库、登录态、前端），可单机使用。

- **启动**：`cd server && npm install && node --no-warnings server.js` → 浏览器打开 `http://127.0.0.1:8080/index.html`。
- **`.env 可缺省`**：`server/.env` 不存在也照常运行（默认 `AI_PROVIDER=mock`、`PORT=8080`、`HOST=127.0.0.1`）。只有要用 AI 文生图才需要配 key。
- **数据全在** `server/data/`（或 `WB_DATA_DIR` 指向别处）：主库 `badge.db`、原图 `images/`、缩略图 `thumbs/`、备份 `backups/`、运行态 `runtime/`。整目录拷走即可迁移。
- **渲染接口保留且可选**：`/api/render/badge`、`/api/render/health` 一直在。未配置 `BADGE_RENDER_TOKEN` 时为**开放模式**（启动打一条 warn）——只在 `HOST=127.0.0.1` 的本机场景下安全；要让外部调用方接入，请设一个非空 token 并只在内网暴露。
  - 独立单机使用时**没有人调用这两个接口**（前端不调，只有外部系统会调），因此 `/api/render/health` 的 `lastErrorCode` / `lastErrorAt` 恒为 `null` 属**正常**；只有真的被调用过并失败后才会填值。
  - 工作台界面里「用于绑定成就」「管理端『徽章设计』页」这类措辞是该功能**上游来源的上下文说明**（为与上游源码逐字一致而保留），独立使用时**不影响任何操作**——快照 id 复制出来存哪儿都行。
- **离线可降级**：服务端不可达时页面不会白屏，顶栏显示「离线·本地暂存」，快照面板只读缓存；**快照 id 仍可复制**（快照卡与详情面板上的「复制」按钮与剪贴板无关后端）。
- **自检**：`powershell -ExecutionPolicy Bypass -File scripts/standalone-check.ps1`（默认 18080）——临时移走 `server/.env`、起服务、验证数据库/渲染服务/首页/无题库端口外连/前端无题库路由/渲染接口仍在，最后必定恢复 `.env`。退出码 0 = 全部通过。
  - 前提：先跑过一次 `cd server && npm install`（否则 `server/node_modules` 缺失，自检会在 C1 就红，报 `MODULE_NOT_FOUND`——这是**正确**的失败，不是脚本坏了）。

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

**文本层不受底板裁切（2026-12-07，v2 修订）**

- 文本片元**不读取任何底板裁切量**（`uBaseSdfTex` / `uBaseInnerTex` / `sharedClipDist` / `uClipMode` 命中数为 0），
  底座开关与「裁切基准」都影响不到文字。
- 文本像素来自 atlas，而 **atlas 域恒为画布 `0..1`**。文字一旦整体落到 `0..1` 之外，片元会丢弃它
  （看起来像「被底座切断」）。因此由两处保证文字始终在可见区内：
  1. **相机取景纳入文本包围盒**（`EXTENT_ALL.text`）——底座开启、相机缩小时文字仍完整；
  2. **文本框拖拽半幅收敛到 `TEXT_DRAG_LIMIT_UV = 0.62`**（框中心在画布 12%~88% 间移动）。
- **为什么不扩 atlas 域**：`boxSize()` 的烘焙密度是 `R = maxSize / maxSide`，只与框自身尺寸有关、
  与 atlas 的 `res` 无绑定；`compositeAtlas` 按 `bx * res` 写入，成立前提正是「atlas 域 ≡ 画布 0..1」。
  扩域会让位图按错误密度写进 atlas → 字形塌缩、**文字完全不可见**（v1 踩过）。
  执行方若需支持「文字远离画布」，须让烘焙密度与域同步（方案 B），而不是放开拖拽半幅。
- `uTextUvScale / uTextUvOffset` 仍保留在片元里，但值恒为 `(1,1)/(0,0)`；
  `compositeAtlas` 会忽略非单位 `opts.domain` 并告警一次。坐标基由静态契约锁死（C6：像素坐标必须是 `bx * res`）。
- **导出取景钳制**：`clampExtentSpan()`（`EXTENT_MAX_SPAN_UV = 1.2`，由「主体 display 不低于无文字时 60%」反推）
  在预览与导出两处共用，避免文本包围盒把取景撑大导致导出主体缩成一点（白板）。
- 排障（两条命令）：
  - `Badge.debug.textRenderReport()` —— **画布上看不见字时优先用这个**。按「像素会不会被画出来」逐项检查
    （可见层数 / `uTextOn` / atlas 是否有像素 / `textSprite.visible` / `uTextUvScale` / 越界百分比），
    `verdict` 直接给出断在哪一步。
  - `Badge.debug.textClipReport()` —— 几何层面：文本包围盒、当前视口范围、越界量与裁掉百分比。
- 排障（缩略图）：`Badge.layerThumb.lastFail`（最后一次失败原因）、`Badge.layerThumb.lastPath`
  （最后一次走的路径：`snapshot` / `gl-render` / `cpu-compose`）。

### 图案层：作用域与单图案填色（2026-12-01）

图案栈里的每个图案都是独立图层，参数面板按**作用域**分成两个入口：

| 入口 | 浮窗里的卡 | 作用范围 |
| --- | --- | --- |
| 「图案层」卡的「参数」 | 构图与填色（只有「构图」页签）、材质预设、程序化纹路 | **全部图案**（整体变换 / 默认材质 / 默认纹路） |
| 「图案 · N」卡的「参数」（悬停卡片出现） | 构图与填色（「构图 / 填色」两个页签） | **只该图案**（独立材质与纹路 + 填色） |

- **作用域表达**：`item.material === null` / `item.tex === null` 即「跟随整体」，否则为「独立」；解析只经 `effectiveMaterial(item)` / `effectiveTex(item)`（`js/main.js`），预览与导出传**同一组** `{mat, tex, matPriority}`，保证所见即所得。整体换材质/纹路**不会**覆盖已设为独立的图案；图案侧有「材质：独立（钻石）」徽标与「跟随整体」一键复位。
- **填色只属于单个图案**：填色目标恒为面板目标（`editFillTarget()`），不随画布点击改变，「图案层（整体）」没有填色。整体态没有「填色」页签。
- **一键自动配色**（`js/colorize.js`，全纯函数）：
  - **20 套配色体系**（敦煌壁画 / 莫兰迪 / 梵高后印象 / 包豪斯 / 马卡龙 / 哥特暮色 / 浮世绘 / 克莱因蓝 / 新艺术 / 马格里布土陶 / 赛博朋克 / 宋代青绿 / 洛可可 / 柯达金胶卷 / 野兽派 / 塞纳河畔 / 玛雅壁画 / 北欧极简 / 巴洛克暗金 / 新古典主义），每套 8 色，每色带**配色角色**（底色 / 辅助 / 点色 / 结构 / 装饰 / 墨线）。
  - **相邻区域尽量不同色**（图着色）：按区域包围盒建邻接图（贴边算相邻、对角擦过与"被包在正中间的中心嵌块"不算），再用 DSATUR 顺序着色——优先处理"可选色最少"的区域，挑与已着色邻居色差最大、且全局还没用过的颜色。**不检测图案形状、不做对称填色**，同一方案在不同图案上都能用满 8 色。
  - 色数上限就是色板的 8 色：只有当某个区域的邻居超过 8 个（色板不够分）时才会出现少量同色；包住整图的底板/外框若断开后不影响其余区域连通，会单独用背景色，不参与约束。
  - 点方案卡 = 一次填满全部可填区域，**一次点击 = 一步撤销**；亮度走向（均衡 / 更浅 / 更深）、同步全局材质可即时切换。`sig` 前缀 `c3` 作为失效判据（旧 `c1`/`c2` 会提示「需重新套用」）。
- **自动配色后继续改色（2026-12-02）**：自动配色只是"一键铺底"，之后可以逐块手工改。
  - **改色不丢标记**：手工改某个区域时**保留** `fill.auto`，并用 `fill.auto.baseEdit` 记下「配色刚铺完的原样」；状态行显示「自动配色：敦煌（均衡）· 手工改 N 处」，方案卡仍高亮。
  - **逐步可撤销**：每次点击是一步历史（标签 `填色 · 区域 k` —— `js/history.js` 只按 label + 600ms 合并，标签里带区域 id 才能让不同区域各自成条；同一块 600ms 内连点会并成一步）。
  - **一键撤回**：状态行点「手工改 N 处」或按钮「全部还原为配色」→ 退回配色色（可再 Ctrl+Z 撤回）；「重新套用」→ 按当前方案与亮度重铺（覆盖手改）。`sig` 失配时亮度按钮不再置灰（不再看起来"整块坏了"）。
  - **吸管双入口**：① 填色模式下**右键**点任意区域（临时吸管，取完仍可继续填色）；② 点「吸管」按钮或按 `I` 进入吸管态，**左键**连续取色。两者都只换当前色、不改填色（`sampleFillColor` 为唯一实现）。`fill.tool` 因此扩为三态 `'off' | 'fill' | 'eyedropper'`。
  - **取点唯一实现** `pickFillTarget()`：左键填色、悬停高亮、右键吸管、吸管工具共用；失败分四码（no-target / no-region / outside-pattern / id0）各给不同提示。
  - **悬停高亮**在两种工具态下都生效（此前只在「填色」页签的区域拾取模式下生效，点工具时反而是盲点）。

- **五种布局**：直排 / 上弧线 / 下弧线 / 整圈环字 / 斜排；弧形与环字支持正向 / 反向（`orientation out/in`）、可视化弧度/半径/起点控制点；直排/斜排支持走势角 ±60° 与字体倾斜 ±45°；
- **文本材质（特征色径向渐变，2026-12-03 v2）**：文本层是**一条独立的渲染管线**，与图案层完全解耦——不采样 SDF、不算高度场、不做 Blinn-Phong 光照，用自己的片元 `#text-fragment-shader` 和 4 张自有纹理。
  - **立体感来自材质本身的明暗**：每个材质从 `图片/材质/*.png` 里用 k-means 提取特征色（按亮度升序），片元按「到笔画中轴的距离」做径向渐变：**越靠边沿越深、越靠中轴越亮**。不做任何法线/光照计算。
  - **色数可变（2026-12-03 二期）**：钻石切面与镭射幻彩各 **9 个特征色**（色相复杂，5 色会把色彩压扁——实测钻石亮度跨度 122→**150**、幻彩 92→**119**），其余 5 个材质保持 5 色。色表统一按 `STRIDE = 9` 打包，5 色材质用**线性重采样**扩到 9 个等距点（实测观感偏差最大 ΔE76 **1.88**，肉眼不可辨）；片元因此只有 `ramp9` 一条分支。
  - **不能用「复制末色」补齐**：实测 41 个采样点里会出现 20 个步长为零，后半个渐变直接平掉。色表分布有反例保护（改回后半个渐变会立刻变平）。
  - **幻彩的色相交融**：`blendMode: 'hue'` 的材质在亮度排序后按色相重排，**但必须保持亮度单调不减**——全局按色相排或贪心跳跃都会让亮度跳变（实测分别得到 `L=[107,222,186,…]` 与 `[…,226,144,…]`），因此实际做法是「按亮度带分桶、桶内按色相微调」。
  - 内置材质：拉丝铜 / 拉丝银 / 金箔 / 木纹 / 钻石切面 / 镭射幻彩 / 铂金（`js/text-materials.js#TEXT_MATERIALS`，由 `scripts/build-feature-colors.cjs` 从图片实测生成）。
  - 片元输入：`uTextTex`（覆盖度+距离）/ `uTextColorTex`（轮廓色与纯色）/ `uTextMatIdTex`（每像素材质索引，255 = 无材质）/ `uColorLut`（256×1 特征色表）；`t = dPx / uStrokeHalfPx`，其中 `uStrokeHalfPx` 是每个框烘焙时算出的**笔画半宽 px@2048**（`NS.textBake.strokeHalfWidth`，内部距离的 P90）。
  - **材质渐变开关**对应 `uMatOn`：置 0 时全部按纯色渲染（逃生阀，轮廓与描边照旧保留）。
  - **细笔画保护**：半宽 < 1.5px（如 <20px 的小字）时直接回落纯色，避免整条笔画被涂成单一最亮色。
  - **写入材质走 `NS.textLayers.setTextMaterialId(box, matId)`**（唯一入口）：先清 `materialFx` 别名再写 `box.matId`，切换后 toast 显示**实际生效**的材质名。直接赋 `box.material` 会被 `clampBox` 按别名改回平涂——这正是旧版「选了没反应」的原因。
  - **材质列表与图案层 / 底板分离**：文字材质下拉读 `TEXT_MATERIALS`（值为 matId 字符串），不共用图案层的 `NS.materials.SLOT_OF` 槽位表。
  - **文本层不做底板裁切**（刻意选择）：保持只读自有 4 张纹理、不依赖底座 SDF 管线；文字因此可以溢出到底座之外。
  - **每个文本框一块完整的参数悬浮窗（2026-12-03 二/三期）**：原本常驻侧栏的**整块「文本框属性」**（含**文本内容输入框**）已搬进画布浮窗——选中某个框，它旁边就出现属于这个框的完整参数面板。
    - 浮窗内：**文本内容 textarea + 应用按钮**（固定在顶部不随滚动）、位置/尺寸/旋转/字号、锚点、布局、材质、字体/字重/填充/描边/轮廓、最小字号保护、复制/删除/居中/适配文字等框操作。
    - **可自由拖动**：按住标题栏拖到画布任意位置；拖动后的位置**按框记住**（切走再切回仍在原处）。双击标题栏复位回自动贴靠。位置是内存级，刷新页面后回到自动贴靠。
    - **手动位置优先于自动贴靠**：没拖过的框仍自动贴在框旁边；拖过的框用你放的位置——否则相机缩放/平移的回调会把窗口拽回去，拖动等于无效。拖动过程中相机回调被抑制，不会抖动。
    - **白底样式与侧栏一致**：容器用同一套 token（`--panel`/`--border`/`--text`/`--shadow-pop`），并**删除了浮窗作用域内的深色覆盖**，让 `.lbl`/`select`/`input`/`.btn` 回落到全局基础样式，与侧栏逐像素同源。
    - 显示规则：选中 1 个框显示；0 个或多选隐藏；所在图层隐藏也不显示；关闭后取消选中再选回可恢复。新建框 / 应用预设 / 撤销重做 / 切换图层等所有改选中的路径都会同步浮窗。
    - 定位用 `NS.renderer.getViewMetrics()`，与选框覆盖层**同一套换算**，逐像素对齐；4 候选位（右→左→下→上）取第一个「不压框中心且完全在容器内」的，兜底夹取。
    - **留在侧栏的只有全局项**：图层不透明度、启用材质渐变（`state.textMatOn`）、平涂阴影（`state.textShadow`）——这些作用于所有文字，不属于单个框。「框/层」分页已删除（框页参数全进浮窗，层页只剩不透明度）。
  - **「同层 / 全部」材质同步按钮已删除**（用户要求）：UI 按钮、`ui.js` 监听、`main.js` 的 `onSyncTextMaterial`/`syncTextMaterial`/`syncTextMaterialModel` 全链路清除，源码里已无残留。批量改材质仍可用：**多选框 → 改材质一次生效**（走 `applyTextMaterialId` 的多选分支）。
- **平涂阴影（2026-12-03 修复）**：单层灰色复制沿 `−normalize(uLightDir2)` 偏移一次采样，距离**恒为 `maxDist`**，与光照仰角无关。
  - **修复内容**：原式 `distPx = maxDist × cos(仰角)` 在光接近顶光时把偏移压到 0（实测 89°→0.84px、90°→0px）。而阴影只画在字形外像素上，偏移趋 0 时采样点落回该空像素（覆盖度 0）→ **阴影完全消失**。现在调大就看得见。
  - **量程修正**：「最大长度」滑块原为 `0..2`，而数据默认 48、上限 120——一拖就被压到 ≤2，「调大」失效。现改为 `0..120 step 1`，与 `CONST.maxDistCap` 一致。
  - 参数：`textShadow = {on, maxDist(0..120), alpha(0..0.8), color, offsetX/Y}`（旧 `len/maxLenRatio` 快照读取时自动换算）。
  - **已删除两个死控件**：「软度」（`shadowBlur`）与「材质字也投影」（`shadowLight`）——两者在全库**从未被读取**，其中「材质字也投影」按用户要求删除；材质字是否投影统一由**启用平涂阴影**控制。
- **图层区「＋文本层 / ＋文本框」悬停版式菜单（2026-12-03）**：鼠标悬停这两个按钮 150ms，弹出含 **11 项**的版式菜单（6 个版式预设 + 5 种布局），点击任意一项即按该预设**新建**。移出后 200ms 才收起——这段延迟是给"从按钮移进菜单"留穿越时间，否则菜单会在鼠标到达前消失。
  - `＋文本层` → 新建一个**文本层**（内含 1 个按预设初始化的框）并进入编辑态；**任何图层状态下都一样**（用户裁决：总是新建层）；
  - `＋文本框` → 在当前文本层**新建一个框**（需先处于文本层，否则 toast 提示）；
  - 两者新建后都是"选中 1 个框 + `layerMode='text'` + 光标在框内"，观感一致。
  - 全应用只有一个 `#add-menu` 节点，两按钮共享（`js/add-menu.js`）。
- **布局下拉 11 项全部「套用到当前框」（2026-12-03 三期）**：`#sel-text-layout` 的 11 项**都只修改当前选中的文本框**，不再新建任何图层。
  - 6 个版式预设（值为裸 id）与 5 种布局（值为 `layout:<kind>`）走同一条 `applyPresetToBox` 路径。
  - **只搬 20 个框级字段**（内容/字体/字号/字重/填充/描边/轮廓/阴影/材质/布局等），**不碰** 12 个字段（`rect`/`rotation`/`scale` 等几何、`name`/`z`/`id` 等身份）——套版式不会让框飞走或改掉图层属性。
  - **不覆盖已有文字**：只有空框才写入预设的示例文案。
  - 白名单必须**显式列出**：`defaultBox` 里的 `name`/`z` 与图层级 `name`/`z` 同名但语义不同（框名/框序 vs 图层名/层序），按名字排除会误伤。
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

**测试随仓库分发**（139 个 `test-*.cjs`），全部是纯 Node 脚本、无浏览器依赖，跑法统一：

```bash
node --no-warnings test-ui-shell.cjs          # 界面静态契约
node --no-warnings test-project-frontend.cjs  # 快照 / 项目台账 / 离线降级
node --no-warnings test-snapshot-id-copy.cjs  # 快照 id 复制（vm 行为 + 静态契约）
node --no-warnings test-render-copy.cjs       # 渲染失败文案与 hint 表
node --no-warnings test-render-contract.cjs   # 渲染接口运行时契约（真起服务）
node scripts/check-repo-hygiene.mjs           # 仓库卫生：根目录白名单 / 产物与数据不入库 / 测试必须入库
```

退出码 0 = 通过。跑全部：`npm test`（等价于逐个跑 `test-*.cjs`）。
端到端冒烟与数据统计另有脚本：

```bash
node scripts/demo-smoke.mjs   # 建项目 → 存稿 → 应用 → 生成 → 历史 → 导出/导入（数据落 .tmp/）
node scripts/db-stats.mjs     # 各表行数、图片/缩略图/库体积与剩余磁盘
```

前端模块的纯函数回归（矩阵 / SVG 路径 / 轮廓 / EDT / SDF 打包 / 取景）也可在浏览器里打开
`test/text-parity.html` 手工运行。

特征色表由脚本从材质图片重新生成（改图后跑一次）：

```bash
node scripts/build-feature-colors.cjs           # 重新提取特征色（5 或 9 个）写入 js/text-materials.js
node scripts/build-feature-colors.cjs --check   # 仅校验现有表与图片是否一致
node scripts/p0-2-thin-stroke-gate.cjs          # 细笔画门限 P0 验证（半宽是否够撑起渐变）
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
| 相机取景模型（唯一真源） | `js/view-model.js`（纯函数：预览与导出共用同一套取景公式与抗锯齿换算） |
| 透明 PNG 导出 | `js/exporter.js`（离屏 PixiJS Renderer + 复用 Filter，重生成高分辨率 SDF） |
| 界面接线 / 主控 | `js/ui.js` / `js/main.js` |

## 导出：所见即所得

导出与画布**共用同一套相机与 uniform 装配**，不再各算一套：

- **相机唯一真源 = `js/view-model.js`**。预览 `renderer.fit()` 与导出 `exporter` 都调用 `fitDisplay/uniformFromGeometry/aaFromDensity`；
  导出在**正方形 `res×res` 视口**上重算（不复用画布容器的非正方形视口），因此主体比例、朝向、留白与画布一致。
- **单一装配点 = `main.exportJob()`**。点击导出的瞬间抓取相机、光向（与 tick 同一 provider）、时间、
  文本 Pass 参数（渐变 + 阴影）、图层显隐与调试视图；`exporter.js` 内不再自行推导这些量。
- **输出范围**（导出弹层「范围」）：
  - `透明裁切`（默认）：主体居中、四周裁紧。像素层**只平移不缩放**（旧版 `normalizeExport` 的裁边+缩放是「导出图变方块」的根因）。
  - `画布`：与画布视口 1:1 复刻（含当前缩放与画布空白）。
- **文本 Pass 用独立文本片元**（`index.html#text-fragment-shader`），与预览同构；曾错用图案片元导致导出文本被画成带浮雕的实心形状。
- **空文本框不参与取景**（`text-extent.boxHasContent`）：内容为空（含纯空白）的框不计入包围盒。
- 验收脚本：`node scripts/export-wysiwyg.mjs`（无头 Edge 实测 SSIM / IoU / ΔRGB / 宽高比 / 光向象限）。

## 性能与抗锯齿

### 帧调度（2026-12-07）

`main.sync()` 曾是唯一的高频写入口（69 处调用点），每次调用都**同步**执行缩略图离屏渲染、
文本强制重烘、图集重合成与图层列表重建；文本层与图案层共存时这几项同时被激活，
一次指针拖拽 60fps 就是每秒 60 次全链路 —— 这是"有文字就卡"的根因。

现在 `sync()` 只**标脏**，副作用由 `js/frame-scheduler.js` 在下一个 rAF 按固定顺序分级执行：

| 阶段 | 内容 | 可顺延 |
|---|---|---|
| `UNIFORM` | 各 Pass 标量/相机 uniform、图层显隐 | 否（否则画面与选框错位） |
| `OVERLAY` | 选框 / 图案框 / 旋转柄 | 否 |
| `PANEL` | 状态提示、图层列表 DOM（**只查缩略图缓存，miss 画占位**） | 否 |
| `THUMB` | 图层缩略图生成 | 是，且 `busy`（拖拽/滑块）期间整体跳过 |
| `REBAKE` | 文本框重烘 + 图集重合成（`js/rebake.js` 节流 33ms / 兜底 100ms / 粗档 512） | 是 |

- **阶段隔离**：任一阶段抛错被捕获并计入 `stageErrors`，其余阶段照常执行。
- **帧预算** 12ms：超预算时 `THUMB/REBAKE` 在执行**前**顺延到下一帧。
- **busy 看门狗** 2s：指针不释放也不会永久冻结缩略图。
- **页面隐藏**时暂停 `THUMB/REBAKE`，恢复可见后补算。
- 逃生口：`sync({ immediate: true })`（导出前、测试、排障）。
- **悬停轻量化**：hover 只写 `uHoverId` + 标 `OVERLAY`，并以 3px 位移阈值去抖，
  不再触发缩略图/重烘/列表重建。
- **缩略图加速**：优先从「帧末快照」（`renderer.lastFrameCanvas`，1 次/帧且降采样到 ≤1024 宽）
  裁切；`isolateLayer` 期间快照作废以保证语义。回滚开关 `NS.layerThumb.useSnapshot = false`。

### 观测与基准

```bash
# 右上角 HUD：帧 P50/P95、各阶段耗时、缩略图/提取/重烘/图集/列表重建计数
# 打开 http://127.0.0.1:8000/index.html?perf=1
node scripts/perf-baseline.mjs --scenario text-pattern --runs 3 --out .perf/base.json
node scripts/perf-baseline.mjs --compare .perf/base.json     # 与基线对照
# 行为契约（调度器合并/预算看门狗、拖拽期缩略图冻结、hover 不触发全链路 sync）由
# test-frame-scheduler.cjs / test-thumb-drag-freeze.cjs / test-hover-light.cjs 的磁盘副本手工运行，
# 这些测试已随 2026-12-08 收尾移出版本库。
```

> 基准脚本需要 Edge/Chrome。headless 在部分沙箱环境无法创建 mojo 通道（`访问拒绝 0x5`），
> 此时脚本打印 SKIP 并以 0 退出。

### 其他

- 预览默认 1024² SDF（可在 256–2048 调节）；导出前按所选分辨率（默认 2048²）重新生成，进度条显示。
  导出档 4096 的 SDF 以 2048 生成后上采样（纹理内存安全），输出尺寸仍为 4096²。
- 导出格式：PNG（透明）/ JPEG（白底）/ WebP（透明）；保存走 Picker → 下载 → 新标签/剪贴板/系统分享；`file://` 下弹保存面板。
- EDT 为 O(n) 精确算法，异步分块执行不冻结 UI（2048² 约 1–3 秒）。
  **让出策略按 25ms 时间片累积**（不是每 64 行 `setTimeout(0)`）：后者会被浏览器 4ms 下限与后台节流放大，
  1024² 曾因此耗时 22 秒，改为时间片后约 0.8 秒。
- SDF 以 16bit 双通道打包，线性滤波下无损；边缘 alpha = `smoothstep(-aaPx, aaPx, dist)`，aaPx 按屏幕像素折算（钳制 0.2–4 SDF px），缩放时轮廓始终锐利。
- PixiJS 强制 WebGL1（`PIXI.settings.PREFER_ENV = PIXI.ENV.WEBGL`），片元按 GLSL ES 1.00 书写（`gl_FragColor`/`texture2D`/`attribute`/`varying`）。

## 后端与数据目录（2026-12-08）

默认用 Node 直接跑：`node server/server.js`（`npm start` 等价，带 `--no-warnings` 屏蔽 `node:sqlite` 的实验性警告）。
需要 **Node ≥ 22.5**（内置 `node:sqlite`，无原生编译、无额外依赖）。

数据落在 `server/data/`（数据根 = `WB_DATA_DIR`，**已被 `.gitignore` 忽略，不进版本库**）：

| 路径 | 内容 | 生命周期 |
| --- | --- | --- |
| `server/data/badge.db` | SQLite 主库（WAL 模式，schema_version=3，13 表 + 2 视图） | 长期 |
| `server/data/images/` | 文生图/上传的原图（内容寻址，按 sha256 去重） | 长期，不自动淘汰 |
| `server/data/thumbs/` | 快照与素材缩略图（JPEG，最长边 256） | 随所属记录 |
| `server/data/backups/` | 迁移前 / 每日 03:00 / 清理前（`db-gc --apply`）的 `VACUUM INTO` 副本 | 最近 14 份 + 每月各 1 份（合计上限 24 份，超出删最旧） |
| `server/data/migrations.log` | 迁移执行记录（最近 200 行） | 滚动 |
| `server/data/runtime/quota.json` | 每日 AI 调用额度计数（原 `server/.quota.json`，启动时自动搬迁） | 每日滚动；可用 `AI_QUOTA_FILE` 覆盖 |
| `server/data/runtime/prefs.json` | 审美画像（原 `server/.prefs.json`，启动时自动搬迁；损坏则 `.bak` 备份后重置） | 长期；可用 `AI_PREFS_FILE` 覆盖 |
| `server/data/legacy-cache-archive/` | 2026-12-08 之前 AI 图片的旧缓存（原 `server/.cache/ai.old`），**只读兼容层**：旧 `img_*` 链接仍可读 | 只读、体积冻结（已删除 24h TTL 淘汰），确认无用后可手工删除 |

> 存储约定（2026-12-08 收尾）：任何运行时写入都只在数据根之下，`server/` 其余部分只放代码与 `.env`；
> `node scripts/check-repo-hygiene.mjs` 会检查数据目录 / 测试文件 / 产物目录是否被误提交进版本库。

**环境变量**（写进 `server/.env` 或进程环境）：

| 变量 | 默认 | 作用 |
| --- | --- | --- |
| `PORT` / `HOST` | `8080` / `127.0.0.1` | 监听地址 |
| `WB_DB_FILE` | `server/data/badge.db` | 主库路径；换位置时备份目录跟随库文件所在目录 |
| `WB_DATA_DIR` | `server/data` | 数据根目录：主库、图片、缩略图、备份、`runtime/`（额度与画像）、`legacy-cache-archive/` 全部在它之下；换盘只需改这一个变量 |
| `AI_QUOTA_FILE` | `<WB_DATA_DIR>/runtime/quota.json` | 额度计数文件覆盖（相对路径相对仓库根） |
| `AI_PREFS_FILE` | `<WB_DATA_DIR>/runtime/prefs.json` | 审美画像文件覆盖 |
| `AI_CACHE_DIR` | `<WB_DATA_DIR>/legacy-cache-archive` | 旧缓存只读兼容层的目录覆盖（仅排障用） |
| `WB_DB_SELFCHECK` | 不设（= 不跑） | 设为 `1` 时在 `open()` 里跑 `PRAGMA integrity_check`（冷启动会变慢，排障时才开）；写入时的机会式自检最多 10 分钟一次，失败后可由后续成功自检解除只读（不必重启） |
| `WB_DB_SELFCHECK_INTERVAL_MS` | 不设（= 600000） | 机会式自检的最小间隔（**仅供测试**：`0` = 每次写都查） |
| `WB_DB_FORCE_READONLY` | 不设 | 设为 `1` 强制只读模式（**仅供测试/演练**，正常不设） |
| `AI_PROVIDER` / `OPENAI_*` / `DOUBAO_*` / `AI_DAILY_LIMIT` | 见 `server/.env.example` | 文生图 provider 与每日额度 |

**数据库接口**（全部同源，成功信封 `{code:0,msg:'success',data:T}`，失败 `{code,msg,detail?}`）：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/db/health` | 永远 200；`{ok,version,readonly,latencyMs}`，数据库不可用时 `code=10003` |
| GET | `/api/projects` | 项目列表（`status` / `limit≤100` / `offset`） |
| POST | `/api/projects` | 新建项目（默认名「未命名项目 N」） |
| GET | `/api/projects/:id` | 项目详情（`?include=current` 带当前快照与 doc），会推进 `last_opened_at` |
| PATCH | `/api/projects/:id` | 改名 / 归档 / 切当前快照；带 `expectedRev` 做乐观锁 |
| POST | `/api/snapshots` | 新建快照（`doc` + `patterns[].svgText`，服务端复算 sha256 校验） |
| POST | `/api/snapshots/autosave` | 自动存稿（同 `doc_hash` 去重，保留最近 30 条） |
| POST | `/api/snapshots/bulk-import` | 批量导入旧快照（按 `legacySnapshotId` 幂等） |
| GET | `/api/snapshots` | 快照列表（`projectId` / `kind` / `q` / 分页） |
| GET | `/api/snapshots/:id` | 快照详情（`?include=doc` 带 doc 与图案原文） |
| PATCH | `/api/snapshots/:id` | 改名 / 备注 / 标签 / 置顶 |
| DELETE | `/api/snapshots/:id` | 删除快照（级联删关联行，图案原文按引用保留） |
| GET | `/api/assets/:id` | 读原图（`?download=1` 触发下载；文件缺失返回 410） |
| GET | `/api/assets/thumb/:name` | 读缩略图 |
| POST | `/api/assets` | 上传素材（base64 JSON，≤ 28MB；按 sha256 去重） |
| PATCH | `/api/assets/:id` | 隐藏 / 补传缩略图 |

已有接口保持不变：`/api/ai/text2image`、`/api/ai/prefer`、`/api/ai/prefs*`、`/api/ai/vectorize*`、
`/api/ai/results`、`/api/ai/image/:id`、`/api/ai/status`（`status.version` 现为 4，新增 `db` 段）。

**备份与维护**：

```bash
node scripts/db-backup.mjs                 # 立即备份一份（VACUUM INTO，可放心在运行中执行）
node scripts/db-restore.mjs <备份文件>       # 校验 integrity_check 后恢复（会先备份当前库）
node scripts/db-stats.mjs                  # 打印各表行数、图片/缩略图/库体积与剩余磁盘
node scripts/db-gc.mjs --older-than 90 --dry-run   # 清理候选（默认干跑，不动库）
node scripts/db-gc.mjs --older-than 90 --apply     # 真删：先 VACUUM INTO 备份，再删隐藏记录
```

> `VACUUM INTO` 生成的是干净完整副本；**不要**直接 `copy` 正在运行的 `.db` 文件——
> WAL 模式下裸复制得到的副本可能读不到任何表（实测只剩 4096 字节的库头）。

**用户可见行为（2026-12-08）**：

- **顶栏项目切换**：顶部「项目」下拉列出全部活跃项目（归档项目收在「（已归档）」分组）。切换前会先把当前项目自动存稿，切过去后画布回到该项目的当前快照；「+ 新建」建新项目；地址栏 `?project=<项目 id>` 可直接打开某个项目，下次打开默认回到最近打开的项目。
- **自动存稿**：每次可撤销的改动提交后，3 秒内没有新改动就自动存一条 `kind='autosave'` 快照；关闭/刷新页面前再尽力补发一次（`sendBeacon`，超过 ~64KB 退回 `keepalive` fetch）。服务端按「项目 + doc 哈希」去重，每个项目只保留最近 30 条；快照面板里「自动存稿」默认折叠，与手动快照分开展示。
- **快照包导入 / 导出**：单条快照可导出为 `badge.snapshot.pkg` v2（含完整 doc 与图案 SVG 原文；`?embed=1` 时把 `doc.assets` 引用的原图一并内嵌），顶栏「导出快照包」导出当前项目全部快照（`badge.snapshotlib` v2）。「导入快照」/「导入快照库」接受单包或整个库，导入生成新快照 id、图案原文原样保留，单包上限 50MB。
- **生成历史面板**：AI 面板底部「生成历史」按批次列出全部历史记录（项目 / 日期 / 关键词筛选、「显示已隐藏」、每次 120 张、「加载更早的 120 张」）。每张卡的「提示词」弹窗分三块：用户原文、实际发送的完整七段提示词、组装输入（变体侧重 / 偏好档位 / 细节档 / 提示词版本 / 命中重复词）。原图与提示词永久保存在 `server/data/images/` 与 `generations` 表，不再有 24 小时过期或 200 张上限；「删除」只做隔离（`hidden=1`），勾选「显示已隐藏」可恢复。
- **离线降级**：后端不可用时页面照常启动，顶栏角标显示「离线·本地暂存」；快照与生成历史以只读缓存照常浏览，写操作改为本地暂存并在恢复后自动补传（成功 toast「已同步 N 条」）。数据目录不可用且没有缓存时面板显示「服务端不可用 · 只读缓存」，不会白屏。
- **本机留存范围**：`localStorage` 只保留工作台 id、最近项目/快照引用与待同步队列；项目、快照正文、生成记录与图片都在 `server/data/`，换浏览器或清缓存不会丢。

> **清理已隐藏的生成记录**：已隐藏记录不会被自动删除。需要回收磁盘时用 `scripts/db-gc.mjs`：
>
> - 只处理 `generations.hidden=1` 且 `created_at` 早于 N 天的记录；**未隐藏记录永不删除**。
> - 默认 `--dry-run`（只看候选、不动库）；必须显式 `--apply` 才真删，删前先做一次 `VACUUM INTO` 备份（`badge-gc-pre-*.db`），备份失败即中止。
> - 被删记录独占的素材（之后没有任何生成记录、快照 doc 或 patterns 再引用）连同原图/缩略图文件一起删除；仍被别处引用的素材保留。

**端到端冒烟**（无需浏览器）：`node --no-warnings scripts/demo-smoke.mjs` —— 起真实后端（mock 文生图）跑「建项目 → 存快照 → 改动 → 应用 → doc 相等 → 生成 1 张 → 历史可见 → 导出包 → 导入回来」，数据落在 `.tmp/`，不碰 `server/data`。

### 渲染服务排障（2026-12-11）

> **先记住一条**：渲染端是**无头 Edge（SwiftShader 软件渲染）**，与浏览器 WebGL 无关。你在浏览器里看得见画面，不代表服务端渲染得出来——这两条链路互不影响。

`POST /api/render/badge` 失败时，响应体会带 `detail.stage`（坏在哪一环）与 `detail.hint`（该查什么），按下面 4 步走：

1. **`GET /api/render/health`** 看 `edge` 字段：`edge=false` → 本机没装 Microsoft Edge，或被安全软件拦住了 `msedge.exe`。同一接口还能看 `renderToken`（`open` = 未配 token 的开放模式）与 `lastErrorCode` / `lastErrorAt`（最近一次失败）。
2. **看生成器进程 `stderr`**：每次渲染失败会打**一行**结构化 JSON，含 `traceId` / `stage` / `errorCode` / `hint` / `message`。`stage=spawn` 查进程权限，`stage=boot` 查生成器进程对工作区目录的读权限，`stage=applySnapshot` 查快照 id 是否存在于当前工作区（`GET /api/snapshots` 能查到才算）。
3. **`stage=boot` 或 `export` 反复出现**：确认生成器进程（尤其是以服务身份运行时）能读本目录；必要时把请求的 `size` 降到 1024 再试。
4. **调用方收到 401**：`BADGE_RENDER_TOKEN` 两侧不一致——生成器侧 `server/.env` 与调用方携带的 `Authorization: Bearer …` 必须是同一个非空值；生成器侧留空表示不校验。

前端提示「复制失败」或渲染返回「非法快照 id」时，与上面的环境问题**无关**，先去工作台快照卡上点「复制」拿到正确的 `snp_xxx` 再试。


## 模块帮助（「!」）

每个参数模块右上角的「!」给出四段说明：**作用 / 参数 / 交互 / 误用**。

- 内容唯一真源是 `js/help-content.js`（13 模块 × 4 段 + 控件映射），`js/help.js` 只负责渲染与交互。
- 交互：悬停 250ms 或点击打开；再次点击关闭；指针移入弹层保持展开；`Esc` 关闭并还焦点；
  触摸设备只用点击；长文案自动改为居中抽屉并内部滚动。
- 一致性契约（按钮集合 = 模块集合、`title` 与 `<summary>` 一致、四段长度、控件映射覆盖率 ≥ 90%、
  `controls` 里的 id 必须存在）由 `test-help-coverage.cjs` 的磁盘副本守护（该测试已移出版本库）。

**改面板后请同步更新帮助**：新增控件的 id 要加进对应模块的 `controls`，否则覆盖率检查会掉下来。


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
node scripts/check-repo-hygiene.mjs   # 仓库卫生 + 前端脚本引用完整性（C-5：index.html 引用与磁盘一一对应）
```

> 启动链路的静态契约（模块自检 / 错误分类 / `onerror`）与「vm + DOM 桩真执行全部脚本」由
> `test-boot-diagnostics.cjs` / `test-boot-smoke.cjs` 的磁盘副本手工运行，这两个测试已移出版本库。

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

