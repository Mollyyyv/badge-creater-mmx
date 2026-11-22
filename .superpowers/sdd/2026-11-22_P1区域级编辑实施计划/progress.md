# SDD ledger — plan: C:\Users\mumuxi\Desktop\徽章生成器-伪3D\plan\2026-11-22_P1区域级编辑实施计划.md

Baseline commit: 4003610594bf17917b28ed93fa27a150d878df93 — 底座圆盘纹理裁切修复 + P1 计划（未提交工作打包为基线）

## Preflight scan

| 检查 | 发现 | 裁定 |
|---|---|---|
| T1→T2/T3/T5/T6 接口 regionize.build 返回 {fit:{scale,tx,ty}} | 与 regionFill.uvTransform 期望一致 | OK |
| region-fill.fit vs regionize.fit | 两者都用内容包围盒 1024²，fit 相同 | R1: 复用同一 uvTransform；uRegionUvScale/Offset 命名独立 |
| Node 可测性：albedo.rasterize/rasterMask 需 canvas，Node 无 document | build() 浏览器专属 | R2: test-region.cjs 只测纯函数 quantize/components/kindOf/parentOf/regionAt/idPixels/colorOverridePixels（合成数据）；build() 由 test.html 验证 |
| T4 uRegionHeight[128] 片元动态索引 | WebGL1 片元动态索引 uniform 数组普遍支持 | R3: uniform float[128]；selfCheck 失败回退 128×1 纹理 LUT |
| T4 选中描边 GLSL（计划 ternary 无效） | 计划草稿有误 | R4: 用 == 判等 + 邻域 id 偏移做边缘描边 |
| T4 inherit 槽 albedo 保色分支 | 计划为占位注释 | R5: 复刻 matShapeShade chroma 判定到 inherit 槽 |

## Task progress
Task 1: complete (commits 4003610..8e59073, review clean, Spec ✅ 质量通过)
Task 1: minor (deferred): assertNear 未使用；toHex 用 padStart(ES2017)；name 默认名非示例值；colorOverridePixels 多写 RGB 且 hexToRgb 无空值防护；rasterTextCoverage 未跳过 fillColor=none 文本
Task 1: ⚠️ deferred: build/rasterTextCoverage 浏览器 E2E（待 T2 接线 + T10 test.html）；regionize 未接 test.html（T10 范畴）
Task 1: Ruling: kindOf 阈值「面积<maxArea + 中心(512,512)」接受为启发式，T10 用真实徽章基准校准 — 若外框/描边推断错则改 kindOf 一处，代价是 T10 返工
Task 2: complete (commits 8e59073..5709f4a, review clean, Spec ✅ 质量通过)
Task 2: minor (deferred): captureParams 浅拷贝序列化非可编辑字段（体积略增）；applySnapshotParams 缺 p.fill.svgSig 真值守卫（无害）；selection Set 未持久化
Task 2: Ruling R6: index.html 未加载 regionize.js 是计划遗漏（reviewer ⚠️ 抓出）——script include 并入 T3
Task 2: Ruling R7: uIdTex/uRegionColorTex 的片元 sampler 声明 + 上传放 T3（不写采样逻辑）；采样/材质/高度/选中放 T4
Task 3: complete (commits 5709f4a..4b797de, review clean, Spec ✅ 质量通过)
Task 3: minor (deferred): WHITE 初始化覆盖 baseFilter（无害超集）；loadSvg catch 未复位纹理（→ T5 补）；无应用级 teardown（同 paintTexture 既有行为）
Task 3: ⚠️ resolved: 浏览器 selfCheck 未跑（subagent 无 WebGL）——静态 6 sampler < 8 上限，真机 E2E 留 T10
Task 3: Ruling R8: uIdTex/uRegionColorTex 必须 NEAREST + mipmap OFF（id 点采样），T3 误用 LINEAR——T4 修正
Task 3: Ruling R9: heightOffset 单位取 px@2048（0..40），非 mm——匹配现有 2D 高度模型
Task 4: complete (commits 4b797de..c488c40, review Spec ✅ 质量❌→2 Critical parked, rulings R11/R12)
Task 4: Ruling R11: B2/B3/B4（uIdTex/uRegionColorTex=WHITE 时 slot=255 越界 + rc.a>0.5 全白）是 brief 缺陷（缺 region-on 门控）——用 uRegionOn uniform 门控，并入 T5 必做
Task 4: Ruling R12: visible 语义 = id 贴图 A 通道 0/255 + 片元 discard 隐藏区域像素（透明洞），并入 T5
Task 4: minor (deferred): B1 mediump id>1024 丢精度（现实<128 无风险）；B5 浮点判等脆弱；B6 低端 64 vec4 可能超预算；浏览器 selfCheck 未跑（留 T10）
Task 5: complete (commits c488c40..fab708f, review clean, Spec ✅ 质量通过；T4 两个 Critical 已消除)
Task 5: minor (deferred): uRegionHeight id≥128 钳 127；matRegion 无 slot 上界钳制（T7 校验 0..6）；locked 仅抑撤销不抑改写（T7 明确）；uRegionOn=0 时 idA/rc 仍无条件采样（无害）；浏览器 selfCheck 未跑（T10）
Task 6: fix round 1/5 (1 addressed, 0 open — F1 onFillPick→handlers.onFillPick; commits 927a344..c089926)
Task 6: complete (commits fab708f..c089926, review clean after fix)
Task 6: minor (deferred): F6 多选 uSelectedId=0（单选描边 T4 设计）；F7 悬浮未按 fillMode 门控（UX 噪声）
Task 7: complete (commits c089926..b8b7791, review clean, Spec ✅ 质量通过)
Task 7: minor (deferred): 多选 N 区 N 次纹理重传（低效但合规）；batch hex 增强无害；locked=不记撤销保留 T5 语义
Task 7: Ruling R13: z 字段在 SDF 渲染无消费，「上移/下移」是死控件——T10 移除按钮（留 z 元数据），违反控件台账原则不可留
Task 7: Ruling R14: 区域检查器在左栏（variant-B 左参数右快照），00-master「右栏」指旧三栏设计，按锚点落地正确
Task 8: complete (commits b8b7791..92925b1, review clean, Spec ✅ 质量通过)
Task 8: F5 (deferred): regionRedo 未在 applySnapshotParams/loadSvg/onClearSvg 三处与 regionHistory 同步清空——T10 补
Task 8: minor (deferred): F6 onReset 撤销跨重置、重做清空（不对称但安全）；F7 不可达分支
Task 9: complete (commits 92925b1..f044f84, review clean, Spec ✅ 质量通过)
Task 9: note: exportBaseFilter 的 uSelectedId/uHoverId 未归零（底板不读，无影响；日后复用需补）
