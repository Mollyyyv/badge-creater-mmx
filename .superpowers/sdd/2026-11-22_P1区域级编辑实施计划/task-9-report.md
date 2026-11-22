# Task 9 report — 导出一致性（选中/悬浮描边不导出）

## 状态
完成。

## 提交 hash
f044f843e634cec3005d42e6909a53959af8b66e
（提交信息：fix(region): exclude selection outline from export，改动 1 文件 +3 行）

## node --check 结果
通过，退出码 0（`node --check js/exporter.js` → EXIT=0，无报错）。

## 导出一致性核对结论
- 选中/悬浮描边已排除：在 exportPng 中，`NS.shader.syncUniforms(exportFilter.uniforms, ...)`（图案 filter，第 243 行）之后立即强制 `exportFilter.uniforms.uSelectedId = 0` 与 `exportFilter.uniforms.uHoverId = 0`（第 245–246 行），且后续 `exportBaseFilter` 的 syncUniforms（第 247 行）作用在另一 uniforms 对象上、相机 forEach 仅写 uViewScale/uViewOffset/uTime，均不会再触碰 exportFilter 的 uSelectedId/uHoverId；render 在第 272 行执行，故渲染前两值恒为 0，导出 PNG 不带橙色选中/悬浮描边。
- 区域 id / 颜色覆盖纹理：由 T3 在导出端上传（1024² 区域图，NEAREST + MIPMAP OFF + NPM 直通），uvTransform 由共享 syncUniforms 按导出 `out.fit` 计算，与预览同公式 → 无串色。
- 逐区域材质 LUT / 高度 uRegionHeight：经共享 syncUniforms 传入 exportFilter.uniforms → 导出与预览一致。

## 疑虑
- 本次仅按 brief 覆盖 exportFilter（图案 Pass）；exportBaseFilter 的 uSelectedId/uHoverId 仍由共享 syncUniforms 按 state.selection 填充。据 brief 说明这两个量只影响图案 Pass（底板 shader 不读取），故底板不覆盖不影响结果，但这是对「底板 shader 不读取 uSelectedId/uHoverId」的信任假设，未在本任务范围内对 shader 源码做逐行核验。
- 仓库存在未跟踪目录 `.superpowers/`（SDD 计划与报告），未纳入本次提交（仅按要求提交 js/exporter.js）。
