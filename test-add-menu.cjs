#!/usr/bin/env node
'use strict';
/*
 * test-add-menu.cjs — 图层区两按钮的悬停 11 项菜单
 *
 * 需求（2026-12-03）：鼠标悬浮于【＋文本层】或【＋文本框】时，
 * 以下拉菜单形式展示 11 种预设，点击即可按该预设新建。
 *
 * 核心风险 R1（方案里评为高风险）：鼠标从按钮移向菜单时菜单消失，导致点不到。
 * 因此本测试专门覆盖"移出按钮后、移入菜单前"的 200ms 窗口。
 *
 * 运行：node test-add-menu.cjs
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = __dirname;

let pass = 0;
const fails = [];
function ok(cond, name) { if (cond) { pass++; return; } fails.push(name); console.error('  \u2717 ' + name); }

/* ---------- 假 DOM（支持事件与定时器推进） ---------- */
function makeEnv() {
  const byId = {};
  const timers = [];
  let now = 0;
  class El {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.id = ''; this.className = ''; this.children = [];
      this.style = {}; this.dataset = {}; this.hidden = false;
      this.textContent = ''; this.listeners = {};
      this.offsetWidth = 220;
    }
    appendChild(c) { this.children.push(c); c.parentNode = this; return c; }
    addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); }
    /* 事件冒泡：与浏览器一致（菜单的点击监听挂在容器上，靠冒泡捕获子项点击） */
    dispatch(t) {
      const ev = { target: this, preventDefault() {}, stopPropagation() { ev.__stopped = true; } };
      let n = this;
      while (n) {
        const fns = n.listeners[t];
        if (fns) fns.forEach(fn => fn(ev));
        if (ev.__stopped) break;
        n = n.parentNode;
      }
    }
    getBoundingClientRect() { return { left: 20, top: 100, right: 120, bottom: 128, width: 100, height: 28 }; }
    set innerHTML(v) { if (v === '') this.children = []; }
    get innerHTML() { return ''; }
    closest(sel) {
      let n = this;
      while (n) {
        if (sel === '[data-preset-id]' && n.dataset && n.dataset.presetId != null) return n;
        n = n.parentNode;
      }
      return null;
    }
  }
  const menu = new El('div'); menu.id = 'add-menu'; menu.hidden = true;
  byId['add-menu'] = menu;

  function El2WithBody() {}
  void El2WithBody;
  const document = {
    getElementById(id) { return byId[id] || null; },
    createElement(t) { return new El(t); },
    body: { appendChild() {} },
    addEventListener() {},
  };
  const sb = {
    console: { log() {}, warn() {}, error() {}, info() {} },
    document,
    innerWidth: 1280,
    setTimeout(fn, ms) { const t = { fn, at: now + (ms || 0), id: timers.length }; timers.push(t); return t.id; },
    clearTimeout(id) { const t = timers[id]; if (t) t.dead = true; },
  };
  sb.window = sb; sb.self = sb;
  function advance(ms) {
    now += ms;
    for (const t of timers.slice()) {
      if (!t.dead && t.at <= now) { t.dead = true; t.fn(); }
    }
  }
  vm.createContext(sb);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/add-menu.js'), 'utf8'), sb, { filename: 'add-menu.js' });
  return { NS: sb.window.Badge, document, menu, advance, El, byId };
}

const env = makeEnv();
const AM = env.NS.addMenu;
ok(!!AM, 'NS.addMenu 已导出');
ok(typeof AM.attach === 'function', '导出 attach');
ok(AM._OPEN_DELAY === 150, `展开延迟 150ms（实际 ${AM._OPEN_DELAY}）`);
ok(AM._CLOSE_DELAY === 200, `收起延迟 200ms（实际 ${AM._CLOSE_DELAY}）`);

/* ---------- 11 项菜单项 ---------- */
const ITEMS = [
  { id: 'preset-v2-title-arch', name: '主标题弧排', desc: '上弧线主标题' },
  { id: 'preset-v2-sub-straight', name: '副标题直排', desc: '直排副标题' },
  { id: 'preset-v2-ring-brand', name: '环字品牌名', desc: '整圈环字' },
  { id: 'preset-v2-year-diagonal', name: '年份斜排', desc: '斜排年份' },
  { id: 'preset-v2-outline-emphasis', name: '描边强调', desc: '金质超粗' },
  { id: 'preset-v2-min-flat', name: '极简平涂', desc: '双行平涂' },
  { id: 'layout:straight', name: '直排', desc: '布局' },
  { id: 'layout:archUp', name: '上弧线', desc: '布局' },
  { id: 'layout:archDown', name: '下弧线', desc: '布局' },
  { id: 'layout:ring', name: '整圈环字', desc: '布局' },
  { id: 'layout:diagonal', name: '斜排', desc: '布局' },
];
ok(ITEMS.length === 11, '测试数据 11 项');

/* ---------- B1：悬停 150ms 后展开 ---------- */
{
  const btn = new env.El('button');
  const picked = [];
  AM.attach(btn, () => ITEMS, id => picked.push(id));
  ok(env.menu.hidden, '初始隐藏');
  btn.dispatch('mouseenter');
  ok(env.menu.hidden, 'B1 刚悬停时还没展开（未到 150ms）');
  env.advance(140);
  ok(env.menu.hidden, 'B1 140ms 仍未展开');
  env.advance(20);
  ok(!env.menu.hidden, 'B1 160ms 后已展开');
}

/* ---------- B2：菜单含 11 项 ---------- */
{
  ok(env.menu.children.length === 11, `B2 菜单含 11 项（实际 ${env.menu.children.length}）`);
  const ids = env.menu.children.map(c => c.dataset.presetId);
  ok(ids.length === 11 && ids.every(Boolean), 'B2 每项都带 data-preset-id');
  ok(ids[0] === 'preset-v2-title-arch' && ids[10] === 'layout:diagonal', 'B2 首末项正确');
}

/* ---------- B3：点项回调正确 id，且菜单收起 ---------- */
{
  AM.close();
  const btn = new env.El('button');
  const picked = [];
  AM.attach(btn, () => ITEMS, id => picked.push(id));
  btn.dispatch('mouseenter');
  env.advance(160);
  ok(!env.menu.hidden, 'B3 前置：菜单已展开');
  const item = env.menu.children[3];
  item.parentNode = env.menu;
  item.dispatch('click');
  ok(picked.length === 1 && picked[0] === 'preset-v2-year-diagonal',
    `B3 点第 4 项回调正确 id（实际 ${JSON.stringify(picked)}）`);
  ok(env.menu.hidden, 'B3 点击后菜单立即收起');
}

/* ---------- B5/B6：移出按钮后的关闭窗口（R1 核心） ---------- */
{
  AM.close();
  const btn = new env.El('button');
  AM.attach(btn, () => ITEMS, () => {});
  btn.dispatch('mouseenter');
  env.advance(160);
  ok(!env.menu.hidden, 'B6 前置：已展开');

  btn.dispatch('mouseleave');
  env.advance(100);
  ok(!env.menu.hidden, `B6 移出 100ms 内仍可见（给移入菜单留时间）`);
  /* 在关闭窗口内进入菜单 */
  env.menu.dispatch('mouseenter');
  env.advance(300);
  ok(!env.menu.hidden, 'B6 移入菜单后不会因按钮的定时器关闭（R1 已缓解）');

  /* 离开菜单 200ms 后关闭 */
  env.menu.dispatch('mouseleave');
  env.advance(150);
  ok(!env.menu.hidden, 'B5 离开菜单 150ms 内仍可见');
  env.advance(80);
  ok(env.menu.hidden, 'B5 离开菜单 230ms 后关闭');
}

/* ---------- B7：单节点复用（两个按钮共享同一个 #add-menu） ---------- */
{
  AM.close();
  const b1 = new env.El('button');
  const b2 = new env.El('button');
  AM.attach(b1, () => ITEMS, () => {});
  AM.attach(b2, () => ITEMS, () => {});
  const nodes = [...Object.values(env.byId)].filter(e => e.id === 'add-menu');
  ok(nodes.length === 1, `B7 只有一个 #add-menu 节点（实际 ${nodes.length}）`);
  ok(b1.__addMenuBound && b2.__addMenuBound, 'B7 两个按钮都已绑定');
  /* 重复 attach 不应重复绑定 */
  AM.attach(b1, () => ITEMS, () => {});
  ok(b1.__addMenuBound === true, 'B7 重复 attach 幂等');
}

/* ---------- B8：菜单项名称与副标题 ---------- */
{
  AM.close();
  const btn = new env.El('button');
  AM.attach(btn, () => ITEMS, () => {});
  btn.dispatch('mouseenter');
  env.advance(160);
  const first = env.menu.children[0];
  const nameEl = first.children[0];
  const descEl = first.children[1];
  ok(nameEl && nameEl.textContent === '主标题弧排', `B8 名称 = 预设名（${nameEl && nameEl.textContent}）`);
  ok(descEl && descEl.textContent === '上弧线主标题', `B8 副标题 = desc（${descEl && descEl.textContent}）`);
}

/* ---------- 静态：HTML 与脚本 ---------- */
{
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const ui = fs.readFileSync(path.join(ROOT, 'js', 'ui.js'), 'utf8');
  const ls = fs.readFileSync(path.join(ROOT, 'js', 'layer-stack.js'), 'utf8');
  const main = fs.readFileSync(path.join(ROOT, 'js', 'main.js'), 'utf8');
  ok((html.match(/id="add-menu"/g) || []).length === 1, 'HTML 中 #add-menu 唯一');
  ok(/js\/add-menu\.js/.test(html), 'HTML 引入 add-menu.js');
  ok(/NS\.addMenu\.attach/.test(ls), 'layer-stack.js 给＋文本层挂了菜单');
  ok(/NS\.addMenu\.attach/.test(ui), 'ui.js 给＋文本框挂了菜单');
  ok(/getTextPresetMenu/.test(main), 'main.js 提供 getTextPresetMenu');
}

console.log('\n' + pass + ' 项通过，' + fails.length + ' 项失败');
if (fails.length) process.exit(1);
