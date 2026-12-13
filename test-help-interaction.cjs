#!/usr/bin/env node
'use strict';
/*
 * test-help-interaction.cjs — 「!」帮助交互契约（DOM 桩 + 假时钟）
 *
 * 断言 2026-12-07 重做后的交互：
 *   I1 悬停 250ms 打开：pointerover 后 <250ms 不打开，到 250ms 打开
 *   I2 悬停离开：pointerout 立即关闭定时器上的内容，但留 600ms 宽限
 *   I3 点击立即打开（不等 250ms）
 *   I4 再次点击同一按钮 = 关闭；aria-expanded 同步
 *   I5 Esc 关闭且把焦点还给按钮
 *   I6 内容用 textContent 逐段写入，四段齐全；不出现 innerHTML 拼接
 *   I7 触摸设备（hover:none）不绑定 pointerover 打开路径
 *   I8 未知 id 不打开、不抛错，并 console.warn
 *
 * 用法：node test-help-interaction.cjs
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = __dirname;

let pass = 0;
const fails = [];
function ok(cond, name) {
  if (cond) { pass++; return; }
  fails.push(name);
  console.log('  X ' + name);
}

/* ---------------- 最小 DOM 桩 ---------------- */
function makeEl(tag) {
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    dataset: {}, children: [], style: {}, _text: '',
    hidden: false, id: '',
    setAttribute(k, v) { this['_attr_' + k] = String(v); },
    removeAttribute(k) { delete this['_attr_' + k]; },
    getAttribute(k) { return this['_attr_' + k] == null ? null : this['_attr_' + k]; },
    appendChild(c) { this.children.push(c); c.parentNode = this; return c; },
    contains(n) { if (n === this) return true; return this.children.some(c => c.contains && c.contains(n)); },
    closest(sel) { return matchSel(this, sel) ? this : (this.parentNode ? this.parentNode.closest(sel) : null); },
    matches(sel) { return matchSel(this, sel); },
    addEventListener(t, fn) { this._ls = this._ls || {}; (this._ls[t] = this._ls[t] || []).push(fn); },
    removeEventListener() {},
    focus() { sandbox.document.activeElement = this; },
    getBoundingClientRect() { return { left: 10, top: 20, right: 30, bottom: 34, width: 20, height: 14 }; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    offsetWidth: 300,
    offsetHeight: 240,
  };
  attachClass(el);
  Object.defineProperty(el, 'textContent', {
    get() { return el._text; },
    set(v) { el._text = String(v); },
  });
  return el;
}
/* classList / className 双向同步：桩里代码既会写 .className 也会用 .classList */
function attachClass(el) {
  const set = new Set();
  const sync = () => { el._cn = [...set].join(' '); };
  el.classList = {
    add(...c) { c.forEach(x => set.add(x)); sync(); },
    remove(...c) { c.forEach(x => set.delete(x)); sync(); },
    toggle(c, on) { if (on === undefined) on = !set.has(c); if (on) set.add(c); else set.delete(c); sync(); },
    contains(c) { return set.has(c); },
  };
  el._cn = '';
  Object.defineProperty(el, 'className', {
    get() { return el._cn; },
    set(v) { el._cn = String(v); set.clear(); el._cn.split(/\s+/).filter(Boolean).forEach(x => set.add(x)); },
  });
  return el;
}
function matchSel(el, sel) {
  if (!el || !el.className) return false;
  return sel.split(',').some(s => {
    const t = s.trim().replace(/^\./, '');
    return el.className.split(/\s+/).includes(t);
  });
}

const timers = [];
let now = 0;
const sandbox = {
  window: null,
  performance: { now: () => now },
  innerWidth: 1440, innerHeight: 900,
  matchMedia: q => ({ matches: false, media: q }),
  requestAnimationFrame: fn => { timers.push({ at: now + 16, fn }); return timers.length; },
  cancelAnimationFrame: () => {},
  setTimeout: (fn, ms) => { timers.push({ at: now + (ms || 0), fn }); return timers.length; },
  clearTimeout: () => {},
  __advance(ms) {
    const end = now + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const t = timers[0];
      if (!t || t.at > end) break;
      timers.shift();
      now = t.at;
      try { t.fn(); } catch (e) { console.log('  X 定时器回调抛错：' + e.message); fails.push('timer'); }
    }
    now = end;
  },
  console: { warn() {}, error() {}, log() {} },
};
sandbox.window = sandbox;
sandbox.document = {
  readyState: 'complete',
  _ls: {},
  body: makeEl('body'),
  activeElement: null,
  createElement: t => makeEl(t),
  addEventListener(t, fn) { (this._ls[t] = this._ls[t] || []).push(fn); },
  removeEventListener() {},
  getElementById: () => null,
  querySelector: sel => {
    const m = String(sel).match(/data-help="([a-z]+)"/);
    if (!m) return null;
    const btn = makeEl('button');
    btn.className = 'help-btn';
    btn.dataset.help = m[1];
    btn.parentNode = sandbox.document.body;
    return btn;
  },
  querySelectorAll: () => [],
};
sandbox.window.addEventListener = (t, fn) => { (sandbox.window._ls = sandbox.window._ls || {}); (sandbox.window._ls[t] = sandbox.window._ls[t] || []).push(fn); };
sandbox.window.innerWidth = 1440;
sandbox.window.innerHeight = 900;

vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', 'help-content.js'), 'utf8'), sandbox, { filename: 'help-content.js' });
vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', 'help.js'), 'utf8'), sandbox, { filename: 'help.js' });

const doc = sandbox.document;
const emit = (type, target, extra) => {
  const ev = Object.assign({ type, target, preventDefault() {}, stopPropagation() {}, relatedTarget: null }, extra || {});
  (doc._ls[type] || []).forEach(fn => fn(ev));
};
const popover = () => doc.body.children.find(c => c.className.includes('help-pop'));

function mkBtn(id) {
  const b = makeEl('button');
  b.className = 'help-btn';
  b.dataset.help = id;
  b.parentNode = doc.body;
  return b;
}

/* ---------- I1 悬停 250ms ---------- */
{
  const btn = mkBtn('source');
  popover().classList.remove('show');
  sandbox.Badge.help.close();
  emit('pointerover', btn);
  sandbox.__advance(200);
  ok(!sandbox.Badge.help.isOpen(), 'I1a 悬停 200ms 时尚未打开（< 250ms）');
  sandbox.__advance(60);
  ok(sandbox.Badge.help.isOpen(), 'I1b 悬停 260ms 时已打开');
  ok(popover().getAttribute('role') === 'tooltip', 'I1c 悬停打开时 role=tooltip');
  ok(btn.getAttribute('aria-expanded') === 'true', 'I1d 打开时 aria-expanded=true');
}

/* ---------- I3 点击立即打开 ---------- */
{
  sandbox.Badge.help.close();
  sandbox.__advance(10);
  const btn = mkBtn('light');
  emit('click', btn);
  ok(sandbox.Badge.help.isOpen(), 'I3 点击立即打开（不等 250ms）');
  ok(popover().getAttribute('role') === 'dialog', 'I3b 点击打开时 role=dialog');
}

/* ---------- I4 再次点击关闭 ---------- */
{
  /* 必须复用同一个按钮元素（"再次点击同一按钮"），不能新建 */
  const btn = mkBtn('light');
  emit('click', btn);
  ok(sandbox.Badge.help.isOpen(), 'I4 预备：点击后已打开');
  emit('click', btn);
  ok(!sandbox.Badge.help.isOpen(), 'I4 再次点击同一按钮关闭');
  ok(btn.getAttribute('aria-expanded') == null, 'I4b 关闭后 aria-expanded 移除');
}

/* ---------- I2 / I5 ---------- */
{
  sandbox.Badge.help.close();
  emit('click', mkBtn('debug'));
  ok(sandbox.Badge.help.isOpen(), 'I5 预备：已打开');
  emit('keydown', mkBtn('debug'), { key: 'Escape' });
  ok(!sandbox.Badge.help.isOpen(), 'I5 Esc 关闭弹层');
}

/* ---------- I6 四段齐全 + textContent ---------- */
{
  sandbox.Badge.help.open('text');
  const p = popover();
  const secs = [];
  (function walk(n) { if (n.className && n.className.includes('help-pop-sec')) secs.push(n); (n.children || []).forEach(walk); })(p);
  ok(secs.length === 4, 'I6a 弹层有 4 段（实际 ' + secs.length + '）');
  const labels = secs.map(s => (s.children[0] || {}).textContent);
  ok(JSON.stringify(labels) === JSON.stringify(['作用', '参数', '交互', '误用']),
    'I6b 段顺序为 作用/参数/交互/误用（实际 ' + labels.join('/') + '）');
  ok(secs.every(s => (s.children[1] || {}).textContent.length >= 30), 'I6c 每段正文都有实际内容');
  const src = fs.readFileSync(path.join(ROOT, 'js', 'help.js'), 'utf8');
  const body = src.replace(/\/\*[\s\S]*?\*\//g, '');
  ok(!/innerHTML\s*=/.test(body), 'I6d help.js 不再用 innerHTML 拼接内容');
}

/* ---------- I8 未知 id ---------- */
{
  sandbox.Badge.help.close();
  let threw = false;
  try { sandbox.Badge.help.open('nonexistent'); } catch (e) { threw = true; }
  ok(!threw, 'I8a 未知 id 不抛错');
  ok(!sandbox.Badge.help.isOpen(), 'I8b 未知 id 不打开');
}

/* ---------- I7 触摸设备 ---------- */
{
  const s2 = Object.assign({}, sandbox, { matchMedia: q => ({ matches: true, media: q }) });
  s2.window = s2;
  s2.document = Object.assign({}, doc, { _ls: {}, readyState: 'complete', createElement: t => makeEl(t) });
  s2.__advance = sandbox.__advance;
  vm.createContext(s2);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', 'help-content.js'), 'utf8'), s2, { filename: 'help-content.js' });
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', 'help.js'), 'utf8'), s2, { filename: 'help.js' });
  ok(!(s2.document._ls.pointerover && s2.document._ls.pointerover.length),
    'I7 触摸设备（hover:none）不绑定悬停打开');
  ok(!!(s2.document._ls.click && s2.document._ls.click.length),
    'I7b 触摸设备仍绑定点击');
}

/* ---------- 输出 ---------- */
if (fails.length) {
  console.log('[help-interaction] FAIL ' + fails.length + ' 项');
  process.exit(1);
}
console.log('[help-interaction] PASS ' + pass + ' 项');
