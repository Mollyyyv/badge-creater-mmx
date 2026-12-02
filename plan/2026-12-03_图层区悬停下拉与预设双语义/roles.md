# 角色分工与接口契约

- 状态：待评审

---

## 1. 角色表

| 代号 | 负责 | 交付物 | **不负责** |
| --- | --- | --- | --- |
| **R**（渲染/模型） | 三个入口、预设字段白名单、布局下拉逻辑 | `js/main.js`、`js/ui.js`（逻辑部分） | 不改菜单样式与定位 |
| **I**（交互） | 悬停菜单模块、菜单样式、两按钮接线 | `js/add-menu.js`（新）、`index.html`、`css/style.css` | 不改模型与写入口 |
| **Q**（QA） | 三情形矩阵、白名单隔离、菜单行为测试 | `test-text-add-layer-modes.cjs` 等 3 个 | 不改产品代码 |
| **A**（主控） | 契约裁决、阶段门、文档 | `00-master.md`、`README.md`、`实施状态.md` | 不做实现 |

---

## 2. 接口契约（冻结后各自独立）

### 2.1 R → I（三个入口）

```ts
// main.js 的 handlers
onAddTextLayerWithPreset(presetId: string): object | null;
//   总是新建一个文本层（含 1 个按预设初始化的框），选中该框、进入编辑态、聚焦输入框。
//   与调用前 layerMode 无关。

onAddTextBoxWithPreset(presetId: string): object | null;
//   在当前文本层新建一个框。当前不在文本层 → toast + null。

onApplyPresetToBox(layerId: string, boxId: string, presetId: string): boolean;
//   把预设的框级字段套到已有框。不新建任何东西。成功 true。
```

**冻结点**：三个签名与返回值语义。

### 2.2 R 内部：预设字段白名单

```ts
const BOX_LEVEL_KEYS = [
  'content', 'font', 'fontId', 'weight', 'fontSize', 'letterSpacing', 'lineHeight',
  'align', 'valign', 'autoShrink', 'overflow', 'fill', 'stroke', 'outline',
  'shadow', 'material', 'matId', 'gradBoost', 'heightOffset', 'layout',
];   // 20 项

// 明确不搬运
const NOT_MOVED = [
  'id', 'name', 'z', 'visible', 'locked',        // 框身份/显隐
  'rect', 'fit', 'rotation', 'scale', 'stretchX', 'stretchY',  // 几何
  'legacy',
];   // 12 项
```

**冻结点**：20 + 12 = 32 与 `defaultBox` 实际字段数一致，无遗漏无交叠。

### 2.3 I → R（菜单回调）

```ts
NS.addMenu.attach(btn, getItems, onPick): void
//   getItems: () => Array<{ id: string, name: string, desc?: string }>
//   onPick:   (id: string) => void
```

**冻结点**：`attach` 签名；`onPick` 收到的 id 直接转给 §2.1 的入口。

### 2.4 I → 全局：菜单节点

```ts
'#add-menu'   // body 级 fixed，唯一节点，[hidden] 控制显隐
```

---

## 3. 评审门

| 门 | 时机 | 必须通过 | 签字人 |
| --- | --- | --- | --- |
| G-0 | 开工前 | §2 接口冻结、无 TODO | A |
| G-1 | P1 完成 | A1–A9 全过（三情形 + 白名单隔离） | R + Q |
| G-2 | P2 完成 | B1–B8 全过 + R1 已缓解 | I + Q |
| G-3 | P3 完成 | C1–C6 全过 + 全量 ≥86 | A + Q |

---

## 4. 交接清单

| 从 | 到 | 交接物 | 验收 |
| --- | --- | --- | --- |
| R → I | 三入口 | 可在 handlers 上调用 | 三函数存在且返回类型正确 |
| I → Q | 菜单 | `#add-menu` 唯一、attach 可用 | B7 静态断言 |
| R → Q | 白名单 | 20/12 字段清单 | 单测逐字段比对 |
| Q → A | 验收报告 | 每条 A/B/C 的实测输出 | 数字不是"通过" |

---

## 5. 冲突解决

| 冲突 | 裁决 |
| --- | --- |
| 契约冲突 | 以 `00-master.md` §3 为准 |
| 悬停体验 vs 实现复杂度 | 先保"点得到"（200ms 收起 + 贴边），再谈动画 |
| 实现分歧 | 1 页 ADR，A 裁决 |

---

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-03 | 初版：4 角色、4 组契约、3 道评审门 |
