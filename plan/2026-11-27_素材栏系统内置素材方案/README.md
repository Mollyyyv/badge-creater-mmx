# 素材栏系统内置素材方案 · 文档地图

> 状态：可评审。执行顺序：P0（资产+骨架）→ P1（精修）→ P2（性能）→ P3（闭环），每阶段按 `00-master.md` 第 9 章验收。

| 文件 | 内容 | 读者 |
| --- | --- | --- |
| [`00-master.md`](00-master.md) | 总册：决策基线、架构、数据契约、管线、验收、预算、风险、DoD、演示 | 全员，先读 |
| [`01-asset-pipeline.md`](01-asset-pipeline.md) | 资产管线分册：构建脚本、类别映射、质检门、manifest | 资产管线工程师 |
| [`02-material-panel.md`](02-material-panel.md) | 素材栏前端分册：DOM、模块接口、预览、载入、样式、降级 | 前端工程师 |
| [`roles.md`](roles.md) | 角色分工、接口契约、评审门、交接清单 | 全员，开工前读 |
| [`p0-task-cards.md`](p0-task-cards.md) | P0 任务卡（根因/文件/步骤/验收/并行） | 开发/QA，先开工 |

**关键约定（唯一真源）**：
- 唯一真源 = `materials/manifest.json`（字段见 00-master 第 3 章）；唯一编辑入口 = `scripts/build-materials.cjs`。
- 转 svg 复用 `server/ai/vectorize.js run()`；默认 `clean` + 自动阈值 + 不反相。
- 载入复用 `handlers.onFile(text, name, source, meta)`，`source='builtin-material'`。
- 不做：在线矢量化、素材运行时管理、彩色保留、搜索/收藏（待确认 Q1–Q4）。

**技术栈**：原生 HTML/CSS/JS + 纯 Node 后端（`server/server.js` 静态托管 + AI/矢量化 API）。
