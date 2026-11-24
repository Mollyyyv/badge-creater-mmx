# 02 · 文本容器与多文本框（数据、烘焙、合成、导出）

> 定位：承接总册 §5.2 与评审稿需求 B（B1–B4）；把「一层一条文字」改成「一层多框、每框独立」。
> 红线：SDF 四通道、`uPass` 分流、预乘输出、Filter 只初始化一次、WebGL1 / GLSL ES 1.00 / mediump 全部不动。

## 0. 结论先行

1. 烘焙单元从「层」改为「框」：每框一张框局部位图（R=A=遮罩），改动只重烘该框。
2. 合成仍是**一张** 1024 RGBA atlas（R 遮罩 / G 材质槽 / B 高度 / A 有无），着色器零改动。
3. 合成改为「按框的目标 AABB 逐像素逆变换采样」，不再扫全图 1M 像素；12 框 ≤8ms。
4. 拖拽预览新增 `uPass=3` 分支 + 1 个预览 Filter/Sprite（仅初始化一次），用 `uBoxInv` 把 badge UV 映射到框局部 UV；纹理单元不增。
5. 直排框内支持多行换行、水平/垂直对齐、行距、框内 autoShrink；这是「文本框」成立的前提（N3）。
6. 导出按目标分辨率逐框重烘，修掉 `js/exporter.js:262` 的 `min(1024,res)`；峰值内存 ≤64MB（N6）。

## 1. 现状基线（【事实】）

| 项 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 层上限 | `TEXT_MAX = 6` | `js/main.js:298` | 评审稿 Q2 改 8；合成图合并所有层，实际无着色器槽位约束 |
| 层数据 | 一层一条 `content` + 单套字体/材质 | `js/text-layers.js:19-51` | 无法一层多框 |
| 烘焙 | 整层 1024×1024 | `js/text-bake.js:116-166` | 改 1 个字整层重画 |
| 合成 | 逐层扫 `res*res`，over 合成 | `js/text-bake.js:224-262` | 12 框时成本线性放大 |
| 定位 | `anchor` + `arcRadius` + 整条路径 `rotation` | `js/text-bake.js:22-36` | 无矩形、无框旋转、无框缩放 |
| 材质 | 层级 `material` 写进 G 通道 | `js/text-bake.js:236-255` | 需下沉到框 |
| 预览 | 无框级预览；拖拽整层 | `js/main.js:487-503` | 无法做到框级 50fps |
| 导出 | 文本固定 `min(1024,res)` | `js/exporter.js:262` | 2048 导出文字发虚 |
| 排版 | 只有沿路径单行；`wrap` 退化为单行缩字号 | `js/text-layout.js:97-177` | 无框内多行 |

## 2. 数据模型 v3

### 2.1 层与框

字段全集见总册 §3.1，这里只补默认值与不变量：

```js
// 新文本层
{ _v:3, type:'text', id:'t1', name:'文本图层 1', visible:true, locked:false,
  z:10, opacity:1,
  boxes:[ /* 默认 1 个框，居中 0.2×0.12 */ ] }

// 新框
{ id:'b1', name:'', z:0, visible:true, locked:false,
  rect:{ x:0.4, y:0.44, w:0.2, h:0.12 }, rotation:0, scale:1,
  content:'', font:'sans-serif', weight:'bold',
  fontSize:64, letterSpacing:0, lineHeight:1.2,
  align:'center', valign:'middle',
  autoShrink:{ on:true, minFontSize:20 }, overflow:'wrap',
  fill:{ type:'solid', color:'#ffcc66' },
  stroke:{ width:0, color:'#000000' },
  shadow:{ blur:0, dx:0, dy:0, color:'#000000', alpha:0.35 },
  material:0, heightOffset:0.2,
  layout:{ kind:'straight', strength:50, arcAngle:60, waveCount:1, skew:25,
           followCurve:true, gridX:32, gridY:8 },
  legacy:{} }
```

**不变量**：

- `boxes.length ∈ [0,12]`；0 表示空层（保留层，可再建框）。
- `z` 在同层内唯一；新建取 `max(z)+1`，删除后不重排（留空号）。
- `rect.w/h > 0`；旋转绕 `rect` 中心。
- `material/heightOffset` 是框级常量：合成时直接写 G/B，**不参与双线性插值**（R11 从设计上消除）。
- 层 `opacity` 在合成时乘到该层所有框的 `sa` 上（`sa *= layer.opacity`）。

### 2.2 形状级 / 变换级划分

| 级别 | 字段 | 后果 |
| --- | --- | --- |
| shape | content/font/weight/fontSize/letterSpacing/lineHeight/align/valign/autoShrink/overflow/fill/stroke/shadow/layout/`rect.w/h` | 重烘该框 |
| transform | `rect.x/y`、rotation、z、visible、material、heightOffset、层 opacity | 只重合成（材质/高度虽写进 G/B，但合成时写常量，不需要重烘） |
| layer | name/visible/locked/z/opacity | 重合成或仅重排 |

> `rect.w/h` 归 shape：框变宽会改变换行与 autoShrink，必须重排；手柄拖拽期间用预览，松手才重烘。

### 2.3 迁移 v2 → v3（与总册 §3.4 对齐）

**层级镜像（旧版兼容的关键）**：每次写 `boxes[0]` 后，把 `content/font/weight/fontSize/letterSpacing/lineHeight/fill/stroke/shadow/material/heightOffset/layoutMode` 同步回层上同名字段；旧版读层字段即可显示首框。`legacy.arcRadius` 同步为 `min(rect.w,rect.h)/2`。镜像只写只读，不参与 v3 渲染。

| 旧 | 新 | 规则 |
| --- | --- | --- |
| 层字段 | `boxes[0]` | 同名复制；层上原字段保留但 v3 渲染不读 |
| `anchor` | `rect` 中心 | `resolveAnchor()` → `cx,cy`；反推 `x=cx-w/2, y=cy-h/2` |
| 直排宽高 | `w,h` | 按码点估算（CJK 1.0em、拉丁 0.6em，不依赖 Canvas）：`w = clamp(0.9, Σem*fontSize/2048 + 0.04)`；`h = fontSize*lineHeight/2048 * max(1, 行数)` |
| 弧排宽高 | `w=h` | `2*arcRadius`，最小 0.1 |
| 贝塞尔宽高 | `w,h` | 0.8 × 0.3（路径包围盒近似） |
| `layoutMode` | `layout.kind` | straight/arc/bezier 原样；其余 `kind='straight'` |
| `arcRadius` | `legacy.arcRadius` + 镜像 | 写入时 `min(w,h)/2`；渲染不读 |
| 旧角度/分布/朝向/`path` | `legacy.*` | 原样；弧排/贝塞尔渲染仍读 |

**幂等**：`_v===3` 直接 `clampBox`，不再迁移。**旧版降级**：旧代码读 v3 时只认 `boxes[0]`（需要在旧版读取处加一行；本方案只要求新代码写 `_v:3` 并保留 `content` 等旧字段，旧版仍能显示首框）。

## 3. 框内排版 `layoutInRect`（新增）

### 3.1 输入输出

```js
/**
 * @param box    TextBoxV3（rect/align/valign/lineHeight/autoShrink/overflow）
 * @param measure (ch, fontStr) => widthPxAtSize   // 与 text-bake 的注入一致
 * @param base   2048
 * @returns { glyphs:[{ch,x,y,angle,fontSize}], lines, shrunkFontSize, overflowed, contentW, contentH }
 *   x/y 为框局部 UV（0..1，左上原点）；angle 恒 0（形变在 §4 之后做）
 */
```

### 3.2 步骤

| 步骤 | 做什么 | 规则 |
| --- | --- | --- |
| 1 | 拆段 | `content.split('\n')`；空段保留为空行 |
| 2 | 分词 | CJK/全角标点：每字一个 token；拉丁：连续字母数字为一个 token，空格为分隔；连字符可断 |
| 3 | 贪心换行 | 当前行宽 + token 宽 ≤ `rect.w*2048` 则加，否则换行；单 token 超宽按字符硬断 |
| 4 | 行高 | `lineH = fontSize * lineHeight`；总高 = `lines * lineH` |
| 5 | autoShrink | 若 `总高 > rect.h*2048` 或 `maxLineW > rect.w*2048`：`k = min(availH/totalH, availW/maxLineW)`；`fontSize = max(minFontSize, fontSize*k)`，重跑 3–4，最多 3 轮 |
| 6 | 溢出策略 | `wrap`：保留多行，仍超则按 `autoShrink`；`shrink`：退化为单行缩字号；`clip`：丢弃越界行/字；`allow`：P0 映射为 `clip` + 黄色角标（P1 实现真溢出） |
| 7 | 水平对齐 | `left` 行首 x=0；`center` 行首 x=(1-lineW)/2；`right` x=1-lineW；`justify` 非末行均分字距（P1） |
| 8 | 垂直对齐 | `top` 首行基线 = lineH/2；`middle` 偏移 (rect.h - totalH)/2；`bottom` 偏移 rect.h-totalH |
| 9 | 输出 | 每字 `x=(行首+字前半宽)/rect.w`，`y=(行顶+fontSize*0.8)/rect.h`（基线近似），`fontSize=fontSize/2048` |

### 3.3 与旧路径的关系

- `layout.kind='straight'` → `layoutInRect`。
- `layout.kind='arc' | 'bezier'` → 复用 `layoutOnPath`，但路径建在**框局部空间**：弧心 = 框中心，半径 = `min(rect.w,rect.h)/2*0.92`；贝塞尔路径点由 `legacy.path` 映射到框内。字形输出再换算到框局部 UV。
- 其余 7 种形状 → 先 `layoutInRect`（可多行），再逐字形走 `text-warp.warpGlyph`（位置/旋转/纵向缩放），最后光栅化（§04，无位图重采样）。

## 4. 单框烘焙

### 4.1 位图规格

| 项 | 预览 | 导出 |
| --- | --- | --- |
| 像素尺寸 | `R=min(1024, 512/max(w,h))`；`bw=ceil(w*R)`, `bh=ceil(h*R)`（宽高比 = rect） | `R=min(exportRes, 2048/max(w,h))`；`bw=ceil(w*R)`, `bh=ceil(h*R)` |
| 通道 | R=A=遮罩；G/B 写 0（合成时按常量写） | 同左 |
| 缓存 | `state.boxBaked[boxId] = {pixels,w,h,sig,coverage,alphaMax,shrunkFontSize,overflowed}` | 导出时临时，用完释放 |
| 上限 | 24 框 × 平均 256×256×4 ≈ 6–25MB，LRU 32MB | 单框 ≤16MB，顺序处理 |
| 脏标记 | `boxShapeSig`：content/font/weight/fontSize/letterSpacing/lineHeight/align/valign/autoShrink/overflow/fill/stroke/shadow/layout/rect.w/h | 变了才重烘 |

### 4.2 烘焙流程

```
bakeBox(box, res):
  1. lay = box.layout.kind in (straight|arc|bezier) ? layoutInRect/layoutOnPath : layoutInRect
  2. 画布 bw×bh（宽高比 = rect），ctx 清空，设置 shadow/stroke/fill
  3. 逐字 translate(g.x*bw, g.y*bh) rotate(angle) scale(1,scaleY) fillText/strokeText
      // 字号：fontPx = g.fontSize * bw（layoutInRect 已按框宽归一）
  4. 无位图重采样（N13）；G/B 清零由合成阶段按框常量写入
  5. getImageData(0,0,bw,bh) → R=A=alpha（G/B 清零），算 coverage/alphaMax
  6. 返回 {pixels,res,sig,coverage,alphaMax,shrunkFontSize}
```

- **单位铁律**（沿用 `js/text-bake.js:61-67` 的教训）：布局全程 UV；`measure` 用「字号×res/2048 px」量再除 res。
- 阴影/描边按 `res/2048` 缩放；`alphaMax` 保留给着色器归一化。
- 失败：try/catch → 保留上一版位图 + toast；不白屏。

## 5. 层合成（替换 `text-bake.composite`）

### 5.1 目标

所有可见层 → 一张 `res×res` RGBA（`res=1024` 预览 / 2048 导出）：

```
R = 自下而上 over 合成的字面遮罩
G = 最上层贡献像素的材质槽（0..6）
B = 最上层贡献像素的 heightOffset（0..1 → 0..255）
A = 该像素是否有字（0/255）
```

### 5.2 算法（按框 AABB）

```
compositeAtlas(layers, boxBaked, res, opts={excludeBoxId, onlyLayerId, ghost=true, editScope, activeLayerId}):
  out = new Uint8ClampedArray(res*res*4)
  list = 可见层按 z 升序 → 层内可见框按 z 升序
  for box of list:
     if excludeBoxId === box.id: continue
     if onlyLayerId && layer.id !== onlyLayerId: continue
     sa0 = layer.opacity (0..1)
     // 进层隔离：非活动层整体 35% 幽灵（不是隐藏）；导出 ghost=false
     if (ghost && editScope === 'layer' && layer.id !== activeLayerId) sa0 *= 0.35
     slot = round(clamp(material,0,6)); hb = round(heightOffset*255)
     AABB = rotatedRectAABB(box.rect, box.rotation, res)  // 扩 2px
     for py in AABB:
       for px in AABB:
         local = inverseTransform(px+0.5, py+0.5, box)   // 见 5.3
         if local 不在 [0,1]²: continue
         sa = bilinearAlpha(boxBaked[box.id], local) * sa0
         if sa <= 0.004: continue
         o = (py*res+px)*4
         dA = out[o]/255
         nA = sa + dA*(1-sa)
         out[o]   = nA*255
         out[o+1] = slot
         out[o+2] = hb
         out[o+3] = 255
  return {pixels:out,res,count,sig,alphaCount}
```

### 5.3 逆变换（单一公式，预览/合成/导出共用）

设框中心 `c=(rect.x+w/2, rect.y+h/2)`，旋转 `θ`，缩放 `s`（`rect` 已是最终尺寸，`s` 只参与手柄基准，不参与渲染）：

```
p  = (px/res, py/res) - c
p' = R(-θ) · p                     // R(-θ)=[[cosθ, sinθ],[-sinθ, cosθ]]
local = p' / (rect.w, rect.h) + 0.5
```

`local ∈ [0,1]²` 即框内；采样 `bilinearAlpha(bitmap, local)`。**badge 画布是正方形**，UV 各向同性，无需再修正宽高比。

### 5.4 签名与缓存

```
atlasSig = layers.map(l => `${l.id}:${l.visible}:${l.opacity}:${l.z}:${l.boxes.map(b =>
  `${b.id}:${b.z}:${b.visible}:${b.material}:${b.heightOffset}:${b.rotation}:${b.rect.x},${b.rect.y},${b.rect.w},${b.rect.h}:${bakeVersion[b.id]}`).join(',')}`).join('|')
```

- `sig` 未变 → 复用纹理，零上传。
- 任一框 `transform` 变 → 只重合成（`bakeVersion` 不变）。
- 任一框 `shape` 变 → `bakeVersion++` → 重合成。

## 6. GPU 拖拽预览（`uPass=3`）

### 6.1 为什么不走「每帧 CPU 重合成」

- 1024²×4 = 4MB 拷贝 + putImageData + 纹理上传，60fps 下 ≥240MB/s，核显边际；
- 12 框时任何一次全量重合成都会把帧预算吃光；
- GPU 预览只更新 4 个 uniform，纹理零上传。

### 6.2 实现

| 件 | 规格 | 生命周期 |
| --- | --- | --- |
| `previewUniforms` | `createUniforms()` + `uPass=3`；新增 `uBoxInv`(mat3)、`uBoxMat`(float)、`uBoxHeight`(float)、`uBoxPx`(float) | init 一次 |
| `previewFilter` | 同一份片元源码；`try/catch` 失败则禁用预览（CPU 兜底） | init 一次，永不重建 |
| `previewSprite` | 全画布 `Texture.WHITE`，`position(0,0)`，`width/height=canvas CSS 尺寸`；加在 `textSprite` 之后 | init 一次 |
| 框位图纹理 | 拖拽开始时按需上传该框 baked 位图（≤512²），拖拽结束不销毁（缓存） | 每框 1 张，LRU |

**必须同步的状态**：

- `renderer.tick()` 的 uniform 列表加上 `previewUniforms`（`uTime/uAaPx/uViewScale/uViewOffset`），否则 `badgeUv` 与主 Pass 不一致。
- `main.sync()` 里对 `previewUniforms` 调用 `NS.shader.syncUniforms(...)`（底板裁切、`uBaseClip/uClipMode/uBaseUv*` 等全部要同源），再覆盖 `uBoxInv/uBoxMat/uBoxHeight/uBoxPx/uTextOn/uTextTex`。
- `uBoxInv` 以 `Float32Array(9)` 或 Pixi 支持的 `mat3` 形式上传；每次 `pointermove` 只改这 9 个数。

**GLSL 分支**（必须加在 `index.html:466` 文本 Pass 之前；否则 `uPass>1.5` 会先返回。复用 `matRegion/shade`）：

```glsl
if (uPass > 2.5) {
  if (uTextOn < 0.5) { gl_FragColor = vec4(0.0); return; }
  vec2 luv = (uBoxInv * vec3(badgeUv, 1.0)).xy;   // badge UV → 框局部 UV
  if (luv.x < 0.0 || luv.x > 1.0 || luv.y < 0.0 || luv.y > 1.0) { gl_FragColor = vec4(0.0); return; }
  float a = texture2D(uTextTex, luv).a;
  if (a <= 0.004) { gl_FragColor = vec4(0.0); return; }
  // 底板裁切：复用 uBaseClip/uClipMode 分支（与文本 Pass 相同）
  float e = 1.5 / max(uBoxPx, 1.0);   // 框位图长边像素，保证梯度步长与预览分辨率匹配
  float aL = texture2D(uTextTex, luv - vec2(e,0.0)).a;
  float aR = texture2D(uTextTex, luv + vec2(e,0.0)).a;
  float aD = texture2D(uTextTex, luv - vec2(0.0,e)).a;
  float aU = texture2D(uTextTex, luv + vec2(0.0,e)).a;
  float bend = 2.5 * (0.35 + uBoxHeight);
  vec3 N = normalize(vec3(-(aR-aL)*bend, -(aU-aD)*bend, 1.0));
  vec3 col = shade(N, matRegion(uBoxMat));
  gl_FragColor = vec4(col * a, a);
  return;
}
```

**`uBoxInv` 构造**（JS，列主序 mat3；`ct=cosθ, st=sinθ`）：

```
// local = R(-θ)·(badge - c) / (w,h) + 0.5
//      = [ ct/w,  st/w, 0 ]   [bx]     [ -ct*cx/w - st*cy/w + 0.5 ]
//        [ -st/h, ct/h, 0 ] * [by]  +  [  st*cx/h - ct*cy/h + 0.5 ]
//        [ 0,     0,    1 ]   [1 ]     [ 1 ]
uBoxInv = [ct/w, -st/h, 0,
           st/w,  ct/h, 0,
           -ct*cx/w - st*cy/w + 0.5,
            st*cx/h - ct*cy/h + 0.5,
            1];
```

> 注意：这里 `uBoxInv` 作用于 **badge UV**，与相机无关；相机变化不影响它。

### 6.3 交互时序

| 时机 | 动作 |
| --- | --- |
| pointerdown 命中框 | 记录 `dragBoxId`；重合成一次 atlas（排除该框）；计算 `uBoxInv`；上传该框位图；`previewSprite.visible=true` |
| pointermove | 只更新 `uBoxInv`（移动/旋转/缩放）；`uBoxMat/uBoxHeight` 不变 |
| pointerup | 重合成 atlas（含该框新变换）→ 上传 → 隐藏 preview → 120ms 后释放临时状态 |
| Esc / 取消 | 恢复 before 变换 → 重合成 → 隐藏 preview |

### 6.4 已知限制与兜底

- **z 序瞬态**：预览 Sprite 在整个文本 Pass 之上，拖拽期间活动框会盖住同层/其它层更高 z 的框。持续时间 ≤ 一次拖拽；松手立即合回。若不可接受，改为 3 段 atlas（下/活动/上），成本 +1 人日（N5）。
- **Filter 失败**：`previewFilter` 初始化失败 → `previewEnabled=false`，退回「每帧 CPU 重合成（512）+ 纹理 update」，帧率目标降到 ≥30fps。
- **纹理单元**：预览与主 Pass 是两次独立 draw，各自最多 10 个 sampler；**不新增第 11 个**。评审稿「单框预览 +1 = 6」的计数口径有误，以 `renderer.diagnose().caps.textureUnits` 实测为准。
- **uniform 预算**：新增 `mat3`（3 个 vec4）+ 3 个 float；若 `diagnose().caps.fragVecs` 余量 <4，把 `uBoxMat/uBoxHeight/uBoxPx` 打包成 `vec3`，或把槽/高度写进框位图的 G/B 通道（省 2 个 float）。

## 7. 导出（修 N6）

### 7.1 现状问题

`js/exporter.js:262`：`const textRes = Math.min(1024, res);` → 2048/4096 导出时文字最多 1024，放大后发虚，与总册 S6 的「形状偏差 ≤1px@2048」无法同时成立。

### 7.2 新流程

| 步骤 | 动作 | 内存 |
| --- | --- | --- |
| 1 | `target = res`（2048/4096） | — |
| 2 | 清空 `atlas = new Uint8ClampedArray(target*target*4)`（16MB@2048） | 16MB |
| 3 | 逐层逐框：`bakeBox(box, resBox)`（`resBox=clamp(maxSidePx,256,2048)`，内部已含 `warpGlyph`）→ 写入 atlas 的 AABB → 释放 box 位图 | 16MB + 16MB = 32MB |
| 4 | `Texture.fromBuffer(atlas.pixels, target, target, NPM)` | +16MB GPU |
| 5 | 复用 `exportTextFilter`（`uPass=2`）渲染 | — |
| 6 | 结束释放 atlas/box 纹理 | 回落到基线 |

**降级**：若 `performance.memory.usedJSHeapSize` 峰值 > 64MB 或浏览器抛 OOM → 自动降到 1024 并在状态行提示「导出文本已降为 1024（内存保护）」。

> 4096 导出的限制：本方案单框位图上限 2048，4096 时文字会被放大 2×（形状仍正确，锐度下降）。若必须 4096 文字锐利，把上限提到 4096，单框内存 ×4、峰值 >128MB，列为 P2；P0 导出面板对 4096 给出「文本按 2048 重烘」提示。

## 8. 上限与预算

| 项 | 值 | 依据 |
| --- | --- | --- |
| 文本层数 | 8 | UI/缩略图/历史可控；atlas 合并后无 shader 槽位限制 |
| 单层框数 | 12 | 12 框 @1024 合成 ≈6–8ms |
| 全局框数 | 24 | 24 × 512² ×4 ≈25MB |
| 单框预览位图 | 长边 128–512，宽高比 = rect | `R=min(1024,512/max(w,h))` |
| 单框导出位图 | 长边 256–2048，宽高比 = rect | `R=min(exportRes,2048/max(w,h))` |
| 单框重烘 | ≤6ms | 中文 30 字 @512 |
| 单次合成 | ≤8ms | 12 框 bbox 循环 |
| 拖拽 | ≥50fps | GPU 预览，目标 60 |
| 松手到完成 | ≤200ms | 合成 + 上传 |
| 内存 | ≤48MB 稳态 / ≤64MB 导出峰值 | box 位图 + atlas + 历史 |
| 预览 atlas 分辨率 | P0 固定 1024；P1 在 `zoom≥1.5` 且框数 ≤6 时临时升 2048 | 升 2048 合成成本 ×4，只在看细节时开；导出始终按目标 res |

> Q3「超预算升 2048」的实现口径（N14）：P0 先固定 1024，超预算时优先降预览质量而不是升分辨率；导出按目标分辨率重烘。P1 用 `test/text-perf.html` 实测后再决定是否启用「高倍缩放升 2048」。

> **残差风险（R11）**：G/B 在合成时按像素写常量，但着色器用单个 sampler + LINEAR 采样整张 RGBA，无法只对 G 做 NEAREST。两个不同材质框紧贴时，边界 1 texel 内 G 会线性混合，可能出现 ≤1px 色边。P0 接受（alpha 边缘通常盖住）；P1 可把 atlas 升 2× 或加一张 NEAREST 的槽位贴图（需评估纹理单元）。

## 9. 文件级改动

| 文件 | 改动 | 风险 |
| --- | --- | --- |
| `js/text-layers.js` | 新增 v3 schema、`clampBox`、`migrateV2toV3`、`boxShapeSig`；保留旧导出名兼容 | 高：迁移必须幂等、未知字段保留 |
| `js/text-layout.js` | 新增 `layoutInRect`、`wrapTokens`、`measureLine`；保留 `layoutOnPath` | 中：单位铁律 |
| `js/text-bake.js` | 新增 `bakeBox`、`compositeAtlas`；旧 `bake/composite` 保留给导出过渡或删除 | 高：替换主路径 |
| 新增 `js/text-warp.js` | `warpGlyph` / `warpGlyphs` / `WARP_KINDS` | 中 |
| `js/main.js:298-503` | `TEXT_MAX=8`；`state.boxBaked/boxPrev`；`refreshBox/compositeAtlas`；`applyTextOp`；替换 `addTextLayer/applySnapshotParams/onReset/syncTextPass` 的旧调用 | 高：主状态机 |
| `js/renderer.js:60-140` | 新增 `previewUniforms/previewFilter/previewSprite`；`setPreviewBox(box, bitmap)`；`clearPreview()` | 中 |
| `js/renderer.js:321-338` | `setTextTexture` 支持 `sig` 未变复用；新增 `setTextTextureFromCanvas`（CPU 兜底） | 低 |
| `js/exporter.js:259-305` | 逐框重烘 + 新合成；删除 `min(1024,res)` | 中 |
| `index.html:165-174` | 新增 `uBoxInv/uBoxMat/uBoxHeight/uBoxPx` 声明；在 `:466` 文本分支**之前**加 `uPass=3` 分支（或把文本条件改为 `uPass>1.5 && uPass<2.5`） | 中：顺序错会让预览被文本分支吞掉 |
| `js/shader.js:271-278` | `syncTextLayers` 不再要求逐层 baked，只按 `visible` 返回层列表并写 `uTextOn`（保持函数名/签名兼容） | 低 |
| 测试 | 新增 `test-text-bake-v3.cjs`；回归 `test-text-bake.cjs` / `test-text-cache.cjs` | — |

## 10. 验收

- [ ] 3 框：改第 1 框字号，第 2/3 框 `bake` 计数不变（S1）。
- [ ] 12 框拖拽 ≥50fps；松手 ≤200ms（S3）。
- [ ] 角缩放 2×：字号读数同比 ±1px@2048；边缩放只改单轴（S4）。
- [ ] 2048 导出与 1024 预览下采样：alpha 差 ≤8/255、覆盖率差 ≤0.5%（S6）。
- [ ] 旧 v2 快照迁移：`boxes.length===1`、`content` 不变、未知字段保留（Node 断言）。
- [ ] 空层/隐藏层/锁定层：不崩、不误画、有提示。
- [ ] `renderer.diagnose().caps` 显示纹理单元未超 10/下限 8；预览 Filter 失败时降级可用。

## 变更记录

| 日期 | 版本 | 变更 |
| --- | --- | --- |
| 2026-11-24 | v1.0 | 首版：v3 模型、layoutInRect、框级烘焙、bbox 合成、uPass=3 预览、导出 2048 |
