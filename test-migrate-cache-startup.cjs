#!/usr/bin/env node
/*!
 * test-migrate-cache-startup.cjs — 启动路径：迁移没完成时**不得**跑 store.cleanup()
 * 运行：node --no-warnings test-migrate-cache-startup.cjs
 *
 * 守护的东西（C1）：旧缓存 `.cache/ai` 里只要有一张没搬进 assets（ENOSPC / EBUSY / 坏 sidecar），
 * 整个目录就还“活着”。这时若照旧调用 aiStore.cleanup()，超过 24h 的记录会被连图一起删掉 ——
 * 正好删掉迁移没救出来的那几张，而这次改造的核心诉求就是“生成过的图一张都不能丢”。
 *
 * 这里起一个真实 server/server.js：缓存目录里放一张正常旧图 + 一个 21MB 的图
 * （putAsset 会因 20MB 上限失败），断言启动后 21MB 那张仍在原地、日志明确说“跳过 cleanup”。
 * 旧代码会把它删掉 —— 这就是本测试要抓的变异。
 */
'use strict';

/* 生产数据目录守卫：判据是「测试前后 server/data 未变化」，而不是「目录不存在」——
 * 用户自己启动过服务后该目录本来就在，用「不存在」当判据会误报并诱导删真实数据。 */
const guard = require('./test-lib/prod-data-guard.cjs');
const PROD_BEFORE = guard.snapshot();

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const PORT = 8152;
const BASE = 'http://127.0.0.1:' + PORT;
const STAMP = Date.now().toString(36);
const WORK = path.join(ROOT, '.tmp', 'migcache-startup-' + STAMP);
const CACHE = path.join(ROOT, 'server', '.cache', 'ai');
const DB = path.join(WORK, 'badge.db');
const LOG = path.join(WORK, 'server.log');

let pass = 0;
let fail = 0;
const fails = [];
const ok = (c, m) => { if (c) pass++; else { fail++; fails.push(m); console.error('  ✗ ' + m); } };
const sleep = ms => new Promise(r => setTimeout(r, ms));

fs.mkdirSync(CACHE, { recursive: true });
/* WORK 原本靠 CACHE 的 mkdir 顺带创建；CACHE 改到 server/.cache/ai 后要单独建 */
fs.mkdirSync(WORK, { recursive: true });

/* 两张 30 天前的旧图：cleanup 的 TTL 是 24h，旧代码启动就会删 */
const OLD = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString();
const ID_OK = 'img_mxs00001_aaaaaa';
const ID_BIG = 'img_mxs00002_bbbbbb';
const PNG_OK = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('startup-cache-ok')]);
/* 21MB：超过 putAsset 的 20MB 上限 → 迁移必然记 failed，图片留在旧目录 */
const PNG_BIG = Buffer.alloc(20 * 1024 * 1024 + 1024, 7);

fs.writeFileSync(path.join(CACHE, ID_OK + '.png'), PNG_OK);
fs.writeFileSync(path.join(CACHE, ID_OK + '.json'), JSON.stringify({
  id: ID_OK, file: ID_OK + '.png', mime: 'image/png', bytes: PNG_OK.length,
  created_at: OLD, provider: 'mock', model: 'mock', prompt: '启动迁移正常那张', prompt_used: '…',
}));
fs.writeFileSync(path.join(CACHE, ID_BIG + '.png'), PNG_BIG);
fs.writeFileSync(path.join(CACHE, ID_BIG + '.json'), JSON.stringify({
  id: ID_BIG, file: ID_BIG + '.png', mime: 'image/png', bytes: PNG_BIG.length,
  created_at: OLD, provider: 'mock', model: 'mock', prompt: '迁移会失败但必须保留', prompt_used: '…',
}));

let srv = null;
let logFd = null;
function startServer() {
  logFd = fs.openSync(LOG, 'a');
  /* stdout 走文件 fd（不是管道：沙箱下 piped stdio 会 EPERM），测试才能读到那句告警 */
  srv = spawn(process.execPath, ['--no-warnings', 'server/server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      HOST: '127.0.0.1',
      AI_PROVIDER: 'mock',
      AI_DAILY_LIMIT: '3',
      AI_QUOTA_FILE: path.join(WORK, 'quota.json'),
      AI_PREFS_FILE: path.join(WORK, 'prefs.json'),
      AI_CACHE_DIR: CACHE,
      WB_DB_FILE: DB,
      DOUBAO_API_KEY: '',
    },
    stdio: ['ignore', logFd, logFd],
  });
}
function stopServer() {
  return new Promise(resolve => {
    const proc = srv;
    if (!proc || proc.exitCode != null) return resolve();
    let done = false;
    const finish = () => { if (done) return; done = true; resolve(); };
    proc.once('exit', finish);
    try { proc.kill(); } catch (e) { finish(); }
    const t = setTimeout(() => { try { proc.kill('SIGKILL'); } catch (e) { /* 已退出 */ } finish(); }, 3000);
    if (t && typeof t.unref === 'function') t.unref();
    proc.once('exit', () => clearTimeout(t));
  });
}
process.on('exit', () => { try { if (srv) srv.kill('SIGKILL'); } catch (e) { /* 已退出 */ } });

async function waitUp() {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(BASE + '/api/ai/status');
      if (r.ok) return await r.json();
    } catch (e) { /* 等待 */ }
    await sleep(200);
  }
  throw new Error('后端未就绪（端口 ' + PORT + '）');
}

(async () => {
  startServer();
  const status = await waitUp();
  ok(status && status.db && status.db.ok === true, '数据库正常打开（迁移失败不阻塞启动）');

  /* ---------- 1. 迁移失败的那张图必须还在（旧代码这里会被 cleanup 删掉） ---------- */
  const bigPath = path.join(CACHE, ID_BIG + '.png');
  ok(fs.existsSync(bigPath), '迁移失败的 21MB 原图仍在旧缓存目录');
  ok(fs.existsSync(bigPath) && fs.statSync(bigPath).size === PNG_BIG.length, '原图字节数未变（没被截断/清空）');
  ok(fs.existsSync(CACHE), '迁移未完成 → .cache/ai 保持原名（下次启动重试）');
  ok(!fs.existsSync(CACHE + '.old'), '没有误改成 .cache/ai.old');

  /* ---------- 2. 正常那张确实进了 assets（证明迁移本身照常工作） ---------- */
  await stopServer();
  const { DatabaseSync } = require('node:sqlite');
  const disk = new DatabaseSync(DB);
  let assetRows = [];
  try {
    assetRows = disk.prepare("SELECT id, source, file_name FROM assets").all();
  } finally { disk.close(); }
  const migrated = assetRows.filter(a => a.source === 'migrated-cache');
  ok(migrated.length === 1, '正常那张已搬进 assets（实际 ' + migrated.length + '）');
  if (migrated.length) {
    ok(fs.existsSync(path.join(WORK, 'images', migrated[0].file_name)), '搬进 assets 的原图文件真实存在');
  }

  /* ---------- 3. 日志必须说清启动期缓存处理的结果 ----------
   * 2026-12-13：旧断言要求日志出现「跳过 aiStore.cleanup()」。
   * 但现在的实现（server.js L877）是**全程不再调用 aiStore.cleanup()**，
   * 那句日志根本不存在——这是设计决定，不是缺陷，断言随之失效。
   * 改为守真正有信息量的三件事：迁移失败被点名、失败条数、新增条数。 */
  const log = fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8') : '';
  ok(/旧图片缓存迁移未完成/.test(log), '日志明确写了「旧图片缓存迁移未完成」');
  ok(/失败\s*1/.test(log), '日志带失败条数（失败 1）');
  ok(/新增\s*1\s*张/.test(log), '日志带新增条数（新增 1 张）');
  ok(fs.existsSync(path.join(CACHE, ID_BIG + '.json')), '失败项的 sidecar 也未被删（下次可重试）');

  guard.assertUnchanged(PROD_BEFORE, ok, '测试没有改动 server/data（生产目录）');

  /* 夹具放在 server/.cache/ai（服务端固定读取的旧缓存位置），断言完必须清掉：
   * 否则下次真实启动还会去迁移这个假目录。
   * 注意：本机沙箱下 fs.rmSync(recursive) 会崩（0xC0000409），只能逐文件删。 */
  const rmTree = (dir) => {
    let names = [];
    try { names = fs.readdirSync(dir); } catch (e) { return; }
    for (const n of names) {
      const p = path.join(dir, n);
      try {
        if (fs.statSync(p).isDirectory()) rmTree(p);
        else fs.unlinkSync(p);
      } catch (e) { /* 单个文件删不掉不阻断 */ }
    }
    try { fs.rmdirSync(dir); } catch (e) { /* 非空：留给下次 */ }
  };
  rmTree(path.join(ROOT, 'server', '.cache'));
  rmTree(WORK);

  const MIN = 12;
  if (pass + fail < MIN) { fail++; fails.push('断言数不足 ' + MIN + '（实际 ' + (pass + fail) + '）'); }
  console.log('\n通过 ' + pass + ' 项，失败 ' + fail + ' 项');
  if (fail) { fails.forEach(f => console.error('  - ' + f)); process.exit(1); }
  process.exit(0);
})().catch(async e => {
  console.error('[migrate-cache-startup] 崩溃：', e && (e.stack || e.message));
  await stopServer();
  process.exit(1);
});
