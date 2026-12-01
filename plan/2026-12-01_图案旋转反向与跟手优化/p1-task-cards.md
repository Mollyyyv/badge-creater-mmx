# P1 任务卡（可直接开工）

## P1-1 柄脱离框旋转

**目标**：柄恒定在框中心正上方，不随图案旋转。

**根因**：柄是 `.pattern-sel-box` 的子元素，随 `box.style.transform = rotate(θ)` 一起转（总册 2.1）。

**改动文件**：`js/pattern-overlay.js`、`css/style.css`

**步骤**：
1. 文件顶部加常量：
   ```js
   const GRIP_ARM = 96;    // 柄到框中心距离（与图案尺寸无关）
   const GRIP_SIZE = 20;   // 柄直径
   ```
2. `ensureRoot()` 中把柄/连接线/读数改为挂到 **host**：
   ```js
   // 改前：root.appendChild(rotGrip) 等
   // 改后：
   host.appendChild(rotLine);
   host.appendChild(rotGrip);
   host.appendChild(rotReadout);
   host.appendChild(root);          // box 最后加，保证柄在其上
   ```
3. `sync()` 中按公式定位：
   ```js
   const gx = g.cx;
   const gy = g.cy - GRIP_ARM;
   rotGrip.style.left = (gx - GRIP_SIZE / 2) + 'px';
   rotGrip.style.top  = (gy - GRIP_SIZE / 2) + 'px';
   // 连接线：框顶（g.cy - g.h/2）到柄
   const lineH = (gy) - (g.cy - g.h / 2);
   if (rotLine) {
     if (lineH > 2) {
       rotLine.style.display = 'block';
       rotLine.style.left = g.cx + 'px';
       rotLine.style.top = (g.cy - g.h / 2) + 'px';
       rotLine.style.height = lineH + 'px';
     } else {
       rotLine.style.display = 'none';
     }
   }
   ```
4. CSS 修改 `.pattern-rot-hit`：删除 `top`/`left` 的 calc 定位，改为
   ```css
   .pattern-rot-hit { position: absolute; width: 20px; height: 20px; ... }
   ```
   `.pattern-rot-line` 同理去掉 `top:-22px; height:22px`，改由 JS 设置。

**验收**：B1、B5、S1、S2。

---

## P1-2 臂长固定

**目标**：灵敏度与图案尺寸解耦。

**根因**：臂长 = `框边长/2 + 34`，随尺寸从 64px 变到 434px（总册 2.2）。

**改动文件**：`js/pattern-overlay.js`

**步骤**：P1-1 中已用 `GRIP_ARM` 常量定位，本条无额外代码；补一条导出供测试：
```js
NS.patternOverlay.gripArm = () => GRIP_ARM;
NS.patternOverlay.gripPos = (cx, cy) => ({ x: cx, y: cy - GRIP_ARM });
```

**验收**：B2、B3、B4、S3。

---

## P1-3 旋转中心实时化

**目标**：消除一帧滞后。

**根因**：`cx/cy` 由 `sync()` 更新，`onMove` 读旧值（`pattern-overlay.js` 模块变量）。

**改动文件**：`js/pattern-overlay.js`

**步骤**：`onMove` 内改为实时计算：
```js
const onMove = ev => {
  if (pid != null && ev.pointerId != null && ev.pointerId !== pid) return;
  const pt = lastPointOf(ev);
  /* 实时取中心：不读模块级 cx/cy（那是上次 sync 的结果，滞后一帧） */
  const m2 = NS.renderer && NS.renderer.getViewMetrics ? NS.renderer.getViewMetrics() : null;
  const stx = getState && getState();
  const apx = activePattern(stx);
  if (!m2 || !apx) return;
  const r2 = apx.sdf && apx.sdf.res
    ? Math.min(0.5, Math.max(0.05, apx.sdf.badgeRadiusPx / apx.sdf.res)) : 0.5;
  const wtx = (typeof worldTransform === 'function') ? worldTransform(apx) : apx.transform;
  const g2 = patternBoxGeometry(wtx, r2, m2);
  if (!g2) return;
  if (Math.hypot(pt.x - g2.cx, pt.y - g2.cy) < 4) return;   // 中心点保护
  const a1 = Math.atan2(pt.x - g2.cx, -(pt.y - g2.cy)) * 180 / Math.PI;
  const d = normalizeDeg(a1 - lastA);
  lastA = a1;
  accDeg += d;
  ...
};
```

**验收**：B6、S5。

---

## 依赖与并行

```
P1-1 (柄脱离) ──► P1-2 (臂长固定，同一处代码)
P1-3 (中心实时) ── 独立
```

## P1 退出标准

- [ ] 柄的父节点是 `#sel-overlay`（不是 `.pattern-sel-box`）。
- [ ] 存在 `GRIP_ARM` 常量，且柄定位只依赖 `cx/cy`，不依赖 `rotation`。
- [ ] `onMove` 内不再引用模块级 `cx/cy` 计算角度。
- [ ] `test-pattern-rotation.cjs` 扩展 B1–B7 全绿。
- [ ] 60 个既有测试文件全绿。

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-01 | 初稿 |
