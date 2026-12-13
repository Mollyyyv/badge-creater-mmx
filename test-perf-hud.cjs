#!/usr/bin/env node
'use strict';
/*
 * test-perf-hud.cjs — 性能观测契约（无浏览器）
 *
 * 断言：
 *   P1 perf-hud.js 注册 NS.perf，导出 start/stop/snapshot/runScenario/bump
 *   P2 环形缓冲有上限（不会无限增长）
 *   P3 snapshot 字段齐全（p50/p95/p99/max/frames/counters）
 *   P4 counters 累计正确
 *   P5 未带 ?perf=1 时不创建 HUD 节点
 *   P6 计数点已插到关键热点（layer-thumb / renderer / layer-stack / main）
 *   P7 scheduler.stats() 也在 snapshot 里（用于定位阶段耗时）
 *
 * 用法：node test-perf-hud.cjs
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

function makeEnv(search) {
  const raf = [];
  const env = {
    window: null,
    console: { log() {}, warn() {}, error() {} },
    performance: { now: () => Date.now() },
    requestAnimationFrame: fn => { raf.push(fn); return raf.length; },
    setInterval: () => 1,
    clearInterval: () => {},
    location: { search: search || '' },
    document: {
      readyState: 'complete',
      hidden: false,
      _nodes: [],
      body: { appendChild(n) { env.document._nodes.push(n); } },
      createElement(t) { return { tagName: t.toUpperCase(), id: '', style: {}, textContent: '' }; },
      addEventListener() {},
    },
  };
  env.window = env;
  env.__raf = raf;
  return env;
}

function load(env) {
  vm.createContext(env);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/perf-hud.js'), 'utf8'), env, { filename: 'perf-hud.js' });
  return env.Badge.perf;
}

/* ---------- P1 导出 ---------- */
{
  const env = makeEnv('');
  const P = load(env);
  ok(!!P, 'P1a NS.perf 已注册');
  for (const fn of ['start', 'stop', 'snapshot', 'runScenario', 'bump']) {
    ok(typeof P[fn] === 'function', 'P1b 导出 ' + fn);
  }
}

/* ---------- P5 无 ?perf=1 不建 HUD ---------- */
{
  const env = makeEnv('');
  load(env);
  ok(env.document._nodes.length === 0, 'P5 未带 ?perf=1 时不创建 HUD 节点');
}
{
  const env = makeEnv('?perf=1');
  const P = load(env);
  ok(env.document._nodes.some(n => n.id === 'perf-hud'), 'P5b 带 ?perf=1 时创建 HUD 节点');
  ok(P.enabled === true, 'P5c 带 ?perf=1 时采样开启');
}

/* ---------- P3 / P4 ---------- */
{
  const env = makeEnv('');
  const P = load(env);
  P.bump('thumbBuilt'); P.bump('thumbBuilt'); P.bump('glExtract');
  const s = P.snapshot();
  for (const k of ['p50', 'p95', 'p99', 'max', 'frames', 'counters']) {
    ok(Object.prototype.hasOwnProperty.call(s, k), 'P3 snapshot 含 ' + k);
  }
  ok(s.total.thumbBuilt === 2 && s.total.glExtract === 1, 'P4 counters 累计正确');
  P.bump('notARealCounter');
  ok(!Object.prototype.hasOwnProperty.call(s.total, 'notARealCounter'), 'P4b 未知计数器被忽略');
}

/* ---------- P2 环形缓冲上限 ---------- */
{
  const src = fs.readFileSync(path.join(ROOT, 'js/perf-hud.js'), 'utf8');
  ok(/const CAP = \d+/.test(src), 'P2a 环形缓冲有固定容量');
  ok(/Float32Array\(CAP\)/.test(src), 'P2b 使用定长 Float32Array（不增长）');
  ok(/head = \(head \+ 1\) % CAP/.test(src), 'P2c 满后覆盖最旧（不扩容）');
}

/* ---------- P6 计数点接线 ---------- */
const at = (f, k) => fs.readFileSync(path.join(ROOT, f), 'utf8').includes("NS.perf.bump('" + k + "')");
ok(at('js/layer-thumb.js', 'thumbBuilt'), 'P6a 计数点 thumbBuilt（layer-thumb）');
ok(at('js/renderer.js', 'glExtract'), 'P6b 计数点 glExtract（renderer 离屏提取）');
ok(at('js/layer-stack.js', 'domListRebuild'), 'P6c 计数点 domListRebuild（列表重建）');
ok(at('js/main.js', 'bakeFull'), 'P6d 计数点 bakeFull（强制重烘）');
ok(at('js/main.js', 'atlasBuild'), 'P6e 计数点 atlasBuild（图集重合成）');
ok(at('js/main.js', 'hoverPick'), 'P6f 计数点 hoverPick');
ok(at('js/main.js', 'syncCalls'), 'P6g 计数点 syncCalls');

/* ---------- P7 scheduler 统计 ---------- */
{
  const env = makeEnv('');
  env.Badge = { scheduler: { stats: () => ({ flushes: 3, idleSkips: 7 }) } };
  const P = load(env);
  const s = P.snapshot();
  ok(s.scheduler && s.scheduler.flushes === 3, 'P7 snapshot 带 scheduler.stats()');
}

/* ---------- 输出 ---------- */
if (fails.length) {
  console.log('[perf-hud] FAIL ' + fails.length + ' 项');
  process.exit(1);
}
console.log('[perf-hud] PASS ' + pass + ' 项');
