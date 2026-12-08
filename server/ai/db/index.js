/*!
 * index.js — 数据库唯一访问入口（P0-1，规格 §3.1）
 *
 * 打开顺序：
 *  1. mkdir -p data/images data/thumbs data/backups
 *  2. new DatabaseSync(file)
 *  3. PRAGMA journal_mode=WAL; synchronous=NORMAL; foreign_keys=ON; busy_timeout=3000; temp_store=MEMORY
 *  4. sqlite_master 判断 schema_version 是否存在（恒执行一次迁移检查，单个迁移文件各自 BEGIN/COMMIT）
 *  5. 自检 PRAGMA integrity_check —— **默认跳过**，仅 WB_DB_SELFCHECK=1 时执行（01 册 §7.2：冷启动 ≤80ms）
 *  6. 注册每日 03:00 备份定时链（启动时最新备份 > 24h 立即补一次；定时器 unref，不拖住进程）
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
/* WB_DATA_DIR 覆盖数据目录（总册 Q4：图片多时整体挪到别的磁盘）；WB_DB_FILE 单独覆盖库文件，优先级最高 */
const DEFAULT_DATA_DIR = process.env.WB_DATA_DIR
  ? path.resolve(process.env.WB_DATA_DIR)
  : path.join(REPO_ROOT, 'server', 'data');
/* WB_DB_FILE 覆盖库文件时，默认备份目录随之落在该库所在目录下的 backups/，避免备份写进生产目录 */
const DEFAULT_DB_FILE = process.env.WB_DB_FILE || path.join(DEFAULT_DATA_DIR, 'badge.db');
const DEFAULT_MIGRATIONS_DIR = path.join(__dirname, 'migrations');
const DEFAULT_BACKUP_DIR = path.join(path.dirname(DEFAULT_DB_FILE), 'backups');
const SUB_DIRS = ['images', 'thumbs', 'backups'];

/* 备份文件名：badge-<tag>-<yyyyMMdd-HHmmss>[-N].db（tag 可为空时形如 badge--…，match 后 s=时间戳） */
const BACKUP_NAME_RE = /^badge-.*?-(\d{8}-\d{6})(?:-\d+)?\.db$/;

/* 备份保留策略（总册 §4.6 步骤 3）：最近 14 份 + 每月 1 份，共上限 24 份 */
const RETAIN_RECENT = 14;
const MAX_BACKUPS = 24;
/* 每日备份的钟点（本地时间）与「启动补备份」的陈旧阈值 */
const DAILY_BACKUP_HOUR = 3;
const BACKUP_STALE_MS = 24 * 3600 * 1000;
/* 同一轮清理里，产出时间相隔不到这个值的备份视为「同一次产出」（测试/脚本连跑），不互相淘汰 */
const PRUNE_BURST_MS = 15 * 60 * 1000;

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

/* ---------- 每日 03:00 备份：时间计算与保留策略（纯函数，便于测试） ---------- */

/**
 * 距下一个「本地 time 点」的毫秒数；恰好落在整点时取明天（0 延迟会让定时链空转）。
 * @param {number} nowMs
 * @param {number} [hour] 默认 03:00
 * @returns {number}
 */
function msUntilNextDailyBackup(nowMs, hour) {
  const h = Number.isInteger(hour) ? hour : DAILY_BACKUP_HOUR;
  const now = typeof nowMs === 'number' && isFinite(nowMs) ? nowMs : Date.now();
  const d = new Date(now);
  const next = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, 0, 0, 0);
  if (next.getTime() > now) return next.getTime() - now;
  const tomorrow = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, h, 0, 0, 0);
  return tomorrow.getTime() - now;
}

/** 从备份文件名取产出时间（名字里的 yyyyMMdd-HHmmss 是本地时间）；取不到 → null */
function backupTimeOf(name) {
  const m = BACKUP_NAME_RE.exec(String(name || ''));
  if (!m) return null;
  const s = m[1];
  const d = new Date(
    Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8)),
    Number(s.slice(9, 11)), Number(s.slice(11, 13)), Number(s.slice(13, 15))
  );
  const t = d.getTime();
  return isFinite(t) ? t : null;
}

/**
 * 保留策略（总册 §4.6 步骤 3）：
 *  - 最近 RETAIN_RECENT(14) 份全留；
 *  - 每个月额外留最新 1 份；
 *  - 总量上限 MAX_BACKUPS(24)：跨月代表按「越新越优先」取，超出的（最老的月份）删掉。
 * 同一轮里产出时间间隔 < PRUNE_BURST_MS 的那一批视为同一次产出，多出的份不占上限预算
 * （否则「备份 → 紧接着恢复」会把上一秒刚做的回退点清掉）。
 * @param {{dir:string, now?:()=>number, quiet?:boolean}} opts
 * @returns {{kept:string[], removed:string[], total:number}}
 */
function pruneBackups(opts) {
  const o = opts || {};
  const dir = o.dir;
  const now = typeof o.now === 'function' ? o.now() : Date.now();
  let names = [];
  try { names = fs.readdirSync(dir); } catch (e) { names = []; }
  const entries = [];
  for (const name of names) {
    const t = backupTimeOf(name);
    if (t == null) continue;                       // 不是本目录的备份命名 → 不碰
    let st;
    try { st = fs.statSync(path.join(dir, name)); } catch (e) { continue; }
    if (!st.isFile()) continue;
    entries.push({ name, t });
  }
  /* 备份的「新旧」以**文件名里的时间戳**（= 产出时间）为准，不看 mtime：
     用户手工拷贝/搬动备份会让 mtime 变新，若拿它排序，老月份会被错当成最新，月份代表就乱了。 */
  entries.sort((a, b) => (b.t - a.t) || (a.name < b.name ? 1 : -1));   // 新 → 旧
  const total = entries.length;

  /* ① 最近 RETAIN_RECENT 份；
     ② 其中「同一批」（产出时间间隔 < PRUNE_BURST_MS，即备份完紧接着又做了一次恢复/迁移）多出的份也留着：
        否则下一秒的恢复动作会把上一秒刚做的回退点清掉；这批份额不计入上限预算。 */
  const keep = new Set();
  const recent = entries.slice(0, RETAIN_RECENT);
  let batchProtected = 0;
  let prevT = null;
  for (const e of recent) {
    keep.add(e.name);
    if (prevT != null && prevT - e.t < PRUNE_BURST_MS) batchProtected++;
    prevT = e.t;
  }
  const budgetBase = MAX_BACKUPS - batchProtected;   // 同批份额不占预算

  /* ③ 每月 1 份：只给「最近 14 份里没有的月份」补最新那份，且最多补到上限（24 − 14 = 10 个名额）。
     最近 14 份里同月可能有好几份 —— 那也算该月已有代表，不再额外分配。
     为什么要有跨月代表：14 份全在最近两周时，两个月前的数据就没有任何备份了。 */
  const monthKey = name => {
    const s = BACKUP_NAME_RE.exec(name)[1];
    return s.slice(0, 6);
  };
  const seenMonth = new Set(recent.map(e => monthKey(e.name)));
  let budget = Math.max(0, budgetBase - recent.length);
  for (const e of entries.slice(RETAIN_RECENT)) {
    if (budget <= 0) break;
    const k = monthKey(e.name);
    if (seenMonth.has(k)) continue;
    seenMonth.add(k);
    keep.add(e.name);
    budget--;
  }

  const kept = entries.filter(e => keep.has(e.name)).map(e => e.name);
  const removed = [];
  for (const e of entries) {
    if (keep.has(e.name)) continue;
    try {
      fs.unlinkSync(path.join(dir, e.name));
      removed.push(e.name);
    } catch (err) {
      if (!o.quiet) console.warn('[db] 删除旧备份失败（忽略）：' + e.name + ' — ' + err.message);
    }
  }
  return { kept, removed, total };
}

/** 最新一份备份的时间；目录不存在/没有备份 → null */
function latestBackupTime(dir) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch (e) { return null; }
  let latest = null;
  for (const name of names) {
    const t = backupTimeOf(name);
    if (t == null) continue;
    if (latest == null || t > latest) latest = t;
  }
  return latest;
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
  /* 是否在 open() 里跑 PRAGMA integrity_check（默认不跑；01 册 §7.2 冷启动预算） */
  const selfCheckOnOpen = o.selfCheck != null ? !!o.selfCheck : process.env.WB_DB_SELFCHECK === '1';
  /* 每日备份链：o.dailyBackup === false 可关掉（维护脚本 / 测试用；默认开） */
  const dailyBackupOn = o.dailyBackup !== false;
  const unschedule = [];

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

  /* 备份：VACUUM INTO；失败回退 copyFileSync（含 wal_checkpoint）。
     文件名 badge-<tag>-<yyyyMMdd-HHmmss>.db；同一秒内重复备份时追加 -2、-3… 避免互相覆盖；
     产出后跑一次保留策略（最近 14 份 + 每月 1 份，上限 24）。 */
  function backup(tag, opts) {
    if (closed) throw new Error('数据库已关闭，无法备份');
    const bo = opts || {};
    fs.mkdirSync(backupDir, { recursive: true });
    const base = 'badge-' + (tag == null ? '' : String(tag)) + '-' + stamp(now());
    let name = base + '.db';
    for (let i = 2; fs.existsSync(path.join(backupDir, name)) && i < 1000; i++) {
      name = base + '-' + i + '.db';
    }
    const abs = path.join(backupDir, name);
    if (fs.existsSync(abs)) throw new Error('备份文件已存在：' + abs);
    const prune = () => {
      try {
        const r = pruneBackups({ dir: backupDir, now: () => now(), quiet: !!bo.quiet });
        if (r.removed.length && !bo.quiet) {
          console.log('[db] 清理旧备份 ' + r.removed.length + ' 份（保留 ' + r.kept.length + ' 份）');
        }
        return r;
      } catch (e) {
        if (!bo.quiet) console.warn('[db] 清理旧备份失败（忽略）：' + e.message);
        return null;
      }
    };
    try {
      handle.prepare('VACUUM INTO ?').run(abs);
      const r = { file: abs, bytes: fs.statSync(abs).size };
      r.prune = prune();
      return r;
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
        const r = { file: abs, bytes: fs.statSync(abs).size };
        r.prune = prune();
        return r;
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

  /* 闭包引用：定时链里用实现内部的真实 backup，外部替换 api.backup 不会绕过这里的失败兜底 */
  function dailyBackup(opts) {
    try {
      return backup('daily', Object.assign({ quiet: true }, opts || {}));
    } catch (e) {
      console.warn('[db] 每日备份失败（忽略，下次再试）：' + (e && e.message));
      return null;
    }
  }

  const api = {
    get handle() { return handle; },
    path: file,

    /** 绑定在本实例上的真实备份（备份日常任务内部**不走 api.backup**，避免被外部替换掉的桩影响） */
    backup,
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

    /** 备份目录（脚本/统计用） */
    backupDir,

    /**
     * 启动 / 到点备份：backup('daily', {quiet}) + 一次保留策略；任何异常只 warn（后台任务失败不影响服务）
     * @returns {{file:string, bytes:number}|null}
     */
    backupDaily(opts) {
      return dailyBackup(opts);
    },

    close() {
      if (closed) return;
      closed = true;
      for (const stop of unschedule.splice(0)) { try { stop(); } catch (e) { /* 忽略 */ } }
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

  /* 步骤 5：自检（默认跳过，仅 WB_DB_SELFCHECK=1）。失败只记录，由上层决定是否只读 */
  api.checkedOnOpen = false;
  api.selfCheckResult = null;
  if (selfCheckOnOpen) {
    const sc = api.selfCheck();
    api.checkedOnOpen = true;
    api.selfCheckResult = sc;
    if (!sc.ok) {
      console.error('[db] 自检失败，应进入只读模式：' + sc.detail);
    }
  }

  /* 步骤 6：每日 03:00 备份（总册 §4.6 步骤 1）。
     · 启动时最新备份 > 24h（或根本没有备份）→ 立即补一次；
     · 之后 setTimeout 链：到点备份 → 再挂下一天 03:00。
     ⚠ 这里的定时器**必须 unref()**：它是纯后台任务，不该拖住进程退出（node 脚本/测试跑完就退出）。
       与 js/db-client.js 的请求超时计时器**相反**——那个计时器必须在等响应期间让进程活着，
       若照这里的写法也 unref()，挂起的请求会让进程静默退出。两处语义相反，不要「统一」。 */
  function scheduleDailyBackup() {
    const delay = msUntilNextDailyBackup(now());
    const timer = setTimeout(() => {
      const i = unschedule.indexOf(stop);
      if (i >= 0) unschedule.splice(i, 1);
      if (closed) return;
      dailyBackup();
      scheduleDailyBackup();          // 链到明天
    }, delay);
    api.dailyTimerDelay = delay;       // 便于测试断言「挂的确实是下一个 03:00」
    if (timer && typeof timer.unref === 'function') timer.unref();
    function stop() { try { clearTimeout(timer); } catch (e) { /* 忽略 */ } }
    unschedule.push(stop);
    return timer;
  }
  /* 迁移前的 pre-migrate 备份已经是一次完整快照：最新备份仍在 24h 内就不必再补一次 */
  const latest = latestBackupTime(backupDir);
  api.startupBackup = latest == null || now() - latest > BACKUP_STALE_MS;
  if (!dailyBackupOn) {
    api.startupBackup = false;
  } else {
    if (api.startupBackup) dailyBackup();
    scheduleDailyBackup();
  }

  return api;
}

module.exports = {
  open,
  pruneBackups,
  latestBackupTime,
  msUntilNextDailyBackup,
  backupTimeOf,
  DEFAULT_DB_FILE,
  DEFAULT_BACKUP_DIR,
  DEFAULT_MIGRATIONS_DIR,
  DEFAULT_DATA_DIR,
  DAILY_BACKUP_HOUR,
  BACKUP_STALE_MS,
  RETAIN_RECENT,
  MAX_BACKUPS,
  PRUNE_BURST_MS,
  STAMP_RE: /^\d{8}-\d{6}$/,
  BACKUP_NAME_RE,
  stamp,
};
