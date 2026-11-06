/*!
 * materials.js — 材质参数包与切换逻辑
 * 统一着色器通过替换材质参数实现不同质感（简化 Blinn-Phong，非完整 PBR）
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  const PRESETS = {
    copper: {
      name: '铜',
      baseColor: [184, 115, 51],
      ambient: 0.25, diffuse: 0.6, specular: 0.35,
      shininess: 24, metallic: 0.82, roughness: 0.32, ior: 1.0,
      hologram: false, hueShiftSpeed: 0, hologramStrength: 0,
      desc: '暖色金属 · 中高光',
    },
    silver: {
      name: '白银',
      baseColor: [225, 228, 232],
      ambient: 0.2, diffuse: 0.45, specular: 0.75,
      shininess: 60, metallic: 0.95, roughness: 0.14, ior: 1.0,
      hologram: false, hueShiftSpeed: 0, hologramStrength: 0,
      desc: '冷色金属 · 高反射',
    },
    gold: {
      name: '黄金',
      baseColor: [255, 215, 0],
      ambient: 0.22, diffuse: 0.5, specular: 0.65,
      shininess: 42, metallic: 0.92, roughness: 0.18, ior: 1.0,
      hologram: false, hueShiftSpeed: 0, hologramStrength: 0,
      desc: '经典徽章金 · 温润高光',
    },
    platinum: {
      name: '铂金',
      baseColor: [212, 218, 222],
      ambient: 0.2, diffuse: 0.42, specular: 0.82,
      shininess: 90, metallic: 0.97, roughness: 0.08, ior: 1.0,
      hologram: false, hueShiftSpeed: 0, hologramStrength: 0,
      desc: '镜面质感 · 极低粗糙',
    },
    diamond: {
      name: '钻石',
      baseColor: [245, 250, 255],
      ambient: 0.1, diffuse: 0.15, specular: 0.95,
      shininess: 180, metallic: 0.0, roughness: 0.01, ior: 2.42,
      hologram: false, hueShiftSpeed: 0, hologramStrength: 0,
      desc: '高折射率 · 菲涅尔边缘提亮',
    },
    hologram: {
      name: '全息幻彩',
      baseColor: [255, 255, 255],
      ambient: 0.15, diffuse: 0.2, specular: 0.85,
      shininess: 120, metallic: 0.3, roughness: 0.05, ior: 1.0,
      hologram: true, hueShiftSpeed: 1.2, hologramStrength: 0.45,
      desc: 'RGB 色散 · 色相随时间滚动',
    },
  };

  // 材质映射规则说明：
  // - roughness 越小 shininess 越高（预设中已对应）
  // - metallic 越高，高光越接近基础色（shader 中 mix(白, base, metallic)）
  // - 钻石 ior=2.42 驱动菲涅尔边缘提亮
  // - 全息按法线方向偏移 RGB 通道并随时间滚动色相

  const KEYS = ['copper', 'silver', 'gold', 'platinum', 'diamond', 'hologram'];

  NS.materials = { PRESETS, KEYS };
})();
