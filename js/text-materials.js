/*!
 * text-materials.js — 文本材质特征色表（v2：特征色径向渐变）
 *
 * ⚠ 本文件由 scripts/build-feature-colors.cjs 生成，请勿手改。
 *    重新生成：node scripts/build-feature-colors.cjs
 *
 * 每个材质 5 个特征色（k-means，k=5），按亮度升序：stops[0] 最暗 → stops[4] 最亮。
 * 文本片元不采样贴图，而是按「到笔画边界的距离」在 5 色之间插值：
 *   越靠笔画中心 → 越亮（stops[4]），越贴边 → 越暗（stops[0]）。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  /** 材质表。顺序即色表槽序（index），追加只能放末尾。 */
  const TEXT_MATERIALS = [
    {
      id: "brushed-copper",
      name: "拉丝铜",
      // 5 个特征色（k-means），按亮度升序：stops[0] 最暗 → stops[4] 最亮
      stops: [
        [0.474510, 0.349020, 0.223529],
        [0.533333, 0.403922, 0.278431],
        [0.592157, 0.462745, 0.341176],
        [0.662745, 0.529412, 0.407843],
        [0.729412, 0.600000, 0.474510],
      ],
      gradStrength: 1,
      gradContrast: 1,
      src: "图片/材质/铜.png",
      desc: "暖铜 · 拉丝金属",
    },
    {
      id: "brushed-silver",
      name: "拉丝银",
      // 5 个特征色（k-means），按亮度升序：stops[0] 最暗 → stops[4] 最亮
      stops: [
        [0.345098, 0.376471, 0.423529],
        [0.482353, 0.517647, 0.572549],
        [0.615686, 0.650980, 0.701961],
        [0.741176, 0.768627, 0.811765],
        [0.854902, 0.874510, 0.898039],
      ],
      gradStrength: 1,
      gradContrast: 1,
      src: "图片/材质/银.png",
      desc: "冷银 · 高频拉丝",
    },
    {
      id: "gold-foil",
      name: "金箔",
      // 5 个特征色（k-means），按亮度升序：stops[0] 最暗 → stops[4] 最亮
      stops: [
        [0.643137, 0.427451, 0.043137],
        [0.772549, 0.572549, 0.094118],
        [0.882353, 0.713725, 0.180392],
        [0.956863, 0.835294, 0.286275],
        [0.984314, 0.929412, 0.400000],
      ],
      gradStrength: 1,
      gradContrast: 1.05,
      src: "图片/材质/金.png",
      desc: "金箔 · 褶皱高光",
    },
    {
      id: "wood-grain",
      name: "木纹",
      // 5 个特征色（k-means），按亮度升序：stops[0] 最暗 → stops[4] 最亮
      stops: [
        [0.333333, 0.239216, 0.184314],
        [0.427451, 0.294118, 0.211765],
        [0.509804, 0.356863, 0.250980],
        [0.584314, 0.427451, 0.301961],
        [0.674510, 0.521569, 0.384314],
      ],
      gradStrength: 1.1,
      gradContrast: 1.1,
      src: "图片/材质/木制.png",
      desc: "暖棕木纹 · 哑光",
    },
    {
      id: "diamond-facet",
      name: "钻石切面",
      // 5 个特征色（k-means），按亮度升序：stops[0] 最暗 → stops[4] 最亮
      stops: [
        [0.458824, 0.450980, 0.450980],
        [0.596078, 0.584314, 0.592157],
        [0.721569, 0.721569, 0.729412],
        [0.819608, 0.823529, 0.835294],
        [0.945098, 0.956863, 0.956863],
      ],
      gradStrength: 0.9,
      gradContrast: 1.15,
      src: "图片/材质/钻石材质.png",
      desc: "钻石碎面 · 高亮",
    },
    {
      id: "lazer-holo",
      name: "镭射幻彩",
      // 5 个特征色（k-means），按亮度升序：stops[0] 最暗 → stops[4] 最亮
      stops: [
        [0.321569, 0.517647, 0.674510],
        [0.764706, 0.643137, 0.815686],
        [0.482353, 0.737255, 0.858824],
        [0.913725, 0.811765, 0.933333],
        [0.698039, 0.886275, 0.937255],
      ],
      gradStrength: 0.8,
      gradContrast: 0.95,
      src: "图片/材质/全息幻彩.png",
      desc: "镭射 · 跨色相渐变",
    },
    {
      id: "platinum",
      name: "铂金",
      // 5 个特征色（k-means），按亮度升序：stops[0] 最暗 → stops[4] 最亮
      stops: [
        [0.235294, 0.231373, 0.223529],
        [0.341176, 0.333333, 0.329412],
        [0.474510, 0.470588, 0.482353],
        [0.592157, 0.588235, 0.603922],
        [0.745098, 0.741176, 0.749020],
      ],
      gradStrength: 1.2,
      gradContrast: 1.1,
      src: "图片/材质/铂金.png",
      desc: "镜面铂金 · 强对比",
    },
  ];

  /** 每材质占用色表的 texel 数 */
  const STRIDE = 5;
  /** 色表纹理宽度 */
  const LUT_W = 256;

  /** 材质 id → 槽序；未知返回 -1（调用方回退纯色） */
  function indexOf(id) {
    if (typeof id !== 'string' || !id) return -1;
    for (let i = 0; i < TEXT_MATERIALS.length; i++) {
      if (TEXT_MATERIALS[i].id === id) return i;
    }
    return -1;
  }

  /**
   * 5 点分段线性插值（与片元 GLSL ramp5 逐式对应）。
   * 用 smoothstep 过渡：线性插值会在色点处出现可见折线，金属高光本应平滑衰减。
   * @param {number} t 0..1（越界 clamp）
   * @param {number[][]} stops 5 个 [r,g,b]（0..1）
   * @returns {number[]} [r,g,b]
   */
  function ramp5Js(t, stops) {
    const sstep = (a, b, x) => {
      const u = Math.min(1, Math.max(0, (x - a) / (b - a)));
      return u * u * (3 - 2 * u);
    };
    const x = Math.min(1, Math.max(0, +t || 0));
    const mix = (p, q, u) => [p[0] + (q[0] - p[0]) * u, p[1] + (q[1] - p[1]) * u, p[2] + (q[2] - p[2]) * u];
    const seg = (i) => mix(stops[i], stops[i + 1], sstep(0.25 * i, 0.25 * (i + 1), x));
    /* 与 GLSL 相同的「选中所在段」逻辑：只取 t 落入的那一段 */
    const k = Math.min(3, Math.floor(x / 0.25));
    return seg(x >= 1 ? 3 : k);
  }

  /**
   * 打包色表纹理：256×1 RGBA8，每材质 5 个 texel（RGB = 色值，A = 255）。
   * 片元用 texture2D(uColorLut, vec2((matIdx*5 + i + 0.5)/256, 0.5)) 采样。
   * @returns {{pixels: Uint8Array, res: number, stride: number}}
   */
  function colorLutPixels() {
    const px = new Uint8Array(LUT_W * 4);
    const n = Math.min(TEXT_MATERIALS.length, Math.floor(LUT_W / STRIDE));
    for (let m = 0; m < n; m++) {
      const stops = TEXT_MATERIALS[m].stops || [];
      for (let i = 0; i < STRIDE; i++) {
        const c = stops[Math.min(i, stops.length - 1)] || [0.5, 0.5, 0.5];
        const o = (m * STRIDE + i) * 4;
        px[o] = Math.round(Math.min(1, Math.max(0, c[0])) * 255);
        px[o + 1] = Math.round(Math.min(1, Math.max(0, c[1])) * 255);
        px[o + 2] = Math.round(Math.min(1, Math.max(0, c[2])) * 255);
        px[o + 3] = 255;
      }
    }
    return { pixels: px, res: LUT_W, stride: STRIDE };
  }

  NS.textMaterials = { TEXT_MATERIALS, STRIDE, LUT_W, indexOf, ramp5Js, colorLutPixels };
})();
