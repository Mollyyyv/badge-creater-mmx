/*!
 * materials.js — 材质参数包与切换逻辑
 * 统一着色器通过替换材质参数实现不同质感（简化 Blinn-Phong + 程序化环境反射，非完整 PBR）
 *
 * 两类字段：
 *   · 立体光照字段（图案层 / 底板层用）：baseColor / ambient / diffuse / specular / shininess /
 *     metallic / roughness / ior / hologram / hueShiftSpeed / hologramStrength /
 *     envStrength / facetScale / facetTilt / sparkle / dispersion / transmission（17 个）
 *   · 平面配色字段（文本层用，2026-12-03 引入）：flatStops / flatSheen / flatAniso /
 *     flatEdgePx / flatGrain（5 个）
 *   · 元信息：name / desc / key（3 个）
 *
 * 已验收材质（黄金 / 白银 / 全息幻彩）的 17 个立体字段禁止改动，6 个追加字段必须为 0 ——
 * 由 test-materials.cjs 冻结断言守护；物料验收阈值见 test-material-calib.cjs。
 * 平面配色见方案 2026-12-03 §3 与分册 02。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  /* 平面配色色点：at ∈ [0,1] 为横向色带位置，rgb 为 0..1 归一化 sRGB */
  const s = (at, r, g, b) => ({ at, rgb: [r, g, b] });

  const PRESETS = {
    copper: {
      name: '铜',
      baseColor: [214, 132, 64],
      ambient: 0.36, diffuse: 0.45, specular: 0.65,
      shininess: 36, metallic: 0.95, roughness: 0.26, ior: 1.0,
      hologram: false, hueShiftSpeed: 0, hologramStrength: 0,
      envStrength: 0.45, facetScale: 0, facetTilt: 0,
      sparkle: 0, dispersion: 0, transmission: 0,
      /* 平面配色（分册 02 §3.1）：暖铜，三段明暗 */
      flatStops: [s(0, 0.42, 0.24, 0.10), s(0.25, 0.62, 0.38, 0.17), s(0.5, 0.86, 0.56, 0.28), s(0.75, 0.95, 0.70, 0.42), s(1, 0.58, 0.34, 0.15)],
      flatSheen: 0.65, flatAniso: 0, flatEdgePx: 24, flatGrain: 0.08,
      desc: '暖铜 · 环境反射强化',
    },
    silver: {
      name: '白银',
      baseColor: [225, 228, 232],
      ambient: 0.2, diffuse: 0.45, specular: 0.75,
      shininess: 60, metallic: 0.95, roughness: 0.14, ior: 1.0,
      hologram: false, hueShiftSpeed: 0, hologramStrength: 0,
      envStrength: 0, facetScale: 0, facetTilt: 0,
      sparkle: 0, dispersion: 0, transmission: 0,
      /* 平面配色（分册 02 §3.2 + §4.1 M1/02-Q5：C2 降到 0.84、C3 降到 0.92 与钻石拉开） */
      flatStops: [s(0, 0.44, 0.45, 0.47), s(0.25, 0.62, 0.64, 0.66), s(0.5, 0.80, 0.81, 0.83), s(0.75, 0.92, 0.93, 0.94), s(1, 0.60, 0.62, 0.65)],
      flatSheen: 0.75, flatAniso: 0, flatEdgePx: 20, flatGrain: 0.06,
      desc: '冷色金属 · 高反射',
    },
    gold: {
      name: '黄金',
      baseColor: [255, 215, 0],
      ambient: 0.22, diffuse: 0.5, specular: 0.65,
      shininess: 42, metallic: 0.92, roughness: 0.18, ior: 1.0,
      hologram: false, hueShiftSpeed: 0, hologramStrength: 0,
      envStrength: 0, facetScale: 0, facetTilt: 0,
      sparkle: 0, dispersion: 0, transmission: 0,
      /* 平面配色（分册 02 §3.3）：C2 降饱和避免 mediump 三通道饱和 */
      flatStops: [s(0, 0.40, 0.30, 0.06), s(0.25, 0.68, 0.52, 0.10), s(0.5, 0.93, 0.78, 0.22), s(0.75, 1.00, 0.93, 0.55), s(1, 0.62, 0.46, 0.08)],
      flatSheen: 0.70, flatAniso: 0, flatEdgePx: 24, flatGrain: 0.05,
      desc: '经典徽章金 · 温润高光',
    },
    platinum: {
      name: '铂金',
      baseColor: [205, 203, 197],
      ambient: 0.16, diffuse: 0.30, specular: 0.82,
      shininess: 150, metallic: 1.0, roughness: 0.05, ior: 1.0,
      hologram: false, hueShiftSpeed: 0, hologramStrength: 0,
      envStrength: 0.60, facetScale: 0, facetTilt: 0,
      sparkle: 0, dispersion: 0, transmission: 0,
      /* 平面配色（分册 02 §3.4）：直接取参考图铂金的分位数 */
      flatStops: [s(0, 0.21, 0.21, 0.20), s(0.25, 0.35, 0.35, 0.35), s(0.5, 0.52, 0.51, 0.53), s(0.75, 0.79, 0.79, 0.80), s(1, 0.56, 0.55, 0.57)],
      flatSheen: 0.80, flatAniso: 0, flatEdgePx: 18, flatGrain: 0.12,
      desc: '镜面铂金 · 暗体亮带',
    },
    diamond: {
      name: '钻石',
      baseColor: [246, 250, 255],
      ambient: 0.10, diffuse: 0.10, specular: 0.95,
      shininess: 200, metallic: 0.0, roughness: 0.02, ior: 2.42,
      hologram: false, hueShiftSpeed: 0, hologramStrength: 0,
      envStrength: 0.55, facetScale: 72, facetTilt: 0.55,
      sparkle: 1.0, dispersion: 1.15, transmission: 0.55,
      /* 平面配色（分册 02 §3.5）：近白，靠 flatGrain 做碎面闪烁；整体比银亮一档 */
      flatStops: [s(0, 0.58, 0.58, 0.59), s(0.25, 0.80, 0.80, 0.81), s(0.5, 0.94, 0.94, 0.95), s(0.75, 1.00, 1.00, 1.00), s(1, 0.78, 0.78, 0.80)],
      flatSheen: 0.90, flatAniso: 0.85, flatEdgePx: 12, flatGrain: 0.45,
      desc: '碎面折射 · 色散火彩',
    },
    hologram: {
      name: '全息幻彩',
      baseColor: [255, 255, 255],
      ambient: 0.15, diffuse: 0.2, specular: 0.85,
      shininess: 120, metallic: 0.3, roughness: 0.05, ior: 1.0,
      hologram: true, hueShiftSpeed: 1.2, hologramStrength: 0.45,
      envStrength: 0, facetScale: 0, facetTilt: 0,
      sparkle: 0, dispersion: 0, transmission: 0,
      /* 平面配色（分册 02 §3.6）：参考图跨色相 品红→紫→青蓝 */
      flatStops: [s(0, 0.95, 0.70, 0.94), s(0.25, 0.86, 0.72, 0.95), s(0.5, 0.83, 0.78, 0.92), s(0.75, 0.56, 0.80, 0.92), s(1, 0.48, 0.70, 0.88)],
      flatSheen: 0.45, flatAniso: 0.70, flatEdgePx: 40, flatGrain: 0.22,
      desc: 'RGB 色散 · 色相随时间滚动',
    },
    /* 木制（2026-12-03 新增，分册 02 §3.7）：参考图木制的暖棕 + 高颗粒做木纹 */
    wood: {
      name: '木制',
      baseColor: [150, 105, 72],
      ambient: 0.30, diffuse: 0.62, specular: 0.18,
      shininess: 12, metallic: 0.0, roughness: 0.72, ior: 1.0,
      hologram: false, hueShiftSpeed: 0, hologramStrength: 0,
      envStrength: 0.10, facetScale: 0, facetTilt: 0,
      sparkle: 0, dispersion: 0, transmission: 0,
      flatStops: [s(0, 0.32, 0.23, 0.16), s(0.25, 0.51, 0.35, 0.25), s(0.5, 0.58, 0.41, 0.29), s(0.75, 0.45, 0.32, 0.23), s(1, 0.38, 0.27, 0.19)],
      flatSheen: 0.15, flatAniso: 0.55, flatEdgePx: 32, flatGrain: 0.28,
      desc: '暖棕木纹 · 哑光质感',
    },
  };

  // 材质映射规则说明：
  // - roughness 越小 shininess 越高（预设中已对应）
  // - metallic 越高，高光越接近基础色（shader 中 mix(白, base, metallic)）
  // - 钻石 ior=2.42 驱动菲涅尔边缘提亮
  // - 全息按法线方向偏移 RGB 通道并随时间滚动色相
  // - envStrength > 0 时追加程序化环境反射（方向跟随 uLightDir）；
  //   它抬升的是暗部与斜面反射带，不是整体提亮（见方案 01 分册 4.2）

  /** 槽序锁定：前 6 项与 LUT 槽位 1..6 一一对应，禁止重排（test-materials.cjs 冻结）；
   *  新增材质只能**追加**在末尾。 */
  const KEYS = ['copper', 'silver', 'gold', 'platinum', 'diamond', 'hologram', 'wood'];

  /**
   * 材质 key → LUT 槽位（唯一真源）。禁止在 UI / 渲染 / 测试里按下标硬编码。
   * 槽 7 = INHERIT（跟随图案层）、槽 8 = COLORIZE（自动配色）为保留槽，材质不得占用；
   * 木制（2026-12-03 新增）按主控裁决使用槽 9，COLORIZE 保持 8。
   */
  const SLOT_OF = {
    copper: 1, silver: 2, gold: 3, platinum: 4, diamond: 5, hologram: 6, wood: 9,
  };

  /** 图集 A 通道可表达的槽位上界（0..15，4 位；bit7 为"有内容"标志） */
  const TOTAL_SLOTS = 16;

  /** 字段清单；顺序即文档顺序，测试按此逐项断言 */
  const FIELDS = [
    'baseColor', 'ambient', 'diffuse', 'specular', 'shininess', 'metallic', 'roughness',
    'ior', 'hologram', 'hueShiftSpeed', 'hologramStrength',
    'envStrength', 'facetScale', 'facetTilt', 'sparkle', 'dispersion', 'transmission',
    'flatStops', 'flatSheen', 'flatAniso', 'flatEdgePx', 'flatGrain',
    'name', 'desc', 'key',
  ];

  /** 数值字段约束（方案 00 总册 3.3）：越界一律 clamp，不抛异常 */
  const RANGE = {
    ambient: [0, 1], diffuse: [0, 1], specular: [0, 1], metallic: [0, 1],
    hologramStrength: [0, 1], sparkle: [0, 1], transmission: [0, 1], facetTilt: [0, 1],
    shininess: [1, 200], roughness: [0.01, 1], ior: [1, 2.55],
    hueShiftSpeed: [0, 2], envStrength: [0, 2], dispersion: [0, 2], facetScale: [0, 255],
    /* 平面配色（文本层）：高光泽 / 各向异性 / 颗粒 0..1，边带宽 8..64 px@2048 */
    flatSheen: [0, 1], flatAniso: [0, 1], flatGrain: [0, 1], flatEdgePx: [8, 64],
  };

  const FLAT_MAX_STOPS = 8;

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const num = (v, d) => (typeof v === 'number' && isFinite(v)) ? v : d;

  /**
   * 规范化平面配色色带（纯函数）：
   * - 非数组 / 长度 < 2 → 用 baseColor 生成两端同色的默认色带；
   * - 逐点 clamp `at` 到 [0,1]、rgb 各通道到 [0,1]；
   * - 按 at 升序排序；
   * - 超过 FLAT_MAX_STOPS 截断。
   * @param {any} stops  原始色带
   * @param {number[]} baseColor  0..255 整数三元组（用于生成默认色带）
   * @returns {{at:number, rgb:number[]}[]} 至少 2 个点、at 严格升序
   */
  function normalizeStops(stops, baseColor) {
    const base = Array.isArray(baseColor) && baseColor.length === 3
      ? baseColor.map(v => clamp((Number(v) || 0) / 255, 0, 1))
      : [0.5, 0.5, 0.5];
    if (!Array.isArray(stops) || stops.length < 2) {
      return [{ at: 0, rgb: base.slice() }, { at: 1, rgb: base.slice() }];
    }
    const out = [];
    for (const st of stops) {
      if (!st || typeof st !== 'object') continue;
      const at = clamp(num(st.at, 0), 0, 1);
      const rgb = Array.isArray(st.rgb) && st.rgb.length === 3
        ? st.rgb.map(v => clamp(num(v, 0), 0, 1))
        : base.slice();
      out.push({ at, rgb });
    }
    if (out.length < 2) return [{ at: 0, rgb: base.slice() }, { at: 1, rgb: base.slice() }];
    out.sort((a, b) => a.at - b.at);
    /* at 必须严格升序：重复位置会让折线出现零宽段（片元 flatRamp 除以 0） */
    for (let i = 1; i < out.length; i++) {
      if (out[i].at <= out[i - 1].at) out[i].at = Math.min(1, out[i - 1].at + 1e-4);
    }
    return out.slice(0, FLAT_MAX_STOPS);
  }

  /** 纯函数：把任意材质对象收敛到合法范围（越界 clamp、facetScale 取整、色带规范化） */
  function sanitize(m) {
    const o = { ...(m || {}) };
    if (!Array.isArray(o.baseColor) || o.baseColor.length !== 3) o.baseColor = [200, 200, 200];
    o.baseColor = o.baseColor.map(v => Math.round(clamp(Number(v) || 0, 0, 255)));
    for (const k of Object.keys(RANGE)) {
      const [a, b] = RANGE[k];
      const v = Number(o[k]);
      o[k] = Number.isFinite(v) ? clamp(v, a, b) : a;
    }
    o.facetScale = Math.round(o.facetScale);
    o.hologram = !!o.hologram;
    o.flatStops = normalizeStops(o.flatStops, o.baseColor);
    if (!o.name) o.name = o.key || '未命名';
    if (!o.desc) o.desc = '';
    return o;
  }

  NS.materials = { PRESETS, KEYS, SLOT_OF, TOTAL_SLOTS, FIELDS, RANGE, sanitize, normalizeStops };
})();
