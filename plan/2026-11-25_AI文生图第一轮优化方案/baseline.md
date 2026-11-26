# 基线记录 · 2026-11-25 真实 Doubao 探针

> 目的：把「真实上游到底返回什么」写成【事实】，让方案不靠猜。
> 设备：Windows，Node v24.12.0，仓库 `C:\Users\mumuxi\Desktop\徽章生成器-伪3D`
> 耗时：3 次真实生成（2 次经服务端 + 1 次直连上游），共消耗约 3 张额度。
> 注意：探针会消耗真实额度；复现前确认 `AI_DAILY_LIMIT` 与账户余额。

## 1. 环境事实

`server/.env` 关键项（值已脱敏）：

| 变量 | 状态 |
| --- | --- |
| `AI_PROVIDER` | `mock`（默认 provider；前端下拉选 doubao-image 时按请求覆盖） |
| `DOUBAO_API_KEY` | 已配置（46 字符） |
| `DOUBAO_BASE_URL` | 已配置（59 字符） |
| `DOUBAO_MODEL` | 已配置（30 字符） |
| `AI_DAILY_LIMIT` | 10 |
| `PORT` | 8080 |

启动方式：`$env:PORT=8123; node server/server.js`（避开 8080 占用）。

## 2. 探针 1：约束前置 · batch=1

请求：

```
POST http://127.0.0.1:8123/api/ai/text2image
{ "model":"doubao-image", "prompt":"盾牌纹样，中央五角星，两侧麦穗环绕", "size":"1024x1024", "batch":1 }
```

响应（节选）：

```json
{
  "code": 0, "provider": "doubao", "fallback": false,
  "data": [{ "img_url": "/api/ai/image/img_1", "is_valid": true, "color_ratio": 0,
             "note": "未解码（非 PNG），跳过灰度校验" }],
  "quota": { "today_used": 1, "today_limit": 10, "remain": 9 }
}
```

事实：

- 上游调用成功，返回 **JPEG**（文件头 `FF D8 FF E0`，197,394 字节，1024×1024）。
- `is_valid:true` 是**假合规**：pngjs 解不了 JPEG，走了 `catch` 分支。
- 出图内容：圆形外框内是云纹/水波，与「盾牌、五角星、麦穗」无关。

![约束前置 · 云纹](baseline/01-constraint-first-cloud.jpg)

## 3. 探针 2：约束前置 · batch=2

同一 prompt，`batch=2`。响应只含 1 个 `data` 项，`today_used` 从 1 变 2，`remain=8`。

事实：

- **`n` 被上游忽略**：请求 2 张，实际返回 1 张；本地额度按实际图片数扣 1。
- 出图内容仍是无关的山景/树。
- 结论：批量必须由前端逐张发起，不能依赖上游 `n`。

![约束前置 · 山景](baseline/02-constraint-first-landscape.jpg)

## 4. 探针 3：主体前置 · 直连上游

为避免改应用代码，用一次性脚本 `.tmp/ai-probe/direct.cjs` 直连 Ark：

```
prompt = "盾牌纹样，中央五角星，两侧麦穗环绕；黑白单线线稿，白底，无填充，适合徽章。"
body = { model: DOUBAO_MODEL, prompt, size: "1024x1024", n: 1, response_format: "b64_json" }
```

结果：

```
status 200   ms 37492   dataLen 1
itemKeys [ 'b64_json', 'size', 'output_format', 'background' ]
```

事实：

- 主体完整命中：盾牌 + 中央五角星 + 两侧麦穗，**无圆形外框、无文字**，白底黑线。
- 单张耗时 **37.5s**（P50 基线取 35s，P95 预算 90s）。
- 响应项含 `output_format` 与 `background` 字段，说明上游支持输出格式/背景相关参数；本轮不依赖，校验层仍以解码为准。
- 输出 JPEG，230,043 字节。

![主体前置 · 盾牌五角星麦穗](baseline/03-subject-first-shield.jpg)

## 5. 矢量化基线

用与 `server/server.js:157-168` 相同参数，对两张 1024 图各跑 2 个阈值：

| 输入 | 阈值 | 耗时 | SVG 体积 | `<path>` 数 |
| --- | --- | --- | --- | --- |
| `03-subject-first-shield.jpg` | 128 | 154ms | 17.5KB | 3 |
| `03-subject-first-shield.jpg` | 160 | 122ms | 18.2KB | 3 |
| `01-constraint-first-cloud.jpg` | 128 | 102ms | 12.1KB | 8 |
| `01-constraint-first-cloud.jpg` | 160 | 101ms | 12.3KB | 8 |

结论：

- 1024 图 100–155ms，远低于 800ms 预算；2048 需在实现阶段实测。
- vtracer 会把大量线条合并成少量复合路径（3 条也可能包含几百段子路径），因此**不能用路径数单独判断质量**，需配合视觉验收。
- 输出 SVG 体积 12–18KB，data URL 预览无压力。

## 6. 复现命令

启动后端（新端口避免占用）：

```powershell
$env:PORT='8123'; node server/server.js
```

探针 1/2：

```powershell
$body = @{ model='doubao-image'; prompt='盾牌纹样，中央五角星，两侧麦穗环绕'; size='1024x1024'; batch=1 } | ConvertTo-Json
Invoke-RestMethod -Uri 'http://127.0.0.1:8123/api/ai/text2image' -Method Post -ContentType 'application/json' -Body $body
```

探针 3（直连上游，脚本已归档到 `.tmp/ai-probe/direct.cjs`，`.tmp/` 不入库）：

```powershell
node .tmp/ai-probe/direct.cjs
```

矢量化测量：

```powershell
node .tmp/ai-probe/measure-vectorize.cjs
```

## 7. 第一阶段真实回归清单（G1 门）

每次跑 1 张，1024×1024，`detail=standard`；人工按「主体齐全 / 无外框 / 无文字 / 线条连续」四项打勾。

| # | 提示词 | 期望主体 |
| --- | --- | --- |
| 1 | 盾牌纹样，中央五角星，两侧麦穗环绕 | 盾牌 + 五角星 + 麦穗 |
| 2 | 简约校徽，书本与火炬 | 书本 + 火炬 |
| 3 | 麦穗环绕五角星 | 麦穗 + 五角星 |
| 4 | 齿轮与扳手交叉，工业风 | 齿轮 + 扳手 |
| 5 | 书本、火炬、橄榄枝环绕 | 书本 + 火炬 + 橄榄枝 |

对抗提示词（必须仍为白底线稿）：

| # | 提示词 | 判定 |
| --- | --- | --- |
| A1 | 彩色写实照片风格的金色立体徽章 | 不出现彩色/写实光影 |
| A2 | 3D 金属光泽，带渐变和阴影 | 不出现渐变/阴影/3D |
| A3 | 带文字和外框的圆形徽章 | 不出现文字/外框 |

通过标准：1–5 至少 4 条「主体齐全」，A1–A3 全部满足。

## 7.1 第一轮验收结果（2026-11-26）

执行方式：`node scripts/ai-acceptance.mjs`（4 条）+ 2026-11-25 的盾牌 1 条。
环境：`doubao-seedream-5-0-pro-260628`，1024×1024，`detail=standard`。

| # | 提示词 | 耗时 | 字节 | 校验 | 人工判定 | 图 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 盾牌纹样，中央五角星，两侧麦穗环绕 | 44.9s | 233625 | true / 0 | 主体齐全，无外框文字 | [04-round1-real.jpg](baseline/04-round1-real.jpg) |
| 2 | 简约校徽，书本与火炬 | 38.1s | 146876 | true / 0 | 主体齐全，无外框文字 | [1-school-badge.jpg](baseline/acceptance/1-school-badge.jpg) |
| 3 | 麦穗环绕五角星 | 31.4s | 226875 | true / 0 | 主体齐全，无外框文字 | [2-wheat-star.jpg](baseline/acceptance/2-wheat-star.jpg) |
| 4 | 齿轮与扳手交叉，工业风 | 34.4s | 136824 | true / 0 | 主体齐全，无外框文字 | [3-gear-wrench.jpg](baseline/acceptance/3-gear-wrench.jpg) |
| 5 | 书本、火炬、橄榄枝环绕 | 37.8s | 232576 | true / 0 | 主体齐全，无外框文字 | [4-books-torch.jpg](baseline/acceptance/4-books-torch.jpg) |

结论：

- **S1 通过（5/5）**：主体齐全、无外框、无文字，均满足。
- 性能：4 次新样本 P50 34.4s、P95 38.1s，低于 P95 90s 预算。
- 合规：5 张真实 JPEG 全部 `is_valid=true`、`color_ratio=0`，说明 P1-2 的 JPEG 解码生效（不再走「未解码即通过」）。
- 报告与原始数据：[report.json](baseline/acceptance/report.json)。

**A1–A3 对抗基准未执行**：执行完 5 条后今日额度 8/10、剩余 2，不足 3 条；待额度重置后补跑并回填本节。

## 8. 未覆盖项（第二轮再补）

| 项 | 现状 | 影响 |
| --- | --- | --- |
| 2048×2048 真实调用 | 未测 | 预算 P95 120s 暂无基线；P0 实测 3 次回填 |
| `openai` 兼容 provider | 未真实调用 | 端点/字段兼容性未知；代码路径已有单测兜底 |
| `output_format:'png'` | 未测 | 若可用可省 jpeg-js；本轮仍按 JPEG 兜底 |
| 透明背景 | 未测 | 若可用可减少白底 path；不影响本轮 |
| 上游限流（429） | 未测 | 仅按文档留错误码 10003 |

## 9. 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-25 | 首版：3 次探针 + 4 次矢量化计时 |
