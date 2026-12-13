#!/usr/bin/env node
/*!
 * test-db-health-gate.cjs — 数据库只读闸门：自检节流 + 可恢复（I4）
 * 运行：node --no-warnings test-db-health-gate.cjs
 *
 * 守护两个真实踩过的坑：
 *  ① 每次写入都跑 PRAGMA integrity_check（12MB 库实测 21–23ms）→ 改成最多 10 分钟一次；
 *  ② 一次自检失败就永久只读，必须重启服务 —— 改成「后续自检成功就解除只读」，
 *     同时保留「只有显式失败才算失败」：null（没检查过）绝不能当失败。
 */
'use strict';

let pass = 0;
const fails = [];
const ok = (c, m) => { if (c) pass++; else { fails.push(m); console.error('  ✗ ' + m); } };
const eq = (a, b, m) => ok(a === b, m + '（期望 ' + JSON.stringify(b) + '，实际 ' + JSON.stringify(a) + '）');

const { createHealthGate, DEFAULT_INTERVAL_MS } = require('./server/ai/db/health');

let nowMs = 1000000;
const now = () => nowMs;
const logs = [];
const log = {
  error: m => logs.push('E ' + m),
  warn: m => logs.push('W ' + m),
  log: m => logs.push('L ' + m),
};

eq(DEFAULT_INTERVAL_MS, 10 * 60 * 1000, 'I4a 默认自检间隔 = 10 分钟（不再每秒一次）');

/* ---------- 1. 没检查过 ≠ 失败 ---------- */
{
  let checks = 0;
  const gate = createHealthGate({ selfCheck: () => { checks++; return { ok: true, detail: '' }; }, now, log, intervalMs: 1000 });
  eq(gate.checkedOk, null, 'I4b 初始 checkedOk=null');
  eq(gate.blocked, false, 'I4c 没检查过时 blocked=false（null 绝不当失败）');
  eq(gate.readonly, null, 'I4c 没检查过时 readonly=null');
  gate.startup(null);
  gate.refresh();
  eq(checks, 0, 'I4d startup(null) 之后立刻写入不会触发自检（冷启动预算）');
}

/* ---------- 2. 失败 → 只读；节流期内不重复检查 ---------- */
const scripted = [];
const calls = [];
const gate = createHealthGate({
  selfCheck: () => { calls.push(nowMs); return scripted.shift() || { ok: true, detail: '' }; },
  now, log, intervalMs: 10 * 60 * 1000,
});
scripted.push({ ok: false, detail: 'database disk image is malformed' });
gate.startup(null);
nowMs += 10 * 60 * 1000 + 1;
gate.refresh();
eq(calls.length, 1, 'I4e 第一次写入做一次自检');
eq(gate.readonly, 'database disk image is malformed', 'I4e 失败 → readonly=detail');
eq(gate.blocked, true, 'I4e 失败 → blocked=true');
eq(gate.checkedOk, false, 'I4e checkedOk=false');
nowMs += 60 * 1000;                     // 1 分钟后
gate.refresh();
eq(calls.length, 1, 'I4f 节流期内（10 分钟内）不再跑 integrity_check');
eq(gate.blocked, true, 'I4f 节流期内仍只读');

/* ---------- 3. 到点后再检查；成功 → 解除只读（可恢复） ---------- */
nowMs += 10 * 60 * 1000 - 60 * 1000;    // 累计约 10 分钟
scripted.push({ ok: true, detail: 'ok' });
gate.refresh();
eq(calls.length, 2, 'I4g 10 分钟后重新自检');
eq(gate.blocked, false, 'I4g 自检恢复通过 → 解除只读（不必重启）');
eq(gate.readonly, null, 'I4g readonly 清空');
eq(gate.checkedOk, true, 'I4g checkedOk=true');
ok(logs.some(l => l.indexOf('解除只读') >= 0), 'I4g 解除只读有日志');

/* ---------- 4. selfCheck 抛错 → 只读；之后成功同样能解除 ---------- */
{
  let mode = 'throw';
  const g2 = createHealthGate({
    selfCheck: () => { if (mode === 'throw') throw new Error('database is locked'); return { ok: true, detail: 'ok' }; },
    now, log, intervalMs: 0,
  });
  g2.startup(null);
  g2.refresh();
  eq(g2.blocked, true, 'I4h 自检抛错 → 只读（不能崩服务）');
  ok(/selfCheck 抛错/.test(g2.readonly || ''), 'I4h readonly 记录抛错原因');
  mode = 'ok';
  g2.refresh();
  eq(g2.blocked, false, 'I4h 之后自检成功 → 解除只读');
}

/* ---------- 5. WB_DB_FORCE_READONLY（测试钩子）：永久锁住，且不做自检 ---------- */
{
  let checks = 0;
  const g3 = createHealthGate({ selfCheck: () => { checks++; return { ok: true, detail: '' }; }, now, log, intervalMs: 0 });
  g3.force('WB_DB_FORCE_READONLY（测试钩子）');
  eq(g3.blocked, true, 'I4i force 后 blocked=true');
  eq(g3.readonly, 'WB_DB_FORCE_READONLY（测试钩子）', 'I4i force 原因原样');
  g3.refresh();
  eq(checks, 0, 'I4i force 模式不跑自检');
  eq(g3.blocked, true, 'I4i force 的只读不会因为自检被清掉');
}

/* ---------- 6. 启动自检失败也要能被后续成功恢复 ---------- */
{
  const g4 = createHealthGate({ selfCheck: () => ({ ok: true, detail: 'ok' }), now, log, intervalMs: 0 });
  g4.startup({ ok: false, detail: '启动自检失败' });
  eq(g4.blocked, true, 'I4j startup 失败 → 只读');
  g4.refresh();
  eq(g4.blocked, false, 'I4j 后续成功 → 解除只读');
}

const MIN = 22;
if (pass < MIN) fails.push('断言数不足 ' + MIN + '（实际 ' + pass + '）');
console.log('\n通过 ' + pass + ' 项，失败 ' + fails.length + ' 项');
if (fails.length) { fails.forEach(f => console.error('  - ' + f)); process.exit(1); }
process.exit(0);
