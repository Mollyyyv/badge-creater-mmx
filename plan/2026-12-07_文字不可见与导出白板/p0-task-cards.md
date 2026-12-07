# p0-task-cards · 文字不可见 / 导出白板 / 缩略图告警

> 配套 `00-master.md`。**本轮只规划，未实施。** 按顺序执行；T1 必须先做（它是 T2 的前提）。
> 每张卡 = 一个可独立提交的改动（便于 revert）。

---

## T1 · 回退 atlas 扩域（**最高优先级，单独提交**）

| 项 | 内容 |
|---|---|
| **对应** | G1 / P2 |
| **根因** | `js/text-bake.js` `compositeAtlas` 的像素坐标被我改成 `((bx - dom.x0)/dw)*res`；而 `boxSize` 的密度 `R = maxSize/maxSide` 与 `res` 无绑定。域 ≠ 1 时位图按错误密度写入 → 字形塌缩 → **文字完全不可见** |
| **文件** | `js/text-bake.js`、`js/main.js` |
| **步骤** | 1. `compositeAtlas` 坐标恢复为 `const px = (bx * res) \| 0, py = (by * res) \| 0;`<br>2. `opts.domain` 仅接受单位域；非单位 → 忽略 + `console.warn` 一次（`warnedDomain` 标志）<br>3. `main.textAtlasDomain()` 恒返回 `{x0:0,y0:0,x1:1,y1:1}`（保留签名）<br>4. `atlasDomainUniforms()` 恒返回 `{scale:[1,1], offset:[0,0]}`<br>5. 删除 `out.sig += '\|dom:…'`<br>6. 删除 `ATLAS_DOMAIN_MAX` 相关分支（或保留常量但不再使用 → 直接删，避免死代码） |
| **验收** | 新建文本层输入内容 → **立刻可见**；`Badge.debug.atlas.alphaCount > 0` |
| **测试** | 新增 `test-text-atlas-domain.cjs`：<br>· 域缺省时 `px === (bx*res)\|0`（与公式逐位对照）<br>· rect∈`[0,1]` 时 atlas 非空像素 > 100<br>· 非单位域被拒绝（返回单位域行为） |
| **并行** | 无依赖，**立即开工** |

---

## T2 · 取景纳文本 + 拖拽边界收敛（T1 之后）

| 项 | 内容 |
|---|---|
| **对应** | G2 / P2 |
| **根因** | 文字"被底座切"的真实原因是落在画布 `[0,1]` 之外。上一轮的 `EXTENT_ALL.text = true` 是正确手段，**必须保留**；但 `DRAG_LIMIT_UV = 1.0` 允许框中心跑到 ±1.5，远超取景能兜住的范围 |
| **文件** | `js/text-extent.js`、`js/main.js` |
| **步骤** | 1. **确认保留** `EXTENT_ALL = {patterns:true, base:true, text:true}`（不动）<br>2. `DRAG_LIMIT_PX2048` 从 `2048`（=UV 1.0）改为 `1270`（=UV 0.62）<br>3. `text-extent.js` 顶部注释说明该值与取景的耦合关系<br>4. 加 `NS.debug.textClipReport()` 的 `atlasDomain` / `uTextUvScale` 字段（恒为 0..1 / (1,1)） |
| **验收** | 弧排标题拖到最远 → 仍完整可见；`textClipReport().clippedPct === 0` |
| **测试** | `test-text-bounds-wiring.cjs` 追加：`DRAG_LIMIT_UV ≤ 0.62`；`test-text-extent.cjs` 追加：越界框参与取景 |
| **并行** | 依赖 T1 |

---

## T3 · 导出取景钳制

| 项 | 内容 |
|---|---|
| **对应** | G3 / P3 |
| **根因** | `exportExtent()` 并入文本包围盒；`view-model.normalizeExtent()` **无跨度钳制**；文本中心可达 ±1.5 → `bw` 达 3–4 → `display` 只剩 1/4 → 主体缩成中间一点（图 2 的四角内容） |
| **文件** | `js/view-model.js`、`js/main.js` |
| **步骤** | 1. `normalizeExtent` 增加 `maxSpanUv = 2.0`：单边超限 → 以中心为锚裁剪<br>2. `exportExtent()` 并入文本前先与 `maxSpanUv` 取交<br>3. `layerExtentFrom()` 同样处理（**预览与导出必须同口径**，否则 R4）<br>4. 钳制只写一处（建议 `layerExtentFrom` 内），`exportExtent` 复用之 |
| **验收** | 导出 2048 PNG：主体居中、占满画面、无白板 |
| **测试** | 新增 `test-export-framing.cjs`：文本 ±1.5 → `display ≥ 基准×0.6`；`test-view-model.cjs` 追加钳制用例 |
| **并行** | 可与 T2 并行（不同文件） |

---

## T4 · 缩略图告警只报"最终失败"

| 项 | 内容 |
|---|---|
| **对应** | G4 / P1 |
| **根因** | `renderViaGl` 是双路径（快照 / 离屏），图 1 中缩略图已显示说明至少一条成功，但**另一条仍在失败并告警**。当前缺乏"最终是否成功"判定 |
| **文件** | `js/layer-thumb.js` |
| **步骤** | 1. `renderViaGl` 返回 `{canvas, path}`<br>2. `frameDataUrl` 只在**确定最终为 null** 时 `noteFail`；中间 miss 只 `bump('thumbPathMiss')`<br>3. 首次成功 `console.info` 一次路径，之后静默 |
| **验收** | 正常使用下 F12 无 `[缩略图] … 退化为占位`；缩略图仍正常 |
| **测试** | `test-thumb-no-degrade.cjs` 追加：中间路径失败但最终成功 → `noteFail` 次数 = 0 |
| **并行** | 无依赖，可并行 |

---

## T5 · 加固（防同类再犯）

| 项 | 内容 |
|---|---|
| **对应** | P4 |
| **步骤** | 1. `compositeAtlas` 密度自检：`\|bm.w − rect.w*res\| / (rect.w*res) > 0.02` → warn 一次<br>2. `test-code-health.cjs` 新增规则：`compositeAtlas` 的 px 表达式必须含 `* res` 且不含 `dom.`<br>3. `NS.textAtlas.allowDomainExpand = false`（保留远期入口）<br>4. README + help-content 同步"文本受画布约束、不受底座约束"的**准确**口径 |
| **验收** | `test-code-health.cjs` 全绿；文档与行为一致 |
| **并行** | 依赖 T1 |

---

## 依赖图

```
T1 (回退扩域) ──┬──► T2 (取景+边界)
                └──► T5 (加固)
T3 (导出钳制)   ── 独立（注意与 T2 同口径 → R4）
T4 (告警归属)   ── 独立
```

**关键顺序**：T1 必须最先。在它落地前，文字完全不可见，其他一切都没法人工验证。

---

## 提交规范

```
fix(text): 回退 atlas 扩域，恢复文字可见

根因: compositeAtlas 像素坐标改为 ((bx-x0)/dw)*res，而 boxSize 密度与 res 无绑定，
      域≠1 时位图按错误密度写入 → 字形塌缩 → 文字完全不可见
改动: 坐标基恢复 bx*res；domain 仅接受单位域；sig 去掉 |dom 段
验收: node test-text-atlas-domain.cjs（新增，N 项全绿）
风险: R2（越界可见能力回退，由 T2 的取景+边界兜住）
```

## 变更记录

| 版本 | 日期 | 变更 |
|---|---|---|
| v1.0 | 2026-12-07 | 首版：T1–T5 五张任务卡 + 依赖图 + 提交规范 |
