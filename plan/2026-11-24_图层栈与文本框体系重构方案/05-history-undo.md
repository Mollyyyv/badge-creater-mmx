# 05 · 全局撤销与重做

> 定位：承接总册 §5.1、评审稿 Q1 与 §8.7；把「只有区域填色有历史」升级为「图层/框/样式/批量/区域统一历史」。
> 红线：撤销恢复不得重建 SDF、不得重放网络请求、不得把选框/手柄状态写进导出。

## 0. 结论先行

1. 采用**快照事务**（before/after），不存像素、不做命令逆操作；24 框的模型快照 < 40KB，30 步 < 2MB。
2. 事务边界 = 一次用户动作：拖拽 `pointerup`、滑块 `change`、内容 `Enter/失焦`、离散按钮一次。
3. 撤销恢复：反序列化 → 夹紧 → 按 `boxShapeSig` 复用未变框的烘焙缓存 → 重合成一张 atlas → 广播 UI。
4. 区域编辑并入同一栈；`btn-region-undo/redo` 改为委托全局撤销（N8），`Ctrl+Z` 不再只撤销区域。
5. 上限 30 步；同一标签 600ms 内连续操作合并；新编辑清空 redo；无变化的提交丢弃。

## 1. 现状基线（【事实】）

| 项 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 区域历史 | `{regionId, field, prev, next}` 的字段级栈 | `js/main.js:76-77`、`:691-712` | 只覆盖区域字段 |
| 撤销入口 | `onRegionUndo/Redo` 只操作区域 | `js/main.js:1362-1372` | 图层/框/样式无撤销 |
| 快捷键 | `Ctrl+Z` 直接调区域撤销 | `js/main.js:617-618` | 语义错误，用户以为撤销全部 |
| 面板按钮 | `btn-region-undo/redo` | `js/ui.js:1487-1488` | 与全局快捷键两套语义 |
| 快照保存 | `captureParams()` 已含 textLayers | `js/main.js:107-149` | 可作快照字段参考，但含派生数据 |

## 2. 模型

### 2.1 快照内容

```ts
interface HistorySnapshot {
  textLayers: TextLayerV3[];        // serialize 深拷贝（未知字段保留）
  patternTransform: { x: number; y: number; scale: number; rotation: number };
  baseTransform:    { x: number; y: number; scale: number; rotation: number };
  fills: Record<string, string>;    // 区域填色
  regions: RegionMeta[] | null;     // 区域元数据（不含 Int32Array 几何）
  vis: {
    patternVisible: boolean; baseVisible: boolean; textVisible: boolean;
    layerMode: 'pattern' | 'base' | 'group' | 'text';
    textSelection: string | null;
  };
  selectedBoxIds: string[];
}

interface HistoryEntry {
  id: number;
  label: string;                    // 「移动文本框」「改字号」「删除图层」…
  t: number;                        // Date.now()
  before: HistorySnapshot;
  after: HistorySnapshot;
}

// 区域元数据（导出/撤销只需这些；Int32Array 几何由当前 SVG 派生，不随编辑变）
interface RegionMeta {
  id: number;
  name: string;
  colorOverride: string | null;
  material: number;
  heightOffset: number;
  locked: boolean;
  visible: boolean;
  z: number;
}
```

**不入快照**：`parsed/geom/svgText`（SVG 源不随编辑变）、`sdf/baseSdf`（派生）、`textBaked/boxBaked`（像素缓存，另走 LRU）、相机 `zoom/viewPos`、`tab/collapsed`、`textEditBoxId`。

### 2.2 API

```js
// js/history.js（纯逻辑，注入 capture/restore）
const history = NS.history.create({
  limit: 30,
  maxBytes: 4 * 1024 * 1024,
  capture: () => captureHistorySnapshot(state),
  restore: (snap) => restoreHistorySnapshot(snap),
  equal: (a, b) => JSON.stringify(a) === JSON.stringify(b),
});

history.begin(label);      // 幂等：已有未提交事务时只计数
history.commit();          // 无变化丢弃；有变化入栈；清 redo；裁剪
history.cancel();          // 恢复 before（Esc/异常）
history.undo();            // 无 entry 返回 false
history.redo();
history.canUndo(); history.canRedo();
history.peek();            // 调试/提示
```

### 2.3 事务状态机

```
idle --begin(label)--> pending(before, depth=1)
pending --begin--> pending(depth++)
pending --commit--> idle（depth 减到 0 才真正提交）
pending --cancel--> idle（restore before）
undo/redo 只能在 idle 调用；pending 时先 commit（避免半截状态）
```

## 3. 事务边界（逐入口）

| 入口 | begin | commit | 备注 |
| --- | --- | --- | --- |
| 拖移/缩放/旋转框 | 首次 `pointermove`（真正改变时） | 停止移动 500ms（`dragHistoryTx` 定时器） | 一次拖拽 = 一步；`Esc` → cancel |
| 方向键微调 | 首次按键 | 600ms 无按键后 | 同标签合并 |
| 滑块（字号/强度/弧角） | 首次 `input` | `change` / `pointerup` | 拖动中不写历史 |
| 数值输入框 | `focus` 后首次改动 | `Enter` / 失焦 | 非法值回填边界并 commit |
| 内容输入 | 提交前 | 提交后 | `text-commit` 成功才 commit |
| 新建/删除/复制/排序层 | 动作前 | 动作后 | 删除二次确认在 begin 前 |
| 新建/删除/复制/排序框 | 动作前 | 动作后 | 批量删除算一步 |
| 显隐/锁定/改名 | 动作前 | 动作后 | 改名合并 600ms |
| 批量改样式 | 首次改动 | 最后一次 `change` | 一次 transaction |
| 区域字段编辑 | `applyRegionOp` 内 | 同函数末尾 | 并入全局 |
| 快照恢复/导入 | — | — | **不记历史**（整体替换，另提供「撤销恢复」P2） |

## 4. 区域栈并入（N8）

- `applyRegionOp` 改为：

```js
history.begin('区域：' + field);
try { /* 原逻辑：写字段、applyRegionTextures、sync */ history.commit(); }
catch (e) { history.cancel(); throw e; }
```

- 删除 `state.regionHistory/regionRedo` 及 `regionApply` 的字段级逻辑；`onRegionUndo/Redo` 改为 `history.undo()/redo()`。
- `btn-region-undo/redo` 保留按钮，`title` 改「全局撤销（Ctrl+Z）」；点击调用全局；无历史时 toast「没有可撤销的操作」。
- `Ctrl+Z`（`js/main.js:617`）改调 `history.undo()`；`Ctrl+Y`/`Ctrl+Shift+Z` 调 `redo()`。

## 5. 恢复流程

```
undo():
  entry = undoStack.pop(); if (!entry) return false;
  restore(entry.before);
  redoStack.push(entry);
  return true;

restore(snap):
  1. 取消进行中的手势/输入（commit 或 cancel）
  2. 用 deserialize + clamp 重建 textLayers（深拷贝，避免引用共享）
  3. 恢复 pattern/base transform、fills、regions 元数据、vis
  4. 校验 vis.textSelection 仍存在，否则回退到最近文本层/`group`
  5. 像素缓存全部失效：清空 `boxBaked/boxPrev/boxVersion`，按恢复后的模型重烘全部框（≤24×6ms），再合成
  6. compositeAtlas 一次（≤8ms）→ 上传
  7. applyRegionTextures（区域元数据变了才重传）
  8. sync() + UI 广播（卡片/属性/浮动条/缩略图待刷新）
  9. 选中集恢复后校验 id 存在；不存在则只保留仍存在的
```

**顺序不可颠倒**：先模型后像素，最后 UI；任何一步异常 → 保留当前状态并 toast，不把半截状态留在界面。

## 6. 内存与性能

| 项 | 估算 | 上限 |
| --- | --- | --- |
| 单快照 | 8 层 × 12 框 × ~40 字段 ≈ 30–40KB JSON | — |
| 30 步 | ≈ 1.2MB（含 before/after 各 30 份，实际 60 份） | 4MB |
| 烘焙缓存 | 24 框 × 512²×4 ≈ 25MB（LRU 32MB） | 32MB |
| 快照捕获 | JSON 深拷贝 24 框 ≈ 1–2ms | ≤3ms |
| 恢复 | 重烘变更框 + 合成 ≈ 20–80ms | ≤150ms |
| 撤销连续 30 次 | 无泄漏；像素缓存复用 | 堆增长 <30MB |

**裁剪策略**：`limit=30` 后按 `maxBytes` 继续淘汰最旧；每步 `after` 与下一步 `before` 共享对象引用（可选）以省内存；若实现复杂，先各存一份，30 步仍在预算内。

## 7. 失败与边界

| 场景 | 处理 |
| --- | --- |
| `pending` 时窗口失焦/崩溃 | 下一次 `begin` 前自动 `commit`；不丢已改模型 |
| 恢复时 `textLayers` 非法 | 回滚到恢复前快照，toast「撤销失败：数据损坏」，保留栈 |
| `selectedBoxIds` 指向已删除框 | 过滤；全空则清空 |
| `layerMode='text'` 但 `textSelection` 不存在 | 回退到最后一个文本层；无层则 `group` |
| 连续 `Ctrl+Z` 到最早 | 返回 false，toast「已到最早一步」；不循环 |
| redo 后新编辑 | 清空 redo |
| 区域历史旧数据 | 启动时把旧 `regionHistory` 转成一条 entry 无意义，直接丢弃并清空；从当前状态开始记 |
| 历史与快照库冲突 | 快照库是持久存档，不参与撤销；互不影响 |

## 8. 文件级改动

| 文件 | 改动 | 风险 |
| --- | --- | --- |
| 新增 `js/history.js` | `create({limit,maxBytes,capture,restore,equal})`；纯逻辑，无 DOM | 低 |
| `js/main.js:76-77` | 删/停用 `regionHistory/regionRedo` | 低 |
| `js/main.js:617-618` | `Ctrl+Z/Y` 改调全局 | 低 |
| `js/main.js:691-712` | `applyRegionOp/regionApply` 接入事务 | 中 |
| `js/main.js:1362-1372` | `onRegionUndo/Redo` 委托全局 | 低 |
| `js/main.js` | 新增 `captureHistorySnapshot/restoreHistorySnapshot`；所有写入口包 `begin/commit` | 高：漏包会少步 |
| `js/ui.js:1487-1488` | 区域撤销按钮改全局 + 文案 | 低 |
| `index.html` | 顶栏/画布加「撤销/重做」按钮（可选，P0 建议有） | 低 |
| `test-history.cjs` | 纯逻辑单测 | — |

## 9. 验收

- [ ] 30 步操作 → 30 次 `Ctrl+Z` 回到初始，JSON 逐字节相等（除 `t`）；30 次 `Ctrl+Y` 回终态。
- [ ] 一次拖拽 = 一步撤销；滑块拖动 = 一步；连续方向键 = 一步。
- [ ] 删除图层 → 撤销后层与 3 个框全部恢复，选中集正确，像素与删除前一致（alpha 差 ≤2/255）。
- [ ] 区域改色 → `Ctrl+Z` 撤销；区域按钮与 `Ctrl+Z` 行为一致。
- [ ] 撤销后新编辑 → redo 被清空。
- [ ] 第 31 步淘汰最旧；内存峰值 <30MB（200 次操作后）。
- [ ] 恢复失败不破坏当前界面；toast 可读。

## 10. 风险

| 风险 | 触发 | 缓解 |
| --- | --- | --- |
| 漏包事务导致少步/多步 | 新写入口直接改模型 | 统一 `applyTextOp`；代码审查检查所有 `state.textLayers` 赋值点 |
| 快照引用共享被后续修改 | 未深拷贝 | `serialize` 深拷贝；restore 再深拷贝 |
| 恢复后缓存 key 冲突 | box id 复用 | 缓存 key = `id + ':' + boxShapeSig` |
| 历史过大 | 长文本/多框 | `maxBytes` 淘汰 + 状态行显示「历史 28/30」 |
| 区域几何未入快照 | 区域增删（P2） | 当前只编辑元数据；若将来增删区域，改为整图快照 |

## 变更记录

| 日期 | 版本 | 变更 |
| --- | --- | --- |
| 2026-11-24 | v1.0 | 首版：快照事务、边界、区域并入、恢复流程、内存 |
