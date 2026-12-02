# 分册 03：移除「同层 / 全部」材质同步按钮

- 归属阶段：P3
- Owner：**I**（交互）+ **R**（清理）
- 上游契约：[`00-master.md`](./00-master.md) §5.4
- 状态：待评审

---

## 1. 需求与范围

【决策】删除 `文本框属性` → 材质行后面的「同层」「全部」两个按钮（用户明确要求）。

**这不仅是删两个 `<button>`**：它们背后有一条"框 → 同层其余框 / 全部框"的模型函数链，不清理会留下三处死代码。

### 1.1 不做

- **不做** 保留功能但隐藏按钮（会留死代码，违反 DoD）。
- **不做** 用别的方式（快捷键/右键菜单）替代该功能。

---

## 2. 现存链路（必须逐环清除）

| 环 | 内容 | 位置 |
| --- | --- | --- |
| ① DOM | `<button id="btn-text-mat-layer">同层</button>` | `index.html:1312` |
| ② DOM | `<button id="btn-text-mat-all">全部</button>` | `index.html:1313` |
| ③ 监听 | `syncSame.addEventListener('click', …)` | `js/ui.js:982-986` |
| ④ 监听 | `syncAll.addEventListener('click', …)` | `js/ui.js:987-991` |
| ⑤ 回调 | `onSyncTextMaterial(layerId, scope)` | `js/main.js:3922-3924` |
| ⑥ 模型 | `syncTextMaterial(layerId, scope)` | `js/main.js:1034` |
| ⑦ 模型 | `syncTextMaterialModel(layers, layerId, boxId, scope)` | `js/main.js:1011` |
| ⑧ 测试 | 对上述的断言 | `test-text-material-select.cjs` 等 |

---

## 3. 实施顺序（自下而上，每步可编译可测）

| 步骤 | 动作 | 验证 |
| --- | --- | --- |
| 1 | 先删 ⑧ 中引用 ⑤⑥⑦ 的断言，跑测试确认「删测试 → 仍绿」 | 无新失败 |
| 2 | 删 ⑦ `syncTextMaterialModel` | `grep` 0 处引用 |
| 3 | 删 ⑥ `syncTextMaterial` | 同上 |
| 4 | 删 ⑤ `onSyncTextMaterial` | 同上 |
| 5 | 删 ③④ 两段 `addEventListener` | 面板不报错 |
| 6 | 删 ①② 两个 `<button>` | 界面消失 |
| 7 | 新增静态测试 `test-text-material-sync-removed.cjs` | 断言全库 0 残留 |

> 自下而上的理由：先删上层会让下层变"无调用"，但若先删上层而下层还有测试引用，测试会立刻红，无法区分"预期变化"与"真实回归"。

---

## 4. 清理后的能力变化（诚实记录）

| 功能 | 之前 | 之后 | 影响 |
| --- | --- | --- | --- |
| 把当前框材质复制到同层其余框 | 有 | **无** | 用户需逐框设置，或先多选后改（多选批量材质仍可用，见下） |
| 把材质复制到全部文本层 | 有 | **无** | 同上 |

【事实】多选批量改材质**仍然可用**，且走的是 v2 的独立入口：`js/main.js:1715 applyTextMaterialId(matId)`，其中

```js
const selIds = (state.selectedBoxIds || []).filter(x => l.boxes.some(o => o.id === x));
const targets = selIds.length > 1 ? l.boxes.filter(box => selIds.includes(box.id)) : [b];
for (const box of targets) last = NS.textLayers.setTextMaterialId(box, matId);
```

—— 该函数**不引用** `syncTextMaterial` / `syncTextMaterialModel`，删除本分册的目标后完全不受影响。

**结论**：能力损失有限。用户的操作路径变为「按住多选框 → 在下拉里选材质 → 一次全部生效」，比原来的「逐个框点按钮」更直接。

---

## 5. 验收

| 编号 | 判据 | 命令 |
| --- | --- | --- |
| C1 | `index.html` 中不含 `btn-text-mat-layer` / `btn-text-mat-all` | `test-text-material-sync-removed.cjs` |
| C2 | `js/ui.js` 中不含 `onSyncTextMaterial` | 同上 |
| C3 | `js/main.js` 中不含 `syncTextMaterial` / `syncTextMaterialModel` / `onSyncTextMaterial` | 同上 |
| C4 | 全库 `grep -r "SyncTextMaterial"` 命中 0 | 同上 |
| C5 | 多选批量改材质仍生效（`applyTextMaterialId` 的多选分支存在） | `test-text-material-select.cjs`（保留的断言） |
| C6 | 全量回归 ≥ 82 通过 | `node test-*.cjs` |

---

## 6. 风险

| 编号 | 风险 | 概率 | 影响 | 缓解 | 兜底 |
| --- | --- | --- | --- | --- | --- |
| R3-1 | 删了 ⑤ 但 `handlers` 对象仍有键，运行时报错 | 中 | 中 | 三步同删（⑤⑥⑦），一次提交 | 保留空实现并标 `@deprecated`（不推荐） |
| R3-2 | 旧测试大面积红 | 高 | 低 | 步骤 1 先删断言 | 逐条确认是"预期删除"而非回归 |

---

## 7. 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-03 | 初版：8 环清除清单、自下而上实施顺序、多选批量仍可用的替代路径说明 |
