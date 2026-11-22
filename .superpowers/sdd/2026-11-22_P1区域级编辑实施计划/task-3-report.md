# Task 3 报告 — 区域贴图声明与上传（uIdTex + uRegionColorTex）

## 状态
完成。已按 task-3-brief 逐字落实 4 处改动，未改 EDT/SDF 算法，片元仅新增两个 sampler 声明（未写任何采样/材质逻辑）：

- index.html：补 script src=js/regionize.js（region-fill.js 之后、materials.js 之前）；片元 uniform 区（uPaintTex 附近）新增 uIdTex / uRegionColorTex 两个 sampler 声明。
- js/renderer.js：顶部新增 regionIdTexture / regionColorTexture 模块变量；init() 中 uPaintTex 同一处把两个 uniform 初始化为 PIXI.Texture.WHITE；新增 setRegionTextures(idOut, colorOut)（完全仿照 setPaint：destroy 旧纹理 → fromBuffer(NPM) → 赋 uniform，无则 WHITE）；挂到 NS.renderer 导出。
- js/exporter.js：顶部新增 exportRegionIdTexture / exportRegionColorTexture；ensureExportRenderer() 中 pattern/base uniforms 初始化 uIdTex/uRegionColorTex = WHITE；exportPng() 在 uPaintTex 上传后按 state.regionGraph 上传两张 NPM 独立纹理并赋 exportFilter.uniforms。
- js/main.js：新增 applyRegionTextures() helper（rg 为空时传 null → 白纹理）；loadSvg() 在 regionize.build 成功后（try 内、rebuildSdf 前）调用；onClearSvg() 在清空 regionGraph 后调用。

## 提交 hash
4b797de9ac1889813f150a54121ae364901ecea4
（feat(region): upload uIdTex and region color texture，4 files changed, 62 insertions(+), 1 deletion(-)）

## node --check 结果
通过。node --check js/main.js js/renderer.js js/exporter.js 退出码 0（$LASTEXITCODE=0，无 stderr）；三文件逐文件 node --check 也均为退出码 0。

## 浏览器自检结果
未执行（真机自检）：本子代理运行环境仅有 Node/pwsh，无浏览器与 WebGL 上下文，无法打开 index.html 验证控制台与 NS.shader.selfCheck()。
静态核对结论（供真机参考，预期通过）：
- 两个 sampler 声明位于片元全局 uniform 区（uPaintTex 之后、main() 之前），GLSL ES 1.00 语法合法；
- 本任务未对 uIdTex/uRegionColorTex 采样，编译器会将未使用 uniform 优化为 inactive，不占 sampler 单元，不触发 selfCheck 的 sampler 超限；
- selfCheck 仅校验编译/链接状态，逻辑未变，预期通过。
请父代理在真实浏览器打开 index.html 复核「无控制台报错 + 着色器自检通过」。

## 疑虑
1. 浏览器真机自检无法在本环境执行，需人工/父代理复核（T3 只要求「无报错 + 上传路径正确」）。
2. loadSvg 中 applyRegionTextures() 按 brief 放在 try/catch 内：若 NS.regionize.build 抛错，regionGraph 保持 null 且不会回落白纹理，旧的 id/覆盖色纹理理论上会残留；T3 无采样逻辑故无可观察影响，onClearSvg 已显式回落白纹理。是否需在 catch 分支也复位白纹理，可由父代理/T4 定夺。
3. exporter 端按 brief 仅给 exportFilter.uniforms 赋 uIdTex/uRegionColorTex，exportBaseFilter 保持 WHITE；底板 Pass（uPass=0）不采样这两张纹理，不影响当前功能。
