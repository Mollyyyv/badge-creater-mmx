# Task 4 报告 — 片元逐区域材质 / 颜色 / 高度 / 选中描边

## 状态
完成。

## 提交 hash
c488c40（分支 p0可落地改动之后重新改填色功能）
提交信息：feat(region): per-region material/color/height in fragment shader
改动文件：index.html、js/shader.js、js/renderer.js、js/exporter.js（+127 / -7）

## node --check 结果
- node --check js/shader.js → exit 0
- node --check js/renderer.js → exit 0
- node --check js/exporter.js → exit 0

## selfCheck 结果
未能真机运行 NS.shader.selfCheck()（本会话无浏览器渲染环境；尝试 headless Edge 因沙箱
禁止捕获子进程 stdout（named-pipe / Start-Process -RedirectStandardOutput 被拒，spawnSync 返回
0x80000003）而无法拿到输出）。已做替代校验：
- GLSL 括号/花括号/方括号配平（0，全程非负）。
- 函数定义顺序核对：regionIdUv/regionIdAt 已置于 heightAt 之前（避免 GLSL ES 1.00 前向引用编译错误），
  matRegion 置于 matShapeShade 之后、shade 之前（依赖 matShape）。
- 片元 uniform 分量估算约 90 vec4，桌面端 MAX_FRAGMENT_UNIFORM_VECTORS（通常 224+）内。
**需真机/浏览器执行 NS.shader.selfCheck() 确认编译链接通过。**

## 疑虑（含相对 brief 的必要偏离）
1. **PixiJS 数组 uniform 必须扁平**（关键偏离）：brief 的 `u.uMatLutBase = [[0,0,0,0]] + push(...)`
   会产生「嵌套且内层长度不一」的数组，且长度为 7（1+6）而非 shader 声明的 8。经读 vendor/pixi-7.4.2.min.js
   确认：数组 uniform 走 `gl.uniform4fv(location, v)` / `gl.uniform1fv(location, v)`，直接把 JS 值当扁平序列上传，
   嵌套数组会被 ToNumber 转 NaN。故改为扁平 Float32Array(8*4) / Float32Array(128)，并原地 mutate 元素（符合
   brief「原地 mutate」的回退建议，也避免长度不匹配）。
2. **regionIdAt 前移**：brief 要求把采样函数放 matShapeShade 之后，但 heightAt 会调用 regionIdAt，
   若按原位置会前向引用编译失败；已把 regionIdUv/regionIdAt 前移到 layerUv 之后（heightAt 之前），
   matRegion 仍按 brief 放在 matShapeShade 之后。
3. **选中/悬浮描边加了 id>0 门控**：brief 原文 `sel = (rid == uSelectedId)`。区域 id 为 1 基，
   无选中时 uSelectedId=0，而「非区域像素」（区域 AA 边、背景）rid 也=0，会误判为选中 → 无选中时给所有
   区域边缘加橙色晕（违反「零区域编辑观感一致」）。已改为 `(uSelectedId > 0.5 && rid == uSelectedId)`（hover 同理）。
4. **uIdTex=WHITE 时 slot=255 越界**：regionize.build 抛异常时 regionGraph 为 null、uIdTex 保持 WHITE，
   `matRegion(255)` 会越界读 uMatLutBase[255]。brief 明确「loadSvg catch 复位纹理留 T5」，故本任务未改 main.js，
   留待 T5 处理；越界读在多数驱动返回 0（黑材质），不崩溃。
5. R8 已按要求完成：仅 uIdTex/uRegionColorTex 改 NEAREST/OFF，uSdfTex/uPaintTex/uAlbedoTex 保持 LINEAR/ON。
6. 未派 subagent；未改 EDT/SDF；材质 LUT 值全部来自 NS.materials.PRESETS（不硬编码）；inherit 槽（slot<0.5）
   走 matShape() 全局路径，零区域编辑（全 inherit + 无 colorOverride）时与改动前等价（matShapeShade 路径一致）。
