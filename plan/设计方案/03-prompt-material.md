# 03 提示词与材质规格（v1.0）

> 版本：v1.0（2026-11-13）｜角色：提示词与材质工程师｜只写设计，不改应用代码。
> 上游：D:/徽章生成器-伪3D/优化加工方案与提示词工程-v1.md 第 15.4.2、15.4.4、15.4.5、15.4.7、15.5 节。
> 适用：P0（中文提示词/控件审计）→ P1（材质槽/区域作用域）→ P2（IBL/材质球）。

---

## 0. 一页结论

### 0.1 交付清单

| 节 | 交付物 | 直接可做什么 | 验收锚点 |
| --- | --- | --- | --- |
| 1 | 中文提示词 v2 主模板 + 6 个场景模板 | 替换 js/prompt.js 的英文 compile() | 8 槽位齐全，6 场景可直接复制 |
| 2 | 6 类外部工具粘贴指南 | 面板内「怎么用」三步卡 | 新用户 3 分钟走通复制→生成 |
| 3 | 六步闭环 + 失败回退 + 局部修复提示词库 | 失败时有下一条可执行提示词 | 失败可归因、可回退，不白屏 |
| 4 | 10 道质量门 + 12 条评估用例 | QA 按用例跑导入/分区/保色 | 导入成功率 ≥80%，修复 ≤5 分钟/枚 |
| 5 | 材质 4 轴 + 22 preset 映射 + 8 槽 + 材质球 + IBL | 做「金环 + 银面 + 红珐琅」 | 3 种材质同章；换外环不影响珐琅 |
| 6 | 纹样 6 族 + 作用域 + 默认值 + 性能预算 | 替换 uTexType，新增 6 族 | 每族与「无」差异 ≥5% 像素 |
| 7 | 控件台账 + 像素差阈值 + 删除/改造清单 | P0 第一周直接执行 | 无「拖动无变化」控件；死代码清零 |
| 8 | 接口、分期、风险、TODO | 合作伙伴排期与联调 | DoD 可逐条核对 |

### 0.2 五条硬结论

1. 提示词只生产「平面分区稿」，不生产 3D 徽章；金属、倒角、浮雕、光照由工作台负责。
2. 中文优先，英文兼容：豆包/即梦/通义/文心对中文结构化提示更敏感；英文只给 Midjourney/SD。
3. 材质不是 22 选 1，而是「基底 × 表面处理 × 涂层 × 颜色」；22 个 preset 全部降级为配方，不删除能力。
4. 纹样必须分层：表面处理（微观）/装饰纹样（中观）/底纹填充（宏观）分开；当前一个 uTexType 同时承担三件事，是「纹路少、切换无变化」的根因。
5. 控件存在性由像素差证明：512² 下最小/默认/最大三态差异 <1% 即无效；1%–3% 合并；≥3% 才保留。

### 0.3 现有代码事实

| 事实 | 位置 | 对本册的影响 |
| --- | --- | --- |
| 提示词模板全英文，只有一行 workflow 注释 | js/prompt.js:54-74 | 第 1 节整段替换；保留 6 项检查并扩展 |
| 5 个英文预设，无完整「技术认证/国潮」场景 | js/prompt.js:23-29 | 第 1.4 节扩为 6 个中文场景 |
| 22 个 preset，字段 ambient/diffuse/specular/shininess/metallic/roughness/ior/hologram | js/materials.js:30-100 | 第 5.3 节逐项映射，不丢数值 |
| 下拉顺序：经典→扩展金属→珐琅→特殊 | js/materials.js:103-109 | 新 UI 保留常用/收藏/最近，不用长列表 |
| 纹路只有 4 项：无/同心/竖向/斜向 | js/ui.js:28-33 | 第 6 节扩为 6 族，并拆作用域 |
| 类型 2/3 共用 else 分支，仅旋转矩阵不同 | index.html:176-200 | 第 6 节给两族不同核，不是改默认角度糊弄 |
| 类型 2 的角度滑杆被隐藏，但 shader 仍用默认 30° | js/ui.js:35-42、144-149 | 第 7 节列为改造：方向类全部显示角度 |
| blur 只对 2/3 生效，falloff 只对 1 生效 | index.html:176-200 | 合并为 softness / edgeFade，进台账 |
| reliefHeight 由 m（轮廓距离）驱动，实心盘内部 m 大→浮雕≈0 | index.html:154-171 | 第 7 节列为重定义；本册材质规格不依赖旧浮雕 |
| baseHeight 在底座开启时不被 heightAt 使用 | index.html:156-166 | 台账列为底座开启时禁用/改名 |
| 3D 环境只有 studio/soft/contrast，PMREM 来自程序化场景 | js/viewer3d.js:96-126、17 | 第 5.6 节给 IBL 组合，不新增依赖 |
| 22 preset 同时用于图案、底座边框、3D 侧面 | js/ui.js:332-429、581-606 | 第 5.4 节统一为材质槽，避免三套语义 |

### 0.4 术语

| 术语 | 定义 |
| --- | --- |
| Preset（配方） | 22 个旧材质的兼容名；一键套到当前槽，不是唯一选择方式。 |
| MaterialSlot（材质槽） | 8 个部件槽：frame/step/plate/enamel/relief/wire/text/backplate；区域通过 materialSlot 引用。 |
| Finish（表面处理） | 微观凹凸：抛光/拉丝/喷砂/锤纹/做旧/镜面；不改图形语义。 |
| Motif（装饰纹样） | 中观线稿：云/水/回纹/麦穗/星芒/齿轮/电路；属于内容，P1 后再接。 |
| Fill（底纹填充） | 宏观重复图案：波点/棋盘/鳞片；作用在区域内部。 |
| Scope（作用域） | surface（整章）/ region（选中区域）/ substrate（仅底纹/基底）。 |
| IBL | 基于图像的环境光；本仓库用 PMREM 程序化环境，不加载 HDR 文件。 |

---

## 1. 中文提示词 v2

### 1.1 目标与非目标

目标：默认中文；一次生成「分区平涂稿」或「线稿稿」；8 槽位可校验；复制按钮旁直接告诉用户贴到哪、选什么参数、导出什么格式。

非目标：不在提示词里要求金属/倒角/浮雕/投影/3D；不让图像模型生成文字/数字/签名/水印；不承诺一次生成就能直接导入。

### 1.2 PromptSpec 数据契约

~~~json
{
  "version": 2,
  "language": "zh",
  "mode": "flat",
  "scenario": "reading",
  "subject": "一本打开的书，书页呈扇形展开，书脊一条丝带，外围一圈麦穗；中心留出数字位",
  "style": "现代奖章插画，扁平矢量，硬边色块，轻微对称，不要写实",
  "composition": "1:1 正方形；圆形构图；主体居中占 70%；四周 10% 安全边距；单一焦点",
  "line": "所有形状闭合；线宽 8px@1024；曲线平滑；不要描边、排线、断线",
  "palette": {"primary":"#C0392B","secondary":"#D4AF37","accent":"#F2E8D5","plate":"#17223D","maxColors":5},
  "output": "1024x1024 PNG；纯白背景；正面平视；主体完整；无边框/投影/发光/水印",
  "negative": ["照片","3D 渲染","金属高光","镜面反射","投影","发光","渐变","背景场景","透视","倾斜","裁切","发丝线","开放路径","草图","噪点","水印","文字","logo"],
  "workflow": "生成平面稿 → 选最平的一张 → 矢量化 → 导入工作台 → 区域检查 → 上材质/高度"
}
~~~

字段约束：

| 字段 | 必填 | 约束 | 失败提示 |
| --- | --- | --- | --- |
| language | 是 | zh/en | 默认 zh |
| mode | 是 | flat/line | flat 为分区平涂；line 为线稿 |
| subject | 是 | ≥10 个汉字；≥2 个结构名词 | 主体太短，补到 10 字并写出 2 个结构 |
| style | 是 | 只描述平面风格；禁止 3D/金属/写实 | 风格里不要写 3D/金属高光 |
| composition | 是 | 1:1、10% 边距、单一焦点、主体 65%–75% | 补 1:1 与安全边距 |
| line | 是 | 闭合、等宽、6–10px@1024、无断线 | 必须声明闭合与等宽 |
| palette | 是 | ≤6 色；主色对 plate 对比 ≥3:1 | 色数超 6 或对比不足 |
| output | 是 | 1024×1024、纯白底、正面、完整 | 缺尺寸/白底/不裁切 |
| negative | 是 | ≥8 类 | 负向词不足 8 类 |
| workflow | 是 | 生成→矢量化→导入→编辑 | 工作流缺矢量化 |

### 1.3 主模板（分区平涂稿）

~~~text
设计一枚徽章的平面画稿，只输出平面矢量风格，不要 3D、不要金属反光、不要投影。

【主体 Subject】<一句话主体，≥10 字，例：一本打开的书，书页与丝带，外围麦穗环；中心留出数字位>
【风格 Style】<平面风格，例：现代奖章插画，硬边色块，轻微对称，扁平矢量，不要写实>
【构图 Composition】1:1 正方形画布；圆形或六边形构图；主体居中，占画面 65%–75%；
  四周留 10% 安全边距；只允许一个视觉焦点，不要背景场景，不要透视。
【线条 Line】所有形状必须闭合；线宽统一 6–10px（按 1024px 画布）；曲线平滑；
  不要描边、不要排线、不要断线、不要手绘草图感。
【配色 Color】主色 <#RRGGBB>，辅色 <#RRGGBB>，点缀色 <#RRGGBB>；平涂；
  最多 6 种颜色；与底板色 <#RRGGBB> 的对比度不低于 3:1；不要渐变、不要高光。
【结构】外轮廓闭合；内部用 4–6 个闭合色块分区；分区之间留 6–10px 均匀间隙
  （后续由工作台填入金色线条）；不要阴影、不要纹理、不要金属质感。
【输出 Output】1024x1024 PNG；纯白背景；正面平视；主体完整不裁切；
  无边框、无投影、无金属反光、无发光、无水印、无签名。
【负向 Negative】照片、3D 渲染、金属高光、镜面反射、投影、发光、渐变网格、
  背景场景、透视、倾斜、裁切、发丝线、开放路径、草图、噪点、水印、文字、logo、多余装饰。
【工作流 Workflow】只生成平面稿；下载 1024 PNG；用 Illustrator/Inkscape/vtracer
  矢量化并导出 SVG；拖回徽章工作台；提取颜色与区域；再上材质、浮雕、光照。
~~~

线稿稿：把【结构】【配色】替换为「只画闭合外轮廓与主要分区线；所有线条等宽；不填色；白底」，其余不变。

### 1.4 六个场景模板（完整中文示例）

#### S1 阅读成就（书本 + 麦穗 + 数字位）

~~~text
设计一枚「阅读成就」徽章的平面画稿，只要平面矢量风格，不要 3D 和金属反光。

【主体 Subject】一本打开的书，书页呈扇形展开，书脊垂一条丝带，外围一圈麦穗；中心上方留出数字位。
【风格 Style】现代奖章插画，硬边色块，轻微对称，扁平矢量，像丝网印刷，不要写实。
【构图 Composition】1:1 正方形；圆形构图；主体居中占 70%；四周 10% 安全边距；单一焦点。
【线条 Line】所有形状闭合；线宽 8px（1024 画布）；曲线平滑；不要描边、排线、断线。
【配色 Color】主色 #C0392B（朱红），辅色 #D4AF37（哑金），点缀 #F2E8D5（米白），
  底板 #17223D；平涂；最多 5 色；主色对底板对比 ≥4:1；不要渐变、高光。
【结构】外圆环、书页、封面、丝带、麦穗各自闭合；色块之间留 8px 均匀间隙；
  不要阴影、纹理、金属质感；中心数字位留空，不要生成数字。
【输出 Output】1024x1024 PNG；纯白背景；正面平视；主体完整；无边框、投影、发光、水印、签名。
【负向 Negative】照片、3D、金属高光、镜面反射、投影、发光、渐变、背景场景、透视、裁切、
  发丝线、开放路径、草图、噪点、水印、文字、数字、logo。
【工作流 Workflow】平面稿 → 选最平的一张 → 矢量化 SVG → 导入工作台 → 区域检查 →
  书页/封面/麦穗分别上材质 → text 区域加数字与弧字 → 导出。
~~~

#### S2 里程碑（月桂 + 放射线 + 数字位）

~~~text
设计一枚「里程碑」纪念徽章的平面画稿，只输出平面矢量风格，不要 3D 和金属反光。

【主体 Subject】一个居中留空的圆形奖章构图，左右两束月桂，外圈放射短线，底部一条飘带；中心留数字位。
【风格 Style】古典纪念章插画，硬边平涂，左右严格对称，扁平矢量，不要写实。
【构图 Composition】1:1 正方形；圆形构图；主体占 72%；四周 10% 安全边距；单一焦点。
【线条 Line】全部闭合；线宽 8px@1024；放射线等长等距；曲线平滑；不断线。
【配色 Color】主色 #1F3A5F（深海军蓝），辅色 #D4AF37（金），点缀 #F4EFE2（象牙白），
  底板 #101827；平涂；最多 4 色；金对深蓝对比 ≥4.5:1；不要渐变。
【结构】外环、内盘、月桂、飘带、放射线各自闭合；色块间隙 8px；中心数字位留空；
  不要阴影、纹理、金属质感、文字。
【输出 Output】1024x1024 PNG；纯白背景；正面平视；主体完整；无边框、投影、发光、水印。
【负向 Negative】照片、3D、金属高光、投影、发光、渐变、背景、透视、裁切、发丝线、
  开放路径、草图、噪点、水印、文字、数字、logo。
【工作流 Workflow】平面稿 → 矢量化 → 导入 → 环/盘/月桂分槽上材质 → text 区域放大数字 →
  3D 查看厚度 → 导出 2048 PNG。
~~~

#### S3 学生认证（学士帽 + 书 + 月桂）

~~~text
设计一枚「学生认证」徽章的平面画稿，只要平面矢量风格，不要 3D 和金属反光。

【主体 Subject】一顶学士帽压在打开的书上，左右月桂枝，底部一条细缎带，整体盾形或圆形构图。
【风格 Style】学院徽章插画，扁平矢量，硬边色块，稳重对称，不要写实、不要卡通。
【构图 Composition】1:1 正方形；盾形或圆形；主体占 70%；四周 10% 安全边距；单一焦点。
【线条 Line】所有形状闭合；线宽 8px@1024；曲线平滑；不要描边、排线、断线。
【配色 Color】主色 #1F6FB2（学院蓝），辅色 #D4AF37（金），点缀 #F5F1E6（米白），
  底板 #17223D；平涂；最多 5 色；蓝对金可区分；对比 ≥3:1；不要渐变。
【结构】外盾/外圆、内盘、帽、书、月桂、缎带各自闭合；色块间隙 8px；
  不要阴影、纹理、金属质感；不要生成文字与校名。
【输出 Output】1024x1024 PNG；纯白背景；正面平视；主体完整；无边框、投影、发光、水印。
【负向 Negative】照片、3D、金属高光、投影、发光、渐变、背景、透视、裁切、发丝线、
  开放路径、草图、噪点、水印、文字、字母、logo、校徽。
【工作流 Workflow】平面稿 → 矢量化 → 导入 → 盾/盘/帽/书分区域 → 金环 + 蓝珐琅 +
  米白书页 → 需要校名时用 text 区域，不让模型生成。
~~~

#### S4 技术认证（齿轮 + 电路 + 六边形）

~~~text
设计一枚「技术认证」徽章的平面画稿，只输出平面矢量风格，不要 3D 和金属反光。

【主体 Subject】一个居中的齿轮，齿轮内部融合三条电路走线与两个节点，外围六边形轮廓，四角小铆钉。
【风格 Style】科技徽章插画，几何硬边，扁平矢量，克制的高对比，不要写实、不要发光。
【构图 Composition】1:1 正方形；六边形构图；主体占 72%；四周 10% 安全边距；单一焦点。
【线条 Line】所有形状闭合；线宽 6–8px@1024；电路转角 90°；齿轮齿等距；不要断线。
【配色 Color】主色 #2A6F97（科技蓝），辅色 #4FC3F7（青），点缀 #E8E2D0（米白），
  底板 #101820；平涂；最多 5 色；青对深底对比 ≥4:1；不要渐变、发光。
【结构】六边形外框、内盘、齿轮、电路、节点、铆钉各自闭合；色块间隙 6px；
  不要阴影、纹理、金属质感；不要生成文字与型号。
【输出 Output】1024x1024 PNG；纯白背景；正面平视；主体完整；无边框、投影、发光、水印。
【负向 Negative】照片、3D、金属高光、投影、发光、渐变、背景、透视、裁切、发丝线、
  开放路径、草图、噪点、水印、文字、数字、logo、电路板照片。
【工作流 Workflow】平面稿 → 矢量化 → 导入 → 六边外框/齿轮/电路分区域 →
  外框枪灰金属、齿轮青、电路米白 → 3D 查看侧壁 → 导出。
~~~

#### S5 自然（山脊 + 圆日 + 云 + 水波）

~~~text
设计一枚「自然」主题徽章的平面画稿，只要平面矢量风格，不要 3D 和金属反光。

【主体 Subject】层叠山脊，山顶一座小亭，背后一轮圆日，两侧卷云，底部三层水波，整体圆形构图。
【风格 Style】东方自然插画，扁平矢量，硬边色块，留白克制，不要写实、不要水墨晕染。
【构图 Composition】1:1 正方形；圆形构图；山脊居中偏下，圆日偏上；四周 10% 安全边距；单一焦点。
【线条 Line】所有形状闭合；线宽 8px@1024；云与水波曲线平滑；山脊折线干净；不要断线。
【配色 Color】主色 #2E8B8B（青绿），辅色 #E8622C（朱红），点缀 #E8D9A8（米金），
  底板 #17223D；平涂；最多 5 色；青绿对深底对比 ≥3:1；不要渐变。
【结构】外圆、内圆、山脊、亭、日、云、水波各自闭合；色块间隙 8px；
  不要阴影、纹理、金属质感；不要生成文字与印章字。
【输出 Output】1024x1024 PNG；纯白背景；正面平视；主体完整；无边框、投影、发光、水印。
【负向 Negative】照片、3D、金属高光、投影、发光、渐变、背景场景、透视、裁切、发丝线、
  开放路径、水墨、草图、噪点、水印、文字、印章、logo。
【工作流 Workflow】平面稿 → 矢量化 → 导入 → 山/日/云/水波分区域 →
  青绿珐琅 + 朱红圆日 + 米金线 → 浮雕 0.04 → 导出。
~~~

#### S6 国潮（回纹 + 云纹 + 水纹 + 圆窗）

~~~text
设计一枚「国潮」徽章的平面画稿，只输出平面矢量风格，不要 3D 和金属反光。

【主体 Subject】圆形开窗构图，窗内山脊与卷云，窗外一圈回纹边框，底部对称水纹，四角小如意云头。
【风格 Style】中国传统文化纹样，扁平矢量，严格对称，硬边色块，现代国潮，不要写实、不要繁复。
【构图 Composition】1:1 正方形；圆形开窗；主体占 70%；四周 10% 安全边距；单一焦点。
【线条 Line】所有形状闭合；线宽 8px@1024；回纹等距；云纹曲线平滑；不要断线、不要手绘。
【配色 Color】主色 #B23A2E（朱砂），辅色 #1F6F6B（青绿），点缀 #D9B45B（金），
  底板 #17223D；平涂；最多 5 色；朱砂对青绿可区分；对比 ≥3:1；不要渐变。
【结构】外圆、回纹环、内窗、山脊、云、水纹、如意头各自闭合；色块间隙 8px；
  不要阴影、纹理、金属质感；不要生成文字、印章字、书法。
【输出 Output】1024x1024 PNG；纯白背景；正面平视；主体完整；无边框、投影、发光、水印。
【负向 Negative】照片、3D、金属高光、投影、发光、渐变、背景、透视、裁切、发丝线、
  开放路径、水墨、草图、噪点、水印、文字、书法、印章、logo。
【工作流 Workflow】平面稿 → 矢量化 → 导入 → 回纹/云/山/水分区域 →
  朱砂珐琅 + 青绿 + 金线 → 外环金、内窗微拱 → 导出。
~~~

### 1.5 模板变量与默认值

| 变量 | 默认 | 可选 | 说明 |
| --- | --- | --- | --- |
| 画布 | 1024×1024 | 1024/2048 | 生成端固定 1024；工作台导出再升 2048/4096 |
| 安全边距 | 10% | 8%–12% | 小于 8% 易被底座裁切 |
| 主体占比 | 70% | 65%–75% | 大于 75% 容易贴边 |
| 分区数 | 4–6 | 3–8 | 少于 3 做不出层次，多于 8 易碎 |
| 分区间隙 | 8px | 6–10px | 后续金线 4–8px，间隙要略宽 |
| 线宽 | 8px | 6–10px | 小于 6px 矢量化易断 |
| 色数 | 5 | ≤6 | 超过 6 区域图量化会丢品牌色 |
| 底板色 | #17223D | 任意深色 | 用于对比度校验，不写进生成图 |
| 对比度 | ≥3:1 | ≥4.5:1 更稳 | 主色对底板；文字另算 |

### 1.6 线稿稿与英文兼容

线稿稿替换段：

~~~text
【结构】只画闭合外轮廓与主要分区线；不填色；所有线条等宽；白底。
【配色 Color】不使用颜色；只输出黑色线稿；不要灰阶、不要阴影。
~~~

英文模板（仅 Midjourney/SD）：

~~~text
Design a flat vector badge artwork. No 3D, no metallic highlights, no shadows.
[Subject] <one sentence, at least 10 words, 2 structural nouns>
[Style] modern emblem illustration, hard-edged flat color, slight symmetry, vector, not realistic.
[Composition] 1:1 square; circular or hexagonal composition; subject centered at 70%;
  10% safe margin; one focal point; no background scene; no perspective.
[Line] all shapes closed; uniform stroke 6-10 px at 1024; smooth curves; no hatching, no broken lines.
[Color] primary <#RRGGBB>, secondary <#RRGGBB>, accent <#RRGGBB>; flat fills; max 6 colors;
  contrast against plate <#RRGGBB> at least 3:1; no gradients, no highlights.
[Output] 1024x1024 PNG; plain white background; front view; subject uncropped; no frame, shadow,
  glow, watermark, text or logo.
[Negative] photorealistic, 3D render, metallic reflection, specular highlight, drop shadow, glow,
  gradient mesh, background scenery, perspective, tilted angle, cropped subject, hairline strokes,
  open paths, sketch, noise, watermark, signature, logo, extra text.
[Workflow] generate flat artwork -> trace/export SVG -> import into Badge Workbench for SDF relief,
  metal frame, lighting and 3D rotation. Do not ask the image model for the 3D badge itself.
~~~

中英切换只换模板，不换槽位结构；PromptSpec.language 决定 compile 用哪套。英文版不参与中文「≥10 汉字」门，改用「≥10 words + 2 structural nouns」。

### 1.7 提示词生成器 UI 规格

| 控件 | 行为 | 默认 | 校验 |
| --- | --- | --- | --- |
| 场景模板 | 6 个场景 + 自定义 | reading | 切换时填充 subject/style/colors，不覆盖用户已改的 subject |
| 语言 | 中文 / English 分段 | 中文 | 英文只改模板，不改数据 |
| 模式 | 分区平涂 / 线稿 | 分区平涂 | 线稿替换输出段 |
| 主体 | 多行输入，计数 | 空 | ≥10 汉字；显示还差 N 字 |
| 风格 | 下拉 6 种 + 自定义 | 现代奖章 | 含 3D/金属/写实关键词时警告 |
| 主色/辅色/点缀/底板 | 取色器 + hex | 场景默认 | 色数 ≤6；对比 <3:1 标红 |
| 生成 | 生成提示词 | — | 8 项检查全绿才高亮复制 |
| 复制 | 复制全文 | — | 失败回退 textarea + execCommand |
| 使用说明 | 展开三步卡 + 6 入口表 | 收起 | 不跳外部文档 |
| 检查清单 | 旧 6 项 + 分区/背景/水印/工作流 | 实时 | 每项给修复建议 |

### 1.8 提示词质量门（生成前）

| 门 | 判据 | 不通过的动作 |
| --- | --- | --- |
| P-G1 | 主体 ≥10 汉字 + 2 结构名词 | 阻止复制，聚焦主体输入 |
| P-G2 | 1:1、10% 边距、单一焦点 | 自动补默认句 |
| P-G3 | 分区平涂、闭合、6–10px 间隙 | 自动补结构段 |
| P-G4 | 色数 ≤6、对比 ≥3:1 | 标红并提供最近可读色 |
| P-G5 | 无文字/水印/签名 | 自动加入负向词 |
| P-G6 | 无 3D/金属/投影/渐变 | 自动加入负向词 |
| P-G7 | 负向 ≥8 类 | 自动补齐到 12 类 |
| P-G8 | 工作流含矢量化 + 导入 | 自动补 Workflow 段 |

---

## 2. 外部工具粘贴指南

### 2.1 六个入口总表

| 工具 | 入口与粘贴位置 | 推荐参数 | 导出格式 | 回导注意 |
| --- | --- | --- | --- | --- |
| ChatGPT | chatgpt.com → 对话框主输入框；无独立负向框 | 图像模型（GPT-4o/DALL·E）；1:1；要求 flat vector, plain white background | PNG 1024 | 常自动加阴影/文字；负向写进主提示；回导前检查白底 |
| 豆包 | doubao.com → 图像生成 → 提示词框；负向写在提示词末尾 | 比例 1:1；风格扁平插画/矢量；一次 4 张 | PNG | 常自动加背景；强调纯白背景、无场景；文字弱 |
| 即梦 | jimeng.jianying.com → 图片生成 → 提示词框；有负向框则粘贴到负向 | 模型图片 2.1/3.0；1:1；风格平面插画 | PNG | 容易加光影；强调平涂、无阴影、无金属；导出原图 |
| Recraft | recraft.ai → 新建图像 → 提示词框；Style 选 Vector art/Icon | 1:1；Vector art；关闭 realistic；无负向框时放末尾 | SVG 可直接导出 | 最适合本管线；检查是否简化过度、是否带白底矩形 |
| Ideogram | ideogram.ai → 提示词框；Style 选 Design/Vector | 1:1；Design；无独立负向框 | PNG | 文字能力强，必须写 no text；常加背景 |
| Midjourney | Discord 或 web → /imagine prompt:；负向用 --no | --ar 1:1 --style raw --v 6；英文模板 | PNG 1024 | 只认英文；加 --no text, watermark, 3d, shadow；导出后矢量化 |

### 2.2 逐工具操作步骤

**ChatGPT**：新建对话 → 支持图像生成的模型 → 中文模板粘贴到主输入框（无负向框）→ 追加「只要平面矢量稿，纯白背景，1:1，不要文字/水印/阴影」→ 生成选最平一张 → 下载 PNG，不要截图 → 带文字就换图或走修复提示词。

**豆包**：图像生成 → 比例 1:1 → 提示词粘贴到图像描述框，负向附在最后 → 风格选扁平插画/矢量插画，不选 3D/写实 → 一次 4 张，选色块干净、背景纯白 → 导出 PNG 原图；背景有渐变就重生，不要魔棒硬抠。

**即梦**：图片生成 → 模型 2.1/3.0，比例 1:1 → 主提示词粘贴到提示词框；有负向框就把【负向】整段粘进去 → 风格平面插画/矢量，关闭光影增强 → 选没有金属高光、没有背景的一张 → 导出 PNG，不要超清锐化。

**Recraft**：新建 Image → 左侧提示词框 → Style 选 Vector art 或 Icon，比例 1:1 → 无负向框时把【负向】放最后一段 → 生成后 Export → SVG（六入口里唯一可直接拿矢量）→ 检查路径闭合、是否被简化成色块、是否带白色背景矩形 → 回导；区域过少就降低 simplify 或换风格。

**Ideogram**：生成页 → 主输入框 → Style 选 Design/Vector，比例 1:1 → 明确写 no text, no letters, no numbers, no watermark（它文字能力强，必须压制）→ 选无文字、无背景的一张 → 导出 PNG → 带字就重生，不要直接导入。

**Midjourney**：Discord 输入 /imagine prompt: 或 web 版 → 粘贴英文模板 → 负向用 --no text, watermark, 3d, shadow, gradient → 参数 --ar 1:1 --style raw --v 6，不要过高 --stylize → 选 U 放大最平一张 → 下载 PNG → Illustrator/Inkscape/vtracer 矢量化 → 回导前可做 2px 中值滤波去噪。

### 2.3 导出格式与回导检查

| 来源 | 格式 | 分辨率 | 回导前检查 | 不通过时 |
| --- | --- | --- | --- | --- |
| Recraft | SVG | 矢量 | 路径闭合、无白底矩形、色块 ≥4 | 重新导出/换风格 |
| 其余五类 | PNG | 1024×1024 | 白底、无文字、无投影、色块闭合 | 修复提示词重生 |
| 任意截图 | PNG/JPEG | 不确定 | 禁止；JPEG 边缘有压缩噪点 | 重新下载原图 |

通用回导检查 6 条：纯白背景；主体完整不贴边；无文字/数字/签名/水印；色块闭合无断线；色数 ≤6 且对比 ≥3:1；正面平视无透视/3D 光影。

### 2.4 工具选择建议

| 需求 | 首选 | 备选 | 理由 |
| --- | --- | --- | --- |
| 直接拿 SVG | Recraft | Illustrator 描摹 | 少一次矢量化，路径更干净 |
| 中文语义/国潮 | 即梦、豆包 | 通义万相 | 中文结构提示理解好 |
| 严格无文字 | ChatGPT + 负向 | Recraft | 文字倾向可通过提示压制 |
| 批量/可控 | Stable Diffusion WebUI | ComfyUI | 可加 ControlNet lineart、固定种子 |
| 快速草图 | Ideogram | 豆包 | 出图快，但必须去文字 |

> Stable Diffusion 不在六类必选入口内，但作为批量方案保留：512→1024，CFG 6–8，steps 28–35，负向词完整粘贴，可加 ControlNet lineart。


## 3. 闭环流程、失败回退与局部修复提示词

### 3.1 六步闭环（面板内常驻）

| 步 | 动作 | 输入 | 输出 | 通过条件 | 失败分支 |
| --- | --- | --- | --- | --- | --- |
| 1 | 生成提示词 | PromptSpec | 中文/英文提示词 | 8 道提示词门全绿 | 回到主体/配色，不复制 |
| 2 | 外部生成 | 提示词 + 工具参数 | 4 张 PNG/SVG | 白底、无文字、无投影 | 换工具或修复提示词 |
| 3 | 选图/下载 | 4 张候选 | 1024 PNG 或 SVG | 主体完整、色块闭合 | 重生，不截图 |
| 4 | 矢量化 | PNG | SVG | 闭合率 ≥95%，色数 ≤6 | Illustrator/Inkscape/vtracer 调参 |
| 5 | 回导/分区 | SVG | BadgeSpec v2 + RegionGraph | 区域 ≤120，调色板 ≤8 | 合并碎片/降采样/单区域降级 |
| 6 | 编辑/导出 | RegionGraph + 材质槽 | 2048 PNG | 三材质、无贴边、≤3s | 回退快照，查控件台账 |

**数据交接契约**

| 边界 | 传什么 | 不传什么 |
| --- | --- | --- |
| 提示词 → 外部工具 | PromptSpec 编译后的纯文本；不要传工作台内部状态 | 区域 ID、材质参数、历史记录 |
| 外部工具 → 工作台 | 1024 PNG/SVG + 工具名 + 生成参数 | 不传聊天记录、不传截图 |
| SVG → RegionGraph | 路径、fill/stroke、transform、文字 | 不传外部字体（字体另存） |
| RegionGraph → 导出 | BadgeSpec v2 + 材质槽 + 目标分辨率 | 不把 UI 状态写进导出 |

### 3.2 失败回退决策树

| 失败现象 | 先判断 | 回退动作 | 仍失败时 |
| --- | --- | --- | --- |
| 没有图/全是 3D | 提示词是否含 3D/金属 | 用第 3.4 节「去 3D」提示词重生 | 换 Recraft/即梦，改用线稿稿 |
| 背景不是纯白 | 是否有场景/渐变/地面 | 修复提示词重生，或裁切到主体 bbox | 用第 3.4 节「去背景」；不要魔棒硬抠 |
| 文字/水印 | 是否模型自动加字 | 重生并强调 no text；或隐藏文字区域 | 裁切/遮盖；不承诺 inpaint 去水印 |
| 矢量化断线 | 线宽 <6px、抗锯齿、噪点 | 提高线宽/降低细节重生；vtracer 调 color precision | Illustrator 图像描摹；仍失败则单区域贴图 |
| 区域过碎 | 细节太多、渐变 | 合并面积 <0.02% 或 <5% 的碎片 | 降采样 512 只做选择；渲染仍 1024 |
| 颜色丢失 | 是否只导入了线稿 | 重新导出带 fill 的 SVG；检查 isMaskEntry | 用调色板量化 + 手工改色 |
| 区域数 <2 | 纯线稿/单色图 | 手工套索新增区域，或按描边生成 wire | 整图单区域，禁用局部编辑并提示 |
| 3D 打不开 | file:// 加载 ES module | 用静态服务打开（python -m http.server） | 2D 导出不受影响 |

**降级原则**：任何一步失败都不能白屏。区域图失败→整图单区域；3D 失败→2D 仍可用；调色板失败→保留原图 albedo；导出失败→保留上一张成功图并提示。

### 3.3 局部修复提示词库

统一结构：**只改 X + 保持不变 + 输出规格 + 负向**。所有修复都要求「同尺寸、同构图、同色数」，避免模型重画整张。

#### R1 只改书页

~~~text
只修改画面中「书页」这一块区域：把书页改成 <颜色/材质>，保留书页的原有形状与折线。
保持封面、书脊、丝带、外环、麦穗、背景、构图、尺寸、其他颜色完全不变。
输出 1024x1024 PNG，纯白背景，正面平视；不要新增文字、阴影、渐变、金属高光。
负向：重画整张、改变构图、改变其他区域、3D、金属高光、投影、文字、水印。
~~~

#### R2 只改外环

~~~text
只修改最外层圆环：把外环改成 <金色/银色/玫瑰金>，环宽保持 8–12px，内外边缘保持同心。
保持环内的书/山/齿轮等内容、内盘颜色、文字位、构图、尺寸完全不变。
输出 1024x1024 PNG，纯白背景，正面平视；不要新增纹理、投影、发光。
负向：重画内部、改变环宽、改变构图、3D、金属高光、投影、文字、水印。
~~~

#### R3 只改文字

~~~text
只替换画面中的文字「<原文>」为「<新文>」，字体风格保持 <衬线/无衬线/等宽>，
字号与位置不变，文字保持水平或沿 <圆弧半径> 排列。
保持所有图形、颜色、外环、背景、构图、尺寸完全不变。
输出 1024x1024 PNG，纯白背景；文字边缘干净；不要新增其他文字。
负向：改图形、改颜色、改构图、3D、发光、投影、水印、额外文字。
~~~

> 注意：文字不建议交给图像模型。工作台应使用 text 区域排版；R3 只用于外部草稿占位，回导后必须替换为真实文字层。

#### R4 去水印/去背景

~~~text
去掉画面右下角的「<水印文字/logo>」以及所有背景场景、地面、投影，改成纯白背景。
保持主体图形、颜色、构图、尺寸完全不变；不要裁切主体；不要新增任何元素。
输出 1024x1024 PNG，纯白背景，正面平视。
负向：水印、文字、logo、背景、地面、投影、渐变、裁切、3D、金属高光。
~~~

#### R5 修断线/闭合轮廓

~~~text
把画面中所有断开的线条闭合，线宽统一为 8px（1024 画布），转角干净，曲线平滑。
只修线条闭合与线宽，不改变图形内容、颜色、构图、尺寸；不要新增细节。
输出 1024x1024 PNG，纯白背景；所有色块必须闭合，便于矢量化。
负向：断线、开放路径、发丝线、草图、噪点、渐变、投影、3D、文字、水印。
~~~

#### R6 通用修复模板

~~~text
只修改 <区域名>：<具体改动>。
必须保持：<列 3–5 个不变项，如构图/其他区域/颜色/尺寸/背景>。
输出：1024x1024 PNG，纯白背景，正面平视，主体不裁切。
负向：重画整张、改变构图、改变其他区域、3D、金属高光、投影、渐变、文字、水印。
~~~

### 3.4 修复提示词 → BadgePatch 的边界

| 修复目标 | 能否用 Prompt 完成 | 回导后动作 | 不能用 Prompt 时 |
| --- | --- | --- | --- |
| 只改书页颜色 | 可以，但颜色常漂移 | 区域选中 → setRegionColor，以工作台为准 | 直接用 RegionGraph 改色 |
| 只改外环材质 | 不建议；材质由 shader 决定 | 材质槽 frame → 换配方 | 不要用生成图冒充金属 |
| 只改文字 | 不建议；文字应独立层 | text 区域重排 | 用工作台字体/弧形文字 |
| 去水印 | 有限；模型可能重画 | 隐藏/裁切；保留原图证据 | 不承诺去水印 |
| 修断线 | 可以，适合矢量化前 | 重新矢量化 + 区域检查 | vtracer/Illustrator 调参 |

**原则**：Prompt 负责「平面内容」，BadgePatch 负责「可审计的局部修改」；两者不互相替代。生成图回导后，颜色与材质一律以工作台参数为准。

---

## 4. 质量门与 12 条评估用例

### 4.1 质量门（提示词 + 导入 + 视觉）

| 门 | 检查对象 | 方法 | 通过线 | 不通过动作 |
| --- | --- | --- | --- | --- |
| G1 | 主体描述 | 字符/结构名词计数 | ≥10 汉字 + ≥2 结构名词 | 打回补主体 |
| G2 | 构图 | 模板/正则 | 1:1、10% 边距、单一焦点 | 自动补句 |
| G3 | 分区 | 模板检查 | 4–6 个闭合色块、间隙 6–10px | 自动补结构段 |
| G4 | 配色 | 色数 + 对比度 | ≤6 色；主色对底板 ≥3:1 | 标红并建议色 |
| G5 | 文字 | 负向/输出检查 | 无文字/数字/签名/水印 | 加负向，重生 |
| G6 | 3D/金属 | 负向/输出检查 | 无 3D/金属/投影/渐变 | 加负向，重生 |
| G7 | 负向词 | 类别计数 | ≥8 类 | 自动补齐到 12 类 |
| G8 | 工作流 | 关键词 | 含矢量化 + 导入 | 自动补 Workflow |
| G9 | 回导结构 | RegionGraph 输出 | 区域 ≤120；碎片合并 ≥90% | 合并/降采样/单区域 |
| G10 | 保色 | 调色板 ΔE2000 | 平涂色 ΔE ≤3；色数 ≤8 | 重新导出/量化/手改 |

**G9 补充**：937 路径书本 SVG 导入 ≤10s；区域数 >200 时按面积合并 <0.02% 碎片；文本区域标为 text，不参与填色。

### 4.2 12 条评估用例

| ID | 输入（简报/SVG） | 期望结构 | 可测判据 |
| --- | --- | --- | --- |
| E01 | 书本：打开的书 + 丝带 + 麦穗，朱红/金/米白 | 区域 6–12；调色板 4–6；wire 2–4 | 导入 ≤10s；区域 ≤120；平涂 ΔE ≤3；无文字 |
| E02 | 山景：山脊 + 圆日 + 云 + 水波，青绿/朱红/米金 | 区域 8–15；调色板 4–6；无背景 | 云/水波各自闭合；青绿 ΔE ≤3；区域 ≤120 |
| E03 | 学生认证：学士帽 + 书 + 月桂，蓝/金/米白 | 区域 6–12；调色板 4–5；盾/圆 | 帽/书/月桂可独立选中；金环不吞书页 |
| E04 | 技术认证：齿轮 + 电路 + 六边，青/深蓝/米白 | 区域 6–12；细线 ≥6px | 电路转角 90°；细线矢量化不断；色数 ≤6 |
| E05 | 麦穗：细线多、左右对称 | 区域 10–25；wire ≥4px | 细线闭合率 ≥95%；碎片合并 ≥90% |
| E06 | 日历/数字：日历框 + 数字位 | 区域 4–8；text 0–2 | 数字不交给模型；text 区域单独存在；不溢出 |
| E07 | 数字大字：180/2026/DAYS | 区域 2–5；text 1–3 | 字号 ≥42px@1024；对比 ≥3:1；不裁切 |
| E08 | 头像侧影：头部轮廓 + 内部分区 | 区域 4–10；无背景 | 脸/颈/发可分区；轮廓闭合；无背景 |
| E09 | 六边章：frame/step/plate/relief | 区域 6–8；3 个材质槽 | 金环/内台阶/珐琅面各自独立；换环不影响面 |
| E10 | 五边章：五边形 + 中心主体 + 弧字位 | 区域 6–10；text 0–1 | 五边对称；弧字位可放 text；无贴边 |
| E11 | 盾章：多层盾 + 绶带 + 星 | 区域 8–14；调色板 5–6 | 层次可区分；绶带不遮主体； ΔE ≤3 |
| E12 | 纯线稿：只有 stroke，无 fill | 区域 1–3 或 wire-only | 不强制上色；描边模式可用；线宽 ≥6px |

### 4.3 评估流程

1. 每个用例准备 1 个提示词输入 + 1 个基准 SVG（放 design/fixtures/，由 QA 维护）。
2. 在 1024² 预览与 2048² 导出各跑一次；记录区域数、色数、导入耗时、碎片数。
3. 平涂色用 ΔE2000 对原图取样；抽 5 个区域，取中位色。
4. 视觉差异用 pixelmatch：与「无纹样/无材质」基线比，差异 ≥5% 才算纹样/材质有效。
5. 失败必须记录：失败步骤、错误信息、下一条修复提示词、人工修复分钟数。

### 4.4 记分卡

| 指标 | 目标 | 采样 |
| --- | --- | --- |
| 提示词 8 门通过率 | 100% | 12 用例 |
| 导入成功率 | ≥80% | 12 用例 × 2 次 |
| 区域数超限率 | ≤10% | 12 用例 |
| 平涂保色 ΔE | ≤3（P95） | 每用例 5 区域 |
| 平均人工修复 | ≤5 分钟/枚 | 12 用例 |
| 三材质徽章搭建 | ≤60 秒 | 3 名用户 |
| 2048² 导出 | ≤3s（P95） | 20 次 |

---

## 5. 材质 4 轴模型与 22 preset 映射

### 5.1 四轴定义

材质 = 基底 × 表面处理 × 涂层 × 颜色；另有一个可选「特殊叠加」，只影响 diamond/hologram 两个旧 preset，不改变四轴。

| 轴 | 取值 | 作用 | 默认 |
| --- | --- | --- | --- |
| 基底 Base | 12 金属：gold/roseGold/whiteGold/silver/platinum/chrome/copper/bronze/brass/titanium/gunmetal/blackChrome；2 非金属：glass/crystal | 决定 baseColor、metallic、roughness、ior、specular、shininess | gold |
| 表面处理 Finish | polished/satin/brushed/sandblast/hammered/antique/mirror | 调制 roughness、specular、shininess、各向异性、法线强度 | polished |
| 涂层 Coating | none/warmGold/coolSilver/blackened/enamel | 颜色偏移、金属度、粗糙度、clearcoat、ior | none |
| 颜色 Color | hex + palette slot | 最终颜色；珐琅必须用 enamel coating | #D4AF37 |
| 特殊叠加 Special | none/diamond/hologram/glitter/pearl/glow | 只叠加光学效果，不替代四轴 | none |

**参数推导（建议实现）**

~~~text
metallic  = coating.enamel ? 0.08 : base.metallic * coating.metalMul
roughness = clamp(base.roughness * finish.roughMul + coating.roughAdd, 0.02, 0.95)
specular  = base.specular * finish.specMul
shininess = base.shininess * finish.shinMul
ior       = coating.ior != null ? coating.ior : base.ior
color     = coating.tint ? mix(base.color, coating.tint, coating.tintAmount) : base.color
clearcoat = coating.clearcoat (enamel 1.0, warmGold 0.2, coolSilver 0.15, blackened 0.1)
~~~

表面处理参数：

| Finish | roughnessMul | specMul | shinMul | 各向异性 | 法线/视觉 |
| --- | --- | --- | --- | --- | --- |
| polished | 1.0 | 1.0 | 1.0 | 0 | 基准高光 |
| satin | 1.2 | 0.8 | 0.9 | 0 | 低对比缎面；旧 copper 用此覆盖 |
| brushed | 1.6 | 0.85 | 0.8 | 0.8 | 方向性拉丝；角度与纹路一致 |
| sandblast | 2.2 | 0.55 | 0.6 | 0 | 细密哑光 |
| hammered | 1.8 | 0.7 | 0.7 | 0.2 | 不规则凹坑 |
| antique | 2.0 | 0.6 | 0.7 | 0 | 边缘暗化、低反射 |
| mirror | 0.5 | 1.1 | 1.5 | 0 | 镜面；roughness 可到 0.03 |

### 5.2 22 preset 映射表

| 旧 id | 名称 | 基底 | 表面处理 | 涂层 | 颜色 | 金属度 | 粗糙度 | IOR | 光泽 | 备注 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| gold | 黄金 | gold | polished | warmGold | #FFD700 | 0.92 | 0.18 | 1.0 | 42 | 经典徽章金 |
| roseGold | 玫瑰金 | roseGold | polished | warmGold | #E8A892 | 0.90 | 0.16 | 1.0 | 46 | 暖粉金属 |
| whiteGold | 白金 | whiteGold | polished | coolSilver | #EEECE4 | 0.96 | 0.10 | 1.0 | 72 | 冷白高亮 |
| silver | 白银 | silver | polished | coolSilver | #E1E4E8 | 0.95 | 0.14 | 1.0 | 60 | 冷色金属 |
| platinum | 铂金 | platinum | mirror | none | #D4DADE | 0.97 | 0.08 | 1.0 | 90 | 镜面质感 |
| chrome | 铬 | chrome | mirror | none | #F4F6F8 | 1.00 | 0.03 | 1.0 | 160 | 最强反射 |
| copper | 铜 | copper | satin | none | #B87333 | 0.82 | 0.32 | 1.0 | 24 | 暖色中高光 |
| bronze | 青铜 | bronze | antique | none | #966034 | 0.80 | 0.36 | 1.0 | 28 | 复古奖章 |
| brass | 黄铜 | brass | antique | none | #CDA54E | 0.85 | 0.28 | 1.0 | 36 | 暖旧感 |
| titanium | 钛 | titanium | satin | none | #ACB2B8 | 0.90 | 0.22 | 1.0 | 52 | 工业灰 |
| gunmetal | 枪金属 | gunmetal | satin | none | #5C626C | 0.88 | 0.26 | 1.0 | 48 | 低调深灰 |
| blackChrome | 黑铬 | blackChrome | mirror | blackened | #2E3036 | 1.00 | 0.05 | 1.0 | 130 | 黑镜面 |
| matteGold | 哑光金 | gold | sandblast | warmGold | #DEBA60 | 0.75 | 0.50 | 1.0 | 14 | 磨砂金 |
| brushedGold | 拉丝金 | gold | brushed | warmGold | #EECA78 | 0.90 | 0.40 | 1.0 | 26 | 配斜向纹路 |
| brushedSilver | 拉丝银 | silver | brushed | coolSilver | #CED4DA | 0.92 | 0.38 | 1.0 | 34 | 冷调磨砂 |
| enamelRed | 珐琅红 | glass | polished | enamel | #C82E2C | 0.08 | 0.30 | 1.5 | 38 | 饱和红 |
| enamelBlue | 珐琅蓝 | glass | polished | enamel | #204AA0 | 0.08 | 0.30 | 1.5 | 38 | 深海蓝 |
| enamelGreen | 珐琅绿 | glass | polished | enamel | #1C7860 | 0.08 | 0.30 | 1.5 | 38 | 宝石绿 |
| enamelCream | 珐琅米白 | glass | polished | enamel | #E8DEC8 | 0.05 | 0.34 | 1.5 | 30 | 温润米白 |
| enamelBlack | 珐琅黑 | glass | polished | enamel | #26262A | 0.10 | 0.26 | 1.5 | 46 | 亮黑 |
| diamond | 钻石 | crystal | mirror | none | #F5FAFF | 0.00 | 0.01 | 2.42 | 180 | 特殊：diamond |
| hologram | 全息幻彩 | silver | polished | none | #FFFFFF | 0.30 | 0.05 | 1.0 | 120 | 特殊：hologram，hueSpeed 1.2，strength 0.45 |

**不丢失的旧参数**：ambient/diffuse/specular/shininess 仍保留在配方 JSON 中；四轴只负责可读的 UI，底层继续映射到现有 Mat 结构。迁移时用旧值覆盖推导值，保证 22 个 preset 像素级兼容。

### 5.3 8 个材质槽

| Slot | 默认配方 | 允许轴 | 典型用途 | 备注 |
| --- | --- | --- | --- | --- |
| frame | gold / polished | 全部 | 外环/边框 | 高抛金；可换银/玫瑰金 |
| step | gold / satin | 全部 | 内台阶 | 同族略暗，roughness +0.08 |
| plate | enamelBlue / enamel | 颜色/涂层为主 | 主平面 | 珐琅或金属 |
| enamel | enamelRed / enamel | 颜色/涂层 | 珐琅分区 | 必须 glass + enamel |
| relief | gold / polished | 全部 | 浮雕主体 | 书本/头像/数字 |
| wire | gold / polished | 全部 | 金线/描边 | 宽度独立，材质可换 |
| text | gold / polished | 全部 | 文字/数字 | 独立高度，不参与区域填色 |
| backplate | brushedSilver / brushed | 全部 | 背板/外形 | 拉丝金属，最底层 |

**继承规则**：区域优先读自己的 `materialId`；槽缺失时按 `role` 默认映射；角色默认映射再缺失时回退到 plate。批量套用只改同类槽，不覆盖区域级 override。`materialSlot` 是 UI/编译层概念，不直接落盘。

**落到 BadgeSpec v2（片段）**：编译时把 8 个槽写成 `BadgeSpec.materials` 的 key，区域用 `materialId` 引用；完整字段以 `00-master.md` 3.1 为准。

~~~ts
// 省略 canvas/silhouette/palette/motifs/export/meta；仅展示材质、区域与光
const spec: Pick<BadgeSpec, 'materials' | 'regions' | 'light'> = {
  materials: {
    frame: {
      id: 'frame', name: '外环', preset: 'gold',
      base: 'gold', finish: 'polished', coating: 'warmGold',
      color: '#D4AF37', metalness: 0.92, roughness: 0.18,
      clearcoat: 0.2, clearcoatRoughness: 0.1, ior: 1, anisotropy: 0, envIntensity: 1
    },
    'enamel.red': {
      id: 'enamel.red', name: '珐琅红', preset: 'enamelRed',
      base: 'glass', finish: 'polished', coating: 'enamel',
      color: '#C82E2C', metalness: 0.08, roughness: 0.3,
      clearcoat: 1, clearcoatRoughness: 0.08, ior: 1.5, anisotropy: 0, envIntensity: 0.8
    }
  },
  regions: [
    { id: 'r_plate', role: 'plate', name: '主平面', kind: 'fill', color: '#C82E2C', materialId: 'enamel.red', height: { base: 0, relief: 0, bevel: 0.1, smooth: 0.5 }, bbox: [0, 0, 2048, 2048], areaPx: 0, visible: true, locked: false, z: 1, source: { kind: 'svg' } }
  ],
  light: { preset: 'studio', intensity: 1.4, ambient: 0.4, fill: 0.5, envIntensity: 1, envRotationDeg: 0, keyDirection: [-0.35, -0.35, 0.87], color: '#FFFFFF' }
};
~~~

### 5.4 材质浏览器与缩略图

| 项 | 规格 |
| --- | --- |
| 缩略图尺寸 | 64×64（列表）/ 96×96（详情）；透明或深色卡片底 |
| 预览几何 | 球体或圆角立方体；与画布同一套 three.js 材质与光照 |
| 环境 | PMREM studio；主光 45°、补光 -30°、轮廓光；ACESFilmic/SRGB |
| 缓存键 | base + finish + coating + color + special + env；LRU 128 |
| 首批渲染 | 首屏 24 个，idle 逐步补齐；单个 ≤8ms，24 个 ≤200ms |
| 交互 | 单击应用到当前槽；拖到画布区域应用；收藏/最近/搜索 |
| 2D 回退 | 无 WebGL 时显示色块 + 参数文本，不阻塞主流程 |
| 释放 | 切项目/关闭面板时 dispose 离屏 renderer 与纹理 |

**布局**：顶部 4 个分段（基底/表面/涂层/颜色），下方网格；每个卡片显示名称、轴 chips、收藏星标；右侧详情显示 4 轴与「应用到同类槽」。

### 5.5 环境 IBL 组合

现有环境（js/viewer3d.js:96-126）：studio（默认，均衡）、soft（柔光箱，低对比）、contrast（硬光，高对比）。PMREM 由程序化场景生成，sigma 0.02；envMapIntensity 当前 0.9/1.25。

| 材质组 | 推荐环境 | 强度 | 旋转 | 说明 |
| --- | --- | --- | --- | --- |
| 高抛金/银/铂/铬 | studio | 1.0 | 0° | 均衡反射；需要戏剧感用 contrast 0.85 |
| 拉丝金/银 | contrast | 0.9 | 与拉丝方向一致 | 硬光更能显出各向异性线条 |
| 哑光/喷砂 | soft | 1.0 | 任意 | 降低高光刺眼；环境光 +0.1 |
| 黑铬/枪灰 | contrast | 1.1 | 15° | 深色背景更显轮廓；P2 可加 dark 环境 |
| 珐琅 | studio | 0.8 | 0° | clearcoat 1.0；不要用 contrast |
| 全息/钻石 | studio 或 contrast | 1.0 | 0–30° | 需要高动态反射；避免纯平光 |
| 三材质混搭 | studio | 1.0 | 0° | 基准；再按槽微调 envMapIntensity |

**2D/3D 一致性契约**：env、envIntensity、envRotation 存进 BadgeSpec.view；3D 用 PMREM 真实 IBL；2D 用同一组光源方向 + uEnvTint 近似，不新增 HDR 文件。2D/3D 切换不重置材质槽。P2 可选新增 dark 环境，标 TODO，不纳入 P0。

### 5.6 材质验收

- 同一徽章 ≥3 种材质（frame/plate/relief），2D/3D 观感一致；
- 换 frame 材质不影响 enamel 颜色（差异 <0.1% 非目标像素）；
- 材质球与画布同参数同光照，色差 ΔE ≤3；
- 60 秒内搭出「金环 + 银面 + 红珐琅」；
- 22 个旧 preset 全部可由四轴组合得到；旧数值覆盖后像素差 <1%。


## 6. 纹样库 6 族

### 6.1 三层分离

| 层 | 定义 | 例子 | 作用域 | 编辑方式 |
| --- | --- | --- | --- | --- |
| 表面处理 Finish | 微观凹凸，不改变图形语义 | 抛光、拉丝、喷砂、锤纹、做旧、镜面 | 整章/区域/仅底纹 | 类型 + 密度 + 深度 + 角度 + 柔和 |
| 装饰纹样 Motif | 中观线稿，构成内容 | 云、水、回纹、麦穗、星芒、齿轮、电路、书页 | 选中区域/环带/沿边 | 选模板 → 换色/缩放/镜像 |
| 底纹填充 Fill | 宏观重复图案 | 波点、棋盘、鳞片、砖纹 | 区域内部 | 图案 + 尺度 + 旋转 + 透明度 |

本册第 6 节只定义 **Finish 6 族**；Motif/Fill 由 P1/P3 的内容系统接，不在本轮 schema 里混用。

### 6.2 FinishSpec 数据契约

~~~json
{
  "family": "concentric",
  "scope": "region",
  "regionId": "r_plate",
  "density": 10,
  "depthPx": 3.2,
  "softness": 0.35,
  "angleDeg": 0,
  "scale": 1.0,
  "seed": 1,
  "cross": 0.0,
  "edgeFade": 0.7,
  "version": 2
}
~~~

字段约束：

| 字段 | 类型 | 范围 | 默认 | 说明 |
| --- | --- | --- | --- | --- |
| family | enum | none/concentric/brushV/brushD/hammered/wave/guilloche | concentric | 6 族 + 无 |
| scope | enum | surface/region/substrate | surface | region 需要 RegionGraph；substrate 只作用于 plate/enamel/backplate |
| regionId | string/null | — | null | scope=region 时必填 |
| density | number | 2–64 | 见各族 | 周期数/线数 |
| depthPx | number | 0–8 | 见各族 | 高度扰动，px@2048 基准 |
| softness | number | 0–1 | 0.35 | 尖锐↔柔和 |
| angleDeg | number | -90–90 | 0 | 方向；方向类默认 45/0 |
| scale | number | 0.25–4 | 1.0 | 纹理尺度，与图案缩放独立 |
| seed | int | 0–9999 | 1 | 锤纹/噪声用 |
| cross | number | 0–1 | 0 | 斜向拉丝交叉权重 |
| edgeFade | number | 0–2 | 0.7 | 边缘衰减；旧 falloff 迁移到此 |

### 6.3 六族总表

| 族 | 视觉 | 主要参数 | 作用域 | 默认 | 1024² 预算 |
| --- | --- | --- | --- | --- | --- |
| concentric 同心 | 同心圆/螺旋 | density 2–48；depth 0–8；spiral 0–0.5；edgeFade 0–2 | 整章/区域/仅底纹 | 10 / 3.2 / 0 / 0.7 | ≤0.3ms |
| brushV 竖向拉丝 | 沿 Y 的细直纹 | density 8–64；depth；softness；angle；aniso | 整章/区域 | 32 / 4.0 / 0.35 / 0° | ≤0.25ms |
| brushD 斜向拉丝 | 45° 细纹，可交叉 | density；depth；softness；angle 45；cross 0–1 | 整章/区域 | 28 / 4.0 / 0.30 / 45° / 0.15 | ≤0.45ms |
| hammered 锤纹 | 不规则凹坑 | cell 8–64px；depth；jitter 0–1；softness；seed | 区域/仅底纹 | 24 / 2.5 / 0.6 / 0.5 | ≤1.2ms |
| wave 波浪 | 流动波纹 | density 2–24；amplitude 0–40px；depth；angle；phase | 区域/仅底纹 | 8 / 10 / 2.5 / 0° | ≤0.35ms |
| guilloche 扭索 | 交织玫瑰线 | petals 3–24；twist 0–1；density；depth；lineWidth | 区域/环带 | 12 / 0.35 / 12 / 1.8 | ≤0.7ms |

预算为 1024² 全屏单次片元的 GPU 目标，不是实测承诺；验收用 15.7.1 的总预算（预览 ≤16ms，导出 ≤3s）。

### 6.4 逐族规格

#### F1 concentric 同心/螺旋

~~~text
p = rotate(uv - 0.5, angle) * S
r = length(p - center - shapeOffset)
theta = atan(p.y, p.x)
n = 0.5 + 0.5 * sin(r * density * 2PI / R + spiral * theta)
edge = exp(-edgeFade * r / R)
h = (n - 0.5) * depth * scopeMask * edge
~~~

- density 为「半径方向环数」，默认 10；spiral >0 时变成螺旋；angle 只影响螺旋相位。
- 视觉差异：与无纹样相比，环带亮度差 ≥5% 像素；density 10→20 必须肉眼可辨。
- 作用域：surface 整章；region 只在该区域；substrate 只作用于 plate/enamel/backplate。
- 性能：1 次 sin + length；1024² ≤0.3ms。

#### F2 brushV 竖向拉丝

~~~text
fx = fract(p.x * density / (2R))
sharp = abs(fx - 0.5) * 2
soft  = 0.5 + 0.5 * sin(p.x * density * 2PI / (2R))
n = mix(sharp, soft, softness)
h = (n - 0.5) * depth * scopeMask
~~~

- 默认 density 32、depth 4、softness 0.35、angle 0°；angle 允许 -90–90，0° 为竖纹。
- 视觉差异：线密度/方向改变必须产生 ≥5% 像素差；与 brushD 的差异必须能用角度 + cross 区分，不能只靠默认角度。
- 作用域：surface/region；不建议 substrate（底纹上细纹会脏）。
- 性能：fract + abs + sin；≤0.25ms。

#### F3 brushD 斜向拉丝

~~~text
n1 = brushKernel(p, 45° + angle)
n2 = brushKernel(p, -45° + angle)
n  = mix(n1, n2, cross)
h  = (n - 0.5) * depth * scopeMask
~~~

- 默认 density 28、depth 4、softness 0.30、angle 45°、cross 0.15。
- cross>0 时出现交叉拉丝，这是与 brushV 的真实视觉差异；cross=0 时仍是 45° 单纹。
- 作用域：surface/region；外环/台阶最适合。
- 性能：cross>0 时两次核；≤0.45ms。

#### F4 hammered 锤纹

~~~text
cell = floor(p / cellSize)
f = fract(p / cellSize) - 0.5
j = hash2(cell + seed) * jitter
n = smoothNoise(f + j, softness)
h = (n - 0.5) * depth * scopeMask
~~~

- 参数：cellSize 8–64px（默认 24）、depth 2.5、jitter 0.6、softness 0.5、seed。
- 视觉：不规则凹坑，手工/复古；与规则拉丝差异必须 ≥8% 像素。
- 作用域：region/substrate；整章锤纹会显脏，默认 region。
- 性能：2–3 次 hash/noise；1024² ≤1.2ms；2048² 导出需计入总预算。

#### F5 wave 波浪

~~~text
q = rotate(p, angle)
n = 0.5 + 0.5 * sin(q.y * density * 2PI / (2R) + amplitude * sin(q.x * 4PI / (2R)) + phase)
h = (n - 0.5) * depth * scopeMask
~~~

- 参数：density 8（2–24）、amplitude 10px（0–40）、depth 2.5、softness 0.4、angle、phase。
- 视觉：流动波纹，适合水波/云底；密度与振幅改变必须 ≥5% 像素。
- 作用域：region/substrate；可沿环带做「水纹环」。
- 性能：2 次 sin；≤0.35ms。

#### F6 guilloche 扭索

~~~text
theta = atan(p.y, p.x)
r = length(p)
a = 0.5 + 0.5 * sin(petals * theta + twist * r * density / R)
b = 0.5 + 0.5 * sin(density * r / R - petals * theta)
n = a * b
h = (n - 0.5) * depth * scopeMask
~~~

- 参数：petals 12（3–24）、twist 0.35、density 12、depth 1.8、lineWidth 0.8、angle。
- 视觉：交织玫瑰线/防伪底纹；与同心差异 ≥8% 像素。
- 作用域：region/环带；不适合整章大面积（易抢主体）。
- 性能：2 次 sin + atan；≤0.7ms。

### 6.5 Shader 接入契约

| 现状 | 目标 |
| --- | --- |
| uTexType 0–3 一个枚举 | uFinishFamily 0–6 + uFinishScope 0–2 + uFinishRegionMask |
| texHeight(uv, m) 用 m 做 scope | finishHeight(p, m, regionMask, substrateMask) 用显式 mask |
| 类型 2/3 共用 else，仅旋转 | brushV / brushD 两套核，brushD 有 cross |
| blur 只对 2/3 | softness 对所有族统一 |
| falloff 只对 1 | edgeFade 对所有族统一 |
| 高度 = 轮廓 + 纹理 | 高度 = 区域高度 + 边界倒角 + 纹理；纹理不重建 SDF |

顺序：先取区域 mask → 计算 finishHeight → 加到区域高度 → 求法线。纹理只改 uniform 或 height 贴图，不触发 SDF 重建；1024² 重烘 ≤30ms。

### 6.6 纹样缩略图

- 48×48 预览，固定 p 网格，按当前族参数实时生成；与画布同一函数，避免「预览与结果不一致」。
- 每族 1 张默认图 + 变体 2 张（高密度/深压）；列表卡片显示名称、密度、深度。
- 切换族时先显示缓存图，再异步重算；缓存键 family+params+scope。
- 性能：缩略图 ≤2ms/张，首屏 6 张 ≤12ms；不阻塞主画布。

### 6.7 旧参数迁移

| 旧值/控件 | 新值 | 处理 |
| --- | --- | --- |
| tex.type=0 | family=none | 直接映射 |
| tex.type=1 | family=concentric | 保留 density/depth |
| tex.type=2 | family=brushV | 角度显示，不再隐藏 |
| tex.type=3 | family=brushD | 角度显示；cross 默认 0 |
| tex.blur | softness | 同值迁移；类型 1 也可用 |
| tex.falloff | edgeFade | 同值迁移；所有族可用 |
| tex.scope=0（旧标签「仅底板」） | substrate | 有 RegionGraph 后只作用 plate/enamel/backplate；无区域图时退化为 surface + edgeFade=1 |
| tex.scope=1 | surface | 直接映射 |
| 默认 type=1/depth=2.2 | concentric/depth=3.2 | 默认加深，解决「拖了看不出」 |

### 6.8 纹样验收

- 6 族全部可用，每族有缩略图与默认参数；
- 与「无纹样」基线比，默认参数差异 ≥5% 像素；hammered/guilloche ≥8%；
- 切换族、改密度、改深度均产生可测差异；不出现「拖了没变化」；
- scope=region 时只改选中区域，区域外像素差异 <0.1%；
- 1024² 预览总帧时间 ≤16ms；2048² 导出 ≤3s；
- 旧 type 0–3 迁移后视觉差异 <1%（除默认深度调整外）。

---

## 7. 控件台账

### 7.1 像素差判定协议

| 项 | 规定 |
| --- | --- |
| 画布 | 512×512，透明背景，固定相机/光照/材质 |
| 三态 | 最小、默认、最大；每个值重复 3 次取中位 |
| 差异像素 | 任一通道差 >2/255 或 alpha 差 >2/255 |
| 差异率 | 差异像素 / alpha>0 像素 |
| 辅助指标 | SSIM；局部差异热区；最大局部差 |
| 删除 | 全行程差异率 <1%，且无结构语义 |
| 合并 | 差异率 1%–3%，或与另一控件 SSIM ≥0.995 |
| 保留 | 全行程差异率 ≥3%；精细控件（线宽 ±1px）局部 ≥1% |
| 证据 | 每个控件输出 before/after/diff 三张图 + 数值，进 design/evidence/ |

最小可见步长建议：倒角宽 ±2px、倒角高 ±2px、浮雕高 ±2px、浮雕软边 ±4px、底板微拱 ±1px、纹路密度 ±2、纹路深度 ±0.5px、角度 ±5°、base 半径 ±0.02、边框 ±2px、光源强度 ±0.1。低于步长的改动不要求可见，但滑杆必须按步长跳。

### 7.2 删除/合并清单（P0 执行）

| ID | 当前控件 | 现状 | 处置 | 理由/验收 |
| --- | --- | --- | --- | --- |
| C01 | js/adjust.js + test-adjust.cjs | 379+242 行，未接线，index.html 未加载 | **删除或归档** | 死代码；无需像素测试；删后测试全绿、无 404 |
| C02 | tex.blur（模糊度） | 仅 type 2/3 生效 | **合并**到 softness | 同义参数；合并后全族可用；滑块数 -1 |
| C03 | tex.falloff（衰减） | 仅 type 1 生效 | **合并**到 edgeFade | 同义参数；全族可用；滑块数 -1 |
| C04 | chamferFalloff（倒角峰值） | 效果弱、难理解 | **合并**为倒角风格预设（圆/斜/台阶） | 预设替代连续滑杆；默认值不变；像素差 <1% 但认知成本降低 |
| C05 | baseHeight（底板高度） | 底座开启时 heightAt 不读取 | **改造**：底座开启时禁用并说明「仅底座关闭时生效」 | 当前拖动无变化；禁用后不再误导 |
| C06 | sel-tex 的 2/3 两项 | 共用 else，仅旋转不同 | **重构**为 brushV/brushD 两族 | 不是删选项，是删重复实现；两族视觉差异 ≥5% |
| C07 | tex.angle 的隐藏逻辑 | type 2 隐藏但 shader 生效 | **改造**：brushV/brushD/guilloche 显示；hammered 隐藏 | 消除「隐藏状态仍生效」 |
| C08 | sel-tex-scope 的「仅底板」标签 | 实际作用于图案层，标签错误 | **改造**为 surface/region/substrate | 标签与像素一致；scope=region 区域外 <0.1% |
| C09 | sel-mat 22 项长列表 | 全局单选 | **改造**为配方快捷入口 + 四轴主 UI | 保留 22 项兼容；主路径不再长列表 |
| C10 | sel-base-material / sel-3d-metal | 各自一套 22 项 | **改造**为材质槽选择 | 统一语义；换外环不影响珐琅 |
| C11 | prompt 英文 compile | 全英文、无粘贴指南 | **替换**为第 1 节中文 v2 | 默认中文；8 门全绿；英文可切换 |
| C12 | prompt 的 6 项检查 | 不覆盖分区/背景/工作流 | **扩展**为 10 项 | 新增 G3/G5/G8 等；失败给建议 |

### 7.3 改造清单（保留但重定义）

| ID | 控件 | 改造后 | 保留理由 | 验收 |
| --- | --- | --- | --- | --- |
| R01 | reliefHeight / reliefSoft | 区域高度 + 软边；不再只由 SDF 距离驱动 | 参考徽章核心语法 | 选书页 0→20，选中区域亮度差 ≥5 |
| R02 | tex.depth | 默认 2.2→3.2；按族给推荐值 | 当前默认太浅 | 默认可见；差异 ≥5% |
| R03 | tex.density | 保留，加缩略图与推荐区间 | 有效 | 10→20 肉眼可辨 |
| R04 | tex.angle | 方向类显示；hammered 隐藏 | 消除隐藏状态 | UI 与 shader 一致 |
| R05 | chamferWidth / chamferHeight | 保留；后续加区域级 | 外缘有效 | 全行程差异 ≥3% |
| R06 | depthScale | 保留，改名「整体起伏」 | 有效 | 与高度区分；差异 ≥3% |
| R07 | base 形状/半径/边框/偏移/微拱/底色 | 保留 | 结构层 | 各自差异 ≥3%；半径/边框触发重建有进度 |
| R08 | 光源方向/强度/环境/补光/颜色 | 保留 | 金属必需 | 方向/强度差异 ≥5% |
| R09 | 3D 厚度/圆角/侧面粗糙/金属度/环境 | 保留；侧面材质改槽 | 真实厚度 | 2D/3D 同材质；侧壁可点选 |
| R10 | renderMode auto/solid/stroke | 保留；auto 默认 | 线稿/实心分流 | 线稿不强制上色 |
| R11 | previewRes / exportRes | 保留 | 性能/导出 | 2048 ≤3s |
| R12 | debug / baseDebug | 保留，收进「高级」 | 排障 | 默认收起；不影响主流程 |

### 7.4 保留清单（不动交互，只补证据）

导出分辨率/导出、预览分辨率、缩放/适配、撤销/重做、图案位置/缩放、底座开关/形状/大小/边框/偏移/微拱/底色/色板、2D/3D 页签、设计追踪、重置、3D 自动旋转/参数联动/正视/重建/导出 3D 图。

这些控件也必须进台账，但预期为「保留」；P0 只补像素证据，不改行为。

### 7.5 当前必须改的代码位置

| 文件:行 | 问题 | 对应动作 |
| --- | --- | --- |
| js/ui.js:28-33 | TEX_OPTIONS 只有 4 项 | 换 6 族 + none |
| js/ui.js:35-42 | blur/falloff/angle 的 show 数组造成隐藏 | 改 softness/edgeFade；方向类显示 |
| js/ui.js:144-149 | updateTexVisibility 只按 type 显示 | 按 family 显示；scope 另控 |
| js/ui.js:332-364 | 材质/纹路/滑杆初始化 | 接四轴 + 6 族 |
| js/ui.js:422-429 | 底座材质复用 22 项 | 接材质槽 |
| index.html:154-171 | reliefHeight 由 m 驱动 | 区域高度接入后再重定义 |
| index.html:176-200 | texHeight 类型 2/3 共用 else | 拆 brushV/brushD + cross |
| index.html:454-476 | 纹路面板只有 2 个下拉 + 5 滑杆 | 加族/作用域/缩略图 |
| index.html:581-606 | 3D 侧面金属 22 项 | 改槽 + IBL 组合 |
| js/main.js:15 | 默认 tex type=1/depth=2.2 | 改 depth=3.2；迁移旧 session |
| js/prompt.js:54-74 | 英文模板 | 换第 1 节 v2；保留复制回退 |
| js/materials.js:103-109 | 22 项 KEYS | 保留顺序做配方；新增轴映射 |

### 7.6 台账验收

- 每个控件有唯一 data-control-id，台账 JSON 与 DOM 一致；
- 删除项有代码级/像素级证据；合并项有 before/after/diff；
- 无「拖动无变化」控件；保留控件全行程差异 ≥3%，精细控件局部 ≥1%；
- 用户测试：5 分钟内能说出每个保留滑杆的作用；
- CI 跑 512² 三态 diff，失败阻断合并。

---

## 8. 接口、实施、验收与风险

### 8.1 模块与文件计划（设计，不落代码）

| 模块 | 建议文件 | 职责 | 依赖 |
| --- | --- | --- | --- |
| Prompt v2 | js/prompt-v2.js（或替换 prompt.js） | PromptSpec、模板编译、10 项检查、工具指南 | 无 |
| Material axes | js/material-axes.js（新） | 4 轴、配方映射、22 preset 迁移 | materials.js |
| Finish library | js/finish-lib.js（新） | 6 族参数、GLSL 片段、缩略图 | shader.js |
| Material slots | js/material-slots.js（新） | 8 槽、继承、批量套用 | material-axes.js |
| 材质球 | js/material-preview.js（新） | 64×64 离屏 three.js 预览、缓存 | viewer3d.js |
| 控件台账 | js/control-audit.js（新，开发期） | data-control-id、三态 diff 导出 | Playwright |
| 文档 | design/03-prompt-material.md | 本册 | — |

### 8.2 关键接口

**MaterialRecipe**

~~~json
{
  "preset": "gold",
  "base": "gold",
  "finish": "polished",
  "coating": "warmGold",
  "color": "#D4AF37",
  "overrides": {"metallic": 0.92, "roughness": 0.18, "ior": 1.0, "specular": 0.65, "shininess": 42},
  "special": "none",
  "env": "studio",
  "envIntensity": 1.0,
  "envRotation": 0
}
~~~

**FinishSpec**：见 6.2。**PromptSpec**：见 1.2。**BadgeSpec.materials.slots**：见 5.3。

**BadgePatch 操作（与总册对齐）**

~~~text
setRegionColor(regionId, hex)
setRegionMaterial(regionId, slot | recipe)
setRegionHeight(regionId, {base, relief, bevel, smooth})
setRegionFinish(regionId, FinishSpec)
setRegionMotif(regionId, motifId, params)
mergeRegions(ids)
~~~

### 8.3 逐步实施

| 阶段 | 周 | 步骤 | 退出标准 |
| --- | --- | --- | --- |
| P0-A | W1 | 替换 prompt v2 中文主模板 + 6 场景 + 10 检查；加工具指南三步卡 | 6 场景可复制；8 门全绿；复制回退可用 |
| P0-B | W1 | 纹路面板加 6 族选项 + 缩略图；显示角度；合并 blur/falloff | 6 族可切换；无隐藏参数；滑块数 -2 |
| P0-C | W2 | 控件台账 + 像素差脚本；删 adjust.js；禁用 baseHeight | 台账 100%；死代码 0；无无效控件 |
| P1-A | W3–W4 | FinishSpec + shader 6 族；scope=s region 接 RegionGraph | 区域外 <0.1%；预览 ≤16ms |
| P1-B | W5 | 材质 4 轴 + 22 映射 + 8 槽 | 22 preset 像素差 <1%；三材质 60s |
| P2-A | W6 | 材质球 64×64 + 缓存 + 拖拽应用 | 与画布 ΔE ≤3；首屏 ≤200ms |
| P2-B | W6 | IBL 组合 + env 字段 + 2D/3D 同步 | 2D/3D 观感一致；无 HDR 依赖 |
| P2-C | W7 | 全量回归 + 12 用例 + 性能报告 | 4.4 记分卡全绿 |

### 8.4 风险与缓解

| 风险 | 影响 | 缓解 | 责任 |
| --- | --- | --- | --- |
| 中文提示词被模型加背景/文字 | 导入失败 | 负向词 + 修复库 + 工具选择表 | 提示词 |
| Recraft 矢量过度简化 | 区域少、细节丢 | 调 simplify；改用线稿稿；必要时 Illustrator | 提示词/图形 |
| 6 族纹理性能超预算 | 预览卡顿 | hammered 只在 region；2048 导出分块/降采样；性能门 | 图形 |
| 22 preset 迁移色差 | 老用户不认 | 旧参数覆盖推导；像素差 <1% 才合并 | 材质 |
| 材质轴参数爆炸 | UI 复杂 | 默认 4 轴 + 配方 + 高级折叠 | 产品/前端 |
| 2D/3D IBL 不一致 | 观感割裂 | 共享 env/rotation；2D 用同光源近似；验收 ΔE ≤3 | 图形 |
| 外部工具改版 | 指南过期 | 入口表版本化；每季度复核；面板可更新文案 | 产品 |
| 区域图未就绪 | scope=region 无法用 | 先退化为 surface；UI 标注「P1 后可用」 | 前端 |

### 8.5 TODO / 待主控确认

1. **IBL 第 4 环境 dark** 是否纳入 P2：建议可选，默认不启用；若不做，黑铬用 contrast + 深色背景。
2. **glitter/pearl/glow** 三个特殊叠加是否本轮做：建议 P2 只做 hologram/diamond 兼容，其余标 TODO。
3. **材质球几何**用球还是圆角立方：建议球（金属反射更易读），圆角立方作为备选。
4. **22 preset 是否在 UI 保留长列表**：建议保留「配方」入口但默认收起，主路径走四轴。
5. **6 族默认深度 3.2** 是否所有族统一：建议按族给默认，concentric 3.2、brush 4.0、hammered 2.5、wave 2.5、guilloche 1.8。
6. **scope=substrate** 在无 RegionGraph 时的降级：建议 surface + edgeFade=1，并在 UI 标注兼容模式。

### 8.6 完成定义（DoD）

- 本册 7 项全部有可执行规格：模板、工具表、闭环、质量门/用例、材质映射、6 族、台账；
- 每条规格有验收线或测试方法；
- 22 preset 映射逐项有旧参数，不丢能力；
- 6 族均有公式/参数/作用域/默认/性能预算；
- 控件台账覆盖删除/合并/改造/保留，含阈值与证据格式；
- 不改应用代码；合作伙伴可按第 8.3 节直接排期；
- 未定项集中在本节 TODO，不藏在正文。


