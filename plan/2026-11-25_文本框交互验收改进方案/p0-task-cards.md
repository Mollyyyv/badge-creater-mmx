# P0 任务卡（可立即开工）

> 依据 `00-master.md` §4/§9；每张卡一个可提交单元。
> 顺序建议：P0-1 → P0-2 → P0-3 → P0-4 → P0-5 → P0-6 → P0-7 → P0-8。
> 并行：P0-1/P0-4/P0-7 可并行；P0-2/P0-3/P0-5/P0-6 需串行在模型/覆盖层上。

## P0-1 删除顶栏 layerbar

- 根因：`index.html:671-678` 四个勾选；`ui.js` `updateLayerBar`/`chk-*` 绑定。
- 改动：
  1. 删 `.layerbar` 整块；
  2. 删 `updateLayerBar()` 调用/定义与 `chk-*` 监听；
  3. 线稿开关移到 `#pane-layers` 底部（`id="chk-unlit-side"`），快捷键 L 保留；
  4. 删 `layerbar` CSS。
- 验收：`document.querySelector('.layerbar')===null`；侧栏 eye 可切显隐；线稿可用。
- 测试：`test-layer-entry` 新增无 `.layerbar`、线稿入口存在。
- 并行：可与 P0-4/P0-7 并行。

## P0-2 旋转手势重写

- 根因：`selection-overlay.js:404-482`；`.h-rot` 14px（`css/style.css:246-254`）；无 capture/rAF；pointerdown 重建 DOM。
- 改动：
  1. `text-gesture.js` 新增 `unwrapAngle/rotateAccumulate`；
  2. `.h-rot` 20px + 32px 命中；`cursor:grab`；
  3. pointer capture；pointerId 校验；rAF 合并；
  4. 旋转中隐藏 `.layout-handle`，不重建 overlay；
  5. `moved` 阈值才写历史。
- 验收：0→360 连续，首帧 ≤0.5°，Shift 15°，出窗口不断。
- 测试：`test-text-gesture` 跨 ±180/360；CDP 旋转脚本。
- 注意：不要与 P0-6 的布局点命中冲突。

## P0-3 缩放联动字号 + 字形伸缩

- 根因：`selection-overlay.js:490-493` 只发 rect；`text-gesture.resizeRect` 无字号；`text-bake` 只 scaleY=1。
- 改动：
  1. `text-layers` 增 `stretchX/Y`（0.25..4，默认 1），进 `boxShapeSig`；
  2. `resizeRect` 输出 `kx/ky`；覆盖层按总册 §5.2 计算 fontSize/stretch；
  3. `layoutText` 应用 stretch 到中心/advance/bounds，输出 `scaleX/Y`；
  4. `bakeBox` `ctx.scale(scaleX,scaleY)`；
  5. 侧栏「重置伸缩」。
- 验收：角 1.5×→字号 96；边 1.5×→字形 x 1.5×；缩放中不重烘。
- 测试：`test-text-gesture` 公式、`test-text-layout-v4` bounds、`test-text-bake` scale 调用。

## P0-4 排除键修复（拖拽丢层）

- 根因：`main.js:1106/1349` 传 `b.id`；`text-bake.js:480` 只比 `b.id`；`previewBoxId` 跨层同 id。
- 改动：
  1. `compositeAtlas` 改 `exclude:{layerId,boxId}`；
  2. `atlasSig` 用 `layerId:boxId`；
  3. `previewKey` 用同键，`updateBoxGesture`/`end` 同步；
  4. 回归测试两层同 `b1`。
- 验收：拖 A 层 b1 时 B 层 b1 仍可见；取消恢复。
- 测试：`test-text-bake-v3` 新用例；CDP 两层截图。
- 并行：可与 P0-1/P0-7 并行。

## P0-5 布局 chip / 正反 / 上下弧按钮

- 根因：只有下拉（`index.html:962`）；朝向行仅 arch/ring（`ui.js:465`），无正反文案/按钮。
- 改动：
  1. 5 个 chip，与 select 双向；
  2. 上/下弧快捷切换；
  3. 弧/环显示「正向/反向」segmented；
  4. `updateTextPanel` 同步 active/aria。
- 验收：点下弧立即切换；正反字形差 180°；chip 高亮正确。
- 测试：`test-layer-entry` 静态 id/按钮；CDP 点击。

## P0-6 实时虚线穿字心

- 根因：`selection-overlay.js:225-280` 构建一次；`main.js` 拖拽不通知 overlay；参考线用百分比近似。
- 改动：
  1. `layoutText` 输出 `line`；
  2. overlay 用 glyph 中心画 polyline；
  3. layout 手势每帧用 proposal 重绘 guide；
  4. 文字重烘 60ms 节流/松手一次；
  5. 控制点按几何放置。
- 验收：拖动虚线连续跟随；所有布局穿字心；松手一致。
- 测试：`layout-v4` line/中心；CDP 拖动 path 变化。

## P0-7 导出安全兜底

- 根因：`exporter.js:30-38` 只 `a.download`；`file://` 被拦截。
- 改动：
  1. `saveBlob(blob,name)` 抽象；
  2. Picker（用户手势内）→ 新标签/剪贴板 → 下载；
  3. `#export-fallback` 模态；
  4. 导出日志/状态显示 method。
- 验收：`file://` 至少一种保存方式；http 正常下载；取消不渲染。
- 测试：静态/单元 `saveBlob` 决策；CDP 设置 download behavior；手动 file://。
- 并行：独立。

## P0-8 模板替换 + 回归

- 根因：`text-layers.js:286-333` 旧模板，无斜排。
- 改动：5 模板（直排/上弧/下弧/整圈/斜排），更新测试。
- 验收：5 模板按钮一一对应 kind；旧数据不报错。
- 测试：`test-text-serialize`/`test-text-schema-v3`。
- 注意：旧模板只影响新建；旧快照走迁移。

## 提交前检查

```powershell
node test-text-layout-v4.cjs
node test-text-gesture.cjs
node test-text-bake-v3.cjs
node test-text-schema-v3.cjs
node test-text-serialize.cjs
node test-layer-entry.cjs
node test-shader-syntax.cjs
node test-history.cjs
```

浏览器：12 条清单 + 10 分钟演示（总册 §10）。
