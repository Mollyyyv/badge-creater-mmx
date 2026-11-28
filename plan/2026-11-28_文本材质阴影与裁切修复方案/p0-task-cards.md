# P0 任务卡（可直接开工）

> 执行顺序：P0-0（契约冻结，先做）→ P0-1（材质，可并行 P0-3/P0-4）→ P0-2（阴影，依赖 P0-1）→ P0-3（边界）→ P0-4（裁切）。
> 每卡：根因 → 改动文件 → 步骤 → 验收 → 风险。DoD 见总册 §9.1。

---

## P0-0 通道契约冻结 + 基线登记（先做）

**目标**：冻结 atlas 通道契约（D2）+ 登记性能/像素基线。
**根因**：`test-text-atlas-contract.cjs:67` 把「B=255」当正确，锁死了 bug；必须同步改契约，否则 P0-1 会被旧测试拦住。
**改动文件**：

| 文件 | 改动 |
| --- | --- |
| `test-text-atlas-contract.cjs` | 断言改为 B=距离、G=覆盖、A 解包 slot 干净、距离随 EDT 变化（变异系数 >0.3） |
| `scripts/fixtures/text-light.json` | 登记 4 个基准 fixture（B1 材质/B2 阴影/B3 边界/B4 裁切） |

**步骤**：1) 改测试断言；2) 跑 `node test-text-atlas-contract.cjs` 确认**先失败**；3) 登记基线。
**验收**：测试当前失败（证明契约未实现）；基线已登记。
**风险**：低。

---

## P0-1 文本材质闭环（问题 1）

**目标**：距离/覆盖/槽位三通道契约修复 + 基色门控 + heightOffset，实现 A1/A2。
**根因**：`js/text-bake.js:671` 写 B=255（距离丢失）；`index.html:630-632` `textCoverAt` 读 `.a`（打包位）；`index.html:636` `textSlotAt` 的 `+0.5` 进位；`index.html:647` 基色无条件覆盖；`index.html:610-616` 缺 heightOffset。
**改动文件**：

| 文件 | 改动 |
| --- | --- |
| `js/text-bake.js` | `compositeAtlas` 通道重写（R=255/G=覆盖/B=距离/A=0x80\|slot<<3），u32 与 fallback 两分支同义；更正 PMA 注释 |
| `index.html` | `textCoverAt` 读 `.g`；`textSlotAt` 去 `+0.5`；`textMatFor` 基色门控（chroma + `uTextMatPriority`）；`textHeightAt` 补 heightOffset |
| `js/shader.js` | 新增 `uTextMatPriority` 默认值（若采用） |

**步骤**：1) 重写 `compositeAtlas`；2) 对齐片元四个函数；3) 跑 `test-text-atlas-contract` 转绿；4) 浏览器验证 A1 ΔE。
**验收**：A1（ΔE₀₀ ≤4/8）、A2（距离随 EDT 变化）；`test-text-atlas-contract` 全绿；`COMPILE_OK`。
**风险**：R1（通道版本签名）；对策见总册 §8。

---

## P0-2 平涂阴影显示（问题 2）

**目标**：槽 7 阴影可见并随光伸缩，实现 A3。
**根因**：`index.html:833-834`/`777-778` 早退拦截拖影像素；`index.html:695` 拖影采样读打包 `.a`；`js/exporter.js:441-447` 导出未下发 `uTextShadow*`。
**改动文件**：

| 文件 | 改动 |
| --- | --- |
| `index.html` | 主/预览 Pass 早退下移（仅材质/轮廓路径）；平涂分支字外仍算阴影；`textShadowTrace` 采样 `.a`→`.g` |
| `js/exporter.js` | 补 `textMatUniforms` + `textShadow.params` 的 `uTextShadow*` 下发 |
| `test-text-shadow.cjs` | 增补「平涂分支阴影调用不受早退拦截」断言 |

**步骤**：1) 重排片元控制流；2) 拖影采样改 G；3) exporter 补下发；4) 浏览器验证 A3。
**验收**：A3（阴影可见、方向反向、长度 ±2px）；`test-text-shadow` 全绿。
**风险**：R2（阴影糊团）；对策见总册 §8。

---

## P0-3 文本拖拽边界（问题 3）

**目标**：文字内容 AABB 永不越画布 0..1，实现 A4。
**根因**：`js/text-layers.js:511-512` clamp 过松；文本三路径缺画布钳制（`js/main.js:1497/1714/1823/1835`）。
**改动文件**：

| 文件 | 改动 |
| --- | --- |
| `js/text-extent.js` | 新增 `clampToCanvas(rect, rotation, pad)` 并导出 |
| `js/main.js` | 三处移动路径 `clampBox` 后追加 `clampToCanvas` |
| `js/selection-overlay.js` | 缩放结果写回前追加 `clampToCanvas` |
| `test-text-extent.cjs` | 增补 `clampToCanvas` 边界断言 |

**步骤**：1) 实现 `clampToCanvas`；2) 三处 + 缩放接入；3) 浏览器验证 A4。
**验收**：A4（AABB ∈ [0,1]，不切字）；`test-text-extent` 全绿。
**风险**：R3（大框无法定位）；对策见总册 §8。

---

## P0-4 文本裁切基准（问题 4）

**目标**：三档裁切基准下文本与图案层同一道边界切割，实现 A5。
**根因**：`js/renderer.js:608-609`/`625-626` 只写 filter+baseFilter，漏 text/preview；`js/exporter.js:375` 漏 `exportTextFilter.uBaseSdfTex`。
**改动文件**：

| 文件 | 改动 |
| --- | --- |
| `js/renderer.js` | `setBaseTexture`/`setBaseInner` 补写 `textFilter`+`previewFilter` |
| `js/exporter.js` | 补 `exportTextFilter.uBaseSdfTex` |
| `test-clip.cjs` / `test-base-sdf.cjs` | 增补「四套预览 + 三套导出均绑定底座裁切纹理」断言 |

**步骤**：1) 补绑预览四套；2) 补绑导出；3) 浏览器验证 A5 三档。
**验收**：A5（三档裁切一致）；`test-clip`/`test-base-sdf` 全绿。
**风险**：R4（硬边锯齿，与图案同式可接受）；对策见总册 §8。

---

## 依赖与并行（ASCII 依赖图）

```
P0-0 契约冻结 + 基线（先做）
   ├─► P0-1 材质 ──► P0-2 阴影（依赖 P0-1 的覆盖度 G 通道）
   ├─► P0-3 边界（可并行，纯交互层）
   └─► P0-4 裁切（可并行，纯纹理补绑）
P0-1/P0-3/P0-4 三者互不依赖，可并行；P0-2 依赖 P0-1。
```

## P0 退出标准（逐条可验）

1. `node test-text-atlas-contract.cjs` / `test-text-shadow.cjs` / `test-text-extent.cjs` / `test-clip.cjs` / `test-base-sdf.cjs` 全绿；
2. 全套 `node test-*.cjs` 54+ 套全绿；
3. A1–A5 像素验收通过（截图 + 数值归档）；
4. `node scripts/verify-shader.cjs --run` 输出 `COMPILE_OK`；
5. 导出 PNG 2048 与预览一致（材质/阴影/裁切三方面）。
