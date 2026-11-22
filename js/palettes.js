/*!
 * palettes.js — 5 套徽章配色方案（每套 7 色）
 * 纯数据 + 纯函数，无 DOM / 无渲染依赖，供「区域填色」颜色展示栏使用。
 * 方案顺序固定：中国风 / 赛博朋克 / 莫兰迪 / 马卡龙 / 金银金属（用户拍板）。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  // 每套 7 色，均为小写 #rrggbb，覆盖该风格在徽章配色中的高频常用色。
  const SCHEMES = [
    {
      id: 'china',
      name: '中国风',
      // 朱红、鎏金、黛青、藏蓝、玉绿、米白、墨黑
      colors: ['#c0392b', '#c9973f', '#2f5d50', '#22456e', '#5fa08c', '#f1e8d8', '#2b2b2b'],
    },
    {
      id: 'cyberpunk',
      name: '赛博朋克',
      // 霓虹粉、电光紫、青蓝、亮青、品红、暗夜蓝、荧光绿
      colors: ['#ff2d78', '#8c1aff', '#3d5afe', '#00e5ff', '#e6008c', '#131a3a', '#39ff88'],
    },
    {
      id: 'morandi',
      name: '莫兰迪',
      // 灰粉、灰蓝、灰绿、藕灰、燕麦、雾紫、炭灰（低饱和高级灰）
      colors: ['#c8a9a0', '#9aa7bc', '#9fb6a4', '#b8a8c0', '#cec3b2', '#a7a3c9', '#5c5f66'],
    },
    {
      id: 'macaron',
      name: '马卡龙',
      // 奶油黄、樱花粉、薄荷绿、天空蓝、香芋紫、杏仁、桃
      colors: ['#f6e3a1', '#f7c1d0', '#bfe6cf', '#b5dcf5', '#d9c4f0', '#f0ddc8', '#ffd6a5'],
    },
    {
      id: 'metal',
      name: '金银金属',
      // 亮金、玫瑰金、香槟金、镜银、白金、青铜、黑铬（金属勋章高频）
      colors: ['#ffcc66', '#e0a899', '#f3d6a2', '#d8dbe0', '#e6eef2', '#b08d57', '#3a3f45'],
    },
  ];

  const byIdObj = {};
  for (const s of SCHEMES) byIdObj[s.id] = s;

  function byId(id) { return byIdObj[id] || null; }
  function colorList(id) { const s = byIdObj[id]; return s ? s.colors : null; }

  NS.palettes = { SCHEMES, byId, colorList };
})();
