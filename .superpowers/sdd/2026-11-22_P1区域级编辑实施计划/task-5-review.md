# Task 5 评审 — applyRegionOp + R11/R12 修复

评审对象：commit `fab708f`（5 files, +64/−13），与 task-5-brief.md、task-5-report.md 逐条核对。
评审方式：diff -U12 全量核对 + 源码实读（index.html 片元、js/shader.js、js/regionize.js、js/renderer.js、js/main.js）+ 实跑 `node --check` 与 `node test-region.cjs`。

---

## 结论 1：Spec 合规 — ✅ 合规

brief 全部条款逐条实现，全局约束全部满足：

| 条款 | 状态 | 证据 |
|---|---|---|
| R11 uRegionOn 门控（修 T4 两 Critical） | ✅ 完整 | createUniforms 默认 0；syncUniforms `st.regionGraph?1:0`；heightAt / rid / slot / 颜色覆盖 / 描边 五处全部门控 |
| R12 visible 语义 | ✅ 完整 | idPixels A 通道 + 片元 idA<0.5 discard 配对正确 |
| loadSvg catch 复位 | ✅ 完成 | catch 分支新增 applyRegionTextures() |
| applyRegionOp（locked 不记 / 字段分支重烘焙） | ✅ 与 brief 逐字一致 | main.js L385-394 |
| handlers 7 字段映射 | ✅ 全部正确 | onRegionColor/…/onRegionZ 与字段一一对应 |
| applySnapshotParams 恢复后重烘焙 | ✅ 完成 | 恢复块尾部新增 applyRegionTextures() |
| node --check 通过 | ✅ 实跑 | main.js / shader.js / regionize.js 退出码 0 |
| test-region.cjs 全绿 | ✅ 实跑 | `✔ 全部 65 项通过`（退出码 0） |
| 不改 EDT/SDF 算法 | ✅ 满足 | 改动仅触及 uniform 门控、id 贴图 A 通道、JS ops，零 SDF/EDT 改动 |
| 只改参数不重建 SDF | ✅ 满足 | applyRegionOp → applyRegionTextures + sync（零重建） |
| handlers 只暴露不接 UI | ✅ 满足 | 仅加入 handlers 对象，无 UI 调用（T7 接线） |
| 不派 subagent | ⚠️ 无法从 diff 判定 | 过程约束，无工件可证（见 F-minor-5） |

## 结论 2：任务质量 — ✅ 通过（GLSL 无 Critical/Important bug）

按 T4 标准逐行排查片元改动，两个 T4 遗留 Critical 均已**真正消除**，R12 无误杀，未引入新 sampler。

- **slot=255 越界**：uRegionOn=0 时 `slot` 被三元强制为 0.0 → `matRegion(0)` 走 inherit（`slot<0.5` 早退，不索引 LUT），彻底避开 `uMatLutBase[255]` 越界。
- **染白**：`rc.a>0.5` 读取被 `uRegionOn>0.5` 门控，WHITE 占位纹理的 `rc.a=1.0` 不再把 baseColor 覆盖为白。
- **R12 配对**：idPixels 写 255 当且仅当 `(id && r && r.visible)`；片元 discard 当且仅当 `(uRegionOn && rid>0.5 && idA<0.5)`，两者互补、无裂缝。
- 只新增 `uniform float uRegionOn`，无新 sampler，符合 selfCheck 契约前提。

---

## 逐条 findings

### Critical
无。

### Important
1. **⚠️ Cannot verify from diff — 浏览器 selfCheck 未执行**。
   报告如实声明：分派子代理无 WebGL 上下文，`NS.shader.selfCheck()` 依赖 WebGL 编译无法运行。本次改动仅新增一个 float uniform（不新增 sampler），且我做静态 GLSL ES 1.00 逐行核对（`if`/`?:`/`texture2D`/`.a` swizzle/if 块内局部声明/标量构造 `vec4(0.0)` 均合法），预期可编译。但"片元编译/链接通过"这一验证项未以真实 WebGL 佐证，建议父代理在有浏览器环境跑一次「运行渲染自检」闭环确认（尤其确认 uRegionOn=0 空图路径不崩溃、uRegionOn=1 正常渲染）。**不阻塞通过，但属未闭环的验证项。**

### Minor
2. **uRegionHeight 对 id≥128 钳到 127**。`int(clamp(rid,0.0,127.0))` 使区域 id≥128 时读到 127 号高度槽；但 syncUniforms 仅填充 `r.id<128`，故实际取 0。为既有行为（region 上限 128），非本任务引入；报告"疑虑 2"已如实披露。若未来 region 数可能超 128，建议在 matRegion/高度索引处统一按 128 截断并文档化。
3. **matRegion 无 slot 上界钳制**。`int s=int(slot)` 后直接索引 `uMatLutBase[s]`（数组长度 8）。R11 已消除"空图 slot=255"这一触发路径，但若某区域 `material` 被写成 7..255（本任务 build 默认 0、T7 UI 约定 0..6），仍会越界。属**防御性缺口**，非本任务引入；建议 T7 在 onRegionMaterial 入口做 0..6 校验。
4. **applyRegionOp 的 locked 仅抑制撤销、不抑制改写**。`if (!r.locked) push history` 之后无条件 `r[field]=value`，即 locked 区域仍可被改（只是不可撤销）。此为 brief 逐字规格，**合规**，但语义上"锁定"通常应阻止编辑；建议 T7 接线时明确 locked 的交互意图（是否 UI 层禁用编辑控件）。
5. **"不派 subagent" 无法从 diff 判定**。过程约束无工件证据；报告自述在分派子代理环境执行（与"不派 subagent"约束不矛盾——该约束针对实现者向下再派）。以工件为准，此项标 ⚠️ 不结论。
6. **uRegionOn=0 时 idA / rc 仍有无条件采样**。片元 L463 `texture2D(uIdTex,…).a` 与 L480 `texture2D(uRegionColorTex,…)` 在门控分支外执行（读 WHITE 占位纹理），结果被 `uRegionOn>0.5` 丢弃，无越界、无副作用。仅少量冗余纹理读，非缺陷。
7. **R12 的 `r &&` 是对 brief 字面 `(id && r.visible)` 的防御性增强**。`rg.ids` 出现无对应 region 的 id（测试 id=300）时 `r` 为 undefined，直接 `r.visible` 会抛 TypeError；`r &&` 短路后按不可见（A=0）处理，与既有 `r ? r.material : 0` 风格一致。**方向正确、属 superset，无合规问题。**

---

## 关键核查结论（对应任务重点）

- **regionGraph=null → uRegionOn=0 是否彻底避开 slot=255 与染白**：是。rid/slot 三元归 0，颜色覆盖与描边读取被门控，高度不叠加；五处区域读取全部有 `uRegionOn>0.5` 保护，无遗漏路径（grep 全量核对 uIdTex/uRegionColorTex/regionIdAt/matRegion 的每一处调用点，均在 main 图案 Pass 或 heightAt 内且已门控；底板 Pass 在 L421 早退不触区域代码）。
- **R12 配对与误杀**：配对正确；NEAREST 采样（renderer.js setRegionTextures `SCALE_MODES.NEAREST`）使 idA 恒为 0.0/1.0 二元值，`<0.5` 阈值不会误杀可见区域或背景（`rid>0.5` 挡住 id=0），AA 边界无中间值、无误杀；区域边界为 texel 粒度硬边，属区域编辑固有属性。
- **applyRegionOp history/字段分支/handlers 映射**：locked 不记、同值早退、colorOverride/material/visible 重烘焙、heightOffset 经 sync() 走 uRegionHeight uniform、name/locked/z 不触纹理，全部正确；7 个 handler 字段映射逐一核对无误。
