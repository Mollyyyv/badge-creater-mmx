# 02 · 文本交互：新建即输入、实时上屏、整框旋转（需求 4 主体 + ①）

> 文档状态：v1.0（可评审）
> 定位：承接总册 §5.4–§5.5
> 范围：只定义交互契约、状态机、文件级改动与验收；**不改应用代码**
> 关联：右键简易栏与侧栏同步见 `03-text-material.md` 第 3 章

## 0. 结论先行

1. **新建文本框 = 立即进入输入态**：新建后 200ms 内内容 textarea 聚焦并全选；焦点位置默认侧栏文本参数卡（总册 Q6），画布内联输入列为 P2 可选项。
2. **实时上屏 = 预览通道与提交通道分离**：输入 80ms 防抖走 `onPreviewTextContent`（无历史、不 toast、允许空串）；Enter/失焦走 `onCommitTextContent`（历史 1 条 + 提示）。
3. **决策变更**：旧方案 `plan/2026-11-23_文本图层交互完善方案/02-canvas-editing.md` 的 U-01「未按 Enter 画布不变」**作废**，以本册为准。
4. **旋转已是刚性整框**：`selection-overlay.js:224-229` + `text-bake.js:463-466`。本册的交付是「可发现、可精确、可多选、可测试」，不是重写旋转算法。
5. **旋转不改字形**：用 `glyphSig` 不变作为硬验收，锁死“文字之间挤压变形”不会因后续改动回归。

## 1. 现状基线

| # | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 1 | 新建框不聚焦 | `js/main.js:481-504`；`js/ui.js:553-556` | 用户需自己找输入框 |
| 2 | 文本属性在另一页签 | `index.html:868-1008`；`js/ui.js:1295-1298` | 聚焦会强制切页签 |
| 3 | 输入只写草稿 | `js/ui.js:591-595` | 画布无变化 |
| 4 | 仅 Enter/按钮/失焦提交 | `js/ui.js:600-608` | 无法边打边看 |
| 5 | 提交拒绝空串 | `js/text-commit.js:57-61`、`:79-96` | 删空后无法清空画布（旧内容残留） |
| 6 | 提交带 toast + 历史 | `js/main.js:654-687` | 每敲一字都会弹提示/入历史（若直接复用） |
| 7 | 旋转手柄存在 | `js/selection-overlay.js:122-129`；`css/style.css:208-211` | 12px、无图标、贴顶可能被裁 |
| 8 | 旋转手势 | `js/selection-overlay.js:224-229` | 仅单选；无多选；Shift 吸附已有 |
| 9 | 旋转只改 `rotation` | `js/main.js:1046-1080`（`patch.rotation`） | 路径正确；无测试锁定 |
| 10 | 旋转在合成阶段应用 | `js/text-bake.js:463-466` | 字形不重排，符合“整体旋转” |

## 2. 交互模型

### 2.1 输入状态机（替换旧状态机）

```
idle
 ├─ 新建框/双击框 ──────────────► editing(focused)
 │                                  ├─ input(非组合) ──80ms──► previewing
 │                                  ├─ compositionstart ──────► composing
 │                                  │      └─ compositionend ─► previewing
 │                                  ├─ Enter ─────────────────► commit(history+toast) ─► idle
 │                                  ├─ blur ──────────────────► commit(history+toast) ─► idle
 │                                  └─ Esc ───────────────────► cancel(恢复 base) ───► idle
 └─ 预览失败(>32ms 或异常) ──────────────────────────────────► previewing 降级(200ms)
```

**规则（【决策】）**
1. `input` 只更新草稿并排程预览；**不**直接调用 `onSetTextParam`。
2. 预览允许空串：`b.content=''` → 重烘空位图 → 画布文字消失；不 toast、不入历史。
3. Enter 提交时若内容为空：提交返回 `ok:false`，但**不恢复旧内容**（用户意图是清空），状态行显示「内容为空，画布已清空」。
4. `compositionstart` 立即取消排程；`compositionend` 立即预览一次（不自动提交）。
5. 预览与提交都复用 `refreshBox` 的缓存键；内容未变则 `dirty=false` 直接复用位图。
6. 一次编辑会话最多产生 1 条历史：提交用 `withHistory('改文字', …)`；预览不入栈。
7. 切换层/切框/删除框时：若草稿 dirty，先提交再切（沿用旧规则，`text-commit.js` 不变）。

### 2.2 预览 API 契约

```ts
// js/main.js handlers 新增
onPreviewTextContent(layerId: string, text: string, opts?: { immediate?: boolean }): void;
// 行为：写 activeBox(layerId).content（不 clamp 之外的处理）→ refreshBox(l, b, false)
//      → syncTextPass() → sync() → ui.updateTextPanel()（跳过 activeElement）
// 禁止：history.push、toast、textCommitMessage 更新

onCommitTextContent(layerId: string, text: string): { ok: boolean; message?: string };
// 行为：沿用现状 commitTextContent（main.js:654-687），仅补充「空串」分支
```

**空串分支**：`NS.textCommit.commit` 现在直接返回 `ok:false`。新增 `preview` 语义后，提交层需要在 `ok:false` 时也把 `b.content=''` 落盘（已在预览阶段落盘），只跳过 toast 与状态行提示，避免“删空后文字又回来”。

### 2.3 焦点契约

```ts
// js/main.js addTextBox 末尾（或 ui 回调）
focusTextEditor(layerId: string): boolean;
// 1) state.paramsLayerId = layerId；ui.showLayerParams(layerId)
// 2) requestAnimationFrame → contentEl.focus() + contentEl.select()
// 3) 若 document.activeElement !== contentEl → 再 rAF 重试一次
// 4) 仍失败 → toast('请在右侧内容框输入')，返回 false
```

### 2.4 旋转契约

| 项 | 规格 |
| --- | --- |
| 手柄尺寸 | 14×14 px，圆形，主题色 #2F6FED，白描边，内部旋转图标（CSS 伪元素，不引图片） |
| 手柄位置 | 框上边中点上方 28px；当 `top < 8px` 时翻到框下方 28px |
| 命中区 | 手柄本体 + `inset:-6px` 伪元素 |
| 拖拽 | 角度 = `atan2(dx, -dy)` 相对框中心；`Shift` → 15° 吸附 |
| 数值 | 右键菜单/侧栏「旋转」输入，-180..180，步进 1 |
| 多选 | 以多选外接框中心为圆心，同时给所有选中框加同一角度增量 |
| 锁定 | `locked=true` 不生成手柄（现状）；右键菜单显示「解锁」 |
| 应用层 | 只写 `b.rotation` → `textAtlas` 重建 → 合成阶段旋转位图；**不调用 `refreshBox`** |

**为什么不在布局阶段旋转**：`layoutInRect` 输出的是框内 UV 字形坐标（`text-layout.js:210`），在布局阶段旋转会让字距/换行重新求解，才是真正的“挤压变形”。合成阶段整体旋转是刚性变换，符合 PPT 语义。

**多选旋转算法**

```
C = 多选外接矩形中心（UV）
a0 = 手势起点相对 C 的角度
ai = 当前指针相对 C 的角度
Δ = normalize(ai - a0)            // 度
对每个选中框：
  c = 框中心（UV）
  c' = C + R(Δ)·(c − C)           // 中心绕组心转
  box.rotation = normDeg(box.rotation + Δ)
  box.rect.x = c'.x − rect.w/2
  box.rect.y = c'.y − rect.h/2
```

## 3. 关键流程

### 3.1 新建文本框 → 聚焦

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 点「＋文本框」 | `ui.js:553-556` 已调 `onAddTextBox` | 达 12 框上限 → toast，不新建 |
| 2 | 新建 | `main.js:481-504`：默认空内容、选中新框 | `clampBox` 失败 → 回退默认 rect |
| 3 | 打开参数调试 | `paramsLayerId=layer.id`；`ui.showLayerParams(layer.id)` | 抽屉不可用 → `setSideTab('params')` |
| 4 | 聚焦 | §2.3 | 两次 rAF 失败 → toast |
| 5 | 视觉反馈 | 输入框下方状态行显示「新建框 · 直接输入，Enter 应用」 | — |

**验收**：≤200ms 聚焦且全选；点击「＋文本层」模板（有内容）不抢焦点（用户是选预设，不是输入）。

### 3.2 实时输入上屏

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | `input` | 写 `textDraft`；`schedulePreview(80ms)` | 组合态 → 不排程 |
| 2 | 到点 | `onPreviewTextContent(l.id, draft.content)` | 层/框已切换 → 丢弃本次预览 |
| 3 | 重烘 | `refreshBox`：形状签名含 content → 重画；内容相同 → 复用 | 烘焙抛错 → 保留旧位图 + 状态行红字 |
| 4 | 合成/上传 | `syncTextPass → setTextTexture` | 纹理创建失败 → 跳过本帧 |
| 5 | 回填 | `updateTextPanel` 跳过 `activeElement` | — |
| 6 | 性能监控 | 记录 preview 耗时；连续 3 次 >32ms → 防抖升 200ms + 状态行提示 | — |

**阈值**：末字到画布 ≤120ms（P95）；输入法组合期 bake 计数 +0。

### 3.3 提交（Enter / 失焦 / 应用）

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 判可提交 | `NS.textCommit.canCommit(draft, trigger)`（组合态 Enter 不提交） | 不可提交 → 忽略 |
| 2 | 提交 | `onCommitTextContent(l.id, draft.content)` | 返回 `ok:false` → 状态行提示，不弹 toast |
| 3 | 历史 | `withHistory('改文字')` 1 条 | 历史异常 → 直接落盘，console.warn |
| 4 | 提示 | `toast(message)` + `setTextStatus(message)` | 空串 → 只更新状态行 |
| 5 | 草稿复位 | `textCommit.create` 新草稿，base=当前内容 | — |

### 3.4 整框旋转

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 按下旋转手柄 | `selection-overlay.js:141-157` 已有 `data-h='rot'` | 锁定框 → 不生成 |
| 2 | 开始手势 | `beginBoxGesture` 记录起始 rect/rotation | 无选中 → 返回 null |
| 3 | 移动 | 单选走 `atan2`；多选走 §2.4 组旋转 | 指针移出画布 → 继续计算（document 监听） |
| 4 | 预览 | `updateBoxGesture({rotation})` → `syncTextPass` | — |
| 5 | 松手 | `endBoxGesture` 落 1 条历史 | Esc → 取消并恢复 |
| 6 | 读数 | `.box-readout` 显示 `W×H · R°`，反向旋转保持水平 | 越界标红（现状 `.outside`） |

## 4. 文件级改动清单

### 现有文件

| 文件 | 改动 | 关键签名 | 风险 |
| --- | --- | --- | --- |
| `js/ui.js` | 输入事件加 80ms 排程与 `onPreviewTextContent`；组合事件取消排程；`addTextBox` 后聚焦；文本属性卡迁入抽屉后 `setSideTab` 逻辑调整；删除 `textSec.prepend` | `schedulePreview(ms)`、`focusTextEditor(layerId)` | 中：防抖与既有 `textDraft` 状态机竞态 |
| `js/main.js` | 新增 `previewTextContent`；`addTextBox` 末尾调聚焦；`commitTextContent` 空串分支；`setTextParam('rotation')` 保持只清 atlas | `previewTextContent(layerId, text)` | 中：预览不能写历史 |
| `js/text-commit.js` | 新增 `canPreview(draft)`、`previewContent(draft)` 纯函数（可选，便于单测） | `canPreview(d): boolean` | 低 |
| `js/selection-overlay.js` | 旋转手柄 14px + 图标；顶部越界翻转；`startGesture` 支持多选组旋转；读数保持水平 | `startGroupRotate(...)` | 中：多选几何 |
| `css/style.css` | `.h-rot` 尺寸/图标/翻转；`.box-readout` 已有反向旋转（`selection-overlay.js:51`） | — | 低 |
| `js/help.js` | 文本条目补「新建即输入 / Enter 提交 / 拖旋转手柄」 | — | 低 |

### 新增文件

| 文件 | 核心 API | 说明 |
| --- | --- | --- |
| 无（可选） | — | 状态机仍在 `text-commit.js`，不新增模块 |

## 5. 性能与内存预算

| 场景 | P50 | P95 | 测量点 | 当前基线 |
| --- | --- | --- | --- | --- |
| 聚焦到可输入 | ≤80ms | ≤200ms | 点击 → `activeElement===content` | 无 |
| 实时输入上屏 | ≤90ms | ≤120ms | input → 纹理上传完成 | 无实时路径 |
| 单框重烘（含 EDT） | ≤6ms | ≤12ms | `refreshBox` 前后 | 2.8ms |
| 旋转手势帧率 | ≥60fps | ≥50fps | pointermove 到 applyEl | 现状 122fps |
| 多选 12 框旋转 | ≤8ms/帧 | ≤12ms/帧 | 批量写 rect/rotation | 新增 |

**降级阶梯**：80ms 防抖 → 200ms 防抖 → 仅 Enter 提交。每次降级写状态行，不弹窗。

## 6. 迁移与兼容（含决策变更）

| 旧行为/旧决策 | 新行为 | 规则/理由 |
| --- | --- | --- |
| 旧方案 U-01：未按 Enter 画布不变 | 输入 80ms 后画布即变 | 需求 4 明确要求“实时显示”；旧 U-01 作废 |
| 旧方案 U-02：Enter 后 ≤150ms 可见 | 现在 ≤120ms 持续可见 | 更严格，保留 U-02 作为兜底 |
| 旧 `textDraft` 状态机 | 保留，只加预览排程 | 不重写 IME 逻辑，降低风险 |
| 旧 JSON `content` 字段 | 不变 | 预览只写内存，提交才落 JSON |
| 旧旋转手柄 | 尺寸/位置/多选增强 | 字段语义不变 |

## 7. 验收与风险

### 验收

| 编号 | 判据 |
| --- | --- |
| T-01 | 新建框 ≤200ms 聚焦，内容全选 |
| T-02 | 键入 5 个汉字，末字后 ≤120ms 画布出现完整 5 字 |
| T-03 | 删空内容，画布文字消失；再输入恢复；无错误 toast |
| T-04 | 中文输入法组合期 bake 计数 +0；`compositionend` 后 +1 |
| T-05 | 一次输入会话 Ctrl+Z 只回退 1 步 |
| T-06 | 旋转 30°，读数 30±0.5°，`glyphSig` 不变，bake 计数 +0 |
| T-07 | 多选 2 框旋转 45°，两框 `rotation` 均 +45°（±0.5） |
| T-08 | 贴画布顶部旋转，手柄翻到下方且可点 |
| T-09 | 切换图层/切框时 dirty 草稿先提交，不丢字 |
| T-10 | 预览连续 3 次超 32ms 后自动降级并在状态行提示 |

### 风险

| 编号 | 风险 | 触发信号 | 缓解 | 兜底 |
| --- | --- | --- | --- | --- |
| R1 | 防抖与 IME 组合竞态 | 选词时画布闪回 | 组合期取消防抖；`compositionend` 单次预览 | 组合期完全不预览 |
| R2 | 预览频繁重烘卡顿 | P95 >120ms | 缓存 + 降级阶梯 | 仅 Enter 提交 |
| R3 | 多选旋转几何错误 | 框中心漂移 | 用组心 + 每框中心绕转，测试 T-07 | 多选禁用旋转（只单选） |
| R4 | 聚焦跳页签 | 用户看不到输入框 | Q6 默认迁入图层抽屉；聚焦前先切抽屉 | `toast` 引导 |
| R5 | 旋转仍被误报“挤压” | 用户截图字距变化 | T-06 锁 `glyphSig`；复现时查 `layout.kind==='arc'` 的 orientation | 提供「复位旋转」按钮 |
| R6 | 提交空串又被旧逻辑拒绝 | 删空后文字回来 | §2.2 空串分支 | 预览阶段即清空且不提交 |

## 8. 待主控确认

| # | 事项 | 默认 | 拍板人 |
| --- | --- | --- | --- |
| Q6 | 新建框焦点位置 | 侧栏内容 textarea（迁入图层抽屉） | 交互 |
| Q7 | 实时预览允许空内容 | 允许 | 交互 |
| Q8 | 是否保留旧方案 U-01 | 作废 | 主控 |

## 附：与现有代码的对接锚点

| 锚点 | 位置 |
| --- | --- |
| 新建框 | `js/main.js:481-504` |
| ＋文本框按钮 | `js/ui.js:553-556` |
| 输入草稿 | `js/ui.js:591-595` |
| 组合事件 | `js/ui.js:596-599` |
| Enter/失焦 | `js/ui.js:600-608` |
| 提交实现 | `js/main.js:654-687` |
| 可提交判定 | `js/text-commit.js:57-61` |
| 旋转手柄生成 | `js/selection-overlay.js:122-129` |
| 旋转手势 | `js/selection-overlay.js:224-229` |
| 手势写模型 | `js/main.js:1046-1080` |
| 合成旋转 | `js/text-bake.js:463-466` |
| 手柄样式 | `css/style.css:208-211` |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-24 | 首版：预览/提交双通道、新建即聚焦、刚性旋转与多选旋转 |
