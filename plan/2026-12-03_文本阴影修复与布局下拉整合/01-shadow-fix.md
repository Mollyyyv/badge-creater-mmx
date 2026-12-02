# 分册 01：文本阴影参数修复

- 归属阶段：P1
- Owner：**R**（渲染）+ **I**（控件）
- 上游契约：[`00-master.md`](./00-master.md) §3.1
- 状态：待评审

---

## 1. 目标

阴影参数真正可用：调大就变长、缩小就变短，**在任何光照角度下都不会消失**；删掉两个从未生效的控件。

---

## 2. 根因（带位置与实测）

| 编号 | 根因 | 位置 | 实测 |
| --- | --- | --- | --- |
| **F1（主因）** | 阴影距离 = `maxDist × cos(仰角)` | `js/text-shadow.js#project`：`const hl = Math.hypot(hx, hy); distPx = maxDist * hl` | 48px 在仰角 60/75/89/90° 衰减为 24 / 12.42 / 0.84 / **0** px |
| **F2（次因）** | 滑块量程 `max=2`，数据默认 48、上限 120 | `index.html` `#text-shadow-len` | 拖动即被 `bindShadowPair#apply` clamp 到 0..2，「调大」彻底失效 |
| **F3** | 「软度」控件无任何读取方 | `index.html` `#text-shadow-blur` | `shadowBlur` 全库 **0 次读取** |
| **F4** | 「材质字也投影」无任何读取方 | `index.html` `#chk-text-shadow-light` | `shadowLight` 全库 **0 次读取** |

【事实】片元 `shadowMask` 同式：
```glsl
float hl = length(h);
float distUv = (uTextShadowMaxDist * hl) / 2048.0;   // ← 这就是 F1
```

【事实】为什么偏移 ≈0 时阴影**完全**消失：阴影只在 `a <= 0.004`（字形外像素）分支绘制，采样 `texture2D(uTextTex, uv - dir*distUv + o)`。当 `distUv → 0` 时采样点 ≈ `uv` 本身，而该像素在字形外、覆盖度为 0 → `sh ≈ 0` → 不绘制。

---

## 3. 设计

### 3.1 去掉仰角耦合（D1）

**新公式**：
```
方向：dirUv = -normalize(lightDir.xy)      （正顶光 |xy|≈0 时回退 (0,-1)）
距离：distUv = maxDist / 2048              （与仰角无关）
```

`project()` 签名变更：

```js
/**
 * 单层偏移：由光向求屏幕阴影**方向**（距离不再由本函数决定）。
 * @returns {{dirUv:[number,number]}}
 */
function project(lightDir) {
  const d = Array.isArray(lightDir) ? lightDir : [0, 0, 1];
  const hx = num(d[0], 0), hy = num(d[1], 0);
  const hl = Math.hypot(hx, hy);
  if (hl <= 1e-4) return { dirUv: [0, -1] };
  return { dirUv: [-hx / hl, -hy / hl] };
}
```

**距离由调用方算**（`main.syncTextPass` 与片元各算一次，保持同式）。

### 3.2 片元改动

```glsl
float shadowMask(vec2 uv) {
  if (uTextShadowOn < 0.5) return 0.0;
  vec2 h = uLightDir2;
  float hl = length(h);
  vec2 dir = (hl < 1e-4) ? vec2(0.0, -1.0) : -h / max(hl, 1e-4);
  /* 距离与仰角无关：只由「最大长度」决定（三期修复：
   * 原式 maxDist*hl 在顶光时把偏移压到 0，导致阴影完全消失） */
  float distUv = uTextShadowMaxDist / 2048.0;
  vec2 o = uTextShadowOffset * distUv;
  return texture2D(uTextTex, uv - dir * distUv + o).g * uTextShadowAlpha;
}
```

### 3.3 量程修正（D2）

| 控件 | 旧 | 新 | 说明 |
| --- | --- | --- | --- |
| `#text-shadow-len` | `min=0 max=2 step=0.01 value=0.6` | `min=0 max=120 step=1 value=48` | 与 `maxDistPx` 单位/范围一致 |
| `#text-shadow-len-num` | `min=0 max=2 step=0.01 value=0.6` | `min=0 max=120 step=1 value=48` | 同上 |
| `#text-shadow-alpha` | `min=0 max=0.8` | **不变** | 与 `alpha` 范围一致，无 bug |

### 3.4 删除死控件（D4/D5）

| 删除对象 | 位置 |
| --- | --- |
| 「软度」整个 `<div class="ctrl-row">`（含 slider + number） | `index.html` 阴影区 |
| 「材质字也投影（轻投影）」`<label>` | `index.html` 阴影区 |

删除后需确认：`js/ui.js` 无 `text-shadow-blur` / `chk-text-shadow-light` 引用（当前也确实没有绑定，只有静态 HTML）。

### 3.5 兼容

| 旧快照字段 | 处理 |
| --- | --- |
| `textShadow.maxLenRatio` | `params()` 已支持：`× 80` |
| `textShadow.len` | `params()` 已支持：直接用 |
| `textShadow.blur` | `params()` 白名单外，忽略 |
| `textShadow.light` | 同上，忽略 |

---

## 4. 验收

| 编号 | 判据 | 方法 |
| --- | --- | --- |
| A1 | `project()` 不再返回 `distUv`，只返回 `dirUv` | 单测断言返回结构 |
| A2 | `project([0,-1,0]).dirUv === [0,1]`；`project([0,0,1]).dirUv === [0,-1]` | 单测 |
| A3 | 同一 `maxDist` 下，仰角 0/45/90° 的偏移**完全相同** | 单测 `distPx = maxDist` |
| A4 | 仰角 90° 时 `distPx === maxDist`（而非 0） | 单测 |
| A5 | 片元 `shadowMask` 不含 `* hl` 因子 | 静态检查 |
| A6 | 滑块 `min=0 max=120 step=1`，数字框同 | 静态检查 |
| A7 | 全库 `shadowBlur` / `shadowLight` / `text-shadow-blur` / `chk-text-shadow-light` 0 命中 | 静态检查 |
| A8 | 全量测试 ≥86 | `node test-*.cjs` |

---

## 5. 风险（本分册专属）

| 编号 | 风险 | 概率 | 影响 | 缓解 | 兜底 |
| --- | --- | --- | --- | --- | --- |
| R1-1 | 去掉仰角后顶光下阴影偏大，观感突兀 | 中 | 低 | 默认 48 不变；用户可用「不透明度」与「最大长度」调 | 用户自行调小 |
| R1-2 | `test-text-shadow.cjs` 现有断言依赖旧的 `distUv` 返回 | 高 | 低 | 同步改测试（预期变更） | — |
| R1-3 | 删 blur 后旧快照读取报错 | 低 | 低 | `params()` 白名单忽略未知字段 | — |

> 【事实】R1-2 是**必然**的：`test-text-shadow.cjs` 里有对 `project()` 返回值与公式的对拍，签名变更后必须同步更新。

---

## 6. 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-03 | 初版：去仰角耦合、量程 0..120、删两个死控件、兼容表 |
