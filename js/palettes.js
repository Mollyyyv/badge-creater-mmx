/*!
 * palettes.js — 20 套徽章配色方案（每套 8 色，每色带配色角色）
 *
 * 数据源与顺序以 plan/2026-12-01_20套配色体系与智能填色方案/01-palettes-20.md §3 为准，
 * 逐字一致（由 .tmp/gen-palettes.cjs 生成，测试 test-palettes.cjs 冻结核对）。
 *
 * 配色角色（role）——"按类别选色"的前提：
 *   ground    底色：大面积铺底（最大外框）
 *   hint      辅助大面积：次级大块（分隔带 / 留白）
 *   accent    点色：视觉焦点（中心块、放射瓣、主体）
 *   structure 结构色：主体轮廓 / 中等图形块
 *   decor     装饰色：小碎块 / 边框纹样
 *   ink       墨线：勾线（最暗），kind === 'stroke' 的区域专用
 *
 * 纯数据 + 纯函数，无 DOM / 无渲染依赖。
 */
(function () {
  'use strict';
  const NS = window.Badge = window.Badge || {};

  /** 角色枚举（顺序即语义强弱：底色 → 墨线） */
  const ALL_ROLES = ['ground', 'hint', 'accent', 'structure', 'decor', 'ink'];

  /** 全部 20 套，顺序 = 用户给定顺序（第 1 套敦煌壁画 … 第 20 套新古典主义） */
  const SCHEMES = [
  {
    id: 'dunhuang', name: '敦煌壁画', tag: '东方矿物古彩 · 厚重做旧',
    colors: [
      { hex: '#1685a9', name: '石青', role: 'structure' },
      { hex: '#2c9678', name: '石绿', role: 'structure' },
      { hex: '#ff461f', name: '朱砂', role: 'accent' },
      { hex: '#d6a01d', name: '土黄', role: 'accent' },
      { hex: '#955539', name: '赭石', role: 'decor' },
      { hex: '#f0f0f4', name: '铅白', role: 'ground' },
      { hex: '#724838', name: '棕褐', role: 'ink' },
      { hex: '#b88657', name: '驼黄', role: 'decor' }
    ],
  },
  {
    id: 'morandi', name: '莫兰迪', tag: '低灰调 · 静谧柔和',
    colors: [
      { hex: '#8d948d', name: '橄榄灰绿', role: 'structure' },
      { hex: '#6e7f9c', name: '灰蓝', role: 'ink' },
      { hex: '#b5a89c', name: '暖驼', role: 'hint' },
      { hex: '#cc9f6d', name: '赭黄', role: 'accent' },
      { hex: '#94a89a', name: '桉叶绿', role: 'structure' },
      { hex: '#d1c7b7', name: '沙米色', role: 'ground' },
      { hex: '#7e8d98', name: '钢灰蓝', role: 'decor' },
      { hex: '#f2efe4', name: '奶白', role: 'accent' }
    ],
  },
  {
    id: 'vangogh', name: '梵高后印象', tag: '高饱和 · 热烈笔触',
    colors: [
      { hex: '#ffd300', name: '向日葵黄', role: 'ground' },
      { hex: '#1a4780', name: '星空蓝', role: 'accent' },
      { hex: '#477a42', name: '普罗旺斯绿', role: 'structure' },
      { hex: '#d13b27', name: '罂粟红', role: 'accent' },
      { hex: '#7b4b94', name: '暮紫', role: 'structure' },
      { hex: '#e69535', name: '阿尔勒橙', role: 'decor' },
      { hex: '#263248', name: '深靛', role: 'ink' },
      { hex: '#c9a036', name: '麦黄', role: 'decor' }
    ],
  },
  {
    id: 'bauhaus', name: '包豪斯/蒙德里安', tag: '纯粹硬边 · 现代抽象',
    colors: [
      { hex: '#c8302a', name: '正红', role: 'accent' },
      { hex: '#e8c018', name: '镉黄', role: 'accent' },
      { hex: '#1e3878', name: '群青蓝', role: 'structure' },
      { hex: '#000000', name: '纯黑', role: 'ink' },
      { hex: '#f5f5f5', name: '纸白', role: 'ground' },
      { hex: '#666666', name: '中性灰', role: 'decor' },
      { hex: '#227755', name: '深绿', role: 'structure' },
      { hex: '#992266', name: '品紫', role: 'hint' }
    ],
  },
  {
    id: 'macaron', name: '马卡龙', tag: '清浅甜软 · 高明度低饱和',
    colors: [
      { hex: '#ffb6c1', name: '浅桃粉', role: 'structure' },
      { hex: '#87ceeb', name: '晴空蓝', role: 'accent' },
      { hex: '#b5e7b5', name: '薄荷绿', role: 'structure' },
      { hex: '#ffe799', name: '奶黄', role: 'ground' },
      { hex: '#c8b6e2', name: '香芋紫', role: 'ink' },
      { hex: '#ffc8a2', name: '浅橘', role: 'decor' },
      { hex: '#92d8d8', name: '浅青', role: 'accent' },
      { hex: '#f7d7e4', name: '裸粉', role: 'hint' }
    ],
  },
  {
    id: 'gothic', name: '哥特浪漫暮色', tag: '深沉忧郁 · 氛围暗调',
    colors: [
      { hex: '#2c3a5a', name: '普鲁士晚蓝', role: 'structure' },
      { hex: '#a83028', name: '朱红', role: 'accent' },
      { hex: '#7a4a8a', name: '暗堇紫', role: 'structure' },
      { hex: '#a8a8a0', name: '雾灰', role: 'decor' },
      { hex: '#c88a4a', name: '浅橙褐', role: 'accent' },
      { hex: '#1b1a18', name: '炭黑', role: 'ink' },
      { hex: '#50594b', name: '暗苔绿', role: 'hint' },
      { hex: '#d4b89e', name: '淡土色', role: 'ground' }
    ],
  },
  {
    id: 'ukiyoe', name: '浮世绘', tag: '和风版画 · 对比利落',
    colors: [
      { hex: '#184479', name: '浓绀', role: 'structure' },
      { hex: '#d82e2f', name: '绯红', role: 'accent' },
      { hex: '#f2b84b', name: '山吹黄', role: 'accent' },
      { hex: '#437959', name: '若草绿', role: 'structure' },
      { hex: '#7a548c', name: '藤紫', role: 'decor' },
      { hex: '#e8d9c7', name: '和纸米', role: 'ground' },
      { hex: '#996543', name: '茶褐', role: 'decor' },
      { hex: '#333333', name: '墨黑', role: 'ink' }
    ],
  },
  {
    id: 'klein', name: '克莱因蓝', tag: '深蓝主导 · 当代先锋',
    colors: [
      { hex: '#002fa7', name: '克莱因蓝', role: 'structure' },
      { hex: '#e6212a', name: '正红', role: 'accent' },
      { hex: '#ffd600', name: '亮黄', role: 'accent' },
      { hex: '#ffffff', name: '纯白', role: 'ground' },
      { hex: '#222222', name: '炭黑', role: 'ink' },
      { hex: '#708090', name: '石板灰', role: 'hint' },
      { hex: '#c4a484', name: '裸棕', role: 'decor' },
      { hex: '#90ee90', name: '浅草绿', role: 'structure' }
    ],
  },
  {
    id: 'nouveau', name: '新艺术', tag: '曲线植物 · 柔美复古',
    colors: [
      { hex: '#4a7c59', name: '常春藤绿', role: 'structure' },
      { hex: '#c95858', name: '玫瑰砖红', role: 'accent' },
      { hex: '#795695', name: '鸢尾紫', role: 'structure' },
      { hex: '#e6b968', name: '蜜金', role: 'accent' },
      { hex: '#2a4365', name: '深青蓝', role: 'ink' },
      { hex: '#dcd0b8', name: '亚麻米', role: 'ground' },
      { hex: '#8c5a38', name: '橡棕', role: 'decor' },
      { hex: '#52796f', name: '灰湖绿', role: 'hint' }
    ],
  },
  {
    id: 'maghreb', name: '北非马格里布土陶', tag: '沙漠土著 · 大地暖调',
    colors: [
      { hex: '#b96d40', name: '陶土红', role: 'accent' },
      { hex: '#e2a249', name: '沙金', role: 'accent' },
      { hex: '#745942', name: '棕土', role: 'hint' },
      { hex: '#3a5f70', name: '荒漠蓝', role: 'structure' },
      { hex: '#a3b899', name: '干草绿', role: 'structure' },
      { hex: '#f0d9c0', name: '浅沙米', role: 'ground' },
      { hex: '#6b3e26', name: '深陶褐', role: 'ink' },
      { hex: '#918175', name: '岩灰', role: 'decor' }
    ],
  },
  {
    id: 'cyberpunk', name: '赛博朋克霓虹', tag: '高对比夜景 · 科幻',
    colors: [
      { hex: '#ff0099', name: '洋红霓虹', role: 'accent' },
      { hex: '#00ffff', name: '青蓝霓虹', role: 'ground' },
      { hex: '#ffcc00', name: '电光黄', role: 'accent' },
      { hex: '#220044', name: '暗紫底', role: 'ink' },
      { hex: '#112233', name: '午夜黑蓝', role: 'structure' },
      { hex: '#ff4422', name: '橘红', role: 'structure' },
      { hex: '#33dd77', name: '荧光绿', role: 'hint' },
      { hex: '#7744ff', name: '电光紫', role: 'decor' }
    ],
  },
  {
    id: 'song', name: '宋代青绿山水', tag: '中国古典青绿 · 雅致',
    colors: [
      { hex: '#1a5f7a', name: '石青', role: 'structure' },
      { hex: '#2e8b57', name: '石绿', role: 'accent' },
      { hex: '#8d6e4e', name: '赭石', role: 'hint' },
      { hex: '#f2ead3', name: '绢本米白', role: 'ground' },
      { hex: '#547a76', name: '灰青', role: 'structure' },
      { hex: '#bc8f6a', name: '浅褐', role: 'decor' },
      { hex: '#354f52', name: '深苍', role: 'ink' },
      { hex: '#d4b483', name: '藤黄', role: 'accent' }
    ],
  },
  {
    id: 'rococo', name: '洛可可', tag: '柔媚宫廷 · 粉金轻甜',
    colors: [
      { hex: '#f8c8dc', name: '蔷薇粉', role: 'structure' },
      { hex: '#b8d8d8', name: '灰湖蓝', role: 'decor' },
      { hex: '#e7c873', name: '鎏金', role: 'accent' },
      { hex: '#97b997', name: '鼠尾草绿', role: 'structure' },
      { hex: '#d8a7b1', name: '豆沙玫', role: 'hint' },
      { hex: '#f3ead6', name: '奶杏', role: 'ground' },
      { hex: '#728a96', name: '灰钢蓝', role: 'ink' },
      { hex: '#a67c87', name: '暗玫瑰', role: 'accent' }
    ],
  },
  {
    id: 'kodak', name: '柯达金胶卷', tag: '暖调胶片 · 颗粒感',
    colors: [
      { hex: '#d97757', name: '落日橘', role: 'accent' },
      { hex: '#547b94', name: '胶片蓝', role: 'structure' },
      { hex: '#c9a267', name: '旧金棕', role: 'hint' },
      { hex: '#839e78', name: '灰草绿', role: 'structure' },
      { hex: '#b85450', name: '砖红', role: 'accent' },
      { hex: '#f0e6d2', name: '底片米', role: 'ground' },
      { hex: '#4a4a48', name: '炭灰', role: 'ink' },
      { hex: '#725448', name: '可可褐', role: 'decor' }
    ],
  },
  {
    id: 'fauvism', name: '野兽派', tag: '大胆强对比 · 主观色彩',
    colors: [
      { hex: '#ff3333', name: '烈红', role: 'accent' },
      { hex: '#ffbb00', name: '浓橙黄', role: 'accent' },
      { hex: '#228833', name: '翠野绿', role: 'structure' },
      { hex: '#2244bb', name: '宝蓝', role: 'structure' },
      { hex: '#aa2288', name: '艳紫', role: 'decor' },
      { hex: '#ff8822', name: '蜜橘', role: 'hint' },
      { hex: '#111111', name: '浓黑', role: 'ink' },
      { hex: '#f5f0e1', name: '粗麻布白', role: 'ground' }
    ],
  },
  {
    id: 'seine', name: '印象派塞纳河畔', tag: '天光朦胧 · 空气感',
    colors: [
      { hex: '#8cb4d2', name: '雾蓝', role: 'structure' },
      { hex: '#94c9a9', name: '河绿', role: 'structure' },
      { hex: '#e8b88d', name: '夕照杏', role: 'hint' },
      { hex: '#d77868', name: '浅砖红', role: 'accent' },
      { hex: '#c4d8e2', name: '云灰蓝', role: 'accent' },
      { hex: '#b4b897', name: '灰橄榄', role: 'decor' },
      { hex: '#f6e8d4', name: '柔光米', role: 'ground' },
      { hex: '#607886', name: '深河蓝', role: 'ink' }
    ],
  },
  {
    id: 'maya', name: '玛雅古文明壁画', tag: '美洲古彩绘 · 浓烈原始',
    colors: [
      { hex: '#b22727', name: '玛雅红', role: 'structure' },
      { hex: '#166b66', name: '松石青', role: 'accent' },
      { hex: '#e6a72e', name: '玉米黄', role: 'accent' },
      { hex: '#583e2e', name: '乌木棕', role: 'ink' },
      { hex: '#744284', name: '堇紫', role: 'structure' },
      { hex: '#d4c2a8', name: '石灰石米', role: 'ground' },
      { hex: '#3a734f', name: '雨林绿', role: 'hint' },
      { hex: '#966c48', name: '土赭', role: 'decor' }
    ],
  },
  {
    id: 'nordic', name: '北欧极简', tag: '低饱和清冷 · 安静',
    colors: [
      { hex: '#d1d9dd', name: '浅灰蓝', role: 'structure' },
      { hex: '#a3b899', name: '苔藓绿', role: 'accent' },
      { hex: '#e8dcca', name: '燕麦色', role: 'hint' },
      { hex: '#8a7968', name: '暖棕灰', role: 'decor' },
      { hex: '#647480', name: '岩灰蓝', role: 'structure' },
      { hex: '#c7b8a5', name: '浅驼', role: 'ground' },
      { hex: '#4f5959', name: '炭灰绿', role: 'ink' },
      { hex: '#f7f4ef', name: '本白', role: 'accent' }
    ],
  },
  {
    id: 'baroque', name: '巴洛克暗金油画', tag: '厚重明暗 · 华丽肃穆',
    colors: [
      { hex: '#7c1d1d', name: '酒红', role: 'accent' },
      { hex: '#9e7b2f', name: '古金', role: 'accent' },
      { hex: '#243b53', name: '深夜蓝', role: 'ink' },
      { hex: '#394936', name: '墨绿', role: 'structure' },
      { hex: '#593535', name: '暗棕红', role: 'structure' },
      { hex: '#d4c8b0', name: '画布米', role: 'ground' },
      { hex: '#474747', name: '中性深灰', role: 'hint' },
      { hex: '#705848', name: '熟褐', role: 'decor' }
    ],
  },
  {
    id: 'neoclassic', name: '新古典主义', tag: '克制典雅 · 素描感',
    colors: [
      { hex: '#31475e', name: '灰蓝', role: 'ink' },
      { hex: '#889689', name: '灰绿', role: 'structure' },
      { hex: '#c8b8a6', name: '浅赭', role: 'hint' },
      { hex: '#946b57', name: '古铜褐', role: 'accent' },
      { hex: '#e9e2d8', name: '石膏白', role: 'ground' },
      { hex: '#595959', name: '中灰', role: 'decor' },
      { hex: '#724040', name: '暗红棕', role: 'accent' },
      { hex: '#405459', name: '青灰', role: 'structure' }
    ],
  },
  ];

  /** 旧方案 id → 新方案 id（一期快照兼容，见方案 01 册 §5） */
  const SCHEME_ID_MIGRATION = { china: 'dunhuang', metal: 'neoclassic' };

  const byIdObj = {};
  for (const s of SCHEMES) byIdObj[s.id] = s;

  function byId(id) { return byIdObj[id] || null; }

  /** 该方案的 8 个 hex（一期 colorList 兼容：保持 string[] 返回形状） */
  function colorList(id) {
    const s = byIdObj[id];
    return s ? s.colors.map(c => c.hex) : null;
  }

  /** 该方案某角色下的 hex 列表（可能为空数组）——分配器的唯一取色入口 */
  function byRole(id, role) {
    const s = byIdObj[id];
    if (!s) return [];
    return s.colors.filter(c => c.role === role).map(c => c.hex);
  }

  /** 角色中文名（UI / 调试用） */
  const ROLE_LABELS = {
    ground: '底色', hint: '辅助', accent: '点色', structure: '结构', decor: '装饰', ink: '墨线',
  };

  /** 旧 id 归一化：未知或已废弃的 id 回落到新 id */
  function normalizeId(id) {
    if (byIdObj[id]) return id;
    const mapped = SCHEME_ID_MIGRATION[id];
    if (mapped && byIdObj[mapped]) return mapped;
    return SCHEMES[0].id;
  }

  NS.palettes = { SCHEMES, byId, colorList, byRole, ALL_ROLES, ROLE_LABELS, SCHEME_ID_MIGRATION, normalizeId };
})();
