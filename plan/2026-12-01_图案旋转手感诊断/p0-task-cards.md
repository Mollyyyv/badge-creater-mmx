# P0 任务卡（可直接开工）

## P0-1 角度连续化

**目标**：任意方向连续旋转，跨 ±180 不折返，可转多圈。

**根因**：`pattern-overlay.js#onMove` 用 `r0 + (a1 - a0)`，跨 ±180 时 `a1-a0` 达 ±340，归一后折返（总册 2.2 探针）。

**改动文件**：`js/pattern-overlay.js`

**步骤**：
1. `pointerdown` 内新增闭包变量：
   ```js
   let accDeg = r0;
   let lastA = a0;
   ```
2. `onMove` 改为：
   ```js
   const onMove = ev => {
     if (pid != null && ev.pointerId != null && ev.pointerId !== pid) return;
     const pt = lastPointOf(ev);
     /* 中心点保护：距中心 < 4px 时角度抖动剧烈，跳过本帧 */
     if (Math.hypot(pt.x - cx, pt.y - cy) < 4) return;
     const a1 = angleOf(pt.x, pt.y);
     const d = normalizeDeg(a1 - lastA);   // 最小旋转差，跨 ±180 无跳变
     lastA = a1;
     accDeg += d;
     handlers.onSetPatternTransform(id,
       { rotation: normalizeDeg(accDeg) },
       { merge: true, light: true, raw: accDeg });
   };
   ```
3. 导出纯函数供测试：`NS.patternOverlay.stepAngle = (acc, lastA, a1) => { ... }` 返回 `{acc, lastA, d}`。

**验收**：A1–A7（01 册第 7 章）。

---

## P0-2 `uTime` 按需写入

**目标**：材质不需要时间动画时，不每帧重写 `uTime`。

**根因**：`renderer.js#tick` 的 `u.uTime !== t` 恒真；`uTime` 只影响全息幻彩，默认黄金 `hueShiftSpeed=0`。

**改动文件**：`js/renderer.js`

**步骤**：
1. 新增：
   ```js
   function timeNeedsUpdate() {
     const hs = (state && state.mat && state.mat.hueShiftSpeed) || 0;
     return hs > 0 || animClock > 0;
   }
   ```
   （`state` 通过 `stateProvider` 注入或在 `tick` 闭包内读取 main 的 state——按现有约定：renderer 不直接持有 state，改用 `lightProvider` 同款注入方式 `setTimeNeedsProvider(fn)`。）
2. `tick()` 循环外：
   ```js
   const needTime = timeNeedsUpdate();
   frameTargets().forEach(u => {
     if (needTime && u.uTime !== t) u.uTime = t;
     ...
   });
   ```
3. 若采用注入方式，在 `main.js` boot 处 `NS.renderer.setTimeNeedsProvider(() => (state.mat.hueShiftSpeed || 0) > 0 || animClock > 0);`

**验收**：S5、S6（总册 1.3）。

---

## P0-3 overlay 每帧写入收敛

**目标**：几何未变时不写 style。

**根因**：`pattern-overlay.js#sync` 每帧写 5 个 style，且每帧 `getElementById`。

**改动文件**：`js/pattern-overlay.js`

**步骤**：
1. 模块级 `let lastGeom = null;`
2. `sync()` 末尾：
   ```js
   const key = g.left + '|' + g.top + '|' + g.w + '|' + g.h + '|' + (wt.rotation || 0);
   if (key !== lastGeom) {
     lastGeom = key;
     box.style.left = g.left + 'px';
     box.style.top = g.top + 'px';
     box.style.width = g.w + 'px';
     box.style.height = g.h + 'px';
     box.style.transform = 'rotate(' + (wt.rotation || 0) + 'deg)';
   }
   ```
3. `ensureRoot()` 缓存 `lastHostRef`，仅在 `root.parentNode !== host` 时 `appendChild`。

**验收**：S6。

---

## 依赖与并行

```
P0-1 (角度) ───── 独立，决定性问题，先做
P0-2 (uTime) ──── 独立
P0-3 (overlay) ── 独立，可与 P0-2 并行
```

## P0 退出标准

- [ ] `pattern-overlay.js` 中不再出现 `r0 + (...) * 180 / Math.PI` 式的直接差值归一。
- [ ] 存在 `accDeg` 累计变量。
- [ ] `renderer.js` 中 `uTime` 写入受条件保护。
- [ ] `test-pattern-rotation.cjs` 扩展 A1–A7 全绿。
- [ ] 60 个既有测试文件全绿。

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-01 | 初稿 |
