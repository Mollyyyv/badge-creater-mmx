# 图案层材质预设优化方案（文档入口）

> 版本：v1.1（2026-11-25）
> 目标：铜「像铜」、铂金与白银拉开差异、钻石有碎钻的通透感；黄金/白银/全息幻彩**逐像素不变**。
> v1.1：色值定稿（铜 `[214,132,64]`、铂金 `[205,203,197]`）+ 新增「材质优先」开关。
> 适用仓库：`C:\Users\mumuxi\Desktop\徽章生成器-伪3D`（原生 JS + PixiJS v7 Filter + 单份 GLSL ES 1.00 片元）

## 文档地图

| 文件 | 内容 | 读者 |
| --- | --- | --- |
| [`00-master.md`](00-master.md) | 总册：决策基线、架构、数据契约、逐项落地、测试矩阵、性能预算、风险、DoD、演示、交付物 | 全员，先读 |
| [`01-material-model.md`](01-material-model.md) | 材质模型分册：环境反射项、F0 体系、铜与铂金的完整参数表与标定档位 | 材质/着色器工程师 |
| [`02-diamond.md`](02-diamond.md) | 钻石分册：碎面法线、火彩色散、假折射透底、mediump 精度红线 | 着色器工程师 |
| [`03-lut-contract.md`](03-lut-contract.md) | 契约分册：材质 LUT 3→5 texel 扩容、四路同源、打包/解码对照表 | 数据通路工程师 |
| [`roles.md`](roles.md) | 角色边界、接口契约、评审门、交接清单 | 全员，开工前读 |
| [`p0-task-cards.md`](p0-task-cards.md) | 首批可直接开工的任务卡（文件/步骤/验收/测试）+ 实施状态 | 开发/QA |
| [`baseline.md`](baseline.md) | 基线数据：离线模型值（已采集）/ 真机值（待回填）+ 回填命令 | QA，先读 |
| [`tools/material-math.cjs`](tools/material-math.cjs) | `shade()` 的 JS 镜像（测试与文档共用，避免两处漂移） | 开发 |
| [`tools/material-calib.cjs`](tools/material-calib.cjs) | 标定报告：四法线取样 + A1~A6 判定 | 开发 |

**执行顺序**：`P0（契约+环境反射+铜）→ P1（铂金标定）→ P2（钻石）→ P3（回归与收口）`。
每个阶段结束用 `00-master.md` 第 9 章「DoD 与阶段门」验收，**未通过不进入下一阶段**。

## 关键约定（唯一真源）

1. **唯一真源** = `js/materials.js` 的 `PRESETS`（20 字段 × 6 材质）+ `KEYS`（槽序 1..6 锁定）。
2. **唯一编辑入口** = 材质选择下拉框写 `state.mat = {...PRESETS[key], key}`；不接受散落在着色器里的硬编码材质数值。
3. **追加不修改**：`shade()` 原 Blinn-Phong 行一律不改；所有新效果都是「由新材质标量门控的追加项」，标量为 0 时数值上精确退出。
4. **不做**：不改底座几何、不引入贴图/预滤波环境球、不改文本层平涂路径、不新增 UI 滑块（保持现有 4 个材质滑块）。

## 一页数字

| 项 | 值 |
| --- | --- |
| 新增材质字段 | 6 个（`envStrength` / `facetScale` / `facetTilt` / `sparkle` / `dispersion` / `transmission`） |
| 新增 uniform | 13 个 float（图案 6 + 底座边框 6 + 开关 `uMatPriority` 1） |
| LUT 每槽字节 | 12 → 20（stride 3 → 5 texel） |
| 新增 UI | 1 个（「源文件」→「材质优先」复选框，默认关闭） |
| 改动文件 | 6 个应用文件（`materials.js` / `shader.js` / `index.html` / `regionize.js` / `help.js` / `ui.js`）+ `main.js` + 3 个测试脚本 |
| 标定工具 | `tools/material-calib.cjs`（`shade()` 的 JS 镜像，本方案全部数字由它产出，可离线重跑） |
| 总人日 | 7（P0 1.5 · P1 2 · P2 2.5 · P3 1） |
| 硬门槛 | `M4 已验收材质逐像素 maxAbsDiff ≤ 1` |
