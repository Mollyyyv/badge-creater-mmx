/*!
 * materials.js — 材质参数包与切换逻辑
 * 统一着色器通过替换材质参数实现不同质感（简化 Blinn-Phong + 程序化环境反射，非完整 PBR）
 *
 * 20 个字段分三类：
 *   · 原 Blinn-Phong 路径（11 个）：baseColor / ambient / diffuse / specular / shininess /
 *     metallic / roughness / ior / hologram / hueShiftSpeed / hologramStrength
 *   · 追加项（6 个，v1.1）：envStrength（环境反射）/ facetScale + facetTilt（碎面）/
 *     sparkle（火花）/ dispersion（火彩）/ transmission（假透底）
 *   · 元信息（3 个）：name / desc / key
 *
 * 已验收材质（黄金 / 白银 / 全息幻彩）的 11 个旧字段禁止改动，6 个追加字段必须为 0 ——
 * 由 test-materials.cjs 冻结断言守护；物料验收阈值见 test-material-calib.cjs。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  const PRESETS = {
    copper: {
      name: '铜',
      baseColor: [214, 132, 64],
      ambient: 0.36, diffuse: 0.45, specular: 0.65,
      shininess: 36, metallic: 0.95, roughness: 0.26, ior: 1.0,
      hologram: false, hueShiftSpeed: 0, hologramStrength: 0,
      envStrength: 0.45, facetScale: 0, facetTilt: 0,
      sparkle: 0, dispersion: 0, transmission: 0,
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
      desc: 'RGB 色散 · 色相随时间滚动',
    },
  };

  // 材质映射规则说明：
  // - roughness 越小 shininess 越高（预设中已对应）
  // - metallic 越高，高光越接近基础色（shader 中 mix(白, base, metallic)）
  // - 钻石 ior=2.42 驱动菲涅尔边缘提亮
  // - 全息按法线方向偏移 RGB 通道并随时间滚动色相
  // - envStrength > 0 时追加程序化环境反射（方向跟随 uLightDir）；
  //   它抬升的是暗部与斜面反射带，不是整体提亮（见方案 01 分册 4.2）

  /** 槽序锁定：1..6 与 LUT 槽位一一对应，禁止重排（test-materials.cjs 冻结） */
  const KEYS = ['copper', 'silver', 'gold', 'platinum', 'diamond', 'hologram'];

  /** 字段清单（20 项）；顺序即文档顺序，测试按此逐项断言 */
  const FIELDS = [
    'baseColor', 'ambient', 'diffuse', 'specular', 'shininess', 'metallic', 'roughness',
    'ior', 'hologram', 'hueShiftSpeed', 'hologramStrength',
    'envStrength', 'facetScale', 'facetTilt', 'sparkle', 'dispersion', 'transmission',
    'name', 'desc', 'key',
  ];

  /** 数值字段约束（方案 00 总册 3.3）：越界一律 clamp，不抛异常 */
  const RANGE = {
    ambient: [0, 1], diffuse: [0, 1], specular: [0, 1], metallic: [0, 1],
    hologramStrength: [0, 1], sparkle: [0, 1], transmission: [0, 1], facetTilt: [0, 1],
    shininess: [1, 200], roughness: [0.01, 1], ior: [1, 2.55],
    hueShiftSpeed: [0, 2], envStrength: [0, 2], dispersion: [0, 2], facetScale: [0, 255],
  };

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  /** 纯函数：把任意材质对象收敛到合法范围（越界 clamp、facetScale 取整） */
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
    if (!o.name) o.name = o.key || '未命名';
    if (!o.desc) o.desc = '';
    return o;
  }

  NS.materials = { PRESETS, KEYS, FIELDS, RANGE, sanitize };
})();
