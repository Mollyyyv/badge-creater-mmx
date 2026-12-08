/*!
 * test-db-repo.cjs — 仓储层（项目 / 快照 / 图案 / 素材 / 幂等）（P0-2）
 * 运行：node --no-warnings test-db-repo.cjs
 * 覆盖：项目 CRUD + 乐观锁、createSnapshot 六步 + sha256 图案去重、autosave 同 hash 幂等、
 *       pruneAutosaves、getSnapshot 文档与图案顺序、listSnapshots 过滤/搜索/分页、
 *       putAsset 六步（去重 / 落盘 / 缺失惰性标记 / 上限）、withIdempotency、安全守卫。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let dbmod;
try {
  dbmod = require('./server/ai/db/index.js');
} catch (e) {
  console.error('FAIL: server/ai/db/index.js 未实现 — ' + (e && e.code) + ' ' + (e && e.message));
  process.exit(1);
}
try {
  require('node:sqlite');
} catch (e) {
  console.error('FAIL: 当前 Node 无 node:sqlite（需 ≥ 22.5）');
  process.exit(1);
}

const ROOT = __dirname;
const BASE = path.join(ROOT, '.tmp');
fs.mkdirSync(BASE, { recursive: true });
/* 防呆：默认库路径指向真实 server/data/badge.db；本测试一律用 .tmp 下的临时库 */
process.env.WB_DB_FILE = path.join(BASE, 'wb-db-file-guard-' + Date.now().toString(36) + '.db');

const stamp = Date.now().toString(36);
const workDir = path.join(BASE, 'repo-' + stamp);
const dbFile = path.join(workDir, 'badge.db');

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗ ' + m); } };
const eq = (a, b, m) => ok(a === b, `${m}（期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}）`);
const throwsCode = (fn, code, m) => {
  try { fn(); ok(false, m + '（未抛错）'); } catch (e) {
    ok(e && e.code === code && typeof e.msg === 'string' && typeof e.http === 'number',
      `${m}（期望 code=${code} 且含 msg/http，实际 ${JSON.stringify(e && { code: e.code, msg: e.msg, http: e.http })}）`);
  }
};
const sha = s => crypto.createHash('sha256').update(s).digest('hex');

let repoMod;
try {
  repoMod = require('./server/ai/db/repo.js');
} catch (e) {
  console.error('FAIL: server/ai/db/repo.js 未实现 — ' + (e && e.code) + ' ' + (e && e.message));
  process.exit(1);
}
let docMod;
try {
  docMod = require('./server/ai/db/doc.js');
} catch (e) {
  console.error('FAIL: server/ai/db/doc.js 未实现 — ' + (e && e.code) + ' ' + (e && e.message));
  process.exit(1);
}

let db;
try {
  db = dbmod.open({ file: dbFile });
} catch (e) {
  console.error('FAIL: open() 抛错 — ' + (e && e.message));
  process.exit(1);
}
const handle = db.handle;
const q1 = (sql, ...a) => handle.prepare(sql).get(...a);
const all = (sql, ...a) => handle.prepare(sql).all(...a);

/* ---------- 0. 工厂形状 ---------- */
ok(typeof repoMod.createRepo === 'function', 'repo.js 导出 createRepo');
const repo = repoMod.createRepo(db);
ok(repo && typeof repo === 'object', 'createRepo(db) 返回对象');
for (const fn of ['createProject', 'getProject', 'listProjects', 'updateProject', 'createSnapshot',
  'getSnapshot', 'listSnapshots', 'patchSnapshot', 'deleteSnapshot', 'pruneAutosaves', 'upsertPattern',
  'putAsset', 'getAsset', 'setAsset', 'setAssetHidden', 'listAssets', 'diskStats', 'withIdempotency', 'audit']) {
  eq(typeof repo[fn], 'function', 'createRepo 暴露 ' + fn);
}
for (const fn of ['createInvocation', 'finishInvocation', 'createGeneration', 'listGenerations',
  'historySummary', 'appendPrefsEvent']) {
  eq(typeof repo[fn], 'undefined', '本卡不实现 ' + fn);
}

/* ---------- doc.js 最小版 ---------- */
const emptyDoc = {
  docVersion: 2,
  mat: { key: 'gold', specular: 1, metallic: 0.5, roughness: 0.3, shininess: 20 },
  tex: { type: 1, scope: 0, density: 10, depth: 2.2, blur: 0.35, angle: 30, falloff: 0.7 },
  layers: { chamferWidth: 1, chamferHeight: 1, chamferFalloff: 1, reliefHeight: 1, reliefSoft: 1, baseHeight: 1, depthScale: 1 },
  light: { px: -0.35, py: -0.35, intensity: 1.4, color: [1, 1, 1], ambient: 0.4, fill: 0.5 },
  base: { enabled: false, shape: 'circle', borderWidth: 60, borderMaterial: 'gold', fillColor: [0.5, 0.38, 0.84] },
  patterns: [],
  activePatternId: null,
  patternGroupTransform: { x: 0, y: 0, scale: 1, rotation: 0 },
  baseTransform: { x: 0, y: 0, scale: 1.2, rotation: 0 },
  layerMode: 'pattern',
  baseVisible: true, unlit: false, baseDebug: 0,
  clipMode: 'solid',
  lineArt: { enabled: true, boost: 1, relief: 0.35 },
  renderMode: 'auto',
  textLayers: [],
  textVisible: true,
  textMatOn: true,
  textShadow: { on: true, maxDist: 48, alpha: 0.55, color: [0.45, 0.45, 0.45], offsetX: 0, offsetY: 0 },
  lightAnim: { on: false, speedDegPerSec: 36, seconds: 3, fps: 24, elevation: 0 },
  assets: [],
  camera: null,
};
const docWith = (extra) => Object.assign({}, emptyDoc, extra);
const mkDoc = (n) => docWith({
  patterns: Array.from({ length: n }, (_, i) => ({ id: 'pat-' + i, name: 'p' + i, source: 'local-upload', svgSha256: sha('svg' + i) })),
});

eq(docMod.docHash(JSON.stringify(emptyDoc)), sha(JSON.stringify(emptyDoc)), 'docHash = sha256(json)');
const sm = docMod.summarize(emptyDoc);
eq(sm.materialKey, 'gold', 'summarize.materialKey');
eq(sm.baseShape, 'off', 'summarize.baseShape（base 关闭 = off）');
eq(sm.clipMode, 'solid', 'summarize.clipMode');
eq(sm.patternCount, 0, 'summarize.patternCount');
eq(sm.textCount, 0, 'summarize.textCount');
eq(sm.boxCount, 0, 'summarize.boxCount');
eq(sm.sizeBytes, Buffer.byteLength(JSON.stringify(emptyDoc)), 'summarize.sizeBytes');
/* P0-4 起 doc.js 就是 js/snapshot-doc.js 的薄壳（双端同源唯一实现）：
 * P0-2 当时断言"不实现 upgradeDoc"是占位，这里升级为契约断言——文档升级函数必须真的在。 */
eq(typeof docMod.upgradeDoc, 'function', 'doc.js 提供 upgradeDoc（P0-4 同源薄壳）');
eq(docMod.VOID, 2, 'doc.js 的 VOID === 2（SnapshotDocV2）');
const sm2 = docMod.summarize(docWith({
  base: Object.assign({}, emptyDoc.base, { enabled: true, shape: 'shield' }),
  patterns: [{}, {}],
  textLayers: [{ boxes: [{}, {}] }, { boxes: [{}] }, {}],
}));
eq(sm2.baseShape, 'shield', 'summarize.baseShape（base 开启取 shape）');
eq(sm2.patternCount, 2, 'summarize.patternCount=2');
eq(sm2.textCount, 3, 'summarize.textCount=3');
eq(sm2.boxCount, 3, 'summarize.boxCount 累加 boxes');
eq(docMod.summarize(null).patternCount, 0, 'summarize(null) 不抛错');
eq(docMod.summarize({}).materialKey, '', 'summarize({}).materialKey 为空串');

/* ---------- 1. 项目 CRUD ---------- */
const p1 = repo.createProject();
ok(/^prj_[a-z0-9]+_[a-z0-9]{6}$/.test(p1.id), 'createProject id 格式');
ok(/^未命名项目 \d+$/.test(p1.title), 'createProject 默认标题「未命名项目 N」实际 ' + p1.title);
eq(p1.status, 'active', '默认 status=active');
eq(p1.docVersion, 2, '默认 docVersion=2');
eq(p1.currentSnapshotId, null, '默认 currentSnapshotId=null');
eq(p1.thumbUri, null, '默认 thumbUri=null');
ok(p1.createdAt === p1.updatedAt && p1.createdAt === p1.lastOpenedAt, '默认三个时间一致');
ok(/^\d{4}-\d{2}-\d{2}T/.test(p1.createdAt) && p1.createdAt.endsWith('Z'), 'createdAt 为 UTC ISO');
ok(p1.counts && typeof p1.counts === 'object', '返回 counts 对象');
eq(p1.counts.snapshots, 0, 'counts.snapshots=0');
eq(p1.counts.patterns, 0, 'counts.patterns=0');
eq(p1.counts.generations, 0, 'counts.generations=0');
eq(p1.counts.assets, 0, 'counts.assets=0');
eq(q1('SELECT rev FROM projects WHERE id=?', p1.id).rev, 1, 'rev 初始为 1（不进 Project 投影）');
eq(p1.rev, undefined, 'Project 投影不含 rev');

const pLong = repo.createProject({ title: 'x'.repeat(200) });
eq(pLong.title.length, 80, 'title 超长截断到 80');
const pTrim = repo.createProject({ title: '  前后空白  ' });
eq(pTrim.title, '前后空白', 'title 去首尾空白');
const pBlank = repo.createProject({ title: '   ' });
ok(/^未命名项目 \d+$/.test(pBlank.title), 'title 全空白 → 未命名项目 N');
ok(pBlank.title !== p1.title, '未命名项目 N 递增 (' + p1.title + ' → ' + pBlank.title + ')');

/* 列表顺序：last_opened_at DESC（同一毫秒时以 rowid 倒序保证新项目在前） */
const lp = repo.listProjects();
eq(lp.total, 4, 'listProjects.total=4');
eq(lp.items.length, 4, 'listProjects.items 长度=4');
eq(lp.items[0].id, pBlank.id, 'listProjects 最新项目在最前');
eq(lp.items[3].id, p1.id, 'listProjects 最早项目在最后');
const lpLim = repo.listProjects({ limit: 2, offset: 1 });
eq(lpLim.items.length, 2, 'listProjects limit=2');
eq(lpLim.total, 4, 'listProjects 分页时 total 仍为全量');
eq(lpLim.items[0].id, lp.items[1].id, 'listProjects offset 生效');

const got = repo.getProject(p1.id);
eq(got.id, p1.id, 'getProject 命中');
eq(repo.getProject('prj_zzzzzz_abcdef'), null, 'getProject 不存在 → null');
eq(repo.getProject('../x'), null, 'getProject 非法 id → null');
eq(repo.getProject(null), null, 'getProject(null) → null');

/* ---------- 2. updateProject 乐观锁 ---------- */
throwsCode(() => repo.updateProject(p1.id, { title: 'T', expectedRev: 99 }), 10007, 'updateProject 旧 rev → 10007');
eq(repo.getProject(p1.id).title, p1.title, '乐观锁失败不改数据');
const upd = repo.updateProject(p1.id, { title: '  新标题  ', expectedRev: 1 });
eq(upd.title, '新标题', 'updateProject 改标题并去空白');
eq(q1('SELECT rev FROM projects WHERE id=?', p1.id).rev, 2, 'updateProject 成功后 rev=2');
ok(upd.updatedAt >= upd.createdAt, 'updateProject 刷新 updatedAt');
repo.updateProject(p1.id, { status: 'archived' });
eq(repo.getProject(p1.id).status, 'archived', 'updateProject 改 status');
eq(q1('SELECT rev FROM projects WHERE id=?', p1.id).rev, 3, '无 expectedRev 也自增 rev');
eq(repo.listProjects({ status: 'active' }).total, 3, 'listProjects status=active 过滤');
eq(repo.listProjects({ status: 'archived' }).total, 1, 'listProjects status=archived 过滤');
eq(repo.listProjects({ status: 'all' }).total, 4, 'listProjects status=all');
throwsCode(() => repo.updateProject(p1.id, { status: 'bogus' }), 10002, 'updateProject 非法 status → 10002');
throwsCode(() => repo.updateProject('nope', { title: 'x' }), 10004, 'updateProject 不存在 → 10004');
throwsCode(() => repo.updateProject(p1.id, { title: '' }), 10002, 'updateProject 空标题 → 10002');

/* ---------- 3. createSnapshot ---------- */
const SVG_A = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="10"/></svg>';
const SVG_B = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>';
const patterns3 = [
  { id: 'pat-x', name: 'B', source: 'local-upload', svgText: SVG_B },
  { id: 'pat-y', name: 'A', source: 'local-upload', svgText: SVG_A },
  { id: 'pat-z', name: 'A2', source: 'ai-generate', svgText: SVG_A },
];
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const thumbDataUrl = 'data:image/png;base64,' + PNG.toString('base64');

const prjA = repo.createProject({ title: '项目A' });
const snap1 = repo.createSnapshot({ projectId: prjA.id, name: '快照 1', kind: 'manual', origin: 'web', doc: mkDoc(3), patterns: patterns3, thumbDataUrl });
ok(/^snp_[a-z0-9]+_[a-z0-9]{6}$/.test(snap1.id), 'createSnapshot id 格式');
eq(snap1.projectId, prjA.id, 'SnapshotMeta.projectId');
eq(snap1.name, '快照 1', 'SnapshotMeta.name');
eq(snap1.kind, 'manual', 'SnapshotMeta.kind');
eq(snap1.origin, 'web', 'SnapshotMeta.origin');
eq(snap1.docVersion, 2, 'SnapshotMeta.docVersion=2');
eq(snap1.pinned, false, 'SnapshotMeta.pinned=false');
eq(snap1.note, '', 'SnapshotMeta.note 默认空串');
ok(Array.isArray(snap1.tags) && snap1.tags.length === 0, 'SnapshotMeta.tags 默认 []');
eq(snap1.summary.patternCount, 3, 'SnapshotMeta.summary 写入时生成');
ok(snap1.doc, 'SnapshotMeta.doc 带上 doc');
eq(snap1.doc.patterns.length, 3, 'SnapshotMeta.doc 原样返回');
ok(snap1.thumbUri && snap1.thumbUri.indexOf('/api/assets/thumb/') === 0, 'thumbUri 为 /api/assets/thumb/<name>');
const thumbFile = snap1.thumbUri.replace('/api/assets/thumb/', '');
ok(fs.existsSync(path.join(workDir, 'thumbs', thumbFile)), '缩略图写入 thumbs/');
ok(thumbFile.indexOf('snap_' + snap1.id) === 0, '缩略图文件名以 snap_<id> 开头（' + thumbFile + '）');
ok(fs.readFileSync(path.join(workDir, 'thumbs', thumbFile)).equals(PNG), '缩略图内容与 base64 解码一致');

/* 六步：snapshot_patterns(z 顺序) / patterns 去重 / doc_hash / summary / current_snapshot_id */
const sp1 = all('SELECT z, pattern_id FROM snapshot_patterns WHERE snapshot_id=? ORDER BY z', snap1.id);
eq(sp1.length, 3, 'snapshot_patterns 行数 = 图案入参数');
eq(sp1.map(r => r.z).join(','), '0,1,2', 'snapshot_patterns.z = 数组下标');
const patRows = all('SELECT id, sha256, svg_text, source, name, bytes FROM patterns');
eq(patRows.filter(r => r.sha256 === sha(SVG_A)).length, 1, '同一 SVG 在 patterns 中只存一份');
eq(patRows.filter(r => r.sha256 === sha(SVG_B)).length, 1, '不同 SVG 各一份');
eq(patRows.length, 2, 'patterns 总计 2 行（3 个图案，其中 2 个同 SVG）');
const rowSnap1 = q1('SELECT doc_hash, doc_json, doc_bytes, summary_json, thumb_file FROM snapshots WHERE id=?', snap1.id);
eq(rowSnap1.doc_hash, sha(rowSnap1.doc_json), 'doc_hash = sha256(doc_json)');
eq(rowSnap1.doc_bytes, Buffer.byteLength(rowSnap1.doc_json), 'doc_bytes = 字节数');
const sumJson = JSON.parse(rowSnap1.summary_json);
eq(sumJson.patternCount, 3, 'summary_json.patternCount');
eq(sumJson.sizeBytes, rowSnap1.doc_bytes, 'summary_json.sizeBytes');
eq(q1('SELECT current_snapshot_id FROM projects WHERE id=?', prjA.id).current_snapshot_id, snap1.id, 'projects.current_snapshot_id = 新快照');
eq(repo.getProject(prjA.id).counts.snapshots, 1, 'Project.counts.snapshots=1');
eq(repo.getProject(prjA.id).counts.patterns, 2, 'Project.counts.patterns=2');
eq(repo.getProject(prjA.id).thumbUri, snap1.thumbUri, 'Project.thumbUri 取快照缩略图');

/* 同一 SVG 存进第二个快照：patterns 仍是 1 行/sha */
const snap2 = repo.createSnapshot({ projectId: prjA.id, name: '快照 2', kind: 'manual', origin: 'web', doc: mkDoc(2), patterns: [
  { name: 'A', source: 'local-upload', svgText: SVG_A },
  { name: 'B', source: 'local-upload', svgText: SVG_B },
] });
eq(all('SELECT id FROM patterns').length, 2, '第二个快照复用已有 patterns（仍 2 行）');
eq(all('SELECT * FROM snapshot_patterns WHERE snapshot_id=?', snap2.id).length, 2, '第二个快照 snapshot_patterns=2 行');

/* 图案 name/source 缺失时由 doc.patterns 补齐（新 SVG，不受历史记录影响） */
const SVG_C = '<svg xmlns="http://www.w3.org/2000/svg"><polygon points="0,0 10,0 5,9"/></svg>';
const docOne = docWith({ patterns: [{ id: 'pat-0', name: 'C 名', source: 'region-edit', svgSha256: sha(SVG_C) }] });
const snapNamed = repo.createSnapshot({ projectId: prjA.id, name: '补名', kind: 'manual', origin: 'web', doc: docOne, patterns: [{ svgText: SVG_C }] });
eq(snapNamed.id !== snap1.id, true, '另存快照 id 不同');
const patRowC = q1('SELECT name, source FROM patterns WHERE sha256=?', sha(SVG_C));
eq(patRowC.name, 'C 名', '图案 name 从 doc.patterns 补齐');
eq(patRowC.source, 'region-edit', '图案 source 从 doc.patterns 补齐');
eq(snapNamed.name, '补名', '快照名保留');
/* 既有 patterns 记录不被同名 SVG 的新 name 覆盖（内容寻址，name 取首次写入） */
const patRowA = q1('SELECT name FROM patterns WHERE sha256=?', sha(SVG_A));
eq(patRowA.name, 'A', '既有 patterns 行 name 不被覆盖');

/* 非法 thumbDataUrl：丢弃缩略图但快照照存（原串原样存 legacy_thumb） */
const snapBadThumb = repo.createSnapshot({ projectId: prjA.id, name: '坏缩略图', kind: 'manual', origin: 'web', doc: mkDoc(0), patterns: [], thumbDataUrl: 'data:image/gif;base64,AAAA' });
eq(snapBadThumb.thumbUri, 'data:image/gif;base64,AAAA', '非法 dataURL 不落文件 → thumbUri 回落原串');
eq(q1('SELECT thumb_file FROM snapshots WHERE id=?', snapBadThumb.id).thumb_file, null, '非法 dataURL → thumb_file=null');
eq(repo.getSnapshot(snapBadThumb.id).patternCount, undefined, 'SnapshotMeta 不带 patternCount');
ok(fs.existsSync(path.join(workDir, 'thumbs')) && fs.readdirSync(path.join(workDir, 'thumbs')).every(f => f !== 'snap_' + snapBadThumb.id + '.jpg' && f !== 'snap_' + snapBadThumb.id + '.png'), '非法 dataURL 不落盘');
/* 无 legacy_thumb 时 thumbUri 恒为 null */
const snapNoThumb = repo.createSnapshot({ projectId: prjA.id, name: '无缩略图', kind: 'manual', origin: 'web', doc: mkDoc(0), patterns: [] });
eq(snapNoThumb.thumbUri, null, '未给缩略图时 thumbUri=null');
const snapClip = repo.createSnapshot({ projectId: prjA.id, name: '截断', kind: 'manual', origin: 'web', doc: mkDoc(0), patterns: [], thumbDataUrl: 'data:image/jpeg;base64,' + PNG.toString('base64') });
ok(snapClip.thumbUri && /\.jpg$/.test(snapClip.thumbUri), 'jpeg dataURL 存为 .jpg');

/* legacy_thumb 原样存列（checkpoint / legacy-migrate 迁移场景） */
const legacyThumb = 'data:image/jpeg;base64,LEGACY';
const snapLegacy = repo.createSnapshot({ projectId: prjA.id, name: '旧快照', kind: 'checkpoint', origin: 'legacy-migrate', doc: mkDoc(0), patterns: [], legacyThumb, legacySnapshotId: 'old-1' });
eq(q1('SELECT legacy_thumb FROM snapshots WHERE id=?', snapLegacy.id).legacy_thumb, legacyThumb, 'legacy_thumb 原样存列');
eq(snapLegacy.thumbUri, legacyThumb, '无文件时 thumbUri 回退 legacy_thumb 原值');
eq(snapLegacy.kind, 'checkpoint', 'kind=checkpoint 可写');
throwsCode(() => repo.createSnapshot({ projectId: prjA.id, name: 'dup', kind: 'checkpoint', origin: 'legacy-migrate', doc: mkDoc(0), patterns: [], legacySnapshotId: 'old-1' }), 10007, '同 legacySnapshotId 二次导入 → 10007');
const dupLegacy = repo.createSnapshot({ projectId: prjA.id, name: 'dup', kind: 'checkpoint', origin: 'legacy-migrate', doc: mkDoc(0), patterns: [], legacySnapshotId: 'old-1', idempotencyKey: 'legacy-dup-key' });
eq(dupLegacy.id, snapLegacy.id, 'legacySnapshotId 幂等：返回既有快照');

/* 缺 projectId → 自动建「未命名项目」 */
const before = repo.listProjects().total;
const snapNoProj = repo.createSnapshot({ name: '无项目', kind: 'manual', origin: 'web', doc: mkDoc(0), patterns: [] });
eq(repo.listProjects().total, before + 1, '缺省 projectId 自动建项目');
eq(repo.getProject(snapNoProj.projectId).title, '未命名项目 ' + (before + 1), '自动建的项目标题为「未命名项目 N」');

/* 校验失败 */
throwsCode(() => repo.createSnapshot({ name: 'n', kind: 'manual', origin: 'web', doc: { mat: {} } }), 10008, 'doc.patterns 缺失 → 10008');
throwsCode(() => repo.createSnapshot({ name: 'n', kind: 'manual', origin: 'web', doc: mkDoc(21) }), 10008, 'patterns 超 20 → 10008');
throwsCode(() => repo.createSnapshot({ name: 'n', kind: 'manual', origin: 'web', doc: docWith({ patterns: [{ id: 'a' }] }) }), 10008, '图案缺 svgSha256 → 10008');
throwsCode(() => repo.createSnapshot({ name: 'n', kind: 'manual', origin: 'web', doc: mkDoc(1), patterns: [{ svgText: '' }] }), 10008, '图案原文为空 → 10008');
throwsCode(() => repo.createSnapshot({ name: 'n', kind: 'bogus', origin: 'web', doc: mkDoc(0), patterns: [] }), 10002, '非法 kind → 10002');
throwsCode(() => repo.createSnapshot({ projectId: 'prj_zzzz_abcdef', name: 'n', kind: 'manual', origin: 'web', doc: mkDoc(0), patterns: [] }), 10004, 'projectId 不存在 → 10004');

/* ---------- 4. autosave 同 (project_id, doc_hash) 返回同一 id ---------- */
const prjB = repo.createProject({ title: '项目B' });
const docAuto = mkDoc(1);
const a1 = repo.createSnapshot({ projectId: prjB.id, name: '自动存稿', kind: 'autosave', origin: 'web', doc: docAuto, patterns: [{ svgText: SVG_A }] });
const a2 = repo.createSnapshot({ projectId: prjB.id, name: '自动存稿', kind: 'autosave', origin: 'web', doc: docAuto, patterns: [{ svgText: SVG_A }] });
eq(a2.id, a1.id, 'autosave 同 doc_hash 返回同一 id');
eq(all("SELECT id FROM snapshots WHERE project_id=? AND kind='autosave'", prjB.id).length, 1, 'autosave 同 hash 不新增行');
const docAuto2 = docWith({ patterns: [{ id: 'pat-0', name: 'A', source: 'local-upload', svgSha256: sha(SVG_A) }, { id: 'pat-1', name: 'B', source: 'local-upload', svgSha256: sha(SVG_B) }] });
const a3 = repo.createSnapshot({ projectId: prjB.id, name: '自动存稿', kind: 'autosave', origin: 'web', doc: docAuto2, patterns: [{ svgText: SVG_A }, { svgText: SVG_B }] });
ok(a3.id !== a1.id, 'autosave 不同 doc_hash 新增一行');
eq(all("SELECT id FROM snapshots WHERE project_id=? AND kind='autosave'", prjB.id).length, 2, 'autosave 不同 hash = 2 行');
const sameHashOtherKind = repo.createSnapshot({ projectId: prjB.id, name: '手动同内容', kind: 'manual', origin: 'web', doc: docAuto, patterns: [{ svgText: SVG_A }] });
ok(sameHashOtherKind.id !== a1.id, 'manual 同 hash 不参与 autosave 去重');

/* ---------- 5. pruneAutosaves ---------- */
const prjC = repo.createProject({ title: '项目C' });
for (let i = 0; i < 40; i++) {
  repo.createSnapshot({ projectId: prjC.id, name: 'auto ' + i, kind: 'autosave', origin: 'web', doc: docWith({ n: i }), patterns: [] });
}
const beforePrune = q1("SELECT count(*) AS n FROM snapshots WHERE project_id=? AND kind='autosave'", prjC.id).n;
eq(beforePrune, 40, 'pruneAutosaves 前有 40 条 autosave');
const prjCmanual = repo.createSnapshot({ projectId: prjC.id, name: 'manual 1', kind: 'manual', origin: 'web', doc: mkDoc(0), patterns: [] });
const prjCckpt = repo.createSnapshot({ projectId: prjC.id, name: 'ckpt', kind: 'checkpoint', origin: 'web', doc: mkDoc(0), patterns: [] });
const oldAutosaves = all("SELECT id FROM snapshots WHERE project_id=? AND kind='autosave' ORDER BY created_at ASC, rowid ASC LIMIT 10", prjC.id).map(r => r.id);
const removed = repo.pruneAutosaves(prjC.id, 30);
eq(removed, 10, 'pruneAutosaves 删除 10 条');
eq(q1("SELECT count(*) AS n FROM snapshots WHERE project_id=? AND kind='autosave'", prjC.id).n, 30, 'pruneAutosaves 后剩 30 条 autosave（恰好 30 条）');
const keepIds = all("SELECT id FROM snapshots WHERE project_id=? AND kind='autosave'", prjC.id).map(r => r.id);
eq(oldAutosaves.some(id => keepIds.indexOf(id) >= 0), false, 'pruneAutosaves 删掉的是最旧的 10 条');
eq(all("SELECT id FROM snapshots WHERE project_id=? AND kind='autosave'", prjB.id).length, 2, 'pruneAutosaves 不影响其他项目的 autosave');
eq(repo.getSnapshot(prjCmanual.id) !== null, true, 'pruneAutosaves 不删 manual');
eq(repo.getSnapshot(prjCckpt.id) !== null, true, 'pruneAutosaves 不删 checkpoint');
const newestIds = all("SELECT id FROM snapshots WHERE project_id=? AND kind='autosave' ORDER BY created_at DESC, rowid DESC LIMIT 30", prjC.id).map(r => r.id).sort();
eq(keepIds.slice().sort().join(','), newestIds.join(','), 'pruneAutosaves 保留的是最新 30 条');
eq(repo.pruneAutosaves(prjC.id, 30), 0, 'pruneAutosaves 幂等（再跑删除 0 条）');
throwsCode(() => repo.pruneAutosaves(prjC.id, -1), 10002, 'pruneAutosaves keep<0 → 10002');

/* ---------- 6. getSnapshot / listSnapshots ---------- */
const gs = repo.getSnapshot(snap1.id, { includeDoc: true });
eq(gs.id, snap1.id, 'getSnapshot 命中');
ok(gs.doc && gs.doc.patterns.length === 3, 'includeDoc 返回 doc');
ok(Array.isArray(gs.patterns) && gs.patterns.length === 3, 'includeDoc 返回 patterns 列表');
eq(gs.patterns.map(p => p.name).join(','), 'B,A,A', 'patterns 按 snapshot_patterns 顺序（z）');
eq(gs.patterns[0].svgText, SVG_B, 'PatternRecord.svgText 原文');
eq(gs.patterns[1].sha256, sha(SVG_A), 'PatternRecord.sha256');
eq(gs.patterns[1].id, gs.patterns[2].id, '同 SVG 的两个图案指向同一 PatternRecord');
eq(gs.patterns[0].source, 'local-upload', 'PatternRecord.source');
ok(/^pat_[a-z0-9]+_[a-z0-9]{6}$/.test(gs.patterns[0].id), 'PatternRecord.id 格式');
eq(gs.patterns[0].assetId, null, 'PatternRecord.assetId 默认 null');
ok(typeof gs.patterns[0].createdAt === 'string', 'PatternRecord.createdAt');
const gsNoDoc = repo.getSnapshot(snap1.id);
eq(gsNoDoc.doc, undefined, '不带 includeDoc 时无 doc');
eq(gsNoDoc.patterns, undefined, '不带 includeDoc 时无 patterns');
eq(gsNoDoc.summary.patternCount, 3, '不带 includeDoc 时仍有 summary');
eq(repo.getSnapshot('snp_zzzz_abcdef'), null, 'getSnapshot 不存在 → null');

/* listSnapshots 过滤 / 搜索 / 分页 */
const prjD = repo.createProject({ title: '项目D' });
const dManual = repo.createSnapshot({ projectId: prjD.id, name: '金色徽章', kind: 'manual', origin: 'web', doc: mkDoc(0), patterns: [] });
repo.createSnapshot({ projectId: prjD.id, name: '自动存稿 金', kind: 'autosave', origin: 'web', doc: docWith({ a: mkDoc(1) }), patterns: [] });
repo.createSnapshot({ projectId: prjD.id, name: '金色迁移稿', kind: 'checkpoint', origin: 'legacy-migrate', doc: docWith({ b: mkDoc(2) }), patterns: [] });
repo.createSnapshot({ projectId: prjD.id, name: '银色徽章', kind: 'manual', origin: 'web', doc: docWith({ c: mkDoc(3) }), patterns: [] });
const lsAll = repo.listSnapshots({ projectId: prjD.id });
eq(lsAll.total, 4, 'listSnapshots.total=4');
eq(lsAll.items.length, 4, 'listSnapshots.items=4');
const lsVis = repo.listSnapshots({ projectId: prjD.id, kind: 'visible' });
eq(lsVis.total, 3, 'kind=visible = manual + checkpoint');
eq(lsVis.items.map(s => s.kind).indexOf('autosave'), -1, 'kind=visible 不含 autosave');
eq(repo.listSnapshots({ projectId: prjD.id, kind: 'manual' }).total, 2, 'kind=manual 过滤');
eq(repo.listSnapshots({ projectId: prjD.id, kind: 'autosave' }).total, 1, 'kind=autosave 过滤');
eq(repo.listSnapshots({ projectId: prjD.id, kind: 'checkpoint' }).total, 1, 'kind=checkpoint 过滤');
eq(repo.listSnapshots({ projectId: prjD.id, q: '金色' }).total, 2, 'q 子串匹配名称（金色徽章 + 金色迁移稿）');
eq(repo.listSnapshots({ projectId: prjD.id, q: '金', limit: 200 }).total, 3, 'q 单字匹配（含自动存稿 金）');
eq(repo.listSnapshots({ projectId: prjD.id, q: '银' }).total, 1, 'q 子串匹配「银」');
eq(repo.getSnapshot(repo.listSnapshots({ projectId: prjD.id, q: '银' }).items[0].id).name, '银色徽章', 'q 命中内容正确');
eq(repo.listSnapshots({ projectId: prjD.id, q: '%' }).total, 0, 'q 中 % 按字面处理（不当中通配符）');
eq(repo.listSnapshots({ projectId: prjD.id, q: '银色', kind: 'visible' }).total, 1, 'q + kind 组合过滤');
const pg1 = repo.listSnapshots({ projectId: prjD.id, limit: 2 });
eq(pg1.items.length, 2, 'listSnapshots limit=2');
eq(pg1.total, 4, 'listSnapshots 分页 total 为全量');
const pg2 = repo.listSnapshots({ projectId: prjD.id, limit: 2, offset: 2 });
eq(pg2.items.length, 2, 'listSnapshots offset=2');
eq(pg1.items.map(s => s.id).some(id => pg2.items.map(x => x.id).indexOf(id) >= 0), false, '分页两页无重叠');
eq(pg1.items[0].id, repo.listSnapshots({ projectId: prjD.id, limit: 1 }).items[0].id, '列表按 created_at DESC、新在前');
eq(repo.listSnapshots({ limit: 0 }).items.length, 1, 'limit=0 clamp 到 1');
ok(repo.listSnapshots({ limit: 10000 }).total >= 4, 'limit 超上限 clamp（不抛错）');
eq(repo.listSnapshots({ projectId: 'prj_zzzz_abcdef' }).total, 0, '未知项目 → 空列表');

/* patchSnapshot / deleteSnapshot */
const patched = repo.patchSnapshot(dManual.id, { name: '改名', note: '备注', tags: ['a', 'b'], pinned: true });
eq(patched.name, '改名', 'patchSnapshot 改名');
eq(patched.note, '备注', 'patchSnapshot 改备注');
eq(patched.tags.join(','), 'a,b', 'patchSnapshot 改标签');
eq(patched.pinned, true, 'patchSnapshot 置顶');
eq(repo.getSnapshot(dManual.id).pinned, true, 'pinned 落库');
ok(repo.listSnapshots({ projectId: prjD.id }).items[0].id === dManual.id, '置顶快照排最前');
eq(repo.deleteSnapshot(dManual.id), true, 'deleteSnapshot 返回 true');
eq(repo.getSnapshot(dManual.id), null, '删除后查不到');
eq(all('SELECT * FROM snapshot_patterns WHERE snapshot_id=?', dManual.id).length, 0, '删除快照级联清 snapshot_patterns');
eq(repo.deleteSnapshot(dManual.id), false, '重复删除返回 false');
throwsCode(() => repo.patchSnapshot('nope', { name: 'x' }), 10004, 'patchSnapshot 不存在 → 10004');

/* upsertPattern 单独调用 */
const up1 = repo.upsertPattern({ svgText: '<svg>up</svg>', source: 'local-upload', name: 'up' });
const up2 = repo.upsertPattern({ svgText: '<svg>up</svg>', source: 'local-upload', name: 'up2' });
eq(up1.id, up2.id, 'upsertPattern 同 SVG 返回同一记录');
eq(up1.sha256, sha('<svg>up</svg>'), 'upsertPattern 计算 sha256');
eq(up1.bytes, Buffer.byteLength('<svg>up</svg>'), 'upsertPattern 回填 bytes');
throwsCode(() => repo.upsertPattern({ svgText: '<svg>x</svg>', source: 'bogus', name: 'x' }), 10002, 'upsertPattern 非法 source → 10002');
throwsCode(() => repo.upsertPattern({ svgText: '', source: 'local-upload', name: 'x' }), 10002, 'upsertPattern 空 svgText → 10002');

/* ---------- 7. putAsset / getAsset ---------- */
const IMG = Buffer.from('ffd8ffe000104a4649460001010100480048', 'hex');
const ast1 = repo.putAsset({ buffer: IMG, mime: 'image/jpeg', source: 'generated', meta: { width: 1024, height: 1024, generationId: 'gen_x' } });
ok(/^ast_[a-z0-9]+_[a-z0-9]{6}$/.test(ast1.id), 'putAsset id 格式');
eq(ast1.sha256, sha(IMG), 'putAsset sha256');
eq(ast1.bytes, IMG.length, 'putAsset bytes');
eq(ast1.mime, 'image/jpeg', 'putAsset mime');
eq(ast1.width, 1024, 'putAsset meta.width');
eq(ast1.source, 'generated', 'putAsset source');
eq(ast1.fileState, 'ok', 'putAsset fileState=ok');
eq(ast1.hidden, false, 'putAsset hidden=false');
eq(ast1.generationId, 'gen_x', 'putAsset generationId');
eq(ast1.uri, '/api/assets/' + ast1.id, 'AssetMeta.uri');
ok(ast1.thumbUri === null, '无缩略图时 thumbUri=null');
const ast1File = q1('SELECT file_name FROM assets WHERE id=?', ast1.id).file_name;
eq(ast1File, ast1.id + '.jpg', 'file_name = <id>.jpg');
ok(fs.existsSync(path.join(workDir, 'images', ast1File)), '原图落盘 images/');
ok(fs.readFileSync(path.join(workDir, 'images', ast1File)).equals(IMG), '落盘内容一致');
eq(fs.readdirSync(path.join(workDir, 'images')).filter(f => /\.tmp$/.test(f)).length, 0, '无残留 .tmp 文件');

const ast1b = repo.putAsset({ buffer: IMG, mime: 'image/jpeg', source: 'uploaded' });
eq(ast1b.id, ast1.id, 'putAsset 同 sha256 去重返回同一 id');
eq(fs.readdirSync(path.join(workDir, 'images')).length, 1, '去重命中不写第二个文件');

const ga = repo.getAsset(ast1.id);
eq(ga.id, ast1.id, 'getAsset 命中');
eq(ga.absPath, path.join(workDir, 'images', ast1File), 'getAsset 返回 absPath');
eq(ga.fileState, 'ok', 'getAsset fileState=ok');
eq(repo.getAsset('ast_zzzz_abcdef'), null, 'getAsset 不存在 → null');
eq(repo.getAsset('nope'), null, 'getAsset 非法 id → null');
eq(repo.getAsset('../../etc/passwd'), null, 'getAsset 路径穿越 id → null');

/* 文件被删 → 读时惰性标记 missing */
fs.unlinkSync(path.join(workDir, 'images', ast1File));
const gaMissing = repo.getAsset(ast1.id);
eq(gaMissing && gaMissing.fileState, 'missing', '文件不存在时 getAsset 返回 fileState=missing');
eq(q1('SELECT file_state FROM assets WHERE id=?', ast1.id).file_state, 'missing', '惰性修正写回 assets.file_state=missing');

/* 上限 / 空 buffer */
throwsCode(() => repo.putAsset({ buffer: Buffer.alloc(20 * 1024 * 1024 + 1), mime: 'image/png', source: 'generated' }), 10004, '超过 20MB → 10004');
throwsCode(() => repo.putAsset({ buffer: Buffer.alloc(0), mime: 'image/png', source: 'generated' }), 10004, '空 buffer → 10004');
throwsCode(() => repo.putAsset({ buffer: IMG, mime: 'image/gif', source: 'generated' }), 10002, '非法 mime → 10002');
throwsCode(() => repo.putAsset({ buffer: IMG, mime: 'image/png', source: 'bogus' }), 10002, '非法 source → 10002');
eq(repo.getAsset('ast_zzzz_abcdef') === null, true, '10004/非法入参不落行（assets 无多余行）');

/* 20MB 边界：恰好 20MB 允许 */
const big = Buffer.alloc(20 * 1024 * 1024, 7);
const astBig = repo.putAsset({ buffer: big, mime: 'image/webp', source: 'generated' });
eq(astBig.bytes, big.length, '恰好 20MB 允许写入');
eq(q1('SELECT file_name FROM assets WHERE id=?', astBig.id).file_name, astBig.id + '.webp', 'webp 扩展名');

/* setAssetHidden / setAsset / listAssets / diskStats */
const hid = repo.setAssetHidden(astBig.id, true);
eq(hid.hidden, true, 'setAssetHidden(true)');
eq(repo.listAssets({}).items.some(a => a.id === astBig.id && a.hidden === true), true, 'listAssets 带 hidden 字段');
eq(repo.listAssets({}).total >= 2, true, 'listAssets.total');
eq(repo.listAssets({ limit: 1 }).items.length, 1, 'listAssets 分页');
const setA = repo.setAsset(astBig.id, { hidden: false });
eq(setA.hidden, false, 'setAsset 改 hidden');
const thumbB64 = PNG.toString('base64');
const setT = repo.setAsset(astBig.id, { thumbBase64: thumbB64 });
ok(setT.thumbUri && setT.thumbUri.indexOf('/api/assets/thumb/') === 0, 'setAsset 写缩略图');
eq(q1('SELECT thumb_file FROM assets WHERE id=?', astBig.id).thumb_file, astBig.id + '.jpg', '缩略图 thumb_file=<id>.jpg');
throwsCode(() => repo.setAsset('ast_zzzz_abcdef', { hidden: true }), 10004, 'setAsset 不存在 → 10004');
const ds = repo.diskStats();
ok(ds.dbBytes > 0, 'diskStats.dbBytes > 0');
ok(ds.imageBytes >= big.length, 'diskStats.imageBytes 汇总 images/');
ok(ds.thumbBytes > 0, 'diskStats.thumbBytes 汇总 thumbs/');
ok(ds.count >= 1, 'diskStats.count = images 目录文件数');
ok(ds.free === null || (typeof ds.free === 'number' && ds.free > 0), 'diskStats.free 为正数或 null（未知），绝不返回 0 冒充「已满」');

/* ---------- 8. withIdempotency ---------- */
let calls = 0;
const body = { name: '中文 🎉 "quoted"', n: 1, arr: [1, 2, 3] };
const r1 = repo.withIdempotency('key-1', 'POST', '/api/projects', () => { calls++; return { status: 200, body }; });
eq(calls, 1, 'withIdempotency 首次执行 fn');
eq(r1.replayed, false, '首次 replayed=false');
eq(r1.status, 200, '首次 status');
ok(JSON.stringify(r1.body) === JSON.stringify(body), '首次 body 原样返回');
const r2 = repo.withIdempotency('key-1', 'POST', '/api/projects', () => { calls++; return { status: 200, body: { other: true } }; });
eq(calls, 1, 'withIdempotency 命中后不再执行 fn');
eq(r2.replayed, true, '二次 replayed=true');
eq(r2.status, 200, '命中返回存储的 status');
ok(Buffer.from(JSON.stringify(r2.body)).equals(Buffer.from(JSON.stringify(body))), '二次 body 逐字节相同');
ok(fs.existsSync(dbFile), '库文件仍在（幂等未破坏连接）');
const r3 = repo.withIdempotency(null, 'POST', '/api/projects', () => { calls++; return { status: 201, body: { c: calls } }; });
eq(calls, 2, 'key=null 直接执行 fn');
eq(r3.replayed, false, 'key=null replayed=false');
eq(r3.status, 201, 'key=null 返回 fn 的 status');
eq(q1("SELECT count(*) AS n FROM idempotency_keys WHERE key='null'").n, 0, 'key=null 不写库');
const r4 = repo.withIdempotency('key-2', 'POST', '/api/x', () => ({ status: 500, body: { code: 10003 } }));
eq(r4.status, 500, '非 2xx 也按 fn 返回');
eq(repo.withIdempotency('key-2', 'POST', '/api/x', () => ({ status: 200, body: {} })).status, 500, '非 2xx 也可重放');
eq(q1("SELECT count(*) AS n FROM idempotency_keys").n, 2, 'idempotency_keys 记录 2 条');

/* 过期清理：插入 25 小时前的行，再调用一次 withIdempotency → 被清掉 */
handle.prepare('INSERT INTO idempotency_keys(key,method,path,status,body_json,created_at) VALUES(?,?,?,?,?,?)')
  .run('old-key', 'POST', '/api/old', 200, '{"old":true}', new Date(Date.now() - 25 * 3600 * 1000).toISOString());
eq(q1("SELECT count(*) AS n FROM idempotency_keys WHERE key='old-key'").n, 1, '过期行已插入');
repo.withIdempotency('key-3', 'POST', '/api/y', () => ({ status: 200, body: {} }));
eq(q1("SELECT count(*) AS n FROM idempotency_keys WHERE key='old-key'").n, 0, 'withIdempotency 顺带清理 >24h 的行');
eq(q1("SELECT count(*) AS n FROM idempotency_keys WHERE key='key-1'").n, 1, '未过期行保留');
throwsCode(() => repo.withIdempotency('k', 'POST', '/p', () => { throw Object.assign(new Error('x'), { code: 10008, msg: 'x', http: 422 }); }), 10008, 'fn 抛错原样透传');
eq(q1("SELECT count(*) AS n FROM idempotency_keys WHERE key='k'").n, 0, 'fn 抛错不写幂等行');

/* ---------- 9. 安全守卫 ---------- */
eq(repo.getSnapshot('../x'), null, 'getSnapshot 路径穿越 → null');
throwsCode(() => repo.deleteSnapshot('../../x'), 10004, 'deleteSnapshot 非法 id → 10004');
/* 手工塞入含路径分隔符的 file_name 的行，读回必须被拒 */
const EVIL = Buffer.from('evil');
const evilId = 'ast_evil_abcdef';
handle.prepare('INSERT INTO assets(id,sha256,mime,bytes,source,file_name,file_state,hidden,created_at) VALUES(?,?,?,?,?,?,?,?,?)')
  .run(evilId, sha(EVIL), 'image/png', EVIL.length, 'generated', '../../boot.ini', 'ok', 0, new Date().toISOString());
let evilRes = null, evilThrew = null;
try { evilRes = repo.getAsset(evilId); } catch (e) { evilThrew = e; }
ok(evilRes === null || (evilThrew && evilThrew.code === 10004), '含路径分隔符的 file_name 被拒（null 或 10004），实际 ' + JSON.stringify(evilRes && evilRes.absPath ? evilRes.absPath : evilThrew && evilThrew.code));
ok(!evilRes || !evilRes.absPath || path.resolve(evilRes.absPath).indexOf(path.resolve(workDir)) === 0, '绝不返回数据目录之外的路径');

/* audit */
repo.audit('test', 'project', p1.id, 'detail');
eq(q1("SELECT count(*) AS n FROM audit_log WHERE action='test'").n, 1, 'audit 写一行 audit_log');
eq(q1("SELECT entity_id FROM audit_log WHERE action='test'").entity_id, p1.id, 'audit entity_id');

/* ---------- 10. 无数据库时 createRepo 抛错 ---------- */
throwsCode(() => repoMod.createRepo(null), 10003, 'createRepo(null) → 10003');
throwsCode(() => repoMod.createRepo({}), 10003, 'createRepo({}) → 10003');
ok(typeof repoMod.createRepo === 'function', 'module.exports = { createRepo } 形状');

db.close();
console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
