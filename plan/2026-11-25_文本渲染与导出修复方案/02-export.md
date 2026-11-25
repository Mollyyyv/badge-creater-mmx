# 02 · 导出类型与保存能力

> 承接总册 §3/§5.3；只做设计，不改代码。
> 目标：G5/G6；相关代码：`exporter.js`、`index.html`、`main.js`。

## 1. 现状

【事实】

- 只有 PNG；`canvas.toBlob(...,'image/png')`（`exporter.js:438`）。
- 只有尺寸下拉 `sel-export-res`（1024/2048/4096）。
- 保存：`Picker → a.download → 新标签/复制`（`exporter.js:42-99`），但 `file://` 下自动下载仍被 Chrome 拦截。
- 没有格式/质量/背景/文件名/系统分享。

## 2. 目标交互

### 2.1 导出面板

点击「导出」先打开面板（或顶栏排一行）：

```
格式：[PNG 透明] [JPEG 白底] [WebP 透明]
尺寸：[1024] [2048] [4096]
质量：[0.6 —— 1.0]（JPEG/WebP）
背景：[透明] [白底]（JPEG 强制白底）
文件名：[徽章-2048.png]
[导出] [取消]
```

- 默认：PNG / 2048 / 透明 / `徽章-{size}px.png`。
- 切换 JPEG 自动白底；切 WebP 允许透明。
- 质量只对 JPEG/WebP 显示。
- 导出前显示上一次结果/大小。

### 2.2 保存通道

```
1) File System Access Picker（支持且非 file://）
2) 标准下载 a.download（http/https）
3) 新标签页打开 blob（用户右键另存）
4) 复制图片到剪贴板（ClipboardItem，安全上下文）
5) navigator.share（支持文件分享的移动端）
6) 兜底面板：以上全部 + 关闭
```

- `file://` 跳过 1/2 的自动路径，直接给 3/4/5 面板。
- Picker 必须在导出按钮的同步手势内打开；取消不渲染。
- 下载按钮仍保留，作为用户主动点击的“尝试下载”。
- 每个通道独立 try/catch，失败要显示原因。

## 3. 编码

### 3.1 PNG

- `canvas.toBlob(cb,'image/png')`。
- 透明背景；保留 alpha。
- 默认。

### 3.2 JPEG

- 先画白底，再 `toBlob(cb,'image/jpeg',quality)`。
- 不支持透明；面板说明“JPEG 白底”。
- quality 0.9 默认。

### 3.3 WebP

- `toBlob(cb,'image/webp',quality)`；检测浏览器是否支持（`canvas.toDataURL('image/webp').indexOf('data:image/webp')===0`）。
- 透明；quality 0.95 默认。
- 不支持时禁用并提示“回退 PNG”。

### 3.4 文件名

- 默认 `徽章-{size}px.{ext}`。
- 允许用户改；过滤路径分隔符。
- Picker `suggestedName` 同文件名。

## 4. 导出流程

```
点击导出
  → 读取配置（格式/尺寸/背景/质量）
  → Picker（可用时，先拿 handle）
  → 渲染 SDF/离屏图（现有流程）
  → canvas → Blob（按格式）
  → saveBlob：
       handle → write
       非 file → download
       file → 新标签/复制/分享面板
  → 状态栏显示 method + 文件名 + 大小
```

- `state.exporting` 防重入。
- 取消 Picker 立即恢复按钮，不进入渲染。
- 失败保留 Blob 预览，用户可重试。

## 5. `file://` 的具体行为

Chrome 在 `file://` 下会阻止自动下载，这是浏览器安全策略，页面无法绕过。

面板文案：

> 当前是 `file://` 本地打开，Chrome 会阻止自动下载。请用「在新标签页打开」后右键另存，或「复制图片」，也可以启动本地静态服务器（`python -m http.server`）后正常下载。

按钮：

- 在新标签页打开（`window.open(blobUrl,'_blank')`）
- 复制图片（`navigator.clipboard.write([new ClipboardItem(...)])`）
- 系统分享（`navigator.share({files:[...]})`，支持时）
- 仍尝试下载
- 关闭

## 6. 测试

| 测试 | 覆盖 | 通过标准 |
| --- | --- | --- |
| `test-export-config.cjs` | 格式/尺寸/质量/背景/filename | 默认值、JPEG 白底、WebP 支持检测 |
| CDP PNG | 2048 透明 | PNG 解码成功，角落 alpha=0 |
| CDP JPEG | 白底 | 角落 RGB=255 |
| CDP WebP | 透明/质量 | 文件头 RIFF/WEBP，alpha 保留 |
| `file://` | 面板 | 出现 5 个按钮，至少新标签/复制可用 |
| 取消 Picker | 不渲染 | `state.exporting=false`，无错误 |
| 旧回归 | PNG 与预览一致 | 颜色/材质/文字一致 |

## 7. 风险

| 风险 | 缓解 | 兜底 |
| --- | --- | --- |
| Picker 需用户手势 | 点击时先取 handle | 下载/新标签 |
| 弹窗拦截 | 面板按钮点击时打开 | 面板内链接 |
| 剪贴板权限 | 捕获异常 | 新标签 |
| JPEG 黑底 | 先白底合成 | 默认 PNG |
| WebP 不支持 | 检测后禁用 | PNG |
| 4096 导出慢/内存 | 进度条、降级 | 2048 |

## 8. 文件级改动

| 文件 | 改动 |
| --- | --- |
| `index.html` | 导出面板（格式/尺寸/质量/背景/文件名）+ 保存通道按钮 |
| `js/exporter.js` | `exportImage(config)`；编码 PNG/JPEG/WebP；`saveBlob` 多通道 |
| `js/ui.js` | 面板显隐/回填/校验；导出中禁用 |
| `css/style.css` | 面板/模态样式 |

## 9. 验收

- 3 种格式都能生成可解码文件；
- JPEG 白底、PNG/WebP 透明；
- `file://` 下至少一种保存方式成功；
- 导出按钮不重复触发；
- 取消 Picker 不开始渲染；
- 状态栏显示保存方式/文件名/大小。

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-25 | 首版：3 格式 + 多通道保存 |
