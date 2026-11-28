# 02 · 平涂阴影（槽 7 阴影不显示）

> 文档状态：v0.1 草案（可评审）
> 定位：承接总册 §5 G2 的「平涂阴影」可实现投影
> 范围：只定义片元控制流重排 + 覆盖度采样 + 导出下发；**本文件不改任何应用代码**
> 与总册关系：总册 D5/D6 决策的唯一可实现映射

## 0. 结论先行（硬结论）

1. **不是 uniform 没下发、开关默认关、alpha=0 或 offset 推出画面**——预览侧 uniform 链路完整且默认全开（`js/shader.js:116-118`、`js/main.js:26`）。
2. **决定性根因是片元控制流**：文本 Pass 在到达平涂分支前，先用 `if (a <= 0.004) return`（`index.html:833-834` 主 Pass、`:777-778` 预览 Pass）把字形外空像素整体丢弃，而斜投影拖影恰恰要画在这些字形外像素上 → `textShadowMask/textShadowTrace/textShadowProj` 对拖影像素**永远不可达**。
3. **次生根因**：`textShadowTrace`（`index.html:695`）把打包后的 A 通道当 0..1 覆盖度采样；即使修掉早退也会得到硬边/亮度错。
4. **导出独立缺陷**：`js/exporter.js:441-447` 从不下发 `uTextShadow*`/`textMatUniforms`，导出只吃默认值。

## 1. 现状基线

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| JS 参数换算 | `text-shadow.js#params/project` 公式正确 | `js/text-shadow.js:45-104` | 无 |
| 下发 | `syncTextPass` 写 `uTextShadow*` | `js/main.js:599-620` | 无 |
| 帧级光照 | `frameUniforms` 写四套 filter 的 `uLightDir` | `renderer.js:315-321` | 无 |
| 片元早退 | `if (a<=0.004) return` | `index.html:833-834`、`777-778` | **根因①** |
| 拖影采样 | `textShadowTrace` 读 `.a` | `index.html:695` | **根因②** |
| 导出下发 | exporter 文本 Pass | `js/exporter.js:441-447` | **根因③** |

## 2. 数据模型

### 2.1 阴影采样覆盖度来源（与 01 册 D2 契约共享）

`textShadowTrace`（`index.html:684-716`）沿方向步进取「覆盖度最大值」：
- 旧：`cov = texture2D(uTextTex, uv + dir*step).a` —— A 是打包位（≈0.5..1），非覆盖度。
- 新：`cov = texture2D(uTextTex, uv + dir*step).g` —— G 是真实覆盖度（0..1，含抗锯齿），见 01 册。

### 2.2 平涂分支合成（不变，只改覆盖度来源）

```glsl
/* index.html:855-866 平涂分支（主 Pass），保持公式，仅 textCoverAt/textShadowTrace 读 G */
vec3 flatBase = (uTextColorOn > 0.5 && C.a > 0.5) ? C.rgb : vec3(0.6);
vec3 flatCol = flatBase * (0.78 + 0.22 * smoothstep(0.0, 0.08, textDistAt(tc)));
float shadow = textShadowMask(tc, textShadowProj());
float shFinal = shadow * (1.0 - a);      /* a = textCoverAt(tc) = G 覆盖度 */
vec3 shCol = mix(vec3(0.0), uTextShadowColor, 0.5);
vec3 col = mix(flatCol, shCol, clamp(shFinal * 1.6, 0.0, 1.0));
float outA = max(a, shadow);
gl_FragColor = vec4(col * outA, outA);
```

## 3. 关键流程（片元控制流重排）

### 3.1 主 Pass（`uPass=2`，`index.html:823-881`）重排

```
1. uTextOn < 0.5 → return 0
2. badgeUv ∈ [0,1] 外 → return 0（纹理域，G3 拖拽边界后不触发）
3. tc = badgeUv；C = texture2D(uAlbedoTex, tc)
4. a = textCoverAt(tc)                      /* G 覆盖度 */
5. if (sharedClipDist(badgeUv) <= -uAaPx) → return 0   /* 裁切，问题4 补绑后生效 */
6. 轮廓分支：C.a ∈ (0.3, 0.7) → 纯色轮廓（此处才要求 a > 0）
7. slot = textSlotAt(tc)；uTextMatOn<0.5 → slot=7
8. if (slot >= 6.5) {                        /* 平涂 */
     if (a <= 0.004 && uTextShadowOn < 0.5) → return 0   /* 无阴影且字外 → 早退 */
     /* a 可为 0：仍计算阴影，让拖影落在字形外像素 */
     ... textShadowMask(tc, textShadowProj()) ... → 输出 max(a, shadow)
     return
   }
9. if (a <= 0.004) → return 0                /* 材质路径才早退 */
10. Mat mt = textMatFor(slot, C); textShade(...)
```

> 关键：把「`a<=0.004` 早退」从「整 Pass 丢弃」降级为「仅材质/轮廓路径丢弃」。平涂分支在 `a≈0` 的像素**仍**执行阴影采样。

### 3.2 预览 Pass（`uPass=3`，`index.html:769-815`）同法

`index.html:777-778` 的 `if (a<=0.004) return` 同样下移到材质/轮廓路径；平涂分支（`:797-808`）在 `a≈0` 时仍算阴影。

### 3.3 拖影采样改 G（根因②）

`textShadowTrace`（`index.html:684-716`）两处 `.a` 改 `.g`：
- 主步进 `:695` `cov = texture2D(uTextTex, uv + dir*(stepUv*i)).a` → `.g`
- 旁支 `:710` `a1/a2 = ... .a` → `.g`

## 4. 文件级改动清单

### 现有文件

| 文件 | 改动 | 函数/位置 | 风险 |
| --- | --- | --- | --- |
| `index.html` | 主 Pass 早退下移；平涂分支字外仍算阴影 | `:823-881` | 片元控制流；低 |
| `index.html` | 预览 Pass 同法 | `:769-815` | 低 |
| `index.html` | `textShadowTrace` 采样 `.a`→`.g` | `:684-716` | 低 |
| `js/exporter.js` | 补 `textMatUniforms` + `textShadow.params` 下发 | `:441-447` | 导出阴影与预览一致 |
| `test-text-shadow.cjs` | 增补「平涂分支 `textShadowMask` 调用不受 `a<=0.004` 早退拦截」断言 | 全文 | 高（当前只正则查函数存在，无法发现死代码） |

### 新增文件：无

## 5. 性能与内存预算

- 阴影重排只在槽 7 分支多一次 `max(a,shadow)` 合成，O(1)。
- 采样次数上限不变（`textShadowTrace` 步数 4..8，`blur>0.25` 再 ±15° 两条，≤24 次）。
- 导出补下发零成本。

## 6. 迁移与兼容

- `state.textShadow` 字段语义不变；`lightOn` 默认关（材质字轻投影不属本轮，见总册 Q2）。
- 导出补下发后，导出 PNG 的阴影开始跟随面板参数（此前只吃默认值，属修复而非行为破坏）。

## 7. 验收与风险

### 验收（可测）

- **A3**：槽 7 平涂 + 方位 225°/仰角 45°：拖影可见（阴影区 alpha ≥ 0.2），方向与光源反向（方位角误差 ≤ 10°），`lenPx 实测 − 理论` ≤ 2px。
- **单元**：`test-text-shadow.cjs` 增补「控制流：平涂分支阴影调用点不受早退拦截」断言。

### 风险

| 风险 | 对策 |
| --- | --- |
| 早退下移后字形外像素进入材质路径导致花屏 | 材质路径仍保留 `a<=0.004` 早退（只平涂分支放开） |
| 阴影糊成一团 | `textShadowTrace` 改 G 后软边正确；`blur=0` 时 4 步硬边兜底 |

## 8. 待主控确认：无新增（见总册 Q2）

## 附：对接锚点速查表

| 锚点 | 位置 |
| --- | --- |
| 主 Pass 早退（根因①） | `index.html:833-834` |
| 预览 Pass 早退（根因①） | `index.html:777-778` |
| 主 Pass 平涂分支 | `index.html:855-866` |
| 预览 Pass 平涂分支 | `index.html:797-808` |
| `textShadowProj` / `textShadowTrace` / `textShadowMask` | `index.html:671-679` / `684-716` / `719-726` |
| 拖影采样 `.a`（根因②） | `index.html:695`、`710` |
| 导出文本 Pass（根因③） | `js/exporter.js:441-447` |
| uniform 默认值 | `js/shader.js:116-118` |
| 下发汇点 | `js/main.js:599-620` |
| JS 公式 | `js/text-shadow.js:45-104` |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v0.1 | 2026-11-28 | 首版：控制流重排、G 覆盖度采样、导出下发、验收 |
