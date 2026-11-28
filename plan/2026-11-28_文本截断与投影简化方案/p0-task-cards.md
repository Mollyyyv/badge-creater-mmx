# P0 任务卡（可直接开工）

## P0-1 文本截断修复（问题 1）

**目标**：文字内容 AABB 永不越画布 0..1 + 字形不溢出框位图，实现 A1/A2。
**根因**：`js/text-layers.js:511`（rect ∈ [-1,2]）过松；`js/text-bake.js:646` + `index.html:834` 0..1 硬裁剪；`js/text-layout-v4.js:45`（h=1.05×）+ `:11`（PAD=4）低估字形。
**改动文件**：

| 文件 | 改动 |
| --- | --- |
| `js/text-extent.js` | 新增 `clampToCanvas(rect, rotation, pad)` 并导出 |
| `js/main.js` | 三处移动 `clampBox` 后追加 `clampToCanvas`（`:1497/1714/1823/1835`） |
| `js/selection-overlay.js` | 缩放结果写回前追加 `clampToCanvas`（`:637-653`） |
| `js/text-layout-v4.js` | `glyphCorners` 用 `measureText.actualBoundingBox*`；`padOf` 余量 `max(4, 0.12×fontSize)` |
| `test-text-extent.cjs` / `test-text-bake-v3.cjs` | 增补断言 |

**验收**：A1（AABB ∈ [0,1]，可见像素 100%）、A2（重音字形溢出=0）。

## P0-2 阴影简化为灰色复制偏移（问题 2）

**目标**：阴影 = 灰色复制偏移，随方位角、无纵深，实现 A3/A4。
**根因**：`index.html:666-677`（lenPx=L/tanθ）+ `:681-718`（ray-march）是纵深拖影。
**改动文件**：

| 文件 | 改动 |
| --- | --- |
| `index.html` | `textShadowProj`→`textShadowDir`（只方向）；ray-march→单次采样 `uv − dir·distUv`；删槽位门控 |
| `js/text-shadow.js` | `params/project` 改 dist 语义 + 旧 key 换算 |
| `js/shader.js` | `uTextShadowMaxDist` 替代 LenMax/LenScale/Blur；灰色默认 `[0.45,0.45,0.45]` |
| `js/main.js` / `js/ui.js` / `js/exporter.js` | 下发 `maxDist` + UI 控件 + 灰色默认 |
| `test-text-shadow.cjs` | 增补「`maxDist×cos(仰角)` 距离/只取方位角方向/灰色默认」 |

**验收**：A3（四方位角误差 ≤10°）、A4（三仰角偏移 = maxDist×cos(仰角)，误差 ≤2px）。

## 依赖与并行

```
P0-1（截断）与 P0-2（阴影）互不依赖，可并行。
```

## P0 退出标准

1. `test-text-extent`/`test-text-bake-v3`/`test-text-shadow` 增补后全绿；
2. 全套 `node test-*.cjs` 全绿；
3. A1–A4 像素验收通过；
4. `node scripts/verify-shader.cjs --run` 输出 `COMPILE_OK`。
