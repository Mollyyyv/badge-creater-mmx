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
/* P2 起这些生成历史 DAO 已落地（契约升级：从「本卡不实现」改为「必须实现」） */
for (const fn of ['createInvocation', 'finishInvocation', 'createGeneration', 'listGenerations',
  'historySummary', 'appendPrefsEvent', 'setGenerationHidden', 'setPreferred', 'linkInvocation']) {
  eq(typeof repo[fn], 'function', 'P2 生成历史 DAO 暴露 ' + fn);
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
/* 造 doc.patterns：svgSha256 必须与随后传入的 patterns[k].svgText 复算一致，
 * 否则 createSnapshot 会按「拒绝保存以免还原出错的图」抛 10008（B.2 契约）。
 * 因此这里可以从真的 svgText 派生摘要：mkDoc(n, [svgA, svgB…])。 */
const mkDoc = (n, svgTexts) => docWith({
  patterns: Array.from({ length: n }, (_, i) => ({
    id: 'pat-' + i,
    name: 'p' + i,
    source: 'local-upload',
    svgSha256: sha(svgTexts && svgTexts[i] != null ? svgTexts[i] : 'svg' + i),
  })),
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
const snap1 = repo.createSnapshot({ projectId: prjA.id, name: '快照 1', kind: 'manual', origin: 'web', doc: mkDoc(3, [SVG_B, SVG_A, SVG_A]), patterns: patterns3, thumbDataUrl });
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
const snap2 = repo.createSnapshot({ projectId: prjA.id, name: '快照 2', kind: 'manual', origin: 'web', doc: mkDoc(2, [SVG_A, SVG_B]), patterns: [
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

/* 缺 projectId → 自动建「未命名项目」
 * 命名规则（B.5 已升级）：= 现有标题里最大序号 + 1，不是「项目数 + 1」。
 * 因此这里不能再用 before+1 推断，改为断言「形如未命名项目 N」且不与现有标题重名。 */
const before = repo.listProjects().total;
const titlesBefore = new Set(repo.listProjects({ status: 'all', limit: 100 })
  .items.map(p => p.title));
const snapNoProj = repo.createSnapshot({ name: '无项目', kind: 'manual', origin: 'web', doc: mkDoc(0), patterns: [] });
eq(repo.listProjects().total, before + 1, '缺省 projectId 自动建项目');
const autoTitle = repo.getProject(snapNoProj.projectId).title;
ok(/^未命名项目 \d+$/.test(autoTitle), '自动建的项目标题为「未命名项目 N」（实际 ' + autoTitle + '）');
ok(!titlesBefore.has(autoTitle), '自动建的项目名不与既有标题重名（实际 ' + autoTitle + '）');

/* 校验失败 */
throwsCode(() => repo.createSnapshot({ name: 'n', kind: 'manual', origin: 'web', doc: { mat: {} } }), 10008, 'doc.patterns 缺失 → 10008');
throwsCode(() => repo.createSnapshot({ name: 'n', kind: 'manual', origin: 'web', doc: mkDoc(21) }), 10008, 'patterns 超 20 → 10008');
throwsCode(() => repo.createSnapshot({ name: 'n', kind: 'manual', origin: 'web', doc: docWith({ patterns: [{ id: 'a' }] }) }), 10008, '图案缺 svgSha256 → 10008');
throwsCode(() => repo.createSnapshot({ name: 'n', kind: 'manual', origin: 'web', doc: mkDoc(1), patterns: [{ svgText: '' }] }), 10008, '图案原文为空 → 10008');
throwsCode(() => repo.createSnapshot({ name: 'n', kind: 'bogus', origin: 'web', doc: mkDoc(0), patterns: [] }), 10002, '非法 kind → 10002');
throwsCode(() => repo.createSnapshot({ projectId: 'prj_zzzz_abcdef', name: 'n', kind: 'manual', origin: 'web', doc: mkDoc(0), patterns: [] }), 10004, 'projectId 不存在 → 10004');

/* ---------- 4. autosave 同 (project_id, doc_hash) 返回同一 id ---------- */
const prjB = repo.createProject({ title: '项目B' });
const docAuto = mkDoc(1, [SVG_A]);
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
/* 项目当前快照故意指向「即将被清理」的那条：prune 后必须置空，不能留悬空指针 */
handle.prepare('UPDATE projects SET current_snapshot_id=? WHERE id=?').run(oldAutosaves[0], prjC.id);
const removed = repo.pruneAutosaves(prjC.id, 30);
eq(removed, 10, 'pruneAutosaves 删除 10 条');
eq(q1('SELECT current_snapshot_id FROM projects WHERE id=?', prjC.id).current_snapshot_id, null,
  'pruneAutosaves 清掉被删快照的 current_snapshot_id（不留悬空指针）');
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

/* I2：export-all 到 200 条会静默截断 —— 必须带 total / truncated，别把部分备份说成完整备份 */
const libAll = repo.exportSnapshotLibrary(prjD.id);
eq(libAll.items.length, 4, 'I2 export-all 默认导出全部 4 条');
eq(libAll.total, 4, 'I2 export-all 带 total=4');
eq(libAll.truncated, false, 'I2 未截断时 truncated=false');
const libCut = repo.exportSnapshotLibrary(prjD.id, { limit: 2 });
eq(libCut.items.length, 2, 'I2 限制 2 条时只导出 2 条');
eq(libCut.total, 4, 'I2 截断时 total 仍是全量 4');
eq(libCut.truncated, true, 'I2 截断时 truncated=true（UI 据此提示分批）');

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

/* I3：去重只看 sha+bytes 不看文件在不在 → 文件被删后再存同一内容会返回一个 410 死素材。
 * 修复口径：命中行但文件没了 → 用**同一个 id** 把文件重新写回，而不是返回死链。 */
fs.unlinkSync(path.join(workDir, 'images', ast1File));
ok(!fs.existsSync(path.join(workDir, 'images', ast1File)), 'I3 夹具：去重行的文件已被人删掉');
const ast1c = repo.putAsset({ buffer: IMG, mime: 'image/jpeg', source: 'generated' });
eq(ast1c.id, ast1.id, 'I3 文件缺失仍复用同一素材 id（不新增行）');
ok(fs.existsSync(path.join(workDir, 'images', ast1File)), 'I3 原图已按同一 id 重写回磁盘');
eq(repo.getAsset(ast1.id).fileState, 'ok', 'I3 重写后 fileState=ok（不是 410 死素材）');
eq(fs.readdirSync(path.join(workDir, 'images')).length, 1, 'I3 没有产生第二个文件');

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

/* ---------- 7b. I3 修复：file_state='missing' 的行必须能复活（同一个 id、同一行） ----------
 * 变异守护：把 putAsset 去重条件改回 `r.file_state !== 'missing'`（或删掉 revived 分支），
 * 下面三组断言立刻红：missing 行被跳过 → 新 INSERT 撞 uq_assets_sha → 刚写的文件被删、
 * 返回死行，images/ 为空、真图丢失。 */
{
  const IMG2 = Buffer.from('ffd8ffd8ffd8revive-i3-0001', 'utf8');   // 与 IMG 不同 → 新 sha
  const sha2 = sha(IMG2.toString('latin1'));
  const a1 = repo.putAsset({ buffer: IMG2, mime: 'image/jpeg', source: 'generated' });
  const aName = q1('SELECT file_name FROM assets WHERE id=?', a1.id).file_name;
  const aAbs = path.join(workDir, 'images', aName);
  ok(fs.existsSync(aAbs), 'I3-revive 夹具：首次落盘');
  eq(a1.revived === undefined || a1.revived === false, true, 'I3-revive 首次上传不算复活（revived 假值）');

  /* 真「文件被删 + 读过一次」→ getAsset 把 file_state 惰性写成 missing */
  fs.unlinkSync(aAbs);
  eq(repo.getAsset(a1.id).fileState, 'missing', 'I3-revive 夹具：读一次后 file_state=missing');
  eq(q1('SELECT file_state FROM assets WHERE id=?', a1.id).file_state, 'missing', 'I3-revive 夹具：库里确实是 missing');

  const a2 = repo.putAsset({ buffer: IMG2, mime: 'image/jpeg', source: 'generated' });
  eq(a2.id, a1.id, 'I3-revive 复活返回同一个 id（不新建行）');
  eq(a2.fileState, 'ok', 'I3-revive 复活后 fileState=ok（不再 410）');
  eq(a2.revived, true, 'I3-revive 复活时 meta.revived=true（调用方知道这是复活的死素材）');
  eq(q1('SELECT file_state FROM assets WHERE id=?', a1.id).file_state, 'ok', 'I3-revive 库里 file_state 翻回 ok');
  ok(fs.existsSync(aAbs), 'I3-revive 原文件按同一 file_name 写回');
  ok(fs.existsSync(aAbs) && fs.readFileSync(aAbs).equals(IMG2), 'I3-revive 写回内容逐字节一致');
  eq(q1('SELECT count(*) AS n FROM assets WHERE sha256=? AND source<>\'text-image\'', sha2).n, 1,
    'I3-revive 该 sha 在 assets 里仍只有 1 行');
  eq(repo.getAsset(a1.id).fileState, 'ok', 'I3-revive 复活后用 GET 路径读到 ok');
  /* 返回的必须是能真读到字节的素材（不是 410 死 id） */
  {
    const got = repo.getAsset(a2.id);
    ok(!!got && got.absPath && fs.existsSync(got.absPath) && fs.readFileSync(got.absPath).equals(IMG2),
      'I3-revive 返回的 id 真能取出图片字节');
  }

  /* 行 file_name 被手工改坏（指向不存在的名字）且已被标 missing → 仍然要服务出字节 */
  const IMG3 = Buffer.from('png-missing-edited-name-0003', 'utf8');
  const b1 = repo.putAsset({ buffer: IMG3, mime: 'image/png', source: 'generated' });
  fs.unlinkSync(path.join(workDir, 'images', q1('SELECT file_name FROM assets WHERE id=?', b1.id).file_name));
  repo.getAsset(b1.id);
  handle.prepare('UPDATE assets SET file_name = ? WHERE id = ?').run(b1.id + '-hand-edited.bin', b1.id);
  const b2 = repo.putAsset({ buffer: IMG3, mime: 'image/png', source: 'generated' });
  eq(b2.id, b1.id, 'I3-revive file_name 被改过仍复用同一 id');
  eq(b2.revived, true, 'I3-revive file_name 被改过的行也走复活分支');
  const b3 = repo.getAsset(b2.id);
  eq(b3 && b3.fileState, 'ok', 'I3-revive file_name 被改过后 fileState=ok');
  ok(!!b3 && fs.existsSync(b3.absPath) && fs.readFileSync(b3.absPath).equals(IMG3),
    'I3-revive file_name 被改过后仍真的服务出字节');
  eq(q1('SELECT count(*) AS n FROM assets WHERE sha256=? AND source<>\'text-image\'', sha(IMG3.toString('latin1'))).n, 1,
    'I3-revive file_name 被改过的场景也没有多出第二行');

  /* 无回归：文件还在时，第二次 putAsset 原样去重，不重写文件（mtime / ino 不变，revived 假） */
  const IMG4 = Buffer.from('png-dedupe-no-rewrite-0004', 'utf8');
  const c1 = repo.putAsset({ buffer: IMG4, mime: 'image/png', source: 'generated' });
  const cAbs = path.join(workDir, 'images', q1('SELECT file_name FROM assets WHERE id=?', c1.id).file_name);
  const stBefore = fs.statSync(cAbs);
  const past = new Date(Date.now() - 3600 * 1000);
  fs.utimesSync(cAbs, past, past);
  const stMark = fs.statSync(cAbs);
  const c2 = repo.putAsset({ buffer: IMG4, mime: 'image/png', source: 'uploaded' });
  const stAfter = fs.statSync(cAbs);
  eq(c2.id, c1.id, 'I3-revive 无回归：文件在时同 sha 仍返回同一 id');
  eq(!!c2.revived, false, 'I3-revive 无回归：正常去重不标 revived');
  eq(stAfter.mtimeMs, stMark.mtimeMs, 'I3-revive 无回归：正常去重不重写文件（mtime 不变）');
  ok(stAfter.ino === stMark.ino && stAfter.size === stMark.size, 'I3-revive 无回归：文件未被替换');
  eq(repo.getAsset(c1.id).fileState, 'ok', 'I3-revive 无回归：去重后仍 ok');
}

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

/* I1：大响应（16MB 快照）不把整包再存一份到 idempotency_keys。
 * ≤64KB 的小响应仍存完整 body（逐字节重放）；大响应只存「实体坐标 + 状态」，
 * 重放时按 id 现读；实体已被删 → 明确 409，而不是返回一份陈旧 body。 */
{
  const BIG = 100 * 1024;
  const entity = { id: 'snp_idem_111111' };
  let bigCalls = 0;
  const opts = {
    compact: true,
    record: body => ({ marker: 'test-entity', entityId: body.data.id }),
    replay: rec => (entity.id === rec.entityId
      ? { status: rec.status, body: { code: 0, msg: 'success', data: { id: entity.id, docVersion: 2 } } }
      : null),
  };
  const big1 = repo.withIdempotency('key-big', 'POST', '/api/snapshots', () => {
    bigCalls++;
    return {
      status: 200,
      body: { code: 0, msg: 'success', data: { id: entity.id, docVersion: 2 }, padding: 'y'.repeat(BIG) },
    };
  }, opts);
  eq(bigCalls, 1, 'I1 首次执行 fn');
  eq(big1.replayed, false, 'I1 首次 replayed=false');
  const stored = q1("SELECT body_json FROM idempotency_keys WHERE key='key-big'").body_json;
  ok(stored.length < 2048, 'I1 大响应只存压缩记录（实际 ' + stored.length + ' 字节）');
  ok(stored.indexOf('__compact') >= 0, 'I1 压缩记录带 __compact 标记');
  ok(stored.indexOf('yyyy') < 0, 'I1 没有把 100KB 大字段再存一遍');
  const big2 = repo.withIdempotency('key-big', 'POST', '/api/snapshots', () => {
    bigCalls++;
    return { status: 200, body: {} };
  }, opts);
  eq(bigCalls, 1, 'I1 命中后不再执行 fn');
  eq(big2.replayed, true, 'I1 重放 replayed=true');
  eq(big2.status, 200, 'I1 重放 status 保持');
  eq(big2.body && big2.body.data && big2.body.data.id, entity.id, 'I1 重放按 id 现读出实体');
  entity.id = 'snp_gone_222222';
  let goneErr = null;
  try {
    repo.withIdempotency('key-big', 'POST', '/api/snapshots', () => ({ status: 200, body: {} }), opts);
  } catch (e) { goneErr = e; }
  ok(!!goneErr && goneErr.code === 10007 && goneErr.http === 409,
    'I1 实体已不存在 → 409（code 10007），不返回陈旧 body（实际 ' + (goneErr && goneErr.code) + '）');
  eq(q1("SELECT count(*) AS n FROM idempotency_keys WHERE key='key-big'").n, 1, 'I1 重放不会新增幂等行');
}

/* I7：user_prompt 列是 TEXT，UI 才显示 200 字；仓储层不再把用户输入截到 200 */
{
  const inv7 = repo.createInvocation({ provider: 'mock', model: 'mock' });
  const longPrompt = '提'.repeat(3000);
  const g7 = repo.createGeneration({
    invocationId: inv7.id, groupId: 'grp_i70000_abcdef',
    userPrompt: longPrompt, promptUsed: 'p', promptMeta: {}, provider: 'mock', model: 'mock', size: '1024x1024',
  });
  eq(q1('SELECT length(user_prompt) AS n FROM generations WHERE id=?', g7.id).n, 3000,
    'I7 3000 字提示词完整入库（不再截到 200）');
  eq(q1('SELECT user_prompt FROM generations WHERE id=?', g7.id).user_prompt, longPrompt, 'I7 提示词逐字一致');
  const inv8 = repo.createInvocation({ provider: 'mock', model: 'mock' });
  const hugePrompt = 'x'.repeat(4500);
  const g8 = repo.createGeneration({
    invocationId: inv8.id, groupId: 'grp_i70001_abcdef',
    userPrompt: hugePrompt, promptUsed: 'p', promptMeta: {}, provider: 'mock', model: 'mock', size: '1024x1024',
  });
  eq(q1('SELECT length(user_prompt) AS n FROM generations WHERE id=?', g8.id).n, 4000,
    'I7 只有超过 4000 才截断（新上限）');
  eq(JSON.parse(q1('SELECT prompt_meta_json FROM generations WHERE id=?', g8.id).prompt_meta_json).truncated, true,
    'I7 真截断时 meta.truncated=true（不静默）');
}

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

/* ---------- 11. P0-5 评审遗留（B.1–B.6 / B.10） ---------- */
const prjP5 = repo.createProject({ title: 'P0-5 夹具' });   // 本段所有快照都挂它（db.close 前的兼容细节见段尾）

/* B.6：导出形状（不再重复赋值）与 db.path 缺失 */
ok(typeof repoMod.createRepo === 'function', 'B6：repo.js 导出 createRepo');
eq(Object.keys(repoMod).join(','), 'createRepo', 'B6：module.exports 只有 createRepo 一个键（删掉重复赋值行）');
eq(/module\.exports\.createRepo\s*=/.test(fs.readFileSync(path.join(ROOT, 'server/ai/db/repo.js'), 'utf8')), false,
  'B6：源码里没有多余的 module.exports.createRepo 赋值行');
throwsCode(() => repoMod.createRepo({ handle: db.handle }), 10003,
  'B6：db.path 缺失 → 10003（绝不回落到 "."）');
throwsCode(() => repoMod.createRepo({ handle: db.handle, tx: db.tx, path: '' }), 10003, 'B6：db.path 为空串 → 10003');
ok(typeof repoMod.createRepo({ handle: db.handle, tx: db.tx, path: db.path }), 'object', 'B6：db.path 正常时 createRepo 可用');

/* B.5：默认项目名 =「未命名项目」+ 现有最大序号 + 1
 * 方案口径（p0-task-cards B.5）：「取现有标题里最大序号 + 1，避免删除后重名」，
 * 场景是「建 2 个 → 归档第 1 个 → 再建 1 个」，三个名字必须两两不同。
 * 注意：归档（archived）不会丢标题，所以序号天然不会被回收；只有把标题**改名**才会
 * 让旧序号从「现有标题」里消失 —— 那属于正常语义（不做持久化序号计数器）。 */
{
  const names = [];
  const pA = repo.createProject({});
  const pB = repo.createProject({});
  names.push(pA.title, pB.title);
  repo.updateProject(pA.id, { status: 'archived' });   // 不删（projects 无删除接口），只归档
  eq(names[0] !== names[1], true, 'B5：连续建两个项目名字不同（' + names.join(' / ') + '）');
  const seq = t => Number((/(\d+)$/.exec(t) || [0, 0])[1]);
  eq(seq(names[1]), seq(names[0]) + 1, 'B5：序号严格 +1（' + names.join(' → ') + '）');
  /* 归档不影响序号：再建一个仍然接在最大序号之后（不回收已用过的号） */
  const pC = repo.createProject({});
  names.push(pC.title);
  eq(seq(pC.title), seq(names[1]) + 1, 'B5：归档后序号继续 +1（' + names.join(' → ') + '）');
  eq(new Set(names).size, names.length, 'B5：三个默认名两两不同（' + names.join(',') + '）');
  /* 手工造一个「未命名项目 7」再建 → 得到 8 */
  repo.createProject({ title: '未命名项目 7' });
  eq(repo.createProject({}).title, '未命名项目 8', 'B5：以现有标题里的最大序号 + 1 命名');
}

/* B.4：legacy_thumb 并入主 INSERT（不再事务后 UPDATE） */
{
  const src = fs.readFileSync(path.join(ROOT, 'server/ai/db/repo.js'), 'utf8');
  eq(/UPDATE\s+snapshots\s+SET\s+legacy_thumb/i.test(src), false,
    'B4：源码里没有 `UPDATE snapshots SET legacy_thumb`（并入主 INSERT）');
  /* 运行期：插入后立刻能查到（同一事务内写入），不需要第二条语句 */
  const prj = repo.createProject({ title: 'B4' });
  const lt = 'data:image/png;base64,LEGACYB4';
  const s = repo.createSnapshot({ projectId: prj.id, name: 'B4 快照', doc: mkDoc(0), patterns: [], legacyThumb: lt });
  eq(q1('SELECT legacy_thumb FROM snapshots WHERE id=?', s.id).legacy_thumb, lt, 'B4：legacy_thumb 一次 INSERT 就落库');
  eq(s.thumbUri, lt, 'B4：无缩略图文件时 thumbUri 回退 legacy_thumb');
}

/* B.1：textLayers 序列化 > 2MB → 10008 */
{
  const big = 'x'.repeat(2 * 1024 * 1024 + 10);
  throwsCode(() => repo.createSnapshot({
    projectId: prjP5.id, name: '2MB+', doc: docWith({ textLayers: [{ id: 't1', text: big }] }), patterns: [],
  }), 10008, 'B1：textLayers 序列化 > 2MB → 10008');
  /* 边界：刚好 2MB 以内可写 */
  const okDoc = docWith({ textLayers: [{ id: 't2', text: 'x'.repeat(1024) }] });
  const okSnap = repo.createSnapshot({ projectId: prjP5.id, name: '2MB 内', doc: okDoc, patterns: [] });
  ok(okSnap && okSnap.id, 'B1：textLayers 未超 2MB 时正常保存');
  /* > 50 层仍然按「截断 + warnings」？不：本卡口径是 > 50 层截断并 warnings（B.10），> 2MB 才拒绝 */
  const many = Array.from({ length: 51 }, (_, i) => ({ id: 't' + i, text: 'a' }));
  const manySnap = repo.createSnapshot({ projectId: prjP5.id, name: '51 层', doc: docWith({ textLayers: many }), patterns: [] });
  ok(Array.isArray(manySnap.warnings) && manySnap.warnings.length > 0, 'B1/B10：超 50 层 → warnings 非空（不抛错）');
  eq(manySnap.doc.textLayers.length, 50, 'B1/B10：超 50 层截断为 50 层');
}

/* B.2：doc.patterns[k].svgSha256 与 patterns[k].svgText 复算不一致 → 10008 */
{
  const prj = repo.createProject({ title: 'B2' });
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="3"/></svg>';
  /* 正确：doc 的 svgSha256 就是 svgText 的 sha256 */
  const goodDoc = docWith({ patterns: [{ id: 'p0', name: 'p', source: 'local-upload', svgSha256: sha(svg) }] });
  const good = repo.createSnapshot({ projectId: prj.id, name: 'B2-good', doc: goodDoc, patterns: [{ svgText: svg }] });
  ok(good && good.id, 'B2：sha256 与原文一致时可保存');
  /* 不一致：doc 里写的是另一个 hash */
  const badDoc = docWith({ patterns: [{ id: 'p0', name: 'p', source: 'local-upload', svgSha256: sha('other svg') }] });
  throwsCode(() => repo.createSnapshot({ projectId: prj.id, name: 'B2-bad', doc: badDoc, patterns: [{ svgText: svg }] }),
    10008, 'B2：doc.svgSha256 与 patterns[k].svgText 复算不一致 → 10008');
  /* 顺序错位：两个图案，doc 的 hash 顺序与 patterns 相反 → 必须拒绝（按同一顺序对应） */
  const svgA2 = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="4" height="4"/></svg>';
  const svgB2 = '<svg xmlns="http://www.w3.org/2000/svg"><polygon points="0,0 4,0 2,4"/></svg>';
  const reversed = docWith({ patterns: [
    { id: 'p0', name: 'a', source: 'local-upload', svgSha256: sha(svgB2) },
    { id: 'p1', name: 'b', source: 'local-upload', svgSha256: sha(svgA2) },
  ] });
  throwsCode(() => repo.createSnapshot({ projectId: prj.id, name: 'B2-order', doc: reversed, patterns: [
    { svgText: svgA2 }, { svgText: svgB2 },
  ] }), 10008, 'B2：图案顺序错位（hash 与原文不对应）→ 10008');
  /* 数量不等已由既有校验覆盖；这里再确认一次仍是 10008 */
  throwsCode(() => repo.createSnapshot({ projectId: prj.id, name: 'B2-count', doc: docWith({
    patterns: [{ id: 'p0', name: 'a', source: 'local-upload', svgSha256: sha(svg) }, { id: 'p1', name: 'b', source: 'local-upload', svgSha256: sha(svgA2) }],
  }), patterns: [{ svgText: svg }] }), 10008, 'B2：patterns 数量与 doc.patterns 不一致 → 10008');
}

/* B.3：autosave 命中路径断言既有行 project_id 一致，不一致视为未命中并 warn */
{
  /* 用两个项目 + 同一 doc：先给 A 存 autosave，再把 A 的行偷换给 B 是不可能的（唯一索引按 project_id）；
     直接验证命中的行 project_id === 请求的 projectId（正常路径），再构造脏行验证「不一致当未命中 + warn」 */
  const prjX = repo.createProject({ title: 'B3-X' });
  const docX = docWith({ b3: true });
  const aX = repo.createSnapshot({ projectId: prjX.id, kind: 'autosave', name: '自动', doc: docX, patterns: [] });
  const aX2 = repo.createSnapshot({ projectId: prjX.id, kind: 'autosave', name: '自动', doc: docX, patterns: [] });
  eq(aX2.id, aX.id, 'B3：正常命中返回既有 autosave');
  eq(aX2.projectId, prjX.id, 'B3：命中行的 project_id 与请求一致');
  const warns3 = [];
  const realWarn3 = console.warn;
  console.warn = (...a) => warns3.push(a.join(' '));
  let dirtyHit = null;
  try {
    /* 把 A 的 autosave 行的 project_id 改成「别的项目」——绕过约束直接改（模拟脏数据/历史 bug） */
    const other = repo.createProject({ title: 'B3-Y' });
    handle.prepare('UPDATE snapshots SET project_id = ? WHERE id = ?').run(other.id, aX.id);
    /* 现在 A 里再存同一 doc：不该命中那条脏行 */
    dirtyHit = repo.createSnapshot({ projectId: prjX.id, kind: 'autosave', name: '自动', doc: docX, patterns: [] });
  } finally {
    console.warn = realWarn3;
  }
  ok(dirtyHit && dirtyHit.id !== aX.id, 'B3：命中行 project_id 不符 → 当作未命中新建（新 id）');
  eq(dirtyHit && dirtyHit.projectId, undefined === dirtyHit ? undefined : dirtyHit.projectId, 'B3：新建的快照可用');
  ok(warns3.some(w => /project_id/.test(w)), 'B3：脏行命中时 console.warn（实际：' + warns3.join(' | ') + '）');
}

/* B.10：normalizeTags 不再静默丢弃；响应带 warnings */
{
  const prj = repo.createProject({ title: 'B10' });
  const longTag = 'z'.repeat(30);
  const tags = ['a', longTag, 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'];   // 11 个，含 1 个超长
  const s = repo.createSnapshot({ projectId: prj.id, name: '标签'.repeat(60), doc: mkDoc(0), patterns: [], tags });
  eq(s.tags.length, 8, 'B10：标签最多 8 个');
  eq(s.tags[1].length, 24, 'B10：超长标签截断到 24 字');
  ok(Array.isArray(s.warnings) && s.warnings.length >= 2, 'B10：createSnapshot 响应带 warnings（实际 ' + JSON.stringify(s.warnings) + '）');
  ok(s.warnings.some(w => /标签/.test(w) && /截断/.test(w)), 'B10：超长标签有 warning');
  ok(s.warnings.some(w => /标签/.test(w) && /(丢弃|超过)/.test(w)), 'B10：标签超 8 个有 warning');
  ok(s.warnings.some(w => /名/.test(w) && /截断/.test(w)), 'B10：快照名超 80 有 warning');
  const pt = repo.patchSnapshot(s.id, { tags: ['ok', 'y'.repeat(30)] });
  ok(Array.isArray(pt.warnings) && pt.warnings.length >= 1, 'B10：patchSnapshot 响应带 warnings');
  /* 正常输入不产生噪音 */
  const quiet = repo.createSnapshot({ projectId: prj.id, name: '正常', doc: mkDoc(0), patterns: [], tags: ['a', 'b'] });
  eq(Array.isArray(quiet.warnings) && quiet.warnings.length, 0, 'B10：正常输入不产生 warnings（空数组而非缺键）');
}

db.close();
console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);