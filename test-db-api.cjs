/*!
 * test-db-api.cjs — 数据库 HTTP 路由（P0-3，规格 01 册 §3.4 的 14 条路由 + 无库/只读降级）
 * 运行：node --no-warnings test-db-api.cjs
 *
 * 三段各自起一个真实 server/server.js 子进程（互不共享库文件）：
 *   A. 正常模式    端口 8138，WB_DB_FILE=.tmp/dbapi-<stamp>/badge.db —— 14 条路由逐个过 2–3 个状态码
 *   B. 无数据库模式 端口 8139，WB_DB_FILE 指向不可用路径（父路径是普通文件）—— 服务仍起、/api/ai/* 与静态可用
 *   C. 只读模式    端口 8140，WB_DB_FILE 指向空文件（不被识别为 SQLite 库）—— GET 照常、写路由 10003
 * 守卫：任一分支结束都杀掉全部子进程；结束前断言 server/data 未被创建。
 */
'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
const TMP = path.join(ROOT, '.tmp');
const stamp = Date.now().toString(36);
const WORK = path.join(TMP, 'dbapi-' + stamp);

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗ ' + m); } };
const eq = (a, b, m) => ok(a === b, `${m}（期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}）`);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const sha = s => crypto.createHash('sha256').update(s).digest('hex');

fs.mkdirSync(WORK, { recursive: true });

/* ---------- 子进程管理（保证退出时全部杀掉） ---------- */
const children = [];
function startServer(port, extraEnv) {
  const child = spawn(process.execPath, ['--no-warnings', 'server/server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      AI_PROVIDER: 'mock',
      AI_DAILY_LIMIT: '50',
      AI_QUOTA_FILE: path.join(WORK, 'quota-' + port + '.json'),
      AI_CACHE_DIR: path.join(WORK, 'cache-' + port),
      AI_PREFS_FILE: path.join(WORK, 'prefs-' + port + '.json'),
      DOUBAO_API_KEY: '',
      ...(extraEnv || {}),
    },
    // 沙箱下 piped stdio 会 EPERM；测试不依赖子进程日志
    stdio: 'ignore',
  });
  children.push(child);
  return child;
}
function killAll() {
  for (const c of children) {
    try { c.kill('SIGKILL'); } catch (e) { /* 已退出 */ }
  }
}
/* 只保护非正常结束路径：正常收尾会先 removeAllListeners('exit') */
process.on('exit', (code) => { if (code !== 0 || children.some(c => c.exitCode === null && !c.killed)) killAll(); });
process.on('SIGINT', () => { killAll(); process.exit(130); });
process.on('SIGTERM', () => { killAll(); process.exit(143); });

/* ---------- HTTP 工具 ---------- */
function req(base, method, pathname, opts) {
  const o = opts || {};
  const headers = Object.assign({}, o.headers || {});
  let body;
  if (o.json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(o.json); }
  if (o.raw !== undefined) { body = o.raw; }
  return fetch(base + pathname, { method, headers, body, redirect: 'manual' }).then(async r => {
    const buf = Buffer.from(await r.arrayBuffer());
    let parsed = null;
    try { parsed = JSON.parse(buf.toString('utf8')); } catch (e) { parsed = null; }
    return { status: r.status, headers: r.headers, buf, body: parsed };
  });
}
const get = (base, p, o) => req(base, 'GET', p, o);
const post = (base, p, json, headers) => req(base, 'POST', p, { json, headers: headers || {} });
const patch = (base, p, json, headers) => req(base, 'PATCH', p, { json, headers: headers || {} });
const del = (base, p) => req(base, 'DELETE', p);

async function waitUp(base) {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(base + '/api/ai/status');
      if (r.ok) return;
    } catch (e) { /* 等待 */ }
    await sleep(200);
  }
  throw new Error('后端未就绪：' + base);
}

/* ---------- 夹具数据 ---------- */
const SVG_A = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>';
const SVG_B = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect x="1" y="1" width="8" height="8"/></svg>';
/* 1×1 PNG（真实可解码） */
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64');
const PNG_B64 = PNG_1X1.toString('base64');

/** 造带图案的合法 doc（svgSha256 必须是 64 hex，counts = doc.patterns.length） */
function makeDoc(n, tag) {
  const patterns = [];
  for (let k = 0; k < n; k++) {
    const svg = k === 0 ? SVG_A : SVG_B;
    patterns.push({ name: 'p' + k, source: 'local-upload', svgSha256: sha(svg), enabled: true, tag: tag || '' });
  }
  return {
    docVersion: 2,
    mat: { key: 'brass' },
    base: { enabled: true, shape: 'hex' },
    clipMode: 'solid',
    patterns,
    textLayers: [],
  };
}
function makePatterns(doc) {
  return doc.patterns.map((p, k) => ({
    name: p.name,
    source: p.source,
    svgText: k === 0 ? SVG_A : SVG_B,
  }));
}
function snapshotBody(extra) {
  const doc = makeDoc(1, (extra && extra.tag) || 'x');
  return Object.assign({ name: '快照A', kind: 'manual', origin: 'web', doc, patterns: makePatterns(doc) }, extra || {});
}

/* ============================================================
 * A. 正常模式
 * ============================================================ */
const PORT_A = 8138;
const BASE_A = `http://127.0.0.1:${PORT_A}`;

async function phaseNormal() {
  const dbDir = path.join(WORK, 'a');
  fs.mkdirSync(dbDir, { recursive: true });
  startServer(PORT_A, { WB_DB_FILE: path.join(dbDir, 'badge.db') });
  await waitUp(BASE_A);

  /* ---------- GET /api/db/health ---------- */
  const h1 = await get(BASE_A, '/api/db/health');
  eq(h1.status, 200, 'health HTTP 200');
  eq(h1.body && h1.body.code, 0, 'health code=0');
  ok(h1.body && h1.body.data && h1.body.data.ok === true, 'health data.ok=true');
  ok(h1.body && h1.body.data && typeof h1.body.data.version === 'number' && h1.body.data.version >= 1,
    'health data.version 为数字');
  eq(h1.body && h1.body.data && h1.body.data.readonly, false, 'health readonly=false');
  ok(h1.body && h1.body.data && typeof h1.body.data.latencyMs === 'number', 'health latencyMs 为数字');

  /* ---------- GET /api/ai/status：version=4 + db 段 ---------- */
  const st = await get(BASE_A, '/api/ai/status');
  eq(st.body.version, 4, 'status.version=4（契约升级）');
  ok(st.body.db && st.body.db.ok === true, 'status.db.ok=true');
  ok(st.body.db && typeof st.body.db.version === 'number', 'status.db.version 为数字');
  eq(st.body.code, 0, 'status 仍无 code:0 之外的顶层变化（shape 不变）');

  /* ---------- POST /api/projects ---------- */
  const p1 = await post(BASE_A, '/api/projects', { title: '项目甲' });
  eq(p1.status, 200, 'POST /api/projects HTTP 200');
  eq(p1.body.code, 0, 'POST /api/projects code=0');
  eq(p1.body.data.title, '项目甲', '项目标题写入');
  const prjId = p1.body.data.id;
  ok(/^prj_/.test(prjId), '项目 id 前缀 prj_');
  const p2 = await post(BASE_A, '/api/projects', { title: '项目乙（自动）' });
  eq(p2.status, 200, 'POST /api/projects 第二个 HTTP 200');
  /* 无体 = 参数合法（title 可缺省）；非法 status 走 GET 参数校验 400 */
  const pBad = await post(BASE_A, '/api/projects', { title: 42 });
  eq(pBad.status, 200, 'POST /api/projects title 非字符串 → 自动命名 200');

  /* ---------- GET /api/projects ---------- */
  const l1 = await get(BASE_A, '/api/projects');
  eq(l1.status, 200, 'GET /api/projects HTTP 200');
  eq(l1.body.code, 0, 'GET /api/projects code=0');
  ok(Array.isArray(l1.body.data.items) && l1.body.data.items.length >= 3, 'projects.items 是数组且含新建项');
  ok(typeof l1.body.data.total === 'number' && l1.body.data.total >= 3, 'projects.total 计数');
  ok(l1.body.data.items[0] && typeof l1.body.data.items[0].counts === 'object', 'projects[0].counts 存在');
  const lBad = await get(BASE_A, '/api/projects?status=nope');
  eq(lBad.status, 400, 'GET /api/projects?status=nope → 400');
  eq(lBad.body.code, 10002, 'status 非法 code=10002');
  ok(typeof lBad.body.msg === 'string' && lBad.body.msg.length > 0, '错误响应含 msg');

  /* ---------- GET /api/projects/:id ---------- */
  const g1 = await get(BASE_A, '/api/projects/' + prjId);
  eq(g1.status, 200, 'GET /api/projects/:id HTTP 200');
  eq(g1.body.data.id, prjId, 'GET 项目 id 回显');
  const gCur = await get(BASE_A, '/api/projects/' + prjId + '?include=current');
  eq(gCur.status, 200, 'GET ?include=current HTTP 200');
  ok(gCur.body.data && gCur.body.data.current === null, '无当前快照时 current=null');
  const gMissing = await get(BASE_A, '/api/projects/prj_zzzz_zzzzzz');
  eq(gMissing.status, 404, 'GET 不存在项目 → 404');
  eq(gMissing.body.code, 10004, '不存在项目 code=10004');
  const gBadId = await get(BASE_A, '/api/projects/..%2f..%2fetc');
  eq(gBadId.status, 404, 'GET 非法 id → 404（ID_RE 先行）');

  /* ---------- PATCH /api/projects/:id ---------- */
  const pa1 = await patch(BASE_A, '/api/projects/' + prjId, { title: '项目甲改' });
  eq(pa1.status, 200, 'PATCH 项目 HTTP 200');
  eq(pa1.body.data.title, '项目甲改', 'PATCH 标题更新');
  const pa409 = await patch(BASE_A, '/api/projects/' + prjId, { title: 'x', expectedRev: 1 });
  eq(pa409.status, 409, 'PATCH expectedRev 过期 → 409');
  eq(pa409.body.code, 10007, '乐观锁冲突 code=10007');
  const pa400 = await patch(BASE_A, '/api/projects/' + prjId, { status: 'weird' });
  eq(pa400.status, 400, 'PATCH status 非法 → 400');
  const pa404 = await patch(BASE_A, '/api/projects/prj_zzzz_zzzzzz', { title: 'x' });
  eq(pa404.status, 404, 'PATCH 不存在项目 → 404');

  /* ---------- POST /api/snapshots ---------- */
  const s1 = await post(BASE_A, '/api/snapshots', snapshotBody({ projectId: prjId, name: 'S1' }));
  eq(s1.status, 200, 'POST /api/snapshots HTTP 200');
  eq(s1.body.code, 0, 'POST /api/snapshots code=0');
  const snpId = s1.body.data.id;
  ok(/^snp_/.test(snpId), '快照 id 前缀 snp_');
  eq(s1.body.data.name, 'S1', '快照名称写入');
  eq(s1.body.data.projectId, prjId, '快照归属项目');
  ok(Array.isArray(s1.body.data.tags), 'SnapshotMeta.tags 是数组');
  ok(s1.body.data.summary && Array.isArray(s1.body.data.patterns), 'POST 返回带 doc/patterns');

  /* 422：缺 patterns（doc 有图案原文却没有原文 → 拒绝保存） */
  const s422 = await post(BASE_A, '/api/snapshots', { projectId: prjId, name: '坏', kind: 'manual', doc: makeDoc(1) });
  eq(s422.status, 422, 'POST /api/snapshots 缺 patterns → 422');
  eq(s422.body.code, 10008, '缺图案原文 code=10008');
  /* 422：doc.patterns 项缺 svgSha256 */
  const docNoSha = makeDoc(0);
  docNoSha.patterns.push({ name: 'n', source: 'local-upload' });
  const s422b = await post(BASE_A, '/api/snapshots', { projectId: prjId, doc: docNoSha, patterns: [{ svgText: SVG_A }] });
  eq(s422b.status, 422, 'POST /api/snapshots 缺 svgSha256 → 422');
  /* 400：kind 非法 */
  const s400 = await post(BASE_A, '/api/snapshots', snapshotBody({ projectId: prjId, kind: 'weird' }));
  eq(s400.status, 400, 'POST /api/snapshots kind 非法 → 400');
  eq(s400.body.code, 10002, 'kind 非法 code=10002');
  /* 404：项目不存在 */
  const s404 = await post(BASE_A, '/api/snapshots', snapshotBody({ projectId: 'prj_zzzz_zzzzzz' }));
  eq(s404.status, 404, 'POST /api/snapshots 项目不存在 → 404');

  /* ---------- 幂等重放 ---------- */
  const key = 'idem-' + stamp;
  const id1 = await post(BASE_A, '/api/snapshots',
    snapshotBody({ projectId: prjId, name: '幂等', tag: 'idem' }), { 'Idempotency-Key': key });
  eq(id1.status, 200, '带 Idempotency-Key 首次 HTTP 200');
  const id2 = await post(BASE_A, '/api/snapshots',
    snapshotBody({ projectId: prjId, name: '幂等', tag: 'idem' }), { 'Idempotency-Key': key });
  eq(id2.status, 200, '幂等重放 HTTP 200');
  eq(id2.body.data && id2.body.data.id, id1.body.data.id, '幂等重放返回同一快照 id');
  ok(JSON.stringify(id1.body) === JSON.stringify(id2.body), '幂等重放响应体逐字节相同');

  /* ---------- GET /api/snapshots ---------- */
  const sl = await get(BASE_A, '/api/snapshots?projectId=' + prjId);
  eq(sl.status, 200, 'GET /api/snapshots HTTP 200');
  eq(sl.body.code, 0, 'GET /api/snapshots code=0');
  ok(Array.isArray(sl.body.data.items) && sl.body.data.items.length === sl.body.data.total, 'snapshots items/total 一致');
  ok(sl.body.data.total >= 2, 'snapshots.total ≥ 2');
  ok(!('doc' in sl.body.data.items[0]), '列表项不带 doc（体积控制）');
  const slBad = await get(BASE_A, '/api/snapshots?kind=nope');
  eq(slBad.status, 400, 'GET /api/snapshots?kind=nope → 400');
  const slQ = await get(BASE_A, '/api/snapshots?q=' + encodeURIComponent('%'));
  eq(slQ.status, 200, 'GET ?q=%25（LIKE 转义）→ 200');

  /* ---------- GET /api/snapshots/:id ---------- */
  const sg = await get(BASE_A, '/api/snapshots/' + snpId + '?include=doc');
  eq(sg.status, 200, 'GET /api/snapshots/:id HTTP 200');
  ok(sg.body.data && sg.body.data.doc && sg.body.data.doc.docVersion === 2, '?include=doc 返回 doc');
  ok(Array.isArray(sg.body.data.patterns) && sg.body.data.patterns[0].svgText === SVG_A, '?include=doc 返回图案原文');
  eq(sg.body.data.docHash && sg.body.data.docHash.length, 64, 'docHash 为 64 hex');
  const sgNoDoc = await get(BASE_A, '/api/snapshots/' + snpId);
  eq(sgNoDoc.status, 200, 'GET 不带 include 也 200');
  ok(!('doc' in sgNoDoc.body.data), '不带 include=doc 时不返回 doc');
  const sg404 = await get(BASE_A, '/api/snapshots/snp_zzzz_zzzzzz');
  eq(sg404.status, 404, 'GET 不存在快照 → 404');

  /* ---------- PATCH /api/snapshots/:id ---------- */
  const sp1 = await patch(BASE_A, '/api/snapshots/' + snpId, { name: 'S1-改名', pinned: true, tags: ['甲', '乙'] });
  eq(sp1.status, 200, 'PATCH 快照 HTTP 200');
  eq(sp1.body.data.name, 'S1-改名', 'PATCH 快照名');
  eq(sp1.body.data.pinned, true, 'PATCH pinned=true');
  ok(JSON.stringify(sp1.body.data.tags) === JSON.stringify(['甲', '乙']), 'PATCH tags 写入');
  const sp400 = await patch(BASE_A, '/api/snapshots/' + snpId, { tags: 'not-array' });
  eq(sp400.status, 400, 'PATCH tags 非数组 → 400');
  const sp404 = await patch(BASE_A, '/api/snapshots/snp_zzzz_zzzzzz', { name: 'x' });
  eq(sp404.status, 404, 'PATCH 不存在快照 → 404');

  /* ---------- POST /api/snapshots/autosave ---------- */
  const au1 = await post(BASE_A, '/api/snapshots/autosave',
    Object.assign(snapshotBody({ projectId: prjId, name: '自动' }), { kind: 'manual' }));
  eq(au1.status, 200, 'POST /autosave HTTP 200');
  eq(au1.body.data.kind, 'autosave', 'autosave 强制 kind=autosave（请求里的 manual 被覆盖）');
  const au2 = await post(BASE_A, '/api/snapshots/autosave',
    Object.assign(snapshotBody({ projectId: prjId, name: '自动' }), { kind: 'manual' }));
  eq(au2.status, 200, 'POST /autosave 同 doc 再次 200');
  eq(au2.body.data.id, au1.body.data.id, 'autosave 同 doc_hash 返回既有快照');
  const au422 = await post(BASE_A, '/api/snapshots/autosave', { projectId: prjId, doc: makeDoc(1) });
  eq(au422.status, 422, 'POST /autosave 缺 patterns → 422');

  /* ---------- POST /api/snapshots/bulk-import ---------- */
  const items = [
    { legacyId: 'L1', name: '旧1', time: '2026-01-01T00:00:00.000Z', doc: makeDoc(1, 'L1'), patterns: makePatterns(makeDoc(1)) },
    { legacyId: 'L2', name: '旧2', time: '2026-01-02T00:00:00.000Z', doc: makeDoc(1, 'L2'), patterns: makePatterns(makeDoc(1)) },
    { legacyId: 'L3', name: '旧3', doc: 'not-a-doc', patterns: [] },
  ];
  const bi1 = await post(BASE_A, '/api/snapshots/bulk-import', { projectId: prjId, items });
  eq(bi1.status, 200, 'POST /bulk-import HTTP 200');
  eq(bi1.body.code, 0, 'bulk-import code=0');
  eq(bi1.body.data.ok, 2, 'bulk-import ok=2（两条合法）');
  ok(Array.isArray(bi1.body.data.failed) && bi1.body.data.failed.length === 1, 'bulk-import failed 一条');
  eq(bi1.body.data.failed[0] && bi1.body.data.failed[0].legacyId, 'L3', 'bulk-import failed 带 legacyId');
  ok(bi1.body.data.failed[0] && typeof bi1.body.data.failed[0].reason === 'string', 'bulk-import failed 带 reason');
  const bi2 = await post(BASE_A, '/api/snapshots/bulk-import', { projectId: prjId, items });
  eq(bi2.status, 200, 'bulk-import 重跑 HTTP 200');
  eq(bi2.body.data.ok, 2, 'bulk-import 重跑仍 ok=2（legacySnapshotId 幂等，不重复入库）');
  const biList = await get(BASE_A, '/api/snapshots?projectId=' + prjId + '&kind=checkpoint');
  eq(biList.body.data.total, 2, 'bulk-import 入库为 2 条 checkpoint（重跑未新增）');
  const bi400 = await post(BASE_A, '/api/snapshots/bulk-import', { items: 'nope' });
  eq(bi400.status, 400, 'bulk-import items 非数组 → 400');
  eq(bi400.body.code, 10002, 'bulk-import items 非法 code=10002');
  const biEmpty = await post(BASE_A, '/api/snapshots/bulk-import', {});
  eq(biEmpty.status, 400, 'bulk-import 缺 items → 400');

  /* ---------- DELETE /api/snapshots/:id ---------- */
  const tmpSnap = await post(BASE_A, '/api/snapshots', snapshotBody({ projectId: prjId, name: '待删', tag: 'del' }));
  const d1 = await del(BASE_A, '/api/snapshots/' + tmpSnap.body.data.id);
  eq(d1.status, 200, 'DELETE 快照 HTTP 200');
  eq(d1.body.data && d1.body.data.deleted, true, 'DELETE 返回 {deleted:true}');
  const d2 = await del(BASE_A, '/api/snapshots/' + tmpSnap.body.data.id);
  eq(d2.status, 404, 'DELETE 已删快照 → 404');
  eq(d2.body.code, 10004, 'DELETE 不存在 code=10004');
  const d3 = await del(BASE_A, '/api/snapshots/xx');
  eq(d3.status, 404, 'DELETE 非法 id → 404');

  /* ---------- POST /api/assets ---------- */
  const a1 = await post(BASE_A, '/api/assets', { mime: 'image/png', data: PNG_B64, role: 'uploaded', name: '样图.png' });
  eq(a1.status, 200, 'POST /api/assets HTTP 200');
  eq(a1.body.data.mime, 'image/png', '素材 mime 回显');
  eq(a1.body.data.bytes, PNG_1X1.length, '素材 bytes 正确');
  eq(a1.body.data.uri, '/api/assets/' + a1.body.data.id, '素材 uri 指向自身');
  const astId = a1.body.data.id;
  ok(/^ast_/.test(astId), '素材 id 前缀 ast_');
  const aDedup = await post(BASE_A, '/api/assets', { mime: 'image/png', data: PNG_B64, role: 'uploaded' });
  eq(aDedup.body.data.id, astId, '同图重复上传按 sha256 去重（同 id）');
  const a413 = await post(BASE_A, '/api/assets',
    { mime: 'image/png', data: 'A'.repeat(41 * 1024 * 1024), role: 'uploaded' });
  eq(a413.status, 413, 'POST /api/assets 体超 28MB → 413');
  eq(a413.body.code, 10004, '413 响应仍为 JSON（code=10004）');
  const a400 = await post(BASE_A, '/api/assets', { mime: 'text/plain', data: PNG_B64, role: 'uploaded' });
  eq(a400.status, 400, 'POST /api/assets mime 非法 → 400');
  eq(a400.body.code, 10002, 'mime 非法 code=10002');
  /* 解码后 21MB > 20MB 上限。这条路径上「体上限（28MB）」与「解码后上限（20MB）」都可能先命中，
   * 所以断言「不是 200」是对的，但**过去写成 404||400||413 的松或断言等于没断言**（连尺寸上限被
   * 整个删掉都能过）。现在收紧为：必须是 4xx 中的 413/422（服务端主动拒绝），且 images/ 里
   * 不能多出任何文件 —— 拒绝就必须真的没落盘，这才是这条用例要保证的事。 */
  const imgsBefore = fs.existsSync(path.join(dbDir, 'images'))
    ? fs.readdirSync(path.join(dbDir, 'images')).length : 0;
  const aBig = await post(BASE_A, '/api/assets',
    { mime: 'image/png', data: Buffer.alloc(21 * 1024 * 1024, 1).toString('base64'), role: 'uploaded' });
  ok(aBig.status === 413 || aBig.status === 422,
    'POST /api/assets 解码后 >20MB → 413/422 主动拒绝（实际 ' + aBig.status + '）');
  ok(aBig.body && typeof aBig.body.code === 'number' && aBig.body.code !== 0,
    '超大图拒绝时仍是 JSON 错误信封（实际 ' + JSON.stringify(aBig.body) + '）');
  const imgsAfter = fs.existsSync(path.join(dbDir, 'images'))
    ? fs.readdirSync(path.join(dbDir, 'images')).length : 0;
  eq(imgsAfter, imgsBefore, '超大图被拒后 images/ 没有新增文件（拒绝必须真的不落盘）');

  /* ---------- GET /api/assets/:id ---------- */
  const ag = await get(BASE_A, '/api/assets/' + astId);
  eq(ag.status, 200, 'GET /api/assets/:id HTTP 200');
  eq(ag.headers.get('content-type'), 'image/png', '素材 Content-Type');
  eq(ag.headers.get('cache-control'), 'public, max-age=86400', '素材 Cache-Control=public, max-age=86400');
  ok(ag.buf.length === PNG_1X1.length && ag.buf.equals(PNG_1X1), '素材字节与上传一致');
  const agDl = await get(BASE_A, '/api/assets/' + astId + '?download=1');
  ok(/^attachment;/.test(agDl.headers.get('content-disposition') || ''), '?download=1 → Content-Disposition: attachment');
  const ag404 = await get(BASE_A, '/api/assets/ast_zzzz_zzzzzz');
  eq(ag404.status, 404, 'GET 不存在素材 → 404');
  eq(ag404.body && ag404.body.code, 10004, '不存在素材 code=10004');
  const agInt = await get(BASE_A, '/api/assets/');

  /* ---------- PATCH /api/assets/:id ---------- */
  const ap = await patch(BASE_A, '/api/assets/' + astId, { hidden: true });
  eq(ap.status, 200, 'PATCH 素材 HTTP 200');
  eq(ap.body.data.hidden, true, 'PATCH 素材 hidden=true');
  const apThumb = await patch(BASE_A, '/api/assets/' + astId, { thumbBase64: PNG_B64 });
  eq(apThumb.status, 200, 'PATCH thumbBase64 HTTP 200');
  ok(typeof apThumb.body.data.thumbUri === 'string' &&
    apThumb.body.data.thumbUri.indexOf('/api/assets/thumb/') === 0, 'PATCH 后 thumbUri 指向 thumb 路由');
  const ap404 = await patch(BASE_A, '/api/assets/ast_zzzz_zzzzzz', { hidden: false });
  eq(ap404.status, 404, 'PATCH 不存在素材 → 404');
  const ap422 = await patch(BASE_A, '/api/assets/' + astId, { thumbBase64: 'x'.repeat(900 * 1024) });
  eq(ap422.status, 422, 'PATCH thumbBase64 解码 >512KB → 422');
  eq(ap422.body.code, 10008, '缩略图超大 code=10008');

  /* ---------- GET /api/assets/thumb/:name ---------- */
  const thumbName = apThumb.body.data.thumbUri.split('/api/assets/thumb/')[1];
  const tg = await get(BASE_A, '/api/assets/thumb/' + thumbName);
  eq(tg.status, 200, 'GET /api/assets/thumb/:name HTTP 200');
  eq(tg.headers.get('content-type'), 'image/jpeg', '缩略图以 image/jpeg 输出');
  ok(tg.headers.get('cache-control') && /max-age=86400/.test(tg.headers.get('cache-control')), '缩略图可缓存');
  const tg404 = await get(BASE_A, '/api/assets/thumb/nope-jpg');
  eq(tg404.status, 404, 'GET 不存在缩略图 → 404');
  /* 快照缩略图：dataURL 落盘后可通过 thumb 路由读回 */
  const snapWithThumb = await post(BASE_A, '/api/snapshots',
    snapshotBody({ projectId: prjId, name: '带缩略图', thumbDataUrl: 'data:image/png;base64,' + PNG_B64, tag: 'thumb' }));
  ok(snapWithThumb.body.data.thumbUri &&
    snapWithThumb.body.data.thumbUri.indexOf('/api/assets/thumb/') === 0, '快照 thumbUri 指向 thumb 路由');
  /* 扩展名必须跟随上传的 mime：服务端不做图像转码（总册 01 册 D3「不引入图像库」），
   * 前端固定传 JPEG，所以真实链路上是 .jpg；这里传的是 PNG dataURL，就应当是 .png。
   * 只断言前缀会漏掉「文件名对但扩展名写错」这类错误（GET 也会因此 404）。 */
  ok(/\.(jpg|png)$/.test(snapWithThumb.body.data.thumbUri),
    '快照 thumbUri 带图片扩展名（实际 ' + snapWithThumb.body.data.thumbUri + '）');
  ok(/\.png$/.test(snapWithThumb.body.data.thumbUri),
    '上传 PNG 缩略图 → 扩展名 .png（服务端不转码，实际 ' + snapWithThumb.body.data.thumbUri + '）');
  const stg = await get(BASE_A, snapWithThumb.body.data.thumbUri);
  eq(stg.status, 200, '快照缩略图可读回');

  /* ---------- 410：素材文件失效 ---------- */
  const gone = await post(BASE_A, '/api/assets',
    { mime: 'image/png', data: Buffer.concat([PNG_1X1, Buffer.from('gone')]).toString('base64'), role: 'builtin' });
  eq(gone.status, 200, 'POST 待失联素材 HTTP 200');
  const goneMeta = gone.body.data;
  fs.unlinkSync(path.join(dbDir, 'images', goneMeta.fileName));
  const g410 = await get(BASE_A, '/api/assets/' + goneMeta.id);
  eq(g410.status, 410, '素材文件已删除 → 410 Gone');
  eq(g410.body && g410.body.code, 10004, '410 响应 code=10004');
  const g410b = await get(BASE_A, '/api/assets/' + goneMeta.id);
  eq(g410b.status, 410, '再次请求仍 410（file_state 已标 missing）');

  /* ---------- 新的 /api 路径不吃掉静态资源 ---------- */
  const idx = await get(BASE_A, '/index.html');
  eq(idx.status, 200, '静态 index.html 仍可访问');
  const unknownApi = await get(BASE_A, '/api/db/nope');
  eq(unknownApi.status, 404, '未定义 /api/db 子路径 → 404（不落静态）');

  /* ---------- 校验数据库确实落在 WB_DB_FILE（不碰 server/data） ---------- */
  ok(fs.existsSync(path.join(dbDir, 'badge.db')), '数据库写进 WB_DB_FILE 指定位置');
}

/* ============================================================
 * B. 无数据库模式
 * ============================================================ */
const PORT_B = 8139;
const BASE_B = `http://127.0.0.1:${PORT_B}`;

async function phaseNoDb() {
  /* 父路径是普通文件 → mkdirSync 必然失败 → open() 抛错 */
  const blocker = path.join(WORK, 'blocker');
  fs.writeFileSync(blocker, 'x');
  startServer(PORT_B, { WB_DB_FILE: path.join(blocker, 'sub', 'badge.db') });
  await waitUp(BASE_B);

  const st = await get(BASE_B, '/api/ai/status');
  eq(st.status, 200, '[无库] /api/ai/status 仍 200');
  eq(st.body.version, 4, '[无库] status.version 仍 4');
  ok(st.body.db && st.body.db.ok === false, '[无库] status.db.ok=false');
  eq(st.body.db && st.body.db.version, 0, '[无库] status.db.version=0');

  const h = await get(BASE_B, '/api/db/health');
  eq(h.status, 200, '[无库] /api/db/health HTTP 200（可探测）');
  eq(h.body.code, 10003, '[无库] health code=10003');
  ok(typeof h.body.detail === 'string' && h.body.detail.length > 0, '[无库] health detail 带原因');
  ok(h.body.health && h.body.health.ok === false && h.body.health.readonly === true,
    '[无库] health.health.ok=false / readonly=true');
  /* 信封不变量：code!==0 时不得出现 data（避免前端把错误当成功数据渲染） */
  ok(!('data' in h.body), '[无库] health 错误信封不含 data');

  /* 14 条路由逐条：HTTP 200 + code=10003 + msg 前缀 */
  const probes = [
    ['GET', '/api/projects'],
    ['POST', '/api/projects', { title: 'x' }],
    ['GET', '/api/projects/prj_zzzz_zzzzzz'],
    ['PATCH', '/api/projects/prj_zzzz_zzzzzz', { title: 'x' }],
    ['GET', '/api/snapshots'],
    ['POST', '/api/snapshots', {}],
    ['GET', '/api/snapshots/snp_zzzz_zzzzzz'],
    ['PATCH', '/api/snapshots/snp_zzzz_zzzzzz', { name: 'x' }],
    ['DELETE', '/api/snapshots/snp_zzzz_zzzzzz'],
    ['POST', '/api/snapshots/autosave', {}],
    ['POST', '/api/snapshots/bulk-import', { items: [] }],
    ['GET', '/api/assets/ast_zzzz_zzzzzz'],
    ['POST', '/api/assets', { mime: 'image/png', data: PNG_B64 }],
    ['PATCH', '/api/assets/ast_zzzz_zzzzzz', { hidden: true }],
  ];
  for (const [m, pathname, json] of probes) {
    const r = await req(BASE_B, m, pathname, json === undefined ? {} : { json });
    eq(r.status, 200, `[无库] ${m} ${pathname} → HTTP 200`);
    eq(r.body && r.body.code, 10003, `[无库] ${m} ${pathname} → code=10003`);
    ok(r.body && typeof r.body.msg === 'string' && r.body.msg.indexOf('数据库不可用') === 0,
      `[无库] ${m} ${pathname} → msg 以「数据库不可用」开头`);
  }
  const thumbProbe = await get(BASE_B, '/api/assets/thumb/x.jpg');
  eq(thumbProbe.status, 200, '[无库] GET /api/assets/thumb/:name → HTTP 200');
  eq(thumbProbe.body && thumbProbe.body.code, 10003, '[无库] thumb 路由 code=10003');

  /* /api/ai/* 与静态不受影响（vectorize-image 收 {data: base64} JSON） */
  const vec = await post(BASE_B, '/api/ai/vectorize-image', { data: PNG_B64 });
  eq(vec.status, 200, '[无库] POST /api/ai/vectorize-image 仍 200');
  eq(vec.body && vec.body.code, 0, '[无库] 矢量化 code=0（无库不影响 AI 路径）');
  const staticIdx = await get(BASE_B, '/index.html');
  eq(staticIdx.status, 200, '[无库] 静态 index.html 仍 200');
  const results = await get(BASE_B, '/api/ai/results');
  eq(results.status, 200, '[无库] /api/ai/results 仍 200');
}

/* ============================================================
 * C. 只读模式（WB_DB_FORCE_READONLY=1 测试钩子 → 写路由一律 10003，GET 照常）
 * ============================================================ */
const PORT_C = 8140;
const BASE_C = `http://127.0.0.1:${PORT_C}`;

async function phaseReadonly() {
  const roDir = path.join(WORK, 'c');
  fs.mkdirSync(roDir, { recursive: true });
  startServer(PORT_C, { WB_DB_FILE: path.join(roDir, 'badge.db'), WB_DB_FORCE_READONLY: '1' });
  await waitUp(BASE_C);

  const h = await get(BASE_C, '/api/db/health');
  eq(h.status, 200, '[只读] health HTTP 200');
  ok(h.body.data && h.body.data.ok === false, '[只读] health data.ok=false');
  eq(h.body.data && h.body.data.readonly, true, '[只读] health data.readonly=true');
  const st = await get(BASE_C, '/api/ai/status');
  ok(st.body.db && st.body.db.ok === false, '[只读] status.db.ok=false');

  /* 读路由仍走 repo：不存在的资源按 404 回答（而不是被写门禁拦成 10003） */
  const reads = [
    ['/api/projects/prj_zzzz_zzzzzz', 404],
    ['/api/snapshots/snp_zzzz_zzzzzz', 404],
    ['/api/assets/ast_zzzz_zzzzzz', 404],
  ];
  for (const [pathname, want] of reads) {
    const r = await get(BASE_C, pathname);
    eq(r.status, want, `[只读] GET ${pathname} → HTTP ${want}`);
    eq(r.body && r.body.code, 10004, `[只读] GET ${pathname} code=10004（GET 照常服务）`);
  }
  for (const pathname of ['/api/projects', '/api/snapshots']) {
    const r = await get(BASE_C, pathname);
    eq(r.status, 200, `[只读] GET ${pathname} → HTTP 200（列表照常读）`);
    eq(r.body && r.body.code, 0, `[只读] GET ${pathname} code=0`);
  }
  const writes = [
    ['POST', '/api/projects', { title: 'x' }],
    ['PATCH', '/api/projects/prj_zzzz_zzzzzz', { title: 'x' }],
    ['POST', '/api/snapshots', {}],
    ['PATCH', '/api/snapshots/snp_zzzz_zzzzzz', { name: 'x' }],
    ['DELETE', '/api/snapshots/snp_zzzz_zzzzzz'],
    ['POST', '/api/snapshots/autosave', {}],
    ['POST', '/api/snapshots/bulk-import', { items: [] }],
    ['POST', '/api/assets', { mime: 'image/png', data: PNG_B64 }],
    ['PATCH', '/api/assets/ast_zzzz_zzzzzz', { hidden: true }],
  ];
  for (const [m, pathname, json] of writes) {
    const r = await req(BASE_C, m, pathname, { json });
    eq(r.status, 200, `[只读] ${m} ${pathname} → HTTP 200`);
    eq(r.body && r.body.code, 10003, `[只读] ${m} ${pathname} → code=10003`);
    ok(r.body && typeof r.body.msg === 'string' && r.body.msg.indexOf('数据库只读') === 0,
      `[只读] ${m} ${pathname} → msg 以「数据库只读」开头`);
  }
  const staticIdx = await get(BASE_C, '/index.html');
  eq(staticIdx.status, 200, '[只读] 静态 index.html 仍 200');
}

/* ============================================================
 * D. 只读模式的「真实成因」：自检失败（不是测试钩子）
 *
 * C 段走的 WB_DB_FORCE_READONLY 只是快速旁路，它证明的是"写门禁本身有效"，
 * 并没有证明"自检失败 → 只读"这条真实链路。这里用 WB_DB_SELFCHECK=1 让 open() 真的
 * 跑 PRAGMA integrity_check，并事先把库 metadata 改坏（schema_version 写错版本），
 * 触发 checkpoint 之外的完整性疑点 —— 若将来有人把 `if (!sc.ok)` 写反，D 段会红。
 * ============================================================ */
const PORT_D = 8141;
const BASE_D = `http://127.0.0.1:${PORT_D}`;

async function phaseReadonlyBySelfCheck() {
  const roDir = path.join(WORK, 'd');
  fs.mkdirSync(roDir, { recursive: true });
  const dbFile = path.join(roDir, 'badge.db');

  /* 造一个「能 open、但 integrity_check 失败」的库：
   * 先在**本进程内**建库并灌足量数据让文件多页，再把**最后一页**写成垃圾。
   * 为什么不是随便破坏任意页：破坏 schema 所在页会让 open() 里的迁移直接抛
   * "database disk image is malformed" → 变成无数据库模式，测不到只读；
   * 破坏末尾页只影响 integrity_check 的全文件扫描，open() 仍成功——正是要验证的链路。
   * 注：这里不能起子进程做（沙箱下 piped stdio 会 EPERM），所以准备与清理都放在本进程。 */
  const dbMod = require('./server/ai/db');
  const prep = dbMod.open({ file: dbFile, backupDir: path.join(roDir, 'prep-backups') });
  const ins = prep.handle.prepare(
    'INSERT INTO patterns (id, sha256, svg_text, source, name, bytes, created_at) VALUES (?,?,?,?,?,?,?)');
  prep.tx(() => {
    for (let i = 0; i < 400; i++) {
      ins.run('pat_' + i, String(i).padStart(64, '0'), 'x'.repeat(200), 'local-upload', 'n' + i, 200, 't');
    }
  });
  prep.close();

  const size = fs.statSync(dbFile).size;
  ok(size > 4096 * 3, '[自检只读] 库文件已多页（' + size + ' 字节）');
  const fd = fs.openSync(dbFile, 'r+');
  fs.writeSync(fd, Buffer.alloc(4096, 0xbb), 0, 4096, size - 4096);
  fs.closeSync(fd);
  ok(fs.existsSync(dbFile), '[自检只读] 损坏库文件已生成');

  startServer(PORT_D, { WB_DB_FILE: dbFile, WB_DB_SELFCHECK: '1' });
  await waitUp(BASE_D);

  const h = await get(BASE_D, '/api/db/health');
  eq(h.status, 200, '[自检只读] health HTTP 200（可探测）');
  eq(h.body && h.body.data && h.body.data.readonly, true,
    '[自检只读] 自检失败 → health.data.readonly=true（不是靠测试钩子）');

  const w = await post(BASE_D, '/api/projects', { title: 'x' });
  eq(w.body && w.body.code, 10003, '[自检只读] 写路由 code=10003');
  ok(w.body && typeof w.body.msg === 'string' && w.body.msg.indexOf('数据库只读') === 0,
    '[自检只读] msg 以「数据库只读」开头（实际 ' + (w.body && w.body.msg) + '）');

  /* GET 列表仍要有确定响应（不能挂起），结构损坏时允许 5xx，但不许一直 pending */
  const g = await get(BASE_D, '/api/projects');
  ok(g.status === 200 || g.status === 500, '[自检只读] GET 列表有确定响应（实际 HTTP ' + g.status + '）');
}

/* ============================================================
 * 收尾
 * ============================================================ */
/* 单段失败不中断后续段（无库 / 只读两段必须各自被验证到） */
/* 生产数据目录快照：判据是「测试前后 server/data 完全没变」，而不是「目录不存在」。
 * 为什么改：用户自己会 node server/server.js 正常使用，目录原本就可能存在
 * （2026-12-08 实测：用户 19:59 启动过服务，目录里有他迁移进来的图）。
 * 若仍用「不存在」当判据，测试会把「用户正在用」误报成「测试违规」——
 * 那会逼着人去删用户的数据，比漏报更危险。 */
const PROD_DATA = path.join(ROOT, 'server', 'data');
function dataDirSnapshot() {
  const out = [];
  const walk = (dir, rel) => {
    let names = [];
    try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const d of names) {
      const r = rel ? rel + '/' + d.name : d.name;
      const abs = path.join(dir, d.name);
      if (d.isDirectory()) walk(abs, r);
      else { try { const st = fs.statSync(abs); out.push(r + ':' + st.size + ':' + st.mtimeMs); } catch (e) { out.push(r + ':?'); } }
    }
  };
  walk(PROD_DATA, '');
  return out.sort();
}
const PROD_BEFORE = dataDirSnapshot();
function dataDirChanged() {
  const after = dataDirSnapshot();
  const before = new Set(PROD_BEFORE);
  const now = new Set(after);
  return [...after.filter(x => !before.has(x)), ...PROD_BEFORE.filter(x => !now.has(x))];
}

async function phase(name, fn) {
  try {
    await fn();
  } catch (e) {
    fail++;
    console.error(`  ✗ 阶段 ${name} 中断：` + (e && e.message));
    console.error((e && e.stack) || '');
  }
}

(async () => {
  await phase('A 正常模式', phaseNormal);
  await phase('B 无数据库模式', phaseNoDb);
  await phase('C 只读模式', phaseReadonly);
  await phase('D 自检失败只读', phaseReadonlyBySelfCheck);

  killAll();
  await sleep(300);
  for (const c of children) ok(c.exitCode !== null || c.killed, '子进程已结束（端口释放）');

  ok(!(dataDirChanged() || []).length,
    '测试没有改动 server/data（生产目录）' + ((dataDirChanged() || []).length ? '：变了 ' + dataDirChanged().join(', ') : ''));

  console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
  /* 先摘掉 exit 钩子再 kill，避免 libuv 关闭期重复 kill */
  process.removeAllListeners('exit');
  process.exit(fail ? 1 : 0);
})().catch(e => {
  console.error('FAIL: ' + (e && e.stack));
  killAll();
  process.exit(1);
});
