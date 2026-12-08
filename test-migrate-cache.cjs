/*!
 * test-migrate-cache.cjs — 旧图片缓存 → 永久素材库 一次性迁移
 * 运行：node --no-warnings test-migrate-cache.cjs
 *
 * 守护的东西：改造前生成的图**不能**因为「24 小时过期」被丢掉。
 * 这条如果坏了，用户升级后会发现历史图片凭空消失，而 UI 上没有任何报错。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
const BASE = path.join(ROOT, '.tmp');
fs.mkdirSync(BASE, { recursive: true });
const stamp = Date.now().toString(36);

let pass = 0;
const fails = [];
const ok = (c, m) => { if (c) pass++; else { fails.push(m); console.error('  \u2717 ' + m); } };
const eq = (a, b, m) => ok(a === b, m + '（期望 ' + JSON.stringify(b) + '，实际 ' + JSON.stringify(a) + '）');

/* ---------- 起一个临时库 + 临时缓存目录 ---------- */
const dir = path.join(BASE, 'migcache-' + stamp);
const cacheDir = path.join(dir, '.cache', 'ai');
fs.mkdirSync(cacheDir, { recursive: true });
const dbFile = path.join(dir, 'badge.db');

const db = require('./server/ai/db').open({ file: dbFile, backupDir: path.join(dir, 'backups') });
const { createRepo } = require('./server/ai/db/repo');
const repo = createRepo(db);
const { migrateCache } = require('./server/ai/migrate-cache');

/* 两张真图（PNG 头而已，putAsset 不做解码断言 —— 只做大小/类型校验） */
const IMG1 = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('cache-one-payload')]);
const IMG2 = Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), Buffer.from('cache-two-payload-jpeg')]);
const sha = b => crypto.createHash('sha256').update(b).digest('hex');

const id1 = 'img_mxa00001_aaaaaa';
const id2 = 'img_mxa00002_bbbbbb';
const id3 = 'img_mxa00003_cccccc';   // 只有 sidecar、原图已被旧 TTL 删掉

fs.writeFileSync(path.join(cacheDir, id1 + '.png'), IMG1);
fs.writeFileSync(path.join(cacheDir, id1 + '.json'), JSON.stringify({
  id: id1, file: id1 + '.png', mime: 'image/png', bytes: IMG1.length, width: 1024, height: 1024,
  created_at: '2026-11-01T10:00:00.000Z', provider: 'doubao', model: 'seedream-3.0',
  prompt: '一册打开的书，右页翻起', prompt_used: '【主体】一册打开的书…', size: '1024x1024',
  detail: 'standard', group_id: 'grp_mxold01_111111', variant_id: 'composition-centered',
  variant_label: '均衡居中', axes: [{ axis: 'composition', bias: 'centered' }], preferred: true,
  is_valid: true, color_ratio: 0, note: '',
}));
fs.writeFileSync(path.join(cacheDir, id2 + '.jpg'), IMG2);
fs.writeFileSync(path.join(cacheDir, id2 + '.json'), JSON.stringify({
  id: id2, file: id2 + '.jpg', mime: 'image/jpeg', bytes: IMG2.length, width: 2048, height: 2048,
  created_at: '2026-11-02T11:00:00.000Z', provider: 'openai', model: 'gpt-image-1',
  prompt: '奖杯剪影', prompt_used: '【主体】奖杯剪影…', size: '2048x2048', detail: 'rich',
  group_id: 'grp_mxold02_222222', variant_id: '', variant_label: '', axes: [],
  preferred: false, is_valid: true, color_ratio: 0, note: 'n',
}));
fs.writeFileSync(path.join(cacheDir, id3 + '.json'), JSON.stringify({
  id: id3, file: id3 + '.png', mime: 'image/png', created_at: '2026-11-03T12:00:00.000Z',
  provider: 'doubao', model: 'seedream-3.0', prompt: '已过期的那张', prompt_used: '…',
}));
/* 干扰项：不合规文件名、坏 JSON */
fs.writeFileSync(path.join(cacheDir, 'not-an-image.txt'), 'hello');
fs.writeFileSync(path.join(cacheDir, 'img_mxa00009_999999.json'), '{bad json');

const res = migrateCache({ repo, cacheDir });

/* ---------- 1. 计数 ---------- */
eq(res.migrated, 2, '两张仍有原图的缓存被迁移');
eq(res.expired, 1, '原图已丢失的一条记为 expired');
ok(res.failed.length === 0, '没有失败项（实际 ' + JSON.stringify(res.failed) + '）');
ok(res.skipped >= 1, '坏 JSON 记为 skipped');

/* ---------- 2. 素材真的进库了，且按内容寻址 ---------- */
const list = repo.listAssets({ limit: 50 });
const bySha = new Map(list.items.map(a => [a.sha256, a]));
ok(bySha.has(sha(IMG1)), '第一张图按 sha256 入库');
ok(bySha.has(sha(IMG2)), '第二张图按 sha256 入库');
eq(bySha.get(sha(IMG1)).source, 'migrated-cache', 'source=migrated-cache');
eq(bySha.get(sha(IMG2)).mime, 'image/jpeg', 'MIME 保留 image/jpeg');
eq(bySha.get(sha(IMG2)).width, 2048, '宽高保留');

/* 文件在 data/images 下真实存在，且 getAsset 能读回原字节 */
const a1 = bySha.get(sha(IMG1));
const got = repo.getAsset(a1.id);
ok(got && got.absPath && fs.existsSync(got.absPath), '原图文件已落到 data/images');
ok(fs.readFileSync(got.absPath).equals(IMG1), '读回的字节与旧缓存一致（没有转码/截断）');
eq(repo.getAsset(a1.id).fileState, 'ok', 'fileState=ok');

/* ---------- 3. 提示词等来源信息进了 audit_log ---------- */
const audits = db.handle.prepare("SELECT action, entity_id, detail FROM audit_log WHERE action = 'cache-migrate'").all();
eq(audits.length, 2, '每条迁移写一条 audit（2 条）');
const d1 = JSON.parse(audits.find(a => a.entity_id === a1.id).detail);
eq(d1.prompt, '一册打开的书，右页翻起', '审计里保留用户原文提示词');
eq(d1.promptUsed, '【主体】一册打开的书…', '审计里保留实际发送的完整提示词');
eq(d1.generatedAt, '2026-11-01T10:00:00.000Z', '审计里保留原始生成时间（不伪装成今天）');
eq(d1.preferred, true, '审计里保留「设为最满意」标记');

const expiredAudits = db.handle.prepare("SELECT * FROM audit_log WHERE action = 'cache-migrate-expired'").all();
eq(expiredAudits.length, 1, '原图丢失的一条写 expired 审计');
eq(expiredAudits[0].entity_id, id3, 'expired 审计指向原缓存 id');

/* ---------- 4. 目录改名，避免 store.cleanup() 继续删 ---------- */
ok(res.renamed === true, '迁移后目录已改名');
ok(!fs.existsSync(cacheDir), '原 .cache/ai 已不存在');
ok(fs.existsSync(cacheDir + '.old'), '改名目标 .cache/ai.old 存在');
ok(fs.existsSync(path.join(cacheDir + '.old', id1 + '.png')), '旧文件仍在 .old 里（未删除）');

/* ---------- 5. 幂等：再跑一次不会再迁移（目录已不在） ---------- */
const again = migrateCache({ repo, cacheDir });
eq(again.migrated, 0, '再次运行不会重复迁移');
eq(repo.listAssets({ limit: 50 }).items.length, 2, '素材总数仍是 2（无重复行）');

/* ---------- 6. 无缓存目录时不炸 ---------- */
const none = migrateCache({ repo, cacheDir: path.join(dir, 'no-such-dir') });
eq(none.migrated, 0, '缓存目录不存在 → 直接返回 0（不抛错）');

/* ---------- 7. 同内容重复出现 → 内容寻址只存一份 ---------- */
{
  const dupDir = path.join(dir, 'dup-cache');
  fs.mkdirSync(dupDir, { recursive: true });
  const dupId = 'img_mxa00004_dddddd';
  fs.writeFileSync(path.join(dupDir, dupId + '.png'), IMG1);   // 与第一张同内容
  fs.writeFileSync(path.join(dupDir, dupId + '.json'), JSON.stringify({
    id: dupId, file: dupId + '.png', mime: 'image/png', created_at: '2026-11-05T00:00:00.000Z',
    prompt: '同图重复', prompt_used: '…', provider: 'doubao', model: 'x',
  }));
  const r2 = migrateCache({ repo, cacheDir: dupDir });
  eq(r2.migrated, 1, '重复内容也计入 migrated');
  eq(repo.listAssets({ limit: 50 }).items.length, 2, '但素材行数不增加（sha256 去重）');
}

/* ---------- 收尾：必须真的跑完 ---------- */
const MIN = 20;
if (pass < MIN) {
  console.error('[migrate-cache] 断言数 ' + pass + ' < ' + MIN + '：测试没跑完？');
  fails.push('断言数不足');
}
console.log('\n通过 ' + pass + ' 项，失败 ' + fails.length + ' 项');
db.close();
process.exit(fails.length ? 1 : 0);
