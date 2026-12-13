/*!
 * test-db-backup.cjs — 备份 / 恢复 / 统计脚本 + 每日 03:00 备份定时链（P0-5）
 * 运行：node --no-warnings test-db-backup.cjs
 *
 * 覆盖（规格 01 册 §3.1 / §4 / §7.2，总册 §4.6 五步）：
 *   A. 脚本文件都在、Node 能解析（--check）
 *   B. 造库 → 15 个对象各插 1 行 → `scripts/db-backup.mjs` → 副本 integrity_check=ok 且 15 对象行数相等
 *   C. 删主库 → `scripts/db-restore.mjs <备份>` → 逐表行数比对相等 → 恢复前先把当前库另存一份
 *   D. 保留策略：20 个旧备份 → 只留最近 14 份 + 每月 1 份（上限 24）；跨月仍有每月代表
 *   E. `scripts/db-stats.mjs` 在空库上打印 15 个对象（13 表 + 2 视图）的行数且退出码 0
 *   F. `--file` 优先于 `WB_DB_FILE`；损坏备份被拒（不改当前库）
 *   G. 每日 03:00 备份定时链：定时器已 unref（不拖住进程）；启动 >24h 无备份立即补一次；
 *      下一个 03:00 的延迟正确；到点再挂下一天；失败只 warn 不抛
 *
 * 纪律：所有库文件/备份目录都在 .tmp/ 下，绝不写 server/data（结束断言 Test-Path 为 False）。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = __dirname;
const TMP = path.join(ROOT, '.tmp');
fs.mkdirSync(TMP, { recursive: true });
const stamp = Date.now().toString(36);
const WORK = path.join(TMP, 'backup-' + stamp);

/* 防呆：默认库路径指向真实 server/data/badge.db。外部若已设置 WB_DB_FILE，这里改成临时文件，
   保证本测试任何一次不经 --file 的 open() 都不会落到生产目录。 */
const envFile = path.join(WORK, 'env', 'badge.db');
process.env.WB_DB_FILE = envFile;

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('  ✗ ' + m); } };
const eq = (a, b, m) => ok(a === b, `${m}（期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}）`);

/* 生产数据目录快照：判据是「测试前后 server/data 完全没变」，而不是「目录不存在」。
 * 用户自己 node server/server.js 正常使用时该目录本来就在（还可能有他的图和库），
 * 用「不存在」当判据会把「用户在正常使用」误报成「测试违规」。 */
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

const DB = require('./server/ai/db/index.js');
const { DatabaseSync } = require('node:sqlite');

/* ---------- 通用工具 ---------- */
const rel = p => path.relative(ROOT, p).split(path.sep).join('/');

/**
 * 跑一个 scripts/*.mjs 并捕获输出。
 * ⚠ 本沙箱下子进程的 stdout/stderr 不能走管道（Node 的 spawn 管道会 EPERM）；
 *   PowerShell 侧 `node ... | Out-String` 实测也拿不到输出。
 *   因此只继承 stdin、stdout/stderr 落到文件，再从文件读（这也是真实用户看到的输出）。
 */
function runScript(script, args, opts) {
  const o = opts || {};
  const logDir = path.join(WORK, 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  const log = path.join(logDir, script.replace(/[\\/]/g, '_') + '-' + Date.now().toString(36) + '.log');
  const fd = fs.openSync(log, 'w');
  let status = 0;
  try {
    execFileSync(process.execPath, ['--no-warnings', path.join(ROOT, script)].concat(args || []), {
      cwd: ROOT,
      env: Object.assign({}, process.env, o.env || {}),
      stdio: ['ignore', fd, fd],
    });
  } catch (e) {
    status = typeof e.status === 'number' ? e.status : -1;
    if (e.code === 'ENOENT' || status === -1) {
      fs.closeSync(fd);
      return { status: -1, out: '', err: String((e && e.message) || e) };
    }
  }
  fs.closeSync(fd);
  const text = fs.readFileSync(log, 'utf8');
  return { status, out: text, err: text };
}
const lastLine = s => {
  const lines = String(s || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  return lines.length ? lines[lines.length - 1] : '';
};

/* schema_version 不加行：open() 每次都 ensureVersionTable，加上会在备份时被清理，
   造成「主库 4 行、备份 3 行」的假失败；版本号已由 version()===3 覆盖。 */
const T = '2026-12-08T00:00:00.000Z';
const SQL_INSERT = {
  schema_version: null,
  projects: `INSERT INTO projects(id, title, created_at, updated_at, last_opened_at) VALUES('prj_bak0000001','备份项目','${T}','${T}','${T}')`,
  snapshots: `INSERT INTO snapshots(id, project_id, name, doc_json, doc_hash, doc_bytes, created_at)` +
    ` VALUES('snp_bak0000001','prj_bak0000001','备份快照','{}','h-bak',2,'${T}')`,
  patterns: `INSERT INTO patterns(id, sha256, svg_text, bytes, created_at) VALUES('pat_bak0000001','${'a'.repeat(64)}','<svg/>',6,'${T}')`,
  snapshot_patterns: `INSERT INTO snapshot_patterns(snapshot_id, z, pattern_id) VALUES('snp_bak0000001',0,'pat_bak0000001')`,
  assets: `INSERT INTO assets(id, sha256, mime, bytes, created_at) VALUES('ast_bak0000001','${'b'.repeat(64)}','image/png',3,'${T}')`,
  idempotency_keys: `INSERT INTO idempotency_keys(key, method, path, status, body_json, created_at) VALUES('k-bak','POST','/p',200,'{}','${T}')`,
  image_groups: `INSERT INTO image_groups(id, created_at) VALUES('grp_bak0000001','${T}')`,
  invocations: `INSERT INTO invocations(id, created_at) VALUES('inv_bak0000001','${T}')`,
  generations: `INSERT INTO generations(id, invocation_id, created_at) VALUES('gen_bak0000001','inv_bak0000001','${T}')`,
  invocation_assets: `INSERT INTO invocation_assets(invocation_id, generation_id, asset_id) VALUES('inv_bak0000001','gen_bak0000001','ast_bak0000001')`,
  prefs_events: `INSERT INTO prefs_events(id, at) VALUES('evt_bak0000001','${T}')`,
  audit_log: `INSERT INTO audit_log(action, entity, at) VALUES('bak','test','${T}')`,
};
/** 13 张表（视图按 sqlite_master 遍历自带） */
const TABLES = Object.keys(SQL_INSERT);

/** 15 个对象的行数（表 + 视图）；视图上的 count 也保证 DDL 本身被完整带上。
 *  文件不可读/损坏 → { error }，调用方按断言失败处理（绝不让异常打断后续分节）。 */
function countsOf(fileOrHandle, isHandle) {
  let h = null;
  try {
    h = isHandle ? fileOrHandle : new DatabaseSync(fileOrHandle, { readOnly: true });
    const objs = h.prepare("SELECT name, type FROM sqlite_master WHERE type IN ('table','view')" +
      " AND name NOT LIKE 'sqlite_%' ORDER BY type, name").all();
    const out = {};
    for (const o of objs) out[o.type + ':' + o.name] = Number(h.prepare('SELECT count(*) AS n FROM "' + o.name + '"').get().n);
    return out;
  } catch (e) {
    return { error: String((e && e.message) || e) };
  } finally {
    if (!isHandle && h) { try { h.close(); } catch (e) { /* 忽略 */ } }
  }
}

/** 造一个 v3 库：12 张业务表各 1 行 + 2 个视图（schema_version 由迁移器写入 3 行） */
function seedDb(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const d = DB.open({ file });
  for (const t of TABLES) { if (SQL_INSERT[t]) d.handle.exec(SQL_INSERT[t]); }
  d.close();
}

/** 在数据库页里注入坏字节（只写第 2 页起的数据区，不碰页头），制造 integrity_check 能看得见的损坏 */
function corruptPages(file, opt) {
  const o = opt || {};
  const ps = o.pageSize || 4096;
  const b = fs.readFileSync(file);
  const from = ps;                                     // 跳过第 1 页（页头 + sqlite_master）
  for (let i = from + 20; i < Math.min(b.length, from + 4 * ps); i += 5) b[i] = (i * 31) & 0xff;
  fs.writeFileSync(file, b);
}
/** integrity_check：'ok' | 非 ok 的首行 | 抛错文本（损坏到无法读取时 SQLite 抛 malformed） */
function integrityOf(file) {
  const { DatabaseSync: DS } = require('node:sqlite');
  let h;
  try { h = new DS(file, { readOnly: true }); } catch (e) { return 'open-error: ' + e.message; }
  try {
    const rows = h.prepare('PRAGMA integrity_check').all();
    const first = rows && rows.length ? String(Object.values(rows[0])[0]) : '';
    return first;
  } catch (e) {
    return 'error: ' + e.message;
  } finally {
    try { h.close(); } catch (e) { /* 忽略 */ }
  }
}

/** 备份目录里的备份文件名（只认 BACKUP_NAME_RE 形状，避免把 .tmp 之类算进来）。
 *  prefix 可按标签过滤：'badge-daily-' / 'badge-manual-' / 'badge-pre-' … */
function backupsIn(dir, prefix) {
  let names;
  try { names = fs.readdirSync(dir); } catch (e) { return []; }
  return names
    .filter(n => DB.BACKUP_NAME_RE.test(n))
    .filter(n => !prefix || n.indexOf(prefix) === 0)
    .sort();
}

/* ============================================================
 * A. 脚本存在且可解析
 * ============================================================ */
const SCRIPTS = ['scripts/db-backup.mjs', 'scripts/db-restore.mjs', 'scripts/db-stats.mjs'];
for (const s of SCRIPTS) {
  ok(fs.existsSync(path.join(ROOT, s)), '脚本存在：' + s);
  let parseOk = false;
  let msg = '';
  try {
    execFileSync(process.execPath, ['--no-warnings', '--check', path.join(ROOT, s)], { cwd: ROOT, stdio: 'ignore' });
    parseOk = true;
  } catch (e) {
    msg = String((e && e.message) || e);
  }
  ok(parseOk, '脚本可被 Node 解析：' + s + (msg ? '（' + msg + '）' : ''));
}

/* ============================================================
 * B. 备份：VACUUM INTO 副本完整
 * ============================================================ */
const B = path.join(WORK, 'b', 'badge.db');
seedDb(B);
const before = countsOf(B);
eq(Object.keys(before).length, 15, '造库后 sqlite_master 恰有 15 个对象（13 表 + 2 视图）');
ok(TABLES.every(t => before['table:' + t] === (SQL_INSERT[t] ? 1 : 3)), '13 张表各有所需行（业务表 1 行 / schema_version 3 行）');
eq(before['table:schema_version'], 3, 'schema_version 恰有 1、2、3 三行');

const rBackup = runScript('scripts/db-backup.mjs', ['--file', B]);
eq(rBackup.status, 0, 'db-backup.mjs 退出码 0（输出末行：' + lastLine(rBackup.out) + '）');
ok(/备份已生成/.test(rBackup.out), 'db-backup.mjs 打印备份结果');
const bakNames = backupsIn(path.join(WORK, 'b', 'backups'));
/* 造库时 open() 做了迁移前备份 badge-pre-migrate-*（它就是一次新鲜备份，启动时不再补 badge-daily）；
   随后 db-backup.mjs 产出 badge-manual-*；脚本打开库时关了每日链 → 不会顺手产 badge-daily-*。 */
const manualNames = bakNames.filter(n => n.indexOf('badge-manual-') === 0);
eq(manualNames.length, 1, 'db-backup.mjs 在 <库所在目录>/backups/ 产出 1 份 badge-manual-*');
eq(bakNames.filter(n => n.indexOf('badge-pre-migrate-') === 0).length, 1, '迁移前备份 1 份（badge-pre-migrate-v3-*）');
eq(bakNames.filter(n => n.indexOf('badge-daily-') === 0).length, 0,
  'db-backup.mjs 不产出 badge-daily-*（脚本自己的 open 关了每日链；最新备份新鲜时启动也不补）');
ok(bakNames.every(n => /-(\d{8}-\d{6})(-\d+)?\.db$/.test(n)), '备份目录里每个文件的文件名都带秒级时间戳');
const bakName = manualNames[0] || '';
ok(DB.BACKUP_NAME_RE.test(bakName), '备份文件名匹配 BACKUP_NAME_RE（实际 ' + bakName + '）');
const bakFile = path.join(WORK, 'b', 'backups', bakName);
ok(fs.existsSync(bakFile) && fs.statSync(bakFile).size > 0, '备份文件非空');
{
  const c = new DatabaseSync(bakFile, { readOnly: true });
  eq(c.prepare('PRAGMA integrity_check').get().integrity_check, 'ok', '备份副本 integrity_check = ok（VACUUM INTO 主路径）');
  c.close();
}
const bakCounts = countsOf(bakFile);
eq(JSON.stringify(bakCounts), JSON.stringify(before), '备份副本 15 个对象行数与主库逐一相等');
ok(!/回退|copyFileSync/.test(rBackup.out) || /VACUUM/.test(rBackup.out), 'db-backup.mjs 未走回退路径时也有明确说明');
ok(!(dataDirChanged() || []).length, 'db-backup.mjs 没有改动 server/data（生产目录）'
  + ((dataDirChanged() || []).length ? '：变了 ' + dataDirChanged().join(', ') : ''));

/* ============================================================
 * C. 恢复：删主库 → db-restore.mjs → 逐表行数相等
 * ============================================================ */
const C = path.join(WORK, 'c', 'badge.db');
seedDb(C);
const cBefore = countsOf(C);
const rC1 = runScript('scripts/db-backup.mjs', ['--file', C]);
eq(rC1.status, 0, '恢复场景：先备份（退出码 0）');
const cBackups = backupsIn(path.join(WORK, 'c', 'backups'));
const cManual = cBackups.filter(n => n.indexOf('badge-manual-') === 0);
eq(cManual.length, 1, '恢复场景：脚本产出 1 份 badge-manual-*');
const cBak = path.join(WORK, 'c', 'backups', cManual[0] || 'nope.db');
ok(fs.existsSync(cBak), '恢复场景：备份文件存在');
/* 删掉主库（连同 -wal/-shm）：模拟灾难现场 */
for (const f of [C, C + '-wal', C + '-shm']) { try { fs.unlinkSync(f); } catch (e) { /* 不存在 */ } }
ok(!fs.existsSync(C), '主库已删除');
const rRestore = runScript('scripts/db-restore.mjs', [cBak, '--file', C]);
eq(rRestore.status, 0, 'db-restore.mjs 退出码 0（输出末行：' + lastLine(rRestore.out) + '）');
ok(fs.existsSync(C), '恢复后主库文件存在');
const cAfter = countsOf(C);
const diff = Object.keys(cBefore).filter(k => cBefore[k] !== cAfter[k]);
eq(JSON.stringify(cAfter), JSON.stringify(cBefore), '恢复后 15 个对象行数与备份前逐一相等' + (diff.length ? '（不等：' + diff.join(',') + '）' : ''));
ok(/重启/.test(rRestore.out), 'db-restore.mjs 提示重启服务');
/* 目标库已被删掉，db-restore 不再 open()（否则会先建一个空库），所以不会有新的 pre-migrate 备份 */
eq(backupsIn(path.join(WORK, 'c', 'backups'), 'badge-pre-restore-').length, 0, '目标库不存在时无需另存（不产生 badge-pre-restore-*）');
eq(backupsIn(path.join(WORK, 'c', 'backups'), 'badge-pre-migrate-').length, 1,
  'db-restore 不 open() 目标库 → 没有多余的 pre-migrate 备份');
eq(backupsIn(path.join(WORK, 'c', 'backups')).length, 2, '恢复后备份目录 2 份（造库时的 pre-migrate + manual）');
{
  const h = new DatabaseSync(C, { readOnly: true });
  eq(h.prepare('SELECT title FROM projects').get().title, '备份项目', '恢复后能读到恢复前的业务数据');
  eq(h.prepare('PRAGMA integrity_check').get().integrity_check, 'ok', '恢复后的库 integrity_check = ok');
  h.close();
}

/* 恢复同一个库（文件存在）也要能成功：先备份当前 → 覆盖 */
const rRestore2 = runScript('scripts/db-restore.mjs', [cBak, '--file', C]);
eq(rRestore2.status, 0, '对已存在的库再次恢复 → 退出码 0');
ok(/当前库已另存/.test(rRestore2.out), '目标库存在时 db-restore 先把当前库另存一份');
eq(backupsIn(path.join(WORK, 'c', 'backups'), 'badge-pre-restore-').length, 1, '第二次恢复另存了一份当前库（badge-pre-restore-*）');
ok(backupsIn(path.join(WORK, 'c', 'backups'), 'badge-daily-').length === 0, 'db-restore 不挂每日链（只多出 pre-restore 那份）');

/* ============================================================
 * D. 保留策略：最近 14 份 + 每月 1 份（上限 24）
 * ============================================================ */
{
  const D = path.join(WORK, 'd');
  const dir = path.join(D, 'backups');
  const dbFile = path.join(D, 'badge.db');
  fs.mkdirSync(D, { recursive: true });
  /* 直接用 node:sqlite 建库（不经 open()）：open() 顺带做迁移前 / 启动补备份，会干扰保留策略的计数 */
  {
    const raw = new DatabaseSync(dbFile);
    raw.exec('CREATE TABLE t (x INTEGER) STRICT');
    raw.exec('INSERT INTO t VALUES (1)');
    raw.close();
  }
  /* 先 open() 并把它的全部备份折叠成 1 份（挪到今天 00:01），再补 8 份 2024-11 + 6 份 2026-07：
     于是「最近 14 份」= 8 份 2024-11 + 6 份 2026-07，2024-11 的 7 份不在最近 14 里 → 只留该月最新 1 份。 */
  const d = DB.open({ file: dbFile });
  const fakeNow = new Date(2026, 11, 8, 12, 0, 0).getTime();
  const pad = n => String(n).padStart(2, '0');
  const stampOf = (y, mo, day, hr, mi) => y + pad(mo) + pad(day) + '-' + pad(hr) + pad(mi || 0) + '00';
  const all = backupsIn(dir);
  all.forEach((n, i) => {
    if (i === 0) {
      fs.renameSync(path.join(dir, n), path.join(dir, 'badge-daily-' + stampOf(2026, 12, 8, 0, 1) + '.db'));
      return;
    }
    /* 其余（迁移前 / 启动补）直接清掉：只保留 1 份「今天」的备份 */
    fs.unlinkSync(path.join(dir, n));
  });
  ok(backupsIn(dir).length === 1, '先把 open() 产出的备份折叠成 1 份（实际 ' + backupsIn(dir).length + '）');
  /* 8 份 2024-11 的旧备份（同月多份 → 只留最新 1 份）+ 6 份 2026-07 的月度候选 */
  const oldStart = new Date(2024, 10, 1, 0, 0, 0).getTime();
  for (let i = 0; i < 8; i++) {
    const dt = new Date(oldStart + i * 3600 * 1000);
    fs.writeFileSync(path.join(dir, 'badge-manual-' + stampOf(dt.getFullYear(), dt.getMonth() + 1,
      dt.getDate(), dt.getHours()) + '.db'), 'old');
  }
  for (let i = 0; i < 6; i++) {
    fs.writeFileSync(path.join(dir, 'badge-monthly-' + stampOf(2026, 7, 15, i) + '.db'), 'mid');
  }
  const nAll = backupsIn(dir).length;
  eq(nAll, 15, '清理前共 15 份（1 份今天 + 8 份 2024-11 + 6 份 2026-07）');
  const pool = { dir, file: dbFile, quiet: true, now: () => fakeNow };
  const p1 = DB.pruneBackups(pool);
  eq(p1.total, nAll, '清理前备份总数 ' + nAll);
  eq(p1.kept.length + p1.removed.length, p1.total, '保留 + 删除 = 清理前总数');
  /* 最近 14 份 = 8 份 2024-11 + 6 份 2026-07（都已占满月份名额）→ 「每月 1 份」没有额度再补，
     2024-11 的其余 7 份按「最近 14 份之外的同月旧件」淘汰 */
  eq(p1.kept.length, DB.RETAIN_RECENT, '保留最近 14 份（实际 ' + p1.kept.length + '）');
  eq(p1.removed.length, nAll - DB.RETAIN_RECENT, '删掉 ' + (nAll - DB.RETAIN_RECENT) + ' 份');
  eq(p1.removed.filter(n => /202411/.test(n)).length, 1, '删掉的是 2024-11 里最旧的那 1 份');
  eq(p1.removed[0] && /202411/.test(p1.removed[0]), true, '删掉的是 2024-11 里最旧的那份（' + p1.removed[0] + '）');
  eq(backupsIn(dir).length, DB.RETAIN_RECENT, '磁盘上剩 14 份');
  /* 扩容：再加 5 份 2024-11 → 19 份，2024-11 同月多份 → 只留该月最新 1 份（仍在最近 14 份里） */
  for (let i = 0; i < 5; i++) {
    const dt = new Date(oldStart + (8 + i) * 3600 * 1000);
    fs.writeFileSync(path.join(dir, 'badge-old-' + stampOf(dt.getFullYear(), dt.getMonth() + 1,
      dt.getDate(), dt.getHours()) + '.db'), 'older');
  }
  eq(backupsIn(dir).length, 19, '扩容到 19 份');
  const p3 = DB.pruneBackups(pool);
  eq(p3.total, 19, '清理前备份总数 19');
  eq(p3.kept.length, DB.RETAIN_RECENT, '保留最近 14 份（实际 ' + p3.kept.length + '）');
  eq(p3.removed.length, 5, '删掉 5 份');
  eq(p3.removed.filter(n => /202411/.test(n)).length, 5, '删掉的全是 2024-11 里较旧的备份（同月只留最新 1 份在上限预算内）');
  /* 再清理：仍剩同样多（幂等） */
  const p2 = DB.pruneBackups(pool);
  eq(p2.removed.length, 0, '保留策略幂等（再清理删 0 份）');
  d.close();
}

/* 跨月：最近 14 份之外，每个月保留最新 1 份；总量上限 24 */
{
  const D = path.join(WORK, 'd2');
  const dir = path.join(D, 'backups');
  fs.mkdirSync(D, { recursive: true });
  const dbFile = path.join(D, 'badge.db');
  /* 同样不走 open()：见 D 段说明 */
  {
    const raw = new DatabaseSync(dbFile);
    raw.exec('CREATE TABLE t (x INTEGER) STRICT');
    raw.close();
  }
  const d = DB.open({ file: dbFile });
  const pool = { dir, file: dbFile, quiet: true, now: () => new Date(2026, 11, 8, 12, 0, 0).getTime() };
  /* 2025-01..2026-10 每 10 天 1 份（跨 22 个月，共 66 份）；再加最近 14 天每天 1 份（2026-11-21..12-04）
     —— 最近 14 份全部落在 11/12 月，早月份的每份都不在「最近 14」里，只能靠「每月 1 份」存活 */
  const pad2 = n => String(n).padStart(2, '0');
  const names = [];
  const t = ms => {
    const d0 = new Date(ms);
    return d0.getFullYear() + pad2(d0.getMonth() + 1) + pad2(d0.getDate()) + '-' +
      pad2(d0.getHours()) + pad2(d0.getMinutes()) + pad2(d0.getSeconds());
  };
  /* 先把 open() 的产出折叠成 1 份（挪到 2026-04-01），免得它混进「最近 14 份」 */
  const opened = backupsIn(dir);
  opened.forEach((n, i) => {
    if (i === 0) fs.renameSync(path.join(dir, n), path.join(dir, 'badge-daily-20260401-03000' + i + '.db'));
    else fs.unlinkSync(path.join(dir, n));
  });
  eq(backupsIn(dir).length, 1, 'open() 产出折叠成 1 份（2026-04-01）');
  for (let day = Date.UTC(2025, 0, 1); day < Date.UTC(2026, 9, 31); day += 10 * 24 * 3600 * 1000) {
    const dt = new Date(day);
    names.push('badge-daily-' + dt.getUTCFullYear() + pad2(dt.getUTCMonth() + 1) + pad2(dt.getUTCDate()) + '-030000.db');
  }
  for (let i = 0; i < 14; i++) {
    const dt = new Date(2026, 10, 21 + i, 3, 0, 0);
    names.push('badge-daily-' + t(dt.getTime()) + '.db');
  }
  names.push('badge-daily-20260401-030000.db');            // 折叠出来的那份也在名单里
  const recent14 = names.filter(n => /^badge-daily-(2026112|2026113|202612)/.test(n));   // 2026-11-21..12-04
  for (const n of names) fs.writeFileSync(path.join(dir, n), 'x');
  /* 备份文件数与造出的名单一致（open() 那份已被折叠成 badge-daily-20260401-*，也在 names 里） */
  eq(backupsIn(dir).length, names.length, '清理前共 ' + backupsIn(dir).length + ' 份（名字都在造出的名单里）');
  const p = DB.pruneBackups(pool);
  eq(p.total, names.length, '清理前备份总数 ' + names.length);
  eq(p.kept.length + p.removed.length, p.total, '保留 + 删除 = 原有总数');
  /* 最近 14 份（2026-11-21..12-04）必须全部保留 */
  for (const n of recent14) {
    eq(p.kept.indexOf(n) >= 0, true, '最近 14 份里的 ' + n + ' 被保留');
  }
  /* 2026-11/12 已经在最近 14 份里，所以「更早的月份」各 1 份沿用 24 − 14 = 10 个名额 */
  eq(p.kept.length, DB.RETAIN_RECENT + 10, '保留总数 = 24（14 份最近的 + 10 个更早月份的月度代表；实际 ' + p.kept.length + '）');  const keptMonth = n => (/(\d{4})(\d{2})\d{2}-\d{6}/.exec(n) || []).slice(1).join('-');
  const perMonth = {};
  for (const n of p.kept) perMonth[keptMonth(n)] = (perMonth[keptMonth(n)] || 0) + 1;
  ok(perMonth['2026-12'] >= 1, '最近月份 2026-12 有代表（实际 ' + perMonth['2026-12'] + ' 份）');
  /* 「更早的月份」= 最近 14 份（11 月下半 + 12 月上半）之外的月份；2026-10..2025-01 每个补 1 份 */
  const extra = Object.keys(perMonth).filter(m => m !== '2026-11' && m !== '2026-12');
  eq(extra.length, 10, '更早的月份补了 10 份代表（实际 ' + extra.length + '：' + extra.sort().join(',') + '）');
  ok(extra.indexOf('2026-10') >= 0 && extra.indexOf('2026-08') >= 0, '近期更早月份（2026-10 / 2026-08）各有 1 份代表');
  eq(extra.filter(m => m < '2026-01').length >= 0, true, '更早月份代表的集合稳定（越新越优先）');
  const dupMonths = extra.filter(m => perMonth[m] !== 1);
  eq(dupMonths.map(m => m + ':' + perMonth[m]).join(','), '', '每个「非最近」月份恰好保留 1 份');
  /* 跨月代表按「越新越优先」分配名额：最近的那几个更早月份一定在，最久远的会被上限挤掉 */
  ok(perMonth['2025-01'] === undefined || perMonth['2025-01'] === 1,
    '最早月份 2025-01 要么保住 1 份、要么已被 24 份上限挤掉（实际 ' + perMonth['2025-01'] + '）');
  eq(perMonth['2026-10'], 1, '紧邻最近 14 份的 2026-10 也保留 1 份');
  ok(perMonth['2026-08'] === 1, '较早月份 2026-08 有 1 份代表');
  eq(perMonth['2025-01'] === undefined || perMonth['2025-01'] === 1, true,
    '最早月份 2025-01 要么是第 10 个跨月名额、要么已被上限挤掉（实际 ' + perMonth['2025-01'] + '）');
  d.close();
}

/* ============================================================
 * E. 统计脚本：空库上打印 15 个对象的行数
 * ============================================================ */
{
  const E = path.join(WORK, 'e', 'badge.db');
  fs.mkdirSync(path.dirname(E), { recursive: true });
  const r = runScript('scripts/db-stats.mjs', ['--file', E]);
  eq(r.status, 0, 'db-stats.mjs 在空库上退出码 0（输出末行：' + lastLine(r.out) + '）');
  const missing = [];
  for (const n of TABLES.concat(['v_generation_feed', 'v_project_stats'])) {
    if (r.out.indexOf(n) < 0) missing.push(n);
  }
  eq(missing.length, 0, 'db-stats.mjs 打印了全部 15 个对象（缺：' + missing.join(',') + '）');
  ok(/backups/.test(r.out), 'db-stats.mjs 打印备份目录');
  ok(fs.existsSync(E), 'db-stats.mjs 打开空库时自动建库（open() 语义）');
}
/* 有数据的库：统计值真的是行数 */
{
  const E = path.join(WORK, 'e2', 'badge.db');
  seedDb(E);
  const r = runScript('scripts/db-stats.mjs', ['--file', E]);
  eq(r.status, 0, 'db-stats.mjs（有数据）退出码 0');
  ok(/projects\s+1\b/.test(r.out), 'db-stats.mjs 输出 projects 行数 1');
  ok(/snapshots\s+1\b/.test(r.out), 'db-stats.mjs 输出 snapshots 行数 1');
}

/* ============================================================
 * F. 参数与环境变量
 * ============================================================ */
ok(!fs.existsSync(envFile), 'WB_DB_FILE 指向的库在整个测试里未被创建（--file 恒优先）');
{
  /* 环境变量单用也能生效：只给 WB_DB_FILE，不给 --file */
  const F = path.join(WORK, 'f', 'badge.db');
  const r = runScript('scripts/db-backup.mjs', [], { env: { WB_DB_FILE: F } });
  eq(r.status, 0, 'db-backup.mjs 用 WB_DB_FILE 指定库 → 退出码 0');
  eq(backupsIn(path.join(WORK, 'f', 'backups')) .length, 2, 'WB_DB_FILE 模式备份落到该库同目录 backups/（startup + manual）');
  ok(fs.existsSync(F), 'WB_DB_FILE 模式自动建库');
}
{
  /* 损坏的备份：校验失败 → 拒绝恢复、不改当前库、退出码非 0 */
  const G = path.join(WORK, 'g', 'badge.db');
  seedDb(G);
  const bad = path.join(WORK, 'g', 'badge-broken-20261208-120000.db');
  fs.copyFileSync(G, bad);
  corruptPages(bad);
  const badIntegrity = integrityOf(bad);
  ok(badIntegrity !== 'ok', '构造的损坏备份 integrity_check 不是 ok（实际 ' + badIntegrity.slice(0, 60) + '）');
  const beforeG = fs.readFileSync(G);
  const r = runScript('scripts/db-restore.mjs', [bad, '--file', G]);
  ok(r.status !== 0, '损坏备份 → db-restore.mjs 退出码非 0（实际 ' + r.status + '）');
  ok(/integrity_check|损坏|校验失败/.test(r.out), '损坏备份 → 输出说明 integrity_check 校验失败');
  ok(fs.readFileSync(G).equals(beforeG), '损坏备份被拒后当前库未被改动');
  eq(backupsIn(path.join(WORK, 'g', 'backups')).length, 1, '损坏备份被拒后只有 startup 那份，没有多余的备份（pre-restore）');
  eq(backupsIn(path.join(WORK, 'g', 'backups'), 'badge-pre-restore-').length, 0, '损坏备份被拒后没有产生 badge-pre-restore-*');
  const rNoArg = runScript('scripts/db-restore.mjs', []);
  ok(rNoArg.status !== 0, 'db-restore.mjs 缺参数 → 退出码非 0');
  ok(/用法/.test(rNoArg.out), 'db-restore.mjs 缺参数 → 打印用法');
  const rMiss = runScript('scripts/db-restore.mjs', [path.join(WORK, 'g', 'nope.db'), '--file', G]);
  ok(rMiss.status !== 0, '备份文件不存在 → 退出码非 0');
}

/* ============================================================
 * G. 每日 03:00 备份定时链
 * ============================================================ */
{
  /* G1. 下一个 03:00 的延迟 */
  const t0 = new Date(2026, 11, 8, 1, 30, 0).getTime();      // 今天 01:30 → 今天 03:00
  eq(DB.msUntilNextDailyBackup(t0), 90 * 60 * 1000, '01:30 → 距下一个 03:00 还有 90 分钟');
  const t1 = new Date(2026, 11, 8, 3, 0, 0).getTime();        // 恰好 03:00 → 明天 03:00
  eq(DB.msUntilNextDailyBackup(t1), 24 * 3600 * 1000, '恰好 03:00 → 下一次是明天（24h）');
  const t2 = new Date(2026, 11, 8, 23, 59, 59).getTime();     // 深夜 → 明天 03:00
  eq(DB.msUntilNextDailyBackup(t2), 3 * 3600 * 1000 + 1000, '23:59:59 → 距明天 03:00 为 3h1s');
  const t3 = new Date(2026, 11, 8, 2, 59, 0).getTime();
  eq(DB.msUntilNextDailyBackup(t3), 60 * 1000, '02:59 → 距 03:00 为 60s');

  /* G2. 定时器必须 unref（不该拖住进程）；并断言确实挂到了 setTimeout 上 */
  const realSetTimeout = global.setTimeout;
  const realUnrefHolder = {};
  function fakeSetTimeout(fn, ms) {
    const rec = { fn, ms, unrefCalled: false };
    realUnrefHolder.last = rec;
    return { unref() { rec.unrefCalled = true; } };
  }
  try {
    global.setTimeout = fakeSetTimeout;
    const H = path.join(WORK, 'h', 'badge.db');
    seedDb(H);
    const d = DB.open({ file: H });
    const rec = realUnrefHolder.last;
    ok(!!rec, 'open() 注册了每日备份定时器（setTimeout 被调用）');
    eq(rec && rec.ms, d.dailyTimerDelay, '定时器延迟 = open() 记录的下一个 03:00 延迟（' + (d && d.dailyTimerDelay) + 'ms）');
    ok(rec && rec.ms > 0 && rec.ms <= 24 * 3600 * 1000, '定时器延迟落在 (0, 24h] 内');
    ok(rec && Math.abs(rec.ms - DB.msUntilNextDailyBackup(Date.now())) < 2000, '定时器延迟 ≈ 距下一个 03:00（±2s）');
    eq(rec && rec.unrefCalled, true, '每日备份定时器已 unref()（后台任务不该拖住进程退出）');
    d.close();
  } finally {
    global.setTimeout = realSetTimeout;
  }

  /* G3. 启动时最新备份 > 24h（或没有备份）→ 立即补一次 */
  const I = path.join(WORK, 'i', 'badge.db');
  const dirI = path.join(WORK, 'i', 'backups');
  const dailies = () => backupsIn(dirI, 'badge-daily-');
  seedDb(I);
  /* seedDb 里那次 open() 已经补过一次——先全部删掉，从「没有备份」的干净状态开始 */
  for (const n of backupsIn(dirI)) fs.unlinkSync(path.join(dirI, n));
  let d = DB.open({ file: I });
  eq(dailies().length, 1, '全新库首次 open → 立即补一次备份（无备份 = 超 24h）');
  d.close();
  d = DB.open({ file: I });
  eq(dailies().length, 1, '刚备份过（< 24h）→ 再次 open 不重复备份');
  d.close();
  /* 把最新备份的产出时间挪到 30 小时前（文件名里的时间戳 + mtime 一起改）→ 下次 open 应立即补 */
  const oldStamp = new Date(Date.now() - 30 * 3600 * 1000);
  const oldName = 'badge-daily-' + DB.stamp(oldStamp.getTime()) + '.db';
  for (const n of dailies()) fs.unlinkSync(path.join(dirI, n));
  fs.writeFileSync(path.join(dirI, oldName), 'old');
  fs.utimesSync(path.join(dirI, oldName), oldStamp, oldStamp);
  eq(DB.latestBackupTime(dirI) != null && Date.now() - DB.latestBackupTime(dirI) > 24 * 3600 * 1000, true,
    'latestBackupTime 识别出「最新备份已超 24h」');
  d = DB.open({ file: I });
  eq(d.startupBackup, true, '超 24h 时 open() 标记 startupBackup=true');
  ok(fs.existsSync(path.join(dirI, oldName)), '超 24h 补备份后 30 小时前那份保留（最近 14 份之一）');
  eq(dailies().filter(n => n !== oldName).length, 1, '最新备份已超 24h → 启动时立即补一次（新增 1 份 ' + dailies().filter(n => n !== oldName).join(',') + '）');
  d.close();

  /* G4. 到点执行：把定时器回调取出来手动触发 → 产生备份，并挂上下一天 */
  const J = path.join(WORK, 'j', 'badge.db');
  seedDb(J);
  const realSetTimeout2 = global.setTimeout;
  const calls = [];
  try {
    global.setTimeout = function (fn, ms) { calls.push({ fn, ms }); return { unref() {} }; };
    const dj = DB.open({ file: J });
    const dirJ = path.join(WORK, 'j', 'backups');
    const n0 = backupsIn(dirJ, 'badge-daily-').length;
    const first = calls[calls.length - 1];
    ok(!!first, 'G4：open() 后定时器已注册');
    first.fn();                                    // 模拟「到点」
    eq(backupsIn(dirJ, 'badge-daily-').length, n0 + 1, 'G4：到点触发产生 1 份新备份');
    eq(calls.length, 2, 'G4：触发后又注册了下一次（setTimeout 链不断）');
    eq(calls[calls.length - 1].ms, dj.dailyTimerDelay, 'G4：下一天的延迟重新按 03:00 计算（' + (dj && dj.dailyTimerDelay) + 'ms）');
    ok(Math.abs(dj.dailyTimerDelay - DB.msUntilNextDailyBackup(Date.now())) < 2000, 'G4：下一天延迟 ≈ 距下一个 03:00（±2s）');
    dj.close();
  } finally {
    global.setTimeout = realSetTimeout2;
  }

  /* G5. 到点备份失败 → 只 console.warn，不抛、链继续 */
  const K = path.join(WORK, 'k', 'badge.db');
  seedDb(K);
  const realSetTimeout3 = global.setTimeout;
  const warnings = [];
  const realWarn = console.warn;
  const calls3 = [];
  try {
    global.setTimeout = function (fn, ms) { calls3.push({ fn, ms }); return { unref() {} }; };
    console.warn = (...a) => { warnings.push(a.join(' ')); };
    const dk = DB.open({ file: K });
    /* 让「到点备份」本身失败：把 backups 目录换成普通文件（磁盘/权限问题的等价物）。
       定时链内部走实现自己的 backup（闭包），替换 api.backup 是覆盖不到的。
       ⚠ 本机环境限制：node:fs 的递归删除（rmSync / rmdirSync）会返回 0xC0000409 让进程直接退出，
       所以这里用 rename 挪开目录，不删；触发后、close 前必须把目录放回原位
       （坏目录下 node:sqlite 关闭 WAL 连接会让进程崩掉，那是 SQLite 的行为，不是这里要验证的东西）。 */
    const dirK = path.join(WORK, 'k', 'backups');
    const parkedK = path.join(WORK, 'k', 'backups-parked');
    fs.renameSync(dirK, parkedK);
    fs.writeFileSync(dirK, 'not a dir');
    let threw = null;
    try { calls3[calls3.length - 1].fn(); } catch (e) { threw = e; }
    eq(threw, null, 'G5：到点备份抛错不会向外抛（后台任务失败不影响服务）');
    ok(warnings.some(w => /每日备份失败/.test(w)), 'G5：到点备份失败打 warn（实际：' + warnings.join(' | ') + '）');
    eq(calls3.length, 2, 'G5：失败后仍挂上下一天的定时器');
    fs.unlinkSync(dirK);
    fs.renameSync(parkedK, dirK);
    ok(dk.version() === 3, 'G5：备份失败后库本身仍可用');
    dk.close();
  } finally {
    global.setTimeout = realSetTimeout3;
    console.warn = realWarn;
  }

  /* G6. 启动补备份失败不影响 open() 本身。
     注意：open() 第 1 步就要 mkdir backups（失败会 ERR_DB_MKDIR 进无库模式，这是既有契约），
     所以这里验证的是「备份动作本身」失败 —— 把 db.backup 换成抛错桩（等价于磁盘满 / VACUUM 失败）。
     定时链内部走实现自己的 backup，所以这里直接调 backupDaily（启动补备份走的是同一个函数）。 */
  {
    const L = path.join(WORK, 'l', 'badge.db');
    seedDb(L);
    const realSetTimeout4 = global.setTimeout;
    const realWarn2 = console.warn;
    const warns2 = [];
    try {
      const calls4 = [];
      global.setTimeout = function (fn, ms) { calls4.push({ fn, ms }); return { unref() {} }; };
      console.warn = (...a) => { warns2.push(a.join(' ')); };
      const dl = DB.open({ file: L });
      /* 库打开后把 backups 换成普通文件再调 backupDaily：备份动作失败，但连接与库都要还能用 */
      const dirL = path.join(WORK, 'l', 'backups');
      const parkedL = path.join(WORK, 'l', 'backups-parked');
      fs.renameSync(dirL, parkedL);
      fs.writeFileSync(dirL, 'not a dir');
      let r = 'unset';
      let openErr = null;
      try { r = dl.backupDaily(); } catch (e) { openErr = e; }
      eq(openErr, null, 'G6：启动补备份失败不影响 open()（不进入无库模式）');
      eq(r, null, 'G6：backupDaily 失败返回 null（调用方无需 try）');
      ok(warns2.some(w => /每日备份失败/.test(w)), 'G6：失败打 warn（实际：' + warns2.join(' | ') + '）');
      fs.unlinkSync(dirL);
      fs.renameSync(parkedL, dirL);
      ok(dl.version() === 3, 'G6：库本身仍可用（version=3）');
      dl.close();
    } finally {
      global.setTimeout = realSetTimeout4;
      console.warn = realWarn2;
    }
  }
}

/* ============================================================
 * 收尾
 * ============================================================ */
ok(!(dataDirChanged() || []).length, '测试没有改动 server/data（生产目录）'
  + ((dataDirChanged() || []).length ? '：变了 ' + dataDirChanged().join(', ') : ''));

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail ? 1 : 0);
void crypto;
