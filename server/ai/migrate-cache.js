/*!
 * migrate-cache.js — 旧图片缓存（server/.cache/ai）→ 永久素材库（assets）一次性迁移
 *
 * 为什么需要它：2026-12-08 之前，文生图结果落在 `server/.cache/ai/`，由 store.js 按
 * 「24 小时 / 200 张 / 256MB」淘汰。引入数据库后新图直接进 `data/images/`，但用户机器上
 * 仍然躺着更早生成的图 —— 如果不搬，启动时 store.cleanup() 会因为超过 24 小时把它们删掉，
 * 而「历史上生成的所有图片都要留存」正是这次改造的核心诉求之一。
 *
 * 口径（对总册 D9 的收敛，理由见下）：
 *  - sidecar（img_*.json）里还有原图的 → 搬进 assets（source='migrated-cache'），
 *    并把原提示词/模型/尺寸/时间写进 audit_log（`cache-migrate`），**不伪造 generations 行**。
 *    理由：generations 的 created_at / group_id 由 createGeneration 内部生成，硬造会把
 *    旧图记成"今天生成的、属于某个新批次"，历史反而失真；audit_log 保留原始时间戳与提示词，
 *    既满足"可追溯"，又不污染批次统计。
 *  - 原图已被旧逻辑删掉的 → 只记 audit_log（`cache-migrate-expired`），不伪造素材行。
 *  - 迁移完成后把 `.cache/ai` 改名 `.cache/ai.old`，不再让 store.cleanup() 碰它。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SIDECAR_RE = /^img_[a-z0-9]+_[a-z0-9]{6}\.json$/;

function readSidecar(file) {
  try {
    const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!rec || !rec.id) return null;
    if (rec.id + '.json' !== path.basename(file)) return null;
    return rec;
  } catch (e) {
    return null;
  }
}

/**
 * 迁移完成后，启动时的 aiStore.cleanup() 能不能跑？
 *
 * 只有两种情况安全：
 *  ① 目录已改名（`.cache/ai.old`）—— cleanup 根本看不到它；
 *  ② 一个 sidecar 都没有 —— 活目录里没有可被 TTL 误删的图片记录。
 * failed（putAsset 抛错）与 skipped（坏 JSON sidecar）都算未完成：它们的原图还留在活目录里，
 * cleanup 会按 24h TTL 连图删掉，正是这次改造要保命的东西。读目录都失败（scanned=false）更不敢删。
 *
 * @param {object} mig migrateCache() 的返回值
 * @returns {boolean}
 */
function cleanupSafe(mig) {
  if (!mig) return false;
  if (mig.renamed === true) return true;
  return mig.scanned === true && Number(mig.sidecars || 0) === 0;
}

/**
 * @param {object} o
 * @param {object} o.repo       server/ai/db/repo.js 实例
 * @param {string} o.cacheDir   .cache/ai 绝对路径
 * @returns {{migrated:number, duplicated:number, expired:number, skipped:number,
 *   failed:Array, renamed:boolean, sidecars:number, scanned:boolean, renameError?:string}}
 */
function migrateCache(o) {
  const opts = o || {};
  const cacheDir = opts.cacheDir;
  const repo = opts.repo;
  const out = {
    migrated: 0, duplicated: 0, expired: 0, skipped: 0, failed: [],
    renamed: false, sidecars: 0, scanned: false,
  };
  if (!cacheDir || !repo || !fs.existsSync(cacheDir)) return out;

  let names = [];
  try { names = fs.readdirSync(cacheDir); } catch (e) { return out; }
  const sidecars = names.filter(n => SIDECAR_RE.test(n));
  /* scanned=true 但 sidecars=0 → 目录可读且没有记录，cleanup 没有可删的东西（安全） */
  out.scanned = true;
  out.sidecars = sidecars.length;

  for (const name of sidecars) {
    const rec = readSidecar(path.join(cacheDir, name));
    if (!rec) { out.skipped++; continue; }
    const ext = rec.file && typeof rec.file === 'string' ? path.extname(rec.file)
      : (rec.mime === 'image/jpeg' ? '.jpg' : '.png');
    const imgPath = path.join(cacheDir, rec.id + (ext || '.png'));

    if (!fs.existsSync(imgPath)) {
      out.expired++;
      try {
        repo.audit('cache-migrate-expired', 'asset', rec.id,
          '旧缓存原图已不存在：' + path.basename(imgPath) + '（提示词：' + String(rec.prompt || '').slice(0, 120) + '）');
      } catch (e) { /* 审计失败不影响主流程 */ }
      continue;
    }

    try {
      const buffer = fs.readFileSync(imgPath);
      const mime = rec.mime === 'image/jpeg' ? 'image/jpeg' : 'image/png';
      /* 先问一句「这张内容库里有没有」：putAsset 命中去重时返回既有行，日志若不区分，
       * 「搬入 N 张」会把去重命中算成新增，用户以为多了 N 张其实一张都没多。 */
      let existed = false;
      if (typeof repo.assetExistsBySha === 'function') {
        try {
          const sha = crypto.createHash('sha256').update(buffer).digest('hex');
          existed = !!repo.assetExistsBySha(sha, buffer.length);
        } catch (e) { existed = false; }
      }
      /* putAsset 按 sha256 去重：同一张图被旧逻辑存过多次时不会产生重复素材 */
      const asset = repo.putAsset({ buffer, mime, source: 'migrated-cache', meta: { width: rec.width, height: rec.height } });
      if (existed) out.duplicated++;
      else out.migrated++;
      try {
        repo.audit('cache-migrate', 'asset', asset.id, JSON.stringify({
          fromCacheId: rec.id,
          generatedAt: rec.created_at || '',
          provider: rec.provider || '',
          model: rec.model || '',
          size: rec.size || '',
          detail: rec.detail || '',
          variantLabel: rec.variant_label || '',
          groupId: rec.group_id || '',
          preferred: !!rec.preferred,
          prompt: rec.prompt || '',
          promptUsed: rec.prompt_used || '',
        }));
      } catch (e) { /* 审计失败不影响图片留存 */ }
    } catch (e) {
      out.failed.push({ id: rec.id, reason: (e && e.message) || String(e) });
    }
  }

  /* 迁移完把目录改名，防止 store.cleanup() 继续删它。
   * skipped（坏 JSON sidecar）同样算未完成：那张图的 sidecar 还在活目录里，
   * 改名后它就从 cleanup 的视野里消失，等于静默少一条记录 → 不改名，下次启动重试。 */
  if (out.failed.length === 0 && out.skipped === 0) {
    const oldDir = cacheDir + '.old';
    try {
      if (fs.existsSync(oldDir)) {
        for (const n of fs.readdirSync(cacheDir)) {
          try { fs.renameSync(path.join(cacheDir, n), path.join(oldDir, n)); } catch (e) { /* 单文件失败忽略，不影响其它文件 */ }
        }
      } else {
        fs.renameSync(cacheDir, oldDir);
      }
      out.renamed = true;
    } catch (e) {
      out.renameError = (e && e.message) || String(e);
    }
  }
  return out;
}

module.exports = { migrateCache, cleanupSafe, SIDECAR_RE };
