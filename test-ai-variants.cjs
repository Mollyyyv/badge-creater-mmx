/*!
 * test-ai-variants.cjs — 变体引擎单测（纯函数，无网络）
 * 运行：node test-ai-variants.cjs
 * 依据：plan/2026-12-07_文生图提示词体系与多图审美学习方案/02-variant-engine.md
 */
'use strict';

let V;
try {
  V = require('./server/ai/variants.js');
} catch (e) {
  console.error('FAIL: server/ai/variants.js 未实现 — ' + e.code);
  process.exit(1);
}

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗ ' + m); } };
const eq = (a, b, m) => ok(a === b, `${m}（期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}）`);

const json = x => JSON.stringify(x);
const sig = v => V.signature(v);
const prefsOf = (axis, bias, counts, n, confidence) => ({
  applied: [{ axis, bias }],
  axes: { [axis]: { bias, counts: counts || { [bias]: n }, n, confidence } },
});

/* ---------- 1. 轴表完整性 ---------- */
eq(V.MAX_VARIANTS, 4, 'MAX_VARIANTS=4');
eq(Object.keys(V.VARIANT_AXES).length, 6, '6 个轴');
eq(V.AXIS_ORDER.join(','), 'composition,line,scale,ornament,view,margin', 'AXIS_ORDER 顺序');

let total = 0, nonNeutral = 0;
for (const axis of V.AXIS_ORDER) {
  const a = V.VARIANT_AXES[axis];
  ok(!!a && Array.isArray(a.levels) && a.levels.length >= 2, `${axis} 至少 2 档`);
  for (const lv of a.levels) {
    total++;
    ok(typeof lv.label === 'string' && lv.label.length > 0 && lv.label.length <= 8, `${axis}-${lv.key} 标签 ≤8 字`);
    ok(typeof lv.patch === 'string', `${axis}-${lv.key} patch 为字符串`);
    if (lv.neutral) {
      eq(lv.patch, '', `${axis}-${lv.key} 中性档无补丁`);
    } else {
      nonNeutral++;
      ok(lv.patch.length > 0 && lv.patch.length <= 120, `${axis}-${lv.key} 补丁非空且 ≤120 字`);
      ok(lv.patch.includes('不形成外框') && lv.patch.includes('不进入背景'), `${axis}-${lv.key} 补丁含防外框声明`);
      ok(typeof lv.phrase === 'string' && lv.phrase.length > 0, `${axis}-${lv.key} 有偏好短语`);
    }
  }
}
eq(total, 17, '共 17 个变体');
eq(nonNeutral, 11, '非中性档 11 个');

/* ---------- 2. 确定性 ---------- */
for (const n of [1, 2, 3, 4]) {
  for (const d of ['simple', 'standard', 'rich']) {
    eq(json(V.plan({ count: n, prefs: null, detail: d })), json(V.plan({ count: n, prefs: null, detail: d })), `plan(${n},${d}) 两次结果相同`);
  }
}
const p2 = prefsOf('line', 'bold', { bold: 2 }, 2, 1);
eq(json(V.plan({ count: 3, prefs: p2, detail: 'standard' })), json(V.plan({ count: 3, prefs: p2, detail: 'standard' })), '带画像 plan 也确定');

/* ---------- 3. 数量 ---------- */
for (const n of [1, 2, 3, 4]) {
  eq(V.plan({ count: n, prefs: null, detail: 'standard' }).length, n, `N=${n} 计划长度`);
}
eq(V.plan({ count: 9, prefs: null, detail: 'standard' }).length, 4, 'N=9 夹到 4');
eq(V.plan({ count: 0, prefs: null, detail: 'standard' }).length, 1, 'N=0 夹到 1');
eq(V.plan({ count: -3, prefs: null, detail: 'standard' }).length, 1, 'N=-3 夹到 1');
eq(V.plan({ count: 2.7, prefs: null, detail: 'standard' }).length, 2, 'N=2.7 取整为 2');

/* ---------- 4. 互不重复 ---------- */
for (const n of [2, 3, 4]) {
  for (const d of ['simple', 'standard', 'rich']) {
    for (const pf of [null, p2, prefsOf('composition', 'symmetric', { symmetric: 2 }, 2, 1)]) {
      const plan = V.plan({ count: n, prefs: pf, detail: d });
      const sigs = plan.map(sig);
      eq(new Set(sigs).size, sigs.length, `N=${n}/${d} 变体两两不同`);
    }
  }
}

/* ---------- 5. 互斥（X1–X6） ---------- */
function hasExclusive(plan) {
  const ids = plan.map(v => v.id);
  for (const [a, b] of V.EXCLUSIVE) {
    if (ids.includes(a) && ids.includes(b)) return a + ' + ' + b;
  }
  const axes = plan.map(v => v.axes[0].axis);
  if (new Set(axes).size !== axes.length) return '同轴重复';
  return '';
}
for (const n of [1, 2, 3, 4]) {
  for (const d of ['simple', 'standard', 'rich']) {
    eq(hasExclusive(V.plan({ count: n, prefs: null, detail: d })), '', `N=${n}/${d} 无互斥冲突`);
  }
}
/* 画像逼近互斥：偏好 symmetric 时不会同时给出 view-diagonal */
const sym = prefsOf('composition', 'symmetric', { symmetric: 3 }, 3, 1);
eq(hasExclusive(V.plan({ count: 4, prefs: sym, detail: 'standard' })), '', '偏好对称时不出现对角视角');

/* ---------- 6. 无画像时 = 中性优先（N=1 出基准；N≥3 必出现偏转，N=2 允许两张都是基准侧） ---------- */
for (const d of ['simple', 'standard', 'rich']) {
  ok(!V.plan({ count: 1, prefs: null, detail: d })[0].promptPatch, `N=1/${d} 无画像 → 基准提示词（patch 为空）`);
  ok(!V.plan({ count: 2, prefs: null, detail: d })[0].promptPatch, `N=2/${d} 首张仍为基准`);
  ok(V.plan({ count: 3, prefs: null, detail: d }).some(v => v.promptPatch), `N=3/${d} 至少一张有偏转`);
  ok(V.plan({ count: 4, prefs: null, detail: d }).filter(v => v.promptPatch).length >= 2, `N=4/${d} 至少两张有偏转`);
}

/* ---------- 7. 画像覆盖：applied 轴必须出现，且排在前面 ---------- */
const boldPlan = V.plan({ count: 1, prefs: p2, detail: 'standard' });
eq(boldPlan.length, 1, '偏好时 N=1 仍 1 张');
eq(boldPlan[0].id, 'line-bold', '偏好粗线时 N=1 得到 line-bold');
ok(boldPlan[0].score > 0, '命中画像的变体得分 >0');
const boldPlan3 = V.plan({ count: 3, prefs: p2, detail: 'standard' });
ok(boldPlan3.some(v => v.id === 'line-bold'), '偏好粗线时 N=3 必含 line-bold');
eq(boldPlan3[0].id, 'line-bold', '命中画像的变体排第一');

const symPlan2 = V.plan({ count: 2, prefs: sym, detail: 'standard' });
ok(symPlan2.some(v => v.id === 'composition-symmetric'), '偏好对称时 N=2 必含 symmetric');

/* 两个 applied 轴同时生效 */
const twoApplied = {
  applied: [{ axis: 'line', bias: 'bold' }, { axis: 'composition', bias: 'symmetric' }],
  axes: {
    line: { bias: 'bold', counts: { bold: 2 }, n: 2, confidence: 1 },
    composition: { bias: 'symmetric', counts: { symmetric: 2 }, n: 2, confidence: 1 },
  },
};
const twoPlan = V.plan({ count: 2, prefs: twoApplied, detail: 'standard' });
ok(twoPlan.some(v => v.id === 'line-bold') && twoPlan.some(v => v.id === 'composition-symmetric'), '两个 applied 轴在 N=2 中同时出现');

/* ---------- 8. 偏好短语 ---------- */
eq(V.phraseOf('line', 'bold'), '线条更粗', 'phraseOf(line,bold)');
eq(V.phraseOf('line', 'uniform'), '', '中性档短语为空');
eq(V.phraseOf('nope', 'x'), '', '未知轴短语为空');
const phrases = V.preferencePhrases(twoApplied);
eq(phrases.length, 2, 'preferencePhrases 最多 2 项');
ok(phrases.includes('线条更粗') && phrases.includes('对称正面构图'), '短语内容正确');
eq(V.preferencePhrases(null).length, 0, '无画像 → 无短语');

/* ---------- 9. 注入精度：同一描述 N=3，差异只出现在 1–2 个段落 ---------- */
const P = require('./server/ai/prompt.js');
const plan3 = V.plan({ count: 3, prefs: null, detail: 'standard' });
const texts = plan3.map(v => P.assemblePromptV2({ prompt: '书本与火炬', detail: 'standard', variant: v }).split('\n'));
const baseLines = P.assemblePromptV2({ prompt: '书本与火炬', detail: 'standard' }).split('\n');
for (let i = 0; i < texts.length; i++) {
  const diff = [];
  for (let s = 0; s < baseLines.length; s++) if (texts[i][s] !== baseLines[s]) diff.push(s);
  ok(diff.length <= 1, `第 ${i + 1} 张最多只改 1 段（实际 ${diff.length}）`);
}

/* ---------- 10. build 形状 ---------- */
const one = plan3[0];
ok(typeof one.id === 'string' && one.id.includes('-'), 'id 形如 axis-level');
ok(Array.isArray(one.axes) && one.axes.length === 1 && one.axes[0].axis && one.axes[0].bias, 'axes 长度为 1 且字段齐全');
eq(typeof one.detailPatch, 'string', 'detailPatch 为字符串（本版为空）');
eq(one.detailPatch, '', '本版不做 detailPatch');
eq(typeof one.score, 'number', 'score 为数字');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
