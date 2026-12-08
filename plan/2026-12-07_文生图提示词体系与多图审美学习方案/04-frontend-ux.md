# 04 · 前端交互（输入框 · 张数 · 变体网格 · 首选 · 画像面板）

> 文档状态：v1.0（可评审）
> 定位：承接总册 §5.2–§5.5 的界面与状态投影
> 范围：结构（DOM）、文案、状态机、样式要点与验收；**本文件不改任何应用代码**
> 与总册关系：总册 §3.5 约束表在前端的落点；文案冲突以本册为准

## 0. 结论先行

1. AI 卡从上到下改为：**模型 → 提示词（标题行 + 框 + 计数 + 重复提示 + 不用再写）→ 尺寸 → 高级参数（数量 1–4 · 细节）→ 模板 → 按钮 → 状态行 → 结果（按组网格）→ 画像面板**。
2. 生成中禁止改张数；额度不足时**自动降张数**并说明原因，而不是等第一张失败。
3. 结果按 `group_id` 分组成 **2 列网格**，每张卡带变体标签与「设为最满意」；选中卡金色描边 + 右上勾。
4. 画像面板默认折叠，展开显示「系统已记住什么 + 每轴怎么改 + 清空」，面板第一行强制写明「只影响出图方向，不影响材质与渲染」。

## 1. 现状基线

| 区域 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 提示词框 | `textarea` + 一行 hint | `index.html:998-1004` | 未说明「不用写什么」 |
| 数量 | 滑杆 1–2，label「生成数量」 | `js/ai.js:653` | 上限 2；与额度脱节 |
| 结果区 | 单列卡片，最新在上 | `js/ai.js:392-397`、`css/style.css:1017-1047` | 无分组、无变体标签、无首选 |
| 卡片操作 | 矢量化 / 重生成 / 下载 / 删除 | `js/ai.js:313-326` | 无「查看提示词」「设为最满意」 |
| 状态行 | 模型/今日/剩余/上次 | `js/ai.js:110-127` | 生成前不提示本批消耗 |

## 2. DOM 结构（替换 `index.html:989-1045` 的 `.sec-body` 内容）

```html
<div class="ctrl-row"><!-- 模型：不变 -->
  <span class="lbl">模型</span>
  <select id="ai-model" …>…</select>
</div>

<div class="ai-field">
  <div class="ai-prompt-title">
    只需写主体与状态 · 系统自动补全画面约束
  </div>
  <textarea id="ai-prompt" rows="3" maxlength="120"
    placeholder="只写画什么：主体 + 状态，如「一册打开的书，右页翻起」"></textarea>
  <div class="ai-field-foot">
    <span class="hint">主体先说，系统自动补线稿/构图/线宽/黑白约束</span>
    <span class="ai-count" id="ai-prompt-count">0/120</span>
  </div>
  <div class="ai-repeat-hint" id="ai-repeat-hint" hidden></div>
  <details class="ai-no-repeat" id="ai-no-repeat">
    <summary>不用再写（系统已内置）</summary>
    <ol>
      <li><b>风格</b>：黑白硬边线稿、无灰阶、可矢量化</li>
      <li><b>构图</b>：1:1 画布、主体居中、占画 60%–70%</li>
      <li><b>留白</b>：四边均匀、每边 ≥4%</li>
      <li><b>线宽</b>：外轮廓粗、内部细、状态线加粗</li>
      <li><b>黑白色块</b>：大面积留白、纯黑块 ≤15%</li>
      <li><b>禁止项</b>：彩色、文字字母数字、外框圆框、背景场景、灰阶阴影、材质质感</li>
      <li><b>画布</b>：1:1 方形、1024 或 2048（在「图像尺寸」选）</li>
    </ol>
    <p class="ai-no-repeat-foot">建议写法：主体 + 状态 + 相对位置，如「盾牌，中央五角星，两侧麦穗环绕」。</p>
  </details>
</div>

<div class="ctrl-row"><!-- 尺寸：不变 --></div>

<details class="sec sub" id="ai-advanced">
  <summary>高级参数</summary>
  <div class="sec-body">
    <div id="ai-batch-slider"></div>
    <div class="ai-batch-note" id="ai-batch-note" hidden></div>
    <div class="ctrl-row"><!-- 细节程度：不变 --></div>
  </div>
</details>

<div class="ctrl-row"><!-- 快捷模板：不变 --></div>
<div class="hint ai-config-hint" id="ai-config-hint" hidden></div>
<div class="btn-row">…（开始生成 / 取消 / 清空，不变）…</div>
<div class="ai-banner" id="ai-banner" hidden>内置示例，非真实生成</div>
<div class="ai-status" id="ai-status">…</div>
<div class="ai-results" id="ai-results"></div>

<details class="sec sub ai-prefs" id="ai-prefs">
  <summary>审美画像<span class="unit-hint" id="ai-prefs-badge">暂无记录</span></summary>
  <div class="sec-body">
    <p class="hint">只影响出图方向（提示词），不影响材质、光照与渲染参数。</p>
    <div class="ai-prefs-list" id="ai-prefs-list"></div>
    <div class="btn-row">
      <button class="btn" type="button" id="ai-prefs-reset">清空画像</button>
    </div>
  </div>
</details>
```

## 3. 结果区结构

```html
<div class="ai-group" data-group="grp_xxx">
  <div class="ai-group-head">
    <span class="ai-group-prompt">盾牌纹样，中央五角星…</span>
    <span class="ai-group-count">3 张</span>
  </div>
  <div class="ai-group-grid">
    <div class="ai-card pickable" data-id="img_...">
      <span class="ai-variant-tag">线条更粗</span>
      <span class="ai-pick-mark" hidden>✓</span>
      <img class="ai-thumb" …>
      <div class="ai-card-meta">…（合规徽章 + provider）…</div>
      <div class="btn-row">
        <button class="btn primary">矢量化转 SVG</button>
        <button class="btn">设为最满意</button>
      </div>
      <div class="btn-row ai-card-ops2">
        <button class="btn">查看提示词</button>
        <button class="btn">重生成</button>
        <a class="btn">下载</a>
        <button class="btn">删除</button>
      </div>
    </div>
  </div>
</div>
```

- 无 `group_id` 的历史结果进 `<div class="ai-legacy">`（单列，标题「更早结果」），卡片不显示变体标签、不显示「设为最满意」。
- mock provider 的结果卡在变体标签后追加「（示例不体现）」。

## 4. 文案（逐字）

| 位置 | 文案 |
| --- | --- |
| 提示词标题行 | 只需写主体与状态 · 系统自动补全画面约束 |
| 输入框 placeholder | 只写画什么：主体 + 状态，如「一册打开的书，右页翻起」 |
| 重复提示条 | 这些内容系统已自动补全，写了也不会被采用：「{词1}」「{词2}」——删掉可省字数。 |
| 数量滑杆 label | 生成数量（张） |
| 数量说明 | 一次出 {N} 张，每张在「{轴名}」上略有不同；约消耗 {N} 次今日额度。 |
| 额度不足 | 今日剩余 {M} 次，本次将只生成 {M} 张。 |
| 变化中 | 生成中，张数暂不可改。 |
| 首选按钮 | 设为最满意 |
| 已选中态 | 已选为最满意 |
| 首选成功横幅 | 已记住你的偏好：{短语} |
| 首选失败 | 偏好记录失败，请稍后重试 |
| 查看提示词弹窗标题 | 本次发送的完整提示词 |
| 复制按钮 | 复制到剪贴板 |
| 复制成功 | 已复制，可粘贴到其他生图工具复现 |
| 画像面板标题 | 审美画像 |
| 画像徽标（无记录） | 暂无记录 |
| 画像徽标（有记录） | 已记录 {k} 次选择 |
| 画像面板说明 | 只影响出图方向（提示词），不影响材质、光照与渲染参数。 |
| 单轴行格式 | {轴名}：{档位名}（置信度 {c}%） |
| 单轴无倾向 | {轴名}：暂无倾向 |
| 单轴纠正按钮 | 拉回均衡 |
| 清空按钮 | 清空画像 |
| 清空确认 | 清空后，后续出图不再参考历史选择。确定清空？ |
| 清空成功 | 画像已清空 |

## 5. 状态机与流程

### 5.1 张数控件

| 条件 | 行为 |
| --- | --- |
| 页面初始化 | 读 `badge.aiVariantN`，缺省 3；夹取到 `[1, max_batch]` |
| 滑杆变更 | `ai.batch = v`；写入 localStorage；刷新「数量说明」与「额度不足」 |
| 生成中 | 滑杆 `disabled`；说明变为「生成中，张数暂不可改」 |
| `remain < batch` | 说明变为「今日剩余 M 次，本次将只生成 M 张」；`remain === 0` 时按钮禁用（现状） |
| `max_batch` 从 status 更新 | 若当前值 > `max_batch`，自动夹取并 toast 一次 |

### 5.2 生成循环（在 `js/ai.js:193-276` 基础上改）

```
generateBatch(n):
  N = min(n, max_batch, quota.remain)              // 额度不足自动降
  groupId = 'grp_' + Date.now().toString(36) + '_' + hex6()
  预建 N 个占位卡（骨架屏，带「第 i/N 张生成中」）
  for i in 0..N-1:
     if cancelled: 移除未完成占位卡; break
     POST text2image { model, prompt, size, detail, variantIndex: i, batch: N, groupId }
     成功 → 用服务端回显的 variant 替换第 i 个占位卡
     失败 → 第 i 个占位卡变「生成失败 · 重试」；code 10001 → break
  收尾：更新状态行、刷新 quota、刷新画像徽标
```

**【决策】先占位后替换**：现状是「先完成先上卡」，N=3 时用户要点三次才能看到全部；占位卡让用户一眼看到「3 张在路上」，也方便单张失败重试（只重发该 index）。

### 5.3 首选

```
点击「设为最满意」：
  if (card.dataset.chosen === '1') return
  POST /api/ai/prefer { imageId, groupId }
  成功 → 组内其他卡取消选中；本卡加 .chosen、显示勾、按钮文案「已选为最满意」并 disabled
        → 顶部横幅 toast「已记住你的偏好：{applied 短语}」（applied 为空则「已记录你的选择」）
        → 刷新画像面板
  失败 → toast「偏好记录失败，请稍后重试」，不改 UI
```

### 5.4 画像面板

```
展开时（或页面 init 后）GET /api/ai/prefs
  → 渲染 6 行；有 bias 的显示档位 + 置信度；applied 的轴加「已生效」标记
  → 每行「拉回均衡」POST /api/ai/prefs/reset { confirm:true, axis }
  → 底部「清空画像」二次确认后 POST { confirm:true }
```

## 6. 样式要点（`css/style.css` 追加区）

| 类 | 要点 | 理由 |
| --- | --- | --- |
| `.ai-prompt-title` | `font-size:11.5px; color:var(--muted); margin:6px 0 2px` | 提示不抢主体 |
| `.ai-repeat-hint` | 与 `.ai-banner` 同色系（amber），`padding:6px 10px; border-radius:8px` | 复用既有警告语义 |
| `.ai-no-repeat` | 折叠，`summary` 11.5px 带 `▸`；`ol` 行高 1.7，序号用 `li::marker` | 清单可扫读 |
| `.ai-group` | `margin-top:12px; border-top:1px dashed var(--border)` | 批次分隔 |
| `.ai-group-grid` | `display:grid; grid-template-columns:repeat(2, minmax(0,1fr)); gap:8px`；`@container` 或 `<340px` 时单列 | 面板窄 |
| `.ai-variant-tag` | 左上角胶囊 `font-size:10px; background:var(--panel-2)` | 一眼看出侧重 |
| `.ai-card.chosen` | `border-color:var(--gold,#d4a531); box-shadow:0 0 0 2px rgba(212,165,49,.25)` | 选中态 |
| `.ai-pick-mark` | 右上角圆标，白字金底 | 同上 |
| `.ai-placeholder` | 与 `.ai-thumb` 同尺寸虚线 + spinner | 占位 |
| `.ai-prefs-bar` | 单轴迷你条形（`div` 宽 = 得分占比） | 可读 |

> 颜色值必须取自 `css/style.css` 既有变量（`--panel-2`、`--border`、`--muted`、`--amber`）；金色选中态若变量不存在，新增 `--pick: #c9a227` 并在 `:root` 声明。**不得**新造第三个色系。

## 7. 文件级改动清单

| 文件 | 改动 | 风险 |
| --- | --- | --- |
| `index.html` | AI 卡结构（§2）+ 画像面板 | 低：只改 AI 卡内部 |
| `js/ai.js` | 张数滑杆 1–4、占位卡、分组渲染、变体标签、首选、查看提示词、画像面板、重复检测接线 | 高：单文件改动较大，按 P0/P1/P2 三次提交 |
| `js/ai-repeat.js`（新增） | `detect()` + `FALLBACK_TERMS` | 低 |
| `css/style.css` | §6 样式 | 低 |
| `js/help-content.js` | `ai` 条目重写（见 §8） | 低 |

## 8. 帮助文案（`js/help-content.js` 的 `ai` 条目，替换 `help-content.js:43`）

```
模型下拉：Doubao 文生图（推荐）、通用 OpenAI 兼容、内置示例（离线）。提示词只需写主体与状态（最多 120 字）；风格、构图、留白、线宽、黑白色块、禁止项、画布由系统自动补全，输入框下方「不用再写」列出了全部内置内容，写了也不会被采用，系统会给出提示。图像尺寸：1024 × 1024 较快，2048 × 2048 更清晰但明显更慢。高级参数：生成数量 1–4 张（同一描述在构图/线条/比例/装饰/视角/留白上各有侧重，每张卡片左上角标注侧重），细节程度三档（简洁 / 标准 / 丰富）。快捷模板一键填充。按钮：开始生成 / 取消 / 清空提示词。结果区：每张卡片可矢量化转 SVG、设为最满意、查看提示词、重生成、下载、删除；设为最满意会记入「审美画像」，后续出图会优先按你的偏好生成（只影响出图方向，不影响材质与渲染）。状态行：当前模型、今日次数、剩余配额、上次生成时间。
```

## 9. 验收

| # | 验收项 | 判定 |
| --- | --- | --- |
| U1 | 输入框提示与「不用再写」7 类齐全 | 与 §2 DOM 逐字一致 |
| U2 | 重复检测 | 输入「黑白线稿居中不要外框」→ 提示条出现且含 3 类 |
| U3 | 滑杆 1–4 | 拖动到 4 可用；`max_batch` 拉取后不越界 |
| U4 | 额度降级 | `remain=1` 选 3 → 只发 1 次请求 |
| U5 | 占位卡 | N=3 立刻出现 3 个占位；每张到达即替换 |
| U6 | 分组网格 | 3 张同组显示 2 列；标签两两不同 |
| U7 | 首选态 | 选中卡金边 + 勾；刷新后保留 |
| U8 | 查看提示词 | 弹窗含完整七段，可复制 |
| U9 | 画像面板 | 无记录显示「暂无记录」；有 applied 显示「已生效」 |
| U10 | 窄面板 | 面板宽 320px 时网格降为单列，按钮不换行截断 |
| U11 | 控制台 | 全流程 0 error |

## 10. 待确认

| 编号 | 事项 | 默认 |
| --- | --- | --- |
| Q13 | 结果网格 2 列 vs 3 列 | 2 列（窄面板友好） |
| Q14 | 首选是否允许「取消选择」 | 不允许（再选另一张即覆盖） |
| Q15 | 「查看提示词」是否需要直接可编辑后重发 | 不需要，本期只读+复制 |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-07 | 首版：DOM、文案表、状态机、样式要点、帮助文案、验收 U1–U11 |
