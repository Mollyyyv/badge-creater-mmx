/*!
 * test-ai-ui-contract.cjs — AI 卡静态契约（不依赖浏览器）
 * 运行：node test-ai-ui-contract.cjs
 * 覆盖：index.html 结构/文案、脚本加载顺序、css 关键类、help-content 的 ai 条目、
 *       server 文案与前端词典不漂移。
 * 依据：plan/2026-12-07_文生图提示词体系与多图审美学习方案/01-prompt-system.md §2.5、04-frontend-ux.md
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const html = read('index.html');
const css = read('css/style.css');
const aiJs = read('js/ai.js');
const help = read('js/help-content.js');

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗ ' + m); } };

/* 1. 提示词区结构与文案（逐字） */
ok(html.includes('class="ai-prompt-title"'), '有 .ai-prompt-title');
ok(html.includes('只需写主体与状态 · 系统自动补全画面约束'), '标题行文案逐字一致');
ok(html.includes('placeholder="只写画什么：主体 + 状态，如「一册打开的书，右页翻起」"'), 'placeholder 文案逐字一致');
ok(/id="ai-prompt"[^>]*maxlength="200"/.test(html), 'textarea maxlength=200');
ok(/id="ai-prompt-count">0\/200</.test(html), '计数器初始 0/200');
ok(/id="ai-repeat-hint"[^>]*hidden/.test(html), '重复提示条默认隐藏');

/* 2. 「不用再写」七类 */
ok(html.includes('id="ai-no-repeat"'), '有「不用再写」折叠区');
ok(html.includes('<summary>不用再写（系统已内置）</summary>'), '折叠区标题逐字一致');
const noRepeatMatch = html.match(/<details class="ai-no-repeat"[\s\S]*?<\/details>/);
ok(!!noRepeatMatch, '折叠区完整');
if (noRepeatMatch) {
  const li = noRepeatMatch[0].match(/<li>/g) || [];
  ok(li.length === 7, `折叠清单 7 条（实际 ${li.length}）`);
  for (const kw of ['风格', '构图', '留白', '线宽', '黑白色块', '禁止项', '画布']) {
    ok(noRepeatMatch[0].includes('<b>' + kw + '</b>'), `折叠清单含「${kw}」`);
  }
  ok(noRepeatMatch[0].includes('建议写法：主体 + 状态 + 相对位置'), '折叠区底部建议写法');
}

/* 3. 张数与画像面板 */
ok(html.includes('id="ai-batch-note"'), '有生成数量说明 #ai-batch-note');
ok(html.includes('id="ai-prefs"'), '有审美画像面板 #ai-prefs');
ok(html.includes('只影响出图方向（提示词），不影响材质、光照与渲染参数。'), '画像面板声明不影响渲染');
ok(html.includes('id="ai-prefs-reset"'), '有清空画像按钮');

/* 4. 禁止生成文字仍是硬约束（2026-12-08 拍板） */
const promptSrc = read('server/ai/prompt.js');
ok(promptSrc.includes('文字、字母、数字、符号'), '禁止段仍含文字/字母/数字/符号');
ok(!/allowText|ALLOW_TEXT/.test(promptSrc + html), '没有「允许文字」开关');

/* 5. 脚本加载顺序：ai-repeat.js 必须在 ai.js 之前 */
const idxRepeat = html.indexOf('js/ai-repeat.js');
const idxAi = html.indexOf('js/ai.js');
ok(idxRepeat > 0 && idxAi > 0 && idxRepeat < idxAi, 'ai-repeat.js 在 ai.js 之前加载');

/* 6. CSS 关键类 */
for (const cls of ['.ai-prompt-title', '.ai-repeat-hint', '.ai-no-repeat', '.ai-batch-note',
  '.ai-group-grid', '.ai-variant-tag', '.ai-pick-mark', '.ai-card.chosen',
  '.ai-placeholder', '.ai-pref-row', '.ai-pref-bar', '.ai-pref-reset']) {
  ok(css.includes(cls), `CSS 含 ${cls}`);
}
ok(/\.ai-group-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2/.test(css), '结果网格 2 列');
ok(/@media \(max-width: 360px\)[\s\S]*?\.ai-group-grid/.test(css), '窄面板降为单列');

/* 7. 前端代码要点 */
ok(aiJs.includes("VARIANT_N_KEY = 'badge.aiVariantN'"), '张数持久化键');
ok(/DEFAULT_VARIANTS = 2/.test(aiJs), '默认张数 2');
ok(aiJs.includes("'/prefer'"), '调用 /api/ai/prefer');
ok(aiJs.includes("'/prefs/reset'"), '调用 /api/ai/prefs/reset');
ok(aiJs.includes('variantIndex: i'), '生成时传 variantIndex');
ok(aiJs.includes('batch: count'), '生成时传 batch');
ok(aiJs.includes('groupId'), '生成时传 groupId');
ok(aiJs.includes('查看本次完整提示词') || aiJs.includes('本次发送的完整提示词'), '有提示词查看弹窗');
ok(!/maxlength="120"/.test(html), '旧的 120 字上限已移除');
ok(!/生成数量滑杆（1–2 张）/.test(help), '帮助文案已去掉「1–2 张」');

/* 8. 帮助文案与实现一致 */
ok(help.includes('最多 200 字'), '帮助文案说明 200 字');
ok(help.includes('1–4 张，默认 2'), '帮助文案说明 1–4 张默认 2');
ok(help.includes('不用再写'), '帮助文案提到「不用再写」');
ok(help.includes('设为最满意'), '帮助文案提到首选');
ok(help.includes('审美画像'), '帮助文案提到画像');
ok(help.includes("since: '2026-12-07'"), 'ai 帮助条目 since 已更新');
ok(help.includes("'ai-prefs-list'") && help.includes("'ai-no-repeat'"), 'help controls 覆盖新控件');

/* 9. 词典不漂移：前端兜底词典必须覆盖服务端真源全部词 */
{
  /* ai-repeat.js 是浏览器 IIFE（挂 window.Badge.aiRepeat），Node 下用 vm 取回命名空间 */
  const vm = require('vm');
  const sandbox = { window: {}, console };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read('js/ai-repeat.js'), sandbox, { filename: 'ai-repeat.js' });
  const repeat = sandbox.Badge.aiRepeat;
  const prompt = require('./server/ai/prompt.js');
  const serverTerms = new Set(prompt.DUPLICATE_TERMS.map(t => t.term));
  const fallback = new Set(repeat.FALLBACK_GROUPS.reduce((a, g) => a.concat(g.terms), []));
  const missing = [...serverTerms].filter(t => !fallback.has(t));
  ok(missing.length === 0, `兜底词典覆盖 server 全部词（缺：${missing.join(',') || '无'}）`);
}

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
