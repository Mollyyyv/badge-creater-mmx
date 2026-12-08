/*!
 * variants.js — 变体引擎（同一描述的 N 种不同角度）
 *
 * 设计（plan/2026-12-07_文生图提示词体系与多图审美学习方案/02-variant-engine.md）：
 *  - 6 个正交轴 × 每轴 2–3 档；每张图只在一个轴上偏转，让用户的选择信号干净；
 *  - 每个变体只往一个段落追加一句（≤120 字），其余段与「基准版」逐字相同；
 *  - plan() 为纯函数：不读时钟/随机数/文件，同一 (count, prefs, detail) 必须得到相同计划。
 *
 * 组合规则：
 *  - 第 1 张 = 该 detail 轴顺序的首轴基准档（无画像），或画像偏好档（有画像）；
 *  - 第 2..N 张 = 按轴顺序取「偏转档」，保证每张侧重不同、且不重复轴；
 *  - 画像 applied 的轴必须出现，并排在前面。
 *
 * 文案逐字锁定在 02 册 §2，改文案必须同步文档。
 */
'use strict';

const MAX_VARIANTS = 4;

const AXIS_ORDER = Object.freeze(['composition', 'line', 'scale', 'ornament', 'view', 'margin']);

const AXIS_LABEL = Object.freeze({
  composition: '构图',
  line: '线条',
  scale: '主体比例',
  ornament: '装饰密度',
  view: '视角',
  margin: '留白侧重',
});

const DECLARE_TAIL = '不形成外框，不进入背景。';

/* level: { key, label, neutral, patch, phrase } */
const VARIANT_AXES = Object.freeze({
  composition: Object.freeze({
    label: '构图',
    levels: Object.freeze([
      { key: 'centered', label: '均衡居中', neutral: true, patch: '', phrase: '' },
      { key: 'symmetric', label: '对称正面', neutral: false, phrase: '对称正面构图',
        patch: '此外，整体严格左右对称：中轴线两侧的元素镜像摆放，主体与装饰的大小、位置一一对应，不出现单侧偏移或不对称排版；不形成外框，不进入背景。' },
      { key: 'dynamic', label: '稳中带动感', neutral: false, phrase: '轻量动感构图',
        patch: '此外，在保持居中的前提下加入轻量动感：主体略微倾斜 3°–8°，或让飘带、枝叶、火焰等元素沿同一方向舒展，形成一致的视觉流向；倾斜不造成阅读障碍，不形成外框，不进入背景。' },
    ]),
  }),
  line: Object.freeze({
    label: '线条',
    levels: Object.freeze([
      { key: 'uniform', label: '全线统一粗细', neutral: true, patch: '', phrase: '' },
      { key: 'bold', label: '外轮廓更粗', neutral: false, phrase: '线条更粗',
        patch: '此外，外轮廓线加粗到画面边长的 2.4%–2.8%，内部结构线保持 0.9%–1.3%，形成更强的粗细对比，缩到 64px 仍清晰可辨；线端干净不外扩，不形成外框，不进入背景。' },
      { key: 'fine', label: '线条更细更轻盈', neutral: false, phrase: '线条更细更轻盈',
        patch: '此外，外轮廓线收细到画面边长的 1.4%–1.7%，内部结构线 0.7%–0.9%，整体更轻盈；最细处仍不低于画面边长 0.4%，不断线、不虚化，不形成外框，不进入背景。' },
    ]),
  }),
  scale: Object.freeze({
    label: '主体比例',
    levels: Object.freeze([
      { key: 'medium', label: '主体适中', neutral: true, patch: '', phrase: '' },
      { key: 'large', label: '主体更大', neutral: false, phrase: '主体更大',
        patch: '此外，主体放大到占画面 70%–75%，视觉重心更饱满，四边留白收窄到画面边长 5%–8% 且仍均匀；放大后不裁切主体外轮廓，不形成外框，不进入背景。' },
      { key: 'small', label: '主体偏小', neutral: false, phrase: '主体偏小留白多',
        patch: '此外，主体缩小到占画面 50%–55%，四周留白加大到画面边长 9%–11% 且均匀，构图更透气；不因缩小而简化主体结构，不形成外框，不进入背景。' },
    ]),
  }),
  ornament: Object.freeze({
    label: '装饰密度',
    levels: Object.freeze([
      { key: 'echo', label: '少量同主题装饰', neutral: true, patch: '', phrase: '' },
      { key: 'none', label: '不加任何装饰', neutral: false, phrase: '不加装饰',
        patch: '此外，除主体本身外不加任何装饰元素：不画星形、叶片、光点、飘带，只保留主体轮廓与必要内部结构；不形成外框，不进入背景。' },
      { key: 'rich', label: '对称装饰环绕', neutral: false, phrase: '对称装饰环绕',
        patch: '此外，在主体外围加一圈与主体同主题的对称装饰（例如两侧各一枝同形枝叶、上方一个同形星形），均匀环绕、间距一致、体量明显小于主体，不压盖主体轮廓；不形成外框，不进入背景。' },
    ]),
  }),
  view: Object.freeze({
    label: '视角',
    levels: Object.freeze([
      { key: 'front', label: '正视角', neutral: true, patch: '', phrase: '' },
      { key: 'slight', label: '轻微侧视', neutral: false, phrase: '轻微侧视',
        patch: '此外，采用轻微侧视角（约 15°–25°），露出主体一个侧面以体现体积，但整体仍居中、轮廓完整可辨；不使用强透视或俯仰视角，不形成外框，不进入背景。' },
      { key: 'diagonal', label: '对角构图', neutral: false, phrase: '对角构图',
        patch: '此外，允许主体沿画布对角线方向排布（左下到右上或反之），整体仍居中且最外接框不超出画面 75%；不使用强透视，不形成外框，不进入背景。' },
    ]),
  }),
  margin: Object.freeze({
    label: '留白侧重',
    levels: Object.freeze([
      { key: 'even', label: '留白均匀', neutral: true, patch: '', phrase: '' },
      { key: 'more', label: '留白更多', neutral: false, phrase: '留白更多',
        patch: '此外，画面留白优先：主体保持在 55%–60%，四边留白加大且对称均匀，单侧留白可略多于对侧以形成呼吸感；不因留白而缩小主体结构细节，不形成外框，不进入背景。' },
    ]),
  }),
});

/* 互斥规则（02 册 §3.2）；同轴互斥在 conflicts() 里隐式处理 */
const EXCLUSIVE = Object.freeze([
  Object.freeze(['composition-symmetric', 'view-diagonal']),
  Object.freeze(['composition-symmetric', 'view-slight']),
  Object.freeze(['scale-large', 'margin-more']),
  Object.freeze(['ornament-rich', 'margin-more']),
  Object.freeze(['ornament-rich', 'scale-small']),
]);

/* AXIS_ORDER 轮转起点（02 册 §3.3，【建议】级） */
const START_AXIS = Object.freeze({ simple: 'scale', standard: 'composition', rich: 'ornament' });

const WEIGHT_PREF = 2;
const WEIGHT_COUNT = 0.5;

function levelOf(axis, key) {
  const a = VARIANT_AXES[axis];
  if (!a) return null;
  return a.levels.find(l => l.key === key) || null;
}

function isNeutralOf(axis, key) {
  const lv = levelOf(axis, key);
  return !!(lv && lv.neutral);
}

function levelIndex(axis, key) {
  const a = VARIANT_AXES[axis];
  if (!a) return 0;
  for (let i = 0; i < a.levels.length; i++) if (a.levels[i].key === key) return i;
  return 0;
}

function makeCandidate(axis, level, score) {
  return { axis, level: level.key, id: axis + '-' + level.key, score: Math.round((score || 0) * 100) / 100 };
}

function toVariant(c) {
  const level = levelOf(c.axis, c.level);
  return {
    id: c.id,
    label: level ? level.label : c.level,
    axes: [{ axis: c.axis, bias: c.level }],
    promptPatch: (level && level.patch) || '',
    detailPatch: '',
    score: c.score,
  };
}

/** 画像得分：命中 bias +2；同轴其余正分按最大分归一 × 0.5 */
function scoreOf(axis, levelKey, prefs) {
  let base = 0;
  let bonus = 0;
  const st = prefs && prefs.axes && prefs.axes[axis];
  if (st) {
    if (st.bias === levelKey) base = WEIGHT_PREF;
    const counts = st.counts || {};
    let maxCount = 0;
    for (const k of Object.keys(counts)) maxCount = Math.max(maxCount, Number(counts[k]) || 0);
    if (maxCount > 0) bonus = WEIGHT_COUNT * ((Number(counts[levelKey]) || 0) / maxCount);
  }
  return base + bonus;
}

/** 排序：score 降序 → 轴顺序 → 档位顺序（不含中性优先，中性优先由 plan 的第 1 张处理） */
function cmp(a, b) {
  if (b.score !== a.score) return b.score - a.score;
  const ai = AXIS_ORDER.indexOf(a.axis);
  const bi = AXIS_ORDER.indexOf(b.axis);
  if (ai !== bi) return ai - bi;
  return levelIndex(a.axis, a.level) - levelIndex(b.axis, b.level);
}

function conflicts(id, axis, chosen) {
  for (const c of chosen) {
    if (c.axis === axis) return true;
    for (const pair of EXCLUSIVE) {
      if ((pair[0] === id && pair[1] === c.id) || (pair[1] === id && pair[0] === c.id)) return true;
    }
  }
  return false;
}

function axisOrderFor(detail) {
  const start = START_AXIS[String(detail || 'standard')] || START_AXIS.standard;
  const i = AXIS_ORDER.indexOf(start);
  return AXIS_ORDER.slice(i).concat(AXIS_ORDER.slice(0, i));
}

function appliedAxes(prefs) {
  if (!prefs || !Array.isArray(prefs.applied)) return [];
  return prefs.applied.filter(a => a && VARIANT_AXES[a.axis] && a.bias && !isNeutralOf(a.axis, a.bias));
}

/**
 * 生成变体计划（纯函数）。
 * @param {{count?:number, prefs?:object|null, detail?:string}} opts
 * @returns {Array<object>} Variant[]，长度 min(count, 可用候选)
 */
function plan(opts) {
  const o = opts || {};
  let n = Math.trunc(Number(o.count) || 1);
  if (!Number.isFinite(n) || n < 1) n = 1;
  if (n > MAX_VARIANTS) n = MAX_VARIANTS;
  const prefs = o.prefs || null;
  const detail = String(o.detail || 'standard');
  const order = axisOrderFor(detail);
  const applied = appliedAxes(prefs);
  const appliedSet = new Set(applied.map(a => a.axis));

  /* 全部候选，按分数/轴序排好 */
  const pool = [];
  for (const axis of AXIS_ORDER) {
    for (const lv of VARIANT_AXES[axis].levels) {
      pool.push(makeCandidate(axis, lv, lv.neutral ? 0 : scoreOf(axis, lv.key, prefs)));
    }
  }
  pool.sort(cmp);

  const chosen = [];
  const ids = new Set();
  const take = c => { chosen.push(c); ids.add(c.id); };
  const canTake = c => !ids.has(c.id) && !conflicts(c.id, c.axis, chosen);
  const topOf = axis => pool.find(c => c.axis === axis) || null;
  const neutralOf = axis => pool.find(c => c.axis === axis && isNeutralOf(c.axis, c.level)) || null;
  /* 偏转档优先取「避开本轮已选」的非冲突项（如已选留白更多 → 主体更大冲突，
   * 则同轴改用主体偏小；已选主体更大 → 同时避开不装饰档与留白更多）。 */
  const skewOf = axis => {
    const list = pool.filter(c => c.axis === axis && !isNeutralOf(c.axis, c.level));
    for (let pass = 0; pass < 2; pass++) {
      for (const c of list) {
        if (pass === 0 && conflicts(c.id, c.axis, chosen)) continue;
        if (pass === 1 && ids.has(c.id)) continue;
        if (!isNeutralOf(c.axis, c.level)) {
          if (pass === 1 && conflicts(c.id, c.axis, chosen.filter(x => x.axis !== c.axis))) continue;
          return c;
        }
      }
    }
    return null;
  };

  /* ── 第 1 张：优先画像偏好，否则该 detail 轴顺序的首个基准档 ── */
  if (applied.length) {
    const a = applied[0];
    take({ axis: a.axis, level: a.bias, id: a.axis + '-' + a.bias, score: WEIGHT_PREF });
  } else {
    for (const axis of order) {
      const cand = topOf(axis);
      if (cand && canTake(cand)) { take(cand); break; }
    }
  }

  /* ── 画像其余轴：尽量排在前面 ── */
  for (const a of applied.slice(1)) {
    if (chosen.length >= n) break;
    if (chosen.some(c => c.axis === a.axis)) continue;
    const cand = skewOf(a.axis);
    if (cand && canTake(cand)) take(cand);
  }

  /* ── 第 2..N 张：各轴一个偏转档（不重复轴） ── */
  for (const axis of order) {
    if (chosen.length >= n) break;
    if (chosen.some(c => c.axis === axis)) continue;
    const cand = skewOf(axis);
    if (cand && canTake(cand)) take(cand);
  }

  /* ── 仍不足 N：退让到基准档（图数超过六轴时才会发生） ── */
  if (chosen.length < n) {
    for (const axis of order) {
      if (chosen.length >= n) break;
      if (chosen.some(c => c.axis === axis)) continue;
      const cand = neutralOf(axis);
      if (cand && canTake(cand)) take(cand);
    }
  }

  /* ── 最终兜底：放行任意未选中项，保证张数 ── */
  if (chosen.length < n) {
    for (const c of pool) {
      if (chosen.length >= n) break;
      if (!ids.has(c.id)) take(c);
    }
  }

  /* 画像轴排前，其余保持轴顺序 */
  chosen.sort((a, b) => {
    const pa = appliedSet.has(a.axis) ? 0 : 1;
    const pb = appliedSet.has(b.axis) ? 0 : 1;
    if (pa !== pb) return pa - pb;
    return cmp(a, b);
  });
  return chosen.slice(0, n).map(toVariant);
}

/** 变体签名：用于「两两不同」判定 */
function signature(v) {
  if (!v) return '';
  const axes = Array.isArray(v.axes) ? v.axes : [];
  return axes.map(a => a.axis + ':' + a.bias).join('|');
}

/**
 * 轴档位中文短语（画像【偏好】段用）。
 * @param {string} axis
 * @param {string} level
 * @returns {string} 中性档/未知档返回 ''
 */
function phraseOf(axis, level) {
  const lv = levelOf(axis, level);
  return lv ? lv.phrase || '' : '';
}

/** 把 prefs.summary().applied 转成【偏好】段短语（最多 2 项，confidence 降序） */
function preferencePhrases(prefs) {
  const list = appliedAxes(prefs);
  if (!list.length) return [];
  const conf = a => {
    const st = prefs.axes && prefs.axes[a.axis];
    return st ? Number(st.confidence) || 0 : 0;
  };
  return list
    .slice()
    .sort((x, y) => (conf(y) - conf(x)) || (AXIS_ORDER.indexOf(x.axis) - AXIS_ORDER.indexOf(y.axis)))
    .map(a => phraseOf(a.axis, a.bias))
    .filter(Boolean)
    .slice(0, 2);
}

module.exports = {
  MAX_VARIANTS,
  AXIS_ORDER,
  AXIS_LABEL,
  VARIANT_AXES,
  EXCLUSIVE,
  DECLARE_TAIL,
  plan,
  signature,
  phraseOf,
  preferencePhrases,
  scoreOf,
};
