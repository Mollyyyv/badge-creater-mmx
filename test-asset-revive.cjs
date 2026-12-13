/*!
 * test-asset-revive.cjs — I3 端到端：原图文件被删后重生成同一张，不许丢图
 * 运行：node --no-warnings test-asset-revive.cjs
 *
 * 复现用户报的真实链路（全部在 .tmp 下，独立端口 8167，不碰 server/data）：
 *   1. mock provider 生成一张图 → 200，asset 落盘
 *   2. 手工删掉 data/images/<assetId>.png（模拟被清理 / 迁移中断）
 *   3. GET /api/assets/<assetId> → 410，服务端把 assets.file_state 惰性标成 missing
 *   4. 同样的提示词再生成一次（mock 出图逐字节确定 → 同一 sha256）
 *
 * 修复前：putAsset 去重跳过 file_state='missing' 的行 → INSERT 撞 uq_assets_sha →
 * catch 里删掉刚写的文件、返回那个死行 → 第二次响应 200 但 id 相同、images/ 为空，
 * 再 GET 还是 410 —— 新图被静默丢掉。
 * 修复后：用同一行同一 id 把文件写回、file_state 翻回 ok，第二次 GET 200 且字节完好。
 *
 * 变异守护（改这些会立刻红）：
 *   - putAsset 去重条件加回 `r.file_state !== 'missing'`
 *   - 唯一冲突 catch 里保留 `removeQuietly` 后直接 `return toAsset(again)`（不复活）
 *   - 复活时不翻 file_state（或漏写文件）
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
const PORT = 8167;
const BASE = `http://127.0.0.1:${PORT}`;
const STAMP = Date.now().toString(36);
const DB_REL = `.tmp/asset-revive-db-${STAMP}/badge.db`;
const DB_ABS = path.join(ROOT, DB_REL);
const IMG_DIR = path.join(path.dirname(DB_ABS), 'images');
const QUOTA_REL = `.tmp/asset-revive-quota-${STAMP}.json`;
const PREFS_REL = `.tmp/asset-revive-prefs-${STAMP}.json`;
const QUOTA_ABS = path.join(ROOT, QUOTA_REL);
const PREFS_ABS = path.join(ROOT, PREFS_REL);
const LOG_REL = `.tmp/asset-revive-log-${STAMP}.txt`;
const LOG_ABS = path.join(ROOT, LOG_REL);

fs.mkdirSync(path.join(ROOT, '.tmp'), { recursive: true });
for (const f of [QUOTA_ABS, PREFS_ABS, PREFS_ABS + '.bak', LOG_ABS]) {
  try { fs.unlinkSync(f); } catch (e) { /* ENOENT */ }
}

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗ ' + m); } };
const eq = (a, b, m) => ok(a === b, `${m}（期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}）`);
const sleep = ms => new Promise(r => setTimeout(r, ms));

let finished = false;
let srv = null;

function startServer() {
  /* stdio 一律不管道（沙箱下 piped stdio EPERM）：日志直接写进 .tmp 下的文件 */
  const fd = fs.openSync(LOG_ABS, 'a');
  srv = spawn(process.execPath, ['server/server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      HOST: '127.0.0.1',
      AI_PROVIDER: 'mock',
      AI_DAILY_LIMIT: '50',
      AI_QUOTA_FILE: QUOTA_REL,
      AI_CACHE_DIR: `.tmp/asset-revive-cache-${STAMP}`,
      AI_PREFS_FILE: PREFS_REL,
      WB_DB_FILE: DB_REL,
      DOUBAO_API_KEY: '',
    },
    stdio: ['ignore', fd, fd],
  });
  fs.closeSync(fd);
  return srv;
}
function stopServer() {
  return new Promise(resolve => {
    const proc = srv;
    if (!proc || proc.exitCode != null) return resolve();
    let done = false;
    const finish = () => { if (done) return; done = true; resolve(); };
    const timer = setTimeout(() => { try { proc.kill('SIGKILL'); } catch (e) { /* 已退出 */ } finish(); }, 2000);
    if (timer && typeof timer.unref === 'function') timer.unref();
    proc.once('exit', () => { clearTimeout(timer); finish(); });
    try { proc.kill(); } catch (e) { finish(); }
  });
}
process.on('exit', () => { try { if (srv) srv.kill(); } catch (e) { /* 已退出 */ } });
process.on('uncaughtException', e => { console.error('FAIL: ' + (e && e.stack)); process.exit(1); });

async function waitUp() {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(BASE + '/api/ai/status');
      if (r.ok) return await r.json();
    } catch (e) { /* 等待端口就绪 */ }
    await sleep(200);
  }
  throw new Error('后端未就绪（端口 ' + PORT + '）');
}

async function postJson(p, body) {
  const r = await fetch(BASE + p, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

function readFileState(assetId) {
  const db = new DatabaseSync(DB_ABS);
  try {
    return {
      rows: db.prepare("SELECT id, file_state, file_name FROM assets WHERE sha256 = (SELECT sha256 FROM assets WHERE id = ?) AND source <> 'text-image'").all(assetId),
      row: db.prepare('SELECT * FROM assets WHERE id = ?').get(assetId),
    };
  } finally { db.close(); }
}

(async () => {
  startServer();
  await waitUp();

  const PROMPT = '盾牌纹样，中央五角星，黑白线稿，居中（I3 复活守护）';
  const req = { model: 'mock', prompt: PROMPT, size: '1024x1024', detail: 'standard', batch: 1, variantIndex: 0 };

  /* 1. 首次生成 */
  const g1 = await postJson('/api/ai/text2image', req);
  eq(g1.status, 200, '第一次生成 HTTP 200');
  eq(g1.body.code, 0, '第一次生成 code=0');
  const item1 = (g1.body.data && g1.body.data[0]) || {};
  const assetId = String(item1.asset_id || '');
  ok(/^ast_/.test(assetId), '第一次生成返回 ast_ 素材 id');
  eq(item1.img_url, '/api/assets/' + assetId, 'img_url 指向该素材');
  const f1 = readFileState(assetId);
  eq(f1.row && f1.row.file_state, 'ok', '第一次生成后 file_state=ok');
  eq(f1.rows.length, 1, '第一次生成后该 sha 只有 1 行 assets');
  const firstBytes = Buffer.from(await (await fetch(BASE + item1.img_url)).arrayBuffer());
  eq(firstBytes.length, item1.bytes, '第一次生成的原图可读、字节数一致');

  /* 2. 删文件 + 读一次（真实用户路径：服务端惰性把行标成 missing） */
  const abs = path.join(IMG_DIR, String(f1.row.file_name));
  fs.unlinkSync(abs);
  ok(!fs.existsSync(abs), '夹具：原图文件已被删除');
  const getDead = await fetch(BASE + '/api/assets/' + assetId);
  eq(getDead.status, 410, '删文件后 GET /api/assets/:id → 410');
  eq(readFileState(assetId).row.file_state, 'missing', '夹具：服务端已把 file_state 标成 missing');

  /* 3. 同样的提示词再生成一次（mock 出图是确定性的 → 同一 sha256） */
  const g2 = await postJson('/api/ai/text2image', req);
  eq(g2.status, 200, '第二次生成（同一提示词）HTTP 200');
  eq(g2.body.code, 0, '第二次生成 code=0');
  const item2 = (g2.body.data && g2.body.data[0]) || {};
  eq(item2.asset_id, assetId, '第二次生成复用同一个素材 id（内容寻址，不新建行）');
  const f2 = readFileState(assetId);
  eq(f2.rows.length, 1, '第二次生成后该 sha 仍只有 1 行 assets（不重复入库）');
  eq(f2.row.file_state, 'ok', '第二次生成后 file_state 翻回 ok');
  ok(fs.existsSync(abs), '第二次生成把原图按同一 file_name 写回磁盘（不再丢图）');

  /* 4. 关键：第二次的 img_url 现在必须真能取到同样的字节 */
  const getBack = await fetch(BASE + item2.img_url);
  eq(getBack.status, 200, '第二次生成的 img_url GET 200（修复前是 410）');
  const backBytes = Buffer.from(await getBack.arrayBuffer());
  eq(backBytes.length, firstBytes.length, '复活后的图字节数与原图一致');
  ok(backBytes.equals(firstBytes), '复活后的图与原图逐字节相同');
  eq(fs.readdirSync(IMG_DIR).length, 1, 'images/ 目录里只有这一张（没有丢文件也没有多出孤儿）');

  /* 5. 无关回归：文件还在时再生成一次，仍同一 id、不重写文件 */
  const statBefore = fs.statSync(abs);
  const past = new Date(Date.now() - 3600 * 1000);
  fs.utimesSync(abs, past, past);
  const mark = fs.statSync(abs);
  const g3 = await postJson('/api/ai/text2image', req);
  eq(g3.status, 200, '第三次生成 HTTP 200');
  eq(((g3.body.data || [])[0] || {}).asset_id, assetId, '第三次生成仍复用同一素材 id');
  eq(fs.statSync(abs).mtimeMs, mark.mtimeMs, '文件在时去重不重写原图（mtime 不变）');
  ok(statBefore.size === fs.statSync(abs).size, '原图大小未变');

  await stopServer();
  guard.assertUnchanged(PROD_BEFORE, ok, '测试没有改动 server/data（生产目录）');
  for (const f of [QUOTA_ABS, PREFS_ABS, PREFS_ABS + '.bak']) {
    try { fs.unlinkSync(f); } catch (e) { /* ENOENT */ }
  }

  eq(pass + fail >= 15, true, '断言数量达到下限（' + (pass + fail) + ' ≥ 15）');
  console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
  finished = true;
  process.exit(fail ? 1 : 0);
})().catch(async e => {
  console.error('FAIL: ' + (e && e.stack));
  try { await stopServer(); } catch (e2) { /* 忽略 */ }
  try { fs.unlinkSync(QUOTA_ABS); } catch (e2) { /* ENOENT */ }
  try { fs.unlinkSync(PREFS_ABS); } catch (e2) { /* ENOENT */ }
  finished = true;
  process.exit(1);
});

process.on('exit', () => {
  if (!finished) {
    console.error('FAIL: 测试未跑到结尾（断言 ' + (pass + fail) + ' 条）');
    process.exitCode = 1;
  }
});
