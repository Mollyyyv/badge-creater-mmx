# Task 9 review — 导出一致性（选中/悬浮描边不导出）

## 判定

- **Spec 合规：通过** ✅
- **质量：通过** ✅

## Findings

1. **强制归零位置正确** — js/exporter.js 第 245–246 行在 NS.shader.syncUniforms(exportFilter.uniforms, ...)（243 行）之后、exportRenderer.render(...)（272 行）之前将 uSelectedId / uHoverId 强制为 0。中间仅有的写入是 247 行对 exportBaseFilter.uniforms 的 syncUniforms（另一 uniforms 对象）与 262–266 行的 forEach（只写 uViewScale/uViewOffset/uTime），均不触碰 exportFilter 的这两个量。渲染前恒为 0，成立。
2. **底板 Pass 确实不读取这两个量** — index.html 为单份着色器源码，由 uPass 分流：底板 Pass 在 387–422 行，图案 Pass 在 424–505 行。uSelectedId/uHoverId 的声明在 52–53 行（共享声明），但唯一读取在 493–494 行，位于图案 Pass 块内；底板 Pass 无任何引用。报告中的「信任假设」经核验成立。
3. **无其它改动** — review.pkg 的 diff 仅含 js/exporter.js 一个文件，+3 行（1 行注释 + 2 行赋值），符合 brief「只改 js/exporter.js」约束。
4. **语法检查** — 复核 node --check js/exporter.js，EXIT=0，通过。

## 备注（非阻断）

- exportBaseFilter.uniforms 的 uSelectedId/uHoverId 仍由共享 syncUniforms 按 state.selection 填充，未归零；因底板 shader 不读取，无影响。若日后底板 Pass 复用选中描边逻辑，需回头补此点（已在 report 疑虑中如实披露）。
