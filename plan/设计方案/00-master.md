# 第三轮完整解决方案设计（总册）

> 版本：v1.0（2026-11-13）
> 决策基线：主控已拍板 ①批准 Region Graph 主线；②P0 先交付；③MVP 不内嵌文生图；④材质改为「轴 + 配方」；⑤授权删除/合并无效控件。
> 适用仓库：`D:\徽章生成器-伪3D`（纯静态 PixiJS 7.4.2 + three.js r160，无后端）。
> 文档关系：本册是总入口；`01-region-render.md`、`02-ux.md`、`03-prompt-material.md`、`04-roadmap-qa.md` 是四个专业分册，合作伙伴按本册的接口与顺序执行，分册提供细节与验收。

---

## 0. 一页结论

当前系统的本质是「**单张合成图 + 一组全局参数**」：导入 SVG 后被压成一个 SDF 掩膜，材质、纹理、浮雕都作用在整张图上。九个问题里六个（点选、浮雕、纹路内容、纹路无效、颜色丢失、材质颗粒度）都源于缺少「区域」这一层数据，而不是参数不够多。

第三轮的目标不是再加滑杆，而是把徽章变成 **可查询、可编辑、可导出** 的对象：

1. 导入后生成 **RegionGraph**：每个色块、每根线条、每个文字都是带 ID 的区域；
2. 2D 与 3D 用 **同一套 Region ID** 拾取，点谁选谁；
3. 每个区域可有独立的颜色、材质、高度、纹样、可见性；
4. 所有编辑走 **BadgePatch**，可撤销、可审计、可由 Agent 下发；
5. 导出仍是 PNG（透明、对称留白、sRGB），不引入服务端。

**落地顺序**：P0 先修「看得见的错」（2 周）→ P1 区域图与点选（4 周）→ P2 材质轴/纹样库/IBL（3 周）→ P3 提示词闭环与可选生成（3 周）→ P4 真 3D 网格（后续）。P0–P3 合计约 **12 周 / 52–78 人日**，详见 `04-roadmap-qa.md`。

---

## 1. 目标、非目标与成功标准

### 1.1 目标

| # | 目标 | 用户可见结果 |
| --- | --- | --- |
| G1 | 导入保色 | 彩色书本 SVG 导入后保留橙/米色填充，不再只剩线框 |
| G2 | 区域级编辑 | 点书本封面/书页/线条/外环，只改选中区域的颜色、材质、高度、纹样 |
| G3 | 2D/3D 同源 | 2D 选中的区域，切到 3D 仍高亮同一块；3D 点选回写 2D |
| G4 | 材质可组合 | 金环 + 银面 + 红珐琅，而不是整枚换一个 preset |
| G5 | 纹样有内容 | 6 族纹样 + 区域作用域 + 缩略图，切换有可见差异 |
| G6 | 提示词闭环 | 全中文提示词 + 明确粘贴入口 + 回导/分区/编辑六步闭环 |
| G7 | 专注与帮助 | 左右栏可折叠、全屏审稿；每个模块有「!」解释 |
| G8 | 稳定可交付 | 2048² 导出 ≤3s；无无效控件；旧数据可迁移；有回归测试 |

### 1.2 非目标（本轮明确不做）

- **不做**全自动「一键出成品徽章」：质量不可控，违背已定的「手动语义分组」。
- **不做**服务端渲染/账号体系：仍是纯前端、本地文件。
- **不做**把参考徽章当固定素材：只学「金环/台阶/珐琅/浮雕/弧字」的结构语法。
- **MVP 不内嵌文生图**：提示词可复制到外部工具；P3 再做可选、默认关闭、用户自填 Key。
- **P4 前不做**真 3D 网格雕刻：P1–P3 用「烘焙贴图 + 法线/ORM + 单网格」实现 2.5D 金属感。

### 1.3 成功标准（同一张书本 SVG 验收）

1. 做出 3 枚不同配色/材质的徽章（金环红珐琅、银环蓝珐琅、铜环米白）；
2. 点选任一区域改色/改材质/改高度，2D 与 3D 同步；
3. 中文提示词 → 外部生成 → 回导 → 区域可编辑，全流程 ≤10 分钟；
4. 导出 2048² PNG，四周对称留白 6%，无黑边/贴边；
5. 控件台账中每个保留控件都有像素差证据；无「拖了没反应」的控件。

---

## 2. 总体架构

### 2.1 分层

```
┌─────────────────────────────────────────────────────────────┐
│ UI 层（index.html / css / js/ui.js / js/tracker.js）        │
│  左栏参数 · 画布 · 右栏底座/3D/追踪 · 折叠/专注 · 帮助      │
├─────────────────────────────────────────────────────────────┤
│ 编辑层（新增 js/editor.js / js/regions.js / js/patch.js）    │
│  RegionGraph · 选择集 · BadgePatch · 撤销/重做 · 自动保存    │
├─────────────────────────────────────────────────────────────┤
│ 生成层（新增 js/regionize.js / js/vectorize.js）             │
│  SVG/PNG 导入 → 颜色量化 → 连通域 → 区域 ID → 矢量化        │
├─────────────────────────────────────────────────────────────┤
│ 渲染层（现有 + 改造）                                        │
│  2D：PixiJS + SDF + albedo/ID/height/ORM 贴图 + 自定义 shader│
│  3D：three.js + ExtrudeGeometry + map/normalMap/ORM + IBL    │
├─────────────────────────────────────────────────────────────┤
│ 导出层（js/exporter.js + js/bake.js）                        │
│  区域图 → 目标分辨率烘焙 → 2D/3D 出图 → 对称留白 → PNG      │
└─────────────────────────────────────────────────────────────┘
```

### 2.2 关键设计决策

| 决策 | 选择 | 理由 |
| --- | --- | --- |
| 区域表示 | **先栅格后矢量**：ID 栅格 + 可选 path | 现有管线是 Canvas2D 栅格 + SDF；直接上布尔运算风险大；栅格可先跑通拾取/换色/高度 |
| 2D 拾取 | 离屏 ID 缓冲 + `readPixels` | 不依赖 path 命中；任意形状、任意缩放都准；只在点击时读 1px |
| 3D 拾取 | 射线命中 UV → 采样 ID 贴图 | 与 2D 同一 ID，避免两套选择逻辑 |
| 2D 材质 | 材质 LUT（256×1）按 region.materialId 采样 | WebGL1 无纹理数组；LUT 一次采样解决「每区域材质」 |
| 3D 材质 | albedo + normal + ORM 三张贴图 + 单网格 | 不用拆几百个 mesh；仍能表现每区域金属度/粗糙度；P4 再升级真几何 |
| 高度 | 每区域 `height{base,relief,bevel,smooth}` + 全局浮雕曲线 | 解决「实心盘内部浮雕恒 0」；高度可局部抬升 |
| 导出 | 目标分辨率重烘焙 + 6% 对称留白 | 预览/导出一致；避免上下不对称与黑边 |
| 数据 | BadgeSpec v2 为唯一真源，旧 state 迁移 | 可保存/加载/Agent Patch/版本演进 |

### 2.3 运行时数据流

```
SVG/PNG → parser/albedo → regionize → RegionGraph + BadgeSpec
   → 2D bake (albedo/ID/height/ORM) → Pixi filter → 画布
   → 3D bake (map/normal/ORM) → three.js → 画布
   → 用户点选 → regionAt(x,y) → Editor.select → 属性面板
   → 改参数 → BadgePatch → 更新 BadgeSpec → 增量 bake / 全量 bake
   → 导出 → 目标分辨率 bake → PNG
```

---

## 3. 数据契约（唯一真源）

### 3.1 TypeScript 接口

```ts
export type RegionId = string;        // "r001"，稳定、不随排序变化
export type MaterialId = string;      // "gold" / "enamel.red" / "custom.xxx"
export type MotifId = string;         // "concentric" / "brushed-v" / ...
export type Mm = number;              // 毫米；渲染时按 2048px 基准换算

export interface BadgeSpec {
  version: '2.0';
  canvas: {
    size: 1024 | 2048 | 4096;
    padding: number;                  // 0.06 = 6% 对称留白
    background: 'transparent';
    colorSpace: 'srgb';
  };
  silhouette: SilhouetteSpec;         // 外轮廓：底座形状或导入图形
  regions: Region[];
  palette: string[];                  // 量化后的主色，最多 32
  materials: Record<MaterialId, MaterialSpec>;
  motifs: Record<MotifId, MotifSpec>;
  light: LightSpec;
  export: ExportSpec;
  meta: { name: string; createdAt: string; updatedAt: string; source?: SourceInfo };
}

export interface Region {
  id: RegionId;
  name: string;                       // 用户可改："书本封面"
  parentId?: RegionId;                // 包含关系；null = 顶层
  kind: 'fill' | 'stroke' | 'hole' | 'text' | 'background';
  role?: 'frame' | 'step' | 'plate' | 'enamel' | 'relief' | 'wire' | 'text' | 'backplate'; // 语义槽，用于默认材质
  pathData?: string;                  // 可选：矢量化后的 SVG path
  bbox: [number, number, number, number]; // px @ 2048
  areaPx: number;
  color: string;                      // #RRGGBB；albedo 基色
  materialId: MaterialId;             // 材质槽
  height: { base: number; relief: number; bevel: number; smooth: number }; // 0..1，相对徽章厚度
  motifId?: MotifId;                  // 区域纹样；缺省继承全局
  motifParams?: Record<string, number>;
  visible: boolean;
  locked: boolean;
  z: number;                          // 绘制顺序，越大越上
  source: { kind: 'svg' | 'png' | 'manual'; pathIndex?: number; layer?: number };
  flags?: { isGoldLine?: boolean; isText?: boolean; isWatermark?: boolean };
}

export interface RegionGraph {
  version: '1.0';
  width: number;                      // 栅格尺寸
  height: number;
  idMap: Uint8Array;                  // RGBA8：R/G = id 低/高，B = materialSlot，A = coverage
  albedo: Uint8Array;                 // RGBA8
  height: Uint8Array;                 // RG16（RGBA8 两通道）或 Float16 可选
  orm: Uint8Array;                    // R=occlusion, G=roughness, B=metalness
  regions: Region[];
  byId: Map<RegionId, Region>;
  parentOf: Map<RegionId, RegionId | null>;
  childrenOf: Map<RegionId, RegionId[]>;
  palette: string[];
  stats: { regionCount: number; buildMs: number; warnings: string[] };
}

export interface MaterialSpec {
  id: MaterialId;
  name: string;
  preset?: string;                    // 兼容旧 22 preset；有值时覆盖推导
  base: 'gold' | 'roseGold' | 'whiteGold' | 'silver' | 'platinum' | 'chrome' | 'copper' | 'bronze' | 'brass' | 'titanium' | 'gunmetal' | 'blackChrome' | 'glass' | 'crystal' | 'custom';
  finish: 'polished' | 'satin' | 'brushed' | 'sandblast' | 'hammered' | 'antique' | 'mirror';
  coating: 'none' | 'warmGold' | 'coolSilver' | 'blackened' | 'enamel' | 'clearcoat' | 'pearl' | 'holo';
  special?: 'none' | 'diamond' | 'hologram' | 'glitter' | 'pearl' | 'glow';
  color: string;                      // 珐琅/染色；金属时作为 tint
  metalness: number;                  // 0..1
  roughness: number;                  // 0..1
  clearcoat: number;                  // 0..1
  clearcoatRoughness: number;
  ior: number;
  anisotropy: number;                 // P2；WebGL1 用近似
  envIntensity: number;
  texture?: { kind: 'none' | 'brushed' | 'hammered' | 'glitter'; scale: number; angle: number };
}

export interface SilhouetteSpec {
  shape: 'circle' | 'square' | 'diamond' | 'triangle' | 'pentagon' | 'hexagon' | 'octagon' | 'star' | 'shield';
  radiusScale: number;                // 相对内容半径
  borderWidthPx: number;              // @2048
  borderMaterialId: MaterialId;
  fillColor: string;
  domeMm: Mm;                         // 底板微拱
  offsetPx: [number, number];
}

export interface MotifSpec {
  id: MotifId;
  family: 'none' | 'concentric' | 'brushed-v' | 'brushed-45' | 'hammered' | 'wave' | 'guilloche';
  density: number;
  depth: number;
  angleDeg: number;
  softness: number;
  scope: 'surface' | 'region' | 'substrate';
}

export interface LightSpec {
  preset: 'studio' | 'soft' | 'contrast';
  intensity: number;
  ambient: number;
  fill: number;
  envIntensity: number;
  envRotationDeg: number;
  keyDirection: [number, number, number];
  color: string;
}

export interface ExportSpec {
  format: 'png';
  size: 1024 | 2048 | 4096;
  padding: number;                    // 0.06
  cleanEdges: boolean;
  background: 'transparent';
}

export interface SourceInfo {
  kind: 'svg' | 'png' | 'manual';
  fileName?: string;
  importedAt: string;
}
```

### 3.2 BadgePatch（唯一编辑入口）

```ts
type BadgePatch =
  | { op: 'setRegionColor'; regionId: RegionId; color: string }
  | { op: 'setRegionMaterial'; regionId: RegionId; materialId: MaterialId }
  | { op: 'setRegionHeight'; regionId: RegionId; height: Partial<Region['height']> }
  | { op: 'setRegionMotif'; regionId: RegionId; motifId?: MotifId; params?: Record<string, number> }
  | { op: 'setRegionVisible'; regionId: RegionId; visible: boolean }
  | { op: 'setRegionName'; regionId: RegionId; name: string }
  | { op: 'mergeRegions'; regionIds: RegionId[]; name?: string }
  | { op: 'splitRegion'; regionId: RegionId; pathData?: string }
  | { op: 'addRegion'; region: Omit<Region, 'id'> }
  | { op: 'removeRegion'; regionId: RegionId }
  | { op: 'setGlobal'; path: string; value: unknown }; // 受限于白名单
```

规则：

- 所有 Patch 先校验（区域存在、类型、范围、材质存在），再应用；
- 每个 Patch 生成一个 `revision`，进入撤销栈；
- Agent 下发的 Patch 必须带 `source:'agent'` 与 `confidence`，低置信度进「待确认」；
- 不允许任意 JSON Pointer 写整个 spec，只允许白名单路径。

### 3.3 旧数据迁移

`legacyState → BadgeSpec v2`：

| 旧字段 | 新字段 | 规则 |
| --- | --- | --- |
| `state.mat.key` | `BadgeSpec.materials['global']` | 映射到 4 轴；未知 preset 用 custom |
| `state.base` | `silhouette` + `regions[0]` | 底座作为背景区域，颜色/材质/形状保留 |
| `state.tex` | `motifs['global']` | type 1/2/3 映射 concentric/brushed-v/brushed-45 |
| `state.layers` | `height{base,relief,bevel,smooth}` + 全局浮雕参数 | 旧像素值按 2048 基准归一化到 0..1 |
| `state.svgText` | `source` + `regionize` | 重新导入生成区域；失败则回退单区域 |
| `badge.session.v1` | `badge.spec.v2` | 读到旧 key 时迁移并备份到 `badge.session.v1.bak` |

---

## 4. 导入与区域化流水线

### 4.1 SVG 路径

1. **解析**：沿用 `js/svg-parser.js`，但不再用 `isMaskEntry` 丢色；保留每条的 `fillColor`、`strokeColor`、`fillRule`、`opacity`。
2. **栅格化**：Canvas2D 按 2048 渲染 albedo（彩色）与 coverage（alpha）。
3. **颜色量化**：中位切分/八叉树到 ≤12 色；相近色合并（ΔE ≤ 6）；保留金色线（高饱和黄/棕）单独标记。
4. **连通域**：对每个量化色做 4/8 邻域标记；面积 < 0.15% 的碎片合并到最近大区域；线条按骨架/宽度单独成区。
5. **层级**：用 even-odd 包含关系建树；外层为父，镂空为子；最多 4 层。
6. **矢量化（可选）**：marching squares 提取轮廓 → RDP（ε=0.75px）→ 简化 path；只用于「导出 SVG / 路径编辑」，渲染仍可用栅格。
7. **金线语法**：检测「细长、高对比、包围大区域」的线条，标记 `isGoldLine`，默认材质 `gold`、高度 0.04mm；用户可一键把线改成金/银/黑。

### 4.2 PNG/位图路径

1. 读入 ImageBitmap，缩放到 ≤2048；
2. 若 alpha 存在，用 alpha 作为 coverage；否则用背景色差抠图；
3. 颜色量化同上；
4. 线条检测：Canny/Sobel + 形态学细化，宽度估计 → 线条区域；
5. 边缘抗锯齿：对区域边界做 1px feather，避免锯齿；
6. 失败回退：整图作为一个 `background` 区域 + 自动描边，提示用户「未识别出分区，可手工框选」。

### 4.3 性能预算

| 场景 | 目标 P50 | 目标 P95 | 降级 |
| --- | --- | --- | --- |
| 937 路径 SVG 导入+区域化 | ≤2.5s | ≤6s | 区域数上限 120，超出提示合并 |
| PNG 2048 导入+区域化 | ≤3s | ≤8s | 先 1024 预览，后台 2048 |
| 区域改色（单区） | ≤16ms | ≤33ms | 只重绘 albedo 局部 + LUT |
| 区域改高度 | ≤50ms | ≤120ms | 只更新 height 贴图区域 |
| 2D 预览帧 | ≤16ms | ≤33ms | 预览分辨率降到 512 |
| 3D 贴图重烘 | ≤300ms | ≤900ms | 1024 贴图；停止自动重建 |
| 2048² 导出 | ≤1.5s | ≤3s | 1024 导出 + 提示 |

---

## 5. 2D 渲染改造

### 5.1 贴图与通道

在现有 `uSdfTex`（R/G 全图形距离、B/A 外轮廓距离）之外新增：

| 贴图 | 格式 | 内容 | 用途 |
| --- | --- | --- | --- |
| `uAlbedoTex` | RGBA8 | 每像素基色 | 彩色填充/珐琅 |
| `uIdTex` | RGBA8 | R/G=regionId，B=materialSlot，A=coverage | 拾取 + 材质索引 |
| `uHeightTex` | RGBA8 | R/G=height 高/低字节 | 区域高度 |
| `uOrmTex` | RGBA8 | R=occlusion，G=roughness，B=metalness | 2D/3D 共用 |
| `uMatLut` | 256×1 RGBA8 | 每材质 4 参数 | 每区域材质 |

> WebGL1 没有整数纹理/浮点纹理，全部用 RGBA8 打包；ID 用 16 位（R 低 8 位、G 高 8 位），上限 65535 区域；实际限制 120。

### 5.2 Shader 改造点

- 现有 `heightAt`：
  - `h += regionHeight(uv)`：从 `uHeightTex` 解码 mm→px；
  - 保留全局 `uReliefHeight` 作为「轮廓浮雕」，区域高度作为「内容浮雕」；
  - 当 `m` 很大（实心内部）时，区域高度仍生效，解决「内部浮雕恒 0」。
- 现有 `shade`：
  - 从 `uIdTex.b` 取 materialSlot，采样 `uMatLut` 得到 metalness/roughness/clearcoat/ior；
  - 用 `uAlbedoTex` 作为 baseColor；保留现有金属/菲涅尔/全息分支；
  - 增加 `uSelectedId` 与 `uHoverId`，在片元里叠加 2px 描边/微光（选中态）。
- 纹样：
  - `texHeight` 拆成 6 个分支（同心/竖拉丝/斜拉丝/锤纹/波浪/扭索）；
  - 每个分支都使用 `uTexAngle`（类型 2 固定 90°，类型 3 可调），不再共用 else；
  - 增加 `uMotifScope`（整章/区域/仅底纹），区域纹样优先于全局。
- Uniform 预算：当前约 65 个 vec4 等效；新增 ≤12 个 sampler/vec4；WebGL1 `MAX_FRAGMENT_UNIFORM_VECTORS=1024`（实测），余量充足。真正的限制是纹理单元：至少 7 个 sampler，WebGL1 最少 8 个，需在初始化时检查 `MAX_TEXTURE_IMAGE_UNITS`，不足则降级为「全局材质 + 区域颜色」。

### 5.3 2D 拾取

```ts
// js/picking2d.js
export function pickRegion(clientX: number, clientY: number): RegionId | null;
export function pickRegionInRect(x: number, y: number, w: number, h: number): RegionId[];
export function setHover(id: RegionId | null): void;
```

实现：

1. 将 `uIdTex` 以 1:1 渲染到离屏 FBO（或复用 preview 的 ID 通道）；
2. `gl.readPixels(x, y, 1, 1, RGBA, UNSIGNED_BYTE)`；
3. `id = R | (G << 8)`；0 = 空白；
4. 矩形选择：读 N×N（最多 64×64）后统计 ID 频次；
5. 只在 pointerdown/up 时读，不在每帧读；命中后更新选择集与属性面板；
6. 若命中空白：清空选择；若按 Shift：加入选择集；若按 Alt：从选择集移除。

### 5.4 渲染管线边界

| 操作 | 是否重建 SDF | 是否重烘贴图 | 说明 |
| --- | --- | --- | --- |
| 颜色/材质/纹样参数 | 否 | 部分 | 材质 LUT + albedo 局部更新 |
| 区域高度 | 否 | height 局部 | 只更新该区域 bbox |
| 底座形状/边框宽度 | 是（skipShape） | 是 | 沿用现有 |
| 底座半径/开关 | 是（全量） | 是 | 取景变化 |
| 导入新图 | 是 | 是 | 全量 |
| 3D 厚度/圆角 | 否 | 否 | 只重建几何 |
| 3D 材质/光照 | 否 | 否 | 只改材质/环境 |

---

## 6. 3D 查看器改造

### 6.1 几何

- 外轮廓来自 `silhouette`（底座形状或导入轮廓），沿用 `viewer3d.js` 的 `shapePoints`；
- `ExtrudeGeometry`：depth = thickness×2、bevel、curveSegments 64；
- 前盖 group materialIndex 0；侧壁 1；背板单独封板；
- 前盖 UV 与 2D 贴图对齐：`uv = (cx + x*k, (1-cy) + y*k)`，k 由 `badgeRadiusPx/res` 计算；
- 新增 `normalMap`（从 height 烘焙）与 `ORM`（从材质 LUT 烘焙）；P2 用 `MeshPhysicalMaterial` 的 `normalMap/roughnessMap/metalnessMap`，不拆 mesh。

### 6.2 3D 拾取

1. `raycaster.intersectObject(cap)` 得到 `uv`；
2. 采样 `uIdTex`（CPU 端保留一份 Uint8Array 或离屏 canvas）；
3. `regionId = decode(idMap, uv)`；
4. 选中态：在 2D 画布与 3D 贴图同时高亮（重烘一张带描边的 albedo，或 shader 叠加）；
5. 侧壁命中：`face.materialIndex===1` → 选 `silhouette` 区域（外环/厚度）；
6. 背面命中：选背板区域；P2 支持背板材质。

### 6.3 光照与环境

- 保留现有 ACESFilmic + SRGB + PMREM 三套环境；
- 新增 `envIntensity` 滑杆（0–2）；
- 材质轴映射到 three.js：metalness/roughness/clearcoat/clearcoatRoughness/ior；
- 各向异性（anisotropy）在 WebGL1 用「拉丝法线贴图」近似，P4 再上 KHR_materials_anisotropy。

### 6.4 性能

| 项 | 预算 |
| --- | --- |
| 几何重建（厚度/圆角） | ≤80ms |
| 贴图重烘 1024 | ≤300ms |
| 贴图重烘 2048 | ≤900ms |
| 3D 帧率 | ≥45fps（集显 ≥30fps） |
| 显存 | ≤256MB |

降级：低于 30fps 自动停用自动旋转/降低 env 分辨率；移动端默认 1024 贴图。

---

## 7. 交互与界面（摘要，详见 02-ux.md）

### 7.1 布局

```
┌──────────────────────────────────────────────────────────────┐
│ 顶栏：品牌 · 撤销/重做 · 导出分辨率 · 导出 PNG · 专注模式   │
├──────────────┬──────────────────────────────┬───────────────┤
│ 左栏 324px   │ 画布（棋盘格）                │ 右栏 324px    │
│ 源文件       │  [2D 精修 | 3D 旋转]          │ 底座          │
│ AI 引导      │  [− 适配 + 100%]              │ 3D 参数       │
│ 图案层       │                              │ 设计追踪      │
│ 材质         │  选中区域高亮 + 悬浮提示      │               │
│ 纹路         │                              │               │
│ 立体参数     │                              │               │
│ 光源         │                              │               │
│ 渲染与调试   │                              │               │
├──────────────┴──────────────────────────────┴───────────────┤
│ 状态行：渲染自检 · 区域数 · 性能 · 提示                      │
└──────────────────────────────────────────────────────────────┘
```

- 左右栏各加一个「‹ / ›」折叠按钮（位于栏内侧垂直居中）；
- `F` 专注模式：隐藏两栏、画布全屏；`Esc` 退出；
- `Ctrl+\` 切换左栏，`Ctrl+Shift+\` 切换右栏；
- 折叠状态存 `localStorage('badge.layout.v1')`；
- 折叠后画布 ≥90% 宽；窄屏 <1100px 默认折叠右栏。

### 7.2 区域检查器

选中区域后，右栏顶部出现「区域」卡：

- 名称（可编辑）+ ID + 类型（填充/线条/镂空/文字）；
- 颜色（hex + 调色板 + 吸管）；
- 材质槽（4 轴 + 配方下拉 + 缩略图）；
- 高度（0–0.20mm，滑杆 + 数字）；
- 纹样（族 + 作用域 + 参数）；
- 可见/锁定/层级（上移/下移）；
- 操作：合并、拆分、删除、定位到 3D、重置该区域；
- 多选时显示「批量改色/批量材质/对齐高度」。

### 7.3 「!」帮助

- 每个 `<summary>` 右侧加 `button.help-btn[aria-label="模块说明"]`，内容 `!"；
- hover 300ms 或 focus/click 打开 popover；`Esc` 关闭；
- 内容四段：这个模块做什么 / 每个参数含义 / 怎么交互 / 常见误用；
- 首次进入每个模块自动高亮一次（localStorage 记录），不重复打扰；
- 移动端点击打开底部 sheet。

### 7.4 状态

- 空：未导入 → 画布中央引导「拖入 SVG / 使用示例」；
- 加载：区域化进度条 + 阶段文案（解析/量化/分区/矢量化）；
- 错误：格式不支持/区域过多/字体缺失 → 可操作的修复建议；
- 无区域：整图作为单区域，提示「可手工框选」；
- 区域过多：>120 提示合并/只保留前 120。

---

## 8. 提示词与材质（摘要，详见 03-prompt-material.md）

### 8.1 中文提示词 v2

主模板：

```text
设计一枚单主体徽章画稿，用于后续 3D 金属徽章制作。

[主体] {一句具体描述，≥6 字}
[风格] {单色线稿 / 金属浮雕 / 珐琅徽章 / 极简几何 / 国潮纹样}
[构图] 1:1 正方形画布，圆形构图，主体居中，四周留 10% 安全边；
        主体占画布 60%–70%，视觉重心稳定，左右对称可读。
[线条] 均匀闭合轮廓线，线宽一致；不描边、不写实、不加阴影/高光/投影；
        线条之间留 ≥2px 间隙，避免粘连。
[配色] 主色 {#RRGGBB}，辅色 {#RRGGBB}；最多 6 色；色块平涂，无渐变。
[文字] {无 / 仅一个短语，居中，字重 bold，字号 ≥32px}
[输出] 透明背景 PNG 或 SVG；不要背景、不要边框、不要水印、不要 3D 效果。
[负面] 照片、纹理、噪点、渐变、阴影、高光、金属反光、复杂背景、多个主体、文字乱码。
```

- 6 个场景预设：阅读成就、里程碑、学生认证、技术认证、自然探索、国潮；
- 6 个粘贴入口：ChatGPT（对话+上传参考）、豆包（图像生成）、即梦（图生图/文生图）、Recraft（矢量风格）、Ideogram（文字）、Midjourney（`--style raw --ar 1:1`）；
- 闭环六步：生成 → 导出 SVG/PNG → 回导 → 自动区域化 → 逐区编辑 → 导出；
- 修复提示词：只改书页、只改外环、只改文字、去水印、修断线；
- 质量门：主体明确、闭合线稿、≤6 色、无渐变、无背景、可读性 32px；
- 评估集 12 条（输入/期望/判据）。

### 8.2 材质 4 轴

| 轴 | 取值 | 作用 |
| --- | --- | --- |
| 金属基底 | gold/silver/copper/platinum/diamond/hologram/custom | baseColor + metalness + ior |
| 表面处理 | polished/brushed/matte/hammered/satin | roughness + 法线纹理 |
| 涂层 | none/enamel/clearcoat/pearl/holo | clearcoat + 颜色混合 |
| 颜色 | 任意 hex | 珐琅/染色/tint |

22 个现有 preset 全部映射为「轴组合 + 配方」，不再作为唯一选择；UI 提供「配方」快捷入口 + 「高级」四轴。

### 8.3 纹样 6 族

| 族 | 参数 | 视觉差异 | 作用域 |
| --- | --- | --- | --- |
| 同心圆 | 密度/深度/衰减/中心 | 唱片纹/年轮 | 整章/区域/底纹 |
| 竖向拉丝 | 密度/深度/模糊 | 直纹金属 | 整章/区域 |
| 斜向拉丝 | 密度/深度/角度/模糊 | 45° 拉丝 | 整章/区域 |
| 锤纹 | 密度/深度/随机种子 | 手作凹凸 | 整章/区域 |
| 波浪 | 密度/深度/波长/相位 | 水波/云纹 | 整章/区域 |
| 扭索 | 密度/深度/扭转/角度 | 钞票/珐琅底纹 | 整章/底纹 |

每个族有缩略图预览；切换时必须能看到差异；无差异的控件删/合并。

---

## 9. P0 先交付（2 周，逐项可验收）

> P0 不改架构，只修「用户马上能感知」的问题；P1 再上 RegionGraph。

### P0-1 导入保色（对应问题 6）

**根因**：`js/svg-parser.js:72-76` 的 `isMaskEntry()` 只保留亮度 <0.5 的填充；彩色/浅色填充被丢弃，缩略图却显示原图。

**改动**：

1. `isMaskEntry` 改为「保留所有可见图元」，不再按亮度过滤；新增 `isHeightEntry` 只用于高度掩膜（深色填充 + 描边）；
2. `js/contours.js` 的 geometry 增加 `fillColor/strokeColor`；
3. 新增 `js/albedo.js`：Canvas2D 按条目颜色绘制 albedo（2048），保留透明度；
4. `js/sdf.js` 生成高度掩膜时仍只用 `isHeightEntry`，避免浅色填充把浮雕抬平；
5. `js/shader.js` 增加 `uAlbedoTex/uAlbedoOn`；片元里 `baseColor = mix(uBaseColor, albedo.rgb, uAlbedoOn)`；
6. 导出同样带 albedo；缩略图与渲染一致。

**验收**：书本 SVG 导入后橙/米色填充保留；线条仍凸起；颜色覆盖率 ≥95%；不出现巨大线框；2048² 导出 ≤3s。

### P0-2 立体参数实时、可见（对应问题 3）

**根因**：`index.html:154-171` 的浮雕由 `m`（SDF 距离）驱动，实心盘内部 `m` 很大 → 浮雕恒 0；3D 贴图 900ms 防抖让人以为「没反应」。

**改动**：

1. 2D：所有立体参数（倒角/浮雕/底板高度/深度）走 uniform，立即 `sync()`，不等防抖；只有几何变化才 `scheduleRebuild`；
2. 3D：`chk-3d-live` 关闭时按钮手动重建；开启时防抖 300ms，并在画布上显示「重烘中…」；
3. 新增「浮雕对比」按钮：临时把 `uReliefHeight ×2`、`uDepthScale ×1.5`，方便看差异；再点恢复；
4. 修正 `uReliefHeight` 对实心区域无效的问题：P0 先把 `uReliefHeight` 作用于「整个非镂空区域」的边界带（现有），并加一个「内部微浮雕」开关，用 `uBaseDome` 类似的球冠给内部 0.02mm 抬升；P1 由区域高度替代。

**验收**：拖动任一立体滑杆，2D 画面在下一帧变化（≤50ms）；3D 在 300ms 内重烘；「浮雕对比」能明显看出差异。

### P0-3 中文提示词 + 粘贴指南（对应问题 2）

**根因**：`js/prompt.js:44-75` 全英文；`:72` 仅一行 workflow；面板无「粘贴到哪」。

**改动**：

1. 模板全中文，按 8.1 主模板；保留英文技术名词（SVG/PNG/hex）；
2. 面板加「使用说明」折叠区：6 个入口、每步截图位、导出格式、回导注意；
3. 生成结果下方加「下一步」按钮：复制提示词 / 打开工具（新窗口）/ 我已生成，去导入；
4. 6 项自检改为中文，并显示「通过/需调整」；
5. 修复提示词库（5 条）放在「高级」折叠区。

**验收**：输出 100% 中文（除技术名词）；用户能在面板内找到「粘贴到 ChatGPT/豆包/即梦」的明确入口；六步闭环可走通。

### P0-4 全页面与折叠（对应问题 8）

**改动**：

1. `index.html` 左右 `<aside class="panel">` 各加折叠按钮 `#btn-collapse-left/#btn-collapse-right`；
2. `css/style.css` 加 `.main.is-left-collapsed #panel { width:0; ... }`、`.is-right-collapsed #base-panel`；过渡 180ms，`prefers-reduced-motion` 下禁用；
3. `F` 专注模式：给 `body` 加 `.focus-mode`，两栏 `display:none`，画布 100%；
4. 快捷键：`F` 切换、`Esc` 退出、`Ctrl+\` 左栏、`Ctrl+Shift+\` 右栏；
5. 状态持久化 `badge.layout.v1`。

**验收**：折叠后画布 ≥90% 宽；刷新后状态保留；`F/Esc` 可用；无布局抖动。

### P0-5 每个模块的「!」（对应问题 9）

**改动**：

1. 每个 `<summary>` 右侧加 `<button class="help-btn" data-help="source">!`；
2. 新增 `js/help.js`：`HELP` 字典（模块/作用/参数/交互/误用）+ 事件委托 + popover；
3. `aria-expanded/aria-controls`；`Esc` 关闭；点击外部关闭；移动端 bottom sheet；
4. 首次进入模块时高亮一次，localStorage 记录。

**验收**：每个模块都有「!」；hover/focus/click 均可打开；内容与实现一致；键盘可操作。

### P0-6 无效控件清理（对应问题 5）

**改动**：

1. 纹路类型 2/3 拆分支：类型 2 固定竖向（角度 90°），类型 3 用角度；UI 只对类型 3 显示角度；
2. `texBlur` 只对拉丝类生效、`texFalloff` 只对同心类生效 → UI 按类型显示；
3. 建立「控件台账」：每个控件记录「路径/默认值/作用/像素差证据/保留结论」；
4. 像素差 < 1% 的控件删除或合并；删除项在文档留档。

**验收**：切换纹路类型有明显差异；不再有「拖了没反应」的控件；台账 100% 覆盖。

### P0-7 导出归一（对应问题 6 的边界）

**改动**：

1. 导出前按 alpha 包围盒裁切，再按 6% 对称留白重排；
2. 对 alpha < 8 的像素做清理；边缘做 1px 去黑边（un-premultiply 后再合成）；
3. 导出 PNG 带 sRGB chunk（可选）；
4. 1024/2048/4096 同一套归一逻辑。

**验收**：四边留白差 ≤1px；无黑边/虚线；1024² 与 2048² 视觉一致。

---

## 10. P1–P4 路线（摘要，详见 04-roadmap-qa.md）

| 阶段 | 周期 | 交付 | 退出标准 |
| --- | --- | --- | --- |
| P0 | 2 周 | 上述 7 项 | 用户可见问题闭环；回归测试全过 |
| P1 | 4 周 | RegionGraph、2D/3D 同 ID 拾取、区域检查器、Patch/撤销、迁移 | 点选命中 ≥90%；单区改色 ≤3 次点击；3 个基准 SVG 通过 |
| P2 | 3 周 | 材质 4 轴、22 配方、6 族纹样、ORM/法线、IBL、材质浏览器 | 3 套材质组合可导出；纹样切换差异可见；2048² ≤3s |
| P3 | 3 周 | 中文提示词闭环、外部工具指南、可选内嵌生成、评估集 | 六步闭环 ≤10 分钟；12 条评估 ≥10 通过 |
| P4 | 后续 | 真 3D 网格浮雕/雕刻、GLB 导出 | 单独立项，不阻塞 P0–P3 |

---

## 11. 测试与验收

### 11.1 测试矩阵

| 类型 | 内容 | 工具/命令 | 通过标准 |
| --- | --- | --- | --- |
| 单元 | SDF/区域化/颜色量化/Patch/迁移 | `node test-*.cjs` + 新增 `test-region.cjs` | 全过；新增用例 ≥40 |
| 区域基准集 | 12 个 SVG（线稿/彩色/文字/渐变/大图） | `node test-region-bench.cjs` | 区域数/耗时/失败原因记录 |
| 视觉回归 | 8 枚参考 + 3 枚用户徽章 | Playwright screenshot diff | 差异 <2%；人工复核 |
| 性能 | 导入/区域化/2D/3D/导出 | 浏览器 Performance + 自建计时 | 满足 4.3 预算 |
| E2E | 导入→选区→改色→3D→导出 | Playwright | 全链路通过 |
| 可访问性 | 键盘/对比度/aria | axe-core | 无 critical；对比度 ≥4.5:1 |
| 跨浏览器 | Chrome/Edge/Firefox/Safari | 手动 + Playwright | 核心链路可用；WebGL1 降级提示 |

### 11.2 验收清单（DoD）

- [ ] 所有 P0 项可复现，附截图/录屏；
- [ ] 区域图 12 个基准集通过；
- [ ] 2D/3D 同 ID 拾取命中 ≥90%；
- [ ] 导出 1024/2048/4096 对称留白、无黑边；
- [ ] 旧 localStorage 可迁移，旧 SVG 可回退；
- [ ] 控件台账 100%，无未使用控件/依赖；
- [ ] 帮助文案与实现一致；
- [ ] README/本方案/分册同步更新；
- [ ] 无 GPL/AGPL 依赖。

---

## 12. 风险与缓解

| 风险 | 概率/影响 | 缓解 |
| --- | --- | --- |
| 937 路径区域化超时 | 中/高 | 区域上限 120；面积合并；1024 预览；Web Worker（P1 可选） |
| WebGL1 纹理单元不足 | 中/中 | 初始化检查；降级「全局材质 + 区域颜色」；P2 检测 WebGL2 |
| 3D 单网格无法表现每区域金属 | 高/中 | P1 用 ORM/normal 贴图；P2 自定义 shader；P4 真几何 |
| 彩色导入后线条被填色盖住 | 中/中 | z 顺序：线条在上；金线单独标记；高度掩膜只取深色 |
| 提示词生成图不可矢量化 | 高/中 | 质量门 + 修复提示词 + 手工框选回退 |
| 范围蔓延 | 高/高 | P0 先交付；每阶段退出标准；不做清单 |
| 字体/水印版权 | 中/中 | 水印默认隐藏；内置开源字体；导出前提示 |

---

## 13. 10 分钟演示脚本

1. 打开工作台，导入彩色书本 SVG（10s）：颜色保留，区域数显示；
2. 点书本封面（5s）：高亮，右栏显示「区域」；改色为红珐琅（10s）；
3. 点外环（5s）：材质选 24K 金（10s）；点书页：高度 0.08mm（10s）；
4. 切 3D（5s）：拖拽旋转，点同一区域仍高亮（15s）；
5. 生成中文提示词（10s）：展示 6 个粘贴入口与六步闭环（30s）；
6. 折叠两栏 + `F` 专注（5s）；打开「!」说明（10s）；
7. 导出 2048² PNG（15s）：展示对称留白与无黑边；
8. 撤销两次（5s）：回到初始，证明可回退。

---

## 14. 分册索引

| 分册 | 内容 | 主要读者 |
| --- | --- | --- |
| `01-region-render.md` | 区域图、导入、2D/3D 渲染、拾取、性能、文件级改动 | 图形/前端工程师 |
| `02-ux.md` | 布局、折叠/专注、区域检查器、帮助、状态、键盘、a11y | 交互/前端工程师 |
| `03-prompt-material.md` | 中文提示词、粘贴指南、材质 4 轴、纹样 6 族、控件台账 | 产品/提示词/材质工程师 |
| `04-roadmap-qa.md` | WBS、人日、依赖、测试矩阵、风险、DoD、演示 | 项目经理/QA/主控 |

---

> 本册只做设计，不改应用代码。合作伙伴按 P0 → P1 → P2 → P3 执行；每个阶段结束用第 11 章验收，未通过不进入下一阶段。
