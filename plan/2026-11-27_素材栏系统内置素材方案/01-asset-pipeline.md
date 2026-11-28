# 01 · 素材资产管线（离线转 SVG + manifest）

> 文档状态：v0.1 草案（可评审）
> 定位：承接总册第 4.1/5.2 章的资产管线可实现投影
> 范围：只定义构建脚本、类别映射、质检门、manifest 契约、性能预算与验收；**本文件不改任何应用代码**
> 与总册关系：总册第 3 章字段的唯一可实现映射，字段语义以总册为准

## 0. 结论先行

1. 新增单文件脚本 `scripts/build-materials.cjs`，`require('../server/ai/vectorize')` 复用现有 `run()`，一次命令生成 117 个 SVG + `materials/manifest.json`。
2. 默认转 svg 参数固定为 `preset='clean'` + `autoThreshold=true` + `invert=false`（总册 D3），全部走 Otsu 自动阈值，不逐图人工调参。
3. 输出目录 `materials/<catId>/<itemId>.svg` 全 ASCII；中文显示名与类别标签只存在于 manifest（总册 D4）。
4. 质检门：`paths=0` 剔除；`bytes>800KB` 或 `paths>5000` 只标注不计失败（总册 S3）。
5. 脚本幂等：两次运行产出字节级一致（确定性：固定遍历序 + 固定哈希 id + 固定时间戳策略见下）。

## 1. 现状基线

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 转 svg 能力 | `run(buffer,opts)` 已实现灰度/Otsu/反相/预设/vtracer/viewBox 补全 | `server/ai/vectorize.js:105` | 无离线批处理入口 |
| 依赖 | pngjs / jpeg-js / @visioncortex/vtracer 已装 | `server/package.json:11-13` | 需从 `scripts/` 正确解析 |
| 跨目录 require 先例 | `mat-stats.cjs` 用回退路径 require pngjs | `scripts/mat-stats.cjs:24-27` | 证明 `../server/node_modules` 可达 |
| 源图 | 10 类 117 个（116 png + 1 jpg），156.14MB | `图片/素材/**` | 彩色伪 3D，需灰度二值化 |
| 静态托管 | 根目录静态服务，`server` 与 `.` 前缀被屏蔽 | `server/server.js:301-314` | `materials/` 为普通目录，可直接托管 |

## 2. 数据模型（映射表）

类别映射（**唯一真源**，硬编码在脚本 `CATEGORIES` 常量）：

| 源目录（图片/素材/…） | category.id | category.label | order | 源图数 |
| --- | --- | --- | --- | --- |
| `一书籍类` | `books` | `书籍类` | 1 | 11 |
| `二书写类工具` | `writing` | `书写类工具` | 2 | 6 |
| `三灯、光、思考意象类` | `light` | `灯、光、思考意象类` | 3 | 13 |
| `四知识、科技、数据类` | `knowledge` | `知识、科技、数据类` | 4 | 17 |
| `五植物成长意象` | `plant` | `植物成长意象` | 5 | 15 |
| `六飞鸟与奋进动物意象` | `animal` | `飞鸟与奋进动物意象` | 6 | 8 |
| `七荣誉、奖章、仪式类` | `honor` | `荣誉、奖章、仪式类` | 7 | 17 |
| `八人文&警务特色元素` | `police` | `人文 & 警务特色元素` | 8 | 14 |
| `九时间、勤勉意象` | `time` | `时间、勤勉意象` | 9 | 6 |
| `十装饰辅助纹样` | `decor` | `装饰辅助纹样` | 10 | 10 |

> `order` 直接写死，**不解析**中文数字（`一…十`）——解析脆弱且无必要；显式表可评审、可扩展。

`item.id` 生成规则：`<category.id>-<hash8>`，其中 `hash8 = md5(相对源路径).slice(0,8)`（hex 小写）。理由：中文文件名无法安全做 slug；哈希对路径稳定、117 条 8 位 hex 碰撞概率可忽略；文件名增删不影响既有条目 id（与「按序号」方案相比更稳）。

`item.name`：源文件名去掉扩展名（如 `书-单本`、`齿轮扳手-工业风`），保留中文原样。

## 3. 关键流程

### 3.1 主流程（步骤表）

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| 1 | 定位源目录 | `SRC = path.resolve(__dirname,'..','图片','素材')` | 不存在 → `console.error` + `exit(2)` |
| 2 | 扫描分组 | 递归列 `*.png/*.jpg/*.jpeg`，按直接父目录名分组 | 目录非 `CATEGORIES` 已知项 → warn + 跳过 |
| 3 | 排序 | 类别按 `order` 升序；类内素材按 `item.id` 升序 | 保证确定性 |
| 4 | 转 SVG | `run(buf,{preset:'clean',autoThreshold:true,invert:false})` | 抛错（解码失败）→ 记 skipped + 继续 |
| 5 | 质检 | `paths>0`；超预算计 outliers | `paths===0` → skipped（不落盘） |
| 6 | 落盘 | `mkdir -p materials/<catId>`，写 `<id>.svg` | 写失败 → skipped + 继续 |
| 7 | 汇总 | 累计 total/skipped/totalBytes/outliers | — |
| 8 | 写 manifest | `JSON.stringify(manifest,null,2)` | 失败 → `exit(1)` |

### 3.2 阈值/参数表

| 参数 | 值 | 来源 |
| --- | --- | --- |
| preset | `clean` | 总册 D3 |
| autoThreshold | `true` | Otsu，`vectorize.js:59` |
| invert | `false` | 透明→白、对象→深，无需反相 |
| MAX_BYTES | 800000（800KB） | 总册 S3 |
| MAX_PATHS | 5000 | 总册 S3 |
| hash 长度 | 8（hex） | 本册 2 节 |

### 3.3 幂等与时间戳

manifest 的 `generatedAt` 若用 `Date.now()` 会破坏幂等。**决策**：默认 `generatedAt` 取源目录最新 mtime 的 ISO 字符串；可选 `--now` 标志强制用当前时间（用于「确实有内容变化」时打新时间戳）。这样「源图未变则两次跑产出字节级一致」，满足总册第 6 章幂等验收。

## 4. 文件级改动清单

### 新增文件

| 文件 | 核心 API | 说明 |
| --- | --- | --- |
| `scripts/build-materials.cjs` | `main(argv)` → exit code 0/1/2 | 唯一编辑入口 |
| `materials/manifest.json` | `MaterialManifest`（总册 3.1） | 生成产物 |
| `materials/<catId>/<itemId>.svg` ×117 | — | 生成产物 |
| `test/test-materials.cjs` | 校验 manifest↔磁盘一致性 | QA 用 |

### 现有文件改动

| 文件 | 改动 | 风险 |
| --- | --- | --- |
| 无 | 资产管线不动任何现有代码 | 零风险（纯新增 + 只读复用 `run()`） |

## 5. 性能与内存预算

| 场景 | P50 | P95 | 测量点 | 说明 |
| --- | --- | --- | --- | --- |
| 单图矢量化 | < 1s | < 3s | `run()` 计时（`vectorize.js` 已返回 `ms`） | 源图 0.5–2MB，vtracer WASM |
| 全量 117 图 | < 3min | < 6min | 脚本总耗时 | 一次性离线，可接受 |
| 峰值内存 | < 512MB | — | 单图 buffer + 灰度数组 | 逐图处理，不累积 |

## 6. 迁移与兼容

- 源图 `图片/素材/**` **保持原位不动**，只读不改（`item.source` 记相对路径）。
- `齿轮扳手-工业风.jpg` 已有手工 `svg/齿轮扳手-工业风.svg`，本次照常纳入 `materials/knowledge/*.svg`，与手工版并存、互不影响（路径不同）。
- 生成目录 `materials/` 提交进 git（`.gitignore` 未忽略）；源图 156MB 是否入库沿用现状（`.gitignore` 现仅忽略 `.superpowers/`、`.tmp/`）。

## 7. 验收与风险

### 验收

| 编号 | 断言 |
| --- | --- |
| A1 | `node scripts/build-materials.cjs` 退出码 0；stdout 输出「total=117 skipped=0」 |
| A2 | `materials/manifest.json` 解析为 `MaterialManifest`，`version===1` |
| A3 | 每个 `.svg` 含 `<svg` 且含 `viewBox=` |
| A4 | `paths>0` 对全部条目成立；`outliers ≤ 5` |
| A5 | 连跑两次，`manifest.json` 字节级一致（幂等） |

### 风险

| 风险 | 缓解 | 兜底 |
| --- | --- | --- |
| 彩色源图噪声多（总册 R1） | `clean` 预设 + 质检门 | 超限项手动调参重跑 |
| 单图解码失败 | 逐图 try/catch 记 skipped | 报告具体失败路径，人工判断 |
| 依赖解析失败 | `require('../server/ai/vectorize')` 已验证 | 回退 `require(path.join(__dirname,'..','server','ai','vectorize'))` |

## 8. 待主控确认

- Q1（搜索）、Q2（屏蔽源图）、Q4（缩略图底色）见总册「待确认」；本册默认按总册默认值执行。

## 附：与现有代码的对接锚点（速查）

| 锚点 | 位置 |
| --- | --- |
| `run(buffer, opts)` | `server/ai/vectorize.js:105` |
| `PRESETS.clean` | `server/ai/vectorize.js:19` |
| `ensureViewBox` | `server/ai/vectorize.js:163` |
| 跨目录 require 先例 | `scripts/mat-stats.cjs:24-27` |
| 静态托管（产物可访问性依据） | `server/server.js:301-314` |

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v0.1 | 2026-11-27 | 初稿 |
