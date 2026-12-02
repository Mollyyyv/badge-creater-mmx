# P0 任务卡（首批可立即开工）

- 上游：[`00-master.md`](./00-master.md)、[`roles.md`](./roles.md)
- 状态：待评审后开工

> 每张卡的「验收」都是可执行的命令或可断言的数值，**不接受"测试通过"这类空话**。

---

## 卡 01：材质生成脚本支持变长 k 与 blendMode

- **Owner**：V
- **前置**：无（可立即开工）
- **预计**：0.5 人日
- **并行**：与卡 04、卡 06 并行

### 根因
【事实】`scripts/build-feature-colors.cjs` 的 `extract()` 硬编码 `kmeans(samples, 5, 12, 20261203)`，所有材质都是 5 色，无法表达"钻石/幻彩要 9 色"的需求。

### 步骤
1. `DEFS` 每项增加 `k`（默认 5）与 `blendMode`（默认 `'luma'`）：
   - `diamond-facet`: `k: 9, blendMode: 'luma'`
   - `lazer-holo`: `k: 9, blendMode: 'hue'`
   - 其余 5 项：`k: 5`（可省略，用默认）
2. `extract(file, k)` 接受 k 参数；`kmeans` 迭代次数 24。
3. 新增 `toNine(stops)`：用 `ramp5` 曲线在 `t=0,1/8,...,1` 采样 9 点（**禁止复制末色**）。
4. 新增 `hueOrder(stops)`：锁 `stops[0]` 与 `stops[n-1]`，内部按色相环最短路径重排。
5. 输出 `js/text-materials.js` 时写入新的 `STRIDE = 9`（不再从 5 推导）。

### 验收
| 命令 | 通过标准 |
| --- | --- |
| `node scripts/build-feature-colors.cjs` | 退出码 0，打印 7 材质 |
| `node -e "…读 TEXT_MATERIALS…"` | `stops.length` 序列 = `[5,5,5,5,9,9,5]` |
| `node scripts/build-feature-colors.cjs --check` | 「一致」 |

### 不做
- 不改片元 GLSL（那是卡 02）
- 不改任何 `test-*.cjs`

---

## 卡 02：片元 stride 5 → 9 与 ramp9

- **Owner**：R
- **前置**：卡 01（需要 `STRIDE=9` 的材质表）
- **预计**：0.5 人日
- **并行**：与卡 03、卡 06 并行

### 根因
【事实】`index.html#text-fragment-shader`：
- `const float MAT_STRIDE = 5.0;`
- `featureColor(m,i)` 用 `clamp(i, 0.0, 4.0)`
- `vec3 ramp5(c0..c4, t)`，`main()` 调它

### 步骤
1. `MAT_STRIDE` 5.0 → **9.0**。
2. `featureColor` 上限 `clamp(i, 0.0, 4.0)` → `clamp(i, 0.0, 8.0)`。
3. 新增 `seg(x, i)` 与 `ramp9(c0..c8, t)`（累进 mix 写法，已实测与"选中一段"完全等价）。
4. `main()` 中 `ramp5(...)` → `ramp9(...)`，传入 9 个 `featureColor(matIdx, 0..8)`。
5. 删除 `ramp5` 定义（不再有调用者）。
6. `js/text-materials.js` 增加 `ramp9Js`（卡 01 一起做亦可）。

### 验收
| 命令 | 通过标准 |
| --- | --- |
| `node test-shader-syntax.cjs` | 无 `clamp(i, 0.0, 4.0)`、无 `ramp5(` 残留 |
| `node test-text-ramp-exec.cjs` | 7 材质全过（需同步改测试，见卡 05） |
| `node test-glsl-lint.cjs` | 通过 |

### 不做
- 不新增 uniform
- 不改 `uStrokeHalfPx` / `uMatOn` 语义

---

## 卡 03：5 色材质重采样观感验收测试

- **Owner**：Q
- **前置**：卡 01 + 卡 02
- **预计**：0.5 人日

### 目的
防止将来有人"优化"成复制末色从而塌掉一半渐变。

### 步骤
新建 `test-text-materials-shape.cjs`：
1. 断言 `stops.length` 序列 = `[5,5,5,5,9,9,5]`。
2. 断言每个材质 `stops` 亮度**非降**。
3. 断言 `blendMode ∈ {'luma','hue'}`。
4. 断言 `STRIDE === 9` 且 `colorLutPixels().stride === 9`。
5. **反例保护**：对铜的 5 色做 `toNine`，断言 41 个采样点中**零步长点数 == 0**（复制末色时为 20）。

### 验收
`node test-text-materials-shape.cjs` → 全绿；人为把 `toNine` 改成复制末色 → 第 5 条必须变红。

---

## 卡 04：悬浮参数窗模块

- **Owner**：I
- **前置**：无（可立即开工，用假 state 开发）
- **预计**：1.5 人日
- **并行**：与卡 01、卡 02、卡 06 并行

### 根因
【事实】`index.html:1308 #text-param-sliders` 只有一份，所有框共用（F1–F3）。

### 步骤
1. 新建 `js/text-float-panel.js`：
   - `pickPlacement(box, W, H, wrapW, wrapH)` → `{left, top, strategy}`（纯函数，可单测）
   - `sync(state)`：解析当前单选框 → 定位 → 回显
   - `hide()` / `isOpen()`
2. `index.html`：在 `#canvas-wrap` 内、`#sel-overlay` **之前**插入 `#text-float-layer` + `#text-float-panel`，并按分册 02 §4 写样式。
3. 材质下拉选项复用：从 `js/ui.js` 抽出 `fillMaterialOptions(select)` 供两处调用。
4. 滑块复用现有 `makeSlider`。

### 验收
| 命令 | 通过标准 |
| --- | --- |
| `node test-text-float-panel.cjs` | B1–B8 全绿 |
| 手工 | 容器 1200×800、居中框 → 浮窗在右侧且不压框中心 |

### 不做
- 不做拖动排序/持久化位置（Q3 默认不做）
- 不改侧栏面板结构

---

## 卡 05：接线（选中即同步浮窗）

- **Owner**：R
- **前置**：卡 04
- **预计**：0.5 人日

### 步骤
1. `js/main.js:2176 selectBox()` 末尾 → `NS.textFloatPanel.sync(state)`
2. `js/main.js:2197 selectBoxes()` 末尾 → 同上
3. `js/main.js:2192 clearBoxSelection()` 末尾 → `NS.textFloatPanel.hide()`
4. `tick()` 中相机变化时节流 60ms 调 `sync`

### 验收
| 命令 | 通过标准 |
| --- | --- |
| `test-text-float-panel.cjs` | B2（换框跟随）、B3（失选隐藏）、B4（多选隐藏）全绿 |
| 性能 | `sync()` 单次 ≤ 4ms（P50）、≤ 8ms（P95） |

---

## 卡 06：删除「同层 / 全部」

- **Owner**：I + R
- **前置**：无
- **预计**：0.5 人日
- **并行**：与卡 01–05 并行

### 步骤
严格按分册 03 §3 的**自下而上**顺序：⑧测试断言 → ⑦`syncTextMaterialModel` → ⑥`syncTextMaterial` → ⑤`onSyncTextMaterial` → ③④监听 → ①②按钮 → 新增静态测试。
若按从上到下删，会出现"上层已删、下层仍被测试引用"的红灯，无法区分预期与回归。

### 验收
| 命令 | 通过标准 |
| --- | --- |
| `node test-text-material-sync-removed.cjs` | C1–C4 全绿（全库 0 残留） |
| `node test-text-material-select.cjs` | C5 绿（多选批量仍可用） |
| `node test-*.cjs`（全量） | ≥82 通过 |

---

## 并行关系图

```
卡01(V) ──┬─→ 卡02(R) ──┬─→ 卡03(Q)
          │              │
          └──────────────┘

卡04(I) ──→ 卡05(R)  ──┐
                        ├─→ P3 收尾（全量回归 + 文档）
卡06(I+R) ─────────────┘
```

**关键路径**：卡01 → 卡02 → 卡03。卡04/05 与卡06 不阻塞它。

---

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-03 | 初版 6 张卡 + 并行关系图 |
