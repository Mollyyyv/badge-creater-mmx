# 04 · 顶栏排版与导出弹层（顶栏分册）

> 文档状态：v1.0（可评审）
> 定位：承接总册第 5.5、5.6 节
> 范围：顶栏字号/颜色/对比度、导出四项参数弹层的结构/交互/状态同步/验收；**本文件不改任何应用代码**
> 与总册关系：导出仍走唯一入口 `NS.exporter.exportPng(state, config)`，控件 id 不变

## 0. 结论先行

1. 顶栏按钮统一 **13.5px / 600 / 白字**，幽灵按钮加 10% 白底 + 38% 白边，对比度从约 **1.2:1 提升到 12.4:1**。
2. 主按钮「导出图片」用 accent 底白字，对比度 **4.6:1**，固定文案不再被 `setExporting` 改成「导出透明 PNG」。
3. 四个导出控件从顶栏移除，进入 body 级弹层 `#export-pop`；`#btn-export` 只负责开关。
4. 弹层内保留原 `#sel-export-format / -res / -bg / -quality` 四个 id，`main.js:2162-2173` 的读取逻辑零改动。
5. 弹层内增加文件名预览与「导出」确认按钮；格式/分辨率的联动（JPEG 强制白底、PNG 禁用质量）在 UI 层即时体现。
6. 参数选择持久化到 `badge.export.v1`，刷新后保持。

## 1. 现状基线

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 顶栏按钮 | `.btn` 默认 `color:#374151` + 白底 | `css/style.css:392-396` | 顶栏幽灵按钮无白底 → 深灰字压深蓝 |
| 幽灵按钮 | `.btn.ghost` 只去背景 | `css/style.css:401` | 对比度约 1.2:1，几乎不可读 |
| 字号 | 12.5px | `css/style.css:395` | 偏小，中文笔画糊 |
| 主按钮 | 12.5px / 600 | 同上 | 可读但不够醒目 |
| 导出控件 | 4 个控件直排顶栏 | `index.html:814-828` | 占约 460px，挤压品牌与动作按钮 |
| 导出按钮 | 点击即导出 | `js/ui.js:1970` | 无确认、无法在导出前复核参数 |
| 文案 | 导出中改成「导出透明 PNG」 | `js/ui.js:1331-1334` | 与「导出图片」不一致，导出后长度跳变 |
| 下拉样式 | 只作用于 `.topbar select` | `css/style.css:47-51` | 移入弹层后需要新的作用域样式 |

## 2. 顶栏排版

### 2.1 结构（目标）

```
┌────────────────────────────────────────────────────────────────────────────┐
│ ‹ 返回  徽章渲染工作台 砺安·徽章伪3D      [进度条 62%]  [收起参数] [关闭快照] [导出图片 ▾] │ 56px
└────────────────────────────────────────────────────────────────────────────┘
                                                                       │
                                                    ┌──────────────────┴────────┐
                                                    │ 导出设置                   │
                                                    │ 格式      PNG（透明）      │
                                                    │ 分辨率    2048×2048        │
                                                    │ 背景      透明             │
                                                    │ 质量      0.92（JPEG/WebP）│
                                                    │ 文件名    徽章-2048px.png   │
                                                    │            [取消] [导出]   │
                                                    └───────────────────────────┘
```

### 2.2 字号 / 颜色 / 对比度

| 元素 | 字号 | 字重 | 前景 | 背景 | 对比度 | 判定 |
| --- | --- | --- | --- | --- | --- | --- |
| 品牌 | 16px | 700 | `#FFFFFF` | `#102E79` | 12.4:1 | AAA |
| 品牌副标题 | 12px | 400 | `rgba(255,255,255,.78)` | `#102E79` | ≈8.0:1 | AAA |
| 返回按钮 | 13.5px | 600 | `#FFFFFF` | 10% 白 + 深蓝 | ≥11:1 | AAA |
| 幽灵按钮（收起参数/关闭快照） | 13.5px | 600 | `#FFFFFF` | 10% 白 + 深蓝 | ≥11:1 | AAA |
| 主按钮（导出图片） | 13.5px | 700 | `#FFFFFF` | `#E6212A` | 4.6:1 | AA |
| 导出进度文字 | 12px | 400 | `rgba(255,255,255,.92)` | `#102E79` | ≈11:1 | AAA |
| 弹层正文 | 12.5px | 400 | `#1F2329` | `#FFFFFF` | 15.8:1 | AAA |
| 弹层标签 | 12px | 400 | `#6B7280` | `#FFFFFF` | 4.8:1 | AA |

> 对比度按 WCAG 2.1 相对亮度公式计算；改造前幽灵按钮 `#374151` on `#102E79` ≈ **1.2:1**（几乎不可读），是需求 5 的直接根因。

### 2.3 CSS

```css
.topbar .btn {
  height: 34px; padding: 0 13px;
  display: inline-flex; align-items: center; gap: 6px;
  font-size: 13.5px; font-weight: 600; letter-spacing: .2px;
  color: #fff; background: rgba(255,255,255,.10);
  border: 1px solid rgba(255,255,255,.38); border-radius: 8px;
  white-space: nowrap; flex: none;
}
.topbar .btn:hover { background: rgba(255,255,255,.18); border-color: #fff; color: #fff; }
.topbar .btn:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
.topbar .btn:disabled { opacity: .5; cursor: not-allowed; }
.topbar .btn.primary {
  background: var(--accent); border-color: var(--accent);
  font-weight: 700;
}
.topbar .btn.primary:hover { background: var(--accent-hover); border-color: var(--accent-hover); }
.topbar select { height: 34px; font-size: 13px; padding: 0 8px; }
.plabel { font-size: 12px; color: rgba(255,255,255,.92); min-width: 76px; }
.brand-sub { font-size: 12px; color: rgba(255,255,255,.78); }
```

| 参数 | 值 | 理由 |
| --- | --- | --- |
| 高度 34px | 与侧栏 32px 页签、输入控件 34px 协调 | 44px 会让顶栏显笨 |
| 圆角 8px | 与全局 `.btn` 一致 | 不引入新圆角档位 |
| padding 13px | 「关闭快照」4 字 ≈ 54px + 26 = 80px | 不换行 |
| gap 12px → 8px（<1200px） | 窄屏防溢出 | 见 2.4 |
| focus-visible | 白色 2px 外描边 | 深蓝底上可辨 |

### 2.4 窄屏规则

```css
@media (max-width: 1199px) {
  .topbar { gap: 8px; padding: 0 10px; }
  .topbar .btn { padding: 0 10px; font-size: 13px; }
  .brand-sub { display: none; }
  .plabel { min-width: 56px; }
}
```

- 1440：完整显示；
- 1280：完整显示；
- 1024：隐藏副标题，按钮不换行，导出按钮仍可见；
- <900：顶栏允许横向滚动（`overflow-x:auto`）而不是换行压缩。

### 2.5 文案修正

| 位置 | 现在 | 目标 |
| --- | --- | --- |
| 导出按钮 | 「导出图片」→ 导出中「导出中…」→ 结束「导出透明 PNG」 | 「导出图片」→「导出中…」→「导出图片」 |
| 按钮 title | 「按当前图层显隐导出（所见即所得），请先检查图层状态」 | 「打开导出设置（按当前图层显隐导出）」 |
| aria | 无 | `aria-haspopup="dialog"`、`aria-expanded="true/false"`、`aria-controls="export-pop"` |

## 3. 导出弹层

### 3.1 结构

```html
<!-- body 末尾 -->
<div class="export-pop" id="export-pop" role="dialog" aria-label="导出设置" hidden>
  <div class="ep-head">
    <span class="ep-title">导出设置</span>
    <button class="ep-close" id="export-pop-close" type="button" aria-label="关闭导出设置">×</button>
  </div>
  <div class="ep-body">
    <label class="ep-row">
      <span class="ep-lbl">格式</span>
      <select id="sel-export-format">
        <option value="png" selected>PNG（透明）</option>
        <option value="jpeg">JPEG（白底）</option>
        <option value="webp">WebP（透明）</option>
      </select>
    </label>
    <label class="ep-row">
      <span class="ep-lbl">分辨率</span>
      <select id="sel-export-res">
        <option value="1024">1024×1024</option>
        <option value="2048" selected>2048×2048</option>
        <option value="4096">4096×4096</option>
      </select>
    </label>
    <label class="ep-row">
      <span class="ep-lbl">背景</span>
      <select id="sel-export-bg">
        <option value="transparent" selected>透明</option>
        <option value="white">白底</option>
      </select>
    </label>
    <label class="ep-row">
      <span class="ep-lbl">质量</span>
      <input id="sel-export-quality" type="number" min="0.6" max="1" step="0.05" value="0.92">
      <span class="ep-unit">JPEG / WebP</span>
    </label>
    <div class="ep-sep"></div>
    <div class="ep-file">
      <span class="ep-lbl">文件名</span>
      <code id="export-name-preview">徽章-2048px.png</code>
    </div>
    <p class="ep-hint">导出按当前图层显隐生成（所见即所得）；大分辨率会重新生成 SDF，耗时更长。</p>
  </div>
  <div class="ep-ops">
    <button class="btn" id="export-pop-cancel" type="button">取消</button>
    <button class="btn primary" id="btn-export-confirm" type="button">导出</button>
  </div>
</div>
```

- 四个原控件 **id 原样保留**，只是换了父节点；
- 原顶栏中的 `<select>` / `<input>` 节点整体剪切进弹层（不是复制），避免重复 id。

### 3.2 样式

```css
.export-pop {
  position: fixed; z-index: 46; width: 300px;
  background: #fff; border: 1px solid var(--border-strong);
  border-radius: 12px; box-shadow: var(--shadow-pop);
  padding: 12px 14px 10px;
  display: flex; flex-direction: column; gap: 10px;
}
.export-pop[hidden] { display: none; }
.ep-head { display: flex; align-items: center; }
.ep-title { font-size: 13.5px; font-weight: 700; color: var(--text); }
.ep-close { margin-left: auto; width: 22px; height: 22px; border: 0; background: transparent;
  border-radius: 6px; color: var(--muted); font-size: 15px; cursor: pointer; }
.ep-close:hover { background: var(--panel-2); color: var(--text); }
.ep-row { display: grid; grid-template-columns: 54px 1fr; align-items: center; gap: 8px; }
.ep-lbl { font-size: 12px; color: var(--muted); }
.export-pop select, .export-pop input {
  width: 100%; height: 30px; font-size: 12.5px;
  border: 1px solid var(--border-strong); border-radius: 7px; padding: 0 7px;
  background: #fff; color: var(--text);
}
.export-pop select:focus, .export-pop input:focus { outline: none; border-color: var(--accent); }
.ep-unit { font-size: 11px; color: var(--muted-2); grid-column: 2; }
.ep-sep { height: 1px; background: var(--border); }
.ep-file { display: flex; align-items: center; gap: 8px; }
.ep-file code { font-size: 11.5px; color: var(--text-2); background: var(--panel-2);
  padding: 3px 6px; border-radius: 5px; max-width: 190px; overflow: hidden;
  text-overflow: ellipsis; white-space: nowrap; }
.ep-hint { margin: 0; font-size: 11px; line-height: 1.6; color: var(--muted-2); }
.ep-ops { display: flex; justify-content: flex-end; gap: 8px; }
```

### 3.3 定位

```js
function placePopover() {
  const btn = document.getElementById('btn-export');
  const pop = document.getElementById('export-pop');
  const r = btn.getBoundingClientRect();
  const w = pop.offsetWidth || 300;
  const h = pop.offsetHeight || 320;
  let left = Math.min(window.innerWidth - w - 12, Math.max(12, r.right - w));
  let top = r.bottom + 8;
  if (top + h > window.innerHeight - 12) top = Math.max(12, r.top - h - 8);
  pop.style.left = left + 'px';
  pop.style.top = top + 'px';
}
```

| 场景 | 行为 |
| --- | --- |
| 打开 | `hidden=false` → `placePopover()` → 焦点到第一个 `select` |
| 窗口 resize | 若打开则重新定位 |
| 点击外部 | `pointerdown` 在 `#export-pop` 与 `#btn-export` 之外 → 关闭 |
| Esc | 关闭并把焦点还给 `#btn-export` |
| 滚动 | body 无滚动；弹层内部允许滚动（`max-height:70vh; overflow:auto`） |
| 打开快照面板 / 收起左栏 | 不关闭（位置固定） |
| 导出开始 | 关闭弹层，`aria-expanded=false` |

### 3.4 参数联动

| 格式 | 背景 | 质量 | 说明 |
| --- | --- | --- | --- |
| PNG | 可选透明/白底 | 禁用（值保留但不参与） | `normalizeExportConfig` 对 PNG 不读 quality |
| JPEG | 强制白底 + 禁用 | 启用 | `export-config.js:18-19` 已强制白底 |
| WebP | 可选透明/白底 | 启用 | — |

- 切换格式时更新 `#sel-export-bg.disabled`、`#sel-export-quality.disabled`；
- 文件名预览 = `NS.exportConfig.normalizeExportConfig({...}).filename`；
- 分辨率变化同步 `handlers.onExportRes(+value)`（`ui.js:1969` 已有绑定，保留）。

### 3.5 持久化

```js
const KEY = 'badge.export.v1';
// 读：逐字段校验，非法回默认
{ format:'png', size:2048, background:'transparent', quality:0.92 }
// 写：任一控件 change 时
```

| 字段 | 校验 | 失败回退 |
| --- | --- | --- |
| format | `['png','jpeg','webp']` | `'png'` |
| size | `[1024,2048,4096]` | `2048` |
| background | `['transparent','white']` | `'transparent'`（JPEG 强制 white） |
| quality | `0.6..1` 数字 | `0.92` |

> 复用 `js/export-config.js` 的归一化逻辑，避免第二套默认值。

## 4. 关键流程

### 4.1 打开 → 导出

| 步骤 | 动作 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 点「导出图片」 | `togglePopover()`；`aria-expanded` 同步 | 弹层节点缺失 → 直接 `handlers.onExport()`（降级为旧行为） |
| 2 | 改参数 | change → 更新禁用态/文件名/持久化 | — |
| 3 | 点「导出」 | 关闭弹层 → `handlers.onExport()` | 读不到控件 → 用 `state.exportRes` + 默认值 |
| 4 | 导出中 | `setExporting(true)`：禁用 trigger 与 confirm，文案「导出中…」 | — |
| 5 | 完成 | `setExporting(false)`：恢复「导出图片」 | — |

### 4.2 键盘

| 键 | 行为 |
| --- | --- |
| Enter（弹层内） | 触发「导出」 |
| Esc | 关闭弹层，焦点回 trigger |
| Tab | 在弹层内循环（不强制 trap，但顺序合理） |

## 5. 文件级改动清单

| 文件 | 改动 | 关键点 | 风险 |
| --- | --- | --- | --- |
| `index.html:806-830` | 删除四个控件；`#btn-export` 改触发器；body 末尾加 `#export-pop` | 控件整体剪切，id 不变 | 中：漏删/重复 id |
| `css/style.css:38-62` | 顶栏排版覆盖 | `.topbar .btn` 作用域 | 低 |
| `css/style.css`（新增） | `.export-pop` 全套 | 约 60 行 | 低 |
| `js/ui.js:1969-1970` | `btn-export` 绑定改为 toggle；新增 `btn-export-confirm` → `onExport` | 保留 `sel-export-res` 绑定 | 中：重复触发 |
| `js/ui.js:1331-1334` | `setExporting` 恢复文案 + 禁用 confirm | — | 低 |
| `js/ui.js`（新增） | `initExportPopover()` / `placePopover()` / `syncExportUI()` / 持久化 | 约 90 行 | 中 |
| `js/export-config.js` | 不改（复用归一化） | — | — |
| `js/main.js:2162-2173` | 不改（仍按 id 读） | — | 无 |
| `test-export-config.cjs` | 追加 `badge.export.v1` 归一化用例（可选） | — | 低 |

## 6. 验收

| # | 验收项 | 方法 | 通过标准 |
| --- | --- | --- | --- |
| D1 | 顶栏无导出控件 | `#btn-export.parentElement.querySelector('#sel-export-format')` | `null` |
| D2 | 弹层四项 | 点「导出图片」 | 4 个控件均可操作 |
| D3 | 再次点击关闭 | 连点两次 | `hidden` 切换正确，`aria-expanded` 同步 |
| D4 | 外部点击/Esc | 分别触发 | 关闭且焦点回按钮 |
| D5 | JPEG 联动 | 选 JPEG | 背景=白底且 disabled；质量 enabled |
| D6 | PNG 联动 | 选 PNG | 质量 disabled；背景可选 |
| D7 | 文件名 | 切 1024/4096 | 预览分别为 `徽章-1024px.png` / `徽章-4096px.png` |
| D8 | 导出成功 | 点「导出」 | 下载文件与预览一致；进度条工作 |
| D9 | 文案 | 导出中/结束 | 「导出中…」→「导出图片」 |
| D10 | 对比度 | 计算顶栏按钮前景/背景 | ≥ 4.5:1 |
| D11 | 字号 | `getComputedStyle` | ≥ 13px |
| D12 | 1440 不换行 | 截图 + `scrollWidth <= clientWidth` | 成立 |
| D13 | 持久化 | 改参数后刷新 | 四项保持（±0） |
| D14 | 渲染不变 | 同参数导出 PNG | SHA-256 与改造前一致 |

## 7. 待确认（默认已定）

| # | 议题 | 默认决策 | 拍板人 |
| --- | --- | --- | --- |
| Q1 | 弹层是否含「取消」 | **含**，与「导出」并列 | 主控 |
| Q2 | 参数是否持久化 | **持久化**到 localStorage | 主控 |
| Q3 | 质量用 number 还是 slider | 保留 number（现状），P3 可换 slider | 视觉 |
| Q4 | 弹层宽度 | 300px | 视觉 |
| Q5 | 是否加导出预设 | 本版不做 | 主控 |

## 附：对接锚点

| 功能 | 位置 |
| --- | --- |
| 顶栏 DOM | `index.html:806-830` |
| 顶栏 CSS | `css/style.css:38-62` |
| 按钮 CSS | `css/style.css:392-403` |
| 导出读取 | `js/main.js:2162-2173` |
| 导出绑定 | `js/ui.js:1969-1970` |
| 导出中状态 | `js/ui.js:1331-1334` |
| 配置归一化 | `js/export-config.js:11-23` |
| 导出实现 | `js/exporter.js` |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-25 | 初稿 |
