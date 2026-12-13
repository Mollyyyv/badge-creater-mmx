#!/usr/bin/env node
'use strict';
/*
 * test-frame-scheduler.cjs — 帧调度器契约（假时钟 + 可控 rAF）
 *
 * 断言：
 *   S1 合并：连续 3 次 mark 只触发 1 次 flush
 *   S2 顺序：flush 按 UNIFORM → OVERLAY → PANEL → THUMB → REBAKE 执行（顺序不可调）
 *   S3 阶段隔离：某阶段抛错不影响后续阶段，且错误被计数
 *   S4 预算：超预算时 THUMB/REBAKE 被顺延并保留脏标
 *   S5 busy：beginBusy 期间 THUMB 被跳过；endBusy 后补标
 *   S6 看门狗：busy 超过 2s 未释放自动解除
 *   S7 页面隐藏：THUMB/REBAKE 暂停、恢复可见后补标
 *   S8 flushNow 重入保护
 *   S9 无变化时 flush 直接跳过（idleSkips）
 *
 * 用法：node test-frame-scheduler.cjs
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

/* ---------------- 可控时钟 / rAF / 定时器 ---------------- */
function makeEnv() {
  let now = 0;
  const rafQ = [];
  const timers = [];
  const env = {
    window: null,
    performance: { now: () => now },
    requestAnimationFrame: fn => { rafQ.push(fn); return rafQ.length; },
    cancelAnimationFrame: () => {},
    setTimeout: (fn, ms) => { timers.push({ at: now + (ms || 0), fn }); return timers.length; },
    clearTimeout: id => { if (timers[id - 1]) timers[id - 1].dead = true; },
    console: { error() {}, warn() {}, log() {} },
    _hidden: false,
    __now: () => now,
    __advance(ms) {
      const end = now + ms;
      for (;;) {
        const live = timers.filter(t => !t.dead).sort((a, b) => a.at - b.at);
        const t = live[0];
        if (!t || t.at > end) break;
        t.dead = true;
        now = t.at;
        try { t.fn(); } catch (e) { catchLog.push(e.message); }
      }
      now = end;
    },
    __frame(ms) {
      /* 推进时间并执行当前排队的 rAF 回调 */
      now += (ms == null ? 16 : ms);
      const q = rafQ.splice(0, rafQ.length);
      q.forEach(fn => { try { fn(now); } catch (e) { catchLog.push(e.message); } });
      return q.length;
    },
    __rafCount: () => rafQ.length,
  };
  const catchLog = [];
  env.__catchLog = catchLog;
  env.window = env;
  env.document = {
    hidden: false,
    readyState: 'complete',
    _ls: {},
    addEventListener(t, fn) { (this._ls[t] = this._ls[t] || []).push(fn); },
    removeEventListener() {},
  };
  return env;
}

function load(env) {
  vm.createContext(env);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', 'frame-scheduler.js'), 'utf8'), env,
    { filename: 'frame-scheduler.js' });
  return env.Badge.scheduler;
}

/* ---------------- S1 合并 ---------------- */
{
  const env = makeEnv();
  const S = load(env);
  const order = [];
  S.register(S.STAGE.PANEL, () => order.push('panel'));
  S.mark(S.STAGE.PANEL); S.mark(S.STAGE.PANEL); S.mark(S.STAGE.PANEL);
  ok(env.__rafCount() === 1, 'S1a 三次 mark 只排 1 个 rAF（实际 ' + env.__rafCount() + '）');
  env.__frame();
  ok(order.length === 1, 'S1b 合并后只执行 1 次阶段函数（实际 ' + order.length + '）');
}

/* ---------------- S2 顺序 ---------------- */
{
  const env = makeEnv();
  const S = load(env);
  const order = [];
  /* 故意反注册，验证执行顺序由调度器决定而不是注册顺序 */
  S.register(S.STAGE.REBAKE, () => order.push('rebake'));
  S.register(S.STAGE.THUMB, () => order.push('thumb'));
  S.register(S.STAGE.PANEL, () => order.push('panel'));
  S.register(S.STAGE.OVERLAY, () => order.push('overlay'));
  S.register(S.STAGE.UNIFORM, () => order.push('uniform'));
  S.mark(S.STAGE.FULL);
  env.__frame();
  ok(order.join('>') === 'uniform>overlay>panel>thumb>rebake',
    'S2 flush 顺序固定（实际 ' + order.join('>') + '）');
}

/* ---------------- S3 阶段隔离 ---------------- */
{
  const env = makeEnv();
  const S = load(env);
  const order = [];
  S.register(S.STAGE.UNIFORM, () => { throw new Error('boom'); });
  S.register(S.STAGE.OVERLAY, () => order.push('overlay'));
  S.register(S.STAGE.PANEL, () => order.push('panel'));
  S.mark(S.STAGE.UNIFORM | S.STAGE.OVERLAY | S.STAGE.PANEL);
  env.__frame();
  ok(order.join('>') === 'overlay>panel', 'S3a 前一阶段抛错不阻断后续（实际 ' + order.join('>') + '）');
  ok(S.stats().stageErrors.uniform === 1, 'S3b 抛错被计数到 stageErrors');
}

/* ---------------- S4 预算顺延 ---------------- */
{
  const env = makeEnv();
  const S = load(env);
  let thumbRuns = 0, panelRuns = 0;
  /* 让 UNIFORM 阶段吃掉全部预算。
   * 注意：桩时钟只在 __advance/__frame 里推进，忙等会死循环，
   * 所以这里用"推进时钟"的方式模拟耗时（等价于该阶段跑了 20ms）。 */
  S.register(S.STAGE.UNIFORM, () => { env.__advance(20); });
  S.register(S.STAGE.PANEL, () => { panelRuns++; });
  S.register(S.STAGE.THUMB, () => { thumbRuns++; });
  S.mark(S.STAGE.FULL);
  env.__frame();
  ok(panelRuns === 1, 'S4a 不可顺延阶段（PANEL）本帧完成');
  ok(thumbRuns === 0, 'S4b 超预算时 THUMB 被顺延到下一帧（实际跑了 ' + thumbRuns + '）');
  ok((S.dirty & S.STAGE.THUMB) !== 0, 'S4c 被顺延的阶段仍保留脏标');
  env.__frame();
  ok(thumbRuns === 1, 'S4d 下一帧补上 THUMB（实际 ' + thumbRuns + '）');
}

/* ---------------- S5 busy ---------------- */
{
  const env = makeEnv();
  const S = load(env);
  let thumbRuns = 0;
  S.register(S.STAGE.THUMB, () => { thumbRuns++; });
  S.beginBusy();
  S.mark(S.STAGE.THUMB);
  env.__frame();
  ok(thumbRuns === 0, 'S5a busy 期间 THUMB 不执行');
  S.endBusy();
  ok((S.dirty & S.STAGE.THUMB) !== 0, 'S5b endBusy 重新标脏 THUMB');
  env.__frame();
  ok(thumbRuns === 1, 'S5c 退出 busy 后补算（实际 ' + thumbRuns + '）');
  ok(S.busy === false, 'S5d endBusy 后 busy=false');
}

/* ---------------- S6 看门狗 ---------------- */
{
  const env = makeEnv();
  const S = load(env);
  S.beginBusy();
  ok(S.busy === true, 'S6a beginBusy 生效');
  env.__advance(2100);
  ok(S.busy === false, 'S6b 2s 未释放 → 看门狗强制解除');
  ok(S.stats().watchdog === 1, 'S6c 看门狗计数为 1');
}

/* ---------------- S7 页面隐藏 ---------------- */
{
  const env = makeEnv();
  const S = load(env);
  let thumb = 0, panel = 0;
  S.register(S.STAGE.THUMB, () => { thumb++; });
  S.register(S.STAGE.PANEL, () => { panel++; });
  env.document.hidden = true;
  S.mark(S.STAGE.THUMB | S.STAGE.PANEL);
  env.__frame();
  ok(panel === 1, 'S7a 隐藏时 PANEL 仍执行（轻量）');
  ok(thumb === 0, 'S7b 隐藏时 THUMB 暂停');
  ok((S.dirty & S.STAGE.THUMB) !== 0, 'S7c 隐藏时保留 THUMB 脏标');
  env.document.hidden = false;
  (env.document._ls.visibilitychange || []).forEach(fn => fn());
  env.__frame();
  ok(thumb === 1, 'S7d 恢复可见后补算 THUMB（实际 ' + thumb + '）');
}

/* ---------------- S8 flushNow 重入 ---------------- */
{
  const env = makeEnv();
  const S = load(env);
  let depth = 0, maxDepth = 0;
  S.register(S.STAGE.PANEL, () => {
    depth++; maxDepth = Math.max(maxDepth, depth);
    S.flushNow(S.STAGE.PANEL);   /* 回调里再触发自己 */
    depth--;
  });
  S.flushNow(S.STAGE.PANEL);
  ok(maxDepth === 1, 'S8 flushNow 重入被阻止（最大递归深度 ' + maxDepth + '）');
}

/* ---------------- S9 空 flush ---------------- */
{
  const env = makeEnv();
  const S = load(env);
  S.flush();
  ok(S.stats().idleSkips === 1, 'S9 无脏标时 flush 计为 idleSkip');
}

/* ---------------- S10 注册校验 ---------------- */
{
  const env = makeEnv();
  const S = load(env);
  S.register(S.STAGE.PANEL, 'not a function');
  ok(S._handlers(S.STAGE.PANEL) === 0, 'S10 非函数注册被忽略');
  S.register(999, () => {});
  ok(true, 'S10b 未知阶段注册不抛错');
}

/* ---------------- 输出 ---------------- */
if (fails.length) {
  console.log('[frame-scheduler] FAIL ' + fails.length + ' 项');
  process.exit(1);
}
console.log('[frame-scheduler] PASS ' + pass + ' 项');
