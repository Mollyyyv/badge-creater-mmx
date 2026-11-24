# 03 · 右键简易操作栏与文本材质（需求 4②③④）

> 文档状态：v1.0（可评审）
> 定位：承接总册 §5.6–§5.8
> 范围：交互契约、渲染数据契约、GLSL 契约、文件级改动、验收；**不改应用代码**
> 与总册关系：`TextAtlas/TextColorAtlas` 字段以总册 §3.3 为准

## 0. 结论先行

1. **右键才出现简易栏**：删除常驻浮动条（`selection-overlay.js:73-111`），新增 `contextmenu` 菜单，4 个真实控件（字体/字号/材质/布局）。
2. **菜单与侧栏同源**：菜单只调 `onSetTextParam`；`updateTextPanel()` 末尾调 `syncMenu()` 回填菜单；用签名跳过重建，避免回环。
3. **文本材质三处缺陷必须一起修**：
   - 填色/渐变被烘焙丢弃（`text-bake.js:397`）→ 新增颜色图，真正生效；
   - 法线只来自字面边缘（`index.html:514-522`）→ 用距离场求内部法线；
   - 无区域图时材质 LUT 回落白纹理（`main.js:1301` / `exporter.js:250-254`）→ LUT 永远上传。
4. **预览与导出共用同一套通道语义**：`bakeBox → compositeAtlas → setTextTexture`；导出侧 `exporter.js:259-306` 只换 res，不换公式。
5. **不新增 sampler**：材质槽仍在几何图 G 通道；文本颜色复用已声明的 `uAlbedoTex`（文本 Pass 不读图案 albedo），总数保持 9，`test-shader-syntax.cjs` 红线继续成立。

## 1. 现状基线

### 1.1 简易操作栏

| # | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 1 | 浮动条选中即显示 | `js/selection-overlay.js:73-86`、`:184` | 与需求②「右键才唤醒」不符 |
| 2 | 6 个按钮只做跳转 | `js/selection-overlay.js:88-111`（`focus+scrollIntoView`） | 不能直接调参 |
| 3 | 无右键监听 | 全文件无 `contextmenu` | 需求②无入口 |
| 4 | 侧栏回填入口唯一 | `js/ui.js:381-529` `updateTextPanel` | 菜单没有回填函数 |
| 5 | 参数写入唯一入口 | `js/main.js:1998` `onSetTextParam` → `setTextParam` | 菜单应复用它 |

### 1.2 文本材质

| # | 现状 | 代码位置 | 后果 |
| --- | --- | --- | --- |
| 1 | 烘焙后把 RGB 覆盖成遮罩 | `js/text-bake.js:392-400`（`:397`） | 填充色/渐变完全不生效 |
| 2 | 片元只用材质基色 | `index.html:523-525` | 文字颜色只由材质决定 |
| 3 | 法线来自 alpha 梯度 | `index.html:514-522` | 字面内部梯度≈0，平法线；金属 `kd≈0` → 发黑/发平 |
| 4 | 材质 LUT 无区域图时=WHITE | `js/main.js:1301`、`js/renderer.js:552` | 槽 1..6 采样白纹理，六种材质全变白 |
| 5 | 导出侧同样回落 | `js/exporter.js:250-254` | 预览/导出都可能白 |
| 6 | 文本纹理开 mipmap | `js/renderer.js:356-360` | G 通道材质槽被 mip 平均，边缘混材质 |
| 7 | 合成把槽写 G | `js/text-bake.js:473`、`:501` | 通道语义本身正确，需保留 |
| 8 | 区域 LUT 打包已含 6 预设 | `js/regionize.js:392-410` | 只要上传就可用，无需新数据 |

## 2. 数据模型

### 2.1 菜单状态（UI，不持久化）

```ts
interface BoxMenuState {
  open: boolean;
  boxId: string | null;
  layerId: string | null;
  x: number; y: number;   // 相对 #canvas-wrap 的 CSS px
  sig: string;            // 回填签名，避免重复重建
}
```

### 2.2 渲染数据契约（与总册 §3.3 一致，此处给字节布局）

**几何图 `uTextTex`（RGBA8，NPM，LINEAR，mipmap OFF）**

| 通道 | 含义 | 编码 | 解码（GLSL） |
| --- | --- | --- | --- |
| R | 到字面边界的距离（UV） | `clamp(dPx / res / 0.05, 0, 1) * 255` | `dPx = T.r * uTextDistUv * 2048.0`，`uTextDistUv=0.05` |
| G | 材质槽 | `slot 0..6` 直接写 byte | `slot = floor(T.g*255.0+0.5)` |
| B | heightOffset | `clamp(h,0,1)*255` | `h = T.b` |
| A | 字面覆盖（抗锯齿） | Canvas2D alpha | `a = T.a` |

**颜色图（绑定到 `uAlbedoTex`，RGBA8，NPM，LINEAR，mipmap OFF）**

| 通道 | 含义 | 编码 |
| --- | --- | --- |
| RGB | 烘焙时的 fill/gradient/stroke 颜色 | Canvas2D 原值 |
| A | 该像素是否有颜色 | `alpha>0 ? 255 : 0` |

### 2.3 新增 uniform

| uniform | 类型 | 默认 | 作用 |
| --- | --- | --- | --- |
| `uAlbedoTex` | sampler2D | `Texture.WHITE` | 文本 Pass 复用为颜色图（不新增采样器） |
| `uTextColorOn` | float | 0 | 1 = 颜色图就绪 |
| `uTextDistUv` | float | 0.05 | R 通道归一化距离上限（UV） |
| `uTextHeightScale` | float | 24 | heightOffset → px@2048 |

采样器预算：**不新增采样器**。文本颜色复用 `uAlbedoTex`，总数保持 9。

### 2.4 约束

| 字段 | 约束 | 失败处理 |
| --- | --- | --- |
| 几何图 res | 1024（预览）/2048（导出） | 非 2 的幂 → 拒绝上传，保留旧纹理 |
| 颜色图 res | 必须等于几何图 res | 不等 → 本帧 `uTextColorOn=0` |
| R 编码 | `0.05` 对应 102px@2048 | 超长笔画距离仍 clamp 到 1，不影响法线 |
| 材质槽 | 0..6 | 合成前夹紧；着色器再 `clamp(slot,0,6)` |
| LUT | 256×2，NEAREST，mipmap OFF | 上传失败 → 保留上一张，不换 WHITE |

## 3. 右键简易操作栏

### 3.1 DOM 契约

```html
<!-- 由 selection-overlay.js 创建，挂在 #canvas-wrap（不在 #sel-overlay 内，
     避免 render() 的 innerHTML='' 清掉菜单） -->
<div class="box-menu" id="box-menu" role="menu" hidden>
  <div class="bm-row"><span class="bm-lbl">字体</span>
    <select class="bm-font" data-k="font"></select></div>
  <div class="bm-row"><span class="bm-lbl">字号</span>
    <input class="bm-size" data-k="fontSize" type="number" min="8" max="400" step="1">
    <span class="bm-unit">px</span></div>
  <div class="bm-row"><span class="bm-lbl">材质</span>
    <select class="bm-mat" data-k="material"></select></div>
  <div class="bm-row"><span class="bm-lbl">布局</span>
    <select class="bm-layout" data-k="layoutKind"></select></div>
  <div class="bm-sep"></div>
  <div class="bm-actions">
    <button type="button" data-act="more">更多参数</button>
    <button type="button" data-act="delete">删除框</button>
  </div>
</div>
```

### 3.2 打开/关闭

| 动作 | 行为 |
| --- | --- |
| 右键 `.box-hit` | `preventDefault`；`onSelectBox`；读 box；回填；`hidden=false`；定位 |
| 左键单击 | **不**打开任何栏 |
| 点外部 | `document pointerdown`（capture）→ 关闭 |
| Esc | 关闭；若在拖拽则先取消拖拽 |
| 选中变化/相机缩放平移 | 关闭 |
| 锁定框 | 只显示「解锁」按钮（调 `onToggleLayerLock`） |

**定位**：`x = clamp(clientX - wrapRect.left, 8, wrapW - menuW - 8)`；`y` 同理；下方越界翻到光标上方。菜单尺寸用 `offsetWidth/Height`，首帧 `visibility:hidden` 量完再显示，避免闪烁。

### 3.3 控件与写模型

| 控件 | 选项源 | 写键 | 事件 | 备注 |
| --- | --- | --- | --- | --- |
| 字体 | `NS.fonts`（4 组） | `font` + `fontId` | `change` | 走 `onSetTextFont`，见 `04-fonts.md` |
| 字号 | 数字 | `fontSize` | `change` + 120ms `input` 防抖 | 8..400，非法恢复旧值 |
| 材质 | 7 槽 | `material` | `change` | 0=跟随全局，1..6 预设 |
| 布局 | 5 种 | `layout.kind` | `change` | 直排/弧排/贝塞尔/上弯/下弯 |
| 更多参数 | — | — | `click` | 打开图层抽屉文本卡（`paramsLayerId=layerId`） |
| 删除框 | — | — | `click` | `onDeleteSelected` |

**硬约束**：菜单不得缓存第二份 box；每次写值都从 `currentBox()` 重新取，写完等 `updateTextPanel` 回填。

### 3.4 双向同步

```ts
// js/selection-overlay.js
function syncMenu(): void {
  if (!menu || menu.hidden) return;
  const st = getState();
  const l = activeLayer(st);
  const b = l && (l.boxes || []).find(x => x.id === menuBoxId);
  if (!b) { closeMenu(); return; }
  const sig = [b.id, b.font, b.fontSize, b.material, b.layout && b.layout.kind].join('|');
  if (sig === menuSig) return;
  menuSig = sig;
  setValue(fontSel, b.font);
  setNum(menuSize, b.fontSize);
  setValue(matSel, String(b.material || 0));
  setValue(layoutSel, (b.layout && b.layout.kind) || 'straight');
}
// setValue/setNum：若 document.activeElement === el 则跳过（避免抢输入）
```

调用点：
1. `js/ui.js updateTextPanel()` 末尾（覆盖所有参数写入路径）。
2. `js/selection-overlay.js sync()`（相机/位置变化后保持值）。
3. 菜单自身 `change` 后不本地置值，等上面两条回填。

**签名更新的例外**：字号输入框正在编辑时 `activeElement` 是该输入框，跳过回填；失焦后由下一次 `updateTextPanel` 校正。

## 4. 文本材质管线

### 4.1 烘焙（`js/text-bake.js`）

| 步骤 | 输入 | 输出 | 说明 |
| --- | --- | --- | --- |
| 1 | `box` | Canvas 位图（RGB=颜色，A=覆盖） | 保留现有 fill/stroke/shadow 绘制 |
| 2 | Canvas 位图 | 颜色图 | RGB 直通，A=覆盖 |
| 3 | Canvas 位图 alpha | 掩膜 `alpha>127` | 二值化只用于测距，不用于输出 alpha |
| 4 | 掩膜 | 距离场 `dPx` | `NS.sdf._test.edt2dSync` 提升为公开 `NS.sdf.edt2d` |
| 5 | `dPx` | 几何图 R | `clamp(dPx / w / 0.05, 0, 1)`（w=bmp 宽；高宽比一致误差可忽略，统一用长边） |
| 6 | — | 几何图 G/B | 合成阶段按框常量写（G=slot，B=heightOffset） |

**函数签名**

```ts
// 现有
bakeBox(box, maxSize, density): { pixels, w, h, coverage, alphaMax, glyphs, shrunkFontSize, overflowed }
// 新增
geometryAtlasOf(bm: BoxBitmap): { pixels: Uint8ClampedArray, w, h }  // R=dist, A=alpha, G/B=0
colorAtlasOf(bm: BoxBitmap): { pixels: Uint8ClampedArray, w, h }     // RGB, A=present
// 或合并
bakeBox(box, maxSize, density): { pixels(几何图, R=距离/A=覆盖), color: { pixels, w, h }, colorSig, w, h, R, ... }
```

**缓存**：`boxBaked[key]` 从单图升级为 `{ geom, color, w, h, coverage, alphaMax, glyphs }`；脏标记仍用 `isDirtyBoxShape`，不新增缓存层。

### 4.2 合成（`compositeAtlas`）

| 规则 | 说明 |
| --- | --- |
| alpha | `src over dst`（现状） |
| 几何图 R/G/B | **最上层贡献**：当 `srcA>0` 时直接覆盖 |
| 颜色图 RGB | 最上层贡献 |
| 空内容 | 该框不写像素；全空时 `uTextOn=0` |

**为什么不是 over 混合距离/材质**：距离与材质槽不是颜色，线性混合会产生“中间值材质槽”（如 1 和 3 混合成 2），导致错误材质。取最上层贡献是唯一正确语义。

### 4.3 片元（`index.html` uPass=2）

```glsl
if (uPass > 1.5) {
  if (uTextOn < 0.5) { gl_FragColor = vec4(0.0); return; }
  vec4 T = texture2D(uTextTex, badgeUv);
  float a = T.a;
  if (a <= 0.004) { gl_FragColor = vec4(0.0); return; }
  /* 底板裁切：与现状 index.html:507-513 完全一致，不改 */
  ...
  float slot = clamp(floor(T.g * 255.0 + 0.5), 0.0, 6.0);
  float dPx = T.r * uTextDistUv * 2048.0;
  float uu = clamp(dPx / max(uChamferWidth, 0.5), 0.0, 1.0);
  float pk = clamp(uChamferFalloff, 0.05, 0.95);
  /* 与图案 heightAt 同构：浮雕 + 倒角 + 字面抬升（index.html:245-263） */
  float hC = uReliefHeight * (1.0 - smoothstep(uChamferWidth * 0.6,
             uChamferWidth * 0.6 + uReliefSoft, dPx))
           + uChamferHeight * smoothstep(0.0, pk, uu) * (1.0 - smoothstep(pk, 1.0, uu))
           + T.b * uTextHeightScale;
  /* 4 邻域求高度差 → 法线；e 与图案一致 */
  float e = max(uEps, 1.5) / max(uSdfSize, 1.0);
  float hL = textHeightAt(badgeUv - vec2(e, 0.0));
  float hR = textHeightAt(badgeUv + vec2(e, 0.0));
  float hD = textHeightAt(badgeUv - vec2(0.0, e));
  float hU = textHeightAt(badgeUv + vec2(0.0, e));
  vec3 N = normalize(vec3(-(hR - hL), -(hU - hD), uEps * 2.0 / uDepthScale));
  vec4 C = texture2D(uAlbedoTex, badgeUv);
  Mat mt = matRegion(slot);
  if (uTextColorOn > 0.5 && C.a > 0.5) { mt.baseColor = C.rgb; }
  vec3 col = (uUnlit > 0.5) ? C.rgb : shade(N, mt);
  gl_FragColor = vec4(col * a, a);
  return;
}
```

**辅助函数**：`textHeightAt(uv)` 采样几何图并复用同一高度公式；主路径 5 次采样，可接受。

**uPass=3 单框预览**：`index.html:466-495` 也必须改为同一通道语义（预览纹理 `R=A` → 改为几何图/颜色图双纹理），否则拖拽时与松手后观感不一致。

### 4.4 LUT 兜底（最小改动、最大收益）

```ts
// js/main.js:1295-1303
function applyRegionTextures() {
  const rg = state.regionGraph;
  NS.renderer.setRegionTextures(
    rg ? NS.regionize.idPixels(rg) : null,
    rg ? NS.regionize.colorOverridePixels(rg) : null,
    NS.regionize.regionLutPixels(rg)   // 关键：rg=null 也生成预设行
  );
}

// js/exporter.js:249-254
const lutOut = NS.regionize.regionLutPixels(state.regionGraph); // 不判空
```

`regionLutPixels(null)` 的行为已由 `regionize.js:392-410` 保证：只跳过区域高度行，预设行始终写入。`uRegionOn` 仍由 `shader.js:237` 按 `regionGraph` 门控，区域 id 读取不受影响。

### 4.5 纹理上传

| 纹理 | scaleMode | mipmap | alphaMode | 理由 |
| --- | --- | --- | --- | --- |
| 几何图 | LINEAR | **OFF** | NPM | 保 G 通道材质槽字节；抗锯齿由 2048 超采样提供 |
| 颜色图 | LINEAR | OFF | NPM | 颜色可插值，但 A 是存在性，保持简单 |
| 区域 LUT | NEAREST | OFF | NPM | 现状 |

## 5. 文件级改动清单

### 现有文件

| 文件 | 改动 | 关键签名 | 风险 |
| --- | --- | --- | --- |
| `js/selection-overlay.js` | 删除 `makeFloatBar`/`syncFloatBar`；新增菜单创建/打开/关闭/`syncMenu`；`contextmenu` 监听；`render()` 不再挂浮动条 | `openMenu(boxId, x, y)`、`syncMenu()`、`closeMenu()` | 中：菜单节点必须挂在 `#canvas-wrap` 才能活过 render |
| `js/ui.js` | `updateTextPanel` 末尾调 `syncMenu`；删除 `#box-quick-actions` 与浮动条相关的 focus 逻辑（保留侧栏按钮） | `updateTextPanel()` | 低 |
| `js/main.js` | `applyRegionTextures` 始终传 LUT；`git` 无；材质相关无新状态 | — | 低 |
| `js/exporter.js` | LUT 不判空；文本烘焙改用 `bakeBox` 双图（pixels+color）；纹理绑定 | `exportTextColorTexture` | 中：导出侧容易漏颜色图 |
| `js/text-bake.js` | 保留 RGB；新增距离场与双图输出；`compositeAtlas` 写双图；`atlasSig` 增加材质/高度（已有） | `bakeBox`、`compositeAtlas` | 高：通道语义变更 |
| `js/renderer.js` | `setTextTexture(out)` 从 `out.pixels` 上传几何图、`out.color.pixels` 上传颜色图到 `uAlbedoTex`；mipmap OFF | `setTextTexture(out)` | 中：旧调用点兼容 |
| `index.html` | uPass=2 / uPass=3 片元改通道；新增 uniform 声明；采样器名 | — | 高：GLSL 语法红线 |
| `css/style.css` | `.box-menu` 样式（毛玻璃、12px 行高、select 主题化）；删除 `.box-floatbar` | — | 低 |
| `js/sdf.js` | 公开 `edt2d`（内部已有 `edt2dSync`） | `NS.sdf.edt2d = edt2dSync` | 低 |

### 新增文件

| 文件 | 核心 API | 说明 |
| --- | --- | --- |
| 无 | — | 不新增模块；避免双图状态分散 |

## 6. 性能与内存预算

| 场景 | P50 | P95 | 测量点 | 依据 |
| --- | --- | --- | --- | --- |
| 单框烘焙 + 距离场（预览） | ≤6ms | ≤12ms | `bakeBox` 前后 | 2048 超采样 ≈100k px EDT |
| 单框烘焙 + 距离场（2048 导出） | ≤25ms | ≤40ms | 同上 | 100k px EDT |
| 双图合成 12 框 | ≤2ms | ≤4ms | `compositeAtlas` | 2 倍写放大 |
| 菜单打开/回填 | ≤8ms | ≤16ms | contextmenu → 可见 | 纯 DOM |
| 纹理上传 | ≤4ms | ≤8ms | `setTextTexture` | 2 张 1024 RGBA = 8MB/帧上限（复用缓冲） |

**内存**：预览双图 1024² × 4B × 2 ≈ 8MB；导出 2048² × 2 ≈ 32MB（仅导出期间）。`atlasBuf` 扩展为两个缓冲复用，避免每帧分配。

## 7. 迁移与兼容

| 旧 | 新 | 规则 |
| --- | --- | --- |
| `state.boxBaked[key] = 单图` | `= {geom, color, ...}` | 初始化时检测无 `geom` 字段 → 清空缓存，强制重烘（不持久化） |
| `state.textAtlas` 单图 | `{geom, color}` | 同上；`atlasSig` 版本 +1 |
| 旧 `uTextTex` R=A | 新 R=距离/A=覆盖 | 片元与 JS 同版本发布，无跨版本兼容需求 |
| 旧预览纹理 `R=A`（uPass=3） | 双图 | 拖拽预览与松手一致 |
| 旧浮动条 | 右键菜单 | 删除相关 CSS/HTML；侧栏 `#box-quick-actions` 保留 |

## 8. 验收与风险

### 验收

| 编号 | 判据 |
| --- | --- |
| M-01 | 左键单击文本框：无浮动条/菜单出现 |
| M-02 | 右键文本框 ≤16ms 出现菜单；4 个控件可操作 |
| M-03 | 菜单改字体/字号/材质/布局，画布均变化；侧栏同步（差 0） |
| M-04 | 侧栏改同样 4 项，菜单同步（差 0）；连续 20 次无回环 |
| M-05 | 菜单打开时切换图层/缩放相机：菜单关闭或跟随，不残留 |
| M-06 | 锁定框右键只显示「解锁」 |
| M-07 | 6 种材质逐个应用到同一文本框，高光/金属可区分 |
| M-08 | 无区域图（`state.regionGraph=null`）时黄金材质为金色，预览与导出一致 |
| M-09 | 单色/渐变填充均生效；改填充不改变高光面积比（≤5%） |
| M-10 | 预览 vs 导出：SSIM ≥0.98，平均 ΔE00 ≤2，bbox 偏移 ≤1px |
| M-11 | 文字内部亮度标准差 ≥ 图案同材质的 80% |

### 风险

| 编号 | 风险 | 触发信号 | 缓解 | 兜底 |
| --- | --- | --- | --- | --- |
| R1 | 双图语义漏改一处（预览/导出/预览框） | 一边有材质一边没有 | 三处共用 `bakeBox` + 同一 `compositeAtlas` | 加 `textMaterialV2` 开关回旧图 |
| R2 | 菜单被 `render()` 清掉 | 右键后菜单闪没 | 菜单挂 `#canvas-wrap`，不挂 `#sel-overlay` | 改为 body 级 fixed 定位 |
| R3 | 回填抢焦点 | 调字号时输入被重置 | `activeElement` 跳过 | 关闭菜单后统一回填 |
| R4 | 距离场让细笔画法线过陡 | 文字边缘发黑 | `uTextDistUv` 可调；`uSlopeCap` 限幅 | 细线模式降低 `uReliefHeight` |
| R5 | 采样器超预算 | 链接失败 | 预算表 12/15；每加一个 sampler 先跑 `test-shader-syntax.cjs` | 颜色图退回常量色 |
| R6 | 导出漏绑颜色图 | 导出变单色 | 导出演示脚本必查 | 导出前断言 `uTextColorOn=1` |
| R7 | 材质槽 mip 混合 | 文字边缘串色 | mipmap OFF | 材质槽改 NEAREST 独立小图（备选） |

## 9. 待主控确认

| # | 事项 | 默认 | 拍板人 |
| --- | --- | --- | --- |
| Q4 | 是否保留常驻浮动条 | 不保留 | 主控 |
| Q9 | 颜色是否覆盖材质基色 | 覆盖（与区域色覆盖图案一致） | 图形 |
| Q10 | 是否把「旋转」放进右键菜单 | 放（需求①的补充入口） | 交互 |

## 附：与现有代码的对接锚点

| 锚点 | 位置 |
| --- | --- |
| 浮动条 | `js/selection-overlay.js:73-111` |
| 渲染挂载 | `js/selection-overlay.js:170-186` |
| 右键（新增） | `js/selection-overlay.js` `init()` 内 |
| 文本 Pass | `index.html:496-527` |
| 单框预览 Pass | `index.html:466-495` |
| matRegion | `index.html:360-375` |
| shade | `index.html:378-423` |
| 图案高度场 | `index.html:245-263` |
| 烘焙丢弃 RGB | `js/text-bake.js:392-400` |
| 合成写槽 | `js/text-bake.js:431-523` |
| 文本纹理上传 | `js/renderer.js:344-363` |
| 区域纹理/LUT | `js/renderer.js:520-554` |
| LUT 打包 | `js/regionize.js:392-411` |
| 预览 LUT 判空 | `js/main.js:1295-1303` |
| 导出 LUT 判空 | `js/exporter.js:249-254` |
| 导出文本 | `js/exporter.js:259-306` |
| EDT | `js/sdf.js:63-81` |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-24 | 首版：右键菜单、双向同步、双图材质管线、LUT 兜底 |
