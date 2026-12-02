# 角色责任边界与接口契约

- 上游：[`00-master.md`](./00-master.md)（唯一真源）
- 状态：待评审

---

## 1. 角色表

| 代号 | 负责 | 交付物 | **不负责** |
| --- | --- | --- | --- |
| **V**（视觉/材质） | 特征色提取、色相重排算法、渐变观感标定 | `scripts/build-feature-colors.cjs`、`js/text-materials.js` | 不改片元 GLSL、不碰 UI |
| **R**（渲染） | 文本片元 `ramp9`、uniform 契约、`main.js` 接线与清理 | `index.html#text-fragment-shader`、`js/shader.js`、`js/main.js` | 不定义色值、不做浮窗样式 |
| **I**（交互） | 悬浮参数窗 DOM/定位/绑定、删除同层全部按钮 | `js/text-float-panel.js`、`index.html` 面板部分、`js/ui.js` | 不改材质色值与片元 |
| **Q**（QA） | 测试矩阵落地、量化验收、回归 | `test-*.cjs` 四个新/改 | 不改产品代码（除测试内辅助） |
| **A**（主控） | 契约裁决、阶段门签字、文档同步 | `00-master.md`、`实施状态.md`、`README.md` | 不做具体实现 |

---

## 2. 接口契约（冻结后各自独立实现）

### 2.1 V → R（材质数据）

```ts
// js/text-materials.js 导出（V 负责生成，R 只消费）
NS.textMaterials = {
  TEXT_MATERIALS: TextMaterial[],   // 长度 7，顺序即 LUT 槽序
  STRIDE: 9,                        // ★ 由 5 改为 9
  LUT_W: 256,
  indexOf(id: string): number,      // 找不到返回 -1
  ramp5Js(t: number, stops: RGB01[]): RGB01,   // 保留（生成侧重采样用）
  ramp9Js(t: number, stops: RGB01[]): RGB01,   // ★ 新增（测试对照用）
  colorLutPixels(): { pixels: Uint8Array; res: 256; stride: 9 },
};
```

**冻结点**：`STRIDE === 9`、`TEXT_MATERIALS[i].blendMode ∈ {'luma','hue'}`。

### 2.2 R → I（uniform 契约）

```ts
// js/shader.js
createTextUniforms(): Record<string, any>   // ★ 保持 21 项，不新增 uMatStops
syncTextGradientUniforms(u, {
  matOn: boolean, halfPx: number, strength: number,
  contrast: number, bias: number, unlit: boolean, lightDir: [number, number],
}): void
```

**冻结点**：uniform 名与数量不变（D2 单一分支的收益）。

### 2.3 R → I（渲染器度量，浮窗定位依赖）

```ts
// js/renderer.js（已存在，本期不改）
getViewMetrics(): { left: number; top: number; D: number } | null
```

**契约**：`left/top` 是画布左上角在 `#canvas-wrap` 内的像素偏移；`D` 是画布边长（px）。
**I 的使用方式**：`screenX = m.left + rect.x * m.D`（与 `selection-overlay.js:applyEl` 同式）。

### 2.4 I → R（写入口，不得绕开）

```ts
handlers.onTextMaterialId(matId: string | null): void
handlers.onSetTextParam(layerId: string, key: string, val: any): void
```

**冻结点**：浮窗**只能**经这两个入口写参数；不得直改 `state` 或 `box`。

### 2.5 I → 全局（浮窗模块对外接口）

```ts
NS.textFloatPanel = {
  sync(state: any): void,   // 根据当前选中重建/定位/隐藏
  hide(): void,
  isOpen(): boolean,
};
```

---

## 3. 评审门

| 门 | 时机 | 必须通过 | 签字人 |
| --- | --- | --- | --- |
| G-0 | 开工前 | 本文件 §2 接口全部冻结、无 TODO | A |
| G-1 | P0 完成 | `STRIDE=9` 改动后全量测试仍 ≥82 绿 | A + Q |
| G-2 | P1 完成 | 分册 01 的 A1–A8 全过 | V + Q |
| G-3 | P2 完成 | 分册 02 的 B1–B8 全过 + 性能 P95 达标 | I + Q |
| G-4 | P3 完成 | 分册 03 的 C1–C6 全过 + 真机目视 | A + Q |

---

## 4. 交接清单

| 从 | 到 | 交接物 | 验收标准 |
| --- | --- | --- | --- |
| V → R | 材质表 | `js/text-materials.js` 重新生成 + `--check` 通过 | `stops.length` 按 DEFS 顺序为 **`[5,5,5,5,9,9,5]`**（铜/银/金/木纹=5，钻石/幻彩=9，铂金=5） |
| R → I | 浮窗可用的度量 | `getViewMetrics()` 返回值实测一次（容器 1200×800 时 D>0） | 打印值写入交接记录 |
| I → Q | 浮窗 DOM | `#text-float-panel` 可在浏览器断言到 | `dataset.boxId` 随选中变化 |
| Q → A | 验收报告 | 每条 S/B/C 判据的实测输出 | 数字，不是"通过" |

---

## 5. 冲突解决

| 冲突类型 | 裁决 |
| --- | --- |
| 数据契约（字段/语义） | **以 `00-master.md` §3 为准**，分册只能补充 |
| 视觉观感 vs 性能预算 | **先保性能底线**（P95 超标即判失败），再调观感 |
| 实现路线分歧 | 写 1 页 ADR：背景 / 选项 / 决定 / 代价，由 A 裁决 |

---

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-03 | 初版：5 角色、5 组接口契约、4 道评审门、交接清单 |
