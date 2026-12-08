/*!
 * migrate.js — 迁移执行器（P0-1，规格 §3.2）
 *
 * 步骤：
 *  1. 列出 migrations/*.sql，按文件名排序，取 NNN_ 前缀为版本号（必须连续、无重复；名字不合规 → 抛错并指出文件）；
 *  2. current = max(schema_version.version) or 0；
 *  3. 有待执行迁移 → 先 backup('pre-migrate-v' + target)；备份失败 → 拒绝迁移；
 *  4. 逐文件 BEGIN IMMEDIATE → db.exec(sql) → INSERT INTO schema_version → COMMIT；失败 → ROLLBACK → 恢复备份 → 抛错；
 *  5. 每个成功文件追加一行 data/migrations.log（保留最近 200 行），写日志失败仅 warn。
 */
'use strict';

const fs = require('fs');
const path = require('path');

/** 迁移文件名白名单：NNN_<小写字母数字下划线>.sql */
const MIGRATION_FILE_RE = /^(\d{3})_[a-z0-9_]+\.sql$/;
const LOG_KEEP_LINES = 200;
const SLOW_WARN_MS = 5000;

/**
 * 确保 schema_version 表存在（001_init.sql 自己也会建，这里只保证执行器先能读版本）。
 * @param {import('node:sqlite').DatabaseSync} handle
 */
function ensureVersionTable(handle) {
  handle.exec(
    'CREATE TABLE IF NOT EXISTS schema_version (' +
    '  version    INTEGER PRIMARY KEY,' +
    '  applied_at TEXT NOT NULL' +
    ') STRICT;'
  );
}

/**
 * 当前版本号（schema_version 最大值；无表/无行为 0）。
 * @param {import('node:sqlite').DatabaseSync} handle
 * @returns {number}
 */
function currentVersion(handle) {
  const row = handle.prepare('SELECT max(version) AS v FROM schema_version').get();
  return Number(row && row.v != null ? row.v : 0);
}

/**
 * 列出并校验迁移文件（步骤 1）。
 * @param {string} dir
 * @returns {{version:number, name:string, file:string}[]} 按版本升序
 */
function listMigrations(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir);
  } catch (e) {
    throw new Error('迁移目录不可读：' + dir + '（' + e.message + '）');
  }
  const sqlFiles = entries.filter(f => /\.sql$/i.test(f)).sort();
  const list = [];
  const seen = new Map();
  for (const name of sqlFiles) {
    const m = MIGRATION_FILE_RE.exec(name);
    if (!m) {
      throw new Error('迁移文件名不合规：' + name + '（要求 NNN_<小写字母数字下划线>.sql）');
    }
    const version = Number(m[1]);
    if (seen.has(version)) {
      throw new Error('迁移版本号重复：' + version + ' → ' + seen.get(version) + ' 与 ' + name);
    }
    seen.set(version, name);
    list.push({ version, name, file: path.join(dir, name) });
  }
  list.sort((a, b) => a.version - b.version);
  for (let i = 0; i < list.length; i++) {
    const expected = i + 1;
    if (list[i].version !== expected) {
      throw new Error('迁移版本号必须从 1 连续递增：缺少 ' + String(expected).padStart(3, '0') + '（遇到 ' + list[i].name + '）');
    }
  }
  return list;
}

/**
 * 追加迁移日志（步骤 5）。失败仅 warn。
 * @param {string} logFile
 * @param {string} line
 */
function appendLog(logFile, line) {
  try {
    fs.appendFileSync(logFile, line + '\n');
    const text = fs.readFileSync(logFile, 'utf8').split(/\r?\n/).filter(Boolean);
    if (text.length > LOG_KEEP_LINES) {
      fs.writeFileSync(logFile, text.slice(-LOG_KEEP_LINES).join('\n') + '\n');
    }
  } catch (e) {
    console.warn('[db] 写 migrations.log 失败（忽略）：' + e.message);
  }
}

/**
 * 执行待执行的迁移。
 * @param {{
 *   handle: import('node:sqlite').DatabaseSync,
 *   migrationsDir: string,
 *   backup?: (tag:string)=>{file:string,bytes:number},
 *   restore?: (file:string)=>void,
 *   logFile?: string,
 *   now?: ()=>number,
 *   iso?: ()=>string,
 * }} opts
 * @returns {{version:number, name:string, file:string}[]} 本次实际执行的文件
 */
function run(opts) {
  const o = opts || {};
  const handle = o.handle;
  const migrationsDir = o.migrationsDir;
  const now = o.now || (() => Date.now());
  const iso = o.iso || (() => new Date(now()).toISOString());

  const list = listMigrations(migrationsDir);
  ensureVersionTable(handle);

  const current = currentVersion(handle);
  const applied = new Set(
    handle.prepare('SELECT version FROM schema_version').all().map(r => Number(r.version))
  );
  const pending = list.filter(m => !applied.has(m.version));
  if (!pending.length) return [];

  /* 步骤 3：迁移前备份，失败则拒绝迁移 */
  const target = pending[pending.length - 1].version;
  const tag = 'pre-migrate-v' + target;
  if (typeof o.backup !== 'function') {
    throw new Error('迁移前备份不可用（未提供 backup），拒绝迁移 ' + tag);
  }
  let backupInfo;
  try {
    backupInfo = o.backup(tag);
  } catch (e) {
    throw new Error('迁移前备份失败，拒绝迁移（请检查磁盘空间）：' + e.message);
  }
  if (!backupInfo || !backupInfo.file) {
    throw new Error('迁移前备份失败，拒绝迁移（请检查磁盘空间）：未生成备份文件');
  }
  console.log('[db] 迁移前备份：' + backupInfo.file + '（' + (backupInfo.bytes || 0) + ' 字节）');

  const done = [];
  for (const m of pending) {
    /* 步骤 4：单文件事务 */
    const sql = fs.readFileSync(m.file, 'utf8');
    const t0 = now();
    handle.exec('BEGIN IMMEDIATE');
    try {
      handle.exec(sql);
      handle.prepare('INSERT INTO schema_version (version, applied_at) VALUES (?, ?)').run(m.version, iso());
      handle.exec('COMMIT');
    } catch (e) {
      try { handle.exec('ROLLBACK'); } catch (e2) { /* 事务可能已被 SQLite 自动回滚 */ }
      /* 失败 → 恢复备份 → 抛错 */
      try {
        if (typeof o.restore === 'function') o.restore(backupInfo.file);
      } catch (e3) {
        console.error('[db] 恢复备份失败：' + e3.message);
      }
      const err = new Error('迁移失败：' + m.name + ' — ' + e.message + '（已回滚并恢复备份 ' + backupInfo.file + '）');
      err.cause = e;
      err.migration = m.name;
      throw err;
    }
    const elapsed = now() - t0;
    if (elapsed > SLOW_WARN_MS) {
      console.warn('[db] 迁移 ' + m.name + ' 耗时 ' + elapsed + 'ms，超过 ' + SLOW_WARN_MS + 'ms');
    }
    done.push(m);
    /* 步骤 5：写日志 */
    if (o.logFile) {
      appendLog(o.logFile, iso() + '  ' + m.version + '  ' + m.name + '  ' + elapsed + 'ms');
    }
  }
  console.log('[db] 迁移完成：v' + current + ' → v' + target + '（' + done.length + ' 个文件）');
  return done;
}

module.exports = {
  run,
  listMigrations,
  currentVersion,
  ensureVersionTable,
  appendLog,
  MIGRATION_FILE_RE,
  LOG_KEEP_LINES,
};
