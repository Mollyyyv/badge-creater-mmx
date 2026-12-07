/*!
 * shader.js — 自定义着色器组装与 uniform 同步（PixiJS v7 Filter 版）
 * 顶点着色器：硬编码写死（不外部加载），复刻 PixiJS 默认滤镜顶点着色器。
 * 片元着色器：从页面内 <script type="x-shader/x-fragment" id="badge-fragment-shader"> 同步读取，
 *             禁止 fetch 远程加载，规避加载时序问题。
 * 约束：片元首行强制 `precision mediump float;`（本模块剥离该行交给 PixiJS 自动补全，避免重复）；
 *       着色器编译日志在 selfCheck() 中捕获并打印。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  /* 顶点着色器（硬编码）。aVertexPosition 为 0..1 单位四边形，vTextureCoord 覆盖输入纹理 0..1 */
  const VERTEX_SRC = `
attribute vec2 aVertexPosition;
uniform mat3 projectionMatrix;
uniform vec4 inputSize;
uniform vec4 outputFrame;
varying vec2 vTextureCoord;

void main(void) {
  vec2 position = aVertexPosition * max(outputFrame.zw, vec2(0.0)) + outputFrame.xy;
  gl_Position = vec4((projectionMatrix * vec3(position, 1.0)).xy, 0.0, 1.0);
  vTextureCoord = aVertexPosition * (outputFrame.zw * inputSize.zw);
}`;

  /* 从页面内同步读取片元着色器源码（含首行 precision） */
  function readFragmentSrc() {
    const el = document.getElementById('badge-fragment-shader');
    if (!el) throw new Error('缺少 <script type="x-shader/x-fragment" id="badge-fragment-shader">');
    return (el.textContent || '').replace(/^\uFEFF/, '').trim();
  }

  /**
   * 读取**文本层独立片元**源码（2026-12-03 v2 解耦）。
   *
   * 文本层不再复用图案层的片元：它不采样 SDF、不算高度、不做光照，
   * 只做「特征色径向渐变 + 合成」。独立源码也让两层的纹理单元各归各的
   * （合一时代码声明了 9 个 sampler，超过 WebGL1 保证的 8 个）。
   */
  function readTextFragmentSrc() {
    const el = document.getElementById('text-fragment-shader');
    if (!el) throw new Error('缺少 <script type="x-shader/x-fragment" id="text-fragment-shader">');
    return (el.textContent || '').replace(/^\uFEFF/, '').trim();
  }

  /**
   * 文本层 uniform 组（与 #text-fragment-shader 的声明逐项对应）。
   * 必须在创建 Filter 前一次性预声明全部键，保证 UniformGroup 同步签名稳定。
   */
  function createTextUniforms() {
    return {
      uTextTex: null,
      uTextColorTex: null,
      uTextMatIdTex: null,
      uColorLut: null,
      uTextOn: 0,
      uMatOn: 1,
      uStrokeHalfPx: 12,
      uGradStrength: 1,
      uGradContrast: 1,
      uGradBias: 0,
      uTextDistUv: 0.05,
      /* 文本 atlas 域映射（2026-12-07 v2）：片元里 `textUv = badgeUv * uTextUvScale + uTextUvOffset`。
       * ★ 这两个 uniform 必须在这里初始化为恒等映射：
       *   片元引用了它们，但若从不传值，WebGL 中未设置的 uniform 默认为 **0**，
       *   于是 textUv 恒为 (0,0) —— 所有像素都采样图集左上角那一个点，文字整段不可见。
       *   导出侧曾显式赋值所以正常，画布侧曾因此「画布没字、导出有字」。 */
      uTextUvScale: [1, 1],
      uTextUvOffset: [0, 0],
      uAaPx: 1.3,
      uViewScale: [1, 1],
      uViewOffset: [0, 0],
      uTextShadowOn: 1,
      uTextShadowMaxDist: 48,
      uTextShadowAlpha: 0.55,
      uTextShadowColor: [0.45, 0.45, 0.45],
      uTextShadowOffset: [0, 0],
      uLightDir2: [0, 0],
      uUnlit: 0,
    };
  }

  /* 剥离首行 precision（PixiJS 会在编译时自动补一行，避免重复声明） */
  function stripPrecisionLine(src) {
    return src.replace(/^precision\s+[a-zA-Z]+\s+float\s*;\s*\r?\n/, '');
  }

  /* 强制 PixiJS 使用 WebGL1（GLSL ES 1.00）并设片元默认精度为 mediump。
   * 片元着色器按 GLSL ES 1.00 书写（gl_FragColor / texture2D / attribute / varying），
   * 首行为 precision mediump float;，必须运行在 WebGL1 上下文。 */
  function configurePixi() {
    try {
      if (!window.PIXI) return;
      if (PIXI.settings && PIXI.ENV) {
        PIXI.settings.PREFER_ENV = PIXI.ENV.WEBGL;
      }
      if (PIXI.Program && PIXI.PRECISION) {
        PIXI.Program.defaultFragmentPrecision = PIXI.PRECISION.MEDIUM;
      }
    } catch (e) { /* 忽略 */ }
  }

  /* 预声明全部自定义 uniform 键，保证 PixiJS UniformGroup 同步签名稳定 */
  function createUniforms() {
    return {
      uViewScale: [1, 1],
      uViewOffset: [0, 0],
      uMaskRange: 1, uOuterRange: 1, uSdfSize: 1, uEps: 1.25, uAaPx: 1.3,
      uChamferWidth: 0, uChamferHeight: 0, uChamferFalloff: 0.35,
      uReliefHeight: 0, uReliefSoft: 0, uBaseHeight: 0, uDepthScale: 1.2,
      uPass: 0,
      uPatternUvOff: [0, 0], uPatternUvScale: 1, uPatternRot: [1, 0],
      uBaseUvOff: [0, 0], uBaseUvScale: 1, uBaseRot: [1, 0],
      uBaseClip: 0, uUnlit: 0,
      /* 裁切基准（A 块）：0 = 底座外侧（默认，与改动前逐像素一致）/ 1 = 边框里侧 / 2 = 不裁切 */
      uClipMode: 0, uBaseInnerRange: 1,
      uBaseColor: [1, 1, 1], uAmbient: 0.2, uDiffuse: 0.5, uSpecular: 0.65,
      uShininess: 42, uMetallic: 0.9, uRoughness: 0.2, uIor: 1.0,
      uHoloOn: 0, uHueSpeed: 0, uHoloStrength: 0, uTime: 0,
      /* v1.1 追加项：环境反射 / 碎面 / 火彩 / 假透底。
       * 六者同时为 0 时片元整块跳过 → 黄金/白银/全息幻彩逐像素不变。 */
      uEnvStr: 0, uFacetScale: 0, uFacetTilt: 0, uSparkle: 0, uDispersion: 0, uTransmission: 0,
      /* 「材质优先」开关（状态位，非材质字段）：1 = 导入图案的填充色不再覆盖材质基色 */
      uMatPriority: 0,
      /* 导入图案彩色基色（P0-1）：uAlbedoTex 由 renderer/exporter 注入，uAlbedoOn 开关 */
      uAlbedoOn: 0,
      uTexType: 0, uTexScope: 0, uTexDensity: 10, uTexDepth: 0,
      uTexBlur: 0.35, uTexFalloff: 0.7, uCosA: 1, uSinA: 0,
      uTexCenterPx: [0, 0], uBadgeRadius: 100,
      uLightDir: [0, 0, 1], uLightColor: [1, 1, 1], uFillDir: [0, 0, 1],
      uLightIntensity: 1.4, uAmbientLight: 0.4, uFillIntensity: 0.5,
      uDebug: 0,
      /* 底座图层（uBaseSdfTex 纹理同 uSdfTex 模式：Filter 构造时注入占位） */
      uBaseEnabled: 0,
      uBaseMaskRange: 1, uBaseOuterRange: 1,
      uBaseFillColor: [0.5, 0.38, 0.84],
      uBmBaseColor: [1, 1, 1], uBmAmbient: 0.2, uBmDiffuse: 0.5, uBmSpecular: 0.65,
      uBmShininess: 42, uBmMetallic: 0.9, uBmRoughness: 0.2, uBmIor: 1.0,
      uBmHoloOn: 0, uBmHueSpeed: 0, uBmHoloStrength: 0,
      uBmEnvStr: 0, uBmFacetScale: 0, uBmFacetTilt: 0,
      uBmSparkle: 0, uBmDispersion: 0, uBmTransmission: 0,
      /* 区域填色（uPaintTex 纹理在 renderer/exporter 构造时注入占位）：
       * 开关 + 图案层 UV → 填色贴图 UV 的仿射（区域图固定内容取景） */
      uPaintOn: 0, uPaintUvScale: [1, 1], uPaintUvOffset: [0, 0],
      /* 自动配色跟随材质：1 = 区域 material===0 走 LUT 槽 8（COLORIZE），0 = 走槽 7（INHERIT） */
      uColorizeOn: 0,
      /* 逐区域材质 LUT / 高度 / 选中描边（P1 区域级编辑）：
       * WebGL1 禁止动态索引 uniform 数组，材质预设与区域高度改打包进 LUT 纹理
       * uRegionLut（256×2 RGBA8，renderer/exporter 构造时注入占位白纹理，
       * 像素由 regionize.regionLutPixels 生成）；这里只保留标量缩放 uRegionHeightScale。 */
      uRegionOn: 0,
      uRegionUvScale: [1, 1], uRegionUvOffset: [0, 0],
      uSelectedId: 0, uHoverId: 0,
      uRegionHeightScale: 1,
      /* 线稿材质增强：按墨线典型半宽自动判定（实心 → uLineMode = 0，走原路径） */
      uLineMode: 0, uSlopeCap: 8, uLineMetalFill: 0,
      /* 图层调试视图：0 = 正常，1 = 只底色，2 = 只底座边框，3 = 只图案 */
      uBaseDebug: 0,
      /* 文本图层（uPass = 2）：所有可见层在 CPU 侧合成成**一张** RGBA 图（1 个 sampler），
       * 纹理由 renderer / exporter 注入；uTextOn = 合成图是否就绪 */
      uTextOn: 0,
      /* 文本材质：R 通道距离的 UV 归一化上限 + heightOffset → px@2048 + 颜色图开关 */
      uTextDistUv: 0.05, uTextHeightScale: 24, uTextColorOn: 0, uTextTexSize: 1024,
      uTextNormalKernel: 1.5,
      /* 文本 atlas 域映射（2026-12-07）：badgeUv → textUv。
       * 缺省 (1,0) 表示 atlas 恰好覆盖画布 0..1，与改动前逐位相同；
       * 文本越出画布时由 main 写入非单位映射，使超出部分仍能采样到。 */
      uTextUvScale: [1, 1], uTextUvOffset: [0, 0],
      /* 文本材质总开关（S2-5）：1 = 槽 0/1..6 走材质光照，7 = 平涂；0 = 全部按平涂输出（逃生阀） */
      uTextMatOn: 1,
      uTextShadowOn: 1,
      uTextShadowMaxDist: 48, uTextShadowAlpha: 0.55,
      uTextShadowColor: [0.45, 0.45, 0.45], uTextShadowOffset: [0, 0],
      /* 单框 GPU 预览（uPass = 3）：badge UV → 框局部 UV 的逆仿射 + 框材质/高度/位图边长 */
      uBoxInv: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      uBoxMat: 0, uBoxHeight: 0.2, uBoxPx: 256,
    };
  }

  /**
   * 将 state 同步到 uniform 纯对象（参数均以 2048px 为基准，按当前 SDF 分辨率缩放）
   * @param target 纯对象（PixiJS Filter 的 uniforms 对象）
   * @param st     全局状态
   * @param sdf    sdf.generate 输出
   * @param opts   { aaPx, time } 可选覆盖（默认由 renderer 维护 uTime/uAaPx/uViewScale/uViewOffset）
   */
  function syncUniforms(target, st, sdf, opts = {}) {
    if (!target || !sdf) return;
    const u = target.uniforms || target;
    const res = sdf.res;
    const s = res / 2048;

    u.uMaskRange = sdf.maskRange;
    u.uOuterRange = sdf.outerRange;
    u.uSdfSize = res;
    /* 法线采样步长：适度加大可平滑倒角峰值的高光锯齿（1.25 时细线边缘出现亮噪点） */
    u.uEps = Math.max(2.0, 4.0 * s);
    if (opts.aaPx != null) u.uAaPx = opts.aaPx;
    if (opts.time != null) u.uTime = opts.time;

    const L = st.layers;
    u.uChamferWidth = L.chamferWidth * s;
    u.uChamferHeight = L.chamferHeight * s;
    u.uChamferFalloff = L.chamferFalloff;
    u.uReliefHeight = L.reliefHeight * s;
    u.uReliefSoft = L.reliefSoft * s;
    u.uBaseHeight = L.baseHeight * s;
    u.uDepthScale = L.depthScale;

    /* 材质 / 纹路：opts.mat / opts.tex 覆盖（逐图案作用域），缺省回落 state 全局单例。
     * 底板 Pass 与文本 Pass 不传这两项 → 行为与改动前完全一致。 */
    const M = opts.mat || st.mat;
    u.uBaseColor = M.baseColor.map(v => v / 255);
    u.uAmbient = M.ambient;
    u.uDiffuse = M.diffuse;
    u.uSpecular = M.specular;
    u.uShininess = M.shininess;
    u.uMetallic = M.metallic;
    u.uRoughness = M.roughness;
    u.uIor = M.ior;
    u.uHoloOn = M.hologram ? 1 : 0;
    u.uHueSpeed = M.hueShiftSpeed;
    u.uHoloStrength = M.hologramStrength;
    /* v1.1 追加项（0 时片元整块跳过） */
    u.uEnvStr = M.envStrength || 0;
    u.uFacetScale = M.facetScale || 0;
    u.uFacetTilt = M.facetTilt || 0;
    u.uSparkle = M.sparkle || 0;
    u.uDispersion = M.dispersion || 0;
    u.uTransmission = M.transmission || 0;

    const T = opts.tex || st.tex;
    u.uTexType = T.type;
    u.uTexScope = T.scope;
    u.uTexDensity = T.density;
    u.uTexDepth = T.depth * s;
    u.uTexBlur = T.blur;
    u.uTexFalloff = T.falloff;
    const a = T.angle * Math.PI / 180;
    u.uCosA = Math.cos(a);
    u.uSinA = Math.sin(a);
    u.uTexCenterPx = [(sdf.centerUv[0] - 0.5) * res, (sdf.centerUv[1] - 0.5) * res];
    u.uBadgeRadius = sdf.badgeRadiusPx;

    const dir = NS.lighting.lightDirFromPointer(st.light.px, st.light.py);
    u.uLightDir = dir;
    u.uLightColor = st.light.color;
    u.uLightIntensity = st.light.intensity;
    u.uAmbientLight = st.light.ambient;
    u.uFillDir = NS.lighting.fillDirFrom(dir);
    u.uFillIntensity = st.light.fill;

    u.uDebug = st.debug ? 1 : 0;
    /* 导入图案彩色基色开关：有 albedo 时用图案原色覆盖材质基色 */
    u.uAlbedoOn = (sdf && sdf.albedo) ? 1 : 0;
    /* 材质优先：为 1 时片元把 albedo 覆盖权重乘 0，材质基色不再被图案填充色替换。
     * opts.matPriority 逐图案覆盖（matPriorityOverride），缺省回落全局开关 */
    u.uMatPriority = opts.matPriority != null ? (opts.matPriority ? 1 : 0) : (st.matPriority ? 1 : 0);

    /* 底座图层：仅在真实底座输出就绪时启用（防止占位白纹理 + enabled=1 整屏填充）；
     * 边框材质与图案材质完全独立，从 PRESETS 注入 uBm* 组 */
    const baseOut = opts.base || null;
    u.uBaseEnabled = (st.base && st.base.enabled && baseOut) ? 1 : 0;
    /* 图案 Pass 的底板裁切：底板启用且可见时才裁 */
    u.uBaseClip = (st.base && st.base.enabled && st.baseVisible !== false && baseOut) ? 1 : 0;
    /* 裁切基准：内侧需要内接形场就绪才生效（旧底座输出无 inner → 回退外侧） */
    const cm = st.clipMode || 'solid';
    u.uClipMode = (cm === 'inner' && baseOut && baseOut.inner) ? 1 : (cm === 'none' ? 2 : 0);
    u.uBaseInnerRange = (baseOut && baseOut.inner) ? baseOut.inner.range : 1;
    if (baseOut) {
      u.uBaseMaskRange = baseOut.maskRange;
      u.uBaseOuterRange = baseOut.outerRange;
    }
    if (st.base) {
      u.uBaseFillColor = st.base.fillColor;
      const BM = NS.materials.PRESETS[st.base.borderMaterial] || NS.materials.PRESETS.gold;
      u.uBmBaseColor = BM.baseColor.map(v => v / 255);
      u.uBmAmbient = BM.ambient;
      u.uBmDiffuse = BM.diffuse;
      u.uBmSpecular = BM.specular;
      u.uBmShininess = BM.shininess;
      u.uBmMetallic = BM.metallic;
      u.uBmRoughness = BM.roughness;
      u.uBmIor = BM.ior;
      u.uBmHoloOn = BM.hologram ? 1 : 0;
      u.uBmHueSpeed = BM.hueShiftSpeed;
      u.uBmHoloStrength = BM.hologramStrength;
      u.uBmEnvStr = BM.envStrength || 0;
      u.uBmFacetScale = BM.facetScale || 0;
      u.uBmFacetTilt = BM.facetTilt || 0;
      u.uBmSparkle = BM.sparkle || 0;
      u.uBmDispersion = BM.dispersion || 0;
      u.uBmTransmission = BM.transmission || 0;
    }
    /* 图层独立变换（位置 px@2048 → 徽章 UV；旋转以 cos/sin 传入，避免每像素三角函数）。
     * opts.item 存在时用该图案项覆盖（多图案每项独立 transform） */
    const item = opts.item || null;
    const pt = (item && item.transform) || st.patternTransform || { x: 0, y: 0, scale: 1, rotation: 0 };
    u.uPatternUvOff = [pt.x / 2048, pt.y / 2048];
    u.uPatternUvScale = pt.scale;
    const pr = (pt.rotation || 0) * Math.PI / 180;
    u.uPatternRot = [Math.cos(pr), Math.sin(pr)];

    const bt = st.baseTransform || { x: 0, y: 0, scale: 1.2, rotation: 0 };
    u.uBaseUvOff = [bt.x / 2048, bt.y / 2048];
    u.uBaseUvScale = bt.scale;
    const br = (bt.rotation || 0) * Math.PI / 180;
    u.uBaseRot = [Math.cos(br), Math.sin(br)];


    u.uUnlit = st.unlit ? 1 : 0;
    u.uBaseDebug = st.baseDebug || 0;

    /* 区域填色：填充色贴图已上传（fill.on）才启用；仿射把当前 SDF 取景映射到
     * 区域图固定取景（底座开关/倍率改变 SDF 取景时仍能对齐）。opts.item 覆盖每图案 fill/region */
    const fill = (item && item.fill) || st.fill;
    const region = (item && item.region) || st.region;
    u.uPaintOn = (fill && fill.on && region) ? 1 : 0;
    if (region && sdf.fit && NS.regionFill) {
      const tr = NS.regionFill.uvTransform(sdf, region);
      u.uPaintUvScale = tr.scale;
      u.uPaintUvOffset = tr.offset;
    }

    /* 逐区域材质 / 颜色 / 高度 / 选中描边（P1 区域级编辑）：
     * id 图与颜色覆盖图固定 1024² 内容取景，仿射把图案层内容 UV 映射到区域图 UV。
     * 材质 LUT 值全部来自 NS.materials.PRESETS（不硬编码新数值）；
     * 槽 0 = inherit（片元 slot<0.5 走 matShape 全局路径，不读 LUT），1..6 = 六种预设。 */
    /* R11 门控：regionGraph 为空时关闭所有区域读取，防止 WHITE 占位纹理被解出 slot=255 越界 */
    const regionGraph = (item && item.regionGraph) || st.regionGraph;
    u.uRegionOn = regionGraph ? 1 : 0;
    if (regionGraph && sdf.fit && NS.regionFill) {
      const tr = NS.regionFill.uvTransform(sdf, regionGraph);
      u.uRegionUvScale = tr.scale;
      u.uRegionUvOffset = tr.offset;
    }
    /* 材质预设 / 区域高度已打包进 LUT 纹理 uRegionLut（见 regionize.regionLutPixels），
     * 片元用 texture2D 按动态 UV 采样；这里只需同步高度换算的分辨率缩放 */
    u.uRegionHeightScale = s;
    /* 自动配色跟随材质：仅该图案 fill.auto.syncMat 为真时读 LUT 槽 8（COLORIZE） */
    u.uColorizeOn = (item && item.fill && item.fill.auto && item.fill.auto.syncMat) ? 1 : 0;
    const sel = (item && item.selection) || st.selection || { ids: new Set(), hover: 0 };
    u.uSelectedId = (sel.ids && sel.ids.size === 1) ? Array.from(sel.ids)[0] : 0;
    u.uHoverId = sel.hover || 0;
    /* 线稿材质增强：墨线典型半宽（归一化到 2048 基准）越小 → 越接近线稿。
     * 细线无法在「3D 浮雕高度」与「金属高光」之间两全：高度一旦接近线宽，
     * 法线就接近水平，金属只剩环境色（发黑）。故线稿模式下：
     *  - 图案高度按 uSlopeCap × 到边界距离收敛（边界高度为 0，无断崖）
     *  - 宽化高光 + 斜面金属补光，让每条线都能看到材质 */
    const la = st.lineArt || { enabled: true, boost: 1, relief: 0.35 };
    const stats = sdf.inkStats;
    const hw2048 = stats ? stats.typicalHalfWidth * (2048 / sdf.res) : 2048;
    const thin = 1 - smooth(6, 30, hw2048);
    const mode = la.enabled ? Math.min(1, Math.max(0, thin * la.boost)) : 0;
    u.uLineMode = mode;
    u.uSlopeCap = 8 + (0.22 + 0.5 * la.relief - 8) * mode;
    /* uLineMetalFill 是**所有**材质通路的唯一斜面补光来源：
     * 标量通路 matShape()、LUT 槽 0（matInherit）、LUT 槽 1..6（matRegion）都读它。
     * 禁止在任何调用点硬编码 metalFill 常数 —— 漏掉它会让金属材质
     * （kd = diffuse×(1−metallic) = 0）只剩环境色，表现为「材质效果没了」。
     * 唯一的例外是配色槽 matColorize()：它承载颜色而非材质，固定传 0.0。 */
    u.uLineMetalFill = 0.28 * mode;
  }

  /**
   * 文本图层：返回参与显示的层（按 z 升序），并把「是否有文本」写进 uTextOn。
   * 像素合成由 text-bake.composite 在 CPU 侧完成（材质槽 / 高度已烘进 RGBA 通道），
   * 着色器只需一个 sampler，纹理单元从 15 降到 10（WebGL1 下限 8）。
   * @param u      目标 uniform 对象
   * @param layers 文本图层数组
   * @param baked  { id → { pixels } } 已烘焙位图
   * @returns 参与显示的层（按 z 升序）
   */
  function syncTextLayers(u, layers) {
    const list = (layers || [])
      .filter(l => l && l.visible !== false)
      .slice()
      .sort((a, b) => (a.z || 0) - (b.z || 0));
    if (u) u.uTextOn = list.length ? 1 : 0;
    return list;
  }

  /**
   * 帧级 uniform（唯一写入口，S2-3）：光照方向 / 时间 / 抗锯齿宽度 / 相机。
   * 预览四套过滤器（图案/底板/文本/单框预览）与导出三套过滤器都必须经它写，
   * 否则会出现「文本 Pass 的 uLightDir 停在默认值、拖光照毫无反应」这类漂移。
   * @param {object} u 目标 uniform 对象
   * @param {{lightDir:number[], fillDir:number[], time:number, aaPx:number, viewScale:number[], viewOffset:number[]}} ctx
   * @returns 写入的键清单（便于单测）
   */
  /* 长度为 0 时回落到「正上方光」(0,0,1)，避免归一化出 NaN（NaN 会让整帧变黑） */
  function normalize3(v) {
    const x = Number(v[0]) || 0, y = Number(v[1]) || 0, z = Number(v[2]) || 0;
    const len = Math.sqrt(x * x + y * y + z * z);
    if (!isFinite(len) || len < 1e-6) return [0, 0, 1];
    return [x / len, y / len, z / len];
  }

  /* 向量近似相等：避免每帧把「数值相同的新数组」写进 uniform 触发缓冲重建 */
  function sameVec(a, b, n) {
    if (!a || !b) return false;
    if (a === b) return true;
    if (a.length !== n || b.length !== n) return false;
    for (let i = 0; i < n; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  function frameUniforms(u, ctx) {
    if (!u) return null;
    const c = ctx || {};
    /* 光照方向必须归一化后再进片元：阴影长度公式 lenPx = L·sinT/lz 假设 |L|=1，
     * 强度另由 uniform 表达；归一化缺位会让拖影长度随「强度」漂移。
     *
     * 流畅性优化：只在数值变化时写入。光照方向/相机在旋转拖拽时通常不变，
     * 逐帧无脑覆盖会让每个图案槽（N 个）每帧重建 uniform 缓冲。 */
    if (Array.isArray(c.lightDir) && c.lightDir.length === 3) {
      const d = normalize3(c.lightDir);
      if (!sameVec(u.uLightDir, d, 3)) u.uLightDir = d;
    }
    if (Array.isArray(c.fillDir) && c.fillDir.length === 3) {
      const d = normalize3(c.fillDir);
      if (!sameVec(u.uFillDir, d, 3)) u.uFillDir = d;
    }
    if (typeof c.time === 'number' && isFinite(c.time) && u.uTime !== c.time) u.uTime = c.time;
    if (typeof c.aaPx === 'number' && isFinite(c.aaPx) && u.uAaPx !== c.aaPx) u.uAaPx = c.aaPx;
    if (Array.isArray(c.viewScale) && c.viewScale.length === 2 && !sameVec(u.uViewScale, c.viewScale, 2)) u.uViewScale = c.viewScale;
    if (Array.isArray(c.viewOffset) && c.viewOffset.length === 2 && !sameVec(u.uViewOffset, c.viewOffset, 2)) u.uViewOffset = c.viewOffset;
    return { uLightDir: u.uLightDir, uFillDir: u.uFillDir, uTime: u.uTime, uAaPx: u.uAaPx, uViewScale: u.uViewScale, uViewOffset: u.uViewOffset };
  }

  /* GLSL smoothstep 的 JS 等价（用于 uniform 侧一次性计算） */
  function smooth(a, b, x) {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  }

  /**
   * 文本材质标量（S2-5 契约，纯函数，可 Node 单测）：
   *   uTextMatOn       1 | 0（0 = 全部按平涂，逃生阀）
   *   uTextTexSize     atlas 边长（= 画布 0..1 的密度基准）
   *   uTextNormalKernel 法线差分步长（1.5 @1024，2.0 @2048，4.0 @4096）
   * @param {object} u 目标 uniform 对象
   * @param {{res:number, matOn?:boolean}} o
   * @returns 写入的键清单
   */
  function textMatUniforms(u, o) {
    const opt = o || {};
    if (!u) return null;
    const res = Math.max(1, Number(opt.res) || 2048);
    const kernel = Math.max(1.5, 2.0 * res / 2048);
    u.uTextMatOn = opt.matOn === false ? 0 : 1;
    u.uTextTexSize = res;
    u.uTextNormalKernel = kernel;
    return { uTextMatOn: u.uTextMatOn, uTextTexSize: res, uTextNormalKernel: kernel };
  }

  /* 着色器编译/链接自检：在裸 GL 上编译顶点 + 片元，捕获并打印编译日志 */
  function selfCheck() {
    let gl = null;
    try {
      gl = NS.renderer && NS.renderer.gl;
      if (!gl) {
        const c = document.createElement('canvas');
        gl = c.getContext('webgl') || c.getContext('experimental-webgl');
      }
      if (!gl) return 'GL 上下文不可用';

      function compile(type, src, label) {
        const sh = gl.createShader(type);
        gl.shaderSource(sh, src);
        gl.compileShader(sh);
        const ok = gl.getShaderParameter(sh, gl.COMPILE_STATUS);
        const log = (gl.getShaderInfoLog(sh) || '').trim();
        if (!ok) {
          console.error('[徽章工作台] ' + label + ' 编译失败：\n' + log);
          /* 同步写进「渲染自检日志」面板：普通用户看不到 devtools，日志必须可见 */
          if (NS.ui && NS.ui.appendLog) NS.ui.appendLog(label + ' 编译失败：' + log);
          return { sh, err: label + ' 编译失败：' + log };
        }
        if (log) console.log('[徽章工作台] ' + label + ' 编译日志：' + log);
        return { sh, err: null };
      }

      const vs = compile(gl.VERTEX_SHADER, VERTEX_SRC, '顶点着色器');
      if (vs.err) return vs.err;
      const fs = compile(gl.FRAGMENT_SHADER, readFragmentSrc(), '片元着色器');
      if (fs.err) return fs.err;

      const prog = gl.createProgram();
      gl.attachShader(prog, vs.sh);
      gl.attachShader(prog, fs.sh);
      gl.linkProgram(prog);
      const linked = gl.getProgramParameter(prog, gl.LINK_STATUS);
      const plog = (gl.getProgramInfoLog(prog) || '').trim();
      gl.deleteProgram(prog);
      gl.deleteShader(vs.sh);
      gl.deleteShader(fs.sh);

      if (!linked) {
        console.error('[徽章工作台] 着色器链接失败：\n' + plog);
        if (NS.ui && NS.ui.appendLog) NS.ui.appendLog('着色器链接失败：' + plog);
        return '着色器链接失败：' + plog;
      }
      /* 把真实的设备能力写进日志：纹理单元 / uniform 向量 / 是否 WebGL2。
       * 这类问题（纹理单元不足 → 链接失败）以前只体现为「画布无可见图元」，很难定位 */
      let budget = '';
      try {
        budget = ` · 纹理单元 ${gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS)}`
          + ` · 片元 uniform 向量 ${gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_VECTORS)}`
          + ` · 顶点 uniform 向量 ${gl.getParameter(gl.MAX_VERTEX_UNIFORM_VECTORS)}`
          + ` · ${(window.WebGL2RenderingContext && gl instanceof window.WebGL2RenderingContext) ? 'WebGL2' : 'WebGL1'}`;
        if (NS.ui && NS.ui.appendLog) NS.ui.appendLog('GPU 能力' + budget);
      } catch (e) { /* 忽略 */ }
      console.log('[徽章工作台] 着色器编译/链接成功（顶点 + 片元）' + budget);
      return null;
    } catch (e) {
      return '自检异常：' + e.message;
    }
  }

  /**
   * 同步文本渐变参数（2026-12-03 v2，纯函数，可 Node 单测）。
   *
   * 这些是文本片元**全部**的可调参数：材质表里的 5 个特征色走纹理，
   * 这里只下发「怎么把距离映射成渐变位置」以及逃生阀。
   *
   * @param {object} u 文本 uniform 对象
   * @param {object} o { matOn, halfPx, strength, contrast, bias, unlit, shadow }
   * @returns {object} 写入的键清单
   */
  function syncTextGradientUniforms(u, o) {
    if (!u) return null;
    const opt = o || {};
    const num = (v, d) => (typeof v === 'number' && isFinite(v)) ? v : d;
    /* 细笔画保护：半宽小于 1.5px 时片元会自行回退纯色（见 text-fragment-shader） */
    u.uMatOn = opt.matOn === false ? 0 : 1;
    u.uStrokeHalfPx = Math.max(1, num(opt.halfPx, 12));
    u.uGradStrength = Math.min(4, Math.max(0.25, num(opt.strength, 1)));
    u.uGradContrast = Math.min(2, Math.max(0.5, num(opt.contrast, 1)));
    u.uGradBias = Math.min(0.5, Math.max(-0.5, num(opt.bias, 0)));
    u.uUnlit = opt.unlit ? 1 : 0;
    /* 阴影方向：从主光向派生（阴影落在光源对面） */
    const ld = Array.isArray(opt.lightDir) ? opt.lightDir : [0, 0, 1];
    u.uLightDir2 = [num(ld[0], 0), num(ld[1], 0)];
    return {
      uMatOn: u.uMatOn, uStrokeHalfPx: u.uStrokeHalfPx,
      uGradStrength: u.uGradStrength, uGradContrast: u.uGradContrast,
      uGradBias: u.uGradBias, uUnlit: u.uUnlit, uLightDir2: u.uLightDir2,
    };
  }

  /**
   * 只写悬停高亮（2026-12-07 hover 轻量化）。
   *
   * 为什么需要单独入口：悬停只影响片元的 uHoverId 与覆盖层描边，与材质/纹理/相机全都无关。
   * 原实现 hover 变化时调 sync() → 触发缩略图、重烘、列表重建（见 01-stall-diagnosis R-D），
   * 填色模式下"鼠标划过就卡"。这里只改一个标量。
   *
   * @param id 区域 id（0 = 无悬停）
   * @param renderer 渲染器（取图案 slot 与底座 uniforms）
   */
  function setHoverId(id, renderer) {
    const v = Number(id) || 0;
    const R = renderer || (NS.renderer || null);
    if (!R) return;
    const list = [];
    if (Array.isArray(R.patternSlots)) for (const s of R.patternSlots) if (s && s.filter && s.filter.uniforms) list.push(s.filter.uniforms);
    if (R.baseUniforms) list.push(R.baseUniforms);
    let wrote = 0;
    for (const u of list) {
      if (u.uHoverId === v) continue;
      u.uHoverId = v;
      wrote++;
    }
    /* 让渲染器知道下一帧需要重绘（空闲跳帧策略下不显式请求就不会更新） */
    if (wrote && R.invalidateRender) R.invalidateRender();
    return wrote;
  }

  NS.shader = { VERTEX_SRC, readFragmentSrc, readTextFragmentSrc, createTextUniforms, syncTextGradientUniforms, stripPrecisionLine, configurePixi, createUniforms, syncUniforms, frameUniforms, syncTextLayers, textMatUniforms, selfCheck, setHoverId };
})();
