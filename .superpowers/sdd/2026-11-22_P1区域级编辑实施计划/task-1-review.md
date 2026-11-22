# Task 1 review — regionize 模块（颜色量化 + 连通域 + kind/层级）

评审对象：commit `8e59073`（`feat(region): add regionize color-connected-components graph`）
评审输入：task-1-brief.md / task-1-report.md / task-1-review.pkg
补充验证：实读 js/regionize.js、test-region.cjs、region-fill.js、sdf.js、albedo.js、test-shims.cjs、test-base-sdf.cjs；实跑 `node test-region.cjs` → 退出码 0，输出「✔ 全部 63 项通过」（与报告一致）。

---

## 结论

- **Spec：✅ 合规**（导出契约、Region 结构、常量、算法逐字满足；无实质性 YAGNI 多余实现；4 处 brief 未写明的阈值/命名由实现者落地并已披露，属合理填补而非违约）
- **质量：通过**（代码清晰、内存纪律好、无 PixiJS/npm 依赖、未改任何现有渲染代码；测试为真实断言且实跑全绿，无 Critical/Important bug）

---

## A. Spec 合规 findings

- **[无级 / 确认合规] 导出契约逐字一致。** `NS.regionize = { build, regionAt, idPixels, colorOverridePixels, RES, MIN_AREA, MAX_COLORS, _test }`，`_test` 恰好 7 个纯函数 `quantize/components/kindOf/parentOf/regionAt/idPixels/colorOverridePixels`，与 brief 逐一对应（quantize/components/kindOf/parentOf 只进 `_test`，与 brief 一致）。Region 结构 15 字段全齐（id/name/kind/color/colorOverride/material/heightOffset/visible/locked/z/bbox/areaPx/parentId），类型对：bbox 为 1024² 区域图坐标数组、parentId 为 null|id。常量 RES=1024、PAD=0.03、MAX_COLORS=12、MIN_AREA=24 数值精确；额外常量 ALPHA_MIN=20（=brief 的 alpha>20 阈值）、STROKE_ASPECT=0.12（=brief 的 0.12）属合理具名，不算多余。

- **[Minor] `colorOverridePixels` 在 colorOverride 已设时把覆盖色写入 R/G/B**，超出 brief 契约「A=255 表示已设，否则全 0」的字面范围（brief 只规定 A 通道语义，未规定 RGB 内容）。写覆盖色合理且大概率是贴图本意，测试也断言了 RGB，但属对字面契约的轻微外扩。**附带缺陷**：`NS.regionFill.hexToRgb(r.colorOverride)` 无空值防护——若 colorOverride 为真值但非法字符串（hexToRgb 返回 null），`c[0]` 抛 TypeError。建议 `const c = ...; if (c) {...}`。

- **[Minor] `name` 为自动生成默认名**（`填充 1` / `描边 2` / `文字 3` / `外框 4`），非 brief 示例 `'书页'`。brief 的 `'书页'` 显系示例值，自动命名可接受，但需确认「区域名」的预期默认语义（是否要用户可编辑、是否要含 kind 前缀）。

- **[Minor] `build()` 新增 `rasterTextCoverage`（canvas、浏览器专属）**，不在 brief 第 1 步的显式伪代码内。但 kindOf 的「文字 entry 覆盖像素→text」必须有文字掩膜才能落地，brief 未写「怎么得到」，故这属必要填补而非 YAGNI；报告 #6 已披露。仅供父级确认该浏览器端文字掩膜属本任务范围（严格说它在本任务「不改渲染代码」约束内，因为它是新增、未触碰既有渲染代码）。

- **[Minor] kindOf 两处阈值 brief 未写明，实现者落地并披露。** ①「面积较小」→ `comp.area < maxArea`（非最大区）；②「含中心」→ 固定 `(512,512)`（区域图中心，与 fitTransform 内容居中取景同源）。两者均与 brief 字面不冲突、均单点可改，但属「猜测」，报告 #1/#2 已自认，建议回看 00-master 确认外框判定是否应为内容质心而非画布中心。

- **[无级 / 确认合规] 区域数上限 120。** brief 明确「本任务仅记录 count，不做提示」；实现仅在 build 返回 `count`，未做上限判断或告警，符合要求。

- **[无级 / 无 YAGNI] 无多余实现。** 额外导出 RES/MIN_AREA/MAX_COLORS 与 region-fill 导出 RES/MIN_AREA 的既有模式一致；`{x:0,y:0,w:240,h:240}` 三级回退与 region-fill/sdf 一致。未引入任何 npm 依赖、无 PixiJS 引用；diff 仅新增 2 文件、0 处修改既有文件，符合「不改任何渲染代码」。

## B. 任务质量 findings

- **[无级 / 通过] 测试为真实断言、非恒真/非空断言。** 63 条断言均校验具体值（palette 长度、纯色逐像素精确、上限钳制=12、bbox 精确、碎屑面积/并集 bbox、idPixels 16bit 拆分 R=44/G=1、材质槽、A 掩膜、colorOverridePixels 仅 override 处 A=255 等）。已实跑 `node test-region.cjs`：退出码 0、「✔ 全部 63 项通过」，与报告原文一致。测试照 brief R2 只测纯函数、不测 build()（导出契约仅 `typeof === 'function'`，不调用）。

- **[Minor] `assertNear` 定义但从未使用**（自 test-base-sdf 骨架照抄的死代码），本文件 63 条断言全走 `assert`。仅洁癖问题。

- **[Minor] `toHex` 使用 `String.prototype.padStart`（ES2017）**，比兄弟文件（region-fill/sdf 用手动移位）略现代；仅 build 调用、Node 测试不触达，浏览器环境无碍。风格一致性小瑕疵。

- **[Minor] `rasterTextCoverage` 未跳过 `fillColor === 'none'` 的文本**（albedo.rasterize 会 `continue` 跳过）。实际无害：fill=none 的文本不产生 albedo/coverage 像素 → 无区域可归属 textArea；但与 albedo 文本分支不一致，建议对齐。

- **[⚠️ Cannot verify from diff] `build()` 与 `rasterTextCoverage` 的端到端正确性**（真实 SVG 的 region 结构、kind/frame/stroke 推断、fit/viewBox、文字掩膜与 albedo 逐像素对齐）在 Node 中完全未跑，报告 #4 亦自认。无法仅凭 diff 判定 build 对真实图案输出是否正确。

- **[⚠️ Cannot verify from diff] 浏览器侧接入**：regionize.js 是否已加入 test.html / 运行时的脚本加载顺序（保证运行时 `NS.sdf`/`NS.albedo`/`NS.regionFill` 先于 regionize 就绪），diff 未体现。Node 测试按固定顺序加载，浏览器加载链需另验。

- **[无级 / 通过] 命名、结构、注释与内存纪律**。函数名与 brief 一致；BFS 复用单一 Int32Array 队列、打包 24bit 像素降内存、两遍法（先临时编号再统一 remap）与 region-fill 同思路；quantize/components/parentOf 边界（空输入、无同色大分量、相同 bbox 不互父）均有防护或测试覆盖。未发现 Critical/Important 级 bug。
