/*!
 * snapshot-doc.js — 快照文档 SnapshotDocV2 的双端共享实现
 *
 * ★ 双端共享文件，不得移动 ★
 * 浏览器：index.html 里由 <script src="js/snapshot-doc.js"> 加载（必须在 main.js 之前），挂到 NS.snapshotDoc；
 * Node：server/ai/db/doc.js 先注入 NS.sha256，再 require 本文件，把 globalThis.Badge.snapshotDoc
 *       原样转成 module.exports；仓储层（repo.js）写 snapshots.doc_json / doc_hash / summary_json 全走那里。
 * 两个运行时**必须**给出逐字节相同的结果 —— 否则浏览器存的快照，服务端复算出的 doc_hash、
 * 升级出的字段都会不一样。因此本文件里：
 *   · 不许用 Buffer / crypto.subtle 等任何单端专有能力；
 *   · 摘要走 NS.sha256（两端都预先装好这份纯 JS 实现），docHash 在 Node 端另有 node:crypto
 *     快路径；两条路径逐字节一致由 test-doc-umd.cjs 保证。
 *
 * 规格：spec-00 §3.1（字段白名单）/ §3.3（约束）/ §3.4（升级规则）、spec-02 §2.1–§2.4
 */

/* 与 js/ai-repeat.js 同一套 UMD 形态：只往 root（浏览器 window / Node 的 globalThis）上挂，
 * **不直接读 CommonJS 的 module**。
 *   · 浏览器：root 就是 window，root.Badge 已由前面的脚本建好 → 挂 NS.snapshotDoc；
 *   · Node：root 是 globalThis，挂 globalThis.Badge.snapshotDoc；server/ai/db/doc.js 的薄壳
 *     在 require 之后把这份 API 赋给 module.exports（见该文件）。
 * 为什么不在本文件里写 `module.exports = ...`：本文件会被 test-undefined-identifiers.cjs 整份
 * 塞进 with+Proxy 里执行，裸读 `module` 会被判成"读取未声明全局"；而这个仓库的浏览器脚本
 * 一律不碰 CommonJS，保持一致也让本文件在 file:// 下永远不会有 ReferenceError。 */
(function (root, factory) {
  const API = factory();
  if (root) {
    /* 导出写成 `NS.<name> = …`（而不是 `root.Badge.<name> = …`）：
     * 仓库约定是「每个浏览器脚本都能被 test-boot-diagnostics 按 NS.<name> 静态核对导出名」，
     * 本文件虽是双端共用，但 root 一定是那个运行时的 NS 容器（浏览器 window / Node globalThis），
     * 给同一对象起个本地名 NS 语义完全不变，却能和其余脚本保持同一种可核对形态。 */
    const NS = root.Badge = root.Badge || {};
    NS.snapshotDoc = API;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null), function () {
  'use strict';

  const VOID = 2;   // 当前 docVersion（spec-00 §3.1）

  /* ================================================================
   * 0. 通用小工具
   * ================================================================ */

  const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
  const isNum = v => typeof v === 'number' && isFinite(v);
  const isStr = v => typeof v === 'string';
  /** 数组容错：非数组一律当空数组（服务端会把用户导入的任意 JSON 喂进来） */
  function arr(v) { return Array.isArray(v) ? v : []; }

  /** 浅拷贝普通对象；非对象返回 null（用于 regions / fill.auto / aiMeta 这类"原样存"字段） */
  function plainCopy(v) {
    if (!isObj(v)) return null;
    const out = {};
    for (const k of Object.keys(v)) out[k] = v[k];
    return out;
  }

  /**
   * 取数值：缺失/非有限数 → 默认值。
   * 旧快照里个别字段可能是字符串（早期导入），Number 能救的也一并救。
   */
  function num(v, dflt) {
    if (isNum(v)) return v;
    if (isStr(v) && v.trim() !== '' && isNum(Number(v))) return Number(v);
    return dflt;
  }
  function bool(v, dflt) {
    if (typeof v === 'boolean') return v;
    return dflt;
  }
  function str(v, dflt) {
    return isStr(v) && v ? v : dflt;
  }

  /** 固定长度数值数组（如 light.color 的 [r,g,b]）：长度不足补默认，非法则整体回默认 */
  function numTuple(v, dflt) {
    if (!Array.isArray(v) || v.length < dflt.length) return dflt.slice();
    return dflt.map((d, i) => num(v[i], d));
  }

  /* ================================================================
   * 1. 默认值 —— 唯一来源是 js/main.js 的 defaultState()
   *
   * 这里**照抄** defaultState() 的对应字段（行号见每条注释）。不在 doc 里的 state 字段
   * （matPriority/previewRes/exportRes/debug/boxBaked/patternPanel…）刻意不抄：
   * doc 是"可还原的用户参数"，不是整个运行时状态。字段口径见 spec-02 §2.2。
   *
   * 为什么不"从 defaultState 读"：defaultState 在 main.js 的 IIFE 内不导出，而且 Node 侧
   * 根本没有 main.js。抄一份常量 + test-doc-umd.cjs 逐键比对，默认值漂移会在 CI 里炸。
   * ================================================================ */
  const GOLD = { name: '黄金', specular: 0.65, metallic: 0.92, roughness: 0.18, shininess: 42 }; // js/materials.js PRESETS.gold

  const DEFAULTS = {
    tex: () => ({ type: 1, scope: 0, density: 10, depth: 2.2, blur: 0.35, angle: 30, falloff: 0.7 }),      // main.js:18
    layers: () => ({                                                                                      // main.js:19-22
      chamferWidth: 24, chamferHeight: 22, chamferFalloff: 0.35,
      reliefHeight: 14, reliefSoft: 55, baseHeight: 8, depthScale: 1.2,
    }),
    light: () => ({ px: -0.35, py: -0.35, intensity: 1.4, color: [1, 1, 1], ambient: 0.4, fill: 0.5 }),   // main.js:23
    base: () => ({                                                                                        // main.js:66-72
      enabled: false, shape: 'circle', borderWidth: 60, borderMaterial: 'gold', fillColor: [0.5, 0.38, 0.84],
    }),
    textShadow: () => ({                                                                                  // main.js:25-33
      on: true, maxDist: 48, alpha: 0.55, color: [0.45, 0.45, 0.45], offsetX: 0, offsetY: 0,
    }),
    lightAnim: () => ({ on: false, speedDegPerSec: 36, seconds: 3, fps: 24, elevation: 0 }),              // main.js:110
    transform: () => ({ x: 0, y: 0, scale: 1, rotation: 0 }),                                              // main.js:45
    lineArt: () => ({ enabled: true, boost: 1, relief: 0.35 }),                                           // main.js:92
  };

  /* 材质 key 白名单（js/materials.js PRESETS 的键）；不在表内 → 回落 gold + warning */
  const MATERIAL_KEYS = ['copper', 'silver', 'gold', 'platinum', 'diamond', 'hologram', 'wood'];
  const DEFAULT_MATERIAL_KEY = 'gold';

  /* 枚举：非法值回落默认（spec-00 §3.1 的类型是字面量联合，不是 string） */
  const LAYER_MODES = ['pattern', 'base', 'group', 'text'];
  const CLIP_MODES = ['solid', 'inner', 'none'];
  const RENDER_MODES = ['auto', 'solid', 'stroke'];
  const ASSET_ROLES = ['pattern-source', 'text-image', 'base-texture'];

  /**
   * 进撤销栈的字段子集（spec-02 §2.1 HISTORY_KEYS）。
   * 为什么是这些：撤销栈只应回滚**用户改得动的参数**；docVersion/assets/camera/activePatternId
   * 之类要么由系统维护、要么是派生展示值，回滚它们只会制造"撤销后反而断了引用"的怪状态。
   */
  const HISTORY_KEYS = [
    'mat', 'tex', 'layers', 'light', 'base', 'patterns', 'patternGroupTransform', 'baseTransform',
    'layerMode', 'baseVisible', 'unlit', 'baseDebug', 'clipMode', 'lineArt', 'renderMode',
    'textLayers', 'textVisible', 'textMatOn', 'textShadow', 'lightAnim',
  ];

  /* ================================================================
   * 2. createEmptyDoc —— 空白快照骨架 = defaultState() 的 doc 投影
   * ================================================================ */
  function createEmptyDoc() {
    const g = { ...GOLD, key: DEFAULT_MATERIAL_KEY };   // main.js:14 `{...PRESETS.gold, key:'gold'}`
    return {
      docVersion: VOID,
      /* 材质：PRESETS 里 17 个立体字段 + 平面配色不进 doc，只留"可调的四项" */
      mat: { key: g.key, specular: g.specular, metallic: g.metallic, roughness: g.roughness, shininess: g.shininess },
      tex: DEFAULTS.tex(),
      layers: DEFAULTS.layers(),
      light: DEFAULTS.light(),
      base: DEFAULTS.base(),
      patterns: [],
      activePatternId: null,
      patternGroupTransform: DEFAULTS.transform(),
      /* 底板默认比图案大 1.2 倍（main.js:78）—— 与图案整体变换默认值不同，别抄同一个 */
      baseTransform: { x: 0, y: 0, scale: 1.2, rotation: 0 },
      layerMode: 'pattern',
      baseVisible: true,
      unlit: false,
      baseDebug: 0,
      clipMode: 'solid',
      lineArt: DEFAULTS.lineArt(),
      renderMode: 'auto',
      /* textLayers 是 NS.textLayers.serialize() 的输出；空状态就是 [] */
      textLayers: [],
      textVisible: true,
      /* 以下三项是 captureParams() 历史上**漏采**的（spec-02 S1），本版本必须带上 */
      textMatOn: true,
      textShadow: DEFAULTS.textShadow(),
      lightAnim: DEFAULTS.lightAnim(),
      assets: [],
      /* 【建议】P2 再做：恢复后尽量回到同一视角；不做就固定 fit() */
      camera: null,
    };
  }

  /* ================================================================
   * 3. normalizeFillColor —— spec-02 §2.3
   *
   * 背景：图案填色在运行时可能是**状态对象**（自动配色阶段存的是调色板/模式，而不是
   * '#rrggbb'）。旧代码原样落盘 → 恢复后 applyPaint 取色不一致（spec-02 S2）。
   * 这里把 6 类输入统一收敛到 '#rrggbb' | 'none' | null。
   * ================================================================ */

  /** 与 NS.ui.rgbToHex（js/ui.js:138）**同一算法**：Math.round(v*255) → 两位 hex */
  function rgbToHex(rgb) {
    const h = v => Math.round(v * 255).toString(16).padStart(2, '0');
    return '#' + h(rgb[0]) + h(rgb[1]) + h(rgb[2]);
  }

  /** 在对象里按已知字段名找一组"0..1 三元色"；找不到返回 null */
  function pickRgb(obj) {
    if (!isObj(obj) && !Array.isArray(obj)) return null;
    const cands = [obj.rgb, obj.color, obj.value, obj.rgba, obj.colors];
    for (const c of cands) {
      if (Array.isArray(c) && c.length >= 3 && isNum(c[0]) && isNum(c[1]) && isNum(c[2])) {
        return [c[0], c[1], c[2]];
      }
    }
    return null;
  }

  /**
   * @param {unknown} v 任意 fill.color 运行时值
   * @param {number} [depth] 内部递归深度（防御自引用对象）
   * @returns {'#rrggbb'|'none'|null} null = 跟随自动配色（由 fill.auto 决定）
   */
  function normalizeFillColor(v, depth) {
    const d = depth || 0;
    if (d > 4) return null;   // 自引用/超深对象：不当颜色，也不递归爆栈
    if (v === 'none') return 'none';
    if (isStr(v)) {
      const s = v.trim();
      if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toLowerCase();
      if (s === 'none') return 'none';
      return null;
    }
    if (!isObj(v)) return null;
    if ('color' in v && v.color != null && (isStr(v.color) || isObj(v.color))) {
      return normalizeFillColor(v.color, d + 1);
    }
    if (v.mode === 'none') return 'none';
    const rgb = pickRgb(v);
    return rgb ? rgbToHex(rgb) : null;
  }

  /* ================================================================
   * 4. 摘要：NS.sha256（浏览器） / node:crypto（Node）
   *
   * upgradeDoc 计算 patterns[].svgSha256 需要摘要。**默认**用 NS.sha256 —— 两个端的
   * 主计算路径（浏览器有 NS.sha256 全局，Node 在 require 本文件时先注入 NS.sha256.hex）
   * 都走它，天然一致。docHash 则按"各端最自然的最快实现"取：浏览器走 NS.sha256，
   * Node 走 node:crypto —— 两者结果逐字节相同由 test-doc-umd.cjs 保证。
   * ================================================================ */
  const NS = (function () {
    if (typeof globalThis !== 'undefined' && globalThis.Badge) return globalThis.Badge;
    if (typeof window !== 'undefined' && window && window.Badge) return window.Badge;
    return null;
  })();
  function nsSha() { return NS && NS.sha256 && typeof NS.sha256.hex === 'function' ? NS.sha256.hex : null; }

  let nodeCrypto = null;
  try {
    /* 只在真的处于 Node（没有 window）时才摸 require：
     * 浏览器里 `typeof require` 可能是 webpack/AMD 之类塞进来的函数，不能盲调。
     * 用 typeof require 守卫是必要的（浏览器没有 require，直接调用会 ReferenceError）。 */
    if (typeof window === 'undefined' && typeof require === 'function') {
      nodeCrypto = require('crypto');
    }
  } catch (e) { nodeCrypto = null; }

  /**
   * 默认摘要器：优先 NS.sha256，其次 node:crypto。
   * 两处都不可用时抛错 —— 宁可不保存，也绝不写一个没有 hash 的图案（spec-00 §3.3 红线）。
   */
  function defaultHasher(s) {
    const f = nsSha();
    if (f) return f(s);
    if (nodeCrypto) return nodeCrypto.createHash('sha256').update(s, 'utf8').digest('hex');
    throw Object.assign(new Error('缺少 SHA-256 实现：请先加载 js/sha256.js'), { code: 'NO_HASHER' });
  }

  /**
   * sha256(doc_json)：写入 snapshots.doc_hash。入参必须与写入 doc_json 的字符串是同一串。
   * @param {string} docJson
   * @returns {string} 64 位小写 hex
   */
  function docHash(docJson) {
    if (!isStr(docJson)) {
      throw Object.assign(new Error('doc_json 必须是字符串'), { code: 10002, msg: 'doc_json 必须是字符串', http: 400 });
    }
    /* Node 端优先原生实现（大文档更快）；浏览器没有 nodeCrypto 时走 NS.sha256。结果一致。 */
    if (nodeCrypto) return nodeCrypto.createHash('sha256').update(docJson, 'utf8').digest('hex');
    return defaultHasher(docJson);
  }

  /* ================================================================
   * 5. upgradeDoc —— spec-00 §3.4 / spec-02 §6
   *
   *   upgradeDoc(raw, opts?) → { doc, warnings, dropped }
   *   ① 逐字段**白名单**拷贝；未知字段进 dropped + warning（绝不透传：doc_json 会进库、进导出包）
   *   ② 缺 textShadow/lightAnim/textMatOn 的旧快照填 defaultState() 对应值（比"缺键保持当前"更严格，
   *      因为目标是"可还原"：同一个 doc 在任何机器上还原出同一画面）
   *   ③ patterns[].svgSha256 缺失 → 用 svgText 现算；连 svgText 都没有 → 丢弃该项 + warning
   *   ④ docVersion > 2 → 抛中文错误（提示升级客户端）
   * ================================================================ */

  /* 已知的顶层字段名 —— 用来区分"旧版本字段（迁移掉，不算噪音）"和"未知字段（进 dropped）" */
  const LEGACY_TOP_ALIASES = {
    patternItems: 'patterns',   // captureParams() 旧名（main.js:551）
  };

  const TOP_KEYS = ['docVersion', 'mat', 'tex', 'layers', 'light', 'base', 'patterns', 'activePatternId',
    'patternGroupTransform', 'baseTransform', 'layerMode', 'baseVisible', 'unlit', 'baseDebug', 'clipMode',
    'lineArt', 'renderMode', 'textLayers', 'textVisible', 'textMatOn', 'textShadow', 'lightAnim', 'assets', 'camera'];

  const PATTERN_KEYS = ['id', 'name', 'source', 'svgSha256', 'renderMode', 'transform', 'visible', 'material',
    'materialOverride', 'tex', 'matPriorityOverride', 'fill', 'regions', 'aiMeta', 'materialMeta'];

  /* 图案里的旧字段：svgText 是图案原文（不进 doc，但要拿来算 hash）、svgSig 由 sha256 取代 */
  const PATTERN_LEGACY_KEYS = ['svgText', 'svgSig'];
  /* 图案里明确知道"不属于 doc"的字段：丢弃但不报噪音（parsed/geom/sdf 等派生数据） */
  const PATTERN_DERIVED_KEYS = ['parsed', 'geom', 'sdf', 'contours', 'region', 'regionGraph', 'fillHistory', 'history', '_paintBuf'];

  const METRIC_KEYS = ['specular', 'metallic', 'roughness', 'shininess'];
  const TEX_KEYS = ['type', 'scope', 'density', 'depth', 'blur', 'angle', 'falloff'];
  const LAYER_PARAM_KEYS = ['chamferWidth', 'chamferHeight', 'chamferFalloff', 'reliefHeight', 'reliefSoft', 'baseHeight', 'depthScale'];

  /** 由数值键清单 + 默认值对象 → 只保留白名单键的对象（缺失键用默认值补，多余键丢弃） */
  function pickNums(src, keys, dflt) {
    const s = isObj(src) ? src : {};
    const out = {};
    for (const k of keys) out[k] = num(s[k], dflt[k]);
    return out;
  }

  /** 枚举值：非法回落默认（不能让 doc.mode = 'garbage' 进库） */
  function pickEnum(v, list, dflt) {
    return list.indexOf(v) >= 0 ? v : dflt;
  }

  function upgradeTransform(src, dflt) {
    const s = isObj(src) ? src : {};
    const d = dflt || DEFAULTS.transform();
    return {
      x: num(s.x, d.x), y: num(s.y, d.y),
      scale: num(s.scale, d.scale), rotation: num(s.rotation, d.rotation),
    };
  }

  function upgradeMat(src, warnings) {
    const s = isObj(src) ? src : {};
    const key = str(s.key, DEFAULT_MATERIAL_KEY);
    let outKey = key;
    if (MATERIAL_KEYS.indexOf(key) < 0) {
      /* 不在预设表内 → 回落 gold。若不回落，state.mat 会变成一个渲染器不认识的材质，
       * 表现为"还原后颜色全变"。 */
      outKey = DEFAULT_MATERIAL_KEY;
      warnings.push('材质 key「' + key + '」不在预设表内，已回落 ' + DEFAULT_MATERIAL_KEY);
    }
    return {
      key: outKey,
      specular: num(s.specular, GOLD.specular),
      metallic: num(s.metallic, GOLD.metallic),
      roughness: num(s.roughness, GOLD.roughness),
      shininess: num(s.shininess, GOLD.shininess),
    };
  }

  function upgradeBase(src) {
    const s = isObj(src) ? src : {};
    const d = DEFAULTS.base();
    return {
      enabled: bool(s.enabled, d.enabled),
      shape: str(s.shape, d.shape),
      borderWidth: num(s.borderWidth, d.borderWidth),
      /* 边框材质也是材质 key：同样过白名单，非法回落（但这里不产 warning，避免重复刷屏） */
      borderMaterial: MATERIAL_KEYS.indexOf(s.borderMaterial) >= 0 ? s.borderMaterial : d.borderMaterial,
      fillColor: numTuple(s.fillColor, d.fillColor),
    };
  }

  function upgradeTextShadow(src) {
    const s = isObj(src) ? src : {};
    const d = DEFAULTS.textShadow();
    return {
      on: bool(s.on, d.on),
      maxDist: num(s.maxDist, d.maxDist),
      alpha: num(s.alpha, d.alpha),
      color: numTuple(s.color, d.color),
      offsetX: num(s.offsetX, d.offsetX),
      offsetY: num(s.offsetY, d.offsetY),
    };
  }

  function upgradeLightAnim(src) {    const s = isObj(src) ? src : {};
    const d = DEFAULTS.lightAnim();
    return {
      on: bool(s.on, d.on),
      speedDegPerSec: num(s.speedDegPerSec, d.speedDegPerSec),
      seconds: num(s.seconds, d.seconds),
      fps: num(s.fps, d.fps),
      elevation: num(s.elevation, d.elevation),
    };
  }

  function upgradeLineArt(src) {
    const s = isObj(src) ? src : {};
    const d = DEFAULTS.lineArt();
    return {
      enabled: bool(s.enabled, d.enabled),
      boost: num(s.boost, d.boost),
      relief: num(s.relief, d.relief),
    };
  }

  /** fill：颜色归一 + fills 逐值归一 + auto 原样存（spec-02 §2.3）
   *  warnings/label 用于「某区域色取不到」时留痕：静默丢键会让用户以为区域色被保存了。 */
  function upgradeFill(src, warnings, label) {
    const s = isObj(src) ? src : {};
    const fills = {};
    if (isObj(s.fills)) {
      for (const k of Object.keys(s.fills)) {
        const c = normalizeFillColor(s.fills[k]);
        if (c) fills[k] = c;   // null = 取不到色 → 不写这个键（恢复时按自动配色）
        else if (Array.isArray(warnings)) {
          warnings.push('图案 ' + (label || '?') + ' 的 fill.fills.' + k + ' 取不到颜色，已丢弃');
        }
      }
    }
    return { color: normalizeFillColor(s.color), fills, auto: plainCopy(s.auto) };
  }

  /** aiMeta：只保留 §3.1 列出的追溯字段（它是"原样存"但仍是白名单——不该让任意对象进库） */
  function upgradeAiMeta(src) {
    if (!isObj(src)) return null;
    const s = src;
    const out = {
      assetId: str(s.assetId, ''),
      generationId: str(s.generationId, ''),
      prompt: str(s.prompt, ''),
      promptUsed: str(s.promptUsed, ''),
      variantLabel: str(s.variantLabel, ''),
      provider: str(s.provider, ''),
      model: str(s.model, ''),
      size: str(s.size, ''),
      detail: str(s.detail, ''),
      vectorize: null,
      generatedAt: str(s.generatedAt, ''),
    };
    if (isObj(s.vectorize)) {
      const v = s.vectorize;
      out.vectorize = {
        threshold: num(v.threshold, 128),
        auto: bool(v.auto, true),
        invert: bool(v.invert, false),
        preset: str(v.preset, ''),
      };
    }
    return out;
  }

  function upgradeMaterialOverride(src) {
    if (!isObj(src)) return null;
    const out = {};
    let any = false;
    for (const k of METRIC_KEYS) {
      if (isNum(src[k])) { out[k] = src[k]; any = true; }
    }
    return any ? out : null;
  }

  function upgradePatternTex(src) {
    if (!isObj(src)) return null;   // null = 跟随整体 state.tex
    return pickNums(src, TEX_KEYS, DEFAULTS.tex());
  }

  /**
   * 单个图案升级。返回 null 表示该图案必须丢弃（缺原文）。
   * @param {object} sp      旧 patternItems[] 项
   * @param {Function} hasher 摘要器
   * @param {number} index    原下标（warning 定位用）
   */
  function upgradePattern(sp, hasher, index, warnings, dropped) {
    const s = isObj(sp) ? sp : {};
    const id = str(s.id, 'pat-unknown-' + index);

    /* —— 摘要：有 svgSha256 就用（校验格式），否则用 svgText 现算 —— */
    let svgSha = null;
    if (isStr(s.svgSha256) && /^[0-9a-f]{64}$/i.test(s.svgSha256)) {
      svgSha = s.svgSha256.toLowerCase();
    } else if (isStr(s.svgText) && s.svgText) {
      svgSha = hasher(s.svgText);
    }
    /* 没有原文 = 不可还原。留下它只会在还原时静默少画一个图案（spec-02 结论 2）。 */
    if (!svgSha) {
      warnings.push('图案 ' + id + ' 缺原文，已跳过');
      /* 「缺原文」的唯一标记：整条 patterns[i]（不带子路径）。
       * main.js 保存前预校验只认这一种；下面的 regions / 未知字段都是图案内部的降级丢弃，
       * 绝不能写成同形前缀，否则导入旧文档会被误判成缺原文而拒存（I3-M2）。 */
      dropped.push('patterns[' + index + ']');
      return null;
    }

    /* —— 未知字段：图案级白名单 —— */
    for (const k of Object.keys(s)) {
      if (PATTERN_KEYS.indexOf(k) >= 0) continue;
      if (PATTERN_LEGACY_KEYS.indexOf(k) >= 0 || PATTERN_DERIVED_KEYS.indexOf(k) >= 0) continue;
      warnings.push('图案 ' + id + ' 的未知字段「' + k + '」已丢弃');
      dropped.push('patterns[' + index + '].' + k);
    }

    const fill = upgradeFill(s.fill, warnings, id);
    const matOverride = upgradeMaterialOverride(s.materialOverride);
    const patternTex = upgradePatternTex(s.tex);

    /* regions 是区域编辑字段，逐项原样浅拷贝（内部是编辑器自身的对象结构）。
     * 非数组/非对象项以前被静默丢掉 → 恢复后区域色凭空少几块，必须留痕。 */
    let regions = null;
    if (s.regions != null) {
      if (!Array.isArray(s.regions)) {
        warnings.push('图案 ' + id + ' 的 regions 不是数组，已忽略');
        dropped.push('patterns[' + index + '].regions');
      } else {
        regions = [];
        for (let ri = 0; ri < s.regions.length; ri++) {
          const r = s.regions[ri];
          if (isObj(r)) regions.push(plainCopy(r));
          else {
            warnings.push('图案 ' + id + ' 的 regions[' + ri + '] 不是对象，已忽略');
            dropped.push('patterns[' + index + '].regions[' + ri + ']');
          }
        }
      }
    }

    const out = {
      id,
      name: str(s.name, ''),
      source: str(s.source, 'local-upload'),
      svgSha256: svgSha,
      renderMode: pickEnum(s.renderMode, RENDER_MODES, 'auto'),
      transform: upgradeTransform(s.transform, DEFAULTS.transform()),
      visible: bool(s.visible, true),
      /* null = 跟随整体 state.mat；非法 key 回落 null（而不是 gold，免得悄悄锁死一个材质） */
      material: MATERIAL_KEYS.indexOf(s.material) >= 0 ? s.material : null,
      materialOverride: matOverride,
      tex: patternTex,
      /* main.js:565 可能写 undefined（JSON.stringify 会丢掉这个键）→ 统一成布尔，保证往返稳定 */
      matPriorityOverride: bool(s.matPriorityOverride, false),
      fill,
      regions,
      aiMeta: upgradeAiMeta(s.aiMeta),
      materialMeta: plainCopy(s.materialMeta),
    };
    return out;
  }

  function upgradeTextLayers(src, warnings, dropped) {
    if (src == null) return [];
    if (!Array.isArray(src)) {
      warnings.push('textLayers 不是数组，已重置为空');
      dropped.push('textLayers');
      return [];
    }
    /* 约束表：≤ 50 层。超出截断 + warning（服务端会 422，这里提前对齐口径） */
    if (src.length > 50) {
      warnings.push('文本层超过 50 层，已截断为 50 层（原 ' + src.length + ' 层）');
    }
    /* 文本层内部结构由 NS.textLayers.deserialize 负责迁移，这里逐项原样带上；
     * 非对象项以前被 filter(isObj) 静默扔掉 → 恢复后少一层文字却毫无提示，必须留痕。 */
    const out = [];
    const keep = src.slice(0, 50);
    for (let i = 0; i < keep.length; i++) {
      if (isObj(keep[i])) out.push(plainCopy(keep[i]));
      else {
        warnings.push('文本层第 ' + (i + 1) + ' 项不是对象，已忽略');
        dropped.push('textLayers[' + i + ']');
      }
    }
    return out;
  }

  function upgradeCamera(src) {
    if (!isObj(src)) return null;
    const c = { zoom: num(src.zoom, 1), centerX: num(src.centerX, 0.5), centerY: num(src.centerY, 0.5) };
    return c;
  }

  /**
   * 旧快照（v1，无 docVersion）→ SnapshotDocV2。
   * @param {unknown} raw 任意（用户导入的 JSON / 旧 localStorage params / captureParams() 输出）
   * @param {{hasher?: function(string):string}} [opts]
   * @returns {{doc: object, warnings: string[], dropped: string[]}}
   */
  function upgradeDoc(raw, opts) {
    const warnings = [];
    const dropped = [];
    const o = isObj(opts) ? opts : {};
    const hasher = typeof o.hasher === 'function' ? o.hasher : defaultHasher;

    const src = isObj(raw) ? raw : null;

    /* 版本闸门：> VOID 说明这份数据来自更新的客户端，字段语义可能已经变了，
     * 硬降级会静默丢数据 —— 宁可报错让用户升级客户端（spec-02 §6）。 */
    if (src && src.docVersion != null) {
      const v = Number(src.docVersion);
      if (isNum(v) && v > VOID) {
        throw Object.assign(
          new Error('快照文档版本 ' + v + ' 高于本客户端支持的版本 ' + VOID + '，请升级客户端后再打开'),
          { code: 10008, docVersion: v }
        );
      }
    }

    const empty = createEmptyDoc();
    if (!src) {
      if (raw != null) warnings.push('快照内容不是对象，已按空白快照处理');
      return { doc: empty, warnings, dropped };
    }

    /* —— 顶层白名单：未知字段进 dropped + warning，已知旧名静默迁移 —— */
    const knownTop = TOP_KEYS.concat(Object.keys(LEGACY_TOP_ALIASES));
    for (const k of Object.keys(src)) {
      if (knownTop.indexOf(k) >= 0) continue;
      warnings.push('未知字段「' + k + '」已丢弃');
      dropped.push(k);
    }
    /* patterns：新名优先，旧名 patternItems 兜底 */
    const rawPatterns = Array.isArray(src.patterns) ? src.patterns : (Array.isArray(src.patternItems) ? src.patternItems : []);

    if (rawPatterns.length > 20) {
      /* spec-00 §3.3：0–20（与 main.js MAX_PATTERNS 一致）。这里不丢内容，只警告 ——
       * 是否拒绝由保存方决定（本地预校验 / 服务端 validateDoc 都会 10008）。 */
      warnings.push('图案数量 ' + rawPatterns.length + ' 项，超过上限 20 项');
    }
    const patterns = [];
    for (let i = 0; i < rawPatterns.length; i++) {
      const p = upgradePattern(rawPatterns[i], hasher, i, warnings, dropped);
      if (p) patterns.push(p);
    }

    /* activePatternId 校正：指向不存在的图案 → 回落栈顶（main.js:663-664 的语义） */
    let activePatternId = isStr(src.activePatternId) ? src.activePatternId : null;
    if (activePatternId && !patterns.some(p => p.id === activePatternId)) {
      activePatternId = patterns.length ? patterns[patterns.length - 1].id : null;
    }

    const doc = {
      docVersion: VOID,
      mat: upgradeMat(src.mat, warnings),
      tex: pickNums(src.tex, TEX_KEYS, empty.tex),
      layers: pickNums(src.layers, LAYER_PARAM_KEYS, empty.layers),
      light: (function () {
        const s = isObj(src.light) ? src.light : {};
        const d = empty.light;
        return {
          px: num(s.px, d.px), py: num(s.py, d.py), intensity: num(s.intensity, d.intensity),
          color: numTuple(s.color, d.color), ambient: num(s.ambient, d.ambient), fill: num(s.fill, d.fill),
        };
      })(),
      base: upgradeBase(src.base),
      patterns,
      activePatternId,
      patternGroupTransform: upgradeTransform(src.patternGroupTransform, empty.patternGroupTransform),
      baseTransform: upgradeTransform(src.baseTransform, empty.baseTransform),
      layerMode: pickEnum(src.layerMode, LAYER_MODES, empty.layerMode),
      baseVisible: bool(src.baseVisible, empty.baseVisible),
      unlit: bool(src.unlit, empty.unlit),
      baseDebug: [0, 1, 2, 3].indexOf(src.baseDebug) >= 0 ? src.baseDebug : empty.baseDebug,
      clipMode: pickEnum(src.clipMode, CLIP_MODES, empty.clipMode),
      lineArt: upgradeLineArt(src.lineArt),
      /* 顶层 renderMode 以前是 str() 照单全收：任意脏字符串都会进库、进导出包。
       * 与图案级 pickEnum 同口径：非法值回落 default 并 warning（Minor）。 */
      renderMode: (function () {
        const v = src.renderMode;
        if (v == null) return empty.renderMode;
        if (RENDER_MODES.indexOf(v) >= 0) return v;
        warnings.push('renderMode 非法（' + JSON.stringify(v) + '），已回落 ' + empty.renderMode);
        dropped.push('renderMode');
        return empty.renderMode;
      })(),
      textLayers: upgradeTextLayers(src.textLayers, warnings, dropped),
      textVisible: bool(src.textVisible, empty.textVisible),
      /* 三项漏采字段：缺键 → 填 defaultState() 值（spec-00 §3.4 规则②） */
      textMatOn: bool(src.textMatOn, empty.textMatOn),
      textShadow: upgradeTextShadow(src.textShadow),
      lightAnim: upgradeLightAnim(src.lightAnim),
      /* assets 是派生字段：不信任旧值，按 patterns / textLayers 现算（避免引用到已删图案的图片） */
      assets: [],
      camera: upgradeCamera(src.camera),
    };
    /* lineArt.enabled 是布尔，不能和 boost/relief 一起走 pickNums（num() 不认布尔），单独升 */
    doc.lineArt = upgradeLineArt(src.lineArt);
    doc.assets = collectAssets(doc);

    return { doc, warnings, dropped };
  }

  /* ================================================================
   * 6. collectAssets —— 去重后的二进制引用（spec-02 §2.2 / §3.1 步骤 6）
   *
   *   来源有两个：
   *     · patterns[].aiMeta.assetId  → role 'pattern-source'（AI 原图）
   *     · textLayers 里 <img data-asset="<id>"> → role 'text-image'
   *   同一个 assetId 在两种 role 下各留一条：还原时一边要原图做矢量化回溯，
   *   一边要把 blob URL 塞回富文本。
   * ================================================================ */
  const ASSET_ATTR_RE = /data-asset\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

  /** 递归在任意值里找字符串，喂给回调（文本层结构未知："未知字段原样保留"） */
  function walkStrings(v, fn, depth) {
    const d = depth || 0;
    if (d > 8) return;   // 防御自引用
    if (isStr(v)) { fn(v); return; }
    if (Array.isArray(v)) { for (const x of v) walkStrings(x, fn, d + 1); return; }
    if (isObj(v)) { for (const k of Object.keys(v)) walkStrings(v[k], fn, d + 1); }
  }

  function collectAssets(doc) {
    const out = [];
    const seen = Object.create(null);
    const push = (assetId, role) => {
      if (!isStr(assetId) || !assetId) return;
      /* 只收合法 id 形状（'ast_...'）；空串/带引号的脏数据一律不收 */
      if (!/^[A-Za-z0-9_-]+$/.test(assetId)) return;
      const key = assetId + '|' + role;
      if (seen[key]) return;
      seen[key] = 1;
      out.push({ assetId, role });
    };

    const d = isObj(doc) ? doc : {};
    for (const p of arr(d.patterns)) {
      const ai = isObj(p) ? p.aiMeta : null;
      if (ai) push(ai.assetId, 'pattern-source');
    }
    for (const layer of arr(d.textLayers)) {
      walkStrings(layer, s => {
        ASSET_ATTR_RE.lastIndex = 0;
        let m;
        while ((m = ASSET_ATTR_RE.exec(s))) push(m[1] != null ? m[1] : m[2], 'text-image');
      }, 0);
    }
    return out;
  }

  /* ================================================================
   * 7. summarize —— 列表展示用摘要（spec-02 §2.4；写入 snapshots.summary_json）
   * ================================================================ */
  function summarize(doc) {
    const d = isObj(doc) ? doc : {};
    const mat = isObj(d.mat) ? d.mat : {};
    const base = isObj(d.base) ? d.base : {};
    const patterns = arr(d.patterns);
    const textLayers = arr(d.textLayers);
    let boxCount = 0;
    for (const layer of textLayers) {
      const boxes = isObj(layer) && Array.isArray(layer.boxes) ? layer.boxes : [];
      boxCount += boxes.length;
    }
    /* sizeBytes 是 **UTF-8 字节数**（不是字符数）：中文占 3 字节，用它对照 §3.3 的 16MB 上限 */
    let sizeBytes = 0;
    const json = JSON.stringify(d);
    sizeBytes = utf8Length(json);
    return {
      materialKey: isStr(mat.key) ? mat.key : '',
      baseShape: base.enabled ? (isStr(base.shape) ? base.shape : '') : 'off',
      clipMode: isStr(d.clipMode) ? d.clipMode : 'none',
      patternCount: patterns.length,
      textCount: textLayers.length,
      boxCount,
      sizeBytes,
    };
  }

  /** UTF-8 字节长度（浏览器没有 Buffer.byteLength；与服务端 Buffer.byteLength(s,'utf8') 同值） */
  function utf8Length(s) {
    let n = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c < 0x80) n += 1;
      else if (c < 0x800) n += 2;
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length
        && s.charCodeAt(i + 1) >= 0xdc00 && s.charCodeAt(i + 1) <= 0xdfff) {
        n += 4; i++;   // 代理对 = 4 字节
      } else n += 3;
    }
    return n;
  }

  /* ================================================================
   * 8. 导出
   * ================================================================ */
  const API = {
    VOID,
    createEmptyDoc,
    upgradeDoc,
    summarize,
    collectAssets,
    normalizeFillColor,
    docHash,
    HISTORY_KEYS,
    /* 以下为内部常量的显式导出：留作调用方/测试的单一真源 */
    MATERIAL_KEYS,
    DEFAULT_MATERIAL_KEY,
    DEFAULTS,
  };
  return API;
});
