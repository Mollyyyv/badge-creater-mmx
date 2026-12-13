#!/usr/bin/env node
'use strict';

/* 生产数据目录守卫：判据是「测试前后 server/data 未变化」，而不是「目录不存在」——
 * 用户自己启动过服务后该目录本来就在，用「不存在」当判据会误报并诱导删真实数据。 */
const guard = require('./test-lib/prod-data-guard.cjs');
const PROD_BEFORE = guard.snapshot();
/*
 * test-db-gc.cjs — 清理脚本 scripts/db-gc.mjs 的行为契约
 *
 * 运行：node --no-warnings test-db-gc.cjs
 *
 * 覆盖（brief P4 第 4 条）：
 *   G1 干跑（默认 / --dry-run）不改变任何行、不创建备份、不删文件；
 *   G2 hidden 但未过期（N 天内）的记录在 --apply 后仍存在；
 *   G3 hidden 且过期（> N 天）的记录只在 --apply 时删除（干跑不动）；
 *   G4 未隐藏的过期记录永远不删（--apply 后仍在，素材文件也在）；
 *   G5 --apply 删除前生成 VACUUM INTO 备份，备份里仍有被删记录，且主库已没有。
 *
 * 守卫：不写 server/data（库与素材都在 .tmp/）；断言数下限 + 退出哨兵。
 */
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('node:url');
const { DatabaseSync } = require('node:sqlite');

const ROOT = __dirname;
const WORK = path.join(ROOT, '.tmp', 'db-gc-' + Date.now().toString(36));
const DB_FILE = path.join(WORK, 'db', 'badge.db');
const IMG_DIR = path.join(WORK, 'db', 'images');
const BACKUP_DIR = path.join(WORK, 'db', 'backups');
fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });

let pass = 0, fail = 0;
const fails = [];
const ok = (c, m) => { if (c) pass++; else { fail++; fails.push(m); console.error('  ✗ ' + m); } };
const eq = (a, b, m) => ok(a === b, `${m}（期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}）`);

/* 断言数下限：低于它就说明进程中途静默退出了 */
const MIN_ASSERTIONS = 24;
process.on('exit', code => {
  if (code === 0 && pass < MIN_ASSERTIONS) {
    console.error('[db-gc] 断言数异常（' + pass + ' < ' + MIN_ASSERTIONS + '），判失败');
    process.exitCode = 1;
  }
});

const DAY_MS = 24 * 3600 * 1000;
const OLD_ISO = new Date(Date.now() - 100 * DAY_MS).toISOString();
const RECENT_ISO = new Date(Date.now() - 1 * DAY_MS).toISOString();

/* 每个 generation 一张不同的图（内容寻址按 sha 去重，必须内容不同） */
function imageBuffer(n) {
  const b = Buffer.alloc(64, 0);
  b.write('PNG-GC-' + n + '-' + Date.now(), 0, 'utf8');
  return b;
}

let seq = 0;
function addGeneration(repo, db, projectId, opts) {
  const o = opts || {};
  const inv = repo.createInvocation({ provider: 'mock', model: 'mock', ip: '127.0.0.1', ua: 'gc-test' });
  const buf = imageBuffer(++seq);
  const asset = repo.putAsset({ buffer: buf, mime: 'image/png', source: 'generated', meta: { width: 8, height: 8 } });
  const gen = repo.createGeneration({
    invocationId: inv.id,
    projectId,
    groupId: 'grp_' + Date.now().toString(36) + '_' + String(seq).padStart(6, '0'),
    userPrompt: '清理测试-' + seq,
    promptUsed: '【主体】清理测试-' + seq,
    promptMeta: { detail: 'standard' },
    provider: 'mock',
    model: 'mock',
    size: '1024x1024',
    assetId: asset.id,
  });
  db.handle.prepare('UPDATE generations SET created_at = ? WHERE id = ?').run(o.createdAt || OLD_ISO, gen.id);
  if (o.hidden) repo.setGenerationHidden(gen.id, true);
  return { id: gen.id, assetId: asset.id };
}

function withDb(fn) {
  const db = require('./server/ai/db').open({ file: DB_FILE, dailyBackup: false });
  try { return fn(db, require('./server/ai/db/repo').createRepo(db)); } finally { db.close(); }
}

function readDb(fn) {
  const h = new DatabaseSync(DB_FILE, { readOnly: true });
  try { return fn(h); } finally { h.close(); }
}

function genRow(id) {
  return readDb(h => h.prepare('SELECT id, hidden, asset_id, created_at FROM generations WHERE id = ?').get(id));
}
function assetRow(id) {
  return readDb(h => h.prepare('SELECT id, hidden, file_name FROM assets WHERE id = ?').get(id));
}
function backupFiles() {
  try {
    return fs.readdirSync(BACKUP_DIR).filter(n => /^badge-gc-pre-.*\.db$/.test(n));
  } catch (e) { return []; }
}

(async () => {
  const { runGc } = await import(pathToFileURL(path.join(ROOT, 'scripts', 'db-gc.mjs')).href);

  /* ---------- 夹具：4 条 generation ---------- */
  let oldHidden, recentHidden, oldVisible;
  withDb((db, repo) => {
    const prj = repo.createProject({ title: 'GC 测试项目' });
    oldHidden = addGeneration(repo, db, prj.id, { hidden: true, createdAt: OLD_ISO });
    recentHidden = addGeneration(repo, db, prj.id, { hidden: true, createdAt: RECENT_ISO });
    oldVisible = addGeneration(repo, db, prj.id, { hidden: false, createdAt: OLD_ISO });
  });
  const allIds = [oldHidden.id, recentHidden.id, oldVisible.id];
  const oldHiddenFile = assetRow(oldHidden.assetId).file_name;
  const recentHiddenFile = assetRow(recentHidden.assetId).file_name;
  const oldVisibleFile = assetRow(oldVisible.assetId).file_name;
  ok(!!oldHiddenFile && fs.existsSync(path.join(IMG_DIR, oldHiddenFile)), '夹具：过期隐藏记录的原图已落盘');
  ok(!!oldVisibleFile && fs.existsSync(path.join(IMG_DIR, oldVisibleFile)), '夹具：未隐藏记录的原图已落盘');

  /* ---------- G1 干跑：默认不传 apply / 显式 dry-run 都不动库 ---------- */
  const dry = runGc({ file: DB_FILE, olderThanDays: 30, apply: false, quiet: true, log() {} });
  eq(dry.applied, false, 'G1a 默认是干跑（applied=false）');
  eq(dry.dryRun, true, 'G1b 报告标记 dryRun=true');
  eq(dry.candidates, 1, 'G1c 只把 1 条「过期且隐藏」列为候选');
  for (const id of allIds) ok(!!genRow(id), 'G1d 干跑后记录仍在：' + id);
  ok(fs.existsSync(path.join(IMG_DIR, oldHiddenFile)), 'G1e 干跑不删原图文件');
  eq(backupFiles().length, 0, 'G1f 干跑不创建备份');

  /* 显式 dry-run 结果同默认 */
  const dry2 = runGc({ file: DB_FILE, olderThanDays: 30, apply: false, quiet: true, log() {} });
  eq(dry2.candidates, dry.candidates, 'G1g 显式 dry-run 与默认候选一致');
  ok(!!genRow(oldHidden.id), 'G1h 显式 dry-run 后过期隐藏记录仍在');

  /* ---------- G3 + G5：--apply 才删过期隐藏记录，并先备份 ---------- */
  const applied = runGc({ file: DB_FILE, olderThanDays: 30, apply: true, quiet: true, log() {} });
  eq(applied.applied, true, 'G3a --apply 报告 applied=true');
  eq(applied.deletedGenerations, 1, 'G3b 只删 1 条过期隐藏记录');
  eq(applied.deletedAssets, 1, 'G3c 独占素材一并删除 1 个');
  eq(genRow(oldHidden.id), undefined, 'G3d 过期隐藏记录已删除');
  eq(assetRow(oldHidden.assetId), undefined, 'G3e 其独占素材记录已删除');
  ok(!fs.existsSync(path.join(IMG_DIR, oldHiddenFile)), 'G3f 其原图文件已删除');
  ok(!!applied.backup && fs.existsSync(applied.backup), 'G5a 删前备份文件存在');

  const bFiles = backupFiles();
  eq(bFiles.length, 1, 'G5b backups/ 里恰好 1 份 gc-pre 备份');
  const backupDb = new DatabaseSync(applied.backup, { readOnly: true });
  try {
    const inBackup = backupDb.prepare('SELECT id, hidden FROM generations WHERE id = ?').get(oldHidden.id);
    ok(!!inBackup && Number(inBackup.hidden) === 1, 'G5c 备份里仍保留被删的 hidden 记录（证明备份在删除前生成）');
    const backupCount = Number(backupDb.prepare('SELECT count(*) AS n FROM generations').get().n);
    eq(backupCount, 3, 'G5d 备份含删除前全部 3 条记录');
  } finally {
    backupDb.close();
  }
  const mainCount = Number(readDb(h => h.prepare('SELECT count(*) AS n FROM generations').get().n));
  eq(mainCount, 2, 'G5e 主库删除后剩 2 条记录');

  /* ---------- G2 hidden 但未过期：--apply 后仍在 ---------- */
  const recent = genRow(recentHidden.id);
  ok(!!recent, 'G2a hidden 但 1 天前（<30 天）的记录仍在');
  eq(recent && Number(recent.hidden), 1, 'G2b 它仍是 hidden 状态');
  ok(!!assetRow(recentHidden.assetId), 'G2c 它的素材记录仍在');
  ok(fs.existsSync(path.join(IMG_DIR, recentHiddenFile)), 'G2d 它的原图文件仍在');

  /* ---------- G4 未隐藏过期记录：永远不删 ---------- */
  const vis = genRow(oldVisible.id);
  ok(!!vis, 'G4a 未隐藏的过期记录仍在');
  eq(vis && Number(vis.hidden), 0, 'G4b 它仍未被隐藏');
  ok(!!assetRow(oldVisible.assetId), 'G4c 它的素材记录仍在');
  ok(fs.existsSync(path.join(IMG_DIR, oldVisibleFile)), 'G4d 它的原图文件仍在');

  /* ---------- 再次 --apply：没有候选就不备份、不删 ---------- */
  const again = runGc({ file: DB_FILE, olderThanDays: 30, apply: true, quiet: true, log() {} });
  eq(again.candidates, 0, 'G6a 第二次 --apply 已无候选');
  eq(again.deletedGenerations, 0, 'G6b 第二次 --apply 不删记录');
  eq(again.backup, null, 'G6c 无候选时不生成新备份');
  eq(backupFiles().length, 1, 'G6d 备份数量不变');
  eq(Number(readDb(h => h.prepare('SELECT count(*) AS n FROM generations').get().n)), 2, 'G6e 主库仍是 2 条');

  /* ---------- 守卫：真实 data 目录未被写入 ---------- */
  guard.assertUnchanged(PROD_BEFORE, ok, '测试没有改动 server/data（生产目录）');

  console.log('\n通过 ' + pass + ' 项，失败 ' + fail + ' 项');
  if (fail) {
    fails.forEach(f => console.error('  - ' + f));
    process.exit(1);
  }
  process.exit(0);
})().catch(e => {
  console.error('[db-gc] 崩溃：', e && (e.stack || e.message));
  process.exit(1);
});
