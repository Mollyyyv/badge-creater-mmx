# 角色分工与接口契约

> 配套 `00-master.md`；接口以总册 §3 为准，分册只能补充细节。

## 1. 角色表

| 代号 | 负责 | 交付物 | 不负责 |
| --- | --- | --- | --- |
| INT（交互/手势） | 旋转、缩放、指针 capture、rAF、实时虚线 | `text-gesture.js`、`selection-overlay.js` 手势部分 | 排版算法、导出 |
| LAY（排版/渲染） | `stretchX/Y`、glyph 中心/line、烘焙、包围盒 | `text-layout-v4.js`、`text-bake.js` | 侧栏 UI、导出策略 |
| UI（布局/UI） | 删除 layerbar、5 chip、正反按钮、模板、侧栏 | `index.html`、`ui.js`、`text-layers.js` 预设 | 手势数学、导出 |
| PLT（平台/导出） | 保存兜底、file://、剪贴板、Picker | `exporter.js`、导出模态 | 文字渲染 |
| QA | 单测/浏览器脚本/演示 | 测试、截图、验收报告 | 架构决策 |

## 2. 接口契约

### 2.1 INT → LAY

```ts
resizeResult: {
  rect: Rect;
  fontSize: number;
  stretchX: number;
  stretchY: number;
  layoutRadius?: number;   // ring
}
```

- 角手柄：`stretchX/Y` 不变，`fontSize*=k`。
- 边手柄：`fontSize*=sqrt(kx*ky)`，`stretchX*=kx/sqrt(kx*ky)`，`stretchY*=ky/sqrt(kx*ky)`。
- `rect` 由 `resizeRect` 输出；调用方保持 `fit='text'`（固定框越界由烘焙自动切 text，不设裁剪边界）。

### 2.2 LAY → INT/UI

```ts
layoutResult: {
  glyphs: Glyph[];       // x/y 为 stretch 后 px@2048；line 分组
  frame: {w,h};
  bounds: Rect;
  fontPx: number;
}
```

INT 只用 `glyphs` 的 `x/y/line` 画虚线；UI 只用 `bounds/fontPx` 回填。

### 2.3 UI → 主控

```ts
onSetTextParam(layerId, 'layout'|'layoutMode'|'fit'|'stretch', patch)
onSetTextParam(layerId, 'fontSize', number)
```

- `layout` 合并 `LayoutSpec`；`layoutMode` 切 kind；`fit` 切 text/fixed；`stretch` 重置/设置。
- 所有入口统一到 `setTextParam`，不直接写 DOM/模型。

### 2.4 PLT → 主控

```ts
saveBlob(blob, name): Promise<{ok, method, error?}>
```

`method: 'picker'|'download'|'tab'|'clipboard'`。

## 3. 评审门

| 门 | 必须通过 | 签字 |
| --- | --- | --- |
| P0 | 无 layerbar；两层 b1 不丢；旋转 360° | INT+QA |
| P1 | 字号联动/拉伸；实时虚线；性能预算 | INT+LAY |
| P2 | 5 chip/正反/模板；导出兜底 | UI+PLT+QA |
| P3 | 12 条清单 + 10 分钟演示 | 全员 |

## 4. 交接清单

- 字段变更先改 `00-master.md` §3，再改分册；
- 手势公式只放 `text-gesture.js`，UI 不复制数学；
- 所有排除/预览键必须 `layerId:boxId`；
- 导出失败必须有 UI 提示，不能静默；
- 每个任务附复现命令/截图路径；
- 旧模板/旧数据迁移必须过 `test-text-schema-v3`。

## 5. 冲突解决

1. 数据契约冲突：总册为准。
2. 视觉 vs 性能：先保 P95 预算，再补视觉。
3. 手势 vs 布局控制点命中：控制点优先于框体，旋转中隐藏控制点。
4. 实现分歧：写 1 页 ADR（背景/选项/决定/代价），主控签字。
