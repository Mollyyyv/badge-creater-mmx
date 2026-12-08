/*!
 * db-stats.mjs — 数据统计（规格 01 册 §4）
 *
 * 用法：
 *   node scripts/db-stats.mjs [--file <badge.db>]
 *
 * 打印：库路径 / schema_version / journal_mode / 各对象行数（sqlite_master 遍历表与视图）/
 *       diskStats()（库字节、原图、缩略图、剩余空间）/ 备份目录里的备份名单。
 * 只读统计：不写库、不改任何文件（库不存在时会按 open() 语义建一个空库）。
 * 退出码：0 成功；1 失败。
 */
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const fs = require('node:fs');
const DB = require('../server/ai/db/index.js');
const { createRepo } = require('../server/ai/db/repo.js');

const USAGE = '用法：node scripts/db-stats.mjs [--file <badge.db>]';

function parseArgs(argv) {
  const out = { file: null, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--file' || a === '-f') out.file = argv[++i] || null;
    else if (a.startsWith('--file=')) out.file = a.slice(7);
    else if (a === '--help' || a === '-h') out.help = true;
    else if (/^--/.test(a)) throw new Error('未知参数：' + a);
  }
  return out;
}

function bytes(n) {
  const v = Number(n);
  if (!isFinite(v) || v < 0) return String(n);
  if (v < 1024) return v + ' B';
  if (v < 1024 * 1024) return (v / 1024).toFixed(1) + ' KB';
  if (v < 1024 * 1024 * 1024) return (v / 1024 / 1024).toFixed(1) + ' MB';
  return (v / 1024 / 1024 / 1024).toFixed(2) + ' GB';
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error('[db-stats] ' + e.message);
    console.error(USAGE);
    process.exit(2);
  }
  if (args.help) { console.log(USAGE); return; }

  const opts = { dailyBackup: false };     // 统计脚本只读，不该顺手做备份
  if (args.file) opts.file = path.resolve(args.file);
  const db = DB.open(opts);
  try {
    const repo = createRepo(db);
    const objs = db.handle.prepare(
      "SELECT name, type FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%'" +
      ' ORDER BY CASE type WHEN \'table\' THEN 0 ELSE 1 END, name').all();
    let totalRows = 0;
    const rows = [];
    for (const o of objs) {
      let n;
      try {
        n = Number(db.handle.prepare('SELECT count(*) AS n FROM "' + o.name + '"').get().n);
      } catch (e) {
        n = -1;
      }
      if (n > 0) totalRows += n;
      rows.push({ name: o.name, type: o.type, n });
    }
    const ds = repo.diskStats();
    const journal = String((db.handle.prepare('PRAGMA journal_mode').get() || {}).journal_mode || '?');
    const backupDir = db.backupDir || DB.DEFAULT_BACKUP_DIR;
    let backups = [];
    try {
      backups = fs.readdirSync(backupDir).filter(n => DB.BACKUP_NAME_RE.test(n)).sort();
    } catch (e) {
      backups = [];
    }

    console.log('数据库统计');
    console.log('  库文件     : ' + db.path);
    console.log('  数据目录   : ' + path.dirname(db.path));
    console.log('  schema 版本: ' + db.version());
    console.log('  journal    : ' + journal);
    console.log('  对象数量   : ' + rows.length + '（表 ' + rows.filter(r => r.type === 'table').length +
      ' / 视图 ' + rows.filter(r => r.type === 'view').length + '）');
    console.log('');
    console.log('  行数：');
    for (const r of rows) {
      console.log('    ' + r.name.padEnd(20, ' ') + String(r.n < 0 ? '读取失败' : r.n).padStart(8, ' '));
    }
    console.log('    ' + '合计'.padEnd(18, ' ') + String(totalRows).padStart(8, ' '));
    console.log('');
    console.log('  磁盘：');
    console.log('    数据库文件  : ' + bytes(ds.dbBytes));
    console.log('    原图 images : ' + bytes(ds.imageBytes) + '（' + ds.count + ' 个文件）');
    console.log('    缩略图      : ' + bytes(ds.thumbBytes));
    console.log('    剩余空间    : ' + (ds.free == null ? '未知' : bytes(ds.free)));
    console.log('');
    console.log('  备份目录   : ' + backupDir + '（' + backups.length + ' 份，保留策略：最近 ' +
      DB.RETAIN_RECENT + ' 份 + 每月 1 份，上限 ' + DB.MAX_BACKUPS + ' 份）');
    for (const b of backups.slice(-5)) {
      let size = 0;
      try { size = fs.statSync(path.join(backupDir, b)).size; } catch (e) { size = 0; }
      console.log('    ' + b + '  ' + bytes(size));
    }
    if (backups.length > 5) console.log('    …（更早的 ' + (backups.length - 5) + ' 份省略）');
  } finally {
    db.close();
  }
}

try {
  main();
} catch (e) {
  console.error('[db-stats] 统计失败：' + ((e && e.message) || e));
  process.exit(1);
}
