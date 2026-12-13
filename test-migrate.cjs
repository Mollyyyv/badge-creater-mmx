#!/usr/bin/env node
'use strict';
/*
 * test-migrate.cjs — js/history-store.js：旧快照迁移 + 快照库前端降级
 *
 * 硬要求（spec-02 §3.5 / 本卡要求 8）：
 *   启动后若存在 localStorage['badge.snapshots'] 且未写 'badge.snapshots.migrated'：
 *     ① 先自动导出 JSON 备份（{version:1, snapshots}）；
 *     ② 逐条 POST /api/snapshots/bulk-import（items:[单条]，legacyId 幂等）；
 *     ③ 全部成功才写标记；失败条目留在 localStorage，下次启动重试。
 *
 * 另外覆盖 history-store 的其余出口（list/save/apply/delete/export/import），
 * 因为 main.js 的快照 handlers 全部走它（要求 5）。
 *
 * 运行：node --no-warnings test-migrate.cjs
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = __dirname;
let pass = 0;
let fail = 0;
const fails = [];
const ok = (c, m) => { if (c) pass++; else { fail++; fails.push(m); console.error('  \u2717 ' + m); } };
const eq = (a, b, m) => ok(a === b, m + '（期望 ' + JSON.stringify(b) + '，实际 ' + JSON.stringify(a) + '）');
const includes = (arr, s, m) => ok(Array.isArray(arr) && arr.some(x => String(x).indexOf(s) >= 0), m);

function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

function makeSandbox() {
  const store = new Map();
  const sandbox = {
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    localStorage: {
      getItem: k => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: k => store.delete(k),
      clear: () => store.clear(),
    },
    setTimeout, clearTimeout, setInterval, clearInterval,
    Math, JSON, Date, Promise, Array, Object, String, Number, Error, Map, Set,
    URLSearchParams,
    document: { createElement: () => ({ style: {}, setAttribute() {}, appendChild() {}, remove() {}, click() {} }), body: { appendChild() {} } },
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.Badge = {};
  vm.createContext(sandbox);
  ['js/sha256.js', 'js/snapshot-doc.js', 'js/history-store.js'].forEach(f => {
    vm.runInContext(read(f), sandbox, { filename: f, displayErrors: true });
  });
  sandbox._store = store;
  sandbox._events = [];
  return sandbox;
}

const sandbox = makeSandbox();
const NS = sandbox.Badge;
const SD = NS.snapshotDoc;
const HS = NS.historyStore;
const sha = s => NS.sha256.hex(s);
ok(!!HS, 'history-store.js 挂载 NS.historyStore');
['init', 'listSnapshots', 'saveSnapshot', 'applySnapshot', 'deleteSnapshot', 'clearSnapshots',
  'exportSnapshots', 'importSnapshots', 'migrateLegacy', 'isOffline', 'getSnapshot',
].forEach((k, i) => ok(typeof HS[k] === 'function', 'HS.' + k + ' 是函数（' + (i + 1) + '/' + 11 + '）'));

/* ---------- 假 dbClient ---------- */
function makeDb(opts) {
  const o = opts || {};
  const calls = [];
  let seq = 0;
  const db = {
    available: o.available !== false,
    calls,
    async get(path) {
      calls.push({ method: 'GET', path });
      sandbox._events.push('GET ' + path);
      if (o.get) return o.get(path);
      return { items: [], total: 0 };
    },
    async post(p, body, opt) {
      calls.push({ method: 'POST', path: p, body, idempotencyKey: opt && opt.idempotencyKey });
      sandbox._events.push('POST ' + p);
      if (o.post) return o.post(p, body, opt);
      seq++;
      const name = (body && body.name) || '快照';
      return { id: 'snp_' + seq, projectId: 'prj_1', name, kind: (body && body.kind) || 'manual', warnings: [] };
    },
    async patch(p, body, opt) { calls.push({ method: 'PATCH', path: p, body }); return {}; },
    async del(p) { calls.push({ method: 'DELETE', path: p }); return { deleted: true }; },
    async uploadAsset() { throw new Error('not used'); },
    async flushPending() { return { sent: 0, failed: 0 }; },
    pendingCount() { return 0; },
    onChange() { return () => {}; },
  };
  return db;
}
const downloads = [];
function download(filename, text) {
  downloads.push({ filename, text });
  sandbox._events.push('DOWNLOAD ' + filename);
}

function initStore(db, extra) {
  return HS.init(Object.assign({
    dbClient: db,
    storage: sandbox.localStorage,
    snapshotDoc: SD,
    sha256: NS.sha256,
    download,
    now: () => Date.parse('2026-12-08T12:00:00.000Z'),
  }, extra || {}));
}

/* 旧 localStorage 快照（含 thumb dataURL 与状态对象 fill.color） */
const svg1 = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0L9 9Z" fill="#111"/></svg>';
const svg2 = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="#222"/></svg>';
function legacyList() {
  return [
    {
      id: 'legacy-1', name: '旧快照一', time: '2026-12-01 10:00:00',
      thumb: 'data:image/jpeg;base64,AAAA',
      params: {
        mat: { key: 'gold' },
        patternItems: [{
          id: 'pat-old-1', name: '甲.svg', source: 'local-upload', svgText: svg1,
          fill: { color: { mode: 'solid', color: '#112233' } },
        }],
        textLayers: [],
      },
    },
    {
      id: 'legacy-2', name: '旧快照二', time: '2026-12-02 11:30:00',
      params: {
        mat: { key: 'silver' },
        patternItems: [{ id: 'pat-old-2', name: '乙.svg', source: 'ai-generate', svgText: svg2 }],
        textLayers: [],
      },
    },
  ];
}

(async () => {
  /* ================================================================
   * 1. 无旧数据 / 标记 / 损坏数据
   * ================================================================ */
  {
    const db = makeDb();
    initStore(db);
    const r = await HS.migrateLegacy();
    eq(r.skipped, true, '1-1 无旧数据 → skipped');
    eq(r.reason, 'no-legacy', '1-2 reason=no-legacy');
    eq(db.calls.length, 0, '1-3 不发任何请求');
    eq(HS.isOffline(), false, '1-4 db.available=true → isOffline=false');
    eq(downloads.length, 0, '1-5 不下载备份');
  }

  {
    sandbox.localStorage.setItem('badge.snapshots', '{bad json');
    const db = makeDb();
    initStore(db);
    const r = await HS.migrateLegacy();
    eq(r.skipped, true, '1-6 损坏 JSON → skipped');
    eq(r.reason, 'broken', '1-7 reason=broken');
    eq(sandbox.localStorage.getItem('badge.snapshots.broken'), '{bad json', '1-8 原串备份到 badge.snapshots.broken');
    eq(sandbox.localStorage.getItem('badge.snapshots'), null, '1-9 损坏键不再阻塞后续启动（已移走）');
    eq(db.calls.length, 0, '1-10 损坏数据不发请求');
    sandbox.localStorage.removeItem('badge.snapshots.broken');
  }

  {
    sandbox.localStorage.setItem('badge.snapshots', '[]');
    const db = makeDb();
    initStore(db);
    const r = await HS.migrateLegacy();
    eq(r.migrated, 0, '1-11 空数组 → 0 条');
    eq(downloads.length, 0, '1-12 空数组不下载备份');
    ok(!!sandbox.localStorage.getItem('badge.snapshots.migrated'), '1-13 空数组视为全部成功 → 写标记');
    sandbox.localStorage.clear();
  }

  {
    const db = makeDb({ available: false });
    sandbox.localStorage.setItem('badge.snapshots', JSON.stringify(legacyList()));
    initStore(db);
    const r = await HS.migrateLegacy();
    eq(r.skipped, true, '1-14 离线 → skipped');
    eq(r.reason, 'offline', '1-15 reason=offline');
    eq(db.calls.length, 0, '1-16 离线不 POST 不入队');
    eq(downloads.length, 0, '1-17 离线不下载备份');
    sandbox.localStorage.clear();
  }

  /* ================================================================
   * 2. 两条全部成功：先备份 → 逐条 bulk-import → 写标记 → 归档
   * ================================================================ */
  {
    const raw = JSON.stringify(legacyList());
    sandbox.localStorage.setItem('badge.snapshots', raw);
    const db = makeDb();
    initStore(db);
    sandbox._events.length = 0;
    const r = await HS.migrateLegacy();

    eq(r.migrated, 2, '2-1 迁移 2 条');
    eq(r.total, 2, '2-2 total=2');
    deepEq(r.failed, [], '2-3 failed=[]');
    eq(downloads.length, 1, '2-4 恰好自动导出 1 份备份');
    ok(/^徽章快照库-迁移前-/.test(downloads[0].filename), '2-5 备份文件名「徽章快照库-迁移前-…json」');
    ok(/\.json$/.test(downloads[0].filename), '2-6 备份是 .json');
    const backup = JSON.parse(downloads[0].text);
    eq(backup.version, 1, '2-7 备份保留旧 {version:1} 格式');
    eq(backup.snapshots.length, 2, '2-8 备份含 2 条原始快照');
    eq(backup.snapshots[0].params.patternItems[0].svgText, svg1, '2-9 备份保留图案原文');

    /* 备份必须先于任何 POST */
    eq(sandbox._events[0] && sandbox._events[0].indexOf('DOWNLOAD 徽章快照库-迁移前-'), 0,
      '2-10 备份动作发生在第一次 POST 之前');
    eq(sandbox._events[1] && sandbox._events[1], 'POST /api/snapshots/bulk-import', '2-11 随后开始逐条导入');
    const calls = db.calls;
    eq(calls.length, 2, '2-12 逐条 POST（2 次）');
    eq(calls[0].path, '/api/snapshots/bulk-import', '2-13 POST 路径 bulk-import');
    eq(calls[0].body.items.length, 1, '2-14 每次只带 1 条 item（逐条）');
    eq(calls[0].body.items[0].legacyId, 'legacy-1', '2-15 legacyId 幂等键 = 旧 id');
    eq(calls[1].body.items[0].legacyId, 'legacy-2', '2-16 第二条 legacyId 正确');

    const item = calls[0].body.items[0];
    eq(item.doc.patterns.length, 1, '2-17 item.doc.patterns 从 patternItems 提取');
    ok(/^[0-9a-f]{64}$/.test(item.doc.patterns[0].svgSha256), '2-18 doc.patterns[].svgSha256 64 hex');
    eq(item.doc.patterns[0].svgSha256, sha(svg1), '2-19 sha 与原文一致');
    eq(item.patterns[0].svgText, svg1, '2-20 patterns[].svgText 原文带上');
    eq(item.patterns[0].sha256, sha(svg1), '2-21 patterns[].sha256 = 复算值');
    eq(item.doc.patterns[0].fill.color, '#112233', '2-22 fill.color 状态对象已归一');
    eq(item.doc.textMatOn, true, '2-23 缺 textMatOn → 默认 true（v1 升级）');
    ok(!!item.doc.textShadow && !!item.doc.lightAnim, '2-24 缺 textShadow/lightAnim → 默认值');
    eq(item.thumb, 'data:image/jpeg;base64,AAAA', '2-25 legacy thumb 原样带上（legacy_thumb）');
    eq(item.thumbDataUrl, 'data:image/jpeg;base64,AAAA', '2-26 dataURL 同时交给服务端写 thumbs/');
    eq(item.name, '旧快照一', '2-27 快照名保留');
    eq(item.time, '2026-12-01 10:00:00', '2-28 created_at 用旧 time');

    ok(!!sandbox.localStorage.getItem('badge.snapshots.migrated'), '2-29 全部成功 → 写 migrated 标记');
    ok(/^2026-12-08T/.test(sandbox.localStorage.getItem('badge.snapshots.migrated')), '2-30 标记是 ISO 时间');
    eq(sandbox.localStorage.getItem('badge.snapshots'), null, '2-31 原键已移除');
    eq(sandbox.localStorage.getItem('badge.snapshots.archived'), raw, '2-32 原串归档到 .archived（不删除）');

    /* 再次启动：不再重复迁移 */
    const before = db.calls.length;
    const r2 = await HS.migrateLegacy();
    eq(r2.skipped, true, '2-33 已迁移 → skipped');
    eq(r2.reason, 'migrated', '2-34 reason=migrated');
    eq(db.calls.length, before, '2-35 不再发请求（幂等）');
    eq(downloads.length, 1, '2-36 不再重复下载备份');
    sandbox.localStorage.clear();
    downloads.length = 0;
  }

  /* ================================================================
   * 3. 部分失败：失败条目留在 localStorage，下次只重试失败条目
   * ================================================================ */
  {
    const raw = JSON.stringify(legacyList());
    sandbox.localStorage.setItem('badge.snapshots', raw);
    let round = 0;
    let failSecond = true;
    const db = makeDb({
      post(p, body) {
        round++;
        const id = body.items[0].legacyId;
        if (failSecond && id === 'legacy-2') {
          return { ok: 0, failed: [{ legacyId: id, reason: '图案原文缺失' }] };
        }
        return { ok: 1, failed: [] };
      },
    });
    initStore(db);
    const r = await HS.migrateLegacy();
    eq(r.migrated, 1, '3-1 第一条成功');
    eq(r.failed.length, 1, '3-2 一条失败');
    eq(r.failed[0].legacyId, 'legacy-2', '3-3 失败条目 legacyId 正确');
    includes(r.failed.map(f => f.reason), '图案原文缺失', '3-4 失败原因透传');
    eq(sandbox.localStorage.getItem('badge.snapshots.migrated'), null, '3-5 有失败 → 不写标记');
    const left = JSON.parse(sandbox.localStorage.getItem('badge.snapshots'));
    eq(left.length, 1, '3-6 成功条目已移除，只剩失败条目');
    eq(left[0].id, 'legacy-2', '3-7 留下的是失败条目');
    eq(left[0].params.patternItems[0].svgText, svg2, '3-8 失败条目原始数据完整（可重试）');
    eq(sandbox.localStorage.getItem('badge.snapshots.archived'), null, '3-9 失败时不归档');
    eq(downloads.length, 1, '3-10 仍有迁移前备份');

    /* 下一轮：只发失败的那一条 */
    const before = db.calls.length;
    failSecond = false;
    const r2 = await HS.migrateLegacy();
    eq(r2.migrated, 1, '3-11 重试成功 1 条');
    eq(db.calls.length - before, 1, '3-12 只重试失败条目（不发成功过的那条）');
    eq(db.calls[db.calls.length - 1].body.items[0].legacyId, 'legacy-2', '3-13 重试 legacy-2');
    ok(!!sandbox.localStorage.getItem('badge.snapshots.migrated'), '3-14 全部成功后才写标记');
    eq(sandbox.localStorage.getItem('badge.snapshots'), null, '3-15 全部完成后旧键移除');
    sandbox.localStorage.clear();
    downloads.length = 0;
  }

  /* ================================================================
   * 4. 条目本身无法升级（没有 params）→ failed 保留，不阻塞其它条目
   * ================================================================ */
  {
    const list = legacyList();
    list.push({ id: 'legacy-bad', name: '坏条目' });   // 没有 params
    sandbox.localStorage.setItem('badge.snapshots', JSON.stringify(list));
    const db = makeDb();
    initStore(db);
    const r = await HS.migrateLegacy();
    eq(r.migrated, 2, '4-1 好的 2 条仍迁移');
    eq(r.failed.length, 1, '4-2 坏条目计入 failed');
    eq(r.failed[0].legacyId, 'legacy-bad', '4-3 坏条目 legacyId');
    const left = JSON.parse(sandbox.localStorage.getItem('badge.snapshots'));
    eq(left.length, 1, '4-4 坏条目留在 localStorage');
    eq(left[0].id, 'legacy-bad', '4-5 留下的是坏条目');
    sandbox.localStorage.clear();
    downloads.length = 0;
  }

  /* ================================================================
   * 5. 其余出口：list / save / apply / delete / export / import
   * ================================================================ */
  {
    const db = makeDb({ get: p => ({ items: [{ id: 'snp_1', name: 'A' }], total: 1 }) });
    initStore(db);
    const r = await HS.listSnapshots({ projectId: 'prj_1', limit: 20 });
    eq(r.total, 1, '5-1 listSnapshots 返回 total');
    eq(r.items[0].id, 'snp_1', '5-2 listSnapshots 返回 items');
    ok(db.calls[0].path.indexOf('/api/snapshots?') === 0, '5-3 GET /api/snapshots');
    ok(db.calls[0].path.indexOf('projectId=prj_1') >= 0, '5-4 带上 projectId');
  }

  {
    const db = makeDb();
    initStore(db);
    const doc = SD.createEmptyDoc();
    doc.patterns = [{
      id: 'p1', name: 'a.svg', source: 'local-upload', svgSha256: sha(svg1), renderMode: 'auto',
      transform: { x: 0, y: 0, scale: 1, rotation: 0 }, visible: true, material: null,
      materialOverride: null, tex: null, matPriorityOverride: false,
      fill: { color: '#112233', fills: {}, auto: null }, regions: null, aiMeta: null, materialMeta: null,
    }];
    const meta = await HS.saveSnapshot({
      name: '手动一', doc, patterns: [{ id: 'p1', name: 'a.svg', source: 'local-upload', svgText: svg1 }],
      thumbDataUrl: 'data:image/jpeg;base64,BBBB', projectId: 'prj_1',
    });
    const call = db.calls[0];
    eq(call.path, '/api/snapshots', '5-5 saveSnapshot POST /api/snapshots');
    eq(call.body.kind, 'manual', '5-6 kind=manual');
    eq(call.body.origin, 'web', '5-7 origin=web');
    eq(call.body.projectId, 'prj_1', '5-8 projectId 透传');
    eq(call.body.doc.patterns.length, 1, '5-9 doc 透传');
    eq(call.body.patterns[0].svgText, svg1, '5-10 patterns[].svgText 透传');
    eq(call.body.thumbDataUrl, 'data:image/jpeg;base64,BBBB', '5-11 thumbDataUrl 透传');
    ok(/^idem_/.test(call.idempotencyKey || ''), '5-12 自动带 idempotencyKey');
    ok(!!meta && meta.id, '5-13 返回 SnapshotMeta');
  }

  {
    const db = makeDb({ get: () => ({ id: 'snp_9', doc: { docVersion: 2, patterns: [] }, patterns: [{ svgText: svg1 }] }) });
    initStore(db);
    const full = await HS.applySnapshot('snp_9');
    ok(!!full && !!full.doc, '5-14 applySnapshot 返回 doc');
    eq(db.calls[0].path, '/api/snapshots/snp_9?include=doc', '5-15 apply 取 include=doc');
    eq(full.patterns[0].svgText, svg1, '5-16 返回图案原文');
    await HS.deleteSnapshot('snp_9');
    eq(db.calls[db.calls.length - 1].path, '/api/snapshots/snp_9', '5-17 deleteSnapshot DELETE 路径');
  }

  /* 导出全部：badge.snapshotlib v2 */
  {
    const docs = {
      snp_1: { doc: SD.upgradeDoc({ patterns: [{ id: 'p1', svgText: svg1 }] }).doc, patterns: [{ sha256: sha(svg1), name: 'a.svg', source: 'local-upload', svgText: svg1 }], name: '一', kind: 'manual', createdAt: '2026-12-08T10:00:00Z', tags: [], note: '', summary: { patternCount: 1 } },
      snp_2: { doc: SD.upgradeDoc({ patterns: [{ id: 'p2', svgText: svg2 }] }).doc, patterns: [{ sha256: sha(svg2), name: 'b.svg', source: 'ai-generate', svgText: svg2 }], name: '二', kind: 'manual', createdAt: '2026-12-08T11:00:00Z', tags: [], note: '', summary: { patternCount: 1 } },
    };
    const db = makeDb({
      get(p) {
        if (p.indexOf('/api/snapshots?') === 0) {
          return { items: Object.keys(docs).map(id => ({ id, name: docs[id].name })), total: 2 };
        }
        const id = p.split('/')[3].split('?')[0];
        return Object.assign({ id }, docs[id]);
      },
    });
    initStore(db);
    const r = await HS.exportSnapshots('prj_1');
    eq(r.count, 2, '5-18 exportSnapshots 导出 2 条');
    eq(downloads.length, 1, '5-19 触发 1 次下载');
    const lib = JSON.parse(downloads[0].text);
    eq(lib.format, 'badge.snapshotlib', '5-20 format=badge.snapshotlib');
    eq(lib.version, 2, '5-21 version=2');
    eq(lib.items.length, 2, '5-22 items 2 条');
    ok(!!lib.items[0].doc && lib.items[0].doc.docVersion === 2, '5-23 每条含 doc');
    eq(lib.items[0].patterns[0].svgText, svg1, '5-24 每条含 patterns[].svgText');
    ok(/\.json$/.test(downloads[0].filename), '5-25 导出文件名 .json');
    downloads.length = 0;
  }

  /* I2：后端只给 200 条但 total 更大 → 导出必须如实报告「部分」，不能当完整备份 */
  {
    const d1 = { doc: SD.upgradeDoc({ patterns: [] }).doc, patterns: [], name: '一', kind: 'manual', createdAt: '2026-12-08T10:00:00Z', tags: [], note: '', summary: {} };
    const db = makeDb({
      get(p) {
        if (p.indexOf('/api/snapshots?') === 0) {
          return { items: [{ id: 'snp_1', name: '一' }, { id: 'snp_2', name: '二' }], total: 253 };
        }
        const id = p.split('/')[3].split('?')[0];
        return Object.assign({ id }, d1, { name: id });
      },
    });
    initStore(db);
    const r = await HS.exportSnapshots('prj_1');
    eq(r.count, 2, 'I2 只拿到 2 条');
    eq(r.total, 253, 'I2 返回 total=253（服务端全量）');
    eq(r.truncated, true, 'I2 truncated=true（这是部分备份）');
    const data = JSON.parse(downloads[0].text);
    eq(data.total, 253, 'I2 下载文件里也带 total');
    eq(data.truncated, true, 'I2 下载文件里也带 truncated');
    downloads.length = 0;
  }

  /* 导入：兼容旧 {version:1, snapshots} 与 v2 包 */
  {
    const db = makeDb();
    initStore(db);
    const legacyJson = JSON.stringify({ version: 1, snapshots: legacyList() });
    const r = await HS.importSnapshots(JSON.parse(legacyJson));
    eq(r.imported, 2, '5-26 旧格式导入 2 条');
    eq(db.calls.filter(c => c.method === 'POST').length, 2, '5-27 逐条 POST /api/snapshots');
    eq(db.calls[0].body.patterns[0].svgText, svg1, '5-28 导入带上图案原文');
    ok(/^[0-9a-f]{64}$/.test(db.calls[0].body.doc.patterns[0].svgSha256), '5-29 导入 doc 已升级');

    const db2 = makeDb();
    initStore(db2);
    const pkg = {
      format: 'badge.snapshotlib', version: 2, items: [{
        snapshot: { name: '包内快照', kind: 'manual', tags: ['a'] },
        doc: SD.upgradeDoc({ patterns: [{ id: 'p1', svgText: svg1 }] }).doc,
        patterns: [{ sha256: sha(svg1), name: 'a.svg', source: 'local-upload', svgText: svg1 }],
      }],
    };
    const r2 = await HS.importSnapshots(pkg);
    eq(r2.imported, 1, '5-30 v2 包导入 1 条');
    eq(db2.calls[0].body.name, '包内快照', '5-31 包内名称保留');

    const db3 = makeDb();
    initStore(db3);
    const r3 = await HS.importSnapshots({ nonsense: true });
    eq(r3.imported, 0, '5-32 非法导入 0 条');
    ok(r3.failed.length > 0, '5-33 非法导入给出失败原因');
    ok(db3.calls.length === 0, '5-34 非法导入不发请求');
  }

  /* 断言下限哨兵 */
  const MIN = 12;
  process.on('exit', code => {
    if (pass + fail < MIN) {
      console.error('\n[migrate] 测试未跑完：仅 ' + (pass + fail) + ' 项断言（下限 ' + MIN + '）');
      process.exitCode = 1;
    } else if (fail) process.exitCode = code || 1;
  });

  console.log('\n通过 ' + pass + ' 项，失败 ' + fail + ' 项');
  process.exit(fail ? 1 : 0);
})().catch(e => {
  console.error('FAIL: ' + (e && e.stack));
  process.exit(1);
});

function deepEq(a, b, m) { ok(JSON.stringify(a) === JSON.stringify(b), m + '（实际 ' + JSON.stringify(a) + '）'); }
