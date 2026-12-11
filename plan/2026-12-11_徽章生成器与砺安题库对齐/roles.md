# 角色分工与评审门

> 配套 `00-master.md`。开工前全员读这一份。

## 1. 角色表

| 代号 | 负责 | 交付物 | **不负责**（防越界） |
| --- | --- | --- | --- |
| **MASTER**（主控 / 架构） | 决策与口径（尤其 §3.4 换行）、`.gitattributes`、README 两节、门禁签字、风险登记维护 | 交付物 3/9/10/11，`00-master.md` 维护 | 不写业务实现代码、不改文案字面量 |
| **DEV**（实施） | 4 文件白名单同步、7 条渲染文案、`server.js` 的 `stage/hint`、`scripts/standalone-check.ps1` | 交付物 1/2/4/5/8 | 不改接口语义（`code`/`stage`/HTTP 映射）、不加依赖、不动 `history-store` |
| **QA**（质量） | T1/T2 新增闸门、T4–T13 回归全表、vm 沙箱搭建 | 交付物 6/7 + 回归报告 | 不改产品代码；发现缺陷写单交 DEV |

## 2. 接口契约（先冻结再并行）

| 边界 | 上游 → 下游 | 签名 / 字段 | 默认值 |
| --- | --- | --- | --- |
| 前端 | `ui.snapCardNode(s, selectedId)` → DOM | `.snap-id` / `.snap-id-copy` 类名 | 无 |
| 前端 | 点击 → `copySnapshotId(id)` | `(id: unknown) => void` | 空 id → toast warn |
| 前端 | `ui.snapVirtualWindow(rows, scrollTop, viewH)` | 依赖 `SNAP_ITEM_H` | **92** |
| 服务端 | `renderError(code, message, stage)` | 4 个 code × 6 个 stage | stage 可缺 → `'unknown'` |
| 服务端 | `renderHint(stage)` | `(stage: string) => string` | 7 条查表 + 1 兜底 |
| 服务端 | 失败响应 `detail` | `{traceId, stage, hint}` | 旧 `{traceId}` 字段保留 |

## 3. 评审门

| 门 | 谁签 | 看什么 |
| --- | --- | --- |
| M1（P0 后） | MASTER | 4 文件 MD5 相等；`svg\*.svg`=16；`data.bak` 在；T4/T5/T6 不回退 |
| M2（P1 后） | MASTER + QA | T1 0 失败、T2 0 失败；`git diff` 里 `code`/`stage` 零变化 |
| M3（P2 后） | MASTER | `standalone-check.ps1` 8 行 OK；README 两节关键词齐全 |
| M4（P3 后） | MASTER | §10 演示脚本 8 步走完，现场录像或日志存档 |

**未过门不得进入下一阶段。**

## 4. 交接清单（每次交接必须附）

1. `git status --short` 输出（确认只有预期文件变化）。
2. 本次跑过的命令**逐字**与**输出末行**（如 `88/88 通过`）。
3. 失败的测试与原因（哪怕已知红，也要贴基线对照）。
4. 未完成项与阻塞点（一句话一条）。

## 5. 冲突解决

| 冲突 | 裁决 |
| --- | --- |
| 数据契约（字段/类名/文案） | **以 `00-master.md` §3 为准** |
| 文案与测试 | **以 `02-server-render-errors.md` §5.1 的断言为准** |
| 视觉与性能 | 先保性能底线（总册 §7 的 P95 / 1.2× 判据） |
| 实现分歧 | 写 1 页 ADR（背景 / 选项 / 决定 / 代价）到 `plan/2026-12-11_…/adr/`，MASTER 批 |

## 6. 并行原则

**接口先冻结，实现各自独立；每天一次短同步，只对接口与阻塞。** DEV 改代码时 QA 可同步写 T1/T2；MASTER 写文档不依赖两者。
