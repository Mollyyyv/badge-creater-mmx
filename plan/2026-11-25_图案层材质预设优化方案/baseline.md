# 基线数据（P0-0 产物）

> 版本：v1.0（2026-11-25）
> 用途：给总册第 7 章的性能预算与第 1.3 节的相对阈值提供"基线"。
> **状态说明**：本文件分两栏——「离线模型值」已采集（`tools/material-calib.cjs`，片元的 JS 镜像）；
> 「真机值」需要在能启动浏览器的环境按 §3 的命令采集后回填。离线值可作设计依据，**不能替代像素回归**。

---

## 1. 离线模型值（已采集）

口径：内置示例 / 默认光源（`px=−0.35, py=−0.35`）/ 线稿模式（`uLineMode=1`）/ 四代表法线
（`flat / lit / dark / bevel`，定义见 `tools/material-math.cjs`）。命令：

```bash
node plan/2026-11-25_图案层材质预设优化方案/tools/material-calib.cjs
```

### 1.1 改动前（v1.0 参数）

| 材质 | flat | lit | dark | bevel | flat L\* |
| --- | --- | --- | --- | --- | --- |
| 黄金 | 110,104,6 | 182,175,11 | 41,35,0 | 73,61,0 | 43.1 |
| 白银 | 98,98,99 | 205,206,206 | 30,31,31 | 61,62,63 | 41.6 |
| 铜 | 68,47,23 | 90,62,31 | 42,27,12 | 59,37,16 | 21.3 |
| 铂金 | 69,70,70 | 202,203,203 | 27,28,28 | 57,58,59 | 29.6 |
| 钻石 | 55,56,57 | 102,104,105 | 44,45,46 | 68,69,71 | 23.5 |
| 全息幻彩 | 69,69,69 | 140,140,140 | 49,49,49 | 75,75,75 | 29.3 |

**关键两两 ΔE00（平坦区）**：白银 vs 铂金 = **1.98**；铂金 vs 全息 = 0.68；钻石 vs 全息 = 1.57。
**亮部**：白银 205,206,206 vs 铂金 202,203,203 → ΔE00 = **0.73**（两者高光都 clip 成纯白）。

### 1.2 改动后（v1.1 定稿参数）

| 材质 | flat | lit | dark | bevel | flat L\* |
| --- | --- | --- | --- | --- | --- |
| 铜 | 103,76,38 | 143,109,55 | 65,41,20 | 88,55,27 | 34.4 |
| 铂金 | 44,44,43 | 167,167,166 | 47,47,45 | 73,72,70 | 18.0 |
| 钻石（未含碎面/透底） | 43,43,44 | 85,86,87 | 41,42,42 | 68,70,71 | 18.0 |

黄金 / 白银 / 全息：**与 1.1 逐位相同**（新字段全 0 且追加块被跳过）。

### 1.3 验收阈值达成情况（`node test-material-calib.cjs`）

| 编号 | 阈值 | 实测 | 结论 |
| --- | --- | --- | --- |
| A1 铜平坦 L\* | ≥ 34 | 34.4 | 通过 |
| A2 铜 vs 金 ΔE00 | ≥ 10 | 15.7 | 通过 |
| A3 铂 vs 银 平坦 ΔE00 | ≥ 6 | 18.3 | 通过 |
| A4 铂 vs 银 亮部 ΔE00 | ≥ 8 | 10.3 | 通过 |
| A5 铂金亮部 L\* | ≤ 72 | 68.5 | 通过 |
| A6 粗糙度可见（铜/铂金） | 亮度标准差之差 ≥ 0.03 | 0.057 / 0.080 | 通过 |

---

## 2. 真机值（未采集）

| 项 | 取值方式 | 当前状态 |
| --- | --- | --- |
| `MAX_FRAGMENT_UNIFORM_VECTORS` | 页面自检日志（`appendLog` 的「GPU 能力」行） | 未采集 |
| `MAX_TEXTURE_IMAGE_UNITS` | 同上 | 未采集 |
| `MEDIUM_FLOAT` 范围/精度 | `gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.MEDIUM_FLOAT)` | 未采集 |
| 1024 预览 rAF P50 / P95 | 连续 120 帧 `requestAnimationFrame` 间隔 | 未采集 |
| 2048 导出耗时（6 材质各 3 次取中位） | `performance.now()` 包住导出 | 未采集 |
| 六材质导出 PNG（`v1-<key>.png`） | 「导出图片」按钮，透明背景，2048 | 未采集 |

> 采集原因：本次实施的执行环境无法启动浏览器（Edge 的 mojo/临时目录被拒），
> 因此**GLSL 真机编译、像素级回归（M4）、性能（M5/M7）三项尚未验证**，见 §4。

---

## 3. 回填命令（在能启动 Edge 的环境执行）

```bash
# 3.1 真机 GLSL 编译探针（无 CDP）
node scripts/shader-compile-check.cjs
# 然后用 Edge 打开 .tmp/shader-check.html，或：
#   msedge --headless=new --disable-gpu --virtual-time-budget=3000 \
#          --dump-dom file:///<repo>/.tmp/shader-check.html | Select-String COMPILE_
# 期望：COMPILE_OK uniforms=… samplers=9 maxVec=… maxTex=…

# 3.2 六材质样张（手动导出到 .screenshots/mat/v1-<key>.png，2048 透明背景）
node scripts/mat-stats.cjs .screenshots/mat/v1-*.png

# 3.3 两两色差（M1a）
node scripts/mat-stats.cjs --pair .screenshots/mat/v1-silver.png .screenshots/mat/v1-platinum.png

# 3.4 UI 冒烟（含「材质优先」tooltip 逐字断言）
powershell -File scripts/ui-smoke.ps1

# 3.5 已验收材质像素回归（M4）：需两个完整副本
git worktree add .tmp/baseline HEAD~1     # 或方案落库前的那个提交
# 分别导出六材质 PNG 到 .screenshots/reg/{old,new}/，然后：
node scripts/mat-stats.cjs --pair .screenshots/reg/old/v1-gold.png .screenshots/reg/new/v1-gold.png
git worktree remove .tmp/baseline --force
```

---

## 4. 未验证项（必须在 G-A 门前补齐）

| 项 | 为什么没做 | 风险 | 兜底 |
| --- | --- | --- | --- |
| GLSL 真机编译 | 沙箱内 Edge 无法启动（`mojo platform_channel` 拒绝访问） | 若编译失败，页面会「画布无图元」 | `scripts/shader-compile-check.cjs` 一跑即知；`selfCheck()` 也会把日志写进「渲染自检」面板 |
| M4 像素回归 | 同上（需要两版各导出一次） | 已验收材质可能有 ulp 级偏移 | 追加块严格门控 + `test-materials.cjs` 冻结断言；仍建议按 §3.5 实测一次 |
| M5/M7 性能 | 同上 | 钻石在低端机可能掉帧 | 按总册第 7 章判定规则；`uSparkle/ uFacetScale` 为 0 时片元整块跳过 |
