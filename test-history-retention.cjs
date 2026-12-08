/*!
 * test-history-retention.cjs — 历史图片永久保留（撤销 TTL / 200 张 / 256MB 淘汰）+ 空间保护三档
 * 运行：node --no-warnings test-history-retention.cjs
 *
 * 独立后端（端口 8143，独立数据库/额度/画像，全部在 .tmp 下），不碰 server/data。
 * mock provider 在 AI_MOCK_VARY=1 时按提示词做极小像素扰动，保证 250 张内容各不相同
 * （否则内容寻址会去重成 1 张，测不到「不淘汰」）。
 *
 * 时钟推进：服务端支持 WB_CLOCK_OFFSET_MS（测试钩子），重启后 now = 真实时间 + 720h。
 * 磁盘保护：服务端支持 WB_DISK_FREE_BYTES 覆盖 diskStats().free（'null' = 未知）。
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
/* 每次重启换一个端口：Windows 上刚 kill 的子进程偶尔还没释放监听，固定端口会 EADDRINUSE */
let currentPort = 8150;
let BASE = '';
const STAMP = Date.now().toString(36);
const DB_REL = `.tmp/history-ret-db-${STAMP}/badge.db`;
const DB_ABS = path.join(ROOT, DB_REL);
const IMG_DIR = path.join(path.dirname(DB_ABS), 'images');
const QUOTA_REL = `.tmp/history-ret-quota-${STAMP}.json`;
const PREFS_REL = `.tmp/history-ret-prefs-${STAMP}.json`;
const CACHE_REL = `.tmp/history-ret-cache-${STAMP}`;
const QUOTA_ABS = path.join(ROOT, QUOTA_REL);
const PREFS_ABS = path.join(ROOT, PREFS_REL);

fs.mkdirSync(path.join(ROOT, '.tmp'), { recursive: true });
for (const f of [QUOTA_ABS, PREFS_ABS, PREFS_ABS + '.bak']) {
  try { fs.unlinkSync(f); } catch (e) { /* ENOENT */ }
}

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗ ' + m); } };
const eq = (a, b, m) => ok(a === b, `${m}（期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}）`);
const sleep = ms => new Promise(r => setTimeout(r, ms));

let srv = null;
process.on('exit', () => { try { if (srv) srv.kill(); } catch (e) { /* 忽略 */ } });

function startServer(extraEnv) {
  currentPort += 1;
  BASE = `http://127.0.0.1:${currentPort}`;
  return new Promise((resolve, reject) => {
    srv = spawn(process.execPath, ['server/server.js'], {
      cwd: ROOT,
      env: {
        ...process.env,
        PORT: String(currentPort),
        HOST: '127.0.0.1',
        AI_PROVIDER: 'mock',
        AI_DAILY_LIMIT: '400',
        AI_QUOTA_FILE: QUOTA_REL,
        AI_CACHE_DIR: CACHE_REL,
        AI_PREFS_FILE: PREFS_REL,
        WB_DB_FILE: DB_REL,
        AI_MOCK_VARY: '1',
        DOUBAO_API_KEY: '',
        ...(extraEnv || {}),
      },
      // 沙箱下 piped stdio 会 EPERM；测试不依赖子进程日志
      stdio: 'ignore',
    });
    srv.__expected = false;
    srv.on('exit', (code, signal) => {
      if (!srv.__expected) console.error('  [srv] 端口 ' + currentPort + ' 意外退出 code=' + code + ' signal=' + signal);
    });
    resolve(srv);
  });
}
function stopServer() {
  return new Promise(resolve => {
    const proc = srv;
    if (!proc || proc.exitCode != null) return resolve();
    proc.__expected = true;
    let done = false;
    const finish = () => { if (done) return; done = true; resolve(); };
    proc.once('exit', finish);
    let timer = null;
    const force = () => {
      /* 只对**这一个**进程补刀：srv 会被下一次 startServer 覆盖，不能引用全局变量 */
      try { proc.kill('SIGKILL'); } catch (e) { /* 忽略 */ }
      finish();
    };
    try { proc.kill(); } catch (e) { finish(); }
    timer = setTimeout(force, 2000);
    if (timer && typeof timer.unref === 'function') timer.unref();
    proc.once('exit', () => clearTimeout(timer));
  });
}
async function waitUp() {
  for (let i = 0; i < 80; i++) {
    if (srv && srv.exitCode != null) throw new Error('后端进程提前退出（端口 ' + currentPort + '，code=' + srv.exitCode + '）');
    try {
      const r = await fetch(BASE + '/api/ai/status');
      if (r.ok) return await r.json();
    } catch (e) { /* 等待 */ }
    await sleep(200);
  }
  throw new Error('后端未就绪（端口 ' + currentPort + '）');
}
async function getJson(p) {
  const r = await fetch(BASE + p);
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
async function postJson(p, body) {
  const r = await fetch(BASE + p, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
const gen = prompt => postJson('/api/ai/text2image', {
  model: 'mock', prompt, size: '1024x1024', detail: 'standard', batch: 1, variantIndex: 0,
});
const imgCount = () => (fs.existsSync(IMG_DIR) ? fs.readdirSync(IMG_DIR).filter(n => !/\.tmp$/.test(n)).length : 0);

(async () => {
  /* ============ 1. 250 张（远超旧 200 张上限） ============ */
  await startServer();
  const status = await waitUp();
  eq(status.code, 0, '第 1 次启动 status code=0');

  const N = 250;
  let okCount = 0;
  let firstImageId = '';
  let firstAssetId = '';
  let firstStillThereAfter201 = false;
  for (let i = 0; i < N; i++) {
    const r = await gen('历史留存测试图案 ' + i + ' 号，唯一内容');
    if (r.body && r.body.code === 0) {
      okCount++;
      if (i === 0) {
        firstImageId = (r.body.data[0] || {}).id || '';
        firstAssetId = (r.body.data[0] || {}).asset_id || '';
      }
    } else {
      console.error('  ✗ 第 ' + i + ' 张生成失败：' + JSON.stringify(r.body && r.body.msg));
    }
    if (i === 200) {
      /* 第 201 张写入后：第 1 张不得被淘汰（旧 maxFiles=200 会删掉最旧一张） */
      firstStillThereAfter201 = fs.existsSync(path.join(IMG_DIR, firstAssetId + '.png'));
      eq(imgCount(), 201, '第 201 张后 images 目录 201 个文件');
      eq(firstStillThereAfter201, true, '第 201 张写入时第 1 张图片仍在（旧 LRU 会删）');
    }
  }
  eq(okCount, N, '250 张全部生成成功');
  eq(imgCount(), N, 'images 目录 250 个原图文件（不再 200 张淘汰）');

  const sum1 = await getJson('/api/history/summary');
  eq(sum1.body.data.images.total, N, 'summary.images.total=250');
  eq(Number(sum1.body.data.disk.count), N, 'summary.disk.count=250');
  ok(Number(sum1.body.data.disk.imageBytes) > 0, 'summary.disk.imageBytes>0');

  const all = await getJson('/api/history/generations?limit=500');
  eq(all.body.data.total, N, 'history total=250');
  eq(all.body.data.items.length, N, 'history limit=500 一次返回 250 条');

  /* 旧上限 50：limit=60 必须真返回 60（证明 /api/ai/results 上限已放宽到 500） */
  const results60 = await getJson('/api/ai/results?limit=60');
  eq(results60.body.code, 0, '/api/ai/results code=0');
  eq(results60.body.data.length, 60, '/api/ai/results?limit=60 返回 60 条（不再夹到 50）');
  const results500 = await getJson('/api/ai/results?limit=500');
  eq(results500.body.data.length, N, '/api/ai/results?limit=500 返回 250 条');

  /* ============ 2. 时钟推进 720h 后重启：一张不少 ============ */
  await stopServer();
  await startServer({ WB_CLOCK_OFFSET_MS: String(720 * 3600 * 1000) });
  await waitUp();
  const resultsAfter = await getJson('/api/ai/results?limit=500');
  eq(resultsAfter.body.data.length, N, '时钟 +720h 后 /api/ai/results 仍 250 条');
  const histAfter = await getJson('/api/history/generations?limit=500');
  eq(histAfter.body.data.total, N, '时钟 +720h 后 history total 仍 250');
  const sumAfter = await getJson('/api/history/summary');
  eq(sumAfter.body.data.images.total, N, '时钟 +720h 后 summary.images.total 仍 250');
  eq(imgCount(), N, '时钟 +720h 后 images 目录仍 250 个文件');
  const firstImg = await fetch(BASE + '/api/assets/' + firstAssetId);
  eq(firstImg.status, 200, '时钟 +720h 后第 1 张原图仍 200');
  ok(Buffer.from(await firstImg.arrayBuffer()).length > 0, '第 1 张原图内容非空');
  const firstLegacy = await fetch(BASE + '/api/ai/image/' + firstImageId);
  eq(firstLegacy.status, 200, '时钟 +720h 后旧 /api/ai/image/<id> 仍 200');
  eq(firstStillThereAfter201, true, '第 1 张从未被淘汰');

  /* ============ 3. 空间保护：剩余 < 1GB → 内存兜底 15 分钟（不落盘、不淘汰已有图） ============ */
  await stopServer();
  await startServer({ WB_DISK_FREE_BYTES: String(512 * 1024 * 1024) });
  await waitUp();
  const low = await gen('磁盘不足测试图案');
  eq(low.status, 200, '磁盘不足时仍返回 HTTP 200（图片走内存兜底）');
  eq(low.body.code, 0, '磁盘不足 code=0');
  const lowItem = (low.body.data && low.body.data[0]) || {};
  eq(lowItem.asset_id, '', '磁盘不足时 generation.asset_id 为空');
  ok(String(lowItem.img_url || '').startsWith('/api/ai/image/'), '磁盘不足时 img_url 落回 /api/ai/image/');
  ok(Array.isArray(low.body.warnings) && low.body.warnings.join('').includes('仅保留 15 分钟'),
    '磁盘不足响应带「仅保留 15 分钟」提示');
  const lowImg = await fetch(BASE + lowItem.img_url);
  eq(lowImg.status, 200, '内存兜底的图片 15 分钟内可取');
  eq(imgCount(), N, '磁盘不足时不写盘、已有 250 张不动');
  const sumLow = await getJson('/api/history/summary');
  eq(sumLow.body.data.images.total, N + 1, '磁盘不足这一张仍入 generations 历史');

  /* ============ 4. diskStats().free === null（未知）绝不当成「磁盘已满」 ============ */
  await stopServer();
  await startServer({ WB_DISK_FREE_BYTES: 'null' });
  await waitUp();
  const unknown = await gen('磁盘未知测试图案');
  eq(unknown.body.code, 0, 'free=未知 时正常生成');
  const unknownItem = (unknown.body.data && unknown.body.data[0]) || {};
  ok(/^ast_/.test(unknownItem.asset_id || ''), 'free=未知 时正常落盘（不是内存兜底）');
  eq(imgCount(), N + 1, 'free=未知 时 images 目录 +1 张');

  /* ============ 5. 空间保护：1–2GB → 正常落盘 + 黄色告警 ============ */
  await stopServer();
  await startServer({ WB_DISK_FREE_BYTES: String(1536 * 1024 * 1024) });
  await waitUp();
  const warn = await gen('磁盘预警测试图案');
  eq(warn.body.code, 0, '1–2GB 时正常生成');
  const warnItem = (warn.body.data && warn.body.data[0]) || {};
  ok(/^ast_/.test(warnItem.asset_id || ''), '1–2GB 时正常落盘');
  ok(Array.isArray(warn.body.warnings) && warn.body.warnings.length > 0, '1–2GB 时响应带磁盘预警');
  eq(imgCount(), N + 2, '1–2GB 时 images 目录 +1 张');

  /* ============ 6. no eviction ever ============ */
  const finalSum = await getJson('/api/history/summary');
  eq(finalSum.body.data.images.total, N + 3, '最终 generations 总数 = 253（一张没删）');
  eq(imgCount(), N + 2, '最终 images 文件 = 252（磁盘不足那张仅内存）');
  const firstAgain = await fetch(BASE + '/api/assets/' + firstAssetId);
  eq(firstAgain.status, 200, '最早一张在 250+ 生成后仍可读取');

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

let finished = false;
process.on('exit', () => {
  if (!finished) {
    console.error('FAIL: 测试未跑到结尾（断言 ' + (pass + fail) + ' 条）');
    process.exitCode = 1;
  }
});
