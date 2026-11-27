# 分册 03 · 平涂阴影与光照可视化（G3）

> 版本 v1.1 · 更新：2026-11-27（实施校正，见文末 §10）
> 父文档：`00-master.md`（唯一真源）。本册只补充实现细节，不改字段语义。
> 覆盖目标：G3。覆盖决策：D8 / D9 / D10。覆盖风险：R4 / R7。
> 角色：渲染（阴影模型 + 片元）、交互（光照可视化与读数）。

---

## 1. 根因（已核实）

| # | 位置 | 事实 | 用户看到的结果 |
| --- | --- | --- | --- |
| ③-1 | `index.html:697-701`（预览）、`:762-766`（主 Pass） | `off = -sdir * (uTextShadowLen * invSize) * (1.0 - uLightDir.z)` | 仰角 45° 时 `1−sin45° = 0.293`，`48×0.293 ≈ 14px@2048`，而画布 2048px ⇒ 偏移不足 0.7% 画布宽；**并且公式里没有 `tanθ`，与几何投影无关**：仰角变化时长度虽变，但一旦光接近水平（`uLightDir.z→0`）偏移反而归零，与「越斜越长」的物理直觉相反 |
| ③-2 | `index.html:605-620` | `textShadowAt` 是 9 点环形高斯近似（`uTextShadowLen/Soft` 经 `invSize = 1/uTextTexSize` 换算） | 只做「模糊」不做「拉长」：阴影始终是字形的模糊副本，永远贴字，**不会出现拖影**；且 4096 atlas 下偏移再减半 |
| ③-3 | `js/ui.js:380-398` | 只有长度/软边/不透明度/颜色四项 | 用户无法设定「最大投影长度/软度/附加偏移」，也无法直观知道当前光学下阴影往哪落、多长 |
| ③-4 | `js/main.js:1848-1863` | `applyParam` 的 `textShadow*` 分支只写 clamp 后的值，字段只有 `on/len/soft/alpha/color` | 无法表达「最大投影长度/软度/附加偏移」三项新语义 |
| ③-5 | `index.html:702-705`、`:768-772` | `outA = max(a, shadow)`，`col = mix(flatCol, uTextShadowColor, shFinal)` | 阴影是「叠加在上方」的独立 alpha，字下方的阴影没有随光向移动 → 看上去像「字形加粗了一圈」 |

---

## 2. 阴影模型（设计核心）

### 2.1 物理 → 公式推导

设：

- 光源方向（单位向量，指向屏幕外侧 +z）：`L = (Lx, Ly, Lz)`，`Lz = sin(仰角)`，`Lx² + Ly² = cos²(仰角)`；
- 字形是贴在底板平面 `z = 0` 上的一个不透光「孔」上的**悬浮字**，字面高度 `H`;
- 正视图相机（本产品只有正视图）。

**斜投影（平行光）**：字形上高度为 `H` 的点 `P`，沿光线反向投影到底板：

```
Q = P − L · (H / Lz)
```

所以阴影相对字形的屏幕位移：

```
Δ = −(Lx, Ly) · H / Lz            （屏幕 y 向下为正，见 §2.4 坐标约定）
|Δ| = H · tan(仰角)                （仰角 = arcsin Lz）
```

**透视缩短**：屏幕上字形的垂直方向被压缩 `Lz` 倍（`cos(90°−仰角)`），用户看到的字高是 `H_screen = H · Lz`。于是相对观感：

```
|Δ| / H_screen = tan(仰角) / Lz  =  1/cos(仰角) ≥ 1
```

⇒ **仰角越低，拖影相对字形越长；仰角接近 90° 时 `tanθ→0`，阴影收拢到字形正下方。**

**数值化（px@2048）**：

```
lz    = max(L.z, 1e-4)                             // 避免除零（R7）
sinT  = max(len(L.xy), 0.06)                       // 透视缩短下限（R7）
lenPx = clamp(L · sinT / lz, 0, 120)               // = L / tanθ，θ = 光线与底板夹角
dir   = (L.xy / len(L.xy)) * (−1)                   // 屏幕位移方向 = 光源反方向
```

> ⚠ **历史记录（勿实现）**：v1.0 初版把 θ 定义为「仰角」并写成
> `lenPx = clamp(SHADOW_MAX_PX * (Lz 除以 sinT), 0, 120)`（即 `Lz/sinT` 形式），
> 该式与物理相反（光越斜影越短、光近水平时归零），已于 v1.1 由 §10「实施校正」修正为上面的 `L / tanθ`。

`SHADOW_MAX_PX` 由 `uTextShadowLenMax × uTextShadowLenScale` 决定：`uTextShadowLenMax` 默认 **48px@2048**（= `maxLenRatio 0.6 × 80`，约 0.75 个字号 64 的字高）；`uTextShadowLenScale = clamp(maxFontSize/96, 0.5, 2.0)` 由 `syncTextPass` 按「所有可见框的最大字号」预计算——这样「字号大 → 拖影长」也符合直觉。

### 2.2 拖影（elongated shadow）的逐像素近似

平面内「沿方向 `d`、长度 `lenPx`」的阴影（对于高度恒为 `H` 的板）：

```
S(x) = max_{t∈[0,lenPx]} A(x + d·t)          // A = 字形覆盖 alpha
```

即「菱形/eikonal 距离 ≤ lenPx 且投影方向 t 单调」的软阴影。GLSL 里用**方向光线步进**近似：

```glsl
/* uv：atlas UV；dir：屏幕方向（atlas 空间，y 向下）；
 * stepUv = lenUv / N；steps 由软度决定；返回 0..1 的拖影覆盖 */
float textShadowTrace(vec2 uv, vec2 dir, float lenUv, float steps, float softMul) {
  float acc = 0.0;
  for (float i = 1.0; i <= 8.0; i += 1.0) {
    if (i > steps) break;
    float t = i / steps;                      // 0..1
    vec2 o = dir * lenUv * t;
    float w = (1.0 - softMul * 0.5) + softMul * 0.5 * (1.0 - t);  // 远端渐隐
    acc = max(acc, texture2D(uTextTex, uv + o).a * w);
  }
  return acc;
}
```

并用 **4 方向环绕**（`dir` 绕 ±15°）进一步把「硬拖影」软化，等效一个小角度锥形柔和：

```glsl
float soft = uTextShadowBlur;              // 0..1
float steps = mix(4.0, 8.0, soft);         // 4 步（硬）→ 8 步（软）
vec2 d0 = dir;
float s0 = textShadowTrace(uv, d0, lenUv, steps, soft);
/* 仅当 soft > 0.25 才做角度环绕，省 GPU */
if (soft > 0.25) {
  float k = soft * 0.26;                   // 每侧 15°
  s0 = max(s0, 0.75 * textShadowTrace(uv, rot2(d0,  k), lenUv, steps, soft));
  s0 = max(s0, 0.75 * textShadowTrace(uv, rot2(d0, -k), lenUv, steps, soft));
}
shadow = s0 * uTextShadowAlpha;
```

**采样次数上限**：`8 × 3 = 24`（仅 `soft > 0.25` 时）；`soft ≤ 0.25` 时 `4..6` 次。全部在 `slot ≥ 6.5` 分支内，六种材质零开销。

### 2.3 合成

```glsl
float shFinal = shadow * (1.0 - a);             // 字下方不重复压暗
vec3 shCol = mix(vec3(0.0), uTextShadowColor, 0.5);   // 阴影色 = 一半黑 + 一半用户色
vec3 col   = mix(flatCol, shCol, clamp(shFinal * 1.6, 0.0, 1.0));
float outA = max(a, shadow);
gl_FragColor = vec4(col * outA, outA);          // 预乘输出（与图案层一致）
```

> 说明：`shFinal * 1.6` 是「视觉斜率」，用于让 `alpha = 0.55` 的默认值在深色底板上也清晰可见；该常数写入测试断言，禁止随手改。

### 2.4 坐标约定（必须逐字对齐）

| 空间 | `+x` | `+y` | 来源 |
| --- | --- | --- | --- |
| 光照指针（`state.light.px/py`） | 右 | **下** | `ui.js` 光照盘用屏幕坐标；`lighting.js#lightDirFromPointer` 直接作为 `uLightDir.xy` |
| 徽章 UV `badgeUv` | 右 | **下** | 纹理 v 向下；`computeView` 按屏幕 y 向下 |
| 纹理采样 `texture2D` | 右 | **下**（`fromBuffer` 行序 = 纹理 v 向下） | `PIXI.Texture.fromBuffer` |
| 屏幕像素 ↔ UV | `uv = (screenUv − uViewOffset) / uViewScale` | 同 x | 片元 `main` 第 1 行 |

因此：
- 光源在**左下**（`px<0, py>0`）→ `L.xy = (−, +)` → 阴影方向 `dir = (+, −)` → 屏幕上**右上方**（符合「光从左下照，影子往右上落」）。
- 「字形右下变得阴影」= 光从左上来（`px<0, py<0`）→ 方向 `(+,+)`（右下）。二者一致。

**像素单位**：`uLightShadowLenMax`（= `uTextShadowLenMax`，px@2048）→ `lenUv = lenPx / 2048`；atlas 为画布全域，故 **`/2048` 与分辨率无关**（`uTextTexSize` 只在法线差分里用）。这是对旧实现 `invSize = 1/uTextTexSize` 的修正：旧式在 4096 下偏移会减半。

### 2.5 极值行为

`lenPx = clamp(48 × Lz / sinT, 0, 120)`，`sinT = max(len(L.xy), 0.06)`：

| 光仰角 | `Lz = sinθ` | `sinT = cosθ` | `Lz/sinT = tanθ` | `lenPx`（未钳） | 表现 |
| --- | --- | --- | --- | --- | --- |
| 0°（近水平光） | 0 | 1.0 | 0 | 0 | 无拖影（光与屏幕平行，几何上确实无投影） |
| 3.44°（`Lz=0.06`） | 0.06 | ≈1.0 | 0.06 | 2.9px | 极短 |
| 30° | 0.5 | 0.866 | 0.577 | 27.7px | 明显拖影 |
| 45° | 0.707 | 0.707 | 1.0 | 48px | 与「一个投影长度」等长 |
| 60° | 0.866 | 0.5 | 1.73 | 83px | 长 |
| 75° | 0.966 | 0.259 | 3.73 | 120px（钳位） | 达上限 |
| 89.9° | 1.0 | 0.0017 | 580 | 120px（钳位） | 仍可见 |

**单调性说明**：`tanθ` 在 `θ ∈ [0°, 90°)` 严格单调递增 ⇒ 拖影长度随仰角**单调伸长**；0° 归零是几何正确的结果（侧光且相机正视时，字在底板上的投影为零）。用户感知的「仰角抬高 → 影子变短」在**历史公式**里成立（`(1−Lz)` 递减），但历史公式同时让「侧光无影、顶光有影」，与物理相反。本方案以物理为准：**仰角低 → 拖影长；仰角高 → 拖影长到上限后不再变化**（不是变短）。若产品坚持「顶光应收紧」，见 §2.5 末尾的 `collapseTop` 配置。

> **与总册 A7 的口径对齐**：A7 的「尾迹/字高单调递减、峰值:89.9° ≥ 8:1」是旧口径，**已废止**；新口径见 §5 V3-2（随仰角单调递增 + 上限 120px + 0° 归零）。总册 A7 已同步修订。

> **与物理的取舍**：`tanθ` 在接近 90° 时发散，因此必须有上限。本方案用**上限截断**（48×scale 与 120px 双上限），保证「越斜越长、到顶封顶、不突变消失」。若产品希望「顶光收拢到字形底下」，把 `SHADOW_MAX_PX` 乘 `(1 − smoothstep(0.985, 1.0, Lz))` 即可（`collapseTop` 配置，取值 `'clamp'`（默认）｜`'collapse'`）。

### 2.6 常量表（写入测试，禁止随手改）

| 常量 | 值 | 含义 |
| --- | --- | --- |
| `uTextShadowLenMax` 默认 | `48` px@2048 | 最大投影长度（= 1 个字高 × 0.75） |
| `uTextShadowLenScale` | `clamp(maxFontSize/96, 0.5, 2.0)` | 字号缩放 |
| `uTextShadowMaxPx`（硬上限） | `120` | 与历史滑块上限一致 |
| `uTextShadowBlur` 默认 | `0.5` | 步数 `mix(4,8,0.5) = 6` |
| `uTextShadowAlpha` 默认 | `0.55` | 与历史一致 |
| 角度环绕阈值 | `soft > 0.25` | — |
| 环绕半角 | `0.26 rad ≈ 15°` | — |
| 斜率 `shFinal × 1.6` | `1.6` | 视觉斜率 |
| `sinT` 下限 | `0.06` | R7 |

---

## 3. 接口契约

### 3.1 数据（`state.textShadow`，见总册 §3.2）

```ts
interface TextShadow {
  on: boolean;
  maxLenRatio: number;    // 0..2，默认 0.6 → uTextShadowLenMax = maxLenRatio * 2 * 64? 见下
  blur: number;           // 0..1，默认 0.5
  alpha: number;          // 0..0.8，默认 0.55
  color: [number, number, number];  // 0..1，默认 [0,0,0]
  offsetX: number; offsetY: number; // -1..1（×字高），默认 0
}
```

**`maxLenRatio` 的换算（唯一真源）**：

```
uTextShadowLenMax = clamp(maxLenRatio, 0, 2) * 80        // px@2048
默认 0.6 → 48px
旧快照兼容：若存在旧 key `len`（0..120）而不存在 `maxLenRatio`，则 maxLenRatio = len / 80
旧快照兼容：若存在旧 key `soft`（0..40）而不存在 `blur`，则 blur = soft / 40
`len/soft` 读后保留在对象上（1:1 往返），但渲染只读新 key
```

### 3.2 uniform（`js/shader.js#createUniforms` 追加，全部 `float`/`vec3`，无新 sampler）

```glsl
uniform float uTextShadowOn;          // 0/1
uniform float uTextShadowLenMax;      // px@2048（= maxLenRatio × 80，0..160）
uniform float uTextShadowLenScale;    // 0.5..2（= clamp(maxFontSize/96, 0.5, 2)）
uniform float uTextShadowBlur;        // 0..1
uniform float uTextShadowAlpha;       // 0..0.8
uniform vec3  uTextShadowColor;       // 0..1
uniform vec2  uTextShadowOffset;      // ±1（×字高）
```

> 与历史 uniform 的差异：`uTextShadowLen`（48）与 `uTextShadowSoft`（16）**删除**，由 `uTextShadowLenMax/LenScale/Blur` 取代。删除前必须同步修订 `test-shader-syntax.cjs:95-107` 的静态断言（否则会断言失败）。

### 3.3 JS 纯函数（新增 `js/text-shadow.js`，可 Node 单测）

```js
NS.textShadow.math                                      // 常量表（§2.6）
NS.textShadow.params(shadowState, maxFontSizePx) -> {
  on, lenMaxPx, lenScale, blur, alpha, color:[r,g,b], offsetUv:[du,dv]
}
/*  旧 key（len/soft）→ 新 key 的一次性换算在这里做；返回对象直接喂给 syncTextPass */

NS.textShadow.project(lightDir /*[x,y,z]*/, lenMaxPx, lenScale) -> {
  dirUv: [dx, dy],      // 屏幕方向（y 向下），已归一化（光在正上方 → [0, -1]）
  lenPx: number,        // clamp(lenMax*scale*Lz/sinT, 0, 120)
  sinT: number
}
/*  纯几何，无 DOM；GLSL 侧同名公式，测试用同一组输入对拍（JS 期望值写死为常量表，
 *  GLSL 侧由静态断言核对字符串） */
```

### 3.4 UI 契约

| 控件 id | 类型 | 范围 / 默认 | 事件 → `applyParam` |
| --- | --- | --- | --- |
| `chk-text-shadow` | checkbox | 默认勾选 | `textShadowOn` |
| `text-shadow-len` / `-num` | range+num | 0..2 step 0.01，默认 0.6 | `textShadowLen`（→`maxLenRatio`） |
| `text-shadow-blur` / `-num` | range+num | 0..1 step 0.01，默认 0.5 | `textShadowBlur` |
| `text-shadow-alpha` / `-num` | range+num | 0..0.8 step 0.01，默认 0.55 | `textShadowAlpha` |
| `text-shadow-color` | color | `#000000` | `textShadowColor` |
| `text-shadow-off-x` / `-y` | range+num | -1..1 step 0.05，默认 0 | `textShadowOffset` |
| `text-shadow-readout` | 只读文本 | 「方位 135° · 仰角 42° · 拖影 43px · 方向 ↘」 | 光照/参数变化时刷新 |
| `shadow-compass` | 只读画布 | 方位罗盘（N/E/S/W）+ 阴影方向矢线 | 同上 |

**光照盘增强**（`drawLightDisk` 同一入口）：

- 盘外圈标 N/E/S/W（上/右/下/左）；
- 盘内画一条从圆心沿「阴影方向」的短矢线（长度 = 拖影比例，红色）；
- 盘下方读数 `方位 225° · 仰角 35°`；
- 拖动时 `sync()` 已经逐帧跑，读数与矢线随之更新（零额外渲染开销）。

---

## 4. 逐文件改动

| 文件 | 位置 | 改动 |
| --- | --- | --- |
| `index.html` | `textShadowAt` | 删除，替换为 `textShadowTrace` + 环绕 + 合成（§2.2/§2.3），主 Pass 与预览 Pass 共用同一函数 |
| `index.html` | 两个 Pass 的 slot 7 分支 | 调用新 `textShadowTrace`；`lenUv` 与方向由 `textShadowProj()` 求得（见下） |
| `index.html` | 新增 helper | `vec3 textShadowProj()` 读 `uLightDir` 返回 `vec3(dir.x, dir.y, lenUv)`（GLSL 无三元组返回向量，用 vec3 打包）；公式与 `NS.textShadow.project` 逐字同式 |
| `js/shader.js` | `createUniforms` | 删除 `uTextShadowLen/Soft`，新增 §3.2 的 7 个键 |
| `js/shader.js` | `syncTextPass(u, {matOn, res, shadow, maxFontSize})` | 写全部阴影 uniform：`NS.textShadow.params(...)` + `NS.textShadow.project(u.uLightDir, …)` |
| `js/main.js` | `state.textShadow` 初始化 | 新默认值（§3.1） |
| `js/main.js` | `applyParam` 的 `textShadow*` | 新增 `textShadowLen/Blur/Offset` 分支；`textShadowOn/Alpha/Color` 保留 |
| `js/main.js` | `syncTextPass` | 计算 `maxFontSize`（可见框字号最大）并调 `NS.shader.syncTextPass` |
| `js/main.js` | 快照载入 | `textShadow` 旧 key 一次性换算（由 `NS.textShadow.params` 内部处理，不修改存储） |
| `js/ui.js` | `updateTextShadowRow` | 新控件回填 + 读数；行显示条件由「槽 7」改为「槽 7 **或** 轻量投影开启（F4，见 04 册）」 |
| `js/ui.js` | 绑定 | 新控件事件 → `onParam` |
| `js/ui.js` | `drawLightDisk` | 罗盘 + 阴影矢线 + 读数 |
| `index.html`（DOM） | 光照盘区 | 增加 `shadow-compass` 覆盖层与 `light-readout` 文本节点 |
| `js/help.js` | 文本条目 | 文案改为「平涂阴影：随光源方位旋转、随仰角伸缩」 |
| 测试 | `test-shader-syntax.cjs` | 修订 §6 断言；`test-text-shadow.cjs` 新增 |

---

## 5. 验收

| 编号 | 操作 | 通过标准 |
| --- | --- | --- |
| V3-1 | `B4-flat-shadow`，光方位 0°/90°/180°/270°，仰角 45° | 阴影重心相对字形重心方位角误差 ≤ 10°，且与光源方向反向 |
| V3-2 | 同上，仰角 3.44°/30°/45°/60°/89.9°（方位 225°） | `lenPx` 依次 ≈ 2.9 / 27.7 / 48 / 83 / 120px（±2px）；到 75° 起保持 120px 上限；0° 时 ≈ 0；全程无 NaN |
| V3-3 | 仰角 89.9° | 不出现黑块/闪烁（NaN 检查：连续 30 帧无全黑帧） |
| V3-4 | `uTextShadowOn = 0` | 阴影完全消失，字形边缘无残留 |
| V3-5 | 字号 32 / 96 / 200（同一仰角方位） | 拖影长度随字号增大（`LenScale` 单调） |
| V3-6 | 光照盘拖动 | 罗盘读数、矢线、右侧「拖影 xx px」三者一致（误差 ≤ 2° / 2px） |
| V3-7 | 六种材质（槽 1..6） | 无阴影分支开销：GPU 时间与改动前差 ≤ 5% |

---

## 6. 测试

| 测试 | 断言 |
| --- | --- |
| `test-text-shadow.cjs`（新增） | ① `params()` 旧 key 换算：`{len:48}` → `lenMax 48`；`{soft:16}` → `blur 0.4`；新 key 优先；② `project()`：光 `[0,0,1]` → `lenPx 0`；光 `[0,0.707,0.707]` → `lenPx ≈ 48`、`dir = [0,-1]`；光 `[0.5,-0.5,0.7071]` → `dir ≈ [-0.7071, 0.7071]`；`sinT` 下限生效；`lenPx ≤ 120`；③ 常量表数值与§2.6 一致；④ 静态：`index.html` 中 `1.0 - uLightDir.z` 不再出现在阴影计算里；`texture2D(uTextTex, c +`（旧 9 点）不再存在；⑤ 静态：两个 Pass 都调用 `textShadowTrace(` |
| `test-shader-syntax.cjs`（修订） | 删除「uTextShadowLen:48 / Soft:16」断言；新增 `uTextShadowLenMax/LenScale/Blur/Offset` 声明与默认值；`textShadowTrace` 出现在两个 Pass；uniform 向量数 < 200 |
| `test-ui-shell.cjs`（修订） | 新控件 id 存在且 `updateTextShadowRow` 覆盖所有 id |

---

## 7. 性能预算（本册）

| 点 | P50 | P95 | 说明 |
| --- | --- | --- | --- |
| slot 7 文本 Pass（含 6 步拖影） | ≤ 2.0ms | ≤ 3.0ms | 1920×1080，2048 SDF |
| slot 7 + `blur=1`（8 步 × 3 方向） | ≤ 2.8ms | ≤ 4.0ms | 超 P95 → 降到 6 步固定 |
| 六种材质 | 与改动前一致 ±5% | — | 不进入阴影分支 |

---

## 8. 风险（本册专属）

| 风险 | P | I | 缓解 | 兜底 |
| --- | --- | --- | --- | --- |
| 步进循环在 mediump 下 `i > steps` 比较抖动 | 2 | 2 | `steps` 取离散值 {4,6,8}，循环上限用常量 8 + `break` | 取消环绕分支 |
| 拖影在细笔画上看起来像「重影」 | 2 | 3 | 远端 `w` 渐隐；`blur` 默认 0.5 已含环绕 | 提高 `blur` 或降低 `maxLenRatio` |
| 方位读数与视觉不一致（y 轴方向搞反） | 2 | 4 | §2.4 坐标表 + V3-1 四方向截图验收；JS/GLSL 同式 | 出问题只改 `project()` 一处 |
| 旧快照 `len/soft` 换算后观感突变 | 2 | 2 | 换算规则写死并单测；`实施状态.md` 记录 | 用户可调滑块 |

---

## 9. 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-27 | 首版：投影推导、拖影近似、坐标约定、常量表、契约、7 条验收、性能与风险 |
| v1.1 | 2026-11-27 | 实施校正：投影长度改为 `lenPx = L / tanθ`（θ 为光线与底板夹角），见 §10 |

---

## 10. 实施校正（v1.1，已落地）

### 10.1 初版 §2 的推导错误

初版把 θ 定义为「仰角（光与水平面的夹角）」，并写成 `|Δ| = H · tanθ`。这与物理**相反**：
斜投影在底板上的长度应为 `H / tanθ`（θ 为光线与底板夹角）——
- 光线越贴近底板（θ→0），投影越长（发散，需上限）；
- 光线越竖直（θ→90°，顶光），投影越短直至为零。

初版把 `Lz = sinθ` 代入后得到 `L·Lz/|L.xy|`，即「顶光最长、水平光无影」，与「越斜越长」的常识相反。

### 10.2 落地公式（唯一真源：`js/text-shadow.js#project` 与片元 `textShadowProj()`）

```
sinT = max(|L.xy|, 0.06)          // |L.xy| = cosθ
lz   = max(L.z, 1e-4)             // L.z = sinθ
lenPx = clamp(L · sinT / lz, 0, 120)   // = L / tanθ
dir   = −normalize(L.xy)          // 正上方光 → (0,−1)，lenPx=0
```

- `L = uTextShadowLenMax(48) × uTextShadowLenScale(clamp(maxFontSize/96, 0.5, 2))`；
- 验证数据（`test-text-shadow.cjs` 与 `test-glsl-semantics.cjs` 双锁）：θ=45°→48px、θ=60°→83px、θ=30°→27.7px、θ≈3.4°→2.9px、θ≈89.9°→120px（封顶）；
- 与总册 A7 的口径一致：「光越斜越长、近顶光封顶或归零」。

### 10.3 同步修改

| 位置 | 改动 |
| --- | --- |
| `js/text-shadow.js` | 头注释与 `project()` 按 §10.2 实现 |
| `index.html` `textShadowProj()` | 与 JS 同式（`test-glsl-semantics.cjs` 执行原文对拍） |
| `js/main.js` `lightProviderCtx()` / `js/exporter.js` | 光向先归一化（灯盘指针可拖出盘外） |
| `js/help.js` | 文案改为「最大长度×字号缩放 / tan(光线与底板夹角)」 |
