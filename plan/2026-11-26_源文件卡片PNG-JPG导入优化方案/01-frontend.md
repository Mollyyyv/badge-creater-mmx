# 01 · 前端（「源文件」卡 PNG/JPG 导入与装载）

> 文档状态：v1.0 草案（可评审）
> 定位：承接总册第 5.1/5.2/5.5 章的前端可实现投影
> 范围：只定义前端改动、接口、函数签名、文件级改动、验收；**本文件不改任何应用代码**
> 与总册关系：总册第 3 章字段的唯一前端映射

## 0. 结论先行

1. 前端只做两件事：**分流位图文件**、**复用文生图矢量化弹窗**；装载仍走 `handlers.onFile`，不改渲染下半段。
2. 把 `ai.js` 的矢量化弹窗抽成 `openVectorizeCore`，文生图与新导入共用一个弹窗壳。
3. 所有位图分支集中在 `ui.js` 的 `readFile` 与 `ai.js` 新增的 `importRasterImage` 两处，其余零散改动只碰文案/`accept`/help。

## 1. 现状基线

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 文件读取 | 一律 `readAsText` | `js/ui.js:1104 readFile` | PNG/JPG 被当 SVG 解析失败 |
| 拖拽入口 | 3 处：dropzone/input/整窗 | `js/ui.js:2295-2326` | `accept` 只认 svg，文案只说 SVG |
| 矢量化弹窗 | 依赖 `result.id`(imageId) | `js/ai.js:409 openVectorize` | 本地文件无 id，无法复用 |
| 装载 | `handlers.onFile(text,name,source,aiMeta)` | `js/main.js:2194` | 签名够用，仅缺位图 source 标记 |
| 来源显示 | 二值枚举 | `js/ui.js:1196 sourceName` | 缺 `raster-import` 文案 |

## 2. 数据模型（前端）

### 2.1 文件分流判定

```js
// ui.js
const RASTER_MIME = { 'image/png': 1, 'image/jpeg': 1, 'image/jpg': 1 };
function isRaster(f) {
  if (RASTER_MIME[f.type]) return true;
  return /\.(png|jpe?g)$/i.test(f.name || '');
}
```

### 2.2 读字节

```js
function readImageFile(f) {
  const r = new FileReader();
  r.onload = () => {
    const bytes = new Uint8Array(r.result);
    if (bytes.length > 18 * 1024 * 1024) { toast('图片超过 18MB，请压缩后再导入', 'warn'); return; }
    if (!sniffLocal(bytes)) { toast('不支持的格式（仅 PNG/JPG）', 'warn'); return; }
    NS.ai.importRasterImage(bytes, f.type || mimeFromName(f.name), f.name);
  };
  r.onerror = () => toast('读取文件失败', 'err');
  r.readAsArrayBuffer(f);
}

// 与后端 sniff 对齐的前端魔数预筛（可选，降低错误请求量）
// PNG: 89 50 4E 47 ; JPEG: FF D8 FF
```

### 2.3 字段映射（总册 3.4）

| 总册字段 | 前端来源 | 规则 |
| --- | --- | --- |
| `name` | `f.name` 去扩展名 + `.svg` | `logo.png` → `logo.svg` |
| `source` | 字面量 `'raster-import'` | 与 `'local-upload'`/`'ai-generate'` 并列 |
| `aiMeta` | `null` | 位图无 AI 字段 |

## 3. 关键流程

### 3.1 `readFile` 分流流程

| 步骤 | 做什么 | 实现要点 | 失败降级 |
| --- | --- | --- | --- |
| 1 | `isRaster(f)` | MIME 或扩展名命中 | 否 → 原 `readAsText` |
| 2 | `readImageFile(f)` | 读字节 + 18MB 拦截 | 超限 → toast，不请求 |
| 3 | `NS.ai.importRasterImage(...)` | 打开弹窗 | 后端无门 → 弹窗状态行报错 |

### 3.2 弹窗复用流程（`openVectorizeCore` 抽取）

| 步骤 | 做什么 | 实现要点 | 失败降级 |
| --- | --- | --- | --- |
| 1 | 构建弹窗 | 原 `openVectorize` 的 DOM 构建整段抽出 | 无 |
| 2 | 注入 `request(ctx)` | 文生图：`POST imageId`；位图：`POST mime+data` | abort/防抖逻辑共用 |
| 3 | 注入 `onConfirm(svg)` | 文生图：`onFile(...,'ai-generate',aiMeta)`；位图：`onFile(...,'raster-import',null)` | `loading` 时禁用确认 |

### 3.3 阈值表（沿用现有）

| 控件 | 范围 | 默认 | 约束 |
| --- | --- | --- | --- |
| 阈值滑块 | 1..254 | 自动(禁用) | 手动时 clamp |
| 反相 | bool | false | 即时重请求 |
| 预设 | line/clean | line | 切换触发重请求 |

## 4. 文件级改动清单

### 现有文件

| 文件 | 改动 | 函数签名 | 风险 |
| --- | --- | --- | --- |
| `js/ui.js` | `readFile` 分流；新增 `readImageFile`/`isRaster`/`sniffLocal`；`sourceName` 加分支 | `readFile(f)`, `readImageFile(f)` | 低（隔离分支） |
| `js/ui.js` | 三处拖拽 + `accept` 与文案 | — | 低 |
| `js/ai.js` | 抽 `openVectorizeCore`；新增 `importRasterImage`/`requestRasterVectorize` | `NS.ai.importRasterImage(bytes,mime,name)` | 中（改弹窗构建） |
| `index.html` | dropzone 文案、`file-input accept`、drop-overlay 文案 | — | 低 |
| `js/help.js` | `source` 帮助三条补 PNG/JPG | — | 低 |

### 新增文件

| 文件 | 核心 API | 说明 |
| --- | --- | --- |
| （无，改动均在现有文件内） | — | 前端零新增文件 |

## 5. 性能与内存预算

| 场景 | 预算 | 降级档位 |
| --- | --- | --- |
| 读字节 | `readAsArrayBuffer` 一次性，18MB 上限 | >18MB 本地拦截，不转 base64 |
| base64 编码 | `bytesToBase64` 分块（`String.fromCharCode`+`btoa` 用分块避免栈溢出） | 大数组分 0x8000 块 |
| 弹窗预览 | `dataUrl(svg)` 复用 ai.js | svg 过大时仍可预览（浏览器内联 svg） |

## 6. 迁移与兼容

- SVG/文本旧路径：完全不动，`isRaster` 返回 false 时走原函数。
- 旧快照 `source` 仍是 `'local-upload'`/`'ai-generate'`，序列化/反序列化无需迁移；新 `'raster-import'` 是新增枚举值，`sourceName` 加分支即兼容。
- `aiMeta` 为 null 时，快照 AI 段已由 `buildSnapshotRows` 的 `if (ai)` 守卫跳过，天然兼容。

## 7. 验收与风险

### 7.1 验收（可测）

1. 拖 PNG → 命中 `importRasterImage`（console 断点或日志）。
2. 拖 SVG → 行为与改前字节级一致（`sourceName` 仍显示原值）。
3. 确认位图后：`state.svgName === 'logo.svg'`、`state.svgSource === 'raster-import'`。
4. `> 18MB` 文件：toast「超过 18MB」，无任何网络请求（Network 面板空）。
5. 快照面板「素材来源」显示「本地位图导入」。

### 7.2 风险表

| 编号 | 风险 | P | I | 分数 | 缓解 | Owner |
| --- | --- | --- | --- | --- | --- | --- |
| F1 | 抽弹窗导致文生图回归 | 中 | 高 | 6 | 文生图入口仍走 `openVectorize` 旧签名兼容层 | 前端 |
| F2 | base64 客户端内存峰值 | 低 | 中 | 2 | 18MB 拦截 + 分块编码 | 前端 |

## 8. 待主控确认

- 无未决项。位图 confirm 是否复用「AI 生成线稿.svg」命名风格已由总册 3.4 锁定为「原名.svg」。

## 附：对接锚点速查

| 锚点 | 位置 |
| --- | --- |
| `readFile` | `js/ui.js:1104` |
| 拖拽 dropzone | `js/ui.js:2295-2309` |
| 整窗拖拽 | `js/ui.js:2311-2326` |
| `openVectorize` | `js/ai.js:409` |
| `onFile` | `js/main.js:2194` |
| `sourceName` | `js/ui.js:1196` |
| dropzone DOM | `index.html:855-861` |
| drop-overlay | `index.html:1367` |
| help `source` | `js/help.js:11` |

> 变更记录：v1.0 初稿（2026-11-26）。
