#!/usr/bin/env node
'use strict';
/*
 * test-render-contract.cjs — 渲染接口的**运行时**契约（真起服务、真发请求）
 *
 * 为什么需要它：test-render-copy.cjs 是纯源码正则断言，评审实测它能被 5 组
 * 语义变异绕过（失败 msg 换常量、renderHint 恒 unknown、lastErrorCode 恒 null…）。
 * 这道闸门不读源码，只验证**实际响应**是否满足契约。
 *
 * 运行：node --no-warnings test-render-contract.cjs
 * 约束：只起本仓 server（mock provider、无 headless 渲染），只打 3 个请求；
 *       数据落 WB_DATA_DIR=<临时目录>，**绝不碰 server/data**。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = __dirname;
const PORT = 18093 + (process.pid % 100);
const BASE = 'http://127.0.0.1:' + PORT;
const GUARD = require('./test-lib/prod-data-guard.cjs');

let pass = 0, fail = 0;
const fails = [];
const ok = (c, m) => { if (c) pass++; else { fail++; fails.push(m); console.error('  ✗ ' + m); } };
const eq = (a, b, m) => ok(a === b, m + '（期望 ' + JSON.stringify(b) + '，实际 ' + JSON.stringify(a) + '）');

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function req(method, p, body) {
  const res = await fetch(BASE + p, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch (e) { /* 非 JSON：留 null */ }
  return { status: res.status, json };
}

(async () => {
  const before = GUARD.snapshot();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'badge-contract-'));
  const child = spawn(process.execPath, ['--no-warnings', 'server.js'], {
    cwd: path.join(ROOT, 'server'),
    env: Object.assign({}, process.env, {
      PORT: String(PORT),
      WB_DATA_DIR: dataDir,       // 数据落临时目录，不碰 server/data
      AI_PROVIDER: 'mock',
      BADGE_RENDER_TOKEN: '',     // 开放模式
    }),
    stdio: 'ignore',
  });

  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    await sleep(250);
    try { await req('GET', '/api/db/health'); up = true; } catch (e) { /* 还没起 */ }
  }

  try {
    ok(up, '服务在 15s 内起来');
    if (up) {
      /* ---------- A. health：独立排障三键 ---------- */
      const h = await req('GET', '/api/render/health');
      eq(h.status, 200, 'A1 health HTTP 200');
      const hd = h.json || {};
      ok(hd.edge !== undefined, 'A2 health 含 edge');
      ok(hd.edgePath !== undefined, 'A3 health 含 edgePath');
      eq(hd.renderToken, 'open', 'A4 未配 token → renderToken=open');
      ok('lastErrorCode' in hd, 'A5 health 含 lastErrorCode 键');
      ok('lastErrorAt' in hd, 'A6 health 含 lastErrorAt 键');

      /* ---------- B. 非法快照 id：400 + 可排查字段 ---------- */
      const bad = await req('POST', '/api/render/badge', { snapshotId: 'bad', size: 512, traceId: 'tr-1' });
      eq(bad.status, 400, 'B1 非法 id → HTTP 400');
      const b = bad.json || {};
      eq(b.code, 'BADGE_SPEC_INVALID', 'B2 code=BADGE_SPEC_INVALID');
      ok(typeof b.msg === 'string' && b.msg.indexOf('快照 id') >= 0, 'B3 msg 指向快照 id（实际 ' + JSON.stringify(b.msg) + '）');
      ok(typeof b.msg === 'string' && b.msg.indexOf('生成器渲染环境无关') >= 0, 'B4 msg 说明与渲染环境无关');
      const bd = b.detail || {};
      eq(bd.stage, 'validate', 'B5 detail.stage=validate');
      ok(typeof bd.hint === 'string' && bd.hint.length > 0, 'B6 detail.hint 非空');
      ok(bd.hint && bd.hint.indexOf('复制') >= 0, 'B7 hint 指向「复制」取 id（stage=validate 专属提示）');
      eq(bd.traceId, 'tr-1', 'B8 detail.traceId 原样回传（只加不减）');
      ok(!('snapshotId' in bd), 'B9 detail 不回 snapshotId');

      /* ---------- C. 失败后 health 记住最近一次失败 ---------- */
      const h2 = await req('GET', '/api/render/health');
      const h2d = h2.json || {};
      eq(h2d.lastErrorCode, 'BADGE_SPEC_INVALID', 'C1 health.lastErrorCode 记录上次失败');
      ok(typeof h2d.lastErrorAt === 'string' && !isNaN(Date.parse(h2d.lastErrorAt)), 'C2 lastErrorAt 是合法时间戳');

      /* ---------- D. 非法 JSON 仍按 400 处理 ---------- */
      const res = await fetch(BASE + '/api/render/badge', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{oops' });
      eq(res.status, 400, 'D1 请求体非 JSON → 400（不是 200/500）');
    }
  } finally {
    try { child.kill('SIGKILL'); } catch (e) { /* 忽略 */ }
    await sleep(300);
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (e) { /* 沙箱下可能失败，无妨 */ }
    GUARD.assertUnchanged(before, ok, '未写入 server/data');
  }

  console.log('');
  if (fail) { console.error('失败项：'); for (const m of fails) console.error('  · ' + m); }
  console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项');
  process.exit(fail ? 1 : 0);
})().catch(e => {
  console.error('闸门自身异常：' + (e && e.stack || e));
  process.exit(1);
});
