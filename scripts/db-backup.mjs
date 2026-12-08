/*!
 * db-backup.mjs — 手动备份（规格 01 册 §4 / 总册 §4.6）
 *
 * 用法：
 *   node scripts/db-backup.mjs [--file <badge.db>] [--tag <标签>] [--quiet]
 *
 *  · 库文件：--file > 环境变量 WB_DB_FILE > server/data/badge.db（与 server 完全同一套 open()）
 *  · 产出：<库所在目录>/backups/badge-<tag>-<yyyyMMdd-HHmmss>.db（VACUUM INTO；失败回退 copyFileSync）
 *  · 保留：最近 14 份 + 每月 1 份，上限 24 份（超出删最旧）
 *  · 退出码：0 成功；1 失败（磁盘满 / 目录不可写等，错误打在 stderr）
 */
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const DB = require('../server/ai/db/index.js');

/** 极简 argv 解析：--file x / --file=x / --tag x / --quiet */
function parseArgs(argv) {
  const out = { file: null, tag: null, quiet: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--file' || a === '-f') { out.file = argv[++i] || null; } else if (a.startsWith('--file=')) { out.file = a.slice(7); } else if (a === '--tag') { out.tag = argv[++i] || null; } else if (a.startsWith('--tag=')) { out.tag = a.slice(6); } else if (a === '--quiet' || a === '-q') { out.quiet = true; } else if (a === '--help' || a === '-h') { out.help = true; } else if (/^--/.test(a)) { throw new Error('未知参数：' + a); }
  }
  return out;
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error('[db-backup] ' + e.message);
    console.error('用法：node scripts/db-backup.mjs [--file <badge.db>] [--tag <标签>] [--quiet]');
    process.exit(2);
  }
  if (args.help) {
    console.log('用法：node scripts/db-backup.mjs [--file <badge.db>] [--tag <标签>] [--quiet]');
    return;
  }

  const opts = { dailyBackup: false };     // 脚本自己就是「手动备份」，别再挂每日链
  if (args.file) opts.file = path.resolve(args.file);
  const db = DB.open(opts);
  try {
    const info = db.backup(args.tag || 'manual', { quiet: args.quiet });
    const prune = info.prune || { kept: [], removed: [] };
    console.log('备份已生成：' + info.file + '（' + info.bytes + ' 字节）');
    console.log('备份目录：' + path.dirname(info.file) + '（现有 ' + prune.kept.length + ' 份' +
      (prune.removed.length ? '，本次清理 ' + prune.removed.length + ' 份' : '') + '）');
    console.log('恢复：node scripts/db-restore.mjs "' + info.file + '"' +
      (args.file ? ' --file "' + db.path + '"' : '') + '（恢复前请先停掉服务）');
  } finally {
    db.close();
  }
}

try {
  main();
} catch (e) {
  console.error('[db-backup] 备份失败：' + ((e && e.message) || e));
  process.exit(1);
}
