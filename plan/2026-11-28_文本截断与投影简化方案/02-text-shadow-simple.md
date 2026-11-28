# 02 · 文本投影简化（单层灰色复制偏移，随仰角）

> 文档状态：v0.1 草案（可评审）
> 定位：承接总册 §5 G2
> 范围：只定义「单层灰色复制偏移」阴影模型 + 数据契约变更 + 片元/JS/UI/导出改动；**本文件不改任何应用代码**
> 与总册关系：总册 D3/D4/D5/D6 决策的唯一可实现映射

## 0. 结论先行

1. **废弃 ray-march 纵深拖影**，改为**单层采样偏移复制**：`shadow(uv) = coverage(uv − dir·distUv)`。
2. **方位角定方向、仰角定距离**：`dir = −normalize(uLightDir.xy)`；`distPx = maxDist × length(uLightDir.xy) = maxDist × cos(仰角)`。
3. `maxDist`（`uTextShadowMaxDist`）为**最大偏移距离**（仰角=0° 时的偏移），默认 48px@2048、范围 0..120；顶光(仰角 90°)偏移归零。
4. 阴影对**所有文本槽位**生效（不再只 slot7 平涂），灰色默认 `[0.45,0.45,0.45]`。
5. 每像素采样从 4–24 次降到 **1 次**，文本 Pass GPU 成本下降。

## 1. 现状基线

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 长度公式 | `lenPx = L·tanθ`（随仰角发散） | `index.html:666-677` | 多步纵深拖影，非单层 |
| 拖影采样 | ray-march 4–24 步 | `index.html:681-718` | 复杂、多层纵深 |
| 参数 | `maxLenRatio/blur` | `js/shader.js:117`、`js/text-shadow.js:16-34`、`js/main.js:28` | 纵深语义 |
| 槽位门控 | 只拖 slot7 平涂 | `index.html`（`sl>=6.5` 判定） | 与「复制一份文本」不符 |

## 2. 数据模型（D3/D4/D5/D6）

### 2.1 阴影状态（新契约）

```ts
interface TextShadowV2 {
  on: boolean;                 // 默认 true
  maxDist: number;             // 最大偏移距离 px@2048，默认 48，0..120（仰角=0° 时的偏移）
  alpha: number;               // 0..0.8，默认 0.55
  color: [number,number,number];  // 灰色，默认 [0.45,0.45,0.45]
  offsetX: number; offsetY: number;  // 手动微调 -1..1
}
```

### 2.2 片元（GLSL 契约）

```glsl
/* 阴影方向 + 距离：方位角定方向、仰角定距离（单层偏移） */
float textShadowMask(vec2 uv) {
  if (uTextShadowOn < 0.5) return 0.0;
  vec2 h = uLightDir.xy;
  float hl = length(h);                      /* = cos(仰角)，也用于方向归一化 */
  vec2 dir = (hl < 1e-4) ? vec2(0.0, -1.0) : -h / hl;  /* 光源对面；顶光回退 (0,-1) */
  float distPx = uTextShadowMaxDist * hl;    /* 最大偏移 × cos(仰角)：仰角越斜偏移越大 */
  float distUv = distPx / 2048.0;
  vec2 o = uTextShadowOffset * distUv;       /* 手动微调 */
  return texture2D(uTextTex, uv - dir * distUv + o).g * uTextShadowAlpha;  /* 单次采样 */
}
```

> 删除：`textShadowProj` 的 `lenPx=L/tanθ` 计算、`textShadowTrace` 的 ray-march、`sl >= 6.5` 槽位门控。
> uniform：`uTextShadowMaxDist` 替代 `uTextShadowLenMax/uTextShadowLenScale/uTextShadowBlur`；`uTextShadowColor` 默认灰。

### 2.3 JS 侧（`js/text-shadow.js`）

```js
// params(shadowState) 返回 { on, maxDistPx, alpha, color, offsetUv }
// project(lightDir, maxDistPx) 返回 { dirUv, distUv }：dirUv=-normalize(L.xy)，distUv=maxDistPx*length(L.xy)/2048
// 旧 key 换算：maxLenRatio → maxDist = clamp(maxLenRatio*80, 0, 120)；len → maxDist = clamp(len, 0, 120)
```

## 3. 关键流程（片元）

```
文本 Pass（uPass=2）：
  1. badgeUv 0..1 外 discard（G1 后不触发）
  2. a = textCoverAt(tc) = G 覆盖度
  3. sharedClipDist 裁切
  4. 空像素（a≤0.004）：
       shadow = textShadowMask(tc)          /* 单次采样偏移，随方位角+仰角 */
       if shadow≤0.004 → 透明 return
       输出 shCol(=uTextShadowColor) × shadow（灰色副本）
  5. 字面像素（a>0）：正常着色（阴影在身后，不重复）
```

## 4. 文件级改动清单

| 文件 | 改动 | 函数/位置 | 风险 |
| --- | --- | --- | --- |
| `index.html` | `textShadowProj`+`textShadowTrace` → 单层 `textShadowMask`（方位角方向 + `maxDist×cos`距离）；删槽位门控 | `:666-718`、文本/预览 Pass | 片元语法（ES1.00） |
| `js/text-shadow.js` | `params/project` 改为 maxDist 语义 + 旧 key 换算 | 全文 | 低 |
| `js/shader.js` | `uTextShadowMaxDist` 替代 LenMax/LenScale/Blur；默认灰 `[0.45,0.45,0.45]` | `:117` | uniform 预算 −2 float |
| `js/main.js` | `state.textShadow.maxDist` 默认值 + `syncTextPass` 下发 | `:25-34`、`:599-620` | 低 |
| `js/ui.js` | 阴影控件：长度滑杆→最大偏移；颜色默认灰；删 blur | `:380-398`、`:914-963` | 低 |
| `js/exporter.js` | 下发 `uTextShadowMaxDist`（镜像 main） | `:448-472` | 低 |
| `test-text-shadow.cjs` | 增补「`maxDist×cos(仰角)` 距离/方位角方向/灰色默认」断言 | 全文 | 高 |

### 新增文件：无

## 5. 性能与内存预算

- 阴影采样 4–24 次 → **1 次**；文本 Pass GPU P95 目标 ≤ max(基线×0.9, 2.5ms)（下降）。
- 无新增纹理/sampler；uniform 净减 2 个 float。

## 6. 迁移与兼容

- 旧快照 `maxLenRatio/blur` 读取时换算为 `maxDist`（见 §2.3），序列化 1:1 保留未知字段。
- F4「材质轻投影」（`uTextShadowLightOn`）随 D5 一起删除。

## 7. 验收与风险

- **A3**：方位 0/90/180/270 四档，阴影方位角误差 ≤10°、在光源对面。
- **A4**：仰角 10/45/80 三档，偏移距离 = `maxDist×cos(仰角)`（误差 ≤2px@2048），仰角越斜偏移越大、顶光归零。
- 风险：灰色观感偏淡/暗（R2，可调 alpha/color）；`actualBoundingBox*` 无关（本册不涉）。

## 8. 待主控确认：Q1（是否所有槽位）、Q2（灰色值）、Q3（最大偏移 48px）、Q4（F4 是否删除）

## 附：对接锚点速查表

| 锚点 | 位置 |
| --- | --- |
| `textShadowProj` 长度 | `index.html:666-677` |
| `textShadowTrace` ray-march | `index.html:681-718` |
| 槽位门控 `sl>=6.5` | `index.html`（上一轮加入） |
| 阴影 uniform 默认 | `js/shader.js:116-118` |
| 参数模型 | `js/text-shadow.js:16-104` |
| state 默认 | `js/main.js:25-34` |
| UI 控件 | `js/ui.js:380-398`、`914-963` |
| 导出下发 | `js/exporter.js:448-472` |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v0.1 | 2026-11-28 | 首版：单层灰色复制偏移、`maxDist×cos(仰角)` 距离、片元/JS/UI/导出改动 |
