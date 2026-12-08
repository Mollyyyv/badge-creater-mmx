/*!
 * index.js — 数据库唯一访问入口（P0-1，规格 §3.1）
 *
 * 打开顺序：
 *  1. mkdir -p data/images data/thumbs data/backups
 *  2. new DatabaseSync(file)
 *  3. PRAGMA journal_mode=WAL; synchronous=NORMAL; foreign_keys=ON; busy_timeout=3000; temp_store=MEMORY
 *  4. sqlite_master 判断 schema_version 是否存在（恒执行一次迁移检查，单个迁移文件各自 BEGIN/COMMIT）
 *  5. selfCheck() → PRAGMA integrity_check 首行 === 'ok'
 *
 * 其它模块禁止直接使用 handle（仅 repo.js 例外）。
 */
'use strict';

const fs = require('fs');
const path = require('path');

let DatabaseSync;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch (e) {
  const err = new Error('需要 Node ≥ 22.5（node:sqlite），当前 ' + process.version);
  err.code = 'ERR_NO_SQLITE';
  err.cause = e;
  throw err;
}

const migrate = require('./migrate.js');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const DEFAULT_DATA_DIR = path.join(REPO_ROOT, 'server', 'data');
/* WB_DB_FILE 覆盖库文件时，默认备份目录随之落在该库所在目录下的 backups/，避免备份写进生产目录 */
const DEFAULT_DB_FILE = process.env.WB_DB_FILE || path.join(DEFAULT_DATA_DIR, 'badge.db');
const DEFAULT_MIGRATIONS_DIR = path.join(__dirname, 'migrations');
const DEFAULT_BACKUP_DIR = path.join(path.dirname(DEFAULT_DB_FILE), 'backups');
const SUB_DIRS = ['images', 'thumbs', 'backups'];

const PRAGMAS = [
  'journal_mode=WAL',
  'synchronous=NORMAL',
  'foreign_keys=ON',
  'busy_timeout=3000',
  'temp_store=MEMORY',
];

/** yyyyMMdd-HHmmss（本地时间，文件名用） */
function stamp(ms) {
  const d = new Date(ms);
  const p = (n, w) => String(n).padStart(w || 2, '0');
  return (
    d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) +
    '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds())
  );
}

/**
 * 打开数据库。
 * @param {{file?:string, migrationsDir?:string, backupDir?:string, now?:()=>number}} [opts]
 */
function open(opts) {
  const o = opts || {};
  const file = path.resolve(o.file || DEFAULT_DB_FILE);
  const migrationsDir = path.resolve(o.migrationsDir || DEFAULT_MIGRATIONS_DIR);
  const dataDir = path.dirname(file);
  const logFile = path.join(dataDir, 'migrations.log');
  /* 默认备份目录随库文件走：未显式给 backupDir 时用 <库所在目录>/backups，避免测试/自定义库文件备份跑到生产目录 */
  const backupDir = path.resolve(o.backupDir || (o.file ? path.join(dataDir, 'backups') : DEFAULT_BACKUP_DIR));
  const now = typeof o.now === 'function' ? o.now : () => Date.now();
  const iso = () => new Date(now()).toISOString();

  /* 步骤 1：建目录 */
  try {
    for (const d of SUB_DIRS) fs.mkdirSync(path.join(dataDir, d), { recursive: true });
    fs.mkdirSync(backupDir, { recursive: true });
  } catch (e) {
    const err = new Error('创建数据目录失败（' + dataDir + '）：' + e.message);
    err.code = 'ERR_DB_MKDIR';
    throw err;
  }

  /* 步骤 2：打开连接 */
  let handle;
  try {
    handle = new DatabaseSync(file);
  } catch (e) {
    console.error('[db] 打开数据库失败：' + file + ' — ' + e.message);
    const err = new Error('打开数据库失败：' + file + ' — ' + e.message);
    err.code = 'ERR_DB_OPEN';
    throw err;
  }

  /* 步骤 3：PRAGMA（逐条 try） */
  for (const p of PRAGMAS) {
    try {
      const row = handle.prepare('PRAGMA ' + p).get();
      if (/^journal_mode=/i.test(p)) {
        const mode = String((row && row.journal_mode) || '').toLowerCase();
        if (mode !== 'wal') {
          console.warn('[db] journal_mode 实际为 ' + JSON.stringify(mode) + '（网络盘可能不支持 WAL）');
        }
      }
    } catch (e) {
      console.warn('[db] PRAGMA ' + p + ' 设置失败（继续）：' + e.message);
    }
  }

  let closed = false;
  let depth = 0;

  /* 备份：VACUUM INTO；失败回退 copyFileSync。
     文件名 badge-<tag>-<yyyyMMdd-HHmmss>.db；同一秒内重复备份时追加 -2、-3… 避免互相覆盖 */
  function backup(tag) {
    if (closed) throw new Error('数据库已关闭，无法备份');
    fs.mkdirSync(backupDir, { recursive: true });
    const base = 'badge-' + (tag == null ? '' : String(tag)) + '-' + stamp(now());
    let name = base + '.db';
    for (let i = 2; fs.existsSync(path.join(backupDir, name)) && i < 1000; i++) {
      name = base + '-' + i + '.db';
    }
    const abs = path.join(backupDir, name);
    if (fs.existsSync(abs)) throw new Error('备份文件已存在：' + abs);
    try {
      handle.prepare('VACUUM INTO ?').run(abs);
      return { file: abs, bytes: fs.statSync(abs).size };
    } catch (e) {
      console.warn('[db] VACUUM INTO 备份失败（回退 copyFileSync）：' + e.message);
      try { if (fs.existsSync(abs)) fs.unlinkSync(abs); } catch (e2) { /* 忽略 */ }
      try {
        // WAL 下未 checkpoint 时主库文件几乎是空的（实测 4096 字节、读不到表），
        // 回退必须先把 WAL 合并进主库文件，否则复制出的是空库。
        const ck = handle.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
        if (ck && (ck.busy || ck.checkpointed !== ck.log)) {
          console.warn('[db] wal_checkpoint 未能完全合并 WAL（busy=' + ck.busy + ', ' +
            ck.checkpointed + '/' + ck.log + '），回退备份可能不完整');
        }
        fs.copyFileSync(file, abs);
        return { file: abs, bytes: fs.statSync(abs).size };
      } catch (e2) {
        try { if (fs.existsSync(abs)) fs.unlinkSync(abs); } catch (e4) { /* 忽略 */ }
        throw new Error('备份失败：' + e2.message);
      }
    }
  }

  /* 恢复：用备份文件覆盖当前库 */
  function restore(backupFile) {
    if (closed) throw new Error('数据库已关闭，无法恢复');
    try { handle.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch (e) { /* 忽略 */ }
    handle.close();
    closed = true;
    for (const suffix of ['-wal', '-shm']) {
      try { fs.unlinkSync(file + suffix); } catch (e) { /* 不存在即忽略 */ }
    }
    fs.copyFileSync(backupFile, file);
    handle = new DatabaseSync(file);
    closed = false;
    for (const p of PRAGMAS) {
      try { handle.prepare('PRAGMA ' + p).get(); } catch (e) { /* 忽略 */ }
    }
  }

  const api = {
    get handle() { return handle; },
    path: file,

    /** schema_version 最大值；无法读取时返回 0 */
    version() {
      if (closed) return 0;
      try {
        return migrate.currentVersion(handle);
      } catch (e) {
        return 0;
      }
    },

    /** 事务包装：BEGIN IMMEDIATE / COMMIT / ROLLBACK；已在事务内则直接执行（不重复 BEGIN） */
    tx(fn) {
      if (typeof fn !== 'function') throw new TypeError('tx(fn) 需要函数');
      if (depth > 0) return fn();
      handle.exec('BEGIN IMMEDIATE');
      depth++;
      let out;
      try {
        out = fn();
        handle.exec('COMMIT');
        return out;
      } catch (e) {
        try { handle.exec('ROLLBACK'); } catch (e2) { /* 可能已被自动回滚 */ }
        throw e;
      } finally {
        depth--;
      }
    },

    /** PRAGMA integrity_check → {ok, detail}（ok 当首行值恰为 'ok'） */
    selfCheck() {
      if (closed) return { ok: false, detail: '数据库已关闭' };
      let rows;
      try {
        rows = handle.prepare('PRAGMA integrity_check').all();
      } catch (e) {
        console.error('[db] integrity_check 执行失败：' + e.message);
        return { ok: false, detail: 'integrity_check 执行失败：' + e.message };
      }
      const first = rows && rows.length
        ? String(Object.values(rows[0])[0])
        : '';
      const detail = rows.map(r => String(Object.values(r)[0])).join('; ');
      const okRes = first === 'ok';
      if (!okRes) console.error('[db] integrity_check 未通过：' + detail);
      return { ok: okRes, detail };
    },

    backup,

    close() {
      if (closed) return;
      closed = true;
      handle.close();
    },
  };

  /* 步骤 4：迁移（schema_version 不存在时由执行器建表并从 1 跑起；存在则只补缺） */
  try {
    if (closed) throw new Error('数据库已关闭');
    api.migrations = migrate.run({
      handle,
      migrationsDir,
      backup,
      restore,
      logFile,
      now: () => now(),
      iso,
    });
  } catch (e) {
    try { api.close(); } catch (e2) { /* 忽略 */ }
    console.error('[db] 迁移失败：' + e.message);
    throw e;
  }

  /* 步骤 5：自检 */
  const sc = api.selfCheck();
  if (!sc.ok) {
    console.error('[db] 自检失败，应进入只读模式：' + sc.detail);
  }

  return api;
}

module.exports = {
  open,
  DEFAULT_DB_FILE,
  DEFAULT_BACKUP_DIR,
  DEFAULT_MIGRATIONS_DIR,
  DEFAULT_DATA_DIR,
  STAMP_RE: /^\d{8}-\d{6}$/,
  BACKUP_NAME_RE: /^badge-.+-\d{8}-\d{6}(-\d+)?\.db$/,
  stamp,
};
