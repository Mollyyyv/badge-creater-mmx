# Task 2 brief — state.regionGraph 接线

你在「徽章生成器-伪3D」P1 的第 2 个任务：把 T1 已完成的 `NS.regionize.build` 接进应用状态 `js/main.js`。**只改 js/main.js**，不新增文件、不改渲染代码。

## 新增状态（defaultState() 里，放在 lineArt 之后）
```js
/* 区域编辑：regionGraph = regionize.build 输出（彩色区域图，与 regionFill 的空白区填色并存）；
 * selection = 选中集 + 悬浮 id；regionHistory = 区域编辑撤销栈 */
regionGraph: null,
selection: { ids: new Set(), hover: 0 },
regionHistory: [],
```

## 接线点（读 js/main.js 找精确落点）
1. `loadSvg()`：在现有 `state.region = NS.regionFill.build(parsed, geom);` 的 try/catch 之后，同样 try/catch 加：
```js
state.regionGraph = null;
state.selection = { ids: new Set(), hover: 0 };
state.regionHistory = [];
try {
  state.regionGraph = NS.regionize.build(parsed, geom);
} catch (err) {
  console.warn('[区域编辑] 区域识别失败：', err);
}
```
2. `onClearSvg()`：在清空 `state.region`/`svgSig`/`fill` 同处，追加清空 `regionGraph/selection/regionHistory`。
3. `onReset()`：现在用解构保留了 `region, fill, sig`。同样解构保留 `regionGraph, selection, regionHistory`（区域图与图案绑定，不重建），并在 `state = defaultState()` 之后与 `state.region = region` 等一起恢复。
4. `captureParams()`：在 `fill` 之后加 `regions: state.regionGraph ? state.regionGraph.regions.map(r => ({ ...r })) : null,`（只序列化可编辑 regions 数组，不序列化 ids Int32Array）。
5. `applySnapshotParams(p)`：在现有 fill 恢复块之后，加区域恢复——仅当 `p.regions && p.regions.length && state.regionGraph && p.fill && p.fill.svgSig === state.svgSig` 时，按 region id 对齐恢复可编辑字段：
```js
if (p.regions && p.regions.length && state.regionGraph && p.fill && p.fill.svgSig === state.svgSig) {
  for (const saved of p.regions) {
    const r = state.regionGraph.regions[saved.id - 1];
    if (r) {
      r.name = saved.name; r.colorOverride = saved.colorOverride; r.material = saved.material;
      r.heightOffset = saved.heightOffset; r.visible = saved.visible; r.locked = saved.locked; r.z = saved.z;
    }
  }
  state.regionHistory = [];
}
```
（本任务只恢复 state；纹理/渲染同步在 T3/T5 接上，不要在这里碰 renderer。）

## 验证
- `node --check js/main.js` 必须通过。
- 浏览器 E2E（导入 SVG 后 regionGraph.count 可见、移除/重置后为 null）是 T10 范畴；本任务只要求语法 + 代码路径正确，不要求真机跑。

## 约束
- 只改 js/main.js；不派 subagent；不碰渲染代码；改动最小、与现有 fill 的写法对齐。

## 报告契约
完整报告写 C:\Users\mumuxi\Desktop\徽章生成器-伪3D\.superpowers\sdd\2026-11-22_P1区域级编辑实施计划\task-2-report.md；返回只含：状态（DONE/DONE_WITH_CONCERNS/NEEDS_CONTEXT/BLOCKED）、提交 hash、`node --check js/main.js` 结果、疑虑。
