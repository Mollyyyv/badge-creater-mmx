# 图案层多图案栈方案 · 文档地图

> 状态：可评审。执行顺序：P0（模型重构）→ P1（渲染多 Pass）→ P2（填色拾取）→ P3（交互）→ P4（闭环），每阶段按 `00-master.md` 第 9 章验收。

| 文件 | 内容 | 读者 |
| --- | --- | --- |
| [`00-master.md`](00-master.md) | 总册：决策基线、架构、数据契约、管线、验收、预算、风险、DoD | 全员，先读 |
| [`01-pattern-model.md`](01-pattern-model.md) | 数据模型分册：单值→patternItems、handlers、迁移 | 模型工程师 |
| [`02-renderer.md`](02-renderer.md) | 渲染分册：sprite 池、逐项纹理/uniform、导出 | 渲染工程师 |
| [`03-fill-hit.md`](03-fill-hit.md) | 填色与命中分册：每图案填色、逆序命中、手势分流 | 填色/交互工程师 |
| [`04-interaction.md`](04-interaction.md) | 交互分册：多选导入、图案栈、拖拽排序、虚线框、置顶置底 | 交互工程师 |
| [`roles.md`](roles.md) | 角色分工、接口契约、评审门、交接清单 | 全员，开工前读 |
| [`p0-task-cards.md`](p0-task-cards.md) | P0 任务卡（根因/文件/步骤/验收/并行） | 开发/QA，先开工 |

**关键约定（唯一真源）**：
- 唯一真源 = `state.patternItems[]`（数组顺序 = 自底向上 z 序）；唯一编辑入口 = `main.js` 的 pattern handlers。
- 渲染 = N 个 pattern Sprite（每项独立 Filter/uniform/纹理），`layerRoot` 内 base→pattern[底→顶]→text；遮挡由 Pixi 显示列表天然实现。
- 填色/区域每图案独立；命中顶→底逆序。
- `MAX_PATTERNS = 20`（已拍板）。
- 导入语义 = 追加（非替换）。
- 虚线框含 8 手柄移动 + 旋转柄（已拍板 Q4）。

**技术栈**：原生 HTML/CSS/JS + PixiJS v7 WebGL（自定义 SDF 着色器，单 Filter 多 uniform）+ 纯 Node 后端。
