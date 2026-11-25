# 02 · 参数调试浮窗（交互分册）

> 文档状态：v1.0（可评审）
> 定位：承接总册第 5.4 节；替换「左侧 sticky 抽屉 + 图层名壳 + 内层卡」的两层嵌套
> 范围：只定义结构/CSS/拖拽算法/状态机/验收；**本文件不改任何应用代码**
> 与总册关系：`paramsLayerId` 语义不变，面板内容仍由 `details[data-panel]` 节点迁移而来

## 0. 结论先行

1. 浮窗节点 **portal 到 `document.body`**，`position: fixed`，宽 340px，最大高 72vh。
2. **只有一层壳**：外框由 `.layer-params-drawer` 提供；内部 `details.sec` 的边框/阴影/背景全部归零，`summary` 就是窗口标题。
3. 默认出现在**右侧**（快照面板左边），位置存 `badge.paramFloat.v1`，拖动结束写回。
4. 拖拽入口：左上角握把 `⠿`，或按住任意 `summary` 行拖动超过 4px（未超阈值则仍是折叠/展开）。
5. 同一时刻只有一个浮窗；切换图层复用同一节点，位置不变。
6. Esc、`×`、再次点同层「参数」均可关闭；层被删除时自动关闭。

## 1. 现状基线

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 容器 | `#layer-params-drawer` 位于 `#pane-layers` 内 | `index.html:853-861` | 与左栏同生共死，无法移出 |
| 定位 | `position: sticky; bottom:0` | `css/style.css:171-176` | 只能贴左栏底部；max-height 46vh |
| 壳层 | `lpd-head`（图层类型 + 名称 + 「参数调试」+ ×）+ `lpd-body` + `details.sec` | `index.html:854-860` | 两层边框/阴影，用户明确要求去掉图层名壳 |
| 打开 | `showLayerParams()` 迁移节点、回填、`scrollIntoView` | `js/ui.js:1500-1518` | 浮窗化后 `scrollIntoView` 会滚动页面 |
| 关闭 | `closeLayerParams()` 仅 `hidden=true` | `js/ui.js:1520-1524` | 无位置/焦点管理 |
| 重复定义 | `ensureLayerParams` / `openLayerParams` / `closeLayerParams` 各两遍 | `js/main.js:654-687` 与 `690-710` | 后者覆盖前者，属合并残留 |
| 内容迁移 | 页面加载把 6 张卡搬进 `#param-stash` | `js/ui.js:1470-1486` | 机制正确，保留 |
| 内容宽度 | 抽屉 `margin:0 8px`，可用宽约 324px | `css/style.css:172` | 浮窗化后可放宽到 340px |

## 2. 目标结构

### 2.1 DOM

```html
<!-- body 末尾，与 #param-stash 同级 -->
<section class="layer-params-drawer" id="layer-params-drawer"
         hidden role="dialog" aria-modal="false" aria-label="图层参数调试">
  <span class="lpf-grip" id="lpf-grip" title="拖动移动面板" aria-label="拖动移动面板">⠿</span>
  <button class="lpd-close" id="lpd-close" type="button" aria-label="关闭参数调试">×</button>
  <div class="lpd-body" id="layer-param-slot"></div>
</section>
```

- 删除 `lpd-head`、`lpd-kind`、`lpd-name`、`lpd-sub` 四个节点。
- 保留 `#layer-param-slot` 与 `#lpd-close` id（`test-layer-entry.cjs`、`ui-smoke.mjs` 依赖）。
- 节点在 `initLayerParams()` 中 `document.body.appendChild(drawer)`；`#param-stash` 继续留在 body。

### 2.2 视觉

```
        ┌──────────────────────────────────────┐  ← 唯一 1px 外框 + 12px 圆角
        │ ⠿                                 ×  │  ← 24px 悬浮层，不占高度
        │ 图案层  位置 · 缩放 · 区域填色       ! │  ← details 自己的 summary（窗口标题）
        ├──────────────────────────────────────┤
        │ 构图 / 区域填色 / 材质 / 纹路 内容…    │  ← 可滚动
        │                                      │
        └──────────────────────────────────────┘
             340px 宽，max-height 72vh
```

| 规格 | 值 | 理由 |
| --- | --- | --- |
| 宽度 | 340px（`min(340px, calc(100vw - 32px))`） | 与左栏同宽，控件不换行 |
| 最大高 | `min(72vh, 720px)` | 不遮满画布 |
| 外框 | `1px solid var(--border-strong)`，`box-shadow: 0 12px 40px rgba(16,24,40,.18)` | 单层浮窗质感 |
| 内部卡 | `border:0; box-shadow:none; background:transparent; border-radius:0` | 消除第二层壳 |
| 卡间隔 | `.sec + .sec { border-top:1px solid var(--border) }` | 多卡（图案层 4 卡）仍有分隔 |
| summary | `position:sticky; top:0; z-index:1; background:var(--panel); padding-left:30px; padding-right:34px` | 滚动时标题常驻；左右留出握把/关闭位 |
| 握把 | 22×22，绝对定位 `top:8px; left:8px`，`cursor:grab`，默认 `opacity:.45`，hover 1 | 不占布局高度 |
| 关闭 | 22×22，绝对定位 `top:8px; right:8px` | 与握把对称 |
| z-index | 45 | 高于画布覆盖层(2/6)，低于 toast(60)/modal(70) |
| 动画 | 打开 120ms `opacity 0→1, translateY(4px)→0`；`prefers-reduced-motion` 关闭 | 轻量，不阻塞 |

### 2.3 CSS（替换 `css/style.css:170-190`）

```css
.layer-params-drawer {
  position: fixed;
  z-index: 45;
  width: min(340px, calc(100vw - 32px));
  max-height: min(72vh, 720px);
  display: flex; flex-direction: column;
  overflow: hidden;
  background: var(--panel);
  border: 1px solid var(--border-strong);
  border-radius: 12px;
  box-shadow: 0 12px 40px rgba(16, 24, 40, .18);
  animation: lpf-in .12s ease-out;
}
.layer-params-drawer[hidden] { display: none; }
@keyframes lpf-in { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) { .layer-params-drawer { animation: none; } }

.layer-params-drawer .lpd-body {
  padding: 0; margin: 0; overflow-y: auto; min-height: 0; flex: 1;
}
/* 单层壳：抹平内部卡的第二层边框 */
.layer-params-drawer .sec {
  border: 0; border-radius: 0; box-shadow: none;
  background: transparent; margin: 0;
  overflow: visible;            /* 让 summary 的 sticky 相对 .lpd-body 生效 */
}
.layer-params-drawer .sec + .sec { border-top: 1px solid var(--border); }
.layer-params-drawer .sec > summary {
  position: sticky; top: 0; z-index: 1;
  background: var(--panel);
  padding-left: 30px; padding-right: 34px;
  cursor: grab;
}
.layer-params-drawer .sec > summary:active { cursor: grabbing; }
.layer-params-drawer .sec > summary .help-btn { cursor: pointer; }

.lpf-grip {
  position: absolute; top: 8px; left: 8px; z-index: 2;
  width: 22px; height: 22px; display: flex; align-items: center; justify-content: center;
  border-radius: 6px; color: var(--muted); font-size: 14px; line-height: 1;
  cursor: grab; opacity: .45; user-select: none;
}
.lpf-grip:hover { opacity: 1; background: var(--panel-2); }
.lpd-close {
  position: absolute; top: 8px; right: 8px; z-index: 2;
  width: 22px; height: 22px; padding: 0;
  border: 0; border-radius: 6px; background: transparent;
  color: var(--muted); font-size: 15px; line-height: 1; cursor: pointer;
}
.lpd-close:hover { background: var(--panel-2); color: var(--text); }
```

> `summary` 的 `position:sticky` 依赖父级没有 `overflow:hidden`；因此滚动只放在 `.lpd-body` 上，容器承担 `overflow:hidden` 只用于圆角裁剪——sticky 在 `.lpd-body` 的滚动上下文内生效，满足要求。

> 细节：`.sec summary` 原有 `padding:11px 14px` 与左侧 `::before` 折叠箭头（`css/style.css:326-335`）。本方案把 `padding-left` 加到 30px，箭头随之后移到握把右侧，握把（left:8, 22px）与箭头不重叠；`padding-right:34px` 给关闭按钮让位。`.sec` 的 `overflow` 必须改回 `visible`，否则 `summary` 的 sticky 会以 `.sec` 为滚动容器而失效。

## 3. 状态机

```
                 open(id)                    open(otherId)
   ┌────────┐ ───────────────► ┌──────────────┐ ─────────────► ┌──────────────┐
   │ closed │                  │ open(layer A)│                │ open(layer B)│
   └────────┘ ◄─────────────── └──────────────┘ ◄───────────── └──────────────┘
        ▲   close()/Esc/×/同层再点                 close()
        └──────────────────────────────────────────────────────
```

| 事件 | 前置 | 动作 | 后置 |
| --- | --- | --- | --- |
| 点卡片「参数」 | 任意 | `onOpenLayerParams(id)`；若 `paramsLayerId===id` 则关闭 | 另一层内容替换，位置不变 |
| 点同层「参数」 | 浮窗打开 | 关闭 | `paramsLayerId=null`，卡片去 `.params-open` |
| Esc | 浮窗打开且焦点不在输入控件 | 关闭 | 焦点回到最近点过的图层卡（记录 `lastTriggerEl`） |
| 点 `×` | 浮窗打开 | 关闭 | 同上 |
| 图层被删除 | 被删层 = `paramsLayerId` | `main.js:614` 已调 `closeLayerParams()` | 浮窗隐藏 |
| 快照恢复 | 浮窗打开且层不存在 | 恢复流程末尾关闭 | 不显示空窗 |
| 窗口 resize | 浮窗打开 | 位置夹紧 | 不越界 |
| 侧栏折叠 | 浮窗打开 | 不关闭、不移动 | 仍可拖拽 |

## 4. 定位与拖拽

### 4.1 默认位置

```js
function defaultPosition() {
  const W = 340;
  const snap = document.getElementById('snapshot-panel');
  const snapW = snap && !snap.classList.contains('collapsed')
    ? Math.round(snap.getBoundingClientRect().width) : 0;
  const left = Math.max(8, window.innerWidth - W - 20 - snapW);
  return { x: left, y: 76 };
}
```

- `y = 76`（顶栏 56 + 20），避开顶栏；
- 快照面板关闭时贴右 20px；
- 打开时若宽度不足（`innerWidth < 700`），`left = 8`，浮窗压住画布但不越界。

### 4.2 夹紧

```js
function clampPos(x, y) {
  const rect = drawer.getBoundingClientRect();
  const w = rect.width || 340;
  const h = Math.min(rect.height || 320, window.innerHeight - 16);
  const minX = 8 + 56 - w;              // 至少留 56px 可抓
  const maxX = window.innerWidth - 56;  // 同上
  const minY = 8;
  const maxY = window.innerHeight - 56;
  return {
    x: Math.min(maxX, Math.max(minX, x)),
    y: Math.min(maxY, Math.max(minY, y)),
  };
}
```

理由：不允许把窗口完全拖出视口导致「抓不回来」；允许部分悬空，符合多窗口直觉。

### 4.3 拖拽算法

```js
// 入口：grip pointerdown，或 summary pointerdown（target 不是 .help-btn）
function onDragStart(e) {
  if (e.button !== 0) return;
  e.preventDefault();
  const rect = drawer.getBoundingClientRect();
  const start = { px: e.clientX, py: e.clientY, x: rect.left, y: rect.top };
  let moved = false;
  drawer.setPointerCapture(e.pointerId);

  const onMove = ev => {
    const dx = ev.clientX - start.px;
    const dy = ev.clientY - start.py;
    if (!moved && Math.hypot(dx, dy) < 4) return;
    moved = true;
    const p = clampPos(start.x + dx, start.y + dy);
    drawer.style.left = p.x + 'px';
    drawer.style.top = p.y + 'px';
  };
  const onUp = () => {
    drawer.removeEventListener('pointermove', onMove);
    drawer.removeEventListener('pointerup', onUp);
    if (moved) {
      savePositionDebounced();
      summaryClickGuard = true;             // 抑制随后那次 click 触发的折叠
      setTimeout(() => { summaryClickGuard = false; }, 0);
    }
  };
  drawer.addEventListener('pointermove', onMove);
  drawer.addEventListener('pointerup', onUp, { once: true });
}
```

| 细节 | 规则 |
| --- | --- |
| 阈值 | 4px（与画布 `CLICK_SLOP` 同值，`renderer.js:63`） |
| 指针捕获 | `setPointerCapture`，拖出窗口也不丢 |
| 文本选择 | `e.preventDefault()` + `.summary { user-select:none }` |
| 折叠抑制 | `summaryClickGuard`，在 `summary` 的 `click` 捕获阶段 `preventDefault/stopPropagation` |
| 关闭按钮 | `pointerdown` 时 `stopPropagation`，避免变成拖拽 |
| 帮助按钮 | 同上 |
| 触屏 | Pointer Events 已覆盖；`touch-action:none` 加在 grip 与 summary 上 |

### 4.4 位置持久化

| 项 | 规则 |
| --- | --- |
| 键 | `badge.paramFloat.v1` |
| 值 | `{ "x": 1080, "y": 76 }`（视口 CSS px） |
| 写入 | 拖动结束 300ms 防抖；关闭不写（关闭保留最后位置） |
| 读取 | `initParamFloat()`；解析失败或非有限数 → `defaultPosition()` |
| 越界 | 读取后立即 `clampPos`；窗口尺寸变化时再次夹紧 |
| 多显示器 | 只记视口坐标，不记屏幕坐标；跨屏后按当前视口夹紧 |

### 4.5 打开时的定位策略

```
有存档位置？ ── 是 ──► clamp(存档) ──► 应用
      │
      否
      ▼
defaultPosition() ──► 应用（不写存档，等用户拖动后再写）
```

切换图层（A→B）**不重算位置**，只替换内容；`left/top` 保持。

## 5. 文件级改动清单

| 文件 | 改动 | 关键点 | 风险 |
| --- | --- | --- | --- |
| `index.html:852-861` | 替换为 2.1 的 DOM；删除 `lpd-head` 等 | 保留 `#layer-param-slot`、`#lpd-close` | 低 |
| `css/style.css:170-190` | 替换为 2.3 | 内部 `.sec` 边框归零 | 中：影响所有迁入的卡 |
| `js/ui.js:1470-1486` | `initLayerParams` 末尾调 `initParamFloat()`；移除旧的 close 绑定 | 避免重复绑定 | 低 |
| `js/ui.js:1500-1518` | `showLayerParams` 去掉 `lpd-kind/name` 写入与 `scrollIntoView`；加 `placeFloat()` | 文本层名称仍由卡片显示 | 中 |
| `js/ui.js:1520-1524` | `closeLayerParams` 去 `.params-open`、记录焦点 | — | 低 |
| `js/ui.js`（新增） | `initParamFloat` / `placeFloat` / `clampPos` / `savePosition` | 约 90 行 | 中：指针事件 |
| `js/main.js:654-687` | 删除重复的 `ensureLayerParams/openLayerParams/closeLayerParams` 旧副本 | 保留 690-710 版本 | 高：见总册 R09 |
| `test-layer-entry.cjs:27-31` | 断言仍保留 id；新增「无 lpd-head」断言 | — | 低 |
| `scripts/ui-smoke.mjs:136-177` | 增加 `position:fixed`、单壳、拖拽、portal 断言 | — | 低 |

## 6. 验收

| # | 验收项 | 方法 | 通过标准 |
| --- | --- | --- | --- |
| B1 | 已 portal | `drawer.parentElement === document.body` | true |
| B2 | fixed | `getComputedStyle(drawer).position` | `'fixed'` |
| B3 | 单壳 | 第一个 `details.sec` 的 `borderTopWidth` / `boxShadow` | `'0px'` / `'none'` |
| B4 | 只有一个外框 | 浮窗 `borderTopWidth` | `'1px'` |
| B5 | 无图层名壳 | `#layer-params-drawer .lpd-head` | `null` |
| B6 | 右侧默认位 | 首次打开 `rect.left > innerWidth/2` | true（1440 宽） |
| B7 | 可拖拽 | 拖握把 (+120,+80) | `left/top` 各变化 ≈120/80（±2） |
| B8 | 位置保持 | 刷新后重开 | 与刷新前差 ≤ 2px |
| B9 | 不越界 | 拖到 (-9999,-9999) 与 (9999,9999) | 仍保留 ≥56px 可抓区域 |
| B10 | summary 拖动不折叠 | 按住 summary 拖 100px 松手 | `details.open` 不变 |
| B11 | summary 点击仍折叠 | 点 summary 不移动 | `details.open` 取反 |
| B12 | Esc/× 关闭 | 分别触发 | `hidden === true`，`.params-open` 移除 |
| B13 | 切层复用 | 开 A 再开 B | 同一 DOM 节点，位置不变，内容为 B |
| B14 | 删层关闭 | 删除当前层 | 浮窗隐藏，无异常 |
| B15 | 左栏滚动不影响 | 滚动 `#pane-layers` | 浮窗 `top` 不变 |
| B16 | 图案 4 卡单壳 | 打开图案参数 | 4 个 `details` 之间仅有 1px 分隔线 |

## 7. 待确认（默认已定）

| # | 议题 | 默认决策 | 拍板人 |
| --- | --- | --- | --- |
| Q1 | 是否保留图层名标题 | **不保留**；由 `details` 的 summary 充当标题 | 用户（已明确） |
| Q2 | 是否允许多浮窗 | **不允许**，单例复用 | 主控 |
| Q3 | 拖拽入口 | 握把 + summary 长按拖动 | 主控 |
| Q4 | 位置是否入快照 | **不入**，只存 localStorage | 主控 |
| Q5 | 是否加宽到 360px | 先 340px，与左栏一致 | 视觉 |

## 附：对接锚点

| 功能 | 位置 |
| --- | --- |
| 抽屉 DOM | `index.html:852-861` |
| 抽屉 CSS | `css/style.css:170-190` |
| 迁移/开关 | `js/ui.js:1445-1524` |
| Esc 关闭 | `js/ui.js:1478-1485` |
| 打开入口 | `js/main.js:655-670`（保留副本 690-710） |
| 关闭调用 | `js/main.js:614`、`2243` |
| 测试断言 | `test-layer-entry.cjs:27-31`、`scripts/ui-smoke.mjs:136-177` |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-25 | 初稿 |
