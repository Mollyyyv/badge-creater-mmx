/*!
 * main.js — 应用主控
 * 职责：全局状态、控件事件路由（applyParam）、SVG 装载（parse + contours）、
 *       SDF 重建（带竞态令牌的异步任务）、uniform 同步、导出调度、启动引导
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  /* ================= 默认状态 ================= */

  function defaultState() {
    return {
      mat: { ...NS.materials.PRESETS.gold, key: 'gold' },
      /* 材质优先（导入素材开关）：true = 图案填充色不再覆盖材质基色。
       * 纯渲染开关（只下发 uniform），不持久化、不进快照，重置回 false */
      matPriority: false,
      tex: { type: 1, scope: 0, density: 10, depth: 2.2, blur: 0.35, angle: 30, falloff: 0.7 },
      layers: {
        chamferWidth: 24, chamferHeight: 22, chamferFalloff: 0.35,
        reliefHeight: 14, reliefSoft: 55, baseHeight: 8, depthScale: 1.2,
      },
      light: { px: -0.35, py: -0.35, intensity: 1.4, color: [1, 1, 1], ambient: 0.4, fill: 0.5 },
      /* 文本阴影：单层灰色复制偏移（默认 48px 最大偏移 / 0.55 / 灰） */
      textShadow: {
        on: true,
        /* 最大偏移距离 px@2048（仰角=0° 时的偏移）；实际偏移 = maxDist × cos(仰角) */
        maxDist: 48,
        alpha: 0.55,
        color: [0.45, 0.45, 0.45],
        /* 附加偏移（×偏移距离，屏幕比例） */
        offsetX: 0, offsetY: 0,
      },
      previewRes: 1024,
      exportRes: 2048,
      debug: false,
      /* 渲染模式（Q5 已拍板）：保留为「新图案默认模式」。每项各自持 renderMode/effectiveMode */
      renderMode: 'auto',
      /* 图案栈（唯一真源）：数组顺序 = 自底向上 z 序（[0]=最底层）；每项独立变换/填色/区域 */
      patternItems: [],
      /* 当前选中图案 id（填色 / 单项变换 / 排序 / 虚线框的作用对象） */
      activePatternId: null,
      /* 图案层整体变换（作用于全部图案的父级；与单项 transform 合成，
       * 语义对齐「整体层」：选中图案层时统一缩放/移动所有图案而保持相对位置） */
      patternGroupTransform: { x: 0, y: 0, scale: 1, rotation: 0 },
      /* 图案层变换目标：'group' = 整体（默认，点图案层卡）；'item' = 单项（点图案·N 卡） */
      patternEditTarget: 'group',
      /* 区域拾取模式：仅『填色』子页签激活时为 true。
       * 由 state.patternPanel.tab 单向派生（唯一写入口 onPatternPanelTab），不再各处直写。
       * false（默认）时左键只选图案，不碰区域选择也不弹提示。 */
      regionPickMode: false,
      /* 图案层参数面板目标：图案态 = 该图案 id（与 activePatternId 分开，填色以它为准）；
       * 整体态/base/文本 = null。见方案 02 册 §2.1。 */
      editPatternId: null,
      /* 图案层参数面板状态（唯一真源，可序列化）：
       *   tab      当前子页签（整体态恒为 'compose'）
       *   slot     四张图案卡当前挂载处（'stash' 暂存 / 'drawer' 浮窗）
       *   itemColor 每个图案各自的当前填色（id → '#rrggbb'|'none'）
       *   schemeId 手工取色用的 swatch 页签
       *   autoSig  自动配色显示态镜像（真值在 item.fill.auto.sig） */
      patternPanel: { tab: 'compose', slot: 'stash', itemColor: {}, schemeId: 'dunhuang', autoSig: '' },
      exporting: false,
      /* 底座图层（默认关闭，右侧面板操作）：形状/尺寸/边框材质/底色/独立位置；
       * fillColor 为 0..1（与 light.color 同约定，ui 的 rgbToHex/hexToRgb01 直接复用） */
      /* 底板层：形状/边框宽度是几何参数（重建 SDF），大小/位置/旋转是图层变换（零重建） */
      base: {
        enabled: false,
        shape: 'circle',
        borderWidth: 60,
        borderMaterial: 'gold',
        fillColor: [0.5, 0.38, 0.84],
      },
      baseSdf: null,
      /* 图案裁切基准（底座启用且可见时生效）：
       * 'solid' = 按底座外侧（默认，与改动前一致）/ 'inner' = 按边框里侧 / 'none' = 不裁切 */
      clipMode: 'solid',
      /* 底板图层独立变换（x/y px@2048、scale 倍率、rotation 度） */
      baseTransform: { x: 0, y: 0, scale: 1.2, rotation: 0 },
      /* 图层操作模式：pattern = 图案层，base = 底板层，group = 整体 */
      layerMode: 'pattern',
      /* 当前展开「参数调试」的图层 id：'base' | 'pattern' | 文本层 id | null（不持久化） */
      paramsLayerId: null,
      baseVisible: true,
      /* 线稿预览（关闭光照，只看轮廓/平涂） */
      unlit: false,
      /* 文本图层总显隐（顶部工具栏「文本」复选框；单层可见性在层内 visible） */
      textVisible: true,
      /* 图层调试视图（底座面板）：0 = 正常合成，1 = 只底色，2 = 只底座边框，3 = 只图案 */
      baseDebug: 0,
      /* 线稿材质增强：按 SDF 统计的墨线典型半宽自动判定线稿；
       * boost = 增强强度（同时缩放高度收敛/宽化高光/金属补光），relief = 线条立体感 */
      lineArt: { enabled: true, boost: 1, relief: 0.35 },
      /* 文本图层（独立第三类图层，与图案/底板平级）：
       * textLayers = NS.textLayers 图层数组；textSelection = 当前编辑层 id；
       * boxBaked = { 'layerId:boxId' → { pixels,w,h,coverage,alphaMax,glyphs } } 框级像素缓存 */
      textLayers: [],
      textSelection: null,
      selectedBoxIds: [],   /* 当前选中的文本框 id（P0-7） */
      boxBaked: {},         /* 'layerId:boxId' → 框位图（像素缓存） */
      boxPrev: {},          /* 'layerId:boxId' → 上次烘焙所用的框快照 */
      boxVersion: {},       /* 'layerId:boxId' → 每次重光栅化 +1 */
      textAtlas: null,      /* 合成图 { pixels, res, count, sig }（单张纹理的数据源） */
    textAtlasRes: 2048,   /* 当前自适应文本合成图边长（1024/2048/4096） */
      atlasBuf: null,       /* 预览 atlas 复用缓冲，避免每帧分配 4MB */
      textCommitMessage: '', /* 最近一次内容提交的可读提示（面板状态行常驻显示） */
      shaderTextSlots: [],  /* 当前参与显示的层（按 z 升序） */
      textFitExtent: true,  /* 相机适配时把文本并入取景（S1-4；false = 只按图案/底板取景） */
      textMatOn: true,      /* 文本材质总开关（S2-5）：false = 全部按平涂渲染（逃生阀，对应 uTextMatOn） */
      /* 光照动画（F5）：预览时主光绕行 + uTime 推进；导出按同一帧参数渲染 WebM */
      lightAnim: { on: false, speedDegPerSec: 36, seconds: 3, fps: 24, elevation: 0 },
    };
  }

  let state = defaultState();
  let history = null;   // 全局快照事务（boot 前初始化）

  /* ================= 图案栈（多图案） ================= */

  const MAX_PATTERNS = 20;   // Q1 已拍板：硬上限
  let patternSeq = 0;
  function nextPatternId() {
    return 'pat-' + (++patternSeq).toString(36) + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }
  /* 当前选中图案（唯一作用对象）；未选中回落到最顶层，全空返回 null */
  function activePattern() {
    return state.patternItems.find(p => p.id === state.activePatternId)
      || state.patternItems[state.patternItems.length - 1] || null;
  }
  function activePatternIndex() {
    const p = activePattern();
    return p ? state.patternItems.indexOf(p) : -1;
  }
  function patternById(id) { return state.patternItems.find(p => p.id === id) || null; }
  function defaultTransform() { return { x: 0, y: 0, scale: 1, rotation: 0 }; }

  /* 当前编辑目标的可写变换对象（引用，不得缓存）：
   *   整体（'group'）→ state.patternGroupTransform
   *   单项（'item'） → activePattern().transform；选中悬空时回退整体
   * 这是「当前在编辑谁」的唯一判定入口：面板读/写、旋转写回一律调它，
   * 禁止各处再自行判断 patternEditTarget（否则读侧与写侧会漂移）。 */
  function editTargetTransform() {
    if (state.patternEditTarget === 'item') {
      const ap = activePattern();
      if (ap) return ap.transform;
    }
    return state.patternGroupTransform;
  }

  /* ================= 作用域解析（材质 / 纹路 / 材质优先 / 填色目标） =================
   * 与 editTargetTransform() 同一思路：作用域判断只允许在这里出现一次。
   *   item.material === null  → 跟随整体 state.mat
   *   item.material === 'xxx' → 独立（PRESETS 的 key）
   * 禁止在渲染、导出、面板回显、缩略图各处再写 `item.material ?? state.mat` 之类内联判断。 */

  /** 图案项实际使用的材质（引用；调用方只读，不得修改返回对象） */
  function effectiveMaterial(item) {
    const M = NS.materials;
    const base = (item && item.material && M.PRESETS[item.material]) || state.mat;
    if (!item || !item.materialOverride) return base;
    const o = item.materialOverride;
    let out;
    /* 细调覆盖：用 sanitize 收敛到合法范围（sanitize 会复制对象，不会改 state.mat） */
    if (o.specular != null || o.metallic != null || o.roughness != null || o.shininess != null) {
      out = M.sanitize({
        ...base,
        specular: o.specular != null ? o.specular : base.specular,
        metallic: o.metallic != null ? o.metallic : base.metallic,
        roughness: o.roughness != null ? o.roughness : base.roughness,
        shininess: o.shininess != null ? o.shininess : base.shininess,
      });
    }
    return out || base;
  }

  /** 图案项实际使用的纹路（引用；调用方只读） */
  function effectiveTex(item) {
    return (item && item.tex) || state.tex;
  }

  /** 「材质优先」的生效值：逐图案显式覆盖优先，否则跟随整体 */
  function effectiveMatPriority(item) {
    if (item && typeof item.matPriorityOverride === 'boolean') return item.matPriorityOverride;
    return !!state.matPriority;
  }

  /** 自动配色跟随材质时的区域材质（null = 不启用槽 8）。见方案 03 册 §2.4 */
  function colorizeMatOf(item) {
    if (!item || !item.fill || !item.fill.auto || !item.fill.auto.syncMat) return null;
    return NS.materials.PRESETS.gold;
  }

  /** 面板「编辑目标」指向的图案项（图案态命中才返回，否则 null）。悬空自动回落整体 */
  function editTargetItem() {
    if (state.patternEditTarget !== 'item') return null;
    const id = state.editPatternId || state.activePatternId;
    return id ? patternById(id) : null;
  }

  /** 面板「编辑目标」的材质来源（唯一读入口：面板回填 + 写侧分流都用它） */
  function editTargetMaterial() {
    const it = editTargetItem();
    if (it) {
      return {
        scope: 'item', item: it, material: effectiveMaterial(it),
        isFollowing: !it.material, isIndependent: !!it.material,
        label: '图案 · ' + (state.patternItems.indexOf(it) + 1),
      };
    }
    return { scope: 'group', item: null, material: state.mat, isFollowing: true, isIndependent: false, label: '图案层整体' };
  }

  /** 面板「编辑目标」的纹路来源 */
  function editTargetTex() {
    const it = editTargetItem();
    if (it) {
      return {
        scope: 'item', item: it, tex: effectiveTex(it),
        isFollowing: !it.tex, isIndependent: !!it.tex,
        label: '图案 · ' + (state.patternItems.indexOf(it) + 1),
      };
    }
    return { scope: 'group', item: null, tex: state.tex, isFollowing: true, isIndependent: false, label: '图案层整体' };
  }

  /** 填色唯一目标：图案态 = 面板目标项；整体态 = null（整体态没有填色功能） */
  function editFillTarget() {
    return editTargetItem();
  }

  /* ================= 填色/吸管：取点与工具态（唯一实现） =================
   * 左键填色、悬停高亮、右键临时吸管、吸管工具四处共用 pickFillTarget，
   * 禁止再在别处内联「screenToSdfUv → badgeToLayerUv → uvTransform → regionAt」。 */

  /** 工具态：是否处于会接管画布左键的工具（填色 或 吸管）。三态见方案 D7 */
  function fillToolActive(item) {
    return !!(item && item.fill &&
      (item.fill.tool === 'fill' || item.fill.tool === 'eyedropper'));
  }

  /** 图案层 UV → 区域 id。`at` 用于消化两条区域图 API 的签名差异：
   *   regionFill.regionAt(region, u, v) / regionize.regionAt(rg, u, v) */
  function uvToRegionId(sdf, regionLike, layerUv, at) {
    const tr = NS.regionFill.uvTransform(sdf, regionLike);
    return at(regionLike,
      layerUv[0] * tr.scale[0] + tr.offset[0],
      layerUv[1] * tr.scale[1] + tr.offset[1]);
  }

  /** 画布取点 → 区域 id（左键填色 / 悬停 / 吸管 共用，唯一实现）。
   *  返回 { item, id, uv } 或 { error }（no-target / no-region / outside-pattern / id0） */
  function pickFillTarget(clientX, clientY) {
    try {
      const t = editFillTarget();
      if (!t) return { error: 'no-target' };
      if (!t.region || !t.region.count || !t.sdf) return { error: 'no-region' };
      const uv = NS.renderer.screenToSdfUv(clientX, clientY);
      if (!uv) return { error: 'outside-pattern' };
      const suv = badgeToLayerUv(uv, patternWorldTransform(t));
      const id = uvToRegionId(t.sdf, t.region, suv, NS.regionFill.regionAt);
      if (!id) return { error: 'id0' };
      return { item: t, id, uv: [suv[0], suv[1]] };
    } catch (e) {
      console.warn('[fill] pickFillTarget 失败', e);
      return { error: 'outside-pattern' };
    }
  }

  /** 取点失败文案（mode='sample' 时用于吸管，措辞不同） */
  function toastFillPickError(code, mode) {
    const sample = mode === 'sample';
    if (code === 'no-target') {
      NS.ui.toast('请在「图案 · N」卡的参数浮窗里填色（整体层不提供填色）', 'warn');
    } else if (code === 'no-region') {
      NS.ui.toast('当前图案没有可填的封闭区域', 'warn');
    } else if (code === 'outside-pattern') {
      NS.ui.toast(sample ? '这里不在当前图案上，没有可吸取的颜色' : '这里不在当前图案上（只对当前图案填色）', 'warn');
    } else {
      NS.ui.toast(sample ? '该位置没有可吸取的颜色' : '该位置不是封闭区域（请点击线条围合的内部）', 'warn');
    }
  }

  /** 自动配色的种子（FNV-1a 32 位；与 svgSig 的哈希不同名、不同用途） */
  function hashSeed(str) {
    if (NS.colorize && typeof NS.colorize.hashSeed === 'function') return NS.colorize.hashSeed(str);
    const s = String(str == null ? '' : str);
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return h >>> 0;
  }

  /* ================= 自动配色基准（auto.baseEdit）与填色历史 =================
   * 基准语义：「自动配色刚铺完时 fills 的逐键拷贝」。手改不该抹掉 auto（那样面板上
   * 「已应用：敦煌」会整行消失，用户以为配色被撤销），而是记下基准、用差值算出
   * 「手工改 N 处」，从而支持逐步撤销与一键还原。见方案 D1–D3。 */

  /** 自动配色签名是否仍对应当前派生参数（svgSig + count + schemeId + seed）。
   *  手改只改 fills、不改派生参数，所以手改后 sig 必须继续匹配。 */
  function fillSigMatches(item) {
    if (!item || !item.fill || !item.fill.auto || !NS.colorize) return false;
    try {
      const a = item.fill.auto;
      const expect = NS.colorize.colorizeSignature({
        svgSig: item.svgSig || '',
        count: (item.region && item.region.count) || 0,
        schemeId: a.schemeId,
        seed: a.seed,
      });
      return expect === a.sig;
    } catch (e) { return false; }
  }

  /** 旧档兜底：从 fill.history 的 autoBefore 条目推断基准（一期落盘无 baseEdit）。
   *  同一 id 取**最早**一条 autoBefore 条目的 prev。无任何 autoBefore 条目 → null。 */
  function autoBaseFromHistory(item) {
    const h = (item && item.fill && item.fill.history) || [];
    const base = {};
    let found = false;
    for (let i = 0; i < h.length; i++) {
      const e = h[i];
      if (!e || !e.autoBefore || e.id == null || e.id in base) continue;
      base[e.id] = e.prev == null ? null : String(e.prev);
      found = true;
    }
    if (!found) return null;
    const out = {};
    for (const k in base) if (base[k] != null) out[k] = base[k];
    return Object.keys(out).length ? out : null;
  }

  /** 当前生效的基准（auto.baseEdit 优先，旧档回落历史推断） */
  function fillAutoBase(item) {
    const a = item && item.fill && item.fill.auto;
    if (!a) return null;
    if (a.baseEdit && typeof a.baseEdit === 'object') return a.baseEdit;
    return autoBaseFromHistory(item);
  }

  /** 被手工改过的区域 id（升序）：fills 与基准不一致的键（含新增与删除） */
  function fillAutoEditedIds(item) {
    const base = fillAutoBase(item);
    if (!base) return [];
    const fills = (item.fill && item.fill.fills) || {};
    const out = [];
    for (const k in fills) if (fills[k] !== base[k]) out.push(Number(k));
    for (const k in base) if (!(k in fills) && base[k] != null) out.push(Number(k));
    const uniq = Array.from(new Set(out)).filter(n => Number.isFinite(n));
    return uniq.sort((a, b) => a - b);
  }

  /** 准备基准：**必须在改 fills 之前调用**（否则基准会等于改后的值）。
   *  返回基准对象或 null。sig 失配时视为"半套用"，置 auto=null 并返回 null（方案 R7）。 */
  function ensureBaseEdit(item) {
    const t = item || editFillTarget();
    if (!t || !t.fill || !t.fill.auto) return null;
    /* sig 失配（派生参数变了）时**不**清 auto：清掉会让「重新套用」失去依据，
     * 用户也就无从修复。此时没有可信基准，返回 null，基准相关功能降级（方案 R7）。 */
    if (!fillSigMatches(t)) return null;
    const a = t.fill.auto;
    if (a.baseEdit && typeof a.baseEdit === 'object') return a.baseEdit;
    /* 基准 = **当前 fills**（= 自动配色刚铺完的那批颜色）。
     * 不能优先用 autoBaseFromHistory：同一次会话里反复配色时，历史栈中仍留着
     * 上一轮自动配色的 autoBefore 条目，会把基准推断成上一轮的颜色，
     * 导致"改 1 块却显示手工改 11 处"。历史推断只用于**旧档**（一期落盘无 baseEdit）——
     * 判定方式：fills 与历史推断完全一致时用历史（迁移），否则以当前 fills 为准。 */
    const inferred = autoBaseFromHistory(t);
    const fills = t.fill.fills || {};
    let sameAsInferred = false;
    if (inferred) {
      const ik = Object.keys(inferred), fk = Object.keys(fills);
      sameAsInferred = ik.length === fk.length && ik.every(k => inferred[k] === fills[k]);
    }
    a.baseEdit = sameAsInferred ? Object.assign({}, inferred) : Object.assign({}, fills);
    return a.baseEdit;
  }

  /** 该区域当前是否仍等于自动配色基准 */
  function isAutoBase(item, id) {
    const a = item && item.fill && item.fill.auto;
    if (!a || !a.baseEdit) return false;
    const fills = item.fill.fills || {};
    return a.baseEdit[String(id)] === fills[String(id)];
  }

  /** 记一条填色局部历史（LIFO，上限 500 条） */
  function fillHistoryPush(item, entry) {
    const h = item.fill.history || (item.fill.history = []);
    h.push(entry);
    if (h.length > 500) h.splice(0, h.length - 500);
  }

  /** 弹一条填色局部历史；id 越界（图案重建后区域数变化）则丢弃继续弹 */
  function fillHistoryPop(item) {
    const t = item || editFillTarget();
    if (!t || !t.fill || !t.fill.history) return null;
    const h = t.fill.history;
    while (h.length) {
      const e = h.pop();
      if (!e) continue;
      const count = (t.region && t.region.count) || 0;
      if (e.id >= 1 && e.id <= count) return e;
    }
    return null;
  }

  /** 区域的人读标签（优先区域检查器里的命名） */
  function regionKindLabel(item, id) {
    const rg = item && item.regionGraph;
    const r = rg && rg.regions && rg.regions[id - 1];
    return (r && r.name) ? r.name : ('区域 ' + id);
  }

  /* 父（图案层整体）× 子（单项）变换合成：与「整体层」同语义。
   * 正变换 b = R(rot)·((l−0.5)·scale) + 0.5 + off/2048，
   * 父级再作用于子级结果 ⇒ 子级的偏移随父级 scale 放大，旋转相加、缩放相乘。 */
  function compositeTransform(g, t) {
    const gg = g || { x: 0, y: 0, scale: 1, rotation: 0 };
    const tt = t || { x: 0, y: 0, scale: 1, rotation: 0 };
    return {
      x: gg.x + tt.x * gg.scale,
      y: gg.y + tt.y * gg.scale,
      scale: tt.scale * gg.scale,
      rotation: tt.rotation + gg.rotation,
    };
  }

  /* 图案项最终世界变换（渲染 / 命中 / 包围盒 / 导线框都用这一份） */
  function patternWorldTransform(item) {
    return compositeTransform(state.patternGroupTransform, item && item.transform);
  }

  /* 顶层命中：按 z 序自顶向下找第一个包含该点的图案（fill 遮挡语义） */
  function topPatternAt(clientX, clientY) {
    const uv = NS.renderer && NS.renderer.screenToSdfUv ? NS.renderer.screenToSdfUv(clientX, clientY) : null;
    if (!uv) return null;
    for (let i = state.patternItems.length - 1; i >= 0; i--) {
      const p = state.patternItems[i];
      if (p.visible === false) continue;
      const suv = badgeToLayerUv(uv, patternWorldTransform(p));
      if (suv[0] < 0 || suv[1] < 0 || suv[0] > 1 || suv[1] > 1) continue;
      return p;
    }
    return null;
  }
  function defaultFill(color) {
    return {
      tool: 'off', color: color || '#C0392B', fills: {}, on: false, history: [],
      /* 自动配色（每图案只保留一套）：null = 未使用；真值在 sig 与派生参数比对 */
      auto: null,
      /* 填色贴图缓冲复用（计算缓存，不入快照、不进历史） */
      _paintBuf: null,
    };
  }
  /* 重排 / 置顶 / 置底 / 删除：零 SDF 重算（sync 内 alignPatterns 按数组顺序重排 sprite） */
  function patternRefresh() {
    sync();
    if (NS.ui.updateLayerStack) NS.ui.updateLayerStack();
    if (NS.ui.updateLayerBar) NS.ui.updateLayerBar();
  }
  function movePatternTo(id, toIndex) {
    const from = state.patternItems.findIndex(p => p.id === id);
    if (from < 0) return;
    const [p] = state.patternItems.splice(from, 1);
    state.patternItems.splice(Math.max(0, Math.min(toIndex, state.patternItems.length)), 0, p);
    patternRefresh();
  }
  function setPatternTop(id) {
    const i = state.patternItems.findIndex(p => p.id === id);
    if (i >= 0 && i < state.patternItems.length - 1) {
      const [p] = state.patternItems.splice(i, 1);
      state.patternItems.push(p);
      patternRefresh();
    }
  }
  function setPatternBottom(id) {
    const i = state.patternItems.findIndex(p => p.id === id);
    if (i > 0) {
      const [p] = state.patternItems.splice(i, 1);
      state.patternItems.unshift(p);
      patternRefresh();
    }
  }
  /* 删除图案时可撤销：被删项进回收站（含 svgText/parsed/geom），撤销/重做按 patternOrder 复原 */
  const removedPatterns = new Map();
  function rememberRemovedPattern(it) {
    if (!it || !it.id) return;
    /* 回收站只留"重建所需"的模型数据：SDF / 填色贴图缓冲是计算缓存（数 MB/项），
     * 撤销时 rebuildSdf() 会重新生成，没必要为了撤销把内存再翻一倍。 */
    try {
      it.sdf = null;
      if (it.fill) it.fill._paintBuf = null;
    } catch (e) { /* 冻结对象之类：忽略 */ }
    removedPatterns.delete(it.id);
    removedPatterns.set(it.id, it);
    /* 上限：最多保留 MAX_PATTERNS 个，防长时间编辑累积 */
    while (removedPatterns.size > MAX_PATTERNS) {
      const first = removedPatterns.keys().next().value;
      removedPatterns.delete(first);
    }
  }

  function removePattern(id) {
    return withHistory('删除图案', () => {
      const i = state.patternItems.findIndex(p => p.id === id);
      if (i < 0) return false;
      const [gone] = state.patternItems.splice(i, 1);
      rememberRemovedPattern(gone);
      if (state.activePatternId === id) {
        state.activePatternId = state.patternItems.length ? state.patternItems[state.patternItems.length - 1].id : null;
      }
      /* 面板目标被删：回整体并关闭浮窗，避免悬空目标继续接收填色 */
      if (state.editPatternId === id) {
        state.editPatternId = null;
        state.patternEditTarget = 'group';
        state.patternPanel.tab = 'compose';
        state.regionPickMode = false;
        if (state.paramsLayerId === id) closeLayerParams();
      }
      rebuildSdf();
      NS.ui.updateLayerStack && NS.ui.updateLayerStack();
      NS.ui.updateLayerBar && NS.ui.updateLayerBar();
      return true;
    });
  }
  function selectPattern(id) {
    if (!patternById(id)) return;
    state.activePatternId = id;
    state.patternEditTarget = 'item';   // 点图案·N = 单项编辑
    sync();
    NS.ui.updateLayerStack && NS.ui.updateLayerStack();
  }
  /* 选中「图案层」= 整体编辑（统一缩放 / 移动全部图案） */
  function selectPatternGroup() {
    state.patternEditTarget = 'group';
    sync();
    NS.ui.updateLayerStack && NS.ui.updateLayerStack();
  }
  let textEditSession = null; // { layerId, boxId, beforeBox, beforeSnapshot } 输入会话（预览不入栈，提交入 1 条）

  /* ================= 快照（方案存档） =================
   * 快照库唯一真源 = 服务端 badge.db（spec-00 §3.2）。本文件不写 localStorage：
   * 列表/保存/应用/删除/导出/导入/旧数据迁移全部经 NS.historyStore（js/history-store.js）。 */

  /* 列表缓存（SnapshotMeta[]，仅供 UI/默认命名计数使用，不持久化） */
  let snapshotItems = [];
  /* 项目台账（spec-04 §4.1）：当前项目由 NS.historyStore 维护，这里只做 UI/还原编排 */
  let currentProject = null;
  let pendingProjectRestore = null;   // 启动时先拿到项目，等渲染器就绪再还原
  let connState = { available: false, pending: 0, lowSpace: false };
  let spaceWarned = false;
  const MSG = (NS.historyStore && NS.historyStore.MESSAGES) || {};

  /**
   * 采集完整项目文档 SnapshotDocV2（spec-02 §3.1）。
   * ★ 取代旧 captureParams()：旧实现漏采 textMatOn / textShadow / lightAnim，
   *   且 fill.color 原样存状态对象、图案只存 svgText/svgSig；这里全部修正。
   * @returns {object} SnapshotDocV2（不含 svgText，图案只存内容寻址的 svgSha256）
   */
  function captureProjectDoc() {
    const SD = NS.snapshotDoc;
    const doc = Object.assign({}, SD.createEmptyDoc());
    doc.mat = {
      key: state.mat.key,
      specular: state.mat.specular, metallic: state.mat.metallic,
      roughness: state.mat.roughness, shininess: state.mat.shininess,
    };
    doc.tex = { ...state.tex };
    doc.layers = { ...state.layers };
    doc.light = {
      px: state.light.px, py: state.light.py, intensity: state.light.intensity,
      color: [...state.light.color], ambient: state.light.ambient, fill: state.light.fill,
    };
    doc.base = {
      enabled: state.base.enabled, shape: state.base.shape,
      borderWidth: state.base.borderWidth, borderMaterial: state.base.borderMaterial,
      fillColor: [...state.base.fillColor],
    };
    /* 图案：逐字段显式拷贝（不展开 item，避免把 parsed/geom/sdf/_paintBuf 拷进 doc）。
     * svgText 不进 doc —— 只存 sha256，原文另走 patterns 排 / 导入包正文。
     * 摘要按「原文」缓存（item.svgSha256Cache + svgSig 双键）：纯 JS SHA-256 处理
     * 20 个 200KB 的 SVG 约 110–140ms，正好压在保存预算（总册 §7 P95 ≤ 120ms）边上；
     * 图案原文在导入时就固定了，改的只有变换/填色，所以缓存命中率接近 100%。 */
    doc.patterns = state.patternItems.map(p => {
      let svgSha = null;
      try {
        if (p.svgText) {
          const key = p.svgSig || svgSig(String(p.svgText));
          if (p.svgSha256Cache && p.svgSha256Cache.sig === key) {
            svgSha = p.svgSha256Cache.sha;
          } else {
            svgSha = NS.sha256.hex(String(p.svgText));
            p.svgSha256Cache = { sig: key, sha: svgSha };
          }
        }
      } catch (e) { svgSha = null; }
      const fill = p.fill || {};
      const fills = {};
      if (fill.fills && typeof fill.fills === 'object') {
        for (const k of Object.keys(fill.fills)) {
          const c = SD.normalizeFillColor(fill.fills[k]);
          if (c) fills[k] = c;
        }
      }
      return {
        id: p.id,
        name: p.name || '',
        source: p.source || 'local-upload',
        svgSha256: svgSha,
        renderMode: p.renderMode || state.renderMode || 'auto',
        transform: { ...(p.transform || defaultTransform()) },
        visible: p.visible !== false,
        material: p.material || null,
        materialOverride: p.materialOverride ? { ...p.materialOverride } : null,
        tex: p.tex ? { ...p.tex } : null,
        matPriorityOverride: typeof p.matPriorityOverride === 'boolean' ? p.matPriorityOverride : false,
        /* S2：fill.color 运行时可能是状态对象；统一收敛到 '#rrggbb' | 'none' | null */
        fill: {
          color: SD.normalizeFillColor(fill.color),
          fills,
          auto: fill.auto ? { ...fill.auto } : null,
        },
        /* 空 regions 统一存 null：区域识别失败 / 无区域时 [] 与 null 语义相同，
         * 但两者会让 doc 往返字节不一致（还原重建后 regionGraph 恒存在）。 */
        regions: p.regionGraph && Array.isArray(p.regionGraph.regions) && p.regionGraph.regions.length
          ? p.regionGraph.regions.map(r => ({ ...r })) : null,
        aiMeta: p.aiMeta ? { ...p.aiMeta } : null,
        materialMeta: p.materialMeta ? { ...p.materialMeta } : null,
      };
    });
    doc.activePatternId = state.activePatternId;
    doc.patternGroupTransform = { ...state.patternGroupTransform };
    doc.baseTransform = { ...state.baseTransform };
    doc.layerMode = state.layerMode;
    doc.baseVisible = state.baseVisible;
    doc.unlit = state.unlit;
    doc.baseDebug = state.baseDebug;
    doc.clipMode = state.clipMode;
    doc.lineArt = { ...state.lineArt };
    doc.renderMode = state.renderMode;
    doc.textLayers = NS.textLayers.serialize(state.textLayers);
    doc.textVisible = state.textVisible !== false;
    /* S1：以下三项是旧 captureParams() 漏采的 */
    doc.textMatOn = state.textMatOn !== false;
    doc.textShadow = {
      on: state.textShadow.on, maxDist: state.textShadow.maxDist, alpha: state.textShadow.alpha,
      color: [...state.textShadow.color], offsetX: state.textShadow.offsetX, offsetY: state.textShadow.offsetY,
    };
    doc.lightAnim = {
      on: state.lightAnim.on, speedDegPerSec: state.lightAnim.speedDegPerSec,
      seconds: state.lightAnim.seconds, fps: state.lightAnim.fps, elevation: state.lightAnim.elevation,
    };
    doc.assets = [];
    doc.camera = null;
    if (NS.renderer && typeof NS.renderer.viewCenter === 'function') {
      try {
        const c = NS.renderer.viewCenter();
        const vu = NS.renderer.getViewUniforms ? NS.renderer.getViewUniforms() : null;
        if (c && vu) {
          doc.camera = {
            zoom: Array.isArray(vu.scale) ? vu.scale[0] : 1,
            centerX: 0.5, centerY: 0.5,
          };
        }
      } catch (e) { doc.camera = null; }
    }
    doc.assets = SD.collectAssets(doc);
    return doc;
  }

  /* 保存前本地预校验（spec-02 §3.2 步骤 4）：不通过就不发请求 */
  function validateSnapshotDoc(doc) {
    const issues = [];
    try {
      const up = NS.snapshotDoc.upgradeDoc(doc);
      if (doc.patterns.length > MAX_PATTERNS) issues.push('图案数量超过 ' + MAX_PATTERNS);
      doc.patterns.forEach((sp, i) => {
        if (!/^[0-9a-f]{64}$/.test(String(sp.svgSha256 || ''))) {
          issues.push('图案 ' + (i + 1) + '「' + (sp.name || '未命名') + '」缺原文（svgSha256），拒绝保存以免丢图');
        }
      });
      if (Array.isArray(doc.textLayers) && doc.textLayers.length > 50) issues.push('文本层超过 50 层');
      /* 只认「整条图案被丢」这一种：dropped 里的缺原文标记精确是 patterns[i]（不带子路径）。
       * patterns[i].regions… / patterns[i].未知字段 只是降级丢弃，不能冒充缺原文拒存（I3-M2）。 */
      if (up.dropped.some(d => /^patterns\[\d+\]$/.test(String(d)))) issues.push('有图案缺原文，拒绝保存以免丢图');
    } catch (e) {
      issues.push(e.message || String(e));
    }
    return issues.slice(0, 5);
  }

  /* 把快照参数覆盖回当前状态（含材质细调、底座、图案层、光源），并触发重渲染 */
  /* 快照 → 图案项作用域字段（旧快照缺键 → 保持"跟随整体"，视觉与升级前一致） */
  function applyScopeFromSnapshot(it, sp) {
    if (!it || !sp) return;
    if ('material' in sp) it.material = sp.material || null;
    if ('materialOverride' in sp) it.materialOverride = sp.materialOverride ? { ...sp.materialOverride } : null;
    if ('tex' in sp) it.tex = sp.tex ? { ...sp.tex } : null;
    if (typeof sp.matPriorityOverride === 'boolean') it.matPriorityOverride = sp.matPriorityOverride;
  }

  /**
   * 完整还原 SnapshotDocV2（spec-02 §3.3）。替换旧 applySnapshotParams()：
   *   · **唯一路径**：一律按 doc.patterns 顺序重建（已删除「长度相等 + svgSig 相同」快速路径）；
   *   · 缺字段由 upgradeDoc 填 defaultState() 默认值并产生 warnings，绝不"保留当前值"；
   *   · 原子替换：结尾 history.clear()，应用快照不是一次可撤销编辑；
   *   · 纯 UI/状态函数：不读网络、不弹窗（P3 项目切换可直接复用）。
   * @param {object} rawDoc SnapshotDocV2（或可升级的旧文档）
   * @param {{source?:string, patterns?:Array, svgTextOf?:function}} [opts]
   *        patterns: [{id,name,source,svgText,sha256}] —— 图案原文（doc 只有 sha256）
   * @returns {{ok:boolean, warnings:string[], patternsExpected:number, patternsRestored:number}}
   */
  function restoreProjectDoc(rawDoc, opts) {
    const o = opts || {};
    const warnings = [];
    const result = { ok: false, warnings, patternsExpected: 0, patternsRestored: 0 };
    if (!NS.snapshotDoc) {
      warnings.push('snapshot-doc 模块未加载，无法还原快照');
      return result;
    }
    let doc = null;
    try {
      const up = NS.snapshotDoc.upgradeDoc(rawDoc);
      doc = up.doc;
      for (const w of (up.warnings || [])) warnings.push(w);
    } catch (e) {
      warnings.push('快照文档无法升级：' + (e.message || String(e)));
      return result;
    }
    result.patternsExpected = doc.patterns.length;

    /* 缺字段告警（upgradeDoc 已填默认值；这里给出可读提示，但不改变"不保留当前值"语义） */
    {
      const raw = (rawDoc && typeof rawDoc === 'object' && !Array.isArray(rawDoc)) ? rawDoc : {};
      const keys = ['mat', 'tex', 'layers', 'light', 'base', 'patterns', 'activePatternId',
        'patternGroupTransform', 'baseTransform', 'layerMode', 'baseVisible', 'unlit', 'baseDebug',
        'clipMode', 'lineArt', 'renderMode', 'textLayers', 'textVisible', 'textMatOn', 'textShadow', 'lightAnim'];
      const missing = keys.filter(k => !(k in raw) && !(k === 'patterns' && ('patternItems' in raw)));
      if (missing.length) {
        warnings.push('快照缺少字段：' + missing.slice(0, 6).join('、')
          + (missing.length > 6 ? ' 等 ' + missing.length + ' 项' : '') + '，已按默认值还原');
      }
    }

    /* 图案原文查找：opts.patterns（服务端 include=doc 的返回） → opts.svgTextOf → 当前图案 */
    const svgBySha = new Map();
    const svgById = new Map();
    const addSource = (p) => {
      if (!p || typeof p.svgText !== 'string' || !p.svgText) return;
      let h = p.sha256 || null;
      if (!h) { try { h = NS.sha256.hex(p.svgText); } catch (e) { h = null; } }
      if (h) svgBySha.set(String(h).toLowerCase(), p.svgText);
      if (p.id != null) svgById.set(String(p.id), p.svgText);
    };
    (Array.isArray(o.patterns) ? o.patterns : []).forEach(addSource);
    if (typeof o.svgTextOf === 'function') {
      for (const sp of doc.patterns) {
        try {
          const t = o.svgTextOf(sp.svgSha256, sp.id);
          if (typeof t === 'string' && t) addSource({ id: sp.id, sha256: sp.svgSha256, svgText: t });
        } catch (e) { /* 单个查找失败按缺原文处理 */ }
      }
    }
    for (const p of state.patternItems) {
      if (!p || !p.svgText) continue;
      addSource({ id: p.id, svgText: p.svgText });
    }

    /* 图案全量重建：顺序 = doc.patterns 顺序，逐项覆盖可变字段 */
    const rebuilt = [];
    for (const sp of doc.patterns) {
      const shaKey = String(sp.svgSha256 || '').toLowerCase();
      const text = svgBySha.get(shaKey) || svgById.get(String(sp.id));
      const label = sp.name || sp.id || '未命名图案';
      if (!text) {
        warnings.push('图案「' + label + '」缺少原文，无法还原（快照只存了 hash）');
        continue;
      }
      let actualSha = null;
      try { actualSha = NS.sha256.hex(text); } catch (e) { actualSha = null; }
      if (actualSha && sp.svgSha256 && actualSha !== sp.svgSha256) {
        warnings.push('图案「' + label + '」原文与快照 hash 不一致（可能已被替换），仍按当前原文还原');
      }
      const it = buildPatternItem(text, sp.name, sp.source,
        sp.source === 'ai-generate' ? sp.aiMeta : sp.materialMeta, sp.renderMode);
      if (!it) {
        warnings.push('图案「' + label + '」无法重建，已跳过');
        continue;
      }
      it.id = sp.id || it.id;
      it.svgSig = svgSig(text);
      it.transform = { ...(sp.transform || defaultTransform()) };
      it.visible = sp.visible !== false;
      applyScopeFromSnapshot(it, sp);
      /* 追溯元数据 1:1 还原：buildPatternItem 只按 source 决定放进哪个槽，
       * 但 doc 里两个字段都可能存在（旧数据 / 导入包），这里以 doc 为准，避免往返丢字段。 */
      it.aiMeta = sp.aiMeta ? { ...sp.aiMeta } : null;
      it.materialMeta = sp.materialMeta ? { ...sp.materialMeta } : null;
      /* fill.color 已在 upgradeDoc 归一；保留 defaultFill() 的 tool/on/_paintBuf 运行时字段 */
      it.fill.color = sp.fill ? sp.fill.color : null;
      it.fill.fills = sp.fill ? { ...sp.fill.fills } : {};
      it.fill.auto = sp.fill && sp.fill.auto ? { ...sp.fill.auto } : null;
      it.fill.history = [];
      if (it.regionGraph && sp.fill && Array.isArray(sp.regions)) {
        const saved = new Map(sp.regions.map(r => [String(r.id), r]));
        for (const r of it.regionGraph.regions) {
          const s = saved.get(String(r.id));
          if (s) Object.assign(r, s);
        }
      }
      rebuilt.push(it);
    }
    state.patternItems = rebuilt;
    result.patternsRestored = rebuilt.length;
    if (rebuilt.length !== doc.patterns.length) {
      warnings.push('图案数量不一致：快照 ' + doc.patterns.length + ' 个，成功还原 ' + rebuilt.length + ' 个');
    }
    /* activePatternId 校正：指向不存在的图案 → 回落栈顶 */
    state.activePatternId = doc.activePatternId;
    if (state.activePatternId && !patternById(state.activePatternId)) state.activePatternId = null;
    if (!state.activePatternId) {
      state.activePatternId = rebuilt.length ? rebuilt[rebuilt.length - 1].id : null;
    }

    /* 其它参数：逐项显式赋值（doc 已经 upgradeDoc 补齐，不存在"保留当前值"分支） */
    state.mat = NS.materials.sanitize(Object.assign(
      {}, NS.materials.PRESETS[doc.mat.key] || NS.materials.PRESETS.gold, doc.mat));
    state.tex = { ...doc.tex };
    state.layers = { ...doc.layers };
    state.light = {
      px: doc.light.px, py: doc.light.py, intensity: doc.light.intensity,
      color: [...doc.light.color], ambient: doc.light.ambient, fill: doc.light.fill,
    };
    state.base = {
      enabled: doc.base.enabled, shape: doc.base.shape, borderWidth: doc.base.borderWidth,
      borderMaterial: doc.base.borderMaterial, fillColor: [...doc.base.fillColor],
    };
    state.patternGroupTransform = { ...doc.patternGroupTransform };
    state.baseTransform = { ...doc.baseTransform };
    state.layerMode = doc.layerMode;
    state.baseVisible = doc.baseVisible;
    state.unlit = doc.unlit;
    state.baseDebug = doc.baseDebug;
    state.clipMode = doc.clipMode;
    state.lineArt = { ...doc.lineArt };
    state.renderMode = doc.renderMode;
    state.textVisible = doc.textVisible;
    state.textMatOn = doc.textMatOn;
    state.textShadow = {
      on: doc.textShadow.on, maxDist: doc.textShadow.maxDist, alpha: doc.textShadow.alpha,
      color: [...doc.textShadow.color], offsetX: doc.textShadow.offsetX, offsetY: doc.textShadow.offsetY,
    };
    state.lightAnim = {
      on: doc.lightAnim.on, speedDegPerSec: doc.lightAnim.speedDegPerSec,
      seconds: doc.lightAnim.seconds, fps: doc.lightAnim.fps, elevation: doc.lightAnim.elevation,
    };

    /* 文本层：清派生缓存 → 反序列化 → 逐层重烘 */
    try {
      state.textLayers = NS.textLayers.deserialize(doc.textLayers);
      state.textVisible = doc.textVisible;
      state.boxBaked = {};
      state.boxPrev = {};
      state.boxVersion = {};
      state.textAtlas = null;
      state.selectedBoxIds = [];
      state.textSelection = state.textLayers.length ? state.textLayers[state.textLayers.length - 1].id : null;
      for (const l of state.textLayers) {
        try { refreshTextLayer(l.id, true); }
        catch (e) {
          l.visible = false;
          warnings.push('文本层「' + (l.name || l.id) + '」无法重烘，已隐藏');
        }
      }
      syncTextPass();
    } catch (e) {
      state.textLayers = [];
      state.textSelection = null;
      warnings.push('文本层还原失败：' + (e.message || String(e)));
    }

    /* 重渲染 + 原子化收尾 */
    try { applyRegionTextures(); } catch (e) { warnings.push('区域贴图上传失败：' + (e.message || String(e))); }
    try { if (NS.ui.resetAll) NS.ui.resetAll(); } catch (e) { /* 面板刷新失败不阻断还原 */ }
    try { rebuildSdf({ keepView: true }); } catch (e) { warnings.push('距离场重建失败：' + (e.message || String(e))); }
    try { sync({ immediate: true }); } catch (e) { /* 无渲染器时忽略 */ }
    if (history) history.clear();
    if (NS.ui.updateLayerStack) NS.ui.updateLayerStack();
    if (NS.ui.updateLayerBar) NS.ui.updateLayerBar();
    if (NS.ui.updateFill) NS.ui.updateFill();
    if (NS.ui.updateTextPanel) NS.ui.updateTextPanel();
    result.ok = result.patternsRestored === result.patternsExpected;
    return result;
  }

  /* ---------------- 快照库前端流程（全部经 historyStore → dbClient） ---------------- */

  async function refreshSnapshotUi(selectedId) {
    let items = [];
    let offline = true;
    if (NS.historyStore) {
      offline = NS.historyStore.isOffline();
      if (!offline) {
        try {
          const page = await NS.historyStore.listSnapshots({ limit: 200 });
          items = page.items;
          offline = false;
        } catch (e) {
          items = [];
          offline = true;
        }
      }
      if (offline) {
        try { items = NS.historyStore.cachedSnapshots() || []; } catch (e) { items = []; }
      }
    }
    snapshotItems = items;
    if (NS.ui.setSnapshotsOffline) NS.ui.setSnapshotsOffline(offline);
    if (NS.ui.renderSnapshots) NS.ui.renderSnapshots(items, selectedId, { offline });
    let detail = items.find(s => s.id === selectedId) || null;
    if (detail && !detail.doc && NS.historyStore && !offline) {
      try { detail = await NS.historyStore.getSnapshot(selectedId); } catch (e) { /* 列表信息降级显示 */ }
    }
    if (NS.ui.renderSnapshotDetail) NS.ui.renderSnapshotDetail(detail, state);
  }

  async function saveSnapshotFlow(name) {
    if (!NS.historyStore) { NS.ui.toast('快照数据层未加载，无法保存', 'err'); return; }
    const doc = captureProjectDoc();
    const issues = validateSnapshotDoc(doc);
    if (issues.length) {
      NS.ui.toast('无法保存快照：' + issues.join('；'), 'err');
      return;
    }
    const patterns = state.patternItems.map(p => ({
      id: p.id, name: p.name, source: p.source, svgText: p.svgText,
    }));
    let thumb = null;
    try {
      thumb = NS.renderer && NS.renderer.captureThumbnailAs
        ? NS.renderer.captureThumbnailAs('image/jpeg', 0.82, 256) : null;
    } catch (e) { thumb = null; }
    const meta = await NS.historyStore.saveSnapshot({
      /* 项目台账：永远带当前项目（P1 遗留修复，避免每次保存新建「未命名项目」） */
      projectId: NS.historyStore.currentProjectId() || undefined,
      name, doc, patterns, thumbDataUrl: thumb,
    });
    if (meta && meta.pending) {
      NS.ui.toast(MSG.saveFail || '服务端不可用，已暂存本地，恢复后自动补传', 'warn');
    } else {
      NS.ui.toast('已保存快照：' + ((meta && meta.name) || name), 'ok');
    }
    await refreshSnapshotUi(meta && meta.id);
  }

  async function applySnapshotFlow(id) {
    if (!NS.historyStore) { NS.ui.toast('快照数据层未加载，无法应用', 'err'); return; }
    /* 保护当前工作：应用快照前先自动存稿（spec-00 §4.3 步骤 3） */
    if (NS.historyStore.cancelAutosave) NS.historyStore.cancelAutosave();
    await autosaveNowFlow({ beacon: false });
    const r = await NS.historyStore.applySnapshot(id, { applyDoc: restoreProjectDoc });
    if (!r || !r.doc) {
      NS.ui.toast('快照已不存在，已刷新列表', 'warn');
      await refreshSnapshotUi(null);
      return;
    }
    const warnings = Array.isArray(r.warnings) ? r.warnings : [];
    if (warnings.length && NS.ui.appendLog) {
      NS.ui.appendLog('快照还原：' + warnings.slice(0, 3).join('；')
        + (warnings.length > 3 ? ' …共 ' + warnings.length + ' 条' : ''));
    }
    if (r.ok === false) {
      NS.ui.toast('快照已部分还原（详见渲染日志）', 'warn');
    } else {
      NS.ui.toast('已应用快照：' + (r.name || (r.meta && r.meta.name) || ''), 'ok');
    }
    await refreshSnapshotUi(id);
  }

  async function deleteSnapshotFlow(id) {
    if (!NS.historyStore) return;
    await NS.historyStore.deleteSnapshot(id);
    NS.ui.toast('已删除快照', 'ok');
    await refreshSnapshotUi(null);
  }

  async function clearSnapshotsFlow() {
    if (!NS.historyStore) return;
    const rep = await NS.historyStore.clearSnapshots({ limit: 200 });
    if (rep.failed && rep.failed.length) {
      NS.ui.toast('清空中断：已删除 ' + rep.deleted + ' 条，' + rep.failed.length + ' 条失败', 'warn');
    } else {
      NS.ui.toast('已清空快照库（' + rep.deleted + ' 条）', 'ok');
    }
    await refreshSnapshotUi(null);
  }

  async function exportSnapshotsFlow() {
    if (!NS.historyStore) return;
    if (NS.historyStore.isOffline()) { NS.ui.toast('服务端不可用，无法导出快照库', 'warn'); return; }
    const rep = await NS.historyStore.exportSnapshots();
    if (!rep.count) { NS.ui.toast('快照库为空，无可导出内容', 'warn'); return; }
    /* 单次最多 200 条：count < total 时按「部分备份」提示并标黄，绝不说成完整导出（I2） */
    const MSG = NS.historyStore.MESSAGES;
    const total = Number(rep.total) || rep.count;
    NS.ui.toast(MSG.exported(rep.count, total), rep.truncated ? 'warn' : 'ok');
  }

  function importSnapshotsFlow(file) {
    return new Promise((resolve, reject) => {
      if (!NS.historyStore) { NS.ui.toast('快照数据层未加载，无法导入', 'err'); resolve(); return; }
      const reader = new FileReader();
      reader.onload = () => {
        let data;
        try { data = JSON.parse(String(reader.result)); }
        catch (e) { NS.ui.toast('导入失败：JSON 解析错误', 'err'); resolve(); return; }
        /* v2 快照包走服务端事务导入；旧 {version:1, snapshots} 走兼容的逐条导入 */
        const isPkg = data && (data.format === 'badge.snapshot.pkg' || data.format === 'badge.snapshotlib');
        const job = isPkg
          ? NS.historyStore.importPackage(data).then(rep => ({
            imported: rep.ok || 0,
            failed: (rep.failed || []).map(f => ({ name: '第 ' + ((f.index || 0) + 1) + ' 条', reason: f.reason })),
          }))
          : NS.historyStore.importSnapshots(data);
        job.then(rep => {
          const failed = rep.failed || [];
          NS.ui.toast('已导入 ' + rep.imported + ' 条快照'
            + (failed.length ? '，失败 ' + failed.length + ' 条' : ''), failed.length ? 'warn' : 'ok');
          if (failed.length && NS.ui.appendLog) {
            NS.ui.appendLog('导入失败：' + failed.slice(0, 3).map(f => (f.name || '') + ' ' + f.reason).join('；'));
          }
          refreshSnapshotUi(null).catch(() => {});
          resolve();
        }).catch(reject);
      };
      reader.onerror = () => { NS.ui.toast('读取文件失败', 'err'); resolve(); };
      reader.readAsText(file);
    });
  }

  /* 启动：初始化快照数据层 → 探测后端 → 项目台账 → 旧 localStorage 快照迁移 → 刷新列表
   * （spec-04 §3 九步：本函数只覆盖步骤 3–5、8–9；步骤 4–5 各有超时，绝不让 boot 卡住） */
  function initSnapshotStore() {
    if (!NS.historyStore) return;
    try {
      NS.historyStore.init({
        dbClient: NS.dbClient,
        storage: (typeof localStorage !== 'undefined' ? localStorage : null),
        snapshotDoc: NS.snapshotDoc,
        sha256: NS.sha256,
        /* P3 依赖注入：数据层负责编排，main 只提供采集/还原原语（不读网络、不弹窗） */
        captureDoc: captureProjectDoc,
        applyDoc: restoreProjectDoc,
        getState: () => state,
        toast: (m, k) => NS.ui.toast(m, k),
      });
    } catch (e) { /* 数据层初始化失败不阻断画布 */ }
    /* 步骤 3：图片 Blob 缓存（64MB LRU） */
    try { if (NS.imageCache && NS.imageCache.init) NS.imageCache.init({}); } catch (e) { /* 忽略 */ }
    updateConnState();
    /* 步骤 4：探测后端（1000ms）；即便超时也继续，页面必须能启动 */
    const probe = (NS.dbClient && typeof NS.dbClient.init === 'function')
      ? NS.dbClient.init({ timeoutMs: 1000 }) : Promise.resolve({ available: false });
    const timeout = new Promise(resolve => setTimeout(() => resolve({ available: false, timeout: true }), 1500));
    Promise.race([Promise.resolve(probe).catch(() => ({ available: false })), timeout])
      .then(async () => {
        updateConnState();
        if (NS.historyStore.isOffline()) {
          NS.historyStore.loadCachedProject();
          currentProject = NS.historyStore.currentProject();
          return;
        }
        /* 步骤 5：项目台账（首启建默认项目 / ?project= / 最近打开） */
        try {
          const r = await NS.historyStore.ensureProject({ createDefault: true });
          currentProject = (r && r.project) || NS.historyStore.currentProject();
          if (r && r.current && r.current.doc) {
            pendingProjectRestore = r.current;
            /* 若渲染器已就绪（大多数情况）立即还原；否则交给 boot 末尾 */
            applyPendingProjectRestore();
          }
          await refreshProjectSelect();
          /* 步骤 9：旧 localStorage 快照迁移（仅在可用时，后台执行，幂等） */
          if (NS.historyStore.migrateLegacyOnce) {
            try {
              const rep = await NS.historyStore.migrateLegacyOnce();
              if (rep && rep.migrated) NS.ui.toast(MSG.migrated(rep.migrated), 'ok');
              else if (rep && rep.failed && rep.failed.length) {
                NS.ui.toast('旧快照迁移：' + rep.failed.length + ' 条失败，下次启动自动重试', 'warn');
              }
            } catch (e) { /* 迁移失败不阻断 */ }
          }
        } catch (e) {
          /* 项目台账失败：页面照常，快照面板按离线处理 */
          if (NS.ui.appendLog) NS.ui.appendLog('项目台账初始化失败：' + ((e && (e.msg || e.message)) || e));
        }
      })
      .then(() => {
        /* 步骤 8：补传队列（后台） */
        const c = NS.dbClient;
        if (c && c.pendingCount && c.pendingCount() > 0 && typeof c.flushPending === 'function') {
          return Promise.resolve(c.flushPending()).then(rep => {
            if (rep && rep.sent > 0) NS.ui.toast(MSG.synced(rep.sent), 'ok');
            updateConnState();
          }).catch(() => {});
        }
        return null;
      })
      .then(() => refreshSnapshotUi(null))
      .catch(() => { refreshSnapshotUi(null).catch(() => {}); });
    /* 空间角标（来自 /api/history/summary；未知 free 不算紧张） */
    if (NS.historyStore.checkSpace) {
      Promise.resolve(NS.historyStore.checkSpace()).then(s => {
        if (s && s.low) {
          connState.lowSpace = true;
          updateConnState();
          if (!spaceWarned) { spaceWarned = true; NS.ui.toast(MSG.spaceWarn, 'warn'); }
        }
      }).catch(() => {});
    }
  }

  /* 顶栏连接角标：已连接 / 离线·本地暂存 N / 空间不足（spec-04 §4.1/§4.5） */
  function updateConnState(patch) {
    if (patch) Object.assign(connState, patch);
    try { if (NS.dbClient && NS.dbClient.pendingCount) connState.pending = NS.dbClient.pendingCount(); } catch (e) { /* 忽略 */ }
    try { connState.available = !!(NS.dbClient && NS.dbClient.available); } catch (e) { /* 忽略 */ }
    if (NS.ui && NS.ui.setConnState) {
      NS.ui.setConnState({
        available: connState.available,
        pending: connState.pending,
        lowSpace: connState.lowSpace,
      });
    }
  }

  async function refreshProjectSelect() {
    if (!NS.historyStore || NS.historyStore.isOffline()) {
      currentProject = NS.historyStore ? NS.historyStore.currentProject() : null;
      if (NS.ui.renderProjectSelect) NS.ui.renderProjectSelect(currentProject ? [currentProject] : [], currentProject && currentProject.id, { offline: true });
      return;
    }
    let items = [];
    try { items = (await NS.historyStore.listProjects()).items; } catch (e) { items = []; }
    currentProject = NS.historyStore.currentProject() || currentProject;
    if (NS.ui.renderProjectSelect) {
      NS.ui.renderProjectSelect(items, currentProject && currentProject.id);
    }
  }

  /* 把启动时拿到的项目 current 还原到画布（渲染器就绪后才允许） */
  function applyPendingProjectRestore() {
    if (!pendingProjectRestore) return;
    if (!rendererReady || !NS.renderer || !NS.restoreProjectDoc) return;
    const cur = pendingProjectRestore;
    pendingProjectRestore = null;
    try {
      const r = restoreProjectDoc(cur.doc, { source: 'project', patterns: cur.patterns || [] });
      if (r.warnings.length && NS.ui.appendLog) {
        NS.ui.appendLog('恢复项目：' + r.warnings.slice(0, 3).join('；'));
      }
      if (NS.ui.setStatus) NS.ui.setStatus('已恢复项目：' + ((currentProject && currentProject.title) || ''));
    } catch (e) { /* 还原失败保留默认示例，不阻断 */ }
  }

  /* 切换项目（spec-04 §4.1）：数据层先自动存稿当前项目，再还原目标 current */
  async function switchProjectFlow(id) {
    if (!NS.historyStore || !id) return;
    if (NS.historyStore.isOffline()) { NS.ui.toast('服务端不可用，无法切换项目', 'warn'); await refreshProjectSelect(); return; }
    try {
      const r = await NS.historyStore.switchProject(id);
      if (!r || !r.ok) {
        NS.ui.toast('切换项目失败', 'err');
        await refreshProjectSelect();
        return;
      }
      currentProject = r.project || NS.historyStore.currentProject();
      if (r.applied && r.applied.ok === false) {
        NS.ui.toast('已切换项目，但快照还原有告警（详见渲染日志）', 'warn');
        if (NS.ui.appendLog && r.applied.warnings && r.applied.warnings.length) {
          NS.ui.appendLog('项目还原：' + r.applied.warnings.slice(0, 3).join('；'));
        }
      } else {
        NS.ui.toast('已切换到项目：' + ((currentProject && currentProject.title) || ''), 'ok');
      }
      await refreshProjectSelect();
      await refreshSnapshotUi(null);
    } catch (e) {
      NS.ui.toast('切换项目失败：' + ((e && (e.msg || e.message)) || e), 'err');
      await refreshProjectSelect();
    }
  }

  async function createProjectFlow() {
    if (!NS.historyStore) return;
    if (NS.historyStore.isOffline()) { NS.ui.toast('服务端不可用，无法新建项目', 'warn'); return; }
    let title = null;
    try { title = typeof prompt === 'function' ? prompt('项目名称', '') : null; } catch (e) { title = null; }
    if (title == null) return;   // 取消
    title = String(title).trim() || '未命名项目';
    try {
      const p = await NS.historyStore.createProject(title);
      NS.ui.toast('已创建项目：' + ((p && p.title) || title), 'ok');
      await switchProjectFlow(p && p.id);
    } catch (e) {
      NS.ui.toast('创建项目失败：' + ((e && (e.msg || e.message)) || e), 'err');
    }
  }

  /* 自动存稿：history 提交后 3000ms 防抖（spec-02 §3.2） */
  function onHistoryCommit() {
    if (!NS.historyStore || !rendererReady) return;
    if (NS.historyStore.isOffline() && !NS.historyStore.currentProjectId()) return;
    NS.historyStore.noteHistoryCommit();
  }

  async function autosaveNowFlow(opts) {
    if (!NS.historyStore || !rendererReady) return;
    try {
      const r = await NS.historyStore.autosaveNow(opts || {});
      if (r && r.ok) currentProject = NS.historyStore.currentProject() || currentProject;
      return r;
    } catch (e) { return { ok: false }; }
  }

  async function exportProjectPackageFlow() {
    if (!NS.historyStore) return;
    if (NS.historyStore.isOffline()) { NS.ui.toast('服务端不可用，无法导出快照包', 'warn'); return; }
    try {
      const lib = await NS.historyStore.exportProjectPackage();
      const n = lib && Array.isArray(lib.items) ? lib.items.length : 0;
      /* export-all 同样有单包条数上限：total > n 时按部分备份提示（I2） */
      const MSG = NS.historyStore.MESSAGES;
      const total = Number(lib && lib.total) || n;
      NS.ui.toast(MSG.exported(n, total), lib && lib.truncated ? 'warn' : 'ok');
    } catch (e) {
      NS.ui.toast('导出快照包失败：' + ((e && (e.msg || e.message)) || e), 'err');
    }
  }

  /* ================= uniform 同步 =================
   *
   * 2026-12-07 性能改造：sync() 从「同步做完一切」改为「标脏 + 下一个 rAF 分级 flush」。
   * 原实现每次调用都同步跑缩略图离屏渲染 / 文本重烘 / 图层列表重建，
   * 一次指针拖拽 60fps 就是每秒 60 次全链路（文本+图案共存时卡片数放大，表现为卡死）。
   *
   * 阶段划分（顺序固定，见 js/frame-scheduler.js）：
   *   UNIFORM —— 各 Pass 的标量/相机 uniform + 图层显隐（最轻，必须最先）
   *   OVERLAY —— 选框 / 图案框 / 旋转柄（要让画面先更新再画框）
   *   PANEL   —— 状态栏提示、图层栈列表（DOM）
   *   THUMB   —— 图层缩略图（可延后、可丢弃、busy 期跳过）
   *   REBAKE  —— 文本框重烘 + atlas 重合成（最重，由 NS.rebake 节流）
   *
   * 逃生口：sync({ immediate: true }) 同步立即执行（导出前、测试、排障用）。
   */

  function syncUniformStage() {
    const blank = blankSdf();
    /* 图案 Pass：逐项同步（图案槽池，各项 SDF/变换/填色独立） */
    syncPatterns();
    /* 底板 Pass：与图案层同源同步（uPass 在建 Filter 时固定） */
    NS.shader.syncUniforms(NS.renderer.baseUniforms, state, blank, { base: state.baseSdf });
    /* 文本 Pass：同源同步（纹理由 syncTextPass 绑定；这里只刷标量与相机）。
     * 文本层是独立片元、只读自己的 4 张纹理，不做底板裁切（用户选择「不做裁切」）。 */
    const tu = NS.renderer.textUniforms;
    NS.shader.syncUniforms(tu, state, blank, { base: state.baseSdf });
    NS.shader.syncTextLayers(tu, state.textLayers);
    if (NS.renderer.setTextVisible) NS.renderer.setTextVisible(state.textVisible !== false);
    /* 单框预览 Pass：相机/底板裁切/材质光照与主 Pass 同源（uBoxInv 由拖拽更新） */
    if (NS.renderer.previewUniforms) {
      NS.shader.syncUniforms(NS.renderer.previewUniforms, state, blank, { base: state.baseSdf });
    }

    /* 图层显隐 + 图层调试视图：只底色/只边框时隐藏图案，只图案时隐藏底板并取消裁切 */
    const dbg = state.baseDebug || 0;
    let pv = state.patternItems.length > 0;
    let bv = state.baseVisible && state.base.enabled;
    if (dbg === 3) bv = false;
    else if (dbg === 1 || dbg === 2) pv = false;
    NS.renderer.setLayerVisibility(pv, bv);
    /* 帧级 uniform 立即同步一次（S2-3：pause 后首帧与拖动光照时都不依赖 ticker） */
    if (NS.renderer.syncFrameUniforms) NS.renderer.syncFrameUniforms(animClock > 0 ? animClock : undefined);
  }

  function syncOverlayStage() {
    if (NS.selectionOverlay) NS.selectionOverlay.sync();
    /* 图案虚线框 + 旋转柄：必须随每次 sync 重定位（选中/变换/相机变化都要跟） */
    if (NS.patternOverlay && NS.patternOverlay.sync) NS.patternOverlay.sync();
  }

  function syncPanelStage() {
    /* 图层栈缩略图（列表 DOM）：由状态驱动失效（唯一调用点）。
     * 不在这里通知的话，缩略图只在 updateLayerBar / 切页签时才重算，
     * 而绝大多数写路径（拖拽、滑块、撤销、烘焙完成）只走 sync() → 缩略图长期停在旧内容。
     * 注意：syncFromState 只做"签名比较 + 标脏"，真正的缩略图生成在 THUMB 阶段。 */
    if (NS.layerStack && NS.layerStack.syncFromState) NS.layerStack.syncFromState(state);
    /* 文字出视口时给出「定位到文字」提示（S1-4） */
    if (NS.ui.setTextLocateHint) NS.ui.setTextLocateHint(textNeedsLocate());
  }

  function syncThumbStage() {
    /* 拖拽/连续输入期间不生成缩略图（这是卡顿的主因之一） */
    if (NS.scheduler && NS.scheduler.busy) return;
    if (NS.layerStack && NS.layerStack.flushThumbs) NS.layerStack.flushThumbs();
  }

  function syncRebakeStage() {
    if (NS.rebake && NS.rebake.flush) NS.rebake.flush();
  }

  let schedBound = false;
  function bindScheduler() {
    if (schedBound || !NS.scheduler) return;
    schedBound = true;
    NS.scheduler.register(NS.scheduler.STAGE.UNIFORM, syncUniformStage);
    NS.scheduler.register(NS.scheduler.STAGE.OVERLAY, syncOverlayStage);
    NS.scheduler.register(NS.scheduler.STAGE.PANEL, syncPanelStage);
    NS.scheduler.register(NS.scheduler.STAGE.THUMB, syncThumbStage);
    NS.scheduler.register(NS.scheduler.STAGE.REBAKE, syncRebakeStage);
  }

  /**
   * 唯一的高频写入口（全仓 69 处调用点）。
   * @param {{immediate?:boolean, stage?:number}} [opts]
   *        immediate=true → 同步执行（导出前 / 测试 / 排障）
   *        stage=N       → 只标某几个阶段（hover 用 OVERLAY）
   */
  function sync(opts) {
    if (NS.perf) NS.perf.bump('syncCalls');
    const o = opts || {};
    const S = NS.scheduler ? NS.scheduler.STAGE : null;
    const bits = o.stage || (S ? S.FULL : 0);
    if (!S) { syncUniformStage(); syncOverlayStage(); syncPanelStage(); return; }
    bindScheduler();
    if (o.immediate) { NS.scheduler.flushNow(bits); return; }
    NS.scheduler.mark(bits);
  }

  /* 光照来源（注入给 renderer，与 syncUniforms 同源）：主光/补光方向。
   * 灯盘上的网格可被拖出盘外（|p| > 1 表示仰角已到地面），方向需要 normalize。
   * F5：光照动画预览时优先使用临时光向（animLight），不改 state、不进历史/快照。 */
  let animLight = null;        // { px, py } | null
  let animClock = 0;           // 光照动画时钟偏移（秒），参与 uTime
  let animRaf = 0;
  let animT0 = 0;

  function lightProviderCtx() {
    const src = animLight || state.light;
    const raw = NS.lighting.lightDirFromPointer(src.px, src.py);
    const len = Math.hypot(raw[0], raw[1], raw[2]) || 1;
    const dir = [raw[0] / len, raw[1] / len, raw[2] / len];
    return { lightDir: dir, fillDir: NS.lighting.fillDirFrom(dir) };
  }

  /* ---------------- 光照动画（F5）：预览 / 一键导出 ---------------- */

  function setAnimLight(p) {
    animLight = p ? { px: p.px, py: p.py } : null;
    if (NS.renderer.syncFrameUniforms) NS.renderer.syncFrameUniforms();
  }

  function stopLightAnim(silent) {
    if (animRaf) { cancelAnimationFrame(animRaf); animRaf = 0; }
    const cb = document.getElementById('chk-light-anim');
    if (cb && cb.checked) cb.checked = false;
    animLight = null;
    animClock = 0;
    state.lightAnim.on = false;
    if (NS.renderer.syncFrameUniforms) NS.renderer.syncFrameUniforms();
    if (!silent) NS.ui.setStatus('光照动画预览已停止');
  }

  function startLightAnim() {
    if (!NS.animExport) return;
    stopLightAnim(true);
    state.lightAnim.on = true;
    animT0 = performance.now();
    const tick = () => {
      const t = (performance.now() - animT0) / 1000;
      const az = (t * state.lightAnim.speedDegPerSec) % 360;
      /* 动画期间把 uTime 一并推进（全息色相滚动），与导出帧参数同一口径 */
      animClock = t;
      const pt = NS.animExport.azimuthToPointer(az, state.lightAnim.elevation);
      setAnimLight(pt);
      const cb = document.getElementById('chk-light-anim');
      if (!cb || !cb.checked) { stopLightAnim(true); return; }
      animRaf = requestAnimationFrame(tick);
    };
    animRaf = requestAnimationFrame(tick);
    const cb = document.getElementById('chk-light-anim');
    if (cb) cb.checked = true;
    NS.ui.setStatus('光照动画预览中（主光 ' + state.lightAnim.speedDegPerSec + '°/s）');
  }

  /* 导出：逐帧用 renderer.captureFrame 画进同一张 canvas，再由 MediaRecorder 编码 WebM */
  async function exportLightAnim() {
    if (!NS.animExport || !NS.renderer.captureFrame) return null;
    stopLightAnim(true);
    NS.ui.setStatus('光照动画导出：正在渲染帧…');
    NS.ui.setProgress(0, '动画');
    await new Promise(r => setTimeout(r, 30));
    const canvas = document.createElement('canvas');
    let frameCanvas = canvas;
    const res = await NS.animExport.exportAnimation({
      seconds: state.lightAnim.seconds,
      fps: state.lightAnim.fps,
      speed: state.lightAnim.speedDegPerSec,
      elevation: state.lightAnim.elevation,
      canvas,
      grabFrame(p) {
        const pt = NS.animExport.azimuthToPointer(p.azimuth, state.lightAnim.elevation);
        animLight = { px: pt.px, py: pt.py };
        animClock = p.time;
        if (NS.renderer.syncFrameUniforms) NS.renderer.syncFrameUniforms();
        frameCanvas = NS.renderer.captureFrame(canvas) || canvas;
      },
      onFrame(k, n) { NS.ui.setProgress(k / n * 0.95, '动画'); },
    });
    animLight = null;
    animClock = 0;
    if (NS.renderer.syncFrameUniforms) NS.renderer.syncFrameUniforms();
    NS.ui.setProgress(null);
    if (res && res.ok && res.blob) {
      try {
        const name = '徽章-光照动画-' + Math.round(state.lightAnim.seconds) + 's.webm';
        const a = document.createElement('a');
        const url = URL.createObjectURL(res.blob);
        a.href = url; a.download = name;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
        NS.ui.setStatus('已导出 ' + name + '（' + res.frames + ' 帧）');
        NS.ui.toast('光照动画已导出（' + res.frames + ' 帧）');
      } catch (e) {
        NS.ui.toast('动画下载失败：' + e.message, true);
      }
    } else {
      const why = res && res.reason === 'no-mediarecorder'
        ? '当前浏览器不支持 MediaRecorder 录制'
        : '录制失败';
      NS.ui.toast('光照动画导出失败：' + why + '（已保留预览）', true);
      NS.ui.setStatus('光照动画导出失败：' + why);
    }
    return res;
  }

  function applyLightAnim(opts) {
    const o = opts || {};
    if (o.speedDegPerSec != null) state.lightAnim.speedDegPerSec = Math.max(6, Math.min(180, Number(o.speedDegPerSec) || 36));
    if (o.seconds != null) state.lightAnim.seconds = Math.max(1, Math.min(10, Number(o.seconds) || 3));
    if (o.fps != null) state.lightAnim.fps = [12, 24, 30].includes(Number(o.fps)) ? Number(o.fps) : 24;
    if (o.elevation != null) state.lightAnim.elevation = Math.max(0, Math.min(90, Number(o.elevation) || 0));
    if (o.play != null) {
      if (o.play) startLightAnim(); else stopLightAnim();
    }
    return state.lightAnim;
  }

  /* ================= 文本图层（uPass=2，框级烘焙 / 合成） ================= */

  const TEXT_MAX = 8;            // 文本图层数量上限（Q2）
  const TEXT_ATLAS_FALLBACK = 2048; // 空/无渲染器时的文本合成图边长
  const textStatsCount = { bake: {}, layout: {} };  // 诊断：每层重光栅化 / 重布局次数

  function atlasMaxTextureSize() {
    try {
      const gl = NS.renderer && NS.renderer.gl;
      if (gl) return gl.getParameter(gl.MAX_TEXTURE_SIZE) || 4096;
    } catch (e) { /* 回退 */ }
    return 4096;
  }

  /**
   * 当前视图的「设备像素密度」= 画布在屏幕上的每 UV 设备像素 / 2048。
   *
   * 抗栅格化的核心量：图集是「每 UV 多少像素」的采样源，屏幕是「每 UV 多少设备像素」
   * 的显示面。图集密度低于屏幕密度时，放大就是在放大像素。
   *
   *   D = renderer.getViewMetrics().D（1 UV 对应多少 CSS px，已含 baseFit × zoom）
   *   dpr = min(devicePixelRatio, 2)（与 Pixi 渲染分辨率同口径）
   *   viewDensity = D × dpr / 2048
   *
   * 取不到渲染器时退回 0（→ 档位 1，即旧行为），保证冷启动不抛错。
   */
  function currentViewDensity() {
    try {
      const m = NS.renderer && NS.renderer.getViewMetrics && NS.renderer.getViewMetrics();
      const D = m && Number(m.D);
      if (!(D > 0)) return 0;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      return D * dpr / 2048;
    } catch (e) { return 0; }
  }

  function currentAtlasRes() {
    const boxes = state.textLayers.flatMap(l => (l && l.boxes) || []);
    const fn = NS.textAtlas && NS.textAtlas.resolveTextAtlasRes;
    if (!fn) return TEXT_ATLAS_FALLBACK;
    return fn(boxes, atlasMaxTextureSize(), {
      viewDensity: currentViewDensity(),
      dpr: Math.min(window.devicePixelRatio || 1, 2),
    });
  }

  /* 分辨率跨档时重烘全部框；最多迭代 2 次（bake 可能改 fit 后的 rect）。 */
  function ensureAtlasRes() {
    let changed = false;
    for (let i = 0; i < 2; i++) {
      const res = currentAtlasRes();
      if (res === state.textAtlasRes) break;
      state.textAtlasRes = res;
      changed = true;
      for (const l of state.textLayers) for (const b of (l.boxes || [])) refreshBox(l, b, true);
    }
    if (changed) state.textAtlas = null;
  }

  /**
   * 相机缩放/视口变化后的图集清晰度复核（防抖 250ms，2026-12-03 抗栅格化）。
   *
   * 为什么不直接重烘：onViewChange 在滚轮/拖拽缩放的每一帧都会触发，而一次 1024²
   * 重烘的 P95 已达 120ms —— 不防抖会直接拖垮交互。ensureAtlasRes 内部只在
   * 「档位真正变化」时才重烘，所以这里合并调用即可。
   */
  let atlasResTimer = 0;
  function scheduleAtlasResCheck() {
    if (atlasResTimer) clearTimeout(atlasResTimer);
    atlasResTimer = setTimeout(() => {
      atlasResTimer = 0;
      const before = state.textAtlasRes;
      try {
        ensureAtlasRes();
        if (state.textAtlasRes !== before) {
          syncTextPass();          /* 分辨率变了 → 重合成 + 重传纹理 */
        }
      } catch (e) {
        console.warn('[文本图集] 分辨率复核失败：', e);
      }
    }, 250);
  }

  function findTextLayer(id) {
    return state.textLayers.find(x => x.id === id) || null;
  }

  function nextTextId() {
    let k = 1;
    while (findTextLayer('t' + k)) k++;
    return 't' + k;
  }

  const boxKey = (layerId, boxId) => layerId + ':' + boxId;
  const firstBox = l => (l && l.boxes && l.boxes[0]) || null;

  /* 层字段 = 首框镜像（旧版/旧面板可读；v3 渲染只读 boxes） */
  function syncLayerMirror(l) {
    const b = firstBox(l);
    if (!b) return l;
    l.content = b.content;
    l.font = b.font;
    l.weight = b.weight;
    l.fontSize = b.fontSize;
    l.letterSpacing = b.letterSpacing;
    l.lineHeight = b.lineHeight;
    l.align = b.align;
    l.valign = b.valign;
    l.autoShrink = JSON.parse(JSON.stringify(b.autoShrink));
    l.overflow = b.overflow;
    l.fill = JSON.parse(JSON.stringify(b.fill));
    l.stroke = JSON.parse(JSON.stringify(b.stroke));
    l.shadow = JSON.parse(JSON.stringify(b.shadow));
    l.material = b.material;
    l.heightOffset = b.heightOffset;
    l.rotation = b.rotation;
    l.layoutMode = NS.textLayers.LAYOUT_KINDS.includes(b.layout.kind) ? b.layout.kind : 'straight';
    const leg = b.legacy || {};
    if (leg.anchor) l.anchor = JSON.parse(JSON.stringify(leg.anchor));
    if (leg.arcRadius != null) l.arcRadius = leg.arcRadius;
    if (leg.startAngle != null) l.startAngle = leg.startAngle;
    if (leg.endAngle != null) l.endAngle = leg.endAngle;
    if (leg.distribution != null) l.distribution = leg.distribution;
    if (leg.orientation != null) l.orientation = leg.orientation;
    if (leg.autoFlip != null) l.autoFlip = leg.autoFlip;
    if (leg.path !== undefined) l.path = leg.path ? JSON.parse(JSON.stringify(leg.path)) : null;
    return l;
  }

  /* 只重烘该框（形状级脏才重画）；返回框位图
   * @param opts {res?:number} 指定烘焙档位（拖拽期用粗档 512，松手用终档）。
   *   注意：位图尺寸随档位变化，粗档位图会被标记 coarse=true，
   *   松手后必须再走一次终档（NS.rebake.forceNow），否则画面停在粗档。 */
  function refreshBox(l, b, force, opts) {
    const key = boxKey(l.id, b.id);
    const prev = state.boxBaked[key] || null;
    const prevBox = state.boxPrev[key] || null;
    const wantRes = (opts && opts.res) || 0;
    try {
      const dirty = force || !prev || !prevBox || NS.textLayers.isDirtyBoxShape(prevBox, b);
      textStatsCount.layout[l.id] = (textStatsCount.layout[l.id] || 0) + 1;
      if (!dirty) return prev;
      /* 预览/提交共用当前自适应 atlas 分辨率；大字号按 2× 字高升 2048/4096。
       * 拖拽期传入 wantRes（粗档 512）以压低单帧成本；串行终档会覆盖它。 */
      const baseRes = state.textAtlasRes || TEXT_ATLAS_FALLBACK;
      const res = wantRes ? Math.min(baseRes, wantRes) : baseRes;
      const hi = NS.textBake.bakeBox(b, res, res);
      const target = NS.textBake.boxSize(b, res, res);
      const out = (hi.w === target.w && hi.h === target.h)
        ? hi
        : NS.textBake.downsampleBitmap(hi, target.w, target.h);
      out.coarse = res < baseRes;
      out.bakeRes = res;
      state.boxBaked[key] = out;
      state.boxPrev[key] = JSON.parse(JSON.stringify(b));
      state.boxVersion[key] = (state.boxVersion[key] || 0) + 1;
      out.version = state.boxVersion[key];
      state.textAtlas = null;
      textStatsCount.bake[l.id] = (textStatsCount.bake[l.id] || 0) + 1;
      return out;
    } catch (err) {
      console.warn('[文本框] 烘焙失败：', err);
      NS.ui.toast('文本烘焙失败：' + err.message, true);
      return prev;
    }
  }

  function refreshLayerBoxes(l, force) {
    for (const b of (l.boxes || [])) refreshBox(l, b, force);
  }

  /* 缩略图专用的补烘（唯一入口：handlers.onSyncBoxBake）。
   * 为什么需要：refreshBox 只在"形状级脏"时才重烘，而 bakeBox 会在 layoutBox 里把
   * fit:'text' 的框 rect 改写成内容包围盒 —— 内容变短后 rect 变了、位图还是旧的大图；
   * 若该层不是当前激活层，就没有任何路径触发重烘，缩略图会把旧位图按新 rect 拉变形。
   * 约束：不写历史；重入直接放弃。
   *
   * **必须补一次重合成**：refreshBox 会把 state.textAtlas 置空（要求下次重建），
   * 若这里只烘不合，图集就永久停在 null —— 表现为「打完字画布上却没有文字」，
   * 导出随之也丢字。补的是 rebuildAtlas（只做 CPU 重合成 + 换纹理），不是 sync()，
   * 因此不会形成 sync → 缩略图 → 补烘 的循环。
   *
   * 2026-12-07：本函数不再同步执行。改为「登记到 NS.rebake，由 REBAKE 阶段合并节流」——
   * 原实现每张缩略图 miss 都强制全量重烘 + 1024²/2048² 重合成，是拖拽卡顿的主因之一。
   * 仍然保留同步路径 syncBoxBakeNow 供单测与"松手后立刻清晰"使用。 */
  let boxBakeBusy = false;
  /* 特征色表是否已上传到 GPU（材质表是静态的，上传一次就够） */
  let colorLutUploaded = false;

  function syncBoxBakeNow(layerId, boxId, opts) {
    if (boxBakeBusy) return null;
    const l = findTextLayer(layerId);
    if (!l) return null;
    const b = (l.boxes || []).find(x => x.id === boxId);
    if (!b) return null;
    boxBakeBusy = true;
    try {
      const out = refreshBox(l, b, true, opts) || null;
      if (state.textAtlas == null) rebuildAtlas();   /* 内容已失效 → 立即重合成，避免图集停在 null */
      return out;
    } catch (err) {
      console.warn('[文本框] 补烘后重合成失败：', err);
      return null;
    } finally {
      boxBakeBusy = false;
    }
  }

  /** 排队补烘（不立即执行，由 scheduler 的 REBAKE 阶段按 33ms/100ms 节流合并） */
  function syncBoxBake(layerId, boxId) {
    if (!findTextLayer(layerId)) return null;
    if (NS.rebake) { NS.rebake.schedule(layerId, boxId, { force: true }); return null; }
    return syncBoxBakeNow(layerId, boxId);
  }

  /* NS.rebake 的真正实现：一次 flush 内烘焙全部 pending 框，最后只做一次重合成。
   * coarse=true（拖拽/滑块输入中）时用低分辨率档烘焙，松手后由 forceNow 补终档。 */
  function rebakeFlush(batch, o) {
    if (NS.perf) NS.perf.bump('bakeFull');
    const opts = o && o.coarse ? { res: o.coarseRes } : null;
    let baked = 0;
    for (const [key] of batch) {
      const sep = key.lastIndexOf(':');
      const layerId = key.slice(0, sep);
      const boxId = key.slice(sep + 1);
      if (boxId === '*') {
        const l = findTextLayer(layerId);
        if (!l) continue;
        for (const b of (l.boxes || [])) {
          if (!boxBakeBusy) { refreshBox(l, b, true, opts); baked++; }
        }
        continue;
      }
      if (!boxBakeBusy) { if (syncBoxBakeNow(layerId, boxId, opts)) baked++; }
    }
    if (baked && state.textAtlas == null && !atlasBuilding) rebuildAtlas();
    return { baked, coarse: !!(o && o.coarse) };
  }

  /* 文本 atlas 域（2026-12-07 v2）：**恒为画布 0..1**。
   *
   * 历史（教训）：v1 曾把域扩到「画布 ∪ 文本包围盒」，让文字可以远离画布仍可见。
   *   但 boxSize() 的烘焙密度只与框自身尺寸有关、与 atlas res 无绑定，
   *   扩域后位图被按错误密度写入 atlas —— 结果文字完全不可见。
   *   因此撤掉扩域能力：域恒为 0..1，片元映射恒为 (1,1)/(0,0)（= 改动前行为）。
   *
   * 「文字不被底座切断」改由另外两条保证（这才是正确手段）：
   *   1. renderer.fit() 的取景纳入文本包围盒（EXTENT_ALL.text）；
   *   2. 文本框的拖拽边界收敛到可见区（text-extent.TEXT_DRAG_LIMIT_UV = 0.62）。
   *
   * 保留本函数与 atlasDomainUniforms 是为了让调用点 / 测试 / 导出装配保持一个明确入口。
   */
  const ATLAS_DOMAIN_UNIT = { x0: 0, y0: 0, x1: 1, y1: 1 };
  function textAtlasDomain() {
    return ATLAS_DOMAIN_UNIT;
  }

  /* 把域换算成片元用的 badgeUv → textUv 映射（单位域 → 恒等映射） */
  function atlasDomainUniforms(dom) {
    const d = dom || ATLAS_DOMAIN_UNIT;
    const w = Math.max(1e-6, d.x1 - d.x0);
    const h = Math.max(1e-6, d.y1 - d.y0);
    return {
      scale: [1 / w, 1 / h],
      offset: [-d.x0 / w, -d.y0 / h],
    };
  }

  /* 合成一张 RGBA → 单张纹理。签名未变复用旧纹理，零上传。
   * 不再对非活动文本层做 ghost：未隐藏图层始终满透明度渲染，交互隔离只靠命中层。
   * 重入保护：ensureAtlasRes 在分辨率跨档时会 refreshBox → syncBoxBake → rebuildAtlas，递归一次即返回，
   * 外层那次合并完成后图集已是最新。 */
  let atlasBuilding = false;
  function rebuildAtlas(exclude) {
    if (NS.perf) NS.perf.bump('atlasBuild');
    if (atlasBuilding) return state.textAtlas;
    atlasBuilding = true;
    try {
      ensureAtlasRes();
      const ex = typeof exclude === 'string' ? { boxId: exclude } : (exclude || null);
      const res = state.textAtlasRes || TEXT_ATLAS_FALLBACK;
      /* 域恒为单位域（v2）：不再进签名，也不再传给 compositeAtlas */
      state.atlasDomain = ATLAS_DOMAIN_UNIT;
      const out = NS.textBake.compositeAtlas(state.textLayers, state.boxBaked, res, {
        exclude: ex,
        buffer: state.atlasBuf,
      });
      state.atlasBuf = out.pixels;
      const prev = state.textAtlas;
      if (prev && prev.sig === out.sig) {
        NS.renderer.setTextTexture(prev);
        /* 签名不变只说明几何/内容没变；材质索引图可能仍在 prev 上（v2 恒产出），
         * 但 prev.matId 属于上一轮 atlas，要确保它已绑上。 */
        syncAtlasMatId(prev);
        return prev;
      }
      state.textAtlas = out;
      NS.renderer.setTextTexture(out);   /* 主纹理与 matId 一起绑（renderer 内部处理 out.matId） */
      state.atlasMatId = out.matId || null;
      return out;
    } finally {
      atlasBuilding = false;
    }
  }

  /* 签名复用路径专用：主纹理没重建，但 matId 索引图仍需确保已绑上。 */
  function syncAtlasMatId(atlas) {
    if (!NS.renderer.setTextMatIdTexture) return;
    const m = atlas && atlas.matId;
    if (m && m.pixels) {
      NS.renderer.setTextMatIdTexture(m);
      state.atlasMatId = m;
    }
  }

  /**
   * 当前文本渐变参数（2026-12-03 v2）。
   *
   * 取「活动文本框」的材质默认值，再叠加框级覆盖（gradBoost）。
   * 多个框材质不同时，片元按像素查材质索引（uTextMatIdTex），
   * 这里的 strength/contrast 是全局兜底值 —— 取第一个有材质的框即可。
   *
   * @returns {{halfPx:number, strength:number, contrast:number, bias:number}}
   */
  function currentGradientParams() {
    const out = { halfPx: 12, strength: 1, contrast: 1, bias: 0 };
    const tl = NS.textMaterials;
    const layers = state.textLayers || [];
    /* 笔画半宽：优先用活动框，其次任意有烘焙结果的框 */
    const l = findTextLayer(state.textSelection) || layers.find(x => x && x.visible !== false) || layers[0];
    const b = l ? activeBox(l) : null;
    let mat = null;
    if (b) {
      const bm = state.boxBaked[boxKey(l.id, b.id)];
      if (bm && bm.halfWidthPx > 0) out.halfPx = bm.halfWidthPx;
      if (b.matId && tl) {
        const idx = tl.indexOf(b.matId);
        if (idx >= 0) mat = tl.TEXT_MATERIALS[idx];
      }
    }
    if (mat) {
      out.strength = mat.gradStrength != null ? mat.gradStrength : 1;
      out.contrast = mat.gradContrast != null ? mat.gradContrast : 1;
    }
    /* 框级立体强度覆盖 */
    if (b && b.gradBoost != null) {
      out.strength = Math.min(4, Math.max(0.25, Number(b.gradBoost) || 1));
    }
    return out;
  }

  /**
   * 文本 Pass 的全部可调 uniform（**唯一来源**，预览 syncTextPass 与导出 exportJob 共用）。
   *
   * 历史教训：导出侧曾自行调用 textMatUniforms 并写死 aaPx/time，而文本片元读的是
   * uMatOn/uStrokeHalfPx/uGradStrength/uGradContrast/uGradBias/uLightDir2 ——
   * 导出文字因此用的是「默认渐变参数 + 冻结的光向」，与画布不一致。
   * 现在两边都只从这里取，改一处即两边同时改。
   *
   * @param {number[]} [lightDir] 已归一化的光向（缺省取渲染器当前光向）
   * @returns {{grad:object, shadow:object}}
   */
  function textPassUniforms(lightDir) {
    const gm = currentGradientParams();
    const sp = NS.textShadow.params(state.textShadow);
    const ld = (Array.isArray(lightDir) && lightDir.length === 3)
      ? lightDir
      : ((NS.renderer.currentLightDir && NS.renderer.currentLightDir())
        || NS.lighting.lightDirFromPointer(state.light.px, state.light.py));
    return {
      grad: {
        matOn: state.textMatOn !== false,
        halfPx: gm.halfPx,
        strength: gm.strength,
        contrast: gm.contrast,
        bias: gm.bias,
        unlit: state.unlit,
        /* 阴影方向必须与渲染器 tick 下发的光向同源（provider），否则拖光照时阴影不动 */
        lightDir: ld,
      },
      shadow: {
        on: !!sp.on,
        maxDistPx: sp.maxDistPx,
        alpha: sp.alpha,
        color: sp.color,
        offsetUv: sp.offsetUv
      },
    };
  }

  /* 把文本层栈同步到文本 Pass：可见层列表 → uTextOn；像素走 rebuildAtlas */
  function syncTextPass() {
    if (!NS.renderer || !NS.renderer.textUniforms) return;
    const u = NS.renderer.textUniforms;
    /* 特征色表（256×1，每材质 5 个 texel）只依赖静态材质表，上传一次即可。
     * 片元按 uTextMatIdTex 的索引 ×5 去查这 5 个特征色。 */
    if (!colorLutUploaded && NS.textMaterials && NS.renderer.setTextColorLut) {
      NS.renderer.setTextColorLut(NS.textMaterials.colorLutPixels());
      colorLutUploaded = true;
    }
    const slots = NS.shader.syncTextLayers(u, state.textLayers);
    state.shaderTextSlots = slots;
    /* 文本 Pass 的参数（渐变 + 阴影）一律来自 textPassUniforms（唯一来源，导出同源） */
    const tp = textPassUniforms();
    NS.shader.syncTextGradientUniforms(u, tp.grad);
    u.uTextShadowOn = tp.shadow.on ? 1 : 0;
    u.uTextShadowMaxDist = tp.shadow.maxDistPx;
    u.uTextShadowAlpha = tp.shadow.alpha;
    u.uTextShadowColor = tp.shadow.color;
    u.uTextShadowOffset = tp.shadow.offsetUv;
    if (!slots.length) {
      state.textAtlas = null;
      state.atlasDomain = { x0: 0, y0: 0, x1: 1, y1: 1 };
      /* 直接赋值（不要真值判空：未声明时是 undefined，判断会静默跳过） */
      u.uTextUvScale = [1, 1];
      u.uTextUvOffset = [0, 0];
      NS.renderer.setTextTexture(null);
      return;
    }
    rebuildAtlas();
    /* 域映射恒为恒等（v2）：保留下发是为了让片元的读取路径稳定，值永为 (1,1)/(0,0) */
    const du = atlasDomainUniforms(ATLAS_DOMAIN_UNIT);
    /* 直接赋值：不要用 `if (u.uTextUvScale)` 判空 —— 未声明时它是 undefined，判断会静默跳过，
     * 而片元里未设置的 uniform 默认为 0，会让 textUv 恒为 (0,0)（文字整段不可见）。 */
    u.uTextUvScale = du.scale;
    u.uTextUvOffset = du.offset;
  }

  /* 兼容旧入口：重烘该层所有框 + 重合成 */
  function refreshTextLayer(id, force) {
    const l = findTextLayer(id);
    if (!l) return null;
    refreshLayerBoxes(l, force);
    syncTextPass();
    const b = firstBox(l);
    return b ? (state.boxBaked[boxKey(l.id, b.id)] || null) : null;
  }

  /* 诊断信息（验收 2：改 A 层时 B/C 的 bake 计数不变） */
  function textStats() {
    return { bake: { ...textStatsCount.bake }, layout: { ...textStatsCount.layout } };
  }

  /* ---------------- 文字预设 v2（F1）：6 套徽章常用版式（数据即契约） ---------------- */

  const TEXT_PRESETS_V2 = [
    {
      id: 'preset-v2-title-arch', name: '主标题弧排', desc: '上弧线主标题 · 铜质 · 字面抬升',
      layerName: '主标题', content: '卓越服务',
      boxes: [{
        content: '卓越服务', fontSize: 132, weight: 'bold',
        fill: { type: 'solid', color: '#ffd27a' }, material: 1, heightOffset: 0.25,
        fit: 'text', rect: { x: 0.28, y: 0.2, w: 0.44, h: 0.22 },
        layout: { kind: 'archUp', curvature: 55, orientation: 'out' },
      }],
    },
    {
      id: 'preset-v2-sub-straight', name: '副标题直排', desc: '直排副标题 · 平涂 · 深色描边',
      layerName: '副标题', content: '以匠心 · 铸经典',
      boxes: [{
        content: '以匠心 · 铸经典', fontSize: 56, weight: 'normal', letterSpacing: 4,
        fill: { type: 'solid', color: '#f4efe2' }, material: 7,
        stroke: { width: 6, color: '#1b1b1b' },
        fit: 'text', rect: { x: 0.3, y: 0.62, w: 0.4, h: 0.1 },
        layout: { kind: 'straight', flowAngle: 0 },
      }],
    },
    {
      id: 'preset-v2-ring-brand', name: '环字品牌名', desc: '整圈环字 · 跟随图案材质',
      layerName: '品牌环字', content: 'BRAND · SINCE 1998',
      boxes: [{
        content: 'BRAND · SINCE 1998', fontSize: 64, weight: 'bold',
        fill: { type: 'solid', color: '#e8e2d4' }, material: 0,
        fit: 'text', rect: { x: 0.2, y: 0.2, w: 0.6, h: 0.6 },
        layout: { kind: 'ring', radius: 0.4, spread: 'full', orientation: 'out', direction: 'cw' },
      }],
    },
    {
      id: 'preset-v2-year-diagonal', name: '年份斜排', desc: '斜排年份 · 全息 · 字面抬高',
      layerName: '年份', content: '2026',
      boxes: [{
        content: '2026', fontSize: 160, weight: '900',
        fill: { type: 'solid', color: '#ffffff' }, material: 6, heightOffset: 0.3,
        fit: 'text', rect: { x: 0.32, y: 0.4, w: 0.36, h: 0.16 },
        layout: { kind: 'diagonal', flowAngle: 30 },
      }],
    },
    {
      id: 'preset-v2-outline-emphasis', name: '描边强调', desc: '金质超粗 + 外扩轮廓，压在浅底上也清楚',
      layerName: '描边强调', content: '金榜题名',
      boxes: [{
        content: '金榜题名', fontSize: 120, weight: '900',
        fill: { type: 'solid', color: '#ffe9a8' }, material: 3,
        stroke: { width: 10, color: '#5a3a00' },
        outline: { on: true, width: 10, color: '#1a1208' },
        fit: 'text', rect: { x: 0.25, y: 0.4, w: 0.5, h: 0.2 },
        layout: { kind: 'straight', flowAngle: 0 },
      }],
    },
    {
      id: 'preset-v2-min-flat', name: '极简平涂', desc: '双行平涂：主行 + 字距副行',
      layerName: '极简标题', content: '设计之选',
      boxes: [
        {
          content: '设计之选', fontSize: 110, weight: 'bold',
          fill: { type: 'solid', color: '#2f6fed' }, material: 7,
          fit: 'text', rect: { x: 0.25, y: 0.36, w: 0.5, h: 0.18 },
          layout: { kind: 'straight', flowAngle: 0 },
        },
        {
          content: 'DESIGN CHOICE', fontSize: 44, weight: 'normal', letterSpacing: 8,
          fill: { type: 'solid', color: '#ffffff' }, material: 7,
          fit: 'text', rect: { x: 0.3, y: 0.6, w: 0.4, h: 0.08 },
          layout: { kind: 'straight', flowAngle: 0 },
        },
      ],
    },
  ];

  /* 从预设构造 v3 图层（纯函数）：分配 id / z，逐框 clamp；不写 state */
  function presetToLayer(pre, id, z) {
    const b = pre.boxes[0];
    const base = {
      type: 'text', id: id || ('t' + Date.now().toString(36)), name: pre.layerName || pre.name,
      visible: true, locked: false, z: z == null ? 10 : z, opacity: 1,
      content: b.content, fontSize: b.fontSize, font: b.font || 'sans-serif', weight: b.weight || 'bold',
      letterSpacing: b.letterSpacing || 0, lineHeight: b.lineHeight || 1.2,
      align: b.align || 'center', valign: b.valign || 'middle',
      autoShrink: { on: true, minFontSize: 20 }, overflow: b.overflow || 'wrap',
      fill: b.fill || { type: 'solid', color: '#ffcc66' },
      stroke: b.stroke || { width: 0, color: '#000000' },
      shadow: b.shadow || { blur: 0, dx: 0, dy: 0, color: '#000000', alpha: 0.35 },
      material: b.material != null ? b.material : 0,
      heightOffset: b.heightOffset != null ? b.heightOffset : 0.2,
      layoutMode: (b.layout && b.layout.kind) || 'straight',
      rotation: 0, anchor: { mode: 'center' },
      boxes: (pre.boxes || []).map((bx, i) => Object.assign({}, bx, {
        id: 'b' + (i + 1), z: i, visible: true, locked: false, fit: bx.fit || 'text',
        rect: Object.assign({ x: 0.4, y: 0.44, w: 0.2, h: 0.12 }, bx.rect || {}),
        layout: Object.assign({}, NS.textLayers.defaultBox('x').layout, bx.layout || {}),
      })),
    };
    const layer = NS.textLayers.clampLayer(base);
    for (const bx of layer.boxes) NS.textLayers.clampBox(bx);
    return layer;
  }

  /* ================= 版式预设 → 框（2026-12-03） =================
   *
   * 三个入口：
   *   addTextLayerWithPreset(id)          新建文本层（含 1 个按预设初始化的框）
   *   addTextBoxWithPreset(id)            在当前文本层新建一个框
   *   applyPresetToBox(layer, box, id)    把预设的框级字段套到**已有**框（不新建）
   *
   * 字段白名单为什么必须显式列出：
   *   defaultBox 里有 name / z 两个字段，与**图层级**的 name / z 同名但语义不同
   *  （框名/框序 vs 图层名/层序）。若按「排除图层字段名」判断，会把框自身的
   *  name/z 误判为图层字段而漏搬，或反过来误改图层。故用显式两表，合计 32 项，
   *  与 defaultBox 实际字段数一致（无遗漏、无交叠）。
   */

  /* 允许从预设搬运到框的字段（框级 / 版式语义） */
  const BOX_PRESET_KEYS = [
    'content', 'font', 'fontId', 'weight', 'fontSize', 'letterSpacing', 'lineHeight',
    'align', 'valign', 'autoShrink', 'overflow', 'fill', 'stroke', 'outline',
    'shadow', 'material', 'matId', 'gradBoost', 'heightOffset', 'layout',
  ];
  /* 明确不搬运：框的身份、几何、显隐、历史兼容 */
  const NOT_MOVED_KEYS = [
    'id', 'name', 'z', 'visible', 'locked',
    'rect', 'fit', 'rotation', 'scale', 'stretchX', 'stretchY',
    'legacy',
  ];

  /* 5 种布局：建模为「内建预设」，与 6 个版式预设同构，
   * 这样「布局」下拉的 11 项走同一条 applyPresetToBox 路径，没有第二套分支。 */
  const LAYOUT_PRESETS = [
    { id: 'layout:straight', name: '直排', boxes: [{ layout: { kind: 'straight' } }] },
    { id: 'layout:archUp', name: '上弧线', boxes: [{ layout: { kind: 'archUp' } }] },
    { id: 'layout:archDown', name: '下弧线', boxes: [{ layout: { kind: 'archDown' } }] },
    { id: 'layout:ring', name: '整圈环字', boxes: [{ layout: { kind: 'ring' } }] },
    { id: 'layout:diagonal', name: '斜排', boxes: [{ layout: { kind: 'diagonal' } }] },
  ];

  /**
   * 按 id 取预设的**首框 patch**。6 个版式预设与 5 种内建布局都能解析。
   * @returns {object|null} patch（可含 BOX_PRESET_KEYS 中的任意字段）
   */
  function resolvePresetPatch(presetId) {
    const id = String(presetId || '');
    const lay = LAYOUT_PRESETS.find(x => x.id === id);
    if (lay) return lay.boxes[0];
    const pre = TEXT_PRESETS_V2.find(p => p.id === id);
    if (pre && pre.boxes && pre.boxes[0]) return pre.boxes[0];
    return null;
  }

  /** 把 patch 的框级字段写进 box（就地修改）。content 仅在框为空时写入。 */
  function applyPatchToBox(box, patch) {
    if (!box || !patch) return false;
    for (const k of BOX_PRESET_KEYS) {
      if (!(k in patch)) continue;
      if (k === 'content') {
        /* 不覆盖用户已输入的文字；只有空框才写入预设示例文案 */
        if (!box.content) box.content = patch.content;
        continue;
      }
      if (k === 'layout') {
        box.layout = Object.assign({}, NS.textLayers.defaultBox('x').layout, box.layout || {}, patch.layout || {});
        continue;
      }
      const v = patch[k];
      box[k] = (v && typeof v === 'object') ? JSON.parse(JSON.stringify(v)) : v;
    }
    return true;
  }

  /**
   * 新建文本层，其首框按 presetId 初始化；选中该框并进入编辑态。
   *
   * 三种图层状态下行为**完全相同**（用户 2026-12-03 裁决：总是新建层）：
   *   ① 当前在某个文本层 ② 当前无文本层 ③ 当前在其他图层
   * 因为本函数无条件 push 新层并切到 text 模式，与调用前的 layerMode 无关。
   *
   * @returns {object|null} 新建的文本层
   */
  function addTextLayerWithPreset(presetId) {
    const patch = resolvePresetPatch(presetId);
    if (!patch) { NS.ui.toast('未知版式：' + presetId, 'warn'); return null; }
    if (state.textLayers.length >= TEXT_MAX) {
      NS.ui.toast('文本图层最多 ' + TEXT_MAX + ' 层', 'warn');
      return null;
    }
    const id = nextTextId();
    const layer = NS.textLayers.defaultLayer(id);
    /* 用自带的第一个框套预设（defaultLayer 本身就有 1 个框，不再新建第二个） */
    const b0 = layer.boxes && layer.boxes[0];
    if (!b0) { NS.ui.toast('新建文本层失败：无默认文本框', 'warn'); return null; }
    applyPatchToBox(b0, patch);
    NS.textLayers.clampLayer(layer);
    layer.z = 10 + state.textLayers.length;
    state.textLayers.push(layer);
    state.textSelection = layer.id;
    state.selectedBoxIds = [b0.id];
    state.layerMode = 'text';
    for (const pi of state.patternItems) pi.fill.tool = 'off';
    NS.renderer.setFillMode(false);
    if (NS.renderer.setLayerAlpha) NS.renderer.setLayerAlpha(1, 1);
    refreshTextLayer(layer.id, true);
    sync();
    NS.ui.updateLayerBar();
    NS.ui.updateTextPanel();
    syncFloatPanel();
    /* 与「＋文本框」观感一致的关键：聚焦输入框（addTextBox 已有此行为） */
    if (NS.ui.focusTextEditor) NS.ui.focusTextEditor();
    return layer;
  }

  /**
   * 在当前文本层新建一个框，并用 presetId 初始化。
   * @returns {object|null} 新建的框
   */
  function addTextBoxWithPreset(presetId) {
    const patch = resolvePresetPatch(presetId);
    if (!patch) { NS.ui.toast('未知版式：' + presetId, 'warn'); return null; }
    const l = findTextLayer(state.textSelection);
    if (!l) { NS.ui.toast('请先进入一个文本图层', 'warn'); return null; }
    const box = addTextBox(l.id, patch);
    return box;
  }

  /**
   * 把预设的框级字段套到**已有**的框上（不新建任何东西）。
   * 「布局」下拉的 11 项都走这里。
   *
   * 不搬运：id/name/z/visible/locked（身份显隐）、rect/fit/rotation/scale/stretchX/Y（几何）、
   *          legacy —— 套版式不该让框飞走或改掉图层属性。
   *
   * @returns {boolean} 是否成功
   */
  function applyPresetToBox(layerId, boxId, presetId) {
    const patch = resolvePresetPatch(presetId);
    if (!patch) { NS.ui.toast('未知版式：' + presetId, 'warn'); return false; }
    const l = findTextLayer(layerId);
    if (!l) { NS.ui.toast('请先选中一个文本框', 'warn'); return false; }
    const b = (l.boxes || []).find(x => x.id === boxId);
    if (!b) { NS.ui.toast('请先选中一个文本框', 'warn'); return false; }
    applyPatchToBox(b, patch);
    NS.textLayers.clampBox(b);
    syncLayerMirror(l);
    refreshBox(l, b, true);
    syncTextPass();
    sync();
    NS.ui.updateTextPanel();
    syncFloatPanel();
    return true;
  }

  function addTextLayer(preset) {
    if (state.textLayers.length >= TEXT_MAX) {
      NS.ui.toast('文本图层最多 ' + TEXT_MAX + ' 层', 'warn');
      return null;
    }
    const id = nextTextId();
    const layer = preset
      ? Object.assign(NS.textLayers.deserialize([preset])[0], { id })
      : NS.textLayers.defaultLayer(id);
    layer.z = 10 + state.textLayers.length;
    NS.textLayers.clampLayer(layer);   // 预设/克隆进层前先按契约夹紧
    state.textLayers.push(layer);
    state.textSelection = layer.id;
    state.selectedBoxIds = layer.boxes.length ? [layer.boxes[0].id] : [];
    state.layerMode = 'text';
    { for (const p of state.patternItems) p.fill.tool = 'off'; NS.renderer.setFillMode(false); }
    if (NS.renderer.setLayerAlpha) NS.renderer.setLayerAlpha(1, 1);
    refreshTextLayer(layer.id, true);
    sync();
    NS.ui.updateLayerBar();
    NS.ui.updateTextPanel();
    /* 新建图层即选中首框 → 立即弹出该框的参数浮窗。
     * 不加这句的话，新建后浮窗不出现，用户看不到任何参数面板（整块属性已搬进浮窗）。 */
    syncFloatPanel();
    return layer;
  }

  /* 复制文本层（整层深拷贝；框 id 层内唯一即可） */
  function duplicateTextLayer(id) {
    const src = findTextLayer(id);
    if (!src) return null;
    if (state.textLayers.length >= TEXT_MAX) { NS.ui.toast('文本图层最多 ' + TEXT_MAX + ' 层', 'warn'); return null; }
    const copy = JSON.parse(JSON.stringify(src));
    copy.id = nextTextId();
    copy.name = (src.name || '文本') + ' 副本';
    copy.z = 10 + state.textLayers.length;
    copy.boxes = (copy.boxes || []).map((b, i) => Object.assign(b, { id: 'b' + (i + 1), z: i }));
    NS.textLayers.clampLayer(copy);
    state.textLayers.push(copy);
    state.textSelection = copy.id;
    state.layerMode = 'text';
    if (NS.renderer.setLayerAlpha) NS.renderer.setLayerAlpha(1, 1);
    refreshTextLayer(copy.id, true);
    sync();
    NS.ui.updateLayerBar();
    NS.ui.updateTextPanel();
    return copy;
  }

  /* 新建文本框（P0-4 先暴露 API；UI 在图层/框操作条接） */
  function addTextBox(layerId, patch) {
    const l = findTextLayer(layerId);
    if (!l) return null;
    if (l.boxes.length >= NS.textLayers.BOX_MAX) {
      NS.ui.toast('单层最多 ' + NS.textLayers.BOX_MAX + ' 个文本框', 'warn');
      return null;
    }
    let n = 1;
    while (l.boxes.some(b => b.id === 'b' + n)) n++;
    const box = NS.textLayers.clampBox(Object.assign(NS.textLayers.defaultBox('b' + n), patch || {}));
    box.z = l.boxes.length;
    l.boxes.push(box);
    state.textSelection = l.id;
    state.layerMode = 'text';
    state.selectedBoxIds = [box.id];
    if (NS.renderer.setLayerAlpha) NS.renderer.setLayerAlpha(1, 1);
    NS.textLayers.clampLayer(l);
    syncLayerMirror(l);
    refreshBox(l, box, true);
    syncTextPass();
    sync();
    NS.ui.updateTextPanel();
    /* 新建框即选中 → 立即弹出参数浮窗（见 addTextLayer 的同款说明） */
    syncFloatPanel();
    /* 新建即输入：展开该层参数调试并聚焦内容框 */
    ensureLayerParams(l.id);
    if (NS.ui.focusTextEditor) NS.ui.focusTextEditor();
    return box;
  }

  function duplicateBox(layerId, boxId) {
    const l = findTextLayer(layerId);
    if (!l) return null;
    const b = (l.boxes || []).find(x => x.id === boxId);
    if (!b) return null;
    if (l.boxes.length >= NS.textLayers.BOX_MAX) { NS.ui.toast('单层最多 ' + NS.textLayers.BOX_MAX + ' 个文本框', 'warn'); return null; }
    let n = 1;
    while (l.boxes.some(x => x.id === 'b' + n)) n++;
    const copy = JSON.parse(JSON.stringify(b));
    copy.id = 'b' + n;
    copy.rect.x += 1 / 64;
    copy.rect.y += 1 / 64;
    copy.z = l.boxes.length;
    NS.textLayers.clampBox(copy);
    l.boxes.push(copy);
    state.textSelection = l.id;
    state.layerMode = 'text';
    state.selectedBoxIds = [copy.id];
    syncLayerMirror(l);
    refreshBox(l, copy, true);
    syncTextPass();
    sync();
    NS.ui.updateTextPanel();
    syncFloatPanel();   /* 复制后选中新框 → 浮窗跟着换 */
    return copy;
  }

  function centerSelectedBox(axis) {
    const l = findTextLayer(state.textSelection);
    const ids = state.selectedBoxIds || [];
    if (!l || !ids.length) return;
    return withHistory('居中文本框', () => {
      for (const b of l.boxes) {
        if (!ids.includes(b.id)) continue;
        if (axis === 'h') b.rect.x = (1 - b.rect.w) / 2;
        else b.rect.y = (1 - b.rect.h) / 2;
        b.legacy = b.legacy || {};
        b.legacy.anchor = { mode: 'percent', x: b.rect.x + b.rect.w / 2, y: b.rect.y + b.rect.h / 2 };
      }
      syncLayerMirror(l);
      state.textAtlas = null;
      syncTextPass();
      sync();
      NS.ui.updateTextPanel();
    });
  }

  function removeTextBox(layerId, boxId) {    const l = findTextLayer(layerId);
    if (!l) return;
    const i = l.boxes.findIndex(b => b.id === boxId);
    if (i < 0) return;
    l.boxes.splice(i, 1);
    state.selectedBoxIds = (state.selectedBoxIds || []).filter(id => id !== boxId);
    delete state.boxBaked[boxKey(layerId, boxId)];
    delete state.boxPrev[boxKey(layerId, boxId)];
    delete state.boxVersion[boxKey(layerId, boxId)];
    syncLayerMirror(l);
    syncTextPass();
    sync();
    NS.ui.updateTextPanel();
    syncFloatPanel();   /* 删框后选中集合变了 */
  }

  function removeTextLayer(id) {
    const i = state.textLayers.findIndex(x => x.id === id);
    if (i < 0) return;
    state.textLayers.splice(i, 1);
    for (const k of Object.keys(state.boxBaked)) if (k.startsWith(id + ':')) delete state.boxBaked[k];
    for (const k of Object.keys(state.boxPrev)) if (k.startsWith(id + ':')) delete state.boxPrev[k];
    for (const k of Object.keys(state.boxVersion)) if (k.startsWith(id + ':')) delete state.boxVersion[k];
    state.textAtlas = null;
    if (state.paramsLayerId === id) closeLayerParams();
    if (state.textSelection === id) {
      state.textSelection = state.textLayers.length
        ? state.textLayers[Math.min(i, state.textLayers.length - 1)].id : null;
      state.selectedBoxIds = [];
    }
    syncTextPass();
    sync();
    NS.ui.updateTextPanel();
    syncFloatPanel();   /* 删层后选中清空 → 浮窗关闭 */
  }

  function moveTextLayer(id, delta) {
    const i = state.textLayers.findIndex(x => x.id === id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= state.textLayers.length) return;
    const arr = state.textLayers;
    const tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
    arr.forEach((l, k) => { l.z = 10 + k; });   // z 随顺序重排，JSON 语义清晰
    state.textAtlas = null;
    syncTextPass();
    sync();
    NS.ui.updateTextPanel();
  }

  /* 拖拽排序：移动文本层到目标下标（目标为数组下标，0 = 最底） */
  function moveTextLayerTo(id, to) {
    const arr = state.textLayers;
    const from = arr.findIndex(x => x.id === id);
    if (from < 0) return;
    const target = Math.max(0, Math.min(arr.length - 1, to | 0));
    if (target === from) return;
    const [layer] = arr.splice(from, 1);
    arr.splice(target, 0, layer);
    arr.forEach((l, k) => { l.z = 10 + k; });
    state.textAtlas = null;
    syncTextPass();
    sync();
    NS.ui.updateTextPanel();
  }

  /* 清空图案层（全部图案项）：保留文本层与底板 */
  function clearPattern() {
    state.patternItems = [];
    state.activePatternId = null;
    NS.renderer.alignPatterns(0);
    NS.renderer.setFillMode(false);
    NS.ui.setFileInfoCleared();
    NS.ui.setThumb(null);
    NS.ui.updateFill();
    rebuildSdf();
  }

  /* 清空底板层：关闭 + 复位（可撤销：历史快照含 base 配置） */
  function clearBase() {
    withHistory('清空底板', () => {
      state.base = {
        enabled: false, shape: 'circle', borderWidth: 60,
        borderMaterial: 'gold',
        fillColor: [0.5, 0.38, 0.84],
      };
      state.baseTransform = { x: 0, y: 0, scale: 1.2, rotation: 0 };
      state.baseSdf = null;
      fitOnNextBuild = true;
      NS.ui.updateBase();
      NS.ui.updateLayerBar();
      sync();
      scheduleRebuild();
    });
    NS.ui.toast('已清空底板（可在参数面板重新启用）', 'ok');
  }

  /* 参数浮窗唯一入口：ensureLayerParams / openLayerParams / closeLayerParams（勿重复定义）。
   * 只展开面板，不改变 layerMode（进入/幽灵化仍由点卡片主体触发）。
   * 图案项分支（id = 图案 id）：四字段同一次写入，避免"无选中却在单项模式"的悬空态。 */
  function openLayerParams(id) {
    if (!id) return closeLayerParams();

    /* ---- 图案项：构图 + 填色（材质/纹路不在此浮窗，去整体浮窗） ---- */
    const p = patternById(id);
    if (p) {
      state.paramsLayerId = id;
      state.patternEditTarget = 'item';
      state.activePatternId = id;
      state.editPatternId = id;
      state.patternPanel.tab = 'compose';
      state.regionPickMode = false;
      sync();
      if (NS.ui.showLayerParams) NS.ui.showLayerParams('pattern:' + id);
      if (NS.ui.updateLayerStack) NS.ui.updateLayerStack();
      return;
    }

    if (id === 'pattern') {
      /* 整体态：没有填色功能，目标必须清空（否则 onFillPick 仍指向旧图案） */
      state.editPatternId = null;
      state.patternPanel.tab = 'compose';
      state.regionPickMode = false;
    } else if (id !== 'base') {
      const l = findTextLayer(id);
      if (!l) return closeLayerParams();
      if (state.textSelection !== id) {
        state.textSelection = id;
        state.selectedBoxIds = (l.boxes && l.boxes.length) ? [l.boxes[0].id] : [];
      }
    }
    if (state.paramsLayerId === id) return closeLayerParams();
    state.paramsLayerId = id;
    if (NS.ui.showLayerParams) NS.ui.showLayerParams(id);
    if (NS.ui.updateLayerStack) NS.ui.updateLayerStack();
    if (id !== 'base' && id !== 'pattern') NS.ui.updateTextPanel();
    syncFloatPanel();   /* 切换图层会自动选中首框 → 浮窗跟过去 */
    syncFloatPanel();   /* 切换图层会自动选中首框 → 浮窗跟过去 */
  }

  function closeLayerParams() {
    const wasPatternItem = !!patternById(state.paramsLayerId) || (state.paramsLayerId && String(state.paramsLayerId).indexOf('pattern:') === 0);
    state.paramsLayerId = null;
    state.editPatternId = null;
    state.patternPanel.tab = 'compose';
    state.regionPickMode = false;
    /* 离开图案参数浮窗：关掉填色工具，光标回到普通态 */
    const ap = activePattern();
    if (wasPatternItem && ap && ap.fill.tool !== 'off') {
      ap.fill.tool = 'off';
      NS.renderer.setFillMode(false);
    }
    if (NS.ui.closeLayerParams) NS.ui.closeLayerParams();
  }

  /* 确保某层参数浮窗处于打开状态（新建框时用，避免 toggle 语义把已开的浮窗关掉） */
  function ensureLayerParams(id) {
    if (state.paramsLayerId !== id) openLayerParams(id);
    else if (NS.ui.showLayerParams) NS.ui.showLayerParams(id);
  }

  function selectTextLayer(id) {
    state.textSelection = id || null;
    NS.ui.updateTextPanel();
  }

  /* 进入/切换图层：唯一入口；同步顶栏、侧栏、幽灵化与渲染 */
  function setLayerMode(mode) {
    if (!['pattern', 'base', 'group', 'text'].includes(mode)) mode = 'pattern';
    if (mode === 'text') {
      if (!state.textSelection || !findTextLayer(state.textSelection)) {
        state.textSelection = state.textLayers.length ? state.textLayers[state.textLayers.length - 1].id : null;
      }
      if (!state.textSelection) {
        const l = withHistory('新建文本层', () => addTextLayer(null));
        if (l) state.textSelection = l.id;
      }
      if (!state.textSelection) mode = 'pattern';
    }
    state.layerMode = mode;
    state.selectedBoxIds = [];
    syncFloatPanel();   /* 离开文本模式 → 关闭浮窗 */
    /* 进入图案层默认是「整体」编辑（与整体层语义对齐）；点图案·N 卡才切单项 */
    if (mode === 'pattern') state.patternEditTarget = 'group';
    const ap0 = activePattern();
    if (mode !== 'pattern' && ap0 && ap0.fill.tool !== 'off') {
      ap0.fill.tool = 'off';
      NS.renderer.setFillMode(false);
    }
    if (NS.renderer.setLayerAlpha) {
      NS.renderer.setLayerAlpha(1, 1);
    }
    state.textAtlas = null;
    syncTextPass();
    sync();
    if (NS.ui.setSideTab) NS.ui.setSideTab('layers');
    NS.ui.updateLayerBar();
    if (NS.ui.updateLayerStack) NS.ui.updateLayerStack();
    NS.ui.updateTextPanel();
    NS.ui.updateFill();
  }

  /* 输入会话：进入编辑时捕获 before（含内容与历史快照），预览可自由写模型，提交只入 1 条历史 */
  function beginTextEdit(layerId, boxId) {
    const l = findTextLayer(layerId);
    if (!l) return;
    const b = (l.boxes || []).find(x => x.id === boxId);
    if (!b) return;
    if (textEditSession && textEditSession.layerId === layerId && textEditSession.boxId === boxId) return;
    textEditSession = {
      layerId, boxId,
      beforeBox: JSON.parse(JSON.stringify(b)),
      beforeSnapshot: captureHistorySnapshot(),
    };
  }

  function previewTextContent(layerId, text) {
    const l = findTextLayer(layerId);
    if (!l) return;
    const b = activeBox(l);
    if (!b) return;
    beginTextEdit(layerId, b.id);
    const next = String(text == null ? '' : text);
    if (b.content === next) return;
    b.content = next;
    NS.textLayers.clampBox(b);
    syncLayerMirror(l);
    refreshBox(l, b, false);
    syncTextPass();
    sync();
    NS.ui.updateTextPanel();
  }

  function commitTextEdit(layerId, boxId, text) {
    const l = findTextLayer(layerId);
    if (!l) return { ok: false, message: '未选中文本图层' };
    const b = (l.boxes || []).find(x => x.id === boxId) || activeBox(l);
    if (!b) return { ok: false, message: '该图层没有文本框' };
    const session = (textEditSession && textEditSession.layerId === l.id && textEditSession.boxId === b.id)
      ? textEditSession : null;
    const beforeSnap = session ? session.beforeSnapshot : captureHistorySnapshot();
    const next = String(text == null ? '' : text);
    let message = '';
    let truncated = false;
    if (next.length === 0) {
      b.content = '';
      message = '内容为空，画布已清空';
    } else {
      const draft = NS.textCommit.input(NS.textCommit.create(l.id, b.content), next);
      const res = NS.textCommit.commit(draft, { layoutMode: b.layout.kind, fontSize: b.fontSize });
      b.content = res.content;
      truncated = !!res.truncated;
      message = res.message;
    }
    NS.textLayers.clampBox(b);
    syncLayerMirror(l);
    state.textCommitMessage = message;
    refreshBox(l, b, false);
    syncTextPass();
    sync();
    if (session && history) history.record('改文字', beforeSnap);
    textEditSession = null;
    NS.ui.updateTextPanel();
    NS.ui.toast(message, truncated ? 'warn' : 'ok');
    NS.ui.setTextStatus(message);
    return { ok: true, message, truncated };
  }

  function cancelTextEdit(layerId, boxId) {
    const s = textEditSession;
    textEditSession = null;
    if (!s) return;
    const l = findTextLayer(layerId);
    const b = l && (l.boxes || []).find(x => x.id === boxId);
    if (!l || !b) return;
    b.content = s.beforeBox.content;
    NS.textLayers.clampBox(b);
    syncLayerMirror(l);
    refreshBox(l, b, false);
    syncTextPass();
    sync();
    NS.ui.updateTextPanel();
  }

  /* 内容提交：校验/截断 → 写首框 → 夹紧 → 重烘该框 → 合成 → 可读提示。 */
  function commitTextContent(id, text) {
    const l = findTextLayer(id);
    if (!l) return { ok: false, message: '未选中文本图层' };
    const b = activeBox(l);
    if (!b) return { ok: false, message: '该图层没有文本框' };
    const draft = NS.textCommit.input(NS.textCommit.create(id, b.content), text);
    const res = NS.textCommit.commit(draft, { layoutMode: b.layout.kind, fontSize: b.fontSize });
    if (!res.ok) {
      NS.ui.toast(res.message, 'warn');
      NS.ui.setTextStatus(res.message);
      return res;
    }
    const before = b.content;
    b.content = res.content;
    NS.textLayers.clampBox(b);
    syncLayerMirror(l);
    state.textCommitMessage = res.message;
    if (b.content !== before || !state.boxBaked[boxKey(l.id, b.id)]) refreshBox(l, b, false);
    syncTextPass();
    sync();
    NS.ui.updateTextPanel();
    /* 内容生效后的可见性兜底：内容非空但层被隐藏 → 自动设为可见（A4） */
    if (l.visible === false && b.content) {
      l.visible = true;
      syncTextPass();
      sync();
      NS.ui.updateTextPanel();
      NS.ui.toast(res.message + ' · 已自动设为可见', 'ok');
    } else {
      NS.ui.toast(res.message, res.truncated ? 'warn' : 'ok');
    }
    NS.ui.setTextStatus(res.message);
    return res;
  }

  /* 设置参数：框级 key 写首框，层/旧兼容 key 写层；按变更层级决定重烘或只重合成 */
  /* 当前操作框：优先多选中的第一个，否则首框（兼容旧单框 API） */
  function activeBox(l) {
    if (!l) return null;
    const ids = state.selectedBoxIds || [];
    for (const b of (l.boxes || [])) if (ids.includes(b.id)) return b;
    return firstBox(l);
  }

  /**
   * 文本材质提示（唯一入口）：把槽位翻译成用户看得懂的名字再弹 toast。
   * @param {number} slot 实际生效的材质槽
   * @param {boolean} ok 是否与用户所选一致（false 时给错误样式并说明）
   * @param {number} [count] 多选批量时受影响的框数
   */
  function toastMaterialSlot(slot, ok, count) {
    if (!NS.ui || !NS.ui.toast) return;
    const n = Number(slot) || 0;
    let name;
    if (n === 0) name = '跟随图案层';
    else if (n === 7) name = '无材质（平涂）';
    else {
      const keys = NS.materials.KEYS || [];
      const k = keys.find(key => NS.materials.SLOT_OF && NS.materials.SLOT_OF[key] === n);
      name = k ? NS.materials.PRESETS[k].name : ('材质 ' + n);
    }
    if (!ok) {
      NS.ui.toast('材质切换失败：实际生效为「' + name + '」', true);
      return;
    }
    const suffix = count > 1 ? '（' + count + ' 个文本框）' : '';
    NS.ui.toast('文本材质已切换为「' + name + '」' + suffix);
  }

  /**
   * 应用文字材质（2026-12-03 v2）。
   *
   * 与 v1 的 setMaterialSlot 的差别：材质不再借道「图案层材质 LUT 槽位」，
   * 而是写 box.matId（字符串），由 atlas 产出每像素索引图 + 5 个特征色做径向渐变。
   * 所以这里**不需要** applyRegionTextures（图案层），也不重烘字形。
   *
   * @param {string|null} matId 目标材质 id（null = 无材质，纯色）
   * @returns {object|null} 文本层
   */
  function applyTextMaterialId(matId) {
    const l = findTextLayer(state.textSelection);
    const b = l ? activeBox(l) : null;
    if (!b) {
      if (NS.ui && NS.ui.toast) NS.ui.toast('请先选中一个文本框', true);
      return null;
    }
    const selIds = (state.selectedBoxIds || []).filter(x => l.boxes.some(o => o.id === x));
    const targets = selIds.length > 1 ? l.boxes.filter(box => selIds.includes(box.id)) : [b];
    let last = null;
    for (const box of targets) last = NS.textLayers.setTextMaterialId(box, matId);
    syncLayerMirror(l);
    /* 索引图跟着 atlas 走：材质变了必须重合成，否则片元查的还是旧索引 */
    state.textAtlas = null;
    syncTextPass();
    sync();
    NS.ui.updateTextPanel();

    /* 提示以**实际写入结果**为准（v1 教训：materialFx 残留导致「选了没反应」却提示成功） */
    const tl = NS.textMaterials;
    const name = (!last || !tl) ? '无材质（纯色）'
      : (tl.TEXT_MATERIALS.find(m => m.id === last) || {}).name || last;
    if (NS.ui && NS.ui.toast) {
      const suffix = targets.length > 1 ? '（' + targets.length + ' 个文本框）' : '';
      NS.ui.toast('文字材质：' + name + suffix);
    }
    return l;
  }

  function setTextParam(id, key, val) {
    const l = findTextLayer(id);
    if (!l) return null;
    const b = activeBox(l);
    if (!b) return l;
    const selIds = (state.selectedBoxIds || []).filter(x => l.boxes.some(o => o.id === x));

    /* 多选批量材质：P0-8 只做材质槽，避免把单框分支复制成多套 */
    if (key === 'material' && selIds.length > 1) {
      const want = Number(val) || 0;
      let applied = 0, same = true;
      for (const box of l.boxes) {
        if (!selIds.includes(box.id)) continue;
        const got = NS.textLayers.setMaterialSlot(box, want);
        if (got !== want) same = false;
        applied++;
      }
      syncLayerMirror(l);
      state.textAtlas = null;
      /* 批量切材质同样要重传 LUT（见下方单框分支的同款说明） */
      applyRegionTextures();
      syncTextPass();
      sync();
      NS.ui.updateTextPanel();
      toastMaterialSlot(want, same, applied);
      return l;
    }

    let level = 'shape';
    if (key === 'visible') { l.visible = !!val; level = 'layer'; }
    else if (key === 'locked') { l.locked = !!val; level = 'layer'; }
    else if (key === 'name') { l.name = String(val); level = 'layer'; }
    else if (key === 'z') { l.z = Number(val) || 0; level = 'layer'; }
    else if (key === 'opacity') { l.opacity = Number(val); level = 'layer'; }
    else if (key === 'rectX') { b.rect.x = Number(val); level = 'transform'; }
    else if (key === 'rectY') { b.rect.y = Number(val); level = 'transform'; }
    else if (key === 'rectW') { b.rect.w = Number(val); b.fit = 'fixed'; level = 'shape'; }
    else if (key === 'rectH') { b.rect.h = Number(val); b.fit = 'fixed'; level = 'shape'; }
    else if (key === 'material') {
      /* 材质切换：写入后比对实际槽位，按结果给文字提示。
       * 教训：曾因 materialFx 残留把材质改回 7（平涂），表现为「选择后无反应」；
       * 所以提示必须以**实际写入结果**为准，而不是以用户选项为准。 */
      const want = Number(val) || 0;
      const got = NS.textLayers.setMaterialSlot(b, want);
      level = 'transform';
      toastMaterialSlot(got, got === want);
    }
    else if (key === 'heightOffset') { b.heightOffset = Number(val); level = 'transform'; }
    else if (key === 'rotation') { b.rotation = Number(val) || 0; level = 'transform'; }
    else if (key === 'anchor') {
      b.legacy = b.legacy || {};
      b.legacy.anchor = Object.assign({}, b.legacy.anchor || {}, val || {});
      const c = NS.textLayers.resolveAnchor(b.legacy.anchor);
      b.rect.x = c.cx - b.rect.w / 2;
      b.rect.y = c.cy - b.rect.h / 2;
      level = 'transform';
    } else if (key === 'arcRadius') {
      const r = Number(val) || 0.33;
      l.arcRadius = r;
      b.legacy = b.legacy || {};
      b.legacy.arcRadius = r;
      if (l.layoutMode === 'arc') {
        const cx = b.rect.x + b.rect.w / 2, cy = b.rect.y + b.rect.h / 2;
        const side = Math.max(0.1, Math.min(0.98, 2 * r));
        b.rect.w = side; b.rect.h = side;
        b.rect.x = cx - side / 2; b.rect.y = cy - side / 2;
      }
    } else if (['startAngle', 'endAngle', 'distribution', 'orientation', 'autoFlip', 'path', 'layoutMode'].includes(key)) {
      l[key] = val;
      b.legacy = b.legacy || {};
      b.legacy[key] = val;
      if (key === 'layoutMode') {
        b.layout.kind = val;
        b.fit = 'text';
        b.legacy = b.legacy || {};
        delete b.legacy.orientation;
        if (val === 'diagonal' && !b.layout.flowAngle) b.layout.flowAngle = 30;
        if (val === 'straight' && b.layout.kind === 'straight') b.layout.flowAngle = 0;
      }
    } else if (key === 'fill' || key === 'stroke' || key === 'shadow') {
      b[key] = Object.assign({}, b[key] || {}, val || {});
    } else if (key === 'autoShrink') {
      b.autoShrink = Object.assign({}, b.autoShrink || {}, val || {});
    } else if (key === 'layout') {
      b.layout = Object.assign({}, b.layout || {}, val || {});
      /* 布局变化后必须重新按内容包围盒适配，避免弧线/环字/斜排被旧框裁切 */
      b.fit = 'text';
      if (val && val.orientation) {
        b.legacy = b.legacy || {};
        delete b.legacy.orientation;
      }
    } else if (key === 'outline') {
      /* 轮廓（F3）：纯向外扩的底色圈；改变需重烘（写进 color 子图 A=128 层） */
      b.outline = Object.assign({ on: false, width: 6, color: '#000000' }, b.outline || {}, val || {});
    } else if (key === 'materialFx') {
      /* 平涂声明式别名：只允许 'flat' 或 undefined */
      if (val === 'flat') b.materialFx = 'flat';
      else delete b.materialFx;
      if (val === 'flat') b.material = 7;
      level = 'transform';
    } else if (key in b) {
      b[key] = val;
    } else if (key in l) {
      l[key] = val; level = 'layer';
    } else {
      return l;
    }

    NS.textLayers.clampBox(b);
    NS.textLayers.clampLayer(l);
    syncLayerMirror(l);
    if (level === 'shape') refreshBox(l, b, false);
    else if (level === 'transform') { state.textAtlas = null; }
    /* 材质/高度走 LUT：切换材质必须重传文本 LUT（uRegionLut 的默认值是 WHITE 占位纹理，
     * 不上传的话 flatLutFetch 取到的色带全是白色 —— 表现为「除平涂外材质都变白」）。 */
    if (key === 'material' || key === 'materialFx' || key === 'heightOffset') applyRegionTextures();
    syncTextPass();
    sync();
    NS.ui.updateTextPanel();
    return l;
  }

  /* 材质同步（F2）：把当前层「活动框」的材质复制到其它框；只改 material/materialFx。
   * scope='layer' → 同层其余框；scope='all' → 全部文本层的全部框（含隐藏框，打开显隐即生效）。
   * @returns 修改的框数 */
  /* 字体切换：写 font/fontId + 立即按回退栈重烘；内置字体就绪后再强制重烘一次
   * 单一实现（2026-12-07 去重）：本函数原在文件里定义了两份，函数声明提升使后一份静默覆盖
   * 前一份，改前一份等于没改。同批删除的还有 beginTextEdit / previewTextContent /
   * commitTextEdit / cancelTextEdit 的首份副本。test-code-health.cjs 锁死不再复发。 */
  function setTextFont(layerId, idOrStack) {
    const l = findTextLayer(layerId);
    if (!l) return null;
    const b = activeBox(l);
    if (!b) return null;
    const def = NS.fonts ? (NS.fonts.byId(idOrStack) || NS.fonts.byStack(idOrStack)) : null;
    const stack = def ? def.stack : (NS.fonts ? NS.fonts.stackOf(idOrStack) : idOrStack);
    if (!stack) return null;
    const boxId = b.id;
    withHistory('改字体', () => {
      b.font = stack;
      b.fontId = def ? def.id : (b.fontId || 'custom');
      if (def && def.weights && !def.weights.includes(b.weight)) b.weight = def.weights[0] || 'normal';
      NS.textLayers.clampBox(b);
      syncLayerMirror(l);
      refreshBox(l, b, true);
      syncTextPass();
      sync();
      NS.ui.updateTextPanel();
    });
    if (def && def.source === 'bundled' && NS.fonts) {
      NS.ui.setStatus('字体加载中：' + def.label + '…');
      NS.fonts.ensure(def.id).then(result => {
        const l2 = findTextLayer(layerId);
        const b2 = l2 && (l2.boxes || []).find(x => x.id === boxId);
        if (result !== 'ready' || !b2) {
          NS.ui.toast('字体不可用，已回退系统字体（内置字体需通过本地服务打开）', 'warn');
          return;
        }
        refreshBox(l2, b2, true);
        syncTextPass();
        sync();
        NS.ui.updateTextPanel();
        NS.ui.setStatus('字体已加载：' + def.label);
      });
    }
    return l;
  }

  /* 拖拽移动选中文本框（P0-4 用首框；P0-7 接 selectedBoxIds） */
  function dragTextLayer(dx, dy) {
    const l = findTextLayer(state.textSelection);
    if (!l) return false;
    const b = firstBox(l);
    if (!b) return false;
    const key = boxKey(l.id, b.id);
    if (history && !dragHistoryTx) { history.begin('移动文本框'); dragHistoryTx = { timer: null }; }

    /* 首次移动：剔除该框 + 起 GPU 预览；失败则走 CPU 重合成 */
    if (NS.renderer.setPreviewBox && previewKey !== key) {
      const bm = state.boxBaked[key];
      if (bm && NS.renderer.setPreviewBox(b, bm)) {
        previewKey = key;
        rebuildAtlas({ layerId: l.id, boxId: b.id });
      }
    }

    const d = NS.renderer.pixelSize || 1;
    b.rect.x += dx / d;
    b.rect.y += dy / d;
    NS.textLayers.clampBox(b);
    /* 可移动范围 = textExtent.TEXT_DRAG_LIMIT_UV（2026-12-07 v2 收敛到 0.62） */
    if (NS.textExtent) NS.textExtent.clampToDragBounds(b.rect, b.rotation);
    b.legacy = b.legacy || {};
    b.legacy.anchor = { mode: 'percent', x: b.rect.x + b.rect.w / 2, y: b.rect.y + b.rect.h / 2 };
    syncLayerMirror(l);

    if (previewKey === key) {
      NS.renderer.updatePreviewBox(b);
    } else {
      state.textAtlas = null;
      syncTextPass();
    }
    sync();
    NS.ui.updateTextPanel();
    dragHistoryCommitLater();
    return true;
  }

  /* 拖拽结束：合回 atlas、清预览、落历史 */
  function endTextDrag() {
    if (previewKey) {
      previewKey = null;
      NS.renderer.clearPreview();
      rebuildAtlas();
      sync();
      NS.ui.updateTextPanel();
    }
    flushDragHistory();
  }

  /* 文本层整体缩放（滚轮 / Z 键）：缩放首框字号（px@2048） */
  function zoomTextLayer(f) {
    const l = findTextLayer(state.textSelection);
    if (!l) return false;
    const b = firstBox(l);
    if (!b) return false;
    const next = Math.round(Math.max(8, Math.min(400, (b.fontSize || 64) * f)));
    if (next === b.fontSize) return true;
    return withHistory('改字号', () => { setTextParam(l.id, 'fontSize', next); return true; }, { merge: true });
  }

  /* ================= 全局撤销（快照事务） ================= */

  function captureHistorySnapshot() {
    return {
      textLayers: NS.textLayers.serialize(state.textLayers),
      /* 图案栈轻量快照：只存可变字段（transform/visible/fill/regions + 作用域字段），
       * 不存 svgText/parsed/sdf/_paintBuf。fill.auto 进历史 → 撤销一次即可复原自动配色。 */
      patterns: state.patternItems.map(p => ({
        id: p.id,
        transform: { ...p.transform },
        visible: p.visible,
        material: p.material || null,
        materialOverride: p.materialOverride ? { ...p.materialOverride } : null,
        tex: p.tex ? { ...p.tex } : null,
        fill: {
          color: p.fill.color,
          fills: { ...p.fill.fills },
          auto: p.fill.auto ? { ...p.fill.auto } : null,
        },
        regions: p.regionGraph ? p.regionGraph.regions.map(r => ({
          id: r.id, name: r.name, colorOverride: r.colorOverride, material: r.material,
          heightOffset: r.heightOffset, locked: r.locked, visible: r.visible, z: r.z,
        })) : null,
      })),
      activePatternId: state.activePatternId,
      /* 图案栈顺序（id 列表）：新增/删除图案也可撤销（spec-02 S7）。
       * 只存 id，不存 svgText（原文在 item 上，删掉的项进 removedPatterns 回收站）。 */
      patternOrder: state.patternItems.map(p => p.id),
      groupTransform: { ...state.patternGroupTransform },
      baseTransform: { ...state.baseTransform },
      /* 底板配置用于「清空底板」的撤销；不改变既有快照语义，旧快照缺该字段时跳过 */
      base: {
        enabled: state.base.enabled,
        shape: state.base.shape,
        borderWidth: state.base.borderWidth,
        borderMaterial: state.base.borderMaterial,
        fillColor: [...state.base.fillColor],
      },
      vis: {
        baseVisible: state.baseVisible,
        textVisible: state.textVisible, layerMode: state.layerMode,
        textSelection: state.textSelection,
      },
      selectedBoxIds: [...(state.selectedBoxIds || [])],
    };
  }

  function restoreHistorySnapshot(snap) {
    if (!snap) return;
    let patternStackChanged = false;
    const prevBase = JSON.stringify([
      state.base.enabled, state.base.shape, state.base.borderWidth,
      state.base.borderMaterial, state.base.fillColor,
    ]);
    state.textLayers = NS.textLayers.deserialize(snap.textLayers || []);
    if (snap.groupTransform) state.patternGroupTransform = { ...snap.groupTransform };
    state.baseTransform = { ...snap.baseTransform };
    if (snap.base) {
      state.base.enabled = !!snap.base.enabled;
      state.base.shape = snap.base.shape || 'circle';
      state.base.borderWidth = Number.isFinite(snap.base.borderWidth) ? snap.base.borderWidth : 60;
      state.base.borderMaterial = snap.base.borderMaterial || 'gold';
      state.base.fillColor = Array.isArray(snap.base.fillColor) ? [...snap.base.fillColor] : [0.5, 0.38, 0.84];
    }
    const nextBase = JSON.stringify([
      state.base.enabled, state.base.shape, state.base.borderWidth,
      state.base.borderMaterial, state.base.fillColor,
    ]);
    /* 图案栈恢复：按 id 对齐回放可变字段（undo/redo 不增删图案项） */
    if (Array.isArray(snap.patterns)) {
      for (const sp of snap.patterns) {
        const p = patternById(sp.id); if (!p) continue;
        p.transform = { ...(sp.transform || defaultTransform()) };
        p.visible = sp.visible !== false;
        /* 逐图案作用域字段（旧快照缺这些键 → undefined → 回落"跟随整体"，视觉不变） */
        if ('material' in sp) p.material = sp.material || null;
        if ('materialOverride' in sp) p.materialOverride = sp.materialOverride ? { ...sp.materialOverride } : null;
        if ('tex' in sp) p.tex = sp.tex ? { ...sp.tex } : null;
        if (sp.fill) {
          p.fill.color = sp.fill.color || p.fill.color;
          p.fill.fills = { ...(sp.fill.fills || {}) };
          p.fill.auto = sp.fill.auto ? { ...sp.fill.auto } : null;
          p.fill.history = [];
        }
        if (p.regionGraph && Array.isArray(sp.regions)) {
          const saved = new Map(sp.regions.map(r => [r.id, r]));
          for (const r of p.regionGraph.regions) { const s = saved.get(r.id); if (s) Object.assign(r, s); }
        }
      }
      /* 图案栈增删也能撤销：patternOrder 是 before/after 的 id 顺序。
       * 被撤掉的项放进 removedPatterns 回收站，重做时可原样取回（含 svgText/parsed/sdf）。 */
      if (Array.isArray(snap.patternOrder)) {
        const byId = new Map(state.patternItems.map(p => [String(p.id), p]));
        const keep = new Set(snap.patternOrder.map(String));
        for (const p of state.patternItems) if (!keep.has(String(p.id))) rememberRemovedPattern(p);
        const next = [];
        for (const id of snap.patternOrder) {
          const p = byId.get(String(id)) || removedPatterns.get(String(id));
          if (p) next.push(p);
        }
        const changed = next.length !== state.patternItems.length
          || next.some((p, i) => p !== state.patternItems[i]);
        if (changed) {
          state.patternItems = next;
          patternStackChanged = true;
        }
      }
      if (snap.activePatternId != null) state.activePatternId = snap.activePatternId;
      if (state.activePatternId && !patternById(state.activePatternId)) {
        state.activePatternId = state.patternItems.length ? state.patternItems[state.patternItems.length - 1].id : null;
      }
      applyRegionTextures();
      applyPaint();
      if (NS.ui.updateMat) NS.ui.updateMat();
      if (NS.ui.updateTexVisibility) NS.ui.updateTexVisibility();
    }

    const v = snap.vis || {};
    state.baseVisible = v.baseVisible !== false;
    state.textVisible = v.textVisible !== false;
    state.layerMode = ['pattern', 'base', 'group', 'text'].includes(v.layerMode) ? v.layerMode : 'group';
    state.textSelection = v.textSelection || null;
    if (state.textSelection && !findTextLayer(state.textSelection)) {
      state.textSelection = state.textLayers.length ? state.textLayers[state.textLayers.length - 1].id : null;
    }
    if (state.layerMode === 'text' && !state.textSelection) state.layerMode = 'group';

    const keep = new Set();
    const activeLayer = findTextLayer(state.textSelection);
    if (activeLayer) for (const b of activeLayer.boxes) keep.add(b.id);
    state.selectedBoxIds = (snap.selectedBoxIds || []).filter(id => keep.has(id));

    /* 像素缓存全部失效：按当前模型重烘（未变的框仍可复用，但先清空保证正确） */
    state.boxBaked = {};
    state.boxPrev = {};
    state.boxVersion = {};
    state.textAtlas = null;
    for (const l of state.textLayers) refreshLayerBoxes(l, true);
    if (nextBase !== prevBase) {
      if (NS.ui.updateBase) NS.ui.updateBase();
      scheduleRebuild({ skipShape: true });
    }
    if (patternStackChanged) rebuildSdf();   /* 增删图案后必须重算图形槽 */
    syncTextPass();
    sync();
    if (NS.ui.updateTextPanel) NS.ui.updateTextPanel();
    if (NS.ui.updateLayerBar) NS.ui.updateLayerBar();
    if (NS.selectionOverlay) NS.selectionOverlay.render();
    /* 撤销/重做会改回选中集合 → 浮窗必须跟着换/关 */
    syncFloatPanel();
  }

  function withHistory(label, fn, opts) {
    if (!history) return fn();
    flushDragHistory();
    history.begin(label);
    try {
      const r = fn();
      history.commit(opts);
      return r;
    } catch (err) {
      history.cancel();
      throw err;
    }
  }

  function flushDragHistory() {
    if (!dragHistoryTx) return;
    if (dragHistoryTx.timer) clearTimeout(dragHistoryTx.timer);
    if (history) history.commit({ merge: true });
    dragHistoryTx = null;
  }

  /* 拖拽事务：首次移动 begin，停止 500ms 后 commit（一次拖拽 = 一步） */
  let dragHistoryTx = null;
  let previewKey = null;
  function dragHistoryCommitLater() {
    if (!dragHistoryTx) return;
    if (dragHistoryTx.timer) clearTimeout(dragHistoryTx.timer);
    dragHistoryTx.timer = setTimeout(() => {
      if (history) history.commit({ merge: true });
      dragHistoryTx = null;
    }, 500);
  }

  /* ================= 框选择与变换手势（P0-7） ================= */

  let boxGesture = null;

  function selectBox(boxId, additive, keep) {
    const l = findTextLayer(state.textSelection);
    if (!l) return [];
    let ids = [...(state.selectedBoxIds || [])].filter(id => l.boxes.some(b => b.id === id));
    if (keep && ids.includes(boxId)) {
      /* 已选中的框再次按下：保留多选，用于整组拖拽 */
    } else if (additive) {
      ids = ids.includes(boxId) ? ids.filter(id => id !== boxId) : ids.concat(boxId);
    } else {
      ids = [boxId];
    }
    state.selectedBoxIds = ids;
    if (NS.selectionOverlay) NS.selectionOverlay.render();
    syncFloatPanel();
    return ids;
  }

  function clearBoxSelection() {
    state.selectedBoxIds = [];
    if (NS.selectionOverlay) NS.selectionOverlay.render();
    syncFloatPanel();
  }

  /* 悬浮参数窗同步（2026-12-03 二期修订）：整个「文本框属性」已搬到画布浮窗里，
   * 控件 id 不变，所以写入口仍是 ui.js 既有绑定 → handlers.onSetTextParam。
   * 这里只负责显示/隐藏/定位；字段回显由浮窗模块回调 updateTextPanel() 完成。 */
  function syncFloatPanel() {
    if (!NS.textFloatPanel) return;
    try {
      NS.textFloatPanel.bindClose();
      NS.textFloatPanel.bindDrag();
      NS.textFloatPanel.sync(state);
    } catch (e) {
      /* 浮窗失败不能影响选中本身 */
      if (NS.ui && NS.ui.appendLog) NS.ui.appendLog('参数浮窗同步失败：' + e.message);
    }
  }

  function selectBoxes(ids, additive) {
    const l = findTextLayer(state.textSelection);
    if (!l) return [];
    const valid = new Set((l.boxes || []).map(b => b.id));
    const picked = (ids || []).filter(id => valid.has(id));
    if (additive) {
      const cur = new Set(state.selectedBoxIds || []);
      for (const id of picked) cur.add(id);
      state.selectedBoxIds = [...cur];
    } else {
      state.selectedBoxIds = picked;
    }
    if (NS.selectionOverlay) NS.selectionOverlay.render();
    syncFloatPanel();
    return state.selectedBoxIds;
  }

  function nudgeSelectedBoxes(dxPx, dyPx) {
    const l = findTextLayer(state.textSelection);
    const ids = (state.selectedBoxIds || []).slice();
    if (!l || !ids.length) return;
    const d = NS.renderer.pixelSize || 1;
    return withHistory('微调文本框', () => {
      for (const b of l.boxes) {
        if (!ids.includes(b.id)) continue;
        b.rect.x += dxPx / d;
        b.rect.y += dyPx / d;
        NS.textLayers.clampBox(b);
        if (NS.textExtent) NS.textExtent.clampToDragBounds(b.rect, b.rotation);
        b.legacy = b.legacy || {};
        b.legacy.anchor = { mode: 'percent', x: b.rect.x + b.rect.w / 2, y: b.rect.y + b.rect.h / 2 };
      }
      syncLayerMirror(l);
      state.textAtlas = null;
      syncTextPass();
      sync();
      NS.ui.updateTextPanel();
    }, { merge: true });
  }

  function deleteSelectedBoxes() {
    const l = findTextLayer(state.textSelection);
    const ids = (state.selectedBoxIds || []).slice();
    if (!l || !ids.length) return;
    return withHistory('删除文本框', () => {
      for (const id of ids) removeTextBox(l.id, id);
      state.selectedBoxIds = [];
      NS.ui.updateTextPanel();
      syncFloatPanel();   /* 删除选中框 → 关闭浮窗 */
      syncFloatPanel();   /* 删除选中框 → 关闭浮窗 */
    });
  }

  /* 手势开始：历史 begin + 单框 GPU 预览（沿用 P0-5 的预览通道） */
  function beginBoxGesture(layerId, boxId) {
    /* 拖拽窗口：busy 期间 scheduler 跳过缩略图、重烘走粗档（松手后补终档） */
    if (NS.scheduler) NS.scheduler.beginBusy();
    const l = findTextLayer(layerId || state.textSelection);
    if (!l) return null;
    const b = (l.boxes || []).find(x => x.id === boxId);
    if (!b) return null;
    let ids = (state.selectedBoxIds || []).filter(id => l.boxes.some(x => x.id === id));
    if (!ids.includes(b.id)) ids = [b.id];
    const beforeBoxes = {};
    for (const id of ids) {
      const x = l.boxes.find(o => o.id === id);
      if (x) beforeBoxes[id] = JSON.parse(JSON.stringify(x));
    }
    boxGesture = {
      layerId: l.id, boxId: b.id, ids, beforeBoxes,
      before: JSON.parse(JSON.stringify(b)), changed: false,
    };
    flushDragHistory();
    if (history) history.begin('变换文本框');
    const bm = state.boxBaked[boxKey(l.id, b.id)];
    if (ids.length === 1 && bm && NS.renderer.setPreviewBox) {
      if (NS.renderer.setPreviewBox(b, bm)) {
        previewKey = boxKey(l.id, b.id);
        if (NS.renderer.setPreviewAlpha) NS.renderer.setPreviewAlpha(0.55);
        rebuildAtlas({ layerId: l.id, boxId: b.id });
      }
    } else {
      state.textAtlas = null;
      syncTextPass();
    }
    return b;
  }

  /* 手势中：只改模型 + 预览/合成，不写历史、不重烘（松手再落盘） */
  function updateBoxGesture(patch) {
    if (!boxGesture) return null;
    const l = findTextLayer(boxGesture.layerId);
    if (!l) return null;
    const b = (l.boxes || []).find(x => x.id === boxGesture.boxId);
    if (!b) return null;
    if (patch.rotateGroup) {
      const TG = NS.textGesture;
      const delta = patch.rotateGroup.delta || 0;
      const center = patch.rotateGroup.center || { cx: 0, cy: 0 };
      for (const id of boxGesture.ids) {
        const cur = l.boxes.find(o => o.id === id);
        const base = boxGesture.beforeBoxes[id];
        if (!cur || !base) continue;
        cur.rect = TG.rotateRectAround(base.rect, center, delta);
        cur.rotation = TG.normalizeDeg((base.rotation || 0) + delta);
        NS.textLayers.clampBox(cur);
        if (NS.textExtent) NS.textExtent.clampToDragBounds(cur.rect, cur.rotation);
      }
      syncLayerMirror(l);
      state.textAtlas = null;
      syncTextPass();
      sync();
      boxGesture.changed = true;
      return b;
    }
    if (patch.layout && !patch.rect) {
      if (previewKey) {
        previewKey = null;
        if (NS.renderer.clearPreview) NS.renderer.clearPreview();
      }
      b.layout = Object.assign({}, b.layout || {}, patch.layout);
      b.fit = 'text';
      NS.textLayers.clampBox(b);
      syncLayerMirror(l);
      /* 2026-12-07：原先这里用 40ms 局部节流同步 refreshBox —— 60fps 下等于「每 3 帧烘一次」，
       * 而一次烘焙 8–25ms，必然掉帧。改为登记到 NS.rebake，由 REBAKE 阶段
       * 按 33ms/100ms 合并，且一次 flush 只做一次重合成。 */
      if (NS.rebake) NS.rebake.schedule(l.id, b.id, { force: true });
      else { refreshBox(l, b, false); syncTextPass(); }
      sync();
      boxGesture.changed = true;
      return b;
    }
    if (patch.delta) {
      const dx = patch.delta.dx || 0, dy = patch.delta.dy || 0;
      const moved = [];
      for (const id of boxGesture.ids) {
        const cur = l.boxes.find(o => o.id === id);
        const base = boxGesture.beforeBoxes[id];
        if (!cur || !base) continue;
        cur.rect.x = base.rect.x + dx;
        cur.rect.y = base.rect.y + dy;
        NS.textLayers.clampBox(cur);
        moved.push(cur);
      }
      /* 组拖拽必须**统一平移**：逐框独立钳制会把组挤变形（2026-12-03） */
      if (NS.textExtent) NS.textExtent.clampGroupToDragBounds(moved);
      for (const cur of moved) {
        cur.legacy = cur.legacy || {};
        cur.legacy.anchor = { mode: 'percent', x: cur.rect.x + cur.rect.w / 2, y: cur.rect.y + cur.rect.h / 2 };
      }
    } else {
      if (patch.rect) b.rect = Object.assign({}, b.rect, patch.rect);
      if (patch.rotation != null) b.rotation = patch.rotation;
      if (patch.fit) b.fit = patch.fit;
      if (patch.fontSize != null) b.fontSize = patch.fontSize;
      if (patch.stretchX != null) b.stretchX = patch.stretchX;
      if (patch.stretchY != null) b.stretchY = patch.stretchY;
      if (patch.layout) b.layout = Object.assign({}, b.layout || {}, patch.layout);
      NS.textLayers.clampBox(b);
      if (NS.textExtent) NS.textExtent.clampToDragBounds(b.rect, b.rotation);
    }
    syncLayerMirror(l);
    if (previewKey === boxKey(l.id, b.id)) {
      NS.renderer.updatePreviewBox(b);
    } else {
      state.textAtlas = null;
      syncTextPass();
    }
    sync();
    boxGesture.changed = true;
    return b;
  }

  function endBoxGesture(cancel) {
    const g = boxGesture;
    boxGesture = null;
    /* 无论成功还是取消，都要退出 busy 窗口（否则缩略图一直冻结） */
    if (NS.scheduler) NS.scheduler.endBusy();
    if (!g) return;
    if (previewKey) {
      previewKey = null;
      NS.renderer.clearPreview();
    }
    if (cancel) {
      if (history) { history.cancel(); return; }
      const l = findTextLayer(g.layerId);
      if (l) {
        const i = (l.boxes || []).findIndex(x => x.id === g.boxId);
        if (i >= 0) l.boxes[i] = g.before;
        syncLayerMirror(l);
        refreshBox(l, l.boxes[i], true);
        rebuildAtlas();
        sync();
        NS.ui.updateTextPanel();
      }
      return;
    }
    if (history) history.commit();
    const l = findTextLayer(g.layerId);
    if (l) {
      const b = (l.boxes || []).find(x => x.id === g.boxId);
      if (b) refreshBox(l, b, false);   // 尺寸/字号变化需要重烘；纯移动命中缓存
    }
    rebuildAtlas();
    /* 松手后立刻补终档：拖拽期用的是粗档（512），这里清掉节流窗口把最终清晰度补上 */
    if (NS.rebake) NS.rebake.forceNow();
    sync();
    NS.ui.updateTextPanel();
    if (NS.selectionOverlay) NS.selectionOverlay.render();
  }

  /* 画布空白处 pointerdown（覆盖层未命中时由 renderer 转来） */
  function onOverlayPointerDown(e) {
    if (state.layerMode !== 'text') return false;
    if (e.button !== 0) return false;
    if (NS.selectionOverlay && NS.selectionOverlay.startMarquee) {
      NS.selectionOverlay.startMarquee(e);
      return true;
    }
    if ((state.selectedBoxIds || []).length) clearBoxSelection();
    return true;   // 文本层内空白不启动整层拖拽
  }

  /* 徽章 UV → 指定图层内容 UV（与片元 layerUv 同式：平移 → 缩放 → 反向旋转） */
  function badgeToLayerUv(uv, t) {
    const rad = (t.rotation || 0) * Math.PI / 180;
    const c = Math.cos(rad), s = Math.sin(rad);
    const sc = Math.max(t.scale, 0.02);
    const px = (uv[0] - 0.5 - t.x / 2048) / sc;
    const py = (uv[1] - 0.5 - t.y / 2048) / sc;
    return [px * c + py * s + 0.5, -px * s + py * c + 0.5];
  }

  /* 图层联合包围盒（徽章 UV）：相机适配视图用。
   * 唯一实现是 layerExtentFrom(sel)，sel 可选择参与取景的图层集合 ——
   * 缩略图（js/layer-frame.js frameRect）与相机走同一套几何，禁止各算一遍。
   * S1-4：把可见文本的内容包围盒并入取景（state.textFitExtent 可关），
   * 否则放大徽章后文字被推出视口，看起来像「被裁切」。 */
  const EXTENT_ALL = { patterns: true, base: true, text: true };
  function layerExtent() {
    return layerExtentFrom(EXTENT_ALL);
  }

  /* 图案项是否「在画布上可操作」：可见 + 已生成 SDF（与 renderer.syncPatterns → applyVisibility 同义） */
  function patternShown(i) {
    const p = state.patternItems[i];
    return !!(p && p.visible !== false && p.sdf);
  }

  /* 可组合的图层联合包围盒：{ patterns, base, text } 三个开关选定参与项。
   * 无任何可算内容时回落 [0, 0, 1, 1]（与 renderer.fit 的兜底同义）。 */
  function layerExtentFrom(sel) {
    const s = sel || {};
    let e = s.patterns ? patternStackExtent() : null;
    if (s.base && state.base.enabled && state.baseSdf) {
      const r = Math.max(0.05, state.baseSdf.badgeRadiusPx / state.baseSdf.res);
      const b = NS.renderer.extentOf(state.baseTransform, r);
      e = e ? [
        Math.min(e[0], b[0]), Math.min(e[1], b[1]),
        Math.max(e[2], b[2]), Math.max(e[3], b[3]),
      ] : b;
    }
    if (s.text) {
      const te = textExtentRect();
      if (te) {
        e = e ? [
          Math.min(e[0], te.x0), Math.min(e[1], te.y0),
          Math.max(e[2], te.x1), Math.max(e[3], te.y1),
        ] : [te.x0, te.y0, te.x1, te.y1];
      }
    }
    return clampExtentSpan(e || [0, 0, 1, 1]);
  }

  /* 取景跨度上限（2026-12-07 v2）：单边不得超过 EXTENT_MAX_SPAN_UV。
   *
   * 为什么需要：文本包围盒会被并入取景（S1-4），而文本一旦跑到画布外很远，
   * 取景盒被撑大 → fitDisplay 的 display = min(w·inset/bw, …) 随之变小 →
   * 徽章主体缩成中间一点。导出的表现就是「大片白板、只有四角有内容」。
   *
   * 做法：超限时以包围盒中心为锚、按比例收缩到上限（保持构图中点不变）。
   * 单点实现：预览（renderer.fit）与导出（viewModelFor → forExport）都走本函数，
   * 避免两边取景口径不一致导致的「导出与画布对不上」。
   *
   * 取值依据：取景上限 S 与主体 display 成反比（display ∝ 1/S）。
   * 要求「加了远处文字后 subject display 不低于无文字时的 60%」→ S ≤ 1/0.6 ≈ 1.67。
   * 取 1.2 留出余量（display ≈ 基准的 83%），同时仍允许文字略出画布。 */
  const EXTENT_MAX_SPAN_UV = 1.2;
  function clampExtentSpan(e) {
    if (!Array.isArray(e) || e.length !== 4) return [0, 0, 1, 1];
    const x0 = Number(e[0]), y0 = Number(e[1]), x1 = Number(e[2]), y1 = Number(e[3]);
    if (![x0, y0, x1, y1].every(isFinite) || !(x1 > x0) || !(y1 > y0)) return [0, 0, 1, 1];
    const w = x1 - x0, h = y1 - y0;
    const k = Math.min(1, EXTENT_MAX_SPAN_UV / Math.max(w, h));
    if (!(k < 1)) return [x0, y0, x1, y1];
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const hw = w * k / 2, hh = h * k / 2;
    return [cx - hw, cy - hh, cx + hw, cy + hh];
  }

  /* 可见文本的内容包围盒（画布 UV）；关闭取景或没有文本时返回 null */
  function textExtentRect() {
    if (state.textFitExtent === false) return null;
    if (!NS.textExtent) return null;
    if (!state.textLayers || !state.textLayers.length) return null;
    return NS.textExtent.contentExtent(state.textLayers);
  }

  /* 文字是否落在当前视口之外（驱动「定位到文字」提示） */
  function textNeedsLocate() {
    const te = textExtentRect();
    if (!te || !NS.renderer || !NS.renderer.getViewUniforms) return false;
    const vu = NS.renderer.getViewUniforms();
    if (!vu) return false;
    const vr = NS.textExtent.viewRect(vu.scale, vu.offset);
    return !NS.textExtent.overlaps(te, vr, 0.02);
  }

  /* 图层缩略图取景用的渲染态快照：描述「此刻画布上真的画了哪些层」。
   * 与 sync() 下发给渲染器的可见性保持一致（baseDebug 调试视图、文本顶层开关都算进来）。 */
  function renderStateSnapshot() {
    const dbg = state.baseDebug || 0;
    let patternVisible = state.patternItems.length > 0;
    let baseVisible = !!(state.baseVisible && state.base.enabled);
    if (dbg === 3) baseVisible = false;
    else if (dbg === 1 || dbg === 2) patternVisible = false;
    return {
      patternSlots: state.patternItems.map((p, i) => ({
        sdf: p && p.sdf ? p.sdf : null,
        visible: patternShown(i),
      })),
      baseSdf: state.baseSdf
        ? { res: state.baseSdf.res, badgeRadiusPx: state.baseSdf.badgeRadiusPx }
        : null,
      baseEnabled: !!state.base.enabled,
      baseVisible,
      patternVisible,
      textVisible: state.textVisible !== false,
    };
  }

  /* 导出取景：图案 ∪ 底板 ∪ 文本（导出与预览同一取景口径） */
  function exportExtent(baseOut) {
    let ext = patternStackExtent();
    if (baseOut) {
      const r = Math.max(0.05, baseOut.badgeRadiusPx / baseOut.res);
      const e2 = NS.renderer.extentOf(state.baseTransform, r);
      ext = [
        Math.min(ext[0], e2[0]), Math.min(ext[1], e2[1]),
        Math.max(ext[2], e2[2]), Math.max(ext[3], e2[3]),
      ];
    }
    const te = (NS.textExtent && state.textLayers && state.textLayers.some(l => l && l.visible !== false))
      ? NS.textExtent.contentExtent(state.textLayers)
      : null;
    if (te) {
      ext = [
        Math.min(ext[0], te.x0), Math.min(ext[1], te.y0),
        Math.max(ext[2], te.x1), Math.max(ext[3], te.y1),
      ];
    }
    /* 与预览同一份钳制（2026-12-07 v2）：否则文本跑到远处时导出的主体被缩成一点（白板） */
    return clampExtentSpan(ext);
  }

  /* ================= 导出配方（所见即所得的唯一装配点） ================= */

  /**
   * 相机取景模型（预览与导出同一来源）。
   *
   * **铁律**：导出的相机不得复用「预览画布此刻的 viewScale/viewOffset」。
   * 那组数值是按画布容器（例如 926×847 非正方形）算出来的；导出视口是 res×res 正方形，
   * 直接套用会把「按容器高度适配」的缩放带进正方形，导致上下被裁、主体偏大。
   * 导出必须在**正方形视口**上用同一套公式重算，再叠加用户的缩放/平移意图（仅 canvas 档）。
   *
   * @param {object} [o]
   * @param {number} [o.res]      导出分辨率（缺省 = 画布口径）
   * @param {number} [o.sdfRes]   本次渲染的 SDF 边长（导出时按档位传入）
   * @param {'canvas'|'crop'} [o.range]
   * @param {number[]} [o.extent] 内容包围盒（缺省用 layerExtent()）
   * @returns {object} { viewScale, viewOffset, aaPx, display, posX, posY }
   */
  function viewModelFor(o) {
    const opt = o || {};
    const res = opt.res;
    const range = opt.range === 'canvas' ? 'canvas' : 'crop';
    const rect = opt.extent || layerExtent();
    if (res) {
      /* 导出：正方形视口 + 与预览同一套 fitDisplay/uniformFromGeometry（NS.viewModel.forExport） */
      const v = NS.viewModel.forExport(rect, res, opt.sdfRes || res);
      if (range !== 'canvas') return v;
      /* canvas 档：在正方形视口上叠加用户的相机缩放（画布上是「以画布中心为锚」的缩放） */
      const zoom = Math.max(0.15, Math.min(24, Number(NS.renderer && NS.renderer.zoom) || 1));
      if (Math.abs(zoom - 1) < 1e-6) return v;
      const scale = [v.viewScale[0] * zoom, v.viewScale[1] * zoom];
      /* 画布中心保持不动：徽章 UV 中心映射到的屏幕位置不变 → offset' = 0.5 − 0.5·scale' */
      return Object.assign({}, v, {
        viewScale: scale,
        viewOffset: [0.5 - 0.5 * scale[0], 0.5 - 0.5 * scale[1]],
      });
    }
    /* 画布口径：直接取渲染器此刻的相机数值（含用户 zoom / 平移），再补 AA */
    const v = NS.renderer && NS.renderer.getViewUniforms ? NS.renderer.getViewUniforms() : null;
    if (!v) return NS.viewModel.compute({ viewport: { w: 1, h: 1 }, rect, sdfRes: 1024 });
    const sdfRes = (NS.renderer.sdfInfo && NS.renderer.sdfInfo.res) || 1024;
    return {
      viewScale: v.scale,
      viewOffset: v.offset,
      aaPx: NS.renderer.aaPx,
      display: v.scale[0] * (NS.renderer.wrapEl ? NS.renderer.wrapEl.clientWidth : 1),
      posX: 0, posY: 0,
      sdfRes,
    };
  }

  /**
   * 抓取「导出配方」：在点击导出的瞬间把预览正在用的相机、光向、时间、
   * 文本 Pass 参数、图层显隐与调试视图一次性快照，交给 exporter 直接消费。
   *
   * 为什么必须这样做：exporter 是一条独立的离屏管线，任何「它自己从 state 推导」的量
   * （光向、AA、时间、文本渐变、调试视图）都会与实时 tick 已经下发给画布的值产生漂移。
   *
   * @param {{res:number, sdfRes:number, range?:string, extent?:number[], baseOut?:object}} o
   */
  function exportJob(o) {
    const opt = o || {};
    const range = opt.range === 'canvas' ? 'canvas' : 'crop';
    /* 取景包围盒：优先用 exporter 在拿到真实底板后回算的 ext；否则用预览的联合包围盒 */
    const extentOfBase = (baseOut) => exportExtent(baseOut || null);
    const job = {
      range,
      res: opt.res,
      refresh(next) {
        const o2 = next || {};
        if (o2.res) job.res = o2.res;
        const res = job.res;
        /* sdfRes 决定 AA 与纹理采样密度；缺省按 §4.3 档位（>2048 的 SDF 以 2048 生成） */
        const sdfRes = o2.sdfRes || (res > 2048 ? 2048 : res);
        const ext = (o2.extent) || extentOfBase(o2.baseOut);
        /* canvas 档复刻当前相机的缩放意图（在正方形视口上重算），crop 档用适配视图 */
        const v = viewModelFor({ extent: ext, res, sdfRes, range });
        job.view = Object.assign({}, v, {
          aaPx: NS.viewModel.aaFromDensity(sdfRes, res),
          sdfRes,
        });
        job.extent = ext;
        job.sdfRes = sdfRes;
        /* 光向：与 renderer.tick 同一 provider（含光照动画的临时光向） */
        const lit = lightProviderCtx();
        const dir = lit.lightDir;
        job.frame = {
          lightDir: dir,
          fillDir: lit.fillDir,
          time: exportTimeNeeds() ? exportClock() : 0,
          aaPx: job.view.aaPx,
        };
        job.textPass = textPassUniforms(dir);
        return job;
      },
      worldTransform: patternWorldTransform,
      resolveItem: it => ({
        mat: effectiveMaterial(it),
        tex: effectiveTex(it),
        matPriority: effectiveMatPriority(it),
      }),
      colorizeMatOf,
      flags: exportFlags(),
      textAtlasRes: state.textAtlasRes || TEXT_ATLAS_FALLBACK,
      /* 文本图集合成参数：导出必须与预览同口径（2026-12-07）。
       * 历史缺陷：exporter 调 compositeAtlas 时只传了 3 个实参，opts 缺省导致
       * 颜色子图/材质索引图的分配口径与预览不一致 —— 表现为「预览有轮廓色、导出没有」。
       * 这里在点击导出的同一时刻把口径固化进 job，exporter 只消费、不再自推。 */
      textAtlasOpts: {
        buffers: null,      /* 导出用独立缓冲：预览的 atlasBuf 会被预览侧继续改写 */
        exclude: null,
        ghost: false,
        editScope: null,
      },
      textAtlasUvMap: atlasDomainUniforms(ATLAS_DOMAIN_UNIT),
      previewBaked: state.boxBaked || null,
    };
    job.refresh({ res: opt.res, sdfRes: opt.sdfRes, extent: opt.extent, baseOut: opt.baseOut });
    return job;
  }

  /* 材质是否依赖 uTime（全息幻彩 / 光照动画）——与 renderer.setTimeNeedsProvider 同一判据 */
  function exportTimeNeeds() {
    if (animClock > 0) return true;
    if (state.mat && state.mat.hueShiftSpeed > 0) return true;
    return state.patternItems.some(p => {
      const m = effectiveMaterial(p);
      return !!(m && m.hologram && m.hueShiftSpeed > 0);
    });
  }

  /* 导出取「导出瞬间」的预览时钟（与 tick 同源），保证全息色相与画面一致 */
  function exportClock() {
    if (animClock > 0) return animClock;
    if (NS.renderer.currentTime) return NS.renderer.currentTime();
    return performance.now() / 1000;
  }

  /* 图层显隐 + 调试视图，口径与 sync()/renderStateSnapshot() 完全一致 */
  function exportFlags() {
    const dbg = state.baseDebug || 0;
    return {
      unlit: state.unlit ? 1 : 0,
      debug: state.debug ? 1 : 0,
      baseDebug: dbg,
      textVisible: state.textVisible !== false,
      baseVisible: state.baseVisible !== false,
      patternVisible: dbg !== 1 && dbg !== 2,
      baseShown: !!(state.baseVisible !== false && state.base.enabled) && dbg !== 3,
    };
  }

  /* 当前模式下的可操作变换对象（拖拽 / 滚轮作用的真实对象，二维可写）：
   *  整体层：图案组 + 底板（联合变换）
   *  底板层：底板
   *  图案层：选中「图案层」→ 图案组；选中「图案·N」→ 该图案的 item.transform */
  function layerTargets() {
    if (state.layerMode === 'group') return [state.patternGroupTransform, state.baseTransform];
    if (state.layerMode === 'base') return [state.baseTransform];
    if (state.layerMode === 'text') return [];
    if (state.patternEditTarget === 'group') return [state.patternGroupTransform];
    const ap = activePattern();
    return ap ? [ap.transform] : [];
  }

  /* 图案栈联合包围盒（徽章 UV）：各项自身 extent 按各自世界变换取并集。
   * 注意「可见」口径：只算 visible !== false 且已生成 SDF 的项 —— 与渲染器实际画出来的项一致，
   * 否则尚未建好 SDF 的图案会把相机推开，导致「画布空一块但取景变大」。
   * 半径口径：用该项 SDF 的真实内容半径 badgeRadiusPx/res（与 layer-frame.sdfRadius、
   * 虚线框、缩放同一口径），而不是固定 0.5 —— 固定 0.5 会把取景放宽 1/0.435 ≈ 2.3 倍，
   * 导出图主体随之变小（这正是「导出与画布不一致」的一个来源）。 */
  function patternStackExtent() {
    let e = null;
    for (let i = 0; i < state.patternItems.length; i++) {
      if (!patternShown(i)) continue;
      const it = state.patternItems[i];
      const r = (NS.layerFrame && NS.layerFrame.sdfRadius)
        ? NS.layerFrame.sdfRadius(it.sdf) : 0.5;
      const x = NS.renderer.extentOf(patternWorldTransform(it), r);
      if (!x) continue;
      e = e ? [Math.min(e[0], x[0]), Math.min(e[1], x[1]), Math.max(e[2], x[2]), Math.max(e[3], x[3])] : x;
    }
    return e || [0, 0, 1, 1];
  }

  /* 整体缩放的真组锚点：图案 + 底板联合包围盒中心（徽章 UV） */
  function groupAnchor() {
    const e = layerExtent();
    return { x: (e[0] + e[2]) / 2, y: (e[1] + e[3]) / 2 };
  }

  /* 滚轮缩放当前图层：
   *  图案 / 底板：以鼠标所在徽章 UV 为锚点，只改该层 scale；
   *  整体：以「联合包围盒中心」为真组锚点缩放两层（各自先出现偏移时不会漂移）；
   *  文本：缩放选中文本层的字号。零 SDF 重算。 */
  function zoomLayersAt(f, clientX, clientY) {
    if (state.layerMode === 'text' && zoomTextLayer(f)) return;
    const uv = NS.renderer.screenToSdfUv(clientX, clientY);
    if (!uv) return;
    /* 可移动半幅与文本层同源（2026-12-03，G4） */
    const LIM2 = (NS.textExtent && NS.textExtent.DRAG_LIMIT_PX2048) || 2048;
    if (state.layerMode === 'group') {
      const a = groupAnchor();
      const ax = (a.x - 0.5) * 2048, ay = (a.y - 0.5) * 2048;
      for (const t of [state.patternGroupTransform, state.baseTransform]) {
        const s1 = Math.min(4, Math.max(0.2, t.scale * f));
        const k = s1 / t.scale;
        /* 锚点保持不动：off' = a − k·(a − off) */
        t.x = Math.max(-LIM2, Math.min(LIM2, ax - k * (ax - t.x)));
        t.y = Math.max(-LIM2, Math.min(LIM2, ay - k * (ay - t.y)));
        t.scale = s1;
      }
    } else {
      const ax = (uv[0] - 0.5) * 2048, ay = (uv[1] - 0.5) * 2048;
      for (const t of layerTargets()) {
        const s1 = Math.min(4, Math.max(0.2, t.scale * f));
        if (s1 === t.scale) continue;
        const k = s1 / t.scale;
        t.x = Math.max(-LIM2, Math.min(LIM2, ax - k * (ax - t.x)));
        t.y = Math.max(-LIM2, Math.min(LIM2, ay - k * (ay - t.y)));
        t.scale = s1;
      }
    }
    sync();
    NS.ui.updateTransforms();
  }

  /* 以画布中心为锚点缩放当前层（供快捷键 Z / Shift+Z 使用，等价于滚轮缩放的离散步进） */
  function zoomCurrent(step) {
    const c = NS.renderer ? NS.renderer.viewCenter() : null;
    if (!c) return; // 无画布信息则不缩放
    zoomLayersAt(step, c.clientX, c.clientY);
  }

  /* 拖拽移动当前图层（dx/dy 为 CSS 像素 → 徽章 UV）。
   * 文本模式：移动选中文本层；否则移动图案/底板图层。 */
  function dragLayers(dx, dy) {
    if (state.layerMode === 'text' && dragTextLayer(dx, dy)) return;
    const d = NS.renderer.pixelSize || 1;
    const dux = dx / d;
    const duy = dy / d;
    /* 图案/底板可移动半幅：与文本层共用同一常量（2026-12-03，G4 边界统一） */
    const LIM = (NS.textExtent && NS.textExtent.DRAG_LIMIT_PX2048) || 2048;
    for (const t of layerTargets()) {
      t.x = Math.max(-LIM, Math.min(LIM, t.x + dux * LIM));
      t.y = Math.max(-LIM, Math.min(LIM, t.y + duy * LIM));
    }
    sync();
    NS.ui.updateTransforms();
  }

  /* 快捷键：V 选择 / K 填色 / 1·2·3 图层模式 / Esc 取消 / L 线稿预览 */
  function initShortcuts() {
    window.addEventListener('keydown', e => {
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const k = String(e.key || '').toLowerCase();
        if (k === 'z') { e.preventDefault(); e.shiftKey ? handlers.onRedo() : handlers.onUndo(); return; }
        if (k === 'y') { e.preventDefault(); handlers.onRedo(); return; }
        /* 复制选中文本层：仅在文本模式且已选层时拦截，其余交给浏览器复制 */
        if (k === 'c' && handlers.onCopySelectedLayer && handlers.onCopySelectedLayer()) {
          e.preventDefault();
          return;
        }
        if ((k === ']' || k === '[') && state.textSelection) {
          e.preventDefault();
          handlers.onMoveTextLayer(state.textSelection, k === ']' ? 1 : -1);
          return;
        }
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const k = String(e.key || '').toLowerCase();
      if (k === 'v') {
        for (const p of state.patternItems) p.fill.tool = 'off';
        NS.renderer.setFillMode(false);
        NS.ui.updateFill();
      } else if (k === 'k') {
        handlers.onFillTool('fill');
      } else if (k === 'i') {
        /* 吸管工具（与 K=填色、V=退出 相邻） */
        handlers.onFillTool('eyedropper');
      } else if (k === '1') {
        applyParam('layerMode', 'pattern');
      } else if (k === '2') {
        applyParam('layerMode', 'base');
      } else if (k === '3') {
        applyParam('layerMode', 'group');
      } else if (k === '4') {
        applyParam('layerMode', 'text');
      } else if (k === 'z' && !e.shiftKey) {
        zoomCurrent(1.15);          // 放大当前层
      } else if (k === 'z' && e.shiftKey) {
        zoomCurrent(1 / 1.15);      // 缩小当前层
      } else if (k === 'escape') {
        for (const p of state.patternItems) p.fill.tool = 'off';
        NS.renderer.setFillMode(false);
        NS.ui.updateFill();
      } else if (k === 'l') {
        applyParam('unlit', !state.unlit);
      }
    });
  }

  /* ================= 区域填色 ================= */

  /* 图案签名（FNV-1a）：快照恢复填色时校验是否为同一份图案 */
  function svgSig(text) {
    let h = 0x811c9dc5;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16);
  }

  /* SDF（徽章）UV → 图案层采样坐标，供取点命中 */
  function sdfToShapeUv(uv) {
    const ap = activePattern();
    return ap ? badgeToLayerUv(uv, patternWorldTransform(ap)) : uv;
  }

  /* 区域 id → 填色贴图重绘并上传（零 SDF 重算）。
   * 显式传 item：填色目标由 editFillTarget() 决定，不再依赖 activePattern()。 */
  function applyPaint(item) {
    const it = item || editFillTarget() || activePattern();
    if (!it) return;
    const idx = state.patternItems.indexOf(it);
    if (idx < 0) return;
    uploadPatternTextures(it, idx);
    sync();
    NS.ui.updateFill();
  }

  /* 区域编辑：id 贴图 + 颜色覆盖贴图 + LUT 上传（零 SDF 重算）。
   * 每个图案槽各持自己的 LUT（槽 7 = 该图案 effective 材质，槽 8 = 自动配色跟随材质），
   * 文本 Pass 共享一份（state.mat，与改动前一致）。 */
  function applyRegionTextures() {
    for (let i = 0; i < state.patternItems.length; i++) {
      uploadPatternTextures(state.patternItems[i], i);
    }
    const ap = activePattern();
    /* 文本 LUT（rg=null 时 regionLutPixels 仍写入 6 条预设行 + 1 条 INHERIT，避免文本材质全变白） */
    NS.renderer.setTextRegionLut(
      NS.regionize.regionLutPixels(ap ? ap.regionGraph : null, state.mat)
    );
  }

  /* 区域编辑派发器：统一写字段 + 记撤销 + 触发热点重烘焙（P1 区域级编辑）。
   * material 槽约定 0=inherit、1..6=PRESETS；colorOverride 接受 '#rrggbb' 或 null。
   * 锁定区域禁止编辑（先解锁，锁定开关本身也记撤销）；colorOverride/material/visible 需要重烘焙贴图，
   * heightOffset 存 uRegionLut 纹理 R 行（随 regionLutPixels 重上传），name/locked/z 不触渲染。 */
  function applyRegionOp(regionId, field, value) {
    const ap = activePattern(); const rg = ap ? ap.regionGraph : null; if (!rg) return;
    const r = rg.regions[regionId - 1]; if (!r) return;
    if (field !== 'locked' && r.locked) { NS.ui.toast('该区域已锁定，先解锁再编辑', 'warn'); return; }
    const prev = r[field];
    if (prev === value) return;
    withHistory('区域：' + field, () => {
      r[field] = value;
      if (field === 'colorOverride' || field === 'material' || field === 'visible') applyRegionTextures();
      sync();
    }, { merge: true });
  }

  /* 画布取点 → 区域 id（与 onFillPick 同构：screenToSdfUv → sdfToShapeUv → uvTransform → regionAt） */
  function pickRegion(clientX, clientY) {
    const ap = activePattern(); if (!ap || !ap.sdf) return 0;
    const uv = NS.renderer.screenToSdfUv(clientX, clientY); if (!uv) return 0;
    const suv = badgeToLayerUv(uv, patternWorldTransform(ap));
    const rg = ap.regionGraph; if (!rg) return 0;
    const tr = NS.regionFill.uvTransform(ap.sdf, rg);
    return NS.regionize.regionAt(rg,
      suv[0] * tr.scale[0] + tr.offset[0],
      suv[1] * tr.scale[1] + tr.offset[1]);
  }

  /* 选中区域：additive（Shift）切换加减；非 additive 单击覆盖选择（点空白清空） */
  function selectRegion(id, additive) {
    const ap = activePattern(); if (!ap) return;
    if (additive) {
      if (ap.selection.ids.has(id)) ap.selection.ids.delete(id);
      else if (id) ap.selection.ids.add(id);
    } else {
      ap.selection.ids = new Set(id ? [id] : []);
    }
    sync();
    if (NS.ui.updateRegionInspector) NS.ui.updateRegionInspector();
  }

  /* ================= 参数路由 ================= */

  const TEX_KEYMAP = { texDensity: 'density', texDepth: 'depth', texBlur: 'blur', texAngle: 'angle', texFalloff: 'falloff' };
  const LIGHT_KEYMAP = { lightIntensity: 'intensity', ambientLight: 'ambient', fillIntensity: 'fill' };
  /* 底座几何参数：变更需重算底座 SDF。形状 / 边框宽度不改变取景盒
   * （底座足迹 = 半径 R 的圆盘，形状无关；边框环完全在 R 内）→ 图案 SDF 复用
   * （skipShape 快路径）。底板大小是图层 UV 变换（纹理域裁切与渲染倍率无关），
   * 同样复用图案 SDF；仅底座开关（取景盒是否需为圆盘留空间）触发全量重建。 */
  const BASE_GEOM_KEYMAP = { baseShape: 'shape', baseBorderWidth: 'borderWidth' };

  function applyParam(key, value) {
    switch (key) {
      /* ---- 材质：按「编辑目标」作用域分流（图案态写 item.*，整体态写 state.mat） ---- */
      case 'mat': {
        const t = editTargetMaterial();
        if (t.scope === 'item') {
          /* 图案独立材质：item.material 为 key 时走预设，null 时回到跟随整体 */
          if (value) {
            t.item.material = NS.materials.PRESETS[value] ? value : null;
            t.item.materialOverride = null;
          } else {
            t.item.material = null;
            t.item.materialOverride = null;
          }
          applyRegionTextures();
          sync();
          NS.ui.updateMat();
          break;
        }
        state.mat = NS.materials.sanitize({ ...NS.materials.PRESETS[value], key: value });
        NS.ui.updateMat();
        /* 文本材质槽 0 = 跟随图案层（LUT s=7 INHERIT）：切换全局材质后必须重传 LUT，
         * 否则文本停留在旧材质（S2-5 契约） */
        if (state.textLayers && state.textLayers.length) applyRegionTextures();
        break;
      }
      case 'matPriority':
        /* 纯渲染开关：只影响片元的 albedo 覆盖权重，不重建 SDF、不重烘焙贴图 */
        state.matPriority = !!value;
        break;
      case 'matSpecular':
      case 'matMetallic':
      case 'matRoughness':
      case 'matShininess': {
        const field = key.replace(/^mat/, '').toLowerCase();
        const t = editTargetMaterial();
        if (t.scope === 'item') {
          /* 细调覆盖：首次写入把"跟随"显式化为当前整体 key，避免"只覆盖细调却仍显示跟随"的歧义 */
          const it = t.item;
          if (!it.material) it.material = (state.mat && state.mat.key) || 'gold';
          const ov = Object.assign({}, it.materialOverride || {});
          ov[field] = value;
          it.materialOverride = ov;
          applyRegionTextures();
          sync();
        } else {
          state.mat[field] = value;
        }
        NS.ui.updateMat();
        break;
      }
      /* ---- 纹路：同口径分流 ---- */
      case 'texType':
      case 'texScope':
      case 'texDensity':
      case 'texDepth':
      case 'texBlur':
      case 'texAngle':
      case 'texFalloff': {
        const tf = key === 'texType' ? 'type'
          : key === 'texScope' ? 'scope' : TEX_KEYMAP[key] || key.replace(/^tex/, '').toLowerCase();
        const t = editTargetTex();
        if (t.scope === 'item') {
          /* 首次写入即快照全量（七字段），避免"整体后续变化导致半跟随" */
          t.item.tex = Object.assign({}, effectiveTex(t.item), { [tf]: value });
          sync();
        } else {
          state.tex[tf] = value;
        }
        NS.ui.updateTexVisibility();
        break;
      }
      case 'lightPointer':
        break; // 圆盘已写入 state.light.px/py，仅需重同步 uniform
      case 'lightColor':
        state.light.color = value;
        break;
      /* 文本阴影（全局一套）：纯 uniform，不重烘文本 */
      case 'textShadowOn':
        state.textShadow.on = !!value;
        break;
      case 'textShadowLen':
        /* 最大偏移距离 px@2048（0..120）；旧 key len 只保留读取兼容 */
        state.textShadow.maxDist = Math.max(0, Math.min(120, Number(value) || 0));
        break;
      case 'textShadowOffset':
        if (Array.isArray(value)) {
          state.textShadow.offsetX = Math.max(-1, Math.min(1, Number(value[0]) || 0));
          state.textShadow.offsetY = Math.max(-1, Math.min(1, Number(value[1]) || 0));
        }
        break;
      case 'textShadowAlpha':
        state.textShadow.alpha = Math.max(0, Math.min(0.8, Number(value) || 0));
        break;
      case 'textShadowColor':
        state.textShadow.color = Array.isArray(value) ? [...value] : [0.45, 0.45, 0.45];
        break;
      /* ---- 底座图层：形状/边框宽度是几何参数（重建底座 SDF），其余是图层变换 ---- */
      case 'baseEnabled':
        state.base.enabled = !!value;
        NS.ui.updateBase();
        /* 取景盒依赖底座是否启用（底座圆盘并入取景）→ 必须全量重建图案 SDF，
         * skipShape 会复用旧取景；开关后重新适配视图 */
        fitOnNextBuild = true;
        scheduleRebuild();
        break;
      case 'baseShape':
        state.base.shape = value;
        NS.ui.updateBase();
        if (state.base.enabled) scheduleRebuild({ skipShape: true });
        break;
      case 'baseBorderWidth':
        state.base[BASE_GEOM_KEYMAP[key]] = value;
        NS.ui.updateBase();
        if (state.base.enabled) scheduleRebuild({ skipShape: true });
        break;
      case 'baseBorderMaterial':
        state.base.borderMaterial = value;
        NS.ui.updateBase();
        break;
      case 'baseFillColor':
        state.base.fillColor = value;
        NS.ui.updateBaseFill();
        break;
      /* ---- 图层变换（纯 uniform，零 SDF 重算） ---- */
      case 'baseOffsetX':
        state.baseTransform.x = value;
        break;
      case 'baseOffsetY':
        state.baseTransform.y = value;
        break;
      case 'baseScale':
        state.baseTransform.scale = value;
        break;
      case 'baseRotation':
        state.baseTransform.rotation = value;
        break;
      /* 位移/缩放/旋转：整体模式写 patternGroupTransform，单项模式写 activePattern().transform */
      case 'patternOffsetX':
        (state.patternEditTarget === 'item' && activePattern() ? activePattern().transform : state.patternGroupTransform).x = value;
        break;
      case 'patternOffsetY':
        (state.patternEditTarget === 'item' && activePattern() ? activePattern().transform : state.patternGroupTransform).y = value;
        break;
      case 'patternScale':
        (state.patternEditTarget === 'item' && activePattern() ? activePattern().transform : state.patternGroupTransform).scale = value;
        break;
      case 'patternRotation':
        (state.patternEditTarget === 'item' && activePattern() ? activePattern().transform : state.patternGroupTransform).rotation = value;
        break;
      case 'layerMode':
        setLayerMode(value);
        break;
      case 'patternVisible':
        if (activePattern()) activePattern().visible = !!value;
        NS.ui.updateLayerBar();
        break;
      case 'textVisible':
        /* 文本图层总显隐（纯 uniform，不重建、不重烘） */
        state.textVisible = !!value;
        sync();
        NS.ui.updateLayerBar();
        break;
      case 'textMatOn':
        /* 文本材质总开关（S2-5）：纯 uniform，不重烘、不改模型 */
        state.textMatOn = !!value;
        break;
      /* ---- 光照动画（F5）：纯预览/导出，不进历史、不写快照 ---- */
      case 'lightAnim':
        applyLightAnim(value);
        break;
      case 'baseVisible':
        state.baseVisible = !!value;
        NS.ui.updateLayerBar();
        break;
      case 'unlit':
        state.unlit = !!value;
        NS.ui.updateLayerBar();
        break;
      case 'baseDebug':
        state.baseDebug = value; /* 纯 uniform：图层调试视图即时切换 */
        break;
      case 'clipMode':
        state.clipMode = value; /* 纯 uniform（uClipMode / uBaseInnerRange），不重建 SDF */
        break;
      /* 区域拾取模式：由『区域填色』子页签切换时置位（左键是否选区域） */
      case 'regionPickMode':
        state.regionPickMode = !!value;
        break;
      /* ---- 线稿材质增强（纯 uniform，零 SDF 重算） ---- */
      case 'lineArtEnabled':
        state.lineArt.enabled = !!value;
        NS.ui.updateLineArt();
        break;
      case 'lineBoost':
        state.lineArt.boost = value;
        NS.ui.updateLineArt();
        break;
      case 'lineRelief':
        state.lineArt.relief = value;
        NS.ui.updateLineArt();
        break;
      default:
        if (key in TEX_KEYMAP) state.tex[TEX_KEYMAP[key]] = value;
        else if (key in LIGHT_KEYMAP) state.light[LIGHT_KEYMAP[key]] = value;
        else if (key in state.layers) state.layers[key] = value;
        else return;
    }
    /* 文本 Pass 的专属 uniform（材质开关 / 平涂阴影 / 光照轻投影）只由 syncTextPass 下发，
     * 而 sync() 只刷共用标量。少这一步，拖「平涂阴影」的任何滑杆都不会生效——表现为
     * 「文本阴影没有实现」。纯 uniform 写，开销极小，统一在这里补一次。 */
    syncTextPass();
    sync();
  }

  /* ================= SVG 装载与 SDF ================= */

  function svgDim(parsed) {
    const vb = parsed.viewBox;
    return vb
      ? Math.max(vb.w, vb.h)
      : Math.max(parsed.width || 0, parsed.height || 0) || 240;
  }

  /* 渲染模式判定：手动 solid/stroke 优先；auto 按内容路由（文档 3.3.3：
   * 含填充 → 实心 SDF，纯描边 → 描边 SDF） */
  function detectMode(parsed, renderMode) {
    if (renderMode === 'solid' || renderMode === 'stroke') return renderMode;
    return parsed.entries.some(e => e.fill) ? 'solid' : 'stroke';
  }

  /* 按模式提取几何并写入 state.effectiveMode，失败返回 null（已弹错）。
   * stroke 分支跳过闭合轮廓提取，用中心线几何合成 geom（outers/holes 空数组，
   * allBBox/center/radius 由描边基元包围盒给出，供取景与 UI 复用） */
  function buildGeom(parsed, dim, renderMode) {
    const rm = renderMode == null ? state.renderMode : renderMode;
    if (detectMode(parsed, rm) === 'stroke') {
      let geo;
      try {
        geo = NS.strokeSdf.extractGeometry(parsed.entries);
      } catch (err) {
        NS.ui.toast('描边路径提取失败：' + err.message, true);
        return null;
      }
      if (!geo.bbox) {
        NS.ui.toast('未找到可渲染的描边路径（描边模式需要 fill="none" 的描边图形）', true);
        NS.ui.setStatus('导入失败：无描边路径');
        return null;
      }
      const bb = geo.bbox;
      return {
        geom: {
          outers: [], holes: [], hasOuter: true,
          allBBox: bb,
          outerBBox: bb,
          center: [(bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2],
          radius: Math.hypot(bb[2] - bb[0], bb[3] - bb[1]) / 2,
          strokeInfo: { segCount: geo.segCount, maxHw: geo.maxHw },
        },
        mode: 'stroke',
      };
    }
    let geom;
    try {
      geom = NS.contours.extract(parsed.entries, dim / 2048 * 0.4);
    } catch (err) {
      NS.ui.toast('轮廓提取失败：' + err.message, true);
      return null;
    }
    if (!geom.hasOuter) {
      NS.ui.toast('未找到可渲染的填充图形（徽章需要至少一个闭合填充轮廓）', true);
      NS.ui.setStatus('导入失败：无填充轮廓');
      return null;
    }
    return { geom, mode: 'solid' };
  }

  /* 同步构建一个图案项（parse + 几何 + region/regionGraph，sdf=null，不 push、不重建）。
   * 供 addPattern 与快照恢复共用。失败返回 null（已弹错）。 */
  function buildPatternItem(text, name, source, meta, renderMode) {
    let parsed;
    try {
      parsed = NS.svgParser.parse(text);
    } catch (err) {
      NS.ui.toast('SVG 解析失败：' + err.message, true);
      return null;
    }
    /* 蒙版只取深色填充/描边路径 */
    parsed.entries = parsed.entries.filter(NS.svgParser.isMaskEntry);
    if (!parsed.entries.length) {
      NS.ui.toast('未找到深色填充路径（当前画稿可能只有浅色填充）', true);
      NS.ui.setStatus('导入失败：无深色填充路径');
      return null;
    }
    const bg = buildGeom(parsed, svgDim(parsed), renderMode == null ? state.renderMode : renderMode);
    if (!bg) return null;

    const item = {
      id: nextPatternId(),
      name: name || '图案',
      source: source || 'local-upload',
      aiMeta: source === 'ai-generate' ? (meta || null) : null,
      materialMeta: source === 'builtin-material' ? (meta || null) : null,
      svgText: text,
      svgSig: svgSig(text),
      parsed,
      geom: bg.geom,
      renderMode: renderMode == null ? state.renderMode : renderMode,
      effectiveMode: bg.mode,
      sdf: null,
      transform: defaultTransform(),
      visible: true,
      /* 材质作用域：null = 跟随整体 state.mat；字符串 = 独立（NS.materials.PRESETS 的 key）。
       * materialOverride 为四通道细调覆盖，null = 完全跟随。见方案 01 册 §2.1。 */
      material: null,
      materialOverride: null,
      /* 纹路作用域：null = 跟随整体 state.tex；对象 = 独立（七字段全量快照） */
      tex: null,
      fill: defaultFill(),
      region: null,
      regionGraph: null,
      selection: { ids: new Set(), hover: 0 },
    };
    try { item.region = NS.regionFill.build(parsed, item.geom); }
    catch (err) { console.warn('[区域填色] 区域识别失败：', err); }
    try {
      item.regionGraph = NS.regionize.build(parsed, item.geom);
      if (item.regionGraph && item.regionGraph.count > 120) {
        NS.ui.toast('区域数 ' + item.regionGraph.count + ' 超过 120，建议简化画稿或合并碎屑', 'warn');
      }
    } catch (err) { console.warn('[区域编辑] 区域识别失败：', err); }
    return item;
  }

  /* 追加一个图案到图案栈（导入 / AI / 位图 / 素材共用入口）。成功后置顶选中并重建 SDF。
   * 入撤销栈（spec-02 S7）：文案统一「导入图案」，AI / 素材库 / 拖拽导入都可 Ctrl+Z 撤回。 */
  async function addPattern(text, name, source, meta) {
    if (!rendererReady) {
      NS.ui.toast('渲染引擎未就绪，无法预览（请先解决渲染引擎加载问题）', true);
      return null;
    }
    if (state.patternItems.length >= MAX_PATTERNS) {
      NS.ui.toast('图案最多 ' + MAX_PATTERNS + ' 个', 'warn');
      return null;
    }
    const item = withHistory('导入图案', () => {
      const it = buildPatternItem(text, name, source, meta, state.renderMode);
      if (!it) return null;
      state.patternItems.push(it);
      state.activePatternId = it.id;
      return it;
    });
    if (!item) return null;

    NS.ui.setFileInfo(item.name, item.parsed, item.geom);
    NS.ui.setThumb(text);
    NS.renderer.setFillMode(false);
    NS.ui.updateFill();

    await rebuildSdf();
    return item;
  }

  /* 无图案时的占位 SDF：底板/文本/预览 Pass 仍需纹理，用最小空白形状顶替 */
  let blankSdfCache = { res: 0, out: null };
  function blankSdf(res) {
    const r = res || state.previewRes || 1024;
    if (!blankSdfCache.out || blankSdfCache.res !== r) {
      blankSdfCache = { res: r, out: NS.baseSdf.blankShape(r) };
    }
    return blankSdfCache.out;
  }

  /* 上传单个图案项的全部纹理到其 sprite 槽（sdf/albedo + paint + id + color + lut）。
   * 都从 item 现算，幂等；区域图/填色变化时只需再调一次（零 SDF 重算）。
   * 填色贴图缓冲复用（_paintBuf）：批量重传时避免 N 个 4MB 临时数组 → GC 抖动。 */
  function uploadPatternTextures(item, index) {
    if (!item || index < 0) return;
    const tex = { sdf: item.sdf || null };
    if (item.region && item.fill) {
      try {
        const out = NS.regionFill.rasterizePaint(item.region, item.fill.fills, item.fill._paintBuf);
        item.fill._paintBuf = out ? { pixels: out.pixels, res: out.res } : null;
        tex.paint = out || null;
      } catch (e) { tex.paint = null; }
      item.fill.on = !!tex.paint;
    }
    if (item.regionGraph) {
      try {
        tex.idOut = NS.regionize.idPixels(item.regionGraph);
        tex.colorOut = NS.regionize.colorOverridePixels(item.regionGraph);
        /* 槽 7 INHERIT = 该图案的 effective 材质；槽 8 COLORIZE = 自动配色跟随材质 */
        tex.lutOut = NS.regionize.regionLutPixels(item.regionGraph, effectiveMaterial(item), colorizeMatOf(item));
      } catch (e) { /* 区域编辑可用性兜底：回落白纹理 */ }
    }
    NS.renderer.setPatternItem(index, tex);
    NS.renderer.setPatternVisible(index, item.visible !== false);
    /* 光标收口（方案 D9）：任意会走到这里的写路径（填色、撤销、载入、删图案、恢复）之后，
     * 光标都跟当前工具态一致，不必在 9 处 setFillMode(false) 旁各写一遍。 */
    if (NS.renderer.setFillCursor) {
      const editTarget = editFillTarget();
      NS.renderer.setFillCursor(item === editTarget && fillToolActive(item) ? item.fill.tool : null);
    }
  }

  /* 逐项同步图案 Pass 的 uniform：槽位对齐 + 世界变换 + 显隐 */
  function syncPatterns() {
    const items = state.patternItems;
    NS.renderer.alignPatterns(items.length);
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (!NS.renderer.setPatternVisible) continue;
      NS.renderer.setPatternVisible(i, it.visible !== false);
    }
    const slots = NS.renderer.patternSlots || [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const slot = slots[i];
      if (!slot || !slot.filter || !slot.filter.uniforms) continue;
      const world = Object.assign({}, it, { transform: patternWorldTransform(it) });
      /* 材质 / 纹路 / 材质优先：逐图案作用域解析后下发（与 exporter 同一三元组） */
      NS.shader.syncUniforms(slot.filter.uniforms, state, it.sdf || blankSdf(), {
        item: world,
        base: state.baseSdf,
        mat: effectiveMaterial(it),
        tex: effectiveTex(it),
        matPriority: effectiveMatPriority(it),
      });
    }
  }

  let sdfJob = 0; // 竞态令牌：仅最后一次构建生效
  let fitOnNextBuild = false; // 底板开关后重新适配相机

  let rebuildTimer = 0;
  /* 防抖重建（300ms，文档 3.2.2 / 4.5.3）：skipShape 请求只重算底座 SDF（图案复用）。
   * 挂起合并策略：任何全量请求把待执行请求升级为全量（高频拖底座滑块时图案零重算） */
  let pendingRebuild = { skipShape: false };
  function scheduleRebuild(opts = {}) {
    if (!opts.skipShape) pendingRebuild.skipShape = false;
    clearTimeout(rebuildTimer);
    rebuildTimer = setTimeout(() => {
      const o = pendingRebuild;
      pendingRebuild = { skipShape: false };
      rebuildSdf(o);
    }, 300);
  }

  // 渲染输出自检：渲染一帧后读回画布像素，若无可见图元则明确报告（防静默失败）
  async function verifyRenderOutput(token) {
    await new Promise(r => setTimeout(r, 150)); // 等 1-2 帧渲染
    if (token !== sdfJob) return;
    try {
      const stats = NS.renderer.readStats();
      if (!stats || stats.visible === 0) {
        /* 先区分「上下文丢失」与「着色器真的编译失败」——前者编译日志为空，
         * 以前会被笼统显示成「顶点着色器 编译失败」，误导排查方向 */
        const lost = NS.renderer.contextLost || (NS.renderer.diagnose && NS.renderer.diagnose().caps || {}).contextLost;
        if (lost) {
          NS.ui.toast('WebGL 上下文已丢失（GPU 重置或资源超限），画布停止渲染。请刷新页面。', true);
          NS.ui.setStatus('渲染失败：WebGL 上下文丢失');
          return;
        }
        const glErr = NS.shader.selfCheck();
        NS.ui.toast('渲染自检失败：画布无可见图元。' + (glErr || '着色器编译/链接正常'), true);
        NS.ui.setStatus('渲染自检失败：' + (glErr || '画布无可见图元'));
      } else {
        /* 诊断：把相机与图案槽的实际 uniform 带进状态栏，便于一眼区分「缓存旧代码」与「真的算错」 */
        let diag = '';
        try {
          const v = NS.renderer.getViewUniforms ? NS.renderer.getViewUniforms() : null;
          const s0 = (NS.renderer.patternSlots || [])[0];
          const su = s0 && s0.filter && s0.filter.uniforms;
          if (v && su) {
            const f = a => (Array.isArray(a) ? a.map(x => (+x).toFixed(3)).join(',') : '?');
            const camOk = Math.abs(su.uViewScale[0] - v.scale[0]) < 1e-6;
            diag = ` · 相机[${f(v.scale)}] 槽[${f(su.uViewScale)}]${camOk ? '' : ' ✗未同步'}`;
          }
        } catch (e) { /* 诊断失败不影响主流程 */ }
        NS.ui.setStatus(`渲染自检通过：可见像素 ${stats.visible} · ${(activePattern() && activePattern().name) || '仅底座'} · ${geomDesc()}${baseDesc()}${diag}`);
      }
    } catch (err) {
      NS.ui.toast('渲染自检出错：' + err.message, true);
    }
  }

  /* 几何概要（模式相关：solid 报外轮廓/镂空数，stroke 报描边曲线段数；无图案返回占位） */
  function geomDesc() {
    const gp = activePattern();
    if (!gp || !gp.geom) return '无图案';
    return gp.effectiveMode === 'stroke'
      ? `描边曲线 ${gp.geom.strokeInfo.segCount} 段`
      : `外轮廓 ${gp.geom.outers.length} · 镂空 ${gp.geom.holes.length}`;
  }

  /* 底座概要（仅底座就绪时附加到状态栏） */
  function baseDesc() {
    if (!state.baseSdf) return '';
    const label = NS.baseSdf.SHAPES[state.base.shape].label;
    return ` · 底座${label} ${state.baseTransform.scale}× 边框${state.base.borderWidth}px`;
  }

  async function rebuildSdf(opts = {}) {
    const res = state.previewRes;
    const token = ++sdfJob;
    const baseOn = state.base.enabled;
    const items = state.patternItems;

    /* 无图案且底座关闭：空画布（隐藏旧纹理残留） */
    if (!items.length && !baseOn) {
      state.baseSdf = null;
      NS.renderer.alignPatterns(0);
      NS.renderer.clearSdf();
      NS.ui.toast('画布为空：请上传图案或启用底座');
      NS.ui.setStatus('画布为空：请上传图案或启用底座');
      return;
    }

    /* 底座开启：图案取景并入底座圆盘（半径按规范 1 预留） */
    const fitOpts = baseOn ? { baseRadiusScale: 1 } : null;
    try {
      /* 逐项生成图案 SDF（skipShape 快路径复用已有输出） */
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const strokeMode = item.effectiveMode === 'stroke';
        let out = opts.skipShape ? item.sdf : null;
        if (!out) {
          NS.ui.setStatus(`生成 ${res}² ${strokeMode ? '描边' : ''}距离场 (${i + 1}/${items.length})…`);
          out = strokeMode
            ? await NS.strokeSdf.generate(item.parsed, res,
              p => { if (token === sdfJob && (p * 10 | 0) % 3 === 0) NS.ui.setStatus(`生成 ${res}² 描边距离场… ${Math.round(p * 100)}%`); }, fitOpts)
            : await NS.sdf.generate(item.parsed, item.geom, res,
              p => { if (token === sdfJob && (p * 10 | 0) % 3 === 0) NS.ui.setStatus(`生成 ${res}² 距离场… ${Math.round(p * 100)}%`); }, fitOpts);
          if (token !== sdfJob) return; // 已被更新的构建取代（像素数组随 GC 释放）
          item.sdf = out;
        }
      }
      const firstSdf = items.length ? items[0].sdf : null;
      NS.ui.updateLineArt(); // 墨线厚度特征随新 SDF 更新（线稿自动判定提示）

      /* 底座 SDF：闭式生成（与首图案同坐标空间） */
      let baseOut = null;
      if (baseOn) {
        NS.ui.setStatus(`生成底座${NS.baseSdf.SHAPES[state.base.shape].label}距离场…`);
        baseOut = await NS.baseSdf.generate(firstSdf || NS.baseSdf.blankShape(res), res, { ...state.base, radiusScale: 1, clampToTexture: true },
          p => { if (token === sdfJob && (p * 10 | 0) % 3 === 0) NS.ui.setStatus(`生成底座距离场… ${Math.round(p * 100)}%`); });
        if (token !== sdfJob) return;
      }
      state.baseSdf = baseOut;

      /* 对齐 sprite 池 + 先绑底座纹理 + 再逐项上传图案纹理（底座纹理被图案 Pass 共享，
       * 必须先于 setPatternItem 就绪，避免 slot 的 uBaseSdfTex 停在 undefined） */
      NS.renderer.alignPatterns(items.length);
      NS.renderer.setBaseSdf(baseOut);
      for (let i = 0; i < items.length; i++) uploadPatternTextures(items[i], i);
      /* opts.keepView：不重新取景（应用快照 / 撤销重做时用）。
       * 为什么需要：fit() 按「图层联合包围盒」取景，而快照里的底座/图案层带着用户的
       * 拖拽偏移（例如 baseTransform.y=437、scale=1.59）。应用快照时若重算取景，
       * 视野会被拉偏（实测 display 688 → 432），画面上就像整幅被挤压变形。
       * 应用快照只该恢复内容，不该改变用户当前的视角。 */
      if (opts.keepView) {
        /* 保持当前相机：只重算抗锯齿（与 fit 里同一入口），不动 baseFit / viewPos */
        if (NS.renderer.updateAa) NS.renderer.updateAa();
        if (NS.ui && NS.ui.setZoomLabel && NS.renderer.zoom) NS.ui.setZoomLabel(NS.renderer.zoom);
      } else if (!opts.skipShape && items.length) {
        NS.renderer.fit();
      }
      if (fitOnNextBuild) {
        fitOnNextBuild = false;
        NS.renderer.fit();
      }
      sync();
      NS.ui.setStatus(`距离场 ${res}² · ${geomDesc()}${baseDesc()}`);
      verifyRenderOutput(token);
    } catch (err) {
      if (token !== sdfJob) return;
      NS.ui.toast('距离场生成失败：' + err.message, true);
      NS.ui.setStatus('距离场生成失败');
    }
  }

  /* ================= 事件处理器 ================= */

  /* 悬停轻量路径（2026-12-07）：只写 uHoverId + 标 OVERLAY，不触碰缩略图/重烘/列表 */
  const lastHoverXY = { x: -1e9, y: -1e9 };
  function applyHoverLight(id) {
    if (NS.perf) NS.perf.bump('hoverPick');
    if (NS.shader && NS.shader.setHoverId) NS.shader.setHoverId(id, NS.renderer);
    if (NS.scheduler && NS.scheduler.STAGE) {
      NS.scheduler.mark(NS.scheduler.STAGE.OVERLAY);
    } else if (NS.selectionOverlay) {
      NS.selectionOverlay.sync();
    }
  }

  const handlers = {
    onParam: applyParam,

    onFile(text, name, source, aiMeta) {
      return addPattern(text, name, source, aiMeta);
    },

    onExportRes(v) { state.exportRes = v; },
    onPreviewRes(v) {
      if (state.previewRes === v) return;
      state.previewRes = v;
      rebuildSdf();
    },
    onDebug(v) {
      state.debug = v;
      // 调试视图现在在着色器内部实现（红=内部距离+，蓝=外部距离−），
      // 不再切换 sprite.filters，避免绕过自定义着色器
      sync();
    },
    onExport() {
      const fmt = document.getElementById('sel-export-format');
      const res = document.getElementById('sel-export-res');
      const bg = document.getElementById('sel-export-bg');
      const q = document.getElementById('sel-export-quality');
      const rangeEl = document.getElementById('sel-export-range');
      const size = res ? Number(res.value) : state.exportRes;
      const range = rangeEl && rangeEl.value === 'canvas' ? 'canvas' : 'crop';
      /* 配方必须在点击的同一时刻抓取（此时画布已同步到最新状态），
       * 之后 exporter 只消费它、不再从 state 推导任何画面参数。 */
      /* 导出前必须把"排队中的写"全部落地：否则刚改完的参数还没进 uniform/atlas 就被导出 */
      sync({ immediate: true });
      const job = exportJob({ res: size, range });
      NS.exporter.exportPng(state, {
        format: fmt ? fmt.value : 'png',
        size,
        background: bg ? bg.value : 'transparent',
        quality: q ? Number(q.value) : 0.92,
        range,
      }, job);
    },

    /* 模式切换：重建几何 + 300ms 防抖全量重算（文档 3.2.2）。
     * 目标模式与当前有效模式一致时仅记录选择、不重算；
     * 几何重建失败（如对实心 SVG 强选描边）回滚选择并提示 */
    /* 模式切换：改全局默认 + 当前选中图案，重建几何 + 300ms 防抖全量重算 */
    onRenderMode(v) {
      state.renderMode = v;   // Q5：新图案默认模式
      const ap = activePattern();
      if (!ap) return;
      ap.renderMode = v;
      if (detectMode(ap.parsed, v) === ap.effectiveMode) return;
      const bg = buildGeom(ap.parsed, svgDim(ap.parsed), v);
      if (!bg) return;
      ap.geom = bg.geom;
      ap.effectiveMode = bg.mode;
      NS.ui.setFileInfo(ap.name, ap.parsed, ap.geom);
      scheduleRebuild();
    },

    onReset() {
      const prevRes = state.previewRes;
      /* 图案栈 / 底板 / 文本层位置是用户设计选择，重置时保留 */
      const patternItems = state.patternItems, activePatternId = state.activePatternId;
      const patternGroupTransform = state.patternGroupTransform, patternEditTarget = state.patternEditTarget;
      /* 底座与图案层位置是用户设计选择（非材质参数），重置时保留（计划 D8）；
       * 区域填色同属设计选择，一并保留（区域图与图案绑定，不重建） */
      const base = state.base, baseSdf = state.baseSdf;
      const baseTransform = state.baseTransform;
      const layerMode = state.layerMode, baseVisible = state.baseVisible;
      /* 文本图层是用户设计选择（与图案/底板位置同属），重置时保留并重新绑定 Pass */
      const textLayers = state.textLayers, textSelection = state.textSelection;
      const textBaked = state.boxBaked, textPrevLayer = state.boxPrev;
      const textBakeVersion = state.boxVersion, textAtlas = state.textAtlas;
      const textVisible = state.textVisible;
      state = defaultState();
      NS.ui.setState(state);
      state.patternItems = patternItems;
      state.activePatternId = activePatternId;
      state.patternGroupTransform = patternGroupTransform;
      state.patternEditTarget = patternEditTarget;
      state.base = base;
      state.baseSdf = baseSdf;
      state.baseTransform = baseTransform;
      state.layerMode = layerMode;
      state.baseVisible = baseVisible;
      state.textLayers = textLayers;
      state.textSelection = textSelection;
      state.boxBaked = textBaked;
      state.boxPrev = textPrevLayer;
      state.boxVersion = textBakeVersion;
      state.textAtlas = textAtlas;
      state.textVisible = textVisible;
      syncTextPass();
      NS.renderer.setFillMode(false);
      NS.ui.resetAll();
      closeLayerParams();
      if (state.previewRes !== prevRes) rebuildSdf();
      else if (state.base.enabled && !state.baseSdf) scheduleRebuild();
      else sync();
      if (history) history.clear();
      NS.ui.toast('参数已重置为默认值');
    },

    /* 移除图案：底座（若开启）独立渲染；无图案且底座关闭 → 空画布 */
    /* 移除图案：清空全部图案项；底座（若开启）独立渲染 */
    onClearSvg() {
      clearPattern();
    },

    onLoadSample() {
      addPattern(NS.sampleSvg, '内置示例.svg', 'local-upload');
    },

    /* ---- 图案栈（多图案）排序 / 置顶 / 置底 / 删除 / 选中 ---- */
    onMovePatternTo(id, toIndex) { withHistory('重排图案', () => movePatternTo(id, toIndex)); },
    onSetPatternTop(id) { withHistory('图案置顶', () => setPatternTop(id)); },
    onSetPatternBottom(id) { withHistory('图案置底', () => setPatternBottom(id)); },
    onRemovePattern(id) { return removePattern(id); },
    onSelectPattern(id) { selectPattern(id); },
    onSelectPatternGroup() { selectPatternGroup(); },
    /* 编辑目标变换的只读入口（面板滑块读写用；UI 侧不再自行判断 patternEditTarget） */
    getEditTargetTransform() { return editTargetTransform(); },
    /* 作用域只读入口（面板回填 + 徽标；UI 侧不再自行判断 patternEditTarget） */
    getEditTargetMaterialInfo() { return editTargetMaterial(); },
    getEditTargetTexInfo() { return editTargetTex(); },
    getEditFillTarget() { return editFillTarget(); },
    /* 面板只读派生：手改区域 / 基准 / 签名匹配（UI 不得改返回值） */
    fillAutoEditedIds(item) { try { return fillAutoEditedIds(item || editFillTarget()); } catch (e) { return []; } },
    fillAutoBase(item) { try { return fillAutoBase(item || editFillTarget()); } catch (e) { return null; } },
    fillSigMatches(item) { try { return fillSigMatches(item || editFillTarget()); } catch (e) { return false; } },
    /* 连续拖拽手势（如旋转柄）：开一次事务，期间的写入全部 merge 成 1 条撤销 */
    onBeginGesture(label) {
      if (!history) return;
      flushDragHistory();
      history.begin(label || '拖拽');
    },
    onEndGesture() {
      if (!history) return;
      history.commit({ merge: true });
    },
    /* 手势结束后的完整同步（轻量路径只刷了单个槽，收尾补齐其余 Pass） */
    onSyncAll() { sync(); },
    /* 重置图案层整体变换（防止缩放失控） */
    onResetPatternGroup() {
      withHistory('重置图案层变换', () => {
        state.patternGroupTransform = { x: 0, y: 0, scale: 1, rotation: 0 };
        sync();
        NS.ui.updateTransforms && NS.ui.updateTransforms();
      });
    },
    /* 旋转柄 / 虚线框写回：移动 / 缩放 / 旋转（clamp + 同步 UI + 可撤销）
     * opts.merge：同一次拖拽的连续写入合并为 1 条撤销记录。
     * 旋转只在「单项编辑」下生效：整体层不做整体旋转（Q6b 拍板）。 */
    onSetPatternTransform(id, patch, opts) {
      const p = patternById(id); if (!p || !patch) return;
      const apply = () => {
        if (patch.x != null) p.transform.x = Math.max(-2048, Math.min(2048, patch.x));
        if (patch.y != null) p.transform.y = Math.max(-2048, Math.min(2048, patch.y));
        if (patch.scale != null) p.transform.scale = Math.min(4, Math.max(0.2, patch.scale));
        if (patch.rotation != null && state.patternEditTarget === 'item') {
          /* 归一到 (-180,180]：用取模而非单次 ±360 修正，
           * 否则输入 -540 这类多圈值时会残留越界。 */
          let a = Number(patch.rotation) || 0;
          a = ((a + 180) % 360 + 360) % 360 - 180;
          if (a === -180) a = 180;
          p.transform.rotation = a;
        }
        /* 写回后做一次完整 sync + 面板刷新。
         * 旋转拖拽期间不调用本函数（拖拽只改 DOM，松手才走到这里），
         * 因此无需再区分轻量/全量路径。 */
        sync();
        NS.ui.updateTransforms && NS.ui.updateTransforms();
      };
      /* 手势事务已打开（onBeginGesture）时直接执行：整个拖拽由 onEndGesture 统一提交，
       * 避免每次 pointermove 都 begin/commit 产生大量撤销步。 */
      if (history && history.pending && history.pending()) apply();
      else withHistory('图案变换', apply, opts && opts.merge ? { merge: true } : undefined);
    },
    onTogglePatternVisible(id, v) {
      const p = patternById(id); if (!p) return;
      withHistory('图案显隐', () => { p.visible = !!v; sync(); });
    },

    /* ---- 区域填色（唯一目标 = editFillTarget()：图案态的面板目标；整体态没有填色） ---- */

    /* 工具开关（三态）：'fill' 填色 / 'eyedropper' 吸管；再次点同一工具 = 关闭。
     * 只有 'fill' 才开启拾取门控——吸管态下左键绝不能落入填色分支。 */
    onFillTool(tool) {
      const t = editFillTarget();
      if (!t) {
        NS.ui.toast('请在「图案 · N」卡的参数浮窗里填色（整体层不提供填色）', 'warn');
        return;
      }
      const want = tool === 'eyedropper' ? 'eyedropper' : 'fill';
      if (!t.region || !t.region.count) {
        NS.ui.toast('当前图案没有可填的封闭区域', 'warn');
        return;
      }
      t.fill.tool = t.fill.tool === want ? 'off' : want;
      NS.renderer.setFillMode(t.fill.tool === 'fill');
      applyPaint(t);              /* 顺带刷新光标（setFillCursor 收口在 uploadPatternTextures） */
      NS.ui.updateFill();
    },

    /* 当前填色（仅影响后续点击写入的颜色；逐图案记忆在 state.patternPanel.itemColor） */
    onFillColor(hex) {
      const t = editFillTarget(); if (!t) return;
      t.fill.color = hex;
      state.patternPanel.itemColor[t.id] = hex;
      NS.ui.updateFill();
    },

    /* 手工填一块（唯一入口）。目标恒为 editFillTarget()：不取画布命中项，否则会填到别的图案。
     * 「无颜色」= 该面域填充置空（不写入 Albedo、透出底层），线条材质不受影响。
     * 自动配色**保留**（只记基准），因此手改后可逐步撤销、也可一键还原。
     * 撤销粒度：每次点击 1 条；标签带区域 id → 不同区域不会被 merge 合并（js/history.js 只按 label + 600ms 合并）。 */
    onFillPickAt(p, opts) {
      const o = opts || {};
      const pick = pickFillTarget(p.clientX, p.clientY);
      if (pick.error) { toastFillPickError(pick.error, o.mode); return; }
      const t = pick.item;
      if (!o.force && t.fill.tool !== 'fill') return;   /* 吸管态/关闭态不走填色 */
      const id = pick.id;
      const color = t.fill.color || '#C0392B';
      if (color !== 'none' && !/^#[0-9a-fA-F]{6}$/.test(color)) {
        NS.ui.toast('当前填色不是合法色值', 'warn');
        return;
      }
      const prev = t.fill.fills[id] || null;
      if (color === 'none') {
        if (!prev) { NS.ui.toast('该区域已是无颜色', 'warn'); return; }
      } else if (prev === color) {
        return;
      }
      /* 基准必须在改 fills **之前**落盘，否则基准 = 改后的值，「手工改 N 处」永远为 0 */
      ensureBaseEdit(t);
      const autoBefore = isAutoBase(t, id);
      const label = '填色 · ' + regionKindLabel(t, id);
      withHistory(label, () => {
        if (color === 'none') delete t.fill.fills[id];
        else t.fill.fills[id] = color;
        fillHistoryPush(t, {
          id, prev, next: color === 'none' ? 'none' : color, label, autoBefore,
        });
        applyPaint(t);
      }, { merge: true });
    },

    /* 兼容旧调用点：手势入口一律走 onFillPickAt */
    onFillPick(p) {
      return handlers.onFillPickAt(p, {});
    },

    onFillUndo(itemId) {
      const t = itemId ? patternById(itemId) : editFillTarget(); if (!t) return;
      const last = fillHistoryPop(t);
      if (!last) { NS.ui.toast('没有可撤销的填色操作', 'warn'); return; }
      withHistory('填色·撤销', () => {
        if (last.prev == null) delete t.fill.fills[last.id];
        else t.fill.fills[last.id] = last.prev;
        applyPaint(t);
      }, { merge: true });
    },

    onFillClear(itemId) {
      const t = itemId ? patternById(itemId) : editFillTarget(); if (!t) return;
      if (!NS.regionFill.fillCount(t.fill.fills)) {
        NS.ui.toast('当前没有填色', 'warn');
        return;
      }
      withHistory('清空全部填色', () => {
        t.fill.fills = {};
        t.fill.history = [];
        t.fill.auto = null;
        applyPaint(t);
      });
      NS.ui.toast('已清空全部填色', 'ok');
    },

    /* 单色铺满（Shift+色块）：一次写入全部可填区域，1 条撤销 */
    onFillAllWithColor(hex) {
      const t = editFillTarget(); if (!t) return;
      const reg = t.region;
      if (!reg || !reg.count) { NS.ui.toast('该图案没有可填的封闭区域', 'warn'); return; }
      if (typeof hex !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(hex)) return;
      const fills = {};
      for (let id = 1; id <= reg.count; id++) fills[id] = hex.toLowerCase();
      withHistory('单色铺满', () => {
        t.fill.fills = fills;
        t.fill.auto = null;
        applyPaint(t);
      });
    },

    /* 全部还原为自动配色：把 fills 退回基准（手改留在历史里可再撤回） */
    onFillRevertToAuto(itemId) {
      const t = itemId ? patternById(itemId) : editFillTarget(); if (!t) return;
      const a = t.fill.auto;
      if (!a) { NS.ui.toast('当前没有自动配色可还原', 'warn'); return; }
      const base = a.baseEdit || autoBaseFromHistory(t);
      if (!base || !Object.keys(base).length) {
        NS.ui.toast('没有可还原的自动配色基准（可先「重新套用」）', 'warn');
        return;
      }
      if (!fillAutoEditedIds(t).length) { NS.ui.toast('没有手工改动需要还原', 'warn'); return; }
      withHistory('还原为自动配色', () => {
        t.fill.fills = Object.assign({}, base);
        /* 还原后基准 = 已还原的这批颜色本身（而不是置 null）：
         * 置 null 会让 fillAutoEditedIds 回落到从历史上限推断，把刚还原的区域又算成"手工改"。 */
        t.fill.auto.baseEdit = Object.assign({}, t.fill.fills);
        applyPaint(t);
      });
      NS.ui.toast('已还原为自动配色的颜色（可撤销）', 'ok');
    },

    /* 重新套用：按当前方案与亮度重跑 colorize（覆盖手改，1 条历史）。sig 失配时也用它修复。 */
    onAutoColorReapply(itemId) {
      const t = itemId ? patternById(itemId) : editFillTarget(); if (!t) return;
      const a = t.fill.auto;
      if (!a) { NS.ui.toast('当前没有自动配色可重新套用', 'warn'); return; }
      if (!NS.colorize) { NS.ui.toast('自动配色模块未加载', 'warn'); return; }
      const reg = t.region;
      if (!reg || !reg.count) { NS.ui.toast('该图案没有可填的封闭区域', 'warn'); return; }
      const scheme = NS.palettes && NS.palettes.byId(a.schemeId);
      let res;
      try {
        res = NS.colorize.colorize({
          regions: (t.regionGraph && t.regionGraph.regions) || [],
          count: reg.count,
          schemeId: a.schemeId,
          seed: a.seed,
          res: reg.res,
          variant: a.variant,
          svgSig: t.svgSig || '',
        });
      } catch (e) { res = null; }
      if (!res || !res.fills) { NS.ui.toast('重新套用失败，请重试', 'warn'); return; }
      withHistory('重新套用自动配色', () => {
        t.fill.fills = res.fills;
        t.fill.auto = Object.assign({}, a, {
          variant: res.variant, sig: res.sig, baseEdit: null,
        });
        state.patternPanel.autoSig = res.sig;
        applyPaint(t);
      });
      const vLabel = res.variant === 1 ? '（更浅）' : res.variant === 2 ? '（更深）' : '（均衡）';
      NS.ui.toast('已重新套用：' + ((scheme && scheme.name) || a.schemeId) + vLabel
        + '（手工改动已覆盖，可 Ctrl+Z 撤回）', 'ok');
    },

    /* ---- 自动配色（每图案一套，见方案 03 册） ---- */

    /* 一键自动配色：纯函数生成 → 1 条历史写入 fills + auto → 重绘。
     * v3：取消对称填色、不再按图案形状选色，改为「相邻区域尽量不同色」（图着色） */
    onAutoColor(itemId, schemeId) {
      const t = itemId ? patternById(itemId) : editFillTarget();
      if (!t) { NS.ui.toast('请先选中一个图案', 'warn'); return; }
      if (!NS.colorize) { NS.ui.toast('自动配色模块未加载', 'warn'); return; }
      const reg = t.region;
      if (!reg || !reg.count) { NS.ui.toast('该图案没有可填的封闭区域', 'warn'); return; }
      const sid = (NS.palettes && NS.palettes.normalizeId) ? NS.palettes.normalizeId(schemeId) : schemeId;
      const scheme = NS.palettes && NS.palettes.byId(sid);
      if (!scheme) { NS.ui.toast('未知配色方案', 'warn'); return; }
      const seed = (t.fill.auto && Number.isFinite(t.fill.auto.seed)) ? t.fill.auto.seed : hashSeed(t.svgSig || t.id || '');
      let res;
      try {
        res = NS.colorize.colorize({
          regions: (t.regionGraph && t.regionGraph.regions) || [],
          count: reg.count,
          schemeId: sid,
          seed: seed,
          res: reg.res,
          svgSig: t.svgSig || '',
        });
      } catch (e) { res = null; }
      if (!res || !res.fills) { NS.ui.toast('自动配色失败，请重试', 'warn'); return; }
      const syncMat = !!(t.fill.auto && t.fill.auto.syncMat);
      withHistory('自动配色 · ' + scheme.name, () => {
        t.fill.fills = res.fills;
        t.fill.auto = {
          schemeId: sid, seed: res.seed, variant: res.variant, syncMat, sig: res.sig,
          /* 基准懒拷贝：配色刚铺完即"基准 = 当前 fills"，由 ensureBaseEdit 在下一次手填前落盘 */
          baseEdit: null,
        };
        state.patternPanel.autoSig = res.sig;
        applyPaint(t);
      });
      const vLabel = res.variant === 1 ? '（更浅）' : res.variant === 2 ? '（更深）' : '（均衡）';
      const colorCount = Object.keys(res.fills).reduce((s, k) => { s[res.fills[k]] = 1; return s; }, {});
      const nColors = Object.keys(colorCount).length;
      const adjMsg = res.conflicts > 0 ? '（' + res.conflicts + ' 处相邻同色）' : '（相邻区域均不同色）';
      NS.ui.toast('已自动配色：' + scheme.name + vLabel + ' · ' + nColors + ' 色' + adjMsg, 'ok');
    },

    /* 亮度走向（均衡/更浅/更深）：用同一 seed 重跑，只换 fills 与 variant */
    onAutoColorVariant(itemId, variant) {
      const t = itemId ? patternById(itemId) : editFillTarget();
      if (!t || !t.fill.auto) return;
      const v = variant === 1 || variant === 2 ? variant : 0;
      if (t.fill.auto.variant === v) return;
      const scheme = NS.palettes && NS.palettes.byId(t.fill.auto.schemeId);
      if (!scheme || !NS.colorize) return;
      const reg = t.region;
      if (!reg || !reg.count) return;
      let res;
      try {
        res = NS.colorize.colorize({
          regions: (t.regionGraph && t.regionGraph.regions) || [],
          count: reg.count,
          schemeId: t.fill.auto.schemeId,
          seed: t.fill.auto.seed,
          res: reg.res,
          variant: v,
          svgSig: t.svgSig || '',
        });
      } catch (e) { res = null; }
      if (!res) return;
      const label = v === 1 ? '更浅' : v === 2 ? '更深' : '均衡';
      withHistory('自动配色 · ' + label, () => {
        t.fill.fills = res.fills;
        t.fill.auto = Object.assign({}, t.fill.auto, {
          variant: res.variant, sig: res.sig, baseEdit: null,
        });
        state.patternPanel.autoSig = res.sig;
        applyPaint(t);
      });
    },

    /* 同步全局材质：true = 区域 INHERIT 槽用 gold（配色观感稳定）；不进历史 */
    onAutoColorMat(itemId, on) {
      const t = itemId ? patternById(itemId) : editFillTarget();
      if (!t || !t.fill.auto) return;
      t.fill.auto.syncMat = !!on;
      uploadPatternTextures(t, state.patternItems.indexOf(t));
      sync();
      NS.ui.updateFill();
    },

    /* 取消自动配色：fills 保留（视觉不变），只去掉"这是自动配色"的标记 */
    onCancelAutoColor(itemId) {
      const t = itemId ? patternById(itemId) : editFillTarget();
      if (!t || !t.fill.auto) return;
      t.fill.auto = null;
      state.patternPanel.autoSig = '';
      uploadPatternTextures(t, state.patternItems.indexOf(t));
      sync();
      NS.ui.updateFill();
      NS.ui.toast('已取消自动配色标记（填色保留）', 'ok');
    },

    /* ---- 吸管取色（双入口共用）：右键临时吸管 与 「吸管」工具左键 ---- */

    /* 只换当前色（fill.color + itemColor），**永不**写 fills / history：选色不是编辑。 */
    sampleFillColor(t, id) {
      if (!t || !id) return false;
      const base = fillAutoBase(t) || {};
      const cur = t.fill.fills[id] || base[id]
        || (t.fill.color && t.fill.color !== 'none' ? t.fill.color : '#C0392B');
      handlers.onFillColor(cur);
      NS.ui.toast('已吸取颜色 ' + String(cur).toUpperCase()
        + (t.fill.tool === 'eyedropper' ? '（继续点可连续取色）' : '（左键点击其他区域即可填入）'), 'ok');
      return true;
    },

    /* 右键：填色态下的临时吸管（取完仍可继续填色）。
     * preventDefault 必须放在**取点成功之后**，否则工具开着但点在图案外时
     * 会连浏览器右键菜单一起吞掉，用户无法右键刷新。 */
    onCanvasContextMenu(e) {
      const t = editFillTarget();
      if (!t || !fillToolActive(t)) return;          /* 工具未开：完全放行浏览器菜单 */
      const pick = pickFillTarget(e.clientX, e.clientY);
      if (pick.error) { toastFillPickError(pick.error, 'sample'); return; }
      e.preventDefault();
      handlers.sampleFillColor(t, pick.id);
    },

    /* ---- 图案作用域（材质/纹路 跟随整体 ↔ 独立） ---- */

    /* 图案独立材质切换；key = null 表示回到跟随整体 */
    onPatternMat(itemId, key) {
      const t = itemId ? patternById(itemId) : null;
      if (!t) return;
      if (!key) { handlers.onResetPatternMaterialScope(itemId); return; }
      if (!NS.materials.PRESETS[key]) return;
      t.material = key;
      t.materialOverride = null;
      applyRegionTextures();
      sync();
      NS.ui.updateMat();
      NS.ui.updatePatternScopeBadges();
      NS.ui.toast('材质已仅对该图案生效', 'ok');
    },

    onResetPatternMaterialScope(itemId) {
      const t = itemId ? patternById(itemId) : null;
      if (!t) return;
      t.material = null;
      t.materialOverride = null;
      applyRegionTextures();
      sync();
      NS.ui.updateMat();
      NS.ui.updatePatternScopeBadges();
    },

    onResetPatternTexScope(itemId) {
      const t = itemId ? patternById(itemId) : null;
      if (!t) return;
      t.tex = null;
      sync();
      NS.ui.updateTexVisibility();
      NS.ui.updatePatternScopeBadges();
    },

    /* 面板子页签（唯一写 regionPickMode 的入口） */
    onPatternPanelTab(tab) {
      const next = tab === 'fill' ? 'fill' : 'compose';
      const itemTarget = !!editTargetItem();
      state.patternPanel.tab = itemTarget ? next : 'compose';
      state.regionPickMode = state.patternPanel.tab === 'fill' && itemTarget;
      NS.ui.applyPatternPanelTab && NS.ui.applyPatternPanelTab(state.patternPanel.tab);
      NS.ui.updateFill && NS.ui.updateFill();
    },

    /* 手工取色的方案页签（只影响取色栏，不改模型） */
    onPatternSchemeTab(schemeId) {
      if (!NS.palettes || !NS.palettes.byId(schemeId)) return;
      state.patternPanel.schemeId = schemeId;
      NS.ui.renderSchemeSwatches && NS.ui.renderSchemeSwatches(schemeId);
    },

    /* ---- 区域编辑拾取：点击选中 / Shift 多选 / 悬浮高亮 ---- */

    /* 画布左键分流（顺序即优先级）：
     *   1) 区域拾取模式（『填色』页签）→ 选区域，**不改面板目标**
     *   2) 填色工具开着 → 填色（目标恒为 editFillTarget()，不是画布命中项）
     *   3) 命中图案 → 选中该图案并切「单项编辑」（点谁就改谁）；若浮窗开着某个图案则目标同步跟过去
     *   4) 点空白 → 保持原选中与编辑目标不变（二期 Q2 拍板） */
    /* 画布左键分流（顺序即优先级）：
     *   1) 工具模式（填色 / 吸管）→ **最高优先**：只要工具开着，左键就是工具，绝不是选区域。
     *      注意 regionPickMode 在「填色」页签下恒为 true（见 onPatternPanelTab），
     *      若把区域拾取放在它前面，工具分支会被永久遮蔽——点区域只会得到「已清空选择」。
     *   2) 区域拾取模式 → 选区域，**不改面板目标**
     *   3) 命中图案 → 选中该图案并切「单项编辑」（点谁就改谁）；若浮窗开着某个图案则目标同步跟过去
     *   4) 点空白 → 保持原选中与编辑目标不变（二期 Q2 拍板） */
    onCanvasPick(p) {
      /* 1) 工具优先（吸管必须先于填色：'eyedropper' 同样 `!== 'off'`，放后面会被误判成填色） */
      const toolTarget = editFillTarget();
      if (toolTarget && toolTarget.fill.tool === 'eyedropper') {
        const pick = pickFillTarget(p.clientX, p.clientY);
        if (pick.error) { toastFillPickError(pick.error, 'sample'); return; }
        handlers.sampleFillColor(toolTarget, pick.id);   /* 保持在吸管态，可连续取色 */
        return;
      }
      if (toolTarget && toolTarget.fill.tool === 'fill') { handlers.onFillPick(p); return; }

      /* 2) 区域拾取 */
      if (state.regionPickMode) {
        const id = pickRegion(p.clientX, p.clientY);
        selectRegion(id, p.shiftKey);
        const rg = activePattern() && activePattern().regionGraph;
        NS.ui.toast(id ? ('已选中区域 ' + (rg && rg.regions[id - 1] && (rg.regions[id - 1].name || id))) : '已清空选择', 'ok');
        return;
      }

      const hit = topPatternAt(p.clientX, p.clientY);
      if (hit) {
        state.activePatternId = hit.id;
        state.patternEditTarget = 'item';
        /* 浮窗正打开某个图案的参数时，目标跟随画布点选（"点到谁就调谁"），否则不动 */
        if (state.paramsLayerId && patternById(state.paramsLayerId)) {
          state.editPatternId = hit.id;
          state.paramsLayerId = hit.id;
          state.patternPanel.tab = 'compose';
          state.regionPickMode = false;
          state.patternPanel.slot = 'drawer';
          NS.ui.showLayerParams && NS.ui.showLayerParams('pattern:' + hit.id);
        }
        NS.ui.updateLayerStack && NS.ui.updateLayerStack();
        NS.ui.updateTransforms && NS.ui.updateTransforms();
        NS.ui.updateFill && NS.ui.updateFill();
      }
      /* 空白点击：保持原选中与编辑目标 */
    },

    /* 悬浮高亮：区域拾取模式 与 工具模式（填色/吸管）下都更新「当前图案」内的区域 hover。
     * 工具模式也需要高亮——否则用户只能盲点，点偏了不知道该点哪里；
     * 而 regionPickMode 只在『填色』页签下为真，点工具时恒为 false。
     * 悬浮是预览态，绝不能改写 activePatternId / patternEditTarget，
     * 否则鼠标划过别的图案时选中被劫持，随后的拖拽会改错对象。 */
    onHover(clientX, clientY) {
      /* 2026-12-07 hover 轻量化（01-stall-diagnosis R-D）：
       * 悬停只影响片元的 uHoverId 与覆盖层描边，与材质/纹理/相机无关。
       * 原实现在 hover 变化时调 sync() → 连带触发缩略图生成、文本重烘、列表重建，
       * 填色/吸管模式下"鼠标划过就卡"。现在只写一个标量 + 标 OVERLAY 脏。
       * 另加 3px 位移阈值：同一像素附近不再重复拾取。 */
      if (Math.abs(clientX - lastHoverXY.x) < 3 && Math.abs(clientY - lastHoverXY.y) < 3) return;
      lastHoverXY.x = clientX; lastHoverXY.y = clientY;
      if (state.regionPickMode) {
        const ap = activePattern();
        if (!ap) return;
        const id = pickRegion(clientX, clientY);
        if (ap.selection.hover !== id) {
          ap.selection.hover = id;
          applyHoverLight(id);
        }
        return;
      }
      /* 工具分支：与左键填色同一套取点，保证「悬停哪块就点哪块」 */
      const t = editFillTarget();
      if (!t || !fillToolActive(t)) return;
      const pick = pickFillTarget(clientX, clientY);
      const id = pick.error ? 0 : pick.id;
      if (t.selection.hover !== id) {
        t.selection.hover = id;
        applyHoverLight(id);
      }
    },

    /* ---- 区域编辑（P1 区域级编辑）：本任务只暴露派发入口，T7 再接 UI ---- */
    onRegionColor(regionId, hex) { applyRegionOp(regionId, 'colorOverride', hex); },
    onRegionMaterial(regionId, slot) { applyRegionOp(regionId, 'material', slot); },
    onRegionHeight(regionId, v) { applyRegionOp(regionId, 'heightOffset', v); },
    onRegionVisible(regionId, v) { applyRegionOp(regionId, 'visible', !!v); },
    onRegionName(regionId, name) { applyRegionOp(regionId, 'name', name); },
    onRegionLocked(regionId, v) { applyRegionOp(regionId, 'locked', !!v); },
    onRegionZ(regionId, delta) { const ap = activePattern(); const r = ap && ap.regionGraph && ap.regionGraph.regions[regionId - 1]; if (r) applyRegionOp(regionId, 'z', r.z + delta); },

    /* 全局撤销/重做（区域按钮委托同一栈） */
    onUndo() {
      if (!history || !history.undo()) { NS.ui.toast('没有可撤销的操作', 'warn'); return false; }
      return true;
    },
    onRedo() {
      if (!history || !history.redo()) { NS.ui.toast('没有可重做的操作', 'warn'); return false; }
      return true;
    },
    onRegionUndo() { return handlers.onUndo(); },
    onRegionRedo() { return handlers.onRedo(); },

    /* ---- 文本图层（独立第三类图层） ---- */
    onAddTextLayer(preset) { return withHistory('新建文本层', () => addTextLayer(preset || null)); },
    /* 图层区两个「＋」按钮的悬停菜单项（6 个版式预设 + 5 种布局 = 11 项）。
     * 只返回展示数据，不含任何副作用。 */
    getTextPresetMenu() {
      const out = [];
      for (const p of TEXT_PRESETS_V2) {
        out.push({ id: p.id, name: p.name, desc: p.desc || '' });
      }
      for (const L of LAYOUT_PRESETS) {
        out.push({ id: L.id, name: L.name, desc: '布局 · 套用到文本框' });
      }
      return out;
    },
    /* 2026-12-03：图层区「＋文本层」「＋文本框」的悬停下拉 */
    onAddTextLayerWithPreset(presetId) {
      return withHistory('新建文本层（版式）', () => addTextLayerWithPreset(presetId));
    },
    onAddTextBoxWithPreset(presetId) {
      return withHistory('新建文本框（版式）', () => addTextBoxWithPreset(presetId));
    },
    /* 「布局」下拉 11 项：套用到当前选中文本框，不新建任何东西 */
    onApplyPresetToBox(layerId, boxId, presetId) {
      return withHistory('套用版式', () => applyPresetToBox(layerId, boxId, presetId));
    },
    /* 文字预设 v2（F1）：按 id 取预设 → 纯函数构造层 → 一次事务写入。
     * 2026-12-03：原 getTextPresetsV2() 只服务于已删除的预设按钮，故一并移除。 */
    onAddTextLayerPreset(presetId) {
      const pre = TEXT_PRESETS_V2.find(p => p.id === presetId);
      if (!pre) return null;
      if (state.textLayers.length >= TEXT_MAX) {
        NS.ui.toast('文本图层最多 ' + TEXT_MAX + ' 层', 'warn');
        return null;
      }
      const id = nextTextId();
      const layer = presetToLayer(pre, id, 10 + state.textLayers.length);
      return withHistory('应用预设：' + pre.name, () => {
        state.textLayers.push(layer);
        state.textSelection = layer.id;
        state.selectedBoxIds = layer.boxes.length ? [layer.boxes[0].id] : [];
        state.layerMode = 'text';
        { for (const p of state.patternItems) p.fill.tool = 'off'; NS.renderer.setFillMode(false); }
        if (NS.renderer.setLayerAlpha) NS.renderer.setLayerAlpha(1, 1);
        refreshTextLayer(layer.id, true);
        sync();
        NS.ui.updateLayerBar();
        NS.ui.updateTextPanel();
        /* 应用预设后即选中首框 → 立即弹出参数浮窗（这是最常用的入口） */
        syncFloatPanel();
        return layer;
      });
    },
    onAddTextBox(layerId, patch) { return withHistory('新建文本框', () => addTextBox(layerId, patch)); },
    onRemoveTextBox(layerId, boxId) { return withHistory('删除文本框', () => removeTextBox(layerId, boxId)); },
    onRemoveTextLayer(id) { return withHistory('删除文本层', () => removeTextLayer(id)); },
    onDuplicateTextLayer(id) { return withHistory('复制文本层', () => duplicateTextLayer(id)); },
    /* 图层卡复制入口（固定层不可复制） */
    onDuplicateLayer(id) {
      if (id === 'base' || id === 'pattern' || id === 'group') return null;
      if (!findTextLayer(id)) return null;
      return withHistory('复制文本层', () => duplicateTextLayer(id));
    },
    /* 固定层「删除」= 清空：图案二次确认且不可撤销；底板可撤销 */
    onClearLayer(id) {
      if (id === 'pattern') {
        const doClear = () => {
          clearPattern();
          NS.ui.toast('已清空图案，需要重新导入 SVG 才能恢复', 'warn');
        };
        if (!NS.ui.confirm) {
          if (window.confirm('清空图案后需要重新导入才能恢复，是否继续？')) doClear();
          return;
        }
        NS.ui.confirm({
          title: '清空图案层？',
          message: '移除后需要重新导入 SVG 才能恢复，文本层与底板不受影响。',
          okText: '清空图案',
          danger: true,
        }).then(ok => { if (ok) doClear(); });
        return;
      }
      if (id === 'base') clearBase();
    },
    /* Ctrl+C：只在文本模式且已选文本层时生效 */
    onCopySelectedLayer() {
      if (state.layerMode !== 'text' || !state.textSelection) return false;
      if (!findTextLayer(state.textSelection)) return false;
      return !!withHistory('复制文本层', () => duplicateTextLayer(state.textSelection));
    },
    onMoveTextLayer(id, delta) { return withHistory('移动文本层', () => moveTextLayer(id, delta)); },
    onMoveTextLayerTo(id, to) { return withHistory('重排文本层', () => moveTextLayerTo(id, to)); },
    onSelectTextLayer(id) { selectTextLayer(id); },
    onSetLayerMode(mode) { setLayerMode(mode); },
    onOpenLayerParams(id) { openLayerParams(id); },
    onCloseLayerParams() { closeLayerParams(); },
    onEnterLayer(id) {
      if (id === 'pattern' || id === 'base' || id === 'group') setLayerMode(id);
      else { state.textSelection = id; setLayerMode('text'); }
    },
    onToggleLayerVisible(id, val) {
      if (id === 'pattern') applyParam('patternVisible', !!val);
      else if (id === 'base') applyParam('baseVisible', !!val);
      else setTextParam(id, 'visible', !!val);
    },
    onToggleLayerLock(id, val) {
      if (id !== 'pattern' && id !== 'base') setTextParam(id, 'locked', !!val);
    },
    onRenameLayer(id, name) {
      if (id !== 'pattern' && id !== 'base') setTextParam(id, 'name', name);
    },
    onSetTextParam(id, key, val) { return withHistory('改' + key, () => setTextParam(id, key, val), { merge: true }); },
    /* 文字材质（v2）：下拉选 matId 字符串，一次事务、只改材质字段 */
    onTextMaterialId(matId) {
      return withHistory('改文字材质', () => applyTextMaterialId(matId), { merge: true });
    },
    onSetTextFont(id, fontId) { return setTextFont(id, fontId); },
    onBeginTextEdit(layerId, boxId) { beginTextEdit(layerId, boxId); },
    onPreviewTextContent(layerId, text) { previewTextContent(layerId, text); },
    onCommitTextEdit(layerId, boxId, text) { return commitTextEdit(layerId, boxId, text); },
    onCancelTextEdit(layerId, boxId) { cancelTextEdit(layerId, boxId); },
    onCommitTextContent(id, text) { return withHistory('改文字', () => commitTextContent(id, text)); },
    onSelectBox(layerId, boxId, additive, keep) { return selectBox(boxId, !!additive, !!keep); },
    onSelectBoxes(ids, additive) { return selectBoxes(ids, !!additive); },
    onBoxGestureStart(layerId, boxId) { return beginBoxGesture(layerId, boxId); },
    onBoxGestureUpdate(patch) { return updateBoxGesture(patch); },
    onBoxGestureEnd(cancel) { endBoxGesture(!!cancel); },
    onNudgeSelected(dx, dy) { return nudgeSelectedBoxes(dx, dy); },
    onDeleteSelected() { return deleteSelectedBoxes(); },
    onDuplicateBox(layerId, boxId) { return withHistory('复制文本框', () => duplicateBox(layerId, boxId)); },
    onCenterSelectedBox(axis) { return centerSelectedBox(axis); },
    /* 光照动画（F5）：预览开关与导出 */
    onLightAnim(cfg) { applyLightAnim(cfg || {}); },
    onExportLightAnim() { return exportLightAnim(); },
    onTextStats() { return textStats(); },
    /* 缩略图同步补烘：layer-thumb 发现某框的烘焙位图落后于它的 rect 时调用。
     * 只重烘、不写历史、**不调 sync()**（避免 sync → 缩略图 → 再烘的循环，见 03 分册 §9）。
     * 返回最新位图；正在烘（重入）时返回 null，调用方按"暂无像素"处理。 */
    onSyncBoxBake(layerId, boxId) { return syncBoxBake(layerId, boxId); },

    /* ---- 快照（数据层见 js/history-store.js；本文件不写 localStorage） ---- */
    onSaveSnapshot() {
      if (!NS.historyStore) { NS.ui.toast('快照数据层未加载，无法保存', 'err'); return; }
      const defaultName = '快照 ' + (snapshotItems.length + 1);
      NS.ui.openSnapshotNameModal(defaultName, (name) => {
        saveSnapshotFlow(name).catch(err => {
          NS.ui.toast('保存快照失败：' + ((err && (err.msg || err.message)) || err), 'err');
        });
      });
    },

    onApplySnapshot(id) {
      applySnapshotFlow(id).catch(err => {
        NS.ui.toast('应用快照失败：' + ((err && (err.msg || err.message)) || err), 'err');
      });
    },

    onSelectSnapshot(id) {
      refreshSnapshotUi(id).catch(() => {});
    },

    onDeleteSnapshot(id) {
      const item = snapshotItems.find(s => s.id === id);
      const msg = (MSG.deleteConfirm ? MSG.deleteConfirm((item && item.name) || id)
        : '删除快照「' + ((item && item.name) || id) + '」？此操作不可撤销，建议先导出。');
      let yes = true;
      try { yes = typeof confirm === 'function' ? confirm(msg) : true; } catch (e) { yes = false; }
      if (!yes) return;
      deleteSnapshotFlow(id).catch(err => {
        NS.ui.toast('删除快照失败：' + ((err && (err.msg || err.message)) || err), 'err');
      });
    },

    onClearSnapshots() {
      if (!snapshotItems.length) { NS.ui.toast('快照库为空', 'warn'); return; }
      let ans = null;
      try {
        ans = typeof prompt === 'function' ? prompt(MSG.clearConfirm || '清空全部快照不可恢复。请输入「清空」确认') : null;
      } catch (e) { ans = null; }
      if (ans !== '清空') { NS.ui.toast('已取消（需输入「清空」确认）', 'warn'); return; }
      clearSnapshotsFlow().catch(err => {
        NS.ui.toast('清空快照库失败：' + ((err && (err.msg || err.message)) || err), 'err');
      });
    },

    onExportSnapshots() {
      exportSnapshotsFlow().catch(err => {
        NS.ui.toast('导出快照库失败：' + ((err && (err.msg || err.message)) || err), 'err');
      });
    },

    /* 导出单条快照包（卡片 ⋮ → 导出包） */
    onExportSnapshotPackage(id) {
      if (!NS.historyStore) return;
      NS.historyStore.exportSnapshot(id, { embed: false }).then(pkg => {
        if (pkg) NS.ui.toast('已导出快照包：' + ((pkg.snapshot && pkg.snapshot.name) || ''), 'ok');
      }).catch(err => {
        NS.ui.toast('导出快照包失败：' + ((err && (err.msg || err.message)) || err), 'err');
      });
    },

    /* 项目台账（顶栏选择器 / 新建 / 导出快照包） */
    onSwitchProject(id) { switchProjectFlow(id).catch(() => {}); },
    onCreateProject() { createProjectFlow().catch(() => {}); },
    onExportProjectPackage() { exportProjectPackageFlow().catch(() => {}); },

    /* 快照卡片 ⋮ 菜单：rename / note / tags / pin / export / delete */
    onSnapshotMenu(id, action) {
      const item = snapshotItems.find(s => s.id === id) || {};
      if (action === 'rename') {
        let name = null;
        try { name = typeof prompt === 'function' ? prompt('快照名称', item.name || '') : null; } catch (e) { name = null; }
        if (name == null || !String(name).trim()) return;
        NS.historyStore.updateSnapshot(id, { name: String(name).trim() }).then(() => {
          NS.ui.toast('已重命名快照', 'ok');
          refreshSnapshotUi(id).catch(() => {});
        }).catch(err => NS.ui.toast('重命名失败：' + ((err && (err.msg || err.message)) || err), 'err'));
      } else if (action === 'note') {
        let note = null;
        try { note = typeof prompt === 'function' ? prompt('快照备注', item.note || '') : null; } catch (e) { note = null; }
        if (note == null) return;
        NS.historyStore.updateSnapshot(id, { note: String(note) }).then(() => {
          NS.ui.toast('已更新备注', 'ok');
          refreshSnapshotUi(id).catch(() => {});
        }).catch(err => NS.ui.toast('更新备注失败：' + ((err && (err.msg || err.message)) || err), 'err'));
      } else if (action === 'tags') {
        let tags = null;
        try { tags = typeof prompt === 'function' ? prompt('标签（逗号分隔）', (item.tags || []).join(',')) : null; } catch (e) { tags = null; }
        if (tags == null) return;
        const arr = String(tags).split(/[,，]/).map(s => s.trim()).filter(Boolean);
        NS.historyStore.updateSnapshot(id, { tags: arr }).then(() => {
          NS.ui.toast('已更新标签', 'ok');
          refreshSnapshotUi(id).catch(() => {});
        }).catch(err => NS.ui.toast('更新标签失败：' + ((err && (err.msg || err.message)) || err), 'err'));
      } else if (action === 'pin') {
        NS.historyStore.updateSnapshot(id, { pinned: !item.pinned }).then(() => {
          NS.ui.toast(item.pinned ? '已取消置顶' : '已置顶', 'ok');
          refreshSnapshotUi(id).catch(() => {});
        }).catch(err => NS.ui.toast('置顶失败：' + ((err && (err.msg || err.message)) || err), 'err'));
      } else if (action === 'export') {
        handlers.onExportSnapshotPackage(id);
      } else if (action === 'delete') {
        handlers.onDeleteSnapshot(id);
      }
    },

    onImportSnapshots(file) {
      importSnapshotsFlow(file).catch(err => {
        NS.ui.toast('导入快照失败：' + ((err && (err.msg || err.message)) || err), 'err');
      });
    },

    onRunSelfCheck() {
      const d = NS.renderer.diagnose();
      const stats = NS.renderer.readStats();
      const parts = [];
      parts.push(d.shaderLog ? '着色器自检失败：' + d.shaderLog : '着色器编译/链接正常');
      parts.push(stats ? `可见像素 ${stats.visible}` : '画布统计不可用（渲染未就绪）');
      if (d.textPass) parts.push('文本 Pass ' + d.textPass);
      if (d.caps) {
        parts.push(`GPU：纹理单元 ${d.caps.textureUnits}`
          + ` · 片元 vector ${d.caps.fragVecs}`
          + ` · ${d.caps.webgl2 ? 'WebGL2' : 'WebGL1'}`
          + (d.caps.contextLost ? ' · 上下文已丢失' : ''));
      }
      const msg = parts.join(' · ');
      NS.ui.appendLog(msg);
      NS.ui.toast(d.shaderLog ? '自检未通过：' + d.shaderLog : '渲染自检通过', d.shaderLog ? 'err' : 'ok');
    },

    onZoom: {
      in() { NS.renderer.zoomBy(1.25); },
      out() { NS.renderer.zoomBy(1 / 1.25); },
      fit() { NS.renderer.fit(); },
    },
  };

  /* ================= 启动 ================= */

  let rendererReady = false;

  /* 启动所需模块清单：名字 → 判定函数（返回 true 表示可用）。
   * 任何一条为 false 都说明对应 <script> 没加载成功（路径错 / file:// 被拦 / 语法错误中断后续），
   * 此时不能继续裸调 NS.x.init，否则只会得到 `Cannot read properties of undefined (reading 'init')`。 */
  function moduleSpec() {
    return [
      ['ui', () => !!(NS.ui && typeof NS.ui.init === 'function')], 'js/ui.js',
      ['ai', () => !!(NS.ai && typeof NS.ai.init === 'function')], 'js/ai.js',
      ['renderer', () => !!(NS.renderer && typeof NS.renderer.init === 'function')], 'js/renderer.js',
      ['shader', () => !!(NS.shader && typeof NS.shader.createUniforms === 'function')], 'js/shader.js',
      ['materials', () => !!(NS.materials && NS.materials.PRESETS)], 'js/materials.js',
      ['lighting', () => !!(NS.lighting && typeof NS.lighting.fillDirFrom === 'function')], 'js/lighting.js',
      ['textLayers', () => !!(NS.textLayers && typeof NS.textLayers.serialize === 'function')], 'js/text-layers.js',
      ['textBake', () => !!(NS.textBake && typeof NS.textBake.compositeAtlas === 'function')], 'js/text-bake.js',
      ['layerFrame', () => !!(NS.layerFrame && typeof NS.layerFrame.frameRect === 'function')], 'js/layer-frame.js',
      ['viewModel', () => !!(NS.viewModel && typeof NS.viewModel.forExport === 'function')], 'js/view-model.js',
      ['exporter', () => !!(NS.exporter && typeof NS.exporter.exportPng === 'function')], 'js/exporter.js',
      ['help', () => !!(NS.help && NS.helpContent && NS.helpContent.MODULES)], 'js/help.js',
      ['helpContent', () => !!(NS.helpContent && NS.helpContent.MODULES && NS.helpContent.get)], 'js/help-content.js',
      ['scheduler', () => !!(NS.scheduler && typeof NS.scheduler.mark === 'function')], 'js/frame-scheduler.js',
      ['rebake', () => !!(NS.rebake && typeof NS.rebake.schedule === 'function')], 'js/rebake.js',
      ['perf', () => !!(NS.perf && typeof NS.perf.snapshot === 'function')], 'js/perf-hud.js',
      ['palettes', () => !!NS.palettes], 'js/palettes.js',
      ['colorize', () => !!(NS.colorize && typeof NS.colorize.colorize === 'function')], 'js/colorize.js',
      /* 数据库/快照数据层（04 册 §2.1/§2.5）：启动前检查，缺任何一个都直接"启动中止"，
       * 免得在保存快照的时候才发现 NS.dbClient 不存在、把用户的操作丢掉。 */
      ['sha256', () => !!(NS.sha256 && typeof NS.sha256.hex === 'function')], 'js/sha256.js',
      ['snapshotDoc', () => !!(NS.snapshotDoc && typeof NS.snapshotDoc.upgradeDoc === 'function')], 'js/snapshot-doc.js',
      ['dbClient', () => !!(NS.dbClient && typeof NS.dbClient.init === 'function')], 'js/db-client.js',
      /* 快照库前端数据层（保存/还原/迁移/导入导出都经它；缺了快照面板只能只读） */
      ['historyStore', () => !!(NS.historyStore && typeof NS.historyStore.init === 'function')], 'js/history-store.js',
      /* P3：素材 Blob 缓存（64MB LRU）；缺了只影响快照里的原图显示，不影响保存 */
      ['imageCache', () => !!(NS.imageCache && typeof NS.imageCache.get === 'function')], 'js/image-cache.js',
    ];
  }

  /* 返回 { ok, missing: [{ name, file }], broken: [...NS 存在但导出缺失] } */
  function checkModules() {
    const list = moduleSpec();
    const missing = [];
    const broken = [];
    for (let i = 0; i < list.length; i += 2) {
      const name = list[i][0];
      const test = list[i][1];
      const file = list[i + 1];
      if (!NS[name]) { missing.push({ name, file }); continue; }
      let good = false;
      try { good = !!test(); } catch (e) { good = false; }
      if (!good) broken.push({ name, file });
    }
    const pixi = !!window.PIXI;
    return {
      ok: missing.length === 0 && broken.length === 0 && pixi,
      missing, broken, pixi,
    };
  }

  function describeModuleProblem(rep) {
    const parts = [];
    if (!rep.pixi) parts.push('vendor/pixi-7.4.2.min.js');
    rep.missing.forEach(m => parts.push(`${m.file}（NS.${m.name} 未定义）`));
    rep.broken.forEach(m => parts.push(`${m.file}（NS.${m.name} 已存在但导出不完整）`));
    return parts.join('、');
  }

  /* 统一致命错误出口：控制台留原始异常 + 状态栏/日志/toast 三处可见 */
  function fatal(title, err) {
    const detail = err && err.message ? err.message : String(err);
    const code = err && err.code ? ` [${err.code}]` : '';
    if (typeof console !== 'undefined') console.error('[boot] ' + title + code, err);
    try { NS.ui && NS.ui.appendLog && NS.ui.appendLog(title + '：' + detail); } catch (e) { /* 忽略 */ }
    try { NS.ui && NS.ui.setStatus && NS.ui.setStatus(title + '：' + detail); } catch (e) { /* 忽略 */ }
    try { NS.ui && NS.ui.toast && NS.ui.toast(title + '：' + detail, true); } catch (e) { /* 忽略 */ }
  }

  function boot() {
    if (!NS.ui || typeof NS.ui.init !== 'function') {
      /* ui 自身缺失：连 toast 都没有，只能写 DOM 与 console */
      const msg = 'JS 模块加载失败：' + describeModuleProblem(checkModules())
        + '。请确认用浏览器直接打开 index.html，且 js/ 与 vendor/ 目录完整。';
      if (typeof console !== 'undefined') console.error('[boot] ' + msg);
      const box = document.getElementById('boot-error');
      if (box) { box.hidden = false; box.textContent = msg; }
      return;
    }

    const rep = checkModules();
    if (!rep.ok) {
      fatal('启动中止：模块加载失败', new Error(describeModuleProblem(rep)
        + '。常见原因：直接用浏览器打开本地 index.html 时部分环境拦截 file:// 下的脚本，'
        + '或 js/ 目录文件缺失；建议用本地静态服务器打开，或核对上述文件是否存在'));
      return;
    }

    try {
      NS.ui.init(state, handlers);
      NS.ai.init(state, handlers);
      if (NS.materialLibrary && typeof NS.materialLibrary.init === 'function') {
        NS.materialLibrary.init(handlers);
      }
      if (NS.patternOverlay && typeof NS.patternOverlay.init === 'function') {
        NS.patternOverlay.init({ getState: () => state, handlers, worldTransform: patternWorldTransform });
      }
    } catch (err) {
      fatal('界面初始化失败', err);
      return;
    }
    /* 快照数据层：探测后端 → 旧 localStorage 快照迁移 → 列表刷新（异步，不阻塞渲染初始化） */
    initSnapshotStore();
    NS.ui.setStatus('正在初始化 PixiJS 渲染器…');
    try {
      NS.renderer.init(document.getElementById('canvas-wrap'));
    } catch (err) {
      /* 这里只剩三种真实原因：Pixi 未加载 / WebGL 不可用 / 渲染器内部异常，文案随 code 区分 */
      if (err && err.code === 'NO_PIXI') fatal('PixiJS 未加载', err);
      else if (err && err.code === 'NO_WEBGL') fatal('渲染器无法创建（WebGL 不可用）', err);
      else if (err && err.code === 'NO_SHADER') fatal('着色器模块未加载', err);
      else if (err && err.code === 'NO_WRAP') fatal('画布容器缺失', err);
      else fatal('PixiJS 初始化失败', err);
      return;
    }
    rendererReady = true;
    /* 调度器接线（2026-12-07）：REBAKE 阶段的真正实现 = 合并烘焙 + 一次重合成 */
    bindScheduler();
    if (NS.rebake) NS.rebake.setImpl(rebakeFlush);
    /* 文本 LUT 必须在渲染器创建后立刻上传一次：textFilter 的 uRegionLut 初始值是
     * PIXI.Texture.WHITE 占位纹理，若不上传，flatLutFetch 取到的色带全是白色 ——
     * 表现为「除平涂外所有文本材质都变白」（2026-12-03 修复）。 */
    try { applyRegionTextures(); } catch (e) { console.warn('[文本 LUT] 初始化上传失败：', e); }
    // 视图缩放变化时重算边缘抗锯齿宽度（sync 含底座 uniform）
    NS.renderer.onViewChange = () => {
      sync();
      /* 缩放跨档时抬升图集分辨率（抗栅格化，防抖 250ms，2026-12-03） */
      scheduleAtlasResCheck();
    };
    // 画布取点分流（填色/区域选中）+ 悬浮高亮
    NS.renderer.onPick = handlers.onCanvasPick;
    /* 右键临时吸管（填色态）：renderer 只把事件转成坐标回调，不判断业务 */
    NS.renderer.onContextMenu = handlers.onCanvasContextMenu;
    NS.renderer.onHover = handlers.onHover;
    // 图层交互：滚轮缩放当前图层 / 左键拖拽移动当前图层 / 相机适配取景
    NS.renderer.onLayerZoom = zoomLayersAt;
    NS.renderer.onLayerDrag = dragLayers;
    NS.renderer.onLayerDragEnd = endTextDrag;
    NS.renderer.onOverlayPointerDown = onOverlayPointerDown;
    NS.renderer.extentProvider = layerExtent;
    /* 图层缩略图的几何端口：取景盒只在这里算（js/layer-frame.js），renderer 只提供 extentOf 原语。
     * worldTransform 必须与渲染 / 命中 / 导线框用的同一份（patternWorldTransform）。 */
    NS.layerFrameCtx = {
      extentOf: (t, r) => NS.renderer.extentOf(t, r),
      worldTransform: patternWorldTransform,
    };
    /* 光照来源注入（S2-3）：tick 每帧从 state.light 取方向，与图案层 syncUniforms 同一函数 */
    NS.renderer.setLightProvider(lightProviderCtx);
    /* uTime 只在真正影响画面时推进：全息材质 hueSpeed>0 或光照动画播放中。
     * 默认金属材质下它恒为 0，每帧写 uTime 会强制所有图案槽重建 uniform 缓冲。 */
    if (NS.renderer.setTimeNeedsProvider) {
      NS.renderer.setTimeNeedsProvider(() => (state.mat && state.mat.hueShiftSpeed > 0) || animClock > 0);
    }
    initShortcuts();
    NS.ui.resetAll();
    addPattern(NS.sampleSvg, '内置示例.svg', 'local-upload');
    /* 图案就绪后再对齐一次 LUT（INHERIT 槽 = 当前图案材质，文本「跟随」依赖它） */
    try { applyRegionTextures(); } catch (e) { console.warn('[文本 LUT] 首帧上传失败：', e); }
    /* 项目台账：启动时若已拿到项目 current，等渲染器就绪再还原（覆盖示例图案） */
    applyPendingProjectRestore();
    updateConnState();
  }

  // 全局脚本错误报告（帮助诊断，避免静默失败）
  let errorReported = false;
  window.addEventListener('error', e => {
    if (!e.message || e.target !== window) return; // 过滤资源加载事件
    if (errorReported) return;
    errorReported = true;
    setTimeout(() => {
      NS.ui.toast('脚本错误：' + e.message + '（请按 F12 查看控制台详情）', true);
      NS.ui.setStatus('脚本错误：' + e.message);
    }, 120);
  });

  history = NS.history.create({
    limit: 30,
    maxBytes: 4 * 1024 * 1024,
    capture: captureHistorySnapshot,
    restore: restoreHistorySnapshot,
  });
  /* 自动存稿触发点：history 每次真正提交 / record 一条后，3000ms 防抖写 kind='autosave'
   * （spec-02 §3.2）。包装而不是逐处插桩，避免漏掉拖拽提交、文字提交等直接调 commit 的路径。 */
  (function hookAutosave() {
    if (!history || !NS.historyStore) return;
    const rawCommit = history.commit.bind(history);
    history.commit = function (opts) {
      const changed = rawCommit(opts);
      if (changed) onHistoryCommit();
      return changed;
    };
    const rawRecord = history.record.bind(history);
    if (typeof rawRecord === 'function') {
      history.record = function (label, before) {
        const changed = rawRecord(label, before);
        if (changed) onHistoryCommit();
        return changed;
      };
    }
  })();
  /* 关闭标签页：取消防抖并立即存一次（sendBeacon / keepalive） */
  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('beforeunload', function () {
      try { if (NS.historyStore && NS.historyStore.beforeUnload) NS.historyStore.beforeUnload(); } catch (e) { /* 尽力 */ }
    });
  }
  /* 连接状态变化 → 顶栏角标（已连接 / 离线·本地暂存 N / 空间不足） */
  if (NS.dbClient && typeof NS.dbClient.onChange === 'function') {
    try { NS.dbClient.onChange(function (s) { updateConnState(s || {}); }); } catch (e) { /* 忽略 */ }
  }

  /* 相机变化 → 参数浮窗重新贴到框旁边（renderer 内部已节流 60ms）。
   * 注册在这里而不是 tick 里，是因为相机由 renderer 自己维护。 */
  if (NS.renderer && NS.renderer.setCameraChangeCallback) {
    NS.renderer.setCameraChangeCallback(() => {
      if (NS.textFloatPanel && NS.textFloatPanel.isOpen()) {
        NS.textFloatPanel.reposition(state);
      }
    });
  }

  /* 诊断出口（F12 / 自动化冒烟用；只读视图，不参与业务） */
  NS.debug = {
    get state() { return state; },
    /* 文本裁切自检（2026-12-07）：回答"为什么文字在底座外看不见"。
     * 控制台执行 Badge.debug.textClipReport()，返回：
     *   boxExtent    文本内容包围盒（画布 UV，可越出 0..1）
     *   viewRect     当前相机可见的画布 UV 范围
     *   outside      包围盒越出 [0,1] 的部分（>0 说明 atlas 域装不下）
     *   clipped      按画布边界判定会被裁掉的像素比例（0..1）
     *   baseOn       底座是否参与裁切（文本 Pass 本不应受影响） */
    textClipReport() {
      const te = textExtentRect();
      const vu = NS.renderer && NS.renderer.getViewUniforms ? NS.renderer.getViewUniforms() : null;
      const viewRect = (vu && NS.textExtent) ? NS.textExtent.viewRect(vu.scale, vu.offset) : null;
      const box = te ? [te.x0, te.y0, te.x1, te.y1] : null;
      const outside = box ? [
        Math.max(0, -box[0]), Math.max(0, -box[1]),
        Math.max(0, box[2] - 1), Math.max(0, box[3] - 1),
      ] : null;
      let clipped = 0;
      if (box) {
        const w = Math.max(1e-6, box[2] - box[0]);
        const h = Math.max(1e-6, box[3] - box[1]);
        const iw = Math.max(0, Math.min(1, box[2]) - Math.max(0, box[0]));
        const ih = Math.max(0, Math.min(1, box[3]) - Math.max(0, box[1]));
        clipped = 1 - (iw * ih) / (w * h);
      }
      return {
        boxExtent: box, viewRect, outside, clippedPct: Math.round(clipped * 100),
        baseOn: !!(state.base && state.base.enabled),
        clipMode: state.clipMode, textFitExtent: state.textFitExtent !== false,
        textLayers: (state.textLayers || []).length,
      };
    },

    /**
     * 文本渲染自检（2026-12-07 v2）：回答「画布上为什么看不到字」。
     * 控制台执行 Badge.debug.textRenderReport()。
     *
     * 按「像素会不会被画出来」的顺序逐项检查：
     *   layers     可见文本层数（0 → 没有东西可画）
     *   uTextOn    Pass 总开关（0 → sprite 被 applyVisibility 隐藏）
     *   atlas      图集是否有内容（alphaCount=0 → 位图没写进去）
     *   sprite     textSprite 是否存在且 visible
     *   uniform    uTextUvScale/uTextUvOffset（必须为 1/size 与 0/0）
     *   camera     uViewScale/uViewOffset 与文本包围盒映射后的屏幕位置
     *   verdict    一句话结论（哪一步断了）
     */
    textRenderReport() {
      const R = NS.renderer || {};
      const u = R.textUniforms || {};
      const atlas = state.textAtlas;
      const layers = (state.textLayers || []).filter(l => l && l.visible !== false);
      const sprite = R.textSpriteInfo ? R.textSpriteInfo() : null;
      const clip = this.textClipReport();
      const bad = [];
      /* 逐层逐框的位图状态：画布无字最常见的根因是 boxBaked 里没有该框的位图 */
      const baked = [];
      for (const l of (state.textLayers || [])) {
        for (const b of (l.boxes || [])) {
          const bm = state.boxBaked && state.boxBaked[l.id + ':' + b.id];
          baked.push({
            box: l.id + ':' + b.id,
            layerVisible: l.visible !== false,
            boxVisible: b && b.visible !== false,
            hasBitmap: !!(bm && bm.pixels),
            bmSize: bm ? bm.w + 'x' + bm.h : null,
            coverage: bm ? bm.coverage : null,
            content: b ? String(b.content || '').slice(0, 12) : '',
            rect: b && b.rect ? [b.rect.x, b.rect.y, b.rect.w, b.rect.h].map(v => Math.round(v * 1000) / 1000) : null,
          });
        }
      }
      if (!layers.length) bad.push('没有可见文本层');
      if (!(u.uTextOn > 0.5)) bad.push('uTextOn=0（文本 Pass 被关闭，sprite 会隐藏）');
      if (!atlas || !(atlas.alphaCount > 0)) bad.push('atlas 为空或无像素（alphaCount=' + (atlas ? atlas.alphaCount : 'null') + '）');
      if (!(state.textLayers || []).length) bad.push('state.textLayers 为空');
      else {
        const noBm = baked.filter(x => !x.hasBitmap);
        if (noBm.length === baked.length && baked.length) bad.push('所有框都缺少烘焙位图（boxBaked 为空 → 图集必然全空）');
        else if (noBm.length) bad.push(noBm.length + ' 个框缺少烘焙位图');
        const noRect = baked.filter(x => !x.rect || !(x.rect[2] > 0) || !(x.rect[3] > 0));
        if (noRect.length) bad.push(noRect.length + ' 个框 rect 尺寸为 0');
      }
      if (sprite && !sprite.exists) bad.push('textSprite 不存在（渲染器未创建文本 Pass）');
      else if (sprite && !sprite.visible) bad.push('textSprite.visible=false（被 applyVisibility 隐藏）');
      if (sprite && sprite.exists && (sprite.w < 8 || sprite.h < 8)) bad.push('textSprite 尺寸异常 ' + sprite.w + 'x' + sprite.h);
      if (u.uTextUvScale && (Math.abs(u.uTextUvScale[0] - 1) > 1e-6 || Math.abs(u.uTextUvScale[1] - 1) > 1e-6)) {
        bad.push('uTextUvScale 非单位值（atlas 域被扩张）');
      }
      if (clip.clippedPct > 0) bad.push('文本包围盒有 ' + clip.clippedPct + '% 落在画布 0..1 之外');
      return {
        layers: layers.length,
        baked,
        uTextOn: u.uTextOn,
        atlas: atlas ? { res: atlas.res, count: atlas.count, alphaCount: atlas.alphaCount } : null,
        sprite,
        uniform: {
          uTextUvScale: u.uTextUvScale || null,
          uTextUvOffset: u.uTextUvOffset || null,
          uTextTexSize: u.uTextTexSize,
        },
        camera: clip.viewRect,
        boxExtent: clip.boxExtent,
        verdict: bad.length ? bad : ['OK：各项都正常；若仍看不见，检查文本颜色与底板是否同色'],
      };
    },
    get baked() { return state.boxBaked; },
    get atlas() { return state.textAtlas; },
    get textUniforms() { return NS.renderer && NS.renderer.textUniforms; },
    /* 图层缩略图取景用的渲染态快照（与 sync() 里下发给渲染器的可见性同一口径） */
    get renderState() { return renderStateSnapshot(); },
    /* 统一刷新入口（回归脚本/控制台用）：立即重同步 uniform，不必等 ticker */
    syncFrameUniforms() {
      if (NS.renderer && NS.renderer.syncFrameUniforms) NS.renderer.syncFrameUniforms(animClock > 0 ? animClock : undefined);
      return true;
    },
    /* 填色/吸管只读调试面（测试与自动化冒烟用） */
    pickFillTarget,
    uvToRegionId,
    fillToolActive,
    fillAutoEditedIds,
    fillAutoBase,
    fillSigMatches,
    historyStacks: () => (history ? history._stacks() : null),
    /* 撤销栈顶 entry（测试/排障用：确认「导入图案」「删除图案」真的入栈） */
    undoPeek: () => (history ? history.peek() : null),
  };

  /* 回归脚本 / 控制台使用的公开面：与模块内部同名，供 scripts/text-light-regression.mjs 调用。
   * 只暴露「已经存在且安全」的入口，不新增业务路径。 */
  NS.handlers = handlers;
  NS.applyParam = applyParam;
  /* 快照文档的采集 / 还原（纯函数面：P3 项目切换可直接复用，不读网络、不弹窗） */
  NS.captureProjectDoc = captureProjectDoc;
  NS.restoreProjectDoc = restoreProjectDoc;
  /* 保存前预校验（纯函数，不读写网络）：测试要能直接断言「哪种文档被拒存」 */
  NS.validateSnapshotDoc = validateSnapshotDoc;
  NS.lightDirFromPointer = (px, py) => NS.lighting.lightDirFromPointer(px, py);
  NS.exportExtent = exportExtent;
  /* 导出配方与相机模型的只读出口（回归脚本 / 控制台用） */
  NS.exportJob = exportJob;
  NS.viewModelFor = viewModelFor;
  NS.exportFlags = exportFlags;
  NS.litDebug = { lightProviderCtx, textNeedsLocate };
  /* 只读状态访问（启动诊断浮层 / 控制台排查用） */
  NS.getState = () => state;
  NS.layerExtent = layerExtent;
  /* 启动诊断：控制台可 `Badge.boot.checkModules()` 自查哪个脚本没加载 */
  NS.boot = { checkModules, describeModuleProblem };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
