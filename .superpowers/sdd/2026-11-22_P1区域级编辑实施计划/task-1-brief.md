# Task 1 brief — regionize 模块（颜色量化 + 连通域 + kind/层级）

你在实现「徽章生成器-伪3D」的 P1 区域级编辑第一块：一个纯函数模块 js/regionize.js，把导入 SVG 的彩色栅格识别成「区域图」。本任务只写这个模块 + Node 单测，不改任何渲染代码。

## 模块契约（必须逐字遵守）

命名空间 `window.Badge`，IIFE，ES5 风格（与仓库其它 js 一致，见 js/region-fill.js）。

导出：
- `NS.regionize.build(parsed, geom) -> { res, ids:Int32Array, regions, count, fit, viewBox }`
- `NS.regionize.regionAt(rg, u, v) -> id`（越界返回 0）
- `NS.regionize.idPixels(rg) -> { pixels:Uint8Array, res }`（R+G=id 16bit，B=材质槽，A=id?255:0）
- `NS.regionize.colorOverridePixels(rg) -> { pixels, res }`（A=255 表示 colorOverride 已设，否则全 0）
- `NS.regionize._test = { quantize, components, kindOf, parentOf, regionAt, idPixels, colorOverridePixels }`

常量：RES=1024，PAD=0.03，MAX_COLORS=12，MIN_AREA=24。

Region 结构（regions[i]，id = i+1）：
```
{ id, name:'书页', kind:'fill'|'stroke'|'text'|'frame', color:'#rrggbb',
  colorOverride:null, material:0, heightOffset:0, visible:true, locked:false,
  z:number, bbox:[x0,y0,x1,y1]（1024² 区域图坐标）, areaPx:number, parentId:null|id }
```

## 算法（核心）

1. `build`：vb = geom.allBBox 用 `NS.sdf.bboxToViewBox`（回退 parsed.viewBox）；pad=max(8,round(1024*0.03))；fit=`NS.sdf.fitTransform(vb,1024,1024,pad)`；albedo=`NS.albedo.rasterize(parsed.entries, fit, 1024)`；coverage[i]=albedo[4i+3]>20。
2. `quantize(albedo, maxColors)`：对非透明像素做中位切分（沿最大跨度通道按中位数二分，直到桶数=maxColors，每桶均值作代表色），返回 `{ palette:[[r,g,b]...], index:Int8Array(n) }`（index[i]=代表色号，透明=0）。
3. `components(index, coverage, w, h, minArea)`：4 邻域 BFS，相邻同 index 才连通；返回 `{ ids:Int32Array, comps:[{cidx,area,bbox}] }`；area<minArea 的分量并入最近同色大分量（或丢弃），重映射 1..count。
4. `kindOf`：文字 entry 覆盖像素→'text'；bbox 短边/长边<0.12 且面积较小→'stroke'；面积占比最大且含中心→'frame'；其余→'fill'。`parentOf`：region B 的 bbox 被 A 完全包含→B.parentId=A.id。`zOf`：stroke/text > fill。
5. color = palette 代表色转 '#rrggbb'。

## 你消费的接口（已存在，勿改）

- `NS.sdf.fitTransform(vb,W,H,pad)` → {a,b,c,d,e,f,scale,tx,ty}
- `NS.sdf.bboxToViewBox([x0,y0,x1,y1])` → {x,y,w,h}
- `NS.albedo.rasterize(entries, fit, N)` → Uint8Array RGBA8（需真实 canvas，浏览器专属）
- `NS.regionFill.hexToRgb('#rrggbb')` → [r,g,b]

## Node 测试（R2 裁定，务必遵守）

`test-region.cjs` **不测 build()**（build 依赖 albedo.rasterize 的 canvas，Node 无 document）。只测纯函数 `quantize/components/kindOf/parentOf/regionAt/idPixels/colorOverridePixels`，用合成 albedo Uint8Array 与合成 region 对象。

测试骨架照 `test-base-sdf.cjs` 顶部写法：`require('./test-shims.cjs')`，再用 `fs.readFileSync + vm.runInThisContext` 加载 `matrix/parse-svg-path/svg-path-contours/svg-parser/sdf/region-fill/regionize`，`const B = globalThis.Badge; const T = B.regionize._test;`，断言 + `test()` 辅助函数照抄。

覆盖：量化≤12 色；同色不并、异色不并；碎屑丢弃/合并；bbox 正确；regionAt 边界；idPixels 的 id/材质槽/alpha 编码；colorOverridePixels 只在 colorOverride 处 A=255。退出码 0=全绿。

## 全局约束

- 纯函数，不引入 PixiJS、不引入任何 npm 依赖、不碰渲染代码。
- 区域 id 图固定 1024² + 内容包围盒取景。
- 区域数上限 120（>120 提示，本任务仅记录 count，不做提示）。

## 完成报告契约

把完整报告写到 `C:\Users\mumuxi\Desktop\徽章生成器-伪3D\.superpowers\sdd\2026-11-22_P1区域级编辑实施计划\task-1-report.md`。返回内容只包含：状态（DONE / DONE_WITH_CONCERNS / NEEDS_CONTEXT / BLOCKED）、提交 hash、一行测试结果（`node test-region.cjs` 输出）、以及疑虑/阻塞点。
