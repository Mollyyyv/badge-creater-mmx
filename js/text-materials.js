/*!
 * text-materials.js — 文本材质特征色表（v2 二期：多色径向渐变）
 *
 * ⚠ 本文件由 scripts/build-feature-colors.cjs 生成，请勿手改。
 *    重新生成：node scripts/build-feature-colors.cjs
 *
 * 每个材质 5 或 9 个特征色（k-means），按亮度升序：stops[0] 最暗 → stops[n-1] 最亮。
 * 文本片元不采样贴图，而是按「到笔画中线的距离」在特征色之间插值：
 *   越靠笔画中心 → 越亮（末色），越贴边 → 越暗（首色）。
 *
 * 色表（LUT）统一按 STRIDE = 9 打包：5 色材质用 ramp9Js 重采样到 9 个等距点，
 * 片元因此只需要一条 ramp9 分支。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  /** 材质表。顺序即色表槽序（index），追加只能放末尾。 */
  const TEXT_MATERIALS = [
    {
      id: "brushed-copper",
      name: "拉丝铜",
      // 5 个特征色（k-means，k=5），按亮度升序：stops[0] 最暗 → stops[4] 最亮
      stops: [
        [0.474510, 0.349020, 0.223529],
        [0.533333, 0.403922, 0.278431],
        [0.592157, 0.462745, 0.341176],
        [0.662745, 0.529412, 0.407843],
        [0.729412, 0.600000, 0.474510],
      ],
      blendMode: "luma",
      gradStrength: 1,
      gradContrast: 1,
      src: "图片/材质/铜.png",
      desc: "暖铜 · 拉丝金属",
    },
    {
      id: "brushed-silver",
      name: "拉丝银",
      // 5 个特征色（k-means，k=5），按亮度升序：stops[0] 最暗 → stops[4] 最亮
      stops: [
        [0.341176, 0.368627, 0.415686],
        [0.466667, 0.505882, 0.556863],
        [0.600000, 0.635294, 0.686275],
        [0.729412, 0.756863, 0.800000],
        [0.850980, 0.870588, 0.898039],
      ],
      blendMode: "luma",
      gradStrength: 1,
      gradContrast: 1,
      src: "图片/材质/银.png",
      desc: "冷银 · 高频拉丝",
    },
    {
      id: "gold-foil",
      name: "金箔",
      // 5 个特征色（k-means，k=5），按亮度升序：stops[0] 最暗 → stops[4] 最亮
      stops: [
        [0.639216, 0.419608, 0.039216],
        [0.760784, 0.560784, 0.086275],
        [0.866667, 0.690196, 0.164706],
        [0.949020, 0.815686, 0.266667],
        [0.980392, 0.917647, 0.384314],
      ],
      blendMode: "luma",
      gradStrength: 1,
      gradContrast: 1.05,
      src: "图片/材质/金.png",
      desc: "金箔 · 褶皱高光",
    },
    {
      id: "wood-grain",
      name: "木纹",
      // 5 个特征色（k-means，k=5），按亮度升序：stops[0] 最暗 → stops[4] 最亮
      stops: [
        [0.337255, 0.243137, 0.184314],
        [0.435294, 0.301961, 0.215686],
        [0.517647, 0.364706, 0.254902],
        [0.588235, 0.431373, 0.309804],
        [0.682353, 0.525490, 0.388235],
      ],
      blendMode: "luma",
      gradStrength: 1.1,
      gradContrast: 1.1,
      src: "图片/材质/木制.png",
      desc: "暖棕木纹 · 哑光",
    },
    {
      id: "diamond-facet",
      name: "钻石切面",
      // 9 个特征色（k-means，k=9），按亮度升序：stops[0] 最暗 → stops[8] 最亮
      stops: [
        [0.403922, 0.396078, 0.396078],
        [0.525490, 0.517647, 0.521569],
        [0.611765, 0.603922, 0.611765],
        [0.682353, 0.678431, 0.686275],
        [0.737255, 0.737255, 0.749020],
        [0.796078, 0.796078, 0.800000],
        [0.843137, 0.850980, 0.866667],
        [0.909804, 0.925490, 0.929412],
        [0.980392, 0.984314, 0.980392],
      ],
      blendMode: "luma",
      gradStrength: 0.9,
      gradContrast: 1.15,
      src: "图片/材质/钻石材质.png",
      desc: "钻石碎面 · 高亮",
    },
    {
      id: "lazer-holo",
      name: "镭射幻彩",
      // 9 个特征色（k-means，k=9），按亮度升序：stops[0] 最暗 → stops[8] 最亮
      stops: [
        [0.223529, 0.458824, 0.615686],
        [0.619608, 0.533333, 0.705882],
        [0.368627, 0.639216, 0.776471],
        [0.768627, 0.635294, 0.815686],
        [0.525490, 0.776471, 0.890196],
        [0.890196, 0.725490, 0.898039],
        [0.780392, 0.803922, 0.890196],
        [0.690196, 0.917647, 0.952941],
        [0.937255, 0.862745, 0.956863],
      ],
      blendMode: "hue",
      gradStrength: 0.8,
      gradContrast: 0.95,
      src: "图片/材质/全息幻彩.png",
      desc: "镭射 · 跨色相渐变",
    },
    {
      id: "platinum",
      name: "铂金",
      // 5 个特征色（k-means，k=5），按亮度升序：stops[0] 最暗 → stops[4] 最亮
      stops: [
        [0.239216, 0.235294, 0.231373],
        [0.360784, 0.352941, 0.352941],
        [0.501961, 0.498039, 0.509804],
        [0.615686, 0.607843, 0.623529],
        [0.756863, 0.752941, 0.764706],
      ],
      blendMode: "luma",
      gradStrength: 1.2,
      gradContrast: 1.1,
      src: "图片/材质/铂金.png",
      desc: "镜面铂金 · 强对比",
    },
  ];

  /** 每材质占用色表的 texel 数（固定 9：5 色材质重采样补齐） */
  const STRIDE = 9;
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
   * N 点平滑插值（N = stops.length）。用 smoothstep 过渡：
   * 线性插值会在色点处出现可见折线，金属高光本应平滑衰减。
   * @param {number} t 0..1（越界 clamp）
   * @param {number[][]} stops N 个 [r,g,b]（0..1）
   * @returns {number[]} [r,g,b]
   */
  function ramp9Js(t, stops) {
    const n = stops.length;
    if (n < 2) return (stops[0] || [0.5, 0.5, 0.5]).slice();
    const x = Math.min(1, Math.max(0, +t || 0));
    const k = Math.min(n - 2, Math.floor(x * (n - 1)));
    const local = x * (n - 1) - k;
    const u = local * local * (3 - 2 * local);
    const p = stops[k], q = stops[k + 1];
    return [p[0] + (q[0] - p[0]) * u, p[1] + (q[1] - p[1]) * u, p[2] + (q[2] - p[2]) * u];
  }

  /** 兼容别名：旧代码/测试仍可能调用 ramp5Js（语义已变为「N 点插值」） */
  const ramp5Js = ramp9Js;

  /**
   * 把 N 个特征色重采样成 9 个等距点。
   * ⚠ 不能用「复制末色」补齐：实测 41 个采样点里会有 20 个步长为零，后半个渐变平掉。
   * @returns {number[][]} 9 个 [r,g,b]
   */
  function toNine(stops) {
    if (!stops || !stops.length) return [[0.5, 0.5, 0.5]];
    if (stops.length === 9) return stops;
    const out = [];
    for (let i = 0; i < 9; i++) out.push(ramp9Js(i / 8, stops));
    return out;
  }

  /**
   * 打包色表纹理：256×1 RGBA8，每材质 STRIDE(=9) 个 texel（RGB = 色值，A = 255）。
   * 片元用 texture2D(uColorLut, vec2((matIdx*9 + i + 0.5)/256, 0.5)) 采样。
   * @returns {{pixels: Uint8Array, res: number, stride: number}}
   */
  function colorLutPixels() {
    const px = new Uint8Array(LUT_W * 4);
    const n = Math.min(TEXT_MATERIALS.length, Math.floor(LUT_W / STRIDE));
    for (let m = 0; m < n; m++) {
      const nine = toNine(TEXT_MATERIALS[m].stops || []);
      for (let i = 0; i < STRIDE; i++) {
        const c = nine[Math.min(i, nine.length - 1)] || [0.5, 0.5, 0.5];
        const o = (m * STRIDE + i) * 4;
        px[o] = Math.round(Math.min(1, Math.max(0, c[0])) * 255);
        px[o + 1] = Math.round(Math.min(1, Math.max(0, c[1])) * 255);
        px[o + 2] = Math.round(Math.min(1, Math.max(0, c[2])) * 255);
        px[o + 3] = 255;
      }
    }
    return { pixels: px, res: LUT_W, stride: STRIDE };
  }

  NS.textMaterials = { TEXT_MATERIALS, STRIDE, LUT_W, indexOf, ramp9Js, ramp5Js, toNine, colorLutPixels };
})();
