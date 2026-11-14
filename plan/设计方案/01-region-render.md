# 01 · 区域图与渲染架构（Region Graph × 2D SDF × three.js）

> 文档状态：v0.1 草案（可评审）
> 定位：第三轮完整解决方案的技术核心，承接《优化加工方案与提示词工程-v1.md》第 15 章。
> 范围：只定义架构、接口、导入管线、2D/3D 改造、文件级改动、预算、迁移与验收；**本文件不修改任何应用代码**。
> 基线：D:\徽章生成器-伪3D（PixiJS 7.4.2 / WebGL1 片元滤镜 / three.js r160）。
> 参考目标只取结构语法（金环、内台阶、珐琅分区、浮雕主体、大数字、环形文字、底板），禁止照搬参考图形。
> 与总册关系：本册是 `00-master.md` 3.1 的**可实现投影**；字段映射见 2.4。持久化 JSON 以总册字段为准，运行时用本册结构。

---

## 0. 结论先行

1. **单一事实源**：新增 BadgeSpec v2，区域图（RegionGraph）是 2D、3D、导出、撤销、Agent 改稿共用的唯一数据源；旧 state 只保留渲染参数，不再承担几何语义。
2. **区域图从像素来，不从路径猜**：SVG/PNG 先按绘制顺序栅格化为 albedo，再做颜色量化 + 连通域 + marching squares + RDP，得到带角色的 Region；路径只作为层级和线条语义的辅助证据。这样 937 路径、渐变、位图导出的稿子都能进入同一管线。
3. **2D 走「SDF + 多贴图」**：保留现有双通道 SDF 负责轮廓/倒角/底座，新增 albedo、regionId、height、palette 四类贴图；per-region 材质与高度在片元里查表，**参数改动不重建 SDF**。
4. **3D 与 2D 同 ID**：3D 前盖几何来自区域外轮廓，UV 映射回同一张 regionId 图；射线命中后读同一 ID，实现「2D 点选 / 3D 点选 / 侧栏列表」三处联动。
5. **分两阶段落地**：P1 单网格贴图前盖 + 片元级 per-region PBR（1 个 draw call，风险低）；P2 仅对 relief/text/line 区域做真实挤出并按材质槽合并（≤8 个 draw call），解决浮雕真实厚度与视差。

---

## 1. 目标架构

### 1.1 现状管线（基线事实）

| 阶段 | 现状 | 代码位置 | 问题 |
| --- | --- | --- | --- |
| 解析 | SVG → entries；按亮度 <0.5 过滤，浅色填充被丢弃 | js/svg-parser.js:72 isMaskEntry、js/main.js:384 | 彩色书本 SVG 只剩线框（P6 根因） |
| 轮廓 | 仅 fill path；同 path 内按嵌套深度奇偶分 holes/outers | js/contours.js:49 extract | 无区域、无角色、描边不参与 |
| 图案 SDF | entries 画黑 → 精确 EDT → R+G 全图形、B+A 外轮廓 | js/sdf.js:148/177/197/282 | 只有「一个整体」，无区域 ID |
| 底座 SDF | 9 形状解析距离，R+G 固体 / B+A 边框 | js/base-sdf.js:25/103/141 | 与图案区域无关联 |
| 2D 着色 | 高度场 → 中心差分法线 → 简化 Blinn-Phong | index.html:135/154/176/242/284 | 全图一套材质；浮雕由 mask 距离驱动，实心内部≈0 |
| 3D | 按底座形状挤出；前盖贴 2D 位图；射线按 materialIndex | js/viewer3d.js:189/213/266/328 | 几何不是图案轮廓；点不中侧壁；贴花会挡拾取 |
| 导出 | 离屏 Renderer 串行渲染 → 反预乘 → PNG | js/exporter.js:64/156 | 无区域语义，无法按材质导出 |

### 1.2 目标分层

~~~text
┌─────────────────────────────────────────────────────────────────────┐
│ 输入层  SVG 文本 / PNG 位图 / 内置样例 / Agent 指令                  │
│  js/svg-parser.js  js/region-map.js  js/palette.js                  │
│  输出：RegionGraph + albedo + regionId + height + palette           │
└───────────────────────────────┬─────────────────────────────────────┘
                                │ buildSpec()
┌───────────────────────────────▼─────────────────────────────────────┐
│ 模型层  BadgeSpec v2（唯一事实源）                                   │
│  js/spec.js   regions / materials / motifs / base / light / export   │
│  history / localStorage / Agent patch 全部作用于 spec               │
└───────────────┬─────────────────────────────────┬───────────────────┘
                │ bindTextures()                  │ bindGeometry()
┌───────────────▼─────────────────┐   ┌───────────▼───────────────────┐
│ 2D 渲染层                        │   │ 3D 渲染层                     │
│ Pixi Filter（WebGL1）            │   │ three.js r160                 │
│ uSdfTex/uBaseSdfTex              │   │ 轮廓 Extrude + 前盖 Shape     │
│ uAlbedo/uRegion/uHeight/uPalette │   │ onBeforeCompile 注入区域查表  │
│ 选中/悬停 overlay（矢量描边）    │   │ 射线 → UV → 同一 regionId     │
└───────────────┬─────────────────┘   └───────────┬───────────────────┘
                │                                  │
┌───────────────▼──────────────────────────────────▼───────────────────┐
│ 交互层  js/picking.js  js/inspector.js  js/ui.js  js/tracker.js      │
│ 点选/悬停/分组/材质编辑/撤销/Agent 时间线                            │
└──────────────────────────────────────────────────────────────────────┘
~~~

### 1.3 数据流（一次改动的完整链路）

~~~text
用户拖滑块 / Agent 指令
  → spec.patch({ regionId, materialSlotId, height })
  → 校验（spec.js）
  → 更新 CPU 纹理（palette / height / albedo 局部）
  → renderer.updateRegionTextures()   ← 不重建 SDF
  → 2D 下一帧；viewer3d.texture.needsUpdate = true
  → history.push(spec 差分)；localStorage 防抖保存
  → inspector/tracker 收到 region:changed 事件
~~~

**重建边界**（只有这些操作允许重算 SDF）：

| 操作 | SDF | region 贴图 | 几何 | 说明 |
| --- | --- | --- | --- | --- |
| 导入新 SVG/PNG | 全量 | 全量 | 全量 | 新区域图 |
| 底色/材质/纹路参数 | 不重建 | palette 或 height | 不重建 | 片元查表 |
| 区域高度/倒角 | 不重建 | height 局部 | P2 才重建 | 高度贴图 5–15ms |
| 底座形状/边框宽 | 底座 | 不重建 | 全量 | 现有 skipShape 快路径可复用 |
| 图案缩放/平移 | 不重建 | 不重建 | 不重建 | 纯 UV |
| 预览分辨率切换 | 全量 | 重采样 | 全量 | 1024↔2048 |

### 1.4 模块边界

| 模块 | 职责 | 输入 | 输出 | 允许依赖 |
| --- | --- | --- | --- | --- |
| js/spec.js | 类型、默认值、校验、迁移、差分 | 旧 state / JSON | BadgeSpec v2 | 无 |
| js/svg-parser.js | 保留颜色/描边/分组/z 序的解析 | SVG 文本 | ParsedDoc | DOM |
| js/palette.js | 取色、量化、ΔE、背景剔除、palette 贴图 | ImageData | Palette + Uint8Array | 无 |
| js/region-map.js | 栅格化、连通域、marching squares、RDP、层级、角色 | ParsedDoc/ImageData | RegionGraph + 三张贴图 | palette、contours |
| js/picking.js | 屏幕坐标 → UV → regionId；2D/3D 共用 | 指针、视图变换 | RegionId | spec |
| js/inspector.js | 区域列表、材质编辑、选中态 | spec、事件 | patch | spec |
| js/renderer.js | Pixi Filter、纹理绑定、拾取转发 | spec 纹理 | 帧 | shader |
| js/viewer3d.js | 轮廓几何、前盖材质、3D 拾取 | RegionGraph | 帧 | three |
| js/exporter.js | 高分辨率离屏导出 | spec | PNG | renderer/shader |

**硬约束**：region-map 不依赖 Pixi/three；picking 不依赖 DOM 布局（由调用方传 view 矩阵）；spec 不依赖任何渲染库。

### 1.5 关键设计决策

| 编号 | 决策 | 理由 | 代价 |
| --- | --- | --- | --- |
| A1 | 先栅格后矢量（RRL），不直接改 contours 做区域 | 渐变/位图/重叠/描边都能统一处理；与第 15.3.3 一致 | 导入多 200–400ms |
| A2 | 颜色量化 + 连通域作为区域主来源，路径层级作辅助 | 937 路径直接做布尔运算不可控；颜色分区符合珐琅徽章语法 | 渐变会被压成色带，需人工修 |
| A3 | 2D 新增 4 张贴图，不把区域塞进 SDF 的 RGBA | SDF 的 A 通道已是外轮廓数据；混用会破坏兼容 | GPU 显存 +17–68MB |
| A4 | 3D P1 单网格 + 片元查表，P2 才做区域挤出 | 先保证材质/拾取正确，再解决真实厚度 | P1 浮雕只有法线，无真实视差 |
| A5 | 选中态用矢量 overlay，不进 shader | 避免每帧多 4 次采样；虚线/描边样式更好做 | 需要维护 overlay 几何 |

---

## 2. 数据模型（BadgeSpec v2）

### 2.1 TypeScript 接口

~~~ts
// js/spec.ts（实现为 js/spec.js，类型用 JSDoc 或 d.ts 同步）
export type RegionId = string;          // 'r001'，稳定、不可复用
export type MaterialSlotId = string;    // 'm.gold' / 'm.enamel.red'
export type Role =
  | 'frame-rim'      // 外金属环
  | 'frame-step'     // 内台阶
  | 'enamel-band'    // 珐琅底色/分区
  | 'relief'         // 主体浮雕（书、齿轮、头像等）
  | 'text'           // 数字/文字轮廓
  | 'line'           // 金线/分隔线
  | 'accent'         // 小面积点缀
  | 'background';    // 背板/底

export interface Pt { x: number; y: number } // 归一化 0..1，y 向下

export interface BadgeSpec {
  schema: 'badge/2';
  id: string;                 // nanoid/时间戳
  revision: number;           // 每次 patch +1，用于撤销/Agent 冲突检测
  meta: {
    name: string;
    createdAt: number;
    updatedAt: number;
    source: {
      kind: 'svg' | 'png' | 'builtin';
      fileName?: string;
      width: number; height: number;
      viewBox?: [number, number, number, number];
      hash: string;           // 源文件 sha256，防止重复导入
    };
  };
  canvas: {
    size: 2048;               // 区域图基准边长
    contentBox: [number, number, number, number]; // x,y,w,h，归一化
  };
  base: BaseSpec;
  regions: RegionGraph;
  materials: Record<MaterialSlotId, MaterialSlot>;
  motifs: Motif[];
  light: LightSpec;
  export: ExportSpec;
  ui: {
    selectedRegionId?: RegionId;
    hoveredRegionId?: RegionId;
    isolateRegionId?: RegionId; // 单独查看
    activeTab: 'regions' | 'materials' | 'quality';
  };
}

export interface RegionGraph {
  version: 2;
  coordinate: 'norm01';
  width: number;              // 2048
  height: number;
  regions: Region[];
  rootIds: RegionId[];        // 最外层（通常 frame-rim / background）
  stats: {
    total: number;
    byRole: Record<Role, number>;
    importMs: number;
    fallback: boolean;        // 是否走了 512² 降级
  };
}

export interface Region {
  id: RegionId;
  name: string;               // 中文可编辑名，如「外框外环」
  role: Role;
  // 外轮廓 + 洞；坐标为 norm01，首尾不重复，外轮廓 CCW、洞 CW
  contours: { outer: Pt[][]; holes: Pt[][] };
  bbox: [number, number, number, number];
  area: number;               // 归一化面积 0..1
  centroid: Pt;
  parentId: RegionId | null;
  depth: number;              // 0 = 最外层
  albedo: [number, number, number]; // sRGB 0..255，来自中位色
  albedoSource: 'sampled' | 'quantized' | 'manual';
  materialSlot: MaterialSlotId;
  height: {
    base: number;             // 0..1，相对徽章厚度
    relief: number;           // 0..1
    bevel: number;            // 0..1
    smooth: number;           // 0..1
  };
  line?: {
    color: [number, number, number];
    width: number;            // 归一化宽度，0.001 ≈ 2px@2048
    closed: boolean;
  };
  flags: {
    selectable: boolean;
    locked: boolean;          // 锁定后 Agent 不得改
    degenerate: boolean;      // 面积过小/轮廓自交，仅展示
  };
  provenance: {
    layerIds: number[];       // 来自哪些 SVG entry
    sourcePaths: number;      // 原始路径数
    confidence: number;       // 0..1，角色判定置信度
  };
}

export interface MaterialSlot {
  id: MaterialSlotId;
  name: string;
  kind: 'metal' | 'enamel' | 'matte' | 'glass' | 'holo';
  baseColor: [number, number, number]; // sRGB 0..255；albedo 可覆盖
  metalness: number;   // 0..1
  roughness: number;   // 0..1
  ior: number;         // 1..2.5
  clearcoat: number;   // 0..1（3D）
  clearcoatRoughness: number;
  specular: number;    // 0..1
  shininess: number;   // 1..256
  holo: { enabled: boolean; strength: number; hueSpeed: number };
  recipeId?: string;   // 关联材质库配方
}

export interface Motif {
  id: string;
  kind: 'none' | 'engine-turn' | 'brushed' | 'guilloche' | 'wave' | 'sunray' | 'stipple';
  scope: 'global' | 'region';
  regionIds?: RegionId[];   // scope=region 时必填
  density: number;          // 2..48
  depth: number;            // 0..8（px@2048 高度）
  angle: number;            // -90..90
  blur: number;             // 0..1
  falloff: number;          // 0..2
  seed: number;             // 程序化可复现
}

export interface BaseSpec {
  enabled: boolean;
  shape: 'circle' | 'square' | 'diamond' | 'triangle' | 'pentagon'
       | 'hexagon' | 'octagon' | 'star' | 'shield';
  radiusScale: number;      // 0.6..2
  borderWidth: number;      // 0..120 px@2048
  borderMaterial: MaterialSlotId;
  fillColor: [number, number, number]; // 0..1
  offset: [number, number]; // px@2048
  dome: number;             // 0..30 px@2048
  height: number;           // 0..1
}

export interface LightSpec {
  preset: 'studio' | 'soft' | 'contrast' | 'custom';
  px: number; py: number;   // -1..1
  intensity: number;        // 0..3
  ambient: number;          // 0..1.5
  fill: number;             // 0..1.5
  color: [number, number, number];
}

export interface ExportSpec {
  format: 'png';
  size: 1024 | 2048 | 4096;
  padding: number;          // 0.06 = 6% 对称留白
  cleanEdges: boolean;      // alpha 清理 + 2× 超采样
  background: 'transparent';
}
~~~

### 2.2 约束表

| 字段 | 约束 | 校验失败处理 |
| --- | --- | --- |
| schema | 必须 badge/2 | 拒绝加载，走迁移 |
| regions[].id | 唯一、^r\d{3,}$ | 生成新 ID，记录 warning |
| contours.outer | ≥3 点、闭合面积 >0、无自交（允许轻微） | 标记 degenerate，不参与渲染 |
| materialSlot | 必须存在于 materials | 回退 m.gold |
| height.* | 0..1 | clamp |
| area | 总和 ≤1.02 | 记录 warning |
| regions.length | 1..120 | 超出按面积合并 |
| motifs[].regionIds | scope=region 时非空且存在 | 降级 global |
| export.size | 1024/2048/4096 | 回退 2048 |

### 2.3 示例 JSON（截取 3 个区域）

~~~json
{
  "schema": "badge/2",
  "id": "badge-2026-reading-001",
  "revision": 7,
  "meta": {
    "name": "阅读成就·2026",
    "createdAt": 1763000000000,
    "updatedAt": 1763003600000,
    "source": { "kind": "svg", "fileName": "reading.svg", "width": 1536, "height": 1536, "hash": "sha256:..." }
  },
  "canvas": { "size": 2048, "contentBox": [0.04, 0.04, 0.92, 0.92] },
  "base": {
    "enabled": true, "shape": "hexagon", "radiusScale": 1.15,
    "borderWidth": 30, "borderMaterial": "m.gold.24k",
    "fillColor": [0.09, 0.13, 0.24], "offset": [0, 0], "dome": 10, "height": 0.06
  },
  "regions": {
    "version": 2, "coordinate": "norm01", "width": 2048, "height": 2048,
    "rootIds": ["r001"],
    "stats": { "total": 3, "byRole": { "frame-rim": 1, "enamel-band": 1, "relief": 1 }, "importMs": 412, "fallback": false },
    "regions": [
      {
        "id": "r001", "name": "外框外环", "role": "frame-rim",
        "contours": { "outer": [[{"x":0.5,"y":0.03},{"x":0.93,"y":0.25},{"x":0.93,"y":0.75},{"x":0.5,"y":0.97},{"x":0.07,"y":0.75},{"x":0.07,"y":0.25}]], "holes": [] },
        "bbox": [0.07, 0.03, 0.86, 0.94], "area": 0.42, "centroid": {"x":0.5,"y":0.5},
        "parentId": null, "depth": 0,
        "albedo": [212, 175, 55], "albedoSource": "quantized",
        "materialSlot": "m.gold.24k",
        "height": { "base": 0.12, "relief": 0.62, "bevel": 0.35, "smooth": 0.5 },
        "flags": { "selectable": true, "locked": false, "degenerate": false },
        "provenance": { "layerIds": [0, 1], "sourcePaths": 12, "confidence": 0.94 }
      },
      {
        "id": "r002", "name": "珐琅底", "role": "enamel-band",
        "contours": { "outer": [[{"x":0.5,"y":0.10},{"x":0.86,"y":0.29},{"x":0.86,"y":0.71},{"x":0.5,"y":0.90},{"x":0.14,"y":0.71},{"x":0.14,"y":0.29}]], "holes": [] },
        "bbox": [0.14, 0.10, 0.72, 0.80], "area": 0.31, "centroid": {"x":0.5,"y":0.5},
        "parentId": "r001", "depth": 1,
        "albedo": [131, 36, 34], "albedoSource": "sampled",
        "materialSlot": "m.enamel.red",
        "height": { "base": 0.05, "relief": 0.1, "bevel": 0.2, "smooth": 0.7 },
        "flags": { "selectable": true, "locked": false, "degenerate": false },
        "provenance": { "layerIds": [2], "sourcePaths": 1, "confidence": 0.88 }
      },
      {
        "id": "r003", "name": "书本浮雕", "role": "relief",
        "contours": { "outer": [[{"x":0.4,"y":0.38},{"x":0.6,"y":0.38},{"x":0.6,"y":0.62},{"x":0.4,"y":0.62}]], "holes": [] },
        "bbox": [0.4, 0.38, 0.2, 0.24], "area": 0.022, "centroid": {"x":0.5,"y":0.5},
        "parentId": "r002", "depth": 2,
        "albedo": [236, 196, 106], "albedoSource": "manual",
        "materialSlot": "m.gold.brushed",
        "height": { "base": 0.12, "relief": 0.85, "bevel": 0.45, "smooth": 0.35 },
        "flags": { "selectable": true, "locked": false, "degenerate": false },
        "provenance": { "layerIds": [3, 4, 5], "sourcePaths": 3, "confidence": 0.91 }
      }
    ]
  },
  "materials": {
    "m.gold.24k": { "id": "m.gold.24k", "name": "24K 高抛金", "kind": "metal", "baseColor": [255, 205, 80], "metalness": 1.0, "roughness": 0.16, "ior": 1.5, "clearcoat": 0.2, "clearcoatRoughness": 0.12, "specular": 0.9, "shininess": 96, "holo": { "enabled": false, "strength": 0.5, "hueSpeed": 0.3 } },
    "m.enamel.red": { "id": "m.enamel.red", "name": "深红珐琅", "kind": "enamel", "baseColor": [131, 36, 34], "metalness": 0.05, "roughness": 0.28, "ior": 1.5, "clearcoat": 1.0, "clearcoatRoughness": 0.08, "specular": 0.6, "shininess": 64, "holo": { "enabled": false, "strength": 0.5, "hueSpeed": 0.3 } },
    "m.gold.brushed": { "id": "m.gold.brushed", "name": "拉丝金", "kind": "metal", "baseColor": [212, 175, 110], "metalness": 0.95, "roughness": 0.34, "ior": 1.5, "clearcoat": 0.1, "clearcoatRoughness": 0.2, "specular": 0.8, "shininess": 52, "holo": { "enabled": false, "strength": 0.5, "hueSpeed": 0.3 } }
  },
  "motifs": [
    { "id": "mo1", "kind": "engine-turn", "scope": "region", "regionIds": ["r002"], "density": 18, "depth": 2.2, "angle": 0, "blur": 0.35, "falloff": 0.7, "seed": 17 }
  ],
  "light": { "preset": "studio", "px": -0.35, "py": -0.35, "intensity": 1.4, "ambient": 0.4, "fill": 0.5, "color": [1, 1, 1] },
  "export": { "format": "png", "size": 2048, "padding": 0.06, "cleanEdges": true, "background": "transparent" },
  "ui": { "selectedRegionId": "r003", "activeTab": "regions" }
}
~~~

### 2.4 与总册 3.1 的字段映射（唯一真源）

> **规则**：持久化 JSON 用总册 `BadgeSpec v2` 字段；运行时用本册的 `RegionGraph` 投影。两者通过 `spec.toCanonical()` / `spec.toRuntime()` 适配，必须有双向 round-trip 单测；**禁止出现第二套 schema**。

| 总册字段（持久化） | 本册字段（运行时投影） | 转换 |
| --- | --- | --- |
| `version:'2.0'` | `schema:'badge/2'` + `revision` | 适配器映射；schema 只做版本校验 |
| `canvas.size` | `canvas.size` / `regions.width,height` | 同值，默认 2048 |
| `canvas.padding` | `export.padding` | 同义（0..0.12 分数）；px = round(padding * size) |
| `silhouette` | `base` | 字段逐一映射：shape/radiusScale/borderWidthPx↔borderWidth/borderMaterialId↔borderMaterial/fillColor/domeMm↔dome/offsetPx↔offset |
| `regions: Region[]` | `regions.regions[]` | 数组 ↔ 树；`parentId` 保持 |
| `palette` | 每区域 `albedo` | 全局色板是派生缓存；真源仍是区域 albedo |
| `materials` | `materials` | `MaterialSpec` 四轴 → `MaterialSlot` 数值（见 03 第 5 章） |
| `motifs` | `motifs[]` | map key = motif.id；scope/regionIds 保留 |
| `light` | `light` | `keyDirection` ↔ `px/py`（球面反算）；env 字段 3D 用，2D 用近似 |
| `export` | `export` | size/padding/cleanEdges/background 同义；format 固定 png |
| `meta` | `meta` | 同义；hash/尺寸保留 |

| 总册 Region 字段 | 本册 Region 字段 | 转换 |
| --- | --- | --- |
| `kind` | `role` | 见下方角色映射；`kind` 是渲染语义，`role` 是部件语义 |
| `pathData` | `contours` | 矢量化后互转；运行时优先 contours，导出可序列化 pathData |
| `color` | `albedo` | `#RRGGBB` ↔ `[r,g,b] 0..255` |
| `materialId` | `materialSlot` | 同义；`materialSlot` 是 `materials` 的 key |
| `height` | `height` | 同义（base/relief/bevel/smooth，0..1） |
| `motifId` | `motifs[].id` + `scope` | 区域 motif 优先；缺省继承全局 |
| `visible/locked/z` | `flags` + `depth` | visible↔selectable、locked↔locked；z 由 depth + 绘制顺序派生 |
| `role` | `role` | 见角色映射 |

**角色映射（总册 ↔ 本册）**

| 总册 `role` | 本册 `Role` | 说明 |
| --- | --- | --- |
| frame | frame-rim | 外金属环 |
| step | frame-step | 内台阶 |
| plate / enamel | enamel-band | 主平面/珐琅分区 |
| relief | relief | 主体浮雕 |
| wire | line | 金线/分隔线 |
| text | text | 数字/文字 |
| backplate | background | 背板/底 |
| — | accent | 小面积点缀，总册可归入 plate |

**运行时缓冲映射**

| 总册 `RegionGraph` 缓冲 | 本册运行时缓冲 | 说明 |
| --- | --- | --- |
| `idMap` | `uRegionTex` + CPU `regionId[]` | R/G 16bit id，B 材质槽，A 角色 |
| `albedo` | `uAlbedoTex` | RGBA8 sRGB |
| `height` | `uHeightTex` / `uPaletteTex` row1 | R8 或 16bit 打包 |
| `orm` | `uPaletteTex` row0 | metalness/roughness/ior/flags |
| `byId/parentOf/childrenOf` | `RegionGraph` 内存索引 | 与 spec.regions 同步 |

---

## 3. 导入管线

### 3.1 SVG 路径（9 步）

| 步骤 | 做什么 | 实现要点 | 失败/降级 |
| --- | --- | --- | --- |
| S1 解析 | 保留 fillColor、strokeColor、opacity、fillRule、transform、group、z 序 | svg-parser.parseDetailed()；**删除 isMaskEntry 过滤**，背景只标记不丢弃 | XML 错误→toast，不进入区域图 |
| S2 归一化 | viewBox / width·height → 2048²，内容居中，2% 安全边 | 复用 sdf.baseAwareViewBox 的取景逻辑（sdf.js:259） | 无 viewBox → 用 bbox |
| S3 albedo 栅格 | Canvas2D 按绘制顺序绘制真实颜色，透明底 | globalCompositeOperation=source-over；文字也画 | 跨域图片→跳过并警告 |
| S4 背景剔除 | 四角 flood fill + 颜色距离；可选「保留背板」 | Lab ΔE>6 视为背景；若背景占比 >60% 则自动保留为 background 区域 | 无法判定→全保留 |
| S5 颜色量化 | Lab 空间 median cut / k-means，≤8 主色 | 先 4× 下采样统计直方图，再映射回 2048 | 渐变→色带，提示人工修 |
| S6 连通域 | 每个量化色做 4 邻域 BFS；标记面积/bbox/中位色 | Uint32 label + 队列；先腐蚀 1px 去抗锯齿边 | 组件 >200 → 512² 只做选择 |
| S7 轮廓 | marching squares（2048 栅格）→ RDP ε=0.5px → 归一化 | 外轮廓 CCW、洞 CW；轮廓点距 ≥0.5px | 自交→简化失败则标记 degenerate |
| S8 层级 | 包含树：按 bbox 面积排序，点测试确定 parent/depth | 复用 pointInPolygon（contours.js:15）加速 | 歧义→挂 root |
| S9 角色/材质 | 规则 + 置信度；写 RegionGraph | 见 3.4；默认材质按角色 | 低置信→accent + 待确认 |

**线条/金线语法**（关键）：

- SVG 中 fill=none 且 stroke 的路径，不进入填充区域，而生成 role=line 的**中心线**区域：用 strokeSdf.extractGeometry（js/stroke-sdf.js:124）取中心线，按 strokeWidth 生成带宽轮廓；line.color = strokeColor，line.width = strokeWidth / viewBoxSize。
- 细长填充（长宽比 >8 且短边 <4px@2048）也归为 line，避免被当成碎片。
- 金线优先级：strokeColor 亮度 >0.65 且饱和度 <0.35 → 默认 m.gold.24k；否则按原色。
- 线条不参与颜色量化，避免被量化成两个色块；它作为 overlay 区域叠在填充区域之上。

### 3.2 PNG 路径（6 步）

| 步骤 | 做什么 | 与 SVG 的差异 |
| --- | --- | --- |
| P1 解码 | createImageBitmap → 2048² 居中 | 无矢量层级 |
| P2 alpha 裁切 | alpha>0.5 为前景；全不透明则四角 flood fill | 背景可能是白底 |
| P3 量化 | 同上，≤8 色；先中值滤波 3×3 | 照片类稿子会碎，需限制组件数 |
| P4 连通域 | 同上；256² 预览先跑一遍估算组件数 | 组件多时先降采样 |
| P5 轮廓 | 同上；线条检测用距离变换细度 <2px | 无 stroke 语义，线宽由细度估 |
| P6 角色 | 无图层证据，置信度整体 ×0.8；UI 强制人工确认 | 默认进入「待确认」 |

### 3.3 阈值表（2048² 基准）

| 参数 | 默认 | 可调 | 说明 |
| --- | --- | --- | --- |
| 目标分辨率 | 2048 | 1024/2048 | 512 只用于选择降级 |
| 主色数 | 8 | 4..12 | 超过则合并 ΔE 最小 |
| 背景 ΔE | 6 | 2..12 | Lab |
| 最小区域面积 | 0.02%（≈839px） | 0.005..0.1% | 小于则并入邻域 |
| 最大区域数 | 120 | 60..200 | 超过按面积升序合并 |
| 碎片阈值 | 64px | 16..256 | 直接删除 |
| 洞填充 | 400px | 0..2000 | 小于则填 |
| RDP ε | 0.5px | 0.25..1.5 | 归一化后换算 |
| 轮廓最小点距 | 0.5px | — | 防退化 |
| 线条短边 | 4px | 2..8 | 细长判定 |
| 线条长宽比 | 8 | 4..16 | 细长判定 |
| 降级触发 | 组件>200 | — | 512² 只做选择，不导出 |

### 3.4 角色判定规则（按优先级）

| 角色 | 规则 | 置信度 |
| --- | --- | --- |
| frame-rim | depth=0、面积最大、bbox 近似外接、环状（有洞或包围其他） | 0.9 |
| frame-step | depth=1、紧贴 frame-rim、环宽 2–8% | 0.85 |
| enamel-band | depth 1–2、面积 >5%、颜色饱和度 >0.25、非环 | 0.8 |
| relief | depth≥2、面积 0.05–8%、bbox 紧凑、位于中心/上方、颜色与底色对比 >25 | 0.7 |
| text | 宽高比 0.3–3、笔画细、多个同色小组件、位于下方/环上 | 0.65（若来自 text 元素则 0.95） |
| line | 细长/描边/金线 | 0.9 |
| accent | 其余小面积 | 0.5 |
| background | 被所有区域覆盖、面积 >60%、低饱和 | 0.8 |

> 规则只做「初判」，UI 必须提供角色下拉 + 批量改角色；Agent 只能改 confidence<0.8 的区域，且需人工确认。

### 3.5 输出物

~~~ts
interface BuildResult {
  spec: BadgeSpec;
  textures: {
    albedo: Uint8Array;    // 2048*2048*4
    regionId: Uint8Array;  // R+G=id, B=slot, A=role
    height: Uint8Array;    // 2048*2048*1（可 1024）
    palette: Uint8Array;   // 256*2*4
  };
  warnings: { code: string; message: string; regionId?: string }[];
  timings: Record<'parse'|'raster'|'quantize'|'cc'|'contour'|'hierarchy'|'texture', number>;
}
~~~

**失败策略**：任一步异常都不得让工作台白屏。buildRegionGraph 捕获后返回 spec.regions.stats.fallback=true + 空区域图；main.js 走旧管线（uHasRegions=0），toast 说明「区域化失败，已回退单材质模式」。

---

## 4. 2D 渲染改造（WebGL1）

### 4.1 贴图布局

| 纹理 | 格式 | 尺寸 | 内容 | 更新时机 | 显存@2048 |
| --- | --- | --- | --- | --- | --- |
| uSdfTex | RGBA8 | 2048² | R+G 全图形距离，B+A 外轮廓 | 导入/模式/底座取景 | 16MB |
| uBaseSdfTex | RGBA8 | 2048² | 底座固体 + 边框 | 底座几何变化 | 16MB |
| uAlbedoTex | RGBA8 | 2048² | sRGB 最终色 + 覆盖 alpha | 导入/改色 | 16MB |
| uRegionTex | RGBA8 | 2048² | R+G 16bit regionId，B 材质槽，A 角色 | 导入/区域编辑 | 16MB |
| uHeightTex | R8 | 1024² | 区域高度 0..1（不含 SDF 倒角） | 区域高度/纹样 | 1MB |
| uPaletteTex | RGBA8 | 256×2 | row0: metalness/roughness/ior/flags；row1: heightBase/bevel/relief/lineWidth | 材质编辑 | 2KB |
| uSampler | — | 视口 | Pixi 当前帧 | 每帧 | — |

**纹理单元预算**：uSampler + uSdfTex + uBaseSdfTex + uAlbedo + uRegion + uHeight + uPalette = 7，低于 WebGL1 最低保证 8；留 1 个给后续遮罩。若设备 MAX_TEXTURE_IMAGE_UNITS < 8，合并 uHeight 到 uRegion 的 A 通道（见 7.3 降级）。

### 4.2 片元改造（index.html 着色器）

新增 uniform：

~~~glsl
uniform sampler2D uAlbedoTex;
uniform sampler2D uRegionTex;
uniform sampler2D uHeightTex;
uniform sampler2D uPaletteTex;
uniform float uHasRegions;     // 0 = 旧管线，1 = 区域管线
uniform float uSelectedId;     // 0 = 无选中
uniform float uRegionDebug;    // 0 正常，1 ID，2 albedo，3 高度，4 材质槽
~~~

新增函数（建议插在 heightAt 之前）：

~~~glsl
vec4 regionSample(vec2 uv) { return texture2D(uRegionTex, uv); }
float regionId(vec4 r) { return r.r * 65280.0 + r.g * 255.0; }
vec4 palettePbr(float slot) { return texture2D(uPaletteTex, vec2((slot + 0.5) / 256.0, 0.125)); }
vec4 paletteHeight(float slot) { return texture2D(uPaletteTex, vec2((slot + 0.5) / 256.0, 0.625)); }
~~~

高度公式改为：

~~~glsl
float heightAt(vec2 uv) {
  float h = (uBaseEnabled > 0.5) ? baseHeightAt(uv + uBaseOffsetPx / uSdfSize) : 0.0;
  vec2 suv = shapeUv(uv);
  vec4 t = texture2D(uSdfTex, suv);
  float m = maskDist(t);
  if (m <= 0.0 && uHasRegions < 0.5) return h;

  if (uHasRegions > 0.5) {
    vec4 r = regionSample(suv);
    float slot = floor(r.b * 255.0 + 0.5);
    vec4 ph = paletteHeight(slot);
    float base = ph.r;           // 区域基准高度
    float relief = ph.b;         // 区域浮雕
    float bevel = ph.g;          // 区域倒角
    h += base + relief * smoothstep(0.0, 1.0, 1.0 - clamp(m / max(bevel, 0.001), 0.0, 1.0));
  } else {
    h += uReliefHeight * (1.0 - smoothstep(rStart, rStart + uReliefSoft, m));
  }

  float o = max(outerDist(t), 0.0);
  float uu = o / max(uChamferWidth, 0.5);
  h += uChamferHeight * smoothstep(0.0, pk, uu) * (1.0 - smoothstep(pk, 1.0, uu));
  h += texHeight(suv, m);
  return h;
}
~~~

颜色改为：

~~~glsl
vec4 ra = texture2D(uRegionTex, suv);
float slot = floor(ra.b * 255.0 + 0.5);
vec4 pbr = palettePbr(slot);
vec3 albedo = texture2D(uAlbedoTex, suv).rgb;
Mat mt = matShape();
mt.baseColor = mix(mt.baseColor, albedo, uHasRegions);
mt.metallic = mix(mt.metallic, pbr.r, uHasRegions);
mt.roughness = mix(mt.roughness, pbr.g, uHasRegions);
mt.ior = mix(mt.ior, 1.0 + pbr.b * 1.5, uHasRegions);
~~~

**顺序**：albedo → palette 材质 → 高度/法线 → Blinn-Phong → 金线高光（线条区域天然金属）→ 选中 overlay（shader 外）。

**Debug 视图**扩展：

| uRegionDebug | 输出 |
| --- | --- |
| 1 | regionId 伪彩（id * 0.618 取 fract） |
| 2 | albedo 原色 |
| 3 | height 灰度 |
| 4 | 材质槽伪彩 |

### 4.3 per-region 材质与高度

- uPaletteTex row0 的 4 个通道：R=metalness, G=roughness, B=(ior-1)/1.5, A=flags（bit0 线条、bit1 珐琅、bit2 全息、bit3 锁定）。
- row1：R=height.base, G=bevel, B=relief, A=lineWidth。
- 每次编辑区域材质只改 palette 中对应 2 个纹素，paletteTexture.update()，**不重烘 albedo、不重算 SDF**。
- 区域改色：只更新 uAlbedo 对应 bbox 矩形（gl.texSubImage2D），避免整张 16MB 重传；MVP 可先整张更新（<8ms）。
- 区域高度：更新 uHeight 对应矩形；若使用解析高度（4.2）则只改 palette，零贴图更新。
- 纹样 Motif：MVP 复用现有 texHeight 的 program 参数，按 scope 用 regionId 掩码；多 motif 时取最大深度叠加，P2 再考虑分层。

### 4.4 2D 拾取

**首选 CPU 采样**（js/picking.js）：

~~~ts
pick2D(px: number, py: number, view: { scale: number; offset: [number,number]; dpr: number }, spec): RegionId | null
// 1. 屏幕 → canvas 坐标
// 2. 反视图变换 → sdfUv（renderer.js 的 uViewScale/uViewOffset）
// 3. 反 shapeUv → badgeUv（除以 shapeScale、减 offset）
// 4. x = floor(u*2048), y = floor((1-v)*2048)  ← 注意 SDF 纹理 y 轴
// 5. id = regionId[y*2048+x]；0 表示空白
~~~

- 复杂度 O(1)，无需 readPixels，不阻塞 GPU；指针移动 16ms 节流。
- 边界容差：命中空白时向外扩 1px 搜索 8 邻域，解决抗锯齿缝。
- 选中优先级：line > text > relief > enamel > frame；Alt+点击循环重叠区域。
- 悬停：只更新 overlay，不改 spec/history；点击才写 spec.ui.selectedRegionId，材质编辑才进 undo。
- GPU 校验通道（可选）：1×1 RenderTexture + readPixels 仅在「2D/3D ID 不一致」诊断时启用，避免每帧回读。

**选中 overlay**：用 PIXI.Graphics 按 Region.contours 画 2px 高亮 + 4px 外发光，缩放到视图；虚线用 lineStyle 分段。好处：不增加片元采样，导出时不包含选中态。

### 4.5 实时预览 vs 重建边界

| 操作 | 目标耗时 | 机制 |
| --- | --- | --- |
| 材质/颜色/金属度/粗糙度 | ≤8ms | palette 2 纹素 + uniform |
| 区域高度/倒角 | ≤16ms | palette row1 + height 局部 |
| 纹样密度/角度 | ≤16ms | uniform |
| 图案位置/缩放 | ≤1ms | 纯 UV |
| 导入/区域拓扑 | 250–800ms | 全量 region-map + SDF |
| 预览分辨率 | 300–900ms | 全量重烘 |
| 导出 2048 | ≤3s | 离屏串行 |

---

## 5. 3D 查看器改造

### 5.1 几何来源

P1（MVP）：

1. 外轮廓：优先 RegionGraph.rootIds 中 frame-rim 的 outer；无区域时回退 baseSdf 形状（保持现状）。
2. THREE.Shape + holes → ExtrudeGeometry({ depth: thickness*2, bevelEnabled:true, bevelSize, bevelThickness, bevelSegments:3, curveSegments:64 })。
3. 前盖：ShapeGeometry(outline)，单独 mesh，z = depth/2 + 0.001，避免与侧壁 z-fighting。
4. 背面：ShapeGeometry 旋转 180°，金属封板。
5. 底座：若 base.enabled，底座环/底板单独 mesh（复用 baseSdf 形状点）。

P2（真实浮雕）：

- 仅对 role in {relief, text, line} 且 height.relief>0.25 的区域，用其 contours 建 ExtrudeGeometry，depth = region.height.relief * badgeThickness；按 materialSlot 合并（BufferGeometryUtils.mergeGeometries），draw call ≤ 材质槽数（≤8）。
- 其余区域仍在贴图前盖上；两者深度测试，避免重叠闪烁。

### 5.2 前盖 UV（必须与 2D 完全一致）

~~~js
// badge 归一化坐标 (u, v)，v 向上；纹理 v 向下
u = (x - bbox.minX) / bbox.w;
v = 1.0 - (y - bbox.minY) / bbox.h;
~~~

现有 viewer3d.buildGeometry（js/viewer3d.js:213-219）用 uv=(cx+x*k,(1-cy)+y*k) 贴整张渲染图；P1 改为直接用 ShapeGeometry 的 position 计算 uv，并在 refreshTexture 时把 renderBadge 的取景参数（baseAwareViewBox）一并写入 frontUV，保证 2D 截图与 3D 贴面同框。若底座开启，前盖 UV 仍以图案 bbox 为准，底座由独立 mesh 承担，避免底座缩放拉伸图案。

### 5.3 per-region PBR（three.js r160，onBeforeCompile）

保留 MeshPhysicalMaterial 以继承 IBL/色调映射，只替换贴图查表段：

~~~js
const mat = new THREE.MeshPhysicalMaterial({
  map: albedoTexture,            // sRGB
  normalMap: heightNormalTexture,
  normalScale: new THREE.Vector2(0.8, 0.8),
  metalness: 1.0, roughness: 0.3, clearcoat: 0.4,
});
mat.onBeforeCompile = (shader) => {
  shader.uniforms.uRegionTex = { value: regionTexture };
  shader.uniforms.uPaletteTex = { value: paletteTexture };
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec2 vBadgeUv;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBadgeUv = uv;');
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', '#include <common>\nvarying vec2 vBadgeUv;\nuniform sampler2D uRegionTex; uniform sampler2D uPaletteTex;\nvec4 readPalette(float slot, float row) { return texture2D(uPaletteTex, vec2((slot + 0.5) / 256.0, row)); }')
    .replace('#include <metalnessmap_fragment>', 'vec4 rg = texture2D(uRegionTex, vBadgeUv);\nfloat slot = floor(rg.b * 255.0 + 0.5);\nvec4 pbr = readPalette(slot, 0.125);\nfloat metalnessFactor = pbr.r;\nfloat roughnessFactor = pbr.g;')
    .replace('#include <roughnessmap_fragment>', '')
    .replace('#include <map_fragment>', 'vec4 sampledDiffuseColor = texture2D(map, vMapUv);\ndiffuseColor *= sampledDiffuseColor;');
};
mat.customProgramCacheKey = () => 'badge-region-v1';
~~~

注意：

- three r160 的 map 使用 vMapUv；若版本升级，customProgramCacheKey 必须带版本号，防止旧 program 缓存。
- normalMap 由 uHeight 经 Sobel 生成（CPU 或离屏 shader），分辨率 1024² 足够；normalScale 由材质槽的 height.relief 调制（uniform 级，MVP 不做逐区域强度）。
- clearcoat 逐区域无法用 uniform 实现；P1 取选中材质槽的值，P2 用第二个 MeshPhysicalMaterial 分组。

### 5.4 2D/3D 同 ID 拾取

~~~ts
pick3D(raycaster, pointer, camera, spec): { regionId, uv, point, object } | null
// 1. raycaster.setFromCamera(pointer, camera)
// 2. intersectObjects([frontMesh, sideMesh, backMesh, baseMesh], false)
// 3. 若命中 frontMesh：uv = intersection.uv；x=floor(uv.x*2048), y=floor((1-uv.y)*2048)
//    id = regionId[y*2048+x]；为 0 时扩 1px
// 4. 侧壁/背面/底座返回伪 ID：__side__ / __back__ / __base__
~~~

- 点击与拖拽区分：pointerdown 记录位置，pointerup 位移 <4px 才拾取（现有 pick 在 pointermove 里做 hover，需改为节流）。
- 选中高亮：用 LineSegments 按选中区域轮廓画在 z=depth/2+0.01；hover 用更细线。
- 侧壁拾取：不再依赖 face.materialIndex；命中侧壁 → 伪 ID，侧栏显示「侧壁/厚度」，可改整体侧面材质。
- 2D 选中 → 3D 高亮：inspector 广播 region:selected，viewer3d 重建 outline；3D 选中 → 2D 选中，反向同理。

### 5.5 侧壁、背板、IBL

- 侧壁：MeshStandardMaterial，颜色取 frame-rim 材质槽的 baseColor，metalness/roughness 同槽；厚度来自 spec（新增 thickness，默认 0.06）。
- 背板：金属封板 + 轻微拉丝法线；不参与点选材质编辑（伪 ID 单独面板）。
- IBL：保留 buildEnv（viewer3d.js:85）的 studio/soft/contrast 三套程序化环境；新增 envMapIntensity 按材质槽（MVP 全局 1.0）；scene.environment = pmremTexture，renderer.toneMapping = ACESFilmicToneMapping，outputColorSpace = SRGBColorSpace。
- 背景：透明（alpha:true）以匹配 2D 棋盘格；需要「工作室背景」时用 CSS 渐变而非 scene.background，导出仍透明。

### 5.6 更新机制

| 变化 | 动作 |
| --- | --- |
| 材质/颜色 | paletteTexture.needsUpdate = true，不重建几何 |
| 区域高度 | 重烘 height/normal 贴图，不重建几何 |
| 区域轮廓/导入 | 重建 front/side/back 几何 + UV |
| 底座形状 | 重建底座 mesh + 前盖取景 |
| 选中/悬停 | 只更新 outline，不动材质 |

---

## 6. 文件级改动清单

### 6.1 现有文件

| 文件 | 改动 | 新增/修改函数（签名） | 风险 |
| --- | --- | --- | --- |
| js/svg-parser.js | 保留颜色/描边/分组/z；不再用亮度过滤 | parseDetailed(text): ParsedDoc；walk 增加 strokeColor/opacity/group/z；isMaskEntry 标记 deprecated | 旧调用方兼容 |
| js/contours.js | 保留旧 API；抽出 marching squares/RDP 供 region-map 复用 | traceMask(mask, w, h, eps): Pt[][]；rdp(points, eps): Pt[]；pointInPolygon 复用 :15 | 轮廓方向/洞判定 |
| js/sdf.js | 接受外部 mask/region 取景；保留旧 generate | rasterize(parsed, size, opts): {albedo, mask}；generateFromMask(mask, res, opts): SdfOut；generate 内部改调 | 双通道打包不能变 |
| js/base-sdf.js | 暴露形状点供 3D 使用 | shapePoints(shape, R): Pt[]（现有 makeShapeSdf 内部逻辑 :103） | 低 |
| js/renderer.js | 绑定区域纹理；2D 拾取转发；选中 overlay | setRegionTextures(tex): void；updateRegionTexture(name, subRect?): void；pickAt(clientX, clientY): RegionId；setSelection(id): void | Pixi 纹理单元/预乘 |
| js/shader.js | 新 uniform 与纹理绑定；sync 扩展 | createRegionUniforms(): object；syncRegionUniforms(uniforms, spec, tex)；selfCheck() 增加贴图完整性 | uniform 预算 |
| index.html（shader） | 新增 4 sampler + 3 float；height/颜色分支 | 见 4.2；保留 uHasRegions=0 旧路径逐位兼容 | GLSL ES 1.00 无结构体数组 |
| js/exporter.js | 导出使用区域纹理；4096 分级 | renderBadge(spec, size, opts) 改为收 spec；exportPng(spec)；cleanAlpha(canvas) | 内存峰值 |
| js/viewer3d.js | 轮廓几何、前盖 UV、region 材质注入、同 ID 拾取 | buildFromSpec(spec)；buildFrontMaterial(tex)；pickRegion(pointer)；syncTextures(tex) | three 版本/UV 朝向 |
| js/main.js | 引入 spec；导入管线；选择状态；undo 快照改 spec | importSource(text|bitmap, name)；patchSpec(patch)；snapshotSpec()；applySpec(spec)；保留 applyParam 兼容 | 旧 state 双写期 |
| js/ui.js | 新增区域/材质/检查器面板；控件 ID | initRegions()；updateRegionList()；updateInspector()；bindRegionControls() | 面板高度/滚动 |
| js/tracker.js | 事件从参数 diff 改为 spec diff | trackSpec(spec)；batchUndo() | 时间线语义 |

### 6.2 新增文件

| 文件 | 核心 API | 说明 |
| --- | --- | --- |
| js/spec.js | createSpec(parsed, graph): BadgeSpec；validateSpec(spec): Issue[]；migrateV1(old): BadgeSpec；diffSpec(a,b): Patch[]；applyPatch(spec, patch): BadgeSpec | 无渲染依赖，可单测 |
| js/palette.js | extractPalette(imageData, maxColors): Palette；medianCut(pixels, k): RGB[]；lab(rgb): Lab；deltaE(a,b): number；snapColor(rgb, palette, maxDE): RGB；buildPaletteTexture(slots): Uint8Array | Lab 用 sRGB→XYZ→Lab |
| js/region-map.js | buildRegionGraph(input, opts): BuildResult；rasterizeEntries(parsed, size): ImageData；quantize(image, k): Uint8Array；connectedComponents(labels, w, h): Component[]；marchingSquares(mask, w, h): Pt[][]；simplify(contours, eps): Pt[][]；buildHierarchy(regions): void；assignRoles(regions): void；rasterizeRegionIds(regions, size): Uint8Array；buildHeightTexture(regions, size): Uint8Array | 纯计算，可在 Worker 跑 |
| js/picking.js | pick2D(...)；pick3D(...)；hitTestRegion(region, pt)；cycleOverlap(ids, dir) | 2D/3D 共用 ID 语义 |
| js/inspector.js | mount(el, spec, callbacks)；renderRegionList()；renderMaterialEditor(regionId)；renderQualityPanel() | 右侧栏，避免 ui.js 继续膨胀 |
| js/textures.js（可选） | createDataTexture(data,w,h,format)；updateSubTexture(tex, rect, data)；disposeAll() | Pixi/three 两套适配 |
| test/test-spec.cjs | 30+ 断言：默认值、校验、迁移、diff | Node 直跑 |
| test/test-region-map.cjs | 合成圆/方/环、重叠、937 路径样例、阈值/降级 | 基准图 + 快照 |
| test/test-picking.cjs | 2D/3D 同 ID、边界容差、重叠循环 | 纯函数 |

### 6.3 面板与控件（index.html / ui.js）

| 区块 | 控件 ID | 行为 |
| --- | --- | --- |
| 区域列表 #sec-regions | #region-list、#region-search、#region-role-filter | 点击选中；Shift 多选；双击隔离 |
| 检查器 #sec-inspector | #insp-region-name、#insp-region-role、#insp-material-slot、#insp-height-base/relief/bevel、#insp-lock | 改角色/材质/高度；锁定防 Agent |
| 材质库 #sec-materials | #mat-slot-list、#mat-slot-color、#mat-metalness、#mat-roughness、#mat-ior、#mat-holo | 新建/复制/应用到选中区域 |
| 质量门 #sec-quality | #quality-list、#btn-quality-run | 金线连续、边缘黑点、alpha 对称、对比度 |
| 调试 | #sel-region-debug | 正常/ID/albedo/height/slot |

现有 #sec-3d（index.html:581）保留；新增 #sec-regions 放在 #sec-prompt 之后、#sec-3d 之前。init()（js/ui.js:328）内追加 initRegions()，resetAll()（:530）追加 updateRegionList()/updateInspector()。

### 6.4 逐步实施（每步可独立验收）

| 步骤 | 周期 | 交付 | 验收 |
| --- | --- | --- | --- |
| M0 基线护栏 | 1d | 现有 4 个 test 全绿；截图基线 8 张 | 像素 diff 0 |
| M1 spec + 迁移 | 2d | js/spec.js、test-spec；v1→v2 | 旧 session 可恢复；校验 30 断言 |
| M2 SVG 保色解析 | 2d | parseDetailed；彩色书本 SVG 保留填充 | 缩略图/区域图颜色数 ≥4 |
| M3 region-map（圆/方/环） | 3d | 合成图 3 区域；ID/轮廓/层级 | 面积误差 <2%；洞保留 |
| M4 region-map（937 路径） | 3d | 真实稿 120 区域；降级路径 | <1.5s；无白屏 |
| M5 2D 多贴图 | 4d | uAlbedo/uRegion/uHeight/uPalette + debug | 材质切换 <16ms；旧路径 diff 0 |
| M6 2D 拾取 + 检查器 | 3d | 点选/悬停/角色/材质编辑 | 命中率 100%；undo 可回 |
| M7 3D 轮廓 + 同 ID | 4d | 轮廓几何、前盖 UV、PBR 注入、拾取 | 2D/3D ID 一致；60fps@1024 |
| M8 导出 + 质量门 | 2d | 2048/4096、alpha 清理、5 项门 | 导出 <3s；边缘黑点 0 |
| M9 性能/降级/文档 | 2d | 预算报告、Tier 表、帮助 | 低端模拟可出图 |

> 关键路径：M1→M3→M5→M6；M7 可在 M5 后并行；M8 依赖 M5/M7。

---

## 7. 性能与内存预算

### 7.1 时间预算（2048² / 937 路径 / 120 区域 / 开发机）

| 阶段 | 目标 | 上限 | 备注 |
| --- | --- | --- | --- |
| SVG 解析 | 30ms | 80ms | DOMParser 一次性 |
| albedo 栅格 | 60ms | 120ms | Canvas2D |
| 量化 | 40ms | 90ms | 4× 下采样直方图 |
| 连通域 | 30ms | 80ms | 4 邻域 BFS |
| 轮廓 + RDP | 120ms | 250ms | 2048²，ε=0.5 |
| 层级/角色 | 20ms | 50ms | 点测试 |
| 区域贴图 | 40ms | 100ms | ID/height |
| **导入合计** | **340ms** | **800ms** | 不含 SDF |
| SDF 生成 | 700ms | 1500ms | 现有实测 937 路径 1.45s 需优化 |
| 2D 帧 | 8ms | 16ms | 1024²，7 sampler |
| 材质切换 | 5ms | 16ms | palette 上传 |
| 3D 帧 | 8ms | 16ms | 单网格 P1 |
| 2048 导出 | 1.8s | 3s | 串行队列 |
| 4096 导出 | 5s | 8s | 仅桌面，警告 |

### 7.2 内存预算

| 资源 | 1024² | 2048² | 4096² |
| --- | --- | --- | --- |
| SDF（RGBA） | 4MB | 16MB | 64MB |
| 底座 SDF | 4MB | 16MB | 64MB |
| albedo | 4MB | 16MB | 64MB |
| regionId | 4MB | 16MB | 64MB |
| height（R8） | 1MB | 4MB | 16MB |
| palette | 2KB | 2KB | 2KB |
| **GPU 合计** | **17MB** | **68MB** | **272MB** |
| CPU 峰值（mask/label/contours） | 30MB | 120MB | 480MB |

**4096 策略**：只允许导出时创建 albedo + SDF（128MB）；regionId/height 先用 2048 上采样，导出后立即 dispose()；低于 4GB 显存设备隐藏 4096 选项。

### 7.3 降级策略

| 档位 | 触发 | 行为 |
| --- | --- | --- |
| A 完整 | WebGL2 / 桌面 / MAX_TEXTURE_IMAGE_UNITS≥8 | 2048 预览、120 区域、全材质 |
| B 精简 | WebGL1 低端 / 纹理单元=8 / 显存 <512MB | 1024 预览、64 区域、关闭 holo、height 合并到 regionId 的 A 通道 |
| C 兼容 | 区域化失败 / MAX_TEXTURE_SIZE<4096 | uHasRegions=0，旧单材质管线；保留 SVG/底座/导出 |
| D 只读 | 移动端 / 内存不足 | 只展示 1024 PNG，不开放区域编辑 |

检测代码放在 renderer.init()：

~~~js
const gl = renderer.gl;
const maxTex = gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS);
const maxVec = gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_VECTORS);
const tier = (maxTex >= 8 && maxVec >= 64) ? 'A' : (maxTex >= 7 ? 'B' : 'C');
~~~

---

## 8. 迁移与兼容

### 8.1 旧 session（badge.session.v1）

~~~ts
// js/spec.js
function migrateV1(old: {
  params: any; svgText: string; svgName: string;
}): { spec: BadgeSpec; warnings: string[] } {
  // 1. 用旧 svgText 跑 region-map
  // 2. 所有区域先套 old.params.matKey 对应材质槽
  // 3. base/tex/layers/light/export 映射到 spec
  // 4. 失败 → spec.regions 为空 + legacyState 保留
}
~~~

- 启动顺序（js/main.js boot :625）：先读 badge.session.v2；没有则读 v1 → 迁移 → 成功写 v2；失败则旧路径渲染并 toast。
- 写盘策略：v2 写入成功后才删 v1；保留 v1 一份用于回滚。
- 版本字段：schema=badge/2；未来迁移表 1→2, 2→3，每步纯函数。

### 8.2 旧 SVG / 无区域

| 场景 | 行为 |
| --- | --- |
| 旧 SVG 解析失败 | 不进入区域图，旧管线渲染，toast |
| 区域数为 0 | uHasRegions=0；3D 回退底座形状贴图；导出正常 |
| 只有描边 | region-map 走 line-only：生成 line 区域，不生成填充；SDF 用 strokeSdf |
| 无底座 | 外轮廓取图案 outer；3D 仍可挤出 |
| 旧 localStorage 超 5MB | 不写 spec 轮廓，只写 SVG + 参数，启动重建 |
| 旧图片跨域 | 跳过该图，保留其余路径 |

### 8.3 兼容红线

- uHasRegions=0 时必须与当前渲染**逐像素一致**（M0 基线截图 diff 0）。
- 旧 API NS.app.applyParam/state/renderBadge 保留一个版本周期；新代码只走 patchSpec。
- 导出尺寸/透明/alpha 清理行为不变；新增字段不影响旧 PNG。

---

## 9. 验收与风险

### 9.1 单元测试

| 用例 | 断言 |
| --- | --- |
| spec 默认值 | 9 形状、22 材质、base 默认开启、export 2048 |
| spec 校验 | 重复 ID、缺失材质、非法角色、负面积均报 Issue |
| 迁移 v1→v2 | 参数无损；失败回退不抛异常 |
| 合成圆/方/环 | 区域数 1/1/2；洞保留；面积误差 <2% |
| 重叠 z 序 | 上层色不被下层覆盖；parent 正确 |
| 量化 | 8 色以内；ΔE 中位 <3 |
| RDP | 点数减少 ≥60%；最大偏差 <0.5px |
| picking | 中心/边界/空白/重叠循环均正确；2D/3D 同 ID |
| 降级 | 组件 201 → fallback=true；不崩溃 |

### 9.2 视觉回归

- 基准集：8 枚参考语法徽章（自绘，不照搬）+ 3 张合成图（圆/环/星）。
- 每张 1024² PNG，比较：区域边界（IoU≥0.97）、主色 ΔE≤3、金线连续（断点数=0）、alpha bbox 对称（±2px）、边缘黑点（0）。
- 2D vs 3D：同一点命中 ID 一致率 100%；albedo 色差 ΔE≤3。
- 旧路径：与 M0 基线逐像素 diff=0。

### 9.3 性能验收

| 场景 | 通过线 |
| --- | --- |
| 937 路径导入 | <800ms（不含 SDF）；SDF <1.5s |
| 120 区域、2048² 预览 | 帧 ≥50fps |
| 材质切换 | <16ms |
| 区域高度 | <30ms |
| 2048 导出 | <3s |
| 4096 导出 | <8s，内存峰值 <600MB |
| 低端 Tier B | 1024² 可出图，≥30fps |
| 连续 100 次 undo/redo | 无泄漏；内存增长 <50MB |

### 9.4 风险表

| 风险 | 概率 | 影响 | 缓解 |
| --- | --- | --- | --- |
| 颜色量化把渐变压成色带 | 高 | 中 | 限制 8 色 + 人工分区；P2 支持渐变区域 |
| 抗锯齿边导致碎片/毛刺 | 高 | 中 | 先腐蚀 1px；面积/碎片阈值；RDP |
| 120 区域轮廓点过多，SDF 变慢 | 中 | 高 | 每区域 ≤200 点；总点 ≤12k；RDP 自适应 |
| WebGL1 纹理单元不足 | 中 | 高 | 7 单元；Tier B 合并 height；Tier C 回退 |
| three 版本升级导致 onBeforeCompile 失效 | 中 | 高 | customProgramCacheKey + 版本锁定；截图回归 |
| 前盖 UV 与 2D 取景不一致 | 中 | 高 | 同一 contentBox 生成 UV；2D/3D 对点测试 |
| 3D 侧壁画不出/黑 | 中 | 中 | 侧壁独立材质；法线/切线检查；环境光保底 |
| 导出 4096 显存峰值 | 中 | 高 | 分级导出；用完 dispose；低显存隐藏 |
| localStorage 超限 | 中 | 中 | 只存 SVG+参数；轮廓按需重建 |
| Agent 改错区域 | 中 | 中 | 锁定/置信度/人工确认；undo 批次 |

### 9.5 手工验收脚本（E2E）

1. 打开工作台 → 导入彩色书本 SVG → 左栏缩略图有颜色，右栏出现 ≥5 区域。
2. 点「外框外环」→ 2D 高亮；切 3D → 同一区域高亮；改材质为「玫瑰金」→ 两视图同步。
3. 点「书本浮雕」→ 调高度 0.85 → 2D 高光变化；3D 法线变化；<30ms。
4. 切底座六边形 → 图案不重建（skipShape）；底座边缘无黑点。
5. 导出 2048 → alpha bbox 对称；边缘无黑点；与预览色差 ΔE≤3。
6. 刷新页面 → 恢复上次编辑；undo 10 次 → 回到导入态。
7. 断网/禁用 WebGL2 → Tier B/C 仍能出图。

---

## 10. TODO 与需主控确认

| 编号 | 事项 | 默认建议 | 需谁拍板 |
| --- | --- | --- | --- |
| T1 | 是否允许 P1 前盖浮雕只用 normalMap（无真实厚度） | 允许，P2 再补 | 主控 |
| T2 | 120 区域上限是否够用（参考图约 6–12 个语义部件） | 够；按语义合并后再降 | 设计 |
| T3 | 文字是否作为独立区域参与材质编辑 | 是；role=text | 主控 |
| T4 | 4096 导出是否本期开放 | 仅桌面隐藏入口，默认 2048 | 主控 |
| T5 | 区域轮廓是否持久化到 localStorage | 只存 SVG+参数，启动重建 | 工程 |
| T6 | 3D P2 区域挤出是否本期做 | 不进 MVP，P2 评估 | 主控 |
| T7 | 材质库槽位数上限 | 64（palette 256 行内） | 工程 |
| T8 | 背景是否默认剔除 | 是；可在检查器恢复 | 设计 |

---

## 附：与现有代码的对接锚点

| 锚点 | 位置 | 用途 |
| --- | --- | --- |
| NS.sdf.generate | js/sdf.js:282 | 保留旧 SDF；新增 generateFromMask |
| NS.baseSdf.generate | js/base-sdf.js:141 | 底座不变；3D 复用形状点 |
| NS.contours.extract | js/contours.js:49 | 旧轮廓；region-map 复用 pointInPolygon |
| NS.svgParser.parse | js/svg-parser.js:268 | 新增 parseDetailed |
| NS.renderer.setSdf | js/renderer.js:160 | 追加 setRegionTextures |
| NS.shader.syncUniforms | js/shader.js:94 | 追加 syncRegionUniforms |
| heightAt | index.html:154 | 插入区域高度分支 |
| texHeight | index.html:176 | Motif 复用/扩展 |
| shade | index.html:242 | per-region 材质参数入口 |
| buildGeometry | js/viewer3d.js:189 | 改为轮廓几何 |
| refreshTexture | js/viewer3d.js:266 | 改为多贴图同步 |
| pick | js/viewer3d.js:328 | 改为 UV→regionId |
| loadSvg | js/main.js:369 | 改为 importSource |
| rebuildSdf | js/main.js:455 | 保留；新增 rebuildRegions |
| NS.app | js/main.js:605 | 扩展 patchSpec/selectRegion |
| init | js/ui.js:328 | 追加区域/检查器初始化 |
| resetAll | js/ui.js:530 | 追加区域 UI 同步 |

> 本文所有行号以当前工作区文件为准；实施时若行号漂移，以函数名为准。
