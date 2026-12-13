/*!
 * test-ai-prompt.cjs — 提示词组装唯一真源（v2，2026-12-08）
 * 运行：node test-ai-prompt.cjs
 * 依据：plan/2026-12-07_文生图提示词体系与多图审美学习方案/01-prompt-system.md
 *
 * v1（2026-11-25）断言的五段式已由 v2 七段式取代；旧版可通过 AI_PROMPT_VERSION=v1 回退，
 * 本文件底部保留了 v1 的五条回归断言。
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
const eq = (a, b, m) => ok(a === b, `${m}（期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}）`);
const throwsCode = (fn, code, msg) => {
  try { fn(); ok(false, msg + '（未抛错）'); }
  catch (e) { ok(e && e.code === code, msg + `（实际 code=${e && e.code}）`); }
};

const base = P.assemblePrompt('doubao', { prompt: '盾牌纹样，中央五角星，两侧麦穗环绕', detail: 'standard' });
const lines = base.split('\n');

/* 1. 段顺序（七段） */
const order = ['【主体】', '【风格】', '【构图】', '【线条】', '【用色】', '【细节】', '【禁止】'];
eq(lines.length, 7, '默认组装 7 段');
order.forEach((head, i) => ok(lines[i].startsWith(head), `第 ${i + 1} 段为 ${head}`));
eq(lines[0], '【主体】盾牌纹样，中央五角星，两侧麦穗环绕', '第一段必须是【主体】+ 用户原文');

/* 2. 可量化约束（《画面约束提示词.md》工程化后的数字） */
ok(base.includes('60%–70%'), '含占画比 60%–70%');
ok(base.includes('不少于画面边长 4%'), '含四边留白 ≥4%');
ok(base.includes('1.8%–2.2%'), '含外轮廓线宽 1.8%–2.2%');
ok(base.includes('0.9%–1.3%'), '含内部结构线 0.9%–1.3%');
ok(base.includes('0.4%'), '含最细线 0.4%');
ok(base.includes('15%'), '含黑色块 ≤15%');
ok(lines[1].includes('#000000') && lines[1].includes('#FFFFFF'), '风格段声明纯黑纯白');
ok(base.includes('前后遮挡关系一眼可辨'), '含前后遮挡关系');
ok(lines[3].includes('明显加粗'), '线条段要求状态识别线加粗');

/* 3. 禁止段：文字/外框/灰阶（禁止生成文字为硬约束） */
ok(lines[6].includes('文字') && lines[6].includes('字母') && lines[6].includes('数字'), '禁止段含文字/字母/数字');
ok(lines[6].includes('外框') && lines[6].includes('圆框'), '禁止段含外框/圆框');
ok(lines[6].includes('灰阶过渡') && lines[6].includes('彩色'), '禁止段含灰阶过渡与彩色');
ok(lines[6].includes('水印') && lines[6].includes('材质质感'), '禁止段含水印与材质质感');

/* 4. detail 三档互不相同，缺省 standard */
const detailOf = s => s.split('【细节】')[1].split('【禁止】')[0].trim();
const simple = P.assemblePrompt('doubao', { prompt: '五角星', detail: 'simple' });
const standard = P.assemblePrompt('doubao', { prompt: '五角星', detail: 'standard' });
const rich = P.assemblePrompt('doubao', { prompt: '五角星', detail: 'rich' });
ok(detailOf(simple) !== detailOf(standard) && detailOf(standard) !== detailOf(rich) && detailOf(simple) !== detailOf(rich), 'detail 三档文案互不相同');
eq(P.assemblePrompt('doubao', { prompt: '五角星' }), standard, '缺省 detail = standard');
throwsCode(() => P.assemblePrompt('doubao', { prompt: '五角星', detail: 'ultra' }), 10002, '非法 detail 抛 10002');

/* 5. 长度约束（2026-12-08 拍板：原文上限 200，组装上限 1000） */
eq(P.PROMPT_LIMITS.max, 200, 'PROMPT_LIMITS.max = 200');
eq(P.PROMPT_LIMITS.maxTotal, 1000, 'PROMPT_LIMITS.maxTotal = 1000');
const maxPrompt = '徽'.repeat(200);
const maxOut = P.assemblePrompt('doubao', { prompt: maxPrompt, detail: 'standard' });
ok(maxOut.includes(maxPrompt), '200 字输入可通过');
ok(maxOut.length <= 1000, `200 字输入总长 ≤1000，实际 ${maxOut.length}`);
const clamp = P.clampPrompt('  ' + '徽'.repeat(201) + '  ');
ok(clamp.text.length === 200 && clamp.truncated === true, '超长输入截断到 200 且 truncated=true');
ok(clamp.text === clamp.text.trim(), '截断后无首尾空白');

/* 6. 非法输入（v2 只认「有原文 + 合法 detail」；provider 兼容性由 server 的 pickProvider 负责） */
throwsCode(() => P.assemblePrompt('doubao', { prompt: '   ', detail: 'standard' }), 10002, '空提示词抛 10002');
throwsCode(() => P.assemblePrompt('doubao', { prompt: '徽'.repeat(201), detail: 'standard' }), 10002, '超 200 字抛 10002');
eq(typeof P.assemblePrompt('nope', { prompt: '五角星', detail: 'standard' }), 'string', 'v2 组装不校验 provider（交给 pickProvider）');
eq(P.assemblePrompt('mock', { prompt: '五角星', detail: 'standard' }).startsWith('【主体】五角星'), true, 'provider=mock 也走同一组装');

/* 7. 变体补丁：只改目标段，其余段逐字相同 */
const lineVar = { id: 'line-bold', label: '外轮廓更粗', axes: [{ axis: 'line', bias: 'bold' }], promptPatch: '此外，外轮廓线加粗测试；不形成外框，不进入背景。', detailPatch: '', score: 0 };
const withLine = P.assemblePromptV2({ prompt: '盾牌纹样，中央五角星，两侧麦穗环绕', detail: 'standard', variant: lineVar });
const lv = withLine.split('\n');
eq(lv.length, 7, '带变体仍为 7 段');
const diff = [];
for (let i = 0; i < 7; i++) if (lv[i] !== lines[i]) diff.push(i);
eq(JSON.stringify(diff), JSON.stringify([3]), '仅【线条】段（第 4 段）变化');
ok(lv[3].startsWith(lines[3]) && lv[3].includes('外轮廓线加粗测试'), '补丁追加在原文之后');

const scaleVar = { id: 'scale-large', axes: [{ axis: 'scale', bias: 'large' }], promptPatch: '此外，主体放大测试；不形成外框，不进入背景。' };
const lsv = P.assemblePromptV2({ prompt: '盾牌纹样，中央五角星，两侧麦穗环绕', detail: 'standard', variant: scaleVar }).split('\n');
ok(lsv[2].includes('主体放大测试') && lsv[3] === lines[3], 'scale 补丁进【构图】且线条段不变');

const ornVar = { id: 'ornament-none', axes: [{ axis: 'ornament', bias: 'none' }], promptPatch: '此外，装饰测试。' };
const lov = P.assemblePromptV2({ prompt: '盾牌纹样，中央五角星，两侧麦穗环绕', detail: 'standard', variant: ornVar }).split('\n');
ok(lov[5].includes('装饰测试') && lov[2] === lines[2], 'ornament 补丁进【细节】');

const unknownVar = { id: 'x-y', axes: [{ axis: 'nope', bias: 'z' }], promptPatch: '不该出现' };
eq(P.assemblePromptV2({ prompt: '盾牌纹样，中央五角星，两侧麦穗环绕', detail: 'standard', variant: unknownVar }), base, '未知轴补丁被忽略');
eq(P.assemblePromptV2({ prompt: '盾牌纹样，中央五角星，两侧麦穗环绕', detail: 'standard', variant: { axes: [{ axis: 'line', bias: 'bold' }], promptPatch: '' } }), base, '空补丁不改文本');

/* 8. 【偏好】段：最多 2 项、出现在最后、声明不覆盖硬约束 */
const withPref = P.assemblePromptV2({ prompt: '盾牌纹样，中央五角星，两侧麦穗环绕', detail: 'standard', prefPhrases: ['线条更粗', '对称正面构图', '第三项不该出现'] });
const lp = withPref.split('\n');
eq(lp.length, 8, '有偏好时 8 段');
ok(lp[7].startsWith('【偏好】'), '【偏好】在最后');
ok(lp[7].includes('线条更粗') && lp[7].includes('对称正面构图'), '偏好含前两项');
ok(!lp[7].includes('第三项'), '偏好最多 2 项');
ok(lp[7].includes('不覆盖前面的硬约束'), '偏好段声明不覆盖硬约束');
eq(P.assemblePromptV2({ prompt: '盾牌纹样，中央五角星，两侧麦穗环绕', detail: 'standard', prefPhrases: [] }), base, '空偏好不加段');

/* 9. 重复检测词典 + 英文负向词 */
ok(P.DUPLICATE_TERMS.length >= 25, `词典条目 ≥25（实际 ${P.DUPLICATE_TERMS.length}）`);
eq(new Set(P.DUPLICATE_TERMS.map(t => t.group)).size, 6, '词典 6 组');
ok(P.DUPLICATE_TERMS.some(t => t.term === '外框' && t.group === 'neg'), '含「外框」禁词');
ok(P.DUPLICATE_TERMS.some(t => t.term === '居中'), '含「居中」');
ok(typeof P.NEGATIVE_EN === 'string' && P.NEGATIVE_EN.includes('grayscale'), '英文负向提示词已导出');

/* 10. 旧标记不残留 */
ok(!base.includes('用户需求：'), '不再使用旧的「用户需求：」拼接');
ok(!base.includes('NEGATIVE_PROMPT'), '不泄露内部常量名');

/* 11. v1 回退回归（AI_PROMPT_VERSION=v1 仍是 2026-11-25 五段式） */
process.env.AI_PROMPT_VERSION = 'v1';
const v1 = P.assemblePrompt('doubao', { prompt: '盾牌纹样，中央五角星，两侧麦穗环绕', detail: 'standard' });
eq(v1.split('\n').length, 5, 'v1 回退为 5 段');
ok(v1.includes('四周留白不少于 8%') && v1.includes('白底黑线') && v1.includes('不画外框'), 'v1 文案保留（留白 8% / 白底黑线 / 不画外框）');
delete process.env.AI_PROMPT_VERSION;

/* 12. 版本常量 */
eq(P.PROMPT_VERSION, 'v2', 'PROMPT_VERSION=v2');
eq(P.currentVersion(), 'v2', 'currentVersion 默认 v2');

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
