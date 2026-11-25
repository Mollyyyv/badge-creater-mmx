# 01 · 文本渲染质量：浅色印记、网格/分块、拖动预览

> 承接总册 §2/§3/§5；只做设计，不改代码。
> 目标：G1–G4；相关代码：`main.js`、`text-bake.js`、`renderer.js`、`index.html`。

## 1. 先做诊断（P0-0，1 小时）

在改任何参数前，先用 CDP/浏览器复现并记录：

```js
// 拖动中
D = window.Badge.debug;
{ boxBaked: D.baked[key].w/h/coverage,
  atlas: D.atlas.res,
  color: D.atlas.color && D.atlas.color.res,
  uni: D.textUniforms.uTextTex.width,
  sdfSize: D.textUniforms.uSdfSize }
// 松手后同样记录
```

输出三张对照图：
1. 拖动中（preview）；
2. 松手后（composite）；
3. `uTextTex` 的 R/A 通道直接可视化。

判定：
- 若松手后 `atlas.res === 1024` 且大框 `boxBaked` 已从 2048 降到 1024，确认“低分辨率合成 + 降采样”；
- 若 `uTextTex.width` 与 `uSdfSize` 不相等，确认法线步长错配；
- 若 `atlas.color.res !== atlas.res`，确认颜色图分辨率错配。

## 2. 统一文本纹理管线

### 2.1 自适应分辨率

新增纯函数（`js/text-atlas.js` 或 `text-bake`）：

```ts
resolveTextAtlasRes(boxes, maxTextureSize): 1024|2048|4096
```

规则：

```
need = 2048
for b:
  need = max(need,
    ceil(b.rect.w * 2048),
    ceil(b.rect.h * 2048),
    ceil((b.fontSize||64) * 2))
res = min(nextPow2(need), 4096, maxTextureSize)
```

- 默认 2048，不再固定 1024。
- 大字号/大框自动 4096；`MAX_TEXTURE_SIZE < 4096` 时降 2048/1024。
- 分辨率只在跨档时重建；同档不重烘。
- 导出 `res = max(atlasRes, exportRes)`。

### 2.2 提交不再二次降采样

现状：

```
bakeBox(b, 2048, 2048) → boxSize(b, 1024) → downsampleBitmap → atlas 1024
```

改为：

```
res = resolveTextAtlasRes(...)
bakeBox(b, res, res) → boxBaked (res)
compositeAtlas(..., res)
```

- 只有预览需要低分辨率时才降；提交/导出直接用 `res`。
- 若为了内存必须降，**最多降到 `res/2`**，不能从 2048 直接到 1024。

### 2.3 颜色图同 res

- `downsampleBitmap` 返回的 `color` 补 `res` 字段（当前只有 `w/h`）。
- `renderer.setTextTexture` 校验 `out.color.res === out.res`，否则重新生成。
- `compositeAtlas` 的 color 对象始终 `{pixels,res}`。

### 2.4 法线采样

现状 `e = max(uEps,1.5)/uSdfSize` 用的是 badge SDF 分辨率，不是文本图分辨率。

新增：

```glsl
uniform float uTextTexSize;   // 1024/2048/4096
...
float e = max(1.5, uEps) / uTextTexSize;
```

- 只在文本/预览 Pass 使用。
- 图案/底板保持 `uSdfSize`。
- `renderer`/`exporter` 在设置 `uTextTex` 时同时设 `uTextTexSize`。

## 3. 大字号网格/分块

### 3.1 原因链

1. 文本合成图固定 1024；
2. 大字号框需要更多像素承载 R 距离场；
3. `downsampleBitmap` 对 R 做盒平均，距离场在字形边缘被量化；
4. 文本法线对 R 差分，量化被放大成规律网格/块；
5. 拖动预览走框位图，提交走 atlas，两者分辨率/路径不同 → “拖动正常、提交变浅”。

### 3.2 修复

| 改动 | 说明 |
| --- | --- |
| atlas 自适应 2048/4096 | 大字号按 2× 字高 |
| 取消 2048→1024 的提交降采样 | 提交直接用目标 res |
| `uTextTexSize` 法线步长 | 步长按文本图，不按 badge SDF |
| 颜色/几何同 res | 避免 C.a 块状 |
| 可选 2× 超采样 | 大字体 4096 烘焙后显示 2048 |
| 网格回归测试 | 大字号截图 SSIM/能量谱 |

**不采用** 简单开 mipmap：G=材质槽、B=高度，mip 平均会把槽混错；如果未来要 mipmap，必须把材质/高度移到独立通道或独立纹理。

### 3.3 验收

- 字号 400、框 2533×1735：松手截图文字区无网格；
- 与拖动预览（同分辨率时）SSIM ≥0.98；
- 与 2048 导出相比，网格消失；
- 4096 不可用时降 2048 并提示，不白屏。

## 4. 拖动轻量预览（用户要求）

### 4.1 现状

拖动时 `previewFilter` 用框位图，材质是满的；用户看到“正常”，松手反而变浅。用户希望**拖动时浅色**、**松手正常**。

### 4.2 实现

```ts
interface GesturePreview {
  active: boolean;
  alpha: number;       // 0.55
  kind: 'move'|'scale'|'rotate'|'layout';
}
```

- `beginBoxGesture`：`previewSprite.alpha = 0.55`；布局手势无单框预览，则对当前文本层应用 0.55 的合成 alpha（只影响当前层，或只显示 guide）。
- `pointermove`：保持 0.55；不重烘移动/旋转/缩放；布局 guide 实时。
- `endBoxGesture`：`previewSprite.alpha = 1`、清预览、重烘一次、提交历史。
- 取消：恢复原样，alpha1。
- 禁止把 0.55 写进模型/历史。

### 4.3 验收

- 拖动中截图文字 alpha 约 0.55（可配 0.65）；
- 松手后 alpha=1，无浅色；
- 取消拖动后 alpha=1；
- 拖动中仍能看清文字内容（不是完全透明）。

## 5. 文件级改动

| 文件 | 改动 | 风险 |
| --- | --- | --- |
| `js/text-atlas.js`（新增） | `resolveTextAtlasRes` 纯函数 | 低 |
| `js/main.js` | `TEXT_ATLAS_RES` 改为动态；`refreshBox`/`rebuildAtlas` 用 res；预览 alpha | 高 |
| `js/text-bake.js` | `downsampleBitmap` color.res；合成 res 校验 | 中 |
| `js/renderer.js` | `uTextTexSize`；预览 alpha；texture 创建 | 中 |
| `js/exporter.js` | 文本 atlas res=max；格式扩展 | 中 |
| `index.html` | 文本/预览 Pass 法线步长 | 高 |
| `test/*` | atlas 分辨率/颜色/法线 | 中 |

## 6. 测试

| 测试 | 断言 |
| --- | --- |
| `test-text-atlas.cjs` | 1024/2048/4096 选择、边界、maxTexture 降级 |
| `test-text-bake-v3` | color.res=res；大框不再降到 1024 |
| 着色器静态 | `uTextTexSize` 声明/使用；文本 Pass 步长 |
| CDP 大字号 | 拖动 vs 松手亮度差 ≤5%；SSIM ≥0.98 |
| CDP 预览 | 拖动 alpha≈0.55，松手 1 |

## 7. 风险

| 风险 | 缓解 | 兜底 |
| --- | --- | --- |
| 4096 内存/GPU 限制 | maxTextureSize 查询；按需 | 2048/1024 |
| 4096 合成卡顿 | 只在跨档重建；预览用 2048 | 2048 |
| 法线步长改动影响图案 | 只改文本 Pass | 保留 uSdfSize |
| 预览 alpha 残留 | 状态机 + 测试 | 松手强制 1 |
| 大框超出 badge 0..1 | 只合成可见区域；见总册 Q4 | 扩大画布另立需求 |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-25 | 首版：浅色/网格/预览 alpha |
