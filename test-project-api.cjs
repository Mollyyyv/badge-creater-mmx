#!/usr/bin/env node
'use strict';

/* 生产数据目录守卫：判据是「测试前后 server/data 未变化」，而不是「目录不存在」——
 * 用户自己启动过服务后该目录本来就在，用「不存在」当判据会误报并诱导删真实数据。 */
const guard = require('./test-lib/prod-data-guard.cjs');
const PROD_BEFORE = guard.snapshot();
/*
 * test-project-api.cjs — P3 项目台账 / 自动存稿 / 导入导出（服务端 + HTTP）
 *
 * 运行：node --no-warnings test-project-api.cjs
 *
 * 一个真实 server/server.js 子进程（端口 8143，WB_DB_FILE 落在 .tmp/）覆盖：
 *   A. 项目 CRUD / last_opened_at / include=current / 切换语义
 *   B. 自动存稿：同 (project_id, doc_hash) 去重、保留最近 30 条、手动快照不被清理
 *   C. 快照包 v2：单条导出 / export-all / import 往返 doc 逐字节相等 / 50MB 上限 413
 *
 * 守卫：真实 server/data 不得存在；断言数下限 + 退出哨兵；不 spawnSync。
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
const TMP = path.join(ROOT, '.tmp');
const WORK = path.join(TMP, 'project-api-' + Date.now().toString(36));
const DB_DIR = path.join(WORK, 'db');
fs.mkdirSync(DB_DIR, { recursive: true });

let pass = 0, fail = 0;
const fails = [];
const ok = (c, m) => { if (c) pass++; else { fail++; fails.push(m); console.error('  ✗ ' + m); } };
const eq = (a, b, m) => ok(a === b, `${m}（期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}）`);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const sha = s => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

/* ---------- 子进程 ---------- */
let child = null;
function start() {
  child = spawn(process.execPath, ['--no-warnings', 'server/server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: '8143',
      HOST: '127.0.0.1',
      WB_DB_FILE: path.join(DB_DIR, 'badge.db'),
      AI_PROVIDER: 'mock',
      AI_DAILY_LIMIT: '50',
      AI_QUOTA_FILE: path.join(WORK, 'quota.json'),
      AI_CACHE_DIR: path.join(WORK, 'cache'),
      AI_PREFS_FILE: path.join(WORK, 'prefs.json'),
      DOUBAO_API_KEY: '',
      /* 测试钩子：把单包上限压到 4KB，才能低成本复现 413（生产默认 50MB） */
      WB_PKG_MAX_BYTES: '4096',
    },
    stdio: 'ignore',
  });
}
function kill() { try { if (child) child.kill('SIGKILL'); } catch (e) { /* 已退出 */ } }
process.on('exit', code => {
  kill();
  if (code === 0 && pass < 30) {
    console.error('[project-api] 断言数异常（' + pass + ' < 30），判失败');
    process.exitCode = 1;
  }
});
process.on('SIGINT', () => { kill(); process.exit(130); });
process.on('SIGTERM', () => { kill(); process.exit(143); });

const BASE = 'http://127.0.0.1:8143';
async function waitUp() {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(BASE + '/api/ai/status');
      if (r.ok) return;
    } catch (e) { /* 等 */ }
    await sleep(150);
  }
  throw new Error('后端未就绪');
}

function req(method, pathname, opts) {
  const o = opts || {};
  const headers = Object.assign({}, o.headers || {});
  let body;
  if (o.json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(o.json); }
  return fetch(BASE + pathname, { method, headers, body }).then(async r => {
    const buf = Buffer.from(await r.arrayBuffer());
    let parsed = null;
    try { parsed = JSON.parse(buf.toString('utf8')); } catch (e) { parsed = null; }
    return { status: r.status, body: parsed, buf };
  });
}
const get = (p, o) => req('GET', p, o);
const post = (p, json, headers) => req('POST', p, { json, headers: headers || {} });
const patch = (p, json) => req('PATCH', p, { json });
const del = p => req('DELETE', p);

/* ---------- 夹具 ---------- */
const SVG_A = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="#111"/></svg>';
const SVG_B = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect x="1" y="1" width="8" height="8" fill="#222"/></svg>';

function makeDoc(tag) {
  return {
    docVersion: 2,
    mat: { key: 'gold', specular: 1, metallic: 0.9, roughness: 0.2, shininess: 32 },
    base: { enabled: true, shape: 'hex', borderWidth: 60, borderMaterial: 'gold', fillColor: [0.5, 0.38, 0.84] },
    clipMode: 'solid',
    textLayers: [],
    patterns: [{
      id: 'pat-' + tag,
      name: '图案-' + tag + '.svg',
      source: 'local-upload',
      svgSha256: sha(SVG_A),
      transform: { x: 0, y: 0, scale: 1, rotation: 0 },
      visible: true,
      fill: { color: '#aabbcc', fills: {}, auto: null },
      aiMeta: null,
      materialMeta: null,
    }],
    assets: [],
    __tag: tag,
  };
}
function makePatterns() {
  return [{ id: 'pat-x', name: '图案.svg', source: 'local-upload', svgText: SVG_A }];
}
function snapBody(projectId, extra) {
  const tag = (extra && extra.tag) || 'x';
  const doc = makeDoc(tag);
  return Object.assign({ projectId, name: '快照-' + tag, kind: 'manual', origin: 'web', doc, patterns: makePatterns() }, extra || {});
}
function autoBody(projectId, tag) {
  const doc = makeDoc(tag);
  return { projectId, name: '自动存稿', kind: 'autosave', origin: 'web', doc, patterns: makePatterns() };
}

(async () => {
  start();
  await waitUp();

  /* ================================================================
   * A. 项目台账
   * ================================================================ */
  const h = await get('/api/db/health');
  eq(h.status, 200, 'A0 health 200');
  eq(h.body && h.body.code, 0, 'A0 health code=0');

  const p0 = await get('/api/projects?status=all');
  eq(p0.status, 200, 'A1 GET /api/projects 200');
  eq(p0.body.data.total, 0, 'A1 干净库没有项目（首启建默认项目是前端职责）');

  const pa = await post('/api/projects', { title: '项目甲' });
  eq(pa.status, 200, 'A2 POST /api/projects 200');
  eq(pa.body.data.title, '项目甲', 'A2 标题写入');
  ok(/^prj_/.test(pa.body.data.id), 'A2 id 前缀 prj_');
  const prjA = pa.body.data.id;
  ok(pa.body.data.counts && typeof pa.body.data.counts.snapshots === 'number', 'A2 counts.snapshots 数字');
  eq(pa.body.data.currentSnapshotId, null, 'A2 新项目 currentSnapshotId=null');

  await sleep(10);
  const pb = await post('/api/projects', { title: '项目乙' });
  const prjB = pb.body.data.id;
  const list1 = await get('/api/projects?status=all');
  eq(list1.body.data.items[0].id, prjB, 'A3 列表按 last_opened_at 倒序（新建在前）');

  /* 打开 A = 推进 last_opened_at，列表顺序必须跟着变 */
  await sleep(10);
  const openedA = await get('/api/projects/' + prjA + '?include=current');
  eq(openedA.status, 200, 'A4 GET /api/projects/:id?include=current 200');
  eq(openedA.body.data.id, prjA, 'A4 返回目标项目');
  eq(openedA.body.data.current, null, 'A4 空项目 include=current 返回 null');
  const list2 = await get('/api/projects?status=all');
  eq(list2.body.data.items[0].id, prjA, 'A4 last_opened_at 推进后 A 排到最前');

  const miss = await get('/api/projects/prj_00000000_000000');
  eq(miss.status, 404, 'A5 不存在的项目 404');

  const renamed = await patch('/api/projects/' + prjA, { title: '项目甲（改名）' });
  eq(renamed.status, 200, 'A6 PATCH 项目 200');
  eq(renamed.body.data.title, '项目甲（改名）', 'A6 项目改名生效');

  const badStat = await patch('/api/projects/' + prjA, { status: 'nope' });
  eq(badStat.status, 400, 'A7 非法 status → 400');

  /* ================================================================
   * B. 快照 + 自动存稿
   * ================================================================ */
  const s1 = await post('/api/snapshots', snapBody(prjA, { tag: 'base' }));
  eq(s1.status, 200, 'B1 POST /api/snapshots 200');
  const snapA1 = s1.body.data.id;
  eq(s1.body.data.projectId, prjA, 'B1 快照带 projectId');
  eq(s1.body.data.origin, 'web', 'B1 origin=web');
  const afterA = await get('/api/projects/' + prjA + '?include=current');
  eq(afterA.body.data.currentSnapshotId, snapA1, 'B1 项目 current_snapshot_id 指向新快照');
  ok(afterA.body.data.current && afterA.body.data.current.doc, 'B1 include=current 带回 doc');
  eq(JSON.stringify(afterA.body.data.current.doc), JSON.stringify(makeDoc('base')), 'B1 current doc 与写入逐字节相等');

  /* 自动存稿去重：(project_id, doc_hash) 相同 → 返回既有记录 */
  const au1 = await post('/api/snapshots/autosave', autoBody(prjA, 'same'));
  eq(au1.status, 200, 'B2 POST /api/snapshots/autosave 200');
  const auId = au1.body.data.id;
  eq(au1.body.data.kind, 'autosave', 'B2 kind=autosave');
  const au2 = await post('/api/snapshots/autosave', autoBody(prjA, 'same'));
  eq(au2.body.data.id, auId, 'B2 同 doc_hash 自动存稿去重（返回既有 id）');
  const auList = await get('/api/snapshots?kind=autosave&projectId=' + prjA + '&limit=200');
  eq(auList.body.data.total, 1, 'B2 去重后自动存稿只有 1 条');

  /* 保留最近 30 条：写 33 条不同 doc 的自动存稿 */
  for (let i = 0; i < 33; i++) {
    const r = await post('/api/snapshots/autosave', autoBody(prjA, 'auto-' + i));
    if (r.status !== 200) { ok(false, 'B3 第 ' + i + ' 条自动存稿写入失败'); break; }
  }
  const auAfter = await get('/api/snapshots?kind=autosave&projectId=' + prjA + '&limit=200');
  eq(auAfter.body.data.total, 30, 'B3 自动存稿只保留最近 30 条');
  const manualList = await get('/api/snapshots?kind=manual&projectId=' + prjA + '&limit=200');
  eq(manualList.body.data.total, 1, 'B3 手动快照不被自动清理');

  /* 每条自动存稿都在同一项目里，且没有散落的「未命名项目」 */
  const projAll = await get('/api/projects?status=all');
  eq(projAll.body.data.total, 2, 'B4 自动存稿没有新建额外项目（仍是 2 个项目）');

  /* 手动快照 PATCH：改名 / 备注 / 标签 / 置顶 */
  const patched = await patch('/api/snapshots/' + snapA1, {
    name: '基线', note: '首版', tags: ['基线', 'v1'], pinned: true,
  });
  eq(patched.status, 200, 'B5 PATCH 快照 200');
  eq(patched.body.data.name, '基线', 'B5 改名生效');
  eq(patched.body.data.note, '首版', 'B5 备注生效');
  eq(patched.body.data.pinned, true, 'B5 置顶生效');
  ok(JSON.stringify(patched.body.data.tags) === JSON.stringify(['基线', 'v1']), 'B5 标签生效');

  const listPinned = await get('/api/snapshots?projectId=' + prjA + '&limit=200');
  eq(listPinned.body.data.items[0].id, snapA1, 'B5 置顶快照排最前');

  /* 项目 B 的快照与 A 隔离 */
  const sB = await post('/api/snapshots', snapBody(prjB, { tag: 'b' }));
  const snapB1 = sB.body.data.id;
  const listA = await get('/api/snapshots?projectId=' + prjA + '&limit=200');
  ok(listA.body.data.items.every(x => x.projectId === prjA), 'B6 按 projectId 过滤（A 里没有 B 的快照）');
  eq((await get('/api/snapshots/' + snapB1 + '?include=doc')).body.data.projectId, prjB, 'B6 B 的快照属于 B');

  /* ================================================================
   * C. 导出 / 导入（badge.snapshot.pkg v2）
   * ================================================================ */
  const exp = await get('/api/snapshots/' + snapA1 + '/export');
  eq(exp.status, 200, 'C1 单条导出 200');
  const pkg = exp.body && exp.body.data;
  eq(pkg && pkg.format, 'badge.snapshot.pkg', 'C1 format=badge.snapshot.pkg');
  eq(pkg && pkg.version, 2, 'C1 version=2');
  ok(!!pkg && !!pkg.snapshot && pkg.snapshot.name === '基线', 'C1 snapshot 元信息');
  ok(!!pkg && Array.isArray(pkg.patterns) && pkg.patterns.length === 1, 'C1 patterns[] 1 条');
  eq(pkg && pkg.patterns[0].svgText, SVG_A, 'C1 patterns[].svgText 原文齐全');
  ok(!!pkg && Array.isArray(pkg.embeds) && pkg.embeds.length === 0, 'C1 默认不内嵌图片（embeds=[]）');
  const docJsonBefore = JSON.stringify(pkg && pkg.doc);
  eq(docJsonBefore, JSON.stringify(makeDoc('base')), 'C1 导出 doc 逐字节等于写入');

  const expMiss = await get('/api/snapshots/snp_00000000_000000/export');
  eq(expMiss.status, 404, 'C2 导出不存在快照 → 404');

  const all = await get('/api/snapshots/export-all?projectId=' + prjA);
  eq(all.status, 200, 'C3 GET /api/snapshots/export-all 200（路由顺序优先于 /:id）');
  const lib = all.body && all.body.data;
  eq(lib && lib.format, 'badge.snapshotlib', 'C3 format=badge.snapshotlib');
  eq(lib && lib.version, 2, 'C3 version=2');
  ok(!!lib && Array.isArray(lib.items) && lib.items.length >= 1, 'C3 items 非空');
  ok(!!lib && lib.items.every(x => x.format === 'badge.snapshot.pkg' && x.patterns), 'C3 每条都是 v2 快照包');
  eq(lib && lib.total, lib && lib.items.length, 'C3 export-all 带 total（本案例未截断）');
  eq(lib && lib.truncated, false, 'C3 未截断时 truncated=false（UI 据此区分完整/部分备份）');

  /* 导入：doc 逐字节相等 + 图案原文齐全 */
  const imported = await post('/api/snapshots/import', Object.assign({ projectId: prjA }, pkg));
  eq(imported.status, 200, 'C4 导入 200');
  ok(imported.body.data && /^snp_/.test(imported.body.data.id), 'C4 返回新 SnapshotMeta');
  ok(imported.body.data.id !== snapA1, 'C4 导入生成新快照 id');
  eq(imported.body.data.projectId, prjA, 'C4 导入落在目标项目');
  eq(JSON.stringify(imported.body.data.doc), docJsonBefore, 'C4 导入 doc 与导出 doc 逐字节相等');
  eq(imported.body.data.patterns[0].svgText, SVG_A, 'C4 导入图案原文齐全');

  const badFmt = await post('/api/snapshots/import', { projectId: prjA, format: 'nope', version: 2, doc: makeDoc('x'), patterns: makePatterns() });
  eq(badFmt.status, 422, 'C5 非 badge.snapshot.pkg → 422');
  const badVer = await post('/api/snapshots/import', Object.assign({ projectId: prjA }, pkg, { version: 3 }));
  eq(badVer.status, 422, 'C5 包版本 > 2 → 422');
  const noPat = await post('/api/snapshots/import', Object.assign({ projectId: prjA }, pkg, { patterns: [] }));
  eq(noPat.status, 422, 'C5 patterns 数量与 doc 不一致 → 422');

  /* embeds：?embed=1 内嵌图片，超过单包上限 → 413 */
  const assetBuf = Buffer.alloc(8192, 7);
  const up = await post('/api/assets', { mime: 'image/png', data: assetBuf.toString('base64'), name: 'a.png' });
  eq(up.status, 200, 'C6 上传素材 200');
  const assetId = up.body.data.id;
  const docEmbed = makeDoc('embed');
  docEmbed.assets = [{ assetId, role: 'pattern-source' }];
  const sEmbed = await post('/api/snapshots', { projectId: prjA, name: '带图', kind: 'manual', origin: 'web', doc: docEmbed, patterns: makePatterns() });
  eq(sEmbed.status, 200, 'C6 带 assets 引用的快照保存 200');
  const snapEmbed = sEmbed.body.data.id;
  const small = await get('/api/snapshots/' + snapEmbed + '/export');
  eq(small.status, 200, 'C6 不内嵌时包体正常（200）');
  const big = await get('/api/snapshots/' + snapEmbed + '/export?embed=1');
  eq(big.status, 413, 'C6 ?embed=1 超过单包上限 → 413');

  /* 删除 */
  const delB = await del('/api/snapshots/' + snapB1);
  eq(delB.status, 200, 'C7 DELETE 快照 200');
  eq((await get('/api/snapshots/' + snapB1)).status, 404, 'C7 删后 GET 404');
  eq((await del('/api/snapshots/' + snapB1)).status, 404, 'C7 再删 404');

  /* 守卫：真实 data 目录不得被创建 */
  guard.assertUnchanged(PROD_BEFORE, ok, '测试没有改动 server/data（生产目录）');

  console.log('\n通过 ' + pass + ' 项，失败 ' + fail + ' 项');
  kill();
  if (fail) { fails.forEach(f => console.error('  - ' + f)); process.exit(1); }
  if (pass < 30) { console.error('断言数不足 30（实际 ' + pass + '）'); process.exit(1); }
  process.exit(0);
})().catch(e => {
  console.error('[project-api] 崩溃：', e && (e.stack || e.message));
  kill();
  process.exit(1);
});
