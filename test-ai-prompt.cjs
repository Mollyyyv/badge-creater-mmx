/*!
 * test-ai-prompt.cjs — 提示词组装唯一真源（P0-1）
 * 运行：node test-ai-prompt.cjs
 * 断言：主体前置、五段顺序、禁止外框/文字、长度上限、detail 三档。
 */
'use strict';

let P;
try {
  P = require('./server/ai/prompt.js');
} catch (e) {
  console.error('FAIL: server/ai/prompt.js 未实现 — ' + e.code);
  process.exit(1);
}

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗ ' + m); } };
const text = (s) => P.assemblePrompt('doubao', s);

/* 1. 主体前置 */
const base = text({ prompt: '盾牌纹样，中央五角星，两侧麦穗环绕', detail: 'standard' });
ok(base.startsWith('【主体】盾牌纹样，中央五角星，两侧麦穗环绕'), '第一段必须是【主体】+ 用户原文');

/* 2. 五段顺序 */
const order = ['【主体】', '【风格】', '【构图】', '【细节】', '【禁止】'].map(t => base.indexOf(t));
ok(order.every(i => i >= 0), '五个段落标记齐全');
ok(order.every((v, i) => i === 0 || v > order[i - 1]), '段落顺序 主体→风格→构图→细节→禁止');

/* 3. 禁止外框/文字（探针 1 的实际缺陷） */
ok(base.includes('不画外框') && base.includes('不画圆形边框') && base.includes('不写字'), '【构图】显式禁止外框/圆形边框/文字');
ok(base.includes('白底黑线') && base.includes('仅轮廓'), '【风格】保留黑白线稿约束');
ok(base.includes('【禁止】') && base.includes('彩色') && base.includes('水印'), '【禁止】含彩色与水印');

/* 4. detail 三档互不相同，默认 standard */
const simple = text({ prompt: '五角星', detail: 'simple' });
const standard = text({ prompt: '五角星', detail: 'standard' });
const rich = text({ prompt: '五角星', detail: 'rich' });
const detailOf = (s) => s.split('【细节】')[1].split('【禁止】')[0].trim();
ok(detailOf(simple) !== detailOf(standard) && detailOf(standard) !== detailOf(rich) && detailOf(simple) !== detailOf(rich), 'detail 三档文案互不相同');
ok(text({ prompt: '五角星' }) === standard, '缺省 detail = standard');
ok(P.assemblePrompt('mock', { prompt: '五角星', detail: 'standard' }).startsWith('【主体】五角星'), 'provider=mock 也走同一组装');

/* 5. 长度约束 */
const maxPrompt = '徽'.repeat(120);
ok(maxPrompt.length === 120, '测试串长度 120');
const maxOut = text({ prompt: maxPrompt, detail: 'standard' });
ok(maxOut.length <= 360, `120 字输入总长 ≤360，实际 ${maxOut.length}`);
ok(P.PROMPT_LIMITS.max === 120, 'PROMPT_LIMITS.max = 120');
const clamp = P.clampPrompt('  ' + '徽'.repeat(121) + '  ');
ok(clamp.text.length === 120 && clamp.truncated === true, '超长输入截断到 120 且 truncated=true');
ok(clamp.text === clamp.text.trim(), '截断后无首尾空白');

/* 6. 非法输入 */
const throwsCode = (fn, code, msg) => {
  try { fn(); ok(false, msg + '（未抛错）'); }
  catch (e) { ok(e && e.code === code, msg + `（实际 code=${e && e.code}）`); }
};
throwsCode(() => text({ prompt: '   ', detail: 'standard' }), 10002, '空提示词抛 10002');
throwsCode(() => text({ prompt: '徽'.repeat(121), detail: 'standard' }), 10002, '超 120 字抛 10002');
throwsCode(() => text({ prompt: '五角星', detail: 'ultra' }), 10002, '非法 detail 抛 10002');
throwsCode(() => P.assemblePrompt('nope', { prompt: '五角星', detail: 'standard' }), 10002, '非法 provider 抛 10002');

/* 7. 旧标记不应残留 */
ok(!base.includes('用户需求：'), '不再使用旧的「用户需求：」拼接');
ok(!base.includes('NEGATIVE_PROMPT'), '不泄露内部常量名');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
