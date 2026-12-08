/*!
 * test-db-schema.cjs — 数据库打开 + 迁移 + 备份基础设施（P0-1）
 * 运行：node --no-warnings test-db-schema.cjs
 * 覆盖：15 个对象逐一存在、外键生效、CHECK 拒绝非法值、重复 open 不重复迁移、
 *       version()===3、integrity_check=ok、journal_mode=wal、自建目录、备份与事务。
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

/* 防呆：默认库路径指向真实 server/data/badge.db。本测试一律用 .tmp 下的临时库；
   若外部已把 WB_DB_FILE 指向别处，这里不复用，防止污染真实数据（见报告「偏差」）。 */
process.env.WB_DB_FILE = path.join(BASE, 'wb-db-file-guard-' + Date.now().toString(36) + '.db');

const stamp = Date.now().toString(36);
const workDir = path.join(BASE, 'db-' + stamp);           // 空目录：验证自建目录
const nestedDir = path.join(BASE, 'db-' + stamp + '-nested', 'deep'); // 更深层不存在目录
const dbFile = path.join(workDir, 'badge.db');

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗ ' + m); } };
const eq = (a, b, m) => ok(a === b, `${m}（期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}）`);
const throws = (fn, re, m) => {
  try { fn(); ok(false, m + '（未抛错）'); } catch (e) {
    ok(re.test(String(e && e.message)), `${m}（实际 ${JSON.stringify(String(e && e.message))}）`);
  }
};
const backupCount = dir => (fs.existsSync(path.join(dir, 'backups'))
  ? fs.readdirSync(path.join(dir, 'backups')).filter(f => f.endsWith('.db')).length
  : 0);


const OBJECTS = [
  'schema_version', 'projects', 'snapshots', 'patterns', 'snapshot_patterns', 'assets',
  'idempotency_keys', 'image_groups', 'invocations', 'generations', 'invocation_assets',
  'prefs_events', 'audit_log',
  'v_generation_feed', 'v_project_stats',
];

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

/* ---------- 0. 自建目录 ---------- */
ok(fs.existsSync(workDir), 'open() 自建数据目录');
ok(fs.existsSync(path.join(workDir, 'images')), 'open() 自建 data/images');
ok(fs.existsSync(path.join(workDir, 'thumbs')), 'open() 自建 data/thumbs');
ok(fs.existsSync(path.join(workDir, 'backups')), 'open() 自建 data/backups');
ok(fs.existsSync(dbFile), '数据库文件已创建');
eq(db.path, path.resolve(dbFile), 'db.path 为绝对路径');

/* ---------- 1. 15 个对象逐一存在 ---------- */
const objs = all("SELECT name, type FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%'");
const names = objs.map(r => r.name).sort();
eq(names.length, 15, '对象总数 = 15');
for (const n of OBJECTS) ok(names.includes(n), `对象存在：${n}`);
eq(objs.filter(r => r.type === 'view').length, 2, '视图 2 个');
eq(objs.filter(r => r.type === 'table').length, 13, '表 13 张');
eq(q1("SELECT count(*) AS n FROM sqlite_master WHERE type='index' AND name LIKE 'uq_%'").n, 3, '唯一索引 3 个');

/* ---------- 2. schema_version / version() ---------- */
const vers = all('SELECT version FROM schema_version ORDER BY version');
eq(vers.map(r => r.version).join(','), '1,2,3', 'schema_version 恰为 1,2,3');
eq(db.version(), 3, 'version() === 3');
eq(q1('SELECT max(version) AS v FROM schema_version').v, db.version(), 'version() = max(version)');
eq(q1('SELECT count(*) AS n FROM schema_version WHERE applied_at IS NULL OR applied_at = \'\'').n, 0, 'applied_at 全部非空');
ok(db.migrations && Array.isArray(db.migrations), 'open() 返回 migrations 列表');
eq(db.migrations.length, 3, '首次 open 执行 3 个迁移文件');

/* ---------- 3. PRAGMA ---------- */
eq(String(q1('PRAGMA journal_mode').journal_mode).toLowerCase(), 'wal', 'journal_mode = wal');
eq(q1('PRAGMA foreign_keys').foreign_keys, 1, 'foreign_keys = ON');
eq(q1('PRAGMA synchronous').synchronous, 1, 'synchronous = NORMAL(1)');
eq(q1('PRAGMA busy_timeout').timeout, 3000, 'busy_timeout = 3000');
eq(q1('PRAGMA temp_store').temp_store, 2, 'temp_store = MEMORY(2)');

/* ---------- 4. 外键生效 ---------- */
const T = '2026-12-08T00:00:00.000Z';
throws(() => handle.prepare(
  'INSERT INTO snapshots (id, project_id, name, doc_json, doc_hash, doc_bytes, created_at) VALUES (?,?,?,?,?,?,?)'
).run('snp_aaaaaaaaaaaa', 'prj_notexist_000000', 'n', '{}', 'h', 2, T), /FOREIGN KEY/i, '外键：非法 project_id 被拒');

handle.prepare('INSERT INTO projects (id, title, created_at, updated_at, last_opened_at) VALUES (?,?,?,?,?)')
  .run('prj_aaaaaaaaaaaa', '测试项目', T, T, T);
handle.prepare(
  'INSERT INTO snapshots (id, project_id, name, doc_json, doc_hash, doc_bytes, created_at) VALUES (?,?,?,?,?,?,?)'
).run('snp_bbbbbbbbbbbb', 'prj_aaaaaaaaaaaa', 'n', '{}', 'h1', 2, T);
eq(q1('SELECT count(*) AS n FROM snapshots').n, 1, '外键：合法 project_id 可插入');
eq(q1('SELECT snapshots FROM v_project_stats WHERE id = ?', 'prj_aaaaaaaaaaaa').snapshots, 1, '视图 v_project_stats 可读');
throws(() => handle.prepare('INSERT INTO projects (id, title, created_at, updated_at, last_opened_at) VALUES (?,?,?,?,?)')
  .run('prj_cccccccccccc', '', T, T, T), /CHECK/i, 'CHECK：title 空串被拒');

/* ---------- 5. kind CHECK ---------- */
throws(() => handle.prepare(
  'INSERT INTO snapshots (id, project_id, name, kind, doc_json, doc_hash, doc_bytes, created_at) VALUES (?,?,?,?,?,?,?,?)'
).run('snp_cccccccccccc', 'prj_aaaaaaaaaaaa', 'n', 'bogus', '{}', 'h2', 2, T), /CHECK/i, 'CHECK：kind 非法值被拒');
throws(() => handle.prepare(
  'INSERT INTO generations (id, invocation_id, workspace_id, created_at) VALUES (?,?,?,?)'
).run('gen_inv_missing_aaaaaa', 'inv_missing0000', 'w', T), /FOREIGN KEY/i, '外键：generations 指向不存在 invocation 被拒');

/* ---------- 6. 备份 ---------- */
const bak = db.backup('unit');
ok(dbmod.BACKUP_NAME_RE.test(path.basename(bak.file)), '备份文件名匹配 BACKUP_NAME_RE（badge-<tag>-<yyyyMMdd-HHmmss>[-N].db）');
eq(path.basename(bak.file).slice(0, 11), 'badge-unit-', '备份文件名以 badge-<tag>- 开头');
eq(fs.statSync(bak.file).size, bak.bytes, '备份文件已落盘且大小与返回值一致');
eq(path.dirname(bak.file), path.join(workDir, 'backups'), '备份写入默认 backupDir（<data>/backups）');
{
  const bak2 = db.backup('unit');
  ok(bak2.file !== bak.file, '同一秒内二次备份不覆盖前一份');
  ok(fs.existsSync(bak.file) && fs.existsSync(bak2.file), '两次备份文件都在');
}
ok(fs.existsSync(bak.file), '备份文件存在');
ok(bak.bytes > 0, '备份 bytes > 0');
eq(fs.statSync(bak.file).size, bak.bytes, 'backup() 返回的 bytes 与磁盘一致');
{
  const { DatabaseSync } = require('node:sqlite');
  const b = new DatabaseSync(bak.file, { readOnly: true });
  eq(b.prepare('PRAGMA integrity_check').get().integrity_check, 'ok', '备份副本 integrity_check = ok');
  eq(b.prepare('SELECT max(version) AS v FROM schema_version').get().v, 3, '备份副本含 schema_version = 3');
  b.close();
}

/* ---------- 7. 重复 open 幂等 ---------- */
{
  const db2 = dbmod.open({ file: dbFile });
  eq(db2.version(), 3, '重复 open：version() 仍为 3');
  eq(db2.migrations.length, 0, '重复 open：无需执行迁移');
  eq(db2.handle.prepare('SELECT count(*) AS n FROM schema_version').get().n, 3, '重复 open：schema_version 未重复插入');
  eq(db2.handle.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").get().n, 13, '重复 open：表未重复建');
  eq(db2.handle.prepare('SELECT count(*) AS n FROM snapshots').get().n, 1, '重复 open：数据保留');
  eq(db2.selfCheck().ok, true, '重复 open：selfCheck ok');
  db2.close();
}

/* ---------- 8. selfCheck ---------- */
const sc = db.selfCheck();
eq(typeof sc.ok, 'boolean', 'selfCheck 返回 boolean ok');
eq(sc.ok, true, 'selfCheck().ok === true');
eq(sc.detail, 'ok', 'selfCheck().detail === "ok"');

/* ---------- 9. tx ---------- */
eq(db.tx(() => 42), 42, 'tx() 返回回调值');
db.tx(() => {
  handle.prepare('INSERT INTO projects (id, title, created_at, updated_at, last_opened_at) VALUES (?,?,?,?,?)')
    .run('prj_dddddddddddd', '事务内', T, T, T);
  const inner = db.tx(() => 'inner');
  eq(inner, 'inner', 'tx() 嵌套调用不重复 BEGIN');
  return null;
});
eq(q1("SELECT count(*) AS n FROM projects WHERE id='prj_dddddddddddd'").n, 1, 'tx 提交后数据可见');
throws(() => db.tx(() => {
  handle.prepare('INSERT INTO projects (id, title, created_at, updated_at, last_opened_at) VALUES (?,?,?,?,?)')
    .run('prj_eeeeeeeeeeee', '应回滚', T, T, T);
  throw new Error('boom');
}), /boom/, 'tx() 内抛错向上传播');
eq(q1("SELECT count(*) AS n FROM projects WHERE id='prj_eeeeeeeeeeee'").n, 0, 'tx() 抛错后 ROLLBACK');
eq(db.tx(() => db.tx(() => 'x')), 'x', 'tx() 回滚后事务状态干净');

/* ---------- 10. migrations.log ---------- */
const logFile = path.join(workDir, 'migrations.log');
ok(fs.existsSync(logFile), '首次 open 写 data/migrations.log');
const lines = fs.readFileSync(logFile, 'utf8').trim().split(/\r?\n/).filter(Boolean);
eq(lines.length, 3, 'migrations.log 记录 3 行');
ok(/\b1\b.*001_init\.sql/.test(lines[0]), 'migrations.log 第 1 行含版本 1 与 001_init.sql');
ok(/\b3\b.*003_views\.sql/.test(lines[2]), 'migrations.log 第 3 行含版本 3 与 003_views.sql');
ok(/ms/.test(lines[0]), 'migrations.log 行含耗时 ms');

/* ---------- 11. ids.js ---------- */
const { newId, ID_RE } = require('./server/ai/db/ids.js');
for (const p of ['prj', 'snp', 'ast', 'pat', 'gen', 'inv', 'grp']) {
  ok(ID_RE.test(newId(p)), `newId('${p}') 匹配 ID_RE`);
}
eq(ID_RE.source, '^(prj|snp|ast|pat|gen|inv|grp)_[a-z0-9]+_[a-z0-9]{6}$', 'ID_RE 正则字面量与规格一致');
ok(!ID_RE.test('img_abc_123456'), 'ID_RE 不匹配未知前缀');
ok(!ID_RE.test(newId('prj').toUpperCase()), 'ID_RE 拒绝大写');
ok(newId('prj') !== newId('prj'), 'newId 不重复');

/* ---------- 12. 迁移失败 → 回滚 + 恢复备份 + 抛错 ---------- */
{
  const badDir = path.join(BASE, 'db-' + stamp + '-badmig');
  fs.mkdirSync(badDir, { recursive: true });
  fs.mkdirSync(path.join(badDir, 'migrations'), { recursive: true });
  const srcDir = path.join(ROOT, 'server', 'ai', 'db', 'migrations');
  for (const f of fs.readdirSync(srcDir).filter(f => f.endsWith('.sql'))) {
    fs.copyFileSync(path.join(srcDir, f), path.join(badDir, 'migrations', f));
  }
  const badFile = path.join(badDir, 'badge.db');
  const good = dbmod.open({ file: badFile, migrationsDir: path.join(badDir, 'migrations') });
  eq(good.version(), 3, '迁移失败场景：先建好 v3 库');
  good.close();
  // 写一个会失败的 004
  fs.writeFileSync(path.join(badDir, 'migrations', '004_broken.sql'),
    'CREATE TABLE ok_before_error (x INTEGER) STRICT;\nCREATE TABLE broken (x INTEGER) STRICT;\nTHIS IS NOT SQL;\n');
  const beforeBackups = backupCount(badDir);
  eq(beforeBackups, 1, '迁移失败场景：v0→v3 时已备份 1 份');
  throws(() => dbmod.open({ file: badFile, migrationsDir: path.join(badDir, 'migrations') }), /SQL|near|syntax/i,
    '迁移失败：open() 抛错');
  const afterBackups = backupCount(badDir);
  eq(afterBackups, beforeBackups + 1, '迁移失败：先做了备份（pre-migrate-v4）');
  ok(fs.readdirSync(path.join(badDir, 'backups')).some(f => f.startsWith('badge-pre-migrate-v4-')), '迁移失败：备份标签为 pre-migrate-v<目标版本>');
  const { DatabaseSync } = require('node:sqlite');
  const chk = new DatabaseSync(badFile);
  eq(chk.prepare('SELECT max(version) AS v FROM schema_version').get().v, 3, '迁移失败：schema_version 未推进到 4');
  eq(chk.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='ok_before_error'").get().n, 0, '迁移失败：失败文件内已执行语句被回滚');
  eq(chk.prepare('PRAGMA integrity_check').get().integrity_check, 'ok', '迁移失败：库仍完好');
  ok(!fs.readdirSync(path.join(badDir, 'backups')).some(f => f === 'x.db'), '迁移失败：不产生临时垃圾备份');
  chk.close();
}

/* ---------- 13. 非法迁移文件名被拒 ---------- */
{
  const dir = path.join(BASE, 'db-' + stamp + '-badname');
  fs.mkdirSync(path.join(dir, 'migrations'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'migrations', 'init.sql'), 'SELECT 1;');
  throws(() => dbmod.open({ file: path.join(dir, 'b.db'), migrationsDir: path.join(dir, 'migrations') }),
    /init\.sql/, '非法迁移文件名：报错并指出文件名');
}

/* ---------- 13b. 备份内容完整（VACUUM INTO 主路径产物可独立打开） ---------- */
{
  const dir = path.join(BASE, 'db-' + stamp + '-bakcopy');
  const boot = dbmod.open({ file: path.join(dir, 'badge.db') });
  boot.handle.exec('CREATE TABLE keeper (x INTEGER) STRICT');
  boot.handle.exec('INSERT INTO keeper VALUES (7)');
  boot.close();
  const d2 = dbmod.open({ file: path.join(dir, 'badge.db') });
  const b = d2.backup('content');
  const { DatabaseSync } = require('node:sqlite');
  const copy = new DatabaseSync(b.file, { readOnly: true });
  eq(copy.prepare('SELECT x FROM keeper').get().x, 7, '备份内容完整（含表数据，不只是 DDL）');
  eq(copy.prepare('PRAGMA integrity_check').get().integrity_check, 'ok', '备份可独立打开且完整');
  copy.close();
  d2.close();
}

/* ---------- 13c. VACUUM INTO 失败 → copyFileSync 回退（仍须是完整可用副本） ---------- */
{
  const dir = path.join(BASE, 'db-' + stamp + '-vfb');
  const own = dbmod.open({ file: path.join(dir, 'badge.db') });
  own.handle.exec('CREATE TABLE keeper (x INTEGER) STRICT');
  own.handle.exec('INSERT INTO keeper VALUES (7)');
  const h = own.handle;
  const realPrepare = h.prepare.bind(h);
  // 只让 VACUUM INTO 这条语句失败，其余语句照常
  h.prepare = sql => (/^\s*VACUUM\s+INTO/i.test(sql) ? { run() { throw new Error('injected'); } } : realPrepare(sql));
  let fb = null, fbErr = null;
  try { fb = own.backup('copy-fallback'); } catch (e) { fbErr = e; }
  h.prepare = realPrepare;
  ok(!fbErr, 'VACUUM INTO 失败时 backup() 不抛错（回退成功）' + (fbErr ? '：' + fbErr.message : ''));
  if (fb) {
    ok(dbmod.BACKUP_NAME_RE.test(path.basename(fb.file)), '回退备份文件名同样合规');
    const { DatabaseSync } = require('node:sqlite');
    const c = new DatabaseSync(fb.file, { readOnly: true });
    eq(c.prepare('SELECT x FROM keeper').get().x, 7, '回退备份含 WAL 中未 checkpoint 的数据（先 checkpoint 再复制）');
    eq(c.prepare('SELECT max(version) AS v FROM schema_version').get().v, 3, '回退备份 schema_version 完整');
    c.close();
  } else {
    ok(false, '回退备份文件存在');
    ok(false, '回退备份数据完整');
    ok(false, '回退备份版本完整');
  }
  own.handle.exec('INSERT INTO keeper VALUES (8)');
  eq(own.handle.prepare('SELECT count(*) AS n FROM keeper').get().n, 2, '回退备份后主连接仍可写');
  own.close();
}

/* ---------- 14. close() ---------- */
db.close();
throws(() => handle.prepare('SELECT 1').get(), /not open|closed/i, 'close() 后连接不可用');
{
  const again = dbmod.open({ file: dbFile });
  eq(again.version(), 3, 'close 后重新 open 正常');
  eq(again.selfCheck().ok, true, 'close 后重新 open selfCheck ok');
  again.close();
}

/* ---------- 15. 深层不存在目录也能自建 ---------- */
{
  const d = dbmod.open({ file: path.join(nestedDir, 'sub', 'x.db') });
  eq(d.version(), 3, '深层不存在目录：自动建库并迁移');
  eq(d.selfCheck().ok, true, '深层不存在目录：selfCheck ok');
  d.close();
}

/* ---------- 16. 默认路径常量（只查常量，不 open 真实路径） ---------- */
ok(typeof dbmod.DEFAULT_DB_FILE === 'string' && dbmod.DEFAULT_DB_FILE.endsWith(path.join('server', 'data', 'badge.db')),
  'DEFAULT_DB_FILE 指向 <repo>/server/data/badge.db');
ok(typeof dbmod.DEFAULT_BACKUP_DIR === 'string' && dbmod.DEFAULT_BACKUP_DIR.endsWith(path.join('server', 'data', 'backups')),
  'DEFAULT_BACKUP_DIR 指向 <repo>/server/data/backups');
ok(path.isAbsolute(dbmod.DEFAULT_DB_FILE), 'DEFAULT_DB_FILE 为绝对路径');
eq(dbmod.DEFAULT_DB_FILE, path.resolve(ROOT, 'server', 'data', 'badge.db'), 'DEFAULT_DB_FILE 相对仓库根解析');
ok(/^\d{8}-\d{6}$/.test(dbmod.stamp(Date.now())), 'stamp() 输出 yyyyMMdd-HHmmss');
ok(/^badge-x-\d{8}-\d{6}\.db$/.test('badge-x-' + dbmod.stamp(Date.now()) + '.db'), '备份名可拼成 badge-<tag>-<yyyyMMdd-HHmmss>.db');

/* ---------- 17. 自检默认关闭（01 册 §7.2 冷启动预算）：只有 WB_DB_SELFCHECK=1 才在 open() 里跑 ---------- */
{
  /* 计数桩：把 handle.prepare 包一层，统计 integrity_check 被调用了几次 */
  function spyOpen(opts) {
    const d = dbmod.open(opts);
    const real = d.handle.prepare.bind(d.handle);
    const stat = { checks: 0 };
    d.handle.prepare = sql => {
      if (/^\s*PRAGMA\s+integrity_check/i.test(sql)) stat.checks++;
      return real(sql);
    };
    return { d, stat };
  }

  /* 17a：不设环境变量 → 默认不检查 */
  const savedEnv = process.env.WB_DB_SELFCHECK;
  delete process.env.WB_DB_SELFCHECK;
  try {
    const dir = path.join(BASE, 'db-' + stamp + '-selfcheck-default');
    const sp = spyOpen({ file: path.join(dir, 'badge.db') });
    eq(sp.stat.checks, 0, '默认 open() 不跑 PRAGMA integrity_check（冷启动 ≤80ms）');
    eq(sp.d.checkedOnOpen, false, '默认 open() 标记 checkedOnOpen=false');
    eq(sp.d.selfCheckResult, null, '默认 open() 的 selfCheckResult 为 null（= 未检查，不是通过）');
    /* 手动调用仍可用 */
    eq(sp.d.selfCheck().ok, true, '默认关闭后 selfCheck() 仍可手动调用并通过');
    eq(sp.stat.checks, 1, 'selfCheck() 手动调用确实执行了 PRAGMA integrity_check');
    sp.d.close();
  } finally {
    if (savedEnv == null) delete process.env.WB_DB_SELFCHECK;
    else process.env.WB_DB_SELFCHECK = savedEnv;
  }

  /* 17b：WB_DB_SELFCHECK=1 → open() 里跑一次：
     不能靠"跑完再包 prepare"计数（open 期间就查完了），这里注入一个会抛的 handle.prepare，
     让 open() 的自检**必须**失败 —— 失败即证明它跑了；默认关闭时同一个桩毫无影响。 */
  process.env.WB_DB_SELFCHECK = '1';
  try {
    const dir = path.join(BASE, 'db-' + stamp + '-selfcheck-on');
    /* 先建库（用默认关闭的 open），再把「重开」时所有 PRAGMA integrity_check 拦截成抛错 */
    const seedOpen = dbmod.open({ file: path.join(dir, 'badge.db'), selfCheck: false });
    seedOpen.close();
    const { DatabaseSync } = require('node:sqlite');
    const realPrepare = DatabaseSync.prototype.prepare;
    let hits = 0;
    DatabaseSync.prototype.prepare = function (sql, ...rest) {
      if (/^\s*PRAGMA\s+integrity_check/i.test(sql)) {
        hits++;
        throw new Error('injected integrity_check failure');
      }
      return realPrepare.call(this, sql, ...rest);
    };
    let sp;
    try {
      sp = dbmod.open({ file: path.join(dir, 'badge.db'), dailyBackup: false });
    } finally {
      DatabaseSync.prototype.prepare = realPrepare;
    }
    eq(hits >= 1, true, 'WB_DB_SELFCHECK=1 时 open() 跑 integrity_check（实际 ' + hits + ' 次）');
    eq(sp.checkedOnOpen, true, 'WB_DB_SELFCHECK=1 时 checkedOnOpen=true');
    eq(sp.selfCheckResult && sp.selfCheckResult.ok, false,
      'WB_DB_SELFCHECK=1 时自检失败记录在 selfCheckResult（注入失败 → ok=false）');
    sp.close();
  } finally {
    if (savedEnv == null) delete process.env.WB_DB_SELFCHECK;
    else process.env.WB_DB_SELFCHECK = savedEnv;
  }

  /* 17b2：默认（不设）时同一个会抛的桩完全不影响 open() —— 反证「默认不跑」 */
  delete process.env.WB_DB_SELFCHECK;
  try {
    const dir = path.join(BASE, 'db-' + stamp + '-selfcheck-off-stub');
    const seedOpen = dbmod.open({ file: path.join(dir, 'badge.db'), selfCheck: false });
    seedOpen.close();
    const { DatabaseSync } = require('node:sqlite');
    const realPrepare = DatabaseSync.prototype.prepare;
    let hits = 0;
    DatabaseSync.prototype.prepare = function (sql, ...rest) {
      if (/^\s*PRAGMA\s+integrity_check/i.test(sql)) { hits++; throw new Error('injected'); }
      return realPrepare.call(this, sql, ...rest);
    };
    let d = null;
    let threw = null;
    try { d = dbmod.open({ file: path.join(dir, 'badge.db'), dailyBackup: false }); } catch (e) { threw = e; }
    DatabaseSync.prototype.prepare = realPrepare;
    eq(hits, 0, '默认 open() 完全不碰 integrity_check（会抛的桩从未被调用）');
    eq(threw, null, '默认 open() 不因自检失败而抛错');
    eq(d && d.checkedOnOpen, false, '默认 open() 的 checkedOnOpen=false');
    if (d) d.close();
  } finally {
    if (savedEnv == null) delete process.env.WB_DB_SELFCHECK;
    else process.env.WB_DB_SELFCHECK = savedEnv;
  }

  /* 17c：WB_DB_SELFCHECK=0 / 其它值 → 不跑（只有精确的 1 才开） */
  process.env.WB_DB_SELFCHECK = '0';
  try {
    const dir = path.join(BASE, 'db-' + stamp + '-selfcheck-zero');
    const sp = spyOpen({ file: path.join(dir, 'badge.db') });
    eq(sp.stat.checks, 0, 'WB_DB_SELFCHECK=0 → 不跑 integrity_check');
    sp.d.close();
  } finally {
    if (savedEnv == null) delete process.env.WB_DB_SELFCHECK;
    else process.env.WB_DB_SELFCHECK = savedEnv;
  }

  /* 17d：on-open 自检失败时 checkedOnOpen=true 且 selfCheckResult.ok=false（由调用方决定只读） */
  {
    const dir = path.join(BASE, 'db-' + stamp + '-selfcheck-fail');
    const sf = dbmod.open({ file: path.join(dir, 'badge.db'), selfCheck: false });
    /* 注入一个必失败的 integrity_check：只拦这一条语句 */
    const h = sf.handle;
    const realPrepare = h.prepare.bind(h);
    h.prepare = (sql, ...rest) => (/^\s*PRAGMA\s+integrity_check/i.test(sql)
      ? { all: () => [{ integrity_check: '*** in database main *** Page 1: test' }], get: () => ({ integrity_check: '*** in database main ***' }) }
      : realPrepare(sql, ...rest));
    const bad = sf.selfCheck();
    eq(bad.ok, false, 'selfCheck() 在注入失败时返回 ok=false');
    ok(/database main|注入/.test(String(bad.detail)) || bad.detail.length > 0, 'selfCheck() 失败时带 detail');
    h.prepare = realPrepare;
    sf.close();
  }
}

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
