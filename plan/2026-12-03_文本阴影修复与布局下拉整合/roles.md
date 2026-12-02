# 角色分工与接口契约

- 状态：待评审

---

## 1. 角色表

| 代号 | 负责 | 交付物 | **不负责** |
| --- | --- | --- | --- |
| **R**（渲染） | 阴影公式（`project` / 片元 `shadowMask`）、下拉分流逻辑、`ui.js` 清理 | `js/text-shadow.js`、`index.html` 片元、`js/ui.js`、`js/main.js` | 不改控件外观 |
| **I**（交互） | 阴影控件量程与死控件删除、布局下拉 HTML | `index.html` 面板部分 | 不改渲染公式 |
| **Q**（QA） | 测试改造与新增、量化验收 | `test-text-shadow.cjs`、`test-text-layout-select.cjs` | 不改产品代码 |
| **A**（主控） | 契约裁决、阶段门、文档 | `00-master.md`、`README.md`、`实施状态.md` | 不做实现 |

---

## 2. 接口契约（冻结后各自独立）

### 2.1 R 内部：`NS.textShadow`

```ts
NS.textShadow = {
  CONST: {
    maxDistPx: 48,      // 默认
    maxDistCap: 120,    // ★ UI 量程必须与此一致
    alphaDefault: 0.55,
    alphaCap: 0.8,
    grayDefault: [0.45, 0.45, 0.45],
    ratioToPx: 80,      // 旧字段迁移
  },

  params(shadowState): {
    on: boolean;
    maxDistPx: number;              // 0..120
    alpha: number;                  // 0..0.8
    color: [number, number, number];
    offsetUv: [number, number];
  },

  /**
   * ★ 签名变更：只求方向，不再返回 distUv
   * distUv 由调用方算：maxDistPx / 2048
   */
  project(lightDir: number[]): { dirUv: [number, number] },

  azElOf(lightDir): { azimuth: number; elevation: number },
};
```

**冻结点**：`project` 只返回 `{dirUv}`；`distUv` 不再由它产生。

### 2.2 R ↔ 片元：阴影 uniform

```glsl
// 片元 shadowMask 内
uniform float uTextShadowMaxDist;   // px@2048；语义不变，但**不再**乘 cos(仰角)
// 距离公式：distUv = uTextShadowMaxDist / 2048.0
```

**冻结点**：uniform 名与数量不变（仍是 21 项），只改计算式。

### 2.3 I 内部：下拉值格式

```ts
// #sel-text-layout 的 option value 必须带前缀
'preset:<presetId>'   // 6 项，选中 = 新建图层
'layout:<kind>'       // 5 项，选中 = 改当前框 layoutMode
```

**冻结点**：任何新增项必须遵守前缀约定；无前缀值由监听器忽略。

### 2.4 I → Q：DOM 契约

```ts
'#text-shadow-len'      : min=0 max=120 step=1 value=48
'#text-shadow-len-num'  : min=0 max=120 step=1 value=48
'#text-shadow-blur'     : 不存在
'#chk-text-shadow-light': 不存在
'#sel-text-layout'      : 恰 11 个 option，2 个 optgroup
'#layout-chips'         : 不存在
'#text-orient-chips'    : 仍存在（不得误删）
```

---

## 3. 评审门

| 门 | 时机 | 必须通过 | 签字人 |
| --- | --- | --- | --- |
| G-0 | 开工前 | §2 接口冻结、无 TODO | A |
| G-1 | P1 完成 | S1–S5 全过（阴影在顶光下仍可见） | R + Q |
| G-2 | P2 完成 | S6/S7 全过 + R3 已缓解 | I + Q |
| G-3 | P3 完成 | S8 全过 + 真机目视 | A + Q |

---

## 4. 交接清单

| 从 | 到 | 交接物 | 验收 |
| --- | --- | --- | --- |
| I → R | 量程与 DOM | §2.4 全部成立 | 静态断言 |
| R → Q | 新 `project` 签名 | 单测可调用，返回 `{dirUv}` | A1/A2/A3 全绿 |
| I → Q | 11 项下拉 | 11 个 option、2 个 optgroup | B1–B3 全绿 |
| Q → A | 验收报告 | 每条 S/A/B 的实测输出 | 数字不是"通过" |

---

## 5. 冲突解决

| 冲突 | 裁决 |
| --- | --- |
| 契约冲突 | 以 `00-master.md` §3 为准 |
| 观感 vs 可用性 | 先保可用性（阴影必须可见），再调观感 |
| 实现分歧 | 1 页 ADR，A 裁决 |

---

## 变更记录

| 版本 | 日期 | 变更 |
| --- | --- | --- |
| v1.0 | 2026-12-03 | 初版：4 角色、4 组契约、3 道评审门 |
