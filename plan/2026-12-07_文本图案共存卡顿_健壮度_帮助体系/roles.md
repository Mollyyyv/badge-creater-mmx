# roles · 角色分工、接口契约、评审门与交接清单

> 版本：v1.0 · 2026-12-07
> 并行原则一句话：**接口先冻结，实现各自独立，每天一次短同步只对接口与阻塞。**

---

## 1. 角色表

| 代号 | 角色 | 负责 | 交付物 | **不负责** |
|---|---|---|---|---|
| **R1** | 主控 / 架构 | 总册维护、接口冻结、阶段门签字、冲突裁决 | `00-master.md`、`roles.md`、`实施状态.md` | 不写业务代码 |
| **R2** | 前端架构（调度） | `frame-scheduler.js`、`main.sync()` 改造、`onHover` 改造 | 调度器 + 接入 | 不改片元、不改烘焙算法 |
| **R3** | 渲染工程 | 缩略图快照链路、片元等价重排、LUT 换绑、纹理池、上下文恢复 | `renderer.js`/`layer-thumb.js`/`shader.js`/`index.html`(片元) | 不改 UI 面板结构 |
| **R4** | 文本工程 | 重烘节流、粗档/终档、atlas 缓冲复用、降档 | `main.js`(文本段)/`text-bake.js`/`text-atlas` | 不碰图案/底座 |
| **R5** | 产品 / 交互 | 12 模块帮助四段文案、交互手感、可访问性 | `help-content.js`、`03-help-modules.md` 修订 | 不写渲染代码 |
| **R6** | QA / 度量 | 8 个新测试、`perf-baseline.mjs`、HUD 读数、回归 | 测试 + 基准报告 + `?perf=1` | 不改业务逻辑 |
| **R7** | 文档 / 工程效率 | README 同步、DoD 核对、脚本（`run-tests.ps1`） | 文档 + 脚本 | 不签字阶段门 |

**最小启动配置**：R1 + R2 + R3 三人即可开工 P0；R4 在 P1 介入；R5/R6 全程并行。

---

## 2. 接口契约（先冻结，后实现）

### 2.1 R2 对下游输出：`NS.scheduler`

```ts
namespace NS.scheduler {
  const STAGE: { UNIFORM:1; OVERLAY:2; PANEL:4; THUMB:8; REBAKE:16; FULL:31 };
  function mark(bits: number): void;
  function sync(bits: number): void;          // 同 mark，供 main.sync() 调用
  function flushNow(bits: number): void;
  function beginBusy(): void;
  function endBusy(): void;
  function get busy(): boolean;
  function register(stage: number, fn: () => void): void;   // 各域注册自己的阶段函数
  function stats(): PerfSample["counters"];
  function setBudget(ms: number): void;
}
```

- **R2 交付**：`js/frame-scheduler.js` + `main.sync()` 改为 3 行 + `main.onHover` 改造。
- **R3/R4 消费**：在 `register(THUMB|REBAKE, fn)` 注册自己的函数；**禁止**在 `fn` 内再次 `mark(同一 stage)`（防自旋，`test-frame-scheduler` 断言）。

### 2.2 R3 对下游输出：缩略图与画布快照

```ts
namespace NS.renderer {
  function lastFrameCanvas(): HTMLCanvasElement | null;   // 帧末快照；isolate 期间为 null
  function invalidateRender(): void;                      // O1 用
  function uploadBuffer(key, pixels, w, h, opts): PIXI.Texture;  // 纹理池
  function disposeUnused(activeKeys: Set<string>): void;
  function rebuildFilters(): void;                        // 上下文恢复用
  function get glState(): 'LIVE' | 'LOST' | 'RESTORED' | 'NEED_RELOAD';
}
namespace NS.layerThumb {
  function frameDataUrl(item, st, layer, opts): ThumbResult;   // 返回结构化结果
  let useSnapshot: boolean;                                      // 回滚开关
}
```

- **R3 交付**：上述 API + `ThumbResult` 结构化返回（兼容旧 `string|null`：内部用 `toLegacy()` 适配）。
- **R2 消费**：`layerThumb.useSnapshot`、`NS.renderer.invalidateRender()`。

### 2.3 R4 对下游输出：重烘调度

```ts
namespace NS.rebake {
  function schedule(layerId: string, boxId: string, opts?: { force?: boolean }): void;
  function flush(): void;                 // 由 scheduler 的 REBAKE 阶段调用
  const MIN_GAP_MS: number;               // 33
  const MAX_DELAY_MS: number;             // 100
  const COARSE_RES: number;               // 512（Q7）
}
```

### 2.4 R5 对下游输出：帮助数据

```ts
namespace NS.helpContent {
  const VERSION: string;
  const MODULES: Record<HelpId, HelpModule>;   // 契约见 00-master §3.3
}
namespace NS.help {
  function init(): void;
  function open(id: HelpId): void;
  function close(): void;
  const data: Record<HelpId, HelpModule>;      // 向后兼容别名
}
```

### 2.5 R6 对下游输出：度量

```ts
namespace NS.perf {
  function start(scenario: string): void;
  function stop(): PerfSample[];
  function snapshot(): { p50: number; p95: number; p99: number; max: number; frames: number; counters: Record<string, number> };
  function runScenario(name: string): Promise<void>;   // CDP 驱动用
  const enabled: boolean;
}
```

---

## 3. 交付物 → Owner 映射

| 交付物 | Owner | 依赖 | 分册 |
|---|---|---|---|
| `js/frame-scheduler.js` | R2 | 无 | 01 §4 |
| `main.sync()` / `onHover` 改造 | R2 | scheduler | 01 §4.3 |
| `renderer.lastFrameCanvas` + 纹理池 + 上下文恢复 | R3 | 无 | 01 §4.4 / 02 §2–3 |
| 缩略图快照链路 | R3 | R2 的 busy 信号 | 01 §4.4 |
| 片元等价重排 / LUT 换绑 | R3 | 无 | 04 §4 |
| `NS.rebake` 重烘节流与粗档 | R4 | scheduler | 01 §4.5 |
| atlas 缓冲复用 / 降档 | R4 | 无 | 02 §3.3 / 04 §O5 |
| `js/help-content.js` + `help.js` 交互 | R5 | 无 | 03 全文 |
| 8 个新测试 + `perf-baseline.mjs` + HUD | R6 | 各域 API | 00 §6 / 04 §5 |
| D1–D6 缺陷修复 | R1 指派（D2→R3、D1→R4、D3→R2） | 测试先行 | 05 |
| README / 实施状态同步 | R7 | 全部 | — |

---

## 4. 评审门

| 门 | 时间 | 必须通过 | 阻断条件 | 签字 |
|---|---|---|---|---|
| **M0 接口冻结** | P0 第 1 天 | 本文 §2 全部签名评审通过；`00-master.md` §3 契约冻结 | 任一签名未定 | R1 |
| **G-P0** | P0 末 | S1/S4/S5/S6；`test-thumb-drag-freeze`、`test-dom-id-contract` 绿 | 拖拽期仍有缩略图/提取；伪 ID 仍存在 | R1 + R6 |
| **G-P1** | P1 末 | S2/S3/S9；像素 SSIM ≥ 0.995；`?perf=1` 可用；R1/R4/R6 风险复核 | 任一回归红 | R1 + R6 |
| **G-P2** | P2 末 | S7/S8；帮助覆盖率 100% | 覆盖率 < 100% | R1 + R5 |
| **G-P3** | P3 末（或终止） | 预算表全绿；演示脚本可复现 | 任一 P95 超 1.2× | R1 + R6 |

---

## 5. 交接清单（每一项都必须能被下一位**不看对话**直接接手）

### 5.1 R2 → R3 / R4

- [ ] `frame-scheduler.js` 有 `register/mark/busy/flushNow/stats` 且签名与 §2.1 完全一致
- [ ] `test-frame-scheduler.cjs` 绿（含顺序、预算、看门狗、隐藏页暂停）
- [ ] `main.sync()` 新实现 ≤ 8 行，且保留 `{immediate:true}` 逃生口
- [ ] 在 `实施状态.md` 记录：**哪些调用点仍直连副作用**（白名单，附理由）

### 5.2 R3 → R2 / R6

- [ ] `ThumbResult` 结构化返回 + 旧接口兼容层（`toLegacy`）
- [ ] `useSnapshot` 开关默认 `true`，关闭后行为与改前**逐字节一致**（`test-layer-thumb.cjs` 对照）
- [ ] 片元改动单独 1 个提交，commit message 含 SSIM 前后对比数字
- [ ] 像素回归脚本输出存档到 `.perf/`（不入库）

### 5.3 R4 → R6

- [ ] `NS.rebake` 三个常量（33 / 100 / 512）可配置且有注释说明取值理由
- [ ] 粗档 → 终档的切换在「松手」时**必发生**（`test-text-cache.cjs` 追加断言）
- [ ] atlas 缓冲复用测试（`pixels.buffer` 地址稳定）

### 5.4 R5 → R1 / R6

- [ ] 12 模块 × 4 段全部录入，`test-help-coverage.cjs` 绿
- [ ] 每个模块的 `controls` 列出面板内实际 id；`dynamic` 例外显式登记
- [ ] `03-help-modules.md` 与 `help-content.js` **内容一致**（以 md 为准，改一处同步另一处）

### 5.5 全员 → R1

- [ ] `实施状态.md` 更新：每个任务卡的状态 / 实测数字 / 遗留风险
- [ ] 通用 DoD 6 条逐条打勾（总册 §9.1）

---

## 6. 冲突解决

| 冲突类型 | 裁决 |
|---|---|
| 数据契约字段不一致 | **以总册为准**；分册只补充细节 |
| 视觉 vs 性能 | **先保性能底线**（预算表优先），视觉退让需 R5 记录理由 |
| 两方实现打架 | 各写 1 页 ADR（背景 / 选项 / 决定 / 代价），R1 裁决并记入 `实施状态.md` |
| 测试与实现冲突 | **以测试规格为准**（先红后绿）；若测试规格本身错，改测试需 R6 + R1 双签 |
| 性能优化是否"等价" | 以**像素回归 SSIM ≥ 0.995** + `test-glsl-semantics` 为唯一判据 |

---

## 7. 变更记录

| 版本 | 日期 | 变更 |
|---|---|---|
| v1.0 | 2026-12-07 | 首版：7 角色、4 组接口契约、5 道评审门、5 份交接清单、冲突裁决 |
