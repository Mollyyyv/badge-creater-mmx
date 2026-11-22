# Task 9 brief — 导出一致性（选中/悬浮描边不导出）

P1 第 9 个任务：修一个导出缺陷——导出 PNG 不应带选中/悬浮描边，并核对逐区域参数导出一致。

## 1. js/exporter.js（唯一改动）
在 exportPng 里，`NS.shader.syncUniforms(exportFilter.uniforms, state, out, {...})`（图案 filter 那一次）之后，立即强制：
```js
exportFilter.uniforms.uSelectedId = 0;
exportFilter.uniforms.uHoverId = 0;
```
（否则用户选中区域时，导出的 PNG 会带上橙色选中描边，与「所见即所得」冲突。）

## 2. 导出一致性核对（不写代码，只在报告陈述）
- 区域 id / 颜色覆盖纹理在导出端由 T3 上传（1024² 区域图），T4 已改 NEAREST+OFF；uvTransform 由共享 syncUniforms 按导出 `out.fit` 计算，与预览同公式 → 无串色。
- 逐区域材质 LUT / 高度 `uRegionHeight` 经共享 syncUniforms 传入 exportFilter.uniforms → 导出与预览一致。

## 验证
- `node --check js/exporter.js` 通过。
- 静态：确认 uSelectedId/uHoverId 在 render 之前被强制为 0（render 在 syncUniforms 之后执行）。

## 约束
- 不派 subagent；不改 EDT/SDF；只改 js/exporter.js。

## 报告契约
完整报告写 C:\Users\mumuxi\Desktop\徽章生成器-伪3D\.superpowers\sdd\2026-11-22_P1区域级编辑实施计划\task-9-report.md；返回只含：状态、提交 hash、node --check 结果、导出一致性核对结论、疑虑。
