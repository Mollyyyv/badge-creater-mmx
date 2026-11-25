# 多角色分工与接口契约

> 目的：让六项需求拆成可并行、可评审、可交接的工作流；**接口先冻结，实现各自独立**。
> 唯一真源：`00-master.md` 第 3 章；分册只补充细节，冲突以总册为准。

## 1. 角色与交付物

| 角色 | 代号 | 负责 | 交付物 | 不负责 |
| --- | --- | --- | --- | --- |
| 主控 / 架构 | ARCH | 决策、契约冻结、跨册冲突裁决、合并与阶段门 | 总册维护、最终 diff 审核 | 具体实现 |
| 侧栏 / 图层工程师 | SIDE | 页签等宽、图层卡图标、固定层清空、拖拽排序、Ctrl+C、`moveIdTo` | 分册 01 全部改动 + `test-ui-shell` 侧栏断言 | 浮窗、右键菜单、顶栏 |
| 交互 / 浮窗工程师 | FLOAT | 参数浮窗 portal/拖拽/持久化、右键菜单模块、画布入口 | 分册 02、03 的浮窗与菜单部分 | 图层模型、导出 |
| 文本工程师 | TEXT | `boxPresetForLayout`、框菜单追加、五分布落位 | 分册 03 的文本部分 + `test-text-box-preset.cjs` | 侧栏排序、顶栏 |
| 顶栏 / 导出工程师 | TOP | 顶栏排版、导出弹层、持久化、`setExporting` 修正 | 分册 04 + `test-ui-shell` 顶栏断言 | 图层、文本 |
| QA | QA | 测试矩阵、CDP 冒烟、像素哈希、演示脚本 | `scripts/ui-smoke.mjs`、验收报告、`实施状态.md` | 实现 |

> 单人实施时，角色退化为「工作流顺序」：SIDE → TEXT/FLOAT → TOP → QA；接口契约仍按本文件执行。

## 2. 接口契约（先冻结）

### 2.1 侧栏 → 主控（`layer-stack.js` 调用 `handlers.*`）

| 接口 | 签名 | 语义 | 默认 |
| --- | --- | --- | --- |
| `onDuplicateLayer` | `(id: string) => TextLayer \| null` | 文本层深拷贝；固定层返回 `null`；**替代** `onDuplicateTextLayer` | 新增（`duplicateTextLayer` 已有） |
| `onClearLayer` | `(id: 'base'\|'pattern') => void \| Promise<void>` | 清空固定层（图案需确认） | 新增 |
| `onCopySelectedLayer` | `() => boolean` | 复制当前文本层；成功返回 `true` | 新增 |
| `onMoveTextLayerTo` | `(id: string, to: number) => void` | 移动到数组下标，统一重编号 `z` | 已存在（`main.js:2395`） |
| `onOpenLayerParams` | `(id: string) => void` | 打开/关闭参数浮窗 | 已存在（`main.js:2398`） |
| `onAddTextBox` | `(layerId: string, patch?: object) => Box \| null` | 新建框；patch 只含覆盖字段 | 已存在（`main.js:2390`） |
| `onDuplicateBox` | `(layerId: string, boxId: string) => Box \| null` | 复制框 | 新增（`duplicateBox` 已有） |

### 2.2 文本模型 → 全员（`NS.textLayers`）

| 接口 | 签名 | 约束 |
| --- | --- | --- |
| `boxPresetForLayout` | `(kind: LayoutKind, opts?: {rect?, fontSize?, font?, fill?, material?}) => Box` | kind 非法回退 `straight`；返回值已 `clampBox` |
| `moveIdTo` | `(ids: string[], dragId: string, targetId: string, placeAfter: boolean) => string[]` | 纯函数，不修改入参；未知 id 原样返回 |
| `LAYOUT_KINDS` | `string[]` | `['straight','archUp','archDown','ring','diagonal']`，不得改序 |

### 2.3 菜单（`NS.contextMenu`）

| 接口 | 签名 | 约束 |
| --- | --- | --- |
| `open` | `({x,y,items,ariaLabel?,onClose?}) => void` | 单例；先关旧菜单；越界翻转 |
| `close` | `() => void` | 幂等 |
| `isOpen` | `() => boolean` | 供 Esc/外部点击判断 |

### 2.4 UI（`NS.ui`）

| 接口 | 签名 | 约束 |
| --- | --- | --- |
| `showLayerParams` | `(id: string) => void` | 节点已在 body；不再 `scrollIntoView` |
| `closeLayerParams` | `() => void` | 移除 `.params-open` |
| `confirm` | `(opts: {title, message, okText?, cancelText?, danger?}) => Promise<boolean>` | body 级 `role="alertdialog"`；Esc = 取消 |
| `setExporting` | `(on: boolean) => void` | 文案固定「导出图片」；同步禁用 confirm |

### 2.5 渲染坐标（`NS.renderer`）

| 接口 | 签名 | 用途 |
| --- | --- | --- |
| `getViewMetrics` | `() => {D:number, left:number, top:number}` | 画布右键 → 文本框 UV |
| `screenToSdfUv` | `(x:number,y:number) => [number,number] \| null` | 备选；文本框 rect 建议用 `getViewMetrics` |

### 2.6 冻结清单（不得单方面修改）

- `details[data-panel="base|shape|region|mat|tex|text"]` 的 id 与内部控件 id；
- `#sel-export-format|res|bg|quality` 四个 id；
- `state.textLayers[]` 数组顺序与 `z = 10 + index`；
- `addTextBox(layerId, patch)` 的参数形态；
- `NS.exporter.exportPng(state, config)` 签名。

## 3. 评审门

| 门 | 时点 | 通过条件 | 责任人 |
| --- | --- | --- | --- |
| 契约评审 | 开工前 | 本文件 2.1–2.6 无异议；分册引用的函数名/签名一致 | ARCH |
| P0 评审 | 页签 + 图标 + 去重后 | 总册 S1–S3、A1–A5 通过；`test-layer-entry` 绿 | ARCH + QA |
| P1 评审 | 浮窗 + 菜单 + 拖拽后 | S4–S8、B1–B16、C1–C12 通过；无 off-by-one | ARCH + QA |
| P2 评审 | 顶栏 + 导出后 | S9–S10、D1–D14 通过；对比度达标 | ARCH |
| P3 评审 | 收口 | 测试矩阵全绿；像素哈希一致；演示脚本可复现 | ARCH + QA |

## 4. 冲突解决

1. **数据契约冲突** → 以 `00-master.md` 第 3 章为准；分册必须改文，不得改实现绕过。
2. **视觉 vs 性能** → 先保性能底线（浮窗拖动 ≥55fps、重排 ≤200ms），视觉退让（例如减少阴影/动画）。
3. **交互分歧** → 写 1 页 ADR（背景/选项/决定/代价），24 小时内由 ARCH 裁决。
4. **测试断言冲突** → 只允许「因结构变更而更新断言」，不允许删除覆盖项；删除需 ARCH 签字。

## 5. 交接清单

### SIDE

- [ ] `css/style.css` 页签与卡片样式已改，340px 无溢出
- [ ] `layer-stack.js` 图标、右键入口、反转列表、拖拽已改
- [ ] `text-layers.js` 导出 `moveIdTo`
- [ ] `main.js` 新增 `onDuplicateLayer/onClearLayer/onCopySelectedLayer`、Ctrl+C、`clearBase`
- [ ] `help.js` 文案同步

### FLOAT

- [ ] `#layer-params-drawer` 已 portal 到 body
- [ ] 单壳样式生效（内部 `.sec` 边框 0）
- [ ] 拖拽 + 夹紧 + 位置持久化
- [ ] `js/context-menu.js` 完成并通过键盘验收

### TEXT

- [ ] `boxPresetForLayout` 五分布数值与分册表一致
- [ ] 框菜单追加五个 chip + 复制框
- [ ] 画布空白右键按光标落位
- [ ] `test-text-box-preset.cjs` 全绿

### TOP

- [ ] 顶栏四控件移除，弹层四 id 保留
- [ ] 对比度/字号达标，1440 不换行
- [ ] 导出确认、联动、持久化、文案复位
- [ ] `#btn-export` 不再直接导出

### QA

- [ ] `test-ui-shell.cjs`、`test-layer-entry.cjs`、`test-text-box-preset.cjs` 全绿
- [ ] `scripts/ui-smoke.mjs` 12 条断言 PASS
- [ ] 像素哈希与改造前一致
- [ ] `实施状态.md` 回填证据

## 6. 并行与依赖

```
                 ┌──────────────┐
                 │ ARCH 契约冻结 │
                 └──────┬───────┘
        ┌───────────────┼────────────────┐
        ▼               ▼                ▼
   ┌─────────┐    ┌──────────┐     ┌──────────┐
   │ SIDE P0 │    │ TEXT 预研 │     │ TOP 预研  │
   │ 页签/图标│    │ 五分布数值│     │ 对比度稿  │
   └────┬────┘    └────┬─────┘     └────┬─────┘
        │              │                │
        ▼              ▼                │
   ┌─────────┐    ┌──────────┐          │
   │ SIDE P1 │    │ FLOAT P1 │          │
   │ 排序/复制│    │ 浮窗/菜单 │          │
   └────┬────┘    └────┬─────┘          │
        └───────┬──────┘                │
                ▼                       ▼
          ┌──────────┐          ┌──────────┐
          │ QA 冒烟   │◄─────────│ TOP P2   │
          └────┬─────┘          └────┬─────┘
               ▼                     ▼
          ┌─────────────────────────────┐
          │ P3 回归：像素哈希 + 演示脚本  │
          └─────────────────────────────┘
```

关键路径：`ARCH → SIDE P1（moveIdTo/浮窗入口）→ FLOAT P1（浮窗）→ QA`。
可并行：TOP P2 与 SIDE/FLOAT 无共享文件（除 `index.html` 的不同区段），但**同一时间只允许一人改 `index.html`**，避免冲突。
