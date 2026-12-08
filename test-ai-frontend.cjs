/*!
 * test-ai-frontend.cjs — 前端 AI 卡逻辑（轻量 DOM 桩，无浏览器、无网络）
 * 运行：node test-ai-frontend.cjs
 * 覆盖：初始化、重复检测、张数 1–4/默认 2、生成 2 张占位替换、分组网格、
 *       首选打点、画像面板、提示词查看弹窗、额度降级。
 * 依据：plan/2026-12-07_文生图提示词体系与多图审美学习方案/04-frontend-ux.md
 *
 * 说明：仓库没有前端测试框架，AI 卡逻辑全部在 js/ai.js 的 IIFE 内。
 * 这里用最小 DOM 桩 + vm 原样装载 js/ai-repeat.js 与 js/ai.js，用假 fetch 返回
 * 与 server/server.js 同形状的响应，验证真实代码路径（而不是复刻一份逻辑）。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = __dirname;

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗ ' + m); } };

/* ---------- 极简 DOM ---------- */
function makeEl(tag, id) {
  const e = {
    tagName: String(tag).toUpperCase(), id: id || '', className: '', textContent: '', innerHTML: '',
    style: {}, dataset: {}, children: [], parentNode: null, hidden: false, disabled: false,
    value: '', type: '', min: '', max: '', step: '', maxLength: 0, attrs: {},
    classList: {
      toggle(c, on) { const set = new Set(String(e.className).split(/\s+/).filter(Boolean)); if (on) set.add(c); else set.delete(c); e.className = [...set].join(' '); },
      add(c) { e.classList.toggle(c, true); },
      remove(c) { e.classList.toggle(c, false); },
      contains(c) { return String(e.className).split(/\s+/).includes(c); },
    },
    appendChild(c) { if (c && c.parentNode) c.parentNode.removeChild(c); c.parentNode = e; e.children.push(c); return c; },
    append(...cs) { for (const c of cs) e.appendChild(c); },
    prepend(c) { if (c && c.parentNode) c.parentNode.removeChild(c); c.parentNode = e; e.children.unshift(c); return c; },
    replaceChild(n, o) { const i = e.children.indexOf(o); if (i >= 0) { e.children[i] = n; n.parentNode = e; o.parentNode = null; } return o; },
    removeChild(c) { const i = e.children.indexOf(c); if (i >= 0) { e.children.splice(i, 1); c.parentNode = null; } return c; },
    addEventListener(t, fn) { (e._ev = e._ev || {})[t] = fn; },
    setAttribute(k, v) { e.attrs[k] = v; if (k === 'id') e.id = v; },
    getAttribute(k) { return e.attrs[k] == null ? null : e.attrs[k]; },
    removeAttribute(k) { delete e.attrs[k]; },
    focus() {}, click() { if (e._ev && e._ev.click) e._ev.click(); },
    querySelectorAll() { return []; },
    querySelector() { return null; },
    all() { const out = []; const walk = n => { for (const c of n.children) { out.push(c); walk(c); } }; walk(e); return out; },
  };
  return e;
}

const byId = new Map();
const getEl = id => byId.get(id) || null;

const IDS = [
  'ai-model', 'ai-prompt', 'ai-prompt-count', 'ai-repeat-hint', 'ai-no-repeat', 'ai-size',
  'ai-batch-slider', 'ai-batch-note', 'ai-detail-seg', 'ai-template', 'ai-config-hint',
  'ai-generate', 'ai-cancel', 'ai-clear', 'ai-banner', 'ai-status', 'ai-results',
  'ai-prefs', 'ai-prefs-badge', 'ai-prefs-list', 'ai-prefs-reset',
];
for (const id of IDS) byId.set(id, makeEl(id === 'ai-prompt' ? 'textarea' : 'div', id));

const modelSel = getEl('ai-model');
modelSel.value = 'mock';
const opt = makeEl('option');
opt.value = 'mock'; opt.textContent = '内置示例'; opt.dataset = {};
modelSel.options = [opt]; modelSel.selectedIndex = 0;

getEl('ai-size').value = '1024x1024';

const detailBtns = ['simple', 'standard', 'rich'].map(d => { const b = makeEl('button'); b.dataset = { detail: d }; return b; });

const doc = {
  getElementById: id => getEl(id),
  createElement: tag => makeEl(tag),
  createTextNode: t => ({ nodeType: 3, textContent: t }),
  querySelectorAll: sel => (sel === '#ai-detail-seg button' ? detailBtns : []),
  querySelector: () => null,
  addEventListener() {}, removeEventListener() {},
  body: makeEl('body'),
  activeElement: null,
};

/* ---------- 沙箱 ---------- */
const toasts = [];
const storage = new Map();
const sandbox = {
  console,
  document: doc,
  localStorage: {
    getItem: k => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: k => storage.delete(k),
  },
  setTimeout, clearTimeout, setInterval, clearInterval,
  btoa: s => Buffer.from(s, 'binary').toString('base64'),
  atob: s => Buffer.from(s, 'base64').toString('binary'),
  unescape,
  confirm: () => true,
  navigator: { clipboard: { writeText: async () => {} } },
  AbortController, AbortSignal,
  fetch: null,
  URL, Math, Date, JSON, Promise, Array, Object, String, Number, Error,
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
sandbox.Badge = { ui: { toast: (m, t) => toasts.push([m, t]) } };

/* ---------- 假后端（响应形状与 server/server.js 一致） ---------- */
let quota = { today_used: 0, today_limit: 20, remain: 20 };
let prefs = { updated_at: '', total_choices: 0, axes: [], applied: [] };
let failNext = null;   /* 设置后下一次生成返回该上游错误，用于验证「欠费即停批」 */
const images = [];
const seenBodies = [];

function fakeFetch(url, opts) {
  const body = opts && opts.body ? JSON.parse(opts.body) : null;
  if (body) seenBodies.push({ url, body });
  const json = obj => Promise.resolve({ ok: true, status: 200, json: async () => obj, text: async () => JSON.stringify(obj) });

  if (url.endsWith('/api/ai/status')) {
    return json({
      code: 0, version: 3, provider: 'mock',
      quota,
      configured: { mock: true, doubao: false, openai: false },
      limits: { max_prompt: 200, max_total: 1000, max_batch: 4, sizes: ['1024x1024', '2048x2048'] },
      prompts: { version: 'v2', duplicate_terms: ['外框', '文字'], duplicate_groups: null, axes: [] },
      prefs: { total_choices: prefs.total_choices },
    });
  }
  if (url.endsWith('/api/ai/text2image')) {
    if (failNext) {
      const err = failNext;
      failNext = null;
      return json(err);
    }
    quota = { ...quota, today_used: quota.today_used + 1, remain: quota.remain - 1 };
    const id = 'img_' + Math.random().toString(36).slice(2, 9) + '_' + Math.random().toString(16).slice(2, 8);
    images.unshift({ id, group: body.groupId });
    const labels = ['均衡居中', '外轮廓更粗', '主体更大', '对称装饰环绕'];
    return json({
      code: 0, provider: 'mock', model: 'mock',
      prompt_used: '【主体】' + body.prompt + '\n【构图】…\n【禁止】…',
      variant: { id: 'v' + body.variantIndex, label: labels[body.variantIndex % 4], axes: [], score: 0 },
      group_id: body.groupId,
      data: [{
        id, img_url: '/api/ai/image/' + id, mime: 'image/png', bytes: 2000, width: 1024, height: 1024,
        is_valid: true, color_ratio: 0, note: '', prompt: body.prompt,
        group_id: body.groupId, prompt_used: '【主体】' + body.prompt,
      }],
      quota,
    });
  }
  if (url.endsWith('/api/ai/results')) {
    return json({
      code: 0,
      data: images.map(i => ({
        id: i.id, img_url: '/api/ai/image/' + i.id, group_id: i.group, variant_label: '基准版',
        prompt: '书本与火炬', provider: 'mock', is_valid: true, preferred: false,
      })),
    });
  }
  if (url.endsWith('/api/ai/prefer')) {
    prefs = {
      updated_at: '', total_choices: prefs.total_choices + 1,
      axes: [{ axis: 'line', label: '线条', bias: 'bold', bias_label: '外轮廓更粗', confidence: 0.67, counts: [] }],
      applied: [{ axis: 'line', bias: 'bold' }],
    };
    return json({ code: 0, data: { image: { id: body.imageId, preferred: true }, prefs }, applied: prefs.applied });
  }
  if (url.endsWith('/api/ai/prefs/reset')) {
    prefs = { updated_at: '', total_choices: 0, axes: [], applied: [] };
    return json({ code: 0, data: prefs });
  }
  if (url.endsWith('/api/ai/prefs')) return json({ code: 0, data: prefs, recovered: false });
  return json({ code: 0 });
}
sandbox.fetch = fakeFetch;

/* ---------- 装载真实前端代码 ---------- */
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/ai-repeat.js'), 'utf8'), sandbox, { filename: 'ai-repeat.js' });
vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/ai.js'), 'utf8'), sandbox, { filename: 'ai.js' });

const NS = sandbox.Badge;
ok(!!(NS.ai && typeof NS.ai.init === 'function'), 'ai.js 挂载 NS.ai.init');
ok(!!(NS.aiRepeat && typeof NS.aiRepeat.detect === 'function'), 'ai-repeat.js 挂载 NS.aiRepeat.detect');

/* ---------- 用例 ---------- */
const onFileCalls = [];
NS.ai.init({}, { onFile: (...a) => onFileCalls.push(a) });

(async () => {
  await new Promise(r => setTimeout(r, 50));

  /* 1. 初始化：状态行 / 数量说明 / 滑杆上下限 */
  ok(getEl('ai-status').textContent.includes('模型'), '状态行已刷新');
  ok(getEl('ai-batch-note').textContent.includes('一次出 2 张'), `数量说明默认 2 张（实际：${getEl('ai-batch-note').textContent}）`);
  const slider = getEl('ai-batch-slider').all().find(n => n.tagName === 'INPUT');
  ok(String(slider.max) === '4', `滑杆 max=4（实际 ${slider.max}）`);
  ok(String(slider.min) === '1', `滑杆 min=1（实际 ${slider.min}）`);

  /* 2. 重复检测只提示不拦截 */
  const t = getEl('ai-prompt');
  t.value = '黑白线稿，居中，不要外框和文字';
  t._ev.input();
  ok(getEl('ai-repeat-hint').hidden === false, '重复检测提示条出现');
  ok(getEl('ai-repeat-hint').textContent.includes('系统已自动补全'), '提示条文案含说明');
  ok(t.value === '黑白线稿，居中，不要外框和文字', '提示不修改用户输入');
  ok(getEl('ai-generate').disabled === false, '提示不阻止生成');
  t.value = '书本与火炬';
  t._ev.input();
  ok(getEl('ai-repeat-hint').hidden === true, '纯主体不提示');

  /* 3. 生成 2 张：请求体带 variantIndex / batch / groupId */
  getEl('ai-generate')._ev.click();
  await new Promise(r => setTimeout(r, 400));

  const genBodies = seenBodies.filter(b => b.url.endsWith('/api/ai/text2image')).map(b => b.body);
  ok(genBodies.length === 2, `发出 2 次单图请求（实际 ${genBodies.length}）`);
  ok(genBodies[0].variantIndex === 0 && genBodies[1].variantIndex === 1, 'variantIndex 递增');
  ok(genBodies[0].batch === 2 && genBodies[1].batch === 2, 'batch=2 随请求上传');
  ok(!!genBodies[0].groupId && genBodies[0].groupId === genBodies[1].groupId, '同一批共享 groupId');
  ok(/^grp_[a-z0-9]+_[a-z0-9]{6}$/.test(genBodies[0].groupId), 'groupId 形如 grp_<base36>_<6hex>');

  /* 4. 分组网格 + 变体标签 + 占位替换 */
  const cards = getEl('ai-results').all().filter(n => n.className && n.className.includes('ai-card') && n.all().some(x => x.textContent === '设为最满意'));
  ok(cards.length === 2, `生成 2 张结果卡（实际 ${cards.length}）`);
  ok(!getEl('ai-results').all().some(n => n.className === 'ai-placeholder'), '占位卡已全部被替换');
  ok(getEl('ai-results').children.length === 1 && getEl('ai-results').children[0].className.includes('ai-group'), '结果按组包在 .ai-group 里');
  const group = getEl('ai-results').children[0];
  ok(group.children[1] && group.children[1].className.includes('ai-group-grid'), '组内有 .ai-group-grid');
  const tags = getEl('ai-results').all().filter(n => n.className === 'ai-variant-tag').map(n => n.textContent);
  ok(tags.length === 2 && tags[0] !== tags[1], `两个变体标签不同（${tags.join(' / ')}）`);
  ok(getEl('ai-batch-note').textContent.includes('生成中') === false, '生成结束后不再显示「生成中」');

  /* 5. 首选 → 画像 */
  const pick = getEl('ai-results').all().find(n => n.tagName === 'BUTTON' && n.textContent === '设为最满意');
  ok(!!pick, '存在「设为最满意」按钮');
  pick.click();
  await new Promise(r => setTimeout(r, 120));

  const chosen = getEl('ai-results').all().filter(n => n.className && n.className.includes('chosen'));
  ok(chosen.length === 1, `选中 1 张（实际 ${chosen.length}）`);
  ok(getEl('ai-results').all().some(n => n.textContent === '已选为最满意'), '按钮文案变为「已选为最满意」');
  ok(toasts.some(([m]) => m.includes('已记住你的偏好')), `首选 toast（实际 ${JSON.stringify(toasts.slice(-1))}）`);
  ok(getEl('ai-prefs-list').children.length === 1, '画像面板渲染返回的轴');
  ok(getEl('ai-prefs-badge').textContent.includes('已记录'), '画像徽标更新');
  ok(getEl('ai-prefs-reset').hidden === false, '有记录时显示「清空画像」');

  /* 6. 提示词查看弹窗 */
  const view = getEl('ai-results').all().find(n => n.tagName === 'BUTTON' && n.textContent === '提示词');
  view.click();
  await new Promise(r => setTimeout(r, 60));
  const pre = doc.body.all().find(n => n.className === 'ai-prompt-pre');
  ok(!!pre && pre.textContent.includes('【主体】') && pre.textContent.includes('【禁止】'), '提示词弹窗含完整提示词');

  /* 7. 上游欠费：中文提示 + 状态行「详情」入口 + 本批立即停（不再发第 2 张） */
  {
    const before = seenBodies.filter(b => b.url.endsWith('/api/ai/text2image')).length;
    failNext = {
      code: 10003,
      msg: '上游账户欠费：请到火山方舟控制台充值后再试（当前请求未产生图像）',
      upstream_code: 'AccountOverdueError',
      raw: 'The request failed because your account has an overdue balance. Request id: 021796',
    };
    t.value = '盾牌纹样';
    getEl('ai-generate')._ev.click();
    await new Promise(r => setTimeout(r, 400));

    const after = seenBodies.filter(b => b.url.endsWith('/api/ai/text2image')).length;
    ok(after - before === 1, `欠费后不再发后续张次（实际多发 ${after - before - 1} 次）`);
    ok(toasts.some(([m]) => m.includes('上游账户欠费')), 'toast 显示中文欠费提示');
    const statusChildren = getEl('ai-status').children || [];
    ok(statusChildren.some(c => c.className && c.className.includes('ai-status-detail')), '状态行出现「详情」入口');
    ok(getEl('ai-status').textContent.includes('上游报错'), '状态行标记为上游报错');

    const det = statusChildren.find(c => c.className && c.className.includes('ai-status-detail'));
    det.click();
    await new Promise(r => setTimeout(r, 60));
    const rawPre = doc.body.all().find(n => n.className === 'ai-prompt-pre' && n.textContent.includes('overdue'));
    ok(!!rawPre, '详情弹窗显示上游原文');
  }

  console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
  process.exit(fail ? 1 : 0);
})().catch(e => {
  console.error('FAIL: ' + (e && e.stack));
  process.exit(1);
});
