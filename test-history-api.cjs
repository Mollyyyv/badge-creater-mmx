/*!
 * test-history-api.cjs — 文生图历史全量入库 / 提示词溯源 / 检索 / 隐藏（P2）
 * 运行：node --no-warnings test-history-api.cjs
 *
 * 独立后端（端口 8142，独立额度 / 画像 / 缓存 / 数据库，全部在 .tmp 下），不碰 server/data。
 * 上游失败通过 mock provider 的 __mock_upstream_fail__ 哨兵注入（见 server/ai/providers.js）。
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
const PORT = 8142;
const BASE = `http://127.0.0.1:${PORT}`;
const STAMP = Date.now().toString(36);
const DB_REL = `.tmp/history-api-db-${STAMP}/badge.db`;
const DB_ABS = path.join(ROOT, DB_REL);
const QUOTA_REL = `.tmp/history-api-quota-${STAMP}.json`;
const PREFS_REL = `.tmp/history-api-prefs-${STAMP}.json`;
const CACHE_REL = `.tmp/history-api-cache-${STAMP}`;
const CACHE_ABS = path.join(ROOT, CACHE_REL);
const QUOTA_ABS = path.join(ROOT, QUOTA_REL);
const PREFS_ABS = path.join(ROOT, PREFS_REL);

fs.mkdirSync(path.join(ROOT, '.tmp'), { recursive: true });
for (const f of [QUOTA_ABS, PREFS_ABS, PREFS_ABS + '.bak']) {
  try { fs.unlinkSync(f); } catch (e) { /* ENOENT */ }
}

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗ ' + m); } };
const eq = (a, b, m) => ok(a === b, `${m}（期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}）`);
const deepEq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b),
  `${m}（期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}）`);
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- 起服务 ---------- */
let srv = null;
function startServer(extraEnv) {
  srv = spawn(process.execPath, ['server/server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      HOST: '127.0.0.1',
      AI_PROVIDER: 'mock',
      AI_DAILY_LIMIT: '3',
      AI_QUOTA_FILE: QUOTA_REL,
      AI_CACHE_DIR: CACHE_REL,
      AI_PREFS_FILE: PREFS_REL,
      WB_DB_FILE: DB_REL,
      DOUBAO_API_KEY: '',
      ...(extraEnv || {}),
    },
    // 沙箱下 piped stdio 会 EPERM；测试不依赖子进程日志
    stdio: 'ignore',
  });
  return srv;
}
function stopServer() {
  return new Promise(resolve => {
    const proc = srv;
    if (!proc || proc.exitCode != null) return resolve();
    let done = false;
    const finish = () => { if (done) return; done = true; resolve(); };
    proc.once('exit', finish);
    let timer = null;
    const force = () => { try { proc.kill('SIGKILL'); } catch (e) { /* 忽略 */ } finish(); };
    try { proc.kill(); } catch (e) { finish(); }
    timer = setTimeout(force, 2000);
    if (timer && typeof timer.unref === 'function') timer.unref();
    proc.once('exit', () => clearTimeout(timer));
  });
}
process.on('exit', () => { try { if (srv) srv.kill(); } catch (e) { /* 忽略 */ } });

async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(BASE + '/api/ai/status');
      if (r.ok) return await r.json();
    } catch (e) { /* 等待 */ }
    await sleep(200);
  }
  throw new Error('后端未就绪（端口 ' + PORT + '）');
}

async function getJson(p) {
  const r = await fetch(BASE + p);
  return { status: r.status, headers: r.headers, body: await r.json().catch(() => ({})) };
}
async function postJson(p, body) {
  const r = await fetch(BASE + p, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
async function patchJson(p, body) {
  const r = await fetch(BASE + p, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
const post = body => postJson('/api/ai/text2image', body);

/* ---------- 直接读库（只读断言用） ---------- */
function withDb(fn) {
  const db = new DatabaseSync(DB_ABS);
  try { return fn(db); } finally { db.close(); }
}
const q1 = (db, sql, ...a) => db.prepare(sql).get(...a);
const qAll = (db, sql, ...a) => db.prepare(sql).all(...a);

const IMG_RE = /^img_[a-z0-9]+_[a-z0-9]{6}$/;
const AST_RE = /^ast_[a-z0-9]+_[a-z0-9]{6}$/;
const GEN_RE = /^gen_[a-z0-9]+_[a-z0-9]{6}$/;

(async () => {
  startServer();
  const status = await waitUp();

  /* ============ 0. 基线 ============ */
  eq(status.code, 0, 'status code=0');
  eq(status.version, 4, 'status version=4');
  ok(status.db && status.db.ok === true, 'status.db.ok=true');

  /* ============ 1. 项目 + 三次成功生成（1 张 + 同批 2 张） ============ */
  const proj = await postJson('/api/projects', { title: '历史测试项目' });
  eq(proj.status, 200, 'POST /api/projects HTTP 200');
  ok(proj.body && proj.body.code === 0 && proj.body.data && /^prj_/.test(proj.body.data.id), '创建项目返回 prj_ id');
  const projectId = proj.body.data.id;

  const P1 = '盾牌纹样，中央五角星，黑白线稿，居中';
  const G1 = 'grp_hist_abc123';
  const g1 = await post({
    model: 'mock', prompt: P1, size: '1024x1024', detail: 'standard',
    batch: 1, variantIndex: 0, groupId: G1, projectId, workspaceId: 'ws-test-0001',
  });
  eq(g1.status, 200, '第 1 张生成 HTTP 200');
  eq(g1.body.code, 0, '第 1 张生成 code=0');
  eq(g1.body.data.length, 1, '第 1 张 data 长度 1');
  const item1 = g1.body.data[0] || {};
  ok(GEN_RE.test(item1.generation_id || ''), 'data[0].generation_id 形如 gen_');
  ok(AST_RE.test(item1.asset_id || ''), 'data[0].asset_id 形如 ast_');
  ok(IMG_RE.test(item1.id || ''), 'data[0].id 保持兼容 img_ 形状');
  eq(item1.img_url, '/api/assets/' + item1.asset_id, 'img_url = /api/assets/<assetId>');
  eq(item1.group_id, G1, 'data[0].group_id 回显');
  eq(item1.bytes > 1000, true, 'data[0].bytes > 1000');
  eq(item1.mime, 'image/png', 'data[0].mime=image/png');
  ok(typeof item1.prompt_used === 'string' && item1.prompt_used.includes('【主体】'), 'data[0].prompt_used 已回传');

  const P2 = '书本与火炬';
  const G2 = 'grp_hist_def456';
  const g2a = await post({
    model: 'mock', prompt: P2, size: '1024x1024', detail: 'standard',
    batch: 2, variantIndex: 0, groupId: G2, workspaceId: 'ws-test-0002',
  });
  eq(g2a.body.code, 0, '批量第 1 张 code=0');

  /* ============ 2. 失败调用入账：上游失败 + 额度耗尽 ============ */
  /* 放在批量第 2 张之前：额度上限 3，此时已用 2，仍有机会真正调用上游 */
  const upErr = await post({
    model: 'mock', prompt: '__mock_upstream_fail__ 五角星', size: '1024x1024', detail: 'standard',
  });
  eq(upErr.status, 502, '上游失败 HTTP 502');
  eq(upErr.body.code, 10003, '上游失败 code=10003');
  ok(typeof upErr.body.raw === 'string' && upErr.body.raw.length > 0, '上游失败响应带 raw 原文');

  const g2b = await post({
    model: 'mock', prompt: P2, size: '1024x1024', detail: 'standard',
    batch: 2, variantIndex: 1, groupId: G2, workspaceId: 'ws-test-0002',
  });
  eq(g2b.body.code, 0, '批量第 2 张 code=0');
  ok(g2a.body.variant && g2b.body.variant && g2a.body.variant.id !== g2b.body.variant.id, '同批两张变体不同');

  const item2a = g2a.body.data[0] || {};
  const item2b = g2b.body.data[0] || {};

  const quotaErr = await post({ model: 'mock', prompt: '额度耗尽测试', size: '1024x1024', detail: 'standard' });
  eq(quotaErr.status, 429, '额度耗尽 HTTP 429');
  eq(quotaErr.body.code, 10001, '额度耗尽 code=10001');
  eq(g1.body.quota.today_used, 1, '额度：第 1 张后 used=1');
  eq(g2b.body.quota.today_used, 3, '额度：同批两张后 used=3');

  /* ============ 3. 数据库写入：generations / invocations / asset / group ============ */
  const dbState = withDb(db => {
    const gens = qAll(db, 'SELECT * FROM generations ORDER BY rowid ASC');
    const invs = qAll(db, 'SELECT * FROM invocations ORDER BY rowid ASC');
    const invAssets = qAll(db, 'SELECT * FROM invocation_assets');
    const groups = qAll(db, 'SELECT * FROM image_groups');
    const assets = qAll(db, 'SELECT * FROM assets');
    const projRow = q1(db, 'SELECT * FROM projects WHERE id = ?', projectId);
    return { gens, invs, invAssets, groups, assets, projRow };
  });
  eq(dbState.gens.length, 3, 'generations 表 3 行');
  eq(dbState.invs.length, 5, 'invocations 表 5 行（3 成功 + 2 失败）');
  eq(dbState.invAssets.length, 3, 'invocation_assets 表 3 行');
  eq(dbState.assets.length, 3, 'assets 表 3 行');
  const g1row = dbState.gens[0];
  eq(g1row.user_prompt, P1, 'user_prompt 逐字相等');
  ok(String(g1row.prompt_used).includes('【主体】') && String(g1row.prompt_used).includes('【风格】') &&
    String(g1row.prompt_used).includes('【构图】') && String(g1row.prompt_used).includes('【线条】') &&
    String(g1row.prompt_used).includes('【用色】') && String(g1row.prompt_used).includes('【细节】') &&
    String(g1row.prompt_used).includes('【禁止】'), 'prompt_used 含七段标记');
  eq(g1row.provider, 'mock', 'generation.provider=mock');
  eq(g1row.model, 'mock', 'generation.model=mock');
  eq(g1row.size, '1024x1024', 'generation.size');
  eq(g1row.project_id, projectId, 'generation.project_id 已写入');
  eq(g1row.workspace_id, 'ws-test-0001', 'generation.workspace_id 已写入');
  eq(g1row.asset_id, item1.asset_id, 'generation.asset_id 与响应一致');
  eq(g1row.variant_label, g1.body.variant.label, 'variant_label 与响应一致');
  deepEq(JSON.parse(g1row.axes_json), g1.body.variant.axes, 'axes_json 与变体一致');
  const meta1 = JSON.parse(g1row.prompt_meta_json);
  eq(meta1.promptVersion, 'v2', 'prompt_meta.promptVersion=v2');
  eq(meta1.detail, 'standard', 'prompt_meta.detail=standard');
  eq(meta1.batch, 1, 'prompt_meta.batch=1');
  eq(meta1.variantIndex, 0, 'prompt_meta.variantIndex=0');
  eq(meta1.truncated, false, 'prompt_meta.truncated=false');
  eq(meta1.variantPatch, g1.body.variant.promptPatch || '', 'prompt_meta.variantPatch = 变体补丁');
  ok(Array.isArray(meta1.duplicateTerms) && meta1.duplicateTerms.length > 0, 'prompt_meta.duplicateTerms 非空');
  ok(meta1.prefsSnapshot && typeof meta1.prefsSnapshot === 'object', 'prompt_meta.prefsSnapshot 是对象');
  deepEq(meta1.prefsApplied, g1.body.prefs_applied, 'prompt_meta.prefsApplied 与响应一致');

  /* prompt_meta.prefsSnapshot 与 /api/ai/prefs 一致（深拷贝） */
  const prefsResp = await getJson('/api/ai/prefs');
  eq(prefsResp.body.code, 0, 'GET /api/ai/prefs code=0');
  deepEq(meta1.prefsSnapshot, prefsResp.body.data, 'prefsSnapshot 与 /api/ai/prefs 深相等');

  /* 命中重复词：前端词典与服务端口径一致 */
  const repeat = (() => {
    require('./js/ai-repeat.js');
    return globalThis.Badge && globalThis.Badge.aiRepeat;
  })();
  ok(!!(repeat && typeof repeat.detect === 'function'), 'js/ai-repeat.js 可加载');
  const detected = repeat.detect(P1, status.prompts.duplicate_groups).words;
  deepEq(meta1.duplicateTerms, detected, 'duplicateTerms 与前端检测集合/顺序一致');
  ok(meta1.duplicateTerms.includes('黑白') && meta1.duplicateTerms.includes('线稿') && meta1.duplicateTerms.includes('居中'),
    'duplicateTerms 命中 黑白/线稿/居中');

  /* 第二张（variantIndex=1）的补丁与 batch/variantIndex */
  const g2brow = dbState.gens[2];
  const meta2b = JSON.parse(g2brow.prompt_meta_json);
  eq(meta2b.batch, 2, '第 2 张 prompt_meta.batch=2');
  eq(meta2b.variantIndex, 1, '第 2 张 prompt_meta.variantIndex=1');
  ok(typeof meta2b.variantPatch === 'string' && meta2b.variantPatch.length > 0, '第 2 张 variantPatch 非空');
  eq(g2brow.group_id, G2, '两张共享 group_id');
  const groupRow = dbState.groups.find(r => r.id === G2);
  ok(!!groupRow, 'image_groups 有该批次行');
  eq(Number(groupRow && groupRow.count), 2, 'image_groups.count=2');
  eq(dbState.projRow && dbState.projRow.current_group_id, G1, '项目 current_group_id 回填');

  /* invocations 成功/失败 */
  const succeeded = dbState.invs.filter(r => r.status === 'succeeded');
  const failed = dbState.invs.filter(r => r.status === 'failed');
  eq(succeeded.length, 3, 'invocations succeeded=3');
  eq(failed.length, 2, 'invocations failed=2');
  ok(succeeded.every(r => Number(r.http_status) === 200 && r.finished_at), '成功调用 http_status=200 且有 finished_at');
  const upInv = failed.find(r => r.upstream_raw && String(r.upstream_raw).length);
  ok(!!upInv, '上游失败行有 upstream_raw');
  ok(!!upInv && String(upInv.upstream_raw).includes('overdue'), 'upstream_raw 保留上游原文');
  eq(upInv && String(upInv.error_code), '10003', '上游失败 error_code=10003');
  eq(Number(upInv && upInv.http_status), 502, '上游失败 http_status=502');
  const quotaInv = failed.find(r => String(r.error_code) === '10001');
  ok(!!quotaInv, '额度耗尽也入账（error_code=10001）');
  eq(Number(quotaInv && quotaInv.http_status), 429, '额度耗尽 http_status=429');
  ok(!!quotaInv && String(quotaInv.error_msg).length > 0, '额度耗尽 error_msg 非空');

  /* 文件落盘：permanent images 目录；旧 TTL 缓存目录不再被写 */
  const imgDir = path.join(path.dirname(DB_ABS), 'images');
  eq(fs.readdirSync(imgDir).length, 3, 'data/images 落盘 3 个文件');
  ok(fs.existsSync(path.join(imgDir, item1.asset_id + '.png')), '原图按 asset_id 命名落盘');
  const cacheNames = fs.existsSync(CACHE_ABS) ? fs.readdirSync(CACHE_ABS) : [];
  eq(cacheNames.length, 0, 'text2image 不再写旧 .cache/ai 目录');

  /* ============ 4. /api/ai/results 兼容投影 ============ */
  const results = await getJson('/api/ai/results?limit=10');
  eq(results.body.code, 0, 'results code=0');
  eq(results.body.data.length, 3, 'results 返回 3 条');
  const rIds = results.body.data.map(r => r.id).sort();
  deepEq(rIds, [item1.id, item2a.id, item2b.id].sort(), 'results 的 id 与三次响应的兼容 id 一致');
  const first = results.body.data.find(r => r.id === item1.id);
  ok(!!first, 'results 含第 1 张');
  eq(first.prompt, P1, 'results.prompt = 用户原文');
  eq(first.prompt_used, g1.body.prompt_used, 'results.prompt_used = 完整提示词');
  eq(first.provider, 'mock', 'results.provider');
  eq(first.group_id, G1, 'results.group_id');
  eq(first.preferred, false, 'results.preferred 为布尔');
  eq(first.generation_id, item1.generation_id, 'results 带 generation_id');
  eq(first.asset_id, item1.asset_id, 'results 带 asset_id');
  eq(first.img_url, '/api/assets/' + item1.asset_id, 'results.img_url 指向 assets 路由');
  ok(Array.isArray(first.axes), 'results 带 axes 数组');

  /* 图片读取 + 下载文件名含兼容 id */
  const imgResp = await fetch(BASE + item1.img_url);
  eq(imgResp.status, 200, 'GET img_url HTTP 200');
  eq(imgResp.headers.get('content-type'), 'image/png', 'img_url Content-Type=image/png');
  const imgBuf = Buffer.from(await imgResp.arrayBuffer());
  eq(imgBuf.length, item1.bytes, 'img_url 字节数 = data[0].bytes');
  const dlResp = await fetch(BASE + item1.img_url + '?download=1');
  eq(dlResp.status, 200, '?download=1 HTTP 200');
  ok(String(dlResp.headers.get('content-disposition') || '').includes(item1.id), '下载文件名含兼容 id');

  /* 旧 /api/ai/image/:id 兼容：兼容 id 与 asset id 两种都能取 */
  const legacy1 = await fetch(BASE + '/api/ai/image/' + item1.id);
  eq(legacy1.status, 200, '/api/ai/image/<兼容 id> HTTP 200');
  eq(Buffer.from(await legacy1.arrayBuffer()).length, item1.bytes, '/api/ai/image 返回同图');
  const legacy2 = await fetch(BASE + '/api/ai/image/' + item1.asset_id);
  eq(legacy2.status, 200, '/api/ai/image/<asset id> HTTP 200');
  const legacy404 = await fetch(BASE + '/api/ai/image/img_nope_000000');
  eq(legacy404.status, 404, '不存在的旧 id → 404');
  const vec = await postJson('/api/ai/vectorize', { imageId: item1.id, autoThreshold: true });
  eq(vec.body.code, 0, '旧 imageId 仍可矢量化');

  /* ============ 5. 首选（prefer）→ is_preferred 唯一 + prefs_events ============ */
  const beforeEvents = withDb(db => Number(q1(db, 'SELECT count(*) AS n FROM prefs_events').n));
  const pref1 = await postJson('/api/ai/prefer', { imageId: item2a.id, groupId: G2 });
  eq(pref1.status, 200, 'prefer HTTP 200');
  eq(pref1.body.code, 0, 'prefer code=0');
  eq(pref1.body.data.image.preferred, true, 'prefer 返回 image.preferred=true');
  eq(pref1.body.data.image.id, item2a.id, 'prefer 返回同一张');
  eq(pref1.body.data.prefs.total_choices, 1, '画像记录 1 次选择');
  const after1 = withDb(db => ({
    n: Number(q1(db, 'SELECT count(*) AS n FROM prefs_events').n),
    same: qAll(db, 'SELECT id, is_preferred FROM generations WHERE group_id = ?', G2),
  }));
  eq(after1.n, beforeEvents + 1, 'prefs_events +1');
  eq(after1.same.filter(r => Number(r.is_preferred) === 1).length, 1, '同组 is_preferred 唯一');
  eq(Number(after1.same.find(r => r.id === item2a.generation_id).is_preferred), 1, '首选指向第 1 张');

  const pref2 = await postJson('/api/ai/prefer', { imageId: item2b.id, groupId: G2 });
  eq(pref2.body.code, 0, '第二次 prefer code=0');
  const after2 = withDb(db => ({
    n: Number(q1(db, 'SELECT count(*) AS n FROM prefs_events').n),
    same: qAll(db, 'SELECT id, is_preferred FROM generations WHERE group_id = ?', G2),
  }));
  eq(after2.n, beforeEvents + 2, 'prefs_events 再 +1');
  eq(after2.same.filter(r => Number(r.is_preferred) === 1).length, 1, '换首选后同组仍唯一');
  eq(Number(after2.same.find(r => r.id === item2b.generation_id).is_preferred), 1, '首选改指第 2 张');
  const prefsAfter = await getJson('/api/ai/prefs');
  eq(prefsAfter.body.data.total_choices, 2, 'GET /prefs 次数 2');

  /* ============ 6. 隐藏（非物理删除）往返 ============ */
  const hid = await patchJson('/api/history/generations/' + item1.generation_id, { hidden: true });
  eq(hid.status, 200, 'PATCH hidden HTTP 200');
  eq(hid.body.code, 0, 'PATCH hidden code=0');
  eq(hid.body.data.hidden, true, 'PATCH hidden 返回 hidden=true');
  const hidDb = withDb(db => ({
    g: q1(db, 'SELECT hidden FROM generations WHERE id = ?', item1.generation_id),
    a: q1(db, 'SELECT hidden FROM assets WHERE id = ?', item1.asset_id),
    files: fs.readdirSync(imgDir).length,
  }));
  eq(Number(hidDb.g.hidden), 1, 'generations.hidden=1');
  eq(Number(hidDb.a.hidden), 1, 'assets.hidden=1');
  eq(hidDb.files, 3, '隐藏不删原图文件');

  const listHidden = await getJson('/api/history/generations?limit=120');
  eq(listHidden.body.data.total, 2, '默认列表不含隐藏项');
  const listAll = await getJson('/api/history/generations?limit=120&includeHidden=1');
  eq(listAll.body.data.total, 3, 'includeHidden=1 含隐藏项');
  const sumHidden = await getJson('/api/history/summary');
  eq(sumHidden.body.data.images.total, 3, 'summary.images.total 含隐藏');
  eq(sumHidden.body.data.images.visible, 2, 'summary.images.visible 不含隐藏');

  const unhid = await patchJson('/api/history/generations/' + item1.generation_id, { hidden: false });
  eq(unhid.body.data.hidden, false, 'PATCH 恢复 hidden=false');
  const unhidDb = withDb(db => ({
    a: q1(db, 'SELECT hidden FROM assets WHERE id = ?', item1.asset_id),
  }));
  eq(Number(unhidDb.a.hidden), 0, '恢复后 assets.hidden=0');
  const hid404 = await patchJson('/api/history/generations/gen_zzzz_zzzzzz', { hidden: true });
  eq(hid404.status, 404, 'PATCH 不存在的 generation → 404');
  eq(hid404.body.code, 10004, 'PATCH 不存在 code=10004');

  /* ============ 7. 检索与分页 ============ */
  const qUser = await getJson('/api/history/generations?q=' + encodeURIComponent('五角星'));
  eq(qUser.body.data.total, 1, 'q 命中 user_prompt');
  const qUser2 = await getJson('/api/history/generations?q=' + encodeURIComponent('火炬'));
  eq(qUser2.body.data.total, 2, 'q 命中出现两次的 user_prompt');
  const qUsed = await getJson('/api/history/generations?q=' + encodeURIComponent('硬边'));
  eq(qUsed.body.data.total, 3, 'q 命中 prompt_used');
  const qMiss = await getJson('/api/history/generations?q=' + encodeURIComponent('绝不存在的词xyz'));
  eq(qMiss.body.data.total, 0, 'q 未命中返回 0');
  /* '_' 若未转义会变成「任意单字符」通配 → 命中全部；转义后应 0 条 */
  const qEscape = await getJson('/api/history/generations?q=' + encodeURIComponent('_'));
  eq(qEscape.body.data.total, 0, 'q 的 _ 按字面处理（转义）');
  const qPercent = await getJson('/api/history/generations?q=' + encodeURIComponent('%'));
  eq(qPercent.body.data.total, 3, 'q 的 % 按字面命中 prompt_used 里的百分号');

  const byProject = await getJson('/api/history/generations?projectId=' + projectId);
  eq(byProject.body.data.total, 1, 'projectId 过滤命中 1 条');
  eq(byProject.body.data.items[0].project_id, projectId, '过滤结果 project_id 正确');
  const byGroup = await getJson('/api/history/generations?groupId=' + G2);
  eq(byGroup.body.data.total, 2, 'groupId 过滤命中 2 条');
  const byWs1 = await getJson('/api/history/generations?workspaceId=ws-test-0001');
  eq(byWs1.body.data.total, 1, 'workspaceId 过滤命中 1 条');
  const byWs2 = await getJson('/api/history/generations?workspaceId=ws-test-0002');
  eq(byWs2.body.data.total, 2, 'workspaceId 过滤命中 2 条');

  const future = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
  const past = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const fromFuture = await getJson('/api/history/generations?from=' + encodeURIComponent(future));
  eq(fromFuture.body.data.total, 0, 'from 在未来 → 0');
  const toPast = await getJson('/api/history/generations?to=' + encodeURIComponent(past));
  eq(toPast.body.data.total, 0, 'to 在过去 → 0');
  const fromPast = await getJson('/api/history/generations?from=' + encodeURIComponent(past));
  eq(fromPast.body.data.total, 3, 'from 在过去 → 3');

  const full = await getJson('/api/history/generations?limit=500');
  eq(full.body.data.total, 3, 'history total=3');
  eq(full.body.data.page.limit, 500, 'limit 上限放宽到 500');
  const capped = await getJson('/api/history/generations?limit=9999');
  eq(capped.body.data.page.limit, 500, 'limit 超过 500 被 clamp 到 500');
  const negOff = await getJson('/api/history/generations?offset=-5');
  eq(negOff.body.data.page.offset, 0, 'offset 负数 clamp 到 0');
  const fullIds = full.body.data.items.map(x => x.id);
  const paged = [];
  for (let off = 0; off <= 3; off++) {
    const pg = await getJson(`/api/history/generations?limit=1&offset=${off}`);
    if (off < 3) eq(pg.body.data.items.length, 1, `分页 offset=${off} 返回 1 条`);
    else eq(pg.body.data.items.length, 0, '分页 offset=3 返回空');
    paged.push(...pg.body.data.items.map(x => x.id));
  }
  deepEq(paged, fullIds, '分页拼接顺序与全量一致、无重无漏');
  eq(full.body.data.page.hasMore, false, '无更多时 hasMore=false');
  const page1 = await getJson('/api/history/generations?limit=2&offset=0');
  eq(page1.body.data.page.hasMore, true, '有更多时 hasMore=true');

  const sum = await getJson('/api/history/summary');
  eq(sum.status, 200, 'GET /api/history/summary HTTP 200');
  eq(sum.body.code, 0, 'summary code=0');
  eq(sum.body.data.images.total, 3, 'summary.images.total=3');
  eq(sum.body.data.images.visible, 3, 'summary.images.visible=3');
  ok(Array.isArray(sum.body.data.byDay) && sum.body.data.byDay.length >= 1, 'summary.byDay 有数据');
  ok(Array.isArray(sum.body.data.byProject) &&
    sum.body.data.byProject.some(r => r.projectId === projectId && Number(r.count) === 1),
  'summary.byProject 按项目计数');
  const disk = sum.body.data.disk || {};
  ok(disk.free === null || (typeof disk.free === 'number' && disk.free > 0),
    'summary.disk.free 为正数或 null（未知），绝不是 0');
  eq(Number(disk.count), 3, 'summary.disk.count=3');

  /* ============ 8. 生成历史详情字段 ============ */
  const detail = full.body.data.items.find(x => x.id === item1.generation_id);
  ok(!!detail, 'history item id 为 generation id');
  eq(detail.generation_id, item1.generation_id, 'history item 带 generation_id');
  eq(detail.asset_id, item1.asset_id, 'history item 带 asset_id');
  eq(detail.user_prompt, P1, 'history item.user_prompt 逐字相等');
  ok(detail.prompt_meta && detail.prompt_meta.promptVersion === 'v2', 'history item.prompt_meta 已返回');
  eq(detail.detail, 'standard', 'history item.detail');
  eq(detail.image_id, item1.id, 'history item.image_id 兼容旧 id');
  ok(String(detail.img_url).startsWith('/api/assets/'), 'history item.img_url 指向 assets');

  /* ============ 9. 清理 ============ */
  await stopServer();
  guard.assertUnchanged(PROD_BEFORE, ok, '测试没有改动 server/data（生产目录）');
  for (const f of [QUOTA_ABS, PREFS_ABS, PREFS_ABS + '.bak']) {
    try { fs.unlinkSync(f); } catch (e) { /* ENOENT */ }
  }

  eq(pass + fail >= 30, true, '断言数量达到下限（' + (pass + fail) + ' ≥ 30）');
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
