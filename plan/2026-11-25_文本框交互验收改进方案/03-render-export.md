# 03 · 渲染与导出分册：拖拽丢层、导出安全拦截

> 承接总册 §4（#5/#12）与 §3.3/§3.4
> 只做设计，不改代码。

## 1. 拖拽时其他文本层随机消失（#5）

### 1.1 现象

【事实】按住当前层文本框拖动时，其他图层的文本框偶发消失；取消拖动又出现。

### 1.2 根因

【事实】`main.js:1102-1106`（拖动开始）与 `main.js:1346-1349`（手势开始）调用：

```js
NS.renderer.setPreviewBox(b, bm);
previewBoxId = b.id;
rebuildAtlas(b.id);          // 只传 box.id
```

`rebuildAtlas` → `compositeAtlas(..., { excludeBoxId })`，而 `text-bake.js:480`：

```js
if (opts.excludeBoxId && b.id === opts.excludeBoxId) continue;
```

**只比较 `box.id`**。框 id 在层内唯一（`b1`, `b2`），跨层不唯一；两层各有 `b1` 时，拖 A 层 `b1` 会同时排除 B 层 `b1`，表现为 B 层文字消失。取消拖动后 `exclude` 移除，又出现。

同一个问题也存在于：
- `previewBoxId = b.id`（`main.js:1105/1348`）——`updateBoxGesture` 用 `previewBoxId === b.id` 判断，跨层同 id 会误判；
- `atlasSig` 的 `excludeBoxId` 前缀（`text-bake.js:571`）——两个层同 id 的签名字符串相同。

### 1.3 修复

【决策】所有排除/预览键改为 `BoxKey = layerId + ':' + boxId`：

```ts
interface ExcludeSpec { layerId: string; boxId: string }
```

改动：

| 文件 | 改动 |
| --- | --- |
| `text-bake.js` | `opts.exclude = {layerId,boxId}`；条件 `l.id===exclude.layerId && b.id===exclude.boxId`；`sig` 用 `exclude.layerId+':'+exclude.boxId` |
| `main.js` | `rebuildAtlas(exclude)` 接收 `{layerId,boxId}`；`beginBoxGesture` 传 `{layerId:l.id, boxId:b.id}`；`updateBoxGesture` 用 `previewKey` 比较 |
| `renderer.js` | `previewKey` 或 `previewLayerId + previewBoxId`；`setPreviewBox(box, bm)` 不需要改，调用方维护 key |
| `text-bake` 测试 | 新增两层同 `b1` 用例 |

### 1.4 回归测试

`test-text-bake-v3.cjs` 新增：

```js
const layers = [layer({id:'A',boxes:[box('b1')]}), layer({id:'B',boxes:[box('b1')]})];
const atlas = T.compositeAtlas(layers, baked, 256, {
  exclude: { layerId:'A', boxId:'b1' }
});
// A 的 b1 alpha 为 0；B 的 b1 alpha > 0
```

浏览器 CDP：
1. 建两层，各加一个框，内容不同；
2. 记录两层可见 alpha；
3. 拖 A 层框；
4. 断言 B 层 alpha > 0；
5. 取消/松手后再断言。

### 1.5 验收

- 两层同 `b1` 拖动时，B 层始终可见（截图/alpha 断言）。
- 松手/取消后 A 层恢复，无残留排除。
- 多框同层拖动只隐藏当前框（预览通道）。

## 2. 导出被安全拦截（#12）

### 2.1 现象

【事实】`exporter.js:30-38`：

```js
const a = document.createElement('a');
a.href = URL.createObjectURL(blob);
a.download = name;
document.body.appendChild(a);
a.click();
```

在 `file://` 下 Chrome 会拦截自动下载（“已阻止下载/安全拦截”），且没有提示/兜底。

### 2.2 决策

【决策】导出结果 `Blob` 后走三级保存：

```
1) File System Access: window.showSaveFilePicker
2) file:// 或无 Picker: 新标签打开 + 复制到剪贴板 + 手动下载
3) http(s) 正常: a.download
```

#### 2.2.1 Picker（优先）

- 必须在 **export 按钮点击的同步栈**里调用 `showSaveFilePicker`，否则用户手势失效。
- 点击导出时先 `try { handle = await showSaveFilePicker({suggestedName, types}) }`；用户取消则中止，不开始渲染。
- 导出完成后 `handle.createWritable()` 写入；失败回退。
- `file://` 下 Chrome 通常不提供 Picker；检测 `typeof window.showSaveFilePicker === 'function'` 且 `location.protocol !== 'file:'`。

#### 2.2.2 新标签/复制（file:// 兜底）

新增 `#export-fallback` 模态：

- 标题「浏览器阻止了自动下载」；
- 预览 `<img src=blobUrl>`；
- 按钮：
  - **在新标签页打开**：`window.open(blobUrl, '_blank', 'noopener')`；用户右键另存。
  - **复制图片**：`navigator.clipboard.write([new ClipboardItem({'image/png': blob})])`（检测 API/权限）。
  - **尝试下载**：再走一次 `a.download`，失败则提示。
  - **关闭**。
- 文案说明：`file://` 的安全策略；也可用 `python -m http.server` 本地打开。

#### 2.2.3 正常 http(s)

- 保留 `a.download`；若 500ms 内无下载开始（无法可靠检测），仍显示“如未开始下载，请用新标签打开”。
- `URL.revokeObjectURL` 延迟 60s（给新标签/复制留时间）。

### 2.3 接口

```ts
interface SaveResult { ok: boolean; method: 'picker'|'download'|'tab'|'clipboard'; error?: string }
async function saveBlob(blob: Blob, name: string): Promise<SaveResult>
```

`exportPng` 只负责渲染和调用 `saveBlob`；保存策略独立可测。

### 2.4 验收

- `file://` 下点导出：出现兜底模态，至少一种方式能保存 PNG。
- `http://localhost` 下点导出：正常下载，或不出现拦截。
- 取消 Picker 不开始导出、不报错。
- 导出 2048 PNG 与预览一致（颜色/材质/文字）。
- 无网络、无服务端依赖。

## 3. 实施顺序

1. 先修 #5（排除键）——否则后续拖拽/预览测试都会被“丢层”干扰。
2. 再做导出兜底（独立，不阻塞交互）。
3. 回归：`test-text-bake-v3`、`test-text-cache`、`test-history`；CDP 两层拖拽；`file://` 导出。

## 4. 风险

| 风险 | 触发 | 缓解 | 兜底 |
| --- | --- | --- | --- |
| Picker 不可用 | file:// / 旧浏览器 | feature detect | 新标签 |
| 剪贴板权限拒绝 | 非安全上下文 | 捕获异常 | 新标签/下载 |
| `window.open` 被弹窗拦截 | 非用户手势 | 在点击回调内打开 | 模态里的链接 |
| 预览 key 改动遗漏 | update/end 路径 | 统一 `previewKey` | 关闭预览走全量合成 |

## 5. 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-25 | 首版：排除键修复、预览 key、导出三级兜底 |
