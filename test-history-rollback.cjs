#!/usr/bin/env node
/*!
 * test-history-rollback.cjs — C2 的 HTTP 端到端：事务回滚后图片必须仍可访问
 * 运行：node --no-warnings test-history-rollback.cjs
 *
 * 用「启动器」在 require server.js 之前 monkey-patch repo.createGeneration 注入失败：
 *   · once  → 首次写记录失败、重试成功：响应必须指向 /api/assets/:id，图片 200
 *   · always → 记录永远写不进：仍返回真实素材 URL + 「图片已保存，但生成记录未写入」，
 *              绝不再说「图片未落盘」，也绝不返回 15 分钟内存 id
 * 每种模式各自一个库 + 端口，跑完杀掉子进程并直接读库核对 assets/generations 行。
 */
'use strict';

/* 生产数据目录守卫：判据是「测试前后 server/data 未变化」，而不是「目录不存在」——
 * 用户自己启动过服务后该目录本来就在，用「不存在」当判据会误报并诱导删真实数据。 */
const guard = require('./test-lib/prod-data-guard.cjs');
const PROD_BEFORE = guard.snapshot();

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = __dirname;
const STAMP = Date.now().toString(36);
const WORK = path.join(ROOT, '.tmp', 'history-rollback-' + STAMP);
fs.mkdirSync(WORK, { recursive: true });
const TRACE = path.join(WORK, 'trace.txt');
const trace = m => { try { fs.appendFileSync(TRACE, m + '\n'); } catch (e) { console.warn('trace 写入失败：' + e.message); } };

const LAUNCHER = path.join(WORK, 'launcher.cjs');
fs.writeFileSync(LAUNCHER, [
  "'use strict';",
  "const path = require('path');",
  'const ROOT = process.argv[2];',
  "const MODE = process.env.WB_TEST_CG_FAULT || '';",
  "const repoMod = require(path.join(ROOT, 'server', 'ai', 'db', 'repo'));",
  'const orig = repoMod.createRepo;',
  'repoMod.createRepo = function (db) {',
  '  const r = orig(db);',
  '  if (MODE) {',
  '    const real = r.createGeneration;',
  '    let n = 0;',
  '    r.createGeneration = function (input) {',
  '      n++;',
  "      if (MODE === 'always' || n === 1) {",
  "        throw Object.assign(new Error('注入：写入生成记录失败'), { code: 10003, msg: '注入：写入生成记录失败' });",
  '      }',
  '      return real.call(r, input);',
  '    };',
  '  }',
  '  return r;',
  '};',
  "require(path.join(ROOT, 'server', 'server.js'));",
].join('\n'));

let pass = 0;
const fails = [];
const ok = (c, m) => { if (c) pass++; else { fails.push(m); trace('FAIL ' + m); } };
const eq = (a, b, m) => ok(a === b, m + '（期望 ' + JSON.stringify(b) + '，实际 ' + JSON.stringify(a) + '）');
const sleep = ms => new Promise(r => setTimeout(r, ms));

const children = [];
process.on('exit', code => { if (code !== 0) for (const c of children) { try { c.kill('SIGKILL'); } catch (e) { /* 已退出 */ } } });

function start(port, dir, mode) {
  const child = spawn(process.execPath, ['--no-warnings', LAUNCHER, ROOT], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      AI_PROVIDER: 'mock',
      AI_DAILY_LIMIT: '5',
      AI_QUOTA_FILE: path.join(dir, 'quota.json'),
      AI_PREFS_FILE: path.join(dir, 'prefs.json'),
      AI_CACHE_DIR: path.join(dir, 'cache'),
      WB_DB_FILE: path.join(dir, 'badge.db'),
      WB_TEST_CG_FAULT: mode,
      DOUBAO_API_KEY: '',
    },
    stdio: 'ignore',
  });
  children.push(child);
  trace('spawn port=' + port + ' pid=' + child.pid);
  return child;
}
function stop(child) {
  return new Promise(resolve => {
    if (!child || child.exitCode != null) return resolve();
    let done = false;
    const finish = () => { if (done) return; done = true; resolve(); };
    child.once('exit', finish);
    try { child.kill(); } catch (e) { finish(); }
    const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch (e) { /* 已退出 */ } finish(); }, 2500);
    if (t && typeof t.unref === 'function') t.unref();
    child.once('exit', () => clearTimeout(t));
  });
}
async function waitUp(base) {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(base + '/api/ai/status');
      if (r.ok) return;
    } catch (e) { /* 等待 */ }
    await sleep(200);
  }
  throw new Error('后端未就绪：' + base);
}
async function genOnce(base, prompt) {
  const r = await fetch(base + '/api/ai/text2image', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'mock', prompt, size: '1024x1024', detail: 'standard', batch: 1, variantIndex: 0,
    }),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
function readDb(file, fn) {
  const h = new DatabaseSync(file);
  try { return fn(h); } finally { h.close(); }
}

(async () => {
  trace('start');

  /* ============ A. once：首次事务失败 → 恢复成功 ============ */
  {
    const dir = path.join(WORK, 'a');
    fs.mkdirSync(dir, { recursive: true });
    const PORT = 8153;
    const BASE = 'http://127.0.0.1:' + PORT;
    const child = start(PORT, dir, 'once');
    await waitUp(BASE);
    const r1 = await genOnce(BASE, '回滚恢复测试一');
    trace('A gen status=' + r1.status + ' code=' + (r1.body && r1.body.code));
    eq(r1.status, 200, 'A1 HTTP 200');
    eq(r1.body.code, 0, 'A1 code=0');
    const item = (r1.body.data && r1.body.data[0]) || {};
    ok(/^ast_/.test(item.asset_id || ''), 'A2 响应指向真实素材 id（asset_id=' + item.asset_id + '）');
    ok((item.img_url || '').indexOf('/api/assets/') === 0, 'A2 img_url=/api/assets/:id');
    ok((item.generation_id || '').length > 0, 'A3 重试成功 → generation_id 非空');
    ok(!(r1.body.warnings || []).join('').includes('未落盘'), 'A3 不再出现「未落盘」的错误说法');
    if (item.img_url) {
      const img = await fetch(BASE + item.img_url);
      trace('A img ' + img.status);
      eq(img.status, 200, 'A4 原图可访问（200）');
      ok(Buffer.from(await img.arrayBuffer()).length > 0, 'A4 原图内容非空');
    } else {
      ok(false, 'A4 有 img_url 可访问（实际 ' + JSON.stringify(r1.body) + '）');
    }
    await stop(child);

    const dbFile = path.join(dir, 'badge.db');
    const row = readDb(dbFile, h => h.prepare('SELECT id, asset_id FROM generations WHERE asset_id = ?').get(item.asset_id || ''));
    ok(!!row, 'A5 生成记录真的写进库（指向该素材）');
    ok(!!readDb(dbFile, h => h.prepare('SELECT id FROM assets WHERE id = ?').get(item.asset_id || '')), 'A5 assets 行也在');
  }
  trace('A done');

  /* ============ B. always：记录永远写不进 → 保留素材 + 如实告警 ============ */
  {
    const dir = path.join(WORK, 'b');
    fs.mkdirSync(dir, { recursive: true });
    const PORT = 8154;
    const BASE = 'http://127.0.0.1:' + PORT;
    const child = start(PORT, dir, 'always');
    await waitUp(BASE);
    const r1 = await genOnce(BASE, '回滚恢复测试二');
    trace('B gen status=' + r1.status + ' code=' + (r1.body && r1.body.code));
    eq(r1.status, 200, 'B1 HTTP 200（图片照常返回）');
    eq(r1.body.code, 0, 'B1 code=0');
    const item = (r1.body.data && r1.body.data[0]) || {};
    ok(/^ast_/.test(item.asset_id || ''), 'B2 仍指向真实素材 id');
    ok((item.img_url || '').indexOf('/api/assets/') === 0, 'B2 img_url=/api/assets/:id（不是 15 分钟内存 id）');
    eq(item.generation_id, '', 'B3 生成记录确实没写进去');
    ok((r1.body.warnings || []).join('').includes('图片已保存，但生成记录未写入'),
      'B3 文案逐字：图片已保存，但生成记录未写入');
    ok(!(r1.body.warnings || []).join('').includes('未落盘'), 'B3 不再谎报「未落盘」');
    if (item.img_url) {
      const img = await fetch(BASE + item.img_url);
      trace('B img ' + img.status);
      eq(img.status, 200, 'B4 原图可访问（200）');
    } else {
      ok(false, 'B4 有 img_url 可访问（实际 ' + JSON.stringify(r1.body) + '）');
    }
    await stop(child);

    const dbFile = path.join(dir, 'badge.db');
    const asset = readDb(dbFile, h => h.prepare('SELECT id, file_name FROM assets WHERE id = ?').get(item.asset_id || ''));
    ok(!!asset, 'B5 assets 行存在（有行）');
    ok(!!asset && fs.existsSync(path.join(dir, 'images', asset.file_name)), 'B5 图片文件存在（有文件）—— 不是孤儿也不是死链');
    const gen = readDb(dbFile, h => h.prepare('SELECT id FROM generations WHERE asset_id = ?').get(item.asset_id || ''));
    eq(gen, undefined, 'B6 没有生成记录（与 warnings 说的完全一致）');
  }
  trace('B done');

  guard.assertUnchanged(PROD_BEFORE, ok, '测试没有改动 server/data（生产目录）');

  const MIN = 16;
  if (pass < MIN) { fails.push('断言数不足 ' + MIN + '（实际 ' + pass + '）'); }
  const summary = '通过 ' + pass + ' 项，失败 ' + fails.length + ' 项';
  fs.writeFileSync(path.join(WORK, 'result.txt'), summary + '\n' + fails.join('\n'));
  try { fs.writeFileSync(1, '\n' + summary + '\n'); } catch (e) { /* 管道已关时忽略 */ }
  if (fails.length) process.exit(1);
  process.exit(0);
})().catch(e => {
  trace('CRASH ' + (e && (e.stack || e.message)));
  for (const c of children) { try { c.kill('SIGKILL'); } catch (e2) { /* 已退出 */ } }
  process.exit(1);
});
