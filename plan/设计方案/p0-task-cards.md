# P0 任务卡（2 周，可直接开工）

> 依据：主控拍板「P0 先交付」。每张卡都给出根因、文件、步骤、验收与测试；不改架构，只修用户马上能感知的问题。
> 估算按 1 名熟悉代码的前端 + 1 名图形/QA 并行；人日为单卡毛估，含自测不含联调。

---

## P0-1 导入保色（问题 6）

**目标**：彩色 SVG/PNG 导入后保留填充色，不再只剩线框。

**根因**：`js/svg-parser.js:72-76` 的 `isMaskEntry()` 只保留亮度 <0.5 的填充；浅色/彩色填充被丢弃。

**改动文件**

- `js/svg-parser.js`：新增 `isHeightEntry(e)`（原深色判定），`isMaskEntry` 改为保留所有可见图元；
- `js/contours.js`：geometry 条目带 `fillColor/strokeColor/fillRule`；
- 新增 `js/albedo.js`：Canvas2D 2048 绘制彩色 albedo（含透明度、文字）；
- `js/sdf.js`：高度掩膜仍用 `isHeightEntry`，albedo 单独输出；
- `js/shader.js`：新增 `uAlbedoTex/uAlbedoOn`，片元 `baseColor = mix(uBaseColor, albedo.rgb, uAlbedoOn)`；
- `js/main.js`：导入后生成 albedo，存 `state.albedo`；导出复用；
- `index.html`：可选「保留原色」勾选（默认开）。

**步骤**

1. 先跑现有书本 SVG，记录「路径图形 937、外轮廓 937、镂空 340」与当前出图；
2. 改 `isMaskEntry` 保留全部图元；确认缩略图/渲染不再只剩线框；
3. 新增 albedo 生成；先只做「整图 albedo + 现有 SDF 高度」，不做区域；
4. shader 采样 albedo；无 albedo 时回退旧行为；
5. 导出走同一 albedo；对比 1024/2048；
6. 加回归：书本图颜色覆盖率 ≥95%，线条仍凸起。

**验收**

- 书本 SVG 的橙/米色填充保留；线条可见；
- 不再出现「巨大线框超出画布」；
- 2048² 导出 ≤3s；旧单色 SVG 行为不变。

**风险**：浅色填充会让高度掩膜变平 → 必须把 albedo 与高度掩膜分开；文字可能被当填充 → 先按文字层处理，P1 再分区。

---

## P0-2 立体参数实时、可见（问题 3）

**目标**：拖动立体参数，2D 立即变、3D 300ms 内重烘；能明显看出「印记」。

**根因**：`index.html:154-171` 浮雕由 `m`（SDF 距离）驱动，实心内部 `m` 很大 → 浮雕恒 0；3D 900ms 防抖造成「没反应」。

**改动文件**

- `js/main.js`：`applyParam` 的 layers 变更只 `sync()`，不 `scheduleRebuild`；几何键才重建；
- `js/ui.js`：立体滑杆 `input` 事件即时 `applyParam`，`change` 再落历史；
- `js/viewer3d.js`：`invalidate` 防抖 900→300ms；重烘时显示状态；
- `index.html`：加「浮雕对比」按钮 `#btn-relief-compare`；
- `js/shader.js`：新增 `uReliefBoost`（对比用），不改默认。

**步骤**

1. 用现有样例拖「浮雕高度」，记录是否每帧更新；
2. 把 layers 的 `sync` 与 `scheduleRebuild` 解耦；
3. 3D 重烘防抖降 300ms，加「重烘中」状态；
4. 加对比按钮：临时 ×2 浮雕/×1.5 深度，再点恢复；
5. 对实心区域加「内部微浮雕」开关（P0 用球冠近似，P1 由区域高度替代）。

**验收**

- 2D 参数变化 ≤50ms 可见；
- 3D 重烘 ≤300ms；「浮雕对比」差异肉眼可见；
- 连续拖动不卡顿、不堆积任务。

---

## P0-3 中文提示词 + 粘贴指南（问题 2）

**目标**：提示词全中文，用户知道复制到哪、之后怎么用。

**改动文件**

- `js/prompt.js`：重写 `compile()` 为中文模板；加 `GUIDE` 数据；`renderChecks()` 中文；
- `index.html`：`#sec-prompt` 内加「使用说明」折叠区与 6 个入口链接；
- `css/style.css`：`.prompt-guide` 样式；
- `README.md`：同步提示词说明。

**步骤**

1. 按 `03-prompt-material.md` 的主模板替换；
2. 6 个入口：ChatGPT/豆包/即梦/Recraft/Ideogram/Midjourney，每个写「粘贴位置/参数/导出格式」；
3. 生成后加「复制」「打开工具」「我已生成，去导入」；
4. 6 项自检中文化；修复提示词 5 条放高级；
5. 实测输出无英文句子（技术名词除外）。

**验收**

- 输出 100% 中文；6 个入口可点击；
- 用户能在面板内完成「生成→复制→外部生成→回导」；
- 自检 6 项全绿。

---

## P0-4 全页面与折叠（问题 8）

**目标**：左右栏可折叠，画布可全屏审稿。

**改动文件**

- `index.html`：左右 `<aside>` 加折叠按钮；顶栏加「专注」；
- `css/style.css`：`.main.is-left-collapsed`、`.is-right-collapsed`、`.focus-mode`、过渡；
- `js/ui.js`：绑定按钮、快捷键、localStorage；
- `js/main.js`：窗口 resize 后重算画布。

**步骤**

1. 加按钮与 class 切换；
2. 宽度过渡 180ms；`prefers-reduced-motion` 关闭；
3. `F/Esc`、`Ctrl+\`、`Ctrl+Shift+\`；
4. 状态持久化 `badge.layout.v1`；
5. 窄屏 <1100px 默认折叠右栏。

**验收**

- 折叠后画布 ≥90% 宽；刷新保持；快捷键可用；无抖动。

---

## P0-5 每个模块的「!」（问题 9）

**目标**：每个模块右侧有「!」，悬停/点击解释作用。

**改动文件**

- `index.html`：每个 `<summary>` 加 `button.help-btn`；
- 新增 `js/help.js`：`HELP` 字典 + popover + 事件委托；
- `css/style.css`：`.help-btn/.help-pop`；
- `js/ui.js`：首次引导。

**步骤**

1. 8 个模块各写四段：作用/参数/交互/误用；
2. hover 300ms、focus、click 打开；`Esc`/外部点击关闭；
3. `aria-expanded/aria-controls`；移动端 bottom sheet；
4. 首次进入高亮一次，localStorage 记录。

**验收**

- 每个模块都有「!」；键盘可开；内容与实现一致。

---

## P0-6 无效控件清理（问题 5）

**目标**：控件与像素影响对齐，删/改「拖了没反应」的项。

**改动文件**

- `js/ui.js`：`TEX_OPTIONS`/`SLIDERS.tex.show` 按类型显示；
- `index.html`：纹路类型 2/3 文案区分；
- `js/shader.js`：类型 2 固定 90°，类型 3 用 `uTexAngle`；
- 新增 `docs/control-ledger.md`（或本目录 `control-ledger.md`）。

**步骤**

1. 建台账：控件路径/默认/作用/像素差证据/结论；
2. 类型 2 固定竖向，类型 3 才显示角度；
3. `texBlur` 只对拉丝、`texFalloff` 只对同心显示；
4. 像素差 <1% 的删除/合并；删除项留档。

**验收**

- 切换类型有明显差异；无无效控件；台账 100%。

---

## P0-7 导出归一（问题 6 边界）

**目标**：导出四周对称留白 6%，无黑边/贴边。

**改动文件**

- `js/exporter.js`：alpha bbox 裁切 + 6% 对称留白 + alpha 清理；
- `js/renderer.js`：预览 fit 与导出一致；
- `test-export.cjs`（新增）：检查四边留白差 ≤1px。

**步骤**

1. 读 alpha bbox；
2. 按内容居中 + 6% padding 重排；
3. alpha<8 清理；1px 去黑边；
4. 1024/2048/4096 同逻辑；
5. 视觉对比 1024 vs 2048。

**验收**

- 四边留白差 ≤1px；无黑边/虚线；两分辨率视觉一致。

---

## 依赖与并行

```
P0-1 保色 ─┬─> P0-2 立体可见（可并行）
P0-4 折叠 ─┼─> P0-5 帮助（可并行）
P0-3 提示词 ─┘
P0-6 控件清理（依赖 P0-2 的滑杆改造）
P0-7 导出归一（独立）
```

## P0 退出标准

- 7 张卡全部验收；
- 现有测试全过（118/105/496/adjust）；
- 新增回归：保色、实时、导出归一；
- 用户用同一张书本 SVG 走完「导入→调参→折叠→帮助→导出」。
