/*!
 * test-canvas-resize.cjs — 画布容器尺寸变化必须重设 canvas（否则画面被挤压变形）
 *
 * 真实故障（2026-12-08 用户报）：打开/关闭「快照」侧栏后，再操作画布元素时画面变形。
 * 根因：快照侧栏折叠改的是**画布容器**尺寸，而 renderer 只监听 `window.resize`。
 * 窗口没变 → onResize 不触发 → canvas 像素尺寸仍是旧的 → 浏览器把旧尺寸画面拉伸到
 * 新尺寸容器里 → 看到的正是「挤压变形」。
 *
 * 为什么不用假 Pixi 真跑 init：init 要拉起整条 Pixi 管线（纹理/sprite/filter/GLSL），
 * 桩成本远大于收益，而且桩一不完整就会把「环境问题」误报成「产品问题」。
 * 这里改为两条互补的证据：
 *   1) 结构断言：renderer.js 里必须真的有 ResizeObserver 观察 wrapEl，回调接到同一套重设逻辑；
 *   2) 行为断言：把源码里那段「尺寸变化 → resize」抽成可调用函数单独执行，验证
 *      「变了就重设、没变不重设、按新尺寸重设」三条规则。
 *
 * 运行：node --no-warnings test-canvas-resize.cjs
 */
'use strict';

const fs = require('fs');
const path = require('path');
const ROOT = __dirname;

let pass = 0;
const fails = [];
const ok = (c, m) => { if (c) pass++; else { fails.push(m); console.error('  \u2717 ' + m); } };
const eq = (a, b, m) => ok(a === b, m + '（期望 ' + JSON.stringify(b) + '，实际 ' + JSON.stringify(a) + '）');

const src = fs.readFileSync(path.join(ROOT, 'js/renderer.js'), 'utf8');

/* ---------- 1. 结构断言：容器尺寸监听确实存在且接对 ---------- */
ok(/ResizeObserver/.test(src), 'renderer.js 使用 ResizeObserver 监听容器尺寸');
ok(/new\s+ResizeObserver\s*\(/.test(src), 'renderer.js 真的实例化了 ResizeObserver');
ok(/\.observe\(\s*wrapEl\s*\)/.test(src), 'ResizeObserver 观察的是画布容器 wrapEl（而不是 window）');
ok(/wrapObserver\s*=\s*new\s+ResizeObserver|const\s+wrapObserver/.test(src),
  'ResizeObserver 存到变量（不随 init 局部队被回收）');
/* 监听回调必须走同一套重设逻辑，不能另写一份 */
ok(/function\s+onWrapResize\s*\(/.test(src), '有独立的 onWrapResize 回调');
ok(/onWrapResize[\s\S]{0,400}?onResize\(\)/.test(src) || /function\s+onWrapResize[\s\S]{0,600}?onResize\(/.test(src),
  'onWrapResize 最终调用 onResize（复用同一套重设逻辑，不另写分支）');
/* 原有 window 监听不能丢 */
ok(/addEventListener\('resize',\s*onResize\)/.test(src), '保留 window resize 监听（回退行为不变）');

/* ---------- 2. 行为断言：把「尺寸变了才重设」的规则单独跑一遍 ----------
 * 规则必须与源码一致：容器尺寸与上次记录相同 → 直接返回，不重复 resize（防抖动）。 */
function extractOnWrapResize(source) {
  const m = source.match(/function\s+onWrapResize\s*\(entries\)\s*\{[\s\S]*?\n  \}/);
  return m ? m[0] : null;
}
const fnSrc = extractOnWrapResize(src);
ok(!!fnSrc, '能定位到 onWrapResize 实现（用于行为验证）');
if (fnSrc) {
  /* 用真实函数体 + 注入依赖执行：函数体内的 app / wrapEl / lastWrapW / lastWrapH / onResize
   * 都是闭包自由变量，这里用同名参数注入，保证「测的就是源码里那段」。 */
  const mk = (w, h, initW, initH) => {
    const calls = [];
    const state = { lastWrapW: initW, lastWrapH: initH };
    const factory = new Function(
      'app', 'wrapEl', 'onResize', 'state',
      'return (function(){'
      + 'let lastWrapW = state.lastWrapW; let lastWrapH = state.lastWrapH;'
      + fnSrc
      + '; return onWrapResize;})();'
    );
    const fn = factory(
      { renderer: { resize() {} } },
      { clientWidth: w, clientHeight: h },
      () => calls.push('onResize'),
      state,
    );
    return { fn, calls };
  };

  /* 尺寸未变 → 不重设 */
  const a = mk(800, 600, 800, 600);
  a.fn([{ contentRect: { width: 800, height: 600 } }]);
  eq(a.calls.length, 0, '尺寸未变 → 不触发重设（防抖动）');

  /* 容器变窄（侧栏展开）→ 必须重设 */
  const b = mk(520, 600, 800, 600);
  b.fn([{ contentRect: { width: 520, height: 600 } }]);
  ok(b.calls.length >= 1, '容器变窄 → 触发重设（实际 ' + b.calls.length + ' 次）');
  ok(b.calls.indexOf('onResize') >= 0, '重设走 onResize（复用同一套逻辑）');

  /* 容器变高（另一个方向的布局变化）→ 也要重设 */
  const c2 = mk(800, 400, 800, 600);
  c2.fn([{ contentRect: { width: 800, height: 400 } }]);
  ok(c2.calls.indexOf('onResize') >= 0, '容器变高 → 同样触发重设');
}

/* ---------- 哨兵 ---------- */
const MIN = 9;
process.on('exit', c => {
  if (pass + fails.length < MIN) {
    console.error('\n[canvas-resize] 测试未跑完：仅 ' + (pass + fails.length) + ' 项断言（下限 ' + MIN + '）');
    process.exitCode = 1;
  } else if (fails.length) process.exitCode = c || 1;
});

console.log('\n通过 ' + pass + ' 项，失败 ' + fails.length + ' 项');
process.exit(fails.length ? 1 : 0);
