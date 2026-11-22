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
      uBaseColor: [1, 1, 1], uAmbient: 0.2, uDiffuse: 0.5, uSpecular: 0.65,
      uShininess: 42, uMetallic: 0.9, uRoughness: 0.2, uIor: 1.0,
      uHoloOn: 0, uHueSpeed: 0, uHoloStrength: 0, uTime: 0,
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
      /* 区域填色（uPaintTex 纹理在 renderer/exporter 构造时注入占位）：
       * 开关 + 图案层 UV → 填色贴图 UV 的仿射（区域图固定内容取景） */
      uPaintOn: 0, uPaintUvScale: [1, 1], uPaintUvOffset: [0, 0],
      /* 逐区域材质 LUT / 高度 / 选中描边（P1 区域级编辑）：
       * PixiJS 7 的数组 uniform（uniform vec4 x[N] / uniform float y[N]）走
       * gl.uniform4fv/uniform1fv，只接受扁平序列——嵌套 JS 数组会被 ToNumber 转 NaN，
       * 故这里一律用扁平 Float32Array。uMatLut* = 8×vec4（槽 0 inherit 占位 +
       * 1..6 六种材质预设 + 7 备用）；uRegionHeight = 256×float（按区域 id 索引）。 */
      uRegionOn: 0,
      uRegionUvScale: [1, 1], uRegionUvOffset: [0, 0],
      uSelectedId: 0, uHoverId: 0,
      uMatLutBase: new Float32Array(8 * 4),
      uMatLutP0: new Float32Array(8 * 4),
      uMatLutP1: new Float32Array(8 * 4),
      uMatLutP2: new Float32Array(8 * 4),
      uRegionHeight: new Float32Array(256),
      /* 线稿材质增强：按墨线典型半宽自动判定（实心 → uLineMode = 0，走原路径） */
      uLineMode: 0, uSlopeCap: 8, uLineMetalFill: 0,
      /* 图层调试视图：0 = 正常，1 = 只底色，2 = 只底座边框，3 = 只图案 */
      uBaseDebug: 0,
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

    const M = st.mat;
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

    const T = st.tex;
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

    /* 底座图层：仅在真实底座输出就绪时启用（防止占位白纹理 + enabled=1 整屏填充）；
     * 边框材质与图案材质完全独立，从 PRESETS 注入 uBm* 组 */
    const baseOut = opts.base || null;
    u.uBaseEnabled = (st.base && st.base.enabled && baseOut) ? 1 : 0;
    /* 图案 Pass 的底板裁切：底板启用且可见时才裁 */
    u.uBaseClip = (st.base && st.base.enabled && st.baseVisible !== false && baseOut) ? 1 : 0;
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
    }
    /* 图层独立变换（位置 px@2048 → 徽章 UV；旋转以 cos/sin 传入，避免每像素三角函数） */
    const pt = st.patternTransform || { x: 0, y: 0, scale: 1, rotation: 0 };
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
     * 区域图固定取景（底座开关/倍率改变 SDF 取景时仍能对齐） */
    u.uPaintOn = (st.fill && st.fill.on && st.region) ? 1 : 0;
    if (st.region && sdf.fit && NS.regionFill) {
      const tr = NS.regionFill.uvTransform(sdf, st.region);
      u.uPaintUvScale = tr.scale;
      u.uPaintUvOffset = tr.offset;
    }

    /* 逐区域材质 / 颜色 / 高度 / 选中描边（P1 区域级编辑）：
     * id 图与颜色覆盖图固定 1024² 内容取景，仿射把图案层内容 UV 映射到区域图 UV。
     * 材质 LUT 值全部来自 NS.materials.PRESETS（不硬编码新数值）；
     * 槽 0 = inherit（片元 slot<0.5 走 matShape 全局路径，不读 LUT），1..6 = 六种预设。 */
    /* R11 门控：regionGraph 为空时关闭所有区域读取，防止 WHITE 占位纹理被解出 slot=255 越界 */
    u.uRegionOn = st.regionGraph ? 1 : 0;
    if (st.regionGraph && sdf.fit && NS.regionFill) {
      const tr = NS.regionFill.uvTransform(sdf, st.regionGraph);
      u.uRegionUvScale = tr.scale;
      u.uRegionUvOffset = tr.offset;
    }
    const KEYS = NS.materials.KEYS;
    /* 原地 mutate 扁平数组元素（避免整体重赋值导致 PixiJS 同步签名不一致） */
    for (let i = 0; i < 8; i++) {
      u.uMatLutBase[i * 4] = 0; u.uMatLutBase[i * 4 + 1] = 0;
      u.uMatLutBase[i * 4 + 2] = 0; u.uMatLutBase[i * 4 + 3] = 0;
      u.uMatLutP0[i * 4] = 0; u.uMatLutP0[i * 4 + 1] = 0;
      u.uMatLutP0[i * 4 + 2] = 0; u.uMatLutP0[i * 4 + 3] = 0;
      u.uMatLutP1[i * 4] = 0; u.uMatLutP1[i * 4 + 1] = 0;
      u.uMatLutP1[i * 4 + 2] = 0; u.uMatLutP1[i * 4 + 3] = 0;
      u.uMatLutP2[i * 4] = 0; u.uMatLutP2[i * 4 + 1] = 0;
      u.uMatLutP2[i * 4 + 2] = 0; u.uMatLutP2[i * 4 + 3] = 0;
    }
    for (let i = 0; i < KEYS.length; i++) {
      const m = NS.materials.PRESETS[KEYS[i]];
      const b = m.baseColor;
      const k = (i + 1) * 4;
      u.uMatLutBase[k] = b[0] / 255; u.uMatLutBase[k + 1] = b[1] / 255;
      u.uMatLutBase[k + 2] = b[2] / 255; u.uMatLutBase[k + 3] = 0;
      u.uMatLutP0[k] = m.metallic; u.uMatLutP0[k + 1] = m.roughness;
      u.uMatLutP0[k + 2] = m.shininess; u.uMatLutP0[k + 3] = m.ior;
      u.uMatLutP1[k] = m.ambient; u.uMatLutP1[k + 1] = m.diffuse;
      u.uMatLutP1[k + 2] = m.specular; u.uMatLutP1[k + 3] = m.hologram ? 1 : 0;
      u.uMatLutP2[k] = m.hueShiftSpeed; u.uMatLutP2[k + 1] = m.hologramStrength;
      u.uMatLutP2[k + 2] = 0; u.uMatLutP2[k + 3] = 0;
    }
    u.uRegionHeight.fill(0);
    if (st.regionGraph) {
      for (const r of st.regionGraph.regions) {
        if (r.id < 256) u.uRegionHeight[r.id] = r.heightOffset * s;
      }
    }
    const sel = st.selection || { ids: new Set(), hover: 0 };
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
    u.uLineMetalFill = 0.28 * mode;
  }

  /* GLSL smoothstep 的 JS 等价（用于 uniform 侧一次性计算） */
  function smooth(a, b, x) {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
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
        return '着色器链接失败：' + plog;
      }
      let budget = '';
      try {
        budget = ` · 片元 uniform 向量上限 ${gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_VECTORS)}`;
      } catch (e) { /* 忽略 */ }
      console.log('[徽章工作台] 着色器编译/链接成功（顶点 + 片元）' + budget);
      return null;
    } catch (e) {
      return '自检异常：' + e.message;
    }
  }

  NS.shader = { VERTEX_SRC, readFragmentSrc, stripPrecisionLine, configurePixi, createUniforms, syncUniforms, selfCheck };
})();
