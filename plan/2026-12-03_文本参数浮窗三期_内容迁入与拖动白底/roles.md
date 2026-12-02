# 角色分工与接口契约

- 状态：待评审

---

## 1. 角色表

| 代号 | 负责 | 交付物 | **不负责** |
| --- | --- | --- | --- |
| **I**（交互） | 内容迁入、拖动交互、白底样式 | `index.html` 面板部分、`js/text-float-panel.js`、`css/style.css` | 不改渲染/材质 |
| **R**（渲染/清理） | 分页清理、`ui.js` 残留引用清除、`focusTextEditor` 调整 | `js/ui.js`、`js/main.js`（如需） | 不改样式配色 |
| **Q**（QA） | 测试扩展与新增、量化验收 | `test-text-float-panel.cjs`、`test-text-float-drag.cjs` | 不改产品代码 |
| **A**（主控） | 契约裁决、阶段门签字、文档同步 | `00-master.md`、`README.md`、`实施状态.md` | 不做具体实现 |

---

## 2. 接口契约（冻结后各自独立实现）

### 2.1 I → R（DOM 契约）

```ts
// 迁移后的确定性事实，R 与 Q 都依赖
'#text-content'     存在于 '#text-float-panel' 内（唯一）
'#btn-text-apply'   存在于 '#text-float-panel' 内
'#text-prop-seg'    全库不存在
'#text-layer-props' 全库不存在
'#text-opacity'     存在于侧栏 [data-panel="text"] 内
'#text-float-panel' 宽度 300px
```

**冻结点**：上述 6 条在 P1 结束时成立且不再变动。

### 2.2 I → Q（浮窗模块对外接口）

```ts
NS.textFloatPanel = {
  sync(state): void,          // 显示/定位/回显（含手动位置优先）
  hide(): void,
  isOpen(): boolean,
  reposition(state): void,    // 相机回调用；拖动中直接 return
  bindClose(): void,
  bindDrag(): void,           // ★ 本期新增：安装标题栏拖动监听
  resetPos(boxId): void,      // ★ 本期新增：清除该框手动位置
  pickPlacement(...),         // 纯函数（已有）
  _test: {
    boxPixelRect, clampPos,   // ★ clampPos 本期新增导出（供单测）
    GAP, PAD, PANEL_W_DEFAULT,
  },
}
```

**冻结点**：`bindDrag` / `resetPos` / `clampPos` 的签名与语义。

### 2.3 R → I（写入口，不变）

```ts
handlers.onSetTextParam(layerId, key, val): void
handlers.onCommitTextEdit(layerId, boxId, content): {ok, …} | undefined
```

**契约**：浮窗内所有控件仍经这两个入口写入；本期不新增、不改变任何写入口。

---

## 3. 评审门

| 门 | 时机 | 必须通过 | 签字人 |
| --- | --- | --- | --- |
| G-0 | 开工前 | §2 接口冻结、无 TODO | A |
| G-1 | P1 完成 | S1/S2/S8 全过（内容编辑行为无回退） | I + Q |
| G-2 | P2 完成 | S3/S4/S6 全过 + 拖动无抖动 | I + Q |
| G-3 | P3 完成 | S5/S7 全过 + C1–C8 + 真机目视 | A + Q |

---

## 4. 交接清单

| 从 | 到 | 交接物 | 验收 |
| --- | --- | --- | --- |
| I → R | 迁移后的 DOM | `index.html` 中 6 条契约成立 | §2.1 逐条静态断言 |
| R → I | `ui.js` 清理完毕 | 无 `propSeg`/`text-box-props`/`text-layer-props` 引用 | grep 0 命中 |
| I → Q | 浮窗模块 | `bindDrag`/`resetPos`/`clampPos` 可调用 | 单测能实例化 |
| Q → A | 验收报告 | 每条 S/C/B 判据的实测输出 | 数字，不是"通过" |

---

## 5. 冲突解决

| 冲突 | 裁决 |
| --- | --- |
| 数据/契约冲突 | 以 `00-master.md` §3 为准 |
| 视觉 vs 可用性（如白底与画布同色） | **先保可用性**（必须能看清边界），再调观感 |
| 实现分歧 | 写 1 页 ADR（背景/选项/决定/代价），A 裁决 |

---

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-03 | 初版：4 角色、3 组接口契约、3 道评审门、交接清单 |
