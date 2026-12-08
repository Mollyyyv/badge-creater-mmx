/*!
 * test-ai-repeat.cjs — 提示词重复检测纯函数单测
 * 运行：node test-ai-repeat.cjs
 * 依据：plan/2026-12-07_文生图提示词体系与多图审美学习方案/01-prompt-system.md §2.4
 *
 * ai-repeat.js 是浏览器 IIFE（挂在 window.Badge.aiRepeat），这里用 vm 以相同方式装载。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const sandbox = { window: {}, console };
sandbox.window = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(__dirname, 'js/ai-repeat.js'), 'utf8'), sandbox, { filename: 'ai-repeat.js' });
const R = sandbox.Badge.aiRepeat;
const P = require('./server/ai/prompt.js');

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗ ' + m); } };
const eq = (a, b, m) => ok(a === b, `${m}（期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}）`);

ok(!!(R && typeof R.detect === 'function'), 'ai-repeat.js 挂载 window.Badge.aiRepeat.detect');

/* 1. 空输入 */
{
  const r = R.detect('');
  eq(r.count, 0, '空串不命中');
  eq(r.hits.length, 0, '空串无分组');
  eq(R.hintText(r), '', '空串无提示文案');
  eq(R.detect('   ').count, 0, '全空白不命中');
}

/* 2. 主用例：粘贴含风格/构图/禁止三类的内容 */
{
  const r = R.detect('黑白线稿，居中，不要外框和文字');
  ok(r.count >= 5, `命中 ≥5 个词（实际 ${r.count}）`);
  ok(r.words.includes('黑白') && r.words.includes('线稿'), '命中风格词');
  ok(r.words.includes('居中'), '命中构图词');
  ok(r.words.includes('外框') && r.words.includes('文字'), '命中禁止项词');
  const groups = r.hits.map(h => h.group);
  ok(groups.includes('style') && groups.includes('comp') && groups.includes('neg'), '分属风格/构图/禁止三组');
  const hint = R.hintText(r);
  ok(hint.includes('系统已自动补全') && hint.includes('删掉可省字数'), '提示文案含关键说明');
  ok(hint.includes('「黑白」'), '提示文案列出命中词');
}

/* 3. 多组归并：同一词不重复计数 */
{
  const r = R.detect('黑白黑白黑白');
  eq(r.count, 1, '同一词重复出现只计 1 次');
  eq(r.words.filter(w => w === '黑白').length, 1, 'words 内无重复');
}

/* 4. 纯主体描述不误报 */
{
  const r = R.detect('一册打开的书，右页翻起');
  eq(r.count, 0, '纯主体描述不误报');
}

/* 5. 英文/数字类词典 */
{
  ok(R.detect('用 1:1 正方形画布').count >= 2, '命中 1:1 与 正方形');
  ok(R.detect('1024 尺寸').count >= 1, '命中 1024');
}

/* 6. 自定义词典（status 返回的 groups） */
{
  const custom = [{ group: 'x', label: '自定义', terms: ['盾牌'] }];
  const r = R.detect('盾牌纹样', custom);
  eq(r.count, 1, '自定义词典生效');
  eq(r.hits[0].label, '自定义', '使用自定义 label');
}

/* 7. 非法词典回退内置副本 */
{
  ok(R.detect('黑白线稿', null).count >= 1, 'null 词典回退内置');
  ok(R.detect('黑白线稿', 'not-an-array').count >= 1, '非数组词典回退内置');
  ok(R.detect('黑白线稿', []).count >= 1, '空数组词典回退内置');
}

/* 8. 与 server 真源一致（前端兜底副本不得漂移） */
{
  const serverTerms = new Set(P.DUPLICATE_TERMS.map(t => t.term));
  const fallbackTerms = new Set(R.FALLBACK_GROUPS.reduce((a, g) => a.concat(g.terms), []));
  const missing = [...serverTerms].filter(t => !fallbackTerms.has(t));
  eq(missing.length, 0, `兜底词典覆盖 server 全部词（缺 ${missing.join(',') || '无'}）`);
  eq(R.normalizeGroups(P.DUPLICATE_GROUPS).length, 6, 'server 的 6 组词典可被 normalize');
}

/* 9. 提示文案最多列 4 个词 */
{
  const r = R.detect('黑白 线稿 白底 单线 硬边 居中 留白 外框 文字');
  const hint = R.hintText(r);
  const listed = (hint.match(/「/g) || []).length;
  ok(listed <= 4, `提示文案最多列 4 个词（实际 ${listed}）`);
  ok(hint.includes('处'), '超出部分以数量提示');
}

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
