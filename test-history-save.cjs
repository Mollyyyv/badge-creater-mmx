#!/usr/bin/env node
/*!
 * test-history-save.cjs — 原图 + 生成记录入库：事务回滚后的素材挽救（C2）
 * 运行：node --no-warnings test-history-save.cjs
 *
 * 守护的东西：putAsset 先把图片写进 data/images，再 INSERT assets 行；若
 * createGeneration/linkInvocation 在同一个 db.tx 里抛错，事务回滚会把行带走、文件留下。
 * 旧实现在 catch 里一律 asset=null + 「图片未落盘」 + 内存兜底 —— 图明明在磁盘上，
 * 却被说成没落盘，15 分钟后彻底找不到。这个测试要保证：
 *   · 行能补回来就用它，响应指向 /api/assets/:id；
 *   · 补不回来就删文件（绝不留「有文件没行」的孤儿）；
 *   · 提示文案与实际结果一致。
 *
 * 注入方式：monkey-patch repo.createGeneration（仓储方法）与 SQLite 触发器（模拟 INSERT 失败），
 * 不碰生产代码里的测试钩子。
 */
'use strict';

/* 生产数据目录守卫：判据是「测试前后 server/data 未变化」，而不是「目录不存在」——
 * 用户自己启动过服务后该目录本来就在，用「不存在」当判据会误报并诱导删真实数据。 */
const guard = require('./test-lib/prod-data-guard.cjs');
const PROD_BEFORE = guard.snapshot();

const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const STAMP = Date.now().toString(36);
const WORK = path.join(ROOT, '.tmp', 'history-save-' + STAMP);
fs.mkdirSync(WORK, { recursive: true });

let pass = 0;
const fails = [];
const ok = (c, m) => { if (c) pass++; else { fails.push(m); console.error('  ✗ ' + m); } };
const eq = (a, b, m) => ok(a === b, m + '（期望 ' + JSON.stringify(b) + '，实际 ' + JSON.stringify(a) + '）');

const IMG_DIR = path.join(WORK, 'images');
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('rollback-image-1')]);

const db = require('./server/ai/db').open({ file: path.join(WORK, 'badge.db'), backupDir: path.join(WORK, 'backups') });
const { createRepo } = require('./server/ai/db/repo');
const repo = createRepo(db);
const { saveGenerationWithAsset } = require('./server/ai/save-generation');

const inv = repo.createInvocation({ provider: 'mock', model: 'mock', ip: '127.0.0.1', ua: 'save-test' });
const GROUP = 'grp_save001_aaaaaa';

function genInput() {
  return {
    invocationId: inv.id,
    workspaceId: '',
    projectId: null,
    groupId: GROUP,
    variantId: '',
    variantLabel: '',
    axes: [],
    userPrompt: '回滚后的生成记录',
    promptUsed: '【主体】回滚后的生成记录',
    promptMeta: { detail: 'standard' },
    provider: 'mock',
    model: 'mock',
    size: '1024x1024',
    isValid: true,
    colorRatio: 0,
    note: '',
    width: 1024,
    height: 1024,
  };
}

function fileExists(asset) {
  if (!asset || !asset.fileName) return false;
  try { return fs.statSync(path.join(IMG_DIR, asset.fileName)).isFile(); } catch (e) { return false; }
}

/* ================================================================
 * A. repo.recoverAsset：事务回滚后把行补回来 / 补不回来就删文件
 * ================================================================ */
{
  /* 模拟回滚：putAsset 在事务里成功，随后事务抛错 → 行回滚、文件留下 */
  let asset = null;
  try {
    db.tx(() => {
      asset = repo.putAsset({ buffer: PNG, mime: 'image/png', source: 'generated', meta: { width: 1024, height: 1024 } });
      throw new Error('注入：createGeneration 失败');
    });
  } catch (e) { /* 期望抛错 */ }
  ok(!!asset && !!asset.id, 'A1 事务里的 putAsset 返回素材（文件已写）');
  ok(fileExists(asset), 'A2 事务回滚后图片文件仍在磁盘上');
  eq(repo.getAsset(asset.id), null, 'A3 事务回滚把 assets 行带走了（这正是 C2 的现场）');

  const rec = repo.recoverAsset(asset);
  eq(rec.kept, true, 'A4 recoverAsset 把行补回来');
  eq(rec.reason, 'restored', 'A4 reason=restored');
  ok(!!repo.getAsset(asset.id), 'A5 补回后 assets 行存在（同一 id）');
  eq(repo.getAsset(asset.id).fileState, 'ok', 'A6 file_state=ok');
  ok(fileExists(asset), 'A7 recoverAsset 不重写文件（仍是原来那一份）');
  eq(fs.readdirSync(IMG_DIR).filter(n => n.endsWith('.png')).length, 1, 'A8 没有产生孤儿/重复文件');
}

/* 补不回来（INSERT 被拒）→ 必须删文件，绝不留下有文件没行的孤儿 */
{
  const PNG2 = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('rollback-image-2')]);
  const a = repo.putAsset({ buffer: PNG2, mime: 'image/png', source: 'generated' });
  /* 模拟回滚：行已不在，文件还在 */
  db.handle.prepare('DELETE FROM assets WHERE id = ?').run(a.id);
  ok(fileExists(a) && !repo.getAsset(a.id), 'A9 夹具：文件在、行已没');
  db.handle.exec("CREATE TRIGGER block_asset_insert BEFORE INSERT ON assets BEGIN SELECT RAISE(ABORT, 'injected insert failure'); END");
  const r = repo.recoverAsset(a);
  db.handle.exec('DROP TRIGGER block_asset_insert');
  eq(r.kept, false, 'A10 行补不回来 → kept=false');
  eq(r.reason, 'discarded', 'A10 reason=discarded');
  eq(r.deleted, true, 'A11 补不回来 → 文件已删除');
  ok(!fileExists(a), 'A12 文件确实不在磁盘上（没有孤儿）');
  eq(repo.getAsset(a.id), null, 'A13 也没有留下半条行');
}

/* 文件已丢失（例如被手动删）→ 不抛错，如实返回 */
{
  const PNG3 = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('rollback-image-3')]);
  const a = repo.putAsset({ buffer: PNG3, mime: 'image/png', source: 'generated' });
  db.handle.prepare('DELETE FROM assets WHERE id = ?').run(a.id);
  fs.unlinkSync(path.join(IMG_DIR, a.fileName));
  const r = repo.recoverAsset(a);
  eq(r.kept, false, 'A14 文件没了 → kept=false');
  eq(r.reason, 'file-missing', 'A14 reason=file-missing');
  eq(r.deleted, false, 'A15 没有可删的文件');
}

/* ================================================================
 * B. saveGenerationWithAsset：四种结局 + 文案
 * ================================================================ */
function freshAssetInput() {
  return { buffer: Buffer.concat([PNG, Buffer.from('-' + (++seq))]), mime: 'image/png', source: 'generated', meta: { width: 1024, height: 1024 } };
}
let seq = 0;

/* B1: putAsset 自己失败（空 buffer）→ put-failed，不产生文件/行，由调用方走内存兜底 */
{
  const before = fs.readdirSync(IMG_DIR).length;
  const out = saveGenerationWithAsset({
    db, repo, invocation: inv,
    asset: { buffer: Buffer.alloc(0), mime: 'image/png', source: 'generated' },
    generation: genInput(),
  });
  eq(out.outcome, 'put-failed', 'B1 putAsset 失败 → outcome=put-failed');
  eq(out.asset, null, 'B1 没有素材');
  eq(out.generation, null, 'B1 没有生成记录');
  eq(fs.readdirSync(IMG_DIR).length, before, 'B1 没有留下文件');
}

/* B2: 首次事务失败（createGeneration 抛一次）→ 补行 + 重试成功 → recovered */
{
  const real = repo.createGeneration;
  let n = 0;
  repo.createGeneration = function (input) {
    n++;
    if (n === 1) throw Object.assign(new Error('注入：第一次写生成记录失败'), { code: 10003, msg: '注入失败' });
    return real.call(repo, input);
  };
  let out;
  try {
    out = saveGenerationWithAsset({ db, repo, invocation: inv, asset: freshAssetInput(), generation: genInput() });
  } finally {
    repo.createGeneration = real;
  }
  eq(out.outcome, 'recovered', 'B2 重试成功 → outcome=recovered');
  ok(!!out.asset && !!out.asset.id, 'B2 返回素材');
  ok(!!out.generation && !!out.generation.id, 'B2 返回生成记录');
  ok(!!repo.getAsset(out.asset.id), 'B2 素材行在库里（响应可以指向它）');
  ok(fileExists(out.asset), 'B2 素材文件在磁盘上');
  const g = repo.getGeneration(out.generation.id);
  ok(!!g && g.assetId === out.asset.id, 'B2 生成记录指向该素材（图片可追溯）');
}

/* B3: 重试也失败 → asset-only：留着素材与文件，绝不谎报「未落盘」 */
{
  const real = repo.createGeneration;
  repo.createGeneration = function () {
    throw Object.assign(new Error('注入：永远写不进生成记录'), { code: 10003, msg: '注入失败' });
  };
  let out;
  try {
    out = saveGenerationWithAsset({ db, repo, invocation: inv, asset: freshAssetInput(), generation: genInput() });
  } finally {
    repo.createGeneration = real;
  }
  eq(out.outcome, 'asset-only', 'B3 记录写不进但素材保住 → outcome=asset-only');
  eq(out.warning, '图片已保存，但生成记录未写入', 'B3 文案逐字：图片已保存，但生成记录未写入');
  ok(!!out.asset && !!out.asset.id, 'B3 仍返回素材 id（响应指向 /api/assets/:id）');
  ok(!!repo.getAsset(out.asset.id), 'B3 素材行真实存在');
  ok(fileExists(out.asset), 'B3 素材文件真实存在');
  eq(out.generation, null, 'B3 没有生成记录');
  eq(repo.getGeneration('gen_00000000_000000'), null, 'B3 不会凭空造一条记录');
}

/* B4: 连素材行都补不回来（recoverAsset 失败）→ 删文件，走内存兜底，文案说删了 */
{
  const realRecover = repo.recoverAsset;
  const realCg = repo.createGeneration;
  let deleted = false;
  let seenAsset = null;
  repo.recoverAsset = function (asset) {
    seenAsset = asset;
    try { fs.unlinkSync(path.join(IMG_DIR, asset.fileName)); } catch (e) { /* 测试桩：删文件 */ }
    deleted = true;
    return { kept: false, asset: null, deleted: true, reason: 'discarded' };
  };
  repo.createGeneration = function () {
    throw Object.assign(new Error('注入：永远写不进生成记录'), { code: 10003, msg: '注入失败' });
  };
  let out;
  try {
    const input = freshAssetInput();
    out = saveGenerationWithAsset({ db, repo, invocation: inv, asset: input, generation: genInput() });
    eq(out.outcome, 'discarded', 'B4 素材救不回来 → outcome=discarded');
    eq(out.warning, '图片未能入库，已删除临时文件，仅保留 15 分钟', 'B4 文案逐字（如实说文件已删）');
    eq(out.asset, null, 'B4 不返回一个已被删掉的素材 id');
    eq(deleted, true, 'B4 确实调用了 recoverAsset');
    ok(!!seenAsset && !!seenAsset.fileName, 'B4 recoverAsset 收到 putAsset 的元数据');
    ok(!fs.existsSync(path.join(IMG_DIR, seenAsset.fileName)), 'B4 文件已被删除（没有孤儿）');
  } finally {
    repo.recoverAsset = realRecover;
    repo.createGeneration = realCg;
  }
}

/* ---------- 收尾 ---------- */
db.close();
const MIN = 24;
if (pass < MIN) { fails.push('断言数不足 ' + MIN + '（实际 ' + pass + '）'); }
  guard.assertUnchanged(PROD_BEFORE, ok, '测试没有改动 server/data（生产目录）');
console.log('\n通过 ' + pass + ' 项，失败 ' + fails.length + ' 项');
if (fails.length) { fails.forEach(f => console.error('  - ' + f)); process.exit(1); }
process.exit(0);
