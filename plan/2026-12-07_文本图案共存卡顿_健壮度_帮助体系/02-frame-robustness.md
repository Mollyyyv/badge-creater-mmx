# 02 · 分册：帧与渲染健壮度

> 展开 `00-master.md` §4.1 / §5「P1-3 / P1-5」与 G4。**只做设计**，代码片段均为契约或伪代码。
> 版本：v1.0 · 2026-12-07

---

## 0. 目标

任何异常都不得让系统**白屏 / 静默 / 卡死**。本分册把「生命周期」四件事写成可测契约：

1. **帧**：一次 flush 里任一阶段抛错，其余阶段照常；
2. **上下文**：WebGL 丢失/恢复有明确状态机与提示；
3. **资源**：纹理、Filter、尺寸缓冲不泄漏、不重复上传；
4. **异步**：字体迟到、图片解码失败、导出中取消都有降级路径。

---

## 1. 阶段隔离（`frame-scheduler.js`）

### 1.1 契约

```js
const STAGE_ORDER = [UNIFORM, OVERLAY, PANEL, THUMB, REBAKE];

function flush(ts) {
  rafId = 0;
  const bits = dirty; dirty = 0;
  if (!bits) { sample({ idle: true }); return; }
  const acc = { uniform: 0, overlay: 0, panel: 0, thumb: 0, rebake: 0 };
  for (const s of STAGE_ORDER) {
    if (!(bits & s)) continue;
    const t0 = now();
    try { runStage(s); }
    catch (e) { reportStageError(s, e); }      // 不抛出，不中断循环
    acc[name(s)] += now() - t0;
    if (overBudget(acc) && (s === THUMB || s === REBAKE)) { dirty |= s; break; }
  }
  sample(acc);
}
```

### 1.2 约束表

| 约束 | 值 | 校验失败处理 |
|---|---|---|
| 单阶段异常 | 捕获、记录、继续 | `stageErrors[stage]++`；连续 5 次同阶段失败 → 该阶段降级为「仅记录不执行」并 toast 一次 |
| 帧预算 | `FRAME_BUDGET_MS = 12` | 超预算时 THUMB/REBAKE 顺延；连续 3 帧超预算 → `REBAKE_MIN_GAP_MS` 从 33 → 66，HUD 标黄 |
| 看门狗 | `busy` 超过 2000ms 未 `endBusy` | 强制 `endBusy()` + `console.warn('[scheduler] busy 看门狗触发')` |
| 页面隐藏 | `document.hidden === true` | 暂停 THUMB/REBAKE（`dirty` 保留），恢复可见时立即 flush 一次 |
| rAF 缺失 | `typeof requestAnimationFrame !== 'function'` | `flushNow(dirty)` 同步执行（老环境兜底） |
| `flushNow` 重入 | 执行中再次调用 | 加锁，二次调用直接返回（避免指针回调里递归） |

### 1.3 错误上报格式

```js
function reportStageError(stage, err) {
  const msg = `[scheduler] 阶段 ${name(stage)} 失败：${err && err.message}`;
  console.error(msg, err);
  if (NS.ui && NS.ui.appendLog) NS.ui.appendLog(msg);   // 进「渲染自检日志」框
}
```

**验收**：`test-frame-scheduler.cjs` 注入会抛错的 stage 桩，断言后续 stage 仍被调用、`stats().stageErrors` 计数正确。

---

## 2. WebGL 上下文状态机

### 2.1 现状

- `js/renderer.js` 有 `contextLost` 标志与 `diagnose().caps.contextLost`；`js/main.js:3726-3731` 在自检失败时区分"上下文丢失"与"着色器编译失败"。
- **缺**：没有 `webglcontextlost` / `webglcontextrestored` 事件监听（全仓 `grep webglcontextlost` 无命中）。

### 2.2 目标状态机

```
        ┌──────────┐  webglcontextlost(preventDefault)  ┌──────────────┐
        │  LIVE    │ ─────────────────────────────────► │   LOST       │
        └────┬─────┘                                    └──────┬───────┘
             │ webglcontextrestored                            │ 3s 内未恢复
             │                                                 ▼
             │                                          ┌──────────────┐
             └──────────────────────────────────────────│ NEED_RELOAD  │（提示刷新）
```

| 状态 | 行为 |
|---|---|
| `LIVE` | 正常 |
| `LOST` | 停止 ticker（`app.ticker.stop()`）、调度器进入 `suspended`、状态栏「渲染暂停：WebGL 上下文丢失，等待恢复…」 |
| `RESTORED` | 重建：全部 `Texture.fromBuffer` 重传（SDF/底座/区域/填色/文本 atlas）、`new PIXI.Filter` 重建、调度器恢复、`fit()` 一次、状态栏「渲染已恢复」 |
| `NEED_RELOAD` | 3s 未恢复 → toast「请刷新页面」+ 禁用导出按钮 |

### 2.3 事件绑定（契约）

```js
const canvas = app.view;   // HTMLCanvasElement
canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); onLost(); }, false);
canvas.addEventListener('webglcontextrestored', () => onRestored(), false);
```

> 注意：`preventDefault()` 是「允许恢复」的前提，漏了它浏览器永远不会发 `restored`。

### 2.4 重建清单（必须逐项，漏一项就"恢复后空白"）

| # | 资源 | 重建函数（已存在/新增） |
|---|---|---|
| 1 | 图案 SDF 纹理（每 slot） | `uploadPatternTextures(item, i)`（`main.js:3645`） |
| 2 | 底座 SDF + inner 纹理 | `renderer.setBaseSdf(state.baseSdf)` |
| 3 | 区域 id / 颜色 / 填色纹理 | `applyRegionTextures()`（`main.js:3211`） |
| 4 | 材质 LUT（图案 / 文本） | `applyRegionTextures()` + `renderer.setTextRegionLut` |
| 5 | 文本 atlas + matId | `state.textAtlas = null; rebuildAtlas()` |
| 6 | 预览框纹理 | `renderer.clearPreview()` |
| 7 | Filter 实例 | 新增 `renderer.rebuildFilters()`（Pixi 7 上下文恢复后 Filter 内部 program 会失效） |

**验收**：`test-ctx-restore.cjs`（DOM/GL 桩）断言 7 个重建函数都被调用恰一次；真实浏览器手测：DevTools → `WEBGL_lose_context` 扩展触发（演示脚本可加）。

---

## 3. 纹理与内存

### 3.1 现状观测

| 位置 | 现象 | 风险 |
|---|---|---|
| `js/renderer.js:972` `if (baseTexture) baseTexture.destroy(true)` | 底座纹理每次重建都销毁重建（正确） | — |
| `js/renderer.js:1003-1009` `setTextRegionLut` 新建 `PIXI.Texture.fromBuffer` 但**不销毁旧的** | 每次调用泄漏一张 256×2（小） | 低 |
| `js/main.js:3211` `applyRegionTextures()` 高频调用（材质切换、文字材质切换） | 每次都可能重传区域纹理 | 需做"签名不变不上传" |
| `js/text-bake.js:604` `compositeAtlas` 每次可能 `new Uint8ClampedArray(need)` | 1024² 时 4MB × 2–3 张 | 现状已用 `opts.buffer` 复用（`state.atlasBuf`），但 `colorOut/matOut` 未复用 |

### 3.2 契约：所有 `Texture.fromBuffer` 必须走统一工厂

```js
// js/renderer.js（新增）
function uploadBuffer(key, pixels, w, h, opts) {
  const prev = texPool.get(key);
  if (prev && prev.w === w && prev.h === h && prev.ref === pixels) return prev.tex; // 同源复用
  if (prev) { prev.tex.destroy(true); texPool.delete(key); }
  const tex = PIXI.Texture.fromBuffer(pixels, w, h, opts);
  texPool.set(key, { tex, w, h, ref: pixels });
  return tex;
}
function disposeUnused(activeKeys) { for (const [k, v] of texPool) if (!activeKeys.has(k)) { v.tex.destroy(true); texPool.delete(k); } }
```

| 约束 | 判定 |
|---|---|
| 纹理总数上限 | 图案 slot × 5 + 底板 2 + 文本 4 + LUT 2 + 预览 2 = `5N + 10`；超出 → HUD 告警 |
| 每次 `applyRegionTextures` 上传数 | 签名不变时 **0** |
| 缩略图 canvas 复用 | `tintCache` 上限 64 已有；补 `canvas` 尺寸复用池（按 size 分桶） |

### 3.3 atlas 缓冲复用

```js
// 目标：三个数组都从 state.atlasBufs 复用
state.atlasBufs = state.atlasBufs || { main: null, color: null, mat: null };
opts.buffers = state.atlasBufs;   // compositeAtlas 内部按需复用并回写
```

**验收**：`test-atlas-buffer-reuse.cjs`：连续 10 次 `rebuildAtlas`，断言 `ArrayBuffer` 地址（`pixels.buffer`）稳定不变。

---

## 4. 异步与降级

| 场景 | 现状 | 目标降级 | 测试 |
|---|---|---|---|
| 内置字体加载迟到 | `js/main.js:2225-2240` 有 `.then` 重烘 | 保留；补：字体 `ensure` 失败 toast 文案区分「文件 404」与「CORS/file:// 被拦」 | `test-fonts.cjs` 追加 |
| 字体加载中用户继续打字 | 用回退字体烘焙，加载完再重烘（可能"跳一下"） | 目标：加载中在状态栏显示「字体加载中，暂用回退字体」 | 手测 |
| 位图矢量化失败 | `js/ui.js` 拖入 PNG 路径 | 失败 toast 保留原图案不变（不能清空画布） | `test-vectorize-image-http.cjs` |
| 导出中用户改参数 | `exportJob` 已抓快照（正确设计） | 保留；补：导出期间禁用导出按钮 300ms 防连点 | `test-export-config.cjs` |
| 导出的离屏 Renderer 创建失败 | `js/exporter.js` 内 try | 补：失败时回落到「画布截图」导出并提示质量降低 | 新增断言 |
| AI 请求超时 | `js/ai.js` | 补：30s 超时 + 取消按钮始终可用 | `test-ai-api.cjs` 追加 |
| `localStorage` 写满（快照） | `js/main.js:524-526` 静默忽略 | 补：toast「快照空间已满，请删除旧快照」+ 返回 false 供 UI 提示 | `test-history.cjs` 追加 |

---

## 5. 空 catch 治理

**事实**：全仓 **65 处**「空 catch / 仅注释的 catch」：`ui.js 19`、`ai.js 12`、`renderer.js 8`、`main.js 7`，其余分散在 11 个文件。

### 5.1 分类与处置

| 类别 | 例 | 处置 |
|---|---|---|
| ✅ 可接受（有注释说明为何忽略） | `/* 浮窗失败不能影响渲染 */`（`renderer.js:490`） | 保留，但要**带原因注释**（现状多数已有） |
| ⚠️ 需加计数 | `renderer.js:856` `extractToCanvas` 失败 → `null` | 加 `stats.extractFail++` 并 console.warn 限频（1/秒） |
| ❌ 需修 | 吞掉后状态不一致（如 `applyRegionTextures` 失败但 UI 已显示成功） | 改为返回 `{ok:false}` 由调用方 toast |

### 5.2 契约

```js
// js/diag.js（新，约 60 行）
NS.diag = {
  skip(tag, err),          // 计数 + 限频 warn（tag 为 'thumb|extract|bake|tex|lut|font'）
  fail(tag, err, userMsg), // 计数 + warn + toast（用户可见）
  counts(),                // { tag: n }
  reset(),
};
```

**验收**：`test-code-health.cjs`：
- 断言「空 catch 总数 ≤ 基线 65」，且**新增**代码不得增加；
- 断言所有 `catch` 块内至少有一个 token（注释或语句）；
- 断言 `diag` 被至少 4 处调用（抽检）。

---

## 6. 启动与模块自检

**现状已很强**：`js/main.js:4726-4783`（`moduleSpec/checkModules/describeModuleProblem/fatal`）+ `js/main.js:4784-4930`（`boot` 分类错误）+ `index.html:1636-1659`（`__bootScriptError`）。

**本方案只补两点**：

1. `checkModules` 的模块清单目前手写在 `moduleSpec()`（`main.js:4726`）——新增 `frame-scheduler.js`、`help-content.js`、`perf-hud.js`、`diag.js` 时必须同步加入，否则"文件存在但未注册"不会被发现。→ 改为**从 `index.html` 的 `<script src>` 列表派生 + 白名单排除**（`vendor/` 不校验），并加断言 `test-boot-diagnostics.cjs`：`index.html` 中每个 `js/*.js` 都必须在 `moduleSpec` 里出现（或声明 `optional:true`）。
2. `fatal()` 输出加一行「最近 5 个阶段错误」（来自 `diag`），便于用户贴图排查。

---

## 7. 验收清单（本分册）

| # | 断言 | 测试 |
|---|---|---|
| 1 | 阶段隔离：一个阶段抛错不影响后续 | `test-frame-scheduler.cjs` |
| 2 | busy 看门狗 2s 强制释放 | 同上（假时钟） |
| 3 | 页面隐藏暂停、恢复补算 | 同上 |
| 4 | 上下文丢失 → 恢复的 7 项重建清单全调用 | `test-ctx-restore.cjs` |
| 5 | 纹理池：同源不上传、无引用即销毁 | `test-tex-pool.cjs` |
| 6 | atlas 缓冲 10 次复用地址稳定 | `test-atlas-buffer-reuse.cjs` |
| 7 | 快照写满有提示 | `test-history.cjs` 追加 |
| 8 | 空 catch 不增、新增均有 token | `test-code-health.cjs` |
| 9 | `moduleSpec` 与 `index.html` 一致 | `test-boot-diagnostics.cjs` 追加 |

## 8. 变更记录

| 版本 | 日期 | 变更 |
|---|---|---|
| v1.0 | 2026-12-07 | 首版：阶段隔离、上下文状态机、纹理池、异步降级、空 catch 治理、启动自检 |
