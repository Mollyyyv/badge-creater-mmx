# 多角色分工与接口契约

> 目的：让本方案变成可并行、可评审、可交接的角色产物。
> 冻结原则：接口先冻结，实现各自独立；每天一次短同步只对接口与阻塞。

## 1. 角色与交付物

| 角色 | 代号 | 负责 | 交付物 | 不负责 |
| --- | --- | --- | --- | --- |
| 主控/架构 | ARCH | 决策基线、契约冲突裁决、阶段门签字 | 总册维护、ADR、验收结论 | 具体编码 |
| 交互/前端 | UI | 图层入口、参数抽屉、新建聚焦、实时输入、旋转、右键菜单、双向同步 | `index.html`、`js/ui.js`、`js/selection-overlay.js`、`js/layer-stack.js`、`css/style.css` | 着色器/材质算法 |
| 图形/渲染 | GFX | 文本材质双图、距离场、LUT 兜底、预览/导出 parity | `js/text-bake.js`、`index.html` 片元、`js/renderer.js`、`js/exporter.js`、`js/sdf.js` | 字体资源、面板布局 |
| 字体/资源 | FONT | 字体注册表、OFL 资源、加载与回退、许可归档 | `js/fonts.js`、`css/fonts.css`、`vendor/fonts/*`、`test-fonts.cjs` | 文本渲染通道 |
| QA | QA | 测试矩阵执行、parity/性能测量、演示脚本、回归 | 测试报告、截图、性能数据 | 设计与实现 |

## 2. 接口契约（先冻结，再并行）

### 2.1 ARCH → UI

```ts
type LayerEntryId = 'group' | 'base' | 'pattern' | string;
type ParamsLayerId = null | 'base' | 'pattern' | string;

// 唯一入口
onEnterLayer(id: LayerEntryId): void;              // 已有，扩展 group
onOpenLayerParams(id: LayerEntryId): void;          // 新增
onCloseLayerParams(): void;                         // 新增

// UI 只读状态
state.paramsLayerId: ParamsLayerId;
```

### 2.2 UI → GFX（文本模型）

```ts
// UI 只通过该入口写文本参数；GFX 只监听 model 变化
onSetTextParam(layerId: string, key: string, value: unknown): void; // 已有
onPreviewTextContent(layerId: string, text: string): void;           // 新增
onCommitTextContent(layerId: string, text: string): CommitResult;    // 已有

interface CommitResult { ok: boolean; message?: string; truncated?: boolean; }
```

### 2.3 GFX → UI（渲染结果）

```ts
interface TextRenderOut {
  geom: { pixels: Uint8ClampedArray; res: number };
  color: { pixels: Uint8ClampedArray; res: number };
  count: number; alphaCount: number; sig: string;
}
// UI 不读像素，只读 sig/alphaCount 做状态行与缩略图失效
setTextTexture(out: TextRenderOut | null): void;
```

### 2.4 FONT → UI/GFX

```ts
interface FontDef { id: string; label: string; stack: string; category: string;
  source: 'system'|'bundled'; file?: string; license: string;
  weights?: Array<'normal'|'bold'|'900'>; }

NS.fonts.ensure(idOrFamily: string): Promise<'ready'|'unavailable'|'timeout'>;
NS.fonts.epochOf(family: string): number;
// 约定：ensure resolve 'ready' 后，调用方必须对使用该字体的框执行一次强制重烘
onSetTextFont(layerId: string, fontId: string): Promise<void>; // main 提供
```

### 2.5 QA ← 全员

| 输入 | 格式 | 时点 |
| --- | --- | --- |
| 变更说明 | 提交说明 + 影响文件 | 每次提交 |
| 验收证据 | 截图 / `node test-*.cjs` 输出 / 性能数字 | 阶段门 |
| 已知问题 | 列表（现象/复现/影响） | 阶段门 |

## 3. 评审门

| 门 | 时点 | 通过条件 | 责任人 |
| --- | --- | --- | --- |
| G0 设计门 | 编码前 | 总册 + 4 分册评审通过；§12 Q1–Q12 有结论或采用默认 | ARCH |
| G1 接口门 | P0 第 1 天结束 | `LayerEntryId/ParamsLayerId/TextRenderOut/FontDef` 冻结；mock 可跑 | ARCH + UI + GFX |
| G2 入口门 | P0 结束 | 总册 §1.3 S1–S3；`test-base-sdf/stroke-sdf/adjust/clip` 全过 | UI + QA |
| G3 材质门 | P2 中段 | S7；parity SSIM ≥0.98、ΔE00 ≤2 | GFX + QA |
| G4 交互门 | P1 结束 | S4–S6；撤销步数正确 | UI + QA |
| G5 字体门 | P2 结束 | S8；`test-fonts.cjs` 通过；许可归档 | FONT + QA |
| G6 收口门 | 全部结束 | 全量 Node 套件 + 演示脚本 10 分钟 | ARCH |

## 4. 冲突解决

1. **数据契约冲突**：以总册 §3 为准；分册只能补充，不得改字段语义。
2. **视觉 vs 性能**：先保性能底线（总册 §7），视觉降级写进阶段门记录。
3. **入口/交互分歧**：以「同一份参数只有一个物理位置」为原则裁决；无法裁决时写 1 页 ADR（背景/选项/决定/代价）。
4. **材质观感分歧**：以「图案层同材质」为参照；用 parity 截图对比，不靠口头描述。
5. **字体许可分歧**：只收 OFL-1.1 或明确可商用；不确定的字体不进包。

## 5. 交接清单

### UI → GFX

- [ ] `boxBaked` 结构升级为 `{geom,color,...}` 的调用点已同步
- [ ] `state.textAtlas` 读取点已改为 `{geom,color}`
- [ ] `uPass=3` 单框预览已改为双图
- [ ] 预览/导出共用 `bakeBox` 与 `compositeAtlas`

### GFX → FONT

- [ ] 字体切换入口 `onSetTextFont` 已可用
- [ ] 字体就绪后强制重烘的回调已接
- [ ] `box.font` 与 `box.fontId` 同步写入

### UI → QA

- [ ] 删除的浮动条相关 DOM/CSS 无残留
- [ ] 参数抽屉打开不改变 `layerMode`
- [ ] 右键菜单不抢焦点

## 6. 并行与依赖

```
ARCH 契约冻结
   ├─ UI: P0-1 删模式按钮 ──► P0-2 抽屉(base) ──► P0-3 抽屉(pattern) ──► P0-5 文本属性迁移/聚焦
   ├─ GFX: P0-4 LUT 兜底（独立，可先上） ──► P2-1 双图材质 ──► P2-3 parity
   ├─ FONT: P2-2 字体注册表（独立） ──► 字体资源与加载 ──► G5
   └─ QA: P0-6 回归基线 ──► 各阶段门
```

**可并行**：P0-1/P0-4/P2-2 互不依赖，第一天可同时开工。
**强依赖**：P0-3 依赖 P0-2 的抽屉容器；P2-1 依赖 P0-4 的 LUT；P2-3 依赖 P2-1 与 P1-1。
