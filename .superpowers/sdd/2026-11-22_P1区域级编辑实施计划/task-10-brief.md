# Task 10 brief — 收尾：清理 + 回归 + 文档

P1 第 10 个任务（收尾）：修两个遗留（F5 redo 清空、R13 移除 z 死控件）、补 test.html regionize 用例、跑全量 Node 回归、更新 README/帮助。

## 1. F5 — regionRedo 三处清空（js/main.js）
在 loadSvg、onClearSvg、applySnapshotParams 里，凡是 `state.regionHistory = []` 的清理点，同处补 `state.regionRedo = [];`。

## 2. R13 — 移除 z 死控件（index.html + js/ui.js）
移除区域检查器面板「上移」「下移」两个按钮及 ui.js 接线（z 在 SDF 渲染无消费，留死控件违反控件台账原则）。main.js 的 onRegionZ handler 保留为元数据接口、不再暴露 UI。若 help.js 的 region 条目提到上下移，同步删除。

## 3. test.html — 挂 regionize 浏览器单测
在 test.html 加载 js/regionize.js 并加其纯函数用例（quantize/components/kindOf/parentOf/regionAt/idPixels/colorOverridePixels，与 test-region.cjs 同断言）。确保 test.html 无**新增**失败（现有 2 条存量失败不动，报告说明）。

## 4. 全量 Node 回归
依次跑并记录退出码：
`node test-base-sdf.cjs`、`node test-stroke-sdf.cjs`、`node test-adjust.cjs`、`node test-region.cjs`。全部须退出码 0。

## 5. 文档
- README.md 加「区域编辑」一节：区域图（颜色量化+按色连通域，色块/描边/文字/外环成区）、逐区域 颜色/材质(6预设+inherit)/高度(px@2048)/可见/命名/锁定、点选+Shift 多选+悬浮、撤销 Ctrl+Z、快照持久化；已知限制（z 层级暂不参与渲染；浏览器渲染自检需人工复核；彩色 SVG 区域效果最佳、纯线稿仅整体成区）。
- js/help.js 的 region 条目与最终实现对齐。

## 验证
- 4 个 node 测试全绿；test.html 无新增失败；node --check 所有改动 js 通过。

## 约束
- 不派 subagent；不改 EDT/SDF；不改渲染行为（除移除 z 死控件）。

## 报告契约
完整报告写 C:\Users\mumuxi\Desktop\徽章生成器-伪3D\.superpowers\sdd\2026-11-22_P1区域级编辑实施计划\task-10-report.md；返回只含：状态、提交 hash、4 个 node 测试结果、test.html 结果、疑虑。
