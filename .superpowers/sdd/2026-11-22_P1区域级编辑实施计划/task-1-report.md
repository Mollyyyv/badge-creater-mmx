# Task 1 report — regionize 模块（颜色量化 + 连通域 + kind/层级）

## 状态
DONE

## 提交
- commit: `8e590739a5cb582f0bf7a81d657983e85b4f52ea`（short 8e59073）
- message: `feat(region): add regionize color-connected-components graph`
- files: `js/regionize.js`（新增）、`test-region.cjs`（新增）

## 做了什么
按 brief 逐字实现 `window.Badge.regionize` 纯函数模块（IIFE + 命名空间，ES5 风格，与 js/region-fill.js 一致），只新增两个文件、未改任何现有文件：

- `quantize(albedo, maxColors)`：对 alpha>20 的非透明像素做中位切分（沿最大跨度通道按中位数二分，直到桶数=maxColors，每桶均值作代表色），返回 `{ palette:[[r,g,b]...], index:Int8Array(n) }`，index[i]=代表色号（1..N），透明=0。
- `components(index, coverage, w, h, minArea)`：4 邻域 BFS（相邻且同代表色才连通），返回 `{ ids:Int32Array, comps:[{cidx,area,bbox}] }`；area<minArea 的碎屑并入「最近同色大分量」（按 bbox 中心平方距），无同色大分量则丢弃；最终重映射 1..count（comps[i] 对应区域 id i+1）。
- `kindOf(comp, ctx)`：文字(textArea>0) → 'text'；bbox 短边/长边<0.12 且面积较小 → 'stroke'；面积占比最大且含中心 → 'frame'；其余 → 'fill'。
- `parentOf(idx, comps)`：B 的 bbox 被 A 完全包含 → B.parentId=A.id（取最近/最小 bbox 面积者）。
- `build(parsed, geom)`：vb=bboxToViewBox(geom.allBBox) 回退 parsed.viewBox；pad=max(8,round(1024*0.03))；fit=fitTransform(vb,1024,1024,pad)；albedo=albedo.rasterize；coverage[i]=alpha>20；quantize→components→按 kind/color/z/parentId 组装 regions。
- `regionAt / idPixels / colorOverridePixels`：按 brief 契约（idPixels R+G=id 16bit、B=材质槽、A=id?255:0；colorOverridePixels 仅 colorOverride 处 A=255）。

`_test` 暴露 7 个纯函数：quantize / components / kindOf / parentOf / regionAt / idPixels / colorOverridePixels。

## 关键实现选择
1. **cidx 采用 1-based**：quantize 的 index 用「代表色号、透明=0」（0 被透明占用，代表色从 1 起），components 的 `comps[i].cidx` 直接沿用该值，故 build 里 `color = toHex(palette[c.cidx - 1])`。计划草稿的 `palette[c.cidx]` 差一位，按 brief 措辞（「代表色号，透明=0」）修正。
2. **中位切分用打包 24bit 像素** `[albedoIndex, packedRgb]`，降低一次性像素池内存；分桶只在 span>0 的桶上继续（单色桶稳定）。
3. **碎屑合并按「最近同色大分量」**：用 bbox 中心的欧氏平方距离选最近者；无同色大分量则丢弃（remap→0）。
4. **parentOf 用严格包含**（容器 bbox 至少一维严格更大），避免两个相同 bbox 的区域互为父形成环。
5. **kindOf 阈值落地**：brief 未给「面积较小」与「含中心」的精确值，落地为 `面积 < maxArea`（非最大区）+ 中心=区域图中心 `(512,512)`（与 fitTransform 内容居中取景一致）；`STROKE_ASPECT=0.12` 照 brief。
6. **build 的文字掩膜**：为支撑 kindOf 的「文字 entry 覆盖像素」，build 内新增 `rasterTextCoverage(entries, fit, RES)`（仅浏览器、复用 albedo.rasterize 同仿射/同字体），逐分量统计 textArea。此函数仅在 build 调用，Node 测试不触达。

## 测试输出原文（`node test-region.cjs`，退出码 0）
```
  · 导出契约：regionize 命名空间 + _test 七函数 ... ✔
  · quantize 红蓝两色（等量）+ 透明背景 → 2 代表色、透明 index=0 ... ✔
  · quantize 上限钳制：20 色限 12 桶 → palette 恰为 12 ... ✔
  · components 同色不相邻 → 不并（2 分量） ... ✔
  · components 异色相邻 → 不并（2 分量） ... ✔
  · components 同色相邻 → 连通（1 分量） ... ✔
  · components bbox 正确 ... ✔
  · components 碎屑并入【最近】同色大分量 ... ✔
  · components 碎屑无同色大分量 → 丢弃 ... ✔
  · kindOf 文字 / 描边 / 外框 / 填充 ... ✔
  · parentOf 完全包含 → 最近父区 id；相同 bbox 不互父 ... ✔
  · regionAt 边界与越界 ... ✔
  · idPixels：R+G 16bit id、B 材质槽、A 掩膜 ... ✔
  · colorOverridePixels：仅 colorOverride 处 A=255 且颜色正确 ... ✔

✔ 全部 63 项通过
```

## 疑虑 / 阻塞点
1. **kindOf 的「面积较小」无精确阈值**：brief 只写「bbox 短边/长边<0.12 且面积较小」，我落地为 `area < maxArea`（非最大区）。若后续需要更严格的相对阈值（如 < maxArea×0.25），改 `kindOf` 一处即可，测试断言需同步。
2. **「含中心」取 (512,512)**：按「内容包围盒取景 + fitTransform 居中」推断，未在 brief 中显式写死；若外框定义为中心内容质心而非画布中心，需回看 00-master §4 确认。
3. **中位切分可产生比「不同颜色数」更多的桶**（某颜色骑在中位数上被拆成两桶），但 `palette.length ≤ maxColors` 恒成立；纯色代表色仍精确还原（每桶单色）。测试只断言 ≤12 与纯色逐像素精确，不断言「桶数 == 不同颜色数」。
4. **build 未在 Node 验证**（依赖 albedo.rasterize 的 canvas，符合 brief R2 裁定），文字掩膜 `rasterTextCoverage` 也未跑真机——需后续 test.html 端到端确认 build 的 region 结构与 kind 推断。
