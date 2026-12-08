/*!
 * db-gc.mjs — 清理「已隐藏且过期」的生成记录（spec-03 §3.5 / H-Q2）
 *
 * 用法：
 *   node scripts/db-gc.mjs --older-than 90 --dry-run   # 默认就是干跑：只列候选，不动库
 *   node scripts/db-gc.mjs --older-than 90 --apply     # 真删：先 VACUUM INTO 备份，再删
 *
 * 规则（安全边界）：
 *  · 只处理 `generations.hidden = 1` 且 `created_at` 早于 N 天的记录；未隐藏记录**永不删除**。
 *  · 素材只删「被这些记录独占」的：删除后没有任何 generation、没有快照 doc、也没有 patterns 再引用它，
 *    且自身 hidden = 1；仍被别处引用的素材保留（含同 sha 去重后与可见记录共用的图）。
 *  · 真正删除前必须做一次 `VACUUM INTO` 备份（badge-gc-pre-*.db）；备份失败立即中止，一行都不删。
 *  · 不删 invocations / image_groups / prefs_events / audit_log（invocation_assets 由外键级联清理）。
 *
 * 退出码：0 成功（含「没有候选」）；1 失败（备份失败、数据库不可用等）；2 参数错误。
 */
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const fs = require('node:fs');
const DB = require('../server/ai/db/index.js');

const DEFAULT_OLDER_THAN_DAYS = 90;
const DAY_MS = 24 * 3600 * 1000;
const USAGE = '用法：node scripts/db-gc.mjs --older-than <天> [--dry-run | --apply] [--file <badge.db>]';

/** 极简 argv 解析：--older-than 90 / --older-than=90 / --older-than 90d / --dry-run / --apply / --file */
export function parseArgs(argv) {
  const out = { olderThan: null, apply: false, dryRun: false, file: null, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--older-than' || a === '--days') out.olderThan = argv[++i] || null;
    else if (a.startsWith('--older-than=')) out.olderThan = a.slice(13);
    else if (a === '--apply') out.apply = true;
    else if (a === '--dry-run' || a === '-n') out.dryRun = true;
    else if (a === '--file' || a === '-f') out.file = argv[++i] || null;
    else if (a.startsWith('--file=')) out.file = a.slice(7);
    else if (a === '--help' || a === '-h') out.help = true;
    else if (/^--/.test(a)) throw new Error('未知参数：' + a);
    else throw new Error('多余参数：' + a);
  }
  if (out.apply && out.dryRun) throw new Error('--apply 与 --dry-run 不能同时使用');
  return out;
}

/** `90` / `90d` / `90天` → 90；非法 → 抛错 */
export function parseDays(raw) {
  if (raw == null || raw === '') return DEFAULT_OLDER_THAN_DAYS;
  const m = /^(\d+(?:\.\d+)?)\s*(?:d|D|天)?$/.exec(String(raw).trim());
  if (!m) throw new Error('--older-than 需要天数（如 90 或 90d），实际：' + raw);
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n < 0) throw new Error('--older-than 必须 ≥ 0，实际：' + raw);
  return n;
}

function safeRelName(name) {
  if (typeof name !== 'string' || !name) return null;
  if (path.basename(name) !== name) return null;
  if (name === '.' || name === '..') return null;
  return name;
}

function unlinkQuietly(file) {
  try { fs.unlinkSync(file); } catch (e) { /* ENOENT 忽略 */ }
}

/**
 * 只读预览：返回候选 generations 与可一并清理的 assets（不写库、不删文件）。
 * @param {object} db  open() 的返回值
 * @param {{olderThanDays?:number, now?:number}} [opts]
 */
export function previewGc(db, opts) {
  const o = opts || {};
  const days = o.olderThanDays == null ? DEFAULT_OLDER_THAN_DAYS : Number(o.olderThanDays);
  if (!Number.isFinite(days) || days < 0) throw new Error('olderThanDays 非法：' + o.olderThanDays);
  const now = Number.isFinite(Number(o.now)) ? Number(o.now) : Date.now();
  const cutoff = new Date(now - days * DAY_MS).toISOString();
  const h = db.handle;

  /* 唯一的删除口径：hidden=1 且早于截止时间；未隐藏记录在 SQL 与后续 DELETE 守卫里都被排除 */
  const gens = h.prepare(
    'SELECT id, asset_id, created_at FROM generations WHERE hidden = 1 AND created_at < ?' +
    ' ORDER BY created_at ASC, rowid ASC'
  ).all(cutoff);
  const genIds = new Set(gens.map(g => String(g.id)));
  const candidateAssetIds = new Set();
  for (const g of gens) {
    if (g.asset_id) candidateAssetIds.add(String(g.asset_id));
  }

  const assets = [];
  for (const assetId of candidateAssetIds) {
    const row = h.prepare('SELECT id, file_name, thumb_file, hidden FROM assets WHERE id = ?').get(assetId);
    if (!row) continue;
    /* 安全边界 ①：素材自身必须是隐藏态 */
    if (Number(row.hidden) !== 1) continue;
    /* 安全边界 ②：删除候选 generation 之后，不能再有任何 generation 引用它 */
    const remaining = h.prepare('SELECT count(*) AS n FROM generations WHERE asset_id = ?').get(assetId);
    let others = Number((remaining && remaining.n) || 0);
    for (const g of gens) if (String(g.asset_id) === assetId) others--;
    if (others > 0) continue;
    /* 安全边界 ③：patterns.asset_id 仍引用 → 保留 */
    const pat = h.prepare('SELECT count(*) AS n FROM patterns WHERE asset_id = ?').get(assetId);
    if (Number((pat && pat.n) || 0) > 0) continue;
    /* 安全边界 ④：任何快照 doc 的 assets[] 仍引用 → 保留（LIKE 保守匹配，宁可少删） */
    const snap = h.prepare("SELECT count(*) AS n FROM snapshots WHERE doc_json LIKE ?").get('%' + assetId + '%');
    if (Number((snap && snap.n) || 0) > 0) continue;
    assets.push({
      id: assetId,
      fileName: safeRelName(row.file_name),
      thumbFile: safeRelName(row.thumb_file),
    });
  }

  return { days, now, cutoff, generations: gens, assets };
}

/**
 * 执行清理。
 * @param {{file?:string, olderThanDays?:number, apply?:boolean, now?:number,
 *          backupTag?:string, quiet?:boolean, log?:(m:string)=>void}} [opts]
 * @returns {{applied:boolean, cutoff:string, candidates:number, deletedGenerations:number,
 *            deletedAssets:number, backup:string|null, dryRun:boolean}}
 */
export function runGc(opts) {
  const o = opts || {};
  const log = typeof o.log === 'function' ? o.log : (m => console.log(m));
  const openOpts = { dailyBackup: false };   // 运维脚本自己控制备份时机，不挂每日链
  if (o.file) openOpts.file = path.resolve(o.file);
  const db = DB.open(openOpts);
  try {
    const pv = previewGc(db, { olderThanDays: o.olderThanDays, now: o.now });
    const report = {
      applied: false,
      dryRun: !o.apply,
      cutoff: pv.cutoff,
      candidates: pv.generations.length,
      deletedGenerations: 0,
      deletedAssets: 0,
      backup: null,
      assets: pv.assets,
    };
    if (!o.apply) return report;

    report.applied = true;
    if (pv.generations.length === 0) return report;

    /* 删除前备份：VACUUM INTO；失败即中止（异常向上抛，由 CLI 打错误并以 1 退出） */
    const info = db.backup(o.backupTag || 'gc-pre', { quiet: true });
    report.backup = info.file;
    if (!o.quiet) log('[db-gc] 已备份：' + info.file + '（' + info.bytes + ' 字节）');

    const delGen = db.handle.prepare('DELETE FROM generations WHERE id = ? AND hidden = 1');
    const delAsset = db.handle.prepare('DELETE FROM assets WHERE id = ? AND hidden = 1');
    const deletedAssetIds = [];
    db.tx(() => {
      for (const g of pv.generations) {
        const r = delGen.run(String(g.id));
        report.deletedGenerations += Number((r && r.changes) || 0);
      }
      for (const a of pv.assets) {
        const r = delAsset.run(a.id);
        const n = Number((r && r.changes) || 0);
        report.deletedAssets += n;
        if (n) deletedAssetIds.push(a);
      }
    });

    /* 文件删除放在事务提交之后：库删失败则文件保持原样（不会出现「记录在、图没了」） */
    const dataDir = path.dirname(db.path);
    for (const a of deletedAssetIds) {
      if (a.fileName) unlinkQuietly(path.join(dataDir, 'images', a.fileName));
      if (a.thumbFile) unlinkQuietly(path.join(dataDir, 'thumbs', a.thumbFile));
    }
    return report;
  } finally {
    try { db.close(); } catch (e) { /* 忽略 */ }
  }
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error('[db-gc] ' + e.message);
    console.error(USAGE);
    process.exit(2);
  }
  if (args.help) { console.log(USAGE); return; }

  let days;
  try { days = parseDays(args.olderThan); } catch (e) {
    console.error('[db-gc] ' + e.message);
    console.error(USAGE);
    process.exit(2);
  }

  const report = runGc({
    file: args.file || undefined,
    olderThanDays: days,
    apply: !!args.apply,
  });

  console.log('[db-gc] 截止时间：' + report.cutoff + '（更早的 hidden=1 记录）');
  console.log('[db-gc] 候选：generations ' + report.candidates + ' 条，assets ' + report.assets.length + ' 个');
  if (!report.applied) {
    console.log('[db-gc] 干跑（默认）：未修改数据库、未删除文件；确认无误后加 --apply 执行。');
    return;
  }
  console.log('[db-gc] 已删除：generations ' + report.deletedGenerations + ' 条，assets ' +
    report.deletedAssets + ' 个' + (report.backup ? '（删前备份：' + report.backup + '）' : '（无候选，未做备份）'));
}

const invoked = (() => {
  try {
    return process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
  } catch (e) { return false; }
})();
if (invoked) {
  try { main(); } catch (e) {
    console.error('[db-gc] 失败：' + ((e && (e.msg || e.message)) || e));
    process.exit(1);
  }
}
