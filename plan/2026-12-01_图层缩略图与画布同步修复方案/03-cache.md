# 分册 03 · 缓存、失效与渲染调度（`js/layer-stack.js` + `js/main.js`）

- 版本：v1.0 / 2026-12-01
- Owner：架构
- 上游：总册 §3.4 / §3.5 / §4.4 / §5.3
- 下游：04 分册（测试）
- 本分册只做设计；代码块为**契约**

---

## 1. 现状缺陷清单（逐条对应代码）

| # | 位置 | 缺陷 | 用户可见后果 |
| --- | --- | --- | --- |
| F1 | `layer-stack.js:53-58` | 签名不匹配但距今 < 300ms → **返回旧 url**，并预约 320ms 后重绘 | 拖拽/滑块后缩略图仍显示旧内容；若预约的重绘被同一路径再次触发节流，旧图会持续到下一次 `updateLayerBar` |
| F2 | `layer-stack.js:36-46` | `sigOf` 只含 `[id, visible, opacity, boxes 的 12 个字段]`，**不含** `boxVersion`、`font.weight`、`stroke/outline/shadow`、`boxBaked.version`、`mat.key` | 改描边、改字体粗细、烘焙完成、切全局材质 → 缩略图不变 |
| F3 | `layer-stack.js:502-505` | `invalidate()` **全工程 0 调用**（`grep -r "invalidate(" js/` 只命中定义） | 任何由 `boxBaked` 变化引起的内容变化永不刷新 |
| F4 | `main.js:537-567` | `sync()` 已通知 `selectionOverlay` 与 `patternOverlay`，**唯独没有通知 `layerStack`** | 画布刷新了，图层栈不知道 |
| F5 | `layer-stack.js:496-500` | `render()` 只由 `updateLayerBar`（`ui.js:1114-1126`）与 `setTab`（`ui.js:2007-2011`）驱动 | 大量不对 `updateLayerBar` 的写路径（如 `refreshBox` → `sync`）不重绘图层栈 |
| F6 | `layer-stack.js:13` | `thumbCache` 无上限 | 长会话（反复新建/删除文本层）data URL 常驻内存 |

---

## 2. 目标架构

```
main.sync()                              ← 唯一的高频状态汇点（main.js:537）
   ├─ syncPatterns() / shader.syncUniforms(...)
   ├─ renderer.setLayerVisibility(pv, bv)
   ├─ selectionOverlay.sync()
   ├─ patternOverlay.sync()
   └─ layerStack.syncFromState(state)    ← 【新增 F4】
          │
          ├─ stSig = fnv1a(所有卡片 sig 拼接)
          ├─ if stSig === lastStSig → return（零成本）
          ├─ 失效：thumbCache 中 id 不在当前卡片集合的条目全部删除
          └─ render()                    ← 标脏 + rAF 合并
                 └─ renderNow()
                       └─ 每张卡 thumbOf(item) → 命中缓存 / frameDataUrl
```

---

## 3. 状态指纹与卡片签名

### 3.1 卡片集合（`cardIds(st)`）

```js
cardIds(st) =
  ['group',
   ...st.textLayers.map(l => l.id),
   'pattern',
   ...(st.layerMode === 'pattern' && st.patternItems.length ? st.patternItems.map(p => p.id) : []),
   'base']
```

顺序必须与 `renderNow` 的 `items` 构造一致（`layer-stack.js:467-480`）。这个函数是 F6 的失效依据：**不在集合里的 id 必须立即从缓存删除**（解决「已删除的层还显示旧图」）。

### 3.2 卡片签名 `thumbSig(item, st, layer)`（总册 §3.5 的实现契约）

**实现要求**

1. **单一序列化实现**：`sigOfParts(parts)` → `JSON.stringify(parts.map(v => typeof v === 'number' ? round6(v) : v))`；`round6(v) = Math.round(v * 1e6) / 1e6`。
2. **字段顺序固定**：按总册 §3.5 表内书写顺序；不得因"顺手整理"而调换（会引发一次全量重建，虽然正确但浪费）。
3. **可选字段用 `?? 缺省` 显式归一**，禁止 `undefined` 直接进 JSON（`JSON.stringify` 会丢弃 `undefined` 的键，导致"字段存在但值为 undefined"与"字段不存在"产出同一签名——这是**静默漏签**）。
4. **代价上限**：最坏情况（3 层 × 5 框）一次 `thumbSig` 全量计算 ≤ 40μs；`renderNow` 每帧 ≤ 10 张卡，合计 ≤ 0.4ms，可接受。

### 3.3 全局指纹 `stSig`

```
stSig = fnv1a(cardIds.map(id => id + ':' + thumbSig(id)).join('|'))
```

- 与 `main.svgSig`（`main.js:2395-2403`）**同一算法**，另起一个局部函数即可，不强行共享（避免跨文件耦合）。
- `stSig` 相同就**完全跳过**后续动作（包括 DOM 重建）。这是本方案唯一的性能护栏。

---

## 4. `syncFromState(st)` 规格

```
syncFromState(st):
  if !st || !$('layer-list'): return
  if layer-list 不可见（sidePane hidden 或 sideTabs collapsed）:
      needsRecompute = true        // 展开时才重算，避免不可见时白白生成
      return
  stSig = compute(st)
  if stSig === lastStSig: return
  lastStSig = stSig
  pruneCache(cardIds(st))          // F6 + 「已删除层」失效
  render()

// 展开/切 tab 时（ui.js:2007-2011 setTab 与 ui.js:2012-2015 setCollapsed）：
//   lastStSig = '' → 强制重算一次
```

**「不可见侧栏」判定**：`#pane-layers.hidden` 为 true，或 `#panel.classList.contains('collapsed')`。二者都存在于 `ui.js:1992-2003` 的 `apply()`。

> **【决策】** 隐藏时只标记不计算：`lastStSig` 不更新，展开后第一次 `syncFromState` 会因指纹差异必然重算。

---

## 5. `thumbOf(item, st, layer)` 重写规格

```
thumbOf(item, st, layer):
  id = item.id
  sig = thumbSig(item, st, layer)
  hit = thumbCache.get(id)
  if hit && hit.sig === sig: hit.at = Date.now(); return hit.url        // F1：仅内容相同才算命中

  url = null
  try:
      url = NS.layerThumb.frameDataUrl(item, st, layer, { size: item.kind === 'pattern-item' ? 96 : 128 })
  catch (e):
      console.warn('[图层缩略图] 生成失败：', e)
      url = null

  if url:
      thumbCache.set(id, { sig, url, at: Date.now() })
      pruneCache(cardIds(st))                                          // F6
  else:
      thumbCache.delete(id)                                            // 失败不留旧图
  return url
```

**必须删除的分支**：`layer-stack.js:53-58` 的 300ms 陈旧回报与 `setTimeout` 重绘（F1）。同时删除 `renderNow` 中对 `hit.timer` 的任何引用。

**`<img>` 的 DOM 写入规范化**（`makeCard` / `makePatternItemCard`）：

```
if (url) {
   img.src = url                          // 内容相同 → 浏览器不重新解码
} else {
   card.replaceChild(placeholderEl(kind), img)   // 占位：div.layer-thumb.placeholder
}
```

**占位元素结构**（总册 §4.3）：

```html
<div class="layer-thumb placeholder" data-kind="text" aria-hidden="true"><i></i></div>
```

CSS（`style.css` 追加）：

```css
.layer-thumb.placeholder { display:flex; align-items:center; justify-content:center; }
.layer-thumb.placeholder i { font-style:normal; font-size:14px; color:var(--muted); }
.layer-thumb[data-kind="text"] i::before { content:'Aa'; }
.layer-thumb[data-kind="pattern"] i::before { content:'◈'; }
.layer-thumb[data-kind="base"] i::before { content:'◉'; }
.layer-thumb[data-kind="group"] i::before { content:'⊕'; }
.layer-thumb[data-kind="pattern-item"] i::before { content:'◈'; }
```

---

## 6. `render()` / `renderNow()` 调整

| 函数 | 旧行为 | 新行为 |
| --- | --- | --- |
| `render()` | rAF 合并一次 `renderNow` | 同（rAF 合并**保持不变**），但**不再**被当作唯一入口；`syncFromState` 也走它 |
| `renderNow()` | `list.innerHTML=''` 全量重建 DOM | 同（全量重建，卡数 ≤ 11，成本 < 2ms）；但 `thumbOf` 不再有陈旧分支，单卡最多一次 `frameDataUrl` |
| `renderNow()` 结束 | `list.scrollTop = scroll` | 同 |
| `renderNow()` 中每个 `thumbOf` 调用点 | 3 处（`makeCard` group / `makeCard` 其它 / `makePatternItemCard`） | 收敛为 1 个辅助函数 `appendThumb(card, item, st, layer)`，消除三处漂移 |

**`appendThumb` 契约**：

```
appendThumb(card, item, st, layer):
  url = thumbOf(item, st, layer)
  if url:
     el = <img class="layer-thumb" alt="">
     el.src = url
  else:
     el = <div class="layer-thumb placeholder" data-kind=item.kind><i></i></div>
  card.insertBefore(el, card.firstChild)
```

---

## 7. `invalidate` 的去留

| 函数 | 处理 |
| --- | --- |
| `invalidate(id)` | **保留**，改为薄封装：`invalidateThumb(id); render();`，并在 JSDoc 注明「新代码请用 `syncFromState`；本函数仅供调试与强制刷新」 |
| `invalidateThumb(id)` | 内部：`if (id) thumbCache.delete(id) else thumbCache.clear(); lastStSig = ''` |
| `NS.layerStack` 导出 | `{ init, render, renderNow, invalidate, syncFromState }`（新增 `syncFromState`） |

---

## 8. `main.js` 改动清单

| 位置 | 改动 |
| --- | --- |
| `main.js:560-562`（`sync()` 内） | 追加 `if (NS.layerStack && NS.layerStack.syncFromState) NS.layerStack.syncFromState(state);` |
| `main.js:3928-3939`（`NS.debug`） | 追加 `get renderState()`（返回 `RenderState`，总册 §3.2） |
| `main.js:3883-3896`（`rendererReady` 后） | 追加 `NS.layerFrameCtx = { extentOf: NS.renderer.extentOf, worldTransform: patternWorldTransform };` |
| `main.js` handlers | 追加 `onSyncBoxBake(layerId, boxId)`（总册 §5.2 ②-5）：`refreshBox` 后返回 `state.boxBaked[key]`，**不写历史**、不 toast |
| `main.js:2189-2218` | `layerExtent` / `patternStackExtent` / `textExtentRect` 改为委托 `layerExtentFrom` 等（总册 §5.1 ①-2） |

**`onSyncBoxBake` 的防重入**：`layer-thumb` 在 `rAF` 中调用它 → 它会 `refreshBox`（可能触发 `bakeBox`，30–80ms）→ 但**不调 `sync()`**（避免同步 `sync` 递归触发 `syncFromState` → `render` → `frameDataUrl` 的循环）。因此：

```
onSyncBoxBake(layerId, boxId):
  l = findTextLayer(layerId); b = find in l.boxes; if !l || !b: return null
  if boxBakeBusy: return null              // 模块级布尔，防重入
  boxBakeBusy = true
  try:
     refreshBox(l, b, true)
     return state.boxBaked[boxKey(l.id, b.id)] || null
  finally:
     boxBakeBusy = false
```

> **【决策】** `onSyncBoxBake` 不写 `state.textAtlas` 失效（`refreshBox` 内部已 `state.textAtlas = null`），也不调 `syncTextPass`——下一次正常 `sync()` 会重建 atlas。

---

## 9. 调度时序（关键）——为什么不会无限循环

```
用户拖拽
  → onBoxGestureUpdate → refreshBox + syncTextPass + sync()
       → syncFromState: 指纹变了 → render() → rAF(renderNow)
  → [rAF] renderNow → thumbOf → frameDataUrl
       → 文本层 B4：对「未 settled 的非激活层」调 onSyncBoxBake
             → refreshBox（写 boxBaked，不调 sync）
       → 生成 URL → 返回
  ← renderNow 结束（本帧不再触发 syncFromState）
```

**循环风险点**：若 `onSyncBoxBake` 内部调了 `sync()`，则 `syncFromState` 会在同一帧内再次标脏 → 下一帧 `renderNow` → 若烘焙仍未 settled（例如 `boxSettled` 恒 false）→ **无限循环**。因此规则：

1. `onSyncBoxBake` **禁止**调 `sync()`；
2. `boxSettled` 必须保证「重烘一次后必然 settled」——由 R3 的兜底保证：若重烘后 `boxSettled` 仍为 false，`layer-thumb` 内**本次不再重试**（每张卡每帧最多重烘 1 次，用 `triedThisFrame = Set<key>` 约束）。

---

## 10. 验收口径（与总册 S-5 一致）

| 编号 | 场景 | 判据 |
| --- | --- | --- |
| I-1 | 拖文本框 20 次（每次位移 ≥ 30px），每次松手后等 50ms | 缩略图与画布像素差 ≤ 1.0%，20/20 |
| I-2 | Ctrl+Z 20 次 | 同上 |
| I-3 | 拖动「整体缩放」滑块 20 次 | 同上 |
| I-4 | 隐藏/显示文本层各 10 次 | 同上 |
| I-5 | 删除文本层后 | 缓存中无该 id；列表无该卡 |
| I-6 | 连续 100 次 `sync()`（不改 state） | `renderNow` 调用次数 = 1（指纹护栏生效） |

---

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-01 | 初稿 |
