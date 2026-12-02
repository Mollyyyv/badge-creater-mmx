# P0 任务卡

> 每张卡的「验收」都是可执行命令或可断言的数值。

---

## 卡 01：阴影修复（去仰角耦合 + 量程 + 删死控件）

- **Owner**：R + I
- **前置**：无
- **预计**：1.5 人日
- **并行**：与卡 02、卡 03 并行

### 根因
| 编号 | 根因 | 位置 |
| --- | --- | --- |
| F1（主因） | `distPx = maxDist × cos(仰角)`，顶光时归零 → 阴影消失 | `js/text-shadow.js#project`、片元 `shadowMask` |
| F2（次因） | 滑块 `max=2` vs 数据上限 120，「调大」失效 | `index.html` `#text-shadow-len` |
| F3 | 「软度」无读取方 | `#text-shadow-blur` |
| F4 | 「材质字也投影」无读取方 | `#chk-text-shadow-light` |

### 步骤
1. `js/text-shadow.js#project`：删除 `hl` 因子与 `distUv` 计算，只返回 `{dirUv}`；正顶光回退 `(0,-1)`。
2. `index.html` 片元 `shadowMask`：`float distUv = uTextShadowMaxDist / 2048.0;`（删除 `* hl`）。
3. `index.html`：`#text-shadow-len` 与 `-num` → `min=0 max=120 step=1 value=48`。
4. `index.html`：删除「软度」整个 `ctrl-row` 与「材质字也投影」label。
5. 确认 `js/ui.js` 无 blur/light 引用（当前为 0，删除后仍需静态锁）。

### 验收
| 命令/断言 | 通过标准 |
| --- | --- |
| `node test-text-shadow.cjs` | 改造后全过：`project` 返回无 `distUv`；仰角 0/45/90° 距离全等；顶光时 == maxDist |
| 静态：片元无 `* hl` 因子 | 0 命中 |
| 静态：滑块 `max=120` | 命中 |
| 静态：`shadowBlur`/`shadowLight`/`text-shadow-blur`/`chk-text-shadow-light` | 全库 0 命中 |

### 不做
- 不实现阴影模糊
- 不改光照模型对图案层的影响

---

## 卡 02：布局下拉 11 项 + 删重复按钮

- **Owner**：I + R
- **前置**：无
- **预计**：1.5 人日

### 根因
【事实】下拉只有 5 项；6 个预设按钮在另一容器且走新建；`#layout-chips` 5 个按钮与下拉完全重复。

### 步骤
1. `index.html`：`#sel-text-layout` 改为 11 项、2 个 `<optgroup>`（值带 `preset:`/`layout:` 前缀）。
2. `js/ui.js:948`：监听改为前缀分流（`preset:`→`onAddTextLayerPreset`；`layout:`→`setP('layoutMode')`）。
3. `js/ui.js:579`：回显改 `setVal('sel-text-layout', 'layout:' + kind)`。
4. 删除 `index.html` 的 `#layout-chips` 整块。
5. 删除 `js/ui.js:949-953` 的 `layoutChips` 监听。
6. 删除 `js/ui.js:580-584` 的 `#layout-chips [data-kind]` 回显循环。
7. **保留** `#text-orient-chips`（不得误删）。

### 验收
| 断言 | 通过标准 |
| --- | --- |
| `#sel-text-layout` option 数 | **11** |
| optgroup 数 | **2**，label 含「新版图层」「改当前框」语义 |
| 全库 `layout-chips` | 0 命中 |
| `#text-orient-chips` | 仍存在 |
| 行为：选 `preset:` 项 | 调 `onAddTextLayerPreset('preset-v2-...')` |
| 行为：选 `layout:` 项 | 调 `onSetTextParam(layerId,'layoutMode','archUp')` |

---

## 卡 03：测试改造与新增

- **Owner**：Q
- **前置**：卡 01、卡 02
- **预计**：0.5 人日

### 步骤
1. 改 `test-text-shadow.cjs`：
   - `project()` 返回结构断言（只有 `dirUv`）
   - 仰角 0/45/90° 距离全等且 == `maxDist`
   - 顶光（90°）时 `distPx === maxDist`（**回归旧 bug**：以前是 0）
   - 滑块量程 120 == `CONST.maxDistCap`
   - 死控件 0 残留
2. 新建 `test-text-layout-select.cjs`：
   - 11 个 option、名称顺序、2 个 optgroup
   - `layout-chips` 0 残留、`text-orient-chips` 仍存在
   - 假 DOM 验证前缀分流两次调用参数正确
3. 确认 `test-glsl-semantics.cjs` / `test-text-shadow.cjs` 对阴影公式的对拍已同步。

### 验收
`node test-*.cjs` → **≥86 通过**，两个改动/新增测试全绿。

---

## 并行关系图

```
卡01(R+I) ──┐
             ├──→ 卡03(Q) ──→ 阶段门 G-3
卡02(I+R) ──┘
```

---

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-03 | 初版 3 张卡 + 并行关系图 |
