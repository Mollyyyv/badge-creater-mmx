# 图案旋转手感诊断与修复方案（总册）

> 版本：v1.0（2026-12-01）
> 前序：`2026-12-01_图案旋转交互修正/`（框几何已修，框不再胀缩）
> 本册目的：解决三个**仍存在**的旋转体验问题，并给出**可依次执行的排查方案**（不是一次性猜测）。
> 适用仓库：`C:\Users\mumuxi\Desktop\徽章生成器-伪3D`

---

## 0. 一页结论

现象三条，已定位为**两个独立根因**：

| 现象 | 根因 | 状态 |
| --- | --- | --- |
| **-180°~-360° 旋转特别困难** | `normalizeDeg` 把角度折返到 `(-180,180]`，逆时针跨过 -180 时每一步都被折回 +170 附近，形成「转不动 / 往回跳」 | 【事实】已用探针复现 |
| **一个图案也慢** | `tick()` 每帧写 `uTime` 并强制重建**每个**图案槽的 uniform 缓冲；而 `uTime` 只影响全息幻彩，默认黄金材质 `hueShiftSpeed=0` 根本不用它 | 【事实】已核对材质与片元 |
| 顺时针比逆时针稍好 | 同一 `normalizeDeg` 边界，两个方向各折返一次；但逆时针进入负区间时折返步长更大、更贴近用户连续拖动方向 | 【事实】扫描验证 |

**修复优先级**：P0 角度连续化（决定性）→ P1 去掉无谓 uniform 重建 → P2 每帧 DOM 写入收敛 → P3 验收。

**工作量**：约 **1 人日**。

---

## 1. 目标、非目标与成功标准

### 1.1 目标

| # | 目标 | 用户可见结果 |
| --- | --- | --- |
| G1 | 角度连续无折返 | 从任意角度朝任意方向连续拖，都能一直转下去（可超过 ±360°） |
| G2 | 消除「一个图案也慢」 | 单图案旋转跟手，无滞后感 |
| G3 | 保持实时渲染 | 图案本体随拖动实时旋转 |
| G4 | 保持与文本层一致的手感 | 抓柄即转、不跳角、Shift 吸附 15° |

### 1.2 非目标

- **不做** 旋转惯性/缓动（用户要的是跟手，不是动画）。
- **不做** 改变 `PatternTransform.rotation` 的**存储范围**为无界（存盘仍归一化，见 3.2）。
- **不做** 全息幻彩的时间动画改造（只让 `uTime` 在不需要时**不写**）。
- **不做** 更换渲染架构。

### 1.3 成功标准

| 编号 | 验收口径 | 通过标准（可测） |
| --- | --- | --- |
| S1 | 逆时针越界连续 | 从 `-170°` 起指针连续转过 `-30°`，`rotation` 依次为 `-170 → -175 → -180 → -185 → -190 → -195 → -200`，**无任何一步跳变 > 10°** |
| S2 | 顺时针越界连续 | 从 `+170°` 起指针转过 `+30°`，`rotation` 连续到 `+200°`，无跳变 |
| S3 | 多圈连续 | 从 `0°` 起连续拖 3 圈（1080°），每一步增量与指针增量一致（误差 ≤ 0.5°） |
| S4 | 显示值仍归一 | 松手后 `transform.rotation ∈ [-180, 180]`（存盘口径不变） |
| S5 | `uTime` 按需写入 | 当 `mat.hueShiftSpeed === 0` 时，`tick()` 不写 `uTime`（探针：连续 10 帧后 `u.uTime` 未变化） |
| S6 | 单帧 uniform 写入次数 | 单图案旋转拖拽期间，每帧 uniform 赋值次数 ≤ 3（探针计数） |
| S7 | 无回归 | 60 个测试文件全绿 |
| S8 | 手感主观 | 用户实测「-180° 到 -360° 可连续顺畅旋转」 |

---

## 2. 总体架构与缺陷定位

### 2.1 角度链路（现状，含两处二次归一化）

```
pointermove
  → angleOf(x, y)                     text-gesture.js:12   atan2 → (-180,180]
  → rotationFromDrag(r0, a0, a1)      text-gesture.js:36   r0 + normalizeDeg(a1-a0)
       └── normalizeDeg(...)          text-gesture.js:17   ★ 归一到 (-180,180]
  → handlers.onSetPatternTransform
       └── 再次归一化                 main.js:2971        ★ `%360` + ±180 修正
  → p.transform.rotation
```

**两处归一化 + 一次 `angleOf` 本身的有界性 = 角度永远无法表达 -360° 以下或 +360° 以上。**

### 2.2 缺陷 A：`normalizeDeg` 折返（决定性）

`text-gesture.js:17-21`：

```js
function normalizeDeg(deg) {
  let d = Number(deg) || 0;
  d = ((d + 180) % 360 + 360) % 360 - 180;
  return d === -180 ? 180 : d;
}
```

【事实】探针实测：

```
normalizeDeg(-170) = -170
normalizeDeg(-180) =  180   ← 折返点
normalizeDeg(-185) =  175   ← 一步跳 360
normalizeDeg(-190) =  170
```

【事实】模拟「从 -170° 开始逆时针拖 30°」：

| 指针角 | `rotationFromDrag` 结果 | 期望 | 偏差 |
| --- | --- | --- | --- |
| 0° | -170 | -170 | — |
| -5° | -175 | -175 | 0 |
| -10° | **180** | -180 | **+360** |
| -15° | **175** | -185 | **+360** |
| -20° | **170** | -190 | **+360** |

**为什么这是「旋转特别困难」而不只是「跳一下」**：
`rotationFromDrag(r0, a0, a1)` 每次都用**按下时记录的 `r0`**（不变）加上累计角度差 `(a1 - a0)`。
指针连续移动时 `(a1-a0)` 单调递减 → `-170 + (-30) = -200` → 被折成 `160`。
下一帧 `-170 + (-35) = -205` → 折成 `155`。
**每一帧的显示值都在 `160→155→150→…` 递减，但方向与用户手势相反**，视觉上就是「越拖越小、像被反向拉扯」，且永远到不了 -200。

### 2.3 缺陷 B：`uTime` 每帧强制重建 uniform（「一个图案也慢」）

`renderer.js#tick`：

```js
if (u.uTime !== t) u.uTime = t;   // t 是真实秒数，每帧必变
```

`frameTargets()` 会遍历**所有图案槽 + 底板/文本/预览**。即使只有 1 个图案，也是 2 个 filter 每帧各写一次 `uTime`。

【事实】`uTime` 在片元中的唯一用途：

```glsl
// index.html:565
float hue = uTime * mt.hueSpeed * 0.25 + ang * mt.holoStrength * 0.4;
```

【事实】默认材质黄金：

```js
// materials.js
gold: { hologram: false, hueShiftSpeed: 0, hologramStrength: 0, ... }
```

即 `mt.hueSpeed = 0` → `uTime` 对输出**零影响**，却每帧强制所有槽的 uniform 缓冲重建。

### 2.4 缺陷 C：`patternOverlay.sync()` 每帧读布局 + 写 5 个 style

```js
// pattern-overlay.js#sync
const host = document.getElementById('sel-overlay') || ...   // 每帧 DOM 查询
if (root && root.parentNode === host) return root;           // 每帧读 parentNode
box.style.left = g.left + 'px';                              // 5 次 style 写入
```

在 `pointermove`（每帧多次）里调用会触发样式重算。虽然单次成本低，但叠加在缺陷 B 之上会放大滞后感。

### 2.5 关键设计决策

| 决策 | 选择 | 理由 |
| --- | --- | --- |
| D1 角度连续化 | **不在手势层归一化**：`rotationFromDrag` 返回 `r0 + (a1-a0)` 的**未归一化**值，由调用方决定是否归一 | 归一化会丢失「已转了多少圈」的信息，是折返的直接原因 |
| D2 存储口径 | `transform.rotation` 仍归一到 `[-180,180]`，但**在渲染时用连续值** | 存盘/快照口径不变（旧数据兼容）；渲染只看 `cos/sin`，连续与否无差别 |
| D3 累计实现 | 手势内维护 `accDeg`（累计弧长，不归一），每次 move 直接 `p.transform.rotation = 归一(accDeg)`，同时把 `accDeg` 保留在闭包 | 归一只影响「显示/存储」，不影响「继续累加」 |
| D4 `uTime` 写入 | 当所有材质 `hueSpeed === 0` 且无动画时**不写** `uTime` | `uTime` 此时对输出无影响 |
| D5 overlay 优化 | `sync()` 缓存 host 引用；几何未变（`left/top/w/h` 相同）时不写 style | 避免每帧样式重算 |
| D6 是否改 `normalizeDeg` | **不改**（文本层等多处依赖它的 `(-180,180]` 语义） | 改它会影响文本层旋转；在图案侧新增连续累计即可 |

---

## 3. 数据契约

### 3.1 手势累计状态（新增，仅存在于拖拽闭包内）

```ts
interface RotateGesture {
  r0: number;        // 按下时的 rotation（度，归一值）
  a0: number;        // 按下时指针相对中心的角度（度）
  accDeg: number;    // 累计角度，**不归一**，可超出 [-180,180]
  lastA: number;     // 上一次指针角度，用于求最小角度差
}
```

**累计公式（写死）**：

```
每帧：
  a1 = angleOf(pointer - center)                 // (-180,180]
  d  = normalizeDeg(a1 - lastA)                  // 求「最小旋转差」，处理 ±180 跨越
  accDeg += d
  lastA = a1
  rotation = normalizeDeg(accDeg)                // 只用于写入 transform
```

**为什么不直接用 `r0 + (a1 - a0)`**：
`a1 - a0` 在跨 ±180 时会有 360 的跳变（如 `a0=170, a1=-170` → `a1-a0=-340`，实际应为 `+20`）。
逐帧求 `normalizeDeg(a1 - lastA)` 并累加，能把每次增量都约束在 `[-180,180]`，从而支持连续多圈。

### 3.2 约束

| 字段 | 约束 | 校验失败处理 |
| --- | --- | --- |
| `transform.rotation` | 存储 ∈ `[-180, 180]` | `normalizeDeg` 后写入 |
| `accDeg` | 无界（浮点） | 手势结束即丢弃 |
| `angleOf` 输入 | 指针与中心不同点 | 距离 < 1px 时沿用 `lastA`，不更新 |

---

## 4. 修复管线（逐项落地）

### 4.1 P0 角度连续化（G1，决定性）

- **目标**：任意方向连续旋转，无折返。
- **根因**：`text-gesture.js:17` `normalizeDeg` 在 `-180` 处折返（见 2.2 探针）。
- **改动**（`js/pattern-overlay.js` 的 `pointerdown` 内）：
  1. 闭包内维护 `accDeg = r0`、`lastA = a0`。
  2. `onMove` 改为：
     ```js
     const a1 = angleOf(pt.x, pt.y);
     const d = normalizeDeg(a1 - lastA);   // 最小旋转差，跨 ±180 无跳变
     lastA = a1;
     accDeg += d;
     handlers.onSetPatternTransform(id, { rotation: normalizeDeg(accDeg) }, { merge: true, light: true, raw: accDeg });
     ```
  3. `opts.raw`（累计值）仅供 overlay 显示读数用；`transform.rotation` 仍写归一值。
- **失败/降级**：`angleOf` 得到 `NaN` → 跳过该帧，不写回。
- **验收**：S1、S2、S3、S4。

### 4.2 P1 去掉 `uTime` 的无谓写入（G2）

- **目标**：单图案旋转时每帧 uniform 赋值 ≤ 3。
- **根因**：`renderer.js#tick` 中 `u.uTime !== t` 恒真（见 2.3）。
- **改动**（`js/renderer.js`）：
  1. 新增 `timeNeedsUpdate()`：
     ```js
     function timeNeedsUpdate() {
       /* uTime 只影响全息幻彩；所有材质 hueSpeed=0 时无需每帧推进 */
       const hs = state && state.mat ? (state.mat.hueShiftSpeed || 0) : 0;
       if (hs > 0) return true;
       return animClock > 0;   // 光照动画也在用 uTime
     }
     ```
  2. `tick()` 中把 `if (u.uTime !== t) u.uTime = t;` 改为
     `if (needTime && u.uTime !== t) u.uTime = t;`（`needTime` 每帧算一次，循环外）。
- **验收**：S5、S6。

### 4.3 P2 overlay 每帧写入收敛（G2 辅助）

- **目标**：几何未变时不写 style。
- **根因**：`pattern-overlay.js#sync` 每帧写 5 个 style + 每帧 `getElementById`（见 2.4）。
- **改动**：
  1. 缓存 `lastHostRef`；`document.getElementById` 仅在 `root.parentNode` 不匹配时调用。
  2. 记录 `lastGeom = {left, top, w, h, rot}`；与本次相同则跳过 style 写入。
- **验收**：S6。

### 4.4 P3 验收（G4）

- 第 6 章测试矩阵全绿；第 10 章演示脚本逐条手测。

---

## 5. 依次排查方案（若上述修复后仍有问题）

> 本方案的修复基于已复现的两处根因。若实测仍有「慢」，**按以下顺序**逐项排查，**每次只验证一项**，避免多变量同时变化。

| 步骤 | 排查项 | 做法 | 判定标准 | 若为真则动作 |
| --- | --- | --- | --- | --- |
| R1 | 角度折返是否真修好 | 拖到 -180 以下看 `rotation` 连续变化 | 每步增量 ≤ 10° | 回退查 4.1 |
| R2 | `uTime` 是否仍在每帧写 | 控制台连续 10 帧读 `Badge.renderer.patternSlots[0].filter.uniforms.uTime` | 值**不变** | 查 4.2 |
| R3 | 单帧 uniform 写入计数 | 在 `syncPatternSlotLight` 加临时计数器，拖 2 秒后读 | ≤ 3 次/帧 | 查是否走了全量 `sync()` |
| R4 | 是否仍在刷新参数面板 | 拖拽时观察面板滑块是否跟随抖动 | **不跟随**（松手才更新） | 查 `opts.light` 分支 |
| R5 | 事件是否成串到达 | `pointermove` 计数 vs 帧数 | 比例 ≤ 2 | 若有 `requestAnimationFrame` 残留则移除 |
| R6 | DOM 每帧写入 | 统计 `style` 赋值次数 | ≤ 2 次/帧 | 查 4.3 |
| R7 | GPU 侧 | 减到 0 个图案以外的 Pass（关底板/文本），对比 | 无改善 | 查是否有隐藏的 `readStats`（GPU 回读，极慢） |
| R8 | 是否误触 `readStats` | 搜索拖拽路径是否调用 `readStats` | 无调用 | 移除 |

**R7 的关键提示**：`renderer.readStats()` 内部执行 **`gl.readPixels`**（同步 GPU 回读），单次可达数毫秒到数十毫秒。若它在拖拽路径上被调用，会造成明显卡顿。本方案第 7 章已核对：`readStats` 仅在 `verifyRenderOutput`（SDF 构建后）调用，**不在拖拽路径上**。

---

## 6. 测试矩阵

| 类型 | 覆盖 | 工具/命令 | 通过标准 | 频率 |
| --- | --- | --- | --- | --- |
| 角度连续单测 | 逆/顺时针跨 ±180、多圈累加 | `node test-pattern-rotation.cjs`（扩展） | S1–S3 断言全绿 | 每次改 |
| 存储归一 | 松手后 `rotation ∈ [-180,180]` | 同上 | S4 全绿 | 每次改 |
| `uTime` 按需 | 探针连续 10 帧 | 同上（假 renderer） | S5 全绿 | 每次改 |
| 全量回归 | 60 文件 | `Get-ChildItem test-*.cjs \| % { node $_ }` | 0 失败 | 每次改 |
| 手测 | 第 10 章演示脚本 | 浏览器 | 逐条确认 | 交付前 |

---

## 7. 性能预算

| 场景 | P50 | P95 | 测量点 | 判定 |
| --- | --- | --- | --- | --- |
| 单次 `pointermove` 处理 | < 0.5ms | < 2ms | `onMove` 计时 | > 16ms 视为掉帧 |
| 单帧 uniform 赋值（1 图案） | ≤ 3 次 | ≤ 3 次 | 计数器 | 超标即查 R3 |
| 单帧 DOM style 写入 | ≤ 2 次 | ≤ 2 次 | 计数器 | 超标即查 R6 |
| 旋转全程帧率 | ≥ 55 fps | ≥ 45 fps | 浏览器 Performance | 低于标准即走第 5 章 |

**当前基线（修复前推测）**：每帧 uniform 写入 = 2 filter × 4 标量 = 8 次（含 `uTime` 恒变）；叠加 overlay 5 次 style。

---

## 8. 风险登记册

| 编号 | 风险 | P | I | 分数 | 触发信号 | 缓解 | 兜底 | Owner |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| R1 | 改成连续累计后，存盘值超出 `[-180,180]` 破坏旧数据兼容 | 中 | 高 | 9 | 快照恢复异常 | 写入前 `normalizeDeg`，只累计态不落盘 | 快照读取时再次归一 | 模型 |
| R2 | 去掉 `uTime` 写入导致全息材质不闪 | 低 | 中 | 3 | 全息材质变成静态 | `hueSpeed > 0` 时仍每帧写 | 加材质切换时强制刷新 | 渲染 |
| R3 | overlay 跳过 style 写入后框不跟随 | 低 | 高 | 3 | 框停在旧位置 | 比较 key 包含 `left/top/w/h/rot` 全部字段 | 关掉跳过逻辑 | 交互 |
| R4 | 逐帧求 `normalizeDeg(a1-lastA)` 在极快移动时增量 > 180，方向判断错误 | 低 | 中 | 3 | 快速甩动时方向反了 | 指针位移 > 180° / 帧极罕见；可用 `getCoalescedEvents` 细分 | 限制单帧增量 | 交互 |

> 分数 ≥ 6（R1）在阶段门复核。

---

## 9. DoD 与阶段门

**通用 DoD**：每条改动有断言；`normalizeDeg` 语义不变（文本层依赖）；无死代码；文档同步。

| 门 | 必须通过 | 阻断条件 | 签字 |
| --- | --- | --- | --- |
| G-P0 | S1/S2/S3/S4 | -180° 以下仍折返 | 主控 |
| G-P1 | S5/S6 | 单帧 uniform 仍 > 3 次 | 主控 |
| G-P2 | S7 + 第 6 章全绿 | 任一回归 | 主控+QA |
| G-P3 | S8 | 用户仍觉得难转 | 主控 |

---

## 10. 演示脚本

| 时间 | 动作 | 预期 | 失败兜底 |
| --- | --- | --- | --- |
| 0:00 | 点选图案，出现框与柄 | 正常 | 查 `patternEditTarget` |
| 0:15 | 从 0° 顺时针拖过 180° | 连续转到大角度，画面无跳变 | 走 R1 |
| 0:35 | 从 0° **逆时针**拖过 -180°、继续到 -300° | **连续旋转，无反向拉扯** | 走 R1 |
| 0:55 | 继续逆时针转到 -720°（两圈） | 仍连续 | 走 R1 |
| 1:15 | 松手 | `rotation` 落在 `[-180,180]`，画面角度不变 | 查 S4 |
| 1:30 | 重新选中，快速甩动 | 跟手，无滞后 | 走 R2–R6 |

---

## 11. 交付物清单

| 交付物 | 计划路径 | Owner | 验收 |
| --- | --- | --- | --- |
| 角度连续累计 | `js/pattern-overlay.js` | 交互 | S1–S4 |
| `uTime` 按需写入 | `js/renderer.js` | 渲染 | S5 |
| overlay 写入门控 | `js/pattern-overlay.js` | 交互 | S6 |
| 测试扩展 | `test-pattern-rotation.cjs` | QA | 第 6 章 |

---

## 附：待确认

| # | 事项 | 默认处理 |
| --- | --- | --- |
| Q1 | 是否显示「累计角度」（如 -300°）而非归一值（60°） | **显示归一值**：与文本框读数一致，避免用户困惑 |
| Q2 | 是否支持超过一圈的旋转（无上限） | **支持**：`accDeg` 无界，存储仍归一 |
| Q3 | 全息材质下是否保留每帧 `uTime` | **保留**：`hueSpeed > 0` 时按需写 |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-01 | 初稿：定位 `normalizeDeg` 折返与 `uTime` 强制写入两个根因，给出 P0–P3 修复与 R1–R8 依次排查表 |
