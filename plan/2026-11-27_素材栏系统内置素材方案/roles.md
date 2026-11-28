# 多角色分工与接口契约

> 目的：让方案变成可并行、可评审、可交接的角色产物。
> 数据契约唯一真源 = 总册第 3 章 `materials/manifest.json`。

## 1. 角色与交付物

| 角色 | 代号 | 负责 | 交付物 | 不负责 |
| --- | --- | --- | --- | --- |
| 主控/架构 | ARCH | 决策、数据契约、阶段门 | `00-master.md`、评审结论 | 不写具体实现 |
| 资产管线工程师 | PIPE | 构建脚本 + 质检 + manifest | `scripts/build-materials.cjs`、`materials/**` | 不改前端 UI/渲染 |
| 前端工程师 | FE | 素材栏 UI + 预览 + 载入 + 状态扩展 | `js/materials-library.js`、`index.html`、`css/style.css`、`js/main.js`、`js/help.js` | 不改转 svg 算法 |
| QA | QA | 测试 + 回归 + 性能验收 | `test/test-materials.cjs`、冒烟脚本、验收报告 | 不改产品代码 |

## 2. 接口契约（先冻结，再并行）

### 2.1 PIPE → FE（上游输出）

```ts
// 文件产物
materials/manifest.json          : MaterialManifest        // 总册 3.1
materials/<catId>/<itemId>.svg   : string (image/svg+xml)  // 均含 <svg> + viewBox
// 保证：version===1；item.svg 与磁盘一一对应；total===成功数
```

FE 消费规则：只读 manifest 字段；字段语义以总册第 3 章为准，PIPE 不得改语义。

### 2.2 FE → 主控载入链路（下游消费）

```ts
handlers.onFile(
  svgText: string,                // 完整 SVG 文本（fetch 得到）
  name: string,                   // item.name（中文显示名）
  source: 'builtin-material',     // 新增枚举
  meta: {                         // 通用元数据（第 4 参）
    categoryId: string,           // = category.id
    materialId: string,           // = item.id
    name: string                  // = item.name
  }
)
// 下游：main.js loadSvg(text, name, source, meta) 按 source 分流写 aiMeta / materialMeta
```

### 2.3 ARCH → QA（验收口径）

- 验收编号 S1–S7（总册 1.3）、A1–A5（01 册 7）、B1–B6（02 册 7）为唯一判定依据。
- 性能口径：第 7 章（总册）与各分册第 5 章一致，单位 ms / KB / path 数。

## 3. 评审门

| 门 | 时点 | 通过条件 | 责任人 |
| --- | --- | --- | --- |
| 契约冻结 | 开工前 | manifest 字段、`onFile` 4 参语义、枚举值无异议 | ARCH |
| G-P0 | 资产完成 | S1–S4、A1–A5 | ARCH |
| G-P1 | 骨架完成 | S5/S6、B1–B4 | ARCH |
| G-P2 | 精修完成 | 性能预算、B5 | ARCH |
| G-P3 | 闭环 | S7、B6、测试全绿 | ARCH + QA |

## 4. 冲突解决

- 数据契约冲突 → 以总册第 3 章为准。
- 视觉 vs 性能冲突 → 先保性能底线（缩略图懒加载 + 单次只载一个）。
- 实现分歧 → 写 1 页 ADR（背景/选项/决定/代价），交由 ARCH 裁定。

## 5. 交接清单

- [ ] PIPE：`build-materials.cjs` 可重复运行、退出码语义明确、manifest 字段齐全、outliers 有清单。
- [ ] FE：`materials-library.js` 挂 `NS.materialLibrary`、`init` 幂等（重复 init 不重影）、失败态齐备。
- [ ] QA：`test-materials.cjs` 可独立跑、断言与验收编号一一对应。
- [ ] ARCH：阶段门结论、待确认项（Q1–Q4）拍板。

## 6. 并行与依赖

```
PIPE (build-materials.cjs + manifest)  ──┐
                                          ├──► FE (materials-library.js 消费 manifest)
ARCH (契约冻结: manifest schema + onFile) ─┘        │
                                                     ├──► QA (test-materials.cjs + 冒烟)
FE (index.html/css/main.js/help.js) ─────────────────┘
```

> 关键路径：ARCH 先冻结契约（manifest 字段 + `onFile` 第 4 参语义）→ PIPE 与 FE 即可并行（FE 用 mock manifest 先开发 UI），QA 在 P1 后可介入。

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-11-27 | 初稿 |
