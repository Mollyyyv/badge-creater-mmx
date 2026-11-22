# Task 4 评审 — 片元逐区域材质 / 颜色 / 高度 / 选中描边

评审对象：提交 c488c40（diff -U12 见 task-4-review.pkg）
核对依据：task-4-brief.md（逐字 GLSL）+ 当前工作区实际源码（index.html / js/shader.js / js/renderer.js / js/exporter.js / js/regionize.js / js/region-fill.js / js/materials.js / js/main.js）

## 结论

- **Spec 合规：✅ 通过** — brief 七项全部正确落地；实现者 4 条偏离均为「修正 brief 自身缺陷」的必要偏离，且不违反全局约束。
- **质量：❌ 不通过** — 正常区域图路径（regionGraph 存在）GLSL 无 bug；但 WHITE 纹理路径（regionGraph=null，regionize.build 抛异常）存在 2 处 Critical 渲染回归（动态索引越界 + 全白），brief 已声明延至 T5，但在 T5 修复前该任务不可视为无风险关闭。

---

## A. Spec 合规（逐项）

### A1. createUniforms 新增 — ✅（含必要偏离 #1）
- 声明齐全：uRegionUvScale/uRegionUvOffset/uSelectedId/uHoverId/uMatLutBase[8]/uMatLutP0[8]/uMatLutP1[8]/uMatLutP2[8]/uRegionHeight[128]（shader.js L92-98）。
- brief 原文 `new Array(8).fill([0,0,0,0])` 产生「8 个引用同一数组」的嵌套数组，且 6 个 preset 经 push 后长度为 7 ≠ 8；`baseColor.map(v=>v/255)` 内层长度 3、P0/P1/P2 内层长度 4，非均匀。实现者改为扁平 `Float32Array(8*4)` + `Float32Array(128)` 原地 mutate，是 PixiJS 数组 uniform（`gl.uniform4fv/uniform1fv` 只接受扁平序列）下的唯一正确形态。**偏离合理且必要**。

### A2. syncUniforms 填充 LUT + 仿射 + 高度 + 选中 — ✅
- 仿射：`uvTransform(sdf, st.regionGraph)`（L228-232）。用 `st.regionGraph` 正确——id/覆盖贴图由 `regionize.idPixels/colorOverridePixels(state.regionGraph)` 生成，regionGraph 有 `.fit/.res`（1024² 内容取景），与 uvTransform 形参匹配。
- LUT：`KEYS = NS.materials.KEYS` 顺序 [copper..hologram]（L245-257），槽位 k=(i+1)*4，槽 1..6 ↔ 六预设；值全部取自 `NS.materials.PRESETS`，无硬编码。槽 0 / 槽 7 置零。
- 高度：`uRegionHeight.fill(0)` + `r.id < 128 → uRegionHeight[r.id] = r.heightOffset * s`（L258-263），与 brief 一致。
- 选中：`uSelectedId = (ids.size===1) ? Array.from(ids)[0] : 0`、`uHoverId = sel.hover || 0`（L264-266），与 brief 一致。

### A3. regionIdUv / regionIdAt — ✅（含必要偏离 #2）
- 解码 `floor(id.r*255+0.5) + floor(id.g*255+0.5)*256` 与 `regionize.idPixels`（R=id&255 低字节、G=(id>>8)&255 高字节）**逐字节一致**。+0.5 吸收 NEAREST 采样下 byte/255 的浮点误差，稳健。
- brief 要求放在 matShapeShade 之后，但 heightAt 会调用 regionIdAt → 前向引用，GLSL ES 1.00 编译失败。实现者前移到 layerUv 之后（index.html L185-189，heightAt L214 之前），并保留 `float texHeight(...);` 前向声明模式。**偏离必要且正确**。

### A4. matRegion — ✅
- `slot<0.5 → matShape()`（inherit 走全局标量 uniform）；否则 `int s=int(slot)` 索引 LUT。字段映射逐项核对正确：
  - baseColor=uMatLutBase[s].rgb，ambient/diffuse/specular=P1.xyz，shininess=P0.z，metallic=P0.x，roughness=P0.y，ior=P0.w，holoOn=P1.w，hueSpeed=P2.x，holoStrength=P2.y，metalFill=uLineMetalFill（与 matShape 一致）。与 LUT 打包（L249-256）完全对齐。

### A5. heightAt 末尾叠加区域高度 — ✅
- 位于 `hAbove = min(hAbove, uSlopeCap * m);` 之后、`return h + hAbove;` 之前（index.html L227-228）：`hAbove += uRegionHeight[int(clamp(rid,0.0,127.0))]`。与 brief 逐字一致。

### A6. main() 材质选择 + 颜色覆盖 + 选中描边 — ✅（含必要偏离 #3）
- 材质选择（L470-481）与 brief 一致：slot 解码 → matRegion(slot) → rc.a>0.5 覆盖基色 → 否则 slot<0.5 && uAlbedoOn 走 albedo 着色 → shade → mix paint。inherit 路径内联的 albedo 着色逻辑与 matShapeShade 逐句等价。
- 选中描边（L485-494）在 brief 基础上加 `uSelectedId>0.5 &&` / `uHoverId>0.5 &&` 门控（偏离 #3）：**修正了 brief 的 bug**（uSelectedId=0 时 brief 的 `rid==uSelectedId` 使背景/AA 边 rid=0 误判为选中，给整枚徽章外缘加橙色晕，直接违反「零区域编辑观感一致」）。门控后零选中零悬浮时 sel=hov=0，不触发描边。
- rid 只在 main() 声明一次（L463），无重复声明冲突。

### A7. R8 滤波修正 — ✅
- renderer.js（L327-340）与 exporter.js 的 uIdTex/uRegionColorTex 均由 LINEAR+ON → NEAREST+OFF；uSdfTex/uPaintTex/uAlbedoTex 保持 LINEAR+ON 未动。与 brief 一致。

---

## B. 任务质量（GLSL 逐项）

### B1. id 字节解码 floor(r*255+0.5) — ✅ 正确
- 与 idPixels 的 R=低字节/G=高字节完全对应；NEAREST+NPM 保证 byte/255 精确。+0.5 舍入正确。
- 【Minor】`precision mediump float` 下 16bit 结果最高 65535 超出 mediump 精确整数域（~1024），区域 id>1024 时 rid 会丢精度；但区域数实际 <128（uRegionHeight 上限），不构成现实风险。

### B2. slot 越界 — ❌ Critical（brief 原文缺陷，实现者未补上界钳制）
- matRegion 只做 `slot<0.5` 下界判断，无上界。正常路径 slot∈{0..6} 安全；槽 7（备用）读零 LUT（黑材质，非越界但语义存疑）；槽 8..255 越界。
- 唯一现实触发源 = uIdTex=WHITE（见 B3）。

### B3. uIdTex=WHITE 时 slot=255 读 uMatLutBase[255] 越界 — ❌ Critical（已延 T5）
- regionGraph=null（`regionize.build` 抛异常，main.js L633-635 捕获后继续渲染，且 L632 的 applyRegionTextures 未执行 → uIdTex 保持 init 的 WHITE）时，B 通道=1.0 → slot=255 → `int s=255` → 动态索引 `uMatLutBase[255]`（数组大小 8）越界。GLSL ES 动态越界索引是未定义行为（多数驱动回 0，不保证）。同时 uMatLutP0/P1/P2[255] 一并越界，shade 的 metallic/roughness 等全部拿到垃圾值。
- 该路径在 T4 前不存在（旧 shader 只声明不采样 uIdTex），T4 引入回归。brief §6 明确「loadSvg catch 复位纹理留 T5」，故实现者不改 main.js 属合规，但缺陷真实存在。

### B4. uRegionColorTex=WHITE 时 rc.a>0.5 全白 — ❌ Critical（已延 T5）
- 同 B3 条件：uRegionColorTex=WHITE → rc.a=1.0 → `mt.baseColor = rc.rgb = (1,1,1)` 纯白。与 B3 叠加，徽章整片渲染成白色团块（baseColor 白 + 光照参数垃圾）。这是最显眼的回归。
- 注意：regionGraph **存在但无覆盖色**时**不触发**——`colorOverridePixels` 恒返回合法纹理（无覆盖时全 0、A=0），不会回落到 WHITE。WHITE 仅出现在 regionGraph=null。

### B5. rid == uSelectedId 浮点判等 — ✅ 可接受（Minor 脆弱）
- brief 原文 `rid == uSelectedId` 无门控是 bug（B/A6 已述，偏离 #3 修复）。
- 门控后剩余的 `rid == uSelectedId`：rid 与 uSelectedId 均为 mediump float 上精确的小整数（<128），判等可靠。仅当区域 id>1024 时才可能失效（现实不会发生）。建议未来用 `abs(rid-uSelectedId)<0.5` 更稳（非必须）。

### B6. 动态索引 uniform 数组 — ✅ 合法
- GLSL ES 1.00 允许对非 sampler 的 uniform 数组（vec4[8]/float[128]）做动态索引（仅 sampler 数组要求 constant-index）。`uMatLutBase[s]`、`uRegionHeight[int(clamp(...))]` 均合法。
- 但动态索引**越界**（B3 的 s=255）即未定义行为——合法语法 + 非法索引 = 仍属 bug。
- 【Minor】片元 uniform 向量总量 ~90 vec4（数组 64 + 标量 ~30），超出 WebGL1 最低限（16）及部分低端（64），桌面端（224+）安全；brief 已备纹理 LUT 回退方案但未启用（真机报错再切）。⚠️ 未真机 selfCheck，编译/链接与 PixiJS 数组 uniform 上传正确性均**无法从 diff 判定**（见 ⚠️ 汇总）。

### B7. heightAt 里 regionIdAt 前向引用 — ✅ 已修复
- 见 A3（偏离 #2）。函数定义顺序 regionIdUv/regionIdAt → texHeight 前向声明 → heightAt → matShape → matRegion → shade → main，全程无前向引用。

---

## 实现者 4 条偏离合理性判定

1. **数组 uniform 改扁平 Float32Array**（偏离 #1）— ✅ 合理且必要。brief 嵌套数组在 PixiJS 会被 ToNumber 转 NaN，扁平是唯一正确上传方式，且满足全局约束「经 PixiJS 正确上传」。
2. **regionIdAt 前移**（偏离 #2）— ✅ 合理且必要。按 brief 原位置必编译失败（前向引用）。
3. **选中/悬浮描边加 id>0 门控**（偏离 #3）— ✅ 合理且必要。修复 brief 的「无选中时整徽章橙色晕」bug，保住「零区域编辑观感一致」约束。
4. **uIdTex=WHITE 越界留 T5**（偏离 #4）— ✅ 合理（brief §6 明确不改 main.js、复位纹理留 T5），但**遗留 2 处 Critical**（B3/B4），T5 前不可视作已闭环。

---

## ⚠️ Cannot verify from diff

1. **PixiJS 数组 uniform 上传正确性**：`Float32Array(8*4)/Float32Array(128)` 是否被 PixiJS 7 正确识别为 vec4[8]/float[128] 并走 uniform4fv/uniform1fv，需真机 `NS.shader.selfCheck()` + 渲染一帧确认。报告已明示未能真机运行（headless 沙箱禁止捕获子进程 stdout），只做了静态配平/顺序/预算估算。扁平方案本身正确，但运行时行为未验证。
2. **编译/链接**：报告称括号配平 0、函数顺序已核对，但「编译成功」本身未执行。动态索引 + 数组 uniform 组合在个别驱动有兼容风险，未实测。
3. **零区域编辑「观感完全一致」**：逻辑上等价（matRegion(0)=matShape() 且内联 albedo 着色与 matShapeShade 逐句一致），但未真机像素级比对。

---

## 结论重申
- **Spec：✅ 通过**（七项全对，偏离均属必要修正）。
- **质量：❌ 不通过**（B3/B4 两处 Critical，regionGraph=null 白屏回归，已延 T5 未闭环；正常区域图路径无 bug，实现质量高）。
