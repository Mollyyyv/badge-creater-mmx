/*!
 * db-restore.mjs — 从备份恢复（规格 01 册 §4 / 总册 §4.6 步骤 4）
 *
 * 用法（**先停掉服务**，否则 WAL/文件锁会让恢复结果不可预期）：
 *   node scripts/db-restore.mjs <备份文件> [--file <badge.db>] [--no-backup]
 *
 * 流程：
 *   ① 打开备份文件（只读）跑 PRAGMA integrity_check，首行必须恰为 'ok' —— 不然直接拒绝，不动当前库；
 *   ② 把当前库另存一份 badge-pre-restore-<时间>.db（同一备份目录，走同一保留策略）；--no-backup 可跳过；
 *   ③ 用备份覆盖当前库（先关连接、删 -wal/-shm，再 copyFileSync）；
 *   ④ 重新打开做一次完整性自检，并提示重启服务。
 * 退出码：0 成功；1 备份缺失/损坏/恢复失败。绝不在校验失败时覆盖当前库。
 */
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const DB = require('../server/ai/db/index.js');

const USAGE = '用法：node scripts/db-restore.mjs <备份文件> [--file <badge.db>] [--no-backup]';

function parseArgs(argv) {
  const out = { backup: null, file: null, noBackup: false, help: false };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--file' || a === '-f') out.file = argv[++i] || null;
    else if (a.startsWith('--file=')) out.file = a.slice(7);
    else if (a === '--no-backup') out.noBackup = true;
    else if (a === '--help' || a === '-h') out.help = true;
    else if (/^--/.test(a)) throw new Error('未知参数：' + a);
    else rest.push(a);
  }
  out.backup = rest[0] || null;
  if (rest.length > 1) throw new Error('参数多余：' + rest.slice(1).join(' '));
  return out;
}

/** integrity_check：首行恰为 'ok' 才算完好；抛错（malformed）也算失败 */
function checkIntegrity(file) {
  let h;
  try {
    h = new DatabaseSync(file, { readOnly: true });
  } catch (e) {
    return { ok: false, detail: '无法打开：' + ((e && e.message) || e) };
  }
  try {
    const rows = h.prepare('PRAGMA integrity_check').all();
    const lines = (rows || []).map(r => String(Object.values(r)[0]));
    return { ok: lines.length > 0 && lines[0] === 'ok', detail: lines.join('; ') || '（无输出）' };
  } catch (e) {
    return { ok: false, detail: 'integrity_check 执行失败：' + ((e && e.message) || e) };
  } finally {
    try { h.close(); } catch (e) { /* 忽略 */ }
  }
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error('[db-restore] ' + e.message);
    console.error(USAGE);
    process.exit(2);
  }
  if (args.help) { console.log(USAGE); return; }
  if (!args.backup) {
    console.error('缺少备份文件参数。' + USAGE);
    console.error('备份目录：<数据目录>/backups/，文件名形如 badge-daily-20261208-030000.db');
    process.exit(2);
  }
  const backupFile = path.resolve(args.backup);
  if (!fs.existsSync(backupFile) || !fs.statSync(backupFile).isFile()) {
    console.error('[db-restore] 备份文件不存在：' + backupFile);
    process.exit(1);
  }

  /* ① 校验备份 */
  const ci = checkIntegrity(backupFile);
  if (!ci.ok) {
    console.error('[db-restore] 校验失败：备份文件 integrity_check 不是 ok（' + ci.detail.slice(0, 300) + '）');
    console.error('[db-restore] 已拒绝恢复，当前数据库未做任何改动。');
    process.exit(1);
  }
  const { DatabaseSync: DS } = require('node:sqlite');
  let backupEntries = 0;
  {
    const h = new DS(backupFile, { readOnly: true });
    try {
      backupEntries = Number(h.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").get().n);
    } finally { h.close(); }
  }
  if (!backupEntries) {
    console.error('[db-restore] 校验失败：备份文件里没有任何业务表，拒绝恢复。');
    process.exit(1);
  }

  /* ② 备份当前库 → ③ 覆盖 → ④ 复检 */
  const openOpts = { dailyBackup: false };      // 恢复流程自己决定何时备份，不挂每日链
  if (args.file) openOpts.file = path.resolve(args.file);
  const target = path.resolve(openOpts.file || DB.DEFAULT_DB_FILE);
  let preBackup = null;
  let db = null;
  try {
    /* 目标库不存在时**不要**先 open()（open() 会建一个空库，等于把「没有库」变成「空库」）；
       只需要把库所在目录建出来，再拷备份过去。 */
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (fs.existsSync(target) && !args.noBackup) {
      db = DB.open(openOpts);
      preBackup = db.backup('pre-restore', { quiet: true });
      console.log('当前库已另存：' + preBackup.file + '（' + preBackup.bytes + ' 字节）');
      try { db.handle.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch (e) { /* 忽略 */ }
      db.close();
      db = null;
    }
    for (const suffix of ['-wal', '-shm']) {
      try { fs.unlinkSync(target + suffix); } catch (e) { /* 不存在即忽略 */ }
    }
    fs.copyFileSync(backupFile, target);
  } catch (e) {
    if (db) { try { db.close(); } catch (e2) { /* 忽略 */ } }
    console.error('[db-restore] 恢复失败：' + ((e && e.message) || e));
    if (preBackup) console.error('[db-restore] 恢复前的库在：' + preBackup.file);
    process.exit(1);
  }

  const after = checkIntegrity(target);
  if (!after.ok) {
    console.error('[db-restore] 恢复后复检失败：' + after.detail.slice(0, 300));
    if (preBackup) console.error('[db-restore] 可用恢复前的库回滚：node scripts/db-restore.mjs "' + preBackup.file + '" --file "' + target + '"');
    process.exit(1);
  }

  console.log('恢复完成：' + backupFile + ' → ' + target + '（integrity_check = ok）');
  console.log('请重启服务（node server/server.js）后刷新页面，以加载恢复后的数据。');
  void backupEntries;
}

try {
  main();
} catch (e) {
  console.error('[db-restore] 恢复失败：' + ((e && e.message) || e));
  process.exit(1);
}
