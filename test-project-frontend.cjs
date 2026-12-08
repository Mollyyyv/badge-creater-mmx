#!/usr/bin/env node
'use strict';
/*
 * test-project-frontend.cjs — P3 前端降级 / 项目台账 / 自动存稿 / 图片缓存
 *
 * 运行：node --no-warnings test-project-frontend.cjs
 *
 * 与 test-ai-frontend.cjs 同一套做法：不做 jsdom，用 vm 原样装载
 * js/sha256.js + js/snapshot-doc.js + js/history-store.js + js/image-cache.js，
 * 用假的 dbClient / 定时器 / navigator.sendBeacon 验证真实代码路径。
 *
 * 覆盖：
 *   A. 项目台账：首启建默认项目、?project= 直达、saveSnapshot 必带 projectId
 *   B. 切换项目：先自动存稿、再拉目标项目 current 并 applyDoc
 *   C. 自动存稿：3000ms 防抖、多次提交合并一次、beacon / keepalive 两条传输
 *   D. 离线：pending 占位、逐字文案（spec-04 §4.5）
 *   E. 包导入导出 / 旧数据迁移只跑一次
 *   F. image-cache：64MB LRU + revokeObjectURL + 410 → null
 *   G. 静态接线：index.html 顶栏/脚本、main.js beforeunload + 文案
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = __dirname;
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
let pass = 0, fail = 0;
const fails = [];
const ok = (c, m) => { if (c) pass++; else { fail++; fails.push(m); console.error('  ✗ ' + m); } };
const eq = (a, b, m) => ok(a === b, m + '（期望 ' + JSON.stringify(b) + '，实际 ' + JSON.stringify(a) + '）');

/* ---------- 最小 DOM / 浏览器环境 ---------- */
function makeEl(tag) {
  const e = {
    tagName: String(tag).toUpperCase(), id: '', className: '', textContent: '', innerHTML: '',
    style: {}, dataset: {}, children: [], hidden: false, value: '', attrs: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    appendChild(c) { e.children.push(c); return c; },
    append(c) { e.children.push(c); },
    removeChild() {}, remove() {}, focus() {}, click() {},
    setAttribute(k, v) { e.attrs[k] = v; }, getAttribute(k) { return e.attrs[k] == null ? null : e.attrs[k]; },
    addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; },
  };
  return e;
}
const storage = new Map();
const toasts = [];
const downloads = [];
const beacons = [];
const revoked = [];
const warns = [];
let urlSeq = 0;

const sandbox = {
  console: { log() {}, warn(m) { warns.push(String(m)); }, error() {}, info() {}, debug() {} },
  document: {
    createElement: t => makeEl(t), createTextNode: t => ({ textContent: t }),
    getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
    body: makeEl('body'), addEventListener() {}, removeEventListener() {},
  },
  localStorage: {
    getItem: k => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: k => storage.delete(k),
    clear: () => storage.clear(),
  },
  location: { href: 'http://127.0.0.1:8080/', search: '', protocol: 'http:' },
  navigator: {
    userAgent: 'node-project-frontend',
    sendBeacon(url, blob) { beacons.push({ url, blob }); return true; },
  },
  setTimeout, clearTimeout, setInterval, clearInterval,
  encodeURIComponent, decodeURIComponent, isFinite, parseInt, parseFloat,
  Math, JSON, Date, Promise, Array, Object, String, Number, Error, Map, Set, Boolean, RegExp,
  URL: {
    createObjectURL(blob) { const u = 'blob:' + (++urlSeq); return u; },
    revokeObjectURL(u) { revoked.push(u); },
  },
  Blob: class Blob {
    constructor(parts, opts) {
      this.parts = parts || [];
      this.type = (opts && opts.type) || '';
      this.size = Buffer.byteLength(this.parts.join(''), 'utf8');
    }
  },
  FileReader: class FileReader {},
  btoa: s => Buffer.from(s, 'binary').toString('base64'),
  atob: s => Buffer.from(s, 'base64').toString('binary'),
  confirm: () => true, prompt: () => null, alert() {},
};
sandbox.window = sandbox;
sandbox.self = sandbox;
sandbox.globalThis = sandbox;
sandbox.Badge = {};
const ctx = vm.createContext(sandbox);
const run = rel => vm.runInContext(read(rel), ctx, { filename: rel, displayErrors: true });
['js/sha256.js', 'js/snapshot-doc.js', 'js/history-store.js', 'js/image-cache.js'].forEach(run);
const NS = sandbox.Badge;
const HS = NS.historyStore;
const SD = NS.snapshotDoc;
const IC = NS.imageCache;

const SVG_A = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>';
const sha = s => NS.sha256.hex(s);
function makeDoc(tag) {
  const doc = SD.createEmptyDoc();
  doc.patterns = [{
    id: 'pat-' + (tag || 'x'), name: 'a.svg', source: 'local-upload',
    svgSha256: sha(SVG_A), renderMode: 'auto',
    transform: { x: 0, y: 0, scale: 1, rotation: 0 }, visible: true,
    material: null, materialOverride: null, tex: null, matPriorityOverride: false,
    fill: { color: '#112233', fills: {}, auto: null }, regions: null, aiMeta: null, materialMeta: null,
  }];
  doc.assets = SD.collectAssets(doc);
  return doc;
}
const PATTERNS = [{ id: 'pat-x', name: 'a.svg', source: 'local-upload', svgText: SVG_A }];
const PROJ_A = {
  id: 'prj_a00000_000001', title: '项目甲', status: 'active', currentSnapshotId: 'snp_a1',
  current: { id: 'snp_a1', doc: makeDoc('a1'), patterns: PATTERNS },
  counts: { snapshots: 1, patterns: 1, generations: 0, assets: 0 },
};
const PROJ_B = {
  id: 'prj_b00000_000002', title: '项目乙', status: 'archived', currentSnapshotId: 'snp_b1',
  current: { id: 'snp_b1', doc: makeDoc('b1'), patterns: PATTERNS },
  counts: { snapshots: 1, patterns: 1, generations: 0, assets: 0 },
};

/* ---------- 假 dbClient（记录调用；handler 可覆盖任意路由） ---------- */
function makeDb(h) {
  const handlers = h || {};
  const db = {
    available: handlers.available !== false,
    calls: [],
    async get(p) {
      db.calls.push({ method: 'GET', path: p });
      if (handlers.get) { const r = handlers.get(p); if (r !== undefined) return r; }
      return { items: [], total: 0 };
    },
    async post(p, body, opts) {
      db.calls.push({ method: 'POST', path: p, body, opts: opts || {} });
      if (handlers.post) { const r = handlers.post(p, body, opts); if (r !== undefined) return r; }
      return { id: 'snp_mock_000001', projectId: body && body.projectId, name: body && body.name, kind: body && body.kind };
    },
    async patch(p, body) {
      db.calls.push({ method: 'PATCH', path: p, body });
      if (handlers.patch) return handlers.patch(p, body);
      return { id: p.split('/').pop(), warnings: [] };
    },
    async del(p) {
      db.calls.push({ method: 'DELETE', path: p });
      if (handlers.del) return handlers.del(p);
      return { deleted: true };
    },
    async uploadAsset() { throw new Error('not used'); },
    async flushPending() { return { sent: 0, failed: 0 }; },
    pendingCount() { return 0; },
    onChange() { return () => {}; },
  };
  return db;
}
const timers = [];
function setTimer(fn, ms) { const t = { fn, ms, cleared: false }; timers.push(t); return t; }
function clearTimer(t) { if (t) t.cleared = true; }

function initStore(db, extra) {
  const o = Object.assign({
    dbClient: db,
    storage: sandbox.localStorage,
    snapshotDoc: SD,
    sha256: NS.sha256,
    download: (filename, text) => { downloads.push({ filename, text }); return true; },
    now: () => Date.parse('2026-12-08T12:00:00.000Z'),
    setTimer, clearTimer,
    toast: (m, t) => toasts.push([m, t]),
    search: '',
  }, extra || {});
  storage.clear();
  toasts.length = 0;
  downloads.length = 0;
  beacons.length = 0;
  timers.length = 0;
  return HS.init(o);
}

/* ================================================================ */
(async () => {
  /* ---------- A. 项目台账 ---------- */
  ok(!!HS, 'history-store 挂载');
  ['switchProject', 'applySnapshot', 'importPackage', 'exportSnapshot', 'migrateLegacyOnce', 'isOffline',
    'ensureProject', 'listProjects', 'createProject', 'updateSnapshot', 'exportProjectPackage', 'autosaveNow',
    'noteHistoryCommit', 'beforeUnload'].forEach(k => ok(typeof HS[k] === 'function', 'HS.' + k + ' 是函数'));

  {
    const db = makeDb({
      get(p) {
        if (p.indexOf('/api/projects?') === 0) return { items: [], total: 0 };
        if (p === '/api/projects/prj_default_000001?include=current') return { id: 'prj_default_000001', title: '默认项目', status: 'active', current: null };
        return { items: [], total: 0 };
      },
      post(p, body) {
        if (p === '/api/projects') return { id: 'prj_default_000001', title: body.title, status: 'active', current: null, counts: {} };
        return undefined;
      },
    });
    initStore(db);
    const r = await HS.ensureProject({ createDefault: true });
    ok(r.ok === true, 'A1 ensureProject 成功');
    eq(HS.currentProjectId(), 'prj_default_000001', 'A1 首启建默认项目并设为当前项目');
    const created = db.calls.find(c => c.method === 'POST' && c.path === '/api/projects');
    ok(!!created && created.body.title === '默认项目', 'A1 默认项目标题 = 默认项目');
    ok(db.calls.some(c => c.method === 'GET' && c.path.indexOf('/api/projects/prj_default_000001?include=current') === 0),
      'A1 打开项目用 include=current（同时推进 last_opened_at）');

    const meta = await HS.saveSnapshot({ name: '手动', doc: makeDoc('s'), patterns: PATTERNS });
    const saveCall = db.calls.find(c => c.method === 'POST' && c.path === '/api/snapshots');
    ok(!!saveCall, 'A2 saveSnapshot POST /api/snapshots');
    eq(saveCall.body.projectId, 'prj_default_000001', 'A2 saveSnapshot 自动带上当前 projectId（P1 遗留修复）');
    ok(/^idem_/.test(saveCall.opts.idempotencyKey || ''), 'A2 自动带幂等键');
    ok(!!meta && meta.id, 'A2 返回 SnapshotMeta');
  }

  {
    const db = makeDb({
      get(p) {
        if (p.indexOf('/api/projects?') === 0) return { items: [PROJ_B, PROJ_A], total: 2 };
        if (p.indexOf('/api/projects/prj_b00000_000002') === 0) return PROJ_B;
        return { items: [], total: 0 };
      },
    });
    initStore(db, { search: '?project=prj_b00000_000002' });
    const r = await HS.ensureProject();
    eq(r.project.id, 'prj_b00000_000002', 'A3 ?project=<id> 直达该项目');
    ok(!db.calls.some(c => c.method === 'POST' && c.path === '/api/projects'), 'A3 有项目时不再新建默认项目');
  }

  {
    let listCalls = 0;
    const db = makeDb({
      get(p) {
        if (p.indexOf('/api/projects?') === 0) { listCalls++; return { items: [PROJ_A], total: 1 }; }
        if (p.indexOf('/api/projects/prj_a00000_000001') === 0) return PROJ_A;
        return { items: [], total: 0 };
      },
    });
    initStore(db);
    await HS.listProjects();
    await HS.listProjects();
    eq(listCalls, 2, 'A4 listProjects 每次重新拉取（顺序跟随 last_opened_at）');
  }

  /* ---------- B. 切换项目 ---------- */
  {
    const applied = [];
    const db = makeDb({
      get(p) {
        if (p.indexOf('/api/projects?') === 0) return { items: [PROJ_B, PROJ_A], total: 2 };
        if (p.indexOf('/api/projects/prj_a00000_000001') === 0) return PROJ_A;
        if (p.indexOf('/api/projects/prj_b00000_000002') === 0) return PROJ_B;
        return { items: [], total: 0 };
      },
      post(p, body) {
        if (p === '/api/snapshots/autosave') return { id: 'snp_auto_000001', projectId: body.projectId, kind: 'autosave' };
        return undefined;
      },
    });
    initStore(db, {
      captureDoc: () => makeDoc('switch'),
      getState: () => ({ patternItems: [{ id: 'pat-x', name: 'a.svg', source: 'local-upload', svgText: SVG_A }] }),
      applyDoc: (doc, opts) => { applied.push({ doc, opts }); return { ok: true, warnings: ['w'] }; },
    });
    await HS.ensureProject();   // current = A
    const before = db.calls.length;
    const r = await HS.switchProject('prj_b00000_000002');
    const seq = db.calls.slice(before).map(c => c.method + ' ' + c.path);
    ok(seq[0] === 'POST /api/snapshots/autosave', 'B1 切换前先自动存稿当前项目（顺序第一）');
    ok(seq.some(s => s.indexOf('GET /api/projects/prj_b00000_000002?include=current') === 0), 'B1 再拉目标项目 current');
    eq(r.ok, true, 'B1 switchProject ok');
    eq(HS.currentProjectId(), 'prj_b00000_000002', 'B1 当前项目切到 B');
    eq(applied.length, 1, 'B1 目标项目 current 被 applyDoc 还原');
    ok(applied[0].opts && applied[0].opts.source === 'project', 'B1 applyDoc source=project');
  }

  {
    const db = makeDb({
      get(p) {
        if (p.indexOf('/api/projects?') === 0) return { items: [PROJ_A], total: 1 };
        if (p.indexOf('/api/projects/prj_a00000_000001') === 0) return PROJ_A;
        return { items: [], total: 0 };
      },
    });
    initStore(db);
    await HS.ensureProject();
    const r = await HS.switchProject('prj_a00000_000001');
    eq(r.ok, true, 'B2 切到当前项目是 no-op 且 ok');
    ok(r.applied == null, 'B2 no-op 不重复还原');
  }

  /* ---------- C. 自动存稿 ---------- */
  {
    const db = makeDb({
      get(p) {
        if (p.indexOf('/api/projects?') === 0) return { items: [PROJ_A], total: 1 };
        if (p.indexOf('/api/projects/prj_a00000_000001') === 0) return PROJ_A;
        return { items: [], total: 0 };
      },
      post(p, body) { return { id: 'snp_auto_000002', projectId: body.projectId, kind: 'autosave' }; },
    });
    initStore(db, {
      captureDoc: () => makeDoc('debounce'),
      getState: () => ({ patternItems: [{ id: 'pat-x', name: 'a.svg', source: 'local-upload', svgText: SVG_A }] }),
    });
    await HS.ensureProject();
    for (let i = 0; i < 5; i++) HS.noteHistoryCommit();
    eq(timers.length, 5, 'C1 每次提交都重置防抖计时器（5 次）');
    eq(timers[0].ms, 3000, 'C1 防抖 3000ms');
    const live = timers.filter(t => !t.cleared);
    eq(live.length, 1, 'C1 只有最后一个计时器存活（连改 5 次 → 1 次存稿）');
    await live[0].fn();
    const autos = db.calls.filter(c => c.method === 'POST' && c.path === '/api/snapshots/autosave');
    eq(autos.length, 1, 'C1 合成 1 次自动存稿请求');
    eq(autos[0].body.kind, 'autosave', 'C1 kind=autosave');
    eq(autos[0].body.projectId, 'prj_a00000_000001', 'C1 自动存稿带 projectId');
    eq(autos[0].body.patterns[0].svgText, SVG_A, 'C1 自动存稿带图案原文');
  }

  {
    const db = makeDb({ get: p => (p.indexOf('/api/projects?') === 0 ? { items: [PROJ_A], total: 1 } : PROJ_A), post: (p, b) => ({ id: 'snp_auto_000003', projectId: b.projectId }) });
    initStore(db, {
      captureDoc: () => makeDoc('beacon'),
      getState: () => ({ patternItems: [{ id: 'pat-x', name: 'a.svg', source: 'local-upload', svgText: SVG_A }] }),
    });
    await HS.ensureProject();
    const r = await HS.autosaveNow({ beacon: true });
    eq(r.transport, 'beacon', 'C2 beforeunload 优先 sendBeacon');
    eq(beacons.length, 1, 'C2 sendBeacon 调用 1 次');
    eq(beacons[0].url, '/api/snapshots/autosave', 'C2 beacon 打到 /api/snapshots/autosave');
    const payload = JSON.parse(beacons[0].blob.parts.join(''));
    eq(payload.kind, 'autosave', 'C2 beacon 体 kind=autosave');
    eq(payload.projectId, 'prj_a00000_000001', 'C2 beacon 体带 projectId');
  }

  {
    const db = makeDb({ get: p => (p.indexOf('/api/projects?') === 0 ? { items: [PROJ_A], total: 1 } : PROJ_A) });
    initStore(db, {
      captureDoc: () => makeDoc('keepalive'),
      getState: () => ({ patternItems: [{ id: 'pat-x', name: 'a.svg', source: 'local-upload', svgText: SVG_A }] }),
    });
    await HS.ensureProject();
    sandbox.navigator.sendBeacon = null;
    const r = await HS.autosaveNow({ beacon: true });
    sandbox.navigator.sendBeacon = (url, blob) => { beacons.push({ url, blob }); return true; };
    eq(r.transport, 'keepalive', 'C2 无 sendBeacon 时回退 keepalive fetch');
    const call = db.calls.find(c => c.method === 'POST' && c.path === '/api/snapshots/autosave');
    ok(!!call && call.opts.keepalive === true, 'C2 回退请求带 keepalive:true');
  }

  /* ---------- C3. 自动存稿失败的留痕与返回（I5） ---------- */
  {
    const db = makeDb({ get: p => (p.indexOf('/api/projects?') === 0 ? { items: [PROJ_A], total: 1 } : PROJ_A) });
    initStore(db, {
      captureDoc: () => makeDoc('mismatch'),
      getState: () => ({ patternItems: [] }),   // 与 doc.patterns（1 条）不一致
    });
    await HS.ensureProject();
    warns.length = 0;
    const r = await HS.autosaveNow({ beacon: false });
    eq(r.ok, false, 'I5 图案数量与文档不一致 → ok=false');
    eq(r.reason, 'pattern-count', 'I5 reason=pattern-count（调用方可以据此提示）');
    ok(warns.some(w => /图案数量/.test(w)), 'I5 图案数量不一致必须 console.warn 留痕（不再静默跳过）');
    eq(db.calls.filter(c => c.method === 'POST' && c.path === '/api/snapshots/autosave').length, 0, 'I5 结构不一致时宁可不存也不写坏快照');
  }

  {
    const db = makeDb({ get: p => (p.indexOf('/api/projects?') === 0 ? { items: [PROJ_A], total: 1 } : PROJ_A) });
    initStore(db, {
      captureDoc: () => makeDoc('missing-svg'),
      getState: () => ({ patternItems: [{ id: 'pat-x', name: 'a.svg', source: 'local-upload' }] }),   // 缺 svgText
    });
    await HS.ensureProject();
    warns.length = 0;
    const r = await HS.autosaveNow({ beacon: false });
    eq(r.ok, false, 'I5 图案缺原文 → ok=false');
    eq(r.reason, 'missing-svg', 'I5 reason=missing-svg');
    ok(warns.some(w => /缺原文/.test(w)), 'I5 缺原文必须 console.warn 留痕');
  }

  {
    const db = makeDb({
      get: p => (p.indexOf('/api/projects?') === 0 ? { items: [PROJ_A], total: 1 } : PROJ_A),
      post: () => { throw Object.assign(new Error('boom'), { code: 10003 }); },
    });
    initStore(db, {
      captureDoc: () => makeDoc('bgfail'),
      getState: () => ({ patternItems: [{ id: 'pat-x', name: 'a.svg', source: 'local-upload', svgText: SVG_A }] }),
    });
    await HS.ensureProject();
    warns.length = 0;
    HS.noteHistoryCommit();
    const live = timers.filter(t => !t.cleared);
    eq(live.length, 1, 'I5 后台防抖计时器已挂');
    await live[0].fn();
    ok(warns.some(w => /后台自动存稿未成功/.test(w)), 'I5 防抖到点但没存上 → 后台留痕（reason=request-failed）');
    ok(warns.some(w => w.indexOf('request-failed') >= 0), 'I5 留痕里带具体 reason');
  }

  /* ---------- D. 离线 / 降级 ---------- */  {
    const db = makeDb({
      available: false,
      get: () => { throw Object.assign(new Error('offline'), { code: 'NETWORK' }); },
      post: () => { throw Object.assign(new Error('offline'), { code: 'NETWORK', queued: true }); },
    });
    initStore(db);
    eq(HS.isOffline(), true, 'D1 available=false → isOffline');
    const r = await HS.ensureProject({ createDefault: true });
    eq(r.ok, false, 'D1 离线时 ensureProject 不抛错（返回 ok:false）');
    const meta = await HS.saveSnapshot({ name: '离线一条', doc: makeDoc('off'), patterns: PATTERNS });
    ok(!!meta && meta.pending === true, 'D1 保存失败 → 返回 pending 占位');
    ok(/^local_/.test(meta.id), 'D1 pending id 以 local_ 开头');
    eq(toasts[toasts.length - 1][0], '服务端不可用，已暂存本地，恢复后自动补传', 'D1 保存失败文案逐字');
  }

  {
    const db = makeDb({
      post: () => { throw Object.assign(new Error('业务错误'), { code: 10008 }); },
    });
    initStore(db);
    let rejected = false;
    try { await HS.saveSnapshot({ name: 'x', doc: makeDoc('x'), patterns: PATTERNS }); } catch (e) { rejected = true; }
    ok(rejected, 'D2 非网络类错误不吞（10008 直接抛出）');
  }

  /* ---------- E. 导出 / 导入 / 迁移 ---------- */
  {
    const pkg = {
      format: 'badge.snapshot.pkg', version: 2, exportedAt: '2026-12-08T10:00:00.000Z',
      snapshot: { id: 'snp_a1', name: '基线', kind: 'manual', note: '', tags: [], createdAt: '' },
      doc: makeDoc('export'), patterns: [{ sha256: sha(SVG_A), name: 'a.svg', source: 'local-upload', svgText: SVG_A }],
      embeds: [],
    };
    const db = makeDb({ get: () => pkg });
    initStore(db);
    const r = await HS.exportSnapshot('snp_a1', { embed: true });
    eq(r.format, 'badge.snapshot.pkg', 'E1 exportSnapshot 取 v2 包');
    ok(db.calls[0].path.indexOf('/api/snapshots/snp_a1/export?embed=1') === 0, 'E1 带上 ?embed=1');
    eq(downloads.length, 1, 'E1 触发下载');
    ok(JSON.parse(downloads[0].text).format === 'badge.snapshot.pkg', 'E1 下载内容是快照包');
    ok(/\.json$/.test(downloads[0].filename), 'E1 文件名 .json');
  }

  {
    const pkg = {
      format: 'badge.snapshot.pkg', version: 2,
      snapshot: { name: '导入', kind: 'manual' }, doc: makeDoc('import'),
      patterns: [{ sha256: sha(SVG_A), name: 'a.svg', source: 'local-upload', svgText: SVG_A }], embeds: [],
    };
    const db = makeDb({
      get: p => (p.indexOf('/api/projects?') === 0 ? { items: [PROJ_A], total: 1 } : PROJ_A),
      post: p => (p === '/api/snapshots/import' ? { id: 'snp_import_000001', projectId: PROJ_A.id } : { id: 'snp_x' }),
    });
    initStore(db);
    await HS.ensureProject();
    const r = await HS.importPackage(pkg);
    eq(r.ok, 1, 'E2 importPackage 成功 1 条');
    const call = db.calls.find(c => c.method === 'POST' && c.path === '/api/snapshots/import');
    ok(!!call && call.body.format === 'badge.snapshot.pkg', 'E2 POST /api/snapshots/import 带 v2 包');
    eq(call.body.projectId, PROJ_A.id, 'E2 导入落到当前项目');
    ok(/^idem_/.test(call.opts.idempotencyKey || ''), 'E2 导入带幂等键');
  }

  {
    const lib = {
      format: 'badge.snapshotlib', version: 2,
      items: [
        { format: 'badge.snapshot.pkg', version: 2, snapshot: { name: 'a' }, doc: makeDoc('l1'), patterns: PATTERNS, embeds: [] },
        { format: 'badge.snapshot.pkg', version: 2, snapshot: { name: 'b' }, doc: makeDoc('l2'), patterns: PATTERNS, embeds: [] },
      ],
    };
    const db = makeDb({
      get: p => (p.indexOf('/api/projects?') === 0 ? { items: [PROJ_A], total: 1 } : PROJ_A),
      post: p => (p === '/api/snapshots/import' ? { id: 'snp_import_00000' + Math.random().toString(36).slice(2, 4) } : {}),
    });
    initStore(db);
    await HS.ensureProject();
    const r = await HS.importPackage(lib);
    eq(r.ok, 2, 'E3 snapshotlib 多条逐个导入');
    eq(db.calls.filter(c => c.path === '/api/snapshots/import').length, 2, 'E3 发 2 次 import');
  }

  {
    const db = makeDb();
    initStore(db);
    const r = await HS.importPackage({ nonsense: true });
    eq(r.ok, 0, 'E4 无法识别的包 → ok=0');
    eq(r.failed.length, 1, 'E4 failed 给出原因');
    eq(db.calls.length, 0, 'E4 不发请求');
  }

  {
    const legacy = [{
      id: 'legacy-1', name: '旧一', time: '2026-12-01 10:00:00',
      params: { mat: { key: 'gold' }, patternItems: [{ id: 'p1', name: 'a.svg', source: 'local-upload', svgText: SVG_A }], textLayers: [] },
    }];
    const db = makeDb({
      post: p => (p === '/api/snapshots/bulk-import' ? { ok: 1, failed: [] } : {}),
    });
    initStore(db);
    storage.set('badge.snapshots', JSON.stringify(legacy));
    const r1 = await HS.migrateLegacyOnce();
    eq(r1.migrated, 1, 'E5 migrateLegacyOnce 首次迁移 1 条');
    const r2 = await HS.migrateLegacyOnce();
    eq(r2.migrated, 0, 'E5 第二次不再重复迁移');
    ok(r2.skipped === true, 'E5 第二次 skipped');
  }

  /* ---------- F. image-cache ---------- */
  {
    eq(IC && IC.MAX_BYTES, 64 * 1024 * 1024, 'F1 默认上限 64MB');
    const urls = [];
    const fetches = [];
    const fakeFetch = (uri) => {
      fetches.push(uri);
      if (uri.indexOf('gone') >= 0) return Promise.resolve({ ok: false, status: 410, blob: () => Promise.resolve(null) });
      return Promise.resolve({ ok: true, status: 200, blob: () => Promise.resolve({ size: 100 }) });
    };
    IC.init({ fetch: fakeFetch, url: sandbox.URL, maxBytes: 1000 });
    const a1 = await IC.get('ast_a', '/api/assets/ast_a');
    ok(!!a1 && a1.fromCache === false, 'F1 首次 fetch（fromCache=false）');
    eq(fetches.length, 1, 'F1 只 fetch 1 次');
    const a2 = await IC.get('ast_a', '/api/assets/ast_a');
    ok(!!a2 && a2.fromCache === true, 'F1 二次命中缓存（fromCache=true）');
    eq(a2.blobUrl, a1.blobUrl, 'F1 同一个 blob URL');
    eq(fetches.length, 1, 'F1 缓存命中不再 fetch');

    IC.put('ast_b', { size: 600 });
    eq(revoked.length, 0, 'F2 未超上限不淘汰');
    IC.put('ast_c', { size: 600 });
    ok(revoked.length >= 1, 'F2 超上限淘汰最旧并 revokeObjectURL');
    ok(revoked.includes(a1.blobUrl) || revoked.includes('blob:1'), 'F2 淘汰的是最旧条目');
    IC.evictTo(0);
    ok(revoked.length >= 2, 'F2 evictTo(0) 清空并逐个 revoke');

    const gone = await IC.get('ast_gone', '/api/assets/ast_gone');
    eq(gone, null, 'F3 410 → null（调用方画「原图缺失」角标）');
  }

  /* ---------- G. 静态接线 + 逐字文案 ---------- */
  const html = read('index.html');
  const main = read('js/main.js');
  const uiSrc = read('js/ui.js');
  const css = read('css/style.css');
  ok(/id="project-select"/.test(html), 'G1 index.html 顶栏有 #project-select');
  ok(/id="btn-new-project"/.test(html), 'G1 index.html 有「+ 新建」#btn-new-project');
  ok(/id="conn-badge"/.test(html), 'G1 index.html 有连接角标 #conn-badge');
  ok(/id="btn-export-project"/.test(html), 'G1 index.html 有「导出快照包」');
  ok(/id="snap-tag-filter"/.test(html), 'G1 快照面板有标签筛选 #snap-tag-filter');
  const iCache = html.indexOf('js/image-cache.js');
  const iMain = html.indexOf('js/main.js');
  ok(iCache > 0 && iMain > 0 && iCache < iMain, 'G1 image-cache.js 在 main.js 之前加载');
  ok(/\['imageCache'/.test(main), 'G1 moduleSpec 校验 imageCache');
  ok(/beforeunload/.test(main) && /autosaveNow/.test(main), 'G1 main.js 接 beforeunload → autosaveNow');
  ok(/project-select/.test(uiSrc), 'G1 ui.js 渲染项目选择器');
  ok(/setConnState/.test(uiSrc), 'G1 ui.js 有 setConnState');
  ok(/snapVirtual/.test(uiSrc) || /virtual/.test(uiSrc), 'G1 ui.js 有快照虚拟滚动');
  ok(/snap-group|snap-group-head/.test(uiSrc), 'G1 ui.js 有置顶/手动/自动存稿分组');
  ok(/data-snap-id/.test(uiSrc), 'G1 快照卡保留 data-snap-id');
  ok(/\.conn-badge/.test(css), 'G1 CSS 有连接角标样式');
  ok(/\.snap-menu/.test(css), 'G1 CSS 有卡片菜单样式');

  /* 逐字文案：单一真源 = NS.historyStore.MESSAGES（spec-04 §4.5） */
  const MSG = HS.MESSAGES;
  ok(!!MSG, 'G2 history-store 导出 MESSAGES 文案表');
  eq(MSG.offlineBadge, '离线·本地暂存', 'G2 离线角标逐字');
  eq(MSG.offlinePanel, '服务端不可用 · 只读缓存', 'G2 离线面板条逐字');
  eq(MSG.saveFail, '服务端不可用，已暂存本地，恢复后自动补传', 'G2 保存失败逐字');
  eq(MSG.synced(3), '已同步 3 条', 'G2 补传成功逐字');
  eq(MSG.migrated(2), '已迁移 2 条旧快照', 'G2 迁移提示逐字');
  eq(MSG.spaceWarn, '磁盘空间不足，本张图片仅保留 15 分钟', 'G2 空间不足逐字');
  eq(MSG.imageMissing, '原图缺失', 'G2 原图缺失逐字');
  eq(MSG.deleteConfirm('基线'), '删除快照「基线」？此操作不可撤销，建议先导出。', 'G2 删除确认逐字');
  eq(MSG.clearConfirm, '清空全部快照不可恢复。请输入「清空」确认', 'G2 清空确认逐字');
  eq(MSG.exported(2, 2), '已导出 2 条快照', 'G2 完整导出文案逐字');
  eq(MSG.exported(200, 253), '已导出 200 / 253 条快照（超出单包上限，请分批）', 'G2 部分导出文案逐字（不把部分说成完整）');
  ok(/NS\.historyStore\.MESSAGES|MESSAGES\./.test(main), 'G2 main.js 使用统一文案表');

  console.log('\n通过 ' + pass + ' 项，失败 ' + fail + ' 项');
  if (fail) { fails.forEach(f => console.error('  - ' + f)); process.exit(1); }
  if (pass < 55) { console.error('断言数不足 55（实际 ' + pass + '）'); process.exit(1); }
  process.exit(0);
})().catch(e => {
  console.error('[project-frontend] 崩溃：', e && (e.stack || e.message));
  process.exit(1);
});
