# 角色与分工（roles.md）

- 版本：v1.0 / 2026-12-02
- 适用：本方案全部阶段（S1–S3）

---

## 1. 角色表

| 代号 | 负责 | 交付物 | **不负责**（越界即打回） |
| --- | --- | --- | --- |
| **R · 渲染** | `matInherit()` 实参修复、注释清理 | `index.html`（片元着色器）、`js/shader.js` 注释 | 不改 `texelToMat` 解包位序、不改 LUT 格式、不改 `PRESETS` 数值 |
| **Q · QA** | 跨语言 LUT 契约测试 | `test-material-lut.cjs`（新） | 不改业务代码（发现问题写任务卡） |
| **P · 产品** | 真机目视验收、判定「材质是否恢复」 | 分册 03 的判定记录表 | 不改代码 |
| **A · 架构** | 契约仲裁、Q1 决策、阶段门 | 本目录文档 | 不直接改代码 |

---

## 2. 接口契约

### 2.1 R → Q

```glsl
// R 保证：着色器中 texelToMat 的 metalFill 实参只有两种取值
matShape()    : uLineMetalFill
matRegion(s)  : uLineMetalFill
matInherit()  : uLineMetalFill      // 本次修复
matColorize() : 0.0                 // 唯一豁免

// R 不保证（Q 不得据此断言）：uLineMetalFill 的具体数值（由 shader.js 按墨线半宽动态算）
```

```js
// Q 可以依赖的稳定导出
NS.regionize.LUT_STRIDE        // 5
NS.regionize.LUT_INHERIT_SLOT  // 7
NS.regionize.LUT_COLORIZE_SLOT // 8
NS.regionize._test.writeLutSlot(px, slot, mat)
NS.materials.PRESETS / KEYS
```

### 2.2 Q → R / P

```js
// Q 保证：test-material-lut.cjs 能独立跑通，不依赖浏览器与网络
// P 保证：验收记录表逐项填写 PASS/FAIL + 备注
```

---

## 3. 评审门

| 门 | 必须通过 | 阻断条件 | 签字人 |
| --- | --- | --- | --- |
| G0 | Q1 有结论（文本层是否享受补光） | Q1 未定 | A |
| G1 · S1 | `test-shader-syntax.cjs`、`test-glsl-webgl1.cjs`、`test-glsl-semantics.cjs` 全绿 | 任一编译失败 | R |
| G2 · S2 | `test-material-lut.cjs` 全绿（往返 ≥102 条 + 调用点 6 条） | 存在字面量 metalFill | Q |
| G3 · S3 | 分册 03 判定表全部 PASS | 任一 FAIL 且非已知豁免 | P |

---

## 4. 交接清单

- [ ] 改动文件清单与任务卡一致
- [ ] 过期注释已**删除**（不是注释掉）
- [ ] `test-material-lut.cjs` 在**修复前**的代码上必须 FAIL（反向验证）、修复后 PASS
- [ ] `git diff` 无调试残留
- [ ] 分册 03 判定表已填

---

## 5. 冲突解决

| 冲突 | 裁决 |
| --- | --- |
| 总册与分册字段语义冲突 | 以总册 §3 为准 |
| 「文本层该不该有补光」分歧 | 按 Q1 结论；未定则默认享受（与图案同源） |
| 视觉与性能冲突 | 本次无性能代价，直接按视觉 |
| 实现分歧 | 写 1 页 ADR 存入 `adr/` |

---

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-02 | 初稿 |
